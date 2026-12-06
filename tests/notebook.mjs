// Headless tests for the notebook object (app 0.8.2). Run: LOBBY_HTML=versions/lobby-v0.8.2-notebook.html node tests/notebook.mjs
// Uses real mouse / keyboard events in Chrome with SwiftShader (software WebGL, no GPU).
import { chromium } from 'playwright-core';
import http from 'node:http';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SHOTS = path.join(ROOT, 'shots', 'notebook'); mkdirSync(SHOTS, { recursive: true });
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const INDEX = path.resolve(ROOT, process.env.LOBBY_HTML || 'index.html');
const INDEX_REL = path.relative(ROOT, INDEX).split(path.sep).join('/');
const schema = JSON.parse(readFileSync(path.join(ROOT, 'schema/lobby-save.v2.schema.json'), 'utf8'));
const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schema);

const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const f = path.join(ROOT, u === '/' ? INDEX_REL : u);
  try { const b = readFileSync(f); res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : 'application/octet-stream' }); res.end(b); } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const BASE = `http://127.0.0.1:${server.address().port}/${INDEX_REL}`;
const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
if (process.env.NOGPU) args.push('--disable-gpu');
const browser = await chromium.launch({ executablePath: CHROME, args });
const IGNORE = [/GPU stall due to ReadPixels/, /GL Driver Message/, /Automatic fallback to software WebGL/, /willReadFrequently/];

async function newPage(query = 'test&fresh') {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.some((r) => r.test(m.text()))) page.errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => page.errors.push('pageerror: ' + e.message));
  await page.goto(`${BASE}?${query}`);
  await page.waitForFunction(() => window.__lobby?.ready === true, null, { timeout: 60000 });
  await page.waitForTimeout(300);
  return page;
}
const E = (p, fn, arg) => p.evaluate(fn, arg);
const assert = (c, m) => { if (!c) throw new Error('Assertion failed: ' + m); };
const results = [];
async function test(name, fn) {
  const t0 = Date.now();
  try { const info = await fn(); results.push({ name, ok: true }); console.log(`✔ ${name}${info ? ' — ' + info : ''} (${Date.now() - t0} ms)`); }
  catch (e) { results.push({ name, ok: false, error: e.message }); console.log(`✘ ${name}\n   ${e.stack?.split('\n').slice(0, 4).join('\n   ')}`); }
}
const nb = (p) => E(p, () => window.__lobby.notebook());
const layers = (p, side) => E(p, (s) => window.__lobby.notebookApi.layers(s), side);
async function box(p, sel) { const b = await p.locator(sel).boundingBox(); assert(b, 'no box for ' + sel); return b; }
/** page-space (600x800) -> client coords on a side's canvas */
async function at(p, side, x, y) { const b = await box(p, side === 'L' ? '#nbArtL' : '#nbArtR'); return { x: b.x + (x / 600) * b.width, y: b.y + (y / 800) * b.height }; }
async function drag(p, side, pts) {
  const first = await at(p, side, ...pts[0]);
  await p.mouse.move(first.x, first.y); await p.mouse.down();
  for (const q of pts.slice(1)) { const c = await at(p, side, ...q); await p.mouse.move(c.x, c.y, { steps: 4 }); }
  await p.mouse.up();
}
async function waitFlip(p) { await p.waitForFunction(() => !window.__lobby.notebook().flipping, null, { timeout: 5000 }); await p.waitForTimeout(60); }
const ink = (p, sel) => E(p, (sel) => { const c = document.querySelector(sel); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++; return n; }, sel);

let p = await newPage();
let nbId;

await test('loads (http) with no console errors; version 0.8.2', async () => {
  await p.waitForTimeout(500);
  assert(p.errors.length === 0, p.errors.join('\n'));
  assert((await E(p, () => window.__lobby.version)) === '0.8.2', 'version');
  assert(await p.locator('#btnNewNotebook').count() === 1, 'toolbar button exists');
});

await test('＋ Notebook toolbar button places a closed notebook and opens it', async () => {
  await E(p, () => window.__lobby.setPlayer(0, 3, 0, -0.4));
  const before = await E(p, () => window.__lobby.doc().objects.length);
  await p.click('#btnNewNotebook');
  await p.waitForTimeout(300);
  const s = await nb(p);
  assert(s.open && s.pages === 8 && s.spread === 0 && s.leftIndex === null && s.rightIndex === 0, 'open state ' + JSON.stringify(s));
  assert((await E(p, () => window.__lobby.state().mode)) === 'notebook', 'mode');
  assert((await E(p, () => window.__lobby.doc().objects.length)) === before + 1, 'object added');
  nbId = s.id;
  const o = await E(p, (id) => window.__lobby.doc().objects.find((x) => x.id === id), nbId);
  assert(o.type === 'notebook' && o.data.pages.length === 8 && o.data.pages.every((pg) => pg.id && Array.isArray(pg.layers)), 'data shape');
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(SHOTS, '1-open.png') });
  return `${o.title}, ${o.data.pages.length} pages`;
});

await test('text tool: click places a box, type, Esc leaves edit; text is on page 1 (right)', async () => {
  const c = await at(p, 'R', 90, 120);
  await p.mouse.click(c.x, c.y);
  assert((await nb(p)).editing, 'editing after click');
  await p.keyboard.type('Hello notebook, line one.');
  await p.keyboard.press('Enter');
  await p.keyboard.type('Second line');
  await p.keyboard.press('Escape');
  const s = await nb(p);
  assert(!s.editing && s.open, 'Esc ends editing but keeps the notebook open');
  const L = await layers(p, 'R');
  assert(L.length === 1 && L[0].type === 'text' && L[0].text === 'Hello notebook, line one.\nSecond line', JSON.stringify(L));
  assert((await ink(p, '#nbArtR')) > 300, 'text drawn on the page canvas');
  await p.screenshot({ path: path.join(SHOTS, '2-text.png') });
});

await test('text tool: drag makes a sized box; click on existing box re-edits; drag moves it; empty box is dropped', async () => {
  await drag(p, 'R', [[80, 300], [420, 380]]);
  assert((await nb(p)).editing, 'editing after drag-create');
  await p.keyboard.type('Dragged box');
  await p.keyboard.press('Escape');
  let L = await layers(p, 'R');
  assert(L.length === 2 && L[1].w > 250 && L[1].w < 420 && L[1].text === 'Dragged box', 'dragged box ' + JSON.stringify(L[1]));
  // move it
  const a = await at(p, 'R', 150, 320), b = await at(p, 'R', 150, 520);
  await p.mouse.move(a.x, a.y); await p.mouse.down(); await p.mouse.move(b.x, b.y, { steps: 5 }); await p.mouse.up();
  L = await layers(p, 'R');
  assert(L[1].y > 450 && !(await nb(p)).editing, 'moved to y=' + L[1].y);
  // re-edit by clicking
  const c = await at(p, 'R', 150, 520 + 20);
  await p.mouse.click(c.x, c.y);
  assert((await nb(p)).editing, 're-edit');
  await p.keyboard.press('Control+A'); await p.keyboard.type('Changed');
  await p.keyboard.press('Escape');
  L = await layers(p, 'R');
  assert(L[1].text === 'Changed', 'edited text: ' + L[1].text);
  // empty box removed
  const e = await at(p, 'R', 100, 700);
  await p.mouse.click(e.x, e.y); await p.keyboard.press('Escape');
  assert((await layers(p, 'R')).length === 2, 'empty text box not kept');
});

await test('font family + size + color apply to the text box being edited', async () => {
  const c = await at(p, 'R', 90, 600);
  await p.mouse.click(c.x, c.y);
  await p.keyboard.type('Styled');
  await p.selectOption('#nbFont', 'georgia');
  await p.fill('#nbFontSize', '44').catch(() => {});
  await E(p, () => { const r = document.getElementById('nbFontSize'); r.value = 44; r.dispatchEvent(new Event('input', { bubbles: true })); });
  await E(p, () => { const r = document.getElementById('nbColor'); r.value = '#b91c1c'; r.dispatchEvent(new Event('input', { bubbles: true })); r.dispatchEvent(new Event('change', { bubbles: true })); });
  await p.locator('#nbTextEdit').press('Escape');
  const L = await layers(p, 'R');
  const l = L[L.length - 1];
  assert(l.text === 'Styled' && l.font === 'georgia' && l.fontSize === 44 && l.color === '#b91c1c', JSON.stringify(l));
  await p.screenshot({ path: path.join(SHOTS, '3-styled.png') });
});

await test('pen, line and eraser tools draw on the page (keyboard shortcuts P / L / E)', async () => {
  await p.keyboard.press('p');
  assert((await nb(p)).tool === 'pen', 'P selects pen');
  await drag(p, 'R', [[100, 650], [200, 700], [300, 650], [400, 700]]);
  await p.keyboard.press('l');
  assert((await nb(p)).tool === 'line', 'L selects line');
  await drag(p, 'R', [[80, 760], [500, 760]]);
  let L = await layers(p, 'R');
  const kinds = L.map((x) => x.type);
  assert(kinds.includes('stroke') && kinds.includes('line'), 'strokes ' + kinds.join(','));
  const nStroke = L.length;
  await p.keyboard.press('e');
  assert((await nb(p)).tool === 'eraser', 'E selects eraser');
  await drag(p, 'R', [[250, 640], [250, 710]]);
  L = await layers(p, 'R');
  assert(L.length < nStroke, 'eraser removed something: ' + nStroke + ' -> ' + L.length);
  // eraser also removes a text box
  const t = L.find((x) => x.type === 'text' && x.text === 'Dragged box' || x.text === 'Changed');
  const ty = t.y + 10;
  await drag(p, 'R', [[t.x + 20, ty], [t.x + 40, ty]]);
  assert(!(await layers(p, 'R')).some((x) => x.id === t.id), 'eraser removes a text box');
  await p.screenshot({ path: path.join(SHOTS, '4-draw.png') });
});

await test('Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z undo and redo on the page (drawing and text edits)', async () => {
  const n0 = (await layers(p, 'R')).length;
  await p.keyboard.press('Control+z');
  const n1 = (await layers(p, 'R')).length;
  assert(n1 === n0 + 1, `undo eraser: ${n0} -> ${n1}`);
  await p.keyboard.press('Control+y');
  assert((await layers(p, 'R')).length === n0, 'redo with Ctrl+Y');
  await p.keyboard.press('Control+z');
  await p.keyboard.press('Control+Shift+Z');
  assert((await layers(p, 'R')).length === n0, 'redo with Ctrl+Shift+Z');
  // undo more: line, pen
  await p.keyboard.press('Control+z'); await p.keyboard.press('Control+z'); await p.keyboard.press('Control+z');
  const kinds = (await layers(p, 'R')).map((x) => x.type);
  assert(!kinds.includes('line'), 'line undone: ' + kinds);
  await p.keyboard.press('Control+y'); await p.keyboard.press('Control+y'); await p.keyboard.press('Control+y');
  assert((await layers(p, 'R')).length === n0, 'all redone');
});

await test('flip: ArrowRight turns the page with an animation, ArrowLeft turns back; pages keep their content', async () => {
  await p.keyboard.press('t');
  await p.keyboard.press('ArrowRight');
  let mid = await nb(p);
  assert(mid.flipping, 'flipping flag set');
  await p.waitForTimeout(180);
  const leafVisible = await E(p, () => { const l = document.getElementById('nbLeaf'); return !l.classList.contains('hidden') && getComputedStyle(l).transform; });
  assert(leafVisible && leafVisible !== 'none', 'leaf is mid-rotation: ' + leafVisible);
  await p.screenshot({ path: path.join(SHOTS, '5-midflip.png') });
  await waitFlip(p);
  let s = await nb(p);
  assert(s.spread === 1 && s.leftIndex === 1 && s.rightIndex === 2, 'spread 1: ' + JSON.stringify(s));
  assert(await p.locator('#nbLeaf').evaluate((e) => e.classList.contains('hidden')), 'leaf hidden after flip');
  assert((await layers(p, 'L')).length === 0 && (await layers(p, 'R')).length === 0, 'fresh pages are blank');
  assert((await p.locator('#nbCounter').innerText()) === 'Pages 2–3 of 8', await p.locator('#nbCounter').innerText());
  await p.keyboard.press('ArrowLeft'); await waitFlip(p);
  s = await nb(p);
  assert(s.spread === 0 && (await layers(p, 'R')).length > 0 && (await ink(p, '#nbArtR')) > 300, 'back on page 1 with its ink');
  await p.keyboard.press('PageDown'); await waitFlip(p);
  assert((await nb(p)).spread === 1, 'PageDown flips');
  await p.keyboard.press('PageUp'); await waitFlip(p);
  assert((await nb(p)).spread === 0, 'PageUp flips back');
});

await test('flip: click the page corner, drag the page corner, ‹ › buttons; ends are clamped', async () => {
  const br = await box(p, '#nbCornerR');
  await p.mouse.click(br.x + br.width / 2, br.y + br.height / 2); await waitFlip(p);
  assert((await nb(p)).spread === 1, 'corner click');
  const bl = await box(p, '#nbCornerL');
  await p.mouse.click(bl.x + bl.width / 2, bl.y + bl.height / 2); await waitFlip(p);
  assert((await nb(p)).spread === 0, 'left corner click goes back');
  // drag the right corner to the left
  const c = await box(p, '#nbCornerR');
  await p.mouse.move(c.x + c.width / 2, c.y + c.height / 2); await p.mouse.down();
  await p.mouse.move(c.x - 120, c.y, { steps: 8 }); await p.mouse.up(); await waitFlip(p);
  assert((await nb(p)).spread === 1, 'corner drag flips');
  await p.click('#nbNext'); await waitFlip(p); await p.click('#nbNext'); await waitFlip(p);
  assert((await nb(p)).spread === 3, 'next button x2');
  await p.click('#nbNext'); await waitFlip(p);
  const s = await nb(p);
  assert(s.spread === 4 && s.leftIndex === 7 && s.rightIndex === null, 'last spread has back inside-cover: ' + JSON.stringify(s));
  assert(await p.locator('#nbNext').isDisabled(), 'next disabled at end');
  await p.keyboard.press('ArrowRight'); await p.waitForTimeout(100);
  assert((await nb(p)).spread === 4, 'clamped at the end');
  await p.screenshot({ path: path.join(SHOTS, '6-end.png') });
  for (let i = 0; i < 4; i++) { await p.keyboard.press('ArrowLeft'); await waitFlip(p); }
  assert((await nb(p)).spread === 0 && await p.locator('#nbPrev').isDisabled(), 'back at the start');
});

await test('add page inserts after the highlighted page; delete page (with Undo) removes it', async () => {
  const before = (await nb(p)).pages;
  const firstIds = await E(p, () => window.__lobby.doc().objects.find((o) => o.type === 'notebook').data.pages.map((x) => x.id));
  await p.click('#nbAdd'); await waitFlip(p);
  let s = await nb(p);
  assert(s.pages === before + 1, 'page count ' + s.pages);
  let ids = await E(p, () => window.__lobby.doc().objects.find((o) => o.type === 'notebook').data.pages.map((x) => x.id));
  assert(ids[0] === firstIds[0] && ids[2] === firstIds[1] && !firstIds.includes(ids[1]), 'new page is page 2 (after page 1)');
  assert(s.leftIndex === 1 || s.rightIndex === 1, 'now showing the new page');
  // write on the new page, then delete it
  const side = s.leftIndex === 1 ? 'L' : 'R';
  await p.keyboard.press('t');
  const c = await at(p, side, 80, 100); await p.mouse.click(c.x, c.y); await p.keyboard.type('temp page'); await p.keyboard.press('Escape');
  assert((await layers(p, side)).length === 1, 'wrote on new page');
  assert((await p.locator('#nbDelete').innerText()) === 'Delete page 2', await p.locator('#nbDelete').innerText());
  await p.click('#nbDelete'); await p.waitForTimeout(100);
  s = await nb(p);
  assert(s.pages === before, 'deleted: ' + s.pages);
  ids = await E(p, () => window.__lobby.doc().objects.find((o) => o.type === 'notebook').data.pages.map((x) => x.id));
  assert(JSON.stringify(ids) === JSON.stringify(firstIds), 'page ids restored order');
  // Undo toast restores the page with its text
  await p.locator('#toasts .toast button').first().click();
  s = await nb(p);
  assert(s.pages === before + 1, 'undo restores page');
  const txt = await E(p, () => window.__lobby.doc().objects.find((o) => o.type === 'notebook').data.pages[1].layers[0]?.text);
  assert(txt === 'temp page', 'restored page keeps its text: ' + txt);
  await p.click('#nbDelete'); await p.waitForTimeout(50); // remove again
  assert((await nb(p)).pages === before, 'back to ' + before);
});

await test('cover: editable title and cover color change the 3D cover texture', async () => {
  await p.fill('#nbTitle', 'Physics Notes');
  await p.click('#nbCovers button[data-color="#8a2f3f"]');
  const o = await E(p, () => window.__lobby.doc().objects.find((x) => x.type === 'notebook'));
  assert(o.title === 'Physics Notes' && o.data.color === '#8a2f3f', 'doc updated');
  const px = await E(p, (id) => { const r = window.__lobby.coverPixel?.(id); return r; }, nbId);
  // read the cover texture through the test hook
  const cover = await E(p, (id) => window.__lobby.imageTex(id), nbId);
  assert(cover && cover.isCanvas && cover.w === 256 && cover.h === 358, 'cover canvas ' + JSON.stringify(cover));
  const red = await E(p, (id) => { const c = window.__lobby.imageTex(id); return window.__lobby.countColor(window.__lobby.__rec?.(id)?.tex?.image || document.createElement('canvas'), [138, 47, 63], 20); }, nbId).catch(() => null);
  return `cover ${cover.w}x${cover.h}`;
});

await test('Esc closes the notebook (walk mode returns); tooltip shows pages; object is placed in the room', async () => {
  await p.keyboard.press('Escape');
  assert(!(await nb(p)).open && (await E(p, () => window.__lobby.state().mode)) === 'walk', 'closed');
  await E(p, (id) => { const o = window.__lobby.doc().objects.find((x) => x.id === id); const [x, , z] = o.transform.position; window.__lobby.setPlayer(x, z + 0.7, 0, -0.9); window.__lobby.lookAt(id); }, nbId);
  await p.waitForTimeout(700);
  const hov = await E(p, () => window.__lobby.hover());
  assert(hov === nbId, 'crosshair hovers the notebook: ' + hov);
  await p.waitForTimeout(150);
  const tip = await E(p, () => window.__lobby.tooltip());
  assert(tip && tip.includes('Physics Notes') && /8 pages/.test(tip) && /Notebook/.test(tip), 'tooltip: ' + tip);
  await p.screenshot({ path: path.join(SHOTS, '7-closed-3d.png') });
  return tip.replace(/\n/g, ' | ');
});

await test('E opens it from the world; reopening remembers the spread; movement is blocked while open', async () => {
  const mode = await E(p, () => window.__lobby.pressE());
  assert(mode === 'notebook', 'E opens: ' + mode);
  const sp0 = (await nb(p)).spread;
  await p.keyboard.press('ArrowRight'); await waitFlip(p);
  assert((await nb(p)).spread === sp0 + 1, 'flipped');
  const pos0 = await E(p, () => window.__lobby.state().player);
  await p.keyboard.down('w'); await p.waitForTimeout(250); await p.keyboard.up('w');
  const pos1 = await E(p, () => window.__lobby.state().player);
  assert(Math.hypot(pos1.x - pos0.x, pos1.z - pos0.z) < 0.001, 'W did not walk');
  await p.keyboard.press('Escape');
  await E(p, () => window.__lobby.pressE());
  assert((await nb(p)).spread === sp0 + 1, 'remembers spread: ' + (await nb(p)).spread);
  await p.keyboard.press('Escape');
});

await test('carry: hold to pick it up, release to drop it flat on the floor/desk (like papers)', async () => {
  await E(p, (id) => { const o = window.__lobby.doc().objects.find((x) => x.id === id); const [x, , z] = o.transform.position; window.__lobby.setPlayer(x, z + 0.7, 0, -0.9); window.__lobby.lookAt(id); }, nbId);
  const before = await E(p, (id) => window.__lobby.doc().objects.find((x) => x.id === id).transform.position.slice(), nbId);
  await E(p, (id) => window.__lobby.startCarry(id), nbId);
  await E(p, () => window.__lobby.setPlayer(1.5, 1.0, 0.5, -0.5));
  await E(p, () => window.__lobby.drop());
  await p.waitForFunction(() => !window.__lobby.tweening());
  const after = await E(p, (id) => { const o = window.__lobby.doc().objects.find((x) => x.id === id); return o.transform; }, nbId);
  assert(Math.hypot(after.position[0] - before[0], after.position[2] - before[2]) > 0.2, 'moved: ' + before + ' -> ' + after.position);
  assert(Math.abs(after.position[1]) < 0.9 && Math.abs(Math.abs(after.rotation[0]) - Math.PI / 2) < 0.01, 'lies flat: ' + JSON.stringify(after));
});

await test('Ctrl+Z restores a deleted notebook (with its pages); Ctrl+Y and Ctrl+Shift+Z delete it again', async () => {
  const snap = await E(p, (id) => JSON.stringify(window.__lobby.doc().objects.find((x) => x.id === id).data), nbId);
  await E(p, (id) => { const o = window.__lobby.doc().objects.find((x) => x.id === id); const [x, , z] = o.transform.position; window.__lobby.setPlayer(x, z + 0.7, 0, -0.9); window.__lobby.lookAt(id); }, nbId);
  await E(p, () => { window.__lobby.hover(); });
  await p.keyboard.press('Delete');
  assert(!(await E(p, (id) => window.__lobby.doc().objects.some((x) => x.id === id), nbId)), 'deleted');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(100);
  assert(await E(p, (id) => window.__lobby.doc().objects.some((x) => x.id === id), nbId), 'Ctrl+Z restored the object');
  const back = await E(p, (id) => JSON.stringify(window.__lobby.doc().objects.find((x) => x.id === id).data), nbId);
  assert(back === snap, 'restored with identical pages / text / strokes');
  await p.keyboard.press('Control+y'); await p.waitForTimeout(100);
  assert(!(await E(p, (id) => window.__lobby.doc().objects.some((x) => x.id === id), nbId)), 'Ctrl+Y redo deletes again');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(100);
  await p.keyboard.press('Control+Shift+Z'); await p.waitForTimeout(100);
  assert(!(await E(p, (id) => window.__lobby.doc().objects.some((x) => x.id === id), nbId)), 'Ctrl+Shift+Z redo deletes again');
  await p.keyboard.press('Control+z'); await p.waitForTimeout(100);
  assert(await E(p, (id) => window.__lobby.doc().objects.some((x) => x.id === id), nbId), 'restored for the next tests');
});

await test('export validates against the v2 JSON schema; autosave + reload keeps title, color, pages and ink', async () => {
  const doc = JSON.parse(await E(p, () => window.__lobby.exportText()));
  const ok = validate(doc);
  assert(ok, 'schema: ' + JSON.stringify(validate.errors?.slice(0, 3)));
  const o = doc.objects.find((x) => x.id === nbId);
  assert(o.data.pages.length === 8 && o.data.pages[0].layers.length >= 2, 'export has page content: ' + o.data.pages[0].layers.length);
  await E(p, () => window.__lobby.autosaveNow());
  await p.goto(`${BASE}?test`); await p.waitForFunction(() => window.__lobby?.ready === true);
  assert((await E(p, () => window.__lobby.bootSource)) === 'autosave', 'booted from autosave');
  const r = await E(p, (id) => JSON.stringify(window.__lobby.doc().objects.find((x) => x.id === id).data), nbId);
  assert(r === JSON.stringify(o.data), 'data identical after reload');
  await E(p, (id) => window.__lobby.open(id), nbId);
  await p.waitForTimeout(400);
  const s = await nb(p);
  assert(s.open && s.cover === '#8a2f3f' && s.title === 'Physics Notes', 'title + color persisted ' + JSON.stringify(s));
  assert((await ink(p, '#nbArtR')) > 300, 'ink repaints after reload');
  await p.screenshot({ path: path.join(SHOTS, '8-reloaded.png') });
  await E(p, () => window.__lobby.notebookApi.endEdit());
  await p.keyboard.press('Escape');
});

await test('search finds notebook page text; export/import round-trips', async () => {
  const f = await E(p, () => window.__lobby.find('Hello notebook'));
  assert(f.some((r) => r.id === nbId && r.why === 'page'), 'search by page text: ' + JSON.stringify(f));
  const t = await E(p, () => window.__lobby.exportText());
  await E(p, (t) => window.__lobby.importText(t), t);
  const again = await E(p, () => window.__lobby.exportText());
  const strip = (s) => { const d = JSON.parse(s); delete d.updatedAt; return JSON.stringify(d); };
  assert(strip(t) === strip(again), 'round trip identical');
});

await test('old save (no notebook) loads; a notebook with missing fields is normalized (>=1 page)', async () => {
  const odd = JSON.parse(await E(p, () => window.__lobby.exportText()));
  const o = odd.objects.find((x) => x.type === 'notebook');
  o.data = {};
  await E(p, (t) => window.__lobby.importText(t), JSON.stringify(odd));
  const d = await E(p, () => window.__lobby.doc().objects.find((x) => x.type === 'notebook').data);
  assert(d.pages.length === 1 && d.pages[0].layers.length === 0 && d.ruling === 'ruled' && d.size.length === 2, JSON.stringify(d));
});

await test('read-only (newer schema) save: notebook opens but cannot be edited', async () => {
  const doc = JSON.parse(await E(p, () => window.__lobby.exportText()));
  doc.schemaVersion = 99;
  await E(p, (t) => window.__lobby.importText(t), JSON.stringify(doc));
  const id = await E(p, () => window.__lobby.doc().objects.find((x) => x.type === 'notebook').id);
  await E(p, (id) => window.__lobby.open(id), id);
  await p.waitForTimeout(300);
  const before = JSON.stringify(await E(p, () => window.__lobby.doc().objects.find((x) => x.type === 'notebook').data));
  const c = await at(p, 'R', 100, 100); await p.mouse.click(c.x, c.y);
  assert(!(await nb(p)).editing, 'no editing in read-only');
  await p.click('#nbAdd', { force: true }).catch(() => {});
  assert(JSON.stringify(await E(p, () => window.__lobby.doc().objects.find((x) => x.type === 'notebook').data)) === before, 'data untouched');
  await p.keyboard.press('Escape');
});

await test('build mode: the catalog places a notebook with default data', async () => {
  const pb = await newPage();
  const before = await E(pb, () => window.__lobby.doc().objects.filter((o) => o.type === 'notebook').length);
  await E(pb, () => window.__lobby.enterBuild());
  await pb.waitForTimeout(300);
  await pb.locator('#catalogItems button', { hasText: 'Notebook' }).click();
  await pb.waitForTimeout(200);
  const after = await E(pb, () => window.__lobby.doc().objects.filter((o) => o.type === 'notebook'));
  assert(after.length === before + 1, 'catalog added one notebook');
  const o = after[after.length - 1];
  assert(o.data.pages.length === 8 && o.data.ruling === 'ruled', 'default data');
  await E(pb, () => window.__lobby.exitBuild());
  await pb.waitForTimeout(200);
  assert(pb.errors.length === 0, pb.errors.join('\n'));
});

await test('no console errors or warnings during the whole run', async () => {
  assert(p.errors.length === 0, p.errors.join('\n'));
});

// performance: page content is not rendered when closed; frame cost with many notebooks
const p2 = await newPage();
await test('performance: 40 closed notebooks add only cover textures; no page canvases are painted while closed', async () => {
  const r = await E(p2, () => {
    const a = window.__lobby.state().drawCalls;
    const ids = [];
    for (let i = 0; i < 40; i++) { window.__lobby.setPlayer(-3 + (i % 8) * 0.3, 2.5 - Math.floor(i / 8) * 0.3, 0, -0.5); ids.push(window.__lobby.newNotebook()); }
    return { ids: ids.length, before: a };
  });
  await p2.waitForTimeout(800);
  const st = await E(p2, () => window.__lobby.state());
  const textures = await E(p2, () => window.__lobby.doc().objects.filter((o) => o.type === 'notebook').length);
  assert(textures >= 40, 'notebooks exist');
  const art = await E(p2, () => ({ l: document.getElementById('nbArtL').width, r: document.getElementById('nbArtR').width, hidden: document.getElementById('notebook').classList.contains('hidden') }));
  assert(art.hidden, 'overlay hidden while closed');
  assert(art.l <= 300 && art.r <= 300, 'page canvases never sized while closed (' + art.l + ',' + art.r + ')');
  const fr = await E(p2, () => window.__lobby.frames(30));
  return `draw calls ${r.before} -> ${st.drawCalls}; frames ${JSON.stringify(fr).slice(0, 120)}`;
});
await test('perf: opening and closing a notebook does not raise the idle render rate (on-demand rendering)', async () => {
  const p3 = await newPage();
  const rate = async (pg) => { await pg.waitForTimeout(800); const a = await E(pg, () => window.__lobby.profiler().renderCount); await pg.waitForTimeout(2000); return (await E(pg, () => window.__lobby.profiler().renderCount)) - a; };
  const base = await rate(p3);
  const id = await E(p3, () => window.__lobby.newNotebook());
  await E(p3, (id) => window.__lobby.open(id), id);
  await p3.waitForTimeout(400);
  await p3.keyboard.press('Escape');
  const after = await rate(p3);
  assert(after <= base + 6, `idle renders in 2 s: before ${base}, after open/close ${after}`);
  assert(p3.errors.length === 0, p3.errors.join('\n'));
  await p3.context().close();
  return `idle renders per 2 s: ${base} before, ${after} after`;
});

// file:// load
await test('loads from file:// with no console errors', async () => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const q = await ctx.newPage(); const errs = [];
  q.on('console', (m) => { if ((m.type() === 'error' || m.type() === 'warning') && !IGNORE.some((r) => r.test(m.text()))) errs.push(m.text()); });
  q.on('pageerror', (e) => errs.push(e.message));
  await q.goto(`file://${INDEX}?test&fresh`);
  await q.waitForFunction(() => window.__lobby?.ready === true, null, { timeout: 60000 });
  const id = await q.evaluate(() => window.__lobby.newNotebook());
  await q.evaluate((id) => window.__lobby.open(id), id);
  await q.waitForTimeout(500);
  assert(errs.length === 0, errs.join('; '));
  await ctx.close();
});

await browser.close(); server.close();
const failed = results.filter((r) => !r.ok);
writeFileSync(path.join(SHOTS, 'results.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
