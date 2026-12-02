// LAN multiplayer (prototype). Activates only when the page was served by server/server.js
// (which injects window.__LOBBY_LAN__) or when the URL has ?server=host:port. Opened as a plain
// file or from GitHub Pages, nothing here runs and Lobby stays single-player.
//
// Transport: one WebSocket per client to the server, speaking the y-websocket protocol.
//  - Presence uses the Yjs *awareness* protocol: each client publishes a small state object
//    { user: {name, color}, pose: {x, y, z, yaw, room} } about 15 times a second. Awareness is
//    ephemeral (not saved) and the server drops a client's entry when its socket closes.
//  - The shared world is a Yjs document (a CRDT). Rooms, objects, links and assets each live in a
//    Y.Map keyed by id; every value is the JSON of one entity, so concurrent edits merge per entity
//    (last writer wins on the same entity, different entities never conflict).
import * as THREE from 'three';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { app, markDirty, requestRender } from '../state.js';
import { player } from '../player.js';
import { toast } from '../ui/dom.js';
import { rebuildRoom, rebuildColliders, rebuildLinks, removeObject, sweepOrphanLampGlows } from '../world/world.js';
import { createRecord, disposeRecord } from '../world/objects.js';
import { disposeRoomRuntime } from '../world/rooms.js';
import { invalidatePortals } from '../world/culling.js';
import { bumpLighting, releaseLamp } from '../world/lighting.js';
import { clearWorldHistory } from '../ui/worldHistory.js';
import { normalizeRoom, normalizeObject } from '../save/schema.js';
import * as store from '../save/storage.js';

const POSE_HZ = 15;                 // presence send rate
const INTERP_DELAY_MS = 100;        // render remote players this far in the past, between two samples
const COLORS = ['#ef4444', '#3b82f6', '#22c55e', '#f59e0b', '#a855f7', '#14b8a6', '#ec4899', '#84cc16'];
const KINDS = ['rooms', 'objects', 'links', 'assets'];
const LOCAL = Symbol('lobby-local'); // transaction origin for our own edits

/** Where to connect, or null for single-player. */
export function lanConfig(loc = location) {
  const q = new URLSearchParams(loc.search);
  if (q.has('solo')) return null;
  const inj = typeof window !== 'undefined' ? window.__LOBBY_LAN__ : null;
  let url = null;
  if (q.get('server')) {
    let s = q.get('server').trim();
    if (!/^wss?:\/\//.test(s)) s = (s.startsWith('http') ? s.replace(/^http/, 'ws') : 'ws://' + s);
    url = s.replace(/\/+$/, '') + '/sync';
  } else if (inj && (loc.protocol === 'http:' || loc.protocol === 'https:')) {
    url = (loc.protocol === 'https:' ? 'wss://' : 'ws://') + loc.host + (inj.path || '/sync');
  }
  if (!url) return null;
  const role = q.get('role') || inj?.role || 'guest';
  return { url, room: q.get('lanroom') || inj?.room || 'lobby', role: role === 'host' ? 'host' : 'guest', name: q.get('name') || null };
}

// ---------------------------------------------------------------- avatars
function labelTexture(name, color) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(15,17,24,0.78)';
  g.beginPath(); g.roundRect(4, 8, 248, 48, 14); g.fill();
  g.fillStyle = color; g.beginPath(); g.arc(30, 32, 9, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#fff'; g.font = '600 26px system-ui, sans-serif'; g.textBaseline = 'middle';
  g.fillText(String(name).slice(0, 14), 48, 33);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** One other player: a capsule body, a "visor" showing where they face, and a floating name tag. */
export class RemoteAvatar {
  constructor(clientId, user) {
    this.clientId = clientId;
    this.samples = [];             // [{ t, x, y, z, yaw }] in local receive time
    this.group = new THREE.Group();
    this.group.name = 'avatar:' + clientId;
    this.bodyMat = new THREE.MeshLambertMaterial({ color: user.color });
    this.body = new THREE.Mesh(new THREE.CapsuleGeometry(0.28, 1.0, 4, 12), this.bodyMat);
    this.body.position.y = 0.78;
    this.visor = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.12, 0.12), new THREE.MeshLambertMaterial({ color: '#1f2937' }));
    this.visor.position.set(0, 1.42, -0.24);
    this.label = new THREE.Sprite(new THREE.SpriteMaterial({ map: labelTexture(user.name, user.color), depthWrite: false }));
    this.label.scale.set(1.2, 0.3, 1);
    this.label.position.y = 2.05;
    this.label.renderOrder = 10;
    this.group.add(this.body, this.visor, this.label);
    this.user = { ...user };
    this.shown = { x: 0, y: 0, z: 0, yaw: 0 };
  }
  setUser(user) {
    if (user.name === this.user.name && user.color === this.user.color) return;
    this.user = { ...user };
    this.bodyMat.color.set(user.color);
    this.label.material.map.dispose();
    this.label.material.map = labelTexture(user.name, user.color);
    this.label.material.needsUpdate = true;
  }
  push(pose, now = performance.now()) {
    const last = this.samples[this.samples.length - 1];
    if (last && last.seq === pose.seq) return;
    this.samples.push({ t: now, x: pose.x, y: pose.y || 0, z: pose.z, yaw: pose.yaw || 0, seq: pose.seq });
    if (this.samples.length > 20) this.samples.shift();
  }
  /** Snapshot interpolation: show the pose INTERP_DELAY_MS ago, blended between the two samples around it. */
  update(now = performance.now()) {
    const s = this.samples;
    if (!s.length) return false;
    const rt = now - INTERP_DELAY_MS;
    let a = s[0], b = s[0];
    for (let i = s.length - 1; i >= 0; i--) { if (s[i].t <= rt) { a = s[i]; b = s[i + 1] || s[i]; break; } }
    const k = b.t > a.t ? Math.min(1, Math.max(0, (rt - a.t) / (b.t - a.t))) : 1;
    let dy = b.yaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const x = a.x + (b.x - a.x) * k, y = a.y + (b.y - a.y) * k, z = a.z + (b.z - a.z) * k, yaw = a.yaw + dy * k;
    const moved = Math.abs(x - this.shown.x) + Math.abs(y - this.shown.y) + Math.abs(z - this.shown.z) + Math.abs(yaw - this.shown.yaw) > 1e-4;
    this.shown = { x, y, z, yaw };
    this.group.position.set(x, y, z);
    this.group.rotation.y = yaw;
    return moved;
  }
  dispose() {
    this.group.parent?.remove(this.group);
    this.body.geometry.dispose(); this.bodyMat.dispose();
    this.visor.geometry.dispose(); this.visor.material.dispose();
    this.label.material.map.dispose(); this.label.material.dispose();
  }
}

// ---------------------------------------------------------------- world sync
/**
 * Mirrors app.doc.{rooms,objects,links,assets} <-> Y.Maps. `shadow` remembers the JSON we last
 * sent or received per id, so a local diff only pushes what really changed and remote updates are
 * never echoed back.
 */
export class WorldSync {
  constructor(ydoc, { role }) {
    this.ydoc = ydoc;
    this.role = role;
    this.meta = ydoc.getMap('meta');
    this.maps = Object.fromEntries(KINDS.map((k) => [k, ydoc.getMap(k)]));
    this.shadow = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
    this.assetRefs = new WeakMap();
    this.active = false;     // true once we hold the shared world
    this.pushTimer = null;
    this.applying = false;
    this.stats = { pushed: 0, applied: 0 };
    for (const k of KINDS) this.maps[k].observe((ev, tr) => { if (tr.origin !== LOCAL) this.onRemote(k, ev); });
    this.meta.observe((ev, tr) => { if (tr.origin !== LOCAL && !this.active && this.meta.get('seeded')) this.adopt(); });
  }
  static key(kind, e) { return kind === 'links' ? (e.id || `${e.from}>${e.to}`) : e.id; }
  json(kind, e) {
    if (kind === 'assets') { // assets are big (data URLs) and immutable: cache by object identity
      let j = this.assetRefs.get(e);
      if (!j) { j = JSON.stringify(e); this.assetRefs.set(e, j); }
      return j;
    }
    return JSON.stringify(e);
  }
  /** Called once the provider has synced with the server. */
  start() {
    if (this.meta.get('seeded')) { this.adopt(); return 'joined'; }
    if (this.role === 'host') { this.seed(); return 'seeded'; }
    return 'waiting';
  }
  /** Host: publish our world as the initial shared state. */
  seed() {
    this.ydoc.transact(() => {
      for (const k of KINDS) {
        const list = app.doc[k] || [];
        list.forEach((e, i) => {
          const id = WorldSync.key(k, e); const j = this.json(k, e);
          this.maps[k].set(id, JSON.stringify({ i, j }));
          this.shadow[k].set(id, j);
        });
      }
      this.meta.set('seeded', { at: new Date().toISOString(), schemaVersion: app.doc.schemaVersion || 2 });
    }, LOCAL);
    this.active = true;
    this.stats.pushed++;
  }
  /** Replace our world with the shared one (guest join, or host re-joining a running session). */
  adopt() {
    this.applying = true;
    try {
      for (const k of KINDS) {
        const list = [];
        for (const [id, v] of this.maps[k]) { const w = JSON.parse(v); list.push({ i: w.i, id, e: JSON.parse(w.j) }); this.shadow[k].set(id, w.j); }
        list.sort((a, b) => a.i - b.i);
        app.doc[k] = list.map((x) => x.e);
      }
      app.doc.rooms.forEach(normalizeRoom);
      app.doc.objects.forEach(normalizeObject);
      // rebuild the scene from the shared doc
      for (const rec of [...app.objects.values()]) { if (rec.lamp) releaseLamp(rec); disposeRecord(rec); }
      for (const rr of app.roomRuntime.values()) { app.scene.remove(rr.group); disposeRoomRuntime(rr); }
      app.roomRuntime.clear();
      for (const room of app.doc.rooms) rebuildRoom(room);
      for (const obj of app.doc.objects) createRecord(obj);
      sweepOrphanLampGlows();
      bumpLighting(); rebuildColliders(); rebuildLinks(); invalidatePortals();
      clearWorldHistory();
      if (!app.doc.rooms.some((r) => r.id === app.currentRoomId)) app.currentRoomId = app.doc.rooms[0]?.id || null;
      this.active = true;
      this.stats.applied++;
      markDirty('lan');
      app.ui?.refreshRoomName?.();
      requestRender();
    } finally { this.applying = false; }
  }
  /** Local edit happened (app.onChange): diff against the shadow soon. */
  schedule() {
    if (!this.active || this.applying || this.pushTimer) return;
    this.pushTimer = setTimeout(() => { this.pushTimer = null; this.pushNow(); }, 60);
  }
  pushNow() {
    if (!this.active || this.applying) return 0;
    let n = 0;
    this.ydoc.transact(() => {
      for (const k of KINDS) {
        const sh = this.shadow[k];
        const seen = new Set();
        (app.doc[k] || []).forEach((e, i) => {
          const id = WorldSync.key(k, e); seen.add(id);
          const j = this.json(k, e);
          if (sh.get(id) === j) return;
          sh.set(id, j); this.maps[k].set(id, JSON.stringify({ i, j })); n++;
        });
        for (const id of [...sh.keys()]) if (!seen.has(id)) { sh.delete(id); this.maps[k].delete(id); n++; }
      }
    }, LOCAL);
    if (n) this.stats.pushed++;
    return n;
  }
  /** Apply another player's changes to our scene, entity by entity. */
  onRemote(kind, ev) {
    if (!this.active) return;
    this.applying = true;
    try {
      const changed = [], removed = [];
      for (const [id, ch] of ev.changes.keys) (ch.action === 'delete' ? removed : changed).push(id);
      const val = (id) => { const w = JSON.parse(this.maps[kind].get(id)); return { i: w.i, j: w.j, e: JSON.parse(w.j) }; };
      if (kind === 'rooms') {
        for (const id of removed) {
          this.shadow.rooms.delete(id);
          app.doc.rooms = app.doc.rooms.filter((r) => r.id !== id);
          const rr = app.roomRuntime.get(id);
          if (rr) { app.scene.remove(rr.group); disposeRoomRuntime(rr); app.roomRuntime.delete(id); }
        }
        for (const id of changed) {
          const v = val(id); const room = normalizeRoom(v.e);
          this.shadow.rooms.set(id, v.j);
          const idx = app.doc.rooms.findIndex((r) => r.id === id);
          if (idx >= 0) app.doc.rooms[idx] = room; else app.doc.rooms.splice(Math.min(v.i, app.doc.rooms.length), 0, room);
          rebuildRoom(room);
        }
        if (!app.doc.rooms.some((r) => r.id === app.currentRoomId)) app.currentRoomId = app.doc.rooms[0]?.id || null;
        invalidatePortals();
      } else if (kind === 'objects') {
        for (const id of removed) { this.shadow.objects.delete(id); removeObject(id); }
        for (const id of changed) {
          const v = val(id); const obj = normalizeObject(v.e);
          this.shadow.objects.set(id, v.j);
          const idx = app.doc.objects.findIndex((o) => o.id === id);
          const old = app.objects.get(id);
          if (old) { if (old.lamp) releaseLamp(old); disposeRecord(old); }
          if (idx >= 0) app.doc.objects[idx] = obj; else app.doc.objects.push(obj);
          const rec = createRecord(obj);
          if (rec?.lamp) bumpLighting();
        }
        sweepOrphanLampGlows();
        rebuildColliders(); rebuildLinks();
      } else {
        const key = (e) => WorldSync.key(kind, e);
        for (const id of removed) { this.shadow[kind].delete(id); app.doc[kind] = (app.doc[kind] || []).filter((e) => key(e) !== id); }
        for (const id of changed) {
          const v = val(id); this.shadow[kind].set(id, v.j);
          const list = app.doc[kind] || (app.doc[kind] = []);
          const idx = list.findIndex((e) => key(e) === id);
          if (idx >= 0) list[idx] = v.e; else list.push(v.e);
        }
        if (kind === 'links') rebuildLinks();
      }
      // Undo snapshots hold whole-room state; replaying an old one would overwrite this edit.
      clearWorldHistory();
      this.stats.applied++;
      markDirty('lan');
      app.ui?.refreshRoomName?.();
      requestRender();
    } finally { this.applying = false; }
  }
}

// ---------------------------------------------------------------- session (client)
function randomName() { return 'Player-' + Math.floor(1000 + Math.random() * 9000); }

/** One connected client: provider + presence + world sync + HUD. */
export class LanSession {
  constructor(cfg) {
    this.cfg = cfg;
    this.ydoc = new Y.Doc();
    this.provider = new WebsocketProvider(cfg.url, cfg.room, this.ydoc, { connect: false });
    this.awareness = this.provider.awareness;
    this.world = new WorldSync(this.ydoc, { role: cfg.role });
    this.avatars = new Map();      // clientId -> RemoteAvatar
    this.lastSent = 0; this.seq = 0; this.lastPose = '';
    this.status = 'connecting'; this.worldState = 'pending';
    this.user = null;
  }
  async start() {
    const name = this.cfg.name || await askName();
    this.user = { name, color: COLORS[this.ydoc.clientID % COLORS.length] };
    this.awareness.setLocalStateField('user', this.user);
    this.buildHud();
    this.provider.on('status', (e) => { this.status = e.status; this.renderHud(); });
    this.provider.on('sync', (synced) => {
      if (!synced) return;
      this.pickColor();
      if (this.worldState === 'pending' || this.worldState === 'waiting') {
        this.worldState = this.world.start();
        if (this.cfg.role !== 'host') store.setAutosaveKey('lobby.lan.guest.v1');
        if (this.worldState === 'waiting') toast('Connected. Waiting for the host to share the world…');
        else toast(this.worldState === 'seeded' ? 'You are hosting: your world is now shared' : 'Joined the shared world');
      }
      this.renderHud();
    });
    this.world.meta.observe(() => { if (this.world.active && this.worldState === 'waiting') { this.worldState = 'joined'; store.setAutosaveKey('lobby.lan.guest.v1'); toast('Joined the shared world'); this.renderHud(); } });
    this.awareness.on('change', () => this.syncAvatars());
    app.onChange.push((reason) => { if (reason !== 'lan') this.world.schedule(); });
    this.provider.connect();
    return this;
  }
  /** Prefer a color nobody else is using. */
  pickColor() {
    const used = new Set();
    for (const [id, st] of this.awareness.getStates()) if (id !== this.ydoc.clientID && st.user) used.add(st.user.color);
    if (!used.has(this.user.color)) return;
    const free = COLORS.find((c) => !used.has(c));
    if (free) { this.user = { ...this.user, color: free }; this.awareness.setLocalStateField('user', this.user); }
  }
  /** Called every frame from main.js. Returns true when something moved (so on-demand rendering draws). */
  update(now = performance.now()) {
    if (now - this.lastSent >= 1000 / POSE_HZ) {
      const pose = { x: +player.pos.x.toFixed(3), y: +player.pos.y.toFixed(3), z: +player.pos.z.toFixed(3), yaw: +player.yaw.toFixed(3), room: app.currentRoomId };
      const key = `${pose.x},${pose.y},${pose.z},${pose.yaw},${pose.room}`;
      if (key !== this.lastPose || now - this.lastSent > 2000) {
        this.lastPose = key; this.lastSent = now;
        this.awareness.setLocalStateField('pose', { ...pose, seq: ++this.seq });
      }
    }
    let moved = false;
    for (const av of this.avatars.values()) if (av.update(now)) moved = true;
    if (moved) requestRender();
    return moved;
  }
  syncAvatars() {
    const states = this.awareness.getStates();
    const now = performance.now();
    for (const [id, st] of states) {
      if (id === this.ydoc.clientID || !st.user || !st.pose) continue;
      let av = this.avatars.get(id);
      if (!av) { av = new RemoteAvatar(id, st.user); this.avatars.set(id, av); app.scene.add(av.group); }
      av.setUser(st.user);
      av.push(st.pose, now);
    }
    for (const [id, av] of [...this.avatars]) if (!states.has(id) || !states.get(id).pose) { av.dispose(); this.avatars.delete(id); }
    this.renderHud();
    requestRender();
  }
  players() {
    const out = [];
    for (const [id, st] of this.awareness.getStates()) if (st.user) out.push({ id, self: id === this.ydoc.clientID, name: st.user.name, color: st.user.color, pose: st.pose || null });
    return out;
  }
  buildHud() {
    let el = document.getElementById('lanHud');
    if (!el) { el = document.createElement('div'); el.id = 'lanHud'; document.body.appendChild(el); }
    this.hud = el;
    this.renderHud();
  }
  renderHud() {
    if (!this.hud) return;
    const ps = this.players().sort((a, b) => (b.self - a.self) || a.name.localeCompare(b.name));
    const st = this.status === 'connected' ? (this.worldState === 'waiting' ? 'waiting for host' : this.cfg.role === 'host' ? 'hosting' : 'connected') : this.status;
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    this.hud.innerHTML = `<div class="lanHead"><b>LAN</b> · ${esc(st)} · ${ps.length} player${ps.length === 1 ? '' : 's'}</div>`
      + ps.map((p) => `<div class="lanRow"><i style="background:${esc(p.color)}"></i>${esc(p.name)}${p.self ? ' <span>(you)</span>' : ''}</div>`).join('');
  }
  destroy() {
    for (const av of this.avatars.values()) av.dispose();
    this.avatars.clear();
    this.provider.destroy();
    this.hud?.remove();
  }
}

/** Small modal: name on join (remembered), random default. */
function askName() {
  let saved = null;
  try { saved = localStorage.getItem('lobby.lan.name'); } catch {}
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.id = 'lanJoin';
    wrap.innerHTML = `<div class="box"><h3>Join LAN game</h3><label>Your name <input maxlength="20" /></label><button>Join</button></div>`;
    document.body.appendChild(wrap);
    const inp = wrap.querySelector('input');
    inp.value = saved || randomName();
    inp.select();
    const done = () => {
      const n = inp.value.trim().slice(0, 20) || randomName();
      try { localStorage.setItem('lobby.lan.name', n); } catch {}
      wrap.remove(); resolve(n);
    };
    wrap.querySelector('button').onclick = done;
    inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') done(); });
    setTimeout(() => inp.focus(), 0);
  });
}

let session = null;
export async function initLan() {
  const cfg = lanConfig();
  if (!cfg) return null;
  session = new LanSession(cfg);
  await session.start();
  return session;
}
export const lanSession = () => session;
