import { app, markDirty, canEdit } from '../state.js';
import { $, show } from './dom.js';
import { assetById, assetDataURL, assetImage } from './assets.js';
import { fmtDate, nowISO, fmtBytes } from '../util.js';
import { createDoodle } from './doodle.js';
import { refreshImage, ensureImageCanvas } from '../world/objects.js';

let cur = null;
let startMeta = '';
let startLayers = '[]';
let doodle = null;

function ensureLayers() {
  if (!cur) return [];
  if (!Array.isArray(cur.obj.data.layers)) cur.obj.data.layers = [];
  return cur.obj.data.layers;
}

function sourceImg() {
  return cur?.srcImg || (cur && assetImage(cur.obj.data.assetId)) || $('viewerImg');
}
function artSize() {
  if (cur?.obj.data.canvas?.w) return cur.obj.data.canvas;
  const img = sourceImg();
  return { w: img?.naturalWidth || img?.width || 800, h: img?.naturalHeight || img?.height || 520 };
}
function persistCanvas() {
  if (cur) ensureImageCanvas(cur.obj, sourceImg());
}

function layoutViewerArt() {
  const img = $('viewerImg'), cv = $('viewerArt'), stage = $('viewerStage');
  if (!img || !cv || !stage) return;
  const ir = img.getBoundingClientRect(), sr = stage.getBoundingClientRect();
  const w = ir.width, h = ir.height;
  cv.style.position = 'absolute';
  cv.style.left = `${ir.left - sr.left}px`;
  cv.style.top = `${ir.top - sr.top}px`;
  cv.style.width = `${w}px`;
  cv.style.height = `${h}px`;
  doodle?.layout();
  doodle?.paint();
}

function bindDoodle() {
  if (doodle) return doodle;
  doodle = createDoodle({
    canvasId: 'viewerArt',
    getSize: () => (cur ? artSize() : { w: 800, h: 520 }),
    getLayers: ensureLayers,
    canEdit: () => !app.readOnly && canEdit(),
    onChange: () => {
      if (!cur || app.readOnly) return;
      persistCanvas();
      markDirty('image-art');
      refreshImage(cur);
    },
    toggleId: 'viewerDraw', toolsId: 'viewerDrawTools', historyId: 'viewerColorHistory',
    widthInput: 'viewerDrawWidth', colorBtn: 'viewerColorBtn', undoId: 'viewerDrawUndo',
  });
  doodle.bind();
  const inner = doodle.setEnabled;
  doodle.setEnabled = (on) => { inner(on); layoutViewerArt(); };
  return doodle;
}

export function initImageViewer() {
  $('viewerDone').onclick = () => closeImage();
  bindDoodle();
  $('imageViewer').addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (doodle?.handleKey(e)) return;
    if (e.key === 'Escape') { e.preventDefault(); closeImage(); }
  });
  $('viewerImg').addEventListener('load', () => layoutViewerArt());
  window.addEventListener('resize', () => { if (cur) layoutViewerArt(); });
}

export function openImage(rec) {
  cur = rec; app.mode = 'image'; document.exitPointerLock?.();
  const a = assetById(rec.obj.data.assetId);
  const img = $('viewerImg');
  img.src = a ? assetDataURL(a) : '';
  $('viewerTitle').value = rec.obj.title; $('viewerCaption').value = rec.obj.data.caption || '';
  $('viewerTitle').readOnly = $('viewerCaption').readOnly = app.readOnly;
  $('viewerMeta').textContent = a ? `${a.width}×${a.height} · ${a.mime} · ${fmtBytes(a.size || 0)} · Edited ${fmtDate(rec.obj.editedAt)}` : 'Missing image asset';
  startMeta = JSON.stringify([rec.obj.title, rec.obj.data.caption || '']);
  startLayers = JSON.stringify(rec.obj.data.layers || []);
  bindDoodle();
  doodle.setEnabled(false);
  show('imageViewer'); $('imageViewer').tabIndex = -1; $('viewerTitle').focus();
  requestAnimationFrame(() => layoutViewerArt());
}

export function closeImage() {
  if (!cur) return;
  const rec = cur;
  doodle?.setEnabled(false);
  doodle?.closePicker();
  cur = null;
  const t = $('viewerTitle').value.trim() || 'Image', c = $('viewerCaption').value;
  const layersChanged = JSON.stringify(rec.obj.data.layers || []) !== startLayers;
  if (!app.readOnly && (t !== rec.obj.title || c !== (rec.obj.data.caption || '') || layersChanged)) {
    rec.obj.title = t; rec.obj.data.caption = c; rec.obj.editedAt = nowISO(); markDirty('image');
    refreshImage(rec);
  }
  show('imageViewer', false); app.mode = 'walk'; app._tipFor = null; app.ui.resumeWalk();
}

export const imageViewerState = () => ({ open: !!cur, id: cur?.obj.id || null, draw: !!doodle?.enabled() });
export const imageDoodleApi = () => doodle;
