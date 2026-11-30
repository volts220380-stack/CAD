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
    for (const [a, b] of G.parts) { const s = segs.at(-1); if (s && a <= s[1] + 2) s[1] = Math.max(s[1], b); else segs.push([a, b]); }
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
  const H2 = mergeParallel(hl, Math.max(4, px(900, 0.012)), px(1800, 0.02), 'max');
  const V2 = mergeParallel(vl, Math.max(3, px(300, 0.004)), px(1800, 0.02), 'ridge');
  const walls = [], doors = [];
  const doorMin = px(600, 0.006), doorMax = px(1700, 0.018);
  const push = (G, horiz) => {
    G.segs.forEach(([a, b], i) => {
      walls.push(horiz ? { x1: a, y1: G.c, x2: b, y2: G.c, kind: 'interior' } : { x1: G.c, y1: a, x2: G.c, y2: b, kind: 'interior' });
      const nx = G.segs[i + 1];
      if (nx) {
        const gap = nx[0] - b;
        if (gap >= doorMin && gap <= doorMax) {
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
  const f = Math.min(1, 24 / Math.max(tpl.w, tpl.h));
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
