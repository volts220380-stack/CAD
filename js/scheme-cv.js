import { dilate, thinZS, traceSkeleton, joinPolylines, dpIdx } from './importer.js';
// Бесплатное распознавание схем и 3D-рендеров прямо в браузере (без ИИ):
// стены — по светлым «гребням» верхних граней и по контрастным краям,
// оборудование — поиск значков по образцу (нормированная корреляция).

const tick = () => new Promise((r) => setTimeout(r, 0));

export function grayOf(canvas) {
  const W = canvas.width, H = canvas.height;
  const d = canvas.getContext('2d').getImageData(0, 0, W, H).data;
  const g = new Float32Array(W * H);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = d[j] * 0.299 + d[j + 1] * 0.587 + d[j + 2] * 0.114;
  return { g, rgb: d, W, H };
}

// ---------- Стены ----------
// Гребень: пиксель светлее (или темнее) соседей по обе стороны поперёк линии.
function ridgeMasks(g, W, H, d, delta, dark) {
  const mh = new Uint8Array(W * H), mv = new Uint8Array(W * H);
  const s = dark ? -1 : 1;
  for (let y = d + 2; y < H - d - 2; y++) for (let x = d + 2; x < W - d - 2; x++) {
    const i = y * W + x, v = g[i] * s;
    // сравниваем с соседями на расстоянии d и d+2 по обе стороны (не со склоном самого гребня)
    const up = (g[i - d * W] + g[i - (d + 2) * W]) * 0.5 * s, dn = (g[i + d * W] + g[i + (d + 2) * W]) * 0.5 * s;
    const lf = (g[i - d] + g[i - d - 2]) * 0.5 * s, rt = (g[i + d] + g[i + d + 2]) * 0.5 * s;
    if (v - up > delta && v - dn > delta) mh[i] = 1;
    if (v - lf > delta && v - rt > delta) mv[i] = 1;
  }
  return { mh, mv };
}

// Перепады яркости (края) с подавлением немаксимумов поперёк линии
function edgeMasks(g, W, H, delta) {
  const eh = new Uint8Array(W * H), ev = new Uint8Array(W * H);
  const gy = new Float32Array(W * H), gx = new Float32Array(W * H);
  for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) {
    const i = y * W + x;
    gy[i] = Math.abs(g[i + 2 * W] + g[i + 2 * W - 1] + g[i + 2 * W + 1] - g[i - 2 * W] - g[i - 2 * W - 1] - g[i - 2 * W + 1]) / 3;
    gx[i] = Math.abs(g[i + 2] + g[i + 2 - W] + g[i + 2 + W] - g[i - 2] - g[i - 2 - W] - g[i - 2 + W]) / 3;
  }
  for (let y = 3; y < H - 3; y++) for (let x = 3; x < W - 3; x++) {
    const i = y * W + x;
    if (gy[i] > delta && gy[i] >= gy[i - W] && gy[i] > gy[i + W]) eh[i] = 1;
    if (gx[i] > delta && gx[i] >= gx[i - 1] && gx[i] > gx[i + 1]) ev[i] = 1;
  }
  return { eh, ev };
}

// Сшивка серий пикселей в линии с допуском на наклон (остаток перспективы)
function extractLines(mask, W, H, horiz, minLen, maxGap, maxThick) {
  const N = horiz ? H : W, L = horiz ? W : H;
  const at = horiz ? (r, c) => mask[r * W + c] : (r, c) => mask[c * W + r];
  let open = [];
  const done = [];
  for (let r = 0; r <= N; r++) {
    const runs = [];
    if (r < N) {
      let c = 0;
      while (c < L) {
        if (!at(r, c)) { c++; continue; }
        const s = c; let e = c, gap = 0;
        while (c < L && gap <= maxGap) { if (at(r, c)) { e = c; gap = 0; } else gap++; c++; }
        if (e - s + 1 >= minLen * 0.5) runs.push([s, e]);
      }
    }
    const next = [], taken = new Set();
    for (const st of open) {
      let hit = -1, best = 0;
      runs.forEach(([a, b], j) => {
        if (taken.has(j)) return;
        const ov = Math.min(b, st.lb) - Math.max(a, st.la);
        if (ov > best) { best = ov; hit = j; }
      });
      if (hit >= 0 && best > Math.min(st.lb - st.la, runs[hit][1] - runs[hit][0]) * 0.6 && r - st.r0 < maxThick) {
        taken.add(hit);
        const [a, b] = runs[hit];
        st.la = a; st.lb = b; st.a = Math.min(st.a, a); st.b = Math.max(st.b, b);
        st.sumC += r * (b - a + 1); st.w += b - a + 1; st.r1 = r;
        next.push(st);
      } else done.push(st);
    }
    runs.forEach(([a, b], j) => { if (!taken.has(j)) next.push({ la: a, lb: b, a, b, r0: r, r1: r, sumC: r * (b - a + 1), w: b - a + 1 }); });
    open = next;
  }
  return done.filter((s) => s.b - s.a + 1 >= minLen).map((s) => ({ c: s.sumC / s.w, a: s.a, b: s.b, t: s.r1 - s.r0 + 1 }));
}

// Объединение параллельных близких линий (две кромки одной стены) и соосных кусков
function mergeParallel(lines, sep, gapJoin, pick) {
  lines.sort((p, q) => p.c - q.c);
  const groups = [];
  for (const l of lines) {
    const g = groups.find((G) => l.c - G.c0 <= sep && !(l.b < G.a - gapJoin || l.a > G.b + gapJoin));
    if (g) { g.list.push(l); g.parts.push([l.a, l.b]); g.a = Math.min(g.a, l.a); g.b = Math.max(g.b, l.b); }
    else groups.push({ c0: l.c, a: l.a, b: l.b, list: [l], parts: [[l.a, l.b]] });
  }
  for (const G of groups) {
    const L = G.list, len = (q) => q.b - q.a;
    if (pick === 'max') {
      // нижняя длинная кромка
      const long = L.filter((q) => len(q) >= Math.max(...L.map(len)) * 0.5);
      G.c = Math.max(...long.map((q) => q.c));
    } else {
      const r = L.filter((q) => q.k === 'r');
      const use = r.length ? r : L;
      G.c = use.reduce((s, q) => s + q.c * len(q), 0) / use.reduce((s, q) => s + len(q), 0);
    }
    // одиночные кромки без гребня — только если длинные (иначе это тени и мебель)
    G.weak = !L.some((q) => q.k === 'r') && Math.max(...L.map(len)) < sep * 6;
  }
  // внутри группы восстанавливаем разрывы (проёмы)
  return groups.filter((G) => !G.weak).map((G) => {
    G.parts.sort((p, q) => p[0] - q[0]);
    const segs = [];
    for (const [a, b] of G.parts) { const s = segs.at(-1); if (s && a <= s[1] + (mergeParallel.joinSmall || 2)) s[1] = Math.max(s[1], b); else segs.push([a, b]); }
    return { c: G.c, segs };
  });
}

// opt: { mmPerPx } — если известен масштаб (после выпрямления), пороги в мм
export async function detectWalls(canvas, opt = {}, onStatus) {
  const { g, W, H } = grayOf(canvas);
  const mm = opt.mmPerPx || 0;
  const px = (vmm, frac) => (mm ? vmm / mm : Math.max(W, H) * frac);
  const minLen = Math.max(12, px(900, 0.012));
  const d = Math.max(4, Math.min(10, Math.round(px(230, 0.004))));
  onStatus?.('Стены: ищу верхние грани и кромки…'); await tick();
  const { mh, mv } = ridgeMasks(g, W, H, d, opt.delta || 5, false);
  const { eh, ev } = edgeMasks(g, W, H, opt.edge || 14);
  // исключаемые области: значки оборудования и надписи
  for (const [x0, y0, x1, y1] of opt.exclude || []) {
    for (let y = Math.max(0, y0 | 0); y <= Math.min(H - 1, y1 | 0); y++) {
      const a = y * W + Math.max(0, x0 | 0), b = y * W + Math.min(W - 1, x1 | 0) + 1;
      mh.fill(0, a, b); mv.fill(0, a, b); eh.fill(0, a, b); ev.fill(0, a, b);
    }
  }
  const minEdge = minLen * 1.6;
  const hl = extractLines(mh, W, H, true, minLen, 2, d * 2).map((l) => ({ ...l, k: 'r' }))
    .concat(extractLines(eh, W, H, true, minEdge, 2, 4).map((l) => ({ ...l, k: 'e' })));
  const vl = extractLines(mv, W, H, false, minLen, 2, d * 2).map((l) => ({ ...l, k: 'r' }))
    .concat(extractLines(ev, W, H, false, minEdge, 2, 4).map((l) => ({ ...l, k: 'e' })));
  // горизонтальные стены на рендере видны с гранью: группа «верх + грань» шириной до ~0,9 м,
  // за положение стены берём нижнюю кромку (основание стены на уровне пола)
  mergeParallel.joinSmall = px(300, 0.004);
  const H2 = mergeParallel(hl, Math.max(4, px(900, 0.012)), px(1800, 0.02), 'max');
  const V2 = mergeParallel(vl, Math.max(3, px(300, 0.004)), px(1800, 0.02), 'ridge');
  mergeParallel.joinSmall = 2;
  // мелкие разрывы (блики, значки) сшиваем, короткие обрывки отбрасываем
  const minSeg = px(450, 0.006);
  for (const G of H2.concat(V2)) G.segs = G.segs.filter(([a, b]) => b - a >= minSeg);
  const walls = [], doors = [];
  const doorMin = px(600, 0.006), doorMax = px(1700, 0.018);
  const push = (G, horiz) => {
    G.segs.forEach(([a, b], i) => {
      walls.push(horiz ? { x1: a, y1: G.c, x2: b, y2: G.c, kind: 'interior' } : { x1: G.c, y1: a, x2: G.c, y2: b, kind: 'interior' });
      const nx = G.segs[i + 1];
      if (nx) {
        const gap = nx[0] - b;
        const lenA = b - a, lenB = nx[1] - nx[0];
        if (opt.doors && gap >= doorMin && gap <= doorMax && lenA >= gap * 1.2 && lenB >= gap * 1.2) {
          const m = (b + nx[0]) / 2;
          walls.push(horiz ? { x1: b, y1: G.c, x2: nx[0], y2: G.c, kind: 'interior' } : { x1: G.c, y1: b, x2: G.c, y2: nx[0], kind: 'interior' });
          doors.push({ x: horiz ? m : G.c, y: horiz ? G.c : m, width_mm: mm ? Math.min(1200, gap * mm * 0.9) : 900 });
        }
      }
    });
  };
  H2.forEach((G) => push(G, true));
  V2.forEach((G) => push(G, false));
  // контур выпрямленного здания — наружные стены по краям изображения
  if (opt.frame) {
    const m = Math.max(2, px(200, 0.003));
    walls.push({ x1: m, y1: m, x2: W - m, y2: m, kind: 'exterior' }, { x1: W - m, y1: m, x2: W - m, y2: H - m, kind: 'exterior' },
      { x1: m, y1: H - m, x2: W - m, y2: H - m, kind: 'exterior' }, { x1: m, y1: m, x2: m, y2: H - m, kind: 'exterior' });
  }
  // наружные: крайние по контуру
  if (walls.length) {
    const xs = walls.flatMap((w) => [w.x1, w.x2]), ys = walls.flatMap((w) => [w.y1, w.y2]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const e = Math.max(4, px(600, 0.01));
    for (const w of walls) {
      if ((w.y1 === w.y2 && (Math.abs(w.y1 - y0) < e || Math.abs(w.y1 - y1) < e)) || (w.x1 === w.x2 && (Math.abs(w.x1 - x0) < e || Math.abs(w.x1 - x1) < e))) w.kind = 'exterior';
    }
  }
  return { walls, doors, debug: { mh, mv } };
}

// ---------- Поиск значков по образцу ----------
// tpl: {x, y, w, h} в пикселях canvas. Возвращает центры найденных копий.
export async function findSymbols(canvas, tpl, opt = {}, onStatus) {
  const W = canvas.width, H = canvas.height;
  const src = canvas.getContext('2d').getImageData(0, 0, W, H).data;
  // работаем в уменьшенном масштабе, чтобы значок был ~24 px
  const f = Math.min(1, (opt.target || 24) / Math.max(tpl.w, tpl.h));
  const w = Math.max(6, Math.round(W * f)), h = Math.max(6, Math.round(H * f));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const cx = c.getContext('2d'); cx.drawImage(canvas, 0, 0, w, h);
  const d = cx.getImageData(0, 0, w, h).data;
  const img = [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)];
  for (let i = 0, j = 0; i < w * h; i++, j += 4) { img[0][i] = d[j]; img[1][i] = d[j + 1]; img[2][i] = d[j + 2]; }
  const scales = opt.scales || [0.85, 0.92, 1, 1.08, 1.16];
  const thr = opt.threshold ?? 0.72;
  let hits = [];
  for (const sc of scales) {
    const tw = Math.max(5, Math.round(tpl.w * f * sc)), th = Math.max(5, Math.round(tpl.h * f * sc));
    const tc = document.createElement('canvas'); tc.width = tw; tc.height = th;
    tc.getContext('2d').drawImage(canvas, tpl.x, tpl.y, tpl.w, tpl.h, 0, 0, tw, th);
    const td = tc.getContext('2d').getImageData(0, 0, tw, th).data;
    const n = tw * th;
    const T = [new Float32Array(n), new Float32Array(n), new Float32Array(n)];
    let tnorm = 0;
    for (let ch = 0; ch < 3; ch++) {
      let m = 0; for (let i = 0; i < n; i++) { T[ch][i] = td[i * 4 + ch]; m += T[ch][i]; } m /= n;
      for (let i = 0; i < n; i++) { T[ch][i] -= m; tnorm += T[ch][i] * T[ch][i]; }
    }
    tnorm = Math.sqrt(tnorm) || 1;
    // интегральные изображения сумм и квадратов
    const I = [], I2 = [];
    for (let ch = 0; ch < 3; ch++) {
      const a = new Float64Array((w + 1) * (h + 1)), a2 = new Float64Array((w + 1) * (h + 1));
      for (let y = 0; y < h; y++) { let rs = 0, rs2 = 0; for (let x = 0; x < w; x++) { const v = img[ch][y * w + x]; rs += v; rs2 += v * v; a[(y + 1) * (w + 1) + x + 1] = a[y * (w + 1) + x + 1] + rs; a2[(y + 1) * (w + 1) + x + 1] = a2[y * (w + 1) + x + 1] + rs2; } }
      I.push(a); I2.push(a2);
    }
    const box = (A, x, y) => A[(y + th) * (w + 1) + x + tw] - A[y * (w + 1) + x + tw] - A[(y + th) * (w + 1) + x] + A[y * (w + 1) + x];
    for (let y = 0; y + th <= h; y++) {
      for (let x = 0; x + tw <= w; x++) {
        let num = 0, den = 0;
        for (let ch = 0; ch < 3; ch++) {
          const S = box(I[ch], x, y), S2 = box(I2[ch], x, y);
          den += S2 - (S * S) / n;
          const im = img[ch], tt = T[ch];
          let acc = 0;
          for (let ty = 0; ty < th; ty++) { const row = (y + ty) * w + x, tr = ty * tw; for (let tx = 0; tx < tw; tx++) acc += im[row + tx] * tt[tr + tx]; }
          num += acc;
        }
        const ncc = num / (Math.sqrt(Math.max(den, 1e-6)) * tnorm);
        if (ncc >= thr) hits.push({ x: (x + tw / 2) / f, y: (y + th / 2) / f, s: ncc, r: Math.max(tw, th) / f / 2 });
      }
      if (y % 40 === 0) { onStatus?.(`Ищу значки: масштаб ${sc.toFixed(2)}, ${Math.round((y / h) * 100)}%`); await tick(); }
    }
  }
  // подавление немаксимумов
  hits.sort((p, q) => q.s - p.s);
  const out = [];
  for (const hh of hits) if (!out.some((o) => Math.hypot(o.x - hh.x, o.y - hh.y) < Math.max(o.r, hh.r) * 1.2)) out.push(hh);
  return out;
}

// ---------- Автопоиск здания ----------
// Здание на скриншоте/рендере — самая большая область с «текстурой» (рёбра, грани),
// фон и панели интерфейса гладкие. Возвращает 4 угла (для выпрямления) и контур.
export function detectBuilding(canvas) {
  const { g, W, H } = grayOf(canvas);
  const s = Math.max(1, Math.round(Math.max(W, H) / 450)); // уменьшение ~450 px
  const w = Math.floor(W / s), h = Math.floor(H / s);
  const tex = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let acc = 0;
    for (let yy = 0; yy < s; yy++) for (let xx = 0; xx < s; xx++) {
      const i = (y * s + yy) * W + x * s + xx;
      if (i + W + 1 < g.length) acc += Math.abs(g[i + 1] - g[i]) + Math.abs(g[i + W] - g[i]);
    }
    tex[y * w + x] = acc / (s * s);
  }
  // сглаживание окном 7×7 и порог
  const sm = new Float32Array(w * h), R = 3;
  for (let y = R; y < h - R; y++) for (let x = R; x < w - R; x++) {
    let a = 0; for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) a += tex[(y + dy) * w + x + dx];
    sm[y * w + x] = a / ((2 * R + 1) ** 2);
  }
  const sorted = Array.from(sm).filter((v) => v > 0).sort((a, b) => a - b);
  const thr = Math.max(1.2, sorted[Math.floor(sorted.length * 0.45)] || 1.5);
  const m = new Uint8Array(w * h);
  for (let i = 0; i < m.length; i++) m[i] = sm[i] > thr;
  // крупнейшая связная область
  const lab = new Int32Array(w * h); let best = 0, bestN = 0, id = 0;
  for (let i = 0; i < m.length; i++) {
    if (!m[i] || lab[i]) continue;
    id++; let n = 0; const st = [i]; lab[i] = id;
    while (st.length) { const j = st.pop(); n++; const x = j % w, y = (j / w) | 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const k = yy * w + xx; if (m[k] && !lab[k]) { lab[k] = id; st.push(k); } } }
    if (n > bestN) { bestN = n; best = id; }
  }
  if (!best || bestN < w * h * 0.05) return null;
  const pts = [];
  for (let i = 0; i < lab.length; i++) if (lab[i] === best) pts.push([(i % w + 0.5) * s, (((i / w) | 0) + 0.5) * s]);
  const hull = convexHull(pts);
  // углы четырёхугольника: крайние точки по диагоналям
  const pick = (f) => hull.reduce((a, b) => (f(b) > f(a) ? b : a));
  const quad = [pick(([x, y]) => -x - y), pick(([x, y]) => x - y), pick(([x, y]) => x + y), pick(([x, y]) => -x + y)];
  return { quad, hull };
}

export function convexHull(pts) {
  const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo.at(-2), lo.at(-1), q) <= 0) lo.pop(); lo.push(q); }
  for (const q of p.reverse()) { while (up.length >= 2 && cr(up.at(-2), up.at(-1), q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}

export function insidePoly(poly, [x, y]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

// ---------- Цветные линии: воздуховоды, трубопроводы, трассы ----------
export const LINE_COLORS = {
  red: { test: (r, g, b) => r - g > 55 && r - b > 55, aci: 1, layer: 'M-DUCT-RED', desc: 'Воздуховод / трасса (красная)' },
  blue: { test: (r, g, b) => b - r > 45 && b - g > 25, aci: 5, layer: 'M-DUCT-BLUE', desc: 'Воздуховод / трасса (синяя)' },
  green: { test: (r, g, b) => g - r > 45 && g - b > 35, aci: 3, layer: 'M-DUCT-GREEN', desc: 'Трубопровод / трасса (зелёная)' },
  yellow: { test: (r, g, b) => r > 150 && g > 140 && b < 90 && Math.abs(r - g) < 70, aci: 2, layer: 'M-DUCT-YELLOW', desc: 'Трасса (жёлтая)' },
};

export async function detectColorLines(canvas, opt = {}, onStatus) {
  const W = canvas.width, H = canvas.height;
  const d = canvas.getContext('2d').getImageData(0, 0, W, H).data;
  const mm = opt.mmPerPx || 0;
  const px = (vmm, frac) => (mm ? vmm / mm : Math.max(W, H) * frac);
  const minLen = px(1000, 0.02);
  const out = [];
  for (const [name, C] of Object.entries(LINE_COLORS)) {
    const m = new Uint8Array(W * H);
    let n = 0;
    for (let i = 0, j = 0; i < m.length; i++, j += 4) if (C.test(d[j], d[j + 1], d[j + 2])) { m[i] = 1; n++; }
    if (n < minLen * 2) continue;
    for (const [x0, y0, x1, y1] of opt.exclude || []) for (let y = Math.max(0, y0 | 0); y <= Math.min(H - 1, y1 | 0); y++) m.fill(0, y * W + Math.max(0, x0 | 0), y * W + Math.min(W - 1, x1 | 0) + 1);
    onStatus?.(`Цветные линии: ${C.desc.toLowerCase()}…`); await tick();
    // убираем залитые пятна (кнопки, плашки, значки): у трассы толщина мала относительно длины
    const maxThick = px(650, 0.012), lab = new Int32Array(W * H);
    let cid = 0;
    for (let i = 0; i < m.length; i++) {
      if (!m[i] || lab[i]) continue;
      cid++; const comp = [i]; lab[i] = cid;
      let x0 = W, y0 = H, x1 = 0, y1 = 0;
      for (let q = 0; q < comp.length; q++) {
        const j = comp[q], x = j % W, y = (j / W) | 0;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (const o of [1, -1, W, -W]) { const k2 = j + o; if (k2 >= 0 && k2 < m.length && m[k2] && !lab[k2]) { lab[k2] = cid; comp.push(k2); } }
      }
      const span = Math.max(x1 - x0, y1 - y0) + 1;
      const thick = comp.length / span;
      if (thick > maxThick || span < minLen * 0.5) for (const j of comp) m[j] = 0;
    }
    const area = m.reduce((a, v) => a + v, 0);
    if (area < minLen) continue;
    dilate(m, W, H);
    await thinZS(m, W, H);
    let polys = traceSkeleton(m, W, H).filter((p) => p.length >= 3);
    polys = joinPolylines(polys, px(1200, 0.025)); // значки поверх трассы разрывают её
    let total = 0;
    const kept = [];
    for (const pl of polys) {
      const len = pl.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pl[i - 1][0], p[1] - pl[i - 1][1]) : 0), 0);
      if (len < minLen) continue;
      // упрощение и выравнивание звеньев по осям
      const v = dpIdx(pl, 2.5).map((i) => pl[i].slice());
      for (let i = 0; i < v.length - 1; i++) {
        const dx = v[i + 1][0] - v[i][0], dy = v[i + 1][1] - v[i][1];
        const a = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI) % 180;
        if (a < 14 || a > 166) v[i + 1][1] = v[i][1];
        else if (Math.abs(a - 90) < 14) v[i + 1][0] = v[i][0];
      }
      // косые звенья (остатки сшивки) → Г-образный поворот: трассы на этих схемах ортогональны
      const o = [v[0]];
      for (let i = 1; i < v.length; i++) {
        const a = o.at(-1), b = v[i];
        const dx = b[0] - a[0], dy = b[1] - a[1];
        if (Math.abs(dx) > 1.5 && Math.abs(dy) > 1.5) {
          const prev = o.length > 1 ? o.at(-2) : null;
          const prevH = prev ? Math.abs(prev[1] - a[1]) < Math.abs(prev[0] - a[0]) : Math.abs(dx) >= Math.abs(dy);
          o.push(prevH ? [b[0], a[1]] : [a[0], b[1]]);
        }
        o.push(b);
      }
      kept.push(o); total += len;
    }
    const width = total ? Math.min(px(500, 0.01), Math.max(2, area / total)) : 0;
    for (const v of kept) out.push({ color: name, pts: v, width });
  }
  return out;
}

// ---------- Образец одним щелчком: размер значка определяется автоматически ----------
export function autoSymbolBox(canvas, cx, cy) {
  const { g, W, H } = grayOf(canvas);
  const grad = (x, y) => { const i = y * W + x; return Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + W] - g[i - W]); };
  const ring = (r) => {
    let a = 0, n = 0;
    for (let t = -r; t <= r; t++) for (const [x, y] of [[cx + t, cy - r], [cx + t, cy + r], [cx - r, cy + t], [cx + r, cy + t]]) {
      if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue; a += grad(x | 0, y | 0); n++;
    }
    return n ? a / n : 0;
  };
  // кольцо с максимальным контрастом — край значка; берём чуть шире него
  let best = 6, bv = 0;
  for (let r = 4; r < Math.min(120, W / 4, H / 4); r++) { const v = ring(r); if (v > bv * 1.0001) { bv = v; best = r; } if (r > best * 1.8 && r > 14) break; }
  let r = best;
  while (r < best * 1.6 && ring(r + 1) > bv * 0.35) r++;
  r += 2;
  return { x: Math.round(cx - r), y: Math.round(cy - r), w: 2 * r, h: 2 * r };
}

// Уточнение образца по найденным копиям: накладываем окрестности всех находок;
// значок — это то, что одинаково у всех (устойчивые перепады яркости), фон меняется.
export function refineTemplate(canvas, hits, tpl) {
  const { g, W, H } = grayOf(canvas);
  const R = Math.round(Math.max(tpl.w, tpl.h) * 1.8), S = 2 * R + 1;
  const use = hits.slice().sort((a, b) => b.s - a.s).slice(0, 30);
  if (use.length < 3) return null;
  const mg = new Float32Array(S * S), mv = new Float32Array(S * S), mv2 = new Float32Array(S * S);
  for (const h of use) {
    const cx = Math.round(h.x), cy = Math.round(h.y);
    for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
      const x = cx - R + i, y = cy - R + j;
      if (x < 1 || y < 1 || x >= W - 1 || y >= H - 1) continue;
      const k = y * W + x, v = g[k];
      mg[j * S + i] += Math.abs(g[k + 1] - g[k - 1]) + Math.abs(g[k + W] - g[k - W]);
      mv[j * S + i] += v; mv2[j * S + i] += v * v;
    }
  }
  const n = use.length;
  let mx = 0;
  for (let k = 0; k < mg.length; k++) { mg[k] /= n; mx = Math.max(mx, mg[k]); }
  const mask = new Uint8Array(S * S);
  for (let k = 0; k < mg.length; k++) {
    const sd = Math.sqrt(Math.max(0, mv2[k] / n - (mv[k] / n) ** 2));
    mask[k] = mg[k] > mx * 0.22 && sd < 30 ? 1 : 0;
  }
  // компонента (с допуском в 2 px), ближайшая к центру
  const lab = new Int32Array(S * S); let best = -1, bd = Infinity, id = 0;
  for (let k = 0; k < mask.length; k++) {
    if (!mask[k] || lab[k]) continue;
    id++; const st = [k]; lab[k] = id; let near = Infinity;
    while (st.length) { const q = st.pop(); const x = q % S, y = (q / S) | 0; near = Math.min(near, Math.hypot(x - R, y - R));
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= S || yy >= S) continue; const t = yy * S + xx; if (mask[t] && !lab[t]) { lab[t] = id; st.push(t); } } }
    if (near < bd) { bd = near; best = id; }
  }
  if (best < 0 || bd > R * 0.5) return null;
  let x0 = S, y0 = S, x1 = 0, y1 = 0;
  for (let k = 0; k < lab.length; k++) if (lab[k] === best) { const x = k % S, y = (k / S) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 - x0 < 6 || y1 - y0 < 6) return null;
  const h0 = use[0];
  // рамка + 2 px поля, в координатах лучшей находки; смещение центра значка от точки находки
  const tplN = { x: Math.round(h0.x) - R + x0 - 2, y: Math.round(h0.y) - R + y0 - 2, w: x1 - x0 + 5, h: y1 - y0 + 5 };
  return { tpl: tplN, dx: (x0 + x1) / 2 - R, dy: (y0 + y1) / 2 - R };
}

// ---------- Автопоиск повторяющихся значков (без образца) ----------
// Кандидаты — компактные контрастные пятна, отделённые от фона; похожие группируются,
// группы от 3 штук считаются видами значков. exclude — области надписей.
export async function discoverSymbols(canvas, opt = {}, onStatus) {
  const { g, W, H } = grayOf(canvas);
  const GX = new Float32Array(W * H), GY = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) { const i = y * W + x; GX[i] = Math.abs(g[i + 1] - g[i - 1]); GY[i] = Math.abs(g[i + W] - g[i - W]); }
  const integ = (A) => { const I = new Float64Array((W + 1) * (H + 1)); for (let y = 0; y < H; y++) { let rs = 0; for (let x = 0; x < W; x++) { rs += A[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + rs; } } return I; };
  const IX = integ(GX), IY = integ(GY);
  const sumI = (I, x0, y0, x1, y1) => { x0 = Math.max(0, Math.round(x0)); y0 = Math.max(0, Math.round(y0)); x1 = Math.min(W, Math.round(x1)); y1 = Math.min(H, Math.round(y1)); if (x1 <= x0 || y1 <= y0) return 0; return (I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0)); };
  const M = Math.max(W, H);
  const sizes = [0.012, 0.016, 0.021, 0.028].map((f) => Math.round(M * f));
  const inEx = (x, y) => (opt.exclude || []).some(([a, b, c, d]) => x >= a && x <= c && y >= b && y <= d);
  let cands = [];
  onStatus?.('Ищу значки: кандидаты…'); await tick();
  for (const s of sizes) {
    const step = Math.max(2, Math.round(s / 6)), h = s / 2, bw = Math.max(2, s / 4);
    const sc = [];
    for (let y = s; y < H - s; y += step) for (let x = s; x < W - s; x += step) {
      const gx = sumI(IX, x - h, y - h, x + h, y + h), gy = sumI(IY, x - h, y - h, x + h, y + h);
      const inner = gx + gy;
      if (opt.probe && Math.hypot(x - opt.probe[0], y - opt.probe[1]) < step && (inner < 12 || Math.min(gx, gy) < inner * 0.3)) opt.debug?.push(['probe-iso', s, +gx.toFixed(1), +gy.toFixed(1)]);
      if (inner < 12 || Math.min(gx, gy) < inner * 0.3) continue; // значок «изотропен», линия — нет
      // четыре полосы снаружи: у значка все спокойные, линия или стена проходит хотя бы через одну
      const strip = (x0, y0, x1, y1) => sumI(IX, x0, y0, x1, y1) + sumI(IY, x0, y0, x1, y1);
      // допускаем две «занятые» полосы: через значок может проходить трасса (диффузор на воздуховоде)
      const st4 = [strip(x - h, y - h - bw, x + h, y - h), strip(x - h, y + h, x + h, y + h + bw), strip(x - h - bw, y - h, x - h, y + h), strip(x + h, y - h, x + h + bw, y + h)].sort((p, q) => p - q);
      const ring = st4[1];
      const v = inner - ring * 2.2;
      if (opt.probe && Math.hypot(x - opt.probe[0], y - opt.probe[1]) < step) opt.debug?.push(['probe', s, x, y, +gx.toFixed(1), +gy.toFixed(1), st4.map((q) => +q.toFixed(1)), +v.toFixed(1)]);
      if (v > 8) sc.push({ x, y, s, v });
    }
    sc.sort((p, q) => q.v - p.v);
    const keep = [];
    for (const c of sc) {
      if (keep.length > 700) break;
      if (keep.some((k) => Math.abs(k.x - c.x) < c.s && Math.abs(k.y - c.y) < c.s)) continue;
      if (inEx(c.x, c.y)) continue;
      keep.push(c);
    }
    cands = cands.concat(keep);
  }
  // между масштабами: оставляем лучший кандидат на месте
  cands.sort((p, q) => q.v - p.v);
  const uniq = [];
  for (const c of cands) if (!uniq.some((u) => Math.hypot(u.x - c.x, u.y - c.y) < Math.max(u.s, c.s) * 0.6)) uniq.push(c);
  cands = uniq;
  // дескриптор: 12×12 нормированная яркость
  const D = 12;
  const desc = (c) => {
    const v = new Float32Array(D * D); let m = 0;
    for (let j = 0; j < D; j++) for (let i = 0; i < D; i++) {
      const cs = c.s * 0.72; // только середина: фон вокруг значка у копий разный
      const x = Math.round(c.x - cs / 2 + ((i + 0.5) * cs) / D), y = Math.round(c.y - cs / 2 + ((j + 0.5) * cs) / D);
      const val = g[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))]; v[j * D + i] = val; m += val;
    }
    m /= D * D; let nn = 0; for (let k = 0; k < v.length; k++) { v[k] -= m; nn += v[k] * v[k]; } nn = Math.sqrt(nn) || 1;
    for (let k = 0; k < v.length; k++) v[k] /= nn;
    return v;
  };
  for (const c of cands) c.d = desc(c);
  onStatus?.(`Ищу значки: сравниваю ${cands.length} кандидатов…`); await tick();
  if (opt.probes) {
    const near = opt.probes.map(([px, py]) => cands.find((c) => Math.hypot(c.x - px, c.y - py) < 12));
    opt.debug?.push(['cands', cands.length, near.map((c) => c && [c.s, Math.round(c.v)])]);
    const ok = near.filter(Boolean);
    const sims = [];
    for (let i = 0; i < ok.length; i++) for (let j = i + 1; j < ok.length; j++) { let d0 = 0; for (let k = 0; k < ok[i].d.length; k++) d0 += ok[i].d[k] * ok[j].d[k]; sims.push(+d0.toFixed(2)); }
    opt.debug?.push(['sims', sims]);
  }
  const dot = (a, b) => { let s = 0; for (let k = 0; k < a.length; k++) s += a[k] * b[k]; return s; };
  const clusters = [];
  cands.sort((p, q) => q.v - p.v);
  for (const c of cands) {
    let best = null, bs = 0.82;
    for (const cl of clusters) { if (Math.abs(cl.s - c.s) > cl.s * 0.3) continue; const sim = dot(cl.rep.d, c.d); if (sim > bs) { bs = sim; best = cl; } }
    if (best) { if (!best.m.some((q) => Math.hypot(q.x - c.x, q.y - c.y) < c.s * 0.7)) best.m.push(c); }
    else clusters.push({ rep: c, s: c.s, m: [c] });
  }
  const groups = clusters.filter((cl) => cl.m.length >= 3).sort((a, b) => b.m.length - a.m.length);
  const out = [];
  const ctx = canvas.getContext('2d');
  for (const cl of groups.slice(0, 24)) {
    if (out.length >= 6) break;
    // 1) грубый поиск по кусочку-представителю, 2) уточнение рамки по всем находкам, 3) точный поиск
    const r = cl.rep, s0 = Math.round(r.s * 1.1);
    let tpl = { x: Math.round(r.x - s0 / 2), y: Math.round(r.y - s0 / 2), w: s0, h: s0 };
    if (out.some((o) => o.hits.some((q) => Math.hypot(q.x - r.x, q.y - r.y) < q.r))) continue; // кусок уже найденного значка
    onStatus?.(`Ищу значки: вид ${out.length + 1}…`);
    const rough = await findSymbols(canvas, tpl, { threshold: opt.threshold ?? 0.7, target: 16, scales: [1] });
    opt.debug?.push(['group', Math.round(r.x), Math.round(r.y), r.s, cl.m.length, 'rough', rough.length]);
    if (rough.length < 3 || rough.length > Math.max(80, cl.m.length * 4)) continue; // текстура, а не значки
    const ref = refineTemplate(canvas, rough, tpl);
    opt.debug?.push(['ref', ref && ref.tpl]);
    if (!ref || ref.tpl.w > M * 0.08 || ref.tpl.h > M * 0.08) continue;
    tpl = ref.tpl;
    if (out.some((o) => o.hits.some((q) => Math.hypot(q.x - (tpl.x + tpl.w / 2), q.y - (tpl.y + tpl.h / 2)) < q.r))) continue;
    const ctx2 = ctx.getImageData(tpl.x, tpl.y, tpl.w, tpl.h).data;
    let m1 = 0, m2 = 0, rr = 0, gg = 0, bb = 0; const n = ctx2.length / 4;
    for (let k = 0; k < ctx2.length; k += 4) { const v = ctx2[k] * 0.299 + ctx2[k + 1] * 0.587 + ctx2[k + 2] * 0.114; m1 += v; m2 += v * v; rr += ctx2[k]; gg += ctx2[k + 1]; bb += ctx2[k + 2]; }
    if (Math.sqrt(Math.max(0, m2 / n - (m1 / n) ** 2)) < 20) continue; // малоконтрастный кусок пола/стены
    const hits = await findSymbols(canvas, tpl, { threshold: opt.threshold ?? 0.64, target: 20, scales: [0.9, 1, 1.1] });
    const overl = (h) => out.some((o) => o.hits.some((q) => Math.hypot(q.x - h.x, q.y - h.y) < (q.r + h.r) * 0.85));
    const med = hits.map((h) => h.s).sort((a, b) => a - b)[Math.floor(hits.length / 2)] || 0;
    const fresh = hits.filter((h) => !inEx(h.x, h.y) && !overl(h) && h.s >= med - 0.13); // заметно хуже медианы — случайное сходство
    if (fresh.length < 3 || fresh.length < hits.length * 0.5) continue; // группа «прилипла» к уже найденным значкам
    const avg = fresh.reduce((a, h) => a + h.s, 0) / fresh.length;
    opt.debug?.push(['final', fresh.length, avg.toFixed(2)]);
    if (avg < 0.76) continue; // слабое сходство — шум
    rr /= n; gg /= n; bb /= n;
    let guess = rr - gg > 40 && rr - bb > 40 ? 'manual_call_point' : 'other';
    // стоят на цветных трассах → диффузоры / решётки вентиляции
    if (guess === 'other') {
      const full = ctx.getImageData(0, 0, W, H).data;
      const onDuct = fresh.filter((h) => {
        let c = 0;
        for (let a = 0; a < 24; a++) {
          const x = Math.round(h.x + Math.cos((a / 24) * Math.PI * 2) * h.r * 1.35), y = Math.round(h.y + Math.sin((a / 24) * Math.PI * 2) * h.r * 1.35);
          if (x < 0 || y < 0 || x >= W || y >= H) continue;
          const k = (y * W + x) * 4, R2 = full[k], G2 = full[k + 1], B2 = full[k + 2];
          if ((R2 - G2 > 55 && R2 - B2 > 55) || (B2 - R2 > 45 && B2 - G2 > 25) || (G2 - R2 > 45 && G2 - B2 > 35)) c++;
        }
        return c >= 2;
      }).length;
      if (onDuct >= fresh.length * 0.5) guess = 'vent_diffuser';
    }
    out.push({ tpl, hits: fresh, guess });
  }
  return out;
}


// Тройники: конец трассы, «не дотянутый» до соседней трассы, продлеваем до примыкания
export function snapDuctEnds(ducts, gap) {
  const segs = [];
  ducts.forEach((d, di) => d.pts.forEach((p, i) => { if (i) segs.push({ di, i, a: d.pts[i - 1], b: p }); }));
  for (const [di, d] of ducts.entries()) for (const end of [0, 1]) {
    const pts = d.pts;
    if (pts.length < 2) continue;
    const p = end ? pts.at(-1) : pts[0], q = end ? pts.at(-2) : pts[1];
    const L = Math.hypot(p[0] - q[0], p[1] - q[1]) || 1;
    const ux = (p[0] - q[0]) / L, uy = (p[1] - q[1]) / L;
    let best = null, bt = gap;
    for (const sg of segs) {
      if (sg.di === di && (sg.i === (end ? pts.length - 1 : 1))) continue;
      const sx = sg.b[0] - sg.a[0], sy = sg.b[1] - sg.a[1];
      const den = ux * sy - uy * sx;
      if (Math.abs(den) < 1e-6) continue; // параллельно
      const t = ((sg.a[0] - p[0]) * sy - (sg.a[1] - p[1]) * sx) / den; // вдоль луча из конца
      const u = ((sg.a[0] - p[0]) * uy - (sg.a[1] - p[1]) * ux) / den; // вдоль сегмента
      if (t > 0.5 && t < bt && u >= -0.02 && u <= 1.02) { bt = t; best = [p[0] + ux * t, p[1] + uy * t]; }
    }
    if (best) { if (end) pts.push(best); else pts.unshift(best); }
  }
  return ducts;
}
