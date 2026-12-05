import { ROOM_TYPES, LAYERS, buildDrawing, generatePlan, normalizePlan } from './geometry.js';
import { Viewer } from './render.js';
import { toDXF, toSCR, download } from './export.js';
import { openSource, rasterize, pdfVectors, traceRaster, entsBBox, scaleEnts } from './importer.js';
import { warpPerspective, buildScheme, BLOCKS, DEVICE_TYPES } from './scheme.js';
import { detectWalls, findSymbols, detectBuilding, detectColorLines, autoSymbolBox, insidePoly, discoverSymbols, snapDuctEnds } from './scheme-cv.js';
import { ocrLines } from './importer.js';

const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem('cadai.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cadai.' + k, JSON.stringify(v)); } catch { /* нет доступа */ } },
};

const viewer = new Viewer($('#cv'));
window.cadViewer = viewer; // для отладки из консоли
let plan = null;
let drawing = null;
let importMode = false;

// ---------- Командная строка (как в AutoCAD) ----------
const hist = $('#cmd-hist');
function cmdLog(text) {
  const d = document.createElement('div');
  d.textContent = text;
  hist.prepend(d);
  while (hist.children.length > 6) hist.lastChild.remove();
}
function cmdCur(t) { $('#cmd-cur').textContent = t; }

const STAGES = [
  { layers: ['A-WALL', 'A-WALL-PATT'], cmd: 'ПЛИНИЯ', what: 'стены' },
  { layers: ['A-DOOR'], cmd: 'ВСТАВИТЬ', what: 'двери' },
  { layers: ['A-GLAZ'], cmd: 'ВСТАВИТЬ', what: 'окна' },
  { layers: ['A-FLOR-TERR'], cmd: 'ШТРИХ', what: 'терраса' },
  { layers: ['A-FURN'], cmd: 'ВСТАВИТЬ', what: 'мебель' },
  { layers: ['A-FLOR-FIXT'], cmd: 'ВСТАВИТЬ', what: 'сантехника' },
  { layers: ['A-AREA-IDEN'], cmd: 'ТЕКСТ', what: 'экспликация помещений' },
  { layers: ['A-ANNO-DIMS'], cmd: 'РЗМЛИНЕЙНЫЙ', what: 'размеры' },
  { layers: ['A-GRID'], cmd: 'ОСИ', what: 'координационные оси' },
  { layers: ['A-ANNO-TTLB'], cmd: 'РАМКА', what: 'рамка и штамп' },
];

let animToken = 0;
async function setPlan(p, { animate = false, fit = false } = {}) {
  plan = normalizePlan(p);
  drawing = buildDrawing(plan);
  importMode = false;
  $('#imp-cal').disabled = true;
  store.set('plan', plan);
  renderRoomList();
  if (!animate) {
    viewer.setDrawing(drawing);
    if (fit) viewer.fit();
    return;
  }
  const token = ++animToken;
  viewer.setDrawing({ ...drawing, ents: [] });
  if (fit) { viewer.drawing = drawing; viewer.fit(); viewer.drawing = { ...drawing, ents: [] }; viewer.draw(); }
  const shown = [];
  for (const st of STAGES) {
    const part = drawing.ents.filter((e) => st.layers.includes(e.l));
    if (!part.length) continue;
    cmdCur(`_${st.cmd}`);
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      if (token !== animToken) return;
      viewer.setDrawing({ ...drawing, ents: shown.concat(part.slice(0, Math.ceil((part.length * i) / steps))) });
      await new Promise((r) => setTimeout(r, 22));
    }
    shown.push(...part);
    cmdLog(`Команда: _${st.cmd}  ${st.layers[0]} — ${st.what}: ${part.length} объектов`);
  }
  cmdCur('');
  viewer.setDrawing(drawing);
}

// ---------- Слои ----------
function renderLayers() {
  const box = $('#layer-list');
  box.innerHTML = '';
  const ACI = { 1: '#ff3b30', 2: '#ffd60a', 3: '#32d74b', 4: '#40c8e0', 5: '#4c7dff', 6: '#ff4fd8', 7: '#f2f2f2', 8: '#6b6f78' };
  for (const L of LAYERS) {
    const el = document.createElement('div');
    el.className = 'layer' + (viewer.hidden.has(L.name) ? ' off' : '');
    el.title = L.name;
    el.innerHTML = `<i style="background:${ACI[L.color]}"></i>${L.desc}`;
    el.onclick = () => {
      viewer.hidden.has(L.name) ? viewer.hidden.delete(L.name) : viewer.hidden.add(L.name);
      renderLayers(); viewer.draw();
    };
    box.appendChild(el);
  }
}

// ---------- Список помещений ----------
function renderRoomList() {
  const box = $('#room-list');
  box.innerHTML = '';
  for (const r of plan.rooms) {
    const el = document.createElement('div');
    el.className = 'room' + (viewer.selected === r.id ? ' sel' : '');
    const opts = Object.entries(ROOM_TYPES).map(([k, v]) => `<option value="${k}" ${k === r.type ? 'selected' : ''}>${v.label}</option>`).join('');
    el.innerHTML = `
      <input class="name" value="${r.name.replace(/"/g, '&quot;')}" data-k="name">
      <select class="type" data-k="type">${opts}</select>
      <input type="number" step="100" value="${r.x}" data-k="x" title="X">
      <input type="number" step="100" value="${r.y}" data-k="y" title="Y">
      <input type="number" step="100" value="${r.w}" data-k="w" title="Ширина">
      <input type="number" step="100" value="${r.h}" data-k="h" title="Глубина">
      <span class="area">${(r.w * r.h / 1e6).toFixed(1)} м² по осям · X Y Ш Г</span>
      <button class="del" title="Удалить">✕</button>`;
    el.addEventListener('change', (ev) => {
      const k = ev.target.dataset.k;
      if (!k) return;
      r[k] = ['x', 'y', 'w', 'h'].includes(k) ? +ev.target.value : ev.target.value;
      if (k === 'type' && Object.values(ROOM_TYPES).some((t) => t.label === r.name)) r.name = ROOM_TYPES[r.type].label;
      setPlan(plan);
    });
    el.addEventListener('focusin', () => { viewer.selected = r.id; viewer.draw(); });
    el.querySelector('.del').onclick = () => { plan.rooms = plan.rooms.filter((q) => q !== r); setPlan(plan); };
    box.appendChild(el);
  }
}

$('#room-add').onclick = () => {
  const b = drawing?.plan.rooms.length ? Math.max(...plan.rooms.map((r) => r.x + r.w)) : 0;
  plan.rooms.push({ name: 'Новое помещение', type: 'bedroom', x: b, y: 0, w: 3500, h: 4000 });
  setPlan(plan);
};
$('#plan-save').onclick = () => download('plan.json', JSON.stringify(plan, null, 2), 'application/json');
$('#plan-open').onchange = async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try { await setPlan(JSON.parse(await f.text()), { animate: true, fit: true }); } catch (err) { alert('Не удалось прочитать файл: ' + err.message); }
  e.target.value = '';
};

// ---------- Вкладки ----------
document.querySelectorAll('.tab').forEach((t) => t.onclick = () => {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
  document.querySelectorAll('.tabpane').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + t.dataset.tab));
});

// ---------- Генератор ----------
$('#q-go').onclick = () => {
  const p = generatePlan({
    bedrooms: +$('#q-bed').value, bathrooms: +$('#q-bath').value, livingArea: +$('#q-liv').value,
    kitchenLiving: $('#q-kl').checked, garage: $('#q-garage').checked, terrace: $('#q-terrace').checked,
    office: $('#q-office').checked, storage: $('#q-storage').checked, boiler: $('#q-boiler').checked,
  });
  p.wallExt = +$('#q-wall').value || 400;
  setPlan(p, { animate: true, fit: true });
};

// ---------- ИИ ----------
const keyInput = $('#ai-key');
keyInput.value = store.get('key', '');
const keyState = () => { $('#key-state').textContent = keyInput.value ? '✓ сохранён' : '— не задан'; };
keyState();
keyInput.oninput = () => { store.set('key', keyInput.value.trim()); keyState(); };
$('#ai-model').value = store.get('model', 'claude-opus-5-5');
$('#ai-model').onchange = (e) => store.set('model', e.target.value);
document.querySelectorAll('.chip').forEach((c) => c.onclick = () => {
  $('#ai-prompt').value = c.dataset.p;
  $('#ai-edit').checked = c.textContent.includes('изменить');
});

function logMsg(html) {
  const d = document.createElement('div');
  d.className = 'msg';
  d.innerHTML = html;
  $('#ai-log').prepend(d);
}
const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

$('#ai-go').onclick = async () => {
  const prompt = $('#ai-prompt').value.trim();
  const status = $('#ai-status');
  if (!prompt) { status.className = 'status err'; status.textContent = 'Опишите, что начертить.'; return; }
  if (!keyInput.value.trim()) {
    $('#key-box').open = true; keyInput.focus();
    status.className = 'status err'; status.textContent = 'Нужен ключ API Anthropic, или воспользуйтесь вкладкой «Генератор».';
    return;
  }
  const btn = $('#ai-go');
  btn.disabled = true; status.className = 'status';
  cmdCur('_CLAUDE ' + prompt.slice(0, 60) + (prompt.length > 60 ? '…' : ''));
  try {
    const { askClaude } = await import('./ai.js');
    const res = await askClaude({
      apiKey: keyInput.value.trim(), model: $('#ai-model').value, prompt,
      currentPlan: $('#ai-edit').checked ? plan : null,
      onStatus: (t) => { status.textContent = t; },
    });
    logMsg(`<b>✳ Claude:</b> ${esc(res.comment || 'Готово.')}`);
    logMsg(`<b>Вы:</b> ${esc(prompt)}`);
    status.className = 'status ok'; status.textContent = `Готово: ${res.rooms.length} помещений. Можно скачать DXF.`;
    await setPlan({ ...plan, title: res.title, rooms: res.rooms }, { animate: true, fit: true });
  } catch (err) {
    console.error(err);
    status.className = 'status err';
    const m = String(err?.message || err);
    status.textContent = err?.status === 401 ? 'Неверный ключ API.' : err?.status === 429 ? 'Превышен лимит запросов, попробуйте позже.' : 'Ошибка: ' + m;
    cmdCur('');
  } finally { btn.disabled = false; }
};

// ---------- Экспорт ----------
const fname = () => (drawing.plan.title || 'plan').replace(/[^\p{L}\p{N}_-]+/gu, '_');
$('#btn-dxf').onclick = () => { download(fname() + '.dxf', toDXF(drawing), 'application/dxf'); cmdLog('Команда: _DXFOUT  ' + fname() + '.dxf'); };
$('#btn-scr').onclick = () => { download(fname() + '.scr', toSCR(drawing)); cmdLog('Команда: _SCRIPT  ' + fname() + '.scr'); };
$('#btn-png').onclick = () => viewer.exportPNG(4000).toBlob((b) => download(fname() + '.png', b));
$('#btn-print').onclick = () => {
  $('#print-img').src = viewer.exportPNG(3500).toDataURL('image/png');
  setTimeout(() => window.print(), 100);
};
$('#btn-help').onclick = () => $('#help').showModal();

// ---------- Вид ----------
document.querySelectorAll('.seg button').forEach((b) => b.onclick = () => {
  document.querySelectorAll('.seg button').forEach((x) => x.classList.toggle('on', x === b));
  viewer.mode = b.dataset.mode; viewer.draw();
});
$('#btn-fit').onclick = () => viewer.fit();

// ---------- Мышь: панорама, зум, перетаскивание помещений ----------
const cv = $('#cv');
let drag = null;
const pointers = new Map();
const local = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
const roomAt = ([x, y]) => [...plan.rooms].reverse().find((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);

cv.addEventListener('pointerdown', (e) => {
  cv.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e));
  if (pointers.size === 2) { const [a, b] = [...pointers.values()]; drag = { pinch: Math.hypot(a[0] - b[0], a[1] - b[1]) }; return; }
  const s = local(e), w = viewer.toWorld(s);
  if (viewer.pick) { viewer.pick(w); drag = null; return; }
  const room = e.button === 0 && !e.shiftKey && !importMode ? roomAt(w) : null;
  if (room) {
    viewer.selected = room.id;
    drag = { room, start: w, ox: room.x, oy: room.y, moved: false };
    renderRoomList();
  } else {
    viewer.selected = null;
    drag = { pan: s, cx: viewer.cx, cy: viewer.cy };
  }
  cv.classList.add('grab');
  viewer.draw();
});
cv.addEventListener('pointermove', (e) => {
  const s = local(e), w = viewer.toWorld(s);
  $('#coords').textContent = `X ${Math.round(w[0])}  Y ${Math.round(w[1])}  мм`;
  if (pointers.has(e.pointerId)) pointers.set(e.pointerId, s);
  if (!drag) return;
  if (drag.pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    viewer.zoomAt((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, d / drag.pinch);
    drag.pinch = d;
  } else if (drag.pan) {
    viewer.cx = drag.cx - (s[0] - drag.pan[0]) / viewer.scale;
    viewer.cy = drag.cy + (s[1] - drag.pan[1]) / viewer.scale;
    viewer.draw();
  } else if (drag.room) {
    const nx = drag.ox + Math.round((w[0] - drag.start[0]) / 100) * 100;
    const ny = drag.oy + Math.round((w[1] - drag.start[1]) / 100) * 100;
    if (nx !== drag.room.x || ny !== drag.room.y) {
      drag.room.x = nx; drag.room.y = ny; drag.moved = true;
      drawing = buildDrawing(plan);
      viewer.setDrawing(drawing);
    }
  }
});
const up = (e) => {
  pointers.delete(e.pointerId);
  if (drag?.room && drag.moved) { setPlan(plan); cmdLog(`Команда: _MOVE  ${drag.room.name} → ${drag.room.x},${drag.room.y}`); }
  drag = null;
  cv.classList.remove('grab');
};
cv.addEventListener('pointerup', up);
cv.addEventListener('pointercancel', up);
cv.addEventListener('wheel', (e) => { e.preventDefault(); const s = local(e); viewer.zoomAt(s[0], s[1], Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
cv.addEventListener('dblclick', () => viewer.fit());
window.addEventListener('keydown', (e) => {
  if (e.target.matches('input, textarea, select')) return;
  if (e.key === 'Escape' && viewer.pick) { viewer.pick = null; cv.classList.remove('pick'); $('#imp-status').textContent = 'Калибровка отменена.'; }
  if (e.key === 'Delete' && viewer.selected && !importMode) { plan.rooms = plan.rooms.filter((r) => r.id !== viewer.selected); viewer.selected = null; setPlan(plan); }
  if (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'я') viewer.fit();
});

new ResizeObserver(() => viewer.resize()).observe(cv);
renderLayers();

// ---------- Импорт PDF / изображений ----------
let src = null;
const impStatus = (t, cls = '') => { const el = $('#imp-status'); el.className = 'status ' + cls; el.textContent = t; };
const impMode = () => document.querySelector('input[name=imp-mode]:checked').value;
function syncImportUi() {
  const m = impMode();
  $('#imp-hint').hidden = m !== 'ai' && m !== 'scheme';
  $('#imp-sym-box').hidden = m !== 'cvscheme';
  $('#imp-trace-opts').hidden = m !== 'trace' && m !== 'cvscheme';
  $('#imp-dpi-l').hidden = src?.kind === 'pdf' || m === 'ai' || m === 'scheme' || !!src?.rect;
  document.querySelector('input[value=vector]').disabled = src && src.kind !== 'pdf';
}
document.querySelectorAll('input[name=imp-mode]').forEach((r) => r.onchange = syncImportUi);
$('#imp-thr').oninput = (e) => { $('#imp-thr-v').textContent = +e.target.value ? e.target.value : 'авто'; };
$('#imp-under').onchange = (e) => { viewer.showUnderlay = e.target.checked; viewer.draw(); };

async function loadFile(file) {
  if (!file) return;
  document.querySelector('.tab[data-tab=import]').click();
  impStatus('Открываю ' + file.name + '…');
  try {
    src = await openSource(file);
    $('#imp-info').textContent = `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} МБ` + (src.kind === 'image' ? ` · ${src.bitmap.width}×${src.bitmap.height} px` : '');
    $('#imp-page-row').hidden = src.kind !== 'pdf';
    $('#imp-page').max = src.pages; $('#imp-page').value = 1;
    $('#imp-pages').textContent = src.kind === 'pdf' ? `из ${src.pages}` : '';
    document.querySelector(`input[value=${src.kind === 'pdf' ? 'vector' : 'trace'}]`).checked = true;
    syncImportUi();
    $('#imp-go').disabled = false;
    await showPreview();
    impStatus('Файл загружен. Выберите способ и нажмите «Преобразовать».', 'ok');
  } catch (err) {
    console.error(err);
    src = null; $('#imp-go').disabled = true;
    impStatus('Не удалось открыть файл: ' + (err?.message || err), 'err');
  }
}
$('#imp-file').onchange = (e) => { loadFile(e.target.files[0]); e.target.value = ''; };
const dropZone = $('#imp-drop');
['dragenter', 'dragover'].forEach((t) => dropZone.addEventListener(t, (e) => { e.preventDefault(); dropZone.classList.add('over'); }));
['dragleave', 'drop'].forEach((t) => dropZone.addEventListener(t, () => dropZone.classList.remove('over')));
dropZone.addEventListener('drop', (e) => { e.preventDefault(); loadFile(e.dataTransfer.files[0]); });
const stage = $('.stage');
stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('dragover'); });
stage.addEventListener('dragleave', (e) => { if (e.target === stage || !stage.contains(e.relatedTarget)) stage.classList.remove('dragover'); });
stage.addEventListener('drop', (e) => { e.preventDefault(); stage.classList.remove('dragover'); loadFile(e.dataTransfer.files[0]); });

// предпросмотр исходника как подложки — по нему можно указать углы для выпрямления
async function showPreview() {
  const pageNo = Math.min(src.pages, Math.max(1, +$('#imp-page').value || 1));
  const r = await rasterize(src, pageNo, src.kind === 'pdf' ? 150 : +$('#imp-dpi').value || 150, 3000);
  src.preview = { ...r, pageNo };
  src.ocr = null;
  src.rect = null;
  samples = []; renderSamples();
  $('#imp-persp-reset').hidden = true; $('#imp-persp-info').textContent = '';
  const k = r.mmPerPx * (+$('#imp-scale').value || 100);
  viewer.showUnderlay = true; $('#imp-under').checked = true;
  showImported([], src.name, { img: r.canvas, x0: 0, y0: 0, x1: r.canvas.width * k, y1: r.canvas.height * k, k });
  $('#imp-persp').disabled = false;
  // автопоиск здания: контур показываем пунктиром, по нему можно выпрямить в один клик
  src.building = null;
  try { src.building = detectBuilding(r.canvas); } catch (e) { console.warn(e); }
  if (src.building) {
    const Hh = r.canvas.height, W2 = (p) => [p[0] * k, (Hh - p[1]) * k];
    drawing.ents = src.building.quad.map((p, i, q) => ({ t: 'line', l: 'A-GRID', a: W2(p), b: W2(q[(i + 1) % 4]) }));
    viewer.draw();
    $('#imp-persp-auto').hidden = false;
    $('#imp-persp-info').textContent = 'Здание найдено автоматически (пунктир). Нажмите «Выпрямить по найденному» или укажите углы вручную.';
  } else $('#imp-persp-auto').hidden = true;
  syncImportUi();
}
$('#imp-page').onchange = () => src && showPreview();

$('#imp-persp').onclick = () => {
  if (!src?.preview) return;
  const base = src.rect ? null : drawing.underlay;
  if (!base) { impStatus('Сначала сбросьте текущее выпрямление.', 'err'); return; }
  const pts = [];
  cv.classList.add('pick');
  impStatus('Щёлкните 4 угла пола здания (контур, который на плане — прямоугольник). Esc — отмена.');
  cmdCur('_PERSPECTIVE  Угол 1 из 4:');
  viewer.pick = (w) => {
    pts.push(w);
    drawing.ents.push({ t: 'circle', l: 'A-GRID', c: w, r: (base.x1 - base.x0) / 150 });
    if (pts.length > 1) drawing.ents.push({ t: 'line', l: 'A-GRID', a: pts.at(-2), b: w });
    viewer.draw();
    if (pts.length < 4) { cmdCur(`_PERSPECTIVE  Угол ${pts.length + 1} из 4:`); return; }
    viewer.pick = null; cv.classList.remove('pick'); cmdCur('');
    const H = src.preview.canvas.height;
    rectifyWith(pts.map(([x, y]) => [x / base.k, H - y / base.k]), base.k);
  };
};
$('#imp-persp-auto').onclick = () => { if (src?.building && !src.rect) rectifyWith(src.building.quad, drawing.underlay.k); };

function rectifyWith(px, baseK) {
    const side = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    // порядок точек: по кругу от левой верхней
    const c = px.reduce((s, p) => [s[0] + p[0] / 4, s[1] + p[1] / 4], [0, 0]);
    px = px.slice().sort((p1, p2) => Math.atan2(p1[1] - c[1], p1[0] - c[0]) - Math.atan2(p2[1] - c[1], p2[0] - c[0]));
    let s0 = 0; px.forEach((p, i) => { if (p[0] + p[1] < px[s0][0] + px[s0][1]) s0 = i; });
    px = [0, 1, 2, 3].map((i) => px[(s0 + i) % 4]);
    const wPx = (side(px[0], px[1]) + side(px[2], px[3])) / 2, hPx = (side(px[1], px[2]) + side(px[3], px[0])) / 2;
    const guess = `${Math.round(Math.max(wPx, hPx) * baseK / 100) * 100}×${Math.round(Math.min(wPx, hPx) * baseK / 100) * 100}`;
    const ans = prompt('Реальные размеры здания (контура), мм — длинная × короткая сторона.\nЕсли не знаете точно — оставьте оценку, масштаб можно поправить калибровкой:', guess);
    const m = String(ans || '').replace(/\s/g, '').match(/(\d+(?:[.,]\d+)?)[x×хХ*](\d+(?:[.,]\d+)?)/);
    if (!m) { impStatus('Выпрямление отменено.'); return; }
    const A = parseFloat(m[1].replace(',', '.')), B = parseFloat(m[2].replace(',', '.'));
    const longIsW = wPx >= hPx;
    const realW = longIsW ? Math.max(A, B) : Math.min(A, B), realH = longIsW ? Math.min(A, B) : Math.max(A, B);
    const outW = Math.round(Math.min(3000, Math.max(1200, wPx * 1.3))), outH = Math.round(outW * realH / realW);
    impStatus('Выпрямляю…');
    setTimeout(() => {
      const cc = warpPerspective(src.preview.canvas, px, outW, outH);
      src.rect = { canvas: cc, mmPerPx: realW / outW };
      samples = []; renderSamples();
      const k = src.rect.mmPerPx;
      showImported([], src.name, { img: cc, x0: 0, y0: 0, x1: cc.width * k, y1: cc.height * k, k });
      $('#imp-persp-reset').hidden = false; $('#imp-persp-auto').hidden = true;
      $('#imp-persp-info').textContent = `Выпрямлено: ${realW}×${realH} мм (${outW}×${outH} px). Масштаб берётся из размеров.`;
      impStatus('Перспектива исправлена. Теперь укажите образцы значков и нажмите «Преобразовать».', 'ok');
      syncImportUi();
    }, 30);
}
$('#imp-persp-reset').onclick = () => showPreview();

// ---------- Оборудование по образцу ----------
let samples = [];
// Значки и надписи ищем на исходной картинке (они рисуются без перспективы), а точки переносим на план
const symBase = () => (src.rect ? { canvas: src.rect.canvas, mmPerPx: src.rect.mmPerPx, real: true } : { canvas: src.preview.canvas, mmPerPx: src.preview.mmPerPx * (+$('#imp-scale').value || 100), real: false });
const toPlan = (x, y) => (src.rect ? src.rect.canvas.toDst(x, y) : [x, y]);
const planScale = (x, y, dx, dy) => { const a = toPlan(x, y), b = toPlan(x + dx, y + dy); return Math.hypot(b[0] - a[0], b[1] - a[1]) / Math.hypot(dx, dy); };
const hitsOnPlan = (sm) => sm.hits.map((h) => { const [x, y] = toPlan(h.x, h.y); return { x, y, r: h.r * Math.max(planScale(h.x, h.y, h.r, 0), planScale(h.x, h.y, 0, h.r)) }; });
function sampleMarkers() {
  const u = drawing.underlay;
  if (!u) return [];
  const H = u.img.height;
  return samples.flatMap((sm) => hitsOnPlan(sm).map((h) => ({ t: 'insert', l: 'E-FIRE', name: DEVICE_TYPES[sm.type] || 'EQUIP', p: [h.x * u.k, (H - h.y) * u.k], s: Math.max(0.5, (h.r * u.k) / 220), rot: 0 })));
}
function renderSamples() {
  const box = $('#imp-sym-list');
  $('#imp-sym-add').disabled = !src?.preview;
  $('#imp-sym-auto').disabled = !src?.preview;
  if (!samples.length) { box.textContent = 'Нажмите «Найти значки автоматически» — повторяющиеся значки найдутся и сгруппируются, останется выбрать их тип. Или выберите тип и дважды щёлкните по одному значку.'; }
  else {
    box.innerHTML = '';
    samples.forEach((sm, i) => {
      const row = document.createElement('div'); row.className = 'symrow';
      const th = document.createElement('canvas'); th.width = 56; th.height = 56;
      th.getContext('2d').drawImage(src.preview.canvas, sm.tpl.x, sm.tpl.y, sm.tpl.w, sm.tpl.h, 0, 0, 56, 56);
      const sel = document.createElement('select');
      sel.innerHTML = $('#imp-sym-type').innerHTML; sel.value = sm.type;
      sel.onchange = () => { sm.type = sel.value; renderSamples(); };
      const cnt = document.createElement('b'); cnt.textContent = sm.hits.length;
      const del = document.createElement('button'); del.className = 'ghost'; del.textContent = '✕'; del.title = 'Удалить группу';
      del.onclick = () => { samples.splice(i, 1); renderSamples(); };
      row.append(th, sel, cnt, del); box.appendChild(row);
    });
  }
  if (importMode && drawing && !drawing.final) { drawing.ents = sampleMarkers(); viewer.draw(); }
}
// OCR исходника считаем один раз и переиспользуем (поиск значков, преобразование)
async function getOcr() {
  const key = String($('#imp-ocr-v').checked);
  if (src.ocr && src.ocr.key === key) return src.ocr.lines;
  const lines = await ocrLines(src.preview.canvas, { ocrVertical: $('#imp-ocr-v').checked, whiteText: true, cyrillic: true, dict: true }, (t) => impStatus(t));
  src.ocr = { key, lines };
  return lines;
}
async function autoSymbols() {
  const lines = $('#imp-ocr').checked ? await getOcr() : [];
  const exclude = lines.map((l) => [l.box[0] - 4, l.box[1] - 4, l.box[2] + 4, l.box[3] + 4]);
  const groups = await discoverSymbols(src.preview.canvas, { exclude }, (t) => impStatus(t));
  const used = (h) => samples.some((sm) => sm.hits.some((q) => Math.hypot(q.x - h.x, q.y - h.y) < Math.max(q.r, h.r)));
  let added = 0;
  for (const gr of groups) {
    const hits = gr.hits.filter((h) => !used(h));
    if (hits.length < 3) continue;
    samples.push({ type: gr.guess, tpl: gr.tpl, hits, auto: true }); added++;
  }
  renderSamples();
  return added;
}
$('#imp-sym-auto').onclick = async () => {
  if (!src?.preview) return;
  const btn = $('#imp-sym-auto'); btn.disabled = true;
  try {
    if (drawing.final) { showImported(sampleMarkers(), src.name, drawing.underlay); drawing.final = false; }
    const n = await autoSymbols();
    impStatus(n ? `Найдено видов значков: ${n}. Выберите тип каждой группы в списке (по миниатюре), лишние удалите ✕.` : 'Повторяющихся значков не найдено. Укажите образец вручную: двойной щелчок по значку.', n ? 'ok' : 'err');
  } catch (e) { console.error(e); impStatus('Ошибка поиска: ' + e.message, 'err'); }
  finally { btn.disabled = false; }
};
async function runSample(sm) {
  sm.hits = await findSymbols(src.preview.canvas, sm.tpl, { threshold: +$('#imp-sym-thr').value / 100 }, (t) => impStatus(t));
}
$('#imp-sym-thr').oninput = (e) => { $('#imp-sym-thr-v').textContent = (e.target.value / 100).toFixed(2); };
$('#imp-sym-thr').onchange = async () => { for (const sm of samples) await runSample(sm); renderSamples(); impStatus('Поиск обновлён.', 'ok'); };
$('#imp-sym-add').onclick = () => {
  if (!src?.preview) return;
  if (drawing.final) { showImported(sampleMarkers(), src.name, drawing.underlay); drawing.final = false; }
  const pts = [];
  cv.classList.add('pick');
  impStatus('Дважды щёлкните по центру значка — размер определится сам. Или щёлкните два угла рамки вокруг него. Esc — отмена.');
  cmdCur('_SELECTSIMILAR  Первый угол:');
  viewer.pick = async (w) => {
    pts.push(w);
    if (pts.length < 2) { cmdCur('_SELECTSIMILAR  Второй угол:'); return; }
    viewer.pick = null; cv.classList.remove('pick'); cmdCur('');
    const u = drawing.underlay, H = u.img.height;
    let [a, b] = pts.map(([x, y]) => [x / u.k, H - y / u.k]);
    if (src.rect) { // рамка на плане → рамка на исходнике
      const cs = [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]].map(([x, y]) => src.rect.canvas.toSrc(x, y));
      a = [Math.min(...cs.map((q) => q[0])), Math.min(...cs.map((q) => q[1]))]; b = [Math.max(...cs.map((q) => q[0])), Math.max(...cs.map((q) => q[1]))];
    }
    let tpl = { x: Math.round(Math.min(a[0], b[0])), y: Math.round(Math.min(a[1], b[1])), w: Math.round(Math.abs(a[0] - b[0])), h: Math.round(Math.abs(a[1] - b[1])) };
    if (tpl.w < 6 && tpl.h < 6) tpl = autoSymbolBox(src.preview.canvas, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2); // щелчок в одну точку
    if (tpl.w < 4 || tpl.h < 4) { impStatus('Слишком маленькая рамка, обведите значок целиком.', 'err'); return; }
    const sm = { type: $('#imp-sym-type').value, tpl, hits: [] };
    await runSample(sm);
    samples.push(sm);
    renderSamples();
    impStatus(`Найдено: ${sm.hits.length}. Если что-то пропущено, уменьшите «Точность»; если лишнее, увеличьте.`, 'ok');
  };
};

function showImported(ents, title, underlay) {
  importMode = true;
  viewer.selected = null;
  const bb = ents.length ? entsBBox(ents) : underlay ? { x0: underlay.x0, y0: underlay.y0, x1: underlay.x1, y1: underlay.y1 } : entsBBox(ents);
  drawing = { plan: { title, rooms: [] }, ents, bbox: bb, underlay };
  for (const l of ['IMP-WALLS', 'IMP-WALLS-FILL', 'IMP-LINES', 'IMP-CURVES', 'IMP-FILL', 'IMP-TEXT']) viewer.hidden.delete(l);
  renderLayers();
  viewer.setDrawing(drawing);
  viewer.fit();
  $('#imp-cal').disabled = false;
}

$('#imp-go').onclick = async () => {
  if (!src) return;
  const btn = $('#imp-go');
  btn.disabled = true;
  const mode = impMode();
  const pageNo = Math.min(src.pages, Math.max(1, +$('#imp-page').value || 1));
  const N = Math.max(1, +$('#imp-scale').value || 100);
  const title = src.name.replace(/\.[^.]+$/, '') + (src.pages > 1 ? ` (лист ${pageNo})` : '');
  const t0 = performance.now();
  try {
    if (mode === 'ai') {
      if (!keyInput.value.trim()) {
        document.querySelector('.tab[data-tab=ai]').click(); $('#key-box').open = true; keyInput.focus();
        $('#ai-status').className = 'status err'; $('#ai-status').textContent = 'Для распознавания нужен ключ API Anthropic.';
        return;
      }
      impStatus('Готовлю изображение…');
      const canvas = src.rect ? src.rect.canvas : (await rasterize(src, pageNo, 200, 1568)).canvas;
      const data = canvas.toDataURL('image/jpeg', 0.9).split(',')[1];
      const { askClaude } = await import('./ai.js');
      cmdCur('_CLAUDE распознать ' + src.name);
      const res = await askClaude({ apiKey: keyInput.value.trim(), model: $('#ai-model').value, prompt: $('#imp-hint').value.trim(), image: data, onStatus: (t) => impStatus(t) });
      logMsg(`<b>✳ Claude:</b> ${esc(res.comment || 'Планировка распознана.')}`);
      await setPlan({ title: res.title || title, rooms: res.rooms }, { animate: true, fit: true });
      impStatus(`Распознано помещений: ${res.rooms.length}. План можно редактировать на вкладке «Помещения».`, 'ok');
      return;
    }
    let ents, underlay = null, info;
    if (mode === 'cvscheme') {
      const b = symBase();
      const C = b.canvas, kk = b.mmPerPx;
      if (!samples.length) { impStatus('Образцы не указаны — ищу значки автоматически…'); await autoSymbols(); }
      let texts = [], exclude = [];
      for (const sm of samples) for (const h of hitsOnPlan(sm)) exclude.push([h.x - h.r * 1.25, h.y - h.r * 1.25, h.x + h.r * 1.25, h.y + h.r * 1.25]);
      if ($('#imp-ocr').checked) {
        const lines = await getOcr();
        const symSrc = samples.flatMap((sm) => sm.hits);
        const W0 = src.rect ? src.rect.canvas.width : C.width, H0 = src.rect ? src.rect.canvas.height : C.height;
        for (const ln of lines) {
          const [cx0, cy0] = [(ln.box[0] + ln.box[2]) / 2, (ln.box[1] + ln.box[3]) / 2];
          if (symSrc.some((h) => Math.hypot(h.x - cx0, h.y - cy0) < h.r * 1.2)) continue; // надпись внутри значка
          const [px0, py0] = toPlan(ln.p[0], ln.p[1]);
          if (px0 < 0 || py0 < 0 || px0 > W0 || py0 > H0) continue; // вне здания (кнопки, заголовок)
          const cs = [[ln.box[0], ln.box[1]], [ln.box[2], ln.box[1]], [ln.box[2], ln.box[3]], [ln.box[0], ln.box[3]]].map(([x, y]) => toPlan(x, y));
          const hh = ln.h * planScale(ln.p[0], ln.p[1], 0, -ln.h);
          texts.push({ s: ln.text, x: px0, y: py0, h: hh, rot: ln.rot });
          exclude.push([Math.min(...cs.map((q) => q[0])) - 3, Math.min(...cs.map((q) => q[1])) - 3, Math.max(...cs.map((q) => q[0])) + 3, Math.max(...cs.map((q) => q[1])) + 3]);
        }
      }
      impStatus('Ищу стены…');
      const wr = await detectWalls(C, { mmPerPx: b.real ? kk : 0, frame: b.real, exclude, doors: $('#imp-doors').checked }, (t) => impStatus(t));
      let devices = samples.flatMap((sm) => hitsOnPlan(sm).map((h) => ({ type: sm.type, x: h.x, y: h.y })));
      let ducts = [];
      if ($('#imp-ducts').checked) ducts = await detectColorLines(C, { mmPerPx: b.real ? kk : 0, exclude: samples.flatMap((sm) => hitsOnPlan(sm).map((h) => [h.x - h.r * 1.15, h.y - h.r * 1.15, h.x + h.r * 1.15, h.y + h.r * 1.15])) }, (t) => impStatus(t));
      // без выпрямления: всё вне найденного здания (заголовки, кнопки интерфейса) отбрасываем
      if (!b.real && src.building) {
        const hull = src.building.hull, inn = (x, y) => insidePoly(hull, [x, y]);
        wr.walls = wr.walls.filter((w) => inn((w.x1 + w.x2) / 2, (w.y1 + w.y2) / 2));
        wr.doors = wr.doors.filter((d) => inn(d.x, d.y));
        texts = texts.filter((t) => inn(t.x, t.y));
        devices = devices.filter((d) => inn(d.x, d.y));
        ducts = ducts.filter((d) => d.pts.some(([x, y]) => inn(x, y)));
      }
      // трассы разорваны значками (диффузоры, решётки): дотягиваем концы до центра ближайшего значка
      const nodes = samples.flatMap((sm) => hitsOnPlan(sm));
      for (const dct of ducts) for (const end of [0, 1]) {
        const p0 = end ? dct.pts.at(-1) : dct.pts[0];
        let best = null, bd = Infinity;
        for (const nd of nodes) { const dd = Math.hypot(nd.x - p0[0], nd.y - p0[1]); if (dd < nd.r * 2.2 && dd < bd) { bd = dd; best = nd; } }
        if (!best || bd < 1) continue;
        // ломаем под прямым углом, чтобы трасса оставалась ортогональной
        const prev = end ? dct.pts.at(-2) : dct.pts[1];
        const horiz = prev && Math.abs(prev[1] - p0[1]) < Math.abs(prev[0] - p0[0]);
        const corner = horiz ? [best.x, p0[1]] : [p0[0], best.y];
        const add = Math.hypot(corner[0] - best.x, corner[1] - best.y) > 1 ? [corner, [best.x, best.y]] : [[best.x, best.y]];
        if (end) dct.pts.push(...add); else dct.pts.unshift(...add.reverse());
      }
      snapDuctEnds(ducts, b.real ? 1500 / kk : Math.max(C.width, C.height) * 0.03);
      const built = buildScheme({ walls: wr.walls, doors: wr.doors, windows: [], stairs: [], rooms: [], texts, devices, ducts }, C.width, C.height, kk);
      ents = built.ents;
      underlay = { img: C, x0: 0, y0: 0, x1: C.width * kk, y1: C.height * kk, k: kk };
      const cnt = Object.entries(built.counts).map(([n, c]) => `${BLOCKS[n].desc.toLowerCase()}: ${c}`).join(', ');
      const dl = Object.entries(built.ductLen || {}).map(([n, v]) => `${n === 'red' ? 'красные' : n === 'blue' ? 'синие' : n === 'green' ? 'зелёные' : 'жёлтые'} трассы ${(v / 1000).toFixed(1)} м`).join(', ');
      info = `стен ${wr.walls.length}, проёмов ${wr.doors.length}, надписей ${texts.length}` + (cnt ? `; ${cnt}` : '') + (dl ? `; ${dl}` : '');
      showImported(ents, title, underlay);
      drawing.final = true;
      impStatus(`Готово за ${((performance.now() - t0) / 1000).toFixed(1)} с: ${info}. Сверьте с подложкой и скачайте DXF.`, 'ok');
      cmdLog(`Команда: _IMPORT  ${src.name} → ${ents.length} объектов`);
      return;
    }
    if (mode === 'scheme') {
      if (!keyInput.value.trim()) {
        document.querySelector('.tab[data-tab=ai]').click(); $('#key-box').open = true; keyInput.focus();
        $('#ai-status').className = 'status err'; $('#ai-status').textContent = 'Для распознавания схемы нужен ключ API Anthropic.';
        return;
      }
      const base = src.rect ? src.rect : await rasterize(src, pageNo, 200, 3000);
      const sc = Math.min(1, 1568 / Math.max(base.canvas.width, base.canvas.height));
      const sent = document.createElement('canvas');
      sent.width = Math.round(base.canvas.width * sc); sent.height = Math.round(base.canvas.height * sc);
      const sx = sent.getContext('2d'); sx.fillStyle = '#fff'; sx.fillRect(0, 0, sent.width, sent.height); sx.drawImage(base.canvas, 0, 0, sent.width, sent.height);
      const { askScheme } = await import('./ai.js');
      cmdCur('_CLAUDE распознать схему ' + src.name);
      const res = await askScheme({ apiKey: keyInput.value.trim(), model: $('#ai-model').value, image: sent.toDataURL('image/jpeg', 0.92).split(',')[1], width: sent.width, height: sent.height, hint: $('#imp-hint').value.trim(), onStatus: (t) => impStatus(t) });
      let kk;
      if (src.rect) kk = src.rect.mmPerPx / sc;
      else {
        const xs = (res.walls || []).flatMap((w) => [w.x1, w.x2]);
        const span = xs.length ? Math.max(...xs) - Math.min(...xs) : sent.width;
        kk = res.building_width_mm > 1000 && span > 10 ? res.building_width_mm / span : (base.mmPerPx / sc) * N;
      }
      const built = buildScheme(res, sent.width, sent.height, kk);
      ents = built.ents;
      underlay = { img: sent, x0: 0, y0: 0, x1: sent.width * kk, y1: sent.height * kk, k: kk };
      const cnt = Object.entries(built.counts).map(([n, c]) => `${BLOCKS[n].desc.toLowerCase()}: ${c}`).join(', ');
      info = `стен ${res.walls.length}, дверей ${res.doors.length}, окон ${res.windows.length}, помещений ${res.rooms.length}` + (cnt ? `; оборудование: ${cnt}` : '');
      logMsg(`<b>✳ Claude:</b> ${esc(res.comment || 'Схема распознана.')}`);
      showImported(ents, res.title || title, underlay);
      impStatus(`Готово за ${((performance.now() - t0) / 1000).toFixed(1)} с: ${info}. Проверьте по подложке и скачайте DXF.`, 'ok');
      cmdLog(`Команда: _IMPORT  ${src.name} → ${ents.length} объектов`);
      return;
    }
    const pre = src.rect ? src.rect : await rasterize(src, pageNo, src.kind === 'pdf' ? 200 : +$('#imp-dpi').value || 150, mode === 'trace' ? 5000 : 2500);
    const k = src.rect ? pre.mmPerPx : pre.mmPerPx * N;
    underlay = { img: pre.canvas, x0: 0, y0: 0, x1: pre.canvas.width * k, y1: pre.canvas.height * k, k };
    if (mode === 'vector') {
      if (src.kind !== 'pdf') throw new Error('Векторы есть только в PDF. Выберите «Трассировка».');
      ents = await pdfVectors(src, pageNo, N, (t) => impStatus(t));
      if (ents.length < 5) {
        impStatus('В PDF почти нет векторов (похоже на скан): переключаю на трассировку…');
        document.querySelector('input[value=trace]').checked = true; syncImportUi();
      } else info = `векторов: ${ents.length}`;
    }
    if (!info) {
      const r = await traceRaster(pre.canvas, pre.mmPerPx, src.rect ? 1 : N, {
        threshold: +$('#imp-thr').value, invert: $('#imp-invert').checked, ocr: $('#imp-ocr').checked, ocrVertical: $('#imp-ocr-v').checked,
      }, (t) => impStatus(t));
      ents = r.ents;
      const st = r.stats;
      info = `текстов ${st.texts}, отрезков ${st.lines}, стен ${st.walls}, дуг и окружностей ${st.arcs}, сплайнов ${st.curves} (растр ${st.size}, порог ${st.threshold})`;
    }
    showImported(ents, title, underlay);
    const sec = ((performance.now() - t0) / 1000).toFixed(1);
    impStatus(`Готово за ${sec} с: ${info}. Проверьте масштаб калибровкой и скачайте DXF.`, 'ok');
    cmdLog(`Команда: _IMPORT  ${src.name} → ${ents.length} объектов`);
  } catch (err) {
    console.error(err);
    impStatus('Ошибка: ' + (err?.status === 401 ? 'неверный ключ API' : err?.message || err), 'err');
  } finally { btn.disabled = false; cmdCur(''); }
};

$('#imp-cal').onclick = () => {
  if (!importMode) return;
  const pts = [];
  cv.classList.add('pick');
  impStatus('Калибровка: щёлкните первую точку известного отрезка (Esc — отмена).');
  cmdCur('_ALIGN  Первая точка:');
  viewer.pick = (w) => {
    pts.push(w);
    if (pts.length === 1) { impStatus('Щёлкните вторую точку.'); cmdCur('_ALIGN  Вторая точка:'); return; }
    viewer.pick = null; cv.classList.remove('pick'); cmdCur('');
    const cur = Math.hypot(pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]);
    const real = parseFloat(String(prompt(`Сейчас между точками ${Math.round(cur)} мм. Введите реальное расстояние, мм:`, Math.round(cur)) || '').replace(',', '.'));
    if (!real || !cur) { impStatus('Калибровка отменена.'); return; }
    const f = real / cur;
    scaleEnts(drawing.ents, f);
    const u = drawing.underlay;
    if (u) { u.x0 *= f; u.y0 *= f; u.x1 *= f; u.y1 *= f; }
    drawing.bbox = entsBBox(drawing.ents);
    viewer.setDrawing(drawing); viewer.fit();
    impStatus(`Масштаб исправлен (×${f.toFixed(4)}). Можно скачивать DXF.`, 'ok');
    cmdLog(`Команда: _SCALE  коэффициент ${f.toFixed(5)}`);
  };
};
syncImportUi();

// ---------- Старт ----------
const saved = store.get('plan', null);
viewer.resize();
if (saved?.rooms?.length) setPlan(saved, { fit: true });
else setPlan(generatePlan({ bedrooms: 3, bathrooms: 2, livingArea: 28, kitchenLiving: true, garage: true, terrace: true, office: false, storage: true, boiler: true }), { animate: true, fit: true });
cmdLog('AutoCAD-совместимый чертёж: единицы — мм, масштаб 1:100');
