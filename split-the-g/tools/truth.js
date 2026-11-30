// A label is a set of points a person tapped on a photo: along the bottom of the foam, down the
// sides of the glass, along the letter bottoms, and on the G. It records what is seen, not any
// model of the glass. This file turns a label into the true answer the reader is judged against.
//
// Label (photo pixels, y grows downwards):
//   {photo, size:[w,h], noise, by, at, tags:{...},
//    g: {top:[x,y], bottom:[x,y], bar:[x,y], left:[x,y], right:[x,y]},
//    rim:[[x,y]...]       bottom of the foam, where the drink begins, end to end across the glass
//    print:[[x,y]...]     bottoms of the letters (or of a lone G)
//    left:[[x,y]...], right:[[x,y]...]   the sides of the glass
//    foamTop, mouth, base: [[x,y]...]    other level curves, where visible}
// `noise` is how far a tap may be off, in photo pixels (one standard deviation).

const Truth = (() => {
  const fitLine = (points, a, b) => { // least squares v[b] = c0 + c1*v[a]
    const n = points.length; let sa = 0, sb = 0, saa = 0, sab = 0;
    for (const p of points) { sa += p[a]; sb += p[b]; saa += p[a]*p[a]; sab += p[a]*p[b]; }
    const d = n*saa - sa*sa; if (Math.abs(d) < 1e-9) return [sb / n, 0];
    const c1 = (n*sab - sa*sb) / d; return [(sb - c1*sa) / n, c1];
  };
  function fitCurve(points, order) { // least squares s = c0 + c1*t + c2*t^2, t centred for stability
    const n = points.length, m = order + 1, mean = points.reduce((s, p) => s + p[0], 0) / n;
    const A = Array.from({length: m}, () => new Float64Array(m + 1));
    for (const [t0, s] of points) { const t = t0 - mean, pow = [1, t, t*t];
      for (let i = 0; i < m; i++) { for (let j = 0; j < m; j++) A[i][j] += pow[i]*pow[j]; A[i][m] += pow[i]*s; } }
    for (let i = 0; i < m; i++) { // Gauss-Jordan
      let pivot = i; for (let r = i + 1; r < m; r++) if (Math.abs(A[r][i]) > Math.abs(A[pivot][i])) pivot = r;
      [A[i], A[pivot]] = [A[pivot], A[i]]; if (Math.abs(A[i][i]) < 1e-12) return null;
      for (let r = 0; r < m; r++) if (r !== i) { const f = A[r][i] / A[i][i]; for (let c = i; c <= m; c++) A[r][c] -= f*A[i][c]; }
    }
    const c = A.map((row, i) => row[m] / row[i]);
    return t => { const u = t - mean; return c[0] + c[1]*u + (c[2] || 0)*u*u; };
  }

  // The direction "down the glass" in the photo. From the two sides when they were labelled, since
  // rings at the same place round the glass line up along it. Straight down the photo otherwise.
  function axis(label) {
    const usable = side => Array.isArray(side) && side.length >= 2 && Math.abs(side[side.length - 1][1] - side[0][1]) > 8;
    if (!usable(label.left) || !usable(label.right)) return {d: [0, 1], from: 'photo'};
    const lean = (fitLine(label.left, 1, 0)[1] + fitLine(label.right, 1, 0)[1]) / 2, k = Math.hypot(lean, 1);
    return {d: [lean / k, 1 / k], from: 'sides'};
  }

  function measure(label, order) {
    const g = label.g || {}, need = ['top', 'bottom', 'bar'].filter(k => !g[k]);
    if (need.length) return {ok: false, reason: 'no G ' + need.join('/')};
    if (!label.rim || label.rim.length < 2) return {ok: false, reason: 'no rim'};
    const {d, from} = axis(label), along = p => p[0]*d[0] + p[1]*d[1], across = p => p[0]*d[1] - p[1]*d[0];
    const height = along(g.bottom) - along(g.top); if (!(height > 2)) return {ok: false, reason: 'G too small'};
    // The foam is read at the bar's own place across the glass. Where the camera looks down, the print and the foam both run along
    // arcs, so a bar that sits right of the G's middle must be compared with the foam right of the middle too.
    const at = across(g.bar);
    const all = label.rim.map(p => [across(p), along(p)]).sort((a, b) => Math.abs(a[0] - at) - Math.abs(b[0] - at));
    // Only the four taps nearest the bar are fitted: the far ends of the arc bend away too sharply for a simple curve.
    const rim = all.slice(0, 4).sort((a, b) => a[0] - b[0]), span = rim[rim.length - 1][0] - rim[0][0];
    const use = order !== undefined ? order : rim.length >= 3 && span > .5*height ? 2 : 1;
    const curve = span < 1 ? () => rim.reduce((s, p) => s + p[1], 0) / rim.length : fitCurve(rim, Math.min(use, rim.length - 1));
    if (!curve) return {ok: false, reason: 'rim cannot be fitted'};
    const level = curve(at), outside = Math.max(0, rim[0][0] - at, at - rim[rim.length - 1][0]) / height;
    const back = (t, s) => [t*d[1] + s*d[0], -t*d[0] + s*d[1]]; // to photo pixels
    return {ok: true, order: Math.min(use, rim.length - 1), curve, back, along, across, gap: (along(g.bar) - level)*100 / height, height, axis: from, lean: Math.atan2(d[0], d[1])*180 / Math.PI, outside,
            top: along(g.top), bottom: along(g.bottom), bar: along(g.bar), rim: level, at,
            points: {rim: back(at, level), bar: back(at, along(g.bar)), top: back(at, along(g.top)), bottom: back(at, along(g.bottom))}};
  }

  // The glass at the level of the rim: its two sides, width and centre, when the sides were labelled.
  function cup(label) {
    const t = measure(label); if (!t.ok || t.axis !== 'sides') return null;
    const y = t.points.rim[1], l = fitLine(label.left, 1, 0), r = fitLine(label.right, 1, 0);
    const xl = l[0] + l[1]*y, xr = r[0] + r[1]*y;
    return {y, xl, xr, width: xr - xl, centre: (xl + xr) / 2, lean: t.lean};
  }

  // Deterministic random numbers, so a label always gives the same spread.
  function seeded(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  const gauss = random => Math.sqrt(-2*Math.log(1 - random()))*Math.cos(2*Math.PI*random());

  // The true gap with its spread: every tap is moved by its likely error many times over, and the
  // straight and curved rim fits are both tried, so the spread covers both kinds of doubt.
  function truth(label, draws = 300) {
    const base = measure(label); if (!base.ok) return base;
    const noise = label.noise || 2, random = seeded(label.photo ? [...label.photo].reduce((s, c) => s*31 + c.charCodeAt(0) | 0, 7) : 7);
    const shake = p => [p[0] + noise*gauss(random), p[1] + noise*gauss(random)], gaps = [];
    for (let i = 0; i < draws; i++) {
      const copy = {...label, g: Object.fromEntries(Object.entries(label.g).map(([k, p]) => [k, shake(p)]))};
      for (const k of ['rim', 'left', 'right']) if (label[k]) copy[k] = label[k].map(shake);
      const m = measure(copy); if (m.ok) gaps.push(m.gap);
    }
    const mean = gaps.reduce((s, v) => s + v, 0) / gaps.length, sd = Math.sqrt(gaps.reduce((s, v) => s + (v - mean)**2, 0) / Math.max(1, gaps.length - 1));
    const other = measure(label, base.order === 2 ? 1 : 2), model = other.ok ? Math.abs(other.gap - base.gap) / 2 : 0;
    return {...base, sd: Math.hypot(sd, model), draft: /draft/.test(label.by || '')};
  }

  return {truth, measure, cup, axis, fitLine, fitCurve};
})();
if (typeof module !== 'undefined') module.exports = Truth;
