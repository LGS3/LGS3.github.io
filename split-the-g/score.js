'use strict';
const el = id => document.getElementById(id);
const canvas = el('view');
const ctx = canvas.getContext('2d');
const storageKey = 'split-logo-round-v1';
let readingScale = 1;
const fmt = (v, digits = 2) => v.toLocaleString('en-US', {maximumFractionDigits: digits});
const fresh = () => ({turns: [], heightMM: null, players: 3, done: false});
let round = fresh();
let image = null;
let reading = null;
let lines = [];
let token = 0;
try {
  const saved = JSON.parse(localStorage.getItem(storageKey));
  if (saved && Array.isArray(saved.turns)) {
    round = {...fresh(), ...saved};
    round.players = saved.players ?? Math.min(9, Math.max(3, saved.turns.length + 1));
    round.done ||= round.turns.length >= round.players;
  }
  const prior = JSON.parse(localStorage.getItem('split-round-v1'));
  el('previous').hidden = !prior?.turns?.length;
} catch (error) { console.warn('Could not load the saved round', error); }
function persist() {
  try { localStorage.setItem(storageKey, JSON.stringify(round)); }
  catch { el('local').textContent = 'Storage unavailable. Keep this page open.'; }
}
function evaluate(lines) {
  const [top, bottom, crossbar, foam] = lines;
  if (![top, bottom, crossbar, foam].every(Number.isFinite)) return null;
  if (!(top < crossbar && crossbar < bottom)) return null;
  return {percent: (crossbar - foam) * 100 / (bottom - top), pixelPercent: 100 / (bottom - top)};
}
const describe = turn => Scoring.describe(turn, round.heightMM);
const ranked = turns => Scoring.rank(turns);
function board() {
  el('heightMM').value = round.heightMM ?? '';
  el('players').value = round.players;
  el('players').disabled = round.done || round.turns.length > 0;
  const rows = ranked(round.turns);
  el('board').replaceChildren(...rows.map(row => {
    const li = document.createElement('li');
    const pts = document.createElement('b'), fine = document.createElement('small');
    pts.className = 'pts'; pts.textContent = Scoring.big(row) + (Scoring.scored(row) ? '%' : '');
    li.title = describe(row) + ' · ' + Scoring.confidence(row);
    li.append('#' + row.rank + '  ' + row.name + ' · ' + Scoring.verdict(row), pts);
    return li;
  }));
  const leaders = rows.filter(row => row.rank === 1).map(row => row.name);
  el('result').textContent = round.done ? (leaders.length > 1 ? 'Joint winners · ' : 'Winner · ') + leaders.join(' & ') :
    'Waiting for Player ' + (rows.length + 1) + ' of ' + round.players;
  draw();
}
// A close-up at the G whenever the foam is anywhere near it: this is where a split is judged,
// and on the whole photo the two lines are too close together to tell apart.
// The G's line is the top edge of the lip's ink. It is drawn level, as one short line across the lip itself.
function lipLine() {
  const lx = reading.barX ?? (reading.box.l + reading.box.r) / 2, half = .26*(reading.box.r - reading.box.l);
  const lean = (reading.lipSlope || 0)*half; // the lip runs along the print, which leans the same way as the foam's edge
  return {xa: lx - half, ya: lines[2] - lean, xb: lx + half, yb: lines[2] + lean};
}
function closeUp() {
  const figure = el('closeup'), h = lines.length === 4 ? lines[1] - lines[0] : 0;
  const near = h > 0 && reading?.box && Math.abs(lines[2] - lines[3]) <= 1.5*h;
  figure.hidden = !near; if (!near) return;
  const zoom = el('zoom'), z = zoom.getContext('2d'), w = reading.box.r - reading.box.l;
  const top = Math.min(lines[0], lines[3]) - .35*h, bottom = Math.max(lines[1], lines[3]) + .35*h, side = Math.max(1.5*h, (bottom - top)*1.4);
  const x0 = Math.max(0, (reading.box.l + reading.box.r)/2 - side/2), y0 = Math.max(0, top), cw = Math.min(image.width - x0, side), ch = Math.min(image.height - y0, bottom - top);
  zoom.width = 900; zoom.height = Math.round(900*ch/cw); const k = zoom.width/cw;
  z.imageSmoothingQuality = 'high'; z.drawImage(image, x0, y0, cw, ch, 0, 0, zoom.width, zoom.height);
  const arc = reading.arc && reading.arc.length > 1 ? reading.arc : [[x0, lines[3]], [x0 + cw, lines[3]]];
  const line = (color, dash, lift) => { z.save(); z.setLineDash(dash); z.beginPath(); arc.forEach(([x, y], i) => { const px = (x - x0)*k, py = (y + lift - y0)*k; if (i) z.lineTo(px, py); else z.moveTo(px, py); });
    z.lineWidth = 11; z.strokeStyle = '#17362b'; z.stroke(); z.lineWidth = 6; z.strokeStyle = color; z.stroke(); z.restore(); };
  line('#ffa238', [26, 14], 0);
  { const lip = lipLine();
    z.save(); z.beginPath(); z.moveTo((lip.xa - x0)*k, (lip.ya - y0)*k); z.lineTo((lip.xb - x0)*k, (lip.yb - y0)*k); z.lineWidth = 11; z.strokeStyle = '#17362b'; z.stroke(); z.lineWidth = 6; z.strokeStyle = '#ffffff'; z.stroke(); z.restore(); }
  // Small ticks at the G's top and bottom, at its edges only, so the letter itself is not covered.
  z.strokeStyle = '#ffdd86'; z.lineWidth = 4; for (const y of [lines[0], lines[1]]) for (const x of [reading.box.l, reading.box.r]) { z.beginPath(); z.moveTo((x - x0)*k - .12*w*k, (y - y0)*k); z.lineTo((x - x0)*k + .12*w*k, (y - y0)*k); z.stroke(); }
}
function draw() {
  if (!image) return;
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  // Mark what was measured, where it was measured: a box on the G, and the two lines beside it.
  if (lines.length === 4 && reading?.box) {
    const sx = canvas.width / image.width, sy = canvas.height / image.height, thick = Math.max(3, canvas.width / 180);
    const l = reading.box.l * sx, r = reading.box.r * sx, reach = 1.1 * (r - l);
    // Lines are drawn where they were read: at the bottom of the meniscus, across the print.
    const drop = (reading.dip || 0) * sy, end = reading.wordRight ? reading.wordRight * sx : r + reach;
    const mark = (color, dash, path) => {
      ctx.save(); ctx.setLineDash(dash); ctx.beginPath(); path();
      ctx.lineWidth = thick + 3; ctx.strokeStyle = '#17362b'; ctx.stroke();
      ctx.lineWidth = thick; ctx.strokeStyle = color; ctx.stroke(); ctx.restore();
    };
    mark('#ffdd86', [], () => ctx.rect(l, lines[0] * sy, r - l, (lines[1] - lines[0]) * sy));
    // The foam is drawn as the curve it was read as. The bar's line runs alongside it, through the bar.
    const arc = reading.arc && reading.arc.length > 1 ? reading.arc : [[reading.box.l - 1.1*(reading.box.r - reading.box.l), lines[3]], [end / sx, lines[3]]];
    const along = lift => () => arc.forEach(([x, y], i) => { if (i) ctx.lineTo(x * sx, (y + lift) * sy); else ctx.moveTo(x * sx, (y + lift) * sy); });
    // The lip is one short line on the G itself, laid along the foam's own slope there. It is not carried across the word.
    const lip = lipLine();
    mark('#f7f1d7', [], () => { ctx.moveTo(lip.xa * sx, lip.ya * sy); ctx.lineTo(lip.xb * sx, lip.yb * sy); });
    mark('#ffbc78', [3 * thick, 2 * thick], along(0));
  }
  closeUp();
  const result = evaluate(lines);
  el('line-legend').hidden = !result;
  el('score').textContent = result ? Scoring.big(current(result)) + '% ' + Scoring.side(current(result)) : 'No score';
  el('verdict').textContent = result ? Scoring.verdict(current(result)) : '';
  el('badge').hidden = !result;
  if (result && image) el('badge').classList.toggle('top', lines[2] > .7*image.height);
  if (result) { el('badge').firstChild.textContent = Scoring.big(current(result)); el('badge').lastChild.textContent = (Scoring.side(current(result)) === 'on the line' ? 'on the line' : Scoring.side(current(result)) + ' the lip') + ' · ' + Scoring.verdict(current(result)).split(' · ')[0]; }
  el('resolution').textContent = result ?
    describe(current(result)) + ' · ' + Scoring.confidence(current(result)) + '. ' +
    (reading?.finder === 'word' ? 'The print reader read \u201c' + reading.read + '\u201d (' + reading.view + '); ' + reading.letter + '. ' :
      'Print reader not used' + (reading?.note ? ': ' + reading.note : '') + '; found the G by its shape instead. ') +
    (reading?.hidden ? 'Foam covers the top of the G, so its full height is estimated. ' : '') +
    (reading?.measured === false ? 'The close measurement could not be confirmed on this photo, so this is a rougher reading. ' : '') +
    'One analysis pixel spans about ' + fmt(result.pixelPercent / readingScale, 1) + '% of this G.' : '';
}
// A score with its spread, from the current reading.
function current(result) {
  const height = lines[1] - lines[0];
  return {percent: result.percent, pixel: 100 / height, sigma: Math.hypot((reading?.sigma ?? 0) * 100 / height, .3 * result.pixelPercent / readingScale), estimated: reading?.measured === false || reading?.barSeen === false};
}
function explainPhotoFailure(reason) {
  switch (reason) {
    case 'no-letter':
      return 'The reader couldn’t find any printed letter. Fill more of the photo with the glass and face the G toward the camera.';
    case 'too-small':
      return 'The print looks too small to measure. Move closer so the G is easy to see.';
    case 'not-g':
      return 'The reader found print, but nothing it could confirm as a G. Shoot straight on, with the G facing the camera.';
    case 'low-contrast':
      return 'The reader found the G, but the drink and foam look too alike. Add light from the front and avoid glare.';
    case 'no-liquid':
      return 'The reader found the G, but no dark drink beside it. It needs a dark drink under a pale head.';
    case 'no-foam-edge': case 'too-few-columns':
      return 'The reader found the G, but couldn’t follow the foam line beside it. Keep the whole width of the glass in the photo.';
    case 'unclear':
      return 'The reader found the G, but the foam line was too ragged to trust. Let the head settle and try another photo.';
    case 'ambiguous':
      return 'Two different marks in the photo look equally like the G. Crop to one glass and try again.';
    default:
      return 'The reader stopped before it could verify a measurement.';
  }
}

async function openPhoto(img, isPractice, fingerprint) {
  const request = token;
  el('msg').textContent = 'Reading the photo…';
  el('editor').hidden = true;
  const cancelled = () => request !== token;
  const found = await PhotoReader.read(img, cancelled);
  if (request !== token) return;
  image = img; reading = found;
  lines = evaluate(found?.lines ?? []) ? found.lines : [];
  readingScale = reading?.scale ?? 1;
  canvas.width = Math.max(1, Math.round(img.width * Math.min(1,1200 / img.width,1600 / img.height)));
  canvas.height = Math.max(1, Math.round(img.height * canvas.width / img.width));
  el('editor').hidden = false;
  const result = evaluate(lines);
  const status = result ? 'Automatic reading' : explainPhotoFailure(reading?.reason);
  el('source').textContent = (isPractice ? 'Example · ' : '') + status;
  el('msg').textContent = '';
  if (!isPractice && result) {
    if (round.done) {
      el('msg').textContent = 'Round complete. Start a new round to record more photos.';
    } else if (round.turns.some(turn => turn.fingerprint === fingerprint)) {
      el('msg').textContent = 'This photo already has a score in this round.';
    } else {
      let number = round.turns.length + 1;
      while (round.turns.some(turn => turn.name.toLowerCase() === ('Player '+number).toLowerCase())) number++;
      const name = 'Player ' + number;
      round.turns.push({name, ...current(result), fingerprint});
      round.done = round.turns.length >= round.players;
      el('source').textContent = name + ' · Automatically scored';
      persist();
    }
  }
  board();
}
el('file').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  const request = ++token;
  const url = URL.createObjectURL(file);
  el('editor').hidden = true;
  image = null;
  lines = [];
  el('msg').textContent = 'Opening the photo…';
  let decoded = false;
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    decoded = true;
    if (request !== token) return;
    const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2,'0')).join('');
    if (request === token) await openPhoto(img, false, fingerprint);
  } catch {
    if (request === token) el('msg').textContent = decoded
      ? 'The photo opened, but processing stopped on this device before a result was available.'
      : 'This browser couldn’t open that image. Choose a JPEG or PNG version.';
  }
  finally { URL.revokeObjectURL(url); event.target.value = ''; }
};
async function showExample() {
  const request = ++token;
  const example = new Image();
  example.src = 'art/example-glass.webp';
  try {
    await example.decode();
    if (request === token) await openPhoto(example, true);
  } catch { if (request === token) el('msg').textContent = 'Could not load the example. Try again.'; }
};
el('players').onchange = () => {
  round.players = Number(el('players').value);
  persist(); board();
};
el('heightMM').onchange = () => {
  const value = el('heightMM').valueAsNumber;
  round.heightMM = Number.isFinite(value) && value > 0 ? value : null;
  persist(); board();
};
let resetArmed = 0;
el('reset').onclick = () => {
  if (round.turns.length && performance.now() - resetArmed > 4000) { resetArmed = performance.now(); el('reset').textContent = 'Tap again to clear scores'; setTimeout(() => { el('reset').textContent = 'New round'; }, 4000); return; }
  resetArmed = 0; el('reset').textContent = 'New round';
  round = fresh(); token++; image = null;
  el('editor').hidden = true;
  el('msg').textContent = '';
  persist(); board();
};
board();
showExample();

// Progress from the print reader, which takes a moment to load the first time.
if (typeof Wordmark !== 'undefined') Wordmark.onstatus = text => { const m = el('msg'); if (m) m.textContent = text; };
