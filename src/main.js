// Lobby: entry point. Wires renderer, loop, input, UI and the test API.
import * as THREE from 'three';
import { app, markDirty, requestRender } from './state.js';
import { player, look, stepPlayer, syncCamera, updateRoom, forwardVec, resolve, hSpeed, resetMotion, collides, RADIUS } from './player.js';
import { loadWorld, pulseHighlights, rebuildColliders, highlightIds } from './world/world.js';
import { initLighting, updateLighting, setQuality, applyShadows, lightStats, poolSizeFor } from './world/lighting.js';
import { applyRoomCulling, setHighlightIdsFn, isObjectVisible, isRoomVisible, visibleRooms } from './world/culling.js';
import {
  applyPixelRatio, updateAdaptive, updateDistanceLod, cameraMoved, shouldRender,
  noteRendered, noteSkipped, setForceRender, perfState, overlayText, recordDt, avgFrameMs,
  perfInternal,
} from './world/perf.js';
import { renderPaper } from './world/paperRender.js';
import * as I from './interact.js';
import { $, show, isShown, toast } from './ui/dom.js';
import { initPaperEditor, openPaper, closePaper, paperEditorState, paperDoodleApi } from './ui/paperEditor.js';
import { initBoardEditor, openBoard, closeBoard, addAssetToBoard, boardEditorState, boardEditorApi } from './ui/boardEditor.js';
import { initImageViewer, openImage, closeImage, imageViewerState, imageDoodleApi } from './ui/imageViewer.js';
import { initFlashcards, openFlashcards, closeFlashcards, flashcardsState, flipCard, nextCard, prevCard, addCard, setCurrentText, deleteCurrentCard, shuffleDeck, gotoCard, addStroke, cardArt, setCardColor } from './ui/flashcards.js';
import { initTypewriter, openTypewriter, closeTypewriter, typewriterState, typewriterApi, isTypewriter, onTypewriterKey, updateTypewriter, isTypewriterBusy } from './ui/typewriter.js';
import { initSearch, openSearch, closeSearch, searchState, updateOffscreenArrow, findObjects, teleportTo, faceObject } from './ui/search.js';
import { initBuild, enterBuild, exitBuild, updateBuild, buildKey, buildApi, renderPanel, selectIds, focus as buildFocus } from './ui/build.js';
import { initImageDrop, placeImageFiles, imageDropApi } from './ui/imageDrop.js';
import { initModelStudio, openModelStudio, closeModelStudio, updateModelStudio, modelStudioKey, modelStudioApi } from './ui/modelStudio.js';
import { stepModelPhysics, stepModelPhysicsFor, setModelPhysics, modelPhysicsState, modelPhysicsApi, wakeModel } from './world/modelPhysics.js';
import { applyModelScale, modelSizeReadout, clampScaleMul } from './ui/models.js';
import { modelsApi } from './ui/models.js';
import { armorApi } from './ui/armor.js';
import * as S from './saveio.js';
import { runMigrations } from './save/migrations/index.js';
import { SCHEMA_VERSION, APP_VERSION } from './save/schema.js';
import { parseLength, fmtBytes } from './util.js';
import * as IN from './input/input.js';
import { initControls, renderControls, renderHelp, controlsApi } from './ui/controls.js';
import { worldUndo, worldRedo, worldHistoryState, clearWorldHistory } from './ui/worldHistory.js';
import { initColorPicker, colorPickerApi } from './ui/colorPicker.js';
import { registerDocFonts, loadBundledFonts, fontsApi } from './ui/fonts.js';
import { refreshPaper, setModelLocked, storeTransform } from './world/objects.js';

// ---------- renderer / scene ----------
const canvas = $('view');
const qualityHint = (() => { try { return localStorage.getItem('lobby.qualityHint') || 'medium'; } catch { return 'medium'; } })();
const renderer = new THREE.WebGLRenderer({ canvas, antialias: qualityHint !== 'low', powerPreference: 'high-performance', preserveDrawingBuffer: new URLSearchParams(location.search).has('test') });
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, 1, 0.05, 200);
Object.assign(app, { scene, camera, renderer });
app.onRoom = [() => refreshRoomName()];

function resize() {
  const w = window.innerWidth, h = Math.max(1, window.innerHeight);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const changed = applyPixelRatio(renderer);
  if (!changed) return;
  requestRender();
  // setSize clears the drawing buffer. Redraw in this turn so the browser
  // never presents a black frame (on-demand rendering would otherwise skip).
  if (app.doc && app.scene) {
    renderer.render(scene, camera);
    noteRendered(renderer, null);
  }
}
window.addEventListener('resize', resize);

// ---------- UI hooks used by modules (avoids import cycles) ----------
app.ui = {
  openObject, resumeWalk, deleteWithUndo: I.deleteWithUndo, pickImageFile,
  refreshRoomName, buildSelectIds: selectIds, buildFocus,
};

function refreshRoomName() {
  const r = app.doc?.rooms.find((x) => x.id === app.currentRoomId);
  $('roomName').textContent = r ? r.name : '—';
  $('setRoomName').textContent = r ? r.name : '';
  if (r) { $('setAmbient').value = r.ambient.level; $('setAmbientColor').value = r.ambient.color; }
  if (app.mode === 'build') renderPanel();
}

function openObject(rec, opts = {}) {
  if (!rec) return;
  const t = rec.obj.type;
  if (t === 'paper') openPaper(rec);
  else if (t === 'whiteboard') openBoard(rec);
  else if (t === 'image') openImage(rec);
  else if (t === 'flashcards') openFlashcards(rec);
  else if (t === 'model') openModelStudio(rec, opts);
  else if (isTypewriter(rec.obj)) openTypewriter(rec);
  else if (rec.lamp) I.toggleLamp(rec);
  else toast(`${rec.obj.title}: press B (build mode) to edit furniture`);
}

function resumeWalk() {
  if (app.mode !== 'walk') return;
  // move keyboard focus back to the 3D view (a hidden editor must never keep swallowing keys)
  if (document.activeElement && document.activeElement !== canvas) document.activeElement.blur?.();
  canvas.focus({ preventScroll: true });
  show('startOverlay', false);
  requestLock();
}

// ---------- pointer lock ----------
// Hold Alt = free cursor (movement keys keep working), release Alt = re-lock. Esc (browser-owned) just
// frees the cursor. After the first lock the big start overlay never comes back; a tiny hint at the
// bottom edge says "click the view" instead, and a click on the 3D view re-locks.
const lockState = { altHeld: false, altReleasedLock: false, wantLockUntil: 0, refuse: false, requests: 0 };
function setHint(text) { if (text) { $('lockHint').textContent = text; show('lockHint', true); } else show('lockHint', false); }
function requestLock() {
  lockState.requests++;
  if (app.testMode) { if (lockState.refuse) onLockRefused(); else onLockChange(true); return; }
  if (!canvas.requestPointerLock) { onLockRefused(); return; }
  const plain = () => { try { const q = canvas.requestPointerLock(); q?.catch?.(onLockRefused); } catch { onLockRefused(); } };
  try {
    // raw mouse input where supported (no OS acceleration) is nicer for strafing; fall back to plain
    const p = canvas.requestPointerLock({ unadjustedMovement: true });
    if (p && p.catch) p.catch((err) => { if (err && err.name === 'NotSupportedError') plain(); else onLockRefused(); });
  } catch { plain(); }
}
function releaseLock() { if (app.testMode) { if (app.locked) onLockChange(false); return; } document.exitPointerLock?.(); }
function onLockChange(locked) {
  app.locked = locked;
  if (locked) { app.welcomed = true; show('startOverlay', false); setHint(null); return; }
  if (!lockState.altHeld) { IN.clearHeld(); updateHolds(); } // with Alt held, WASD keeps working
  if (app.carrying) I.dropCarry();
  if (app.mode !== 'walk' || anyOverlay()) return;
  if (!lockState.altHeld && performance.now() < lockState.wantLockUntil) { requestLock(); return; } // Alt was tapped faster than the unlock event
  if (!app.welcomed) show('startOverlay', true);
  else setHint(lockState.altHeld ? 'Cursor free · release Alt to keep walking' : 'Mouse released · click the view to walk');
}
function onLockRefused() {
  if (app.locked || app.mode !== 'walk') return;
  if (!app.welcomed) show('startOverlay', true);
  else setHint(lockState.altHeld ? 'Cursor free · release Alt to keep walking' : 'Click the view to re-lock the mouse');
}
function altDown() {
  if (lockState.altHeld) return;
  lockState.altHeld = true;
  lockState.altReleasedLock = app.mode === 'walk' && app.locked;
  if (lockState.altReleasedLock) releaseLock();
}
function altUp() {
  if (!lockState.altHeld) return;
  lockState.altHeld = false;
  const relock = lockState.altReleasedLock; lockState.altReleasedLock = false;
  if (!relock || app.mode !== 'walk' || anyOverlay()) { if (!app.locked) { IN.clearHeld(); updateHolds(); } return; }
  if (app.locked) { lockState.wantLockUntil = performance.now() + 400; return; }
  setHint(null); resumeWalk();
}

// ---------- keybinds: this browser's binds (localStorage) win; a save carries a copy in settings.keybinds ----------
function loadKeybinds(doc) {
  const local = IN.loadLocal();
  if (local) IN.setKeybinds(local, { persist: false });
  else {
    // first time in this browser: use the save's binds, and adopt them as this browser's if they are custom
    const kb = IN.setKeybinds(doc.settings.keybinds, { persist: false });
    if (JSON.stringify(kb) !== JSON.stringify(IN.setKeybinds(IN.defaultKeybinds(), { persist: false }))) IN.setKeybinds(kb);
    else IN.setKeybinds(kb, { persist: false });
  }
  if (!app.readOnly) doc.settings.keybinds = JSON.parse(JSON.stringify(IN.input.kb));
  IN.clearHeld(); prevHolds = new Set();
  renderHelp(); if (isShown('settings')) renderControls();
}
function keybindsChanged() {
  if (!app.readOnly && app.doc) { app.doc.settings.keybinds = JSON.parse(JSON.stringify(IN.input.kb)); markDirty('keybinds'); }
  renderHelp();
}

// ---------- load handling ----------
let lightingReady = false;
S.setOnLoaded((doc) => {
  closePaper(false, true); if (boardEditorState().open) closeBoard(false); closeImage(); closeSearch(false); closeFlashcards(); closeTypewriter(); requestRender();
  if (app.mode === 'build') exitBuild();
  app.carrying = null;
  loadWorld(doc);
  const v = doc.view?.player || {};
  player.pos.set(v.position?.[0] ?? 0, 0, v.position?.[2] ?? 2); player.yaw = v.yaw || 0; player.pitch = v.pitch || 0; resetMotion();
  loadKeybinds(doc);
  app.currentRoomId = null; resolve(player.pos); updateRoom();
  if (!app.currentRoomId) app.currentRoomId = doc.view?.roomId || doc.rooms[0]?.id || null;
  if (!lightingReady) { initLighting(scene); lightingReady = true; } else setQuality(doc.settings.quality);
  camera.fov = doc.settings.fov; camera.updateProjectionMatrix();
  applySettingsUI(); refreshRoomName(); resize(); syncCamera();
  show('fps', !!doc.settings.showFps);
  registerDocFonts(doc).then(() => {
    for (const rec of app.objects.values()) {
      if (rec.obj.type === 'paper') refreshPaper(rec, true);
      else if (typeof rec.redraw === 'function') rec.redraw();
    }
    requestRender();
  });
});
app.onChange.push(() => { S.autosave(); });

// ---------- input ----------
canvas.addEventListener('click', () => { if (app.mode === 'walk' && !app.locked && !lockState.altHeld) resumeWalk(); });
$('btnStart').onclick = () => resumeWalk();
document.addEventListener('pointerlockchange', () => { if (!app.testMode) onLockChange(document.pointerLockElement === canvas); });
document.addEventListener('pointerlockerror', () => { if (!app.testMode) onLockRefused(); });
const anyOverlay = () => ['help', 'settings', 'renameBox', 'ctxMenu', 'search'].some((id) => isShown(id));

document.addEventListener('mousemove', (e) => { if (app.locked && app.mode === 'walk' && !app.testMode) { look(e.movementX, e.movementY); requestRender(); } });
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('mousedown', (e) => { if (isShown('ctxMenu') && !$('ctxMenu').contains(e.target)) I.closeContextMenu(false); }, true);

function contextMenuForHover() {
  const rec = app.hover; if (!rec) return;
  releaseLock();
  I.openContextMenu(rec, window.innerWidth / 2 + 12, window.innerHeight / 2 + 12);
}

function openHelp(v = true) { show('help', v); if (v) { renderHelp(); setHint(null); releaseLock(); show('startOverlay', false); } else if (app.mode === 'walk') resumeWalk(); }
function openSettings(v = true) { show('settings', v); if (v) { setHint(null); releaseLock(); show('startOverlay', false); applySettingsUI(); } else if (app.mode === 'walk') resumeWalk(); }

// ---------- keyboard / mouse / wheel -> actions (src/input/input.js is the only place that knows keys) ----------
let prevHolds = new Set();
/** Edge handlers for hold actions that are not movement (movement is read by the player every frame). */
function updateHolds() {
  const now = app.mode === 'walk' ? IN.heldActions() : new Set();
  const edge = (id, down, up) => { const was = prevHolds.has(id), is = now.has(id); if (is && !was) down(); else if (!is && was) up(); };
  edge('freeCursor', altDown, altUp);
  edge('carry', () => { if (app.locked) I.primaryDown(); }, () => I.primaryUp());
  prevHolds = now;
}
/** Run a press-type action. Returns true if it did something. */
function togglePerfOverlay(on) {
  const s = app.doc.settings;
  s.showFps = on == null ? !s.showFps : !!on;
  show('fps', s.showFps);
  if (s.showFps) $('fps').textContent = overlayText();
  markDirty('settings');
  requestRender();
  if (isShown('settings')) applySettingsUI();
}

function runAction(id, e) {
  if (id === 'perfOverlay') { togglePerfOverlay(); return true; }
  if (app.mode === 'build') {
    if (id === 'build') { exitBuild(); return true; }
    if (id === 'help') { openHelp(true); return true; }
    if (id === 'save') { e?.preventDefault?.(); S.autosaveNow(); toast('Saved'); return true; }
    return false;
  }
  if (app.mode !== 'walk') return false;
  switch (id) {
    case 'interact': { const rec = app.hover || I.getSelected(); if (rec) openObject(rec); return true; }
    case 'build': enterBuild(); IN.clearHeld(); updateHolds(); return true;
    case 'newPaper': { const rec = I.newPaper(); if (rec) { IN.clearHeld(); updateHolds(); openPaper(rec, { focusTitle: true }); } return true; }
    case 'importImage': pickImageFile(); return true;
    case 'delete': if (app.hover) I.deleteWithUndo(app.hover.obj.id); return true;
    case 'undo': e?.preventDefault?.(); worldUndo(); return true;
    case 'redo': e?.preventDefault?.(); worldRedo(); return true;
    case 'duplicate': if (app.hover) { const r = I.duplicate(app.hover.obj.id); if (r) toast(`Duplicated "${app.hover.obj.title}"`); } return true;
    case 'help': openHelp(true); return true;
    case 'save': S.autosaveNow(); toast('Saved'); return true;
    case 'contextMenu': if (app.hover) contextMenuForHover(); return true;
    case 'lockObject': {
      const rec = app.hover || I.getSelected();
      if (rec && rec.obj.type === 'model') I.toggleModelLock(rec);
      return true;
    }
  }
  return false;
}
const ctxOf = () => (app.mode === 'walk' || app.mode === 'build' || app.mode === 'search' || app.mode === 'board' ? app.mode : null);
const boundInCtx = (code, ctx) => IN.ACTIONS.some((a) => a.ctx.includes(ctx) && IN.binds(a.id).some((b) => b && IN.parseBinding(b).code === code));

window.addEventListener('keydown', (e) => {
  if (controlsApi.capturing()) return; // the Controls panel is recording a key
  if (app.mode === 'typewriter' && onTypewriterKey(e)) return;
  const tag = e.target?.tagName;
  const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable;
  // stop the browser's Alt menu-bar focus (Alt itself is the default free-cursor key)
  if ((e.code === 'AltLeft' || e.code === 'AltRight') && !typing) e.preventDefault();
  if (['walk', 'build', 'search'].includes(app.mode) && IN.matches('find', e, app.mode)) { e.preventDefault(); openSearch(); return; }
  if (isShown('help') && (e.key === 'Escape' || IN.matches('help', e, 'walk'))) { openHelp(false); return; }
  if (isShown('settings') && e.key === 'Escape') { openSettings(false); return; }
  if (app.mode === 'menu') { if (e.key === 'Escape') I.closeContextMenu(true); return; }
  // Esc closes the open editor even when focus has wandered outside it (it never just drops the lock there)
  if (e.key === 'Escape' && !e.defaultPrevented) {
    if (app.mode === 'paper') { e.preventDefault(); closePaper(true); return; }
    if (app.mode === 'board') { e.preventDefault(); closeBoard(true); return; }
    if (app.mode === 'image') { e.preventDefault(); closeImage(); return; }
    if (app.mode === 'flashcards') { e.preventDefault(); closeFlashcards(); return; }
    if (app.mode === 'typewriter') { e.preventDefault(); closeTypewriter(); return; }
    if (app.mode === 'search') { e.preventDefault(); closeSearch(); return; }
    if (app.mode === 'model') { e.preventDefault(); closeModelStudio(true); return; }
  }
  if (app.mode === 'model') { if (modelStudioKey(e)) return; return; }
  if (typing) return;
  if (app.mode === 'build') {
    if (buildKey(e)) return;
    for (const a of IN.pressActions(e, 'build')) if (runAction(a.id, e)) { e.preventDefault(); return; }
    return;
  }
  if (app.mode !== 'walk') return;
  if (e.key === 'Escape') { if (app.linkFrom) { app.linkFrom = null; toast('String cancelled'); } return; }
  if (lockState.altHeld || boundInCtx(e.code, 'walk')) e.preventDefault(); // bound keys never reach the browser (where it allows)
  IN.input.held.add(e.code);
  if (!e.repeat) for (const a of IN.pressActions(e, 'walk')) if (a.kind === 'press') runAction(a.id, e);
  updateHolds();
});
window.addEventListener('keyup', (e) => {
  if (controlsApi.capturing()) return;
  if (app.mode === 'typewriter') onTypewriterKey(e);
  if (e.code === 'AltLeft' || e.code === 'AltRight') e.preventDefault();
  IN.input.held.delete(e.code);
  // a modifier released: drop every held key that was pressed with it on some platforms (macOS eats keyups under Cmd)
  if (e.code === 'MetaLeft' || e.code === 'MetaRight') IN.input.held.clear();
  updateHolds();
});
window.addEventListener('blur', () => { IN.clearHeld(); updateHolds(); lockState.altHeld = false; lockState.altReleasedLock = false; });

document.addEventListener('mousedown', (e) => {
  if (controlsApi.capturing()) return;
  if (!app.locked || app.mode !== 'walk' || (e.target !== canvas && !app.testMode)) return;
  const code = 'Mouse' + e.button;
  if (e.button > 2 && boundInCtx(code, 'walk')) e.preventDefault();
  IN.input.held.add(code);
  for (const a of IN.pressActions(e, 'walk')) if (a.kind === 'press') runAction(a.id, e);
  updateHolds();
});
document.addEventListener('mouseup', (e) => {
  if (controlsApi.capturing()) return;
  if (e.button > 2 && app.mode === 'walk' && boundInCtx('Mouse' + e.button, 'walk')) e.preventDefault(); // side buttons = browser Back/Forward
  IN.input.held.delete('Mouse' + e.button);
  updateHolds();
});
document.addEventListener('auxclick', (e) => { if (app.mode === 'walk' && app.locked) e.preventDefault(); });
// Scroll wheel zooms in build mode and scrolls in editors and menus. Walking does not capture it.
window.addEventListener('wheel', (e) => {
  if (controlsApi.capturing()) return;
  IN.input.stats.wheelIgnored++;
}, { passive: true });

// ---------- images: picker, drag-drop, paste ----------
function pickImageFile() { $('fileImage').value = ''; $('fileImage').click(); }
$('fileImage').addEventListener('change', async (e) => {
  const pose = app.mode === 'board' ? null : I.landingFromCrosshair();
  for (const f of e.target.files) await importAndPlace(f, pose);
});
export async function importAndPlace(file, pose = null) {
  const recs = await placeImageFiles([file], pose);
  return recs[0]?.asset || null;
}
initImageDrop();
initModelStudio();

// ---------- top bar ----------
$('btnSearch').onclick = () => openSearch();
$('btnNewPaper').onclick = () => { if (app.mode === 'build') exitBuild(); const rec = I.newPaper(); if (rec) openPaper(rec, { focusTitle: true }); };
$('btnNewImage').onclick = () => pickImageFile();
$('btnNewBoard').onclick = () => { if (app.mode === 'build') { exitBuild(); } const r = I.newStandBoard(); if (r) toast(`Placed "${r.obj.title}" in front of you`); };
$('btnNewDeck').onclick = () => { if (app.mode === 'build') exitBuild(); const r = I.newDeck(); if (r) { toast(`Placed "${r.obj.title}" in front of you`); openFlashcards(r); } };
$('btnBuild').onclick = () => (app.mode === 'build' ? exitBuild() : enterBuild());
$('btnExport').onclick = () => S.exportSave();
$('btnImport').onclick = () => { $('fileSave').value = ''; $('fileSave').click(); };
$('fileSave').addEventListener('change', async (e) => { const f = e.target.files[0]; if (f) await S.importText(await f.text(), f.name).catch(() => {}); });
$('btnSave').onclick = async () => {
  if (S.store.hasFileHandle()) { await S.autosaveNow(); toast(`Saved to ${S.store.fileHandleName()}`); return; }
  if (S.store.fsSupported()) { try { const n = await S.store.chooseSaveFile(); await S.autosaveNow(); toast(`Saving to ${n} (autosaves there too)`); } catch { /* cancelled */ } }
  else { S.exportSave(); }
};
$('btnHelp').onclick = () => openHelp(true);
$('btnSettings').onclick = () => openSettings(true);
document.querySelectorAll('[data-close]').forEach((b) => { if (['help', 'settings'].includes(b.dataset.close)) b.onclick = () => (b.dataset.close === 'help' ? openHelp(false) : openSettings(false)); else if (!b.onclick) b.onclick = () => show(b.dataset.close, false); });

// ---------- settings ----------
function applySettingsUI() {
  const s = app.doc.settings;
  $('setSens').value = s.mouseSensitivity; $('setSensVal').textContent = (+s.mouseSensitivity).toFixed(2);
  $('setInvert').checked = !!s.invertY;
  $('setFov').value = s.fov; $('setFovVal').textContent = s.fov + '°';
  $('setQuality').value = s.quality; $('setPreset').value = s.lighting.preset; $('setShadows').checked = !!s.lighting.shadows;
  $('setFps').checked = !!s.showFps; $('setSnap').checked = !!(s.build?.grid ?? s.snap);
  if ($('setSurfaceSnap')) $('setSurfaceSnap').checked = s.build?.surface !== false;
  if ($('setModelPhysics')) {
    s.physics = s.physics || { enabled: true, gravity: 9.8 };
    $('setModelPhysics').checked = s.physics.enabled !== false;
  }
  const perf = s.performance || (s.performance = { culling: true, maxLights: null, pixelRatioCap: 1.5, adaptiveRes: true });
  $('setCulling').checked = perf.culling !== false;
  $('setMaxLights').value = perf.maxLights == null ? '' : String(perf.maxLights);
  $('setPixelCap').value = perf.pixelRatioCap ?? 1.5;
  $('setPixelCapVal').textContent = (perf.pixelRatioCap ?? 1.5).toFixed(2);
  $('setAdaptive').checked = perf.adaptiveRes !== false;
  $('btnSaveFile').disabled = !S.store.fsSupported();
  $('btnSaveFile').title = S.store.fsSupported() ? 'Pick a file; every autosave also writes there' : 'Your browser has no File System Access API; use Export';
  $('storageInfo').textContent = `Schema v${SCHEMA_VERSION} · app ${APP_VERSION} · save ${fmtBytes(S.lastSize)} · autosaves to this browser${S.store.hasFileHandle() ? ' and ' + S.store.fileHandleName() : ''}.`;
}
const setS = (fn) => { fn(app.doc.settings); markDirty('settings'); applySettingsUI(); };
$('setSens').oninput = () => setS((s) => (s.mouseSensitivity = +$('setSens').value));
$('setInvert').onchange = () => setS((s) => (s.invertY = $('setInvert').checked));
$('setFov').oninput = () => setS((s) => { s.fov = +$('setFov').value; camera.fov = s.fov; camera.updateProjectionMatrix(); });
$('setQuality').onchange = () => setS((s) => { s.quality = $('setQuality').value; try { localStorage.setItem('lobby.qualityHint', s.quality === 'auto' ? 'medium' : s.quality); } catch {} setQuality(s.quality); resize(); requestRender(); });
$('setPreset').onchange = () => setS((s) => (s.lighting.preset = $('setPreset').value));
$('setShadows').onchange = () => setS((s) => { s.lighting.shadows = $('setShadows').checked; applyShadows(); if (s.lighting.shadows && s.quality !== 'high' && s.quality !== 'auto') toast('Shadows render on High or Auto quality'); requestRender(); });
$('setFps').onchange = () => setS((s) => { s.showFps = $('setFps').checked; show('fps', s.showFps); requestRender(); });
$('setCulling').onchange = () => setS((s) => { s.performance = s.performance || {}; s.performance.culling = $('setCulling').checked; requestRender(); });
$('setMaxLights').onchange = () => setS((s) => {
  s.performance = s.performance || {};
  s.performance.maxLights = $('setMaxLights').value === '' ? null : +$('setMaxLights').value;
  setQuality(s.quality); requestRender();
});
$('setPixelCap').oninput = () => setS((s) => { s.performance = s.performance || {}; s.performance.pixelRatioCap = +$('setPixelCap').value; resize(); });
$('setAdaptive').onchange = () => setS((s) => { s.performance = s.performance || {}; s.performance.adaptiveRes = $('setAdaptive').checked; resize(); });
$('setSnap').onchange = () => setS((s) => { s.build = s.build || {}; s.build.grid = $('setSnap').checked; s.snap = s.build.grid; if (app.mode === 'build') app.ui?.syncSnapUi?.(); });
if ($('setSurfaceSnap')) $('setSurfaceSnap').onchange = () => setS((s) => { s.build = s.build || {}; s.build.surface = $('setSurfaceSnap').checked; if (app.mode === 'build') app.ui?.syncSnapUi?.(); });
if ($('setModelPhysics')) $('setModelPhysics').onchange = () => setS((s) => { s.physics = s.physics || { enabled: true, gravity: 9.8 }; s.physics.enabled = $('setModelPhysics').checked; requestRender(); });
$('setAmbient').oninput = () => { const r = app.doc.rooms.find((x) => x.id === app.currentRoomId); if (r) { r.ambient.level = +$('setAmbient').value; markDirty('room'); } };
$('setAmbientColor').oninput = () => { const r = app.doc.rooms.find((x) => x.id === app.currentRoomId); if (r) { r.ambient.color = $('setAmbientColor').value; markDirty('room'); } };
$('btnFullscreen').onclick = async () => {
  try { await document.documentElement.requestFullscreen(); if (navigator.keyboard?.lock) await navigator.keyboard.lock(); toast(navigator.keyboard?.lock ? 'Fullscreen with keyboard lock (hold Esc to exit)' : 'Fullscreen (this browser has no keyboard lock)'); }
  catch (err) { toast('Fullscreen failed: ' + err.message, { kind: 'err' }); }
};
$('btnSaveFile').onclick = async () => { try { const n = await S.store.chooseSaveFile(); await S.autosaveNow(); toast(`Autosaving to ${n}`); applySettingsUI(); } catch {} };
$('btnRestoreBackup').onclick = () => S.restoreBackup();
$('btnStress').onclick = async () => { const prev = S.serialize(false); await S.store.backupWrite(prev); await S.loadExample(200); await S.autosaveNow(); toast('Loaded the 200-paper test save (previous state backed up)'); };
$('btnResetExample').onclick = async () => { if (!confirm('Replace everything with the example data? (Your current state is kept as the backup.)')) return; await S.store.backupWrite(S.serialize(false)); await S.loadExample(); await S.autosaveNow(); };

// ---------- loop ----------
let lastT = performance.now(), elapsed = 0;
const frameTimes = [];
const perfSamples = [];
let frame = 0;
let autoQualityAt = 0;
function tick() {
  const nowT = performance.now();
  const dt = Math.min(0.05, (nowT - lastT) / 1000); lastT = nowT; elapsed += dt;
  const t = elapsed;
  frame++;
  if (app.doc) {
    const u0 = performance.now();
    const held = app.mode === 'walk' && (app.locked || lockState.altHeld) ? IN.heldActions() : null;
    const heldMoving = !!(held && (held.has('forward') || held.has('back') || held.has('left') || held.has('right') || held.has('jump') || held.has('sprint')));
    if (held && (heldMoving || !player.onGround || hSpeed() > 0.02 || Math.abs(player.vy) > 0.02)) stepPlayer(dt, held);
    else if (app.mode !== 'walk') player.prev = new Set();
    const fovT = app.doc.settings.fov;
    if (Math.abs(camera.fov - fovT) > 0.01 && app.mode !== 'build') { camera.fov = fovT; camera.updateProjectionMatrix(); requestRender(); }
    if (app.locked || app.mode !== 'walk') show('lockHint', false);
    if (app.mode === 'build') updateBuild();
    else if (app.mode === 'model') updateModelStudio();
    else if (!isTypewriterBusy()) syncCamera();
    updateTypewriter(dt);
    I.tickPress(); I.updateCarry(dt); I.updateTweens(dt);
    if (app.mode === 'walk' && stepModelPhysics(dt)) requestRender();
    if (app.mode === 'walk' && frame % 2 === 0) I.updateHover();
    if (app.mode !== 'walk') { show('tooltip', false); }
    show('crosshair', app.mode === 'walk' && app.locked);
    const moved = cameraMoved(camera, player);
    if (moved) requestRender();
    // Adaptive pixel ratio must be applied BEFORE render. Doing it after
    // renderer.render (v0.7.5) left a cleared, fully black back buffer until
    // the next drawn frame — a visible flash, worse when on-demand skipping.
    if (frame % 30 === 0) updateAdaptive(avgFrameMs() * 1000);
    const bufferResized = applyPixelRatio(renderer);
    const renderNow = shouldRender({
      tweens: I.tweensActive(),
      carrying: !!app.carrying,
      heldMoving,
      buildMoving: app.mode === 'build',
      editorOpen: app.mode === 'board' || app.mode === 'typewriter' || app.mode === 'model' || isTypewriterBusy(),
      highlightsOn: highlightIds().length > 0,
    }) || bufferResized;
    if (renderNow) {
      updateLighting(dt, t);
      applyRoomCulling(camera);
      if (frame % 15 === 0) updateDistanceLod(camera, { build: app.mode === 'build' });
      pulseHighlights(t);
      updateOffscreenArrow();
      const u1 = performance.now();
      renderer.render(scene, camera);
      app.perf = { updateMs: u1 - u0, renderSubmitMs: performance.now() - u1 };
      perfSamples.push(app.perf); if (perfSamples.length > 120) perfSamples.shift();
      recordDt(dt);
      noteRendered(renderer, null);
      if (app.doc.settings.quality === 'auto' && nowT - autoQualityAt > 8000) {
        autoQualityAt = nowT;
        const fps = 1 / Math.max(1e-4, avgFrameMs());
        const cur = poolSizeFor(app.doc.settings.quality);
        let want = 'medium';
        if (fps < 24) want = 'low';
        else if (fps > 55) want = 'high';
        const n = { low: 0, medium: 4, high: 8 }[want];
        if (app.doc.settings.performance?.maxLights == null && n !== cur) { setQuality(want === 'low' ? 'low' : want); requestRender(); }
      }
    } else {
      noteSkipped();
    }
    if (frameCapture) frameCapture.push(sampleView());
  }
  frameTimes.push(dt); if (frameTimes.length > 120) frameTimes.shift();
  if (app.doc?.settings.showFps && frame % 20 === 0) {
    const avg = recordAvg();
    const idle = !app.needsRender && !I.tweensActive() && !app.carrying;
    $('fps').textContent = idle && perfState().skipped > 2 ? `${overlayText()} · idle` : overlayText();
  }
  requestAnimationFrame(tick);
}
function recordAvg() {
  return frameTimes.length ? frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length : 0;
}

// ---------- boot ----------
initControls({ onChange: keybindsChanged }); initPaperEditor(); initBoardEditor(); initImageViewer(); initFlashcards(); initColorPicker(); initTypewriter(); initSearch(); initBuild();
setHighlightIdsFn(highlightIds);
resize();
window.addEventListener('beforeunload', () => { if (app.dirty) S.autosave.flush(); });
(async () => {
  try {
    await loadBundledFonts();
    const src = await S.startup();
    window.__lobby.bootSource = src;
  } catch (e) { console.error('Startup failed', e); toast('Startup failed: ' + e.message, { kind: 'err', ms: 20000 }); }
  if (new URLSearchParams(location.search).has('test')) enableTestMode();
  requestAnimationFrame(tick);
  window.__lobby.ready = true;
})();

function sampleView() {
  const gl = renderer.getContext();
  const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
  if (!w || !h) return { w, h, mean: 0, blackFrac: 1, fullyBlack: true, mostlyBlack: true, pixelRatio: renderer.getPixelRatio(), rendered: false };
  const pix = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pix);
  let sum = 0, black = 0, n = 0;
  const step = 16; // every 4th pixel
  for (let i = 0; i < pix.length; i += step) {
    const l = pix[i] + pix[i + 1] + pix[i + 2];
    sum += l; n++;
    if (l < 24) black++;
  }
  const mean = n ? (sum / n) / 3 : 0;
  const blackFrac = n ? black / n : 1;
  return {
    w, h, mean, blackFrac,
    fullyBlack: mean < 4 && blackFrac > 0.98,
    mostlyBlack: blackFrac > 0.9 && mean < 12,
    pixelRatio: renderer.getPixelRatio(),
    renderCount: perfState().renderCount,
  };
}

let frameCapture = null;

function enableTestMode() { app.testMode = true; show('startOverlay', false); onLockChange(true); }

// ---------- test API (no pointer lock needed) ----------
const recOf = (id) => app.objects.get(id) || null;
const byTitle = (t) => app.doc.objects.find((o) => o.title === t) || null;
window.__lobby = {
  version: APP_VERSION, schemaVersion: SCHEMA_VERSION, bootSource: null, ready: false,
  enableTestMode,
  state: () => ({ mode: app.mode, locked: app.locked, readOnly: app.readOnly, room: app.currentRoomId, roomName: $('roomName').textContent, player: { x: player.pos.x, y: player.pos.y, z: player.pos.z, yaw: player.yaw, pitch: player.pitch }, objects: app.objects.size, papers: app.doc.objects.filter((o) => o.type === 'paper').length, saveSize: S.lastSize, hover: app.hover?.obj.id || null, carrying: app.carrying?.obj.id || null, drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles }),
  doc: () => JSON.parse(JSON.stringify(app.doc)),
  byTitle: (t) => (byTitle(t) ? JSON.parse(JSON.stringify(byTitle(t))) : null),
  walk(codes, seconds) { const set = IN.actionsFromCodes(codes); const n = Math.round(seconds * 60); for (let i = 0; i < n; i++) stepPlayer(1 / 60, set); player.vel.set(0, 0, 0); player.prev = new Set(); syncCamera(); return this.state().player; },
  setPlayer(x, z, yaw = player.yaw, pitch = player.pitch) { IN.clearHeld(); player.pos.set(x, 0, z); resetMotion(); resolve(player.pos); player.yaw = yaw; player.pitch = pitch; updateRoom(); syncCamera(); requestRender(); applyRoomCulling(camera); },
  look(dx, dy) { look(dx, dy); syncCamera(); requestRender(); },
  lookAt(id) { faceObject(recOf(id)); syncCamera(); return this.hover(); },
  hideHover(v = true) { app._hideHover = !!v; I.updateHover(); },
  forward: () => forwardVec().toArray(),
  hover() { syncCamera(); camera.updateMatrixWorld(); I.updateHover(); return app.hover?.obj.id || null; },
  tooltip: () => (isShown('tooltip') ? $('tooltip').innerText : null),
  click() { this.hover(); I.primaryDown(); I.primaryUp(); },
  pressE() { this.hover(); window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE', key: 'e' })); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyE', key: 'e' })); return app.mode; },
  open: (id, opts) => openObject(recOf(id), opts),
  startCarry(id) { I.startCarry(recOf(id)); I.updateCarry(); },
  drop() { I.dropCarry(); },
  tweening: () => I.tweensActive(),
  newPaper: () => I.newPaper()?.obj.id,
  newDeck: () => I.newDeck()?.obj.id,
  deleteHovered() { this.hover(); if (app.hover) I.deleteWithUndo(app.hover.obj.id); },
  paperEditor: () => paperEditorState(),
  paperApi: paperDoodleApi,
  imageViewer: () => imageViewerState(),
  imageApi: imageDoodleApi,
  flashcards: () => flashcardsState(),
  flashcardsApi: { flip: flipCard, next: nextCard, prev: prevCard, add: addCard, edit: setCurrentText, delete: deleteCurrentCard, shuffle: shuffleDeck, goto: gotoCard, close: closeFlashcards, addStroke, art: cardArt, setColor: setCardColor },
  typewriter: () => typewriterState(),
  typewriterApi,
  board: () => ({ ...boardEditorState(), api: undefined }),
  boardApi: boardEditorApi,
  colorPicker: colorPickerApi,
  fontsApi,
  exportText: () => S.serialize(true),
  exportDownload: () => S.exportSave(),
  importText: (text) => S.importText(text, 'test').then((p) => ({ readOnly: p.readOnly, steps: p.steps })),
  autosaveNow: () => S.autosaveNow(),
  restoreBackup: () => S.restoreBackup(),
  migrate: (raw) => runMigrations(raw),
  prepare: (raw) => { const p = S.prepareDoc(raw); return { readOnly: p.readOnly, steps: p.steps, doc: p.doc }; },
  find: (q) => findObjects(q).map((r) => ({ id: r.rec.obj.id, title: r.rec.obj.title, why: r.why })),
  search: () => searchState(),
  teleportTo: (id) => teleportTo(recOf(id)),
  toggleLamp: (id, on) => I.toggleLamp(recOf(id), on),
  lightStats: () => lightStats(),
  setPreset(p) { app.doc.settings.lighting.preset = p; markDirty('settings'); },
  setQuality(q) { app.doc.settings.quality = q; setQuality(q); resize(); markDirty('settings'); requestRender(); },
  enterBuild, exitBuild, build: buildApi,
  imageDrop: imageDropApi,
  modelStudio: modelStudioApi,
  models: modelsApi,
  armor: armorApi,
  modelPhysics: modelPhysicsApi,
  whenModelReady: async (id) => { const rec = recOf(id); if (rec?.modelReady) await rec.modelReady; return rec?.obj?.id || id; },
  sampleModelColor(id) {
    const rec = recOf(id); const col = rec?.modelMesh?.geometry?.getAttribute('color');
    if (!col) return null;
    let r = 0, g = 0, b = 0;
    for (let i = 0; i < col.count; i++) { r += col.getX(i); g += col.getY(i); b += col.getZ(i); }
    return { r: r / col.count, g: g / col.count, b: b / col.count, n: col.count };
  },
  // __lobby.doc() is a deep clone; mutate the live record through this hook.
  setTank(id, on) {
    const rec = recOf(id); if (!rec?.obj) return false;
    rec.obj.data.tank = !!on;
    modelsApi.syncTankFlag(rec.obj.data);
    markDirty('tank');
    return !!rec.obj.data.tank;
  },
  setModelScale(id, mul) {
    const rec = recOf(id); if (!rec?.obj || rec.obj.type !== 'model') return null;
    rec.obj.data.scaleMul = clampScaleMul(mul);
    applyModelScale(rec);
    try { rebuildColliders(); } catch {}
    markDirty('model-scale');
    requestRender();
    return this.modelSize(id);
  },
  modelSize(id) {
    const rec = recOf(id); if (!rec?.obj) return null;
    const r = modelSizeReadout(rec.obj.data);
    return { ...r, scaleMul: rec.obj.data.scaleMul ?? 1, collide: rec.collide ? { ...rec.collide } : null, rootScale: rec.root.scale.x };
  },
  setModelPose(id, pose = {}) {
    const rec = recOf(id); if (!rec) return null;
    const p = rec.root.position;
    if (pose.x != null) p.x = +pose.x;
    if (pose.y != null) p.y = +pose.y;
    if (pose.z != null) p.z = +pose.z;
    if (pose.yaw != null) rec.root.rotation.y = +pose.yaw;
    rec.root.updateMatrixWorld(true);
    storeTransform(rec);
    try { rebuildColliders(); } catch {}
    if (rec.phys) { rec.phys.vel?.set?.(0, 0, 0); rec.phys.sleep = false; rec.phys.still = 0; }
    requestRender();
    return { x: p.x, y: p.y, z: p.z };
  },
  setModelLocked(id, on) {
    const rec = recOf(id); if (!rec) return false;
    return setModelLocked(rec, on);
  },
  setModelPhysics(id, on) {
    const rec = recOf(id); if (!rec) return false;
    return setModelPhysics(rec, on);
  },
  setPhysicsEnabled(on) {
    app.doc.settings.physics = app.doc.settings.physics || { enabled: true, gravity: 9.8 };
    app.doc.settings.physics.enabled = !!on;
    markDirty('settings');
    return app.doc.settings.physics.enabled;
  },
  stepPhysics(seconds, dt) {
    return stepModelPhysicsFor(seconds, dt ?? 1 / 60);
  },
  modelBody(id) {
    return modelPhysicsState(recOf(id));
  },
  wakeModel(id) { const rec = recOf(id); if (rec) wakeModel(rec); },
  async importModel(file, pose) {
    const { importModelFile } = await import('./ui/models.js');
    const r = await importModelFile(file);
    let p = pose;
    if (p?.pos && !p.pos.isVector3) {
      const src = p.pos;
      p = { pos: new THREE.Vector3(src.x ?? src[0] ?? 0, src.y ?? src[1] ?? 0, src.z ?? src[2] ?? 0), quat: p.quat };
    }
    const rec = await I.newModel(r.asset, p, { format: r.format });
    if (rec?.modelReady) await rec.modelReady;
    return rec?.obj?.id || null;
  },
  screenPos(id) { const rec = recOf(id); const v = new THREE.Vector3(); rec.local.getCenter(v); rec.root.localToWorld(v); v.project(camera); return { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight, z: v.z }; },
  frames(n = 60) { setForceRender(true); requestRender(); return new Promise((res) => { const ts = []; let last = performance.now(); const f = () => { const now = performance.now(); ts.push(now - last); last = now; if (ts.length >= n) { ts.shift(); setForceRender(false); const ps = perfSamples.slice(-ts.length); res({ updateMs: ps.reduce((a, b) => a + b.updateMs, 0) / ps.length, avgMs: ts.reduce((a, b) => a + b, 0) / ts.length, maxMs: Math.max(...ts), drawCalls: renderer.info.render.calls, triangles: renderer.info.render.triangles, textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries, renderCount: perfState().renderCount }); } else requestAnimationFrame(f); }; requestAnimationFrame(f); }); },
  parseLength,
  paperInk(id) { const rec = recOf(id); const ink = (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 300) n++; return n; }; const c = document.createElement('canvas'); c.width = 256; c.height = 336; renderPaper(c, rec.obj); return { fresh: ink(c), live: ink(rec.tex.image), liveSize: [rec.tex.image.width, rec.tex.image.height], usesTexture: rec.mesh.material.map === rec.tex }; },
  countColor(canvas, rgb, tol = 48) { const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i]-rgb[0])<tol && Math.abs(d[i+1]-rgb[1])<tol && Math.abs(d[i+2]-rgb[2])<tol) n++; return n; },
  imageTex(id) { const rec = recOf(id); const img = rec?.tex?.image; if (!img) return null; const out = { isCanvas: img instanceof HTMLCanvasElement, w: img.width, h: img.height, layers: (rec.obj.data.layers || []).length, red: 0 }; if (out.isCanvas) out.red = this.countColor(img, [185, 28, 28], 70); return out; },
  facingError(id) { const rec = recOf(id); const c = new THREE.Vector3(); rec.local.getCenter(c); rec.root.localToWorld(c); const dir = c.sub(camera.position).normalize(); const f = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion); return f.angleTo(dir); },

  collidesAt: (x, z, r) => collides(x, z, r ?? RADIUS),
  deleteObject: (id) => I.deleteWithUndo(id),
  worldUndo, worldRedo, worldHistory: () => worldHistoryState(),
  clearWorldHistory,
  objectColliders(id) {
    return app.colliders.filter((b) => b.objectId === id).map((b) => ({ ...b }));
  },
  showColliders(id) {
    if (app._colHelp) { app.scene.remove(app._colHelp); app._colHelp.traverse((m) => { m.geometry?.dispose?.(); m.material?.dispose?.(); }); }
    const g = new THREE.Group(); g.name = 'colliderDebug';
    const mat = new THREE.LineBasicMaterial({ color: 0x44e0ff, depthTest: false });
    const addBox = (hx, hz, minY, maxY) => {
      const y0 = Number.isFinite(minY) ? minY : 0, y1 = Number.isFinite(maxY) ? maxY : 1.8;
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-hx, y0, -hz), new THREE.Vector3(hx, y0, -hz), new THREE.Vector3(hx, y0, hz), new THREE.Vector3(-hx, y0, hz), new THREE.Vector3(-hx, y0, -hz),
        new THREE.Vector3(-hx, y1, -hz), new THREE.Vector3(hx, y1, -hz), new THREE.Vector3(hx, y1, hz), new THREE.Vector3(-hx, y1, hz), new THREE.Vector3(-hx, y1, -hz),
        new THREE.Vector3(hx, y1, -hz), new THREE.Vector3(hx, y0, -hz), new THREE.Vector3(hx, y0, hz), new THREE.Vector3(hx, y1, hz),
        new THREE.Vector3(-hx, y1, hz), new THREE.Vector3(-hx, y0, hz),
      ]);
      return new THREE.Line(geo, mat);
    };
    for (const b of app.colliders.filter((c) => !id || c.objectId === id)) {
      if (b.hx != null && b.cos != null) {
        const line = addBox(b.hx, b.hz, b.minY, b.maxY);
        line.position.set(b.x, 0, b.z);
        line.rotation.y = Math.atan2(b.sin, b.cos);
        g.add(line);
      } else if (b.minX != null) {
        const hx = (b.maxX - b.minX) / 2, hz = (b.maxZ - b.minZ) / 2;
        const line = addBox(hx, hz, b.minY, b.maxY);
        line.position.set((b.minX + b.maxX) / 2, 0, (b.minZ + b.maxZ) / 2);
        g.add(line);
      }
    }
    app._colHelp = g; app.scene.add(g); requestRender();
    return app.colliders.filter((c) => !id || c.objectId === id).length;
  },
  hideColliders() {
    if (app._colHelp) { app.scene.remove(app._colHelp); app._colHelp.traverse((m) => { m.geometry?.dispose?.(); m.material?.dispose?.(); }); app._colHelp = null; requestRender(); }
  },
  colliders: () => app.colliders.length,
  // ---- pointer lock / Alt hooks (test mode simulates the browser's lock) ----
  lockInfo: () => ({ locked: app.locked, altHeld: lockState.altHeld, welcomed: !!app.welcomed, bigOverlay: isShown('startOverlay'), hint: isShown('lockHint') ? $('lockHint').textContent : null, requests: lockState.requests, mode: app.mode }),
  setRefuseLock(v) { lockState.refuse = !!v; },
  /** What the browser does on Esc: drop the lock (then our keydown handler sees Escape). */
  simulateEscUnlock() { releaseLock(); window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' })); window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape' })); return this.lockInfo(); },
  clickView() { canvas.dispatchEvent(new MouseEvent('click', { bubbles: true })); return this.lockInfo(); },
  heldKeys: () => [...IN.input.held],
  heldActions: () => [...IN.heldActions()],
  inputStats: () => ({ ...IN.input.stats }),
  keybinds: () => JSON.parse(JSON.stringify(IN.input.kb)),
  controls: controlsApi,
  setBinding(id, slot, b) { IN.setBinding(id, slot, b); keybindsChanged(); renderControls(); },
  openControls() { openSettings(true); document.getElementById('tabControls').click(); },
  // ---- movement ----
  move: () => ({ speed: hSpeed(), vx: player.vel.x, vz: player.vel.z, vy: player.vy, x: player.pos.x, y: player.pos.y, z: player.pos.z, yaw: player.yaw, onGround: player.onGround, jumps: player.jumps, lastGain: player.lastGain, room: app.currentRoomId, fov: camera.fov }),
  place(x, z, yaw = player.yaw, y = 0) { player.pos.set(x, y, z); resetMotion(); player.yaw = yaw; player.pitch = 0; if (y > 0) player.onGround = false; updateRoom(); syncCamera(); return this.move(); },
  setVelocity(vx, vz, vy = player.vy) { player.vel.set(vx, 0, vz); player.vy = vy; if (vy > 0) { player.onGround = false; player.takeoffSpeed = hSpeed(); } },
  /** Scripted input: [{ keys:[codes], frames, dyaw (rad per frame) }] at 60 Hz. Returns per-frame samples. */
  sim(script, opts = {}) {
    const out = [];
    for (const st of script) {
      const set = IN.actionsFromCodes(st.keys || []);
      for (let i = 0; i < (st.frames || 1); i++) {
        player.yaw += st.dyaw || 0;
        stepPlayer(1 / 60, set);
        if (opts.samples !== false) out.push({ speed: hSpeed(), y: player.pos.y, x: player.pos.x, z: player.pos.z, onGround: player.onGround });
      }
    }
    syncCamera();
    return { samples: out, end: this.move() };
  },
  rebuildColliders,
  importAndPlace,
  requestRender,
  syncView() { requestRender(); applyRoomCulling(camera); updateDistanceLod(camera, { build: app.mode === 'build' }); renderer.render(scene, camera); noteRendered(renderer, null); return this.perf(); },
  perf: () => ({ ...perfState(), showFps: !!app.doc?.settings.showFps, shadows: !!app.doc?.settings.lighting?.shadows, settings: JSON.parse(JSON.stringify(app.doc?.settings?.performance || {})) }),
  setPerf(opts = {}) {
    const s = app.doc.settings;
    s.performance = s.performance || {};
    if ('culling' in opts) s.performance.culling = !!opts.culling;
    if ('adaptiveRes' in opts) s.performance.adaptiveRes = !!opts.adaptiveRes;
    if ('pixelRatioCap' in opts) s.performance.pixelRatioCap = +opts.pixelRatioCap;
    if ('maxLights' in opts) s.performance.maxLights = opts.maxLights;
    if ('showFps' in opts) { s.showFps = !!opts.showFps; show('fps', s.showFps); }
    if ('shadows' in opts) { s.lighting.shadows = !!opts.shadows; applyShadows(); }
    if ('quality' in opts) { s.quality = opts.quality; setQuality(s.quality); }
    markDirty('settings'); resize(); requestRender(); applyRoomCulling(camera);
    return this.perf();
  },
  visibleRooms,
  isRoomVisible,
  isObjectVisible,
  togglePerfOverlay,
  sampleView,
  startFrameCapture() { frameCapture = []; return true; },
  stopFrameCapture() { const rows = frameCapture || []; frameCapture = null; return rows; },
  setAdaptiveScale(scale) {
    perfInternal.adaptiveScale = Math.max(0.6, Math.min(1, +scale || 1));
    const changed = applyPixelRatio(renderer);
    if (changed && app.doc) { renderer.render(scene, camera); noteRendered(renderer, null); }
    return { changed, pixelRatio: renderer.getPixelRatio(), adaptiveScale: perfInternal.adaptiveScale, view: sampleView() };
  },
};

