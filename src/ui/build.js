// Build mode (B): orbit/top-down camera, catalog, select (Shift multi), drag move, rotate, duplicate, delete,
// side panel with math inputs ("1.22m / 2"), color, parts, room, and lamp light settings.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { app, markDirty, canEdit, requestRender } from '../state.js';
import { $, show, toast } from './dom.js';
import { player, syncCamera } from '../player.js';
import { storeTransform, rebuildRecord, refreshLamp, refreshPaper, refreshDeckTitle, setModelLocked, syncLockVisual } from '../world/objects.js';
import { addObject, removeObject, rebuildColliders, rebuildLinks, updateRoomId, makeOutline, removeOutline, setCeilingsVisible, worldCenter } from '../world/world.js';
import { snapshotRecords, pushDelete, worldUndo, worldRedo } from './worldHistory.js';
import { buildRoom, roomAt } from '../world/rooms.js';
import { FURNITURE_DEFAULTS, FURNITURE_KINDS, LAMP_KINDS, BULB_PRESETS, isLampKind, defaultFlashcardsData } from '../save/schema.js';
import { parseLength, uid, nowISO, deepClone, escapeHTML } from '../util.js';
import { clampScaleMul, modelScaleMul, modelSizeReadout, applyModelScale } from './models.js';
import { setModelPhysics, isModelLocked } from '../world/modelPhysics.js';

import { typeLabel, duplicate, toggleModelLock } from '../interact.js';
import { updateRoom } from '../player.js';
import { pressActions } from '../input/input.js';
import { snapPosition, snapYaw, buildSettings, setBuildSnap, toggleGridSnap, toggleSurfaceSnap, syncGridVisual, showSnapHint, clearSnapHint, disposeSnapVisuals, worldAABB } from './snap.js';

const B = { controls: null, sel: [], outlines: new Map(), drag: null, down: null };
const ray = new THREE.Raycaster();
const KIND_LABEL = { desk: 'Desk', table: 'Table', chair: 'Chair', shelf: 'Shelf', bed: 'Bed', cabinet: 'Cabinet', floorLamp: 'Floor lamp', deskLamp: 'Desk lamp', ceilingLight: 'Ceiling light', wallSconce: 'Wall sconce', stringLights: 'String lights', lantern: 'Lantern', block: 'Block', jumpPad: 'Jump pad', typewriter: 'Typewriter' };

export function initBuild() {
  const cv = app.renderer.domElement;
  cv.addEventListener('pointerdown', onDown); // registered before OrbitControls so we can veto orbiting
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  cv.addEventListener('wheel', onBuildWheel, { capture: true, passive: false });
  // catalog
  const box = $('catalogItems'); box.innerHTML = '';
  const snapBox = document.createElement('div'); snapBox.id = 'catalogSnap'; box.appendChild(snapBox);
  const group = (title, kinds) => {
    const h = document.createElement('h4'); h.textContent = title; box.appendChild(h);
    for (const k of kinds) { const b = document.createElement('button'); b.textContent = '＋ ' + KIND_LABEL[k]; b.dataset.kind = k; b.onclick = () => placeFromCatalog(k); box.appendChild(b); }
  };
  group('Furniture', FURNITURE_KINDS);
  group('Lights', LAMP_KINDS);
  const h = document.createElement('h4'); h.textContent = 'Boards & papers'; box.appendChild(h);
  for (const [label, fn] of [['＋ Whiteboard (stand)', () => placeSpecial('stand')], ['＋ Pinboard', () => placeSpecial('pinboard')], ['＋ Paper', () => placeSpecial('paper')], ['＋ Flashcards', () => placeSpecial('flashcards')]]) { const b = document.createElement('button'); b.textContent = label; b.onclick = fn; box.appendChild(b); }
  const h2 = document.createElement('h4'); h2.textContent = '3D models'; box.appendChild(h2);
  const importBtn = document.createElement('button');
  importBtn.id = 'btnImportModel';
  importBtn.textContent = '＋ Import .stl / .3mf';
  importBtn.onclick = () => pickAndPlaceModel();
  box.appendChild(importBtn);
  if (app.ui) app.ui.syncSnapUi = syncSnapUi;
  syncSnapUi();
}

async function pickAndPlaceModel() {
  const inp = document.getElementById('fileModel') || (() => {
    const i = document.createElement('input'); i.type = 'file'; i.id = 'fileModel';
    i.accept = '.stl,.3mf,model/stl,model/3mf'; i.multiple = true; i.hidden = true;
    document.body.appendChild(i); return i;
  })();
  inp.value = '';
  inp.onchange = async () => {
    const files = [...(inp.files || [])];
    if (!files.length) return;
    const { placeModelFiles } = await import('./imageDrop.js');
    const { landingFromCrosshair } = await import('../interact.js');
    await placeModelFiles(files, landingFromCrosshair());
  };
  inp.click();
}


function snapToggle(id, label, checked, onChange) {
  const lab = document.createElement('label'); lab.className = 'snapToggle';
  const inp = document.createElement('input'); inp.type = 'checkbox'; inp.id = id; inp.checked = checked; inp.onchange = onChange;
  lab.append(inp, document.createTextNode(' ' + label));
  return lab;
}

export function syncSnapUi() {
  const b = buildSettings();
  const box = $('catalogSnap');
  if (box && !box.dataset.ready) {
    box.dataset.ready = '1';
    box.append(
      document.createElement('h4'),
    );
    box.querySelector('h4').textContent = 'Snapping';
    box.appendChild(snapToggle('buildSnapGrid', 'Grid (G)', b.grid, () => { toggleGridSnap(); syncSnapUi(); }));
    box.appendChild(snapToggle('buildSnapSurface', 'Surfaces (U)', b.surface, () => { toggleSurfaceSnap(); syncSnapUi(); }));
  }
  const g = $('buildSnapGrid'), s = $('buildSnapSurface');
  if (g) g.checked = !!b.grid;
  if (s) s.checked = !!b.surface;
  const setG = $('setSnap'), setS = $('setSurfaceSnap');
  if (setG) setG.checked = !!b.grid;
  if (setS) setS.checked = !!b.surface;
  const hint = $('buildHint');
  if (hint) hint.textContent = `Build mode · drag move · R rotate · G grid snap${b.grid ? ' on' : ''} · U surface snap${b.surface ? ' on' : ''} · Alt bypass · B to walk`;
  syncGridVisual();
  requestRender();
}


export const inBuild = () => app.mode === 'build';

export function enterBuild() {
  if (app.mode === 'build') return;
  app.carrying = null;
  app.mode = 'build';
  document.exitPointerLock?.();
  ['crosshair', 'tooltip', 'startOverlay', 'carryHint'].forEach((id) => show(id, false));
  ['catalog', 'buildPanel', 'buildHint'].forEach((id) => show(id, true));
  setCeilingsVisible(false);
  const cam = app.camera;
  const target = new THREE.Vector3(player.pos.x, 0, player.pos.z);
  cam.position.set(target.x + 0.01, 11, target.z + 7.5);
  B.controls = new OrbitControls(cam, app.renderer.domElement);
  B.controls.target.copy(target);
  B.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  B.controls.enableDamping = true; B.controls.dampingFactor = 0.15;
  B.controls.maxPolarAngle = Math.PI * 0.47; B.controls.minDistance = 2; B.controls.maxDistance = 45;
  B.controls.addEventListener('change', () => requestRender());
  B.controls.update();
  renderPanel();
  $('btnBuild').classList.add('on');
  syncSnapUi();
}

export function exitBuild() {
  if (app.mode !== 'build') return;
  selectIds([]);
  B.controls?.dispose(); B.controls = null;
  setCeilingsVisible(true);
  ['catalog', 'buildPanel', 'buildHint'].forEach((id) => show(id, false));
  app.mode = 'walk';
  syncCamera();
  $('btnBuild').classList.remove('on');
  disposeSnapVisuals();
  clearSnapHint();
  app.ui.resumeWalk();
}

export function updateBuild() { B.controls?.update(); }

// ---------- selection ----------
export function selectIds(ids, additive = false) {
  let next = additive ? [...new Set([...B.sel, ...ids])] : [...ids];
  if (additive && ids.length === 1 && B.sel.includes(ids[0])) next = B.sel.filter((x) => x !== ids[0]);
  for (const [id, o] of B.outlines) if (!next.includes(id) || app.objects.get(id)?.root !== o.parent) { removeOutline(o); B.outlines.delete(id); }
  B.sel = next.filter((id) => app.objects.has(id));
  for (const id of B.sel) if (!B.outlines.has(id)) B.outlines.set(id, makeOutline(app.objects.get(id), '#ffd84d'));
  renderPanel();
}
export const buildSelection = () => [...B.sel];
const selRecs = () => B.sel.map((id) => app.objects.get(id)).filter(Boolean);

const CARRIER_KINDS = new Set(['desk', 'table', 'cabinet', 'bed', 'shelf', 'chair']);
/** Things resting on selected furniture (papers, images, desk lamps, lanterns) move with it. */
function ridersFor(recs) {
  const ids = new Set(recs.map((r) => r.obj.id));
  const boxes = recs.filter((r) => r.obj.type === 'furniture' && CARRIER_KINDS.has(r.obj.data.kind)).map((r) => new THREE.Box3().copy(r.local).applyMatrix4(r.root.matrixWorld));
  if (!boxes.length) return [];
  const out = [];
  for (const r of app.objects.values()) {
    if (ids.has(r.obj.id)) continue;
    const o = r.obj;
    const small = o.type === 'paper' || o.type === 'image' || o.type === 'flashcards' || o.type === 'model' || (o.type === 'furniture' && ['deskLamp', 'lantern', 'typewriter'].includes(o.data.kind));
    if (!small) continue;
    const p = r.root.position;
    if (boxes.some((b) => p.x >= b.min.x - 0.02 && p.x <= b.max.x + 0.02 && p.z >= b.min.z - 0.02 && p.z <= b.max.z + 0.02 && p.y >= b.min.y + 0.02 && p.y <= b.max.y + 0.08)) out.push(r);
  }
  return out;
}

function pick(e) {
  const r = app.renderer.domElement.getBoundingClientRect();
  const v = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(v, app.camera);
  const meshes = [];
  for (const rec of app.objects.values()) for (const m of rec.hit) meshes.push(m);
  const h = ray.intersectObjects(meshes, false).find((x) => x.object.visible);
  return h ? app.objects.get(h.object.userData.objectId) : null;
}
function planePoint(e, y) {
  const r = app.renderer.domElement.getBoundingClientRect();
  const v = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(v, app.camera);
  const p = new THREE.Vector3();
  return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), p) ? p : null;
}


function refreshSelOutline(rec) {
  const old = B.outlines.get(rec.obj.id);
  if (old) { removeOutline(old); B.outlines.delete(rec.obj.id); }
  if (B.sel.includes(rec.obj.id)) B.outlines.set(rec.obj.id, makeOutline(rec, '#ffd84d'));
  syncLockVisual(rec);
}

/** Shift+wheel uniformly scales selected models (does not zoom the build camera). */
function onBuildWheel(e) {
  if (app.mode !== 'build' || !e.shiftKey) return;
  const models = selRecs().filter((r) => r.obj.type === 'model');
  if (!models.length) return;
  e.preventDefault();
  e.stopPropagation();
  if (!canEdit()) return;
  const factor = e.deltaY < 0 ? 1.08 : 1 / 1.08;
  for (const r of models) {
    r.obj.data.scaleMul = clampScaleMul((r.obj.data.scaleMul || 1) * factor);
    applyModelScale(r);
    refreshSelOutline(r);
    r.obj.editedAt = nowISO();
  }
  rebuildColliders();
  markDirty('model-scale');
  renderPanel();
  requestRender();
}

function onDown(e) {
  if (app.mode !== 'build' || e.button !== 0) return;
  const rec = pick(e);
  B.down = { x: e.clientX, y: e.clientY, rec, shift: e.shiftKey };
  if (rec) {
    B.controls.enabled = false; // object click: no orbit
    if (!B.sel.includes(rec.obj.id)) selectIds([rec.obj.id], e.shiftKey);
    else if (e.shiftKey) { selectIds([rec.obj.id], true); return; }
    if (app.readOnly) return;
    if (isModelLocked(rec.obj)) {
      toast('Locked — press L to unlock', { kind: 'warn' });
      return;
    }
    const y = rec.root.position.y;
    const p0 = planePoint(e, y);
    if (p0) {
      const sr = selRecs().filter((r) => !isModelLocked(r.obj));
      if (!sr.length) return;
      B.drag = { y, p0, orig: sr.concat(ridersFor(sr)).filter((r) => !isModelLocked(r.obj)).map((r) => ({ r, pos: r.root.position.clone() })), moved: false };
    }
  }
}
function onMove(e) {
  if (!B.drag) return;
  const p = planePoint(e, B.drag.y); if (!p) return;
  let dx = p.x - B.drag.p0.x, dz = p.z - B.drag.p0.z;
  if (Math.hypot(e.clientX - B.down.x, e.clientY - B.down.y) < 3 && !B.drag.moved) return;
  B.drag.moved = true;
  const first = B.drag.orig[0];
  let dy = 0;
  if (first) {
    const excludeIds = B.drag.orig.map((o) => o.r.obj.id);
    const snapped = snapPosition(first.r, first.pos.x + dx, first.pos.y, first.pos.z + dz, { excludeIds, bypass: e.altKey });
    dx = snapped.x - first.pos.x;
    dy = snapped.y - first.pos.y;
    dz = snapped.z - first.pos.z;
    showSnapHint(first.r, snapped);
  }
  for (const o of B.drag.orig) { o.r.root.position.set(o.pos.x + dx, o.pos.y + dy, o.pos.z + dz); o.r.root.updateMatrixWorld(true); if (o.r.lamp) refreshLamp(o.r); }
  requestRender();
}
function onUp(e) {
  if (app.mode !== 'build') return;
  if (B.controls) B.controls.enabled = true;
  const d = B.down; B.down = null;
  if (B.drag) {
    const drag = B.drag; B.drag = null;
    clearSnapHint();
    if (drag.moved) { commitMoves(drag.orig.map((o) => o.r)); }
    return;
  }
  if (d && !d.rec && e.button === 0 && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 4 && !d.shift && e.target === app.renderer.domElement) selectIds([]);
}

function commitMoves(recs) {
  for (const r of recs) { storeTransform(r); updateRoomId(r); r.obj.editedAt = nowISO(); if (r.lamp) refreshLamp(r); }
  rebuildColliders(); rebuildLinks(); markDirty('build-move'); renderPanel();
}

/** Programmatic move used by tests and the panel. */
export function moveSelectionBy(dx, dz) {
  if (!canEdit(toast)) return;
  const sr = selRecs().filter((r) => !isModelLocked(r.obj));
  if (!sr.length) return;
  const recs = sr.concat(ridersFor(sr)).filter((r) => !isModelLocked(r.obj));
  for (const r of recs) { r.root.position.x += dx; r.root.position.z += dz; r.root.updateMatrixWorld(true); }
  commitMoves(recs);
}

export function rotateSelection(deg) {
  if (!canEdit(toast)) return;
  const recs = selRecs().filter((r) => !isModelLocked(r.obj));
  if (!recs.length) { if (selRecs().some((r) => isModelLocked(r.obj))) toast('Locked — press L to unlock', { kind: 'warn' }); return; }
  for (const r of recs) {
    const rot = r.obj.transform.rotation;
    let yaw = (rot[1] || 0) + (deg * Math.PI) / 180;
    yaw = snapYaw(yaw);
    rot[1] = Math.round((yaw % (Math.PI * 2)) * 10000) / 10000;
    r.root.rotation.set(rot[0], rot[1], rot[2], 'YXZ'); r.root.updateMatrixWorld(true);
  }
  commitMoves(recs);
}

function duplicateSelection() {
  const out = [];
  for (const r of selRecs()) { const d = duplicate(r.obj.id, [0.3, 0, 0.3]); if (d) out.push(d.obj.id); }
  if (out.length) { rebuildColliders(); selectIds(out); toast(`Duplicated ${out.length}`); }
}

function deleteSelection() {
  if (!canEdit(toast)) return;
  const recs = selRecs(); if (!recs.length) return;
  const label = recs.length === 1 ? recs[0].obj.title : `${recs.length} objects`;
  const snaps = snapshotRecords(recs);
  selectIds([]);
  for (const r of recs) removeObject(r.obj.id);
  pushDelete(snaps, label);
  markDirty('build-delete');
  toast(`Deleted ${recs.length === 1 ? `"${label}"` : label}`, { action: 'Undo', onAction: () => { worldUndo(); } });
}

/** Build-mode keys, read through the input-action layer. Esc (deselect) is fixed. */
export function buildKey(e) {
  if (e.key === 'Escape') { selectIds([]); return true; }
  for (const a of pressActions(e, 'build')) {
    switch (a.id) {
      case 'rotate': rotateSelection(e.shiftKey ? -15 : 15); return true;
      case 'duplicate': e.preventDefault(); duplicateSelection(); return true;
      case 'delete': deleteSelection(); return true;
      case 'undo': e.preventDefault(); worldUndo(); return true;
      case 'redo': e.preventDefault(); worldRedo(); return true;
      case 'focus': if (B.sel.length) focus(app.objects.get(B.sel[0])); return true;
      case 'selectAll': e.preventDefault(); selectIds([...app.objects.values()].filter((r) => r.obj.roomId === app.currentRoomId && r.obj.type === 'furniture').map((r) => r.obj.id)); return true;
      case 'snapGrid': e.preventDefault(); toggleGridSnap(); syncSnapUi(); return true;
      case 'snapSurface': e.preventDefault(); toggleSurfaceSnap(); syncSnapUi(); return true;
      case 'lockObject': {
        e.preventDefault();
        const recs = selRecs().filter((r) => r.obj.type === 'model');
        if (!recs.length) return true;
        const on = !recs[0].obj.data.locked;
        for (const r of recs) setModelLocked(r, on);
        toast(on ? 'Locked' : 'Unlocked');
        renderPanel();
        requestRender();
        return true;
      }
    }
  }
  return false;
}

export function focus(rec) {
  if (typeof rec === 'string') rec = app.objects.get(rec);
  if (!rec || !B.controls) return;
  const c = worldCenter(rec);
  const off = app.camera.position.clone().sub(B.controls.target);
  B.controls.target.copy(c); app.camera.position.copy(c).add(off.setLength(Math.min(off.length(), 6)));
  selectIds([rec.obj.id]);
}

// ---------- catalog ----------
function viewCenterFloor() {
  const t = B.controls ? B.controls.target.clone() : new THREE.Vector3(player.pos.x, 0, player.pos.z);
  const room = roomAt(app.doc.rooms, t.x, t.z) || app.doc.rooms.find((r) => r.id === app.currentRoomId) || app.doc.rooms[0];
  const L = room.layout;
  t.x = Math.min(Math.max(t.x, L.x - L.width / 2 + 0.6), L.x + L.width / 2 - 0.6);
  t.z = Math.min(Math.max(t.z, L.z - L.depth / 2 + 0.6), L.z + L.depth / 2 - 0.6);
  const b = buildSettings();
  if (b.grid) { const s = b.gridSize; t.x = Math.round(t.x / s) * s; t.z = Math.round(t.z / s) * s; }
  return { t, room };
}
function nextTitle(base) { let n = 1; while (app.doc.objects.some((o) => o.title === `${base} ${n}`)) n++; return `${base} ${n}`; }

export function placeFromCatalog(kind) {
  if (!canEdit(toast)) return null;
  const { t, room } = viewCenterFloor();
  const d = deepClone(FURNITURE_DEFAULTS[kind]);
  let y = 0;
  if (kind === 'ceilingLight') y = room.layout.height - d.size.h;
  else if (kind === 'wallSconce') y = 1.8;
  else if (kind === 'stringLights') y = room.layout.height - 0.4;
  else if (kind === 'typewriter') {
    const hosts = app.doc.objects.filter((o) => o.type === 'furniture' && ['desk', 'table'].includes(o.data.kind) && o.roomId === room.id);
    let best = null, bd = Infinity;
    for (const h of hosts) {
      const dx = h.transform.position[0] - t.x, dz = h.transform.position[2] - t.z;
      const dist = Math.hypot(dx, dz);
      if (dist < bd) { bd = dist; best = h; }
    }
    if (best && bd < 2.8) {
      const hw = (best.data.size?.w || 1) / 2 - 0.12, hd = (best.data.size?.d || 1) / 2 - 0.12;
      t.x = Math.min(Math.max(t.x, best.transform.position[0] - hw), best.transform.position[0] + hw);
      t.z = Math.min(Math.max(t.z, best.transform.position[2] - hd), best.transform.position[2] + hd);
      y = best.transform.position[1] + (best.data.size?.h || 0.75);
    }
  }
  const now = nowISO();
  const obj = { id: uid('fur'), type: 'furniture', title: nextTitle(KIND_LABEL[kind]), roomId: room.id, createdAt: now, editedAt: now, transform: { position: [t.x, y, t.z], rotation: [0, 0, 0] }, data: { kind, ...d } };
  const rec = addObject(obj);
  applyPlaceSnap(rec);
  markDirty('build-add'); selectIds([obj.id]);
  return rec;
}
function placeSpecial(what) {
  if (!canEdit(toast)) return;
  const { t, room } = viewCenterFloor(); const now = nowISO();
  let obj;
  if (what === 'stand') obj = { id: uid('wbd'), type: 'whiteboard', title: nextTitle('Whiteboard'), data: { mount: 'stand', size: [1.6, 1.0], canvas: { w: 1600, h: 1000 }, background: '#ffffff', layers: [] }, transform: { position: [t.x, 0, t.z], rotation: [0, 0, 0] } };
  else if (what === 'pinboard') obj = { id: uid('pin'), type: 'pinboard', title: nextTitle('Pinboard'), data: { size: [1.6, 1.0], color: '#c49a6c' }, transform: { position: [t.x, 1.5, t.z], rotation: [0, 0, 0] } };
  else if (what === 'flashcards') obj = { id: uid('dek'), type: 'flashcards', title: nextTitle('Flashcards'), data: defaultFlashcardsData(), transform: { position: [t.x, 0.0025, t.z], rotation: [-Math.PI / 2, 0, 0] } };
  else obj = { id: uid('pap'), type: 'paper', title: nextTitle('Paper'), data: { bodyFormat: 'tiptap-json/1', body: { type: 'doc', content: [{ type: 'paragraph' }] }, color: '#fffdf6', size: [0.32, 0.42] }, transform: { position: [t.x, 0.0025, t.z], rotation: [-Math.PI / 2, 0, 0] } };
  Object.assign(obj, { roomId: room.id, createdAt: now, editedAt: now });
  const rec = addObject(obj);
  applyPlaceSnap(rec);
  markDirty('build-add'); selectIds([obj.id]);
}

function applyPlaceSnap(rec) {
  if (!rec) return;
  const p = rec.root.position;
  const snapped = snapPosition(rec, p.x, p.y, p.z, { excludeIds: [rec.obj.id] });
  rec.root.position.set(snapped.x, snapped.y, snapped.z);
  rec.root.updateMatrixWorld(true);
  storeTransform(rec);
  updateRoomId(rec);
}

// ---------- panel ----------
function mathInput(value, onCommit, opts = {}) {
  const i = document.createElement('input');
  i.value = typeof value === 'number' ? String(Math.round(value * 1000) / 1000) : value;
  i.title = opts.title || 'Math allowed, e.g. 1.22m / 2, 50cm + 3in, 2ft 6in';
  const commit = () => {
    try {
      const v = parseLength(i.value, 1);
      if (opts.min !== undefined && v < opts.min) throw new Error(`Must be at least ${opts.min}`);
      i.classList.remove('bad'); onCommit(v); i.value = String(Math.round(v * 1000) / 1000);
    } catch (err) { i.classList.add('bad'); i.title = err.message; }
  };
  i.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { commit(); i.blur(); } if (e.key === 'Escape') i.blur(); });
  i.addEventListener('change', commit);
  return i;
}
function row(panel, label, ...els) { const l = document.createElement('label'); const s = document.createElement('span'); s.textContent = label; l.appendChild(s); const wrap = document.createElement('div'); wrap.className = els.length > 1 ? 'xyz' : ''; els.forEach((e) => wrap.appendChild(e)); l.appendChild(wrap); panel.appendChild(l); return l; }
function el(tag, props = {}) { const e = document.createElement(tag); Object.assign(e, props); if (tag === 'input') e.addEventListener('keydown', (ev) => ev.stopPropagation()); return e; }
function btn(label, fn, cls) { const b = el('button', { textContent: label }); if (cls) b.className = cls; b.onclick = fn; return b; }

function changed(rec, rebuild = true) {
  rec.obj.editedAt = nowISO();
  if (rebuild) { const nr = rebuildRecord(rec.obj.id); B.outlines.get(rec.obj.id) && removeOutline(B.outlines.get(rec.obj.id)); B.outlines.delete(rec.obj.id); if (nr) B.outlines.set(nr.obj.id, makeOutline(nr, '#ffd84d')); if (nr?.collide || rec.collide || nr?.jumpPad) rebuildColliders(); rebuildLinks(); }
  markDirty('build-edit');
}

export function renderPanel() {
  const p = $('buildPanel'); if (!p) return;
  p.innerHTML = '';
  const recs = selRecs();
  if (!recs.length) return renderRoomPanel(p);
  if (recs.length > 1) {
    p.appendChild(el('h3', { textContent: `${recs.length} selected` }));
    p.appendChild(el('p', { className: 'small', textContent: recs.map((r) => r.obj.title).join(', ') }));
    const c = el('input', { type: 'color', value: recs.find((r) => r.obj.type === 'furniture')?.obj.data.color || '#999999' });
    c.onchange = () => { for (const r of recs) if (r.obj.type === 'furniture') { r.obj.data.color = c.value; changed(r); } renderPanel(); };
    row(p, 'Color (all)', c);
    const r1 = el('div', { className: 'row' }); r1.append(btn('⟲ −15°', () => rotateSelection(-15)), btn('⟳ +15°', () => rotateSelection(15)), btn('Duplicate', duplicateSelection), btn('Delete', deleteSelection, 'danger')); p.appendChild(r1);
    return;
  }
  const rec = recs[0], o = rec.obj, d = o.data;
  p.appendChild(el('h3', { textContent: typeLabel(o) }));
  const name = el('input', { value: o.title }); name.onchange = () => { o.title = name.value.trim() || o.title; if (o.type === 'paper') refreshPaper(rec); if (o.type === 'flashcards') refreshDeckTitle(rec); changed(rec, false); };
  row(p, 'Name', name);
  const roomSel = el('select'); for (const r of app.doc.rooms) roomSel.appendChild(el('option', { value: r.id, textContent: r.name, selected: r.id === o.roomId }));
  roomSel.onchange = () => {
    const from = app.doc.rooms.find((r) => r.id === o.roomId), to = app.doc.rooms.find((r) => r.id === roomSel.value);
    if (!to) return;
    const pos = o.transform.position;
    const dx = from ? pos[0] - from.layout.x : 0, dz = from ? pos[2] - from.layout.z : 0;
    pos[0] = to.layout.x + Math.max(-to.layout.width / 2 + 0.4, Math.min(to.layout.width / 2 - 0.4, dx));
    pos[2] = to.layout.z + Math.max(-to.layout.depth / 2 + 0.4, Math.min(to.layout.depth / 2 - 0.4, dz));
    o.roomId = to.id; changed(rec); focus(app.objects.get(o.id));
  };
  row(p, 'Room', roomSel);

  // size
  if (o.type === 'furniture') {
    const s = d.size;
    row(p, 'Size W H D', mathInput(s.w, (v) => { s.w = v; changed(rec); }, { min: 0.02 }), mathInput(s.h, (v) => { s.h = v; changed(rec); }, { min: 0.02 }), mathInput(s.d, (v) => { s.d = v; changed(rec); }, { min: 0.02 }));
  } else if (Array.isArray(d.size) && o.type !== 'image') {
    row(p, 'Size W H', mathInput(d.size[0], (v) => { d.size[0] = v; changed(rec); }, { min: 0.05 }), mathInput(d.size[1], (v) => { d.size[1] = v; changed(rec); }, { min: 0.05 }));
  }
  if (o.type === 'model') {
    if (d.scaleMul == null) d.scaleMul = 1;
    const read = el('div', { className: 'modelSizeReadout' });
    const syncSizeUi = () => { read.textContent = modelSizeReadout(d).text; };
    const mulInp = el('input', { type: 'number', min: 0.05, max: 50, step: 0.1, value: String(modelScaleMul(d)), title: 'Type 3 for 3× the imported size' });
    const slider = el('input', { type: 'range', min: 0.25, max: 8, step: 0.05, value: String(Math.min(8, Math.max(0.25, modelScaleMul(d)))) });
    const applyMul = (v, commit = false) => {
      d.scaleMul = clampScaleMul(v);
      mulInp.value = String(Math.round(d.scaleMul * 1000) / 1000);
      slider.value = String(Math.min(8, Math.max(0.25, d.scaleMul)));
      applyModelScale(rec);
      refreshSelOutline(rec);
      if (rec.collide) rebuildColliders();
      syncSizeUi();
      rec.obj.editedAt = nowISO();
      if (commit) markDirty('model-scale');
      requestRender();
    };
    mulInp.oninput = () => applyMul(+mulInp.value, false);
    mulInp.onchange = () => applyMul(+mulInp.value, true);
    slider.oninput = () => applyMul(+slider.value, false);
    slider.onchange = () => applyMul(+slider.value, true);
    const minus = btn('−', () => applyMul((d.scaleMul || 1) / 1.25, true));
    const plus = btn('+', () => applyMul((d.scaleMul || 1) * 1.25, true));
    const sizeWrap = el('div', { className: 'modelScaleRow' });
    sizeWrap.append(minus, mulInp, plus, slider);
    row(p, 'Size (×)', sizeWrap);
    read.style.gridColumn = '1 / -1';
    p.appendChild(read);
    syncSizeUi();
    row(p, 'File units', mathInput(d.scale ?? 0.001, (v) => { d.scale = Math.max(1e-6, v); changed(rec); }, { min: 1e-6, title: 'STLs are usually millimetres; 0.001 converts mm to metres. 1 = the file is already in metres.' }));
    const axis = el('select');
    for (const [v, lab] of [['z', 'Z-up (CAD / 3MF)'], ['y', 'Y-up (already three.js)']]) {
      axis.appendChild(el('option', { value: v, textContent: lab, selected: (d.axis || 'z') === v }));
    }
    axis.onchange = () => { d.axis = axis.value; changed(rec); };
    row(p, 'Up axis', axis);
    const c = el('input', { type: 'color', value: d.color || '#9aa3ad' });
    c.onchange = () => { d.color = c.value; changed(rec); };
    row(p, 'Base colour', c);
    const tank = el('input', { type: 'checkbox', checked: !!(d.tank || d.tags?.includes('tank')) });
    tank.onchange = () => {
      d.tank = tank.checked;
      d.tags = Array.isArray(d.tags) ? d.tags : [];
      if (d.tank && !d.tags.includes('tank')) d.tags.push('tank');
      if (!d.tank) d.tags = d.tags.filter((x) => x !== 'tank');
      changed(rec, false); renderPanel();
    };
    row(p, 'Tank (armor calc)', tank);
    const lock = el('input', { type: 'checkbox', checked: !!d.locked });
    lock.onchange = () => {
      setModelLocked(rec, lock.checked);
      renderPanel();
    };
    row(p, 'Lock (L)', lock);
    const phys = el('input', { type: 'checkbox', checked: !!d.physics, disabled: !!d.locked });
    phys.title = d.locked ? 'Physics is off while the model is locked' : 'Off by default. When on, the model falls and rests on floors and tabletops.';
    phys.onchange = () => { setModelPhysics(rec, phys.checked); };
    row(p, 'Physics', phys);
    const r2 = el('div', { className: 'row' });
    r2.append(btn('Paint', async () => { const { openModelStudio } = await import('./modelStudio.js'); exitBuild(); openModelStudio(rec, { tab: 'paint' }); }));
    if (d.tank || d.tags?.includes('tank')) {
      r2.append(btn('Armor', async () => { const { openModelStudio } = await import('./modelStudio.js'); exitBuild(); openModelStudio(rec, { tab: 'armor' }); }));
    }
    p.appendChild(r2);
    if (d.triangles) p.appendChild(el('p', { className: 'small', textContent: `${d.triangles.toLocaleString()} triangles · ${((d.size?.w||0)*100).toFixed(0)}×${((d.size?.h||0)*100).toFixed(0)}×${((d.size?.d||0)*100).toFixed(0)} cm` }));
  }
  // color
  const colorKey = o.type === 'furniture' || o.type === 'pinboard' || o.type === 'paper' || o.type === 'flashcards' ? 'color' : o.type === 'whiteboard' ? 'background' : null;
  if (colorKey) { const c = el('input', { type: 'color', value: d[colorKey] || '#ffffff' }); c.oninput = () => { d[colorKey] = c.value; }; c.onchange = () => { if (o.type === 'paper') { refreshPaper(rec); changed(rec, false); } else if (o.type === 'whiteboard') { rec.redraw(); changed(rec, false); } else changed(rec); }; row(p, o.type === 'whiteboard' ? 'Board color' : 'Color', c); }
  // position / rotation
  const pos = o.transform.position;
  const setPos = (i) => (v) => { pos[i] = v; rec.root.position.fromArray(pos); rec.root.updateMatrixWorld(true); commitMoves([rec]); };
  row(p, 'Position', mathInput(pos[0], setPos(0)), mathInput(pos[1], setPos(1)), mathInput(pos[2], setPos(2)));
  const rotDeg = Math.round(((o.transform.rotation[1] || 0) * 180) / Math.PI * 10) / 10;
  row(p, 'Rotation °', mathInput(rotDeg, (v) => { o.transform.rotation[1] = (v * Math.PI) / 180; rec.root.rotation.set(o.transform.rotation[0], o.transform.rotation[1], o.transform.rotation[2], 'YXZ'); rec.root.updateMatrixWorld(true); commitMoves([rec]); }, { title: 'Degrees around the vertical axis' }));
  // parts
  if (o.type === 'furniture' && d.parts) {
    const parts = d.parts; const keys = Object.keys(parts);
    if (keys.length) p.appendChild(el('h4', { textContent: 'Parts' }));
    for (const k of keys) {
      if (typeof parts[k] === 'boolean') { const c = el('input', { type: 'checkbox', checked: parts[k] }); c.onchange = () => { parts[k] = c.checked; changed(rec); }; row(p, k, c); }
      else if (typeof parts[k] === 'number') { const n = el('input', { type: 'number', value: parts[k], min: 0, max: 40, step: 1 }); n.onchange = () => { parts[k] = Math.max(0, Math.min(40, Math.round(+n.value || 0))); changed(rec); }; row(p, k, n); }
    }
  }
  if (rec.lamp) renderLightPanel(p, rec);
  const r1 = el('div', { className: 'row' });
  r1.append(btn('⟲', () => rotateSelection(-15)), btn('⟳', () => rotateSelection(15)), btn('Duplicate', duplicateSelection), btn('Focus', () => focus(rec)), btn('Delete', deleteSelection, 'danger'));
  p.appendChild(r1);
  p.appendChild(el('p', { className: 'small', textContent: `id ${o.id} · inputs accept math: 1.22m / 2, 50cm + 3in, 2ft 6in` }));
}

function renderLightPanel(p, rec) {
  const L = rec.obj.data.light;
  p.appendChild(el('h4', { textContent: 'Light' }));
  const upd = () => { rec.obj.editedAt = nowISO(); refreshLamp(rec); markDirty('light'); };
  const on = el('button', { textContent: L.on ? '● On' : '○ Off', className: L.on ? 'on' : '' });
  on.onclick = () => { L.on = !L.on; upd(); renderPanel(); };
  row(p, 'Switch', on);
  const c = el('input', { type: 'color', value: L.color }); c.oninput = () => { L.color = c.value; refreshLamp(rec); }; c.onchange = upd;
  row(p, 'Bulb color', c);
  const pr = el('div', { className: 'presets' });
  for (const [name, hex] of Object.entries(BULB_PRESETS)) { const b = el('button', { innerHTML: `<i style="background:${hex}"></i>${escapeHTML(name)}`, title: hex }); b.onclick = () => { L.color = hex; upd(); renderPanel(); }; pr.appendChild(b); }
  p.appendChild(pr);
  const slider = (label, key, min, max, step) => { const s = el('input', { type: 'range', min, max, step, value: L[key] }); const v = el('span', { className: 'small', textContent: L[key] }); s.oninput = () => { L[key] = +s.value; v.textContent = s.value; refreshLamp(rec); }; s.onchange = upd; const l = row(p, label, s); l.appendChild(v); };
  slider('Brightness', 'intensity', 0, 3, 0.05);
  slider('Range (m)', 'range', 0.5, 15, 0.5);
  const ty = el('select'); for (const t of ['point', 'spot']) ty.appendChild(el('option', { value: t, textContent: t, selected: L.type === t })); ty.onchange = () => { L.type = ty.value; upd(); };
  row(p, 'Type', ty);
  slider('Cone angle', 'angle', 10, 120, 1);
  const fl = el('input', { type: 'checkbox', checked: !!L.flicker }); fl.onchange = () => { L.flicker = fl.checked; upd(); };
  row(p, 'Soft flicker', fl);
}

function renderRoomPanel(p) {
  const room = app.doc.rooms.find((r) => r.id === app.currentRoomId) || app.doc.rooms[0];
  if (!room) return;
  p.appendChild(el('h3', { textContent: 'Room: ' + room.name }));
  p.appendChild(el('p', { className: 'small', textContent: 'Nothing selected. Click an object, or edit this room.' }));
  const name = el('input', { value: room.name }); name.onchange = () => { room.name = name.value.trim() || room.name; markDirty('room'); app.ui.refreshRoomName(); renderPanel(); };
  row(p, 'Name', name);
  const amb = el('input', { type: 'range', min: 0, max: 1.5, step: 0.05, value: room.ambient.level }); amb.oninput = () => { room.ambient.level = +amb.value; }; amb.onchange = () => markDirty('room');
  row(p, 'Ambient', amb);
  const ac = el('input', { type: 'color', value: room.ambient.color }); ac.oninput = () => { room.ambient.color = ac.value; }; ac.onchange = () => markDirty('room');
  row(p, 'Ambient color', ac);
  const fc = el('input', { type: 'color', value: room.layout.floorColor }); fc.onchange = () => { room.layout.floorColor = fc.value; rebuildRoomMesh(room); };
  row(p, 'Floor color', fc);
  const wc = el('input', { type: 'color', value: room.layout.wallColor }); wc.onchange = () => { room.layout.wallColor = wc.value; rebuildRoomMesh(room); };
  row(p, 'Wall color', wc);
  const ps = el('select'); for (const t of ['day', 'evening', 'night']) ps.appendChild(el('option', { value: t, textContent: t, selected: app.doc.settings.lighting.preset === t }));
  ps.onchange = () => { app.doc.settings.lighting.preset = ps.value; markDirty('settings'); };
  row(p, 'Time of day', ps);
  const rr = el('div', { className: 'row' });
  for (const r of app.doc.rooms) rr.appendChild(btn('Go to ' + r.name, () => { B.controls.target.set(r.layout.x, 0, r.layout.z); app.camera.position.set(r.layout.x, 11, r.layout.z + 7.5); app.currentRoomId = r.id; player.pos.set(r.layout.x, 0, r.layout.z + 1); updateRoom(); renderPanel(); }));
  p.appendChild(rr);
}

function rebuildRoomMesh(room) {
  const old = app.roomRuntime.get(room.id);
  if (old) app.scene.remove(old.group);
  const rr = buildRoom(room); app.scene.add(rr.group); app.roomRuntime.set(room.id, rr);
  rr.ceilings.forEach((c) => (c.visible = app.mode !== 'build'));
  rebuildColliders(); markDirty('room');
}

export const buildApi = {
  cameraDistance: () => (B.controls ? app.camera.position.distanceTo(B.controls.target) : null),
  selectIds, moveSelectionBy, rotateSelection, placeFromCatalog, selection: buildSelection, focus, isLampKind,
  snap: buildSettings,
  setSnap: (partial) => { const b = setBuildSnap(partial); syncSnapUi(); return b; },
  snapPosition,
  snapAt: (id, x, y, z, opts) => {
    const rec = app.objects.get(id);
    if (!rec) return null;
    return snapPosition(rec, x, y, z, opts);
  },
  applySnapAt: (id, x, y, z, opts) => {
    const rec = app.objects.get(id);
    if (!rec) return null;
    const s = snapPosition(rec, x, y, z, opts);
    rec.root.position.set(s.x, s.y, s.z);
    rec.root.updateMatrixWorld(true);
    storeTransform(rec);
    return s;
  },
  showHint: (id, result) => { showSnapHint(app.objects.get(id), result); requestRender(); },
  aabb: (id, pos) => {
    const rec = app.objects.get(id);
    if (!rec) return null;
    const b = worldAABB(rec, pos);
    return { min: { x: b.min.x, y: b.min.y, z: b.min.z }, max: { x: b.max.x, y: b.max.y, z: b.max.z } };
  },
  syncSnapUi,
};
