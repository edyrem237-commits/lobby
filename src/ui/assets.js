// Image assets: decode cache and the import pipeline (downscale ~1600px, compress, dedupe by hash).
import { app } from '../state.js';
import { uid } from '../util.js';
import { fontAssetIdsUsed } from './fonts.js';

const imgCache = new Map(); // assetId -> { img, loaded, waiters:Set }

export const assetById = (id) => app.doc?.assets.find((a) => a.id === id) || null;
export const assetDataURL = (a) => `data:${a.mime};base64,${a.bytes}`;

export function assetImage(id, onLoad) {
  if (!id) return null;
  let e = imgCache.get(id);
  if (!e) {
    const a = assetById(id);
    if (!a || (a.mime && !String(a.mime).startsWith('image/'))) return null;
    const img = new Image();
    e = { img, loaded: false, waiters: new Set() };
    imgCache.set(id, e);
    img.onload = () => { e.loaded = true; for (const w of e.waiters) try { w(); } catch {} e.waiters.clear(); };
    img.src = assetDataURL(a);
  }
  if (e.loaded) return e.img;
  if (onLoad) e.waiters.add(onLoad);
  return null;
}
export function clearAssetCache() { imgCache.clear(); }

export function whenAssetLoaded(id) {
  return new Promise((res) => { const img = assetImage(id, () => res(assetImage(id))); if (img) res(img); if (!assetById(id)) res(null); });
}

async function sha256(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function canvasHasAlpha(g, w, h) {
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 4000)));
  const d = g.getImageData(0, 0, w, h).data;
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) if (d[(y * w + x) * 4 + 3] < 250) return true;
  return false;
}

const blobToBase64 = (blob) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(blob); });
const toBlob = (c, type, q) => new Promise((res) => c.toBlob(res, type, q));

export const MAX_IMAGE_SIDE = 1600;
export const ACCEPTED = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** Import a File/Blob as an asset. Returns { asset, reused }. */
export async function importImageFile(file) {
  if (!file || !(file.type || '').startsWith('image/')) throw new Error('Not an image file');
  if (!ACCEPTED.includes(file.type)) throw new Error(`Unsupported image type ${file.type}`);
  const buf = await file.arrayBuffer();
  const hash = await sha256(buf);
  const existing = app.doc.assets.find((a) => a.hash === hash);
  if (existing) return { asset: existing, reused: true };
  const bmp = await createImageBitmap(new Blob([buf], { type: file.type })); // GIF: first frame
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  const alpha = file.type !== 'image/jpeg' && canvasHasAlpha(g, w, h);
  let blob;
  if (alpha) {
    // keep transparency: try lossless PNG, but use WebP if it is much smaller
    const png = await toBlob(c, 'image/png');
    const webp = await toBlob(c, 'image/webp', 0.9);
    blob = webp && webp.type === 'image/webp' && webp.size < png.size * 0.6 ? webp : png;
  } else {
    blob = await toBlob(c, 'image/webp', 0.82);
    if (!blob || blob.type !== 'image/webp') blob = await toBlob(c, 'image/jpeg', 0.85);
  }
  const asset = {
    id: uid('ast'), name: file.name || 'pasted-image', mime: blob.type, width: w, height: h,
    bytes: await blobToBase64(blob), size: blob.size, hash, originalSize: file.size, createdAt: new Date().toISOString(),
  };
  app.doc.assets.push(asset);
  return { asset, reused: false };
}

/** Remove assets no object or board layer references (run on export). */
export function unusedAssetIds() {
  const used = new Set();
  for (const o of app.doc.objects) {
    if (o.type === 'image' && o.data?.assetId) used.add(o.data.assetId);
    if (o.type === 'model' && o.data?.assetId) used.add(o.data.assetId);
    if (o.type === 'whiteboard' || o.type === 'paper' || o.type === 'image') {
      for (const L of o.data?.layers || []) if (L.type === 'image' && L.assetId) used.add(L.assetId);
    }
    if (o.type === 'flashcards') {
      for (const c of o.data?.cards || []) {
        for (const L of [...(c.frontLayers || []), ...(c.backLayers || [])]) if (L.type === 'image' && L.assetId) used.add(L.assetId);
      }
    }
  }
  for (const id of fontAssetIdsUsed()) used.add(id);
  return app.doc.assets.filter((a) => !used.has(a.id)).map((a) => a.id);
}
