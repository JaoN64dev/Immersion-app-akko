// A magnet link or a .torrent in the Watch page: the server runs the torrent (server/torrent.js) and
// the player gets the episode as an ordinary link, /api/torrent/<hash>/<file>/<name> — so "continue
// watching", the progress, subtitles matching the episode and everything else work as for any link.
//
// A torrent with several episodes (a season "batch") goes into the episode bar of
// scripts/player/playlist.js, like a season of local files: ◀ the list ▶, "Next episode ⏭" when one
// ends, N, and "play the next one by itself". It opens on the episode watched last (or the one
// after, when that one was finished), and the next episode starts downloading near the end of this
// one, so it plays at once.
//
// The torrent bar says how the download goes and deletes the files; leaving the torrent (another
// video, or closing the page) stops the sharing.
//
// Several audio tracks (a "Dual Audio" release, English first): the start of the episode is read to
// see its tracks. In the desktop app the player switches to the language you learn right away, while
// the episode is still downloading (scripts/player/dual-audio.js, loadStream). In a browser that can't
// switch tracks the audio switcher needs the whole file, so the bar says the language you learn is
// there but not first, and once the episode has finished downloading it goes to the switcher like a
// file from this computer: the right track plays. Either way the subtitles inside the file can be
// picked once it's all here: the server reads them out of an .mkv (server/mkv-subs.js), so the
// episode isn't read into the page for them.

import { $, el } from "../core/dom.js";
import { postJson, getJson, store, episodeOf } from "../core/utils.js";
import { t } from "../i18n.js";
import { KEY as PROGRESS_KEY } from "../progress.js";
import * as playlist from "./playlist.js";
import { pickEpisode } from "./torrent-episodes.js";
import * as dualAudio from "./dual-audio.js";
import { learningEnglish } from "../core/target.js";

const ui = { bar: $("#torrent-bar"), status: $("#torrent-status"), del: $("#torrent-delete"), audio: $("#torrent-audio") };

const LINK = /^\/api\/torrent\/([a-f0-9]{40})\/(\d+)\//;
const PREFETCH_AT = 0.8;          // this far into an episode, the next one starts downloading
export const isMagnet = (s) => /^magnet:\?/i.test(String(s || "").trim());
export const hashOf = (url) => (LINK.exec(url || "") || [])[1] || null;
const indexOf = (url) => Number((LINK.exec(url || "") || [])[2]);
export const linkFor = (hash, f) => `/api/torrent/${hash}/${f.index}/${encodeURIComponent(f.name)}`;
// a link to a .torrent file, like nyaa's download button (…/download/123456.torrent)
export const isTorrentLink = (s) => /^https?:\/\/\S+(\.torrent(\?|#|$)|\/download\/\d+\/?$)/i.test(String(s || "").trim());
export const isTorrentFile = (f) => !!f && /\.torrent$/i.test(f.name);

let current = null;           // hash of the torrent playing
let files = [];               // its episodes, in watching order
let poll = null;
let prefetched = null;        // the link already asked for ahead of time
let open = () => {};          // video.js openUrl, given in init

const mb = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB/s` : `${Math.round(b / 1e3)} KB/s`);
const say = (text) => { if (ui.status) ui.status.textContent = text; };

// watching order: the episode number in the name, then the name (the same as the episode bar)
const watchingOrder = (list) => [...list].sort((a, b) =>
    (episodeOf(a.name) ?? 1e9) - (episodeOf(b.name) ?? 1e9) || (a.path || a.name).localeCompare(b.path || b.name, undefined, { numeric: true }));

// the torrent's episodes as entries of the episode bar (each one opens its own link)
const entries = (hash) => files.map((f) => ({ name: f.name, index: f.index, open: () => open(linkFor(hash, f)) }));

async function refresh() {
    if (!current) return;
    try {
        const s = await getJson(`/api/torrent/${current}`);
        if (!s.running) { say(t("not sharing now")); return; }
        const playing = (s.files || []).find((f) => f.index === indexOf(playingLink()));
        if (playing && playing.progress >= 100) loadWhole(playingLink());
        say(t("⇣ {down} · ⇡ {up} · {peers} peers · {pct}% of this episode here")
            .replace("{down}", mb(s.down)).replace("{up}", mb(s.up)).replace("{peers}", String(s.peers))
            .replace("{pct}", String(playing ? playing.progress : 0)));
    } catch { /* the server restarted: the next poll tries again */ }
}

function show(hash) {
    current = hash;
    if (!ui.bar) return;
    ui.bar.hidden = false;
    clearInterval(poll);
    poll = setInterval(refresh, 2000);
    refresh();
}

// The video is going away (another one opens, or the page closes): stop sharing this torrent,
// unless the next video is another episode of it
export function leaving(nextUrl = "") {
    if (!current || hashOf(nextUrl) === current) return;
    navigator.sendBeacon(`/api/torrent/${current}/stop`);
    if (playlist.tag() === current) playlist.set([]);
    audioFor = null;
    if (ui.audio) ui.audio.hidden = true;
    current = null;
    files = [];
    clearInterval(poll);
    if (ui.bar) ui.bar.hidden = true;
}

// A torrent link is playing (opened here, from the episode bar, or from "continue watching"): show
// the bar, and for a batch make sure the episode bar holds this torrent's episodes
export async function attach(url) {
    const hash = hashOf(url);
    if (!hash) return;
    show(hash);
    if (!audioFor || audioFor.link !== url) probeAudio(url);
    if (!files.length) {
        try { const s = await getJson(`/api/torrent/${hash}`); if (s.files) files = watchingOrder(s.files); } catch { /* single episode then */ }
    }
    if (files.length > 1 && playlist.tag() !== hash) {
        const f = files.find((x) => x.index === indexOf(url));
        playlist.set(entries(hash), { tag: hash, start: f && f.name, play: false });
    }
}

// Ask the server for the torrent's episodes and open the right one. request() sends the magnet, the
// link or the file and resolves to the server's answer.
async function start(request) {
    if (ui.bar) ui.bar.hidden = false;
    say(t("asking the peers for the torrent's file list… (up to a minute and a half)"));
    try {
        const r = await request();
        files = watchingOrder(r.files);
        current = r.hash;
        const first = pickEpisode(Object.values(store.get(PROGRESS_KEY, {})), r.hash, files);
        if (files.length > 1) playlist.set(entries(r.hash), { tag: r.hash, start: first.name });
        else { playlist.set([]); open(linkFor(r.hash, first)); }
    } catch (err) {
        say(t("couldn't open the torrent: ") + err.message);
    }
}

// A magnet link, or a link to a .torrent, pasted in the link box
export const openLink = (link) => start(() => postJson("/api/torrent",
    isMagnet(link) ? { magnet: link.trim() } : { url: link.trim() }));

// A .torrent file picked or dropped
export const openTorrentFile = (file) => start(async () => {
    const res = await fetch("/api/torrent", { method: "POST", headers: { "Content-Type": "application/x-bittorrent" }, body: file });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `request failed (${res.status})`);
    return body;
});

// ---------- several audio tracks ----------

// a container lists its tracks at the start, but fonts packed into an anime .mkv can come before
// them and take tens of MB: so a bigger piece when the first one wasn't enough
const PROBE_BYTES = [8 * 1024 * 1024, 64 * 1024 * 1024];
let audioFor = null;                    // {link, probe, native, loading, loaded, failed} of the episode playing
const playingLink = () => el.video.currentSrc.replace(location.origin, "");
const fileName = (link) => decodeURIComponent(link.split("/").pop());
const savedTrack = (link) => (store.get(PROGRESS_KEY, {})[`url:${link}`] || {}).audioTrack;

const isMkv = (link) => /\.(mkv|webm)$/i.test(fileName(link));

async function wholeFile(link) {
    const res = await fetch(link);
    if (!res.ok) throw new Error(`request failed (${res.status})`);
    return new File([await res.blob()], fileName(link));
}

async function probeAudio(link) {
    const a = audioFor = { link, probe: null, native: false, loading: false, loaded: false };
    if (ui.audio) ui.audio.hidden = true;
    // the player switches tracks itself (the desktop app): the language you learn plays now, no waiting.
    // It reads the track list on its own, so an .mkv needs no probe then.
    const native = await dualAudio.loadStream([], savedTrack(link));
    if (audioFor !== a) return;
    a.native = native;
    if (native && isMkv(link)) return;
    try {
        for (const bytes of PROBE_BYTES) {
            const res = await fetch(link, { headers: { Range: `bytes=0-${bytes - 1}` } });
            const start = await res.blob();
            if (audioFor !== a) return;
            a.probe = await dualAudio.probeTracks(new File([start], fileName(link)));
            if (audioFor !== a || !a.probe) return;
            if (a.probe.audio.length || start.size < bytes) break;   // found them, or that was the whole file
        }
        if (a.native || !a.probe.needsSwitch || !ui.audio) return;
        ui.audio.hidden = false;
        ui.audio.textContent = t("This episode also has {lang} audio: akko switches to it as soon as the episode has finished downloading.")
            .replace("{lang}", t(learningEnglish() ? "English" : "Japanese"));
    } catch { /* no probe: the episode plays as the browser picks */ }
}

async function loadSubtitles(a) {
    const { link } = a;
    const from = `/api/torrent/${hashOf(link)}/subs/${indexOf(link)}`;
    a.loading = true;
    dualAudio.fileOnDemand(() => wholeFile(link));
    try {
        const tracks = await getJson(from);
        if (audioFor !== a || playingLink() !== link) return;
        a.loaded = true;
        dualAudio.offerSubtitles(tracks, (n) => getJson(`${from}/${n}`));
    } catch (err) {
        console.warn("torrent: couldn't read the subtitles inside the episode", err);
        a.failed = true;
    } finally {
        a.loading = false;
    }
}

// The whole episode is here: to the audio switcher, when it has more than one audio track or text
// subtitles inside (otherwise there's nothing to gain from reading it all into the page)
async function loadWhole(link) {
    const a = audioFor;
    if (!a || a.link !== link || a.loaded || a.loading || a.failed) return;
    if (isMkv(link) && (a.native || (a.probe && a.probe.audio.length === 1))) return loadSubtitles(a);
    if (!a.probe) return;
    // already switched while it played: reading it all is only worth it for its subtitles. A probe that
    // found no tracks at all couldn't read the start: then the whole file is the only way to know.
    const textSubs = a.probe.subtitles.some(dualAudio.isTextSubtitle);
    if (a.native && !textSubs) return;
    if (a.probe.audio.length === 1 && !textSubs) return;
    if (!a.probe.audio.length && (!/\.mkv$/i.test(link) || el.video.audioTracks?.length < 2)) return;
    a.loading = true;
    try {
        const whole = await wholeFile(link);
        if (audioFor !== a || playingLink() !== link) return;
        a.loaded = true;
        if (ui.audio) ui.audio.hidden = true;
        dualAudio.load(whole, savedTrack(link));
    } catch (err) {
        // reading a whole episode into the page can fail on a big one: say why, and don't fetch it
        // again every two seconds
        console.warn("torrent: couldn't read the finished episode for the audio switcher", err);
        a.failed = true;
    } finally {
        a.loading = false;
    }
}

// Near the end of an episode, ask for the start of the next one: the server then fetches it while
// this one finishes, so "Next episode" plays at once
function prefetchNext() {
    if (!current || !(el.video.duration > 0) || el.video.currentTime / el.video.duration < PREFETCH_AT) return;
    const next = playlist.peekNext();
    if (!next || next.index === undefined || playlist.tag() !== current) return;
    const link = linkFor(current, next);
    if (prefetched === link) return;
    prefetched = link;
    fetch(link, { headers: { Range: "bytes=0-65535" } }).then((r) => r.body && r.body.cancel()).catch(() => {});
}

export function init({ openUrl }) {
    open = openUrl;
    if (!ui.bar) return;
    ui.del.addEventListener("click", async () => {
        if (!current || !confirm(t("stop this torrent and delete what it downloaded?"))) return;
        const hash = current;
        leaving();
        await fetch(`/api/torrent/${hash}`, { method: "DELETE" }).catch(() => {});
        say("");
    });
    el.video.addEventListener("timeupdate", prefetchNext);
    window.addEventListener("pagehide", () => leaving());
}
