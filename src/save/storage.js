// Persistence: localStorage autosave (IndexedDB fallback when the save is too big for
// localStorage), optional File System Access autosave, export/import and backups.
import { localDateStamp } from '../util.js';

const LS_KEY = 'lobby.autosave.v1';
const BACKUP_KEY = 'lobby.backup.v1';
const IDB_NAME = 'lobby';
const IDB_STORE = 'kv';

function idb() {
  return new Promise((res, rej) => {
    if (!('indexedDB' in window)) return rej(new Error('no indexedDB'));
    const r = indexedDB.open(IDB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(IDB_STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbSet(key, val) {
  const db = await idb();
  await new Promise((res, rej) => { const tx = db.transaction(IDB_STORE, 'readwrite'); tx.objectStore(IDB_STORE).put(val, key); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
}
async function idbGet(key) {
  try {
    const db = await idb();
    return await new Promise((res, rej) => { const tx = db.transaction(IDB_STORE, 'readonly'); const g = tx.objectStore(IDB_STORE).get(key); g.onsuccess = () => res(g.result); g.onerror = () => rej(g.error); });
  } catch { return undefined; }
}
async function idbDel(key) { try { const db = await idb(); const tx = db.transaction(IDB_STORE, 'readwrite'); tx.objectStore(IDB_STORE).delete(key); } catch {} }

/** Save a text blob under a key; localStorage first, IndexedDB if it doesn't fit. */
async function putText(key, text) {
  try {
    localStorage.setItem(key, text);
    idbDel(key);
    return 'localStorage';
  } catch {
    try { localStorage.removeItem(key); } catch {}
    await idbSet(key, text);
    return 'IndexedDB';
  }
}
async function getText(key) {
  let t = null;
  try { t = localStorage.getItem(key); } catch {}
  if (t) return t;
  return (await idbGet(key)) || null;
}

// LAN guests autosave the shared (host's) world under their own key so it never replaces their single-player save.
let autosaveKey = LS_KEY;
export function setAutosaveKey(key) { autosaveKey = key || LS_KEY; }
export const autosaveWrite = (text) => putText(autosaveKey, text);
export const autosaveRead = () => getText(autosaveKey);
export const backupWrite = (text) => putText(BACKUP_KEY, text);
export const backupRead = () => getText(BACKUP_KEY);
export async function clearAutosave() { try { localStorage.removeItem(LS_KEY); } catch {} await idbDel(LS_KEY); }

export const exportFileName = () => `lobby-save-${localDateStamp()}.json`;

export function downloadText(text, name = exportFileName()) {
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
  return name;
}

// ---- File System Access API (Chrome/Edge). Optional. ----
let fileHandle = null;
export const fsSupported = () => typeof window.showSaveFilePicker === 'function';
export const hasFileHandle = () => !!fileHandle;
export const fileHandleName = () => fileHandle?.name || null;

export async function chooseSaveFile() {
  fileHandle = await window.showSaveFilePicker({ suggestedName: exportFileName(), types: [{ description: 'Lobby save', accept: { 'application/json': ['.json'] } }] });
  return fileHandle.name;
}
export async function writeSaveFile(text) {
  if (!fileHandle) return false;
  const w = await fileHandle.createWritable();
  await w.write(text); await w.close();
  return true;
}
export function forgetSaveFile() { fileHandle = null; }

export { idbSet as kvSet, idbGet as kvGet, idbDel as kvDel };
