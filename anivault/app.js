/* AniVault · Anime Tracker — rebuilt application code (written from scratch)
 *
 * Data flow:
 *   data.js  -> globalThis.ANIVAULT_RAW  (watchlist copied from data/watchlist.json)
 *   app.js   -> parses season lines, renders home / detail / profile views,
 *               enriches covers + alt titles from the AniList GraphQL API,
 *               fetches the airing schedule (cached 6h), and persists edits
 *               (episode counts, ratings) in this browser's localStorage.
 */
(() => {
  "use strict";

  /* ---------------- constants & storage keys ---------------- */
  const RAW = Array.isArray(globalThis.ANIVAULT_RAW) ? globalThis.ANIVAULT_RAW : [];
  const LS_OVERRIDES = "anivault.v2.overrides";
  const LS_ART = "anivault.v2.artwork";
  const LS_AIRING = "anivault.v2.airing";
  const AIRING_TTL_MS = 6 * 60 * 60 * 1000;
  const MINUTES_PER_EPISODE = 24; // used for the total watch-time estimate
  const ANILIST_ENDPOINT = "https://graphql.anilist.co";

  /* ---------------- tiny helpers ---------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (v) =>
    String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmtNum = (n) => new Intl.NumberFormat("en-US").format(Math.round(n || 0));
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function fmtClock(totalMinutes) {
    const m = Math.max(0, Math.floor(totalMinutes || 0));
    const h = Math.floor(m / 60);
    const r = m % 60;
    return `${String(h).padStart(2, "0")}:${String(r).padStart(2, "0")}:00`;
  }

  function fmtWatchLong(totalMinutes) {
    const m = Math.max(0, Math.round(totalMinutes || 0));
    return `${fmtNum(Math.floor(m / 60))} ชม. ${m % 60} นาที`;
  }

  function normalizeTitle(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .replace(/\s+/g, " ");
  }

  function categoryIcon(category) {
    const c = String(category || "");
    if (c.includes("แฟนตาซี")) return "⚔️";
    if (c.includes("โรแมนติก")) return "💗";
    if (c.includes("อาหาร")) return "🍳";
    if (c.includes("กีฬา")) return "⚽";
    if (c.includes("มังงะ")) return "📚";
    return "📂";
  }

  /* ---------------- parsing the watchlist ---------------- */
  // Season lines look like "SS1 East Blue: 46/52", "SS3: --/13", "SS7 ...: 2/-- (กำลังดู)".
  // Anything else (e.g. "SS3: ยังไม่ฉาย", "[O] Chibi Revenger 24 ตอน ...") is a note line.
  function parseSeasonLine(line) {
    const text = String(line || "").trim();
    const chapterLine = text.match(/^(\d+)\s*\/\s*(\d+)\s*ตอน/);
    if (chapterLine) {
      return {
        kind: "season",
        label: "ตอนทั้งหมด",
        watched: parseInt(chapterLine[1], 10),
        total: parseInt(chapterLine[2], 10),
        plus: false,
        annotation: "",
        note: "",
      };
    }
    const cut = text.indexOf(":");
    const label = cut >= 0 ? text.slice(0, cut).trim() : text;
    const rest = cut >= 0 ? text.slice(cut + 1).trim() : "";
    const m = rest.match(/^(--|\d+)\s*\/\s*(--|\d+)\s*(\+)?\s*(?:\(([^)]*)\))?\s*$/);
    if (m) {
      return {
        kind: "season",
        label: label || text,
        watched: m[1] === "--" ? 0 : parseInt(m[1], 10),
        total: m[2] === "--" ? null : parseInt(m[2], 10),
        plus: Boolean(m[3]),
        annotation: (m[4] || "").trim(),
        note: "",
      };
    }
    return {
      kind: "note",
      label: label || text,
      watched: 0,
      total: null,
      plus: false,
      annotation: "",
      note: cut >= 0 ? rest : "",
    };
  }

  // Totals look like "46/1163+ (กำลังฉาย)", "25/25 (100%)", "2/50+ | รวมมูฟวี่/เสริม: 0/42".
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
    const n = parseFloat(String(v ?? "").replace(",", "."));
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  // Derive watched sums / status / percent / current season from the season list.
  function computeDerived(entry) {
    const seasonSumNow = entry.seasons.reduce((acc, s) => acc + (s.kind === "season" ? s.watched || 0 : 0), 0);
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
    // An explicit "(n%)" in the recorded total is authoritative for completion
    // (e.g. a finished season 1 of a still-running series reads "13/13 (54%)").
    if (entry.totalInfo.percentOverride != null) {
      if (percent >= 100) status = "finished";
    } else if (denom != null && sumWatched >= denom) {
      status = "finished";
    }

    let currentIdx = -1;
    let lastActive = -1;
    entry.seasons.forEach((s, i) => {
      if (s.kind === "season" && s.total != null && s.watched > 0) lastActive = i;
    });
    if (lastActive >= 0) {
      if (entry.seasons[lastActive].watched < entry.seasons[lastActive].total) {
        currentIdx = lastActive;
      } else {
        currentIdx = entry.seasons.findIndex((s, i) => i > lastActive && s.kind === "season" && s.total != null);
      }
    }

    entry.sumWatched = sumWatched;
    entry.denom = denom;
    entry.percent = percent;
    entry.status = status;
    entry.currentIdx = currentIdx;
    entry.remaining = denom != null ? Math.max(denom - sumWatched, 0) : null;
    entry.watchMinutes = sumWatched * MINUTES_PER_EPISODE;
    return entry;
  }

  function enrichEntry(d) {
    const entry = {
      id: String(d.id || d.title),
      title: String(d.title || "ไม่ทราบชื่อ"),
      kind: d.kind === "manga" ? "manga" : "anime",
      category: String(d.category || "อื่น ๆ"),
      year: Number.isFinite(parseInt(d.year, 10)) ? parseInt(d.year, 10) : null,
      rating: parseRating(d.rating),
      partsText: d.parts ? String(d.parts) : null,
      cover: d.cover_image ? String(d.cover_image) : null,
      altTitle: null,
      seasons: (Array.isArray(d.progress) ? d.progress : []).map(parseSeasonLine),
      totalInfo: parseTotal(d.total),
    };
    entry.baseSeasonSum = entry.seasons.reduce((a, s) => a + (s.kind === "season" ? s.watched || 0 : 0), 0);
    entry.watchedBase = entry.totalInfo.watchedBase != null ? entry.totalInfo.watchedBase : entry.baseSeasonSum;
    if (!entry.partsText) {
      const n = entry.seasons.filter((s) => s.kind === "season").length;
      entry.partsText = entry.kind === "manga" ? `${n} เล่ม/ตอน` : `${n} ภาค`;
    }
    return computeDerived(entry);
  }

  /* ---------------- localStorage: edits, artwork, airing cache ---------------- */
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
      /* storage full/blocked — edits simply won't persist */
    }
  }

  const overrides = readJSON(LS_OVERRIDES, { eps: {}, ratings: {} });
  if (!overrides.eps) overrides.eps = {};
  if (!overrides.ratings) overrides.ratings = {};
  let artCache = readJSON(LS_ART, {});

  function applyOverrides(entry) {
    const eps = overrides.eps[entry.id];
    if (eps) {
      for (const [idxStr, watched] of Object.entries(eps)) {
        const s = entry.seasons[Number(idxStr)];
        if (s && s.kind === "season") {
          s.watched = clamp(Math.round(Number(watched) || 0), 0, s.total != null ? Math.max(s.total, Number(watched) || 0) : Number.MAX_SAFE_INTEGER);
        }
      }
    }
    if (Object.prototype.hasOwnProperty.call(overrides.ratings, entry.id)) {
      entry.rating = parseRating(overrides.ratings[entry.id]);
    }
    return computeDerived(entry);
  }

  function saveEpisodeOverride(entry, seasonIdx) {
    const s = entry.seasons[seasonIdx];
    if (!s || s.kind !== "season") return;
    if (!overrides.eps[entry.id]) overrides.eps[entry.id] = {};
    overrides.eps[entry.id][String(seasonIdx)] = s.watched;
    writeJSON(LS_OVERRIDES, overrides);
  }

  function saveRatingOverride(entry) {
    overrides.ratings[entry.id] = entry.rating;
    writeJSON(LS_OVERRIDES, overrides);
  }

  function applyArt(entry) {
    const art = artCache[entry.id];
    if (!art) return entry;
    if (!entry.cover && art.cover) entry.cover = art.cover;
    if (art.alt && art.alt !== entry.title) entry.altTitle = art.alt;
    if (entry.year == null && art.year) entry.year = art.year;
    return entry;
  }

  /* ---------------- state ---------------- */
  let entries = RAW.map(enrichEntry).map(applyOverrides).map(applyArt);
  let activeCategory = "all";
  let queryText = "";
  let sortMode = "year";
  let openEntryId = null;

  const byId = (id) => entries.find((e) => e.id === id) || null;

  function statusInfo(entry) {
    if (entry.status === "finished") return { label: entry.kind === "manga" ? "อ่านจบแล้ว" : "จบแล้ว", cls: "finished" };
    if (entry.status === "new") return { label: entry.kind === "manga" ? "ยังไม่อ่าน" : "ยังไม่เริ่ม", cls: "new" };
    return { label: "กำลังดู/อ่าน", cls: "watching" };
  }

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

  /* ---------------- shared fragments ---------------- */
  function statsHTML() {
    const finished = entries.filter((e) => e.status === "finished").length;
    const watching = entries.filter((e) => e.status === "watching").length;
    const notStarted = entries.filter((e) => e.status === "new").length;
    const totalMinutes = entries.reduce((a, e) => a + e.watchMinutes, 0);
    const rated = entries.filter((e) => e.rating != null);
    const avg = rated.length ? (rated.reduce((a, e) => a + e.rating, 0) / rated.length).toFixed(2) : "—";
    const items = [
      [`${fmtNum(entries.length)} เรื่อง`, "เรื่องทั้งหมด"],
      [`${fmtNum(finished)} เรื่อง`, "จบแล้ว"],
      [`${fmtNum(watching)} เรื่อง`, "กำลังดู/อ่าน"],
      [`${fmtNum(notStarted)} เรื่อง`, "ยังไม่เริ่ม"],
      [fmtWatchLong(totalMinutes), "เวลาที่ดู"],
      [`${avg}/10`, "คะแนนเฉลี่ย"],
    ];
    return items.map(([v, l]) => `<div class="stat"><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join("");
  }

  function posterHTML(entry, big = false) {
    const emoji = entry.kind === "manga" ? "📚" : "📺";
    if (entry.cover) {
      return `<img class="poster" src="${esc(entry.cover)}" alt="${esc(entry.title)}" loading="lazy" referrerpolicy="no-referrer">`;
    }
    return `<div class="poster poster-fallback" aria-hidden="true">${emoji}</div>`;
  }

  function bindPosterErrors(root) {
    $$("img.poster", root).forEach((img) => {
      img.addEventListener("error", () => {
        const fb = document.createElement("div");
        fb.className = "poster poster-fallback";
        fb.setAttribute("aria-hidden", "true");
        fb.textContent = "📺";
        img.replaceWith(fb);
      });
    });
  }

  /* ---------------- home: stats, continue rail, cards ---------------- */
  function renderStats() {
    $("#statsRow").innerHTML = statsHTML();
  }

  function currentSeason(entry) {
    return entry.currentIdx >= 0 ? entry.seasons[entry.currentIdx] : null;
  }

  function incrementCurrent(entry) {
    let idx = entry.currentIdx;
    if (idx < 0) {
      // Every counted season is complete but the whole-title total is not:
      // bump the last counted season so progress still moves forward.
      for (let i = entry.seasons.length - 1; i >= 0; i--) {
        if (entry.seasons[i].kind === "season") { idx = i; break; }
      }
    }
    if (idx < 0) return;
    const s = entry.seasons[idx];
    s.watched = s.total != null ? clamp(s.watched + 1, 0, s.total) : s.watched + 1;
    saveEpisodeOverride(entry, idx);
    computeDerived(entry);
  }

  function renderContinue() {
    const list = entries
      .filter((e) => e.status === "watching")
      .sort((a, b) => b.percent - a.percent || (a.remaining ?? 1e9) - (b.remaining ?? 1e9));
    $("#continueCount").textContent = list.length ? `${fmtNum(list.length)} เรื่อง` : "";
    const rail = $("#continueRail");
    if (!list.length) {
      rail.innerHTML = `<p class="empty-note">ไม่มีเรื่องที่กำลังดูค้างอยู่ 🎉</p>`;
      return;
    }
    rail.innerHTML = list
      .map((e) => {
        const cur = currentSeason(e);
        const where = cur
          ? `ค้างที่ ${cur.label}${cur.total != null ? ` — ตอนที่ ${cur.watched + 1}` : ""}`
          : "";
        const denomTxt = e.denom != null ? `${fmtNum(e.sumWatched)}/${fmtNum(e.denom)}${e.totalInfo.plus ? "+" : ""}` : fmtNum(e.sumWatched);
        const remainTxt = e.remaining != null && e.remaining > 0 ? ` · เหลือ ${fmtNum(e.remaining)} ตอน` : "";
        return `
          <div class="continue-card" data-open="${esc(e.id)}" role="button" tabindex="0" title="${esc(e.title)}">
            <h3>${esc(e.title)}</h3>
            <div class="fig">${denomTxt} · ${e.percent}%${remainTxt}</div>
            <div class="where">${esc(where)}</div>
            <div class="rail-row">
              <div class="bar"><i style="width:${e.percent}%"></i></div>
              <button class="plus1" data-plus1="${esc(e.id)}" type="button" title="ดูเพิ่ม 1 ตอน">+1</button>
            </div>
          </div>`;
      })
      .join("");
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
    const bar = s.total != null ? `<div class="bar"><i style="width:${pct}%"></i></div>` : "";
    return `
      <div class="season-row">
        <span class="s-label">${esc(s.label)}${marker}</span>
        <span class="s-state${idx === entry.currentIdx ? " now" : ""}">${esc(state)}</span>
        <span class="s-count">${pct}% ${count}</span>
        ${bar}
      </div>`;
  }

  function cardHTML(entry) {
    const st = statusInfo(entry);
    const totalTxt =
      entry.denom != null
        ? `${fmtNum(entry.sumWatched)}/${fmtNum(entry.denom)}${entry.totalInfo.plus ? "+" : ""}`
        : fmtNum(entry.sumWatched);
    const ann = entry.totalInfo.annotation ? ` (${entry.totalInfo.annotation})` : "";
    const watchLabel = entry.kind === "manga" ? "เวลาที่อ่านทั้งหมด" : "เวลาที่ดูทั้งหมด";
    return `
      <article class="card" data-open="${esc(entry.id)}" tabindex="0" role="button" title="${esc(entry.title)}">
        <div class="card-top">
          ${posterHTML(entry)}
          <div style="min-width:0">
            <h3>${esc(entry.title)}${entry.year ? `<span class="year">${entry.year}</span>` : ""}</h3>
            ${entry.altTitle ? `<p class="alt-title">${esc(entry.altTitle)}</p>` : ""}
            <div class="meta-line">
              <span>${categoryIcon(entry.category)} ${esc(entry.category)}</span>
              <span class="badge ${st.cls}">${esc(st.label)}</span>
            </div>
            <div class="meta-line" style="margin-top:5px">
              <span class="rating">★ ${entry.rating != null ? entry.rating.toFixed(1).replace(/\.0$/, "") : "-"}</span>
              <span class="parts">${esc(entry.partsText)}</span>
            </div>
          </div>
        </div>
        ${entry.seasons.map((s, i) => seasonRowHTML(entry, s, i)).join("")}
        <div class="card-foot">
          <span>รวมทั้งเรื่อง: <b>${totalTxt}</b> ${entry.percent}%${ann}</span>
          <span>${watchLabel}: <b>${fmtClock(entry.watchMinutes)}</b></span>
        </div>
        <div class="open-hint">คลิกการ์ดเพื่อดูรายละเอียด · แก้ไข</div>
      </article>`;
  }

  function sortEntries(list) {
    const arr = [...list];
    const yearKey = (e) => (e.year == null ? 1e9 : e.year);
    switch (sortMode) {
      case "rating":
        arr.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1) || yearKey(a) - yearKey(b));
        break;
      case "percent":
        arr.sort((a, b) => b.percent - a.percent || b.sumWatched - a.sumWatched);
        break;
      case "watched":
        arr.sort((a, b) => b.sumWatched - a.sumWatched);
        break;
      case "title":
        arr.sort((a, b) => a.title.localeCompare(b.title, "en"));
        break;
      default:
        arr.sort((a, b) => yearKey(a) - yearKey(b) || a.title.localeCompare(b.title, "en"));
    }
    return arr;
  }

  function visibleEntries() {
    return entries.filter((e) => {
      if (activeCategory !== "all" && e.category !== activeCategory) return false;
      if (!queryText) return true;
      const hay = normalizeTitle(`${e.title} ${e.altTitle || ""} ${e.category}`);
      return hay.includes(queryText);
    });
  }

  function renderGroups() {
    const list = sortEntries(visibleEntries());
    const host = $("#groupedList");
    if (!list.length) {
      host.innerHTML = `<p class="empty-note" style="margin-top:26px">ไม่พบเรื่องที่ตรงกับคำค้นหา 🔍</p>`;
      return;
    }
    const order = [];
    for (const e of entries) if (!order.includes(e.category)) order.push(e.category);
    if (!order.includes("all")) order.length = 0; // (paranoia; categories come from data)
    const byCat = new Map();
    for (const e of list) {
      if (!byCat.has(e.category)) byCat.set(e.category, []);
      byCat.get(e.category).push(e);
    }
    const cats = [...byCat.keys()].sort((a, b) => {
      const ia = order.indexOf(entries.find((e) => e.category === a)?.category);
      const ib = order.indexOf(entries.find((e) => e.category === b)?.category);
      return ia - ib;
    });
    host.innerHTML = cats
      .map((cat) => {
        const items = byCat.get(cat);
        return `
          <section class="section">
            <div class="section-head"><h2>${categoryIcon(cat)} แนว ${esc(cat)} <span class="count">${fmtNum(items.length)} เรื่อง</span></h2></div>
            <div class="grid">${items.map(cardHTML).join("")}</div>
          </section>`;
      })
      .join("");
    bindPosterErrors(host);
  }

  function renderChips() {
    const cats = [];
    for (const e of entries) if (!cats.includes(e.category)) cats.push(e.category);
    const chip = (value, label) =>
      `<button class="chip${activeCategory === value ? " active" : ""}" data-cat="${esc(value)}" type="button">${esc(label)}</button>`;
    $("#categoryChips").innerHTML =
      chip("all", `ทั้งหมด ${fmtNum(entries.length)}`) +
      cats.map((c) => chip(c, `${categoryIcon(c)} ${c}`)).join("");
  }

  function renderHome() {
    renderStats();
    renderContinue();
    renderChips();
    renderGroups();
    bindPosterErrors($("#homeView"));
  }

  /* ---------------- detail view ---------------- */
  function openDetail(id) {
    const entry = byId(id);
    if (!entry) return;
    openEntryId = id;
    document.body.classList.remove("inprofile");
    document.body.classList.add("inspage");
    renderDetail();
    window.scrollTo({ top: 0 });
  }

  function closeDetail() {
    document.body.classList.remove("inspage");
    openEntryId = null;
    renderHome();
  }

  function renderDetail() {
    const entry = byId(openEntryId);
    const host = $("#detailView");
    if (!entry) {
      host.innerHTML = "";
      return;
    }
    const st = statusInfo(entry);
    const totalTxt =
      entry.denom != null
        ? `${fmtNum(entry.sumWatched)}/${fmtNum(entry.denom)}${entry.totalInfo.plus ? "+" : ""}`
        : fmtNum(entry.sumWatched);
    const watchLabel = entry.kind === "manga" ? "เวลาที่อ่านทั้งหมด" : "เวลาที่ดูทั้งหมด";

    const editors = entry.seasons
      .map((s, i) => {
        if (s.kind !== "season") return "";
        const count = `${fmtNum(s.watched)}/${s.total != null ? fmtNum(s.total) : "--"}`;
        const unit = entry.kind === "manga" ? "ตอน" : "ตอน";
        return `
          <div class="editor-row">
            <div class="e-label">${esc(s.label)}${i === entry.currentIdx ? " · กำลังดู" : ""}
              <small>${esc(seasonStateText(s))} · ${count} (${seasonPercent(s)}%)</small>
            </div>
            <button class="stepper" type="button" data-step="-1" data-season="${i}" title="ลดลง 1 ${unit}">−</button>
            <input type="number" min="0" ${s.total != null ? `max="${s.total}"` : ""} step="1" value="${s.watched}"
                   data-ep-input="${i}" aria-label="จำนวน${unit}ที่ดูแล้วของ ${esc(s.label)}">
            <button class="stepper" type="button" data-step="1" data-season="${i}" title="เพิ่มขึ้น 1 ${unit}">+</button>
          </div>`;
      })
      .join("");

    const notes = entry.seasons
      .filter((s) => s.kind === "note")
      .map((s) => `<div class="season-row note-row"><span>${esc(s.note ? `${s.label}: ${s.note}` : s.label)}</span></div>`)
      .join("");

    host.innerHTML = `
      <button class="btn ghost small back-btn" type="button" data-back>← กลับหน้ารวมเรื่อง</button>
      <div class="detail-head">
        ${posterHTML(entry, true)}
        <div style="min-width:240px;flex:1">
          <h2>${esc(entry.title)}${entry.year ? ` <span style="color:var(--faint);font-size:0.55em">${entry.year}</span>` : ""}</h2>
          ${entry.altTitle ? `<p class="alt-title" style="font-size:13px">${esc(entry.altTitle)}</p>` : ""}
          <div class="detail-meta">
            <span>${categoryIcon(entry.category)} ${esc(entry.category)}</span>
            <span class="badge ${st.cls}">${esc(st.label)}</span>
            <span>${entry.kind === "manga" ? "📚 มังงะ" : "📺 อนิเมะ"}</span>
            <span class="parts">${esc(entry.partsText)}</span>
          </div>
          <div class="meta-line">รวมทั้งเรื่อง: <b style="color:var(--lav-light)">${totalTxt}</b> ${entry.percent}% · ${watchLabel}: <b style="color:var(--lav-light)">${fmtClock(entry.watchMinutes)}</b></div>
          <div class="bar" style="margin-top:12px;max-width:420px"><i style="width:${entry.percent}%"></i></div>
        </div>
      </div>

      <div class="detail-panel detail-editor">
        <h3>🎞️ ความคืบหน้าแต่ละซีซัน</h3>
        ${editors || `<p class="empty-note">เรื่องนี้ไม่มีข้อมูลจำนวนตอนแยกตามซีซัน</p>`}
        ${notes}
      </div>

      <div class="detail-panel">
        <h3>⭐ คะแนนของฉัน</h3>
        <div class="rate-row">
          <input type="range" min="0" max="10" step="0.1" value="${entry.rating ?? 0}" data-rate-input aria-label="คะแนน">
          <span class="rate-val" data-rate-val>${entry.rating != null ? entry.rating.toFixed(1) : "—"}</span>
          <button class="btn ghost small" type="button" data-rate-clear>ล้างคะแนน</button>
        </div>
      </div>`;
    bindPosterErrors(host);
  }

  function setWatched(entry, seasonIdx, value) {
    const s = entry.seasons[seasonIdx];
    if (!s || s.kind !== "season") return;
    const upper = s.total != null ? s.total : Number.MAX_SAFE_INTEGER;
    s.watched = clamp(Math.round(Number(value) || 0), 0, upper);
    saveEpisodeOverride(entry, seasonIdx);
    computeDerived(entry);
    renderStats();
    renderContinue();
    renderGroups();
    renderDetail();
  }

  /* ---------------- profile view ---------------- */
  function openProfile() {
    document.body.classList.remove("inspage");
    document.body.classList.add("inprofile");
    openEntryId = null;
    renderProfile();
    window.scrollTo({ top: 0 });
  }

  function goHome() {
    document.body.classList.remove("inspage", "inprofile");
    openEntryId = null;
    renderHome();
    window.scrollTo({ top: 0 });
  }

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

  function renderProfile() {
    const host = $("#profileView");
    const topRated = [...entries].filter((e) => e.rating != null).sort((a, b) => b.rating - a.rating).slice(0, 10);
    const topTime = [...entries].sort((a, b) => b.watchMinutes - a.watchMinutes).slice(0, 10);

    const catMap = new Map();
    for (const e of entries) {
      const cur = catMap.get(e.category) || { count: 0, minutes: 0 };
      cur.count += 1;
      cur.minutes += e.watchMinutes;
      catMap.set(e.category, cur);
    }
    const maxCount = Math.max(1, ...[...catMap.values()].map((c) => c.count));
    const catBars = [...catMap.entries()]
      .map(
        ([cat, c]) => `
          <div class="catbar-row">
            <span>${categoryIcon(cat)} ${esc(cat)}</span>
            <div class="bar"><i style="width:${Math.round((c.count / maxCount) * 100)}%"></i></div>
            <span style="color:var(--muted)">${fmtNum(c.count)} เรื่อง · ${fmtWatchLong(c.minutes)}</span>
          </div>`
      )
      .join("");

    host.innerHTML = `
      <button class="btn ghost small back-btn" type="button" data-home>← กลับหน้ารวมเรื่อง</button>
      <div class="profile-head">
        <div class="avatar">紫</div>
        <div>
          <h2>โปรไฟล์ของฉัน</h2>
          <p>นักสะสมอนิเมะ · คลิกโลโก้ AniVault ด้านบนเพื่อกลับมาที่หน้านี้</p>
        </div>
      </div>
      <div class="stats" style="margin-top:18px">${statsHTML()}</div>
      <div class="two-col">
        <div class="panel"><h3>🏆 คะแนนสูงสุด</h3>${topRows(topRated, (e) => `★ ${e.rating.toFixed(1)}`)}</div>
        <div class="panel"><h3>⏱️ เวลาที่ดูมากที่สุด</h3>${topRows(topTime, (e) => fmtClock(e.watchMinutes))}</div>
        <div class="panel"><h3>📂 สัดส่วนตามแนว</h3>${catBars}</div>
        <div class="panel"><h3>📺 ใกล้จบที่สุดตอนนี้</h3>${
          topRows(
            entries.filter((e) => e.status === "watching").sort((a, b) => b.percent - a.percent).slice(0, 10),
            (e) => `${e.percent}%`
          ) || `<p class="empty-note">ไม่มีเรื่องที่กำลังดูค้างอยู่</p>`
        }</div>
      </div>`;
  }

  /* ---------------- AniList: artwork enrichment ---------------- */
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

  const ART_QUERY = `
    query ($search: String, $type: MediaType) {
      Media(search: $search, type: $type) {
        id
        title { english romaji native }
        coverImage { extraLarge large }
        seasonYear
      }
    }`;

  function titleMatchScore(query, variants) {
    const q = normalizeTitle(query);
    let best = 0;
    for (const v of variants) {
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

  async function fetchArtFor(entry) {
    const type = entry.kind === "manga" ? "MANGA" : "ANIME";
    const data = await anilistQuery(ART_QUERY, { search: entry.title, type });
    const media = data?.Media;
    if (!media) return { cover: null, alt: null, year: null, miss: true };
    const variants = [media.title?.english, media.title?.romaji, media.title?.native].filter(Boolean);
    if (titleMatchScore(entry.title, variants) < 0.5) return { cover: null, alt: null, year: null, miss: true };
    const alt = variants.find((v) => normalizeTitle(v) !== normalizeTitle(entry.title)) || null;
    return {
      cover: media.coverImage?.extraLarge || media.coverImage?.large || null,
      alt,
      year: media.seasonYear || null,
      miss: false,
    };
  }

  async function enrichArtwork() {
    const missing = entries.filter((e) => !artCache[e.id] && !e.cover);
    if (!missing.length) return;
    let cursor = 0;
    const worker = async () => {
      while (cursor < missing.length) {
        const entry = missing[cursor++];
        try {
          artCache[entry.id] = await fetchArtFor(entry);
        } catch {
          artCache[entry.id] = { cover: null, alt: null, year: null, miss: true };
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    writeJSON(LS_ART, artCache);
    entries.forEach(applyArt);
    if (document.body.classList.contains("inspage")) renderDetail();
    else if (document.body.classList.contains("inprofile")) renderProfile();
    else renderHome();
  }

  /* ---------------- AniList: airing schedule (6h cache) ---------------- */
  const AIRING_QUERY = `
    query ($start: Int, $end: Int) {
      Page(perPage: 50) {
        airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
          airingAt
          episode
          timeUntilAiring
          media {
            id
            title { english romaji native }
          }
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
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return "";
    }
  }

  function matchAiringEntry(mediaTitle) {
    const variants = [mediaTitle?.english, mediaTitle?.romaji, mediaTitle?.native].filter(Boolean);
    let best = null;
    let bestScore = 0;
    for (const e of entries) {
      const score = Math.max(
        titleMatchScore(e.title, variants),
        e.altTitle ? titleMatchScore(e.altTitle, variants) : 0
      );
      if (score > bestScore) {
        bestScore = score;
        best = e;
      }
    }
    return bestScore >= 0.6 ? best : null;
  }

  function renderAiring(rows, fetchedAt, note) {
    const listHost = $("#airingList");
    const statusHost = $("#airingStatus");
    const btn = $("#airingBtn");
    btn.disabled = false;
    btn.textContent = "🔄 อัปเดตตารางฉาย";
    if (fetchedAt) {
      const when = new Date(fetchedAt).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      statusHost.textContent = `อัปเดตล่าสุด ${when} · จาก AniList (จำไว้ 6 ชม. ไม่ต้องโหลดซ้ำ)`;
    } else if (note) {
      statusHost.textContent = note;
    }
    if (!rows || !rows.length) {
      listHost.innerHTML = `<p class="empty-note">สัปดาห์นี้ยังไม่มีตอนใหม่ของเรื่องในรายการ · กด 🔄 อัปเดตตารางฉายอีกครั้งเมื่อมีตอนใหม่</p>`;
      return;
    }
    listHost.innerHTML = rows
      .map(
        (r) => `
          <div class="air-row" data-open="${esc(r.id)}" role="button" tabindex="0" title="${esc(r.title)}">
            <span class="when">${esc(fmtAirTime(r.airingAt))}</span>
            <span>${esc(r.title)}</span>
            <span class="ep">ตอนที่ ${r.episode}</span>
            <span class="in">${esc(relativeThai(r.timeUntilAiring))}</span>
          </div>`
      )
      .join("");
  }

  async function loadAiring(force = false) {
    const cached = readJSON(LS_AIRING, null);
    const fresh = cached && Date.now() - cached.at < AIRING_TTL_MS;
    if (!force && cached) {
      renderAiring(cached.rows, cached.at);
      return;
    }
    const btn = $("#airingBtn");
    btn.disabled = true;
    btn.textContent = "⏳ กำลังดึงข้อมูล…";
    $("#airingStatus").textContent = "กำลังดึงตารางฉายจาก AniList…";
    try {
      const now = Math.floor(Date.now() / 1000);
      const end = now + 7 * 24 * 3600;
      const data = await anilistQuery(AIRING_QUERY, { start: now - 3600, end });
      const schedules = data?.Page?.airingSchedules || [];
      const byEntry = new Map();
      for (const sch of schedules) {
        const entry = matchAiringEntry(sch.media?.title);
        if (!entry || entry.kind === "manga") continue;
        if (!byEntry.has(entry.id)) {
          byEntry.set(entry.id, {
            id: entry.id,
            title: entry.title,
            episode: sch.episode,
            airingAt: sch.airingAt,
            timeUntilAiring: sch.timeUntilAiring,
          });
        }
      }
      const rows = [...byEntry.values()].sort((a, b) => a.airingAt - b.airingAt);
      const payload = { at: Date.now(), rows };
      writeJSON(LS_AIRING, payload);
      renderAiring(rows, payload.at);
    } catch {
      btn.disabled = false;
      btn.textContent = "🔄 อัปเดตตารางฉาย";
      $("#airingStatus").textContent = "ดึงข้อมูลไม่สำเร็จ (ต้องต่อเน็ต) · ลองกด 🔄 อัปเดตตารางฉายอีกครั้ง";
      if (cached?.rows?.length) renderAiring(cached.rows, cached.at);
    }
  }

  /* ---------------- events ---------------- */
  function bindEvents() {
    $("#searchInput").addEventListener("input", (ev) => {
      queryText = normalizeTitle(ev.target.value);
      renderGroups();
    });
    $("#sortSelect").addEventListener("change", (ev) => {
      sortMode = ev.target.value;
      renderGroups();
    });
    $("#categoryChips").addEventListener("click", (ev) => {
      const chip = ev.target.closest("[data-cat]");
      if (!chip) return;
      activeCategory = chip.dataset.cat;
      renderChips();
      renderGroups();
    });
    $("#brandBtn").addEventListener("click", openProfile);
    $("#airingBtn").addEventListener("click", () => loadAiring(true));

    // Continue rail: +1 button works without opening the card.
    $("#continueRail").addEventListener("click", (ev) => {
      const plus = ev.target.closest("[data-plus1]");
      if (plus) {
        const entry = byId(plus.dataset.plus1);
        if (entry) {
          incrementCurrent(entry);
          renderStats();
          renderContinue();
          renderGroups();
          if (openEntryId === entry.id) renderDetail();
        }
        return;
      }
      const card = ev.target.closest("[data-open]");
      if (card) openDetail(card.dataset.open);
    });

    // Cards / airing rows / profile rows: click opens the detail view.
    const openFromClick = (ev) => {
      const el = ev.target.closest("[data-open]");
      if (el) openDetail(el.dataset.open);
    };
    $("#groupedList").addEventListener("click", openFromClick);
    $("#airingList").addEventListener("click", openFromClick);
    $("#profileView").addEventListener("click", (ev) => {
      if (ev.target.closest("[data-home]")) return goHome();
      openFromClick(ev);
    });

    // Keyboard: Enter on a focused card opens it.
    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const el = ev.target.closest?.("[data-open]");
      if (el && (el.tagName === "ARTICLE" || el.tagName === "DIV")) {
        ev.preventDefault();
        openDetail(el.dataset.open);
      }
    });

    // Detail view: back, steppers, numeric inputs, rating slider.
    const detail = $("#detailView");
    detail.addEventListener("click", (ev) => {
      if (ev.target.closest("[data-back]")) return closeDetail();
      if (ev.target.closest("[data-rate-clear]")) {
        const entry = byId(openEntryId);
        if (entry) {
          entry.rating = null;
          saveRatingOverride(entry);
          renderStats();
          renderDetail();
        }
        return;
      }
      const step = ev.target.closest("[data-step]");
      if (step) {
        const entry = byId(openEntryId);
        if (entry) setWatched(entry, Number(step.dataset.season), entry.seasons[Number(step.dataset.season)].watched + Number(step.dataset.step));
      }
    });
    detail.addEventListener("change", (ev) => {
      const input = ev.target.closest("[data-ep-input]");
      if (input) {
        const entry = byId(openEntryId);
        if (entry) setWatched(entry, Number(input.dataset.epInput), Number(input.value));
      }
    });
    detail.addEventListener("input", (ev) => {
      const range = ev.target.closest("[data-rate-input]");
      if (!range) return;
      const entry = byId(openEntryId);
      if (!entry) return;
      entry.rating = parseRating(range.value);
      saveRatingOverride(entry);
      const label = $("[data-rate-val]", detail);
      if (label) label.textContent = entry.rating != null ? entry.rating.toFixed(1) : "—";
      renderStats();
    });
  }

  /* ---------------- init ---------------- */
  function init() {
    renderHome();
    bindEvents();
    const cachedAir = readJSON(LS_AIRING, null);
    if (cachedAir && Date.now() - cachedAir.at < AIRING_TTL_MS) {
      renderAiring(cachedAir.rows, cachedAir.at);
    } else {
      renderAiring([], null, "ยังไม่เคยดึงข้อมูล · จาก AniList (ต้องต่อเน็ต · ระบบจะจำไว้ 6 ชม.)");
    }
    enrichArtwork();
  }

  // Exposed for offline sanity tests (node --check style harnesses).
  globalThis.AniVaultCore = {
    parseSeasonLine,
    parseTotal,
    parseRating,
    enrichEntry,
    computeDerived,
    fmtClock,
    fmtWatchLong,
    normalizeTitle,
    MINUTES_PER_EPISODE,
  };

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", init);
    } else {
      init();
    }
  }
})();
