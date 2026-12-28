'use strict';
/* The storage key predates the game's name; keeping it keeps everyone's scorebook. */
const STORE_KEY = 'grunt-and-guess:v1';
const GAME_NAME = 'Sonnets with Savages';
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const ROOM_URL = LOCAL ? 'ws://' + location.hostname + ':8787' : 'wss://savages-room.seahyingcong.workers.dev';
/* What every phone in a room holds in common. Everything else stays on the phone. */
const SHARED = ['players','ids','mode','seconds','length','packs','twists','custom','seen','teamOrder','game'];
const MODES = {
  trio: {name:'Classic 3', tag:'3+ players', min:3, desc:'Poet, Guesser and NO! caller rotate. Everyone keeps their own score.'},
  teams: {name:'Two teams', tag:'4+ players', min:4, desc:'Your team guesses, the other team hunts for big words.'},
  coop: {name:'Co-op', tag:'2+ players', min:2, desc:'One shared score. Beat your best.'}
};
const SECONDS = [45,60,90,120,0];
const LENGTHS = [1,2,3,4];
const TEAM_NAMES = ['Mammoths','Sabre cats'];
const TWISTS = [
  'Talk like a pirate.','Shut your eyes while you give clues.','Whisper the whole turn.','Sit on your hands.',
  'Sing every clue.','Talk as slow as a sloth.','Be a very proud king.','Sound like you are about to cry.',
  'Talk like a sports host.','Give clues with your back to the group.','Stand on one leg.','Be a tired old sage.',
  'Sound like a spy with a big secret.','Hold your nose as you speak.','Talk like a sweet grandma.','Rap your clues.'
];

const $ = id => document.getElementById(id);
const esc = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const plural = (n, word) => n + ' ' + word + (Math.abs(n) === 1 ? '' : 's');
const clubSvg = '<svg viewBox="0 0 64 64" style="color:#f0b23e" aria-hidden="true"><use href="#i-club"/></svg>';
const newId = () => Math.random().toString(36).slice(2, 8);
/* Only touch the page when it changes, so animations and typing are not restarted. */
function setHtml(el, html){
  if(el._html === html) return;
  el._html = html;
  el.innerHTML = html;
}

function defaults(){
  return {players:['','',''],ids:[],mode:'trio',seconds:90,length:3,packs:PACKS.map(p => p.id),twists:false,custom:'',teamOrder:null,seen:[],game:null,
    sound:true,history:[],mine:[],room:null};
}
function load(){
  const base = defaults();
  try{
    const saved = JSON.parse(localStorage.getItem(STORE_KEY));
    if(saved && typeof saved === 'object' && Array.isArray(saved.players)) return Object.assign(base, saved);
  }catch(e){}
  return base;
}
let state = load();
function ensureIds(){
  if(!Array.isArray(state.ids)) state.ids = [];
  state.ids.length = state.players.length;
  for(let i = 0; i < state.players.length; i++) if(!state.ids[i]) state.ids[i] = newId();
  /* A game saved by the first version has no ids or pause flag. */
  const game = state.game;
  if(game && !game.ids) game.ids = game.players.map(() => newId());
}
ensureIds();
function store(){ try{ localStorage.setItem(STORE_KEY, JSON.stringify(state)); }catch(e){} }
function save(){ store(); if(net.code){ net.dirty = true; push(); } }

function shuffle(list){
  const out = list.slice();
  for(let i = out.length - 1; i > 0; i--){ const j = Math.random() * (i + 1) | 0; [out[i],out[j]] = [out[j],out[i]]; }
  return out;
}

/* ---------- room ---------- */
/* The server only keeps the latest shared state and its version. A phone sends a whole new
   state built on the version it saw; if another phone got there first, it is refused and
   this phone takes theirs. So any phone can lock or drop without stalling the game. */
const net = {code:null, ws:null, v:0, ready:false, inflight:false, dirty:false, offset:0, peers:[], retry:0, timer:null, creating:false, beat:null, pongBy:null};
const now = () => Date.now() + net.offset;
const shared = () => Object.fromEntries(SHARED.map(key => [key, state[key]]));
const send = message => { if(net.ws && net.ws.readyState === 1) net.ws.send(typeof message === 'string' ? message : JSON.stringify(message)); };
function push(){
  if(!net.ready || net.inflight || !net.dirty) return;
  net.dirty = false;
  net.inflight = true;
  send({t:'put', base:net.v, state:shared()});
}
function roomCode(){ return Array.from({length:4}, () => 'ABCDEFGHJKMNPQRSTUVWXYZ'[Math.random() * 23 | 0]).join(''); }
function connect(code, creating){
  clearTimeout(net.timer);
  if(net.ws){ net.ws.onclose = null; net.ws.close(); }
  net.code = code; net.creating = creating; net.ready = false; net.inflight = false; net.dirty = false;
  state.room = code; store();
  let ws;
  try{ ws = net.ws = new WebSocket(ROOM_URL + '/room/' + code + (creating ? '?create=1' : '')); }
  catch(e){ toast('Rooms are not working here. Play on one phone.'); leaveRoom(); return; }
  ws.onmessage = event => onMessage(event.data);
  ws.onclose = () => {
    net.ready = false;
    net.peers = [];
    clearInterval(net.beat);
    if(!net.code) return;
    net.timer = setTimeout(() => connect(net.code, net.creating), Math.min(8000, 500 * 2 ** net.retry++));
    refresh();
  };
  ws.onopen = () => {
    clearInterval(net.beat);
    net.beat = setInterval(ping, 20000);
  };
  refresh();
}
/* A phone that slept can hold a socket that looks open and is not. */
function ping(){
  if(!net.ws || net.ws.readyState !== 1) return;
  send('ping');
  clearTimeout(net.pongBy);
  net.pongBy = setTimeout(() => connect(net.code, net.creating), 5000);
}
function onMessage(data){
  if(data === 'pong'){ clearTimeout(net.pongBy); return; }
  let message;
  try{ message = JSON.parse(data); }catch(e){ return; }
  if(message.t === 'taken'){ connect(roomCode(), true); return; }
  if(message.t === 'missing'){ toast('No room called ' + net.code); leaveRoom(); return; }
  if(message.t === 'full'){ toast('That room is full'); leaveRoom(); return; }
  if(message.now) net.offset = message.now - Date.now();
  if(message.t === 'peers'){ net.peers = message.peers; refresh(); return; }
  if(message.t === 'ack'){ net.v = message.v; net.inflight = false; net.creating = false; push(); return; }
  if(message.t === 'state'){
    const first = !net.ready;
    net.ready = true; net.retry = 0; net.inflight = false; net.dirty = false; net.v = message.v;
    send({t:'seats', seats:state.mine});
    if(!message.state){ net.dirty = true; push(); refresh(); return; }
    net.creating = false;
    for(const key of SHARED) if(key in message.state) state[key] = message.state[key];
    ensureIds();
    store();
    if(first) catchUp();
    $('own-cards').value = document.activeElement === $('own-cards') ? $('own-cards').value : state.custom || '';
    $('twist-toggle').checked = !!state.twists;
    refresh();
  }
}
function leaveRoom(){
  clearTimeout(net.timer); clearInterval(net.beat); clearTimeout(net.pongBy);
  if(net.ws){ net.ws.onclose = null; net.ws.close(); }
  Object.assign(net, {code:null, ws:null, ready:false, peers:[], offset:0});
  state.room = null; state.mine = []; state.game = null;
  history.replaceState(null, '', location.pathname);
  store();
  show();
}
function claim(ids){
  state.mine = ids;
  store();
  send({t:'seats', seats:ids});
  refresh();
}
function joinAs(name){
  name = name.trim().slice(0, 18);
  if(!name) return;
  let i = state.players.findIndex(p => p.trim().toLowerCase() === name.toLowerCase());
  if(i < 0) i = state.players.findIndex(p => !p.trim());
  if(i < 0 && state.players.length < 8) i = state.players.push('') - 1;
  if(i < 0){ toast('All 8 places are taken. Tap "Mine" on your name.'); return; }
  if(!state.players[i].trim()) state.players[i] = name;
  ensureIds();
  state.mine = [state.ids[i]];
  send({t:'seats', seats:state.mine});
  save();
  refresh();
}
const roomLink = () => location.origin + location.pathname + '?room=' + net.code;

/* ---------- cards ---------- */
function customCards(){
  return String(state.custom || '').split('\n').map(line => {
    const parts = line.split(/[,;|]/);
    const easy = (parts.shift() || '').trim();
    const hard = parts.join(', ').trim();
    if(!easy) return null;
    return {id:'own:' + slugify(easy + ' ' + hard) + easy.length, pack:'own', packName:'Your cards', packColor:'#fff7e9', easy, hard:hard || easy};
  }).filter(Boolean);
}
function cardPool(){
  return CARDS.filter(card => state.packs.includes(card.pack)).concat(customCards());
}
function cardById(id){ return CARD_BY_ID[id] || customCards().find(card => card.id === id) || null; }
/* Deals a card this game has not shown before, until the whole selection has been used. */
function drawCard(){
  const pool = cardPool();
  const seen = new Set(state.seen);
  let fresh = pool.filter(card => !seen.has(card.id));
  if(!fresh.length){
    const ids = new Set(pool.map(card => card.id));
    state.seen = state.seen.filter(id => !ids.has(id));
    const last = state.game && state.game.turn && state.game.turn.card;
    fresh = pool.filter(card => card.id !== last);
    if(!fresh.length) fresh = pool;
  }
  const card = fresh[Math.random() * fresh.length | 0];
  state.seen.push(card.id);
  return card.id;
}

/* ---------- setup ---------- */
function filledNames(){
  const used = new Set();
  return state.players.map((raw, i) => {
    const base = raw.trim() || 'Player ' + (i + 1);
    let name = base, n = 2;
    while(used.has(name.toLowerCase())) name = base + ' ' + n++;
    used.add(name.toLowerCase());
    return name;
  });
}
function effectiveMode(){
  if(state.players.length >= MODES[state.mode].min) return state.mode;
  return state.players.length >= 3 ? 'trio' : 'coop';
}
function teamSplit(){
  const n = state.players.length;
  const order = state.teamOrder && state.teamOrder.length === n ? state.teamOrder : [...Array(n).keys()];
  return [order.filter((_, i) => i % 2 === 0), order.filter((_, i) => i % 2 === 1)];
}
function turnCount(mode, n, length, teams){
  return mode === 'teams' ? length * 2 * Math.max(teams[0].length, teams[1].length) : length * n;
}
function renderPlayers(){
  const list = $('player-list');
  const typing = document.activeElement && list.contains(document.activeElement) ? document.activeElement : null;
  if(typing && list.children.length === state.players.length){
    list.querySelectorAll('input').forEach((input, i) => { if(input !== typing) input.value = state.players[i]; });
    return;
  }
  list._html = null;
  setHtml(list, state.players.map((name, i) => {
    const mine = state.mine.includes(state.ids[i]);
    const held = net.peers.some(seats => seats.includes(state.ids[i]));
    return '<div class="player-row"><span class="player-num' + (net.code && held ? ' held' : '') + '">' + (i + 1) + '</span>' +
    '<input class="player-input" data-player="' + i + '" value="' + esc(name) + '" placeholder="Player ' + (i + 1) + '" maxlength="18" autocomplete="off" aria-label="Name of player ' + (i + 1) + '">' +
    (net.code ? '<button type="button" class="mini-btn mine-btn' + (mine ? ' selected' : '') + '" data-action="claim" data-index="' + i + '" aria-pressed="' + mine + '">' + (mine ? 'Mine ✓' : 'Mine') + '</button>' : '') +
    '<button type="button" class="icon-btn" data-action="remove-player" data-index="' + i + '" aria-label="Remove player ' + (i + 1) + '"' + (state.players.length <= 2 ? ' disabled' : '') + '>&times;</button></div>';
  }).join(''));
  document.querySelector('[data-action="add-player"]').hidden = state.players.length >= 8;
}
function qrSvg(text){
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  return qr.createSvgTag({cellSize:4, margin:8, scalable:true});
}
function renderRoom(){
  const box = $('room-body');
  if(box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
  if(!net.code){
    setHtml(box,
      '<p class="room-lead">Play on this phone and pass it round, or give everyone their own screen.</p>' +
      '<button type="button" class="btn ghost wide-btn" data-action="create-room">Use everyone\'s phones</button>' +
      '<div class="join-row"><input class="player-input code-input" id="code-input" maxlength="4" placeholder="CODE" autocapitalize="characters" autocomplete="off" aria-label="Room code"><button type="button" class="btn ghost" data-action="join-room">Join a room</button></div>');
    return;
  }
  if(!net.ready){
    setHtml(box, '<p class="room-lead">Connecting to room <b>' + esc(net.code) + '</b>…</p><button type="button" class="text-btn" data-action="leave-room">Play on one phone instead</button>');
    return;
  }
  const mine = state.players.filter((_, i) => state.mine.includes(state.ids[i]));
  setHtml(box,
    '<div class="room-head"><div><span class="hint">Room code</span><div class="room-code" id="room-code">' + net.code + '</div><span class="hint">' + plural(net.peers.length || 1, 'phone') + ' here</span></div><div class="qr" role="img" aria-label="QR code to join this room">' + qrSvg(roomLink()) + '</div></div>' +
    '<button type="button" class="btn ghost wide-btn" data-action="invite">Send the link</button>' +
    (mine.length
      ? '<p class="room-lead">This phone is <b>' + esc(mine.join(' and ') || 'yours') + '</b>.' + (mine.length > 1 ? ' Guessers on a shared phone must not peek.' : '') + '</p>'
      : '<div class="join-row"><input class="player-input" id="name-input" maxlength="18" placeholder="Your name" autocomplete="off" aria-label="Your name"><button type="button" class="btn primary" data-action="join-name">That\'s me</button></div>') +
    '<button type="button" class="text-btn" data-action="leave-room">Leave room</button>');
}
function segHtml(values, selected, action, label){
  return values.map(v => '<button type="button" class="seg-btn' + (v === selected ? ' selected' : '') + '" data-action="' + action + '" data-value="' + v + '" aria-pressed="' + (v === selected) + '">' + label(v) + '</button>').join('');
}
function renderSetup(){
  const n = state.players.length, mode = effectiveMode();
  renderRoom();
  setHtml($('mode-options'), Object.entries(MODES).map(([id, m]) =>
    '<button type="button" role="radio" aria-checked="' + (id === mode) + '" class="mode-card' + (id === mode ? ' selected' : '') + '" data-action="mode" data-value="' + id + '"' + (n < m.min ? ' disabled style="opacity:.42"' : '') + '>' +
    '<span class="mode-radio"></span><span class="mode-body"><span class="mode-title">' + m.name + ' <span class="mode-tag">' + m.tag + '</span></span><span class="mode-desc">' + m.desc + '</span></span></button>'
  ).join(''));
  $('mode-note').textContent = mode === 'trio' && n > 3 ? 'With ' + n + ' players, everyone not named for the turn can help the NO! caller listen.' : '';
  renderTeams();
  setHtml($('seg-seconds'), segHtml(SECONDS, state.seconds, 'seconds', v => v ? v + 's' : '∞'));
  setHtml($('seg-length'), segHtml(LENGTHS, state.length, 'length', v => v));
  $('length-label').textContent = 'Turns each';
  const turns = turnCount(mode, n, state.length, teamSplit());
  $('length-note').textContent = plural(turns, 'turn') + ' in all';
  const own = customCards().length;
  setHtml($('pack-chips'), PACKS.map(pack => {
    const on = state.packs.includes(pack.id);
    return '<button type="button" class="chip' + (on ? ' selected' : '') + '" style="--dot:' + pack.color + '" data-action="pack" data-value="' + pack.id + '" aria-pressed="' + on + '"><span class="pack-dot"></span>' + esc(pack.name) + ' <span class="chip-count">' + pack.cards.length + '</span></button>';
  }).join(''));
  const total = cardPool().length;
  const seen = new Set(state.seen);
  const unseen = cardPool().filter(card => !seen.has(card.id)).length;
  $('pack-meta').textContent = unseen + ' of ' + total + ' cards unseen';
  $('twist-toggle').checked = !!state.twists;
  $('own-count').textContent = own ? plural(own, 'card') + ' added' : 'One per line: word, phrase';
  const mins = state.seconds ? ' · about ' + Math.max(1, Math.round(turns * (state.seconds + 20) / 60)) + ' min' : '';
  $('start-summary').textContent = plural(n, 'player') + ' · ' + MODES[mode].name + mins;
  document.querySelector('[data-action="start"]').disabled = total === 0 || (!!net.code && !net.ready);
  if(total === 0) $('start-summary').textContent = 'Pick at least one card pack.';
}
function renderTeams(){
  const box = $('team-preview');
  box.hidden = effectiveMode() !== 'teams';
  if(box.hidden) return;
  const names = filledNames();
  box.innerHTML = '<div class="team-preview-head"><span class="hint">Teams</span><button type="button" class="mini-btn" data-action="shuffle-teams">Shuffle</button></div><div class="team-preview-grid">' +
    teamSplit().map((team, t) => '<div class="team-preview-col' + (t ? ' mad' : '') + '"><b>' + TEAM_NAMES[t] + '</b><div class="team-names">' + team.map(i => '<span class="team-name">' + esc(names[i]) + '</span>').join('') + '</div></div>').join('') + '</div>';
}

/* ---------- game ---------- */
function newGame(rotate){
  const prev = rotate && state.game;
  const turn = list => list.slice(1).concat(list.slice(0, 1));
  const names = prev ? turn(prev.players) : filledNames();
  const ids = prev ? turn(prev.ids) : state.ids.slice();
  const mode = prev ? prev.mode : effectiveMode();
  let teams = null;
  if(mode === 'teams'){
    teams = prev
      ? prev.teams.map(team => team.map(i => (i + names.length - 1) % names.length))
      : teamSplit();
  }
  state.game = {
    id:Date.now(), players:names, ids, mode, teams, seconds:state.seconds,
    total:turnCount(mode, names.length, state.length, teams), index:0,
    scores:names.map(() => 0), teamScores:[0,0], coop:0, turn:null, phase:'intro', early:false,
    twistDeck:state.twists ? shuffle(TWISTS) : null, fx:{n:0}
  };
  save();
  show();
}
function rolesFor(game, t){
  const n = game.players.length;
  if(game.mode === 'trio'){
    const cycle = Math.floor(t / n), poet = t % n;
    const offset = 1 + cycle % (n - 1);
    const guesser = (poet + offset) % n;
    let caller = (poet + n - 1) % n;
    if(caller === guesser) caller = (poet + n - 2) % n;
    return {poet, guesser, caller};
  }
  if(game.mode === 'teams'){
    const team = t % 2, members = game.teams[team];
    return {team, poet:members[Math.floor(t / 2) % members.length]};
  }
  return {poet:t % n};
}
/* What this phone may see on this turn. A phone holding the Poet sees everything. */
function myRole(game, t){
  if(!net.code) return 'all';
  const r = rolesFor(game, t);
  const has = i => state.mine.includes(game.ids[i]);
  if(has(r.poet)) return 'poet';
  if(game.mode === 'trio' && has(r.caller)) return 'caller';
  if(game.mode === 'teams' && game.teams[1 - r.team].some(has)) return 'caller';
  return 'guesser';
}
const covered = (game, i) => net.peers.some(seats => seats.includes(game.ids[i]));
const nameOf = (game, i) => game.players[i];
function roleRows(game, t){
  const r = rolesFor(game, t);
  const row = (color, title, text) => '<div class="role-row"><span class="role-dot ' + color + '"></span><span class="role-info"><b>' + title + '</b><span>' + text + '</span></span></div>';
  const holds = net.code ? 'Gets the card on their phone.' : 'Holds the phone. One-syllable words only.';
  const callText = net.code ? 'Gets the card and a NO! button.' : 'Sits by the Poet, reads the card and taps NO!';
  if(game.mode === 'trio') return row('', esc(nameOf(game, r.poet)) + ' is the Poet', holds) +
    row('green', esc(nameOf(game, r.guesser)) + ' guesses', net.code ? 'Shouts every guess out loud.' : 'Do not look at the screen.') +
    row('red', esc(nameOf(game, r.caller)) + ' calls NO!', callText);
  if(game.mode === 'teams'){
    const mates = game.teams[r.team].filter(i => i !== r.poet).map(i => esc(nameOf(game, i))).join(', ');
    return row('', esc(nameOf(game, r.poet)) + ' is the Poet', 'Playing for the ' + TEAM_NAMES[r.team] + '.') +
      row('green', mates + ' guess', net.code ? 'Shout every guess out loud.' : 'Do not look at the screen.') +
      row('red', TEAM_NAMES[1 - r.team] + ' call NO!', net.code ? 'They see the card and a NO! button.' : 'One of you sits by the Poet and reads the card.');
  }
  return row('', esc(nameOf(game, r.poet)) + ' is the Poet', holds) +
    row('green', 'Everyone else guesses', 'Play fair: the Poet calls NO! on their own slips.');
}
function scoreStrip(game){
  if(game.mode === 'teams'){
    const active = rolesFor(game, game.index).team;
    return '<div class="team-scores">' + [0,1].map(t => '<div class="team-box' + (t === active ? ' active' : '') + '"><div class="team-box-top"><span class="team-box-name">' + TEAM_NAMES[t] + '</span><span class="team-box-score" data-score="t' + t + '">' + game.teamScores[t] + '</span></div><div class="team-box-members">' + game.teams[t].map(i => esc(nameOf(game, i))).join(', ') + '</div></div>').join('') + '</div>';
  }
  if(game.mode === 'coop'){
    const best = coopBest(game);
    return '<div class="coop-bar"><span class="coop-bar-label">Tribe score</span><span class="coop-bar-total" data-score="c">' + game.coop + '</span><span class="coop-bar-best">' + (best === null ? '' : 'Best: ' + best) + '</span></div>';
  }
  const r = rolesFor(game, game.index);
  return '<div class="score-strip">' + game.players.map((name, i) => '<span class="score-chip' + (i === r.poet || i === r.guesser ? ' scoring' : i === r.caller ? ' opposing' : '') + '">' + esc(name) + ' <b data-score="p' + i + '">' + game.scores[i] + '</b></span>').join('') + '</div>';
}
/* Pops any score that moved since it was last drawn. */
const lastScores = {};
function bumpScores(root){
  root.querySelectorAll('[data-score]').forEach(el => {
    const key = el.dataset.score, value = el.textContent;
    if(key in lastScores && lastScores[key] !== value) el.animate([{transform:'scale(2)', color:'#fff'}, {transform:'scale(1)'}], {duration:520, easing:'cubic-bezier(.2,1.6,.4,1)'});
    lastScores[key] = value;
  });
}
function twistFor(game){ return game.twistDeck ? game.twistDeck[game.index % game.twistDeck.length] : ''; }

function renderIntro(){
  const game = state.game, r = rolesFor(game, game.index), role = myRole(game, game.index);
  const twist = twistFor(game), poet = esc(nameOf(game, r.poet));
  const mineToStart = role === 'all' || role === 'poet';
  const absent = net.code && role !== 'poet' && !covered(game, r.poet);
  const title = role === 'all' ? 'Pass the phone to ' + poet : role === 'poet' ? 'You are the Poet' : role === 'caller' ? 'You call NO!' : poet + ' is up';
  setHtml($('intro-shell'),
    '<div class="mini-bar"><span class="mini-brand">' + clubSvg + GAME_NAME + '</span><button type="button" class="pill-btn sound-btn" data-action="sound"></button></div>' +
    '<div class="intro-card">' + cavemanSlot('listen', 'intro') + '<p class="intro-kicker">Turn ' + (game.index + 1) + ' of ' + game.total + (net.code ? ' · Room ' + net.code : '') + '</p>' +
    '<h2 class="intro-title">' + title + '</h2>' +
    '<p class="intro-sub">' + (game.seconds ? game.seconds + ' seconds on the clock.' : 'No clock: end the turn when you like.') + '</p>' +
    '<div class="roles">' + roleRows(game, game.index) + (twist ? '<div class="role-row"><span class="role-dot blue"></span><span class="role-info"><b>Twist</b><span>' + esc(twist) + '</span></span></div>' : '') + '</div>' +
    '<div class="score-preview">' + scoreStrip(game) + '</div>' +
    (mineToStart ? '<button type="button" class="btn primary big" data-action="start-turn">Start turn</button>' +
      '<p class="intro-hint">' + (net.code ? 'The card shows only to the Poet and the NO! caller.' : 'Guessers look away before you tap. The first card shows at once.') + '</p>'
    : absent ? '<p class="intro-hint">No phone is set to ' + poet + '.</p><button type="button" class="btn primary big" data-action="be-player" data-index="' + r.poet + '">This is ' + poet + "'s phone</button>"
    : '<p class="waiting">Waiting for ' + poet + ' to start<span class="dots"></span></p><button type="button" class="text-btn" data-action="start-turn">Start it for them</button>') +
    '</div>' +
    '<div class="intro-links"><button type="button" class="text-btn" data-action="rules">Rules</button><button type="button" class="text-btn" data-action="end-now">End game</button><button type="button" class="text-btn danger-text" data-action="quit-game">Quit</button></div>');
  bumpScores($('intro-shell'));
}

/* ---------- turn ---------- */
let ticker = null, lastTick = 0, wakeLock = null, lastAction = 0, seenFx = 0, seenGame = null, moodTimer = null;
const paused = () => !!(state.game && state.game.turn && state.game.turn.paused);
function startTurn(){
  const game = state.game;
  if(game.phase !== 'intro') return;
  game.turn = {card:null, pushing:false, paused:false, remaining:game.seconds * 1000, endAt:now() + game.seconds * 1000, log:[], before:game.scores.slice(), beforeTeam:game.teamScores.slice(), beforeCoop:game.coop, buzzer:null};
  game.turn.card = drawCard();
  game.phase = 'play';
  effect(game, 'start');
  save();
  show();
}
function runClock(){
  if(!ticker){ lastTick = 0; ticker = setInterval(tick, 100); }
  tick();
}
function stopClock(){
  if(ticker) clearInterval(ticker);
  ticker = null;
}
/* Every phone stays awake for the whole game, so nobody's screen sleeps while waiting. */
function keepAwake(on){
  if(!on){ if(wakeLock){ wakeLock.release().catch(() => {}); wakeLock = null; } return; }
  if(wakeLock || !navigator.wakeLock || document.hidden) return;
  navigator.wakeLock.request('screen').then(lock => {
    wakeLock = lock;
    lock.addEventListener('release', () => { if(wakeLock === lock) wakeLock = null; });
  }).catch(() => {});
}
function clockText(ms){ const s = Math.ceil(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }
function timeLeft(game){
  const turn = game.turn;
  if(!game.seconds) return 0;
  return turn.paused ? turn.remaining : Math.max(0, turn.endAt - now());
}
function renderClock(){
  const game = state.game, timed = !!game.seconds, left = timeLeft(game);
  const danger = timed && left <= 10000;
  $('timer-text').textContent = timed ? clockText(left) : '∞';
  $('timer-fill').style.width = timed ? Math.min(100, 100 * left / (game.seconds * 1000)) + '%' : '100%';
  $('timer-box').classList.toggle('danger', danger);
  $('timer-fill').classList.toggle('danger', danger);
}
function tick(){
  const game = state.game;
  if(!game || game.phase !== 'play') return;
  renderClock();
  if(!game.seconds || game.turn.paused) return;
  const left = game.turn.endAt - now();
  const second = Math.ceil(left / 1000);
  if(second <= 10 && second > 0 && second !== lastTick){
    lastTick = second;
    beep([880], .04);
    if(!moodTimer) setMood($('play-ug'), 'panic');
  }
  /* The Poet's phone calls time. Any other phone does it a moment later if that one is gone. */
  const role = myRole(game, game.index);
  if(left <= 0 && (role === 'all' || role === 'poet' || left <= -2500) && (!net.code || net.ready)) endTurn(true);
}
function setPaused(value){
  const game = state.game;
  if(!game || game.phase !== 'play' || value === !!game.turn.paused) return;
  if(value){
    game.turn.remaining = timeLeft(game);
    game.turn.paused = true;
  }else{
    game.turn.endAt = now() + game.turn.remaining;
    game.turn.paused = false;
  }
  save();
  renderPlay();
}
/* kind: easy | hard | no | skip | keep */
function award(game, turnIndex, kind, sign){
  const r = rolesFor(game, turnIndex);
  const points = kind === 'hard' ? 3 : kind === 'easy' || kind === 'keep' ? 1 : 0;
  const foul = kind === 'no' || kind === 'skip';
  if(game.mode === 'trio'){
    game.scores[r.poet] += sign * points;
    game.scores[r.guesser] += sign * points;
    if(foul) game.scores[r.caller] += sign;
  }else if(game.mode === 'teams'){
    game.teamScores[r.team] += sign * points;
    if(foul) game.teamScores[1 - r.team] += sign;
  }else{
    game.coop += sign * (foul ? -1 : points);
  }
}
/* Records what just happened, so that every phone shows and sounds it once. */
function effect(game, kind, main, sub){
  game.fx = {n:(game.fx ? game.fx.n : 0) + 1, kind, main:main || '', sub:sub || ''};
}
const FX = {
  start:{sound:() => beep([520,780], .09)},
  word:{type:'good', mood:'cheer', sound:() => beep([660,880], .08)},
  points:{type:'good', mood:'cheer', sound:() => beep([660,880,1180], .08)},
  no:{type:'bad', mood:'bonk', sound:() => buzz()},
  skip:{type:'neutral', mood:'sad', sound:() => beep([300], .12)},
  time:{sound:() => buzz()},
  end:{sound:() => beep([523,659,784,1046], .12)}
};
/* Marks everything that has already happened as seen, so joining or reloading stays quiet. */
function catchUp(){
  seenGame = state.game ? state.game.id : null;
  seenFx = state.game && state.game.fx ? state.game.fx.n : 0;
}
function playFx(){
  if(!state.game) return;
  if(state.game.id !== seenGame){ seenGame = state.game.id; seenFx = 0; }
  const fx = state.game.fx;
  if(!fx || fx.n <= seenFx){ if(fx) seenFx = fx.n; return; }
  seenFx = fx.n;
  const how = FX[fx.kind];
  if(!how) return;
  how.sound();
  if(how.type && state.game.phase === 'play'){
    flash(how.type, fx.main, fx.sub);
    react(how.mood);
    if(fx.kind === 'no') shake();
  }
}
/* Ug reacts, then goes back to what he was doing. */
function react(mood){
  const el = $('play-ug');
  clearTimeout(moodTimer);
  el.dataset.mood = '';
  setMood(el, mood);
  moodTimer = setTimeout(() => { moodTimer = null; setMood(el, restMood()); }, 1100);
}
function restMood(){
  const game = state.game;
  if(!game || game.phase !== 'play') return 'idle';
  if(game.turn.paused) return 'sleep';
  if(game.seconds && timeLeft(game) <= 10000) return 'panic';
  return myRole(game, game.index) === 'caller' ? 'listen' : 'talk';
}
let cardExit = null;
function play(kind){
  const game = state.game;
  if(!game || game.phase !== 'play' || game.turn.paused) return;
  const turn = game.turn;
  if(game.seconds && turn.endAt <= now()){ tick(); return; }
  if(kind === 'got-easy'){
    if(turn.pushing) return;
    turn.pushing = true;
    effect(game, 'word', 'Yes!', 'Keep the 1, or go for 3');
    save();
    renderPlay();
    return;
  }
  turn.log.push({card:turn.card, kind});
  award(game, game.index, kind, 1);
  const r = rolesFor(game, game.index);
  if(kind === 'no') effect(game, 'no', 'NO!', game.mode === 'trio' ? '+1 ' + nameOf(game, r.caller) : game.mode === 'teams' ? '+1 ' + TEAM_NAMES[1 - r.team] : '−1 tribe');
  else if(kind === 'skip') effect(game, 'skip', 'Skip', game.mode === 'coop' ? '−1 tribe' : '+1 to the other side');
  else effect(game, 'points', '+' + (kind === 'hard' ? 3 : 1), game.mode === 'coop' ? 'For the tribe' : game.mode === 'teams' ? TEAM_NAMES[r.team] : nameOf(game, r.poet) + ' & ' + nameOf(game, r.guesser));
  turn.pushing = false;
  turn.card = drawCard();
  save();
  renderPlay();
}
function undo(){
  const game = state.game, turn = game.turn;
  if(turn.pushing){ turn.pushing = false; }
  else if(turn.log.length){
    const last = turn.log.pop();
    award(game, game.index, last.kind, -1);
    const dropped = turn.card;
    state.seen = state.seen.filter(id => id !== dropped);
    turn.card = last.card;
  }
  save();
  renderPlay();
}
function endTurn(timeUp){
  const game = state.game, turn = game.turn;
  if(game.phase !== 'play') return;
  stopClock();
  turn.paused = false;
  if(turn.pushing){ turn.log.push({card:turn.card, kind:'keep'}); award(game, game.index, 'keep', 1); turn.pushing = false; }
  else turn.buzzer = turn.card;
  game.phase = 'summary';
  effect(game, timeUp ? 'time' : 'none');
  save();
  show();
}
let flashTimer = null;
function flash(type, main, sub){
  const el = $('flash');
  $('flash-main').textContent = main;
  $('flash-sub').textContent = sub;
  el.className = 'flash show ' + type;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => el.classList.remove('show'), 750);
}
function shake(){
  const el = $('card-stage');
  el.classList.remove('shake');
  void el.offsetWidth;
  el.classList.add('shake');
}
/* The old card flies off (up when won, left when skipped, down when buzzed) and the next one drops in. */
function swapCard(card){
  const el = $('poetry-card');
  if(el.dataset.card && el.dataset.card !== card.id && !el.hidden){
    const kind = state.game.fx && state.game.fx.kind;
    if(cardExit) cardExit.remove();
    const ghost = cardExit = el.cloneNode(true);
    ghost.removeAttribute('id');
    ghost.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
    ghost.classList.add('ghost-card');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.style.cssText = 'position:absolute;top:' + el.offsetTop + 'px;left:' + el.offsetLeft + 'px;width:' + el.offsetWidth + 'px;height:' + el.offsetHeight + 'px;margin:0';
    el.parentNode.appendChild(ghost);
    const to = kind === 'skip' ? 'translate(-120%,10px) rotate(-14deg)' : kind === 'no' ? 'translate(20px,120%) rotate(12deg)' : 'translate(40px,-130%) rotate(9deg)';
    ghost.animate([{transform:'none', opacity:1}, {transform:to, opacity:0}], {duration:420, easing:'cubic-bezier(.4,0,.8,.4)', fill:'forwards'}).onfinish = () => ghost.remove();
    el.animate([{transform:'translateY(26px) scale(.9)', opacity:0}, {transform:'none', opacity:1}], {duration:380, delay:90, easing:'cubic-bezier(.2,1.4,.4,1)', fill:'backwards'});
  }
  el.dataset.card = card.id;
}
function renderPlay(){
  const game = state.game, turn = game.turn, r = rolesFor(game, game.index), role = myRole(game, game.index);
  let card = cardById(turn.card);
  if(!card) return;
  const seesCard = role !== 'guesser';
  const poet = nameOf(game, r.poet);
  $('play-kicker').textContent = 'Turn ' + (game.index + 1) + ' of ' + game.total + ' · ' + (role === 'poet' ? 'You are the Poet' : poet + ' is Poet');
  const twist = twistFor(game);
  const who = game.mode === 'trio' ? nameOf(game, r.guesser) + ' guesses · ' + nameOf(game, r.caller) + ' calls NO!' : game.mode === 'teams' ? TEAM_NAMES[r.team] + ' guess' : 'Everyone else guesses';
  $('play-roles').textContent = who + (twist ? ' · ' + twist : '');
  setHtml($('play-scores'), scoreStrip(game));
  bumpScores($('play-scores'));
  $('card-stage').classList.toggle('listening', !seesCard);
  $('poetry-card').hidden = !seesCard;
  $('listen-panel').hidden = seesCard;
  if(seesCard){
    swapCard(card);
    $('card-pack').textContent = card.packName;
    $('card-count').textContent = plural(turn.log.length, 'card') + ' done';
    $('card-easy').textContent = card.easy;
    $('card-hard').textContent = card.hard;
    $('target-easy').classList.toggle('long', card.easy.length > 9);
    $('target-hard').classList.toggle('long', card.hard.length > 15);
    $('poetry-card').classList.toggle('is-pushing', turn.pushing);
    $('card-status').textContent = turn.pushing ? 'Word got! Now the phrase for 3.' : 'One syllable only.';
    $('card-status').classList.toggle('active', turn.pushing);
  }else{
    delete $('poetry-card').dataset.card;
    const onTeam = game.mode !== 'teams' || game.teams[r.team].some(i => state.mine.includes(game.ids[i]));
    setHtml($('listen-panel'), '<h2>' + (onTeam ? 'Shout your guess!' : 'Hush, not your turn') + '</h2><p>' + esc(poet) + ' may use one-syllable words only.</p>' +
      (!covered(game, r.poet) ? '<button type="button" class="btn ghost" data-action="be-player" data-index="' + r.poet + '">I am ' + esc(poet) + ', show me the card</button>' : ''));
  }
  const act = (kind, cls, main, sub) => '<button type="button" class="act ' + cls + '" data-action="play" data-value="' + kind + '"><span class="act-main">' + main + '</span><span class="act-sub">' + sub + '</span></button>';
  const foul = game.mode === 'coop' ? '−1' : '+1 to them';
  const links = (canEnd) => '<div class="intro-links"><button type="button" class="text-btn" data-action="undo"' + (turn.log.length || turn.pushing ? '' : ' disabled style="opacity:.35"') + '>Undo</button>' + (canEnd ? '<button type="button" class="text-btn" data-action="end-turn">End turn</button>' : '') + '</div>';
  let actions = '';
  if(role === 'all' || role === 'poet'){
    const top = turn.pushing
      ? act('keep','bank','Keep 1','Next card') + act('hard','hard','Got phrase','+3')
      : act('got-easy','easy','Got word','+1, then try for 3') + act('hard','hard','Got phrase','+3');
    actions = '<div class="actions-row">' + top + '</div><div class="actions-row">' + act('skip','neutral','Skip',foul) + act('no','no','NO!',foul) + '</div>' + links(true);
  }else if(role === 'caller'){
    actions = '<div class="actions-row">' + act('no','no wide huge','NO!','Big word or rule break') + '</div>' + links(false);
  }
  setHtml($('play-actions'), actions);
  $('pause-overlay').hidden = !turn.paused;
  if(!moodTimer) setMood($('play-ug'), restMood());
  playFx();
  runClock();
}

/* ---------- summary and results ---------- */
function scoreRows(game, delta){
  const items = game.mode === 'teams'
    ? [0,1].map(t => ({key:t, name:TEAM_NAMES[t], sub:game.teams[t].map(i => nameOf(game, i)).join(', '), score:game.teamScores[t], delta:delta && game.teamScores[t] - game.turn.beforeTeam[t]}))
    : game.mode === 'coop'
    ? [{key:0, name:'The tribe', sub:game.players.join(', '), score:game.coop, delta:delta && game.coop - game.turn.beforeCoop}]
    : game.players.map((name, i) => ({key:i, name, sub:'', score:game.scores[i], delta:delta && game.scores[i] - game.turn.before[i]}));
  const sorted = items.slice().sort((a, b) => b.score - a.score);
  const top = sorted.length ? sorted[0].score : 0;
  return sorted.map(item => {
    const rank = 1 + sorted.filter(o => o.score > item.score).length;
    const d = item.delta;
    return '<div class="score-row' + (items.length > 1 && item.score === top && top > 0 ? ' winner' : '') + '"><span class="score-rank">' + rank + '</span><span class="score-name">' + esc(item.name) + (item.sub ? '<small>' + esc(item.sub) + '</small>' : '') + '</span>' +
      (delta ? '<span class="score-delta ' + (d > 0 ? '' : d < 0 ? 'neg' : 'zero') + '">' + (d > 0 ? '+' : '') + d + '</span>' : '') +
      '<button type="button" class="icon-btn" data-action="adjust" data-index="' + item.key + '" data-value="-1" aria-label="Take a point from ' + esc(item.name) + '">−</button>' +
      '<span class="score-total" data-score="r' + item.key + '">' + item.score + '</span>' +
      '<button type="button" class="icon-btn" data-action="adjust" data-index="' + item.key + '" data-value="1" aria-label="Give a point to ' + esc(item.name) + '">+</button></div>';
  }).join('');
}
function renderSummary(){
  const game = state.game, turn = game.turn, r = rolesFor(game, game.index);
  const got = turn.log.filter(e => e.kind === 'hard' || e.kind === 'easy' || e.kind === 'keep').length;
  const nos = turn.log.filter(e => e.kind === 'no').length;
  const skips = turn.log.filter(e => e.kind === 'skip').length;
  const last = game.index + 1 >= game.total;
  const buzzer = turn.buzzer && cardById(turn.buzzer);
  const next = last ? '' : rolesFor(game, game.index + 1);
  setHtml($('summary-shell'),
    '<div class="summary-head">' + cavemanSlot(got ? 'cheer' : 'sad', 'summary') + '<p class="kicker">Turn ' + (game.index + 1) + ' done</p><h2 class="summary-title">' + esc(nameOf(game, r.poet)) + (got ? ' got ' + plural(got, 'card') : ' grunted in vain') + '</h2>' +
    '<p class="summary-line">' + plural(got, 'card') + ' won · ' + plural(nos, 'NO!') + ' · ' + plural(skips, 'skip') + '</p></div>' +
    (buzzer ? '<div class="next-up"><span class="next-label">Last card: ' + esc(buzzer.easy) + ' / ' + esc(buzzer.hard) + '</span><p>Got it right on the buzzer?</p><div class="utility-row"><button type="button" class="pill-btn" data-action="buzzer" data-value="keep">Word +1</button><button type="button" class="pill-btn" data-action="buzzer" data-value="hard">Phrase +3</button></div></div>' : '') +
    '<section class="panel scoreboard-panel"><div class="panel-head"><h2>Scores</h2><span class="hint">− / + to fix</span></div>' + scoreRows(game, true) + '</section>' +
    '<div class="next-up' + (last ? ' final' : '') + '"><span class="next-label">' + (last ? 'That was the last turn' : 'Next up') + '</span><p>' + (last ? 'See who speaks cave best.' : esc(nameOf(game, next.poet)) + ' is the Poet.') + '</p></div>' +
    '<div class="summary-actions"><button type="button" class="btn primary big" data-action="next-turn">' + (last ? 'Final scores' : 'Next turn') + '</button>' +
    (last ? '' : '<button type="button" class="text-btn" data-action="end-now">End game now</button>') + '</div>');
  bumpScores($('summary-shell'));
}
function coopKey(game){ return game.players.length + 'p-' + game.seconds + 's-' + game.total + 't'; }
function coopBest(game){
  const scores = state.history.filter(h => h.mode === 'coop' && h.id !== game.id && h.key === coopKey(game)).map(h => h.score);
  return scores.length ? Math.max(...scores) : null;
}
function record(game){
  const entry = {id:game.id, mode:game.mode, turns:game.early ? game.index : game.total};
  if(game.mode === 'coop'){
    Object.assign(entry, {key:coopKey(game), score:game.coop, early:game.early, winners:[], main:'Tribe scored ' + game.coop, sub:game.players.join(', ')});
  }else{
    const names = game.mode === 'teams' ? TEAM_NAMES : game.players;
    const scores = game.mode === 'teams' ? game.teamScores : game.scores;
    const top = Math.max(...scores);
    const winners = names.filter((_, i) => scores[i] === top);
    entry.winners = winners.length === names.length ? [] : game.mode === 'teams' ? game.teams[scores.indexOf(top)].map(i => nameOf(game, i)) : winners;
    entry.main = winners.length === names.length ? 'All square at ' + top : winners.join(' & ') + ' won with ' + top;
    entry.sub = names.map((name, i) => name + ' ' + scores[i]).join(' · ');
  }
  /* A game ended early is not comparable with a full one, so it never sets a co-op best. */
  if(entry.early) entry.key = null;
  state.history = [entry].concat(state.history.filter(h => h.id !== game.id)).slice(0, 100);
  store();
}
function finish(early){
  const game = state.game;
  if(game.phase === 'results') return;
  stopClock();
  if(game.phase === 'play' && game.turn.pushing){ game.turn.log.push({card:game.turn.card, kind:'keep'}); award(game, game.index, 'keep', 1); game.turn.pushing = false; }
  if(early){
    game.early = true;
    if(game.phase !== 'intro') game.index++;
  }
  game.phase = 'results';
  effect(game, 'end');
  save();
  show();
}
function resultsText(game){
  const lines = game.mode === 'coop' ? ['Tribe score: ' + game.coop]
    : (game.mode === 'teams' ? TEAM_NAMES : game.players).map((name, i) => ({name, score:(game.mode === 'teams' ? game.teamScores : game.scores)[i]})).sort((a, b) => b.score - a.score).map(o => o.name + ' ' + o.score);
  return GAME_NAME + '\n' + lines.join('\n') + '\n' + location.origin + location.pathname;
}
function renderResults(){
  const game = state.game;
  if(game.index > 0) record(game);
  let title, sub, hero = '';
  if(game.mode === 'coop'){
    const best = coopBest(game);
    const perTurn = game.coop / Math.max(1, game.index < game.total ? game.index : game.total);
    const tier = perTurn >= 10 ? 'Word shaman' : perTurn >= 7 ? 'Cave poet' : perTurn >= 4 ? 'Fire maker' : 'Still grunting';
    title = 'The tribe has spoken';
    sub = game.early ? 'Ended early, so this one does not count for your best.' : best === null ? 'First run with this setup. Now beat it.' : game.coop > best ? 'You beat your old best of ' + best + '.' : 'Your best with this setup is ' + best + '.';
    hero = '<div class="results-score-hero">' + game.coop + '</div><div class="results-score-label">points</div><div class="tier-wrap"><span class="tier-badge">' + tier + '</span>' + (!game.early && best !== null && game.coop > best ? '<span class="new-best">New best</span>' : '') + '</div>';
  }else{
    const names = game.mode === 'teams' ? TEAM_NAMES : game.players;
    const scores = game.mode === 'teams' ? game.teamScores : game.scores;
    const top = Math.max(...scores);
    const winners = names.filter((_, i) => scores[i] === top);
    title = winners.length === names.length ? 'All square' : winners.join(' & ') + ' win' + (winners.length === 1 && game.mode !== 'teams' ? 's' : '');
    sub = winners.length === names.length ? 'Nobody out-grunted anybody. Play again.' : 'Top score: ' + plural(top, 'point') + '.';
  }
  setHtml($('results-shell'),
    '<div class="results-hero">' + cavemanSlot('party', 'results') + '<h2 class="results-title">' + esc(title) + '</h2><p class="results-sub">' + esc(sub) + '</p>' + hero + '</div>' +
    '<section class="panel scoreboard-panel"><div class="panel-head"><h2>Final scores</h2><span class="hint">− / + to fix</span></div>' + scoreRows(game, false) + '</section>' +
    '<div class="results-actions"><button type="button" class="btn primary big" data-action="again">Play again</button><button type="button" class="btn ghost" data-action="quit-game" data-done="1">Change players or rules</button></div>' +
    '<div class="results-secondary"><button type="button" class="text-btn" data-action="share">Share result</button><button type="button" class="text-btn" data-action="scorebook">Scorebook</button></div>' +
    '<p class="results-foot">Play again moves the first turn to the next player and deals cards you have not seen.</p>');
  bumpScores($('results-shell'));
}
function confetti(){
  const box = $('confetti');
  const colors = ['#f0b23e','#e25c3d','#5fc38c','#fff7e9','#6aa8cf'];
  box.innerHTML = Array.from({length:70}, (_, i) =>
    '<i style="left:' + Math.random() * 100 + '%;background:' + colors[i % colors.length] + ';animation-delay:' + Math.random() * .9 + 's;animation-duration:' + (1.9 + Math.random() * 1.6) + 's;--drift:' + (Math.random() * 120 - 60) + 'px"></i>').join('');
  setTimeout(() => { box.innerHTML = ''; }, 4600);
}
function adjust(index, amount){
  const game = state.game;
  if(game.mode === 'teams') game.teamScores[index] += amount;
  else if(game.mode === 'coop') game.coop += amount;
  else game.scores[index] += amount;
  save();
  if(game.phase === 'results') renderResults(); else renderSummary();
  mountCavemen();
}
function renderScorebook(){
  const wins = {};
  state.history.forEach(h => (h.winners || []).forEach(name => { wins[name] = (wins[name] || 0) + 1; }));
  const ranked = Object.entries(wins).sort((a, b) => b[1] - a[1]);
  const coop = state.history.filter(h => h.mode === 'coop' && !h.early).sort((a, b) => b.score - a.score)[0];
  if(!state.history.length){
    $('scorebook-body').innerHTML = '<p class="empty-note">No games yet. Finish one and it shows up here. Kept on this phone only.</p>';
    return;
  }
  $('scorebook-body').innerHTML =
    (ranked.length ? '<div class="scorebook-section"><h3>Wins</h3><div class="wins-list">' + ranked.map(([name, n], i) => '<div class="win-row"><span class="win-rank">' + (i + 1) + '</span><span class="win-name">' + esc(name) + '</span><b>' + n + '</b></div>').join('') + '</div></div>' : '') +
    (coop ? '<div class="scorebook-section"><h3>Best co-op</h3><div class="coop-best-row"><b>' + coop.score + '</b><span>' + esc(coop.sub) + '</span></div></div>' : '') +
    '<div class="scorebook-section"><h3>Games</h3><div class="history-list">' + state.history.slice(0, 20).map(h => '<div class="history-item"><div class="history-top"><span class="history-mode">' + MODES[h.mode].name + '</span><span class="history-date">' + new Date(h.id).toLocaleDateString(undefined, {day:'numeric', month:'short'}) + '</span></div><div class="history-main">' + esc(h.main) + '</div><div class="history-sub">' + esc(h.sub) + '</div></div>').join('') + '</div></div>' +
    '<div class="scorebook-foot"><button type="button" class="text-btn danger-text" data-action="clear-history">Clear scorebook</button></div>';
}

/* ---------- screens, sound ---------- */
let shown = null;
/* Draws the screen the game is on. Scrolls to the top only when that screen changes. */
function show(){
  const game = state.game;
  const name = game ? game.phase : 'setup';
  const key = name + (game ? ':' + game.id + ':' + game.index : '');
  const changed = key !== shown;
  shown = key;
  for(const id of ['setup','intro','play','summary','results']) $('screen-' + id).hidden = id !== name;
  document.body.dataset.screen = name;
  if(name !== 'play'){ stopClock(); $('pause-overlay').hidden = true; clearTimeout(moodTimer); moodTimer = null; }
  if(changed){ delete $('poetry-card').dataset.card; if(cardExit) cardExit.remove(); $('flash').classList.remove('show'); }
  keepAwake(!!game && name !== 'results');
  if(name === 'setup'){ renderPlayers(); renderSetup(); }
  else if(name === 'intro') renderIntro();
  else if(name === 'play') renderPlay();
  else if(name === 'summary') renderSummary();
  else renderResults();
  if(name !== 'play') playFx();
  mountCavemen();
  renderSound();
  if(changed){
    window.scrollTo(0, 0);
    if(name === 'results') confetti();
  }
}
const refresh = () => show();
function renderSound(){
  document.querySelectorAll('.sound-btn').forEach(btn => {
    const html = '<svg aria-hidden="true"><use href="#i-sound-' + (state.sound ? 'on' : 'off') + '"/></svg>' + (state.sound ? 'Sound on' : 'Sound off');
    setHtml(btn, html);
    btn.setAttribute('aria-pressed', String(state.sound));
  });
}
let audio = null;
function tone(freq, start, length, type){
  const osc = audio.createOscillator(), gain = audio.createGain();
  osc.type = type; osc.frequency.value = freq;
  gain.gain.setValueAtTime(.16, start);
  gain.gain.exponentialRampToValueAtTime(.001, start + length);
  osc.connect(gain).connect(audio.destination);
  osc.start(start); osc.stop(start + length);
}
function sound(freqs, length, type){
  if(!state.sound) return;
  try{
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if(audio.state === 'suspended') audio.resume();
    freqs.forEach((f, i) => tone(f, audio.currentTime + i * length, length * 1.4, type));
  }catch(e){}
}
function beep(freqs, length){ sound(freqs, length, 'triangle'); }
function buzz(){
  sound([150,110], .16, 'sawtooth');
  if(navigator.vibrate) navigator.vibrate([120,60,160]);
}
let toastTimer = null;
function toast(text){
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2400);
}
function modal(id, open){
  if(open && !net.code && state.game && state.game.phase === 'play') setPaused(true);
  $(id).hidden = !open;
  document.body.classList.toggle('modal-open', open);
}
function share(data, copied){
  if(navigator.share) navigator.share(data).catch(() => {});
  else if(navigator.clipboard) navigator.clipboard.writeText(data.url || data.text).then(() => toast(copied), () => toast('Could not copy'));
}

/* ---------- events ---------- */
/* These change what the whole room sees, so they wait while this phone is reconnecting. */
const SHARED_ACTIONS = ['add-player','remove-player','mode','shuffle-teams','seconds','length','pack','start','start-turn','play','undo','end-turn','pause','resume','buzzer','adjust','next-turn','end-now','quit-game','again','join-name'];
document.addEventListener('click', event => {
  if(event.target.classList.contains('modal')){ modal(event.target.id, false); return; }
  const btn = event.target.closest('[data-action]');
  if(!btn || btn.disabled) return;
  const action = btn.dataset.action, value = btn.dataset.value, index = Number(btn.dataset.index);
  if(net.code && !net.ready && SHARED_ACTIONS.includes(action)){ toast('Reconnecting…'); return; }
  switch(action){
    case 'grunt': {
      beep([110 + Math.random() * 60, 90], .09);
      const before = btn.dataset.mood;
      btn.dataset.mood = '';
      setMood(btn, 'cheer');
      setTimeout(() => setMood(btn, before), 900);
      break;
    }
    case 'create-room': state.game = null; connect(roomCode(), true); break;
    case 'join-room': {
      const code = $('code-input').value.trim().toUpperCase();
      $('code-input').blur();
      if(code.length === 4) connect(code, false); else toast('The code has 4 letters');
      break;
    }
    case 'leave-room': if(confirm('Leave the room and play on this phone only?')) leaveRoom(); break;
    case 'join-name': { const name = $('name-input').value; $('name-input').blur(); joinAs(name); break; }
    case 'invite': share({title:GAME_NAME, text:'Join my game, room ' + net.code, url:roomLink()}, 'Link copied'); break;
    case 'claim': {
      const id = state.ids[index];
      claim(state.mine.includes(id) ? state.mine.filter(x => x !== id) : state.mine.concat(id));
      break;
    }
    case 'be-player': claim([state.game.ids[index]]); break;
    case 'rules': modal('rules-modal', true); break;
    case 'close-rules': modal('rules-modal', false); break;
    case 'scorebook': renderScorebook(); modal('scorebook-modal', true); break;
    case 'close-scorebook': modal('scorebook-modal', false); break;
    case 'clear-history':
      if(confirm('Clear every saved score on this phone?')){ state.history = []; store(); renderScorebook(); }
      break;
    case 'sound': state.sound = !state.sound; store(); renderSound(); beep([700], .08); break;
    case 'add-player':
      if(state.players.length < 8){ state.players.push(''); ensureIds(); save(); refresh(); document.querySelector('[data-player="' + (state.players.length - 1) + '"]').focus(); }
      break;
    case 'remove-player':
      if(state.players.length > 2){ state.players.splice(index, 1); state.ids.splice(index, 1); state.teamOrder = null; save(); refresh(); }
      break;
    case 'mode': state.mode = value; save(); refresh(); break;
    case 'shuffle-teams': state.teamOrder = shuffle([...Array(state.players.length).keys()]); save(); renderTeams(); break;
    case 'seconds': state.seconds = Number(value); save(); refresh(); break;
    case 'length': state.length = Number(value); save(); refresh(); break;
    case 'pack':
      state.packs = state.packs.includes(value) ? state.packs.filter(p => p !== value) : state.packs.concat(value);
      save(); refresh(); break;
    case 'start': newGame(false); break;
    case 'start-turn': startTurn(); break;
    case 'play': {
      /* One tap, one card: a double tap must not score the next card unseen. */
      const at = Date.now();
      if(at - lastAction > 350){ lastAction = at; play(value); }
      break;
    }
    case 'undo': undo(); break;
    case 'end-turn': endTurn(false); break;
    case 'pause': setPaused(true); break;
    case 'resume': setPaused(false); break;
    case 'buzzer': {
      const game = state.game;
      if(!game.turn.buzzer) break;
      game.turn.log.push({card:game.turn.buzzer, kind:value});
      award(game, game.index, value, 1);
      game.turn.buzzer = null;
      save(); refresh(); break;
    }
    case 'adjust': adjust(index, Number(value)); break;
    case 'next-turn':
      if(state.game.index + 1 >= state.game.total){ finish(false); break; }
      state.game.index++; state.game.phase = 'intro'; save(); show(); break;
    case 'end-now':
      if(confirm('End the game and show the scores?')) finish(true);
      break;
    case 'quit-game':
      if(btn.dataset.done || confirm('Quit this game? It will not be saved to the scorebook.')){ state.game = null; save(); show(); }
      break;
    case 'again': newGame(true); break;
    case 'share': share({text:resultsText(state.game)}, 'Scores copied'); break;
  }
});
let nameTimer = null;
document.addEventListener('input', event => {
  const input = event.target;
  if(input.dataset.player !== undefined){
    state.players[Number(input.dataset.player)] = input.value;
    store(); renderTeams();
    clearTimeout(nameTimer);
    nameTimer = setTimeout(save, net.code ? 500 : 0);
  }
  else if(input.id === 'own-cards'){ state.custom = input.value; save(); renderSetup(); }
  else if(input.id === 'twist-toggle'){ state.twists = input.checked; save(); }
});
/* Phones only let a page make sound after a tap, and a waiting phone may not have made any yet. */
document.addEventListener('pointerdown', () => {
  if(!state.sound) return;
  try{
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    if(audio.state === 'suspended') audio.resume();
  }catch(e){}
});
document.addEventListener('keydown', event => {
  if(event.key === 'Escape'){ modal('rules-modal', false); modal('scorebook-modal', false); }
  if(event.key === 'Enter' && event.target.id === 'name-input'){ const name = event.target.value; event.target.blur(); joinAs(name); }
});
document.addEventListener('visibilitychange', () => {
  /* Alone, a hidden phone stops the clock. In a room the others play on. */
  if(document.hidden){ if(!net.code) setPaused(true); return; }
  keepAwake(!!state.game && state.game.phase !== 'results');
  if(net.code){ if(!net.ws || net.ws.readyState > 1) connect(net.code, net.creating); else ping(); }
});

$('own-cards').value = state.custom || '';
/* A reload mid-turn on one phone comes back paused with the same card and time. */
if(!state.room && state.game && state.game.phase === 'play' && !state.game.turn.paused){
  state.game.turn.paused = true;
}
catchUp();
const linked = (new URLSearchParams(location.search).get('room') || '').toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
if(linked.length === 4){
  if(linked !== state.room){ state.mine = []; state.game = null; }
  connect(linked, false);
}else if(state.room) connect(state.room, false);
else show();