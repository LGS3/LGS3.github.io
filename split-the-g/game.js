'use strict';
// Live game. The small 320x240 frame runs the turn-taking; every score is measured in a
// full-resolution crop around the G and taken as the median of the last second of frames.
const $ = id => document.getElementById(id);
const {W, H} = Vision;
const video = $('video'), screen = $('screen'), display = screen.getContext('2d');
const buffer = document.createElement('canvas'); buffer.width = W; buffer.height = H;
const camera = buffer.getContext('2d', {willReadFrequently: true});
const close = document.createElement('canvas'), closeUp = close.getContext('2d', {willReadFrequently: true});
const stageDemo = document.createElement('canvas'); stageDemo.width = 3*W; stageDemo.height = 3*H;
const demoPaint = stageDemo.getContext('2d');
const WINDOW_MS = 1200;

let count = 3, showBands, heightMM, seconds, demo = false, stream, loop, request = 0, wakeLock = null;
let state = 'setup', since = 0, empty, ref, refImage, fine, candidate, candidateAt, deadline, latest;
let turns = [], readings = [], fails = 0, emptySince = null, occupiedSince = null, lastVideo = -1, lastFrameAt = 0;
let lastTick = 0, keepScoreFrame = false, source = null, stalled = false;
// Two ways to play: phone fixed in the holder (hands-free turns), or hand-held (aim, tap, pass the phone).
let mode = 'holder';
try { if (localStorage.getItem('split-mode') === 'hand') mode = 'hand'; } catch (error) { /* default */ }
const NOTES = {holder: 'Phone in the holder. Begin with the empty seat in view, then the camera asks for a full glass to learn the G.', hand: 'No holder needed. Each player aims the phone at their glass and taps to score, then passes it on.'};
function setMode(next) {
  mode = next; for (const b of $('mode').children) b.setAttribute('aria-pressed', b.dataset.mode === mode);
  $('mode-note').textContent = NOTES[mode];
  try { localStorage.setItem('split-mode', mode); } catch (error) { /* not saved */ }
}
for (const b of $('mode').children) b.onclick = () => setMode(b.dataset.mode);
setMode(mode);
const hand = () => mode === 'hand' && !demo;

const picks = [];
for (let n = 2; n <= 9; n++) {
  const btn = document.createElement('button');
  btn.type = 'button'; btn.textContent = n; btn.className = 'pick'; btn.setAttribute('aria-pressed', n === count);
  btn.setAttribute('aria-label', n + ' players');
  btn.onclick = () => { count = n; picks.forEach(b => b.setAttribute('aria-pressed', Number(b.textContent) === n)); };
  picks.push(btn); $('players').append(btn);
}

function enter(next, now) { state = next; since = now; emptySince = null; occupiedSince = null; }
function say(title, hint) {
  hint = demo ? 'Simulation plays automatically. Just watch the screen.' : hint;
  $('instruction').textContent = title; $('hint').textContent = hint;
  $('announce').textContent = title + '. ' + hint; chips(); // Always in the page, so screen readers hear every step.
}
// One chip per player above the picture: who has scored what, and whose turn it is.
function chips() {
  $('turns').replaceChildren(...Array.from({length: count}, (_, i) => {
    const li = document.createElement('li'), turn = turns[i];
    li.textContent = turn ? (Scoring.scored(turn) ? Scoring.points(turn) : '–') : 'P' + (i + 1);
    li.className = turn ? 'done' : i === turns.length && state !== 'empty' && state !== 'check' && state !== 'ready' ? 'now' : '';
    li.title = 'Player ' + (i + 1);
    return li;
  }));
}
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
function configure() {
  request++; sounds.stop(); stopFeed(); state = 'setup'; show('setup');
  $('leader').replaceChildren(); $('fine').hidden = true; $('message').textContent = ''; $('phase').textContent = 'Round setup'; $('start').disabled = false; $('skip').hidden = true; $('shoot').hidden = true;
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
async function start(isDemo) {
  const id = ++request; stopFeed(); demo = isDemo; turns = []; empty = null; ref = null; fine = null; candidate = null; latest = null; readings = []; fails = 0;
  heightMM = Number($('physical').value) || null; seconds = Number($('seconds').value); showBands = $('bands').checked;
  lastVideo = -1; stalled = false; $('message').textContent = ''; $('start').disabled = true; $('skip').hidden = true;
  sounds.stop(); sounds.unlock(); keepScoreFrame = false; $('key').hidden = true; $('badge').hidden = true;
  try {
    if (!isDemo) {
      if (!window.isSecureContext) throw {name: 'Insecure'};
      if (!navigator.mediaDevices?.getUserMedia) throw {name: 'Unsupported'};
      $('message').textContent = 'Waiting for the camera… Pictures stay on this device.';
      let timer;
      const wait = new Promise((_, reject) => { timer = setTimeout(() => reject({name: 'Timeout'}), 15000); });
      const ask = navigator.mediaDevices.getUserMedia({audio: false, video: {facingMode: {ideal: 'environment'}, width: {ideal: 1920}, height: {ideal: 1080}}});
      let media;
      try { media = await Promise.race([ask, wait]); }
      catch (error) { ask.then(late => late.getTracks().forEach(t => t.stop()), () => {}); throw error; }
      finally { clearTimeout(timer); }
      if (request !== id) { media.getTracks().forEach(t => t.stop()); return; }
      stream = media; video.srcObject = media; await video.play();
      steady(media.getVideoTracks()[0]);
      keepAwake(true);
    }
    if (request !== id) return;
    $('message').textContent = ''; $('leader').replaceChildren(); show('play');
    $('phase').textContent = isDemo ? 'Demo round' : 'Glass check';
    $('stop').textContent = isDemo ? 'Exit simulation' : 'Leave camera';
    lastFrameAt = performance.now(); $('shoot').hidden = !hand();
    if (hand()) { $('phase').textContent = count + ' players · hand-held'; aim(); }
    else { enter('empty', performance.now()); say('Clear the glass seat', 'Keep the phone fixed. The camera will learn the empty view.'); }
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
function begin(now) {
  $('phase').textContent = (demo ? 'Demo · ' : '') + count + ' players';
  enter('lift', now); say('Lift the check glass', 'The round starts when the seat is clear.');
}

// ---- Frames -------------------------------------------------------------------------------
function paintDemo(now) {
  const c = demoPaint; c.save(); c.scale(3, 3);
  c.fillStyle = '#718878'; c.fillRect(0, 0, W, H);
  const glass = state === 'check' && now - since > 600 || state === 'ready' || state === 'wait' && now - since > 700 || state === 'settle';
  if (glass) {
    c.fillStyle = '#30221c'; c.fillRect(78, 0, 164, H);
    const line = (state === 'check' || state === 'ready') ? 18 : 125 + [-8, 1, 12, 5, -19, 4, 14, 3, 9][turns.length];
    c.fillStyle = '#ceb892'; c.fillRect(78, 0, 164, line);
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
// The crop every score is measured in: the G, the glass around it and room for a wide miss.
function chooseCrop(mark) {
  const box = mark.word || mark, cx = (mark.l + mark.r)/2, h = mark.h;
  const x = Math.max(0, Math.floor(Math.min(box.l, cx - 2.2*h) - .6*h)), x2 = Math.min(W, Math.ceil(Math.max(box.r + .4*h, cx + (mark.word ? 3.4 : 2.2)*h)));
  const y = Math.max(0, Math.floor(mark.t - 3.3*h)), y2 = Math.min(H, Math.ceil(mark.b + 2.9*h));
  const w = x2 - x, hh = y2 - y, k = Math.max(1, Math.min(source.scale, Math.sqrt(700000 / (w*hh)), 240 / h)); // the camera's own pixels where it can
  return {x, y, w, h: hh, k, outW: Math.round(w*k), outH: Math.round(hh*k)};
}
function grab(crop) {
  if (close.width !== crop.outW || close.height !== crop.outH) { close.width = crop.outW; close.height = crop.outH; }
  region(closeUp, crop.x, crop.y, crop.w, crop.h, crop.outW, crop.outH);
  const rgba = closeUp.getImageData(0, 0, crop.outW, crop.outH).data, n = crop.outW*crop.outH;
  return {gray: {data: Vision.gray(rgba, n), w: crop.outW, h: crop.outH}, value: {data: Vision.value(rgba, n), w: crop.outW, h: crop.outH}};
}
// Lock the reference: re-find the G in the close-up so the bar is placed to a fraction of a frame pixel.
function lockReference(found, frame, now) {
  ref = found; refImage = frame;
  const crop = chooseCrop(found), shot = grab(crop), k = crop.k, box = found.word || found, grow = .4*found.h;
  const area = {left: Math.max(1, Math.round((box.l - grow - crop.x)*k)), right: Math.min(crop.outW - 2, Math.round((box.r + grow - crop.x)*k)),
                top: Math.max(1, Math.round((found.t - grow - crop.y)*k)), bottom: Math.min(crop.outH - 2, Math.round((found.b + grow - crop.y)*k))};
  let mark = Vision.findMark(shot.gray, {area, minH: .75*found.h*k, maxH: 1.3*found.h*k, unit: k, gate: .55});
  if (!mark.ok || Math.abs((mark.target / k + crop.y) - found.target) > .3*found.h) mark = Vision.place(found, k, -crop.x*k, -crop.y*k);
  fine = {crop, mark, gray: shot.gray};
  enter('ready', now); say('G found', 'Lift the check glass to begin.');
}
function measure(now, raw) {
  const shot = grab(fine.crop), k = fine.crop.k;
  const mark = Vision.track(fine.gray, shot.gray, fine.mark, {range: Math.round(6*k)});
  if (!mark) return {ok: false, reason: 'lost-g', time: now};
  const line = Vision.foamLine(shot.value, mark);
  if (!line.ok) return {ok: false, reason: line.reason, time: now};
  // Read at the bottom of the meniscus, against the G's bar carried along the print's curve.
  const at = Vision.compare(mark, line), foam = at.foam;
  return {ok: true, time: now, raw, percent: (at.bar + .5 - foam) * 100 / mark.h, sigmaPx: line.sigma, h: mark.h,
          mark: Vision.place(mark, 1 / k, fine.crop.x, fine.crop.y), foam: foam / k + fine.crop.y, slope: line.slope};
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
function list() {
  const rows = Scoring.rank(turns);
  $('leader').replaceChildren(...rows.map(r => {
    const li = document.createElement('li'), place = document.createElement('span'), name = document.createElement('strong'), why = document.createElement('span'), pts = document.createElement('b');
    place.className = 'place'; place.textContent = Scoring.scored(r) ? r.rank : '–';
    name.textContent = 'Player ' + r.number;
    why.className = 'why'; why.textContent = Scoring.verdict(r);
    pts.className = 'pts'; pts.textContent = Scoring.scored(r) ? Scoring.points(r) : '–';
    li.append(place, name, why, pts); return li;
  }));
  // The measurements stay available, below the scores, for anyone who scrolls for them.
  $('fine').hidden = !rows.some(Scoring.scored);
  $('fine-list').replaceChildren(...rows.filter(Scoring.scored).map(r => { const li = document.createElement('li'); li.textContent = 'Player ' + r.number + ' · ' + describe(r) + ' · ' + Scoring.confidence(r); return li; }));
  return rows;
}
function record(turn, now) {
  fails = 0; $('skip').hidden = true;
  const row = {number: turns.length + 1, ...turn}; turns.push(row);
  const rows = list();
  if (turns.length < count && hand()) {
    sounds.play(Scoring.scored(row) ? 'scored' : 'review'); enter('shown', now); $('shoot').textContent = 'Next: Player ' + (turns.length + 1); $('shoot').disabled = false;
    say('Player ' + row.number + (Scoring.scored(row) ? ' · ' + Scoring.points(row) + ' / 100' : ' · turn skipped'), (Scoring.scored(row) ? Scoring.verdict(row) + '. ' : '') + 'Pass the phone to Player ' + (turns.length + 1) + '.');
    if (!Scoring.scored(row)) { keepScoreFrame = false; aim(); }
    return;
  }
  if (turns.length < count) {
    sounds.play(Scoring.scored(row) ? 'scored' : 'review'); enter('lift', now);
    say(Scoring.scored(row) ? 'Player ' + row.number + ' · ' + Scoring.points(row) + ' / 100' : 'Player ' + row.number + ' · turn skipped', (Scoring.scored(row) ? Scoring.verdict(row) + '. ' : '') + 'Lift the glass for Player ' + (turns.length + 1) + '.');
    return;
  }
  enter('finished', now); stopFeed(); $('shoot').hidden = true;
  $('phase').textContent = demo ? 'Demo result' : 'Final standings';
  const winners = rows.filter(r => r.rank === 1 && Scoring.scored(r)), best = winners[0];
  $('winner').textContent = !best ? 'No readable splits this round' : winners.length === 1 ? 'Player ' + best.number + ' wins' : 'Players ' + winners.map(r => r.number).join(' & ') + ' tie';
  sounds.play(winners.length === 1 ? 'winner' : 'tie');
  const featured = (winners.length > 1 ? winners : rows.slice(0, 2)).filter(r => r.photo);
  $('final-photos').replaceChildren(...featured.map(r => {
    const figure = document.createElement('figure'), image = document.createElement('img'), label = document.createElement('figcaption');
    image.src = r.photo; image.alt = 'Scored frame for player ' + r.number + ' showing the G bar and the foam line';
    label.textContent = (winners.includes(r) ? (winners.length > 1 ? 'Joint winner' : 'Winner') : 'Runner-up') + ' · Player ' + r.number + ' · ' + Scoring.points(r) + ' / 100';
    figure.append(image, label); return figure;
  }));
  $('top-score').hidden = !best; if (best) $('top-score').firstChild.textContent = Scoring.points(best);
  $('winning').textContent = !best ? 'Every turn was skipped.' : winners.length === 1 ? Scoring.verdict(best) : 'Too close for the camera to separate · ' + winners.map(r => 'Player ' + r.number + ' scored ' + Scoring.points(r)).join(', ') + '.';
  $('badge').hidden = true;
  show('out');
  if (!demo) try { localStorage.setItem('split-live-result', JSON.stringify({rules: 3, title: $('winner').textContent, summary: (best ? Scoring.points(best) + ' / 100 · ' : '') + $('winning').textContent, rows: rows.map(r => ['Player ' + r.number, Scoring.points(r)])})); }
  catch (error) { console.warn('Could not save the round', error); }
}
// Say what went wrong, and what to change, rather than one retry message for everything.
const TROUBLE = {
  'lifted': ['Glass lifted early', 'Keep the glass in the holder until the score appears.'],
  'lost-g': ['Lost sight of the G', 'Face the G toward the lens and use the same glass design as the check glass.'],
  'no-liquid': ['No dark drink beside the G', 'The camera needs a dark drink under a pale head. If the level is far below the G, skip this turn.'],
  'no-foam-edge': ['Foam line not clear', 'Let the head settle and keep hands and reflections off the glass, then reseat it.'],
  'low-contrast': ['Not enough contrast', 'Add light from the front, or turn the glass away from glare, then reseat it.'],
  'too-few-columns': ['Glass too close to the edge', 'Centre the glass in the holder so the camera can see both sides of the G.'],
  'unsteady': ['The level was still moving', 'Let the foam settle and keep the table still, then reseat the glass.'],
  'stale': ['Camera fell behind', 'Close other apps or tabs, then reseat the glass.'],
  'no-letter': ['No G in view', 'Fill the box with the glass and turn the G to face the phone.'],
  'too-small': ['Too far away', 'Move closer until the G is easy to see.'],
  'not-g': ['Print found, but no clear G', 'Hold the phone level with the G and square to the glass.'],
  'unclear': ['Foam line too ragged', 'Let the head settle, steady the phone, and try again.'],
  'ambiguous': ['More than one glass in view', 'Aim at one glass only.']
};

// ---- Hand-held play: aim, tap, pass the phone -----------------------------------------------
const still = document.createElement('canvas'), stillPaint = still.getContext('2d', {willReadFrequently: true});
const scratch = document.createElement('canvas'), scratchPaint = scratch.getContext('2d', {willReadFrequently: true});
function aim() {
  keepScoreFrame = false; $('key').hidden = true; $('badge').hidden = true; $('shoot').textContent = 'Score my glass'; $('shoot').disabled = false;
  enter('aim', performance.now());
  say('Player ' + (turns.length + 1) + ' of ' + count + ' · Aim at your glass', 'Fill the box with the glass, G facing you, phone level with the G. Hold steady and tap Score my glass.');
}
function troubleHand(reason) {
  sounds.play('review'); fails++; $('skip').hidden = fails < 2;
  const [title, tip] = TROUBLE[reason] || TROUBLE['no-foam-edge'];
  aim(); say(title + ' · Try again', 'Player ' + (turns.length + 1) + ' keeps this turn. ' + tip.replace(/,? ?then reseat (it|the glass)\.?/, '.'));
}
async function shoot() {
  if (state === 'shown') { aim(); return; }
  if (state !== 'aim' || !source) return;
  const id = request; enter('reading', performance.now()); $('shoot').disabled = true; say('Reading…', 'Hold steady for a moment.');
  // Three full-resolution pictures a moment apart; the score is the middle of the ones that read.
  const k = Math.min(source.scale, 1440 / W), w = Math.round(W*k), h = Math.round(H*k), good = [], reasons = [];
  let shown = null;
  for (let n = 0; n < 3; n++) {
    if (n) await new Promise(resolve => setTimeout(resolve, 160));
    if (request !== id) return;
    still.width = w; still.height = h; region(stillPaint, 0, 0, W, H, w, h);
    const lo = (region(camera, 0, 0, W, H, W, H), camera.getImageData(0, 0, W, H));
    const shot = Vision.still(stillPaint.getImageData(0, 0, w, h).data, w, h); // same shrinking as the photo page and the tests
    const read = await Vision.readStill(shot, () => request !== id, () => new Promise(resolve => setTimeout(resolve, 0)));
    if (!read || request !== id) return;
    if (!read.lines.length) { reasons.push(read.reason); continue; }
    const [top, bottom, bar, foam] = read.lines, size = bottom - top;
    good.push({percent: (bar - foam)*100/size, sigmaPx: read.sigma, h: size, hidden: read.hidden, raw: lo,
      mark: {l: read.box.l/k, r: read.box.r/k, t: top/k, b: bottom/k, h: size/k, target: bar/k - .5}, foam: foam/k});
  }
  if (!good.length) return troubleHand(reasons[reasons.length - 1]);
  const score = Scoring.combine(good);
  if (score.sigma > 8) return troubleHand('unclear');
  shown = good.reduce((a, b) => Math.abs(a.percent - score.percent) <= Math.abs(b.percent - score.percent) ? a : b);
  camera.putImageData(shown.raw, 0, 0); render(shown.mark, shown.foam);
  keepScoreFrame = true; $('key').hidden = false;
  $('badge').classList.toggle('top', shown.mark.target > .7*H); $('badge').firstChild.textContent = Scoring.points(score); $('badge').lastChild.textContent = Scoring.verdict(score) + ' \u00b7 ' + Scoring.distance(score, heightMM); $('badge').hidden = false;
  record({...score, estimated: good.some(r => r.measured === false), photo: screen.toDataURL('image/jpeg', .84)}, performance.now());
}
function unreadable(now, reason) {
  sounds.play('review'); latest = null; readings = []; fails++;
  enter('rescan', now);
  const [title, tip] = TROUBLE[reason] || TROUBLE['no-foam-edge'];
  say(title + ' · Lift and reseat', 'Player ' + (turns.length + 1) + ' keeps this turn. ' + tip);
  $('skip').hidden = fails < 2;
}
function finish(now) {
  const recent = readings.filter(r => r.time >= deadline - WINDOW_MS), good = recent.filter(r => r.ok);
  if (!recent.length || now - deadline > 450) return unreadable(now, 'stale');
  if (good.length < Math.max(demo ? 1 : 3, .5*recent.length)) {
    const why = {}; let reason = 'no-foam-edge', most = 0;
    for (const r of recent) if (!r.ok) { why[r.reason] = (why[r.reason] || 0) + 1; if (why[r.reason] > most) { most = why[r.reason]; reason = r.reason; } }
    return unreadable(now, reason);
  }
  const score = Scoring.combine(good);
  if (score.sigma > 6) return unreadable(now, 'unsteady');
  // Show the frame whose reading sits closest to the reported median.
  const shown = good.reduce((a, b) => Math.abs(a.percent - score.percent) <= Math.abs(b.percent - score.percent) ? a : b);
  camera.putImageData(shown.raw, 0, 0); render(shown.mark, shown.foam);
  keepScoreFrame = true; $('key').hidden = false;
  // The score sits on the picture it was read from.
  $('badge').classList.toggle('top', shown.mark.target > .7*H); $('badge').firstChild.textContent = Scoring.points(score); $('badge').lastChild.textContent = Scoring.verdict(score) + ' \u00b7 ' + Scoring.distance(score, heightMM); $('badge').hidden = false;
  record({...score, photo: screen.toDataURL('image/jpeg', .84)}, now);
}
// Coaching while looking for the G on the check glass.
function coach(frame, found) {
  const q = Vision.quality({data: frame, w: W, h: H}, {l: 102, r: 218, t: 59, b: 181});
  if (q.mean < 40) return 'Too dark to read. Add light from the front.';
  if (q.glare > .3) return 'Strong glare on the glass. Turn it or shade the light.';
  if (found.reason === 'too-small') return 'The G looks small. Move the phone closer so the G fills more of the box.';
  if (found.reason === 'not-g') return 'Print found, but not a clear G. Turn the G to face the lens and hold the glass upright.';
  return 'Face the printed G toward the lens and centre it in the box.';
}
function tick() {
  const now = performance.now();
  if (state === 'finished') return;
  if (state === 'settle' && now >= deadline) { finish(now); return; }
  const raw = getFrame(now);
  if (!raw) {
    // A frozen camera should say so instead of stalling silently.
    if (!demo && now - lastFrameAt > 3000 && !stalled) { stalled = true; say('Camera paused', 'No new pictures are arriving. Bring this page to the front, or leave and start the camera again.'); }
    return;
  }
  if (stalled) { stalled = false; say('Camera is back', 'Carry on.'); }
  lastFrameAt = now;
  if (state === 'aim') { render(null, null); return; }
  if (state === 'reading' || state === 'shown') return;
  const f = Vision.gray(raw.data);
  let g = ref;
  if (state === 'empty') {
    if (!candidate || Vision.difference(candidate, f) > 5) { candidate = f; candidateAt = now; }
    if (now - candidateAt >= 600) { empty = f; candidate = null; enter('check', now); say('Check a full glass', 'Face the printed G toward the lens and centre it in the box.'); }
  } else if (state === 'check') {
    const found = Vision.findMark({data: f, w: W, h: H}); g = found.ok ? found : null;
    const occupied = Vision.difference(empty, f) > 10;
    if (found.ok && occupied) {
      if (!candidate || Math.abs(candidate.target - found.target) > 2 || Math.abs(candidate.l - found.l) > 3) { candidate = found; candidateAt = now; }
      if (now - candidateAt >= 400) lockReference(found, f, now);
    } else {
      candidate = null;
      if (occupied && now - since > 2500 && !demo) $('hint').textContent = coach(f, found);
    }
  } else if (state === 'ready') {
    begin(now);
  } else if (state === 'lift' || state === 'rescan') {
    if (Vision.difference(empty, f) < 12) {
      emptySince ??= now;
      if (now - emptySince >= 400) {
        const retry = state === 'rescan'; keepScoreFrame = false; $('key').hidden = true; $('badge').hidden = true; enter('wait', now);
        say('Player ' + (turns.length + 1) + ' of ' + count + ' · Place your glass', retry ? 'Return the same glass at its current level. The camera will read it again.' : 'Place the glass in the holder with the G facing the lens.');
      }
    } else emptySince = null;
  } else if (state === 'wait') {
    const tracked = Vision.difference(empty, f) > 14 ? Vision.track(refImage, f, ref) : null; g = tracked;
    if (tracked) {
      occupiedSince ??= now;
      if (now - occupiedSince >= 300) {
        deadline = occupiedSince + seconds*1000; readings = [];
        enter('settle', now); sounds.play('seat'); lastTick = seconds; say('Hold still · ' + seconds, 'Player ' + (turns.length + 1) + ' · Lift your glass when the score appears.');
      }
    } else {
      occupiedSince = null;
      if (Vision.difference(empty, f) > 14 && now - since > 3000 && !demo) $('hint').textContent = 'The camera sees a glass but not the G. Turn the G to face the lens, where the check glass stood.';
    }
  } else if (state === 'settle') {
    if (Vision.difference(empty, f) < 12) { unreadable(now, 'lifted'); return; }
    if (deadline - now <= WINDOW_MS + 150) readings.push(measure(now, raw));
    const last = readings[readings.length - 1]; g = last && last.ok ? last.mark : Vision.track(refImage, f, ref) || ref;
    const remaining = Math.ceil((deadline - now) / 1000);
    if (remaining !== lastTick) { if (remaining <= 2) sounds.play('tick'); lastTick = remaining; }
    $('instruction').textContent = 'Hold still · ' + remaining;
  }
  if (!keepScoreFrame) render(g, null);
}

$('start').onclick = () => start(false); $('demo').onclick = () => start(true);
$('again').onclick = () => start(demo); $('new').onclick = configure;
// Leaving mid-round takes a second tap instead of a browser dialog, which embedded viewers block.
let leaveArmed = 0;
$('stop').onclick = () => {
  if (!demo && turns.length && performance.now() - leaveArmed > 4000) { leaveArmed = performance.now(); $('stop').textContent = 'Tap again to leave the round'; setTimeout(() => { if (state !== 'setup') $('stop').textContent = 'Leave camera'; }, 4000); return; }
  leaveArmed = 0; configure();
};
$('shoot').onclick = shoot;
$('skip').onclick = () => { if (state === 'rescan' || state === 'wait' || state === 'aim') record({percent: null, sigma: null, skipped: true}, performance.now()); };
window.addEventListener('pagehide', () => { sounds.stop(); stopFeed(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && stream) keepAwake(true); });

// Links opened inside social apps often cannot reach the camera. Suggest the way out; never block.
if (/Instagram|FBAN|FBAV|FB_IAB|musical_ly|BytedanceWebview|TikTok|Snapchat|Line\/|MicroMessenger|Twitter/i.test(navigator.userAgent)) {
  $('in-app').hidden = false;
  $('copy-link').onclick = async () => {
    try { await navigator.clipboard.writeText(location.href); $('copy-link').textContent = 'Link copied'; }
    catch (error) { $('copy-link').textContent = location.href; }
  };
}
try {
  const last = JSON.parse(localStorage.getItem('split-live-result'));
  if (last?.title && last.rules >= 2) $('message').textContent = 'Last round · ' + last.title + ' · ' + last.summary.replace(/ · ≈ [\d,]+ nm/, '');
} catch (error) { console.warn('Could not read the last round', error); }
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(error => console.warn('Offline support unavailable', error));
