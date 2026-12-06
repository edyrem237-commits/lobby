// Build-mode snapping: a position grid + rotation increment, and surface/edge
// snap (sit on floors and tabletops, flush to walls, align AABB edges).
import * as THREE from 'three';
import { app, markDirty, requestRender } from '../state.js';
import { roomWalls, roomSurfaces } from '../world/world.js';
import { WALL_T, roomAt } from '../world/rooms.js';
import { toast } from './dom.js';

const FLY_KINDS = new Set(['ceilingLight', 'stringLights', 'wallSconce']);
const tmpBox = new THREE.Box3();
const down = new THREE.Vector3(0, -1, 0);

export function buildSettings() {
  const s = app.doc?.settings;
  if (!s) return { grid: true, gridSize: 0.25, rotateStep: 15, surface: true, surfaceThreshold: 0.15 };
  if (!s.build) s.build = { grid: s.snap !== false, gridSize: 0.25, rotateStep: 15, surface: true, surfaceThreshold: 0.15 };
  if (s.build.gridSize == null || s.build.gridSize <= 0) s.build.gridSize = 0.25;
  if (s.build.rotateStep == null) s.build.rotateStep = 15;
  if (s.build.surfaceThreshold == null) s.build.surfaceThreshold = 0.15;
  return s.build;
}

export function setBuildSnap(partial = {}) {
  const b = buildSettings();
  Object.assign(b, partial);
  if (app.doc?.settings) app.doc.settings.snap = !!b.grid;
  markDirty('settings');
  syncGridVisual();
  requestRender();
  return b;
}

export function toggleGridSnap() {
  const b = setBuildSnap({ grid: !buildSettings().grid });
  toast(b.grid ? `Grid snap on (${b.gridSize} m)` : 'Grid snap off');
  return b.grid;
}

export function toggleSurfaceSnap() {
  const b = setBuildSnap({ surface: !buildSettings().surface });
  toast(b.surface ? 'Surface snap on' : 'Surface snap off');
  return b.surface;
}

export function worldAABB(rec, pos) {
  const p0 = rec.root.position;
  if (pos) rec.root.position.set(pos.x, pos.y, pos.z);
  rec.root.updateMatrixWorld(true);
  tmpBox.copy(rec.local).applyMatrix4(rec.root.matrixWorld);
  const out = tmpBox.clone();
  if (pos) { rec.root.position.copy(p0); rec.root.updateMatrixWorld(true); }
  return out;
}

function skipSit(rec) {
  if (!rec) return true;
  const o = rec.obj;
  if (o.type === 'furniture' && FLY_KINDS.has(o.data.kind)) return true;
  if (o.type === 'pinboard') return true;
  if (o.type === 'whiteboard' && o.data.mount === 'wall') return true;
  return false;
}

function hitList(exclude) {
  const arr = [];
  for (const rec of app.objects.values()) {
    if (exclude.has(rec.obj.id)) continue;
    for (const m of rec.hit) arr.push(m);
  }
  return arr.concat(roomSurfaces(), roomWalls());
}

function worldNormal(hit) {
  const n = hit.face.normal.clone();
  return n.transformDirection(hit.object.matrixWorld).normalize();
}

/** Sit the record's bounding-box bottom on the first upward-facing surface under (x, z). */
function sitY(rec, x, y, z, exclude) {
  if (skipSit(rec)) return y;
  const origin = new THREE.Vector3(x, Math.max(y, 0) + 6, z);
  const ray = new THREE.Raycaster(origin, down, 0, 20);
  const hits = ray.intersectObjects(hitList(exclude), false).filter((h) => h.object.visible && !h.object.userData.ceiling);
  const h = hits.find((h) => worldNormal(h).y > 0.6);
  if (!h) return y;
  const box = worldAABB(rec, { x, y, z });
  return y + (h.point.y + 0.0025 - box.min.y);
}

function wallPlanes(rec) {
  const room = roomAt(app.doc.rooms, rec.root.position.x, rec.root.position.z)
    || app.doc.rooms.find((r) => r.id === rec.obj.roomId)
    || app.doc.rooms.find((r) => r.id === app.currentRoomId);
  if (!room) return [];
  const L = room.layout, t = WALL_T;
  const minX = L.x - L.width / 2, maxX = L.x + L.width / 2, minZ = L.z - L.depth / 2, maxZ = L.z + L.depth / 2;
  return [
    { axis: 'x', inner: minX + t, kind: 'min' },
    { axis: 'x', inner: maxX - t, kind: 'max' },
    { axis: 'z', inner: minZ + t, kind: 'min' },
    { axis: 'z', inner: maxZ - t, kind: 'max' },
  ];
}

/**
 * Apply grid and/or surface snap to a proposed world position.
 * Returns { x, y, z, grid, surface, kind } where kind is 'edge' | 'wall' | 'sit' | 'grid' | null.
 * When an edge or wall snap fires, the position grid is skipped so faces can meet off-grid.
 */
export function snapPosition(rec, x, y, z, { grid, surface, excludeIds, bypass } = {}) {
  const b = buildSettings();
  const useGrid = grid ?? b.grid;
  const useSurf = surface ?? b.surface;
  if (bypass || (!useGrid && !useSurf)) return { x, y, z, grid: false, surface: false, kind: null };
  const exclude = new Set(excludeIds || []);
  exclude.add(rec.obj.id);
  let kind = null;
  let info = null;
  if (useSurf) {
    y = sitY(rec, x, y, z, exclude);
    kind = 'sit';
    const thresh = b.surfaceThreshold;
    const box = worldAABB(rec, { x, y, z });
    let best = thresh + 1e-9, dx = 0, dz = 0, what = null, plane = null;
    const consider = (axis, delta, tag, meta) => {
      const ad = Math.abs(delta);
      if (ad <= thresh && ad < best) { best = ad; what = tag; plane = meta; if (axis === 'x') { dx = delta; dz = 0; } else { dz = delta; dx = 0; } }
    };
    for (const w of wallPlanes(rec)) {
      if (w.kind === 'min') consider(w.axis, w.inner - box.min[w.axis], 'wall', w);
      else consider(w.axis, w.inner - box.max[w.axis], 'wall', w);
    }
    for (const other of app.objects.values()) {
      if (exclude.has(other.obj.id)) continue;
      if (other.obj.type === 'paper' || other.obj.type === 'image' || other.obj.type === 'flashcards' || other.obj.type === 'notebook') continue;
      const ob = worldAABB(other);
      consider('x', ob.min.x - box.min.x, 'edge', { other, axis: 'x', how: 'min-min' });
      consider('x', ob.max.x - box.max.x, 'edge', { other, axis: 'x', how: 'max-max' });
      consider('x', ob.min.x - box.max.x, 'edge', { other, axis: 'x', how: 'flush-max' });
      consider('x', ob.max.x - box.min.x, 'edge', { other, axis: 'x', how: 'flush-min' });
      consider('z', ob.min.z - box.min.z, 'edge', { other, axis: 'z', how: 'min-min' });
      consider('z', ob.max.z - box.max.z, 'edge', { other, axis: 'z', how: 'max-max' });
      consider('z', ob.min.z - box.max.z, 'edge', { other, axis: 'z', how: 'flush-max' });
      consider('z', ob.max.z - box.min.z, 'edge', { other, axis: 'z', how: 'flush-min' });
    }
    if (what) {
      x += dx; z += dz;
      kind = what;
      info = plane;
      y = sitY(rec, x, y, z, exclude);
    }
  }
  if (useGrid && kind !== 'edge' && kind !== 'wall') {
    const g = b.gridSize;
    x = Math.round(x / g) * g;
    z = Math.round(z / g) * g;
    if (useSurf) y = sitY(rec, x, y, z, exclude);
    kind = kind || 'grid';
  }
  return { x, y, z, grid: useGrid, surface: useSurf, kind, info };
}

export function snapYaw(rad, { bypass } = {}) {
  const b = buildSettings();
  if (bypass || !b.grid) return rad;
  const step = (b.rotateStep || 15) * Math.PI / 180;
  if (step <= 0) return rad;
  return Math.round(rad / step) * step;
}

// ---- visuals ----
let gridGroup = null;
let hintGroup = null;

function ensureGroups() {
  if (!app.scene) return;
  if (!gridGroup) { gridGroup = new THREE.Group(); gridGroup.name = 'buildSnapGrid'; app.scene.add(gridGroup); }
  if (!hintGroup) { hintGroup = new THREE.Group(); hintGroup.name = 'buildSnapHint'; app.scene.add(hintGroup); }
}

function clearGroup(g) {
  if (!g) return;
  while (g.children.length) {
    const c = g.children[0];
    g.remove(c);
    c.geometry?.dispose?.();
    c.material?.dispose?.();
  }
}

export function syncGridVisual() {
  ensureGroups();
  if (!gridGroup) return;
  clearGroup(gridGroup);
  if (app.mode !== 'build' || !buildSettings().grid) return;
  const room = app.doc.rooms.find((r) => r.id === app.currentRoomId) || app.doc.rooms[0];
  if (!room) return;
  const L = room.layout, g = buildSettings().gridSize;
  const minX = L.x - L.width / 2, maxX = L.x + L.width / 2, minZ = L.z - L.depth / 2, maxZ = L.z + L.depth / 2;
  const y = 0.012;
  const pts = [];
  const startX = Math.ceil(minX / g) * g, startZ = Math.ceil(minZ / g) * g;
  for (let x = startX; x <= maxX + 1e-9; x = Math.round((x + g) / g) * g) {
    pts.push(x, y, minZ, x, y, maxZ);
  }
  for (let z = startZ; z <= maxZ + 1e-9; z = Math.round((z + g) / g) * g) {
    pts.push(minX, y, z, maxX, y, z);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  const line = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({
    color: 0x4fb3ff, transparent: true, opacity: 0.5, depthWrite: false,
  }));
  line.renderOrder = 2;
  gridGroup.add(line);
}

export function clearSnapHint() {
  if (hintGroup) clearGroup(hintGroup);
}

/** Draw a short highlight when a surface/edge snap is active during a drag. */
export function showSnapHint(rec, result) {
  ensureGroups();
  clearGroup(hintGroup);
  if (!result || !rec || app.mode !== 'build') return;
  if (result.kind !== 'edge' && result.kind !== 'wall' && result.kind !== 'sit') return;
  const box = worldAABB(rec, { x: result.x, y: result.y, z: result.z });
  const helper = new THREE.Box3Helper(box, result.kind === 'sit' ? 0x86efac : 0xfde047);
  helper.material.depthTest = false;
  helper.renderOrder = 997;
  hintGroup.add(helper);
}

export function disposeSnapVisuals() {
  clearSnapHint();
  if (gridGroup) { clearGroup(gridGroup); gridGroup.parent?.remove(gridGroup); gridGroup = null; }
  if (hintGroup) { clearGroup(hintGroup); hintGroup.parent?.remove(hintGroup); hintGroup = null; }
}

export const snapApi = {
  settings: buildSettings,
  set: setBuildSnap,
  toggleGrid: toggleGridSnap,
  toggleSurface: toggleSurfaceSnap,
  position: snapPosition,
  yaw: snapYaw,
};
