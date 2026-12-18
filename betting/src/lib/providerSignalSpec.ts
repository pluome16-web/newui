/**
 * 游戏供应商**信号计数**的中性形状(纯函数、无 IO、无 `server-only`,单测直接喂数据跑)。
 *
 * 2026-09-15,战役「三方游戏修复」T01 · 裁决 D-258 ⑥。
 *
 * ── 为什么有这一层 ────────────────────────────────────────────────────────
 * 同一个形状现在有三类:「游戏方未实现动词」(`providerUnsupportedSpec`)· 「回调被拒」
 * (`providerInboundRejectSpec`)· 「契约偏离」(`providerContractDeviationSpec`)。
 * 三者都是「按某个键累计次数 → 24 小时窗口内出现过就标黄、窗口滑过自己变绿 → 按键节流告警」。
 * T01 第一轮登记的收敛条件是「出现第三类同形计数时提成中性模块」,契约偏离一出现条件就触发了。
 *
 * **共用的(只许有一份)**:计数怎么累加 · 怎么从 `SystemState` 读回 · 窗口怎么判黄 · 说明列的句式骨架。
 * **各自保留的**:存储键 · 计数键(动词 / 拒绝原因 / 偏离原因)· 标签词 · 处置文案 · 告警标题与正文 ·
 * 出现在哪个视图。三类的处置完全不同,混成一行会让一行说谎,所以页面上仍是三行。
 */

import { fmtAgo, type CronStatus } from './cronSpec';

/** 一家供应商某一类信号的累计状态。`byVerb` 的键是这一类自己的计数键(历史字段名沿用,不改存量)。 */
export interface SignalCountState {
  /** 历史累计(**永不清零** —— 窗口只管标不标黄,不管记不记得)。 */
  total: number;
  byVerb: Record<string, number>;
  /** 最近一次的时刻(ISO)。**标黄只看它**。 */
  lastAt: string | null;
  lastVerb: string | null;
}

export const EMPTY_SIGNAL_COUNT: SignalCountState = { total: 0, byVerb: {}, lastAt: null, lastVerb: null };

/** 记一次之后的新状态。`total` 与 `byVerb` 只增不减。 */
export function applySignalCount(prev: SignalCountState | null, key: string, now: Date): SignalCountState {
  const base = prev ?? EMPTY_SIGNAL_COUNT;
  return {
    total: base.total + 1,
    byVerb: { ...base.byVerb, [key]: (base.byVerb[key] ?? 0) + 1 },
    lastAt: now.toISOString(),
    lastVerb: key,
  };
}

/** 从 `SystemState.value` 读回;读不出来 = 从来没发生过(不是「坏了」—— 坏了会被误报成黄灯)。 */
export function parseSignalCountState(value: string | null | undefined): SignalCountState | null {
  if (!value) return null;
  try {
    const v = JSON.parse(value) as Partial<SignalCountState>;
    if (!v || typeof v !== 'object' || typeof v.total !== 'number') return null;
    const byVerb: Record<string, number> = {};
    if (v.byVerb && typeof v.byVerb === 'object') {
      for (const [k, n] of Object.entries(v.byVerb)) if (typeof n === 'number') byVerb[k] = n;
    }
    return {
      total: v.total,
      byVerb,
      lastAt: typeof v.lastAt === 'string' && v.lastAt ? v.lastAt : null,
      lastVerb: typeof v.lastVerb === 'string' && v.lastVerb ? v.lastVerb : null,
    };
  } catch {
    return null;
  }
}

export interface SignalVerdict {
  status: CronStatus;
  label: string;
  detail: string;
}

export interface WindowedSignalInput {
  byProvider: Record<string, SignalCountState | null>;
  now: number;
  windowMs: number;
  /** 这一行自带的两个标签词。**说明列以标签词开头**,颜色、标签、原因才连得成一句话。 */
  labels: { none: string; hit: string };
  /** 计数键 → 页面上的人话(没有映射就原样显示)。 */
  keyLabel?: (key: string) => string;
  /** 近窗口内出现过时,在各家明细之后接的那句处置(「 —— 」之后)。 */
  hitTail: string;
  /** 从来没出现过时,标签词之后那句话。 */
  neverText: string;
}

/**
 * 服务状况页那一行怎么说。两态,**没有第三态**:近窗口出现过 → 黄;没有 → 绿。
 * 「从来没有」与「有过但已经过去」都是绿的,但说明列要分得开 —— 运营的下一步不同。
 * **不出 `down` / `na`**:这几类都不是「某个进程停了」,套上那两档的词会让运营去找一个不存在的进程。
 */
export function windowedSignalVerdict(i: WindowedSignalInput): SignalVerdict {
  const entries = Object.entries(i.byProvider);
  const window = fmtAgo(i.windowMs);
  const nameOf = i.keyLabel ?? ((k: string) => k);
  const summary = (s: SignalCountState) => Object.entries(s.byVerb)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([k, n]) => `${nameOf(k)} ×${n}`)
    .join('、');
  const recent = entries.filter(([, s]) => s?.lastAt && i.now - Date.parse(s.lastAt) <= i.windowMs);
  if (recent.length > 0) {
    const parts = recent
      .map(([p, s]) => `${p}:${summary(s!)}(最近一次 ${fmtAgo(i.now - Date.parse(s!.lastAt!))}前)`)
      .join(' · ');
    return { status: 'warn', label: i.labels.hit, detail: `${i.labels.hit}:近 ${window}内 ${parts} —— ${i.hitTail}` };
  }
  const everSeen = entries.filter(([, s]) => s?.lastAt);
  if (everSeen.length === 0) {
    return { status: 'up', label: i.labels.none, detail: `${i.labels.none}:${i.neverText}` };
  }
  const last = everSeen
    .map(([p, s]) => ({ p, at: Date.parse(s!.lastAt!), total: s!.total }))
    .sort((a, b) => b.at - a.at)[0];
  return {
    status: 'up',
    label: i.labels.none,
    detail: `${i.labels.none}:近 ${window}内没有 —— 上一次是 ${fmtAgo(i.now - last.at)}前(${last.p},历史累计 ${last.total} 次);已经过去了,不用处理`,
  };
}
