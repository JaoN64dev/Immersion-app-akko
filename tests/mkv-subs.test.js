const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { list, extract } = require('../server/mkv-subs');

const bytes = (hex) => Buffer.from(hex, 'hex');
const num = (n) => bytes(n.toString(16).padStart(n > 0xffff ? 8 : n > 0xff ? 4 : 2, '0'));
function el(id, ...parts) {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : typeof p === 'number' ? num(p) : Buffer.from(p))));
  const size = Buffer.alloc(8);
  size.writeUInt32BE(0x01000000, 0);
  size.writeUInt32BE(body.length, 4);
  return Buffer.concat([bytes(id), size, body]);
}
const track = (number, type, codec, ...more) => el('ae', el('d7', number), el('83', type), el('86', codec), ...more);
const payload = (number, at, data) => {
  const head = Buffer.from([0x80 | number, 0, 0, 0]);
  head.writeInt16BE(at, 1);
  return Buffer.concat([head, Buffer.from(data)]);
};
const group = (number, at, duration, data) => el('a0', el('a1', payload(number, at, data)), el('9b', duration));

const ASS = '[Script Info]\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
const packing = (algo, settings) => el('6d80', el('6240', el('5034', el('4254', algo), ...(settings ? [el('4255', settings)] : []))));
const video = Buffer.alloc(700 * 1024, 7);
const MKV = Buffer.concat([
  el('1a45dfa3', el('4282', 'matroska')),
  bytes('1853806701ffffffffffffff'),
  el('1549a966', el('2ad7b1', 1000000)),
  el('1654ae6b',
    track(1, 1, 'V_MPEGH/ISO/HEVC'),
    track(2, 2, 'A_AAC'),
    track(3, 0x11, 'S_TEXT/ASS', el('22b59c', 'jpn'), el('536e', 'Dialogue'), el('63a2', ASS)),
    track(4, 0x11, 'S_TEXT/UTF8', el('22b59c', 'eng'), el('88', 0), packing(0)),
    track(5, 0x11, 'S_TEXT/UTF8', packing(3, 'He')),
    track(6, 0x11, 'S_HDMV/PGS')),
  el('1f43b675', el('e7', 1000),
    el('a3', payload(1, 0, video)),
    group(3, 500, 2000, '1,0,Default,,0,0,0,,二番, はい'),
    group(3, 0, 1000, '0,0,Default,,0,0,0,,一番'),
    group(4, 0, 1500, zlib.deflateSync('Hello')),
    group(5, 0, 1500, 'llo')),
  el('1f43b675', el('e7', 3600000), el('a3', payload(1, 0, video)), group(4, 250, 1000, zlib.deflateSync('Later'))),
]);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akko-mkv-test-'));
const file = path.join(dir, 'a.mkv');
fs.writeFileSync(file, MKV);
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test('lists the subtitle tracks, numbered among themselves', async () => {
  assert.deepEqual((await list(file)).map((t) => [t.n, t.lang, t.codec, t.title, t.isDefault]), [
    [0, 'jpn', 'ass', 'Dialogue', true],
    [1, 'eng', 'subrip', '', false],
    [2, 'eng', 'subrip', '', true],
    [3, 'eng', 's_hdmv/pgs', '', true],
  ]);
});

test('an ass track keeps its header, and its lines come in reading order', async () => {
  assert.deepEqual(await extract(file, 0), {
    ext: 'ass',
    text: `${ASS}Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,一番\nDialogue: 0,0:00:01.50,0:00:03.50,Default,,0,0,0,,二番, はい\n`,
  });
});

test('packed text tracks come out as srt', async () => {
  assert.deepEqual(await extract(file, 1), {
    ext: 'srt',
    text: '1\n00:00:01,000 --> 00:00:02,500\nHello\n\n2\n01:00:00,250 --> 01:00:01,250\nLater\n',
  });
  assert.match((await extract(file, 2)).text, /\nHello\n/);
});

test('picture tracks, missing tracks and damaged files are refused', async () => {
  await assert.rejects(extract(file, 3), { status: 404 });
  await assert.rejects(extract(file, 9), { status: 404 });
  const cut = path.join(dir, 'cut.mkv');
  fs.writeFileSync(cut, MKV.subarray(0, MKV.length - 40));
  await assert.rejects(extract(cut, 1), /cut short|damaged/);
  fs.writeFileSync(cut, Buffer.alloc(1000));
  await assert.rejects(list(cut), /damaged/);
});
