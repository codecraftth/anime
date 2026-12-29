"use strict";

// Anime Notebook — สมุดโน้ตอนิเมะแบบโต้ตอบได้
// ข้อมูลตั้งต้นมาจาก data/watchlist.json แล้วบันทึกลง localStorage
// เพื่อให้แก้ไข/เพิ่ม/ลบ ได้โดยไม่ต้องมีเซิร์ฟเวอร์หลังบ้าน

const STORE_KEY = "anime-notebook-v1";
const SEED_URLS = ["./data/watchlist.json", "../data/watchlist.json"];

const els = {
  q: document.getElementById("q"),
  category: document.getElementById("category"),
  kind: document.getElementById("kind"),
  status: document.getElementById("status"),
  sort: document.getElementById("sort"),
  list: document.getElementById("list"),
  count: document.getElementById("resultCount"),
  empty: document.getElementById("empty"),
  error: document.getElementById("error"),
  stats: document.getElementById("stats"),
  addBtn: document.getElementById("addBtn"),
  exportBtn: document.getElementById("exportBtn"),
  importBtn: document.getElementById("importBtn"),
  importFile: document.getElementById("importFile"),
  resetBtn: document.getElementById("resetBtn"),
  modal: document.getElementById("modal"),
  modalTitle: document.getElementById("modalTitle"),
  closeBtn: document.getElementById("closeBtn"),
  cancelBtn: document.getElementById("cancelBtn"),
  form: document.getElementById("entryForm"),
  categoryList: document.getElementById("categoryList"),
  toast: document.getElementById("toast"),
  f: {
    id: document.getElementById("f-id"),
    title: document.getElementById("f-title"),
    kind: document.getElementById("f-kind"),
    status: document.getElementById("f-status"),
    category: document.getElementById("f-category"),
    year: document.getElementById("f-year"),
    watched: document.getElementById("f-watched"),
    total: document.getElementById("f-total"),
    rating: document.getElementById("f-rating"),
    cover: document.getElementById("f-cover"),
    progress: document.getElementById("f-progress"),
    notes: document.getElementById("f-notes"),
  },
};

let ENTRIES = [];
let toastTimer = null;

/* ---------- helpers ---------- */

function uid() {
  return "e-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
}

function statusLabel(s) {
  return (
    { watching: "กำลังดู", completed: "ดูจบแล้ว", planning: "จะดู", onhold: "พักไว้" }[s] ||
    "กำลังดู"
  );
}

function kindLabel(k) {
  return k === "manga" ? "มังงะ" : "อนิเมะ";
}

function parseCounts(total) {
  const m = /^(\d+)\s*\/\s*(\d+)/.exec(String(total ?? ""));
  if (!m) return null;
  return { watched: Number(m[1]), total: Number(m[2]) };
}

// สร้างโมเดลมาตรฐานจากข้อมูลดิบ (รายการตั้งต้น หรือไฟล์นำเข้า)
function normalize(raw) {
  const e = {
    id: raw.id || uid(),
    title: String(raw.title ?? "").trim() || "(ไม่มีชื่อ)",
    kind: raw.kind === "manga" ? "manga" : "anime",
    category: String(raw.category ?? "").trim(),
    year: raw.year ? Number(raw.year) || null : null,
    status: ["watching", "completed", "planning", "onhold"].includes(raw.status)
      ? raw.status
      : null,
    watched: Number(raw.watched) || 0,
    totalEpisodes: Number(raw.totalEpisodes) || Number(raw.total_episodes) || 0,
    rating: raw.rating != null && raw.rating !== "" && raw.rating !== "-" ? Number(raw.rating) || 0 : 0,
    cover_image: String(raw.cover_image ?? "").trim(),
    progress: Array.isArray(raw.progress) ? raw.progress.map(String) : [],
    notes: String(raw.notes ?? "").trim(),
    parts: String(raw.parts ?? "").trim(),
  };

  // ถ้าไม่มี watched/totalEpisodes แต่มี total แบบ "x/y" ให้ดึงมาใช้
  if ((!e.watched && !e.totalEpisodes) && raw.total) {
    const c = parseCounts(raw.total);
    if (c) {
      e.watched = c.watched;
      e.totalEpisodes = c.total;
    }
  }

  // อนุมานสถานะถ้ายังไม่มี
  if (!e.status) {
    if (e.totalEpisodes > 0 && e.watched >= e.totalEpisodes) e.status = "completed";
    else if (e.watched > 0) e.status = "watching";
    else e.status = "planning";
  }

  // คำนวณเวลาดูสำหรับอนิเมะ (24 นาที/ตอน)
  e.watch_time =
    e.kind === "anime" && e.watched > 0 ? estimateWatchTime(e.watched) : "";
  return e;
}

function estimateWatchTime(watched) {
  const totalMinutes = watched * 24;
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00`;
}

function progressPercent(e) {
  if (e.totalEpisodes > 0) {
    return Math.max(0, Math.min(100, Math.round((e.watched / e.totalEpisodes) * 100)));
  }
  // ตกหล่นไปใช้ total ดิบ
  if (e.parts && /\(\d+%\)/.test(e.parts)) {
    const m = /\((\d+(?:\.\d+)?)%\)/.exec(e.parts);
    if (m) return Math.max(0, Math.min(100, Number(m[1])));
  }
  return null;
}

/* ---------- storage ---------- */

function save() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(ENTRIES));
  } catch (err) {
    console.warn("บันทึกลง localStorage ไม่สำเร็จ", err);
  }
}

function loadLocal() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return null;
}

async function fetchSeed() {
  let lastErr = null;
  for (const url of SEED_URLS) {
    try {
      const res = await fetch(url, { cache: "no-cache" });
      if (res.ok) {
        const data = await res.json();
        return Array.isArray(data) ? data.map(normalize) : [];
      }
      lastErr = new Error(`HTTP ${res.status} (${url})`);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error("โหลดรายการตั้งต้นไม่สำเร็จ");
}

async function boot() {
  const local = loadLocal();
  if (local && Array.isArray(local) && local.length) {
    ENTRIES = local;
  } else {
    try {
      ENTRIES = await fetchSeed();
      save();
    } catch (err) {
      console.error(err);
      els.error.hidden = false;
      els.error.textContent =
        "โหลดรายการไม่สำเร็จ กรุณาเปิดหน้านี้ผ่านเว็บเซิร์ฟเวอร์ (ไม่ใช่เปิดไฟล์ตรง ๆ)";
      els.count.textContent = "";
      return;
    }
  }
  refreshFilters();
  render();
}

/* ---------- rendering ---------- */

function refreshFilters() {
  const cats = [...new Set(ENTRIES.map((e) => e.category).filter(Boolean))].sort(
    (a, b) => a.localeCompare(b, "th")
  );
  els.categoryList.innerHTML = "";
  for (const c of cats) {
    const o = document.createElement("option");
    o.value = c;
    els.categoryList.append(o);
  }
  const cur = els.category.value;
  els.category.innerHTML = '<option value="">ทั้งหมด</option>';
  for (const c of cats) {
    const o = document.createElement("option");
    o.value = c;
    o.textContent = c;
    els.category.append(o);
  }
  els.category.value = cats.includes(cur) ? cur : "";
}

function renderStats() {
  const anime = ENTRIES.filter((e) => e.kind === "anime").length;
  const manga = ENTRIES.filter((e) => e.kind === "manga").length;
  const ratings = ENTRIES.map((e) => Number(e.rating)).filter((n) => n > 0);
  const avg = ratings.length
    ? (ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(1)
    : "-";
  const stats = [
    ["ทั้งหมด", ENTRIES.length],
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

function filtered() {
  const q = els.q.value.trim().toLocaleLowerCase("th");
  const cat = els.category.value;
  const kind = els.kind.value;
  const status = els.status.value;
  let items = ENTRIES.filter((e) => {
    if (q && !e.title.toLocaleLowerCase("th").includes(q)) return false;
    if (cat && e.category !== cat) return false;
    if (kind && e.kind !== kind) return false;
    if (status && e.status !== status) return false;
    return true;
  });

  const sort = els.sort.value;
  const statusOrder = { watching: 0, planning: 1, onhold: 2, completed: 3 };
  items.sort((a, b) => {
    if (sort === "year-desc") return (b.year || 0) - (a.year || 0);
    if (sort === "rating-desc") return (b.rating || 0) - (a.rating || 0);
    if (sort === "status")
      return (statusOrder[a.status] ?? 9) - (statusOrder[b.status] ?? 9);
    return a.title.localeCompare(b.title, "th");
  });
  return items;
}

function card(e) {
  const article = document.createElement("article");
  article.className = "card";

  if (e.cover_image && /^https?:\/\//.test(e.cover_image)) {
    const img = document.createElement("img");
    img.className = "cover";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.alt = e.title;
    img.src = e.cover_image;
    img.addEventListener("error", () => img.remove(), { once: true });
    article.append(img);
  }

  const body = document.createElement("div");
  body.className = "body";

  const h2 = document.createElement("h2");
  h2.textContent = e.title;
  body.append(h2);

  const badges = document.createElement("div");
  badges.className = "badges";
  const b1 = document.createElement("span");
  b1.className = "badge";
  b1.textContent = kindLabel(e.kind);
  badges.append(b1);
  const bs = document.createElement("span");
  bs.className = `badge status-${e.status}`;
  bs.textContent = statusLabel(e.status);
  badges.append(bs);
  if (e.category) {
    const bc = document.createElement("span");
    bc.className = "badge category";
    bc.textContent = e.category;
    badges.append(bc);
  }
  if (e.year) {
    const by = document.createElement("span");
    by.className = "badge year";
    by.textContent = String(e.year);
    badges.append(by);
  }
  body.append(badges);

  if (e.rating > 0) {
    const r = document.createElement("p");
    r.className = "meta";
    r.innerHTML = '<span class="label">คะแนน: </span>';
    r.append(`${e.rating.toFixed(1)} / 10`);
    body.append(r);
  }

  const pct = progressPercent(e);
  if (e.totalEpisodes > 0) {
    const t = document.createElement("p");
    t.className = "meta";
    t.innerHTML = '<span class="label">ความคืบหน้า: </span>';
    t.append(`${e.watched} / ${e.totalEpisodes} ตอน${pct !== null ? ` (${pct}%)` : ""}`);
    body.append(t);
  }
  if (pct !== null) {
    const track = document.createElement("div");
    track.className = "progress-track";
    const bar = document.createElement("div");
    bar.className = "progress-bar";
    bar.style.width = `${pct}%`;
    track.append(bar);
    body.append(track);
  }
  if (e.kind === "anime" && e.watch_time) {
    const w = document.createElement("p");
    w.className = "meta";
    w.innerHTML = '<span class="label">เวลาดู: </span>';
    w.append(`${e.watch_time} (24 นาที/ตอน)`);
    body.append(w);
  }
  if (e.parts) {
    const p = document.createElement("p");
    p.className = "parts";
    p.textContent = e.parts;
    body.append(p);
  }

  if (e.progress.length || e.notes) {
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "ความคืบหน้า / บันทึก";
    details.append(summary);
    if (e.progress.length) {
      const ul = document.createElement("ul");
      for (const line of e.progress) {
        const li = document.createElement("li");
        li.textContent = String(line);
        ul.append(li);
      }
      details.append(ul);
    }
    if (e.notes) {
      const note = document.createElement("p");
      note.className = "meta";
      note.textContent = e.notes;
      details.append(note);
    }
    body.append(details);
  }

  const actions = document.createElement("div");
  actions.className = "card-actions";
  const edit = document.createElement("button");
  edit.type = "button";
  edit.className = "edit";
  edit.textContent = "✏️ แก้ไข";
  edit.addEventListener("click", () => openForm(e.id));
  const del = document.createElement("button");
  del.type = "button";
  del.className = "del";
  del.textContent = "🗑️ ลบ";
  del.addEventListener("click", () => removeEntry(e.id));
  actions.append(edit, del);
  body.append(actions);

  article.append(body);
  return article;
}

function render() {
  const items = filtered();
  renderStats();
  els.list.textContent = "";
  const frag = document.createDocumentFragment();
  for (const e of items) frag.append(card(e));
  els.list.append(frag);
  els.count.textContent = `แสดง ${items.length} จาก ${ENTRIES.length} เรื่อง`;
  els.empty.hidden = items.length !== 0;
}

/* ---------- form ---------- */

function openForm(id) {
  const e = id ? ENTRIES.find((x) => x.id === id) : null;
  els.modalTitle.textContent = e ? "แก้ไขเรื่อง" : "เพิ่มเรื่องใหม่";
  els.f.id.value = e ? e.id : "";
  els.f.title.value = e ? e.title : "";
  els.f.kind.value = e ? e.kind : "anime";
  els.f.status.value = e ? e.status : "watching";
  els.f.category.value = e ? e.category : "";
  els.f.year.value = e && e.year ? e.year : "";
  els.f.watched.value = e ? e.watched : "";
  els.f.total.value = e && e.totalEpisodes ? e.totalEpisodes : "";
  els.f.rating.value = e && e.rating ? e.rating : "";
  els.f.cover.value = e ? e.cover_image : "";
  els.f.progress.value = e ? e.progress.join("\n") : "";
  els.f.notes.value = e ? e.notes : "";
  els.modal.hidden = false;
  els.f.title.focus();
}

function closeForm() {
  els.modal.hidden = true;
  els.form.reset();
}

function submitForm(ev) {
  ev.preventDefault();
  const id = els.f.id.value;
  const raw = {
    id: id || uid(),
    title: els.f.title.value,
    kind: els.f.kind.value,
    status: els.f.status.value,
    category: els.f.category.value.trim(),
    year: els.f.year.value ? Number(els.f.year.value) : null,
    watched: els.f.watched.value ? Number(els.f.watched.value) : 0,
    totalEpisodes: els.f.total.value ? Number(els.f.total.value) : 0,
    rating: els.f.rating.value ? Number(els.f.rating.value) : 0,
    cover_image: els.f.cover.value.trim(),
    progress: els.f.progress.value
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean),
    notes: els.f.notes.value.trim(),
  };
  const entry = normalize(raw);
  if (id) {
    const idx = ENTRIES.findIndex((x) => x.id === id);
    if (idx >= 0) ENTRIES[idx] = entry;
  } else {
    ENTRIES.unshift(entry);
  }
  save();
  refreshFilters();
  render();
  closeForm();
  toast(id ? "บันทึกการแก้ไขแล้ว" : "เพิ่มเรื่องใหม่เรียบร้อย");
}

function removeEntry(id) {
  const e = ENTRIES.find((x) => x.id === id);
  if (!e) return;
  if (!confirm(`ลบ "${e.title}" ออกจากสมุดโน้ต?`)) return;
  ENTRIES = ENTRIES.filter((x) => x.id !== id);
  save();
  refreshFilters();
  render();
  toast("ลบเรื่องแล้ว");
}

/* ---------- import / export / reset ---------- */

function exportJson() {
  const blob = new Blob([JSON.stringify(ENTRIES, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const d = new Date().toISOString().slice(0, 10);
  a.href = url;
  a.download = `anime-notebook-${d}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast(`ส่งออก ${ENTRIES.length} เรื่อง`);
}

function importJson(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!Array.isArray(data)) throw new Error("รูปแบบไฟล์ไม่ถูกต้อง");
      if (!confirm(`แทนที่รายการทั้งหมดด้วย ${data.length} เรื่องจากไฟล์?`))
        return;
      ENTRIES = data.map(normalize);
      save();
      refreshFilters();
      render();
      toast(`นำเข้า ${ENTRIES.length} เรื่องแล้ว`);
    } catch (err) {
      alert("อ่านไฟล์ JSON ไม่สำเร็จ: " + err.message);
    }
  };
  reader.readAsText(file);
}

async function resetSeed() {
  if (!confirm("โหลดรายการตั้งต้นจาก data/watchlist.json แทนที่รายการปัจจุบัน?")) return;
  try {
    ENTRIES = await fetchSeed();
    save();
    refreshFilters();
    render();
    toast("โหลดรายการตั้งต้นแล้ว");
  } catch (err) {
    alert("โหลดรายการตั้งต้นไม่สำเร็จ: " + err.message);
  }
}

function toast(msg) {
  els.toast.textContent = msg;
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (els.toast.hidden = true), 2200);
}

/* ---------- events ---------- */

for (const el of [els.q, els.category, els.kind, els.status, els.sort]) {
  el.addEventListener("input", render);
  el.addEventListener("change", render);
}
els.addBtn.addEventListener("click", () => openForm(null));
els.closeBtn.addEventListener("click", closeForm);
els.cancelBtn.addEventListener("click", closeForm);
els.form.addEventListener("submit", submitForm);
els.exportBtn.addEventListener("click", exportJson);
els.importBtn.addEventListener("click", () => els.importFile.click());
els.importFile.addEventListener("change", (e) => {
  if (e.target.files[0]) importJson(e.target.files[0]);
  e.target.value = "";
});
els.resetBtn.addEventListener("click", resetSeed);
els.modal.addEventListener("click", (e) => {
  if (e.target === els.modal) closeForm();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !els.modal.hidden) closeForm();
});

boot();
