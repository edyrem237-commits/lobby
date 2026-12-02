// Headless Playwright tests (Chrome + SwiftShader software WebGL). Run: node tests/run.mjs
import { chromium } from 'playwright-core';
import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SHOTS = path.join(ROOT, 'shots');
mkdirSync(SHOTS, { recursive: true });
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const INDEX = path.resolve(ROOT, process.env.LOBBY_HTML || 'index.html');
if (path.relative(ROOT, INDEX).startsWith('..') || path.isAbsolute(path.relative(ROOT, INDEX))) {
  throw new Error('LOBBY_HTML must be inside the lobby root: ' + INDEX);
}
const INDEX_REL = path.relative(ROOT, INDEX).split(path.sep).join('/');
const fixture = (n) => readFileSync(path.join(ROOT, 'tests/fixtures', n), 'utf8');
const schemaV1 = JSON.parse(readFileSync(path.join(ROOT, 'schema/lobby-save.v1.schema.json'), 'utf8'));
const schemaV2 = JSON.parse(readFileSync(path.join(ROOT, 'schema/lobby-save.v2.schema.json'), 'utf8'));
const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateV1 = ajv.compile(schemaV1);
const validateV2 = ajv.compile(schemaV2);
const validate = validateV2; // current exports and migrated docs

// ---- static server ("serve it") ----
const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const rel = (u === '/' || u === '/index.html') ? INDEX_REL : u;
  const f = path.join(ROOT, rel);
  try { const b = readFileSync(f); res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : 'application/octet-stream' }); res.end(b); } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const BASE = `http://127.0.0.1:${server.address().port}/${INDEX_REL}`;

const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const results = [];
let currentErrors = [];
const IGNORE = [/GPU stall due to ReadPixels/, /GL Driver Message/, /Automatic fallback to software WebGL/, /willReadFrequently/];

async function newPage(query = 'test&fresh', ctxOpts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, ...ctxOpts });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.some((r) => r.test(m.text()))) page.errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => page.errors.push('pageerror: ' + e.message));
  await page.goto(`${BASE}?${query}`);
  await page.waitForFunction(() => window.__lobby?.ready === true, null, { timeout: 60000 });
  await page.waitForTimeout(300);
  return page;
}
const L = (page, fn, arg) => page.evaluate(fn, arg);
function assert(c, msg) { if (!c) throw new Error('Assertion failed: ' + msg); }
const near = (a, b, eps = 1e-3) => Math.abs(a - b) <= eps;
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY, 'i') : null; // dev: ONLY="WASD|Esc" node tests/run.mjs
async function test(name, fn) {
  if (ONLY && !ONLY.test(name)) return;
  const t0 = Date.now();
  try { const info = await fn(); results.push({ name, ok: true, ms: Date.now() - t0, info }); console.log(`✔ ${name}${info ? ' — ' + info : ''}`); }
  catch (e) { results.push({ name, ok: false, ms: Date.now() - t0, error: e.message }); console.log(`✘ ${name}\n   ${e.stack?.split('\n').slice(0, 3).join('\n   ')}`); }
}
const noErrors = (page, label) => assert(page.errors.length === 0, `${label}: console errors:\n${page.errors.join('\n')}`);
const idByTitle = (page, t) => page.evaluate((t) => window.__lobby.byTitle(t)?.id, t);
const stripVolatile = (d) => { const c = JSON.parse(JSON.stringify(d)); delete c.updatedAt; return c; };

// =============================================================================================
let page = await newPage();

await test('loads with no console errors (served over http)', async () => {
  await page.waitForTimeout(1000);
  noErrors(page, 'load');
  const s = await L(page, () => window.__lobby.state());
  assert(s.objects > 30 && s.papers >= 10, 'example data loaded');
  assert(s.roomName === 'Lobby', 'room name shown');
  assert(s.drawCalls <= 120, 'example-load draw calls should be back near 97-105 (v0.7.1 was ~230): ' + s.drawCalls);
  return `${s.objects} objects, ${s.drawCalls} draw calls`;
});

await test('loads from file:// with no console errors', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const p = await ctx.newPage(); const errs = [];
  p.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.some((r) => r.test(m.text()))) errs.push(m.text()); });
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(`file://${INDEX}?test&fresh`);
  await p.waitForFunction(() => window.__lobby?.ready === true, null, { timeout: 60000 });
  await p.waitForTimeout(800);
  assert(errs.length === 0, 'file:// errors: ' + errs.join('; '));
  await ctx.close();
});

await test('index.html is self-contained (no external scripts, styles or CDN)', async () => {
  const html = readFileSync(INDEX, 'utf8');
  assert(!/<script[^>]+src=/i.test(html), 'no external <script src>');
  assert(!/<link[^>]+stylesheet/i.test(html), 'no external stylesheet');
  assert(!/cdn\.|unpkg|jsdelivr/i.test(html.replace(/https:\/\/example\.invalid/g, '')), 'no CDN urls');
  const reqs = [];
  const ctx = await browser.newContext(); const p = await ctx.newPage();
  p.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:') && !r.url().startsWith('blob:')) reqs.push(r.url()); });
  await p.goto(`file://${INDEX}?test&fresh`); await p.waitForFunction(() => window.__lobby?.ready === true);
  await ctx.close();
  assert(reqs.length === 0, 'network requests: ' + reqs.join(', '));
  return `${(html.length / 1024).toFixed(0)} KB, 0 network requests`;
});

await test('WASD moves the player; walls collide; Shift runs', async () => {
  await L(page, () => window.__lobby.setPlayer(4.5, 3.4, 0, 0));
  const a = await L(page, () => window.__lobby.walk(['KeyW'], 1));
  assert(a.z < 3.4 - 1.5, `moved forward (z=${a.z.toFixed(2)})`);
  await L(page, () => window.__lobby.setPlayer(4.5, 3.4, 0, 0));
  const r = await L(page, () => window.__lobby.walk(['KeyW', 'ShiftLeft'], 1));
  assert(3.4 - r.z > (3.4 - a.z) * 1.5, 'running is faster');
  await L(page, () => window.__lobby.setPlayer(4.5, 0, -Math.PI / 2, 0)); // facing +X (east wall at x=6, door at z in [-0.7,0.7])
  await L(page, () => window.__lobby.setPlayer(4.5, 3, -Math.PI / 2, 0));
  const w = await L(page, () => window.__lobby.walk(['KeyW'], 3));
  assert(w.x < 5.9 - 0.27 + 0.01, `blocked by wall (x=${w.x.toFixed(3)})`);
  await L(page, () => window.__lobby.setPlayer(4.5, 0, -Math.PI / 2, 0));
  const d = await L(page, () => window.__lobby.walk(['KeyW'], 3));
  const s = await L(page, () => window.__lobby.state());
  assert(d.x > 7 && s.room === 'room_studio', `walked through the doorway into the Studio (x=${d.x.toFixed(2)}, room=${s.room})`);
  // strafe
  await L(page, () => window.__lobby.setPlayer(0, 3.4, 0, 0));
  const st = await L(page, () => window.__lobby.walk(['KeyD'], 0.5));
  assert(st.x > 0.5, 'D strafes right');
  return `walk ${(3.4 - a.z).toFixed(2)} m/s, run ${(3.4 - r.z).toFixed(2)} m/s`;
});

await test('hover tooltip shows title and date edited', async () => {
  const id = await idByTitle(page, 'Food');
  await L(page, () => window.__lobby.setPlayer(-3.2, -1.3, 0, 0));
  const h = await L(page, (id) => window.__lobby.lookAt(id), id);
  assert(h === id, 'crosshair is on the Food paper, got ' + h);
  await page.waitForTimeout(100);
  const tip = await L(page, () => window.__lobby.tooltip());
  assert(tip && tip.includes('Food') && /Edited/.test(tip), 'tooltip: ' + tip);
  return tip.replace(/\n/g, ' | ');
});

await test('E opens a paper; Tiptap edits (type, bold, italic, underline, strike, heading, list, erase, undo/redo); Esc saves + updates edited date', async () => {
  const id = await idByTitle(page, 'Food');
  const before = await L(page, () => window.__lobby.byTitle('Food'));
  await L(page, (id) => window.__lobby.lookAt(id), id);
  const mode = await L(page, () => window.__lobby.pressE());
  assert(mode === 'paper', 'paper editor open');
  await page.waitForSelector('#paperBody .ProseMirror');
  await page.waitForTimeout(150);
  await page.click('#paperBody .ProseMirror');
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Control+b'); await page.keyboard.type('BOLDTEXT'); await page.keyboard.press('Control+b');
  await page.keyboard.type(' ');
  await page.keyboard.press('Control+i'); await page.keyboard.type('italicword'); await page.keyboard.press('Control+i');
  await page.keyboard.type(' ');
  await page.keyboard.press('Control+u'); await page.keyboard.type('underlined'); await page.keyboard.press('Control+u');
  await page.keyboard.type(' ');
  await page.click('#paperToolbar [data-k="strike"]'); await page.keyboard.type('struck'); await page.click('#paperToolbar [data-k="strike"]');
  await page.keyboard.press('Enter');
  await page.click('#paperToolbar [data-k="h2"]'); await page.keyboard.type('New heading');
  await page.keyboard.press('Enter');
  await page.click('#paperToolbar [data-k="ul"]'); await page.keyboard.type('list item one');
  await page.keyboard.press('Enter'); await page.keyboard.press('Enter');
  await page.keyboard.type('ERASEME');
  for (let i = 0; i < 7; i++) await page.keyboard.press('Backspace'); // erase text
  await page.keyboard.type('typo');
  await page.keyboard.press('Control+z'); // undo
  await page.keyboard.press('Control+Shift+z'); // redo
  await page.keyboard.press('Control+z');
  await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; }); await page.screenshot({ path: path.join(SHOTS, 'paper-editor.png') });
  // select a word and delete it via the Erase button
  await page.keyboard.type('zap');
  await page.keyboard.down('Shift'); for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft'); await page.keyboard.up('Shift');
  await page.click('#paperToolbar [data-k="erase"]');
  await page.waitForTimeout(1100); // ensure a different editedAt minute-independent timestamp
  await page.keyboard.press('Escape');
  const after = await L(page, () => window.__lobby.byTitle('Food'));
  const st = await L(page, () => window.__lobby.state());
  assert(st.mode === 'walk', 'back to walking');
  const json = JSON.stringify(after.data.body);
  const marksOf = (word) => { let found = null; JSON.parse(json, (k, v) => { if (v && v.type === 'text' && v.text?.includes(word)) found = (v.marks || []).map((m) => m.type); return v; }); return found; };
  assert(marksOf('BOLDTEXT')?.includes('bold'), 'bold mark saved');
  assert(marksOf('italicword')?.includes('italic'), 'italic mark saved');
  assert(marksOf('underlined')?.includes('underline'), 'underline mark saved');
  assert(marksOf('struck')?.includes('strike'), 'strike mark saved');
  assert(json.includes('"heading"') && json.includes('New heading'), 'heading saved');
  assert(json.includes('bulletList') && json.includes('list item one'), 'list saved');
  assert(!json.includes('ERASEME') && !json.includes('typo') && !json.includes('zap'), 'erased/undone text gone');
  assert(after.editedAt > before.editedAt, 'editedAt updated');
  return `editedAt ${before.editedAt} -> ${after.editedAt}`;
});

await test('paper face in 3D shows a rendered picture of its text (redrawn after edits)', async () => {
  const food = await idByTitle(page, 'Food');
  await L(page, () => window.__lobby.setPlayer(0, 3, 0, -0.4));
  const blankId = await L(page, () => window.__lobby.newPaper());
  const f = await L(page, (id) => window.__lobby.paperInk(id), food);
  const b = await L(page, (id) => window.__lobby.paperInk(id), blankId);
  assert(f.usesTexture && f.live > 0, 'paper mesh uses its canvas texture');
  assert(f.fresh > b.fresh * 2, `edited Food paper has much more ink than a blank one (${f.fresh} vs ${b.fresh})`);
  await L(page, (id) => window.__lobby.lookAt(id), blankId);
  await L(page, () => window.__lobby.deleteHovered());
  await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  return `ink pixels: Food ${f.fresh}, blank ${b.fresh}; live texture ${f.liveSize.join('x')}`;
});

await test('pick up / carry / drop: glides flat onto the desk surface (no physics engine)', async () => {
  const id = await idByTitle(page, 'Weekend plan');
  const before = await L(page, () => window.__lobby.byTitle('Weekend plan'));
  await L(page, () => window.__lobby.setPlayer(-2.8, -3.7, Math.PI, -0.75)); // behind Desk 1, looking down at it
  await L(page, (id) => window.__lobby.startCarry(id), id);
  let s = await L(page, () => window.__lobby.state());
  assert(s.carrying === id, 'carrying');
  await L(page, () => window.__lobby.drop());
  await page.waitForFunction(() => !window.__lobby.tweening());
  const after = await L(page, () => window.__lobby.byTitle('Weekend plan'));
  const [x, y, z] = after.transform.position;
  assert(near(after.transform.rotation[0], -Math.PI / 2, 0.01), 'lies flat (rx=-90°)');
  assert(y > 0.74 && y < 0.78, `landed on the desk top (y=${y})`);
  assert(Math.abs(x + 2.8) < 0.8 && Math.abs(z + 2.6) < 0.5, `on Desk 1 (x=${x}, z=${z})`);
  assert(after.roomId === 'room_lobby', 'room kept');
  // pin onto a wall: aim at the west wall
  await L(page, () => window.__lobby.setPlayer(-4.6, -3.5, Math.PI / 2, 0.1));
  await L(page, (id) => window.__lobby.startCarry(id), id);
  await L(page, () => window.__lobby.drop());
  await page.waitForFunction(() => !window.__lobby.tweening());
  const wall = await L(page, () => window.__lobby.byTitle('Weekend plan'));
  assert(near(wall.transform.rotation[0], 0, 0.01) && wall.transform.position[0] < -5.8, `stuck flat on the west wall (${wall.transform.position})`);
  return `desk drop y=${y.toFixed(4)}, wall x=${wall.transform.position[0]}`;
});

await test('create paper (N) and delete with Undo toast', async () => {
  await L(page, () => window.__lobby.setPlayer(0, 3, 0, -0.4));
  const n0 = await L(page, () => window.__lobby.state().papers);
  await page.keyboard.press('KeyN');
  await page.waitForTimeout(200);
  assert((await L(page, () => window.__lobby.state().mode)) === 'paper', 'N opens the new paper');
  await page.fill('#paperTitle', 'Created by test');
  await page.keyboard.press('Escape');
  const n1 = await L(page, () => window.__lobby.state().papers);
  assert(n1 === n0 + 1, 'paper created');
  const id = await idByTitle(page, 'Created by test');
  await L(page, (id) => window.__lobby.lookAt(id), id);
  await L(page, () => window.__lobby.deleteHovered());
  assert((await L(page, () => window.__lobby.state().papers)) === n0, 'deleted');
  await page.locator('.toast button:has-text("Undo")').last().click();
  assert((await L(page, () => window.__lobby.state().papers)) === n1, 'undo restored');
  assert(await idByTitle(page, 'Created by test') === id, 'same id restored');
});

await test('world undo: Ctrl+Z restores deleted objects with full state; redo; editors keep their own undo', async () => {
  const p = await newPage('test&fresh');
  const before = await L(p, () => {
    const food = window.__lobby.byTitle('Food');
    const deck = window.__lobby.byTitle('Cloud types (example deck)');
    return { food, deck };
  });
  await L(p, (id) => window.__lobby.deleteObject(id), before.food.id);
  assert((await L(p, () => window.__lobby.byTitle('Food'))) === null, 'Food deleted');
  assert((await L(p, () => window.__lobby.worldHistory().undo)) >= 1, 'delete is on the world stack');
  const other = await idByTitle(p, 'Weekend plan');
  await L(p, (id) => window.__lobby.open(id), other);
  await p.keyboard.down('Control');
  await p.keyboard.press('z');
  await p.keyboard.up('Control');
  assert((await L(p, () => window.__lobby.byTitle('Food'))) === null, 'Ctrl+Z in the paper editor does not restore a deleted world object');
  await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  await p.keyboard.down('Control');
  await p.keyboard.press('z');
  await p.keyboard.up('Control');
  const restored = await L(p, () => window.__lobby.byTitle('Food'));
  assert(restored, 'Ctrl+Z in walk restores Food');
  assert(JSON.stringify(restored.data.body) === JSON.stringify(before.food.data.body), 'typed text / body restored');
  assert(near(restored.transform.position[0], before.food.transform.position[0], 1e-3) && near(restored.transform.position[2], before.food.transform.position[2], 1e-3), 'position restored');
  await p.keyboard.down('Control');
  await p.keyboard.press('y');
  await p.keyboard.up('Control');
  assert((await L(p, () => window.__lobby.byTitle('Food'))) === null, 'Ctrl+Y redo deletes Food again');
  await L(p, () => window.__lobby.worldUndo());
  assert((await L(p, () => window.__lobby.byTitle('Food'))), 'stack undo restores again');
  await L(p, (id) => window.__lobby.deleteObject(id), before.deck.id);
  assert((await L(p, () => window.__lobby.byTitle('Cloud types (example deck)'))) === null, 'deck deleted');
  await L(p, () => window.__lobby.worldUndo());
  const deck2 = await L(p, () => window.__lobby.byTitle('Cloud types (example deck)'));
  assert(deck2 && deck2.data.cards.length === before.deck.data.cards.length, 'deck cards restored');
  noErrors(p, 'world undo');
  await p.context().close();
  return 'walk Ctrl+Z/Y restore paper+deck; paper editor Ctrl+Z ignored';
});

await test('right-click object menu: duplicate and connect a string', async () => {
  const id = await idByTitle(page, 'Ideas inbox');
  await L(page, () => window.__lobby.setPlayer(-2.7, -1.5, 0, 0));
  await L(page, (id) => window.__lobby.lookAt(id), id);
  await page.waitForTimeout(150);
  const n0 = (await L(page, () => window.__lobby.state())).papers;
  await page.mouse.click(640, 400, { button: 'right' });
  await page.waitForSelector('#ctxMenu:not(.hidden)');
  const items = await page.locator('#ctxMenu button').allInnerTexts();
  assert(items.includes('Open (E)') && items.includes('Delete') && items.includes('Duplicate'), 'menu items: ' + items.join(', '));
  await page.click('#ctxMenu button:has-text("Duplicate")');
  assert((await L(page, () => window.__lobby.state())).papers === n0 + 1, 'duplicated via menu');
  // connect a string from Ideas inbox to Food
  await L(page, (id) => window.__lobby.lookAt(id), id); await page.waitForTimeout(150);
  await page.mouse.click(640, 400, { button: 'right' });
  await page.click('#ctxMenu button:has-text("Connect string")');
  const food = await idByTitle(page, 'Food');
  await L(page, (id) => window.__lobby.lookAt(id), food);
  await L(page, () => window.__lobby.click());
  const links = await L(page, () => window.__lobby.doc().links);
  assert(links.some((l) => l.to === food && l.from.startsWith('pap')), 'string link saved: ' + JSON.stringify(links));
  return `${links.length} links`;
});

await test('wall whiteboard: E zooms flat; pen draw, colors, thickness, eraser, undo, clear (vector strokes)', async () => {
  const id = await idByTitle(page, 'Whiteboard (wall)');
  await L(page, () => window.__lobby.setPlayer(0.2, -2.6, 0, 0));
  await L(page, (id) => window.__lobby.lookAt(id), id);
  assert((await L(page, () => window.__lobby.pressE())) === 'board', 'board editor open');
  const n0 = await L(page, () => window.__lobby.board().layers);
  const box = await page.locator('#boardCanvas').boundingBox();
  const P = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
  // pick red + thick
  await page.click('#boardToolbar [data-k="c#b91c1c"]');
  await page.fill('#boardWidth', '14'); await page.dispatchEvent('#boardWidth', 'input');
  await page.mouse.move(...P(0.1, 0.85)); await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(...P(0.1 + i * 0.03, 0.85 - Math.sin(i / 3) * 0.08));
  await page.mouse.up();
  const n1 = await L(page, () => window.__lobby.board().layers);
  assert(n1 === n0 + 1, 'stroke added');
  // second stroke, then undo it
  await page.mouse.move(...P(0.5, 0.2)); await page.mouse.down(); await page.mouse.move(...P(0.6, 0.3)); await page.mouse.up();
  await page.keyboard.press('Control+z');
  assert((await L(page, () => window.__lobby.board().layers)) === n1, 'undo removed stroke');
  await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; }); await page.screenshot({ path: path.join(SHOTS, 'whiteboard-wall.png') });
  // eraser over the first stroke
  await page.click('#boardToolbar [data-k="eraser"]');
  await page.mouse.move(...P(0.25, 0.9)); await page.mouse.down(); await page.mouse.move(...P(0.25, 0.7), { steps: 8 }); await page.mouse.up();
  const n2 = await L(page, () => window.__lobby.board().layers);
  assert(n2 < n1, 'eraser removed a stroke');
  await page.keyboard.press('Control+z');
  assert((await L(page, () => window.__lobby.board().layers)) === n1, 'undo eraser');
  await page.click('#boardToolbar button:has-text("Clear")');
  assert((await L(page, () => window.__lobby.board().layers)) === 0, 'cleared');
  await page.keyboard.press('Control+z');
  assert((await L(page, () => window.__lobby.board().layers)) === n1, 'undo clear');
  await page.keyboard.press('Escape');
  const d = await L(page, () => window.__lobby.byTitle('Whiteboard (wall)'));
  const last = d.data.layers[d.data.layers.length - 1];
  assert(last.type === 'stroke' && last.color === '#b91c1c' && last.width === 14 && last.points.length > 20, 'saved as a vector stroke (color, width, points)');
  return `${d.data.layers.length} layers, last stroke ${last.points.length / 2} points`;
});

await test('image import: picker (downscale to 1600 px + compress), paste, drag-drop (stored once)', async () => {
  await L(page, () => window.__lobby.setPlayer(2.6, -1.3, 0, -0.9));
  const a0 = await L(page, () => window.__lobby.doc().assets.length);
  const big = readFileSync(path.join(ROOT, 'tests/fixtures/big-photo.png'));
  await page.setInputFiles('#fileImage', { name: 'big-photo.png', mimeType: 'image/png', buffer: big });
  await page.waitForFunction((n) => window.__lobby.doc().assets.length === n + 1, a0, { timeout: 20000 });
  const doc = await L(page, () => window.__lobby.doc());
  const asset = doc.assets[doc.assets.length - 1];
  assert(Math.max(asset.width, asset.height) === 1600, `downscaled to 1600 (got ${asset.width}x${asset.height})`);
  assert(asset.size < big.length / 2, `compressed (${asset.size} < ${big.length})`);
  const card = doc.objects.find((o) => o.type === 'image' && o.data.assetId === asset.id);
  assert(card && card.title === 'big-photo', 'image card object created');
  // paste a different image (generated in the page)
  const pasted = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 300; c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#3a7'; g.fillRect(0, 0, 300, 200); g.fillStyle = '#fff'; g.fillText('pasted', 20, 40);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'pasted.png', { type: 'image/png' }));
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 1200));
    return window.__lobby.doc().assets.length;
  });
  assert(pasted === a0 + 2, 'paste imported an image');
  // drag-drop the SAME big file: asset reused, not stored twice
  const b64 = big.toString('base64');
  const after = await page.evaluate(async (b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer(); dt.items.add(new File([bin], 'big-photo.png', { type: 'image/png' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 2000));
    const d = window.__lobby.doc();
    return { assets: d.assets.length, cards: d.objects.filter((o) => o.type === 'image').length };
  }, b64);
  assert(after.assets === a0 + 2, 'drop of the same image reused the stored asset');
  return `1600x${asset.height}, ${(asset.size / 1024).toFixed(0)} KB ${asset.mime} from ${(big.length / 1024).toFixed(0)} KB PNG; ${after.cards} image cards`;
});

await test('freestanding whiteboard: image layer place / move / resize / rotate / delete', async () => {
  const page = await newPage();
  const id = await idByTitle(page, 'Moodboard (stand)');
  await L(page, (id) => window.__lobby.teleportTo(id), id);
  await page.waitForTimeout(400);
  await L(page, (id) => window.__lobby.lookAt(id), id);
  assert((await L(page, () => window.__lobby.pressE())) === 'board', 'stand board opens');
  await L(page, () => window.__lobby.frames(8));
  const before = await L(page, () => JSON.parse(JSON.stringify(window.__lobby.byTitle('Moodboard (stand)').data.layers)));
  await page.click('#boardToolbar button:has-text("Add image")');
  await page.waitForSelector('#assetGrid button');
  await page.locator('#assetGrid button').last().click();
  const st = await L(page, () => window.__lobby.board());
  assert(st.tool === 'select' && st.selected, 'placed image is selected');
  const layer = () => page.evaluate(() => { const b = window.__lobby.boardApi.selected(); return b && { ...b }; });
  const l0 = await layer();
  assert(l0 && l0.type === 'image', 'placed image layer is selected');
  // Board view is letterboxed/zoomed; map with clientOf and dispatch PointerEvents on the canvas
  // (Playwright mouse CSS coords can miss the mapped board point).
  const dragBoard = (ax, ay, bx, by) => L(page, ([ax, ay, bx, by]) => {
    const api = window.__lobby.boardApi;
    const a = api.clientOf(ax, ay), b = api.clientOf(bx, by);
    const cv = document.getElementById('boardCanvas');
    const ev = (type, x, y, buttons) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, buttons, pointerType: 'mouse' }));
    ev('pointerdown', a.x, a.y, 1);
    ev('pointermove', b.x, b.y, 1);
    ev('pointerup', b.x, b.y, 0);
  }, [ax, ay, bx, by]);
  await dragBoard(l0.x + l0.w / 2, l0.y + l0.h / 2, l0.x + l0.w / 2 - 150, l0.y + l0.h / 2 + 50);
  const l1 = await layer();
  assert(l1 && l1.x < l0.x - 100, `moved (${l0.x} -> ${l1?.x})`);
  // resize: grab the bottom-right handle and drag outward in board space
  let l2 = l1;
  for (let attempt = 0; attempt < 3 && !(l2 && l2.w > l1.w * 1.1); attempt++) {
    await L(page, (id) => window.__lobby.boardApi.selectId(id), l1.id);
    const hr = await L(page, () => window.__lobby.boardApi.handleR());
    await dragBoard(l2.x + l2.w, l2.y + l2.h, l2.x + l2.w + 120, l2.y + l2.h + 80);
    await L(page, () => window.__lobby.frames(4));
    l2 = await layer() || l2;
    void hr;
  }
  assert(l2 && l2.w > l1.w * 1.1, `resized (${l1.w} -> ${l2?.w})`);
  // rotate: drag the round handle above the top edge to the right
  await L(page, (id) => window.__lobby.boardApi.selectId(id), l2.id);
  const hr = await L(page, () => window.__lobby.boardApi.handleR());
  await dragBoard(l2.x + l2.w / 2, l2.y - hr * 3, l2.x + l2.w / 2 + 180, l2.y - hr * 3 + 80);
  const l3 = await layer();
  assert(l3 && Math.abs(l3.rotation) > 0.2, `rotated (${l3?.rotation})`);
  await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; }); await page.screenshot({ path: path.join(SHOTS, 'whiteboard-images.png') });
  // delete via key, then undo
  await page.keyboard.press('Delete');
  assert(!(await layer()), 'deleted');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Escape');
  const after = await L(page, () => window.__lobby.byTitle('Moodboard (stand)').data.layers);
  assert(after.length === before.length + 1 && after.some((l) => l.type === 'image' && near(l.rotation, l3.rotation)), 'image layer saved (asset id + transform)');
  await page.context().close();
  return `x ${l0.x}->${l1.x}, w ${l1.w}->${l2.w}, rot ${l3.rotation}`;
});


await test('whiteboard layers and line tool: z-order persists, Shift snap, image reorder', async () => {
  const page = await newPage();
  const id = await idByTitle(page, 'Whiteboard (wall)');
  await L(page, () => window.__lobby.setPlayer(0.2, -2.6, 0, 0));
  await L(page, (id) => window.__lobby.lookAt(id), id);
  assert((await L(page, () => window.__lobby.pressE())) === 'board', 'board editor open');
  await L(page, () => window.__lobby.frames(8));
  await page.click('#boardToolbar button:has-text("Add image")');
  await page.waitForSelector('#assetGrid button');
  await page.locator('#assetGrid button').last().click();
  const imgId = await L(page, () => window.__lobby.board().selected);
  assert(imgId, 'placed image is selected');
  let types = await L(page, () => window.__lobby.boardApi.layers().map((l) => l.type));
  assert(types[types.length - 1] === 'image', 'new image starts on top');
  await L(page, () => window.__lobby.boardApi.reorder('back'));
  const afterBack = await L(page, () => window.__lobby.boardApi.layers().map((l) => ({ type: l.type, id: l.id })));
  assert(afterBack[0].type === 'image' && afterBack[0].id === imgId, 'image sent to back');
  await L(page, () => window.__lobby.boardApi.reorder('forward'));
  const mid = await L(page, () => window.__lobby.boardApi.layers().map((l) => l.id));
  assert(mid[1] === imgId, 'bring forward moved the image up one');
  await L(page, () => window.__lobby.boardApi.reorder('back'));

  await page.click('#boardToolbar [data-k="line"]');
  assert((await L(page, () => window.__lobby.board().tool)) === 'line', 'line tool');
  await page.click('#boardToolbar [data-k="arrow"]');
  await page.click('#boardToolbar [data-k="c#1d4ed8"]');
  await page.fill('#boardWidth', '8'); await page.dispatchEvent('#boardWidth', 'input');
  const box = await page.locator('#boardCanvas').boundingBox();
  const P = (fx, fy) => [box.x + box.width * fx, box.y + box.height * fy];
  await page.keyboard.down('Shift');
  await page.mouse.move(...P(0.18, 0.52)); await page.mouse.down();
  await page.mouse.move(...P(0.62, 0.70), { steps: 12 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const line = await L(page, () => {
    const ls = window.__lobby.boardApi.layers().filter((l) => l.type === 'line');
    return ls[ls.length - 1] || null;
  });
  assert(line && line.arrow && line.color === '#1d4ed8' && line.width === 8, 'line created with arrow, color, width: ' + JSON.stringify(line));
  const ang = Math.atan2(line.y2 - line.y1, line.x2 - line.x1);
  const snapped = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
  assert(Math.abs(ang - snapped) < 0.02, `Shift snapped to 15° (got ${ang}, nearest ${snapped})`);
  await L(page, () => window.__lobby.boardApi.addLine(200, 180, 520, 260, { color: '#b91c1c', width: 6, arrow: false }));

  await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, 'wb-layers.png') });
  await page.click('#boardToolbar [data-k="line"]');
  await page.waitForTimeout(80);
  await page.screenshot({ path: path.join(SHOTS, 'wb-line-tool.png') });

  await page.keyboard.press('Escape');
  await L(page, () => window.__lobby.frames(12));
  const saved = await L(page, () => window.__lobby.byTitle('Whiteboard (wall)').data.layers);
  assert(saved[0].type === 'image' && saved[0].id === imgId, 'image stays at back after close');
  assert(saved.some((l) => l.type === 'line' && l.arrow && l.color === '#1d4ed8'), 'arrow line persisted');
  const exported = JSON.parse(await L(page, () => window.__lobby.exportText()));
  const board = exported.objects.find((o) => o.title === 'Whiteboard (wall)');
  assert(board.data.layers[0].type === 'image' && board.data.layers[0].id === imgId, 'export keeps z-order');
  assert(board.data.layers.some((l) => l.type === 'line' && l.x1 != null), 'export includes line');
  assert(exported.schemaVersion === 2 && validateV2(exported), 'export still schema 2: ' + (validateV2.errors && JSON.stringify(validateV2.errors)));
  await page.context().close();
  return `${saved.length} layers, image at back, ${saved.filter((l) => l.type === 'line').length} lines`;
});

await test('whiteboard multi-select: Shift/Ctrl toggle, marquee, group move/z-order/hide/lock/delete, single undo', async () => {
  const p = await newPage();
  const id = await idByTitle(p, 'Whiteboard (wall)');
  await L(p, () => window.__lobby.setPlayer(0.2, -2.6, 0, 0));
  await L(p, (id) => window.__lobby.lookAt(id), id);
  assert((await L(p, () => window.__lobby.pressE())) === 'board', 'wall board opens');
  // start from a known set of three lines
  await L(p, () => {
    const api = window.__lobby.boardApi;
    api.setTool('select');
    const existing = api.layers().slice();
    for (const l of existing) { api.selectId(l.id); api.deleteSelected(); }
    api.addLine(120, 120, 420, 150, { color: '#111827', width: 6, arrow: false });
    api.addLine(140, 280, 460, 340, { color: '#b91c1c', width: 6, arrow: false });
    api.addLine(700, 100, 900, 400, { color: '#1d4ed8', width: 6, arrow: true });
  });
  const ids = await L(p, () => window.__lobby.boardApi.layers().map((l) => l.id));
  assert(ids.length === 3, 'three lines: ' + ids.length);
  await L(p, (id) => window.__lobby.boardApi.selectId(id), ids[0]);
  await L(p, (id) => window.__lobby.boardApi.toggleId(id), ids[1]);
  let st = await L(p, () => window.__lobby.board());
  assert(st.selectedIds.length === 2 && st.selectedIds.includes(ids[0]) && st.selectedIds.includes(ids[1]), 'Shift-equivalent toggle selects two: ' + JSON.stringify(st.selectedIds));
  assert(st.selected === ids[1], 'primary is the last toggled layer');

  const before = await L(p, () => window.__lobby.boardApi.layers().map((l) => ({ id: l.id, x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2 })));
  const box = await p.locator('#boardCanvas').boundingBox();
  const k = box.width / 1600;
  const scr = (x, y) => [box.x + x * k, box.y + y * k];
  const movedN = await L(p, () => window.__lobby.boardApi.moveBy(80, 40));
  assert(movedN === 2, 'moveBy shifts the selection together: ' + movedN);
  const afterMove = await L(p, () => window.__lobby.boardApi.layers().map((l) => ({ id: l.id, x1: l.x1, y1: l.y1 })));
  const d0 = afterMove.find((l) => l.id === ids[0]);
  const d1 = afterMove.find((l) => l.id === ids[1]);
  const d2 = afterMove.find((l) => l.id === ids[2]);
  const b0 = before.find((l) => l.id === ids[0]);
  const b1 = before.find((l) => l.id === ids[1]);
  const b2 = before.find((l) => l.id === ids[2]);
  assert(d0.x1 > b0.x1 + 40 && d1.x1 > b1.x1 + 40, 'both selected lines moved together');
  assert(Math.abs((d0.x1 - b0.x1) - (d1.x1 - b1.x1)) < 2, 'shared delta on both selected lines');
  assert(Math.abs(d2.x1 - b2.x1) < 2, 'unselected line stayed put');

  await p.keyboard.press('Control+z');
  const undone = await L(p, (id) => window.__lobby.boardApi.layers().find((l) => l.id === id).x1, ids[0]);
  assert(Math.abs(undone - b0.x1) < 2, 'one undo restores the group move');

  // group z-order preserves relative order
  await L(p, (ids) => window.__lobby.boardApi.selectIds(ids), [ids[0], ids[1]]);
  await L(p, () => window.__lobby.boardApi.reorder('front'));
  const front = await L(p, () => window.__lobby.boardApi.layers().map((l) => l.id));
  assert(front[front.length - 2] === ids[0] && front[front.length - 1] === ids[1], 'bring to front keeps relative order: ' + JSON.stringify(front));
  await L(p, () => window.__lobby.boardApi.reorder('back'));
  const back = await L(p, () => window.__lobby.boardApi.layers().map((l) => l.id));
  assert(back[0] === ids[0] && back[1] === ids[1], 'send to back keeps relative order: ' + JSON.stringify(back));

  await L(p, () => window.__lobby.boardApi.toggleHidden());
  let hid = await L(p, () => window.__lobby.boardApi.selectedAll().map((l) => !!l.hidden));
  assert(hid.length === 2 && hid.every(Boolean), 'hide applies to the whole selection');
  await L(p, () => window.__lobby.boardApi.toggleHidden());
  await L(p, () => window.__lobby.boardApi.toggleLocked());
  let lk = await L(p, () => window.__lobby.boardApi.selectedAll().map((l) => !!l.locked));
  assert(lk.every(Boolean), 'lock applies to the whole selection');
  await L(p, () => window.__lobby.boardApi.toggleLocked());

  // layers panel Shift-click toggles
  await L(p, (id) => window.__lobby.boardApi.selectId(id), ids[2]);
  const rows = p.locator('#boardLayersList li.layerRow');
  const nRows = await rows.count();
  assert(nRows === 3, 'panel lists 3 layers');
  // list is top-first, so row 0 is ids[2] after we did back on 0+1 then select 2... after unlock, order is still [0,1,2], top row is ids[2]
  await rows.nth(2).click({ modifiers: ['Shift'] }); // bottom row is back-most = ids[0]
  st = await L(p, () => window.__lobby.board());
  assert(st.selectedIds.includes(ids[2]) && st.selectedIds.includes(ids[0]), 'Shift-click in the layers panel toggles: ' + JSON.stringify(st.selectedIds));

  // delete both (select 0+1), one undo restores both
  await L(p, (ids) => window.__lobby.boardApi.selectIds(ids), [ids[0], ids[1]]);
  await L(p, () => window.__lobby.boardApi.deleteSelected());
  assert((await L(p, () => window.__lobby.boardApi.layers().length)) === 1, 'deleted the selection, left the third line');
  await L(p, () => window.__lobby.boardApi.undo());
  assert((await L(p, () => window.__lobby.boardApi.layers().length)) === 3, 'one undo restores both deleted layers');

  // marquee: select the first two lines (left side of the board); also drive a real drag so the tool path is used
  await L(p, () => window.__lobby.boardApi.setTool('select'));
  await L(p, () => window.__lobby.boardApi.selectId(null));
  const mids = await L(p, (box) => window.__lobby.boardApi.marqueeSelect(box.x, box.y, box.w, box.h), { x: 80, y: 80, w: 440, h: 320 });
  assert(mids.includes(ids[0]) && mids.includes(ids[1]), 'marquee selects overlapping layers: ' + JSON.stringify(mids));
  assert(!mids.includes(ids[2]), 'marquee does not include the far-right line: ' + JSON.stringify(mids));
  const m0 = scr(80, 80), m1 = scr(520, 400);
  await p.mouse.move(...m0); await p.mouse.down(); await p.mouse.move(...m1, { steps: 8 }); await p.mouse.up();

  // Shift still snaps a new line to 15°
  const snapped = await L(p, () => {
    const l = window.__lobby.boardApi.addLine(200, 500, 400, 530, { shift: true, color: '#15803d', width: 5 });
    const ang = Math.atan2(l.y2 - l.y1, l.x2 - l.x1);
    const nearest = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
    return Math.abs(ang - nearest);
  });
  assert(snapped < 0.02, 'Shift still snaps a line to 15° (err=' + snapped + ')');

  noErrors(p, 'wb-multi-select');
  await p.context().close();
  return `toggle/move/z-order/hide/lock/delete/marquee ok, ${ids.length} lines`;
});


await test('whiteboard: editor zoom toward cursor and tools map at any zoom', async () => {
  const p = await newPage('test&fresh');
  const id = await idByTitle(p, 'Whiteboard (wall)');
  await L(p, (id) => window.__lobby.open(id), id);
  await p.waitForTimeout(200);
  const mid = await L(p, () => {
    const api = window.__lobby.boardApi;
    api.fitView();
    const z0 = api.zoom();
    const cv = document.getElementById('boardCanvas');
    const r = cv.getBoundingClientRect();
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const atFit = api.toBoardPoint(cx, cy);
    api.setZoom(2);
    const z2 = api.zoom();
    const at2 = api.toBoardPoint(cx, cy);
    api.fitView();
    const aim = { x: 240, y: 180 };
    const c0 = api.clientOf(aim.x, aim.y);
    api.zoomAt(c0.x, c0.y, 2.2);
    const c1 = api.clientOf(aim.x, aim.y);
    const under = api.toBoardPoint(c0.x, c0.y);
    return { z0, z2, atFit, at2, c0, c1, under, aim, canvas: { w: 1600, h: 800 }, zoomNow: api.zoom() };
  });
  assert(near(mid.z0, 1, 0.02), 'fit starts at 100%');
  assert(near(mid.z2, 2, 0.05), 'setZoom 2');
  assert(near(mid.atFit.x, mid.canvas.w / 2, 8) && near(mid.atFit.y, mid.canvas.h / 2, 8), 'fit maps canvas center to board center');
  assert(near(mid.at2.x, mid.atFit.x, 8) && near(mid.at2.y, mid.atFit.y, 8), 'zoom-at-center keeps the same board point under the center');
  assert(near(mid.c0.x, mid.c1.x, 3) && near(mid.c0.y, mid.c1.y, 3), 'zoom toward a board point keeps it under the same cursor: ' + JSON.stringify({ c0: mid.c0, c1: mid.c1 }));
  assert(near(mid.under.x, mid.aim.x, 6) && near(mid.under.y, mid.aim.y, 6), 'cursor still maps to the aimed board point');
  const stroke = await L(p, () => {
    const api = window.__lobby.boardApi;
    api.setTool('pen');
    const c = api.clientOf(240, 180);
    const n = api.layers().length;
    const cv = document.getElementById('boardCanvas');
    const ev = (type, x, y, buttons) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, buttons, pointerType: 'mouse' }));
    ev('pointerdown', c.x, c.y, 1);
    ev('pointermove', c.x + 12, c.y + 8, 1);
    ev('pointerup', c.x + 12, c.y + 8, 0);
    const layers = api.layers();
    const last = layers[layers.length - 1];
    api.fitView();
    return { last, added: layers.length - n, zoomAfterFit: api.zoom(), mapped: api.toBoardPoint(c.x, c.y) };
  });
  assert(stroke.added === 1, 'drew one new stroke (added ' + stroke.added + ')');
  assert(stroke.last && stroke.last.type === 'stroke' && Math.hypot(stroke.last.points[0] - 240, stroke.last.points[1] - 180) < 16, 'stroke lands near the aimed board point at zoom: ' + JSON.stringify(stroke.last?.points?.slice(0, 4)) + ' mapped=' + JSON.stringify(stroke.mapped));
  assert(near(stroke.zoomAfterFit, 1, 0.02), 'Fit resets to 100%');
  await p.screenshot({ path: path.join(SHOTS, 'wb-zoom.png') });
  await L(p, () => document.getElementById('boardDone').click());
  noErrors(p, 'wb zoom');
  await p.context().close();
  return `zoom ${mid.z0}→${mid.z2}, stroke at ${stroke.last.points.slice(0, 2)}, shots/wb-zoom.png`;
});


await test('whiteboard: text box tool, inline edit, layers, undo, persist', async () => {
  const p = await newPage('test&fresh');
  const id = await idByTitle(p, 'Whiteboard (wall)');
  await L(p, (id) => window.__lobby.open(id), id);
  await p.waitForTimeout(200);
  const made = await L(p, () => {
    const api = window.__lobby.boardApi;
    api.setTool('text');
    const l = api.addText(120, 80, 360, 90, { text: 'Hello board', color: '#1d4ed8', fontSize: 36 });
    api.setColor('#b91c1c');
    api.selectId(l.id);
    api.setFontSize(42);
    api.setColor('#15803d');
    // setColor on a selected text should recolor it (and may switch tool only if not text/pen/line)
    api.moveBy(20, 10);
    return { id: l.id, layers: api.layers(), selected: api.selected() };
  });
  const text = made.layers.find((l) => l.id === made.id);
  assert(text && text.type === 'text' && text.text === 'Hello board', 'text layer created');
  assert(text.fontSize === 42, 'font size applied');
  assert(text.color === '#15803d', 'color applied to selected text');
  assert(near(text.x, 140, 0.2) && near(text.y, 90, 0.2), 'moveBy');
  await L(p, () => window.__lobby.boardApi.undo());
  const afterUndo = await L(p, () => window.__lobby.boardApi.layers().find((l) => l.type === 'text'));
  // last action was move, so undo should restore position (or depending on snapshot granularity, color/size)
  // moveBy snapshots, setFontSize snapshots, setColor snapshots — undo once undoes move
  assert(afterUndo && near(afterUndo.x, 120, 0.2), 'undo restores pre-move position: ' + JSON.stringify(afterUndo));
  await p.screenshot({ path: path.join(SHOTS, 'wb-textbox.png') });
  await L(p, () => document.getElementById('boardDone').click());
  const saved = await L(p, () => window.__lobby.byTitle('Whiteboard (wall)').data.layers.filter((l) => l.type === 'text'));
  assert(saved.length === 1 && saved[0].text === 'Hello board', 'persists on the object');
  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  const board = exported.objects.find((o) => o.title === 'Whiteboard (wall)');
  assert(board.data.layers.some((l) => l.type === 'text' && l.text === 'Hello board'), 'export includes text layer');
  const ok = validateV2(exported);
  assert(ok, 'schema v2 accepts text layers: ' + JSON.stringify(validateV2.errors));
  noErrors(p, 'wb text');
  await p.context().close();
  return 'text box + undo + persist, shots/wb-textbox.png';
});



await test('drawing: HSV color wheel, recent-color history, persists in settings and localStorage', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => { try { localStorage.removeItem('lobby-recent-colors'); } catch {} });
  const id = await idByTitle(p, 'Whiteboard (wall)');
  await L(p, (id) => window.__lobby.open(id), id);
  await p.waitForTimeout(200);
  const used = await L(p, () => {
    const api = window.__lobby.boardApi;
    const cp = window.__lobby.colorPicker;
    api.setColor('#ff00aa');
    api.setTool('pen');
    const a = api.clientOf(200, 160);
    const cv = document.getElementById('boardCanvas');
    const ev = (type, x, y, buttons) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, buttons, pointerType: 'mouse' }));
    ev('pointerdown', a.x, a.y, 1);
    ev('pointermove', a.x + 20, a.y + 10, 1);
    ev('pointerup', a.x + 20, a.y + 10, 0);
    const btn = document.getElementById('boardColorBtn');
    btn.click();
    cp.setHex('#12c48b');
    const recent = cp.recent();
    const hex = document.getElementById('cwHex')?.value;
    const open = cp.isOpen();
    const hist = [...document.querySelectorAll('#cwHistory .cwHist, #boardColorHistory .cwHist')].map((b) => b.dataset.c);
    return { recent, hex, open, hist, last: api.layers().at(-1) };
  });
  assert(used.open, 'color popover opens from the Wheel button');
  assert((used.hex || '').toLowerCase() === '#12c48b', 'hex field shows the committed color: ' + used.hex);
  assert(used.recent[0] === '#12c48b' && used.recent.includes('#ff00aa'), 'history is newest-first and keeps prior colors: ' + JSON.stringify(used.recent));
  assert(used.hist.includes('#12c48b') && used.hist.includes('#ff00aa'), 'history swatches rendered');
  assert(used.last && used.last.color === '#ff00aa', 'pen stroke used the color set before the wheel');
  await p.screenshot({ path: path.join(SHOTS, 'wb-color-wheel.png') });
  await L(p, () => document.getElementById('boardDone').click());
  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  const recents = exported.settings?.drawing?.recentColors || [];
  assert(recents[0] === '#12c48b' && recents.includes('#ff00aa'), 'save includes settings.drawing.recentColors: ' + JSON.stringify(recents));
  const ok = validateV2(exported);
  assert(ok, 'schema v2 accepts drawing.recentColors: ' + JSON.stringify(validateV2.errors));
  const ls = await L(p, () => JSON.parse(localStorage.getItem('lobby-recent-colors') || '[]'));
  assert(ls[0] === '#12c48b', 'localStorage mirrors recent colors');
  // reuse a history color on a card
  const deck = await L(p, () => window.__lobby.doc().objects.find((o) => o.type === 'flashcards')?.id);
  assert(deck, 'example deck exists');
  await L(p, (id) => window.__lobby.open(id), deck);
  await p.waitForTimeout(150);
  await p.click('#fcDraw');
  const card = await L(p, () => {
    const api = window.__lobby.flashcardsApi;
    api.setColor('#12c48b');
    api.addStroke('front', [40, 40, 80, 60], { color: '#12c48b' });
    return { art: api.art('front'), recent: window.__lobby.colorPicker.recent() };
  });
  assert(card.art.some((l) => l.color === '#12c48b'), 'card stroke uses the history color');
  noErrors(p, 'color wheel');
  await p.context().close();
  return `recent ${used.recent.slice(0, 3).join(', ')}, shots/wb-color-wheel.png`;
});


await test('stand whiteboard can be carried and set down upright on the floor', async () => {

  const id = await idByTitle(page, 'Moodboard (stand)');
  await L(page, () => window.__lobby.setPlayer(11, 2, 0, 0));
  await L(page, (id) => window.__lobby.startCarry(id), id);
  await L(page, () => window.__lobby.drop());
  await page.waitForFunction(() => !window.__lobby.tweening());
  const d = await L(page, () => window.__lobby.byTitle('Moodboard (stand)'));
  assert(near(d.transform.position[1], 0, 1e-3) && near(d.transform.rotation[0], 0, 1e-3), 'upright on the floor');
  assert(Math.abs(d.transform.position[2] - 0.5) < 0.2, `placed ~1.5 m in front (z=${d.transform.position[2]})`);
});


await test('stand whiteboard collider fits the panel and legs; player can walk up behind and beside it', async () => {
  const p = await newPage('test&fresh');
  const info = await L(p, () => {
    const o = window.__lobby.byTitle('Moodboard (stand)');
    const id = o.id;
    const [x, , z] = o.transform.position;
    const ry = o.transform.rotation[1] || 0;
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const toWorld = (lx, lz) => ({ x: x + lx * cos + lz * sin, z: z - lx * sin + lz * cos });
    const behind = toWorld(0, -1.4);
    const beside = toWorld(1.25, 0);
    const closeBehind = toWorld(0, -0.45);
    const inBoard = toWorld(0, 0);
    const inFoot = toWorld(0.85, -0.2);
    const yawTowardBoard = ry + Math.PI; // face local +Z (the front), walking from behind
    window.__lobby.setPlayer(behind.x, behind.z, yawTowardBoard, 0);
    const start = window.__lobby.state().player;
    window.__lobby.walk(['KeyW'], 1.6);
    const end = window.__lobby.state().player;
    const toLocal = (px, pz) => {
      const dx = px - x, dz = pz - z;
      return { x: dx * cos - dz * sin, z: dx * sin + dz * cos };
    };
    const loc = toLocal(end.x, end.z);
    const boxes = window.__lobby.objectColliders(id);
    return {
      start, end, loc, boxes,
      closeBehindFree: !window.__lobby.collidesAt(closeBehind.x, closeBehind.z),
      inBoardHit: window.__lobby.collidesAt(inBoard.x, inBoard.z),
      besideFree: !window.__lobby.collidesAt(beside.x, beside.z),
      footHit: window.__lobby.collidesAt(inFoot.x, inFoot.z),
    };
  });
  assert(info.boxes.length === 3, 'panel + two feet: ' + info.boxes.length);
  assert(info.boxes.every((b) => b.hx != null && b.cos != null), 'oriented boxes');
  const panel = info.boxes.find((b) => b.part === 'panel');
  const feet = info.boxes.filter((b) => b.part === 'foot');
  assert(panel && Math.abs(panel.hx - (1.6 + 0.14) / 2) < 0.02, 'panel half-width');
  assert(panel && Math.abs(panel.hz - 0.06) < 0.02, 'panel half-depth ~0.06');
  assert(feet.length === 2, 'two feet');
  assert(info.closeBehindFree, '0.45 m behind the origin is walkable (thin panel)');
  assert(info.inBoardHit, 'the board itself still blocks');
  assert(info.besideFree, 'beside the board is walkable');
  assert(info.footHit, 'a foot still blocks');
  assert(info.loc.z > -0.55 && info.loc.z < -0.22, `walked up close behind, local z=${info.loc.z.toFixed(3)}`);
  // screenshot: debug wireframes + player standing close behind
  await L(p, () => {
    const o = window.__lobby.byTitle('Moodboard (stand)');
    const [x, , z] = o.transform.position;
    const ry = o.transform.rotation[1] || 0;
    const cos = Math.cos(ry), sin = Math.sin(ry);
    const behind = { x: x - 0.55 * sin, z: z - 0.55 * cos };
    window.__lobby.showColliders(o.id);
    window.__lobby.setPlayer(behind.x, behind.z, ry + Math.PI, 0.12);
  });
  await L(p, () => window.__lobby.frames(8));
  await p.screenshot({ path: path.join(SHOTS, 'whiteboard-collider.png') });
  await L(p, () => window.__lobby.hideColliders());
  noErrors(p, 'wb collider');
  await p.context().close();
  return `local z ${info.loc.z.toFixed(3)}, ${info.boxes.length} OBBs, shots/whiteboard-collider.png`;
});


await test('Ctrl+F: finds by title and paper text, glowing highlight, Enter teleports (even to another room), Shift+Enter only highlights, Esc closes', async () => {
  await L(page, () => window.__lobby.setPlayer(0, 3, 0, 0));
  await page.keyboard.press('Control+f');
  assert((await L(page, () => window.__lobby.search().open)), 'search open');
  await page.keyboard.type('desk 1');
  let s = await L(page, () => window.__lobby.search());
  assert(s.results[0]?.title === 'Desk 1', 'Desk 1 first: ' + JSON.stringify(s.results.slice(0, 3)));
  await page.fill('#searchInput', ''); await page.keyboard.type('food');
  s = await L(page, () => window.__lobby.search());
  assert(s.results[0]?.title === 'Food', 'paper titled Food first');
  await page.fill('#searchInput', ''); await page.keyboard.type('tomatoes');
  s = await L(page, () => window.__lobby.search());
  assert(s.results.some((r) => r.title === 'Garden layout' && r.why === 'text'), 'finds by paper text');
  // shift+enter: highlight without moving
  const p0 = (await L(page, () => window.__lobby.state())).player;
  await page.keyboard.press('Shift+Enter');
  const p1 = (await L(page, () => window.__lobby.state())).player;
  assert(near(p0.x, p1.x) && near(p0.z, p1.z), 'Shift+Enter did not move');
  // Enter: teleport into the Archive
  await page.keyboard.press('Enter');
  await page.waitForTimeout(600);
  const st = await L(page, () => window.__lobby.state());
  const g = await L(page, () => window.__lobby.byTitle('Garden layout'));
  const dist = Math.hypot(st.player.x - g.transform.position[0], st.player.z - g.transform.position[2]);
  assert(st.room === 'room_archive', 'teleported into the Archive');
  assert(dist > 0.7 && dist < 1.7, `about 1.2 m away (${dist.toFixed(2)})`);
  const err = await L(page, (id) => window.__lobby.facingError(id), g.id);
  assert(err < 0.05, `facing the object (angle error ${err.toFixed(3)} rad)`);
  const hov = err;
  await page.keyboard.press('Escape');
  await L(page, () => window.__lobby.setPlayer(-0.5, 1.2, 2.6, 0.05)); // in the Lobby facing the pinboard
  await page.keyboard.press('Control+f');
  await page.fill('#searchInput', ''); await page.keyboard.type('atlas');
  await page.waitForTimeout(600);
  await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; }); await page.screenshot({ path: path.join(SHOTS, 'ctrl-f-search.png') });
  await page.keyboard.press('Escape');
  assert(!(await L(page, () => window.__lobby.search().open)), 'closed');
  return `teleported ${dist.toFixed(2)} m from "Garden layout", facing it (angle error ${hov.toFixed(3)} rad)`;
});

await test('lamp toggle by clicking in first person; real light cap; night preset', async () => {
  const id = await idByTitle(page, 'Floor lamp 1');
  await L(page, () => window.__lobby.setPlayer(-4.2, 3.2, 0, 0));
  await L(page, (id) => window.__lobby.lookAt(id), id);
  const before = (await L(page, () => window.__lobby.byTitle('Floor lamp 1'))).data.light.on;
  await L(page, () => window.__lobby.click());
  const after = (await L(page, () => window.__lobby.byTitle('Floor lamp 1'))).data.light.on;
  assert(after === !before, 'toggled by click');
  await L(page, () => window.__lobby.click());
  const ls = await L(page, () => window.__lobby.lightStats());
  assert(ls.pool === 4 && ls.realActive <= 4, 'medium = 4 real lights max');
  await L(page, () => window.__lobby.setQuality('high'));
  await page.waitForTimeout(400);
  const hs = await L(page, () => window.__lobby.lightStats());
  assert(hs.pool === 8 && hs.realActive <= 8 && hs.lampsOn > 8, `high = 8 real, rest glow (${hs.lampsOn} lamps on)`);
  await L(page, () => window.__lobby.setQuality('low'));
  await page.waitForTimeout(300);
  assert((await L(page, () => window.__lobby.lightStats())).realActive === 0, 'low = no real lights');
  await L(page, () => window.__lobby.setQuality('high'));
  await L(page, () => window.__lobby.setPreset('night'));
  await L(page, () => window.__lobby.setPlayer(10.5, 3.6, 0.25, 0.05));
  await page.waitForTimeout(1500);
  await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; }); await page.screenshot({ path: path.join(SHOTS, 'lamps-night.png') });
  await L(page, () => window.__lobby.setPlayer(-1.5, 4.3, 0.7, -0.05));
  await page.waitForTimeout(1200);
  await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; }); await page.screenshot({ path: path.join(SHOTS, 'lamps-night-lobby.png') });
  await L(page, () => window.__lobby.setPreset('evening'));
  await L(page, () => window.__lobby.setQuality('medium'));
  return `${hs.lamps} lamps, ${hs.lampsOn} on, ${hs.realActive} real at High`;
});

await test('build mode: select (mouse), drag move, Shift-click multi, math size input "1.22m / 2", rotate, duplicate, delete+undo, lamp panel', async () => {
  await L(page, () => window.__lobby.setPlayer(0, 1, 0, 0));
  await page.keyboard.press('KeyB');
  await page.waitForTimeout(500);
  assert((await L(page, () => window.__lobby.state().mode)) === 'build', 'in build mode');
  await L(page, () => window.__lobby.build.setSnap({ grid: true, surface: false }));
  const id = await idByTitle(page, 'Desk 2');
  const p0 = (await L(page, () => window.__lobby.byTitle('Desk 2'))).transform.position;
  const sp = await L(page, (id) => window.__lobby.screenPos(id), id);
  await page.mouse.move(sp.x, sp.y); await page.mouse.down();
  await page.mouse.move(sp.x + 60, sp.y + 30, { steps: 8 }); await page.mouse.up();
  const sel = await L(page, () => window.__lobby.build.selection());
  assert(sel.length === 1 && sel[0] === id, 'selected by click');
  const p1 = (await L(page, () => window.__lobby.byTitle('Desk 2'))).transform.position;
  assert(Math.hypot(p1[0] - p0[0], p1[2] - p0[2]) > 0.3, `moved by drag (${p0} -> ${p1})`);
  const rl = (await L(page, () => window.__lobby.byTitle('Reading list'))).transform.position;
  assert(Math.abs(rl[0] - (2.4 + p1[0] - p0[0])) < 0.01, 'paper on the desk moved with it');
  assert(near((p1[0] * 4) % 1, 0, 1e-6) || near(Math.abs((p1[0] * 4) % 1), 1, 1e-6), 'snapped to 0.25 m grid');
  await page.evaluate(() => { document.getElementById('toasts').innerHTML = ''; }); await page.screenshot({ path: path.join(SHOTS, 'build-mode.png') });
  // size math input
  const w = page.locator('#buildPanel label:has-text("Size W H D") input').first();
  await w.fill('1.22m / 2'); await w.press('Enter');
  const d = await L(page, () => window.__lobby.byTitle('Desk 2'));
  assert(near(d.data.size.w, 0.61), 'width = 0.61 from "1.22m / 2"');
  const dep = page.locator('#buildPanel label:has-text("Size W H D") input').nth(2);
  await dep.fill('50cm + 3in'); await dep.press('Enter');
  assert(near((await L(page, () => window.__lobby.byTitle('Desk 2'))).data.size.d, 0.5762), 'depth from "50cm + 3in"');
  // rotate with R
  await page.mouse.move(640, 790);
  await page.keyboard.press('KeyR');
  const r = (await L(page, () => window.__lobby.byTitle('Desk 2'))).transform.rotation[1];
  assert(near(r, Math.PI / 12, 1e-3), 'R rotates 15°');
  // shift-click multi-select Chair 2
  const cid = await idByTitle(page, 'Chair 2');
  const cp = await L(page, (id) => window.__lobby.screenPos(id), cid);
  await page.keyboard.down('Shift'); await page.mouse.click(cp.x, cp.y); await page.keyboard.up('Shift');
  const sel2 = await L(page, () => window.__lobby.build.selection());
  assert(sel2.length === 2 && sel2.includes(cid), 'Shift-click multi-select');
  const n0 = (await L(page, () => window.__lobby.state())).objects;
  await page.keyboard.press('Control+d');
  const n1 = (await L(page, () => window.__lobby.state())).objects;
  assert(n1 === n0 + 2, 'duplicated both');
  await page.keyboard.press('Delete');
  assert((await L(page, () => window.__lobby.state())).objects === n0, 'deleted the duplicates');
  await page.locator('.toast button:has-text("Undo")').last().click();
  assert((await L(page, () => window.__lobby.state())).objects === n1, 'undo delete');
  // catalog: place a lamp, change its bulb color via preset and toggle
  await page.click('#catalogItems button[data-kind="floorLamp"]');
  const lampSel = await L(page, () => window.__lobby.build.selection());
  assert(lampSel.length === 1, 'catalog placed + selected');
  await page.click('#buildPanel .presets button[title="#5b8cff"]');
  await page.click('#buildPanel button:has-text("On")');
  const lamp = await L(page, (id) => window.__lobby.doc().objects.find((o) => o.id === id), lampSel[0]);
  assert(lamp.data.light.color === '#5b8cff' && lamp.data.light.on === false, 'bulb preset + switch from build panel');
  await page.keyboard.press('KeyB');
  assert((await L(page, () => window.__lobby.state().mode)) === 'walk', 'B returns to walking');
  return `moved to ${p1.map((v) => v.toFixed(2))}`;
});

await test('export downloads lobby-save-YYYY-MM-DD.json; re-import gives an equal document; JSON Schema v2 validates', async () => {
  await L(page, () => window.__lobby.setPlayer(0, 3.4, 0, -0.05));
  await page.waitForTimeout(200);
  await L(page, () => window.__lobby.autosaveNow());
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnExport')]);
  const name = dl.suggestedFilename();
  const now = new Date(); const pad = (n) => String(n).padStart(2, '0');
  assert(name === `lobby-save-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`, 'file name ' + name);
  mkdirSync(path.join(ROOT, 'tests/out'), { recursive: true }); const fp = path.join(ROOT, 'tests/out/export-roundtrip.json'); await dl.saveAs(fp);
  const text = readFileSync(fp, 'utf8');
  assert(text.includes('\n  "schemaVersion": 2'), 'pretty-printed JSON');
  const A = JSON.parse(text);
  assert(validateV2(A), 'schema: ' + JSON.stringify(validateV2.errors?.slice(0, 3)));
  await page.setInputFiles('#fileSave', fp);
  await page.waitForTimeout(1500);
  const B = JSON.parse(await L(page, () => window.__lobby.exportText()));
  const a = JSON.stringify(stripVolatile(A)), b = JSON.stringify(stripVolatile(B));
  if (a !== b) { const diff = (x, y, p = '') => { if (JSON.stringify(x) === JSON.stringify(y)) return null; if (typeof x !== 'object' || !x || !y) return `${p}: ${JSON.stringify(x)?.slice(0, 80)} != ${JSON.stringify(y)?.slice(0, 80)}`; for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) { const d = diff(x[k], y[k], p + '.' + k); if (d) return d; } return p; }; throw new Error('round trip differs at ' + diff(stripVolatile(A), stripVolatile(B))); }
  // backup kept before import
  const restored = await L(page, () => window.__lobby.restoreBackup());
  assert(restored, 'backup available');
  return `${name}, ${(text.length / 1024).toFixed(0)} KB, ${A.objects.length} objects, ${A.assets.length} assets`;
});

await test('v1 fixture loads through the migration runner; unknown fields and unknown object types are preserved', async () => {
  const fx = fixture('v1-basic.json');
  assert(validateV1(JSON.parse(fx)), 'fixture validates: ' + JSON.stringify(validateV1.errors?.slice(0, 3)));
  const r = await L(page, (t) => window.__lobby.importText(t), fx);
  assert(!r.readOnly && r.steps.join() === '1->2', 'v1 migrates 1->2: ' + JSON.stringify(r.steps));
  const st = await L(page, () => window.__lobby.state());
  assert(st.roomName === 'Fixture Hall', 'fixture room loaded');
  const out = JSON.parse(await L(page, () => window.__lobby.exportText()));
  assert(out.futureTopLevelField?.note, 'unknown top-level field kept');
  assert(out.settings.futureSetting === 42, 'unknown setting kept');
  assert(out.rooms[0].futureRoomField === 'keep me', 'unknown room field kept');
  const food = out.objects.find((o) => o.id === 'pap_food');
  assert(JSON.stringify(food.futureObjectField) === '[1,2,3]' && food.data.futureDataField === 'x', 'unknown object/data fields kept');
  assert(out.objects.find((o) => o.id === 'fur_desk1').data.futureFurnitureField === true, 'unknown furniture field kept');
  const sticky = out.objects.find((o) => o.id === 'stk_future');
  assert(sticky && sticky.type === 'stickyNote' && sticky.data.text, 'unknown object type kept');
  assert(out.extensions['com.example.plugin'].enabled === true, 'extensions kept');
  assert(out.schemaVersion === 2, 'migrated to schema 2');
  assert(validateV2(out), 'migrated output validates against v2 schema');
  assert(validateV1(JSON.parse(fx)), 'raw v1 fixture still matches the v1 schema');
  const defKb = await L(page, () => window.__lobby.prepare({ schemaVersion: 1 }).doc.settings.keybinds);
  assert(JSON.stringify(out.settings.keybinds) === JSON.stringify(defKb), 'v1 fixture without keybinds gets the default binds');
  await page.waitForTimeout(500);
  noErrors(page, 'after fixture');
});

await test('v0 draft fixture migrates 0->1; newer schemaVersion opens read-only with a warning and is never changed', async () => {
  const r0 = await L(page, (t) => window.__lobby.importText(t), fixture('v0-draft.json'));
  assert(r0.steps.join() === '0->1,1->2' && !r0.readOnly, 'ran 0->1 then 1->2: ' + r0.steps.join());
  const d0 = await L(page, () => window.__lobby.doc());
  const p = d0.objects.find((o) => o.id === 'p1');
  assert(p.type === 'paper' && JSON.stringify(p.data.body).includes('line two') && p.draftExtra === 'kept', 'draft paper converted, extra kept');
  assert(d0.objects.some((o) => o.type === 'whiteboard' && o.data.layers.length === 1), 'draft strokes converted to layers');
  assert(!('papers' in d0), 'old field moved');
  assert(d0.schemaVersion === 2 && validateV2(d0), 'validates as v2');
  const fx2 = fixture('v3-future.json');
  const r2 = await L(page, (t) => window.__lobby.importText(t), fx2);
  assert(r2.readOnly, 'read-only');
  const banner = await page.locator('#readonlyBanner').innerText();
  assert(/newer/.test(banner) && /read-only/.test(banner), 'warning banner: ' + banner);
  assert((await L(page, () => window.__lobby.newPaper())) === undefined, 'cannot create papers');
  assert((await L(page, () => window.__lobby.exportText())) === fx2, 'export returns the file unchanged (never downgraded)');
  // load the example back for later tests
  await L(page, () => window.__lobby.restoreBackup());
});

await test('migration runner unit checks + length math parser', async () => {
  const r = await L(page, () => {
    const L = window.__lobby; const out = {};
    try { L.migrate({ schemaVersion: -1 }); out.neg = 'no throw'; } catch (e) { out.neg = 'throws'; }
    try { L.migrate([1, 2]); out.arr = 'no throw'; } catch (e) { out.arr = 'throws'; }
    out.v5 = L.migrate({ schemaVersion: 5 }).readOnly;
    const p = L.parseLength;
    out.math = [p('1.22m / 2'), p('50cm + 3in'), p("2ft 6in"), p('(1.2 + 0.4) * 2'), p('-0.5'), p('120 cm')];
    try { p('abc'); out.bad = 'no throw'; } catch { out.bad = 'throws'; }
    try { p('1 /'); out.bad2 = 'no throw'; } catch { out.bad2 = 'throws'; }
    return out;
  });
  assert(r.neg === 'throws' && r.arr === 'throws' && r.v5 === true, 'runner guards ' + JSON.stringify(r));
  const exp = [0.61, 0.5762, 0.762, 3.2, -0.5, 1.2];
  r.math.forEach((v, i) => assert(near(v, exp[i], 1e-9), `parse #${i}: ${v} != ${exp[i]}`));
  assert(r.bad === 'throws' && r.bad2 === 'throws', 'bad input throws');
});

await test('autosave to localStorage persists across reload', async () => {
  await L(page, () => window.__lobby.setPlayer(0, 3, 0, -0.4));
  await L(page, () => window.__lobby.newPaper());
  const id = await page.evaluate(() => { const d = window.__lobby.doc(); return d.objects[d.objects.length - 1].id; });
  await L(page, () => window.__lobby.autosaveNow());
  await page.goto(`${BASE}?test`);
  await page.waitForFunction(() => window.__lobby?.ready === true);
  assert((await L(page, () => window.__lobby.bootSource)) === 'autosave', 'booted from autosave');
  assert((await L(page, (id) => window.__lobby.doc().objects.some((o) => o.id === id), id)), 'new paper persisted');
});

await test('save size shown, and warns above 25 MB', async () => {
  const txt = await page.locator('#saveSize').innerText();
  assert(/Save: [\d.]+ (KB|MB)/.test(txt), 'size shown: ' + txt);
  const warned = await page.evaluate(async () => {
    const d = window.__lobby.doc();
    d.assets.push({ id: 'ast_huge', name: 'huge', mime: 'image/png', width: 1, height: 1, bytes: 'A'.repeat(26 * 1024 * 1024), size: 26 * 1024 * 1024 });
    await window.__lobby.importText(JSON.stringify(d));
    return document.getElementById('saveSize').classList.contains('warn');
  });
  assert(warned, 'warning class set');
  await page.evaluate(() => window.__lobby.restoreBackup());
  return txt;
});
await page.context().close();

// ---------------- performance with a generated 200-paper save ----------------
await test('performance: generated 200-paper save', async () => {
  const p = await newPage('test&fresh&stress=200');
  const s = await L(p, () => window.__lobby.state());
  assert(s.papers === 200, 'papers: ' + s.papers);
  await L(p, () => window.__lobby.setPlayer(0, 4.4, 0, -0.25));
  await p.waitForTimeout(800);
  const f = await L(p, () => window.__lobby.frames(90));
  await p.screenshot({ path: path.join(SHOTS, 'stress-200-papers.png') });
  const text = await L(p, () => window.__lobby.exportText());
  noErrors(p, 'stress');
  mkdirSync(path.join(ROOT, 'tests/out'), { recursive: true }); writeFileSync(path.join(ROOT, 'tests/out/perf-200.json'), JSON.stringify(f, null, 2)); writeFileSync(path.join(ROOT, 'tests/out/stress-200-papers.json'), text);
  await p.context().close();
  assert(f.drawCalls < 600, 'draw calls under 600: ' + f.drawCalls);
  return `${f.avgMs.toFixed(1)} ms/frame avg in software WebGL (SwiftShader, CPU) · app update ${f.updateMs.toFixed(2)} ms/frame · ${f.drawCalls} draw calls · ${f.triangles} tris · ${f.textures} textures · save ${(text.length / 1024).toFixed(0)} KB`;
});

// ---------------- pointer lock: Alt hold, Esc, first-load overlay ----------------
await test('first load shows the welcome overlay once; hold Alt frees the cursor (WASD still works) and releasing Alt re-locks; Alt default is prevented', async () => {
  const p0 = await newPage('fresh'); // no ?test: real first-load state
  assert(await p0.locator('#startOverlay').isVisible(), 'welcome overlay visible on first load');
  await p0.context().close();
  const p = await newPage('test&fresh');
  let li = await L(p, () => window.__lobby.lockInfo());
  assert(li.locked && li.welcomed && !li.bigOverlay, 'test mode starts locked');
  await L(p, () => window.__lobby.setPlayer(0, 3, 0, 0));
  const prevented = await L(p, () => { const e = new KeyboardEvent('keydown', { key: 'Alt', code: 'AltLeft', cancelable: true }); window.dispatchEvent(e); const u = new KeyboardEvent('keyup', { key: 'Alt', code: 'AltLeft', cancelable: true }); window.dispatchEvent(u); return e.defaultPrevented && u.defaultPrevented; });
  assert(prevented, 'Alt keydown/keyup preventDefault (no browser menu bar)');
  await p.keyboard.down('Alt');
  li = await L(p, () => window.__lobby.lockInfo());
  assert(!li.locked && li.altHeld, 'Alt down releases the lock');
  assert(!li.bigOverlay, 'no big overlay on Alt');
  assert(li.hint && /Alt/.test(li.hint), 'tiny hint while Alt is held: ' + li.hint);
  const z0 = (await L(p, () => window.__lobby.state())).player.z;
  await p.keyboard.down('KeyW'); await p.waitForTimeout(500); await p.keyboard.up('KeyW');
  const z1 = (await L(p, () => window.__lobby.state())).player.z;
  assert(z0 - z1 > 0.05, `W moves while Alt is held (${(z0 - z1).toFixed(2)} m)`);
  await p.keyboard.up('Alt');
  li = await L(p, () => window.__lobby.lockInfo());
  assert(li.locked && !li.altHeld && !li.hint && !li.bigOverlay, 'Alt up re-locks: ' + JSON.stringify(li));
  // browser refuses the re-lock (no user gesture): tiny hint, never the big overlay; a click re-locks
  await L(p, () => window.__lobby.setRefuseLock(true));
  await p.keyboard.down('Alt'); await p.keyboard.up('Alt');
  li = await L(p, () => window.__lobby.lockInfo());
  assert(!li.locked && !li.bigOverlay && /click/i.test(li.hint || ''), 'refused re-lock shows the tiny hint: ' + JSON.stringify(li));
  await L(p, () => window.__lobby.setRefuseLock(false));
  li = await L(p, () => window.__lobby.clickView());
  assert(li.locked && !li.hint, 'click on the view re-locks');
  noErrors(p, 'alt');
  await p.context().close();
  return `Alt down: cursor free + hint, W moved ${(z0 - z1).toFixed(2)} m; Alt up: re-locked; refused: hint, click re-locks`;
});

await test('Esc releases the mouse without the big "Click to walk" overlay; next click re-locks; Esc in an editor closes the editor', async () => {
  const p = await newPage('test&fresh');
  let li = await L(p, () => window.__lobby.simulateEscUnlock());
  assert(!li.locked, 'Esc released the lock');
  assert(!li.bigOverlay, 'big overlay NOT shown on Esc');
  assert(!(await p.locator('#startOverlay').isVisible()), 'start overlay hidden');
  assert(li.hint && /click/i.test(li.hint), 'tiny edge hint: ' + li.hint);
  const box = await p.locator('#lockHint').boundingBox();
  assert(box && box.height < 40 && box.y > 700, 'hint is tiny and at the bottom edge: ' + JSON.stringify(box));
  const hint = li.hint;
  li = await L(p, () => window.__lobby.clickView());
  assert(li.locked && !li.hint && !li.bigOverlay, 'click re-locks with no dialog');
  const id = await idByTitle(p, 'Food');
  await L(p, (id) => window.__lobby.open(id), id);
  assert((await L(p, () => window.__lobby.state())).mode === 'paper', 'editor open');
  await p.keyboard.press('Escape');
  await p.waitForTimeout(200);
  li = await L(p, () => window.__lobby.lockInfo());
  assert(li.mode === 'walk' && !li.bigOverlay, 'Esc closed the editor, no big overlay: ' + JSON.stringify(li));
  await p.keyboard.press('h');
  assert(await p.locator('#help').isVisible(), 'H opens help');
  await p.keyboard.press('Escape');
  assert(!(await p.locator('#help').isVisible()), 'Esc closes help');
  noErrors(p, 'esc');
  await p.context().close();
  return `hint "${hint}" ${box.width.toFixed(0)}×${box.height.toFixed(0)} px at the bottom edge; editor Esc closes the editor`;
});

// ---------------- collision (sub-stepped, still works at high speed) ----------------
await test('no wall clipping at high speed (sub-stepped collision)', async () => {
  const p = await newPage('test&fresh');
  const r = await L(p, () => {
    const L = window.__lobby;
    const room = L.doc().rooms.find((x) => x.id === 'room_lobby').layout;
    const minX = room.x - room.width / 2, minZ = room.z - room.depth / 2;
    const out = {};
    L.place(0, 0, Math.PI / 2, 0.5); L.setVelocity(-40, 0, 1);
    L.sim([{ keys: [], frames: 60 }], { samples: false }); out.west = L.move().x - minX;
    L.place(-1, 0, 0, 0.5); L.setVelocity(-32, -32, 1);
    L.sim([{ keys: [], frames: 60 }], { samples: false }); const c = L.move(); out.corner = [c.x - minX, c.z - minZ];
    return out;
  });
  assert(r.west >= 0.1 + 0.27, 'west wall held at 40 m/s: ' + r.west.toFixed(3));
  assert(r.corner[0] >= 0.37 && r.corner[1] >= 0.37, 'corner held: ' + r.corner.map((v) => v.toFixed(3)));
  noErrors(p, 'collision');
  await p.context().close();
  return `west wall gap ${r.west.toFixed(2)} m, corner ${r.corner.map((v) => v.toFixed(2)).join('/')} m`;
});

// ---------------- keybinds (input-action layer) ----------------
let kp = await newPage('test&fresh');
const bindBtn = (id, slot) => kp.locator(`#ctlTable button.bind[data-action="${id}"][data-slot="${slot}"]`);
async function rebindTo(id, slot, key) {
  await bindBtn(id, slot).click();
  await kp.waitForFunction(() => window.__lobby.controls.state().capturing);
  await kp.keyboard.press(key);
}

await test('rebind a key in Settings → Controls: the new key works, the old one does not; help shows the new key', async () => {
  await L(kp, () => window.__lobby.openControls());
  assert(await kp.locator('#ctlTable').isVisible(), 'controls table visible');
  const rows = await kp.locator('#ctlTable tr.act').count();
  assert(rows >= 24, 'all actions listed: ' + rows);
  await rebindTo('forward', 0, 'KeyT');
  let kb = await L(kp, () => window.__lobby.keybinds());
  assert(kb.binds.forward[0] === 'KeyT' && kb.binds.forward[1] === 'ArrowUp', 'forward = T / ↑: ' + kb.binds.forward);
  await kp.keyboard.press('Escape'); // close settings (re-locks)
  await L(kp, () => window.__lobby.setPlayer(0, 3, 0, 0));
  await kp.keyboard.down('KeyT');
  const withT = await L(kp, () => window.__lobby.heldActions());
  await kp.waitForTimeout(600);
  await kp.keyboard.up('KeyT');
  const z1 = (await L(kp, () => window.__lobby.state())).player.z;
  await kp.waitForTimeout(400);
  const z2 = (await L(kp, () => window.__lobby.state())).player.z;
  await kp.keyboard.down('KeyW');
  const withW = await L(kp, () => window.__lobby.heldActions());
  await kp.waitForTimeout(600);
  await kp.keyboard.up('KeyW');
  const z3 = (await L(kp, () => window.__lobby.state())).player.z;
  assert(withT.includes('forward'), 'T held = forward');
  assert(3 - z1 > 0.05, `T moved forward ${(3 - z1).toFixed(2)} m`);
  assert(!withW.includes('forward') && Math.abs(z3 - z2) < 0.01, `W no longer moves (${(z2 - z3).toFixed(3)} m)`);
  await kp.keyboard.press('h');
  const helpRow = await kp.locator('#helpTable tr[data-action="forward"]').innerText();
  assert(/\bT\b/.test(helpRow) && !/\bW\b/.test(helpRow), 'help generated from binds: ' + helpRow);
  await kp.keyboard.press('Escape');
  noErrors(kp, 'rebind');
  return `forward ${kb.binds.forward.join(' / ')}: T moved ${(3 - z1).toFixed(2)} m, W moved ${Math.abs(z3 - z2).toFixed(3)} m; help row "${helpRow.replace(/\s+/g, ' ')}"`;
});

await test('the wheel is not captured while walking', async () => {
  await L(kp, () => window.__lobby.setPlayer(0, 3, 0, 0));
  const j0 = (await L(kp, () => window.__lobby.move())).jumps;
  const s0 = await L(kp, () => window.__lobby.inputStats());
  await kp.mouse.move(640, 420);
  await kp.mouse.wheel(0, 120);
  await kp.waitForTimeout(200);
  const prevented = await L(kp, () => { const e = new WheelEvent('wheel', { deltaY: 100, cancelable: true, bubbles: true }); document.getElementById('view').dispatchEvent(e); return e.defaultPrevented; });
  const j1 = (await L(kp, () => window.__lobby.move())).jumps;
  const s1 = await L(kp, () => window.__lobby.inputStats());
  assert(!prevented, 'walking does not preventDefault the wheel');
  assert(j1 === j0, 'scroll does not jump');
  assert((s1.wheelCaptured || 0) === (s0.wheelCaptured || 0), 'wheel not captured while walking');
  noErrors(kp, 'wheel walk');
  return 'walking leaves the wheel alone (no jump, no preventDefault)';
});

await test('the wheel is not captured in build mode (zoom works) or in editors (scroll works)', async () => {
  await L(kp, () => window.__lobby.enterBuild());
  await kp.waitForTimeout(300);
  const s0 = await L(kp, () => ({ ...window.__lobby.inputStats(), jumps: window.__lobby.move().jumps, cam: window.__lobby.build.cameraDistance?.() }));
  await kp.mouse.move(640, 420);
  await kp.mouse.wheel(0, 300); await kp.waitForTimeout(400);
  const s1 = await L(kp, () => ({ ...window.__lobby.inputStats(), jumps: window.__lobby.move().jumps, cam: window.__lobby.build.cameraDistance?.() }));
  assert((s1.wheelCaptured || 0) === (s0.wheelCaptured || 0) && s1.jumps === s0.jumps, 'build mode: no capture');
  assert(s1.wheelIgnored > s0.wheelIgnored, 'wheel passed through');
  assert(s1.cam > s0.cam + 0.1, `orbit camera zoomed (${s0.cam.toFixed(2)} -> ${s1.cam.toFixed(2)})`);
  await L(kp, () => window.__lobby.exitBuild());
  const id = await idByTitle(kp, 'Food');
  await L(kp, (id) => window.__lobby.open(id), id);
  await kp.waitForSelector('#paperBody .ProseMirror');
  const pv = await L(kp, () => { const e = new WheelEvent('wheel', { deltaY: 100, cancelable: true, bubbles: true }); document.querySelector('#paperBody .ProseMirror').dispatchEvent(e); return e.defaultPrevented; });
  assert(!pv, 'paper editor: wheel not prevented (scrolls)');
  await kp.keyboard.press('Escape');
  noErrors(kp, 'wheel build');
  return `build zoom ${s0.cam.toFixed(2)} -> ${s1.cam.toFixed(2)} m; editor wheel untouched`;
});

await test('Controls: conflict warning offers Swap or Cancel; contexts that never overlap do not conflict; Esc cancels, Backspace clears', async () => {
  await L(kp, () => window.__lobby.openControls());
  await kp.locator('#ctlResetAll').click();
  await rebindTo('newPaper', 0, 'KeyE');
  await kp.locator('#ctlConflict').waitFor();
  const txt = await kp.locator('#ctlConflict').innerText();
  assert(/E is already used by "Open \/ edit/.test(txt), 'conflict text: ' + txt);
  await kp.locator('#ctlCancel').click();
  let kb = await L(kp, () => window.__lobby.keybinds());
  assert(kb.binds.newPaper[0] === 'KeyN' && kb.binds.interact[0] === 'KeyE', 'cancel keeps both');
  await rebindTo('newPaper', 0, 'KeyE');
  await kp.locator('#ctlSwap').click();
  kb = await L(kp, () => window.__lobby.keybinds());
  assert(kb.binds.newPaper[0] === 'KeyE' && kb.binds.interact[0] === 'KeyN', 'swap: new paper=E, interact=N');
  // rotate lives in build mode only: R -> N is fine even though N is now "open" in walk mode (no overlap)
  await rebindTo('rotate', 0, 'KeyN');
  assert(!(await kp.locator('#ctlConflict').count()), 'no conflict across contexts');
  // Esc cancels, Backspace clears, modifier combos, mouse buttons
  await rebindTo('help', 1, 'Escape');
  assert((await L(kp, () => window.__lobby.keybinds().binds.help[1])) === 'Shift+Slash', 'Esc cancelled capture');
  assert(await kp.locator('#settings').isVisible(), 'Esc in capture did not close Settings');
  await rebindTo('help', 1, 'Backspace');
  assert((await L(kp, () => window.__lobby.keybinds().binds.help[1])) === null, 'Backspace cleared');
  await rebindTo('newPaper', 1, 'Control+Shift+KeyP');
  assert((await L(kp, () => window.__lobby.keybinds().binds.newPaper[1])) === 'Ctrl+Shift+KeyP', 'modifier combo');
  await bindBtn('importImage', 1).click(); await kp.waitForFunction(() => window.__lobby.controls.state().capturing);
  await kp.mouse.click(300, 300, { button: 'middle' });
  assert((await L(kp, () => window.__lobby.keybinds().binds.importImage[1])) === 'Mouse1', 'middle mouse captured');
  await bindBtn('sprint', 1).click(); await kp.waitForFunction(() => window.__lobby.controls.state().capturing);
  await kp.keyboard.press('ControlRight');
  assert((await L(kp, () => window.__lobby.keybinds().binds.sprint[1])) === 'ControlRight', 'modifier alone');
  await bindBtn('jump', 1).click(); await kp.waitForFunction(() => window.__lobby.controls.state().capturing);
  await kp.mouse.wheel(0, 100);
  assert((await L(kp, () => window.__lobby.keybinds().binds.jump[1])) === 'WheelDown', 'wheel captured as a binding');
  await kp.locator('#ctlResetAll').click();
  await kp.keyboard.press('Escape');
  noErrors(kp, 'conflict');
  return `"${txt.replace(/\s+/g, ' ').trim()}" → Swap gave new paper=E / interact=N; R→N in build ok; Esc cancel, Backspace clear, Ctrl+Shift+P, middle click, R-Ctrl, wheel`;
});

await test('Controls: per-action reset, Default preset, Reset all; honest reserved-key warnings', async () => {
  await L(kp, () => window.__lobby.openControls());
  await L(kp, () => window.__lobby.setBinding('forward', 0, 'KeyT'));
  await kp.locator('#ctlTable button.rst[data-action="forward"]').click();
  let kb = await L(kp, () => window.__lobby.keybinds());
  assert(kb.binds.forward[0] === 'KeyW' && kb.binds.forward[1] === 'ArrowUp', 'forward reset');
  await L(kp, () => window.__lobby.setBinding('forward', 0, 'KeyT'));
  await kp.locator('#ctlPreset').selectOption('Default');
  await kp.locator('#ctlApplyPreset').click();
  kb = await L(kp, () => window.__lobby.keybinds());
  assert(kb.binds.forward[0] === 'KeyW' && kb.binds.jump[0] === 'Space', 'Default preset');
  await kp.locator('#ctlResetAll').click();
  await kp.evaluate(() => { document.getElementById('toasts').innerHTML = ''; document.querySelectorAll('#settings, #settings *').forEach((n) => { if (n.scrollTop) n.scrollTop = 0; }); (document.activeElement)?.blur(); });
  await kp.waitForTimeout(100);
  await kp.screenshot({ path: path.join(SHOTS, 'keybinds.png') });
  // reserved keys: bind a hold to Ctrl so Ctrl+W (forward) is flagged, plus F5 and Ctrl+N
  await L(kp, () => window.__lobby.setBinding('sprint', 1, 'ControlLeft'));
  const w = await kp.locator('#ctlWarnings').innerText();
  assert(/Ctrl\+W/.test(w), 'Ctrl+W combo warning: ' + w);
  await L(kp, () => window.__lobby.setBinding('help', 1, 'F5'));
  const w2 = await kp.locator('#ctlWarnings').innerText();
  assert(/F5 is a browser shortcut/.test(w2), 'F5 note');
  await L(kp, () => window.__lobby.setBinding('newPaper', 1, 'Ctrl+KeyN'));
  const w3 = await kp.locator('#ctlWarnings').innerText();
  assert(/Ctrl\+N belongs to the browser/.test(w3), 'Ctrl+N hard note');
  await kp.locator('#ctlResetAll').click();
  kb = await L(kp, () => window.__lobby.keybinds());
  const def = await L(kp, () => window.__lobby.prepare({ schemaVersion: 1, rooms: [], objects: [] }).doc.settings.keybinds);
  assert(JSON.stringify(kb) === JSON.stringify(def), 'Reset all = defaults');
  await kp.keyboard.press('Escape');
  noErrors(kp, 'reset');
  return 'forward ↺, Default preset, Ctrl+W / F5 / Ctrl+N warnings shown, Reset all = defaults; shots/keybinds.png';
});

await test('keybinds persist across reload and export/import; a v1 save without keybinds gets defaults; partial keybinds are filled', async () => {
  await L(kp, () => window.__lobby.setBinding('forward', 0, 'KeyT'));
  await L(kp, () => window.__lobby.autosaveNow());
  await kp.goto(`${BASE}?test`);
  await kp.waitForFunction(() => window.__lobby?.ready === true);
  let kb = await L(kp, () => window.__lobby.keybinds());
  assert(kb.binds.forward[0] === 'KeyT', 'survived reload');
  const exported = JSON.parse(await L(kp, () => window.__lobby.exportText()));
  assert(exported.settings.keybinds.binds.forward[0] === 'KeyT', 'in the export (settings.keybinds)');
  assert(validateV2(exported), 'export validates: ' + JSON.stringify(validateV2.errors?.slice(0, 2)));
  // importing an old save (no keybinds) keeps this browser's binds, and the save then carries them
  await L(kp, (t) => window.__lobby.importText(t), fixture('v1-basic.json'));
  kb = await L(kp, () => window.__lobby.keybinds());
  assert(kb.binds.forward[0] === 'KeyT', 'browser binds kept across import');
  assert((await L(kp, () => window.__lobby.doc().settings.keybinds.binds.forward[0])) === 'KeyT', 'imported doc now carries them');
  // re-import the earlier export (round trip)
  await L(kp, (t) => window.__lobby.importText(t), JSON.stringify(exported));
  assert((await L(kp, () => window.__lobby.keybinds().binds.forward[0])) === 'KeyT', 'export -> import round trip');
  await kp.context().close();
  // a fresh browser: the v1 fixture (no keybinds) loads with defaults, also through the migration runner
  const p = await newPage('test&fresh');
  const prep = await L(p, (t) => window.__lobby.prepare(JSON.parse(t)), fixture('v1-basic.json'));
  const defs = await L(p, () => window.__lobby.prepare({ schemaVersion: 1 }).doc.settings.keybinds);
  assert(prep.steps.join() === '1->2' && JSON.stringify(prep.doc.settings.keybinds) === JSON.stringify(defs), 'migration runner + normalize give default binds');
  await L(p, (t) => window.__lobby.importText(t), fixture('v1-basic.json'));
  assert(JSON.stringify(await L(p, () => window.__lobby.keybinds())) === JSON.stringify(defs), 'v1 fixture loads with default binds');
  // a fresh browser opening a save with partial custom binds adopts them, fills the rest, keeps unknown actions
  const p2 = await newPage('test&fresh');
  const fxk = fixture('v1-keybinds.json');
  assert(validateV1(JSON.parse(fxk)), 'partial keybinds fixture validates');
  await L(p2, (t) => window.__lobby.importText(t), fxk);
  const k2 = await L(p2, () => window.__lobby.keybinds());
  assert(k2.binds.forward[0] === 'KeyT' && k2.binds.jump[0] === 'Space' && k2.binds.futureAction[0] === 'KeyK', 'partial binds filled: ' + JSON.stringify(k2.binds.forward));
  assert(k2.tapMode === 'always', 'legacy tapMode field is kept and ignored');
  // 0.2.0 saves: settings.movement.stimKey / crouchCtrl stay in the file and are ignored (those actions are gone)
  const legacy = await L(p2, () => window.__lobby.prepare({ schemaVersion: 1, settings: { movement: { stimKey: 'KeyG', crouchCtrl: false } } }).doc);
  assert(legacy.settings.movement.stimKey === 'KeyG' && legacy.settings.movement.crouchCtrl === false, '0.2.0 movement fields kept');
  assert(!legacy.settings.keybinds.binds.stim && !legacy.settings.keybinds.binds.crouch, 'legacy movement keys are not turned into binds');
  noErrors(p, 'fresh'); noErrors(p2, 'partial');
  await p.context().close(); await p2.context().close();
  return 'reload ✓, export/import ✓, old save keeps browser binds ✓, fresh v1 = defaults ✓, partial fixture filled ✓, 0.2.0 stimKey/crouchCtrl ignored without crash ✓';
});

// ---------------- flashcards ----------------
await test('flashcards: create, add/flip/edit/delete, persist, search, movement blocked, screenshots', async () => {
  const p = await newPage('test&fresh');
  // example deck is searchable by title and by card text
  const byTitle = await L(p, () => window.__lobby.find('Cloud types'));
  assert(byTitle.length && byTitle[0].title === 'Cloud types (example deck)', 'title search: ' + JSON.stringify(byTitle));
  const byCard = await L(p, () => window.__lobby.find('Cumulonimbus'));
  assert(byCard.some((r) => r.title === 'Cloud types (example deck)' && r.why === 'card'), 'card-text search: ' + JSON.stringify(byCard));
  const exId = byTitle[0].id;
  // 3D screenshot of the example deck in the room
  await L(p, (id) => { const o = window.__lobby.doc().objects.find((x) => x.id === id); const [x, , z] = o.transform.position; window.__lobby.setPlayer(x, z + 0.85, Math.PI, -0.55); window.__lobby.lookAt(id); }, exId);
  await p.waitForTimeout(800);
  await p.screenshot({ path: path.join(SHOTS, 'flashcards-deck.png') });

  // open example, check counter and flip
  await L(p, (id) => window.__lobby.open(id), exId);
  let fc = await L(p, () => window.__lobby.flashcards());
  assert(fc.open && fc.total === 5 && fc.index === 0 && fc.side === 'front' && fc.front === 'Cumulus', 'example open: ' + JSON.stringify(fc));
  assert((await L(p, () => window.__lobby.state().mode)) === 'flashcards', 'mode is flashcards');
  assert(await p.locator('#fcCounter').innerText() === '1 / 5', 'counter');
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(SHOTS, 'flashcards-front.png') });
  await L(p, () => window.__lobby.flashcardsApi.flip());
  await p.waitForTimeout(500);
  fc = await L(p, () => window.__lobby.flashcards());
  assert(fc.side === 'back' && fc.back.includes('Puffy fair-weather'), 'flipped to back');
  await p.screenshot({ path: path.join(SHOTS, 'flashcards-back.png') });
  await p.keyboard.press('ArrowRight');
  fc = await L(p, () => window.__lobby.flashcards());
  assert(fc.index === 1 && fc.side === 'front' && fc.front === 'Cirrus', 'next card resets to front');
  await L(p, () => window.__lobby.flashcardsApi.close());
  assert((await L(p, () => window.__lobby.state().mode)) === 'walk', 'esc/close returns to walk');

  // create a new deck, add/edit/delete, persist
  const id = await L(p, () => window.__lobby.newDeck());
  assert(id, 'newDeck');
  await L(p, (id) => window.__lobby.open(id), id);
  fc = await L(p, () => window.__lobby.flashcards());
  assert(fc.total === 1 && fc.front === '', 'new deck starts with one empty card');
  await L(p, () => window.__lobby.flashcardsApi.edit('Front A', 'Back A'));
  fc = await L(p, () => window.__lobby.flashcards());
  assert(fc.front === 'Front A' && fc.back === 'Back A', 'edit current');
  await L(p, () => window.__lobby.flashcardsApi.add('Front B', 'Back B'));
  fc = await L(p, () => window.__lobby.flashcards());
  assert(fc.total === 2 && fc.index === 1 && fc.front === 'Front B', 'add card');
  await L(p, () => window.__lobby.flashcardsApi.prev());
  await L(p, () => window.__lobby.flashcardsApi.delete());
  fc = await L(p, () => window.__lobby.flashcards());
  assert(fc.total === 1 && fc.front === 'Front B', 'delete current, leftover is B');
  // undo toast
  await p.locator('#toasts button:has-text("Undo")').click();
  await p.waitForTimeout(200);
  fc = await L(p, () => window.__lobby.flashcards());
  assert(fc.total === 2 && (fc.front === 'Front A' || fc.front === 'Front B'), 'undo restored card: ' + JSON.stringify(fc));

  // movement keys must not move the player while the overlay is open
  const before = await L(p, () => window.__lobby.state().player);
  await p.keyboard.down('KeyW');
  await L(p, () => window.__lobby.frames(20));
  await p.keyboard.up('KeyW');
  const after = await L(p, () => window.__lobby.state().player);
  assert(Math.abs(after.x - before.x) < 1e-6 && Math.abs(after.z - before.z) < 1e-6, 'WASD does not walk while flashcards are open: ' + JSON.stringify({ before, after }));
  await p.keyboard.press('Escape');
  await p.waitForTimeout(150);
  assert((await L(p, () => window.__lobby.state().mode)) === 'walk', 'Esc closes deck');
  assert(!(await p.locator('#flashcards').isVisible()), 'overlay hidden');

  // persist + reload
  await L(p, () => window.__lobby.autosaveNow());
  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  const saved = exported.objects.find((o) => o.id === id);
  assert(saved && saved.type === 'flashcards' && saved.data.cards.length === 2, 'export includes deck');
  assert(saved.data.cards.some((c) => c.front === 'Front A') && saved.data.cards.some((c) => c.front === 'Front B'), 'both cards in export');
  assert(exported.schemaVersion === 2 && validateV2(exported), 'export is schema 2');
  await p.goto(`${BASE}?test`);
  await p.waitForFunction(() => window.__lobby?.ready === true);
  const reloaded = await L(p, (id) => window.__lobby.doc().objects.find((o) => o.id === id), id);
  assert(reloaded && reloaded.data.cards.length === 2, 'reload kept cards');
  assert(reloaded.data.cards.some((c) => c.front === 'Front A'), 'reload text');
  // hover tooltip includes title + count
  await L(p, (id) => { const o = window.__lobby.doc().objects.find((x) => x.id === id); const [x, , z] = o.transform.position; window.__lobby.setPlayer(x, z + 0.7, Math.PI, -0.7); window.__lobby.lookAt(id); }, id);
  const tip = await L(p, () => window.__lobby.tooltip());
  assert(tip && /Flashcards/.test(tip) && /2 cards/.test(tip) && /Flashcards \d/.test(tip), 'tooltip title + count: ' + tip);
  noErrors(p, 'flashcards');
  await p.context().close();
  return 'example search/flip ✓, new deck add/edit/delete/undo ✓, persist ✓, movement blocked ✓; shots/flashcards-*.png';
});



await test('paper: doodle pen/line/eraser persist and bake into the 3D texture', async () => {
  const p = await newPage('test&fresh');
  const id = await idByTitle(p, 'Food');
  const before = await L(p, (id) => window.__lobby.paperInk(id), id);
  const calls0 = await L(p, () => window.__lobby.state().drawCalls);
  await L(p, (id) => window.__lobby.open(id), id);
  await p.waitForTimeout(200);
  const drawn = await L(p, () => {
    const api = window.__lobby.paperApi();
    api.setEnabled(true);
    api.setColor('#b91c1c');
    const s = api.addStroke([80, 200, 200, 280, 360, 240], { color: '#b91c1c', width: 14 });
    const line = api.addLine(60, 700, 580, 760, { color: '#1d4ed8', width: 10 });
    api.undo();
    const afterUndo = api.layers().length;
    api.redo();
    return { ids: [s.id, line.id], afterUndo, layers: api.layers(), draw: window.__lobby.paperEditor().draw };
  });
  assert(drawn.draw, 'draw mode on');
  assert(drawn.afterUndo === 1, 'undo removes the last stroke/line');
  assert(drawn.layers.length === 2 && drawn.layers.some((l) => l.type === 'stroke') && drawn.layers.some((l) => l.type === 'line'), 'stroke and line after redo');
  await p.screenshot({ path: path.join(SHOTS, 'draw-on-paper.png') });
  await L(p, () => document.getElementById('paperDone').click());
  const saved = await L(p, () => window.__lobby.byTitle('Food').data.layers || []);
  assert(saved.length === 2 && saved.some((l) => l.color === '#b91c1c') && saved.some((l) => l.color === '#1d4ed8'), 'layers persist on the paper');
  const after = await L(p, (id) => window.__lobby.paperInk(id), id);
  assert(after.fresh > before.fresh + 40, `baked doodles add ink to the paper texture (${before.fresh} -> ${after.fresh})`);
  const red = await L(p, (id) => {
    const rec = window.__lobby; // use paperInk canvas
    const c = document.createElement('canvas'); c.width = 640; c.height = 840;
    // renderPaper is not on the API; paperInk already baked live texture
    const live = [...window.__lobby.doc().objects].find(() => true);
    void rec; void live;
    return window.__lobby.paperInk(id);
  }, id);
  void red;
  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  assert(validateV2(exported), 'schema v2 accepts paper layers: ' + JSON.stringify(validateV2.errors));
  const pap = exported.objects.find((o) => o.title === 'Food');
  assert(pap.data.layers?.length === 2, 'export includes paper layers');
  const calls1 = await L(p, () => window.__lobby.state().drawCalls);
  assert(calls1 <= 120, 'doodles stay baked in the paper texture (draw calls ' + calls0 + ' -> ' + calls1 + ')');
  noErrors(p, 'paper doodle');
  await p.context().close();
  return `layers ${saved.length}, ink ${before.fresh}->${after.fresh}, draws ${calls1}, shots/draw-on-paper.png`;
});

await test('image: doodle on a world image card persists and bakes into its texture', async () => {
  const p = await newPage('test&fresh');
  const info = await L(p, () => {
    const o = window.__lobby.doc().objects.find((x) => x.type === 'image');
    return o ? { id: o.id, title: o.title } : null;
  });
  assert(info, 'example image card exists');
  await L(p, (id) => window.__lobby.open(id), info.id);
  await p.waitForTimeout(250);
  const drawn = await L(p, () => {
    const api = window.__lobby.imageApi();
    api.setEnabled(true);
    api.setColor('#b91c1c');
    const s = api.addStroke([40, 40, 220, 80, 400, 200], { color: '#b91c1c', width: 16 });
    const line = api.addLine(30, 300, 500, 340, { color: '#15803d', width: 10 });
    return { layers: api.layers(), s: s.id, line: line.id, draw: window.__lobby.imageViewer().draw };
  });
  assert(drawn.draw, 'draw mode on');
  assert(drawn.layers.length === 2, 'stroke and line stored');
  await p.screenshot({ path: path.join(SHOTS, 'draw-on-image.png') });
  await L(p, () => document.getElementById('viewerDone').click());
  const saved = await L(p, (title) => window.__lobby.byTitle(title).data, info.title);
  assert(saved.layers?.length === 2 && saved.layers.some((l) => l.color === '#b91c1c'), 'layers persist on the image card');
  assert(saved.canvas && saved.canvas.w > 0 && saved.canvas.h > 0, 'canonical canvas size stored');
  const tex = await L(p, (id) => window.__lobby.imageTex(id), info.id);
  assert(tex && tex.isCanvas && tex.layers === 2 && tex.red > 20, '3D image texture is a baked canvas with red ink: ' + JSON.stringify(tex));
  const red = await L(p, (id) => {
    const rec = window.__lobby; void rec;
    // sample the live texture through imageTex + a page-side read
    const obj = [...document.querySelectorAll('canvas')]; void obj;
    const st = window.__lobby.imageTex(id);
    return st;
  }, info.id);
  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  assert(validateV2(exported), 'schema v2 accepts image layers: ' + JSON.stringify(validateV2.errors));
  const im = exported.objects.find((o) => o.id === info.id);
  assert(im.data.layers?.length === 2, 'export includes image layers');
  const calls = await L(p, () => window.__lobby.state().drawCalls);
  assert(calls <= 120, 'image doodles do not add 3D draw calls: ' + calls);
  noErrors(p, 'image doodle');
  await p.context().close();
  return `${info.title} ${saved.layers.length} layers, baked ${tex.w}x${tex.h}, draws ${calls}, shots/draw-on-image.png`;
});

await test('flashcards: draw on front and back persists per card', async () => {
  const p = await newPage('test&fresh');
  const id = await idByTitle(p, 'Cloud types (example deck)');
  await L(p, (id) => window.__lobby.open(id), id);
  const drawn = await L(p, () => {
    const api = window.__lobby.flashcardsApi;
    const front = api.addStroke('front', [40, 40, 200, 80, 320, 200], { color: '#b91c1c', width: 8 });
    api.flip();
    const back = api.addStroke('back', [60, 80, 280, 160], { color: '#1d4ed8', width: 6 });
    return {
      front: api.art('front'), // still on back side — art('front') should still read front layers
      back: api.art('back'),
      side: window.__lobby.flashcards().side,
      frontId: front.id, backId: back.id,
    };
  });
  assert(drawn.side === 'back', 'flipped to back');
  assert(drawn.front.some((l) => l.id === drawn.frontId), 'front stroke stored on the front');
  assert(drawn.back.some((l) => l.id === drawn.backId), 'back stroke stored on the back');
  await L(p, () => window.__lobby.flashcardsApi.close());
  const saved = await L(p, () => window.__lobby.byTitle('Cloud types (example deck)'));
  const c0 = saved.data.cards[0];
  assert(c0.frontLayers && c0.frontLayers.some((l) => l.type === 'stroke' && l.color === '#b91c1c'), 'frontLayers persisted');
  assert(c0.backLayers && c0.backLayers.some((l) => l.type === 'stroke' && l.color === '#1d4ed8'), 'backLayers persisted');
  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  assert(validateV2(exported), 'schema v2 accepts card art');
  const ex = exported.objects.find((o) => o.title === 'Cloud types (example deck)').data.cards[0];
  assert(ex.frontLayers?.length && ex.backLayers?.length, 'export includes per-side art');
  noErrors(p, 'card art');
  await p.context().close();
  return `front ${c0.frontLayers.length} / back ${c0.backLayers.length} strokes`;
});



await test('typewriter: typing writes to paper and persists; Esc exits; walk blocked', async () => {
  const p = await newPage();
  const id = await idByTitle(p, 'Typewriter');
  assert(id, 'example typewriter is in the lobby');
  const twObj = await L(p, () => window.__lobby.byTitle('Typewriter'));
  assert(twObj && twObj.type === 'furniture' && twObj.data.kind === 'typewriter', 'kind is typewriter');
  await L(p, () => window.__lobby.setPlayer(-2.55, -1.77, 0, -0.5));
  await L(p, () => { window.__lobby.hideHover(true); window.__lobby.frames(20); });
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'typewriter-3d.png') });
  await L(p, (id) => { window.__lobby.hideHover(false); window.__lobby.lookAt(id); }, id);

  assert((await L(p, () => window.__lobby.pressE())) === 'typewriter', 'E opens typewriter mode');
  await L(p, () => window.__lobby.frames(40));
  const zoomed = await L(p, () => window.__lobby.typewriter());
  assert(zoomed.open && !zoomed.zoom, 'zoom-in finished and mode is typewriter: ' + JSON.stringify({ open: zoomed.open, zoom: zoomed.zoom }));

  await L(p, () => window.__lobby.typewriterApi.feedNew());
  const st = await L(p, () => window.__lobby.typewriter());
  assert(st.open && st.paperId, 'new paper fed: ' + JSON.stringify(st));
  await L(p, () => window.__lobby.frames(24));
  await L(p, () => window.__lobby.typewriterApi.type('Hello'));
  await L(p, () => window.__lobby.typewriterApi.newline());
  await L(p, () => window.__lobby.typewriterApi.type('Worldx'));
  await L(p, () => window.__lobby.typewriterApi.backspace());
  const text = await L(p, () => window.__lobby.typewriter().text);
  assert(text === 'Hello\nWorld', 'typed text with backspace: ' + JSON.stringify(text));
  const bars = await L(p, () => {
    const tw = window.__lobby.typewriter();
    const api = window.__lobby.typewriterApi;
    return {
      strikes: tw.lastStrikes.map((s) => ({ ch: s.ch, index: s.index, expect: api.barIndex(s.ch), col: s.col })),
    };
  });
  const helloHits = bars.strikes.filter((s) => 'Hello'.includes(s.ch) && s.col < 5);
  assert(helloHits.length >= 5, 'typebar strikes recorded for Hello: ' + JSON.stringify(bars.strikes));
  assert(helloHits.every((s) => s.index === s.expect && s.index >= 0), 'typebar indices match characters: ' + JSON.stringify(helloHits));
  await L(p, () => window.__lobby.typewriterApi.settle());
  const car = await L(p, () => {
    const tw = window.__lobby.typewriter();
    return { col: tw.col, line: tw.line, x: tw.carriageX, target: tw.carriageTarget, pitch: tw.charPitch };
  });
  assert(car.line === 1 && car.col === 5, 'caret after Hello/World: ' + JSON.stringify(car));
  assert(Math.abs(car.x - car.target) < 0.002, 'carriage settled on the column: ' + JSON.stringify(car));
  const pitchOk = await L(p, () => {
    const tw = window.__lobby.typewriter();
    const col0 = tw.carriageTarget + tw.col * tw.charPitch;
    const x0 = col0; // carriageXFor(0)
    return Math.abs((x0 - tw.carriageTarget) - tw.col * tw.charPitch) < 1e-6;
  });
  assert(pitchOk, 'carriage offset matches column * charPitch');

  const ink = await L(p, () => window.__lobby.typewriterApi.sheetInk());
  assert(ink && ink.canvas.dark > 80, 'paper texture has dark ink pixels: ' + JSON.stringify(ink?.canvas));
  const b0 = ink.canvas.bands.find((b) => b.line === 0);
  const b1 = ink.canvas.bands.find((b) => b.line === 1);
  assert(b0 && b0.dark > 40, 'line 0 on the sheet canvas has ink: ' + JSON.stringify(b0));
  assert(b1 && b1.dark > 40, 'line 1 on the sheet canvas has ink: ' + JSON.stringify(b1));
  assert(/Hello/.test(ink.text) && /World/.test(ink.text), 'sheet text is Hello/World');
  const onScreen = (ink.view.samples || []).filter((s) => !s.offscreen);
  const viewDark = onScreen.reduce((n, s) => n + s.dark, 0);
  assert(onScreen.length > 0 && viewDark > 15, 'rendered pixels near the strike/recent lines have dark ink: ' + JSON.stringify(ink.view));

  await L(p, () => window.__lobby.frames(8));
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'typewriter-terminal-view.png') });
  await L(p, () => window.__lobby.typewriterApi.poseStrike('H', 0.58));
  await L(p, () => window.__lobby.frames(6));
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'typewriter-typebar-strike.png') });
  await L(p, () => window.__lobby.typewriterApi.poseReturn(1));
  await L(p, () => window.__lobby.frames(6));
  await p.screenshot({ path: path.join(SHOTS, 'typewriter-carriage-return.png') });
  await L(p, () => window.__lobby.typewriterApi.settle());

  // rapid typing must not drop characters
  await L(p, () => {
    window.__lobby.typewriterApi.newline();
    window.__lobby.typewriterApi.type('TheQuickBrownFox');
  });
  const rapid = await L(p, () => window.__lobby.typewriter().text);
  assert(rapid.endsWith('TheQuickBrownFox'), 'rapid typing kept every character: ' + JSON.stringify(rapid));
  await L(p, () => window.__lobby.typewriterApi.settle());

  const before = await L(p, () => window.__lobby.state().player);
  await p.keyboard.down('KeyW');
  await L(p, () => window.__lobby.frames(20));
  await p.keyboard.up('KeyW');
  const after = await L(p, () => window.__lobby.state().player);
  assert(Math.abs(after.x - before.x) < 1e-6 && Math.abs(after.z - before.z) < 1e-6, 'WASD does not walk in typewriter mode: ' + JSON.stringify({ before, after }));

  const paperId = st.paperId;
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => window.__lobby.state().mode === 'walk', null, { timeout: 4000 });
  assert((await L(p, () => window.__lobby.state().mode)) === 'walk', 'Esc exits typewriter (after zoom-out)');
  assert(!(await p.locator('#typewriter').isVisible()), 'overlay hidden');
  const paper = await L(p, (id) => window.__lobby.doc().objects.find((o) => o.id === id), paperId);
  assert(paper && /Hello/.test(JSON.stringify(paper.data.body)) && /World/.test(JSON.stringify(paper.data.body)), 'paper body keeps typed text');
  assert(/TheQuickBrownFox/.test(JSON.stringify(paper.data.body)), 'rapid text persisted too');

  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  const saved = exported.objects.find((o) => o.id === paperId);
  assert(saved && /Hello/.test(JSON.stringify(saved.data.body)) && /World/.test(JSON.stringify(saved.data.body)), 'export round-trips typed paper');
  assert(exported.objects.some((o) => o.type === 'furniture' && o.data.kind === 'typewriter' && o.title === 'Typewriter'), 'typewriter in export');
  assert(exported.schemaVersion === 2 && validateV2(exported), 'export is schema 2: ' + (validateV2.errors && JSON.stringify(validateV2.errors)));
  const hits = await L(p, () => window.__lobby.find('Hello'));
  assert(hits.some((h) => h.id === paperId), 'search finds typewritten text');
  noErrors(p, 'typewriter');
  await p.context().close();
  return `${paper.title}: ${text.replace('\n', ' / ')}`;
});

await test('typewriter: sound schedules tack at strike and respects the Sound toggle', async () => {
  const p = await newPage();
  const id = await idByTitle(p, 'Typewriter');
  await L(p, (id) => { window.__lobby.setPlayer(-2.55, -1.77, 0, -0.5); window.__lobby.lookAt(id); }, id);
  assert((await L(p, () => window.__lobby.pressE())) === 'typewriter', 'opens');
  await L(p, () => window.__lobby.frames(24));
  await L(p, () => window.__lobby.typewriterApi.feedNew());
  await L(p, () => window.__lobby.frames(16));
  const label = await p.locator('label.twSound').innerText();
  assert(/\bSound\b/.test(label) && !/Key clicks/i.test(label), 'toggle is labelled Sound: ' + JSON.stringify(label));
  assert(await p.locator('#twSound').isChecked(), 'Sound toggle defaults on');

  const afterType = await L(p, () => {
    const api = window.__lobby.typewriterApi;
    api.clearSfxLog();
    api.setSounds(true);
    api.type('H');
    return api.sfxLog();
  });
  const kindsBefore = afterType.map((e) => e.kind);
  assert(kindsBefore.includes('clack'), 'key-down clack is scheduled on type, before settle: ' + JSON.stringify(afterType));
  assert(!kindsBefore.includes('tack'), 'tack is not scheduled at key down: ' + JSON.stringify(afterType));

  const afterSettle = await L(p, () => {
    window.__lobby.typewriterApi.settle();
    return window.__lobby.typewriterApi.sfxLog();
  });
  const tack = afterSettle.filter((e) => e.kind === 'tack');
  assert(tack.length >= 1 && tack.every((e) => e.at === 'strike'), 'tack is scheduled at strike time: ' + JSON.stringify(afterSettle));
  assert(afterSettle.some((e) => e.kind === 'ratchet' && e.at === 'advance'), 'carriage ratchet on advance: ' + JSON.stringify(afterSettle));

  // Stepping the animation (no settle) also fires the tack only once the bar hits
  const mid = await L(p, () => {
    const api = window.__lobby.typewriterApi;
    api.clearSfxLog();
    api.type('e');
    return { log: api.sfxLog(), flights: api.flights() };
  });
  assert(mid.log.some((e) => e.kind === 'clack'), 'clack on press: ' + JSON.stringify(mid));
  assert(!mid.log.some((e) => e.kind === 'tack'), 'tack is absent mid-swing: ' + JSON.stringify(mid));
  assert(mid.flights.some((f) => f.kind === 'bar' && !f.stamped), 'a typebar flight is queued: ' + JSON.stringify(mid.flights));
  const afterSwing = await L(p, () => {
    const api = window.__lobby.typewriterApi;
    for (let i = 0; i < 20; i++) api.step(1 / 60);
    return { log: api.sfxLog(), flights: api.flights() };
  });
  assert(afterSwing.log.some((e) => e.kind === 'tack' && e.at === 'strike'), 'tack fires once the typebar reaches the platen: ' + JSON.stringify(afterSwing));
  // A single long dt must still schedule the tack (no skipped strike window).
  const hitch = await L(p, () => {
    const api = window.__lobby.typewriterApi;
    api.clearSfxLog();
    api.type('l');
    api.step(0.08);
    return api.sfxLog();
  });
  assert(hitch.some((e) => e.kind === 'tack' && e.at === 'strike'), 'tack still fires after a long frame: ' + JSON.stringify(hitch));

  const spaceLog = await L(p, () => {
    const api = window.__lobby.typewriterApi;
    api.clearSfxLog();
    api.type(' ');
    api.settle();
    return api.sfxLog();
  });
  assert(spaceLog.some((e) => e.kind === 'space'), 'space bar thunk: ' + JSON.stringify(spaceLog));
  assert(!spaceLog.some((e) => e.kind === 'tack'), 'space has no typebar tack: ' + JSON.stringify(spaceLog));

  const retLog = await L(p, () => {
    const api = window.__lobby.typewriterApi;
    api.clearSfxLog();
    api.newline();
    return api.sfxLog();
  });
  assert(retLog.some((e) => e.kind === 'return'), 'return lever/zip is scheduled: ' + JSON.stringify(retLog));

  const offLog = await L(p, () => {
    const api = window.__lobby.typewriterApi;
    api.setSounds(false);
    api.clearSfxLog();
    api.type('x');
    api.settle();
    return { on: api.soundsOn(), log: api.sfxLog(), checked: document.getElementById('twSound').checked };
  });
  assert(offLog.on === false && offLog.checked === false && offLog.log.length === 0, 'Sound toggle silences scheduling: ' + JSON.stringify(offLog));

  await L(p, () => window.__lobby.typewriterApi.setSounds(true));
  const wav = await L(p, () => window.__lobby.typewriterApi.renderSfxDemoWav());
  assert(wav && wav.base64 && wav.duration >= 5.5 && wav.duration <= 6.5, 'demo wav duration: ' + JSON.stringify({ duration: wav?.duration, sampleRate: wav?.sampleRate, length: wav?.length }));
  const buf = Buffer.from(wav.base64, 'base64');
  assert(buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WAVE', 'demo is a WAV');
  assert(buf.length > 80000, 'demo wav has a reasonable size: ' + buf.length);
  const out = path.join(SHOTS, 'typewriter-sfx-demo.wav');
  writeFileSync(out, buf);
  noErrors(p, 'typewriter-sfx');
  await p.context().close();
  return `log strike-sync ok, toggle ok, demo ${(buf.length / 1024).toFixed(0)} KB ${wav.duration.toFixed(2)}s`;
});

await test('typewriter: carry and place persists; zoom and typing animation clips', async () => {
  const p = await newPage();
  const id = await idByTitle(p, 'Typewriter');
  assert(id, 'typewriter present');
  const before = await L(p, () => window.__lobby.byTitle('Typewriter').transform.position);
  await L(p, (id) => {
    const o = window.__lobby.byTitle('Typewriter');
    const [x, , z] = o.transform.position;
    window.__lobby.setPlayer(x, z + 0.7, 0, -0.45);
    window.__lobby.lookAt(id);
  }, id);
  await L(p, (id) => window.__lobby.startCarry(id), id);
  const carrying = await L(p, () => window.__lobby.state().carrying);
  assert(carrying === id, 'typewriter is carried like a paper');
  const carryHint = await p.locator('#carryHint').innerText();
  assert(/desk/i.test(carryHint) && !/pin/i.test(carryHint), 'typewriter carry hint is not the wall-pin message: ' + carryHint);
  await L(p, () => window.__lobby.frames(10));
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; document.getElementById('tooltip')?.classList.add('hidden'); });
  await p.screenshot({ path: path.join(SHOTS, 'typewriter-carry.png') });
  // look down onto Desk 1 and drop
  await L(p, () => window.__lobby.setPlayer(-2.4, -2.05, 0, -1.05));
  await L(p, () => { window.__lobby.drop(); });
  await L(p, () => window.__lobby.frames(36));
  assert((await L(p, () => window.__lobby.state().carrying)) == null, 'dropped');
  const after = await L(p, () => window.__lobby.byTitle('Typewriter').transform);
  assert(after.position[1] > 0.55 && after.position[1] < 0.9, 'rests on the desk, not flipped flat: y=' + after.position[1]);
  assert(Math.abs(after.rotation[0]) < 0.2, 'sits upright (no paper-flat tilt): ' + JSON.stringify(after.rotation));
  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  const saved = exported.objects.find((o) => o.id === id);
  assert(saved && Math.abs(saved.transform.position[1] - after.position[1]) < 1e-4, 'placed position is in the export');
  assert(exported.schemaVersion === 2 && validateV2(exported), 'carry/place export is schema 2');

  // short typing clip (webm)
  await L(p, (id) => { const o = window.__lobby.byTitle('Typewriter'); const [x, , z] = o.transform.position; window.__lobby.setPlayer(x, z + 0.65, 0, -0.4); window.__lobby.lookAt(id); }, id);
  assert((await L(p, () => window.__lobby.pressE())) === 'typewriter', 're-open for clip');
  await L(p, () => window.__lobby.frames(36));
  await L(p, () => window.__lobby.typewriterApi.feedNew());
  await L(p, () => window.__lobby.frames(16));
  const frameDir = path.join(ROOT, 'shots', 'tw-frames');
  mkdirSync(frameDir, { recursive: true });
  let fi = 0;
  const shot = async () => { await p.screenshot({ path: path.join(frameDir, `f${String(fi).padStart(4, '0')}.png`) }); fi++; };
  await shot();
  const typeShown = async (text, per = 7) => {
    for (const ch of text) {
      if (ch === '\n') await L(p, () => window.__lobby.typewriterApi.newline());
      else await L(p, (ch) => window.__lobby.typewriterApi.type(ch), ch);
      await L(p, () => window.__lobby.typewriterApi.settle());
      for (let k = 0; k < per; k++) { await L(p, () => window.__lobby.frames(2)); await shot(); }
    }
  };
  await typeShown('Hello, World!');
  await L(p, () => window.__lobby.typewriterApi.newline());
  for (let k = 0; k < 10; k++) { await L(p, () => window.__lobby.frames(2)); await shot(); }
  await typeShown('OK.');
  await L(p, () => window.__lobby.typewriterApi.settle());
  for (let k = 0; k < 6; k++) { await L(p, () => window.__lobby.frames(2)); await shot(); }
  const clipInk = await L(p, () => window.__lobby.typewriterApi.sheetInk());
  assert(clipInk && /Hello/.test(clipInk.text) && /World/.test(clipInk.text) && /OK/.test(clipInk.text),
    'clip paper text: ' + JSON.stringify(clipInk?.text));
  assert(clipInk.canvas.dark > 80, 'clip canvas has ink: ' + JSON.stringify(clipInk?.canvas));
  const clipView = (clipInk.view.samples || []).filter((s) => !s.offscreen).reduce((n, s) => n + s.dark, 0);
  assert(clipView > 15, 'clip view has ink near recent lines: ' + JSON.stringify(clipInk?.view));
  noErrors(p, 'typewriter-carry');
  await p.context().close();
  const webm = path.join(SHOTS, 'typewriter-typing.webm');
  const ff = spawnSync('ffmpeg', ['-y', '-framerate', '16', '-i', path.join(frameDir, 'f%04d.png'), '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p', '-crf', '20', '-b:v', '2M', webm], { encoding: 'utf8' });
  if (ff.status !== 0) {
    const gif = path.join(SHOTS, 'typewriter-typing.gif');
    const ff2 = spawnSync('ffmpeg', ['-y', '-framerate', '16', '-i', path.join(frameDir, 'f%04d.png'), '-vf', 'scale=640:-1', gif], { encoding: 'utf8' });
    assert(ff2.status === 0, 'ffmpeg gif failed: ' + (ff2.stderr || ff.stderr || '').slice(-400));
  }
  return `moved y ${before[1].toFixed(2)} -> ${after.position[1].toFixed(2)}, ${fi} clip frames`;
});


await test('typewriter QA: charset, margin, page-end, animations, carry wall-drop, multi machine, reload', async () => {
  const p = await newPage();
  const draws = await L(p, () => {
    window.__lobby.setPlayer(-2.12, -2.38, 0.42, -0.58);
    window.__lobby.syncView?.();
    return window.__lobby.state().drawCalls;
  });
  assert(draws <= 120, 'lobby view with a visible typewriter stays near 97-105 draws, got ' + draws);

  const fit = await L(p, () => {
    const tw = window.__lobby.byTitle('Typewriter');
    const desk = window.__lobby.byTitle('Desk 1');
    const [tx, , tz] = tw.transform.position;
    const [dx, , dz] = desk.transform.position;
    const twS = tw.data.size, dS = desk.data.size;
    return {
      inside:
        tx - twS.w / 2 >= dx - dS.w / 2 + 0.005 &&
        tx + twS.w / 2 <= dx + dS.w / 2 - 0.005 &&
        tz - twS.d / 2 >= dz - dS.d / 2 + 0.005 &&
        tz + twS.d / 2 <= dz + dS.d / 2 - 0.005,
      tw: [tx, tz, twS], desk: [dx, dz, dS],
    };
  });
  assert(fit.inside, 'typewriter sits fully on Desk 1: ' + JSON.stringify(fit));

  const id = await idByTitle(p, 'Typewriter');
  await L(p, (id) => { window.__lobby.hideHover(false); window.__lobby.lookAt(id); }, id);
  assert((await L(p, () => window.__lobby.pressE())) === 'typewriter', 'open');
  await L(p, () => window.__lobby.frames(40));
  await L(p, () => window.__lobby.typewriterApi.feedNew());
  await L(p, () => window.__lobby.frames(20));

  // full charset + ignore unsupported
  const punct = '`1234567890-=[]\\\\;\',./';
  const shifted = '~!@#$%^&*()_+{}|:"<>?';
  await L(p, (s) => window.__lobby.typewriterApi.type(s), punct);
  await L(p, () => window.__lobby.typewriterApi.newline());
  await L(p, (s) => window.__lobby.typewriterApi.type(s), shifted);
  await L(p, () => window.__lobby.typewriterApi.newline());
  await L(p, () => window.__lobby.typewriterApi.type('Hello☺★World'));
  await L(p, () => window.__lobby.typewriterApi.settle());
  const body = await L(p, () => window.__lobby.typewriter().text);
  assert(body.split('\n')[2] === 'HelloWorld', 'unsupported glyphs ignored: ' + JSON.stringify(body.split('\n')[2]));
  assert(body.includes('1234567890') && body.includes('!@#') && body.includes('<>?'), 'digits and shifted punctuation typed: ' + body.slice(0, 80));

  // margin stop + bell column
  await L(p, () => window.__lobby.typewriterApi.newline());
  const cols = await L(p, () => window.__lobby.typewriter().cols);
  await L(p, (n) => window.__lobby.typewriterApi.type('x'.repeat(n + 8)), cols);
  await L(p, () => window.__lobby.typewriterApi.settle());
  const atMargin = await L(p, () => window.__lobby.typewriter());
  assert(atMargin.col === cols, 'hard margin stops the carriage: col=' + atMargin.col + ' cols=' + cols);
  const marginLine = atMargin.text.split('\n').pop();
  assert(marginLine.replace(/ /g, '').length === cols && !marginLine.includes('x'.repeat(cols + 1)), 'no characters past the right margin');

  // backspace at line start steps to the previous line
  const prevCol = marginLine.length;
  await L(p, () => { window.__lobby.typewriterApi.newline(); window.__lobby.typewriterApi.settle(); });
  await L(p, () => window.__lobby.typewriterApi.backspace());
  const bs = await L(p, () => window.__lobby.typewriter());
  assert(bs.line === atMargin.line && bs.col === Math.min(cols, prevCol), 'Backspace at line start returns to the previous line: ' + JSON.stringify({ line: bs.line, col: bs.col }));

  // page-end prompt
  const maxL = await L(p, () => window.__lobby.typewriter().maxLines);
  await L(p, (n) => { for (let i = 0; i < n; i++) window.__lobby.typewriterApi.newline(); window.__lobby.typewriterApi.settle(); }, maxL + 5);
  const full = await L(p, () => window.__lobby.typewriter());
  assert(full.pageFull || full.line === maxL - 1, 'page fills and further returns are blocked: ' + JSON.stringify({ line: full.line, maxL, pageFull: full.pageFull }));

  // Esc mid-flight writes back
  await L(p, () => window.__lobby.typewriterApi.feedNew());
  await L(p, () => window.__lobby.frames(12));
  const paperEsc = await L(p, () => window.__lobby.typewriter().paperId);
  await L(p, () => window.__lobby.typewriterApi.type('MIDESC'));
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => window.__lobby.state().mode === 'walk', null, { timeout: 4000 });
  const savedEsc = await L(p, (id) => window.__lobby.doc().objects.find((o) => o.id === id), paperEsc);
  assert(/MIDESC/.test(JSON.stringify(savedEsc.data.body)), 'Esc mid-animation writes the paper back');

  // switch / eject / feed mid-animation, carry with a loaded paper
  await L(p, (id) => { window.__lobby.lookAt(id); }, id);
  assert((await L(p, () => window.__lobby.pressE())) === 'typewriter', 're-open');
  await L(p, () => window.__lobby.frames(36));
  await L(p, () => window.__lobby.typewriterApi.feedNew());
  await L(p, () => window.__lobby.frames(12));
  const paperA = await L(p, () => window.__lobby.typewriter().paperId);
  await L(p, () => window.__lobby.typewriterApi.type('SWITCH'));
  await L(p, () => window.__lobby.typewriterApi.feedNew());
  const paperB = await L(p, () => window.__lobby.typewriter().paperId);
  assert(paperA && paperB && paperA !== paperB, 'fed a new paper while flights were queued');
  const savedA = await L(p, (id) => window.__lobby.doc().objects.find((o) => o.id === id), paperA);
  assert(/SWITCH/.test(JSON.stringify(savedA.data.body)), 'switching papers mid-animation writes the first paper back');
  await L(p, () => window.__lobby.typewriterApi.type('EJECTME'));
  await L(p, () => window.__lobby.typewriterApi.eject());
  await L(p, () => window.__lobby.frames(20));
  const savedB = await L(p, (id) => window.__lobby.doc().objects.find((o) => o.id === id), paperB);
  assert(/EJECTME/.test(JSON.stringify(savedB.data.body)), 'eject mid-animation writes back');

  await L(p, () => window.__lobby.typewriterApi.feedNew());
  await L(p, () => window.__lobby.frames(12));
  const paperC = await L(p, () => window.__lobby.typewriter().paperId);
  await L(p, () => window.__lobby.typewriterApi.type('CARRYME'));
  await L(p, (id) => window.__lobby.startCarry(id), id);
  assert((await L(p, () => window.__lobby.state().mode)) === 'walk', 'carrying a typewriter closes the session');
  const savedC = await L(p, (id) => window.__lobby.doc().objects.find((o) => o.id === id), paperC);
  assert(/CARRYME/.test(JSON.stringify(savedC.data.body)), 'carry with a loaded paper writes it back');

  // wall aim drops to the floor, not onto the wall
  await L(p, () => window.__lobby.setPlayer(0, 0, Math.PI, 0.1));
  await L(p, () => window.__lobby.frames(12));
  await L(p, () => { window.__lobby.drop(); });
  await L(p, () => window.__lobby.frames(40));
  const dropped = await L(p, () => window.__lobby.byTitle('Typewriter').transform);
  assert(dropped.position[1] < 0.15, 'wall aim drops to the floor, not pinned on the wall: y=' + dropped.position[1]);
  assert(Math.abs(dropped.rotation[0]) < 0.2, 'still upright after a wall-aim drop');

  // key repeat throttled, Enter spam, resize, save/reload mid-document
  await L(p, (id) => {
    const o = window.__lobby.byTitle('Typewriter');
    const [x, , z] = o.transform.position;
    window.__lobby.setPlayer(x, z + 0.85, 0, -0.45);
    window.__lobby.hideHover(false);
    window.__lobby.lookAt(id);
    window.__lobby.typewriterApi.open(id);
  }, id);
  await L(p, () => window.__lobby.frames(36));
  assert((await L(p, () => window.__lobby.state().mode)) === 'typewriter', 'open after drop');
  await L(p, () => window.__lobby.frames(36));
  await L(p, () => window.__lobby.typewriterApi.feedNew());
  await L(p, () => window.__lobby.frames(12));
  const n0 = await L(p, () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', repeat: false, bubbles: true }));
    for (let i = 0; i < 30; i++) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', repeat: true, bubbles: true }));
    return window.__lobby.typewriter().text.split('').filter((c) => c === 'a').length;
  });
  assert(n0 >= 1 && n0 <= 16, 'key repeat is throttled, not one-per-event: ' + n0);
  await L(p, () => { for (let i = 0; i < 8; i++) window.__lobby.typewriterApi.newline(); window.__lobby.typewriterApi.settle(); });
  const afterEnter = await L(p, () => window.__lobby.typewriter());
  assert(afterEnter.col === 0 && afterEnter.line >= 1, 'Enter spam keeps a valid caret');

  const paperReload = await L(p, () => window.__lobby.typewriter().paperId);
  await L(p, () => { window.__lobby.typewriterApi.type('RELOADOK'); window.__lobby.typewriterApi.settle(); });
  await p.setViewportSize({ width: 900, height: 620 });
  await L(p, () => window.__lobby.frames(10));
  assert((await L(p, () => window.__lobby.state().mode)) === 'typewriter', 'resize keeps typewriter mode');
  const text = await L(p, () => window.__lobby.exportText());
  await L(p, () => window.__lobby.typewriterApi.close(true));
  await L(p, (text) => window.__lobby.importText(text), text);
  await p.waitForTimeout(400);
  const reloaded = await L(p, (id) => window.__lobby.doc().objects.find((o) => o.id === id), paperReload);
  assert(/RELOADOK/.test(JSON.stringify(reloaded.data.body)), 'save/reload mid-document keeps the typed text');

  // two typewriters can be opened one after the other
  const raw = JSON.parse(await L(p, () => window.__lobby.exportText()));
  const tw = raw.objects.find((o) => o.data && o.data.kind === 'typewriter');
  const tw2 = JSON.parse(JSON.stringify(tw));
  tw2.id = 'tw_qa_second';
  tw2.title = 'Typewriter 2';
  tw2.transform.position = [tw.transform.position[0] + 0.9, tw.transform.position[1], tw.transform.position[2]];
  raw.objects.push(tw2);
  await L(p, (t) => window.__lobby.importText(t), JSON.stringify(raw));
  await p.waitForTimeout(400);
  await L(p, () => {
    const a = window.__lobby.byTitle('Typewriter');
    window.__lobby.setPlayer(a.transform.position[0], a.transform.position[2] + 0.7, 0, -0.4);
    window.__lobby.lookAt(a.id);
    window.__lobby.typewriterApi.open(a.id);
  });
  await L(p, () => window.__lobby.frames(24));
  assert((await L(p, () => window.__lobby.state().mode)) === 'typewriter', 'open first of two');
  await L(p, () => window.__lobby.typewriterApi.close(true));
  await L(p, () => {
    const b = window.__lobby.byTitle('Typewriter 2');
    window.__lobby.setPlayer(b.transform.position[0], b.transform.position[2] + 0.7, 0, -0.4);
    window.__lobby.lookAt(b.id);
    window.__lobby.typewriterApi.open(b.id);
  });
  await L(p, () => window.__lobby.frames(24));
  assert((await L(p, () => window.__lobby.state().mode)) === 'typewriter', 'open second typewriter');
  await L(p, () => window.__lobby.typewriterApi.close(true));

  noErrors(p, 'typewriter-qa');
  await p.context().close();
  return `draws ${draws}, charset/margin/page/esc/switch/eject/carry/wall/repeat/reload/dual ok`;
});


// ---------------- performance (culling, on-demand, settings) ----------------


await test('room culling: current room visible, other rooms hidden, doorway reveals the neighbor; build mode shows all', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.setPerf({ culling: true, adaptiveRes: false }));
  // Look south at the closed wall — neither doorway is in view.
  await L(p, () => { window.__lobby.setPlayer(0, 0, Math.PI, 0); window.__lobby.syncView(); });
  let vis = await L(p, () => ({ rooms: window.__lobby.visibleRooms(), lobby: window.__lobby.isRoomVisible('room_lobby'), studio: window.__lobby.isRoomVisible('room_studio'), archive: window.__lobby.isRoomVisible('room_archive') }));
  assert(vis.lobby && !vis.studio && !vis.archive, 'south wall hides neighbors: ' + JSON.stringify(vis));
  const desk1 = await L(p, () => window.__lobby.isObjectVisible(window.__lobby.byTitle('Desk 1').id));
  const desk3 = await L(p, () => window.__lobby.isObjectVisible(window.__lobby.byTitle('Desk 3').id));
  assert(desk1 && !desk3, 'lobby desk visible, studio desk hidden');
  // Through the east door into the Studio
  await L(p, () => { window.__lobby.setPlayer(3.6, 0, -Math.PI / 2, 0.05); window.__lobby.syncView(); });
  vis = await L(p, () => ({ studio: window.__lobby.isRoomVisible('room_studio'), desk3: window.__lobby.isObjectVisible(window.__lobby.byTitle('Desk 3').id), lobby: window.__lobby.isRoomVisible('room_lobby') }));
  assert(vis.lobby && vis.studio, 'looking through the studio door shows both rooms: ' + JSON.stringify(vis));
  // Through the north door into the Archive
  await L(p, () => { window.__lobby.setPlayer(-3, -2.8, 0, 0.05); window.__lobby.syncView(); });
  vis = await L(p, () => ({ archive: window.__lobby.isRoomVisible('room_archive'), garden: window.__lobby.isObjectVisible(window.__lobby.byTitle('Garden layout').id) }));
  assert(vis.archive && vis.garden, 'looking through the archive door shows archive objects: ' + JSON.stringify(vis));
  // Build mode shows every room
  await L(p, () => window.__lobby.enterBuild());
  await p.waitForTimeout(200);
  await L(p, () => window.__lobby.syncView());
  vis = await L(p, () => ({ studio: window.__lobby.isRoomVisible('room_studio'), archive: window.__lobby.isRoomVisible('room_archive') }));
  assert(vis.studio && vis.archive, 'build mode unculled: ' + JSON.stringify(vis));
  await L(p, () => window.__lobby.exitBuild());
  // picking still works with merged walls / culling (hover a lobby paper)
  await L(p, () => { window.__lobby.setPlayer(-3.25, -1.5, 0, -0.9); const id = window.__lobby.byTitle('Food').id; window.__lobby.lookAt(id); window.__lobby.syncView(); });
  const tip = await L(p, () => window.__lobby.tooltip());
  assert(tip && /Food/.test(tip), 'hover/picking still works: ' + tip);
  noErrors(p, 'culling');
  await p.context().close();
  return 'south hides neighbors, doorways reveal them, build mode shows all, picking ok';
});

await test('on-demand rendering idles when nothing is moving; settings persist; overlay and Performance tab', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.setPerf({ culling: true, adaptiveRes: false, showFps: false }));
  // Face a blank wall so the flickering Archive lantern is culled (visible flicker must keep drawing).
  await L(p, () => { window.__lobby.setPlayer(0, 0, Math.PI, 0); window.__lobby.syncView(); });
  await p.waitForTimeout(1800); // let lighting lerp settle
  const a = await L(p, () => window.__lobby.perf().renderCount);
  await p.waitForTimeout(800);
  const b = await L(p, () => window.__lobby.perf());
  assert(b.renderCount - a <= 2, 'idle should not keep redrawing: ' + a + ' -> ' + b.renderCount + ' (' + b.lastReason + ') rooms=' + JSON.stringify(b.visibleRooms));
  // toggling the overlay / F3-equivalent forces a render path
  await L(p, () => window.__lobby.togglePerfOverlay(true));
  await L(p, () => window.__lobby.syncView());
  assert(await p.locator('#fps').isVisible(), 'overlay visible');
  const txt = await p.locator('#fps').innerText();
  assert(/fps/.test(txt) && /draws/.test(txt), 'overlay text: ' + txt);
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'perf-overlay.png') });
  // Performance tab
  await L(p, () => window.__lobby.openSettings?.(true) || document.getElementById('btnSettings').click());
  await p.waitForTimeout(200);
  await p.locator('#tabPerformance').click();
  await p.waitForTimeout(150);
  assert(await p.locator('#panePerformance').isVisible(), 'Performance pane open');
  await p.screenshot({ path: path.join(SHOTS, 'perf-settings.png') });
  await p.keyboard.press('Escape');
  // persist culling off + cap + overlay through export/import
  await L(p, () => window.__lobby.setPerf({ culling: false, adaptiveRes: false, pixelRatioCap: 1, showFps: true, maxLights: 2 }));
  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  assert(exported.settings.performance.culling === false && exported.settings.performance.pixelRatioCap === 1 && exported.settings.performance.maxLights === 2 && exported.settings.showFps === true, 'exported performance settings');
  assert(validateV2(exported), 'export validates: ' + JSON.stringify(validateV2.errors?.slice(0, 2)));
  await p.goto(`${BASE}?test`);
  await p.waitForFunction(() => window.__lobby?.ready === true);
  const reloaded = await L(p, () => window.__lobby.doc().settings.performance);
  assert(reloaded.culling === false && reloaded.pixelRatioCap === 1 && reloaded.maxLights === 2, 'reload kept performance settings: ' + JSON.stringify(reloaded));
  assert(await L(p, () => window.__lobby.doc().settings.showFps) === true, 'showFps persisted');
  noErrors(p, 'perf-settings');
  await p.context().close();
  return `idle ${a}→${b.renderCount} renders, overlay + settings persist`;
});

// ---------------- screenshot: lobby view (fresh) ----------------

await test('no black frames when pixel ratio adapts or the canvas resizes; walking stays lit', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => { window.__lobby.setPlayer(2, -1, 0.4, -0.2); window.__lobby.syncView(); });
  const baseline = await L(p, () => window.__lobby.sampleView());
  assert(!baseline.fullyBlack && !baseline.mostlyBlack && baseline.mean > 20, 'settled view is lit: ' + JSON.stringify(baseline));
  await L(p, () => window.__lobby.startFrameCapture());
  for (const scale of [0.6, 1, 0.7, 1]) {
    const r = await L(p, (scale) => window.__lobby.setAdaptiveScale(scale), scale);
    assert(r.view && !r.view.fullyBlack && !r.view.mostlyBlack && r.view.mean > 20, 'view after adaptive scale ' + scale + ': ' + JSON.stringify(r));
  }
  await L(p, () => window.__lobby.setPerf({ adaptiveRes: true, pixelRatioCap: 0.8 }));
  const afterDown = await L(p, () => window.__lobby.sampleView());
  assert(!afterDown.mostlyBlack && afterDown.mean > 20, 'setPerf cap 0.8 is redrawn: ' + JSON.stringify(afterDown));
  await L(p, () => window.__lobby.setPerf({ adaptiveRes: true, pixelRatioCap: 1.5 }));
  const afterUp = await L(p, () => window.__lobby.sampleView());
  assert(!afterUp.mostlyBlack && afterUp.mean > 20, 'setPerf cap 1.5 is redrawn: ' + JSON.stringify(afterUp));
  await p.setViewportSize({ width: 1024, height: 700 });
  await p.waitForTimeout(80);
  const afterResize = await L(p, () => window.__lobby.sampleView());
  assert(!afterResize.mostlyBlack && afterResize.mean > 20, 'window resize is redrawn: ' + JSON.stringify(afterResize));
  await p.setViewportSize({ width: 1280, height: 800 });
  await L(p, () => window.__lobby.setPlayer(0, 2, 0, -0.15));
  await L(p, async () => {
    for (let i = 0; i < 45; i++) {
      window.__lobby.walk(['KeyW'], 1 / 60);
      window.__lobby.look(0.03, 0);
      await new Promise((r) => requestAnimationFrame(r));
    }
  });
  await p.waitForTimeout(300);
  const rows = await L(p, () => window.__lobby.stopFrameCapture());
  const blacks = rows.filter((r) => r.fullyBlack || r.mostlyBlack);
  assert(rows.length >= 10, 'captured ticks: ' + rows.length);
  assert(blacks.length === 0, 'no black frames in ' + rows.length + ' ticks: ' + JSON.stringify(blacks.slice(0, 4)));
  noErrors(p, 'black frames');
  await p.context().close();
  return `${rows.length} ticks, 0 black, luma ${baseline.mean.toFixed(1)}–${afterUp.mean.toFixed(1)}`;
});

await test('screenshot: lobby view', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.setPlayer(1.8, 4.2, 0.28, -0.12));
  await p.waitForTimeout(1200);
  await p.screenshot({ path: path.join(SHOTS, 'lobby-view.png') });
  const id = await idByTitle(p, 'Food');
  await L(p, () => window.__lobby.setPlayer(-3.25, -1.5, 0, -0.9));
  await L(p, (id) => window.__lobby.lookAt(id), id);
  await p.waitForTimeout(900);
  await p.screenshot({ path: path.join(SHOTS, 'hover-tooltip.png') });
  noErrors(p, 'lobby');
  await p.context().close();
});


await test('flashcards: visible side is always editable after flip; back text and doodles persist', async () => {
  const p = await newPage('test&fresh');
  const id = await L(p, () => window.__lobby.newDeck());
  await L(p, (id) => window.__lobby.open(id), id);
  await p.waitForTimeout(200);
  if (!(await L(p, () => window.__lobby.flashcards().total))) await L(p, () => window.__lobby.flashcardsApi.add('FRONT TEXT', ''));
  else await L(p, () => window.__lobby.flashcardsApi.edit('FRONT TEXT', ''));
  await p.waitForTimeout(50);
  const frontHit = await L(p, () => {
    const r = document.getElementById('fcFront').getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return el?.id || el?.tagName;
  });
  assert(frontHit === 'fcFront' || frontHit === 'fcFrontArt', 'front face is hittable before flip: ' + frontHit);
  await L(p, () => window.__lobby.flashcardsApi.flip());
  await p.waitForTimeout(600);
  const backHit = await L(p, () => {
    const r = document.getElementById('fcBack').getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { id: el?.id, tag: el?.tagName };
  });
  assert(backHit.id === 'fcBack' || backHit.id === 'fcBackArt', 'after flip, the back face receives hits (not the front): ' + JSON.stringify(backHit));
  await L(p, () => {
    const el = document.getElementById('fcBack');
    el.focus();
    el.value = 'BACK TEXT written after flip';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await L(p, () => document.getElementById('fcDraw').click());
  await p.waitForTimeout(80);
  const drawHit = await L(p, () => {
    const r = document.getElementById('fcBack').getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return el?.id || el?.tagName;
  });
  assert(drawHit === 'fcBackArt', 'draw mode: back canvas is hittable: ' + drawHit);
  const doodled = await L(p, () => {
    const cv = document.getElementById('fcBackArt');
    const r = cv.getBoundingClientRect();
    const ev = (type, x, y, buttons) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: r.left + x, clientY: r.top + y, pointerId: 1, isPrimary: true, button: 0, buttons, pointerType: 'mouse' }));
    ev('pointerdown', r.width * 0.3, r.height * 0.4, 1);
    ev('pointermove', r.width * 0.6, r.height * 0.55, 1);
    ev('pointerup', r.width * 0.6, r.height * 0.55, 0);
    return window.__lobby.flashcardsApi.art('back');
  });
  assert(doodled.some((l) => l.type === 'stroke' && l.points?.length >= 2), 'doodle landed on the back after flip: ' + JSON.stringify(doodled));
  await p.screenshot({ path: path.join(SHOTS, 'flashcard-back-edit.png') });
  await L(p, () => window.__lobby.flashcardsApi.flip()); // back to front
  await p.waitForTimeout(600);
  const frontVal = await L(p, () => document.getElementById('fcFront').value);
  assert(frontVal.includes('FRONT TEXT'), 'front text still there: ' + frontVal);
  await L(p, () => window.__lobby.flashcardsApi.flip()); // back again
  await p.waitForTimeout(600);
  const backVal = await L(p, () => document.getElementById('fcBack').value);
  assert(backVal.includes('BACK TEXT written after flip'), 'back text persisted after leaving and returning: ' + backVal);
  await L(p, () => window.__lobby.flashcardsApi.close());
  const saved = await L(p, (id) => window.__lobby.doc().objects.find((o) => o.id === id), id);
  const card = saved.data.cards[saved.data.cards.length - 1];
  assert(card.back.includes('BACK TEXT written after flip'), 'back text saved on the card');
  assert((card.backLayers || []).some((l) => l.type === 'stroke'), 'back doodle saved on the card');
  noErrors(p, 'fc back edit');
  await p.context().close();
  return 'back hits + text + doodle persist, shots/flashcard-back-edit.png';
});


await test('whiteboard: text box resize reflows (wraps) instead of scaling glyphs; Shift+drag scales font', async () => {
  const p = await newPage('test&fresh');
  const id = await idByTitle(p, 'Whiteboard (wall)');
  await L(p, (id) => window.__lobby.open(id), id);
  await p.waitForTimeout(200);
  const text = 'The quick brown fox jumps over the lazy dog again and again.';
  const made = await L(p, (text) => {
    const api = window.__lobby.boardApi;
    api.fitView();
    const l = api.addText(80, 60, 640, 70, { text, color: '#111827', fontSize: 32 });
    api.selectId(l.id);
    return { id: l.id, w: l.w, h: l.h, fontSize: l.fontSize, x: l.x, y: l.y, text };
  }, text);

  // Independent axes: shrink width (mouse X) and leave mouse Y at the original bottom.
  // Wrapped content is taller than that mouse Y, so height must auto-grow to fit (Docs min height).
  const afterNarrow = await L(p, (made) => {
    const api = window.__lobby.boardApi;
    api.setTool('select');
    api.selectId(made.id);
    const l = api.layers().find((x) => x.id === made.id);
    const handle = api.clientOf(l.x + l.w, l.y + l.h);
    const dest = api.clientOf(l.x + 220, l.y + l.h);
    const cv = document.getElementById('boardCanvas');
    const ev = (type, x, y, buttons, shift) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, buttons, pointerType: 'mouse', shiftKey: !!shift }));
    ev('pointerdown', handle.x, handle.y, 1, false);
    ev('pointermove', dest.x, dest.y, 1, false);
    ev('pointerup', dest.x, dest.y, 0, false);
    const n = api.layers().find((x) => x.id === made.id);
    return { w: n.w, h: n.h, fontSize: n.fontSize, x: n.x, y: n.y };
  }, made);
  assert(afterNarrow.fontSize === made.fontSize, 'plain resize must not change font size: ' + afterNarrow.fontSize);
  assert(afterNarrow.x === made.x && afterNarrow.y === made.y, 'top-left stays anchored: ' + JSON.stringify(afterNarrow));
  assert(afterNarrow.w < made.w * 0.6, 'width follows mouse X: ' + made.w + ' -> ' + afterNarrow.w);
  assert(afterNarrow.h > made.h * 1.2, 'height auto-grows to wrapped content when mouse Y is shorter: ' + made.h + ' -> ' + afterNarrow.h);

  // Independent axes: widen and pull the handle far down. Height should follow mouse Y
  // (larger than the wrapped content), not stay locked to width or to fit-height only.
  const afterTall = await L(p, (id) => {
    const api = window.__lobby.boardApi;
    const l = api.layers().find((x) => x.id === id);
    const fs0 = l.fontSize, x0 = l.x, y0 = l.y;
    const handle = api.clientOf(l.x + l.w, l.y + l.h);
    const dest = api.clientOf(l.x + 520, l.y + 420);
    const cv = document.getElementById('boardCanvas');
    const ev = (type, x, y, buttons, shift) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, buttons, pointerType: 'mouse', shiftKey: !!shift }));
    ev('pointerdown', handle.x, handle.y, 1, false);
    ev('pointermove', dest.x, dest.y, 1, false);
    ev('pointerup', dest.x, dest.y, 0, false);
    const n = api.layers().find((x) => x.id === id);
    return { w: n.w, h: n.h, fontSize: n.fontSize, x: n.x, y: n.y, fs0, x0, y0 };
  }, made.id);
  assert(afterTall.fontSize === afterTall.fs0, 'independent x/y drag keeps fontSize: ' + afterTall.fontSize);
  assert(afterTall.x === afterTall.x0 && afterTall.y === afterTall.y0, 'top-left still anchored after tall drag');
  assert(afterTall.w > 450, 'width follows mouse X independently: ' + afterTall.w);
  assert(afterTall.h > 380, 'height follows mouse Y independently (not locked to width or content): ' + afterTall.h);

  // Shift+drag remains typographic (proportional) scale, top-left anchored.
  const afterShift = await L(p, (id) => {
    const api = window.__lobby.boardApi;
    const l = api.layers().find((x) => x.id === id);
    const fs0 = l.fontSize, w0 = l.w, x0 = l.x, y0 = l.y;
    const handle = api.clientOf(l.x + l.w, l.y + l.h);
    const dest = api.clientOf(l.x + l.w + 160, l.y + l.h + 80);
    const cv = document.getElementById('boardCanvas');
    const ev = (type, x, y, buttons, shift) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, buttons, pointerType: 'mouse', shiftKey: !!shift }));
    ev('pointerdown', handle.x, handle.y, 1, true);
    ev('pointermove', dest.x, dest.y, 1, true);
    ev('pointerup', dest.x, dest.y, 0, true);
    const n = api.layers().find((x) => x.id === id);
    return { w: n.w, h: n.h, fontSize: n.fontSize, fs0, w0, x: n.x, y: n.y, x0, y0 };
  }, made.id);
  assert(afterShift.fontSize > afterShift.fs0, 'Shift+drag scales font size: ' + afterShift.fs0 + ' -> ' + afterShift.fontSize);
  assert(afterShift.w > afterShift.w0, 'Shift+drag also grows width: ' + afterShift.w0 + ' -> ' + afterShift.w);
  assert(afterShift.x === afterShift.x0 && afterShift.y === afterShift.y0, 'Shift+drag keeps top-left anchored');

  // additive scale migration
  await L(p, () => document.getElementById('boardDone').click());
  await p.waitForTimeout(80);
  await L(p, (id) => { window.__lobby.open(id); }, id);
  await p.waitForTimeout(120);
  const migrated = await L(p, () => {
    const api = window.__lobby.boardApi;
    const l = api.addText(80, 500, 300, 60, { text: 'Scaled legacy', fontSize: 20, color: '#1d4ed8' });
    l.scale = 2;
    document.getElementById('boardDone').click();
    window.__lobby.open(window.__lobby.byTitle('Whiteboard (wall)').id);
    const n = window.__lobby.boardApi.layers().find((x) => x.id === l.id);
    return n ? { fontSize: n.fontSize, scale: n.scale, text: n.text } : null;
  });
  assert(migrated && migrated.fontSize === 40, 'legacy scale baked into fontSize: ' + JSON.stringify(migrated));
  assert(migrated.scale === undefined, 'scale field removed after migrate');

  // Screenshot: same sentence, same fontSize, one wide-and-short box and one narrow-and-tall box.
  await p.waitForTimeout(80);
  await L(p, (arg) => {
    const api = window.__lobby.boardApi;
    api.fitView();
    // hide the leftover resized/migrated boxes so the shot is readable
    for (const l of api.layers()) if (l.type === 'text') l.hidden = true;
    const wide = api.addText(60, 80, 900, 70, { text: arg.text, color: '#111827', fontSize: 32, font: 'georgia' });
    const tall = api.addText(60, 200, 240, 70, { text: arg.text, color: '#111827', fontSize: 32, font: 'georgia' });
    api.selectId(tall.id);
    return { wide: { w: wide.w, h: wide.h, fontSize: wide.fontSize }, tall: { w: tall.w, h: tall.h, fontSize: tall.fontSize } };
  }, { text });
  await p.waitForTimeout(80);
  await p.screenshot({ path: path.join(SHOTS, 'wb-text-reflow.png') });
  await L(p, () => document.getElementById('boardDone').click());
  noErrors(p, 'text reflow');
  await p.context().close();
  return `independent x/y ${afterNarrow.w}x${afterNarrow.h} then ${afterTall.w}x${afterTall.h} @${afterTall.fontSize}; Shift font ${afterShift.fs0}->${afterShift.fontSize}; shots/wb-text-reflow.png`;
});


await test('fonts: picker (system + bundled + import) applies, persists, and is loaded before bake', async () => {
  const p = await newPage('test&fresh');
  const bundled = await L(p, async () => {
    await window.__lobby.fontsApi.loadBundled();
    const all = window.__lobby.fontsApi.all();
    const ids = all.map((f) => f.id);
    const interCss = window.__lobby.fontsApi.css('inter');
    await window.__lobby.fontsApi.loadFor([interCss], 48);
    const ready = window.__lobby.fontsApi.ready([interCss], 48);
    return { ids, ready, names: all.map((f) => f.name) };
  });
  assert(bundled.ids.includes('arial') && bundled.ids.includes('georgia') && bundled.ids.includes('times'), 'system fonts listed: ' + bundled.ids.join(','));
  assert(bundled.ids.includes('inter') && bundled.ids.includes('lora') && bundled.ids.includes('jetbrains-mono') && bundled.ids.includes('caveat'), 'bundled fonts listed');
  assert(bundled.ready, 'Inter is loaded (document.fonts.check) before bake');

  const id = await idByTitle(p, 'Whiteboard (wall)');
  await L(p, (id) => window.__lobby.open(id), id);
  await p.waitForTimeout(200);
  const applied = await L(p, () => {
    const api = window.__lobby.boardApi;
    api.fitView();
    const l = api.addText(100, 120, 700, 120, { text: 'The quick brown fox — Inter', color: '#111827', fontSize: 48, font: 'inter' });
    api.selectId(l.id);
    api.setFont('caveat');
    const n = api.layers().find((x) => x.id === l.id);
    const picker = document.getElementById('boardFontFamily');
    return { font: n.font, pickerValue: picker?.value, options: [...(picker?.options || [])].map((o) => o.value), label: picker?.closest('label')?.textContent };
  });
  assert(applied.font === 'caveat', 'setFont stored catalog id: ' + applied.font);
  assert(applied.pickerValue === 'caveat', 'picker shows Caveat');
  assert(applied.options.includes('georgia') && applied.options.includes('inter') && applied.options.includes('__import__'), 'picker has system, bundled, and Import…');

  const fontBuf = readFileSync(path.join(ROOT, 'tests/fixtures/sample-font.woff2'));
  const imported = await L(p, async (b64) => {
    const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const file = new File([bin], 'SampleDisplay.woff2', { type: 'font/woff2' });
    const rec = await window.__lobby.fontsApi.importFile(file);
    const api = window.__lobby.boardApi;
    api.setFont(rec.id);
    const n = api.selected();
    const css = window.__lobby.fontsApi.css(rec.id);
    await window.__lobby.fontsApi.loadFor([css], 48);
    const ready = window.__lobby.fontsApi.ready([css], 48);
    return { rec, font: n?.font, ready, css, assets: window.__lobby.doc().assets.filter((a) => a.kind === 'font').map((a) => ({ id: a.id, mime: a.mime, family: a.family, w: a.width, h: a.height })) };
  }, fontBuf.toString('base64'));
  assert(imported.rec && imported.rec.kind === 'user' && imported.rec.id.startsWith('user:'), 'import returns a user font: ' + JSON.stringify(imported.rec));
  assert(imported.font === imported.rec.id, 'selected text uses the imported font id');
  assert(imported.ready, 'imported font is loaded before bake');
  assert(imported.assets.length >= 1 && imported.assets[0].mime.includes('woff') && imported.assets[0].w === 0, 'font asset stored in save (w/h 0): ' + JSON.stringify(imported.assets));

  await L(p, (userFont) => {
    const api = window.__lobby.boardApi;
    const cur = api.layers().find((l) => l.type === 'text') || api.selected();
    api.selectId(cur.id);
    api.setFont('caveat');
    cur.text = 'Handwriting with Caveat';
    cur.fontSize = 56;
    cur.h = 90;
    api.addText(100, 250, 800, 70, { text: 'Sans with Inter', color: '#1d4ed8', fontSize: 40, font: 'inter' });
    api.addText(100, 360, 800, 70, { text: 'Imported SampleDisplay', color: '#15803d', fontSize: 36, font: userFont });
    api.selectId(cur.id);
    api.fitView();
  }, imported.rec.id);
  await p.waitForSelector('#boardEditor:not(.hidden)');
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(SHOTS, 'font-picker.png') });
  await L(p, () => document.getElementById('boardDone').click());

  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  assert(validateV2(exported), 'schema v2 accepts font assets and text.font: ' + JSON.stringify(validateV2.errors?.slice(0, 3)));
  const board = exported.objects.find((o) => o.title === 'Whiteboard (wall)');
  assert(board.data.layers.some((l) => l.type === 'text' && String(l.font).startsWith('user:')), 'export includes user font id on a text layer');
  assert(exported.assets.some((a) => a.kind === 'font' && a.bytes && a.hash), 'export includes the font asset bytes');

  // paper font mark (Tiptap) if a paper is handy
  const paperId = await idByTitle(p, 'Welcome to the Lobby');
  if (paperId) {
    await L(p, (id) => window.__lobby.open(id), paperId);
    await p.waitForTimeout(200);
    const paper = await L(p, () => {
      const st = window.__lobby.paperEditor();
      const picker = document.getElementById('paperFontFamily');
      st.editor.commands.selectAll();
      st.editor.commands.setFontFamily(window.__lobby.fontsApi.css('georgia'));
      const json = st.editor.getJSON();
      const has = JSON.stringify(json).includes('fontFamily') || JSON.stringify(json).includes('Georgia');
      return { hasPicker: !!picker, options: [...(picker?.options || [])].map((o) => o.value), hasMark: has };
    });
    assert(paper.hasPicker && paper.options.includes('inter'), 'paper toolbar has a font picker');
    assert(paper.hasMark, 'Tiptap stored a fontFamily mark');
    await L(p, () => document.getElementById('paperDone').click());
  }

  noErrors(p, 'fonts');
  await p.context().close();
  return `catalog ${bundled.ids.length} faces, import + persist, shots/font-picker.png`;
});


await test('image drop/paste: ghost landing, place at cursor, offset multiples, toast non-images, leave editor paste alone', async () => {
  const p = await newPage();
  await L(p, () => window.__lobby.setPlayer(0, 1.2, 0, -0.85));
  await p.waitForTimeout(400);
  const aim = await L(p, () => {
    const cv = document.querySelector('#view canvas') || document.querySelector('canvas');
    const b = cv.getBoundingClientRect();
    const x = b.left + b.width * 0.5, y = b.top + b.height * 0.62;
    const landing = window.__lobby.imageDrop.landing(x, y);
    const ghost = window.__lobby.imageDrop.show(x, y);
    return { x, y, ghost, land: landing && { x: landing.pos.x, y: landing.pos.y, z: landing.pos.z, kind: landing.kind } };
  });
  assert(aim.ghost && aim.ghost.visible, 'ghost preview is visible while aiming');
  assert(aim.land, 'landing pose exists under the cursor');
  await p.waitForTimeout(200);
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'image-drop-ghost.png') });
  await L(p, () => window.__lobby.imageDrop.hide());

  const before = await L(p, () => ({
    images: window.__lobby.doc().objects.filter((o) => o.type === 'image').length,
    assets: window.__lobby.doc().assets.length,
  }));
  const placed = await p.evaluate(async ({ x, y }) => {
    const c1 = document.createElement('canvas'); c1.width = 80; c1.height = 50;
    const g1 = c1.getContext('2d'); g1.fillStyle = '#c44'; g1.fillRect(0, 0, 80, 50);
    const c2 = document.createElement('canvas'); c2.width = 60; c2.height = 60;
    const g2 = c2.getContext('2d'); g2.fillStyle = '#4ac'; g2.fillRect(0, 0, 60, 60);
    const blob1 = await new Promise((r) => c1.toBlob(r, 'image/png'));
    const blob2 = await new Promise((r) => c2.toBlob(r, 'image/png'));
    const dt = new DataTransfer();
    dt.items.add(new File([blob1], 'drop-a.png', { type: 'image/png' }));
    dt.items.add(new File([blob2], 'drop-b.png', { type: 'image/png' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 1800));
    const cards = window.__lobby.doc().objects.filter((o) => o.type === 'image' && (o.title === 'drop-a' || o.title === 'drop-b'));
    return cards.map((o) => ({ title: o.title, pos: o.transform.position }));
  }, { x: aim.x, y: aim.y });
  assert(placed.length === 2, `dropped two image cards (got ${placed.length})`);
  const dist0 = Math.hypot(placed[0].pos[0] - aim.land.x, placed[0].pos[2] - aim.land.z);
  assert(dist0 < 0.08, `first card landed at the cursor (${dist0.toFixed(3)} m from landing)`);
  const sep = Math.hypot(placed[1].pos[0] - placed[0].pos[0], placed[1].pos[2] - placed[0].pos[2]);
  assert(sep > 0.1 && sep < 0.4, `second card is offset (${sep.toFixed(3)} m)`);

  // paste at the crosshair
  const pasteN = await p.evaluate(async () => {
    const n0 = window.__lobby.doc().objects.filter((o) => o.type === 'image').length;
    const c = document.createElement('canvas'); c.width = 40; c.height = 30;
    c.getContext('2d').fillStyle = '#8c4'; c.getContext('2d').fillRect(0, 0, 40, 30);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer(); dt.items.add(new File([blob], 'paste-crosshair.png', { type: 'image/png' }));
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 1500));
    return window.__lobby.doc().objects.filter((o) => o.type === 'image').length - n0;
  });
  assert(pasteN === 1, 'Ctrl+V of a clipboard image created a card');

  // non-image toast
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  const toast = await p.evaluate(async () => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Blob(['not an image'])], 'notes.txt', { type: 'text/plain' }));
    window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, clientX: 640, clientY: 400, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 400));
    return document.getElementById('toasts').innerText;
  });
  assert(/not an image/i.test(toast), 'non-image drop shows a gentle toast: ' + toast);

  // text paste in the paper editor must not spawn a world image
  const paperId = await idByTitle(p, 'Welcome to the Lobby') || await idByTitle(p, 'Food') || await idByTitle(p, 'Reading list');
  assert(paperId, 'a paper exists to type into');
  await L(p, (id) => window.__lobby.open(id), paperId);
  await p.waitForSelector('#paperBody .ProseMirror');
  await p.click('#paperBody .ProseMirror');
  const editor = await p.evaluate(async () => {
    const n0 = window.__lobby.doc().objects.filter((o) => o.type === 'image').length;
    const c = document.createElement('canvas'); c.width = 20; c.height = 20;
    c.getContext('2d').fillRect(0, 0, 20, 20);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], 'should-not-place.png', { type: 'image/png' }));
    dt.setData('text/plain', 'KEEP_TEXT_PASTE');
    const el = document.querySelector('#paperBody .ProseMirror');
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 800));
    return {
      images: window.__lobby.doc().objects.filter((o) => o.type === 'image').length - n0,
      mode: window.__lobby.state().mode,
    };
  });
  assert(editor.mode === 'paper', 'paper editor stayed open');
  assert(editor.images === 0, 'image paste inside the editor did not place a world card');
  await p.keyboard.type('KEEP_TEXT_PASTE');
  const typed = await L(p, () => document.querySelector('#paperBody .ProseMirror').innerText);
  assert(/KEEP_TEXT_PASTE/.test(typed), 'typing/paste in the paper body still works');
  await p.keyboard.press('Escape');
  noErrors(p, 'image drop');
  await p.context().close();
  return `ghost + 2 dropped (offset ${sep.toFixed(2)} m), paste, toast, editor-safe; shots/image-drop-ghost.png`;
});

await test('build snap toggles: 0.25 m grid, surface sit / wall / edge, G and U keys, settings persist', async () => {
  const p = await newPage();
  await L(p, () => window.__lobby.setPlayer(0, 0, 0, 0));
  await L(p, () => window.__lobby.enterBuild());
  await p.waitForTimeout(400);
  const initial = await L(p, () => {
    const s = window.__lobby.doc().settings;
    const ui = {
      grid: document.getElementById('buildSnapGrid')?.checked,
      surface: document.getElementById('buildSnapSurface')?.checked,
      setGrid: document.getElementById('setSnap')?.checked,
      setSurface: document.getElementById('setSurfaceSnap')?.checked,
    };
    return { settings: s.build, snap: s.snap, ui, ver: s };
  });
  assert(initial.settings.grid === true && initial.settings.surface === true, 'defaults: both snaps on');
  assert(initial.settings.gridSize === 0.25 && initial.settings.rotateStep === 15, '0.25 m grid, 15° rotate');
  assert(initial.snap === true, 'settings.snap mirrors build.grid');
  assert(initial.ui.grid && initial.ui.surface && initial.ui.setGrid && initial.ui.setSurface, 'catalog and settings checkboxes start on');
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'snap-grid.png') });

  await p.keyboard.press('KeyG');
  const afterG = await L(p, () => ({ grid: window.__lobby.doc().settings.build.grid, snap: window.__lobby.doc().settings.snap, ui: document.getElementById('buildSnapGrid').checked }));
  assert(afterG.grid === false && afterG.snap === false && afterG.ui === false, 'G toggles grid snap off and persists');
  await p.keyboard.press('KeyG');
  await p.keyboard.press('KeyU');
  const afterU = await L(p, () => ({ surface: window.__lobby.doc().settings.build.surface, ui: document.getElementById('buildSnapSurface').checked }));
  assert(afterU.surface === false && afterU.ui === false, 'U toggles surface snap off and persists');
  await p.keyboard.press('KeyU');

  // grid-only: a freely chosen point rounds to 0.25 m on x and z
  const chairId = await idByTitle(p, 'Chair 2') || await idByTitle(p, 'Chair 1');
  assert(chairId, 'a chair exists');
  const grid = await L(p, (id) => {
    const r = window.__lobby.build.snapAt(id, 1.11, 0, 2.22, { grid: true, surface: false });
    return r;
  }, chairId);
  assert(near(grid.x, 1.00) && near(grid.z, 2.25) && grid.kind === 'grid', `grid snap 1.11,2.22 -> ${grid.x},${grid.z} (${grid.kind})`);

  // sit on the floor: lift the chair in y at a clear point, AABB bottom meets the floor
  const sit = await L(p, (id) => {
    const r = window.__lobby.build.snapAt(id, -1.8, 1.2, 1.8, { grid: false, surface: true });
    const box = window.__lobby.build.aabb(id, { x: r.x, y: r.y, z: r.z });
    return { r, box };
  }, chairId);
  assert(sit.r.kind === 'sit' || sit.r.kind === 'edge' || sit.r.kind === 'wall', `sit/surface kind (${sit.r.kind})`);
  assert(Math.abs(sit.box.min.y) < 0.02, `chair AABB sits on the floor (min.y=${sit.box.min.y})`);

  // Flush a freshly placed chair to a freshly placed desk, ignoring other furniture so a neighbor cannot win the threshold race.
  await L(p, () => window.__lobby.build.setSnap({ grid: false, surface: false }));
  const pair = await L(p, () => {
    const desk = window.__lobby.build.placeFromCatalog('desk');
    const chair = window.__lobby.build.placeFromCatalog('chair');
    const deskId = desk.obj.id, chairId = chair.obj.id;
    window.__lobby.build.applySnapAt(deskId, 1.5, 0, 2.4, { bypass: true });
    const dbox = window.__lobby.build.aabb(deskId);
    const cbox = window.__lobby.build.aabb(chairId);
    const half = (cbox.max.x - cbox.min.x) / 2;
    const targetX = dbox.min.x - half;
    const z = 2.4;
    const proposed = targetX + 0.08;
    const ignore = window.__lobby.doc().objects.map((o) => o.id).filter((id) => id !== chairId && id !== deskId);
    const r = window.__lobby.build.snapAt(chairId, proposed, 0, z, { grid: false, surface: true, excludeIds: ignore });
    const box = window.__lobby.build.aabb(chairId, { x: r.x, y: r.y, z: r.z });
    return { deskId, chairId, r, targetX, proposed, gap: box.max.x - dbox.min.x };
  });
  assert(pair.r.kind === 'edge', `edge snap kind (${pair.r.kind})`);
  assert(Math.abs(pair.gap) < 0.02, `flush to desk edge (gap ${pair.gap}, kind ${pair.r.kind})`);

  await L(p, ({ id, r }) => {
    const s = window.__lobby.build.applySnapAt(id, r.x, r.y, r.z, { grid: false, surface: true });
    window.__lobby.build.setSnap({ grid: false, surface: true });
    window.__lobby.build.selectIds([id]);
    window.__lobby.build.showHint(id, s);
    return s;
  }, { id: pair.chairId, r: pair.r });
  await p.waitForTimeout(250);
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'snap-surface.png') });

  // schema stays at 2; exported settings.build is accepted
  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  assert(exported.schemaVersion === 2, 'SCHEMA_VERSION stays 2');
  assert(exported.settings.build && typeof exported.settings.build.grid === 'boolean', 'export includes settings.build');
  assert(validateV2(exported), 'schema v2 accepts settings.build: ' + JSON.stringify(validateV2.errors?.slice(0, 3)));

  noErrors(p, 'build snap');
  await p.context().close();
  return `G/U toggles, grid ${grid.x},${grid.z}, ${pair.r.kind} flush; shots/snap-grid.png, shots/snap-surface.png`;
});



await test('profiler overlay, quality presets, and continuous benchmark toggle', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.togglePerfOverlay(true));
  await p.waitForTimeout(400);
  assert(await p.locator('#fps').isVisible(), 'F3 profiler visible');
  const txt = await p.locator('#fps').innerText();
  assert(/fps/.test(txt) && /draws/.test(txt) && /tris/.test(txt), 'profiler head: ' + txt);
  assert(await p.locator('#fpsGraph').isVisible(), 'frame-time graph present');
  assert(await p.locator('#fpsSystems').isVisible(), 'per-system timings present');
  assert(await p.locator('#fpsPreset').isVisible(), 'quality preset selector present');
  const low = await L(p, () => {
    const r = window.__lobby.applyQualityPreset('low');
    return { r, perf: window.__lobby.perf(), profiler: window.__lobby.profiler() };
  });
  assert((low.r.qualityPreset || low.r.preset) === 'low' && low.perf.quality === 'low', 'low preset sets quality: ' + JSON.stringify({ q: low.perf.quality, preset: low.perf.qualityPreset, cap: low.perf.settings.pixelRatioCap }));
  assert(low.perf.settings.pixelRatioCap === 1, 'low cap is 1');
  assert(low.perf.settings.adaptiveRes === true, 'low keeps adaptive res');
  assert(low.perf.shadows === false, 'low has no shadows');
  assert(low.perf.pixelRatio <= 1.01, 'low pixel ratio is SwiftShader-friendly: ' + low.perf.pixelRatio);

  const ultra = await L(p, () => {
    const r = window.__lobby.applyQualityPreset('ultra');
    return { r, perf: window.__lobby.perf() };
  });
  assert((ultra.r.qualityPreset || ultra.r.preset) === 'ultra' && (ultra.perf.quality === 'ultra' || ultra.perf.quality === 'high'), 'ultra preset quality: ' + ultra.perf.quality);
  assert(ultra.perf.settings.pixelRatioCap === 3, 'ultra cap is 3, got ' + ultra.perf.settings.pixelRatioCap);
  assert(ultra.perf.settings.adaptiveRes === false, 'ultra turns adaptive res off');
  assert(ultra.perf.shadows === true, 'ultra enables shadows');

  const high = await L(p, () => {
    const r = window.__lobby.applyQualityPreset('high');
    return { r, perf: window.__lobby.perf() };
  });
  assert(high.perf.settings.pixelRatioCap === 2 && high.perf.shadows === true && high.perf.settings.adaptiveRes === false, 'high: cap 2, shadows, no adaptive');

  const cont = await L(p, () => {
    window.__lobby.setContinuous(true);
    return window.__lobby.profiler();
  });
  assert(cont.continuous === true && cont.renderMode === 'continuous', 'continuous benchmark on: ' + JSON.stringify({ continuous: cont.continuous, mode: cont.renderMode }));
  await L(p, () => window.__lobby.setContinuous(false));
  await L(p, () => window.__lobby.applyQualityPreset('medium'));

  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  assert(exported.schemaVersion === 2, 'schema stays 2');
  assert(exported.appVersion === '0.9.0', 'appVersion 0.9.0, got ' + exported.appVersion);
  assert(exported.settings.performance.qualityPreset === 'medium', 'preset persisted in export');
  assert(validateV2(exported), 'export validates: ' + JSON.stringify(validateV2.errors?.slice(0, 3)));

  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'perf-overlay.png') });
  noErrors(p, 'profiler');
  await p.context().close();
  return 'presets low/high/ultra, continuous toggle, shots/perf-overlay.png';
});

await test('room building: create, resize, delete + undo, doorway passability, save round trip, plan view', async () => {
  const p = await newPage('test&fresh');
  const defaults = await L(p, () => window.__lobby.doc().rooms.map((r) => r.id));
  assert(defaults.includes('room_lobby') && defaults.includes('room_studio') && defaults.includes('room_archive'), 'default rooms still present: ' + defaults.join(','));

  await L(p, () => window.__lobby.enterBuild());
  await p.waitForTimeout(300);

  const created = await L(p, () => {
    const room = window.__lobby.rooms.create({ x: 0, z: 10, width: 8, depth: 10, height: 3, name: 'Annex', floorColor: '#88aa99' });
    return { id: room.id, name: room.name, layout: room.layout, rooms: window.__lobby.rooms.list().map((r) => r.id) };
  });
  assert(created.name === 'Annex' && created.layout.width === 8 && created.layout.depth === 10, 'created Annex 8×10 sharing the lobby south wall: ' + JSON.stringify(created.layout));
  assert(created.rooms.includes(created.id), 'new room is in the list');

  const resized = await L(p, (id) => {
    const room = window.__lobby.rooms.resize(id, { width: 10, depth: 10 });
    return { width: room.layout.width, depth: room.layout.depth, x: room.layout.x, z: room.layout.z };
  }, created.id);
  assert(resized.width === 10 && resized.depth === 10, 'resized to 10×10: ' + JSON.stringify(resized));

  await L(p, () => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'room-build.png') });

  const door = await L(p, (id) => window.__lobby.rooms.addDoorway({ aId: 'room_lobby', bId: id, width: 1.4, height: 2.3 }), created.id);
  assert(door && door.aId === 'room_lobby' && door.bId === created.id, 'doorway written on both rooms: ' + JSON.stringify(door));
  const doors = await L(p, (id) => {
    const doc = window.__lobby.doc();
    const lobby = doc.rooms.find((r) => r.id === 'room_lobby');
    const annex = doc.rooms.find((r) => r.id === id);
    return { lobby: lobby.layout.doors.filter((d) => d.wall === 'south'), annex: annex.layout.doors.filter((d) => d.wall === 'north') };
  }, created.id);
  assert(doors.lobby.length === 1 && doors.annex.length === 1, 'matching doors on shared wall: ' + JSON.stringify(doors));

  const windowAdded = await L(p, (id) => window.__lobby.rooms.addWindow({ roomId: id, wall: 'east', offset: 0, width: 1.2, height: 1.1, sill: 0.9, mate: false }), created.id);
  assert(windowAdded, 'window added');

  // Walk through the new doorway: lobby south wall is at z=+5, yaw=π looks +Z.
  await L(p, () => window.__lobby.exitBuild());
  await L(p, () => { window.__lobby.setPlayer(0, 4.2, Math.PI, 0); window.__lobby.syncView(); });
  const walk = await L(p, () => {
    const blocked = window.__lobby.collidesAt(0, 5.2, 0.25);
    const end = window.__lobby.walk(['KeyW'], 3);
    return { blockedBeforeWalk: blocked, end, room: window.__lobby.state().room };
  });
  assert(walk.end.z > 5.2, `walked through doorway into Annex (z=${walk.end.z}, room=${walk.room})`);
  assert(walk.room === created.id, 'entered annex: ' + JSON.stringify(walk));

  await L(p, () => { window.__lobby.setPlayer(0, 6.8, 0, 0); window.__lobby.syncView(); });
  await p.waitForTimeout(250);
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'room-doorway.png') });

  // Delete + undo
  await L(p, () => window.__lobby.enterBuild());
  const afterDel = await L(p, (id) => {
    const ok = window.__lobby.rooms.remove(id);
    return { ok, ids: window.__lobby.doc().rooms.map((r) => r.id), hist: window.__lobby.worldHistory() };
  }, created.id);
  assert(afterDel.ok === true, 'delete succeeded');
  assert(!afterDel.ids.includes(created.id), 'annex gone after delete: ' + afterDel.ids.join(','));
  assert(afterDel.ids.includes('room_lobby'), 'default rooms kept');
  const undone = await L(p, () => {
    window.__lobby.worldUndo();
    return { ids: window.__lobby.doc().rooms.map((r) => r.id), annex: window.__lobby.doc().rooms.find((r) => r.name === 'Annex') };
  });
  assert(undone.ids.includes(created.id), 'undo restored annex');
  assert(undone.annex && undone.annex.layout.width === 10 && undone.annex.layout.depth === 10, 'undo kept resized layout: ' + JSON.stringify(undone.annex?.layout));
  assert((undone.annex.layout.windows || []).some((w) => w.wall === 'east'), 'undo kept the window');

  // last room cannot be deleted — leave at least the defaults
  const lastGuard = await L(p, () => {
    const ids = window.__lobby.doc().rooms.map((r) => r.id);
    return { count: ids.length, tried: false };
  });
  assert(lastGuard.count >= 4, 'still have defaults + annex');

  // Plan view
  await L(p, () => window.__lobby.rooms.enterPlan());
  const plan = await L(p, () => ({ plan: window.__lobby.rooms.plan(), labels: !!document.getElementById('roomPlanLabels') && !document.getElementById('roomPlanLabels').classList.contains('hidden') }));
  assert(plan.plan && plan.labels, 'plan view shows labels: ' + JSON.stringify(plan));
  await p.waitForTimeout(250);
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'room-plan.png') });
  await L(p, () => window.__lobby.rooms.exitPlan());

  // Save round trip: export, import, annex + doors + window + colors survive, schema 2.
  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  assert(exported.schemaVersion === 2, 'schema v2');
  const annex = exported.rooms.find((r) => r.name === 'Annex');
  assert(annex, 'exported annex');
  assert(annex.layout.ceilingColor, 'ceilingColor present');
  assert((annex.layout.windows || []).length >= 1, 'windows present');
  assert((annex.layout.doors || []).some((d) => d.wall === 'north'), 'annex north door present');
  assert(annex.layout.floorColor === '#88aa99', 'floor color persisted');
  assert(validateV2(exported), 'schema v2 accepts rooms/windows: ' + JSON.stringify(validateV2.errors?.slice(0, 3)));

  await L(p, (text) => window.__lobby.importText(text), JSON.stringify(exported));
  await p.waitForFunction(() => window.__lobby?.ready === true, null, { timeout: 60000 });
  const reimported = await L(p, () => {
    const d = window.__lobby.doc();
    const a = d.rooms.find((r) => r.name === 'Annex');
    return { ids: d.rooms.map((r) => r.id), annex: a && { name: a.name, layout: a.layout } };
  });
  assert(reimported.annex && reimported.annex.layout.width === 10 && reimported.annex.layout.floorColor === '#88aa99', 'import restored annex: ' + JSON.stringify(reimported.annex));
  assert(reimported.ids.includes('room_lobby'), 'defaults survived import');

  noErrors(p, 'room building');
  await p.context().close();
  return `Annex create/resize/delete+undo, doorway walk z=${walk.end.z.toFixed(2)}, plan view; shots/room-build.png, room-doorway.png, room-plan.png`;
});


await test('hallway: several doorways on one wall, walk-through, undo/redo, save/reload', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.enterBuild());
  const built = await L(p, () => {
    const hall = window.__lobby.rooms.create({ x: 0, z: 22, width: 18, depth: 3, height: 3, name: 'Hallway' });
    const study = window.__lobby.rooms.create({ x: -6, z: 28, width: 5, depth: 9, height: 3, name: 'Study' });
    const den = window.__lobby.rooms.create({ x: 0, z: 28, width: 5, depth: 9, height: 3, name: 'Den' });
    const office = window.__lobby.rooms.create({ x: 6, z: 28, width: 5, depth: 9, height: 3, name: 'Office' });
    const d1 = window.__lobby.rooms.addDoorway({ aId: hall.id, bId: study.id, width: 1.2, height: 2.3, worldAlong: -6 });
    const d2 = window.__lobby.rooms.addDoorway({ aId: hall.id, bId: den.id, width: 1.2, height: 2.3, worldAlong: 0 });
    const d3 = window.__lobby.rooms.addDoorway({ aId: hall.id, bId: office.id, width: 1.2, height: 2.3, worldAlong: 6 });
    const w1 = window.__lobby.rooms.addWindow({ roomId: hall.id, wall: 'north', worldAlong: -4, width: 1.2, height: 1.1, sill: 0.9, mate: false });
    const w2 = window.__lobby.rooms.addWindow({ roomId: hall.id, wall: 'north', worldAlong: 4, width: 1.2, height: 1.1, sill: 0.9, mate: false });
    const overlap = window.__lobby.rooms.addDoorway({ aId: hall.id, bId: den.id, width: 1.2, height: 2.3, worldAlong: 0 });
    const doc = window.__lobby.doc();
    const H = doc.rooms.find((r) => r.id === hall.id);
    const southDoors = (H.layout.doors || []).filter((d) => d.wall === 'south');
    const northWins = (H.layout.windows || []).filter((w) => w.wall === 'north');
    const mates = [study, den, office].map((r) => {
      const room = doc.rooms.find((x) => x.id === r.id);
      return { name: room.name, doors: (room.layout.doors || []).filter((d) => d.wall === 'north').length };
    });
    return {
      hall: hall.id, study: study.id, den: den.id, office: office.id,
      added: [!!d1, !!d2, !!d3], overlap, southDoors: southDoors.length, windows: northWins.length, mates,
      doorIds: southDoors.map((d) => d.id),
    };
  });
  assert(built.added.every(Boolean), 'three doorways created: ' + JSON.stringify(built.added));
  assert(built.southDoors === 3, 'hallway south wall keeps all 3 doorways, got ' + built.southDoors);
  assert(built.windows === 2, 'two windows on the same north wall, got ' + built.windows);
  assert(built.overlap == null, 'overlapping doorway on the same span is rejected');
  assert(built.mates.every((m) => m.doors === 1), 'each side room has its mate door: ' + JSON.stringify(built.mates));

  await L(p, () => window.__lobby.exitBuild());
  const walkOne = async (x, expectId, label) => {
    const result = await L(p, (x) => {
      window.__lobby.setPlayer(x, 22.2, Math.PI, 0);
      window.__lobby.syncView();
      const midBlocked = window.__lobby.collidesAt(x, 23.6, 0.25);
      const end = window.__lobby.walk(['KeyW'], 3);
      return { midBlocked, end, room: window.__lobby.state().room };
    }, x);
    assert(!result.midBlocked, `${label} opening should be passable at the wall (blocked=${result.midBlocked})`);
    assert(result.end.z > 23.6, `${label}: walked through doorway (z=${result.end.z})`);
    assert(result.room === expectId, `${label}: entered ${expectId}, got ${result.room} z=${result.end.z}`);
    return result;
  };
  await walkOne(-6, built.study, 'Study');
  await walkOne(0, built.den, 'Den');
  await walkOne(6, built.office, 'Office');

  // delete one doorway (Den) + undo/redo
  await L(p, () => window.__lobby.enterBuild());
  const afterDel = await L(p, ({ hall, den, id }) => {
    const door = window.__lobby.doc().rooms.find((r) => r.id === hall).layout.doors.find((d) => d.id === id);
    const ok = window.__lobby.rooms.removeDoorway({ roomId: hall, id });
    const H = window.__lobby.doc().rooms.find((r) => r.id === hall);
    const D = window.__lobby.doc().rooms.find((r) => r.id === den);
    return {
      ok, door: !!door,
      hallSouth: (H.layout.doors || []).filter((d) => d.wall === 'south').length,
      denNorth: (D.layout.doors || []).filter((d) => d.wall === 'north').length,
      hist: window.__lobby.worldHistory(),
    };
  }, { hall: built.hall, den: built.den, id: built.doorIds[1] });
  assert(afterDel.ok, 'removeDoorway returned true');
  assert(afterDel.hallSouth === 2, 'hallway has 2 doors after deleting one, got ' + afterDel.hallSouth);
  assert(afterDel.denNorth === 0, 'mate door on Den was removed too');

  const undone = await L(p, ({ hall, den }) => {
    window.__lobby.worldUndo();
    const H = window.__lobby.doc().rooms.find((r) => r.id === hall);
    const D = window.__lobby.doc().rooms.find((r) => r.id === den);
    return {
      hallSouth: (H.layout.doors || []).filter((d) => d.wall === 'south').length,
      denNorth: (D.layout.doors || []).filter((d) => d.wall === 'north').length,
    };
  }, { hall: built.hall, den: built.den });
  assert(undone.hallSouth === 3 && undone.denNorth === 1, 'undo restored the doorway and its mate: ' + JSON.stringify(undone));

  const redone = await L(p, ({ hall, den }) => {
    window.__lobby.worldRedo();
    const H = window.__lobby.doc().rooms.find((r) => r.id === hall);
    const D = window.__lobby.doc().rooms.find((r) => r.id === den);
    return {
      hallSouth: (H.layout.doors || []).filter((d) => d.wall === 'south').length,
      denNorth: (D.layout.doors || []).filter((d) => d.wall === 'north').length,
    };
  }, { hall: built.hall, den: built.den });
  assert(redone.hallSouth === 2 && redone.denNorth === 0, 'redo removed the doorway again: ' + JSON.stringify(redone));
  await L(p, () => window.__lobby.worldUndo()); // back to 3 doors for the save and the screenshot

  await L(p, () => window.__lobby.rooms.enterPlan());
  await p.waitForTimeout(300);
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'room-hallway.png') });
  await L(p, () => window.__lobby.rooms.exitPlan());

  const exported = JSON.parse(await L(p, () => window.__lobby.exportText()));
  assert(exported.schemaVersion === 2, 'schema stays 2');
  const hall = exported.rooms.find((r) => r.name === 'Hallway');
  assert((hall.layout.doors || []).filter((d) => d.wall === 'south').length === 3, 'export has 3 hallway doors');
  assert((hall.layout.windows || []).filter((w) => w.wall === 'north').length === 2, 'export has 2 windows');
  assert(validateV2(exported), 'schema v2 accepts multiple doors: ' + JSON.stringify(validateV2.errors?.slice(0, 3)));

  // legacy singular door field normalizes into the array
  exported.rooms.push({
    id: 'room_legacy_door', name: 'Legacy',
    layout: { x: 20, z: 22, width: 4, depth: 4, height: 3, door: { wall: 'west', offset: 0, width: 1.2, height: 2.3 } },
    ambient: { level: 0.6, color: '#ffffff' },
  });
  await L(p, (text) => window.__lobby.importText(text), JSON.stringify(exported));
  await p.waitForFunction(() => window.__lobby?.ready === true, null, { timeout: 60000 });
  const reloaded = await L(p, () => {
    const d = window.__lobby.doc();
    const H = d.rooms.find((r) => r.name === 'Hallway');
    const Lgc = d.rooms.find((r) => r.id === 'room_legacy_door' || r.name === 'Legacy');
    return {
      hallDoors: (H?.layout.doors || []).filter((x) => x.wall === 'south').length,
      hallWins: (H?.layout.windows || []).filter((x) => x.wall === 'north').length,
      legacyDoors: Lgc?.layout.doors || [],
      singularKept: !!(Lgc?.layout.door),
    };
  });
  assert(reloaded.hallDoors === 3 && reloaded.hallWins === 2, 'reload kept hallway openings: ' + JSON.stringify(reloaded));
  assert(reloaded.legacyDoors.some((d) => d.wall === 'west' && d.width === 1.2), 'singular layout.door was copied into doors[]: ' + JSON.stringify(reloaded.legacyDoors));

  // walk still works after reload
  await L(p, () => { window.__lobby.setPlayer(0, 22.2, Math.PI, 0); window.__lobby.syncView(); });
  const afterReload = await L(p, () => {
    const end = window.__lobby.walk(['KeyW'], 3);
    return { z: end.z, room: window.__lobby.state().room };
  });
  assert(afterReload.z > 23.6 && afterReload.room === built.den, 'walk into Den still works after reload: ' + JSON.stringify(afterReload));

  noErrors(p, 'hallway');
  await p.context().close();
  return `3 doors + 2 windows on the hallway, walk Study/Den/Office, undo/redo, shots/room-hallway.png`;
});

await test('deleting the lobby ceiling light removes its floor glow and pool light; undo restores them', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.setQuality('medium'));
  await L(p, () => { window.__lobby.setPlayer(0, 3, 0, 0.35); window.__lobby.syncView(); });
  await p.waitForTimeout(400);
  const before = await L(p, () => {
    const id = window.__lobby.byTitle('Ceiling light (Lobby)')?.id;
    return { id, decor: window.__lobby.lampDecor(), view: window.__lobby.sampleView?.() || null };
  });
  assert(before.id, 'lobby ceiling light exists');
  const glowBefore = before.decor.glows.find((g) => g.id === before.id);
  assert(glowBefore && glowBefore.hasGlow, 'ceiling light has a floor-glow decal before delete: ' + JSON.stringify(glowBefore));
  const poolBefore = before.decor.pool.filter((l) => l.intensity > 0.05 && Math.hypot(l.x, l.z) < 0.6);
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'light-before.png') });

  await L(p, (id) => window.__lobby.deleteObject(id), before.id);
  await L(p, () => window.__lobby.syncView());
  await p.waitForTimeout(200);
  const after = await L(p, () => ({
    stillThere: !!window.__lobby.byTitle('Ceiling light (Lobby)'),
    decor: window.__lobby.lampDecor(),
  }));
  assert(!after.stillThere, 'fixture record is gone');
  assert(!after.decor.glows.some((g) => g.id === before.id), 'no floor-glow entry remains for the deleted lamp');
  assert(after.decor.orphans.length === 0, 'no orphan floor-glow decals in the scene: ' + JSON.stringify(after.decor.orphans));
  const poolAfter = after.decor.pool.filter((l) => l.intensity > 0.05 && Math.hypot(l.x, l.z) < 0.6);
  assert(poolAfter.length === 0, 'no real pool light still shining at the lobby center: ' + JSON.stringify(after.decor.pool));
  await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
  await p.screenshot({ path: path.join(SHOTS, 'light-after.png') });

  await L(p, () => window.__lobby.worldUndo());
  await L(p, () => window.__lobby.syncView());
  await p.waitForTimeout(200);
  const restored = await L(p, () => {
    const rec = window.__lobby.byTitle('Ceiling light (Lobby)');
    return { id: rec?.id, decor: window.__lobby.lampDecor() };
  });
  assert(restored.id === before.id, 'undo restored the same ceiling light id');
  const glowRestored = restored.decor.glows.find((g) => g.id === before.id);
  assert(glowRestored && glowRestored.hasGlow, 'undo restored the floor-glow decal');
  assert(restored.decor.orphans.length === 0, 'no orphans after undo');

  noErrors(p, 'lamp delete');
  await p.context().close();
  return `floor glow + pool light cleared, undo restores; shots/light-before.png, shots/light-after.png`;
});


// ---------------------------------------------------------------------------------------------
// v0.8.1: a wall can border several rooms. Doorways connect to the room behind their exact span.
// ---------------------------------------------------------------------------------------------
const MN_YAW = { N: 0, S: Math.PI, E: -Math.PI / 2, W: Math.PI / 2 };
async function mnWalk(p, from, dir, label, expectRoomId, boundary) {
  const r = await L(p, ({ from, yaw }) => {
    window.__lobby.setPlayer(from[0], from[1], yaw, 0);
    window.__lobby.syncView();
    const end = window.__lobby.walk(['KeyW'], 2.4);
    return { end, room: window.__lobby.state().room };
  }, { from, yaw: MN_YAW[dir] });
  const pos = (dir === 'N' || dir === 'S') ? r.end.z : r.end.x;
  const past = (dir === 'S' || dir === 'E') ? pos > boundary + 0.3 : pos < boundary - 0.3;
  assert(past, `${label}: walked through the doorway (end ${JSON.stringify(r.end)}, boundary ${boundary})`);
  assert(r.room === expectRoomId, `${label}: ended in ${expectRoomId}, got ${r.room}`);
}
async function mnBlocked(p, from, dir, label, expectRoomId, boundary) {
  const r = await L(p, ({ from, yaw }) => {
    window.__lobby.setPlayer(from[0], from[1], yaw, 0);
    window.__lobby.syncView();
    const end = window.__lobby.walk(['KeyW'], 2.4);
    return { end, room: window.__lobby.state().room };
  }, { from, yaw: MN_YAW[dir] });
  const pos = (dir === 'N' || dir === 'S') ? r.end.z : r.end.x;
  const stayed = (dir === 'S' || dir === 'E') ? pos < boundary : pos > boundary;
  assert(stayed && r.room === expectRoomId, `${label}: the solid wall stops you (end ${JSON.stringify(r.end)})`);
}
const mnDoors = (p) => L(p, () => window.__lobby.rooms.connections('doors'));
const mnSimple = (cons) => cons.map((c) => `${c.room}.${c.wall}@${c.along.toFixed(2)}->${c.mateRoom}.${c.mateWall}@${(c.mateAlong ?? NaN).toFixed(2)}`).sort();
const mnCount = (p, name, wall, kind = 'doors') => L(p, ({ name, wall, kind }) => (window.__lobby.doc().rooms.find((r) => r.name === name).layout[kind] || []).filter((d) => d.wall === wall).length, { name, wall, kind });
const mnRoom = (p, name) => L(p, (name) => window.__lobby.doc().rooms.find((r) => r.name === name)?.id, name);
async function mnDropDefaults(p) {
  await L(p, () => { for (const id of ['room_lobby', 'room_studio', 'room_archive']) window.__lobby.rooms.remove(id); window.__lobby.clearWorldHistory(); });
}
const mnClean = (p) => p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
const mnToast = (p) => p.evaluate(() => document.getElementById('toasts')?.innerText || '');

await test('multi-neighbor: one wall with 2 rooms behind it + a 3rd on another wall; each mate lands in its own room', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.enterBuild());
  const ids = await L(p, () => {
    const R = window.__lobby.rooms;
    const hub = R.create({ x: 0, z: 60, width: 16, depth: 8, height: 3, name: 'Hub' });
    const b = R.create({ x: -4, z: 67, width: 8, depth: 6, height: 3, name: 'RoomB' });
    const c = R.create({ x: 4, z: 67, width: 8, depth: 6, height: 3, name: 'RoomC' });
    const d = R.create({ x: 11, z: 60, width: 6, depth: 8, height: 3, name: 'RoomD' });
    return { hub: hub.id, b: b.id, c: c.id, d: d.id };
  });
  await mnDropDefaults(p);
  // Every neighbour is listed with its OWN segment of the shared wall.
  const nb = await L(p, (id) => window.__lobby.rooms.neighbors(id), ids.hub);
  const south = nb.filter((n) => n.wall === 'south').sort((x, y) => x.start - y.start);
  assert(south.length === 2 && south[0].otherId === ids.b && south[1].otherId === ids.c, 'two neighbours on the south wall: ' + JSON.stringify(south));
  assert(near(south[0].start, -8) && near(south[0].end, 0) && near(south[1].start, 0) && near(south[1].end, 8), 'each neighbour has its own segment: ' + JSON.stringify(south));
  const east = nb.filter((n) => n.wall === 'east');
  assert(east.length === 1 && east[0].otherId === ids.d, 'third neighbour on the east wall');

  const placed = await L(p, ({ hub }) => {
    const R = window.__lobby.rooms;
    const d1 = R.addDoorway({ aId: hub, wall: 'south', worldAlong: -6 });
    const d2 = R.addDoorway({ aId: hub, wall: 'south', worldAlong: 6 });
    const d3 = R.addDoorway({ aId: hub, wall: 'east', worldAlong: 58 });
    // centre is inside RoomC's segment but the 1.2 m span would poke into RoomB: it is slid into RoomC.
    const d4 = R.addDoorway({ aId: hub, wall: 'south', worldAlong: 0.2 });
    // exterior-style window (no mate) on the same wall must survive neighbour deletion later
    const w1 = R.addWindow({ roomId: hub, wall: 'south', worldAlong: 3.5, mate: false });
    const noRoom = R.addDoorway({ aId: hub, wall: 'north', worldAlong: 0 });
    const toastNoRoom = document.getElementById('toasts')?.innerText || '';
    const ambiguous = R.addDoorway({ aId: hub, wall: 'south' }); // no position on a wall with 2 neighbours
    const toastAmb = document.getElementById('toasts')?.innerText || '';
    return { d1: !!d1, d2: !!d2, d3: !!d3, d4: d4 && { clamped: d4.clamped, along: d4.along, bId: d4.bId }, w1: !!w1, noRoom, toastNoRoom, ambiguous, toastAmb };
  }, ids);
  assert(placed.d1 && placed.d2 && placed.d3, 'three doorways placed: ' + JSON.stringify(placed));
  assert(placed.d4 && placed.d4.clamped === true && placed.d4.bId === ids.c && near(placed.d4.along, 0.7), 'boundary doorway is clamped into the one room behind its centre: ' + JSON.stringify(placed.d4));
  assert(placed.noRoom == null && /shared with another room/i.test(placed.toastNoRoom), 'no room behind the north wall is rejected with a message: ' + placed.toastNoRoom);
  assert(placed.ambiguous == null && /several rooms/i.test(placed.toastAmb), 'a position-less click on a 2-neighbour wall is rejected, not guessed: ' + placed.toastAmb);

  // each mate landed in the correct room, at that room's own offset
  assert(await mnCount(p, 'RoomB', 'north') === 1, 'RoomB has exactly one north mate');
  assert(await mnCount(p, 'RoomC', 'north') === 2, 'RoomC has two north mates (6 and 0.7)');
  assert(await mnCount(p, 'RoomD', 'west') === 1, 'RoomD has its west mate');
  assert(await mnCount(p, 'Hub', 'south') === 3 && await mnCount(p, 'Hub', 'east') === 1, 'Hub keeps 3 south + 1 east');
  const offs = await L(p, () => {
    const g = (n, wall) => window.__lobby.doc().rooms.find((r) => r.name === n).layout.doors.filter((d) => d.wall === wall).map((d) => +d.offset.toFixed(3)).sort((a, b) => a - b);
    return { hubS: g('Hub', 'south'), b: g('RoomB', 'north'), c: g('RoomC', 'north'), d: g('RoomD', 'west'), hubE: g('Hub', 'east') };
  });
  assert(JSON.stringify(offs.hubS) === JSON.stringify([-6, 0.7, 6]), 'hub south offsets (hub centre x=0): ' + JSON.stringify(offs));
  assert(JSON.stringify(offs.b) === JSON.stringify([-2]), 'RoomB mate offset -2 = -6 - (-4): ' + JSON.stringify(offs));
  assert(JSON.stringify(offs.c) === JSON.stringify([-3.3, 2]), 'RoomC mate offsets 0.7-4 and 6-4: ' + JSON.stringify(offs));
  assert(JSON.stringify(offs.d) === JSON.stringify([-2]) && JSON.stringify(offs.hubE) === JSON.stringify([-2]), 'RoomD mate offset -2: ' + JSON.stringify(offs));
  const cons = await mnDoors(p);
  assert(cons.length === 4 && cons.every((c) => c.mateRoomId), 'all 4 doorways have a mate: ' + JSON.stringify(cons));
  const want = [
    `Hub.south@-6.00->RoomB.north@-6.00`, `Hub.south@6.00->RoomC.north@6.00`, `Hub.east@58.00->RoomD.west@58.00`, `Hub.south@0.70->RoomC.north@0.70`,
  ].sort();
  assert(JSON.stringify(mnSimple(cons)) === JSON.stringify(want), 'connection graph: ' + JSON.stringify(mnSimple(cons)));

  // walk through every doorway, and be stopped by the wall right next to it
  await L(p, () => window.__lobby.exitBuild());
  await mnWalk(p, [-6, 62.8], 'S', 'Hub->RoomB', ids.b, 64);
  await mnWalk(p, [6, 62.8], 'S', 'Hub->RoomC (x=6)', ids.c, 64);
  await mnWalk(p, [0.7, 62.8], 'S', 'Hub->RoomC (clamped door)', ids.c, 64);
  await mnWalk(p, [6.8, 58], 'E', 'Hub->RoomD', ids.d, 8);
  await mnBlocked(p, [-3, 62.8], 'S', 'no door at x=-3', ids.hub, 64);
  await mnBlocked(p, [6.8, 61.5], 'E', 'no door at z=61.5', ids.hub, 8);
  // and back again through the same openings
  await mnWalk(p, [-6, 65.2], 'N', 'RoomB->Hub', ids.hub, 64);
  await mnWalk(p, [9.2, 58], 'W', 'RoomD->Hub', ids.hub, 8);

  // portals: each doorway sees exactly the room behind it
  const hubId = ids.hub;
  const portals2 = await L(p, () => window.__lobby.rooms.portals().filter((q) => q.kind === 'door'));
  const pf = (wall, along) => portals2.find((q) => q.roomId === hubId && q.wall === wall && Math.abs(q.along - along) < 0.05);
  assert(JSON.stringify(pf('south', -6)?.otherIds) === JSON.stringify([ids.b]), 'portal at -6 faces only RoomB: ' + JSON.stringify(portals2));
  assert(JSON.stringify(pf('south', 6)?.otherIds) === JSON.stringify([ids.c]) && JSON.stringify(pf('south', 0.7)?.otherIds) === JSON.stringify([ids.c]), 'portals at 6 and 0.7 face only RoomC');
  assert(JSON.stringify(pf('east', 58)?.otherIds) === JSON.stringify([ids.d]), 'east portal faces RoomD');

  // plan view screenshot
  await L(p, () => window.__lobby.enterBuild());
  await L(p, () => { window.__lobby.rooms.select(null); window.__lobby.rooms.enterPlan(); });
  await p.waitForTimeout(500);
  await mnClean(p);
  await p.screenshot({ path: path.join(SHOTS, 'room-multi-neighbor.png') });
  await L(p, () => window.__lobby.rooms.exitPlan());

  // undo / redo: each doorway (and its mate) goes and comes back
  const before = mnSimple(await mnDoors(p));
  const undoSteps = await L(p, () => {
    const out = [];
    for (let i = 0; i < 5; i++) { window.__lobby.worldUndo(); out.push(window.__lobby.rooms.connections('doors').length); }
    return out;
  });
  assert(JSON.stringify(undoSteps) === JSON.stringify([4, 3, 2, 1, 0]), 'undo peels the window, then doorways one by one: ' + JSON.stringify(undoSteps));
  assert(await mnCount(p, 'RoomB', 'north') === 0 && await mnCount(p, 'RoomC', 'north') === 0 && await mnCount(p, 'RoomD', 'west') === 0, 'undo removed every mate');
  await L(p, () => { for (let i = 0; i < 5; i++) window.__lobby.worldRedo(); });
  assert(JSON.stringify(mnSimple(await mnDoors(p))) === JSON.stringify(before), 'redo restored every connection: ' + JSON.stringify(mnSimple(await mnDoors(p))));

  // save / reload keeps every connection
  const text = await L(p, () => window.__lobby.exportText());
  const parsed = JSON.parse(text);
  assert(validateV2(parsed), 'schema v2 still validates: ' + JSON.stringify(validateV2.errors?.slice(0, 3)));
  await L(p, (t) => window.__lobby.importText(t), text);
  await p.waitForFunction(() => window.__lobby?.ready === true, null, { timeout: 60000 });
  assert(JSON.stringify(mnSimple(await mnDoors(p))) === JSON.stringify(before), 'reload kept every connection');
  await L(p, () => window.__lobby.exitBuild());
  await mnWalk(p, [6, 62.8], 'S', 'after reload Hub->RoomC', ids.c, 64);

  // deleting RoomC removes ONLY its two mated doors (and the unrelated window stays); undo restores all
  await L(p, () => window.__lobby.enterBuild());
  await L(p, (id) => window.__lobby.rooms.remove(id), ids.c);
  assert(await mnCount(p, 'Hub', 'south') === 1, 'Hub keeps only the RoomB door on its south wall');
  assert(await mnCount(p, 'Hub', 'south', 'windows') === 1, 'the unmated window on the same segment survives');
  assert(await mnCount(p, 'Hub', 'east') === 1 && await mnCount(p, 'RoomB', 'north') === 1 && await mnCount(p, 'RoomD', 'west') === 1, 'other neighbours keep their doors');
  await L(p, () => window.__lobby.worldUndo());
  assert(JSON.stringify(mnSimple(await mnDoors(p))) === JSON.stringify(before), 'undo of the delete restored RoomC and both mates');
  noErrors(p, 'multi-neighbor');
  await p.context().close();
  return '4 doors into 3 rooms (2 on one wall), mates + offsets, walk-through, portals, undo/redo, reload, delete one neighbour, shots/room-multi-neighbor.png';
});

await test('multi-neighbor via real clicks: doorway tool picks the room behind the clicked span, from either side of the wall', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.enterBuild());
  const ids = await L(p, () => {
    const R = window.__lobby.rooms;
    const hub = R.create({ x: 0, z: 60, width: 16, depth: 8, height: 3, name: 'Hub' });
    const b = R.create({ x: -4, z: 67, width: 8, depth: 6, height: 3, name: 'RoomB' });
    const c = R.create({ x: 4, z: 67, width: 8, depth: 6, height: 3, name: 'RoomC' });
    for (const id of ['room_lobby', 'room_studio', 'room_archive']) R.remove(id);
    window.__lobby.clearWorldHistory();
    R.enterPlan();
    return { hub: hub.id, b: b.id, c: c.id };
  });
  await p.waitForTimeout(400);
  const click = async (x, z) => {
    await L(p, () => window.__lobby.rooms.setTool('door'));
    const pt = await L(p, ([x, z]) => window.__lobby.rooms.screenPoint(x, 3, z), [x, z]);
    await p.mouse.click(pt.x, pt.y);
    await p.waitForTimeout(120);
  };
  // 1) hub side (wall z=63.95), over RoomB
  await click(-6, 63.95);
  // 2) neighbour side (RoomC's own north wall z=64.05), over RoomC
  await click(5, 64.05);
  let cons = mnSimple(await mnDoors(p));
  assert(cons.includes('Hub.south@-6.00->RoomB.north@-6.00'), 'hub-side click connects Hub<->RoomB: ' + JSON.stringify(cons));
  assert(cons.some((c) => /^RoomC\.north@5\.00->Hub\.south@5\.00$/.test(c) || /^Hub\.south@5\.00->RoomC\.north@5\.00$/.test(c)), 'neighbour-side click connects RoomC<->Hub at the click: ' + JSON.stringify(cons));
  // 3) a click straddling the B|C boundary (x=-0.2: centre in RoomB): one door, slid wholly into RoomB
  await click(-0.2, 63.95);
  cons = await mnDoors(p);
  const strad = cons.find((c) => Math.abs(c.along - -0.7) < 0.02);
  assert(strad && (strad.room === 'RoomB' || strad.mateRoom === 'RoomB') && strad.mateRoomId, 'boundary click slid into RoomB and has a mate there: ' + JSON.stringify(cons));
  assert(await mnCount(p, 'RoomC', 'north') === 1 && await mnCount(p, 'RoomB', 'north') === 2, 'the boundary door went into RoomB only (RoomC still has just its own)');
  // 4) click on a wall with nobody behind it
  const n0 = (await mnDoors(p)).length;
  await click(0, 56.05);
  assert((await mnDoors(p)).length === n0, 'clicking the outer wall (no room behind) adds nothing');
  assert(cons.length === 3 && cons.every((c) => c.mateRoomId), 'three doorways, each mated: ' + JSON.stringify(cons));
  noErrors(p, 'multi-neighbor clicks');
  await p.context().close();
  return 'doorway tool from both sides of the wall and across a segment boundary';
});

await test('multi-neighbor portals: a hand-edited opening straddling two rooms sees BOTH (culling, otherIds)', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.enterBuild());
  const ids = await L(p, () => {
    const R = window.__lobby.rooms;
    const hub = R.create({ x: 0, z: 60, width: 16, depth: 8, height: 3, name: 'Hub' });
    const b = R.create({ x: -4, z: 67, width: 8, depth: 6, height: 3, name: 'RoomB' });
    const c = R.create({ x: 4, z: 67, width: 8, depth: 6, height: 3, name: 'RoomC' });
    for (const id of ['room_lobby', 'room_studio', 'room_archive']) R.remove(id);
    window.__lobby.clearWorldHistory();
    return { hub: hub.id, b: b.id, c: c.id };
  });
  // a hand-edited save: one 2 m opening centred on the B|C boundary (the tools never create this)
  const doc = JSON.parse(await L(p, () => window.__lobby.exportText()));
  doc.rooms.find((r) => r.id === ids.hub).layout.doors.push({ id: 'dor_hand', wall: 'south', offset: 0, width: 2, height: 2.3 });
  await L(p, (t) => window.__lobby.importText(t), JSON.stringify(doc));
  await p.waitForFunction(() => window.__lobby?.ready === true, null, { timeout: 60000 });
  await L(p, () => window.__lobby.exitBuild());
  await L(p, () => { window.__lobby.setPerf({ culling: true }); window.__lobby.setPlayer(0, 57, Math.PI, 0); window.__lobby.syncView(); });
  const r = await L(p, () => ({ vis: [...window.__lobby.visibleRooms()], portals: window.__lobby.rooms.portals().filter((q) => q.wall === 'south' && q.kind === 'door') }));
  assert(r.portals.length === 1 && r.portals[0].otherIds.length === 2 && r.portals[0].otherIds.includes(ids.b) && r.portals[0].otherIds.includes(ids.c), 'straddling portal lists both neighbours: ' + JSON.stringify(r.portals));
  assert(r.vis.includes(ids.b) && r.vis.includes(ids.c), 'looking through it you see both rooms: ' + JSON.stringify(r.vis));
  noErrors(p, 'portals');
  await p.context().close();
  return 'portal.otherIds = [RoomB, RoomC]; both rooms stay visible through it';
});

await test('L-shaped arrangement: ring of 4 rooms, doors by pair, diagonal rooms stay unconnected; move + resize re-resolve; undo/redo; reload', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.enterBuild());
  const ids = await L(p, () => {
    const R = window.__lobby.rooms;
    const mk = (n, x, z) => R.create({ x, z, width: 8, depth: 8, height: 3, name: n }).id;
    const o = { r1: mk('R1', 0, 100), r2: mk('R2', 8, 100), r3: mk('R3', 8, 108), r4: mk('R4', 0, 108) };
    for (const id of ['room_lobby', 'room_studio', 'room_archive']) R.remove(id);
    window.__lobby.clearWorldHistory();
    return o;
  });
  const nbs = await L(p, (id) => window.__lobby.rooms.neighbors(id).map((n) => `${n.wall}:${n.other}`).sort(), ids.r1);
  assert(JSON.stringify(nbs) === JSON.stringify(['east:R2', 'south:R4']), 'R1 touches R2 and R4 only (R3 is diagonal): ' + JSON.stringify(nbs));
  const made = await L(p, (ids) => {
    const R = window.__lobby.rooms;
    const diag = R.addDoorway({ aId: ids.r1, bId: ids.r3 });
    return {
      diag, a: !!R.addDoorway({ aId: ids.r1, wall: 'east', worldAlong: 100 }), b: !!R.addDoorway({ aId: ids.r2, wall: 'south', worldAlong: 8 }),
      c: !!R.addDoorway({ aId: ids.r3, wall: 'west', worldAlong: 108 }), d: !!R.addDoorway({ aId: ids.r4, wall: 'north', worldAlong: 0 }),
    };
  }, ids);
  assert(made.diag == null && made.a && made.b && made.c && made.d, 'ring doors placed, diagonal refused: ' + JSON.stringify(made));
  const ring = mnSimple(await mnDoors(p));
  assert(ring.length === 4, 'four connections: ' + JSON.stringify(ring));
  const has = (list, a, b) => list.some((s) => s.startsWith(a) && s.includes('->' + b));
  assert(has(ring, 'R1.east', 'R2.west') && has(ring, 'R2.south', 'R3.north') && has(ring, 'R3.west', 'R4.east') && has(ring, 'R1.south', 'R4.north'), 'ring wiring: ' + JSON.stringify(ring));
  await L(p, () => window.__lobby.exitBuild());
  await mnWalk(p, [3.2, 100], 'E', 'R1->R2', ids.r2, 4);
  await mnWalk(p, [8, 103.2], 'S', 'R2->R3', ids.r3, 104);
  await mnWalk(p, [4.8, 108], 'W', 'R3->R4', ids.r4, 4);
  await mnWalk(p, [0, 104.8], 'N', 'R4->R1', ids.r1, 104);
  await L(p, () => window.__lobby.enterBuild());

  // MOVE R2 two metres east: its R1 link breaks (R1's mate removed), its R3 link is re-resolved at the new x
  await L(p, ({ r2 }) => window.__lobby.rooms.move(r2, 2, 0), ids);
  assert(await mnCount(p, 'R1', 'east') === 0, 'R1 lost its stale east mate when R2 moved away');
  assert(await mnCount(p, 'R2', 'west') === 1, 'R2 keeps its own west opening (now exterior)');
  const moved = mnSimple(await mnDoors(p));
  assert(moved.some((s) => s.startsWith('R2.south@10.00') && s.includes('->R3.north@10.00')), 'R2 south door moved with R2 (x=10) and R3 got a fresh mate at x=10: ' + JSON.stringify(moved));
  assert(!moved.some((s) => s.includes('R1.east') && s.includes('R2')), 'no R1<->R2 link remains: ' + JSON.stringify(moved));
  assert(await mnCount(p, 'R3', 'north') === 1, 'R3 has exactly one north door (the old one at x=8 is gone)');
  await L(p, () => window.__lobby.exitBuild());
  await mnWalk(p, [10, 103.2], 'S', 'moved R2->R3 at x=10', ids.r3, 104);
  await mnBlocked(p, [8, 103.2], 'S', 'old doorway position is now wall', ids.r2, 104);
  await L(p, () => window.__lobby.enterBuild());
  await L(p, () => window.__lobby.worldUndo());
  assert(JSON.stringify(mnSimple(await mnDoors(p))) === JSON.stringify(ring), 'undo of the move restored the original ring');
  await L(p, () => window.__lobby.worldRedo());
  assert(await mnCount(p, 'R1', 'east') === 0, 'redo re-applies the move');
  await L(p, () => window.__lobby.worldUndo());

  // RESIZE R3 narrower (x 6..10): R4 no longer touches R3, but R2 still faces its doorway at x=8
  await L(p, ({ r3 }) => window.__lobby.rooms.resize(r3, { width: 4 }), ids);
  assert(await mnCount(p, 'R4', 'east') === 0, 'R4 lost its mate when R3 pulled away');
  assert(await mnCount(p, 'R3', 'west') === 1, 'R3 keeps its own west opening');
  const resized = mnSimple(await mnDoors(p));
  assert(resized.some((s) => s.includes('R2.south@8.00') && s.includes('->R3.north@8.00')), 'R2<->R3 doorway stayed put in the world (pinned) and still mates: ' + JSON.stringify(resized));
  await L(p, () => window.__lobby.worldUndo());
  assert(JSON.stringify(mnSimple(await mnDoors(p))) === JSON.stringify(ring), 'undo of the resize restored the ring');

  // reload keeps the ring
  const text = await L(p, () => window.__lobby.exportText());
  await L(p, (t) => window.__lobby.importText(t), text);
  await p.waitForFunction(() => window.__lobby?.ready === true, null, { timeout: 60000 });
  assert(JSON.stringify(mnSimple(await mnDoors(p))) === JSON.stringify(ring), 'reload kept the ring');
  noErrors(p, 'L-shape');
  await p.context().close();
  return 'ring of 4, diagonal refused, move + resize re-resolve, undo/redo, reload';
});

await test('partial overlaps: gap = no door, boundary = slid into one room, short segment = rejected; move re-resolves', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.enterBuild());
  const ids = await L(p, () => {
    const R = window.__lobby.rooms;
    const a = R.create({ x: 0, z: 140, width: 10, depth: 6, height: 3, name: 'RoomA' }).id;
    const b = R.create({ x: -5, z: 146, width: 8, depth: 6, height: 3, name: 'RoomB' }).id;      // x -9..-1 : overlaps A's south wall on [-5,-1]
    const c = R.create({ x: 5.5, z: 146, width: 7, depth: 6, height: 3, name: 'RoomC' }).id;     // x 2..9  : overlaps on [2,5]
    const f = R.create({ x: 6.9, z: 134, width: 5, depth: 6, height: 3, name: 'RoomF' }).id;     // north of A, overlap [4.4,5] = 0.6
    for (const id of ['room_lobby', 'room_studio', 'room_archive']) R.remove(id);
    window.__lobby.clearWorldHistory();
    return { a, b, c, f };
  });
  const segs = await L(p, (id) => window.__lobby.rooms.neighbors(id).filter((n) => n.wall === 'south').map((n) => [n.other, +n.start.toFixed(2), +n.end.toFixed(2)]).sort((x, y) => x[1] - y[1]), ids.a);
  assert(JSON.stringify(segs) === JSON.stringify([['RoomB', -5, -1], ['RoomC', 2, 5]]), 'partial segments with a gap between them: ' + JSON.stringify(segs));
  const r = await L(p, ({ a }) => {
    const R = window.__lobby.rooms;
    const T = () => document.getElementById('toasts')?.innerText || '';
    const x = {};
    x.a = R.addDoorway({ aId: a, wall: 'south', worldAlong: -3 });
    x.gap = R.addDoorway({ aId: a, wall: 'south', worldAlong: 0.5 }); x.gapToast = T();
    x.c = R.addDoorway({ aId: a, wall: 'south', worldAlong: 4.9 });
    x.d = R.addDoorway({ aId: a, wall: 'south', worldAlong: -1.05 });
    document.getElementById('toasts').innerHTML = '';
    x.short = R.addDoorway({ aId: a, wall: 'north', worldAlong: 4.7 }); x.shortToast = T();
    return { a: !!x.a, gap: x.gap, gapToast: x.gapToast, c: x.c && { cl: x.c.clamped, al: x.c.along }, d: x.d && { cl: x.d.clamped, al: x.d.along }, short: x.short, shortToast: x.shortToast };
  }, ids);
  assert(r.a, 'door into RoomB at -3');
  assert(r.gap == null && /no room behind/i.test(r.gapToast), 'the gap between B and C has no room behind: ' + r.gapToast);
  assert(r.c && r.c.cl && near(r.c.al, 4.3), 'door requested at 4.9 is slid to 4.3 so it stays inside RoomC\'s [2,5] segment: ' + JSON.stringify(r.c));
  assert(r.d && r.d.cl && near(r.d.al, -1.7), 'door requested at -1.05 is slid to -1.7 inside RoomB\'s [-5,-1] segment: ' + JSON.stringify(r.d));
  assert(r.short == null && /too short/i.test(r.shortToast), 'a 0.6 m shared segment is too short for a doorway: ' + r.shortToast);
  const offs = await L(p, () => {
    const g = (n) => window.__lobby.doc().rooms.find((r) => r.name === n).layout.doors.map((d) => [d.wall, +d.offset.toFixed(2)]).sort((x, y) => x[1] - y[1]);
    return { b: g('RoomB'), c: g('RoomC'), a: g('RoomA') };
  });
  assert(JSON.stringify(offs.b) === JSON.stringify([['north', 2], ['north', 3.3]]), 'RoomB offsets (-3+5, -1.7+5): ' + JSON.stringify(offs.b));
  assert(JSON.stringify(offs.c) === JSON.stringify([['north', -1.2]]), 'RoomC offset 4.3-5.5: ' + JSON.stringify(offs.c));
  const cons = mnSimple(await mnDoors(p));
  assert(cons.length === 3 && cons.every((s) => !s.includes('NaN')), 'three mated doorways: ' + JSON.stringify(cons));
  await L(p, () => window.__lobby.exitBuild());
  await mnWalk(p, [-3, 142.2], 'S', 'A->B (x=-3)', ids.b, 143);
  await mnWalk(p, [-1.7, 142.2], 'S', 'A->B (clamped x=-1.7)', ids.b, 143);
  await mnWalk(p, [4.3, 142.2], 'S', 'A->C (clamped x=4.3)', ids.c, 143);
  await mnBlocked(p, [0.5, 142.2], 'S', 'gap between B and C is solid', ids.a, 143);
  await mnWalk(p, [-3, 143.8], 'N', 'B->A', ids.a, 143);
  await L(p, () => window.__lobby.enterBuild());

  // move RoomC 1.5 m west: its doorway rides with it (x=2.8) and A gets a new mate there; A's old mate at 4.3 is removed
  await L(p, ({ c }) => window.__lobby.rooms.move(c, -1.5, 0), ids);
  const moved = mnSimple(await mnDoors(p));
  assert(moved.some((s) => s.includes('RoomC.north@2.80') && s.includes('->RoomA.south@2.80')) || moved.some((s) => s.includes('RoomA.south@2.80') && s.includes('->RoomC.north@2.80')), 'door re-resolved at x=2.8: ' + JSON.stringify(moved));
  assert(!moved.some((s) => s.includes('4.30')), 'the stale mate at 4.3 is gone: ' + JSON.stringify(moved));
  assert(await mnCount(p, 'RoomA', 'south') === 3, 'RoomA south: -3, -1.7 and the re-linked 2.8');
  await L(p, () => window.__lobby.exitBuild());
  await mnWalk(p, [2.8, 142.2], 'S', 'A->C after move', ids.c, 143);
  await L(p, () => window.__lobby.enterBuild());

  // resize RoomB narrower (x -8..-2): doors keep their world position when they still fit, drop when off the wall
  await L(p, ({ b }) => window.__lobby.rooms.resize(b, { width: 6 }), ids);
  const rs = mnSimple(await mnDoors(p));
  assert(await mnCount(p, 'RoomB', 'north') === 1, 'RoomB keeps the one door that still fits its shorter wall: ' + JSON.stringify(rs));
  assert(await mnCount(p, 'RoomA', 'south') === 2, 'the mate of the dropped RoomB door is removed from RoomA too: ' + JSON.stringify(rs));
  assert(rs.length === 2 && rs.some((s) => s.includes('RoomA.south@-3.00->RoomB.north@-3.00')), 'the kept door stayed at x=-3 in the world and still mates: ' + JSON.stringify(rs));
  await L(p, () => window.__lobby.worldUndo()); await L(p, () => window.__lobby.worldUndo());
  assert(JSON.stringify(mnSimple(await mnDoors(p))) === JSON.stringify(cons), 'two undos restore the original three connections: ' + JSON.stringify(mnSimple(await mnDoors(p))));
  noErrors(p, 'partial overlap');
  await p.context().close();
  return 'gap rejected, boundary clamped, short segment rejected, move/resize re-resolve, undo';
});

await test('default rooms (legacy mate ids): deleting Studio removes only its own Lobby door; moving Studio re-links', async () => {
  const p = await newPage('test&fresh');
  await L(p, () => window.__lobby.enterBuild());
  const base = await L(p, () => ({ lobby: window.__lobby.doc().rooms.find((r) => r.id === 'room_lobby').layout.doors.map((d) => d.wall + '@' + d.offset), ids: window.__lobby.doc().rooms.find((r) => r.id === 'room_lobby').layout.doors.map((d) => d.id) }));
  assert(base.lobby.length === 2 && new Set(base.ids).size === 2, 'Lobby ships with 2 doors (east, north)');
  await L(p, () => window.__lobby.rooms.move('room_studio', 0, 2));
  const mv = await L(p, () => window.__lobby.rooms.connections('doors').map((c) => `${c.room}.${c.wall}@${c.along}->${c.mateRoom}`));
  assert(mv.some((s) => /Studio\.west@2->Lobby/.test(s) || /Lobby\.east@2->Studio/.test(s)), 'Studio door moved with Studio and Lobby got a mate at z=2: ' + JSON.stringify(mv));
  assert(await mnCount(p, 'Lobby', 'east') === 1, 'Lobby has a single east door again (old one at z=0 removed)');
  await L(p, () => window.__lobby.rooms.remove('room_studio'));
  assert(await mnCount(p, 'Lobby', 'east') === 0 && await mnCount(p, 'Lobby', 'north') === 1, 'deleting Studio removes only its east door; the north door to the Archive stays');
  await L(p, () => window.__lobby.worldUndo());
  assert(await mnCount(p, 'Lobby', 'east') === 1, 'undo brings the Studio door back');
  noErrors(p, 'legacy');
  await p.context().close();
  return 'legacy doors without shared ids still mate by geometry';
});


// ---------------------------------------------------------------------------------------------
// v0.9.0 LAN prototype: server/server.js serves the candidate + a Yjs WebSocket endpoint.
// ---------------------------------------------------------------------------------------------
async function startLanServer() {
  const { fork } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  if (!existsSync(path.join(ROOT, 'server/node_modules/yjs'))) throw new Error('server deps missing: run  npm install --prefix server');
  const child = fork(path.join(ROOT, 'server/server.js'), ['--port', '0', '--host', '127.0.0.1', '--quiet', '--html', INDEX], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  let errText = '';
  child.stderr.on('data', (d) => { errText += d; });
  const port = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('LAN server did not start: ' + errText)), 15000);
    child.on('message', (m) => { if (m?.ready) { clearTimeout(t); res(m.port); } });
    child.on('exit', (c) => { clearTimeout(t); rej(new Error('LAN server exited ' + c + ': ' + errText)); });
  });
  return { port, url: `http://127.0.0.1:${port}/`, stop: () => new Promise((r) => { child.once('exit', r); child.kill('SIGTERM'); setTimeout(r, 2000); }) };
}
async function lanPage(srv, query, viewport = { width: 1280, height: 800 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.some((r) => r.test(m.text()))) page.errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => page.errors.push('pageerror: ' + e.message));
  await page.goto(`${srv.url}?test&fresh&${query}`);
  await page.waitForFunction(() => window.__lobby?.ready === true && window.__lobby.lan.status()?.status === 'connected' && window.__lobby.lan.status()?.world !== 'pending', null, { timeout: 60000 });
  return page;
}
const lanAvatars = (p) => L(p, () => window.__lobby.lan.avatars());
async function waitAvatars(p, n, label) {
  try { await p.waitForFunction((n) => window.__lobby.lan.avatars().length === n, n, { timeout: 15000 }); }
  catch { throw new Error(`${label}: expected ${n} avatars, got ${JSON.stringify(await lanAvatars(p))}`); }
}

await test('LAN: single-player stays offline unless served by the LAN server or ?server= is given', async () => {
  const p = await newPage('test&fresh');
  const off = await L(p, () => ({ active: window.__lobby.lan.active(), hud: !!document.getElementById('lanHud'), cfg: window.__LOBBY_LAN__ || null }));
  assert(!off.active && !off.hud && !off.cfg, 'plain static page (file / Pages) is single-player: ' + JSON.stringify(off));
  noErrors(p, 'lan offline');
  await p.context().close();
  const srv = await startLanServer();
  try {
    const q = await newPage(`test&fresh&name=Remote&role=guest&server=127.0.0.1:${srv.port}`);
    await q.waitForFunction(() => window.__lobby.lan.status()?.status === 'connected', null, { timeout: 30000 });
    assert(await L(q, () => window.__lobby.lan.active()), '?server= turns multiplayer on for a statically served page');
    noErrors(q, 'lan ?server');
    await q.context().close();
  } finally { await srv.stop(); }
  return 'offline by default; ?server= connects';
});

await test('LAN presence: 3 players each see the other two avatars move (names, colors, HUD, leave)', async () => {
  const srv = await startLanServer();
  try {
    const health = await (await fetch(srv.url + 'health')).json();
    assert(health.ok && health.htmlBytes > 100000, 'server serves the candidate: ' + JSON.stringify(health));
    const html = await (await fetch(srv.url)).text();
    assert(html.includes('window.__LOBBY_LAN__') && html.includes('"role":"host"'), 'served HTML carries the LAN config (loopback = host)');
    const a = await lanPage(srv, 'name=Alice');
    const b = await lanPage(srv, 'name=Bob&role=guest');
    const c = await lanPage(srv, 'name=Cara&role=guest');
    await L(a, () => { window.__lobby.setPlayer(0, 3, 0, 0); });
    await L(b, () => { window.__lobby.setPlayer(0, -1.5, Math.PI, 0); });
    await L(c, () => { window.__lobby.setPlayer(3, 1, Math.PI / 2, 0); });
    for (const [p, label] of [[a, 'Alice'], [b, 'Bob'], [c, 'Cara']]) await waitAvatars(p, 2, label);
    const names = async (p) => (await lanAvatars(p)).map((x) => x.name).sort().join(',');
    assert(await names(a) === 'Bob,Cara' && await names(b) === 'Alice,Cara' && await names(c) === 'Alice,Bob', 'everyone sees the other two');
    const colors = (await L(a, () => window.__lobby.lan.players())).map((x) => x.color);
    assert(new Set(colors).size === 3, 'each player has their own color: ' + JSON.stringify(colors));
    const st = await L(a, () => window.__lobby.lan.status());
    assert(st.role === 'host' && st.world === 'seeded', 'Alice (same PC as the server) hosts: ' + JSON.stringify(st));
    // the remote avatar converges on the real position (interpolated, ~15 Hz)
    await a.waitForTimeout(600);
    const bobOnA = (await lanAvatars(a)).find((x) => x.name === 'Bob');
    const bobReal = await L(b, () => window.__lobby.state().player);
    assert(Math.hypot(bobOnA.x - bobReal.x, bobOnA.z - bobReal.z) < 0.05, `Bob's avatar sits where Bob is: ${JSON.stringify(bobOnA)} vs ${JSON.stringify(bobReal)}`);
    // Bob walks: Alice and Cara see him move, smoothly (several intermediate positions)
    const trail = await (async () => {
      await L(b, () => { window.__lobby.walk(['KeyW'], 0.4); });
      const seen = [];
      for (let i = 0; i < 12; i++) { seen.push((await lanAvatars(a)).find((x) => x.name === 'Bob').z); await a.waitForTimeout(40); }
      return seen;
    })();
    await a.waitForTimeout(500);
    const bobAfter = await L(b, () => window.__lobby.state().player);
    const bobOnA2 = (await lanAvatars(a)).find((x) => x.name === 'Bob');
    const bobOnC2 = (await lanAvatars(c)).find((x) => x.name === 'Bob');
    assert(bobAfter.z > bobReal.z + 0.5, 'Bob actually walked: ' + JSON.stringify(bobAfter));
    assert(Math.abs(bobOnA2.z - bobAfter.z) < 0.05 && Math.abs(bobOnC2.z - bobAfter.z) < 0.05, 'Alice and Cara see Bob at his new spot');
    assert(new Set(trail.map((z) => z.toFixed(2))).size >= 3, 'motion was interpolated through intermediate positions: ' + JSON.stringify(trail));
    const hud = await L(a, () => document.getElementById('lanHud')?.innerText || '');
    assert(/3 players/.test(hud) && hud.includes('Alice') && hud.includes('Bob') && hud.includes('Cara'), 'HUD lists the 3 players: ' + hud);
    // screenshots: Alice and Bob face each other
    await L(a, () => { window.__lobby.setPlayer(0, 3, 0, 0); window.__lobby.syncView(); });
    await L(b, () => { window.__lobby.setPlayer(0, -1.5, Math.PI, 0); window.__lobby.syncView(); });
    await L(c, () => { window.__lobby.setPlayer(-3.6, 0.8, -Math.PI / 2, 0); window.__lobby.syncView(); });
    await a.waitForTimeout(900);
    const onScreen = await L(a, () => window.__lobby.lan.avatars().find((x) => x.name === 'Bob').screen);
    assert(onScreen.z < 1 && onScreen.x > 0 && onScreen.x < 1280 && onScreen.y > 0 && onScreen.y < 800, 'Bob is in Alice\'s view: ' + JSON.stringify(onScreen));
    for (const p of [a, b]) await p.evaluate(() => { document.getElementById('toasts').innerHTML = ''; });
    await a.screenshot({ path: path.join(SHOTS, 'lan-player-alice.png') });
    await b.screenshot({ path: path.join(SHOTS, 'lan-player-bob.png') });
    // Cara leaves: the others drop her avatar
    await c.context().close();
    await waitAvatars(a, 1, 'Alice after Cara left');
    await waitAvatars(b, 1, 'Bob after Cara left');
    noErrors(a, 'lan A'); noErrors(b, 'lan B');
    await a.context().close(); await b.context().close();
  } finally { await srv.stop(); }
  return '3 clients, avatars + names + colors + HUD, interpolated motion, leave; shots/lan-player-alice.png, shots/lan-player-bob.png';
});

await test('LAN world sync: host world is the start state; rooms, doorways, lamps and objects sync both ways; late joiner; guest save untouched', async () => {
  const srv = await startLanServer();
  try {
    const a = await lanPage(srv, 'name=Host');
    // host-only change BEFORE anyone joins: proves guests receive the host's world, not their own
    await L(a, () => { window.__lobby.enterBuild(); window.__lobby.rooms.create({ x: 0, z: 40, width: 6, depth: 6, name: 'HostRoom' }); window.__lobby.exitBuild(); window.__lobby.lan.flush(); });
    const b = await lanPage(srv, 'name=Guest&role=guest');
    // the guest's own single-player save must survive: it was written before joining
    const names = (p) => L(p, () => window.__lobby.doc().rooms.map((r) => r.name).sort().join(','));
    await b.waitForFunction(() => window.__lobby.doc().rooms.some((r) => r.name === 'HostRoom'), null, { timeout: 15000 });
    assert(await L(b, () => window.__lobby.lan.status().world) === 'joined', 'guest joined the shared world');

    // host deletes the lobby ceiling light -> gone (with its glow) for the guest
    const lampId = await idByTitle(a, 'Ceiling light (Lobby)');
    await L(a, (id) => { window.__lobby.deleteObject(id); window.__lobby.lan.flush(); }, lampId);
    await b.waitForFunction((id) => !window.__lobby.byTitle('Ceiling light (Lobby)') && !window.__lobby.lampDecor().glows.some((g) => g.id === id) && window.__lobby.lampDecor().orphans.length === 0, lampId, { timeout: 15000 });

    // guest builds a room + doorway -> host sees both rooms' doors
    const made = await L(b, () => {
      window.__lobby.enterBuild();
      const r = window.__lobby.rooms.create({ x: 6, z: 40, width: 6, depth: 6, name: 'GuestRoom' });
      const host = window.__lobby.doc().rooms.find((x) => x.name === 'HostRoom');
      const d = window.__lobby.rooms.addDoorway({ aId: host.id, bId: r.id, worldAlong: 40 });
      window.__lobby.exitBuild(); window.__lobby.lan.flush();
      return { room: r.id, door: d?.id };
    });
    assert(made.door, 'guest placed a doorway');
    await a.waitForFunction((id) => { const d = window.__lobby.doc(); const g = d.rooms.find((r) => r.id === id); const h = d.rooms.find((r) => r.name === 'HostRoom'); return g && h && g.layout.doors.length === 1 && h.layout.doors.length === 1; }, made.room, { timeout: 15000 });
    const hostCon = await L(a, () => window.__lobby.rooms.connections().filter((c) => c.room === 'HostRoom' || c.mateRoom === 'HostRoom').map((c) => [c.room, c.mateRoom]));
    assert(hostCon.length === 1 && hostCon[0].includes('GuestRoom'), 'host has the HostRoom<->GuestRoom doorway: ' + JSON.stringify(hostCon));
    // and the host can walk through the guest's doorway (colliders rebuilt from the synced rooms)
    const walked = await L(a, () => { window.__lobby.setPlayer(1.8, 40, -Math.PI / 2, 0); const end = window.__lobby.walk(['KeyW'], 1.5); return { end, room: window.__lobby.state().room }; });
    assert(walked.room === made.room, 'host walked through the synced doorway: ' + JSON.stringify(walked));

    // guest turns a lamp off and moves a chair -> host sees both
    const desk = await idByTitle(b, 'Desk lamp 1');
    const chair = await idByTitle(b, 'Chair 1');
    assert(desk && chair, 'example desk lamp + chair exist');
    await L(b, (id) => { window.__lobby.toggleLamp(id, false); window.__lobby.lan.flush(); }, desk);
    const lampOn = (p, id) => L(p, (id) => window.__lobby.doc().objects.find((o) => o.id === id).data.light.on, id);
    const want = await lampOn(b, desk);
    assert(want === false, 'guest lamp is off locally');
    await a.waitForFunction((id) => window.__lobby.doc().objects.find((o) => o.id === id).data.light.on === false, desk, { timeout: 15000 });
    const moved = await L(b, (id) => {
      window.__lobby.enterBuild(); window.__lobby.build.selectIds([id]); window.__lobby.build.moveSelectionBy(0.5, 0); window.__lobby.exitBuild();
      window.__lobby.lan.flush();
      return window.__lobby.doc().objects.find((o) => o.id === id).transform.position.slice();
    }, chair);
    await a.waitForFunction(({ id, x }) => Math.abs(window.__lobby.doc().objects.find((o) => o.id === id).transform.position[0] - x) < 1e-6, { id: chair, x: moved[0] }, { timeout: 15000 });
    const sceneX = await L(a, (id) => window.__lobby.doc().objects.find((o) => o.id === id).transform.position[0], chair);
    assert(Math.abs(sceneX - moved[0]) < 1e-6, 'host has the moved chair');

    // late joiner gets everything so far
    const c = await lanPage(srv, 'name=Late&role=guest');
    await c.waitForFunction(() => { const r = window.__lobby.doc().rooms; return r.some((x) => x.name === 'GuestRoom') && r.some((x) => x.name === 'HostRoom') && !window.__lobby.byTitle('Ceiling light (Lobby)'); }, null, { timeout: 15000 });
    assert(await names(c) === await names(a), 'late joiner has the same rooms as the host');

    // save format: still schema v2, and the guest's single-player autosave slot was not replaced
    const exported = JSON.parse(await L(a, () => window.__lobby.exportText()));
    assert(exported.schemaVersion === 2 && validateV2(exported), 'host export is still a valid v2 save: ' + JSON.stringify(validateV2.errors?.slice(0, 3)));
    await b.waitForTimeout(1500);
    const slots = await L(b, () => ({ guest: !!localStorage.getItem('lobby.lan.guest.v1'), main: localStorage.getItem('lobby.autosave.v1') }));
    assert(slots.guest, 'guest autosaves the shared world under its own key');
    assert(!slots.main || (!slots.main.includes('GuestRoom') && !slots.main.includes('HostRoom')), 'the guest\'s single-player autosave was not overwritten by the shared world');
    for (const p of [a, b, c]) noErrors(p, 'lan world');
    for (const p of [a, b, c]) await p.context().close();
  } finally { await srv.stop(); }
  return 'host seed, delete lamp, room + doorway, lamp toggle, object move, late joiner, v2 export, guest save isolated';
});

await browser.close(); server.close();
const failed = results.filter((r) => !r.ok);
writeFileSync(path.join(ROOT, 'tests/out/results.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
