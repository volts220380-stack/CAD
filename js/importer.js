// Импорт PDF и растровых изображений (JPG, PNG, WebP) в векторный чертёж AutoCAD.
// 1) PDF с векторами — извлекаем линии и тексты точно, как они записаны в файле.
// 2) Растр или скан — трассировка: прямые линии, стены (толстые линии), кривые/текст скелетом.

const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/build/';
let pdfjsLib = null;
async function pdfjs() {
  if (!pdfjsLib) {
    pdfjsLib = await import(PDFJS + 'pdf.min.mjs');
    pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.mjs';
  }
  return pdfjsLib;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// ---------- Загрузка источника ----------
export async function openSource(file) {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (isPdf) {
    const lib = await pdfjs();
    const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    return { kind: 'pdf', name: file.name, doc, pages: doc.numPages };
  }
  const bmp = await createImageBitmap(file);
  return { kind: 'image', name: file.name, bitmap: bmp, pages: 1 };
}

// Растр страницы/картинки: canvas + сколько мм бумаги в одном пикселе
export async function rasterize(src, pageNo = 1, dpi = 200, maxSide = 5000) {
  if (src.kind === 'pdf') {
    const page = await src.doc.getPage(pageNo);
    let scale = dpi / 72;
    const vp0 = page.getViewport({ scale: 1 });
    scale = Math.min(scale, maxSide / Math.max(vp0.width, vp0.height));
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, canvas: c, viewport: vp }).promise;
    return { canvas: c, mmPerPx: 25.4 / 72 / scale };
  }
  const b = src.bitmap;
  const k = Math.min(1, maxSide / Math.max(b.width, b.height));
  const c = document.createElement('canvas');
  c.width = Math.round(b.width * k); c.height = Math.round(b.height * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(b, 0, 0, c.width, c.height);
  return { canvas: c, mmPerPx: 25.4 / dpi / k };
}

// ---------- 1. Векторы из PDF ----------
const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
const ap = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export async function pdfVectors(src, pageNo, drawScale, onStatus) {
  const lib = await pdfjs();
  const OPS = lib.OPS;
  const page = await src.doc.getPage(pageNo);
  const vp = page.getViewport({ scale: 1 });
  onStatus?.('Читаю векторы страницы…');
  const list = await page.getOperatorList();
  const k = (25.4 / 72) * drawScale; // pt → мм натуры
  const H = vp.height;
  // из пространства viewport (y вниз) в мм (y вверх)
  const out = (p) => [p[0] * k, (H - p[1]) * k];
  let ctm = vp.transform.slice();
  let lw = 1;
  const stack = [];
  const ents = [];
  const STROKE = new Set([OPS.stroke, OPS.closeStroke, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const FILL = new Set([OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  const { fnArray: fn, argsArray: args } = list;
  for (let i = 0; i < fn.length; i++) {
    const op = fn[i], a = args[i];
    if (op === OPS.save) stack.push([ctm, lw]);
    else if (op === OPS.restore) { const s = stack.pop(); if (s) [ctm, lw] = s; }
    else if (op === OPS.transform) ctm = mul(ctm, a);
    else if (op === OPS.paintFormXObjectBegin) { stack.push([ctm, lw]); if (a?.[0]) ctm = mul(ctm, a[0]); }
    else if (op === OPS.paintFormXObjectEnd) { const s = stack.pop(); if (s) [ctm, lw] = s; }
    else if (op === OPS.setLineWidth) lw = a[0];
    else if (op === OPS.constructPath) {
      const paint = a[0], data = a[1]?.[0];
      if (!data || (!STROKE.has(paint) && !FILL.has(paint))) continue;
      const scaleW = Math.hypot(ctm[0], ctm[1]);
      const thick = lw * scaleW * (25.4 / 72) >= 0.45; // толще 0,45 мм на бумаге
      const layer = STROKE.has(paint) ? (thick ? 'IMP-WALLS' : 'IMP-LINES') : 'IMP-FILL';
      for (const sp of subpaths(data, ctm)) {
        const pts = sp.pts.map(out);
        if (pts.length < 2) continue;
        if (pts.length === 2 && !sp.closed) ents.push({ t: 'line', l: layer, a: pts[0], b: pts[1] });
        else {
          ents.push({ t: 'poly', l: layer, pts, closed: sp.closed });
          if (FILL.has(paint) && sp.closed && pts.length === 4) ents.push({ t: 'solid', l: 'IMP-FILL', pts });
        }
      }
    }
    if (i % 5000 === 0) { onStatus?.(`Векторы: ${i} / ${fn.length} операций`); await tick(); }
  }
  // тексты
  const tc = await page.getTextContent();
  for (const it of tc.items) {
    if (!it.str || !it.str.trim()) continue;
    const m = mul(vp.transform, it.transform);
    const p = out([m[4], m[5]]);
    const h = Math.hypot(m[2], m[3]) * k * 0.72;
    if (h <= 0) continue;
    const rot = (-Math.atan2(m[1], m[0]) * 180) / Math.PI;
    ents.push({ t: 'text', l: 'IMP-TEXT', p, h, s: it.str, rot: Math.round(rot * 100) / 100, al: 'bl' });
  }
  return ents;
}

function subpaths(d, m) {
  const res = [];
  let cur = null, last = [0, 0], start = [0, 0];
  const push = (x, y) => { const p = ap(m, x, y); cur.pts.push(p); last = [x, y]; };
  for (let i = 0; i < d.length;) {
    switch (d[i++]) {
      case 0: cur = { pts: [], closed: false }; res.push(cur); start = [d[i], d[i + 1]]; push(d[i++], d[i++]); break;
      case 1: if (!cur) { cur = { pts: [], closed: false }; res.push(cur); } push(d[i++], d[i++]); break;
      case 2: {
        const [x0, y0] = last; const x1 = d[i++], y1 = d[i++], x2 = d[i++], y2 = d[i++], x3 = d[i++], y3 = d[i++];
        for (let s = 1; s <= 8; s++) {
          const t = s / 8, u = 1 - t;
          push(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3);
        }
        break;
      }
      case 3: {
        const [x0, y0] = last; const x1 = d[i++], y1 = d[i++], x2 = d[i++], y2 = d[i++];
        for (let s = 1; s <= 6; s++) { const t = s / 6, u = 1 - t; push(u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2); }
        break;
      }
      case 4:
        if (cur) { cur.closed = true; last = start; }
        break;
      default: i = d.length;
    }
  }
  for (const sp of res) {
    const p = sp.pts;
    if (p.length > 2 && Math.hypot(p[0][0] - p.at(-1)[0], p[0][1] - p.at(-1)[1]) < 1e-6) { p.pop(); sp.closed = true; }
  }
  return res;
}

// ---------- 2. Трассировка растра ----------
export async function traceRaster(canvas, mmPerPx, drawScale, opt, onStatus) {
  const W = canvas.width, H = canvas.height;
  const img = canvas.getContext('2d').getImageData(0, 0, W, H).data;
  onStatus?.('Бинаризация…'); await tick();
  const gray = new Uint8Array(W * H);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    const a = img[j + 3] / 255;
    gray[i] = 255 - a * (255 - (img[j] * 0.299 + img[j + 1] * 0.587 + img[j + 2] * 0.114));
  }
  const thr = opt.threshold > 0 ? opt.threshold : otsu(gray);
  const bin = new Uint8Array(W * H);
  for (let i = 0; i < bin.length; i++) bin[i] = opt.invert ? gray[i] > thr : gray[i] < thr;
  // гистерезис: бледные пиксели тонких линий присоединяем к уверенно тёмным
  const weakThr = opt.invert ? thr - (thr - 0) * 0.6 : thr + (255 - thr) * 0.6;
  const isWeak = opt.invert ? (v) => v > weakThr : (v) => v < weakThr;
  for (let pass = 0; pass < 3; pass++) {
    let grew = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (bin[i] || !isWeak(gray[i])) continue;
      if (bin[i - 1] | bin[i + 1] | bin[i - W] | bin[i + W] | bin[i - W - 1] | bin[i - W + 1] | bin[i + W - 1] | bin[i + W + 1]) { bin[i] = 1; grew++; }
    }
    if (!grew) break;
  }
  despeckle(bin, W, H);

  const k = mmPerPx * drawScale; // пиксель → мм натуры
  const P = (x, y) => [x * k, (H - y) * k];
  const ents = [];
  const minRun = Math.max(8, Math.round(opt.minLenMm / (mmPerPx * drawScale)) || 12);

  onStatus?.('Ищу горизонтальные и вертикальные линии…'); await tick();
  const hs = strokes(bin, W, H, minRun, true);
  const vs = strokes(bin, W, H, minRun, false);
  const all = hs.concat(vs);
  const th = all.map((s) => s.t).sort((a, b) => a - b);
  const med = th.length ? th[Math.floor(th.length / 2)] : 2;
  const wallPx = Math.max(med * 2.2, 4);

  const used = new Uint8Array(W * H);
  const mark = (x0, y0, x1, y1) => {
    for (let y = Math.max(0, y0 - 1); y <= Math.min(H - 1, y1 + 1); y++) for (let x = Math.max(0, x0 - 1); x <= Math.min(W - 1, x1 + 1); x++) used[y * W + x] = 1;
  };
  let nLines = 0, nWalls = 0;
  for (const s of hs) {
    mark(s.a, s.y0, s.b, s.y1);
    if (s.t >= wallPx) { nWalls++; wallRect(ents, P(s.a, s.y1 + 1), P(s.b + 1, s.y0)); }
    else { nLines++; const y = (s.y0 + s.y1 + 1) / 2; ents.push({ t: 'line', l: 'IMP-LINES', a: P(s.a, y), b: P(s.b + 1, y) }); }
  }
  for (const s of vs) {
    mark(s.y0, s.a, s.y1, s.b);
    if (s.t >= wallPx) { nWalls++; wallRect(ents, P(s.y0, s.b + 1), P(s.y1 + 1, s.a)); }
    else { nLines++; const x = (s.y0 + s.y1 + 1) / 2; ents.push({ t: 'line', l: 'IMP-LINES', a: P(x, s.a), b: P(x, s.b + 1) }); }
  }

  let nCurves = 0;
  if (opt.curves) {
    onStatus?.('Кривые, дуги и надписи: скелетизация…'); await tick();
    const rest = new Uint8Array(W * H);
    let cnt = 0;
    for (let i = 0; i < rest.length; i++) if (bin[i] && !used[i]) { rest[i] = 1; cnt++; }
    if (cnt) {
      dilate(rest, W, H);
      await thin(rest, W, H, onStatus);
      const polys = traceSkeleton(rest, W, H);
      for (const pl of polys) {
        if (pl.length < 2) continue;
        const len = pl.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pl[i - 1][0], p[1] - pl[i - 1][1]) : 0), 0);
        if (len < 4) continue;
        const simp = dp(pl, 0.9).map(([x, y]) => P(x + 0.5, y + 0.5));
        nCurves++;
        if (simp.length === 2) ents.push({ t: 'line', l: 'IMP-CURVES', a: simp[0], b: simp[1] });
        else ents.push({ t: 'poly', l: 'IMP-CURVES', pts: simp, closed: false });
      }
    }
  }
  return { ents, stats: { lines: nLines, walls: nWalls, curves: nCurves, threshold: thr, size: W + '×' + H } };
}

function wallRect(ents, [x0, y1], [x1, y0]) {
  const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  ents.push({ t: 'solid', l: 'IMP-WALLS-FILL', pts });
  ents.push({ t: 'poly', l: 'IMP-WALLS', pts, closed: true });
}

function otsu(g) {
  const hist = new Float64Array(256);
  for (const v of g) hist[v]++;
  const n = g.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = n - wB; if (!wF) break;
    sB += t * hist[t];
    const mB = sB / wB, mF = (sum - sB) / wF;
    const v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; thr = t; }
  }
  return Math.min(thr + 10, 230);
}

function despeckle(b, W, H) {
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (!b[i]) continue;
    if (!(b[i - 1] | b[i + 1] | b[i - W] | b[i + W] | b[i - W - 1] | b[i - W + 1] | b[i + W - 1] | b[i + W + 1])) b[i] = 0;
  }
}

// Полосы: непрерывные серии пикселей длиной ≥ minRun, сшитые по соседним строкам
function strokes(bin, W, H, minRun, horiz) {
  const N = horiz ? H : W, L = horiz ? W : H;
  const at = horiz ? (r, c) => bin[r * W + c] : (r, c) => bin[c * W + r];
  let open = [];
  const done = [];
  for (let r = 0; r <= N; r++) {
    const runs = [];
    if (r < N) {
      let c = 0;
      while (c < L) {
        if (!at(r, c)) { c++; continue; }
        const s = c; while (c < L && at(r, c)) c++;
        if (c - s >= minRun) runs.push([s, c - 1]);
      }
    }
    const next = [];
    const taken = new Set();
    for (const st of open) {
      let hit = -1;
      for (let j = 0; j < runs.length; j++) {
        if (taken.has(j)) continue;
        const [a, b] = runs[j];
        if (Math.abs(a - st.a) <= 3 && Math.abs(b - st.b) <= 3) { hit = j; break; }
      }
      if (hit >= 0) {
        taken.add(hit);
        const [a, b] = runs[hit];
        st.sa += a; st.sb += b; st.n++; st.y1 = r;
        next.push(st);
      } else done.push(st);
    }
    runs.forEach(([a, b], j) => { if (!taken.has(j)) next.push({ a, b, sa: a, sb: b, n: 1, y0: r, y1: r }); });
    open = next;
  }
  return done.map((s) => ({ a: Math.round(s.sa / s.n), b: Math.round(s.sb / s.n), y0: s.y0, y1: s.y1, t: s.y1 - s.y0 + 1 }))
    .filter((s) => s.b - s.a + 1 >= Math.max(minRun, s.t * 2.5));
}

// Расширение 3×3: закрывает разрывы в тонких сглаженных линиях перед скелетизацией
function dilate(b, W, H) {
  const src = b.slice();
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (src[i]) continue;
    if (src[i - 1] | src[i + 1] | src[i - W] | src[i + W] | src[i - W - 1] | src[i - W + 1] | src[i + W - 1] | src[i + W + 1]) b[i] = 1;
  }
}

// Утончение Чжана — Суэня
async function thin(b, W, H, onStatus) {
  let changed = true, it = 0;
  const del = [];
  while (changed && it < 40) {
    changed = false; it++;
    for (let pass = 0; pass < 2; pass++) {
      del.length = 0;
      for (let y = 1; y < H - 1; y++) {
        const row = y * W;
        for (let x = 1; x < W - 1; x++) {
          const i = row + x;
          if (!b[i]) continue;
          const p2 = b[i - W], p3 = b[i - W + 1], p4 = b[i + 1], p5 = b[i + W + 1], p6 = b[i + W], p7 = b[i + W - 1], p8 = b[i - 1], p9 = b[i - W - 1];
          const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
          if (B < 2 || B > 6) continue;
          const A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
          if (A !== 1) continue;
          if (pass === 0 ? (p2 * p4 * p6 || p4 * p6 * p8) : (p2 * p4 * p8 || p2 * p6 * p8)) continue;
          del.push(i);
        }
      }
      if (del.length) { changed = true; for (const i of del) b[i] = 0; }
    }
    if (it % 3 === 0) { onStatus?.(`Скелетизация: проход ${it}`); await tick(); }
  }
}

function traceSkeleton(b, W, H) {
  const N8 = [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1];
  const deg = (i) => { let d = 0; for (const o of N8) if (b[i + o]) d++; return d; };
  const seen = new Uint8Array(W * H);
  const polys = [];
  const walk = (i) => {
    const pts = [[i % W, (i / W) | 0]];
    seen[i] = 1;
    let cur = i;
    for (;;) {
      let nxt = -1;
      for (const o of N8) { const j = cur + o; if (b[j] && !seen[j]) { nxt = j; break; } }
      if (nxt < 0) break;
      seen[nxt] = 1;
      pts.push([nxt % W, (nxt / W) | 0]);
      cur = nxt;
      if (deg(cur) > 2) break;
    }
    return pts;
  };
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (b[i] && !seen[i] && deg(i) === 1) polys.push(walk(i));
  }
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (b[i] && !seen[i]) polys.push(walk(i));
  }
  return polys;
}

function dp(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, z] = st.pop();
    const [ax, ay] = pts[a], [zx, zy] = pts[z];
    const L = Math.hypot(zx - ax, zy - ay) || 1;
    let md = 0, mi = -1;
    for (let i = a + 1; i < z; i++) {
      const d = Math.abs((zy - ay) * pts[i][0] - (zx - ax) * pts[i][1] + zx * ay - zy * ax) / L;
      if (d > md) { md = d; mi = i; }
    }
    if (md > eps) { keep[mi] = 1; st.push([a, mi], [mi, z]); }
  }
  return pts.filter((_, i) => keep[i]);
}

export function entsBBox(ents) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const p = (q) => { x0 = Math.min(x0, q[0]); y0 = Math.min(y0, q[1]); x1 = Math.max(x1, q[0]); y1 = Math.max(y1, q[1]); };
  for (const e of ents) {
    if (e.pts) e.pts.forEach(p);
    if (e.a) { p(e.a); p(e.b); }
    if (e.c) { p([e.c[0] - e.r, e.c[1] - e.r]); p([e.c[0] + e.r, e.c[1] + e.r]); }
    if (e.p) p(e.p);
  }
  return isFinite(x0) ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 1000, y1: 1000 };
}

export function scaleEnts(ents, f) {
  const s = (q) => [q[0] * f, q[1] * f];
  for (const e of ents) {
    if (e.pts) e.pts = e.pts.map(s);
    if (e.a) { e.a = s(e.a); e.b = s(e.b); }
    if (e.c) { e.c = s(e.c); e.r *= f; }
    if (e.p) { e.p = s(e.p); e.h *= f; }
  }
}
