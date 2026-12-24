// Watching from a magnet link: the torrent runs here (webtorrent, TCP/UDP + DHT, which is where
// nyaa's peers are; a browser could only reach the few WebRTC ones), only the episode you pick is
// downloaded, in playback order, and the player gets it as a plain video URL with seeking.
//
//   POST   /api/torrent   {magnet} | {url of a .torrent} | the .torrent itself  -> its video files
//   GET    /api/torrent                                -> the torrents akko kept (for the list / delete)
//   GET    /api/torrent/:hash                          -> speed, peers, how much of each episode is here
//   GET    /api/torrent/:hash/files                    -> its episodes, starting it again if it was stopped
//   GET    /api/torrent/:hash/:index/:name             -> the episode itself (Range requests, for seeking)
//   GET    /api/torrent/:hash/subs/:index              -> the subtitle tracks inside a finished .mkv (server/mkv-subs.js)
//   GET    /api/torrent/:hash/subs/:index/:n           -> one of them, as {text, ext}
//   POST   /api/torrent/:hash/stop                     -> stop sharing it (the files stay)
//   POST   /api/torrent/:hash/free  {paths}            -> delete some of its episodes, the rest stays (server/torrent-files.js)
//   DELETE /api/torrent/:hash                          -> stop and delete its files
//
// All of this runs in a process of its own (server/torrent-process.js), so downloading and checking
// files can't hold up the window or the rest of the server.
//
// Downloaded episodes stay in <data>/torrents, so the features that need the whole file (subtitles
// from audio, the Japanese audio track) can use them afterwards. A torrent shares pieces with
// other people while it runs — that is how BitTorrent works — so the upload is kept low, only one
// torrent runs at a time, and it stops when the episode is closed or nothing has played for a while.

const fs = require('fs');
const path = require('path');
const express = require('express');
const { readJson, writeJson } = require('./paths');
const mkvSubs = require('./mkv-subs');
const { DIR, INDEX, VIDEO, kept, layoutOf, free } = require('./torrent-files');

const UPLOAD_LIMIT = 100 * 1024;          // bytes per second shared with others while one plays
const IDLE_MS = 5 * 60e3;                 // nothing streamed or asked for this long: stop sharing
const READY_MS = 90e3;                    // how long to wait for the torrent's info from its peers
const TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', mkv: 'video/webm', avi: 'video/x-msvideo', ts: 'video/mp2t' };
// (an .mkv goes out as webm: browsers play Matroska through their WebM reader, but refuse the
//  video/x-matroska type outright)

const natural = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
const validHash = (h) => /^[a-f0-9]{40}$/.test(String(h || ''));
const isMagnet = (m) => /^magnet:\?/i.test(m) && /xt=urn:btih:[a-z0-9]{32,40}/i.test(m);

// ---------- the torrents akko kept ----------

const readIndex = () => readJson(INDEX, {});
const writeIndex = (index) => writeJson(INDEX, index, { pretty: true });

// ---------- the client, made on first use ----------

let clientP = null;
const client = () => (clientP ||= import('webtorrent').then(({ default: WebTorrent }) => {
    // AKKO_OFFLINE (tests, no network): only the peers a magnet names itself (x.pe), no DHT or trackers
    const offline = process.env.AKKO_OFFLINE ? { dht: false, tracker: false, lsd: false, utp: false, natUpnp: false, natPmp: false } : {};
    const c = new WebTorrent({ uploadLimit: UPLOAD_LIMIT, maxConns: 60, ...offline });
    c.on('error', (err) => console.error('torrent:', err.message));
    return c;
}));

let lastUsed = Date.now();
const touch = () => { lastUsed = Date.now(); };

// only one torrent shares at a time: starting one stops the others (their files stay)
async function stopOthers(keep) {
    const c = await client();
    for (const t of [...c.torrents]) if (t.infoHash !== keep) t.destroy({ destroyStore: false });
}

function whenReady(torrent) {
    if (torrent.ready) return Promise.resolve(torrent);
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('no peers sent the torrent\'s file list in 90 seconds: it may have no seeders')), READY_MS);
        torrent.once('ready', () => { clearTimeout(timer); resolve(torrent); });
        torrent.once('error', (err) => { clearTimeout(timer); reject(err); });
    });
}

// ---------- .torrent files ----------
// A .torrent is bencoded; its info-hash (the torrent's id, the same one a magnet link carries) is the
// sha1 of the raw bytes of its "info" dictionary. Reading just enough bencode to find those bytes
// also tells a real .torrent from anything else.

function bencodeEnd(buf, at) {
    const c = buf[at];
    if (c === 0x69) {                                                       // i…e
        const e = buf.indexOf(0x65, at);
        if (e < 0) throw new Error('cut short');
        return e + 1;
    }
    if (c === 0x6c || c === 0x64) {                                         // l…e, d…e
        let p = at + 1;
        while (buf[p] !== 0x65) { if (p >= buf.length) throw new Error('cut short'); p = bencodeEnd(buf, p); }
        return p + 1;
    }
    if (c >= 0x30 && c <= 0x39) {                                           // <length>:<bytes>
        const colon = buf.indexOf(0x3a, at);
        const length = Number(buf.toString('latin1', at, colon));
        if (colon < 0 || !Number.isInteger(length) || colon + 1 + length > buf.length) throw new Error('cut short');
        return colon + 1 + length;
    }
    throw new Error('not bencode');
}

function infoHashOf(bytes) {
    try {
        if (!(bytes instanceof Uint8Array)) return null;                    // a Buffer, or WebTorrent's Uint8Array
        const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (buf[0] !== 0x64) return null;
        let p = 1;
        while (p < buf.length && buf[p] !== 0x65) {
            const keyEnd = bencodeEnd(buf, p);
            const key = buf.toString('latin1', buf.indexOf(0x3a, p) + 1, keyEnd);
            const valueEnd = bencodeEnd(buf, keyEnd);
            if (key === 'info') return require('crypto').createHash('sha1').update(buf.subarray(keyEnd, valueEnd)).digest('hex');
            p = valueEnd;
        }
    } catch { /* not a torrent */ }
    return null;
}

// What to give webtorrent for a torrent akko kept: the .torrent saved next to it, or its magnet
function sourceOf(hash) {
    const entry = readIndex()[hash] || {};
    if (entry.torrentFile) {
        try { return fs.readFileSync(path.join(DIR, entry.torrentFile)); } catch { /* deleted by hand */ }
    }
    return entry.magnet || null;
}

// The running torrent for a magnet link, a .torrent file's bytes, or the hash of one akko kept —
// added (or resumed from the files already on disk) if needed
async function open(from) {
    const c = await client();
    let hash = Buffer.isBuffer(from) ? infoHashOf(from) : validHash(from) ? from : null;
    const source = Buffer.isBuffer(from) || !validHash(from) ? from : sourceOf(hash);
    if (!source) throw Object.assign(new Error('akko doesn\'t know that torrent any more: open its magnet link or .torrent again'), { status: 404 });
    let torrent = hash ? await c.get(hash) : null;
    if (!torrent && !Buffer.isBuffer(source)) torrent = await c.get(source);
    if (!torrent) {
        fs.mkdirSync(DIR, { recursive: true });
        torrent = c.add(source, { path: DIR, deselect: true });
    }
    await whenReady(torrent);
    hash = torrent.infoHash;
    await stopOthers(hash);
    const index = readIndex();
    const entry = index[hash] ||= { name: torrent.name, added: Date.now(), ...(Buffer.isBuffer(source) ? {} : { magnet: source }) };
    if (!entry.torrentFile || !entry.layout) {
        entry.torrentFile = `${hash}.torrent`;
        entry.layout = layoutOf(torrent);
        fs.writeFileSync(path.join(DIR, entry.torrentFile), Buffer.isBuffer(source) ? source : torrent.torrentFile);
        writeIndex(index);
    }
    touch();
    return torrent;
}

// a .torrent from a link (nyaa's download button): fetched here, http(s) only, small
async function fetchTorrent(url) {
    let u;
    try { u = new URL(url); } catch { throw new Error('that doesn\'t look like a link'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('only http and https links');
    const res = await fetch(u.href, { redirect: 'follow', signal: AbortSignal.timeout(30e3), headers: { 'User-Agent': 'Mozilla/5.0 (akko immersion player)' } })
        .catch((err) => { throw new Error(err.name === 'TimeoutError' ? 'the site took too long to answer' : `couldn't reach it (${err.message})`); });
    if (!res.ok) throw new Error(`the site answered ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 5e6) throw new Error('that file is too big to be a .torrent');
    if (!infoHashOf(buf)) throw new Error('that link isn\'t a .torrent file');
    return buf;
}

const videos = (torrent) => torrent.files
    .map((f, index) => ({ index, name: f.name, path: f.path, length: f.length, progress: Math.round(f.progress * 1000) / 10 }))
    .filter((f) => VIDEO.test(f.name))
    .sort((a, b) => natural(a.path, b.path));

// ---------- routes ----------

const router = express.Router();
const fail = (res, err) => res.status(err.status || 400).json({ error: err.message });

// {magnet}, {url} of a .torrent (nyaa's download link), or the .torrent file itself as the body
router.post('/', express.raw({ type: ['application/x-bittorrent', 'application/octet-stream'], limit: '5mb' }), express.json(), async (req, res) => {
    try {
        let from;
        if (Buffer.isBuffer(req.body)) {
            if (!infoHashOf(req.body)) return res.status(400).json({ error: 'that isn\'t a .torrent file' });
            from = req.body;
        } else if (req.body && req.body.url) {
            from = await fetchTorrent(String(req.body.url).trim());
        } else {
            from = String((req.body && req.body.magnet) || '').trim();
            if (!isMagnet(from)) return res.status(400).json({ error: 'that isn\'t a magnet link (magnet:?xt=urn:btih:…)' });
        }
        const t = await open(from);
        const files = videos(t);
        if (!files.length) return res.status(400).json({ error: 'there is no video in that torrent' });
        res.json({ hash: t.infoHash, name: t.name, files });
    } catch (err) { fail(res, err); }
});

router.get('/', (req, res) => res.json(kept()));

router.get('/:hash', async (req, res) => {
    if (!validHash(req.params.hash)) return res.status(400).json({ error: 'bad torrent' });
    const c = await client();
    const t = await c.get(req.params.hash);
    if (!t) return res.json({ running: false });
    touch();
    res.json({
        running: true, ready: t.ready, name: t.name, peers: t.numPeers,
        down: Math.round(t.downloadSpeed), up: Math.round(t.uploadSpeed),
        files: t.ready ? videos(t) : [],
    });
});

router.get('/:hash/files', async (req, res) => {
    if (!validHash(req.params.hash)) return res.status(400).json({ error: 'bad torrent' });
    try { res.json({ files: videos(await open(req.params.hash)) }); } catch (err) { fail(res, err); }
});

async function finishedMkv(req) {
    if (!validHash(req.params.hash)) throw new Error('bad torrent');
    const torrent = await open(req.params.hash);
    const file = torrent.files[Number(req.params.index)];
    if (!file || !/\.(mkv|webm)$/i.test(file.name)) throw Object.assign(new Error('that isn\'t an .mkv episode'), { status: 404 });
    if (file.progress < 1) throw Object.assign(new Error('the episode is still downloading'), { status: 409 });
    return path.join(torrent.path, file.path);
}

router.get('/:hash/subs/:index', async (req, res) => {
    try { res.json(await mkvSubs.list(await finishedMkv(req))); } catch (err) { fail(res, err); }
});

router.get('/:hash/subs/:index/:n', async (req, res) => {
    try { res.json(await mkvSubs.extract(await finishedMkv(req), Number(req.params.n))); } catch (err) { fail(res, err); }
});

router.get('/:hash/:index/:name', async (req, res) => {
    if (!validHash(req.params.hash)) return res.status(400).end();
    let torrent;
    try { torrent = await open(req.params.hash); } catch (err) { return fail(res, err); }
    const file = torrent.files[Number(req.params.index)];
    if (!file || !VIDEO.test(file.name)) return res.status(404).end();
    file.select();
    touch();

    const size = file.length;
    const type = TYPES[path.extname(file.name).slice(1).toLowerCase()] || 'application/octet-stream';
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let start = 0, end = size - 1;
    if (range) {
        if (range[1]) start = Number(range[1]);
        if (range[2]) end = Math.min(Number(range[2]), size - 1);
        if (!range[1] && range[2]) { start = Math.max(0, size - Number(range[2])); end = size - 1; }  // the last N bytes
        if (start > end || start >= size) return res.status(416).set('Content-Range', `bytes */${size}`).end();
    }
    res.status(range ? 206 : 200).set({
        'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
        ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    });
    if (req.method === 'HEAD') return res.end();
    const stream = file.createReadStream({ start, end });
    stream.on('data', touch);
    stream.on('error', () => res.destroy());
    req.on('close', () => stream.destroy());
    stream.pipe(res);
});

router.post('/:hash/stop', async (req, res) => {
    if (!validHash(req.params.hash)) return res.status(400).end();
    const c = await client();
    const t = await c.get(req.params.hash);
    if (t) t.destroy({ destroyStore: false });
    res.json({ ok: true });
});

router.post('/:hash/free', express.json(), async (req, res) => {
    const { hash } = req.params;
    if (!validHash(hash)) return res.status(400).json({ error: 'bad torrent' });
    const paths = Array.isArray(req.body && req.body.paths) ? req.body.paths : [];
    try {
        const c = await client();
        if (!(readIndex()[hash] || {}).layout) {
            if (c.torrents.some((t) => t.infoHash !== hash)) throw Object.assign(new Error('close the episode that is playing first'), { status: 409 });
            await open(hash);
        }
        const t = await c.get(hash);
        if (t) await new Promise((r) => t.destroy({ destroyStore: false }, r));
        res.json({ freed: await free(readIndex()[hash].layout, paths) });
    } catch (err) { fail(res, err); }
});

router.delete('/:hash', async (req, res) => {
    const hash = req.params.hash;
    if (!validHash(hash)) return res.status(400).end();
    const index = readIndex();
    const entry = index[hash];
    const c = clientP ? await client() : null;
    const t = c && await c.get(hash);
    if (t) await new Promise((r) => t.destroy({ destroyStore: true }, r));
    else if (entry && entry.name) {
        // not running: remove what it downloaded (only ever inside the torrents folder)
        const target = path.resolve(DIR, entry.name);
        if (target.startsWith(path.resolve(DIR) + path.sep)) fs.rmSync(target, { recursive: true, force: true });
    }
    if (entry && entry.torrentFile) fs.rmSync(path.join(DIR, `${hash}.torrent`), { force: true });
    delete index[hash];
    writeIndex(index);
    res.json({ ok: true });
});

// nothing played or asked about for a while (the tab was closed, the computer slept): stop sharing
setInterval(async () => {
    if (!clientP || Date.now() - lastUsed < IDLE_MS) return;
    const c = await client();
    for (const t of [...c.torrents]) t.destroy({ destroyStore: false });
}, 60e3).unref();

// for tests and shutdown: stop every torrent and the client
async function close() {
    if (!clientP) return;
    const c = await clientP;
    clientP = null;
    await new Promise((r) => c.destroy(r));
}

module.exports = { router, isMagnet, validHash, infoHashOf, DIR, close, client };
