// Tank armor calculator: best-fit plate planes from 3+ mesh hits, saved on the
// model object, with a view-angle / effective-thickness readout.
import * as THREE from 'three';
import { uid } from '../util.js';

export const DEFAULT_RICOCHET = 70;
export const FLAT_WARN_M = 0.002; // 2 mm of out-of-plane deviation

const tmp = new THREE.Vector3();

export function centroidOf(points) {
  const c = new THREE.Vector3();
  if (!points.length) return c;
  for (const p of points) c.add(asVec(p));
  return c.multiplyScalar(1 / points.length);
}

function asVec(p) {
  if (p.isVector3) return p;
  if (Array.isArray(p)) return new THREE.Vector3(p[0], p[1], p[2]);
  return new THREE.Vector3(p.x, p.y, p.z);
}

/** Newell's method: a robust polygon normal from an ordered loop. */
export function newellNormal(points) {
  const n = new THREE.Vector3();
  const pts = points.map(asVec);
  const len = pts.length;
  for (let i = 0; i < len; i++) {
    const a = pts[i], b = pts[(i + 1) % len];
    n.x += (a.y - b.y) * (a.z + b.z);
    n.y += (a.z - b.z) * (a.x + b.x);
    n.z += (a.x - b.x) * (a.y + b.y);
  }
  if (n.lengthSq() < 1e-16) return new THREE.Vector3(0, 1, 0);
  return n.normalize();
}

/**
 * Best-fit plane through a point cloud: centroid plus the smallest-eigenvalue
 * direction of the 3×3 covariance matrix (PCA / a thin SVD). Inverse iteration
 * finds that normal. Falls back to Newell's method for a polygon.
 */
export function fitPlane(points) {
  const pts = (points || []).map(asVec);
  if (pts.length < 3) throw new Error('A plate needs at least 3 points');
  const c = centroidOf(pts);
  // Covariance
  let xx = 0, xy = 0, xz = 0, yy = 0, yz = 0, zz = 0;
  for (const p of pts) {
    const x = p.x - c.x, y = p.y - c.y, z = p.z - c.z;
    xx += x * x; xy += x * y; xz += x * z;
    yy += y * y; yz += y * z; zz += z * z;
  }
  const invN = 1 / pts.length;
  xx *= invN; xy *= invN; xz *= invN; yy *= invN; yz *= invN; zz *= invN;
  const normal = smallestEigenvec(xx, xy, xz, yy, yz, zz) || newellNormal(pts);
  // Prefer the Newell orientation when the points are a loop, but the PCA axis.
  const nNewell = pts.length >= 3 ? newellNormal(pts) : normal;
  if (normal.dot(nNewell) < 0) normal.negate();
  let maxDev = 0, rms = 0;
  for (const p of pts) {
    const d = Math.abs(p.clone().sub(c).dot(normal));
    if (d > maxDev) maxDev = d;
    rms += d * d;
  }
  rms = Math.sqrt(rms / pts.length);
  return {
    centroid: [c.x, c.y, c.z],
    normal: [normal.x, normal.y, normal.z],
    deviation: maxDev,
    rms,
    flat: maxDev <= FLAT_WARN_M,
  };
}

function smallestEigenvec(xx, xy, xz, yy, yz, zz) {
  // Inverse iteration on (C + εI)^{-1} to extract the smallest-eigenvalue vector.
  const eps = 1e-9;
  const a = xx + eps, b = xy, c = xz, d = yy + eps, e = yz, f = zz + eps;
  const A = inv3(a, b, c, b, d, e, c, e, f);
  if (!A) return null;
  let x = 0.15, y = 0.35, z = 0.9;
  for (let i = 0; i < 24; i++) {
    const nx = A[0] * x + A[1] * y + A[2] * z;
    const ny = A[3] * x + A[4] * y + A[5] * z;
    const nz = A[6] * x + A[7] * y + A[8] * z;
    const len = Math.hypot(nx, ny, nz) || 1;
    x = nx / len; y = ny / len; z = nz / len;
  }
  const v = new THREE.Vector3(x, y, z);
  return v.lengthSq() ? v.normalize() : null;
}

function inv3(a, b, c, d, e, f, g, h, i) {
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-18) return null;
  const inv = 1 / det;
  return [
    A * inv, (c * h - b * i) * inv, (b * f - c * e) * inv,
    B * inv, (a * i - c * g) * inv, (c * d - a * f) * inv,
    C * inv, (b * g - a * h) * inv, (a * e - b * d) * inv,
  ];
}

/** Project points onto the fitted plane (for a flat overlay). */
export function projectToPlane(points, plane) {
  const c = asVec(plane.centroid), n = asVec(plane.normal);
  return points.map((p) => {
    const v = asVec(p);
    const d = v.clone().sub(c).dot(n);
    return v.addScaledVector(n, -d);
  });
}

/**
 * θ is the angle between the incoming view ray and the plate normal (0 = head-on).
 * The normal is flipped so it faces the camera. Returns radians in [0, π/2].
 */
export function viewTheta(cameraPos, plateCentroid, plateNormal) {
  const toPlate = asVec(plateCentroid).sub(asVec(cameraPos));
  if (toPlate.lengthSq() < 1e-12) return 0;
  toPlate.normalize();
  const n = asVec(plateNormal).normalize();
  // Incoming ray is toward the plate; the impact direction is toPlate.
  // Angle from the normal: flip so we measure against the facing side.
  if (n.dot(toPlate) > 0) n.negate(); // want normal opposing the incoming ray
  const cos = THREE.MathUtils.clamp(-n.dot(toPlate), 0, 1);
  return Math.acos(cos);
}

/** Effective thickness t / cos θ. Caps when the incidence is a likely ricochet. */
export function effectiveThickness(thicknessMm, thetaRad, { ricochetDeg = DEFAULT_RICOCHET, cap = true } = {}) {
  const t = +thicknessMm || 0;
  const theta = Math.max(0, Math.min(Math.PI / 2, +thetaRad || 0));
  const ricochet = theta * 180 / Math.PI >= ricochetDeg - 1e-9;
  const cos = Math.cos(theta);
  const max = ricochetDeg * Math.PI / 180;
  const teff = cos < 1e-6 ? Infinity : t / cos;
  if (cap && (ricochet || !Number.isFinite(teff))) {
    const capped = t / Math.max(Math.cos(max), 1e-6);
    return { teff: capped, raw: teff, theta, ricochet: true, capped: true };
  }
  return { teff, raw: teff, theta, ricochet: false, capped: false };
}

export function defaultArmor() {
  return { ricochetDeg: DEFAULT_RICOCHET, plates: [] };
}

export function normalizeArmor(data) {
  if (!data.armor || typeof data.armor !== 'object') data.armor = defaultArmor();
  if (!Array.isArray(data.armor.plates)) data.armor.plates = [];
  if (data.armor.ricochetDeg == null) data.armor.ricochetDeg = DEFAULT_RICOCHET;
  for (const p of data.armor.plates) {
    if (!p.id) p.id = uid('plt');
    if (!p.name) p.name = 'Plate';
    if (p.thickness == null) p.thickness = 80;
    if (!p.color) p.color = '#6b8cff';
    if (!Array.isArray(p.points)) p.points = [];
  }
  return data.armor;
}

export function makePlate({ points, name, thickness = 80, color = '#6b8cff' }) {
  const plane = fitPlane(points);
  const flatPts = projectToPlane(points, plane).map((v) => [v.x, v.y, v.z]);
  return {
    id: uid('plt'),
    name: name || 'Plate',
    thickness: +thickness,
    color,
    points: flatPts,
    plane: { centroid: plane.centroid, normal: plane.normal, deviation: plane.deviation },
  };
}

/** Build a translucent polygon mesh in the model's local space. */
export function plateGeometry(plate) {
  const pts = (plate.points || []).map(asVec);
  if (pts.length < 3) return null;
  const plane = plate.plane || fitPlane(pts);
  const c = asVec(plane.centroid);
  const n = asVec(plane.normal);
  // Fan from the centroid in the plane.
  const positions = [];
  const add = (v) => positions.push(v.x, v.y, v.z);
  for (let i = 0; i < pts.length; i++) {
    add(c); add(pts[i]); add(pts[(i + 1) % pts.length]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  // If the fan winding faces away from the stored normal, flip it.
  if (geo.getAttribute('normal') && tmp.fromBufferAttribute(geo.getAttribute('normal'), 0).dot(n) < 0) {
    const a = geo.getAttribute('position');
    for (let i = 0; i < a.count; i += 3) {
      const x1 = a.getX(i + 1), y1 = a.getY(i + 1), z1 = a.getZ(i + 1);
      a.setXYZ(i + 1, a.getX(i + 2), a.getY(i + 2), a.getZ(i + 2));
      a.setXYZ(i + 2, x1, y1, z1);
    }
    geo.computeVertexNormals();
  }
  return geo;
}

export function plateMaterial(color, { opacity = 0.45, heatmapHex = null } = {}) {
  const c = new THREE.Color(heatmapHex || color || '#6b8cff');
  return new THREE.MeshBasicMaterial({
    color: c, transparent: true, opacity, side: THREE.DoubleSide,
    depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
}

/** Map effective thickness (mm) onto a blue-thick / red-thin heat colour. */
export function heatmapHex(teff, t0) {
  const ratio = Math.max(1, Math.min(4, (teff || t0 || 1) / Math.max(1, t0 || 1)));
  // 1 = head-on (red-orange), 4 = very sloped (deep blue)
  const t = (ratio - 1) / 3;
  const c = new THREE.Color().setHSL(0.02 + 0.58 * t, 0.75, 0.5);
  return '#' + c.getHexString();
}

export function pointToArray(p) { const v = asVec(p); return [v.x, v.y, v.z]; }

export const armorApi = {
  fitPlane,
  newellNormal,
  viewTheta,
  effectiveThickness,
  makePlate,
  projectToPlane,
  heatmapHex,
  DEFAULT_RICOCHET,
  FLAT_WARN_M,
};


/** Fill (or rebuild) a Group with translucent plate meshes parented in local space. */
export function fillArmorGroup(group, rec, { heatmap = false, camera = null } = {}) {
  if (!group) return group;
  while (group.children.length) {
    const ch = group.children[0];
    group.remove(ch);
    ch.geometry?.dispose?.();
    if (ch.material && !ch.material.userData?.shared) ch.material.dispose?.();
  }
  const armor = rec?.obj?.data?.armor;
  if (!armor?.plates?.length) return group;
  const cam = camera;
  rec.root.updateMatrixWorld(true);
  for (const plate of armor.plates) {
    const geo = plateGeometry(plate);
    if (!geo) continue;
    let hex = null;
    if (heatmap && cam && plate.plane) {
      const worldC = rec.root.localToWorld(new THREE.Vector3().fromArray(plate.plane.centroid));
      const worldN = new THREE.Vector3().fromArray(plate.plane.normal).transformDirection(rec.root.matrixWorld).normalize();
      const theta = viewTheta(cam.position, worldC, worldN);
      const { teff } = effectiveThickness(plate.thickness, theta, { ricochetDeg: armor.ricochetDeg });
      hex = heatmapHex(teff, plate.thickness);
    }
    const mesh = new THREE.Mesh(geo, plateMaterial(plate.color, { heatmapHex: heatmap ? hex : null, opacity: 0.45 }));
    mesh.userData.plateId = plate.id;
    mesh.userData.armor = true;
    mesh.renderOrder = 8;
    group.add(mesh);
  }
  return group;
}
