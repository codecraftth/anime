/* AniVault · Anime Tracker — complete application (rebuilt from scratch)
 *
 * Systems: stats + deep stats, continue-watching (+1 / finish season),
 * AniList airing schedule (6h cache), category & sort dropdowns, status
 * filter, hashtag system, collapsible groups, cards with inline episode
 * steppers / status menu / personal links / cover zoom / accent colour /
 * motif, detail modal (editable info grid, add-season form, dates, tags,
 * links, legal-watch links, reset/delete with undo), add-entry modal
 * (note-format parser + AniList quick search + link reader + duplicate
 * detection), profile with tabs, PIN-locked personal safe (folders,
 * uploads, viewer), export/import/reset, toasts, celebrations, age gate.
 *
 * Data: data.js (watchlist copy) -> ANIVAULT_RAW. All edits persist in
 * this browser's localStorage under anivault.v3.* keys.
 */
(() => {
  "use strict";

  const HAS_DOM = typeof document !== "undefined";
  const RAW = Array.isArray(globalThis.ANIVAULT_RAW) ? globalThis.ANIVAULT_RAW : [];
  const LS_STATE = "anivault.v3.state";
  const LS_STATE_V2 = "anivault.v2.overrides";
  const LS_ART = "anivault.v3.artwork";
  const LS_AIRING = "anivault.v3.airing";
  const AIRING_TTL_MS = 6 * 60 * 60 * 1000;
  const ANILIST_ENDPOINT = "https://graphql.anilist.co";

  /* ---------------- helpers ---------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtNum = (n) => new Intl.NumberFormat("en-US").format(Math.round(n || 0));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const todayISO = () => new Date().toISOString().slice(0, 10);

  function fmtClock(totalMinutes) {
    const m = Math.max(0, Math.floor(totalMinutes || 0));
    return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00`;
  }
  function fmtWatchLong(totalMinutes) {
    const m = Math.max(0, Math.round(totalMinutes || 0));
    return `${fmtNum(Math.floor(m / 60))} ชม. ${m % 60} นาที`;
  }
  function fmtThaiDate(iso) {
    if (!iso) return "";
    const d = new Date(`${iso}T00:00:00`);
    if (Number.isNaN(d.getTime())) return iso;
    try {
      return d.toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" });
    } catch {
      return iso;
    }
  }
  function stripHtml(html) {
    return String(html || "")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'")
      .replace(/\s+/g, " ").trim();
  }
  function normalizeTitle(s) {
    return String(s || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
  }
  function slugify(s) {
    const slug = normalizeTitle(s).replace(/\s+/g, "-").replace(/^-+|-+$/g, "");
    return slug || "entry";
  }
  function categoryIcon(category) {
    const c = String(category || "");
    if (c.includes("แฟนตาซี")) return "⚔️";
    if (c.includes("โรแมนติก")) return "💗";
    if (c.includes("อาหาร")) return "🍳";
    if (c.includes("กีฬา") || c.includes("สปอร์ต")) return "⚽";
    if (c.includes("มังงะ")) return "📚";
    if (c.includes("เฮนไท")) return "🔞";
    return "📂";
  }
  function hexToRgb(hex) {
    const m = String(hex || "").replace("#", "");
    if (m.length !== 6) return null;
    return { r: parseInt(m.slice(0, 2), 16), g: parseInt(m.slice(2, 4), 16), b: parseInt(m.slice(4, 6), 16) };
  }
  function accentStyle(hex) {
    const rgb = hexToRgb(hex);
    if (!rgb) return "";
    const soft = `rgba(${rgb.r},${rgb.g},${rgb.b},0.16)`;
    const line = `rgba(${rgb.r},${rgb.g},${rgb.b},0.42)`;
    const mix = (c) => Math.round(c + (255 - c) * 0.45);
    const light = `rgb(${mix(rgb.r)},${mix(rgb.g)},${mix(rgb.b)})`;
    return `--ac:${hex};--acL:${light};--acSoft:${soft};--acLine:${line}`;
  }

  /* ---------------- storage ---------------- */
  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }
  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* storage blocked/full — keep working in-memory */
    }
  }
  function removeKey(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }

  function defaultState() {
    return {
      eps: {}, totals: {}, ratings: {}, titles: {}, years: {}, categories: {}, statusManual: {},
      tags: {}, dates: {}, links: {}, motifs: {},
      hidden: [], hiddenSeasons: {}, addedSeasons: {}, custom: [],
      settings: { minutesPerEp: 24, collapsedCats: [], ageOK: false },
      safe: { pinHash: null, folders: [], files: [] },
    };
  }
  function normalizeState(s) {
    const base = defaultState();
    if (!s || typeof s !== "object") return base;
    for (const k of Object.keys(base)) {
      if (Array.isArray(base[k])) { if (!Array.isArray(s[k])) s[k] = base[k]; }
      else if (base[k] && typeof base[k] === "object") { if (!s[k] || typeof s[k] !== "object") s[k] = base[k]; }
      else if (s[k] === undefined) s[k] = base[k];
    }
    if (!Array.isArray(s.settings.collapsedCats)) s.settings.collapsedCats = [];
    if (!Number.isFinite(s.settings.minutesPerEp) || s.settings.minutesPerEp < 1) s.settings.minutesPerEp = 24;
    if (!s.safe || typeof s.safe !== "object") s.safe = base.safe;
    if (!Array.isArray(s.safe.files)) s.safe.files = [];
    if (!Array.isArray(s.safe.folders)) s.safe.folders = [];
    return s;
  }
  function loadState() {
    let s = readJSON(LS_STATE, null);
    if (!s) {
      const v2 = readJSON(LS_STATE_V2, null);
      if (v2 && (v2.eps || v2.ratings)) {
        s = defaultState();
        for (const [id, map] of Object.entries(v2.eps || {})) {
          s.eps[id] = {};
          for (const [idx, val] of Object.entries(map)) s.eps[id][`o${idx}`] = val;
        }
        s.ratings = v2.ratings || {};
        writeJSON(LS_STATE, s);
      }
    }
    return normalizeState(s);
  }

  let state = loadState();
  let artCache = readJSON(LS_ART, {});
  const settings = state.settings;
  function saveState() { writeJSON(LS_STATE, state); }

  /* ---------------- parsing watchlist lines ---------------- */
  function parseSeasonLine(line) {
    const text = String(line || "").trim();
    const chapterLine = text.match(/^(\d+)\s*\/\s*(\d+)\s*ตอน/);
    if (chapterLine) {
      return { kind: "season", label: "ตอนทั้งหมด", watched: parseInt(chapterLine[1], 10), total: parseInt(chapterLine[2], 10), plus: false, annotation: "", note: "" };
    }
    const cut = text.indexOf(":");
    const label = cut >= 0 ? text.slice(0, cut).trim() : text;
    const rest = cut >= 0 ? text.slice(cut + 1).trim() : "";
    const m = rest.match(/^(--|\d+)\s*\/\s*(--|\d+)\s*(\+)?\s*(?:\(([^)]*)\))?\s*$/);
    if (m) {
      return {
        kind: "season", label: label || text,
        watched: m[1] === "--" ? 0 : parseInt(m[1], 10),
        total: m[2] === "--" ? null : parseInt(m[2], 10),
        plus: Boolean(m[3]), annotation: (m[4] || "").trim(), note: "",
      };
    }
    return { kind: "note", label: label || text, watched: 0, total: null, plus: false, annotation: "", note: cut >= 0 ? rest : "" };
  }

  function parseTotal(totalStr) {
    const out = { denom: null, plus: false, percentOverride: null, annotation: "", watchedBase: null };
    const s = String(totalStr || "");
    const frac = s.match(/(\d+)\s*\/\s*(\d+)\s*(\+)?/);
    if (frac) {
      out.watchedBase = parseInt(frac[1], 10);
      out.denom = parseInt(frac[2], 10);
      out.plus = Boolean(frac[3]);
    }
    for (const g of s.matchAll(/\(([^)]*)\)/g)) {
      const inner = g[1].trim();
      const pct = inner.match(/^(\d+(?:\.\d+)?)\s*%$/);
      if (pct) out.percentOverride = parseFloat(pct[1]);
      else if (inner) out.annotation = inner;
    }
    return out;
  }

  function parseRating(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = parseFloat(String(v).replace(",", "."));
    return Number.isFinite(n) && n > 0 ? clamp(n, 0, 10) : null;
  }

  // Parse the original "note format" used by the add-entry form.
  function parseNoteFormat(text) {
    const out = { title: "", year: null, parts: "", progress: [], total: "", rating: null, tags: [] };
    const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const tagSet = new Set();
    for (const line of lines) {
      for (const t of line.matchAll(/#([^\s#]+)/g)) tagSet.add(t[1]);
    }
    out.tags = [...tagSet];
    lines.forEach((line, i) => {
      if (i === 0) {
        const ym = line.match(/^(.*?)[\[(](\d{4})[\])]?\s*$/) || line.match(/^(.*?)\s+(\d{4})\s*$/);
        if (ym && ym[1].trim()) { out.title = ym[1].trim(); out.year = parseInt(ym[2], 10); }
        else out.title = line.replace(/#[^\s#]+/g, "").trim();
        return;
      }
      if (/รวม/.test(line) && /\d+\s*\//.test(line)) { out.total = line; return; }
      if (/คะแนน/.test(line)) {
        const rm = line.match(/(\d+(?:[.,]\d+)?)/);
        if (rm) out.rating = parseRating(rm[1]);
        return;
      }
      if (/^\d+\s*(ภาค|ซีซัน|เล่ม|ตอน)/.test(line) && !line.includes(":")) { out.parts = line; return; }
      if (line.includes(":")) { out.progress.push(line); return; }
      if (/^\d+\s*\/\s*\d+/.test(line)) { out.progress.push(line); return; }
      if (!out.parts && /(ภาค|ซีซัน)/.test(line)) out.parts = line;
    });
    return out;
  }

  /* ---------------- entries ---------------- */
  function computeDerived(entry) {
    const seasonSumNow = entry.seasons.reduce((a, s) => a + (s.kind === "season" ? s.watched || 0 : 0), 0);
    const sumWatched = Math.max(
      0,
      (entry.watchedBase != null ? entry.watchedBase : seasonSumNow) +
        (seasonSumNow - (entry.baseSeasonSum != null ? entry.baseSeasonSum : seasonSumNow))
    );
    let denom = entry.totalInfo.denom;
    if (denom == null) {
      const known = entry.seasons.filter((s) => s.kind === "season" && s.total != null);
      denom = known.length ? known.reduce((a, s) => a + s.total, 0) : null;
    }
    const percent =
      entry.totalInfo.percentOverride != null
        ? Math.round(entry.totalInfo.percentOverride)
        : denom
          ? clamp(Math.round((sumWatched / denom) * 100), 0, 100)
          : 0;
    let status = "watching";
    if (sumWatched === 0) status = "new";
    if (entry.totalInfo.percentOverride != null) {
      if (percent >= 100) status = "finished";
    } else if (denom != null && sumWatched >= denom) {
      status = "finished";
    }
    if (entry.manualStatus) status = entry.manualStatus;

    let currentIdx = -1;
    let lastActive = -1;
    entry.seasons.forEach((s, i) => {
      if (s.kind === "season" && s.total != null && s.watched > 0) lastActive = i;
    });
    if (lastActive >= 0) {
      if (entry.seasons[lastActive].watched < entry.seasons[lastActive].total) currentIdx = lastActive;
      else currentIdx = entry.seasons.findIndex((s, i) => i > lastActive && s.kind === "season" && s.total != null);
    }
    const minutes = clamp(Number(settings.minutesPerEp) || 24, 1, 480);
    entry.sumWatched = sumWatched;
    entry.denom = denom;
    entry.percent = percent;
    entry.status = status;
    entry.currentIdx = currentIdx;
    entry.remaining = denom != null ? Math.max(denom - sumWatched, 0) : null;
    entry.watchMinutes = sumWatched * minutes;
    return entry;
  }

  function enrichEntry(d) {
    const entry = {
      id: String(d.id || slugify(d.title || "entry")),
      title: String(d.title || "ไม่ทราบชื่อ"),
      kind: d.kind === "manga" ? "manga" : "anime",
      category: String(d.category || "อื่น ๆ"),
      year: Number.isFinite(parseInt(d.year, 10)) ? parseInt(d.year, 10) : null,
      rating: parseRating(d.rating),
      partsText: d.parts ? String(d.parts) : null,
      cover: d.cover_image ? String(d.cover_image) : null,
      altTitle: null,
      genres: [], description: null, anilistId: null, idMal: null, aniStatus: null, avgScore: null, color: null,
      seasons: (Array.isArray(d.progress) ? d.progress : []).map((line, i) => ({ ...parseSeasonLine(line), key: `o${i}` })),
      totalInfo: parseTotal(d.total),
      tagsUser: [], links: [], dates: {}, motif: null, manualStatus: null,
      isCustom: Boolean(d._custom), hiddenFlag: false,
    };
    entry.baseSeasonSum = entry.seasons.reduce((a, s) => a + (s.kind === "season" ? s.watched || 0 : 0), 0);
    entry.watchedBase = entry.totalInfo.watchedBase != null ? entry.totalInfo.watchedBase : entry.baseSeasonSum;
    if (!entry.partsText) {
      const n = entry.seasons.filter((s) => s.kind === "season").length;
      entry.partsText = entry.kind === "manga" ? `${n} เล่ม/ตอน` : `${n} ภาค`;
    }
    return computeDerived(entry);
  }

  function applyState(entry) {
    const id = entry.id;
    if (state.titles[id]) entry.title = String(state.titles[id]);
    if (state.categories[id]) entry.category = String(state.categories[id]);
    if (state.years[id] != null) entry.year = state.years[id];

    const hiddenIdx = new Set((state.hiddenSeasons[id] || []).map((n) => Number(n)));
    entry.seasons = entry.seasons.filter((s, i) => s.key.startsWith("a") || !hiddenIdx.has(i));
    (state.addedSeasons[id] || []).forEach((a, i) => {
      entry.seasons.push({
        kind: "season", label: a.label || `ภาค ${i + 1}`, watched: Math.max(0, a.watched || 0),
        total: a.total == null ? null : Math.max(0, a.total), plus: false, annotation: a.annotation || "", note: "",
        key: `a${i}`, added: true,
      });
    });

    const totals = state.totals[id] || {};
    const eps = state.eps[id] || {};
    for (const s of entry.seasons) {
      if (s.kind !== "season") continue;
      if (Object.prototype.hasOwnProperty.call(totals, s.key)) {
        const tv = totals[s.key];
        s.total = tv == null || tv === "" ? null : Math.max(0, parseInt(tv, 10) || 0);
      }
      if (Object.prototype.hasOwnProperty.call(eps, s.key)) {
        const upper = s.total != null ? Math.max(s.total, Number(eps[s.key]) || 0) : Number.MAX_SAFE_INTEGER;
        s.watched = clamp(Math.round(Number(eps[s.key]) || 0), 0, upper);
      }
      if (s.total != null && s.watched > s.total && !Object.prototype.hasOwnProperty.call(eps, s.key)) {
        s.watched = s.total;
      }
    }

    if (Object.prototype.hasOwnProperty.call(state.ratings, id)) entry.rating = parseRating(state.ratings[id]);
    entry.manualStatus = state.statusManual[id] || null;
    entry.tagsUser = Array.isArray(state.tags[id]) ? [...state.tags[id]] : [];
    entry.links = Array.isArray(state.links[id]) ? state.links[id].map((l) => ({ ...l })) : [];
    entry.dates = state.dates[id] && typeof state.dates[id] === "object" ? { ...state.dates[id] } : {};
    entry.motif = state.motifs[id] || null;
    entry.hiddenFlag = state.hidden.includes(id);
    return computeDerived(entry);
  }

  function applyArt(entry) {
    const art = artCache[entry.id];
    if (!art) return entry;
    if (!entry.cover && art.cover) entry.cover = art.cover;
    if (art.alt && normalizeTitle(art.alt) !== normalizeTitle(entry.title)) entry.altTitle = art.alt;
    if (entry.year == null && art.year) entry.year = art.year;
    if (Array.isArray(art.genres)) entry.genres = art.genres;
    if (art.description) entry.description = art.description;
    if (art.anilistId) entry.anilistId = art.anilistId;
    if (art.idMal) entry.idMal = art.idMal;
    if (art.aniStatus) entry.aniStatus = art.aniStatus;
    if (art.avgScore != null) entry.avgScore = art.avgScore;
    if (art.color) entry.color = art.color;
    return entry;
  }

  function normalizeCustom(raw) {
    return {
      id: String(raw.id || slugify(raw.title || "custom")),
      title: String(raw.title || "ไม่ทราบชื่อ"),
      kind: raw.kind === "manga" ? "manga" : "anime",
      category: String(raw.category || "อื่น ๆ"),
      year: raw.year || null,
      parts: raw.parts || "",
      progress: Array.isArray(raw.progress) ? raw.progress : [],
      total: raw.total || "",
      rating: raw.rating ?? "",
      cover_image: raw.cover_image || "",
      _custom: true,
    };
  }

  function buildEntries() {
    const list = RAW.map(enrichEntry);
    for (const rawCustom of state.custom) {
      try { list.push(enrichEntry(normalizeCustom(rawCustom))); } catch { /* skip bad custom */ }
    }
    return list.map((e) => applyArt(applyState(e)));
  }

  let entries = buildEntries();
  const byId = (id) => entries.find((e) => e.id === id) || null;
  const visible = () => entries.filter((e) => !e.hiddenFlag);
  function rebuildEntries() {
    entries = buildEntries();
  }

  /* per-entry state slice snapshot (for undo) */
  const SLICE_KEYS = ["eps", "totals", "ratings", "titles", "years", "categories", "statusManual", "tags", "dates", "links", "motifs", "hiddenSeasons", "addedSeasons"];
  function sliceSnapshot(id) {
    const snap = {};
    for (const k of SLICE_KEYS) snap[k] = state[k] && id in state[k] ? JSON.parse(JSON.stringify(state[k][id])) : undefined;
    snap._hidden = state.hidden.includes(id);
    return snap;
  }
  function sliceRestore(id, snap) {
    for (const k of SLICE_KEYS) {
      if (snap[k] === undefined) delete state[k][id];
      else state[k][id] = snap[k];
    }
    state.hidden = state.hidden.filter((x) => x !== id);
    if (snap._hidden) state.hidden.push(id);
    saveState();
    rebuildEntries();
  }
  function clearEntrySlices(id) {
    for (const k of SLICE_KEYS) delete state[k][id];
  }

  /* ---------------- episode / total editing ---------------- */
  function seasonByKey(entry, key) {
    return entry.seasons.find((s) => s.key === key) || null;
  }
  function persistSeason(entry, s) {
    if (s.added) {
      const idx = Number(s.key.slice(1));
      const arr = state.addedSeasons[entry.id] || [];
      if (arr[idx]) arr[idx].watched = s.watched, arr[idx].total = s.total;
      state.addedSeasons[entry.id] = arr;
    } else {
      if (!state.eps[entry.id]) state.eps[entry.id] = {};
      state.eps[entry.id][s.key] = s.watched;
    }
    saveState();
  }
  function persistTotal(entry, s) {
    if (s.added) {
      const idx = Number(s.key.slice(1));
      const arr = state.addedSeasons[entry.id] || [];
      if (arr[idx]) arr[idx].total = s.total;
      state.addedSeasons[entry.id] = arr;
    } else {
      if (!state.totals[entry.id]) state.totals[entry.id] = {};
      state.totals[entry.id][s.key] = s.total;
    }
    saveState();
  }

  function setWatched(entry, seasonKey, value, opts = {}) {
    const s = seasonByKey(entry, seasonKey);
    if (!s || s.kind !== "season") return;
    const prevWatched = s.watched;
    const prevStatus = entry.status;
    const upper = s.total != null ? s.total : Number.MAX_SAFE_INTEGER;
    s.watched = clamp(Math.round(Number(value) || 0), 0, upper);
    persistSeason(entry, s);
    computeDerived(entry);
    if (!HAS_DOM) return;
    renderStats(true);
    renderContinue();
    renderDeep();
    renderGroups();
    if (openEntryId === entry.id && !document.getElementById("detailModal").hidden) renderDetail();
    if (document.body.classList.contains("inprofile")) renderProfile();
    celebrate(entry, s, prevWatched, prevStatus, opts);
  }

  function setSeasonTotal(entry, seasonKey, value) {
    const s = seasonByKey(entry, seasonKey);
    if (!s || s.kind !== "season") return;
    const raw = String(value ?? "").trim();
    s.total = raw === "" ? null : Math.max(0, parseInt(raw, 10) || 0);
    if (s.total != null && s.watched > s.total) s.watched = s.total;
    persistTotal(entry, s);
    persistSeason(entry, s);
    computeDerived(entry);
    if (!HAS_DOM) return;
    renderStats(true);
    renderContinue();
    renderDeep();
    renderGroups();
    if (openEntryId === entry.id && !document.getElementById("detailModal").hidden) renderDetail();
  }

  function finishSeason(entry, seasonKey) {
    const s = seasonByKey(entry, seasonKey);
    if (!s || s.total == null) return;
    setWatched(entry, seasonKey, s.total);
  }

  function incrementCurrent(entry) {
    let idx = entry.currentIdx;
    if (idx < 0) {
      for (let i = entry.seasons.length - 1; i >= 0; i--) {
        if (entry.seasons[i].kind === "season") { idx = i; break; }
      }
    }
    if (idx < 0) return;
    const s = entry.seasons[idx];
    setWatched(entry, s.key, s.total != null ? clamp(s.watched + 1, 0, s.total) : s.watched + 1);
  }

  function celebrate(entry, season, prevWatched, prevStatus) {
    const seasonDone = season.total != null && prevWatched < season.total && season.watched >= season.total;
    const seriesDone = prevStatus !== "finished" && entry.status === "finished";
    if (!seasonDone && !seriesDone) return;
    const card = $(`.card[data-open="${String(entry.id).replace(/"/g, "")}"]`);
    if (card) {
      card.classList.add(seriesDone ? "yatta2" : "yatta");
      setTimeout(() => card.classList.remove("yatta", "yatta2"), 1600);
    }
    showToast(seriesDone ? `🏆 จบทั้งเรื่องแล้ว! ${entry.title}` : `🎉 จบ ${season.label} ของ ${entry.title} แล้ว`);
  }

  /* ---------------- shared fragments ---------------- */
  function statusInfo(entry) {
    if (entry.status === "finished") return { label: entry.kind === "manga" ? "อ่านจบแล้ว" : "จบแล้ว", cls: "finished" };
    if (entry.status === "new") return { label: entry.kind === "manga" ? "ยังไม่อ่าน" : "ยังไม่เริ่ม", cls: "new" };
    return { label: "กำลังดู/อ่าน", cls: "watching" };
  }
  function allTagsOf(entry) {
    const user = entry.tagsUser || [];
    const genres = entry.genres || [];
    const merged = [];
    for (const t of [...user, ...genres]) {
      const key = String(t).toLowerCase();
      if (!merged.some((x) => String(x).toLowerCase() === key)) merged.push(String(t));
    }
    return merged;
  }
  function taglineInfo(entry) {
    const cur = entry.currentIdx >= 0 ? entry.seasons[entry.currentIdx] : null;
    if (entry.status === "finished") {
      return entry.dates.finished
        ? { text: `ดูจบแล้วเมื่อ ${fmtThaiDate(entry.dates.finished)}`, cls: "done" }
        : { text: "ดูจบทั้งเรื่องแล้ว 🎉", cls: "done" };
    }
    if (entry.status === "watching") {
      if (entry.aniStatus === "RELEASING") {
        return { text: `กำลังฉายตอนนี้ · ดูถึงตอนที่ ${entry.sumWatched + 1}`, cls: "on-air" };
      }
      if (cur) return { text: `กำลังดูอยู่ · ค้างที่ ${cur.label}`, cls: "watching" };
      return { text: "กำลังดูอยู่", cls: "watching" };
    }
    const thisYear = new Date().getFullYear();
    if (entry.aniStatus === "RELEASING") return { text: "กำลังฉาย · ยังไม่เริ่มดู", cls: "on-air" };
    if (entry.year && entry.year > thisYear) return { text: "รอเปิดตัว", cls: "wait" };
    return { text: entry.kind === "manga" ? "ยังไม่อ่าน" : "ยังไม่เริ่มดู", cls: "wait" };
  }

  function statsHTML(list = visible()) {
    const finished = list.filter((e) => e.status === "finished").length;
    const watching = list.filter((e) => e.status === "watching").length;
    const notStarted = list.filter((e) => e.status === "new").length;
    const totalMinutes = list.reduce((a, e) => a + e.watchMinutes, 0);
    const rated = list.filter((e) => e.rating != null);
    const avg = rated.length ? (rated.reduce((a, e) => a + e.rating, 0) / rated.length).toFixed(2) : "—";
    const items = [
      [`${fmtNum(list.length)} <small>เรื่อง</small>`, "เรื่องทั้งหมด"],
      [`${fmtNum(finished)} <small>เรื่อง</small>`, "จบแล้ว"],
      [`${fmtNum(watching)} <small>เรื่อง</small>`, "กำลังดู/อ่าน"],
      [`${fmtNum(notStarted)} <small>เรื่อง</small>`, "ยังไม่เริ่ม"],
      [fmtWatchLong(totalMinutes), "เวลาที่ดู"],
      [`${avg}<small>/10</small>`, "คะแนนเฉลี่ย"],
    ];
    return items.map(([v, l]) => `<div class="stat"><b class="num">${v}</b><span>${esc(l)}</span></div>`).join("");
  }

  function renderStats(pop = false) {
    if (!HAS_DOM) return;
    const host = $("#statsRow");
    if (!host) return;
    host.innerHTML = statsHTML();
    if (pop) {
      $$(".stat", host).forEach((el) => el.classList.add("pop"));
      setTimeout(() => $$(".stat", host).forEach((el) => el.classList.remove("pop")), 500);
    }
  }

  function deepStatsHTML(list = visible()) {
    const counts = { finished: 0, watching: 0, new: 0 };
    for (const e of list) counts[e.status] = (counts[e.status] || 0) + 1;
    const total = Math.max(1, list.length);
    const seg = (n, color) => `${color} ${(n / total) * 100}%`;
    let acc = 0;
    const parts = [
      ["จบแล้ว", counts.finished, "#34d399"],
      ["กำลังดู/อ่าน", counts.watching, "#ec4899"],
      ["ยังไม่เริ่ม", counts.new, "#8d7bb8"],
    ].map(([label, n, color]) => {
      const start = (acc / total) * 100;
      acc += n;
      const end = (acc / total) * 100;
      return { label, n, color, css: `${color} ${start}% ${end}%` };
    });
    const donutCss = `conic-gradient(${parts.map((p) => p.css).join(",")})`;
    const legend = parts
      .map((p) => `<div class="li"><span class="dot" style="background:${p.color}"></span>${esc(p.label)}<b>${fmtNum(p.n)} · ${Math.round((p.n / total) * 100)}%</b></div>`)
      .join("");

    const catMap = new Map();
    for (const e of list) {
      const cur = catMap.get(e.category) || { minutes: 0, ratedSum: 0, ratedN: 0 };
      cur.minutes += e.watchMinutes;
      if (e.rating != null) { cur.ratedSum += e.rating; cur.ratedN += 1; }
      catMap.set(e.category, cur);
    }
    const maxMin = Math.max(1, ...[...catMap.values()].map((c) => c.minutes));
    const timeBars = [...catMap.entries()]
      .sort((a, b) => b[1].minutes - a[1].minutes)
      .map(([cat, c]) => `
        <div class="dsbar"><span class="lb">${categoryIcon(cat)} ${esc(cat)}</span>
        <span class="tr"><i style="width:${Math.round((c.minutes / maxMin) * 100)}%"></i></span>
        <span class="vl">${fmtNum(Math.round(c.minutes / 60))} ชม.</span></div>`)
      .join("");
    const ratedCats = [...catMap.entries()].filter(([, c]) => c.ratedN > 0);
    const maxAvg = Math.max(1, ...ratedCats.map(([, c]) => c.ratedSum / c.ratedN));
    const avgBars = ratedCats
      .sort((a, b) => b[1].ratedSum / b[1].ratedN - a[1].ratedSum / a[1].ratedN)
      .map(([cat, c]) => {
        const avg = c.ratedSum / c.ratedN;
        return `<div class="dsbar"><span class="lb">${categoryIcon(cat)} ${esc(cat)}</span>
          <span class="tr"><i style="width:${Math.round((avg / maxAvg) * 100)}%"></i></span>
          <span class="vl">★ ${avg.toFixed(2)}</span></div>`;
      })
      .join("");

    const totalEps = list.reduce((a, e) => a + e.sumWatched, 0);
    const ratedList = list.filter((e) => e.rating != null);
    const avgAll = ratedList.length ? (ratedList.reduce((a, e) => a + e.rating, 0) / ratedList.length).toFixed(2) : "—";
    const finishPct = Math.round((counts.finished / total) * 100);

    return `
      <div class="dspanel"><h3>🍩 สัดส่วนสถานะ</h3>
        <div class="dsflex"><div class="donut" style="background:${donutCss}"></div><div class="dslegend">${legend}</div></div></div>
      <div class="dspanel"><h3>⏱️ เวลาดูตามแนว</h3>${timeBars || `<p class="empty-note">ยังไม่มีข้อมูล</p>`}</div>
      <div class="dspanel"><h3>🔢 ตัวเลขรวม</h3>
        <div class="dsbig-row">
          <div class="cell"><div class="dsbig">${fmtNum(totalEps)}</div><span>ตอนที่ดู/อ่านแล้ว</span></div>
          <div class="cell"><div class="dsbig">★ ${avgAll}</div><span>คะแนนเฉลี่ย (${fmtNum(ratedList.length)} เรื่อง)</span></div>
          <div class="cell"><div class="dsbig">${finishPct}%</div><span>จบแล้วทั้งเรื่อง</span></div>
        </div></div>
      <div class="dspanel"><h3>⭐ คะแนนเฉลี่ยตามแนว</h3>${avgBars || `<p class="empty-note">ยังไม่มีคะแนน</p>`}</div>`;
  }

  function renderDeep() {
    if (!HAS_DOM) return;
    const host = $("#deepGrid");
    if (host) host.innerHTML = deepStatsHTML();
  }

  function posterHTML(entry, cls = "poster") {
    const emoji = entry.kind === "manga" ? "📚" : "📺";
    if (entry.cover) {
      return `<img class="${cls}" src="${esc(entry.cover)}" alt="${esc(entry.title)}" loading="lazy" referrerpolicy="no-referrer" data-entry-img="${esc(entry.id)}">`;
    }
    return `<div class="${cls} poster-fallback" aria-hidden="true">${emoji}</div>`;
  }
  function bindPosterErrors(root) {
    if (!HAS_DOM || !root) return;
    $$("img.poster, img.mcover", root).forEach((img) => {
      if (img.dataset.errBound) return;
      img.dataset.errBound = "1";
      img.addEventListener("error", () => {
        const fb = document.createElement("div");
        fb.className = `${img.className} poster-fallback`;
        fb.setAttribute("aria-hidden", "true");
        fb.textContent = "📺";
        img.replaceWith(fb);
        const id = img.dataset.entryImg;
        if (id && !img.dataset.retried) {
          img.dataset.retried = "1";
          const entry = byId(id);
          if (entry && entry.cover) {
            const badSrc = entry.cover;
            entry.cover = null;
            if (artCache[id] && artCache[id].cover === badSrc) delete artCache[id];
            fetchArtFor(entry)
              .then((art) => {
                if (art && !art.miss) {
                  artCache[id] = art;
                  writeJSON(LS_ART, artCache);
                  applyArt(entry);
                  renderHome();
                  if (openEntryId === id && !$("#detailModal")?.hidden) renderDetail();
                }
              })
              .catch(() => {});
          }
        }
      });
    });
  }

  /* ---------------- toast / confirm / lightbox / popovers ---------------- */
  let toastTimer = null;
  let toastActionFn = null;
  function showToast(msg, action = null) {
    if (!HAS_DOM) return;
    const host = $("#toast");
    if (!host) return;
    $("#toastMsg").textContent = msg;
    const btn = $("#toastAction");
    toastActionFn = action && action.fn ? action.fn : null;
    if (action) {
      btn.hidden = false;
      btn.textContent = action.label || "เลิกทำ";
    } else {
      btn.hidden = true;
    }
    host.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => host.classList.remove("show"), action ? 6500 : 3500);
  }

  let confirmResolve = null;
  function showConfirm({ emoji = "🫣", line = "แน่ใจนะ?", yesLabel = "うん、本気だよ。 · ฉันแน่ใจ" } = {}) {
    return new Promise((resolve) => {
      if (!HAS_DOM) return resolve(true);
      confirmResolve = resolve;
      $("#dioEmoji").textContent = emoji;
      $("#dioLine").textContent = line;
      $("#dioYes").textContent = yesLabel;
      $("#dio").hidden = false;
    });
  }
  function resolveConfirm(val) {
    const r = confirmResolve;
    confirmResolve = null;
    const dio = HAS_DOM ? $("#dio") : null;
    if (dio) dio.hidden = true;
    if (r) r(val);
  }

  let ageResolve = null;
  function showAgeGate() {
    return new Promise((resolve) => {
      if (!HAS_DOM) return resolve(false);
      ageResolve = resolve;
      $("#ageModal").hidden = false;
    });
  }
  function resolveAge(val) {
    const r = ageResolve;
    ageResolve = null;
    const m = HAS_DOM ? $("#ageModal") : null;
    if (m) m.hidden = true;
    if (r) r(val);
  }
  function needsAgeGate(entry) {
    if (!entry || settings.ageOK) return false;
    const hay = `${entry.category} ${allTagsOf(entry).join(" ")}`.toLowerCase();
    return hay.includes("เฮนไท") || hay.includes("18+") || hay.includes("hentai");
  }

  function openLightbox(src, caption) {
    if (!HAS_DOM || !src) return;
    const box = $("#imgbox");
    const img = $("#imgboxImg");
    img.src = src;
    img.alt = caption || "";
    $("#imgboxCaption").textContent = caption || "";
    box.hidden = false;
  }
  function closeLightbox() {
    const box = HAS_DOM ? $("#imgbox") : null;
    if (box) box.hidden = true;
  }

  let openPopoverEl = null;
  function closePopovers() {
    if (!HAS_DOM) return;
    for (const id of ["#catMenu", "#sortMenu", "#statusMenu", "#resetMenu"]) {
      const el = $(id);
      if (el) el.hidden = true;
    }
    openPopoverEl = null;
    const tb = $("#toolbox");
    if (tb) tb.classList.remove("open");
  }
  function showPopover(menuEl, anchor) {
    if (!HAS_DOM || !menuEl || !anchor) return;
    closePopovers();
    menuEl.hidden = false;
    const r = anchor.getBoundingClientRect();
    const mw = menuEl.offsetWidth || 220;
    const mh = menuEl.offsetHeight || 240;
    let left = clamp(r.left, 8, Math.max(8, window.innerWidth - mw - 8));
    let top = r.bottom + 6;
    if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
    menuEl.style.left = `${left}px`;
    menuEl.style.top = `${top}px`;
    openPopoverEl = menuEl;
  }

  /* ---------------- home: continue rail ---------------- */
  let activeCategory = "all";
  let activeStatus = "all";
  let activeTag = null;
  let queryText = "";
  let sortMode = "original";
  let openEntryId = null;

  const SORT_MODES = [
    ["original", "ลำดับเดิม"],
    ["yearAsc", "ปีเก่า → ใหม่"],
    ["yearDesc", "ปีใหม่ → เก่า"],
    ["rating", "คะแนนสูงสุด"],
    ["percent", "ใกล้จบที่สุด"],
    ["watched", "ดูเยอะที่สุด"],
    ["time", "เวลาดูมากที่สุด"],
    ["title", "ชื่อ A → Z"],
  ];

  function currentSeason(entry) {
    return entry.currentIdx >= 0 ? entry.seasons[entry.currentIdx] : null;
  }

  function renderContinue() {
    if (!HAS_DOM) return;
    const list = visible()
      .filter((e) => e.status === "watching")
      .sort((a, b) => b.percent - a.percent || (a.remaining ?? 1e9) - (b.remaining ?? 1e9));
    $("#continueCount").textContent = list.length ? `${fmtNum(list.length)} เรื่อง` : "";
    const rail = $("#continueRail");
    if (!rail) return;
    if (!list.length) {
      rail.innerHTML = `<p class="empty-note">ไม่มีเรื่องที่กำลังดูค้างอยู่ 🎉</p>`;
      return;
    }
    rail.innerHTML = list
      .map((e) => {
        const cur = currentSeason(e);
        const where = cur ? `ค้างที่ ${cur.label}${cur.total != null ? ` — ตอนที่ ${cur.watched + 1}` : ""}` : "";
        const denomTxt = e.denom != null ? `${fmtNum(e.sumWatched)}/${fmtNum(e.denom)}${e.totalInfo.plus ? "+" : ""}` : fmtNum(e.sumWatched);
        const remainTxt = e.remaining != null && e.remaining > 0 ? ` · เหลือ ${fmtNum(e.remaining)} ตอน` : "";
        const accent = e.color ? ` style="${accentStyle(e.color)}"` : "";
        return `
          <div class="continue-card card" data-open="${esc(e.id)}"${accent} role="button" tabindex="0" title="${esc(e.title)}">
            ${posterHTML(e)}
            <div class="cw-body">
              <h3>${esc(e.title)}</h3>
              <div class="fig">${denomTxt} · ${e.percent}%${remainTxt}</div>
              <div class="where">${esc(where)}</div>
              <div class="rail-row">
                <div class="bar"><i style="width:${e.percent}%"></i></div>
              </div>
              <div class="cw-btns">
                <button class="plus1" data-plus1="${esc(e.id)}" type="button" title="ดูเพิ่ม 1 ตอน">+1</button>
                ${cur && cur.total != null ? `<button class="fin-btn" data-fin-current="${esc(e.id)}" type="button" title="จบซีซันนี้เลย">✔ จบซีซัน</button>` : ""}
              </div>
            </div>
          </div>`;
      })
      .join("");
    bindPosterErrors(rail);
  }

  /* ---------------- home: cards & groups ---------------- */
  function seasonStateText(s) {
    if (s.kind !== "season") return "";
    if (s.total != null) {
      if (s.watched >= s.total) return "ดูจบแล้ว";
      if (s.watched === 0) return "ยังไม่เริ่มดู";
      return `ดูถึงตอนที่ ${s.watched + 1}`;
    }
    if (s.watched > 0) return "กำลังดู";
    return "ยังไม่เริ่มดู";
  }
  function seasonPercent(s) {
    if (s.kind !== "season" || s.total == null || s.total === 0) return 0;
    return clamp(Math.round((s.watched / s.total) * 100), 0, 100);
  }
  function scoreBadge(entry) {
    if (entry.rating == null) return `<span class="scoreB na" title="ยังไม่มีคะแนน">★ -</span>`;
    const cls = entry.rating >= 8.5 ? "hi" : entry.rating >= 7 ? "mid" : "low";
    return `<span class="scoreB ${cls}" title="คะแนนของฉัน">★ ${entry.rating.toFixed(1).replace(/\.0$/, "")}</span>`;
  }

  function seasonRowHTML(entry, s, idx) {
    const marker = idx === entry.currentIdx ? " · กำลังดู" : "";
    if (s.kind === "note") {
      const txt = s.note ? `${s.label}: ${s.note}` : s.label;
      return `<div class="season-row note-row"><span>${esc(txt)}</span></div>`;
    }
    const pct = seasonPercent(s);
    const baseState = seasonStateText(s);
    const state = s.annotation && !baseState.includes(s.annotation) ? `${baseState} (${s.annotation})` : baseState;
    const count = `${fmtNum(s.watched)}/${s.total != null ? fmtNum(s.total) : "--"}`;
    const bar = s.total != null ? `<div class="bar"><i class="${pct >= 100 ? "full" : ""}" style="width:${pct}%"></i></div>` : "";
    const decDisabled = s.watched <= 0 ? " disabled" : "";
    const showFin = s.total != null && s.watched < s.total;
    return `
      <div class="season-row${s.total != null && s.watched >= s.total ? " done" : ""}">
        <span class="s-label">${esc(s.label)}${marker}</span>
        <span class="s-state${idx === entry.currentIdx ? " now" : ""}">${esc(state)}</span>
        <span class="s-count">${pct}% ${count}</span>
        <span class="s-btns">
          <button class="mini-stepper" type="button" data-step="-1" data-entry="${esc(entry.id)}" data-season-key="${esc(s.key)}" title="ลดลง 1 ตอน"${decDisabled}>−</button>
          <button class="mini-stepper" type="button" data-step="1" data-entry="${esc(entry.id)}" data-season-key="${esc(s.key)}" title="เพิ่มขึ้น 1 ตอน">+</button>
          ${showFin ? `<button class="fin-btn" type="button" data-fin="${esc(s.key)}" data-entry="${esc(entry.id)}" title="จบซีซันนี้">จบ</button>` : ""}
        </span>
        ${bar}
      </div>`;
  }

  function linksToText(links) {
    return (links || []).map((l) => (l.label ? `${l.label} | ${l.url}` : l.url)).join("\n");
  }
  function parseLinksText(text) {
    const out = [];
    for (const rawLine of String(text || "").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const pipe = line.split("|").map((x) => x.trim());
      let label = "", url = "";
      if (pipe.length >= 2 && /^https?:|^data:/.test(pipe[pipe.length - 1])) {
        url = pipe[pipe.length - 1];
        label = pipe.slice(0, -1).join(" | ");
      } else {
        url = line.split(/\s+/)[0];
        label = line.slice(url.length).trim().replace(/^[-–—:]+/, "").trim();
      }
      if (!/^https?:\/\//.test(url) && !url.startsWith("data:")) continue;
      out.push({ label: label || url, url });
    }
    return out;
  }

  function cardHTML(entry) {
    const st = statusInfo(entry);
    const totalTxt =
      entry.denom != null
        ? `${fmtNum(entry.sumWatched)}/${fmtNum(entry.denom)}${entry.totalInfo.plus ? "+" : ""}`
        : fmtNum(entry.sumWatched);
    const ann = entry.totalInfo.annotation ? ` (${entry.totalInfo.annotation})` : "";
    const watchLabel = entry.kind === "manga" ? "เวลาที่อ่านทั้งหมด" : "เวลาที่ดูทั้งหมด";
    const tagline = taglineInfo(entry);
    const tags = allTagsOf(entry).slice(0, 5);
    const accent = entry.color ? ` style="${accentStyle(entry.color)}"` : "";
    const motif = entry.motif || categoryIcon(entry.category);
    const stCls = entry.status === "finished" ? "st-done" : entry.status === "watching" ? "st-watch" : "st-not";
    const datesParts = [];
    if (entry.dates.added) datesParts.push(`เพิ่มเข้า: <b>${esc(fmtThaiDate(entry.dates.added))}</b>`);
    if (entry.dates.finished) datesParts.push(`ดูจบ: <b>${esc(fmtThaiDate(entry.dates.finished))}</b>`);
    return `
      <article class="card" data-open="${esc(entry.id)}" tabindex="0" role="button" title="${esc(entry.title)}"${accent}>
        <span class="motif" aria-hidden="true">${esc(motif)}</span>
        <div class="card-top">
          <div class="poster-wrap">
            ${posterHTML(entry)}
            ${entry.cover ? `<button class="zoombtn" type="button" data-zoom="${esc(entry.id)}" title="ขยายปก">⤢</button>` : ""}
          </div>
          <div style="min-width:0;flex:1">
            <h3>${esc(entry.title)}${entry.year ? `<span class="year">${entry.year}</span>` : ""}</h3>
            ${entry.altTitle ? `<button class="alt-pill" type="button" data-copy="${esc(entry.altTitle)}" title="แตะเพื่อคัดลอกชื่ออื่น">${esc(entry.altTitle)}</button><br>` : ""}
            <div class="meta-line">
              <span>${categoryIcon(entry.category)} ${esc(entry.category)}</span>
              <span class="badge ${st.cls}">${esc(st.label)}</span>
              ${scoreBadge(entry)}
            </div>
            <div class="meta-line" style="margin-top:5px"><span class="parts">${esc(entry.partsText)}</span>
            ${entry.idMal ? `<span class="badge" title="MyAnimeList">MAL #${entry.idMal}</span>` : ""}</div>
            <p class="tagline-status"><span class="st ${tagline.cls}">${esc(tagline.text)}</span></p>
            ${datesParts.length ? `<p class="datesline">${datesParts.join(" · ")}</p>` : ""}
            ${tags.length ? `<div class="tags">${tags.map((t) => `<button class="tag${activeTag === t ? " on" : ""}" type="button" data-tag="${esc(t)}">#${esc(t)}</button>`).join("")}</div>` : ""}
          </div>
        </div>
        ${entry.seasons.map((s, i) => seasonRowHTML(entry, s, i)).join("")}
        <div class="card-foot">
          <span>รวมทั้งเรื่อง: <b>${totalTxt}</b> ${entry.percent}%${ann}</span>
          <span>${watchLabel}: <b>${fmtClock(entry.watchMinutes)}</b></span>
        </div>
        <div class="card-foot" style="border-top:1px dashed rgba(196,181,253,0.12);padding-top:10px">
          <button class="fbtn stbtn ${stCls}" type="button" data-status-btn="${esc(entry.id)}" title="เปลี่ยนสถานะเอง">${esc(st.label)}${entry.manualStatus ? " · ตั้งเอง ✎" : " ▾"}</button>
          <button class="fbtn" type="button" data-paste-btn="${esc(entry.id)}">🔗 ลิงก์ของฉัน${entry.links.length ? ` (${entry.links.length})` : ""}</button>
          <button class="fbtn" type="button" data-detail-btn="${esc(entry.id)}">รายละเอียด</button>
        </div>
        <div class="pastebox" data-pastebox="${esc(entry.id)}" hidden>
          <textarea data-links-text="${esc(entry.id)}" placeholder="วางลิงก์ผู้ใช้เพิ่ม (เว็บสตรีมที่คุณระบุเอง) บรรทัดละลิงก์&#10;ชื่อที่อยากเรียก | https://…">${esc(linksToText(entry.links))}</textarea>
          <div class="pbtns">
            <button class="btn small" type="button" data-links-save="${esc(entry.id)}">💾 บันทึกลิงก์</button>
            <button class="btn small ghost" type="button" data-paste-close="${esc(entry.id)}">ปิด</button>
          </div>
        </div>
        <div class="open-hint">คลิกการ์ดเพื่อดูรายละเอียด · แก้ไข</div>
      </article>`;
  }

  function sortEntries(list) {
    const arr = [...list];
    const yearKey = (e) => (e.year == null ? 1e9 : e.year);
    switch (sortMode) {
      case "yearAsc": arr.sort((a, b) => yearKey(a) - yearKey(b) || a.title.localeCompare(b.title, "en")); break;
      case "yearDesc": arr.sort((a, b) => yearKey(b) - yearKey(a) || a.title.localeCompare(b.title, "en")); break;
      case "rating": arr.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || yearKey(a) - yearKey(b)); break;
      case "percent": arr.sort((a, b) => b.percent - a.percent || b.sumWatched - a.sumWatched); break;
      case "watched": arr.sort((a, b) => b.sumWatched - a.sumWatched); break;
      case "time": arr.sort((a, b) => b.watchMinutes - a.watchMinutes); break;
      case "title": arr.sort((a, b) => a.title.localeCompare(b.title, "en")); break;
      default: break; // original order
    }
    return arr;
  }

  function matchesFilters(e) {
    if (activeCategory !== "all" && e.category !== activeCategory) return false;
    if (activeStatus !== "all" && e.status !== activeStatus) return false;
    if (activeTag && !allTagsOf(e).some((t) => t.toLowerCase() === String(activeTag).toLowerCase())) return false;
    if (queryText) {
      const hay = normalizeTitle(
        `${e.title} ${e.altTitle || ""} ${e.category} ${allTagsOf(e).join(" ")} ${e.year || ""}`
      );
      if (!hay.includes(queryText)) return false;
    }
    return true;
  }

  function filteredEntries() {
    return sortEntries(visible().filter(matchesFilters));
  }

  function categoryOrder() {
    const order = [];
    for (const e of visible()) if (!order.includes(e.category)) order.push(e.category);
    return order;
  }

  function renderGroups() {
    if (!HAS_DOM) return;
    const list = filteredEntries();
    const host = $("#groupedList");
    if (!host) return;
    const rc = $("#resultCount");
    const filtersOn = activeCategory !== "all" || activeStatus !== "all" || activeTag || queryText;
    if (rc) rc.textContent = filtersOn ? `แสดง ${fmtNum(list.length)} จาก ${fmtNum(visible().length)} เรื่อง` : "";
    if (!list.length) {
      host.innerHTML = `<div class="empty"><p>ไม่พบเรื่องที่ค้นหา — ลองคำอื่นดูนะ 🔍</p></div>`;
      return;
    }
    const order = categoryOrder();
    const byCat = new Map();
    for (const e of list) {
      if (!byCat.has(e.category)) byCat.set(e.category, []);
      byCat.get(e.category).push(e);
    }
    const cats = [...byCat.keys()].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const collapsed = new Set(settings.collapsedCats || []);
    host.innerHTML = cats
      .map((cat) => {
        const items = byCat.get(cat);
        const isCollapsed = collapsed.has(cat);
        return `
          <section class="section">
            <div class="section-head">
              <h2>${categoryIcon(cat)} แนว ${esc(cat)} <span class="count">${fmtNum(items.length)} เรื่อง</span></h2>
              <button class="group-fold" type="button" data-fold="${esc(cat)}" title="${isCollapsed ? "กางหมวดนี้" : "พับหมวดนี้"}">${isCollapsed ? "▸" : "▾"}</button>
            </div>
            ${isCollapsed ? "" : `<div class="grid">${items.map(cardHTML).join("")}</div>`}
          </section>`;
      })
      .join("");
    bindPosterErrors(host);
  }

  function renderFilterButtons() {
    if (!HAS_DOM) return;
    const catBtn = $("#catBtn");
    if (catBtn) {
      catBtn.innerHTML = `📂 หมวด: ${esc(activeCategory === "all" ? "ทั้งหมด" : activeCategory)} <span class="caret">▼</span>`;
      catBtn.classList.toggle("on", activeCategory !== "all");
    }
    const sortBtn = $("#sortBtn");
    if (sortBtn) {
      const label = (SORT_MODES.find((m) => m[0] === sortMode) || SORT_MODES[0])[1];
      sortBtn.innerHTML = `⇅ เรียง: ${esc(label)} <span class="caret">▼</span>`;
      sortBtn.classList.toggle("on", sortMode !== "original");
    }
    const sc = $("#statusChips");
    if (sc) {
      const all = visible();
      const defs = [
        ["all", "สถานะ: ทั้งหมด", all.length],
        ["watching", "กำลังดู/อ่าน", all.filter((e) => e.status === "watching").length],
        ["finished", "จบแล้ว", all.filter((e) => e.status === "finished").length],
        ["new", "ยังไม่เริ่ม", all.filter((e) => e.status === "new").length],
      ];
      sc.innerHTML = defs
        .map(([v, l, n]) => `<button class="chip${activeStatus === v ? " on" : ""}" type="button" data-status="${v}">${esc(l)}<span class="n">${fmtNum(n)}</span></button>`)
        .join("");
    }
    const tb = $("#tagbar");
    if (tb) {
      const counts = new Map();
      for (const e of visible()) {
        for (const t of allTagsOf(e)) counts.set(t, (counts.get(t) || 0) + 1);
      }
      if (!counts.size) {
        tb.innerHTML = "";
      } else {
        tb.innerHTML =
          `<span style="color:var(--faint);font-size:12px;margin-right:2px">แท็ก:</span>` +
          [...counts.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en"))
            .map(([t, n]) => `<button class="tagchip${activeTag === t ? " on" : ""}" type="button" data-tagchip="${esc(t)}">#${esc(t)}<span class="n">${fmtNum(n)}</span></button>`)
            .join("");
      }
    }
  }

  function renderHome() {
    if (!HAS_DOM) return;
    renderStats();
    renderContinue();
    renderDeep();
    renderFilterButtons();
    renderGroups();
  }

  /* ---------------- popover menus content ---------------- */
  function openCategoryMenu(anchor) {
    const menu = $("#catMenu");
    const all = visible();
    const counts = new Map();
    for (const e of all) counts.set(e.category, (counts.get(e.category) || 0) + 1);
    const item = (value, label, n) =>
      `<button type="button" data-cat-value="${esc(value)}" class="${activeCategory === value ? "on" : ""}">${esc(label)}<span class="n">${fmtNum(n)}</span></button>`;
    menu.innerHTML =
      item("all", "📂 ทั้งหมด", all.length) +
      `<div class="csep"></div>` +
      categoryOrder().map((c) => item(c, `${categoryIcon(c)} ${c}`, counts.get(c) || 0)).join("");
    showPopover(menu, anchor);
  }

  function openSortMenu(anchor) {
    const menu = $("#sortMenu");
    menu.innerHTML = SORT_MODES.map(
      ([v, l]) => `<button type="button" data-sort-value="${v}" class="${sortMode === v ? "on" : ""}">${esc(l)}</button>`
    ).join("");
    showPopover(menu, anchor);
  }

  function openStatusMenu(entry, anchor) {
    const menu = $("#statusMenu");
    const opts = [
      ["", entry.manualStatus ? "กลับเป็นอัตโนมัติ" : "สถานะอัตโนมัติ (ตามความคืบหน้า)"],
      ["watching", "กำลังดู/อ่าน"],
      ["finished", entry.kind === "manga" ? "อ่านจบแล้ว" : "จบแล้ว"],
      ["new", entry.kind === "manga" ? "ยังไม่อ่าน" : "ยังไม่เริ่ม"],
    ];
    menu.innerHTML =
      `<p class="rtitle">สถานะของ “${esc(entry.title)}”</p>` +
      opts
        .map(([v, l]) => {
          const on = (v === "" && !entry.manualStatus) || entry.manualStatus === v;
          return `<button type="button" data-manual-status="${v}" data-entry="${esc(entry.id)}" class="${on ? "on" : ""}">${on ? "✓ " : ""}${esc(l)}</button>`;
        })
        .join("");
    showPopover(menu, anchor);
  }

  /* ---------------- detail modal ---------------- */
  const LEGAL_SITES = [
    ["Crunchyroll", (q) => `https://www.crunchyroll.com/search?q=${q}`],
    ["Netflix", (q) => `https://www.netflix.com/search?q=${q}`],
    ["Disney+", (q) => `https://www.disneyplus.com/search?q=${q}`],
    ["Prime Video", (q) => `https://www.primevideo.com/search?query=${q}`],
    ["Bilibili", (q) => `https://www.bilibili.tv/th/search?keyword=${q}`],
    ["YouTube", (q) => `https://www.youtube.com/results?search_query=${q}`],
    ["AniList", (q) => `https://anilist.co/search/anime?query=${q}`],
    ["MyAnimeList", (q) => `https://myanimelist.net/anime.php?q=${q}`],
  ];
  function buildLegalLinks(entry) {
    const q = encodeURIComponent(entry.title);
    return LEGAL_SITES.map(([name, fn]) => ({ name, url: fn(q) }));
  }

  async function maybeAgeGate(entry) {
    if (!needsAgeGate(entry)) return true;
    const ok = await showAgeGate();
    if (ok) {
      settings.ageOK = true;
      saveState();
    }
    return ok;
  }

  async function openDetailById(id) {
    const entry = byId(id);
    if (!entry) return;
    if (!(await maybeAgeGate(entry))) return;
    openEntryId = id;
    const modal = $("#detailModal");
    if (modal) modal.hidden = false;
    document.body.classList.add("hasmore");
    renderDetail();
  }
  function closeDetail() {
    openEntryId = null;
    const modal = HAS_DOM ? $("#detailModal") : null;
    if (modal) modal.hidden = true;
    if (HAS_DOM) document.body.classList.remove("hasmore");
    renderHome();
  }

  function detailInfoItem(key, label, valueHTML) {
    return `<button class="mi miedit" type="button" data-edit-field="${key}" title="คลิกเพื่อแก้ไข">${label}<b>${valueHTML}</b><i class="miarr">✎</i></button>`;
  }

  function renderDetail() {
    if (!HAS_DOM) return;
    const entry = byId(openEntryId);
    const host = $("#detailContent");
    if (!entry || !host) return;
    const st = statusInfo(entry);
    const totalTxt =
      entry.denom != null
        ? `${fmtNum(entry.sumWatched)}/${fmtNum(entry.denom)}${entry.totalInfo.plus ? "+" : ""}`
        : fmtNum(entry.sumWatched);
    const watchLabel = entry.kind === "manga" ? "เวลาที่อ่านทั้งหมด" : "เวลาที่ดูทั้งหมด";
    const tagline = taglineInfo(entry);
    const userTags = entry.tagsUser || [];
    const genres = entry.genres || [];

    const editors = entry.seasons
      .map((s) => {
        if (s.kind !== "season") return "";
        const count = `${fmtNum(s.watched)}/${s.total != null ? fmtNum(s.total) : "--"}`;
        return `
          <div class="editor-row">
            <div class="e-label">${esc(s.label)}${s === entry.seasons[entry.currentIdx] ? " · กำลังดู" : ""}
              <small>${esc(seasonStateText(s))} · ${count} (${seasonPercent(s)}%)</small>
            </div>
            <button class="stepper" type="button" data-dstep="-1" data-season-key="${esc(s.key)}" title="ลดลง 1 ตอน">−</button>
            <input type="number" min="0" ${s.total != null ? `max="${s.total}"` : ""} step="1" value="${s.watched}" data-ep-input="${esc(s.key)}" aria-label="จำนวนตอนที่ดูแล้วของ ${esc(s.label)}">
            <button class="stepper" type="button" data-dstep="1" data-season-key="${esc(s.key)}" title="เพิ่มขึ้น 1 ตอน">+</button>
            <label style="font-size:11px;color:var(--faint)">ตอนทั้งหมด<br>
              <input type="number" class="tot-input" min="0" placeholder="--" value="${s.total != null ? s.total : ""}" data-total-input="${esc(s.key)}" aria-label="จำนวนตอนทั้งหมดของ ${esc(s.label)}">
            </label>
            ${s.total != null && s.watched < s.total ? `<button class="fin-btn" type="button" data-dfin="${esc(s.key)}">✔ จบซีซัน</button>` : ""}
            <button class="del-season" type="button" data-delseason="${esc(s.key)}" title="ลบซีซันนี้">🗑</button>
          </div>`;
      })
      .join("");

    const notes = entry.seasons
      .filter((s) => s.kind === "note")
      .map((s) => `<div class="season-row note-row"><span>${esc(s.note ? `${s.label}: ${s.note}` : s.label)}</span></div>`)
      .join("");

    const linksList = entry.links.length
      ? entry.links
          .map((l, i) => `
            <div class="linkrow">
              <a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">🔗 ${esc(l.label || l.url)}</a>
              <button class="del-season" type="button" data-dellink="${i}" title="ลบลิงก์นี้">🗑</button>
            </div>`)
          .join("")
      : `<p class="empty-note">ยังไม่มีลิงก์ผู้ใช้เพิ่ม — เพิ่มลิงก์สตรีมที่คุณใช้เองด้านล่างได้เลย</p>`;

    const legal = buildLegalLinks(entry)
      .map((l) => `<a class="btn small ghost" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer">▶️ ${esc(l.name)}</a>`)
      .join("");

    const coverBlock = entry.cover
      ? `<img class="mcover" src="${esc(entry.cover)}" alt="${esc(entry.title)}" referrerpolicy="no-referrer" data-zoom="${esc(entry.id)}" title="ขยายปก">`
      : `<div class="mcover poster-fallback" style="display:grid;place-items:center;font-size:34px">${entry.kind === "manga" ? "📚" : "📺"}</div>`;

    host.innerHTML = `
      <div class="mhead">
        ${coverBlock}
        <div style="min-width:0;flex:1">
          <div class="mht"><b>${esc(entry.title)}${entry.year ? ` <span style="color:var(--faint);font-size:0.6em">${entry.year}</span>` : ""}</b></div>
          <p class="tagline-status" style="margin:4px 0 2px"><span class="st ${tagline.cls}">${esc(tagline.text)}</span></p>
          ${entry.dates.added || entry.dates.finished ? `<p class="datesline">${entry.dates.added ? `เพิ่มเข้า: <b>${esc(fmtThaiDate(entry.dates.added))}</b>` : ""}${entry.dates.added && entry.dates.finished ? " · " : ""}${entry.dates.finished ? `ดูจบ: <b>${esc(fmtThaiDate(entry.dates.finished))}</b>` : ""}</p>` : ""}
          <div class="meta-line" style="margin-top:6px">
            <span>${categoryIcon(entry.category)} ${esc(entry.category)}</span>
            <span class="badge ${st.cls}">${esc(st.label)}${entry.manualStatus ? " ✎" : ""}</span>
            <span>${entry.kind === "manga" ? "📚 มังงะ" : "📺 อนิเมะ"}</span>
            ${scoreBadge(entry)}
            <span class="parts">${esc(entry.partsText)}</span>
          </div>
        </div>
      </div>

      <div class="mgrid">
        ${detailInfoItem("category", "หมวด", `${categoryIcon(entry.category)} ${esc(entry.category)}`)}
        ${detailInfoItem("status", "สถานะ", `${esc(st.label)}${entry.manualStatus ? " (ตั้งเอง)" : ""}`)}
        ${detailInfoItem("rating", "คะแนนของฉัน", entry.rating != null ? `★ ${entry.rating.toFixed(1)}` : "—")}
        <div class="mi"><span>ปีที่เริ่ม</span><b>${entry.year || "—"}</b></div>
        <div class="mi"><span>รวมทั้งเรื่อง</span><b>${totalTxt} · ${entry.percent}%</b></div>
        <div class="mi"><span>${watchLabel}</span><b>${fmtClock(entry.watchMinutes)}</b></div>
      </div>
      <div class="meditbox" id="detailEditBox" hidden></div>
      <div class="bar" style="max-width:460px"><i style="width:${entry.percent}%"></i></div>

      ${entry.description ? `<div class="mdesc">${esc(entry.description)}</div>` : ""}
      ${genres.length ? `<div class="tags" style="margin-bottom:4px">${genres.map((g) => `<span class="tag" style="cursor:default">#${esc(g)}</span>`).join("")}</div>` : ""}

      <h4 class="msec">🎞️ ซีซันและการปรับตอน</h4>
      <div class="detail-editor">
        ${editors || `<p class="empty-note">เรื่องนี้ไม่มีข้อมูลจำนวนตอนแยกตามซีซัน</p>`}
        ${notes}
      </div>
      <div class="ssform">
        <input type="text" id="newSeasonName" placeholder="ชื่อภาคใหม่ เช่น SS2: ชื่อภาค">
        <input type="number" id="newSeasonTotal" placeholder="ตอนทั้งหมด" min="0" style="flex:0 0 110px">
        <button class="btn small ghost" type="button" data-addseason>＋ เพิ่มภาคใหม่</button>
      </div>

      <h4 class="msec">📅 วันที่</h4>
      <div class="dateedit">
        <label>เพิ่มเข้า<input type="date" data-date-field="added" value="${esc(entry.dates.added || "")}"></label>
        <label>ดูจบ<input type="date" data-date-field="finished" value="${esc(entry.dates.finished || "")}"></label>
      </div>

      <h4 class="msec">🏷️ แท็กของฉัน</h4>
      <div class="tags" style="margin-bottom:8px">
        ${userTags.length ? userTags.map((t) => `<span class="tag">${esc(t)} <button class="linklike" type="button" data-tagdel="${esc(t)}" title="ลบแท็ก" style="padding:0 2px">×</button></span>`).join("") : `<span class="empty-note">ยังไม่มีแท็กส่วนตัว</span>`}
      </div>
      <div class="ssform" style="margin-top:0">
        <input type="text" id="newTagInput" placeholder="พิมพ์แท็กแล้วกด Enter หรือปุ่มเพิ่ม">
        <button class="btn small ghost" type="button" data-addtag>＋ เพิ่มแท็ก</button>
      </div>

      <h4 class="msec">⭐ คะแนนของฉัน</h4>
      <div class="rate-row">
        <input type="range" min="0" max="10" step="0.1" value="${entry.rating ?? 0}" data-rate-input aria-label="คะแนน">
        <span class="rate-val" data-rate-val>${entry.rating != null ? entry.rating.toFixed(1) : "—"}</span>
        <button class="btn ghost small" type="button" data-rate-clear>ล้างคะแนน</button>
      </div>

      <h4 class="msec">🔗 ลิงก์ของฉัน (ผู้ใช้เพิ่มเอง)</h4>
      ${linksList}
      <div class="ssform">
        <input type="text" id="modalLinkLabel" placeholder="ชื่อเรียก (ไม่ใส่ก็ได้)">
        <input type="url" id="modalLinkUrl" placeholder="https://…">
        <button class="btn small ghost" type="button" data-addlink>＋ เพิ่มลิงก์</button>
      </div>

      <h4 class="msec">▶️ ดูถูกลิขสิทธิ์ (ค้นหาบนแพลตฟอร์ม)</h4>
      <div class="legal-links">${legal}</div>

      <h4 class="msec">🎨 ไอคอนลายน้ำประจำเรื่อง</h4>
      <div class="ssform" style="margin-top:0">
        <input type="text" id="motifInput" maxlength="4" placeholder="เช่น 🐉" value="${esc(entry.motif || "")}" style="flex:0 0 110px">
        <button class="btn small ghost" type="button" data-savemotif>💾 บันทึกไอคอน</button>
      </div>

      <div class="detail-actions">
        <button class="btn ghost small" type="button" data-reset-entry>↩️ รีเซ็ตเรื่องนี้</button>
        <span style="flex:1"></span>
        <button class="btn danger-ghost small" type="button" data-delete-entry>🗑 ลบเรื่องนี้</button>
      </div>`;
    bindPosterErrors(host);
  }

  function openFieldEditor(field) {
    const entry = byId(openEntryId);
    const box = $("#detailEditBox");
    if (!entry || !box) return;
    box.hidden = false;
    if (field === "category") {
      const cats = categoryOrder();
      box.innerHTML = `
        <label>หมวด:</label>
        <select id="editCatSel">${cats.map((c) => `<option value="${esc(c)}" ${c === entry.category ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
        <input type="text" id="editCatCustom" placeholder="หรือพิมพ์หมวดใหม่">
        <button class="btn small" type="button" data-edit-save="category">บันทึก</button>
        <button class="btn small ghost" type="button" data-edit-cancel>ยกเลิก</button>`;
    } else if (field === "status") {
      box.innerHTML = `
        <label>สถานะ:</label>
        <select id="editStatusSel">
          <option value="" ${!entry.manualStatus ? "selected" : ""}>อัตโนมัติ</option>
          <option value="watching" ${entry.manualStatus === "watching" ? "selected" : ""}>กำลังดู/อ่าน</option>
          <option value="finished" ${entry.manualStatus === "finished" ? "selected" : ""}>จบแล้ว</option>
          <option value="new" ${entry.manualStatus === "new" ? "selected" : ""}>ยังไม่เริ่ม</option>
        </select>
        <button class="btn small" type="button" data-edit-save="status">บันทึก</button>
        <button class="btn small ghost" type="button" data-edit-cancel>ยกเลิก</button>`;
    } else if (field === "rating") {
      box.innerHTML = `
        <label>คะแนน (0–10):</label>
        <input type="number" id="editRatingInput" min="0" max="10" step="0.1" value="${entry.rating ?? ""}" style="flex:0 0 110px">
        <button class="btn small" type="button" data-edit-save="rating">บันทึก</button>
        <button class="btn small ghost" type="button" data-edit-cancel>ยกเลิก</button>`;
    }
  }

  async function deleteCurrentEntry(entry) {
    const ok = await showConfirm({
      emoji: "🗑️",
      line: `ลบเรื่อง “${entry.title}” ออกจากคลังใช่ไหม? (เลิกทำได้จากข้อความแจ้งเตือน)`,
    });
    if (!ok) return;
    const snap = sliceSnapshot(entry.id);
    const customIdx = state.custom.findIndex((c) => String(c.id) === entry.id);
    const removedCustom = customIdx >= 0 ? state.custom[customIdx] : null;
    if (removedCustom) state.custom.splice(customIdx, 1);
    else if (!state.hidden.includes(entry.id)) state.hidden.push(entry.id);
    clearEntrySlices(entry.id);
    saveState();
    rebuildEntries();
    closeDetailSilent();
    showToast(`ลบ “${entry.title}” แล้ว`, {
      label: "เลิกทำ",
      fn: () => {
        sliceRestore(entry.id, snap);
        if (removedCustom && !state.custom.some((c) => String(c.id) === removedCustom.id)) {
          state.custom.push(removedCustom);
          saveState();
          rebuildEntries();
        }
        renderHome();
        showToast("กู้คืนเรื่องแล้ว ✅");
      },
    });
  }

  function closeDetailSilent() {
    openEntryId = null;
    const modal = $("#detailModal");
    if (modal) modal.hidden = true;
    document.body.classList.remove("hasmore");
  }

  /* ---------------- profile ---------------- */
  let activeProfileTab = "overview";
  function topRows(list, valueFn) {
    return list
      .map((e, i) => {
        const rankCls = i === 0 ? " r1" : i === 1 ? " r2" : i === 2 ? " r3" : "";
        return `
          <div class="top-row" data-open="${esc(e.id)}" role="button" tabindex="0" title="${esc(e.title)}">
            <span class="rank${rankCls}">${i + 1}</span>
            <span class="t-title">${esc(e.title)}</span>
            <span class="t-val">${esc(valueFn(e))}</span>
          </div>`;
      })
      .join("");
  }

  function ratingDistHTML(list) {
    const bins = [
      ["9–10 คะแนน", (r) => r >= 9],
      ["8–8.9", (r) => r >= 8 && r < 9],
      ["7–7.9", (r) => r >= 7 && r < 8],
      ["5–6.9", (r) => r >= 5 && r < 7],
      ["0–4.9", (r) => r < 5],
    ];
    const rated = list.filter((e) => e.rating != null);
    const max = Math.max(1, ...bins.map(([, f]) => rated.filter((e) => f(e.rating)).length));
    return bins
      .map(([label, f]) => {
        const n = rated.filter((e) => f(e.rating)).length;
        return `<div class="dsbar"><span class="lb">${label}</span><span class="tr"><i style="width:${Math.round((n / max) * 100)}%"></i></span><span class="vl">${fmtNum(n)} เรื่อง</span></div>`;
      })
      .join("");
  }

  function profilePanelHTML() {
    const list = visible();
    if (activeProfileTab === "rated") {
      const rows = topRows([...list].filter((e) => e.rating != null).sort((a, b) => b.rating - a.rating).slice(0, 15), (e) => `★ ${e.rating.toFixed(1)}`);
      return `<div class="panel"><h3>🏆 คะแนนสูงสุด</h3>${rows || `<p class="empty-note">ยังไม่มีเรื่องที่ให้คะแนน</p>`}</div>`;
    }
    if (activeProfileTab === "time") {
      const rows = topRows([...list].sort((a, b) => b.watchMinutes - a.watchMinutes).slice(0, 15), (e) => fmtClock(e.watchMinutes));
      return `<div class="panel"><h3>⏱️ เวลาที่ดูมากที่สุด</h3>${rows}</div>`;
    }
    if (activeProfileTab === "near") {
      const rows = topRows(
        list.filter((e) => e.status === "watching").sort((a, b) => b.percent - a.percent).slice(0, 15),
        (e) => `${e.percent}%`
      );
      return `<div class="panel"><h3>📺 ใกล้จบที่สุดตอนนี้</h3>${rows || `<p class="empty-note">ไม่มีเรื่องที่กำลังดูค้างอยู่</p>`}</div>`;
    }
    if (activeProfileTab === "cats") {
      const catMap = new Map();
      for (const e of list) {
        const cur = catMap.get(e.category) || { count: 0, minutes: 0 };
        cur.count += 1;
        cur.minutes += e.watchMinutes;
        catMap.set(e.category, cur);
      }
      const maxCount = Math.max(1, ...[...catMap.values()].map((c) => c.count));
      const bars = [...catMap.entries()]
        .map(([cat, c]) => `
          <div class="catbar-row"><span>${categoryIcon(cat)} ${esc(cat)}</span>
          <div class="bar"><i style="width:${Math.round((c.count / maxCount) * 100)}%"></i></div>
          <span style="color:var(--muted)">${fmtNum(c.count)} เรื่อง · ${fmtWatchLong(c.minutes)}</span></div>`)
        .join("");
      return `<div class="two-col" style="margin-top:0">
        <div class="panel"><h3>📂 สัดส่วนตามแนว</h3>${bars}</div>
        <div class="panel"><h3>⭐ การกระจายคะแนน</h3>${ratingDistHTML(list)}</div>
      </div>`;
    }
    // overview
    return `
      <div class="stats" style="margin-top:6px">${statsHTML(list)}</div>
      <div class="dsgrid" style="margin-top:12px">${deepStatsHTML(list)}</div>
      <div class="panel" style="margin-top:12px">
        <h3>⚙️ การตั้งค่าเครื่องนี้</h3>
        <div class="rate-row">
          <label style="font-size:13px;color:var(--muted)">ความยาวเฉลี่ยต่อตอน (นาที) ใช้คิดเวลาที่ดู:
            <input type="number" id="minutesInput" min="1" max="240" value="${settings.minutesPerEp}" style="width:84px;background:var(--panel-solid);border:1px solid var(--line);color:var(--text);border-radius:9px;padding:7px 8px;margin-left:8px">
          </label>
          <button class="btn small" type="button" data-save-minutes>💾 บันทึก</button>
        </div>
        <p class="empty-note" style="margin-top:8px">ค่าเริ่มต้น 24 นาที · การตั้งค่านี้อยู่ในเครื่องนี้เท่านั้น และจะติดไปกับไฟล์สำรอง (ส่งออก)</p>
      </div>`;
  }

  function renderProfile() {
    if (!HAS_DOM) return;
    const host = $("#profileView");
    if (!host) return;
    const tabs = [
      ["overview", "📊 ภาพรวม"],
      ["rated", "🏆 คะแนนสูงสุด"],
      ["time", "⏱️ เวลาดูสูงสุด"],
      ["near", "📺 ใกล้จบที่สุด"],
      ["cats", "📂 ตามแนว"],
    ];
    host.innerHTML = `
      <button class="btn ghost small back-btn" type="button" data-home>← กลับหน้ารวมเรื่อง</button>
      <div class="profile-head">
        <div class="avatar">紫</div>
        <div>
          <h2>โปรไฟล์ของฉัน</h2>
          <p>นักสะสมอนิเมะ · กดโลโก้ AniVault ด้านบนเพื่อกลับมาที่หน้านี้ · คลิกรายการอันดับเพื่อเปิดรายละเอียดเรื่อง</p>
        </div>
      </div>
      <nav class="ptabs">
        ${tabs.map(([v, l]) => `<button class="ptab${activeProfileTab === v ? " on" : ""}" type="button" data-ptab="${v}">${esc(l)}</button>`).join("")}
      </nav>
      ${profilePanelHTML()}`;
  }

  function openProfile() {
    document.body.classList.remove("insafe");
    document.body.classList.add("inprofile");
    openEntryId = null;
    const dm = $("#detailModal");
    if (dm) dm.hidden = true;
    document.body.classList.remove("hasmore");
    renderProfile();
    window.scrollTo({ top: 0 });
  }

  function goHome() {
    document.body.classList.remove("inprofile", "insafe");
    openEntryId = null;
    const dm = HAS_DOM ? $("#detailModal") : null;
    if (dm) dm.hidden = true;
    document.body.classList.remove("hasmore");
    renderHome();
    if (HAS_DOM) window.scrollTo({ top: 0 });
  }

  /* ---------------- AniList artwork + colour ---------------- */
  async function anilistQuery(query, variables) {
    const res = await fetch(ANILIST_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
    });
    if (!res.ok) throw new Error(`AniList HTTP ${res.status}`);
    const json = await res.json();
    return json?.data ?? null;
  }
  const MEDIA_FIELDS = `
    id idMal
    title { english romaji native }
    coverImage { extraLarge large }
    seasonYear episodes averageScore genres description(asHtml) status`;
  const ART_QUERY = `query ($search: String, $type: MediaType) { Media(search: $search, type: $type) { ${MEDIA_FIELDS} } }`;
  const MEDIA_BY_ID_QUERY = `query ($id: Int, $idMal: Int, $type: MediaType) { Media(id: $id, idMal: $idMal, type: $type) { ${MEDIA_FIELDS} } }`;

  function titleMatchScore(query, variants) {
    const q = normalizeTitle(query);
    let best = 0;
    for (const v of variants || []) {
      const t = normalizeTitle(v);
      if (!t || !q) continue;
      if (t === q) return 1;
      if (t.includes(q) || q.includes(t)) best = Math.max(best, 0.9);
      const qt = new Set(q.split(" "));
      const tt = t.split(" ");
      const hit = tt.filter((w) => qt.has(w)).length;
      best = Math.max(best, hit / Math.max(qt.size, tt.length));
    }
    return best;
  }

  function mediaToArt(media, queryTitle) {
    if (!media) return { cover: null, alt: null, year: null, genres: [], description: null, anilistId: null, idMal: null, aniStatus: null, avgScore: null, miss: true };
    const variants = [media.title?.english, media.title?.romaji, media.title?.native].filter(Boolean);
    if (queryTitle && titleMatchScore(queryTitle, variants) < 0.5) {
      return { cover: null, alt: null, year: null, genres: [], description: null, anilistId: null, idMal: null, aniStatus: null, avgScore: null, miss: true };
    }
    const alt = variants.find((v) => normalizeTitle(v) !== normalizeTitle(queryTitle || "")) || null;
    const desc = media.description ? stripHtml(media.description) : "";
    return {
      cover: media.coverImage?.extraLarge || media.coverImage?.large || null,
      alt,
      year: media.seasonYear || null,
      genres: Array.isArray(media.genres) ? media.genres : [],
      description: desc ? desc.slice(0, 420) + (desc.length > 420 ? "…" : "") : null,
      anilistId: media.id || null,
      idMal: media.idMal || null,
      aniStatus: media.status || null,
      avgScore: media.averageScore != null ? media.averageScore / 10 : null,
      miss: false,
    };
  }

  function extractDominantColor(url) {
    return new Promise((resolve) => {
      if (!HAS_DOM || !url) return resolve(null);
      const img = new Image();
      img.crossOrigin = "anonymous";
      const timer = setTimeout(() => resolve(null), 4000);
      img.onload = () => {
        clearTimeout(timer);
        try {
          const cv = document.createElement("canvas");
          cv.width = 24; cv.height = 24;
          const ctx = cv.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, 24, 24);
          const data = ctx.getImageData(0, 0, 24, 24).data;
          let r = 0, g = 0, b = 0, wSum = 0;
          for (let i = 0; i < data.length; i += 16) {
            const cr = data[i], cg = data[i + 1], cb = data[i + 2], a = data[i + 3];
            if (a < 128) continue;
            const mx = Math.max(cr, cg, cb), mn = Math.min(cr, cg, cb);
            const light = (mx + mn) / 2 / 255;
            const sat = mx === mn ? 0 : (mx - mn) / 255;
            const w = sat * (1 - Math.abs(light - 0.45)) + 0.04;
            r += cr * w; g += cg * w; b += cb * w; wSum += w;
          }
          if (!wSum) return resolve(null);
          const hex = [r / wSum, g / wSum, b / wSum]
            .map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0"))
            .join("");
          resolve(`#${hex}`);
        } catch {
          resolve(null); // CORS-blocked cover — keep default violet accent
        }
      };
      img.onerror = () => { clearTimeout(timer); resolve(null); };
      img.src = url;
    });
  }

  async function fetchKitsuArt(entry) {
    const kindPath = entry.kind === "manga" ? "manga" : "anime";
    const params = new URLSearchParams({
      "filter[text]": entry.title,
      "page[limit]": "1",
      [`fields[${kindPath}]`]: "posterImage,titles,canonicalTitle,startDate,averageRating,status",
    });
    const res = await fetch(`https://kitsu.io/api/edge/${kindPath}?${params.toString()}`);
    if (!res.ok) return null;
    const json = await res.json();
    const item = Array.isArray(json?.data) ? json.data[0] : null;
    const attrs = item?.attributes;
    if (!attrs?.posterImage) return null;
    const titles = attrs.titles || {};
    const variants = [titles.en, titles.en_us, attrs.canonicalTitle, titles.en_jp].filter(Boolean);
    if (titleMatchScore(entry.title, variants) < 0.5) return null;
    const statusMap = { current: "RELEASING", finished: "FINISHED", upcoming: "NOT_YET_RELEASED" };
    return {
      cover: attrs.posterImage.large || attrs.posterImage.original || null,
      alt: attrs.canonicalTitle && normalizeTitle(attrs.canonicalTitle) !== normalizeTitle(entry.title) ? attrs.canonicalTitle : null,
      year: attrs.startDate ? parseInt(String(attrs.startDate).slice(0, 4), 10) || null : null,
      genres: [],
      description: null,
      anilistId: null,
      idMal: null,
      aniStatus: statusMap[attrs.status] || null,
      avgScore: attrs.averageRating != null ? parseFloat(attrs.averageRating) / 10 : null,
      miss: false,
      source: "kitsu",
    };
  }

  async function fetchArtFor(entry) {
    const type = entry.kind === "manga" ? "MANGA" : "ANIME";
    try {
      const data = await anilistQuery(ART_QUERY, { search: entry.title, type });
      const art = mediaToArt(data?.Media, entry.title);
      if (!art.miss) return art;
    } catch {
      /* fall through to the Kitsu cover source */
    }
    try {
      const k = await fetchKitsuArt(entry);
      if (k && !k.miss) return k;
    } catch {
      /* no cover source reachable — caller caches a timed miss */
    }
    return mediaToArt(null, "");
  }

  async function fetchMediaBySearch(title, kind) {
    const type = kind === "manga" ? "MANGA" : "ANIME";
    const data = await anilistQuery(ART_QUERY, { search: title, type });
    return data?.Media || null;
  }
  async function fetchMediaByLink(url) {
    const s = String(url || "");
    const ani = s.match(/anilist\.co\/(anime|manga)\/(\d+)/i);
    if (ani) {
      const data = await anilistQuery(MEDIA_BY_ID_QUERY, { id: parseInt(ani[2], 10), type: ani[1].toLowerCase() === "manga" ? "MANGA" : "ANIME" });
      return data?.Media || null;
    }
    const mal = s.match(/myanimelist\.net\/(anime|manga|character)\/(\d+)/i);
    if (mal && mal[1].toLowerCase() !== "character") {
      const data = await anilistQuery(MEDIA_BY_ID_QUERY, { idMal: parseInt(mal[2], 10), type: mal[1].toLowerCase() === "manga" ? "MANGA" : "ANIME" });
      return data?.Media || null;
    }
    return null;
  }

  async function enrichArtwork() {
    const renderNow = () => {
      if (!HAS_DOM) return;
      if (!$("#detailModal")?.hidden && openEntryId) renderDetail();
      else if (document.body.classList.contains("inprofile")) renderProfile();
      else renderHome();
    };
    const RETRY_MS = 24 * 60 * 60 * 1000;
    const now = Date.now();
    const missing = entries.filter((e) => {
      const a = artCache[e.id];
      if (!a) return true;
      return a.miss && now - (a.missAt || 0) > RETRY_MS;
    });
    if (missing.length) {
      let cursor = 0;
      const worker = async () => {
        while (cursor < missing.length) {
          const entry = missing[cursor++];
          try {
            const art = await fetchArtFor(entry);
            if (art.miss) art.missAt = Date.now();
            artCache[entry.id] = art;
          } catch {
            artCache[entry.id] = { cover: null, alt: null, year: null, genres: [], description: null, anilistId: null, idMal: null, aniStatus: null, avgScore: null, miss: true, missAt: Date.now() };
          }
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));
      writeJSON(LS_ART, artCache);
      entries.forEach(applyArt);
      renderNow(); // covers/metadata first — accent colours come in the background
    }
    const needColor = entries.filter((e) => e.cover && !(artCache[e.id] && artCache[e.id].color) && !(artCache[e.id] && artCache[e.id]._colorTried));
    if (needColor.length) {
      let found = false;
      for (let i = 0; i < needColor.length; i += 6) {
        const chunk = needColor.slice(i, i + 6);
        await Promise.all(
          chunk.map(async (e) => {
            if (!artCache[e.id]) artCache[e.id] = { cover: e.cover };
            artCache[e.id]._colorTried = true;
            const c = await extractDominantColor(e.cover);
            if (c) {
              artCache[e.id].color = c;
              found = true;
            }
          })
        );
      }
      writeJSON(LS_ART, artCache);
      if (found) {
        entries.forEach(applyArt);
        renderNow();
      }
    }
  }

  /* ---------------- AniList airing schedule (6h cache) ---------------- */
  const AIRING_QUERY = `
    query ($start: Int, $end: Int) {
      Page(perPage: 50) {
        airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
          airingAt episode timeUntilAiring
          media { id idMal title { english romaji native } }
        }
      }
    }`;

  function relativeThai(seconds) {
    const s = Math.max(0, Math.round(seconds || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `เหลือ ${d} วัน ${h} ชม.`;
    if (h > 0) return `เหลือ ${h} ชม. ${m} นาที`;
    if (m > 0) return `เหลือ ${m} นาที`;
    return "กำลังจะฉาย!";
  }
  function fmtAirTime(epochSec) {
    try {
      return new Date(epochSec * 1000).toLocaleString("th-TH", {
        weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
      });
    } catch {
      return "";
    }
  }
  function matchAiringEntry(media) {
    if (!media) return null;
    const vis = visible();
    if (media.idMal) {
      const byMal = vis.find((e) => e.idMal === media.idMal);
      if (byMal) return byMal;
    }
    if (media.id) {
      const byAni = vis.find((e) => e.anilistId === media.id);
      if (byAni) return byAni;
    }
    const variants = [media.title?.english, media.title?.romaji, media.title?.native].filter(Boolean);
    let best = null, bestScore = 0;
    for (const e of vis) {
      const score = Math.max(titleMatchScore(e.title, variants), e.altTitle ? titleMatchScore(e.altTitle, variants) : 0);
      if (score > bestScore) { bestScore = score; best = e; }
    }
    return bestScore >= 0.6 ? best : null;
  }

  function renderAiring(rows, fetchedAt, note) {
    if (!HAS_DOM) return;
    const listHost = $("#airingList");
    const statusHost = $("#airingStatus");
    const btn = $("#airingBtn");
    const countHost = $("#airingCount");
    if (!listHost || !statusHost || !btn) return;
    btn.disabled = false;
    btn.textContent = "🔄 อัปเดตตารางฉาย";
    if (countHost) countHost.textContent = rows && rows.length ? `${fmtNum(rows.length)} เรื่อง` : "";
    if (fetchedAt) {
      const when = new Date(fetchedAt).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      statusHost.textContent = `อัปเดตล่าสุด ${when} · จาก AniList (จำไว้ 6 ชม. ไม่ต้องโหลดซ้ำ)`;
    } else if (note) {
      statusHost.textContent = note;
    }
    if (!rows || !rows.length) {
      listHost.innerHTML = `<div class="airmsg">สัปดาห์นี้ยังไม่มีตอนใหม่ของเรื่องในรายการ · กด 🔄 อัปเดตตารางฉายอีกครั้งเมื่อมีตอนใหม่</div>`;
      return;
    }
    listHost.innerHTML = rows
      .map((r) => {
        const entry = byId(r.id);
        const accent = entry && entry.color ? ` style="${accentStyle(entry.color)}"` : "";
        const thumb = entry ? posterHTML(entry) : `<div class="poster poster-fallback">📺</div>`;
        return `
          <button class="aircard" type="button" data-open="${esc(r.id)}"${accent} title="${esc(r.title)}">
            ${thumb}
            <span style="min-width:0">
              <span class="when">${esc(fmtAirTime(r.airingAt))}</span><br>
              <span class="atitle">${esc(r.title)}</span><br>
              <span class="aep">ตอนที่ ${r.episode}</span> <span class="ain">${esc(relativeThai(r.timeUntilAiring))}</span>
            </span>
          </button>`;
      })
      .join("");
    bindPosterErrors(listHost);
  }

  async function loadAiring(force = false) {
    const cached = readJSON(LS_AIRING, null);
    if (!force && cached) {
      renderAiring(cached.rows, cached.at);
      return;
    }
    const btn = $("#airingBtn");
    if (btn) { btn.disabled = true; btn.textContent = "⏳ กำลังดึงข้อมูล…"; }
    const st = $("#airingStatus");
    if (st) st.textContent = "กำลังดึงตารางฉายจาก AniList…";
    try {
      const now = Math.floor(Date.now() / 1000);
      const data = await anilistQuery(AIRING_QUERY, { start: now - 3600, end: now + 7 * 24 * 3600 });
      const schedules = data?.Page?.airingSchedules || [];
      const byEntry = new Map();
      for (const sch of schedules) {
        const entry = matchAiringEntry(sch.media);
        if (!entry || entry.kind === "manga") continue;
        if (!byEntry.has(entry.id)) {
          byEntry.set(entry.id, {
            id: entry.id, title: entry.title, episode: sch.episode,
            airingAt: sch.airingAt, timeUntilAiring: sch.timeUntilAiring,
          });
        }
      }
      const rows = [...byEntry.values()].sort((a, b) => a.airingAt - b.airingAt);
      const payload = { at: Date.now(), rows };
      writeJSON(LS_AIRING, payload);
      renderAiring(rows, payload.at);
      showToast(rows.length ? `📅 เจอตอนใหม่สัปดาห์นี้ ${rows.length} เรื่อง` : "📅 สัปดาห์นี้ยังไม่มีตอนใหม่ของเรื่องในรายการ");
    } catch {
      if (btn) { btn.disabled = false; btn.textContent = "🔄 อัปเดตตารางฉาย"; }
      if (st) st.textContent = "ดึงข้อมูลไม่สำเร็จ (ต้องต่อเน็ต) · ลองกด 🔄 อัปเดตตารางฉายอีกครั้ง";
      if (cached?.rows?.length) renderAiring(cached.rows, cached.at);
    }
  }

  /* ---------------- add-entry modal ---------------- */
  let fetchedByQuick = null;

  function populateAddCategories() {
    const sel = $("#addCatSel");
    if (!sel) return;
    const cats = categoryOrder();
    const prev = sel.value;
    sel.innerHTML = cats.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("") + `<option value="อื่น ๆ">อื่น ๆ</option>`;
    if (prev) sel.value = prev;
  }

  function currentAddRaw(tempId) {
    const field = (id) => {
      const el = $(`#${id}`);
      return el ? el.value.trim() : "";
    };
    const noteText = field("addNote");
    const parsed = noteText ? parseNoteFormat(noteText) : null;
    const useNote = parsed && (parsed.title || parsed.progress.length);
    const title = (useNote && parsed.title) || field("addTitle");
    const eps = field("addEps");
    const progress = useNote && parsed.progress.length ? parsed.progress : [`SS1: 0/${eps || "--"}`];
    const total = (useNote && parsed.total) || `0/${eps || "--"}`;
    const ratingField = field("addRating");
    const rating = useNote && parsed.rating != null ? parsed.rating : ratingField === "" ? "" : ratingField;
    const tagsField = field("addTags").split(",").map((t) => t.trim().replace(/^#/, "")).filter(Boolean);
    const tags = [...new Set([...(parsed?.tags || []), ...tagsField])];
    return {
      id: tempId || "preview-entry",
      title,
      kind: field("addKind") === "manga" ? "manga" : "anime",
      category: field("addCatCustom") || field("addCatSel") || "อื่น ๆ",
      year: (useNote && parsed.year) || (field("addYear") ? parseInt(field("addYear"), 10) : null),
      parts: (useNote && parsed.parts) || "1 ภาค",
      progress,
      total,
      rating,
      cover_image: field("addCover"),
      _tags: tags,
      _searchName: field("addSearchName"),
    };
  }

  function renderAddPreview() {
    if (!HAS_DOM) return;
    const host = $("#addPreview");
    if (!host) return;
    const raw = currentAddRaw("preview-entry");
    if (!raw.title) { host.innerHTML = ""; return; }
    let tmp;
    try { tmp = enrichEntry(raw); } catch { host.innerHTML = ""; return; }
    host.innerHTML = `<p class="hint" style="font-weight:700;color:var(--lav-light)">ตัวอย่างหน้าตาการ์ด:</p>${cardHTML(tmp)}`;
    bindPosterErrors(host);
  }

  function clearAddForm() {
    fetchedByQuick = null;
    for (const id of ["quickTitle", "addTitle", "addYear", "addCatCustom", "addSearchName", "addRating", "addEps", "addLink", "addCover", "addTags", "addNote", "addFetchStatus"]) {
      const el = $(`#${id}`);
      if (el) el.value = "";
    }
    const kind = $("#addKind");
    if (kind) kind.value = "anime";
    const host = $("#addPreview");
    if (host) host.innerHTML = "";
  }

  function openAdd() {
    closePopovers();
    clearAddForm();
    populateAddCategories();
    const m = $("#addModal");
    if (m) m.hidden = false;
    setTimeout(() => $("#quickTitle")?.focus(), 60);
  }
  function closeAdd() {
    const m = HAS_DOM ? $("#addModal") : null;
    if (m) m.hidden = true;
  }

  function applyFetchedMedia(media) {
    if (!media) return;
    const art = mediaToArt(media, "");
    fetchedByQuick = { media, art };
    const setVal = (id, v) => { const el = $(`#${id}`); if (el && v != null && v !== "") el.value = v; };
    setVal("addTitle", media.title?.english || media.title?.romaji || "");
    setVal("addYear", media.seasonYear || "");
    setVal("addCover", (media.coverImage?.extraLarge || media.coverImage?.large || ""));
    setVal("addEps", media.episodes || "");
    setVal("addSearchName", media.title?.romaji || media.title?.english || "");
    const scoreTxt = media.averageScore != null ? ` · AniList ★${(media.averageScore / 10).toFixed(1)}` : "";
    const st = $("#addFetchStatus");
    if (st) st.textContent = `เจอเรื่องนี้: ${media.title?.native || media.title?.romaji || ""} · ปี ${media.seasonYear || "?"} · ${media.episodes || "?"} ตอน${scoreTxt} — ตรวจ/แก้ชื่อด้านล่างแล้วบันทึกได้เลย (คะแนนผู้ใช้ใส่เองที่ช่องคะแนน)`;
    renderAddPreview();
  }

  async function quickLookupFrom(title, kind) {
    const st = $("#addFetchStatus");
    if (!title) { if (st) st.textContent = "ใส่ชื่อเรื่องก่อนค้นนะ"; return null; }
    if (st) st.textContent = "กำลังค้น AniList…";
    try {
      const media = await fetchMediaBySearch(title, kind);
      if (!media) { if (st) st.textContent = "ไม่เจอเรื่องนี้บน AniList — ลองชื่ออังกฤษ/โรมาจิอื่น หรือกรอกเอง"; return null; }
      applyFetchedMedia(media);
      return media;
    } catch {
      if (st) st.textContent = "ค้นไม่สำเร็จ (ต้องต่อเน็ต) — กรอกข้อมูลเองได้เลยด้านล่าง";
      return null;
    }
  }

  function flashCard(id) {
    if (!HAS_DOM) return;
    const card = $(`.card[data-open="${String(id).replace(/"/g, "")}"]`);
    if (!card) return;
    card.scrollIntoView({ behavior: "smooth", block: "center" });
    card.classList.add("dupflash");
    setTimeout(() => card.classList.remove("dupflash"), 2200);
  }

  async function saveAddEntry() {
    const raw = currentAddRaw(null);
    if (!raw.title) {
      showToast("ใส่ชื่อเรื่องก่อนบันทึกนะ ✏️");
      $("#addTitle")?.focus();
      return;
    }
    const dup = visible().find((e) => normalizeTitle(e.title) === normalizeTitle(raw.title));
    if (dup) {
      closeAdd();
      renderHome();
      setTimeout(() => flashCard(dup.id), 80);
      showToast(`เรื่อง “${dup.title}” มีอยู่ในคลังแล้ว ไม่เพิ่มซ้ำนะ`);
      return;
    }
    if (!fetchedByQuick && raw._searchName && !raw.cover_image) {
      await quickLookupFrom(raw._searchName, raw.kind);
    }
    const id = `${slugify(raw.title)}-${Date.now().toString(36)}`;
    raw.id = id;
    const tags = raw._tags || [];
    delete raw._tags;
    delete raw._searchName;
    raw._custom = true;
    state.custom.push(raw);
    if (tags.length) state.tags[id] = tags;
    state.dates[id] = { added: todayISO() };
    if (fetchedByQuick && normalizeTitle(fetchedByQuick.media.title?.english || fetchedByQuick.media.title?.romaji || "") === normalizeTitle(raw.title)) {
      artCache[id] = { ...fetchedByQuick.art };
      writeJSON(LS_ART, artCache);
    }
    saveState();
    rebuildEntries();
    closeAdd();
    renderHome();
    showToast(`เพิ่ม “${raw.title}” เข้าคลังแล้ว ✅`);
    setTimeout(() => flashCard(id), 120);
  }

  /* ---------------- export / import / reset ---------------- */
  function downloadJSON(obj, filename) {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  function exportBackup() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
    downloadJSON(
      { app: "AniVault", version: 3, exportedAt: now.toISOString(), state, artCache },
      `anivault-backup-${stamp}.json`
    );
    showToast("ส่งออกไฟล์สำรองแล้ว ⤴️ เก็บไฟล์นี้ไว้ดี ๆ นะ");
  }

  async function handleImportFile(file) {
    if (!file) return;
    let payload;
    try {
      payload = JSON.parse(await file.text());
    } catch {
      showToast("ไฟล์นี้เปิดไม่ออก — ต้องเป็น JSON ที่ส่งออกจาก AniVault นะ");
      return;
    }
    if (!payload || payload.app !== "AniVault" || !payload.state) {
      showToast("ไฟล์นี้ไม่ใช่ไฟล์สำรองของ AniVault จ้า");
      return;
    }
    const ok = await showConfirm({
      emoji: "📥",
      line: "นำเข้าข้อมูลสำรองนี้แทนข้อมูลปัจจุบันทั้งหมดใช่ไหม? (เลิกทำได้หลังนำเข้า)",
    });
    if (!ok) return;
    const snapState = JSON.parse(JSON.stringify(state));
    const snapArt = JSON.parse(JSON.stringify(artCache));
    const imported = normalizeState(payload.state);
    for (const k of Object.keys(imported)) state[k] = imported[k];
    Object.assign(settings, state.settings);
    state.settings = settings;
    if (payload.artCache && typeof payload.artCache === "object") artCache = payload.artCache;
    saveState();
    writeJSON(LS_ART, artCache);
    try { sessionStorage.removeItem("anivault.v3.safe.open"); } catch { /* ignore */ }
    activeTag = null;
    rebuildEntries();
    renderHome();
    if (document.body.classList.contains("inprofile")) renderProfile();
    if (document.body.classList.contains("insafe")) renderSafeGate();
    showToast("นำเข้าข้อมูลสำรองแล้ว ✅", {
      label: "เลิกทำ",
      fn: () => {
        for (const k of Object.keys(snapState)) state[k] = snapState[k];
        Object.assign(settings, state.settings);
        state.settings = settings;
        artCache = snapArt;
        saveState();
        writeJSON(LS_ART, artCache);
        rebuildEntries();
        renderHome();
        showToast("ย้อนกลับข้อมูลเดิมแล้ว ✅");
      },
    });
  }

  async function doReset(kind) {
    const lines = {
      edits: "รีเซ็ตการแก้ไขทั้งหมดกลับไปใช้ค่าเริ่มต้นใช่ไหม? (เรื่องที่เพิ่มเองยังอยู่นะ)",
      custom: "ล้างเรื่องที่เพิ่มเองทั้งหมดใช่ไหม? อันนี้กู้คืนไม่ได้แล้ว",
      all: "รีเซ็ตทุกอย่างใช่ไหม? การแก้ไข เรื่องที่เพิ่มเอง และการตั้งค่าจะหายหมด",
    };
    const ok = await showConfirm({ emoji: kind === "all" ? "💥" : "♻️", line: lines[kind] || lines.edits });
    if (!ok) return;
    if (kind === "edits") {
      for (const k of SLICE_KEYS) for (const id of Object.keys(state[k])) delete state[k][id];
    } else if (kind === "custom") {
      const ids = state.custom.map((c) => String(c.id));
      state.custom.length = 0;
      for (const id of ids) clearEntrySlices(id);
      activeTag = null;
    } else if (kind === "all") {
      for (const k of SLICE_KEYS) for (const id of Object.keys(state[k])) delete state[k][id];
      state.hidden.length = 0;
      state.custom.length = 0;
      settings.minutesPerEp = 24;
      settings.collapsedCats.length = 0;
      settings.ageOK = false;
      state.safe.pinHash = null;
      state.safe.folders.length = 0;
      state.safe.files.length = 0;
      artCache = {};
      writeJSON(LS_ART, artCache);
      removeKey(LS_AIRING);
      try { sessionStorage.removeItem("anivault.v3.safe.open"); } catch { /* ignore */ }
      activeTag = null;
      activeCategory = "all";
      activeStatus = "all";
      queryText = "";
      const si = $("#searchInput");
      if (si) si.value = "";
    }
    saveState();
    rebuildEntries();
    closeDetailSilent();
    if (document.body.classList.contains("inprofile")) renderProfile();
    if (document.body.classList.contains("insafe")) { document.body.classList.remove("insafe"); }
    renderHome();
    showToast("รีเซ็ตข้อมูลเรียบร้อย ♻️");
  }

  /* ---------------- personal safe vault ---------------- */
  const SAFE_SESSION_KEY = "anivault.v3.safe.open";
  let safeFolder = []; // path segments
  let safeEditingId = null;

  async function hashPin(pin) {
    const text = `anivault:${pin}`;
    try {
      if (globalThis.crypto?.subtle) {
        const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
        return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
      }
    } catch { /* fall through */ }
    let h = 5381;
    for (const ch of text) h = ((h << 5) + h + ch.charCodeAt(0)) >>> 0;
    return `fnv${h.toString(16)}`;
  }
  function safeUnlocked() {
    try {
      return sessionStorage.getItem(SAFE_SESSION_KEY) === "1" && !!state.safe.pinHash;
    } catch {
      return false;
    }
  }
  function setSafeSession(on) {
    try {
      if (on) sessionStorage.setItem(SAFE_SESSION_KEY, "1");
      else sessionStorage.removeItem(SAFE_SESSION_KEY);
    } catch { /* ignore */ }
  }

  function renderSafeGate() {
    if (!HAS_DOM) return;
    const hasPin = !!state.safe.pinHash;
    const unlocked = hasPin && safeUnlocked();
    const setEl = $("#safeGateSet");
    const unlockEl = $("#safeGateUnlock");
    const mainEl = $("#safeMain");
    if (setEl) setEl.hidden = hasPin;
    if (unlockEl) unlockEl.hidden = !hasPin || unlocked;
    if (mainEl) mainEl.hidden = !unlocked;
    if (unlocked) renderSafeMain();
  }

  function openSafe() {
    closePopovers();
    closeDetailSilent();
    document.body.classList.remove("inprofile");
    document.body.classList.add("insafe");
    renderSafeGate();
    window.scrollTo({ top: 0 });
    setTimeout(() => {
      const target = !state.safe.pinHash ? $("#setPin1") : safeUnlocked() ? null : $("#unlockPin");
      target?.focus();
    }, 60);
  }
  function closeSafe() {
    setSafeSession(false);
    safeEditingId = null;
    goHome();
  }

  function safePrefix() {
    return safeFolder.join("/");
  }
  function fileIcon(kind) {
    return kind === "image" ? "🖼️" : kind === "video" ? "🎬" : "🔗";
  }
  function detectKind(url) {
    if (/^data:image\//i.test(url) || /\.(png|jpe?g|gif|webp|avif|svg)(\?|#|$)/i.test(url)) return "image";
    if (/^data:video\//i.test(url) || /\.(mp4|webm|mov|m4v)(\?|#|$)/i.test(url)) return "video";
    return "link";
  }

  function renderSafeMain() {
    if (!HAS_DOM) return;
    const crumbs = $("#safeCrumbs");
    const list = $("#safeList");
    if (!crumbs || !list) return;
    let crumbsHtml = `<button type="button" data-crumb="-1" class="${safeFolder.length === 0 ? "cur" : ""}">🏠 ตู้เซฟ</button>`;
    safeFolder.forEach((seg, i) => {
      crumbsHtml += `<span class="sep">›</span><button type="button" data-crumb="${i}" class="${i === safeFolder.length - 1 ? "cur" : ""}">${esc(seg)}</button>`;
    });
    crumbs.innerHTML = crumbsHtml;

    const prefix = safePrefix();
    const childFolders = new Set();
    const considerPath = (p) => {
      if (!p) return;
      const rest = prefix ? (p.startsWith(prefix + "/") ? p.slice(prefix.length + 1) : null) : p;
      if (rest) childFolders.add(rest.split("/")[0]);
    };
    for (const f of state.safe.folders) considerPath(f);
    for (const f of state.safe.files) considerPath(f.folder || "");
    const filesHere = state.safe.files.filter((f) => (f.folder || "") === prefix);

    const items = [];
    for (const name of [...childFolders].sort()) {
      items.push(`
        <div class="fitem">
          <span class="fi">📁</span>
          <button class="fn" type="button" data-folder="${esc(name)}">${esc(name)}</button>
          <span class="fmeta">โฟลเดอร์</span>
        </div>`);
    }
    for (const f of filesHere) {
      const meta = `${f.kind === "image" ? "รูป" : f.kind === "video" ? "วิดีโอ" : "ลิงก์"} · ${f.created ? fmtThaiDate(String(f.created).slice(0, 10)) : ""}${f.note ? " · มีโน้ต" : ""}`;
      items.push(`
        <div class="fitem">
          <span class="fi">${fileIcon(f.kind)}</span>
          <button class="fn" type="button" data-view="${esc(f.id)}" title="${esc(f.note || f.name)}">${esc(f.name)}</button>
          <span class="fmeta">${esc(meta)}</span>
          <button class="fdel" type="button" data-edit="${esc(f.id)}" title="แก้ไขชื่อ/โน้ต">✏️</button>
          <button class="fdel" type="button" data-del="${esc(f.id)}" title="ลบไฟล์">🗑️</button>
        </div>`);
    }
    list.innerHTML = items.length ? items.join("") : `<p class="fempty">โฟลเดอร์นี้ยังว่าง — เพิ่มโฟลเดอร์ อัปโหลดไฟล์ หรือวางลิงก์ได้เลย ⬆️</p>`;
  }

  function openSafeViewer(file) {
    const modal = $("#safeViewer");
    if (!modal || !file) return;
    $("#viewerTitle").textContent = `${fileIcon(file.kind)} ${file.name}`;
    $("#viewerNote").textContent = file.note || "";
    const content = $("#viewerContent");
    if (file.kind === "image") {
      content.innerHTML = `<img src="${esc(file.url)}" alt="${esc(file.name)}">`;
    } else if (file.kind === "video") {
      content.innerHTML = `<video src="${esc(file.url)}" controls playsinline></video>`;
    } else {
      content.innerHTML = `
        <iframe src="${esc(file.url)}" sandbox="allow-scripts allow-same-origin allow-popups allow-forms" referrerpolicy="no-referrer" title="${esc(file.name)}"></iframe>
        <a class="biglink" href="${esc(file.url)}" target="_blank" rel="noopener noreferrer">🔗 เปิดลิงก์เต็ม: ${esc(file.name)}<span class="bl-url">${esc(file.url)}</span></a>
        <p class="hint">ถ้าเว็บปลายทางไม่ยอมฝังในหน้านี้ (นโยบายของเว็บเขา) ให้กดลิงก์ด้านบนเพื่อเปิดโดยตรง</p>`;
    }
    modal.hidden = false;
  }
  function closeSafeViewer() {
    const m = HAS_DOM ? $("#safeViewer") : null;
    if (m) m.hidden = true;
    const c = HAS_DOM ? $("#viewerContent") : null;
    if (c) c.innerHTML = "";
  }

  /* ---------------- events ---------------- */
  function bindEvents() {
    if (!HAS_DOM) return;
    const on = (el, evt, fn) => el && el.addEventListener(evt, fn);

    on($("#searchInput"), "input", (ev) => {
      queryText = normalizeTitle(ev.target.value);
      renderGroups();
    });
    on($("#brandBtn"), "click", openProfile);

    // toolbox
    on($("#safeBtn"), "click", openSafe);
    on($("#addBtn"), "click", openAdd);
    on($("#exportBtn"), "click", exportBackup);
    on($("#importBtn"), "click", () => $("#importFile")?.click());
    on($("#importFile"), "change", (ev) => {
      const f = ev.target.files && ev.target.files[0];
      handleImportFile(f);
      ev.target.value = "";
    });
    on($("#resetBtn"), "click", (ev) => {
      const menu = $("#resetMenu");
      if (openPopoverEl === menu) closePopovers();
      else showPopover(menu, ev.currentTarget);
    });
    on($("#resetMenu"), "click", (ev) => {
      const btn = ev.target.closest("[data-reset]");
      if (!btn) return;
      closePopovers();
      doReset(btn.dataset.reset);
    });

    // filters
    on($("#catBtn"), "click", (ev) => {
      const menu = $("#catMenu");
      if (openPopoverEl === menu) closePopovers();
      else openCategoryMenu(ev.currentTarget);
    });
    on($("#sortBtn"), "click", (ev) => {
      const menu = $("#sortMenu");
      if (openPopoverEl === menu) closePopovers();
      else openSortMenu(ev.currentTarget);
    });
    on($("#catMenu"), "click", (ev) => {
      const btn = ev.target.closest("[data-cat-value]");
      if (!btn) return;
      activeCategory = btn.dataset.catValue;
      closePopovers();
      renderFilterButtons();
      renderGroups();
    });
    on($("#sortMenu"), "click", (ev) => {
      const btn = ev.target.closest("[data-sort-value]");
      if (!btn) return;
      sortMode = btn.dataset.sortValue;
      closePopovers();
      renderFilterButtons();
      renderGroups();
    });
    on($("#statusMenu"), "click", (ev) => {
      const btn = ev.target.closest("[data-manual-status]");
      if (!btn) return;
      const entry = byId(btn.dataset.entry);
      if (!entry) return;
      const v = btn.dataset.manualStatus;
      if (v) state.statusManual[entry.id] = v;
      else delete state.statusManual[entry.id];
      entry.manualStatus = v || null;
      saveState();
      computeDerived(entry);
      closePopovers();
      renderStats(true);
      renderContinue();
      renderDeep();
      renderFilterButtons();
      renderGroups();
      if (openEntryId === entry.id && !$("#detailModal").hidden) renderDetail();
      showToast(v ? "ตั้งสถานะเองแล้ว ✎" : "กลับเป็นสถานะอัตโนมัติแล้ว");
    });
    on($("#statusChips"), "click", (ev) => {
      const btn = ev.target.closest("[data-status]");
      if (!btn) return;
      activeStatus = btn.dataset.status;
      renderFilterButtons();
      renderGroups();
    });
    on($("#tagbar"), "click", (ev) => {
      const btn = ev.target.closest("[data-tagchip]");
      if (!btn) return;
      activeTag = activeTag === btn.dataset.tagchip ? null : btn.dataset.tagchip;
      renderFilterButtons();
      renderGroups();
    });

    // continue rail
    on($("#continueRail"), "click", (ev) => {
      const plus = ev.target.closest("[data-plus1]");
      if (plus) {
        const entry = byId(plus.dataset.plus1);
        if (entry) incrementCurrent(entry);
        return;
      }
      const fin = ev.target.closest("[data-fin-current]");
      if (fin) {
        const entry = byId(fin.dataset.finCurrent);
        if (entry) {
          const cur = currentSeason(entry);
          if (cur) finishSeason(entry, cur.key);
        }
        return;
      }
      const card = ev.target.closest("[data-open]");
      if (card) openDetailById(card.dataset.open);
    });

    // cards (grouped list)
    const grouped = $("#groupedList");
    on(grouped, "click", (ev) => {
      const zoom = ev.target.closest("[data-zoom]");
      if (zoom) {
        const entry = byId(zoom.dataset.zoom);
        if (entry?.cover) openLightbox(entry.cover, entry.title);
        return;
      }
      const step = ev.target.closest("[data-step]");
      if (step && !step.disabled) {
        const entry = byId(step.dataset.entry);
        const s = entry && seasonByKey(entry, step.dataset.seasonKey);
        if (entry && s) setWatched(entry, s.key, s.watched + Number(step.dataset.step));
        return;
      }
      const fin = ev.target.closest("[data-fin]");
      if (fin) {
        const entry = byId(fin.dataset.entry);
        if (entry) finishSeason(entry, fin.dataset.fin);
        return;
      }
      const stBtn = ev.target.closest("[data-status-btn]");
      if (stBtn) {
        const entry = byId(stBtn.dataset.statusBtn);
        if (entry) openStatusMenu(entry, stBtn);
        return;
      }
      const pasteBtn = ev.target.closest("[data-paste-btn]");
      if (pasteBtn) {
        const box = $(`[data-pastebox="${String(pasteBtn.dataset.pasteBtn).replace(/"/g, "")}"]`, grouped);
        if (box) {
          box.hidden = !box.hidden;
          box.querySelector("textarea")?.focus();
        }
        return;
      }
      const pasteClose = ev.target.closest("[data-paste-close]");
      if (pasteClose) {
        const box = $(`[data-pastebox="${String(pasteClose.dataset.pasteClose).replace(/"/g, "")}"]`, grouped);
        if (box) box.hidden = true;
        return;
      }
      const linksSave = ev.target.closest("[data-links-save]");
      if (linksSave) {
        const id = linksSave.dataset.linksSave;
        const entry = byId(id);
        const ta = $(`[data-links-text="${String(id).replace(/"/g, "")}"]`, grouped);
        if (entry && ta) {
          const links = parseLinksText(ta.value);
          if (links.length) state.links[id] = links;
          else delete state.links[id];
          saveState();
          rebuildEntries();
          renderGroups();
          showToast("บันทึกลิงก์ของเรื่องนี้แล้ว 🔗");
          setTimeout(() => {
            const box2 = $(`[data-pastebox="${String(id).replace(/"/g, "")}"]`, grouped);
            if (box2) box2.hidden = false;
          }, 30);
        }
        return;
      }
      const tagBtn = ev.target.closest("[data-tag]");
      if (tagBtn) {
        activeTag = activeTag === tagBtn.dataset.tag ? null : tagBtn.dataset.tag;
        renderFilterButtons();
        renderGroups();
        return;
      }
      const copyBtn = ev.target.closest("[data-copy]");
      if (copyBtn) {
        try { navigator.clipboard?.writeText(copyBtn.dataset.copy); } catch { /* ignore */ }
        showToast(`คัดลอกชื่ออื่น: ${copyBtn.dataset.copy}`);
        return;
      }
      const fold = ev.target.closest("[data-fold]");
      if (fold) {
        const cat = fold.dataset.fold;
        const arr = settings.collapsedCats;
        const i = arr.indexOf(cat);
        if (i >= 0) arr.splice(i, 1);
        else arr.push(cat);
        saveState();
        renderGroups();
        return;
      }
      const detailBtn = ev.target.closest("[data-detail-btn]");
      if (!detailBtn && ev.target.closest("button, textarea, input, select, a")) return;
      const card = detailBtn || ev.target.closest("[data-open]");
      if (card) openDetailById(card.dataset.open || card.dataset.detailBtn);
    });
    on(grouped, "keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const card = ev.target.closest("[data-open]");
      if (card && ev.target === card) {
        ev.preventDefault();
        openDetailById(card.dataset.open);
      }
    });

    on($("#airingList"), "click", (ev) => {
      const card = ev.target.closest("[data-open]");
      if (card) openDetailById(card.dataset.open);
    });
    on($("#airingBtn"), "click", () => loadAiring(true));

    // profile
    on($("#profileView"), "click", (ev) => {
      if (ev.target.closest("[data-home]")) return goHome();
      const tab = ev.target.closest("[data-ptab]");
      if (tab) {
        activeProfileTab = tab.dataset.ptab;
        renderProfile();
        return;
      }
      if (ev.target.closest("[data-save-minutes]")) {
        const input = $("#minutesInput");
        const v = clamp(Math.round(Number(input?.value) || 24), 1, 240);
        settings.minutesPerEp = v;
        saveState();
        entries.forEach(computeDerived);
        renderStats(true);
        renderContinue();
        renderDeep();
        renderFilterButtons();
        renderGroups();
        renderProfile();
        showToast(`ตั้งเวลาต่อตอนเป็น ${v} นาทีแล้ว ⏱️`);
        return;
      }
      const row = ev.target.closest("[data-open]");
      if (row) openDetailById(row.dataset.open);
    });

    // detail modal
    const detailContent = $("#detailContent");
    on($("#detailClose"), "click", closeDetail);
    on($("#detailModal"), "click", (ev) => {
      if (ev.target.id === "detailModal") closeDetail();
    });
    on(detailContent, "click", async (ev) => {
      const entry = byId(openEntryId);
      const zoom = ev.target.closest("[data-zoom]");
      if (zoom && entry?.cover) {
        openLightbox(entry.cover, entry.title);
        return;
      }
      if (!entry) return;
      const editField = ev.target.closest("[data-edit-field]");
      if (editField) return openFieldEditor(editField.dataset.editField);
      if (ev.target.closest("[data-edit-cancel]")) {
        const box = $("#detailEditBox");
        if (box) box.hidden = true;
        return;
      }
      if (ev.target.closest("[data-edit-save]")) {
        const field = ev.target.closest("[data-edit-save]").dataset.editSave;
        if (field === "category") {
          const custom = $("#editCatCustom")?.value.trim();
          const sel = $("#editCatSel")?.value;
          const cat = custom || sel;
          if (cat) {
            state.categories[entry.id] = cat;
            saveState();
            rebuildEntries();
          }
        } else if (field === "status") {
          const v = $("#editStatusSel")?.value || "";
          if (v) state.statusManual[entry.id] = v;
          else delete state.statusManual[entry.id];
          saveState();
          rebuildEntries();
        } else if (field === "rating") {
          state.ratings[entry.id] = parseRating($("#editRatingInput")?.value);
          saveState();
          rebuildEntries();
        }
        renderHome();
        renderDetail();
        return;
      }
      const dstep = ev.target.closest("[data-dstep]");
      if (dstep) {
        const s = seasonByKey(entry, dstep.dataset.seasonKey);
        if (s) setWatched(entry, s.key, s.watched + Number(dstep.dataset.dstep));
        return;
      }
      if (ev.target.closest("[data-dfin]")) {
        finishSeason(entry, ev.target.closest("[data-dfin]").dataset.dfin);
        return;
      }
      const delSeason = ev.target.closest("[data-delseason]");
      if (delSeason) {
        const s = seasonByKey(entry, delSeason.dataset.delseason);
        if (!s) return;
        const snap = sliceSnapshot(entry.id);
        if (s.added) {
          const arr = state.addedSeasons[entry.id] || [];
          arr.splice(Number(s.key.slice(1)), 1);
        } else {
          const idx = Number(s.key.slice(1));
          const h = state.hiddenSeasons[entry.id] || [];
          if (!h.includes(idx)) h.push(idx);
          state.hiddenSeasons[entry.id] = h;
        }
        saveState();
        rebuildEntries();
        renderHome();
        renderDetail();
        showToast(`ลบซีซัน “${s.label}” แล้ว`, {
          label: "เลิกทำ",
          fn: () => {
            sliceRestore(entry.id, snap);
            renderHome();
            if (openEntryId === entry.id) renderDetail();
          },
        });
        return;
      }
      if (ev.target.closest("[data-addseason]")) {
        const name = ($("#newSeasonName")?.value || "").trim() || `ภาค ${entry.seasons.filter((s) => s.kind === "season").length + 1}`;
        const totRaw = ($("#newSeasonTotal")?.value || "").trim();
        const total = totRaw === "" ? null : Math.max(0, parseInt(totRaw, 10) || 0);
        if (!state.addedSeasons[entry.id]) state.addedSeasons[entry.id] = [];
        state.addedSeasons[entry.id].push({ label: name, watched: 0, total });
        saveState();
        rebuildEntries();
        renderHome();
        renderDetail();
        showToast(`เพิ่มภาค “${name}” แล้ว 🎞️`);
        return;
      }
      if (ev.target.closest("[data-addtag]")) {
        addTagFromDetail(entry);
        return;
      }
      const tagDel = ev.target.closest("[data-tagdel]");
      if (tagDel) {
        const t = tagDel.dataset.tagdel;
        state.tags[entry.id] = (state.tags[entry.id] || []).filter((x) => x !== t);
        saveState();
        rebuildEntries();
        renderHome();
        renderDetail();
        return;
      }
      if (ev.target.closest("[data-rate-clear]")) {
        state.ratings[entry.id] = null;
        saveState();
        rebuildEntries();
        renderHome();
        renderDetail();
        return;
      }
      if (ev.target.closest("[data-addlink]")) {
        const label = ($("#modalLinkLabel")?.value || "").trim();
        const url = ($("#modalLinkUrl")?.value || "").trim();
        if (!/^https?:\/\//.test(url)) {
          showToast("วาง URL ลิงก์ (https://…) ให้ถูกต้องก่อนนะ");
          return;
        }
        if (!state.links[entry.id]) state.links[entry.id] = [];
        state.links[entry.id].push({ label: label || url, url });
        saveState();
        rebuildEntries();
        renderHome();
        renderDetail();
        showToast("เพิ่มลิงก์แล้ว 🔗");
        return;
      }
      const delLink = ev.target.closest("[data-dellink]");
      if (delLink) {
        const idx = Number(delLink.dataset.dellink);
        const arr = state.links[entry.id] || [];
        arr.splice(idx, 1);
        if (arr.length) state.links[entry.id] = arr;
        else delete state.links[entry.id];
        saveState();
        rebuildEntries();
        renderHome();
        renderDetail();
        return;
      }
      if (ev.target.closest("[data-savemotif]")) {
        const v = ($("#motifInput")?.value || "").trim();
        if (v) state.motifs[entry.id] = v;
        else delete state.motifs[entry.id];
        saveState();
        rebuildEntries();
        renderHome();
        renderDetail();
        showToast("บันทึกไอคอนลายน้ำแล้ว 🎨");
        return;
      }
      if (ev.target.closest("[data-reset-entry]")) {
        const ok = await showConfirm({ emoji: "↩️", line: `รีเซ็ตความคืบหน้าและการแก้ไขของ “${entry.title}” ใช่ไหม?` });
        if (!ok) return;
        const snap = sliceSnapshot(entry.id);
        clearEntrySlices(entry.id);
        saveState();
        rebuildEntries();
        renderHome();
        renderDetail();
        showToast("รีเซ็ตเรื่องนี้แล้ว ↩️", {
          label: "เลิกทำ",
          fn: () => {
            sliceRestore(entry.id, snap);
            renderHome();
            if (openEntryId === entry.id) renderDetail();
          },
        });
        return;
      }
      if (ev.target.closest("[data-delete-entry]")) {
        deleteCurrentEntry(entry);
      }
    });

    function addTagFromDetail(entry) {
      const input = $("#newTagInput");
      const raw = (input?.value || "").trim().replace(/^#+/, "");
      if (!raw) return;
      const cur = state.tags[entry.id] || [];
      if (!cur.some((t) => t.toLowerCase() === raw.toLowerCase())) cur.push(raw);
      state.tags[entry.id] = cur;
      saveState();
      rebuildEntries();
      renderHome();
      renderDetail();
    }

    on(detailContent, "keydown", (ev) => {
      if (ev.key === "Enter" && ev.target.id === "newTagInput") {
        const entry = byId(openEntryId);
        if (entry) addTagFromDetail(entry);
      }
    });
    on(detailContent, "change", (ev) => {
      const entry = byId(openEntryId);
      if (!entry) return;
      const epInput = ev.target.closest("[data-ep-input]");
      if (epInput) {
        setWatched(entry, epInput.dataset.epInput, Number(epInput.value));
        return;
      }
      const totInput = ev.target.closest("[data-total-input]");
      if (totInput) {
        setSeasonTotal(entry, totInput.dataset.totalInput, totInput.value);
        return;
      }
      const dateInput = ev.target.closest("[data-date-field]");
      if (dateInput) {
        const field = dateInput.dataset.dateField;
        if (!state.dates[entry.id]) state.dates[entry.id] = {};
        if (dateInput.value) state.dates[entry.id][field] = dateInput.value;
        else delete state.dates[entry.id][field];
        saveState();
        rebuildEntries();
        renderHome();
        renderDetail();
      }
    });
    on(detailContent, "input", (ev) => {
      const range = ev.target.closest("[data-rate-input]");
      if (!range) return;
      const entry = byId(openEntryId);
      if (!entry) return;
      entry.rating = parseRating(range.value);
      state.ratings[entry.id] = entry.rating;
      saveState();
      const label = $("[data-rate-val]", detailContent);
      if (label) label.textContent = entry.rating != null ? entry.rating.toFixed(1) : "—";
      renderStats();
      renderGroups();
    });

    // add modal
    on($("#addSaveBtn"), "click", saveAddEntry);
    on($("#addCancelBtn"), "click", closeAdd);
    on($("#addModal"), "click", (ev) => {
      if (ev.target.id === "addModal") closeAdd();
    });
    on($("#addExampleBtn"), "click", () => {
      const ta = $("#addNote");
      if (ta) {
        ta.value = "Frieren: Beyond Journey's End [2023]\n1 ภาค\nSS1: 0/28\nรวมทั้งเรื่อง: 0/28\nคะแนน: 8.5\n#พากย์ไทย";
        renderAddPreview();
      }
    });
    on($("#quickSearchBtn"), "click", async () => {
      const q = ($("#quickTitle")?.value || "").trim() || ($("#addTitle")?.value || "").trim();
      const kind = $("#addKind")?.value || "anime";
      await quickLookupFrom(q, kind);
    });
    on($("#addLinkReadBtn"), "click", async () => {
      const url = ($("#addLink")?.value || "").trim();
      const st = $("#addFetchStatus");
      if (!url) { if (st) st.textContent = "วางลิงก์ AniList / MyAnimeList ก่อนกดอ่านนะ"; return; }
      if (st) st.textContent = "กำลังอ่านลิงก์…";
      try {
        const media = await fetchMediaByLink(url);
        if (!media) {
          if (st) st.textContent = "ลิงก์นี้อ่านข้อมูลเรื่องไม่ได้ — รองรับลิงก์หน้ารายละเอียด anilist.co และ myanimelist.net เท่านั้น";
          return;
        }
        applyFetchedMedia(media);
      } catch {
        if (st) st.textContent = "อ่านลิงก์ไม่สำเร็จ (ต้องต่อเน็ต)";
      }
    });
    on($("#addModal"), "input", (ev) => {
      if (ev.target.matches("input, select, textarea")) renderAddPreview();
    });
    on($("#addModal"), "change", (ev) => {
      if (ev.target.matches("input, select, textarea")) renderAddPreview();
    });

    // safe vault
    on($("#safeBackBtn"), "click", closeSafe);
    on($("#setPinBtn"), "click", async () => {
      const p1 = $("#setPin1")?.value || "";
      const p2 = $("#setPin2")?.value || "";
      const warn = $("#setPinWarn");
      if (p1.length < 4) { if (warn) warn.textContent = "PIN ต้องอย่างน้อย 4 หลักนะ"; return; }
      if (p1 !== p2) { if (warn) warn.textContent = "PIN สองช่องไม่ตรงกัน"; return; }
      state.safe.pinHash = await hashPin(p1);
      saveState();
      setSafeSession(true);
      if (warn) warn.textContent = "";
      renderSafeGate();
      showToast("ตั้งรหัสตู้เซฟแล้ว 🔐");
    });
    on($("#unlockBtn"), "click", async () => {
      const p = $("#unlockPin")?.value || "";
      const warn = $("#unlockWarn");
      const hash = await hashPin(p);
      if (hash === state.safe.pinHash) {
        setSafeSession(true);
        if (warn) warn.textContent = "";
        const pinEl = $("#unlockPin");
        if (pinEl) pinEl.value = "";
        renderSafeGate();
        showToast("ปลดล็อกตู้เซฟแล้ว 🔓");
      } else {
        if (warn) warn.textContent = "PIN ไม่ถูกต้อง ลองอีกครั้งนะ";
      }
    });
    on($("#forgotSafeBtn"), "click", async () => {
      const ok = await showConfirm({
        emoji: "😱",
        line: "ลืม PIN จริง ๆ ใช่ไหม? การรีเซ็ตจะลบไฟล์ในตู้เซฟทั้งหมดและตั้งรหัสใหม่",
      });
      if (!ok) return;
      state.safe.pinHash = null;
      state.safe.folders.length = 0;
      state.safe.files.length = 0;
      safeFolder = [];
      saveState();
      setSafeSession(false);
      renderSafeGate();
      showToast("รีเซ็ตตู้เซฟแล้ว — ตั้ง PIN ใหม่ได้เลย 🔒");
    });
    const lockNow = () => {
      setSafeSession(false);
      renderSafeGate();
      showToast("ล็อกตู้เซฟแล้ว 🔒");
    };
    on($("#lockBtn"), "click", lockNow);
    on($("#safeLockBtn2"), "click", lockNow);
    on($("#addFolderBtn"), "click", () => {
      const row = $("#safeFolderRow");
      if (row) row.hidden = !row.hidden;
      $("#newFolderInput")?.focus();
    });
    on($("#confirmFolderBtn"), "click", () => {
      const name = ($("#newFolderInput")?.value || "").trim().replace(/\//g, " ").replace(/\s+/g, " ");
      if (!name) return;
      const path = [...safeFolder, name].join("/");
      if (!state.safe.folders.includes(path)) state.safe.folders.push(path);
      saveState();
      const inp = $("#newFolderInput");
      if (inp) inp.value = "";
      const row = $("#safeFolderRow");
      if (row) row.hidden = true;
      renderSafeMain();
      showToast(`สร้างโฟลเดอร์ “${name}” แล้ว 📁`);
    });
    on($("#cancelFolderBtn"), "click", () => {
      const row = $("#safeFolderRow");
      if (row) row.hidden = true;
    });
    on($("#uploadBtn"), "click", () => $("#uploadFile")?.click());
    on($("#uploadFile"), "change", async (ev) => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = "";
      if (!file) return;
      if (file.size > 2_500_000) {
        showToast("ไฟล์ใหญ่เกิน 2.5 MB — ตู้เซฟในเบราว์เซอร์เก็บไฟล์ใหญ่ไม่ไหว ใช้ลิงก์แทนดีกว่านะ");
        return;
      }
      const dataUrl = await new Promise((resolve) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result);
        r.onerror = () => resolve(null);
        r.readAsDataURL(file);
      });
      if (!dataUrl) { showToast("อ่านไฟล์ไม่สำเร็จ"); return; }
      const kind = file.type.startsWith("image/") ? "image" : file.type.startsWith("video/") ? "video" : "link";
      state.safe.files.unshift({
        id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        name: file.name, kind, url: dataUrl, folder: safePrefix(), note: "", created: new Date().toISOString(),
      });
      saveState();
      renderSafeMain();
      showToast(`อัปโหลด “${file.name}” เข้าตู้เซฟแล้ว ⬆️`);
    });
    on($("#addLinkSubmit"), "click", () => {
      const nameInput = $("#safeLinkName");
      const urlInput = $("#safeLinkUrl");
      const url = (urlInput?.value || "").trim();
      if (!/^https?:\/\//.test(url) && !url.startsWith("data:")) {
        showToast("วาง URL (https://…) ให้ถูกต้องก่อนนะ");
        return;
      }
      let name = (nameInput?.value || "").trim();
      if (!name) {
        try { name = new URL(url).hostname; } catch { name = "ลิงก์ใหม่"; }
      }
      state.safe.files.unshift({
        id: `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
        name, kind: detectKind(url), url, folder: safePrefix(), note: "", created: new Date().toISOString(),
      });
      saveState();
      if (nameInput) nameInput.value = "";
      if (urlInput) urlInput.value = "";
      renderSafeMain();
      showToast("เพิ่มลิงก์เข้าตู้เซฟแล้ว 🔗");
    });
    on($("#safeMain"), "click", async (ev) => {
      const crumb = ev.target.closest("[data-crumb]");
      if (crumb) {
        const i = Number(crumb.dataset.crumb);
        safeFolder = i < 0 ? [] : safeFolder.slice(0, i + 1);
        renderSafeMain();
        return;
      }
      const folderBtn = ev.target.closest("[data-folder]");
      if (folderBtn) {
        safeFolder = [...safeFolder, folderBtn.dataset.folder];
        renderSafeMain();
        return;
      }
      const viewBtn = ev.target.closest("[data-view]");
      if (viewBtn) {
        const file = state.safe.files.find((f) => f.id === viewBtn.dataset.view);
        if (file) openSafeViewer(file);
        return;
      }
      const editBtn = ev.target.closest("[data-edit]");
      if (editBtn) {
        const file = state.safe.files.find((f) => f.id === editBtn.dataset.edit);
        if (!file) return;
        safeEditingId = file.id;
        const box = $("#safeEditor");
        if (box) box.hidden = false;
        const nm = $("#safeEditName");
        const nt = $("#safeEditNote");
        if (nm) nm.value = file.name;
        if (nt) nt.value = file.note || "";
        nm?.focus();
        return;
      }
      const delBtn = ev.target.closest("[data-del]");
      if (delBtn) {
        const idx = state.safe.files.findIndex((f) => f.id === delBtn.dataset.del);
        if (idx < 0) return;
        const file = state.safe.files[idx];
        const ok = await showConfirm({ emoji: "🗑️", line: `ลบไฟล์ “${file.name}” ออกจากตู้เซฟใช่ไหม?` });
        if (!ok) return;
        state.safe.files.splice(idx, 1);
        saveState();
        renderSafeMain();
        showToast(`ลบ “${file.name}” แล้ว`, {
          label: "เลิกทำ",
          fn: () => {
            state.safe.files.splice(Math.min(idx, state.safe.files.length), 0, file);
            saveState();
            renderSafeMain();
            showToast("กู้คืนไฟล์แล้ว ✅");
          },
        });
      }
    });
    on($("#safeEditSave"), "click", () => {
      const file = state.safe.files.find((f) => f.id === safeEditingId);
      if (!file) return;
      const name = ($("#safeEditName")?.value || "").trim();
      if (name) file.name = name;
      file.note = ($("#safeEditNote")?.value || "").trim();
      saveState();
      safeEditingId = null;
      const box = $("#safeEditor");
      if (box) box.hidden = true;
      renderSafeMain();
      showToast("บันทึกไฟล์แล้ว 💾");
    });
    on($("#safeEditCancel"), "click", () => {
      safeEditingId = null;
      const box = $("#safeEditor");
      if (box) box.hidden = true;
    });
    on($("#viewerClose"), "click", closeSafeViewer);
    on($("#safeViewer"), "click", (ev) => {
      if (ev.target.id === "safeViewer") closeSafeViewer();
    });

    // overlays
    on($("#dioYes"), "click", () => resolveConfirm(true));
    on($("#dioNo"), "click", () => resolveConfirm(false));
    on($("#ageYes"), "click", () => resolveAge(true));
    on($("#ageNo"), "click", () => resolveAge(false));
    on($("#imgbox"), "click", closeLightbox);
    on($("#toastAction"), "click", () => {
      const fn = toastActionFn;
      toastActionFn = null;
      $("#toast")?.classList.remove("show");
      if (fn) fn();
    });
    on($("#toTopBtn"), "click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
    window.addEventListener("scroll", () => {
      const btn = $("#toTopBtn");
      if (btn) btn.classList.toggle("show", window.scrollY > 600);
    }, { passive: true });

    // popover outside-click
    document.addEventListener("click", (ev) => {
      if (!openPopoverEl) return;
      if (ev.target.closest(".popover")) return;
      if (ev.target.closest("#catBtn, #sortBtn, #resetBtn, [data-status-btn], .toolbox")) return;
      closePopovers();
    });

    // keyboard: Esc cascade + "/" focuses search
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (!$("#imgbox")?.hidden) return closeLightbox();
        if (confirmResolve) return resolveConfirm(false);
        if (ageResolve) return resolveAge(false);
        if (!$("#safeViewer")?.hidden) return closeSafeViewer();
        if (!$("#addModal")?.hidden) return closeAdd();
        if (!$("#detailModal")?.hidden) return closeDetail();
        if (openPopoverEl) return closePopovers();
        if (document.body.classList.contains("insafe")) return closeSafe();
        if (document.body.classList.contains("inprofile")) return goHome();
        return;
      }
      if (ev.key === "/" && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) {
        ev.preventDefault();
        $("#searchInput")?.focus();
      }
    });
  }

  /* ---------------- init ---------------- */
  function init() {
    renderHome();
    bindEvents();
    renderSafeGate();
    const cachedAir = readJSON(LS_AIRING, null);
    if (cachedAir && Date.now() - cachedAir.at < AIRING_TTL_MS) {
      renderAiring(cachedAir.rows, cachedAir.at);
    } else {
      renderAiring([], null, "ยังไม่เคยดึงข้อมูล · จาก AniList (ต้องต่อเน็ต · ระบบจะจำไว้ 6 ชม.)");
    }
    enrichArtwork();
  }

  globalThis.AniVaultCore = {
    parseSeasonLine, parseTotal, parseRating, parseNoteFormat, parseLinksText,
    enrichEntry, computeDerived, normalizeTitle, slugify,
    fmtClock, fmtWatchLong, stripHtml, buildLegalLinks,
    getEntries: () => entries,
    getState: () => state,
    visible: () => visible(),
    setWatched, setSeasonTotal, finishSeason, applyState, rebuildEntries,
    MINUTES_DEFAULT: 24,
  };

  if (HAS_DOM) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
    else init();
  }
})();
