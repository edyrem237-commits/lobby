// Creates and updates the 3D runtime record for each saved object.
import * as THREE from 'three';
import { app, markDirty, requestRender } from '../state.js';
import { buildFurniture } from './furniture.js';
import { renderPaper } from './paperRender.js';
import { renderBoard, paintLayers } from './boardRender.js';
import { bakeWhenFontsReady, fontsUsedInPaper, fontsUsedInLayers } from '../ui/fonts.js';
import { lambert, glowTexture, sharedGeo } from './materials.js';
import { assetImage } from '../ui/assets.js';
import { isLampKind } from '../save/schema.js';
import { nowISO } from '../util.js';
import { buildModelPrepared, makeModelMaterial, makeProxyMesh, syncTankFlag, applyModelScale } from '../ui/models.js';
import { fillArmorGroup, normalizeArmor } from '../ui/armor.js';

export const PAPER_LO = [256, 336];
export const PAPER_HI = [640, 840];

function paintPaperTex(rec, obj = rec.obj) {
  const paint = () => {
    renderPaper(rec.tex.image, obj);
    rec.tex.needsUpdate = true;
    requestRender();
  };
  bakeWhenFontsReady(fontsUsedInPaper(obj), paint);
}

const EULER_ORDER = 'YXZ';

const paperBackPatch = (shader) => {
  shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.92, 0.91, 0.88);');
};
function paperMaterial(map) {
  const m = new THREE.MeshLambertMaterial({ map, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
  m.onBeforeCompile = paperBackPatch;
  m.customProgramCacheKey = () => 'paperBack';
  return m;
}

function canvasTex(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export function applyTransform(rec) {
  const t = rec.obj.transform;
  rec.root.position.fromArray(t.position);
  rec.root.rotation.set(t.rotation[0] || 0, t.rotation[1] || 0, t.rotation[2] || 0, EULER_ORDER);
  if (rec.obj.type === 'model') applyModelScale(rec);
  rec.root.updateMatrixWorld(true);
}
export function storeTransform(rec) {
  const p = rec.root.position, r = new THREE.Euler().setFromQuaternion(rec.root.quaternion, EULER_ORDER);
  const R = (v) => Math.round(v * 10000) / 10000;
  rec.obj.transform.position = [R(p.x), R(p.y), R(p.z)];
  rec.obj.transform.rotation = [R(r.x), R(r.y), R(r.z)];
}

function tag(rec, mesh) { mesh.userData.objectId = rec.obj.id; rec.hit.push(mesh); return mesh; }

const SURFACE_KINDS = new Set(['desk', 'table', 'shelf', 'bed', 'cabinet', 'chair', 'block']);
const COLLIDE_KINDS = new Set(['desk', 'table', 'shelf', 'bed', 'cabinet', 'chair', 'floorLamp', 'block']);


function shade(hex, amt) {
  const c = new THREE.Color(hex);
  c.offsetHSL(0, 0, amt);
  return '#' + c.getHexString();
}
function shadeStack(hex, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(shade(hex, -0.06 + i * 0.02));
  return out;
}
function drawDeckTitle(canvas, obj) {
  const g = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  g.fillStyle = obj.data?.color || '#f7f1e6';
  g.fillRect(0, 0, w, h);
  // faint ruled lines, like an index card
  g.strokeStyle = 'rgba(180, 140, 110, 0.28)';
  g.lineWidth = 1;
  for (let y = 52; y < h - 8; y += 22) { g.beginPath(); g.moveTo(16, y); g.lineTo(w - 16, y); g.stroke(); }
  g.fillStyle = '#8a5a3a';
  g.font = '600 13px system-ui, sans-serif';
  g.textAlign = 'center';
  g.fillText('FLASHCARDS', w / 2, 28);
  g.fillStyle = '#2a241c';
  g.font = '700 22px "Palatino Linotype", Palatino, "Times New Roman", serif';
  const title = String(obj.title || 'Deck').trim() || 'Deck';
  const lines = wrapTitle(g, title, w - 28, 3);
  let y = 70;
  for (const line of lines) { g.fillText(line, w / 2, y); y += 26; }
}
function wrapTitle(g, text, maxW, maxLines) {
  const words = text.split(/\s+/);
  const lines = [];
  let cur = '';
  for (const w of words) {
    const t = cur ? cur + ' ' + w : w;
    if (g.measureText(t).width <= maxW) cur = t;
    else { if (cur) lines.push(cur); cur = w; if (lines.length === maxLines) break; }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines && (words.join(' ').length > lines.join(' ').length)) {
    let last = lines[maxLines - 1];
    while (g.measureText(last + '…').width > maxW && last.length) last = last.slice(0, -1);
    lines[maxLines - 1] = last + '…';
  }
  return lines;
}
export function refreshDeckTitle(rec) {
  if (rec.obj.type !== 'flashcards' || !rec.tex) return;
  drawDeckTitle(rec.tex.image, rec.obj);
  rec.tex.needsUpdate = true;
}

export function createRecord(obj) {
  const root = new THREE.Group();
  root.name = obj.type + ':' + obj.id;
  const rec = { obj, root, hit: [], surfaces: [], vertical: [], movable: false, local: new THREE.Box3() };
  build(rec);
  applyTransform(rec);
  rec.root.traverse((m) => {
    if (m.geometry && !m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
    if (m.isMesh || m.isSprite || m.isLine) m.frustumCulled = true;
  });
  app.scene.add(root);
  app.objects.set(obj.id, rec);
  rec.lod = rec.obj.type === 'paper' ? (rec.res || 'lo') : null;
  if (rec.obj.type === 'paper') rec.texHash = paperHash(rec.obj);
  return rec;
}

function build(rec) {
  const { obj, root } = rec;
  const d = obj.data;
  switch (obj.type) {
    case 'paper': {
      const [w, h] = d.size;
      rec.tex = canvasTex(...PAPER_LO); rec.res = 'lo';
      paintPaperTex(rec, obj);
      const mesh = new THREE.Mesh(sharedGeo(`plane:${w}x${h}`, () => new THREE.PlaneGeometry(w, h)), paperMaterial(rec.tex));
      root.add(tag(rec, mesh)); rec.mesh = mesh; rec.movable = true;
      rec.local.set(new THREE.Vector3(-w / 2, -h / 2, -0.004), new THREE.Vector3(w / 2, h / 2, 0.004));
      break;
    }
    case 'image': {
      const [w, h] = d.size;
      rec.tex = new THREE.Texture(); rec.tex.colorSpace = THREE.SRGBColorSpace; rec.tex.anisotropy = 4;
      const mat = new THREE.MeshLambertMaterial({ color: '#cccccc', map: null, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 });
      const setImg = () => { const img = assetImage(d.assetId, setImg); if (img) { rec.srcImg = img; bakeImageTex(rec); } };
      const face = new THREE.Mesh(sharedGeo(`plane:${w}x${h}`, () => new THREE.PlaneGeometry(w, h)), mat);
      const back = new THREE.Mesh(sharedGeo(`plane:${w + 0.03}x${h + 0.03}`, () => new THREE.PlaneGeometry(w + 0.03, h + 0.03)), new THREE.MeshLambertMaterial({ color: '#f6f4ef', side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 }));
      back.position.z = -0.001;
      root.add(tag(rec, back)); root.add(tag(rec, face)); rec.mesh = face; rec.movable = true;
      setImg();
      rec.local.set(new THREE.Vector3(-w / 2 - 0.015, -h / 2 - 0.015, -0.004), new THREE.Vector3(w / 2 + 0.015, h / 2 + 0.015, 0.004));
      break;
    }
    case 'whiteboard': {
      const [w, h] = d.size;
      // Texture pixel aspect must match the 3D plane (data.size). If it
      // followed only data.canvas, a board resized in Build mode would
      // stretch glyphs when the GPU mapped the texture onto the plane.
      const aspect = (w > 0 && h > 0) ? (w / h) : ((d.canvas?.w || 1600) / (d.canvas?.h || 800));
      const tw = 1024, th = Math.max(1, Math.round(tw / aspect));
      rec.tex = canvasTex(tw, th);
      rec.redraw = () => {
        const paint = () => { renderBoard(rec.tex.image, d, () => rec.redraw()); rec.tex.needsUpdate = true; requestRender(); };
        bakeWhenFontsReady(fontsUsedInLayers(d.layers), paint);
      };
      rec.redraw();
      const stand = d.mount === 'stand';
      const cy = stand ? 0.8 + h / 2 : 0;
      const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.06, h + 0.06, 0.03), lambert('#9aa3ad'));
      frame.position.y = cy;
      const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshLambertMaterial({ map: rec.tex }));
      face.position.set(0, cy, 0.0155);
      const tray = new THREE.Mesh(new THREE.BoxGeometry(w * 0.6, 0.03, 0.07), lambert('#8b939c'));
      tray.position.set(0, cy - h / 2 - 0.04, 0.04);
      root.add(tag(rec, frame)); root.add(tag(rec, face)); root.add(tag(rec, tray));
      rec.vertical.push(face);
      if (stand) {
        for (const sx of [-1, 1]) {
          const post = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.8 + h + 0.05, 0.04), lambert('#6b737c'));
          post.position.set(sx * (w / 2 + 0.05), (0.8 + h + 0.05) / 2, -0.03);
          const foot = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.04, 0.6), lambert('#4b525a'));
          foot.position.set(sx * (w / 2 + 0.05), 0.02, -0.03);
          root.add(tag(rec, post)); root.add(tag(rec, foot));
        }
        rec.movable = true;
        // Oriented boxes fitted to the panel (thin, full width + posts) and the two feet.
        // Previous collide was a yaw-swept AABB of a 0.6 m deep box, which blocked a lot of
        // empty space behind and beside a rotated stand board.
        rec.collide = { w: w + 0.14, d: 0.62 };
        rec.collideBoxes = standWhiteboardBoxes(w, h);
        rec.local.set(new THREE.Vector3(-w / 2 - 0.08, 0, -0.33), new THREE.Vector3(w / 2 + 0.08, 0.8 + h + 0.06, 0.3));
      } else {
        rec.local.set(new THREE.Vector3(-w / 2 - 0.03, -h / 2 - 0.08, -0.016), new THREE.Vector3(w / 2 + 0.03, h / 2 + 0.03, 0.08));
      }
      rec.face = face; rec.boardCenterY = cy;
      break;
    }
    case 'pinboard': {
      const [w, h] = d.size;
      const cork = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.03), lambert(d.color));
      const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.08, h + 0.08, 0.02), lambert('#5b4636'));
      frame.position.z = -0.006;
      root.add(tag(rec, cork)); root.add(tag(rec, frame));
      rec.vertical.push(cork);
      rec.local.set(new THREE.Vector3(-w / 2 - 0.04, -h / 2 - 0.04, -0.016), new THREE.Vector3(w / 2 + 0.04, h / 2 + 0.04, 0.016));
      break;
    }
    case 'flashcards': {
      const [w, h] = d.size || [0.16, 0.11];
      const color = d.color || '#f7f1e6';
      const shades = shadeStack(color, 6);
      const thick = 0.0034;
      const n = 6;
      const stack = n * thick;
      const offsets = [
        [-0.0045, 0.0030, 0.04],
        [0.0050, -0.0035, -0.025],
        [-0.0020, 0.0045, 0.02],
        [0.0055, 0.0010, -0.015],
        [-0.0035, -0.0025, 0.018],
        [0.0010, 0.0005, 0],
      ];
      // a slightly larger bottom card as a tray
      const tray = new THREE.Mesh(sharedGeo(`box:${w + 0.008}:${h + 0.008}:${thick * 0.8}`, () => new THREE.BoxGeometry(w + 0.008, h + 0.008, thick * 0.8)), lambert(shade(color, -0.12)));
      tray.position.z = thick * 0.35;
      root.add(tag(rec, tray));
      for (let i = 0; i < n; i++) {
        const card = new THREE.Mesh(sharedGeo(`box:${w}:${h}:${thick}`, () => new THREE.BoxGeometry(w, h, thick)), lambert(shades[i]));
        const [ox, oy, rz] = offsets[i];
        card.position.set(ox, oy, thick * 0.8 + thick / 2 + i * thick);
        card.rotation.z = rz;
        root.add(tag(rec, card));
      }
      rec.tex = canvasTex(256, 176);
      drawDeckTitle(rec.tex.image, obj);
      rec.tex.needsUpdate = true;
      const face = new THREE.Mesh(sharedGeo(`plane:${w * 0.9}x${h * 0.9}`, () => new THREE.PlaneGeometry(w * 0.9, h * 0.9)), new THREE.MeshLambertMaterial({ map: rec.tex }));
      face.position.z = thick * 0.8 + stack + 0.0008;
      root.add(tag(rec, face));
      rec.mesh = face;
      rec.movable = true;
      rec.local.set(new THREE.Vector3(-w / 2 - 0.01, -h / 2 - 0.01, 0), new THREE.Vector3(w / 2 + 0.01, h / 2 + 0.01, stack + 0.008));
      break;
    }
    case 'furniture': {
      const f = buildFurniture(d);
      root.add(f.group);
      for (const m of f.meshes) tag(rec, m);
      if (SURFACE_KINDS.has(d.kind)) for (const m of f.meshes) { m.userData.surface = true; rec.surfaces.push(m); }
      if (COLLIDE_KINDS.has(d.kind) && (obj.transform.position[1] < 0.3 || d.kind === 'block')) rec.collide = { w: d.size.w, d: d.size.d, h: d.size.h };
      if (d.kind === 'jumpPad') rec.jumpPad = true;
      if (isLampKind(d.kind)) setupLamp(rec, f);
      if (f.paperAnchor) rec.paperAnchor = f.paperAnchor;
      if (f.rig) rec.rig = f.rig;
      if (d.kind === 'typewriter') rec.movable = true;
      const { w, h, d: dd } = d.size;
      if (d.kind === 'ceilingLight') rec.local.set(new THREE.Vector3(-w / 2, -0.05, -dd / 2), new THREE.Vector3(w / 2, h, dd / 2));
      else rec.local.set(new THREE.Vector3(-w / 2, 0, -dd / 2), new THREE.Vector3(w / 2, h + (d.kind === 'bed' ? 0.5 : 0), dd / 2));
      break;
    }
    case 'model': {
      const s = d.size || { w: 0.2, h: 0.2, d: 0.2 };
      syncTankFlag(d);
      if (d.tank) normalizeArmor(d);
      const placeholder = new THREE.Mesh(new THREE.BoxGeometry(s.w, s.h, s.d), lambert(d.color || '#9aa3ad'));
      placeholder.position.y = s.h / 2;
      placeholder.name = 'modelPlaceholder';
      root.add(tag(rec, placeholder));
      rec.mesh = placeholder;
      rec.movable = true;
      rec.collide = { w: s.w, d: s.d, h: s.h };
      rec.local.set(new THREE.Vector3(-s.w / 2, 0, -s.d / 2), new THREE.Vector3(s.w / 2, s.h, s.d / 2));
      rec.armorGroup = new THREE.Group(); rec.armorGroup.name = 'armorOverlays'; root.add(rec.armorGroup);
      applyModelScale(rec);
      rec.movable = !d.locked;
      rec.modelReady = mountModel(rec);
      break;
    }
    default: {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), lambert('#888888'));
      m.position.y = 0.15; root.add(tag(rec, m)); rec.unknown = true;
      rec.local.set(new THREE.Vector3(-0.15, 0, -0.15), new THREE.Vector3(0.15, 0.3, 0.15));
    }
  }
}

/** Swap the placeholder for the prepared mesh (async; bytes may come from IndexedDB). */
export async function mountModel(rec) {
  try {
    const built = await buildModelPrepared(rec.obj);
    const d = rec.obj.data;
    // Drop the placeholder (and any previous mesh) but keep the armor group.
    for (const ch of [...rec.root.children]) {
      if (ch === rec.armorGroup || ch.userData?.lockOutline) continue;
      rec.root.remove(ch);
      ch.geometry?.dispose?.();
      if (ch.material && !ch.material.userData?.shared) ch.material.dispose?.();
    }
    rec.hit = [];
    const mesh = new THREE.Mesh(built.geo, makeModelMaterial());
    mesh.name = 'modelMesh';
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    rec.root.add(tag(rec, mesh));
    rec.mesh = mesh;
    rec.modelMesh = mesh;
    rec.baseColors = built.baseColors;
    rec.triangles = built.triangles;
    const s = built.size;
    rec.proxy = makeProxyMesh(s, d.color);
    rec.proxy.visible = false;
    rec.root.add(tag(rec, rec.proxy));
    rec.collide = { w: s.w, d: s.d, h: s.h };
    rec.local.set(new THREE.Vector3(-s.w / 2, 0, -s.d / 2), new THREE.Vector3(s.w / 2, s.h, s.d / 2));
    rec.root.traverse((m) => {
      if (m.geometry && !m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
      if (m.isMesh) m.frustumCulled = true;
    });
    fillArmorGroup(rec.armorGroup, rec);
    rec.obj.data.size = s;
    rec.obj.data.triangles = built.triangles;
    applyModelScale(rec);
    rec.movable = !d.locked;
    syncLockVisual(rec);
    try { const { rebuildColliders } = await import('./world.js'); rebuildColliders(); } catch {}
    requestRender();
    return rec;
  } catch (err) {
    console.warn('Model mount failed:', err);
    rec.modelError = err.message;
    return rec;
  }
}

function setupLamp(rec, f) {
  const gt = glowTexture();
  rec.lamp = { bulbMat: f.bulbMat, shadeMat: f.shadeMat, lightLocal: f.lightLocal, sprites: [], floorGlow: null, flickerSeed: Math.random() * 100 };
  for (const p of f.glowPoints) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: gt, color: '#ffffff', blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    s.position.copy(p); s.renderOrder = 5;
    rec.root.add(s); rec.lamp.sprites.push(s);
  }
  if (f.floorGlow) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: gt, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
    m.rotation.x = -Math.PI / 2; m.renderOrder = 4;
    app.scene.add(m); rec.lamp.floorGlow = m; // world-space (so it lands on the floor/desk under the lamp)
  }
  refreshLamp(rec);
}

/** Apply data.light to bulbs, shade, halos and floor glow (real lights are assigned by lighting.js). */
export function refreshLamp(rec, flicker = 1) {
  const L = rec.obj.data.light; const lp = rec.lamp; if (!lp || !L) return;
  const on = !!L.on;
  const c = new THREE.Color(L.color);
  lp.bulbMat.color.copy(on ? c : new THREE.Color('#4a4a4a'));
  lp.shadeMat.emissive.copy(on ? c.clone().multiplyScalar(0.45 * Math.min(1.5, L.intensity) * flicker) : new THREE.Color('#000000'));
  const kind = rec.obj.data.kind;
  const big = kind === 'ceilingLight' ? 0.9 : kind === 'floorLamp' ? 0.8 : kind === 'stringLights' ? 0.3 : 0.45;
  for (const s of lp.sprites) {
    s.visible = on;
    s.material.color.copy(c).multiplyScalar((kind === 'ceilingLight' ? 0.3 : 0.45) * flicker);
    const sc = big * (0.6 + 0.4 * Math.min(2, L.intensity));
    s.scale.set(sc, sc, sc);
  }
  if (lp.floorGlow) {
    const m = lp.floorGlow;
    m.visible = on;
    const wp = rec.lamp.lightLocal.clone(); rec.root.localToWorld(wp);
    const surfaceY = kind === 'deskLamp' || kind === 'lantern' ? rec.obj.transform.position[1] : 0;
    m.position.set(wp.x, surfaceY + 0.004, wp.z);
    const r = Math.min(L.range * (kind === 'deskLamp' || kind === 'lantern' ? 0.3 : kind === 'ceilingLight' ? 0.32 : 0.45), 5);
    m.scale.set(r * 2, r * 2, 1);
    m.material.color.copy(c).multiplyScalar((kind === 'ceilingLight' ? 0.05 : 0.14) * Math.min(1.6, L.intensity) * flicker);
  }
}

export function lampWorldPos(rec, out = new THREE.Vector3()) { out.copy(rec.lamp.lightLocal); return rec.root.localToWorld(out); }

export function setPaperRes(rec, res) {
  if (rec.obj.type !== 'paper' || rec.res === res) return;
  const [w, h] = res === 'hi' ? PAPER_HI : PAPER_LO;
  const old = rec.tex;
  rec.tex = canvasTex(w, h); rec.res = res;
  paintPaperTex(rec);
  rec.mesh.material.map = rec.tex; rec.mesh.material.color.set('#ffffff'); rec.mesh.material.needsUpdate = true;
  rec.lod = res;
  rec.texHash = paperHash(rec.obj);
  old.dispose();
}

function layersHash(obj) {
  const L = obj.data?.layers;
  if (!L?.length) return '0';
  return `${L.length}:${L[L.length - 1]?.id || ''}:${L.reduce((n, l) => n + (l.points?.length || 0) + (l.type === 'line' ? 1 : 0), 0)}`;
}
function paperHash(obj) {
  return `${obj.editedAt}|${obj.title}|${obj.data.color}|${obj.data.size}|${obj.data.bodyFormat}|${layersHash(obj)}`;
}

/** hi = 640px texture, lo = 256px, far = solid color (texture kept in memory, not bound). */
export function setPaperLod(rec, lod) {
  if (rec.obj.type !== 'paper') return;
  if (rec.lod === lod && (lod === 'far' || rec.res === lod || (lod !== 'far' && rec.mesh.material.map === rec.tex))) return;
  if (lod === 'far') {
    rec.lod = 'far';
    rec.mesh.material.map = null;
    rec.mesh.material.color.set(rec.obj.data.color || '#fffdf6');
    rec.mesh.material.needsUpdate = true;
    return;
  }
  if (rec.res !== lod) setPaperRes(rec, lod);
  rec.lod = lod;
  rec.mesh.material.map = rec.tex;
  rec.mesh.material.color.set('#ffffff');
  rec.mesh.material.needsUpdate = true;
}

export function refreshPaper(rec, force = false) {
  if (rec.obj.type !== 'paper' || !rec.tex) return;
  const h = paperHash(rec.obj);
  if (!force && rec.texHash === h && rec.lod !== 'far') return; // already current
  paintPaperTex(rec); rec.texHash = h;
}

/** Composite the source photo plus any doodle layers into the image card's existing texture. */
export function bakeImageTex(rec) {
  if (rec.obj.type !== 'image' || !rec.tex) return;
  const img = rec.srcImg;
  const mat = rec.mesh?.material;
  if (!img || !mat) return;
  const layers = rec.obj.data.layers;
  if (!layers?.length) {
    rec.tex.image = img;
    rec.tex.needsUpdate = true;
    mat.map = rec.tex; mat.color.set('#ffffff'); mat.needsUpdate = true;
    return;
  }
  const cw = rec.obj.data.canvas?.w || img.naturalWidth || img.width || 800;
  const ch = rec.obj.data.canvas?.h || img.naturalHeight || img.height || 520;
  if (!rec.artCv) rec.artCv = document.createElement('canvas');
  if (rec.artCv.width !== cw || rec.artCv.height !== ch) { rec.artCv.width = cw; rec.artCv.height = ch; }
  const g = rec.artCv.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, cw, ch);
  try { g.drawImage(img, 0, 0, cw, ch); } catch { /* decode not ready */ }
  paintLayers(g, layers, () => bakeImageTex(rec));
  rec.tex.image = rec.artCv;
  rec.tex.needsUpdate = true;
  mat.map = rec.tex; mat.color.set('#ffffff'); mat.needsUpdate = true;
}

export function refreshImage(rec) {
  if (rec.obj.type !== 'image') return;
  if (!rec.srcImg) {
    const img = assetImage(rec.obj.data.assetId, () => { rec.srcImg = assetImage(rec.obj.data.assetId); bakeImageTex(rec); });
    if (img) rec.srcImg = img;
  }
  bakeImageTex(rec);
}

export function ensureImageCanvas(obj, img) {
  if (obj.data.canvas?.w && obj.data.canvas?.h) return obj.data.canvas;
  let w = img?.naturalWidth || img?.width || 800;
  let h = img?.naturalHeight || img?.height || 520;
  const max = 1600;
  if (Math.max(w, h) > max) { const s = max / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
  obj.data.canvas = { w, h };
  return obj.data.canvas;
}

export function disposeRecord(rec) {
  app.scene.remove(rec.root);
  if (rec.lamp?.floorGlow) {
    app.scene.remove(rec.lamp.floorGlow);
    rec.lamp.floorGlow.geometry?.dispose?.();
    const m = rec.lamp.floorGlow.material;
    if (m && !m.userData?.shared) { if (m.map && !m.map.userData?.shared && m.map !== glowTexture()) m.map.dispose?.(); m.dispose?.(); }
  }
  rec.root.traverse((m) => {
    if (m.geometry && !m.geometry.userData?.shared) m.geometry.dispose();
    const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
    for (const mat of mats) {
      if (!mat) continue;
      if (mat.map && !mat.map.userData?.shared && mat.map !== glowTexture() && mat.map !== rec.tex) mat.map.dispose?.();
      if (!mat.userData?.shared) mat.dispose?.();
    }
  });
  rec.tex?.dispose?.();
  app.objects.delete(rec.obj.id);
}

export function rebuildRecord(id) {
  const rec = app.objects.get(id); if (!rec) return null;
  const obj = rec.obj;
  disposeRecord(rec);
  return createRecord(obj);
}

/** Local XZ boxes for a freestanding whiteboard, in object space. */
export function standWhiteboardBoxes(w, h) {
  // Frame is (w+0.06) × 0.03, posts sit at x=±(w/2+0.05), feet are 0.05 × 0.6 at z=-0.03.
  const panelW = w + 0.14;
  const panelD = 0.12;
  const panelZ = 0.02; // covers frame, face, tray (~0.075) and post backs (~-0.05)
  const boardBottom = 0.72;
  const boardTop = 0.8 + h + 0.08;
  const footX = w / 2 + 0.05;
  return [
    { part: 'panel', x: 0, z: panelZ, w: panelW, d: panelD, minY: boardBottom, maxY: boardTop },
    { part: 'foot', x: -footX, z: -0.03, w: 0.08, d: 0.62, minY: 0, maxY: 0.05 },
    { part: 'foot', x: footX, z: -0.03, w: 0.08, d: 0.62, minY: 0, maxY: 0.05 },
  ];
}

/** World-space XZ footprint for collision (single AABB, used as a fallback). */
export function footprint(rec) {
  const boxes = footprints(rec);
  if (!boxes.length) return null;
  return boxes[0];
}

/** All world-space collision volumes for an object. Stand whiteboards emit oriented boxes. */
export function footprints(rec) {
  if (!rec.collide) return [];
  const [x, y0, z] = rec.obj.transform.position;
  const y = y0 || 0;
  const ry = rec.obj.transform.rotation[1] || 0;
  if (rec.collideBoxes?.length) {
    const cos = Math.cos(ry), sin = Math.sin(ry);
    return rec.collideBoxes.map((b) => ({
      x: x + b.x * cos + b.z * sin,
      z: z - b.x * sin + b.z * cos,
      hx: b.w / 2,
      hz: b.d / 2,
      cos,
      sin,
      minY: y + (b.minY ?? 0),
      maxY: y + (b.maxY ?? Infinity),
      objectId: rec.obj.id,
      part: b.part,
    }));
  }
  // Furniture and other collide kinds: yaw-swept AABB of the size box.
  // Exact at 0°/90°; looser at arbitrary yaw. Left as-is (not trivially shared with the board OBB).
  const c = Math.abs(Math.cos(ry)), s = Math.abs(Math.sin(ry));
  const hx = (c * rec.collide.w + s * rec.collide.d) / 2, hz = (s * rec.collide.w + c * rec.collide.d) / 2;
  const minY = rec.collide.h ? y : -Infinity, maxY = rec.collide.h ? y + rec.collide.h : Infinity;
  return [{ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, minY, maxY, objectId: rec.obj.id }];
}

/** Amber edge outline on a locked model (scales with root.scale / scaleMul). */
export function syncLockVisual(rec) {
  if (!rec || rec.obj.type !== 'model') return;
  let g = rec.lockOutline;
  if (!rec.obj.data.locked) {
    if (g) {
      g.parent?.remove(g);
      g.geometry?.dispose?.();
      g.material?.dispose?.();
      rec.lockOutline = null;
    }
    rec.movable = true;
    return;
  }
  rec.movable = false;
  const size = new THREE.Vector3(); rec.local.getSize(size); const c = new THREE.Vector3(); rec.local.getCenter(c);
  size.addScalar(0.05);
  if (g) {
    g.parent?.remove(g);
    g.geometry?.dispose?.();
    g.material?.dispose?.();
  }
  g = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(size.x, size.y, size.z)),
    new THREE.LineBasicMaterial({ color: '#ffcc66', depthTest: false, transparent: true, opacity: 0.95 }),
  );
  g.position.copy(c);
  g.renderOrder = 997;
  g.name = 'lockOutline';
  g.userData.lockOutline = true;
  rec.root.add(g);
  rec.lockOutline = g;
}

export function setModelLocked(rec, on) {
  if (!rec || rec.obj.type !== 'model') return false;
  rec.obj.data.locked = !!on;
  rec.movable = !rec.obj.data.locked;
  if (rec.obj.data.locked && rec.phys) {
    rec.phys.vel?.set?.(0, 0, 0);
    rec.phys.sleep = true;
    rec.phys.onGround = true;
  }
  syncLockVisual(rec);
  rec.obj.editedAt = nowISO();
  markDirty('model-lock');
  requestRender();
  return !!rec.obj.data.locked;
}
