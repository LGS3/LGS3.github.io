// Finds the printed word on the glass with a trained reader of print (PP-OCRv3: one small network that
// finds rows of print, one that reads them), run in the browser by ONNX Runtime. Nothing leaves the phone.
//
// Why: the hand-written finder decided "is this shape a G?" with fixed cut-offs, and a change nobody could
// see (the same photo re-saved) tipped it either way. A network trained on millions of pictures of print
// does not tip like that, and it reads the whole word, which is far stronger evidence than one letter's shape.
//
// The reader is shown the picture as taken and again as a "strokes" view: thin pale strokes kept, everything
// broad removed. White print reads the same in that view whether foam or dark drink is behind it, which is
// exactly the split-the-G case, where half of each letter sits on foam.
const Wordmark = (() => {
  const inNode = typeof window === 'undefined';
  let ort = null, det = null, rec = null, keys = null, starting = null, failed = null;
  const api = {base: '', onstatus: null, last: null};
  const say = text => { try { api.onstatus && api.onstatus(text); } catch {} };

  function script(src) { return new Promise((yes, no) => { const s = document.createElement('script'); s.src = src; s.onload = yes; s.onerror = () => no(new Error('could not load ' + src)); document.head.appendChild(s); }); }
  async function start() {
    if (inNode) {
      const fs = require('node:fs'), path = require('node:path');
      ort = require('onnxruntime-web'); ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
      const at = name => fs.readFileSync(path.join(__dirname, 'ocr', name));
      det = await ort.InferenceSession.create(at('det.onnx')); rec = await ort.InferenceSession.create(at('rec.onnx'));
      keys = [''].concat(at('keys.txt').toString('utf8').split('\n'), [' ']);
    } else {
      say('Loading the print reader (first time only, about 28 MB)…');
      if (!window.ort) await script(api.base + 'ort/ort.min.js');
      ort = window.ort; ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = new URL(api.base + 'ort/', location.href).href; ort.env.logLevel = 'error';
      // The two networks are stored as base64 text, a kind of file the page's host will serve.
      const text = async name => { const r = await fetch(api.base + 'ocr/' + name); if (!r.ok) throw new Error(name + ' ' + r.status); return r.text(); };
      const bytes = async name => { const b = atob((await text(name)).trim()), out = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i); return out; };
      const [d, r, k] = await Promise.all([bytes('det.b64.txt'), bytes('rec.b64.txt'), text('keys.txt')]);
      det = await ort.InferenceSession.create(d); rec = await ort.InferenceSession.create(r);
      keys = [''].concat(k.split('\n'), [' ']);
    }
  }
  // Resolves true when the reader can be used. A failure is remembered, so the page falls back once and says why.
  function ready() { if (!starting) starting = start().then(() => true, error => { failed = String(error && error.message || error); return false; }); return starting; }

  // ---- views -----------------------------------------------------------------------------------
  const grayOf = (rgba, n) => { const g = new Float32Array(n); for (let i = 0; i < n; i++) g[i] = .299*rgba[4*i] + .587*rgba[4*i + 1] + .114*rgba[4*i + 2]; return g; };
  // Sliding minimum or maximum along rows then columns (a square window k wide).
  function slide(src, w, h, k, max) {
    const r = k >> 1, tmp = new Float32Array(w*h), out = new Float32Array(w*h), q = new Int32Array(Math.max(w, h));
    const better = max ? (a, b) => a >= b : (a, b) => a <= b;
    const pass = (from, to, n, lines, get, set) => { for (let l = 0; l < lines; l++) { let head = 0, tail = 0;
      for (let i = 0; i < n + r; i++) { if (i < n) { const v = get(from, l, i); while (tail > head && better(v, get(from, l, q[tail - 1]))) tail--; q[tail++] = i; }
        const c = i - r; if (c < 0) continue; while (q[head] < c - r) head++; set(to, l, c, get(from, l, q[head])); } } };
    pass(src, tmp, w, h, (a, l, i) => a[l*w + i], (a, l, i, v) => { a[l*w + i] = v; });
    pass(tmp, out, h, w, (a, l, i) => a[i*w + l], (a, l, i, v) => { a[i*w + l] = v; });
    return out;
  }
  // Thin pale strokes only: the picture minus everything a k-wide window can cover. Print on foam and print on
  // drink both come out as strokes on nothing.
  function strokes(gray, w, h, k) { const open = slide(slide(gray, w, h, k, false), w, h, k, true), t = new Float32Array(w*h); for (let i = 0; i < t.length; i++) t[i] = Math.max(0, gray[i] - open[i]); return t; }
  function strokeView(rgba, w, h, k) {
    const t = strokes(grayOf(rgba, w*h), w, h, k); let top = 1; for (let i = 0; i < t.length; i++) if (t[i] > top) top = t[i];
    const out = new Uint8ClampedArray(w*h*4); for (let i = 0; i < t.length; i++) { const v = 255 - 255*t[i] / top; out[4*i] = out[4*i + 1] = out[4*i + 2] = v; out[4*i + 3] = 255; }
    return out; // dark print on white paper, the kind of page the reader knows best
  }

  // ---- the two networks ------------------------------------------------------------------------
  // Rows of print in a picture: [{l, t, r, b, score}] in the picture's own pixels.
  async function rows(rgba, w, h) {
    const W = Math.ceil(w / 32)*32, H = Math.ceil(h / 32)*32, x = new Float32Array(3*W*H), mean = [.485, .456, .406], sd = [.229, .224, .225];
    for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) { const p = 4*(y*w + i), q = y*W + i;
      x[q] = (rgba[p + 2] / 255 - mean[0]) / sd[0]; x[W*H + q] = (rgba[p + 1] / 255 - mean[1]) / sd[1]; x[2*W*H + q] = (rgba[p] / 255 - mean[2]) / sd[2]; }
    const out = await det.run({[det.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, H, W])}), p = out[det.outputNames[0]].data;
    // Each row of print comes back as a blob of high values, shrunk inside the row. Group the blobs, then grow each back out.
    const label = new Int32Array(W*H), found = [], stack = new Int32Array(W*H);
    for (let s = 0; s < W*H; s++) { if (p[s] <= .3 || label[s]) continue;
      let n = 0, sum = 0, l = W, r = 0, t = H, b = 0, top = 0; stack[top++] = s; label[s] = found.length + 1;
      while (top) { const i = stack[--top], ix = i % W, iy = (i / W) | 0; n++; sum += p[i]; if (ix < l) l = ix; if (ix > r) r = ix; if (iy < t) t = iy; if (iy > b) b = iy;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = ix + dx, ny = iy + dy; if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue; const j = ny*W + nx; if (p[j] > .3 && !label[j]) { label[j] = found.length + 1; stack[top++] = j; } } }
      const bw = r - l + 1, bh = b - t + 1; if (bw < 3 || bh < 3 || sum / n < .5) { found.push(null); continue; }
      const grow = n*1.6 / (2*(bw + bh));
      found.push({l: Math.max(0, l - grow), t: Math.max(0, t - grow), r: Math.min(w, r + 1 + grow), b: Math.min(h, b + 1 + grow), score: sum / n, core: {l, t, r: r + 1, b: b + 1}}); }
    return found.filter(Boolean);
  }
  // Read one row. Returns the text, how sure, and where along the row each letter was seen (0 to 1).
  async function read(rgba, w, h, box) {
    const l = Math.max(0, Math.floor(box.l)), t = Math.max(0, Math.floor(box.t)), r = Math.min(w, Math.ceil(box.r)), b = Math.min(h, Math.ceil(box.b)), cw = r - l, ch = b - t;
    if (cw < 4 || ch < 4) return {text: '', sure: 0, at: []};
    const W = Math.max(16, Math.min(960, Math.round(48*cw / ch))), x = new Float32Array(3*48*W);
    for (let j = 0; j < 48; j++) { const fy = Math.min(ch - 1.001, Math.max(0, (j + .5)*ch / 48 - .5)), y0 = Math.floor(fy), wy = fy - y0;
      for (let i = 0; i < W; i++) { const fx = Math.min(cw - 1.001, Math.max(0, (i + .5)*cw / W - .5)), x0 = Math.floor(fx), wx = fx - x0;
        const a = 4*((t + y0)*w + l + x0), c = a + 4*w;
        for (let ch3 = 0; ch3 < 3; ch3++) { const k = 2 - ch3, v = (rgba[a + k]*(1 - wx) + rgba[a + 4 + k]*wx)*(1 - wy) + (rgba[c + k]*(1 - wx) + rgba[c + 4 + k]*wx)*wy; x[ch3*48*W + j*W + i] = (v / 255 - .5) / .5; } } }
    const out = (await rec.run({[rec.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, 48, W])}))[rec.outputNames[0]], T = out.dims[1], K = out.dims[2], y = out.data;
    let text = '', sure = 0, last = 0; const at = [];
    for (let s = 0; s < T; s++) { let best = 0, value = y[s*K]; for (let k = 1; k < K; k++) if (y[s*K + k] > value) { value = y[s*K + k]; best = k; }
      if (best && best !== last) { text += keys[best]; sure += value; at.push((s + .5) / T); } last = best; }
    return {text, sure: at.length ? sure / at.length : 0, at};
  }

  // How well a read row matches the wordmark, and where its first letter is. The letters read are lined up
  // against GUINNESS (best alignment, any letters may be missing or wrong), then a straight line through the
  // matched letters' places gives the place of the G, even when the G itself was not read.
  const WORD = 'GUINNESS';
  function match(text, at) {
    const pairs = []; for (let i = 0; i < text.length; i++) { const c = text[i].toUpperCase(); if (c >= 'A' && c <= 'Z' || c >= '0' && c <= '9') pairs.push([c, at[i]]); }
    const n = pairs.length, m = WORD.length; if (n < 3 || n > 14) return null;
    const cost = Array.from({length: n + 1}, () => new Float32Array(m + 1)), step = Array.from({length: n + 1}, () => new Uint8Array(m + 1));
    for (let i = 1; i <= n; i++) { cost[i][0] = i; step[i][0] = 1; } for (let j = 1; j <= m; j++) { cost[0][j] = j; step[0][j] = 2; }
    for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) { const same = pairs[i - 1][0] === WORD[j - 1], a = cost[i - 1][j - 1] + (same ? 0 : 1), b = cost[i - 1][j] + 1, c = cost[i][j - 1] + 1;
      if (a <= b && a <= c) { cost[i][j] = a; step[i][j] = same ? 0 : 3; } else if (b <= c) { cost[i][j] = b; step[i][j] = 1; } else { cost[i][j] = c; step[i][j] = 2; } }
    const hits = []; for (let i = n, j = m; i > 0 || j > 0;) { const s = step[i][j]; if (s === 0) { hits.push([j - 1, pairs[i - 1][1]]); i--; j--; } else if (s === 3) { i--; j--; } else if (s === 1) i--; else j--; }
    if (hits.length < 3 || cost[n][m] > 4) return null;
    let sx = 0, sy = 0, sxx = 0, sxy = 0; for (const [k, p] of hits) { sx += k; sy += p; sxx += k*k; sxy += k*p; }
    const den = hits.length*sxx - sx*sx; if (Math.abs(den) < 1e-9) return null;
    const pitch = (hits.length*sxy - sx*sy) / den, first = (sy - pitch*sx) / hits.length;
    if (!(pitch > 0)) return null;
    return {letters: hits.length, wrong: cost[n][m], first, pitch};
  }

  // Look for the wordmark in a picture. Returns {ok, l, t, r, b (the row of print), g (centre of the first letter, x),
  // pitch (letter spacing, px), text, sure, view} in the picture's pixels, or {ok:false, why}.
  async function find(rgba, w, h, options = {}) {
    if (!(await ready())) return {ok: false, why: 'reader did not load: ' + failed};
    const kernels = options.kernels || [Math.max(9, Math.round(.045*w) | 1), Math.max(15, Math.round(.075*w) | 1)];
    const views = [['as taken', () => rgba]].concat(kernels.map(k => ['strokes ' + k, () => strokeView(rgba, w, h, k)]));
    let best = null; const seen = [];
    for (const [name, make] of views) {
      say(name === 'as taken' ? 'Reading the print on the glass…' : 'Reading the print again, strokes only…');
      const view = make(), found = await rows(view, w, h);
      for (const box of found) { if (box.r - box.l < 1.2*(box.b - box.t)) continue;
        const got = await read(view, w, h, box), fit = match(got.text, got.at); seen.push(name + ': ' + got.text);
        if (!fit) continue;
        const value = fit.letters - .5*fit.wrong + got.sure;
        if (!best || value > best.value) best = {ok: true, value, l: box.l, t: box.t, r: box.r, b: box.b, core: box.core, g: box.l + fit.first*(box.r - box.l), pitch: fit.pitch*(box.r - box.l), text: got.text, sure: got.sure, letters: fit.letters, wrong: fit.wrong, view: name}; }
      if (best && best.letters >= 6 && best.sure >= .8) break; // read plainly; no need for another view
    }
    api.last = {seen, best};
    return best || {ok: false, why: 'no wordmark read', seen};
  }

  return Object.assign(api, {ready, find, strokes, grayOf, slide, rows, read, match, get failed() { return failed; }});
})();
if (typeof module !== 'undefined') module.exports = Wordmark;
