// Central mutable app state shared by modules (kept tiny on purpose).
export const app = {
  doc: null,            // the live save document (source of truth)
  readOnly: false,      // true when the save is from a newer schema version
  readOnlyRaw: null,    // original text of a read-only save (exported unchanged)
  mode: 'walk',         // walk | paper | board | image | flashcards | build | search | menu
  locked: false,        // pointer lock (or test-mode pretend lock)
  testMode: false,
  scene: null, camera: null, renderer: null,
  objects: new Map(),   // id -> runtime record { obj, root, hit:[], ... }
  roomRuntime: new Map(),
  colliders: [],
  hover: null,          // runtime record under the crosshair
  carrying: null,
  currentRoomId: null,
  dirty: false,
  onChange: [],         // callbacks(reason)
  needsRender: true,    // on-demand rendering: something changed that the view should show
};

export function requestRender() { app.needsRender = true; }

export function markDirty(reason = 'edit') {
  app.needsRender = true;
  if (app.readOnly) return;
  app.dirty = true;
  app.doc.updatedAt = new Date().toISOString();
  for (const f of app.onChange) f(reason);
}

export function canEdit(toastFn) {
  if (app.readOnly) { toastFn?.('This save is read-only (made by a newer version).'); return false; }
  return true;
}
