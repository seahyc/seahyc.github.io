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
let audio = null, speaking = 0, sounding = 0, source = null; // sounding: his voice is in the air right now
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
    finally { sounding--; }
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
  if (!game.running || game.paused) return forget();
  // Deaf only while sound really comes out of him, so he never hears himself.
  if (sounding || (current && !current.muted && !current.paused && !current.ended)) {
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
  else if (beforeEar !== null) { if (hintEl.textContent === 'me hear you…') hintEl.textContent = beforeEar; beforeEar = null; }
}

async function heard(clip) {
  const token = game.round;
  try {
    const text = await ask('hear', { audio: clip });
    mic.heard = text;
    if (token !== game.round) return;
    micNote(words(text).length ? `me hear: “${text.trim().slice(0, 60)}”` : 'me no catch that. Say more loud');
    utterance(text);
  } catch (e) { console.warn('did not catch that', e); micNote('me ear broke on that one. Say again'); }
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

function lose(reason, hit = true) {
  const round = ++game.round;
  hush();
  cardEl.innerHTML = `<b class="got">${game.card.top}</b><span>${game.card.bottom}</span>`;
  lineEl.textContent = reason;
  settle('idle');
  if (hit) mood('lose');
  setTimeout(() => { if (game.round === round) nextRound(); }, hit ? 3300 : 1600);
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
  lineEl.innerHTML = game.said.slice(-10).map((w) => `<span>${w}</span>`).join('');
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
    if (hit) { correct(hit); return say(`Yes! ${hit.word}!`, { face: false }); }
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
    if (!game.clues.length) return lose('Me no have words.', false);
    lineEl.textContent = game.clues.slice(-8).join(' · ');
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
  mood('happy');
}

function begin() {
  Object.assign(game, { running: true, paused: false, giver: 'him', score: 0, left: GAME_SECONDS });
  showScore();
  nextRound(); // flips to you giving the first clue
}

function broken(e) {
  console.error(e);
  hintEl.textContent = 'something broke · reload the page';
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
    lineEl.textContent = 'Me up! Tap me, we play.';
    hintEl.textContent = 'you give one-syllable clues, then he does · or type, then Enter';
    showMic();
    say('Me up! We play!');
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
cardEl.onclick = () => { cardEl.blur(); if (game.running && !game.paused) lose('Skip. Next!', false); };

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
