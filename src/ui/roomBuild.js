// Build-mode room tools: create (drag or W×D×H), resize, move, delete + undo,
// doorways snapped to shared walls, windows, per-room colors, and an orthographic plan view.
import * as THREE from 'three';
import { app, markDirty, canEdit, requestRender } from '../state.js';
import { $, toast } from './dom.js';
import { player, updateRoom } from '../player.js';
import { storeTransform } from '../world/objects.js';
import { rebuildRoom, rebuildColliders, captureRoomsSnapshot } from '../world/world.js';
import { invalidatePortals } from '../world/culling.js';
import {
  roomAt, roomBounds, sharedWall, oppositeWall, offsetFromWorld, wallCenter,
  makeRoomId, defaultLayout, MIN_ROOM, WALL_T,
  makeOpeningId, openingSpan, spansOverlap, openingOverlapsExisting, findNeighborAt, alongOnShare,
} from '../world/rooms.js';
import { pushRoomsOp } from './worldHistory.js';
import { buildSettings } from './snap.js';
import { parseLength, nowISO } from '../util.js';
import { normalizeRoom } from '../save/schema.js';

const S = {
  tool: 'select', // select | create | door | window
  selectedId: null,
  drag: null,
  handles: null,
  rubber: null,
  plan: false,
  planCam: null,
  planSize: 18,
  saved: null,
  hooks: {},
  labels: null,
};

export const isPlanView = () => S.plan;
export const roomTool = () => S.tool;
export const selectedRoomId = () => S.selectedId;

export function initRoomBuild(hooks = {}) {
  S.hooks = hooks;
  if (!document.getElementById('roomPlanLabels')) {
    const d = document.createElement('div');
    d.id = 'roomPlanLabels';
    d.className = 'hidden';
    document.getElementById('app')?.appendChild(d);
    S.labels = d;
  } else S.labels = document.getElementById('roomPlanLabels');
}

export function setRoomTool(tool) {
  S.tool = tool || 'select';
  if (S.tool !== 'select') S.hooks.selectObjects?.([]);
  const hint = $('buildHint');
  const msg = {
    select: 'Build mode · click a floor to select a room · drag edges to resize · drag floor to move',
    create: 'Drag a rectangle on the floor to create a room, or use W × D × H in the panel',
    door: 'Click a shared wall to cut a doorway (snaps to the overlap)',
    window: 'Click a wall to add a window',
  }[S.tool];
  if (hint && msg) hint.textContent = msg;
  requestRender();
}

export function selectRoom(id, { render = true } = {}) {
  S.selectedId = id || null;
  rebuildHandles();
  if (render) S.hooks.renderPanel?.();
  requestRender();
}

function selectedRoom() {
  return app.doc.rooms.find((r) => r.id === S.selectedId) || null;
}

function snapAxis(v) {
  const b = buildSettings();
  if (!b.grid) return v;
  const s = b.gridSize || 0.25;
  return Math.round(v / s) * s;
}

function withUndo(label, fn) {
  if (!canEdit(toast)) return null;
  const before = captureRoomsSnapshot();
  const result = fn();
  const after = captureRoomsSnapshot();
  pushRoomsOp(label, before, after);
  markDirty('rooms');
  requestRender();
  S.hooks.renderPanel?.();
  app.ui?.refreshRoomName?.();
  return result;
}

export function createRoom(opts = {}) {
  return withUndo('create room', () => {
    const rooms = app.doc.rooms;
    let x = opts.x, z = opts.z;
    const width = Math.max(MIN_ROOM, +opts.width || 5);
    const depth = Math.max(MIN_ROOM, +opts.depth || 5);
    const height = Math.max(2.2, +opts.height || 3);
    if (!Number.isFinite(x) || !Number.isFinite(z)) {
      // Household-planner style: place to the right of the rightmost room, sharing a wall.
      let maxX = 0;
      for (const r of rooms) maxX = Math.max(maxX, r.layout.x + r.layout.width / 2);
      x = maxX + width / 2;
      z = rooms[0]?.layout.z ?? 0;
    }
    const n = rooms.filter((r) => /^Room( \d+)?$/.test(r.name) || r.name.startsWith('Room ')).length + rooms.length;
    const room = normalizeRoom({
      id: opts.id || makeRoomId(),
      name: opts.name || nextRoomName(),
      layout: defaultLayout({ x, z, width, depth, height }),
      ambient: { level: 0.6, color: '#ffffff' },
      createdAt: nowISO(),
    });
    if (opts.floorColor) room.layout.floorColor = opts.floorColor;
    if (opts.wallColor) room.layout.wallColor = opts.wallColor;
    if (opts.ceilingColor) room.layout.ceilingColor = opts.ceilingColor;
    rooms.push(room);
    rebuildRoom(room);
    app.currentRoomId = room.id;
    selectRoom(room.id, { render: false });
    return room;
  });
}

function nextRoomName() {
  let n = 1;
  while (app.doc.rooms.some((r) => r.name === `Room ${n}`)) n++;
  return `Room ${n}`;
}

export function resizeRoom(id, patch = {}) {
  const room = app.doc.rooms.find((r) => r.id === id);
  if (!room) return null;
  return withUndo('resize room', () => {
    const L = room.layout;
    if (patch.width != null) L.width = Math.max(MIN_ROOM, +patch.width);
    if (patch.depth != null) L.depth = Math.max(MIN_ROOM, +patch.depth);
    if (patch.height != null) L.height = Math.max(2.2, +patch.height);
    if (patch.x != null) L.x = +patch.x;
    if (patch.z != null) L.z = +patch.z;
    rebuildRoom(room);
    rebuildHandles();
    return room;
  });
}

export function moveRoom(id, dx, dz) {
  const room = app.doc.rooms.find((r) => r.id === id);
  if (!room) return null;
  return withUndo('move room', () => {
    applyMove(room, dx, dz);
    return room;
  });
}

function applyMove(room, dx, dz) {
  room.layout.x += dx;
  room.layout.z += dz;
  for (const obj of app.doc.objects) {
    if (obj.roomId !== room.id) continue;
    obj.transform.position[0] += dx;
    obj.transform.position[2] += dz;
    const rec = app.objects.get(obj.id);
    if (rec) {
      rec.root.position.set(obj.transform.position[0], obj.transform.position[1], obj.transform.position[2]);
      rec.root.updateMatrixWorld(true);
      storeTransform(rec);
    }
  }
  rebuildRoom(room);
  rebuildHandles();
}

export function deleteRoom(id) {
  if (app.doc.rooms.length <= 1) { toast('The last room cannot be deleted'); return false; }
  const room = app.doc.rooms.find((r) => r.id === id);
  if (!room) return false;
  return withUndo('delete room', () => {
    const remain = app.doc.rooms.filter((r) => r.id !== room.id);
    const nearest = remain.slice().sort((a, b) => {
      const da = (a.layout.x - room.layout.x) ** 2 + (a.layout.z - room.layout.z) ** 2;
      const db = (b.layout.x - room.layout.x) ** 2 + (b.layout.z - room.layout.z) ** 2;
      return da - db;
    })[0];
    for (const obj of app.doc.objects) {
      if (obj.roomId === room.id) {
        obj.roomId = nearest.id;
        const rec = app.objects.get(obj.id);
        if (rec) rec.obj.roomId = nearest.id;
      }
    }
    // Drop only the openings on a neighbour that actually faced this room's shared segment
    // (a hallway may have several doors on the same wall to other rooms).
    for (const other of remain) {
      const share = sharedWall(room, other);
      if (!share) continue;
      const keep = (list) => (list || []).filter((o) => {
        if (o.wall !== share.wallB) return true;
        return !alongOnShare(share, wallCenter(other, o.wall) + (o.offset || 0));
      });
      other.layout.doors = keep(other.layout.doors);
      other.layout.windows = keep(other.layout.windows);
      rebuildRoom(other);
    }
    app.doc.rooms = remain;
    const rr = app.roomRuntime.get(room.id);
    if (rr) {
      app.scene.remove(rr.group);
      app.roomRuntime.delete(room.id);
    }
    if (app.currentRoomId === room.id) app.currentRoomId = nearest.id;
    if (S.selectedId === room.id) S.selectedId = nearest.id;
    rebuildColliders();
    invalidatePortals();
    rebuildHandles();
    return true;
  });
}

function resolveShared({ aId, bId, wall, worldAlong }) {
  const a = app.doc.rooms.find((r) => r.id === aId);
  if (!a) return null;
  const rooms = app.doc.rooms;
  if (bId) {
    const other = rooms.find((r) => r.id === bId);
    const share = other ? sharedWall(a, other) : null;
    if (!other || !share) return null;
    if (wall && share.wallA !== wall) return null;
    return { a, other, share };
  }
  if (wall && Number.isFinite(worldAlong)) {
    const hit = findNeighborAt(a, wall, worldAlong, rooms);
    if (hit) return { a, other: hit.other, share: hit.share };
  }
  if (wall) {
    // Fall back to the unique neighbour on that wall, if there is only one.
    const hits = [];
    for (const r of rooms) {
      if (r.id === a.id) continue;
      const s = sharedWall(a, r);
      if (s && s.wallA === wall) hits.push({ other: r, share: s });
    }
    if (hits.length === 1) return { a, other: hits[0].other, share: hits[0].share };
  }
  return null;
}

export function addDoorway({ aId, bId, wall, width = 1.2, height = 2.3, worldAlong } = {}) {
  const resolved = resolveShared({ aId, bId, wall, worldAlong });
  if (!resolved) { toast('Doorways snap to a wall shared with another room'); return null; }
  const { a, other, share } = resolved;
  const w = Math.min(width, Math.max(0, share.overlap - 0.2));
  if (w < 0.7) { toast('The shared wall is too short for a doorway'); return null; }
  const mid = (share.start + share.end) / 2;
  const along = Number.isFinite(worldAlong)
    ? Math.min(share.end - w / 2, Math.max(share.start + w / 2, worldAlong))
    : mid;
  const da = { wall: share.wallA, offset: offsetFromWorld(a, share.wallA, along), width: w, height };
  const db = { wall: share.wallB, offset: offsetFromWorld(other, share.wallB, along), width: w, height };
  a.layout.doors = Array.isArray(a.layout.doors) ? a.layout.doors : [];
  other.layout.doors = Array.isArray(other.layout.doors) ? other.layout.doors : [];
  if (openingOverlapsExisting(a, da, a.layout.doors) || openingOverlapsExisting(other, db, other.layout.doors)) {
    toast('That doorway overlaps an existing opening');
    return null;
  }
  return withUndo('add doorway', () => {
    const pairId = makeOpeningId('dor');
    da.id = pairId; db.id = pairId;
    a.layout.doors.push(da);
    other.layout.doors.push(db);
    rebuildRoom(a); rebuildRoom(other);
    return { a: da, b: db, aId: a.id, bId: other.id, id: pairId };
  });
}

export function addWindow({ roomId, wall, offset = 0, width = 1.2, height = 1.2, sill = 0.9, mate = true, worldAlong } = {}) {
  const room = app.doc.rooms.find((r) => r.id === roomId);
  if (!room || !wall) { toast('Click a wall to place a window'); return null; }
  const along = Number.isFinite(worldAlong) ? worldAlong : wallCenter(room, wall) + offset;
  const win = { wall, offset: offsetFromWorld(room, wall, along), width, height, sill };
  room.layout.windows = Array.isArray(room.layout.windows) ? room.layout.windows : [];
  if (openingOverlapsExisting(room, win, room.layout.windows)) {
    toast('That window overlaps an existing opening');
    return null;
  }
  return withUndo('add window', () => {
    const pairId = makeOpeningId('win');
    win.id = pairId;
    room.layout.windows.push(win);
    rebuildRoom(room);
    if (mate) {
      const hit = findNeighborAt(room, wall, along, app.doc.rooms);
      if (hit) {
        const mateWin = {
          id: pairId,
          wall: hit.share.wallB,
          offset: offsetFromWorld(hit.other, hit.share.wallB, along),
          width, height, sill,
        };
        hit.other.layout.windows = Array.isArray(hit.other.layout.windows) ? hit.other.layout.windows : [];
        if (!openingOverlapsExisting(hit.other, mateWin, hit.other.layout.windows)) {
          hit.other.layout.windows.push(mateWin);
          rebuildRoom(hit.other);
        }
      }
    }
    return { window: win, roomId: room.id, id: pairId };
  });
}

function findOpening(room, list, { id, wall, offset }) {
  const arr = list || [];
  if (id) return arr.find((o) => o.id === id) || null;
  if (wall != null && Number.isFinite(offset)) {
    let best = null, bestD = Infinity;
    for (const o of arr) {
      if (o.wall !== wall) continue;
      const d = Math.abs((o.offset || 0) - offset);
      if (d < bestD) { bestD = d; best = o; }
    }
    return bestD < 0.2 ? best : null;
  }
  return null;
}

function removeMateOpening(room, opening, plural) {
  const along = wallCenter(room, opening.wall) + (opening.offset || 0);
  const hit = findNeighborAt(room, opening.wall, along, app.doc.rooms);
  if (!hit) return;
  const before = (hit.other.layout[plural] || []).length;
  hit.other.layout[plural] = (hit.other.layout[plural] || []).filter((o) => {
    if (opening.id && o.id === opening.id) return false;
    if (o.wall !== hit.share.wallB) return true;
    return !alongOnShare(hit.share, wallCenter(hit.other, o.wall) + (o.offset || 0))
      || !spansOverlap(openingSpan(room, opening), openingSpan(hit.other, o));
  });
  if (hit.other.layout[plural].length !== before) rebuildRoom(hit.other);
}

export function removeDoorway({ roomId, id, wall, offset } = {}) {
  const room = app.doc.rooms.find((r) => r.id === roomId);
  if (!room) return false;
  const door = findOpening(room, room.layout.doors, { id, wall, offset });
  if (!door) { toast('No doorway to delete'); return false; }
  return withUndo('delete doorway', () => {
    removeMateOpening(room, door, 'doors');
    room.layout.doors = (room.layout.doors || []).filter((d) => d !== door);
    rebuildRoom(room);
    return true;
  });
}

export function removeWindow({ roomId, id, wall, offset } = {}) {
  const room = app.doc.rooms.find((r) => r.id === roomId);
  if (!room) return false;
  const win = findOpening(room, room.layout.windows, { id, wall, offset });
  if (!win) { toast('No window to delete'); return false; }
  return withUndo('delete window', () => {
    removeMateOpening(room, win, 'windows');
    room.layout.windows = (room.layout.windows || []).filter((w) => w !== win);
    rebuildRoom(room);
    return true;
  });
}

export function setRoomColors(id, colors = {}) {
  const room = app.doc.rooms.find((r) => r.id === id);
  if (!room) return null;
  return withUndo('room colors', () => {
    if (colors.floor) room.layout.floorColor = colors.floor;
    if (colors.wall) room.layout.wallColor = colors.wall;
    if (colors.ceiling) room.layout.ceilingColor = colors.ceiling;
    rebuildRoom(room);
    return room;
  });
}

export function setRoomName(id, name) {
  const room = app.doc.rooms.find((r) => r.id === id);
  if (!room) return null;
  room.name = String(name || '').trim() || room.name;
  markDirty('room');
  app.ui?.refreshRoomName?.();
  requestRender();
  return room;
}

export function goToRoom(id) {
  const r = app.doc.rooms.find((x) => x.id === id);
  if (!r) return;
  app.currentRoomId = r.id;
  player.pos.set(r.layout.x, 0, r.layout.z + 1);
  updateRoom();
  const controls = S.hooks.getControls?.();
  if (S.plan && S.planCam) {
    S.planCam.position.set(r.layout.x, 40, r.layout.z);
    S.planCam.lookAt(r.layout.x, 0, r.layout.z);
    if (controls) { controls.target.set(r.layout.x, 0, r.layout.z); controls.update(); }
  } else if (controls) {
    controls.target.set(r.layout.x, 0, r.layout.z);
    app.camera.position.set(r.layout.x, 11, r.layout.z + 7.5);
    controls.update();
  }
  selectRoom(r.id);
}

// ---------- handles / rubber band ----------
function clearHandles() {
  if (S.handles) {
    app.scene.remove(S.handles);
    S.handles.traverse((m) => { m.geometry?.dispose?.(); m.material?.dispose?.(); });
    S.handles = null;
  }
}

function rebuildHandles() {
  clearHandles();
  const room = selectedRoom();
  if (!room || app.mode !== 'build') return;
  const L = room.layout;
  const g = new THREE.Group(); g.name = 'roomHandles';
  const mat = new THREE.MeshBasicMaterial({ color: '#4fb3ff', depthTest: false, transparent: true, opacity: 0.9 });
  const edge = (wall, x, y, z, sx, sy, sz) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat);
    m.position.set(x, y, z);
    m.userData = { roomHandle: wall, roomId: room.id };
    m.renderOrder = 10;
    g.add(m);
  };
  const t = 0.16, h = 0.12;
  edge('east',  L.x + L.width / 2, h, L.z, t, h, Math.max(0.6, L.depth * 0.35));
  edge('west',  L.x - L.width / 2, h, L.z, t, h, Math.max(0.6, L.depth * 0.35));
  edge('south', L.x, h, L.z + L.depth / 2, Math.max(0.6, L.width * 0.35), h, t);
  edge('north', L.x, h, L.z - L.depth / 2, Math.max(0.6, L.width * 0.35), h, t);
  app.scene.add(g);
  S.handles = g;
}

function ensureRubber() {
  if (S.rubber) return S.rubber;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(15), 3));
  const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: '#4fb3ff', depthTest: false }));
  line.frustumCulled = false;
  line.renderOrder = 11;
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.MeshBasicMaterial({ color: '#4fb3ff', transparent: true, opacity: 0.18, depthTest: false, side: THREE.DoubleSide }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.frustumCulled = false;
  const g = new THREE.Group();
  g.add(line, floor);
  g.visible = false;
  app.scene.add(g);
  S.rubber = { group: g, line, floor, geo };
  return S.rubber;
}

function updateRubber(x0, z0, x1, z1) {
  const r = ensureRubber();
  const minX = Math.min(x0, x1), maxX = Math.max(x0, x1), minZ = Math.min(z0, z1), maxZ = Math.max(z0, z1);
  const pts = [[minX, 0.04, minZ], [maxX, 0.04, minZ], [maxX, 0.04, maxZ], [minX, 0.04, maxZ], [minX, 0.04, minZ]];
  const pos = r.geo.attributes.position.array;
  pts.forEach((p, i) => { pos[i * 3] = p[0]; pos[i * 3 + 1] = p[1]; pos[i * 3 + 2] = p[2]; });
  r.geo.attributes.position.needsUpdate = true;
  r.floor.position.set((minX + maxX) / 2, 0.02, (minZ + maxZ) / 2);
  r.floor.scale.set(Math.max(0.05, maxX - minX), Math.max(0.05, maxZ - minZ), 1);
  r.group.visible = true;
}

function hideRubber() { if (S.rubber) S.rubber.group.visible = false; }

export function disposeRoomBuild() {
  clearHandles();
  if (S.rubber) {
    app.scene.remove(S.rubber.group);
    S.rubber.line.geometry.dispose(); S.rubber.line.material.dispose();
    S.rubber.floor.geometry.dispose(); S.rubber.floor.material.dispose();
    S.rubber = null;
  }
  exitPlanView();
}

// ---------- plan view ----------
export function enterPlanView() {
  if (S.plan) return;
  const controls = S.hooks.getControls?.();
  const cam = app.camera;
  S.saved = {
    camera: cam,
    target: controls?.target.clone() || new THREE.Vector3(),
    position: cam.position.clone(),
    quaternion: cam.quaternion.clone(),
    up: cam.up.clone(),
  };
  const mid = roomCentroid();
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  S.planSize = planFitSize();
  const half = S.planSize;
  S.planCam = new THREE.OrthographicCamera(-half * aspect, half * aspect, half, -half, 0.1, 200);
  S.planCam.up.set(0, 0, -1);
  S.planCam.position.set(mid.x, 40, mid.z);
  S.planCam.lookAt(mid.x, 0, mid.z);
  S.planCam.updateProjectionMatrix();
  app.camera = S.planCam;
  app._planView = true;
  S.plan = true;
  if (controls) {
    controls.object = S.planCam;
    controls.target.set(mid.x, 0, mid.z);
    controls.enableRotate = false;
    controls.update();
  }
  S.labels?.classList.remove('hidden');
  updatePlanLabels();
  requestRender();
}

export function exitPlanView() {
  if (!S.plan) return;
  const controls = S.hooks.getControls?.();
  if (S.saved?.camera) {
    app.camera = S.saved.camera;
    app.camera.position.copy(S.saved.position);
    app.camera.quaternion.copy(S.saved.quaternion);
    app.camera.up.copy(S.saved.up);
    app.camera.updateProjectionMatrix();
    if (controls) {
      controls.object = S.saved.camera;
      controls.target.copy(S.saved.target);
      controls.enableRotate = true;
      controls.update();
    }
  }
  S.plan = false;
  app._planView = false;
  S.planCam = null;
  S.saved = null;
  S.labels?.classList.add('hidden');
  if (S.labels) S.labels.innerHTML = '';
  requestRender();
}

export function togglePlanView() { if (S.plan) exitPlanView(); else enterPlanView(); }

export function resizePlanCamera() {
  if (!S.plan || !S.planCam) return;
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  const half = S.planSize || 18;
  S.planCam.left = -half * aspect;
  S.planCam.right = half * aspect;
  S.planCam.top = half;
  S.planCam.bottom = -half;
  S.planCam.updateProjectionMatrix();
  updatePlanLabels();
}

function roomCentroid() {
  const rooms = app.doc?.rooms || [];
  if (!rooms.length) return { x: 0, z: 0 };
  let x = 0, z = 0;
  for (const r of rooms) { x += r.layout.x; z += r.layout.z; }
  return { x: x / rooms.length, z: z / rooms.length };
}

function planFitSize() {
  const rooms = app.doc?.rooms || [];
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const r of rooms) {
    const b = roomBounds(r.layout);
    minX = Math.min(minX, b.minX); maxX = Math.max(maxX, b.maxX);
    minZ = Math.min(minZ, b.minZ); maxZ = Math.max(maxZ, b.maxZ);
  }
  if (!Number.isFinite(minX)) return 18;
  return Math.max(10, Math.max(maxX - minX, maxZ - minZ) * 0.7 + 3);
}

export function updatePlanLabels() {
  if (!S.plan || !S.labels) return;
  const cam = app.camera;
  const w = window.innerWidth, h = window.innerHeight;
  const ndc = new THREE.Vector3();
  S.labels.innerHTML = app.doc.rooms.map((r) => {
    ndc.set(r.layout.x, 0.1, r.layout.z).project(cam);
    const x = (ndc.x * 0.5 + 0.5) * w;
    const y = (-ndc.y * 0.5 + 0.5) * h;
    const sel = r.id === S.selectedId ? ' sel' : '';
    return `<span class="planLabel${sel}" style="left:${x}px;top:${y}px">${escape(r.name)}<small>${r.layout.width.toFixed(1)} × ${r.layout.depth.toFixed(1)} m</small></span>`;
  }).join('');
}

function escape(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- picking ----------
function ndcFromEvent(e) {
  const r = app.renderer.domElement.getBoundingClientRect();
  return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
}

function floorPoint(e) {
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndcFromEvent(e), app.camera);
  const p = new THREE.Vector3();
  return ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p) ? p : null;
}

function pickHandle(e) {
  if (!S.handles) return null;
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndcFromEvent(e), app.camera);
  const hits = ray.intersectObjects(S.handles.children, false);
  return hits[0]?.object || null;
}

function pickWall(e) {
  const ray = new THREE.Raycaster();
  ray.setFromCamera(ndcFromEvent(e), app.camera);
  const walls = [];
  for (const rr of app.roomRuntime.values()) for (const w of rr.walls) walls.push(w);
  const h = ray.intersectObjects(walls, false)[0];
  if (!h) return null;
  const room = app.doc.rooms.find((r) => r.id === h.object.userData.roomId) || roomAt(app.doc.rooms, h.point.x, h.point.z);
  if (!room) return null;
  const L = room.layout;
  const dxE = Math.abs(h.point.x - (L.x + L.width / 2));
  const dxW = Math.abs(h.point.x - (L.x - L.width / 2));
  const dzS = Math.abs(h.point.z - (L.z + L.depth / 2));
  const dzN = Math.abs(h.point.z - (L.z - L.depth / 2));
  const wall = [[dxE, 'east'], [dxW, 'west'], [dzS, 'south'], [dzN, 'north']].sort((a, b) => a[0] - b[0])[0][1];
  const along = (wall === 'east' || wall === 'west') ? h.point.z : h.point.x;
  return { room, wall, point: h.point, along };
}

function pickFloorRoom(e) {
  const p = floorPoint(e);
  if (!p) return null;
  return { room: roomAt(app.doc.rooms, p.x, p.z), point: p };
}

export function roomPointerDown(e) {
  if (app.mode !== 'build' || e.button !== 0) return false;
  if (S.tool === 'create') {
    const p = floorPoint(e);
    if (!p) return false;
    S.hooks.setControlsEnabled?.(false);
    S.drag = { kind: 'create', x0: snapAxis(p.x), z0: snapAxis(p.z), x1: snapAxis(p.x), z1: snapAxis(p.z) };
    updateRubber(S.drag.x0, S.drag.z0, S.drag.x1, S.drag.z1);
    return true;
  }
  if (S.tool === 'door') {
    const w = pickWall(e);
    if (w) addDoorway({ aId: w.room.id, wall: w.wall, worldAlong: w.along });
    setRoomTool('select');
    return true;
  }
  if (S.tool === 'window') {
    const w = pickWall(e);
    if (w) addWindow({ roomId: w.room.id, wall: w.wall, worldAlong: w.along });
    setRoomTool('select');
    return true;
  }
  const handle = pickHandle(e);
  if (handle) {
    const room = selectedRoom();
    if (!room) return false;
    S.hooks.setControlsEnabled?.(false);
    S.hooks.selectObjects?.([]);
    const p = floorPoint(e);
    S.drag = { kind: 'resize', wall: handle.userData.roomHandle, roomId: room.id, start: p, layout: { ...room.layout } };
    return true;
  }
  const hit = pickFloorRoom(e);
  if (hit?.room) {
    S.hooks.selectObjects?.([]);
    selectRoom(hit.room.id);
    S.hooks.setControlsEnabled?.(false);
    S.drag = { kind: 'move', roomId: hit.room.id, start: hit.point, moved: false };
    return true;
  }
  // Click empty ground: deselect room
  if (S.selectedId) { selectRoom(null); return false; }
  return false;
}

export function roomPointerMove(e) {
  if (!S.drag) return false;
  const p = floorPoint(e);
  if (!p) return true;
  if (S.drag.kind === 'create') {
    S.drag.x1 = snapAxis(p.x); S.drag.z1 = snapAxis(p.z);
    updateRubber(S.drag.x0, S.drag.z0, S.drag.x1, S.drag.z1);
    requestRender();
    return true;
  }
  if (S.drag.kind === 'move') {
    let dx = snapAxis(p.x - S.drag.start.x), dz = snapAxis(p.z - S.drag.start.z);
    // live preview: move group visually without committing undo until up
    const room = app.doc.rooms.find((r) => r.id === S.drag.roomId);
    if (!room) return true;
    if (!S.drag.orig) S.drag.orig = { x: room.layout.x, z: room.layout.z };
    const wantX = S.drag.orig.x + dx, wantZ = S.drag.orig.z + dz;
    const ddx = wantX - room.layout.x, ddz = wantZ - room.layout.z;
    if (Math.hypot(ddx, ddz) < 1e-6) return true;
    S.drag.moved = true;
    room.layout.x += ddx; room.layout.z += ddz;
    for (const obj of app.doc.objects) {
      if (obj.roomId !== room.id) continue;
      obj.transform.position[0] += ddx;
      obj.transform.position[2] += ddz;
      const rec = app.objects.get(obj.id);
      if (rec) rec.root.position.set(obj.transform.position[0], obj.transform.position[1], obj.transform.position[2]);
    }
    rebuildRoom(room);
    rebuildHandles();
    requestRender();
    return true;
  }
  if (S.drag.kind === 'resize') {
    const room = app.doc.rooms.find((r) => r.id === S.drag.roomId);
    if (!room) return true;
    const L0 = S.drag.layout;
    const b0 = roomBounds(L0);
    let minX = b0.minX, maxX = b0.maxX, minZ = b0.minZ, maxZ = b0.maxZ;
    const sx = snapAxis(p.x), sz = snapAxis(p.z);
    if (S.drag.wall === 'east') maxX = Math.max(minX + MIN_ROOM, sx);
    if (S.drag.wall === 'west') minX = Math.min(maxX - MIN_ROOM, sx);
    if (S.drag.wall === 'south') maxZ = Math.max(minZ + MIN_ROOM, sz);
    if (S.drag.wall === 'north') minZ = Math.min(maxZ - MIN_ROOM, sz);
    room.layout.x = (minX + maxX) / 2;
    room.layout.z = (minZ + maxZ) / 2;
    room.layout.width = maxX - minX;
    room.layout.depth = maxZ - minZ;
    rebuildRoom(room);
    rebuildHandles();
    requestRender();
    return true;
  }
  return false;
}

export function roomPointerUp(e) {
  if (!S.drag) return false;
  const drag = S.drag; S.drag = null;
  S.hooks.setControlsEnabled?.(true);
  hideRubber();
  if (drag.kind === 'create') {
    const w = Math.abs(drag.x1 - drag.x0), d = Math.abs(drag.z1 - drag.z0);
    if (w >= MIN_ROOM && d >= MIN_ROOM) {
      createRoom({ x: (drag.x0 + drag.x1) / 2, z: (drag.z0 + drag.z1) / 2, width: w, depth: d, height: 3 });
    } else toast(`Drag at least ${MIN_ROOM} × ${MIN_ROOM} m`);
    setRoomTool('select');
    return true;
  }
  if (drag.kind === 'move') {
    const room = app.doc.rooms.find((r) => r.id === drag.roomId);
    if (room && drag.moved && drag.orig) {
      // The live preview already moved the room. Rewrite history as a single undoable op.
      const dx = room.layout.x - drag.orig.x, dz = room.layout.z - drag.orig.z;
      // Revert then commit through withUndo so undo works.
      applyMove(room, -dx, -dz);
      moveRoom(room.id, dx, dz);
    }
    return true;
  }
  if (drag.kind === 'resize') {
    const room = app.doc.rooms.find((r) => r.id === drag.roomId);
    if (room) {
      const next = { width: room.layout.width, depth: room.layout.depth, x: room.layout.x, z: room.layout.z };
      room.layout.width = drag.layout.width;
      room.layout.depth = drag.layout.depth;
      room.layout.x = drag.layout.x;
      room.layout.z = drag.layout.z;
      rebuildRoom(room);
      resizeRoom(room.id, next);
    }
    return true;
  }
  return false;
}

export function roomKey(e) {
  if (app.mode !== 'build') return false;
  if (e.key === 'Escape') {
    if (S.tool !== 'select') { setRoomTool('select'); return true; }
    if (S.plan) { exitPlanView(); return true; }
    if (S.selectedId) { selectRoom(null); return true; }
  }
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.selectedId && !S.hooks.hasObjectSelection?.()) {
    e.preventDefault();
    deleteRoom(S.selectedId);
    return true;
  }
  return false;
}

export function renderRoomBuilder(p, room) {
  if (!p) return;
  p.appendChild(el('h4', { textContent: 'Rooms' }));
  const tools = el('div', { className: 'row' });
  tools.append(
    btn('New (drag)', () => setRoomTool('create'), S.tool === 'create' ? 'on' : ''),
    btn('Doorway', () => setRoomTool('door'), S.tool === 'door' ? 'on' : ''),
    btn('Window', () => setRoomTool('window'), S.tool === 'window' ? 'on' : ''),
    btn(S.plan ? 'Exit plan' : 'Plan view', () => togglePlanView(), S.plan ? 'on' : ''),
  );
  p.appendChild(tools);

  const w = inpNum(room?.layout.width || 5), d = inpNum(room?.layout.depth || 5), h = inpNum(room?.layout.height || 3);
  row(p, 'New W×D×H', w, d, h);
  const place = btn('Place room', () => {
    const ww = parseLength(w.value), dd = parseLength(d.value), hh = parseLength(h.value);
    if (![ww, dd, hh].every(Number.isFinite)) { toast('Enter width, depth and height in meters'); return; }
    createRoom({ width: ww, depth: dd, height: hh });
  });
  p.appendChild(place);

  if (!room) return;
  p.appendChild(el('h4', { textContent: 'This room' }));
  const name = el('input', { value: room.name });
  name.onchange = () => setRoomName(room.id, name.value);
  row(p, 'Name', name);
  const rw = inpNum(room.layout.width), rd = inpNum(room.layout.depth), rh = inpNum(room.layout.height);
  const applySize = () => resizeRoom(room.id, {
    width: parseLength(rw.value) || room.layout.width,
    depth: parseLength(rd.value) || room.layout.depth,
    height: parseLength(rh.value) || room.layout.height,
  });
  rw.onchange = rd.onchange = rh.onchange = applySize;
  row(p, 'Size W×D×H', rw, rd, rh);
  const fc = el('input', { type: 'color', value: room.layout.floorColor });
  const wc = el('input', { type: 'color', value: room.layout.wallColor });
  const cc = el('input', { type: 'color', value: room.layout.ceilingColor || '#f7f5f0' });
  fc.onchange = () => setRoomColors(room.id, { floor: fc.value });
  wc.onchange = () => setRoomColors(room.id, { wall: wc.value });
  cc.onchange = () => setRoomColors(room.id, { ceiling: cc.value });
  row(p, 'Floor', fc);
  row(p, 'Walls', wc);
  row(p, 'Ceiling', cc);
  const doors = room.layout.doors || [];
  const windows = room.layout.windows || [];
  if (doors.length || windows.length) p.appendChild(el('h4', { textContent: 'Openings' }));
  for (const d of doors) {
    const lab = `${d.wall} door · ${Number(d.width || 0).toFixed(1)} m`;
    const rowEl = el('div', { className: 'row openingRow' });
    rowEl.append(el('span', { className: 'small', textContent: lab }), btn('Delete', () => removeDoorway({ roomId: room.id, id: d.id, wall: d.wall, offset: d.offset }), 'danger'));
    p.appendChild(rowEl);
  }
  for (const w of windows) {
    const lab = `${w.wall} window · ${Number(w.width || 0).toFixed(1)} m`;
    const rowEl = el('div', { className: 'row openingRow' });
    rowEl.append(el('span', { className: 'small', textContent: lab }), btn('Delete', () => removeWindow({ roomId: room.id, id: w.id, wall: w.wall, offset: w.offset }), 'danger'));
    p.appendChild(rowEl);
  }
  const actions = el('div', { className: 'row' });
  actions.append(
    btn('Delete room', () => deleteRoom(room.id), 'danger'),
  );
  p.appendChild(actions);
}

function el(tag, attrs = {}) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'textContent' || k === 'className' || k === 'value' || k === 'type') n[k] = v;
    else if (k === 'checked') n.checked = v;
    else n.setAttribute(k, v);
  }
  return n;
}
function btn(label, onClick, cls = '') {
  const b = el('button', { textContent: label, className: cls });
  b.onclick = onClick;
  return b;
}
function inpNum(v) { const i = el('input', { type: 'text', value: String(v) }); i.style.width = '64px'; return i; }
function row(p, label, ...nodes) {
  const l = el('label');
  l.append(document.createTextNode(label), ...nodes);
  p.appendChild(l);
  return l;
}

export const roomBuildApi = {
  create: createRoom,
  resize: resizeRoom,
  move: moveRoom,
  remove: deleteRoom,
  addDoorway,
  addWindow,
  removeDoorway,
  removeWindow,
  setColors: setRoomColors,
  setName: setRoomName,
  select: selectRoom,
  goTo: goToRoom,
  setTool: setRoomTool,
  enterPlan: enterPlanView,
  exitPlan: exitPlanView,
  togglePlan: togglePlanView,
  tool: () => S.tool,
  selected: () => S.selectedId,
  plan: () => S.plan,
  list: () => app.doc.rooms.map((r) => ({ id: r.id, name: r.name, layout: { ...r.layout } })),
};

export { updatePlanLabels as tickPlanLabels };
