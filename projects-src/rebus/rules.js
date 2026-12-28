// Shared game rules for Rebus (看图猜成语). Environment-agnostic: runs in the
// browser and in Node (the Telegram bot reuses this file unchanged).
//
// Acronyms: IME = Input Method Editor (the on-screen Chinese keyboard).

import { T2S } from "./t2s.js";

// Decode a base64-encoded UTF-8 answer. Answers are lightly encoded so a casual
// glance at the source does not spoil them; this is not security.
export function decode(s) {
  if (typeof Buffer !== "undefined") return Buffer.from(s, "base64").toString("utf8");
  const bin = atob(s);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

// Character-level Traditional -> Simplified Chinese map (from OpenCC).
export function toSimplified(str) {
  let out = "";
  for (const ch of str) out += T2S[ch] || ch;
  return out;
}

const ARTICLES = new Set(["a", "an", "the"]);
// Lead-in words people add before the idiom; stripped from the start.
// Contractions are matched without apostrophes (the on-screen keyboard has none).
const LEADIN = new Set(["it", "its", "is", "like", "finding", "find", "dont", "do", "not", "no", "use", "there", "theres", "that", "thats", "just", "really"]);
// Unify verb forms and spelling variants so natural phrasings match.
const EN_WORD_VARIANTS = {
  raining: "rain", rains: "rain", rained: "rain",
  crying: "cry", cries: "cry", cried: "cry",
  breaking: "break", breaks: "break", broke: "break", broken: "break",
  costing: "cost", costs: "cost", costed: "cost",
  spilled: "spilt", amongst: "among", toward: "towards", gray: "grey",
};

// Normalise an English guess to a list of content words: lower-case, drop
// punctuation and articles, strip common lead-ins, unify verb/spelling forms.
export function normalizeEnglish(text) {
  const lower = String(text).toLowerCase().replace(/[’‘']/g, "");
  const cleaned = lower.replace(/[^a-z0-9\s]/g, " ");
  let toks = cleaned.split(/\s+/).filter(Boolean);
  while (toks.length && LEADIN.has(toks[0])) toks.shift();
  return toks.filter((t) => !ARTICLES.has(t)).map((t) => EN_WORD_VARIANTS[t] || t);
}

// Normalise a Chinese guess: strip whitespace/punctuation, unify script.
export function normalizeChinese(text) {
  const cleaned = String(text).replace(/[\s，。、！？·,.!\-?'"“”‘’（）()]/g, "");
  return toSimplified(cleaned);
}

export function unitsFor(lang, text) {
  return lang === "zh" ? [...normalizeChinese(text)] : normalizeEnglish(text);
}

// Wordle-style, duplicate-aware feedback.
// Returns one of "correct" (right unit, right place), "present" (right unit,
// wrong place), "absent" for each unit of the guess.
export function feedback(guessUnits, answerUnits) {
  const n = guessUnits.length;
  const result = new Array(n).fill("absent");
  const remaining = {};
  for (let i = 0; i < answerUnits.length; i++) {
    if (i < n && guessUnits[i] === answerUnits[i]) {
      result[i] = "correct";
    } else {
      remaining[answerUnits[i]] = (remaining[answerUnits[i]] || 0) + 1;
    }
  }
  for (let i = 0; i < n; i++) {
    if (result[i] === "correct") continue;
    const g = guessUnits[i];
    if (remaining[g] > 0) {
      result[i] = "present";
      remaining[g]--;
    }
  }
  return result;
}

// A guess is correct when it matches the canonical answer or any accepted
// variant after normalisation.
export function isCorrect(lang, guess, puzzle) {
  const guessUnits = unitsFor(lang, guess);
  const candidates = [puzzle.answer, ...(puzzle.variants || [])].map(decode);
  return candidates.some((cand) => {
    const ansUnits = unitsFor(lang, cand);
    if (ansUnits.length !== guessUnits.length) return false;
    return ansUnits.every((u, i) => u === guessUnits[i]);
  });
}

export function answerUnits(lang, puzzle) {
  return unitsFor(lang, decode(puzzle.answer));
}

// Feedback for a guess. A correct guess (canonical or any accepted variant) is
// all green. A wrong guess is compared with the closest accepted variant, so a
// near-miss of a valid phrasing still teaches the right letters/words.
export function guessFeedback(lang, text, puzzle) {
  const units = unitsFor(lang, text);
  const candidates = [puzzle.answer, ...(puzzle.variants || [])].map((a) => unitsFor(lang, decode(a)));
  for (const c of candidates) {
    if (c.length === units.length && c.every((u, i) => u === units[i])) {
      return { units, feedback: units.map(() => "correct"), correct: true };
    }
  }
  let best = units.map(() => "absent");
  let bestScore = [-1, -1];
  for (const c of candidates) {
    const fb = feedback(units, c);
    const g = fb.filter((x) => x === "correct").length;
    const p = fb.filter((x) => x === "present").length;
    if (g > bestScore[0] || (g === bestScore[0] && p > bestScore[1])) {
      bestScore = [g, p];
      best = fb;
    }
  }
  return { units, feedback: best, correct: false };
}

// ---- Daily schedule (Singapore time, UTC+8) ----

export const DAY_COUNT = 10;
const EPOCH_UTC = Date.UTC(2026, 11, 29); // 2026-12-29 is day 1.

export function singaporeDateKey(ts) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Singapore",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ts));
}

export function dayNumber(ts) {
  const [y, m, d] = singaporeDateKey(ts).split("-").map(Number);
  return Math.floor((Date.UTC(y, m - 1, d) - EPOCH_UTC) / 86400000) + 1;
}

// 0-based index of today's puzzle; cycles through the set.
export function dailyIndex(ts, count = DAY_COUNT) {
  const n = dayNumber(ts);
  return (((n - 1) % count) + count) % count;
}

export const MAX_GUESSES = 6;

export const SQUARE = { correct: "🟩", present: "🟨", absent: "⬛" };

// Shareable result grid: gives nothing away (no answer, only colours).
export function shareText({ title, day, lang, guesses, won, max = MAX_GUESSES, url }) {
  const score = won ? guesses.length : "X";
  const rows = guesses.map((g) => g.feedback.map((f) => SQUARE[f]).join("")).join("\n");
  const langTag = lang === "zh" ? "中文" : "EN";
  const head = `${title} #${day} · ${langTag} · ${score}/${max}`;
  return url ? `${head}\n${rows}\n${url}` : `${head}\n${rows}`;
}