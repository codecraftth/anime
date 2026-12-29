"use strict";

// Static, read-only Anime Notebook viewer.
// Data source: data/watchlist.json (same file the Streamlit app uses).
// On GitHub Pages the artifact root is this folder, so the JSON lives at
// ./data/watchlist.json; in a plain repo checkout it is one level up.

const DATA_URLS = ["./data/watchlist.json", "../data/watchlist.json"];

const els = {
  q: document.getElementById("q"),
  category: document.getElementById("category"),
  kind: document.getElementById("kind"),
  list: document.getElementById("list"),
  count: document.getElementById("resultCount"),
  empty: document.getElementById("empty"),
  error: document.getElementById("error"),
  stats: document.getElementById("stats"),
};

let ENTRIES = [];

function splitAnnotation(value) {
  const match = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(String(value ?? "").trim());
  if (!match) return { base: String(value ?? "").trim(), annotation: "" };
  const annotation = match[2].trim();
  return { base: match[1].trim(), annotation: annotation.endsWith("%") ? "" : annotation };
}

function parseCounts(value) {
  const match = /^\s*(\d+)\s*\/\s*(\d+)/.exec(String(value ?? ""));
  if (!match) return null;
  return { watched: Number(match[1]), total: Number(match[2]) };
}

function progressPercent(item) {
  const raw = String(item.total ?? "");
  const pct = /\((\d+(?:\.\d+)?)%\)/.exec(raw);
  if (pct) return Math.max(0, Math.min(100, Number(pct[1])));
  const counts = parseCounts(raw);
  if (!counts || counts.total <= 0) return null;
  return Math.round((counts.watched / counts.total) * 100);
}

function estimateWatchTime(watched) {
  const totalMinutes = watched * 24;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:00`;
}

function kindLabel(kind) {
  return kind === "manga" ? "มังงะ" : "อนิเมะ";
}

function badge(text, className) {
  const span = document.createElement("span");
  span.className = `badge ${className ?? ""}`.trim();
  span.textContent = text;
  return span;
}

function renderStats(items) {
  const anime = items.filter((i) => i.kind === "anime").length;
  const manga = items.filter((i) => i.kind === "manga").length;
  const ratings = items
    .map((i) => Number.parseFloat(i.rating))
    .filter((n) => Number.isFinite(n));
  const avg = ratings.length
    ? (ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1)
    : "-";
  const stats = [
    ["ทั้งหมด", items.length],
    ["อนิเมะ", anime],
    ["มังงะ", manga],
    ["คะแนนเฉลี่ย", avg],
  ];
  els.stats.textContent = "";
  for (const [label, value] of stats) {
    const chip = document.createElement("span");
    chip.className = "chip";
    chip.append(`${label} `);
    const strong = document.createElement("strong");
    strong.textContent = String(value);
    chip.append(strong);
    els.stats.append(chip);
  }
}

function renderCard(item) {
  const card = document.createElement("article");
  card.className = "card";

  const cover = document.createElement("img");
  cover.className = "cover";
  cover.alt = "";
  cover.loading = "lazy";
  cover.referrerPolicy = "no-referrer";
  cover.addEventListener("error", () => cover.remove(), { once: true });
  if (item.cover_image && /^https?:\/\//.test(item.cover_image)) {
    cover.src = item.cover_image;
    cover.alt = item.title ?? "";
    card.append(cover);
  }

  const body = document.createElement("div");

  const heading = document.createElement("h2");
  heading.textContent = item.title ?? "(ไม่มีชื่อ)";
  body.append(heading);

  const badges = document.createElement("div");
  badges.className = "badges";
  badges.append(badge(kindLabel(item.kind)));
  if (item.category) badges.append(badge(item.category, "category"));
  if (item.year) badges.append(badge(String(item.year), "year"));
  body.append(badges);

  const rating = document.createElement("p");
  rating.className = "meta";
  const ratingLabel = document.createElement("span");
  ratingLabel.className = "label";
  ratingLabel.textContent = "คะแนน: ";
  rating.append(ratingLabel, `${item.rating || "-"} / 10`);
  body.append(rating);

  const { base, annotation } = splitAnnotation(item.total);
  if (base) {
    const total = document.createElement("p");
    total.className = "meta";
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = "รวมทั้งเรื่อง: ";
    total.append(label, base + (annotation ? ` (${annotation})` : ""));
    body.append(total);
  }

  const percent = progressPercent(item);
  if (percent !== null) {
    const track = document.createElement("div");
    track.className = "progress-track";
    const bar = document.createElement("div");
    bar.className = "progress-bar";
    bar.style.width = `${percent}%`;
    track.append(bar);
    body.append(track);

    const pctText = document.createElement("p");
    pctText.className = "meta";
    const label = document.createElement("span");
    label.className = "label";
    label.textContent = "ดูแล้ว ";
    pctText.append(label, `${percent}%`);
    body.append(pctText);
  }

  const counts = parseCounts(item.total);
  if (item.kind === "anime" && counts) {
    const time = document.createElement("p");
    time.className = "meta";
    time.textContent = `เวลาประมาณ: ${estimateWatchTime(counts.watched)} (24 นาที/ตอน)`;
    body.append(time);
  }

  if (item.parts) {
    const parts = document.createElement("p");
    parts.className = "parts";
    parts.textContent = String(item.parts);
    body.append(parts);
  }

  if (Array.isArray(item.progress) && item.progress.length) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "ความคืบหน้า";
    details.append(summary);
    const ul = document.createElement("ul");
    for (const line of item.progress) {
      const li = document.createElement("li");
      li.textContent = String(line);
      ul.append(li);
    }
    details.append(ul);
    body.append(details);
  }

  card.append(body);
  return card;
}

function filteredItems() {
  const query = els.q.value.trim().toLocaleLowerCase("th");
  const category = els.category.value;
  const kind = els.kind.value;
  return ENTRIES.filter((item) => {
    if (query && !String(item.title ?? "").toLocaleLowerCase("th").includes(query)) return false;
    if (category && item.category !== category) return false;
    if (kind && item.kind !== kind) return false;
    return true;
  });
}

function render() {
  const items = filteredItems();
  els.list.textContent = "";
  const fragment = document.createDocumentFragment();
  for (const item of items) fragment.append(renderCard(item));
  els.list.append(fragment);
  els.count.textContent = `แสดง ${items.length} จาก ${ENTRIES.length} เรื่อง`;
  els.empty.hidden = items.length !== 0;
}

async function load() {
  let response = null;
  let lastError = null;
  for (const url of DATA_URLS) {
    try {
      const res = await fetch(url, { cache: "no-cache" });
      if (res.ok) { response = res; break; }
      lastError = new Error(`HTTP ${res.status} (${url})`);
    } catch (err) {
      lastError = err;
    }
  }
  if (!response) throw lastError ?? new Error("โหลดข้อมูลไม่สำเร็จ");

  const data = await response.json();
  ENTRIES = Array.isArray(data) ? data : [];

  const categories = [...new Set(ENTRIES.map((i) => i.category).filter(Boolean))];
  for (const category of categories) {
    const option = document.createElement("option");
    option.value = category;
    option.textContent = category;
    els.category.append(option);
  }

  renderStats(ENTRIES);
  render();
}

for (const el of [els.q, els.category, els.kind]) {
  el.addEventListener("input", render);
  el.addEventListener("change", render);
}

load().catch((err) => {
  console.error(err);
  els.count.textContent = "";
  els.error.hidden = false;
  els.error.textContent =
    "โหลดรายการไม่สำเร็จ กรุณาเปิดหน้านี้ผ่านเว็บเซิร์ฟเวอร์ (เช่น GitHub Pages) ไม่ใช่เปิดไฟล์ตรง ๆ";
});
