// Solo play: the official two-player game, with the caveman as your partner. Everything works by voice.
// DECK comes from deck.js.
const $ = (id) => document.getElementById(id);
const stage = $('stage'), lineEl = $('line'), youEl = $('you'), hintEl = $('hint'), cardEl = $('card');
const phone = /Mobi|Android|iPhone|iPad/.test(navigator.userAgent);
const big = new URLSearchParams(location.search).has('big'); // the slower, slightly better brain

let muted = false;
try { muted = localStorage.getItem('sws-muted') === '1'; } catch {}

/* ---------- The caveman: one video per mood ---------- */
const CLIPS = { idle: true, think: true, talk: true, happy: false, bonk: false, lose: false }; // value: loops
const videos = {};
for (const [name, loop] of Object.entries(CLIPS)) {
  const v = Object.assign(document.createElement('video'), { src: `clips/${name}.mp4`, loop, preload: 'auto', playsInline: true, muted: true });
  v.addEventListener('ended', () => { if (v === current) mood(base); });
  stage.append(v);
  videos[name] = v;
}
let current = null, base = 'idle', fading = 0;

function mood(name) {
  const v = videos[name];
  if (v === current && !v.ended) return;
  current = v;
  v.currentTime = 0;
  v.muted = muted || !['bonk', 'lose'].includes(name);
  const show = () => {
    if (v !== current) return;
    // Fade the new pose in over the old one, then drop the old one.
    for (const el of stage.children) el.classList.remove('in');
    v.classList.add('in');
    clearTimeout(fading);
    fading = setTimeout(() => {
      for (const el of stage.children) { el.classList.toggle('on', el === v); el.classList.remove('in'); if (el !== v) el.pause?.(); }
    }, 200);
  };
  v.play().then(show, () => { v.muted = true; v.play().then(show, () => {}); });
}
const settle = (name) => { base = name; mood(name); };

/* ---------- The models ---------- */
let worker = null, nextJob = 0;
const jobs = new Map();
function ask(job, data = {}) {
  const asked = performance.now();
  return new Promise((ok, reject) => {
    const id = ++nextJob;
    const resolve = (r) => { console.debug(`[${job}] ${Math.round(performance.now() - asked)} ms`); ok(r); };
    jobs.set(id, { resolve, reject });
    worker.postMessage({ id, job, ...data });
  });
}
const loaded = {}; // which models ended up running, for tests and bug reports
window.caveModels = loaded;

function startWorker() {
  worker = new Worker('brain.js', { type: 'module' });
  let most = 0;
  worker.onmessage = ({ data }) => {
    if (data.type === 'done') {
      const job = jobs.get(data.id);
      jobs.delete(data.id);
      if (job) data.error ? job.reject(new Error(data.error)) : job.resolve(data.result);
    } else if (data.type === 'stage') {
      hintEl.textContent = `waking his ${data.text}…`;
    } else if (data.type === 'progress') {
      most = Math.max(most, data.got);
      hintEl.textContent = `waking… ${(most / 1e9).toFixed(1)} of about ${big ? '5.8' : '3.7'} GB`;
    } else if (data.type === 'model') {
      loaded[data.part] = data.name;
    }
  };
  worker.onerror = (e) => { for (const j of jobs.values()) j.reject(new Error(e.message || 'the model worker stopped')); jobs.clear(); };
}

/* ---------- His voice ---------- */
let audio = null, speaking = 0, sounding = 0, deafUntil = 0, source = null; // sounding: his voice is in the air right now
async function say(text, { face = true } = {}) {
  if (muted || !text) return;
  const token = game.round;
  speaking++;
  try {
    const out = await ask('say', { text });
    if (token !== game.round) return;
    if (!out) { sounding++; try { return await systemSay(text); } finally { sounding--; } }
    const buffer = audio.createBuffer(1, out.audio.length, out.rate);
    buffer.copyToChannel(out.audio, 0);
    source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    const back = base;
    if (face) settle('talk');
    sounding++;
    try { await new Promise((done) => { source.onended = done; source.start(); setTimeout(done, buffer.duration * 1000 + 1500); }); }
    finally { sounding--; deafUntil = performance.now() + 250; }
    if (face && base === 'talk') settle(back);
  } catch (e) { console.warn('voice failed', e); }
  finally { speaking--; }
}
const hush = () => { try { source?.stop(); } catch {} window.speechSynthesis?.cancel(); };
// Only if his own voice could not be downloaded.
function systemSay(text) {
  if (!window.speechSynthesis) return;
  return new Promise((done) => {
    const u = Object.assign(new SpeechSynthesisUtterance(text), { pitch: 0.6, rate: 0.95, onend: done, onerror: done });
    speechSynthesis.speak(u);
    setTimeout(done, 8000);
  });
}

/* ---------- Your voice: cut at each pause, transcribed locally ---------- */
const meterEl = $('meter'), levelEl = $('level'), micEl = $('mic');
const mic = { state: 'off', label: '', inputs: 0, peak: 0, clips: 0, heard: '' };
window.caveMic = mic; // for tests and bug reports
const TROUBLE = {
  asking: 'tap “Allow” on the microphone question by the address bar',
  blocked: 'me can’t hear: mic is blocked. Allow it by the address bar, then click here',
  system: 'me can’t hear: your computer blocks the mic. Mac: System Settings › Privacy › Microphone',
  none: 'me find no microphone. Plug one in and click here, or just type',
  failed: 'the mic would not start. Close other apps using it, then click here',
};
const WORKLET = 'registerProcessor("tap", class extends AudioWorkletProcessor { process(i) { if (i[0][0]) this.port.postMessage(i[0][0].slice()); return true; } });';

let ears = null, stream = null, source16 = null, note = '', noteTimer = 0;
function showMic() {
  meterEl.hidden = mic.state === 'off';
  meterEl.classList.toggle('bad', mic.state in TROUBLE || mic.state === 'silent');
  let text = TROUBLE[mic.state];
  if (mic.state === 'silent') text = `me hear no sound from ${mic.label}. Speak up, check its volume${mic.inputs > 1 ? ', or click to switch mic' : ''}`;
  if (mic.state === 'on') text = note || (state === 'waking' ? 'mic good · me still waking, wait' : `${mic.label}${mic.inputs > 1 ? ' · change' : ''}`);
  if (micEl.textContent !== (text || '')) micEl.textContent = text || '';
}
function micNote(text, ms = 4000) {
  note = text; showMic();
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { note = ''; showMic(); }, ms);
}
function micState(name) { mic.state = name; showMic(); }

// Must be started by a tap, or the browser keeps the audio context asleep.
let opening = 0;
async function openMic(id) {
  const turn = ++opening;
  try { id ??= localStorage.getItem('sws-mic') || undefined; } catch {}
  try {
    if (!ears) {
      ears = new AudioContext({ sampleRate: 16000 });
      const ready = ears.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' })));
      ears.ready = ready.then(() => {
        const node = new AudioWorkletNode(ears, 'tap');
        node.port.onmessage = ({ data }) => hearing(data);
        node.connect(ears.destination); // silent; keeps the node running everywhere
        return node;
      });
    }
    ears.resume();
    const asking = setTimeout(() => { if (turn === opening) micState('asking'); }, 700);
    const want = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    let next;
    try {
      next = await navigator.mediaDevices.getUserMedia({ audio: id ? { ...want, deviceId: { exact: id } } : want })
        .catch((e) => { if (!id || e.name === 'NotAllowedError') throw e; return navigator.mediaDevices.getUserMedia({ audio: want }); });
    } finally { clearTimeout(asking); }
    const node = await ears.ready;
    if (turn !== opening) return next.getTracks().forEach((t) => t.stop());
    stream?.getTracks().forEach((t) => t.stop());
    source16?.disconnect();
    stream = next;
    source16 = ears.createMediaStreamSource(stream);
    source16.connect(node);
    const track = stream.getAudioTracks()[0];
    mic.label = track.label.replace(/\s*\(.*\)$/, '') || 'your mic';
    track.onended = () => openMic('');
    mic.peak = 0; opened = performance.now(); floor = 0.002;
    const all = await navigator.mediaDevices.enumerateDevices();
    mic.inputs = all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications').length;
    micState('on');
  } catch (e) {
    console.warn('no microphone', e);
    if (turn !== opening) return;
    micState(e.name === 'NotAllowedError' || e.name === 'SecurityError' ? (/system/i.test(e.message) ? 'system' : 'blocked') : e.name === 'NotFoundError' ? 'none' : 'failed');
  }
}
micEl.onclick = async () => {
  micEl.blur();
  if (mic.state !== 'on' && mic.state !== 'silent') return openMic('');
  const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications');
  if (inputs.length < 2) return;
  const using = stream.getAudioTracks()[0].getSettings().deviceId;
  let at = inputs.findIndex((d) => d.deviceId === using);
  if (at < 0) at = inputs.findIndex((d) => d.label && stream.getAudioTracks()[0].label.includes(d.label));
  const id = inputs[(at + 1) % inputs.length].deviceId;
  try { localStorage.setItem('sws-mic', id); } catch {}
  openMic(id);
};

const RATE = 16000;
// A sleeping audio context sends nothing at all; any tap or key wakes it.
for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { ears?.resume(); audio?.resume(); });
setInterval(() => { if (mic.state === 'on' && !frame && performance.now() - opened > 7000) micState('silent'); }, 1000);
let floor = 0.002, chunks = [], lead = [], quiet = 0, loud = 0, talking = false, frame = 0, opened = 0, shown = 0;
function forget() { chunks = []; lead = []; if (talking) ear(false); talking = false; }
function finish() {
  const got = chunks, heardFor = loud;
  forget();
  if (heardFor < 12) return; // under a tenth of a second of sound: a click or a knock
  const clip = new Float32Array(got.reduce((n, c) => n + c.length, 0));
  let at = 0, top = 0;
  for (const c of got) { clip.set(c, at); at += c.length; }
  for (const v of clip) top = Math.max(top, Math.abs(v));
  const gain = Math.min(30, 0.9 / (top || 1)); // bring quiet speech up to full size
  for (let i = 0; i < clip.length; i++) clip[i] *= gain;
  mic.clips++;
  heard(clip);
}
function hearing(data) {
  let sum = 0;
  for (const s of data) sum += s * s;
  const level = Math.sqrt(sum / data.length);
  shown = Math.max(level, shown * 0.85);
  mic.peak = Math.max(mic.peak, level);
  if (++frame % 4 === 0) levelEl.style.width = `${Math.max(0, Math.min(100, (20 * Math.log10(shown + 1e-6) + 62) * 2.1))}%`;
  // A live microphone is never this still for this long.
  if (mic.state === 'on' && mic.peak < 0.001 && performance.now() - opened > 7000) micState('silent');
  if (mic.state === 'silent' && level >= 0.001) micState('on');
  if (state !== 'awake') return forget();
  // Deaf while he makes noise, so he never hears himself; but you may shout guesses over his clues.
  const over = game.phase === 'turn' && game.poet === 'him' && !game.locked && sounding;
  if (!over && (sounding || performance.now() < deafUntil || (current && !current.muted && !current.paused && !current.ended))) {
    if (talking) finish(); else lead = []; // keep what you said before he cut in
    if (mic.state === 'on' && note !== 'me talk · wait') micNote('me talk · wait', 900);
    return;
  }
  const on = Math.max(0.004, floor * 3);
  if (!talking) {
    floor = floor * 0.98 + Math.min(level, 0.05) * 0.02;
    lead.push(data);
    if (lead.length > 40) lead.shift(); // 0.32 s kept from before the first sound
    if (level > on) { talking = true; chunks = lead; lead = []; quiet = 0; loud = 1; ear(true); }
    return;
  }
  chunks.push(data);
  if (level > on * 0.7) { quiet = 0; loud++; }
  else quiet += data.length;
  if (chunks.length >= 1000) { floor = level; return finish(); } // eight seconds: a noisy room, or a long talker
  if (quiet >= RATE * 0.6) finish();
}

let beforeEar = null;
function ear(open) {
  if (open) { beforeEar ??= hintEl.textContent; hintEl.textContent = 'me hear you…'; }
  else if (beforeEar !== null) { if (hintEl.textContent === 'me hear you…') hintEl.textContent = restingHint || beforeEar; beforeEar = null; }
}

async function heard(clip) {
  const token = game.round;
  try {
    const text = await ask('hear', { audio: clip });
    mic.heard = text;
    console.debug(`[heard] ${text}`);
    if (!words(text).length) return micNote('me no catch that. Say more loud');
    // A card changed while he was still listening: old clues must not count against the new card.
    if (token !== game.round && !command(text, ['wait', 'pause', 'quit', 'go', 'again', 'resume']) && !heardAny(text, 'go', 'again')) return;
    utterance(text);
  } catch (e) { console.warn('did not catch that', e); micNote('me ear broke on that one. Say again'); }
}

/* ---------- One syllable ---------- */
const SHORT = new Set('i a o you we he she it they me my your our his her the an is am are was be do does go got get had has have with that this then than there here when what who how why yes no not can will want need make made like love hate good bad big small fast slow old new hot cold one two three four five up down fire hour where were more some come done gone give live move use used house horse place face nice time life cave ride side home'.split(' '));
let syllable = null;
import('https://esm.sh/syllable@5.0.1').then((m) => { syllable = m.syllable; }).catch(() => {});
function oneSyllable(word) {
  if (SHORT.has(word)) return true;
  if (syllable) return syllable(word) <= 1;
  if (word.length <= 3) return true;
  const m = word.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '').match(/[aeiouy]+/g);
  return !m || m.length === 1;
}
const words = (text) => text.toLowerCase().replace(/[^a-z'’\s-]/g, ' ').replace(/’/g, "'").split(/[\s-]+/).map((w) => w.replace(/^'+|'+$/g, '')).filter(Boolean);
const bare = (text) => text.toLowerCase().replace(/[^a-z]/g, '');
const FILLERS = new Set(['um', 'uh', 'umm', 'uhh', 'erm', 'hmm', 'mm', 'mhm', 'okay', 'ah', 'oh', 'eh']);
const forms = (w) => [w, `${w}s`, `${w}es`, `${w}ed`, `${w}ing`, `${w}er`, `${w}y`];

// "You can't say any word, part of any word, or any form of a word on the card", until a guesser has said it.
function banned(word, card, freed) {
  return words(`${card.word} ${card.phrase}`).some((part) => !freed.has(part) && (
    forms(part).includes(word) ||
    (word.length >= 3 && part.length - word.length >= 3 && (part.startsWith(word) || part.endsWith(word))) ||
    (part.length >= 4 && word.startsWith(part))));
}

// Once a guesser has said a word on the card, the Poet may say it too.
function free(text) {
  const said = words(text);
  for (const part of words(`${game.card.word} ${game.card.phrase}`)) if (said.includes(part)) game.freed.add(part);
}

/* ---------- Spoken commands: only when they are all you said ---------- */
const COMMANDS = {
  go: ['go', 'ok go', 'okay go', 'go go', 'lets go', 'start', 'ready', 'play', 'next', 'start game', 'next turn'],
  again: ['again', 'play again', 'new game'],
  quick: ['quick game', 'short game'],
  pause: ['stop', 'pause', 'hold on', 'stop game', 'pause game'],
  quit: ['quit', 'end game', 'quit game'],
  resume: ['go', 'resume', 'play', 'go on', 'ok go', 'lets go', 'start'],
  skip: ['skip', 'skip it', 'skip card', 'skip this one', 'pass'],
  keep: ['keep', 'keep it', 'bank', 'bank it', 'take it', 'take the point', 'keep the point'],
  repeat: ['repeat', 'again', 'say again', 'say that again', 'what', 'one more time'],
  wait: ['wait', 'wait wait', 'no wait', 'challenge'],
};
// The transcriber pads a lone word ("go" comes back as "Here we go."), so padding is ignored.
const PADDING = new Set(['um', 'uh', 'hmm', 'ok', 'okay', 'here', 'we', 'now', 'and', 'then', 'so', 'please']);
function command(text, names) {
  const said = words(text).map(bare);
  const all = said.join(' '), core = said.filter((w) => !PADDING.has(w)).join(' ');
  return names.find((name) => COMMANDS[name].includes(all) || COMMANDS[name].includes(core));
}
// Between turns and while paused no clue is at stake, so one of these anywhere in a short line is enough.
const heardAny = (text, ...keys) => words(text).length <= 5 && words(text).some((w) => keys.includes(w));

/* ---------- The game, by the official two-player rules ---------- */
const TURN_SECONDS = 90;
const game = { phase: 'idle', paused: false, locked: false, turn: 0, turns: 6, poet: 'you', card: null, held: false, freed: new Set(), clues: [], tried: [], his: [], lastClues: '', one: 0, three: 0, oops: 0, turnStart: 0, left: TURN_SECONDS, thinking: false, round: 0, quiet: 0, undo: null };
window.caveGame = game; // for tests
let deck = [];
const score = () => game.one + 3 * game.three - game.oops;

function draw() {
  if (!deck.length) deck = [...DECK].sort(() => Math.random() - 0.5);
  return deck.pop();
}

function renderCard(mark = '') {
  const { card, held, poet } = game;
  const open = poet === 'you' || mark;
  const word = open || held ? card.word : '?';
  const phrase = open ? card.phrase : held ? `? ${card.word} ?` : '?';
  cardEl.className = `${held ? 'held ' : ''}${mark}`;
  cardEl.innerHTML = `<span class="row one"><i>1</i><b>${word}</b></span><span class="row three"><i>3</i><b>${phrase}</b></span>`;
  cardEl.hidden = false;
}
function showScore() {
  $('score').textContent = game.phase === 'idle' ? '' : `${score()} pts`;
  $('tally').textContent = game.phase === 'idle' ? '' : `1s ${game.one} · 3s ${game.three} · oops ${game.oops}`;
}
function showClock() {
  const on = game.phase === 'turn';
  $('clock').style.visibility = game.phase === 'idle' ? 'hidden' : 'visible';
  $('turn').textContent = game.phase === 'done' ? 'game over' : `turn ${game.turn + 1} of ${game.turns} · ${game.poet === 'you' ? 'you talk' : 'he talks'}`;
  $('time').textContent = on ? Math.max(0, Math.ceil(game.left)) : TURN_SECONDS;
  $('sand').style.width = `${on ? Math.max(0, game.left / TURN_SECONDS) * 100 : 100}%`;
  $('clock').classList.toggle('low', on && game.left <= 10);
}
function hint() {
  let text = '';
  if (game.paused) text = 'say “go” to play on · “quit” to end';
  else if (game.phase === 'ready') text = game.turn ? 'say “go” when you are ready' : 'say “go” · or “quick game” for one turn each';
  else if (game.phase === 'done') text = 'say “play again”';
  else if (game.phase === 'turn' && game.poet === 'you') text = game.held ? 'say “keep it” to bank 1, or go on for 3 · “stop”' : 'one-syllable words · say “skip” or “stop”';
  else if (game.phase === 'turn') text = `shout your guesses · say “repeat”${game.held ? ', “keep it”' : ', “skip”'} or “stop”`;
  restingHint = text;
  if (hintEl.textContent !== 'me hear you…') hintEl.textContent = text;
}
let restingHint = '';
function tell(big, small = '') { lineEl.textContent = big; youEl.innerHTML = small; }

// Between turns: say who is next and wait for "go".
function ready() {
  Object.assign(game, { phase: 'ready', paused: false, locked: true, held: false, thinking: false, undo: null });
  game.round++;
  game.poet = game.turn % 2 ? 'him' : 'you';
  cardEl.hidden = true;
  settle('idle');
  showClock(); showScore(); hint();
}

function begin(turns = 6) {
  Object.assign(game, { turn: 0, turns, one: 0, three: 0, oops: 0 });
  deck = [];
  ready();
  tell('You talk. Me guess. Say “go”!');
  say('You talk first. Say go!');
}

function startTurn() {
  Object.assign(game, { phase: 'turn', left: TURN_SECONDS, turnStart: score(), his: [], lastClues: '' });
  nextCard();
}

function nextCard() {
  if (game.phase !== 'turn') return;
  game.round++;
  Object.assign(game, { card: draw(), held: false, freed: new Set(), clues: [], tried: [], guessedAt: '', locked: false, thinking: false, quiet: performance.now(), lastClues: '' });
  typed = '';
  settle('idle');
  renderCard(); showClock(); showScore(); hint();
  if (game.poet === 'you') tell('You talk. Me guess.');
  else { tell('Hmm…'); giveClues(); }
}

// Finish with this card: show it, then draw the next one.
function done(mark, big, pause = 1800) {
  hush();
  game.locked = true;
  renderCard(mark);
  tell(big);
  showScore(); hint();
  const round = ++game.round;
  setTimeout(() => { if (game.round === round) nextCard(); }, pause);
}

function gotWord() {
  hush();
  game.held = true;
  game.freed.add(game.card.word);
  game.round++; // thoughts about the old target are stale now
  Object.assign(game, { thinking: false, clues: [], tried: [], guessedAt: '', quiet: performance.now() });
  renderCard(); hint();
  mood('happy');
  if (game.poet === 'you') { tell(`Yes! “${game.card.word}”! Now the three!`); say('Yes! Now go for three!', { face: false }); }
  else { tell(`Yes! “${game.card.word}”! Now for three…`); giveClues(); }
}
function gotPhrase() {
  game.three++;
  mood('happy');
  done('got3', `Yes! “${game.card.phrase}”! +3`);
}
function bank() {
  game.one++;
  mood('happy');
  done('got1', 'Me keep one point. +1', 1400);
}
function skip() {
  if (game.held) return bank(); // a skip costs a point only before the card has earned one
  game.oops++;
  done('oops', 'Skip! −1', 1500);
}
// A broken rule: the card and anything it had earned are gone.
function bonk(why) {
  const undo = { card: game.card, held: game.held, freed: new Set(game.freed), clues: [...game.clues], until: performance.now() + 6000, turn: game.turn };
  game.oops++;
  mood('bonk');
  done('oops', `NO! ${why} −1`, 3000);
  game.undo = undo;
  hintEl.textContent = restingHint = 'not fair? say “wait!”';
}
function challenge() {
  const u = game.undo;
  if (!u || performance.now() > u.until || game.phase !== 'turn' || u.turn !== game.turn) return false;
  game.undo = null;
  hush();
  game.oops--;
  if (game.card !== u.card) deck.push(game.card);
  game.round++;
  Object.assign(game, { card: u.card, held: u.held, freed: u.freed, clues: u.clues, tried: [], guessedAt: '', locked: false, thinking: false });
  settle('idle');
  renderCard(); showScore(); hint();
  tell('Fine. No bonk. Go on.');
  return true;
}

function endTurn() {
  if (game.held && !game.locked) game.one++; // a point already earned on the card in hand counts
  game.held = false;
  hush();
  beep();
  const got = score() - game.turnStart;
  game.turn++;
  if (game.turn >= game.turns) return gameOver();
  ready();
  const you = game.poet === 'you';
  tell(`Time! ${got} point${Math.abs(got) === 1 ? '' : 's'}. ${you ? 'You talk next.' : 'Me talk next. You guess.'}`);
  say(`Time! ${you ? 'You talk. Say go.' : 'Me talk. Say go.'}`);
}

// The official bands are for three turns each; a quick game is scaled to match.
function gameOver() {
  Object.assign(game, { phase: 'done', locked: true });
  game.round++;
  const total = score(), full = total * 6 / game.turns;
  const rank = full <= 10 ? 'Tribe eat rocks.' : full <= 30 ? 'Tribe can grunt.' : full <= 49 ? 'Tribe has fire!' : 'Tribe writes on walls!';
  cardEl.className = 'total';
  cardEl.innerHTML = `<span class="row"><b>${total} point${Math.abs(total) === 1 ? '' : 's'}</b></span><span class="row"><small>${game.one} × 1 · ${game.three} × 3 · ${game.oops} oops</small></span>`;
  cardEl.hidden = false;
  settle('idle'); mood('happy');
  showClock(); showScore(); hint();
  tell(rank);
  say(`Done! ${total} point${Math.abs(total) === 1 ? '' : 's'}. ${rank}`, { face: false });
}

function beep() {
  if (!audio || muted) return;
  const tone = audio.createOscillator(), vol = audio.createGain();
  tone.frequency.value = 520;
  vol.gain.setValueAtTime(0.15, audio.currentTime);
  vol.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.5);
  tone.connect(vol).connect(audio.destination);
  tone.start(); tone.stop(audio.currentTime + 0.5);
}

// Does a guess name the phrase, or the word?
function match(guess) {
  const all = words(guess), joined = bare(guess);
  if (joined.includes(bare(game.card.phrase))) return 'phrase';
  if (!game.held && all.some((w) => [game.card.word, `${game.card.word}s`, `${game.card.word}es`].includes(w))) return 'word';
  return null;
}

// You are the Poet.
function clue(text) {
  if (/\b(rhymes? with|sounds? like)\b/i.test(text)) return bonk('No “sounds like”.');
  const mine = [];
  for (const word of words(text)) {
    if (FILLERS.has(word)) continue;
    const free = game.freed.has(word);
    if (!free && banned(word, game.card, game.freed)) return bonk(`No say “${word}”.`);
    if (word.length === 1 && !'aio'.includes(word)) return bonk('No letters.');
    if (!free && !oneSyllable(word)) return bonk(`“${word}” too big.`);
    mine.push(word);
  }
  if (!mine.length) return;
  game.clues.push(...mine);
  youEl.textContent = `you: ${game.clues.slice(-12).join(' ')}`;
  guess();
}

async function guess() {
  if (game.thinking || game.locked || game.phase !== 'turn' || game.poet !== 'you' || game.clues.length < 2) return;
  const sig = game.clues.join(' ');
  if (sig === game.guessedAt) return;
  game.guessedAt = sig;
  game.thinking = true;
  const round = game.round;
  if (current !== videos.bonk && current !== videos.happy) settle('think');
  try {
    const goal = game.held
      ? `The secret is now a longer well-known phrase of two words that contains the word "${game.card.word}". Guess the whole phrase.`
      : 'The secret is one simple everyday word.';
    const wrong = game.tried.length ? ` Already-wrong guesses (do NOT repeat them): ${game.tried.slice(-8).join(', ')}.` : '';
    const reply = await ask('think', {
      max: 180, stop: '</guess>',
      messages: [
        { role: 'system', content: 'Game: "Poetry for Neanderthals". Your teammate gives one-syllable clues and you guess the secret.\nReply format, exactly:\n<think>list 2-3 candidates, pick the most concrete one matching the clues</think><guess>answer</guess>\nLowercase. Clues are speech-to-text: ignore filler.' },
        { role: 'user', content: `${goal}\nClues so far: "${sig}".${wrong}` },
      ],
    });
    if (round !== game.round) return;
    const found = reply.match(/<guess>\s*([a-z' -]+)/i);
    const answer = (found ? found[1] : reply.replace(/<think>[\s\S]*?(<\/think>|$)/i, ' ').replace(/<[^>]*>/g, ' ')).trim().toLowerCase().slice(0, 40);
    if (!answer) return;
    const hit = match(answer);
    free(answer);
    if (hit) return hit === 'phrase' ? gotPhrase() : gotWord();
    lineEl.textContent = `Me think… ${answer}?`;
    game.tried.push(answer);
    await say(`${answer}?`);
  } catch (e) { broken(e); }
  finally {
    if (round === game.round) {
      game.thinking = false;
      if (base === 'think') settle('idle');
      guess(); // words that arrived while he was thinking
    }
  }
}

// He is the Poet. He keeps talking until you get it, as a person would.
async function giveClues() {
  if (game.thinking || game.locked || game.phase !== 'turn' || game.poet !== 'him') return;
  game.thinking = true;
  const round = game.round;
  if (current !== videos.happy) settle('think');
  try {
    const { card, held, freed, clues, tried } = game;
    const target = held ? card.phrase : card.word;
    const reply = await ask('think', {
      max: 90, stop: '</clues>',
      messages: [
        { role: 'system', content: 'You are a caveman giving clues so your teammate guesses a secret. Talk in short simple sentences made ONLY of one-syllable words. Never say the secret or any part of it.\nReply EXACTLY:\n<clues>sentence. sentence.</clues>\nExample for the secret "ocean": <clues>Big wet blue place. Fish swim in it.</clues>' },
        { role: 'user', content: `${held ? `Your teammate already guessed "${card.word}", so you may say "${card.word}". Now make them guess the phrase "${card.phrase}".` : `The secret is "${card.word}".`}${clues.length ? ` You already said: "${clues.join(' ')}". Say something NEW.` : ''}${tried.length ? ` Wrong guesses so far: ${tried.slice(-6).join(', ')}.` : ''}` },
      ],
    });
    if (round !== game.round) return;
    // He plays fair: words that would break a rule never leave his mouth.
    const sentences = reply.replace(/<[^>]*>/g, ' ').split(/[.!?\n]+/)
      .map((s) => words(s).filter((w) => freed.has(w) || (oneSyllable(w) && !banned(w, card, freed))))
      .filter((s) => s.length > 1).slice(0, 2);
    if (!sentences.length) {
      if (!clues.length) { deck.unshift(card); game.thinking = false; return done('', 'Me have no words. New card.', 1200); } // costs nothing
      return;
    }
    game.clues.push(...sentences.flat());
    const line = sentences.map((s) => s.join(' ')).join('. ') + '.';
    game.lastClues = line;
    lineEl.textContent = line;
    youEl.textContent = '';
    console.debug(`[clue] ${target}: ${line}`);
    game.thinking = false;
    await sayOverGuesses(line);
  } catch (e) { broken(e); }
  finally {
    if (round === game.round) {
      game.thinking = false;
      game.quiet = performance.now();
      if (base === 'think') settle('idle');
    }
  }
}
// While he gives clues you may shout over him, so keep listening and remember his words to drop any echo.
let echoUntil = 0;
async function sayOverGuesses(line) {
  game.his = words(line);
  await say(line);
  echoUntil = performance.now() + 1200;
}

function guessed(text) {
  let said = text;
  if (sounding || performance.now() < echoUntil) said = words(text).filter((w) => !game.his.includes(w)).join(' ');
  if (!words(said).length) return;
  game.quiet = performance.now();
  const hit = match(said);
  free(said);
  if (hit) return hit === 'phrase' ? gotPhrase() : gotWord();
  if (sounding) return;
  const wrong = words(said).join(' ').slice(0, 40);
  game.tried.push(wrong);
  youEl.textContent = `you: ${wrong}? no.`;
}

// Everything you say or type comes through here.
function utterance(text) {
  if (!words(text).length) return;
  if (game.paused) {
    const c = command(text, ['resume', 'quit']) || (heardAny(text, 'go', 'resume') && 'resume');
    if (c === 'resume') return pause(false);
    if (c === 'quit') { game.paused = false; return gameOver(); }
    return;
  }
  if (game.phase === 'ready') {
    const c = command(text, ['quick', 'quit', 'go']) || (heardAny(text, 'go', 'start', 'ready') && 'go');
    if (c === 'go') return startTurn();
    if (c === 'quick' && game.turn === 0) { game.turns = 2; showClock(); return startTurn(); }
    if (c === 'quit') return gameOver();
    return;
  }
  if (game.phase === 'done' || game.phase === 'idle') {
    const c = command(text, ['quick', 'again', 'go']) || (heardAny(text, 'again', 'go', 'start') && 'go');
    if (c) begin(c === 'quick' ? 2 : 6);
    return;
  }
  if (command(text, ['wait']) && challenge()) return;
  const c = command(text, ['pause', 'quit']);
  if (c === 'pause') return pause(true);
  if (c === 'quit') return gameOver();
  if (game.locked) return;
  const play = command(text, ['skip', ...(game.held ? ['keep'] : []), ...(game.poet === 'him' || game.tried.length ? ['repeat'] : [])]);
  if (play === 'skip') return skip();
  if (play === 'keep') return bank();
  if (play === 'repeat') {
    const line = game.poet === 'him' ? game.lastClues : `${game.tried.at(-1)}?`;
    if (!line) return;
    lineEl.textContent = line;
    game.quiet = performance.now();
    return game.poet === 'him' ? sayOverGuesses(line) : say(line);
  }
  if (game.poet === 'you') clue(text);
  else guessed(text);
}

function pause(on) {
  game.paused = on;
  hush();
  lineEl.textContent = on ? 'Me wait.' : 'Go!';
  game.quiet = performance.now();
  hint();
}

/* ---------- Clock and taps ---------- */
let last = performance.now();
setInterval(() => {
  const now = performance.now(), passed = (now - last) / 1000;
  last = now;
  if (game.phase !== 'turn' || game.paused) return;
  game.left -= passed; // like a sand timer: it does not wait for anyone
  showClock();
  if (game.left <= 0) return endTurn();
  // Silence while he is Poet: he says more.
  if (game.poet === 'him' && !game.locked && !game.thinking && !speaking && !talking && now - game.quiet > 6000) giveClues();
}, 200);

function broken(e) {
  console.error(e);
  hintEl.textContent = 'something broke · reload the page';
}

let state = 'asleep';
async function tapCaveman() {
  if (state === 'waking') return;
  if (state === 'awake') {
    if (game.paused) return pause(false);
    if (game.phase === 'ready') return startTurn();
    if (game.phase === 'turn') return pause(true);
    return begin();
  }
  audio ||= new AudioContext();
  audio.resume();
  ears?.resume();
  mood('talk');
  if (phone || !navigator.gpu) {
    lineEl.textContent = phone ? 'My brain too big for phone.' : 'Me need Chrome on a computer.';
    hintEl.textContent = phone ? 'me can’t hear you on a phone: solo needs a computer · play with friends works here ↓' : 'me can’t hear you in this browser: use Chrome or Dia on a computer';
    return;
  }
  state = 'waking';
  settle('think');
  lineEl.textContent = 'Me wake up…';
  hintEl.textContent = 'the first time is a big download';
  openMic(); // asked now, while your tap still counts; the download carries on either way
  try {
    navigator.storage?.persist?.();
    startWorker();
    await ask('load', { big });
    settle('idle');
    state = 'awake';
    opened = performance.now(); // quiet while the models loaded says nothing about the mic
    showMic();
    begin();
  } catch (e) {
    state = 'asleep';
    worker?.terminate();
    console.error(e);
    settle('idle');
    lineEl.textContent = 'Me no wake. Tap to try more.';
    hintEl.textContent = 'the download or your graphics chip failed · check the internet, then tap him';
  }
}
stage.onclick = tapCaveman;
cardEl.onclick = (e) => {
  cardEl.blur();
  if (game.phase !== 'turn' || game.paused || game.locked) return;
  if (game.held && e.target.closest('.one')) bank();
  else if (!game.held) skip();
};

// Typing works as speaking does, for noisy rooms and computers with no microphone.
let typed = '';
addEventListener('keydown', (e) => {
  if (state !== 'awake' || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Enter') { e.preventDefault(); const t = typed; typed = ''; hintEl.textContent = restingHint; if (t) utterance(t); }
  else if (e.key === 'Backspace') { typed = typed.slice(0, -1); hintEl.textContent = typed || restingHint; }
  else if (e.key.length === 1 && /[a-z' -]/i.test(e.key)) { e.preventDefault(); typed += e.key; hintEl.textContent = typed; }
});

const muteButton = $('mute');
const showMute = () => { muteButton.textContent = muted ? 'sound off' : 'sound on'; };
muteButton.onclick = () => {
  muted = !muted;
  try { localStorage.setItem('sws-muted', muted ? '1' : '0'); } catch {}
  if (muted) { hush(); if (current) current.muted = true; }
  showMute();
};
showMute();
if (phone) hintEl.textContent = 'solo needs a computer · friends can play on phones';
