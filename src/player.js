// First-person player: mouse look, collision, and calm walking.
// WASD to move, Shift to run, Space to jump. Velocity eases toward the wanted velocity.
import * as THREE from 'three';
import { app } from './state.js';
import { clamp } from './util.js';
import { roomAt } from './world/rooms.js';

export const MOVE = {
  walkSpeed: 2.3, runSpeed: 4.4, // m/s
  accel: 14,                     // ease rate toward wanted velocity on the ground (1/s)
  airControl: 2,                 // ease rate in the air
  gravity: 9.8, jumpSpeed: 3.6,
  radius: 0.28, height: 1.75,
  eye: 1.6,
  stepHeight: 0.35,              // walk up anything this low without jumping
  substep: 0.08,                 // max meters per collision sub-step (radius is 0.28, walls 0.1 -> no tunnelling)
};

export const EYE = MOVE.eye;
export const RADIUS = MOVE.radius;
export const player = {
  pos: new THREE.Vector3(0, 0, 3), vel: new THREE.Vector3(), yaw: 0, pitch: 0, vy: 0, onGround: true,
  eye: EYE, groundTime: 1, airTime: 0, takeoffSpeed: 0, lastGain: 0, jumps: 0,
  prev: new Set(),
};

export const hSpeed = () => Math.hypot(player.vel.x, player.vel.z);
export function forwardVec(out = new THREE.Vector3()) { return out.set(-Math.sin(player.yaw), 0, -Math.cos(player.yaw)); }

export function look(dx, dy) {
  const s = app.doc.settings;
  const k = 0.0022 * (s.mouseSensitivity || 1);
  player.yaw -= dx * k;
  player.pitch -= dy * k * (s.invertY ? -1 : 1);
  player.pitch = clamp(player.pitch, -1.5, 1.5);
}

// ---------- collision (circle vs AABB or oriented box in XZ, optional vertical extent) ----------
function closestAabb(px, pz, minX, maxX, minZ, maxZ) {
  return [clamp(px, minX, maxX), clamp(pz, minZ, maxZ)];
}
/** Circle vs axis-aligned box. Returns a push [dx,dz] or null. */
function pushOutAabb(px, pz, r, minX, maxX, minZ, maxZ) {
  const cx = clamp(px, minX, maxX), cz = clamp(pz, minZ, maxZ);
  const dx = px - cx, dz = pz - cz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return null;
  if (d2 > 1e-9) { const d = Math.sqrt(d2); return [(dx / d) * (r - d), (dz / d) * (r - d)]; }
  const l = px - minX, rr = maxX - px, t = pz - minZ, bt = maxZ - pz;
  const m = Math.min(l, rr, t, bt);
  if (m === l) return [-(l + r), 0]; if (m === rr) return [rr + r, 0]; if (m === t) return [0, -(t + r)]; return [0, bt + r];
}
function isObb(b) { return b && b.hx != null && b.cos != null; }
function pushOut(px, pz, r, b) {
  if (!isObb(b)) return pushOutAabb(px, pz, r, b.minX, b.maxX, b.minZ, b.maxZ);
  // World = center + R * local, R = [[c, s], [-s, c]] (Three.js Y rotation).
  const dx = px - b.x, dz = pz - b.z;
  const lx = dx * b.cos - dz * b.sin;
  const lz = dx * b.sin + dz * b.cos;
  const p = pushOutAabb(lx, lz, r, -b.hx, b.hx, -b.hz, b.hz);
  if (!p) return null;
  return [p[0] * b.cos + p[1] * b.sin, -p[0] * b.sin + p[1] * b.cos];
}
function overlapsXz(px, pz, r, b) {
  if (!isObb(b)) {
    const cx = clamp(px, b.minX, b.maxX), cz = clamp(pz, b.minZ, b.maxZ);
    return (px - cx) ** 2 + (pz - cz) ** 2 < r * r;
  }
  const dx = px - b.x, dz = pz - b.z;
  const lx = dx * b.cos - dz * b.sin;
  const lz = dx * b.sin + dz * b.cos;
  const cx = clamp(lx, -b.hx, b.hx), cz = clamp(lz, -b.hz, b.hz);
  return (lx - cx) ** 2 + (lz - cz) ** 2 < r * r;
}
/** Does box b block a body whose feet are at `feet` and head at `head`? (step = how much can be stepped over) */
function blocksY(b, feet, head, step = 0) {
  if (b.maxY !== undefined && feet >= b.maxY - Math.max(0.001, step)) return false;
  if (b.minY !== undefined && head <= b.minY) return false;
  return true;
}

export function collides(x, z, r = RADIUS, feet = 0) {
  const head = feet + MOVE.height;
  for (const b of app.colliders) if (blocksY(b, feet, head) && pushOut(x, z, r, b)) return true;
  return false;
}

/** Push pos out of colliders. Returns the total push (for velocity clipping). */
export function resolve(pos, r = RADIUS, feet = pos.y || 0, step = 0, head = feet + MOVE.height) {
  let tx = 0, tz = 0;
  for (let it = 0; it < 4; it++) {
    let moved = false;
    for (const b of app.colliders) {
      if (!blocksY(b, feet, head, step)) continue;
      const p = pushOut(pos.x, pos.z, r, b);
      if (p) { pos.x += p[0]; pos.z += p[1]; tx += p[0]; tz += p[1]; moved = true; }
    }
    if (!moved) break;
  }
  return [tx, tz];
}

function groundHeight(x, z, maxTop) {
  let h = 0; const r = RADIUS * 0.6;
  for (const b of app.colliders) {
    if (b.maxY === undefined || !Number.isFinite(b.maxY) || b.maxY > maxTop + 1e-6) continue;
    if (overlapsXz(x, z, r, b) && b.maxY > h) h = b.maxY;
  }
  return h;
}
function ceilingHeight(x, z, feet, fallback) {
  let c = fallback;
  for (const b of app.colliders) {
    if (b.minY === undefined || !Number.isFinite(b.minY) || b.minY < feet + 0.5) continue;
    if (pushOut(x, z, RADIUS, b) && b.minY < c) c = b.minY;
  }
  return c;
}

function takeOff() { player.onGround = false; player.takeoffSpeed = hSpeed(); player.airTime = 0; }
function land() {
  player.onGround = true; player.groundTime = 0;
  player.lastGain = hSpeed() - player.takeoffSpeed;
}

/** Advance the player by dt seconds. `input` is a Set of held ACTION ids (forward, back, left, right, jump,
 *  sprint) from the input layer (src/input/input.js); key codes never reach this file. */
export function stepPlayer(dt, input = new Set()) {
  const f = (input.has('forward') ? 1 : 0) - (input.has('back') ? 1 : 0);
  const s = (input.has('right') ? 1 : 0) - (input.has('left') ? 1 : 0);
  const fw = forwardVec(new THREE.Vector3());
  const rt = new THREE.Vector3(-fw.z, 0, fw.x);
  const wd = fw.clone().multiplyScalar(f).add(rt.clone().multiplyScalar(s));
  const has = wd.lengthSq() > 1e-6; if (has) wd.normalize();

  const run = input.has('sprint');
  const want = wd.clone().multiplyScalar((run ? MOVE.runSpeed : MOVE.walkSpeed) * (has ? 1 : 0));
  const k = 1 - Math.exp(-dt * (player.onGround ? MOVE.accel : MOVE.airControl));
  player.vel.x += (want.x - player.vel.x) * k;
  player.vel.z += (want.z - player.vel.z) * k;
  if (input.has('jump') && player.onGround) { player.vy = MOVE.jumpSpeed; player.jumps++; takeOff(); }
  player.groundTime += dt; if (!player.onGround) player.airTime += dt;

  // ---- horizontal move, sub-stepped so high speeds can't tunnel through walls ----
  const head = () => player.pos.y + MOVE.height;
  const step = player.onGround ? MOVE.stepHeight : 0;
  const dist = hSpeed() * dt;
  const steps = Math.max(1, Math.ceil(dist / MOVE.substep));
  for (let i = 0; i < steps; i++) {
    player.pos.x += (player.vel.x * dt) / steps;
    player.pos.z += (player.vel.z * dt) / steps;
    const [px, pz] = resolve(player.pos, RADIUS, player.pos.y, step, head());
    const pl = Math.hypot(px, pz);
    if (pl > 1e-6) { // clip velocity against the surface we hit (slide along walls)
      const nx = px / pl, nz = pz / pl, vn = player.vel.x * nx + player.vel.z * nz;
      if (vn < 0) { player.vel.x -= vn * nx; player.vel.z -= vn * nz; }
    }
  }

  // ---- vertical ----
  const prevY = player.pos.y;
  if (!player.onGround) player.vy -= MOVE.gravity * dt;
  player.pos.y += player.vy * dt;
  const g = groundHeight(player.pos.x, player.pos.z, prevY + (player.onGround ? MOVE.stepHeight : 0.02));
  if (player.pos.y <= g) {
    player.pos.y = g; player.vy = 0;
    if (!player.onGround) land();
  } else if (player.onGround && player.vy === 0 && player.pos.y - g > 0.02) {
    takeOff(); // walked off a ledge
  }
  const room = roomAt(app.doc?.rooms || [], player.pos.x, player.pos.z);
  const ceil = ceilingHeight(player.pos.x, player.pos.z, player.pos.y, room ? room.layout.height : Infinity);
  if (player.pos.y + MOVE.height > ceil) { player.pos.y = Math.max(g, ceil - MOVE.height); if (player.vy > 0) player.vy = 0; }

  player.prev = new Set(input);
  updateRoom();
}

export function resetMotion() {
  player.vel.set(0, 0, 0); player.vy = 0; player.onGround = true;
  player.groundTime = 1; player.airTime = 0; player.prev = new Set();
}

export function updateRoom() {
  const r = roomAt(app.doc.rooms, player.pos.x, player.pos.z);
  if (r && r.id !== app.currentRoomId) {
    app.currentRoomId = r.id;
    for (const f of app.onRoom || []) f(r);
  }
}

export function syncCamera(cam = app.camera) {
  cam.position.set(player.pos.x, player.pos.y + player.eye, player.pos.z);
  cam.rotation.set(player.pitch, player.yaw, 0, 'YXZ');
}

export function savePlayerView() {
  const R = (v) => Math.round(v * 1000) / 1000;
  app.doc.view = app.doc.view || {};
  app.doc.view.roomId = app.currentRoomId;
  app.doc.view.player = { position: [R(player.pos.x), 0, R(player.pos.z)], yaw: R(player.yaw), pitch: R(player.pitch) };
}
