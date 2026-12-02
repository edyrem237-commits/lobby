#!/usr/bin/env node
// Lobby LAN server (prototype).
//  - HTTP: serves the multiplayer candidate HTML at "/" (and /health for a quick check).
//  - WebSocket on the SAME port at /sync/<room>: the y-websocket protocol (Yjs sync + awareness).
// One in-memory Yjs document per room name. It lives as long as the server runs; the first
// "host" client to connect seeds it with their world.
//
// Usage:  node server/server.js [--port 8080] [--html path/to/candidate.html] [--host 0.0.0.0]
//         (or PORT / LOBBY_HTML environment variables)
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => {
  const i = process.argv.indexOf('--' + name);
  if (i >= 0 && process.argv[i + 1]) return process.argv[i + 1];
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq ? eq.slice(name.length + 3) : def;
};
const PORT = Number(arg('port', process.env.PORT || 8080));
const HOST = arg('host', process.env.LOBBY_BIND || '0.0.0.0');
const HTML = path.resolve(arg('html', process.env.LOBBY_HTML || path.join(HERE, '..', 'versions', 'index-v0.9.0-lan-candidate.html')));
const QUIET = process.argv.includes('--quiet');
const log = (...a) => { if (!QUIET) console.log(new Date().toLocaleTimeString(), ...a); };

const MSG_SYNC = 0, MSG_AWARENESS = 1;

/** A shared Yjs document plus the sockets connected to it. */
class SharedDoc extends Y.Doc {
  constructor(name) {
    super({ gc: true });
    this.name = name;
    this.conns = new Map(); // ws -> Set<awareness clientID>
    this.awareness = new awarenessProtocol.Awareness(this);
    this.awareness.setLocalState(null); // the server itself has no presence
    this.awareness.on('update', ({ added, updated, removed }, origin) => {
      const changed = added.concat(updated, removed);
      const ids = this.conns.get(origin);
      if (ids) { added.forEach((id) => ids.add(id)); removed.forEach((id) => ids.delete(id)); }
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_AWARENESS);
      encoding.writeVarUint8Array(enc, awarenessProtocol.encodeAwarenessUpdate(this.awareness, changed));
      this.broadcast(encoding.toUint8Array(enc));
    });
    this.on('update', (update) => {
      const enc = encoding.createEncoder();
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.writeUpdate(enc, update);
      this.broadcast(encoding.toUint8Array(enc));
    });
  }
  broadcast(buf) { for (const ws of this.conns.keys()) send(this, ws, buf); }
}

const docs = new Map();
const getDoc = (name) => { let d = docs.get(name); if (!d) { d = new SharedDoc(name); docs.set(name, d); } return d; };

function send(doc, ws, buf) {
  if (ws.readyState !== 1) { closeConn(doc, ws); return; }
  try { ws.send(buf, (err) => { if (err) closeConn(doc, ws); }); } catch { closeConn(doc, ws); }
}

function closeConn(doc, ws) {
  const ids = doc.conns.get(ws);
  if (!ids) return;
  doc.conns.delete(ws);
  awarenessProtocol.removeAwarenessStates(doc.awareness, [...ids], null);
  try { ws.close(); } catch {}
  log(`[${doc.name}] player left (${doc.conns.size} connected)`);
}

function onMessage(doc, ws, data) {
  try {
    const dec = decoding.createDecoder(new Uint8Array(data));
    const enc = encoding.createEncoder();
    const type = decoding.readVarUint(dec);
    if (type === MSG_SYNC) {
      encoding.writeVarUint(enc, MSG_SYNC);
      syncProtocol.readSyncMessage(dec, enc, doc, ws);
      if (encoding.length(enc) > 1) send(doc, ws, encoding.toUint8Array(enc));
    } else if (type === MSG_AWARENESS) {
      awarenessProtocol.applyAwarenessUpdate(doc.awareness, decoding.readVarUint8Array(dec), ws);
    }
  } catch (e) { console.error('bad message', e.message); }
}

function setupConnection(ws, req, roomName) {
  ws.binaryType = 'arraybuffer';
  const doc = getDoc(roomName);
  doc.conns.set(ws, new Set());
  log(`[${roomName}] player joined from ${req.socket.remoteAddress} (${doc.conns.size} connected)`);
  ws.on('message', (data) => onMessage(doc, ws, data));
  ws.on('close', () => closeConn(doc, ws));
  ws.on('error', () => closeConn(doc, ws));
  // keepalive: drop sockets that stop answering pings (e.g. a laptop that went to sleep)
  let alive = true;
  ws.on('pong', () => { alive = true; });
  const ping = setInterval(() => {
    if (!doc.conns.has(ws)) { clearInterval(ping); return; }
    if (!alive) { closeConn(doc, ws); clearInterval(ping); return; }
    alive = false; try { ws.ping(); } catch { closeConn(doc, ws); }
  }, 30000);
  // greet: sync step 1 + current presence of everyone else
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, MSG_SYNC);
  syncProtocol.writeSyncStep1(enc, doc);
  send(doc, ws, encoding.toUint8Array(enc));
  const states = doc.awareness.getStates();
  if (states.size) {
    const e2 = encoding.createEncoder();
    encoding.writeVarUint(e2, MSG_AWARENESS);
    encoding.writeVarUint8Array(e2, awarenessProtocol.encodeAwarenessUpdate(doc.awareness, [...states.keys()]));
    send(doc, ws, encoding.toUint8Array(e2));
  }
}

const isLoopback = (addr = '') => addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';

function serveHtml(req, res) {
  if (!existsSync(HTML)) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end(`Candidate HTML not found:\n${HTML}\n\nBuild it first:  npm run build:lan`);
    return;
  }
  // The browser on the server's own PC is the host (its world is shared); everyone else joins as a guest.
  const role = isLoopback(req.socket.remoteAddress) ? 'host' : 'guest';
  const cfg = JSON.stringify({ path: '/sync', role, room: 'lobby' });
  const html = readFileSync(HTML, 'utf8').replace('<head>', `<head><script>window.__LOBBY_LAN__=${cfg};</script>`);
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(html);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) return serveHtml(req, res);
  if (url.pathname === '/health') {
    const rooms = [...docs.values()].map((d) => ({ room: d.name, clients: d.conns.size, players: [...d.awareness.getStates().values()].map((s) => s.user?.name).filter(Boolean) }));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, html: path.basename(HTML), htmlBytes: existsSync(HTML) ? statSync(HTML).size : 0, rooms }));
    return;
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); res.end(); return; }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, 'http://x');
  const m = url.pathname.match(/^\/sync\/([\w.-]{1,64})$/);
  if (!m) { socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => setupConnection(ws, req, m[1]));
});

export function lanUrls(port = PORT) {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push({ name, url: `http://${a.address}:${port}/` });
  }
  return out;
}

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} is already in use. Try:  node server/server.js --port ${PORT + 1}`);
  else console.error(e);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const port = server.address().port;
  console.log(`Lobby LAN server running (serving ${path.basename(HTML)})`);
  console.log(`  On this PC (host):   http://localhost:${port}/`);
  const urls = lanUrls(port);
  if (urls.length) for (const u of urls) console.log(`  Friends on your LAN: ${u.url}   (${u.name})`);
  else console.log('  No LAN network address found (are you connected to Wi-Fi / Ethernet?)');
  if (!existsSync(HTML)) console.log(`  WARNING: ${HTML} is missing. Run  npm run build:lan  first.`);
  console.log('Press Ctrl+C to stop.');
  if (process.send) process.send({ ready: true, port });
});

const stop = () => { for (const ws of wss.clients) try { ws.terminate(); } catch {} server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500).unref(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
