// The knockout draw, for any number of players from 4 up to MAX.
// Standard single elimination, or double elimination ("second chance"): lose once and you drop into the losers'
// bracket, lose twice and you are out. The losers' bracket ends in the challenge, against the loser of the winners'
// final, and the winner of the challenge takes the last place in the final. So nobody comes back straight into the
// final; they have to win their way there.
// Players are placed like a seeded college bracket: 1 against the lowest, 2 in the opposite half, and so on, with
// free passes going to the top places. With no records kept yet the order is shuffled, which makes the draw random.
const Bracket = (() => {
  const MAX = 32, MIN = 4;
  // Seed order down the bracket for a size that is a power of two: 4 -> 1,4,2,3. 8 -> 1,8,4,5,2,7,3,6.
  function order(size) { let o = [1, 2]; while (o.length < size) { const n = o.length*2 + 1; o = o.flatMap(s => [s, n - s]); } return o; }
  const stageName = left => left === 1 ? 'Final' : left === 2 ? 'Semi-final' : left === 4 ? 'Quarter-final' : 'Round of ' + 2*left;

  // names: best first when seeded, any order otherwise. Returns the whole tournament, ready to play.
  function make(names, options = {}) {
    const n = names.length; if (n < MIN || n > MAX) throw new Error('A knockout needs ' + MIN + ' to ' + MAX + ' players');
    const random = options.random || Math.random, players = names.slice();
    if (!options.seeded) for (let i = n - 1; i > 0; i--) { const j = Math.floor(random()*(i + 1)); [players[i], players[j]] = [players[j], players[i]]; }
    let size = 4, rounds = 2; while (size < n) { size *= 2; rounds++; }
    const second = !!options.second, seeds = order(size), matches = [], W = [], L = [];
    const add = (id, name, a, b, extra) => { const m = {id, name, a, b, done: false, played: false, winner: null, loser: null, ...extra}; matches.push(m); return m; };
    // Winners' bracket (the whole bracket, when there is no second chance).
    for (let r = 1; r <= rounds; r++) { W[r] = []; const count = size >> r, label = second && count === 1 ? "Winners' final" : stageName(count);
      for (let i = 0; i < count; i++) W[r].push(add('W' + r + '-' + (i + 1), label + (count > 1 ? ' ' + (i + 1) : ''),
        r === 1 ? {seed: seeds[2*i]} : {w: W[r - 1][2*i].id}, r === 1 ? {seed: seeds[2*i + 1]} : {w: W[r - 1][2*i + 1].id}, {side: 'W', round: r})); }
    if (second) {
      // Losers' bracket: rounds alternate between "survivors pair off" and "survivors meet the players just knocked down".
      const total = 2*(rounds - 1); let prev = null;
      for (let r = 1; r <= total; r++) { L[r] = []; const last = r === total, label = last ? 'The challenge' : 'Second chance, round ' + r;
        if (r === 1) { for (let i = 0; i < size / 4; i++) L[r].push(add('L1-' + (i + 1), label + ' · ' + (i + 1), {l: W[1][2*i].id}, {l: W[1][2*i + 1].id}, {side: 'L', round: r})); }
        else if (r % 2 === 0) { const from = W[r / 2 + 1], count = prev.length; // drop-in round; the newcomers come in from the far end, so early rematches are rare
          for (let i = 0; i < count; i++) L[r].push(add('L' + r + '-' + (i + 1), label + (count > 1 ? ' · ' + (i + 1) : ''), {w: prev[i].id}, {l: from[count - 1 - i].id}, {side: 'L', round: r})); }
        else { const count = prev.length / 2; for (let i = 0; i < count; i++) L[r].push(add('L' + r + '-' + (i + 1), label + (count > 1 ? ' · ' + (i + 1) : ''), {w: prev[2*i].id}, {w: prev[2*i + 1].id}, {side: 'L', round: r})); }
        prev = L[r]; }
      add('F', 'Final', {w: W[rounds][0].id}, {w: L[total][0].id}, {side: 'F', round: rounds + 1});
    }
    // The order matches are played in: each winners' round, then the losers' rounds that it feeds.
    const key = m => m.side === 'F' ? 1e6 : m.side === 'W' ? (m.round - 1)*3 : m.round === 1 ? 1 : (m.round % 2 === 0 ? (m.round / 2)*3 + 1 : ((m.round - 1) / 2)*3 + 2);
    matches.forEach((m, i) => { m.at = key(m)*1000 + i; }); matches.sort((p, q) => p.at - q.at);
    const t = {size, rounds, second, players, matches, byId: Object.fromEntries(matches.map(m => [m.id, m])), champion: null};
    settle(t); return t;
  }
  // Who stands in one side of a match: a name, null for nobody (a free pass), or undefined while it is not yet known.
  function who(t, src) { if ('seed' in src) return src.seed <= t.players.length ? t.players[src.seed - 1] : null;
    const m = t.byId[src.w || src.l]; return m.done ? ('w' in src ? m.winner : m.loser) : undefined; }
  // Free passes settle themselves: a match with one player sends that player on, with nobody dropping down.
  function settle(t) { for (let changed = true; changed;) { changed = false;
      for (const m of t.matches) { if (m.done) continue; const a = who(t, m.a), b = who(t, m.b); if (a === undefined || b === undefined) continue;
        if (a === null || b === null) { m.done = true; m.winner = a === null ? b : a; m.loser = null; changed = true; } } }
    const last = t.matches[t.matches.length - 1]; t.champion = last.done ? last.winner : null; return t; }
  // The next match to play, with both names, or null when the tournament is over.
  function next(t) { for (const m of t.matches) { if (m.done) continue; const a = who(t, m.a), b = who(t, m.b); if (a && b) return {id: m.id, name: m.name, a, b}; } return null; }
  function report(t, id, winner) { const m = t.byId[id], a = who(t, m.a), b = who(t, m.b); if (m.done || !a || !b || (winner !== a && winner !== b)) throw new Error('Not a result for ' + id);
    m.done = true; m.played = true; m.winner = winner; m.loser = winner === a ? b : a; return settle(t); }
  // How big a tournament is before it starts: real matches, drinks, and free passes in the first round.
  function size(n, second) { let s = 4; while (s < n) s *= 2; return {matches: second ? 2*n - 2 : n - 1, drinks: 2*(second ? 2*n - 2 : n - 1), passes: s - n}; }
  return {MAX, MIN, order, make, next, report, size, who};
})();
if (typeof module !== 'undefined') module.exports = Bracket;
