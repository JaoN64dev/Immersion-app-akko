import { episodeOf, seasonFromFile, titleFromFile } from "../core/utils.js";

export const seasonOf = (name) => seasonFromFile(name) ?? 1;

export const seriesOf = (hash, videoName) => hash || titleFromFile(videoName).toLowerCase();

const shape = (name) => name.toLowerCase().replace(/\d+/g, "#");

function alike(a, b) {
    const x = shape(a), y = shape(b);
    if (x === y) return 1;
    const parts = new Set(x.split(/[^\p{L}\p{N}#]+/u).filter(Boolean));
    const others = new Set(y.split(/[^\p{L}\p{N}#]+/u).filter(Boolean));
    const shared = [...parts].filter((p) => others.has(p)).length;
    return shared / Math.max(parts.size, others.size, 1);
}

export function sameRelease(names, episode, last) {
    if (episode === null || episodeOf(last) === null) return null;
    const best = names
        .filter((n) => episodeOf(n) === episode && seasonFromFile(n) === seasonFromFile(last))
        .map((name) => ({ name, score: alike(name, last) }))
        .sort((a, b) => b.score - a.score)[0];
    return best && best.score >= 0.6 ? best.name : null;
}
