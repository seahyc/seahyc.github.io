// Plays the game in a phone-sized browser and checks the scoring of each mode.
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const url = process.argv[2] || pathToFileURL(path.join(here, "index.html")).href;
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
page.on("dialog", (dialog) => dialog.accept());
await page.clock.install();

const game = () => page.evaluate(() => JSON.parse(localStorage.getItem("grunt-guess:v1")).game);
const click = (selector) => page.locator(`${selector}:visible`).first().click();
const act = async (kind) => {
  await page.clock.runFor(500);
  await click(`[data-action="play"][data-value="${kind}"]`);
};
const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

await page.goto(url);
assert.equal(await overflow(), 0, "setup does not scroll sideways");
for (const [i, name] of ["Ana", "Ben", "<i>Cy</i>"].entries()) await page.fill(`[data-player="${i}"]`, name);
await click('[data-action="length"][data-value="1"]');
await click('[data-action="start"]');

// Turn 1 of Classic 3: Ana is Poet, Ben guesses, Cy calls NO!
await click('[data-action="start-turn"]');
const first = (await game()).turn.card;
await act("hard");
assert.deepEqual((await game()).scores, [3, 3, 0]);
await act("no");
assert.deepEqual((await game()).scores, [3, 3, 1]);
await act("got-easy");
await act("keep");
assert.deepEqual((await game()).scores, [4, 4, 1]);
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
await act("got-easy");
await page.clock.runFor(120_000);
await page.waitForSelector("#screen-summary:not([hidden])");
assert.deepEqual((await game()).scores, [5, 5, 1]);
assert.equal(await page.locator("#summary-shell i").count(), 0, "names are escaped");
await click('[data-action="adjust"][data-index="2"][data-value="1"]');
assert.deepEqual((await game()).scores, [5, 5, 2]);

await click('[data-action="next-turn"]');
await click('[data-action="start-turn"]');
await page.clock.runFor(120_000);
await click('[data-action="buzzer"][data-value="hard"]');
assert.deepEqual((await game()).scores, [5, 8, 5], "Ben and Cy score the buzzer card");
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
await act("hard");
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
for (let i = 0; i < 5; i += 1) await act("hard");
await act("skip");
assert.equal((await game()).coop, 14, "a two-card deck keeps dealing");
await click('[data-action="end-turn"]');
await click('[data-action="end-now"]');
await page.waitForSelector("#screen-results:not([hidden])");

assert.deepEqual(errors, []);
await browser.close();
console.log("Grunt & Guess: all modes play and score correctly.");
