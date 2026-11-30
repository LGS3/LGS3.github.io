// Read a still photo. All returned heights are in original image pixels.
const PhotoReader = (() => {
  const surface = document.createElement('canvas');
  const context = surface.getContext('2d', {willReadFrequently: true});

  // A screenshot can put clocks, network icons and search controls around a
  // photo. Only trim a panel when a shared background ends at a wide seam
  // and a textured image starts on the other side.
  function photoRows(img) {
    const width = 128;
    const height = Math.round(width * img.height / img.width);
    if (height < 64 || height > 768) return [0, img.height];
    const probe = document.createElement('canvas');
    probe.width = width;
    probe.height = height;
    const ctx = probe.getContext('2d', {willReadFrequently: true});
    ctx.drawImage(img, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    const flat = new Float32Array(height);
    const values = new Uint8Array(width);
    for (let y = 0; y < height; y++) {
      const first = 4 * width * y;
      const background = [];
      for (let c = 0; c < 3; c++) {
        for (let x = 0; x < width; x++) values[x] = data[first + 4*x + c];
        values.sort();
        background.push(values[width/2]);
      }
      let same = 0;
      for (let x = 0; x < width; x++) {
        const i = first + 4*x;
        if (Math.abs(data[i]-background[0]) < 14 &&
            Math.abs(data[i+1]-background[1]) < 14 &&
            Math.abs(data[i+2]-background[2]) < 14) same++;
      }
      flat[y] = same / width;
    }
    function trim(reverse) {
      const row = offset => reverse ? height - 1 - offset : offset;
      const sums = new Float32Array(height+1);
      for (let y = 0; y < height; y++) sums[y+1] = sums[y] + flat[row(y)];
      const mean = (a,b) => (sums[b] - sums[a]) / (b-a);
      let best = 0, cut = 0;
      for (let y = 6; y < height * .69 && y + 12 <= height; y++) {
        const before = mean(y-6, y), after = mean(y+2, y+12);
        if (mean(0,y) < .59 || before < .69 || after > .59) continue;
        let changed = 0;
        for (let x = 0; x < width; x++) {
          const a = 4*(row(y-3)*width+x), b = 4*(row(y+1)*width+x);
          if (Math.max(Math.abs(data[a]-data[b]), Math.abs(data[a+1]-data[b+1]),
                       Math.abs(data[a+2]-data[b+2])) > 24) changed++;
        }
        const seam = changed / width;
        const strength = seam + .3*(before-after);
        if (seam >= .52 && strength > best) {
          best = strength;
          cut = y + 2;
        }
      }
      return cut;
    }
    const top = trim(false), bottom = height - trim(true);
    if (bottom-top < height*.25) return [0, img.height];
    const toSource = y => Math.round(y*img.height/height);
    return [toSource(top), toSource(bottom)];
  }

  // Returns {lines:[gTop, gBottom, bar, foam], sigma, form, hidden, quality, scale} or {lines:[], reason}.
  async function read(img, cancelled = () => false) {
    if (cancelled()) return null;
    const [top, bottom] = photoRows(img);
    // Take the photo's own pixels once (capped at 3200 px on the long side, enough for a phone photo of a glass) and let the reader
    // do its own shrinking, so the result does not depend on how this browser scales pictures.
    const cap = Math.min(1, 3200 / Math.max(img.width, bottom - top));
    const width = Math.max(1, Math.round(img.width*cap)), height = Math.max(1, Math.round((bottom - top)*cap));
    surface.width = width; surface.height = height;
    context.imageSmoothingQuality = 'high';
    context.drawImage(img, 0, top, img.width, bottom - top, 0, 0, width, height);
    const source = Vision.still(context.getImageData(0, 0, width, height).data, width, height);
    const result = await Vision.readStill(source, cancelled, () => new Promise(resolve => setTimeout(resolve, 0)));
    if (result && result.lines.length) {
      result.lines = result.lines.map(row => row / cap + top);
      result.sigma /= cap; result.scale *= cap; result.dip = (result.dip || 0) / cap;
      result.box = {l: result.box.l / cap, r: result.box.r / cap}; if (result.wordRight) result.wordRight /= cap;
      if (result.arc) result.arc = result.arc.map(([x, y]) => [x / cap, y / cap + top]); if (result.barX) result.barX /= cap;
    }
    return result;
  }
  return {read, photoRows};
})();
