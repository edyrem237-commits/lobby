// FAKE example data only. Nothing here comes from the user.
import { SCHEMA_VERSION, APP_VERSION, defaultSettings, FURNITURE_DEFAULTS } from './schema.js';

const P = (text, marks) => ({ type: 'text', text, ...(marks ? { marks: marks.map((m) => ({ type: m })) } : {}) });
const para = (...c) => ({ type: 'paragraph', content: c });
const h = (level, text) => ({ type: 'heading', attrs: { level }, content: [P(text)] });
const ul = (...items) => ({ type: 'bulletList', content: items.map((t) => ({ type: 'listItem', content: [para(...(Array.isArray(t) ? t : [P(t)]))] })) });
const ol = (...items) => ({ type: 'orderedList', attrs: { start: 1 }, content: items.map((t) => ({ type: 'listItem', content: [para(P(t))] })) });
const doc = (...c) => ({ type: 'doc', content: c });

const FLAT = -Math.PI / 2;
let n = 0;
const id = (p) => `${p}_ex${(++n).toString(36).padStart(3, '0')}`;

function furn(kind, title, roomId, pos, ry = 0, extra = {}) {
  const d = JSON.parse(JSON.stringify(FURNITURE_DEFAULTS[kind]));
  return { id: id('fur'), type: 'furniture', title, roomId, transform: { position: pos, rotation: [0, ry, 0] }, data: { kind, ...d, ...extra } };
}
function paper(title, roomId, pos, rot, body, color) {
  return { id: id('pap'), type: 'paper', title, roomId, transform: { position: pos, rotation: rot }, data: { bodyFormat: 'tiptap-json/1', body, color: color || '#fffdf6', size: [0.32, 0.42] } };
}

function exampleStrokes() {
  const L = [];
  // densify straight segments so the smoothing renderer keeps sharp corners
  const dense = (pts) => { const o = [pts[0], pts[1]]; for (let i = 2; i < pts.length; i += 2) { const ax = pts[i - 2], ay = pts[i - 1], bx = pts[i], by = pts[i + 1]; const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / 12)); for (let k = 1; k <= n; k++) o.push(ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n); } return o; };
  const s = (color, width, pts) => L.push({ type: 'stroke', id: id('stk'), color, width, points: dense(pts).map((v) => Math.round(v * 10) / 10) });
  // a box
  s('#1e3a8a', 6, [160, 140, 620, 140, 620, 380, 160, 380, 160, 140]);
  // a circle
  const c = []; for (let i = 0; i <= 40; i++) { const a = (i / 40) * Math.PI * 2; c.push(1000 + Math.cos(a) * 140, 260 + Math.sin(a) * 120); } s('#b91c1c', 6, c);
  // arrow between
  s('#111827', 5, [630, 260, 850, 260]); s('#111827', 5, [820, 235, 852, 260, 820, 285]);
  // wave
  const w = []; for (let x = 160; x <= 1440; x += 20) w.push(x, 600 + Math.sin(x / 60) * 40); s('#15803d', 8, w);
  // check mark
  s('#7c3aed', 10, [1250, 220, 1300, 290, 1420, 130]);
  return L;
}

/** @param {object} [opts] { imageAsset } optional asset record for the sample image */
export function makeExampleDoc(opts = {}) {
  n = 0;
  const now = new Date();
  const ago = (h) => new Date(now.getTime() - h * 3600e3).toISOString();
  const rooms = [
    { id: 'room_lobby', name: 'Lobby', layout: { x: 0, z: 0, width: 12, depth: 10, height: 3, floorColor: '#cdbfa8', wallColor: '#ece6da', doors: [{ wall: 'east', offset: 0, width: 1.4, height: 2.3 }, { wall: 'north', offset: -3, width: 1.4, height: 2.3 }] }, ambient: { level: 0.65, color: '#fff4e6' } },
    { id: 'room_studio', name: 'Studio', layout: { x: 11, z: 0, width: 10, depth: 10, height: 3.2, floorColor: '#9fb3b8', wallColor: '#e3ecee', doors: [{ wall: 'west', offset: 0, width: 1.4, height: 2.3 }] }, ambient: { level: 0.6, color: '#eef6ff' } },
    { id: 'room_archive', name: 'Archive', layout: { x: 0, z: -10, width: 12, depth: 10, height: 3, floorColor: '#a89078', wallColor: '#e9dfd0', doors: [{ wall: 'south', offset: -3, width: 1.4, height: 2.3 }] }, ambient: { level: 0.5, color: '#ffe9cc' } },
  ];
  const objects = [];
  const push = (o, editedHoursAgo = 1) => { o.createdAt = ago(editedHoursAgo + 48); o.editedAt = ago(editedHoursAgo); objects.push(o); return o; };

  // ---- Lobby furniture ----
  const desk1 = push(furn('desk', 'Desk 1', 'room_lobby', [-3, 0, -2.6], 0));
  push(furn('chair', 'Chair 1', 'room_lobby', [-3, 0, -1.9], 0));
  push(furn('desk', 'Desk 2', 'room_lobby', [2.6, 0, -2.6], 0, { color: '#8e6b4a' }));
  push(furn('chair', 'Chair 2', 'room_lobby', [2.6, 0, -1.9], 0.2));
  push(furn('table', 'Table 1', 'room_lobby', [0, 0, 1.4], 0));
  push(furn('shelf', 'Shelf 1', 'room_lobby', [-5.72, 0, 1.2], Math.PI / 2));
  push(furn('cabinet', 'Cabinet 1', 'room_lobby', [5.62, 0, 3.4], -Math.PI / 2));
  push(furn('floorLamp', 'Floor lamp 1', 'room_lobby', [-5.3, 0, 4.3], 0));
  push(furn('deskLamp', 'Desk lamp 1', 'room_lobby', [-3.5, 0.75, -2.8], 0.4));
  push(furn('typewriter', 'Typewriter', 'room_lobby', [-2.55, 0.75, -2.47], 0));
  push(furn('ceilingLight', 'Ceiling light (Lobby)', 'room_lobby', [0, 3 - 0.15, 0], 0));
  push(furn('wallSconce', 'Wall sconce 1', 'room_lobby', [5.81, 1.9, -1.4], -Math.PI / 2));
  push(furn('wallSconce', 'Wall sconce 2', 'room_lobby', [5.81, 1.9, 1.4], -Math.PI / 2, { light: { ...FURNITURE_DEFAULTS.wallSconce.light, color: '#b46bff' } }));

  // ---- Studio ----
  push(furn('desk', 'Desk 3', 'room_studio', [13.5, 0, -4.2], 0, { color: '#d9d4cc' }));
  push(furn('chair', 'Chair 3', 'room_studio', [13.5, 0, -3.5], 0, { color: '#c0392b' }));
  push(furn('bed', 'Bed 1', 'room_studio', [14.8, 0, 3.6], Math.PI));
  push(furn('cabinet', 'Cabinet 2', 'room_studio', [12.8, 0, 4.6], Math.PI, { size: { w: 0.6, h: 0.6, d: 0.45 } }));
  push(furn('stringLights', 'String lights', 'room_studio', [11, 2.6, -4.86], 0, { size: { w: 6, h: 0.35, d: 0.05 } }));
  push(furn('ceilingLight', 'Ceiling light (Studio)', 'room_studio', [11, 3.2 - 0.15, 0], 0, { light: { ...FURNITURE_DEFAULTS.ceilingLight.light, color: '#e8f0ff' } }));
  push(furn('floorLamp', 'Floor lamp 2', 'room_studio', [15.4, 0, -1.2], 0, { light: { ...FURNITURE_DEFAULTS.floorLamp.light, color: '#5b8cff', intensity: 0.8 } }));

  // ---- Archive ----
  push(furn('shelf', 'Shelf 2', 'room_archive', [-4, 0, -14.72], 0));
  push(furn('shelf', 'Shelf 3', 'room_archive', [-2.8, 0, -14.72], 0));
  push(furn('shelf', 'Shelf 4', 'room_archive', [4, 0, -14.72], 0, { color: '#5e4a3a' }));
  push(furn('table', 'Reading table', 'room_archive', [1, 0, -10], 0, { parts: { legs: true, round: true }, size: { w: 1.4, h: 0.74, d: 1.4 } }));
  push(furn('chair', 'Chair 4', 'room_archive', [1, 0, -9.05], 0));
  push(furn('cabinet', 'Cabinet 3', 'room_archive', [5.62, 0, -8], -Math.PI / 2, { size: { w: 1.2, h: 0.9, d: 0.5 }, parts: { doors: 3 } }));
  push(furn('lantern', 'Lantern', 'room_archive', [1.3, 0.74, -10.2], 0));
  push(furn('ceilingLight', 'Ceiling light (Archive)', 'room_archive', [0, 3 - 0.15, -10], 0, { light: { ...FURNITURE_DEFAULTS.ceilingLight.light, intensity: 0.9, color: '#ffd9a0' } }));

  // ---- Boards ----
  const wb = push({ id: id('wbd'), type: 'whiteboard', title: 'Whiteboard (wall)', roomId: 'room_lobby', transform: { position: [0.2, 1.55, -4.88], rotation: [0, 0, 0] }, data: { mount: 'wall', size: [2.4, 1.2], canvas: { w: 1600, h: 800 }, background: '#fbfbfb', layers: exampleStrokes() } }, 3);
  const standLayers = [];
  if (opts.imageAsset) standLayers.push({ type: 'image', id: id('img'), assetId: opts.imageAsset.id, x: 520, y: 380, w: 560, h: 380, rotation: -0.06 });
  standLayers.push({ type: 'stroke', id: id('stk'), color: '#b91c1c', width: 7, points: [880, 120, 1100, 120, 1100, 230] });
  push({ id: id('wbd'), type: 'whiteboard', title: 'Moodboard (stand)', roomId: 'room_studio', transform: { position: [9, 0, -1.6], rotation: [0, Math.PI / 2 - 0.3, 0] }, data: { mount: 'stand', size: [1.6, 1.0], canvas: { w: 1600, h: 1000 }, background: '#ffffff', layers: standLayers } }, 5);
  const pin = push({ id: id('pin'), type: 'pinboard', title: 'Pinboard: Project Atlas', roomId: 'room_lobby', transform: { position: [-2.2, 1.5, 4.88], rotation: [0, Math.PI, 0] }, data: { size: [2.0, 1.1], color: '#c49a6c' } }, 10);

  // ---- Papers ----
  const deskTop = 0.752;
  const food = push(paper('Food', 'room_lobby', [-3.25, deskTop, -2.5], [FLAT, 0.15, 0], doc(
    h(1, 'Food'), para(P('Meal ideas for the '), P('fake', ['italic']), P(' week:')),
    ul('Lentil soup', [P('Tacos', ['bold']), P(' on Thursday')], 'Overnight oats'),
    para(P('Buy: ', ['bold']), P('lemons, rice, spinach')))), 0.5);
  push(paper('Ideas inbox', 'room_lobby', [-2.98, deskTop + 0.002, -2.72], [FLAT, -0.25, 0], doc(h(2, 'Ideas inbox'), ul('A walkable notes lobby', 'Pinboard strings for links', 'Lamp presets for night'), para(P('Sort these on '), P('Friday', ['underline']), P('.'))), '#fff8d6'), 2);
  push(paper('Reading list', 'room_lobby', [2.4, deskTop, -2.55], [FLAT, 0.05, 0], doc(h(2, 'Reading list'), ol('The Example Book', 'Notes on Placeholders', 'A Very Fake Novel'), para(P('Strike done ones: '), P('Old pamphlet', ['strike'])))), 6);
  push(paper('Weekend plan', 'room_lobby', [0.4, 0.742, 1.3], [FLAT, 0.3, 0], doc(h(2, 'Weekend plan'), para(P('Saturday', ['bold'])), ul('Long walk', 'Clean desk'), para(P('Sunday', ['bold'])), ul('Draw on the whiteboard'))), 20);
  push(paper('Budget sketch', 'room_lobby', [-0.4, 0.742, 1.5], [FLAT, -0.2, 0], doc(h(2, 'Budget sketch'), para(P('All numbers are '), P('made up', ['italic', 'bold']), P('.')), ul('Rent: 1000', 'Food: 300', 'Fun: 120')), '#eaf6ff'), 30);
  push({ id: id('dek'), type: 'flashcards', title: 'Cloud types (example deck)', roomId: 'room_lobby', transform: { position: [0.9, 0.744, 1.55], rotation: [FLAT, 0.2, 0] }, data: { size: [0.16, 0.11], color: '#f7f1e6', cards: [
    { id: id('crd'), front: 'Cumulus', back: 'Puffy fair-weather heaps with flat bases.' },
    { id: id('crd'), front: 'Cirrus', back: 'Thin, wispy ice-crystal clouds high in the sky.' },
    { id: id('crd'), front: 'Stratus', back: 'A low, uniform gray layer that can bring drizzle.' },
    { id: id('crd'), front: 'Cumulonimbus', back: 'Tall thunderclouds that can bring rain, hail, or lightning.' },
    { id: id('crd'), front: 'Altostratus', back: 'Mid-level gray or blue-gray sheets that often precede a warm front.' },
  ] } }, 1);
  push(paper('Floor note', 'room_lobby', [1.8, 0.002, 3.2], [FLAT, 0.8, 0], doc(para(P('Someone dropped this note on the floor. It is only an example.')))), 40);
  // pinned papers (vertical, on the pinboard surface which faces -Z)
  const pz = 4.88 - 0.03;
  const atlas = push(paper('Project Atlas: goal', 'room_lobby', [-2.85, 1.55, pz], [0, Math.PI, 0], doc(h(2, 'Goal'), para(P('Ship a '), P('tiny', ['bold']), P(' prototype of the lobby.')))), 12);
  const atlas2 = push(paper('Project Atlas: tasks', 'room_lobby', [-2.2, 1.5, pz], [0, Math.PI, 0], doc(h(2, 'Tasks'), ul('Walk around', 'Edit papers', 'Draw'))), 11);
  const atlas3 = push(paper('Project Atlas: risks', 'room_lobby', [-1.55, 1.58, pz], [0, Math.PI, 0], doc(h(2, 'Risks'), ul('Too many features', 'Save format drift')), '#ffe9e9'), 9);
  // studio + archive
  push(paper('Sketch notes', 'room_studio', [13.2, deskTop, -4.25], [FLAT, 0.1, 0], doc(h(2, 'Sketch notes'), para(P('Try warm string lights with a '), P('blue', ['italic']), P(' floor lamp.')))), 4);
  push(paper('Garden layout', 'room_archive', [0.75, 0.742, -9.85], [FLAT, 0.4, 0], doc(h(2, 'Garden layout'), ul('Herbs by the door', 'Tomatoes in the sun'))), 50);
  push(paper('Book quotes', 'room_archive', [1.2, 0.742, -10.35], [FLAT, -0.6, 0], doc(h(2, 'Book quotes'), para(P('"This is a placeholder quote."', ['italic'])))), 70);
  push(paper('Old minutes (fake)', 'room_archive', [-4.0, 0.55, -14.65], [FLAT, 0, 0], doc(h(2, 'Old minutes'), para(P('Nothing real happened here.')))), 300);
  push(paper('Gift ideas', 'room_archive', [-2.8, 1.02, -14.65], [FLAT, 0.1, 0], doc(h(2, 'Gift ideas'), ul('Socks', 'A plant', 'Example voucher')), '#f3ecff'), 120);

  if (opts.imageAsset) {
    push({ id: id('imc'), type: 'image', title: opts.imageAsset.name || 'Sample image', roomId: 'room_lobby', transform: { position: [3.0, deskTop, -2.4], rotation: [FLAT, -0.35, 0] }, data: { assetId: opts.imageAsset.id, caption: 'Generated sample picture (fake)', size: [0.42, 0.28] } }, 8);
  }

  const links = [
    { id: id('lnk'), from: atlas.id, to: atlas2.id, label: 'leads to', color: '#d62828' },
    { id: id('lnk'), from: atlas2.id, to: atlas3.id, label: 'watch out', color: '#d62828' },
  ];
  void desk1; void food; void wb; void pin;
  const out = {
    schemaVersion: SCHEMA_VERSION, appVersion: APP_VERSION,
    createdAt: ago(72), updatedAt: now.toISOString(),
    settings: defaultSettings(),
    view: { roomId: 'room_lobby', player: { position: [0, 0, 3.4], yaw: 0, pitch: -0.05 } },
    rooms, objects, links,
    assets: opts.imageAsset ? [opts.imageAsset] : [],
    extensions: {},
  };
  return out;
}

/** Example doc + extra generated papers, for the performance test. */
export function makeStressDoc(total = 200, opts = {}) {
  const d = makeExampleDoc(opts);
  const have = d.objects.filter((o) => o.type === 'paper').length;
  const rooms = d.rooms;
  let k = 0;
  for (let i = have; i < total; i++, k++) {
    const r = rooms[k % rooms.length];
    const L = r.layout;
    const idx = Math.floor(k / rooms.length);
    const cols = 9;
    const x = L.x - L.width / 2 + 1.2 + (idx % cols) * ((L.width - 2.4) / (cols - 1));
    const z = L.z + L.depth / 2 - 1.0 - Math.floor(idx / cols) * 0.55;
    d.objects.push({
      id: `pap_stress${i}`, type: 'paper', title: `Stress paper ${i + 1}`, roomId: r.id,
      createdAt: d.createdAt, editedAt: d.updatedAt,
      transform: { position: [x, 0.002 + (i % 3) * 0.001, z], rotation: [FLAT, (i * 0.37) % 1 - 0.5, 0] },
      data: { bodyFormat: 'tiptap-json/1', color: '#fffdf6', size: [0.32, 0.42], body: { type: 'doc', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: `Stress paper ${i + 1}` }] }, { type: 'paragraph', content: [{ type: 'text', text: `Generated filler text number ${i + 1} for the 200-paper performance test. Lorem ipsum style placeholder words fill this space.` }] }] } },
    });
  }
  return d;
}
