// Builds room geometry (floor, ceiling, walls with doorways and windows) and 2D wall colliders.
// Wall and trim boxes are merged per material to cut draw calls.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { lambert, floorTexture } from './materials.js';

export const WALL_T = 0.1; // each room's wall thickness (adjacent rooms are back to back)
export const MIN_ROOM = 1.5;
const SHARE_EPS = 0.08;

export function roomBounds(L) {
  return {
    minX: L.x - L.width / 2,
    maxX: L.x + L.width / 2,
    minZ: L.z - L.depth / 2,
    maxZ: L.z + L.depth / 2,
  };
}

export function oppositeWall(wall) {
  return { north: 'south', south: 'north', east: 'west', west: 'east' }[wall];
}

export function makeRoomId() {
  return 'room_' + Math.random().toString(36).slice(2, 10);
}

export function defaultLayout({ x = 0, z = 0, width = 5, depth = 5, height = 3 } = {}) {
  return {
    x, z, width, depth, height,
    floorColor: '#d8d2c4',
    wallColor: '#eeeae2',
    ceilingColor: '#f7f5f0',
    doors: [],
    windows: [],
  };
}

/** If two rooms share a wall (back-to-back, overlapping along the wall), return the join, else null. */
export function sharedWall(a, b) {
  const A = roomBounds(a.layout), B = roomBounds(b.layout);
  const xOverlap = Math.min(A.maxX, B.maxX) - Math.max(A.minX, B.minX);
  const zOverlap = Math.min(A.maxZ, B.maxZ) - Math.max(A.minZ, B.minZ);
  if (Math.abs(A.maxX - B.minX) <= SHARE_EPS && zOverlap > 0.4) {
    return { wallA: 'east', wallB: 'west', axis: 'z', pos: (A.maxX + B.minX) / 2, start: Math.max(A.minZ, B.minZ), end: Math.min(A.maxZ, B.maxZ), overlap: zOverlap };
  }
  if (Math.abs(A.minX - B.maxX) <= SHARE_EPS && zOverlap > 0.4) {
    return { wallA: 'west', wallB: 'east', axis: 'z', pos: (A.minX + B.maxX) / 2, start: Math.max(A.minZ, B.minZ), end: Math.min(A.maxZ, B.maxZ), overlap: zOverlap };
  }
  if (Math.abs(A.maxZ - B.minZ) <= SHARE_EPS && xOverlap > 0.4) {
    return { wallA: 'south', wallB: 'north', axis: 'x', pos: (A.maxZ + B.minZ) / 2, start: Math.max(A.minX, B.minX), end: Math.min(A.maxX, B.maxX), overlap: xOverlap };
  }
  if (Math.abs(A.minZ - B.maxZ) <= SHARE_EPS && xOverlap > 0.4) {
    return { wallA: 'north', wallB: 'south', axis: 'x', pos: (A.minZ + B.maxZ) / 2, start: Math.max(A.minX, B.minX), end: Math.min(A.maxX, B.maxX), overlap: xOverlap };
  }
  return null;
}

export function wallCenter(room, wall) {
  const L = room.layout;
  return (wall === 'north' || wall === 'south') ? L.x : L.z;
}

export function wallFixed(room, wall) {
  const b = roomBounds(room.layout);
  if (wall === 'north') return b.minZ;
  if (wall === 'south') return b.maxZ;
  if (wall === 'west') return b.minX;
  return b.maxX;
}

/** Offset (from this room's wall center) that places an opening at a world coordinate along the wall. */
export function offsetFromWorld(room, wall, worldAlong) {
  return worldAlong - wallCenter(room, wall);
}

export function makeOpeningId(kind = 'dor') {
  return kind + '_' + Math.random().toString(36).slice(2, 10);
}

/** World-space interval of a door or window along its wall axis. */
export function openingSpan(room, opening) {
  const mid = wallCenter(room, opening.wall) + (Number(opening.offset) || 0);
  const half = (Number(opening.width) || 1.2) / 2;
  return { wall: opening.wall, mid, s: mid - half, e: mid + half, width: Number(opening.width) || 1.2 };
}

export function spansOverlap(a, b, gap = 0.08) {
  return a.wall === b.wall && a.s < b.e - gap && b.s < a.e - gap;
}

export function openingOverlapsExisting(room, candidate, list) {
  const span = openingSpan(room, candidate);
  return (list || []).some((o) => o !== candidate && spansOverlap(span, openingSpan(room, o)));
}

/** Neighbour whose shared wall contains this world-along coordinate (for hallways with many rooms on one side). */
export function findNeighborAt(room, wall, worldAlong, rooms) {
  for (const other of rooms || []) {
    if (other.id === room.id) continue;
    const share = sharedWall(room, other);
    if (!share || share.wallA !== wall) continue;
    if (worldAlong < share.start - 0.05 || worldAlong > share.end + 0.05) continue;
    return { other, share };
  }
  return null;
}

export function alongOnShare(share, worldAlong, margin = 0.05) {
  return !!share && worldAlong >= share.start - margin && worldAlong <= share.end + margin;
}


/** Returns { group, colliders, surfaces, walls, ceilings, portals } */
export function buildRoom(room) {
  const L = room.layout;
  const group = new THREE.Group();
  group.name = 'room:' + room.id;
  const colliders = [], walls = [], surfaces = [], ceilings = [], portals = [];
  const wallMeshes = [], trimMeshes = [], glassMeshes = [];
  const minX = L.x - L.width / 2, maxX = L.x + L.width / 2, minZ = L.z - L.depth / 2, maxZ = L.z + L.depth / 2;

  const fm = new THREE.MeshLambertMaterial({ color: L.floorColor, map: floorTexture().clone() });
  fm.map.needsUpdate = true; fm.map.repeat.set(L.width / 1.2, L.depth / 1.2);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(L.width, L.depth), fm);
  floor.rotation.x = -Math.PI / 2; floor.position.set(L.x, 0, L.z);
  floor.userData = { surface: true, floor: true, roomId: room.id };
  group.add(floor); surfaces.push(floor);

  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(L.width, L.depth), lambert(L.ceilingColor || '#f7f5f0'));
  ceil.rotation.x = Math.PI / 2; ceil.position.set(L.x, L.height, L.z);
  ceil.userData = { ceiling: true };
  group.add(ceil); ceilings.push(ceil);

  const wallMat = lambert(L.wallColor);
  const trimMat = lambert('#8a7f72');
  const glassMat = new THREE.MeshLambertMaterial({ color: '#c5d8e8', transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
  const H = L.height;
  const defs = [
    { wall: 'north', axis: 'x', a: minX, b: maxX, fixed: minZ + WALL_T / 2, center: L.x },
    { wall: 'south', axis: 'x', a: minX, b: maxX, fixed: maxZ - WALL_T / 2, center: L.x },
    { wall: 'west', axis: 'z', a: minZ, b: maxZ, fixed: minX + WALL_T / 2, center: L.z },
    { wall: 'east', axis: 'z', a: minZ, b: maxZ, fixed: maxX - WALL_T / 2, center: L.z },
  ];
  for (const d of defs) {
    const doorList = Array.isArray(L.doors) ? L.doors : (L.doors ? [L.doors] : (L.door ? [L.door] : []));
    const windowList = Array.isArray(L.windows) ? L.windows : (L.windows ? [L.windows] : (L.window ? [L.window] : []));
    const doors = doorList.filter((dr) => dr && dr.wall === d.wall)
      .map((dr) => ({ s: d.center + dr.offset - dr.width / 2, e: d.center + dr.offset + dr.width / 2, h: Math.min(dr.height || 2.3, H) }))
      .sort((p, q) => p.s - q.s);
    const windows = windowList.filter((w) => w && w.wall === d.wall)
      .map((w) => ({
        s: d.center + w.offset - w.width / 2,
        e: d.center + w.offset + w.width / 2,
        sill: Math.max(0.2, w.sill ?? 0.9),
        h: Math.max(0.4, w.height ?? 1.2),
      }))
      .sort((p, q) => p.s - q.s);

    const seg = (s, e, y0, y1, collide) => {
      if (e - s < 0.01) return;
      const len = e - s, mid = (s + e) / 2, hgt = y1 - y0;
      if (hgt < 0.01) return;
      const geo = d.axis === 'x' ? new THREE.BoxGeometry(len, hgt, WALL_T) : new THREE.BoxGeometry(WALL_T, hgt, len);
      const m = new THREE.Mesh(geo, wallMat);
      if (d.axis === 'x') m.position.set(mid, y0 + hgt / 2, d.fixed); else m.position.set(d.fixed, y0 + hgt / 2, mid);
      m.userData = { wall: true, roomId: room.id };
      group.add(m); walls.push(m); wallMeshes.push(m);
      if (collide) {
        const box = d.axis === 'x'
          ? { minX: s, maxX: e, minZ: d.fixed - WALL_T / 2, maxZ: d.fixed + WALL_T / 2, wall: true }
          : { minX: d.fixed - WALL_T / 2, maxX: d.fixed + WALL_T / 2, minZ: s, maxZ: e, wall: true };
        // Partial-height segments (window sills) get a Y range so the glass opening stays a hole.
        // Full-height walls omit minY/maxY so they keep the original infinite-height 2D collider.
        if (y0 > 0.01) box.minY = y0;
        if (y1 < H - 0.05) box.maxY = y1;
        colliders.push(box);
        if (y0 < 0.01) {
          const inward = (d.wall === 'north' || d.wall === 'west') ? 1 : -1;
          const bb = d.axis === 'x' ? new THREE.BoxGeometry(len, 0.08, 0.02) : new THREE.BoxGeometry(0.02, 0.08, len);
          const bm = new THREE.Mesh(bb, trimMat);
          if (d.axis === 'x') bm.position.set(mid, 0.04, d.fixed + inward * (WALL_T / 2 + 0.01)); else bm.position.set(d.fixed + inward * (WALL_T / 2 + 0.01), 0.04, mid);
          group.add(bm); trimMeshes.push(bm);
        }
      }
    };

    const addPortal = (s, e, y0, y1, kind) => {
      const outward = (d.wall === 'east') ? [1, 0, 0] : (d.wall === 'west') ? [-1, 0, 0] : (d.wall === 'south') ? [0, 0, 1] : [0, 0, -1];
      const midZ = d.axis === 'x' ? d.fixed : (s + e) / 2;
      const midX = d.axis === 'x' ? (s + e) / 2 : d.fixed;
      const c0 = d.axis === 'x' ? [s, y0, d.fixed] : [d.fixed, y0, s];
      const c1 = d.axis === 'x' ? [e, y0, d.fixed] : [d.fixed, y0, e];
      const c2 = d.axis === 'x' ? [e, y1, d.fixed] : [d.fixed, y1, e];
      const c3 = d.axis === 'x' ? [s, y1, d.fixed] : [d.fixed, y1, s];
      portals.push({
        roomId: room.id, wall: d.wall, otherId: null, kind: kind || 'door',
        width: e - s, height: y1 - y0,
        center: [midX, (y0 + y1) / 2, midZ], normal: outward, corners: [c0, c1, c2, c3],
      });
    };

    const addFrame = (pos, h, y0 = 0) => {
      const g = d.axis === 'x' ? new THREE.BoxGeometry(0.06, h, WALL_T + 0.04) : new THREE.BoxGeometry(WALL_T + 0.04, h, 0.06);
      const t = new THREE.Mesh(g, trimMat);
      if (d.axis === 'x') t.position.set(pos, y0 + h / 2, d.fixed); else t.position.set(d.fixed, y0 + h / 2, pos);
      t.userData = { wall: true, roomId: room.id };
      group.add(t); trimMeshes.push(t);
    };

    const addGlass = (s, e, y0, y1) => {
      if (e - s < 0.01 || y1 - y0 < 0.01) return;
      const len = e - s, mid = (s + e) / 2, hgt = y1 - y0;
      const geo = d.axis === 'x' ? new THREE.BoxGeometry(len, hgt, 0.02) : new THREE.BoxGeometry(0.02, hgt, len);
      const m = new THREE.Mesh(geo, glassMat);
      if (d.axis === 'x') m.position.set(mid, y0 + hgt / 2, d.fixed); else m.position.set(d.fixed, y0 + hgt / 2, mid);
      m.userData = { window: true, roomId: room.id };
      group.add(m); glassMeshes.push(m);
    };

    const punchWindows = (s, e) => {
      const hits = windows.filter((w) => w.e > s + 0.05 && w.s < e - 0.05);
      if (!hits.length) { seg(s, e, 0, H, true); return; }
      let cur = s;
      for (const w of hits) {
        const ws = Math.max(s, w.s), we = Math.min(e, w.e);
        if (we - ws < 0.08) continue;
        seg(cur, ws, 0, H, true);
        const top = Math.min(H - 0.15, w.sill + w.h);
        const sill = Math.min(w.sill, top - 0.3);
        seg(ws, we, 0, sill, true);           // wall below the sill (blocks walking)
        addGlass(ws, we, sill, top);
        seg(ws, we, top, H, false);           // lintel visual
        if (d.axis === 'x') colliders.push({ minX: ws, maxX: we, minZ: d.fixed - WALL_T / 2, maxZ: d.fixed + WALL_T / 2, minY: top, maxY: Infinity, lintel: true });
        else colliders.push({ minX: d.fixed - WALL_T / 2, maxX: d.fixed + WALL_T / 2, minZ: ws, maxZ: we, minY: top, maxY: Infinity, lintel: true });
        addFrame(ws + 0.03, top - sill, sill);
        addFrame(we - 0.03, top - sill, sill);
        addPortal(ws, we, sill, top, 'window');
        cur = we;
      }
      seg(cur, e, 0, H, true);
    };

    let cur = d.a;
    for (const dr of doors) {
      punchWindows(cur, dr.s);
      seg(dr.s, dr.e, dr.h, H, false);
      if (d.axis === 'x') colliders.push({ minX: dr.s, maxX: dr.e, minZ: d.fixed - WALL_T / 2, maxZ: d.fixed + WALL_T / 2, minY: dr.h, maxY: Infinity, lintel: true });
      else colliders.push({ minX: d.fixed - WALL_T / 2, maxX: d.fixed + WALL_T / 2, minZ: dr.s, maxZ: dr.e, minY: dr.h, maxY: Infinity, lintel: true });
      addFrame(dr.s + 0.03, dr.h);
      addFrame(dr.e - 0.03, dr.h);
      addPortal(dr.s, dr.e, 0, dr.h, 'door');
      cur = dr.e;
    }
    punchWindows(cur, d.b);
  }
  const mergedWalls = mergeMeshes(wallMeshes, wallMat, group);
  const mergedTrims = mergeMeshes(trimMeshes, trimMat, group);
  walls.length = 0;
  if (mergedWalls) { mergedWalls.userData = { wall: true, roomId: room.id }; walls.push(mergedWalls); }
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
