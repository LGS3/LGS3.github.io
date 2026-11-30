const test = require('node:test'), assert = require('node:assert'), Bracket = require('../bracket.js');
function seeded(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// Play a whole tournament with random winners; return what happened.
function play(n, second, rnd) { const names = Array.from({length: n}, (_, i) => 'P' + (i + 1)), t = Bracket.make(names, {second, random: rnd}), losses = {}, glasses = {}; let played = 0;
  for (let m; (m = Bracket.next(t));) { const w = rnd() < .5 ? m.a : m.b, l = w === m.a ? m.b : m.a; assert.ok((losses[m.a] || 0) < (second ? 2 : 1) && (losses[m.b] || 0) < (second ? 2 : 1), 'a knocked-out player was called again');
    Bracket.report(t, m.id, w); losses[l] = (losses[l] || 0) + 1; glasses[m.a] = (glasses[m.a] || 0) + 1; glasses[m.b] = (glasses[m.b] || 0) + 1; played++; assert.ok(played < 200); }
  return {t, played, losses, most: Math.max(...Object.values(glasses))}; }
test('every size from 4 to the limit plays out with the right number of matches', () => {
  for (let n = Bracket.MIN; n <= Bracket.MAX; n++) for (const second of [false, true]) for (let seed = 1; seed <= 12; seed++) {
    const r = play(n, second, seeded(n*100 + seed + (second ? 7 : 0)));
    assert.ok(r.t.champion, `no champion for ${n} players`);
    assert.equal(r.played, Bracket.size(n, second).matches, `${n} players, second chance ${second}`);
    assert.ok((r.losses[r.t.champion] || 0) <= (second ? 1 : 0)); } });
test('seeded like a college bracket: 1 and 2 can only meet at the end, and free passes go to the top places', () => {
  assert.deepEqual(Bracket.order(8), [1, 8, 4, 5, 2, 7, 3, 6]);
  const t = Bracket.make(['A', 'B', 'C', 'D', 'E', 'F'], {seeded: true});   // 6 players in a bracket of 8: A and B pass
  const first = []; for (let m; (m = Bracket.next(t)) && m.id.startsWith('W1');) { first.push([m.a, m.b]); Bracket.report(t, m.id, m.a); }
  assert.deepEqual(first, [['D', 'E'], ['C', 'F']]); });
test('too few or too many players is refused', () => { assert.throws(() => Bracket.make(['A', 'B', 'C'])); assert.throws(() => Bracket.make(Array.from({length: Bracket.MAX + 1}, (_, i) => 'P' + i))); });
