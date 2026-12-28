// Solo play: you and the caveman take turns giving one-syllable clues.
// CARDS comes from party/cards.js.
const $ = (id) => document.getElementById(id);
const stage = $('stage'), lineEl = $('line'), hintEl = $('hint'), cardEl = $('card');
const GAME_SECONDS = 90;
const phone = /Mobi|Android|iPhone|iPad/.test(navigator.userAgent);
const big = new URLSearchParams(location.search).has('big'); // the slower, slightly better brain

let muted = false;
try { muted = localStorage.getItem('sws-muted') === '1'; } catch {}

/* ---------- The caveman: one video per mood ---------- */
const CLIPS = { idle: true, think: true, talk: true, happy: false, greet: false, bonk: false, lose: false }; // value: loops
const videos = {};
for (const [name, loop] of Object.entries(CLIPS)) {
  const v = Object.assign(document.createElement('video'), { src: `clips/${name}.mp4`, loop, preload: 'auto', playsInline: true, muted: true });
  v.addEventListener('ended', () => { if (v === current) mood(base); });
  stage.append(v);
  videos[name] = v;
}
let current = null, base = 'idle';

function mood(name) {
  const v = videos[name];
  if (v === current && !v.ended) return;
  current = v;
  v.currentTime = 0;
  v.muted = muted || !['greet', 'bonk', 'lose'].includes(name);
  const show = () => {
    if (v !== current) return;
    for (const el of stage.children) { el.classList.toggle('on', el === v); if (el !== v && el.pause) el.pause(); }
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
  let part = '';
  worker.onmessage = ({ data }) => {
    if (data.type === 'done') {
      const job = jobs.get(data.id);
      jobs.delete(data.id);
      if (job) data.error ? job.reject(new Error(data.error)) : job.resolve(data.result);
    } else if (data.type === 'stage') {
      part = data.text;
      hintEl.textContent = `waking his ${part}…`;
    } else if (data.type === 'progress') {
      hintEl.textContent = `waking his ${part}… ${(data.got / 1e9).toFixed(2)} of ${(data.all / 1e9).toFixed(2)} GB`;
    } else if (data.type === 'model') {
      loaded[data.part] = data.name;
    }
  };
  worker.onerror = (e) => { for (const j of jobs.values()) j.reject(new Error(e.message || 'the model worker stopped')); jobs.clear(); };
}

/* ---------- His voice ---------- */
let audio = null, speaking = 0, source = null;
async function say(text) {
  if (muted || !text) return;
  const token = game.round;
  speaking++;
  try {
    const out = await ask('say', { text });
    if (token !== game.round) return;
    if (!out) return await systemSay(text);
    const buffer = audio.createBuffer(1, out.audio.length, out.rate);
    buffer.copyToChannel(out.audio, 0);
    source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    const back = base;
    settle('talk');
    await new Promise((done) => { source.onended = done; source.start(); });
    if (base === 'talk') settle(back);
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
async function listen() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const ctx = new AudioContext({ sampleRate: 16000 });
  const tap = 'registerProcessor("tap", class extends AudioWorkletProcessor { process(i) { if (i[0][0]) this.port.postMessage(i[0][0].slice()); return true; } });';
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([tap], { type: 'text/javascript' })));
  const node = new AudioWorkletNode(ctx, 'tap');
  ctx.createMediaStreamSource(stream).connect(node);
  let floor = 0.005, chunks = [], lead = [], quiet = 0, talking = false;
  node.port.onmessage = ({ data }) => {
    // Deaf while he makes noise, so he never hears himself.
    if (speaking || (current && !current.muted) || !game.running || game.paused) { chunks = []; lead = []; talking = false; return; }
    let sum = 0;
    for (const s of data) sum += s * s;
    const level = Math.sqrt(sum / data.length);
    const loud = level > Math.max(0.012, floor * 3);
    if (!talking) {
      floor = floor * 0.98 + Math.min(level, 0.05) * 0.02;
      lead.push(data);
      if (lead.length > 40) lead.shift(); // 0.32 s kept from before the first sound
      if (loud) { talking = true; chunks = lead; lead = []; quiet = 0; }
      return;
    }
    chunks.push(data);
    quiet = loud ? 0 : quiet + data.length;
    if (quiet < 16000 * 0.6 && chunks.length < 1000) return;
    const clip = new Float32Array(chunks.length * data.length);
    chunks.forEach((c, i) => clip.set(c, i * data.length));
    chunks = []; talking = false;
    heard(clip);
  };
}

async function heard(clip) {
  const token = game.round;
  try {
    const text = await ask('hear', { audio: clip });
    if (token === game.round) utterance(text);
  } catch (e) { console.warn('did not catch that', e); }
}

/* ---------- One syllable ---------- */
const SHORT = new Set('i you we he she it they me my your our his her the a an is am are was be do does go got get had has have with that this then than there here when what who how why yes no not can will want need make made like love hate good bad big small fast slow old new hot cold one two three four five up down'.split(' '));
let syllable = null;
import('https://esm.sh/syllable@5.0.1').then((m) => { syllable = m.syllable; }).catch(() => {});
function oneSyllable(word) {
  if (word.length <= 3 || SHORT.has(word)) return true;
  if (syllable) return syllable(word) <= 1;
  const m = word.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '').match(/[aeiouy]+/g);
  return !m || m.length === 1;
}
const words = (text) => text.toLowerCase().replace(/[^a-z'\s-]/g, ' ').split(/[\s-]+/).filter(Boolean);
const bare = (text) => text.toLowerCase().replace(/[^a-z]/g, '');

/* ---------- The game ---------- */
const game = { round: 0, running: false, paused: false, giver: 'me', card: null, clues: [], tried: [], said: [], score: 0, left: GAME_SECONDS, thinking: false, guessedAt: '' };
window.caveGame = game; // for tests
let deck = [];

function draw() {
  if (!deck.length) deck = [...CARDS].sort(() => Math.random() - 0.5);
  const c = deck.pop();
  return { top: c.easy.toLowerCase(), bottom: c.hard.toLowerCase() };
}

function match(guess) {
  const g = bare(guess), said = words(guess);
  for (const [tier, pts] of [['bottom', 3], ['top', 1]]) {
    const t = game.card[tier];
    if (g.includes(bare(t)) || (!t.includes(' ') && said.some((w) => w === t || w === t + 's'))) return { word: t, pts };
  }
  return null;
}

function showScore() { $('score').textContent = game.running ? `${game.score}` : ''; }

function nextRound() {
  if (!game.running) return;
  game.round++;
  hush();
  Object.assign(game, { giver: game.giver === 'me' ? 'him' : 'me', card: draw(), clues: [], tried: [], said: [], guessedAt: '', thinking: false });
  typed = '';
  settle('idle');
  if (game.giver === 'me') {
    cardEl.innerHTML = `<b>${game.card.top}</b><span>or for 3: ${game.card.bottom}</span>`;
    lineEl.textContent = 'You talk. Me guess.';
    hintEl.textContent = 'one-syllable words only · tap the word to skip';
  } else {
    cardEl.innerHTML = '<b>?</b><span>he has the card</span>';
    hintEl.textContent = 'say your guess, or type it and press Enter';
    giveClues();
  }
}

async function correct(found) {
  const round = ++game.round; // stale answers for this card are dropped from here
  hush();
  game.score += found.pts;
  showScore();
  cardEl.innerHTML = `<b>${found.word}</b><span>+${found.pts}</span>`;
  lineEl.textContent = 'Yes! Good!';
  settle('idle');
  mood('happy');
  setTimeout(() => { if (game.round === round) nextRound(); }, 1900);
}

function lose(reason) {
  const round = ++game.round;
  hush();
  cardEl.innerHTML = `<b class="got">${game.card.top}</b><span>${game.card.bottom}</span>`;
  lineEl.textContent = reason;
  settle('idle');
  mood('lose');
  setTimeout(() => { if (game.round === round) nextRound(); }, 3200);
}

// You give clues; he guesses once he has two good words.
function clue(text) {
  const banned = words(`${game.card.top} ${game.card.bottom}`);
  let broke = null;
  for (const word of words(text)) {
    if (banned.includes(word)) { lineEl.textContent = word; return lose(`No say “${word}”!`); }
    const ok = oneSyllable(word);
    game.said.push(ok ? word : `<span class="bad">${word}</span>`);
    if (ok) game.clues.push(word);
    else broke = word;
  }
  lineEl.innerHTML = game.said.slice(-14).join(' ');
  if (broke) {
    game.score -= 0.5;
    showScore();
    hintEl.textContent = `BONK. “${broke}” is too big.`;
    mood('bonk');
  }
  guess();
}

async function guess() {
  if (game.thinking || game.giver !== 'me' || game.clues.length < 2) return;
  const sig = game.clues.join(' ');
  if (sig === game.guessedAt) return;
  game.guessedAt = sig;
  game.thinking = true;
  const round = game.round;
  if (current !== videos.bonk) settle('think');
  try {
    const wrong = game.tried.length ? ` Already-wrong guesses (do NOT repeat them): ${game.tried.join(', ')}.` : '';
    const reply = await ask('think', {
      max: 180, stop: '</guess>',
      messages: [
        { role: 'system', content: `Game: "Poetry for Neanderthals". Teammate gives one-syllable clues, you guess the secret word or short phrase (it can be any word, often with several syllables).\nReply format, exactly:\n<think>list 2-3 candidates, pick the most concrete one matching the strongest clue</think><guess>word</guess>\nLowercase, never a clue word. Clues are speech-to-text: ignore filler. Pick the obvious concrete thing.` },
        { role: 'user', content: `Clues so far: "${sig}".${wrong}` },
      ],
    });
    if (round !== game.round) return;
    const found = reply.match(/<guess>\s*([a-z' ]+)/i);
    const answer = (found ? found[1] : reply.replace(/<think>[\s\S]*?(<\/think>|$)/i, ' ').replace(/<[^>]*>/g, ' ')).trim().toLowerCase().slice(0, 40);
    if (!answer) return;
    lineEl.textContent = `Me think… ${answer}?`;
    const hit = match(answer);
    if (hit) { say(`Me think, ${hit.word}!`); return correct(hit); }
    game.tried.push(answer);
    game.said = [];
    await say(`Me think, ${answer}?`);
  } catch (e) { broken(e); }
  finally {
    game.thinking = false;
    if (round === game.round) {
      if (base === 'think') settle('idle');
      guess(); // words that arrived while he was thinking
    }
  }
}

// He gives clues; you guess.
async function giveClues(wrongGuess) {
  if (game.thinking) return;
  game.thinking = true;
  const round = game.round;
  settle('think');
  if (!wrongGuess) lineEl.textContent = 'Hmm…';
  try {
    const card = `Card:\n- Top (1 pt): "${game.card.top}"\n- Bottom (3 pts): "${game.card.bottom}"`;
    const reply = await ask('think', {
      max: 80, stop: '</clues>',
      messages: [
        { role: 'system', content: 'You are the cluer. You see TWO secret words on a card and give clue words so your teammate guesses one of them.\nEvery clue word MUST be ONE SYLLABLE. NEVER say either secret word or any word inside them. Don\'t repeat clues.\nReply EXACTLY:\n<clues>word word word word</clues>\nwith 4 to 8 words.' },
        { role: 'user', content: wrongGuess ? `${card}\nClues you already gave: "${game.clues.join(' ')}"\nThey guessed (WRONG): "${wrongGuess}"\nGive 4-8 NEW one-syllable clues.` : `${card}\nGive your one-syllable clues now.` },
      ],
    });
    if (round !== game.round) return;
    const banned = words(`${game.card.top} ${game.card.bottom}`);
    // He plays fair: drop anything that would break the rules before you see it.
    const fresh = words(reply.replace(/<[^>]*>/g, ' ')).filter((w) => oneSyllable(w) && !banned.some((b) => b.length > 2 ? w.includes(b) : w === b) && !game.clues.includes(w)).slice(0, 8);
    game.clues.push(...fresh);
    if (!game.clues.length) return lose('Me no have words.');
    lineEl.textContent = game.clues.slice(-10).join(' · ');
    game.thinking = false;
    await say((fresh.length ? fresh : game.clues).join('. ') + '.');
  } catch (e) { broken(e); }
  finally {
    game.thinking = false;
    if (round === game.round && base === 'think') settle('idle');
  }
}

function utterance(text) {
  if (!game.running || game.paused || !words(text).length) return;
  if (game.giver === 'me') return clue(text);
  const found = match(text);
  if (found) return correct(found);
  const wrong = words(text).join(' ').slice(0, 40);
  hintEl.textContent = `not “${wrong}”`;
  giveClues(wrong);
}

/* ---------- Clock and taps ---------- */
let last = 0;
setInterval(() => {
  const now = performance.now(), passed = (now - last) / 1000;
  last = now;
  // The clock stops while he thinks or talks, and between cards.
  if (!game.running || game.paused || game.thinking || speaking) return;
  game.left -= passed;
  $('time').textContent = Math.max(0, Math.ceil(game.left));
  if (game.left <= 0) end();
}, 200);

function end() {
  game.running = false;
  game.round++;
  hush();
  cardEl.innerHTML = `<b>${game.score}</b><span>points</span>`;
  lineEl.textContent = 'Time done. Tap me, we play more.';
  hintEl.textContent = '';
  $('time').textContent = $('score').textContent = '';
  settle('idle');
  mood('lose');
}

function begin() {
  Object.assign(game, { running: true, paused: false, giver: 'him', score: 0, left: GAME_SECONDS });
  showScore();
  nextRound(); // flips to you giving the first clue
}

function broken(e) {
  console.error(e);
  hintEl.textContent = `something broke: ${e.message.slice(0, 120)}`;
}

let state = 'asleep';
async function tapCaveman() {
  if (state === 'waking') return;
  if (state === 'awake') {
    if (!game.running) return begin();
    game.paused = !game.paused;
    hush();
    lineEl.textContent = game.paused ? 'Me wait. Tap me.' : 'Go!';
    return;
  }
  audio ||= new AudioContext();
  audio.resume();
  mood('greet');
  if (phone || !navigator.gpu) {
    lineEl.textContent = phone ? 'My brain too big for phone.' : 'Me need Chrome on a computer.';
    hintEl.textContent = 'play with friends works here ↓';
    return;
  }
  state = 'waking';
  lineEl.textContent = 'Me wake up…';
  try {
    navigator.storage?.persist?.();
    startWorker();
    await ask('load', { big });
    hintEl.textContent = 'allow the microphone, or just type';
    try { await listen(); } catch (e) { console.warn('no microphone', e); }
    state = 'awake';
    lineEl.textContent = 'Me up! Tap me, we play.';
    hintEl.textContent = 'you give one-syllable clues, then he does';
    say('Me up! We play!');
  } catch (e) {
    state = 'asleep';
    worker?.terminate();
    lineEl.textContent = 'Me no wake. Tap to try more.';
    broken(e);
  }
}
stage.onclick = tapCaveman;
cardEl.onclick = () => { cardEl.blur(); if (game.running && !game.paused) lose('Skip. Next!'); };

// Typing works as speaking does, for noisy rooms and computers with no microphone.
let typed = '';
addEventListener('keydown', (e) => {
  if (!game.running || game.paused || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Enter') { e.preventDefault(); const t = typed; typed = ''; hintEl.textContent = ''; if (t) utterance(t); }
  else if (e.key === 'Backspace') { typed = typed.slice(0, -1); hintEl.textContent = typed; }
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
