'use strict';
// Live game. The small 320x240 frame runs the turn-taking. Every score is read from the camera's own pixels round
// the G, by the same print reader and measurer as the photo page, as the middle of the three sharpest pictures
// from the last second of the count. Who plays next, undo and the knockout all come from one saved list of events (play.js).
const $ = id => document.getElementById(id);
const {W, H} = Vision;
const video = $('video'), screen = $('screen'), display = screen.getContext('2d');
const buffer = document.createElement('canvas'); buffer.width = W; buffer.height = H;
const camera = buffer.getContext('2d', {willReadFrequently: true});
const close = document.createElement('canvas'), closeUp = close.getContext('2d', {willReadFrequently: true});
const stageDemo = document.createElement('canvas'); stageDemo.width = 3*W; stageDemo.height = 3*H;
const demoPaint = stageDemo.getContext('2d');
const SAVE = 'split-game-v2';

let count = 3, showBands, heightMM, seconds, demo = false, stream, loop, request = 0, wakeLock = null;
let state = 'setup', since = 0, empty, emptySince = null, lastVideo = -1, lastFrameAt = 0, lastTick = 0, keepScoreFrame = false, source = null, stalled = false;
let game = null, st = null, ref = null, last = null, fails = 0, misses = 0, saidFull = false, replaceLast = false;
let blocked = null, anchor = null, anchorAt = 0, busy = false, job = 0, lastLook = 0, deadline = 0, lookKind = null, keep = null, blendAt = 0, nagged = 0, seen = {}, demoLine = null, lastGlass = null;
// Two ways to hold the phone: fixed in the holder (hands-free turns), or hand-held (aim, tap, pass the phone).
let mode = 'holder', format = 'round';
try { if (localStorage.getItem('split-mode') === 'hand') mode = 'hand'; if (localStorage.getItem('split-format') === 'knockout') format = 'knockout'; } catch (error) { /* defaults */ }
const NOTES = {holder: 'Phone in the holder. Begin with the empty holder in view, then the camera asks for a full glass to find the G.', hand: 'No holder needed. Each player aims the phone at their glass and taps to score, then passes it on.'};
const FORMATS = {round: 'Everyone has one glass. Closest to the G wins.', knockout: 'Two players at a time. The closer glass goes through. 4 to 32 players.'};
function setMode(next) {
  mode = next; for (const b of $('mode').children) b.setAttribute('aria-pressed', b.dataset.mode === mode);
  $('mode-note').textContent = NOTES[mode];
  try { localStorage.setItem('split-mode', mode); } catch (error) { /* not saved */ }
}
function setFormat(next) {
  format = next; for (const b of $('format').children) b.setAttribute('aria-pressed', b.dataset.format === format);
  $('format-note').textContent = FORMATS[format]; $('second-row').hidden = format !== 'knockout';
  try { localStorage.setItem('split-format', format); } catch (error) { /* not saved */ }
}
for (const b of $('mode').children) b.onclick = () => setMode(b.dataset.mode);
for (const b of $('format').children) b.onclick = () => setFormat(b.dataset.format);
setMode(mode); setFormat(format);
const hand = () => mode === 'hand' && !demo;

const picks = [];
for (let n = 2; n <= 9; n++) {
  const btn = document.createElement('button');
  btn.type = 'button'; btn.textContent = n; btn.className = 'pick'; btn.setAttribute('aria-pressed', n === count);
  btn.setAttribute('aria-label', n + ' players');
  btn.onclick = () => { count = n; picks.forEach(b => b.setAttribute('aria-pressed', Number(b.textContent) === n)); };
  picks.push(btn); $('players').append(btn);
}
// The players: typed names if there are any, otherwise Player 1, Player 2…
function roster() {
  const typed = $('names').value.split(/[,\n]/).map(n => n.trim().slice(0, 24)).filter(Boolean);
  if (typed.length >= 2) return typed.map((n, i) => typed.indexOf(n) === i ? n : n + ' ' + (i + 1));
  return Array.from({length: count}, (_, i) => 'Player ' + (i + 1));
}

// ---- Voice: one line at a time (play.js) ------------------------------------------------------
const speech = 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined' ? window.speechSynthesis : null;
const talker = Play.voice({
  speak(text, started, ended) { const u = new SpeechSynthesisUtterance(text); u.rate = 1.05; u.onstart = started; u.onend = ended; u.onerror = ended; speech.speak(u); },
  cancel() { speech.cancel(); }}, () => sounds.play('tick'));
const speakOn = () => speech && $('speak').checked && !demo && !document.hidden;
function voice(line, urgent) { if (speakOn()) talker.say(line, urgent); }

function enter(next, now) { state = next; since = now; emptySince = null; nagged = 0; $('ticks').hidden = !(next === 'check' || next === 'clear') || mode === 'hand'; }
// title and hint go on the page (and to screen readers). spoken: a line to say out loud; urgent lines cut in.
function say(title, hint, spoken, urgent) {
  hint = demo ? 'Simulation plays automatically. Just watch the screen.' : hint;
  $('instruction').textContent = title; $('hint').textContent = hint;
  $('announce').textContent = title + '. ' + hint; chips();
  if (spoken) voice(spoken === true ? title : spoken, urgent);
}
// One chip per player above the picture (everyone once), or the two players of the match (knockout).
function chips() {
  if (!st) { $('turns').replaceChildren(); return; }
  const who = st.format === 'knockout' ? (st.match ? [st.match.a, st.match.b] : []) : st.names;
  $('turns').replaceChildren(...who.map(name => {
    const li = document.createElement('li'), turn = st.format === 'knockout' ? st.have[name] : st.turns.find(t => t.player === name);
    li.textContent = turn ? pts(turn) : short(name);
    li.className = turn ? 'done' : name === st.current && !['empty', 'check', 'clear'].includes(state) ? 'now' : '';
    li.title = name; return li;
  }));
}
const short = name => /^Player \d+$/.test(name) ? 'P' + name.slice(7) : name.length > 9 ? name.slice(0, 8) + '…' : name;
function show(view) {
  for (const id of ['setup', 'play', 'out']) $(id).hidden = id !== view;
  document.body.dataset.view = view; // the banner folds away while a round is on
  const heading = {setup: $('setup-title'), play: $('instruction'), out: $('winner')}[view];
  heading.focus({preventScroll: view !== 'setup'});
}
async function keepAwake(on) {
  try {
    if (on && navigator.wakeLock && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
    else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (error) { console.warn('Screen wake lock unavailable', error); }
}
function stopFeed() { clearInterval(loop); if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; video.srcObject = null; keepAwake(false); }
function fixes() {
  const on = state !== 'setup' && state !== 'finished' && !demo && game;
  $('undo').hidden = !(on && game.canUndo()); $('recheck').hidden = !(on && !hand() && !['empty', 'check'].includes(state));
  $('wrong').hidden = !(on && lastGlass && ['lift', 'shown', 'wait', 'aim'].includes(state) && Play.takers(st, lastGlass.player).length);
  $('gone').hidden = !(on && st && st.current && ['wait', 'aim'].includes(state) && st.names.length - st.left.size > 2);
  if ($('wrong').hidden) $('takers').hidden = true;
  if (st && st.current) $('gone').textContent = st.current + ' has left';
}
function configure() {
  request++; job++; busy = false; sounds.stop(); talker.stop(); stopFeed(); state = 'setup'; show('setup'); document.body.classList.remove('turned');
  $('leader').replaceChildren(); $('fine').hidden = true; $('draw').hidden = true; $('manual').hidden = true; $('byhand').hidden = true; $('message').textContent = ''; $('phase').textContent = 'Round setup'; $('start').disabled = false; $('skip').hidden = true; $('shoot').hidden = true; $('ticks').hidden = true; fixes(); offerResume();
}
function persist() {
  if (demo || !game) return;
  try { localStorage.setItem(SAVE, JSON.stringify({start: game.start, mode, events: game.events.map(({photo, ...rest}) => rest), at: Date.now()})); } catch (error) { console.warn('Could not save the game', error); }
}
function offerResume() {
  let saved = null; try { saved = JSON.parse(localStorage.getItem(SAVE)); } catch (error) { /* nothing saved */ }
  let open = false; try { open = !!saved && !Play.create(saved.start, saved.events).state().done; } catch (error) { open = false; }
  $('resume').hidden = !open; $('resume').onclick = () => start(false, saved);
  if (open) $('resume').textContent = 'Carry on the last game · ' + (saved.start.format === 'knockout' ? 'knockout' : 'everyone once') + ', ' + saved.start.names.length + ' players';
}

// Each camera failure has its own cause and its own way out.
function cameraHelp(error) {
  const photo = ' Or use a photo instead.';
  let framed = false; try { framed = window.top !== window.self; } catch (blocked) { framed = true; }
  if (framed && error && (error.name === 'NotAllowedError' || error.name === 'SecurityError' || error.name === 'Unsupported'))
    return 'The camera is switched off in this embedded preview. Run the simulation or score a photo here. The live camera works when the site is opened at its own https address.';
  switch (error && error.name) {
    case 'NotAllowedError': case 'SecurityError':
      return 'Camera access is blocked. Allow the camera for this site in your browser settings (the lock or “aA” icon by the address), then tap Play with my camera.' + photo;
    case 'NotFoundError': case 'OverconstrainedError':
      return 'No usable camera was found on this device.' + photo;
    case 'NotReadableError': case 'AbortError':
      return 'The camera is busy in another app or tab. Close it there, then try again.' + photo;
    case 'Insecure':
      return 'The camera only works on a secure (https) page. Open the site with https, or use a photo instead.';
    case 'Timeout':
      return 'The camera did not answer. If a permission prompt is open, choose Allow, then try again.' + photo;
    default:
      return 'This browser did not provide a camera. If you opened the link inside another app, open it in Safari or Chrome.' + photo;
  }
}
async function openCamera(video) {
  let timer;
  const wait = new Promise((_, reject) => { timer = setTimeout(() => reject({name: 'Timeout'}), 15000); });
  const ask = navigator.mediaDevices.getUserMedia({audio: false, video});
  try { return await Promise.race([ask, wait]); }
  catch (error) { ask.then(late => late.getTracks().forEach(t => t.stop()), () => {}); throw error; }
  finally { clearTimeout(timer); }
}
async function start(isDemo, saved) {
  const id = ++request; job++; busy = false; stopFeed(); demo = isDemo; empty = null; ref = null; last = null; lastGlass = null; fails = 0; misses = 0; anchor = null; seen = {};
  if (saved) setMode(saved.mode === 'hand' ? 'hand' : 'holder');
  heightMM = Number($('physical').value) || null; seconds = Number($('seconds').value); showBands = $('bands').checked;
  lastVideo = -1; stalled = false; $('message').textContent = ''; $('skip').hidden = true;
  try {
    const names = isDemo ? ['Player 1', 'Player 2', 'Player 3'] : roster();
    const begin = saved ? saved.start : {format: isDemo ? 'round' : format, names: !isDemo && format === 'knockout' ? Play.shuffle(names) : names, second: $('second').checked};
    game = Play.create(begin, saved ? saved.events : []); st = game.state();
  } catch (error) { $('message').textContent = error.message + '.'; $('message').focus(); return; }
  $('start').disabled = true;
  sounds.stop(); sounds.unlock(); talker.stop(); keepScoreFrame = false; $('key').hidden = true; $('badge').hidden = true;
  if (speakOn()) try { speech.speak(new SpeechSynthesisUtterance(' ')); } catch (error) { /* stays silent */ } // the first words must follow a tap, or phones stay silent
  try {
    if (!isDemo) {
      if (!window.isSecureContext) throw {name: 'Insecure'};
      if (!navigator.mediaDevices?.getUserMedia) throw {name: 'Unsupported'};
      $('message').textContent = 'Waiting for the camera… Pictures stay on this device.';
      const size = $('sharp').checked ? {width: {ideal: 3840}, height: {ideal: 2160}} : {width: {ideal: 1920}, height: {ideal: 1080}};
      let media = await openCamera({facingMode: {ideal: 'environment'}, ...size});
      if (request !== id) { media.getTracks().forEach(t => t.stop()); return; }
      // Hold the main back lens, so the phone cannot switch to another lens when the glass is close.
      try {
        const want = Play.camera(await navigator.mediaDevices.enumerateDevices()), have = media.getVideoTracks()[0].getSettings().deviceId;
        if (want && want !== have) { media.getTracks().forEach(t => t.stop()); media = await openCamera({deviceId: {exact: want}, ...size}); }
      } catch (error) { console.warn('Could not choose the lens', error); if (!media.active) media = await openCamera({facingMode: {ideal: 'environment'}, ...size}); }
      if (request !== id) { media.getTracks().forEach(t => t.stop()); return; }
      stream = media; video.srcObject = media; await video.play();
      steady(media.getVideoTracks()[0]);
      keepAwake(true);
      if (typeof Wordmark !== 'undefined') Wordmark.ready(); // start fetching the print reader now
    }
    if (request !== id) return;
    $('message').textContent = ''; list(); show('play');
    $('phase').textContent = isDemo ? 'Demo round' : 'Set-up check';
    $('stop').textContent = isDemo ? 'Exit simulation' : 'Leave camera';
    lastFrameAt = performance.now(); $('shoot').hidden = !hand();
    if (hand()) { title(); aim(); }
    else relearn(performance.now(), false);
    loop = setInterval(tick, 100);
  } catch (error) {
    if (request !== id) return;
    console.warn('Camera start failed', error);
    configure(); $('message').textContent = cameraHelp(error); $('message').focus();
  }
}
// Where the browser allows it, stop the camera from re-tuning itself mid-round.
function steady(track) {
  try {
    const can = track.getCapabilities ? track.getCapabilities() : {}, advanced = {};
    if (can.focusMode && can.focusMode.includes('continuous')) advanced.focusMode = 'continuous';
    if (can.whiteBalanceMode && can.whiteBalanceMode.includes('continuous')) advanced.whiteBalanceMode = 'continuous';
    if (Object.keys(advanced).length) track.applyConstraints({advanced: [advanced]}).catch(error => console.warn('Camera tuning unavailable', error));
  } catch (error) { console.warn('Camera tuning unavailable', error); }
}
function title() { $('phase').textContent = (demo ? 'Demo · ' : '') + (st.format === 'knockout' ? (st.match ? st.match.name : 'Knockout') : st.names.length + ' players') + (hand() ? ' · hand-held' : ''); }
// Start the set-up again: learn the empty holder, then check a full glass. The game itself is untouched.
function relearn(now, bumped) {
  job++; busy = false; ref = null; anchor = null; keepScoreFrame = false; $('badge').hidden = true; $('key').hidden = true; seen = {}; paintTicks();
  enter('empty', now); $('phase').textContent = demo ? 'Demo round' : 'Set-up check';
  say(bumped ? 'The view has changed' : 'Clear the holder', bumped ? 'Take the glass out. The camera will check the set-up again. Nobody loses a turn.' : 'Keep the phone fixed. The camera will learn the empty view.', bumped ? 'The view has changed. Take the glass out.' : null);
  fixes();
}

// ---- Frames -------------------------------------------------------------------------------
const DEMO_G = {l: 133, r: 172, t: 104, b: 146};
function paintDemo(now) {
  const c = demoPaint; c.save(); c.scale(3, 3);
  c.fillStyle = '#718878'; c.fillRect(0, 0, W, H);
  const full = state === 'check' && now - since > 600 || state === 'clear' && now - since < 900;
  const played = state === 'wait' && now - since > 700 || state === 'count' || state === 'score' || state === 'lift' && now - since < 1300;
  demoLine = null;
  if (full || played) {
    c.fillStyle = '#30221c'; c.fillRect(78, 0, 164, H);
    demoLine = full ? 18 : 125 + [-8, 1, 12, 5, -19, 4, 14, 3, 9][st.glasses.length - (state === 'lift' ? 1 : 0)];
    c.fillStyle = '#ceb892'; c.fillRect(78, 0, 164, demoLine);
    c.font = 'bold 59px Georgia, serif'; c.fillStyle = '#fff8dc'; c.fillText('G', 133, 145);
  }
  c.restore();
}
// The part of the camera picture that fills the 4:3 frame, and how many camera pixels make one frame pixel.
function getFrame(now) {
  if (demo) { paintDemo(now); source = {el: stageDemo, x: 0, y: 0, scale: 3, flip: false}; }
  else {
    if (video.readyState < 2 || video.currentTime === lastVideo) return null;
    lastVideo = video.currentTime;
    const w = video.videoWidth, h = video.videoHeight; if (!w || !h) return null;
    const sw = Math.min(w, h*4/3), sh = sw*3/4;
    source = {el: video, x: (w - sw)/2, y: (h - sh)/2, scale: sw / W, flip: $('flip').checked};
  }
  region(camera, 0, 0, W, H, W, H);
  return camera.getImageData(0, 0, W, H);
}
// Draw part of the frame (in frame coordinates) from the full-resolution picture.
function region(ctx, x, y, w, h, outW, outH) {
  const s = source.scale;
  ctx.save();
  if (source.flip) { ctx.translate(outW, outH); ctx.rotate(Math.PI); x = W - x - w; y = H - y - h; }
  ctx.drawImage(source.el, source.x + x*s, source.y + y*s, w*s, h*s, 0, 0, outW, outH);
  ctx.restore();
}
// A full-detail picture of part of the frame: {data, w, h, k, x, y}. k is picture pixels per frame pixel.
function grab(x, y, w, h, most = 900000) {
  const k = Math.max(1, Math.min(source.scale, Math.sqrt(most / (w*h)))), outW = Math.round(w*k), outH = Math.round(h*k);
  if (close.width !== outW || close.height !== outH) { close.width = outW; close.height = outH; }
  region(closeUp, x, y, w, h, outW, outH);
  return {data: closeUp.getImageData(0, 0, outW, outH).data, w: outW, h: outH, k, x, y, line: demoLine};
}
// The cut-out every score is read in: the G, the word after it, and room above and below for a wide miss.
function cropFor(g, wordRight) {
  const h = g.b - g.t, x = Math.max(0, Math.floor(g.l - 1.6*h)), x2 = Math.min(W, Math.ceil(Math.max(wordRight || 0, g.r + 5*h) + .6*h));
  const y = Math.max(0, Math.floor(g.t - 3.3*h)), y2 = Math.min(H, Math.ceil(g.b + 2.9*h));
  return {x, y, w: x2 - x, h: y2 - y};
}
// Read one picture: is the word there, where is the G, and where are the lip and the foam. Everything comes back in frame coordinates.
async function readShot(shot) {
  if (demo) { // the simulation has no printed word; it reports what it painted
    await new Promise(resolve => setTimeout(resolve, 60));
    if (shot.line == null) return {word: false, reason: 'no-word'};
    const g = DEMO_G, size = g.b - g.t, bar = g.t + .54*size, look = {word: true, letters: 8, g, wordRight: g.r};
    if (shot.line < g.t - 1.5*size) return {...look, reason: 'no-foam-edge'};
    return {...look, percent: (bar - shot.line)*100/size, sigmaPx: .4*shot.k, px: size*shot.k, mark: {...g, h: size, target: bar - .5}, foam: shot.line};
  }
  const r = await Vision.readWord(Vision.still(shot.data, shot.w, shot.h), {x0: 0, y0: 0, x1: shot.w, y1: shot.h}, Wordmark);
  const fx = v => v / shot.k + shot.x, fy = v => v / shot.k + shot.y;
  if (!r.lines.length) {
    if (!r.found) return {word: false, reason: r.reason, detail: r.detail};
    return {word: true, letters: r.row, sure: r.quality, text: r.read, reason: r.reason, wordRight: fx(r.wordRight), g: {l: fx(r.found.l), r: fx(r.found.r), t: fy(r.found.t), b: fy(r.found.b)}};
  }
  const [top, bottom, bar, foam] = r.lines, size = bottom - top, g = {l: fx(r.box.l), r: fx(r.box.r), t: fy(top), b: fy(bottom)};
  return {word: true, letters: r.row, sure: r.quality, text: r.read, wordRight: fx(r.wordRight), g, percent: (bar - foam)*100/size, sigmaPx: r.sigma, px: size, hidden: r.hidden, measured: r.measured,
    mark: {...g, h: size / shot.k, target: fy(bar) - .5}, foam: fy(foam)};
}

// ---- Drawing ------------------------------------------------------------------------------
function stroke(color, dash, width, path) {
  display.setLineDash(dash); display.beginPath(); path();
  display.lineWidth = width + 2; display.strokeStyle = '#17362b'; display.stroke(); // dark halo: visible on foam and glare
  display.lineWidth = width; display.strokeStyle = color; display.stroke();
}
function render(g, foam) {
  screen.width = 2*W; screen.height = 2*H; display.drawImage(buffer, 0, 0, 2*W, 2*H); display.save(); display.scale(2, 2);
  if (!g) stroke('#f5dda0', [3, 4], 1.2, () => display.rect(102, 59, 116, 122));
  else {
    if (showBands) for (const [size, color] of [[1, 'rgba(239,141,67,.13)'], [.5, 'rgba(255,210,86,.18)'], [.1, 'rgba(72,225,139,.34)']]) {
      display.fillStyle = color; display.fillRect(g.l - 20, g.target - size*g.h, g.r - g.l + 40, 2*size*g.h);
    }
    stroke('#ffdd86', [], 1, () => display.rect(g.l - 2, g.t - 2, g.r - g.l + 4, g.h + 3));
    const line = (y, color, dash) => stroke(color, dash, 1.5, () => { display.moveTo(g.l - 22, y); display.lineTo(g.r + 22, y); });
    line(g.target + .5, '#f7f1d7', []);
    if (foam != null) line(foam, '#ffbc78', [5, 3]);
  }
  display.restore();
}

// ---- Scoring ------------------------------------------------------------------------------
const describe = turn => Scoring.describe(turn, heightMM);
function row(place, name, why, pts, extra) {
  const li = document.createElement('li'), a = document.createElement('span'), b = document.createElement('strong'), c = document.createElement('span'), d = document.createElement('b');
  a.className = 'place'; a.textContent = place; b.textContent = name; c.className = 'why'; c.textContent = why; d.className = 'pts'; d.textContent = pts; li.append(a, b, c, d);
  if (extra) { const s = document.createElement('small'); s.textContent = extra; li.append(s); }
  return li;
}
const pts = g => g && Scoring.scored(g) ? Scoring.big(g) : '–', mmOf = g => pts(g);
// The whole draw as a picture: one column per round, the match being played outlined.
function drawBracket() {
  $('draw').hidden = st.format !== 'knockout'; if (st.format !== 'knockout') return;
  const t = st.bracket, done = Object.fromEntries(st.results.map(r => [r.id, r]));
  const from = src => 'seed' in src ? '' : ('w' in src ? 'Winner of ' : 'Loser of ') + t.byId[src.w || src.l].name;
  const line = (m, src, glass) => { const name = Bracket.who(t, src), span = document.createElement('span'), a = document.createElement('i'), b = document.createElement('b'); a.style.fontStyle = 'normal';
    a.textContent = name === null ? 'Free pass' : name === undefined ? from(src) : name; b.textContent = glass ? pts(glass) : '';
    span.className = name == null ? 'wait' : m.done ? (m.winner === name ? 'won' : 'out') : ''; span.append(a, b); return span; };
  const box = m => { const d = document.createElement('div'), r = done[m.id]; d.className = 'tie' + (st.match && st.match.id === m.id ? ' now' : ''); d.append(line(m, m.a, r && r.glassA), line(m, m.b, r && r.glassB)); return d; };
  const side = (title, key) => { const ms = t.matches.filter(m => m.side === key); if (!ms.length) return [];
    const h = document.createElement('h3'), row = document.createElement('div'); h.textContent = title; row.className = 'rounds';
    for (const r of [...new Set(ms.map(m => m.round))].sort((a, b) => a - b)) { const col = document.createElement('div'), label = document.createElement('small'), these = ms.filter(m => m.round === r).sort((a, b) => a.id.localeCompare(b.id, undefined, {numeric: true}));
      label.textContent = these[0].name.replace(/( ·)? \d+$/, ''); col.append(label, ...these.map(box)); row.append(col); }
    return [h, row]; };
  $('draw-body').replaceChildren(...side(t.second ? 'Main draw' : 'Knockout', 'W'), ...side('Second chance', 'L'), ...side('Final', 'F'));
}
function list() {
  drawBracket();
  if (st.format === 'knockout') {
    const rows = st.results.slice().reverse().map(r => row('✓', r.name, r.walkover ? r.winner + ' goes through · walkover' : r.winner + ' beat ' + (r.winner === r.a ? r.b : r.a), r.walkover ? '' : pts(r.winner === r.a ? r.glassA : r.glassB),
      r.walkover ? '' : r.a + ' ' + mmOf(r.glassA) + ' · ' + r.b + ' ' + mmOf(r.glassB) + (r.ties ? ' · after ' + r.ties + ' tie' + (r.ties > 1 ? 's' : '') : '')));
    if (st.match) rows.unshift(row('▶', st.match.name, st.match.a + ' v ' + st.match.b, '', st.tie ? 'Too close to call. One more glass each.' : ''));
    $('leader').replaceChildren(...rows); $('fine').hidden = true; return [];
  }
  const rows = st.table;
  $('leader').replaceChildren(...rows.map(r => row(Scoring.scored(r) ? r.rank : '–', r.player, Scoring.verdict(r), pts(r))));
  // The measurements stay available, below the scores, for anyone who scrolls for them.
  $('fine').hidden = !rows.some(Scoring.scored);
  $('fine-list').replaceChildren(...rows.filter(Scoring.scored).map(r => { const li = document.createElement('li'); li.textContent = r.player + ' · ' + describe(r) + ' · ' + Scoring.confidence(r); return li; }));
  return rows;
}
// Put one glass into the game, then say what it means.
function record(turn, now) {
  fails = 0; $('skip').hidden = true; $('byhand').hidden = true; byHand = null;
  // A glass that reads the same as the one before might be the same glass put back. Two good splits also look alike,
  // so it is scored for the player whose turn it is, and the players are told how to put it right.
  const twin = replaceLast && lastGlass ? ' Reads the same as ' + lastGlass.player + '’s glass. If it is the same glass, tap Undo.' : ''; replaceLast = false;
  const who = st.current, before = st.results.length, tiesBefore = st.tie;
  st = game.add({type: 'glass', player: who, ...turn}); lastGlass = st.glasses.concat(st.held).find(g => g.id === game.events[game.events.length - 1].id) || {player: who, id: game.events[game.events.length - 1].id};
  last = Scoring.scored(turn) ? {h: turn.percent / 100, spread: (turn.sigma || 0) / 100, leftAt: null} : null;
  persist(); list(); title();
  const good = Scoring.scored(turn), head = who + (good ? ' · ' + mmOf(turn) + ' ' + Scoring.side(turn) : ' · no score'), spoken = good ? who + ', ' + pts(turn).replace('.', ' point ') + ', ' + Scoring.side(turn) + '.' : who + ', no score.';
  let more = '', extra = '';
  if (st.format === 'knockout') {
    const done = st.results[before];
    if (done) { more = done.winner + ' wins ' + done.name + '. '; extra = ' ' + done.winner + ' wins.'; }
    else if (st.tie > tiesBefore) { more = 'Too close to call. One more glass each. '; extra = ' Too close to call. One more each.'; }
  }
  if (st.done) return finish(now, head);
  sounds.play(good ? 'scored' : 'review');
  if (hand()) {
    enter('shown', now); $('shoot').textContent = 'Next: ' + st.current; $('shoot').disabled = false;
    say(head, (good ? Scoring.verdict(turn) + '. ' : '') + more + 'Pass the phone to ' + st.current + '.' + twin, spoken + extra, true);
    if (!good) { keepScoreFrame = false; aim(); }
  } else { enter('lift', now); say(head, (good ? Scoring.verdict(turn) + '. ' : '') + more + 'Lift the glass.' + twin, spoken + extra, true); }
  fixes();
}
function finish(now, head) {
  enter('finished', now); stopFeed(); $('shoot').hidden = true; fixes();
  $('phase').textContent = demo ? 'Demo result' : 'Final result';
  const knock = st.format === 'knockout', rows = knock ? [] : st.table, winners = knock ? [] : rows.filter(r => r.rank === 1 && Scoring.scored(r));
  const best = knock ? (st.results.filter(r => !r.walkover).pop() || null) : winners[0];
  const text = knock ? (st.champion ? st.champion + ' wins the knockout' : 'Nobody left to play') : !best ? 'No readable splits this round' : winners.length === 1 ? best.player + ' wins' : winners.map(r => r.player).join(' & ') + ' tie';
  $('winner').textContent = text;
  sounds.play(knock || winners.length === 1 ? 'winner' : 'tie'); voice((head ? head.replace(' · ', ', ') + '. ' : '') + text + '.', true);
  const featured = knock ? (best ? [best.glassA, best.glassB].filter(g => g && g.photo).sort((a, b) => (b.player === best.winner) - (a.player === best.winner)) : []) : (winners.length > 1 ? winners : rows.slice(0, 2)).filter(r => r.photo);
  $('final-photos').replaceChildren(...featured.map(r => {
    const figure = document.createElement('figure'), image = document.createElement('img'), label = document.createElement('figcaption');
    image.src = r.photo; image.alt = 'Scored picture for ' + r.player + ' showing the G lip and the foam line';
    const won = knock ? r.player === best.winner : winners.some(w => w.player === r.player);
    label.textContent = (won ? (winners.length > 1 ? 'Joint winner' : 'Winner') : 'Runner-up') + ' · ' + r.player + ' · ' + mmOf(r) + ' ' + Scoring.side(r);
    figure.append(image, label); return figure;
  }));
  const top = knock ? (best ? (best.winner === best.a ? best.glassA : best.glassB) : null) : best;
  $('top-score').hidden = !top || !Scoring.scored(top); if (top && Scoring.scored(top)) $('top-score').firstChild.textContent = pts(top);
  $('winning').textContent = knock ? (best ? best.name + ' · ' + best.a + ' ' + mmOf(best.glassA) + ' · ' + best.b + ' ' + mmOf(best.glassB) : '') : !best ? 'Every turn was skipped.' : winners.length === 1 ? Scoring.verdict(best) : 'Too close for the camera to separate · ' + winners.map(r => r.player + ' ' + mmOf(r)).join(', ') + '.';
  $('badge').hidden = true; $('again').textContent = knock ? 'New knockout · same players' : 'Rematch · same players';
  show('out'); persist();
  if (!demo) try { localStorage.setItem('split-live-result', JSON.stringify({rules: 4, title: text, summary: $('winning').textContent})); }
  catch (error) { console.warn('Could not save the round', error); }
}
// Say what went wrong, and what to change, rather than one retry message for everything.
const TROUBLE = {
  'lifted': ['Too soon', 'Keep the glass in the holder until the score appears.'],
  'no-word': ['Can’t read the word on the glass', 'Turn the G to the camera and keep hands off the print.'],
  'lost-g': ['Lost sight of the G', 'Face the G toward the lens and use the same glass design as the check glass.'],
  'no-liquid': ['No dark drink beside the G', 'The camera needs a dark drink under a pale head. If the level is far below the G, skip this turn.'],
  'no-foam-edge': ['Foam line not clear', 'Let the head settle and keep hands and reflections off the glass, then reseat it.'],
  'low-contrast': ['Not enough contrast', 'Add light from the front, or turn the glass away from glare, then reseat it.'],
  'too-few-columns': ['Glass too close to the edge', 'Centre the glass in the holder so the camera can see both sides of the G.'],
  'unsteady': ['The level was still moving', 'Let the foam settle and keep the table still, then reseat the glass.'],
  'no-letter': ['No G in view', 'Fill the box with the glass and turn the G to face the phone.'],
  'too-small': ['Too far away', 'Move closer until the G is easy to see.'],
  'not-g': ['Print found, but no clear G', 'Hold the phone level with the G and square to the glass.'],
  'unclear': ['Foam line too ragged', 'Let the head settle, steady the phone, and try again.'],
  'ambiguous': ['More than one glass in view', 'Aim at one glass only.']
};
function showScore(shown, score) {
  camera.putImageData(shown.raw, 0, 0); render(shown.mark, shown.foam);
  keepScoreFrame = true; $('key').hidden = false;
  $('badge').classList.toggle('top', shown.mark.target > .7*H); $('badge').firstChild.textContent = pts(score); $('badge').lastChild.textContent = Scoring.side(score) + (Scoring.side(score) === 'on the line' ? '' : ' the lip') + ' · ' + Scoring.verdict(score).split(' · ')[0]; $('badge').hidden = false;
}
const middle = (good, score) => good.reduce((a, b) => Math.abs(a.percent - score.percent) <= Math.abs(b.percent - score.percent) ? a : b);
const asReading = (look, raw) => ({percent: look.percent, sigmaPx: look.sigmaPx, h: look.px, hidden: look.hidden, measured: look.measured, mark: look.mark, foam: look.foam, raw});

// ---- Hand-held play: aim, tap, pass the phone -----------------------------------------------
function aim() {
  keepScoreFrame = false; $('key').hidden = true; $('badge').hidden = true; $('shoot').textContent = 'Score my glass'; $('shoot').disabled = false;
  enter('aim', performance.now()); title();
  say(st.current + ' · Aim at your glass', 'Fill the box with the glass, G facing you, phone level with the G. Hold steady and tap Score my glass.', st.current + ', your glass.');
  fixes();
}
function troubleHand(reason) {
  sounds.play('review'); fails++; $('skip').hidden = fails < 2;
  const [head, tip] = TROUBLE[reason] || TROUBLE['no-foam-edge'];
  aim(); $('byhand').hidden = !byHand; say(head + ' · Try again', st.current + ' keeps this turn. ' + tip.replace(/,? ?then reseat (it|the glass)\.?/, '.'), head + '. Try again.');
}
async function shoot() {
  if (state === 'shown') { aim(); return; }
  if (state !== 'aim' || !source) return;
  const id = request; enter('reading', performance.now()); $('shoot').disabled = true; say('Reading…', 'Hold steady for a moment.'); fixes();
  // Three full-detail pictures a moment apart; the score is the middle of the ones that read.
  const good = [], reasons = [];
  for (let n = 0; n < 3; n++) {
    if (n) await new Promise(resolve => setTimeout(resolve, 160));
    if (request !== id) return;
    const shot = grab(0, 0, W, H, 1440*1080), lo = (region(camera, 0, 0, W, H, W, H), camera.getImageData(0, 0, W, H));
    let look; try { look = await readShot(shot); } catch (error) { console.warn('Reading failed', error); look = {word: false, reason: 'no-word'}; }
    if (request !== id || state !== 'reading') return;
    if (look.g) byHand = {shot, g: look.g};
    if (look.percent == null) { reasons.push(look.reason); if (!look.word && n === 0) break; continue; }
    good.push(asReading(look, lo));
  }
  if (!good.length) return troubleHand(reasons[reasons.length - 1]);
  const score = Scoring.combine(good);
  if (score.sigma > 8) return troubleHand('unclear');
  const shown = middle(good, score); showScore(shown, score);
  record({...score, estimated: good.some(r => r.measured === false), photo: screen.toDataURL('image/jpeg', .84)}, performance.now());
}

// ---- Holder play ------------------------------------------------------------------------------
function paintTicks(t) {
  for (const li of $('ticks').children) li.className = t && t[li.dataset.tick] === true ? 'yes' : '';
}
// At the check: read the word on a full-detail picture, either way up, and work out the four ticks.
async function check(f, now) {
  busy = true; const mine = job; lastLook = now;
  try {
    let shot = grab(0, 0, W, H, 1440*1080), look = await readShot(shot), turned = false;
    if (mine !== job) return;
    if (!look.word && !demo) { // perhaps the phone is upside down in the holder: turn the picture half a turn and read again
      const want = !$('flip').checked; source.flip = want; shot = grab(0, 0, W, H, 1440*1080); source.flip = !want;
      const again = await readShot(shot); if (mine !== job) return;
      if (again.word) { look = again; turned = true; $('flip').checked = want; empty.reverse(); anchor = null; } // the empty view, turned to match
    }
    seen.letters = look.word ? look.letters : 0;
    if (look.word) {
      const g = look.g, h = g.b - g.t, q = Vision.quality({data: Vision.gray(shot.data, shot.w*shot.h), w: shot.w, h: shot.h}, {l: (g.l - h - shot.x)*shot.k, r: ((look.wordRight || g.r + 4*h) - shot.x)*shot.k, t: (g.t - h - shot.y)*shot.k, b: (g.b + h - shot.y)*shot.k});
      Object.assign(seen, {gPx: h*source.scale, contrast: q.contrast, glare: q.glare, look, turned});
    }
  } catch (error) { console.warn('Check failed', error); seen.letters = 0; }
  finally { if (mine === job) busy = false; }
}
// A glass has arrived for a turn: one quick read says what kind of glass it is, while the count runs.
async function arrive(now) {
  busy = true; const mine = job; lookKind = null;
  try {
    const c = ref.crop, look = await readShot(grab(c.x, c.y, c.w, c.h)); if (mine !== job || state !== 'count') return;
    const kind = Play.kind({word: look.word, h: look.percent == null ? null : look.percent / 100}, ref.full, last, performance.now());
    if (kind === 'wrong way round') { misses++; return backToWait(misses >= 5 ? 'bump' : 'turn'); }
    if (kind === 'full') return backToWait('full');
    misses = 0; replaceLast = kind === 'same again'; lookKind = kind;
  } catch (error) { console.warn('Quick read failed', error); lookKind = 'played'; }
  finally { if (mine === job) busy = false; }
}
function backToWait(why) {
  const now = performance.now();
  if (why === 'bump') return relearn(now, true);
  enter('wait', now); blocked = {anchor, at: now, why}; sounds.play('review'); // no second try until the glass is moved
  if (why === 'full') say('That one’s full', st.current + ', take your drink first, then put the glass back.', saidFull ? null : 'That one’s full.');
  else if (why === 'soon') say('Too soon', st.current + ', put the glass back and leave it until the score appears.', 'Too soon.');
  else say('Turn the G to the camera', st.current + ' · the camera sees a glass but cannot read the word.', misses === 2 ? 'Turn the G to the camera.' : null);
  if (why === 'full') saidFull = true; fixes();
}
function call(now) {
  st = game.state(); if (st.done) return finish(now);
  keepScoreFrame = false; $('key').hidden = true; $('badge').hidden = true; title(); list();
  enter('wait', now); blocked = null; saidFull = false; misses = 0;
  const vs = st.format === 'knockout' ? st.match.name + ' · ' + st.match.a + ' v ' + st.match.b + '. ' : '';
  say(st.current + ' · Place your glass', vs + (fails ? 'Put the same glass back at its level. The camera will read it again.' : 'Glass in the holder, G facing the camera.'), st.current + ', your glass.');
  fixes();
}
function unreadable(now, reason) {
  sounds.play('review'); fails++; replaceLast = false;
  enter('lift', now);
  const [head, tip] = TROUBLE[reason] || TROUBLE['no-foam-edge'];
  say(head + ' · Lift and put it back', st.current + ' keeps this turn. ' + tip, head + '. Lift and put it back.');
  $('skip').hidden = fails < 2; $('byhand').hidden = !byHand; fixes();
}
// ---- Set the two lines by hand, on the sharpest picture of a glass the camera could not read ----
let byHand = null, hands = null;
function paintHand() {
  const {shot, lip, foam} = hands; screen.width = shot.w; screen.height = shot.h;
  display.putImageData(new ImageData(new Uint8ClampedArray(shot.data), shot.w, shot.h), 0, 0);
  const rule = (y, color, dash) => { display.setLineDash(dash); display.beginPath(); display.moveTo(0, y); display.lineTo(shot.w, y); display.lineWidth = Math.max(4, shot.h / 110); display.strokeStyle = '#17362b'; display.stroke(); display.lineWidth = Math.max(2, shot.h / 220); display.strokeStyle = color; display.stroke(); };
  rule(lip, '#ffffff', []); rule(foam, '#ffa238', [shot.w / 30, shot.w / 50]);
}
function openHand() {
  if (!byHand || !['lift', 'aim', 'wait'].includes(state)) return;
  const {shot, g} = byHand, gh = (g.b - g.t)*shot.k, lip = (g.t + .5*(g.b - g.t) - shot.y)*shot.k;
  hands = {shot, gh, lip, foam: lip - .4*gh, pick: 'lip', back: state}; job++; busy = false;
  enter('manual', performance.now()); keepScoreFrame = true; $('badge').hidden = true; $('key').hidden = false; $('manual').hidden = false; $('skip').hidden = true; $('byhand').hidden = true; $('shoot').hidden = true;
  say(st.current + ' · Set the lines by hand', 'White line: the top of the G’s lip. Orange line: the bottom of the foam.'); paintHand(); fixes();
}
function closeHand() { $('manual').hidden = true; $('shoot').hidden = !hand(); keepScoreFrame = false; $('key').hidden = true; }
function pickHand(which) { hands.pick = which; $('m-lip').setAttribute('aria-pressed', which === 'lip'); $('m-foam').setAttribute('aria-pressed', which === 'foam'); }
$('byhand').onclick = openHand;
$('m-lip').onclick = () => pickHand('lip'); $('m-foam').onclick = () => pickHand('foam');
$('m-up').onclick = () => { hands[hands.pick] -= .01*hands.gh; paintHand(); }; $('m-down').onclick = () => { hands[hands.pick] += .01*hands.gh; paintHand(); };
const moveHand = e => { if (state !== 'manual' || !hands || !(e.buttons || e.type === 'pointerdown')) return; e.preventDefault();
  const r = screen.getBoundingClientRect(), lift = e.pointerType === 'mouse' ? 0 : 40, turned = document.body.classList.contains('turned');
  const y = turned ? r.bottom - e.clientY - lift : e.clientY - r.top - lift; hands[hands.pick] = Math.max(0, Math.min(hands.shot.h - 1, y / r.height * hands.shot.h)); paintHand(); };
screen.addEventListener('pointerdown', moveHand); screen.addEventListener('pointermove', moveHand); screen.style.touchAction = 'none';
$('m-cancel').onclick = () => { const back = hands.back; closeHand(); hands = null; if (hand()) aim(); else { enter('lift', performance.now()); say(st.current + ' · Lift and put it back', 'Or skip this turn.'); $('skip').hidden = false; $('byhand').hidden = false; } fixes(); };
$('m-use').onclick = () => { const {lip, foam, gh} = hands, photo = screen.toDataURL('image/jpeg', .84); $('manual').hidden = true; $('shoot').hidden = !hand(); hands = null; byHand = null;
  record({percent: (lip - foam)*100/gh, sigma: 2, pixel: 100/gh, frames: 1, manual: true, photo}, performance.now()); };

// Score the glass from the sharpest pictures kept during the count.
async function score(now) {
  enter('score', now); busy = true; const mine = job, began = performance.now(), good = [], reasons = [];
  say('Reading…', st.current + ' · keep the glass in the holder.'); fixes();
  try {
    for (const frame of keep.kept) {
      if (good.length && performance.now() - began > 4000) break; // a slow phone still gives an answer
      let look; try { look = await readShot(frame.shot); } catch (error) { console.warn('Reading failed', error); look = {word: false, reason: 'no-word'}; }
      if (mine !== job || state !== 'score') return;
      if (look.percent == null) reasons.push(look.reason); else good.push(asReading(look, frame.raw));
    }
  } finally { if (mine === job) busy = false; }
  const at = performance.now();
  if (keep.kept[0]) byHand = {shot: keep.kept[0].shot, g: ref.g};
  if (!good.length) return unreadable(at, reasons[0] || 'no-foam-edge');
  const result = Scoring.combine(good);
  if (result.sigma > 6) return unreadable(at, 'unsteady');
  showScore(middle(good, result), result);
  record({...result, estimated: good.some(r => r.measured === false), photo: screen.toDataURL('image/jpeg', .84)}, at);
}
// Coaching while looking for the word on the check glass.
function coach(f) {
  const q = Vision.quality({data: f, w: W, h: H}, {l: 102, r: 218, t: 59, b: 181});
  if (q.mean < 40) return 'Too dark to read. Add light from the front.';
  if (q.glare > .3) return 'Strong glare on the glass. Turn it or shade the light.';
  return 'Turn the printed word toward the camera and keep the glass upright.';
}
function tick() {
  const now = performance.now();
  if (state === 'finished' || state === 'setup') return;
  const raw = getFrame(now);
  if (!raw) {
    // A frozen camera should say so instead of stalling silently.
    if (!demo && now - lastFrameAt > 3000 && !stalled) { stalled = true; say('Camera paused', 'No new pictures are arriving. Bring this page to the front, or leave and start the camera again.'); }
    return;
  }
  if (stalled) { stalled = false; say('Camera is back', 'Carry on.'); }
  lastFrameAt = now;
  if (state === 'aim') { render(null, null); return; }
  if (state === 'reading' || state === 'shown' || state === 'manual') return;
  const f = Vision.gray(raw.data);
  if (!anchor || Vision.difference(anchor, f) > 5) { anchor = f; anchorAt = now; }
  const stillFor = now - anchorAt, changed = empty ? Vision.difference(empty, f) : 0;
  let g = ref ? ref.mark : null;
  if (state === 'empty') {
    if (stillFor >= 600) { empty = f; blendAt = now; enter('check', now); say('Put a full glass in the holder', 'Turn the word on the glass toward the camera. The camera needs to see where the G is.', demo ? null : 'Put a full glass in the holder.'); paintTicks(); }
  } else if (state === 'check') {
    const occupied = changed > 10; if (!occupied) seen = {};
    if (occupied && stillFor >= 400 && !busy && now - lastLook > 700) check(f, now);
    const t = Play.ticks({still: stillFor >= 600, changed: occupied, letters: seen.letters || 0, gPx: seen.gPx || 0, contrast: seen.contrast || 0, glare: seen.glare || 0}); paintTicks(t);
    if (t.all && seen.look) {
      const look = seen.look, size = look.g.b - look.g.t;
      ref = {g: look.g, mark: look.mark || {...look.g, h: size, target: look.g.t + .54*size}, crop: cropFor(look.g, look.wordRight), full: {h: look.percent == null ? null : look.percent / 100}};
      document.body.classList.toggle('turned', !!$('flip').checked && !demo);
      enter('clear', now); sounds.play('seat'); say('Ready. Take the glass out.', (seen.turned ? 'The phone is upside down, so the page has been turned. ' : '') + (t.note || 'The game starts when the holder is empty.'), 'Ready. Take the glass out.'); paintTicks(t);
    } else if (occupied && now - since > 2500 && !demo) {
      const why = [t.still, t.glass, t.word, t.light].find(v => v !== true);
      if (typeof why === 'string' && now - since > 5000) $('hint').textContent = seen.letters ? why : coach(f);
    }
    g = seen.look ? {...seen.look.g, h: seen.look.g.b - seen.look.g.t, target: seen.look.g.t + .54*(seen.look.g.b - seen.look.g.t)} : null;
  } else if (state === 'clear' || state === 'lift') {
    if (changed < 12) {
      emptySince ??= now;
      if (now - emptySince >= 400) { if (last && last.leftAt == null) last.leftAt = now; paintTicks(); call(now); }
    } else { emptySince = null; if (state === 'lift' && now - since > 10000 && !nagged) { nagged = 1; say($('instruction').textContent, 'Lift your glass.', 'Lift your glass.'); } }
  } else if (state === 'wait') {
    if (changed > 14) {
      if (blocked && blocked.why === 'turn' && blocked.anchor === anchor && now - blocked.at > 15000) { relearn(now, true); return; } // nothing moved and still no word: the phone was bumped
      if (stillFor >= 300 && !busy && !(blocked && blocked.anchor === anchor)) { blocked = null;
        deadline = now + seconds*1000; keep = Play.sharpest(3); lastTick = seconds; enter('count', now); sounds.play('seat');
        say('Hold still · ' + seconds, st.current + ' · leave the glass until the score appears.'); arrive(now); fixes();
      }
    } else {
      blocked = null;
      if (misses || saidFull) { misses = 0; saidFull = false; say(st.current + ' · Place your glass', 'Glass in the holder, G facing the camera.'); }
      if (changed < 6 && now - blendAt > 10000) { blendAt = now; for (let i = 0; i < empty.length; i++) empty[i] = .9*empty[i] + .1*f[i]; } // follow slow changes of light
      if (now - since > 60000 && nagged < 1) { nagged = 1; voice(st.current + ', your glass.'); }
      if (now - since > 120000 && nagged < 2) { nagged = 2; $('skip').hidden = false; }
    }
  } else if (state === 'count') {
    if (changed < 12) { job++; busy = false; misses = 0; backToWait('soon'); return; }
    const left = deadline - now;
    if (left <= 1100 && left > -1500) { // keep the sharpest pictures from the last second
      const c = ref.crop, shot = grab(c.x, c.y, c.w, c.h), gray = Vision.gray(shot.data, shot.w*shot.h), b = ref.g;
      const sharp = Play.sharpness(gray, shot.w, shot.h, {l: (b.l - c.x)*shot.k, r: (b.r - c.x)*shot.k, t: (b.t - c.y)*shot.k, b: (b.b - c.y)*shot.k});
      keep.add({sharp, shot, raw});
    }
    const remaining = Math.max(0, Math.ceil(left / 1000));
    if (remaining !== lastTick) { if (remaining >= 1) sounds.play('tick'); lastTick = remaining; }
    $('instruction').textContent = remaining ? 'Hold still · ' + remaining : 'Reading…';
    if (left <= 0 && lookKind && !busy) { score(now); return; }
  }
  if (!keepScoreFrame) render(g, null);
}

$('start').onclick = () => start(false); $('demo').onclick = () => start(true);
$('again').onclick = () => start(demo); $('new').onclick = configure;
// Leaving mid-round takes a second tap instead of a browser dialog, which embedded viewers block.
let leaveArmed = 0;
$('stop').onclick = () => {
  if (!demo && game && game.events.length && performance.now() - leaveArmed > 4000) { leaveArmed = performance.now(); $('stop').textContent = 'Tap again to leave. The game is saved.'; setTimeout(() => { if (state !== 'setup') $('stop').textContent = 'Leave camera'; }, 4000); return; }
  leaveArmed = 0; configure();
};
$('shoot').onclick = shoot;
// After Undo, a wrong player or someone leaving: stop anything in flight, work the game out again, and carry on from there.
function resume() {
  job++; busy = false; st = game.state(); lastGlass = null; last = null; replaceLast = false; fails = 0; persist(); list(); $('takers').hidden = true; $('skip').hidden = true; $('manual').hidden = true; $('byhand').hidden = true; hands = null; byHand = null; $('shoot').hidden = !hand();
  const now = performance.now(); if (st.done) return finish(now);
  if (hand()) aim(); else { enter('lift', now); keepScoreFrame = false; $('badge').hidden = true; $('key').hidden = true; say('Next: ' + st.current, 'Clear the holder to carry on.'); }
  fixes();
}
$('skip').onclick = () => { if (['lift', 'wait', 'aim'].includes(state)) { replaceLast = false; record({percent: null, sigma: null, skipped: true}, performance.now()); } };
$('undo').onclick = () => { if (game && game.canUndo()) { game.undo(); voice('Undone.', true); resume(); } };
$('gone').onclick = () => { if (st && st.current) { game.add({type: 'left', player: st.current}); resume(); } };
$('recheck').onclick = () => relearn(performance.now(), false);
$('wrong').onclick = () => {
  if (!lastGlass) return;
  $('takers').replaceChildren(...Play.takers(st, lastGlass.player).map(name => { const b = document.createElement('button'); b.type = 'button'; b.textContent = 'It was ' + name + '’s';
    b.onclick = () => { game.add({type: 'reassign', glass: lastGlass.id, to: name}); resume(); }; return b; }));
  $('takers').hidden = !$('takers').hidden;
};
$('flip').onchange = () => document.body.classList.toggle('turned', $('flip').checked && state !== 'setup' && !hand() && !demo);
window.addEventListener('pagehide', () => { sounds.stop(); talker.stop(); stopFeed(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && stream) keepAwake(true); if (document.hidden) talker.stop(); });

// Links opened inside social apps often cannot reach the camera. Suggest the way out; never block.
if (/Instagram|FBAN|FBAV|FB_IAB|musical_ly|BytedanceWebview|TikTok|Snapchat|Line\/|MicroMessenger|Twitter/i.test(navigator.userAgent)) {
  $('in-app').hidden = false;
  $('copy-link').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); $('copy-link').textContent = 'Link copied'; }
    catch (error) { $('copy-link').textContent = location.href; }
  };
}
try {
  const lastRound = JSON.parse(localStorage.getItem('split-live-result'));
  if (lastRound?.title && lastRound.rules >= 2) $('message').textContent = 'Last game · ' + lastRound.title + (lastRound.summary ? ' · ' + lastRound.summary.replace(/ · ≈ [\d,]+ nm/, '') : '');
} catch (error) { console.warn('Could not read the last round', error); }
offerResume();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(error => console.warn('Offline support unavailable', error));
