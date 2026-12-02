// Flat whiteboard editor: vector strokes, straight lines, image layers, text boxes, and z-order.
// Data = { layers:[{type:'stroke'|'image'|'line'|'text', ...}] } in board units (later = on top).
import { app, markDirty, requestRender } from '../state.js';
import { $, show, toast } from './dom.js';
import { renderBoard, textBoxFitHeight, normalizeTextLayer } from '../world/boardRender.js';
import { player } from '../player.js';
import * as THREE from 'three';
import { assetById, assetDataURL, assetImage } from './assets.js';
import { uid, nowISO, fmtDate } from '../util.js';
import { pressActions } from '../input/input.js';
import { openColorPicker, closeColorPicker, rememberColor, normalizeHex, setColorConsumer, isPickerOpen } from './colorPicker.js';
import { fontCss, fillFontSelect, pickAndImportFont, loadFontsFor, fontsUsedInLayers, bakeWhenFontsReady } from './fonts.js';

const COLORS = ['#111827', '#b91c1c', '#1d4ed8', '#15803d', '#d97706', '#7c3aed', '#ffffff'];
const S = { rec: null, data: null, tool: 'pen', color: COLORS[0], width: 6, fontSize: 32, fontId: 'system', arrow: false, undo: [], redo: [], startJSON: '', drawing: null, sel: null, sels: [], drag: null, scale: 1, viewZoom: 1, vx: 0, vy: 0, fit: 1, viewW: 1, viewH: 1, dpr: 1, space: false, pointers: new Map(), pinch: null, editing: null, _rd: false };

function primary() { return S.sels[S.sels.length - 1] || null; }
function allSels() {
  if (!S.data) return [];
  const ids = new Set(S.sels.map((l) => l.id));
  return S.data.layers.filter((l) => ids.has(l.id));
}
function isSel(l) { return !!l && S.sels.some((s) => s.id === l.id); }
function syncSel() { S.sel = primary(); }
function selectOnly(l) { S.sels = l ? [l] : []; syncSel(); }
function toggleSel(l) {
  if (!l) return;
  const i = S.sels.findIndex((s) => s.id === l.id);
  if (i >= 0) S.sels.splice(i, 1);
  else S.sels.push(l);
  syncSel();
}
function rebindSels() {
  if (!S.data) { S.sels = []; syncSel(); return; }
  S.sels = S.sels.map((l) => S.data.layers.find((x) => x.id === l.id)).filter(Boolean);
  syncSel();
}

function applyColor(c, { commit = true, remember = true } = {}) {
  const n = normalizeHex(c); if (!n) return;
  S.color = n;
  if (commit) {
    const cols = allSels().filter((l) => (l.type === 'line' || l.type === 'stroke' || l.type === 'text') && !l.locked);
    if (cols.length) { snapshot(); for (const l of cols) l.color = n; draw(); }
  }
  refreshToolbar();
  if (remember) rememberColor(n);
}

function snapshot() { S.undo.push(JSON.stringify(S.data.layers)); if (S.undo.length > 80) S.undo.shift(); S.redo = []; }
function undo() { if (!S.undo.length) return; S.redo.push(JSON.stringify(S.data.layers)); S.data.layers = JSON.parse(S.undo.pop()); rebindSels(); draw(); }
function redo() { if (!S.redo.length) return; S.undo.push(JSON.stringify(S.data.layers)); S.data.layers = JSON.parse(S.redo.pop()); rebindSels(); draw(); }

function buildToolbar() {
  const tb = $('boardToolbar'); tb.innerHTML = '';
  const btn = (label, title, fn, k) => { const b = document.createElement('button'); b.innerHTML = label; b.title = title; if (k) b.dataset.k = k; b.onclick = fn; tb.appendChild(b); return b; };
  const sep = () => { const s = document.createElement('span'); s.className = 'sep'; tb.appendChild(s); };
  btn('✏️ Pen', 'Pen (P)', () => setTool('pen'), 'pen');
  btn('📏 Line', 'Straight line (L). Shift snaps to 15°', () => setTool('line'), 'line');
  btn('🧽 Eraser', 'Eraser: removes strokes and lines it touches (X)', () => setTool('eraser'), 'eraser');
  btn('🖐 Select', 'Select / move / resize (V)', () => setTool('select'), 'select');
  btn('T Text', 'Text box (T). Click or drag to place, then type. Double-click to re-edit.', () => setTool('text'), 'text');
  sep();
  for (const c of COLORS) {
    const b = btn('', c, () => {
      applyColor(c);
      if (S.tool !== 'pen' && S.tool !== 'line' && S.tool !== 'text') setTool('pen');
    }, 'c' + c);
    b.className = 'swatch'; b.style.background = c;
  }
  const wheel = btn('<span class="chip"></span>Wheel', 'Color wheel and recent colors', () => {
    openColorPicker($('boardColorBtn'), { color: S.color, onChange: (hex, { commit }) => applyColor(hex, { commit, remember: commit }) });
  }, 'wheel');
  wheel.id = 'boardColorBtn';
  wheel.setAttribute('data-open-color', '');
  const hist = document.createElement('div');
  hist.id = 'boardColorHistory';
  hist.className = 'cwHistory';
  hist.dataset.colorHistory = '';
  tb.appendChild(hist);
  sep();
  const lab = document.createElement('label'); lab.className = 'small'; lab.innerHTML = 'Size <input type="range" id="boardWidth" min="1" max="40" step="1"> <span id="boardWidthVal"></span>'; tb.appendChild(lab);
  const flab = document.createElement('label'); flab.className = 'small'; flab.id = 'boardFontLab'; flab.innerHTML = 'Text size <input type="range" id="boardFont" min="14" max="96" step="1"> <span id="boardFontVal"></span>'; tb.appendChild(flab);
  const famLab = document.createElement('label'); famLab.className = 'small'; famLab.id = 'boardFontFamLab'; famLab.textContent = 'Family ';
  const fam = document.createElement('select'); fam.id = 'boardFontFamily'; fam.className = 'fontPicker'; fam.title = 'Font family';
  famLab.appendChild(fam); tb.appendChild(famLab);
  fillFontSelect(fam, S.fontId);
  fam.onchange = async () => {
    if (fam.value === '__import__') {
      const rec = await pickAndImportFont();
      fillFontSelect(fam, rec?.id || S.fontId);
      if (!rec) return;
      applyFont(rec.id);
      return;
    }
    applyFont(fam.value);
  };
  sep();
  btn('➤ Arrow', 'Arrowhead on new lines (toggle). Also applies to the selected line.', () => {
    S.arrow = !S.arrow;
    const lines = allSels().filter((l) => l.type === 'line' && !l.locked);
    if (lines.length) { snapshot(); for (const l of lines) l.arrow = S.arrow; draw(); }
    refreshToolbar();
  }, 'arrow');
  sep();
  btn('↶', 'Undo (Ctrl+Z)', undo); btn('↷', 'Redo (Ctrl+Shift+Z)', redo);
  btn('🗑 Clear', 'Clear the board (undoable)', () => { if (!S.data.layers.length) return; snapshot(); S.data.layers = []; selectOnly(null); draw(); });
  sep();
  btn('🖼 Add image', 'Place an image on the board (or paste / drop one)', () => openAssetPicker());
  btn('✕ Delete', 'Delete the selected layer (Del)', () => deleteSelected(), 'delimg');
  sep();
  btn('⬆ Front', 'Bring to front (Ctrl+Shift+])', () => reorderSel('front'));
  btn('▲ Forward', 'Bring forward (Ctrl+])', () => reorderSel('forward'));
  btn('▼ Backward', 'Send backward (Ctrl+[)', () => reorderSel('backward'));
  btn('⬇ Back', 'Send to back (Ctrl+Shift+[)', () => reorderSel('back'));
  const w = $('boardWidth'); w.value = S.width; $('boardWidthVal').textContent = S.width;
  w.oninput = () => {
    S.width = +w.value; $('boardWidthVal').textContent = S.width;
    const ws = allSels().filter((l) => (l.type === 'line' || l.type === 'stroke') && !l.locked);
    if (ws.length) { snapshot(); for (const l of ws) l.width = S.width; draw(); }
  };
  const fs = $('boardFont'); fs.value = S.fontSize; $('boardFontVal').textContent = S.fontSize;
  fs.oninput = () => {
    S.fontSize = +fs.value; $('boardFontVal').textContent = S.fontSize;
    const ts = allSels().filter((l) => l.type === 'text' && !l.locked);
    if (ts.length) { snapshot(); for (const l of ts) { l.fontSize = S.fontSize; l.h = Math.max(l.h, textBoxFitHeight(l)); } if (S.editing) syncTextEditor(); draw(); }
  };
}
function applyFont(id) {
  S.fontId = id || 'system';
  const ts = allSels().filter((l) => l.type === 'text' && !l.locked);
  const css = fontCss(S.fontId);
  const paint = () => { if (S.editing) syncTextEditor(); draw(); };
  if (ts.length) {
    snapshot();
    for (const l of ts) { l.font = S.fontId; l.h = Math.max(l.h, textBoxFitHeight(l)); }
    paint();
    loadFontsFor([css]).then(paint);
  }
  const sel = $('boardFontFamily');
  if (sel) fillFontSelect(sel, S.fontId);
  refreshToolbar();
}
function refreshToolbar() {
  for (const b of $('boardToolbar').querySelectorAll('button[data-k]')) {
    const k = b.dataset.k;
    b.classList.toggle('on', k === S.tool || k === 'arrow' && S.arrow || (k === 'c' + S.color && (S.tool === 'pen' || S.tool === 'line' || S.tool === 'text')));
  }
  const d = $('boardToolbar').querySelector('[data-k="delimg"]'); if (d) d.disabled = !allSels().some((l) => !l.locked);
  const cur = S.drag?.mode === 'pan' || S.space ? 'grab' : S.tool === 'select' ? 'default' : S.tool === 'eraser' ? 'cell' : S.tool === 'text' ? 'text' : 'crosshair';
  $('boardCanvas').style.cursor = cur;
  const showFont = (S.tool === 'text' || allSels().some((l) => l.type === 'text'));
  const fl = $('boardFontLab'); if (fl) fl.style.display = showFont ? '' : 'none';
  const ff = $('boardFontFamLab'); if (ff) ff.style.display = showFont ? '' : 'none';
  const sel = $('boardFontFamily');
  if (sel && sel.value !== '__import__') {
    const tsel = allSels().find((l) => l.type === 'text');
    const cur = tsel?.font || S.fontId;
    fillFontSelect(sel, cur);
  }
  const chip = $('boardColorBtn')?.querySelector('.chip'); if (chip) chip.style.background = S.color;
  refreshLayers();
}
function setTool(t) { if (S.editing) endTextEdit(true); S.tool = t; if (t !== 'select') selectOnly(null); refreshToolbar(); draw(); }

export function initBoardEditor() {
  buildToolbar();
  setColorConsumer((hex, opts) => applyColor(hex, { commit: opts?.commit !== false, remember: true }));
  $('boardDone').onclick = () => closeBoard(true);
  const cv = $('boardCanvas');
  cv.addEventListener('pointerdown', onDown);
  cv.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerup', onUp);
  cv.addEventListener('pointercancel', onUp);
  cv.addEventListener('contextmenu', onCtx);
  cv.addEventListener('wheel', onWheel, { passive: false });
  cv.addEventListener('dblclick', onDblClick);
  const view = $('boardView');
  if (view) view.addEventListener('wheel', onWheel, { passive: false });
  $('boardZoomIn').onclick = () => zoomBy(1.2);
  $('boardZoomOut').onclick = () => zoomBy(1 / 1.2);
  $('boardZoomFit').onclick = () => fitView();
  const te = $('boardTextEdit');
  te.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); endTextEdit(true); return; }
  });
  te.addEventListener('input', () => {
    if (!S.editing) return;
    S.editing.text = te.value;
    S.editing.h = Math.max(S.editing.h, textBoxFitHeight(S.editing));
    syncTextEditor();
    draw();
    dirty3d();
  });
  te.addEventListener('blur', () => { if (S.editing) endTextEdit(true); });
  $('boardEditor').addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.code === 'Space') { S.space = true; refreshToolbar(); if (e.target?.tagName !== 'TEXTAREA') e.preventDefault(); }
    if (e.key === 'Escape') {
      hideCtx(); e.preventDefault();
      if (isPickerOpen()) { closeColorPicker(); return; }
      if (S.editing) { endTextEdit(true); return; }
      closeBoard(true); return;
    }
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target?.tagName)) return;
    if (e.key === '0' || ((e.ctrlKey || e.metaKey) && (e.code === 'Digit0' || e.key === '0'))) { e.preventDefault(); fitView(); return; }
    for (const a of pressActions(e, 'board')) {
      if (a.id === 'undo') { e.preventDefault(); undo(); return; }
      if (a.id === 'redo') { e.preventDefault(); redo(); return; }
      if (a.id === 'delete' && allSels().some((l) => !l.locked)) { e.preventDefault(); deleteSelected(); return; }
      if (a.id === 'toolPen') { setTool('pen'); return; }
      if (a.id === 'toolEraser') { setTool('eraser'); return; }
      if (a.id === 'toolSelect') { setTool('select'); return; }
      if (a.id === 'toolLine') { setTool('line'); return; }
      if (a.id === 'toolText') { setTool('text'); return; }
      if (a.id === 'layerForward') { e.preventDefault(); reorderSel('forward'); return; }
      if (a.id === 'layerBackward') { e.preventDefault(); reorderSel('backward'); return; }
      if (a.id === 'layerFront') { e.preventDefault(); reorderSel('front'); return; }
      if (a.id === 'layerBack') { e.preventDefault(); reorderSel('back'); return; }
    }
  });
  $('boardEditor').addEventListener('keyup', (e) => {
    if (e.code === 'Space') { S.space = false; if (S.drag?.mode === 'pan' && e.button !== 1) { S.drag = null; } refreshToolbar(); }
  });
  window.addEventListener('resize', () => { if (S.rec) layout(); });
  document.addEventListener('pointerdown', (e) => { if (!$('boardCtx')?.contains(e.target)) hideCtx(); });
}

function layout() {
  const view = $('boardView') || $('boardCanvas').parentElement;
  const cv = $('boardCanvas');
  const vw = Math.max(120, view.clientWidth || window.innerWidth * 0.7);
  const vh = Math.max(120, view.clientHeight || window.innerHeight - 200);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.style.width = `${vw}px`; cv.style.height = `${vh}px`;
  cv.width = Math.round(vw * dpr); cv.height = Math.round(vh * dpr);
  S.viewW = vw; S.viewH = vh; S.dpr = dpr;
  S.fit = Math.min(vw / S.data.canvas.w, vh / S.data.canvas.h);
  updateScale();
  draw();
  syncTextEditor();
}

function updateScale() { S.scale = (S.fit * S.viewZoom) * (S.dpr || 1); }

function viewK() { return S.fit * S.viewZoom; }

function toBoard(e) {
  const r = $('boardCanvas').getBoundingClientRect();
  const k = viewK() || 1;
  return { x: S.vx + (e.clientX - r.left - r.width / 2) / k, y: S.vy + (e.clientY - r.top - r.height / 2) / k };
}

function boardToView(x, y) {
  const r = $('boardCanvas').getBoundingClientRect();
  const k = viewK();
  return { x: r.width / 2 + (x - S.vx) * k, y: r.height / 2 + (y - S.vy) * k };
}

function clampZoom(z) { return Math.max(0.25, Math.min(8, z)); }

function updateZoomLabel() {
  const el = $('boardZoomPct'); if (el) el.textContent = `${Math.round(S.viewZoom * 100)}%`;
}

export function fitView() {
  if (!S.data) return;
  S.viewZoom = 1;
  S.vx = S.data.canvas.w / 2;
  S.vy = S.data.canvas.h / 2;
  updateScale(); updateZoomLabel(); draw(); syncTextEditor();
}

function zoomAt(clientX, clientY, factor) {
  if (!S.data) return;
  const r = $('boardCanvas').getBoundingClientRect();
  const p = toBoard({ clientX, clientY });
  S.viewZoom = clampZoom(S.viewZoom * factor);
  const k = viewK();
  S.vx = p.x - (clientX - r.left - r.width / 2) / k;
  S.vy = p.y - (clientY - r.top - r.height / 2) / k;
  updateScale(); updateZoomLabel(); draw(); syncTextEditor();
}

function zoomBy(factor) {
  const r = $('boardCanvas').getBoundingClientRect();
  zoomAt(r.left + S.viewW / 2, r.top + S.viewH / 2, factor);
}

function onWheel(e) {
  if (!S.rec) return;
  e.preventDefault();
  const factor = Math.exp(-e.deltaY * 0.0018);
  zoomAt(e.clientX, e.clientY, factor);
}

function applyViewTransform(g) {
  const k = viewK() * S.dpr;
  const tx = (S.viewW / 2 - S.vx * viewK()) * S.dpr;
  const ty = (S.viewH / 2 - S.vy * viewK()) * S.dpr;
  g.setTransform(k, 0, 0, k, tx, ty);
}

const HANDLE = 22;
function handleR() { return HANDLE / Math.max(0.35, S.scale) * 0.6; }
function toLocal(L, p) {
  const cx = L.x + L.w / 2, cy = L.y + L.h / 2, a = -(L.rotation || 0);
  const dx = p.x - cx, dy = p.y - cy;
  return { x: dx * Math.cos(a) - dy * Math.sin(a), y: dx * Math.sin(a) + dy * Math.cos(a) };
}
function distSeg(p, x1, y1, x2, y2) {
  const vx = x2 - x1, vy = y2 - y1, L2 = vx * vx + vy * vy || 1;
  const t = Math.max(0, Math.min(1, ((p.x - x1) * vx + (p.y - y1) * vy) / L2));
  return Math.hypot(x1 + t * vx - p.x, y1 + t * vy - p.y);
}
function hitImage(p) {
  const L = S.data.layers;
  for (let i = L.length - 1; i >= 0; i--) {
    const l = L[i]; if (l.type !== 'image' || l.hidden) continue;
    const q = toLocal(l, p); if (Math.abs(q.x) <= l.w / 2 && Math.abs(q.y) <= l.h / 2) return l;
  }
  return null;
}
function hitLayer(p) {
  const L = S.data.layers;
  for (let i = L.length - 1; i >= 0; i--) {
    const l = L[i];
    if (l.hidden) continue;
    if (l.type === 'image') {
      const q = toLocal(l, p); if (Math.abs(q.x) <= l.w / 2 && Math.abs(q.y) <= l.h / 2) return l;
    } else if (l.type === 'line') {
      if (distSeg(p, l.x1, l.y1, l.x2, l.y2) <= (l.width || 4) / 2 + handleR()) return l;
    } else if (l.type === 'stroke' && l.points) {
      const pts = l.points, rr = (l.width || 4) / 2 + 8;
      for (let j = 0; j < pts.length; j += 2) {
        if (Math.hypot(pts[j] - p.x, pts[j + 1] - p.y) < rr) return l;
        if (j + 3 < pts.length && distSeg(p, pts[j], pts[j + 1], pts[j + 2], pts[j + 3]) < rr) return l;
      }
    } else if (l.type === 'text') {
      if (p.x >= l.x && p.x <= l.x + l.w && p.y >= l.y && p.y <= l.y + l.h) return l;
    }
  }
  return null;
}
function hitHandle(l, p) {
  if (l.type === 'image') {
    const q = toLocal(l, p), r = handleR() * 1.6;
    if (Math.hypot(q.x - l.w / 2, q.y - l.h / 2) < r) return 'resize';
    if (Math.hypot(q.x, q.y - (-l.h / 2 - handleR() * 3)) < r) return 'rotate';
  } else if (l.type === 'text') {
    const r = handleR() * 1.6;
    if (Math.hypot(p.x - (l.x + l.w), p.y - (l.y + l.h)) < r) return 'resize';
  } else if (l.type === 'line') {
    const r = handleR() * 1.8;
    if (Math.hypot(p.x - l.x1, p.y - l.y1) < r) return 'p1';
    if (Math.hypot(p.x - l.x2, p.y - l.y2) < r) return 'p2';
  }
  return null;
}

function eraseAt(p, radius) {
  let removed = false;
  S.data.layers = S.data.layers.filter((l) => {
    if (l.locked || l.hidden) return true;
    if (l.type === 'stroke') {
      const pts = l.points, rr = radius + l.width / 2;
      for (let i = 0; i < pts.length; i += 2) {
        if (Math.hypot(pts[i] - p.x, pts[i + 1] - p.y) < rr) { removed = true; return false; }
        if (i + 3 < pts.length && distSeg(p, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]) < rr) { removed = true; return false; }
      }
      return true;
    }
    if (l.type === 'line') {
      if (distSeg(p, l.x1, l.y1, l.x2, l.y2) < radius + (l.width || 4) / 2) { removed = true; return false; }
    }
    return true;
  });
  rebindSels();
  return removed;
}

function snapEnd(x1, y1, x2, y2, shift) {
  if (!shift) return { x2, y2 };
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const snapped = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12);
  return { x2: x1 + Math.cos(snapped) * len, y2: y1 + Math.sin(snapped) * len };
}

function onDown(e) {
  if (app.readOnly && e.button !== 1 && !S.space) { toast('Read-only save'); return; }
  hideCtx();
  S.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (S.pointers.size === 2) {
    const [a, b] = [...S.pointers.values()];
    S.pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom: S.viewZoom, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
    S.drag = null; S.drawing = null;
    return;
  }
  if (e.button === 1 || S.space || e.buttons === 4) {
    e.preventDefault();
    S.drag = { mode: 'pan', lastX: e.clientX, lastY: e.clientY };
    $('boardCanvas').setPointerCapture?.(e.pointerId);
    refreshToolbar();
    return;
  }
  $('boardCanvas').setPointerCapture?.(e.pointerId);
  const p = toBoard(e);
  if (S.editing && e.target !== $('boardTextEdit')) endTextEdit(true);
  if (S.tool === 'text') {
    const existing = hitLayer(p);
    if (existing?.type === 'text') {
      setTool('select');
      if (!isSel(existing)) selectOnly(existing);
      const moving = allSels().filter((x) => !x.locked);
      if (moving.length) {
        snapshot();
        S.drag = { mode: 'move', start: p, origs: moving.map((x) => ({ l: x, g: cloneGeom(x) })), moved: false };
      }
      refreshToolbar(); draw(); return;
    }
    snapshot();
    S.drawing = { type: 'text', id: uid('txt'), x: r1(p.x), y: r1(p.y), w: 0, h: 0, text: '', color: S.color, fontSize: S.fontSize };
    S.data.layers.push(S.drawing);
    draw(); return;
  }
  if (S.tool === 'pen') {
    snapshot();
    S.drawing = { type: 'stroke', id: uid('stk'), color: S.color, width: S.width, points: [r1(p.x), r1(p.y)] };
    S.data.layers.push(S.drawing);
  } else if (S.tool === 'line') {
    snapshot();
    S.drawing = { type: 'line', id: uid('lin'), color: S.color, width: S.width, x1: r1(p.x), y1: r1(p.y), x2: r1(p.x), y2: r1(p.y), arrow: !!S.arrow };
    S.data.layers.push(S.drawing);
  } else if (S.tool === 'eraser') {
    snapshot();
    S.drag = { erase: true, any: eraseAt(p, Math.max(8, S.width * 1.5)) };
  } else if (S.tool === 'select') {
    const multiKey = e.shiftKey || e.ctrlKey || e.metaKey;
    // Shift on a handle while already selected starts a transform (Shift then snaps during the drag).
    // Shift+click on the item body toggles membership — handles take priority so snap still works.
    let handleOn = null;
    for (const l of allSels()) {
      if (l.locked) continue;
      const h = hitHandle(l, p);
      if (h) { handleOn = { l, h }; break; }
    }
    if (handleOn) {
      snapshot();
      S.drag = { mode: handleOn.h, start: p, orig: cloneGeom(handleOn.l), target: handleOn.l };
      draw(); return;
    }
    const l = hitLayer(p);
    if (multiKey) {
      if (l) toggleSel(l);
      refreshToolbar(); draw(); return;
    }
    if (l) {
      if (!isSel(l)) selectOnly(l);
      const moving = allSels().filter((x) => !x.locked);
      if (moving.length) {
        snapshot();
        S.drag = { mode: 'move', start: p, origs: moving.map((x) => ({ l: x, g: cloneGeom(x) })), moved: false };
      }
    } else {
      selectOnly(null);
      S.drag = { mode: 'marquee', start: p, cur: p, add: false };
    }
    refreshToolbar();
  }
  draw();
}
function cloneGeom(l) {
  if (l.type === 'image') return { ...l };
  if (l.type === 'line') return { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2 };
  if (l.type === 'stroke') return { points: l.points.slice() };
  return { ...l };
}
function applyDelta(l, o, dx, dy) {
  if (l.type === 'image' || l.type === 'text') { l.x = r1(o.x + dx); l.y = r1(o.y + dy); }
  else if (l.type === 'line') { l.x1 = r1(o.x1 + dx); l.y1 = r1(o.y1 + dy); l.x2 = r1(o.x2 + dx); l.y2 = r1(o.y2 + dy); }
  else if (l.type === 'stroke') { l.points = o.points.map((v, i) => r1(v + (i % 2 === 0 ? dx : dy))); }
}
function layerBBox(l) {
  if (l.type === 'text') return { x: l.x, y: l.y, w: l.w, h: l.h };
  if (l.type === 'image') {
    const rot = l.rotation || 0;
    if (!rot) return { x: l.x, y: l.y, w: l.w, h: l.h };
    const cx = l.x + l.w / 2, cy = l.y + l.h / 2, c = Math.cos(rot), s = Math.sin(rot);
    const pts = [[-l.w / 2, -l.h / 2], [l.w / 2, -l.h / 2], [l.w / 2, l.h / 2], [-l.w / 2, l.h / 2]]
      .map(([dx, dy]) => [cx + dx * c - dy * s, cy + dx * s + dy * c]);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    return { x: minX, y: minY, w: Math.max(...xs) - minX, h: Math.max(...ys) - minY };
  }
  if (l.type === 'line') {
    const minX = Math.min(l.x1, l.x2), minY = Math.min(l.y1, l.y2);
    return { x: minX, y: minY, w: Math.abs(l.x2 - l.x1) || 1, h: Math.abs(l.y2 - l.y1) || 1 };
  }
  if (l.type === 'stroke' && l.points?.length) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < l.points.length; i += 2) {
      minX = Math.min(minX, l.points[i]); maxX = Math.max(maxX, l.points[i]);
      minY = Math.min(minY, l.points[i + 1]); maxY = Math.max(maxY, l.points[i + 1]);
    }
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  }
  return { x: 0, y: 0, w: 0, h: 0 };
}
function boxesOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}
function unionBoxes(boxes) {
  if (!boxes.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const b of boxes) {
    minX = Math.min(minX, b.x); minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w); maxY = Math.max(maxY, b.y + b.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

function onMove(e) {
  if (S.pointers.has(e.pointerId)) S.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (S.pinch && S.pointers.size >= 2) {
    const [a, b] = [...S.pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    if (S.pinch.dist > 1) zoomAt((a.x + b.x) / 2, (a.y + b.y) / 2, dist / S.pinch.dist * (S.pinch.zoom / S.viewZoom));
    S.pinch.dist = dist; S.pinch.zoom = S.viewZoom;
    return;
  }
  if (S.drag?.mode === 'pan') {
    const k = viewK() || 1;
    S.vx -= (e.clientX - S.drag.lastX) / k;
    S.vy -= (e.clientY - S.drag.lastY) / k;
    S.drag.lastX = e.clientX; S.drag.lastY = e.clientY;
    draw(); syncTextEditor();
    return;
  }
  const p = toBoard(e);
  if (S.drawing?.type === 'text') {
    S.drawing.w = r1(p.x - S.drawing.x);
    S.drawing.h = r1(p.y - S.drawing.y);
    draw(); return;
  }
  if (S.drawing?.type === 'stroke') {
    const pts = S.drawing.points;
    const lx = pts[pts.length - 2], ly = pts[pts.length - 1];
    if (Math.hypot(p.x - lx, p.y - ly) >= 1.5) { pts.push(r1(p.x), r1(p.y)); draw(); }
    return;
  }
  if (S.drawing?.type === 'line') {
    const s = snapEnd(S.drawing.x1, S.drawing.y1, p.x, p.y, e.shiftKey);
    S.drawing.x2 = r1(s.x2); S.drawing.y2 = r1(s.y2);
    draw();
    return;
  }
  if (S.drag?.erase) { if (eraseAt(p, Math.max(8, S.width * 1.5))) { S.drag.any = true; draw(); } return; }
  if (S.drag?.mode === 'marquee') { S.drag.cur = p; draw(); return; }
  if (S.drag?.mode === 'move' && S.drag.origs) {
    const dx = p.x - S.drag.start.x, dy = p.y - S.drag.start.y;
    for (const { l, g } of S.drag.origs) applyDelta(l, g, dx, dy);
    S.drag.moved = true;
    draw();
    return;
  }
  const l = S.drag?.target || (S.sels.length === 1 ? primary() : null);
  if (S.drag && l && !l.locked && S.drag.orig) {
    const o = S.drag.orig, dx = p.x - S.drag.start.x, dy = p.y - S.drag.start.y;
    if (S.drag.mode === 'resize' && l.type === 'text') {
      // Google Docs-style frame: top-left stays put. Plain drag maps mouse X to
      // width and mouse Y to height independently (not a uniform scale). fontSize
      // is unchanged; text rewraps at the new width. Height cannot go below the
      // wrapped content (effective h = max(mouseHeight, textBoxFitHeight)).
      // Shift+drag is the typographic scale: width, height, and fontSize grow
      // together from the same origin (kept because it does not fight the
      // independent-axis path).
      l.x = o.x;
      l.y = o.y;
      if (e.shiftKey) {
        const d0 = Math.hypot(o.w, o.h) || 1, d1 = Math.hypot(p.x - o.x, p.y - o.y);
        const k = Math.max(0.2, d1 / d0);
        l.w = r1(Math.max(40, o.w * k));
        l.fontSize = Math.max(8, Math.round((o.fontSize || 28) * k));
        l.h = r1(Math.max(o.h * k, textBoxFitHeight(l)));
      } else {
        l.fontSize = o.fontSize;
        l.w = r1(Math.max(40, p.x - o.x));
        const mouseH = Math.max(8, p.y - o.y);
        l.h = r1(Math.max(mouseH, textBoxFitHeight(l)));
      }
      if (S.editing === l) syncTextEditor();
    } else if (S.drag.mode === 'resize' && l.type === 'image') {
      const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
      const d0 = Math.hypot(o.w / 2, o.h / 2), d1 = Math.hypot(p.x - cx, p.y - cy);
      const k = Math.max(0.05, d1 / d0);
      l.w = r1(o.w * k); l.h = r1(o.h * k); l.x = r1(cx - l.w / 2); l.y = r1(cy - l.h / 2);
    } else if (S.drag.mode === 'rotate' && l.type === 'image') {
      const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
      let a = Math.atan2(p.y - cy, p.x - cx) + Math.PI / 2;
      if (e.shiftKey) a = Math.round(a / (Math.PI / 12)) * (Math.PI / 12);
      l.rotation = Math.round(a * 1000) / 1000;
    } else if (S.drag.mode === 'p1' && l.type === 'line') {
      const s = snapEnd(l.x2, l.y2, p.x, p.y, e.shiftKey);
      l.x1 = r1(s.x2); l.y1 = r1(s.y2);
    } else if (S.drag.mode === 'p2' && l.type === 'line') {
      const s = snapEnd(l.x1, l.y1, p.x, p.y, e.shiftKey);
      l.x2 = r1(s.x2); l.y2 = r1(s.y2);
    }
    draw();
  }
}
function onUp(e) {
  if (e) S.pointers.delete(e.pointerId);
  if (S.pointers.size < 2) S.pinch = null;
  if (S.drawing?.type === 'text') {
    let { x, y, w, h } = S.drawing;
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    if (w < 24 || h < 18) { w = Math.max(w, 240); h = Math.max(h, 64); }
    S.drawing.x = r1(x); S.drawing.y = r1(y); S.drawing.w = r1(Math.max(40, w));
    S.drawing.h = r1(Math.max(h, textBoxFitHeight(S.drawing)));
    const box = S.drawing;
    S.drawing = null;
    rememberColor(S.color);
    selectOnly(box); S.tool = 'select'; refreshToolbar();
    startTextEdit(box);
    draw(); return;
  }
  if (S.drawing) {
    if (S.drawing.type === 'stroke' && S.drawing.points.length === 2) S.drawing.points.push(S.drawing.points[0] + 0.5, S.drawing.points[1]);
    if (S.drawing.type === 'line' && Math.hypot(S.drawing.x2 - S.drawing.x1, S.drawing.y2 - S.drawing.y1) < 2) {
      S.data.layers = S.data.layers.filter((l) => l !== S.drawing);
      S.undo.pop();
    } else {
      rememberColor(S.color);
    }
    S.drawing = null;
  }
  if (S.drag?.erase && !S.drag.any) S.undo.pop();
  if (S.drag && S.drag.mode === 'move' && !S.drag.moved) S.undo.pop();
  if (S.drag?.mode === 'marquee') {
    const a = S.drag.start, b = S.drag.cur;
    const box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
    if (box.w > 4 || box.h > 4) {
      const hits = S.data.layers.filter((l) => !l.hidden && boxesOverlap(layerBBox(l), box));
      S.sels = hits;
      syncSel();
    }
  }
  S.drag = null; draw();
}
const r1 = (v) => Math.round(v * 10) / 10;

function dirty3d() {
  requestRender();
  if (!S.rec || S._rd) return;
  S._rd = true;
  requestAnimationFrame(() => { S._rd = false; S.rec?.redraw(); requestRender(); });
}

function draw() {
  if (!S.data) return;
  const cv = $('boardCanvas');
  const g0 = cv.getContext('2d');
  g0.setTransform(1, 0, 0, 1, 0, 0);
  g0.clearRect(0, 0, cv.width, cv.height);
  g0.fillStyle = '#12151c';
  g0.fillRect(0, 0, cv.width, cv.height);
  applyViewTransform(g0);
  g0.save();
  g0.beginPath();
  g0.rect(0, 0, S.data.canvas.w, S.data.canvas.h);
  g0.clip();
  renderBoard(cv, S.data, () => draw(), {
    keepTransform: true,
    after: (g) => {
      const sels = allSels().filter((l) => !l.hidden);
      const hr = handleR();
      const drawOne = (l, handles) => {
        g.save();
        g.strokeStyle = '#4fb3ff'; g.lineWidth = 3 / S.scale; g.fillStyle = '#4fb3ff';
        if (l.type === 'image') {
          g.translate(l.x + l.w / 2, l.y + l.h / 2); g.rotate(l.rotation || 0);
          g.setLineDash([10 / S.scale, 6 / S.scale]);
          g.strokeRect(-l.w / 2, -l.h / 2, l.w, l.h); g.setLineDash([]);
          if (handles) {
            g.beginPath(); g.rect(l.w / 2 - hr, l.h / 2 - hr, hr * 2, hr * 2); g.fill();
            g.beginPath(); g.moveTo(0, -l.h / 2); g.lineTo(0, -l.h / 2 - hr * 3); g.stroke();
            g.beginPath(); g.arc(0, -l.h / 2 - hr * 3, hr, 0, Math.PI * 2); g.fill();
          }
        } else if (l.type === 'line') {
          g.setLineDash([8 / S.scale, 5 / S.scale]);
          g.beginPath(); g.moveTo(l.x1, l.y1); g.lineTo(l.x2, l.y2); g.stroke(); g.setLineDash([]);
          if (handles) {
            g.beginPath(); g.arc(l.x1, l.y1, hr, 0, Math.PI * 2); g.fill();
            g.beginPath(); g.arc(l.x2, l.y2, hr, 0, Math.PI * 2); g.fill();
          }
        } else if (l.type === 'text') {
          g.setLineDash([10 / S.scale, 6 / S.scale]);
          g.strokeRect(l.x, l.y, l.w, l.h); g.setLineDash([]);
          if (handles) {
            const hr = handleR();
            g.beginPath(); g.rect(l.x + l.w - hr, l.y + l.h - hr, hr * 2, hr * 2); g.fill();
          }
        } else if (l.type === 'stroke' && l.points?.length) {
          const bb = layerBBox(l);
          g.setLineDash([8 / S.scale, 5 / S.scale]);
          g.strokeRect(bb.x - 6, bb.y - 6, bb.w + 12, bb.h + 12);
          g.setLineDash([]);
        }
        g.restore();
      };
      const handles = sels.length === 1;
      for (const l of sels) drawOne(l, handles);
      if (sels.length > 1) {
        const u = unionBoxes(sels.map(layerBBox));
        if (u) {
          g.save();
          g.strokeStyle = '#7dd3fc'; g.lineWidth = 2 / S.scale;
          g.setLineDash([12 / S.scale, 7 / S.scale]);
          g.strokeRect(u.x - 10, u.y - 10, u.w + 20, u.h + 20);
          g.restore();
        }
      }
      if (S.drag?.mode === 'marquee') {
        const a = S.drag.start, b = S.drag.cur;
        g.save();
        g.strokeStyle = '#38bdf8'; g.fillStyle = 'rgba(56,189,248,0.12)'; g.lineWidth = 1.5 / S.scale;
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
        g.fillRect(x, y, w, h); g.strokeRect(x, y, w, h);
        g.restore();
      }
    },
  });
  g0.restore();
  // board frame in board units
  applyViewTransform(g0);
  g0.strokeStyle = '#9aa3ad';
  g0.lineWidth = 10 / S.scale;
  g0.strokeRect(0, 0, S.data.canvas.w, S.data.canvas.h);
  refreshLayers();
  dirty3d();
}

function deleteSelected() {
  const doomed = allSels().filter((l) => !l.locked);
  if (!doomed.length) return;
  snapshot();
  const drop = new Set(doomed);
  S.data.layers = S.data.layers.filter((l) => !drop.has(l));
  S.sels = allSels(); // leftover locked ones
  syncSel();
  refreshToolbar(); draw();
}

function layerLabel(l) {
  if (l.type === 'image') {
    const a = assetById(l.assetId);
    return a?.name ? `Image · ${a.name}` : 'Image';
  }
  if (l.type === 'line') return l.arrow ? 'Line (arrow)' : 'Line';
  if (l.type === 'stroke') return 'Stroke';
  if (l.type === 'text') {
    const s = String(l.text || '').replace(/\s+/g, ' ').trim();
    return s ? `Text · ${s.slice(0, 32)}` : 'Text box';
  }
  return l.type || 'Layer';
}
function layerColor(l) { return l.color || (l.type === 'image' ? '#64748b' : '#999'); }

function refreshLayers() {
  const box = $('boardLayersList');
  if (!box || !S.data) return;
  const layers = S.data.layers;
  const html = [];
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    const on = isSel(l) ? ' on' : '';
    const hid = l.hidden ? ' is-hidden' : '';
    const lk = l.locked ? ' is-locked' : '';
    html.push(`<li class="layerRow${on}${hid}${lk}" data-i="${i}" title="${layerLabel(l)}">
      <span class="sw" style="background:${layerColor(l)}"></span>
      <span class="lab">${esc(layerLabel(l))}</span>
      <button type="button" data-act="hide" title="${l.hidden ? 'Show' : 'Hide'}">${l.hidden ? '👁‍🗨' : '👁'}</button>
      <button type="button" data-act="lock" title="${l.locked ? 'Unlock' : 'Lock'}">${l.locked ? '🔒' : '🔓'}</button>
    </li>`);
  }
  if (!layers.length) html.push('<li class="empty">No layers yet</li>');
  box.innerHTML = html.join('');
  for (const row of box.querySelectorAll('li[data-i]')) {
    const i = +row.dataset.i;
    row.onclick = (e) => {
      if (e.target.dataset.act) return;
      const layer = S.data.layers[i];
      if (e.shiftKey || e.ctrlKey || e.metaKey) toggleSel(layer);
      else selectOnly(layer);
      S.tool = 'select';
      refreshToolbar(); draw();
    };
    row.oncontextmenu = (e) => {
      e.preventDefault();
      const layer = S.data.layers[i];
      if (!isSel(layer)) selectOnly(layer);
      showCtxAt(e.clientX, e.clientY); refreshToolbar(); draw();
    };
    row.querySelector('[data-act="hide"]').onclick = (e) => { e.stopPropagation(); toggleFlag(S.data.layers[i], 'hidden'); };
    row.querySelector('[data-act="lock"]').onclick = (e) => { e.stopPropagation(); toggleFlag(S.data.layers[i], 'locked'); };
  }
  $('boardMeta').textContent = S.rec ? `${S.rec.obj.title} · Edited ${fmtDate(S.rec.obj.editedAt)} · ${layers.length} layers${app.readOnly ? ' · READ-ONLY' : ''}` : '';
}
function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function toggleFlag(l, flag, all = false) {
  const targets = all ? allSels() : (l ? [l] : []);
  if (!targets.length) return;
  snapshot();
  // If mixed, turn the flag on; if all already on, turn off.
  const allOn = targets.every((x) => !!x[flag]);
  for (const x of targets) x[flag] = !allOn;
  draw();
}

function reorderSel(how) {
  const sel = allSels();
  if (!sel.length) return;
  const arr = S.data.layers;
  const set = new Set(sel);
  if (how === 'front') {
    snapshot();
    S.data.layers = arr.filter((l) => !set.has(l)).concat(sel);
    draw(); return;
  }
  if (how === 'back') {
    snapshot();
    S.data.layers = sel.concat(arr.filter((l) => !set.has(l)));
    draw(); return;
  }
  const next = arr.slice();
  let changed = false;
  if (how === 'forward') {
    for (let i = next.length - 2; i >= 0; i--) {
      if (set.has(next[i]) && !set.has(next[i + 1])) {
        [next[i], next[i + 1]] = [next[i + 1], next[i]];
        changed = true;
      }
    }
  } else if (how === 'backward') {
    for (let i = 1; i < next.length; i++) {
      if (set.has(next[i]) && !set.has(next[i - 1])) {
        [next[i], next[i - 1]] = [next[i - 1], next[i]];
        changed = true;
      }
    }
  }
  if (!changed) return;
  snapshot();
  S.data.layers = next;
  draw();
}
function reorderLayer(l, how) {
  if (!isSel(l) || allSels().length <= 1) {
    selectOnly(l);
    reorderSel(how);
    return;
  }
  reorderSel(how);
}

function hideCtx() { const m = $('boardCtx'); if (m) m.classList.add('hidden'); }
function showCtxAt(x, y) {
  const m = $('boardCtx'); if (!m || !primary()) return;
  const many = allSels().length > 1;
  const l = primary();
  m.innerHTML = '';
  const item = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { hideCtx(); fn(); }; m.appendChild(b); };
  item(many ? 'Bring selection to front' : 'Bring to front', () => reorderSel('front'));
  item(many ? 'Bring selection forward' : 'Bring forward', () => reorderSel('forward'));
  item(many ? 'Send selection backward' : 'Send backward', () => reorderSel('backward'));
  item(many ? 'Send selection to back' : 'Send to back', () => reorderSel('back'));
  item(allSels().every((x) => x.hidden) ? 'Show' : 'Hide', () => toggleFlag(l, 'hidden', true));
  item(allSels().every((x) => x.locked) ? 'Unlock' : 'Lock', () => toggleFlag(l, 'locked', true));
  if (allSels().some((x) => !x.locked)) item(many ? 'Delete selected' : 'Delete', () => deleteSelected());
  m.style.left = `${x}px`; m.style.top = `${y}px`;
  m.classList.remove('hidden');
}
function onCtx(e) {
  e.preventDefault();
  const p = toBoard(e);
  const l = hitLayer(p);
  if (l) { if (!isSel(l)) selectOnly(l); }
  else if (!primary()) { hideCtx(); return; }
  S.tool = 'select'; refreshToolbar(); draw();
  showCtxAt(e.clientX, e.clientY);
}

export function addAssetToBoard(asset) {
  if (!S.data) return;
  const W = S.data.canvas.w, H = S.data.canvas.h;
  let w = W * 0.4, h = (w * asset.height) / asset.width;
  if (h > H * 0.7) { h = H * 0.7; w = (h * asset.width) / asset.height; }
  snapshot();
  const n = S.data.layers.filter((l) => l.type === 'image').length;
  const l = { type: 'image', id: uid('img'), assetId: asset.id, x: r1((W - w) / 2 + n * 30), y: r1((H - h) / 2 + n * 30), w: r1(w), h: r1(h), rotation: 0 };
  S.data.layers.push(l);
  selectOnly(l); S.tool = 'select'; refreshToolbar();
  assetImage(asset.id, () => draw());
  draw();
}

function openAssetPicker() {
  const grid = $('assetGrid'); grid.innerHTML = '';
  for (const a of app.doc.assets) {
    const b = document.createElement('button'); b.title = a.name;
    b.innerHTML = `<img src="${assetDataURL(a)}" alt=""><span class="small">${a.name.slice(0, 14)}</span>`;
    b.onclick = () => { show('assetPicker', false); addAssetToBoard(a); $('boardEditor').focus(); };
    grid.appendChild(b);
  }
  if (!app.doc.assets.length) grid.innerHTML = '<p class="small">No images yet. Import one.</p>';
  $('assetImportNew').onclick = () => { show('assetPicker', false); app.ui.pickImageFile(); };
  show('assetPicker');
}

function approachBoard(rec) {
  if (!rec?.root || !app.camera) return;
  rec.root.updateWorldMatrix(true, false);
  const at = new THREE.Vector3(0, rec.boardCenterY || 1.2, 0.02).applyMatrix4(rec.root.matrixWorld);
  const front = new THREE.Vector3(0, 0, 1).transformDirection(rec.root.matrixWorld).normalize();
  const pos = at.clone().addScaledVector(front, 1.35);
  pos.y = Math.max(pos.y, player.pos.y + (player.eye || 1.6) * 0.7);
  app.camera.position.copy(pos);
  app.camera.lookAt(at);
}

function restoreWalkCam() {
  if (!app.camera) return;
  app.camera.position.set(player.pos.x, player.pos.y + (player.eye || 1.6), player.pos.z);
  app.camera.quaternion.setFromEuler(new THREE.Euler(player.pitch, player.yaw, 0, 'YXZ'));
}

export function openBoard(rec) {
  S.rec = rec; S.data = rec.obj.data; S.undo = []; S.redo = []; selectOnly(null); S.tool = 'pen';
  for (const l of S.data.layers || []) if (l.type === 'text') normalizeTextLayer(l);
  bakeWhenFontsReady(fontsUsedInLayers(S.data.layers), () => draw());
  S.startJSON = JSON.stringify(S.data.layers);
  S.space = false; S.pointers.clear(); S.pinch = null; S.editing = null;
  app.mode = 'board';
  setColorConsumer((hex, opts) => applyColor(hex, { commit: opts?.commit !== false, remember: true }));
  document.exitPointerLock?.();
  approachBoard(rec);
  show('boardEditor');
  $('boardEditor').tabIndex = -1; $('boardEditor').focus();
  $('boardEditor').offsetHeight; // flush layout after leaving display:none
  refreshToolbar();
  layout();
  fitView();
  requestRender();
}

export function closeBoard(save = true) {
  if (!S.rec) return;
  closeColorPicker();
  endTextEdit(true);
  const rec = S.rec;
  const changed = JSON.stringify(S.data.layers) !== S.startJSON;
  if (!save && changed) S.data.layers = JSON.parse(S.startJSON);
  if (save && changed && !app.readOnly) { rec.obj.editedAt = nowISO(); markDirty('board'); toast(`Saved "${rec.obj.title}"`); }
  rec.redraw();
  S.rec = null; S.data = null; selectOnly(null);
  hideCtx();
  show('boardEditor', false); show('assetPicker', false);
  restoreWalkCam();
  app.mode = 'walk'; app._tipFor = null;
  requestRender();
  app.ui.resumeWalk();
}

function onDblClick(e) {
  if (!S.rec) return;
  const p = toBoard(e);
  const l = hitLayer(p);
  if (l?.type === 'text' && !l.locked) {
    if (!isSel(l)) selectOnly(l);
    S.tool = 'select'; refreshToolbar();
    startTextEdit(l);
  }
}

function startTextEdit(l) {
  if (!l || l.type !== 'text' || l.locked || app.readOnly) return;
  S.editing = l;
  const te = $('boardTextEdit');
  te.value = l.text || '';
  te.classList.remove('hidden');
  syncTextEditor();
  te.focus();
  te.select();
}

function syncTextEditor() {
  const te = $('boardTextEdit');
  const l = S.editing;
  if (!te || !l || !S.data) return;
  const a = boardToView(l.x, l.y), b = boardToView(l.x + l.w, l.y + l.h);
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
  const k = viewK();
  te.style.left = `${x}px`; te.style.top = `${y}px`; te.style.width = `${Math.max(40, w)}px`; te.style.height = `${Math.max(24, h)}px`;
  te.style.transform = 'none';
  te.style.fontSize = `${(l.fontSize || 28) * k}px`;
  te.style.padding = `${4 * k}px`;
  te.style.color = l.color || '#111827';
  te.style.fontFamily = fontCss(l.font);
  te.style.lineHeight = '1.25';
}

function endTextEdit(commit) {
  const te = $('boardTextEdit');
  if (S.editing && commit && te) S.editing.text = te.value;
  S.editing = null;
  if (te) { te.classList.add('hidden'); te.value = ''; }
  draw();
}

function addTextAt(x, y, w, h, opts = {}) {
  if (!S.data) return null;
  snapshot();
  const l = { type: 'text', id: uid('txt'), x: r1(x), y: r1(y), w: r1(w), h: r1(h), text: opts.text ?? '', color: opts.color || S.color, fontSize: opts.fontSize ?? S.fontSize, font: opts.font ?? S.fontId };
  if (l.text) l.h = Math.max(l.h, textBoxFitHeight(l));
  S.data.layers.push(l);
  selectOnly(l); S.tool = 'select'; refreshToolbar(); draw();
  return l;
}

function addLineAt(x1, y1, x2, y2, opts = {}) {
  if (!S.data) return null;
  const s = snapEnd(x1, y1, x2, y2, !!opts.shift);
  snapshot();
  const l = { type: 'line', id: uid('lin'), color: opts.color || S.color, width: opts.width ?? S.width, x1: r1(x1), y1: r1(y1), x2: r1(s.x2), y2: r1(s.y2), arrow: !!(opts.arrow ?? S.arrow) };
  S.data.layers.push(l);
  selectOnly(l); S.tool = 'select'; refreshToolbar(); draw();
  return l;
}

export const boardEditorState = () => ({ open: !!S.rec, id: S.rec?.obj.id || null, tool: S.tool, layers: S.data?.layers.length ?? 0, selected: primary()?.id || null, selectedIds: allSels().map((l) => l.id), arrow: S.arrow, zoom: S.viewZoom, view: { zoom: S.viewZoom, x: S.vx, y: S.vy, fit: S.fit }, editing: S.editing?.id || null });
export const boardEditorApi = {
  setTool, undo, redo, fitView,
  zoom: () => S.viewZoom,
  zoomBy, zoomAt,
  setZoom: (z) => { S.viewZoom = clampZoom(z); updateScale(); updateZoomLabel(); draw(); syncTextEditor(); return S.viewZoom; },
  panBy: (dx, dy) => { S.vx += dx; S.vy += dy; draw(); syncTextEditor(); },
  toBoardPoint: (clientX, clientY) => toBoard({ clientX, clientY }),
  clientOf: (x, y) => {
    const r = $('boardCanvas').getBoundingClientRect();
    const v = boardToView(x, y);
    return { x: r.left + v.x, y: r.top + v.y };
  },
  addText: addTextAt,
  startEdit: (id) => { const l = S.data?.layers.find((x) => x.id === id); if (l) startTextEdit(l); return !!S.editing; },
  endEdit: () => endTextEdit(true),
  setFontSize: (n) => { S.fontSize = n; const ts = allSels().filter((l) => l.type === 'text' && !l.locked); if (ts.length) { snapshot(); for (const l of ts) { l.fontSize = n; l.h = Math.max(l.h, textBoxFitHeight(l)); } if (S.editing) syncTextEditor(); draw(); } },
  setFont: (id) => applyFont(id),
  fontId: () => S.fontId,
  setColor: (c) => applyColor(c),
  handleR,
  setWidth: (w) => { S.width = w; },
  setArrow: (v) => { S.arrow = !!v; refreshToolbar(); },
  selected: () => primary(),
  selectedAll: () => allSels(),
  layers: () => S.data?.layers || [],
  deleteSelected,
  reorder: (how) => reorderSel(how),
  toggleHidden: () => toggleFlag(primary(), 'hidden', true),
  toggleLocked: () => toggleFlag(primary(), 'locked', true),
  selectId: (id) => { selectOnly(S.data?.layers.find((l) => l.id === id) || null); refreshToolbar(); draw(); return primary(); },
  selectIds: (ids) => { S.sels = (ids || []).map((id) => S.data?.layers.find((l) => l.id === id)).filter(Boolean); syncSel(); refreshToolbar(); draw(); return allSels(); },
  toggleId: (id) => { const l = S.data?.layers.find((x) => x.id === id); if (l) toggleSel(l); refreshToolbar(); draw(); return allSels(); },
  addLine: addLineAt,
  moveBy: (dx, dy) => {
    const moving = allSels().filter((l) => !l.locked);
    if (!moving.length) return 0;
    snapshot();
    for (const l of moving) applyDelta(l, cloneGeom(l), dx, dy);
    draw();
    return moving.length;
  },
  marqueeSelect: (x, y, w, h) => {
    const box = { x, y, w, h };
    S.sels = (S.data?.layers || []).filter((l) => !l.hidden && boxesOverlap(layerBBox(l), box));
    syncSel(); refreshToolbar(); draw();
    return allSels().map((l) => l.id);
  },
};
void assetById;
