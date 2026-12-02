// Builds room geometry (floor, ceiling, walls with doorways) and 2D wall colliders.
// Wall and trim boxes are merged per material to cut draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { lambert, floorTexture } from './materials.js';

export const WALL_T = 0.1; // each room's wall thickness (adjacent rooms are back to back)

/** Returns { group, colliders:[{minX,maxX,minZ,maxZ}], surfaces:[mesh], walls:[mesh], ceilings:[mesh] } */
export function buildRoom(room) {
  const L = room.layout;
  const group = new THREE.Group();
  group.name = 'room:' + room.id;
  const colliders = [], walls = [], surfaces = [], ceilings = [], portals = [];
  const wallMeshes = [], trimMeshes = [];
  const minX = L.x - L.width / 2, maxX = L.x + L.width / 2, minZ = L.z - L.depth / 2, maxZ = L.z + L.depth / 2;

  // floor
  const fm = new THREE.MeshLambertMaterial({ color: L.floorColor, map: floorTexture().clone() });
  fm.map.needsUpdate = true; fm.map.repeat.set(L.width / 1.2, L.depth / 1.2);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(L.width, L.depth), fm);
  floor.rotation.x = -Math.PI / 2; floor.position.set(L.x, 0, L.z);
  floor.userData = { surface: true, floor: true, roomId: room.id };
  group.add(floor); surfaces.push(floor);

  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(L.width, L.depth), lambert('#f7f5f0'));
  ceil.rotation.x = Math.PI / 2; ceil.position.set(L.x, L.height, L.z);
  ceil.userData = { ceiling: true };
  group.add(ceil); ceilings.push(ceil);

  const wallMat = lambert(L.wallColor);
  const trimMat = lambert('#8a7f72');
  const H = L.height;
  // Each wall: along axis, from a to b, at fixed coordinate.
  const defs = [
    { wall: 'north', axis: 'x', a: minX, b: maxX, fixed: minZ + WALL_T / 2, center: L.x },
    { wall: 'south', axis: 'x', a: minX, b: maxX, fixed: maxZ - WALL_T / 2, center: L.x },
    { wall: 'west', axis: 'z', a: minZ, b: maxZ, fixed: minX + WALL_T / 2, center: L.z },
    { wall: 'east', axis: 'z', a: minZ, b: maxZ, fixed: maxX - WALL_T / 2, center: L.z },
  ];
  for (const d of defs) {
    const doors = (L.doors || []).filter((dr) => dr.wall === d.wall)
      .map((dr) => ({ s: d.center + dr.offset - dr.width / 2, e: d.center + dr.offset + dr.width / 2, h: Math.min(dr.height || 2.3, H) }))
      .sort((p, q) => p.s - q.s);
    let cur = d.a;
    const seg = (s, e, y0, y1, collide) => {
      if (e - s < 0.01) return;
      const len = e - s, mid = (s + e) / 2, hgt = y1 - y0;
      const geo = d.axis === 'x' ? new THREE.BoxGeometry(len, hgt, WALL_T) : new THREE.BoxGeometry(WALL_T, hgt, len);
      const m = new THREE.Mesh(geo, wallMat);
      if (d.axis === 'x') m.position.set(mid, y0 + hgt / 2, d.fixed); else m.position.set(d.fixed, y0 + hgt / 2, mid);
      m.userData = { wall: true, roomId: room.id };
      group.add(m); walls.push(m); wallMeshes.push(m);
      if (collide) {
        if (d.axis === 'x') colliders.push({ minX: s, maxX: e, minZ: d.fixed - WALL_T / 2, maxZ: d.fixed + WALL_T / 2, wall: true });
        else colliders.push({ minX: d.fixed - WALL_T / 2, maxX: d.fixed + WALL_T / 2, minZ: s, maxZ: e, wall: true });
        const inward = (d.wall === 'north' || d.wall === 'west') ? 1 : -1;
        const bb = d.axis === 'x' ? new THREE.BoxGeometry(len, 0.08, 0.02) : new THREE.BoxGeometry(0.02, 0.08, len);
        const bm = new THREE.Mesh(bb, trimMat);
        if (d.axis === 'x') bm.position.set(mid, 0.04, d.fixed + inward * (WALL_T / 2 + 0.01)); else bm.position.set(d.fixed + inward * (WALL_T / 2 + 0.01), 0.04, mid);
        group.add(bm); trimMeshes.push(bm);
      }
    };
    for (const dr of doors) {
      seg(cur, dr.s, 0, H, true);
      seg(dr.s, dr.e, dr.h, H, false); // lintel
      // lintel collider: only blocks above the door height (you bump your head / can't jump through it)
      if (d.axis === 'x') colliders.push({ minX: dr.s, maxX: dr.e, minZ: d.fixed - WALL_T / 2, maxZ: d.fixed + WALL_T / 2, minY: dr.h, maxY: Infinity, lintel: true });
      else colliders.push({ minX: d.fixed - WALL_T / 2, maxX: d.fixed + WALL_T / 2, minZ: dr.s, maxZ: dr.e, minY: dr.h, maxY: Infinity, lintel: true });
      // door frame trims
      const trim = (pos) => {
        const g = d.axis === 'x' ? new THREE.BoxGeometry(0.06, dr.h, WALL_T + 0.04) : new THREE.BoxGeometry(WALL_T + 0.04, dr.h, 0.06);
        const t = new THREE.Mesh(g, trimMat);
        if (d.axis === 'x') t.position.set(pos, dr.h / 2, d.fixed); else t.position.set(d.fixed, dr.h / 2, pos);
        t.userData = { wall: true, roomId: room.id };
        group.add(t); trimMeshes.push(t);
      };
      trim(dr.s + 0.03); trim(dr.e - 0.03);
      const outward = (d.wall === 'east') ? [1, 0, 0] : (d.wall === 'west') ? [-1, 0, 0] : (d.wall === 'south') ? [0, 0, 1] : [0, 0, -1];
      const midZ = d.axis === 'x' ? d.fixed : (dr.s + dr.e) / 2;
      const midX = d.axis === 'x' ? (dr.s + dr.e) / 2 : d.fixed;
      const c0 = d.axis === 'x' ? [dr.s, 0, d.fixed] : [d.fixed, 0, dr.s];
      const c1 = d.axis === 'x' ? [dr.e, 0, d.fixed] : [d.fixed, 0, dr.e];
      const c2 = d.axis === 'x' ? [dr.e, dr.h, d.fixed] : [d.fixed, dr.h, dr.e];
      const c3 = d.axis === 'x' ? [dr.s, dr.h, d.fixed] : [d.fixed, dr.h, dr.s];
      portals.push({ roomId: room.id, wall: d.wall, otherId: null, width: dr.e - dr.s, height: dr.h, center: [midX, dr.h / 2, midZ], normal: outward, corners: [c0, c1, c2, c3] });
      cur = dr.e;
    }
    seg(cur, d.b, 0, H, true);
  }
  const mergedWalls = mergeMeshes(wallMeshes, wallMat, group);
  const mergedTrims = mergeMeshes(trimMeshes, trimMat, group);
  walls.length = 0;
  if (mergedWalls) { mergedWalls.userData = { wall: true, roomId: room.id }; walls.push(mergedWalls); }
  // door-frame trims are also walls for drop-raycasts
  if (mergedTrims) { mergedTrims.userData = { wall: true, roomId: room.id }; walls.push(mergedTrims); }
  group.traverse((m) => { if (m.geometry && !m.geometry.boundingSphere) m.geometry.computeBoundingSphere(); m.frustumCulled = true; });
  return { group, colliders, walls, surfaces, ceilings, portals };
}

function mergeMeshes(meshes, material, group) {
  if (!meshes.length) return null;
  if (meshes.length === 1) {
    meshes[0].geometry.computeBoundingSphere();
    return meshes[0];
  }
  const geos = [];
  for (const m of meshes) {
    m.updateMatrix();
    const g = m.geometry.clone();
    g.applyMatrix4(m.matrix);
    geos.push(g);
    group.remove(m);
    m.geometry.dispose();
  }
  const merged = mergeGeometries(geos, false);
  geos.forEach((g) => g.dispose());
  if (!merged) return meshes[0];
  merged.computeBoundingSphere();
  merged.computeBoundingBox();
  const mesh = new THREE.Mesh(merged, material);
  group.add(mesh);
  return mesh;
}

export function disposeRoomRuntime(rr) {
  if (!rr) return;
  rr.group.traverse((m) => {
    if (m.geometry) m.geometry.dispose();
    if (m.material) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        if (mat.map && !mat.map.userData?.shared) mat.map.dispose?.();
        if (!mat.userData?.shared) mat.dispose?.();
      }
    }
  });
}

export function roomAt(rooms, x, z) {
  for (const r of rooms) {
    const L = r.layout;
    if (x >= L.x - L.width / 2 && x <= L.x + L.width / 2 && z >= L.z - L.depth / 2 && z <= L.z + L.depth / 2) return r;
  }
  return null;
}
