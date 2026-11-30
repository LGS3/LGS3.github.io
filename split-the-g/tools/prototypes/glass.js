// Prototype: find the cup first. Exports findGlass(rgba,w,h) on a small working picture.
function findGlass(rgba, w, h) {
  const n = w*h, V = new Uint8Array(n);
  for (let i = 0; i < n; i++) V[i] = Math.max(rgba[4*i], rgba[4*i+1], rgba[4*i+2]);
  // integral image of V for fast box means
  const S = new Float64Array((w+1)*(h+1));
  for (let y = 0; y < h; y++) { let run = 0; for (let x = 0; x < w; x++) { run += V[y*w+x]; S[(y+1)*(w+1)+x+1] = S[y*(w+1)+x+1] + run; } }
  const mean = (x0, y0, x1, y1) => { x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(w, x1); y1 = Math.min(h, y1); if (x1 <= x0 || y1 <= y0) return 0;
    return (S[y1*(w+1)+x1] - S[y0*(w+1)+x1] - S[y1*(w+1)+x0] + S[y0*(w+1)+x0]) / ((x1-x0)*(y1-y0)); };
  // 1. Per column, the few strongest places where a pale band sits on a long dark run.
  const up = Math.max(3, Math.round(.02*h)), deep = Math.max(8, Math.round(.14*h)), half = 2;
  const cand = []; let top = 0;
  for (let x = half; x < w - half; x++) {
    const sc = new Float32Array(h);
    for (let y = up + 1; y < h - deep - 1; y++) {
      const above = mean(x-half, y-up, x+half+1, y), below = mean(x-half, y+1, x+half+1, y+1+deep), near = mean(x-half, y+1, x+half+1, y+1+up);
      sc[y] = Math.min(above - below, above - near);
    }
    const list = [];
    for (let y = up + 2; y < h - deep - 2; y++) if (sc[y] >= 20 && sc[y] >= sc[y-1] && sc[y] > sc[y+1]) list.push([y, sc[y]]);
    list.sort((p, q) => q[1] - p[1]); cand.push(list.slice(0, 3)); if (list.length) top = Math.max(top, list[0][1]);
  }
  if (top < 30) return {ok: false, reason: 'no-liquid'};
  const top0 = top;
  // 2. The rim of the drink is the straight-ish line that the most columns agree on.
  const strong = []; cand.forEach((list, i) => list.forEach(([y, sc]) => { if (sc >= .18*top) strong.push([i + half, y, sc]); }));
  if (strong.length < 10) return {ok: false, reason: 'no-rim'};
  let seedR = 11; const rndR = m => (seedR = (seedR*1103515245 + 12345) & 0x7fffffff) % m;
  const tol = 2 + .012*w; const lines = [];
  for (let it = 0; it < 600; it++) {
    const a = strong[rndR(strong.length)], c = strong[rndR(strong.length)]; if (Math.abs(a[0] - c[0]) < .08*w) continue;
    const m = (c[1] - a[1]) / (c[0] - a[0]); if (Math.abs(m) > .45) continue; const q = a[1] - m*a[0];
    // support: columns with a candidate near the line; then the longest stretch with few gaps
    const hit = new Float32Array(w);
    for (const [x, y, sc] of strong) if (Math.abs(y - m*x - q) <= tol) hit[x] = Math.max(hit[x], sc);
    let bl = -1, br = -1, bs = 0, l = -1, sum = 0, gap = 0, last = -1;
    for (let x = 0; x <= w; x++) {
      if (x < w && hit[x] > 0) { if (l < 0) { l = x; sum = 0; } sum += 1; last = x; gap = 0; }
      else if (l >= 0 && (x === w || ++gap > .07*w)) { if (sum > bs) { bs = sum; bl = l; br = last; } l = -1; }
    }
    if (bl >= 0 && br - bl >= .12*w) lines.push({m, q, l: bl, r: br, s: bs});
  }
  if (!lines.length) return {ok: false, reason: 'no-rim'};
  lines.sort((p, q2) => q2.s - p.s);
  const distinct = [];
  for (const ln of lines) { if (distinct.length >= 4) break;
    if (!distinct.some(d => Math.abs((d.m*(ln.l+ln.r)/2 + d.q) - (ln.m*(ln.l+ln.r)/2 + ln.q)) < 6 && Math.min(d.r, ln.r) - Math.max(d.l, ln.l) > 0)) distinct.push(ln); }
  let bestGlass = null;
  for (const bestLine of distinct) {
    const g = build(bestLine); if (!g) continue;
    // a drink's rim has dark liquid under its whole width and two sides running down from its ends
    const body = mean(g.xl, Math.round(g.ymid + 3), g.xr + 1, Math.round(g.ymid + 3 + .6*g.width)), head = mean(g.xl, Math.round(g.ymid - 2 - .08*g.width), g.xr + 1, Math.round(g.ymid - 1));
    g.score = bestLine.s * Math.max(.1, Math.min(1, (head - body) / 80)) * (1 + (g.L ? g.L.frac : 0) + (g.R ? g.R.frac : 0));
    if (!bestGlass || g.score > bestGlass.score) bestGlass = g;
  }
  return bestGlass || {ok: false, reason: 'no-rim'};
  function build(bestLine) {
  const bestChain = {l: bestLine.l, r: bestLine.r};
  const colY = new Float32Array(w), colS = new Float32Array(w);
  for (const [x, y, sc] of strong) if (Math.abs(y - bestLine.m*x - bestLine.q) <= tol && sc > colS[x]) { colS[x] = sc; colY[x] = y; }
  const pts = []; for (let x = bestChain.l; x <= bestChain.r; x++) if (colS[x] > 0) pts.push([x, colY[x]]);
  // rim tilt: line through the two ends' medians (the arc sags in the middle)
  const med = a => { const s = a.slice().sort((p, q) => p - q); return s[s.length >> 1]; };
  const k = Math.max(2, Math.round(.15*pts.length));
  const yl = med(pts.slice(0, k).map(p => p[1])), yr = med(pts.slice(-k).map(p => p[1]));
  const xl = bestChain.l, xr = bestChain.r, width = xr - xl + 1, tilt = bestLine.m;
  const ymid = med(pts.map(p => p[1]));
  // 3. The two sides: strongest sideways step near where the rim ends, row by row, then a robust line.
  const side = (x0, dir) => { const P = [];
    for (let y = Math.round(ymid - .5*width); y <= ymid + 1.1*width; y += Math.max(1, Math.round(width/40))) {
      if (y < 2 || y >= h - 2) continue;
      let best = 0, at = -1; const guess = x0 + (P.length ? (P[P.length-1][0] - x0) : 0);
      for (let x = Math.round(guess - .18*width); x <= guess + .18*width; x++) { if (x < 3 || x >= w - 3) continue;
        const g = Math.abs(mean(x+1, y-1, x+4, y+2) - mean(x-3, y-1, x, y+2)); if (g > best) { best = g; at = x; } }
      if (best > 10) P.push([at, y]); }
    if (P.length < 8) return null;
    let bestIn = null, bp = 0, bq = 0; let seed = 7;
    const rnd = m => (seed = (seed*1103515245 + 12345) & 0x7fffffff) % m;
    for (let it = 0; it < 200; it++) { const a = P[rnd(P.length)], b = P[rnd(P.length)]; if (a[1] === b[1]) continue;
      const p = (b[0]-a[0])/(b[1]-a[1]), q = a[0] - p*a[1]; const inl = P.filter(t => Math.abs(t[0] - p*t[1] - q) <= Math.max(1.5, .02*width));
      if (!bestIn || inl.length > bestIn.length) { bestIn = inl; bp = p; bq = q; } }
    // least squares on inliers
    let sy = 0, sx = 0, syy = 0, sxy = 0; for (const t of bestIn) { sy += t[1]; sx += t[0]; syy += t[1]*t[1]; sxy += t[0]*t[1]; }
    const m = bestIn.length, den = m*syy - sy*sy; if (Math.abs(den) > 1e-6) { bp = (m*sxy - sx*sy)/den; bq = (sx - bp*sy)/m; }
    return {p: bp, q: bq, frac: bestIn.length / P.length, n: P.length}; };
  const L = side(xl, -1), R = side(xr, 1);
  const good = s => s && s.frac >= .5 && Math.abs(s.p) <= .4;
  const walls = good(L) && good(R) && Math.abs(L.p - R.p) <= .5;
  const lean = walls ? (L.p + R.p)/2 : good(L) && xr >= w - half - 3 ? L.p : good(R) && xl <= half + 2 ? R.p : -tilt;
  // The rim is the front half of an ellipse: y = y0 + b*sqrt(1 - t^2) + m*(x - xc), t = (x - xc)/a.
  // Its ends give the centre and half-width; its sag gives how far above the glass the camera is.
  // From this one arc the whole glass follows: centre line, width, viewing angle.
  let xc = (xl + xr)/2, a = (xr - xl)/2 + 1, y0 = ymid, b = 0, m = tilt, used = pts;
  for (let round = 0; round < 3; round++) {
    // least squares for (y0, b, m)
    const A = [[0,0,0,0],[0,0,0,0],[0,0,0,0]];
    for (const [x, y] of used) { const t = Math.max(-1, Math.min(1, (x - xc)/a)), row = [1, Math.sqrt(1 - t*t), x - xc];
      for (let r = 0; r < 3; r++) { for (let c = 0; c < 3; c++) A[r][c] += row[r]*row[c]; A[r][3] += row[r]*y; } }
    for (let c = 0; c < 3; c++) { let p = c; for (let r = c+1; r < 3; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r; [A[c], A[p]] = [A[p], A[c]];
      if (Math.abs(A[c][c]) < 1e-9) break; for (let r = 0; r < 3; r++) if (r !== c) { const f = A[r][c]/A[c][c]; for (let k = c; k < 4; k++) A[r][k] -= f*A[c][k]; } }
    y0 = A[0][3]/A[0][0]; b = A[1][3]/A[1][1]; m = A[2][3]/A[2][2];
    if (!Number.isFinite(b) || b < 0) b = 0;
    const model = x => { const t = Math.max(-1, Math.min(1, (x - xc)/a)); return y0 + b*Math.sqrt(1 - t*t) + m*(x - xc); };
    // gather every column's candidate that lies on the arc, including those the straight line missed
    const next = [];
    for (let i = 0; i < cand.length; i++) { const x = i + half; if (x < xl - 2 || x > xr + 2) continue;
      let pick = null; for (const [y, sc] of cand[i]) if (sc >= .18*top0 && Math.abs(y - model(x)) <= 2.5 && (!pick || sc > pick[1])) pick = [y, sc];
      if (pick) next.push([x, pick[0]]); }
    if (next.length < 8) break; used = next;
  }
  const model = x => { const t = Math.max(-1, Math.min(1, (x - xc)/a)); return y0 + b*Math.sqrt(1 - t*t) + m*(x - xc); };
  let sq = 0; for (const [x, y] of used) sq += (y - model(x))**2;
  return {ok: true, xl, xr, ymid, width, tilt, lean, walls, L, R, cut: xl <= half + 2 || xr >= w - half - 3,
          arc: {xc, a, y0, b, m, flat: b/a, rms: Math.sqrt(sq/used.length), n: used.length, cover: used.length/(xr - xl + 1)}};
  }
}
module.exports = {findGlass};
