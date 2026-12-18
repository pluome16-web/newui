import 'server-only';
import { prisma } from './prisma';
import {
  lowBalanceKey, parseSignal, serializeSignal, shouldRecord, visibleTo, type LowBalanceSignal,
} from './lowBalanceSignalSpec';

/**
 * 「三方游戏里余额不足」信号的**唯一存取点**(`SystemState[lowbal:<tenant>:<user>]`)。
 * 判定口径全部在 `lowBalanceSignalSpec.ts`(无 IO、有单测),**这里一行判定都不许重写**。
 *
 * 写方:两家无缝钱包的 deduct(`elitehubz/wallet.ts` / `cryptogame/wallet.ts`)在判定余额不足、
 * 抛「余额不足」**之前**调一次;块 A 的 T08(负余额限玩)拒下注时也调这一个函数。
 * 读方:`/api/wallet`,只按**会话里的**租户与玩家读 —— 键与载荷都带双作用域,换个人看不到。
 *
 * **写是 best-effort**:它在钱包事务已经回滚、正要给对方回 301 的那一刻执行,库抖一下
 * 绝不能把「余额不足」变成 500 —— 对方会把 500 当成未知错误重试,而 301 是终态。
 * 所以任何异常都吞掉;代价是那一次玩家不弹窗,下一笔被拒会再落一条。
 */

/** 可注入的最小存储面 —— 单测用内存假件跑真行为,生产用 Prisma 的 `systemState`。 */
export interface LowBalanceStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

const prismaStore: LowBalanceStore = {
  async get(key) {
    const row = await prisma.systemState.findUnique({ where: { key }, select: { value: true } });
    return row?.value ?? null;
  },
  async set(key, value) {
    await prisma.systemState.upsert({ where: { key }, update: { value }, create: { key, value } });
  },
};

/** 落一条信号。返回 true = 写了;false = 60 秒内已有一条(不覆盖)或写失败(已吞)。 */
export async function recordLowBalance(
  sig: Omit<LowBalanceSignal, 'at'>,
  opts: { store?: LowBalanceStore; now?: number } = {},
): Promise<boolean> {
  const store = opts.store ?? prismaStore;
  const now = opts.now ?? Date.now();
  try {
    const key = lowBalanceKey(sig.tenantId, sig.userId);
    const prev = parseSignal(await store.get(key));
    if (!shouldRecord(prev, now)) return false;
    await store.set(key, serializeSignal({ ...sig, at: now }));
    return true;
  } catch {
    return false; // 见文件头:绝不反噬钱包回调的 301
  }
}

/**
 * 读**本人**的新鲜信号,给 `/api/wallet` 用。返回 ISO 串或 null。
 * 调用方传的必须是会话里的 `user.tenantId` / `user.id`(守卫钉着),不许从 query 取。
 */
export async function readLowBalanceAt(
  viewer: { tenantId: string; userId: string },
  opts: { store?: LowBalanceStore; now?: number } = {},
): Promise<string | null> {
  const store = opts.store ?? prismaStore;
  const now = opts.now ?? Date.now();
  try {
    const sig = parseSignal(await store.get(lowBalanceKey(viewer.tenantId, viewer.userId)));
    return visibleTo(sig, viewer, now);
  } catch {
    return null; // 余额接口不能因为这个附属字段 500
  }
}
