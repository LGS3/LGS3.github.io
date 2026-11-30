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
  // The distance from the lip, the same above and below. Worked out in millimetres inside, shown as a percentage.
  // The millimetres are approximate: the camera measures the gap against the printed G, taken as glass.g mm tall, and
  // the glass is taken as glass.tall G-heights from base to rim (measured on a photo of a Guinness pint). They are
  // never shown. What is shown is that distance as a percentage of the glass's height. 0 is perfect.
  const glass = {g: 12, tall: 15.5};
  const away = turn => Math.abs(turn.percent) / 100 * glass.g;           // approximate mm from the lip
  const miss = turn => 100 * away(turn) / (glass.tall * glass.g);         // the same, as % of the glass
  const tolerance = (a, b) => Math.max(.5, Math.hypot(a.sigma || 0, b.sigma || 0)) / glass.tall;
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
    const score = points(turn), gap = Math.abs(turn.percent), way = turn.percent > 0 ? 'high' : 'low';
    const grade = score >= 95 ? 'Perfect split' : score >= 85 ? 'Great split' : score >= 70 ? 'Good split' : score >= 40 ? 'Wide split' : score >= 1 ? 'Barely split' : 'Missed the G';
    if (gap <= Math.max(DEAD_ON, band(turn))) return grade + ' · on the line';
    return grade + ' · ' + (score >= 70 ? 'a touch ' + way : 'too ' + way);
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
  // The score the players see: 100 minus that percentage. 100 is a perfect split, and the closest glass has the highest score.
  const big = turn => { if (!scored(turn)) return '–'; const m = miss(turn), v = 100 - m; // no floor: a line further away than the glass is tall goes below zero return m < .005 ? '100' : m < 1 ? v.toFixed(2) : v.toFixed(1); };
  const side = turn => !scored(turn) ? '' : turn.pixel && Math.abs(turn.percent) <= .5*turn.pixel || big(turn) === '100' ? 'on the line' : turn.percent > 0 ? 'above' : 'below';
  return {glass, miss, mm, big, side, median, combine, tolerance, rank, confidence, describe, scored, points, verdict, distance, USUAL_G_MM};
})();
if (typeof module !== 'undefined') module.exports = Scoring;
