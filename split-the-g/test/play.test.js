const test = require('node:test'), assert = require('node:assert'), Play = require('../play.js');
const glass = (player, percent, sigma = .3) => ({type: 'glass', player, percent, sigma});

test('kind of glass: wrong way round, full, same again, played', () => {
  assert.equal(Play.kind({word: false}, {h: 2}, null, 0), 'wrong way round');
  assert.equal(Play.kind({word: true, h: 1.95}, {h: 2}, null, 0), 'full');
  assert.equal(Play.kind({word: true, h: null}, {h: null}, null, 0), 'full');
  assert.equal(Play.kind({word: true, h: null}, {h: 2}, null, 0), 'unreadable');
  const last = {h: .10, spread: .01, leftAt: 1000};
  assert.equal(Play.kind({word: true, h: .115}, {h: 2}, last, 5000), 'same again');
  assert.equal(Play.kind({word: true, h: .12}, {h: 2}, last, 30000), 'played');
  assert.equal(Play.kind({word: true, h: .30}, {h: 2}, last, 5000), 'played');
});

test('sharpness: a blurred picture scores lower, and the sharpest three are kept', () => {
  const w = 40, h = 40, sharp = new Float32Array(w*h), soft = new Float32Array(w*h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) sharp[y*w + x] = (x >> 2) % 2 ? 200 : 20;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) soft[y*w + x] = (sharp[y*w + x - 1] + sharp[y*w + x] + sharp[y*w + x + 1]) / 3;
  const box = {l: 5, r: 35, t: 5, b: 35};
  assert.ok(Play.sharpness(sharp, w, h, box) > 2*Play.sharpness(soft, w, h, box));
  const keep = Play.sharpest(3); [5, 1, 9, 3, 7, 2].forEach((s, i) => keep.add({sharp: s, i}));
  assert.deepEqual(keep.kept.map(f => f.sharp), [9, 7, 5]);
});

test('camera: the plain back camera is chosen over the combined ones', () => {
  const d = label => ({kind: 'videoinput', label, deviceId: label});
  assert.equal(Play.camera([d('Front Camera'), d('Back Triple Camera'), d('Back Ultra Wide Camera'), d('Back Camera'), d('Back Telephoto Camera')]), 'Back Camera');
  assert.equal(Play.camera([d('camera2 1, facing front'), d('camera2 0, facing back')]), 'camera2 0, facing back');
  assert.equal(Play.camera([d('FaceTime HD Camera')]), null);
});

test('the four ticks', () => {
  assert.equal(Play.ticks({still: true, changed: true, letters: 8, gPx: 150, contrast: 80, glare: 0}).all, true);
  const small = Play.ticks({still: true, changed: true, letters: 8, gPx: 70, contrast: 80, glare: 0});
  assert.equal(small.all, true); assert.ok(small.note);
  assert.equal(Play.ticks({still: true, changed: true, letters: 3, gPx: 150, contrast: 80, glare: 0}).all, false);
  assert.equal(Play.ticks({still: true, changed: true, letters: 8, gPx: 150, contrast: 80, glare: .5}).all, false);
  assert.equal(Play.ticks({still: false, changed: true, letters: 8, gPx: 150, contrast: 80, glare: 0}).all, false);
});

test('one voice at a time: newest waiting line wins, urgent cuts in, silence falls back', () => {
  const spoken = [], fell = [], pending = []; let ends = [], cancelled = 0;
  const engine = {speak(text, started, ended) { spoken.push(text); if (text !== 'silent') started(); ends.push(ended); }, cancel() { cancelled++; }};
  const timers = {set(fn) { pending.push(fn); return fn; }, clear(fn) { const i = pending.indexOf(fn); if (i >= 0) pending.splice(i, 1); }};
  const v = Play.voice(engine, t => fell.push(t), timers);
  v.say('one'); v.say('two'); v.say('three');
  assert.deepEqual(spoken, ['one']); assert.equal(v.waiting, 'three');
  ends.shift()(); assert.deepEqual(spoken, ['one', 'three']);
  v.say('later'); v.say('Maya, 94', true);
  assert.deepEqual(spoken, ['one', 'three', 'Maya, 94']); assert.equal(v.waiting, null); assert.ok(cancelled >= 1);
  ends = []; v.say('silent', true); assert.equal(pending.length, 1); pending[0]();
  assert.deepEqual(fell, ['silent']); assert.equal(v.busy, false);
});

test('everyone once: order, undo, reassign, leaving', () => {
  const g = Play.create({format: 'round', names: ['Maya', 'Tom', 'Ana']});
  assert.equal(g.state().current, 'Maya');
  g.add(glass('Maya', 4)); assert.equal(g.state().current, 'Tom');
  g.add(glass('Tom', -1)); g.undo(); assert.equal(g.state().current, 'Tom');
  g.add(glass('Tom', 9)); const id = g.events[g.events.length - 1].id;
  g.add({type: 'reassign', glass: id, to: 'Ana'}); assert.equal(g.state().current, 'Tom');
  g.undo(); assert.equal(g.state().current, 'Ana');
  g.add({type: 'left', player: 'Ana'}); const s = g.state();
  assert.equal(s.done, true); assert.deepEqual(s.winners, ['Maya']);
  while (g.canUndo()) g.undo(); assert.equal(g.state().current, 'Maya'); assert.equal(g.state().glasses.length, 0);
});

test('knockout: matches, a tie means one more each, undo steps back through a result', () => {
  const g = Play.create({format: 'knockout', names: ['A', 'B', 'C', 'D']});
  let s = g.state(); assert.deepEqual([s.match.a, s.match.b], ['A', 'D']); assert.equal(s.current, 'A');
  g.add(glass('A', 5)); s = g.add(glass('D', 5.1)); assert.equal(s.tie, 1); assert.equal(s.current, 'A'); assert.equal(s.match.id, 'W1-1');
  g.add(glass('A', 5)); s = g.add(glass('D', 1)); assert.equal(s.results[0].winner, 'D'); assert.deepEqual([s.match.a, s.match.b], ['B', 'C']);
  s = g.undo(); assert.equal(s.match.id, 'W1-1'); assert.equal(s.current, 'D');
  g.add(glass('D', 1)); g.add(glass('B', 2)); g.add(glass('C', 20)); g.add(glass('D', 0)); s = g.add(glass('B', 3));
  assert.equal(s.done, true); assert.equal(s.champion, 'D');
});

test('knockout: someone leaving gives walkovers, a wrong glass is held, and replay is the same every time', () => {
  const names = ['A', 'B', 'C', 'D', 'E'], g = Play.create({format: 'knockout', names, second: true});
  let s = g.add({type: 'left', player: g.state().match.a}); assert.ok(s.results.some(r => r.walkover));
  s = g.add(glass('nobody', 3)); assert.equal(s.held.length, 1);
  for (let n = 0; n < 60 && !s.done; n++) s = g.add(glass(s.current, n % 2 ? 3 : 12));
  assert.equal(s.done, true); assert.ok(s.champion);
  const again = Play.create(g.start, JSON.parse(JSON.stringify(g.events))).state();
  assert.equal(again.champion, s.champion); assert.equal(again.results.length, s.results.length);
});

test('a knockout refuses fewer than 4 players and repeated names', () => {
  assert.throws(() => Play.create({format: 'knockout', names: ['A', 'B', 'C']}));
  assert.throws(() => Play.create({format: 'round', names: ['A', 'A']}));
});
