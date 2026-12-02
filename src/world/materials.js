import * as THREE from 'three';

const cache = new Map();
/** Shared Lambert materials keyed by color (cheap lighting, few shader programs). */
export function lambert(color, extra = {}) {
  const key = color + JSON.stringify(extra);
  if (!cache.has(key)) { const m = new THREE.MeshLambertMaterial({ color, ...extra }); m.userData.shared = true; cache.set(key, m); }
  return cache.get(key);
}
export function basic(color, extra = {}) {
  const key = 'b' + color + JSON.stringify(extra);
  if (!cache.has(key)) { const m = new THREE.MeshBasicMaterial({ color, ...extra }); m.userData.shared = true; cache.set(key, m); }
  return cache.get(key);
}

let floorTex = null;
/** Subtle tile texture shared by all floors (tinted by material color). */
export function floorTexture() {
  if (floorTex) return floorTex;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#f3f3f3'; g.fillRect(0, 0, 64, 64); g.fillRect(64, 64, 64, 64);
  g.strokeStyle = '#dadada'; g.lineWidth = 2; g.strokeRect(0, 0, 128, 128); g.beginPath(); g.moveTo(64, 0); g.lineTo(64, 128); g.moveTo(0, 64); g.lineTo(128, 64); g.stroke();
  floorTex = new THREE.CanvasTexture(c);
  floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
  floorTex.colorSpace = THREE.SRGBColorSpace;
  floorTex.anisotropy = 4; floorTex.userData.shared = true;
  return floorTex;
}

let glowTex = null;
/** Radial gradient used for fake light glows and halos. */
export function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas'); c.width = c.height = 128;
  const g = c.getContext('2d');
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)'); grd.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grd.addColorStop(0.6, 'rgba(255,255,255,0.12)'); grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  glowTex.colorSpace = THREE.SRGBColorSpace; glowTex.userData.shared = true;
  return glowTex;
}

const geoCache = new Map();
/** Shared BufferGeometries (do not dispose on a single object). */
export function sharedGeo(key, make) {
  let g = geoCache.get(key);
  if (!g) { g = make(); g.userData.shared = true; geoCache.set(key, g); }
  return g;
}
