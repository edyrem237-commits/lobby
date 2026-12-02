// Scene assembly: rooms, object records, colliders, link strings, highlight outlines.
import * as THREE from 'three';
import { app, requestRender } from '../state.js';
import { buildRoom, roomAt, disposeRoomRuntime } from './rooms.js';
import { invalidatePortals } from './culling.js';
import { releaseLamp, bumpLighting } from './lighting.js';
import { deepClone } from '../util.js';
import { createRecord, disposeRecord, footprints, applyTransform } from './objects.js';

export function clearWorld() {
  for (const rec of [...app.objects.values()]) disposeRecord(rec);
  for (const rr of app.roomRuntime.values()) { app.scene.remove(rr.group); disposeRoomRuntime(rr); }
  app.roomRuntime.clear();
  app._portalsDirty = true;
  clearHighlights();
  if (linkGroup) { app.scene.remove(linkGroup); linkGroup.traverse((m) => { m.geometry?.dispose(); if (m.material && !m.material.userData?.shared) m.material.dispose?.(); }); linkGroup = null; }
}

export function loadWorld(doc) {
  clearWorld();
  for (const room of doc.rooms) {
    const rr = buildRoom(room);
    app.scene.add(rr.group);
    app.roomRuntime.set(room.id, rr);
  }
  for (const obj of doc.objects) createRecord(obj);
  rebuildColliders();
  rebuildLinks();
}

export function rebuildRoom(room) {
  const old = app.roomRuntime.get(room.id);
  if (old) {
    app.scene.remove(old.group);
    disposeRoomRuntime(old);
  }
  const rr = buildRoom(room);
  app.scene.add(rr.group);
  app.roomRuntime.set(room.id, rr);
  const hideCeil = app.mode === 'build' || app._planView;
  rr.ceilings.forEach((c) => (c.visible = !hideCeil));
  rebuildColliders();
  invalidatePortals();
  requestRender();
  return rr;
}

export function captureRoomsSnapshot() {
  return {
    rooms: deepClone(app.doc.rooms),
    objects: app.doc.objects.map((o) => ({
      id: o.id,
      roomId: o.roomId,
      position: (o.transform?.position || [0, 0, 0]).slice(),
      rotation: (o.transform?.rotation || [0, 0, 0]).slice(),
    })),
  };
}

export function applyRoomsSnapshot(snap) {
  if (!snap?.rooms) return;
  app.doc.rooms = deepClone(snap.rooms);
  const keep = new Set(app.doc.rooms.map((r) => r.id));
  for (const [id, rr] of [...app.roomRuntime]) {
    if (!keep.has(id)) {
      app.scene.remove(rr.group);
      disposeRoomRuntime(rr);
      app.roomRuntime.delete(id);
    }
  }
  for (const room of app.doc.rooms) rebuildRoom(room);
  for (const o of (snap.objects || [])) {
    const obj = app.doc.objects.find((x) => x.id === o.id);
    const rec = app.objects.get(o.id);
    if (obj) {
      obj.roomId = o.roomId;
      obj.transform.position = o.position.slice();
      obj.transform.rotation = o.rotation.slice();
    }
    if (rec) {
      rec.obj.roomId = o.roomId;
      rec.root.position.fromArray(o.position);
      rec.root.rotation.set(o.rotation[0] || 0, o.rotation[1] || 0, o.rotation[2] || 0, 'YXZ');
      rec.root.updateMatrixWorld(true);
    }
  }
  rebuildColliders();
  invalidatePortals();
  requestRender();
  app.ui?.refreshRoomName?.();
}

export function rebuildColliders() {
  const c = [];
  for (const rr of app.roomRuntime.values()) c.push(...rr.colliders);
  for (const rec of app.objects.values()) { const fs = footprints(rec); if (fs.length) c.push(...fs); }
  app.colliders = c;
  // jump pads (trigger volumes, not colliders)
  app.jumpPads = [];
  for (const rec of app.objects.values()) if (rec.jumpPad) {
    const o = rec.obj, [x, y, z] = o.transform.position, ry = o.transform.rotation[1] || 0;
    app.jumpPads.push({ id: o.id, x, y, z, r: Math.min(o.data.size.w, o.data.size.d) / 2, top: y + (o.data.size.h || 0.08), fx: Math.sin(ry), fz: Math.cos(ry), up: o.data.pad?.up ?? null, forward: o.data.pad?.forward ?? null });
  }
}

export const roomSurfaces = () => [...app.roomRuntime.values()].flatMap((r) => r.surfaces);
export const roomWalls = () => [...app.roomRuntime.values()].flatMap((r) => r.walls);

export function setCeilingsVisible(v) { for (const rr of app.roomRuntime.values()) rr.ceilings.forEach((c) => (c.visible = v)); }

export function addObject(obj) {
  app.doc.objects.push(obj);
  const rec = createRecord(obj);
  if (rec?.lamp) bumpLighting();
  if (rec.collide || rec.jumpPad) rebuildColliders();
  rebuildLinks();
  return rec;
}

/** Removes object (and its links). Returns an undo function. */

/** Floor-glow decals live on the scene, not under the fixture. Remove any whose lamp is gone. */
export function sweepOrphanLampGlows() {
  const live = new Set();
  for (const rec of app.objects.values()) {
    if (rec.lamp?.floorGlow) live.add(rec.lamp.floorGlow);
  }
  const orphans = [];
  app.scene.traverse((m) => {
    if (m.userData?.lampGlow && !live.has(m) && !app.objects.has(m.userData.lampGlow)) orphans.push(m);
  });
  for (const m of orphans) {
    m.removeFromParent?.();
    m.parent?.remove(m);
    app.scene.remove(m);
    m.geometry?.dispose?.();
    if (m.material && !m.material.userData?.shared) m.material.dispose?.();
  }
  return orphans.length;
}

export function removeObject(id) {
  const idx = app.doc.objects.findIndex((o) => o.id === id);
  if (idx < 0) return () => {};
  const obj = app.doc.objects[idx];
  const links = app.doc.links.filter((l) => l.from === id || l.to === id);
  app.doc.objects.splice(idx, 1);
  app.doc.links = app.doc.links.filter((l) => !links.includes(l));
  const rec = app.objects.get(id);
  if (rec) {
    if (rec.lamp) releaseLamp(rec);
    disposeRecord(rec);
  }
  sweepOrphanLampGlows();
  rebuildColliders(); rebuildLinks();
  requestRender();
  return () => {
    app.doc.objects.splice(Math.min(idx, app.doc.objects.length), 0, obj);
    app.doc.links.push(...links);
    const rec = createRecord(obj);
    if (rec?.lamp) bumpLighting();
    rebuildColliders(); rebuildLinks();
    requestRender();
  };
}

export function updateRoomId(rec) {
  const p = rec.obj.transform.position;
  const r = roomAt(app.doc.rooms, p[0], p[2]);
  if (r) rec.obj.roomId = r.id;
}

export function worldCenter(rec, out = new THREE.Vector3()) {
  rec.local.getCenter(out); return rec.root.localToWorld(out);
}
/** Point to look at: lamps -> the bulb/shade (their bbox center is often empty air). */
export function aimPoint(rec, out = new THREE.Vector3()) {
  if (rec.lamp) { out.copy(rec.lamp.lightLocal); if (rec.obj.data.kind === 'floorLamp') out.y += 0.05; return rec.root.localToWorld(out); }
  return worldCenter(rec, out);
}

// ---- link strings ----
let linkGroup = null;
export function rebuildLinks() {
  if (linkGroup) { app.scene.remove(linkGroup); linkGroup.traverse((m) => m.geometry?.dispose()); }
  linkGroup = new THREE.Group(); linkGroup.name = 'links';
  for (const l of app.doc.links) {
    const a = app.objects.get(l.from), b = app.objects.get(l.to);
    if (!a || !b) continue;
    const pa = linkAnchor(a), pb = linkAnchor(b);
    const mid = pa.clone().lerp(pb, 0.5); mid.y -= Math.min(0.12, pa.distanceTo(pb) * 0.08);
    const curve = new THREE.QuadraticBezierCurve3(pa, mid, pb);
    const geo = new THREE.TubeGeometry(curve, 12, 0.004, 4, false);
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: l.color || '#d62828' }));
    m.userData.linkId = l.id;
    linkGroup.add(m);
    for (const p of [pa, pb]) { const pin = new THREE.Mesh(new THREE.SphereGeometry(0.012, 8, 6), new THREE.MeshLambertMaterial({ color: '#c0392b' })); pin.position.copy(p); linkGroup.add(pin); }
  }
  app.scene.add(linkGroup);
}
function linkAnchor(rec) {
  const v = new THREE.Vector3(0, rec.local.max.y * 0.8, 0.01); return rec.root.localToWorld(v);
}

// ---- highlight outlines (glow through clutter) ----
const highlights = new Map(); // id -> LineSegments
export function setHighlights(ids, primaryId = null) {
  for (const [id, h] of highlights) if (!ids.includes(id)) { h.parent?.remove(h); h.geometry.dispose(); highlights.delete(id); }
  for (const id of ids) {
    const rec = app.objects.get(id); if (!rec) continue;
    let h = highlights.get(id);
    if (!h || h.parent !== rec.root) {
      if (h) h.geometry.dispose();
      const size = new THREE.Vector3(); rec.local.getSize(size); const c = new THREE.Vector3(); rec.local.getCenter(c);
      size.addScalar(0.04);
      const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z));
      h = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: '#33e1ff', depthTest: false, transparent: true, opacity: 0.9 }));
      h.position.copy(c); h.renderOrder = 999; h.userData.highlight = true;
      rec.root.add(h); highlights.set(id, h);
    }
    h.userData.primary = id === primaryId;
    h.material.color.set(id === primaryId ? '#ffe14d' : '#33e1ff');
  }
}
export function clearHighlights() { setHighlights([]); }
export function pulseHighlights(t) {
  for (const h of highlights.values()) h.material.opacity = (h.userData.primary ? 0.75 : 0.45) + 0.25 * Math.sin(t * 5);
}
export const highlightIds = () => [...highlights.keys()];
export function reattachHighlight(id) { const h = highlights.get(id); if (h) { highlights.delete(id); h.geometry.dispose(); } }
export { applyTransform };

/** A simple box outline attached to an object (used for selection in build mode / first person). */
export function makeOutline(rec, color = '#ffffff') {
  const size = new THREE.Vector3(); rec.local.getSize(size); const c = new THREE.Vector3(); rec.local.getCenter(c);
  size.addScalar(0.03);
  const h = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z)), new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true, opacity: 0.95 }));
  h.position.copy(c); h.renderOrder = 998;
  rec.root.add(h);
  return h;
}
export function removeOutline(h) { if (h) { h.parent?.remove(h); h.geometry.dispose(); h.material.dispose(); } }
