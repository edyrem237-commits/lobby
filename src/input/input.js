// The single input-action layer. Physical inputs (keys, mouse buttons, wheel notches) go in, actions come out.
// Nothing else in the app looks at key codes: it asks this module which actions are pressed / held.
import { ACTIONS, ACTION_BY_ID, defaultKeybinds, PRESETS, RESERVED_HARD, RESERVED_SOFT } from './actions.js';

export { ACTIONS, ACTION_BY_ID, PRESETS, defaultKeybinds };
const LS_KEY = 'lobby.keybinds';
const MOD_CODES = { ControlLeft: 'Ctrl', ControlRight: 'Ctrl', MetaLeft: 'Ctrl', MetaRight: 'Ctrl', ShiftLeft: 'Shift', ShiftRight: 'Shift', AltLeft: 'Alt', AltRight: 'Alt' };

export const input = {
  kb: defaultKeybinds(),
  held: new Set(),            // physical: KeyboardEvent.code values and "MouseN"
  stats: { wheelCaptured: 0, wheelIgnored: 0 },
};

// ---------- binding strings ----------
export function parseBinding(b) {
  if (!b) return null;
  const parts = b.split('+'); const code = parts.pop();
  const m = new Set(parts);
  return { code, ctrl: m.has('Ctrl'), shift: m.has('Shift'), alt: m.has('Alt') };
}
export function makeBinding(code, mods = {}) {
  const own = MOD_CODES[code];
  const p = [];
  if (mods.ctrl && own !== 'Ctrl') p.push('Ctrl');
  if (mods.shift && own !== 'Shift') p.push('Shift');
  if (mods.alt && own !== 'Alt') p.push('Alt');
  return [...p, code].join('+');
}
function eventMods(e, code) {
  const own = MOD_CODES[code];
  return { ctrl: (e.ctrlKey || e.metaKey) && own !== 'Ctrl', shift: !!e.shiftKey && own !== 'Shift', alt: !!e.altKey && own !== 'Alt' };
}
export function bindingFromEvent(e) {
  if (e.type === 'wheel') return e.deltaY < 0 ? 'WheelUp' : 'WheelDown';
  const code = e.type.startsWith('mouse') || e.type.startsWith('pointer') ? 'Mouse' + e.button : e.code;
  return makeBinding(code, eventMods(e, code));
}
const KEY_NAMES = { Space: 'Space', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', ControlLeft: 'L-Ctrl', ControlRight: 'R-Ctrl', ShiftLeft: 'L-Shift', ShiftRight: 'R-Shift', AltLeft: 'L-Alt', AltRight: 'R-Alt', MetaLeft: 'L-Meta', MetaRight: 'R-Meta', Slash: '/', Backslash: '\\', Period: '.', Comma: ',', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Backquote: '`', Enter: 'Enter', Escape: 'Esc', Backspace: 'Backspace', Delete: 'Del', Tab: 'Tab', CapsLock: 'Caps', Mouse0: 'Left click', Mouse1: 'Middle click', Mouse2: 'Right click', Mouse3: 'Mouse 4 (back)', Mouse4: 'Mouse 5 (fwd)', WheelUp: 'Wheel ↑ (forward)', WheelDown: 'Wheel ↓ (back)' };
export function codeLabel(code) {
  if (KEY_NAMES[code]) return KEY_NAMES[code];
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad/.test(code)) return 'Num ' + code.slice(6);
  return code;
}
export function bindingLabel(b) {
  const p = parseBinding(b); if (!p) return '—';
  return [p.ctrl && 'Ctrl', p.shift && 'Shift', p.alt && 'Alt', codeLabel(p.code)].filter(Boolean).join('+');
}

// ---------- state ----------
export function binds(id) { return input.kb.binds[id] || [null, null]; }
export function setKeybinds(kb, { persist = true } = {}) {
  const d = defaultKeybinds();
  const next = { ...d, ...JSON.parse(JSON.stringify(kb || {})) };
  next.binds = { ...d.binds, ...(next.binds || {}) };
  for (const [k, v] of Object.entries(next.binds)) if (!Array.isArray(v)) next.binds[k] = [null, null]; else next.binds[k] = [v[0] ?? null, v[1] ?? null];
  // Legacy fields such as tapMode (from older saves) are kept as-is and ignored.
  input.kb = next;
  if (persist) saveLocal();
  return next;
}
export function saveLocal() { try { localStorage.setItem(LS_KEY, JSON.stringify(input.kb)); } catch {} }
export function loadLocal() { try { const t = localStorage.getItem(LS_KEY); return t ? JSON.parse(t) : null; } catch { return null; } }
export function clearLocal() { try { localStorage.removeItem(LS_KEY); } catch {} }

const ctxOverlap = (a, b) => a.ctx.some((c) => b.ctx.includes(c));

/** Press matching: same code, the binding's modifiers are all held, no extra Ctrl (Shift/Alt extras are fine,
 *  so Shift-sprinting doesn't block E); among the hits the most specific binding wins (Shift+/ beats /). */
export function pressActions(e, ctx, binding = null) {
  const code = binding ? parseBinding(binding).code : (e.type && (e.type.startsWith('mouse') || e.type.startsWith('pointer')) ? 'Mouse' + e.button : e.code);
  const em = binding ? parseBinding(binding) : eventMods(e, code);
  const hits = [];
  for (const a of ACTIONS) {
    if (!a.ctx.includes(ctx)) continue;
    for (const b of binds(a.id)) {
      const p = parseBinding(b); if (!p || p.code !== code) continue;
      if ((p.ctrl && !em.ctrl) || (p.shift && !em.shift) || (p.alt && !em.alt)) continue;
      if (em.ctrl && !p.ctrl) continue;
      hits.push({ a, spec: +p.ctrl + +p.shift + +p.alt });
    }
  }
  const best = Math.max(-1, ...hits.map((h) => h.spec));
  return [...new Set(hits.filter((h) => h.spec === best).map((h) => h.a))];
}
export function matches(id, e, ctx) { const a = ACTION_BY_ID[id]; return pressActions(e, ctx || a.ctx[0]).includes(a); }
const isWheel = (c) => c === 'WheelUp' || c === 'WheelDown';

const heldMod = (m) => [...input.held].some((c) => MOD_CODES[c] === m);
function bindingHeld(b) {
  const p = parseBinding(b); if (!p || isWheel(p.code)) return false;
  if (!input.held.has(p.code)) return false;
  return (!p.ctrl || heldMod('Ctrl')) && (!p.shift || heldMod('Shift')) && (!p.alt || heldMod('Alt'));
}
/** Hold-type actions currently held. */
export function heldActions() {
  const out = new Set();
  for (const a of ACTIONS) if (a.kind === 'hold' && binds(a.id).some(bindingHeld)) out.add(a.id);
  return out;
}
/** Map raw codes to held actions (test hooks / scripted input). */
export function actionsFromCodes(codes) {
  const set = new Set(codes); const out = new Set();
  for (const a of ACTIONS) if (a.kind === 'hold' && binds(a.id).some((b) => { const p = parseBinding(b); return p && set.has(p.code); })) out.add(a.id);
  for (const c of set) if (ACTION_BY_ID[c]) out.add(c);
  return out;
}

export function clearHeld() { input.held.clear(); }

// ---------- editing ----------
/** Other actions (with overlapping contexts) already using this binding. */
export function conflictsFor(id, binding) {
  if (!binding) return [];
  const me = ACTION_BY_ID[id]; const out = [];
  for (const a of ACTIONS) {
    if (a.id === id || !ctxOverlap(a, me)) continue;
    binds(a.id).forEach((b, slot) => { if (b === binding) out.push({ id: a.id, slot }); });
  }
  return out;
}
export function setBinding(id, slot, binding, { swapFrom = null } = {}) {
  const cur = binds(id).slice();
  const old = cur[slot];
  cur[slot] = binding;
  input.kb.binds[id] = cur;
  if (swapFrom) for (const c of swapFrom) { const o = binds(c.id).slice(); o[c.slot] = old ?? null; input.kb.binds[c.id] = o; }
  saveLocal();
}
export function resetAction(id) { input.kb.binds[id] = [...ACTION_BY_ID[id].def]; saveLocal(); }
export function applyPreset(name) { setKeybinds(PRESETS[name].make()); }

/** Honest warnings for one binding. */
export function reservedNote(b) {
  if (!b) return null;
  const p = parseBinding(b);
  if (RESERVED_HARD.includes(b) || p.code.startsWith('Meta')) return { level: 'hard', text: `${bindingLabel(b)} belongs to the browser / OS. A web page cannot block it.` };
  if (RESERVED_SOFT.includes(b)) return { level: 'soft', text: `${bindingLabel(b)} is a browser shortcut. The app calls preventDefault(), which usually works while the page has focus, but not in every browser.` };
  return null;
}
/** Warnings for held combinations, e.g. crouch on Ctrl + forward on W = Ctrl+W (closes the tab). */
export function comboWarnings() {
  const out = [];
  const holds = ACTIONS.filter((a) => a.kind === 'hold' && a.ctx.includes('walk'));
  const ctrlActs = holds.filter((a) => binds(a.id).some((b) => b && /^Control|^Meta/.test(parseBinding(b).code)));
  for (const ca of ctrlActs) for (const a of holds) {
    if (a === ca) continue;
    for (const b of binds(a.id)) {
      const p = parseBinding(b); if (!p) continue;
      const combo = 'Ctrl+' + p.code;
      if (RESERVED_HARD.includes(combo)) out.push(`Holding ${ca.label.toLowerCase()} (Ctrl) + ${a.label.toLowerCase()} (${codeLabel(p.code)}) = ${bindingLabel(combo)}, which the browser takes (it can't be blocked outside fullscreen keyboard lock).`);
    }
  }
  return [...new Set(out)];
}
