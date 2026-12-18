// 猜单双音效:Web Audio 合成 + 两段进账采样(沿用刮刮乐那两段,「钱到账」听起来是同一回事)。
// 规矩:玩家第一次交互(`unlock`)之前一声都不出;静音状态存 localStorage(读写都可能抛,全部兜住)。

import { ASSET } from './chohanView';

const MUTE_KEY = 'chohan_muted';
const MASTER_VOL = 0.48;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let unlocked = false;
let muted = readMuted();
let cashBuf: AudioBuffer | null = null;
let coinBuf: AudioBuffer | null = null;
let cashLoading = false;
let coinLoading = false;
let rattleTimer: ReturnType<typeof setInterval> | null = null;
let rattleSrc: AudioBufferSourceNode | null = null;
let rattleGain: GainNode | null = null;
let bound = false;

function readMuted(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

type AudioCtor = typeof AudioContext;

function ensureCtx(): AudioContext | null {
  if (!ctx) {
    const w = window as Window & { webkitAudioContext?: AudioCtor };
    const AC: AudioCtor | undefined = window.AudioContext ?? w.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : MASTER_VOL;
    master.connect(ctx.destination);
  }
  loadSamples();
  return ctx;
}

function decodeInto(url: string, assign: (b: AudioBuffer) => void) {
  const c = ctx;
  if (!c) return;
  fetch(url)
    .then((r) => r.arrayBuffer())
    .then((b) => c.decodeAudioData(b))
    .then(assign)
    .catch(() => undefined);
}

function loadSamples() {
  if (!ctx) return;
  if (!cashBuf && !cashLoading) {
    cashLoading = true;
    decodeInto(ASSET.sfxCash, (b) => { cashBuf = b; });
  }
  if (!coinBuf && !coinLoading) {
    coinLoading = true;
    decodeInto(ASSET.sfxCoin, (b) => { coinBuf = b; });
  }
}

function playBuffer(buf: AudioBuffer | null, vol: number, rate: number) {
  if (muted || !buf) return;
  const c = ensureCtx();
  if (!c || !master) return;
  const src = c.createBufferSource();
  src.buffer = buf;
  src.playbackRate.value = rate;
  const g = c.createGain();
  g.gain.value = vol;
  src.connect(g);
  g.connect(master);
  try {
    src.start(c.currentTime);
  } catch {
    // 上下文已关闭:这一声不出即可
  }
}

export function cash(strength = 0.5) {
  if (!unlocked) return;
  const s = Math.min(Math.max(strength, 0), 1);
  playBuffer(cashBuf, 0.34 + s * 0.3, 1.06 - s * 0.14);
}

export function coinTick(i = 0) {
  if (!unlocked) return;
  playBuffer(coinBuf, 0.2, 1.06 + Math.min(i, 12) * 0.035 + Math.random() * 0.06);
}

function onVisibility() {
  if (!ctx) return;
  try {
    if (document.hidden) void ctx.suspend();
    else if (unlocked && !muted) void ctx.resume();
  } catch {
    // 切后台时的挂起失败不影响游戏
  }
}

export function unlock() {
  const c = ensureCtx();
  if (c && c.state === 'suspended') c.resume().catch(() => undefined);
  unlocked = true;
  if (!bound && typeof document !== 'undefined') {
    bound = true;
    document.addEventListener('visibilitychange', onVisibility);
  }
}

export function isMuted() {
  return muted;
}

export function setMuted(v: boolean) {
  muted = v;
  try {
    window.localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    // 无痕模式等:只是记不住,本次仍生效
  }
  if (master) master.gain.value = muted ? 0 : MASTER_VOL;
  if (muted) rattleStop();
  return muted;
}

export function toggleMuted() {
  return setMuted(!muted);
}

/** 离场:关上下文、摘监听,下次进来重新建。 */
export function stopAll() {
  unlocked = false;
  rattleStop();
  if (ctx) {
    ctx.close().catch(() => undefined);
    ctx = null;
    master = null;
  }
  cashBuf = null;
  coinBuf = null;
  cashLoading = false;
  coinLoading = false;
  if (bound && typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onVisibility);
    bound = false;
  }
}

interface ToneOpts { freq?: number; dur?: number; type?: OscillatorType; vol?: number; delay?: number; slide?: number }

function tone({ freq = 440, dur = 0.12, type = 'sine', vol = 0.4, delay = 0, slide = 0 }: ToneOpts) {
  const c = ensureCtx();
  if (!c || !master || muted) return;
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(50, freq + slide), t0 + dur);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.005);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(g);
  g.connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

const SCALE = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1318.5, 1567.98];

function pluck(freq: number, { delay = 0, vol = 0.35, dur = 0.2 }: { delay?: number; vol?: number; dur?: number } = {}) {
  tone({ freq, dur, type: 'sine', vol, delay });
  tone({ freq: freq * 2, dur: dur * 0.6, type: 'triangle', vol: vol * 0.22, delay });
}

export function click() {
  if (!unlocked) return;
  tone({ freq: 680, dur: 0.05, type: 'triangle', vol: 0.22 });
}

/** 盖盅:一声闷木响 */
export function cupDown() {
  if (!unlocked) return;
  tone({ freq: 140, dur: 0.16, type: 'sine', vol: 0.28, slide: -40 });
  tone({ freq: 90, dur: 0.2, type: 'triangle', vol: 0.18 });
}

/** 揭盅:空气感上扬 + 骰子落席 */
export function cupUp() {
  if (!unlocked) return;
  tone({ freq: 420, dur: 0.18, type: 'sine', vol: 0.16, slide: 180 });
  tone({ freq: 220, dur: 0.08, type: 'square', vol: 0.08, delay: 0.12 });
  tone({ freq: 180, dur: 0.07, type: 'square', vol: 0.07, delay: 0.18 });
}

/** 摇盅:循环噪音 + 不规则木粒声。必须与 `rattleStop` 成对调用。 */
export function rattleStart() {
  if (!unlocked || muted) return;
  rattleStop();
  const c = ensureCtx();
  if (!c || !master) return;

  const len = Math.floor(c.sampleRate * 0.4);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;

  const src = c.createBufferSource();
  src.buffer = buf;
  src.loop = true;
  const filter = c.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 1400;
  filter.Q.value = 1.1;
  const g = c.createGain();
  g.gain.value = 0.07;
  src.connect(filter);
  filter.connect(g);
  g.connect(master);
  try {
    src.start();
  } catch {
    return;
  }
  rattleSrc = src;
  rattleGain = g;

  const clack = () => {
    if (muted) return;
    tone({ freq: 160 + Math.random() * 420, dur: 0.045, type: 'square', vol: 0.05 + Math.random() * 0.05, slide: 40 });
  };
  clack();
  rattleTimer = setInterval(clack, 70);
}

export function rattleStop() {
  if (rattleTimer) {
    clearInterval(rattleTimer);
    rattleTimer = null;
  }
  if (rattleGain && ctx) {
    try {
      rattleGain.gain.setTargetAtTime(0, ctx.currentTime, 0.04);
    } catch {
      // 上下文已关:下面直接停源
    }
  }
  if (rattleSrc) {
    const src = rattleSrc;
    rattleSrc = null;
    rattleGain = null;
    setTimeout(() => {
      try {
        src.stop();
      } catch {
        // 已经停过
      }
    }, 80);
  }
}

export function miss() {
  if (!unlocked) return;
  tone({ freq: 240, dur: 0.18, type: 'triangle', vol: 0.18, slide: -80 });
}

export function win() {
  if (!unlocked) return;
  pluck(SCALE[4], { vol: 0.4 });
  pluck(SCALE[6], { delay: 0.08, vol: 0.4 });
}

export function bigWin() {
  if (!unlocked) return;
  [0, 2, 4, 5, 7].forEach((s, i) => pluck(SCALE[s], { delay: i * 0.12, vol: 0.42, dur: 0.36 }));
}
