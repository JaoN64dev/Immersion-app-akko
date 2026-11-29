// Where the server keeps its files (dictionaries, caches, your OpenSubtitles login).
// Running from the folder (npm start, start-akko.bat): ./data next to server.js.
// The desktop app sets AKKO_DATA to a folder in your user profile, because the installed
// program's own folder can't be written to.

const fs = require('fs');
const path = require('path');

const DATA = process.env.AKKO_DATA || path.join(__dirname, '..', 'data');

// A JSON file, or `fallback` when it's missing or unreadable
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

// Written to a temporary file and renamed over the old one, so a crash or a power cut in the middle
// never leaves half a file (a lost PIN, a lost login). pretty: indented, for files people may open.
function writeJson(file, value, { pretty = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value));
  fs.renameSync(`${file}.tmp`, file);
}

module.exports = { DATA, readJson, writeJson };
