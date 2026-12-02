export const $ = (id) => document.getElementById(id);
export const show = (id, v = true) => $(id).classList.toggle('hidden', !v);
export const isShown = (id) => !$(id).classList.contains('hidden');

export function toast(msg, opts = {}) {
  const el = document.createElement('div');
  el.className = 'toast ' + (opts.kind || '');
  const span = document.createElement('span'); span.textContent = msg; el.appendChild(span);
  let done = false;
  const close = () => { if (done) return; done = true; el.remove(); opts.onClose?.(); };
  if (opts.action) {
    const b = document.createElement('button'); b.className = 'primary'; b.textContent = opts.action;
    b.onclick = (e) => { e.stopPropagation(); if (!done) { done = true; el.remove(); opts.onAction?.(); } };
    el.appendChild(b);
  }
  $('toasts').appendChild(el);
  setTimeout(close, opts.ms || (opts.action ? 6000 : 3200));
  return { el, close };
}

export function fadeJump(fn) {
  const f = $('fade');
  f.classList.add('on');
  return new Promise((res) => setTimeout(() => { fn(); requestAnimationFrame(() => { f.classList.remove('on'); res(); }); }, 170));
}

/** Small prompt overlay for renaming. Returns Promise<string|null>. */
export function promptText(title, value) {
  return new Promise((res) => {
    const box = $('renameBox'), inp = $('renameInput');
    box.querySelector('h3').textContent = title;
    inp.value = value || ''; show('renameBox');
    setTimeout(() => { inp.focus(); inp.select(); }, 0);
    const finish = (v) => { show('renameBox', false); inp.onkeydown = null; $('renameOk').onclick = null; box.querySelector('[data-close]').onclick = null; res(v); };
    $('renameOk').onclick = () => finish(inp.value.trim() || null);
    box.querySelector('[data-close]').onclick = () => finish(null);
    inp.onkeydown = (e) => { e.stopPropagation(); if (e.key === 'Enter') finish(inp.value.trim() || null); if (e.key === 'Escape') finish(null); };
  });
}
