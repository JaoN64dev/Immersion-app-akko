// Getting a video into the player: a local file or a pasted link

import { el } from "../core/dom.js";
import { state } from "../core/state.js";
import { loadScript, timeFormatter } from "../core/utils.js";
import { renderFiles } from "../subtitles/browser.js";
import * as nextSubs from "../subtitles/next-episode.js";
import * as dualAudio from "./dual-audio.js";
import * as progress from "../progress.js";
import { setPresence, tickPresence } from "../core/presence.js";
import * as playlist from "./playlist.js";
import * as torrent from "./torrent.js";
import * as downloads from "./downloads.js";
import { FINISHED } from "./torrent-episodes.js";

const HLS_JS = "https://cdnjs.cloudflare.com/ajax/libs/hls.js/1.5.20/hls.min.js";
let hls = null;

// nextUrl: what opens next, so an episode of the same torrent keeps it running
function resetVideo(nextUrl = "") {
    torrent.leaving(nextUrl);
    if (hls) { hls.destroy(); hls = null; }
    if (el.video.src.startsWith("blob:")) URL.revokeObjectURL(el.video.src);
    el.video.removeAttribute("src");
    dualAudio.reset();
}

export function openFile(file) {
    resetVideo();
    el.video.src = URL.createObjectURL(file);
    state.videoName = file.name;
    const saved = progress.open(`file:${file.name}:${file.size}`, { videoName: file.name });
    videoLoaded();
    dualAudio.load(file, saved && saved.audioTrack);
}

export async function openUrl(url) {
    // a magnet or a .torrent link comes back here as an /api/torrent/… link
    if (torrent.isMagnet(url) || torrent.isTorrentLink(url)) return torrent.openLink(url);
    resetVideo(url);
    state.videoName = decodeURIComponent(url.split("/").pop().split("?")[0]);
    if (/\.m3u8(\?|$)/i.test(url) && !el.video.canPlayType("application/vnd.apple.mpegurl")) {
        await loadScript(HLS_JS);
        hls = new Hls();
        hls.loadSource(url);
        hls.attachMedia(el.video);
    } else {
        el.video.src = url;
    }
    progress.open(`url:${url}`, { videoName: state.videoName, url });
    videoLoaded();
    torrent.attach(url);
}

function videoLoaded() {
    el.stageEmpty.hidden = true;
    updateNowPlaying();
    renderFiles();              // re-highlight subs matching this episode
    nextSubs.onVideo();
}

export function updateNowPlaying() {
    const parts = [];
    if (state.videoName) parts.push("▶ " + state.videoName);
    if (state.subName) parts.push(`字幕: ${state.subName} (${state.cues.length} lines)`);
    el.nowPlaying.textContent = parts.join("   ·   ");
    updatePresence(el.video.paused);
}

// What to show on Discord: the show title if one was picked from AniList, else the file name;
// the episode file and playback position underneath.
function updatePresence(paused, throttled = false) {
    const title = (state.anime && (state.anime.title.native || state.anime.title.romaji)) || state.videoName;
    if (!title) return;
    const time = isFinite(el.video.duration) ? `${timeFormatter(el.video.currentTime)} / ${timeFormatter(el.video.duration)}` : timeFormatter(el.video.currentTime);
    const line = state.anime ? `${state.videoName} — ${time}` : time;
    const payload = { type: 3, details: title, state: (paused ? "⏸ " : "▶ ") + line };
    (throttled ? tickPresence : setPresence)(payload);
}

// For "continue watching": reopen a link, or ask for the local file again
export function reopen(rec) {
    const series = torrent.hashOf(rec.url);
    if (series && rec.duration > 0 && rec.time / rec.duration >= FINISHED) {
        torrent.openSeries(series);
    } else if (rec.url) {
        el.videoUrl.value = rec.url;
        openUrl(rec.url);
    } else {
        // browsers can't reopen a local file by themselves, so ask for it
        el.nowPlaying.textContent = `pick “${rec.videoName}” to continue`;
        el.videoFile.value = "";
        el.videoFile.click();
    }
}

export function init() {
    torrent.init({ openUrl });
    downloads.init();
    // one file, or several (a whole season: they become the playlist, scripts/player/playlist.js)
    el.videoFile.addEventListener("change", () => {
        const files = [...el.videoFile.files];
        const torrentFile = files.find(torrent.isTorrentFile);
        if (torrentFile) { el.videoFile.value = ""; torrent.openTorrentFile(torrentFile); return; }
        if (files.length > 1) playlist.set(files);
        else if (files[0]) { playlist.set([]); openFile(files[0]); }
    });
    el.urlForm.addEventListener("submit", (e) => {
        e.preventDefault();
        const url = el.videoUrl.value.trim();
        if (url) openUrl(url);
    });
    el.video.addEventListener("error", () => {
        el.nowPlaying.textContent = "this video can't be played by the browser (try an .mp4 / .webm, or an .mkv with h264 video)";
    });
    el.video.addEventListener("play", () => updatePresence(false));
    el.video.addEventListener("pause", () => updatePresence(true));
    el.video.addEventListener("timeupdate", () => updatePresence(el.video.paused, true));
}
