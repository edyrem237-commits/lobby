// quick visual check helper: node tests/shot.mjs "<js to eval>" out.png
import { chromium } from 'playwright-core';
const [code = '', out = 'shots/_q.png'] = process.argv.slice(2);
const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
const errs = [];
p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errs.push(m.type() + ': ' + m.text()); });
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
await p.goto('file:///workspace/lobby/index.html?test&fresh');
await p.waitForFunction(() => window.__lobby?.ready);
const r = await p.evaluate(`(async () => { const L = window.__lobby; ${code} })()`);
await p.waitForTimeout(800);
await p.screenshot({ path: out });
console.log(JSON.stringify(r)); console.log(errs.join('\n'));
await b.close();
