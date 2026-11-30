// Scoring shared by the live game and the photo scorecard.
// A turn is {percent, sigma}: percent is the gap from the G's bar to the foam line in % of the
// G's height (positive = foam above the bar), sigma is how sure the reading is, in the same unit.
const Scoring = (() => {
  const median = values => { const s = Array.from(values).sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m-1] + s[m]) / 2) : NaN; };
  const scored = turn => Number.isFinite(turn.percent);
  // Fold the readings from one settle window into a single score with an honest spread.
  // Each reading: {percent, sigmaPx, h} where h is the G's height in the pixels measured.
  function combine(readings) {
    const percent = median(readings.map(r => r.percent));
    const wobble = 1.4826 * median(readings.map(r => Math.abs(r.percent - percent)));
    const fit = median(readings.map(r => r.sigmaPx * 100 / r.h));
    const grain = median(readings.map(r => 30 / r.h)); // about 0.3 px for the bar and line together
    return {percent, sigma: Math.hypot(wobble, fit, grain), frames: readings.length, pixel: median(readings.map(r => 100 / (r.px || r.h)))};
  }
  // Two gaps closer than this cannot be told apart by the camera.
  // How much room there is to miss in, in G-heights: from the lip up to the rim, and from the lip down to the base.
  const glass = {above: 6.5, below: 9};
  const room = turn => turn.percent > 0 ? glass.above : glass.below;
  // The miss as a percentage of that room. 0 is perfect, 100 is the rim or the base.
  const miss = turn => Math.min(100, Math.abs(turn.percent) / room(turn));
  const tolerance = (a, b) => Math.max(.5 / glass.below, Math.hypot((a.sigma || 0) / room(a), (b.sigma || 0) / room(b)));
  // Smallest miss first. Everyone the camera cannot separate from the best shares first place.
  function rank(turns) {
    const sorted = turns.slice().sort((a, b) => scored(a) && scored(b) ? miss(a) - miss(b) : scored(b) - scored(a));
    const best = sorted[0];
    return sorted.map((turn, index) => ({...turn, rank: best && scored(best) && scored(turn) && miss(turn) - miss(best) <= tolerance(best, turn) ? 1 : index + 1}));
  }
  const confidence = turn => !scored(turn) ? 'No reading' : turn.manual ? 'Marked by hand' : turn.estimated ? 'Estimated' : (turn.sigma ?? 0) <= 1.5 ? 'Clear read' : turn.sigma <= 4 ? 'Fair read' : 'Rough read';
  function describe(turn, heightMM) {
    if (!scored(turn)) return 'No reading';
    const gap = Math.abs(turn.percent), sigma = turn.sigma || 0;
    const digits = sigma >= 1 ? 0 : 1, side = gap <= Math.max(.5, sigma) ? 'on the bar' : turn.percent > 0 ? 'high' : 'low';
    let text = gap.toFixed(digits) + '% of G height' + (sigma ? ' ± ' + sigma.toFixed(sigma >= 1 ? 0 : 1) : '') + ' · ' + side;
    if (heightMM > 0) text += ' · ≈ ' + (gap / 100 * heightMM).toFixed(1) + ' mm';
    return text;
  }
  // The headline number. The bar has a thickness of its own, about a tenth of the G, so a foam
  // Only a line within half a percent of the lip's middle is a full 100. Beyond that, two points are lost
  // for each further 1% of the G's height, so a near-perfect split reads 97 to 99 and not a flat 100.
  const ON_BAR = .5, DEAD_ON = 1;
  // A photo cannot show a gap finer than about half of one of its own pixels. turn.pixel is how much of the G one photo pixel
  // spans, in %. A gap inside that half pixel is not a miss the photo can prove, so it costs nothing. On a sharp close picture
  // this changes nothing; on a small picture, where one pixel is several percent of the G, it stops false precision.
  const band = turn => Math.max(ON_BAR, .5*(turn.pixel || 0));
  const points = turn => scored(turn) ? Math.max(0, Math.round(100 - 2*Math.max(0, Math.abs(turn.percent) - band(turn)))) : null;
  function verdict(turn) {
    if (!scored(turn)) return 'No reading';
    const score = 100 - miss(turn), gap = Math.abs(turn.percent), way = turn.percent > 0 ? 'high' : 'low';
    const grade = score >= 99.5 ? 'Perfect split' : score >= 98.5 ? 'Great split' : score >= 97 ? 'Good split' : score >= 90 ? 'Wide split' : score >= 1 ? 'Barely split' : 'Missed the glass';
    if (gap <= Math.max(DEAD_ON, band(turn))) return grade + ' · on the line';
    return grade + ' · ' + (score >= 97 ? 'a touch ' + way : 'too ' + way);
  }
  // The second score: how far the foam's edge is from the lip in real millimetres. Unlike the points it never
  // runs out, so two bad splits can still be told apart. A Guinness pint's G is about 12 mm tall; a measured
  // height can be given instead.
  const USUAL_G_MM = 12;
  function distance(turn, heightMM) {
    if (!scored(turn)) return '';
    if (turn.pixel && Math.abs(turn.percent) <= .5*turn.pixel) return 'as close as this photo can show';
    const known = heightMM > 0, mm = Math.abs(turn.percent) / 100 * (known ? heightMM : USUAL_G_MM), way = turn.percent > 0 ? 'above' : 'below';
    const size = mm >= 10 ? (mm / 10).toFixed(1) + ' cm' : mm.toFixed(1) + ' mm';
    return (known ? '' : 'about ') + size + (mm < .05 ? ' from' : ' ' + way) + ' the lip';
  }
  const mm = (turn, heightMM) => scored(turn) ? Math.abs(turn.percent) / 100 * (heightMM > 0 ? heightMM : USUAL_G_MM) : null;
  // The score the players see. 100% is the foam line exactly on the top of the G's lip. A miss is counted against the room
  // there was to miss in: from the lip up to the rim for a line that is too high, from the lip down to the base for one
  // that is too low. So 0% means the line is at the rim or at the base. The room is given in G-heights; the starting
  // values were measured on a photo of a Guinness pint and can be changed in the options.
  const big = turn => { if (!scored(turn)) return '–'; const v = Math.max(0, 100 - miss(turn)); return v >= 99.95 ? '100' : v.toFixed(1); };
  const side = turn => !scored(turn) ? '' : turn.pixel && Math.abs(turn.percent) <= .5*turn.pixel || big(turn) === '100' ? 'on the line' : turn.percent > 0 ? 'above' : 'below';
  return {glass, miss, mm, big, side, median, combine, tolerance, rank, confidence, describe, scored, points, verdict, distance, USUAL_G_MM};
})();
if (typeof module !== 'undefined') module.exports = Scoring;
