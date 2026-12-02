// Lighting: hemisphere/ambient per room + day/evening/night preset, and a fixed pool of
// real point lights (low 0, medium 4, high 8) assigned each few frames to the nearest/brightest
// lamps. All other lamps only show fake glow (halo sprites + floor glow decals).
import * as THREE from 'three';
import { app } from '../state.js';
import { refreshLamp, lampWorldPos } from './objects.js';

export const PRESETS = {
  day: { factor: 1.0, tint: '#ffffff', sky: '#dfe9f5', ground: '#b9ab95', dir: 0.9, clear: '#cfd8e0' },
  evening: { factor: 0.55, tint: '#ffd2a6', sky: '#f1c6a0', ground: '#6b5848', dir: 0.35, clear: '#3c3440' },
  night: { factor: 0.14, tint: '#7c8fd0', sky: '#33406a', ground: '#1d1c24', dir: 0.05, clear: '#0b0d16' },
};
export const POOL_SIZE = { low: 0, medium: 4, high: 8, ultra: 8, auto: 4 };

const L = { hemi: null, amb: null, dir: null, pool: [], curAmb: 0.6, curColor: new THREE.Color('#ffffff'), frame: 0, assigned: [], settled: false };

export function initLighting(scene) {
  L.hemi = new THREE.HemisphereLight('#ffffff', '#888888', 1);
  L.amb = new THREE.AmbientLight('#ffffff', 0.3);
  L.dir = new THREE.DirectionalLight('#ffffff', 0.5);
  L.dir.position.set(4, 10, 6);
  scene.add(L.hemi, L.amb, L.dir);
  setQuality(app.doc.settings.quality);
}

export function poolSizeFor(q = app.doc?.settings?.quality) {
  const max = app.doc?.settings?.performance?.maxLights;
  if (Number.isFinite(max) && max >= 0) return Math.max(0, Math.min(8, Math.round(max)));
  return POOL_SIZE[q] ?? 4;
}

export function setQuality(q) {
  const n = poolSizeFor(q);
  if (L.pool.length === n && L.poolKey === n) return;
  L.poolKey = n;
  for (const p of L.pool) {
    if (p.shadow?.map) p.shadow.map.dispose();
    app.scene.remove(p);
    p.dispose?.();
  }
  L.pool = [];
  for (let i = 0; i < n; i++) {
    const p = new THREE.PointLight('#ffffff', 0, 5, 2);
    p.castShadow = false;
    p.shadow.autoUpdate = false;
    p.shadow.needsUpdate = false;
    app.scene.add(p); L.pool.push(p);
  }
  applyShadows();
  L.frame = 0;
  L.shadowTick = 0;
  L.settled = false;
}

export function lightingNeedsUpdate() {
  return L.settled === false; // true until the first updateLighting, then until ambient lerp finishes
}

/** Drop a deleted lamp from the real-light pool immediately so its disc on the floor does not linger. */
export function bumpLighting() {
  L.frame = 0;
  L.settled = false;
  L.shadowTick = 0;
}

/** Drop a deleted lamp from the real-light pool immediately so its disc on the floor does not linger. */
export function releaseLamp(recOrId) {
  const id = typeof recOrId === 'string' ? recOrId : recOrId?.obj?.id;
  if (L.assigned?.length) {
    L.assigned = L.assigned.map((r) => (r && (r === recOrId || r.obj?.id === id) ? null : r));
  }
  L.pool.forEach((p, i) => {
    if (!L.assigned[i] || (id && L.assigned[i]?.obj?.id === id)) {
      p.intensity = 0;
      p.castShadow = false;
      if (p.shadow) p.shadow.needsUpdate = true;
    }
  });
  bumpLighting();
}

export function lampPoolState() {
  return L.pool.map((p, i) => ({
    i,
    intensity: p.intensity,
    x: p.position.x,
    y: p.position.y,
    z: p.position.z,
    assigned: L.assigned[i]?.obj?.id || null,
  }));
}

export function applyShadows() {
  const s = app.doc?.settings;
  const q = s?.quality;
  const qualityOk = q === 'high' || q === 'ultra' || q === 'auto';
  const on = !!s?.lighting?.shadows && qualityOk && L.pool.length > 0;
  app.renderer.shadowMap.enabled = on;
  const res = (q === 'ultra' || s?.performance?.qualityPreset === 'ultra') ? 1024 : 512;
  L.pool.forEach((p, i) => {
    p.userData.shadowCaster = on && i === 0;
    p.castShadow = p.userData.shadowCaster;
    p.shadow.autoUpdate = false;
    if (p.userData.shadowCaster) {
      p.shadow.mapSize.set(res, res);
      p.shadow.bias = -0.002;
      p.shadow.camera.near = 0.1;
      p.shadow.camera.far = 12;
      p.shadow.needsUpdate = true;
    }
  });
  app.scene.traverse((m) => { if (m.isMesh) { m.castShadow = on; m.receiveShadow = on; } });
  app.scene.traverse((m) => { if (m.material) m.material.needsUpdate = true; });
  L.shadowTick = 0;
}

export function lightStats() {
  const lamps = [...app.objects.values()].filter((r) => r.lamp);
  return { pool: L.pool.length, realActive: L.assigned.filter(Boolean).length, lampsOn: lamps.filter((r) => r.obj.data.light.on).length, lamps: lamps.length, assigned: L.assigned.map((r) => r && r.obj.id) };
}

const tmp = new THREE.Vector3();
export function updateLighting(dt, time) {
  const s = app.doc.settings;
  const preset = PRESETS[s.lighting?.preset] || PRESETS.evening;
  const room = app.doc.rooms.find((r) => r.id === app.currentRoomId);
  const amb = (room?.ambient?.level ?? 0.6) * preset.factor;
  if (!L.tmpCol) L.tmpCol = new THREE.Color();
  if (!L.tmpTint) L.tmpTint = new THREE.Color();
  const col = L.tmpCol.set(room?.ambient?.color || '#ffffff').multiply(L.tmpTint.set(preset.tint));
  const k = 1 - Math.exp(-dt * 3);
  const prevAmb = L.curAmb;
  L.curAmb += (amb - L.curAmb) * k;
  L.curColor.lerp(col, k);
  const ambKey = `${app.currentRoomId}|${s.lighting?.preset}|${Number(amb).toFixed(4)}`;
  if (ambKey !== L.ambKey) { L.settled = false; L.ambKey = ambKey; L.settleAge = 0; }
  L.settleAge = (L.settleAge || 0) + dt;
  if (!L.settled && (L.settleAge > 0.8 || (Math.abs(L.curAmb - amb) < 0.01 && Math.abs(L.curAmb - prevAmb) < 0.008))) L.settled = true;
  L.hemi.color.set(preset.sky).multiply(L.curColor);
  L.hemi.groundColor.set(preset.ground);
  L.hemi.intensity = L.curAmb * 2.2;
  L.amb.color.copy(L.curColor); L.amb.intensity = L.curAmb * 0.6;
  L.dir.intensity = preset.dir * Math.min(1, L.curAmb / Math.max(0.05, preset.factor * 0.6)) * 0.6;
  app.renderer.setClearColor(preset.clear);

  // flicker + per-frame lamp look
  const lamps = [];
  for (const r of app.objects.values()) if (r.lamp) {
    lamps.push(r);
    if (r.obj.data.light.flicker && r.obj.data.light.on) {
      const f = 0.85 + 0.15 * Math.sin(time * 13 + r.lamp.flickerSeed) * Math.sin(time * 7.3 + r.lamp.flickerSeed * 2);
      r.lamp.flick = f; refreshLamp(r, f);
    } else r.lamp.flick = 1;
  }
  // reassign real lights every 10 frames (cheap): score = intensity*range / distance
  // Prefer lamps in visible rooms (current + rooms seen through a doorway).
  if (L.frame++ % 10 === 0) {
    const cam = app.camera.position;
    const vis = new Set();
    for (const [id, rr] of app.roomRuntime) if (rr.group.visible) vis.add(id);
    if (!vis.size && app.currentRoomId) vis.add(app.currentRoomId);
    const scored = lamps.filter((r) => r.obj.data.light.on && (vis.size === 0 || vis.has(r.obj.roomId) || r.root.visible)).map((r) => {
      const p = lampWorldPos(r, new THREE.Vector3());
      const dist = Math.max(0.5, p.distanceTo(cam));
      const sameRoom = r.obj.roomId === app.currentRoomId ? 2 : 1;
      return { r, p, score: (r.obj.data.light.intensity * r.obj.data.light.range * sameRoom) / dist };
    }).sort((a, b) => b.score - a.score);
    L.assigned = L.pool.map((_, i) => scored[i]?.r || null);
  }
  let shadowCasterNear = false;
  L.pool.forEach((p, i) => {
    const r = L.assigned[i];
    if (!r || !r.obj.data.light.on || !app.objects.has(r.obj.id) || !r.root.visible) { p.intensity = 0; return; }
    const li = r.obj.data.light;
    lampWorldPos(r, tmp); p.position.copy(tmp);
    p.color.set(li.color);
    p.distance = li.range;
    p.decay = 1.6;
    p.intensity = li.intensity * 2.0 * (r.lamp.flick || 1);
    if (p.userData.shadowCaster) {
      const dist = tmp.distanceTo(app.camera.position);
      const near = dist < 10;
      p.castShadow = near;
      if (near) shadowCasterNear = true;
    }
  });
  // Static shadows: update only when the caster is near and either assignment/player moved or every 20 frames while moving.
  if (app.renderer.shadowMap.enabled && shadowCasterNear) {
    L.shadowTick = (L.shadowTick || 0) + 1;
    const caster = L.pool[0];
    const posKey = caster ? `${caster.position.x.toFixed(2)},${caster.position.z.toFixed(2)},${app.camera.position.x.toFixed(1)},${app.camera.position.z.toFixed(1)}` : '';
    if (posKey !== L.shadowKey || L.shadowTick % 20 === 1) {
      if (caster) caster.shadow.needsUpdate = true;
      L.shadowKey = posKey;
    }
  }
}

export function anyFlickerVisible() {
  for (const r of app.objects.values()) {
    if (r.lamp && r.root.visible && r.obj.data.light.on && r.obj.data.light.flicker) return true;
  }
  return false;
}

/** Soft flicker only needs ~25 Hz redraws; a 100 Hz display does not need a new frame every vsync. */
export function flickerWantsRender(now = performance.now(), interval = 40) {
  if (!anyFlickerVisible()) return false;
  if (now - (L.lastFlickerRender || 0) < interval) return false;
  L.lastFlickerRender = now;
  return true;
}
