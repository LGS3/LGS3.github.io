// Run with: npm install && npm test   (the site itself needs no install or build)
const test = require('node:test'), assert = require('node:assert'), path = require('node:path'), fs = require('node:fs');
const Vision = require('../vision.js'), Scoring = require('../scoring.js');

// ---- Synthetic glasses with known answers ----------------------------------------------------
// A bold serif G from the baked templates, scaled up, on dark liquid under pale foam.
const G = '01c00ffc1e0e3c06780678007800f800f83f783f780f780f3c0f1e0f0ffc01c0';
const bit = (hex, x, y) => (parseInt(hex[4*y + (x >> 2)], 16) >> (3 - (x & 3))) & 1;
function paint({w = 480, h = 420, size = 64, top = 210, foamY, letters = 1, tilt = 0, liquid = [48, 34, 28], foam = [206, 184, 146], shade = 1}) {
  const rgba = new Uint8ClampedArray(w*h*4), left = letters > 1 ? 70 : (w - size) >> 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const edge = foamY + tilt*(x - w/2), cover = Math.min(1, Math.max(0, edge - y)); // anti-aliased foam edge
    let c = liquid.map((v, i) => v + (foam[i] - v)*cover);
    for (let n = 0; n < letters; n++) {
      const lx = x - left - n*Math.round(size*1.12), ly = y - top;
      if (lx >= 0 && lx < size && ly >= 0 && ly < size && bit(G, Math.floor(lx*16/size), Math.floor(ly*16/size))) c = [255, 248, 220];
    }
    const k = 4*(y*w + x); rgba[k] = c[0]*shade; rgba[k+1] = c[1]*shade; rgba[k+2] = c[2]*shade; rgba[k+3] = 255;
  }
  return {rgba, w, h, top, size, left};
}
function read(scene) {
  const n = scene.w*scene.h, area = {left: 1, right: scene.w - 2, top: 1, bottom: scene.h - 2};
  const mark = Vision.findMark({data: Vision.gray(scene.rgba, n), w: scene.w, h: scene.h}, {area, minH: 30, maxH: 99, unit: 1});
  const line = mark.ok ? Vision.foamLine({data: Vision.value(scene.rgba, n), w: scene.w, h: scene.h}, mark) : null;
  return {mark, line};
}

test('lone G: foam line is placed to a fraction of a pixel', () => {
  for (const foamY of [150.0, 187.25, 231.5, 262.75, 300.0]) {
    const {mark, line} = read(paint({foamY}));
    assert.ok(mark.ok, 'G found'); assert.equal(mark.form, 'standalone');
    assert.ok(line.ok, 'foam found at ' + foamY + ': ' + line.reason);
    assert.ok(Math.abs(line.bottom - foamY) < .5, `foam ${line.bottom.toFixed(2)} vs ${foamY}`);
  }
});
test('G leading a printed word: read as a wordmark, foam found through the letter gaps', () => {
  for (const foamY of [160.5, 205.0, 236.25]) { // above the word, at its top, and across the letters
    const {mark, line} = read(paint({foamY, letters: 5}));
    assert.ok(mark.ok, 'G found with foam at ' + foamY + ': ' + mark.reason); assert.equal(mark.form, 'wordmark');
    assert.ok(mark.l < 80 && mark.r < 150, 'the first letter is the one measured');
    assert.ok(line.ok && Math.abs(line.y - foamY) < 1.5, `foam ${line.ok ? line.y.toFixed(2) : line.reason} vs ${foamY}`);
  }
});
test('a sagging foam line is read where it meets the G, not averaged away', () => {
  const scene = paint({foamY: 170}), w = scene.w;
  // Bend the boundary: 12 px lower at the centre than 150 px to either side.
  for (let x = 0; x < w; x++) { const sag = Math.round(12*(1 - Math.min(1, ((x - w/2)/150)**2)));
    for (let y = 170; y < 170 + sag; y++) { const k = 4*(y*w + x); scene.rgba[k] = 206; scene.rgba[k+1] = 184; scene.rgba[k+2] = 146; } }
  const {mark, line} = read(scene);
  assert.ok(mark.ok && line.ok);
  assert.ok(line.bottom > 176 && line.bottom < 183, 'bottom ' + line.bottom);
});
test('a line far above the G still gets a distance', async () => {
  // A barely touched pint: the foam ends six G heights above the G. That is a bad split, not an unreadable one.
  for (const letters of [1, 5]) {
    const scene = paint({h: 760, top: 560, foamY: 176, letters}), {mark, line} = read(scene);
    assert.ok(mark.ok && line.ok, 'read with ' + letters + ' letter(s): ' + (mark.ok ? line.reason : mark.reason));
    assert.ok(Math.abs(line.bottom - 176) < 1.5, 'foam ' + line.bottom);
    const still = await Vision.readStill(Vision.still(scene.rgba, scene.w, scene.h));
    assert.equal(still.lines.length, 4, 'whole reading: ' + still.reason);
    const gap = (still.lines[2] - still.lines[3]) * 100 / (still.lines[1] - still.lines[0]);
    assert.ok(gap > 600 && gap < 720, 'gap ' + gap);
  }
});
test('tilted glass: the slope is measured and the line is read at the G', () => {
  const {mark, line} = read(paint({foamY: 180, tilt: .06}));
  assert.ok(mark.ok && line.ok);
  assert.ok(Math.abs(line.slope - .06) < .02, 'slope ' + line.slope);
  assert.ok(Math.abs(line.y - 180) < 1, 'level at the G ' + line.y);
});
test('dim light does not move the reading', () => {
  const bright = read(paint({foamY: 187.25})), dim = read(paint({foamY: 187.25, shade: .55}));
  assert.ok(dim.mark.ok && dim.line.ok);
  assert.ok(Math.abs(dim.line.y - bright.line.y) < .3);
});
test('failures say why', () => {
  const flat = paint({foamY: -50, foam: [48, 34, 28]}); // no head anywhere
  const {mark, line} = read(flat);
  assert.ok(mark.ok); assert.equal(line.ok, false); assert.ok(['low-contrast', 'no-foam-edge', 'no-liquid'].includes(line.reason));
  const blank = {data: new Uint8Array(320*240).fill(90), w: 320, h: 240};
  assert.equal(Vision.findMark(blank).reason, 'no-letter');
});
test('tracking follows a moved glass, even with foam over half the G', () => {
  const before = paint({foamY: 100}), after = paint({foamY: 240}), n = before.w*before.h;
  const ref = {data: Vision.gray(before.rgba, n), w: before.w, h: before.h}, mark = read(before).mark;
  const shifted = new Uint8Array(n), now = Vision.gray(after.rgba, n);
  for (let y = 4; y < before.h; y++) for (let x = 7; x < before.w; x++) shifted[y*before.w + x] = now[(y - 4)*before.w + x - 7];
  const moved = Vision.track(ref, {data: shifted, w: before.w, h: before.h}, mark, {range: 12});
  assert.ok(moved, 'still tracked'); assert.equal(moved.dx, 7); assert.equal(moved.dy, 4);
});

// ---- Scoring ---------------------------------------------------------------------------------
test('gaps the camera cannot separate share the win', () => {
  const rows = Scoring.rank([{number: 1, percent: 4.1, sigma: .6}, {number: 2, percent: -3.6, sigma: .6}, {number: 3, percent: 12, sigma: .6}, {number: 4, percent: null}]);
  assert.deepEqual(rows.map(r => [r.number, r.rank]), [[2, 1], [1, 1], [3, 3], [4, 4]]);
  const clear = Scoring.rank([{number: 1, percent: 4.1, sigma: .3}, {number: 2, percent: -1.0, sigma: .3}]);
  assert.deepEqual(clear.map(r => r.rank), [1, 2]);
});
test('a settle window becomes a median with an honest spread', () => {
  const score = Scoring.combine([5.0, 5.2, 4.9, 5.1, 9.0].map(percent => ({percent, sigmaPx: .3, h: 100})));
  assert.equal(score.percent, 5.1); assert.ok(score.sigma > .3 && score.sigma < 1);
  assert.match(Scoring.describe({percent: 5.1, sigma: .4}, 12), /5\.1% of G height ± 0\.4 · high · ≈ 0\.6 mm/);
  assert.doesNotMatch(Scoring.describe({percent: 5.1, sigma: .4}, 12), /nm/);
});

test('the score players see: 100 is perfect, and the closest glass scores highest, above or below alike', () => {
  assert.equal(Scoring.big({percent: 0}), '100'); assert.equal(Scoring.big({percent: 2.5}), '99.84'); assert.equal(Scoring.big({percent: -2.5}), '99.84');
  assert.equal(Scoring.big({percent: 31}), '98.0'); assert.equal(Scoring.big({percent: 5000}), '-222.6'); assert.equal(Scoring.big({percent: null}), '–');
  assert.equal(Scoring.side({percent: 5}), 'above'); assert.equal(Scoring.side({percent: -5}), 'below'); assert.equal(Scoring.side({percent: .05}), 'on the line');
  const rows = Scoring.rank([{number: 1, percent: 5, sigma: .1}, {number: 2, percent: -6, sigma: .1}]); assert.equal(rows[0].number, 1);
});
test('points are still worked out for the wording of a split', () => {
  assert.equal(Scoring.points({percent: 0}), 100); assert.equal(Scoring.points({percent: 1.5}), 98); assert.equal(Scoring.points({percent: 4.9}), 91); // near-perfect is 97 to 99, not a flat 100
  assert.equal(Scoring.points({percent: -10}), 81); assert.equal(Scoring.points({percent: 151}), 0); assert.equal(Scoring.points({percent: null}), null);
  assert.equal(Scoring.verdict({percent: .2, sigma: .4}), 'Perfect split · on the line');
  assert.equal(Scoring.verdict({percent: 5.8, sigma: .4}), 'Great split · a touch high');
  assert.equal(Scoring.verdict({percent: -29, sigma: .4}), 'Wide split · too low');
  assert.equal(Scoring.verdict({percent: 151, sigma: 3}), 'Missed the G · too high');
  // The second score is a real distance, and it keeps counting where the points have run out.
  assert.equal(Scoring.distance({percent: 10}, 12), '1.2 mm above the lip'); assert.equal(Scoring.distance({percent: -250}, 12), '3.0 cm below the lip');
  assert.equal(Scoring.distance({percent: 10}), 'about 1.2 mm above the lip');
});

// ---- Real photos (needs the dev-only image decoder) -------------------------------------------
let sharp = null; try { sharp = require('sharp'); } catch { /* photos are skipped without it */ }
async function still(file) {
  const {data, info} = await sharp(file).removeAlpha().ensureAlpha().raw().toBuffer({resolveWithObject: true});
  return Vision.still(data, info.width, info.height); // the very code the site runs
}
const percent = r => (r.lines[2] - r.lines[3]) * 100 / (r.lines[1] - r.lines[0]);
const real = name => path.join(__dirname, 'fixtures', 'real', name), art = name => path.join(__dirname, '..', 'art', name);
// Expected values are what the reader gave when checked by eye against each photo. They guard
// against regressions; they are not surveyed ground truth.
const CASES = [
  [art('example-glass.webp'), 'standalone', 60, 4],
  // Gaps judged from enlarged crops and pixel rows of each photo, good to a few % of the G.
  [real('guinness-outdoor-table.jpg'), 'wordmark', 125, 30],
  [real('guinness-search-screenshot.png'), 'wordmark', 19, 8],
  [real('guinness-pub-pink-blur.jpg'), 'wordmark', 15, 15],
  [real('close-dark-pub.jpg'), 'wordmark', 0, 8],
  [real('close-macro-blurred-bg.jpg'), 'wordmark', -2, 6],
  [real('close-sunny-outdoor.jpg'), 'wordmark', 0, 6],
  [real('close-wood-bar.jpg'), 'wordmark', -2, 8]
];
for (const [file, form, expected, slack] of CASES) {
  test('photo: ' + path.basename(file), {skip: !sharp || !fs.existsSync(file)}, async () => {
    const result = await Vision.readStill(await still(file));
    assert.ok(result.lines.length === 4, 'read: ' + result.reason);
    assert.equal(result.form, form);
    assert.ok(Math.abs(percent(result) - expected) <= slack, 'gap ' + percent(result).toFixed(1) + '% of G height');
  });
}
// The failure that reached a phone: the same photo, re-saved or a touch larger, used to get no reading at all.
// A change nobody can see must not change whether a glass is read, or move the reading far.
for (const [label, change] of [['re-saved', async f => sharp(await sharp(f).jpeg({quality: 95}).toBuffer())], ['10% larger', async f => sharp(f).resize(Math.round((await sharp(f).metadata()).width*1.1))], ['75% larger', async f => sharp(f).resize(Math.round((await sharp(f).metadata()).width*1.75))]]) {
  test('dark pub photo still reads when ' + label, {skip: !sharp || !fs.existsSync(real('close-dark-pub.jpg'))}, async () => {
    const {data, info} = await (await change(real('close-dark-pub.jpg'))).removeAlpha().ensureAlpha().raw().toBuffer({resolveWithObject: true});
    const result = await Vision.readStill(Vision.still(data, info.width, info.height));
    assert.ok(result.lines.length === 4, 'read: ' + result.reason);
    assert.equal(result.finder, 'word');
    assert.ok(Math.abs(percent(result)) <= 8, 'gap ' + percent(result).toFixed(1) + '% of G height');
  });
}
for (const name of ['brook.webp', 'root-beer-mug.webp', 'title.webp'].filter(name => fs.existsSync(art(name)))) {
  test('no G, no score: ' + name, {skip: !sharp}, async () => {
    const result = await Vision.readStill(await still(art(name)));
    assert.equal(result.lines.length, 0, 'must refuse, not guess');
  });
}
