// Rebus web app. No server, no account: the daily puzzle is chosen from the
// Singapore date, progress lives in localStorage, and the result grid is
// shareable. The same rules.js / puzzles.js are reused by the Telegram bot.
import { PUZZLES, byId, byDay } from "./puzzles.js";
import { renderPuzzle } from "./render.js";
import {
  MAX_GUESSES, decode, unitsFor, answerUnits, feedback, isCorrect, guessFeedback,
  singaporeDateKey, dailyIndex, shareText,
} from "./rules.js";

const KEY = "rebus:v1";
const $ = (id) => document.getElementById(id);

let state = load();
let mode = "daily";            // "daily" | "practice"
let practiceId = null;
let enBuffer = "";

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return { theme: null, daily: null, practice: {} };
}
function save() { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} }

const todayKey = () => singaporeDateKey(Date.now());

function ensureDaily() {
  const key = todayKey();
  if (!state.daily || state.daily.dateKey !== key || !byId[state.daily.puzzleId]) {
    const p = byDay[dailyIndex(Date.now())];
    state.daily = { dateKey: key, puzzleId: p.id, guesses: [], status: "playing" };
    save();
  }
}
function game() {
  if (mode === "daily") return state.daily;
  if (!state.practice[practiceId]) state.practice[practiceId] = { guesses: [], status: "playing" };
  return state.practice[practiceId];
}
function puzzle() { return byId[mode === "daily" ? state.daily.puzzleId : practiceId]; }

// ---- theme ----
function applyTheme() {
  const pref = state.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  document.documentElement.dataset.theme = pref;
  $("btn-theme").textContent = pref === "dark" ? "☀️" : "🌙";
  document.querySelector('meta[name="theme-color"]').content = pref === "dark" ? "#14120e" : "#f6f1e7";
}
$("btn-theme").addEventListener("click", () => {
  const cur = document.documentElement.dataset.theme;
  state.theme = cur === "dark" ? "light" : "dark"; save(); applyTheme();
});

// ---- rendering ----
function renderPicture() {
  const p = puzzle();
  $("pic").innerHTML = renderPuzzle(p.render);
  $("pic-lang").textContent = p.lang === "zh" ? "中文" : "EN";
  $("pic-no").textContent = "#" + p.day;
}
function tileEl(unit, cls, zh) {
  const d = document.createElement("div");
  d.className = "tile" + (zh ? " zh" : "") + (cls ? " " + cls : "");
  d.textContent = unit;
  return d;
}
function renderBoard() {
  const p = puzzle(), g = game(), zh = p.lang === "zh";
  const board = $("board"); board.innerHTML = "";
  for (const guess of g.guesses) {
    const row = document.createElement("div"); row.className = "row done";
    guess.units.forEach((u, i) => row.appendChild(tileEl(u, guess.feedback[i], zh)));
    board.appendChild(row);
  }
  if (g.status === "playing") {
    const row = document.createElement("div"); row.className = "row"; row.id = "active-row";
    board.appendChild(row);
    updateActiveRow();
  }
}
function updateActiveRow() {
  const row = $("active-row"); if (!row) return;
  const p = puzzle(), zh = p.lang === "zh";
  row.innerHTML = "";
  if (zh) {
    const chars = [...($("zh") ? $("zh").value : "")].slice(0, 8);
    for (let i = 0; i < Math.max(4, chars.length); i++) {
      row.appendChild(tileEl(chars[i] || "", chars[i] ? "active" : "empty", true));
    }
  } else {
    const n = answerUnits(p.lang, p).length;
    const words = enBuffer.trim() === "" ? [] : enBuffer.trim().split(/\s+/);
    const count = Math.max(n, words.length);
    for (let i = 0; i < count; i++) {
      const w = words[i] || "";
      row.appendChild(tileEl(w, w ? "active" : "empty", false));
    }
  }
}
function renderStatus() {
  const g = game();
  const left = MAX_GUESSES - g.guesses.length;
  $("tries").textContent = g.status === "playing" ? `${left} ${left === 1 ? "try" : "tries"} left` : "";
  $("mode-badge").textContent = mode === "daily" ? `Daily #${puzzle().day}` : `Practice #${puzzle().day}`;
}
function renderInput() {
  const p = puzzle(), box = $("input"); box.innerHTML = "";
  if (p.lang === "zh") {
    const row = document.createElement("div"); row.className = "zhrow";
    const inp = document.createElement("input");
    inp.id = "zh"; inp.type = "text"; inp.autocomplete = "off"; inp.autocapitalize = "off";
    inp.spellcheck = false; inp.maxLength = 8; inp.placeholder = "输入成语…";
    inp.setAttribute("aria-label", "Type the Chinese idiom");
    inp.addEventListener("input", updateActiveRow);
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    inp.addEventListener("focus", () => setTimeout(() => { inp.scrollIntoView({ block: "center" }); fitVV(); }, 60));
    inp.addEventListener("blur", fitVV);
    const btn = document.createElement("button"); btn.className = "btn"; btn.textContent = "Guess";
    btn.addEventListener("click", submit);
    row.append(inp, btn); box.appendChild(row);
  } else {
    const kb = document.createElement("div"); kb.className = "kb";
    const rows = [
      ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
      ["A", "S", "D", "F", "G", "H", "J", "K", "L"],
      ["↵", "Z", "X", "C", "V", "B", "N", "M", "⌫"],
    ];
    rows.forEach((r, ri) => {
      const kr = document.createElement("div"); kr.className = "kbrow";
      r.forEach((k) => {
        const b = document.createElement("button"); b.className = "key"; b.textContent = k;
        if (k === "⌫" || k === "↵") b.classList.add("wide");
        b.addEventListener("click", () => {
          if (k === "⌫") enBuffer = enBuffer.slice(0, -1);
          else if (k === "↵") return submit();
          else enBuffer += k.toLowerCase();
          updateActiveRow();
        });
        kr.appendChild(b);
      });
      kb.appendChild(kr);
    });
    const sp = document.createElement("div"); sp.className = "kbrow";
    const space = document.createElement("button"); space.className = "key space"; space.textContent = "SPACE";
    space.addEventListener("click", () => { enBuffer += " "; updateActiveRow(); });
    sp.appendChild(space); kb.appendChild(sp);
    box.appendChild(kb);
  }
}
function renderAll() { renderPicture(); renderBoard(); renderStatus(); renderInput(); $("msg").textContent = ""; }

// ---- guessing ----
function submit() {
  const p = puzzle(), g = game();
  if (g.status !== "playing") return;
  const text = p.lang === "zh" ? ($("zh") ? $("zh").value.trim() : "") : enBuffer.trim();
  if (!text) { flash("Type a guess first"); return; }
  const ans = answerUnits(p.lang, p);
  const { units, feedback: fb, correct } = guessFeedback(p.lang, text, p);
  if (p.lang === "zh" && units.length !== ans.length) { flash(`Use ${ans.length} characters`); return; }
  if (p.lang === "en" && units.length === 0) { flash("Type a guess first"); return; }
  g.guesses.push({ text, units, feedback: fb, correct });
  if (correct) g.status = "won";
  else if (g.guesses.length >= MAX_GUESSES) g.status = "lost";
  save();
  enBuffer = ""; if ($("zh")) $("zh").value = "";
  renderBoard(); renderStatus();
  if (g.status !== "playing") setTimeout(showResult, 350);
}
function flash(t) { $("msg").textContent = t; setTimeout(() => { if ($("msg").textContent === t) $("msg").textContent = ""; }, 1800); }

// ---- result + share ----
function currentShare() {
  const p = puzzle(), g = game();
  return shareText({
    title: "Rebus", day: p.day, lang: p.lang, guesses: g.guesses,
    won: g.status === "won", url: location.origin + location.pathname,
  });
}
function showResult() {
  const p = puzzle(), g = game(), won = g.status === "won";
  $("res-title").textContent = won ? "Solved! 🎉" : "Out of tries";
  const ans = $("res-answer"); ans.textContent = decode(p.answer); ans.className = "answer" + (p.lang === "zh" ? " zh" : "");
  $("res-pinyin").textContent = p.pinyin || "";
  $("res-meaning").textContent = p.meaning;
  $("res-share").textContent = currentShare();
  $("ov-result").classList.add("show");
}
$("btn-close-result").addEventListener("click", () => $("ov-result").classList.remove("show"));
$("btn-result-practice").addEventListener("click", () => { $("ov-result").classList.remove("show"); openPractice(); });
$("btn-share").addEventListener("click", async () => {
  const txt = currentShare();
  if (navigator.share) {
    try { await navigator.share({ text: txt }); return; }
    catch (e) { if (e && e.name === "AbortError") return; }
  }
  try { await navigator.clipboard.writeText(txt); toast("Result copied"); }
  catch {
    const ta = document.createElement("textarea"); ta.value = txt; document.body.appendChild(ta);
    ta.select(); try { document.execCommand("copy"); toast("Result copied"); } catch { toast("Copy failed — select the text"); }
    ta.remove();
  }
});
function toast(t) { const el = $("toast"); el.textContent = t; el.classList.add("show"); setTimeout(() => el.classList.remove("show"), 1600); }

// ---- practice + help ----
function openPractice() {
  const list = $("practice-list"); list.innerHTML = "";
  for (const p of byDay) {
    const st = state.practice[p.id];
    const item = document.createElement("button"); item.type = "button"; item.className = "pitem";
    const done = st && st.status === "won" ? "✅" : st && st.status === "lost" ? "❌" : st ? "🟨" : "▫️";
    item.innerHTML = `<span class="pd">#${p.day}</span><span class="pl">${p.lang === "zh" ? "中文" : "EN"}</span><span class="pt">${"●".repeat(p.difficulty)}${"○".repeat(5 - p.difficulty)}</span><span class="ps">${done}</span>`;
    item.addEventListener("click", () => { startPractice(p.id); $("ov-practice").classList.remove("show"); });
    list.appendChild(item);
  }
  $("ov-practice").classList.add("show");
}
function startPractice(id) { mode = "practice"; practiceId = id; enBuffer = ""; renderAll(); }
$("btn-practice").addEventListener("click", openPractice);
$("btn-close-practice").addEventListener("click", () => { $("ov-practice").classList.remove("show"); mode = "daily"; practiceId = null; ensureDaily(); renderAll(); });
$("btn-help").addEventListener("click", () => $("ov-help").classList.add("show"));
$("btn-close-help").addEventListener("click", () => $("ov-help").classList.remove("show"));

// ---- keep the Chinese input visible above the on-screen keyboard ----
function fitVV() {
  const app = $("app"), vv = window.visualViewport, zh = $("zh");
  if (!vv) return;
  if (zh && document.activeElement === zh) {
    app.style.height = vv.height + "px";
    app.style.transform = `translateY(${vv.offsetTop}px)`;
  } else { app.style.height = ""; app.style.transform = ""; }
}
if (window.visualViewport) {
  visualViewport.addEventListener("resize", fitVV);
  visualViewport.addEventListener("scroll", fitVV);
}

// ---- midnight rollover (Singapore) ----
function checkDay() {
  if (mode !== "daily") return;
  if (state.daily && state.daily.dateKey !== todayKey()) { ensureDaily(); enBuffer = ""; renderAll(); }
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) { checkDay(); fitVV(); } });
setInterval(checkDay, 30000);

// ---- physical keyboard (English) ----
window.addEventListener("keydown", (e) => {
  const p = puzzle();
  if (p.lang !== "en" || game().status !== "playing") return;
  if (document.querySelector(".overlay.show")) return;
  if (e.key === "Enter") { e.preventDefault(); submit(); }
  else if (e.key === " ") { e.preventDefault(); enBuffer += " "; updateActiveRow(); }
  else if (e.key === "Backspace") { e.preventDefault(); enBuffer = enBuffer.slice(0, -1); updateActiveRow(); }
  else if (/^[a-zA-Z]$/.test(e.key)) { enBuffer += e.key.toLowerCase(); updateActiveRow(); }
});

// ---- dialogs: Escape and tapping outside close them ----
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.querySelectorAll(".overlay.show").forEach((o) => o.classList.remove("show"));
});
for (const ov of document.querySelectorAll(".overlay")) {
  ov.addEventListener("click", (e) => { if (e.target === ov) ov.classList.remove("show"); });
}

// ---- boot ----
applyTheme();
ensureDaily();
renderAll();
try {
  if (!localStorage.getItem(KEY + ":seen")) { $("ov-help").classList.add("show"); localStorage.setItem(KEY + ":seen", "1"); }
} catch {}