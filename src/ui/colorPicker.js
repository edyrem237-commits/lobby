// Shared HSV color wheel (hue ring + SV square + hex) and a recent-color history
// used by the whiteboard and card drawing tools.
import { app, markDirty } from '../state.js';
import { $ } from './dom.js';

const LS_KEY = 'lobby-recent-colors';
const MAX = 12;
const listeners = new Set();

export function normalizeHex(c) {
  if (c == null) return null;
  let s = String(c).trim();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) return null;
  return s.toLowerCase();
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60; if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

function hsvToRgb(h, s, v) {
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
}

export function hexToHsv(hex) {
  const n = normalizeHex(hex) || '#111827';
  return rgbToHsv(parseInt(n.slice(1, 3), 16), parseInt(n.slice(3, 5), 16), parseInt(n.slice(5, 7), 16));
}

export function hsvToHex(h, s, v) {
  const { r, g, b } = hsvToRgb(h, s, v);
  return '#' + [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('');
}

export function getRecentColors() {
  const fromDoc = app.doc?.settings?.drawing?.recentColors;
  if (Array.isArray(fromDoc) && fromDoc.length) return fromDoc.map(normalizeHex).filter(Boolean).slice(0, MAX);
  try {
    const raw = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
    if (Array.isArray(raw) && raw.length) return raw.map(normalizeHex).filter(Boolean).slice(0, MAX);
  } catch { /* ignore */ }
  return [];
}

export function rememberColor(hex) {
  hex = normalizeHex(hex);
  if (!hex) return getRecentColors();
  const next = [hex, ...getRecentColors().filter((c) => c !== hex)].slice(0, MAX);
  if (app.doc) {
    if (!app.doc.settings.drawing) app.doc.settings.drawing = { recentColors: [] };
    app.doc.settings.drawing.recentColors = next;
    markDirty('color-history');
  }
  try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  for (const fn of listeners) fn(next);
  paintHistory();
  return next;
}

export function onRecentColors(fn) { listeners.add(fn); return () => listeners.delete(fn); }

let consumer = null;
export function setColorConsumer(fn) { consumer = fn; }
function emitToConsumer(hex, opts) { (S.onChange || consumer)?.(hex, opts); }

let S = { h: 0, s: 1, v: 0.1, onChange: null, dragging: null };
const RING_R = 84, RING_T = 16, SV = 96;

function currentHex() { return hsvToHex(S.h, S.s, S.v); }

function paintRing(cv) {
  const g = cv.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const size = RING_R * 2 + 8;
  cv.width = size * dpr; cv.height = size * dpr;
  cv.style.width = size + 'px'; cv.style.height = size + 'px';
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const cx = size / 2, cy = size / 2;
  g.clearRect(0, 0, size, size);
  const r0 = RING_R - RING_T, r1 = RING_R;
  for (let a = 0; a < 360; a++) {
    const rad0 = (a - 90) * Math.PI / 180, rad1 = (a + 1 - 90) * Math.PI / 180;
    g.beginPath();
    g.arc(cx, cy, r1, rad0, rad1);
    g.arc(cx, cy, r0, rad1, rad0, true);
    g.closePath();
    g.fillStyle = hsvToHex(a, 1, 1);
    g.fill();
  }
  // hue marker
  const rad = (S.h - 90) * Math.PI / 180;
  const rm = (r0 + r1) / 2;
  g.beginPath(); g.arc(cx + Math.cos(rad) * rm, cy + Math.sin(rad) * rm, 6, 0, Math.PI * 2);
  g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
  g.beginPath(); g.arc(cx + Math.cos(rad) * rm, cy + Math.sin(rad) * rm, 6, 0, Math.PI * 2);
  g.strokeStyle = '#111'; g.lineWidth = 1; g.stroke();
}

function paintSV(cv) {
  const g = cv.getContext('2d');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = SV * dpr; cv.height = SV * dpr;
  cv.style.width = SV + 'px'; cv.style.height = SV + 'px';
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  // base hue, then white->transparent horizontally, black vertically
  g.fillStyle = hsvToHex(S.h, 1, 1);
  g.fillRect(0, 0, SV, SV);
  const wx = g.createLinearGradient(0, 0, SV, 0);
  wx.addColorStop(0, '#fff'); wx.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = wx; g.fillRect(0, 0, SV, SV);
  const bk = g.createLinearGradient(0, 0, 0, SV);
  bk.addColorStop(0, 'rgba(0,0,0,0)'); bk.addColorStop(1, '#000');
  g.fillStyle = bk; g.fillRect(0, 0, SV, SV);
  const x = S.s * (SV - 1), y = (1 - S.v) * (SV - 1);
  g.beginPath(); g.arc(x, y, 6, 0, Math.PI * 2);
  g.strokeStyle = '#fff'; g.lineWidth = 2; g.stroke();
  g.beginPath(); g.arc(x, y, 6, 0, Math.PI * 2);
  g.strokeStyle = '#111'; g.lineWidth = 1; g.stroke();
}

function syncFields() {
  const hex = currentHex();
  const inp = $('cwHex'); if (inp) inp.value = hex;
  const prev = $('cwPreview'); if (prev) prev.style.background = hex;
}

function emit(commit) {
  const hex = currentHex();
  emitToConsumer(hex, { commit: !!commit });
  if (commit) rememberColor(hex);
}

function hitRing(e, cv) {
  const r = cv.getBoundingClientRect();
  const size = RING_R * 2 + 8;
  const x = (e.clientX - r.left) * (size / r.width) - size / 2;
  const y = (e.clientY - r.top) * (size / r.height) - size / 2;
  const d = Math.hypot(x, y);
  const r0 = RING_R - RING_T - 4, r1 = RING_R + 4;
  if (d < r0 || d > r1) return false;
  let ang = Math.atan2(y, x) * 180 / Math.PI + 90;
  if (ang < 0) ang += 360;
  S.h = ang;
  return true;
}

function hitSV(e, cv) {
  const r = cv.getBoundingClientRect();
  const u = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  const v = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
  S.s = u; S.v = 1 - v;
  return true;
}

function paintAll() { paintRing($('cwRing')); paintSV($('cwSV')); syncFields(); }

function paintHistory() {
  const box = $('cwHistory'); if (!box) return;
  const colors = getRecentColors();
  box.innerHTML = colors.length ? colors.map((c) => `<button type="button" class="cwHist" data-c="${c}" title="${c}" style="background:${c}"></button>`).join('') : '<span class="small">No recent colors yet</span>';
  for (const b of box.querySelectorAll('.cwHist')) {
    b.onclick = () => {
      const hex = b.dataset.c;
      const hsv = hexToHsv(hex);
      S.h = hsv.h; S.s = hsv.s; S.v = hsv.v;
      paintAll();
      emitToConsumer(hex, { commit: true });
      rememberColor(hex);
    };
  }
  // also paint any standalone history rows
  for (const row of document.querySelectorAll('[data-color-history]')) {
    row.innerHTML = colors.map((c) => `<button type="button" class="cwHist" data-c="${c}" title="${c}" style="background:${c}"></button>`).join('');
    for (const b of row.querySelectorAll('.cwHist')) {
      b.onclick = () => {
        const hex = b.dataset.c;
        const hsv = hexToHsv(hex);
        S.h = hsv.h; S.s = hsv.s; S.v = hsv.v;
        paintAll();
        emitToConsumer(hex, { commit: true });
        rememberColor(hex);
      };
    }
  }
}

export function setPickerColor(hex, { emit: doEmit = false, commit = false } = {}) {
  const n = normalizeHex(hex); if (!n) return;
  const hsv = hexToHsv(n);
  S.h = hsv.h; S.s = hsv.s; S.v = hsv.v;
  paintAll();
  if (doEmit) emit(commit);
}

export function isPickerOpen() { return !!$('colorPopover') && !$('colorPopover').classList.contains('hidden'); }

export function closeColorPicker() {
  const pop = $('colorPopover'); if (pop) pop.classList.add('hidden');
}

export function openColorPicker(anchor, { color, onChange } = {}) {
  S.onChange = onChange || S.onChange;
  if (color) setPickerColor(color);
  else paintAll();
  paintHistory();
  const pop = $('colorPopover');
  pop.classList.remove('hidden');
  if (anchor?.getBoundingClientRect) {
    const r = anchor.getBoundingClientRect();
    const pw = pop.offsetWidth || 220, ph = pop.offsetHeight || 280;
    let left = r.left, top = r.bottom + 6;
    if (left + pw > window.innerWidth - 8) left = window.innerWidth - pw - 8;
    if (top + ph > window.innerHeight - 8) top = Math.max(8, r.top - ph - 6);
    pop.style.left = `${Math.max(8, left)}px`; pop.style.top = `${top}px`;
  }
  // Don't steal focus from the board; hex can be clicked to type.
}

export function initColorPicker({ onChange } = {}) {
  S.onChange = onChange || S.onChange;
  const ring = $('cwRing'), sv = $('cwSV');
  if (!ring || !sv) return;
  const down = (which) => (e) => {
    e.preventDefault();
    ring.setPointerCapture?.(e.pointerId);
    sv.setPointerCapture?.(e.pointerId);
    S.dragging = which;
    if (which === 'ring') hitRing(e, ring); else hitSV(e, sv);
    paintAll(); emit(false);
  };
  ring.addEventListener('pointerdown', down('ring'));
  sv.addEventListener('pointerdown', down('sv'));
  const move = (e) => {
    if (!S.dragging) return;
    if (S.dragging === 'ring') hitRing(e, ring); else hitSV(e, sv);
    paintAll(); emit(false);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', () => { if (S.dragging) { S.dragging = null; emit(true); } });
  $('cwHex')?.addEventListener('change', () => {
    const n = normalizeHex($('cwHex').value);
    if (n) { setPickerColor(n, { emit: true, commit: true }); }
    else syncFields();
  });
  $('cwHex')?.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.target.blur(); } if (e.key === 'Escape') { closeColorPicker(); } });
  document.addEventListener('pointerdown', (e) => {
    const pop = $('colorPopover');
    if (!pop || pop.classList.contains('hidden')) return;
    if (pop.contains(e.target) || e.target?.closest?.('[data-open-color]')) return;
    closeColorPicker();
  });
  // seed history from localStorage into the document once it exists
  if (app.doc && !app.doc.settings.drawing?.recentColors?.length) {
    const ls = getRecentColors();
    if (ls.length) {
      if (!app.doc.settings.drawing) app.doc.settings.drawing = { recentColors: [] };
      app.doc.settings.drawing.recentColors = ls;
    }
  }
  paintAll();
  paintHistory();
}

export const colorPickerApi = {
  open: openColorPicker,
  close: closeColorPicker,
  isOpen: isPickerOpen,
  setHex: (hex) => setPickerColor(hex, { emit: true, commit: true }),
  hex: () => currentHex(),
  recent: getRecentColors,
  remember: rememberColor,
};
