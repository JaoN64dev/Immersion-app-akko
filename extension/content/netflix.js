// akko companion on Netflix (EXPERIMENTAL): on a title with subtitles in the language you learn
// (Japanese or English: the first one you learn that it has), akko's clickable subtitles go over
// the video, with a translation from another subtitle track. The track list
// comes from page/netflix.js; the subtitle files (WebVTT) are downloaded by background.js.
// Netflix's video is copy-protected, so a card's line audio and picture are taken from the tab.

(async () => {
    const A = window.akkoCompanion;
    await A.ready;

    let ov = null;
    let lastDelay = 0;
    const byMovie = new Map();         // movieId -> the subtitle tracks Netflix listed for it
    let listed = [];                   // every list, newest last: {at, id, duration, tracks}, for when
                                       // Netflix's id differs from the address
    let watchSince = 0;                // when the current /watch page was opened
    let tracks = [];                   // the title being watched
    let state = { movieId: null, main: null, translation: "", lang: "ja" };

    const video = () => document.querySelector(".watch-video video, video");
    const movieIdNow = () => (location.pathname.match(/^\/watch\/(\d+)/) || [])[1] || null;

    function hideNative(on) {
        let style = document.getElementById("akko-hide-captions");
        if (on && !style) {
            style = document.createElement("style");
            style.id = "akko-hide-captions";
            style.textContent = ".player-timedtext { display: none !important; }";
            document.documentElement.append(style);
        }
        if (!on && style) style.remove();
    }

    // WebVTT -> [{start, end, text}]
    const seconds = (t) => t.split(":").reverse().reduce((sum, part, i) => sum + parseFloat(part) * 60 ** i, 0);
    function parseVtt(text) {
        const cues = [];
        for (const block of text.replace(/\r/g, "").split(/\n\n+/)) {
            const lines = block.split("\n");
            const at = lines.findIndex((l) => l.includes("-->"));
            if (at < 0) continue;
            const [a, b] = lines[at].split("-->").map((s) => s.trim().split(/\s+/)[0]);
            const line = lines.slice(at + 1).join("\n")
                .replace(/<[^>]+>/g, "").replace(/&lrm;|&rlm;|‎|‏/g, "")
                .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").trim();
            if (line) cues.push({ start: seconds(a), end: seconds(b), text: line });
        }
        return cues.sort((x, y) => x.start - y.start);
    }

    // TTML (XML): the other subtitle format, for titles without WebVTT; ruby readings are left out
    function parseTtml(text) {
        const doc = new DOMParser().parseFromString(text, "application/xml");
        const root = doc.documentElement;
        const tickRate = Number(root.getAttribute("ttp:tickRate") || root.getAttributeNS("http://www.w3.org/ns/ttml#parameter", "tickRate")) || 10000000;
        const time = (v) => (!v ? 0 : /t$/.test(v) ? parseInt(v, 10) / tickRate : /s$/.test(v) ? parseFloat(v) : seconds(v));
        const textOf = (node) => [...node.childNodes].map((n) => {
            if (n.nodeType === 3) return n.nodeValue;
            if (n.localName === "br") return "\n";
            if (/text/.test(n.getAttribute && (n.getAttribute("tts:ruby") || ""))) return "";   // the reading above the kanji
            return textOf(n);
        }).join("");
        const cues = [];
        for (const p of doc.getElementsByTagNameNS("*", "p")) {
            const line = textOf(p).replace(/[ \t]+/g, " ").trim();
            if (line) cues.push({ start: time(p.getAttribute("begin")), end: time(p.getAttribute("end")), text: line });
        }
        return cues.sort((x, y) => x.start - y.start);
    }

    const loadTrack = async (t) => {
        if (t.cues) return t.cues;              // a file caught from Netflix's player
        const { text } = await A.ask({ type: "text", url: t.url });
        return t.format === "ttml" || /^\s*</.test(text) ? parseTtml(text) : parseVtt(text);
    };
    const isLang = (l) => (t) => new RegExp(`^${l}\\b`, "i").test(t.lang || "");
    const isMain = (t) => isLang(state.lang)(t);
    // the first language you learn that the title has subtitles for
    const pick = (list) => A.learning().find((l) => list.some(isLang(l))) || "";
    const names = () => A.learning().map((l) => A.LANG_NAMES[l]).join(" or ");

    function cleanup() {
        if (ov) { lastDelay = ov.delay; ov.destroy(); ov = null; }
        hideNative(false);
        state = { movieId: null, main: null, translation: "", lang: "ja" };
    }

    async function useTrack(t) {
        const mine = ov;
        state.main = t;
        ov.setTracks(tracks.filter(isMain).map((x) => ({ id: x.url, label: x.label })), t.url);
        try {
            const cues = await loadTrack(t);
            if (ov === mine && state.main === t) ov.setCues(cues, `${t.label}: ${cues.length} lines`);
        } catch (err) { if (ov === mine) ov.toast(err.message, true); }
    }

    async function useTranslation(url) {
        const others = tracks.filter((t) => !isMain(t)).map((t) => ({ id: t.url, label: t.label }));
        const mine = ov;
        const current = () => ov === mine && state.translation === url;
        state.translation = url;
        ov.setTranslations(others, url);
        if (!url) { ov.setTranslation([]); return; }
        try {
            const cues = await loadTrack(tracks.find((t) => t.url === url));
            if (current()) ov.setTranslation(cues);
        } catch (err) { if (current()) ov.toast(`translation: ${err.message}`, true); }
    }

    let starting = false;
    let seenId = null, seenSince = 0;
    let lastLearn = A.learning().join();
    async function start() {
        const id = movieIdNow();
        if (A.learning().join() !== lastLearn) { lastLearn = A.learning().join(); if (ov) cleanup(); }
        if (!id) { watchSince = 0; if (ov) cleanup(); lastDelay = 0; A.stopListening(); return; }
        if (!watchSince) watchSince = Date.now();
        const v = video();
        if (!A.prefs().on.netflix || !v) { if (ov) cleanup(); return; }
        if (id !== seenId) { seenId = id; seenSince = Date.now(); }
        if (ov && state.movieId === id && !(state.guessed && byMovie.has(id))) return;
        if (starting) return;
        if (!byMovie.has(id)) {
            window.postMessage({ source: "akko-companion-ask", type: "nf-tracks", movieId: id }, "*");
            if (Date.now() - seenSince < 1500) return;
            if (!(v.duration > 0)) return;                        // its length tells the lists apart: wait for it
        }
        tracks = byMovie.get(id) || guessTracks(v.duration);
        if (!pick(tracks) && pick(caughtFor(id))) tracks = caughtFor(id);
        if (!tracks.length) {
            hint(`no subtitle list from Netflix yet: turn on ${names()} subtitles in Netflix's subtitle menu`);
            return;
        }
        const lang = pick(tracks);
        if (!lang) { hint(`this title's subtitles: ${tracks.map((t) => t.lang).join(", ") || "none"}; no ${names()}`); return; }
        state.lang = lang;
        const ja = tracks.filter(isMain);
        starting = true;
        try { await begin(id, v, ja); } finally { starting = false; }
    }
    // Netflix's id isn't the one in the address: the list of this title is the one as long as the
    // video. Netflix also fetches the next episode's while you watch; taking the newest list, as
    // before, could put another episode's subtitles on this one (off by more and more, and a reload
    // only helped when the lists happened to arrive the other way round).
    function guessTracks(duration) {
        const recent = listed.filter((l) => l.at >= watchSince - 5000);
        if (!recent.length) return [];
        const known = recent.filter((l) => l.duration > 0);
        if (!known.length || !(duration > 0)) return recent[recent.length - 1].tracks;
        const gap = (l) => Math.abs(l.duration - duration);
        return known.reduce((best, l) => (gap(l) <= gap(best) ? l : best)).tracks;
    }

    async function begin(id, v, ja) {
        const lang = state.lang;
        const delay = ov ? ov.delay : lastDelay;
        cleanup();
        state.movieId = id;
        state.lang = lang;
        state.guessed = !byMovie.has(id);
        const container = v.closest(".watch-video") || v.parentElement;
        ov = A.overlay(container, site, delay);
        hideNative(true);
        const main = useTrack(ja.find((t) => !/\[CC\]/.test(t.label)) || ja[0]);
        const want = A.prefs().translateTo || "en";
        const tr = A.prefs().translation === "off" ? null
            : tracks.find((t) => !isMain(t) && t.lang.startsWith(want)) || tracks.find((t) => !isMain(t) && t.lang.startsWith("en")) || tracks.find((t) => !isMain(t) && t.cues);
        await Promise.all([main, useTranslation(tr ? tr.url : "")]);
    }

    // ---------- the backup way: subtitle files caught as Netflix's player downloads them ----------
    const caughtByMovie = new Map();       // movieId -> [{lang, label, url: "caught:<lang>", cues}]
    const caughtFor = (id) => caughtByMovie.get(id) || [];
    let lastHint = "";
    const hint = (text) => { if (text !== lastHint) { lastHint = text; console.info(`[akko companion] ${text}`); } };

    function onFile(text) {
        const id = movieIdNow();
        if (!id) return;
        const xml = /^\s*</.test(text);
        const cues = xml ? parseTtml(text) : parseVtt(text);
        if (!cues.length) return;
        // which language: the file says so (TTML), or what's in it
        const declared = xml ? (text.match(/xml:lang="([^"]+)"/) || [])[1] : "";
        const lang = A.langOfText(cues.map((c) => c.text)) || declared || "other";
        const t = { lang, label: `${A.LANG_NAMES[lang] || lang} (from Netflix's player)`, url: `caught:${lang}`, cues };
        // a file in a language already showing is the next episode's, fetched ahead of time (or
        // the same file again): it doesn't replace the lines of the episode playing. Nor does one
        // that runs well past the end of this video.
        if (ov && state.movieId === id && state.main && state.main.url === t.url) return;
        const v = video();
        if (v && v.duration > 0 && cues[cues.length - 1].start > v.duration + 30) return;
        const list = caughtFor(id).filter((x) => x.url !== t.url);
        caughtByMovie.set(id, [...list, t]);
        hint(`caught ${lang} subtitles (${cues.length} lines)`);
        if (!ov) { start(); return; }
        if (state.movieId !== id || !tracks.some((x) => x.cues)) return;     // the overlay uses Netflix's list
        tracks = caughtFor(id);
        if (isMain(t)) useTrack(t);
        else if (!state.translation) useTranslation(t.url);
    }

    window.addEventListener("message", (e) => {
        if (e.source === window && e.data && e.data.source === "akko-companion" && e.data.type === "nf-file") onFile(e.data.text);
        if (e.source !== window || !e.data || e.data.source !== "akko-companion" || e.data.type !== "nf-tracks") return;
        const list = e.data.tracks || [];
        const id = String(e.data.movieId || "");
        byMovie.set(id, list);
        listed = [...listed.filter((l) => l.id !== id), { at: Date.now(), id, duration: Number(e.data.duration) || 0, tracks: list }].slice(-20);
        start();
    });

    const site = {
        name: "netflix",
        get lang() { return state.lang; },
        video,
        recordable: "tab",                 // copy-protected: the line's audio and the picture come from the
        screenshot: "tab",                 // whole tab (background.js, offscreen.js), not the video
        seek: (t) => window.postMessage({ source: "akko-companion-ask", type: "nf-seek", time: t }, "*"),
        title: () => (document.querySelector("[data-uia='video-title']")?.textContent || document.title.replace(/\s*-?\s*Netflix\s*$/i, "")).trim(),
        url: (t) => `https://www.netflix.com/watch/${state.movieId}?t=${Math.floor(t)}`,
        onTrack: (url) => { const t = tracks.find((x) => x.url === url); if (t) useTrack(t); },
        onTranslation: (url) => useTranslation(url),
    };

    if (window.navigation) navigation.addEventListener("currententrychange", () => start());
    setInterval(() => { if (!document.hidden) start(); }, 500);
    start();
})();
