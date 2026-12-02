// Lightweight rigid-body integration for imported models.
// No physics engine: semi-implicit Euler + the existing footprint / OBB colliders.
// Defaults (chosen so a newly imported model stays where you put it):
//   data.physics = false   (opt in per model)
//   settings.physics.enabled = true  (global master; flipping a model on works immediately)
//   data.locked = true     disables simulation and all movement
// Sleeps when at rest so GPU-less machines are not integrating idle bodies every frame.
import * as THREE from 'three';
import { app, markDirty, requestRender } from '../state.js';
import { storeTransform, footprints } from './objects.js';
import { roomAt } from './rooms.js';

const GRAVITY = 9.8;
const SLEEP_SPEED = 0.05; // m/s
const SLEEP_TIME = 0.25;  // seconds at rest before sleep
const FRICTION = 0.78;
const AIR_DRAG = 0.08;
const MAX_DT = 1 / 30;
const SUBSTEP_M = 0.05;

export function physicsSettings() {
  const s = app.doc?.settings?.physics;
  return {
    enabled: s?.enabled !== false,
    gravity: Number.isFinite(+s?.gravity) ? +s.gravity : GRAVITY,
  };
}

export function isModelLocked(obj) {
  return !!(obj && obj.type === 'model' && obj.data && obj.data.locked);
}

export function isModelPhysicsOn(obj) {
  return !!(obj && obj.type === 'model' && obj.data && obj.data.physics);
}

export function canSimulate(rec) {
  if (!rec || rec.obj.type !== 'model') return false;
  if (isModelLocked(rec.obj)) return false;
  if (!isModelPhysicsOn(rec.obj)) return false;
  if (!physicsSettings().enabled) return false;
  if (app.mode !== 'walk') return false; // paused in build / studio / editors
  if (app.carrying === rec) return false;
  return true;
}

export function ensureBody(rec) {
  if (!rec.phys) rec.phys = { vel: new THREE.Vector3(), onGround: false, sleep: false, still: 0 };
  return rec.phys;
}

export function wakeModel(rec) {
  if (!rec) return;
  const b = ensureBody(rec);
  b.sleep = false;
  b.still = 0;
}

export function setModelPhysics(rec, on) {
  if (!rec || rec.obj.type !== 'model') return false;
  rec.obj.data.physics = !!on;
  if (on && !isModelLocked(rec.obj)) wakeModel(rec);
  else if (rec.phys) { rec.phys.vel.set(0, 0, 0); rec.phys.sleep = true; rec.phys.onGround = true; }
  rec.obj.editedAt = rec.obj.editedAt; // keep
  markDirty('model-physics');
  requestRender();
  return !!rec.obj.data.physics;
}

function isObb(b) { return b && b.hx != null && b.cos != null; }

function overlapsXz(fp, b, pad = 0) {
  // fp is a yaw-swept AABB {minX,maxX,minZ,maxZ} or null
  if (!fp || !b) return false;
  if (isObb(b)) {
    const cx = (fp.minX + fp.maxX) / 2, cz = (fp.minZ + fp.maxZ) / 2;
    const hx = (fp.maxX - fp.minX) / 2 + pad, hz = (fp.maxZ - fp.minZ) / 2 + pad;
    // Conservative: circle vs OBB using the model's bounding circle.
    const r = Math.hypot(hx, hz);
    const dx = cx - b.x, dz = cz - b.z;
    const lx = dx * b.cos - dz * b.sin;
    const lz = dx * b.sin + dz * b.cos;
    const qx = Math.max(-b.hx, Math.min(b.hx, lx));
    const qz = Math.max(-b.hz, Math.min(b.hz, lz));
    return (lx - qx) ** 2 + (lz - qz) ** 2 < r * r;
  }
  return fp.minX - pad <= b.maxX && fp.maxX + pad >= b.minX && fp.minZ - pad <= b.maxZ && fp.maxZ + pad >= b.minZ;
}

/** Highest support surface under the model's feet (implicit floor at y = 0). */
export function supportHeight(rec) {
  const fps = footprints(rec);
  const fp = fps[0];
  let h = 0;
  const feet = rec.root.position.y;
  for (const b of app.colliders) {
    if (b.objectId === rec.obj.id) continue;
    if (b.maxY === undefined || !Number.isFinite(b.maxY)) continue; // walls have no top
    if (b.maxY > feet + 0.05) continue;
    if (overlapsXz(fp, b, 0.01) && b.maxY > h) h = b.maxY;
  }
  return h;
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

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

function pushOut(px, pz, r, b) {
  if (!isObb(b)) {
    if (b.minX == null) return null;
    return pushOutAabb(px, pz, r, b.minX, b.maxX, b.minZ, b.maxZ);
  }
  const dx = px - b.x, dz = pz - b.z;
  const lx = dx * b.cos - dz * b.sin;
  const lz = dx * b.sin + dz * b.cos;
  const p = pushOutAabb(lx, lz, r, -b.hx, b.hx, -b.hz, b.hz);
  if (!p) return null;
  return [p[0] * b.cos + p[1] * b.sin, -p[0] * b.sin + p[1] * b.cos];
}

function blocksY(b, feet, head) {
  if (b.maxY !== undefined && feet >= b.maxY - 0.001) return false;
  if (b.minY !== undefined && head <= b.minY) return false;
  return true;
}

function resolveModelXz(rec) {
  const c = rec.collide; if (!c) return;
  const r = Math.max(0.02, Math.min(c.w, c.d) / 2);
  const feet = rec.root.position.y;
  const head = feet + (c.h || 0.2);
  const pos = rec.root.position;
  for (let it = 0; it < 3; it++) {
    let moved = false;
    for (const b of app.colliders) {
      if (b.objectId === rec.obj.id) continue;
      if (!blocksY(b, feet, head)) continue;
      const p = pushOut(pos.x, pos.z, r, b);
      if (p) {
        pos.x += p[0]; pos.z += p[1];
        const body = rec.phys;
        if (body) {
          const pl = Math.hypot(p[0], p[1]);
          if (pl > 1e-8) {
            const nx = p[0] / pl, nz = p[1] / pl;
            const vn = body.vel.x * nx + body.vel.z * nz;
            if (vn < 0) { body.vel.x -= vn * nx; body.vel.z -= vn * nz; }
          }
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
}

function replaceFootprints(rec) {
  if (!rec.collide) return;
  const next = footprints(rec);
  const rest = [];
  for (const b of app.colliders) if (b.objectId !== rec.obj.id) rest.push(b);
  app.colliders = rest.concat(next);
}

/** Integrate all unlocked, physics-enabled models by dt seconds. Returns true if anything moved. */
export function stepModelPhysics(dt) {
  if (!app.doc || !physicsSettings().enabled) return false;
  if (app.mode !== 'walk') return false;
  dt = Math.min(MAX_DT, Math.max(0, dt));
  if (dt < 1e-5) return false;
  const g = physicsSettings().gravity;
  let any = false;
  for (const rec of app.objects.values()) {
    if (!canSimulate(rec)) continue;
    const body = ensureBody(rec);
    if (body.sleep) continue;
    const dist = body.vel.length() * dt + 0.5 * g * dt * dt;
    const steps = Math.max(1, Math.ceil(dist / SUBSTEP_M));
    const h = dt / steps;
    for (let i = 0; i < steps; i++) integrate(rec, body, h, g);
    storeTransform(rec);
    const p = rec.obj.transform.position;
    const room = roomAt(app.doc.rooms || [], p[0], p[2]);
    if (room) rec.obj.roomId = room.id;
    replaceFootprints(rec);
    any = true;
  }
  return any;
}

function integrate(rec, body, dt, g) {
  body.vel.y -= g * dt;
  body.vel.x *= (1 - AIR_DRAG * dt);
  body.vel.z *= (1 - AIR_DRAG * dt);
  const pos = rec.root.position;
  pos.x += body.vel.x * dt;
  pos.y += body.vel.y * dt;
  pos.z += body.vel.z * dt;
  resolveModelXz(rec);
  rec.root.updateMatrixWorld(true);
  const support = supportHeight(rec);
  if (pos.y <= support + 1e-4) {
    pos.y = support;
    if (body.vel.y < 0) body.vel.y = 0;
    body.vel.x *= FRICTION;
    body.vel.z *= FRICTION;
    body.onGround = true;
  } else {
    body.onGround = false;
  }
  rec.root.updateMatrixWorld(true);
  const speed = body.vel.length();
  if (body.onGround && speed < SLEEP_SPEED) {
    body.still += dt;
    if (body.still >= SLEEP_TIME) {
      body.sleep = true;
      body.vel.set(0, 0, 0);
      storeTransform(rec);
      markDirty('model-physics');
    }
  } else {
    body.still = 0;
  }
}

/** Advance the integrator in fixed steps (tests, no RAF). */
export function stepModelPhysicsFor(seconds, dt = 1 / 60) {
  const n = Math.max(0, Math.ceil(seconds / dt));
  let moved = false;
  for (let i = 0; i < n; i++) if (stepModelPhysics(dt)) moved = true;
  if (moved) requestRender();
  return moved;
}

export function modelPhysicsState(rec) {
  if (!rec) return null;
  const b = rec.phys;
  return {
    id: rec.obj.id,
    y: rec.root.position.y,
    x: rec.root.position.x,
    z: rec.root.position.z,
    vel: b ? [b.vel.x, b.vel.y, b.vel.z] : [0, 0, 0],
    onGround: !!b?.onGround,
    sleep: !!b?.sleep,
    locked: isModelLocked(rec.obj),
    physics: isModelPhysicsOn(rec.obj),
    canSimulate: canSimulate(rec),
    support: rec.collide ? supportHeight(rec) : 0,
  };
}

export const modelPhysicsApi = {
  step: stepModelPhysics,
  stepFor: stepModelPhysicsFor,
  wake: wakeModel,
  setPhysics: setModelPhysics,
  state: modelPhysicsState,
  supportHeight,
  settings: physicsSettings,
};
