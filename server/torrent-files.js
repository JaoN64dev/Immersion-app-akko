const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { DATA, readJson } = require('./paths');

const DIR = path.join(DATA, 'torrents');
const INDEX = path.join(DIR, 'index.json');
const VIDEO = /\.(mkv|mp4|m4v|webm|mov|avi|ts)$/i;

const inside = (rel) => {
    const full = path.resolve(DIR, rel);
    return full.startsWith(path.resolve(DIR) + path.sep) ? full : null;
};

const SAMPLES = 9;
function filledSamples(full, length, margin = 0) {
    const file = fs.openSync(full, 'r');
    try {
        const some = Buffer.alloc(4096);
        let filled = 0;
        for (let i = 1; i <= SAMPLES; i++) {
            const read = fs.readSync(file, some, 0, some.length, margin + Math.floor(((length - 2 * margin) * i) / (SAMPLES + 1)));
            if (some.subarray(0, read).some((b) => b)) filled++;
        }
        return filled;
    } finally { fs.closeSync(file); }
}

function usedBy(rel) {
    try {
        const full = inside(rel);
        const s = fs.statSync(full);
        if (!s.isFile()) return 0;
        const used = Math.min(s.size, s.blocks * 512);
        return used < s.size / 2 && filledSamples(full, s.size) > SAMPLES / 2 ? s.size : used;
    } catch { return 0; }
}

const isHere = (rel) => {
    try { return usedBy(rel) > fs.statSync(inside(rel)).size / 2; } catch { return false; }
};

function isLeftover(file, pieceLength) {
    try {
        const full = inside(file.path);
        const s = fs.statSync(full);
        return s.blocks * 512 <= 2 * pieceLength + 65536 && s.size > 4 * pieceLength && !filledSamples(full, s.size, pieceLength);
    } catch { return false; }
}

function walk(rel) {
    const full = inside(rel);
    if (!full) return [];
    try {
        if (!fs.statSync(full).isDirectory()) return [rel];
        return fs.readdirSync(full).flatMap((name) => walk(path.join(rel, name)));
    } catch { return []; }
}

function kept() {
    return Object.entries(readJson(INDEX, {})).map(([hash, t]) => {
        const indexOf = new Map(((t.layout || {}).files || []).map((f, i) => [path.normalize(f.path), i]));
        const files = walk(t.name || '').filter((f) => VIDEO.test(f) && isHere(f)).map((f) => ({
            path: f, name: path.basename(f), index: indexOf.get(path.normalize(f)) ?? null, size: usedBy(f),
        }));
        return { hash, name: t.name, added: t.added, files };
    }).sort((a, b) => b.added - a.added);
}

const layoutOf = (torrent) => ({
    pieceLength: torrent.pieceLength,
    files: torrent.files.map((f) => ({ path: f.path, offset: f.offset, length: f.length })),
});

function edges(layout, file, needed) {
    const size = layout.pieceLength;
    const end = file.offset + file.length;
    const firstEnd = Math.min(end, Math.ceil(file.offset / size) * size);
    const lastStart = Math.max(file.offset, Math.floor(end / size) * size);
    const shares = (from, to) => needed.some((f) => f !== file && f.offset < to && f.offset + f.length > from);
    const ranges = [];
    if (firstEnd > file.offset && shares(firstEnd - size, firstEnd)) ranges.push([0, firstEnd - file.offset]);
    if (end > lastStart && shares(lastStart, lastStart + size)) ranges.push([lastStart - file.offset, file.length]);
    return ranges;
}

const makeSparse = (full) => (process.platform !== 'win32' ? Promise.resolve(true)
    : new Promise((done) => execFile('fsutil', ['sparse', 'setflag', full], { windowsHide: true }, (err) => done(!err))));

async function hollow(rel, length, ranges) {
    const full = inside(rel);
    const old = await fs.promises.open(full, 'r');
    const parts = [];
    try {
        for (const [from, to] of ranges) {
            const { buffer, bytesRead } = await old.read(Buffer.alloc(to - from), 0, to - from, from);
            if (bytesRead === to - from) parts.push([from, buffer]);
        }
    } finally { await old.close(); }
    await fs.promises.unlink(full);
    if (!parts.length) return;
    await fs.promises.writeFile(full, '');
    if (!await makeSparse(full)) { await fs.promises.unlink(full); return; }
    const file = await fs.promises.open(full, 'r+');
    try {
        await file.truncate(length);
        for (const [from, buffer] of parts) await file.write(buffer, 0, buffer.length, from);
    } finally { await file.close(); }
}

async function free(layout, paths) {
    const wanted = new Set(paths.map((p) => path.normalize(String(p))));
    const going = layout.files.filter((f) => VIDEO.test(f.path) && wanted.has(path.normalize(f.path)) && isHere(f.path));
    const needed = layout.files.filter((f) => VIDEO.test(f.path) && !going.includes(f) && isHere(f.path));
    const leftovers = layout.files.filter((f) => VIDEO.test(f.path) && !going.includes(f) && isLeftover(f, layout.pieceLength));
    for (const f of leftovers) await hollow(f.path, f.length, edges(layout, f, needed));
    let freed = 0;
    for (const f of going) {
        const before = usedBy(f.path);
        const left = edges(layout, f, needed);
        await hollow(f.path, f.length, left);
        freed += before - left.reduce((n, [from, to]) => n + to - from, 0);
    }
    return freed;
}

module.exports = { DIR, INDEX, VIDEO, kept, layoutOf, edges, free };
