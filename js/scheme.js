// Построение чертежа по распознанной схеме (3D-рендер, скриншот SCADA, фото плана):
// стены, проёмы, лестницы, подписи помещений и оборудование (блоки AutoCAD) с легендой.

// ---------- Библиотека блоков (локальные координаты в мм, точка вставки в центре) ----------
const circle = (r, c = [0, 0]) => ({ t: 'circle', l: '0', c, r });
const poly = (pts, closed = true) => ({ t: 'poly', l: '0', pts, closed });
const line = (a, b) => ({ t: 'line', l: '0', a, b });
const text = (s, p = [0, 0], h = 120) => ({ t: 'text', l: '0', p, h, s });

export const BLOCKS = {
  FIRE_SMOKE: { desc: 'Извещатель пожарный дымовой', ents: [circle(200), circle(70), line([-200, 0], [-120, 0]), line([120, 0], [200, 0])] },
  FIRE_HEAT: { desc: 'Извещатель пожарный тепловой', ents: [circle(200), poly([[0, 130], [-115, -65], [115, -65]])] },
  FIRE_FLAME: { desc: 'Извещатель пожарный пламени', ents: [circle(200), poly([[-100, -90], [0, 120], [100, -90]], false)] },
  FIRE_MCP: { desc: 'Извещатель пожарный ручной (ИПР)', ents: [poly([[-200, -200], [200, -200], [200, 200], [-200, 200]]), poly([[-90, -90], [90, -90], [90, 90], [-90, 90]]), line([-200, -200], [200, 200])] },
  FIRE_SIREN: { desc: 'Оповещатель пожарный', ents: [poly([[-200, -150], [60, -150], [200, -250], [200, 250], [60, 150], [-200, 150]])] },
  FIRE_PANEL: { desc: 'Прибор приёмно-контрольный', ents: [poly([[-350, -220], [350, -220], [350, 220], [-350, 220]]), text('ППК', [0, 0], 160)] },
  FIRE_EXIT: { desc: 'Световое табло «Выход»', ents: [poly([[-300, -120], [300, -120], [300, 120], [-300, 120]]), text('ВЫХОД', [0, 0], 110)] },
  CCTV: { desc: 'Видеокамера', ents: [poly([[-200, -110], [120, -110], [120, 110], [-200, 110]]), poly([[120, -60], [220, -140], [220, 140], [120, 60]])] },
  VENT_DIFF: { desc: 'Диффузор / решётка вентиляционная', ents: [poly([[-220, -220], [220, -220], [220, 220], [-220, 220]]), circle(160), line([-160, 0], [160, 0]), line([0, -160], [0, 160])] },
  VENT_FAN: { desc: 'Вентилятор', ents: [circle(250), poly([[0, 0], [180, 90], [180, -90]]), poly([[0, 0], [-180, 90], [-180, -90]])] },
  VENT_UNIT: { desc: 'Вентустановка / кондиционер', ents: [poly([[-450, -250], [450, -250], [450, 250], [-450, 250]]), line([-450, -250], [450, 250]), line([-450, 250], [450, -250])] },
  EQUIP: { desc: 'Прочее оборудование', ents: [circle(200), text('?', [0, 0], 220)] },
};
export const DUCT_STYLE = {
  red: { layer: 'M-DUCT-RED', desc: 'Воздуховод / трасса (красная)' },
  blue: { layer: 'M-DUCT-BLUE', desc: 'Воздуховод / трасса (синяя)' },
  green: { layer: 'M-DUCT-GREEN', desc: 'Трубопровод / трасса (зелёная)' },
  yellow: { layer: 'M-DUCT-YELLOW', desc: 'Трасса (жёлтая)' },
};
export const DEVICE_TYPES = {
  smoke_detector: 'FIRE_SMOKE', heat_detector: 'FIRE_HEAT', flame_detector: 'FIRE_FLAME', manual_call_point: 'FIRE_MCP',
  siren: 'FIRE_SIREN', panel: 'FIRE_PANEL', exit_sign: 'FIRE_EXIT', camera: 'CCTV', other: 'EQUIP',
  vent_diffuser: 'VENT_DIFF', vent_fan: 'VENT_FAN', vent_unit: 'VENT_UNIT',
};

// Раскладывает вставку блока на примитивы (для холста и скрипта .scr)
export function expandInsert(e) {
  const B = BLOCKS[e.name];
  if (!B) return [];
  const s = e.s || 1, a = ((e.rot || 0) * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
  const T = ([x, y]) => [e.p[0] + s * (x * cs - y * sn), e.p[1] + s * (x * sn + y * cs)];
  return B.ents.map((q) => {
    const o = { ...q, l: e.l };
    if (q.pts) o.pts = q.pts.map(T);
    if (q.a) { o.a = T(q.a); o.b = T(q.b); }
    if (q.c) { o.c = T(q.c); o.r = q.r * s; }
    if (q.p) { o.p = T(q.p); o.h = q.h * s; o.rot = (q.rot || 0) + (e.rot || 0); }
    return o;
  });
}

// ---------- Выпрямление перспективы (гомография по 4 точкам) ----------
function homography(src, dst) {
  // находит H: dst → src (8 неизвестных)
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = dst[i], [u, v] = src[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      for (let k = c; k < 8; k++) A[r][k] -= f * A[c][k];
      b[r] -= f * b[c];
    }
  }
  return b.map((v, i) => v / A[i][i]).concat(1);
}

// quad — 4 точки в пикселях исходника (порядок любой), outW×outH — размер результата
export function warpPerspective(srcCanvas, quad, outW, outH) {
  const c = quad.reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4], [0, 0]);
  const q = quad.slice().sort((p1, p2) => Math.atan2(p1[1] - c[1], p1[0] - c[0]) - Math.atan2(p2[1] - c[1], p2[0] - c[0]));
  // после сортировки по углу (y вниз): ЛВ, ПВ, ПН, ЛН — начиная с самой «левой верхней»
  let s0 = 0;
  q.forEach((p, i) => { if (p[0] + p[1] < q[s0][0] + q[s0][1]) s0 = i; });
  const ord = [0, 1, 2, 3].map((i) => q[(s0 + i) % 4]);
  const H = homography(ord, [[0, 0], [outW, 0], [outW, outH], [0, outH]]);
  const sw = srcCanvas.width, sh = srcCanvas.height;
  const sd = srcCanvas.getContext('2d').getImageData(0, 0, sw, sh).data;
  const out = document.createElement('canvas');
  out.width = outW; out.height = outH;
  const octx = out.getContext('2d');
  const od = octx.createImageData(outW, outH);
  for (let y = 0; y < outH; y++) for (let x = 0; x < outW; x++) {
    const w = H[6] * x + H[7] * y + 1;
    const u = (H[0] * x + H[1] * y + H[2]) / w, v = (H[3] * x + H[4] * y + H[5]) / w;
    const o = (y * outW + x) * 4;
    if (u < 0 || v < 0 || u >= sw - 1 || v >= sh - 1) { od.data[o] = od.data[o + 1] = od.data[o + 2] = 255; od.data[o + 3] = 255; continue; }
    const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0;
    for (let ch = 0; ch < 3; ch++) {
      const i00 = (y0 * sw + x0) * 4 + ch;
      const a = sd[i00] * (1 - fx) + sd[i00 + 4] * fx;
      const bb = sd[i00 + sw * 4] * (1 - fx) + sd[i00 + sw * 4 + 4] * fx;
      od.data[o + ch] = a * (1 - fy) + bb * fy;
    }
    od.data[o + 3] = 255;
  }
  octx.putImageData(od, 0, 0);
  // прямое и обратное преобразование точек: исходник ↔ выпрямленный план
  const Hf = homography([[0, 0], [outW, 0], [outW, outH], [0, outH]], ord);
  const ap = (M, x, y) => { const w = M[6] * x + M[7] * y + 1; return [(M[0] * x + M[1] * y + M[2]) / w, (M[3] * x + M[4] * y + M[5]) / w]; };
  out.toDst = (x, y) => ap(Hf, x, y);
  out.toSrc = (x, y) => ap(H, x, y);
  return out;
}

// ---------- Сборка чертежа из ответа ИИ ----------
// res: { walls, doors, windows, stairs, rooms, devices } в пикселях изображения (y вниз)
export function buildScheme(res, imgW, imgH, mmPerPx) {
  const k = mmPerPx;
  const P = (x, y) => [x * k, (imgH - y) * k];
  const tol = Math.max(4, Math.max(imgW, imgH) * 0.007);
  const ents = [];

  // 1. стены: выравнивание по осям, кластеризация, привязка концов
  let walls = (res.walls || []).map((w) => {
    let { x1, y1, x2, y2 } = w;
    const ang = Math.abs((Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI) % 180;
    let o = 'd';
    if (ang < 10 || ang > 170) { const y = (y1 + y2) / 2; y1 = y2 = y; o = 'h'; if (x1 > x2) [x1, x2] = [x2, x1]; }
    else if (Math.abs(ang - 90) < 10) { const x = (x1 + x2) / 2; x1 = x2 = x; o = 'v'; if (y1 > y2) [y1, y2] = [y2, y1]; }
    return { x1, y1, x2, y2, o, ext: w.kind === 'exterior' };
  }).filter((w) => Math.hypot(w.x2 - w.x1, w.y2 - w.y1) > tol);

  const cluster = (list, key) => {
    const vals = list.map((w) => w[key]).sort((a, b) => a - b);
    const centers = [];
    for (const v of vals) { const c = centers.at(-1); if (c && v - c.max <= tol) { c.sum += v; c.n++; c.max = v; } else centers.push({ sum: v, n: 1, max: v }); }
    const cs = centers.map((c) => c.sum / c.n);
    for (const w of list) { const c = cs.reduce((p, q) => (Math.abs(q - w[key]) < Math.abs(p - w[key]) ? q : p)); if (key === 'y1') w.y1 = w.y2 = c; else w.x1 = w.x2 = c; }
    return cs;
  };
  const hw = walls.filter((w) => w.o === 'h'), vw = walls.filter((w) => w.o === 'v');
  const ys = cluster(hw, 'y1'), xs = cluster(vw, 'x1');
  const snapTo = (v, arr) => { let best = v, d = tol * 2.2; for (const a of arr) if (Math.abs(a - v) < d) { d = Math.abs(a - v); best = a; } return best; };
  for (const w of hw) { w.x1 = snapTo(w.x1, xs); w.x2 = snapTo(w.x2, xs); }
  for (const w of vw) { w.y1 = snapTo(w.y1, ys); w.y2 = snapTo(w.y2, ys); }
  // слияние соосных перекрывающихся
  const mergeAxis = (list, cKey, aKey, bKey) => {
    const out = [];
    const by = new Map();
    for (const w of list) { const key = Math.round(w[cKey] * 10); (by.get(key) || by.set(key, []).get(key)).push(w); }
    for (const g of by.values()) {
      g.sort((p, q) => p[aKey] - q[aKey]);
      let cur = null;
      for (const w of g) {
        if (cur && w[aKey] <= cur[bKey] + tol * 0.5) { cur[bKey] = Math.max(cur[bKey], w[bKey]); cur.ext = cur.ext || w.ext; }
        else { cur = { ...w }; out.push(cur); }
      }
    }
    return out;
  };
  walls = mergeAxis(hw, 'y1', 'x1', 'x2').map((w) => ({ ...w, y2: w.y1 }))
    .concat(mergeAxis(vw, 'x1', 'y1', 'y2').map((w) => ({ ...w, x2: w.x1 })))
    .concat(walls.filter((w) => w.o === 'd'));

  // 2. проёмы: вырезаем в ближайшей стене
  const cuts = walls.map(() => []);
  const nearestWall = (x, y, o) => {
    let best = -1, bd = tol * 3;
    walls.forEach((w, i) => {
      if (o && w.o !== o) return;
      const L2 = (w.x2 - w.x1) ** 2 + (w.y2 - w.y1) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((x - w.x1) * (w.x2 - w.x1) + (y - w.y1) * (w.y2 - w.y1)) / L2));
      const d = Math.hypot(x - (w.x1 + t * (w.x2 - w.x1)), y - (w.y1 + t * (w.y2 - w.y1)));
      if (d < bd) { bd = d; best = i; }
    });
    return best;
  };
  const along = (w, x, y) => (w.o === 'v' ? y : x);
  const openings = [];
  for (const d of res.doors || []) {
    const i = nearestWall(d.x, d.y);
    if (i < 0) continue;
    const w = walls[i];
    const half = Math.max(350, Math.min(900, (d.width_mm || 900))) / 2 / k;
    const c = along(w, d.x, d.y);
    cuts[i].push([c - half, c + half]);
    openings.push({ kind: 'door', w, c, half });
  }
  for (const win of res.windows || []) {
    const i = nearestWall((win.x1 + win.x2) / 2, (win.y1 + win.y2) / 2);
    if (i < 0) continue;
    const w = walls[i];
    let a = along(w, win.x1, win.y1), b = along(w, win.x2, win.y2);
    if (a > b) [a, b] = [b, a];
    if (b - a < 300 / k) { const m = (a + b) / 2; a = m - 300 / k; b = m + 300 / k; }
    cuts[i].push([a, b]);
    openings.push({ kind: 'window', w, a, b });
  }

  // 3. отрисовка стен
  walls.forEach((w, i) => {
    const t = (w.ext ? 400 : 150) / k;
    if (w.o === 'd') {
      const L = Math.hypot(w.x2 - w.x1, w.y2 - w.y1), nx = -(w.y2 - w.y1) / L * t / 2, ny = (w.x2 - w.x1) / L * t / 2;
      const pts = [P(w.x1 + nx, w.y1 + ny), P(w.x2 + nx, w.y2 + ny), P(w.x2 - nx, w.y2 - ny), P(w.x1 - nx, w.y1 - ny)];
      ents.push({ t: 'solid', l: 'A-WALL-PATT', pts }, { t: 'poly', l: 'A-WALL', pts, closed: true });
      return;
    }
    const lo = w.o === 'h' ? w.x1 : w.y1, hi = w.o === 'h' ? w.x2 : w.y2;
    const cs = cuts[i].map(([a, b]) => [Math.max(lo, a), Math.min(hi, b)]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
    let s = lo - t / 2;
    const pieces = [];
    for (const [a, b] of cs) { if (a > s) pieces.push([s, a]); s = Math.max(s, b); }
    if (s < hi + t / 2) pieces.push([s, hi + t / 2]);
    for (const [a, b] of pieces) {
      const pts = w.o === 'h'
        ? [P(a, w.y1 - t / 2), P(b, w.y1 - t / 2), P(b, w.y1 + t / 2), P(a, w.y1 + t / 2)]
        : [P(w.x1 - t / 2, a), P(w.x1 + t / 2, a), P(w.x1 + t / 2, b), P(w.x1 - t / 2, b)];
      ents.push({ t: 'solid', l: 'A-WALL-PATT', pts }, { t: 'poly', l: 'A-WALL', pts, closed: true });
    }
  });

  // 4. двери и окна
  for (const o of openings) {
    const w = o.w, t = (w.ext ? 400 : 150) / k;
    const Q = (u, v) => (w.o === 'v' ? P(w.x1 + v, u) : P(u, w.y1 + v));
    if (o.kind === 'window') {
      for (const v of [-t / 2, -t / 6, t / 6, t / 2]) ents.push({ t: 'line', l: 'A-GLAZ', a: Q(o.a, v), b: Q(o.b, v) });
      continue;
    }
    const a = o.c - o.half, b = o.c + o.half;
    const hinge = Q(a, t / 2), leaf = Q(a, t / 2 + (b - a));
    ents.push({ t: 'line', l: 'A-DOOR', a: hinge, b: leaf });
    const r = (b - a) * k;
    // дуга от полотна к закрытому положению (в мировых координатах)
    const ang = (p) => (Math.atan2(p[1] - hinge[1], p[0] - hinge[0]) * 180) / Math.PI;
    let a0 = ang(Q(b, t / 2)), a1 = ang(leaf);
    if (((a1 - a0 + 360) % 360) > 180) [a0, a1] = [a1, a0];
    ents.push({ t: 'arc', l: 'A-DOOR', c: hinge, r, a0: (a0 + 360) % 360, a1: ((a0 + 360) % 360) + ((a1 - a0 + 360) % 360) });
  }

  // 5. лестницы
  for (const s of res.stairs || []) {
    const x0 = s.x, y0 = s.y, x1 = s.x + s.w, y1 = s.y + s.h;
    ents.push({ t: 'poly', l: 'A-FLOR-STRS', pts: [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)], closed: true });
    const vert = s.h > s.w, n = Math.max(3, Math.round((vert ? s.h : s.w) * k / 300));
    for (let i = 1; i < n; i++) {
      const f = i / n;
      ents.push(vert ? { t: 'line', l: 'A-FLOR-STRS', a: P(x0, y0 + f * s.h), b: P(x1, y0 + f * s.h) } : { t: 'line', l: 'A-FLOR-STRS', a: P(x0 + f * s.w, y0), b: P(x0 + f * s.w, y1) });
    }
  }

  // 6. подписи помещений
  for (const r of res.rooms || []) {
    if (!r.name) continue;
    const lines = String(r.name).split(/\n/);
    lines.forEach((s, i) => ents.push({ t: 'text', l: 'A-AREA-IDEN', p: P(r.x, r.y + (i - (lines.length - 1) / 2) * 260 / k), h: 220, s, bg: true }));
  }

  // 6б. распознанные надписи (OCR) — с их реальной высотой и положением
  for (const t of res.texts || []) ents.push({ t: 'text', l: 'A-AREA-IDEN', p: P(t.x, t.y), h: Math.max(80, t.h * k), s: t.s, rot: t.rot || 0, al: 'bl' });

  // 7. оборудование — вставки блоков
  const counts = {};
  for (const d of res.devices || []) {
    const name = DEVICE_TYPES[d.type] || 'EQUIP';
    counts[name] = (counts[name] || 0) + 1;
    ents.push({ t: 'insert', l: /^vent_/.test(d.type) ? 'M-HVAC-EQPM' : 'E-FIRE', name, p: P(d.x, d.y), s: 1, rot: 0 });
    if (d.label) ents.push({ t: 'text', l: 'E-FIRE-IDEN', p: P(d.x + 260 / k, d.y - 260 / k), h: 150, s: String(d.label), al: 'bl' });
  }

  // 7б. воздуховоды / трубопроводы по цветным линиям
  const ductLen = {};
  for (const dct of res.ducts || []) {
    const C = DUCT_STYLE[dct.color] || DUCT_STYLE.red;
    const pts = dct.pts.map(([x, y]) => P(x, y));
    const len = pts.reduce((a, p, i) => (i ? a + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0);
    ductLen[dct.color] = (ductLen[dct.color] || 0) + len;
    ents.push({ t: 'poly', l: C.layer, pts, closed: false, w: Math.max(100, Math.min(350, (dct.width || 0) * k * 0.8)) });
  }

  // 8. легенда справа
  const names = Object.keys(counts);
  const ductNames = Object.keys(ductLen);
  if (names.length || ductNames.length) {
    const x0 = imgW * k + 1500, yTop = imgH * k;
    const rowH = 700, colW = [900, 5200, 1100];
    const total = colW.reduce((a, b) => a + b, 0);
    const T = 'A-ANNO-LEGN';
    ents.push({ t: 'text', l: T, p: [x0, yTop + 500], h: 300, s: 'Условные обозначения', al: 'bl' });
    const rows = names.length + ductNames.length + 1;
    ents.push({ t: 'poly', l: T, closed: true, pts: [[x0, yTop], [x0 + total, yTop], [x0 + total, yTop - rows * rowH], [x0, yTop - rows * rowH]] });
    for (let r = 1; r < rows; r++) ents.push({ t: 'line', l: T, a: [x0, yTop - r * rowH], b: [x0 + total, yTop - r * rowH] });
    let cx = x0;
    for (const w of colW.slice(0, -1)) { cx += w; ents.push({ t: 'line', l: T, a: [cx, yTop], b: [cx, yTop - rows * rowH] }); }
    ['Обозн.', 'Наименование', 'Кол.'].forEach((s, i) => ents.push({ t: 'text', l: T, p: [x0 + colW.slice(0, i).reduce((a, b) => a + b, 0) + colW[i] / 2, yTop - rowH / 2], h: 200, s }));
    names.forEach((n, i) => {
      const yc = yTop - (i + 1.5) * rowH;
      ents.push({ t: 'insert', l: 'A-ANNO-LEGN', name: n, p: [x0 + colW[0] / 2, yc], s: 1, rot: 0 });
      ents.push({ t: 'text', l: T, p: [x0 + colW[0] + 120, yc - 80], h: 180, s: BLOCKS[n].desc, al: 'bl' });
      ents.push({ t: 'text', l: T, p: [x0 + colW[0] + colW[1] + colW[2] / 2, yc], h: 200, s: String(counts[n]) });
    });
    ductNames.forEach((n, i) => {
      const yc = yTop - (names.length + i + 1.5) * rowH, C = DUCT_STYLE[n];
      ents.push({ t: 'poly', l: C.layer, pts: [[x0 + 150, yc], [x0 + colW[0] - 150, yc]], closed: false, w: 150 });
      ents.push({ t: 'text', l: T, p: [x0 + colW[0] + 120, yc - 80], h: 180, s: C.desc, al: 'bl' });
      ents.push({ t: 'text', l: T, p: [x0 + colW[0] + colW[1] + colW[2] / 2, yc], h: 200, s: (ductLen[n] / 1000).toFixed(1) + ' м' });
    });
  }
  return { ents, counts, ductLen };
}
