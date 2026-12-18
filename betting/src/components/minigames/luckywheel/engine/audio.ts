// 《幸运转盘》音效 —— 除两段进账采样外全部 Web Audio 合成。
// 规矩照原工程:必须 unlock(浏览器只认用户手势)、切后台静音、静音开关落 localStorage、
// 所有调用都容错(音频挂了绝不能把抽奖流程带崩)。
// 指针「哒哒」由渲染层每跨过一个扇区调一次 tick —— 定时器版本在减速段会和画面对不上。

const CASH_URL = '/minigames-assets/luckywheel/lw-cash.wav';
const COIN_URL = '/minigames-assets/luckywheel/lw-coin.wav';
const MUTE_KEY = 'luckywheel_muted';

type AudioCtor = typeof AudioContext;

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let unlocked = false;
let muted = readMuted();
let cashBuf: AudioBuffer | null = null;
let coinBuf: AudioBuffer | null = null;
let cashLoading = false;
let coinLoading = false;
let bound = false;

function readMuted(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

function ensureCtx(): AudioContext | null {
  if (!ctx) {
    const w = window as Window & { webkitAudioContext?: AudioCtor };
    const AC: AudioCtor | undefined = window.AudioContext ?? w.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.45;
    master.connect(ctx.destination);
  }
  loadSamples();
  return ctx;
}

function loadSamples() {
  if (!ctx) return;
  if (!cashBuf && !cashLoading) {
    cashLoading = true;
    decodeInto(CASH_URL, (b) => { cashBuf = b; });
  }
  if (!coinBuf && !coinLoading) {
    coinLoading = true;
    decodeInto(COIN_URL, (b) => { coinBuf = b; });
  }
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
    // 个别浏览器在上下文刚恢复时会拒绝 start,丢掉这一声即可
  }
}

/** 派彩飞行开始时那一声「哗啦」。strength 0~1 由金额决定。 */
export function cash(strength: number) {
  if (!unlocked) return;
  const s = Math.min(Math.max(strength, 0), 1);
  playBuffer(cashBuf, 0.34 + s * 0.3, 1.06 - s * 0.14);
}

/** 单片落袋:音高逐片抬一点,叠成连续的叮当串。 */
export function coinTick(i: number) {
  if (!unlocked) return;
  playBuffer(coinBuf, 0.2, 1.06 + Math.min(i, 12) * 0.035 + (i % 3) * 0.02);
}

function onVisibility() {
  if (!ctx) return;
  try {
    if (document.hidden) void ctx.suspend();
    else if (unlocked && !muted) void ctx.resume();
  } catch {
    // 上下文已关闭时 suspend/resume 会抛,忽略
  }
}

export function unlock() {
  const c = ensureCtx();
  if (c && c.state === 'suspended') c.resume().catch(() => undefined);
  unlocked = true;
  if (!bound) {
    bound = true;
    document.addEventListener('visibilitychange', onVisibility);
  }
}

export function isMuted(): boolean {
  return muted;
}

export function setMuted(v: boolean): boolean {
  muted = v;
  try {
    window.localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    // 隐私模式等场景写不进去:本次会话内仍然生效
  }
  if (master) master.gain.value = muted ? 0 : 0.45;
  return muted;
}

/** 离开游戏页时调用:关掉上下文、摘掉监听,下次进来重新解锁。 */
export function stopAll() {
  unlocked = false;
  if (ctx) {
    void ctx.close().catch(() => undefined);
    ctx = null;
    master = null;
  }
  cashBuf = null;
  coinBuf = null;
  cashLoading = false;
  coinLoading = false;
  if (bound) {
    document.removeEventListener('visibilitychange', onVisibility);
    bound = false;
  }
}

interface ToneOpts { freq: number; dur: number; type: OscillatorType; vol: number; delay?: number }

function tone({ freq, dur, type, vol, delay = 0 }: ToneOpts) {
  const c = ensureCtx();
  if (!c || !master || muted) return;
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(vol, t0 + 0.005);
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
  osc.connect(g);
  g.connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

const SCALE = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1318.5, 1567.98];

function pluck(freq: number, delay = 0, vol = 0.35, dur = 0.2) {
  tone({ freq, dur, type: 'sine', vol, delay });
  tone({ freq: freq * 2, dur: dur * 0.6, type: 'triangle', vol: vol * 0.22, delay });
}

export function click() {
  if (!unlocked) return;
  tone({ freq: 680, dur: 0.05, type: 'triangle', vol: 0.22 });
}

/** 指针跨过一个扇区。speed 是 0~1 的归一化转速,越慢音调越低 —— 减速感主要靠它。 */
export function tick(speed: number) {
  if (!unlocked || muted) return;
  const s = Math.min(Math.max(speed, 0), 1);
  tone({ freq: 1400 + s * 900, dur: 0.028 + (1 - s) * 0.02, type: 'square', vol: 0.06 + s * 0.06 });
}

export type PrizeRank = 'small' | 'mid' | 'big' | 'grand';

export function win(rank: PrizeRank) {
  if (!unlocked) return;
  if (rank === 'grand') {
    [0, 2, 4, 5, 6, 7, 6, 5].forEach((s, i) => pluck(SCALE[s], i * 0.12, 0.42, 0.4));
  } else if (rank === 'big') {
    [2, 4, 6, 7].forEach((s, i) => pluck(SCALE[s], i * 0.09, 0.4));
  } else if (rank === 'mid') {
    pluck(SCALE[3], 0, 0.36);
    pluck(SCALE[5], 0.08, 0.36);
  } else {
    pluck(SCALE[4], 0, 0.3, 0.16);
  }
}

/** 连抽结算面板弹出。 */
export function settle() {
  if (!unlocked) return;
  [0, 3, 5].forEach((s, i) => pluck(SCALE[s], i * 0.07, 0.32));
}
