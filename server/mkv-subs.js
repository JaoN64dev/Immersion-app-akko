const fs = require('fs');
const zlib = require('zlib');

const ID = {
  segment: 0x18538067, info: 0x1549a966, scale: 0x2ad7b1, tracks: 0x1654ae6b, track: 0xae,
  number: 0xd7, type: 0x83, codec: 0x86, private: 0x63a2, name: 0x536e, language: 0x22b59c, ietf: 0x22b59d,
  isDefault: 0x88, encodings: 0x6d80, encoding: 0x6240, compression: 0x5034, algo: 0x4254, settings: 0x4255,
  encryption: 0x5035, cluster: 0x1f43b675, time: 0xe7, group: 0xa0, block: 0xa1, simple: 0xa3, duration: 0x9b,
};
const CODECS = { 'S_TEXT/ASS': 'ass', 'S_TEXT/SSA': 'ass', 'S_TEXT/UTF8': 'subrip', 'S_TEXT/WEBVTT': 'webvtt' };
const SUBTITLE = 0x11;
const WINDOW = 256 * 1024;
const MAX_ELEMENT = 16 * 1024 * 1024;

class Reader {
  constructor(handle, size) { this.handle = handle; this.size = size; this.buf = Buffer.alloc(0); this.from = 0; }

  has(at, length) { return at >= this.from && at + length <= this.from + this.buf.length; }

  async load(at, length) {
    if (length > MAX_ELEMENT) throw new Error('that .mkv is damaged');
    const want = Math.min(Math.max(length, WINDOW), this.size - at);
    if (want < length || at < 0) throw new Error('that .mkv is cut short');
    const buf = Buffer.allocUnsafe(want);
    let got = 0;
    while (got < want) {
      const { bytesRead } = await this.handle.read(buf, got, want - got, at + got);
      if (!bytesRead) throw new Error('that .mkv is cut short');
      got += bytesRead;
    }
    this.buf = buf;
    this.from = at;
  }

  slice(at, length) { return this.buf.subarray(at - this.from, at - this.from + length); }
}

function vint(buf, at, keepMarker) {
  const first = buf[at];
  if (!first) return null;
  const length = Math.clz32(first) - 23;
  if (at + length > buf.length) return null;
  let value = keepMarker ? first : first & (0xff >> length);
  let unknown = (first & (0xff >> length)) === (0xff >> length);
  for (let i = 1; i < length; i++) {
    value = value * 256 + buf[at + i];
    if (buf[at + i] !== 0xff) unknown = false;
  }
  return { length, value, unknown };
}

function header(buf, at) {
  const id = vint(buf, at, true);
  const size = id && vint(buf, at + id.length, false);
  return size && { id: id.value, size: size.value, unknown: size.unknown, length: id.length + size.length };
}

function* children(buf) {
  let at = 0;
  while (at < buf.length) {
    const h = header(buf, at);
    if (!h || at + h.length + h.size > buf.length) return;
    yield { id: h.id, data: buf.subarray(at + h.length, at + h.length + h.size) };
    at += h.length + h.size;
  }
}

const uint = (buf) => buf.reduce((n, b) => n * 256 + b, 0);
const text = (buf) => buf.toString('utf8').replace(/\0+$/, '');

function readCompression(buf) {
  const out = { algo: 0, settings: Buffer.alloc(0) };
  for (const encoding of children(buf)) {
    if (encoding.id !== ID.encoding) continue;
    for (const e of children(encoding.data)) {
      if (e.id === ID.encryption) return { algo: -1 };
      if (e.id !== ID.compression) continue;
      for (const c of children(e.data)) {
        if (c.id === ID.algo) out.algo = uint(c.data);
        if (c.id === ID.settings) out.settings = Buffer.from(c.data);
      }
    }
  }
  return out;
}

function readTrack(buf) {
  const t = { number: 0, type: 0, codecId: '', header: '', title: '', lang: 'eng', isDefault: true, compression: null };
  let ietf = '';
  for (const e of children(buf)) {
    if (e.id === ID.number) t.number = uint(e.data);
    else if (e.id === ID.type) t.type = uint(e.data);
    else if (e.id === ID.codec) t.codecId = text(e.data);
    else if (e.id === ID.private) t.header = text(e.data);
    else if (e.id === ID.name) t.title = text(e.data);
    else if (e.id === ID.language) t.lang = text(e.data);
    else if (e.id === ID.ietf) ietf = text(e.data);
    else if (e.id === ID.isDefault) t.isDefault = uint(e.data) === 1;
    else if (e.id === ID.encodings) t.compression = readCompression(e.data);
  }
  if (ietf) t.lang = ietf.split('-')[0];
  return t;
}

function unpack(data, compression) {
  if (!compression) return data;
  if (compression.algo === 0) return zlib.inflateSync(data);
  if (compression.algo === 3) return Buffer.concat([compression.settings, data]);
  throw new Error('that subtitle track is packed in a way akko can\'t read');
}

async function walk(file, onTracks, onBlock) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const reader = new Reader(handle, (await handle.stat()).size);
    const load = async (at, length) => {
      if (!reader.has(at, length)) await reader.load(at, length);
      return reader.slice(at, length);
    };
    let at = 0;
    let scale = 1e6;
    let clusterTime = 0;
    while (at < reader.size) {
      const length = Math.min(16, reader.size - at);
      if (!reader.has(at, length)) await reader.load(at, length);
      const h = header(reader.slice(at, length), 0);
      if (!h) throw new Error('that .mkv is damaged');
      const body = at + h.length;
      if (h.id === ID.segment || h.id === ID.cluster) { at = body; continue; }
      if (h.unknown) throw new Error('that .mkv is damaged');
      if (h.id === ID.info) {
        for (const e of children(await load(body, h.size))) if (e.id === ID.scale) scale = uint(e.data);
      } else if (h.id === ID.tracks) {
        const tracks = [];
        for (const e of children(await load(body, h.size))) if (e.id === ID.track) tracks.push(readTrack(e.data));
        if (onTracks(tracks) === false) return;
      } else if (h.id === ID.time) {
        clusterTime = uint(await load(body, h.size));
      } else if (onBlock && (h.id === ID.group || h.id === ID.simple)) {
        const peek = await load(body, Math.min(h.size, 32));
        const inner = h.id === ID.group ? header(peek, 0) : null;
        const track = h.id === ID.simple ? vint(peek, 0, false)
          : inner && inner.id === ID.block ? vint(peek, inner.length, false) : null;
        if (!track || onBlock.wants(track.value)) {
          const data = await load(body, h.size);
          let block = h.id === ID.simple ? data : null;
          let duration = null;
          if (!block) {
            for (const e of children(data)) {
              if (e.id === ID.block) block = e.data;
              else if (e.id === ID.duration) duration = uint(e.data);
            }
          }
          const number = block && vint(block, 0, false);
          if (number && onBlock.wants(number.value)) {
            const start = clusterTime + block.readInt16BE(number.length);
            onBlock.take(start * scale / 1e6, duration === null ? null : duration * scale / 1e6, block.subarray(number.length + 3));
          }
        }
      }
      at = body + h.size;
    }
  } finally {
    await handle.close();
  }
}

const subtitlesOf = (tracks) => tracks.filter((t) => t.type === SUBTITLE);

async function list(file) {
  let found = [];
  await walk(file, (tracks) => { found = subtitlesOf(tracks); return false; });
  return found.map((t, n) => ({
    n, lang: t.lang || 'und', title: t.title, isDefault: t.isDefault,
    codec: t.compression && t.compression.algo < 0 ? 'encrypted' : CODECS[t.codecId] || t.codecId.toLowerCase(),
  }));
}

const pad = (n, length = 2) => String(n).padStart(length, '0');
function clock(ms, separator, digits) {
  const unit = 10 ** (3 - digits);
  const all = Math.round(ms / unit);
  const perSecond = 1000 / unit;
  const s = Math.floor(all / perSecond);
  return `${pad(Math.floor(s / 3600), digits === 2 ? 1 : 2)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}${separator}${pad(all % perSecond, digits)}`;
}

function toAss(track, lines) {
  const events = lines.map(({ start, end, text: line }) => {
    const [order, layer, ...rest] = line.split(',');
    return { order: Number(order), line: `Dialogue: ${layer},${clock(start, '.', 2)},${clock(end, '.', 2)},${rest.join(',')}` };
  }).sort((a, b) => a.order - b.order);
  const head = track.header.trimEnd();
  const format = /^\[Events\]/im.test(head) ? ''
    : '\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text';
  return `${head}${format}\n${events.map((e) => e.line).join('\n')}\n`;
}

const toSrt = (lines) => lines.map((l, i) =>
  `${i + 1}\n${clock(l.start, ',', 3)} --> ${clock(l.end, ',', 3)}\n${l.text}\n`).join('\n');

async function extract(file, n) {
  let track = null;
  const lines = [];
  await walk(file, (tracks) => {
    track = subtitlesOf(tracks)[n] || null;
    return !!track && !!CODECS[track.codecId];
  }, {
    wants: (number) => !!track && track.number === number,
    take: (start, duration, data) => lines.push({ start, duration, text: text(unpack(data, track.compression)).replace(/\r/g, '') }),
  });
  if (!track || !CODECS[track.codecId]) throw Object.assign(new Error('there is no such text subtitle track'), { status: 404 });
  lines.sort((a, b) => a.start - b.start);
  lines.forEach((l, i) => {
    const next = lines[i + 1];
    l.end = l.start + (l.duration ?? Math.min(5000, next ? next.start - l.start : 5000));
  });
  return CODECS[track.codecId] === 'ass' ? { text: toAss(track, lines), ext: 'ass' } : { text: toSrt(lines), ext: 'srt' };
}

module.exports = { list, extract };
