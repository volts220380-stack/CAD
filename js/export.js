// Экспорт в AutoCAD: DXF (R12, открывается в любой версии) и скрипт команд .SCR
import { LAYERS, expandDim } from './geometry.js';
import { BLOCKS, expandInsert } from './scheme.js';

// Кириллицу кодируем как \U+XXXX — AutoCAD понимает это в DXF и в командах.
const uni = (s) => String(s).replace(/[^\x20-\x7e]/g, (ch) => '\\U+' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0'));
const n = (v) => (Math.round(v * 1000) / 1000).toString();

export function toDXF(drawing) {
  const out = [];
  const g = (code, val) => out.push(String(code), String(val));
  g(0, 'SECTION'); g(2, 'HEADER');
  g(9, '$ACADVER'); g(1, 'AC1009');
  g(9, '$INSUNITS'); g(70, 4);
  g(9, '$LTSCALE'); g(40, 1);
  g(9, '$DIMSCALE'); g(40, 100);
  g(9, '$EXTMIN'); g(10, n(drawing.bbox.x0)); g(20, n(drawing.bbox.y0)); g(30, 0);
  g(9, '$EXTMAX'); g(10, n(drawing.bbox.x1)); g(20, n(drawing.bbox.y1)); g(30, 0);
  g(0, 'ENDSEC');

  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 2);
  g(0, 'LTYPE'); g(2, 'CONTINUOUS'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, 0);
  g(0, 'LTYPE'); g(2, 'DASHED'); g(70, 0); g(3, '__ __ __'); g(72, 65); g(73, 2); g(40, 600); g(49, 400); g(49, -200);
  g(0, 'ENDTAB');
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, LAYERS.length + 1);
  g(0, 'LAYER'); g(2, '0'); g(70, 0); g(62, 7); g(6, 'CONTINUOUS');
  for (const L of LAYERS) { g(0, 'LAYER'); g(2, L.name); g(70, 0); g(62, L.color); g(6, L.ltype || 'CONTINUOUS'); }
  g(0, 'ENDTAB');
  g(0, 'TABLE'); g(2, 'STYLE'); g(70, 1);
  g(0, 'STYLE'); g(2, 'STANDARD'); g(70, 0); g(40, 0); g(41, 0.8); g(50, 0); g(71, 0); g(42, 2.5); g(3, 'txt'); g(4, '');
  g(0, 'ENDTAB');
  g(0, 'ENDSEC');

  const ent = (e) => {
    switch (e.t) {
      case 'line':
        g(0, 'LINE'); g(8, e.l); g(10, n(e.a[0])); g(20, n(e.a[1])); g(30, 0); g(11, n(e.b[0])); g(21, n(e.b[1])); g(31, 0); break;
      case 'poly':
        g(0, 'POLYLINE'); g(8, e.l); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, e.closed ? 1 : 0);
        if (e.w) { g(40, n(e.w)); g(41, n(e.w)); }
        for (const [x, y] of e.pts) { g(0, 'VERTEX'); g(8, e.l); g(10, n(x)); g(20, n(y)); g(30, 0); }
        g(0, 'SEQEND'); g(8, e.l); break;
      case 'circle':
        g(0, 'CIRCLE'); g(8, e.l); g(10, n(e.c[0])); g(20, n(e.c[1])); g(30, 0); g(40, n(e.r)); break;
      case 'arc':
        g(0, 'ARC'); g(8, e.l); g(10, n(e.c[0])); g(20, n(e.c[1])); g(30, 0); g(40, n(e.r)); g(50, n(e.a0)); g(51, n(e.a1 % 360)); break;
      case 'solid': {
        const [p1, p2, p3, p4] = e.pts; // SOLID: порядок 1-2-4-3
        g(0, 'SOLID'); g(8, e.l);
        g(10, n(p1[0])); g(20, n(p1[1])); g(30, 0);
        g(11, n(p2[0])); g(21, n(p2[1])); g(31, 0);
        g(12, n(p4[0])); g(22, n(p4[1])); g(32, 0);
        g(13, n(p3[0])); g(23, n(p3[1])); g(33, 0);
        break;
      }
      case 'text':
        g(0, 'TEXT'); g(8, e.l); g(10, n(e.p[0])); g(20, n(e.p[1])); g(30, 0); g(40, n(e.h)); g(1, uni(e.s));
        g(50, n(e.rot || 0)); g(41, e.al === 'bl' ? 1 : 0.8);
        if (e.al !== 'bl') { g(72, 1); g(11, n(e.p[0])); g(21, n(e.p[1])); g(31, 0); g(73, 2); }
        break;
      case 'dim':
        expandDim(e).forEach(ent); break;
      case 'insert':
        g(0, 'INSERT'); g(8, e.l); g(2, e.name); g(10, n(e.p[0])); g(20, n(e.p[1])); g(30, 0);
        g(41, n(e.s || 1)); g(42, n(e.s || 1)); g(43, 1); g(50, n(e.rot || 0)); break;
    }
  };
  // блоки: определения только используемых
  g(0, 'SECTION'); g(2, 'BLOCKS');
  for (const name of [...new Set(drawing.ents.filter((e) => e.t === 'insert').map((e) => e.name))]) {
    if (!BLOCKS[name]) continue;
    g(0, 'BLOCK'); g(8, '0'); g(2, name); g(70, 0); g(10, 0); g(20, 0); g(30, 0); g(3, name);
    BLOCKS[name].ents.forEach(ent);
    g(0, 'ENDBLK'); g(8, '0');
  }
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  drawing.ents.forEach(ent);
  g(0, 'ENDSEC');
  g(0, 'EOF');
  return out.join('\r\n') + '\r\n';
}

// Скрипт AutoCAD: Управление → Выполнить сценарий (SCRIPT)
export function toSCR(drawing) {
  const L = [];
  const pt = ([x, y]) => n(x) + ',' + n(y);
  const cmd = (...parts) => L.push(...parts.map(String));
  cmd('_.CMDECHO', '0', '_.OSMODE', '0', '_.ORTHOMODE', '0', '_.FILLMODE', '1');
  cmd('_.INSUNITS', '4', '_.DIMSCALE', '100', '_.DIMTSZ', '1.5', '_.DIMTXT', '2.2', '_.DIMEXO', '1', '_.DIMEXE', '1.5');
  for (const l of LAYERS) cmd('_.-LAYER', '_M', l.name, '_C', l.color, l.name, '');
  let cur = null;
  const layer = (name) => { if (name !== cur) { cmd('_.CLAYER', name); cur = name; } };
  const flat = drawing.ents.flatMap((e) => (e.t === 'insert' ? expandInsert(e) : [e]));
  for (const e of flat) {
    layer(e.l);
    switch (e.t) {
      case 'line': cmd('_.LINE', pt(e.a), pt(e.b), ''); break;
      case 'poly': cmd('_.PLINE', pt(e.pts[0]), ...(e.w ? ['_W', n(e.w), n(e.w)] : []), ...e.pts.slice(1).map(pt), e.closed ? '_C' : ''); break;
      case 'circle': cmd('_.CIRCLE', pt(e.c), n(e.r)); break;
      case 'arc': {
        const rad = (a) => [e.c[0] + e.r * Math.cos((a * Math.PI) / 180), e.c[1] + e.r * Math.sin((a * Math.PI) / 180)];
        cmd('_.ARC', '_C', pt(e.c), pt(rad(e.a0)), pt(rad(e.a1)));
        break;
      }
      case 'solid': { const [p1, p2, p3, p4] = e.pts; cmd('_.SOLID', pt(p1), pt(p2), pt(p4), pt(p3), ''); break; }
      case 'text':
        if (e.al === 'bl') cmd('_.-TEXT', pt(e.p), n(e.h), n(e.rot || 0), uni(e.s));
        else cmd('_.-TEXT', '_J', '_MC', pt(e.p), n(e.h), n(e.rot || 0), uni(e.s));
        break;
      case 'dim': cmd('_.DIMLINEAR', pt(e.a), pt(e.b), e.horiz ? '_H' : '_V', pt(e.horiz ? [(e.a[0] + e.b[0]) / 2, e.at[1]] : [e.at[0], (e.a[1] + e.b[1]) / 2])); break;
    }
  }
  cmd('_.CLAYER', '0', '_.ZOOM', '_E', '_.OSMODE', '4133', '_.CMDECHO', '1');
  return L.join('\r\n') + '\r\n';
}

export function download(name, content, type = 'text/plain') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
