// Flashcard deck overlay: one card at a time, flip animation, add/edit/delete/shuffle.
// Plain multiline text only. Movement is blocked because app.mode is 'flashcards' (not 'walk').
import { app, markDirty, canEdit } from '../state.js';
import { $, show, toast } from './dom.js';
import { fmtDate, nowISO, uid, deepClone } from '../util.js';
import { emptyCard } from '../save/schema.js';
import { refreshDeckTitle } from '../world/objects.js';
import { renderBoard } from '../world/boardRender.js';
import { bakeWhenFontsReady, fontsUsedInLayers } from './fonts.js';
import { openColorPicker, rememberColor, normalizeHex, setColorConsumer } from './colorPicker.js';

export const CARD_ART = { w: 800, h: 520 };

const S = {
  rec: null,
  index: 0,
  side: 'front', // 'front' | 'back'
  flipping: false,
  draw: false,
  drawing: null,
  width: 6,
  color: '#b91c1c',
  undos: { front: [], back: [] },
};

function applyCardColor(c, { remember = true } = {}) {
  const n = normalizeHex(c); if (!n) return;
  S.color = n;
  const inp = $('fcDrawColor'); if (inp) inp.value = n;
  const chip = $('fcColorBtn'); if (chip) chip.style.background = n;
  if (remember) rememberColor(n);
}

function artOf(card, side) {
  if (!card) return [];
  const key = side === 'back' ? 'backLayers' : 'frontLayers';
  if (!Array.isArray(card[key])) card[key] = [];
  return card[key];
}

function artData(card, side) {
  return { canvas: { ...CARD_ART }, background: 'rgba(0,0,0,0)', layers: artOf(card, side) };
}

export function flashcardsState() {
  const rec = S.rec;
  const cards = rec?.obj.data.cards || [];
  const card = cards[S.index] || null;
  return {
    open: !!rec,
    id: rec?.obj.id || null,
    title: rec?.obj.title || '',
    index: S.index,
    total: cards.length,
    side: S.side,
    front: card?.front ?? '',
    back: card?.back ?? '',
    cardId: card?.id || null,
    flipping: S.flipping,
    readOnly: app.readOnly,
  };
}

export function initFlashcards() {
  $('fcDone').onclick = () => closeFlashcards();
  $('fcPrev').onclick = () => prevCard();
  $('fcNext').onclick = () => nextCard();
  $('fcNew').onclick = () => addCard();
  $('fcDelete').onclick = () => deleteCurrentCard();
  $('fcShuffle').onclick = () => shuffleDeck();
  $('fcFlipBtn').onclick = () => flipCard();
  $('fcTitle').addEventListener('input', () => {
    if (!S.rec || app.readOnly) return;
    S.rec.obj.title = $('fcTitle').value;
    S.rec.obj.editedAt = nowISO();
    refreshDeckTitle(S.rec);
    markDirty('flashcards');
    app._tipFor = null;
  });
  $('fcFront').addEventListener('input', () => commitSide('front', $('fcFront').value));
  $('fcBack').addEventListener('input', () => commitSide('back', $('fcBack').value));
  const stage = $('fcFlip');
  stage.addEventListener('click', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'BUTTON' || tag === 'CANVAS') return;
    if (S.draw) return;
    flipCard();
  });
  $('fcDraw').onclick = () => setDrawMode(!S.draw);
  $('fcDrawWidth').oninput = () => { S.width = +$('fcDrawWidth').value; };
  $('fcDrawColor').oninput = () => { applyCardColor($('fcDrawColor').value); };
  $('fcColorBtn').onclick = () => {
    setColorConsumer((hex, opts) => applyCardColor(hex, { remember: opts?.commit !== false }));
    openColorPicker($('fcColorBtn'), { color: S.color, onChange: (hex, { commit }) => applyCardColor(hex, { remember: commit }) });
  };
  $('fcDrawUndo').onclick = () => undoArt();
  bindArt('fcFrontArt', 'front');
  bindArt('fcBackArt', 'back');
  $('flashcards').addEventListener('keydown', onKey, true);
}

function setDrawMode(on) {
  S.draw = !!on;
  $('fcDraw').classList.toggle('on', S.draw);
  $('fcDrawTools').classList.toggle('hidden', !S.draw);
  const hist = $('fcColorHistory'); if (hist) hist.classList.toggle('hidden', !S.draw);
  if (S.draw) setColorConsumer((hex) => applyCardColor(hex));
  $('fcFront').closest('.fcFace').classList.toggle('is-draw', S.draw);
  $('fcBack').closest('.fcFace').classList.toggle('is-draw', S.draw);
}

function bindArt(id, side) {
  const cv = $(id);
  const pos = (e) => {
    const r = cv.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * CARD_ART.w, y: ((e.clientY - r.top) / r.height) * CARD_ART.h };
  };
  cv.addEventListener('pointerdown', (e) => {
    if (!S.draw || !S.rec || app.readOnly) return;
    if (S.side !== side) return;
    e.preventDefault(); e.stopPropagation();
    cv.setPointerCapture?.(e.pointerId);
    const card = cards()[S.index]; if (!card) return;
    const layers = artOf(card, side);
    S.undos[side] = S.undos[side] || [];
    S.undos[side].push(JSON.stringify(layers));
    if (S.undos[side].length > 40) S.undos[side].shift();
    const p = pos(e);
    S.drawing = { type: 'stroke', id: uid('stk'), color: S.color, width: S.width, points: [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10] };
    layers.push(S.drawing);
    rememberColor(S.color);
    paintArt();
    markCardDirty();
  });
  cv.addEventListener('pointermove', (e) => {
    if (!S.drawing || S.side !== side) return;
    const p = pos(e);
    const pts = S.drawing.points;
    if (Math.hypot(p.x - pts[pts.length - 2], p.y - pts[pts.length - 1]) >= 1.5) {
      pts.push(Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10);
      paintArt();
    }
  });
  cv.addEventListener('pointerup', () => { S.drawing = null; paintArt(); });
  cv.addEventListener('pointercancel', () => { S.drawing = null; });
}

function markCardDirty() {
  if (!S.rec || app.readOnly) return;
  S.rec.obj.editedAt = nowISO();
  markDirty('flashcards-art');
  refreshDeckTitle(S.rec);
}

function undoArt() {
  const side = S.side;
  const card = cards()[S.index]; if (!card) return;
  const stack = S.undos[side];
  if (!stack?.length) return;
  card[side === 'back' ? 'backLayers' : 'frontLayers'] = JSON.parse(stack.pop());
  paintArt();
  markCardDirty();
}

function paintArt() {
  const card = cards()[S.index];
  const paint = () => {
    for (const [id, side] of [['fcFrontArt', 'front'], ['fcBackArt', 'back']]) {
      const cv = $(id); if (!cv) continue;
      const g = cv.getContext('2d');
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.clearRect(0, 0, cv.width, cv.height);
      if (!card) continue;
      renderBoard(cv, artData(card, side), () => paintArt());
    }
  };
  const layers = card ? [...(card.frontLayers || []), ...(card.backLayers || [])] : [];
  bakeWhenFontsReady(fontsUsedInLayers(layers), paint);
}

export function addStroke(side, points, opts = {}) {
  const card = cards()[S.index]; if (!card) return null;
  const layers = artOf(card, side || S.side);
  const l = { type: 'stroke', id: uid('stk'), color: opts.color || S.color, width: opts.width ?? S.width, points: points.slice() };
  layers.push(l);
  rememberColor(l.color);
  paintArt();
  markCardDirty();
  return l;
}

export function setCardColor(c) { applyCardColor(c); return S.color; }

export function cardArt(side) {
  const card = cards()[S.index];
  return card ? artOf(card, side || S.side).map((l) => ({ ...l, points: l.points ? l.points.slice() : undefined })) : [];
}

function typing(e) {
  const tag = e.target?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || e.target?.isContentEditable;
}

function onKey(e) {
  if (!S.rec) return;
  // Always keep these from reaching the walk/player handlers.
  e.stopPropagation();
  if (e.key === 'Escape') { e.preventDefault(); closeFlashcards(); return; }
  if (typing(e)) return;
  if (e.key === 'ArrowLeft') { e.preventDefault(); prevCard(); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); nextCard(); }
  else if (e.key === ' ' || e.key === 'f' || e.key === 'F') { e.preventDefault(); flipCard(); }
}

export function openFlashcards(rec) {
  if (!rec || rec.obj.type !== 'flashcards') return;
  S.rec = rec; S.index = 0; S.side = 'front'; S.flipping = false; S.draw = false; S.undos = { front: [], back: [] };
  app.mode = 'flashcards';
  document.exitPointerLock?.();
  show('flashcards');
  setDrawMode(false);
  $('flashcards').tabIndex = -1;
  render(true);
  $('flashcards').focus({ preventScroll: true });
}

export function closeFlashcards() {
  if (!S.rec) return;
  commitCurrent();
  S.rec = null; S.index = 0; S.side = 'front'; S.flipping = false; S.draw = false;
  show('flashcards', false); setDrawMode(false);
  
  app.mode = 'walk';
  app._tipFor = null;
  app.ui.resumeWalk();
}

function cards() { return S.rec?.obj.data.cards || []; }

function commitSide(side, value) {
  if (!S.rec || app.readOnly) return;
  const c = cards()[S.index]; if (!c) return;
  if (c[side] === value) return;
  c[side] = value;
  S.rec.obj.editedAt = nowISO();
  markDirty('flashcards');
}

function commitCurrent() {
  if (!S.rec || app.readOnly) return;
  const c = cards()[S.index]; if (!c) return;
  c.front = $('fcFront').value;
  c.back = $('fcBack').value;
}

function render(immediate = false) {
  const rec = S.rec; if (!rec) return;
  const list = cards();
  const ro = app.readOnly;
  $('fcTitle').value = rec.obj.title;
  $('fcTitle').readOnly = ro;
  $('fcNew').disabled = ro;
  $('fcDelete').disabled = ro || list.length === 0;
  $('fcShuffle').disabled = ro || list.length < 2;
  const card = list[S.index];
  $('fcCounter').textContent = list.length ? `${S.index + 1} / ${list.length}` : '0 / 0';
  $('fcFront').value = card?.front ?? '';
  $('fcBack').value = card?.back ?? '';
  $('fcFront').readOnly = ro || !card;
  $('fcBack').readOnly = ro || !card;
  $('fcEmpty').classList.toggle('hidden', list.length > 0);
  $('fcFlip').classList.toggle('hidden', list.length === 0);
  $('fcFlipBtn').disabled = list.length === 0;
  $('fcPrev').disabled = list.length === 0;
  $('fcNext').disabled = list.length === 0;
  const flip = $('fcFlip');
  if (immediate) flip.classList.add('noanim');
  flip.classList.toggle('back', S.side === 'back');
  if (immediate) { flip.offsetHeight; flip.classList.remove('noanim'); }
  $('fcMeta').textContent = `Edited ${fmtDate(rec.obj.editedAt)}`;
  $('fcSideTag').textContent = S.side === 'back' ? 'Back' : 'Front';
  paintArt();
}

export function flipCard() {
  if (!S.rec || !cards().length || S.flipping) return;
  const from = document.activeElement;
  const wasEditing = from === $('fcFront') || from === $('fcBack');
  S.flipping = true;
  S.side = S.side === 'front' ? 'back' : 'front';
  $('fcFlip').classList.toggle('back', S.side === 'back');
  $('fcSideTag').textContent = S.side === 'back' ? 'Back' : 'Front';
  const vis = S.side === 'back' ? $('fcBack') : $('fcFront');
  if (wasEditing && vis && !app.readOnly) vis.focus();
  const done = () => { S.flipping = false; $('fcFlip').removeEventListener('transitionend', done); };
  $('fcFlip').addEventListener('transitionend', done);
  setTimeout(done, 500);
}

export function gotoCard(i, { keepSide = false } = {}) {
  const list = cards(); if (!list.length) { S.index = 0; S.side = 'front'; render(true); return; }
  commitCurrent();
  S.index = ((i % list.length) + list.length) % list.length;
  if (!keepSide) S.side = 'front';
  render(true);
}

export function nextCard() { if (cards().length) gotoCard(S.index + 1); }
export function prevCard() { if (cards().length) gotoCard(S.index - 1); }

export function addCard(front = '', back = '') {
  if (!S.rec || !canEdit(toast)) return null;
  commitCurrent();
  const card = emptyCard();
  card.front = front; card.back = back;
  S.rec.obj.data.cards.push(card);
  S.rec.obj.editedAt = nowISO();
  markDirty('flashcards');
  S.index = S.rec.obj.data.cards.length - 1;
  S.side = 'front';
  render(true);
  $('fcFront').focus();
  return card;
}

export function setCurrentText(front, back) {
  if (!S.rec || !canEdit(toast)) return;
  const c = cards()[S.index]; if (!c) return;
  c.front = front; c.back = back;
  S.rec.obj.editedAt = nowISO();
  markDirty('flashcards');
  render(true);
}

export function deleteCurrentCard() {
  if (!S.rec || !canEdit(toast)) return;
  commitCurrent();
  const list = cards();
  const i = S.index;
  const card = list[i]; if (!card) return;
  const removed = list.splice(i, 1)[0];
  const snap = { index: i, card: deepClone(removed) };
  S.index = Math.min(i, Math.max(0, list.length - 1));
  S.side = 'front';
  S.rec.obj.editedAt = nowISO();
  markDirty('flashcards');
  render(true);
  toast('Deleted card', {
    action: 'Undo',
    onAction: () => {
      if (!S.rec) return;
      const at = Math.min(snap.index, S.rec.obj.data.cards.length);
      S.rec.obj.data.cards.splice(at, 0, snap.card);
      S.index = at; S.side = 'front';
      S.rec.obj.editedAt = nowISO();
      markDirty('flashcards-undo');
      render(true);
      toast('Card restored');
    },
  });
}

export function shuffleDeck() {
  if (!S.rec || !canEdit(toast) || cards().length < 2) return;
  commitCurrent();
  const list = S.rec.obj.data.cards;
  const curId = list[S.index]?.id;
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  S.index = Math.max(0, list.findIndex((c) => c.id === curId));
  S.side = 'front';
  S.rec.obj.editedAt = nowISO();
  markDirty('flashcards');
  render(true);
  toast('Shuffled');
}

export { S as flashcardsInternal };
