// Creates and updates the 3D runtime record for each saved object.
import * as THREE from 'three';
import { app, requestRender } from '../state.js';
import { buildFurniture } from './furniture.js';
import { renderPaper } from './paperRender.js';
import { renderBoard, paintLayers } from './boardRender.js';
import { bakeWhenFontsReady, fontsUsedInPaper, fontsUsedInLayers } from '../ui/fonts.js';
import { lambert, glowTexture, sharedGeo } from './materials.js';
import { assetImage } from '../ui/assets.js';
import { isLampKind, NOTEBOOK_SIZE } from '../save/schema.js';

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

// ---- notebook cover (app 0.8.2) ----
// The only 3D texture a notebook ever has is this small cover. Page content lives in the DOM overlay
// (src/ui/notebook.js) and is drawn only while the notebook is open.
const COVER_PX = [256, 358];
function drawNotebookCover(canvas, obj) {
  const g = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const color = obj.data?.color || '#2f5d8a';
  g.fillStyle = color; g.fillRect(0, 0, w, h);
  // soft leather-ish vignette so the flat color reads as a cover
  const vg = g.createLinearGradient(0, 0, w, 0);
  vg.addColorStop(0, 'rgba(0,0,0,0.28)'); vg.addColorStop(0.09, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(255,255,255,0.07)');
  g.fillStyle = vg; g.fillRect(0, 0, w, h);
  // spine seam
  g.fillStyle = 'rgba(0,0,0,0.30)'; g.fillRect(22, 0, 3, h);
  g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(25, 0, 1, h);
  // title label
  const lx = 52, lw = w - 52 - 26, ly = 70, lh = 150;
  g.fillStyle = '#f6f0e2'; g.fillRect(lx, ly, lw, lh);
  g.strokeStyle = 'rgba(60,40,20,0.35)'; g.lineWidth = 2; g.strokeRect(lx + 5, ly + 5, lw - 10, lh - 10);
  g.fillStyle = '#8a5a3a'; g.textAlign = 'center';
  g.font = '600 12px system-ui, sans-serif';
  g.fillText('NOTEBOOK', lx + lw / 2, ly + 26);
  g.fillStyle = '#2a241c';
  g.font = '700 24px "Palatino Linotype", Palatino, "Times New Roman", serif';
  const title = String(obj.title || 'Notebook').trim() || 'Notebook';
  const lines = wrapTitle(g, title, lw - 28, 3);
  let y = ly + 62;
  for (const line of lines) { g.fillText(line, lx + lw / 2, y); y += 28; }
  // page count, small, bottom of the label
  const n = obj.data?.pages?.length ?? 0;
  g.fillStyle = 'rgba(42,36,28,0.55)'; g.font = '11px system-ui, sans-serif';
  g.fillText(`${n} page${n === 1 ? '' : 's'}`, lx + lw / 2, ly + lh - 14);
}
export function refreshNotebookCover(rec) {
  if (rec.obj.type !== 'notebook' || !rec.tex) return;
  drawNotebookCover(rec.tex.image, rec.obj);
  rec.tex.needsUpdate = true;
  requestRender();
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
  if (rec.lamp) app.ui?.bumpLighting?.();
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
    case 'notebook': {
      // Lies flat like the flashcard deck: local x/y is the cover plane, +z is up out of the front cover.
      const [w, h] = d.size || NOTEBOOK_SIZE;
      const color = d.color || '#2f5d8a';
      const cover = 0.0028, block = 0.014, T = cover * 2 + block;
      const box = (bw, bh, bd) => sharedGeo(`box:${bw}:${bh}:${bd}`, () => new THREE.BoxGeometry(bw, bh, bd));
      const back = new THREE.Mesh(box(w, h, cover), lambert(shade(color, -0.08)));
      back.position.z = cover / 2;
      const pages = new THREE.Mesh(box(w - 0.006, h - 0.008, block), lambert('#f4efe2'));
      pages.position.set(0.002, 0, cover + block / 2);
      const front = new THREE.Mesh(box(w, h, cover), lambert(color));
      front.position.z = cover + block + cover / 2;
      const spine = new THREE.Mesh(box(0.006, h, T), lambert(shade(color, -0.12)));
      spine.position.set(-w / 2 + 0.003, 0, T / 2);
      const band = new THREE.Mesh(box(0.008, h + 0.002, cover * 0.6), lambert('#1d1d22'));
      band.position.set(w / 2 - 0.02, 0, T + cover * 0.3);
      for (const m of [back, pages, front, spine, band]) root.add(tag(rec, m));
      rec.tex = canvasTex(...COVER_PX);
      drawNotebookCover(rec.tex.image, obj);
      rec.tex.needsUpdate = true;
      const face = new THREE.Mesh(sharedGeo(`plane:${w}x${h}`, () => new THREE.PlaneGeometry(w, h)), new THREE.MeshLambertMaterial({ map: rec.tex }));
      face.position.z = T + 0.0004;
      root.add(tag(rec, face));
      rec.mesh = face; rec.movable = true;
      rec.local.set(new THREE.Vector3(-w / 2, -h / 2, 0), new THREE.Vector3(w / 2, h / 2, T + 0.004));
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
    default: {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), lambert('#888888'));
      m.position.y = 0.15; root.add(tag(rec, m)); rec.unknown = true;
      rec.local.set(new THREE.Vector3(-0.15, 0, -0.15), new THREE.Vector3(0.15, 0.3, 0.15));
    }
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
    m.userData.lampGlow = rec.obj.id;
    m.name = 'lampGlow:' + rec.obj.id;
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

function disposeLampDecor(rec) {
  const lp = rec.lamp;
  if (!lp) return;
  const glow = lp.floorGlow;
  if (glow) {
    glow.removeFromParent?.();
    glow.parent?.remove(glow);
    app.scene.remove(glow);
    glow.visible = false;
    glow.geometry?.dispose?.();
    const mat = glow.material;
    if (mat && !mat.userData?.shared) {
      if (mat.map && !mat.map.userData?.shared && mat.map !== glowTexture()) mat.map.dispose?.();
      mat.dispose?.();
    }
    lp.floorGlow = null;
  }
  for (const s of (lp.sprites || [])) {
    s.removeFromParent?.();
    s.material?.dispose?.();
  }
  lp.sprites = [];
}

export function disposeRecord(rec) {
  try {
    disposeLampDecor(rec);
    rec.root?.removeFromParent?.();
    app.scene.remove(rec.root);
    rec.root?.traverse((m) => {
      if (m.geometry && !m.geometry.userData?.shared) m.geometry.dispose();
      const mats = m.material ? (Array.isArray(m.material) ? m.material : [m.material]) : [];
      for (const mat of mats) {
        if (!mat) continue;
        if (mat.map && !mat.map.userData?.shared && mat.map !== glowTexture() && mat.map !== rec.tex) mat.map.dispose?.();
        if (!mat.userData?.shared) mat.dispose?.();
      }
    });
    rec.tex?.dispose?.();
  } finally {
    if (rec?.obj?.id) app.objects.delete(rec.obj.id);
  }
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
