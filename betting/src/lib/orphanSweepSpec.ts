// cryptogame 孤儿注自动退款的**扫描进度簿记**(纯函数、无 IO)。战役「三方游戏修复」T02,盘点 #12 · 裁决 D-245。
//
// ── 它补的是哪个洞 ────────────────────────────────────────────────────────────
// 原来每轮取 48 小时窗口里 200 笔 BET、**不排序**,已判「对方已知」的注不留任何记号。
// 输掉的注永远不会有派彩行指回它,于是这些注每一轮都会被重新选中 —— 窗口里超过 200 笔之后,
// 真孤儿可能永远排不进来:被扣的钱不退,服务状况页恒绿。
//
// ── 现在的做法(不改 schema,状态进 `SystemState`)────────────────────────────
// ① 候选按 (createdAt, id) 升序,从**处理水位**之后取;
// ② 一笔注**有了结论**(有回指 / 对方 refundable=false / 已退款)→ 水位推过它;
// ③ **查不到结论**(对方终态接口报错、退款事务失败)→ 进**重试名单**,水位照样推过它
//    (它被名单记着,不会丢);下一轮先重试名单里的,有结论就出名单;
// ④ **整本账的问题**(对方没返回纪元 / 纪元变了)或名单满了 → 水位停在它前面,不再往后推。
//    停着的代价是后面的注暂时排不到,但它们不会被跳过(每一种停法都有自己的黄灯)。
//
// 推过水位不会漏掉真孤儿的依据:对方契约 `order/final-state` 的 `refundable=false`
// (WON / PENDING / LOST / REFUND)**不会再变回 NOT_FOUND** —— 注单与扣款同事务落库、读主库;
// 唯一例外是对方清库,而那由纪元闸整轮挡住(`cryptogameRecon.ts` 同段注释)。

/** 重试名单上限。满了就停住水位并亮黄,不再往名单里塞(规模 = 极小那一维的约束)。 */
export const ORPHAN_RETRY_CAP = 100;

export interface OrphanMark {
  /** 注的 `createdAt`(ISO,毫秒精度 —— 与库里 timestamp(3) 往返无损)。 */
  at: string;
  id: string;
}

export interface OrphanProgress {
  watermark: OrphanMark | null;
  retry: OrphanMark[];
  /** 本轮已停住水位(之后的注照常评估,但不再推水位)。 */
  stalled: boolean;
  /** 本轮因名单已满而没能记下的注数。 */
  retryListFull: number;
}

function isMark(v: unknown): v is OrphanMark {
  const o = v as Record<string, unknown> | null;
  return !!o && typeof o.id === 'string' && o.id !== '' && typeof o.at === 'string' && !Number.isNaN(Date.parse(o.at));
}

/** 读 `SystemState` 里存的水位;认不出 = null(从窗口起点重新扫,方向是保守的)。 */
export function parseWatermark(raw: string | null | undefined): OrphanMark | null {
  if (!raw) return null;
  try {
    const v: unknown = JSON.parse(raw);
    return isMark(v) ? v : null;
  } catch {
    return null;
  }
}

/** 读重试名单;认不出的条目丢掉,重复的只留一条。 */
export function parseRetryList(raw: string | null | undefined): OrphanMark[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    const seen = new Set<string>();
    const out: OrphanMark[] = [];
    for (const e of v) {
      if (!isMark(e) || seen.has(e.id)) continue;
      seen.add(e.id);
      out.push({ at: e.at, id: e.id });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 开一轮:把**离开 48 小时窗口**的名单条目剔掉(它们不会再被自动处理),返回剔掉的条数。
 * 剔掉的注**要亮黄**(`cryptogame-orphan-sweep` 的 `retryExpired`)—— 其中若有真孤儿,钱要人工核对后退。
 */
export function startProgress(
  watermark: OrphanMark | null, retry: OrphanMark[], windowStart: Date,
): { progress: OrphanProgress; expired: number } {
  const kept = retry.filter((e) => Date.parse(e.at) >= windowStart.getTime());
  return {
    progress: { watermark, retry: kept, stalled: false, retryListFull: 0 },
    expired: retry.length - kept.length,
  };
}

/** 名单里的注在库里已经找不到(被清理)→ 出名单,不算过期也不算失败。 */
export function dropMissingRetries(p: OrphanProgress, foundIds: Iterable<string>): void {
  const found = new Set(foundIds);
  p.retry = p.retry.filter((e) => found.has(e.id));
}

/** 一笔注评估前后要比的几个计数(都来自 `OrphanSweepResult`)。 */
export interface OrphanCounters {
  failed: number;
  finalStateFailed: number;
  blockedNoEpoch: number;
  epochChanged: boolean;
}

export type OrphanOutcome = 'resolved' | 'retry' | 'stall';

/**
 * 这一笔注的结论,**从计数的变化推出来**,不在循环里每个 `continue` 前手写一遍 ——
 * 手写的形态是某个分支忘了标,水位就悄悄推过一笔没结论的注。
 *
 * · 纪元变了 / 对方没给纪元 → `stall`(整本账的问题,不是这一笔的);
 * · 退款没成 / 查终态失败 → `retry`;
 * · 其余(有回指、对方已知、退成了、幂等竞态落败但钱已到账)→ `resolved`。
 */
export function outcomeOf(before: OrphanCounters, after: OrphanCounters): OrphanOutcome {
  if (after.epochChanged !== before.epochChanged || after.blockedNoEpoch > before.blockedNoEpoch) return 'stall';
  if (after.failed > before.failed || after.finalStateFailed > before.finalStateFailed) return 'retry';
  return 'resolved';
}

/**
 * 记下一笔注的结论。`fromRetry` = 这笔是从重试名单里拿出来重查的(它早就在水位之前,不推水位)。
 *
 * 水位**只能连续地推**:一旦本轮停住,后面即使有了结论也不再推 ——
 * 否则水位会越过那笔停住的注,它就再也不会被扫到。
 */
export function recordOutcome(p: OrphanProgress, bet: OrphanMark, outcome: OrphanOutcome, fromRetry: boolean): void {
  const idx = p.retry.findIndex((e) => e.id === bet.id);
  if (outcome === 'resolved') {
    if (idx >= 0) p.retry.splice(idx, 1);
  } else if (outcome === 'retry') {
    if (idx < 0) {
      if (p.retry.length >= ORPHAN_RETRY_CAP) {
        p.retryListFull++;
        p.stalled = true;
      } else {
        p.retry.push({ at: bet.at, id: bet.id });
      }
    }
  } else {
    p.stalled = true;
  }
  if (!fromRetry && !p.stalled) p.watermark = { at: bet.at, id: bet.id };
}
