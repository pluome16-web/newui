import 'server-only';
import { linkedAccountIdsFor } from './risk';
import {
  identitySignalsOf, identitySignalsKey, IDENTITY_SIGNAL_WORD,
  type IdentitySignal, type PerUserLike,
} from './promoLimitScope';
import type { Tenant } from '@prisma/client';


// **「按身份限次」的取数面**(批 1,2026-09-18,PRD `2026-09-18-promo-p0-coverage` §3.3D)。
//
// ── 它只做一件事:把「这条规则按身份算」翻译成一组 userId ──────────────────
// 「这两个账号是不是同一个人」由**风控的多账户关联检测**回答(`risk.linkedAccountIdsFor`),
// 本文件一条边都不判。各写一份的形态是「风控页说这两个号是一个人,活动却认为是两个人」,
// 而两处代码单看都对(PRD §0:复用 `risk.ts`,不另写一套同一人判定)。
//
// ── 为什么按「边的组合」分桶,而不是按规则逐条查 ────────────────────────────
// 一次充值可能有十几条候选规则,而它们认的边只有三种组合(只认地址 / 只认 IP / 两条都认)。
// 逐条规则查一次的形态是同一批关联查询跑十几遍 —— 而那几条查询要扫会话表与提现表。
//
// ── 一条承重的不变量:**关联是对称的** ──────────────────────────────────────
// 执行器防并发超发的做法是「把集合里每个账号的 per-user 锁都取上(按键排序)」,
// 这只在「A 的集合含 B ⇒ B 的集合含 A」时成立。两条边都对称(同址 = 双方都有那个地址;
// 同 IP = 双方的 shareKey 相等)。**加第三条边之前先验这一点**,否则两个关联账号
// 并发充值会各拿各的锁、双双通过,而账目全对、零报错。

/** 一条候选规则里与「按身份」有关的那一点点信息。 */
export interface IdentityRule {
  id: string;
  perUser: PerUserLike | null | undefined;
}

/**
 * 这批规则里,每条**按身份**的规则该数哪些账号的笔数。
 *
 * 返回的 Map **只含 identity 档的规则** —— 按账号算的规则不该出现在里面,
 * 出现了就说明调用方把两档混了(而混掉的形态是给按账号的规则也去查一遍关联,
 * 白付几次数据库往返)。
 */
export async function identityIdsByRule(
  tenant: Tenant,
  userId: string,
  rules: readonly IdentityRule[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  /** 边的组合 → 已查到的账号集合。同一组合只查一次(见文件头)。 */
  const byKey = new Map<string, string[]>();
  for (const r of rules) {
    const signals = identitySignalsOf(r.perUser);
    if (signals.length === 0) continue; // 按账号算 —— 不查关联
    const key = identitySignalsKey(signals);
    let ids = byKey.get(key);
    if (!ids) {
      const got = await linkedAccountIdsFor(tenant, userId, signalFlags(signals));
      ids = got.ids;
      byKey.set(key, ids);
    }
    out.set(r.id, ids);
  }
  return out;
}

/** 单条规则版(手动发放与试算用:那两条路一次只看一条规则)。 */
export async function identityIdsForRule(
  tenant: Tenant,
  userId: string,
  perUser: PerUserLike | null | undefined,
): Promise<string[] | null> {
  const signals = identitySignalsOf(perUser);
  if (signals.length === 0) return null;
  return (await linkedAccountIdsFor(tenant, userId, signalFlags(signals))).ids;
}

/**
 * 被按身份拦下时**说得出「命中了哪一项」**(PRD §3.3D:否则客服无法回答玩家)。
 *
 * ⚠️ 这句话是**给运营看的**,玩家侧文案不透露判定细节(同上 PRD 那一条)。
 */
export function identityBlockReason(signals: readonly IdentitySignal[], otherCount: number): string {
  const words = [...new Set(signals)].map((x) => IDENTITY_SIGNAL_WORD[x]).join(' / ');
  return `按身份限领:与 ${otherCount} 个关联账号合并计数(判定依据:${words})`;
}

function signalFlags(signals: readonly IdentitySignal[]): { ipDevice: boolean; withdrawAddress: boolean } {
  return {
    ipDevice: signals.includes('ipDevice'),
    withdrawAddress: signals.includes('withdrawAddress'),
  };
}
