import 'server-only';
import type { PromoRule, Prisma } from '@prisma/client';
import { prisma } from './prisma';

type Tx = Prisma.TransactionClient;

// 规则表的**进程内缓存 + 跨实例失效通道**(§3.4c;2b B1)。
//
// ── 为什么需要缓存 ─────────────────────────────────────────────────────────
// §3.4c 定死「每事件 ACTIVE 规则 ≤20 + 规则表内存缓存 + 版本号失效(不是每注查库)」。
// 影子执行器挂在 batch dispatch 上,每条事件都要取一次候选规则 —— 每次查库等于把
// dispatch 预算花在一张几乎不变的配置表上。
//
// ── 为什么失效通道不能是"TTL 拉倒" ────────────────────────────────────────
// §3.4c 同时要求 **PAUSE ≤10s 全实例生效**。多进程(pm2 fork / 自托管多实例)各有各的
// 进程内缓存,单纯 TTL 只能保证"最终"一致,给不出上界。故用 `SystemState` 存一个
// **单调递增的 promoRulesVersion**:写侧(保存/转移规则)bump 它,读侧每次先读版本
// (一次极轻的主键查询),版本变了才重载规则表。
//
// 版本读本身也有一个**极短 TTL(2s)**兜底 —— 否则每条事件都要一次 SystemState 查询,
// 等于把"省下的规则表查询"原样还回去。上界 = 2s(版本读 TTL)+ 观察间隔,仍远小于 10s。

const VERSION_KEY = 'promo:rules-version';
const VERSION_TTL_MS = 2_000;

/** 规则快照的**绝对 TTL 兜底**(审查 P1-6)。正常失效走版本号(bump → 其它实例重载),
 *  但 bump 是事务外的一次独立写,一旦丢失(DB 抖动 / 进程被 kill),版本号不动 →
 *  快照只按版本比对就**永不过期** → 已 PAUSE 的规则继续发钱,而运营再点一次暂停会被
 *  状态机以 `PAUSED→PAUSED` 拒掉,没有重发 bump 的入口。
 *  加一个绝对 TTL 后,即使 bump 完全丢失,传播上界也退回到 TTL 而不是无穷 ——
 *  这正是把 §3.4c「PAUSE ≤10s 全实例生效」变成**硬兜底**而不是"通常成立"。
 *  代价:每租户每 10s 最多多一次规则表查询(ACTIVE 集近空,可忽略)。 */
const SNAPSHOT_TTL_MS = 10_000;

/** §3.4c:**每事件参与匹配的规则数上限**。超出部分按 priority 截断。
 *
 *  为什么是硬截断而不是"尽力而为":规则数是运营可以无限加的东西,而每条都要跑一遍
 *  条件求值 + 金额计算。没有上限的话,某个租户配到 200 条,dispatch 的耗时就跟着涨
 *  200 倍 —— 而这**不会报错**,只会让投递越来越慢直到超时。截断 + 计数让它变成
 *  一个能看见的数,而不是一条越来越慢的曲线。 */
export const RULE_LIMIT_PER_EVENT = 20;

/** 被上限截断掉的规则数(按租户)。>0 = 该租户配的规则超过引擎每事件的处理上限,
 *  多出来的**永远不会被求值**。进 job summary → 服务状况页。 */
const truncated = new Map<string, number>();
export function takeTruncatedCounts(): Array<{ tenantId: string; dropped: number }> {
  const out = [...truncated.entries()].map(([tenantId, dropped]) => ({ tenantId, dropped }));
  truncated.clear();
  return out;
}

interface Entry { version: string; rules: PromoRule[]; at: number }

const CACHE = new Map<string, Entry>(); // tenantId → 该租户的规则快照
let versionCache: { value: string; at: number } | null = null;

function nextVersionValue(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 写侧调用:规则内容/状态变了 → 让所有实例在下一次读版本时重载。 */
export async function bumpPromoRulesVersion(): Promise<void> {
  await prisma.systemState.upsert({ where: { key: VERSION_KEY }, create: { key: VERSION_KEY, value: nextVersionValue() }, update: { value: nextVersionValue() } });
  versionCache = null; // 本进程立即失效,不等 TTL(改配置的人自己刷新应该立刻看到)
}

/** **事务内 bump**(审查 P1-6):状态写与 bump 同一事务 —— 要么都成、要么都不成,
 *  杜绝「DB 里 PAUSED 了但版本没 bump → 其它实例还在按 ACTIVE 发钱」这个窗口。
 *  本进程的 `versionCache` 清空要放到事务提交之后由调用方做(见 promoRuleAdmin)。 */
export async function bumpPromoRulesVersionInTx(tx: Tx): Promise<void> {
  await tx.systemState.upsert({ where: { key: VERSION_KEY }, create: { key: VERSION_KEY, value: nextVersionValue() }, update: { value: nextVersionValue() } });
}

/** 事务提交后由调用方调,让本进程立即失效(事务内 bump 无法顺带清进程内缓存)。 */
export function invalidateLocalVersionCache(): void {
  versionCache = null;
}

async function currentVersion(): Promise<string> {
  const now = Date.now();
  if (versionCache && now - versionCache.at < VERSION_TTL_MS) return versionCache.value;
  const row = await prisma.systemState.findUnique({ where: { key: VERSION_KEY }, select: { value: true } });
  const value = row?.value ?? 'v0';
  versionCache = { value, at: now };
  return value;
}

async function rulesByStatus(tenantId: string, status: 'ACTIVE'): Promise<PromoRule[]> {
  const version = await currentVersion();
  const key = `${tenantId}:${status}`; // 影子与生效两套快照分开缓存,互不覆盖
  const hit = CACHE.get(key);
  // 版本号一致**且**未超绝对 TTL 才命中 —— TTL 是 bump 丢失时的兜底(见 SNAPSHOT_TTL_MS)。
  if (hit && hit.version === version && Date.now() - hit.at < SNAPSHOT_TTL_MS) return hit.rules;
  const all = await prisma.promoRule.findMany({
    where: { tenantId, status, triggerKind: 'EVENT' },
    orderBy: [{ priority: 'desc' }, { createdAt: 'desc' }],
  });
  // 按 priority 截断:留下的是运营认为最要紧的那些,而不是"随机 20 条"。
  const rules = all.slice(0, RULE_LIMIT_PER_EVENT);
  if (all.length > RULE_LIMIT_PER_EVENT) {
    truncated.set(tenantId, all.length - RULE_LIMIT_PER_EVENT);
  }
  CACHE.set(key, { version, rules, at: Date.now() });
  return rules;
}


/**
 * **生效快照(会发真钱)**。2c C5 才有这个入口 —— 2a/2b 期间刻意没有,
 * 因为那时 ACTIVE 不可达,留一个方便的口子只会让人误以为可以用。
 *
 * (原文写「调用方仍必须自己判租户开关 `promoRulesV2`」—— 该开关已于 2026-07-24 随双轨
 * 退役删除,现已无需判断。)本函数只回答"哪些规则是生效的",
 * 不回答"这个租户该不该走 L3"。两件事混在一起,开关就会有第二个判定点。
 */
export async function activeRulesFor(tenantId: string): Promise<PromoRule[]> {
  return rulesByStatus(tenantId, 'ACTIVE');
}

/** 测试后门:清空进程内缓存。生产路径不调用(grep 断言只允许 e2e 引用)。 */
export function _clearPromoRuleCacheForTest(): void {
  CACHE.clear();
  versionCache = null;
}
