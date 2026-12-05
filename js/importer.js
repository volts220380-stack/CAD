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
  if (opt.invert) for (let i = 0; i < gray.length; i++) gray[i] = 255 - gray[i];
  const thr = opt.threshold > 0 ? opt.threshold : otsu(gray);
  const bin = new Uint8Array(W * H);
  for (let i = 0; i < bin.length; i++) bin[i] = gray[i] < thr;
  // гистерезис: бледные пиксели тонких сглаженных линий присоединяем к уверенно тёмным
  const weakThr = thr + (255 - thr) * 0.8;
  for (let pass = 0; pass < 6; pass++) {
    let grew = 0;
    const fwd = pass % 2 === 0;
    for (let yy = 1; yy < H - 1; yy++) {
      const y = fwd ? yy : H - 1 - yy;
      for (let xx = 1; xx < W - 1; xx++) {
        const x = fwd ? xx : W - 1 - xx;
        const i = y * W + x;
        if (bin[i] || gray[i] >= weakThr) continue;
        if (bin[i - 1] | bin[i + 1] | bin[i - W] | bin[i + W] | bin[i - W - 1] | bin[i - W + 1] | bin[i + W - 1] | bin[i + W + 1]) { bin[i] = 1; grew++; }
      }
    }
    if (!grew) break;
  }
  despeckle(bin, W, H);

  const k = mmPerPx * drawScale; // пиксель → мм натуры
  const P = (x, y) => [x * k, (H - y) * k];
  const ents = [];

  // 1. Тексты (OCR): вставляем как TEXT и убираем их пиксели из трассировки
  let nText = 0;
  if (opt.ocr) {
    const lines = await ocrLines(canvas, opt, onStatus);
    for (const ln of lines) {
      const pad = Math.max(2, Math.round(ln.h * 0.2));
      eraseInside(bin, W, H, ln.box[0] - pad, ln.box[1] - pad, ln.box[2] + pad, ln.box[3] + pad);
      ents.push({ t: 'text', l: 'IMP-TEXT', p: P(ln.p[0], ln.p[1]), h: ln.h * k, s: ln.text, rot: ln.rot, al: 'bl' });
      nText++;
    }
  }

  // 2. Стены: толстые горизонтальные и вертикальные полосы
  onStatus?.('Ищу стены…'); await tick();
  const minRun = 8;
  const hs = strokes(bin, W, H, minRun, true);
  const vs = strokes(bin, W, H, minRun, false);
  const th = hs.concat(vs).map((s) => s.t).sort((a, b) => a - b);
  const med = th.length ? th[Math.floor(th.length / 2)] : 2;
  const wallPx = Math.max(med * 2.5, 5);
  const thin = bin.slice();
  const clear = (x0, y0, x1, y1) => {
    for (let y = Math.max(0, y0); y <= Math.min(H - 1, y1); y++) thin.fill(0, y * W + Math.max(0, x0), y * W + Math.min(W - 1, x1) + 1);
  };
  let nWalls = 0;
  for (const s of hs) if (s.t >= wallPx) { nWalls++; clear(s.a, s.y0, s.b, s.y1); wallRect(ents, P(s.a, s.y1 + 1), P(s.b + 1, s.y0)); }
  for (const s of vs) if (s.t >= wallPx) { nWalls++; clear(s.y0, s.a, s.y1, s.b); wallRect(ents, P(s.y0, s.b + 1), P(s.y1 + 1, s.a)); }
  // остатки по краям стен (сглаживание) не должны давать ложных линий
  for (let i = 0; i < W * H; i++) if (thin[i] && !bin[i]) thin[i] = 0;

  // 3. Всё тонкое: скелет → полилинии → отрезки, дуги, окружности
  onStatus?.('Скелетизация линий и дуг…'); await tick();
  dilate(thin, W, H);
  await thinZS(thin, W, H, onStatus);
  let polys = traceSkeleton(thin, W, H).filter((p) => p.length >= 3);
  onStatus?.('Сшиваю разрывы…'); await tick();
  polys = joinPolylines(polys, Math.max(4, med * 2));
  onStatus?.('Распознаю отрезки и дуги…'); await tick();
  const segs = [];
  const arcs = [];
  let nArcs = 0, nCurves = 0;
  for (const pl of polys) {
    if (pathLen(pl) < Math.max(6, med * 3)) continue;
    for (const piece of classify(pl)) {
      if (piece.t === 'arc' || piece.t === 'circle') arcs.push(piece);
      else if (piece.t === 'line') segs.push(piece);
      else {
        nCurves++;
        ents.push({ t: 'poly', l: 'IMP-CURVES', pts: piece.pts.map(([x, y]) => P(x, y)), closed: false });
      }
    }
  }
  for (const piece of mergeArcs(arcs)) {
    {
      {
        nArcs++;
        const c = P(piece.c[0], piece.c[1]);
        if (piece.t === 'circle') ents.push({ t: 'circle', l: 'IMP-CURVES', c, r: piece.r * k });
        else {
          const sw = piece.a1 - piece.a0, a0 = (((-piece.a1) % 360) + 360) % 360;
          ents.push({ t: 'arc', l: 'IMP-CURVES', c, r: piece.r * k, a0, a1: a0 + sw });
        }
      }
    }
  }
  const lines = mergeLines(segs);
  for (const s of lines) ents.push({ t: 'line', l: 'IMP-LINES', a: P(s.a[0], s.a[1]), b: P(s.b[0], s.b[1]) });
  return { ents, stats: { lines: lines.length, walls: nWalls, arcs: nArcs, curves: nCurves, texts: nText, threshold: thr, size: W + '×' + H } };
}

// ---------- OCR (Tesseract.js, русский + английский) ----------
let tessWorker = null;
export async function ocrLines(canvas, opt, onStatus) {
  onStatus?.('OCR: загружаю распознавание текста (первый раз ~15 МБ)…');
  if (!tessWorker) {
    const T = (await import('https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.esm.min.js')).default;
    tessWorker = await T.createWorker(['rus', 'eng'], 1, {
      logger: (m) => { if (m.status === 'recognizing text') onStatus?.(`OCR: ${Math.round(m.progress * 100)}%`); },
    });
  }
  await tessWorker.setParameters({ tessedit_pageseg_mode: '11', preserve_interword_spaces: '1' });
  const W = canvas.width, H = canvas.height;
  const out = [];
  const collect = (data, map, sc = 1) => {
    for (const b of data.blocks || []) for (const par of b.paragraphs) for (const ln of par.lines) {
      const words = ln.words.filter((w) => /^№$/.test(w.text.trim()) || (w.confidence >= (w.text.length >= 3 ? 40 : 60) && /[\p{L}\p{N}]/u.test(w.text)));
      if (!words.length) continue;
      // строку разбиваем на группы слов без больших пробелов
      let group = [];
      const flush = () => {
        if (!group.length) return;
        const text = group.map((w) => w.text).join(' ').trim()
          .replace(/^[^\p{L}\p{N}№]+/u, '').replace(/[NМ]º|N°|Ne(?=\s*\d)/g, '№').replace(/№\s*(\d)/g, '№ $1')
          .replace(/(\d)\s*[мm]\s*[?2²'"°*]+/g, '$1 м²').replace(/\b[мm][?2'"*](?=\s|$)/g, 'м²').replace(/[|]/g, '');
        const conf = group.reduce((s, w) => s + w.confidence, 0) / group.length;
        const x0 = Math.min(...group.map((w) => w.bbox.x0)), x1 = Math.max(...group.map((w) => w.bbox.x1));
        const y0 = Math.min(...group.map((w) => w.bbox.y0)), y1 = Math.max(...group.map((w) => w.bbox.y1));
        const hh = y1 - y0;
        group = [];
        if (!text || (text.length === 1 && conf < 85)) return;
        if (/^\d$/.test(text)) return; // одиночная цифра — почти всегда шум (переплёты окон, значки)
        if (text === '№') return;
        if (/^[a-z]{1,3}$/i.test(text) && conf < 90) return; // латинские обрывки — шум
        if (opt.cyrillic && !/[а-яё]/i.test(text) && !/^[\d№.,:×x\-+ ]+$/i.test(text) && conf < 88) return;
        // осмысленная надпись: слово от 3 букв, «№ N» или число от 2 цифр (обрывки вроде «та №» — шум)
        if (opt.cyrillic && !/[а-яё]{3,}/i.test(text) && !/№\s*\d/.test(text) && !/\d{2,}/.test(text)) return;
        if (hh / sc < 5 || hh / sc > Math.min(W, H) * 0.08) return;
        const base = ln.baseline && ln.baseline.y0 > y0 ? Math.min(y1, ln.baseline.y0 + ((ln.baseline.y1 - ln.baseline.y0) * (x0 - ln.baseline.x0)) / Math.max(1, ln.baseline.x1 - ln.baseline.x0)) : y1 - hh * 0.2;
        const cap = Math.max(3, (base - y0) * 0.95);
        out.push(map({ text, conf, x0, y0, x1, y1, base, cap }));
      };
      for (const w of words) {
        const prev = group.at(-1);
        if (prev && w.bbox.x0 - prev.bbox.x1 > (prev.bbox.y1 - prev.bbox.y0) * 1.6) flush();
        group.push(w);
      }
      flush();
    }
  };
  onStatus?.('OCR: горизонтальные надписи…');
  // мелкий текст распознаётся лучше на увеличенном изображении
  const up = Math.max(1, Math.min(2, 3200 / Math.max(W, H)));
  let big = canvas;
  if (up > 1.05) {
    big = document.createElement('canvas'); big.width = Math.round(W * up); big.height = Math.round(H * up);
    const bx = big.getContext('2d'); bx.imageSmoothingQuality = 'high'; bx.drawImage(canvas, 0, 0, big.width, big.height);
  }
  const r1 = await tessWorker.recognize(big, {}, { blocks: true });
  collect(r1.data, (t) => ({ text: t.text, conf: t.conf, box: [t.x0 / up, t.y0 / up, t.x1 / up, t.y1 / up], p: [t.x0 / up, t.base / up], h: t.cap / up, rot: 0 }), up);
  if (opt.whiteText) {
    // второй проход: светлые подписи с тёмной обводкой (SCADA, рендеры) → чёрный текст на белом
    onStatus?.('OCR: светлые подписи…');
    const wc = document.createElement('canvas'); wc.width = big.width; wc.height = big.height;
    const wx = wc.getContext('2d'); wx.drawImage(big, 0, 0);
    const id = wx.getImageData(0, 0, wc.width, wc.height), dd = id.data;
    for (let i = 0; i < dd.length; i += 4) { const v = dd[i] * 0.299 + dd[i + 1] * 0.587 + dd[i + 2] * 0.114 > 212 ? 0 : 255; dd[i] = dd[i + 1] = dd[i + 2] = v; }
    wx.putImageData(id, 0, 0);
    const first = out.length;
    const r3 = await tessWorker.recognize(wc, {}, { blocks: true });
    collect(r3.data, (t) => ({ text: t.text, conf: t.conf, box: [t.x0 / up, t.y0 / up, t.x1 / up, t.y1 / up], p: [t.x0 / up, t.base / up], h: t.cap / up, rot: 0 }), up);
    // слияние: из пересекающихся оставляем более уверенную и длинную надпись
    const score = (q) => q.conf * Math.min(1, q.text.length / 6);
    const inter = (a, b) => !(a.box[2] < b.box[0] || a.box[0] > b.box[2] || a.box[3] < b.box[1] || a.box[1] > b.box[3]);
    for (let i = out.length - 1; i >= first; i--) {
      const w = out[i];
      const j = out.slice(0, first).findIndex((q) => q && inter(q, w));
      if (j < 0) continue;
      if (score(w) > score(out[j])) out[j] = w;
      out.splice(i, 1);
    }
  }
  if (opt.ocrVertical) {
    onStatus?.('OCR: вертикальные надписи…');
    const R = document.createElement('canvas');
    R.width = H; R.height = W;
    const c = R.getContext('2d');
    c.translate(H, 0); c.rotate(Math.PI / 2); c.drawImage(canvas, 0, 0);
    const r2 = await tessWorker.recognize(R, {}, { blocks: true });
    const before = out.length;
    // в повёрнутом x' = H - y, y' = x  →  исходные x = y', y = H - x'
    collect(r2.data, (t) => ({ text: t.text, conf: t.conf, box: [t.y0, H - t.x1, t.y1, H - t.x0], p: [t.base, H - t.x0], h: t.cap, rot: 90, vert: true }));
    // убираем вертикальные «распознавания», пересекающиеся с горизонтальными
    const hor = out.slice(0, before);
    for (let i = out.length - 1; i >= before; i--) {
      const v = out[i];
      if (v.conf < 70 || hor.some((h) => !(h.box[2] < v.box[0] || h.box[0] > v.box[2] || h.box[3] < v.box[1] || h.box[1] > v.box[3]))) out.splice(i, 1);
    }
  }
  if (opt.dict) for (const o of out) o.text = fixWords(o.text);
  return out;
}

// Исправление типичных ошибок OCR по словарю названий помещений
const ROOM_WORDS = ['Туалет', 'Электрощитовая', 'Столовая', 'Серверная', 'Медпункт', 'Душевая', 'Весовая', 'Коридор', 'Кабинет', 'Лестница', 'Лестничная', 'клетка', 'Тамбур', 'Кладовая', 'Санузел', 'Холл', 'Гардероб', 'Гардеробная', 'Охраны', 'охраны', 'Пост', 'Департамент', 'Отдел', 'безопасности', 'персоналом', 'работе', 'Венткамера', 'Котельная', 'Склад', 'Архив', 'Приёмная', 'Бухгалтерия', 'Комната', 'Помещение', 'Уборочный', 'инвентарь', 'Вестибюль', 'Переговорная', 'Конференц-зал', 'Раздевалка', 'Мастерская', 'Лаборатория', 'Директор', 'Насосная', 'Электрощитовая', 'Аппаратная', 'Диспетчерская', 'Душевые', 'Мужской', 'Женский', 'Кухня', 'Гостиная', 'Спальня', 'Прихожая', 'Ванная', 'Детская', 'Гараж', 'Терраса', 'Котельная', 'Постирочная', 'Гардеробная'];
function lev(a, b) {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 9;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}
function fixWords(text) {
  return text.replace(/[\p{L}-]{5,}/gu, (w) => {
    const lw = w.toLowerCase();
    let best = null, bd = 9;
    for (const d of ROOM_WORDS) { const x = lev(lw, d.toLowerCase()); if (x < bd) { bd = x; best = d; } }
    const lim = w.length >= 9 ? 2 : 1;
    if (!best || bd === 0 || bd > lim) return w;
    return w[0] === w[0].toUpperCase() ? best[0].toUpperCase() + best.slice(1) : best.toLowerCase();
  }).replace(/[,:;.]+$/, '');
}

// Стирает связные компоненты, целиком лежащие внутри прямоугольника (буквы), не трогая линии, проходящие насквозь
function eraseInside(b, W, H, x0, y0, x1, y1) {
  x0 = Math.max(0, x0 | 0); y0 = Math.max(0, y0 | 0); x1 = Math.min(W - 1, x1 | 0); y1 = Math.min(H - 1, y1 | 0);
  const seen = new Set();
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = y * W + x;
    if (!b[i] || seen.has(i)) continue;
    const comp = [i]; seen.add(i);
    let inside = true;
    for (let q = 0; q < comp.length; q++) {
      const j = comp[q], cx = j % W, cy = (j / W) | 0;
      if (cx <= x0 || cx >= x1 || cy <= y0 || cy >= y1) inside = false;
      if (comp.length > 40000) { inside = false; break; }
      for (const o of [-1, 1, -W, W, -W - 1, -W + 1, W - 1, W + 1]) {
        const n = j + o;
        if (n >= 0 && n < W * H && b[n] && !seen.has(n)) { seen.add(n); comp.push(n); }
      }
    }
    if (inside) for (const j of comp) b[j] = 0;
  }
}

// ---------- Геометрия кривых ----------
const pathLen = (pl) => pl.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - pl[i - 1][0], p[1] - pl[i - 1][1]) : 0), 0);

export function joinPolylines(polys, gap) {
  const dirAt = (pl, end) => {
    const n = Math.min(6, pl.length - 1);
    const [a, b] = end ? [pl[pl.length - 1 - n], pl[pl.length - 1]] : [pl[n], pl[0]];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[0] - a[0]) / L, (b[1] - a[1]) / L]; // направление «наружу» из конца
  };
  let merged = true;
  const alive = polys.map((p) => p.slice());
  const cell = gap * 2;
  while (merged) {
    merged = false;
    const grid = new Map();
    alive.forEach((pl, idx) => {
      if (!pl) return;
      for (const end of [0, 1]) {
        const p = end ? pl[pl.length - 1] : pl[0];
        const key = Math.floor(p[0] / cell) + ',' + Math.floor(p[1] / cell);
        if (!grid.has(key)) grid.set(key, []);
        grid.get(key).push([idx, end]);
      }
    });
    for (let i = 0; i < alive.length; i++) {
      const A = alive[i];
      if (!A) continue;
      for (const endA of [1, 0]) {
        const pa = endA ? A[A.length - 1] : A[0];
        const da = dirAt(A, endA);
        const gx = Math.floor(pa[0] / cell), gy = Math.floor(pa[1] / cell);
        let best = null;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const [j, endB] of grid.get(gx + dx + ',' + (gy + dy)) || []) {
          if (j === i || !alive[j]) continue;
          const B = alive[j];
          const pb = endB ? B[B.length - 1] : B[0];
          const d = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]);
          if (d > gap) continue;
          const db = dirAt(B, endB);
          const dot = -(da[0] * db[0] + da[1] * db[1]); // концы должны смотреть друг на друга
          if (dot < Math.cos((35 * Math.PI) / 180)) continue;
          if (d > 1.5) { const cx = (pb[0] - pa[0]) / d, cy = (pb[1] - pa[1]) / d; if (da[0] * cx + da[1] * cy < 0.5) continue; }
          if (!best || d < best.d) best = { j, endB, d };
        }
        if (!best) continue;
        let B = alive[best.j];
        if (endA === 1) { if (best.endB === 1) B = B.slice().reverse(); alive[i] = A.concat(B); }
        else { if (best.endB === 0) B = B.slice().reverse(); alive[i] = B.concat(A); }
        alive[best.j] = null;
        merged = true;
        break;
      }
    }
  }
  return alive.filter(Boolean);
}

function fitCircle(pts) {
  let sx = 0, sy = 0;
  for (const [x, y] of pts) { sx += x; sy += y; }
  const mx = sx / pts.length, my = sy / pts.length;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of pts) {
    const u = x - mx, v = y - my;
    suu += u * u; svv += v * v; suv += u * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-9) return null;
  const b1 = 0.5 * (suuu + suvv), b2 = 0.5 * (svvv + svuu);
  const uc = (b1 * svv - b2 * suv) / det, vc = (suu * b2 - suv * b1) / det;
  const cx = uc + mx, cy = vc + my;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / pts.length);
  let e = 0;
  for (const [x, y] of pts) e += (Math.hypot(x - cx, y - cy) - r) ** 2;
  return { c: [cx, cy], r, rms: Math.sqrt(e / pts.length) };
}

// Делит полилинию в «углах» и определяет каждый кусок: отрезок, дуга, окружность или сплайн
function classify(pl) {
  const res = [];
  const closed = pl.length > 8 && Math.hypot(pl[0][0] - pl.at(-1)[0], pl[0][1] - pl.at(-1)[1]) < 3;
  if (!closed && dpIdx(pl, 1.5).length === 2) return [lineOf(pl[0], pl.at(-1))];
  const whole = tryArc(pl, closed);
  if (whole) return [whole];
  const idx = dpIdx(pl, 1.2);
  // точки излома: угол поворота между соседними сегментами DP > 30°
  const cuts = [idx[0]];
  for (let q = 1; q < idx.length - 1; q++) {
    const a = pl[idx[q - 1]], b = pl[idx[q]], c = pl[idx[q + 1]];
    const a1 = Math.atan2(b[1] - a[1], b[0] - a[0]), a2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
    let d = Math.abs(a2 - a1); if (d > Math.PI) d = 2 * Math.PI - d;
    const l1 = Math.hypot(b[0] - a[0], b[1] - a[1]), l2 = Math.hypot(c[0] - b[0], c[1] - b[1]);
    if (d > (30 * Math.PI) / 180 || (Math.max(l1, l2) > 25 && d > (12 * Math.PI) / 180 && Math.min(l1, l2) > 25)) cuts.push(idx[q]);
  }
  cuts.push(idx.at(-1));
  for (let q = 0; q < cuts.length - 1; q++) {
    const part = pl.slice(cuts[q], cuts[q + 1] + 1);
    if (part.length < 2) continue;
    const pIdx = dpIdx(part, 1.0);
    if (pIdx.length === 2) { res.push(lineOf(part[0], part.at(-1))); continue; }
    const arc = tryArc(part, false);
    if (arc) { res.push(arc); continue; }
    // ломаная: прямые звенья как отрезки
    const simp = pIdx.map((i) => part[i]);
    if (simp.length <= 4) for (let s = 0; s < simp.length - 1; s++) res.push(lineOf(simp[s], simp[s + 1]));
    else res.push({ t: 'poly', pts: simp });
  }
  return res;
}

function tryArc(pts, closed) {
  if (pts.length < 8) return null;
  const f = fitCircle(pts);
  if (!f || f.r < 4 || f.r > 4000) return null;
  if (f.rms > Math.max(0.7, f.r * 0.015)) return null;
  // угол дуги
  let prev = Math.atan2(pts[0][1] - f.c[1], pts[0][0] - f.c[0]);
  const start = prev;
  let sweep = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = Math.atan2(pts[i][1] - f.c[1], pts[i][0] - f.c[0]);
    let d = a - prev; if (d > Math.PI) d -= 2 * Math.PI; if (d < -Math.PI) d += 2 * Math.PI;
    sweep += d; prev = a;
  }
  const deg = (Math.abs(sweep) * 180) / Math.PI;
  if (closed || deg > 340) return deg > 300 ? { t: 'circle', c: f.c, r: f.r, pts } : null;
  if (deg < 20) return null;
  // дуга должна заметно отходить от хорды, иначе это прямая
  if (f.r * (1 - Math.cos(Math.abs(sweep) / 2)) < 2.5) return null;
  // углы в пиксельной системе (y вниз), по возрастанию
  let a0 = (start * 180) / Math.PI, a1 = a0 + (sweep * 180) / Math.PI;
  if (a1 < a0) [a0, a1] = [a1, a0];
  const norm = (a) => ((a % 360) + 360) % 360;
  return { t: 'arc', c: f.c, r: f.r, a0: norm(a0), a1: norm(a0) + (a1 - a0), pts };
}

// Склеивает куски одной дуги/окружности (общий центр и радиус), разорванные бледными участками
function mergeArcs(list) {
  const out = [];
  const used = new Uint8Array(list.length);
  const order = list.map((q, i) => i).sort((i, j) => list[j].pts.length - list[i].pts.length);
  for (const i of order) {
    if (used[i]) continue;
    used[i] = 1;
    let ref = list[i];
    let pts = ref.pts.slice();
    let grew = true;
    while (grew) {
      grew = false;
      for (const j of order) {
        if (used[j]) continue;
        const b = list[j];
        // куски рядом друг с другом?
        const near = b.pts.some(([x, y], q) => q % 4 === 0 && Math.hypot(x - ref.c[0], y - ref.c[1]) < ref.r * 1.6 + 4);
        if (!near) continue;
        const f2 = fitCircle(pts.concat(b.pts));
        if (!f2 || f2.rms > Math.max(1.2, f2.r * 0.025) || Math.abs(f2.r - ref.r) > ref.r * 0.2 + 2) continue;
        used[j] = 1; pts = pts.concat(b.pts); grew = true;
        const f = fitCircle(pts);
        if (f) ref = { ...ref, c: f.c, r: f.r };
      }
    }
    if (pts.length === ref.pts.length) { out.push(ref); continue; }
    // покрытие окружности по углам всех точек; самый большой пробел — «вне дуги»
    const ang = pts.map(([x, y]) => ((Math.atan2(y - ref.c[1], x - ref.c[0]) * 180) / Math.PI + 360) % 360).sort((p, q) => p - q);
    let big = 0, at = 0;
    for (let k = 0; k < ang.length; k++) {
      const gp = (k === ang.length - 1 ? ang[0] + 360 : ang[k + 1]) - ang[k];
      if (gp > big) { big = gp; at = k; }
    }
    if (big < 80) { out.push({ t: "circle", c: ref.c, r: ref.r }); continue; }
    const a0 = ang[(at + 1) % ang.length], sweep = 360 - big;
    out.push({ t: 'arc', c: ref.c, r: ref.r, a0, a1: a0 + sweep });
  }
  return out;
}

function lineOf(a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const ang = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI) % 180;
  const A = a.slice(), B = b.slice();
  if (ang < 2.5 || ang > 177.5) { const y = (A[1] + B[1]) / 2; A[1] = B[1] = y; }
  else if (Math.abs(ang - 90) < 2.5) { const x = (A[0] + B[0]) / 2; A[0] = B[0] = x; }
  return { t: 'line', a: A, b: B };
}

// Объединяет соосные отрезки, касающиеся друг друга
function mergeLines(segs) {
  const out = [];
  const groups = { h: new Map(), v: new Map() };
  for (const s of segs) {
    if (s.a[1] === s.b[1]) { const k = Math.round(s.a[1]); (groups.h.get(k) || groups.h.set(k, []).get(k)).push([Math.min(s.a[0], s.b[0]), Math.max(s.a[0], s.b[0]), s.a[1]]); }
    else if (s.a[0] === s.b[0]) { const k = Math.round(s.a[0]); (groups.v.get(k) || groups.v.set(k, []).get(k)).push([Math.min(s.a[1], s.b[1]), Math.max(s.a[1], s.b[1]), s.a[0]]); }
    else out.push(s);
  }
  for (const [dir, map] of Object.entries(groups)) {
    const keys = [...map.keys()].sort((a, b) => a - b);
    // соседние координаты (±1 px) сливаем
    const used = new Set();
    for (const k of keys) {
      if (used.has(k)) continue;
      const list = [...(map.get(k) || []), ...(used.has(k + 1) ? [] : map.get(k + 1) || [])];
      used.add(k); used.add(k + 1);
      list.sort((p, q) => p[0] - q[0]);
      const c = list.reduce((s, p) => s + p[2], 0) / list.length;
      let cur = null;
      for (const [a, b] of list) {
        if (cur && a <= cur[1] + 2.5) cur[1] = Math.max(cur[1], b);
        else { if (cur) out.push(mk(dir, cur, c)); cur = [a, b]; }
      }
      if (cur) out.push(mk(dir, cur, c));
    }
  }
  return out.filter((s) => Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]) >= 3);
  function mk(dir, [a, b], c) { return dir === 'h' ? { a: [a, c], b: [b, c] } : { a: [c, a], b: [c, b] }; }
}

export function dpIdx(pts, eps) {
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
  const r = [];
  keep.forEach((v, i) => v && r.push(i));
  return r;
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
export function dilate(b, W, H) {
  const src = b.slice();
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    if (src[i]) continue;
    if (src[i - 1] | src[i + 1] | src[i - W] | src[i + W] | src[i - W - 1] | src[i - W + 1] | src[i + W - 1] | src[i + W + 1]) b[i] = 1;
  }
}

// Утончение Чжана — Суэня
export async function thinZS(b, W, H, onStatus) {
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

export function traceSkeleton(b, W, H) {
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
    if (e.p) { e.p = s(e.p); if (e.h !== undefined) e.h *= f; }
  }
}
