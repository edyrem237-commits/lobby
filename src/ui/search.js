// Ctrl+F object search: titles first, then paper text, flashcard sides, and image captions/names.
// Matches glow (outline drawn through walls); Enter teleports in front of the selected one.
import * as THREE from 'three';
import { app } from '../state.js';
import { $, show, fadeJump, toast } from './dom.js';
import { player, collides, syncCamera, updateRoom, EYE } from '../player.js';
import { setHighlights, clearHighlights, worldCenter, aimPoint } from '../world/world.js';
import { typeLabel } from '../interact.js';
import { matches } from '../input/input.js';
import { docToText, fmtDate, escapeHTML } from '../util.js';
import { roomAt } from '../world/rooms.js';

const S = { open: false, results: [], sel: 0 };

export function initSearch() {
  const inp = $('searchInput');
  inp.addEventListener('input', () => run(inp.value));
  inp.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); closeSearch(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Enter') { e.preventDefault(); if (e.shiftKey) highlightOnly(); else goTo(); }
    else if (matches('find', e, 'search')) { e.preventDefault(); inp.select(); }
  });
}

export function openSearch() {
  if (app.mode === 'build') { /* allowed: selects in build mode */ }
  S.open = true; S.prevMode = app.mode === 'build' ? 'build' : 'walk';
  if (app.mode !== 'build') app.mode = 'search';
  document.exitPointerLock?.();
  show('search'); const inp = $('searchInput'); inp.focus(); inp.select();
  run(inp.value);
}
export function closeSearch(resume = true) {
  if (!S.open) return;
  S.open = false; show('search', false); clearHighlights(); show('offArrow', false);
  if (app.mode === 'search') app.mode = 'walk';
  if (resume && app.mode === 'walk') app.ui.resumeWalk();
}
export const searchState = () => ({ open: S.open, results: S.results.map((r) => ({ id: r.rec.obj.id, title: r.rec.obj.title, why: r.why })), sel: S.sel });

export function findObjects(q) {
  q = q.trim().toLowerCase();
  if (!q) return [];
  const out = [];
  for (const rec of app.objects.values()) {
    const o = rec.obj;
    const title = (o.title || '').toLowerCase();
    let score = 0, why = 'title', snip = '';
    if (title === q) score = 100; else if (title.startsWith(q)) score = 80; else if (title.includes(q)) score = 60;
    else {
      let text = '';
      if (o.type === 'paper') text = docToText(o.data.body);
      else if (o.type === 'image') { const a = app.doc.assets.find((x) => x.id === o.data.assetId); text = `${o.data.caption || ''} ${a?.name || ''}`; }
      else if (o.type === 'flashcards') text = (o.data.cards || []).map((c) => `${c.front || ''} ${c.back || ''}`).join('\n');
      else if (o.type === 'notebook') text = (o.data.pages || []).map((pg) => (pg.layers || []).filter((l) => l.type === 'text').map((l) => l.text || '').join(' ')).join('\n');
      else if (o.type === 'furniture') text = typeLabel(o);
      const i = text.toLowerCase().indexOf(q);
      if (i >= 0) { score = o.type === 'furniture' ? 30 : 40; why = o.type === 'paper' ? 'text' : o.type === 'image' ? 'caption' : o.type === 'flashcards' ? 'card' : o.type === 'notebook' ? 'page' : 'kind'; snip = text.slice(Math.max(0, i - 24), i + q.length + 30).replace(/\s+/g, ' '); }
    }
    if (score) out.push({ rec, score, why, snip });
  }
  out.sort((a, b) => b.score - a.score || a.rec.obj.title.localeCompare(b.rec.obj.title));
  return out;
}

function run(q) {
  S.results = findObjects(q).slice(0, 60);
  S.sel = 0;
  render();
}

function hl(text, q) {
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0 || !q) return escapeHTML(text);
  return escapeHTML(text.slice(0, i)) + '<mark>' + escapeHTML(text.slice(i, i + q.length)) + '</mark>' + escapeHTML(text.slice(i + q.length));
}

function render() {
  const q = $('searchInput').value.trim();
  const box = $('searchResults'); box.innerHTML = '';
  S.results.forEach((r, i) => {
    const o = r.rec.obj;
    const room = app.doc.rooms.find((x) => x.id === o.roomId)?.name || '—';
    const el = document.createElement('div'); el.className = 'sr' + (i === S.sel ? ' sel' : '');
    el.innerHTML = `<span class="ty">${escapeHTML(typeLabel(o))}</span><span class="ti">${hl(o.title, q)}${r.snip ? `<span class="snip">…${hl(r.snip, q)}…</span>` : ''}</span><span class="ro">${escapeHTML(room)}</span><span class="ed">${escapeHTML(fmtDate(o.editedAt))}</span>`;
    el.onclick = (e) => { S.sel = i; render(); if (e.detail >= 2) goTo(); };
    el.ondblclick = () => goTo();
    box.appendChild(el);
  });
  const sel = S.results[S.sel];
  const foot = $('searchFoot');
  if (!q) foot.innerHTML = 'Type to search titles (e.g. "desk 1", "food"), paper text, flashcard sides and image captions.';
  else if (!S.results.length) foot.textContent = 'No matches.';
  else {
    const p = sel.rec.obj.transform.position;
    foot.innerHTML = `${S.results.length} match${S.results.length === 1 ? '' : 'es'} · ↑↓ choose · <b>Enter</b> teleport · <b>Shift+Enter</b> highlight only <span class="spacer"></span><button id="srCopy">Copy coordinates</button><button id="srGo" class="primary">Go to</button>`;
    $('srGo').onclick = () => goTo();
    $('srCopy').onclick = () => {
      const room = app.doc.rooms.find((x) => x.id === sel.rec.obj.roomId)?.name || '—';
      const s = `x ${p[0].toFixed(2)}, y ${p[1].toFixed(2)}, z ${p[2].toFixed(2)} (${room})`;
      navigator.clipboard?.writeText(s).catch(() => {});
      toast(`Coordinates: ${s}`);
    };
  }
  setHighlights(S.results.map((r) => r.rec.obj.id), sel?.rec.obj.id || null);
  if (app.mode === 'build' && sel) app.ui.buildSelectIds?.([sel.rec.obj.id], false);
}

function move(d) { if (!S.results.length) return; S.sel = (S.sel + d + S.results.length) % S.results.length; render(); $('searchResults').children[S.sel]?.scrollIntoView({ block: 'nearest' }); }

function highlightOnly() {
  const r = S.results[S.sel]; if (!r) return;
  faceObject(r.rec);
  toast(`Highlighted "${r.rec.obj.title}"`);
}

/** Turn the player toward an object without moving. */
export function faceObject(rec) {
  const c = aimPoint(rec);
  const dx = c.x - player.pos.x, dz = c.z - player.pos.z, dy = c.y - (player.pos.y + EYE);
  player.yaw = Math.atan2(-dx, -dz);
  player.pitch = Math.atan2(dy, Math.hypot(dx, dz));
  syncCamera();
}

/** Find a free standing spot ~1.2 m in front of the object, facing it. */
export function standSpotFor(rec, dist = 1.2) {
  const c = worldCenter(rec);
  const o = rec.obj;
  // preferred direction: the object's front normal (+Z local) projected on the floor; flat papers: toward player
  const n = new THREE.Vector3(0, 0, 1).applyQuaternion(rec.root.quaternion); n.y = 0;
  let base;
  void o;
  if (n.lengthSq() > 0.2) base = Math.atan2(n.x, n.z);
  else { // lying flat: use the reading direction (paper bottom edge points to the reader)
    const down = new THREE.Vector3(0, -1, 0).applyQuaternion(rec.root.quaternion); down.y = 0;
    base = down.lengthSq() > 0.01 ? Math.atan2(down.x, down.z) : Math.atan2(player.pos.x - c.x, player.pos.z - c.z);
  }
  const room = roomAt(app.doc.rooms, c.x, c.z);
  for (const dd of [dist, dist * 0.8, dist * 1.3, 0.8, 1.6]) {
    for (let k = 0; k < 16; k++) {
      const a = base + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 8);
      const x = c.x + Math.sin(a) * dd, z = c.z + Math.cos(a) * dd;
      const r = roomAt(app.doc.rooms, x, z);
      if (!r || (room && r.id !== room.id)) continue;
      if (!collides(x, z, 0.3) && lineClear(x, z, c)) return { x, z };
    }
  }
  return { x: c.x + Math.sin(base) * dist, z: c.z + Math.cos(base) * dist };
}
function lineClear(x, z, c) {
  // a wall between the spot and the object would hide it
  for (let t = 0.1; t < 0.95; t += 0.1) {
    const px = x + (c.x - x) * t, pz = z + (c.z - z) * t;
    if (app.colliders.some((b) => b.wall && px >= b.minX && px <= b.maxX && pz >= b.minZ && pz <= b.maxZ)) return false;
  }
  return true;
}

export async function teleportTo(rec) {
  const spot = standSpotFor(rec);
  await fadeJump(() => {
    player.pos.set(spot.x, 0, spot.z); player.vel.set(0, 0, 0);
    updateRoom();
    faceObject(rec);
  });
}

async function goTo() {
  const r = S.results[S.sel]; if (!r) return;
  if (app.mode === 'build') { app.ui.buildFocus?.(r.rec); return; }
  await teleportTo(r.rec);
  toast(`Teleported to "${r.rec.obj.title}" (highlight stays until search closes)`);
  $('searchInput').focus();
}

/** Screen-edge arrow toward the selected match when it is out of view. */
export function updateOffscreenArrow() {
  if (!S.open) return;
  const sel = S.results[S.sel];
  const arrow = $('offArrow');
  if (!sel) { show('offArrow', false); return; }
  const c = worldCenter(sel.rec).project(app.camera);
  const behind = c.z > 1;
  const onScreen = !behind && Math.abs(c.x) < 0.95 && Math.abs(c.y) < 0.95;
  if (onScreen) { show('offArrow', false); return; }
  let x = c.x, y = c.y; if (behind) { x = -x; y = -y; }
  const a = Math.atan2(y, x);
  const W = window.innerWidth, H = window.innerHeight;
  const k = 0.9 / Math.max(Math.abs(Math.cos(a)), Math.abs(Math.sin(a)));
  const sx = (Math.cos(a) * k * 0.5 + 0.5) * W, sy = (-Math.sin(a) * k * 0.5 + 0.5) * H;
  arrow.style.left = `${sx - 14}px`; arrow.style.top = `${sy - 14}px`; arrow.style.transform = `rotate(${-a}rad)`;
  show('offArrow', true);
}
export { S as searchInternal };
