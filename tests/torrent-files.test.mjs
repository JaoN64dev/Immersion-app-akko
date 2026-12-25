import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { watchedFiles } from '../scripts/player/torrent-episodes.js';

const require = createRequire(import.meta.url);
process.env.AKKO_OFFLINE = '1';
process.env.AKKO_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'akko-files-test-'));

const express = require('express');
const files = require('../server/torrent-files.js');
const downloads = require('../server/torrent-process.js');
const { infoHashOf } = require('../server/torrent.js');
const { default: WebTorrent } = await import('webtorrent');

const MB = 1024 * 1024;
const LENGTH = 6 * MB + 12345;
const names = ['Show - 01.mkv', 'Show - 02.mkv', 'Show - 03.mkv'];
const episode = names.map(() => crypto.randomBytes(LENGTH));
let server, base, hash, torrentFile;
const at = (i) => path.join(files.DIR, 'Show', names[i]);
const used = (i) => fs.statSync(at(i)).blocks * 512;
const free = async (paths, to = hash) => fetch(`${base}/${to}/free`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ paths }) });

before(async () => {
    fs.mkdirSync(path.join(files.DIR, 'Show'), { recursive: true });
    names.forEach((n, i) => fs.writeFileSync(at(i), episode[i]));
    const maker = new WebTorrent({ dht: false, tracker: false, lsd: false, utp: false });
    torrentFile = await new Promise((r) => maker.seed(path.join(files.DIR, 'Show'), { announce: [], pieceLength: MB }, (t) => r(Buffer.from(t.torrentFile))));
    await new Promise((r) => maker.destroy(r));
    hash = infoHashOf(torrentFile);
    const app = express();
    app.use('/api/torrent', downloads.router);
    await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}/api/torrent`;
});

after(async () => {
    const pid = downloads.pid();
    downloads.stop();
    server.close();
    for (let i = 0; i < 50; i++) {
        try { process.kill(pid, 0); } catch { break; }
        await new Promise((r) => setTimeout(r, 50));
    }
    fs.rmSync(process.env.AKKO_DATA, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test('the list of downloads needs no download process', async () => {
    assert.deepEqual(await (await fetch(base)).json(), []);
    assert.equal(downloads.pid(), null);
});

test('downloads run in their own process and stream exact bytes through it', { timeout: 60e3 }, async () => {
    const r = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/x-bittorrent' }, body: torrentFile });
    const body = await r.json();
    assert.equal(r.status, 200, body.error);
    assert.notEqual(downloads.pid(), process.pid);
    const part = await fetch(`${base}/${hash}/1/x.mkv`, { headers: { Range: 'bytes=5000-2000000' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), `bytes 5000-2000000/${LENGTH}`);
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), episode[1].subarray(5000, 2000001));
    assert.equal((await fetch(`${base}/not-a-hash/0/x.mkv`)).status, 400);
    const [kept] = await (await fetch(base)).json();
    assert.deepEqual(kept.files.map((f) => [f.name, f.index]), names.map((n, i) => [n, i]));
});

test('deleting an episode frees its space and leaves its neighbours whole', { timeout: 60e3 }, async () => {
    const r = await free([path.join('Show', names[1])]);
    const { freed } = await r.json();
    assert.equal(r.status, 200);
    assert.ok(freed > 4 * MB, `${freed} bytes freed`);
    if (fs.existsSync(at(1))) assert.ok(used(1) <= 2 * MB + 65536);
    const [kept] = await (await fetch(base)).json();
    assert.deepEqual(kept.files.map((f) => f.index), [0, 2]);
    const list = await (await fetch(`${base}/${hash}/files`)).json();
    assert.deepEqual(list.files.map((f) => f.progress === 100), [true, false, true], 'the pieces shared with the deleted one are still here');
    const whole = await fetch(`${base}/${hash}/2/x.mkv`);
    assert.deepEqual(Buffer.from(await whole.arrayBuffer()), episode[2]);
});

test('an episode downloaded again counts as here again', { timeout: 60e3 }, async () => {
    await fetch(`${base}/${hash}/stop`, { method: 'POST' });
    fs.writeFileSync(at(1), episode[1], { flag: 'r+' });
    const [kept] = await (await fetch(base)).json();
    assert.deepEqual(kept.files.map((f) => f.size >= LENGTH), [true, true, true]);
    await free([path.join('Show', names[1])]);
    assert.deepEqual((await (await fetch(base)).json())[0].files.map((f) => f.index), [0, 2]);
});

test('the first or last piece of an episode is not a downloaded episode', { timeout: 60e3 }, async () => {
    await fetch(`${base}/${hash}/stop`, { method: 'POST' });
    const listed = async () => (await (await fetch(base)).json())[0].files.map((f) => f.index);
    fs.writeFileSync(at(1), episode[1].subarray(0, MB));
    assert.deepEqual(await listed(), [0, 2], 'only its start');
    const end = Buffer.alloc(LENGTH);
    episode[1].copy(end, LENGTH - MB, LENGTH - MB);
    fs.writeFileSync(at(1), end);
    assert.deepEqual(await listed(), [0, 2], 'only its end');
    await free([]);
    if (fs.existsSync(at(1))) assert.ok(used(1) <= 2 * MB + 65536, 'the empty space is given back');
    const whole = await fetch(`${base}/${hash}/2/x.mkv`);
    assert.deepEqual(Buffer.from(await whole.arrayBuffer()), episode[2]);
});

test('only episodes of that torrent can be deleted', { timeout: 60e3 }, async () => {
    fs.writeFileSync(path.join(process.env.AKKO_DATA, 'mine.mkv'), 'x');
    assert.deepEqual(await (await free(['../mine.mkv', 'Show', '..', path.join('Show', 'other.mkv')])).json(), { freed: 0 });
    assert.ok(fs.existsSync(path.join(process.env.AKKO_DATA, 'mine.mkv')));
    assert.ok(fs.existsSync(at(0)));
    assert.equal((await free([], '0'.repeat(40))).status, 404);
});

test('deleting every episode leaves nothing behind but the torrent itself', { timeout: 60e3 }, async () => {
    await free(names.map((n) => path.join('Show', n)));
    names.forEach((n, i) => assert.equal(fs.existsSync(at(i)), false));
    const [kept] = await (await fetch(base)).json();
    assert.deepEqual([kept.hash, kept.files], [hash, []]);
    assert.equal((await (await fetch(`${base}/${hash}/files`)).json()).files.length, 3);
});

test('the download process starts again after it dies', { timeout: 60e3 }, async () => {
    const first = downloads.pid();
    process.kill(first);
    while (downloads.pid() === first) await new Promise((r) => setTimeout(r, 20));
    assert.equal((await fetch(`${base}/${hash}/files`)).status, 200);
    assert.notEqual(downloads.pid(), first);
});

test('watched means seen to the end, by the episode and not only its name', () => {
    const rec = (index, videoName, time) => ({ url: `/api/torrent/${hash}/${index}/x`, videoName, time, duration: 100 });
    const list = [{ name: '01.mkv', index: 0 }, { name: '01.mkv', index: 1 }, { name: '02.mkv', index: 2 }];
    assert.deepEqual(watchedFiles([rec(1, '01.mkv', 95), rec(2, '02.mkv', 40)], hash, list), [list[1]]);
    const old = list.map((f) => ({ ...f, index: null }));
    assert.deepEqual(watchedFiles([rec(1, '01.mkv', 95), rec(2, '02.mkv', 95)], hash, old), [old[2]], 'two files with one name: neither');
    assert.deepEqual(watchedFiles([rec(0, '01.mkv', 95)], 'f'.repeat(40), list), []);
});
