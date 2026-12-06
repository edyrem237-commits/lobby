// Font catalog: system faces, bundled offline woff2 subsets, and user-imported
// fonts stored as save assets + cached in the existing lobby IndexedDB kv store.
// Call loadFontsFor() / document.fonts.load before baking canvas textures so
// glyphs are not frozen in a fallback face.
import interWoff2 from '../fonts/inter-latin-400.woff2';
import loraWoff2 from '../fonts/lora-latin-400.woff2';
import jetbrainsWoff2 from '../fonts/jetbrains-mono-latin-400.woff2';
import caveatWoff2 from '../fonts/caveat-latin-400.woff2';
import { app, markDirty } from '../state.js';
import { toast } from './dom.js';
import { kvGet, kvSet } from '../save/storage.js';
import { uid, nowISO } from '../util.js';

export const SYSTEM_FONTS = [
  { id: 'system', name: 'System UI', css: 'system-ui, "Segoe UI", "DejaVu Sans", Arial, sans-serif', kind: 'system' },
  { id: 'arial', name: 'Arial', css: 'Arial, Helvetica, sans-serif', kind: 'system' },
  { id: 'helvetica', name: 'Helvetica', css: 'Helvetica, Arial, sans-serif', kind: 'system' },
  { id: 'times', name: 'Times New Roman', css: '"Times New Roman", Times, serif', kind: 'system' },
  { id: 'georgia', name: 'Georgia', css: 'Georgia, "Times New Roman", serif', kind: 'system' },
  { id: 'courier', name: 'Courier New', css: '"Courier New", Courier, monospace', kind: 'system' },
  { id: 'verdana', name: 'Verdana', css: 'Verdana, Geneva, sans-serif', kind: 'system' },
  { id: 'trebuchet', name: 'Trebuchet MS', css: '"Trebuchet MS", Helvetica, sans-serif', kind: 'system' },
  { id: 'comic', name: 'Comic Sans MS', css: '"Comic Sans MS", "Comic Sans", cursive', kind: 'system' },
  { id: 'impact', name: 'Impact', css: 'Impact, Haettenschweiler, "Arial Narrow Bold", sans-serif', kind: 'system' },
];

export const BUNDLED_FONTS = [
  { id: 'inter', name: 'Inter', css: '"Inter", system-ui, sans-serif', kind: 'bundled', family: 'Inter' },
  { id: 'lora', name: 'Lora', css: '"Lora", Georgia, serif', kind: 'bundled', family: 'Lora' },
  { id: 'jetbrains-mono', name: 'JetBrains Mono', css: '"JetBrains Mono", "Courier New", monospace', kind: 'bundled', family: 'JetBrains Mono' },
  { id: 'caveat', name: 'Caveat', css: '"Caveat", "Comic Sans MS", cursive', kind: 'bundled', family: 'Caveat' },
];

const BUNDLED_SRC = [
  { id: 'inter', bin: interWoff2 },
  { id: 'lora', bin: loraWoff2 },
  { id: 'jetbrains-mono', bin: jetbrainsWoff2 },
  { id: 'caveat', bin: caveatWoff2 },
];

const registered = new Set();
let bundledPromise = null;
const userCache = new Map(); // id -> { id, name, css, kind, family, assetId }

export function isFontAsset(a) {
  if (!a || typeof a.mime !== 'string') return false;
  if (a.kind === 'font') return true;
  const m = a.mime.toLowerCase();
  return m.startsWith('font/') || /woff2?|ttf|otf|sfnt|truetype|opentype/.test(m);
}

export function userFonts() {
  return [...userCache.values()];
}

export function allFonts() {
  return [...SYSTEM_FONTS, ...BUNDLED_FONTS, ...userFonts()];
}

export function findFont(idOrCss) {
  if (!idOrCss) return SYSTEM_FONTS[0];
  const all = allFonts();
  const byId = all.find((f) => f.id === idOrCss);
  if (byId) return byId;
  const byFamily = all.find((f) => f.family && f.family === idOrCss);
  if (byFamily) return byFamily;
  const byCss = all.find((f) => f.css === idOrCss);
  if (byCss) return byCss;
  return null;
}

/** CSS font-family stack for a stored id, a legacy CSS string, or a user asset id. */
export function fontCss(idOrCss) {
  if (!idOrCss) return SYSTEM_FONTS[0].css;
  const f = findFont(idOrCss);
  if (f) return f.css;
  return idOrCss;
}

function binToBuf(bin) {
  if (!bin) throw new Error('empty font payload');
  if (bin instanceof ArrayBuffer) return bin;
  if (ArrayBuffer.isView(bin)) return bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength);
  if (typeof bin === 'string') {
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i) & 0xff;
    return u8.buffer;
  }
  const u8 = Uint8Array.from(bin);
  return u8.buffer;
}

/** First family in a CSS stack, quoted if needed, for document.fonts.load/check. */
export function fontPrimary(css) {
  const raw = String(css || '').split(',')[0].trim();
  return raw || 'system-ui';
}

async function addFace(family, buffer) {
  if (!document.fonts || registered.has(family)) return;
  const face = new FontFace(family, buffer, { style: 'normal', weight: '400' });
  await face.load();
  document.fonts.add(face);
  registered.add(family);
}

export function loadBundledFonts() {
  if (bundledPromise) return bundledPromise;
  bundledPromise = (async () => {
    for (const src of BUNDLED_SRC) {
      const meta = BUNDLED_FONTS.find((f) => f.id === src.id);
      try { await addFace(meta.family, binToBuf(src.bin)); }
      catch (e) { console.warn('bundled font failed', meta.family, e); }
    }
  })();
  return bundledPromise;
}

export function fontsReady(families, size = 32) {
  if (!document.fonts || !families?.length) return true;
  return families.every((css) => {
    try { return document.fonts.check(`${size}px ${fontPrimary(css)}`); }
    catch { return false; }
  });
}

export async function loadFontsFor(families, size = 48) {
  if (!document.fonts) return;
  await loadBundledFonts();
  const list = [...new Set((families || []).filter(Boolean))];
  await Promise.all(list.map((css) => {
    const spec = `${size}px ${fontPrimary(css)}`;
    return document.fonts.load(spec).catch(() => {});
  }));
}

/** Paint now; if a face is still loading, paint again once it is ready (avoids fallback bake). */
export function bakeWhenFontsReady(families, paint) {
  paint();
  if (fontsReady(families)) return;
  loadFontsFor(families).then(() => { try { paint(); } catch {} });
}

function walkNodes(node, fn) {
  if (!node) return;
  fn(node);
  for (const c of node.content || []) walkNodes(c, fn);
}

export function fontsUsedInLayers(layers) {
  const out = [];
  for (const l of layers || []) {
    if (l?.type === 'text') out.push(fontCss(l.font));
  }
  return out;
}

export function fontsUsedInPaper(obj) {
  const out = fontsUsedInLayers(obj?.data?.layers);
  if (obj?.data?.font) out.push(fontCss(obj.data.font));
  walkNodes(obj?.data?.body, (n) => {
    for (const m of n.marks || []) {
      if (m.type === 'fontFamily' && m.attrs?.font) out.push(fontCss(m.attrs.font));
    }
  });
  return out;
}

function fontIdsUsedInDoc(doc) {
  const used = new Set();
  const consider = (v) => {
    if (!v || typeof v !== 'string') return;
    if (v.startsWith('user:')) used.add(v.slice(5));
    else used.add(v);
  };
  for (const o of doc?.objects || []) {
    const layers = o.data?.layers || [];
    if (o.type === 'flashcards') {
      for (const c of o.data?.cards || []) {
        for (const L of [...(c.frontLayers || []), ...(c.backLayers || [])]) {
          if (L.type === 'text') consider(L.font);
        }
      }
    }
    if (o.type === 'notebook') {
      for (const pg of o.data?.pages || []) for (const L of pg.layers || []) if (L.type === 'text') consider(L.font);
    }
    for (const L of layers) if (L.type === 'text') consider(L.font);
    consider(o.data?.font);
    walkNodes(o.data?.body, (n) => {
      for (const m of n.marks || []) if (m.type === 'fontFamily' && m.attrs?.font) consider(m.attrs.font);
    });
  }
  return used;
}

export function fontAssetIdsUsed() {
  return fontIdsUsedInDoc(app.doc);
}

async function sha256(buf) {
  const d = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function bufToB64(buf) {
  const u8 = new Uint8Array(buf);
  const chunk = 0x8000;
  let s = '';
  for (let i = 0; i < u8.length; i += chunk) s += String.fromCharCode(...u8.subarray(i, i + chunk));
  return btoa(s);
}
function b64ToBuf(b64) {
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8.buffer;
}

function mimeFromName(name) {
  const n = (name || '').toLowerCase();
  if (n.endsWith('.woff2')) return 'font/woff2';
  if (n.endsWith('.woff')) return 'font/woff';
  if (n.endsWith('.otf')) return 'font/otf';
  if (n.endsWith('.ttf')) return 'font/ttf';
  return 'font/ttf';
}

function familyFromName(name) {
  const base = String(name || 'Custom Font').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  const clean = base.replace(/[^A-Za-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim() || 'Custom Font';
  return clean;
}

function uniqueFamily(want) {
  const taken = new Set([...BUNDLED_FONTS.map((f) => f.family), ...[...userCache.values()].map((f) => f.family)]);
  if (!taken.has(want)) return want;
  let n = 2;
  while (taken.has(`${want} ${n}`)) n++;
  return `${want} ${n}`;
}

function rememberUser(asset, family) {
  const fam = family || asset.family || familyFromName(asset.name);
  const rec = { id: `user:${asset.id}`, name: fam, css: `"${fam}"`, kind: 'user', family: fam, assetId: asset.id };
  userCache.set(asset.id, rec);
  return rec;
}

export async function registerFontAsset(asset) {
  if (!asset || !isFontAsset(asset)) return null;
  const family = asset.family || familyFromName(asset.name);
  let buf = null;
  if (asset.hash) {
    try { buf = await kvGet('font:' + asset.hash); } catch {}
  }
  if (!buf && asset.bytes) buf = b64ToBuf(asset.bytes);
  if (!buf) return null;
  if (asset.hash) { try { await kvSet('font:' + asset.hash, buf); } catch {} }
  try { await addFace(family, buf instanceof ArrayBuffer ? buf : (buf.buffer || buf)); }
  catch (e) { console.warn('user font failed', family, e); return null; }
  return rememberUser(asset, family);
}

export async function registerDocFonts(doc = app.doc) {
  await loadBundledFonts();
  userCache.clear();
  const jobs = (doc?.assets || []).filter(isFontAsset).map((a) => registerFontAsset(a));
  await Promise.all(jobs);
}

export async function importFontFile(file) {
  if (!file) return null;
  const name = file.name || 'custom.ttf';
  if (!/\.(ttf|otf|woff2?)$/i.test(name)) throw new Error('Use a .ttf, .otf, .woff, or .woff2 file');
  const buf = await file.arrayBuffer();
  const hash = await sha256(buf);
  const existing = (app.doc.assets || []).find((a) => a.hash === hash && isFontAsset(a));
  if (existing) {
    const rec = await registerFontAsset(existing);
    return rec;
  }
  const family = uniqueFamily(familyFromName(name));
  const asset = {
    id: uid('ast'),
    name,
    family,
    mime: file.type && file.type.startsWith('font/') ? file.type : mimeFromName(name),
    kind: 'font',
    width: 0,
    height: 0,
    bytes: bufToB64(buf),
    size: buf.byteLength,
    hash,
    createdAt: nowISO(),
  };
  app.doc.assets = app.doc.assets || [];
  app.doc.assets.push(asset);
  try { await kvSet('font:' + hash, buf); } catch {}
  const rec = await registerFontAsset(asset);
  markDirty('font-import');
  toast(`Imported font “${family}”`);
  return rec;
}

export function pickAndImportFont() {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2';
    inp.onchange = async () => {
      const file = inp.files?.[0];
      if (!file) { resolve(null); return; }
      try { resolve(await importFontFile(file)); }
      catch (e) { toast('Could not import font: ' + e.message, { kind: 'err' }); resolve(null); }
    };
    inp.click();
  });
}

export function fillFontSelect(sel, current) {
  if (!sel) return;
  const cur = current || 'system';
  sel.innerHTML = '';
  const groups = [
    ['System', SYSTEM_FONTS],
    ['Bundled', BUNDLED_FONTS],
    ['My fonts', userFonts()],
  ];
  for (const [label, list] of groups) {
    if (!list.length) continue;
    const g = document.createElement('optgroup');
    g.label = label;
    for (const f of list) {
      const o = document.createElement('option');
      o.value = f.id;
      o.textContent = f.name;
      o.style.fontFamily = f.css;
      g.appendChild(o);
    }
    sel.appendChild(g);
  }
  const imp = document.createElement('option');
  imp.value = '__import__';
  imp.textContent = 'Import font…';
  sel.appendChild(imp);
  const ids = allFonts().map((f) => f.id);
  sel.value = ids.includes(cur) ? cur : (findFont(cur)?.id || 'system');
}

export const fontsApi = {
  all: allFonts,
  css: fontCss,
  find: findFont,
  loadBundled: loadBundledFonts,
  loadFor: loadFontsFor,
  ready: fontsReady,
  importFile: importFontFile,
  registerDoc: registerDocFonts,
};
