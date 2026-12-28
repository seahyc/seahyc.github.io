// Plays the game in phone-sized browsers: scoring on one phone, then three phones in one room.
// The room test runs the real Worker locally with `wrangler dev`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const worker = path.resolve(here, "../../worker/savages-room");
const KEY = "grunt-and-guess:v1";

const server = http.createServer((request, response) => {
  const name = new URL(request.url, "http://x").pathname.slice(1) || "index.html";
  const file = path.join(here, "party", path.basename(name));
  if (!existsSync(file)) return response.writeHead(404).end();
  response.writeHead(200, { "content-type": name.endsWith(".js") ? "text/javascript" : "text/html" });
  createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, resolve));
const url = `http://localhost:${server.address().port}/`;

const data = mkdtempSync(path.join(tmpdir(), "savages-"));
const rooms = spawn("npx", ["--yes", "wrangler@4", "dev", "--port", "8787", "--persist-to", data], { cwd: worker, detached: true, stdio: "ignore" });
const browser = await chromium.launch();
const errors = [];
const stop = () => {
  try { process.kill(-rooms.pid); } catch {}
  rmSync(data, { recursive: true, force: true });
};
process.on("exit", stop);

async function phone({ clock = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  page.on("dialog", (dialog) => dialog.accept());
  if (clock) await page.clock.install();
  return page;
}
const tools = (page) => {
  const click = (selector) => page.locator(`${selector}:visible`).first().click();
  return {
    click,
    act: async (kind) => {
      await page.waitForTimeout(400);
      await click(`[data-action="play"][data-value="${kind}"]`);
    },
    saved: () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), KEY),
    game: () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)).game, KEY),
    overflow: () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
  };
};

/* ---- one phone ---- */
{
  const page = await phone({ clock: true });
  const { click, act, game, overflow } = tools(page);
  await page.goto(url);
  assert.equal(await overflow(), 0, "setup does not scroll sideways");
  assert.equal(await page.locator(".ug-hero .ug-svg").count(), 1, "Ug is drawn");
  for (const [i, name] of ["Ana", "Ben", "<i>Cy</i>"].entries()) await page.fill(`[data-player="${i}"]`, name);
  await click('[data-action="length"][data-value="1"]');
  await click('[data-action="start"]');
  await click('[data-action="start-turn"]');
  const first = (await game()).turn.card;
  await page.clock.runFor(500);
  await act("hard");
  assert.deepEqual((await game()).scores, [3, 3, 0]);
  await page.clock.runFor(500);
  await act("no");
  assert.deepEqual((await game()).scores, [3, 3, 1]);
  assert.equal(await page.locator("#play-ug").getAttribute("data-mood"), "bonk");
  await page.clock.runFor(500);
  await act("got-easy");
  await page.clock.runFor(500);
  await act("keep");
  await page.clock.runFor(500);
  await act("skip");
  await click('[data-action="undo"]');
  assert.deepEqual((await game()).scores, [4, 4, 1], "undo takes the skip back");
  assert.notEqual((await game()).turn.card, first);
  assert.equal(await overflow(), 0, "play does not scroll sideways");

  // A reload mid-turn comes back paused, and time does not run while paused.
  await page.reload();
  await page.waitForSelector("#pause-overlay:not([hidden])");
  const left = (await game()).turn.remaining;
  await page.clock.runFor(30_000);
  assert.equal((await game()).turn.remaining, left);
  await click('[data-action="resume"]');

  // Time runs out while pushing for 3: the 1 point is kept.
  await page.clock.runFor(500);
  await act("got-easy");
  await page.clock.runFor(120_000);
  await page.waitForSelector("#screen-summary:not([hidden])");
  assert.deepEqual((await game()).scores, [5, 5, 1]);
  assert.equal(await page.locator("#summary-shell i").count(), 0, "names are escaped");
  await click('[data-action="adjust"][data-index="2"][data-value="1"]');
  await click('[data-action="next-turn"]');
  await click('[data-action="start-turn"]');
  await page.clock.runFor(120_000);
  await click('[data-action="buzzer"][data-value="hard"]');
  assert.deepEqual((await game()).scores, [5, 8, 5]);
  await click('[data-action="next-turn"]');
  await click('[data-action="start-turn"]');
  await click('[data-action="end-turn"]');
  await click('[data-action="next-turn"]');
  await page.waitForSelector("#screen-results:not([hidden])");
  assert.match(await page.locator(".results-title").innerText(), /Ben wins/i);
  await click('[data-action="again"]');
  assert.deepEqual((await game()).players, ["Ben", "<i>Cy</i>", "Ana"]);
  await click('[data-action="quit-game"]');
  await click('[data-action="scorebook"]');
  assert.match(await page.locator("#scorebook-body").innerText(), /Ben won with 8/);
  await click('[data-action="close-scorebook"]');

  // Two teams: a NO! scores for the other side.
  await click('[data-action="add-player"]');
  await click('[data-action="mode"][data-value="teams"]');
  await click('[data-action="start"]');
  await click('[data-action="start-turn"]');
  await page.clock.runFor(500);
  await act("hard");
  await page.clock.runFor(500);
  await act("no");
  assert.deepEqual((await game()).teamScores, [3, 1]);
  await click('[data-action="pause"]');
  await click('[data-action="quit-game"]');

  // Co-op with two players, no clock, twists and an own-cards-only deck.
  await click('[data-action="remove-player"][data-index="3"]');
  await click('[data-action="remove-player"][data-index="2"]');
  await click('[data-action="seconds"][data-value="0"]');
  await page.locator("#twist-toggle").check();
  await page.fill("#own-cards", "Boss, reply all\nCat, curious cat");
  for (const id of ["everyday", "food", "places", "wild", "sayings", "singapore"]) await click(`[data-action="pack"][data-value="${id}"]`);
  await click('[data-action="start"]');
  await click('[data-action="start-turn"]');
  for (let i = 0; i < 5; i += 1) { await page.clock.runFor(500); await act("hard"); }
  await page.clock.runFor(500);
  await act("skip");
  assert.equal((await game()).coop, 14, "a two-card deck keeps dealing");
  await click('[data-action="end-turn"]');
  await click('[data-action="end-now"]');
  await page.waitForSelector("#screen-results:not([hidden])");
  await page.context().close();
}

/* ---- three phones, one room ---- */
for (let i = 0; ; i += 1) {
  try { await fetch("http://localhost:8787/"); break; } catch (error) {
    if (i > 240) throw error;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
const ana = await phone();
const ben = await phone();
const cy = await phone();
const [a, b, c] = [ana, ben, cy].map(tools);
await ana.goto(url);
await a.click('[data-action="create-room"]');
await ana.waitForSelector("#room-code");
const code = await ana.locator("#room-code").innerText();
await ana.fill("#name-input", "Ana");
await a.click('[data-action="join-name"]');
for (const [page, t, name] of [[ben, b, "Ben"], [cy, c, "Cy"]]) {
  await page.goto(`${url}?room=${code}`);
  await page.waitForSelector("#name-input");
  await page.fill("#name-input", name);
  await t.click('[data-action="join-name"]');
  await page.waitForSelector(".mine-btn.selected");
}
await ana.waitForFunction(() => document.querySelector("#room-body").innerText.includes("3 phones"));
assert.deepEqual((await a.saved()).players, ["Ana", "Ben", "Cy"]);
await b.click('[data-action="length"][data-value="1"]');
await ana.waitForSelector('#seg-length .selected[data-value="1"]');
await a.click('[data-action="start"]');

// Ana is Poet, Ben guesses, Cy calls NO!
await ben.waitForSelector("#screen-intro:not([hidden]) .waiting");
await cy.waitForSelector("#screen-intro:not([hidden]) .waiting");
await a.click('[data-action="start-turn"]');
for (const page of [ana, ben, cy]) await page.waitForSelector("#screen-play:not([hidden])");
await ana.waitForSelector("#poetry-card:not([hidden])");
await cy.waitForSelector("#poetry-card:not([hidden])");
assert.equal(await ben.locator("#poetry-card").isHidden(), true, "the guesser never sees the card");
assert.equal(await ben.locator('[data-action="play"]').count(), 0);
assert.equal(await cy.locator('[data-action="play"]').count(), 1, "the caller has only NO!");
assert.equal(await ana.locator("#card-easy").innerText(), await cy.locator("#card-easy").innerText());
for (const t of [a, b, c]) assert.equal(await t.overflow(), 0);
await a.act("hard");
await ben.waitForFunction((key) => JSON.parse(localStorage.getItem(key)).game.scores[1] === 3, KEY);
await c.act("no");
await ana.waitForFunction((key) => JSON.parse(localStorage.getItem(key)).game.scores[2] === 1, KEY);
await ana.waitForFunction(() => document.querySelector("#play-ug").dataset.mood === "bonk");
if (process.env.SHOTS) for (const [name, page] of [["poet", ana], ["guesser", ben], ["caller", cy]]) await page.screenshot({ path: `${process.env.SHOTS}/room-${name}.png` });

// The Poet's phone drops and comes back to the same turn.
await ana.reload();
await ana.waitForSelector("#poetry-card:not([hidden])");
await a.click('[data-action="end-turn"]');
for (const page of [ana, ben, cy]) await page.waitForSelector("#screen-summary:not([hidden])");
assert.deepEqual((await c.game()).scores, [3, 3, 1]);
await b.click('[data-action="next-turn"]');
// Ben is now the Poet: only Ben's phone gets the start button.
await ben.waitForSelector('#screen-intro:not([hidden]) [data-action="start-turn"].primary');
await ana.waitForSelector("#screen-intro:not([hidden])");
assert.equal(await ana.locator('#screen-intro [data-action="start-turn"].primary').count(), 0);
await a.click('[data-action="end-now"]');
for (const page of [ana, ben, cy]) await page.waitForSelector("#screen-results:not([hidden])");
await cy.waitForFunction((key) => JSON.parse(localStorage.getItem(key)).history.length === 1, KEY);

assert.deepEqual(errors, []);
await browser.close();
server.close();
stop();
console.log("Sonnets with Savages: one phone and three-phone rooms play and score correctly.");
process.exit(0);
