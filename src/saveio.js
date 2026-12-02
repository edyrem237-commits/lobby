// Load / save / export / import orchestration.
import { app, markDirty } from './state.js';
import { runMigrations } from './save/migrations/index.js';
import { normalizeDoc, SIZE_WARN_BYTES, APP_VERSION } from './save/schema.js';
import { makeExampleDoc, makeStressDoc } from './save/exampleData.js';
import * as store from './save/storage.js';
import { $, toast, show } from './ui/dom.js';
import { fmtBytes, uid } from './util.js';
import { clearAssetCache } from './ui/assets.js';
import { savePlayerView } from './player.js';

export let lastSize = 0;
let onLoaded = () => {};
export function setOnLoaded(f) { onLoaded = f; }

/** Parse + migrate + normalize. Throws on invalid JSON. */
export function prepareDoc(raw) {
  const res = runMigrations(raw);
  if (res.readOnly) {
    const view = normalizeDoc(JSON.parse(JSON.stringify(res.doc))); // display copy with defaults
    return { doc: view, readOnly: true, warning: res.warning, steps: [] };
  }
  return { doc: normalizeDoc(res.doc), readOnly: false, warning: null, steps: res.steps, fromVersion: res.fromVersion };
}

export function loadText(text, opts = {}) {
  const raw = JSON.parse(text);
  const p = prepareDoc(raw);
  applyDoc(p.doc, { readOnly: p.readOnly, rawText: p.readOnly ? text : null, warning: p.warning });
  if (p.steps.length && !opts.quiet) toast(`Upgraded save from schema v${p.fromVersion} (${p.steps.join(', ')})`);
  return p;
}

export function applyDoc(doc, { readOnly = false, rawText = null, warning = null } = {}) {
  clearAssetCache();
  app.doc = doc; app.readOnly = readOnly; app.readOnlyRaw = rawText;
  const ban = $('readonlyBanner');
  if (readOnly) { ban.textContent = '⚠ ' + warning; show('readonlyBanner', true); } else show('readonlyBanner', false);
  onLoaded(doc);
  updateSizeUI(serialize(false).length);
}

export function serialize(pretty = true) {
  if (app.readOnly && app.readOnlyRaw) return app.readOnlyRaw;
  savePlayerView();
  app.doc.appVersion = APP_VERSION;
  return pretty ? JSON.stringify(app.doc, null, 2) : JSON.stringify(app.doc);
}

export function updateSizeUI(bytes) {
  lastSize = bytes;
  const el = $('saveSize');
  el.textContent = `Save: ${fmtBytes(bytes)}`;
  const warn = bytes > SIZE_WARN_BYTES;
  el.classList.toggle('warn', warn);
  el.title = warn ? `Save is over ${fmtBytes(SIZE_WARN_BYTES)}. Remove or shrink images to keep it small.` : 'Size of the save file (compact JSON)';
  if (warn && !app._sizeWarned) { app._sizeWarned = true; toast(`Save is ${fmtBytes(bytes)} (over 25 MB). Consider removing big images.`, { kind: 'warn', ms: 8000 }); }
}

let saving = false;
export async function autosaveNow() {
  if (app.readOnly || !app.doc) return;
  if (saving) { autosave(); return; }
  saving = true;
  const t0 = performance.now();
  try {
    const text = serialize(false);
    updateSizeUI(text.length);
    const where = await store.autosaveWrite(text);
    let fileOk = false;
    if (store.hasFileHandle()) { try { fileOk = await store.writeSaveFile(JSON.stringify(JSON.parse(text), null, 2)); } catch (e) { toast('Could not write the save file: ' + e.message, { kind: 'err' }); } }
    app.dirty = false;
    const t = new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    $('saveStatus').textContent = `Saved ${t}`;
    $('saveStatus').title = `Autosaved to ${where}${fileOk ? ' and ' + store.fileHandleName() : ''}`;
  } catch (e) {
    $('saveStatus').textContent = 'Autosave failed';
    toast('Autosave failed: ' + e.message, { kind: 'err' });
  } finally { saving = false; app.ui?.noteAutosaveMs?.(performance.now() - t0); }
}
// Debounce 1.2s after the last edit, then run on an idle/timeout turn so
// stringify+localStorage do not share the frame that marked the document dirty.
// flush() (beforeunload, explicit save) runs autosaveNow immediately.
let autosaveTimer = null;
export function autosave() {
  if (autosaveTimer) clearTimeout(autosaveTimer);
  autosaveTimer = setTimeout(() => {
    autosaveTimer = null;
    const go = () => { autosaveNow(); };
    if (typeof requestIdleCallback === 'function') requestIdleCallback(go, { timeout: 200 });
    else setTimeout(go, 0);
  }, 1200);
}
autosave.flush = () => {
  if (autosaveTimer) { clearTimeout(autosaveTimer); autosaveTimer = null; }
  return autosaveNow();
};


export function exportSave() {
  const text = serialize(true);
  const name = store.downloadText(text);
  toast(`Exported ${name} (${fmtBytes(text.length)})`);
  return { name, text };
}

export async function importText(text, label = 'file') {
  // backup current state first, so a failed or unwanted import loses nothing
  const prev = app.doc ? serialize(false) : null;
  if (prev) await store.backupWrite(prev);
  try {
    const p = loadText(text);
    if (!p.readOnly) await autosaveNow();
    toast(`Imported ${label}${p.readOnly ? ' (read-only)' : ''}. Previous state backed up.`);
    return p;
  } catch (e) {
    toast(`Import failed: ${e.message}. Your previous state was kept.`, { kind: 'err', ms: 8000 });
    if (prev) loadText(prev, { quiet: true });
    throw e;
  }
}

export async function restoreBackup() {
  const t = await store.backupRead();
  if (!t) { toast('No backup yet'); return false; }
  const cur = serialize(false);
  loadText(t, { quiet: true });
  await store.backupWrite(cur); // swap so you can go back again
  await autosaveNow();
  toast('Backup restored (the state you had is now the backup)');
  return true;
}

export async function makeSampleAsset() {
  const c = document.createElement('canvas'); c.width = 800; c.height = 520;
  const g = c.getContext('2d');
  const sky = g.createLinearGradient(0, 0, 0, 520); sky.addColorStop(0, '#3a4f9a'); sky.addColorStop(0.55, '#f29e6d'); sky.addColorStop(1, '#ffd59a');
  g.fillStyle = sky; g.fillRect(0, 0, 800, 520);
  g.fillStyle = '#ffe9a8'; g.beginPath(); g.arc(560, 300, 70, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#4a3c63'; g.beginPath(); g.moveTo(0, 520); g.lineTo(0, 330); g.lineTo(180, 210); g.lineTo(330, 340); g.lineTo(470, 240); g.lineTo(650, 380); g.lineTo(800, 300); g.lineTo(800, 520); g.fill();
  g.fillStyle = '#2b2440'; g.beginPath(); g.moveTo(0, 520); g.lineTo(0, 420); g.lineTo(250, 360); g.lineTo(520, 440); g.lineTo(800, 400); g.lineTo(800, 520); g.fill();
  g.fillStyle = 'rgba(255,255,255,0.85)'; g.font = '700 30px sans-serif'; g.fillText('Sample picture (fake)', 24, 48);
  const blob = await new Promise((r) => c.toBlob(r, 'image/webp', 0.8));
  const b64 = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
  return { id: 'ast_sample', name: 'sample-sunset.webp', mime: blob.type, width: 800, height: 520, bytes: b64, size: blob.size, hash: 'generated-sample', createdAt: new Date().toISOString() };
}

export async function loadExample(stress = 0) {
  const asset = await makeSampleAsset();
  const doc = stress ? makeStressDoc(stress, { imageAsset: asset }) : makeExampleDoc({ imageAsset: asset });
  applyDoc(normalizeDoc(doc));
}

export async function startup() {
  const params = new URLSearchParams(location.search);
  if (params.has('fresh')) await store.clearAutosave();
  if (params.has('stress')) { await loadExample(+params.get('stress') || 200); return 'stress'; }
  const t = params.has('fresh') ? null : await store.autosaveRead();
  if (t) {
    try {
      loadText(t, { quiet: true });
      return 'autosave';
    } catch (e) {
      await store.backupWrite(t); toast('Autosave could not be read; it was moved to the backup slot. Loaded example data.', { kind: 'err', ms: 9000 });
    }
  }
  await loadExample();
  return 'example';
}

export { store, uid };
