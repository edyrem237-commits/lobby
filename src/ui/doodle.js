// Shared pen / line / eraser doodle tool for papers and image cards.
// Strokes live in a canonical canvas (getSize) and are stored on the object as `data.layers`.
import { uid } from '../util.js';
import { $, show } from './dom.js';
import { renderArt } from '../world/boardRender.js';
import { openColorPicker, rememberColor, normalizeHex, setColorConsumer, closeColorPicker, isPickerOpen } from './colorPicker.js';

function r1(n) { return Math.round(n * 10) / 10; }

function distSeg(p, x1, y1, x2, y2) {
  const vx = x2 - x1, vy = y2 - y1, l2 = vx * vx + vy * vy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - x1) * vx + (p.y - y1) * vy) / l2)) : 0;
  return Math.hypot(x1 + t * vx - p.x, y1 + t * vy - p.y);
}

function hitsTextBox(l, p) {
  return p.x >= l.x && p.x <= l.x + l.w && p.y >= l.y && p.y <= l.y + l.h;
}

function hitsLayer(l, p, radius) {
  if (l.type === 'line') return distSeg(p, l.x1, l.y1, l.x2, l.y2) <= (l.width || 4) / 2 + radius;
  if (l.type === 'stroke' && l.points) {
    const pts = l.points, rr = (l.width || 4) / 2 + radius;
    for (let j = 0; j < pts.length; j += 2) {
      if (Math.hypot(pts[j] - p.x, pts[j + 1] - p.y) < rr) return true;
      if (j + 3 < pts.length && distSeg(p, pts[j], pts[j + 1], pts[j + 2], pts[j + 3]) < rr) return true;
    }
  }
  return false;
}

/**
 * @param {object} opts
 * @param {string} opts.canvasId
 * @param {() => {w:number,h:number}} opts.getSize
 * @param {() => object[]} opts.getLayers  mutates the live array
 * @param {(reason?: string) => void} opts.onChange
 * @param {() => boolean} [opts.canEdit]
 * @param {boolean} [opts.eraseText]  eraser also removes whole text boxes it touches (notebook pages)
 */
export function createDoodle(opts) {
  const S = { tool: 'pen', color: '#b91c1c', width: 6, drawing: null, undo: [], redo: [], enabled: false, snapshot: null };
  const cv = () => $(opts.canvasId);

  function layers() {
    const L = opts.getLayers();
    return Array.isArray(L) ? L : [];
  }
  function canEdit() { return opts.canEdit ? opts.canEdit() : true; }
  function pos(e) {
    const el = cv();
    const r = el.getBoundingClientRect();
    const size = opts.getSize();
    const w = r.width || 1, h = r.height || 1;
    return { x: ((e.clientX - r.left) / w) * size.w, y: ((e.clientY - r.top) / h) * size.h };
  }
  function paint() {
    const el = cv(); if (!el) return;
    renderArt(el, layers(), opts.getSize(), () => paint());
  }
  function snapshot() {
    S.undo.push(JSON.stringify(layers()));
    if (S.undo.length > 80) S.undo.shift();
    S.redo = [];
  }
  function emit(reason) { opts.onChange?.(reason); paint(); }

  function applyColor(c, { remember = true } = {}) {
    const n = normalizeHex(c); if (!n) return S.color;
    S.color = n;
    const chip = opts.colorBtn && $(opts.colorBtn);
    if (chip) chip.style.background = n;
    const inp = opts.colorInput && $(opts.colorInput);
    if (inp) inp.value = n;
    if (remember) rememberColor(n);
    return n;
  }

  function setEnabled(on) {
    S.enabled = !!on;
    const el = cv();
    if (el) {
      el.style.pointerEvents = S.enabled && canEdit() ? 'auto' : 'none';
      el.style.cursor = S.enabled ? (S.tool === 'eraser' ? 'cell' : 'crosshair') : 'default';
      el.classList.toggle('is-draw', S.enabled);
    }
    if (opts.toolsId) show(opts.toolsId, S.enabled);
    if (opts.historyId) $(opts.historyId)?.classList.toggle('hidden', !S.enabled);
    if (opts.toggleId) $(opts.toggleId)?.classList.toggle('on', S.enabled);
    if (S.enabled) {
      setColorConsumer((hex, o) => applyColor(hex, { remember: o?.commit !== false }));
      layout();
    }
    refreshTools();
    paint();
  }

  function layout() {
    const el = cv(); if (!el) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = el.getBoundingClientRect();
    const w = Math.max(2, Math.round(r.width * dpr));
    const h = Math.max(2, Math.round(r.height * dpr));
    if (el.width !== w || el.height !== h) { el.width = w; el.height = h; paint(); }
  }

  function eraseAt(p) {
    const L = layers();
    const next = L.filter((l) => !hitsLayer(l, p, Math.max(8, S.width)) && !(opts.eraseText && l.type === 'text' && hitsTextBox(l, p)));
    if (next.length === L.length) return false;
    L.length = 0; L.push(...next);
    return true;
  }

  function onDown(e) {
    if (!S.enabled || !canEdit()) return;
    if (e.button != null && e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    cv().setPointerCapture?.(e.pointerId);
    const p = pos(e);
    snapshot();
    if (S.tool === 'eraser') {
      S.drawing = { type: 'erase', any: eraseAt(p) };
      emit('erase');
      return;
    }
    if (S.tool === 'line') {
      const l = { type: 'line', id: uid('lin'), color: S.color, width: S.width, x1: r1(p.x), y1: r1(p.y), x2: r1(p.x), y2: r1(p.y) };
      layers().push(l);
      S.drawing = l;
      emit('line');
      return;
    }
    const l = { type: 'stroke', id: uid('stk'), color: S.color, width: S.width, points: [r1(p.x), r1(p.y)] };
    layers().push(l);
    S.drawing = l;
    emit('stroke');
  }
  function snapEnd(x1, y1, x2, y2, shift) {
    if (!shift) return { x2, y2 };
    const dx = x2 - x1, dy = y2 - y1;
    const ang = Math.atan2(dy, dx);
    const snap = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
    const len = Math.hypot(dx, dy);
    return { x2: x1 + Math.cos(snap) * len, y2: y1 + Math.sin(snap) * len };
  }
  function onMove(e) {
    if (!S.drawing) return;
    const p = pos(e);
    if (S.drawing.type === 'erase') {
      if (eraseAt(p)) { S.drawing.any = true; emit('erase'); }
      return;
    }
    if (S.drawing.type === 'line') {
      const s = snapEnd(S.drawing.x1, S.drawing.y1, p.x, p.y, e.shiftKey);
      S.drawing.x2 = r1(s.x2); S.drawing.y2 = r1(s.y2);
      emit('line');
      return;
    }
    const pts = S.drawing.points;
    if (Math.hypot(p.x - pts[pts.length - 2], p.y - pts[pts.length - 1]) >= 1.5) {
      pts.push(r1(p.x), r1(p.y));
      emit('stroke');
    }
  }
  function onUp() {
    if (!S.drawing) return;
    if (S.drawing.type === 'erase' && !S.drawing.any) S.undo.pop();
    if (S.drawing.type === 'stroke' && S.drawing.points.length === 2) S.drawing.points.push(S.drawing.points[0] + 0.5, S.drawing.points[1]);
    if (S.drawing.type === 'line' && Math.hypot(S.drawing.x2 - S.drawing.x1, S.drawing.y2 - S.drawing.y1) < 2) {
      const L = layers();
      const i = L.indexOf(S.drawing);
      if (i >= 0) L.splice(i, 1);
      S.undo.pop();
    } else if (S.drawing.type !== 'erase') {
      rememberColor(S.color);
    }
    S.drawing = null;
    emit('up');
  }

  function undo() {
    if (!S.undo.length) return false;
    const L = layers();
    S.redo.push(JSON.stringify(L));
    const prev = JSON.parse(S.undo.pop());
    L.length = 0; L.push(...prev);
    emit('undo');
    return true;
  }
  function redo() {
    if (!S.redo.length) return false;
    const L = layers();
    S.undo.push(JSON.stringify(L));
    const next = JSON.parse(S.redo.pop());
    L.length = 0; L.push(...next);
    emit('redo');
    return true;
  }

  function setTool(t) { S.tool = t; refreshTools(); }
  function refreshTools() {
    const el = cv();
    if (el && S.enabled) el.style.cursor = S.tool === 'eraser' ? 'cell' : 'crosshair';
    if (!opts.toolsId) return;
    const box = $(opts.toolsId);
    if (!box) return;
    for (const b of box.querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === S.tool);
  }

  function addStroke(points, o = {}) {
    snapshot();
    const l = { type: 'stroke', id: uid('stk'), color: o.color || S.color, width: o.width ?? S.width, points: points.slice() };
    layers().push(l);
    rememberColor(l.color);
    emit('add');
    return l;
  }
  function addLine(x1, y1, x2, y2, o = {}) {
    snapshot();
    const l = { type: 'line', id: uid('lin'), color: o.color || S.color, width: o.width ?? S.width, x1, y1, x2, y2 };
    layers().push(l);
    rememberColor(l.color);
    emit('add');
    return l;
  }

  function bind() {
    const el = cv(); if (!el || el._doodleBound) return;
    el._doodleBound = true;
    el.addEventListener('pointerdown', onDown);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
    el.addEventListener('pointercancel', onUp);
    if (opts.toolsId) {
      $(opts.toolsId)?.addEventListener('click', (e) => {
        const b = e.target?.closest?.('[data-tool]');
        if (b) setTool(b.dataset.tool);
      });
    }
    if (opts.widthInput) $(opts.widthInput).oninput = () => { S.width = +$(opts.widthInput).value; };
    if (opts.toggleId) $(opts.toggleId).onclick = () => setEnabled(!S.enabled);
    if (opts.undoId) $(opts.undoId).onclick = () => undo();
    if (opts.colorBtn) {
      $(opts.colorBtn).onclick = () => {
        setColorConsumer((hex, o) => applyColor(hex, { remember: o?.commit !== false }));
        openColorPicker($(opts.colorBtn), { color: S.color, onChange: (hex, { commit }) => applyColor(hex, { remember: commit }) });
      };
    }
    if (opts.colorInput) $(opts.colorInput).oninput = () => applyColor($(opts.colorInput).value);
  }

  function handleKey(e) {
    if (!S.enabled) return false;
    if (isPickerOpen() && e.key === 'Escape') { closeColorPicker(); return true; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return true; }
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return true; }
    return false;
  }

  return {
    bind, layout, paint, setEnabled, enabled: () => S.enabled, handleKey,
    setTool, tool: () => S.tool, setColor: applyColor, color: () => S.color,
    setWidth: (w) => { S.width = w; }, width: () => S.width,
    undo, redo, addStroke, addLine, layers: () => layers().map((l) => ({ ...l, points: l.points ? l.points.slice() : undefined })),
    closePicker: closeColorPicker,
    // Notebook pages record their own text-box edits in this same undo stack (added in app 0.8.2).
    recordUndo(json) { S.undo.push(json); if (S.undo.length > 80) S.undo.shift(); S.redo = []; },
    resetHistory() { S.undo = []; S.redo = []; S.drawing = null; },
    isDrawing: () => !!S.drawing,
  };
}
