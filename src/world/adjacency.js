// Pure room-adjacency geometry (no THREE, no DOM): which rooms back onto which wall, and where.
// A wall of one room may border SEVERAL neighbours, each over its own segment, so every query here
// returns segments (or a list of them) instead of "the" neighbour. Openings (doors / windows) are
// stored per room as { id, wall, offset, width, height[, sill] } with `offset` measured from that
// wall's centre; two rooms' openings that face each other share one `id` (a "mate pair").
// Keeping this module free of rendering code lets the save-normaliser use it too.

export const SHARE_EPS = 0.08;   // two walls count as back-to-back when within this distance
export const MIN_SHARE = 0.4;    // ...and they overlap along the wall by at least this much
export const EDGE_TOL = 0.05;    // tolerance when a point / span sits on a segment end
export const DOOR_INSET = 0.1;   // keep a doorway this far from the ends of the shared segment
export const MIN_DOOR = 0.7;
export const MIN_WINDOW = 0.4;
const ALIGN_TOL = 0.15;          // mates must line up (centre and width) within this much
const KINDS = ['doors', 'windows'];

export function roomBounds(L) {
  return { minX: L.x - L.width / 2, maxX: L.x + L.width / 2, minZ: L.z - L.depth / 2, maxZ: L.z + L.depth / 2 };
}

export function oppositeWall(wall) {
  return { north: 'south', south: 'north', east: 'west', west: 'east' }[wall];
}

export function wallCenter(room, wall) {
  const L = room.layout;
  return (wall === 'north' || wall === 'south') ? L.x : L.z;
}

/** Offset (from this room's wall centre) that places an opening at a world coordinate along the wall. */
export function offsetFromWorld(room, wall, worldAlong) {
  return worldAlong - wallCenter(room, wall);
}

/** World-space extent of a room's wall along its own axis: [lo, hi]. */
export function wallExtent(room, wall) {
  const b = roomBounds(room.layout);
  return (wall === 'north' || wall === 'south') ? [b.minX, b.maxX] : [b.minZ, b.maxZ];
}

/**
 * Every wall that room `a` shares with room `b` (back to back, overlapping along the wall).
 * Two ordinary rectangles share at most one; interior-overlapping rooms can report more.
 */
export function sharedWalls(a, b) {
  const A = roomBounds(a.layout), B = roomBounds(b.layout);
  const xOverlap = Math.min(A.maxX, B.maxX) - Math.max(A.minX, B.minX);
  const zOverlap = Math.min(A.maxZ, B.maxZ) - Math.max(A.minZ, B.minZ);
  const out = [];
  if (Math.abs(A.maxX - B.minX) <= SHARE_EPS && zOverlap > MIN_SHARE) {
    out.push({ wallA: 'east', wallB: 'west', axis: 'z', pos: (A.maxX + B.minX) / 2, start: Math.max(A.minZ, B.minZ), end: Math.min(A.maxZ, B.maxZ), overlap: zOverlap });
  }
  if (Math.abs(A.minX - B.maxX) <= SHARE_EPS && zOverlap > MIN_SHARE) {
    out.push({ wallA: 'west', wallB: 'east', axis: 'z', pos: (A.minX + B.maxX) / 2, start: Math.max(A.minZ, B.minZ), end: Math.min(A.maxZ, B.maxZ), overlap: zOverlap });
  }
  if (Math.abs(A.maxZ - B.minZ) <= SHARE_EPS && xOverlap > MIN_SHARE) {
    out.push({ wallA: 'south', wallB: 'north', axis: 'x', pos: (A.maxZ + B.minZ) / 2, start: Math.max(A.minX, B.minX), end: Math.min(A.maxX, B.maxX), overlap: xOverlap });
  }
  if (Math.abs(A.minZ - B.maxZ) <= SHARE_EPS && xOverlap > MIN_SHARE) {
    out.push({ wallA: 'north', wallB: 'south', axis: 'x', pos: (A.minZ + B.maxZ) / 2, start: Math.max(A.minX, B.minX), end: Math.min(A.maxX, B.maxX), overlap: xOverlap });
  }
  return out;
}

/** First shared wall (kept for callers that only need "are these two rooms adjacent"). */
export function sharedWall(a, b) {
  return sharedWalls(a, b)[0] || null;
}

/** Every neighbour of `room` along ONE wall, each with its own shared segment, ordered along the wall. */
export function neighborsOnWall(room, wall, rooms) {
  const out = [];
  for (const other of rooms || []) {
    if (!other || other.id === room.id) continue;
    for (const share of sharedWalls(room, other)) {
      if (share.wallA === wall) out.push({ other, share, start: share.start, end: share.end });
    }
  }
  return out.sort((p, q) => p.start - q.start || p.end - q.end);
}

/** Every neighbour of `room` on every wall. */
export function allNeighbors(room, rooms) {
  const out = [];
  for (const wall of ['north', 'south', 'east', 'west']) out.push(...neighborsOnWall(room, wall, rooms).map((n) => ({ ...n, wall })));
  return out;
}

/**
 * The neighbour actually behind a world coordinate on `wall`. Segments of neighbouring rooms touch
 * end to end, so near a boundary the point may fall inside the tolerance of two of them: prefer the
 * segment that strictly contains the point, then the one whose centre is closest.
 */
export function neighborAtPoint(room, wall, worldAlong, rooms) {
  const cands = neighborsOnWall(room, wall, rooms).filter((n) => worldAlong >= n.start - EDGE_TOL && worldAlong <= n.end + EDGE_TOL);
  if (!cands.length) return null;
  const strict = cands.filter((n) => worldAlong >= n.start && worldAlong <= n.end);
  const pool = strict.length ? strict : cands;
  pool.sort((p, q) => Math.abs((p.start + p.end) / 2 - worldAlong) - Math.abs((q.start + q.end) / 2 - worldAlong));
  return pool[0];
}

/** Back-compat wrapper: { other, share } for the neighbour behind a world coordinate, or null. */
export function findNeighborAt(room, wall, worldAlong, rooms) {
  const n = neighborAtPoint(room, wall, worldAlong, rooms);
  return n ? { other: n.other, share: n.share } : null;
}

/** All neighbours whose segment overlaps the world span [s, e] on `wall` (a span can straddle several). */
export function neighborsOverlappingSpan(room, wall, s, e, rooms, min = EDGE_TOL) {
  return neighborsOnWall(room, wall, rooms)
    .map((n) => ({ ...n, covered: Math.min(e, n.end) - Math.max(s, n.start) }))
    .filter((n) => n.covered > min)
    .sort((p, q) => q.covered - p.covered);
}

export function alongOnShare(share, worldAlong, margin = EDGE_TOL) {
  return !!share && worldAlong >= share.start - margin && worldAlong <= share.end + margin;
}

export function makeOpeningId(kind = 'dor') {
  return kind + '_' + Math.random().toString(36).slice(2, 10);
}

/** World-space interval of a door or window along its wall axis. */
export function openingSpan(room, opening) {
  const width = Number(opening.width) || 1.2;
  const mid = wallCenter(room, opening.wall) + (Number(opening.offset) || 0);
  return { wall: opening.wall, mid, s: mid - width / 2, e: mid + width / 2, width };
}

export function spansOverlap(a, b, gap = 0.08) {
  return a.wall === b.wall && a.s < b.e - gap && b.s < a.e - gap;
}

export function openingOverlapsExisting(room, candidate, list) {
  const span = openingSpan(room, candidate);
  return (list || []).some((o) => o !== candidate && spansOverlap(span, openingSpan(room, o)));
}

/**
 * Decide where a doorway (or window) requested at `worldAlong` on `room`'s `wall` really goes.
 * The neighbour is the room behind the requested point. A door can join only ONE room, so when its
 * span would cross into the next neighbour (or run past the end of the shared segment) it is
 * CLAMPED: slid along the wall (and narrowed if it must) until it lies wholly inside that one
 * neighbour's segment. When no room is behind the point, or the segment is too short, it is
 * rejected with a reason the UI can show.
 */
export function fitOpening(room, wall, worldAlong, width, rooms, { only = null, minWidth = MIN_DOOR, inset = DOOR_INSET } = {}) {
  let cand;
  if (only) {
    cand = neighborsOnWall(room, wall, [only]);
    cand = cand.length ? (Number.isFinite(worldAlong) ? (neighborAtPoint(room, wall, worldAlong, [only]) || cand[0]) : cand[0]) : null;
  } else if (Number.isFinite(worldAlong)) {
    cand = neighborAtPoint(room, wall, worldAlong, rooms);
    if (!cand) {
      const any = neighborsOnWall(room, wall, rooms);
      return { ok: false, reason: any.length ? 'No room behind that part of the wall' : 'Doorways snap to a wall shared with another room' };
    }
  } else {
    const all = neighborsOnWall(room, wall, rooms);
    if (all.length > 1) return { ok: false, reason: 'This wall borders several rooms - click the wall where the doorway should go' };
    cand = all[0] || null;
  }
  if (!cand) return { ok: false, reason: 'Doorways snap to a wall shared with another room' };
  const { share, other } = cand;
  const w = Math.min(width, share.overlap - 2 * inset);
  if (w < minWidth) return { ok: false, reason: `The wall shared with ${other.name || 'that room'} is too short for a doorway` };
  const want = Number.isFinite(worldAlong) ? worldAlong : (share.start + share.end) / 2;
  const lo = share.start + inset + w / 2, hi = share.end - inset - w / 2;
  const along = Math.min(hi, Math.max(lo, want));
  const clamped = Math.abs(along - want) > 1e-6 || w < width - 1e-6;
  return { ok: true, other, share, along, width: w, clamped, requested: want };
}

/** Openings in OTHER rooms that are the mate of `opening` (same id first, else geometry for legacy saves). */
export function findMates(room, opening, plural, rooms) {
  const out = [];
  if (opening.id) {
    for (const r of rooms || []) {
      if (r.id === room.id) continue;
      for (const o of r.layout[plural] || []) if (o && o.id === opening.id) out.push({ room: r, opening: o });
    }
    if (out.length) return out;
  }
  const sp = openingSpan(room, opening);
  for (const n of neighborsOverlappingSpan(room, opening.wall, sp.s, sp.e, rooms)) {
    for (const o of n.other.layout[plural] || []) {
      if (!o || o.wall !== n.share.wallB) continue;
      const os = openingSpan(n.other, o);
      if (Math.abs(os.mid - sp.mid) <= ALIGN_TOL && Math.abs(os.width - sp.width) <= ALIGN_TOL) out.push({ room: n.other, opening: o });
    }
  }
  return out;
}

/** Do `x` (in roomX) and `y` (in roomY) still face each other: adjacent, opposite walls, lined up, inside the segment? */
export function alignedPair(roomX, x, roomY, y) {
  for (const share of sharedWalls(roomX, roomY)) {
    if (share.wallA !== x.wall || share.wallB !== y.wall) continue;
    const a = openingSpan(roomX, x), b = openingSpan(roomY, y);
    if (Math.abs(a.mid - b.mid) > ALIGN_TOL || Math.abs(a.width - b.width) > ALIGN_TOL) continue;
    if (a.s < share.start - 0.08 || a.e > share.end + 0.08) continue;
    return true;
  }
  return false;
}

/**
 * Keep an opening where it is IN THE WORLD when its room is resized (the centre of a wall moves when
 * a handle is dragged, and offsets are measured from that centre). `before` is the room's old layout.
 * An opening whose centre now lies off the wall is dropped; one that only hangs over a corner is slid
 * back onto the wall; if sliding makes two openings overlap, the later one is dropped.
 * Returns how many were dropped.
 */
export function pinOpeningsToWorld(room, before, margin = 0.15) {
  let dropped = 0;
  const oldRoom = { layout: before };
  for (const plural of KINDS) {
    const keep = [];
    for (const o of room.layout[plural] || []) {
      if (!o) continue;
      const oldMid = wallCenter(oldRoom, o.wall) + (Number(o.offset) || 0);
      const [lo, hi] = wallExtent(room, o.wall);
      const half = (Number(o.width) || 1.2) / 2;
      if (oldMid < lo + margin || oldMid > hi - margin || hi - lo < 2 * half + 2 * margin) { dropped++; continue; }
      const mid = Math.min(hi - margin - half, Math.max(lo + margin + half, oldMid));
      o.offset = mid - wallCenter(room, o.wall);
      if (openingOverlapsExisting(room, o, keep)) { dropped++; continue; }
      keep.push(o);
    }
    room.layout[plural] = keep;
  }
  return dropped;
}

function tryMate(room, x, plural, rooms) {
  const sp = openingSpan(room, x);
  const isDoor = plural === 'doors';
  const nb = neighborAtPoint(room, x.wall, sp.mid, rooms);
  if (!nb) return null;
  const { other, share } = nb;
  // The mate must sit wholly inside this one neighbour's segment: slide / narrow x if it straddles.
  const w = Math.min(sp.width, share.overlap - 2 * (isDoor ? DOOR_INSET : 0.05));
  if (w < (isDoor ? MIN_DOOR : MIN_WINDOW)) return null;
  const inset = isDoor ? DOOR_INSET : 0.05;
  let mid = Math.min(share.end - inset - w / 2, Math.max(share.start + inset + w / 2, sp.mid));
  const moved = Math.abs(mid - sp.mid) > 1e-6 || Math.abs(w - sp.width) > 1e-6;
  const cand = { wall: share.wallB, offset: offsetFromWorld(other, share.wallB, mid), width: w };
  if (openingOverlapsExisting(other, cand, other.layout[plural])) return null;
  if (moved) {
    const nx = { ...x, offset: offsetFromWorld(room, x.wall, mid), width: w };
    if (openingOverlapsExisting(room, nx, (room.layout[plural] || []).filter((o) => o !== x))) return null;
    x.offset = nx.offset; x.width = w;
  }
  if (!x.id) x.id = makeOpeningId(isDoor ? 'dor' : 'win');
  const mate = { id: x.id, wall: share.wallB, offset: cand.offset, width: w, height: x.height };
  if (x.sill != null) mate.sill = x.sill;
  other.layout[plural] = Array.isArray(other.layout[plural]) ? other.layout[plural] : [];
  other.layout[plural].push(mate);
  return { other, mate, moved };
}

/**
 * Call BEFORE moving / resizing the rooms in `anchorIds`: remember, for each of their doors and
 * windows, which openings in other rooms are its mates (by shared id, else by geometry, so saves
 * from before mate ids still work). The objects are edited in place, so these references stay valid.
 */
export function snapshotLinks(rooms, anchorIds) {
  const anchors = anchorIds instanceof Set ? anchorIds : new Set(anchorIds || []);
  const links = [];
  for (const r of rooms) {
    if (!anchors.has(r.id)) continue;
    for (const plural of KINDS) {
      for (const x of r.layout[plural] || []) {
        if (!x) continue;
        const mates = findMates(r, x, plural, rooms).filter((m) => !anchors.has(m.room.id));
        links.push({ room: r, opening: x, plural, mates });
      }
    }
  }
  return links;
}

/**
 * Re-resolve connections AFTER rooms in `anchorIds` were moved or resized (`links` from snapshotLinks).
 *  1. A mate that no longer faces its partner (other neighbour, shifted, wall gone) is removed from
 *     the room that did NOT change. The changed room keeps its own opening.
 *  2. Each anchor door (and each window that just lost a mate) that now has a neighbour behind it
 *     gets a fresh mate cut in THAT neighbour, at that neighbour's own `offset`.
 * Returns { removed, added, orphaned, touched: Set<roomId> } for the toast and for rebuilding meshes.
 */
export function reconcileOpenings(rooms, anchorIds, links = []) {
  const anchors = anchorIds instanceof Set ? anchorIds : new Set(anchorIds || []);
  const byId = new Map(rooms.map((r) => [r.id, r]));
  const res = { removed: [], added: [], orphaned: 0, touched: new Set() };
  const remate = new Set();
  for (const L of links) {
    const alive = (L.room.layout[L.plural] || []).includes(L.opening);
    for (const m of L.mates) {
      const list = m.room.layout[L.plural] || [];
      if (!list.includes(m.opening)) continue;
      if (alive && alignedPair(L.room, L.opening, m.room, m.opening)) continue;
      m.room.layout[L.plural] = list.filter((o) => o !== m.opening);
      res.removed.push({ roomId: m.room.id, id: m.opening.id || null, kind: L.plural });
      res.touched.add(m.room.id);
      if (alive) remate.add(L.opening);
    }
  }
  for (const plural of KINDS) {
    for (const rid of anchors) {
      const r = byId.get(rid);
      if (!r) continue;
      for (const x of (r.layout[plural] || []).slice()) {
        if (!x) continue;
        const hasMate = rooms.some((q) => q !== r && (q.layout[plural] || []).some((y) => y && alignedPair(r, x, q, y)));
        if (hasMate) continue;
        const lost = remate.has(x);
        if (plural !== 'doors' && !lost) continue;
        const m = tryMate(r, x, plural, rooms);
        if (m) { res.added.push({ roomId: r.id, mateRoomId: m.other.id, id: x.id, kind: plural }); res.touched.add(m.other.id); }
        else if (lost) res.orphaned++;
      }
    }
  }
  for (const rid of anchors) res.touched.add(rid);
  return res;
}

/** The door graph: one entry per facing pair (a door in A and its mate in B) or per unmated opening, for tools and tests. */
export function listConnections(rooms, plural = 'doors') {
  const out = [];
  const seen = new Set();
  for (const r of rooms) {
    for (const o of r.layout[plural] || []) {
      if (!o || seen.has(o)) continue;
      seen.add(o);
      const sp = openingSpan(r, o);
      let mate = null;
      for (const nb of neighborsOverlappingSpan(r, o.wall, sp.s, sp.e, rooms)) {
        for (const y of nb.other.layout[plural] || []) {
          if (y && !seen.has(y) && y.wall === nb.share.wallB && alignedPair(r, o, nb.other, y)) { mate = { room: nb.other, o: y }; break; }
        }
        if (mate) break;
      }
      if (mate) seen.add(mate.o);
      out.push({
        id: o.id || null, roomId: r.id, room: r.name, wall: o.wall, along: sp.mid, width: sp.width,
        mateRoomId: mate?.room.id || null, mateRoom: mate?.room.name || null, mateWall: mate?.o.wall || null,
        mateOffset: mate ? mate.o.offset : null, mateAlong: mate ? openingSpan(mate.room, mate.o).mid : null,
      });
    }
  }
  return out;
}
