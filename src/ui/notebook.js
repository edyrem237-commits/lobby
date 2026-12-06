// Notebook overlay (app 0.8.2): a close-up of two facing pages with page flipping, typed text boxes, and
// pen / line / eraser drawing. A notebook is the object { type:'notebook', title (= cover title),
// data:{ color, ruling, size, pages:[{ id, layers:[stroke|line|text] }] } }.
//
// Reuse: page ink is the same layer objects the whiteboard uses (drawn by world/boardRender.js), pen / line /
// eraser come from ui/doodle.js (one doodle controller per visible page), fonts from ui/fonts.js, colors from
// ui/colorPicker.js. Page content is only ever drawn into this overlay's canvases, so a closed notebook
// costs one 256x358 cover texture and nothing else.
import { app, markDirty, canEdit } from '../state.js';
import { $, show, toast } from './dom.js';
import { fmtDate, nowISO, uid, deepClone } from '../util.js';
import { NOTEBOOK_PAGE as PAGE, NOTEBOOK_COLORS, emptyPage } from '../save/schema.js';
import { refreshNotebookCover } from '../world/objects.js';
import { renderArt, textBoxFitHeight } from '../world/boardRender.js';
import { createDoodle } from './doodle.js';
import { fillFontSelect, pickAndImportFont, fontCss, bakeWhenFontsReady, fontsUsedInLayers } from './fonts.js';
import { openColorPicker, rememberColor, normalizeHex, setColorConsumer, closeColorPicker, isPickerOpen } from './colorPicker.js';

const FLIP_MS = 460;
const r1 = (n) => Math.round(n * 10) / 10;

const S = {
  rec: null,
  spread: 0,          // spread k shows pages[2k-1] (left) and pages[2k] (right); k = 0 has no left page (inside cover)
  focus: 'R',         // which side add / delete / undo act on
  tool: 'text',       // text | pen | line | eraser
  color: '#111827',
  width: 5,
  fontSize: 32,
  fontId: 'system',
  flipping: false,
  editing: null,      // { layer, side, before } while a text box is open in the textarea
  drag: null,         // text tool pointer gesture { mode:'create'|'move', ... }
  doodles: { L: null, R: null },
  corner: null,
};

const pagesOf = () => S.rec?.obj.data.pages || [];
const spreadCount = () => Math.floor(pagesOf().length / 2) + 1;
const idxOf = (side, spread = S.spread) => (side === 'L' ? 2 * spread - 1 : 2 * spread);
const pageAt = (side, spread = S.spread) => pagesOf()[idxOf(side, spread)] || null;
const spreadOfIndex = (i) => (i % 2 === 0 ? i / 2 : (i + 1) / 2);
const artEl = (side) => $(side === 'L' ? 'nbArtL' : 'nbArtR');
const pageEl = (side) => $(side === 'L' ? 'nbPageL' : 'nbPageR');
const ro = () => app.readOnly;

export function notebookState() {
  const r = S.rec;
  const L = pageAt('L'), R = pageAt('R');
  return {
    open: !!r, id: r?.obj.id || null, title: r?.obj.title || '', cover: r?.obj.data.color || null, ruling: r?.obj.data.ruling || null,
    pages: pagesOf().length, spread: S.spread, spreads: r ? spreadCount() : 0,
    leftIndex: L ? idxOf('L') : null, rightIndex: R ? idxOf('R') : null,
    leftId: L?.id || null, rightId: R?.id || null,
    focus: S.focus, tool: S.tool, color: S.color, width: S.width, fontSize: S.fontSize, fontId: S.fontId,
    flipping: S.flipping, editing: !!S.editing, readOnly: app.readOnly,
  };
}

// ---------------------------------------------------------------- change tracking
function touch(reason = 'notebook') {
  if (!S.rec || app.readOnly) return;
  S.rec.obj.editedAt = nowISO();
  markDirty(reason);
  app._tipFor = null;
}

function pageChanged(side) {
  setFocus(side);
  touch('notebook-page');
}

// ---------------------------------------------------------------- painting
function paintCanvas(cv, page) {
  const layers = page?.layers || [];
  const paint = () => renderArt(cv, layers, PAGE, () => paint());
  bakeWhenFontsReady(fontsUsedInLayers(layers), paint);
}
function sizeCanvas(cv) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.max(2, Math.round(cv.clientWidth * dpr)), h = Math.max(2, Math.round(cv.clientHeight * dpr));
  if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
}
function paintSide(side, spread = S.spread) {
  const cv = artEl(side);
  sizeCanvas(cv);
  paintCanvas(cv, pageAt(side, spread));
}
function setSide(side, spread = S.spread) {
  const page = pageAt(side, spread);
  const el = pageEl(side);
  el.classList.toggle('blank', !page);
  $(side === 'L' ? 'nbNumL' : 'nbNumR').textContent = page ? String(idxOf(side, spread) + 1) : '';
  paintSide(side, spread);
}
function layoutAll() { for (const s of ['L', 'R']) { sizeCanvas(artEl(s)); S.doodles[s]?.layout(); } for (const s of ['L', 'R']) paintSide(s); syncTextEditor(); }

function renderSpread() {
  if (!S.rec) return;
  setSide('L'); setSide('R');
  const n = pagesOf().length, L = pageAt('L'), R = pageAt('R');
  const nums = [L ? idxOf('L') + 1 : null, R ? idxOf('R') + 1 : null].filter((x) => x);
  $('nbCounter').textContent = nums.length === 2 ? `Pages ${nums[0]}–${nums[1]} of ${n}` : `Page ${nums[0]} of ${n}`;
  $('nbPrev').disabled = S.spread <= 0 || S.flipping;
  $('nbNext').disabled = S.spread >= spreadCount() - 1 || S.flipping;
  if (!pageAt(S.focus)) S.focus = R ? 'R' : 'L';
  for (const s of ['L', 'R']) pageEl(s).classList.toggle('focus', s === S.focus && !!pageAt(s));
  $('nbAdd').disabled = ro();
  $('nbDelete').disabled = ro() || !pageAt(S.focus);
  const fi = idxOf(S.focus) + 1;
  $('nbDelete').textContent = n > 1 ? `Delete page ${fi}` : 'Clear page';
  $('nbMeta').textContent = `Edited ${fmtDate(S.rec.obj.editedAt)}${ro() ? ' · READ-ONLY' : ''}`;
  S.rec.nbSpread = S.spread;
  syncCanvases();
  // a button that just became disabled drops focus to <body>; take it back so the keys keep working
  if (!$('notebook').contains(document.activeElement) && (!document.activeElement || document.activeElement === document.body)) $('notebook').focus({ preventScroll: true });
}

function syncCanvases() {
  for (const s of ['L', 'R']) {
    const cv = artEl(s);
    const has = !!pageAt(s);
    if (!has || ro() || S.flipping) cv.style.pointerEvents = 'none';
    else if (S.tool === 'text') { cv.style.pointerEvents = 'auto'; cv.style.cursor = 'text'; }
    else { S.doodles[s]?.setEnabled(true); cv.style.pointerEvents = 'auto'; }
  }
}

// ---------------------------------------------------------------- focus / tools
function setFocus(side) {
  if (!pageAt(side)) return;
  S.focus = side;
  for (const s of ['L', 'R']) pageEl(s).classList.toggle('focus', s === side && !!pageAt(s));
  $('nbDelete').textContent = pagesOf().length > 1 ? `Delete page ${idxOf(side) + 1}` : 'Clear page';
  $('nbDelete').disabled = ro();
}

export function setNotebookTool(t) {
  if (!['text', 'pen', 'line', 'eraser'].includes(t)) return S.tool;
  endTextEdit(true);
  S.tool = t;
  for (const b of $('nbTools').querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === t);
  const drawing = t !== 'text';
  for (const s of ['L', 'R']) {
    const d = S.doodles[s];
    d.setEnabled(drawing && !ro());
    if (drawing) d.setTool(t === 'pen' ? 'pen' : t);
    if (!drawing) artEl(s).style.cursor = 'text';
  }
  syncCanvases();
  return S.tool;
}

function applyColor(c, { remember = true } = {}) {
  const n = normalizeHex(c); if (!n) return S.color;
  S.color = n;
  $('nbColor').value = n;
  $('nbColorBtn').style.background = n;
  for (const s of ['L', 'R']) S.doodles[s]?.setColor(n, { remember: false });
  if (remember) rememberColor(n);
  const ae = document.activeElement;
  if (S.rec && (!ae || ae === document.body || ae.tagName === 'BUTTON') && !$('notebook').contains(ae)) $('notebook').focus({ preventScroll: true });
  if (S.editing && !ro()) { S.editing.layer.color = n; syncTextEditor(); repaintEditing(); touch(); }
  return n;
}
function applyFontSize(n) {
  S.fontSize = n; $('nbFontVal').textContent = n; $('nbFontSize').value = n;
  if (S.editing && !ro()) {
    const l = S.editing.layer; l.fontSize = n; l.h = r1(Math.max(l.h, textBoxFitHeight(l)));
    syncTextEditor(); repaintEditing(); touch();
  }
}
function applyFont(id) {
  S.fontId = id || 'system';
  fillFontSelect($('nbFont'), S.fontId);
  if (S.editing && !ro()) {
    const l = S.editing.layer; l.font = S.fontId; l.h = r1(Math.max(l.h, textBoxFitHeight(l)));
    syncTextEditor(); repaintEditing(); touch();
  }
}
function applyWidth(n) { S.width = n; for (const s of ['L', 'R']) S.doodles[s]?.setWidth(n); }

// ---------------------------------------------------------------- text boxes (whiteboard 'text' layer objects)
const pos = (e, side) => {
  const r = artEl(side).getBoundingClientRect();
  return { x: ((e.clientX - r.left) / (r.width || 1)) * PAGE.w, y: ((e.clientY - r.top) / (r.height || 1)) * PAGE.h };
};
function textHit(layers, p) {
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    if (l.type === 'text' && p.x >= l.x && p.x <= l.x + l.w && p.y >= l.y && p.y <= l.y + l.h) return l;
  }
  return null;
}
/** On ruled paper a text box's first baseline snaps onto the nearest rule (rules every 40 units, first at ~42). */
function snapToRule(y, fontSize) {
  if (S.rec?.obj.data.ruling !== 'ruled') return y;
  const off = 4 + 0.85 * (fontSize || 32);
  const k = Math.max(0, Math.round((y + off - 42.2) / 40));
  return Math.max(0, k * 40 + 42.2 - off);
}
function repaintEditing() { if (S.editing) paintSide(S.editing.side); }

function startTextEdit(side, layer, before) {
  if (ro() || !layer) return;
  if (S.editing && S.editing.layer !== layer) endTextEdit(true);
  const layers = pageAt(side).layers;
  S.editing = { layer, side, before: before ?? JSON.stringify(layers) };
  const te = $('nbTextEdit');
  pageEl(side).appendChild(te);
  te.value = layer.text || '';
  te.classList.remove('hidden');
  te.style.pointerEvents = '';
  syncTextEditor();
  te.focus();
  te.setSelectionRange(te.value.length, te.value.length);
  // the toolbar now shows (and edits) this box's style
  S.color = normalizeHex(layer.color) || S.color; applyColorUi();
  S.fontSize = layer.fontSize || S.fontSize; $('nbFontSize').value = S.fontSize; $('nbFontVal').textContent = S.fontSize;
  S.fontId = layer.font || S.fontId; fillFontSelect($('nbFont'), S.fontId);
  setFocus(side);
}
function applyColorUi() { $('nbColor').value = S.color; $('nbColorBtn').style.background = S.color; for (const s of ['L', 'R']) S.doodles[s]?.setColor(S.color, { remember: false }); }

function syncTextEditor() {
  const ed = S.editing; if (!ed) return;
  const te = $('nbTextEdit'), l = ed.layer, el = pageEl(ed.side);
  const k = (el.clientWidth || 1) / PAGE.w;
  te.style.left = `${l.x * k}px`; te.style.top = `${l.y * k}px`;
  te.style.width = `${Math.max(40, l.w * k)}px`; te.style.height = `${Math.max(24, l.h * k)}px`;
  te.style.fontSize = `${(l.fontSize || 28) * k}px`;
  te.style.padding = `${4 * k}px`;
  te.style.color = l.color || '#111827';
  te.style.fontFamily = fontCss(l.font);
}

export function endTextEdit(commit = true) {
  const ed = S.editing; if (!ed) return;
  const te = $('nbTextEdit');
  if (commit && !ro()) ed.layer.text = te.value;
  S.editing = null;
  const layers = pageAt(ed.side)?.layers;
  let changed = false;
  if (layers) {
    if (!String(ed.layer.text || '').trim()) {
      const i = layers.indexOf(ed.layer);
      if (i >= 0) layers.splice(i, 1);          // an empty text box is not kept
    }
    changed = JSON.stringify(layers) !== ed.before;
    if (changed && !ro()) { S.doodles[ed.side].recordUndo(ed.before); touch(); }
  }
  te.classList.add('hidden'); te.value = '';
  $('nbBook').appendChild(te);
  if (S.rec && !$('notebook').contains(document.activeElement)) $('notebook').focus({ preventScroll: true }); // keep the shortcut keys alive
  paintSide(ed.side);
  return changed;
}

function bindTextTool(side) {
  const cv = artEl(side);
  cv.addEventListener('pointerdown', (e) => {
    if (S.tool !== 'text' || ro() || S.flipping || (e.button != null && e.button !== 0)) return;
    const page = pageAt(side); if (!page) return;
    e.preventDefault(); e.stopPropagation();
    if (S.editing) endTextEdit(true);
    setFocus(side);
    cv.setPointerCapture?.(e.pointerId);
    const p = pos(e, side);
    const before = JSON.stringify(page.layers);
    const hit = textHit(page.layers, p);
    if (hit) S.drag = { mode: 'move', side, layer: hit, start: p, orig: { x: hit.x, y: hit.y }, moved: false, before };
    else S.drag = { mode: 'create', side, start: p, end: p, before };
  });
  cv.addEventListener('pointermove', (e) => {
    const d = S.drag; if (!d || d.side !== side) return;
    const p = pos(e, side);
    if (d.mode === 'move') {
      const dx = p.x - d.start.x, dy = p.y - d.start.y;
      if (!d.moved && Math.hypot(dx, dy) < 4) return;
      d.moved = true;
      d.layer.x = r1(Math.max(0, Math.min(PAGE.w - d.layer.w, d.orig.x + dx)));
      d.layer.y = r1(Math.max(0, Math.min(PAGE.h - d.layer.h, snapToRule(d.orig.y + dy, d.layer.fontSize))));
      paintSide(side);
      return;
    }
    // create: live rubber band shown as the (still empty) textarea outline
    d.end = p;
    const te = $('nbTextEdit'), k = pageEl(side).clientWidth / PAGE.w;
    pageEl(side).appendChild(te); te.classList.remove('hidden'); te.style.pointerEvents = 'none'; te.value = '';
    te.style.left = `${Math.min(d.start.x, p.x) * k}px`; te.style.top = `${Math.min(d.start.y, p.y) * k}px`;
    te.style.width = `${Math.abs(p.x - d.start.x) * k}px`; te.style.height = `${Math.abs(p.y - d.start.y) * k}px`;
  });
  cv.addEventListener('pointerup', () => {
    const d = S.drag; if (!d || d.side !== side) return;
    S.drag = null;
    const page = pageAt(side); if (!page) return;
    if (d.mode === 'move') {
      if (d.moved) { S.doodles[side].recordUndo(d.before); touch(); paintSide(side); }
      else startTextEdit(side, d.layer);
      return;
    }
    // a click makes a default-size box, a drag makes the box you dragged
    const a = d.start, b = d.end;
    let x = Math.min(a.x, b.x), y = Math.min(a.y, b.y), w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
    if (w < 24 || h < 18) { x = a.x; y = a.y; w = 420; h = 64; }
    y = snapToRule(y, S.fontSize);
    x = Math.max(0, Math.min(PAGE.w - 40, x)); y = Math.max(0, Math.min(PAGE.h - 24, y));
    const l = { type: 'text', id: uid('txt'), x: r1(x), y: r1(y), w: r1(Math.max(40, Math.min(w, PAGE.w - x))), h: r1(h), text: '', color: S.color, fontSize: S.fontSize, font: S.fontId };
    l.h = r1(Math.max(h, textBoxFitHeight(l)));
    page.layers.push(l);
    startTextEdit(side, l, d.before);
    paintSide(side);
  });
  cv.addEventListener('pointercancel', () => {
    if (S.drag?.mode === 'create') { $('nbTextEdit').classList.add('hidden'); $('nbBook').appendChild($('nbTextEdit')); }
    S.drag = null;
  });
}

// ---------------------------------------------------------------- page flipping
function nextSpread() { return flipTo(S.spread + 1); }
function prevSpread() { return flipTo(S.spread - 1); }

/** Turn to spread k (clamped). One page-turn animation; `animate:false` jumps. Returns true if it moved. */
export function flipTo(k, { animate = true, focus = null } = {}) {
  if (!S.rec || S.flipping) return false;
  k = Math.max(0, Math.min(spreadCount() - 1, k));
  if (k === S.spread) return false;
  endTextEdit(true);
  for (const s of ['L', 'R']) S.doodles[s].resetHistory();
  closeColorPicker();
  const forward = k > S.spread;
  const settle = () => { S.focus = focus && pageAt(focus) ? focus : (pageAt('R') ? 'R' : 'L'); };
  if (!animate) { S.spread = k; settle(); renderSpread(); return true; }
  const old = S.spread;
  S.flipping = true;
  const leaf = $('nbLeaf'), front = $('nbLeafFront'), back = $('nbLeafBack');
  const live = artEl(forward ? 'R' : 'L');
  // faces: front = the page being turned (copy of what is on screen), back = the page it lands on
  front.width = live.width; front.height = live.height;
  front.getContext('2d').drawImage(live, 0, 0);
  back.width = live.width; back.height = live.height;
  paintCanvas(back, pageAt(forward ? 'L' : 'R', k));
  leaf.className = 'nbLeaf ' + (forward ? 'fwd' : 'bwd');
  S.doodles.L.setEnabled(false); S.doodles.R.setEnabled(false);
  // show the page that is being uncovered right away, turn the leaf over it, then settle the far side
  S.spread = k;
  setSide(forward ? 'R' : 'L', k);
  syncCanvases();
  $('nbPrev').disabled = true; $('nbNext').disabled = true;
  void leaf.offsetWidth; // commit the starting pose
  requestAnimationFrame(() => leaf.classList.add('go'));
  let done = false;
  const finish = () => {
    if (done) return; done = true;
    leaf.removeEventListener('transitionend', onEnd);
    leaf.className = 'nbLeaf hidden';
    S.flipping = false;
    settle();
    renderSpread();
    setNotebookTool(S.tool);
  };
  const onEnd = (e) => { if (e.target === leaf) finish(); };
  leaf.addEventListener('transitionend', onEnd);
  setTimeout(finish, FLIP_MS + 120);
  S.lastFlip = { from: old, to: k, forward };
  return true;
}

function bindCorner(id, dir) {
  const el = $(id);
  el.addEventListener('pointerdown', (e) => {
    if (S.flipping) return;
    e.preventDefault(); e.stopPropagation();
    el.setPointerCapture?.(e.pointerId);
    S.corner = { id: e.pointerId, x: e.clientX, done: false };
  });
  el.addEventListener('pointermove', (e) => {
    const c = S.corner; if (!c || c.done) return;
    const dx = e.clientX - c.x;
    if ((dir > 0 && dx < -36) || (dir < 0 && dx > 36)) { c.done = true; flipTo(S.spread + dir); }
  });
  const end = (e) => {
    const c = S.corner; S.corner = null;
    if (!c || c.done || e.type === 'pointercancel') return;
    if (Math.abs(e.clientX - c.x) < 8) flipTo(S.spread + dir);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

// ---------------------------------------------------------------- add / delete page, cover
export function addPage() {
  if (!S.rec || !canEdit(toast)) return null;
  endTextEdit(true);
  const pages = pagesOf();
  const at = Math.min(pages.length, (pageAt(S.focus) ? idxOf(S.focus) : pages.length - 1) + 1);
  const page = emptyPage();
  pages.splice(at, 0, page);
  touch();
  for (const s of ['L', 'R']) S.doodles[s].resetHistory();
  const target = spreadOfIndex(at);
  const side = at % 2 === 0 ? 'R' : 'L';
  if (target === S.spread) { S.focus = side; renderSpread(); }
  else flipTo(target, { animate: Math.abs(target - S.spread) === 1, focus: side });
  refreshNotebookCover(S.rec);
  return page;
}

export function deletePage() {
  if (!S.rec || !canEdit(toast)) return null;
  endTextEdit(true);
  const pages = pagesOf();
  const page = pageAt(S.focus); if (!page) return null;
  const at = pages.indexOf(page);
  const snap = { at, page: deepClone(page), only: pages.length === 1 };
  if (pages.length === 1) page.layers.length = 0;       // the last page is cleared, never removed
  else pages.splice(at, 1);
  touch();
  for (const s of ['L', 'R']) S.doodles[s].resetHistory();
  S.spread = Math.min(S.spread, spreadCount() - 1);
  S.focus = pageAt('R') ? 'R' : 'L';
  renderSpread();
  refreshNotebookCover(S.rec);
  toast(snap.only ? 'Cleared the page' : `Deleted page ${at + 1}`, {
    action: 'Undo',
    onAction: () => {
      if (!S.rec) return;
      const list = pagesOf();
      if (snap.only) { list[0].layers.splice(0, list[0].layers.length, ...snap.page.layers); }
      else list.splice(Math.min(snap.at, list.length), 0, snap.page);
      touch();
      S.spread = Math.min(spreadOfIndex(Math.min(snap.at, list.length - 1)), spreadCount() - 1);
      renderSpread(); refreshNotebookCover(S.rec);
      toast('Page restored');
    },
  });
  return snap;
}

function setCover(color) {
  if (!S.rec || ro()) return;
  const n = normalizeHex(color); if (!n) return;
  S.rec.obj.data.color = n;
  touch();
  refreshNotebookCover(S.rec);
  rebuildSwatches();
}
function rebuildSwatches() {
  const box = $('nbCovers'); box.innerHTML = '';
  const cur = S.rec?.obj.data.color;
  for (const c of NOTEBOOK_COLORS) {
    const b = document.createElement('button'); b.type = 'button'; b.dataset.color = c; b.title = c; b.style.background = c;
    b.className = c === cur ? 'on' : ''; b.disabled = ro();
    b.onclick = () => setCover(c);
    box.appendChild(b);
  }
  const inp = document.createElement('input'); inp.type = 'color'; inp.value = cur || NOTEBOOK_COLORS[0]; inp.title = 'Custom cover color'; inp.disabled = ro();
  inp.onchange = () => setCover(inp.value);
  box.appendChild(inp);
}

// ---------------------------------------------------------------- open / close / init
// Elements that own the keyboard. Text-like ones keep their own Ctrl+Z; any form control keeps the arrow keys.
function textLike(e) {
  const t = e.target;
  return t?.tagName === 'TEXTAREA' || t?.tagName === 'SELECT' || (t?.tagName === 'INPUT' && !['range', 'color', 'checkbox', 'button'].includes(t.type));
}
function anyControl(e) { return ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName) || e.target?.isContentEditable; }
function pageUndo(redo) {
  endTextEdit(true);
  const d = S.doodles[S.focus];
  return redo ? d.redo() : d.undo();
}

function onKey(e) {
  if (!S.rec) return;
  e.stopPropagation(); // keys never reach the walk handlers while the notebook is open
  if (e.key === 'Escape') {
    e.preventDefault();
    if (isPickerOpen()) closeColorPicker();
    else if (S.editing) endTextEdit(true);
    else closeNotebook();
    return;
  }
  if (e.key === 'Enter' && e.target?.id === 'nbTitle') { e.preventDefault(); e.target.blur(); $('notebook').focus({ preventScroll: true }); return; }
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !textLike(e)) {
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); pageUndo(false); return; }
    if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); pageUndo(true); return; }
  }
  if (anyControl(e) || mod || e.altKey) return;
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); prevSpread(); }
  else if (e.key === 'ArrowRight' || e.key === 'PageDown') { e.preventDefault(); nextSpread(); }
  else if (e.key === 't' || e.key === 'T') { e.preventDefault(); setNotebookTool('text'); }
  else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); setNotebookTool('pen'); }
  else if (e.key === 'l' || e.key === 'L') { e.preventDefault(); setNotebookTool('line'); }
  else if (e.key === 'e' || e.key === 'E') { e.preventDefault(); setNotebookTool('eraser'); }
}

export function initNotebook() {
  for (const side of ['L', 'R']) {
    const d = createDoodle({
      canvasId: side === 'L' ? 'nbArtL' : 'nbArtR',
      getSize: () => PAGE,
      getLayers: () => pageAt(side)?.layers || [],
      canEdit: () => !app.readOnly && canEdit(),
      eraseText: true,
      onChange: () => pageChanged(side),
    });
    d.bind();
    S.doodles[side] = d;
    bindTextTool(side);
    pageEl(side).addEventListener('pointerdown', () => setFocus(side), true);
  }
  bindCorner('nbCornerR', +1);
  bindCorner('nbCornerL', -1);
  $('nbDone').onclick = () => closeNotebook();
  $('nbPrev').onclick = () => prevSpread();
  $('nbNext').onclick = () => nextSpread();
  $('nbAdd').onclick = () => addPage();
  $('nbDelete').onclick = () => deletePage();
  $('nbUndo').onclick = () => pageUndo(false);
  $('nbRedo').onclick = () => pageUndo(true);
  for (const b of $('nbTools').querySelectorAll('[data-tool]')) b.onclick = () => setNotebookTool(b.dataset.tool);
  $('nbTitle').addEventListener('input', () => {
    if (!S.rec || ro()) return;
    S.rec.obj.title = $('nbTitle').value;
    touch('notebook-title');
    refreshNotebookCover(S.rec);
  });
  $('nbRuling').onchange = () => {
    if (!S.rec || ro()) { if (S.rec) $('nbRuling').value = S.rec.obj.data.ruling; return; }
    S.rec.obj.data.ruling = $('nbRuling').value;
    $('nbBook').dataset.ruling = S.rec.obj.data.ruling;
    touch();
  };
  $('nbWidth').oninput = () => applyWidth(+$('nbWidth').value);
  $('nbFontSize').oninput = () => applyFontSize(+$('nbFontSize').value);
  $('nbColor').oninput = () => applyColor($('nbColor').value, { remember: false });
  $('nbColor').onchange = () => applyColor($('nbColor').value);
  $('nbColorBtn').onclick = () => {
    setColorConsumer((hex, o) => applyColor(hex, { remember: o?.commit !== false }));
    openColorPicker($('nbColorBtn'), { color: S.color, onChange: (hex, { commit }) => applyColor(hex, { remember: commit }) });
  };
  fillFontSelect($('nbFont'), S.fontId);
  $('nbFont').onchange = async () => {
    const sel = $('nbFont');
    if (sel.value === '__import__') {
      const f = await pickAndImportFont();
      fillFontSelect(sel, f?.id || S.fontId);
      if (f) applyFont(f.id);
      return;
    }
    applyFont(sel.value);
  };
  const te = $('nbTextEdit');
  te.addEventListener('input', () => {
    const ed = S.editing; if (!ed) return;
    ed.layer.text = te.value;
    ed.layer.h = r1(Math.max(ed.layer.h, textBoxFitHeight(ed.layer)));
    syncTextEditor(); paintSide(ed.side); touch();
  });
  $('notebook').addEventListener('keydown', onKey, true);
  document.addEventListener('keydown', (e) => { if (S.rec && (e.target === document.body || e.target === document.documentElement)) onKey(e); }, true);
  window.addEventListener('resize', () => { if (S.rec) layoutAll(); });
  $('notebook').addEventListener('animationend', () => { if (S.rec) layoutAll(); });
}

export function openNotebook(r) {
  if (!r || r.obj.type !== 'notebook') return;
  if (S.rec) closeNotebook(true);
  S.rec = r; S.flipping = false; S.editing = null; S.drag = null;
  S.spread = Math.min(r.nbSpread || 0, spreadCount() - 1);
  S.focus = 'R';
  app.mode = 'notebook';
  document.exitPointerLock?.();
  show('notebook');
  const o = r.obj;
  $('nbTitle').value = o.title; $('nbTitle').readOnly = ro();
  $('nbRuling').value = o.data.ruling; $('nbRuling').disabled = ro();
  $('nbBook').dataset.ruling = o.data.ruling;
  $('nbLeaf').className = 'nbLeaf hidden';
  $('nbTextEdit').classList.add('hidden');
  for (const id of ['nbAdd', 'nbUndo', 'nbRedo']) $(id).disabled = ro();
  rebuildSwatches();
  fillFontSelect($('nbFont'), S.fontId);
  applyColorUi(); $('nbWidth').value = S.width; $('nbFontSize').value = S.fontSize; $('nbFontVal').textContent = S.fontSize;
  for (const s of ['L', 'R']) S.doodles[s].resetHistory();
  setColorConsumer((hex, opts) => applyColor(hex, { remember: opts?.commit !== false }));
  if (!pageAt('R') && !pageAt('L')) S.spread = 0;
  setNotebookTool(S.tool);
  renderSpread();
  requestAnimationFrame(() => { layoutAll(); renderSpread(); });
  $('notebook').tabIndex = -1;
  $('notebook').focus({ preventScroll: true });
  return r;
}

export function closeNotebook(silent = false) {
  if (!S.rec) return;
  endTextEdit(true);
  const r = S.rec;
  for (const s of ['L', 'R']) { S.doodles[s]?.setEnabled(false); S.doodles[s]?.closePicker(); }
  closeColorPicker();
  S.rec = null; S.flipping = false; S.drag = null; S.corner = null;
  $('nbLeaf').className = 'nbLeaf hidden';
  show('notebook', false);
  refreshNotebookCover(r);
  if (silent) return;
  app.mode = 'walk';
  app._tipFor = null;
  app.ui.resumeWalk();
}

/** Test / API hooks (no pointer needed). */
export const notebookApi = {
  flipTo, next: nextSpread, prev: prevSpread, addPage, deletePage, setTool: setNotebookTool, endEdit: () => endTextEdit(true),
  setColor: (c) => applyColor(c), setCover, setFontSize: applyFontSize, setFont: applyFont, setWidth: applyWidth,
  addText(side, x, y, w, h, text, opts = {}) {
    const page = pageAt(side); if (!page || !canEdit(toast)) return null;
    endTextEdit(true);
    const l = { type: 'text', id: uid('txt'), x: r1(x), y: r1(y), w: r1(w), h: r1(h), text, color: opts.color || S.color, fontSize: opts.fontSize ?? S.fontSize, font: opts.font ?? S.fontId };
    l.h = r1(Math.max(l.h, textBoxFitHeight(l)));
    const before = JSON.stringify(page.layers);
    page.layers.push(l);
    S.doodles[side].recordUndo(before);
    pageChanged(side); paintSide(side);
    return l;
  },
  addStroke: (side, points, o) => S.doodles[side]?.addStroke(points, o),
  addLine: (side, x1, y1, x2, y2, o) => S.doodles[side]?.addLine(x1, y1, x2, y2, o),
  undo: () => pageUndo(false),
  redo: () => pageUndo(true),
  focus: setFocus,
  layers: (side) => deepClone(pageAt(side)?.layers || []),
  doodle: (side) => S.doodles[side],
};
