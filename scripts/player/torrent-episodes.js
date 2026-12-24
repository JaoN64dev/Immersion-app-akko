// Which episode of a batch torrent to open (pure, tests/torrent-episodes.test.mjs).
// records: the "continue watching" records ({url, time, duration, updated}); hash: the torrent's;
// files: its episodes in watching order ({index, name}). The one watched last, or the one after it
// when that one was finished; the first episode when none of them was watched yet.

import { episodeOf, seasonFromFile } from "../core/utils.js";

const EXTRA_FOLDER = /^(nc|ncop|nced|extras?|bonus|menus?|creditless|trailers?)$/i;
const EXTRA_NAME = /^\s*(op|ed)\b|\b(ncop|nced|creditless|trailer|pv\d*|menu)\b/i;
const SPECIAL = /\b(ova|oad|ona|specials?|movie)\b/i;
const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

function placeOf(file) {
    const folders = String(file.path || "").split(/[\\/]/).slice(1, -1);
    const name = file.name.replace(/\[[^\]]*\]|\([^)]*\)/g, " ");
    const season = seasonFromFile(file.name) ?? [...folders].reverse().map(seasonFromFile).find((s) => s !== null) ?? 1;
    return {
        extra: Number(EXTRA_NAME.test(name) || folders.some((f) => EXTRA_FOLDER.test(f.trim()))),
        season,
        special: Number(SPECIAL.test(name) || folders.some((f) => /^(specials?|ovas?)$/i.test(f.trim()))),
        folder: folders.join("/"),
        episode: episodeOf(file.name) ?? 1e9,
    };
}

export function watchingOrder(files) {
    return files.map((file) => ({ file, at: placeOf(file) })).sort(({ file: a, at: x }, { file: b, at: y }) =>
        x.extra - y.extra || x.season - y.season || x.special - y.special || natural(x.folder, y.folder)
        || x.episode - y.episode || natural(a.path || a.name, b.path || b.name)).map(({ file }) => file);
}

const LINK = /^\/api\/torrent\/([a-f0-9]{40})\/(\d+)\//;
export const FINISHED = 0.9;            // watched this far: the episode counts as seen

export function watchedFiles(records, hash, files) {
    const done = (records || []).filter((r) => r && typeof r.url === "string" && (LINK.exec(r.url) || [])[1] === hash
        && r.duration > 0 && r.time / r.duration >= FINISHED);
    const indexes = new Set(done.map((r) => Number(LINK.exec(r.url)[2])));
    const names = new Set(done.map((r) => r.videoName));
    return files.filter((f) => (f.index === null
        ? names.has(f.name) && files.filter((x) => x.name === f.name).length === 1
        : indexes.has(f.index)));
}

export function pickEpisode(records, hash, files) {
    if (!files.length) return null;
    const mine = (records || [])
        .filter((r) => r && typeof r.url === "string" && (LINK.exec(r.url) || [])[1] === hash)
        .sort((a, b) => (b.updated || 0) - (a.updated || 0));
    for (const r of mine) {
        const at = files.findIndex((f) => f.index === Number(LINK.exec(r.url)[2]));
        if (at < 0) continue;
        const done = r.duration > 0 && r.time / r.duration >= FINISHED;
        return done && at + 1 < files.length ? files[at + 1] : files[at];
    }
    return files[0];
}
