// Геометрия плана: стены, проёмы, мебель, размеры, оси.
// Все размеры в миллиметрах, ось Y направлена вверх (как в AutoCAD).

export const ROOM_TYPES = {
  hall: { label: 'Прихожая', circ: true },
  corridor: { label: 'Коридор', circ: true },
  living: { label: 'Гостиная', circ: true },
  kitchen: { label: 'Кухня' },
  dining: { label: 'Столовая', circ: true },
  bedroom: { label: 'Спальня' },
  kids: { label: 'Детская' },
  office: { label: 'Кабинет' },
  bath: { label: 'Ванная' },
  wc: { label: 'Санузел' },
  laundry: { label: 'Постирочная' },
  storage: { label: 'Кладовая' },
  boiler: { label: 'Котельная' },
  garage: { label: 'Гараж' },
  terrace: { label: 'Терраса' },
};

export const LAYERS = [
  { name: 'A-WALL', color: 7, desc: 'Стены' },
  { name: 'A-WALL-PATT', color: 8, desc: 'Заливка стен' },
  { name: 'A-DOOR', color: 3, desc: 'Двери' },
  { name: 'A-GLAZ', color: 4, desc: 'Окна' },
  { name: 'A-FURN', color: 6, desc: 'Мебель' },
  { name: 'A-FLOR-FIXT', color: 5, desc: 'Сантехника' },
  { name: 'A-FLOR-TERR', color: 8, desc: 'Терраса', ltype: 'DASHED' },
  { name: 'A-AREA-IDEN', color: 2, desc: 'Помещения и площади' },
  { name: 'A-ANNO-DIMS', color: 1, desc: 'Размеры' },
  { name: 'A-GRID', color: 1, desc: 'Оси', ltype: 'DASHED' },
  { name: 'A-ANNO-TTLB', color: 7, desc: 'Рамка и штамп' },
  { name: 'A-FLOR-STRS', color: 4, desc: 'Лестницы' },
  { name: 'E-FIRE', color: 1, desc: 'Пожарная сигнализация' },
  { name: 'E-FIRE-IDEN', color: 1, desc: 'Марки оборудования' },
  { name: 'A-ANNO-LEGN', color: 7, desc: 'Легенда' },
  { name: 'M-DUCT-RED', color: 1, desc: 'Трассы красные' },
  { name: 'M-DUCT-BLUE', color: 5, desc: 'Трассы синие' },
  { name: 'M-DUCT-GREEN', color: 3, desc: 'Трассы зелёные' },
  { name: 'M-DUCT-YELLOW', color: 2, desc: 'Трассы жёлтые' },
  { name: 'M-HVAC-EQPM', color: 4, desc: 'Вентиляционное оборудование' },
  { name: 'IMP-WALLS', color: 7, desc: 'Импорт: стены', imp: true },
  { name: 'IMP-WALLS-FILL', color: 8, desc: 'Импорт: заливка', imp: true },
  { name: 'IMP-LINES', color: 4, desc: 'Импорт: линии', imp: true },
  { name: 'IMP-CURVES', color: 3, desc: 'Импорт: кривые', imp: true },
  { name: 'IMP-FILL', color: 8, desc: 'Импорт: штриховка', imp: true },
  { name: 'IMP-TEXT', color: 2, desc: 'Импорт: текст', imp: true },
];

const NO_WINDOW = new Set(['hall', 'corridor', 'storage', 'boiler', 'wc', 'terrace']);
const snap = (v, s = 50) => Math.round(v / s) * s;

export function normalizePlan(plan) {
  const rooms = (plan.rooms || []).map((r, i) => ({
    id: r.id || 'r' + (i + 1) + '_' + Math.random().toString(36).slice(2, 6),
    name: String(r.name || ROOM_TYPES[r.type]?.label || 'Помещение'),
    type: ROOM_TYPES[r.type] ? r.type : 'living',
    x: snap(+r.x || 0), y: snap(+r.y || 0),
    w: Math.max(600, snap(+r.w || 3000)), h: Math.max(600, snap(+r.h || 3000)),
  }));
  return {
    title: plan.title || 'План этажа',
    wallExt: +plan.wallExt || 400,
    wallInt: +plan.wallInt || 120,
    rooms,
  };
}

// ---------- Генератор без ИИ ----------
export function generatePlan(o) {
  const pub = [];
  const priv = [];
  pub.push({ type: 'hall', name: 'Прихожая', area: 7 });
  if (o.kitchenLiving) pub.push({ type: 'living', name: 'Кухня-гостиная', area: o.livingArea + 10 });
  else {
    pub.push({ type: 'living', name: 'Гостиная', area: o.livingArea });
    pub.push({ type: 'kitchen', name: 'Кухня', area: 12 });
  }
  if (o.garage) pub.push({ type: 'garage', name: 'Гараж', area: 21 });
  if (o.boiler) pub.splice(1, 0, { type: 'boiler', name: 'Котельная', area: 5 });

  for (let i = 0; i < o.bedrooms; i++) {
    const master = i === 0;
    priv.push({ type: i >= 2 ? 'kids' : 'bedroom', name: master ? 'Мастер-спальня' : (i >= 2 ? 'Детская' : 'Спальня'), area: master ? 18 : 13 });
    if (master && o.bathrooms >= 2) priv.push({ type: 'bath', name: 'Ванная мастер', area: 6 });
  }
  priv.push({ type: 'bath', name: 'Ванная', area: 6 });
  if (o.bathrooms >= 3) priv.push({ type: 'wc', name: 'Санузел', area: 3.5 });
  if (o.office) priv.push({ type: 'office', name: 'Кабинет', area: 10 });
  if (o.storage) priv.push({ type: 'storage', name: 'Гардеробная', area: 5 });

  const sum = (a) => a.reduce((s, r) => s + r.area, 0);
  const total = sum(pub) + sum(priv);
  let W = snap(Math.sqrt(total * 1.8) * 1000, 100);
  W = Math.max(W, 9000);
  const corridorD = 1500;
  const rooms = [];
  const band = (list, y0) => {
    const D = Math.max(3000, snap((sum(list) * 1e6) / W, 100));
    let x = 0;
    list.forEach((r, i) => {
      const w = i === list.length - 1 ? W - x : Math.max(1500, snap((r.area * 1e6) / D, 100));
      rooms.push({ name: r.name, type: r.type, x, y: y0, w, h: D });
      x += w;
    });
    return D;
  };
  const d1 = band(pub, 0);
  rooms.push({ name: 'Коридор', type: 'corridor', x: 0, y: d1, w: W, h: corridorD });
  band(priv, d1 + corridorD);
  if (o.terrace) {
    const lv = rooms.find((r) => r.type === 'living');
    rooms.push({ name: 'Терраса', type: 'terrace', x: lv.x, y: -3000, w: lv.w, h: 3000 });
  }
  return normalizePlan({ title: o.title || 'План 1 этажа', rooms });
}

// ---------- Сегменты стен ----------
function buildSegments(rooms) {
  const segs = [];
  for (const orient of ['h', 'v']) {
    const lines = new Map();
    for (const r of rooms) {
      const e = orient === 'h'
        ? [[r.y, r.x, r.x + r.w, +1], [r.y + r.h, r.x, r.x + r.w, -1]]
        : [[r.x, r.y, r.y + r.h, +1], [r.x + r.w, r.y, r.y + r.h, -1]];
      for (const [c, a, b, side] of e) {
        if (!lines.has(c)) lines.set(c, []);
        lines.get(c).push({ a, b, side, room: r });
      }
    }
    for (const [c, list] of lines) {
      const pts = [...new Set(list.flatMap((e) => [e.a, e.b]))].sort((p, q) => p - q);
      let cur = null;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1], m = (a + b) / 2;
        // side +1: помещение «выше/правее» линии; -1: «ниже/левее»
        const pos = list.find((e) => e.side === 1 && e.a <= m && e.b >= m)?.room || null;
        const neg = list.find((e) => e.side === -1 && e.a <= m && e.b >= m)?.room || null;
        const P = pos && pos.type !== 'terrace' ? pos : null;
        const N = neg && neg.type !== 'terrace' ? neg : null;
        if (!P && !N) { cur = null; continue; }
        const key = (P?.id || '-') + '|' + (N?.id || '-');
        if (cur && cur.key === key && cur.b === a) { cur.b = b; continue; }
        cur = { orient, c, a, b, key, pos: P, neg: N, ext: !(P && N), terrPos: pos?.type === 'terrace' ? pos : null, terrNeg: neg?.type === 'terrace' ? neg : null };
        segs.push(cur);
      }
    }
  }
  return segs;
}

// ---------- Проёмы: двери и окна ----------
function placeOpenings(plan, segs) {
  const rooms = plan.rooms.filter((r) => r.type !== 'terrace');
  const openings = [];
  if (!rooms.length) return openings;
  const circ = (r) => !!ROOM_TYPES[r.type].circ;
  const weight = (p, q) => {
    if (circ(p) && circ(q)) return 1;
    if ((p.type === 'kitchen' && (q.type === 'living' || q.type === 'dining')) || (q.type === 'kitchen' && (p.type === 'living' || p.type === 'dining'))) return 1;
    if (circ(p) || circ(q)) return 2;
    if ((p.type === 'bedroom' && ['bath', 'storage'].includes(q.type)) || (q.type === 'bedroom' && ['bath', 'storage'].includes(p.type))) return 3;
    if (p.type === 'garage' || q.type === 'garage') return 4;
    return 8;
  };
  const cand = new Map();
  for (const s of segs) {
    if (s.ext || s.b - s.a < 1000) continue;
    const k = [s.pos.id, s.neg.id].sort().join('|');
    if (!cand.has(k) || cand.get(k).b - cand.get(k).a < s.b - s.a) cand.set(k, s);
  }
  // Прим: остовное дерево от прихожей
  const root = rooms.find((r) => r.type === 'hall') || rooms.find((r) => r.type === 'corridor') || rooms.find((r) => r.type === 'living') || rooms[0];
  const inTree = new Set([root.id]);
  for (;;) {
    let best = null;
    for (const s of cand.values()) {
      const a = inTree.has(s.pos.id), b = inTree.has(s.neg.id);
      if (a === b) continue;
      const w = weight(s.pos, s.neg);
      if (!best || w < best.w) best = { s, w, into: a ? s.neg : s.pos };
    }
    if (!best) break;
    inTree.add(best.into.id);
    const s = best.s;
    const wide = best.w === 1 && s.b - s.a > 2600 && (s.pos.type !== 'hall' && s.neg.type !== 'hall');
    const width = wide ? 1600 : (s.pos.type === 'garage' || s.neg.type === 'garage' ? 900 : 800);
    openings.push({ seg: s, kind: wide ? 'arch' : 'door', width, center: doorPos(s, width), into: best.into });
  }
  // Входная дверь
  const extSegs = segs.filter((s) => s.ext);
  const entry = extSegs.filter((s) => (s.pos || s.neg) === root && !(s.terrPos || s.terrNeg)).sort((p, q) => (q.b - q.a) - (p.b - p.a))[0];
  if (entry) openings.push({ seg: entry, kind: 'door', width: 1000, center: (entry.a + entry.b) / 2, into: root, entry: true });
  // Гаражные ворота
  for (const g of rooms.filter((r) => r.type === 'garage')) {
    const s = extSegs.filter((s) => (s.pos || s.neg) === g).sort((p, q) => (q.b - q.a) - (p.b - p.a))[0];
    if (s && s.b - s.a >= 3200) openings.push({ seg: s, kind: 'gate', width: Math.min(3000, s.b - s.a - 600), center: (s.a + s.b) / 2, into: g });
  }
  // Выход на террасу и окна
  for (const s of extSegs) {
    const room = s.pos || s.neg;
    if (openings.some((o) => o.seg === s)) continue;
    const len = s.b - s.a;
    if (s.terrPos || s.terrNeg) {
      if (len >= 2000) openings.push({ seg: s, kind: 'slide', width: Math.min(2400, len - 800), center: (s.a + s.b) / 2, into: room });
      continue;
    }
    if (NO_WINDOW.has(room.type) || room.type === 'garage' || len < 1300) continue;
    const n = len > 5200 ? 2 : 1;
    const w = room.type === 'bath' ? 700 : Math.min(1800, Math.max(900, snap(len * 0.4 / n, 100)));
    for (let i = 0; i < n; i++) openings.push({ seg: s, kind: 'window', width: w, center: s.a + (len * (2 * i + 1)) / (2 * n), into: room });
  }
  return openings;
}

function doorPos(s, w) {
  // дверь у края сегмента, с отступом от угла
  const off = 250;
  if (s.b - s.a < w + 2 * off) return (s.a + s.b) / 2;
  return s.a + off + w / 2;
}

// ---------- Генерация примитивов чертежа ----------
export function buildDrawing(planIn) {
  const plan = normalizePlan(planIn);
  const ents = [];
  const add = (e) => ents.push(e);
  const segs = buildSegments(plan.rooms);
  const openings = placeOpenings(plan, segs);

  // стены с вырезами под проёмы
  for (const s of segs) {
    const t = s.ext ? plan.wallExt : plan.wallInt;
    const ops = openings.filter((o) => o.seg === s).map((o) => [o.center - o.width / 2, o.center + o.width / 2]).sort((p, q) => p[0] - q[0]);
    let a = s.a;
    const pieces = [];
    for (const [oa, ob] of ops) { if (oa > a) pieces.push([a, oa]); a = Math.max(a, ob); }
    if (a < s.b) pieces.push([a, s.b]);
    for (const [pa, pb] of pieces) {
      const ea = pa === s.a ? pa - t / 2 : pa;
      const eb = pb === s.b ? pb + t / 2 : pb;
      const pts = s.orient === 'h'
        ? [[ea, s.c - t / 2], [eb, s.c - t / 2], [eb, s.c + t / 2], [ea, s.c + t / 2]]
        : [[s.c - t / 2, ea], [s.c + t / 2, ea], [s.c + t / 2, eb], [s.c - t / 2, eb]];
      add({ t: 'solid', l: 'A-WALL-PATT', pts });
      add({ t: 'poly', l: 'A-WALL', pts, closed: true });
    }
  }

  // проёмы
  for (const o of openings) drawOpening(add, o, o.seg.ext ? plan.wallExt : plan.wallInt);

  // терраса
  for (const r of plan.rooms.filter((r) => r.type === 'terrace')) {
    add({ t: 'poly', l: 'A-FLOR-TERR', pts: rect(r.x, r.y, r.w, r.h), closed: true });
    for (let x = r.x + 150; x < r.x + r.w; x += 150) add({ t: 'line', l: 'A-FLOR-TERR', a: [x, r.y], b: [x, r.y + r.h] });
  }

  // мебель и подписи
  for (const r of plan.rooms) {
    const t = r.type === 'terrace' ? 0 : plan.wallInt / 2 + 30;
    const inner = { x0: r.x + t, y0: r.y + t, x1: r.x + r.w - t, y1: r.y + r.h - t };
    const roomOps = openings.filter((o) => o.seg.pos === r || o.seg.neg === r || o.seg.terrPos === r || o.seg.terrNeg === r);
    furnish(add, r, inner, roomOps);
    const area = ((r.w - (r.type === 'terrace' ? 0 : plan.wallInt)) * (r.h - (r.type === 'terrace' ? 0 : plan.wallInt)) / 1e6).toFixed(1);
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
    const h = Math.min(250, Math.max(140, Math.min(r.w, r.h) / 18));
    add({ t: 'text', l: 'A-AREA-IDEN', p: [cx, cy + h * 0.7], h, s: r.name, bg: true });
    add({ t: 'text', l: 'A-AREA-IDEN', p: [cx, cy - h * 0.8], h: h * 0.85, s: area + ' м²', bg: true });
  }

  const bb = bbox(plan.rooms.filter((r) => r.type !== 'terrace').length ? plan.rooms.filter((r) => r.type !== 'terrace') : plan.rooms);
  if (bb) annotate(add, plan, bb);
  return { plan, ents, bbox: entsBBox(ents), openings, segs };
}

const rect = (x, y, w, h) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

function drawOpening(add, o, t) {
  const s = o.seg, w = o.width, c = o.center;
  const H = s.orient === 'h';
  const P = (u, v) => (H ? [u, s.c + v] : [s.c + v, u]); // u — вдоль стены, v — поперёк
  const a = c - w / 2, b = c + w / 2;
  // торцы проёма
  add({ t: 'line', l: 'A-WALL', a: P(a, -t / 2), b: P(a, t / 2) });
  add({ t: 'line', l: 'A-WALL', a: P(b, -t / 2), b: P(b, t / 2) });
  if (o.kind === 'window') {
    for (const v of [-t / 2, -t / 6, t / 6, t / 2]) add({ t: 'line', l: 'A-GLAZ', a: P(a, v), b: P(b, v) });
    return;
  }
  if (o.kind === 'arch') return;
  const dir = s.pos === o.into || s.terrPos === o.into ? 1 : -1; // сторона, куда открывается
  if (o.kind === 'gate') {
    add({ t: 'poly', l: 'A-DOOR', pts: [P(a, dir * t / 2), P(b, dir * t / 2), P(b, dir * (t / 2 + 60)), P(a, dir * (t / 2 + 60))], closed: true });
    add({ t: 'line', l: 'A-DOOR', a: P(a, dir * (t / 2 + 60)), b: P(a, dir * (t / 2 + 600)) });
    add({ t: 'line', l: 'A-DOOR', a: P(b, dir * (t / 2 + 60)), b: P(b, dir * (t / 2 + 600)) });
    return;
  }
  if (o.kind === 'slide') {
    add({ t: 'line', l: 'A-DOOR', a: P(a, -30), b: P(c + 50, -30) });
    add({ t: 'line', l: 'A-DOOR', a: P(c - 50, 30), b: P(b, 30) });
    add({ t: 'line', l: 'A-GLAZ', a: P(a, -t / 2), b: P(b, -t / 2) });
    add({ t: 'line', l: 'A-GLAZ', a: P(a, t / 2), b: P(b, t / 2) });
    return;
  }
  // распашная дверь: полотно + дуга
  const v0 = dir * t / 2;
  const hinge = P(a, v0);
  const leafEnd = P(a, v0 + dir * w);
  add({ t: 'poly', l: 'A-DOOR', pts: [hinge, leafEnd, P(a + 40, v0 + dir * w), P(a + 40, v0)], closed: true });
  let a0, a1;
  if (H) [a0, a1] = dir > 0 ? [0, 90] : [270, 360];
  else [a0, a1] = dir > 0 ? [0, 90] : [90, 180];
  add({ t: 'arc', l: 'A-DOOR', c: hinge, r: w, a0, a1 });
}

// ---------- Мебель ----------
function furnish(add, r, inn, ops) {
  const iw = inn.x1 - inn.x0, ih = inn.y1 - inn.y0;
  if (iw < 900 || ih < 900) return;
  const sides = ['bottom', 'top', 'left', 'right'].map((side) => {
    const len = side === 'bottom' || side === 'top' ? iw : ih;
    let doors = 0, wins = 0;
    for (const o of ops) {
      const s = o.seg;
      const match = (side === 'bottom' && s.orient === 'h' && Math.abs(s.c - r.y) < 1) || (side === 'top' && s.orient === 'h' && Math.abs(s.c - (r.y + r.h)) < 1) ||
        (side === 'left' && s.orient === 'v' && Math.abs(s.c - r.x) < 1) || (side === 'right' && s.orient === 'v' && Math.abs(s.c - (r.x + r.w)) < 1);
      if (match) { if (o.kind === 'window') wins++; else doors++; }
    }
    return { side, len, score: -doors * 100 - wins * 3 + len / 1000 };
  }).sort((p, q) => q.score - p.score);
  const side = sides[0].side;
  const W = side === 'bottom' || side === 'top' ? iw : ih;
  const D = side === 'bottom' || side === 'top' ? ih : iw;
  const T = (u, v) => {
    switch (side) {
      case 'bottom': return [inn.x0 + u, inn.y0 + v];
      case 'top': return [inn.x1 - u, inn.y1 - v];
      case 'left': return [inn.x0 + v, inn.y1 - u];
      default: return [inn.x1 - v, inn.y0 + u];
    }
  };
  const F = 'A-FURN', X = 'A-FLOR-FIXT';
  const box = (u, v, w, d, l = F) => add({ t: 'poly', l, pts: [T(u, v), T(u + w, v), T(u + w, v + d), T(u, v + d)], closed: true });
  const line = (u1, v1, u2, v2, l = F) => add({ t: 'line', l, a: T(u1, v1), b: T(u2, v2) });
  const circ = (u, v, rad, l = F) => add({ t: 'circle', l, c: T(u, v), r: rad });
  const ell = (u, v, rx, ry, l = X) => add({ t: 'poly', l, closed: true, pts: Array.from({ length: 20 }, (_, i) => T(u + rx * Math.cos((i / 20) * Math.PI * 2), v + ry * Math.sin((i / 20) * Math.PI * 2))) });
  const fits = (w, d) => w <= W && d <= D;
  const mid = W / 2;

  switch (r.type) {
    case 'bedroom': case 'kids': {
      const bw = r.type === 'kids' || W < 3000 ? 900 : 1600;
      if (!fits(bw + 200, 2300)) return;
      const u = r.type === 'kids' ? 100 : mid - bw / 2;
      box(u, 0, bw, 2000); box(u, 0, bw, 250);
      const pw = bw > 1000 ? (bw - 200) / 2 : bw - 200;
      box(u + 100, 300, pw, 450); if (bw > 1000) box(u + 100 + pw, 300, pw, 450);
      line(u, 1100, u + bw, 1100);
      if (u - 500 >= 0) box(u - 500, 0, 450, 400);
      if (u + bw + 500 <= W) box(u + bw + 50, 0, 450, 400);
      if (D > 3200 && W > 1800) { box(W - Math.min(2400, W - 200), D - 600, Math.min(2400, W - 200), 600); }
      if (r.type === 'kids' && W > 2600) { box(W - 1300, 0, 1200, 600); circ(W - 700, 950, 230); }
      break;
    }
    case 'living': {
      const sw = Math.min(2600, W - 400);
      if (!fits(1800, 3000)) return;
      box(mid - sw / 2, 0, sw, 950); box(mid - sw / 2, 0, sw, 200);
      box(mid - sw / 2, 200, 200, 750); box(mid + sw / 2 - 200, 200, 200, 750);
      const n = Math.floor((sw - 400) / 650);
      for (let i = 1; i < n; i++) line(mid - sw / 2 + 200 + i * ((sw - 400) / n), 200, mid - sw / 2 + 200 + i * ((sw - 400) / n), 950);
      box(mid - 600, 1350, 1200, 650);
      if (D > 4200) { box(mid - 900, D - 450, 1800, 450); box(mid - 600, D - 120, 1200, 60); }
      add({ t: 'poly', l: F, closed: true, pts: Array.from({ length: 4 }, (_, i) => T(mid + [-1, 1, 1, -1][i] * 1700, 1250 + [0, 0, 1, 1][i] * 1700 * 0.6)) });
      if (r.name.toLowerCase().includes('кухн') && W > 5000) kitchen(box, circ, line, W, D, true);
      break;
    }
    case 'kitchen': case 'dining': kitchen(box, circ, line, W, D, r.type === 'dining'); break;
    case 'bath': {
      if (W >= 1700 && D >= 1500) {
        box(0, 0, 1700, 750, X); ell(850, 375, 700, 290); circ(1450, 375, 30, X);
        if (W >= 2400) { box(W - 600, 0, 550, 450, X); ell(W - 325, 200, 200, 140); }
        if (D >= 2000) { box(0, D - 220, 400, 220, X); ell(200, D - 220 - 280, 190, 260); }
      } else { box(0, 0, 900, 900, X); line(0, 0, 900, 900, X); line(900, 0, 0, 900, X); }
      break;
    }
    case 'wc': case 'laundry': {
      box(mid - 200, 0, 400, 200, X); ell(mid, 200 + 270, 190, 260);
      if (r.type === 'laundry' && W > 1400) { box(0, 0, 600, 600, X); circ(300, 300, 230, X); }
      else if (D > 1500) { box(0, D - 420, 500, 420, X); ell(250, D - 220, 170, 120); }
      break;
    }
    case 'hall': {
      if (W > 1500) box(0, 0, Math.min(W - 200, 2000), 600);
      if (D > 2200 && W > 1200) box(W - 400, D - 1200, 380, 1000);
      break;
    }
    case 'office': {
      if (!fits(1400, 1800)) return;
      box(mid - 800, 0, 1600, 750); circ(mid, 1100, 280);
      if (D > 2800) box(0, D - 400, Math.min(W, 2400), 400);
      break;
    }
    case 'storage': {
      box(0, 0, W, Math.min(500, D / 3));
      if (D > 1800) box(0, D - 500, W, 500);
      break;
    }
    case 'boiler': {
      circ(Math.min(400, W / 2), 400, 300, X); box(Math.min(800, W - 500), 0, 450, 350, X);
      break;
    }
    case 'garage': {
      if (!fits(2000, 4800)) return;
      const cw = 1850, cl = 4600;
      const u = mid - cw / 2, v = (D - cl) / 2;
      box(u, v, cw, cl); box(u + 150, v + 1300, cw - 300, 900); box(u + 150, v + cl - 1200, cw - 300, 700);
      break;
    }
    case 'terrace': {
      if (D >= 2200 && W >= 2200) {
        circ(mid, D / 2, 500);
        for (let i = 0; i < 4; i++) { const ang = i * Math.PI / 2 + Math.PI / 4; circ(mid + Math.cos(ang) * 850, D / 2 + Math.sin(ang) * 850, 230); }
      }
      break;
    }
    default: break;
  }
}

function kitchen(box, circ, line, W, D, withTable) {
  const len = Math.min(W - 200, 3600);
  if (len < 1500 || D < 1500) return;
  const u0 = W - len;
  box(u0, 0, len, 600);
  box(u0 + 300, 80, 600, 450); circ(u0 + 600, 300, 180);
  const hob = u0 + Math.min(len - 700, 1700);
  box(hob, 50, 600, 500);
  for (const [du, dv] of [[150, 150], [450, 150], [150, 400], [450, 400]]) circ(hob + du, 50 + dv - 25, 90);
  box(u0 + len - 700, 0, 700, 650);
  if (withTable && D > 3200 && W > 2200) {
    const tw = Math.min(1800, W - 1400), tu = W / 2 - tw / 2, tv = D - 1700;
    box(tu, tv, tw, 900);
    const n = Math.max(1, Math.floor(tw / 600));
    for (let i = 0; i < n; i++) {
      const cu = tu + (tw / n) * (i + 0.5) - 225;
      box(cu, tv - 500, 450, 420); box(cu, tv + 980, 450, 420);
    }
  }
}

// ---------- Размеры, оси, рамка ----------
function annotate(add, plan, bb) {
  const solid = plan.rooms.filter((r) => r.type !== 'terrace');
  const xs = [...new Set(solid.flatMap((r) => [r.x, r.x + r.w]))].sort((a, b) => a - b);
  const ys = [...new Set(solid.flatMap((r) => [r.y, r.y + r.h]))].sort((a, b) => a - b);
  const terr = plan.rooms.filter((r) => r.type === 'terrace');
  const minY = Math.min(bb.y0, ...terr.map((r) => r.y));
  const off = plan.wallExt / 2;
  const L = 'A-ANNO-DIMS';
  const chain = (vals, horiz, base, dist) => {
    for (let i = 0; i < vals.length - 1; i++) {
      if (vals[i + 1] - vals[i] < 1) continue;
      add(horiz
        ? { t: 'dim', l: L, a: [vals[i], base], b: [vals[i + 1], base], at: [0, base + dist], horiz: true }
        : { t: 'dim', l: L, a: [base, vals[i]], b: [base, vals[i + 1]], at: [base + dist, 0], horiz: false });
    }
  };
  // снизу: цепочка + общий
  chain(xs, true, minY - off, -900);
  chain([xs[0], xs.at(-1)], true, minY - off, -1700);
  // сверху
  chain(xs, true, bb.y1 + off, 900);
  chain([xs[0], xs.at(-1)], true, bb.y1 + off, 1700);
  // слева и справа
  chain(ys, false, bb.x0 - off, -900);
  chain([ys[0], ys.at(-1)], false, bb.x0 - off, -1700);
  chain(ys, false, bb.x1 + off, 900);
  chain([ys[0], ys.at(-1)], false, bb.x1 + off, 1700);

  // координационные оси
  const G = 'A-GRID', R = 350;
  const ext = 2600 + R;
  xs.forEach((x, i) => {
    for (const [y0, y1, cy] of [[minY - off - 200, minY - off - ext + R, minY - off - ext], [bb.y1 + off + 200, bb.y1 + off + ext - R, bb.y1 + off + ext]]) {
      add({ t: 'line', l: G, a: [x, y0], b: [x, y1] });
      add({ t: 'circle', l: G, c: [x, cy], r: R });
      add({ t: 'text', l: G, p: [x, cy], h: 300, s: String(i + 1) });
    }
  });
  const letters = 'АБВГДЕЖИКЛМНПРСТУФШЭЮЯ';
  ys.forEach((y, i) => {
    for (const [x0, x1, cx] of [[bb.x0 - off - 200, bb.x0 - off - ext + R, bb.x0 - off - ext], [bb.x1 + off + 200, bb.x1 + off + ext - R, bb.x1 + off + ext]]) {
      add({ t: 'line', l: G, a: [x0, y], b: [x1, y] });
      add({ t: 'circle', l: G, c: [cx, y], r: R });
      add({ t: 'text', l: G, p: [cx, y], h: 300, s: letters[i % letters.length] + (i >= letters.length ? Math.floor(i / letters.length) : '') });
    }
  });

  // рамка и штамп
  const T = 'A-ANNO-TTLB', m = 1500;
  const fx0 = bb.x0 - off - ext - R - m, fx1 = bb.x1 + off + ext + R + m;
  const fy0 = minY - off - ext - R - m - 2000, fy1 = bb.y1 + off + ext + R + m;
  add({ t: 'poly', l: T, closed: true, pts: rect(fx0, fy0, fx1 - fx0, fy1 - fy0) });
  const sw = 9000, sh = 2000;
  add({ t: 'poly', l: T, closed: true, pts: rect(fx1 - sw, fy0, sw, sh) });
  add({ t: 'line', l: T, a: [fx1 - sw, fy0 + sh / 2], b: [fx1, fy0 + sh / 2] });
  add({ t: 'line', l: T, a: [fx1 - 2500, fy0], b: [fx1 - 2500, fy0 + sh] });
  add({ t: 'text', l: T, p: [fx1 - sw / 2 - 1250, fy0 + sh * 0.75], h: 380, s: plan.title });
  const area = solid.reduce((s, r) => s + (r.w - plan.wallInt) * (r.h - plan.wallInt), 0) / 1e6;
  add({ t: 'text', l: T, p: [fx1 - sw / 2 - 1250, fy0 + sh * 0.25], h: 300, s: 'Общая площадь ' + area.toFixed(1) + ' м²' });
  add({ t: 'text', l: T, p: [fx1 - 1250, fy0 + sh * 0.75], h: 300, s: 'М 1:100' });
  add({ t: 'text', l: T, p: [fx1 - 1250, fy0 + sh * 0.25], h: 300, s: 'АР-01' });
}

export function bbox(rooms) {
  if (!rooms.length) return null;
  return {
    x0: Math.min(...rooms.map((r) => r.x)), y0: Math.min(...rooms.map((r) => r.y)),
    x1: Math.max(...rooms.map((r) => r.x + r.w)), y1: Math.max(...rooms.map((r) => r.y + r.h)),
  };
}

function entsBBox(ents) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const p = ([x, y]) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const e of ents) {
    if (e.pts) e.pts.forEach(p);
    if (e.a) { p(e.a); p(e.b); }
    if (e.c) { p([e.c[0] - e.r, e.c[1] - e.r]); p([e.c[0] + e.r, e.c[1] + e.r]); }
    if (e.p) p(e.p);
  }
  return isFinite(x0) ? { x0, y0, x1, y1 } : { x0: 0, y0: 0, x1: 10000, y1: 10000 };
}

// Разворачивает размер в линии и текст (для холста и DXF)
export function expandDim(e) {
  const out = [];
  const tick = 150;
  if (e.horiz) {
    const y = e.at[1];
    const [ax, ay] = e.a, [bx, by] = e.b;
    const sgn = Math.sign(y - ay) || 1;
    out.push({ t: 'line', l: e.l, a: [ax, ay + sgn * 100], b: [ax, y + sgn * 150] });
    out.push({ t: 'line', l: e.l, a: [bx, by + sgn * 100], b: [bx, y + sgn * 150] });
    out.push({ t: 'line', l: e.l, a: [ax - 200, y], b: [bx + 200, y] });
    for (const x of [ax, bx]) out.push({ t: 'line', l: e.l, a: [x - tick, y - tick], b: [x + tick, y + tick] });
    out.push({ t: 'text', l: e.l, p: [(ax + bx) / 2, y + 200], h: 220, s: String(Math.round(bx - ax)) });
  } else {
    const x = e.at[0];
    const [ax, ay] = e.a, [bx, by] = e.b;
    const sgn = Math.sign(x - ax) || 1;
    out.push({ t: 'line', l: e.l, a: [ax + sgn * 100, ay], b: [x + sgn * 150, ay] });
    out.push({ t: 'line', l: e.l, a: [bx + sgn * 100, by], b: [x + sgn * 150, by] });
    out.push({ t: 'line', l: e.l, a: [x, ay - 200], b: [x, by + 200] });
    for (const y of [ay, by]) out.push({ t: 'line', l: e.l, a: [x - tick, y - tick], b: [x + tick, y + tick] });
    out.push({ t: 'text', l: e.l, p: [x - 200, (ay + by) / 2], h: 220, s: String(Math.round(by - ay)), rot: 90 });
  }
  return out;
}
