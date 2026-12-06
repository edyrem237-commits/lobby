// Save format constants, defaults and normalization.
// Rule: normalization only ADDS missing fields with defaults. It never deletes or renames
// anything, so unknown fields (from newer versions or other tools) survive a load/save round trip.

import { defaultKeybinds } from '../input/actions.js';

export const SCHEMA_VERSION = 2;
export const APP_VERSION = '0.8.2';
export const SIZE_WARN_BYTES = 25 * 1024 * 1024;

export const OBJECT_TYPES = ['paper', 'image', 'whiteboard', 'pinboard', 'furniture', 'flashcards', 'notebook'];
export const FURNITURE_KINDS = ['desk', 'table', 'chair', 'shelf', 'bed', 'cabinet', 'typewriter'];
export const PRACTICE_KINDS = ['block', 'jumpPad'];
export const LAMP_KINDS = ['floorLamp', 'deskLamp', 'ceilingLight', 'wallSconce', 'stringLights', 'lantern'];

export const BULB_PRESETS = {
  'Warm white': '#ffd9a0', 'Cool white': '#e8f0ff', Daylight: '#fff8ee', Amber: '#ffb347',
  Red: '#ff4a4a', Green: '#5cff7a', Blue: '#5b8cff', Purple: '#b46bff',
};

export function defaultSettings() {
  return {
    mouseSensitivity: 1,
    invertY: false,
    fov: 75,
    quality: 'medium', // low | medium | high | ultra | auto
    showFps: false,
    snap: true,
    // Build-mode snapping (app 0.7.8, additive). `snap` is kept as a mirror of build.grid for older saves.
    build: { grid: true, gridSize: 0.25, rotateStep: 15, surface: true, surfaceThreshold: 0.15 },
    lighting: { preset: 'evening', shadows: false },
    // Performance (app 0.6.0, additive). Missing fields get these defaults on load.
    performance: { culling: true, maxLights: null, pixelRatioCap: 1.5, adaptiveRes: true, qualityPreset: 'auto' },
    // Typewriter sound (app 0.7.0, additive; 0.7.3 is the mechanical tack, same flag).
    typewriter: { click: true },
    // Recent drawing colors (app 0.7.4, additive). Newest-first hex list, max 12.
    drawing: { recentColors: [] },
    // Movement was added in app 0.2.0 (mode / showHud / tuning). Those fields are still
    // filled for older saves and kept on disk, but the app no longer reads them.
    movement: { mode: 'normal', showHud: false, tuning: {} },
    // Keybinds (added in app 0.3.0; additive). binds: action id -> [primary, secondary]; missing actions get defaults.
    // Older saves may also carry an unused tapMode field; it is kept and ignored.
    keybinds: defaultKeybinds(),
  };
}

export const FURNITURE_DEFAULTS = {
  desk: { size: { w: 1.4, h: 0.75, d: 0.7 }, color: '#b98b5e', parts: { legs: true, drawers: 2 } },
  table: { size: { w: 1.6, h: 0.74, d: 0.9 }, color: '#c9a27a', parts: { legs: true, round: false } },
  chair: { size: { w: 0.46, h: 0.9, d: 0.48 }, color: '#5d6d7e', parts: { back: true } },
  shelf: { size: { w: 1.0, h: 1.9, d: 0.35 }, color: '#8d6e52', parts: { shelves: 4, back: true } },
  bed: { size: { w: 1.5, h: 0.55, d: 2.05 }, color: '#7a8fa8', parts: { headboard: true, pillows: 2 } },
  cabinet: { size: { w: 0.9, h: 1.0, d: 0.5 }, color: '#a7b4bf', parts: { doors: 2 } },
  floorLamp: { size: { w: 0.4, h: 1.65, d: 0.4 }, color: '#2f3640', parts: {}, light: { on: true, color: '#ffd9a0', intensity: 1, range: 6, type: 'point', angle: 45, flicker: false } },
  deskLamp: { size: { w: 0.2, h: 0.45, d: 0.2 }, color: '#d35400', parts: {}, light: { on: true, color: '#ffe2b0', intensity: 0.6, range: 3, type: 'spot', angle: 50, flicker: false } },
  ceilingLight: { size: { w: 0.5, h: 0.15, d: 0.5 }, color: '#f0f0f0', parts: {}, light: { on: true, color: '#fff8ee', intensity: 1.4, range: 9, type: 'point', angle: 60, flicker: false } },
  wallSconce: { size: { w: 0.25, h: 0.3, d: 0.18 }, color: '#c8a165', parts: {}, light: { on: true, color: '#ffb347', intensity: 0.7, range: 4, type: 'point', angle: 70, flicker: false } },
  stringLights: { size: { w: 3.0, h: 0.3, d: 0.05 }, color: '#333333', parts: { bulbs: 14 }, light: { on: true, color: '#ffcf7a', intensity: 0.6, range: 4, type: 'point', angle: 90, flicker: false } },
  block: { size: { w: 1.2, h: 1.2, d: 1.2 }, color: '#8796a8', parts: {} },
  jumpPad: { size: { w: 1.2, h: 0.08, d: 1.2 }, color: '#ffb000', parts: {}, pad: { up: null, forward: null } },
  lantern: { size: { w: 0.22, h: 0.34, d: 0.22 }, color: '#4a4a4a', parts: {}, light: { on: true, color: '#ff9f40', intensity: 0.5, range: 3, type: 'point', angle: 90, flicker: true } },
  typewriter: { size: { w: 0.42, h: 0.22, d: 0.38 }, color: '#2a3f33' },
};

export const isLampKind = (k) => LAMP_KINDS.includes(k);

function fill(target, defaults) {
  for (const [k, v] of Object.entries(defaults)) {
    if (target[k] === undefined) target[k] = typeof v === 'object' && v !== null ? JSON.parse(JSON.stringify(v)) : v;
    else if (v && typeof v === 'object' && !Array.isArray(v) && target[k] && typeof target[k] === 'object' && !Array.isArray(target[k])) fill(target[k], v);
  }
  return target;
}

export function emptyBody() { return { type: 'doc', content: [{ type: 'paragraph' }] }; }
export function emptyCard() { return { id: 'crd_' + Math.random().toString(36).slice(2, 10), front: '', back: '' }; }
export const FLASHCARD_SIZE = [0.16, 0.11];
export const PAPER_ART = { w: 640, h: 840 }; // doodle canvas, matches PAPER_HI
export function defaultFlashcardsData() {
  return { size: [...FLASHCARD_SIZE], color: '#f7f1e6', cards: [emptyCard()] };
}

// Notebook (app 0.8.2, additive). One page = { id, layers: [stroke | line | text, ...] } in a canonical
// NOTEBOOK_PAGE canvas (same layer objects the whiteboard, paper doodles and flashcard sides use).
export const NOTEBOOK_SIZE = [0.15, 0.21];       // closed cover, meters (w, h); aspect matches the page
export const NOTEBOOK_PAGE = { w: 600, h: 800 }; // canonical page canvas units
export const NOTEBOOK_COLORS = ['#2f5d8a', '#8a2f3f', '#2f7a58', '#3b3b46', '#b9772e', '#6b3f8a', '#1f8a8a', '#c8a165'];
export const NOTEBOOK_RULINGS = ['ruled', 'grid', 'plain'];
export const NOTEBOOK_START_PAGES = 8;
export function emptyPage() { return { id: 'pg_' + Math.random().toString(36).slice(2, 10), layers: [] }; }
export function defaultNotebookData() {
  return { size: [...NOTEBOOK_SIZE], color: NOTEBOOK_COLORS[0], ruling: 'ruled', pages: Array.from({ length: NOTEBOOK_START_PAGES }, emptyPage) };
}

const TYPE_DEFAULTS = {
  paper: () => ({ body: emptyBody(), bodyFormat: 'tiptap-json/1', color: '#fffdf6', size: [0.32, 0.42] }),
  image: () => ({ assetId: null, caption: '', size: [0.42, 0.3] }),
  whiteboard: () => ({ mount: 'wall', size: [2.4, 1.2], canvas: { w: 1600, h: 800 }, background: '#fbfbfb', layers: [] }),
  pinboard: () => ({ size: [1.6, 1.0], color: '#c49a6c' }),
  furniture: () => ({ kind: 'desk' }),
  flashcards: () => defaultFlashcardsData(),
  notebook: () => ({ size: [...NOTEBOOK_SIZE], color: NOTEBOOK_COLORS[0], ruling: 'ruled', pages: [] }),
};

export function normalizeObject(o) {
  if (!o.id) o.id = 'obj_' + Math.random().toString(36).slice(2, 12);
  if (!o.title) o.title = o.type ? o.type[0].toUpperCase() + o.type.slice(1) : 'Object';
  const now = new Date().toISOString();
  if (!o.createdAt) o.createdAt = o.editedAt || now;
  if (!o.editedAt) o.editedAt = o.createdAt;
  fill(o, { transform: { position: [0, 0, 0], rotation: [0, 0, 0] } });
  if (!Array.isArray(o.transform.position)) o.transform.position = [0, 0, 0];
  if (!Array.isArray(o.transform.rotation)) o.transform.rotation = [0, 0, 0];
  if (!o.data || typeof o.data !== 'object') o.data = {};
  const td = TYPE_DEFAULTS[o.type];
  if (td) fill(o.data, td());
  if (o.type === 'furniture') {
    const fd = FURNITURE_DEFAULTS[o.data.kind];
    if (fd) fill(o.data, fd);
  }
  if (o.type === 'flashcards') {
    if (!Array.isArray(o.data.cards)) o.data.cards = [];
    o.data.cards = o.data.cards.map((c) => {
      const card = (c && typeof c === 'object') ? c : {};
      if (!card.id) card.id = 'crd_' + Math.random().toString(36).slice(2, 10);
      if (typeof card.front !== 'string') card.front = card.front == null ? '' : String(card.front);
      if (typeof card.back !== 'string') card.back = card.back == null ? '' : String(card.back);
      return card;
    });
    if (!Array.isArray(o.data.size) || o.data.size.length < 2) o.data.size = [...FLASHCARD_SIZE];
  }
  if (o.type === 'notebook') {
    if (!Array.isArray(o.data.size) || o.data.size.length < 2) o.data.size = [...NOTEBOOK_SIZE];
    if (!NOTEBOOK_RULINGS.includes(o.data.ruling)) o.data.ruling = 'ruled';
    if (!Array.isArray(o.data.pages)) o.data.pages = [];
    o.data.pages = o.data.pages.map((p) => {
      const page = (p && typeof p === 'object') ? p : {};
      if (!page.id) page.id = 'pg_' + Math.random().toString(36).slice(2, 10);
      if (!Array.isArray(page.layers)) page.layers = [];
      return page;
    });
    if (!o.data.pages.length) o.data.pages.push(emptyPage()); // a notebook always has at least one page
  }
  return o;
}

function openingId(prefix) {
  return prefix + Math.random().toString(36).slice(2, 10);
}

/** Coerce a legacy singular `door` / `window` field into the array, then ensure every opening has an id. Never deletes the singular field. */
function normalizeOpenings(layout, plural, singular, prefix) {
  if (!layout || typeof layout !== 'object') return;
  if (!Array.isArray(layout[plural])) layout[plural] = layout[plural] ? [layout[plural]] : [];
  const one = layout[singular];
  if (one && typeof one === 'object' && !Array.isArray(one)) {
    const same = layout[plural].some((d) => d && d.wall === one.wall
      && Math.abs((d.offset || 0) - (one.offset || 0)) < 1e-6
      && Math.abs((d.width || 0) - (one.width || 0)) < 1e-6);
    if (!same) layout[plural].push(one);
  }
  for (const o of layout[plural]) {
    if (o && !o.id) o.id = openingId(prefix);
  }
}

export function normalizeRoom(r) {
  fill(r, {
    name: 'Room',
    layout: { x: 0, z: 0, width: 8, depth: 8, height: 3, floorColor: '#d8d2c4', wallColor: '#eeeae2', ceilingColor: '#f7f5f0', doors: [], windows: [] },
    ambient: { level: 0.6, color: '#ffffff' },
  });
  normalizeOpenings(r.layout, 'doors', 'door', 'dor_');
  normalizeOpenings(r.layout, 'windows', 'window', 'win_');
  return r;
}

export function normalizeDoc(doc) {
  const now = new Date().toISOString();
  const hadKeybinds = !!(doc.settings && doc.settings.keybinds);
  const hadBuild = !!(doc.settings && doc.settings.build);
  fill(doc, {
    schemaVersion: SCHEMA_VERSION,
    appVersion: APP_VERSION,
    createdAt: now,
    updatedAt: now,
    settings: defaultSettings(),
    view: { roomId: null, player: { position: [0, 0, 2], yaw: 0, pitch: 0 } },
    rooms: [],
    objects: [],
    links: [],
    assets: [],
    extensions: {},
  });
  const kb = doc.settings.keybinds;
  if (!kb.binds || typeof kb.binds !== 'object') kb.binds = defaultKeybinds().binds;
  for (const [k, v] of Object.entries(kb.binds)) if (!Array.isArray(v)) kb.binds[k] = [null, null];
  // 0.2.0 saves kept stimKey / crouchCtrl on settings.movement. Those actions are gone;
  // the fields stay in the file untouched and are not copied into keybinds.
  // Older saves only had settings.snap (boolean, 5 cm). Copy that onto build.grid
  // when settings.build was missing so we do not turn snap back on for them.
  if (!hadBuild && doc.settings.snap === false) doc.settings.build.grid = false;
  doc.settings.snap = !!doc.settings.build.grid;
  doc.rooms.forEach(normalizeRoom);
  doc.objects.forEach(normalizeObject);
  doc.links = doc.links.filter((l) => l && l.from && l.to);
  doc.links.forEach((l) => { if (!l.id) l.id = 'lnk_' + Math.random().toString(36).slice(2, 10); if (l.label === undefined) l.label = ''; });
  return doc;
}
