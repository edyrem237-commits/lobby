// STL / 3MF import: parse with the bundled three.js loaders (3MFLoader already
// pulls in fflate from three/examples, so the single-file build stays offline),
// hash-dedupe the raw bytes as kind:'model' assets, cache them in IndexedDB,
// and prepare a merged, bottom-centred BufferGeometry in metres.
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { app, markDirty, requestRender } from '../state.js';
import { toast } from './dom.js';
import { kvGet, kvSet } from '../save/storage.js';
import { uid, nowISO, fmtBytes } from '../util.js';

export const MODEL_ACCEPT = ['.stl', '.3mf', 'model/stl', 'model/3mf', 'application/vnd.ms-package.3dmanufacturing-3dmodel+xml'];
export const MODEL_WARN_BYTES = 20 * 1024 * 1024;
export const MODEL_WARN_TRIS = 500_000;
export const DEFAULT_MODEL_COLOR = '#9aa3ad';
const MODEL_RE = /\.(stl|3mf)$/i;

const stlLoader = new STLLoader();
const mfLoader = new ThreeMFLoader();

const geoCache = new Map(); // key -> { geo, baseColors, size, triangles }
const bufCache = new Map(); // hash -> ArrayBuffer

export function isModelFile(file) {
  if (!file) return false;
  const t = (file.type || '').toLowerCase();
  const n = file.name || '';
  if (MODEL_RE.test(n)) return true;
  if (t.includes('stl') || t.includes('3mf') || t.includes('3dmanufacturing')) return true;
  return false;
}

export function modelFormatOf(fileOrName) {
  const n = (typeof fileOrName === 'string' ? fileOrName : (fileOrName?.name || '')).toLowerCase();
  if (n.endsWith('.3mf') || (fileOrName?.type || '').includes('3mf') || (fileOrName?.type || '').includes('3dmanufacturing')) return '3mf';
  return 'stl';
}

export function defaultModelData() {
  return {
    assetId: null,
    format: 'stl',
    scale: 0.001, // millimetres → metres
    axis: 'z',    // CAD / 3MF default is Z-up; baked into the geometry
    color: DEFAULT_MODEL_COLOR,
    size: { w: 0.2, h: 0.2, d: 0.2 },
    triangles: 0,
    tags: [],
    tank: false,
    paint: null,
    armor: { ricochetDeg: 70, plates: [] },
    scaleMul: 1,   // display multiplier relative to the imported size
    locked: false, // pins position / rotation (including mid-air)
    physics: false, // opt-in rigid body; off by default
  };
}

export function syncTankFlag(data) {
  if (!data) return data;
  if (!Array.isArray(data.tags)) data.tags = [];
  const has = data.tags.includes('tank');
  if (data.tank && !has) data.tags.push('tank');
  if (!data.tank && has) data.tags = data.tags.filter((t) => t !== 'tank');
  if (has && data.tank == null) data.tank = true;
  return data;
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
export function b64ToBuf(b64) {
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8.buffer;
}
function mimeOf(format, name) {
  if (format === '3mf') return 'model/3mf';
  if (/\.stl$/i.test(name || '')) return 'model/stl';
  return 'model/stl';
}

export async function getModelBuffer(asset) {
  if (!asset) return null;
  if (asset.hash && bufCache.has(asset.hash)) return bufCache.get(asset.hash);
  let buf = null;
  if (asset.hash) {
    try { buf = await kvGet('model:' + asset.hash); } catch { /* ignore */ }
  }
  if (!buf && asset.bytes) buf = b64ToBuf(asset.bytes);
  if (buf && asset.hash) {
    bufCache.set(asset.hash, buf);
    try { await kvSet('model:' + asset.hash, buf); } catch { /* ignore */ }
  }
  return buf;
}

/** Import a .stl / .3mf file into doc.assets (kind 'model'), hash-deduped. */
export async function importModelFile(file) {
  if (!file || !isModelFile(file)) throw new Error('Use a .stl or .3mf file');
  const format = modelFormatOf(file);
  const buf = await file.arrayBuffer();
  const hash = await sha256(buf);
  const existing = (app.doc.assets || []).find((a) => a.hash === hash && a.kind === 'model');
  if (existing) {
    bufCache.set(hash, buf);
    try { await kvSet('model:' + hash, buf); } catch { /* ignore */ }
    return { asset: existing, reused: true, format, bytes: buf.byteLength };
  }
  const asset = {
    id: uid('ast'),
    name: file.name || (format === '3mf' ? 'model.3mf' : 'model.stl'),
    mime: file.type && (file.type.includes('stl') || file.type.includes('3mf')) ? file.type : mimeOf(format, file.name),
    kind: 'model',
    width: 0,
    height: 0,
    bytes: bufToB64(buf),
    size: buf.byteLength,
    hash,
    format,
    createdAt: nowISO(),
  };
  app.doc.assets = app.doc.assets || [];
  app.doc.assets.push(asset);
  bufCache.set(hash, buf);
  try { await kvSet('model:' + hash, buf); } catch { /* ignore */ }
  markDirty('model-import');
  return { asset, reused: false, format, bytes: buf.byteLength };
}

export function parseModelBuffer(buffer, format) {
  if (format === '3mf') {
    const group = mfLoader.parse(buffer);
    if (!group) throw new Error('Could not parse the 3MF file (is fflate bundled?)');
    const parts = [];
    group.updateMatrixWorld(true);
    group.traverse((m) => {
      if (!m.isMesh || !m.geometry) return;
      const geo = m.geometry.clone();
      geo.applyMatrix4(m.matrixWorld);
      const color = colorFromMaterial(m.material) || DEFAULT_MODEL_COLOR;
      parts.push({ geo, color });
    });
    if (!parts.length) throw new Error('The 3MF file has no mesh');
    return { parts, format: '3mf' };
  }
  const geo = stlLoader.parse(buffer);
  if (!geo) throw new Error('Could not parse the STL file');
  const color = geo.hasColors ? null : DEFAULT_MODEL_COLOR;
  return { parts: [{ geo, color }], format: 'stl' };
}

function colorFromMaterial(mat) {
  if (!mat) return null;
  const m = Array.isArray(mat) ? mat[0] : mat;
  if (m.vertexColors) return null; // keep per-vertex
  if (m.color) return '#' + m.color.getHexString();
  return null;
}

function ensureColor(geo, hex) {
  const n = geo.getAttribute('position').count;
  if (geo.getAttribute('color') && geo.getAttribute('color').count === n) return geo;
  const col = new Float32Array(n * 3);
  const c = new THREE.Color(hex || DEFAULT_MODEL_COLOR);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

function bakePartColor(geo, hex) {
  const n = geo.getAttribute('position').count;
  if (geo.getAttribute('color') && geo.getAttribute('color').count === n) return geo;
  if (!hex) return ensureColor(geo, DEFAULT_MODEL_COLOR);
  return ensureColor(geo, hex);
}

export function triangleCount(geo) {
  if (!geo) return 0;
  const idx = geo.getIndex();
  if (idx) return Math.floor(idx.count / 3);
  const pos = geo.getAttribute('position');
  return pos ? Math.floor(pos.count / 3) : 0;
}

/** Cluster vertices onto a grid until the triangle count is at or under `target`. */
export function simplifyGeometry(geo, target) {
  const src = geo.index ? geo.toNonIndexed() : geo.clone();
  const pos = src.getAttribute('position');
  const col = src.getAttribute('color');
  const nTri = Math.floor(pos.count / 3);
  if (nTri <= target) return src;
  src.computeBoundingBox();
  const bb = src.boundingBox;
  const diag = bb.max.clone().sub(bb.min).length() || 1;
  // Start coarse and refine if we overshoot too hard.
  let cells = Math.max(8, Math.round(Math.cbrt(target * 2)));
  let best = src;
  for (let attempt = 0; attempt < 6; attempt++) {
    const step = diag / cells;
    const map = new Map();
    const pts = [], cols = [], idx = [];
    const quant = (x) => Math.round(x / step);
    const keyOf = (i) => `${quant(pos.getX(i))},${quant(pos.getY(i))},${quant(pos.getZ(i))}`;
    const add = (i) => {
      const k = keyOf(i);
      if (map.has(k)) return map.get(k);
      const id = pts.length / 3;
      pts.push(pos.getX(i), pos.getY(i), pos.getZ(i));
      if (col) cols.push(col.getX(i), col.getY(i), col.getZ(i));
      map.set(k, id);
      return id;
    };
    for (let t = 0; t < nTri; t++) {
      const a = add(t * 3), b = add(t * 3 + 1), c = add(t * 3 + 2);
      if (a !== b && b !== c && c !== a) idx.push(a, b, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    if (cols.length) g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    best = g;
    if (triangleCount(g) <= target) break;
    cells = Math.max(cells + 4, Math.round(cells * 1.4));
  }
  return best;
}

function cacheKey(obj) {
  const d = obj.data;
  return `${d.assetId}|${d.scale}|${d.axis || 'z'}|${d.simplifyTarget || 0}|${d.color || ''}`;
}

/**
 * Merge parts, convert mm→m, bake Z-up → Y-up, centre the pivot on the
 * bottom-centre, fill missing normals and vertex colours, then overlay paint.
 */
export function prepareGeometry(parts, { scale = 0.001, axis = 'z', color = DEFAULT_MODEL_COLOR, simplifyTarget = 0 } = {}) {
  if (!parts?.length) throw new Error('No mesh data');
  const geos = [];
  for (const p of parts) {
    const g = p.geo.clone();
    bakePartColor(g, p.color || color);
    geos.push(g);
  }
  let geo = geos.length === 1 ? geos[0] : mergeGeometries(geos, false);
  if (!geo) throw new Error('Could not merge mesh parts');
  // Unit conversion happens in object space before the up-axis rotation.
  if (scale && scale !== 1) geo.scale(scale, scale, scale);
  if (axis !== 'y') {
    geo.rotateX(-Math.PI / 2); // Z-up (CAD / 3MF) → Y-up (three.js / Lobby)
  }
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const cx = (bb.min.x + bb.max.x) / 2;
  const cz = (bb.min.z + bb.max.z) / 2;
  const minY = bb.min.y;
  geo.translate(-cx, -minY, -cz);
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  else {
    const nrm = geo.getAttribute('normal');
    let ok = false;
    for (let i = 0; i < nrm.count; i++) {
      if (nrm.getX(i) || nrm.getY(i) || nrm.getZ(i)) { ok = true; break; }
    }
    if (!ok) geo.computeVertexNormals();
  }
  ensureColor(geo, color);
  let tris = triangleCount(geo);
  if (simplifyTarget && tris > simplifyTarget) {
    geo = simplifyGeometry(geo, simplifyTarget);
    ensureColor(geo, color);
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    tris = triangleCount(geo);
  }
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  const box = geo.boundingBox;
  const size = {
    w: Math.max(0.01, box.max.x - box.min.x),
    h: Math.max(0.01, box.max.y - box.min.y),
    d: Math.max(0.01, box.max.z - box.min.z),
  };
  const attr = geo.getAttribute('color');
  const baseColors = new Float32Array(attr.array);
  return { geo, baseColors, size, triangles: tris };
}

export function applyPaintToGeometry(geo, paint, baseColors) {
  const col = geo.getAttribute('color');
  if (!col) return geo;
  if (baseColors && baseColors.length === col.array.length) col.array.set(baseColors);
  if (paint?.colors && paint.format === 'rgb8') {
    try {
      const raw = new Uint8Array(b64ToBuf(paint.colors));
      const n = Math.min(col.count, Math.floor(raw.length / 3), paint.count || Infinity);
      for (let i = 0; i < n; i++) {
        col.setXYZ(i, raw[i * 3] / 255, raw[i * 3 + 1] / 255, raw[i * 3 + 2] / 255);
      }
    } catch { /* keep base */ }
  }
  col.needsUpdate = true;
  return geo;
}

export function encodePaint(geo) {
  const col = geo.getAttribute('color');
  if (!col) return null;
  const raw = new Uint8Array(col.count * 3);
  for (let i = 0; i < col.count; i++) {
    raw[i * 3] = Math.max(0, Math.min(255, Math.round(col.getX(i) * 255)));
    raw[i * 3 + 1] = Math.max(0, Math.min(255, Math.round(col.getY(i) * 255)));
    raw[i * 3 + 2] = Math.max(0, Math.min(255, Math.round(col.getZ(i) * 255)));
  }
  return { format: 'rgb8', count: col.count, colors: bufToB64(raw.buffer) };
}

export async function buildModelPrepared(obj) {
  const d = obj.data;
  const asset = (app.doc.assets || []).find((a) => a.id === d.assetId);
  if (!asset) throw new Error('Missing model asset');
  const key = cacheKey(obj);
  let prepared = geoCache.get(key);
  if (!prepared) {
    const buf = await getModelBuffer(asset);
    if (!buf) throw new Error('Model bytes could not be loaded');
    const format = d.format || asset.format || modelFormatOf(asset.name);
    const parsed = parseModelBuffer(buf, format);
    let scale = d.scale ?? 0.001;
    // Peek at raw size at the assumed scale; if the result is tiny the file was probably already in metres.
    const first = parsed.parts[0].geo;
    first.computeBoundingBox();
    const rawDiag = first.boundingBox.max.clone().sub(first.boundingBox.min).length();
    if ((d.scale == null || d.scale === 0.001) && rawDiag * 0.001 < 0.01 && rawDiag > 0.05) {
      scale = 1;
      d.scale = 1;
    }
    if (d.scale == null) d.scale = scale;
    let target = d.simplifyTarget || 0;
    // Count triangles before the heavy prepare so we can auto-simplify huge meshes.
    let trisGuess = parsed.parts.reduce((n, p) => n + triangleCount(p.geo), 0);
    if (!target && trisGuess > MODEL_WARN_TRIS) {
      target = 150000;
      d.simplifyTarget = target;
      d.lodProxy = true;
    }
    prepared = prepareGeometry(parsed.parts, {
      scale, axis: d.axis || 'z', color: d.color || DEFAULT_MODEL_COLOR, simplifyTarget: target,
    });
    geoCache.set(key, prepared);
    if (trisGuess > MODEL_WARN_TRIS) {
      toast(`Large model (${trisGuess.toLocaleString()} triangles) was simplified to ${prepared.triangles.toLocaleString()} for this machine.`);
    }
  }
  const geo = prepared.geo.clone();
  if (prepared.baseColors) geo.getAttribute('color').array.set(prepared.baseColors);
  applyPaintToGeometry(geo, d.paint, prepared.baseColors);
  d.size = { ...prepared.size };
  d.triangles = prepared.triangles;
  return { ...prepared, geo, baseColors: new Float32Array(prepared.baseColors) };
}

export function makeModelMaterial() {
  return new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    flatShading: false,
  });
}

export function makeProxyMesh(size, color) {
  const geo = new THREE.BoxGeometry(size.w, size.h, size.d);
  const mat = new THREE.MeshLambertMaterial({ color: color || DEFAULT_MODEL_COLOR, transparent: true, opacity: 0.55 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.y = size.h / 2;
  mesh.name = 'modelProxy';
  mesh.userData.proxy = true;
  return mesh;
}

export function previewModelSize(file) {
  // Used by the drop ghost when we have not parsed yet.
  return { w: 0.2, h: 0.2, d: 0.2 };
}


/** Clamp the user-facing size multiplier (3 = 3× the imported size). */
export function clampScaleMul(m) {
  const n = +m;
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.max(0.05, Math.min(50, n));
}
export function modelScaleMul(data) {
  return clampScaleMul(data?.scaleMul ?? 1);
}
/** World-space AABB size in metres (data.size is the unscaled, unit-converted mesh). */
export function modelWorldSize(data) {
  const m = modelScaleMul(data);
  const s = data?.size || { w: 0.2, h: 0.2, d: 0.2 };
  return { w: s.w * m, h: s.h * m, d: s.d * m, mul: m };
}
export function modelSizeReadout(data) {
  const s = modelWorldSize(data);
  const mm = (x) => Math.round(x * 1000);
  const metres = (x) => x.toFixed(3);
  return {
    ...s,
    wMm: mm(s.w), dMm: mm(s.d), hMm: mm(s.h),
    text: `${mm(s.w)} × ${mm(s.d)} × ${mm(s.h)} mm  (${metres(s.w)} × ${metres(s.d)} × ${metres(s.h)} m)`,
    short: `${mm(s.w)}×${mm(s.d)}×${mm(s.h)} mm`,
  };
}

/** Apply data.scaleMul as a uniform root.scale and refresh the world-space collider.
 *  Vertex paint and armor points stay in unscaled model-local space and follow the root. */
export function applyModelScale(rec) {
  if (!rec || rec.obj?.type !== 'model') return rec;
  const m = modelScaleMul(rec.obj.data);
  rec.root.scale.setScalar(m);
  rec.root.updateMatrixWorld(true);
  const s = modelWorldSize(rec.obj.data);
  rec.collide = { w: s.w, d: s.d, h: s.h };
  return rec;
}

export function clearModelCache() { geoCache.clear(); }

export const modelsApi = {
  isModelFile,
  importModelFile,
  parseModelBuffer,
  prepareGeometry,
  simplifyGeometry,
  triangleCount,
  encodePaint,
  applyPaintToGeometry,
  defaultModelData,
  syncTankFlag,
  clampScaleMul,
  modelScaleMul,
  modelWorldSize,
  modelSizeReadout,
  applyModelScale,
  WARN_BYTES: MODEL_WARN_BYTES,
  WARN_TRIS: MODEL_WARN_TRIS,
};
