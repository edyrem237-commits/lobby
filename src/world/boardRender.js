// Draws vector strokes, straight lines, and image layers onto a 2D canvas (editor and 3D board texture).
import { assetImage } from '../ui/assets.js';
import { fontCss } from '../ui/fonts.js';

export function renderBoard(canvas, data, onImg, opts) {
  const g = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  const cw = data.canvas?.w || 1600, ch = data.canvas?.h || 800;
  // Uniform scale so glyphs are never stretched if the texture / 3D plane
  // aspect does not match the board canvas. Extra texture area is letterboxed
  // in the board background color.
  const s = Math.min(W / cw, H / ch) || 1;
  if (!opts?.keepTransform) {
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = data.background || '#ffffff';
    g.fillRect(0, 0, W, H);
    g.setTransform(s, 0, 0, s, (W - cw * s) / 2, (H - ch * s) / 2);
  }
  g.fillStyle = data.background || '#ffffff';
  g.fillRect(0, 0, cw, ch);
  paintLayers(g, data.layers, onImg);
  if (opts?.after) { g.save(); opts.after(g, { sx: s, sy: s }); g.restore(); }
}

/** Draw stroke/line/text/image layers in the current canvas transform (canvas units). */
export function paintLayers(g, layers, onImg) {
  for (const l of layers || []) {
    if (l.hidden) continue;
    if (l.type === 'stroke' && l.points?.length >= 2) {
      g.strokeStyle = l.color || '#111'; g.lineWidth = l.width || 4; g.lineCap = 'round'; g.lineJoin = 'round';
      const p = l.points;
      g.beginPath(); g.moveTo(p[0], p[1]);
      if (p.length === 2) g.lineTo(p[0] + 0.01, p[1]);
      else if (p.length === 4) g.lineTo(p[2], p[3]);
      else {
        for (let i = 2; i < p.length - 2; i += 2) {
          const mx = (p[i] + p[i + 2]) / 2, my = (p[i + 1] + p[i + 3]) / 2;
          g.quadraticCurveTo(p[i], p[i + 1], mx, my);
        }
        g.lineTo(p[p.length - 2], p[p.length - 1]);
      }
      g.stroke();
    } else if (l.type === 'line') {
      g.strokeStyle = l.color || '#111'; g.lineWidth = l.width || 4; g.lineCap = 'round'; g.lineJoin = 'round';
      g.beginPath(); g.moveTo(l.x1, l.y1); g.lineTo(l.x2, l.y2); g.stroke();
      if (l.arrow) drawArrow(g, l.x1, l.y1, l.x2, l.y2, l.width || 4);
    } else if (l.type === 'image' && l.assetId) {
      const img = assetImage(l.assetId, onImg);
      if (!img) continue;
      g.save();
      g.translate(l.x + l.w / 2, l.y + l.h / 2);
      g.rotate(l.rotation || 0);
      try { g.drawImage(img, -l.w / 2, -l.h / 2, l.w, l.h); } catch { /* decode not ready */ }
      g.restore();
    } else if (l.type === 'text') {
      drawTextBox(g, l);
    }
  }
}

/** Paint layers onto a canvas, scaled from a canonical size, with a transparent background. */
export function renderArt(canvas, layers, size, onImg) {
  const g = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, W, H);
  const cw = size?.w || W, ch = size?.h || H;
  const s = Math.min(W / cw, H / ch) || 1;
  g.setTransform(s, 0, 0, s, (W - cw * s) / 2, (H - ch * s) / 2);
  paintLayers(g, layers, onImg);
}

export function wrapTextLines(g, text, maxW) {
  const raw = String(text ?? '').split('\n');
  const lines = [];
  for (const para of raw) {
    if (!para) { lines.push(''); continue; }
    const words = para.split(/(\s+)/);
    let cur = '';
    for (const w of words) {
      const t = cur + w;
      if (cur && g.measureText(t).width > maxW) { lines.push(cur); cur = w.trimStart(); }
      else cur = t;
    }
    lines.push(cur);
  }
  return lines;
}

let _measure;
function measureCtx() {
  if (!_measure) _measure = (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(8, 8) : document.createElement('canvas')).getContext('2d');
  return _measure;
}

/** Height of a text layer if the box grows to fit wrapped lines at the current font size (no glyph scaling). */
export function textBoxFitHeight(l) {
  const size = l.fontSize || 28;
  const g = measureCtx();
  g.font = `${size}px ${fontCss(l.font)}`;
  const lines = wrapTextLines(g, l.text, Math.max(8, (l.w || 40) - 8));
  const n = Math.max(1, lines.length);
  return Math.max(size + 8, Math.ceil(n * size * 1.25 + 8));
}

/** Additive migration for schema-2 text layers (fontSize stays the authority; old scale is baked in). */
export function normalizeTextLayer(l) {
  if (!l || l.type !== 'text') return l;
  if (typeof l.scale === 'number' && l.scale !== 1) {
    l.fontSize = Math.max(8, Math.round((l.fontSize || 28) * l.scale));
    delete l.scale;
  }
  return l;
}

export function drawTextBox(g, l) {
  const size = l.fontSize || 28;
  const font = `${size}px ${fontCss(l.font)}`;
  g.save();
  g.beginPath();
  g.rect(l.x, l.y, l.w, l.h);
  g.clip();
  g.fillStyle = l.color || '#111827';
  g.font = font;
  g.textBaseline = 'top';
  g.textAlign = 'left';
  const lines = wrapTextLines(g, l.text, Math.max(8, l.w - 8));
  const lh = size * 1.25;
  let y = l.y + 4;
  for (const line of lines) {
    if (y > l.y + l.h) break;
    g.fillText(line, l.x + 4, y);
    y += lh;
  }
  g.restore();
}

function drawArrow(g, x1, y1, x2, y2, width) {
  const ang = Math.atan2(y2 - y1, x2 - x1);
  const len = Math.max(12, width * 3.6);
  const a = Math.PI / 7;
  g.beginPath();
  g.moveTo(x2, y2);
  g.lineTo(x2 - len * Math.cos(ang - a), y2 - len * Math.sin(ang - a));
  g.moveTo(x2, y2);
  g.lineTo(x2 - len * Math.cos(ang + a), y2 - len * Math.sin(ang + a));
  g.stroke();
}
