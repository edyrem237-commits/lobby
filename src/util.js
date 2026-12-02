// Small shared helpers: ids, dates, clamps, and the length math parser used by build-mode inputs.

export function uid(prefix = 'obj') {
  const r = Math.random().toString(36).slice(2, 10);
  const t = Date.now().toString(36).slice(-4);
  return `${prefix}_${t}${r}`;
}

export const nowISO = () => new Date().toISOString();

export function fmtDate(iso) {
  if (!iso) return 'never';
  const d = new Date(iso);
  if (isNaN(d)) return String(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function localDateStamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const deepClone = (o) => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));

export function fmtBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function escapeHTML(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function debounce(fn, ms) {
  let t = null;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => { t = null; fn(...a); }, ms); };
  d.flush = (...a) => { if (t) { clearTimeout(t); t = null; fn(...a); } };
  return d;
}

// ---- Length math: "1.22m / 2", "50cm + 3in", "2ft 6in", "(1.2 + 0.4) * 2". Result in meters. ----
const UNITS = {
  m: 1, meter: 1, meters: 1, metre: 1, metres: 1,
  cm: 0.01, mm: 0.001, km: 1000,
  in: 0.0254, inch: 0.0254, inches: 0.0254, '"': 0.0254,
  ft: 0.3048, foot: 0.3048, feet: 0.3048, "'": 0.3048,
};

function tokenize(src) {
  const out = [];
  let i = 0;
  const s = String(src).trim().toLowerCase();
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      let j = i; while (j < s.length && /[0-9.]/.test(s[j])) j++;
      const num = Number(s.slice(i, j));
      if (!isFinite(num)) throw new Error(`Bad number "${s.slice(i, j)}"`);
      out.push({ t: 'num', v: num }); i = j; continue;
    }
    if (/[a-z]/.test(c)) {
      let j = i; while (j < s.length && /[a-z]/.test(s[j])) j++;
      const u = s.slice(i, j);
      if (!(u in UNITS)) throw new Error(`Unknown unit "${u}"`);
      out.push({ t: 'unit', v: UNITS[u] }); i = j; continue;
    }
    if (c === '"' || c === "'") { out.push({ t: 'unit', v: UNITS[c] }); i++; continue; }
    if ('+-*/()'.includes(c)) { out.push({ t: c }); i++; continue; }
    if (c === '×' || c === 'x') { out.push({ t: '*' }); i++; continue; }
    throw new Error(`Unexpected "${c}"`);
  }
  return out;
}

export function parseLength(src, defaultUnit = 1) {
  const toks = tokenize(src);
  if (!toks.length) throw new Error('Empty');
  let p = 0;
  const peek = () => toks[p];
  function factor() {
    const tk = toks[p];
    if (!tk) throw new Error('Unexpected end');
    if (tk.t === '-') { p++; return { v: -factor().v, unit: true }; }
    if (tk.t === '+') { p++; return factor(); }
    if (tk.t === 'num') {
      p++;
      if (peek() && peek().t === 'unit') { const u = toks[p++].v; return { v: tk.v * u, unit: true }; }
      return { v: tk.v, unit: false };
    }
    if (tk.t === '(') {
      p++; const r = expr();
      if (!peek() || peek().t !== ')') throw new Error('Missing )');
      p++;
      if (peek() && peek().t === 'unit') { const u = toks[p++].v; return { v: r.v * u, unit: true }; }
      return r;
    }
    throw new Error('Unexpected token');
  }
  function term() {
    let a = factor();
    for (;;) {
      const tk = peek();
      if (tk && (tk.t === '*' || tk.t === '/')) {
        p++; const b = factor();
        if (tk.t === '/' && b.v === 0) throw new Error('Divide by zero');
        a = { v: tk.t === '*' ? a.v * b.v : a.v / b.v, unit: a.unit || b.unit };
      } else if (tk && tk.t === 'num' && a.unit) {
        // implicit add: "2ft 6in"
        const b = factor(); a = { v: a.v + (b.unit ? b.v : b.v * defaultUnit), unit: true };
      } else return a;
    }
  }
  function expr() {
    let a = term();
    const norm = (x) => (x.unit ? x.v : x.v * defaultUnit);
    let out = { v: norm(a), unit: true };
    while (peek() && (peek().t === '+' || peek().t === '-')) {
      const op = toks[p++].t; const b = term();
      out = { v: op === '+' ? out.v + norm(b) : out.v - norm(b), unit: true };
    }
    // single factor without unit: apply default unit once
    return out;
  }
  const r = expr();
  if (p < toks.length) throw new Error('Unexpected input');
  if (!isFinite(r.v)) throw new Error('Not a number');
  return r.v;
}

// Plain text from a Tiptap/ProseMirror JSON doc (used for search and tooltips).
export function docToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text || '';
  const inner = (node.content || []).map(docToText).join(node.type === 'doc' || node.type?.endsWith('List') ? '\n' : '');
  return ['paragraph', 'heading', 'listItem', 'blockquote', 'codeBlock'].includes(node.type) ? inner + '\n' : inner;
}

export function textToDoc(text) {
  return {
    type: 'doc',
    content: String(text).split('\n').map((line) => (line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' })),
  };
}
