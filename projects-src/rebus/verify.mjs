// Plays Rebus in phone-sized browsers: every puzzle with a right and a wrong
// answer, colour feedback, the share grid, midnight rollover, reload mid-game,
// three phone widths plus landscape, light and dark. No real iPhone is used;
// these are Chromium emulations. Run: node projects-src/rebus/verify.mjs
// Screenshots go to $SHOTS (default: projects-src/rebus/.shots).
import assert from "node:assert/strict";
import { createReadStream, existsSync, mkdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { PUZZLES, byDay } from "./puzzles.js";
import { decode, unitsFor, answerUnits, feedback, isCorrect, guessFeedback, MAX_GUESSES } from "./rules.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SHOTS = process.env.SHOTS || path.join(here, ".shots");
mkdirSync(SHOTS, { recursive: true });

const MIME = { ".html": "text/html", ".js": "text/javascript", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const name = new URL(req.url, "http://x").pathname.slice(1) || "index.html";
  const file = path.join(here, path.basename(name));
  if (!existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
  createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const url = `http://localhost:${server.address().port}/`;

const browser = await chromium.launch();
const errors = [];

async function phone({ width = 390, height = 844, dark = false, clock = false, landscape = false } = {}) {
  const context = await browser.newContext({
    viewport: landscape ? { width: height, height: width } : { width, height },
    hasTouch: true, isMobile: true, deviceScaleFactor: 2,
    colorScheme: dark ? "dark" : "light",
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  if (clock) await page.clock.install({ time: new Date("2026-12-29T15:59:30Z") }); // 23:59:30 SGT
  await page.goto(url);
  await page.click("#btn-close-help");
  return page;
}
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, name) });

async function openPractice(page, day) {
  await page.click("#btn-practice");
  await page.click(`.pitem:nth-child(${day})`);
}
async function typeEn(page, text) {
  for (const ch of text.toLowerCase()) {
    if (ch === " ") await page.click(".key.space");
    else if (/[a-z]/.test(ch)) await page.click(`.key:text-is("${ch.toUpperCase()}")`);
  }
}
async function submitEn(page, text) { await typeEn(page, text); await page.click('.key:text-is("↵")'); }
async function submitZh(page, text) { await page.fill("#zh", text); await page.click(".zhrow .btn"); }
async function submit(page, p, text) { p.lang === "zh" ? await submitZh(page, text) : await submitEn(page, text); }

const tileClasses = (page) => page.evaluate(() =>
  [...document.querySelectorAll("#board .row.done")].map((r) =>
    [...r.querySelectorAll(".tile")].map((t) =>
      t.classList.contains("correct") ? "correct" : t.classList.contains("present") ? "present" : "absent")));

/* ---- every puzzle: a wrong guess then the right one ---- */
for (const p of byDay) {
  const page = await phone();
  await openPractice(page, p.day);
  assert.equal(await overflow(page), 0, `puzzle ${p.id} no sideways scroll`);
  const answer = decode(p.answer);
  const ansUnits = answerUnits(p.lang, p);

  // A wrong guess: reuse the answer's units reversed (guaranteed different order).
  const wrongUnits = [...ansUnits].reverse();
  const wrongText = p.lang === "zh" ? wrongUnits.join("") : wrongUnits.join(" ");
  if (!isCorrect(p.lang, wrongText, p)) {
    await submit(page, p, wrongText);
    const expected = guessFeedback(p.lang, wrongText, p).feedback;
    assert.deepEqual(await tileClasses(page), [expected], `puzzle ${p.id} feedback colours`);
  }
  await shot(page, `puzzle-${String(p.day).padStart(2, "0")}-${p.id}-light.png`);

  // Now the correct answer.
  await submit(page, p, answer);
  await page.waitForSelector("#ov-result.show");
  assert.match(await page.textContent("#res-title"), /Solved/);
  assert.equal(await page.textContent("#res-answer"), answer);
  const share = await page.textContent("#res-share");
  assert.ok(!share.includes(answer), `share grid must not contain the answer (${p.id})`);
  assert.ok(/[🟩🟨⬛]/.test(share), "share grid has squares");
  await shot(page, `puzzle-${String(p.day).padStart(2, "0")}-${p.id}-solved.png`);
  await page.context().close();
}

/* ---- a losing game shows the answer and X/6 ---- */
{
  const p = byDay[0];
  const page = await phone();
  await openPractice(page, p.day);
  for (let i = 0; i < MAX_GUESSES; i++) await submit(page, p, p.lang === "zh" ? "一二三四" : "wrong guess here");
  await page.waitForSelector("#ov-result.show");
  assert.match(await page.textContent("#res-title"), /Out of tries/);
  assert.match(await page.textContent("#res-share"), /X\/6/);
  await page.context().close();
}

/* ---- traditional Chinese is accepted ---- */
{
  const p = byDay.find((x) => x.id === "zh-door");
  const page = await phone();
  await openPractice(page, p.day);
  await submitZh(page, "開門見山");
  await page.waitForSelector("#ov-result.show");
  assert.match(await page.textContent("#res-title"), /Solved/);
  await page.context().close();
}

/* ---- a correct variant is all green (fix 2) ---- */
for (const [id, variant] of [["en-rain", "it's raining cats and dogs"], ["en-arm", "an arm and a leg"]]) {
  const p = byDay.find((x) => x.id === id);
  const page = await phone();
  await openPractice(page, p.day);
  await submit(page, p, variant);
  await page.waitForSelector("#ov-result.show");
  assert.match(await page.textContent("#res-title"), /Solved/);
  const rows = await tileClasses(page);
  assert.ok(rows.at(-1).every((c) => c === "correct"), `${id} variant row all green`);
  assert.ok(!(await page.textContent("#res-share")).includes(decode(p.answer)));
  await page.context().close();
}

/* ---- natural phrasings people actually type (fix 3) ---- */
const FORMS = {
  "en-rain": ["rain cats and dogs", "raining cats and dogs", "it's raining cats and dogs", "it is raining cats and dogs", "like raining cats and dogs"],
  "en-needle": ["needle in a haystack", "a needle in a haystack", "finding a needle in a haystack", "like a needle in a haystack"],
  "en-ice": ["break the ice", "breaking the ice", "break ice"],
  "en-milk": ["cry over spilt milk", "cry over spilled milk", "crying over spilt milk", "don't cry over spilt milk", "no use crying over spilt milk"],
  "en-arm": ["cost an arm and a leg", "costs an arm and a leg", "costing an arm and a leg", "an arm and a leg", "arm and a leg"],
};
for (const [id, forms] of Object.entries(FORMS)) {
  const p = byDay.find((x) => x.id === id);
  for (const form of forms) {
    assert.ok(isCorrect(p.lang, form, p), `logic accepts "${form}"`);
    const page = await phone();
    await openPractice(page, p.day);
    await submit(page, p, form);
    await page.waitForSelector("#ov-result.show");
    assert.match(await page.textContent("#res-title"), /Solved/, `UI accepts "${form}"`);
    await page.context().close();
  }
}

/* ---- physical keyboard for English (fix 4) ---- */
{
  const p = byDay[0];
  const page = await phone();
  await openPractice(page, p.day);
  await page.locator('.key:text-is("R")').focus(); // focus a button without inputting
  await page.keyboard.type("rain cats and dogs");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#ov-result.show");
  assert.match(await page.textContent("#res-title"), /Solved/, "physical keyboard solves without double input");
  await page.context().close();
}
{
  const p = byDay[0];
  const page = await phone();
  await openPractice(page, p.day);
  await page.keyboard.type("rain cats and dogsx");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#ov-result.show");
  assert.match(await page.textContent("#res-title"), /Solved/, "backspace works");
  await page.context().close();
}

/* ---- boot survives localStorage being unavailable (fix 5) ---- */
{
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); }, removeItem() { throw new Error("denied"); } },
    });
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(url);
  assert.equal(await page.locator("#ov-help.show").count(), 0, "no help when storage denied");
  assert.ok(await page.locator("#board").count(), "board still renders");
  await context.close();
}

/* ---- reload mid-game keeps progress ---- */
{
  const page = await phone();
  const p = byDay[0];
  await submit(page, p, p.lang === "zh" ? "一二三四" : "wrong guess here");
  assert.equal((await tileClasses(page)).length, 1);
  await page.reload();
  await page.click("#btn-close-help").catch(() => {});
  assert.equal((await tileClasses(page)).length, 1, "guess survives reload");
  assert.match(await page.textContent("#tries"), /5 tries left/);
  await page.context().close();
}

/* ---- midnight rollover (Singapore) ---- */
{
  const page = await phone({ clock: true });
  const before = await page.textContent("#mode-badge");
  assert.match(before, /Daily #1/);
  await page.clock.runFor(31_000); // cross midnight + fire the 30s check
  const after = await page.textContent("#mode-badge");
  assert.match(after, /Daily #2/, "daily puzzle advances at midnight SGT");
  await page.context().close();
}

/* ---- widths, landscape, dark; picture+board+keyboard fit without scrolling ---- */
for (const width of [360, 390, 430]) {
  const page = await phone({ width });
  assert.equal(await overflow(page), 0, `${width}px no sideways scroll`);
  const fits = await page.evaluate(() => {
    const app = document.getElementById("app");
    return app.scrollHeight <= innerHeight + 2;
  });
  assert.ok(fits, `${width}px content fits without vertical scroll`);
  await shot(page, `width-${width}-light.png`);
  await page.context().close();
}
{
  const page = await phone({ dark: true });
  assert.equal(await overflow(page), 0);
  await shot(page, `width-390-dark.png`);
  await page.context().close();
}
{
  const page = await phone({ landscape: true, width: 390, height: 844 });
  assert.equal(await overflow(page), 0, "landscape no sideways scroll");
  await shot(page, `landscape-844x390.png`);
  await page.context().close();
}

/* ---- short phone with a full board: keyboard must stay on screen ---- */
{
  const page = await phone({ width: 360, height: 640 });
  const p = byDay[0]; // English, on-screen keyboard
  for (let i = 0; i < 5; i++) await submit(page, p, "wrong guess here");
  const fit = await page.evaluate(() => {
    const kb = document.querySelector(".kb");
    const r = kb.getBoundingClientRect();
    return { overflow: document.documentElement.scrollWidth - innerWidth, kbBottom: r.bottom, vh: innerHeight, appH: document.getElementById("app").scrollHeight };
  });
  assert.equal(fit.overflow, 0, "short phone no sideways scroll");
  assert.ok(fit.kbBottom <= fit.vh + 1, `keyboard on screen (bottom ${fit.kbBottom} <= ${fit.vh})`);
  assert.ok(fit.appH <= fit.vh + 2, "short phone content fits");
  await shot(page, "short-360x640-fullboard.png");
  await page.context().close();
}

assert.deepEqual(errors, [], "no page errors");
await browser.close();
server.close();
console.log(`Rebus: all ${PUZZLES.length} puzzles play correctly; feedback, share, midnight, reload, widths and themes pass.`);
console.log(`Screenshots: ${SHOTS}`);
process.exit(0);