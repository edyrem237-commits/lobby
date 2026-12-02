// Room / portal culling: draw the current room plus rooms seen through a doorway.
// Build mode, search highlights, and carried objects stay visible.
import * as THREE from 'three';
import { app } from '../state.js';
import { roomAt } from './rooms.js';
import { neighborsOverlappingSpan } from './adjacency.js';

let highlightIdsFn = () => [];
export function setHighlightIdsFn(fn) { highlightIdsFn = fn; }

const _frustum = new THREE.Frustum();
const _mat = new THREE.Matrix4();
const _box = new THREE.Box3();
const _pts = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const _ndc = new THREE.Vector3();
const _out = new THREE.Vector3();

let lastVis = new Set();
let portalsLinked = false;

export function invalidatePortals() { portalsLinked = false; }

/**
 * Attach each doorway / window to EVERY room behind its span. A wall can border several neighbours,
 * so a portal keeps `otherIds` (all rooms whose shared segment overlaps the opening, best first);
 * `otherId` stays the best one. If no segment matches (rooms with a gap), probe just outside the opening.
 */
export function linkPortals() {
  const rooms = app.doc?.rooms || [];
  const byId = new Map(rooms.map((r) => [r.id, r]));
  for (const rr of app.roomRuntime.values()) {
    for (const p of (rr.portals || [])) {
      const room = byId.get(p.roomId);
      const ids = [];
      if (room) {
        const along = (p.wall === 'north' || p.wall === 'south') ? p.center[0] : p.center[2];
        for (const n of neighborsOverlappingSpan(room, p.wall, along - p.width / 2, along + p.width / 2, rooms)) ids.push(n.other.id);
      }
      if (!ids.length) {
        _out.set(p.center[0] + p.normal[0] * 0.35, 0.2, p.center[2] + p.normal[2] * 0.35);
        const other = roomAt(rooms, _out.x, _out.z);
        if (other && other.id !== p.roomId) ids.push(other.id);
      }
      p.otherIds = ids;
      p.otherId = ids[0] || null;
    }
  }
  portalsLinked = true; app._portalsDirty = false;
}

function perfOn() {
  const p = app.doc?.settings?.performance;
  return !p || p.culling !== false;
}

function portalVisible(portal, camera) {
  const c = portal.corners;
  for (let i = 0; i < 4; i++) _pts[i].set(c[i][0], c[i][1], c[i][2]);
  _box.setFromPoints(_pts);
  // Walking through: camera near the opening (in or just outside the door volume).
  const cam = camera.position;
  const n = portal.normal;
  const dx = cam.x - portal.center[0], dz = cam.z - portal.center[2];
  const along = Math.abs(n[0] ? dx : dz);
  const side = Math.abs(n[0] ? dz : dx);
  if (along < 0.85 && side < portal.width / 2 + 0.4 && cam.y < portal.height + 0.4) return true;
  if (!_frustum.intersectsBox(_box)) return false;
  // Reject portals clearly behind the camera (frustum box test can be loose).
  camera.updateMatrixWorld();
  let anyFront = false, anyOnScreen = false;
  for (const p of _pts) {
    _ndc.copy(p).project(camera);
    if (_ndc.z < 1.05 && _ndc.z > -1.05) anyFront = true;
    if (_ndc.x >= -1.15 && _ndc.x <= 1.15 && _ndc.y >= -1.15 && _ndc.y <= 1.15 && _ndc.z >= -1 && _ndc.z <= 1) anyOnScreen = true;
  }
  return anyFront && anyOnScreen;
}

export function computeVisibleRooms(camera = app.camera) {
  const all = [...app.roomRuntime.keys()];
  if (!app.doc || !perfOn() || app.mode === 'build') return new Set(all);
  if (app._portalsDirty || !portalsLinked) linkPortals();
  const vis = new Set();
  if (app.currentRoomId) vis.add(app.currentRoomId);
  if (app.carrying?.obj.roomId) vis.add(app.carrying.obj.roomId);
  for (const id of highlightIdsFn()) {
    const rec = app.objects.get(id);
    if (rec?.obj.roomId) vis.add(rec.obj.roomId);
  }
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();
  _frustum.setFromProjectionMatrix(_mat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  // BFS through doorways that are in view.
  const queue = [...vis];
  const seenPortal = new Set();
  while (queue.length) {
    const id = queue.shift();
    const rr = app.roomRuntime.get(id);
    if (!rr) continue;
    for (const p of (rr.portals || [])) {
      if (!p.otherId || seenPortal.has(p)) continue;
      seenPortal.add(p);
      const targets = p.otherIds || [p.otherId];
      if (targets.every((t) => vis.has(t))) continue;
      if (portalVisible(p, camera)) {
        for (const t of targets) if (!vis.has(t)) { vis.add(t); queue.push(t); }
      }
    }
  }
  return vis;
}

export function applyRoomCulling(camera = app.camera) {
  const vis = computeVisibleRooms(camera);
  lastVis = vis;
  for (const [id, rr] of app.roomRuntime) rr.group.visible = vis.has(id);
  const carryId = app.carrying?.obj.id;
  const hi = new Set(highlightIdsFn());
  for (const rec of app.objects.values()) {
    const show = vis.has(rec.obj.roomId) || rec.obj.id === carryId || hi.has(rec.obj.id);
    rec.root.visible = show;
    if (rec.lamp?.floorGlow && !rec.obj.data.light?.on) rec.lamp.floorGlow.visible = false;
    else if (rec.lamp?.floorGlow) rec.lamp.floorGlow.visible = show && !!rec.obj.data.light?.on;
  }
  return vis;
}

export function visibleRooms() { return [...lastVis]; }
export function isRoomVisible(id) { return lastVis.has(id); }
export function isObjectVisible(id) {
  const rec = app.objects.get(id);
  return !!(rec && rec.root.visible);
}

export { lastVis };
