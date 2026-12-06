// Settings → Controls: rebind every action (primary + secondary), presets, conflicts, reserved-key notes.
// Also renders the help overlay and the welcome card's key list from the live bindings.
import * as IN from '../input/input.js';
import { $, show } from './dom.js';
import { escapeHTML } from '../util.js';

const C = { capture: null, conflict: null, onChange: () => {}, pendingMod: null };
const MODS = new Set(['ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']);

export const controlsApi = {
  capturing: () => !!C.capture,
  state: () => ({ capturing: C.capture ? { ...C.capture } : null, conflict: C.conflict ? { id: C.conflict.id, slot: C.conflict.slot, binding: C.conflict.binding, with: C.conflict.with.map((c) => c.id) } : null }),
  start: (id, slot) => startCapture(id, slot),
};

export function initControls({ onChange }) {
  C.onChange = onChange;
  document.querySelectorAll('#settings .tab').forEach((t) => (t.onclick = () => setTab(t.dataset.tab)));
  window.addEventListener('keydown', onCapKeyDown, true);
  window.addEventListener('keyup', onCapKeyUp, true);
  window.addEventListener('mousedown', onCapMouse, true);
  window.addEventListener('wheel', onCapWheel, { capture: true, passive: false });
  window.addEventListener('contextmenu', (e) => { if (C.capture || C.justCaptured) e.preventDefault(); }, true);
  // the click that follows a captured mouse button must not press whatever button is under the cursor
  // the click (if any) follows mouseup in the same task; if the DOM was re-rendered there is none, so stop blocking right after
  window.addEventListener('mouseup', () => { if (C.justCaptured) setTimeout(() => { if (!C.capture) C.justCaptured = false; }, 0); }, true);
  window.addEventListener('click', (e) => { if (C.justCaptured) { C.justCaptured = false; e.preventDefault(); e.stopPropagation(); } }, true);
  window.addEventListener('auxclick', (e) => { if (C.capture || C.justCaptured) { C.justCaptured = false; e.preventDefault(); e.stopPropagation(); } }, true);
}
export function setTab(tab) {
  document.querySelectorAll('#settings .tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === tab));
  show('paneGeneral', tab === 'general'); show('paneControls', tab === 'controls'); show('panePerformance', tab === 'performance');
  if (tab === 'controls') renderControls();
}

function changed() { C.onChange(); renderControls(); }

// ---------- capture ----------
function startCapture(id, slot) {
  C.conflict = null; C.pendingMod = null;
  C.capture = { id, slot };
  renderControls();
}
function stopCapture() { C.capture = null; C.pendingMod = null; }
// after a mouse button is captured, swallow the click/auxclick/contextmenu that the same press produces (and only that)
function blockNextClick() { C.justCaptured = true; clearTimeout(C.jcT); C.jcT = setTimeout(() => (C.justCaptured = false), 250); }
function captured(binding) {
  const { id, slot } = C.capture; stopCapture();
  if (binding === IN.binds(id)[slot]) { renderControls(); return; }
  const other = IN.binds(id)[1 - slot];
  if (binding && binding === other) { IN.setBinding(id, 1 - slot, null); }
  const with_ = IN.conflictsFor(id, binding);
  if (with_.length) { C.conflict = { id, slot, binding, with: with_ }; renderControls(); return; }
  IN.setBinding(id, slot, binding); changed();
}
function onCapKeyDown(e) {
  if (!C.capture) return;
  e.preventDefault(); e.stopPropagation();
  if (e.repeat) return;
  if (e.code === 'Escape') { stopCapture(); renderControls(); return; }
  if ((e.code === 'Backspace' || e.code === 'Delete') && !e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) { captured(null); return; }
  if (MODS.has(e.code)) { C.pendingMod = e.code; return; } // wait: modifier alone, or a combo
  captured(IN.bindingFromEvent(e));
}
function onCapKeyUp(e) {
  if (!C.capture) return;
  e.preventDefault(); e.stopPropagation();
  if (C.pendingMod && e.code === C.pendingMod) captured(C.pendingMod); // a modifier pressed and released alone
}
function onCapMouse(e) {
  if (!C.capture) return;
  e.preventDefault(); e.stopPropagation();
  blockNextClick();
  captured(IN.bindingFromEvent(e));
}
function onCapWheel(e) {
  if (!C.capture || e.deltaY === 0) return;
  e.preventDefault(); e.stopPropagation();
  captured(IN.bindingFromEvent(e));
}

// ---------- render ----------
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); for (const k of kids) n.append(k); return n; };

export function renderControls() {
  const box = $('paneControls'); if (!box) return;
  box.innerHTML = '';
  const top = el('div', { className: 'row ctl-top' });
  const pre = el('select', { id: 'ctlPreset' });
  for (const [k, p] of Object.entries(IN.PRESETS)) pre.append(el('option', { value: k, textContent: p.label }));
  pre.value = C.lastPreset || 'Default';
  pre.onchange = () => { C.lastPreset = pre.value; $('ctlPresetInfo').textContent = IN.PRESETS[pre.value].describe; };
  const apply = el('button', { id: 'ctlApplyPreset', textContent: 'Apply preset', onclick: () => { C.lastPreset = pre.value; IN.applyPreset(pre.value); C.conflict = null; changed(); } });
  const reset = el('button', { id: 'ctlResetAll', textContent: 'Reset all to defaults', onclick: () => { IN.applyPreset('Default'); C.conflict = null; C.lastPreset = 'Default'; changed(); } });
  top.append(el('label', {}, 'Preset ', pre), apply, el('span', { className: 'spacer' }), reset);
  box.append(top, el('p', { className: 'small', id: 'ctlPresetInfo', textContent: IN.PRESETS[pre.value].describe }));

  if (C.capture) box.append(el('div', { className: 'ctl-bar capture', id: 'ctlCaptureBar', textContent: `Press a key, mouse button or scroll for "${IN.ACTION_BY_ID[C.capture.id].label}" · Esc cancel · Backspace/Delete clear` }));
  if (C.conflict) {
    const cf = C.conflict;
    const names = cf.with.map((w) => `"${IN.ACTION_BY_ID[w.id].label}"`).join(', ');
    const bar = el('div', { className: 'ctl-bar conflict', id: 'ctlConflict' }, `${IN.bindingLabel(cf.binding)} is already used by ${names}. `);
    bar.append(
      el('button', { id: 'ctlSwap', textContent: 'Swap', title: 'Give the other action this action\'s old binding', onclick: () => { IN.setBinding(cf.id, cf.slot, cf.binding, { swapFrom: cf.with }); C.conflict = null; changed(); } }),
      el('button', { id: 'ctlCancel', textContent: 'Cancel', onclick: () => { C.conflict = null; renderControls(); } }),
    );
    box.append(bar);
  }
  const warn = IN.comboWarnings();
  const notes = [];
  for (const a of IN.ACTIONS) for (const b of IN.binds(a.id)) { const n = IN.reservedNote(b); if (n) notes.push({ ...n, a }); }
  if (warn.length || notes.length) {
    const w = el('div', { className: 'ctl-warn', id: 'ctlWarnings' });
    for (const t of warn) w.append(el('div', { textContent: '⚠ ' + t }));
    for (const n of notes) w.append(el('div', { className: n.level, textContent: `${n.level === 'hard' ? '⛔' : '⚠'} ${n.a.label}: ${n.text}` }));
    box.append(w);
  }

  const tbl = el('table', { className: 'ctl-table', id: 'ctlTable' });
  tbl.append(el('tr', {}, el('th', { textContent: 'Action' }), el('th', { textContent: 'Primary' }), el('th', { textContent: 'Secondary' }), el('th', { textContent: '' })));
  let group = null;
  for (const a of IN.ACTIONS) {
    if (a.group !== group) { group = a.group; tbl.append(el('tr', { className: 'grp' }, el('td', { colSpan: 4, textContent: group }))); }
    const tr = el('tr', { className: 'act' }); tr.dataset.action = a.id;
    tr.append(el('td', { textContent: a.label }));
    for (const slot of [0, 1]) {
      const b = IN.binds(a.id)[slot];
      const cap = C.capture && C.capture.id === a.id && C.capture.slot === slot;
      const btn = el('button', { className: 'bind' + (cap ? ' capturing' : '') + (b ? '' : ' empty'), textContent: cap ? 'Press a key…' : IN.bindingLabel(b) });
      btn.dataset.action = a.id; btn.dataset.slot = slot;
      const n = IN.reservedNote(b); if (n) { btn.classList.add('res-' + n.level); btn.title = n.text; }
      btn.onclick = (e) => { e.stopPropagation(); setTimeout(() => startCapture(a.id, slot), 0); };
      tr.append(el('td', {}, btn));
    }
    const isDef = JSON.stringify(IN.binds(a.id)) === JSON.stringify(a.def);
    const r = el('button', { className: 'rst', textContent: '↺', title: 'Reset to default: ' + a.def.map(IN.bindingLabel).join(' / '), disabled: isDef, onclick: () => { IN.resetAction(a.id); changed(); } });
    r.dataset.action = a.id;
    tr.append(el('td', {}, r));
    tbl.append(tr);
  }
  box.append(tbl);
  box.append(el('p', { className: 'small', innerHTML: 'Fixed keys: <kbd>Esc</kbd> (close / cancel; the browser always uses it to release the mouse), the text editor\'s own shortcuts (Ctrl+B/I/U/Z in papers), and typing at a typewriter (letters, Enter, Backspace). The scroll wheel zooms in build mode and scrolls in editors; it is not used for walking. Bindings are saved in this browser and in the save file (settings.keybinds).' }));
}

/** Help overlay + welcome card, generated from the live bindings. */
export function renderHelp() {
  const L = (id) => { const b = IN.binds(id).filter(Boolean); return b.length ? b.map((x) => `<kbd>${escapeHTML(IN.bindingLabel(x))}</kbd>`).join(' / ') : '<span class="small">unbound</span>'; };
  const rows = [];
  let group = null;
  for (const a of IN.ACTIONS) {
    if (a.group !== group) { group = a.group; rows.push(`<tr><th colspan="2">${escapeHTML(group)}</th></tr>`); if (group === 'Movement') rows.push('<tr><td>Mouse</td><td>Look (click the view to capture the mouse)</td></tr>'); }
    rows.push(`<tr data-action="${a.id}"><td>${L(a.id)}</td><td>${escapeHTML(a.label)}</td></tr>`);
  }
  rows.push('<tr><th colspan="2">Fixed</th></tr>');
  rows.push('<tr><td><kbd>Esc</kbd></td><td>Close the open editor / search / dialog (saves). While walking the browser releases the mouse; click the view to walk again. In build mode: deselect.</td></tr>');
  rows.push('<tr><td>Paper editor</td><td><kbd>Ctrl B</kbd> bold, <kbd>Ctrl I</kbd> italic, <kbd>Ctrl U</kbd> underline, <kbd>Ctrl Z</kbd> / <kbd>Ctrl Shift Z</kbd> undo/redo (the text editor\'s own keys)</td></tr>');
  rows.push('<tr><td>Flashcards</td><td><kbd>Space</kbd> or <kbd>F</kbd> or click the card to flip, <kbd>←</kbd> <kbd>→</kbd> previous/next card, <kbd>Esc</kbd> close. Movement keys do not walk while the deck is open.</td></tr>');
  rows.push('<tr><td>Notebook</td><td><kbd>←</kbd> <kbd>→</kbd> (or <kbd>PageUp</kbd> <kbd>PageDown</kbd>, or click / drag a page corner) turn pages, <kbd>T</kbd> text · <kbd>P</kbd> pen · <kbd>L</kbd> line · <kbd>E</kbd> eraser, <kbd>Ctrl Z</kbd> / <kbd>Ctrl Y</kbd> undo/redo on the highlighted page, <kbd>Esc</kbd> closes. Movement keys do not walk while it is open.</td></tr>');
  rows.push('<tr><td>Build mode mouse</td><td>Click select, Shift-click multi, drag move (hold Alt: no snap), left-drag orbit, right-drag pan, wheel zoom</td></tr>');
  if ($('helpTable')) $('helpTable').innerHTML = rows.join('');
  const k = (id) => L(id);
  if ($('startKeys')) $('startKeys').innerHTML = [
    `<div>${k('forward')} ${k('left')} ${k('back')} ${k('right')} move · ${k('sprint')} run · ${k('jump')} jump · mouse to look</div>`,
    `<div>${k('interact')} open/edit (papers, boards, images, flashcard decks, notebooks) · hold ${k('carry')} carry · ${k('contextMenu')} menu · ${k('newPaper')} new paper · ${k('importImage')} image · ${k('find')} find · ${k('build')} build</div>`,
    `<div>Hold ${k('freeCursor')} for a mouse cursor (release to keep walking) · <kbd>Esc</kbd> releases the mouse; click the view to walk again · ${k('help')} help</div>`,
  ].join('');
}
