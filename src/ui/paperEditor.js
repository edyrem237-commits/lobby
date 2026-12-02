// Flat paper editor built on Tiptap (ProseMirror). Body is stored as Tiptap JSON.
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { FontFamily } from './fontFamily.js';
import { fillFontSelect, pickAndImportFont, fontCss } from './fonts.js';
import { app, markDirty, canEdit } from '../state.js';
import { $, show, toast } from './dom.js';
import { refreshPaper } from '../world/objects.js';
import { fmtDate, nowISO } from '../util.js';
import { emptyBody, PAPER_ART } from '../save/schema.js';
import { createDoodle } from './doodle.js';

let editor = null;
let cur = null; // rec being edited
let startJSON = '';
let startTitle = '';
let startLayers = '[]';
let doodle = null;

const TOOLS = [
  { k: 'bold', label: '<b>B</b>', title: 'Bold (Ctrl+B)', run: (c) => c.toggleBold(), active: 'bold' },
  { k: 'italic', label: '<i>I</i>', title: 'Italic (Ctrl+I)', run: (c) => c.toggleItalic(), active: 'italic' },
  { k: 'underline', label: '<u>U</u>', title: 'Underline (Ctrl+U)', run: (c) => c.toggleUnderline(), active: 'underline' },
  { k: 'strike', label: '<s>S</s>', title: 'Strikethrough (Ctrl+Shift+S)', run: (c) => c.toggleStrike(), active: 'strike' },
  { k: 'code', label: '&lt;/&gt;', title: 'Inline code (Ctrl+E)', run: (c) => c.toggleCode(), active: 'code' },
  { sep: true },
  { k: 'h1', label: 'H1', title: 'Heading 1 (Ctrl+Alt+1)', run: (c) => c.toggleHeading({ level: 1 }), active: ['heading', { level: 1 }] },
  { k: 'h2', label: 'H2', title: 'Heading 2 (Ctrl+Alt+2)', run: (c) => c.toggleHeading({ level: 2 }), active: ['heading', { level: 2 }] },
  { k: 'h3', label: 'H3', title: 'Heading 3 (Ctrl+Alt+3)', run: (c) => c.toggleHeading({ level: 3 }), active: ['heading', { level: 3 }] },
  { k: 'p', label: '¶', title: 'Normal text', run: (c) => c.setParagraph(), active: 'paragraph' },
  { sep: true },
  { k: 'ul', label: '• List', title: 'Bullet list (Ctrl+Shift+8)', run: (c) => c.toggleBulletList(), active: 'bulletList' },
  { k: 'ol', label: '1. List', title: 'Numbered list (Ctrl+Shift+7)', run: (c) => c.toggleOrderedList(), active: 'orderedList' },
  { k: 'quote', label: '❝', title: 'Quote', run: (c) => c.toggleBlockquote(), active: 'blockquote' },
  { sep: true },
  { k: 'clear', label: 'Clear format', title: 'Remove bold/italic/etc. from the selection', run: (c) => c.unsetAllMarks().clearNodes() },
  { k: 'erase', label: '⌫ Erase', title: 'Delete the selected text', run: (c) => c.deleteSelection() },
  { k: 'undo', label: '↶', title: 'Undo (Ctrl+Z)', run: (c) => c.undo() },
  { k: 'redo', label: '↷', title: 'Redo (Ctrl+Shift+Z)', run: (c) => c.redo() },
];

function ensurePaperLayers() {
  if (!cur) return [];
  if (!Array.isArray(cur.obj.data.layers)) cur.obj.data.layers = [];
  return cur.obj.data.layers;
}

function bindDoodle() {
  if (doodle) return doodle;
  doodle = createDoodle({
    canvasId: 'paperArt',
    getSize: () => PAPER_ART,
    getLayers: ensurePaperLayers,
    canEdit: () => !app.readOnly && canEdit(),
    onChange: () => {
      if (!cur || app.readOnly) return;
      markDirty('paper-art');
      refreshPaper(cur, true);
    },
    toggleId: 'paperDraw', toolsId: 'paperDrawTools', historyId: 'paperColorHistory',
    widthInput: 'paperDrawWidth', colorBtn: 'paperColorBtn', undoId: 'paperDrawUndo',
  });
  doodle.bind();
  const inner = doodle.setEnabled;
  doodle.setEnabled = (on) => { inner(on); $('paperSheet').classList.toggle('is-draw', !!on); doodle.layout(); doodle.paint(); };
  return doodle;
}

function buildToolbar() {
  const tb = $('paperToolbar'); tb.innerHTML = '';
  for (const t of TOOLS) {
    if (t.sep) { const s = document.createElement('span'); s.className = 'sep'; tb.appendChild(s); continue; }
    const b = document.createElement('button');
    b.innerHTML = t.label; b.title = t.title; b.dataset.k = t.k;
    b.onmousedown = (e) => e.preventDefault(); // keep selection
    b.onclick = () => { if (!editor) return; t.run(editor.chain().focus()).run(); updateActive(); };
    tb.appendChild(b);
  }
  const lab = document.createElement('label');
  lab.className = 'small';
  lab.textContent = 'Font ';
  const sel = document.createElement('select');
  sel.id = 'paperFontFamily';
  sel.className = 'fontPicker';
  sel.title = 'Font family';
  fillFontSelect(sel, cur?.obj.data.font || 'system');
  sel.onchange = async () => {
    if (!editor) return;
    if (sel.value === '__import__') {
      const rec = await pickAndImportFont();
      fillFontSelect(sel, rec?.id || 'system');
      if (!rec) return;
      applyPaperFont(rec.id);
      return;
    }
    applyPaperFont(sel.value);
  };
  lab.appendChild(sel);
  tb.appendChild(lab);
}
function applyPaperFont(id) {
  if (!editor) return;
  const css = fontCss(id);
  const empty = editor.state.selection.empty;
  if (empty && cur && !app.readOnly) cur.obj.data.font = id;
  editor.chain().focus().setFontFamily(css).run();
  const sel = $('paperFontFamily');
  if (sel) fillFontSelect(sel, id);
  updateActive();
}
function updateActive() {
  if (!editor) return;
  for (const t of TOOLS) {
    if (!t.active) continue;
    const b = $('paperToolbar').querySelector(`[data-k="${t.k}"]`);
    const on = Array.isArray(t.active) ? editor.isActive(...t.active) : editor.isActive(t.active);
    b?.classList.toggle('on', on);
  }
  const sel = $('paperFontFamily');
  if (sel && sel !== document.activeElement && sel.value !== '__import__') {
    const attrs = editor.getAttributes('fontFamily');
    const curFont = attrs?.font || cur?.obj.data.font || 'system';
    fillFontSelect(sel, curFont);
  }
}

export function initPaperEditor() {
  buildToolbar();
  $('paperDone').onclick = () => closePaper(true);
  $('paperDelete').onclick = () => { const rec = cur; closePaper(false, true); if (rec) app.ui.deleteWithUndo(rec.obj.id); };
  bindDoodle();
  $('paperEditor').addEventListener('keydown', (e) => {
    e.stopPropagation(); // never let typing move the player
    if (doodle?.handleKey(e)) return;
    if (e.key === 'Escape') { e.preventDefault(); closePaper(true); }
  });
  $('paperTitle').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); editor?.commands.focus('start'); } });
}

export function openPaper(rec, opts = {}) {
  cur = rec;
  app.mode = 'paper';
  document.exitPointerLock?.();
  show('paperEditor');
  const o = rec.obj;
  $('paperTitle').value = o.title;
  $('paperTitle').readOnly = app.readOnly;
  $('paperMeta').textContent = `Created ${fmtDate(o.createdAt)} · Edited ${fmtDate(o.editedAt)}${app.readOnly ? ' · READ-ONLY' : ''}`;
  editor?.destroy();
  editor = new Editor({
    element: $('paperBody'),
    extensions: [StarterKit.configure({ link: false }), FontFamily],
    content: o.data.body || emptyBody(),
    editable: !app.readOnly,
    onTransaction: updateActive,
    onSelectionUpdate: updateActive,
  });
  startJSON = JSON.stringify(editor.getJSON());
  startTitle = o.title;
  startLayers = JSON.stringify(o.data.layers || []);
  updateActive();
  bindDoodle();
  doodle.setEnabled(false);
  requestAnimationFrame(() => { doodle.layout(); doodle.paint(); });
  setTimeout(() => { if (opts.focusTitle) { $('paperTitle').focus(); $('paperTitle').select(); } else editor?.commands.focus('end'); }, 30);
  return editor;
}

export function closePaper(save = true, skipResume = false) {
  if (!cur) return;
  const rec = cur; cur = null;
  if (save && !app.readOnly && editor) {
    const json = editor.getJSON();
    const title = $('paperTitle').value.trim() || 'Untitled';
    const layersChanged = JSON.stringify(rec.obj.data.layers || []) !== startLayers;
    const changed = JSON.stringify(json) !== startJSON || title !== startTitle || layersChanged;
    if (changed) {
      rec.obj.data.body = json;
      rec.obj.data.bodyFormat = 'tiptap-json/1';
      rec.obj.title = title;
      rec.obj.editedAt = nowISO();
      refreshPaper(rec, true);
      markDirty('paper');
      toast(`Saved "${title}"`);
    }
  }
  doodle?.setEnabled(false);
  doodle?.closePicker();
  $('paperSheet')?.classList.remove('is-draw');
  editor?.destroy(); editor = null;
  show('paperEditor', false);
  app.mode = 'walk'; app._tipFor = null;
  if (!skipResume) app.ui.resumeWalk();
}

export const paperEditorState = () => ({ open: !!cur, id: cur?.obj.id || null, editor, draw: !!doodle?.enabled() });
export const paperDoodleApi = () => doodle;
