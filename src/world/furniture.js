// Low-poly furniture and lamp builders. Local origin = bottom center, front faces +Z.
// Parts of one color are merged into a single mesh to keep draw calls low.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { lambert } from './materials.js';

function shade(hex, f) {
  const c = new THREE.Color(hex);
  if (f < 1) c.multiplyScalar(f); else c.lerp(new THREE.Color('#ffffff'), f - 1);
  return '#' + c.getHexString();
}

class Parts {
  constructor() { this.byColor = new Map(); }
  add(color, geo, x, y, z, rx = 0, ry = 0, rz = 0) {
    const g = geo.index ? geo : geo;
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    if (!this.byColor.has(color)) this.byColor.set(color, []);
    this.byColor.get(color).push(g.index ? g : g);
    return g;
  }
  box(color, w, h, d, x, y, z, rx, ry, rz) { return this.add(color, new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz); }
  cyl(color, rt, rb, h, x, y, z, seg = 12, rx, ry, rz) { return this.add(color, new THREE.CylinderGeometry(rt, rb, h, seg), x, y, z, rx, ry, rz); }
  build(group, userData = {}) {
    const meshes = [];
    for (const [color, geos] of this.byColor) {
      const merged = mergeGeometries(geos.map((g) => (g.index ? g.toNonIndexed() : g)), false);
      geos.forEach((g) => g.dispose());
      const mesh = new THREE.Mesh(merged, lambert(color));
      mesh.userData = { ...userData };
      group.add(mesh); meshes.push(mesh);
    }
    return meshes;
  }
}

export function shelfBoards(data) {
  const { h } = data.size; const n = Math.max(1, Math.round(data.parts?.shelves ?? 4));
  const out = []; for (let i = 0; i <= n; i++) out.push(0.04 + i * ((h - 0.07) / n));
  return out;
}

/** @returns {{group, meshes, bulbMat?, lightLocal?, glowPoints?}} */
export function buildFurniture(data) {
  const group = new THREE.Group();
  const { w, h, d } = data.size;
  const col = data.color || '#999999';
  const dark = shade(col, 0.6);
  const P = new Parts();
  const parts = data.parts || {};
  let out = { group, meshes: [] };
  switch (data.kind) {
    case 'desk': {
      P.box(col, w, 0.04, d, 0, h - 0.02, 0);
      if (parts.legs !== false) for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.box(dark, 0.05, h - 0.04, 0.05, sx * (w / 2 - 0.05), (h - 0.04) / 2, sz * (d / 2 - 0.05));
      const nd = Math.max(0, Math.min(4, Math.round(parts.drawers ?? 0)));
      for (let i = 0; i < nd; i++) {
        const dh = 0.14, y = h - 0.04 - dh / 2 - i * (dh + 0.01);
        P.box(shade(col, 0.85), w * 0.32, dh, d - 0.08, w / 2 - w * 0.16 - 0.08, y, 0);
        P.box('#2b2b2b', 0.1, 0.015, 0.02, w / 2 - w * 0.16 - 0.08, y, d / 2 - 0.03);
      }
      break;
    }
    case 'table': {
      if (parts.round) {
        const r = Math.min(w, d) / 2;
        P.cyl(col, r, r, 0.04, 0, h - 0.02, 0, 24);
        P.cyl(dark, 0.05, 0.05, h - 0.04, 0, (h - 0.04) / 2, 0, 10);
        P.cyl(dark, r * 0.45, r * 0.5, 0.03, 0, 0.015, 0, 16);
      } else {
        P.box(col, w, 0.04, d, 0, h - 0.02, 0);
        if (parts.legs !== false) for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.box(dark, 0.06, h - 0.04, 0.06, sx * (w / 2 - 0.08), (h - 0.04) / 2, sz * (d / 2 - 0.08));
      }
      break;
    }
    case 'chair': {
      const sy = Math.min(0.46, h * 0.52);
      P.box(col, w, 0.04, d, 0, sy, 0);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.box(dark, 0.035, sy - 0.02, 0.035, sx * (w / 2 - 0.03), (sy - 0.02) / 2, sz * (d / 2 - 0.03));
      if (parts.back !== false) {
        P.box(col, w, h - sy - 0.12, 0.035, 0, sy + 0.12 + (h - sy - 0.12) / 2, d / 2 - 0.02);
        for (const sx of [-1, 1]) P.box(dark, 0.035, 0.14, 0.035, sx * (w / 2 - 0.03), sy + 0.08, d / 2 - 0.02);
      }
      break;
    }
    case 'shelf': {
      const t = 0.03;
      for (const sx of [-1, 1]) P.box(dark, t, h, d, sx * (w / 2 - t / 2), h / 2, 0);
      for (const y of shelfBoards(data)) P.box(col, w - 2 * t, 0.025, d - 0.01, 0, y - 0.0125, 0.005);
      if (parts.back !== false) P.box(shade(col, 0.75), w - 2 * t, h, 0.01, 0, h / 2, -d / 2 + 0.005);
      break;
    }
    case 'bed': {
      const base = h * 0.55;
      P.box(col, w, base, d, 0, base / 2, 0);
      P.box('#f4f1ea', w - 0.06, h - base, d - 0.08, 0, base + (h - base) / 2, 0.02);
      P.box(shade(col, 1.25), w - 0.04, 0.03, d * 0.55, 0, h + 0.01, d * 0.2); // blanket
      const np = Math.max(0, Math.min(3, Math.round(parts.pillows ?? 2)));
      for (let i = 0; i < np; i++) P.box('#ffffff', (w - 0.2) / Math.max(np, 1) - 0.05, 0.1, 0.32, -w / 2 + 0.1 + ((i + 0.5) * (w - 0.2)) / np, h + 0.05, -d / 2 + 0.25);
      if (parts.headboard !== false) P.box(dark, w, h + 0.5, 0.06, 0, (h + 0.5) / 2, -d / 2 - 0.03);
      break;
    }
    case 'cabinet': {
      P.box(col, w, h, d, 0, h / 2, 0);
      const nd = Math.max(1, Math.min(4, Math.round(parts.doors ?? 2)));
      for (let i = 1; i < nd; i++) P.box(dark, 0.008, h - 0.06, 0.006, -w / 2 + (i * w) / nd, h / 2, d / 2 + 0.002);
      for (let i = 0; i < nd; i++) P.box('#2b2b2b', 0.015, 0.12, 0.02, -w / 2 + ((i + 0.5) * w) / nd + (i % 2 ? -1 : 1) * (w / nd) * 0.3, h * 0.6, d / 2 + 0.01);
      break;
    }
    case 'floorLamp': case 'deskLamp': case 'ceilingLight': case 'wallSconce': case 'stringLights': case 'lantern':
      out = buildLamp(data, P, group);
      break;
    case 'block': {
      // solid box / pillar / ledge: standable; a lighter top so edges read clearly
      P.box(col, w, h - 0.02, d, 0, (h - 0.02) / 2, 0);
      P.box(shade(col, 1.35), w, 0.02, d, 0, h - 0.01, 0);
      break;
    }
    case 'jumpPad': {
      // Octane-style jump pad: dark base, bright launch plate, chevron showing the launch direction (+Z)
      const r = Math.min(w, d) / 2;
      P.cyl('#2b2f36', r, r * 1.05, 0.05, 0, 0.025, 0, 20);
      P.cyl(col, r * 0.82, r * 0.82, 0.03, 0, Math.max(0.06, h - 0.015), 0, 20);
      const ch = shade(col, 0.45);
      P.box(ch, 0.09, 0.012, r * 0.9, -r * 0.22, h + 0.006, 0.05, 0, -0.7, 0);
      P.box(ch, 0.09, 0.012, r * 0.9, r * 0.22, h + 0.006, 0.05, 0, 0.7, 0);
      break;
    }
    case 'typewriter': {
      const body = col || '#2a3f33';
      const chrome = '#c5c8c2';
      const dark = shade(body, 0.55);
      const mid = shade(body, 0.88);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.box(dark, 0.04, 0.016, 0.036, sx * (w / 2 - 0.055), 0.008, sz * (d / 2 - 0.055));
      P.box(dark, w * 0.98, 0.022, d * 0.92, 0, 0.024, 0.01);
      P.box(body, w, 0.05, d * 0.9, 0, 0.05, 0.01);
      P.box(body, w * 0.96, 0.075, d * 0.42, 0, 0.112, -d * 0.08);
      P.box(mid, w * 0.98, 0.03, d * 0.34, 0, 0.155, -d * 0.24);
      P.box(mid, w * 0.94, 0.022, 0.20, 0, 0.128, 0.14, -0.28, 0, 0);
      P.box(chrome, 0.09, 0.014, 0.028, 0, 0.155, 0.10);
      P.box(mid, 0.07, 0.008, 0.02, 0, 0.163, 0.105);
      P.box(dark, 0.16, 0.03, 0.07, 0, 0.118, -0.01);
      P.box(chrome, w * 0.96, 0.008, 0.012, 0, 0.172, -d * 0.10);
      P.box(chrome, w * 0.96, 0.008, 0.012, 0, 0.172, -d * 0.32);
      out.needsTypewriterRig = true;
      break;
    }
    default: P.box('#999999', w || 0.5, h || 0.5, d || 0.5, 0, (h || 0.5) / 2, 0);
  }
  out.meshes = P.build(group).concat(out.meshes || []);
  if (out.needsTypewriterRig) {
    const rig = buildTypewriterRig(group, data);
    out.rig = rig;
    out.meshes = out.meshes.concat(rig.hitMeshes);
    out.paperAnchor = rig.paperGroup;
  }
  return out;
}

function buildLamp(data, P, group) {
  const { w, h, d } = data.size;
  const col = data.color || '#333';
  const bulbMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  const shadeMat = new THREE.MeshLambertMaterial({ color: '#f1e5cc', emissive: '#000000', side: THREE.DoubleSide });
  const meshes = [];
  const bulb = (x, y, z, r = 0.045) => { const m = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 8), bulbMat); m.position.set(x, y, z); group.add(m); meshes.push(m); return m; };
  const shadeMesh = (geo, x, y, z) => { const m = new THREE.Mesh(geo, shadeMat); m.position.set(x, y, z); group.add(m); meshes.push(m); return m; };
  let lightLocal = new THREE.Vector3(0, h * 0.8, 0);
  const glowPoints = [];
  let floorGlow = false;
  switch (data.kind) {
    case 'floorLamp': {
      P.cyl(col, 0.14, 0.16, 0.03, 0, 0.015, 0, 16);
      P.cyl(col, 0.015, 0.015, h - 0.25, 0, (h - 0.25) / 2, 0, 8);
      shadeMesh(new THREE.CylinderGeometry(Math.min(w, d) * 0.33, Math.min(w, d) * 0.5, 0.3, 16, 1, true), 0, h - 0.15, 0);
      bulb(0, h - 0.2, 0, 0.05);
      lightLocal.set(0, h - 0.22, 0); glowPoints.push(lightLocal.clone()); floorGlow = true;
      break;
    }
    case 'deskLamp': {
      P.cyl(col, 0.07, 0.08, 0.025, 0, 0.0125, 0, 14);
      P.cyl(col, 0.012, 0.012, h * 0.75, 0, h * 0.38, -0.03, 6, -0.25);
      shadeMesh(new THREE.ConeGeometry(0.08, 0.13, 14, 1, true), 0, h - 0.06, 0.06);
      bulb(0, h - 0.11, 0.06, 0.03);
      lightLocal.set(0, h - 0.13, 0.06); glowPoints.push(lightLocal.clone()); floorGlow = true;
      break;
    }
    case 'ceilingLight': {
      P.cyl(col, w * 0.25, w * 0.25, 0.02, 0, h - 0.01, 0, 12);
      P.cyl(col, 0.01, 0.01, h - 0.06, 0, h / 2, 0, 6);
      shadeMesh(new THREE.CylinderGeometry(w * 0.5, w * 0.5, 0.05, 20), 0, 0.03, 0);
      bulb(0, 0.0, 0, w * 0.32).scale.set(1, 0.12, 1);
      lightLocal.set(0, -0.15, 0); glowPoints.push(new THREE.Vector3(0, -0.02, 0)); floorGlow = true;
      break;
    }
    case 'wallSconce': {
      P.box(col, w * 0.5, h * 0.8, 0.02, 0, h / 2, -d / 2 + 0.01);
      P.cyl(col, 0.01, 0.01, d * 0.6, 0, h * 0.4, -d * 0.15, 6, Math.PI / 2);
      shadeMesh(new THREE.CylinderGeometry(w * 0.5, w * 0.28, h * 0.45, 14, 1, true), 0, h * 0.62, d * 0.12);
      bulb(0, h * 0.58, d * 0.12, 0.035);
      lightLocal.set(0, h * 0.6, d * 0.2 + 0.1); glowPoints.push(new THREE.Vector3(0, h * 0.62, d * 0.12));
      break;
    }
    case 'stringLights': {
      const nb = Math.max(2, Math.min(40, Math.round(data.parts?.bulbs ?? 14)));
      const pts = [];
      for (let i = 0; i <= 24; i++) { const t = i / 24; pts.push(new THREE.Vector3(-w / 2 + t * w, h - Math.sin(t * Math.PI) * h * 0.9 - (Math.sin(t * Math.PI * 3) ** 2) * h * 0.1, 0)); }
      const curve = new THREE.CatmullRomCurve3(pts);
      const wire = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.006, 4, false), lambert(col));
      group.add(wire); meshes.push(wire);
      for (let i = 0; i < nb; i++) { const p = curve.getPoint((i + 0.5) / nb); bulb(p.x, p.y - 0.03, p.z, 0.028); if (i % 3 === 1) glowPoints.push(new THREE.Vector3(p.x, p.y - 0.03, p.z)); }
      lightLocal.set(0, h * 0.2 - 0.3, 0.3);
      break;
    }
    case 'lantern': {
      P.box(col, w, 0.03, d, 0, 0.015, 0);
      P.box(col, w, 0.03, d, 0, h - 0.06, 0);
      P.cyl(col, w * 0.25, w * 0.45, 0.06, 0, h - 0.02, 0, 4, 0, Math.PI / 4);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.box(col, 0.015, h - 0.06, 0.015, sx * (w / 2 - 0.01), (h - 0.06) / 2, sz * (d / 2 - 0.01));
      const glass = new THREE.Mesh(new THREE.BoxGeometry(w * 0.92, h - 0.1, d * 0.92), new THREE.MeshBasicMaterial({ color: '#ffe8c0', transparent: true, opacity: 0.18, depthWrite: false }));
      glass.position.set(0, (h - 0.06) / 2 + 0.01, 0); group.add(glass); meshes.push(glass);
      bulb(0, h * 0.42, 0, 0.035).scale.set(0.7, 1.4, 0.7);
      lightLocal.set(0, h * 0.45, 0); glowPoints.push(lightLocal.clone()); floorGlow = true;
      break;
    }
  }
  return { group, meshes, bulbMat, shadeMat, lightLocal, glowPoints, floorGlow };
}

/** Unshifted keys in basket order (left to right). Shifted glyphs share the same typebar. */
export const TW_BAR_CHARS = '`1234567890-=qwertyuiop[]\\asdfghjkl;\'zxcvbnm,./';
export const TW_SHIFT = {
  '`': '~', '1': '!', '2': '@', '3': '#', '4': '$', '5': '%', '6': '^', '7': '&', '8': '*', '9': '(', '0': ')',
  '-': '_', '=': '+',
  '[': '{', ']': '}', '\\': '|',
  ';': ':', "'": '"',
  ',': '<', '.': '>', '/': '?',
};
export const TW_UNSHIFT = Object.fromEntries(Object.entries(TW_SHIFT).map(([k, v]) => [v, k]));
export function twKeyId(ch) {
  const c = String(ch);
  if (c === ' ') return ' ';
  if (TW_UNSHIFT[c]) return TW_UNSHIFT[c];
  return c.toLowerCase();
}
export const TW_ROWS = [
  { chars: '`1234567890-=', z: 0.178, y: 0.163, stagger: 0, rx: -0.28 },
  { chars: 'qwertyuiop[]\\', z: 0.142, y: 0.154, stagger: 0.4, rx: -0.28 },
  { chars: 'asdfghjkl;\'', z: 0.106, y: 0.146, stagger: 0.15, rx: -0.28 },
  { chars: 'zxcvbnm,./', z: 0.072, y: 0.138, stagger: 0.45, rx: -0.28 },
];

function mergeGroup(children, material) {
  const geos = [];
  for (const ch of children) {
    ch.updateMatrix();
    const g = ch.geometry.clone();
    g.applyMatrix4(ch.matrix);
    geos.push(g.index ? g.toNonIndexed() : g);
  }
  const merged = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  children.forEach((ch) => ch.geometry && ch.geometry.dispose());
  return new THREE.Mesh(merged, material);
}

function buildTypewriterRig(group, data) {
  const { w, d } = data.size;
  const chrome = '#c5c8c2';
  const keyCap = '#efe6d6';
  const keyDark = '#2a2a2a';
  const platenCol = '#2b2420';
  const barMetal = lambert('#d7d2c6', { emissive: '#2c2a24', emissiveIntensity: 0.35 });
  const slugMat = lambert('#f2c14a', { emissive: '#6a3e00', emissiveIntensity: 0.5 });
  const hitMeshes = [];

  const platenR = 0.03;
  const platenY = 0.195;
  const platenZ = -d * 0.22;
  const charPitch = 0.0048;
  const paperWidth = 0.22;
  const margin = 0.018;
  const cols = Math.max(8, Math.floor((paperWidth - margin * 2) / charPitch));
  const bellCol = Math.max(1, cols - 5);
  const maxLines = 18;
  const lineAngle = 0.48; // ~27° per line: current word is a tall, camera-facing band
  const sheetPitch = 0.020; // meters per line on the standing sheet above the platen
  const carriageXFor = (col) => paperWidth / 2 - margin - col * charPitch;

  const dummy = new THREE.Object3D();
  const keys = Object.create(null);
  const keyDefs = [];
  const kw = 0.0175, kh = 0.011, kd = 0.02, gap = 0.0032;
  for (const row of TW_ROWS) {
    const n = row.chars.length;
    const total = n * (kw + gap) - gap;
    const x0 = -total / 2 + row.stagger * (kw + gap) * 0.5;
    for (let i = 0; i < n; i++) {
      const ch = row.chars[i];
      keyDefs.push({ ch, x: x0 + i * (kw + gap) + kw / 2, y: row.y, z: row.z, rx: row.rx, sx: 1, sy: 1, sz: 1 });
    }
  }
  // space and shifts use the same unit key geo, scaled
  keyDefs.push({ ch: ' ', x: 0, y: 0.128, z: 0.035, rx: -0.2, sx: 0.20 / 0.0175, sy: 0.01 / 0.011, sz: 0.024 / 0.02 });
  keyDefs.push({ ch: 'ShiftLeft', x: -w * 0.36, y: 0.142, z: 0.10, rx: -0.22, sx: 0.038 / 0.0175, sy: 0.014 / 0.011, sz: 0.032 / 0.02 });
  keyDefs.push({ ch: 'ShiftRight', x: w * 0.36, y: 0.142, z: 0.10, rx: -0.22, sx: 0.038 / 0.0175, sy: 0.014 / 0.011, sz: 0.032 / 0.02 });

  const keyGeo = new THREE.BoxGeometry(kw, kh, kd);
  const keyMesh = new THREE.InstancedMesh(keyGeo, lambert(keyCap), keyDefs.length);
  keyMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  keyMesh.frustumCulled = false;
  keyMesh.castShadow = false;
  const writeKey = (i, press = 0) => {
    const k = keyDefs[i];
    dummy.position.set(k.x, k.y - press * 0.0065, k.z);
    dummy.rotation.set(k.rx, 0, 0);
    dummy.scale.set(k.sx, k.sy, k.sz);
    dummy.updateMatrix();
    keyMesh.setMatrixAt(i, dummy.matrix);
  };
  keyDefs.forEach((k, i) => { writeKey(i, 0); keys[k.ch] = { i, y0: k.y, def: k }; });
  // map unshifted letters already in keys; space already
  keyMesh.instanceMatrix.needsUpdate = true;
  group.add(keyMesh);
  hitMeshes.push(keyMesh);

  const shifts = [
    { i: keys.ShiftLeft.i, y0: keys.ShiftLeft.y0 },
    { i: keys.ShiftRight.i, y0: keys.ShiftRight.y0 },
  ];

  // Carriage: slides along X. Roller holds platen + chrome bits (merged) + paper.
  const carriage = new THREE.Group();
  group.add(carriage);
  const roller = new THREE.Group();
  roller.position.set(0, platenY, platenZ);
  carriage.add(roller);
  const platen = new THREE.Mesh(new THREE.CylinderGeometry(platenR, platenR, w * 0.88, 16), lambert(platenCol));
  platen.rotation.z = Math.PI / 2;
  platen.frustumCulled = false;
  roller.add(platen);
  hitMeshes.push(platen);
  const chromeBits = [];
  for (const sx of [-1, 1]) {
    const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.022, 10), lambert(chrome));
    knob.rotation.z = Math.PI / 2;
    knob.position.x = sx * w * 0.47;
    chromeBits.push(knob);
  }
  const bailBar = new THREE.Mesh(new THREE.CylinderGeometry(0.0045, 0.0045, w * 0.72, 8), lambert(chrome));
  bailBar.rotation.z = Math.PI / 2;
  bailBar.position.set(0, 0.043, 0.04);
  chromeBits.push(bailBar);
  for (const sx of [-w * 0.28, w * 0.28]) {
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.045, 0.008), lambert(chrome));
    arm.position.set(sx, 0.02, 0.02);
    chromeBits.push(arm);
  }
  const chromeCarriage = mergeGroup(chromeBits, lambert(chrome));
  chromeCarriage.frustumCulled = false;
  roller.add(chromeCarriage);
  hitMeshes.push(chromeCarriage);
  const paperGroup = new THREE.Group();
  roller.add(paperGroup);

  // Return lever: long chrome arm + contrasting red knob, pivoted on the right-front so the
  // terminal camera sees a large throw up and toward the typist.
  const lever = new THREE.Group();
  lever.position.set(w * 0.40, 0.155, 0.02);
  const armLen = 0.145;
  const leverArm = new THREE.Mesh(new THREE.CylinderGeometry(0.0065, 0.009, armLen, 10), lambert('#e2ddd0', { emissive: '#3a362c', emissiveIntensity: 0.28 }));
  leverArm.position.set(0, armLen / 2, 0);
  leverArm.frustumCulled = false;
  const leverHandle = new THREE.Mesh(new THREE.SphereGeometry(0.018, 12, 10), lambert('#8a1b1b', { emissive: '#4a0c0c', emissiveIntensity: 0.4 }));
  leverHandle.position.set(0, armLen + 0.008, 0);
  leverHandle.frustumCulled = false;
  lever.add(leverArm, leverHandle);
  const leverRestQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15, 0.15, 0.55, 'XYZ'));
  const leverHitQ = new THREE.Quaternion().setFromEuler(new THREE.Euler(1.15, 0.05, 0.2, 'XYZ'));
  lever.quaternion.copy(leverRestQ);
  group.add(lever);
  hitMeshes.push(leverArm, leverHandle);

  const ribbon = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.01, 0.008), lambert('#6b1c1c'));
  ribbon.position.set(0, platenY + 0.000, platenZ + 0.050);
  ribbon.frustumCulled = false;
  group.add(ribbon);
  hitMeshes.push(ribbon);
  const ribbonY0 = ribbon.position.y;

  const basket = new THREE.Group();
  group.add(basket);
  const basketY0 = 0;

  const strike = new THREE.Vector3(
    0,
    platenY + Math.cos(1.15) * (platenR + 0.003),
    platenZ + Math.sin(1.15) * (platenR + 0.003),
  );
  const bars = [];
  const n = TW_BAR_CHARS.length;
  const armGeo = new THREE.BoxGeometry(0.0052, 0.004, 1);
  armGeo.translate(0, 0, 0.5);
  const slugGeo = new THREE.BoxGeometry(0.011, 0.015, 0.01);
  const armMesh = new THREE.InstancedMesh(armGeo, barMetal, n);
  const slugMesh = new THREE.InstancedMesh(slugGeo, slugMat, n);
  armMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  slugMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  armMesh.frustumCulled = false;
  slugMesh.frustumCulled = false;
  basket.add(armMesh);
  basket.add(slugMesh);
  hitMeshes.push(armMesh, slugMesh);

  const writeBar = (i, t = 0) => {
    const b = bars[i];
    const k = t < 0 ? 0 : t > 1 ? 1 : t;
    dummy.position.copy(b.pivot);
    dummy.quaternion.slerpQuaternions(b.restQ, b.strikeQ, k);
    dummy.scale.set(1, 1, b.L);
    dummy.updateMatrix();
    armMesh.setMatrixAt(i, dummy.matrix);
    const tip = new THREE.Vector3(0, 0, b.L).applyQuaternion(dummy.quaternion);
    dummy.position.copy(b.pivot).add(tip);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    slugMesh.setMatrixAt(i, dummy.matrix);
    b.t = k;
  };

  for (let i = 0; i < n; i++) {
    const ch = TW_BAR_CHARS[i];
    const fan = -0.98 + (i / Math.max(1, n - 1)) * 1.96;
    const pivot = new THREE.Vector3(Math.sin(fan) * 0.09, 0.108, platenZ + 0.072 + Math.cos(fan) * 0.025);
    const strikeDir = strike.clone().sub(pivot).normalize();
    // Rest in the basket (toward the keys, +Z and slightly down) so the standing
    // paper above the platen stays unobstructed except during a strike.
    const restTip = new THREE.Vector3(pivot.x * 0.22, 0.072, 0.09);
    const restDir = restTip.clone().sub(pivot).normalize();
    const strikeQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), strikeDir);
    const restQ = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), restDir);
    const L = strike.clone().sub(pivot).length();
    bars.push({ ch, i, pivot, restQ, strikeQ, L, t: 0 });
  }
  for (let i = 0; i < n; i++) writeBar(i, 0);
  armMesh.instanceMatrix.needsUpdate = true;
  slugMesh.instanceMatrix.needsUpdate = true;

  const barIndex = (ch) => {
    const id = twKeyId(ch);
    if (id === ' ') return -1;
    return TW_BAR_CHARS.indexOf(id);
  };

  const setKeyPress = (ch, press) => {
    const id = ch === ' ' ? ' ' : (ch === 'ShiftLeft' || ch === 'ShiftRight' ? ch : twKeyId(ch));
    const k = keys[id];
    if (!k) return;
    writeKey(k.i, press);
    keyMesh.instanceMatrix.needsUpdate = true;
  };
  const setBarT = (i, t) => {
    if (i < 0 || i >= bars.length) return;
    writeBar(i, t);
    armMesh.instanceMatrix.needsUpdate = true;
    slugMesh.instanceMatrix.needsUpdate = true;
  };
  const setShiftPress = (press) => {
    for (const s of shifts) writeKey(s.i, press);
    keyMesh.instanceMatrix.needsUpdate = true;
  };

  // A single invisible box so picking stays cheap even if instances are skipped.
  const proxy = new THREE.Mesh(new THREE.BoxGeometry(w, data.size.h, d), new THREE.MeshBasicMaterial({ visible: false }));
  proxy.position.y = data.size.h / 2;
  group.add(proxy);
  hitMeshes.push(proxy);

  return {
    keys, shifts, bars, barIndex, twKeyId, carriage, roller, platen, lever, ribbon, ribbonY0,
    basket, basketY0, paperGroup, strike, charPitch, paperWidth, margin, cols, bellCol, maxLines, lineAngle,
    carriageXFor, platenY, platenZ, platenR, sheetPitch, hitMeshes,
    leverRest: 0, leverHit: 1, leverRestQ, leverHitQ,
    keyMesh, armMesh, slugMesh, setKeyPress, setBarT, setShiftPress, writeKey, writeBar,
  };
}
