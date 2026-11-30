// Vision: find the printed G and the foam line. Pure functions, any resolution, no DOM required.
//
// The G can be a lone mark or the first letter of a printed word (for example a wordmark that
// wraps the glass). The foam line is defined as the TOP OF THE DARK LIQUID BODY, not the strongest
// edge in view: letter bottoms, the glass foot and lacing all make strong edges that are not foam.
//
// An image is {data: Uint8Array, w, h}. Use gray() for finding and tracking the G and value()
// (max of R, G, B) for the foam scan: under coloured pub light, value separates pale foam from
// dark liquid far better than luma does.
const Vision = (() => {
  const W = 320, H = 240;

  function gray(rgba, n = rgba.length >> 2) {
    const frame = new Uint8Array(n);
    for (let i = 0; i < n; i++) frame[i] = (rgba[4*i]*3 + rgba[4*i+1]*6 + rgba[4*i+2]) / 10;
    return frame;
  }
  function value(rgba, n = rgba.length >> 2) {
    const frame = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      const r = rgba[4*i], g = rgba[4*i+1], b = rgba[4*i+2];
      frame[i] = r > g ? (r > b ? r : b) : (g > b ? g : b);
    }
    return frame;
  }
  // Mean absolute change in the seat area of two 320x240 frames.
  function difference(a, b) {
    let total = 0, count = 0;
    for (let y = 55; y < 190; y += 4) for (let x = 94; x < 226; x += 4) {
      total += Math.abs(a[y*W+x] - b[y*W+x]); count++;
    }
    return total / count;
  }

  // ---- G templates -------------------------------------------------------------------------
  // Baked 16x16 masks (see tools/make-templates.py) so every device matches the same shapes.
  // Serif and sans, bold and regular. Device fonts are added when a canvas is available.
  const BAKED = ['01c00ffc1e0e3c06780678007800f800f83f783f780f780f3c0f1e0f0ffc01c0','01c00ffe180e3006700260006000e000e000603f60077007300718070ffc01c0','01c00ffc3c0c3804700470007000f000f000707e701c701c381c3c1c0ffc01c0','01c00e3c3804300460006000e000e000e000e03f600c600c300c380c0e3c01c0','01c00ff83ffc3c1e780e7000f000f000f07f707f700778073c0f3ffe0ffc01c0','01c00ff81c1c3006600060006000e000e07f607f6003700330071c1e0ffc01c0','01800e7c180c3004700470007000e000e00070ff701c701c381c1c1c0f780180','01c00c1c180c3004700460006000e000e000601e600c700c300c180c0e180000','01e00ffc3c1e3c1e781e7800f800f800f87ff81f781f781f7c1f3e1f0ffe01c0',
    // Thin-serif G as printed in a wordmark, traced from a real glass photo.
    '1fc07c78e01ee006e002e000e000e000e000e01f600778073c070607030701ff'];
  let masks;
  function templates() {
    if (masks) return masks;
    masks = BAKED.map(hex => {
      const bits = new Uint8Array(256);
      for (let i = 0; i < 64; i++) {
        const nibble = parseInt(hex[i], 16);
        for (let k = 0; k < 4; k++) bits[4*i + k] = (nibble >> (3 - k)) & 1;
      }
      return bits;
    });
    if (typeof document !== 'undefined') {
      try {
        for (const font of ['bold 72px Georgia', '72px Georgia', 'bold 72px Arial', '72px Arial']) {
          const canvas = document.createElement('canvas'); canvas.width = 90; canvas.height = 90;
          const c = canvas.getContext('2d'); c.fillStyle = 'white'; c.font = font; c.fillText('G', 6, 75);
          const data = c.getImageData(0, 0, 90, 90).data;
          let l = 90, t = 90, r = 0, b = 0;
          for (let y = 0; y < 90; y++) for (let x = 0; x < 90; x++) if (data[4*(y*90+x)+3] > 100) {
            l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y);
          }
          if (r <= l || b <= t) continue;
          masks.push(Uint8Array.from({length: 256}, (_, i) => {
            const x = l + Math.round((i % 16) * (r - l) / 15), y = t + Math.round(Math.floor(i / 16) * (b - t) / 15);
            return data[4*(y*90+x)+3] > 100 ? 1 : 0;
          }));
        }
      } catch (error) { /* Baked templates are enough. */ }
    }
    const pack = bits => ({bits, wide: grow(bits), count: bits.reduce((sum, v) => sum + v, 0)});
    masks = masks.map(pack);
    // Foam often hides the top of the G. Keep versions with the top 20, 35 and 50% removed.
    masks.cut = [.2, .35, .5].map(cut => ({cut, patterns: masks.map(({bits}) => pack(Uint8Array.from({length: 256}, (_, i) =>
      bits[16*Math.min(15, Math.round(16*cut + (i >> 4)*(15 - 16*cut)/15)) + (i & 15)])))}));
    return masks;
  }

  // ---- Finding the G ------------------------------------------------------------------------
  // Bright pixels at a threshold, minus horizontal runs too long to be print. Foam, tabletops and
  // bright walls make long runs; cutting them frees letters whose tops touch the foam.
  function inkMask(f, w, h, threshold, box, longest) {
    const ink = new Uint8Array(w * h);
    for (let y = box.top; y <= box.bottom; y++) {
      let run = 0;
      for (let x = box.left; x <= box.right + 1; x++) {
        const k = y*w + x;
        if (x <= box.right && f[k] >= threshold) { ink[k] = 1; run++; continue; }
        if (run > longest) for (let j = 1; j <= run; j++) ink[k - j] = 0;
        run = 0;
      }
    }
    // The foam's lower edge can leave a hairline that ties a letter to the glass edge. Drop
    // hairlines: runs one row thick that have almost nothing above or below them.
    const thin = [];
    for (let y = box.top + 1; y < box.bottom; y++) {
      let start = -1;
      for (let x = box.left; x <= box.right + 1; x++) {
        const on = x <= box.right && ink[y*w + x];
        if (on && start < 0) start = x;
        else if (!on && start >= 0) {
          if (x - start >= 6) {
            let backed = 0;
            for (let k = start; k < x; k++) if (ink[(y-1)*w + k] || ink[(y+1)*w + k]) backed++;
            if (backed < .35*(x - start)) thin.push(y*w + start, x - start);
          }
          start = -1;
        }
      }
    }
    for (let i = 0; i < thin.length; i += 2) for (let k = 0; k < thin[i+1]; k++) ink[thin[i] + k] = 0;
    return ink;
  }
  function components(ink, w, h, box) {
    const {left, right, top, bottom} = box;
    const seen = new Uint8Array(w * h), queue = new Int32Array((right - left + 1) * (bottom - top + 1));
    const found = [];
    for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) {
      const start = y*w + x;
      if (seen[start] || !ink[start]) continue;
      let l = x, r = x, t = y, b = y, tail = 1; queue[0] = start; seen[start] = 1;
      for (let head = 0; head < tail; head++) {
        const k = queue[head], px = k % w, py = (k - px) / w;
        if (px < l) l = px; if (px > r) r = px; if (py < t) t = py; if (py > b) b = py;
        if (px > left && !seen[k-1] && ink[k-1]) { seen[k-1] = 1; queue[tail++] = k-1; }
        if (px < right && !seen[k+1] && ink[k+1]) { seen[k+1] = 1; queue[tail++] = k+1; }
        if (py > top && !seen[k-w] && ink[k-w]) { seen[k-w] = 1; queue[tail++] = k-w; }
        if (py < bottom && !seen[k+w] && ink[k+w]) { seen[k+w] = 1; queue[tail++] = k+w; }
      }
      found.push({l, r, t, b, w: r - l + 1, h: b - t + 1, n: tail});
    }
    return found;
  }
  // Letters printed close together can fuse into one blob when small or blurred.
  // Cut the first letter free at the emptiest column where a letter gap should be.
  // pick chooses among the gaps found, left to right. A G whose top is under foam is a cup shape
  // with a hollow of its own, so the first gap is not always the end of the letter.
  function splitFirst(ink, w, c, pick = 0) {
    const from = Math.round(c.l + .5*c.h), to = Math.min(c.r - 2, Math.round(c.l + 2.4*c.h));
    const gaps = []; let open = null;
    for (let x = from; x <= to + 1; x++) {
      let filled = Infinity;
      if (x <= to) { filled = 0; for (let y = c.t; y <= c.b; y++) if (ink[y*w + x]) filled++; }
      if (filled <= .3*c.h) { if (!open || filled < open.least) open = {x, least: filled}; }
      else if (open) { gaps.push(open.x); open = null; }
    }
    const cut = gaps[pick];
    if (cut === undefined) return null;
    let t = c.b, b = c.t, n = 0;
    for (let y = c.t; y <= c.b; y++) for (let x = c.l; x < cut; x++) if (ink[y*w + x]) {
      if (y < t) t = y; if (y > b) b = y; n++;
    }
    if (b <= t) return null;
    return {l: c.l, r: cut - 1, t, b, w: cut - c.l, h: b - t + 1, n, rest: {l: cut + 1, r: c.r, t: c.t, b: c.b}};
  }
  // Follow a row of print outward from a candidate. dir +1 is rightward. Neighbouring letters may
  // have fused into one long blob, so only height and alignment are required, not letter shape.
  function chain(c, blobs, dir) {
    const out = []; let cur = c;
    while (out.length < 14) {
      let next = null, nearest = Infinity;
      for (const n of blobs) {
        if (n === cur || n === c || (dir > 0 ? n.l <= cur.l : n.r >= cur.r)) continue;
        const gap = dir > 0 ? n.l - cur.r : cur.l - n.r;
        if (gap < -.15*c.h || gap > .8*c.h) continue;
        if (n.h < .6*c.h || n.h > 1.4*c.h) continue;
        if (Math.abs((n.t + n.b) - (cur.t + cur.b)) / 2 > .35*c.h) continue;
        if (gap < nearest) { nearest = gap; next = n; }
      }
      if (!next) break;
      out.push(next); cur = next;
    }
    return out;
  }
  // Length of a row of print in letters, judged by its width.
  const lettersIn = (blobs, h) => blobs.reduce((sum, n) => sum + Math.max(1, Math.round((n.r - n.l + 1) / (.85*h))), 0);
  // How G-like a 16x16 mask is, 0..1. Each shape is compared with the other grown by one cell, so
  // thin, blurred or slightly slanted strokes still count, which plain overlap punishes harshly.
  function grow(mask) {
    const out = new Uint8Array(256);
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      if (!mask[16*y + x]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < 16 && xx >= 0 && xx < 16) out[16*yy + xx] = 1;
      }
    }
    return out;
  }
  function resemblance(mask, patterns) {
    const wide = grow(mask); let count = 0, strict = 0, loose = 0;
    for (let i = 0; i < 256; i++) count += mask[i];
    for (const pattern of patterns) {
      let overlap = 0, a = 0, b = 0;
      for (let i = 0; i < 256; i++) { overlap += mask[i] & pattern.bits[i]; a += mask[i] & pattern.wide[i]; b += pattern.bits[i] & wide[i]; }
      strict = Math.max(strict, overlap / Math.max(1, count + pattern.count - overlap));
      // Both must hold: the shape lies on a G, and a G lies on the shape.
      loose = Math.max(loose, Math.min(a / Math.max(count, 1), b / pattern.count));
    }
    return {strict, loose};
  }
  const defaultArea = (w, h) => ({left: Math.round(.29*w), right: Math.round(.71*w), top: Math.round(.22*h), bottom: Math.round(.78*h)});

  // Returns {ok:true, l,r,t,b,h,target, form:'standalone'|'wordmark', letters, word, similarity}
  // or {ok:false, reason:'no-letter'|'too-small'|'not-g'}.
  function findMark(img, options = {}) {
    const {data: f, w, h} = img;
    const bounded = !!options.area, unit = options.unit ?? w / W;
    const box = options.area || defaultArea(w, h);
    const thresholds = options.thresholds || (bounded ? [230, 205, 180, 160, 140, 120, 105, 80, 55] : [135, 185, 160, 110, 95]);
    const minH = options.minH ?? 12*unit, maxH = Math.max(minH + 1, options.maxH ?? 99*unit);
    const gate = options.gate ?? (bounded ? .69 : .59);
    const cx0 = (box.left + box.right) / 2, cy0 = (box.top + box.bottom) / 2;
    const patterns = templates();
    let best = null, sawLetters = false, sawSmall = false, closest = 0;
    // Search letter sizes in bands: the longest bright run that can still be print depends on size.
    const bands = []; for (let low = minH; low < maxH; low *= 2.2) bands.push([low, Math.min(maxH, low*2.6)]);
    for (const [minH, maxH] of bands) for (const threshold of thresholds) {
      const ink = inkMask(f, w, h, threshold, box, 1.3*maxH);
      const all = components(ink, w, h, box);
      const letters = all.filter(c => c.h >= .6*minH && c.h <= 1.4*maxH && c.w / c.h >= .08 && c.n >= .1*c.w*c.h);
      // Under foam a G can break in two: its left curve and its right spur, joined only by a thin
      // lower arc. Offer each touching pair of pieces as one shape as well.
      const pieces = all.filter(c => c.h >= .5*minH && c.h <= maxH), joined = [];
      for (const a of pieces) for (const b of pieces) {
        if (b.l <= a.l || b.r <= a.r) continue;
        const tall = Math.max(a.b, b.b) - Math.min(a.t, b.t) + 1, gap = b.l - a.r - 1;
        if (gap < -2 || gap > Math.max(1, Math.round(.04*tall))) continue;
        if (Math.min(a.b, b.b) - Math.max(a.t, b.t) < .5*Math.min(a.h, b.h)) continue;
        const wide = b.r - a.l + 1;
        if (tall > maxH || wide / tall > 1.45 || joined.length > 400) continue;
        joined.push({l: a.l, r: b.r, t: Math.min(a.t, b.t), b: Math.max(a.b, b.b), w: wide, h: tall, n: a.n + b.n});
      }
      // Each shape is tried whole, and a wide one also as a word with its first letter cut free at
      // each of its first few gaps.
      const tries = [];
      for (const raw of all.concat(joined)) {
        const aspect = raw.w / raw.h;
        if (aspect <= 2.1) tries.push([raw, -1]);
        if (aspect > 1.45 && aspect < 14 && raw.h >= minH && raw.h <= maxH) for (let pick = 0; pick < 3; pick++) tries.push([raw, pick]);
      }
      for (const [raw, pick] of tries) {
        if (raw.h < minH) { if (pick < 0 && raw.h >= .5*minH && raw.w / raw.h > .45 && raw.w / raw.h < 1.45) sawSmall = true; continue; }
        if (raw.h > maxH) continue;
        if (bounded && (raw.l === box.left || raw.t === box.top || raw.b === box.bottom)) continue;
        let c = raw, fused = false;
        if (pick >= 0) { c = splitFirst(ink, w, raw, pick); fused = true; if (!c || c.h < minH) continue; }
        else if (bounded && raw.r === box.right) continue;
        // A shape wider than a letter is only allowed for now; it must turn out to be a G whose
        // top is under foam, once its full height is known.
        if (c.w / c.h < .45 || c.w / c.h > 2.1 || c.n < 30*unit*unit) continue;
        sawLetters = true;
        const rest = fused ? [{...c.rest, w: c.rest.r - c.rest.l + 1, h: c.rest.b - c.rest.t + 1}] : [];
        const others = letters.filter(n => n !== raw);
        const after = rest.concat(chain(fused ? {...rest[0], h: c.h, t: c.t, b: c.b} : raw, others, 1)), before = chain(fused ? c : raw, others, -1);
        // A word: this shape leads a row of print at least a few letters long.
        // To lead a word, the space before this shape must be free of print. A second letter can
        // look like a first one when the true first letter has broken into pieces under foam.
        let stray = 0, spots = 0;
        for (let y = c.t; y <= c.b; y++) for (let x = Math.max(box.left, Math.round(c.l - .8*c.w)); x <= c.l - Math.max(2, Math.round(.1*c.w)); x++) { spots++; stray += ink[y*w + x]; }
        const clear = !spots || stray <= .06*spots;
        const row = lettersIn(after, c.h), leads = before.length === 0 && clear && row >= 2;
        const form = leads ? 'wordmark' : 'standalone';
        const inside = before.length > 0 && lettersIn(before, c.h) + row >= 2;
        const mask = new Uint8Array(256);
        for (let i = 0; i < 256; i++) mask[i] = ink[(c.t + Math.round((i >> 4) * (c.h - 1) / 15))*w + c.l + Math.round((i & 15) * (c.w - 1) / 15)];
        let shape = resemblance(mask, patterns), hidden = 0;
        // In a row of print with foam resting on it, the G may be showing only its lower part.
        // Is foam resting on this letter? (The row just above it is bright.)
        let capped = false;
        if (c.t - 2 > 0) { let bright = 0; for (let x = c.l; x <= c.r; x++) if (f[(c.t - 2)*w + x] >= threshold) bright++; capped = bright >= .5*c.w; }
        if (!options.whole && leads && row >= 4 && c.t - 2 > box.top) {
          if (capped) for (const variant of patterns.cut) {
            const partial = resemblance(mask, variant.patterns);
            if (partial.loose > shape.loose + .03) { shape = partial; hidden = variant.cut; }
          }
        }
        let full = hidden ? Math.round(c.h / (1 - hidden)) : c.h, seen = false;
        // White print usually still shows against the foam above the line. Where it does, follow
        // the letter up through the foam and measure its real top instead of estimating it.
        if (!options.whole && leads && row >= 4 && capped) {
          // The search box is drawn tight around the print; the foam above it is still in the picture.
          const reach = Math.max(1, c.t - Math.round(Math.min(1.3*c.h, c.w / .58 - c.h)));
          // Print shows as many small light-dark steps along a row; smooth foam, even shaded foam,
          // does not. Look along the first few letters.
          const wide = Math.max(2, Math.round(.15*c.w)); // about one stroke, whatever the picture's size
          const right = Math.min(w - 1 - wide, c.l + 3*c.w), energy = [], far = Math.max(1, c.t - Math.round(1.6*c.h));
          // Strokes are narrow ridges. Shading across a round glass is a slope, which this ignores.
          for (let y = c.t - 1; y >= far; y--) {
            let ridges = 0;
            for (let x = Math.max(wide, c.l); x <= right; x++) ridges += Math.abs(2*f[y*w + x] - f[y*w + x - wide] - f[y*w + x + wide]);
            energy.push(ridges / (right - c.l + 1));
          }
          // Grainy foam has ridges of its own. Print must stand well clear of the calmest rows above,
          // looking far enough up to find some plain foam.
          // "Calm" is the plainest stretch of foam in view (three rows together, so one lucky row
          // does not set it). Print fades out gradually toward the letter's top, so follow it down
          // to just above that calm level.
          let calm = Infinity;
          for (let i = 0; i + 2 < energy.length; i++) calm = Math.min(calm, (energy[i] + energy[i+1] + energy[i+2]) / 3);
          const need = Math.max(3.5, 1.6*(Number.isFinite(calm) ? calm : 0));
          energy.length = Math.max(0, c.t - reach);
          let peak = c.t, miss = 0;
          for (let i = 0; i < energy.length; i++) {
            if (energy[i] >= need) { peak = c.t - 1 - i; miss = 0; } else if (++miss > Math.max(1, .06*c.h)) break;
          }
          if (c.t - peak >= 2) { full = c.b - peak + 1; hidden = 1 - c.h / full; seen = true; }
        }
        const top = c.b - full + 1;
        if (c.w / full > 1.45) continue;
        // A lone mark must match a G closely. The first letter of a clear row of letters has strong
        // context, so thin, blurred or slanted strokes are judged with a tolerant match instead.
        // A long, clear row of print is itself strong evidence of a wordmark. Its first letter is
        // then the mark even when that one letter, small, dim or half under foam, matches a G only
        // roughly: the word is the anchor, not the G on its own.
        const worded = leads && row >= 6 && shape.loose >= .72;
        const relaxed = leads && row >= 4 && shape.loose >= .9 || worded;
        const similarity = relaxed ? Math.max(hidden ? 0 : shape.strict, .62 + Math.max(-.02, shape.loose - .9) + .01*Math.min(row, 7) - (seen ? .05 : .2)*hidden) : shape.strict;
        if (similarity > closest) closest = similarity;
        if (options.debug) options.debug.push({l: c.l, r: c.r, t: c.t, b: c.b, threshold, strict: +shape.strict.toFixed(3), loose: +shape.loose.toFixed(3), row, leads, fused, hidden: +hidden.toFixed(2), seen, full, sim: +similarity.toFixed(3)});
        if (similarity < (relaxed ? Math.min(gate, .6) : leads ? gate - .08 : gate)) continue;
        // The horizontal bar reaches inward from the right. Locate its strongest rows.
        let peak = 0; const bars = [];
        for (let j = Math.floor(.36*full); j <= .76*full; j++) {
          const y = top + j; if (y < c.t || y > c.b) continue;
          let filled = 0;
          for (let k = Math.ceil(.49*c.w); k <= .89*c.w; k++) if (ink[y*w + c.l + k]) filled++;
          bars.push({j, ink: filled}); if (filled > peak) peak = filled;
        }
        // With the upper G under foam the bar itself may be hidden; then use where a G's bar sits.
        // Use the bar where it can be seen. Where foam hides it, or the reading strays from where a
        // G's bar sits, use that usual place instead.
        const nominal = top + .54*full, mid = peak >= .18*c.w ? bars.filter(a => a.ink >= .9*peak) : [];
        const measured = mid.length ? top + mid.reduce((sum, v) => sum + v.j, 0) / mid.length : null;
        if (measured === null && !hidden) continue;
        let target = measured === null ? nominal : measured, usual = measured === null;
        if (hidden) {
          // Foam is on this G, and near the foam's edge the cut strokes blur the bar's top. Its
          // lower edge stays crisp: below it only the G's narrow stem carries on. Climb from the
          // stem to the first wide row; the bar's middle is half its usual thickness above that.
          // Everything is judged against this G's own strokes. Below the bar only the stem carries
          // on, so the stem's width is the base level. Climbing from the stem, the bar starts where
          // the strokes grow wider than the stem. If dark drink shows again above it, the whole bar
          // is in view and its middle is measured directly. If foam sits on it, only its lower edge
          // can be trusted, and the middle is half a bar's thickness above that.
          target = nominal; usual = true;
          const stemRows = bars.filter(a => a.j >= .66*full).map(a => a.ink), stem = stemRows.length ? median(stemRows) : 0, grow = stem + Math.max(2, .05*c.w);
          let low = -1, high = -1;
          for (let i = bars.length - 1; i >= 0; i--) if (bars[i].ink >= grow) { low = i; break; }
          if (low >= 0 && low < bars.length - 1) {
            for (let i = low; i >= 0 && bars[low].j - bars[i].j <= .2*full; i--) if (bars[i].ink <= .5*stem) { high = i; break; }
            let middle = top + bars[low].j + .5 - .04*full;
            if (high >= 0) { let sum = 0, weight = 0; for (let i = high + 1; i <= low; i++) { const v = Math.max(0, bars[i].ink - stem); sum += v*bars[i].j; weight += v; }
              if (weight > 0) middle = top + sum / weight + .5; }
            if (Math.abs(middle - nominal) <= (high >= 0 ? .1 : .08)*full) { target = middle; usual = false; }
          }
        } else if (options.whole && Math.abs(target - nominal) > .05*full) { target = nominal; usual = true; } // the foam line can pose as the bar in this view
        const word = leads ? {l: c.l, r: Math.max(c.r, ...after.map(n => n.r)), t: Math.min(c.t, ...after.map(n => n.t)), b: Math.max(c.b, ...after.map(n => n.b))} : null;
        const mx = word ? (word.l + word.r) / 2 : (c.l + c.r) / 2, my = (c.t + c.b) / 2;
        const score = similarity + (leads ? .05 : 0) - (inside ? .2 : 0) - .001*Math.hypot(mx - cx0, my - cy0) / unit;
        if (!best || score > best.score) best = {ok: true, l: c.l, r: c.r, t: top, b: c.b, h: full, target, barX: c.l + .69*c.w, usual, score, similarity, form, threshold, hidden, seen, row, loose: shape.loose,
          letters: leads ? after.map(n => ({l: n.l, r: n.r, t: n.t, b: n.b})) : [], word};
      }
    }
    if (best) return best;
    return {ok: false, reason: sawLetters ? 'not-g' : sawSmall ? 'too-small' : 'no-letter', closest};
  }
  // Old entry point: a 320x240 frame in, a mark or null out.
  function findG(f, area) {
    const mark = findMark({data: f, w: W, h: H}, area ? {area} : {});
    return mark.ok ? mark : null;
  }

  // ---- Foam line ----------------------------------------------------------------------------
  function otsu(hist, total) {
    let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
    let below = 0, sumBelow = 0, best = -1, cut = 127;
    for (let i = 0; i < 256; i++) {
      below += hist[i]; if (!below) continue;
      const above = total - below; if (!above) break;
      sumBelow += i * hist[i];
      const gapMean = sumBelow / below - (sum - sumBelow) / above, between = below * above * gapMean * gapMean;
      if (between > best) { best = between; cut = i; }
    }
    let lo = 0, nLo = 0, hi = 0, nHi = 0;
    for (let i = 0; i < 256; i++) { if (i <= cut) { lo += i*hist[i]; nLo += hist[i]; } else { hi += i*hist[i]; nHi += hist[i]; } }
    return {cut, dark: nLo ? lo / nLo : 0, bright: nHi ? hi / nHi : 255};
  }
  const median = values => { const s = Array.from(values).sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m-1] + s[m]) / 2; };

  // img should be the value() channel. mark is a found (or tracked) G in the same coordinates.
  // Returns {ok:true, y, slope, sigma, contrast, points} with y at the G's centre, sub-pixel,
  // or {ok:false, reason:'low-contrast'|'no-liquid'|'no-foam-edge'|'too-few-columns'}.
  function foamLine(img, mark, options = {}) {
    const {data: f, w, h} = img;
    const gh = mark.h, cx = (mark.l + mark.r) / 2, wordmark = mark.form === 'wordmark';
    const bx0 = options.left ?? 1, bx1 = options.right ?? w - 2, by0 = options.top ?? 1, by1 = options.bottom ?? h - 2;
    const x0 = Math.max(bx0, Math.round(cx - (wordmark ? 1.6 : 1.9)*gh));
    const x1 = Math.min(bx1, Math.round(wordmark ? mark.word.r + .2*gh : cx + 1.9*gh));
    const y0 = options.up === undefined ? by0 : Math.max(by0, Math.round(mark.t - options.up*gh)), y1 = Math.min(by1, Math.round(mark.b + (options.down ?? 2.6)*gh));
    const rows = y1 - y0 + 1;
    if (rows < 2*gh || x1 - x0 < gh) return {ok: false, reason: 'too-few-columns'};
    const hist = new Uint32Array(256); let total = 0;
    for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) { hist[f[y*w + x]]++; total++; }
    const levels = otsu(hist, total);
    if (levels.bright - levels.dark < 28) return {ok: false, reason: 'low-contrast', levels};
    const bridge = Math.max(1, Math.round(.15*gh)), body = Math.max(5, Math.round(.5*gh)), band = Math.max(2, Math.round(.12*gh));
    const anchor = Math.min(y1 - 1, Math.round(mark.b + .3*gh)) - y0;
    // Columns to read. Beside a lone G: plain strips. Along a word: wide strips that see the liquid
    // through the gaps between letters, plus narrow strips on the clear glass before the G.
    const plan = [];
    const wide = Math.max(6, Math.round(.6*gh));
    if (!wordmark) {
      for (let left = x0; left + wide - 1 <= x1; left += Math.max(3, wide >> 1)) if (left + wide - 1 <= mark.l - 2 || left >= mark.r + 2) plan.push([left, left + wide - 1, false]);
    } else {
      const slim = Math.max(4, Math.round(.3*gh)), span = Math.max(8, Math.round(1.0*gh));
      for (let right = Math.round(mark.l - 2); right - slim + 1 >= x0; right -= Math.max(2, slim >> 1)) plan.push([right - slim + 1, right, false]);
      for (let left = Math.max(x0, Math.round(mark.l)); left + span - 1 <= x1; left += Math.max(3, Math.round(.3*gh))) plan.push([left, left + span - 1, true]);
    }
    const printTop = wordmark ? Math.round(mark.word.t) - 1 - y0 : -1, printBottom = wordmark ? Math.round(mark.word.b) + 1 - y0 : -1;
    const PRINT_RANK = options.printRank ?? .25;
    let sawBody = false, strips = 0;
    const profile = new Float32Array(rows), buffer = [], shift = [];
    // Each strip is read row by row. Given the foam's curve (bend), a strip's columns are slid so
    // its rows follow that curve: on a sloping stretch of the arc a level row would otherwise
    // mix foam on one side with drink on the other and put the edge too high.
    const gather = bend => { const points = []; strips = 0;
     for (const [left, right, overPrint] of plan) {
      const centre = (left + right) / 2, sample = Math.max(1, Math.floor((right - left + 1) / 32));
      strips++; shift.length = 0;
      for (let x = left; x <= right; x += sample) shift.push(bend ? Math.round(bend(x) - bend(centre)) : 0);
      for (let j = 0; j < rows; j++) {
        buffer.length = 0;
        for (let x = left, n = 0; x <= right; x += sample, n++) buffer.push(f[Math.min(h - 1, Math.max(0, y0 + j + shift[n]))*w + x]);
        buffer.sort((a, b) => a - b);
        // Rows that cross print are judged by their darkest tenth: the gaps and letter hollows.
        const rank = overPrint && j >= printTop && j <= printBottom ? PRINT_RANK : .35;
        profile[j] = buffer[Math.floor(rank * (buffer.length - 1))];
      }
      // "Dark" is judged against this column's own liquid, not the whole scene: a dim head under
      // a bright room would otherwise count as liquid and put the line too high.
      const ordered = Array.from(profile).sort((a, b) => a - b), liquid = ordered[Math.floor(.1*(rows - 1))];
      const limit = Math.min(levels.cut, liquid + Math.max(15, .25*(levels.bright - liquid)));
      const dark = j => profile[j] <= limit;
      // Start inside the liquid just below the G. If that row is not liquid, the line sits lower.
      let start = anchor;
      if (!dark(start)) {
        let run = 0; start = -1;
        for (let j = anchor; j < rows; j++) { run = dark(j) ? run + 1 : 0; if (run >= body) { start = j - run + 1; break; } }
        if (start < 0) continue;
      } else {
        let below = 0; for (let j = start; j < rows && dark(j); j++) below++;
        let above = 0; for (let j = start - 1; j >= 0 && dark(j); j--) above++;
        if (above + below < body) continue;
      }
      sawBody = true;
      // Climb to the top of the dark body, stepping over thin bright leftovers of print.
      let edge = start;
      for (let j = start - 1, gap = 0; j >= 0; j--) {
        if (dark(j)) { edge = j; gap = 0; } else if (++gap > bridge) break;
      }
      if (edge <= band) continue; // The liquid runs off the top of the search area.
      const upper = [], lower = [];
      for (let k = 1; k <= band; k++) { upper.push(profile[Math.max(0, edge - bridge - k)]); lower.push(profile[Math.min(rows - 1, edge + k)]); }
      const up = median(upper), low = median(lower), contrast = up - low;
      if (contrast < Math.max(12, .35*(levels.bright - levels.dark))) continue;
      // Sub-pixel, toward the bottom of the meniscus: where the fade from foam is most of the way
      // down to the liquid's own darkness. Blur alone barely moves this point; a real fade does.
      const cross = share => {
        const at = low + share*(up - low); let found = edge - .5;
        for (let j = Math.max(1, edge - bridge - band); j <= Math.min(rows - 1, edge + 2*band); j++) {
          if (profile[j-1] >= at && profile[j] < at) found = j - 1 + (profile[j-1] - at) / Math.max(1e-6, profile[j-1] - profile[j]);
        }
        return found;
      };
      const y = cross(.3);
      points.push({x: centre, y: y0 + y + .5, contrast});
     }
     return points; };
    let points = gather(null);
    if (points.length < 2) return {ok: false, reason: !strips ? 'too-few-columns' : sawBody ? 'no-foam-edge' : 'no-liquid', levels};
    if (wordmark) {
      // Along a word the boundary is an arc: the liquid's rim seen at an angle, slanted if the glass
      // or the phone leans. Fit a smooth curve through the columns, drop strays, and read it at the
      // G's own place. The print curves round the glass the same way, so the G's bar and the foam
      // are compared where they both are, not at the arc's lowest point somewhere else.
      const fit = pts => {
        const order = pts.length >= 5 ? 2 : pts.length >= 3 ? 1 : 0, n = order + 1;
        const A = Array.from({length: n}, () => new Float64Array(n + 1));
        for (const p of pts) { const t = (p.x - cx) / gh; let u = 1; const row = []; for (let k = 0; k < n; k++) { row.push(u); u *= t; }
          for (let r = 0; r < n; r++) { for (let c = 0; c < n; c++) A[r][c] += row[r]*row[c]; A[r][n] += row[r]*p.y; } }
        for (let c = 0; c < n; c++) { let best = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[best][c])) best = r;
          [A[c], A[best]] = [A[best], A[c]]; if (Math.abs(A[c][c]) < 1e-9) return null;
          for (let r = 0; r < n; r++) if (r !== c) { const m = A[r][c] / A[c][c]; for (let k = c; k <= n; k++) A[r][k] -= m*A[c][k]; } }
        const coef = A.map((row, r) => row[n] / row[r]);
        return x => { const t = (x - cx) / gh; let y = 0, u = 1; for (const k of coef) { y += k*u; u *= t; } return y; };
      };
      const solve = pts => { let kept = pts.slice(), curve = fit(kept);
        for (let round = 0; curve && round < 3; round++) {
          const miss = kept.map(p => Math.abs(p.y - curve(p.x))), limit = Math.max(1.5, 2.5*1.4826*median(miss), .04*gh);
          const next = kept.filter((p, i) => miss[i] <= limit);
          if (next.length === kept.length || next.length < 3) break;
          kept = next; curve = fit(kept);
        }
        return {kept, curve}; };
      // The rim is part of an ellipse: nearly level at the front of the glass and steep toward its
      // sides. One simple curve across the whole word cannot bend like that, so it is used only to
      // drop strays. The line itself is read from the columns near each place: a straight fit
      // through the neighbours, weighted by nearness, which follows the arc wherever it goes.
      // A curved fit where enough neighbours support it, since a straight one cuts the corner of a bend.
      const follow = (pts, whole) => x => { let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0, near = 0;
        for (const p of pts) { const d = (p.x - x) / gh, k = Math.exp(-.5*(d / .9)**2); if (Math.abs(d) <= 1.8) near++;
          s0 += k; s1 += k*d; s2 += k*d*d; s3 += k*d*d*d; s4 += k*d*d*d*d; t0 += k*p.y; t1 += k*d*p.y; t2 += k*d*d*p.y; }
        if (s0 < 1e-6) return whole(x);
        const det3 = s0*(s2*s4 - s3*s3) - s1*(s1*s4 - s3*s2) + s2*(s1*s3 - s2*s2);
        if (near >= 5 && Math.abs(det3) > 1e-9*s0*s0*s0) return (t0*(s2*s4 - s3*s3) - s1*(t1*s4 - s3*t2) + s2*(t1*s3 - s2*t2)) / det3;
        const det = s0*s2 - s1*s1; return det > 1e-6*s0*s0 ? (s2*t0 - s1*t1) / det : t0 / s0; };
      let {kept, curve} = solve(points);
      // Read again with each strip's rows following the arc just found, and keep that reading when it holds up.
      if (curve && kept.length >= 3 && !options.level) { const again = gather(follow(kept, curve)), second = again.length >= 3 ? solve(again) : null;
        if (second && second.curve && second.kept.length >= Math.max(3, .7*kept.length)) { points = again; kept = second.kept; curve = second.curve; } }
      if (!curve || kept.length < 2 || kept.length < .5*points.length) return {ok: false, reason: 'no-foam-edge', levels, points};
      const miss = kept.map(p => p.y - curve(p.x)), rms = Math.sqrt(miss.reduce((sum, v) => sum + v*v, 0) / kept.length);
      const near = kept.some(p => Math.abs(p.x - cx) <= 1.4*gh), left = kept.some(p => p.x <= cx + .3*gh);
      // A real rim is smooth. Columns that scatter round the curve, or a curve with no support at
      // the G, are not a reading.
      if (rms > .08*gh || !near) return {ok: false, reason: 'no-foam-edge', levels, points};
      curve = follow(kept, curve);
      const at = curve(cx), slope = (curve(cx + .5*gh) - curve(cx - .5*gh)) / gh;
      if (Math.abs(slope) > .6) return {ok: false, reason: 'no-foam-edge', levels, points};
      const sigma = Math.max(.25, rms / Math.sqrt(kept.length) * (left ? 1 : 2), left ? 0 : .5);
      return {ok: true, y: at, bottom: at, slope, sigma, rms, curve, from: Math.min(...kept.map(p => p.x)), to: Math.max(...kept.map(p => p.x)), contrast: median(kept.map(p => p.contrast)), points: kept, levels};
    }
    // A lone G: a robust line through the columns either side (Theil-Sen), read at the G's centre.
    const xs = points.map(p => p.x), reachX = Math.max(...xs) - Math.min(...xs);
    const both = points.some(p => p.x < cx) && points.some(p => p.x > cx);
    const slopes = [];
    for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) if (points[j].x !== points[i].x) slopes.push((points[j].y - points[i].y) / (points[j].x - points[i].x));
    const slope = points.length >= 4 && both && reachX >= gh && slopes.length ? Math.max(-.35, Math.min(.35, median(slopes))) : 0;
    let level = median(points.map(p => p.y - slope*(p.x - cx)));
    const residuals = points.map(p => Math.abs(p.y - slope*(p.x - cx) - level));
    const spread = 1.4826*median(residuals), keep = Math.max(1.5, 3*spread, .08*gh);
    const inliers = points.filter((p, i) => residuals[i] <= keep);
    const near = inliers.some(p => Math.abs(p.x - cx) <= 1.4*gh);
    if (inliers.length < 2 || inliers.length < .5*points.length || !near || !both) return {ok: false, reason: 'no-foam-edge', levels, points};
    level = median(inliers.map(p => p.y - slope*(p.x - cx)));
    const sigma = Math.max(.25, spread / Math.sqrt(inliers.length));
    return {ok: true, y: level, bottom: level, slope, sigma, curve: x => level + slope*(x - cx), from: Math.min(...inliers.map(p => p.x)), to: Math.max(...inliers.map(p => p.x)), contrast: median(inliers.map(p => p.contrast)), points: inliers, levels};
  }
  // Old entry point: a 320x240 frame and a mark in, a foam row or null out.
  function edge(f, g) {
    const line = foamLine({data: f, w: W, h: H}, g, {up: 1.5, down: 1.5});
    return line.ok ? line.bottom : null;
  }

  // ---- Tracking -----------------------------------------------------------------------------
  // Match the visible outlines of the reference print near where it was. Foam may hide part of it.
  function track(reference, current, mark, options = {}) {
    const ref = reference.data ? reference : {data: reference, w: W, h: H};
    const f = current.data || current, w = ref.w, h = ref.h, unit = w / W;
    const box = mark.word || mark;
    const range = options.range ?? Math.round(5*unit), strong = 38, weak = 18;
    const l = Math.max(range + 2, box.l - 1), r = Math.min(w - range - 3, box.r + 1);
    const t = Math.max(range + 2, box.t - 1), b = Math.min(h - range - 3, box.b + 1);
    const stride = Math.max(1, Math.round(Math.sqrt((r - l) * (b - t) / 9000)));
    const across = [], down = [];
    for (let y = t; y <= b; y += 2*stride) for (let x = l; x <= r; x += stride) {
      const k = y*w + x, delta = ref.data[k+1] - ref.data[k-1];
      if (Math.abs(delta) > strong) across.push(delta > 0 ? k : -k);
    }
    for (let x = l; x <= r; x += 2*stride) for (let y = t; y <= b; y += stride) {
      const k = y*w + x, delta = ref.data[k+w] - ref.data[k-w];
      if (Math.abs(delta) > strong) down.push(delta > 0 ? k : -k);
    }
    const count = across.length + down.length;
    if (count < 12) return null;
    const rate = (dx, dy) => {
      const shift = dy*w + dx; let matches = 0;
      for (const p of across) { const j = (p > 0 ? p : -p) + shift; if ((p > 0 ? 1 : -1) * (f[j+1] - f[j-1]) > weak) matches++; }
      for (const p of down) { const j = (p > 0 ? p : -p) + shift; if ((p > 0 ? 1 : -1) * (f[j+w] - f[j-w]) > weak) matches++; }
      return matches / count - .003*(Math.abs(dx) + Math.abs(dy)) / unit;
    };
    const coarse = Math.max(1, Math.floor(range / 5));
    let best = -1, bx = 0, by = 0;
    for (let dy = -range; dy <= range; dy += coarse) for (let dx = -range; dx <= range; dx += coarse) {
      const score = rate(dx, dy); if (score > best) { best = score; bx = dx; by = dy; }
    }
    if (coarse > 1) {
      const cx = bx, cy = by;
      for (let dy = cy - coarse + 1; dy < cy + coarse; dy++) for (let dx = cx - coarse + 1; dx < cx + coarse; dx++) {
        if (Math.abs(dx) > range || Math.abs(dy) > range) continue;
        const score = rate(dx, dy); if (score > best) { best = score; bx = dx; by = dy; }
      }
    }
    if (best < .32) return null;
    const move = o => o && ({...o, l: o.l + bx, r: o.r + bx, t: o.t + by, b: o.b + by});
    return {...move(mark), target: mark.target + by, barX: mark.barX === undefined ? undefined : mark.barX + bx, word: move(mark.word), letters: (mark.letters || []).map(move), dx: bx, dy: by, match: best};
  }

  // Print that wraps a glass curves the same way the foam line does: lowest at the front. This is
  // how far the lowest letter sits below the G, so the G's bar can be carried to the same place
  // the meniscus bottom is read.
  const dip = () => 0; // kept for callers: the foam is now read at the G itself, so nothing needs carrying

  // ---- Measuring from first principles --------------------------------------------------------
  // Once the G is found, everything that decides the score sits in a patch the size of the G.
  //  - Below its lip a G is, side by side: left stroke, hollow, stem. The hollow, the bare glass
  //    left of the G and the gap before the next letter carry no ink, so going up those columns
  //    the only step from dark to pale that stays pale is the foam.
  //  - The lip is the top end of the stem. Going up the stem's own columns the ink ends either
  //    in dark drink or in foam. Ink is white and foam is cream, so even pale on pale the end
  //    shows as a change of colour; this photo's own stem and own foam are the examples.
  //  - Where the lip sticks out sideways over dark drink, its underside shows too, and with it
  //    the lip's thickness.
  //  - The foam is read on both sides of the stem and joined across it, since ink hides what is
  //    behind it. Lip and foam are a few pixels apart, so slope, arcs and camera angle cancel.
  // img is the value() channel and rgba the same picture in colour; mark gives the G's box
  // {l, r, t, b}. tilt is the foam's slope if already known, used when only one side can be read.
  function local(img, mark, tilt = null, rgba = null) {
    const {data: f, w, h} = img, L = Math.round(mark.l), R = Math.round(mark.r), B = Math.round(mark.b), gw = R - L + 1, gh = Math.max(B - mark.t + 1, gw);
    if (gh < 12 || gw < 7 || L < 2 || R > w - 3 || B > h - 2) return {ok: false, reason: 'small'};
    // The G's top may be under foam and only guessed, so nothing below leans on it: rows are counted up from the G's bottom.
    let T = B - gh + 1;
    const clampY = y => Math.min(h - 1, Math.max(0, y));
    // Dark and pale, judged in this patch alone.
    const sample = []; for (let y = clampY(Math.round(T + .3*gh)); y <= B; y += Math.max(1, gh >> 5)) for (let x = L; x <= R; x += Math.max(1, gw >> 5)) sample.push(f[y*w + x]);
    sample.sort((a, b) => a - b); const dark = sample[Math.floor(.12*sample.length)], pale = sample[Math.floor(.88*sample.length)], mid = (dark + pale) / 2;
    if (pale - dark < 28) return {ok: false, reason: 'flat'};
    // The G's own layout in a band below the lip, looking a little past the G for the gap before the next letter.
    // The band is found, not assumed: the rows above the G's bottom curve where a row reads stroke, hollow, stem.
    const xEnd = Math.min(w - 2, R + Math.round(.5*gh));
    const layout = (ya, yb) => { const runs = []; for (let x = L - 1; x <= xEnd; x++) { let sum = 0; for (let y = ya; y <= yb; y++) sum += f[y*w + x]; const on = sum / (yb - ya + 1) >= mid;
        if (runs.length && runs[runs.length - 1].on === on) runs[runs.length - 1].to = x; else runs.push({from: x, to: x, on}); }
      let at = -1; for (let i = 1; i + 1 < runs.length; i++) if (!runs[i].on && runs[i - 1].on && runs[i + 1].on && runs[i].to < R && runs[i + 1].from <= R && runs[i].from > L && (at < 0 || runs[i].to - runs[i].from > runs[at].to - runs[at].from)) at = i;
      return at >= 0 && runs[at].to - runs[at].from + 1 >= Math.max(2, .1*gw) && runs[at + 1].to - runs[at + 1].from + 1 <= .6*gw ? {runs, at} : null; };
    let lowest = -1, highest = -1;
    for (let y = B - 1, miss = 0; y > Math.max(2, B - .8*gh); y--) { if (layout(y, y)) { if (lowest < 0) lowest = y; highest = y; miss = 0; } else if (lowest >= 0 && ++miss > 1) break; }
    if (lowest < 0 || lowest - highest + 1 < Math.max(2, .06*gh)) return {ok: false, reason: 'shape'};
    const y1 = lowest, y0 = Math.max(highest, lowest - Math.max(1, Math.round(.5*(lowest - highest)))), found = layout(y0, y1);
    if (!found) return {ok: false, reason: 'shape'};
    const runs = found.runs, at = found.at;
    const hollow = runs[at], stem = runs[at + 1], gap = runs[at + 2] && !runs[at + 2].on ? runs[at + 2] : null, hw = hollow.to - hollow.from + 1, sw = stem.to - stem.from + 1;
    if (sw > .6*gw) return {ok: false, reason: 'shape'};
    // One brightness per row for a group of columns: their median, so a stray speck does not count.
    const pick = [], column = (from, to) => y => { pick.length = 0; for (let x = from; x <= to; x++) pick.push(f[y*w + x]); pick.sort((a, b) => a - b); return pick[pick.length >> 1]; };
    // Where a value crosses a level between two rows, to a fraction of a row. below() has the value at or above the level in row y-1 and under it in row y; above() the other way up.
    const below = (q, y, level) => y - .5 + (q(y - 1) - level) / Math.max(1e-6, q(y - 1) - q(y));
    const above = (q, y, level) => y - .5 + (level - q(y - 1)) / Math.max(1e-6, q(y) - q(y - 1));
    const start = (y0 + y1) >> 1;
    // The foam: up columns that carry no ink. A pale stretch counts as foam only if it stays pale;
    // a thin one with dark above it is print or a glint, and the climb carries on.
    const points = [], need = Math.max(4, Math.round(.3*gh)), limit = 1;
    const climb = (from, to) => { if (to - from < 1 || from < 1 || to > w - 2) return; const P = column(from, to); let j = start; if (P(j) >= mid) return;
      for (;;) { while (j > limit && P(j - 1) < mid) j--; if (j <= limit) return;          // j: the highest dark row
        let k = j - 1; while (k > limit && P(k - 1) >= mid && j - k < need) k--;            // pale from k to j-1
        if (j - k >= need || k <= limit) break;
        j = k - 1; if (j <= limit || P(j) >= mid) return; }
      // At the bottom of the fade: three tenths of the way from this column's drink to its foam.
      const lows = [], highs = []; for (let n = 1; n <= 4; n++) { lows.push(P(clampY(j + n))); highs.push(P(clampY(j - 1 - Math.round(.1*gh) - n))); }
      lows.sort((a, b) => a - b); highs.sort((a, b) => a - b); const lo = lows[1], hi = highs[2], level = lo + .3*(hi - lo);
      if (hi - lo < 20) return; let row = j; while (row < h - 2 && P(row) >= level) row++; while (row > limit + 1 && P(row - 1) < level) row--;
      points.push({x: (from + to) / 2, y: below(P, row, level), from, to}); };
    const wide = Math.max(3, Math.round(.2*gh)), clear = Math.max(2, Math.round(.1*gh)), reach = Math.ceil(.5*sw) + 1;
    for (let n = 0; n < 3; n++) climb(L - clear - (n + 1)*wide, L - clear - n*wide - 1);
    climb(hollow.from + 1, hollow.from + Math.max(2, Math.floor(.45*hw)));
    if (gap) climb(stem.to + 1 + reach, Math.min(gap.to - (gap.to < xEnd ? 1 : 0), stem.to + reach + wide));
    if (mark.form !== 'wordmark') for (let n = 1; n < 3; n++) climb(R + clear + n*wide + 1, R + clear + (n + 1)*wide);
    if (!points.length) return {ok: false, reason: 'no-foam'};
    points.sort((a, b) => a.x - b.x);
    // Ink against foam by colour: 0 is this photo's foam, 1 is its ink.
    let inky = null, inkAt = null;
    if (rgba) { const ink = [0, 0, 0], cream = [0, 0, 0]; let ni = 0, nc = 0;
      for (let yy = y0; yy <= y1; yy++) for (let xx = stem.from; xx <= stem.to; xx++) if (f[yy*w + xx] >= mid) { const k = 4*(yy*w + xx); ink[0] += rgba[k]; ink[1] += rgba[k+1]; ink[2] += rgba[k+2]; ni++; }
      for (const p of points) for (let yy = clampY(Math.round(p.y - .3*gh)); yy <= clampY(Math.round(p.y - .1*gh)); yy++) for (let xx = p.from; xx <= p.to; xx++) if (f[yy*w + xx] >= mid) { const k = 4*(yy*w + xx); cream[0] += rgba[k]; cream[1] += rgba[k+1]; cream[2] += rgba[k+2]; nc++; }
      if (ni >= 4 && nc >= 4) { const c = cream.map(v => v / nc), a = ink.map((v, i) => v / ni - c[i]), far = a[0]*a[0] + a[1]*a[1] + a[2]*a[2];
        if (far >= 14*14) { inkAt = (r0, g0, b0) => ((r0 - c[0])*a[0] + (g0 - c[1])*a[1] + (b0 - c[2])*a[2]) / far; inky = (from, to) => y => { pick.length = 0; for (let xx = from; xx <= to; xx++) { const k = 4*(y*w + xx); pick.push(((rgba[k] - c[0])*a[0] + (rgba[k+1] - c[1])*a[1] + (rgba[k+2] - c[2])*a[2]) / far); } pick.sort((p, q) => p - q); return pick[pick.length >> 1]; }; } } }
    // The lip's top: up the stem until its ink ends, in dark drink or in foam.
    const inset = Math.min(Math.floor((sw - 1) / 2), Math.max(0, Math.round(.2*sw))), sFrom = stem.from + inset, sTo = stem.to - inset, S = column(sFrom, sTo), SI = inky ? inky(sFrom, sTo) : null, x = (stem.from + stem.to) / 2;
    if (S(start) < mid) return {ok: false, reason: 'shape'};
    let r = start, top = null, how = null; const ceiling = Math.max(2, Math.round(B - 1.2*gh));
    // By colour the end of the ink is a step down from the stem's own level, wherever the foam above happens to sit on the scale: lighting
    // shifts the foam's colour from place to place, so the step is judged against this stem, not against a fixed halfway mark.
    let inkLevel = 1; if (SI) { const band = []; for (let yy = y0; yy <= y1; yy++) band.push(SI(yy)); inkLevel = median(band); }
    while (r > ceiling) {
      if (S(r - 1) < mid) { top = above(S, r, mid); how = 'dark above'; break; }
      if (SI && r - 3 > ceiling && SI(r - 1) < inkLevel - .25) { const beyond = median([SI(r - 1), SI(r - 2), SI(r - 3)]);
        if (beyond < inkLevel - .2) { const level = (inkLevel + beyond) / 2; let e = r; while (e < start && SI(e) < level) e++; while (e > ceiling + 1 && SI(e - 1) >= level) e--;
          top = above(SI, e, level); how = 'by colour'; break; } }
      r--; }
    if (top === null) return {ok: false, reason: 'no-lip'};
    // The lip's underside, where it sticks out over dark drink on either side of the stem.
    const usual = .06*gh, thin = Math.max(1.2, .025*gh), unders = [];
    // Each column beside the stem is tried on its own, since the lip's tip may be only a column or two wide. The underside is taken at the
    // same point of the fade as the foam's edge (three tenths up from dark), so blur moves both alike and cancels.
    const foot = dark + .3*(pale - dark);
    const under = (from, to) => { for (let xx = Math.max(1, from); xx <= Math.min(w - 2, to); xx++) { const P = y => f[y*w + xx]; let j = start; if (P(j) >= mid) continue;
        while (j > ceiling && P(j - 1) < mid) j--; if (j <= ceiling) continue;
        let row = j; while (row < h - 2 && P(row) >= foot) row++; while (row > ceiling + 1 && P(row - 1) < foot) row--;
        const edge = below(P, row, foot); if (edge - top >= thin && edge - top <= .2*gh) unders.push(edge); } };
    under(Math.max(hollow.from + Math.ceil(.5*hw), stem.from - Math.max(2, Math.round(.6*sw))), stem.from - 1);
    if (gap && gap.to - gap.from + 1 >= 4) under(stem.to + 1, Math.min(gap.to - 2, stem.to + Math.max(2, Math.round(.4*sw))));   // only where the gap before the next letter is wide enough to be sure it is this lip
    const thick = unders.length ? median(unders) - top : usual, bar = top + thick / 2;
    // The foam at the stem: joined across it from the nearest reading on each side, since ink hides what is behind it.
    const left = points.filter(p => p.x < stem.from), right = points.filter(p => p.x > stem.to); let foam, slope = tilt === null ? 0 : tilt;
    const lean = side => { const all = []; for (let i = 0; i < side.length; i++) for (let k = i + 1; k < side.length; k++) if (side[k].x - side[i].x >= .25*gw) all.push((side[k].y - side[i].y) / (side[k].x - side[i].x)); return all.length ? Math.max(-.7, Math.min(.7, median(all))) : null; };
    if (left.length && right.length) { const a = left[left.length - 1], b = right[0]; slope = (b.y - a.y) / (b.x - a.x); foam = a.y + slope*(x - a.x); }
    else { const side = left.length ? left : right, near = left.length ? left[left.length - 1] : right[0], own = lean(side.slice(left.length ? -3 : 0, left.length ? undefined : 3)); if (tilt === null) slope = own === null ? 0 : own; foam = near.y + slope*(x - near.x); } // read on one side only: carried across with the slope already known from the wider foam line
    // The G's own top, by the same test: rows above the lip that still carry ink. With foam over the G this needs the colour test; without it the guess stands.
    let gTop = null;
    if (SI || foam < B - 1.15*gh) { const pix = inky ? (xx, yy) => { const k = 4*(yy*w + xx); return f[yy*w + xx] >= mid && inkAt(rgba[k], rgba[k+1], rgba[k+2]) >= .5; } : (xx, yy) => f[yy*w + xx] >= mid;
      let last = Math.round(top), gone = 0;
      for (let yy = Math.round(top) - 1; yy > Math.max(1, B - 1.5*gh); yy--) { let n = 0, run = 0, bestRun = 0; for (let xx = L - 1; xx <= R + 1; xx++) { if (pix(xx, yy)) { n++; run++; if (run > bestRun) bestRun = run; } else run = 0; }
        if (bestRun >= Math.max(2, .08*gw) && bestRun <= 1.1*gw && (inky || n < .9*gw)) { last = yy; gone = 0; } else if (++gone > Math.max(2, .1*gh)) break; }
      if (B - last + 1 >= 1.5*(B - top) && B - last + 1 <= 1.5*gh) gTop = last; }
    return {ok: true, x, bar, foam, slope, top, gTop, thick, seen: true, how, measured: unders.length > 0, sides: (left.length ? 1 : 0) + (right.length ? 1 : 0), points};
  }

  // The bar and the foam, compared at the bar's own place across the glass. The bar sits right of
  // the G's middle, and seen from above both the print and the foam run along arcs, so they slope
  // there. Reading the foam at the G's middle would compare two different places round the glass.
  // A bar that was not seen is put where a G's bar usually sits, carried along that same slope.
  function compare(mark, line) {
    const middle = (mark.l + mark.r) / 2, x = mark.barX === undefined ? middle : mark.barX, step = Math.max(1, .25*mark.h);
    const foam = line.curve ? line.curve(x) : line.bottom, slope = line.curve ? (line.curve(x + step) - line.curve(x - step)) / (2*step) : line.slope || 0;
    return {x, foam, slope, bar: mark.target + (mark.usual ? slope*(x - middle) : 0)};
  }

  // Map a mark between coordinate systems: new = old * scale + offset.
  function place(mark, scale, ox = 0, oy = 0) {
    const map = o => o && ({...o, l: o.l*scale + ox, r: o.r*scale + ox, t: o.t*scale + oy, b: o.b*scale + oy});
    return {...map(mark), h: mark.h*scale, target: mark.target*scale + oy, barX: mark.barX === undefined ? undefined : mark.barX*scale + ox, word: map(mark.word), letters: (mark.letters || []).map(map)};
  }

  // Quick usability signals for coaching: brightness, glare and sharpness around the G.
  function quality(img, box) {
    const {data: f, w, h} = img;
    const l = Math.max(1, Math.floor(box.l)), r = Math.min(w - 2, Math.ceil(box.r)), t = Math.max(1, Math.floor(box.t)), b = Math.min(h - 2, Math.ceil(box.b));
    const hist = new Uint32Array(256); let n = 0, glare = 0, detail = 0;
    for (let y = t; y <= b; y += 2) for (let x = l; x <= r; x += 2) {
      const k = y*w + x, v = f[k]; hist[v]++; n++; if (v >= 250) glare++;
      detail += Math.abs(4*v - f[k-1] - f[k+1] - f[k-w] - f[k+w]);
    }
    if (!n) return {mean: 0, contrast: 0, glare: 0, sharpness: 0};
    let seen = 0, p5 = 0, p95 = 255, sum = 0;
    for (let i = 0; i < 256; i++) { sum += i*hist[i]; const next = seen + hist[i]; if (seen < .05*n && next >= .05*n) p5 = i; if (seen < .95*n && next >= .95*n) p95 = i; seen = next; }
    const contrast = p95 - p5;
    return {mean: sum / n, contrast, glare: glare / n, sharpness: contrast ? detail / n / contrast : 0};
  }

  // ---- Still photos -------------------------------------------------------------------------
  // Contrast against the horizontal neighbourhood, either polarity. Lets print show against foam.
  function enhance(img, radius = 17) {
    const {data: f, w, h} = img, local = new Uint8Array(w * h), sums = new Int32Array(w + 1);
    for (let y = 0; y < h; y++) {
      const row = y*w;
      for (let x = 0; x < w; x++) sums[x+1] = sums[x] + f[row + x];
      for (let x = 0; x < w; x++) {
        const left = Math.max(0, x - radius), right = Math.min(w, x + radius + 1);
        local[row + x] = Math.min(255, 5*Math.abs(f[row + x] - (sums[right] - sums[left]) / (right - left)));
      }
    }
    return {data: local, w, h};
  }
  // A still picture the reader can look at, at any size, from its full-resolution RGBA bytes.
  // Shrinking is done here by plain area averaging, so every browser and the tests see exactly
  // the same pixels. (Browsers each shrink pictures their own way, which changed readings.)
  function still(rgba, width, height) {
    return {width, height, render(x, y, w, h, outW, outH) {
      const out = new Uint8ClampedArray(outW*outH*4);
      for (let j = 0; j < outH; j++) {
        const ya = Math.floor(y + j*h/outH), yb = Math.min(height, Math.max(ya + 1, Math.floor(y + (j + 1)*h/outH)));
        for (let i = 0; i < outW; i++) {
          const xa = Math.floor(x + i*w/outW), xb = Math.min(width, Math.max(xa + 1, Math.floor(x + (i + 1)*w/outW)));
          let r = 0, g = 0, b = 0, n = 0;
          for (let yy = ya; yy < yb; yy++) for (let xx = xa; xx < xb; xx++) { const k = 4*(yy*width + xx); r += rgba[k]; g += rgba[k+1]; b += rgba[k+2]; n++; }
          const k = 4*(j*outW + i); out[k] = r/n; out[k+1] = g/n; out[k+2] = b/n; out[k+3] = 255;
        }
      }
      return out;
    }};
  }
  // source: {width, height, render(x, y, w, h, outW, outH) -> RGBA bytes of that region, scaled}.
  // Looks at the whole photo at up to three sizes, then re-measures around the G at full detail.
  // Returns {lines:[gTop, gBottom, crossbar, foam], sigma, slope, form, quality, scale} in source
  // pixels, or {lines:[], reason}.
  // ---- The careful measurer --------------------------------------------------------------------
  // A step-for-step copy of tools/bench/analyze.py, the slow reference written in Python. It works on an
  // enlarged cut-out round the G and fits each edge across many pixels, which is where its precision comes from:
  //  - ink, foam and drink are told apart with this photo's own examples; ink from foam by warmth for brightness;
  //  - the foam's edge is fitted as a fade in every column band whose pale side is foam and not ink;
  //  - the lip is the top end of the G's stem. The G's line is the top edge of that ink: no ink of the lip lies above it;
  //  - the foam is read at the lip from a straight or gently curved fit through the nearest clean columns.
  // rgba: a picture w by h. box: the G's rough box {l, t, r, b} in that picture. Returns values in the picture's own pixels.
  function careful(rgba, w0, h0, box) {
    const gh = box.b - box.t, gw = box.r - box.l; if (!(gh >= 10 && gw >= 5)) return {ok: false, why: 'small'};
    const x0 = Math.max(0, Math.floor(box.l - 1.3*gh)), x1 = Math.min(w0, Math.floor(box.r + 1.1*gh)), y0 = Math.max(0, Math.floor(box.t - 1.3*gh)), y1 = Math.min(h0, Math.floor(box.b + .5*gh));
    const U = Math.min(12, Math.max(1, 360 / gh)), pw = Math.round((x1 - x0)*U), ph = Math.round((y1 - y0)*U); if (pw < 16 || ph < 16) return {ok: false, why: 'small'};
    // Enlarge with a cubic kernel (the same one OpenCV uses), one channel at a time.
    const cub = t => { const a = -.75, x = Math.abs(t); return x <= 1 ? (a + 2)*x*x*x - (a + 3)*x*x + 1 : x < 2 ? a*x*x*x - 5*a*x*x + 8*a*x - 4*a : 0; };
    const sw = x1 - x0, sh = y1 - y0, C = [new Float32Array(pw*ph), new Float32Array(pw*ph), new Float32Array(pw*ph)];
    { const tmp = new Float32Array(pw*sh*3), wx = new Float32Array(pw*4), ix = new Int32Array(pw);
      for (let x = 0; x < pw; x++) { const sx = (x + .5) / U - .5, fl = Math.floor(sx); ix[x] = fl; for (let k = 0; k < 4; k++) wx[4*x + k] = cub(sx - (fl - 1 + k)); }
      for (let y = 0; y < sh; y++) for (let x = 0; x < pw; x++) { let r = 0, g = 0, b = 0; for (let k = 0; k < 4; k++) { const xx = Math.min(sw - 1, Math.max(0, ix[x] - 1 + k)), q = 4*((y + y0)*w0 + xx + x0), wt = wx[4*x + k]; r += wt*rgba[q]; g += wt*rgba[q+1]; b += wt*rgba[q+2]; }
        const o = 3*(y*pw + x); tmp[o] = r; tmp[o+1] = g; tmp[o+2] = b; }
      for (let y = 0; y < ph; y++) { const sy = (y + .5) / U - .5, fl = Math.floor(sy), wy = [0, 1, 2, 3].map(k => cub(sy - (fl - 1 + k)));
        for (let x = 0; x < pw; x++) { let r = 0, g = 0, b = 0; for (let k = 0; k < 4; k++) { const yy = Math.min(sh - 1, Math.max(0, fl - 1 + k)), o = 3*(yy*pw + x); r += wy[k]*tmp[o]; g += wy[k]*tmp[o+1]; b += wy[k]*tmp[o+2]; }
          const i = y*pw + x; C[0][i] = r; C[1][i] = g; C[2][i] = b; } } }
    const V = new Float32Array(pw*ph); for (let i = 0; i < pw*ph; i++) V[i] = Math.max(C[0][i], C[1][i], C[2][i]);
    const L = Math.floor((box.l - x0)*U), T = Math.floor((box.t - y0)*U), R = Math.floor((box.r - x0)*U), B = Math.floor((box.b - y0)*U), h = B - T, w = R - L;
    const pct = (arr, p) => { const a = Float32Array.from(arr).sort(); if (!a.length) return NaN; const pos = p / 100*(a.length - 1), lo = Math.floor(pos), hi = Math.min(a.length - 1, lo + 1); return a[lo] + (a[hi] - a[lo])*(pos - lo); };
    const med = arr => pct(arr, 50), int = Math.trunc, out = {ok: false, scale: U};
    // This photo's own drink and ink.
    const lower = []; for (let y = T + int(.6*h); y < B; y++) for (let x = L; x < R; x++) lower.push(V[y*pw + x]);
    const dark = pct(lower, 10), bright = pct(lower, 92); if (!(bright - dark >= 25)) { out.why = 'no contrast in the lower G'; return out; }
    const mid = (dark + bright) / 2, warmAt = i => (C[0][i] - C[2][i]) / (V[i] + 8), wInk = [];
    for (let y = T + int(.62*h); y < B - int(.04*h); y++) for (let x = L; x < R; x++) { const i = y*pw + x; if (V[i] > mid + .25*(bright - mid)) wInk.push(warmAt(i)); }
    if (wInk.length < 30) { out.why = 'no clear ink in the lower G'; return out; }
    // Smoothing down a profile, and the strongest pale-over-dark steps in it.
    const smooth = (p, sigma) => { const rad = Math.max(1, Math.ceil(3*sigma)), ker = []; let sum = 0; for (let k = -rad; k <= rad; k++) { const v = Math.exp(-.5*k*k / (sigma*sigma)); ker.push(v); sum += v; }
      const o = new Float32Array(p.length); for (let i = 0; i < p.length; i++) { let a = 0; for (let k = -rad; k <= rad; k++) { let j = i + k; if (j < 0) j = -j; if (j >= p.length) j = 2*p.length - 2 - j; a += ker[k + rad]*p[Math.min(p.length - 1, Math.max(0, j))]; } o[i] = a / sum; } return o; };
    const profile = (xa, xb) => { const p = new Float32Array(ph); for (let y = 0; y < ph; y++) { let a = 0; for (let x = xa; x < xb; x++) a += V[y*pw + x]; p[y] = a / (xb - xa); } return p; };
    const sig = Math.max(1, .02*h), kk = Math.max(2, int(.08*h));
    // Foam examples: left of the G, above the strongest step there. Only the pale pixels, since the strip may run past the glass.
    const cl0 = Math.max(0, L - int(.75*h)), cl1 = Math.max(1, L - int(.12*h)); if (cl1 - cl0 < 2) { out.why = 'no room left of the G'; return out; }
    const sm = smooth(profile(cl0, cl1), sig); let best = -1e9, bi = 0; for (let i = 0; i + kk < ph; i++) { const g = sm[i] - sm[i + kk]; if (g > best) { best = g; bi = i; } }
    if (best < 15) { out.why = 'no foam edge left of the G'; return out; }
    const stepRow = bi + int(.04*h), fa = Math.max(0, stepRow - int(.45*h)), fb = Math.max(1, stepRow - int(.12*h)), wFoam = [];
    for (let y = fa; y < fb; y++) for (let x = cl0; x < cl1; x++) { const i = y*pw + x; if (V[i] > mid) wFoam.push(warmAt(i)); }
    if (wFoam.length < 30) { out.why = 'no foam left of the G'; return out; }
    const wi = med(wInk), wf = med(wFoam), mad = (a, m) => 1.4826*med(a.map(v => Math.abs(v - m))), far = wf - wi;
    const separable = far > .07 && far > 2.2*Math.max(mad(wFoam, wf), mad(wInk, wi));
    const pale = i => V[i] > mid, inky = i => (wf - warmAt(i)) / (Math.abs(far) > 1e-6 ? far : 1e-6), isInk = i => separable && pale(i) && inky(i) > .5;
    // Fit a fade from pale (above) to dark (below): four numbers, by damped least squares.
    const fitEdge = (prof, guess) => { const n = prof.length; let lo = pct(prof, 8), hi = pct(prof, 92); if (!(hi - lo >= 18)) return null;
      let p = [guess, 2, lo, hi], lam = 1e-2; const model = (q, y) => { const e = Math.exp(Math.min(40, Math.max(-40, (y - q[0]) / Math.max(q[1], 1e-3)))); return q[2] + (q[3] - q[2]) / (1 + e); };
      const cost = q => { let c = 0; for (let y = 0; y < n; y++) { const d = model(q, y) - prof[y]; c += d*d; } return c; }; let c0 = cost(p);
      for (let it = 0; it < 60; it++) { const A = [[0,0,0,0],[0,0,0,0],[0,0,0,0],[0,0,0,0]], g = [0, 0, 0, 0], wq = Math.max(p[1], 1e-3);
        for (let y = 0; y < n; y++) { const t = Math.min(40, Math.max(-40, (y - p[0]) / wq)), e = Math.exp(t), s1 = 1 / (1 + e), ds = -e*s1*s1, amp = p[3] - p[2];
          const J = [amp*ds*(-1 / wq), amp*ds*(-t / wq), 1 - s1, s1], r = p[2] + amp*s1 - prof[y];
          for (let a = 0; a < 4; a++) { g[a] += J[a]*r; for (let b = 0; b < 4; b++) A[a][b] += J[a]*J[b]; } }
        const M = A.map((row, a) => row.map((v, b) => a === b ? v*(1 + lam) + 1e-9 : v)).map((row, a) => row.concat([-g[a]]));
        for (let c = 0; c < 4; c++) { let pv = c; for (let r2 = c + 1; r2 < 4; r2++) if (Math.abs(M[r2][c]) > Math.abs(M[pv][c])) pv = r2; [M[c], M[pv]] = [M[pv], M[c]]; if (Math.abs(M[c][c]) < 1e-12) continue;
          for (let r2 = 0; r2 < 4; r2++) if (r2 !== c) { const m2 = M[r2][c] / M[c][c]; for (let k2 = c; k2 <= 4; k2++) M[r2][k2] -= m2*M[c][k2]; } }
        const q = p.map((v, a) => v + (Math.abs(M[a][a]) < 1e-12 ? 0 : M[a][4] / M[a][a])), c1 = cost(q);
        if (c1 < c0) { const done = c0 - c1 < 1e-6*c0; p = q; c0 = c1; lam = Math.max(1e-7, lam / 3); if (done) break; } else { lam *= 4; if (lam > 1e8) break; } }
      const wd = Math.abs(p[1]); if (!(p[0] > 2 && p[0] < n - 3) || p[3] - p[2] < 18 || wd > n / 3) return null;
      return {half: p[0], foot: p[0] + wd*Math.log(.7 / .3), width: 4.394*wd, contrast: p[3] - p[2]}; };
    // The foam's edge, band by band. A candidate is every pale-over-dark step; it counts only if its pale side is foam, not ink.
    const edges = [], cw = Math.max(2, int(.04*h)), win = int(.55*h), frac = (xa, xb, ya, yb, test) => { let n = 0, t = 0; for (let y = Math.max(0, ya); y < Math.min(ph, yb); y++) for (let x = xa; x < xb; x++) { n++; if (test(y*pw + x)) t++; } return n ? t / n : 0; };
    for (let xa = Math.max(0, L - int(1.2*h)); xa < Math.min(pw - cw, R + int(1.0*h)); xa += cw) { const xb = xa + cw, pr = profile(xa, xb), s2 = smooth(pr, sig), n = ph - kk;
      for (let i = 1; i < n - 1; i++) { const g = s2[i] - s2[i + kk]; if (g < .35*(bright - dark) || g < s2[i - 1] - s2[i - 1 + kk] || g < s2[i + 1] - s2[i + 1 + kk]) continue;
        const rr = i + kk / 2, up0 = int(Math.max(0, rr - .14*h)), up1 = int(Math.max(1, rr - .03*h)), dn0 = int(rr + .03*h), dn1 = int(Math.min(ph, rr + .12*h)); if (dn1 <= dn0 || up1 <= up0) continue;
        const paleUp = frac(xa, xb, up0, up1, pale); if (paleUp < .8 || frac(xa, xb, dn0, dn1, pale) > .1) continue;
        const mx = (xa + xb) / 2;
        if (separable) { if (frac(xa, xb, up0, up1, isInk) / Math.max(paleUp, 1e-6) > .3) continue; } else if ((mx > L - .05*w && mx < R + .05*w) || mx > R) continue;
        const a = int(Math.max(2, rr - win)), bb = int(Math.min(ph - 2, rr + win)), e = fitEdge(pr.subarray(a, bb), rr - a);
        if (e && Math.abs(e.half + a - rr) < .12*h) edges.push({x: mx, half: e.half + a, foot: e.foot + a, width: e.width}); } }
    if (edges.length < 3) { out.why = 'foam edge seen in too few clean columns'; return out; }
    // The G's own layout below its lip: left stroke, hollow, stem.
    const bandA = T + int(.66*h), bandB = T + int(.86*h), runs = []; let prev = null;
    for (let x = L - 2; x < Math.min(pw, R + int(.45*h)); x++) { const on = frac(x, x + 1, bandA, bandB, pale) > .5; if (prev !== null && on === prev) runs[runs.length - 1][1] = x; else runs.push([x, x, on]); prev = on; }
    let at = -1; for (let k = 1; k + 1 < runs.length; k++) if (!runs[k][2] && runs[k - 1][2] && runs[k + 1][2] && runs[k][1] < R && (at < 0 || runs[k][1] - runs[k][0] > runs[at][1] - runs[at][0])) at = k;
    if (at < 0) { out.why = 'no stroke, hollow, stem layout'; return out; }
    const hollow = runs[at], stem = runs[at + 1], stw = stem[1] - stem[0] + 1, sx0 = stem[0] + int(.25*stw), sx1 = stem[1] - int(.25*stw) + 1;
    const lipX = (stem[0] + stem[1]) / 2;
    // The foam at the lip. A real foam edge is one smooth line across the glass, so one smooth curve is fitted through every
    // clean column near the G. Columns that sit well off that curve (lip ink taken for foam, a bubble, glare) are left out,
    // so a few bad columns beside the lip cannot pull the reading. The same curve is what gets drawn.
    const byLip = (p, q) => Math.abs(p.x - lipX) - Math.abs(q.x - lipX), span = edges.filter(p => Math.abs(p.x - lipX) < 1.6*h);
    const pts = span.length >= 4 ? span : edges.slice().sort(byLip).slice(0, Math.max(4, Math.min(edges.length, 10)));
    const smoothFit = key => { const xs = pts.map(p => (p.x - lipX) / h), ys = pts.map(p => p[key]), slopes = [];
      for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) if (Math.abs(xs[j] - xs[i]) > .05) slopes.push((ys[j] - ys[i]) / (xs[j] - xs[i]));
      // start from the middle slope of every pair of columns, which a minority of bad columns cannot move
      let c1 = slopes.length ? med(slopes) : 0, c0 = med(ys.map((y, i) => y - c1*xs[i])), c2 = 0, keep = xs.map(() => true);
      for (let pass = 0; pass < 3; pass++) { const r = ys.map((y, i) => y - (c0 + c1*xs[i] + c2*xs[i]*xs[i])), scale = Math.max(1.4826*med(r.map(Math.abs)), .008*h);
        keep = r.map(v => Math.abs(v) <= 2.5*scale); const idx = []; keep.forEach((k, i) => { if (k) idx.push(i); }); if (idx.length < 3) break;
        // a gentle bend is allowed only when there are plenty of columns on both sides of the lip to pin it down
        const deg = idx.length >= 8 && idx.some(i => xs[i] < -.15) && idx.some(i => xs[i] > .15) ? 2 : 1, m = deg + 1, A = Array.from({length: m}, () => new Float64Array(m + 1));
        for (const i of idx) { const pow = [1, xs[i], xs[i]*xs[i]]; for (let a2 = 0; a2 < m; a2++) { for (let b2 = 0; b2 < m; b2++) A[a2][b2] += pow[a2]*pow[b2]; A[a2][m] += pow[a2]*ys[i]; } }
        let solved = true; for (let c = 0; c < m && solved; c++) { let pv = c; for (let r2 = c + 1; r2 < m; r2++) if (Math.abs(A[r2][c]) > Math.abs(A[pv][c])) pv = r2; [A[c], A[pv]] = [A[pv], A[c]]; if (Math.abs(A[c][c]) < 1e-12) { solved = false; break; }
          for (let r2 = 0; r2 < m; r2++) if (r2 !== c) { const f = A[r2][c] / A[c][c]; for (let k2 = c; k2 <= m; k2++) A[r2][k2] -= f*A[c][k2]; } }
        if (!solved) break; c0 = A[0][m] / A[0][0]; c1 = A[1][m] / A[1][1]; c2 = deg === 2 ? A[2][m] / A[2][2] : 0; }
      return {at: c0, curve: x => { const t = (x - lipX) / h; return c0 + c1*t + c2*t*t; }, keep}; };
    const fit30 = smoothFit('foot'), fit50 = smoothFit('half'), near = pts.filter((p, i) => fit30.keep[i]).length >= 3 ? pts.filter((p, i) => fit30.keep[i]) : pts;
    const xLow = Math.min(...near.map(p => p.x), lipX - .3*h), xHigh = Math.max(...near.map(p => p.x), lipX + .3*h), drawn = [];
    for (let i = 0; i <= 24; i++) { const x = xLow + (xHigh - xLow)*i / 24; drawn.push([x, fit30.curve(x)]); }
    // The lip is the top end of the stem's ink. The print runs along the same slope as the foam's edge, so that slope is used here.
    const rowMean = (arr, xa, xb, y) => { const r2 = Math.max(0, Math.min(ph - 1, Math.round(y))); let a2 = 0; for (let x = xa; x < xb; x++) a2 += arr[r2*pw + x]; return a2 / Math.max(1, xb - xa); };
    const yb = T + int(.76*h), foamMid = fit50.curve(lipX), tilt = (fit50.curve(lipX + 1) - fit50.curve(lipX - 1)) / 2;
    let yy = yb; while (yy > 2 && rowMean(V, sx0, sx1, yy - 1) > mid) yy--;
    let lipTop = yy, how;
    if (yy > foamMid + .04*h) {
      // Dark drink shows above the stem's top, so the top is a plain bright-to-dark step along the stem.
      how = 'dark above'; const a2 = int(Math.max(0, lipTop - .12*h)), b2 = int(Math.min(ph, lipTop + .12*h)), pr = new Float32Array(Math.max(1, b2 - a2));
      for (let y = a2; y < b2; y++) pr[y - a2] = rowMean(V, sx0, sx1, y);
      const f = fitEdge(Float32Array.from(pr).reverse(), b2 - lipTop); if (f) lipTop = b2 - f.half;
    } else {
      // The stem runs up into the foam. Foam is as pale as ink, and just above the drink the foam's own colour is washed out in a thin
      // band, so neither brightness nor colour on its own shows where the ink stops (colour alone put the lip too high in exactly the
      // close splits this game is about). What does show it: where there is ink, the stem's columns look like this photo's ink and unlike
      // the bare columns beside them at the same height along the print. Each row is scored from 0 (same as the bare columns) to 1 (ink).
      const next = runs[at + 2], hw = hollow[1] - hollow[0] + 1, gw2 = next && !next[2] ? next[1] - next[0] + 1 : 0, useGap = gw2 >= 4;
      const nx0 = useGap ? next[0] + int(.2*gw2) : hollow[0] + int(.1*hw), nx1 = Math.max(nx0 + 1, useGap ? Math.min(next[0] + int(.8*gw2), next[0] + stw) : hollow[0] + int(.45*hw));
      const shift = tilt*((nx0 + nx1) / 2 - lipX), i0 = Math.max(int(fit30.curve(lipX) + .06*h), T + int(.6*h)), i1 = T + int(.86*h);
      const ink3 = [0, 1, 2].map(ch => { let a2 = 0, n = 0; for (let y = i0; y <= i1; y++) { a2 += rowMean(C[ch], sx0, sx1, y); n++; } return n ? a2 / n : 0; });
      const top = Math.max(1, T + int(.12*h)), n01 = new Float32Array(Math.max(1, yb - top + 1)), sure = new Uint8Array(n01.length);
      for (let y = top; y <= yb; y++) { let num = 0, den = 0; for (let ch = 0; ch < 3; ch++) { const S = rowMean(C[ch], sx0, sx1, y), N = rowMean(C[ch], nx0, nx1, y + shift); num += (S - N)*(ink3[ch] - N); den += (ink3[ch] - N)**2; }
        sure[y - top] = den >= 144 ? 1 : 0; n01[y - top] = den >= 144 ? Math.max(-.5, Math.min(1.5, num / den)) : 0; }
      const calm = smooth(n01, Math.max(1, .012*h)); let k = yb - top; while (k > 0 && calm[k - 1] > .5) k--; lipTop = top + k;
      let told = 0, rowsAbove = 0; for (let y = Math.max(top, lipTop - int(.1*h)); y < lipTop; y++) { rowsAbove++; told += sure[y - top]; }
      how = rowsAbove && told >= .6*rowsAbove ? 'by colour' : 'not seen';
      const a2 = int(Math.max(top, lipTop - .14*h)), b2 = int(Math.min(yb, lipTop + .14*h)), pr = new Float32Array(Math.max(1, b2 - a2)); for (let y = a2; y < b2; y++) pr[y - a2] = 100*n01[y - top];
      const f = fitEdge(Float32Array.from(pr).reverse(), b2 - lipTop); if (f) lipTop = b2 - f.half;
    }
    if (how === 'not seen' || !(lipTop > T + .2*h && lipTop < T + .8*h)) { out.why = 'lip not seen'; return out; }
    // The lip's underside: columns just left of the stem where ink hangs over the dark hollow.
    const unders = [];
    for (let xx = Math.max(hollow[0] + int((hollow[1] - hollow[0]) / 2), stem[0] - int(.9*stw)); xx < stem[0]; xx++) { let y2 = yb; if (pale(y2*pw + xx)) continue;
      while (y2 > 2 && !pale((y2 - 1)*pw + xx)) y2--; if (y2 > lipTop + .015*h && y2 < lipTop + .2*h) unders.push(y2); }
    const under = unders.length >= Math.max(2, int(.02*h)) ? med(unders) : null, thick = under !== null ? under - lipTop : .06*h, lipMid = lipTop + thick / 2;
    // The G's bottom from its own ink.
    let gBot = B; for (let y = Math.min(ph - 1, int(B + .2*h)); y > T + int(.5*h); y--) if (frac(Math.max(0, L - int(.1*w)), Math.min(pw, R + int(.1*w)), y, y + 1, pale) > .06) { gBot = y; break; }
    // The G's top: mask the whole letter, including the part over foam. Print over foam can be too faint for one cut-off across the
    // picture, yet it still stands apart from the foam right round it. So each pixel is compared with the average warmth and
    // brightness of its own neighbourhood, and the letter is grown as one connected shape from its certain ink below the foam.
    let gTop = T, traced = false;
    { const foamRough = edges.slice().sort((p, q) => Math.abs(p.x - lipX) - Math.abs(q.x - lipX))[0].half, xa = Math.max(0, L - int(.12*w)), xb = Math.min(pw, R + int(.12*w)), ya = Math.max(0, int(T - .35*h)), yb2 = Math.min(ph, int(gBot + 2));
      const rad = Math.max(2, int(.27*h)), W1 = pw + 1, IW = new Float64Array(W1*(ph + 1)), IV = new Float64Array(W1*(ph + 1));
      for (let y = 0; y < ph; y++) { let rw = 0, rv = 0; for (let x = 0; x < pw; x++) { const i = y*pw + x; rw += warmAt(i); rv += V[i]; IW[(y + 1)*W1 + x + 1] = IW[y*W1 + x + 1] + rw; IV[(y + 1)*W1 + x + 1] = IV[y*W1 + x + 1] + rv; } }
      const mean = (I, x, y) => { const a = Math.max(0, x - rad), b = Math.min(pw, x + rad + 1), c = Math.max(0, y - rad), d = Math.min(ph, y + rad + 1); return (I[d*W1 + b] - I[c*W1 + b] - I[d*W1 + a] + I[c*W1 + a]) / ((b - a)*(d - c)); };
      const dws = [], dvs = []; for (let y = fa; y < fb; y += 2) for (let x = cl0; x < cl1; x += 2) { const i = y*pw + x; dws.push(mean(IW, x, y) - warmAt(i)); dvs.push(Math.abs(V[i] - mean(IV, x, y))); }
      const nw = mad(dws, med(dws)) + 1e-4, nv = mad(dvs, med(dvs)) + .5, tw = Math.max(4*nw, .18*Math.max(far, .05)), tv = Math.max(5*nv, 14);
      const gw2 = xb - xa, gh2 = yb2 - ya, mask = new Uint8Array(gw2*gh2);
      for (let y = ya; y < yb2; y++) for (let x = xa; x < xb; x++) { const i = y*pw + x; if (!pale(i)) continue;
        if (y > foamRough + .03*h || isInk(i) || mean(IW, x, y) - warmAt(i) > tw || Math.abs(V[i] - mean(IV, x, y)) > tv) mask[(y - ya)*gw2 + (x - xa)] = 1; }
      const seen = new Uint8Array(gw2*gh2), stack = []; for (let y = T + int(.62*h); y < B - int(.04*h); y++) for (let x = L; x < R; x++) { const j = (y - ya)*gw2 + (x - xa); if (y >= ya && y < yb2 && mask[j] && !seen[j]) { seen[j] = 1; stack.push(j); } }
      const rowCount = new Int32Array(gh2);
      while (stack.length) { const j = stack.pop(), x = j % gw2, y = (j - x) / gw2; rowCount[y]++;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= gw2 || ny >= gh2) continue; const q = ny*gw2 + nx; if (mask[q] && !seen[q]) { seen[q] = 1; stack.push(q); } } }
      for (let y = 0; y < gh2; y++) if (rowCount[y] > .06*gw2) { const top = y + ya; if (top < foamRough - .12*h && Math.abs(top - T) < .3*h && gBot - top >= .92*(gBot - T)) { gTop = top; traced = true; } break; } }   // a trace that stops well short has lost the faint top strokes, and is not used
    const gH = gBot - gTop;
    const f50 = fit50.at, f30 = fit30.at, back = v => y0 + v / U;
    return {ok: true, how, whole: under !== null, separable, both: near.some(p => p.x < lipX) && near.some(p => p.x > lipX), columns: edges.length,
            gap30: (lipTop - f30) / gH*100, gap50: (lipTop - f50) / gH*100, fade: med(near.map(p => p.width)) / gH*100,
            lip: back(lipTop), lipMid: back(lipMid), lipX: x0 + lipX / U, foam: back(f50), foamFoot: back(f30), foamHalf: back(f50), top: back(gTop), traced, bottom: back(gBot), thick: thick / U,
            slope: tilt, edge: drawn.map(d => [x0 + d[0] / U, back(fit50.curve(d[0]))]), columnsUsed: near.length, raw: edges.map(e => [x0 + e.x / U, back(e.foot)]), stem: [x0 + stem[0] / U, x0 + (stem[1] + 1) / U]};
  }

  // ---- The glass first ---------------------------------------------------------------------------
  // The top of the dark drink is the plainest thing in any photo of a pint: a pale band sitting on a
  // long dark body, the same across many columns. Finding it first says where the glass is and how
  // big, so the search for the print always sees the glass at the same size, whatever the photo.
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

  // ---- Reading by the printed word ---------------------------------------------------------------
  // A picture made k times larger, smoothly (cubic). The print reader needs letters a few dozen pixels tall.
  function enlarge(rgba, w, h, k) {
    const W = Math.round(w*k), H = Math.round(h*k), mid = new Float32Array(W*h*3), out = new Uint8ClampedArray(W*H*4);
    const weights = t => { const t2 = t*t, t3 = t2*t; return [-.5*t3 + t2 - .5*t, 1.5*t3 - 2.5*t2 + 1, -1.5*t3 + 2*t2 + .5*t, .5*t3 - .5*t2]; };
    for (let i = 0; i < W; i++) { const fx = (i + .5)*w / W - .5, x0 = Math.floor(fx), wt = weights(fx - x0);
      for (let y = 0; y < h; y++) for (let c = 0; c < 3; c++) { let v = 0; for (let n = 0; n < 4; n++) v += wt[n]*rgba[4*(y*w + Math.max(0, Math.min(w - 1, x0 - 1 + n))) + c]; mid[3*(y*W + i) + c] = v; } }
    for (let j = 0; j < H; j++) { const fy = (j + .5)*h / H - .5, y0 = Math.floor(fy), wt = weights(fy - y0);
      for (let i = 0; i < W; i++) { for (let c = 0; c < 3; c++) { let v = 0; for (let n = 0; n < 4; n++) v += wt[n]*mid[3*(Math.max(0, Math.min(h - 1, y0 - 1 + n))*W + i) + c]; out[4*(j*W + i) + c] = v; } out[4*(j*W + i) + 3] = 255; } }
    return {data: out, w: W, h: H};
  }
  // The first letter's box, given the row of print the reader found and roughly where its first letter is.
  // Print is thin pale strokes, on foam and on drink alike, so the letters are cut out as strokes: every pixel
  // that stands clear of whatever a letter-sized window can cover, judged against the strokes right beside it.
  // That keeps the part of a G that sits on foam, which a plain bright/dark cut-off loses.
  function letterBox(rgba, w, h, word, reader) {
    const Hb = word.b - word.t, p = word.pitch, clampX = v => Math.max(0, Math.min(w, Math.round(v))), clampY = v => Math.max(0, Math.min(h, Math.round(v)));
    const X0 = clampX(word.l - .8*Hb), X1 = clampX(word.r + .3*Hb), Y0 = clampY(word.t - .7*Hb), Y1 = clampY(word.b + .7*Hb), rw = X1 - X0, rh = Y1 - Y0;
    const loose = () => ({l: word.g - .42*p, r: word.g + .42*p, t: word.t + .1*Hb, b: word.b - .1*Hb, how: 'G placed from the word, not cut out', placed: true, hidden: 0, ink: null});
    if (rw < 8 || rh < 8) return loose();
    // Two pictures of the same patch. Brightness shows print against dark drink. "Cool brightness" (blue, less three times
    // any excess of red over blue) shows white print against foam, which is warm: there the print can be no brighter than
    // the foam, only less cream. A pixel is ink if it is a stroke in either picture.
    const odd = v => Math.max(5, Math.round(v)) | 1, calm = Math.max(1, Math.round(.025*Hb)), ink = new Uint8Array(rw*rh);
    for (const cool of [false, true]) {
      const g = new Float32Array(rw*rh); for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) { const k = 4*((Y0 + y)*w + X0 + x); g[y*rw + x] = cool ? Math.max(0, rgba[k + 2] - 3*Math.max(0, rgba[k] - rgba[k + 2])) : .299*rgba[k] + .587*rgba[k + 1] + .114*rgba[k + 2]; }
      // Pixel grain is calmed first (a small average, far narrower than a stroke), so grainy foam is not taken for ink.
      for (let pass = 0; pass < 2; pass++) { const tmp = Float32Array.from(g);
        for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) { let sum = 0, n = 0; for (let d = -calm; d <= calm; d++) { const xx = x + d; if (xx >= 0 && xx < rw) { sum += tmp[y*rw + xx]; n++; } } g[y*rw + x] = sum / n; }
        const tmp2 = Float32Array.from(g); for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) { let sum = 0, n = 0; for (let d = -calm; d <= calm; d++) { const yy = y + d; if (yy >= 0 && yy < rh) { sum += tmp2[yy*rw + x]; n++; } } g[y*rw + x] = sum / n; } }
      const t = reader.strokes(g, rw, rh, odd(.6*Hb)), beside = reader.slide(t, rw, rh, odd(.35*Hb), true);
      const sorted = Float32Array.from(t).sort(), floor = (cool ? .2 : .1)*sorted[Math.floor(.98*(sorted.length - 1))];
      for (let i = 0; i < ink.length; i++) if (t[i] >= .45*beside[i] && t[i] >= floor) ink[i] = 1; }
    // pieces of ink, then letters: pieces stacked over one another are one letter (a G cut in two by the foam's edge)
    const label = new Int32Array(rw*rh), stack = new Int32Array(rw*rh), pieces = [];
    for (let s = 0; s < rw*rh; s++) { if (!ink[s] || label[s]) continue; let top = 0, n = 0, l = rw, r = 0, tt = rh, b = 0; stack[top++] = s; label[s] = 1;
      while (top) { const i = stack[--top], x = i % rw, y = (i / rw) | 0; n++; if (x < l) l = x; if (x > r) r = x; if (y < tt) tt = y; if (y > b) b = y;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const nx = x + dx, ny = y + dy; if (nx < 0 || ny < 0 || nx >= rw || ny >= rh) continue; const j = ny*rw + nx; if (ink[j] && !label[j]) { label[j] = 1; stack[top++] = j; } } }
      pieces.push({l, r, t: tt, b, n}); }
    // Letters: tall pieces of ink standing in the word's row. Specks, the foam's own edge and anything mostly outside the row are not letters.
    const count = Math.max(3, word.text.replace(/[^A-Za-z0-9]/g, '').length), pitch = Math.max(p, (word.r - word.l) / count), wt = word.t - Y0, wb = word.b - Y0;
    const letters = pieces.filter(c => { const ch = c.b - c.t + 1, inRow = Math.min(c.b, wb) - Math.max(c.t, wt) + 1; return ch >= .4*Hb && ch <= 2.2*Hb && inRow >= .5*ch && c.b >= wb - .6*Hb && c.b <= wb + .3*Hb && c.n >= .08*ch*(c.r - c.l + 1); }).sort((a, b) => a.l - b.l);
    // The first letter: the leftmost letter that starts about where the reader put the start of the word.
    // It is as wide as a letter, and the next letter follows it closely; a stray patch of ink beside the word is neither.
    const gx = word.g - X0, first = letters.find(c => { const wide = c.r - c.l + 1; if (c.l < gx - 1.7*pitch || c.l > gx + .3*pitch || wide < .6*pitch) return false;
      return wide > 1.45*pitch || letters.some(o => o !== c && o.l > c.l + .5*wide && o.l <= c.r + .6*pitch); });
    if (!first) return {...loose(), ink: {data: ink, w: rw, h: rh, x: X0, y: Y0}};
    // Letters that run together are cut at the emptiest column where the first letter should end.
    let c = first;
    if (c.r - c.l + 1 > 1.45*pitch) { let at = -1, least = Infinity;
      for (let x = Math.round(c.l + .6*pitch); x <= Math.min(c.r, c.l + 1.4*pitch); x++) { let n = 0; for (let y = c.t; y <= c.b; y++) n += ink[y*rw + x]; if (n < least) { least = n; at = x; } }
      let tt = c.b, bb = c.t; for (let y = c.t; y <= c.b; y++) for (let x = c.l; x < at; x++) if (ink[y*rw + x]) { if (y < tt) tt = y; if (y > bb) bb = y; }
      c = at > 0 && bb > tt ? {l: c.l, r: at - 1, t: tt, b: bb, joined: true} : c; }
    // A letter cut by the foam's edge shows as a strong lower part and a fainter upper part, with the edge between them
    // lost. Follow each letter's ink upward from its lower part, across a short break, to where the ink really ends.
    const climb = c => { const wide = c.r - c.l + 1, need = Math.max(2, .08*wide), reach = Math.max(0, Math.round(c.b - 1.45*wide)); let top = c.t, miss = 0;
      for (let y = c.t - 1; y >= reach; y--) { let n = 0; for (let x = c.l; x <= c.r; x++) n += ink[y*rw + x]; if (n >= need) { top = y; miss = 0; } else if (++miss > .14*wide) break; }
      return top; };
    const gTop = climb(c), own = c.b - gTop + 1;
    const others = letters.filter(o => o !== first && o.r - o.l + 1 <= 1.45*pitch && o.r - o.l + 1 >= .5*pitch).map(o => o.b - climb(o) + 1).sort((a, b) => a - b), tall = others.length ? others[others.length >> 1] : 0;
    // The letters of a word share a height. A G that comes out much shorter than the rest has its top hidden, and one much taller ran into something that is not print.
    let top = gTop, hidden = 0;
    if (tall && (own < .85*tall || own > 1.3*tall)) { top = c.b - tall + 1; hidden = own < tall ? 1 - own / tall : 0; }
    return {l: X0 + c.l, r: X0 + c.r + 1, t: Y0 + top, b: Y0 + c.b + 1, how: top !== gTop ? 'G cut out, its height taken from the other letters' : c.joined ? 'G cut free of the next letter' : 'G cut out whole', hidden, tall, ink: {data: ink, w: rw, h: rh, x: X0, y: Y0}};
  }
  // Read one region of a photo by its printed word. The trained reader says where the word and its first letter
  // are; the first letter is cut out as strokes; the careful measurer and the foam line then measure as before.
  async function readWord(source, region, reader) {
    const rw = region.x1 - region.x0, rh = region.y1 - region.y0, f = Math.min(1, 960 / rw), nw = Math.max(8, Math.round(rw*f)), nh = Math.max(8, Math.round(rh*f));
    const nat = source.render(region.x0, region.y0, rw, rh, nw, nh), u = Math.max(1, Math.min(4, 800 / nw)), work = u > 1.05 ? enlarge(nat, nw, nh, u) : {data: nat, w: nw, h: nh}, k = work.w / nw;
    const word = await reader.find(work.data, work.w, work.h); if (!word.ok) return {lines: [], reason: 'no-word', detail: word.why};
    const box = letterBox(work.data, work.w, work.h, word, reader);
    if (readWord.debug) readWord.debug(work, word, box);
    let l = Math.round(box.l / k), r = Math.max(l + 5, Math.round(box.r / k) - 1), t = Math.round(box.t / k), b = Math.max(t + 9, Math.round(box.b / k) - 1), gh = b - t + 1;
    let m = {ok: true, l, r, t, b, h: gh, target: t + .54*gh, barX: l + .69*(r - l + 1), usual: true, similarity: word.sure, form: 'wordmark', hidden: box.hidden || 0, seen: false, row: word.letters, loose: 1, letters: [],
      word: {l: Math.round(word.l / k), r: Math.round(word.r / k), t: Math.round(word.t / k), b: Math.round(word.b / k)}}, letter = box.how;
    // The letter-shape matcher knows a G whose top is under foam, and how tall the whole letter is. Confined to the word the
    // reader found it has nothing else to mistake for a G, so its answer is used when it names the word's first letter.
    { const Hb = (word.b - word.t) / k, pitch = Math.max(word.pitch, (word.r - word.l) / Math.max(3, word.text.replace(/[^A-Za-z0-9]/g, '').length)) / k, start = box.ink && !box.placed ? box.l / k : word.g / k - .6*pitch;
      const area = {left: Math.max(1, Math.round(word.l / k - 1.2*pitch)), right: Math.min(nw - 2, Math.round(word.r / k + .4*pitch)), top: Math.max(1, Math.round(word.t / k - 1.1*Hb)), bottom: Math.min(nh - 2, Math.round(word.b / k + .35*Hb))};
      const options = {area, minH: Math.max(10, .3*Hb), maxH: 1.7*Hb, unit: Math.max(.5, .3*Hb / 12)}, gr = {data: gray(nat, nw*nh), w: nw, h: nh};
      let old = findMark(gr, {...options, gate: .6}); if (!old.ok || old.form !== 'wordmark') { const second = findMark(enhance(gr, Math.max(8, Math.round(.9*options.maxH))), {...options, gate: .66, whole: true}); if (second.ok && (second.form === 'wordmark' || !old.ok)) old = second; }
      if (old.ok && old.form === 'wordmark' && Math.abs(old.l - start) <= .7*pitch) { m = {...old, word: m.word}; l = m.l; r = m.r; t = m.t; b = m.b; gh = m.h; letter = 'G matched by its shape' + (m.hidden ? (m.seen ? ', top followed through the foam' : ', top under foam') : ''); } }
    const img = {data: value(nat, nw*nh), w: nw, h: nh}, line = foamLine(img, m), c = careful(nat, nw, nh, {l, t, r, b});
    const bx = v => v / f + region.x0, by = v => v / f + region.y0, arc = [];
    let bar, foam, x, gTop = t, gBot = b + 1, close, sigma, dots = [];
    if (line.ok) { const at = compare(m, line); x = at.x; bar = at.bar; foam = at.foam; sigma = line.sigma; dots = line.points.map(q => [bx(q.x), by(q.y)]); }
    const wide = c.ok && line.ok ? compare({...m, barX: c.lipX}, line) : null;
    if (c.ok && (!wide || Math.abs(c.lip - wide.bar) <= .35*gh && Math.abs(c.foam - wide.foam) <= Math.max(.6*gh, 8))) {
      x = c.lipX; bar = c.lip - .5; foam = c.foam; gBot = c.bottom; if (c.traced) gTop = c.top; close = {ok: true, how: c.how}; if (!line.ok) sigma = .03*gh;
      const e = c.edge.slice().sort((p, q) => p[0] - q[0]); for (let i = 0; i < e.length; i++) { const ys = [e[Math.max(0, i - 1)][1], e[i][1], e[Math.min(e.length - 1, i + 1)][1]].sort((p, q) => p - q); arc.push([bx(e[i][0]), by(ys[1])]); }
    } else if (line.ok) { close = {ok: false, reason: c.ok ? 'disagrees' : c.why}; const lift = foam - line.curve(x), a = Math.max(line.from - .5*gh, m.word.l - .8*gh), z = Math.min(line.to + .5*gh, m.word.r + .3*gh);
      for (let i = 0; i <= 24; i++) { const xx = a + (z - a)*i / 24; arc.push([bx(xx), by(line.curve(xx) + lift)]); }
    } else return {lines: [], reason: line.reason, detail: 'word ' + word.text + ', careful: ' + c.why, read: word.text, row: word.letters, quality: word.sure, wordRight: bx(m.word.r), found: {l: bx(l), r: bx(r + 1), t: by(t), b: by(b + 1)}}; // the word was read even though the foam was not: live play needs to know where the G is
    return {lines: [by(gTop), by(gBot), by(bar + .5), by(foam)], dip: 0, arc, barX: bx(x), measured: close.ok, barSeen: close.ok, close: close.ok ? close.how : close.reason, dots,
      wordRight: bx(m.word.r), sigma: Math.hypot(sigma, close.ok ? 0 : .03*gh, (m.seen ? .06 : .25)*m.hidden*gh*(close.ok ? 0 : 1)) / f, slope: line.ok ? line.slope : 0, form: 'wordmark', hidden: m.hidden, seen: !!m.seen, row: m.row, loose: 1, quality: word.sure,
      scale: f, centerX: bx((l + r) / 2), box: {l: bx(l), r: bx(r)}, lipSlope: close.ok ? c.slope : 0, check: c.ok ? {foot: +c.gap30.toFixed(1), half: +c.gap50.toFixed(1), fade: +c.fade.toFixed(1), slope: +c.slope.toFixed(3)} : null, finder: 'word', read: word.text, view: word.view, letter, glass: region.glass};
  }

  // Read a still: find the glass, then read inside a frame cut round the drink's top edge. A photo
  // with no clear glass, or a close-up that is already all glass, is read whole as before.
  async function readStill(source, cancelled = () => false, pause = () => Promise.resolve()) {
    // First by the printed word, with the trained reader. The older shape-by-shape search below is kept only for
    // when the reader cannot load or reads no word.
    const reader = typeof Wordmark !== 'undefined' ? Wordmark : typeof require === 'function' ? require('./wordmark.js') : null;
    let note = reader ? null : 'no reader on this page';
    if (reader && !readStill.old) {
      const regions = []; let glass0 = null; const k0 = 320 / Math.max(source.width, source.height), gw0 = Math.max(8, Math.round(source.width*k0)), gh0 = Math.max(8, Math.round(source.height*k0));
      try { glass0 = findGlass(source.render(0, 0, source.width, source.height, gw0, gh0), gw0, gh0); } catch (error) { glass0 = null; }
      if (glass0 && glass0.ok) { const left = Math.min(glass0.xl, glass0.arc.xc - glass0.arc.a), right = Math.max(glass0.xr, glass0.arc.xc + glass0.arc.a), wide = right - left;
        const x0 = Math.max(0, Math.floor((left - .18*wide) / k0)), x1 = Math.min(source.width, Math.ceil((right + .18*wide) / k0)), y0 = Math.max(0, Math.floor((glass0.ymid - .8*wide) / k0)), y1 = Math.min(source.height, Math.ceil((glass0.ymid + .75*wide) / k0));
        if (x1 - x0 >= 64 && y1 - y0 >= 64 && (x1 - x0)*(y1 - y0) < .8*source.width*source.height) regions.push({x0, x1, y0, y1, glass: true}); }
      regions.push({x0: 0, y0: 0, x1: source.width, y1: source.height, glass: false});
      for (const region of regions) { if (cancelled()) return null;
        let r = null; try { r = await readWord(source, region, reader); } catch (error) { note = 'reader error: ' + (error && error.message || error); break; }
        if (r.lines.length) return r; note = r.reason + (r.detail ? ' (' + r.detail + ')' : ''); await pause(); }
    }
    const old = await readOld(source, cancelled, pause); if (old) { old.finder = 'shapes'; old.note = note; }
    return old;
  }
  async function readOld(source, cancelled = () => false, pause = () => Promise.resolve()) {
    const k = 320 / Math.max(source.width, source.height), gw = Math.max(8, Math.round(source.width*k)), gh = Math.max(8, Math.round(source.height*k));
    let glass = null; try { glass = findGlass(source.render(0, 0, source.width, source.height, gw, gh), gw, gh); } catch (error) { glass = null; }
    if (glass && glass.ok) {
      const left = Math.min(glass.xl, glass.arc.xc - glass.arc.a), right = Math.max(glass.xr, glass.arc.xc + glass.arc.a), wide = right - left;
      const x0 = Math.max(0, Math.floor((left - .18*wide) / k)), x1 = Math.min(source.width, Math.ceil((right + .18*wide) / k));
      const y0 = Math.max(0, Math.floor((glass.ymid - .8*wide) / k)), y1 = Math.min(source.height, Math.ceil((glass.ymid + .75*wide) / k));
      if (x1 - x0 >= 64 && y1 - y0 >= 64 && (x1 - x0)*(y1 - y0) < .8*source.width*source.height) {
        // A large photo's frame is always presented 960 wide, so the print is searched at the same size whatever the phone's resolution. A small photo is not enlarged.
        const f = Math.min(1, 960 / (x1 - x0)), inner = {width: Math.round((x1 - x0)*f), height: Math.max(64, Math.round((y1 - y0)*f)), render: (x, y, w, h, ow, oh) => source.render(x / f + x0, y / f + y0, w / f, h / f, ow, oh)};
        const r = await readWhole(inner, cancelled, pause); if (!r) return null;
        if (r.lines.length) { r.lines = r.lines.map(v => v / f + y0); r.box = {l: r.box.l / f + x0, r: r.box.r / f + x0}; r.centerX = r.centerX / f + x0; r.barX = r.barX / f + x0; if (r.wordRight) r.wordRight = r.wordRight / f + x0;
          r.arc = r.arc.map(p => [p[0] / f + x0, p[1] / f + y0]); r.dots = r.dots.map(p => [p[0] / f + x0, p[1] / f + y0]); r.sigma /= f; r.scale *= f; r.glass = true;
          // A reading the careful measurer could not confirm is checked against a second look at the whole photo, and the confirmed one wins.
          if (r.measured) return r;
          const whole = await readWhole(source, cancelled, pause); if (!whole) return null;
          return whole.lines.length && whole.measured ? whole : r; }
      }
    }
    return readWhole(source, cancelled, pause);
  }
  async function readWhole(source, cancelled = () => false, pause = () => Promise.resolve()) {
    const long = Math.max(source.width, source.height), candidates = [];
    const sizes = [320, 640, 1280].filter((size, i) => i === 0 || long > .65*size).map(size => Math.min(size, long));
    let reason = 'no-letter';
    const order = ['no-letter', 'too-small', 'not-g', 'too-few-columns', 'low-contrast', 'no-liquid', 'no-foam-edge'];
    const note = r => { if (order.indexOf(r) > order.indexOf(reason)) reason = r; };
    const look = (rgba, w, h, options, gates) => {
      const g = {data: gray(rgba, w*h), w, h};
      let mark = findMark(g, {...options, gate: gates[0]});
      if (!mark.ok) { const second = findMark(enhance(g, Math.max(8, Math.round(.9*(options.maxH || 20)))), {...options, gate: gates[1], whole: true}); if (second.ok) mark = second; }
      if (!mark.ok) { note(mark.reason); return null; }
      const img = {data: value(rgba, w*h), w, h}, line = foamLine(img, mark);
      if (!line.ok) note(line.reason);
      return {mark, line, img, rgba};
    };
    for (const size of sizes) {
      if (cancelled()) return null;
      const scale = size / long, w = Math.max(8, Math.round(source.width*scale)), h = Math.max(8, Math.round(source.height*scale));
      const found = look(source.render(0, 0, source.width, source.height, w, h), w, h,
        {area: {left: 1, right: w - 2, top: 1, bottom: h - 2}, minH: 12, maxH: Math.min(99, .4*h), unit: 1}, [.69, .73]);
      if (found) candidates.push({...found, scale});
      await pause();
    }
    if (cancelled()) return null;
    const complete = candidates.filter(c => c.line.ok).sort((a, b) => b.mark.similarity - a.mark.similarity || b.scale - a.scale);
    if (!complete.length) return {lines: [], reason};
    // Each candidate is checked by the careful measurer: a real G has a stroke, a hollow and a stem, ink that differs from the foam,
    // and a foam edge beside it. A candidate that passes is preferred over one that merely looks like a G.
    for (const c of complete) if (c.rgba && c.check === undefined) { c.check = careful(c.rgba, c.img.w, c.img.h, {l: c.mark.l, t: c.mark.t, r: c.mark.r, b: c.mark.b}); }
    complete.sort((a, b) => ((b.check && b.check.ok) ? 1 : 0) - ((a.check && a.check.ok) ? 1 : 0) || b.mark.similarity - a.mark.similarity || b.scale - a.scale);
    const first = complete[0], toSource = (c, v) => v / c.scale;
    const height = first.mark.h / first.scale;
    // Two equally good marks in different places: refuse rather than guess which is the glass.
    const rival = complete.slice(1).some(c => first.mark.similarity - c.mark.similarity < .04 &&
      Math.hypot(toSource(c, c.mark.l + c.mark.r) / 2 - toSource(first, first.mark.l + first.mark.r) / 2,
                 toSource(c, c.mark.b) - toSource(first, first.mark.b)) > 1.5*height);
    let best = first, ox = 0, oy = 0;
    // Re-measure around the G at the photo's own resolution. Only a very large G is shrunk, to
    // about 240 px tall, which is already finer than the foam edge itself.
    const finest = Math.min(1, 240 / height);
    // Blur or grain can defeat the finest view; step down gently rather than fall all the way
    // back to the small search picture.
    for (const detail of [finest, .66*finest, .44*finest]) {
      if (detail <= first.scale*1.15) break;
      const m = first.mark, s = first.scale, box = m.word || m, reach = m.h;
      const x = Math.max(0, Math.floor((Math.min(box.l, (m.l + m.r)/2 - 2.2*reach) - .6*reach) / s));
      const x2 = Math.min(source.width, Math.ceil((Math.max(box.r, (m.l + m.r)/2 + 2.2*reach) + .6*reach) / s));
      // The close look reaches up to wherever the foam was seen, however far above the G that is.
      const y = Math.max(0, Math.floor((Math.min(m.t - 3.3*reach, first.line.bottom - 1.5*reach)) / s)), y2 = Math.min(source.height, Math.ceil((m.b + 2.9*reach) / s));
      const w = Math.round((x2 - x)*detail), h = Math.round((y2 - y)*detail), grow = .4*reach;
      const expect = v => v / s * detail;
      const area = {left: Math.max(1, Math.round(expect(box.l - grow) - x*detail)), right: Math.min(w - 2, Math.round(expect(box.r + grow) - x*detail)),
                    top: Math.max(1, Math.round(expect(box.t - grow) - y*detail)), bottom: Math.min(h - 2, Math.round(expect(box.b + grow) - y*detail))};
      const pixels = source.render(x, y, x2 - x, y2 - y, w, h);
      let found = look(pixels, w, h, {area, minH: .75*(1 - (m.hidden || 0))*expect(m.h), maxH: 1.3*expect(m.h), unit: detail / s}, [.6, .66]); // foam may hide part of the G
      // Blur can hide the letter shapes at full size while the foam edge is still plain. Then keep
      // the G where the smaller view found it and read the foam line at full size.
      if (!found) {
        const img = {data: value(pixels, w*h), w, h}, placed = place(m, detail / s, -x*detail, -y*detail), line = foamLine(img, placed);
        if (line.ok) found = {mark: placed, line, img, rgba: pixels};
      }
      if (found && found.line.ok && Math.abs((found.mark.target + y*detail) / detail - m.target / s) < .3*height) { best = {...found, scale: detail}; ox = x; oy = y; break; }
      await pause();
      if (cancelled()) return null;
    }
    const back = v => v / best.scale + oy; let m = best.mark;
    // A scattered foam fit means the line was not really seen. Refuse rather than report it.
    if (best.line.sigma > .04*m.h) return {lines: [], reason: 'unclear'};
    // A G only a dozen pixels tall cannot be told from stray texture, or measured to any use.
    if (m.h < 16) return {lines: [], reason: 'too-small'};
    // lines[3] is the meniscus bottom carried back along the print's curve to the G, so the gap
    // lines[2] - lines[3] compares like with like. Add dip to both to draw them where they were read.
    const at = compare(m, best.line), arc = []; let gTop = m.t, close = null;
    // The measuring itself is done close in, from the G's own stem and the bare glass beside it. The wider reading above stands in only where that fails.
    let gBot = m.b + 1;
    if (best.img) { // the careful measurer decides the lip and the foam; the wider reading above stands in only where it cannot
      let c = careful(best.rgba, best.img.w, best.img.h, {l: m.l, t: m.t, r: m.r, b: m.b});
      // If the close look cannot be measured but the search picture could, the search picture's measurement is used.
      if (!c.ok && best !== first && first.check && first.check.ok) { best = first; ox = 0; oy = 0; m = best.mark; c = first.check; const again = compare(m, best.line); at.x = again.x; at.bar = again.bar; at.foam = again.foam; at.slope = again.slope; gTop = m.t; gBot = m.b + 1; }
      const wide = c.ok ? compare({...m, barX: c.lipX}, best.line) : null;
      if (c.ok && Math.abs(c.lip - wide.bar) <= .35*m.h && Math.abs(c.foam - wide.foam) <= Math.max(.6*m.h, 8)) { at.x = c.lipX; at.bar = c.lip - .5; at.foam = c.foam; gBot = c.bottom; if (c.traced) gTop = c.top; close = {ok: true, how: c.how, edge: c.edge}; }
      else close = {ok: false, reason: c.ok ? 'disagrees' : c.why}; }
    const lift = at.foam - best.line.curve(at.x);
    // The foam's curve as it was fitted, for drawing: across the print, and no further than it was seen.
    const reach = m.word || m, x0 = Math.max(best.line.from - .5*m.h, reach.l - .8*m.h), x1 = Math.min(best.line.to + .5*m.h, reach.r + .3*m.h);
    if (close && close.ok && close.edge.length >= 3) { // draw the foam where it was actually measured: through the fitted edge in each clean column
      const e = close.edge.slice().sort((p, q) => p[0] - q[0]);
      for (let i = 0; i < e.length; i++) { const ys = [e[Math.max(0, i - 1)][1], e[i][1], e[Math.min(e.length - 1, i + 1)][1]].sort((p, q) => p - q); arc.push([e[i][0] / best.scale + ox, back(ys[1])]); }
    } else for (let i = 0; i <= 24; i++) { const x = x0 + (x1 - x0)*i / 24; arc.push([x / best.scale + ox, back(best.line.curve(x) + lift)]); }
    return {lines: [back(gTop), back(gBot), back(at.bar + .5), back(at.foam)], dip: 0, arc, barX: at.x / best.scale + ox, measured: !!(close && close.ok), barSeen: close && close.ok ? true : !m.usual, close: close && close.ok ? close.how : close ? close.reason : 'none', dots: best.line.points.map(p => [p.x / best.scale + ox, back(p.y)]),
            wordRight: m.word ? m.word.r / best.scale + ox : null, sigma: Math.hypot(best.line.sigma, (m.seen ? .06 : .25)*m.hidden*m.h, m.usual ? .03*m.h : 0) / best.scale, slope: best.line.slope,
            form: m.form, hidden: m.hidden, seen: m.seen, row: m.row, loose: m.loose, quality: m.similarity, scale: best.scale, centerX: ((m.l + m.r)/2) / best.scale + ox,
            box: {l: m.l / best.scale + ox, r: m.r / best.scale + ox}};
  }

  return {W, H, gray, value, difference, findMark, findG, foamLine, edge, track, place, dip, compare, local, careful, quality, median, enhance, still, readStill, readOld, readWord, letterBox, enlarge, inkMask};
})();
if (typeof module !== 'undefined') module.exports = Vision;
