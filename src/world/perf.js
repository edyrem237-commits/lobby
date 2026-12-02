// Distance LOD, adaptive pixel ratio, on-demand render policy, and the FPS / draw-call overlay.
import * as THREE from 'three';
import { app, requestRender } from '../state.js';
import { setPaperLod } from './objects.js';
import { visibleRooms } from './culling.js';
import { lightingNeedsUpdate, anyFlickerVisible } from './lighting.js';

const P = {
  renderCount: 0,
  skipped: 0,
  lastDrawCalls: 0,
  lastTriangles: 0,
  pixelRatio: 1,
  adaptiveScale: 1,
  lastCam: new THREE.Vector3(),
  lastYaw: 0,
  lastPitch: 0,
  frameTimes: [],
  force: false,
  lastQualityAuto: 0,
  lastReason: 'init',
};

export function perfState() {
  const s = app.doc?.settings || {};
  const perf = s.performance || {};
  return {
    renderCount: P.renderCount,
    skipped: P.skipped,
    lastDrawCalls: P.lastDrawCalls,
    lastTriangles: P.lastTriangles,
    pixelRatio: P.pixelRatio,
    adaptiveScale: P.adaptiveScale,
    culling: perf.culling !== false,
    adaptiveRes: perf.adaptiveRes !== false,
    pixelRatioCap: perf.pixelRatioCap ?? 1.5,
    maxLights: perf.maxLights ?? null,
    quality: s.quality,
    visibleRooms: visibleRooms(),
    force: P.force,
    lastReason: P.lastReason,
  };
}

export function setForceRender(v) { P.force = !!v; if (v) requestRender(); }

export function capForQuality(q, cap) {
  const hard = Number.isFinite(cap) ? cap : 1.5;
  if (q === 'low') return Math.min(hard, 1);
  return Math.min(hard, q === 'high' ? Math.max(hard, 1.5) : 1.5);
}

/** Resize the drawing buffer only when pixel ratio or CSS size actually changed.
 *  Three.js setPixelRatio/setSize clears the back buffer, which flashes black if
 *  nothing redraws before the browser presents the frame. Returns true if the buffer was reallocated. */
export function applyPixelRatio(renderer) {
  const s = app.doc?.settings;
  const cap = capForQuality(s?.quality, s?.performance?.pixelRatioCap ?? 1.5);
  const dpr = window.devicePixelRatio || 1;
  const adaptive = (s?.performance?.adaptiveRes !== false) ? P.adaptiveScale : 1;
  const pr = Math.max(0.6, Math.min(dpr, cap) * adaptive);
  const w = window.innerWidth, h = window.innerHeight;
  const prChanged = Math.abs(pr - (P.pixelRatio || 0)) > 0.01;
  const sizeChanged = P.viewW !== w || P.viewH !== h;
  if (prChanged || sizeChanged) {
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    P.pixelRatio = pr;
    P.viewW = w;
    P.viewH = h;
    requestRender();
    return true;
  }
  return false;
}

export function updateAdaptive(avgMs) {
  const s = app.doc?.settings?.performance;
  if (!s || s.adaptiveRes === false) { P.adaptiveScale = 1; return false; }
  const now = performance.now();
  // Cooldown + hysteresis so a single hitch does not hunt scale every 30 frames
  // (each hunt used to resize the canvas and flash a black frame).
  if (now - (P.lastAdaptiveAt || 0) < 1500) return false;
  let next = P.adaptiveScale;
  if (avgMs > 30) next = Math.max(0.6, P.adaptiveScale - 0.1);
  else if (avgMs > 24) next = Math.max(0.7, P.adaptiveScale - 0.05);
  else if (avgMs < 12 && P.adaptiveScale < 1) next = Math.min(1, P.adaptiveScale + 0.05);
  if (Math.abs(next - P.adaptiveScale) < 0.049) return false;
  P.adaptiveScale = next;
  P.lastAdaptiveAt = now;
  return true;
}

export function updateDistanceLod(camera, { build = false } = {}) {
  if (app.mode === 'model') return;
  if (build) {
    for (const rec of app.objects.values()) {
      if (rec.obj.type === 'paper') setPaperLod(rec, 'lo');
      if (rec.obj.type === 'flashcards' && rec.mesh) rec.mesh.visible = true;
      if (rec.lamp) for (const s of rec.lamp.sprites) s.visible = !!rec.obj.data.light.on;
    }
    return;
  }
  const cam = camera.position;
  const near = [];
  for (const rec of app.objects.values()) {
    if (!rec.root.visible) continue;
    const d = rec.root.position.distanceTo(cam);
    if (rec.obj.type === 'paper') {
      // Hysteresis: crossing 2.2 / 8 every few frames was reallocating and
      // uploading 640x840 paper textures on the main thread (a visible hitch).
      const lod = rec.lod || rec.res || 'lo';
      if (lod === 'far') {
        if (d < 6.5) setPaperLod(rec, 'lo');
      } else if (lod === 'hi') {
        if (d >= 8) setPaperLod(rec, 'far');
        else if (d > 3.0) setPaperLod(rec, 'lo');
        else near.push([d, rec]);
      } else {
        if (d >= 8) setPaperLod(rec, 'far');
        else if (d < 2.2) near.push([d, rec]);
        else setPaperLod(rec, 'lo');
      }
    }
    if (rec.obj.type === 'flashcards' && rec.mesh) rec.mesh.visible = d < 7;
    if (rec.obj.type === 'model' && rec.modelMesh && rec.proxy) {
      const tris = rec.triangles || rec.obj.data.triangles || 0;
      // Bounding-box stand-in when far, or sooner for very dense meshes (SwiftShader).
      const far = tris > 200000 ? 5 : tris > 80000 ? 8 : 14;
      const useProxy = d > far || (rec.obj.data.lodProxy && d > 6);
      rec.modelMesh.visible = !useProxy;
      rec.proxy.visible = useProxy;
    }
    if (rec.lamp) {
      const on = !!rec.obj.data.light.on;
      for (const s of rec.lamp.sprites) s.visible = on && d < 14;
    }
  }
  near.sort((a, b) => a[0] - b[0]);
  const hi = new Set(near.slice(0, 6).map((x) => x[1]));
  for (const rec of hi) setPaperLod(rec, 'hi');
}

export function cameraMoved(camera, player) {
  const pos = camera.position;
  const moved = pos.distanceToSquared(P.lastCam) > 1e-6
    || Math.abs((player?.yaw ?? 0) - P.lastYaw) > 1e-4
    || Math.abs((player?.pitch ?? 0) - P.lastPitch) > 1e-4;
  if (moved) { P.lastCam.copy(pos); P.lastYaw = player?.yaw ?? 0; P.lastPitch = player?.pitch ?? 0; }
  return moved;
}

export function shouldRender({ tweens, carrying, heldMoving, buildMoving, highlightsOn, editorOpen }) {
  let reason = null;
  if (P.force) reason = 'force';
  else if (app.needsRender) reason = 'needsRender';
  else if (tweens) reason = 'tweens';
  else if (carrying) reason = 'carrying';
  else if (heldMoving) reason = 'heldMoving';
  else if (buildMoving) reason = 'buildMoving';
  else if (editorOpen) reason = 'editor';
  else if (highlightsOn) reason = 'highlights';
  else if (lightingNeedsUpdate()) reason = 'lighting';
  else if (anyFlickerVisible()) reason = 'flicker';
  if (reason) { P.lastReason = reason; return true; }
  P.lastReason = 'idle';
  return false;
}

export function noteRendered(renderer, dt) {
  app.needsRender = false;
  P.renderCount++;
  P.lastDrawCalls = renderer.info.render.calls;
  P.lastTriangles = renderer.info.render.triangles;
  if (dt) {
    P.frameTimes.push(dt);
    if (P.frameTimes.length > 90) P.frameTimes.shift();
  }
}

export function noteSkipped() { P.skipped++; }

export function avgFrameMs() {
  if (!P.frameTimes.length) return 16;
  return P.frameTimes.reduce((a, b) => a + b, 0) / P.frameTimes.length;
}

export function overlayText() {
  const avg = avgFrameMs();
  const fpsN = avg > 0 ? 1 / avg : 0;
  const rooms = visibleRooms();
  return `${fpsN.toFixed(0)} fps · ${P.lastDrawCalls} draws · ${P.lastTriangles} tris · ${app.objects.size} objects · ${rooms.length} rooms`;
}

// store dt in seconds (same as tick)
export function recordDt(dt) {
  P.frameTimes.push(dt);
  if (P.frameTimes.length > 90) P.frameTimes.shift();
}

export { P as perfInternal };
