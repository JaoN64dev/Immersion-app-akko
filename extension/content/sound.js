(() => {
    if (globalThis.akkoSound) return;

    const KEEP = 60000;

    function listen(track) {
        const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
        let chunks = [], offset = null, live = true;
        (async () => {
            for (;;) {
                const { done, value: data } = await reader.read();
                if (done) break;
                const now = Date.now(), start = data.timestamp / 1000, length = data.duration / 1000;
                const seen = now - start - length;
                if (offset === null || seen < offset || seen - offset > 250) offset = seen;
                const samples = new Float32Array(data.numberOfFrames);
                const side = new Float32Array(data.numberOfFrames);
                for (let ch = 0; ch < data.numberOfChannels; ch++) {
                    data.copyTo(side, { planeIndex: ch, format: "f32-planar" });
                    for (let i = 0; i < side.length; i++) samples[i] += side[i] / data.numberOfChannels;
                }
                chunks.push({ at: start + offset, length, rate: data.sampleRate, samples });
                data.close();
                if (chunks[0].at < now - KEEP - 5000) chunks = chunks.filter((c) => c.at >= now - KEEP);
            }
        })().catch(() => {}).finally(() => { live = false; });

        async function cut(ranges) {
            const rate = chunks.length ? chunks[chunks.length - 1].rate : 0;
            if (!rate) return null;
            const total = ranges.reduce((sum, r) => sum + Math.round(((r.to - r.from) / 1000) * rate), 0);
            const out = new Float32Array(total);
            let at = 0, filled = 0;
            for (const r of ranges) {
                const size = Math.round(((r.to - r.from) / 1000) * rate);
                for (const c of chunks) {
                    if (c.at + c.length <= r.from || c.at >= r.to || c.rate !== rate) continue;
                    const first = Math.round(((c.at - r.from) / 1000) * rate);
                    for (let i = Math.max(0, -first); i < c.samples.length && first + i < size; i++) { out[at + first + i] = c.samples[i]; filled++; }
                }
                at += size;
            }
            return filled >= total * 0.85 ? encode(out, rate) : null;
        }
        return { cut, get live() { return live && track.readyState === "live"; }, stop() { live = false; reader.cancel().catch(() => {}); track.stop(); chunks = []; } };
    }

    async function encode(samples, rate) {
        const ctx = new AudioContext();
        try {
            if (ctx.state !== "running") await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 500))]);
            if (ctx.state !== "running") return null;
            const buffer = ctx.createBuffer(1, samples.length, rate);
            buffer.copyToChannel(samples, 0);
            const source = ctx.createBufferSource();
            source.buffer = buffer;
            const out = ctx.createMediaStreamDestination();
            source.connect(out);
            const mimeType = ["audio/webm;codecs=opus", "audio/webm"].find((m) => MediaRecorder.isTypeSupported(m));
            const rec = new MediaRecorder(out.stream, { mimeType });
            const parts = [];
            rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
            const stopped = new Promise((r) => { rec.onstop = r; });
            const played = new Promise((r) => { source.onended = r; });
            rec.start();
            source.start();
            await played;
            rec.stop();
            await stopped;
            const bytes = new Uint8Array(await new Blob(parts, { type: mimeType }).arrayBuffer());
            let bin = "";
            for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            return { data: btoa(bin), ext: "webm" };
        } finally { ctx.close().catch(() => {}); }
    }

    function timekeeper() {
        let spans = [];
        const sample = (v) => {
            const now = Date.now(), m = v.currentTime;
            const cur = spans[spans.length - 1];
            const open = cur && cur.open;
            const off = open ? m - cur.m0 - (now - cur.w0) / 1000 : 0;
            if (v.paused || v.seeking || v.playbackRate !== 1) {
                if (open && Math.abs(off) < 0.15) cur.m1 = Math.max(cur.m1, m);
                if (open) cur.open = false;
                return;
            }
            if (open && Math.abs(off) < 0.15) {
                cur.m1 = m;
                if (m - cur.m0 < 0.5) cur.w0 = now - (m - cur.m0) * 1000;
                return;
            }
            if (open) cur.open = false;
            spans.push({ w0: now, m0: m, m1: m, open: true });
            if (spans.length > 200) spans = spans.slice(-100);
        };
        const cover = (from, to, since) => {
            const oldest = Math.max(since, Date.now() - KEEP + 2000);
            const wall = (s, m) => s.w0 + (m - s.m0) * 1000;
            const ranges = [];
            let need = from;
            while (need < to - 0.01) {
                const slack = ranges.length ? 0.1 : 0.25;
                const s = spans.findLast((x) => x.m0 <= need + slack && x.m1 > need + 0.02 && wall(x, Math.max(need, x.m0)) >= oldest);
                if (!s) break;
                const a = Math.max(need, s.m0), b = Math.min(s.m1, to);
                if (b <= a) break;
                ranges.push({ from: wall(s, a), to: wall(s, b) });
                need = b;
            }
            return { ranges, reached: need };
        };
        return { sample, cover };
    }

    globalThis.akkoSound = { listen, timekeeper };
})();
