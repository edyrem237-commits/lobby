// Portable typewriter: Fallout-style terminal zoom, animated typebars, ink on paper.
import * as THREE from 'three';
import { app, requestRender } from '../state.js';
import { toast, show } from './dom.js';
import { docToText, textToDoc, escapeHTML, nowISO } from '../util.js';
import { twKeyId, TW_SHIFT, TW_UNSHIFT } from '../world/furniture.js';
import { newPaper } from '../interact.js';
import { storeTransform } from '../world/objects.js';
import { player } from '../player.js';
import {
  playSfx, unlockTypewriterAudio, clearSfxLog, getSfxLog, renderSfxDemoWavBase64,
} from '../audio/typewriterSfx.js';
import { paintLayers } from '../world/boardRender.js';
import { PAPER_ART } from '../save/schema.js';

const $ = (id) => document.getElementById(id);

const S = {
  rec: null,
  paper: null,
  overlay: null,
  lines: [''],
  visual: { col: 0, line: 0, carriageX: 0 },
  ink: [],
  cam: null,
  flights: [],
  feed: null,
  shiftHeld: false,
  lastTypeAt: 0,
  pageFull: false,
  wasBusy: false,
  dirtyPaper: false,
  lastStrikes: [],
};

function soundsOn() {
  return app.doc?.settings?.typewriter?.click !== false;
}

function unlockAudio() { unlockTypewriterAudio(); }

function sfx(kind, at, extra = {}) {
  return playSfx(kind, { enabled: soundsOn(), at, ...extra });
}

function ensureGestureUnlock() {
  const once = () => { unlockAudio(); window.removeEventListener('pointerdown', once, true); window.removeEventListener('keydown', once, true); };
  window.addEventListener('pointerdown', once, true);
  window.addEventListener('keydown', once, true);
}

export function initTypewriter() {
  app._closeTypewriter = closeTypewriter;
  S.overlay = $('typewriter');
  $('twDone')?.addEventListener('click', () => closeTypewriter());
  $('twNew')?.addEventListener('click', () => feedNewPaper());
  $('twEject')?.addEventListener('click', () => ejectPaper());
  $('twSound')?.addEventListener('change', (e) => {
    if (!app.doc.settings.typewriter) app.doc.settings.typewriter = { click: true };
    app.doc.settings.typewriter.click = !!e.target.checked;
  });
  window.addEventListener('resize', () => { if (app.mode === 'typewriter' && S.rec) applyTerminalPose(S.rec); });
  ensureGestureUnlock();
}

export function isTypewriter(obj) {
  return obj?.type === 'furniture' && obj.data?.kind === 'typewriter';
}

export function typewriterState() {
  const r = S.rec?.rig;
  return {
    open: !!S.rec && (app.mode === 'typewriter' || !!S.cam),
    zoom: !!S.cam,
    mode: app.mode,
    recId: S.rec?.obj.id || null,
    paperId: S.paper?.obj.id || null,
    text: S.lines.join('\n'),
    col: S.visual.col,
    line: S.visual.line,
    carriageX: r ? r.carriage.position.x : 0,
    carriageTarget: r ? r.carriageXFor(S.visual.col) : 0,
    charPitch: r ? r.charPitch : 0,
    lastStrikes: S.lastStrikes.slice(),
    busy: isTypewriterBusy(),
    pageFull: S.pageFull,
    flights: S.flights.length,
    maxLines: r ? r.maxLines : 0,
    cols: r ? r.cols : 0,
  };
}

export function isTypewriterBusy() {
  return app.mode === 'typewriter' || !!S.cam || S.flights.length > 0 || !!S.feed;
}

function trailingRender() {
  requestRender();
  requestAnimationFrame(() => requestRender());
}

export function openTypewriter(rec) {
  if (!rec || rec.obj?.type !== 'furniture' || rec.obj.data?.kind !== 'typewriter') return;
  if (app.mode === 'typewriter' && S.rec === rec) return;
  if (app.mode === 'typewriter') closeTypewriter(true);
  unlockAudio();
  S.rec = rec;
  S.paper = null;
  S.lines = [''];
  S.visual = { col: 0, line: 0, carriageX: rec.rig.carriageXFor(0) };
  S.ink = [];
  S.flights = [];
  S.feed = null;
  S.pageFull = false;
  S.lastStrikes = [];
  rec.rig.carriage.position.x = S.visual.carriageX;
  rec.rig.paperGroup.rotation.x = 0;
  rec.rig.basket.position.y = rec.rig.basketY0;
  rec.rig.setShiftPress(0);
  app.mode = 'typewriter';
  document.exitPointerLock?.();
  show('typewriter', true);
  const snd = $('twSound'); if (snd) snd.checked = app.doc?.settings?.typewriter?.click !== false;
  hideHover();
  updateHud();
  refreshPick();
  startCamTween(rec, true);
  requestRender();
}

function hideHover() {
  const tip = $('tooltip');
  if (tip) { tip.classList.add('hidden'); tip.textContent = ''; }
}

export function closeTypewriter(immediate = false) {
  settleFeed();
  settleFlights();
  writeBack();
  clearPaperMesh();
  resetRig();
  S.paper = null;
  S.lines = [''];
  S.ink = [];
  S.pageFull = false;
  const rec = S.rec;
  show('typewriter', false);
  if (immediate) {
    S.cam = null;
    S.rec = null;
    if (app.mode === 'typewriter') app.mode = 'walk';
    trailingRender();
    return;
  }
  if (rec) startCamTween(rec, false, () => {
    S.rec = null;
    if (app.mode === 'typewriter') app.mode = 'walk';
    app.ui?.resumeWalk?.();
    trailingRender();
  });
  else if (app.mode === 'typewriter') { app.mode = 'walk'; app.ui?.resumeWalk?.(); }
  requestRender();
}

function resetRig() {
  const r = S.rec?.rig;
  if (!r) return;
  r.carriage.position.x = r.carriageXFor(0);
  r.paperGroup.rotation.x = 0;
  r.roller.rotation.x = 0;
  if (r.leverRestQ) r.lever.quaternion.copy(r.leverRestQ);
  else r.lever.rotation.z = r.leverRest;
  r.ribbon.position.y = r.ribbonY0;
  r.basket.position.y = r.basketY0;
  r.setShiftPress(0);
  for (const k of Object.keys(r.keys)) r.setKeyPress(k, 0);
  for (let i = 0; i < r.bars.length; i++) r.setBarT(i, 0);
}

function clearPaperMesh() {
  const g = S.rec?.rig?.paperGroup;
  if (!g) return;
  while (g.children.length) {
    const ch = g.children[0];
    g.remove(ch);
    ch.geometry?.dispose?.();
    if (ch.material && !ch.material.userData?.shared) {
      ch.material.map?.dispose?.();
      ch.material.dispose?.();
    }
  }
}

function worldFromLocal(rec, local) {
  rec.root.updateWorldMatrix(true, false);
  return local.clone().applyMatrix4(rec.root.matrixWorld);
}

function terminalPose(rec) {
  // 3/4 front-right, high enough to read the standing sheet and see the typebar strike.
  const pos = worldFromLocal(rec, new THREE.Vector3(0.12, 0.37, 0.42));
  const at = worldFromLocal(rec, new THREE.Vector3(0.0, 0.27, -0.02));
  const quat = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(pos, at, new THREE.Vector3(0, 1, 0)));
  return { pos, quat };
}

function applyTerminalPose(rec) {
  const { camera } = app;
  const pose = terminalPose(rec);
  camera.position.copy(pose.pos);
  camera.quaternion.copy(pose.quat);
}

function startCamTween(rec, inward, done) {
  const { camera } = app;
  const fromPos = camera.position.clone();
  const fromQuat = camera.quaternion.clone();
  const pose = terminalPose(rec);
  const toPos = inward ? pose.pos : camera.position.clone();
  const toQuat = inward ? pose.quat : camera.quaternion.clone();
  if (!inward) {
    toPos.copy(player.pos);
    toPos.y += player.eye;
    toQuat.setFromEuler(new THREE.Euler(player.pitch, player.yaw, 0, 'YXZ'));
  }
  S.cam = { fromPos, fromQuat, toPos, toQuat, t: 0, dur: inward ? 0.55 : 0.4, done };
}

function easeInOut(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }

function tickCam(dt) {
  if (!S.cam) return;
  S.cam.t += dt / S.cam.dur;
  const k = easeInOut(Math.min(1, S.cam.t));
  app.camera.position.lerpVectors(S.cam.fromPos, S.cam.toPos, k);
  app.camera.quaternion.slerpQuaternions(S.cam.fromQuat, S.cam.toQuat, k);
  if (S.cam.t >= 1) {
    const d = S.cam.done;
    S.cam = null;
    d?.();
  }
}

export function onTypewriterKey(e) {
  if (app.mode !== 'typewriter') return false;
  unlockAudio();
  if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.key === 'Shift') {
    if (e.type === 'keydown') depressShift(true);
    if (e.type === 'keyup') depressShift(false);
    if (e.key === 'Shift') return true;
  }
  if (e.type === 'keyup') return e.key === 'Escape' || e.key === 'Enter' || e.key === 'Backspace' || e.key.length === 1;
  if (e.repeat) {
    const now = performance.now();
    if (now - S.lastTypeAt < 90) { e.preventDefault(); return true; }
    S.lastTypeAt = now;
  } else {
    S.lastTypeAt = performance.now();
  }
  if (e.key === 'Escape') { e.preventDefault(); closeTypewriter(); return true; }
  if (e.key === 'Enter') { e.preventDefault(); enqueueReturn(); return true; }
  if (e.key === 'Backspace') { e.preventDefault(); enqueueBackspace(); return true; }
  if (e.key === 'Tab') { e.preventDefault(); enqueueChar(' '); enqueueChar(' '); enqueueChar(' '); enqueueChar(' '); return true; }
  if (e.key.length === 1) { e.preventDefault(); enqueueChar(e.key); return true; }
  return false;
}

function depressShift(on) {
  S.shiftHeld = on;
  const r = S.rec?.rig;
  if (!r) return;
  r.setShiftPress(on ? 1 : 0);
  r.basket.position.y = r.basketY0 + (on ? 0.006 : 0);
  requestRender();
}

function supportedChar(ch) {
  if (ch === ' ') return true;
  const id = twKeyId(ch);
  return id !== undefined && id !== '' && (id === ' ' || S.rec.rig.barIndex(ch) >= 0 || S.rec.rig.keys[id]);
}

function enqueueChar(ch) {
  if (!S.rec || S.feed?.kind === 'out') return false;
  if (!supportedChar(ch)) return false;
  if (S.pageFull) { toast('Page is full — feed a new paper or eject'); return false; }
  const r = S.rec.rig;
  if (ch !== ' ' && S.visual.col >= r.cols) {
    sfx('bell', 'margin');
    toast('Margin');
    return false;
  }
  if (ch === ' ' && S.visual.col >= r.cols) return false;
  const isShifted = !!(TW_UNSHIFT[ch] || (ch.length === 1 && ch !== ch.toLowerCase()));
  const col = S.visual.col;
  const line = S.visual.line;
  const row = (S.lines[line] || '').padEnd(col, ' ');
  S.lines[line] = row.slice(0, col) + ch + row.slice(col + 1);
  S.visual.col = col + 1;
  const bar = r.barIndex(ch);
  pressKeycap(ch);
  if (ch !== ' ' && bar >= 0) {
    S.lastStrikes.push({ ch, index: bar, col, line });
    if (S.lastStrikes.length > 120) S.lastStrikes.shift();
    S.flights.push({ kind: 'bar', i: bar, t: 0, dur: 0.11, hold: 0.03, ink: { ch, col, line }, shift: isShifted });
  } else {
    S.flights.push({ kind: 'space', t: 0, dur: 0.08 });
  }
  S.flights.push({ kind: 'carriage', from: r.carriage.position.x, to: r.carriageXFor(S.visual.col), t: 0, dur: 0.07 });
  if (ch === ' ') {
    sfx('space', 'press');
    sfx('ratchet', 'advance');
  } else {
    sfx('clack', 'press');
  }
  if (S.visual.col === r.bellCol) sfx('bell', 'margin');
  if (S.visual.col >= r.cols) sfx('bell', 'margin');
  S.dirtyPaper = true;
  paintPaper();
  updateHud();
  requestRender();
  return true;
}

function enqueueBackspace() {
  if (!S.rec || S.feed?.kind === 'out') return;
  if (S.visual.col <= 0) {
    if (S.visual.line <= 0) return;
    // Beginning of line: step to the end of the previous line (clamped to last typed / margin).
    S.visual.line -= 1;
    const prev = S.lines[S.visual.line] || '';
    S.visual.col = Math.min(S.rec.rig.cols, prev.length);
    S.pageFull = false;
  } else {
    S.visual.col -= 1;
    const line = S.visual.line;
    const row = S.lines[line] || '';
    S.lines[line] = row.slice(0, S.visual.col) + row.slice(S.visual.col + 1);
    S.ink = S.ink.filter((s) => !(s.line === line && s.col === S.visual.col));
    S.dirtyPaper = true;
  }
  const r = S.rec.rig;
  S.flights.push({ kind: 'carriage', from: r.carriage.position.x, to: r.carriageXFor(S.visual.col), t: 0, dur: 0.08 });
  alignPaper();
  sfx('clack', 'press');
  sfx('ratchet', 'advance');
  updateHud();
  requestRender();
}

function enqueueReturn() {
  if (!S.rec || S.feed?.kind === 'out') return;
  const r = S.rec.rig;
  if (S.visual.line + 1 >= r.maxLines) {
    S.pageFull = true;
    toast('Page is full — feed a new paper or eject');
    updateHud();
    requestRender();
    return;
  }
  S.visual.line += 1;
  S.visual.col = 0;
  while (S.lines.length <= S.visual.line) S.lines.push('');
  S.flights.push({ kind: 'return', t: 0, dur: 0.35, fromX: r.carriage.position.x });
  sfx('return', 'press');
  updateHud();
  requestRender();
}

function pressKeycap(ch) {
  const r = S.rec.rig;
  const id = ch === ' ' ? ' ' : twKeyId(ch);
  const k = r.keys[id];
  if (!k) return;
  S.flights.push({ kind: 'key', id, t: 0, dur: 0.1 });
}

function paintPaper() {
  const rec = S.rec;
  if (!rec) return;
  const mesh = rec.rig.paperGroup.children[0];
  if (!mesh || !mesh.userData.canvas) return;
  const { canvas: cv, ctx: g, lineH, pad, cw } = mesh.userData;
  const W = cv.width, H = cv.height;
  g.fillStyle = '#f7f1e6';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#14110e';
  g.font = `700 ${Math.floor(lineH * 0.82)}px "Courier New", Courier, monospace`;
  g.textBaseline = 'alphabetic';
  g.textAlign = 'left';
  // Draw the committed lines only. Overstriking jittered ink on top of the same
  // glyphs muddied "World" into an unreadable smear at terminal-camera size.
  for (let i = 0; i < S.lines.length; i++) {
    g.fillText(S.lines[i] || '', pad, pad + (i + 0.78) * lineH);
  }
  const layers = S.paper?.obj?.data?.layers;
  if (layers?.length) {
    g.save();
    g.setTransform(W / PAPER_ART.w, 0, 0, H / PAPER_ART.h, 0, 0);
    paintLayers(g, layers);
    g.restore();
  }
  if (mesh.material.map) mesh.material.map.needsUpdate = true;
  S.dirtyPaper = false;
}

function alignPaper() {
  const r = S.rec?.rig;
  if (!r) return;
  if (S.feed) return;
  // Path is fixed in roller space (strike on the front, standing sheet vertical).
  // Slide UVs so the current line sits at the strike; do not rotate the sheet away.
  r.paperGroup.rotation.x = 0;
  const mesh = r.paperGroup.children[0];
  const fs = mesh?.geometry?.userData?.fs;
  if (!mesh || !fs) return;
  const { pad, lineH, canvasH } = paperMetrics(r);
  const uv = mesh.geometry.attributes.uv;
  const line = S.visual.line;
  for (let i = 0; i < uv.count; i++) {
    const yTex = (pad + (fs[i] + line + 0.55) * lineH) / canvasH;
    uv.setY(i, 1 - yTex);
  }
  uv.needsUpdate = true;
}

/** View-space path, fixed in roller space (not rotated as lines advance).
 *  f=0 is the strike on the front face of the platen, toward the typist.
 *  f>0 is later (incoming paper, down the front of the roller).
 *  f<0 peels almost immediately above the strike into a nearly vertical
 *  sheet facing the typist, so recent lines are readable above the platen. */
function paperPath(r, f) {
  const R = r.platenR + 0.0026;
  const strikeTheta = 1.15; // faces the typist, in the band between bail and ribbon
  // Peel in the blank gap between the current line (glyph tops ≈ f -0.45) and the
  // previous line (glyph bottoms ≈ f -0.77) so neither word is stretched on the neck.
  const fPeel = -0.58;
  const peelTheta = strikeTheta + fPeel * r.lineAngle;
  const theta = strikeTheta + f * r.lineAngle;
  if (f >= fPeel) {
    return new THREE.Vector3(0, R * Math.cos(theta), R * Math.sin(theta));
  }
  const leaveY = R * Math.cos(peelTheta);
  const leaveZ = R * Math.sin(peelTheta);
  const lean = 0.10;
  const tLine = fPeel - f;
  const lift = 0.034; // rise above the bail before the previous line lands
  const rise = lift * Math.min(1, tLine / 0.12);
  const along = rise + tLine * r.sheetPitch;
  return new THREE.Vector3(0, leaveY + Math.cos(lean) * along, leaveZ - Math.sin(lean) * along);
}

function curvedPaperGeo(r, line = 0) {
  const W = r.paperWidth + 0.03;
  const segs = 140;
  const f0 = -8; // standing sheet above the platen, in view-space lines
  const f1 = 6;  // incoming paper down the front of the roller
  const geo = new THREE.PlaneGeometry(W, 1, 1, segs);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const { pad, lineH, cw, canvasH, canvasW } = paperMetrics(r);
  const fs = [];
  for (let i = 0; i < pos.count; i++) {
    const v = uv.getY(i); // PlaneGeometry: v=0 bottom, v=1 top
    const f = f0 + (1 - v) * (f1 - f0);
    fs.push(f);
    const p = paperPath(r, f);
    pos.setY(i, p.y);
    pos.setZ(i, p.z);
    const x = pos.getX(i);
    const col = (x + r.paperWidth / 2 - r.margin) / r.charPitch;
    uv.setX(i, (pad + col * cw) / canvasW);
    const yTex = (pad + (f + line + 0.55) * lineH) / canvasH;
    // CanvasTexture flipY=true: v=1 is the canvas top (y=0).
    uv.setY(i, 1 - yTex);
  }
  pos.needsUpdate = true;
  uv.needsUpdate = true;
  geo.computeVertexNormals();
  geo.userData = { f0, f1, fs };
  return geo;
}

function paperMetrics(r) {
  const lineH = 52;
  const pad = 24;
  const cw = 28;
  const canvasH = pad * 2 + lineH * (r.maxLines + 2);
  const canvasW = pad * 2 + cw * (r.cols + 2);
  return { lineH, pad, cw, canvasH, canvasW };
}

function makePaperMesh() {
  const r = S.rec.rig;
  const { lineH, pad, cw, canvasH, canvasW } = paperMetrics(r);
  const cv = document.createElement('canvas');
  cv.width = canvasW;
  cv.height = canvasH;
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = true;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  // Unlit so lighting / inverted normals cannot hide the ink.
  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(curvedPaperGeo(r), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;
  mesh.userData = { canvas: cv, ctx, lineH, pad, cw, canvasH, canvasW };
  return mesh;
}

function countDark(data, start, end, thresh = 300) {
  let n = 0;
  const a = Math.max(0, start) * 4, b = Math.min(data.length, end * 4);
  for (let i = a; i < b; i += 4) if (data[i] + data[i + 1] + data[i + 2] < thresh) n++;
  return n;
}

/** Inspect the 2D paper texture and the pixels actually drawn on screen in the sheet region. */
export function sampleSheetInk() {
  const rec = S.rec;
  const r = rec?.rig;
  const mesh = r?.paperGroup?.children[0];
  if (!mesh || !mesh.userData.canvas) return null;
  if (S.dirtyPaper) paintPaper();
  const { canvas: cv, ctx, lineH, pad, cw } = mesh.userData;
  const img = ctx.getImageData(0, 0, cv.width, cv.height);
  const darkAll = countDark(img.data, 0, img.data.length / 4);
  const lineBands = [];
  for (let line = 0; line < Math.max(S.lines.length, 1); line++) {
    const y0 = Math.max(0, Math.floor(pad + (line + 0.1) * lineH));
    const y1 = Math.min(cv.height, Math.ceil(pad + (line + 1.0) * lineH));
    const start = y0 * cv.width, end = y1 * cv.width;
    lineBands.push({ line, dark: countDark(img.data, start, end), y0, y1 });
  }
  const renderer = app.renderer, camera = app.camera, scene = app.scene;
  const view = { dark: 0, samples: [], width: 0, height: 0 };
  if (renderer && camera && scene) {
    rec.root.updateWorldMatrix(true, true);
    renderer.render(scene, camera);
    const src = renderer.domElement;
    const tmp = document.createElement('canvas');
    tmp.width = src.width; tmp.height = src.height;
    const g = tmp.getContext('2d', { willReadFrequently: true });
    g.drawImage(src, 0, 0);
    view.width = tmp.width; view.height = tmp.height;
    const v = new THREE.Vector3();
    const midCol = Math.max(0, Math.min((S.visual.col || 1) - 1, 4));
    const xLocal = -r.paperWidth / 2 + r.margin + (midCol + 0.5) * r.charPitch;
    const toSample = [];
    // Path is view-space: f=0 at the strike, f=-1 the previous line on the standing sheet.
    for (let df = 0; df <= Math.min(S.visual.line, 5); df++) {
      const f = -df;
      const p = paperPath(r, f);
      p.x = xLocal;
      r.paperGroup.localToWorld(p);
      toSample.push({ f, world: p, kind: df === 0 ? 'strike' : 'recent' });
    }
    const win = 18;
    for (const s of toSample) {
      v.copy(s.world).project(camera);
      const sx = Math.round((v.x * 0.5 + 0.5) * tmp.width);
      const sy = Math.round((-v.y * 0.5 + 0.5) * tmp.height);
      const x0 = Math.max(0, sx - win), y0 = Math.max(0, sy - win);
      const w = Math.min(tmp.width - x0, win * 2), h = Math.min(tmp.height - y0, win * 2);
      if (w < 2 || h < 2 || v.z < -1 || v.z > 1) {
        view.samples.push({ f: s.f, kind: s.kind, sx, sy, dark: 0, offscreen: true });
        continue;
      }
      const patch = g.getImageData(x0, y0, w, h).data;
      const dark = countDark(patch, 0, patch.length / 4, 280);
      view.dark += dark;
      view.samples.push({ f: s.f, kind: s.kind, sx, sy, dark, offscreen: false });
    }
  }
  return {
    canvas: { width: cv.width, height: cv.height, dark: darkAll, lineH, pad, cw, bands: lineBands },
    view,
    line: S.visual.line,
    col: S.visual.col,
    text: S.lines.join('\n'),
  };
}

function attachPaperMesh() {
  clearPaperMesh();
  const mesh = makePaperMesh();
  S.rec.rig.paperGroup.add(mesh);
  S.dirtyPaper = true;
  paintPaper();
  alignPaper();
}

function writeBack() {
  if (!S.paper) return;
  const text = S.lines.join('\n').replace(/[ \t]+\n/g, '\n').replace(/[ \t]+$/g, '');
  S.paper.obj.data.body = textToDoc(text);
  S.paper.obj.editedAt = nowISO();
  S.paper.syncLabel?.();
}

function loadFromPaper(paper) {
  S.paper = paper;
  const text = docToText(paper.obj?.data?.body || '');
  S.lines = text.length ? text.split('\n') : [''];
  S.visual.line = 0;
  S.visual.col = 0;
  S.ink = [];
  S.pageFull = S.lines.length > S.rec.rig.maxLines;
  if (S.lines.length > S.rec.rig.maxLines) S.lines = S.lines.slice(0, S.rec.rig.maxLines);
  S.rec.rig.carriage.position.x = S.rec.rig.carriageXFor(0);
  S.visual.carriageX = S.rec.rig.carriage.position.x;
  attachPaperMesh();
  updateHud();
}

function nearbyPapers(rec) {
  const origin = rec.root.position;
  return [...app.objects.values()].filter((r) => r.obj.type === 'paper' && r.root.position.distanceTo(origin) < 1.4);
}

export function feedPaper(paper) {
  if (!S.rec) return;
  settleFeed();
  settleFlights();
  if (S.paper) writeBack();
  S.feed = null;
  const rec = S.rec;
  const target = paper || nearbyPapers(rec)[0];
  if (!target) { toast('No paper nearby'); return; }
  S.pageFull = false;
  S.ink = [];
  loadFromPaper(target);
  S.feed = { t: 0, dur: 0.45, kind: 'in' };
  requestRender();
}

export function feedNewPaper() {
  if (!S.rec) return;
  settleFeed();
  settleFlights();
  if (S.paper) writeBack();
  const p = newPaper('Typed page');
  if (!p) { toast('Could not feed a new paper'); return; }
  const origin = S.rec.root.position;
  p.root.position.set(origin.x + 0.32, origin.y, origin.z + 0.02);
  p.root.rotation.set(-Math.PI / 2, S.rec.root.rotation.y, 0, 'YXZ');
  p.root.updateMatrixWorld(true);
  storeTransform(p);
  feedPaper(p);
}

export function ejectPaper() {
  if (!S.rec || !S.paper) return;
  settleFeed();
  settleFlights();
  writeBack();
  S.feed = { t: 0, dur: 0.4, kind: 'out' };
  requestRender();
}

function settleFeed() {
  if (!S.feed) return;
  S.feed.t = 1;
  tickFeed(0);
  alignPaper();
}

function tickFeed(dt) {
  if (!S.feed) return;
  const r = S.rec.rig;
  S.feed.t += dt / S.feed.dur;
  const k = easeInOut(Math.min(1, S.feed.t));
  if (S.feed.kind === 'in') {
    // View-space path stays unrotated; feed-in is a brief tilt that ends at 0.
    r.paperGroup.rotation.x = (1 - k) * 1.1;
  } else {
    r.paperGroup.rotation.x = -k * 1.2;
    if (S.feed.t >= 1) {
      writeBack();
      clearPaperMesh();
      S.paper = null;
      S.lines = [''];
      S.visual = { col: 0, line: 0, carriageX: r.carriageXFor(0) };
      r.carriage.position.x = S.visual.carriageX;
      r.paperGroup.rotation.x = 0;
      S.pageFull = false;
      updateHud();
    }
  }
  if (S.feed.t >= 1) S.feed = null;
}

function stampInk(job) {
  S.ink.push({ ch: job.ch, col: job.col, line: job.line, jx: Math.random() * 2 - 1, jy: Math.random() * 2 - 1 });
  S.dirtyPaper = true;
}

function tickFlights(dt) {
  const r = S.rec?.rig;
  if (!r) { S.flights = []; return; }
  const next = [];
  for (const f of S.flights) {
    f.t += dt / f.dur;
    if (f.kind === 'key') {
      const press = f.t < 0.5 ? f.t * 2 : Math.max(0, 1 - (f.t - 0.5) * 2);
      r.setKeyPress(f.id, press);
      if (f.t < 1) next.push(f);
      else r.setKeyPress(f.id, 0);
    } else if (f.kind === 'bar') {
      const swing = f.t < 0.7 ? f.t / 0.7 : 1 - ((f.t - 0.7) / 0.3) * 0.15;
      // hold near the strike so mid-swing / impact is readable
      const t = f.t < 1 ? (f.t < 0.55 ? f.t / 0.55 : f.t < 0.7 ? 1 : 1 - (f.t - 0.7) / 0.3) : 0;
      r.setBarT(f.i, Math.max(0, Math.min(1, t)));
      r.ribbon.position.y = r.ribbonY0 + (t > 0.5 && t < 1 ? 0.008 : 0);
      if (f.shift) r.basket.position.y = r.basketY0 + 0.006;
      // Stamp at the platen (visual t >= 0.95). Also catch a long
      // frame that jumped past the hold window so ink and the tack
      // cannot be skipped (normalized t 0.55 is the strike).
      if (!f.stamped && f.ink && (t >= 0.95 || f.t >= 0.55 * 0.95)) {
        stampInk(f.ink);
        f.stamped = true;
        sfx('tack', 'strike', { barT: Math.max(t, 0.95) });
        sfx('ratchet', 'advance');
      }
      if (f.t < 1) next.push(f);
      else {
        if (!f.stamped && f.ink) {
          stampInk(f.ink);
          f.stamped = true;
          sfx('tack', 'strike', { barT: 1 });
          sfx('ratchet', 'advance');
        }
        r.setBarT(f.i, 0);
        r.ribbon.position.y = r.ribbonY0;
        if (f.shift && !S.shiftHeld) r.basket.position.y = r.basketY0;
      }
    } else if (f.kind === 'space') {
      if (f.t < 1) next.push(f);
    } else if (f.kind === 'carriage') {
      const k = Math.min(1, f.t);
      r.carriage.position.x = f.from + (f.to - f.from) * (1 - Math.pow(1 - k, 2));
      S.visual.carriageX = r.carriage.position.x;
      if (f.t < 1) next.push(f);
      else r.carriage.position.x = f.to;
    } else if (f.kind === 'return') {
      const k = Math.min(1, f.t);
      const throwK = Math.sin(k * Math.PI);
      if (r.leverRestQ && r.leverHitQ) r.lever.quaternion.slerpQuaternions(r.leverRestQ, r.leverHitQ, throwK);
      else r.lever.rotation.z = r.leverRest + (r.leverHit - r.leverRest) * throwK;
      r.carriage.position.x = f.fromX + (r.carriageXFor(0) - f.fromX) * easeInOut(k);
      S.visual.carriageX = r.carriage.position.x;
      alignPaper();
      if (f.t < 1) next.push(f);
      else {
        if (r.leverRestQ) r.lever.quaternion.copy(r.leverRestQ);
        else r.lever.rotation.z = r.leverRest;
        r.carriage.position.x = r.carriageXFor(0);
        alignPaper();
      }
    }
  }
  S.flights = next;
  if (S.dirtyPaper) paintPaper();
}

export function settleFlights() {
  const r = S.rec?.rig;
  for (const f of S.flights) {
    if (f.kind === 'bar' && f.ink && !f.stamped) {
      stampInk(f.ink);
      f.stamped = true;
      sfx('tack', 'strike', { barT: 1 });
      sfx('ratchet', 'advance');
    }
    if (f.kind === 'key' && r) r.setKeyPress(f.id, 0);
    if (f.kind === 'bar' && r) r.setBarT(f.i, 0);
    if (f.kind === 'carriage' && r) r.carriage.position.x = f.to;
    if (f.kind === 'return' && r) {
      if (r.leverRestQ) r.lever.quaternion.copy(r.leverRestQ);
      else r.lever.rotation.z = r.leverRest;
      r.carriage.position.x = r.carriageXFor(0);
    }
  }
  S.flights = [];
  if (r) {
    r.ribbon.position.y = r.ribbonY0;
    if (!S.shiftHeld) r.basket.position.y = r.basketY0;
    if (r.leverRestQ) r.lever.quaternion.copy(r.leverRestQ);
    else r.lever.rotation.z = r.leverRest;
  }
  alignPaper();
  if (S.dirtyPaper) paintPaper();
  writeBack();
}

export function updateTypewriter(dt) {
  const busy = isTypewriterBusy();
  if (S.cam) tickCam(dt);
  if (S.feed) tickFeed(dt);
  if (S.flights.length) tickFlights(dt);
  if (S.dirtyPaper) paintPaper();
  if (busy && !isTypewriterBusy()) trailingRender();
  S.wasBusy = isTypewriterBusy();
}

function refreshPick() {
  const box = $('twPick');
  if (!box || !S.rec) return;
  const nearby = nearbyPapers(S.rec);
  box.innerHTML = '';
  if (S.paper || !nearby.length) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const h = document.createElement('h4'); h.textContent = 'Nearby paper'; box.appendChild(h);
  for (const rec of nearby) {
    const b = document.createElement('button');
    b.textContent = rec.obj.title || 'Untitled';
    b.onclick = () => feedPaper(rec);
    box.appendChild(b);
  }
}

function updateHud() {
  const r = S.rec?.rig;
  const title = $('twTitle');
  if (title) title.textContent = 'Typewriter';
  const meta = $('twMeta');
  const paperName = S.paper ? (S.paper.obj.title || 'Untitled') : 'No paper';
  const col = S.visual.col + 1;
  const line = S.visual.line + 1;
  const maxC = r?.cols ?? 0;
  const full = S.pageFull ? ' · PAGE FULL — feed or eject' : (S.visual.col >= maxC ? ' · margin' : '');
  if (meta) meta.textContent = `${paperName}  ·  Ln ${line}  Col ${col}/${maxC}${full}`;
  const hint = $('twHint');
  if (hint) hint.textContent = S.paper ? 'Type · Enter return · Backspace · Esc close' : 'New paper or pick one nearby · Esc close';
  refreshPick();
}

export const typewriterApi = {
    get rec() { return S.rec; },
    get paper() { return S.paper; },
    get lines() { return S.lines.slice(); },
    get visual() { return { ...S.visual }; },
    get pageFull() { return S.pageFull; },
    get cols() { return S.rec?.rig?.cols ?? 0; },
    get maxLines() { return S.rec?.rig?.maxLines ?? 0; },
    get busy() { return isTypewriterBusy(); },
    open: (id) => openTypewriter(app.objects.get(id)),
    close: (immediate) => closeTypewriter(immediate),
    feed: (id) => feedPaper(id ? app.objects.get(id) : undefined),
    feedNew: () => feedNewPaper(),
    eject: () => ejectPaper(),
    type(text) {
      settleFeed();
      for (const ch of String(text)) {
        if (ch === '\n') enqueueReturn();
        else enqueueChar(ch);
      }
    },
    backspace: () => enqueueBackspace(),
    newline: () => enqueueReturn(),
    settle: () => settleFlights(),
    poseStrike(ch = 'h', t = 0.62) {
      const r = S.rec?.rig;
      if (!r || !r.bars.length) return;
      const i = r.barIndex(ch) >= 0 ? r.barIndex(ch) : 0;
      r.setBarT(i, t);
      r.ribbon.position.y = r.ribbonY0 + 0.008;
    },
    poseReturn(t = 1) {
      const r = S.rec?.rig;
      if (!r) return;
      const k = Math.max(0, Math.min(1, t));
      if (r.leverRestQ && r.leverHitQ) r.lever.quaternion.slerpQuaternions(r.leverRestQ, r.leverHitQ, k);
      else r.lever.rotation.z = r.leverRest + (r.leverHit - r.leverRest) * k;
    },
    sheetInk: () => sampleSheetInk(),
    paperCanvas: () => {
      const mesh = S.rec?.rig?.paperGroup?.children[0];
      if (!mesh?.userData.canvas) return null;
      if (S.dirtyPaper) paintPaper();
      const cv = mesh.userData.canvas;
      return { width: cv.width, height: cv.height, dataURL: cv.toDataURL('image/png') };
    },
    barIndex: (ch) => S.rec?.rig?.barIndex(ch) ?? -1,
    keyId: (ch) => twKeyId(ch),
    supported: (ch) => (S.rec ? supportedChar(ch) : false),
    waitZoom: () => new Promise((res) => {
      const t = setInterval(() => { if (!S.cam) { clearInterval(t); res(); } }, 30);
    }),
    sfxLog: () => getSfxLog(),
    clearSfxLog: () => clearSfxLog(),
    soundsOn: () => soundsOn(),
    setSounds(on) {
      if (!app.doc.settings.typewriter) app.doc.settings.typewriter = { click: true };
      app.doc.settings.typewriter.click = !!on;
      const el = $('twSound');
      if (el) el.checked = !!on;
    },
    unlockAudio,
    renderSfxDemoWav: () => renderSfxDemoWavBase64(),
    step: (dt = 1 / 60) => updateTypewriter(dt),
    flights: () => S.flights.map((f) => ({ kind: f.kind, t: f.t, dur: f.dur, stamped: !!f.stamped })),
};

export { S as _typewriterState };
