import { $, el } from "../core/dom.js";
import { getJson, postJson, escapeHtml } from "../core/utils.js";
import { toast } from "../core/toast.js";
import { t } from "../i18n.js";
import { playingHash } from "./torrent.js";
import { watchedFiles } from "./torrent-episodes.js";

const ui = { box: $("#downloads"), text: $("#downloads-text"), watched: $("#downloads-watched"), list: $("#downloads-list") };

let shown = [];

const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.round(bytes / 1e6)} MB`);
const total = (files) => files.reduce((n, f) => n + f.size, 0);
const fill = (text, values) => Object.entries(values).reduce((s, [k, v]) => s.replace(`{${k}}`, v), t(text));

function records() {
    return Object.keys(localStorage).filter((k) => k.startsWith("akko-progress")).flatMap((k) => {
        try { return Object.values(JSON.parse(localStorage.getItem(k)) || {}); } catch { return []; }
    });
}

export async function refresh() {
    if (!ui.box) return;
    let torrents;
    try { torrents = await getJson("/api/torrent"); } catch { return; }
    const seen = records();
    shown = torrents.filter((x) => x.hash !== playingHash()).flatMap((x) => {
        const watched = watchedFiles(seen, x.hash, x.files);
        return x.files.map((f) => ({ ...f, hash: x.hash, watched: watched.includes(f) }));
    });
    const done = shown.filter((f) => f.watched);
    ui.box.hidden = !shown.length;
    ui.text.textContent = fill("downloaded episodes: {size}", { size: size(total(shown)) });
    ui.watched.hidden = !done.length;
    ui.watched.textContent = fill("delete the watched ones ({n} · {size})", { n: done.length, size: size(total(done)) });
    ui.list.innerHTML = shown.map((f, i) => `<li><span class="name" translate="no">${escapeHtml(f.name)}</span>
        <span class="size">${f.watched ? "✓ " : ""}${size(f.size)}</span>
        <button type="button" class="quiet-danger" data-i="${i}" title="${escapeHtml(t("delete this episode"))}">✕</button></li>`).join("");
}

async function remove(files) {
    if (!files.length || !confirm(fill("delete the downloaded episodes ({n} · {size})? your progress stays, and you can download them again.",
        { n: files.length, size: size(total(files)) }))) return;
    ui.box.inert = true;
    ui.text.textContent = t("deleting…");
    let freed = 0;
    try {
        for (const hash of new Set(files.map((f) => f.hash))) {
            const paths = files.filter((f) => f.hash === hash).map((f) => f.path);
            freed += (await postJson(`/api/torrent/${hash}/free`, { paths })).freed;
        }
        toast(fill("{size} freed", { size: size(freed) }));
    } catch (err) {
        toast(t("couldn't delete: ") + err.message, true);
    } finally {
        ui.box.inert = false;
        refresh();
    }
}

export function init() {
    if (!ui.box) return;
    ui.watched.addEventListener("click", () => remove(shown.filter((f) => f.watched)));
    ui.list.addEventListener("click", (e) => {
        const file = e.target.dataset.i && shown[Number(e.target.dataset.i)];
        if (file) remove([file]);
    });
    el.video.addEventListener("loadedmetadata", refresh);
    refresh();
}
