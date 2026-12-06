// Distance LOD, adaptive pixel ratio, on-demand render policy, quality presets, and the F3 profiler.
import * as THREE from 'three';
import { app, requestRender } from '../state.js';
import { setPaperLod } from './objects.js';
import { visibleRooms } from './culling.js';
import { lightingNeedsUpdate, flickerWantsRender, setQuality, applyShadows } from './lighting.js';

const P = {
  renderCount: 0,
  skipped: 0,
  lastDrawCalls: 0,
  lastTriangles: 0,
  lastTextures: 0,
  lastGeometries: 0,
  pixelRatio: 1,
  adaptiveScale: 1,
  lastCam: new THREE.Vector3(),
  lastYaw: 0,
  lastPitch: 0,
  frameTimes: [],
  force: false,
  continuous: false,
  lastQualityAuto: 0,
  lastReason: 'init',
  systems: { physics: 0, lighting: 0, lod: 0, culling: 0, render: 0, ui: 0, autosave: 0, other: 0 },
};

export const QUALITY_PRESETS = {
  auto:   { quality: 'auto',   pixelRatioCap: 1.5, adaptiveRes: true,  shadows: false },
  low:    { quality: 'low',    pixelRatioCap: 1,   adaptiveRes: true,  shadows: false },
  medium: { quality: 'medium', pixelRatioCap: 1.5, adaptiveRes: true,  shadows: false },
  high:   { quality: 'high',   pixelRatioCap: 2,   adaptiveRes: false, shadows: true  },
  ultra:  { quality: 'ultra',  pixelRatioCap: 3,   adaptiveRes: false, shadows: true  },
};

export function perfState() {
  const s = app.doc?.settings || {};
  const perf = s.performance || {};
  return {
    renderCount: P.renderCount,
    skipped: P.skipped,
    lastDrawCalls: P.lastDrawCalls,
    lastTriangles: P.lastTriangles,
    lastTextures: P.lastTextures,
    lastGeometries: P.lastGeometries,
    pixelRatio: P.pixelRatio,
    adaptiveScale: P.adaptiveScale,
    culling: perf.culling !== false,
    adaptiveRes: perf.adaptiveRes !== false,
    pixelRatioCap: perf.pixelRatioCap ?? 1.5,
    maxLights: perf.maxLights ?? null,
    quality: s.quality,
    qualityPreset: perf.qualityPreset || 'auto',
    visibleRooms: visibleRooms(),
    force: P.force,
    continuous: P.continuous,
    lastReason: P.lastReason,
    renderMode: P.continuous || P.force ? 'continuous' : 'on-demand',
    systems: { ...P.systems },
    avgMs: avgFrameMs() * 1000,
  };
}

export function setForceRender(v) { P.force = !!v; if (v) requestRender(); }
export function setContinuous(v) { P.continuous = !!v; if (v) requestRender(); return P.continuous; }
export function isContinuous() { return P.continuous; }

export function capForQuality(q, cap) {
  const hard = Number.isFinite(cap) ? cap : 1.5;
  if (q === 'low') return Math.min(hard, 1);
  if (q === 'high' || q === 'ultra') return hard;
  return Math.min(hard, 1.5);
}

export function applyQualityPreset(name, { resize } = {}) {
  const key = String(name || 'auto').toLowerCase();
  const preset = QUALITY_PRESETS[key] || QUALITY_PRESETS.auto;
  const s = app.doc.settings;
  s.performance = s.performance || {};
  s.quality = preset.quality;
  s.performance.qualityPreset = key;
  s.performance.pixelRatioCap = preset.pixelRatioCap;
  s.performance.adaptiveRes = preset.adaptiveRes;
  s.lighting = s.lighting || {};
  s.lighting.shadows = preset.shadows;
  if (!preset.adaptiveRes) P.adaptiveScale = 1;
  try { localStorage.setItem('lobby.qualityHint', preset.quality === 'auto' ? 'medium' : preset.quality); } catch {}
  setQuality(s.quality);
  applyShadows();
  if (typeof resize === 'function') resize();
  requestRender();
  return { preset: key, ...preset, pixelRatioCap: s.performance.pixelRatioCap };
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
  if (build) {
    for (const rec of app.objects.values()) {
      if (rec.obj.type === 'paper') setPaperLod(rec, 'lo');
      if ((rec.obj.type === 'flashcards' || rec.obj.type === 'notebook') && rec.mesh) rec.mesh.visible = true;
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
    if ((rec.obj.type === 'flashcards' || rec.obj.type === 'notebook') && rec.mesh) rec.mesh.visible = d < 7;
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
  if (P.force || P.continuous) reason = P.force ? 'force' : 'continuous';
  else if (app.needsRender) reason = 'needsRender';
  else if (tweens) reason = 'tweens';
  else if (carrying) reason = 'carrying';
  else if (heldMoving) reason = 'heldMoving';
  else if (buildMoving) reason = 'buildMoving';
  else if (editorOpen) reason = 'editor';
  else if (highlightsOn) reason = 'highlights';
  else if (lightingNeedsUpdate()) reason = 'lighting';
  else if (flickerWantsRender()) reason = 'flicker';
  if (reason) { P.lastReason = reason; return true; }
  P.lastReason = 'idle';
  return false;
}

export function noteRendered(renderer, dt) {
  app.needsRender = false;
  P.renderCount++;
  P.lastDrawCalls = renderer.info.render.calls;
  P.lastTriangles = renderer.info.render.triangles;
  P.lastTextures = renderer.info.memory.textures;
  P.lastGeometries = renderer.info.memory.geometries;
  if (dt) {
    P.frameTimes.push(dt);
    if (P.frameTimes.length > 90) P.frameTimes.shift();
  }
}

export function noteSystems(partial) {
  Object.assign(P.systems, partial);
}

export function noteAutosaveMs(ms) { P.systems.autosave = ms; }

export function noteSkipped() { P.skipped++; }

export function avgFrameMs() {
  if (!P.frameTimes.length) return 16 / 1000;
  return P.frameTimes.reduce((a, b) => a + b, 0) / P.frameTimes.length;
}

export function overlayText() {
  const avg = avgFrameMs();
  const fpsN = avg > 0 ? 1 / avg : 0;
  const rooms = visibleRooms();
  return `${fpsN.toFixed(0)} fps · ${P.lastDrawCalls} draws · ${P.lastTriangles} tris · ${app.objects.size} objects · ${rooms.length} rooms`;
}

export function recordDt(dt) {
  P.frameTimes.push(dt);
  if (P.frameTimes.length > 90) P.frameTimes.shift();
}

function fmtMs(v) { return (v || 0).toFixed(2); }

export function updateProfilerPanel() {
  const el = document.getElementById('fps');
  if (!el || el.classList.contains('hidden')) return;
  const avg = avgFrameMs();
  const fpsN = avg > 0 ? 1 / avg : 0;
  const s = app.doc?.settings || {};
  const perf = s.performance || {};
  const mode = P.continuous || P.force ? 'continuous' : 'on-demand';
  const preset = perf.qualityPreset || s.quality || 'auto';
  const head = document.getElementById('fpsHead');
  if (head) {
    head.textContent = `${fpsN.toFixed(0)} fps  ·  ${(avg * 1000).toFixed(1)} ms  ·  ${P.lastDrawCalls} draws  ·  ${P.lastTriangles} tris`;
  } else {
    el.textContent = overlayText();
    return;
  }
  const mem = document.getElementById('fpsMem');
  if (mem) {
    mem.textContent = `${P.lastTextures} textures  ·  ${P.lastGeometries} geometries  ·  pr ${P.pixelRatio.toFixed(2)} (cap ${Number(perf.pixelRatioCap ?? 1.5).toFixed(2)}, adaptive ${P.adaptiveScale.toFixed(2)})  ·  ${s.quality || 'medium'} / ${preset}  ·  ${mode}  ·  ${P.lastReason}`;
  }
  const sys = document.getElementById('fpsSystems');
  if (sys) {
    const rows = ['physics', 'lighting', 'lod', 'culling', 'render', 'ui', 'autosave']
      .map((k) => `<div>${k}</div><div class="bar"><i style="width:${Math.min(100, (P.systems[k] || 0) / 16.6 * 100)}%"></i></div><div>${fmtMs(P.systems[k])} ms</div>`)
      .join('');
    sys.innerHTML = rows;
  }
  const graph = document.getElementById('fpsGraph');
  if (graph && graph.getContext) {
    const ctx = graph.getContext('2d');
    const w = graph.width, h = graph.height;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(0, 0, w, h);
    const times = P.frameTimes;
    if (times.length) {
      const max = Math.max(33, ...times.map((t) => t * 1000));
      ctx.strokeStyle = '#4fb3ff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      times.forEach((t, i) => {
        const x = (i / Math.max(1, times.length - 1)) * (w - 2) + 1;
        const y = h - 2 - (Math.min(max, t * 1000) / max) * (h - 4);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      const y16 = h - 2 - (16.6 / max) * (h - 4);
      ctx.strokeStyle = 'rgba(255,255,255,0.25)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(0, y16); ctx.lineTo(w, y16); ctx.stroke();
      ctx.setLineDash([]);
    }
  }
  const sel = document.getElementById('fpsPreset');
  if (sel && sel.value !== preset && QUALITY_PRESETS[preset]) sel.value = preset;
  const tog = document.getElementById('fpsContinuous');
  if (tog) tog.checked = !!P.continuous;
}

export function bindProfilerControls({ applyPreset, onContinuous } = {}) {
  const sel = document.getElementById('fpsPreset');
  if (sel && !sel.dataset.bound) {
    sel.dataset.bound = '1';
    sel.addEventListener('change', () => applyPreset?.(sel.value));
  }
  const tog = document.getElementById('fpsContinuous');
  if (tog && !tog.dataset.bound) {
    tog.dataset.bound = '1';
    tog.addEventListener('change', () => onContinuous?.(tog.checked));
  }
}

export { P as perfInternal };
