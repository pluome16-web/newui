// Synthesized sound effects via Web Audio — no audio assets needed.
// Safe to import anywhere; all calls no-op on the server or when muted.

let ctx: AudioContext | null = null;
const MUTE_KEY = 'bs_muted';

function audio(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (isMuted()) return null;
  try {
    if (!ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

export function isMuted(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(MUTE_KEY) === '1';
}

export function setMuted(m: boolean) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(MUTE_KEY, m ? '1' : '0');
}

function tone(freq: number, durMs: number, type: OscillatorType = 'sine', gain = 0.08, delayMs = 0) {
  const ac = audio();
  if (!ac) return;
  const t0 = ac.currentTime + delayMs / 1000;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  g.gain.setValueAtTime(0, t0);
  g.gain.linearRampToValueAtTime(gain, t0 + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + durMs / 1000);
  osc.connect(g);
  g.connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + durMs / 1000 + 0.02);
}

export const sfx = {
  click: () => tone(420, 60, 'triangle', 0.05),
  bet: () => tone(300, 90, 'sine', 0.06),
  // Cheerful ascending arpeggio.
  win: () => {
    tone(523, 120, 'triangle', 0.09, 0);
    tone(659, 120, 'triangle', 0.09, 90);
    tone(784, 200, 'triangle', 0.09, 180);
  },
  // Short descending blip.
  lose: () => {
    tone(220, 160, 'sawtooth', 0.05, 0);
    tone(160, 200, 'sawtooth', 0.05, 120);
  },
  tick: () => tone(880, 25, 'square', 0.03),
};
