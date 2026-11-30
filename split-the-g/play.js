// The rules of play that need no camera, so they can be tested on their own.
// kind: what sort of glass just arrived.  sharpness / sharpest: which pictures to score.  camera: which lens to hold.
// ticks: the four checks before a game.  voice: one spoken line at a time.  game: the whole game as a saved list of events.
const Play = (() => {
  const Score = typeof module !== 'undefined' ? require('./scoring.js') : Scoring;
  const Draw = typeof module !== 'undefined' ? require('./bracket.js') : Bracket;

  // ---- What kind of glass just arrived (L2) ----------------------------------------------------
  // look: {word: was the word read, h: foam above the lip in G-heights, or null when no foam line was found near the G}
  // full: the same, learned from the full glass at the check.  last: {h, spread, leftAt} of the glass scored just before.
  // 'same again' is only a hint for the players. Two good splits look alike, so the game never merges glasses by itself.
  function kind(look, full, last, now) {
    if (!look.word) return 'wrong way round';
    if (look.h == null) return full && full.h == null ? 'full' : 'unreadable';
    if (full && full.h != null && Math.abs(look.h - full.h) <= .15) return 'full';
    if (last && last.h != null && last.leftAt != null && now - last.leftAt < 20000 && Math.abs(look.h - last.h) <= (last.spread || 0) + .01) return 'same again';
    return 'played';
  }

  // ---- Sharpness (L6) ---------------------------------------------------------------------------
  // How much each pixel in the box differs from the average of its four neighbours, squared and averaged.
  // A blurred picture has small differences, so a low number.
  function sharpness(gray, w, h, box) {
    const l = Math.max(1, Math.floor(box.l)), r = Math.min(w - 2, Math.ceil(box.r)), t = Math.max(1, Math.floor(box.t)), b = Math.min(h - 2, Math.ceil(box.b));
    let sum = 0, n = 0;
    for (let y = t; y <= b; y++) for (let x = l; x <= r; x++) { const i = y*w + x, d = gray[i] - (gray[i - 1] + gray[i + 1] + gray[i - w] + gray[i + w]) / 4; sum += d*d; n++; }
    return n ? sum / n : 0;
  }
  // Keep the n sharpest of a run of pictures. add() returns true when the picture was kept.
  function sharpest(n = 3) {
    const kept = [];
    return {kept, add(frame) { if (kept.length < n) { kept.push(frame); kept.sort((a, b) => b.sharp - a.sharp); return true; }
      if (frame.sharp <= kept[n - 1].sharp) return false; kept[n - 1] = frame; kept.sort((a, b) => b.sharp - a.sharp); return true; }};
  }

  // ---- Which camera (L6) ------------------------------------------------------------------------
  // The main back lens by itself does not switch to another lens up close; the combined "Dual" and "Triple" cameras do.
  // devices: what the browser lists once the camera is allowed. Returns the id to hold, or null to leave the choice alone.
  function camera(devices) {
    const back = devices.filter(d => d.kind === 'videoinput' && /back|rear|environment/i.test(d.label || ''));
    const plain = back.find(d => /^back camera$/i.test(d.label.trim()));
    const pick = plain || back.find(d => !/ultra|wide|tele|dual|triple|macro|depth/i.test(d.label)) || null;
    return pick ? pick.deviceId : null;
  }

  // ---- The four ticks at the check (L9) ---------------------------------------------------------
  // see: {still, changed, letters, gPx, contrast, glare}. Each tick is true, or a few words saying what to do.
  function ticks(see) {
    const light = !see.letters ? 'Waiting for the word' : see.gPx < 40 ? 'The G is too small. Move the phone closer.' : see.glare > .3 ? 'Glare on the glass. Turn it or shade the light.' : see.contrast < 28 ? 'Too dim. Add light from the front.' : true;
    return {still: see.still ? true : 'Keep the phone and holder still.', glass: see.changed ? true : 'Put a full glass in the holder.',
      word: see.letters >= 6 ? true : see.changed ? 'Turn the G to the camera.' : 'Waiting for a glass', light, all: !!see.still && !!see.changed && see.letters >= 6 && light === true,
      note: light === true && see.gPx < 120 ? 'The G is small in the picture. Scores will be coarser. Closer is better.' : ''};
  }

  // ---- One voice at a time (L8) -----------------------------------------------------------------
  // engine: {speak(text, started, ended), cancel()}. fallback(text) runs when the phone gives no sign of speaking.
  function voice(engine, fallback = () => {}, timers = {set: (fn, ms) => setTimeout(fn, ms), clear: id => clearTimeout(id)}) {
    let busy = false, waiting = null, watch = null, turn = 0;
    function begin(line) {
      const mine = ++turn; busy = true;
      watch = timers.set(() => { if (mine === turn) { watch = null; busy = false; try { engine.cancel(); } catch (error) { /* nothing to stop */ } fallback(line); next(); } }, 1000);
      try { engine.speak(line, () => { if (mine === turn && watch) { timers.clear(watch); watch = null; } }, () => { if (mine === turn) { if (watch) { timers.clear(watch); watch = null; } busy = false; next(); } }); }
      catch (error) { if (watch) timers.clear(watch); watch = null; busy = false; fallback(line); next(); }
    }
    function next() { if (!busy && waiting != null) { const line = waiting; waiting = null; begin(line); } }
    return {say(line, urgent) {
        if (urgent) { waiting = null; if (busy) { turn++; if (watch) { timers.clear(watch); watch = null; } busy = false; try { engine.cancel(); } catch (error) { /* nothing to stop */ } } begin(line); }
        else if (busy) waiting = line; // newest wins
        else begin(line); },
      stop() { waiting = null; turn++; if (watch) { timers.clear(watch); watch = null; } busy = false; try { engine.cancel(); } catch (error) { /* nothing to stop */ } },
      get busy() { return busy; }, get waiting() { return waiting; }};
  }

  // ---- The game as a list of events (L5) --------------------------------------------------------
  // start: {format: 'round' | 'knockout', names, second}. For a knockout the names are kept in their drawn order,
  // so working the game out again always gives the same bracket.
  // events: {type: 'glass', id, player, percent, sigma, pixel, ...} · {type: 'undo'} · {type: 'reassign', glass, to} · {type: 'left', player}
  function shuffle(names, random = Math.random) { const a = names.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random()*(i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  function create(start, events = []) {
    if (start.format === 'knockout' && (start.names.length < Draw.MIN || start.names.length > Draw.MAX)) throw new Error('A knockout needs ' + Draw.MIN + ' to ' + Draw.MAX + ' players');
    if (new Set(start.names).size !== start.names.length) throw new Error('Two players have the same name');
    const game = {start, events,
      add(event) { if (event.type === 'glass' && event.id == null) event.id = 1 + events.reduce((m, e) => Math.max(m, e.id || 0), 0); events.push(event); return game.state(); },
      undo() { return game.add({type: 'undo'}); },
      canUndo() { return events.reduce((n, e) => e.type === 'undo' ? Math.max(0, n - 1) : n + 1, 0) > 0; },
      state() { return work(start, events); }};
    return game;
  }
  const beats = (a, b) => { // does glass a beat glass b, or is it too close to call?
    const sa = Score.scored(a), sb = Score.scored(b); if (!sa && !sb) return 'tie'; if (sa !== sb) return sa ? 'a' : 'b';
    const d = Math.abs(a.percent) - Math.abs(b.percent); return Math.abs(d) < Score.tolerance(a, b) ? 'tie' : d < 0 ? 'a' : 'b'; };
  function work(start, events) {
    // First pass: what has been crossed out, and who each glass ended up belonging to.
    const live = [], owner = {};
    for (const e of events) { if (e.type === 'undo') live.pop(); else live.push(e); }
    for (const e of live) if (e.type === 'reassign') owner[e.glass] = e.to;
    const left = new Set(), glasses = [], held = [], out = {format: start.format, names: start.names, glasses, held, left, done: false, current: null, match: null, tie: 0, results: [], champion: null, winners: []};
    const mine = e => owner[e.id] || e.player;
    if (start.format !== 'knockout') {
      // Everyone once: each player's newest glass counts.
      const got = {};
      for (const e of live) { if (e.type === 'left') left.add(e.player); if (e.type === 'glass') { const g = {...e, player: mine(e), number: start.names.indexOf(mine(e)) + 1}; if (start.names.includes(g.player)) { got[g.player] = g; glasses.push(g); } else held.push(g); } }
      out.turns = start.names.filter(n => got[n]).map(n => got[n]);
      out.current = start.names.find(n => !got[n] && !left.has(n)) || null;
      out.done = !out.current; out.table = Score.rank(out.turns);
      if (out.done) { out.winners = out.table.filter(r => r.rank === 1 && Score.scored(r)).map(r => r.player); out.champion = out.winners.length === 1 ? out.winners[0] : null; }
      return out;
    }
    const t = Draw.make(start.names, {seeded: true, second: !!start.second}); out.bracket = t;
    let have = {}, tie = 0;
    const walk = () => { for (let m; (m = Draw.next(t)) && (left.has(m.a) || left.has(m.b));) { const w = left.has(m.a) ? m.b : m.a; Draw.report(t, m.id, w); out.results.push({id: m.id, name: m.name, a: m.a, b: m.b, winner: w, walkover: true}); } };
    const settle = () => { const m = Draw.next(t); if (!m || !have[m.a] || !have[m.b]) return;
      const r = beats(have[m.a], have[m.b]);
      if (r === 'tie') { tie++; have = {}; return; }
      const w = r === 'a' ? m.a : m.b; Draw.report(t, m.id, w); out.results.push({id: m.id, name: m.name, a: m.a, b: m.b, winner: w, glassA: have[m.a], glassB: have[m.b], ties: tie}); have = {}; tie = 0; walk(); };
    walk();
    for (const e of live) {
      if (e.type === 'left') { left.add(e.player); const m = Draw.next(t); if (m && (m.a === e.player || m.b === e.player)) { have = {}; tie = 0; } walk(); continue; }
      if (e.type !== 'glass') continue;
      const m = Draw.next(t), g = {...e, player: mine(e)}; if (!m) { held.push(g); continue; }
      g.match = m.id; g.number = start.names.indexOf(g.player) + 1;
      if (g.player !== m.a && g.player !== m.b) { held.push(g); continue; } // not in this match: ask whose it is
      have[g.player] = g; glasses.push(g); settle();
    }
    const m = Draw.next(t);
    out.match = m; out.tie = tie; out.have = have; out.champion = t.champion; out.done = !m;
    out.current = m ? (!have[m.a] ? m.a : m.b) : null;
    if (out.done && t.champion) out.winners = [t.champion];
    return out;
  }
  // Who a glass could be moved to: players still owed a glass right now.
  function takers(state, except) {
    if (state.format === 'knockout') return state.match ? [state.match.a, state.match.b].filter(n => n !== except) : [];
    return state.names.filter(n => n !== except && !state.left.has(n));
  }

  return {kind, sharpness, sharpest, camera, ticks, voice, shuffle, create, takers, beats};
})();
if (typeof module !== 'undefined') module.exports = Play;
