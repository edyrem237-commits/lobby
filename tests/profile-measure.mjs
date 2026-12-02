// Standalone profiler: LOBBY_HTML=... node tests/profile-measure.mjs
// Writes tests/out/profile-<tag>.json. Never invents numbers.
import { chromium } from 'playwright-core';
import http from 'node:http';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const INDEX = path.resolve(ROOT, process.env.LOBBY_HTML || 'index.html');
const INDEX_REL = path.relative(ROOT, INDEX).split(path.sep).join('/');
const TAG = process.env.PROFILE_TAG || 'baseline';
const GPU = process.env.PROFILE_GPU === '1';
mkdirSync(path.join(ROOT, 'tests/out'), { recursive: true });

const server = http.createServer((req, res) => {
  const u = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const rel = (u === '/' || u === '/index.html') ? INDEX_REL : u;
  const f = path.join(ROOT, rel);
  try { const b = readFileSync(f); res.writeHead(200, { 'content-type': f.endsWith('.html') ? 'text/html' : 'application/octet-stream' }); res.end(b); } catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, r));
const BASE = `http://127.0.0.1:${server.address().port}/${INDEX_REL}`;

const args = GPU
  ? ['--ignore-gpu-blocklist', '--enable-gpu', '--use-gl=angle', '--use-angle=gl-egl']
  : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
if (process.env.PROFILE_NO_VSYNC === '1') args.push('--disable-frame-rate-limit', '--disable-gpu-vsync');

const browser = await chromium.launch({ executablePath: CHROME, args });
const out = { tag: TAG, gpu: GPU, html: INDEX_REL, args, at: new Date().toISOString(), scenarios: [] };

async function open(query) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${BASE}?${query}`);
  await page.waitForFunction(() => window.__lobby?.ready === true, null, { timeout: 60000 });
  await page.waitForTimeout(400);
  return { ctx, page, errors };
}

async function gpuInfo(page) {
  return page.evaluate(() => {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (!gl) return { vendor: 'none', renderer: 'none' };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      vendor: ext ? gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      dpr: window.devicePixelRatio,
      pr: window.__lobby?.perf?.()?.pixelRatio,
      quality: window.__lobby?.perf?.()?.quality,
    };
  });
}

async function scenario(name, fn) {
  try {
    const data = await fn();
    out.scenarios.push({ name, ok: true, ...data });
    console.log('✔', name, JSON.stringify(data.frames || data).slice(0, 280));
  } catch (e) {
    out.scenarios.push({ name, ok: false, error: e.message });
    console.log('✘', name, e.message);
  }
}

const { ctx, page } = await open('test&fresh');
out.gpuInfo = await gpuInfo(page);

await scenario('default-lobby-standing-continuous', async () => {
  await page.evaluate(() => window.__lobby.setPlayer(0, 3, 0, 0));
  await page.waitForTimeout(200);
  const frames = await page.evaluate(() => window.__lobby.frames(90));
  const perf = await page.evaluate(() => window.__lobby.perf());
  return { frames, perf, fps: frames.avgMs ? 1000 / frames.avgMs : 0 };
});

await scenario('default-lobby-walking-continuous', async () => {
  await page.evaluate(() => { window.__lobby.setPlayer(0, 4, 0, 0); });
  // walk via rAF-forced frames while stepping? frames() already forces render.
  // Use walk() then measure standing? Better: held W during frames is hard.
  // Measure after a walk burst, then 60 continuous frames while script-walking:
  const frames = await page.evaluate(() => {
    const L = window.__lobby;
    L.setForceRender?.(true);
    const start = performance.now();
    return L.frames(60).then((f) => {
      // also walk 1 second at 60 Hz in one shot for CPU cost of movement
      const moved = L.walk(['KeyW'], 1);
      return { ...f, walkAfter: moved, wall: performance.now() - start };
    });
  });
  return { frames, fps: frames.avgMs ? 1000 / frames.avgMs : 0 };
});

await scenario('idle-ondemand', async () => {
  await page.evaluate(() => window.__lobby.setPlayer(0, 3, 0, 0));
  const a = await page.evaluate(() => window.__lobby.perf());
  await page.waitForTimeout(1000);
  const b = await page.evaluate(() => window.__lobby.perf());
  return {
    renderDelta: b.renderCount - a.renderCount,
    skippedDelta: (b.skipped || 0) - (a.skipped || 0),
    before: a, after: b,
  };
});

await scenario('quality-low-vs-high', async () => {
  const low = await page.evaluate(async () => {
    window.__lobby.setQuality('low');
    await new Promise((r) => setTimeout(r, 200));
    const f = await window.__lobby.frames(45);
    return { frames: f, perf: window.__lobby.perf(), fps: 1000 / f.avgMs };
  });
  const high = await page.evaluate(async () => {
    window.__lobby.setQuality('high');
    await new Promise((r) => setTimeout(r, 200));
    const f = await window.__lobby.frames(45);
    return { frames: f, perf: window.__lobby.perf(), fps: 1000 / f.avgMs };
  });
  await page.evaluate(() => window.__lobby.setQuality('medium'));
  return { low, high };
});

await ctx.close();

const stress = await open('test&fresh&stress=200');
await scenario('stress-200-papers', async () => {
  await stress.page.evaluate(() => window.__lobby.setPlayer(0, 4.4, 0, -0.25));
  await stress.page.waitForTimeout(500);
  const frames = await stress.page.evaluate(() => window.__lobby.frames(90));
  const perf = await stress.page.evaluate(() => window.__lobby.perf());
  return { frames, perf, fps: frames.avgMs ? 1000 / frames.avgMs : 0, papers: await stress.page.evaluate(() => window.__lobby.state().papers) };
});
await stress.ctx.close();

await browser.close();
server.close();
const dest = path.join(ROOT, 'tests/out', `profile-${TAG}.json`);
writeFileSync(dest, JSON.stringify(out, null, 2));
console.log('wrote', dest);
