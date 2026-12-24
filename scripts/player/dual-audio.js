// Dual-audio files. Where the player can switch a video's audio track itself (video.audioTracks:
// the desktop app turns it on, see electron/main.js) it just does, at once, even for a torrent
// episode that is still downloading. Elsewhere browsers can't, so ffmpeg.wasm copies the chosen
// track out of the whole file. It plays in a hidden <audio> kept in sync with the video,
// and the video's own sound is turned down to zero.
// The same look at the file also finds the subtitle tracks inside it: player/file-subs.js
// lists them, and extractSubtitle() copies one out.

import { $, el } from "../core/dom.js";
import { escapeHtml } from "../core/utils.js";
import * as progress from "../progress.js";
import { learningEnglish } from "../core/target.js";

const FF = "/node_modules/@ffmpeg";

// codecs we can copy as-is into something the browser plays; anything else is re-encoded to aac
const COPY = {
    aac: ["m4a", "audio/mp4"], opus: ["webm", "audio/webm"], vorbis: ["webm", "audio/webm"],
    flac: ["flac", "audio/flac"], mp3: ["mp3", "audio/mpeg"],
};
const LANGS = { jpn: "🇯🇵 Japanese", ja: "🇯🇵 Japanese", eng: "English", en: "English", und: "unknown language" };
export const isJapanese = (t) => /^(jpn|ja|jap)$/i.test(t.lang) || /japanese|日本語/i.test(t.title);
export const isEnglish = (t) => /^(eng|en)$/i.test(t.lang) || /english|英語/i.test(t.title);
// the track in the language you're learning
export const isWanted = (t) => (learningEnglish() ? isEnglish(t) : isJapanese(t));

const ui = { bar: $("#audio-bar"), select: $("#audio-track"), status: $("#audio-status") };

// the extracted track plays here (Anki records from it too)
export const audio = new Audio();

let ffmpeg = null;
let busy = false;
let file = null;
let fetchFile = null;
let readSubtitle = null;
let tracks = [];
let job = 0;               // bumps on every new file so stale work is ignored
let active = false;        // true while the extracted track is playing
let gain = null;
let nativeFirst = null;    // the track the video played on its own, before switching it natively
const extracted = new Map();   // track number -> blob url

export const isActive = () => active;
const say = (text) => { ui.status.textContent = text; };

// ---------- ffmpeg ----------

async function getFFmpeg() {
    if (ffmpeg) return ffmpeg;
    const { FFmpeg } = await import(`${FF}/ffmpeg/dist/esm/index.js`);
    const f = new FFmpeg();
    await f.load({
        coreURL: `${FF}/core/dist/esm/ffmpeg-core.js`,
        wasmURL: `${FF}/core/dist/esm/ffmpeg-core.wasm`,
    });
    await f.createDir("/in");
    ffmpeg = f;
    return f;
}

// Run ffmpeg and collect its log lines
async function run(args, onProgress) {
    const f = await getFFmpeg();
    const lines = [];
    const onLog = ({ message }) => lines.push(message);
    const onProg = ({ progress: p }) => onProgress && p >= 0 && p <= 1 && onProgress(p);
    f.on("log", onLog);
    f.on("progress", onProg);
    busy = true;
    try {
        const code = await f.exec(args);
        return { code, lines };
    } finally {
        busy = false;
        f.off("log", onLog);
        f.off("progress", onProg);
    }
}

// "Stream #0:1[0x2](jpn): Audio: aac (LC), 48000 Hz, stereo, fltp (default)" + following "title : ..." lines
// kind: "Audio" or "Subtitle"; n counts only that kind (ffmpeg's 0:a:n / 0:s:n)
export function parseStreams(lines, kind = "Audio") {
    const out = [];
    let cur = null;
    for (const line of lines) {
        const m = line.match(/Stream #\d+:\d+(?:\[\w+\])?(?:\((\w+)\))?: (\w+): (\w+)(.*)/);
        if (m) {
            cur = m[2] === kind
                ? { n: out.length, lang: m[1] || "und", codec: m[3], title: "", isDefault: /\(default\)/.test(m[4]) }
                : null;
            if (cur) out.push(cur);
            continue;
        }
        const t = cur && line.match(/^\s+title\s*:\s*(.*)$/);
        if (t) cur.title = t[1].trim();
    }
    return out;
}

// ---------- subtitle tracks in the file ----------

// text subtitles ffmpeg can turn into .srt / keep as .ass; picture ones (PGS, DVD) can't be read as text
const TEXT_SUBS = new Set(["subrip", "srt", "ass", "ssa", "webvtt", "mov_text", "text"]);
export const isTextSubtitle = (t) => TEXT_SUBS.has(t.codec);

const subListeners = [];
// fn(tracks) is called when a file's subtitle tracks are known ([] when a new video starts)
export const onSubtitleTracks = (fn) => subListeners.push(fn);
const tellSubs = (subs) => subListeners.forEach((fn) => { try { fn(subs); } catch (err) { console.warn(err); } });

export function offerSubtitles(subs, read) {
    readSubtitle = read;
    tellSubs(subs);
}

export function fileOnDemand(get) { fetchFile = get; }

// Copy subtitle track n out of the open file -> {text, ext}
export async function extractSubtitle(n, codec) {
    if (readSubtitle) return readSubtitle(n);
    if (!file) throw new Error("no video file is open");
    if (busy) throw new Error("still working on an audio track, try again in a moment");
    const keepAss = codec === "ass" || codec === "ssa";
    const out = `/sub${n}.${keepAss ? "ass" : "srt"}`;
    const { code } = await run(["-hide_banner", "-i", `/in/${file.name}`, "-map", `0:s:${n}`, "-c:s", keepAss ? "copy" : "srt", out]);
    if (code !== 0) throw new Error("ffmpeg couldn't read that subtitle track");
    const data = await ffmpeg.readFile(out);
    await ffmpeg.deleteFile(out);
    return { text: new TextDecoder().decode(data), ext: keepAss ? "ass" : "srt" };
}

// Pull the whole audio out of the open video file as WAV (16 kHz, mono — what Whisper wants).
// For "subtitles from audio" on the watch page: phase 4. Needs a local file opened via openFile
// (remote URLs can't be read by ffmpeg.wasm).
export async function extractAudioWav(onProgress) {
    if (!file && fetchFile) {
        const myJob = job;
        const whole = await fetchFile();
        if (myJob !== job) throw new Error("another video was opened");
        file = whole;
        tracks = [];
    }
    if (!file) throw new Error("open a video file from this computer first (a video from a link can't be read here)");
    if (busy) throw new Error("still working on a track, try again in a moment");
    const ff = await getFFmpeg();
    // make the open file visible to ffmpeg (load() mounts it when it ran first)
    try { await ff.mount("WORKERFS", { files: [file] }, "/in"); } catch { /* already mounted */ }
    // without an explicit -map ffmpeg takes the first audio track, which may be the
    // wrong language when a video has several (e.g. English dub + Japanese original);
    // pick the track in the language being learned, like dual-audio playback does.
    if (!tracks.length) {
        const { lines } = await run(["-hide_banner", "-i", `/in/${file.name}`]); // exits non-zero, prints streams
        tracks = parseStreams(lines);
    }
    const wanted = tracks.find(isWanted) || tracks[0];
    if (!wanted) throw new Error("the video has no audio track");
    const out = `/audio.wav`;
    const { code } = await run(
        ["-hide_banner", "-i", `/in/${file.name}`, "-map", `0:a:${wanted.n}`, "-vn", "-sn", "-dn", "-ar", "16000", "-ac", "1", "-f", "wav", out],
        onProgress,
    );
    if (code !== 0) throw new Error("ffmpeg couldn't extract the audio");
    const data = await ffmpeg.readFile(out);
    console.log(`dual-audio: extracted ${data.byteLength} bytes of WAV audio for Whisper`);
    await ffmpeg.deleteFile(out).catch(() => {});
    return data;
}

// The tracks in (the start of) a file, without opening it in the player: a video's container lists
// its tracks at the beginning, so the first few MB of a torrent episode are enough. -> {audio, subtitles,
// needsSwitch: there's a track in the language you learn and it isn't the one browsers play (the first)}
// or null while ffmpeg is busy with something else.
export async function probeTracks(f) {
    if (busy) return null;
    const ff = await getFFmpeg();
    await ff.createDir("/probe").catch(() => { /* there already */ });
    await ff.mount("WORKERFS", { files: [f] }, "/probe");
    try {
        const { lines } = await run(["-hide_banner", "-i", `/probe/${f.name}`]);   // exits with an error, prints the streams
        const audioTracks = parseStreams(lines);
        return {
            audio: audioTracks,
            subtitles: parseStreams(lines, "Subtitle"),
            needsSwitch: audioTracks.length > 1 && !isWanted(audioTracks[0]) && audioTracks.some(isWanted),
        };
    } finally {
        await ff.unmount("/probe").catch(() => {});
    }
}

function label(t) {
    return [LANGS[t.lang] || t.lang, t.codec, t.title, t.isDefault && "(default)"].filter(Boolean).join(" · ");
}

// ---------- choosing a track ----------

// A local file was opened: list its audio tracks and pick Japanese (or English) if needed
export async function load(f, preferred) {
    const myJob = job;
    file = f;
    try {
        const ff = await getFFmpeg();
        if (myJob !== job) return;
        await ff.mount("WORKERFS", { files: [f] }, "/in");
        const { lines } = await run(["-hide_banner", "-i", `/in/${f.name}`]);   // exits with an error, but prints the streams
        if (myJob !== job) return;
        tracks = parseStreams(lines);
        tellSubs(parseStreams(lines, "Subtitle"));
    } catch (err) {
        console.warn("audio probe failed", err);
        return;
    }
    offer(preferred);
}

// The video plays from a link that is still coming in (a torrent episode). audioTracks: what ffmpeg
// read from the start of it, or [] when it couldn't (the fonts some releases carry can push the track
// list past the part it read): then the player's own list says which track is which. Switching works
// only where the player does it itself; returns false where it can't.
export async function loadStream(audioTracks, preferred) {
    const myJob = job;
    const list = await nativeTracks(audioTracks.length || null);
    if (!list || myJob !== job) return false;
    tracks = audioTracks.length ? audioTracks : [...list].map((t, n) => ({
        n, lang: t.language || "und", codec: "", title: t.label || "", isDefault: t.enabled,
    }));
    offer(preferred);
    return true;
}

// Fill the track menu and pick the right track
function offer(preferred) {
    if (tracks.length < 2) return;

    ui.select.innerHTML = `<option value="orig">file's own audio (as the browser plays it)</option>`
        + tracks.map((t) => `<option value="${t.n}">${escapeHtml(label(t))}</option>`).join("");
    ui.bar.hidden = false;

    // Last time's choice for this file wins. Otherwise: the browser plays the first track,
    // so if that isn't Japanese (English) but another one is, switch automatically.
    const jp = tracks.find(isWanted);
    if (preferred === "orig" || (typeof preferred === "number" && tracks[preferred])) {
        ui.select.value = String(preferred);
        choose(preferred);
    } else if (jp && !isWanted(tracks[0])) {
        ui.select.value = String(jp.n);
        choose(jp.n);
    } else {
        ui.select.value = "orig";
        const name = learningEnglish() ? "English" : "Japanese";
        say(jp ? `${name} is already the main track ✓` : `no track is marked ${name}, pick one to try`);
    }
}

async function choose(n) {
    const myJob = job;
    if (n === "orig") {
        useOriginal();
        say("");
        if (nativeFirst !== null) await switchNatively(nativeFirst);
        return;
    }
    const t = tracks[n];
    try {
        if (await switchNatively(n)) {
            if (myJob === job && ui.select.value === String(n)) say(`✓ playing ${label(t)}`);
            return;
        }
        if (myJob !== job || ui.select.value !== String(n)) return;
        if (!file) { say("this track can be picked once the episode has finished downloading"); return; }
        if (!extracted.has(n)) {
            if (busy) { say("still working on the other track…"); return; }
            const [ext, mime] = COPY[t.codec] || ["m4a", "audio/mp4"];
            const out = `/track${n}.${ext}`;
            const codecArgs = COPY[t.codec] ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "160k"];
            say(`extracting ${LANGS[t.lang] || t.lang} audio… 0%`);
            const { code } = await run(
                ["-hide_banner", "-i", `/in/${file.name}`, "-map", `0:a:${n}`, "-vn", "-sn", "-dn", ...codecArgs, out],
                (p) => myJob === job && say(`extracting ${LANGS[t.lang] || t.lang} audio… ${Math.round(p * 100)}%`));
            if (myJob !== job) return;
            if (code !== 0) throw new Error("ffmpeg couldn't extract that track");
            const data = await ffmpeg.readFile(out);
            await ffmpeg.deleteFile(out);
            extracted.set(n, URL.createObjectURL(new Blob([data.buffer], { type: mime })));
        }
        if (myJob !== job || ui.select.value !== String(n)) return;
        useTrack(extracted.get(n));
        say(`✓ playing ${label(t)}`);
    } catch (err) {
        if (myJob === job) say("couldn't switch audio: " + err.message);
    }
}

// ---------- switching the video's own track ----------

// The video's audio tracks as the player sees them, once it has read the file's header; null where
// the player can't switch tracks (a browser without video.audioTracks) or sees another number of them
// than ffmpeg did (then track n wouldn't be the same track). count null: any number above one.
async function nativeTracks(count = tracks.length) {
    const v = el.video;
    if (!v.audioTracks) return null;
    if (v.readyState < 1) {
        const myJob = job;
        await new Promise((done) => {
            const end = () => { ["loadedmetadata", "error", "emptied"].forEach((e) => v.removeEventListener(e, end)); done(); };
            ["loadedmetadata", "error", "emptied"].forEach((e) => v.addEventListener(e, end));
        });
        if (myJob !== job || v.readyState < 1) return null;
    }
    const n = v.audioTracks.length;
    return n > 1 && (count === null || n === count) ? v.audioTracks : null;
}

// Let the video play track n itself: no copying, works from the first second
async function switchNatively(n) {
    const list = await nativeTracks();
    if (!list) return false;
    if (nativeFirst === null) nativeFirst = Math.max(0, [...list].findIndex((t) => t.enabled));
    if (active) useOriginal();            // the copied track was playing: back to the video's sound
    if (!list[n].enabled) list[n].enabled = true;   // one track plays at a time: this turns the others off
    return true;
}

// ---------- playing it ----------

// Route the video's own sound through a gain node so we can silence it
function silenceVideo(on) {
    if (!gain) {
        if (!on) return;
        const ctx = new AudioContext();
        // once routed here the video's sound can never leave Web Audio again, so a context the
        // system suspended (sleep, headphones plugged in or out) must be woken up, or the
        // video's clock and what you hear drift apart until the app restarts
        ctx.addEventListener("statechange", () => { if (ctx.state !== "running" && ctx.state !== "closed") ctx.resume().catch(() => {}); });
        gain = ctx.createGain();
        ctx.createMediaElementSource(el.video).connect(gain).connect(ctx.destination);
    }
    gain.gain.value = on ? 0 : 1;
    gain.context.resume().catch(() => {});
}

function useTrack(url) {
    audio.src = url;
    audio.currentTime = el.video.currentTime;
    audio.volume = el.video.volume;
    audio.muted = el.video.muted;
    audio.playbackRate = el.video.playbackRate;
    active = true;
    silenceVideo(true);
    if (!el.video.paused) audio.play().catch(() => {});
}

function useOriginal() {
    active = false;
    audio.pause();
    audio.removeAttribute("src");
    silenceVideo(false);
}

// A different video is being loaded: drop everything, stop any extraction
export function reset() {
    job++;
    tellSubs([]);
    if (busy && ffmpeg) { ffmpeg.terminate(); ffmpeg = null; busy = false; }
    if (ffmpeg && file) ffmpeg.unmount("/in").catch(() => {});
    useOriginal();
    extracted.forEach((url) => URL.revokeObjectURL(url));
    extracted.clear();
    tracks = [];
    file = null;
    fetchFile = null;
    readSubtitle = null;
    nativeFirst = null;
    ui.bar.hidden = true;
    say("");
}

export function init() {
    ui.select.addEventListener("change", () => {
        const n = ui.select.value === "orig" ? "orig" : Number(ui.select.value);
        progress.update({ audioTrack: n });
        choose(n);
    });

    // keep the audio glued to the video
    const v = el.video;
    v.addEventListener("play", resync);
    v.addEventListener("playing", resync);
    v.addEventListener("pause", () => audio.pause());
    v.addEventListener("waiting", () => audio.pause());
    v.addEventListener("ended", () => audio.pause());
    v.addEventListener("seeking", () => { if (active) audio.currentTime = v.currentTime; });
    v.addEventListener("seeked", resync);
    v.addEventListener("ratechange", () => { audio.playbackRate = v.playbackRate; });
    v.addEventListener("volumechange", () => { audio.volume = v.volume; audio.muted = v.muted; });
    // timers barely run while the window is hidden or minimised: catch up as soon as it's back
    document.addEventListener("visibilitychange", () => { if (!document.hidden) resync(); });
    setInterval(resync, 400);
}

// The video is the clock (the subtitles follow it): put the audio where the video is, and make it
// play or stop with it. Fixing only the position isn't enough: a hidden <audio> can be paused on its
// own (media keys, a headset button, a play() the browser refused) and would then never catch up.
const DRIFT = 0.12;
export function resync() {
    if (!active) return;
    const v = el.video;
    const playing = !v.paused && !v.ended && v.readyState >= 3;
    if (Math.abs(audio.currentTime - v.currentTime) > DRIFT) audio.currentTime = v.currentTime;
    if (audio.playbackRate !== v.playbackRate) audio.playbackRate = v.playbackRate;
    if (playing && audio.paused) audio.play().catch(() => {});
    else if (!playing && !audio.paused) audio.pause();
}
