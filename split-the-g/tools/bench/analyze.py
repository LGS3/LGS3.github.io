#!/usr/bin/env python3
"""A slow, careful measurer that is not part of the website. It is the ruler the website's reader is judged against.

Given a photo and a rough box round the G, it works on an enlarged cut-out and establishes, pixel by pixel:
  - which pixels are ink, foam or drink, from this photo's own examples of each;
  - the foam's edge in every column that carries no ink, by fitting the fade itself, so it reports where the
    edge is halfway (50%) and at its foot (30% above the drink), and how wide the fade is;
  - the G's lip: the top end of its stem, and the lip's underside where its tip hangs over dark drink;
  - the G's own top and bottom from the ink alone.
It then repeats the whole measurement on many slightly shifted, turned and noised copies. The spread of those
answers is what this photo can and cannot tell us at its resolution.

    python3 analyze.py                      # every labelled photo, table + evidence sheets
    python3 analyze.py photo.jpg l t r b    # one photo with a rough G box in photo pixels
"""
import sys, os, json, glob, math
import numpy as np, cv2
from scipy.optimize import curve_fit

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.environ.get('BENCH_OUT', os.path.join(ROOT, 'test', 'bench'))

def fade(y, y0, w, lo, hi):            # brightness down a column: pale above, dark below
    return lo + (hi - lo) / (1 + np.exp(np.clip((y - y0) / max(w, 1e-3), -40, 40)))

def fit_edge(profile, guess):
    """Fit the fade from pale to dark. Returns (y at halfway, y at the foot, 10-90% width, contrast) or None."""
    n = len(profile); y = np.arange(n, dtype=float); lo, hi = np.percentile(profile, 8), np.percentile(profile, 92)
    if hi - lo < 18: return None
    try:
        p, _ = curve_fit(fade, y, profile, p0=[guess, 2.0, lo, hi], maxfev=400)
    except Exception:
        return None
    y0, w, lo, hi = p; w = abs(w)
    if not (2 < y0 < n - 3) or hi - lo < 18 or w > n / 3: return None
    return y0, y0 + w*math.log(.7/.3), 4.394*w, hi - lo

def measure(img, box, U=None, want_sheet=False):
    """img: BGR photo. box: (l, t, r, b) rough G box in photo pixels. Returns a dict in photo pixels."""
    H, W = img.shape[:2]; l, t, r, b = box; gh = b - t; gw = r - l
    x0, x1 = int(max(0, l - 1.3*gh)), int(min(W, r + 1.1*gh)); y0, y1 = int(max(0, t - 1.3*gh)), int(min(H, b + .5*gh))
    U = U or float(np.clip(360 / gh, 1, 12))
    cut = cv2.resize(img[y0:y1, x0:x1], None, fx=U, fy=U, interpolation=cv2.INTER_CUBIC if U > 1 else cv2.INTER_AREA).astype(np.float32)
    ph, pw = cut.shape[:2]; V = cut.max(axis=2); P = lambda x, y: ((x - x0)*U, (y - y0)*U)       # photo -> cut-out
    L, T = P(l, t); R, B = P(r, b); L, T, R, B = int(L), int(T), int(R), int(B); h = B - T; w = R - L
    out = {'ok': False, 'scale': U, 'g_px': gh}
    # --- this photo's own drink, ink and foam ---
    lower = V[T + int(.6*h):B, L:R]; dark = float(np.percentile(lower, 10)); bright = float(np.percentile(lower, 92))
    if bright - dark < 25: out['why'] = 'no contrast in the lower G'; return out
    mid = (dark + bright) / 2
    ya, yb_ = T + int(.62*h), B - int(.04*h); inkseed = cut[ya:yb_, L:R][V[ya:yb_, L:R] > mid + .25*(bright - mid)] if yb_ > ya else None
    if inkseed is None or len(inkseed) < 30: out['why'] = 'no clear ink in the lower G'; return out
    ink_c = np.median(inkseed, axis=0)
    # foam examples: left of the G, above the strongest pale-to-dark step in those columns
    cl0, cl1 = max(0, L - int(.75*h)), max(1, L - int(.12*h)); strip = V[:, cl0:cl1].mean(axis=1); sm = cv2.GaussianBlur(strip.reshape(-1, 1), (1, 0), max(1, .02*h)).ravel()
    grad = sm[:-int(.08*h) or None][:len(sm) - int(.08*h)] - sm[int(.08*h):]; step = int(np.argmax(grad)) + int(.04*h)
    if grad.max() < 15: out['why'] = 'no foam edge left of the G'; return out
    fa, fb = max(0, step - int(.45*h)), max(1, step - int(.12*h)); foamseed = cut[fa:fb, cl0:cl1][V[fa:fb, cl0:cl1] > mid]     # only the pale pixels: the strip may run past the edge of the glass
    if len(foamseed) < 30: out['why'] = 'no foam left of the G'; return out
    foam_c = np.median(foamseed, axis=0)
    drink_c = np.median(cut[min(ph - 1, step + int(.15*h)):min(ph, step + int(.6*h)), cl0:cl1].reshape(-1, 3), axis=0)
    # Ink is neutral white or grey; foam is warm, and stays warm where it fades toward the dark drink, because the drink adds
    # almost no light of its own. So the test is warmth for its brightness, (red - blue) / brightest channel, which does not
    # move when the foam darkens. This photo's own ink and foam set the two ends of the scale.
    warm = lambda px: (px[..., 2] - px[..., 0]) / (px.max(axis=-1) + 8.0)          # pixels are B, G, R
    wi, wf = float(np.median(warm(inkseed))), float(np.median(warm(foamseed))); out['ink_vs_foam'] = wf - wi
    spread_f = float(1.4826*np.median(np.abs(warm(foamseed) - wf))); spread_i = float(1.4826*np.median(np.abs(warm(inkseed) - wi)))
    inky = (wf - warm(cut)) / (wf - wi if abs(wf - wi) > 1e-6 else 1e-6)             # 0 = this photo's foam, 1 = its ink
    pale = V > mid
    separable = (wf - wi) > .07 and (wf - wi) > 2.2*max(spread_f, spread_i); out['foam_spread'] = spread_f
    ink = pale & (inky > .5) if separable else pale & False
    # Print over foam can be too faint for one cut-off across the whole picture, yet it still stands apart from the foam right
    # round it. So each pixel is also compared with the usual warmth and brightness of its own neighbourhood (a wide median),
    # and anything that is clearly less warm or clearly brighter or darker than its surroundings counts as a stroke.
    k = int(.55*h) | 1; k = max(5, min(k, 255))
    w8 = np.clip((warm(cut) + .3) / 1.3*255, 0, 255).astype(np.uint8); v8 = np.clip(V, 0, 255).astype(np.uint8)
    dw = (cv2.medianBlur(w8, k).astype(np.float32) - w8) / 255*1.3; dv = np.abs(v8.astype(np.float32) - cv2.medianBlur(v8, k))
    fzone = (slice(fa, fb), slice(cl0, cl1)); nw = 1.4826*np.median(np.abs(dw[fzone] - np.median(dw[fzone]))) + 1e-4; nv = 1.4826*np.median(np.abs(dv[fzone] - np.median(dv[fzone]))) + .5
    stroke = pale & ((dw > max(4*nw, .18*max(wf - wi, .05))) | (dv > max(5*nv, 14)))
    stroke = cv2.morphologyEx(stroke.astype(np.uint8), cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (max(3, int(.03*h)) | 1,)*2)).astype(bool)
    ink = ink | stroke
    inkdark = pale.copy()                                              # below the foam, anything pale is ink
    # --- the foam edge, column by column, where there is no ink ---
    edges = []; cw = max(2, int(.04*h)); win = int(.55*h)
    def column_edge(xa, xb, near):
        a, bb = int(max(2, near - win)), int(min(ph - 2, near + win)); prof = V[a:bb, xa:xb].mean(axis=1)
        f = fit_edge(prof, near - a); return None if f is None else (f[0] + a, f[1] + a, f[2], f[3])
    # Every pale-over-dark step in a column band is a candidate. It is the foam's edge only if the pale side is foam and not ink,
    # and the dark side is drink. A letter's bottom is also pale over dark, but its pale side is ink.
    k = max(2, int(.08*h))
    for xa in range(max(0, L - int(1.2*h)), min(pw - cw, R + int(1.0*h)), cw):
        xb = xa + cw; sm_ = cv2.GaussianBlur(V[:, xa:xb].mean(axis=1).reshape(-1, 1), (1, 0), max(1, .02*h)).ravel(); g = sm_[:len(sm_) - k] - sm_[k:]
        for i in range(1, len(g) - 1):
            if g[i] < .35*(bright - dark) or g[i] < g[i-1] or g[i] < g[i+1]: continue
            rr = i + k/2; up0, up1 = int(max(0, rr - .14*h)), int(max(1, rr - .03*h)); dn0, dn1 = int(rr + .03*h), int(min(ph, rr + .12*h))
            if dn1 <= dn0 or up1 <= up0: continue
            pale_up = pale[up0:up1, xa:xb]; ink_up = (ink[up0:up1, xa:xb] & pale_up).sum() / max(1, pale_up.sum())
            if pale_up.mean() < .8 or pale[dn0:dn1, xa:xb].mean() > .1: continue
            if separable and ink_up > .3: continue
            if not separable and (L - .05*w < (xa + xb)/2 < R + .05*w or (xa + xb)/2 > R): continue      # without colour, trust only the bare glass left of the G
            e = column_edge(xa, xb, rr)
            if e and abs(e[0] - rr) < .12*h: edges.append(((xa + xb)/2, *e))
    if len(edges) < 3: out['why'] = 'foam edge seen in too few clean columns'; return out
    E = np.array(edges)
    # --- the G's stem and lip, from the ink ---
    band = slice(T + int(.66*h), T + int(.86*h)); cols = pale[band, L - 2:R + int(.3*h)].mean(axis=0) > .5
    runs = []; s0 = 0
    for i in range(1, len(cols) + 1):
        if i == len(cols) or cols[i] != cols[s0]: runs.append((s0 + L - 2, i - 1 + L - 2, bool(cols[s0]))); s0 = i
    cand = [k for k in range(1, len(runs) - 1) if not runs[k][2] and runs[k-1][2] and runs[k+1][2] and runs[k][1] < R]
    if not cand: out['why'] = 'no stroke, hollow, stem layout'; return out
    k = max(cand, key=lambda q: runs[q][1] - runs[q][0]); hollow, stem = runs[k], runs[k+1]; sw = stem[1] - stem[0] + 1
    sx0, sx1 = stem[0] + int(.25*sw), stem[1] - int(.25*sw) + 1
    stem_ink = (pale[:, sx0:sx1] & ((inky[:, sx0:sx1] > .5) if separable else True)).mean(axis=1) > .5
    yb = T + int(.76*h); yy = yb
    while yy > 2 and stem_ink[yy - 1]: yy -= 1
    lip_top = float(yy); foam_at_stem_rough = float(np.interp((sx0 + sx1)/2, E[:, 0], E[:, 1]))
    how = 'dark above' if V[max(0, yy - int(.03*h) - 1):yy, sx0:sx1].mean() < mid else ('by colour' if separable else 'not seen')
    if how == 'not seen' or not (T + .2*h < lip_top < T + .8*h): out['why'] = 'lip not seen'; out['lip_how'] = how; return out
    # sharpen the top by fitting the step itself along the stem
    a, bb = int(max(0, lip_top - .12*h)), int(min(ph, lip_top + .12*h))
    if how == 'dark above':
        f = fit_edge(V[a:bb, sx0:sx1].mean(axis=1)[::-1], bb - lip_top);  lip_top = bb - f[0] if f else lip_top
    else:
        prof = inky[a:bb, sx0:sx1].mean(axis=1); lo_, hi_ = np.percentile(prof, 10), np.percentile(prof, 90); f = fit_edge(((prof - lo_) / max(hi_ - lo_, 1e-6)*100)[::-1], bb - lip_top); lip_top = bb - f[0] if f else lip_top
    # underside: columns just left of the stem where ink hangs over the dark hollow
    unders = []
    for xx in range(max(hollow[0] + (hollow[1] - hollow[0])//2, stem[0] - int(.9*sw)), stem[0]):
        col = pale[:, xx]; y2 = yb
        if col[y2]: continue
        while y2 > 2 and not col[y2 - 1]: y2 -= 1
        if lip_top + .015*h < y2 < lip_top + .2*h: unders.append(y2)
    lip_under = float(np.median(unders)) if len(unders) >= max(2, int(.02*h)) else None
    thick = (lip_under - lip_top) if lip_under else .06*h; lip_mid = lip_top + thick/2; lip_x = (stem[0] + stem[1]) / 2
    # --- the G's own top and bottom ---
    allink = (ink | (pale & (np.arange(ph)[:, None] > foam_at_stem_rough + .03*h))).astype(np.uint8)
    allink[:, :max(0, L - int(.12*w))] = 0; allink[:, min(pw, R + int(.12*w)):] = 0; allink[:max(0, int(T - .35*h))] = 0
    allink = cv2.morphologyEx(allink, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (max(3, int(.05*h)) | 1,)*2))
    ncomp, comp = cv2.connectedComponents(allink); seedrows = slice(T + int(.62*h), B - int(.04*h)); keep = set(np.unique(comp[seedrows, L:R][pale[seedrows, L:R]])) - {0}
    gmask = np.isin(comp, list(keep)); out_mask = gmask
    rows = np.where(gmask[:, L - int(.1*w):R + int(.1*w)].mean(axis=1) > .06)[0]; rows = rows[(rows > T - .35*h) & (rows < B + .2*h)]
    g_top = float(rows.min()) if len(rows) else float(T); g_bot = float(rows.max()) if len(rows) else float(B)
    # Where the print over the foam is too faint to trace, the trace stops at the foam's edge. That is not the G's top: the box given is used, and the result says so.
    top_traced = bool(len(rows) and g_top < foam_at_stem_rough - .12*h and abs(g_top - T) < .3*h)
    if not top_traced: g_top = float(T)
    g_h = g_bot - g_top
    # --- the foam at the lip: a straight fit through the clean columns nearest the lip, on both sides where possible ---
    d = np.abs(E[:, 0] - lip_x); near = E[np.argsort(d)[:max(4, min(len(E), 10))]]; near = near[np.abs(near[:, 0] - lip_x) < 1.6*h] if (np.abs(near[:, 0] - lip_x) < 1.6*h).sum() >= 3 else near
    def at(colj):
        c = np.polyfit(near[:, 0] - lip_x, near[:, colj], 1 if len(near) < 6 else 2); res = near[:, colj] - np.polyval(c, near[:, 0] - lip_x)
        return float(c[-1]), float(np.std(res) / math.sqrt(len(near)))
    f50, se50 = at(1); f30, se30 = at(2); both = bool((near[:, 0] < lip_x).any() and (near[:, 0] > lip_x).any())
    out.update(ok=True, top_traced=top_traced, lip_how=how, lip_seen_whole=lip_under is not None, separable=bool(separable),
               gap50=(lip_top - f50)/g_h*100, gap30=(lip_top - f30)/g_h*100,     # the G's line is the top edge of the lip's ink fade_px=float(np.median(near[:, 3]))/U, fade_pct=float(np.median(near[:, 3]))/g_h*100,
               lip_thick_px=thick/U, lip_thick_pct=thick/g_h*100, g_height_px=g_h/U, foam_se_pct=se50/g_h*100, clean_columns=int(len(E)), both_sides=both,
               px_pct=100/ (g_h/U), lip_y=y0 + lip_top/U, lip_x=x0 + lip_x/U, foam50_y=y0 + f50/U, foam30_y=y0 + f30/U, g_top=y0 + g_top/U, g_bottom=y0 + g_bot/U)
    if want_sheet:
        sheet = np.clip(cut, 0, 255).astype(np.uint8).copy()
        sheet[ink] = (sheet[ink]*.6 + np.array([255, 180, 60])*.4).astype(np.uint8)                    # every stroke found, tinted light blue
        sheet[out_mask] = (sheet[out_mask]*.35 + np.array([255, 120, 0])*.65).astype(np.uint8)           # the G itself, as one connected letter, strong blue
        for x, e50, e30, wd, c in E: cv2.circle(sheet, (int(x), int(e50)), 3, (255, 0, 255), -1); cv2.circle(sheet, (int(x), int(e30)), 2, (0, 255, 255), -1)
        cv2.line(sheet, (int(lip_x - .5*w), int(lip_top)), (int(lip_x + .5*w), int(lip_top)), (255, 255, 255), 2)
        cv2.line(sheet, (int(lip_x - .3*w), int(lip_top)), (int(lip_x + .3*w), int(lip_top)), (0, 255, 0), 1)
        if lip_under: cv2.line(sheet, (int(lip_x - .3*w), int(lip_under)), (int(lip_x + .3*w), int(lip_under)), (0, 255, 0), 1)
        for yv in (g_top, g_bot): cv2.line(sheet, (L, int(yv)), (R, int(yv)), (0, 215, 255), 1)
        out['sheet'] = sheet
    return out

def study(img, box, tries=24, seed=7):
    """The measurement, then the same on many slightly disturbed copies: what this photo can tell us."""
    base = measure(img, box, want_sheet=True); rng = np.random.default_rng(seed); g50, g30 = [], []; H, W = img.shape[:2]; cx, cy = (box[0] + box[2])/2, (box[1] + box[3])/2
    for _ in range(tries):
        M = cv2.getRotationMatrix2D((cx, cy), float(rng.uniform(-1.5, 1.5)), float(rng.uniform(.94, 1.06))); M[:, 2] += rng.uniform(-.5, .5, 2)
        im = cv2.warpAffine(img, M, (W, H), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE).astype(np.float32)
        im = np.clip(im*rng.uniform(.85, 1.15) + rng.normal(0, 2.0, im.shape), 0, 255).astype(np.uint8)
        if rng.random() < .5: im = cv2.GaussianBlur(im, (0, 0), float(rng.uniform(.3, .8)))
        s = M[0, 0]; gh = (box[3] - box[1]); m = measure(im, (cx - (cx - box[0])*abs(s) - 1, cy - (cy - box[1])*abs(s) - 1, cx + (box[2] - cx)*abs(s) + 1, cy + (box[3] - cy)*abs(s) + 1))
        if m['ok']: g50.append(m['gap50']); g30.append(m['gap30'])
    base['tries'] = tries; base['held'] = len(g50)
    if g50: base.update(gap50_sd=float(np.std(g50)), gap30_sd=float(np.std(g30)), gap50_mid=float(np.median(g50)), gap30_mid=float(np.median(g30)), gap30_lo=float(np.percentile(g30, 10)), gap30_hi=float(np.percentile(g30, 90)))
    return base

def main():
    os.makedirs(OUT, exist_ok=True); rows = []
    if len(sys.argv) >= 6:
        jobs = [(sys.argv[1], tuple(float(v) for v in sys.argv[2:6]), os.path.basename(sys.argv[1]))]
    else:
        jobs = []
        for f in sorted(glob.glob(os.path.join(ROOT, 'test', 'labels', '*.json'))):
            lab = json.load(open(f)); g = lab['g']; p = [q for q in (os.path.join(ROOT, 'test', 'fixtures', 'real', lab['photo']), os.path.join(ROOT, 'art', lab['photo'])) if os.path.exists(q)]
            if p: jobs.append((p[0], (g['left'][0], g['top'][1], g['right'][0], g['bottom'][1]), lab['photo']))
        extra = os.path.join(ROOT, 'test', 'bench-boxes.json')
        if os.path.exists(extra):
            lab = json.load(open(extra)); g = lab['g']; q = os.path.join(ROOT, 'test', 'fixtures', 'real', lab['photo'])
            if os.path.exists(q): jobs.append((q, (g['left'][0], g['top'][1], g['right'][0], g['bottom'][1]), lab['photo']))
    for path, box, name in jobs:
        img = cv2.imread(path); r = study(img, box); sheet = r.pop('sheet', None); r['photo'] = name; rows.append(r)
        if sheet is not None: cv2.imwrite(os.path.join(OUT, os.path.splitext(name)[0] + '.png'), sheet)
    json.dump(rows, open(os.path.join(OUT, 'bench.json'), 'w'), indent=1)
    print('| Photo | G px | 1 px = | Gap, foot of fade | Gap, halfway | Fade width | Lip | Lip thick | Held |'); print('|---|---|---|---|---|---|---|---|---|')
    for r in rows:
        n = os.path.splitext(r['photo'])[0]
        if not r['ok']: print(f"| {n} | {r['g_px']:.0f} | - | no measurement: {r.get('why')} | | | | | |"); continue
        print(f"| {n} | {r['g_height_px']:.0f} | {r['px_pct']:.1f}% | {r['gap30']:+.1f} ±{r.get('gap30_sd', float('nan')):.1f} ({r.get('gap30_lo', float('nan')):+.0f} to {r.get('gap30_hi', float('nan')):+.0f}) | {r['gap50']:+.1f} ±{r.get('gap50_sd', float('nan')):.1f} | {r['fade_pct']:.0f}% of G | {r['lip_how']}{'' if r['lip_seen_whole'] else ', underside not seen'}{'' if r['top_traced'] else ', G top from box'} | {r['lip_thick_px']:.1f} px | {r['held']}/{r['tries']} |")

if __name__ == '__main__': main()
