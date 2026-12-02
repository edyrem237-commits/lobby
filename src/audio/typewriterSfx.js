/** Procedural mechanical typewriter SFX. Works with AudioContext or OfflineAudioContext. */

const noiseCache = new WeakMap();
const sfxLog = [];

function rngDefault() { return Math.random(); }

function noiseBuffer(ctx) {
  let buf = noiseCache.get(ctx);
  if (buf) return buf;
  const n = Math.ceil(ctx.sampleRate * 0.35);
  buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const d = buf.getChannelData(0);
  let x = 0xC0FFEE;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    d[i] = (x / 0xffffffff) * 2 - 1;
  }
  noiseCache.set(ctx, buf);
  return buf;
}

function envGain(ctx, dest, t, peak, attack, decay) {
  const g = ctx.createGain();
  const a = Math.max(0.0004, attack);
  const p = Math.max(0.00008, peak);
  g.gain.setValueAtTime(0.00008, t);
  g.gain.exponentialRampToValueAtTime(p, t + a);
  g.gain.exponentialRampToValueAtTime(0.00008, t + a + decay);
  g.connect(dest);
  return g;
}

function startNoise(ctx, dest, t, dur, { hp, lp, bp, q, peak, attack, decay }) {
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  src.loop = true;
  let node = src;
  if (hp) {
    const f = ctx.createBiquadFilter();
    f.type = 'highpass'; f.frequency.setValueAtTime(hp, t); f.Q.setValueAtTime(0.7, t);
    node.connect(f); node = f;
  }
  if (bp) {
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.setValueAtTime(bp, t); f.Q.setValueAtTime(q || 4, t);
    node.connect(f); node = f;
  }
  if (lp) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.setValueAtTime(lp, t); f.Q.setValueAtTime(0.7, t);
    node.connect(f); node = f;
  }
  const g = envGain(ctx, dest, t, peak, attack, decay);
  node.connect(g);
  src.start(t);
  src.stop(t + dur);
}

function startTone(ctx, dest, t, { type, freq, freqEnd, peak, attack, decay }) {
  const o = ctx.createOscillator();
  o.type = type || 'sine';
  o.frequency.setValueAtTime(freq, t);
  if (freqEnd && freqEnd !== freq) o.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), t + attack + decay);
  const g = envGain(ctx, dest, t, peak, attack, decay);
  o.connect(g);
  o.start(t);
  o.stop(t + attack + decay + 0.01);
}

/** Sharp typebar strike: 2–4 kHz noise tack + 150–250 Hz body thud + short metallic ring. */
function playTack(ctx, dest, t, rng) {
  const pitch = 0.90 + rng() * 0.20;
  const vol = 0.72 + rng() * 0.28;
  const decay = 0.032 + rng() * 0.026; // 32–58 ms
  const bp = (2200 + rng() * 1800) * pitch; // ~2–4 kHz
  const thud = (155 + rng() * 90) * pitch;
  const ring = (2500 + rng() * 1500) * pitch;
  startNoise(ctx, dest, t, decay + 0.03, {
    hp: 800, bp, q: 5.5 + rng() * 3.5, peak: 0.42 * vol, attack: 0.0012, decay,
  });
  startTone(ctx, dest, t, {
    type: 'sine', freq: thud, freqEnd: thud * 0.62, peak: 0.28 * vol, attack: 0.0018, decay: decay * 0.9,
  });
  startTone(ctx, dest, t, {
    type: 'triangle', freq: ring, freqEnd: ring * 0.88, peak: 0.09 * vol, attack: 0.0008, decay: decay * 1.15,
  });
  // faint higher partial for metal
  startTone(ctx, dest, t, {
    type: 'sine', freq: ring * 1.53, freqEnd: ring * 1.35, peak: 0.035 * vol, attack: 0.0008, decay: decay * 0.8,
  });
}

/** Softer key-down clack (mechanism, not the platen strike). */
function playClack(ctx, dest, t, rng) {
  const vol = 0.35 + rng() * 0.15;
  const decay = 0.018 + rng() * 0.012;
  startNoise(ctx, dest, t, decay + 0.02, {
    hp: 400, lp: 2200, bp: 900 + rng() * 500, q: 2.2, peak: 0.16 * vol, attack: 0.001, decay,
  });
  startTone(ctx, dest, t, {
    type: 'triangle', freq: 110 + rng() * 50, freqEnd: 70, peak: 0.08 * vol, attack: 0.0015, decay: decay * 1.1,
  });
}

/** Space-bar thunk: heavier, wider, no tack. */
function playSpace(ctx, dest, t, rng) {
  const vol = 0.7 + rng() * 0.2;
  const decay = 0.055 + rng() * 0.02;
  startTone(ctx, dest, t, {
    type: 'sine', freq: 78 + rng() * 40, freqEnd: 48, peak: 0.32 * vol, attack: 0.003, decay,
  });
  startNoise(ctx, dest, t, decay + 0.03, {
    hp: 120, lp: 1400, peak: 0.18 * vol, attack: 0.002, decay: decay * 0.85,
  });
}

/** Dry escapement ratchet tick on each carriage advance. */
function playRatchet(ctx, dest, t, rng, volScale = 1) {
  const vol = (0.28 + rng() * 0.12) * volScale;
  const decay = 0.014 + rng() * 0.01;
  startNoise(ctx, dest, t, decay + 0.015, {
    hp: 1000, bp: 1800 + rng() * 1400, q: 6 + rng() * 3, peak: 0.22 * vol, attack: 0.0007, decay,
  });
  startTone(ctx, dest, t, {
    type: 'square', freq: 1400 + rng() * 600, freqEnd: 900, peak: 0.03 * vol, attack: 0.0005, decay: decay * 0.7,
  });
}

/** Lever clunk + carriage zip / ratchet run. */
function playReturn(ctx, dest, t, rng) {
  const vol = 0.8 + rng() * 0.15;
  // lever clunk
  startTone(ctx, dest, t, {
    type: 'sine', freq: 95 + rng() * 35, freqEnd: 55, peak: 0.34 * vol, attack: 0.003, decay: 0.08,
  });
  startNoise(ctx, dest, t, 0.1, {
    hp: 80, lp: 900, peak: 0.22 * vol, attack: 0.002, decay: 0.07,
  });
  // zip: downward-swept noise as the carriage runs home
  const zipT = t + 0.045;
  const zipDur = 0.22 + rng() * 0.05;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuffer(ctx);
  src.loop = true;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass';
  bp.Q.setValueAtTime(3.2, zipT);
  bp.frequency.setValueAtTime(2400 + rng() * 400, zipT);
  bp.frequency.exponentialRampToValueAtTime(500 + rng() * 120, zipT + zipDur);
  const g = envGain(ctx, dest, zipT, 0.16 * vol, 0.012, zipDur);
  src.connect(bp); bp.connect(g);
  src.start(zipT);
  src.stop(zipT + zipDur + 0.02);
  // ratchet run
  const n = 10 + (rng() * 5 | 0);
  for (let i = 0; i < n; i++) {
    const ti = zipT + 0.01 + i * (0.016 + rng() * 0.005);
    playRatchet(ctx, dest, ti, rng, 0.55 * (1 - i / (n + 2)));
  }
  // end stop
  const end = t + 0.28 + rng() * 0.04;
  startTone(ctx, dest, end, {
    type: 'sine', freq: 120 + rng() * 30, freqEnd: 70, peak: 0.18 * vol, attack: 0.002, decay: 0.05,
  });
  startNoise(ctx, dest, end, 0.06, {
    hp: 200, lp: 1800, peak: 0.1 * vol, attack: 0.001, decay: 0.04,
  });
}

/** Bright margin bell: inharmonic metal bar. */
function playBell(ctx, dest, t, rng) {
  const vol = 0.65 + rng() * 0.2;
  const det = 0.985 + rng() * 0.03;
  const partials = [
    [2793 * det, 0.22, 0.55],
    [4189 * det, 0.11, 0.38],
    [2098 * det, 0.08, 0.42],
    [5580 * det, 0.04, 0.22],
  ];
  for (const [freq, peak, decay] of partials) {
    startTone(ctx, dest, t, {
      type: 'sine', freq, freqEnd: freq * 0.995, peak: peak * vol, attack: 0.0015, decay,
    });
  }
  startNoise(ctx, dest, t, 0.04, {
    hp: 2000, bp: 3200, q: 3, peak: 0.05 * vol, attack: 0.0008, decay: 0.025,
  });
}

const PLAY = {
  tack: playTack,
  clack: playClack,
  space: playSpace,
  ratchet: playRatchet,
  return: playReturn,
  bell: playBell,
};

let liveCtx = null;

export function unlockTypewriterAudio() {
  try {
    const AC = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext);
    if (!AC) return null;
    if (!liveCtx) liveCtx = new AC();
    if (liveCtx.state === 'suspended') liveCtx.resume();
    return liveCtx;
  } catch {
    return null;
  }
}

export function clearSfxLog() { sfxLog.length = 0; }
export function getSfxLog() { return sfxLog.map((e) => ({ ...e })); }

/**
 * Schedule a typewriter sound.
 * @param {'tack'|'clack'|'space'|'ratchet'|'return'|'bell'} kind
 * @param {{ ctx?: AudioContext, dest?: AudioNode, when?: number, enabled?: boolean, rng?: () => number, at?: string, barT?: number }} opts
 */
export function playSfx(kind, opts = {}) {
  if (opts.enabled === false) return false;
  const fn = PLAY[kind];
  if (!fn) return false;
  const ctx = opts.ctx || unlockTypewriterAudio();
  const when = opts.when != null ? opts.when : (ctx && typeof ctx.currentTime === 'number' ? ctx.currentTime : 0);
  sfxLog.push({ kind, when, at: opts.at || kind, barT: opts.barT });
  if (!ctx) return true;
  const dest = opts.dest || ctx.destination;
  const rng = opts.rng || rngDefault;
  try { fn(ctx, dest, when, rng); } catch { /* ignore */ }
  return true;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/** Schedule a ~6 s demo: 'Hello, World!' at a natural pace, return with bell, then fast typing. */
export function scheduleSfxDemo(ctx, t0 = 0.06, rng = mulberry32(0x7A0C1C)) {
  const dest = ctx.destination;
  const letter = (t) => {
    playClack(ctx, dest, t, rng);
    playTack(ctx, dest, t + 0.055, rng);
    playRatchet(ctx, dest, t + 0.058, rng);
  };
  const space = (t) => {
    playSpace(ctx, dest, t, rng);
    playRatchet(ctx, dest, t + 0.012, rng);
  };

  // Natural rhythm for "Hello, World!"
  const natural = [
    [0.00, 'H'], [0.17, 'e'], [0.33, 'l'], [0.46, 'l'], [0.63, 'o'],
    [0.88, ','], [1.10, ' '],
    [1.32, 'W'], [1.48, 'o'], [1.63, 'r'], [1.77, 'l'], [1.94, 'd'], [2.14, '!'],
  ];
  for (const [dt, ch] of natural) {
    if (ch === ' ') space(t0 + dt);
    else letter(t0 + dt);
  }
  // Return with bell (as if the line reached the margin)
  const ret = t0 + 2.42;
  playBell(ctx, dest, ret, rng);
  playReturn(ctx, dest, ret + 0.06, rng);

  // Fast overlapping burst
  const burst = 'Now is the time for all good men';
  let t = t0 + 3.15;
  for (const ch of burst) {
    if (ch === ' ') space(t);
    else letter(t);
    t += 0.048 + rng() * 0.012;
  }
}

export async function renderSfxDemoBuffer(duration = 6, sampleRate = 44100) {
  const Off = (typeof OfflineAudioContext !== 'undefined' && OfflineAudioContext)
    || (typeof window !== 'undefined' && (window.OfflineAudioContext || window.webkitOfflineAudioContext));
  if (!Off) throw new Error('OfflineAudioContext is not available');
  const ctx = new Off(1, Math.ceil(sampleRate * duration), sampleRate);
  scheduleSfxDemo(ctx, 0.06);
  return ctx.startRendering();
}

export function audioBufferToWav(buffer) {
  const ch = buffer.numberOfChannels;
  const rate = buffer.sampleRate;
  const len = buffer.length;
  const bytesPer = 2;
  const dataSize = len * ch * bytesPer;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);
  const writeStr = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, ch, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * ch * bytesPer, true);
  view.setUint16(32, ch * bytesPer, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  const channels = Array.from({ length: ch }, (_, i) => buffer.getChannelData(i));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < ch; c++) {
      const x = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true);
      o += 2;
    }
  }
  return out;
}

export async function renderSfxDemoWavBase64() {
  const buf = await renderSfxDemoBuffer();
  const wav = audioBufferToWav(buf);
  const bytes = new Uint8Array(wav);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return { base64: btoa(s), duration: buf.duration, sampleRate: buf.sampleRate, length: buf.length };
}

export const SFX_KINDS = Object.keys(PLAY);
