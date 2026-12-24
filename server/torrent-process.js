const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { randomUUID } = require('crypto');
const { fork } = require('child_process');
const { createInterface } = require('readline');
const { pipeline } = require('stream');
const express = require('express');
const { kept } = require('./torrent-files');

let running = null;
let child = null;

const newAddress = () => (process.platform === 'win32'
    ? `\\\\.\\pipe\\akko-${randomUUID()}`
    : path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akko-')), 'torrent.sock'));

function start() {
    return running ||= new Promise((resolve, reject) => {
        const address = newAddress();
        const mine = child = fork(path.join(__dirname, 'torrent-child.js'), [address],
            { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], execArgv: [], windowsHide: true });
        createInterface({ input: mine.stdout }).on('line', (line) => console.log(line));
        createInterface({ input: mine.stderr }).on('line', (line) => console.error(line));
        const gone = (err) => {
            if (child === mine) { child = null; running = null; }
            reject(err);
        };
        mine.once('message', () => resolve(address));
        mine.once('error', gone);
        mine.once('exit', (code) => gone(new Error(`the download process stopped (${code})`)));
    });
}

function stop() {
    if (child) child.kill();
    child = null;
    running = null;
}

const router = express.Router();

router.get('/', (req, res) => res.json(kept()));

router.use(async (req, res) => {
    const fail = (err) => {
        if (res.headersSent) res.destroy();
        else res.status(502).json({ error: err.message });
    };
    let socketPath;
    try { socketPath = await start(); } catch (err) { return fail(err); }
    const ask = http.request({ socketPath, agent: false, path: req.url, method: req.method, headers: req.headers }, (answer) => {
        const { connection, 'keep-alive': _, 'transfer-encoding': __, ...headers } = answer.headers;
        res.writeHead(answer.statusCode, headers);
        pipeline(answer, res, () => {});
    });
    ask.on('error', fail);
    res.on('close', () => ask.destroy());
    req.pipe(ask);
});

module.exports = { router, start, stop, pid: () => child && child.pid };
