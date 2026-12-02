// Generates the FAKE fixture saves in tests/fixtures. Run once; the files are committed and must not
// be regenerated after a release (old fixtures are the backwards-compat contract).
import { writeFileSync } from 'node:fs';
import zlib from 'node:zlib';

function crc32(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function chunk(type, data) { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); }
export function makePNG(w, h, fn) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const [r, g, b] = fn(x, y); const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const png = makePNG(64, 40, (x, y) => [40 + x * 3, 90 + y * 3, 200 - x]);
const T = '2026-11-01T12:00:00.000Z';
const v1 = {
  schemaVersion: 1, appVersion: '0.1.0', createdAt: T, updatedAt: T,
  futureTopLevelField: { note: 'unknown top-level field; must survive load + save' },
  settings: { mouseSensitivity: 1.2, invertY: false, fov: 80, quality: 'medium', showFps: false, snap: true, lighting: { preset: 'evening', shadows: false }, futureSetting: 42 },
  view: { roomId: 'room_a', player: { position: [0, 0, 2], yaw: 0, pitch: 0 } },
  rooms: [
    { id: 'room_a', name: 'Fixture Hall', layout: { x: 0, z: 0, width: 10, depth: 8, height: 3, floorColor: '#c8bca8', wallColor: '#ece6da', doors: [{ wall: 'east', offset: 0, width: 1.4, height: 2.3 }] }, ambient: { level: 0.6, color: '#ffffff' }, futureRoomField: 'keep me' },
    { id: 'room_b', name: 'Fixture Side Room', layout: { x: 9, z: 0, width: 8, depth: 8, height: 3, floorColor: '#9fb3b8', wallColor: '#e3ecee', doors: [{ wall: 'west', offset: 0, width: 1.4, height: 2.3 }] }, ambient: { level: 0.5, color: '#eef6ff' } },
  ],
  objects: [
    { id: 'fur_desk1', type: 'furniture', title: 'Desk 1', roomId: 'room_a', createdAt: T, editedAt: T, transform: { position: [-2, 0, -2], rotation: [0, 0, 0] }, data: { kind: 'desk', size: { w: 1.4, h: 0.75, d: 0.7 }, color: '#b98b5e', parts: { legs: true, drawers: 1 }, futureFurnitureField: true } },
    { id: 'fur_lamp1', type: 'furniture', title: 'Floor lamp 1', roomId: 'room_a', createdAt: T, editedAt: T, transform: { position: [3.5, 0, -3], rotation: [0, 0, 0] }, data: { kind: 'floorLamp', size: { w: 0.4, h: 1.65, d: 0.4 }, color: '#2f3640', parts: {}, light: { on: true, color: '#ffd9a0', intensity: 1, range: 6, type: 'point', angle: 45, flicker: false } } },
    { id: 'pap_food', type: 'paper', title: 'Food', roomId: 'room_a', createdAt: T, editedAt: T, futureObjectField: [1, 2, 3], transform: { position: [-2, 0.7525, -2], rotation: [-1.5708, 0, 0] }, data: { bodyFormat: 'tiptap-json/1', color: '#fffdf6', size: [0.32, 0.42], body: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Food' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'Fixture text with ' }, { type: 'text', text: 'bold', marks: [{ type: 'bold' }] }, { type: 'text', text: ' words.' }] }] }, futureDataField: 'x' } },
    { id: 'pap_side', type: 'paper', title: 'Side room note', roomId: 'room_b', createdAt: T, editedAt: T, transform: { position: [10, 0.0025, 1], rotation: [-1.5708, 0.4, 0] }, data: { body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'A paper in the other room.' }] }] } } },
    { id: 'wbd_wall', type: 'whiteboard', title: 'Fixture board', roomId: 'room_a', createdAt: T, editedAt: T, transform: { position: [0, 1.5, -3.88], rotation: [0, 0, 0] }, data: { mount: 'wall', size: [2.4, 1.2], canvas: { w: 1600, h: 800 }, background: '#fbfbfb', layers: [{ type: 'stroke', id: 's1', color: '#1d4ed8', width: 6, points: [100, 100, 400, 300, 700, 120] }, { type: 'image', id: 'i1', assetId: 'ast_fixture', x: 900, y: 200, w: 400, h: 250, rotation: 0.1 }] } },
    { id: 'img_card', type: 'image', title: 'Fixture image', roomId: 'room_a', createdAt: T, editedAt: T, transform: { position: [-1.6, 0.7525, -2.1], rotation: [-1.5708, 0.2, 0] }, data: { assetId: 'ast_fixture', caption: 'tiny generated gradient', size: [0.4, 0.25] } },
    { id: 'stk_future', type: 'stickyNote', title: 'Sticky from the future', roomId: 'room_a', createdAt: T, editedAt: T, transform: { position: [1, 0, 1], rotation: [0, 0, 0] }, data: { text: 'An object type this app does not know. It must be kept.' } },
  ],
  links: [{ id: 'lnk1', from: 'pap_food', to: 'img_card', label: 'see', color: '#d62828' }],
  assets: [{ id: 'ast_fixture', name: 'fixture.png', mime: 'image/png', width: 64, height: 40, bytes: png.toString('base64'), size: png.length, hash: 'fixture' }],
  extensions: { 'com.example.plugin': { enabled: true, data: [1, 2] } },
};
writeFileSync('tests/fixtures/v1-basic.json', JSON.stringify(v1, null, 2));
// v1 + a PARTIAL keybinds block (app 0.3.0): one rebound action, one unknown future action, no other entries
const v1k = JSON.parse(JSON.stringify(v1));
v1k.settings.keybinds = { binds: { forward: ['KeyT', null], futureAction: ['KeyK', null] }, tapMode: 'always' };
writeFileSync('tests/fixtures/v1-keybinds.json', JSON.stringify(v1k, null, 2));

// v0: the pre-release draft shape (no schemaVersion)
const v0 = {
  createdAt: T, updatedAt: T,
  rooms: [{ id: 'room_a', name: 'Draft Hall', layout: { x: 0, z: 0, width: 8, depth: 8, height: 3 } }],
  papers: [{ id: 'p1', title: 'Draft paper', text: 'line one\nline two', x: 0, y: 0.002, z: 1, roomId: 'room_a', draftExtra: 'kept' }],
  whiteboard: { id: 'wb0', title: 'Draft board', position: [0, 1.5, -3.88], strokes: [{ color: '#000000', width: 4, points: [10, 10, 200, 200] }] },
};
writeFileSync('tests/fixtures/v0-draft.json', JSON.stringify(v0, null, 2));

// v2: a save from a hypothetical NEWER app (must open read-only)
const v2 = { ...JSON.parse(JSON.stringify(v1)), schemaVersion: 2, appVersion: '9.0.0', newV2Thing: { renamed: true } };
writeFileSync('tests/fixtures/v2-future.json', JSON.stringify(v2, null, 2));
const v3 = { ...JSON.parse(JSON.stringify(v1)), schemaVersion: 3, appVersion: '9.0.0', newV3Thing: { renamed: true } };
writeFileSync('tests/fixtures/v3-future.json', JSON.stringify(v3, null, 2));
writeFileSync('tests/fixtures/big-photo.png', makePNG(3000, 2000, (x, y) => [(x * 7) & 255, (y * 5) & 255, ((x + y) * 3) & 255]));
console.log('fixtures written');
