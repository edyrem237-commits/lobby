// Close-up studio for an imported model: orbit/zoom the camera, paint vertex
// colours (request 6), and — when the model is flagged as a tank — define
// armor plates and read effective thickness (request 8).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { app, markDirty, canEdit, requestRender } from '../state.js';
import { $, show, toast } from './dom.js';
import { player, syncCamera } from '../player.js';
import { encodePaint } from './models.js';
import { openColorPicker, rememberColor, getRecentColors, normalizeHex, setPickerColor } from './colorPicker.js';
import {
  fitPlane, makePlate, plateGeometry, plateMaterial, projectToPlane,
  viewTheta, effectiveThickness, normalizeArmor, heatmapHex, pointToArray,
  FLAT_WARN_M, DEFAULT_RICOCHET,
} from './armor.js';
import { nowISO } from '../util.js';
import { exitBuild } from './build.js';
import { fillArmorGroup } from './armor.js';

const S = {
  rec: null,
  tab: 'paint', // 'paint' | 'armor'
  tool: 'brush', // 'brush' | 'eraser'
  color: '#c41e3a',
  radius: 0.04,
  falloff: 0.7,
  strength: 1,
  controls: null,
  cam: null,
  painting: false,
  undo: [],
  redo: [],
  draftPts: [], // local-space Vector3s for a plate in progress
  hoverPlate: null,
  heatmap: false,
  overlays: new THREE.Group(),
  savedCam: null,
  savedVis: null,
  prevMode: 'walk',
};

const ray = new THREE.Raycaster();
const v2 = new THREE.Vector2();

export const inModelStudio = () => app.mode === 'model';

function meshOf(rec) { return rec?.modelMesh || rec?.mesh; }

function snapshotColors() {
  const g = meshOf(S.rec)?.geometry;
  const col = g?.getAttribute('color');
  return col ? new Float32Array(col.array) : null;
}

function restoreColors(arr) {
  const g = meshOf(S.rec)?.geometry;
  const col = g?.getAttribute('color');
  if (!col || !arr || arr.length !== col.array.length) return;
  col.array.set(arr);
  col.needsUpdate = true;
  requestRender();
}

function pushUndo() {
  const snap = snapshotColors();
  if (!snap) return;
  S.undo.push(snap);
  if (S.undo.length > 32) S.undo.shift();
  S.redo.length = 0;
}

export function paintUndo() {
  if (!S.undo.length) return false;
  const cur = snapshotColors();
  const prev = S.undo.pop();
  if (cur) S.redo.push(cur);
  restoreColors(prev);
  savePaint(false);
  return true;
}
export function paintRedo() {
  if (!S.redo.length) return false;
  const cur = snapshotColors();
  const next = S.redo.pop();
  if (cur) S.undo.push(cur);
  restoreColors(next);
  savePaint(false);
  return true;
}

function savePaint(dirty = true) {
  const rec = S.rec; if (!rec) return;
  const mesh = meshOf(rec);
  if (!mesh?.geometry) return;
  rec.obj.data.paint = encodePaint(mesh.geometry);
  rec.obj.editedAt = nowISO();
  if (dirty) markDirty('model-paint');
}

function localPointFromHit(hit) {
  return S.rec.root.worldToLocal(hit.point.clone());
}

function paintAtWorld(point, { erase = false } = {}) {
  const rec = S.rec; const mesh = meshOf(rec); if (!mesh) return 0;
  const geo = mesh.geometry;
  const pos = geo.getAttribute('position');
  const col = geo.getAttribute('color');
  if (!pos || !col) return 0;
  const idx = geo.getIndex();
  const radius = S.radius;
  const falloff = S.falloff;
  const color = new THREE.Color(S.color);
  const base = rec.baseColors;
  mesh.updateWorldMatrix(true, false);
  const mw = mesh.matrixWorld;
  const v = new THREE.Vector3();
  const seen = new Set();
  let painted = 0;
  const visit = (i) => {
    if (seen.has(i)) return;
    seen.add(i);
    v.fromBufferAttribute(pos, i).applyMatrix4(mw);
    const dist = v.distanceTo(point);
    if (dist > radius) return;
    painted++;
    const t = dist / radius;
    const w = S.strength * (falloff <= 0 ? 1 : (1 - t) ** (1 + falloff * 2));
    if (erase && base && i * 3 + 2 < base.length) {
      col.setXYZ(i,
        col.getX(i) + (base[i * 3] - col.getX(i)) * w,
        col.getY(i) + (base[i * 3 + 1] - col.getY(i)) * w,
        col.getZ(i) + (base[i * 3 + 2] - col.getZ(i)) * w);
    } else if (!erase) {
      col.setXYZ(i,
        col.getX(i) + (color.r - col.getX(i)) * w,
        col.getY(i) + (color.g - col.getY(i)) * w,
        col.getZ(i) + (color.b - col.getZ(i)) * w);
    }
  };
  if (idx) { for (let i = 0; i < idx.count; i++) visit(idx.getX(i)); }
  else { for (let i = 0; i < pos.count; i++) visit(i); }
  col.needsUpdate = true;
  requestRender();
  return painted;
}

function setPointer(e) {
  const r = app.renderer.domElement.getBoundingClientRect();
  v2.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
}

function hitModel(e) {
  const mesh = meshOf(S.rec); if (!mesh) return null;
  setPointer(e);
  ray.setFromCamera(v2, app.camera);
  const hits = ray.intersectObject(mesh, false);
  return hits[0] || null;
}

function hitPlate(e) {
  const hits = [];
  ray.setFromCamera((setPointer(e), v2), app.camera);
  const groups = [S.overlays, S.rec?.armorGroup].filter(Boolean);
  for (const g of groups) {
    g.updateWorldMatrix(true, true);
    for (const child of g.children) {
      if (!child.userData.plateId) continue;
      const h = ray.intersectObject(child, false)[0];
      if (h) hits.push({ hit: h, plateId: child.userData.plateId });
    }
  }
  hits.sort((a, b) => a.hit.distance - b.hit.distance);
  return hits[0] || null;
}

function onPointerDown(e) {
  if (app.mode !== 'model') return;
  if (e.target?.closest?.('#modelStudioBar, #modelPaintTools, #modelArmorTools, #colorPopover, #modelArmorReadout')) return;
  if (e.button === 2 || e.button === 1 || e.altKey || e.spaceKey || S.spaceHeld || S.orbitMod) return; // orbit / dolly
  if (S.tab === 'paint' && (S.tool === 'brush' || S.tool === 'eraser')) {
    if (!canEdit(toast)) return;
    const h = hitModel(e);
    if (!h) return;
    e.preventDefault();
    S.controls.enabled = false;
    S.painting = true;
    pushUndo();
    paintAtWorld(h.point, { erase: S.tool === 'eraser' });
    if (S.tool === 'brush') rememberColor(S.color);
  } else if (S.tab === 'armor' && e.button === 0) {
    if (!canEdit(toast)) return;
    const h = hitModel(e);
    if (!h) return;
    e.preventDefault();
    const lp = localPointFromHit(h);
    S.draftPts.push(lp);
    rebuildOverlays();
    syncArmorUi();
    if (S.draftPts.length >= 3) {
      const plane = fitPlane(S.draftPts);
      if (!plane.flat) toast(`Points are not flat (max deviation ${(plane.deviation * 1000).toFixed(1)} mm).`);
    }
    requestRender();
  }
}

function onPointerMove(e) {
  if (app.mode !== 'model') return;
  if (S.painting) {
    const h = hitModel(e);
    if (h) paintAtWorld(h.point, { erase: S.tool === 'eraser' });
    return;
  }
  if (S.tab === 'armor') {
    const hp = hitPlate(e);
    S.hoverPlate = hp?.plateId || null;
    updateReadout(hp);
    requestRender();
  }
}

function onPointerUp() {
  if (S.painting) {
    S.painting = false;
    if (S.controls) S.controls.enabled = true;
    savePaint(true);
  }
}

function updateReadout(hp) {
  const el = $('modelArmorReadout');
  if (!el) return;
  const rec = S.rec;
  const armor = rec?.obj.data.armor;
  if (S.tab !== 'armor' || !armor) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  const plate = armor.plates.find((p) => p.id === (hp?.plateId || S.hoverPlate));
  if (!plate || !plate.plane) { el.classList.add('hidden'); return; }
  const worldC = rec.root.localToWorld(new THREE.Vector3().fromArray(plate.plane.centroid));
  const worldN = new THREE.Vector3().fromArray(plate.plane.normal).transformDirection(rec.root.matrixWorld).normalize();
  const theta = viewTheta(app.camera.position, worldC, worldN);
  const ricochetDeg = armor.ricochetDeg ?? DEFAULT_RICOCHET;
  const { teff, ricochet, capped } = effectiveThickness(plate.thickness, theta, { ricochetDeg });
  const deg = theta * 180 / Math.PI;
  el.classList.remove('hidden');
  el.innerHTML = `<b>${escape(plate.name)}</b> · t ${plate.thickness} mm`
    + ` · θ ${deg.toFixed(0)}° from normal`
    + ` · effective <b>${Number.isFinite(teff) ? teff.toFixed(0) : '∞'} mm</b>`
    + (ricochet ? ` · <span class="warn">likely ricochet${capped ? ' (capped)' : ''}</span>` : '');
}

function escape(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

export function rebuildOverlays() {
  const rec = S.rec; if (!rec) return;
  if (!rec.armorGroup) { rec.armorGroup = new THREE.Group(); rec.armorGroup.name = 'armorOverlays'; rec.root.add(rec.armorGroup); }
  fillArmorGroup(rec.armorGroup, rec, { heatmap: S.heatmap, camera: app.camera });
  while (S.overlays.children.length) {
    const ch = S.overlays.children[0];
    S.overlays.remove(ch);
    ch.geometry?.dispose?.();
    ch.material?.dispose?.();
  }
  if (S.draftPts.length) {
    // Preview dots + a draft polygon when we have 3+ points.
    const mat = new THREE.MeshBasicMaterial({ color: 0xffd84d, depthTest: false });
    for (const p of S.draftPts) {
      const d = new THREE.Mesh(new THREE.SphereGeometry(0.008, 10, 8), mat);
      d.position.copy(p);
      d.renderOrder = 9;
      S.overlays.add(d);
    }
    if (S.draftPts.length >= 3) {
      try {
        const draft = makePlate({ points: S.draftPts, name: 'draft', thickness: 80, color: '#ffd84d' });
        const g = plateGeometry(draft);
        if (g) {
          const m = new THREE.Mesh(g, plateMaterial('#ffd84d', { opacity: 0.3 }));
          m.renderOrder = 7;
          S.overlays.add(m);
        }
      } catch { /* not yet a plane */ }
    }
  }
  requestRender();
}

function commitDraftPlate() {
  if (S.draftPts.length < 3) { toast('Click at least 3 points on the armour surface'); return null; }
  const plane = fitPlane(S.draftPts);
  if (!plane.flat) toast(`Plate is a little warped (max ${(plane.deviation * 1000).toFixed(1)} mm). Saving the best-fit plane anyway.`);
  const nameInp = $('armorPlateName');
  const thInp = $('armorThickness');
  const colInp = $('armorPlateColor');
  const plate = makePlate({
    points: S.draftPts,
    name: nameInp?.value?.trim() || nextPlateName(),
    thickness: parseFloat(thInp?.value) || 80,
    color: normalizeHex(colInp?.value) || '#6b8cff',
  });
  const armor = normalizeArmor(S.rec.obj.data);
  armor.plates.push(plate);
  S.rec.obj.editedAt = nowISO();
  markDirty('armor');
  S.draftPts = [];
  if (nameInp) nameInp.value = nextPlateName();
  rebuildOverlays();
  syncArmorUi();
  toast(`Added “${plate.name}” (${plate.thickness} mm)`);
  return plate;
}

function nextPlateName() {
  const n = (S.rec?.obj.data.armor?.plates?.length || 0) + 1;
  return 'Plate ' + n;
}

function deletePlate(id) {
  const armor = S.rec?.obj.data.armor; if (!armor) return;
  armor.plates = armor.plates.filter((p) => p.id !== id);
  S.rec.obj.editedAt = nowISO();
  markDirty('armor');
  rebuildOverlays();
  syncArmorUi();
}

function syncArmorUi() {
  const list = $('armorPlateList');
  if (list) {
    const plates = S.rec?.obj.data.armor?.plates || [];
    list.innerHTML = plates.map((p) =>
      `<li data-id="${p.id}"><span class="sw" style="background:${p.color}"></span>`
      + `<b>${escape(p.name)}</b> ${p.thickness} mm`
      + ` <button type="button" data-del="${p.id}">Delete</button></li>`).join('')
      || '<li class="muted">No plates yet. Click 3 or more points on the hull, then Add plate.</li>';
  }
  const draft = $('armorDraftHint');
  if (draft) draft.textContent = S.draftPts.length
    ? `${S.draftPts.length} point${S.draftPts.length === 1 ? '' : 's'} — ${S.draftPts.length < 3 ? 'need ' + (3 - S.draftPts.length) + ' more' : 'ready to add'}`
    : 'Click the surface to drop points.';
  const tab = $('modelArmorTab');
  if (tab) tab.classList.toggle('hidden', !(S.rec?.obj.data.tank || S.rec?.obj.data.tags?.includes('tank')));
  const heat = $('armorHeatmap');
  if (heat) heat.checked = !!S.heatmap;
  const ric = $('armorRicochet');
  if (ric && S.rec?.obj.data.armor) ric.value = S.rec.obj.data.armor.ricochetDeg ?? DEFAULT_RICOCHET;
}

function setTab(tab) {
  S.tab = tab;
  $('modelPaintTools')?.classList.toggle('hidden', tab !== 'paint');
  $('modelArmorTools')?.classList.toggle('hidden', tab !== 'armor');
  $('modelStudioBar')?.querySelectorAll('[data-studio]')?.forEach((b) => b.classList.toggle('on', b.dataset.studio === tab));
  if (tab === 'armor') {
    normalizeArmor(S.rec.obj.data);
    syncArmorUi();
    rebuildOverlays();
  }
  updateReadout(null);
  requestRender();
}

function syncPaintUi() {
  const bar = $('modelPaintTools');
  if (!bar) return;
  bar.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === S.tool));
  const sw = $('modelColorBtn');
  if (sw) sw.style.background = S.color;
  const r = $('modelBrushRadius'); if (r) r.value = String(S.radius);
  const f = $('modelBrushFalloff'); if (f) f.value = String(S.falloff);
  const rv = $('modelBrushRadiusVal'); if (rv) rv.textContent = Math.round(S.radius * 1000) + ' mm';
}

export function initModelStudio() {
  const cv = app.renderer.domElement;
  cv.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  cv.addEventListener('contextmenu', (e) => { if (app.mode === 'model') e.preventDefault(); });
  window.addEventListener('keydown', onOrbitModDown);
  window.addEventListener('keyup', onOrbitModUp);

  $('modelOrbitLeft')?.addEventListener('click', () => orbitBy(-20, 0));
  $('modelOrbitRight')?.addEventListener('click', () => orbitBy(20, 0));
  $('modelOrbitUp')?.addEventListener('click', () => orbitBy(0, -12));
  $('modelOrbitDown')?.addEventListener('click', () => orbitBy(0, 12));
  $('modelZoomIn')?.addEventListener('click', () => zoomBy(1 / 1.2));
  $('modelZoomOut')?.addEventListener('click', () => zoomBy(1.2));
  $('modelResetView')?.addEventListener('click', () => resetView());
  $('modelZoomSlider')?.addEventListener('input', (e) => {
    const sl = S.controls; if (!sl) return;
    const t = +e.target.value / 100;
    const d = sl.minDistance * Math.pow(sl.maxDistance / sl.minDistance, t);
    zoomTo(d);
  });

  $('modelStudioDone')?.addEventListener('click', () => closeModelStudio(true));
  $('modelPaintTools')?.addEventListener('click', (e) => {
    const t = e.target.closest?.('[data-tool]')?.dataset.tool;
    if (t) { S.tool = t; syncPaintUi(); }
    if (e.target.id === 'modelPaintUndo') paintUndo();
    if (e.target.id === 'modelPaintRedo') paintRedo();
  });
  $('modelColorBtn')?.addEventListener('click', (e) => {
    openColorPicker(e.currentTarget, {
      color: S.color,
      onChange: (hex, opts) => {
        const n = normalizeHex(hex); if (!n) return;
        S.color = n;
        syncPaintUi();
        if (opts?.commit) rememberColor(n);
      },
    });
  });
  $('modelBrushRadius')?.addEventListener('input', (e) => { S.radius = +e.target.value; syncPaintUi(); });
  $('modelBrushFalloff')?.addEventListener('input', (e) => { S.falloff = +e.target.value; });
  $('modelStudioBar')?.addEventListener('click', (e) => {
    const tab = e.target.closest?.('[data-studio]')?.dataset.studio;
    if (tab) setTab(tab);
  });
  $('armorAddPlate')?.addEventListener('click', () => commitDraftPlate());
  $('armorClearDraft')?.addEventListener('click', () => { S.draftPts = []; rebuildOverlays(); syncArmorUi(); });
  $('armorPlateList')?.addEventListener('click', (e) => {
    const id = e.target.dataset.del;
    if (id) deletePlate(id);
  });
  $('armorHeatmap')?.addEventListener('change', (e) => { S.heatmap = !!e.target.checked; rebuildOverlays(); });
  $('armorRicochet')?.addEventListener('change', (e) => {
    if (!S.rec) return;
    normalizeArmor(S.rec.obj.data).ricochetDeg = Math.max(45, Math.min(85, +e.target.value || DEFAULT_RICOCHET));
    markDirty('armor');
    updateReadout(null);
  });
}

function worldCenter(rec) {
  rec.root.updateMatrixWorld(true);
  const box = rec.local.clone().applyMatrix4(rec.root.matrixWorld);
  return box.getCenter(new THREE.Vector3());
}

export async function openModelStudio(rec, { tab } = {}) {
  if (!rec || rec.obj.type !== 'model') return null;
  if (rec.modelReady) await rec.modelReady.catch(() => {});
  if (app.mode === 'model' && S.rec === rec) {
    if (tab) setTab(tab);
    return rec;
  }
  if (app.mode === 'model') closeModelStudio(true);
  S.prevMode = app.mode === 'build' ? 'build' : 'walk';
  if (app.mode === 'build') exitBuild();
  document.exitPointerLock?.();
  S.rec = rec;
  S.tab = tab || 'paint';
  S.tool = 'brush';
  S.undo = []; S.redo = [];
  S.draftPts = [];
  S.hoverPlate = null;
  S.painting = false;
  normalizeArmor(rec.obj.data);

  S.savedCam = {
    pos: app.camera.position.clone(),
    quat: app.camera.quaternion.clone(),
    up: app.camera.up.clone(),
  };
  // Dim everything else so the model is the subject.
  S.savedVis = new Map();
  for (const r of app.objects.values()) {
    S.savedVis.set(r.root, r.root.visible);
    r.root.visible = r === rec;
  }
  for (const rr of app.roomRuntime.values()) {
    S.savedVis.set(rr.group, rr.group.visible);
    rr.group.visible = true; // keep the floor as a ground reference
  }

  app.mode = 'model';
  const c = worldCenter(rec);
  const size = rec.obj.data.size || { w: 0.2, h: 0.2, d: 0.2 };
  const radius = Math.max(size.w, size.h, size.d) * 1.6 + 0.4;
  app.camera.position.set(c.x + radius * 0.7, c.y + radius * 0.45, c.z + radius * 0.7);
  app.camera.up.set(0, 1, 0);
  app.camera.lookAt(c);
  S.controls = new OrbitControls(app.camera, app.renderer.domElement);
  S.controls.target.copy(c);
  S.controls.enableDamping = true;
  S.controls.dampingFactor = 0.14;
  S.controls.enablePan = true;
  S.controls.enableZoom = true;
  S.controls.zoomToCursor = true;
  S.controls.mouseButtons = { LEFT: -1, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
  S.controls.touches = { ONE: -1, TWO: THREE.TOUCH.DOLLY_ROTATE };
  S.controls.minDistance = 0.15;
  S.controls.maxDistance = Math.max(8, radius * 8);
  S.controls.addEventListener('change', () => {
    if (S.heatmap) rebuildOverlays();
    syncZoomUi();
    requestRender();
  });
  S.controls.update();
  S.homeView = {
    pos: app.camera.position.clone(),
    target: c.clone(),
    up: app.camera.up.clone(),
  };
  S.spaceHeld = false;
  S.altHeld = false;
  S.orbitMod = false;
  S.controls.saveState();
  syncZoomUi();

  S.overlays.name = 'armorOverlays';
  rec.root.add(S.overlays);
  rebuildOverlays();

  const title = $('modelStudioTitle');
  if (title) title.textContent = rec.obj.title || 'Model';
  show('modelStudio', true);
  ['crosshair', 'tooltip', 'carryHint', 'startOverlay'].forEach((id) => show(id, false));
  setTab(S.tab);
  syncPaintUi();
  requestRender();
  return rec;
}

export function closeModelStudio(save = true) {
  if (app.mode !== 'model' && !S.rec) return;
  if (save && S.rec) {
    if (S.tab === 'paint' || S.rec.obj.data.paint) savePaint(true);
  }
  S.controls?.dispose(); S.controls = null;
  S.spaceHeld = false; S.altHeld = false; S.orbitMod = false; S.homeView = null;
  if (S.overlays.parent) S.overlays.parent.remove(S.overlays);
  while (S.overlays.children.length) {
    const ch = S.overlays.children[0];
    S.overlays.remove(ch);
    ch.geometry?.dispose?.(); ch.material?.dispose?.();
  }
  if (S.rec) fillArmorGroup(S.rec.armorGroup, S.rec);
  if (S.savedVis) {
    for (const [obj, vis] of S.savedVis) obj.visible = vis;
    S.savedVis = null;
  }
  if (S.savedCam) {
    app.camera.position.copy(S.savedCam.pos);
    app.camera.quaternion.copy(S.savedCam.quat);
    app.camera.up.copy(S.savedCam.up);
    S.savedCam = null;
  }
  syncCamera();
  show('modelStudio', false);
  show('modelArmorReadout', false);
  const rec = S.rec;
  S.rec = null;
  S.draftPts = [];
  app.mode = 'walk';
  app._tipFor = null;
  app.ui.resumeWalk();
  requestRender();
  return rec;
}

export function updateModelStudio() { S.controls?.update(); }

export function modelStudioKey(e) {
  if (app.mode !== 'model') return false;
  if (e.key === 'Escape') { e.preventDefault(); closeModelStudio(true); return true; }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.shiftKey) { e.preventDefault(); paintUndo(); return true; }
  if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey))) { e.preventDefault(); paintRedo(); return true; }
  if (e.code === 'KeyB') { S.tool = 'brush'; syncPaintUi(); return true; }
  if (e.code === 'KeyE' && S.tab === 'paint') { S.tool = 'eraser'; syncPaintUi(); return true; }
  if (e.key === 'Enter' && S.tab === 'armor') { commitDraftPlate(); return true; }
  return false;
}

export function studioState() {
  return {
    open: app.mode === 'model',
    id: S.rec?.obj.id || null,
    tab: S.tab,
    tool: S.tool,
    color: S.color,
    radius: S.radius,
    draft: S.draftPts.length,
    plates: S.rec?.obj.data.armor?.plates?.length || 0,
    heatmap: S.heatmap,
    canUndo: S.undo.length > 0,
    canRedo: S.redo.length > 0,
  };
}

/** Test helper: paint a world-space (or client) stroke without a pointer event. */
export function paintAt(clientX, clientY) {
  const h = hitModel({ clientX, clientY });
  if (!h) return 0;
  pushUndo();
  const n = paintAtWorld(h.point, { erase: S.tool === 'eraser' });
  savePaint(true);
  return n;
}

/** Test helper: add a local-space point to the draft plate. */
export function addArmorPointLocal(xyz) {
  S.draftPts.push(new THREE.Vector3().fromArray(xyz));
  rebuildOverlays();
  syncArmorUi();
  return S.draftPts.length;
}

export function commitArmorPlate(opts = {}) {
  if (opts.name && $('armorPlateName')) $('armorPlateName').value = opts.name;
  if (opts.thickness && $('armorThickness')) $('armorThickness').value = String(opts.thickness);
  if (opts.color && $('armorPlateColor')) $('armorPlateColor').value = opts.color;
  return commitDraftPlate();
}

export function fillPaint(hex) {
  const rec = S.rec; const mesh = meshOf(rec); if (!mesh) return 0;
  const col = mesh.geometry.getAttribute('color'); if (!col) return 0;
  pushUndo();
  const c = new THREE.Color(normalizeHex(hex) || hex || '#c41e3a');
  for (let i = 0; i < col.count; i++) col.setXYZ(i, c.r, c.g, c.b);
  col.needsUpdate = true;
  savePaint(true);
  requestRender();
  return col.count;
}

export function paintWorld(x, y, z) {
  if (!S.rec) return 0;
  pushUndo();
  const n = paintAtWorld(new THREE.Vector3(x, y, z), { erase: S.tool === 'eraser' });
  savePaint(true);
  return n;
}


function typingTarget(el) {
  const tag = el?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!el?.isContentEditable;
}

function onOrbitModDown(e) {
  if (app.mode !== 'model') return;
  if (typingTarget(e.target)) return;
  if (e.code === 'Space' || e.code === 'AltLeft' || e.code === 'AltRight') {
    if (e.code === 'Space') S.spaceHeld = true;
    if (e.code === 'AltLeft' || e.code === 'AltRight') S.altHeld = true;
    e.preventDefault();
    syncOrbitModifier();
  }
}
function onOrbitModUp(e) {
  if (e.code === 'Space') S.spaceHeld = false;
  if (e.code === 'AltLeft' || e.code === 'AltRight') S.altHeld = false;
  if (app.mode === 'model') syncOrbitModifier();
}

function syncOrbitModifier() {
  if (!S.controls) return;
  const mod = !!(S.spaceHeld || S.altHeld);
  S.orbitMod = mod;
  if (S.painting) {
    S.controls.mouseButtons.LEFT = -1;
    S.controls.enabled = false;
    return;
  }
  S.controls.mouseButtons.LEFT = mod ? THREE.MOUSE.ROTATE : -1;
  S.controls.enabled = true;
}

function currentDistance() {
  if (!S.controls) return 1;
  return app.camera.position.distanceTo(S.controls.target);
}

function syncZoomUi() {
  const sl = $('modelZoomSlider');
  if (!sl || !S.controls) return;
  const d = currentDistance();
  const a = Math.log(Math.max(S.controls.minDistance, d) / S.controls.minDistance);
  const b = Math.log(S.controls.maxDistance / S.controls.minDistance);
  sl.value = String(Math.round(100 * (b <= 0 ? 0 : a / b)));
}

function applyViewSnap() {
  if (!S.controls) return;
  const damped = S.controls.enableDamping;
  S.controls.enableDamping = false;
  S.controls.update();
  S.controls.enableDamping = damped;
}

export function orbitBy(azDeg, polDeg = 0) {
  if (!S.controls) return null;
  const t = S.controls.target;
  const offset = app.camera.position.clone().sub(t);
  const sph = new THREE.Spherical().setFromVector3(offset);
  sph.theta += (azDeg * Math.PI) / 180;
  sph.phi = THREE.MathUtils.clamp(sph.phi + (polDeg * Math.PI) / 180, 0.08, Math.PI - 0.08);
  sph.makeSafe();
  app.camera.position.copy(t).add(new THREE.Vector3().setFromSpherical(sph));
  app.camera.lookAt(t);
  applyViewSnap();
  syncZoomUi();
  requestRender();
  return viewState();
}

export function zoomTo(distance) {
  if (!S.controls) return null;
  const t = S.controls.target;
  const dir = app.camera.position.clone().sub(t);
  if (dir.lengthSq() < 1e-8) dir.set(1, 0.4, 1);
  dir.normalize();
  const d = THREE.MathUtils.clamp(distance, S.controls.minDistance, S.controls.maxDistance);
  app.camera.position.copy(t).addScaledVector(dir, d);
  applyViewSnap();
  syncZoomUi();
  requestRender();
  return viewState();
}

export function zoomBy(factor) {
  return zoomTo(currentDistance() * factor);
}

export function resetView() {
  if (!S.controls) return null;
  if (typeof S.controls.reset === 'function') S.controls.reset();
  else if (S.homeView) {
    app.camera.position.copy(S.homeView.pos);
    app.camera.up.copy(S.homeView.up);
    S.controls.target.copy(S.homeView.target);
    app.camera.lookAt(S.controls.target);
    applyViewSnap();
  }
  syncZoomUi();
  requestRender();
  return viewState();
}

export function viewState() {
  if (!S.controls) return null;
  return {
    distance: currentDistance(),
    target: S.controls.target.toArray(),
    position: app.camera.position.toArray(),
  };
}

export const modelStudioApi = {
  open: (recOrId, opts) => openModelStudio(typeof recOrId === 'string' ? app.objects.get(recOrId) : recOrId, opts),
  close: closeModelStudio,
  state: studioState,
  paintAt,
  paintWorld,
  fillColor: fillPaint,
  undo: paintUndo,
  redo: paintRedo,
  setTool: (t) => { S.tool = t; syncPaintUi(); },
  setColor: (c) => { S.color = normalizeHex(c) || S.color; syncPaintUi(); },
  setRadius: (r) => { S.radius = r; syncPaintUi(); },
  setTab,
  addArmorPointLocal,
  commitArmorPlate,
  rebuildOverlays,
  orbitBy,
  zoomBy,
  zoomTo,
  resetView,
  viewState,
};
