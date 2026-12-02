// World-level undo/redo for deleted objects (papers, cards, decks, images, furniture, typewriters).
// Snapshots keep full object state: transform, body, textures/assets by id, strokes, layers, typed text.
import { app, markDirty, requestRender } from '../state.js';
import { toast } from './dom.js';
import { removeObject, rebuildColliders, rebuildLinks, updateRoomId, captureRoomsSnapshot, applyRoomsSnapshot } from '../world/world.js';
import { createRecord } from '../world/objects.js';
import { deepClone } from '../util.js';

const undoStack = [];
const redoStack = [];
const LIMIT = 40;

function dismissDeleteToasts() {
  const box = document.getElementById('toasts');
  if (!box) return;
  for (const el of [...box.querySelectorAll('.toast')]) {
    if (/^Deleted\b/.test(el.textContent || '')) el.remove();
  }
}

export function snapshotRecords(recs) {
  return recs.filter(Boolean).map((rec) => {
    const id = rec.obj.id;
    const index = app.doc.objects.findIndex((o) => o.id === id);
    const links = app.doc.links.filter((l) => l.from === id || l.to === id).map((l) => deepClone(l));
    // Keep the live object reference so restorations bring back the exact same data
    // (body, layers, strokes, card art, typewriter feed). deepClone is used only for links.
    return { index, obj: rec.obj, links };
  });
}

function restoreSnaps(snaps) {
  const ordered = snaps.slice().sort((a, b) => a.index - b.index);
  for (const snap of ordered) {
    if (app.objects.get(snap.obj.id)) continue;
    const list = app.doc.objects;
    if (!list.some((o) => o.id === snap.obj.id)) {
      const at = Math.min(Math.max(0, snap.index), list.length);
      list.splice(at, 0, snap.obj);
    }
    if (!app.objects.get(snap.obj.id)) createRecord(snap.obj);
    if (snap.links?.length) {
      const have = new Set(app.doc.links.map((l) => l.id));
      for (const l of snap.links) if (!have.has(l.id)) app.doc.links.push(deepClone(l));
    }
    const rec = app.objects.get(snap.obj.id);
    if (rec) updateRoomId(rec);
  }
  rebuildColliders();
  rebuildLinks();
  requestRender();
}

function removeSnaps(snaps) {
  for (const snap of snaps.slice().reverse()) {
    if (app.objects.get(snap.obj.id) || app.doc.objects.some((o) => o.id === snap.obj.id)) {
      removeObject(snap.obj.id);
    }
  }
  requestRender();
}

export function pushDelete(snaps, label) {
  if (!snaps?.length) return;
  undoStack.push({ kind: 'delete', snaps, label: label || snaps[0].obj.title || 'object' });
  if (undoStack.length > LIMIT) undoStack.shift();
  redoStack.length = 0;
}

export function pushRoomsOp(label, before, after) {
  if (!before || !after) return;
  undoStack.push({ kind: 'rooms', label: label || 'room edit', before, after });
  if (undoStack.length > LIMIT) undoStack.shift();
  redoStack.length = 0;
}

export function worldUndo() {
  const op = undoStack.pop();
  if (!op) return false;
  if (op.kind === 'delete') restoreSnaps(op.snaps);
  else if (op.kind === 'rooms') applyRoomsSnapshot(op.before);
  redoStack.push(op);
  markDirty('world-undo');
  dismissDeleteToasts();
  toast(op.kind === 'rooms' ? `Undid ${op.label}` : `Restored "${op.label}"`);
  return true;
}

export function worldRedo() {
  const op = redoStack.pop();
  if (!op) return false;
  if (op.kind === 'delete') removeSnaps(op.snaps);
  else if (op.kind === 'rooms') applyRoomsSnapshot(op.after);
  undoStack.push(op);
  markDirty('world-redo');
  toast(op.kind === 'rooms' ? `Redid ${op.label}` : `Deleted "${op.label}"`);
  return true;
}

export function canWorldUndo() { return undoStack.length > 0; }
export function canWorldRedo() { return redoStack.length > 0; }
export function worldHistoryState() {
  return {
    undo: undoStack.length,
    redo: redoStack.length,
    nextUndo: undoStack[undoStack.length - 1]?.label || null,
    nextRedo: redoStack[redoStack.length - 1]?.label || null,
  };
}
export function clearWorldHistory() { undoStack.length = 0; redoStack.length = 0; }
