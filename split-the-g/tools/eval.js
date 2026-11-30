// The scorecard. Run with: npm run eval            (add -- "what changed" to name the row)
// Every labelled photo is read as taken and again under mild changes a real camera would make
// (turned, smaller, blurred, darker, grainy, re-cropped). Each reading is judged against the
// labelled truth, never against another reading. A row is appended to SCORECARD.md.
const fs = require('node:fs'), path = require('node:path'), {execSync} = require('node:child_process');
const sharp = require('sharp'), Vision = require('../vision.js'), Truth = require('./truth.js');
const {findGlass} = require('./prototypes/glass.js');
const root = path.join(__dirname, '..'), labelDir = path.join(root, 'test', 'labels');
const where = name => [path.join(root, 'test', 'fixtures', 'real', name), path.join(root, 'art', name)].find(fs.existsSync);
const quick = process.argv.includes('--quick'), note = process.argv.slice(2).filter(a => !a.startsWith('--')).join(' ');

const raw = async image => { const {data, info} = await image.removeAlpha().ensureAlpha().raw().toBuffer({resolveWithObject: true}); return {data, w: info.width, h: info.height}; };
const from = p => sharp(p.data, {raw: {width: p.w, height: p.h, channels: 4}});
function seeded(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Mild changes. None of them alters the true gap, which is measured up the glass in G heights.
const turn = degrees => async p => { // turned, then trimmed so no blank corners are added
  const rad = Math.abs(degrees)*Math.PI / 180, big = await raw(from(p).rotate(degrees, {background: '#777'}));
  const mx = Math.ceil(p.h*Math.sin(rad)) + 1, my = Math.ceil(p.w*Math.sin(rad)) + 1;
  return raw(from(big).extract({left: mx, top: my, width: Math.max(8, big.w - 2*mx), height: Math.max(8, big.h - 2*my)}));
};
const size = k => p => raw(from(p).resize(Math.round(p.w*k), Math.round(p.h*k), {kernel: k < 1 ? 'lanczos3' : 'cubic'}));
const blur = share => (p, t) => raw(from(p).blur(Math.max(.3, share*t.height)));
const light = (gain, lift = 0) => p => raw(from(p).linear(gain, lift));
const cast = (r, g, b) => p => raw(from(p).recomb([[r, 0, 0], [0, g, 0], [0, 0, b]]));
const grain = sd => async p => { const random = seeded(p.w*31 + p.h), data = Buffer.from(p.data);
  for (let i = 0; i < data.length; i++) if ((i & 3) !== 3) { const n = (random() + random() + random() - 1.5)*2*sd; data[i] = Math.max(0, Math.min(255, data[i] + n)); }
  return {data, w: p.w, h: p.h}; };
const squeeze = quality => async p => raw(sharp(await from(p).jpeg({quality}).toBuffer()));
const crop = (l, t, r, b) => p => { const x = Math.round(l*p.w), y = Math.round(t*p.h); return raw(from(p).extract({left: x, top: y, width: Math.round(p.w*(1 - l - r)), height: Math.round(p.h*(1 - t - b))})); };
const CHANGES = [
  ['turned', 'turned 2° left', turn(-2)], ['turned', 'turned 2° right', turn(2)], ['turned', 'turned 5° left', turn(-5)], ['turned', 'turned 5° right', turn(5)],
  ['turned', 'turned 10° left', turn(-10)], ['turned', 'turned 10° right', turn(10)],
  ['size', '60% size', size(.6)], ['size', '80% size', size(.8)], ['size', '130% size', size(1.3)],
  ['blur', 'slight blur', blur(.03)], ['blur', 'more blur', blur(.07)],
  ['light', 'darker', light(.6)], ['light', 'brighter', light(1.3)], ['light', 'flat light', light(.6, 50)], ['light', 'harsh light', light(1.5, -50)],
  ['colour', 'warm light', cast(1.15, 1, .8)], ['colour', 'cool light', cast(.85, 1, 1.15)],
  ['grain', 'grainy', grain(10)], ['grain', 'heavy compression', squeeze(30)],
  ['framing', 'cropped tighter', crop(.06, .06, .06, .06)], ['framing', 'shifted left', crop(.1, .02, 0, .04)], ['framing', 'shifted up', crop(.02, .1, .03, 0)]
];

// The reader under test: the one the site runs.
async function read(p) {
  const r = await Vision.readStill(Vision.still(p.data, p.w, p.h));
  if (!r || !r.lines.length) return {ok: false, reason: r ? r.reason : 'cancelled'};
  const [top, bottom, bar, foam] = r.lines, height = bottom - top;
  return {ok: true, gap: (bar - foam)*100 / height, sigma: r.sigma*100 / height, top, bottom, bar, foam, height, x: r.barX === undefined ? r.centerX : r.barX, form: r.form};
}
// How a reading is judged. Labels have their own spread, so "wrong" needs a miss beyond 5% plus twice that spread.
const judge = (reading, truth) => { if (!reading.ok) return 'refused'; const miss = Math.abs(reading.gap - truth.gap);
  return miss <= 5 ? 'right' : miss <= 5 + 2*truth.sd ? 'unsure' : 'wrong'; };
const median = v => { const s = v.slice().sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN; };
const share = (n, of) => of ? Math.round(100*n / of) + '%' : '-', f1 = v => Number.isFinite(v) ? (v >= 0 ? '+' : '') + v.toFixed(1) : '-';

(async () => {
  const labels = fs.readdirSync(labelDir).filter(f => f.endsWith('.json')).map(f => JSON.parse(fs.readFileSync(path.join(labelDir, f), 'utf8')));
  const rows = [], stress = [], cups = []; let drafts = 0;
  for (const label of labels) {
    const file = where(label.photo), truth = Truth.truth(label);
    if (!file || !truth.ok) { console.log('skipped', label.photo, file ? truth.reason : '(photo not here)'); continue; }
    if (truth.draft) drafts++;
    const photo = await raw(sharp(file).rotate());
    // A label made on the original photo is scaled to the copy held here.
    if (label.size && Math.abs(label.size[0] - photo.w) > 1) { const k = photo.w / label.size[0], scale = p => [p[0]*k, p[1]*k];
      for (const key of Object.keys(label.g)) label.g[key] = scale(label.g[key]);
      for (const key of ['rim', 'fade', 'print', 'left', 'right', 'foamTop', 'mouth', 'base']) if (label[key]) label[key] = label[key].map(scale);
      label.noise = Math.max(.5, (label.noise || 2)*k); Object.assign(truth, Truth.truth(label)); }
    const reading = await read(photo), verdict = judge(reading, truth);
    const row = {photo: label.photo, truth: truth.gap, sd: truth.sd, verdict, reading, tags: label.tags || {}};
    if (reading.ok) { // stage by stage, in % of the true G height
      const d = truth.axis === 'sides' ? Math.tan(truth.lean*Math.PI / 180) : 0;
      const rimThere = truth.back(reading.x - d*reading.foam, truth.curve(reading.x - d*reading.foam))[1]; // the labelled rim where the reader looked
      row.stage = {height: (reading.height - truth.height)*100 / truth.height, bar: (reading.bar - truth.points.bar[1])*100 / truth.height,
                   rim: (reading.foam - rimThere)*100 / truth.height, place: (truth.points.rim[1] - rimThere)*100 / truth.height};
      row.honest = Math.abs(reading.gap - truth.gap) <= 2*Math.hypot(reading.sigma, truth.sd);
    }
    rows.push(row);
    // The cup prototype, where the sides were labelled.
    const cup = Truth.cup(label);
    if (cup) { const s = 320 / Math.max(photo.w, photo.h), w = Math.round(photo.w*s), h = Math.round(photo.h*s);
      const g = findGlass(Vision.still(photo.data, photo.w, photo.h).render(0, 0, photo.w, photo.h, w, h), w, h);
      cups.push(g.ok && g.arc ? {photo: label.photo, ok: true, centre: (g.arc.xc / s - cup.centre)*100 / cup.width, width: (2*g.arc.a / s - cup.width)*100 / cup.width, level: (g.arc.y0 + g.arc.b) / s - cup.y, cover: g.arc.cover} : {photo: label.photo, ok: false}); }
    if (!quick) for (const [family, name, change] of CHANGES) {
      let changed; try { changed = await change(photo, truth); } catch (error) { continue; }
      const r = await read(changed); stress.push({photo: label.photo, family, name, verdict: judge(r, truth), miss: r.ok ? r.gap - truth.gap : null, reason: r.reason});
    }
  }
  const out = [], say = line => { out.push(line); console.log(line); };
  say(`Photos with truth: ${rows.length}${drafts ? ` (${drafts} are drafts marked by eye on small copies)` : ''}`);
  say('');
  say('| Photo | True gap | Read | Miss | Verdict | G height | Bar | Foam | Place |');
  say('|---|---|---|---|---|---|---|---|---|');
  for (const r of rows) say(`| ${r.photo.replace(/\.\w+$/, '')} | ${r.truth.toFixed(1)} ±${r.sd.toFixed(1)} | ${r.reading.ok ? r.reading.gap.toFixed(1) + ' ±' + r.reading.sigma.toFixed(1) : 'refused: ' + r.reading.reason} | ${r.reading.ok ? f1(r.reading.gap - r.truth) : '-'} | ${r.verdict} | ${r.stage ? f1(r.stage.height) : '-'} | ${r.stage ? f1(r.stage.bar) : '-'} | ${r.stage ? f1(r.stage.rim) : '-'} | ${r.stage ? f1(r.stage.place) : '-'} |`);
  say('');
  say('Gap, miss and the stage columns are in % of the G\'s height. G height, Bar and Foam are the reader\'s errors in each part. Place is the error from reading the foam at the G\'s middle and not at the bar.');
  const count = (list, v) => list.filter(r => r.verdict === v).length, read1 = rows.filter(r => r.reading.ok);
  const summary = {photos: rows.length, drafts, read: read1.length, right: count(rows, 'right'), unsure: count(rows, 'unsure'), wrong: count(rows, 'wrong'), refused: count(rows, 'refused'),
    medianMiss: median(read1.map(r => Math.abs(r.reading.gap - r.truth))), honest: read1.filter(r => r.honest).length,
    stage: {height: median(read1.map(r => Math.abs(r.stage.height))), bar: median(read1.map(r => Math.abs(r.stage.bar))), rim: median(read1.map(r => Math.abs(r.stage.rim))), place: median(read1.map(r => Math.abs(r.stage.place)))}};
  say('');
  say(`As taken: read ${summary.read}/${rows.length}, right ${summary.right}, cannot tell from the label ${summary.unsure}, wrong ${summary.wrong}, refused ${summary.refused}. Typical miss ${summary.medianMiss.toFixed(1)}%. The stated ± covered the truth on ${summary.honest}/${summary.read}.`);
  say(`Typical error by part: G height ${summary.stage.height.toFixed(1)}%, bar ${summary.stage.bar.toFixed(1)}%, foam ${summary.stage.rim.toFixed(1)}%, place ${summary.stage.place.toFixed(1)}%.`);
  if (stress.length) {
    say(''); say('| Under mild changes | Cases | Read | Right | Cannot tell | Wrong | Refused |'); say('|---|---|---|---|---|---|---|');
    const families = [...new Set(stress.map(s => s.family))];
    for (const fam of families.concat(['all'])) { const list = fam === 'all' ? stress : stress.filter(s => s.family === fam), n = list.length;
      say(`| ${fam} | ${n} | ${share(n - count(list, 'refused'), n)} | ${share(count(list, 'right'), n)} | ${share(count(list, 'unsure'), n)} | ${share(count(list, 'wrong'), n)} | ${share(count(list, 'refused'), n)} |`); }
    const n = stress.length; summary.stress = {cases: n, read: (n - count(stress, 'refused')) / n, right: count(stress, 'right') / n, unsure: count(stress, 'unsure') / n, wrong: count(stress, 'wrong') / n};
    const per = rows.map(r => { const list = stress.filter(s => s.photo === r.photo); return `${r.photo.replace(/\.\w+$/, '')} ${count(list, 'right')}/${list.length}`; });
    say(''); say('Right under changes, per photo: ' + per.join(', ') + '.');
  }
  if (cups.length) { const found = cups.filter(c => c.ok);
    say(''); say('| Cup prototype | Centre off | Width off | Rim covered |'); say('|---|---|---|---|');
    for (const c of cups) say(`| ${c.photo.replace(/\.\w+$/, '')} | ${c.ok ? f1(c.centre) : 'not found'} | ${c.ok ? f1(c.width) : '-'} | ${c.ok ? Math.round(100*c.cover) + '%' : '-'} |`);
    summary.cup = {photos: cups.length, found: found.length, good: found.filter(c => Math.abs(c.centre) <= 5 && Math.abs(c.width) <= 10).length, centre: median(found.map(c => Math.abs(c.centre))), width: median(found.map(c => Math.abs(c.width)))};
    say(''); say(`Cup prototype: found ${summary.cup.found}/${cups.length}; centre within 5% and width within 10% of the glass on ${summary.cup.good}. Offsets are in % of the labelled glass width.`); }
  // One line of history per run.
  let commit = ''; try { commit = execSync('git rev-parse --short HEAD', {cwd: root}).toString().trim() + (execSync('git status --porcelain -- vision.js tools', {cwd: root}).toString().trim() ? '+' : ''); } catch { /* not a repository */ }
  fs.mkdirSync(path.join(root, 'test', 'scorecard'), {recursive: true});
  fs.writeFileSync(path.join(root, 'test', 'scorecard', 'latest.json'), JSON.stringify({at: new Date().toISOString(), commit, note, summary, rows: rows.map(r => ({photo: r.photo, truth: r.truth, sd: r.sd, verdict: r.verdict, gap: r.reading.gap, reason: r.reading.reason, stage: r.stage})), stress, cups}, null, 1));
  fs.writeFileSync(path.join(root, 'test', 'scorecard', 'latest.md'), out.join('\n') + '\n');
  if (!quick) { const card = path.join(root, 'SCORECARD.md'), pct = v => Math.round(100*v) + '%', s = summary;
    if (!fs.existsSync(card)) fs.writeFileSync(card, '# Scorecard\n\nOne row per run of `npm run eval`. "Right" is within 5% of the labelled truth; "wrong" is a score given that misses by more than 5% plus twice the label\'s own spread; "cannot tell" lies between. The full table of the latest run is in `test/scorecard/latest.md`.\n\n| When | Code | What changed | Photos | As taken: right / cannot tell / wrong / refused | Typical miss | Under changes: read | right | wrong | Cup found well |\n|---|---|---|---|---|---|---|---|---|---|\n');
    fs.appendFileSync(card, `| ${new Date().toISOString().slice(0, 10)} | ${commit} | ${note || '-'} | ${s.photos}${s.drafts ? ` (${s.drafts} draft)` : ''} | ${s.right} / ${s.unsure} / ${s.wrong} / ${s.refused} | ${s.medianMiss.toFixed(1)}% | ${s.stress ? pct(s.stress.read) : '-'} | ${s.stress ? pct(s.stress.right) : '-'} | ${s.stress ? pct(s.stress.wrong) : '-'} | ${s.cup ? s.cup.good + '/' + s.cup.photos : '-'} |\n`); }
})();
