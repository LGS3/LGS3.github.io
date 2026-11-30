// The labelling page. A person marks on a photo where the G, the bottom of the foam and the glass
// really are. Those marks are the truth the reader is scored against (tools/eval.js). The reader's
// own guess is used only to aim the zoom, never to place a mark, so labels are not pulled toward it.
(() => {
  'use strict';
  const VERSION = 1, $ = id => document.getElementById(id);
  const canvas = $('view'), ctx = canvas.getContext('2d'), loupe = $('loupe'), lctx = loupe.getContext('2d');
  const COLOR = {g: '#5ad1ff', rim: '#ff5fae', fade: '#ffa94d', print: '#b8f55a', side: '#ffe14d', extra: '#c9a7ff'};
  const STEPS = [
    {key: 'gTop', color: 'g', title: 'Top of the G', hint: 'Tap the very top of the letter G. The mark lands just above your fingertip: slide to adjust it, then lift. Two fingers zoom and move the photo.', count: 1, aim: 'g'},
    {key: 'gBottom', color: 'g', title: 'Bottom of the G', hint: 'Tap the very bottom of the G.', count: 1, aim: 'g'},
    {key: 'gBar', color: 'g', title: 'The inner lip of the G', hint: 'Tap the middle of the short flat lip inside the G, wherever it sits on this G. This is the line the foam should land on.', count: 1, aim: 'g'},
    {key: 'gSides', color: 'g', title: 'Left and right of the G', hint: 'Tap the left edge of the G, then its right edge.', count: 2, optional: true, aim: 'g'},
    {key: 'rim', color: 'rim', title: 'Bottom of the foam', hint: 'Tap along the line where the foam ends and the dark drink begins, at the very bottom of any fade. Go from one side of the glass to the other, with extra taps close to the G.', min: 5, aim: 'glass'},
    {key: 'fade', color: 'fade', title: 'Top of the fade', hint: 'If the foam fades into the drink through a tan band, tap along the top of that band, where the foam is fully pale. Skip this if the edge is sharp.', min: 3, optional: true, aim: 'glass'},
    {key: 'print', color: 'print', title: 'Bottoms of the letters', hint: 'Tap the bottom of each letter you can see. For a G on its own, one tap at its bottom.', min: 1, optional: true, aim: 'word'},
    {key: 'left', color: 'side', title: 'Left side of the glass', hint: 'Tap down the left edge of the glass, from the top to as low as you can see it. Skip it if the edge is out of the picture.', min: 3, optional: true, aim: 'all'},
    {key: 'right', color: 'side', title: 'Right side of the glass', hint: 'Now the right edge, from the top down.', min: 3, optional: true, aim: 'all'},
    {key: 'foamTop', color: 'extra', title: 'Top of the foam', hint: 'Optional. Tap along the top surface of the foam, if you can see it.', min: 3, optional: true, aim: 'all'},
    {key: 'mouth', color: 'extra', title: 'Rim of the glass', hint: 'Optional. Tap along the top rim of the glass itself.', min: 3, optional: true, aim: 'all'},
    {key: 'base', color: 'extra', title: 'Base of the glass', hint: 'Optional. Tap along the bottom edge of the glass.', min: 3, optional: true, aim: 'all'},
    {key: 'tags', kind: 'tags', title: 'About this photo'},
    {key: 'done', kind: 'done', title: 'Marked'}
  ];
  const TAGS = {drink: ['stout', 'root beer', 'other'], settled: ['settled', 'still settling'], light: ['bright', 'dim', 'coloured'], background: ['plain', 'busy', 'dark'],
                framing: ['close-up', 'whole glass'], camera: ['level', 'from above', 'from below'], glass: ['Guinness pint', 'my G glass', 'other']};
  const MARKS = STEPS.filter(s => !s.kind), blank = () => Object.fromEntries(MARKS.map(s => [s.key, []]));

  let photo = null, marks = blank(), tags = {}, step = 0, guess = null, touched = false, queue = [], db = null, dbState = 'waiting';
  let memory = {};
  const view = {k: 1, x: 0, y: 0};

  // ---- Saved labels: on this device always, and with the page itself when it offers a store ----
  const local = {
    read() { try { return JSON.parse(localStorage.getItem('stg-labels') || '{}') || {}; } catch { return {}; } },
    write() { try { localStorage.setItem('stg-labels', JSON.stringify(memory)); } catch { /* private mode: the page still works */ } }
  };
  memory = local.read();
  let chain = Promise.resolve(), timer = 0;
  const complete = label => label && label.g && label.g.top && label.g.bottom && label.g.bar && label.rim && label.rim.length >= 2;
  function keep(label, now) {
    memory[label.id] = label; local.write();
    if (!db || !complete(label)) return;
    clearTimeout(timer);
    timer = setTimeout(() => { const body = {id: label.id, photo: label.photo, at: label.at, text: JSON.stringify(memory[label.id] || label)};
      chain = chain.then(() => db.doc('labels/' + label.id).set(body)).then(() => { dbState = 'saved'; sync(); }, () => { dbState = 'failed'; sync(); }); }, now ? 0 : 700);
  }
  function forget(id) { delete memory[id]; local.write(); if (db) chain = chain.then(() => db.doc('labels/' + id).delete()).catch(() => {}); }
  async function connect() {
    let store = null; try { store = window.claude && window.claude.use ? await window.claude.use('db') : null; } catch { store = null; }
    db = store; dbState = db ? 'ready' : 'none'; sync();
    if (!db) return;
    try { const snap = await db.collection('labels').get();
      for (const doc of snap.docs) { const body = doc.data(); if (!body || typeof body.text !== 'string') continue;
        let label; try { label = JSON.parse(body.text); } catch { continue; }
        if (label && label.id && (!memory[label.id] || String(memory[label.id].at) < String(label.at))) memory[label.id] = label; }
      local.write();
      for (const label of Object.values(memory)) if (complete(label) && !snap.docs.some(d => d.id === label.id)) keep(label, true); // marked while offline
    } catch { dbState = 'failed'; }
    sync(); if ($('sheet').classList.contains('open')) list();
  }
  function sync() {
    const text = dbState === 'saved' || dbState === 'ready' ? 'Your labels are saved with this page. Claude can read them from here.'
      : dbState === 'waiting' ? 'Connecting to this page’s store…'
      : dbState === 'failed' ? 'Could not save to the page just now. Your labels are still on this device. Use Copy all labels and paste them to Claude.'
      : 'Saved on this device only. Use Copy all labels and paste them to Claude.';
    $('sync').textContent = text; const line = $('saved'); if (line) { line.textContent = text; line.classList.toggle('warn', dbState === 'failed'); }
  }

  // ---- The photo ----
  const round1 = v => Math.round(v*10) / 10, median = v => { const s = v.slice().sort((a, b) => a - b); return s.length ? s[s.length >> 1] : 1; };
  function fingerprint(img) { // a 12x12 grey thumbnail: enough to match this photo to a copy of it elsewhere
    const c = document.createElement('canvas'); c.width = c.height = 96; const x = c.getContext('2d', {willReadFrequently: true});
    x.drawImage(img, 0, 0, 96, 96); const small = Vision.still(x.getImageData(0, 0, 96, 96).data, 96, 96).render(0, 0, 96, 96, 12, 12);
    let thumb = '', hash = 2166136261;
    for (let i = 0; i < 144; i++) { const v = Math.round(.299*small[4*i] + .587*small[4*i + 1] + .114*small[4*i + 2]); thumb += v.toString(16).padStart(2, '0'); hash = Math.imul(hash ^ (v >> 3), 16777619) >>> 0; }
    return {thumb, id: 'p' + hash.toString(16).padStart(8, '0') + '-' + img.naturalWidth + 'x' + img.naturalHeight};
  }
  async function load(source, name) {
    const img = new Image(); img.src = typeof source === 'string' ? source : URL.createObjectURL(source);
    try { await img.decode(); } catch { busy('That file could not be opened as a photo.'); return; }
    photo = {img, w: img.naturalWidth, h: img.naturalHeight, name, ...fingerprint(img)};
    marks = blank(); tags = {}; guess = null; touched = false;
    const saved = memory[photo.id]; if (saved) restore(saved);
    step = saved && complete(saved) ? STEPS.length - 1 : Math.max(0, MARKS.findIndex(s => !marks[s.key].length));
    $('name').textContent = name; resize(); aim('all'); panel(); draw();
    busy('Finding the G to aim the zoom…'); const mine = photo;
    try { const r = await PhotoReader.read(img, () => photo !== mine); if (photo !== mine) return;
      if (r && r.lines.length) { const [t, b, bar, foam] = r.lines;
        guess = {box: {l: r.box.l, r: r.box.r, t, b, wordRight: r.wordRight}, foam, bar, gap: (bar - foam)*100 / (b - t), sigma: r.sigma*100 / (b - t), form: r.form, lines: r.lines.map(round1)};
      } else guess = {failed: r ? r.reason : 'stopped'};
    } catch { guess = {failed: 'error'}; }
    busy(guess.failed ? 'Pinch with two fingers to zoom in on the G.' : ''); if (guess.failed) setTimeout(() => busy(''), 5000);
    if (!touched && !STEPS[step].kind) { aim(STEPS[step].aim); draw(); }
  }
  const busy = text => { $('busy').textContent = text; };
  function restore(label) {
    const px = (label.noise || 1.5) / 1.5, put = (key, list) => { marks[key] = (list || []).map(p => [p[0], p[1], px]); }, g = label.g || {};
    put('gTop', g.top ? [g.top] : []); put('gBottom', g.bottom ? [g.bottom] : []); put('gBar', g.bar ? [g.bar] : []); put('gSides', g.left && g.right ? [g.left, g.right] : []);
    for (const k of ['rim', 'fade', 'print', 'left', 'right', 'foamTop', 'mouth', 'base']) put(k, label[k]);
    tags = {...(label.tags || {})};
  }
  function toLabel() {
    const pt = m => [round1(m[0]), round1(m[1])], byX = list => list.map(pt).sort((a, b) => a[0] - b[0]), byY = list => list.map(pt).sort((a, b) => a[1] - b[1]);
    const g = {}, sides = byX(marks.gSides), all = MARKS.flatMap(s => marks[s.key]);
    if (marks.gTop[0]) g.top = pt(marks.gTop[0]); if (marks.gBottom[0]) g.bottom = pt(marks.gBottom[0]); if (marks.gBar[0]) g.bar = pt(marks.gBar[0]);
    if (sides.length === 2) { g.left = sides[0]; g.right = sides[1]; }
    const label = {id: photo.id, photo: photo.name, size: [photo.w, photo.h], thumb: photo.thumb, noise: Math.max(.5, round1(1.5*median(all.map(m => m[2] || 1)))),
                   by: 'owner', at: new Date().toISOString(), tags: {...tags}, g, rim: byX(marks.rim)};
    for (const k of ['fade', 'print', 'foamTop', 'mouth', 'base']) if (marks[k].length) label[k] = byX(marks[k]);
    for (const k of ['left', 'right']) if (marks[k].length) label[k] = byY(marks[k]);
    label.reader = !guess ? {reason: 'not finished'} : guess.failed ? {reason: guess.failed} : {gap: round1(guess.gap), sigma: round1(guess.sigma), form: guess.form, lines: guess.lines};
    label.page = VERSION; return label;
  }

  // ---- The view: where the photo sits on the screen ----
  const toScreen = p => [p[0]*view.k + view.x, p[1]*view.k + view.y], toPhoto = (x, y) => [(x - view.x) / view.k, (y - view.y) / view.k];
  let box = {width: 300, height: 300};
  function resize() { const r = canvas.getBoundingClientRect(), d = window.devicePixelRatio || 1; box = {width: r.width, height: r.height}; canvas.width = Math.max(1, Math.round(r.width*d)); canvas.height = Math.max(1, Math.round(r.height*d)); }
  function frame(l, t, r, b) { const pad = 14, w = Math.max(1, r - l), h = Math.max(1, b - t);
    view.k = Math.min((box.width - 2*pad) / w, (box.height - 2*pad) / h); view.x = (box.width - w*view.k) / 2 - l*view.k; view.y = (box.height - h*view.k) / 2 - t*view.k; }
  function gBox() { // from the person's own marks once there are some, else from the reader's guess
    const top = marks.gTop[0], bottom = marks.gBottom[0];
    if (top && bottom) { const h = Math.abs(bottom[1] - top[1]), cx = (top[0] + bottom[0]) / 2, s = marks.gSides;
      return {l: s.length === 2 ? Math.min(s[0][0], s[1][0]) : cx - .45*h, r: s.length === 2 ? Math.max(s[0][0], s[1][0]) : cx + .45*h, t: Math.min(top[1], bottom[1]), b: Math.max(top[1], bottom[1]),
              wordRight: guess && !guess.failed ? guess.box.wordRight : null, foam: marks.rim.length ? marks.rim[0][1] : null}; }
    return guess && !guess.failed ? {...guess.box, foam: guess.foam} : null;
  }
  function aim(kind) {
    if (!photo) return; const b = gBox();
    if (!b || kind === 'all') return frame(0, 0, photo.w, photo.h);
    const h = Math.max(4, b.b - b.t), right = b.wordRight && b.wordRight > b.r ? b.wordRight : b.r, foam = b.foam === null || b.foam === undefined ? b.t : b.foam;
    if (kind === 'g') return frame(b.l - .9*h, b.t - .9*h, b.r + .9*h, b.b + .9*h);
    if (kind === 'word') return frame(b.l - h, b.t - 1.2*h, right + h, b.b + 1.2*h);
    const cx = (b.l + right) / 2, half = Math.max(right - b.l, 4.5*h) / 2 + 2.2*h;
    frame(Math.max(0, cx - half), Math.max(0, Math.min(foam, b.t) - 2*h), Math.min(photo.w, cx + half), Math.min(photo.h, Math.max(foam, b.b) + 1.5*h));
  }
  function zoom(factor, sx = box.width / 2, sy = box.height / 2) { const p = toPhoto(sx, sy), fit = Math.min(box.width / photo.w, box.height / photo.h);
    view.k = Math.min(60, Math.max(.5*fit, view.k*factor)); view.x = sx - p[0]*view.k; view.y = sy - p[1]*view.k; touched = true; draw(); }

  // ---- Drawing ----
  const sorted = (key, list) => key === 'left' || key === 'right' ? list.slice().sort((a, b) => a[1] - b[1]) : list.slice().sort((a, b) => a[0] - b[0]);
  function draw() {
    const d = window.devicePixelRatio || 1; ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.fillStyle = '#060d0b'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (!photo) return;
    ctx.setTransform(d*view.k, 0, 0, d*view.k, d*view.x, d*view.y); ctx.imageSmoothingEnabled = view.k < 6; ctx.drawImage(photo.img, 0, 0);
    ctx.setTransform(d, 0, 0, d, 0, 0); ctx.lineJoin = ctx.lineCap = 'round';
    const now = STEPS[step].key, g = gBox(), reach = g ? Math.max(14, .7*(g.r - g.l)*view.k) : 22;
    for (const s of MARKS) { const list = marks[s.key]; if (!list.length) continue; const live = s.key === now, color = COLOR[s.color];
      ctx.globalAlpha = live || STEPS[step].kind ? 1 : .6;
      const stroke = (width, style) => { ctx.lineWidth = width; ctx.strokeStyle = style; ctx.stroke(); };
      if (s.count === 1) { const p = toScreen(list[0]); ctx.beginPath(); ctx.moveTo(p[0] - reach, p[1]); ctx.lineTo(p[0] + reach, p[1]); stroke(4, '#000a'); stroke(1.5, color); }
      else if (!s.count && list.length > 1) { ctx.beginPath(); sorted(s.key, list).forEach((m, i) => { const p = toScreen(m); if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); }); stroke(4, '#000a'); stroke(1.5, color); }
      for (const m of list) { const p = toScreen(m), r = live ? 7 : 4; ctx.beginPath(); ctx.arc(p[0], p[1], r, 0, 7); stroke(4, '#000c'); stroke(2, color);
        ctx.beginPath(); ctx.arc(p[0], p[1], 1.2, 0, 7); ctx.fillStyle = color; ctx.fill(); }
    }
    ctx.globalAlpha = 1;
  }
  function magnify() {
    if (!drag) { loupe.style.display = 'none'; return; }
    const m = marks[drag.key][drag.index], s = toScreen(m), z = Math.max(3*view.k, 2.5), span = 132 / z;
    loupe.style.display = 'block'; loupe.classList.toggle('right', s[0] < 170 && s[1] < 170);
    lctx.setTransform(1, 0, 0, 1, 0, 0); lctx.fillStyle = '#000'; lctx.fillRect(0, 0, 264, 264); lctx.imageSmoothingEnabled = z < 3;
    const x0 = m[0] - span / 2, y0 = m[1] - span / 2, l = Math.max(0, x0), t = Math.max(0, y0), r = Math.min(photo.w, x0 + span), b = Math.min(photo.h, y0 + span);
    if (r > l && b > t) lctx.drawImage(photo.img, l, t, r - l, b - t, (l - x0)*264 / span, (t - y0)*264 / span, (r - l)*264 / span, (b - t)*264 / span);
    const color = COLOR[STEPS[step].color] || '#fff'; lctx.lineWidth = 2;
    for (const style of ['#000', color]) { lctx.strokeStyle = style; lctx.lineWidth = style === '#000' ? 5 : 2; lctx.beginPath();
      lctx.moveTo(0, 132); lctx.lineTo(116, 132); lctx.moveTo(148, 132); lctx.lineTo(264, 132); lctx.moveTo(132, 0); lctx.lineTo(132, 116); lctx.moveTo(132, 148); lctx.lineTo(132, 264); lctx.stroke(); }
  }

  // ---- Fingers and mouse: one finger places or moves a mark, two fingers zoom and move the photo ----
  const pointers = new Map(); let drag = null, pinch = null;
  const at = e => { const r = canvas.getBoundingClientRect(); return {x: e.clientX - r.left, y: e.clientY - r.top}; };
  const inside = p => [Math.min(photo.w, Math.max(0, p[0])), Math.min(photo.h, Math.max(0, p[1]))];
  function cancelDrag() { if (!drag) return; const list = marks[drag.key]; if (drag.fresh) list.splice(drag.index, 1); else list[drag.index] = drag.was; drag = null; magnify(); }
  canvas.addEventListener('pointerdown', e => {
    if (!photo) return; e.preventDefault(); try { canvas.setPointerCapture(e.pointerId); } catch { /* older browsers */ }
    if (e.isPrimary) { pointers.clear(); pinch = null; } // a finger whose lift was missed must not linger
    pointers.set(e.pointerId, at(e));
    if (pointers.size === 2) { cancelDrag(); const [a, b] = [...pointers.values()]; pinch = {d: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, k: view.k, x: view.x, y: view.y}; draw(); return; }
    const s = STEPS[step]; if (pointers.size > 2 || s.kind) return;
    const p = at(e), list = marks[s.key]; let hit = -1, best = 30;
    list.forEach((m, i) => { const q = toScreen(m), far = Math.hypot(q[0] - p.x, q[1] - p.y); if (far < best) { best = far; hit = i; } });
    if (hit >= 0) drag = {id: e.pointerId, key: s.key, index: hit, start: p, base: list[hit].slice(), was: list[hit].slice(), fresh: false};
    else { const spot = inside(toPhoto(p.x, p.y - (e.pointerType === 'mouse' ? 0 : 46))); // above the fingertip, so the mark can be seen
      if (s.count && list.length >= s.count) { let near = 0; list.forEach((m, i) => { if (Math.hypot(m[0] - spot[0], m[1] - spot[1]) < Math.hypot(list[near][0] - spot[0], list[near][1] - spot[1])) near = i; });
        drag = {id: e.pointerId, key: s.key, index: near, start: p, base: spot, was: list[near].slice(), fresh: false}; list[near] = [spot[0], spot[1], 1 / view.k]; }
      else { list.push([spot[0], spot[1], 1 / view.k]); drag = {id: e.pointerId, key: s.key, index: list.length - 1, start: p, base: spot, fresh: true}; } }
    touched = true; magnify(); draw();
  });
  canvas.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return; const p = at(e); pointers.set(e.pointerId, p);
    if (pinch && pointers.size >= 2) { const [a, b] = [...pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y) || 1, mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      const fit = Math.min(box.width / photo.w, box.height / photo.h), k = Math.min(60, Math.max(.5*fit, pinch.k*d / pinch.d)), px = (pinch.mx - pinch.x) / pinch.k, py = (pinch.my - pinch.y) / pinch.k;
      view.k = k; view.x = mx - px*k; view.y = my - py*k; touched = true; draw(); return; }
    if (drag && drag.id === e.pointerId) { const spot = inside([drag.base[0] + (p.x - drag.start.x) / view.k, drag.base[1] + (p.y - drag.start.y) / view.k]);
      marks[drag.key][drag.index] = [spot[0], spot[1], 1 / view.k]; magnify(); draw(); }
  });
  const lift = e => {
    if (!pointers.has(e.pointerId)) return; pointers.delete(e.pointerId);
    if (pinch) { if (pointers.size < 2) pinch = null; return; }
    if (drag && drag.id === e.pointerId) { if (e.type === 'pointercancel') cancelDrag(); else { const added = drag.fresh; drag = null; magnify(); changed(added); } draw(); }
  };
  canvas.addEventListener('pointerup', lift); canvas.addEventListener('pointercancel', lift);
  canvas.addEventListener('wheel', e => { if (!photo) return; e.preventDefault(); const p = at(e); zoom(Math.exp(-e.deltaY*.0015), p.x, p.y); }, {passive: false});
  canvas.addEventListener('keydown', e => { if (!photo) return; const move = {ArrowLeft: [40, 0], ArrowRight: [-40, 0], ArrowUp: [0, 40], ArrowDown: [0, -40]}[e.key];
    if (move) { view.x += move[0]; view.y += move[1]; touched = true; draw(); e.preventDefault(); } else if (e.key === '+' || e.key === '=') zoom(1.5); else if (e.key === '-') zoom(1 / 1.5); });
  $('zoom-in').onclick = () => photo && zoom(1.6); $('zoom-out').onclick = () => photo && zoom(1 / 1.6);
  $('fit').onclick = () => { if (photo) { aim('all'); draw(); } };
  window.addEventListener('resize', () => { if (!photo) return; const c = toPhoto(box.width / 2, box.height / 2); resize(); view.x = box.width / 2 - c[0]*view.k; view.y = box.height / 2 - c[1]*view.k; draw(); });

  // ---- Steps ----
  const full = s => s.count ? marks[s.key].length >= s.count : marks[s.key].length >= s.min;
  function go(to) { step = Math.max(0, Math.min(STEPS.length - 1, to)); const s = STEPS[step]; if (!s.kind && photo) aim(s.aim); panel(); draw(); if (s.kind && photo) keep(toLabel(), true); }
  function changed(added) {
    const s = STEPS[step]; if (photo) keep(toLabel());
    if (added && s.count && marks[s.key].length >= s.count) setTimeout(() => { if (STEPS[step] === s && !drag) go(step + 1); }, 320);
    panel();
  }
  const el = (tag, props = {}, ...kids) => { const node = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (k === 'class') node.className = v; else if (k === 'text') node.textContent = v; else if (k.startsWith('on')) node[k] = v; else node.setAttribute(k, v); }
    for (const kid of kids) if (kid) node.append(kid); return node; };
  function icon(s) { // a small picture of what to tap
    const c = COLOR[s.color], dot = (x, y) => `<circle cx="${x}" cy="${y}" r="3.2" fill="${c}" stroke="#000" stroke-width="1"/>`, line = d => `<path d="${d}" fill="none" stroke="${c}" stroke-width="2"/>`;
    let art;
    if (s.aim === 'g') { const where = {gTop: dot(33, 14), gBottom: dot(33, 51), gBar: dot(43, 34), gSides: dot(14, 32) + dot(51, 32)}[s.key];
      art = `<text x="32" y="50" font-family="Georgia,serif" font-size="52" text-anchor="middle" fill="#f8f4e7">G</text>${where}`; }
    else { const glass = '<path d="M13 8 L18 58 L46 58 L51 8 Z" fill="#241510" stroke="#b9c7bd" stroke-width="1.2"/><path d="M13 8 L51 8 L49.6 24 Q32 29 14.4 24 Z" fill="#e9dcbd"/><text x="32" y="45" font-family="Georgia,serif" font-size="11" text-anchor="middle" fill="#f8f4e7">GUI</text>';
      const where = {rim: line('M14.4 24 Q32 29 49.6 24') + dot(16, 24.6) + dot(26, 26.2) + dot(32, 26.5) + dot(38, 26.2) + dot(48, 24.6), fade: line('M14 20 Q32 25 50 20') + dot(20, 21.6) + dot(32, 22.5) + dot(44, 21.6),
        print: dot(23, 46.5) + dot(32, 46.5) + dot(41, 46.5), left: dot(13.6, 14) + dot(15, 30) + dot(16.6, 48), right: dot(50.4, 14) + dot(49, 30) + dot(47.4, 48),
        foamTop: line('M14 11 Q32 15 50 11') + dot(20, 12.4) + dot(32, 13) + dot(44, 12.4), mouth: line('M13 8 Q32 3 51 8') + dot(20, 6.4) + dot(32, 5.5) + dot(44, 6.4), base: line('M18 58 Q32 61 46 58') + dot(22, 58.8) + dot(32, 59.5) + dot(42, 58.8)}[s.key];
      art = glass + where; }
    const holder = document.createElement('div'); holder.innerHTML = `<svg viewBox="0 0 64 64" aria-hidden="true">${art}</svg>`; return holder.firstChild;
  }
  const points = gap => Math.max(0, Math.round(100 - 2*Math.max(0, Math.abs(gap) - 5))), signed = v => (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(1) + '%';
  function panel() {
    const dots = $('dots'), body = $('body'); dots.replaceChildren(); body.replaceChildren();
    STEPS.forEach((s, i) => dots.append(el('li', {}, el('button', {type: 'button', class: i === step ? 'now' : s.kind ? '' : marks[s.key].length ? 'done' : '', 'aria-label': s.title, 'aria-current': i === step ? 'step' : 'false', onclick: () => photo && go(i)}))));
    const s = STEPS[step]; if (!photo) { body.append(el('p', {class: 'note', text: 'Choose a photo to begin.'})); return; }
    if (!s.kind) { const n = marks[s.key].length, need = s.count || s.min, ok = full(s), skip = !n && s.optional;
      body.append(el('div', {class: 'step'}, icon(s), el('div', {}, el('h2', {text: s.title + ' '}, el('span', {class: 'count', text: n ? (s.count ? n + ' of ' + s.count : n + ' marked') : ''})), el('p', {text: s.hint}))));
      body.append(el('div', {class: 'row'}, el('button', {type: 'button', text: 'Back', onclick: () => go(step - 1), ...(step ? {} : {disabled: ''})}),
        el('button', {type: 'button', text: 'Undo', onclick: () => { marks[s.key].pop(); changed(false); draw(); }, ...(n ? {} : {disabled: ''})}),
        el('button', {type: 'button', class: 'go', text: ok || s.count && !skip ? 'Next' : skip ? 'Skip' : (need - n) + ' more', onclick: () => go(step + 1), ...(ok || skip ? {} : {disabled: ''})})));
      return; }
    if (s.kind === 'tags') { const grid = el('div', {class: 'chips'});
      for (const [group, options] of Object.entries(TAGS)) { const row = el('div', {role: 'group', 'aria-label': group});
        for (const option of options) row.append(el('button', {type: 'button', text: option, 'aria-pressed': String(tags[group] === option), onclick: () => { tags[group] = tags[group] === option ? undefined : option; keep(toLabel()); panel(); }}));
        grid.append(el('span', {text: group[0].toUpperCase() + group.slice(1)}), row); }
      body.append(el('div', {class: 'step'}, el('div', {}, el('h2', {text: s.title}), el('p', {text: 'Tap what fits. These let the scorecard show where the reader struggles.'}))), grid,
        el('div', {class: 'row'}, el('button', {type: 'button', text: 'Back', onclick: () => go(step - 1)}), el('button', {type: 'button', class: 'go', text: 'Finish', onclick: () => go(step + 1)})));
      return; }
    // Done: the truth these marks give, then what the reader said about the same photo.
    const label = toLabel(), truth = complete(label) ? Truth.truth(label) : {ok: false, reason: 'the G and the bottom of the foam are not marked yet'};
    if (truth.ok) { body.append(el('p', {class: 'result'}, el('b', {text: signed(truth.gap)}), el('span', {text: ' of a G: the foam sits ' + (Math.abs(truth.gap) < .05 ? 'on' : truth.gap > 0 ? 'above' : 'below') + ' the bar. That would score ' + points(truth.gap) + '.'})));
      body.append(el('p', {class: 'note', text: 'Your marks pin this down to about ±' + truth.sd.toFixed(1) + '%. Zoom in further while marking to tighten it.'}));
      body.append(el('p', {class: 'note', text: !guess ? 'The reader is still looking at this photo.' : guess.failed ? 'The reader gave no score for this photo (' + guess.failed + ').' : 'The reader said ' + signed(guess.gap) + ', which scores ' + points(guess.gap) + '. It is off by ' + Math.abs(guess.gap - truth.gap).toFixed(1) + '%.'})); }
    else body.append(el('p', {class: 'note warn', text: 'Not complete: ' + truth.reason + '.'}));
    body.append(el('p', {class: 'note', id: 'saved'})); sync();
    const area = el('textarea', {id: 'one', readonly: '', 'aria-label': 'This label as text', style: 'display:none;width:100%;height:90px;background:#0a1915;color:#f8f4e7;border:1px solid #2c5a4b;border-radius:8px;font:.75rem/1.3 ui-monospace,monospace'});
    body.append(area, el('div', {class: 'row'}, el('button', {type: 'button', text: 'Edit', onclick: () => go(0)}),
      el('button', {type: 'button', text: 'Copy', onclick: e => copy(JSON.stringify(label), e.currentTarget, area)}),
      el('button', {type: 'button', class: 'go', text: queue.length ? 'Next photo (' + queue.length + ' left)' : 'Another photo', onclick: next})));
  }
  async function copy(text, button, area) {
    const was = button.textContent;
    try { await navigator.clipboard.writeText(text); button.textContent = 'Copied'; }
    catch { area.style.display = 'block'; area.value = text; area.focus(); area.select(); button.textContent = 'Select and copy the text'; }
    setTimeout(() => { button.textContent = was; }, 2500);
  }
  function next() { if (queue.length) { const file = queue.shift(); load(file, file.name); } else $('files').click(); }

  // ---- The list of marked photos ----
  function list() {
    const ul = $('list'); ul.replaceChildren(); const all = Object.values(memory).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    if (!all.length) ul.append(el('li', {}, el('span', {text: 'Nothing marked yet. Choose photos to start.'})));
    for (const label of all) { const truth = complete(label) ? Truth.truth(label) : {ok: false};
      const remove = el('button', {type: 'button', text: 'Remove', onclick: () => { if (remove.dataset.sure) { forget(label.id); list(); } else { remove.dataset.sure = '1'; remove.textContent = 'Really remove?'; } }});
      ul.append(el('li', {}, el('span', {text: label.photo}), remove, el('small', {}, el('span', {class: 'gap', text: truth.ok ? signed(truth.gap) + ' ±' + truth.sd.toFixed(1) : 'not finished'}), el('span', {text: ' · ' + String(label.at).slice(0, 10)})))); }
  }
  $('open').onclick = () => { list(); sync(); $('sheet').classList.add('open'); $('close').focus(); };
  $('close').onclick = () => { $('sheet').classList.remove('open'); $('export').style.display = 'none'; $('open').focus(); };
  $('choose').onclick = () => $('files').click();
  $('copy-all').onclick = e => copy(JSON.stringify(Object.values(memory).filter(complete)), e.currentTarget, $('export'));
  $('files').onchange = e => { const files = [...e.target.files]; e.target.value = ''; if (!files.length) return; queue = files; $('sheet').classList.remove('open'); next(); };

  resize(); panel(); connect();
  load('art/example-glass.webp', 'example-glass.webp').then(() => { $('name').textContent = 'Practice photo'; });
})();
