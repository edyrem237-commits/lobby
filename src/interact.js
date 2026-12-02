// First-person interaction: crosshair raycast hover, click, carry & drop (glide flat), menus, delete/undo.
import * as THREE from 'three';
import { app, markDirty, canEdit } from './state.js';
import { player, forwardVec, collides } from './player.js';
import { binds, bindingLabel } from './input/input.js';
import { storeTransform, refreshLamp, refreshPaper, refreshDeckTitle, setModelLocked } from './world/objects.js';
import { roomWalls, roomSurfaces, rebuildColliders, rebuildLinks, removeObject, addObject, updateRoomId, makeOutline, removeOutline } from './world/world.js';
import { snapshotRecords, pushDelete, worldUndo } from './ui/worldHistory.js';
import { $, show, toast, promptText } from './ui/dom.js';
import { fmtDate, uid, nowISO, deepClone, escapeHTML } from './util.js';
import { emptyBody, defaultFlashcardsData } from './save/schema.js';

const ray = new THREE.Raycaster();
const center = new THREE.Vector2(0, 0);
const tweens = [];
let pressed = null;
let selected = null, selOutline = null;
const HOLD_MS = 180;

export const TYPE_LABEL = { paper: 'Paper', image: 'Image', whiteboard: 'Whiteboard', pinboard: 'Pinboard', furniture: 'Furniture', flashcards: 'Flashcards', model: 'Model' };
export function typeLabel(o) {
  if (o.type === 'furniture') return ({ desk: 'Desk', table: 'Table', chair: 'Chair', shelf: 'Shelf', bed: 'Bed', cabinet: 'Cabinet', floorLamp: 'Floor lamp', deskLamp: 'Desk lamp', ceilingLight: 'Ceiling light', wallSconce: 'Wall sconce', stringLights: 'String lights', lantern: 'Lantern', block: 'Block', jumpPad: 'Jump pad', typewriter: 'Typewriter' })[o.data.kind] || 'Furniture';
  if (o.type === 'whiteboard') return o.data.mount === 'stand' ? 'Whiteboard (stand)' : 'Whiteboard (wall)';
  if (o.type === 'model') {
    const kind = (o.data.tank || o.data.tags?.includes('tank')) ? 'Tank' : 'Model';
    return o.data.locked ? kind + ' 🔒' : kind;
  }
  return TYPE_LABEL[o.type] || `Unknown "${o.type}"`;
}

function hitTargets(excludeId) {
  const arr = [];
  for (const rec of app.objects.values()) if (rec.obj.id !== excludeId) for (const m of rec.hit) arr.push(m);
  return arr.concat(roomWalls(), roomSurfaces());
}

export function crosshairRay() { app.camera.updateMatrixWorld(); ray.setFromCamera(center, app.camera); return ray; }

export function pickAtCrosshair(far = 4, excludeId = null) {
  crosshairRay(); ray.far = far;
  const hits = ray.intersectObjects(hitTargets(excludeId), false);
  for (const h of hits) {
    if (!h.object.visible) continue;
    const id = h.object.userData.objectId;
    if (id) return { rec: app.objects.get(id), hit: h };
    if (h.object.userData.wall) return { rec: null, hit: h };
    if (h.object.userData.floor) return { rec: null, hit: h };
  }
  return { rec: null, hit: null };
}

export function updateHover() {
  if (app._hideHover || app.mode !== 'walk' || app.carrying) { if (app._hideHover) { app.hover = null; } if (app.mode !== 'walk' || app.carrying || app._hideHover) { show('tooltip', false); $('crosshair').classList.remove('active'); return; } }
  const { rec } = pickAtCrosshair(4);
  app.hover = rec;
  $('crosshair').classList.toggle('active', !!rec);
  if (!rec) { show('tooltip', false); app._tipFor = null; return; }
  const key = rec.obj.id + rec.obj.editedAt + rec.obj.title + (rec.obj.data.light?.on ?? '');
  if (app._tipFor !== key) {
    app._tipFor = key;
    const o = rec.obj;
    let hint = '';
    const K = (id) => bindingLabel(binds(id)[0] || binds(id)[1]);
    const carry = `hold ${K('carry').toLowerCase()} carry`, menu = `${K('contextMenu').toLowerCase()} menu`;
    if (o.type === 'paper') hint = `${K('interact')} edit · ${carry} · ${menu}`;
    else if (o.type === 'image') hint = `${K('interact')} view · ${carry} · ${menu}`;
    else if (o.type === 'whiteboard') hint = o.data.mount === 'stand' ? `${K('interact')} draw · hold ${K('carry').toLowerCase()} move · ${menu}` : `${K('interact')} draw · ${menu}`;
    else if (o.type === 'flashcards') {
      const n = o.data.cards?.length ?? 0;
      hint = `${n} card${n === 1 ? '' : 's'} · ${K('interact')} open · ${carry} · ${menu}`;
    }
    else if (rec.lamp) hint = `${o.data.light.on ? 'On' : 'Off'} · ${K('carry').toLowerCase()} to toggle · ${K('build')} to edit`;
    else if (o.type === 'model') {
      const lock = K('lockObject') || 'L';
      hint = o.data.locked
        ? `Locked · ${lock} unlock · ${K('interact')} paint · ${menu}`
        : ((o.data.tank || o.data.tags?.includes('tank'))
          ? `${K('interact')} paint / armor · ${carry} · ${lock} lock · ${menu}`
          : `${K('interact')} paint · ${carry} · ${lock} lock · ${menu}`);
    }
    else if (o.type === 'furniture' && o.data.kind === 'typewriter') hint = `${K('interact')} type · hold ${K('carry').toLowerCase()} carry · ${menu}`;
    else if (o.type === 'furniture') hint = `${K('build')} build mode to edit`;
    else if (rec.unknown) hint = 'Object type from a newer version (kept as-is)';
    const cap = o.type === 'image' && o.data.caption ? `<div class="hint">${escapeHTML(o.data.caption)}</div>` : '';
    const extra = o.type === 'flashcards' ? ` · ${o.data.cards?.length ?? 0} card${(o.data.cards?.length ?? 0) === 1 ? '' : 's'}` : '';
    $('tooltip').innerHTML = `<b>${escapeHTML(o.title)}</b> <span class="small">· ${escapeHTML(typeLabel(o))}${extra}</span><div>Edited ${escapeHTML(fmtDate(o.editedAt))}</div>${cap}<div class="hint">${hint}</div>`;
  }
  show('tooltip', true);
}

// ---------- click / carry ----------
export function primaryDown() {
  if (app.mode !== 'walk') return;
  if (app.carrying) return;
  pressed = { rec: app.hover, t: performance.now() };
}
export function primaryUp() {
  if (app.carrying) { dropCarry(); pressed = null; return; }
  const p = pressed; pressed = null;
  if (!p) return;
  const rec = p.rec;
  if (!rec) { select(null); return; }
  if (app.linkFrom) { finishLink(rec); return; }
  if (rec.lamp) { toggleLamp(rec); return; }
  select(rec);
}
export function tickPress() {
  if (pressed && pressed.rec && !app.carrying && performance.now() - pressed.t > HOLD_MS && pressed.rec.movable) {
    if (!canEdit(toast)) { pressed = null; return; }
    startCarry(pressed.rec);
  }
}

export function select(rec) {
  removeOutline(selOutline); selOutline = null; selected = rec;
  if (rec) selOutline = makeOutline(rec, '#ffffff');
}
export const getSelected = () => (selected && app.objects.get(selected.obj.id) === selected ? selected : null);

export function toggleLamp(rec, on) {
  if (!canEdit(toast)) return;
  const L = rec.obj.data.light;
  L.on = on === undefined ? !L.on : !!on;
  rec.obj.editedAt = nowISO();
  refreshLamp(rec);
  markDirty('lamp');
  app._tipFor = null;
}

export function startCarry(rec) {
  if (rec?.obj.type === 'model' && rec.obj.data.locked) {
    toast('Locked — press L to unlock', { kind: 'warn' });
    return;
  }
  select(null);
  if (app.mode === 'typewriter') app._closeTypewriter?.(true);
  // cancel tweens of this rec
  for (let i = tweens.length - 1; i >= 0; i--) if (tweens[i].rec === rec) tweens.splice(i, 1);
  app.carrying = rec;
  const hint = $('carryHint');
  if (hint) {
    const tw = rec.obj.type === 'furniture' && rec.obj.data.kind === 'typewriter';
    hint.textContent = tw
      ? 'Release to drop on a desk, table, or the floor'
      : 'Release to drop · aim at a wall/board to pin it';
  }
  show('carryHint', true);
}

const tmpV = new THREE.Vector3();
export function updateCarry(dt = 1 / 60) {
  const rec = app.carrying; if (!rec) return;
  if (rec.obj.type === 'whiteboard') {
    const f = forwardVec(tmpV);
    rec.root.position.set(player.pos.x + f.x * 1.5, 0, player.pos.z + f.z * 1.5);
    rec.root.rotation.set(0, player.yaw, 0, 'YXZ');
    return;
  }
  const cam = app.camera;
  const dir = new THREE.Vector3(0, -0.12, -1).applyQuaternion(cam.quaternion).normalize();
  if (rec.obj.type === 'furniture' && rec.obj.data.kind === 'typewriter') {
    let dist = 1.08;
    let target = cam.position.clone().addScaledVector(dir, dist);
    for (; dist > 0.42; dist -= 0.05) {
      target = cam.position.clone().addScaledVector(dir, dist);
      if (!collidesExcept(target.x, target.z, 0.22, rec.obj.id)) break;
    }
    const k = 1 - Math.exp(-14 * Math.max(0.001, dt));
    rec.root.position.lerp(target, k);
    rec.root.rotation.set(-0.18, player.yaw, 0, 'YXZ');
    return;
  }
  rec.root.position.copy(cam.position).addScaledVector(dir, 0.75);
  rec.root.quaternion.copy(cam.quaternion);
}

export function dropCarry() {
  const rec = app.carrying; if (!rec) return;
  app.carrying = null; show('carryHint', false);
  const target = computeDrop(rec);
  glideTo(rec, target.pos, target.quat, () => {
    storeTransform(rec); updateRoomId(rec);
    rec.obj.editedAt = nowISO();
    if (rec.collide) rebuildColliders();
    rebuildLinks();
    markDirty('move');
  });
}

function worldNormal(hit) {
  const n = hit.face.normal.clone();
  return n.transformDirection(hit.object.matrixWorld).normalize();
}

/** Decide where a carried/spawned object lands: wall/board you aim at, a surface you aim at, or straight down. */
export function computeDrop(rec, fromPos = rec.root.position.clone()) {
  const o = rec.obj;
  if (o.type === 'whiteboard') {
    const f = forwardVec(new THREE.Vector3());
    let d = 1.5, pos;
    for (; d > 0.4; d -= 0.1) { pos = new THREE.Vector3(player.pos.x + f.x * d, 0, player.pos.z + f.z * d); if (!collidesExcept(pos.x, pos.z, 0.35, o.id)) break; }
    return { pos, quat: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, player.yaw, 0, 'YXZ')) };
  }
  if (o.type === 'furniture' && o.data.kind === 'typewriter') {
    const upright = () => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, player.yaw, 0, 'YXZ'));
    crosshairRay(); ray.far = 2.6;
    const hits = ray.intersectObjects(hitTargets(o.id), false).filter((h) => h.object.visible && !h.object.userData.ceiling);
    const h = hits[0];
    if (h) {
      const n = worldNormal(h);
      if (n.y > 0.6) return { pos: h.point.clone().add(new THREE.Vector3(0, 0.0025, 0)), quat: upright() };
      // Wall (or other non-floor): never pin to the wall — drop onto the surface below a point just in front of it.
      const at = h.point.clone().addScaledVector(n, 0.14);
      const downW = new THREE.Raycaster(new THREE.Vector3(at.x, Math.max(at.y, 0.3) + 1.2, at.z), new THREE.Vector3(0, -1, 0), 0, 8);
      const dhw = downW.intersectObjects(hitTargets(o.id), false).filter((x) => x.object.visible && worldNormal(x).y > 0.6);
      const y = dhw[0] ? dhw[0].point.y : 0;
      return { pos: new THREE.Vector3(at.x, y + 0.0025, at.z), quat: upright() };
    }
    const down = new THREE.Raycaster(new THREE.Vector3(fromPos.x, Math.max(fromPos.y, 0.2) + 0.05, fromPos.z), new THREE.Vector3(0, -1, 0), 0, 5);
    const dh = down.intersectObjects(hitTargets(o.id), false).filter((x) => x.object.visible && worldNormal(x).y > 0.6);
    const y = dh[0] ? dh[0].point.y : 0;
    return { pos: new THREE.Vector3(fromPos.x, y + 0.0025, fromPos.z), quat: upright() };
  }
  const halfH = (o.data.size?.[1] || 0.4) / 2;
  crosshairRay(); ray.far = 2.6;
  const hits = ray.intersectObjects(hitTargets(o.id), false).filter((h) => h.object.visible && !h.object.userData.ceiling);
  const h = hits[0];
  if (h) {
    const n = worldNormal(h);
    if (Math.abs(n.y) < 0.35) {
      const pos = h.point.clone().addScaledVector(n, 0.005);
      pos.y = Math.max(pos.y, halfH + 0.02);
      return { pos, quat: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.atan2(n.x, n.z), 0, 'YXZ')) };
    }
    if (n.y > 0.6) return { pos: h.point.clone().add(new THREE.Vector3(0, 0.0025, 0)), quat: flatQuat() };
  }
  // straight down from the carried position
  const down = new THREE.Raycaster(new THREE.Vector3(fromPos.x, Math.max(fromPos.y, 0.2) + 0.05, fromPos.z), new THREE.Vector3(0, -1, 0), 0, 5);
  const dh = down.intersectObjects(hitTargets(o.id), false).filter((x) => x.object.visible && worldNormal(x).y > 0.6);
  const y = dh[0] ? dh[0].point.y : 0;
  return { pos: new THREE.Vector3(fromPos.x, y + 0.0025, fromPos.z), quat: flatQuat() };
}
const flatQuat = (yaw = player.yaw) => new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, yaw, 0, 'YXZ'));

/** World pose for a paper-like image/paper card along an existing ray (drop ghost, paste, carry). */
export function landingFromRay(ray, { excludeId = null, yaw = player.yaw } = {}) {
  const hits = ray.intersectObjects(hitTargets(excludeId), false).filter((h) => h.object.visible && !h.object.userData.ceiling);
  const h = hits[0];
  const halfH = 0.15;
  if (h) {
    const n = worldNormal(h);
    if (Math.abs(n.y) < 0.35) {
      const pos = h.point.clone().addScaledVector(n, 0.005);
      pos.y = Math.max(pos.y, halfH + 0.02);
      return { pos, quat: new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.atan2(n.x, n.z), 0, 'YXZ')), hit: h, kind: 'wall' };
    }
    if (n.y > 0.6) return { pos: h.point.clone().add(new THREE.Vector3(0, 0.0025, 0)), quat: flatQuat(yaw), hit: h, kind: 'surface' };
  }
  const p = new THREE.Vector3();
  if (ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), p)) {
    return { pos: new THREE.Vector3(p.x, 0.0025, p.z), quat: flatQuat(yaw), hit: null, kind: 'floor' };
  }
  return null;
}

export function landingFromClient(clientX, clientY, opts = {}) {
  const r = app.renderer.domElement.getBoundingClientRect();
  const v = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  app.camera.updateMatrixWorld();
  const r2 = new THREE.Raycaster();
  r2.setFromCamera(v, app.camera);
  r2.far = 40;
  return landingFromRay(r2, opts);
}

export function landingFromCrosshair(opts = {}) {
  crosshairRay(); ray.far = 8;
  return landingFromRay(ray, opts);
}

function collidesExcept(x, z, r, id) {
  const saved = app.colliders; app.colliders = saved.filter((c) => c.objectId !== id);
  const res = collides(x, z, r); app.colliders = saved; return res;
}

export function glideTo(rec, pos, quat, done, dur = 0.38) {
  tweens.push({ rec, p0: rec.root.position.clone(), p1: pos.clone(), q0: rec.root.quaternion.clone(), q1: quat.clone(), t: 0, dur, done });
}
export function updateTweens(dt) {
  for (let i = tweens.length - 1; i >= 0; i--) {
    const tw = tweens[i];
    tw.t = Math.min(1, tw.t + dt / tw.dur);
    const ep = 1 - (1 - tw.t) ** 3; // ease out for position
    const eq = tw.t * tw.t;          // ease in for rotation: falls flat like a board
    tw.rec.root.position.lerpVectors(tw.p0, tw.p1, ep);
    tw.rec.root.quaternion.slerpQuaternions(tw.q0, tw.q1, eq);
    if (tw.t >= 1) { tweens.splice(i, 1); tw.rec.root.updateMatrixWorld(true); tw.done?.(); }
  }
}
export const tweensActive = () => tweens.length > 0;

// ---------- create / delete / duplicate ----------
export function spawnInFront(obj) {
  const rec = addObject(obj);
  const cam = app.camera;
  const dir = new THREE.Vector3(0, -0.12, -1).applyQuaternion(cam.quaternion).normalize();
  rec.root.position.copy(cam.position).addScaledVector(dir, 0.75);
  rec.root.quaternion.copy(cam.quaternion);
  const t = computeDrop(rec);
  rec.root.position.copy(t.pos); rec.root.quaternion.copy(t.quat); rec.root.updateMatrixWorld(true);
  storeTransform(rec); updateRoomId(rec);
  if (rec.collide) rebuildColliders();
  markDirty('create');
  return rec;
}

export function newPaper(title = 'New paper') {
  if (!canEdit(toast)) return null;
  const now = nowISO();
  return spawnInFront({ id: uid('pap'), type: 'paper', title, roomId: app.currentRoomId, createdAt: now, editedAt: now, transform: { position: [0, 0, 0], rotation: [0, 0, 0] }, data: { bodyFormat: 'tiptap-json/1', body: emptyBody(), color: '#fffdf6', size: [0.32, 0.42] } });
}

export function newStandBoard() {
  if (!canEdit(toast)) return null;
  const now = nowISO();
  const n = app.doc.objects.filter((o) => o.type === 'whiteboard').length + 1;
  return spawnInFront({ id: uid('wbd'), type: 'whiteboard', title: `Whiteboard ${n}`, roomId: app.currentRoomId, createdAt: now, editedAt: now, transform: { position: [0, 0, 0], rotation: [0, 0, 0] }, data: { mount: 'stand', size: [1.6, 1.0], canvas: { w: 1600, h: 1000 }, background: '#ffffff', layers: [] } });
}

export function newDeck(title) {
  if (!canEdit(toast)) return null;
  const now = nowISO();
  const n = app.doc.objects.filter((o) => o.type === 'flashcards').length + 1;
  return spawnInFront({ id: uid('dek'), type: 'flashcards', title: title || `Flashcards ${n}`, roomId: app.currentRoomId, createdAt: now, editedAt: now, transform: { position: [0, 0, 0], rotation: [0, 0, 0] }, data: defaultFlashcardsData() });
}


export async function newModel(asset, pose = null, extra = {}) {
  if (!canEdit(toast)) return null;
  const { defaultModelData, syncTankFlag } = await import('./ui/models.js');
  const { snapPosition } = await import('./ui/snap.js');
  const now = nowISO();
  const data = { ...defaultModelData(), assetId: asset.id, format: extra.format || asset.format || ((asset.name || '').toLowerCase().endsWith('.3mf') ? '3mf' : 'stl'), ...extra };
  syncTankFlag(data);
  const obj = {
    id: uid('mdl'), type: 'model',
    title: (asset.name || 'Model').replace(/\.[a-z0-9]+$/i, '') || 'Model',
    roomId: app.currentRoomId, createdAt: now, editedAt: now,
    transform: { position: [0, 0, 0], rotation: [0, 0, 0] },
    data,
  };
  const rec = addObject(obj);
  rec.root.rotation.set(0, 0, 0, 'YXZ');
  if (pose?.pos) rec.root.position.copy(pose.pos);
  else {
    // Fall back to a landing in front of the camera if the caller did not pass a pose.
    const land = (typeof landingFromCrosshair === 'function') ? landingFromCrosshair() : null;
    if (land?.pos) rec.root.position.copy(land.pos);
  }
  rec.root.updateMatrixWorld(true);
  try { if (rec.modelReady) await rec.modelReady; } catch {}
  const snapped = snapPosition(rec, rec.root.position.x, rec.root.position.y, rec.root.position.z, { excludeIds: [rec.obj.id] });
  rec.root.position.set(snapped.x, snapped.y, snapped.z);
  rec.root.updateMatrixWorld(true);
  storeTransform(rec); updateRoomId(rec);
  if (rec.collide) rebuildColliders();
  markDirty('create');
  return rec;
}

export function newImageCard(asset, pose = null) {
  if (!canEdit(toast)) return null;
  const now = nowISO();
  const maxS = 0.45, ar = asset.width / Math.max(1, asset.height);
  const size = ar >= 1 ? [maxS, Math.round((maxS / ar) * 1000) / 1000] : [Math.round(maxS * ar * 1000) / 1000, maxS];
  const obj = { id: uid('imc'), type: 'image', title: asset.name.replace(/\.[a-z0-9]+$/i, '') || 'Image', roomId: app.currentRoomId, createdAt: now, editedAt: now, transform: { position: [0, 0, 0], rotation: [0, 0, 0] }, data: { assetId: asset.id, caption: '', size } };
  if (pose?.pos) {
    const rec = addObject(obj);
    rec.root.position.copy(pose.pos);
    rec.root.quaternion.copy(pose.quat || flatQuat());
    rec.root.updateMatrixWorld(true);
    storeTransform(rec); updateRoomId(rec);
    if (rec.collide) rebuildColliders();
    markDirty('create');
    return rec;
  }
  return spawnInFront(obj);
}

export function deleteWithUndo(id) {
  if (!canEdit(toast)) return;
  const rec = app.objects.get(id); if (!rec) return;
  if (selected?.obj.id === id) select(null);
  const title = rec.obj.title;
  const snaps = snapshotRecords([rec]);
  removeObject(id);
  pushDelete(snaps, title);
  markDirty('delete');
  toast(`Deleted "${title}"`, { action: 'Undo', onAction: () => { worldUndo(); } });
}

export function duplicate(id, offset = [0.08, 0, 0.08]) {
  if (!canEdit(toast)) return null;
  const rec = app.objects.get(id); if (!rec) return null;
  const o = deepClone(rec.obj);
  o.id = uid(o.type.slice(0, 3));
  o.title = nextCopyTitle(rec.obj.title);
  o.createdAt = o.editedAt = nowISO();
  o.transform.position = o.transform.position.map((v, i) => Math.round((v + offset[i]) * 10000) / 10000);
  const r = addObject(o); updateRoomId(r);
  markDirty('duplicate');
  return r;
}
function nextCopyTitle(t) {
  const m = /^(.*?)(\d+)$/.exec(t);
  if (m) { let n = +m[2] + 1; const base = m[1]; while (app.doc.objects.some((o) => o.title === base + n)) n++; return base + n; }
  return t + ' (copy)';
}

export async function rename(rec) {
  if (!canEdit(toast)) return;
  const v = await promptText('Rename', rec.obj.title);
  if (v) { rec.obj.title = v; rec.obj.editedAt = nowISO(); if (rec.obj.type === 'paper') refreshPaper(rec); if (rec.obj.type === 'flashcards') refreshDeckTitle(rec); markDirty('rename'); app._tipFor = null; }
}

// ---------- strings between objects ----------
export function startLink(rec) { app.linkFrom = rec.obj.id; toast('Click another object to connect a string (Esc to cancel)'); }
function finishLink(rec) {
  const from = app.linkFrom; app.linkFrom = null;
  if (!rec || rec.obj.id === from) return;
  app.doc.links.push({ id: uid('lnk'), from, to: rec.obj.id, label: '', color: '#d62828' });
  rebuildLinks(); markDirty('link'); toast('String connected');
}
export function removeLinks(rec) {
  const before = app.doc.links.length;
  app.doc.links = app.doc.links.filter((l) => l.from !== rec.obj.id && l.to !== rec.obj.id);
  if (app.doc.links.length !== before) { rebuildLinks(); markDirty('unlink'); }
}

// ---------- context menu ----------
export function openContextMenu(rec, x, y) {
  const m = $('ctxMenu');
  m.innerHTML = '';
  const hd = document.createElement('div'); hd.className = 'hd'; hd.textContent = `${rec.obj.title} · ${typeLabel(rec.obj)}`; m.appendChild(hd);
  const item = (label, fn, cls) => { const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls; b.onclick = () => { closeContextMenu(true); fn(); }; m.appendChild(b); };
  const o = rec.obj;
  if (['paper', 'whiteboard', 'image', 'flashcards', 'model'].includes(o.type) || (o.type === 'furniture' && o.data.kind === 'typewriter')) item(o.type === 'furniture' ? 'Type (E)' : (o.type === 'model' ? 'Paint (E)' : 'Open (E)'), () => app.ui.openObject(rec));
  if (o.type === 'model' && (o.data.tank || o.data.tags?.includes('tank'))) item('Armor calc…', () => app.ui.openObject(rec, { tab: 'armor' }));
  if (o.type === 'model') item(o.data.locked ? 'Unlock (L)' : 'Lock (L)', () => setModelLocked(rec, !o.data.locked));
  if (rec.lamp) item(o.data.light.on ? 'Turn off' : 'Turn on', () => toggleLamp(rec));
  item('Rename…', () => rename(rec));
  if (o.type !== 'furniture' && !(o.type === 'whiteboard' && o.data.mount === 'wall') && o.type !== 'pinboard') item('Duplicate', () => duplicate(o.id));
  item('Connect string to…', () => startLink(rec));
  if (app.doc.links.some((l) => l.from === o.id || l.to === o.id)) item('Remove strings', () => removeLinks(rec));
  item('Delete', () => deleteWithUndo(o.id), 'danger');
  m.style.left = `${x}px`; m.style.top = `${y}px`;
  show('ctxMenu');
  app.mode = 'menu';
}
export function toggleModelLock(rec) {
  if (!rec || rec.obj.type !== 'model') return false;
  if (!canEdit(toast)) return false;
  const on = setModelLocked(rec, !rec.obj.data.locked);
  toast(on ? `Locked "${rec.obj.title}"` : `Unlocked "${rec.obj.title}"`);
  return on;
}

export function closeContextMenu(resume) {
  if (!$('ctxMenu').classList.contains('hidden')) { show('ctxMenu', false); app.mode = 'walk'; if (resume) app.ui.resumeWalk(); }
}
