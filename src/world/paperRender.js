// Renders a paper (title + Tiptap JSON body) onto a 2D canvas, used as the paper's 3D face.
import { paintLayers } from './boardRender.js';
import { fontCss } from '../ui/fonts.js';
import { PAPER_ART } from '../save/schema.js';

const FONT = 'system-ui, "Segoe UI", "DejaVu Sans", Arial, sans-serif';
const MONO = '"DejaVu Sans Mono", Consolas, monospace';

function fontFor(marks, size, base = {}) {
  const has = (t) => marks.some((m) => m.type === t);
  const italic = has('italic') || base.italic;
  const bold = has('bold') || base.bold;
  const famMark = marks.find((m) => m.type === 'fontFamily');
  const fam = has('code') || base.mono ? MONO : fontCss(famMark?.attrs?.font || base.font || FONT);
  return `${italic ? 'italic ' : ''}${bold ? '700 ' : '400 '}${size}px ${fam}`;
}

export function renderPaper(canvas, paper) {
  const W = canvas.width, H = canvas.height;
  const g = canvas.getContext('2d');
  const data = paper.data || {};
  g.fillStyle = data.color || '#fffdf6';
  g.fillRect(0, 0, W, H);
  // faint rule lines
  g.strokeStyle = 'rgba(80,120,200,0.10)'; g.lineWidth = Math.max(1, W / 400);
  for (let y = H * 0.18; y < H - 4; y += W * 0.06) { g.beginPath(); g.moveTo(W * 0.05, y); g.lineTo(W * 0.95, y); g.stroke(); }
  g.strokeStyle = 'rgba(0,0,0,0.12)'; g.lineWidth = Math.max(1, W / 256); g.strokeRect(0.5, 0.5, W - 1, H - 1);

  const M = W * 0.07;
  const st = { g, x0: M, maxW: W - 2 * M, y: M, H, M, base: W * 0.044, full: false, font: data.font };
  // title
  g.fillStyle = '#1c2430';
  g.font = `700 ${W * 0.072}px ${FONT}`;
  g.textBaseline = 'top';
  const title = paper.title || 'Untitled';
  let tt = title; while (g.measureText(tt).width > st.maxW && tt.length > 1) tt = tt.slice(0, -2) + '…';
  g.fillText(tt, M, st.y);
  st.y += W * 0.1;
  g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(M, st.y - W * 0.02, st.maxW, Math.max(1, W / 300));
  st.y += W * 0.01;
  blocks(data.body?.content || [], st, 0);
  if (st.full) { g.fillStyle = '#777'; g.font = `400 ${st.base}px ${FONT}`; g.fillText('…', W - M - st.base, H - M - st.base); }
  // Doodles are baked into the same texture (no extra 3D draw calls).
  const layers = data.layers;
  if (layers?.length) {
    g.save();
    g.setTransform(W / PAPER_ART.w, 0, 0, H / PAPER_ART.h, 0, 0);
    paintLayers(g, layers);
    g.restore();
  }
}

function blocks(nodes, st, indent, listCtx) {
  for (const n of nodes) {
    if (st.full) return;
    const gap = st.base * 0.35;
    switch (n.type) {
      case 'heading': {
        const lvl = n.attrs?.level || 1;
        const size = st.base * (lvl === 1 ? 1.5 : lvl === 2 ? 1.28 : 1.12);
        inline(n.content || [], st, indent, size, { bold: true, font: st.font }); st.y += gap; break;
      }
      case 'paragraph': inline(n.content || [], st, indent, st.base, { font: st.font }); st.y += gap; break;
      case 'bulletList': case 'orderedList': {
        let i = n.attrs?.start || 1;
        for (const li of n.content || []) {
          if (st.full) return;
          const marker = n.type === 'bulletList' ? '•' : `${i++}.`;
          st.g.font = `400 ${st.base}px ${FONT}`; st.g.fillStyle = '#1c2430';
          st.g.fillText(marker, st.x0 + indent, st.y);
          blocks(li.content || [], st, indent + st.base * 1.3, true);
        }
        break;
      }
      case 'blockquote': {
        const y0 = st.y; blocks(n.content || [], st, indent + st.base, listCtx);
        st.g.fillStyle = 'rgba(0,0,0,0.3)'; st.g.fillRect(st.x0 + indent + 2, y0, Math.max(2, st.base * 0.15), st.y - y0 - gap);
        break;
      }
      case 'codeBlock': inline(n.content || [], st, indent + st.base * 0.5, st.base * 0.9, { mono: true }); st.y += gap; break;
      case 'horizontalRule': st.g.fillStyle = 'rgba(0,0,0,0.3)'; st.g.fillRect(st.x0 + indent, st.y + st.base * 0.4, st.maxW - indent, Math.max(1, st.base / 10)); st.y += st.base; break;
      default: if (n.content) blocks(n.content, st, indent, listCtx);
    }
  }
}

function inline(nodes, st, indent, size, base) {
  const g = st.g;
  const lh = size * 1.3;
  const left = st.x0 + indent, right = st.x0 + st.maxW;
  // build tokens
  const toks = [];
  for (const n of nodes) {
    if (n.type === 'hardBreak') { toks.push({ br: true }); continue; }
    if (n.type !== 'text') continue;
    const marks = n.marks || [];
    for (const part of (n.text || '').split(/(\s+)/)) if (part) toks.push({ t: part, marks });
  }
  let x = left;
  if (st.y + lh > st.H - st.M) { st.full = true; return; }
  const newline = () => { x = left; st.y += lh; if (st.y + lh > st.H - st.M) { st.full = true; } };
  for (const tk of toks) {
    if (st.full) return;
    if (tk.br) { newline(); continue; }
    g.font = fontFor(tk.marks, size, base);
    let w = g.measureText(tk.t).width;
    const space = /^\s+$/.test(tk.t);
    if (x + w > right && x > left) { if (space) continue; newline(); if (st.full) return; }
    if (space && x === left) continue;
    let text = tk.t;
    while (w > right - left && text.length > 1) { text = text.slice(0, -1); w = g.measureText(text).width; }
    const isCode = tk.marks.some((m) => m.type === 'code');
    if (isCode) { g.fillStyle = 'rgba(0,0,0,0.07)'; g.fillRect(x, st.y, w, size * 1.1); }
    g.fillStyle = base.color || '#1c2430';
    g.fillText(text, x, st.y);
    const thick = Math.max(1, size / 14);
    if (tk.marks.some((m) => m.type === 'underline')) g.fillRect(x, st.y + size * 1.02, w, thick);
    if (tk.marks.some((m) => m.type === 'strike')) g.fillRect(x, st.y + size * 0.55, w, thick);
    x += w;
  }
  st.y += lh;
}
