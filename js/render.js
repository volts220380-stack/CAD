// Отрисовка чертежа на canvas: режим «Модель» (тёмный, как в AutoCAD) и «Лист» (печать)
import { LAYERS, expandDim } from './geometry.js';
import { expandInsert } from './scheme.js';

const ACI = { 1: '#ff3b30', 2: '#ffd60a', 3: '#32d74b', 4: '#40c8e0', 5: '#4c7dff', 6: '#ff4fd8', 7: '#f2f2f2', 8: '#6b6f78' };

export class Viewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.scale = 0.05;
    this.cx = 0; this.cy = 0;
    this.mode = 'model';
    this.hidden = new Set();
    this.drawing = null;
    this.selected = null;
    this.showUnderlay = true;
    this.pick = null; // калибровка: функция, которая получает точку
  }
  get dpr() { return window.devicePixelRatio || 1; }
  resize() {
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, r.width * this.dpr);
    this.canvas.height = Math.max(1, r.height * this.dpr);
    this.draw();
  }
  toScreen([x, y]) {
    const W = this.canvas.width / this.dpr, H = this.canvas.height / this.dpr;
    return [(x - this.cx) * this.scale + W / 2, H / 2 - (y - this.cy) * this.scale];
  }
  toWorld([sx, sy]) {
    const W = this.canvas.width / this.dpr, H = this.canvas.height / this.dpr;
    return [(sx - W / 2) / this.scale + this.cx, (H / 2 - sy) / this.scale + this.cy];
  }
  fit() {
    if (!this.drawing) return;
    const b = this.drawing.bbox;
    const W = this.canvas.width / this.dpr, H = this.canvas.height / this.dpr;
    this.scale = Math.min(W / (b.x1 - b.x0), H / (b.y1 - b.y0)) * 0.92;
    this.cx = (b.x0 + b.x1) / 2; this.cy = (b.y0 + b.y1) / 2;
    this.draw();
  }
  zoomAt(sx, sy, k) {
    const before = this.toWorld([sx, sy]);
    this.scale = Math.min(5, Math.max(0.002, this.scale * k));
    const after = this.toWorld([sx, sy]);
    this.cx += before[0] - after[0]; this.cy += before[1] - after[1];
    this.draw();
  }
  setDrawing(d) { this.drawing = d; this.draw(); }

  color(layer) {
    if (this.mode === 'sheet') return layer === 'A-WALL-PATT' || layer === 'IMP-WALLS-FILL' || layer === 'IMP-FILL' ? '#9a9a9a' : (layer === 'A-GRID' ? '#555' : '#111');
    const L = LAYERS.find((l) => l.name === layer);
    return ACI[L?.color ?? 7];
  }

  draw(ctx = this.ctx, opts = {}) {
    const dpr = opts.dpr || this.dpr;
    const W = ctx.canvas.width, H = ctx.canvas.height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const sheet = this.mode === 'sheet';
    ctx.fillStyle = sheet ? '#ffffff' : '#1e2128';
    ctx.fillRect(0, 0, W, H);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (!sheet && !opts.noGrid) this.grid(ctx);
    if (!this.drawing) return;
    const S = (p) => this.toScreen(p);
    const u = this.drawing.underlay;
    if (u && this.showUnderlay && !opts.noUi) {
      const [ux, uy] = S([u.x0, u.y1]);
      ctx.globalAlpha = sheet ? 0.35 : 0.18;
      ctx.drawImage(u.img, ux, uy, (u.x1 - u.x0) * this.scale, (u.y1 - u.y0) * this.scale);
      ctx.globalAlpha = 1;
    }
    const lw = sheet ? 1 : 1;
    // подсветка выбранного помещения
    if (this.selected && !opts.noUi) {
      const r = this.drawing.plan.rooms.find((q) => q.id === this.selected);
      if (r) {
        const [x0, y0] = S([r.x, r.y + r.h]);
        ctx.fillStyle = sheet ? 'rgba(255,120,40,.12)' : 'rgba(255,140,60,.16)';
        ctx.fillRect(x0, y0, r.w * this.scale, r.h * this.scale);
        ctx.strokeStyle = '#ff8a3d'; ctx.setLineDash([6, 4]); ctx.lineWidth = 1.5;
        ctx.strokeRect(x0, y0, r.w * this.scale, r.h * this.scale); ctx.setLineDash([]);
      }
    }
    const ents = [];
    for (const e of this.drawing.ents) {
      if (this.hidden.has(e.l)) continue;
      if (e.t === 'dim') ents.push(...expandDim(e)); else if (e.t === 'insert') ents.push(...expandInsert(e)); else ents.push(e);
    }
    // сначала заливки
    for (const e of ents) {
      if (e.t !== 'solid') continue;
      ctx.fillStyle = this.color(e.l);
      ctx.beginPath(); e.pts.forEach((p, i) => { const [x, y] = S(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.fill();
    }
    for (const e of ents) {
      const col = this.color(e.l);
      ctx.strokeStyle = col; ctx.fillStyle = col;
      ctx.lineWidth = e.l === 'A-WALL' ? (sheet ? 1.6 : 1.3) * lw : (sheet ? 0.7 : 1) * lw;
      ctx.setLineDash(e.l === 'A-GRID' ? [14, 5, 2, 5] : e.l === 'A-FLOR-TERR' && e.t === 'poly' ? [8, 5] : []);
      switch (e.t) {
        case 'line': { const a = S(e.a), b = S(e.b); ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); break; }
        case 'poly': if (e.w) { ctx.lineWidth = Math.max(1.5, e.w * this.scale); ctx.lineJoin = 'round'; } ctx.beginPath(); e.pts.forEach((p, i) => { const [x, y] = S(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); if (e.closed) ctx.closePath(); ctx.stroke(); break;
        case 'circle': { const c = S(e.c); ctx.beginPath(); ctx.arc(c[0], c[1], e.r * this.scale, 0, Math.PI * 2); ctx.stroke(); break; }
        case 'arc': { const c = S(e.c); ctx.beginPath(); ctx.arc(c[0], c[1], e.r * this.scale, -e.a0 * Math.PI / 180, -e.a1 * Math.PI / 180, true); ctx.stroke(); break; }
        case 'text': {
          const px = e.h * this.scale;
          if (px < 3) break;
          const c = S(e.p);
          ctx.save(); ctx.translate(c[0], c[1]); if (e.rot) ctx.rotate(-e.rot * Math.PI / 180);
          ctx.font = `${px * 1.15}px "Arial Narrow", "Roboto Condensed", Arial, sans-serif`;
          if (e.al === 'bl') { ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.font = `${px * 1.38}px Arial, sans-serif`; }
          else { ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; }
          if (e.bg) { const w = ctx.measureText(e.s).width; ctx.fillStyle = sheet ? 'rgba(255,255,255,.85)' : 'rgba(30,33,40,.8)'; ctx.fillRect(-w / 2 - 2, -px * 0.65, w + 4, px * 1.3); ctx.fillStyle = col; }
          ctx.fillText(e.s, 0, 0); ctx.restore();
          break;
        }
      }
    }
    ctx.setLineDash([]);
  }

  grid(ctx) {
    const W = ctx.canvas.width / this.dpr, H = ctx.canvas.height / this.dpr;
    let step = 1000;
    while (step * this.scale < 18) step *= 5;
    const [wx0, wy1] = this.toWorld([0, 0]);
    const [wx1, wy0] = this.toWorld([W, H]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,.045)';
    ctx.beginPath();
    for (let x = Math.floor(wx0 / step) * step; x <= wx1; x += step) { const [sx] = this.toScreen([x, 0]); ctx.moveTo(Math.round(sx) + 0.5, 0); ctx.lineTo(Math.round(sx) + 0.5, H); }
    for (let y = Math.floor(wy0 / step) * step; y <= wy1; y += step) { const [, sy] = this.toScreen([0, y]); ctx.moveTo(0, Math.round(sy) + 0.5); ctx.lineTo(W, Math.round(sy) + 0.5); }
    ctx.stroke();
    // ПСК
    const o = this.toScreen([0, 0]);
    ctx.strokeStyle = '#ff453a'; ctx.beginPath(); ctx.moveTo(o[0], o[1]); ctx.lineTo(o[0] + 40, o[1]); ctx.stroke();
    ctx.strokeStyle = '#32d74b'; ctx.beginPath(); ctx.moveTo(o[0], o[1]); ctx.lineTo(o[0], o[1] - 40); ctx.stroke();
  }

  // PNG листа в высоком разрешении
  exportPNG(widthPx = 4000) {
    const b = this.drawing.bbox;
    const aspect = (b.y1 - b.y0) / (b.x1 - b.x0);
    const c = document.createElement('canvas');
    c.width = widthPx; c.height = Math.round(widthPx * aspect);
    const saved = { scale: this.scale, cx: this.cx, cy: this.cy, mode: this.mode, canvas: this.canvas };
    this.canvas = c; this.mode = 'sheet';
    Object.defineProperty(this, 'dpr', { value: 1, configurable: true });
    this.scale = (widthPx / (b.x1 - b.x0)) * 0.98; this.cx = (b.x0 + b.x1) / 2; this.cy = (b.y0 + b.y1) / 2;
    this.draw(c.getContext('2d'), { dpr: 1, noUi: true, noGrid: true });
    delete this.dpr;
    Object.assign(this, saved);
    this.draw();
    return c;
  }
}
