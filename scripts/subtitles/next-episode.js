import { state } from "../core/state.js";
import { store, getJson, episodeOf } from "../core/utils.js";
import { toast } from "../core/toast.js";
import { keyFor } from "../core/target.js";
import { t } from "../i18n.js";
import { loadSubtitleText, setOffset } from "../player/cues.js";
import { hashOf } from "../player/torrent.js";
import * as progress from "../progress.js";
import { sameRelease, seasonOf, seriesOf } from "./match.js";

const KEY = keyFor("akko-sub-source");
const KEEP = 30;

let last = null;
let kept = false;

const api = (what, params) => getJson(`/api/subs/${what}?${new URLSearchParams(params)}`);
const series = () => seriesOf(hashOf((progress.currentKey() || "").replace(/^url:/, "")), state.videoName || "");

function remember() {
    const id = series();
    if (!last || !id || !state.videoName) return;
    const all = store.get(KEY, {});
    all[id] = { ...last, season: seasonOf(state.videoName), video: progress.currentKey(), at: Date.now() };
    const newest = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, KEEP);
    store.set(KEY, Object.fromEntries(newest));
    kept = true;
}

export function picked(from) {
    last = from;
    kept = false;
    remember();
}

async function find(from, episode) {
    const { source, path, dir } = from;
    if (from.entry) {
        const { entries } = await api("file", { source, path });
        const entry = sameRelease(entries, episode, from.entry);
        return entry && { sub: await api("file", { source, path, entry }), from: { source, path, entry, name: entry } };
    }
    const { files } = await api("files", { source, dir });
    const name = sameRelease(files.map((f) => f.name), episode, from.name);
    const file = name && files.find((f) => f.name === name);
    if (!file || file.ext === "zip") return null;
    return { sub: await api("file", { source, path: file.path }), from: { source, dir, path: file.path, name } };
}

export async function onVideo() {
    if (state.cues.length) {
        if (last && !kept && state.subRaw && state.subRaw.name === last.name) remember();
        return;
    }
    const video = progress.currentKey();
    const from = store.get(KEY, {})[series()];
    if (!from || from.season !== seasonOf(state.videoName)) return;
    try {
        const found = await find(from, episodeOf(state.videoName));
        if (!found || progress.currentKey() !== video || state.cues.length) return;
        const delay = progress.offsetOf(from.video);
        loadSubtitleText(found.sub.text, found.sub.ext, found.sub.name);
        if (delay) setOffset(delay);
        picked(found.from);
        toast(t("subtitles for this episode: {name}").replace("{name}", found.sub.name));
    } catch (err) {
        console.warn("couldn't get this episode's subtitles", err);
    }
}
