import { ROOM_TYPES, LAYERS, buildDrawing, generatePlan, normalizePlan } from './geometry.js';
import { Viewer } from './render.js';
import { toDXF, toSCR, download } from './export.js';

const $ = (s) => document.querySelector(s);
const store = {
  get(k, d) { try { const v = localStorage.getItem('cadai.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('cadai.' + k, JSON.stringify(v)); } catch { /* нет доступа */ } },
};

const viewer = new Viewer($('#cv'));
let plan = null;
let drawing = null;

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
const fname = () => (plan.title || 'plan').replace(/[^\p{L}\p{N}_-]+/gu, '_');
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
  const room = e.button === 0 && !e.shiftKey ? roomAt(w) : null;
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
  if (e.key === 'Delete' && viewer.selected) { plan.rooms = plan.rooms.filter((r) => r.id !== viewer.selected); viewer.selected = null; setPlan(plan); }
  if (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'я') viewer.fit();
});

new ResizeObserver(() => viewer.resize()).observe(cv);
renderLayers();

// ---------- Старт ----------
const saved = store.get('plan', null);
viewer.resize();
if (saved?.rooms?.length) setPlan(saved, { fit: true });
else setPlan(generatePlan({ bedrooms: 3, bathrooms: 2, livingArea: 28, kitchenLiving: true, garage: true, terrace: true, office: false, storage: true, boiler: true }), { animate: true, fit: true });
cmdLog('AutoCAD-совместимый чертёж: единицы — мм, масштаб 1:100');
