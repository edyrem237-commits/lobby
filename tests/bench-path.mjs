// Camera-path benchmark for Lobby. Usage:
//   node tests/bench-path.mjs [htmlPath] [--label v0.5.0] [--stress]
// Serves the repo and measures frames() at fixed viewpoints (and a short walk).
import { chromium } from 'playwright-core';
import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const htmlArg = process.argv.find((a) => a.endsWith('.html'));
const label = (process.argv.find((a, i, arr) => arr[i - 1] === '--label')) || (htmlArg ? path.basename(htmlArg) : 'current');
const stress = process.argv.includes('--stress');
const htmlPath = htmlArg ? path.resolve(htmlArg) : path.join(ROOT, 'index.html');

const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  let f;
  if (u === '/' || u === '/index.html') f = htmlPath;
  else f = path.join(ROOT, u);
  try {
    const b = readFileSync(f);
    res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : 'application/octet-stream' });
    res.end(b);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
const qs = stress ? 'test&fresh&stress=200' : 'test&fresh';
const url = `http://127.0.0.1:${port}/index.html?${qs}`;

const browser = await chromium.launch({ executablePath: CHROME, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.error('pageerror', e));
await page.goto(url);
await page.waitForFunction(() => window.__lobby?.ready === true, { timeout: 60000 });
await page.evaluate(() => window.__lobby.enableTestMode?.() || 0);
await page.evaluate(() => {
  if (window.__lobby.setPerf) window.__lobby.setPerf({ adaptiveRes: false, pixelRatioCap: 1.5 });
});
await page.waitForTimeout(400);

const L = (fn, ...args) => page.evaluate(fn, ...args);

// Same viewpoints for before/after. yaw 0 looks toward -Z (archive door is north).
const views = [
  { name: 'lobby-default', x: 0, z: 3.4, yaw: 0, pitch: -0.05 },
  { name: 'lobby-table', x: 0.3, z: 2.4, yaw: 0.15, pitch: -0.35 },
  { name: 'lobby-through-studio-door', x: 3.6, z: 0, yaw: -Math.PI / 2, pitch: 0.05 },
  { name: 'studio', x: 11, z: 0, yaw: Math.PI / 2, pitch: -0.05 },
  { name: 'lobby-through-archive-door', x: -3, z: -2.8, yaw: 0, pitch: 0.05 },
  { name: 'archive', x: 0, z: -10, yaw: Math.PI, pitch: -0.05 },
];

const results = [];
for (const v of views) {
  await L((v) => { window.__lobby.setPlayer(v.x, v.z, v.yaw, v.pitch); }, v);
  await page.waitForTimeout(200);
  const f = await L(() => window.__lobby.frames(60));
  const st = await L(() => window.__lobby.state());
  results.push({
    view: v.name,
    avgMs: f.avgMs, maxMs: f.maxMs, updateMs: f.updateMs,
    fps: 1000 / f.avgMs,
    drawCalls: f.drawCalls, triangles: f.triangles,
    textures: f.textures, geometries: f.geometries,
    room: st.roomName, objects: st.objects,
  });
  console.log(`${v.name}: ${f.avgMs.toFixed(2)} ms (${(1000 / f.avgMs).toFixed(1)} fps)  draws=${f.drawCalls} tris=${f.triangles} room=${st.roomName}`);
}

// short walk along +X then -Z to include motion cost
await L(() => window.__lobby.setPlayer(0, 3.4, 0, 0));
const walk = await L(() => {
  const t0 = performance.now();
  window.__lobby.walk(['KeyW'], 1.0);
  const t1 = performance.now();
  return { walkMs: t1 - t0, end: window.__lobby.state().player };
});
const afterWalk = await L(() => window.__lobby.frames(45));
results.push({
  view: 'after-walk',
  avgMs: afterWalk.avgMs, maxMs: afterWalk.maxMs, updateMs: afterWalk.updateMs,
  fps: 1000 / afterWalk.avgMs,
  drawCalls: afterWalk.drawCalls, triangles: afterWalk.triangles,
  textures: afterWalk.textures, geometries: afterWalk.geometries,
  walkMs: walk.walkMs,
});
console.log(`after-walk: ${afterWalk.avgMs.toFixed(2)} ms draws=${afterWalk.drawCalls} tris=${afterWalk.triangles}`);

const mean = (k) => results.reduce((s, r) => s + r[k], 0) / results.length;
const summary = {
  label, stress, htmlPath, viewport: '1280x800',
  notes: 'SwiftShader software WebGL (CPU). Numbers are relative, not a real GPU.',
  views: results,
  average: {
    avgMs: mean('avgMs'), fps: 1000 / mean('avgMs'),
    drawCalls: mean('drawCalls'), triangles: mean('triangles'),
    updateMs: mean('updateMs'),
  },
};
mkdirSync(path.join(ROOT, 'tests/out'), { recursive: true });
const out = path.join(ROOT, 'tests/out', `bench-${label.replace(/[^\w.-]+/g, '_')}${stress ? '-stress' : '-example'}.json`);
writeFileSync(out, JSON.stringify(summary, null, 2));
console.log('\nAVERAGE', JSON.stringify(summary.average, null, 2));
console.log('wrote', out);

await browser.close(); server.close();
