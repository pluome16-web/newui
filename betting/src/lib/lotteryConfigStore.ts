import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import {
  DEFAULT_LOTTERY_CODE, ODDS_EDITABLE_STATUSES, normalizeConfig, playsSchema, resolveDrawOptionCaps,
  type LotteryConfigShape, type PlayConfig, type PlaysInput,
} from './lotteryConfig';
import {
  ControlRelaxError, PLAYS_LEAF_IO, applyRelaxItems, mismatchMessage, pathMismatches, type RelaxItem,
} from './controlRelaxSpec';

// 六合彩赔率 / 限额的**带行锁读改写入口**(战役「风控与审计整改」T13c)。
//
// ── 为什么单独一个文件 ────────────────────────────────────────────────────────
// ① **`lottery.ts` 太重**:它引着账本、风控、营销派发、结算批处理。「放松管控」的审批执行器
//    (`approvalActions.ts`)只需要「锁住那一行、比对、写回」这三件事,为此把整张图拉进审批内核
//    既慢又容易绕出循环引用(`approvalActions` ← `approvals` ← 路由,而 `lottery.ts` 也被路由引)。
// ② 这里是**唯一**会写 `LotteryConfig.plays` 与 `LotteryDraw.plays` 的地方 ——
//    `lottery.ts` 的 `saveLotteryConfig` / `setDrawOdds` 改成调它,直接保存与经审批执行走同一段代码。
//
// ── 锁 ────────────────────────────────────────────────────────────────────────
// 模板那一行**可能还不存在**(第一次保存是 upsert),而 `SELECT … FOR UPDATE` 对不存在的行
// 什么都锁不住 —— 两个并发的第一次保存会各建一份、后写的赢。所以两道一起上:
// advisory 锁(按 租户+彩种 串行化,行在不在都有效)+ 行锁(行在时,与别的写者共用同一把)。
// 期次那一行必然存在,直接行锁。

/** 期次赔率相关的业务拒绝。与 `lottery.ts` 的 `LotteryError` 同一档,消息要原样透给运营。 */
export class LotteryPlaysError extends DomainError {}

const advisoryKey = (tenantId: string, lotteryCode: string) => `lotteryconfig:${tenantId}:${lotteryCode}`;

async function loadConfigInTx(tx: Prisma.TransactionClient, tenantId: string, lotteryCode: string): Promise<LotteryConfigShape> {
  const row = await tx.lotteryConfig.findUnique({ where: { tenantId_lotteryCode: { tenantId, lotteryCode } } });
  return normalizeConfig(row ? {
    enabled: row.enabled,
    plays: row.plays as unknown as LotteryConfigShape['plays'],
    zodiacYear: row.zodiacYear,
    wuxing: row.wuxing as unknown as Record<string, number[]>,
    yearMappings: row.yearMappings as unknown as LotteryConfigShape['yearMappings'],
    reviewersRequired: row.reviewersRequired,
    maxSelections: row.maxSelections,
  } : null);
}

function configWriteData(c: LotteryConfigShape) {
  return {
    enabled: c.enabled,
    plays: c.plays as unknown as Prisma.InputJsonValue,
    zodiacYear: c.zodiacYear,
    wuxing: c.wuxing as Prisma.InputJsonValue,
    yearMappings: c.yearMappings as unknown as Prisma.InputJsonValue,
    reviewersRequired: c.reviewersRequired,
    maxSelections: c.maxSelections,
  };
}

/**
 * 模板配置的**唯一写入口**:锁内读 → 回调算出要写的那一份 → 写。
 *
 * ⚠️ **读也必须在锁内**(与 `tenant.updateTenantConfig` 同一条教训):回调拿到的 `cur` 是锁内刚读出来的,
 * 不是调用方手里那份快照。改之前 `saveLotteryConfig` 是「锁外读 → 合并 → upsert」,
 * 两个运营同时保存(一个改赔率、一个改年映射)时后写的会把前一个整份打回去,而页面都显示保存成功。
 *
 * 回调可以是 async 且可以做别的写(「放松管控」要在**这把锁内**建审批单,
 * 建单走独立连接、立刻可见,于是第二个并发保存拿到锁之后看得到它、被整次拒绝)。
 */
export async function updateLotteryConfigLocked(
  tenantId: string,
  mutate: (cur: LotteryConfigShape) => Promise<LotteryConfigShape>,
  lotteryCode = DEFAULT_LOTTERY_CODE,
): Promise<LotteryConfigShape> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${advisoryKey(tenantId, lotteryCode)}, 0))`;
    await tx.$executeRaw`SELECT 1 FROM "LotteryConfig" WHERE "tenantId" = ${tenantId} AND "lotteryCode" = ${lotteryCode} FOR UPDATE`;
    const cur = await loadConfigInTx(tx, tenantId, lotteryCode);
    const next = await mutate(cur);
    await tx.lotteryConfig.upsert({
      where: { tenantId_lotteryCode: { tenantId, lotteryCode } },
      create: { tenantId, lotteryCode, ...configWriteData(next) },
      update: configWriteData(next),
    });
    return next;
  }, { timeout: 20_000 });
}

/** 期次赔率写入时,锁内看得到的那些事实。 */
export interface DrawPlaysContext {
  issue: string;
  status: string;
  /** 本期**现在**的赔率快照。 */
  before: Record<string, PlayConfig>;
  /** 本次请求按 `resolveDrawOptionCaps` 规整之后、想写的那一份。 */
  next: PlaysInput;
}

/**
 * 本期赔率的**唯一写入口**:行锁内读 → `decide` 算出真正要写的那一份 → 写。
 *
 * `decide` 缺省就是「照请求写」(等价于改造前的 `setDrawOdds`);「放松管控」传一个会
 * 把放松项还原成改前值、并在锁内建审批单的回调。
 */
export async function setDrawPlaysLocked(
  tenantId: string,
  drawId: string,
  plays: PlaysInput,
  decide: (ctx: DrawPlaysContext) => Promise<PlaysInput> = async (c) => c.next,
): Promise<{ issue: string; status: string }> {
  // 服务层直调(脚本 / E2E)也过同一份校验:未声明的键剥掉、非法值拒掉,入库的形状只有这一种。
  const requested = playsSchema.parse(plays);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "LotteryDraw" WHERE "id" = ${drawId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const draw = await tx.lotteryDraw.findFirst({
      where: { id: drawId, tenantId }, select: { issue: true, status: true, plays: true },
    });
    if (!draw) throw new LotteryPlaysError('期次不存在');
    if (!(ODDS_EDITABLE_STATUSES as readonly string[]).includes(draw.status)) {
      throw new LotteryPlaysError('仅草稿/待开盘/投注中的期次可改赔率(已封盘不可改)');
    }
    const next = resolveDrawOptionCaps(requested, draw.plays, draw.status);
    const final = await decide({
      issue: draw.issue, status: draw.status,
      before: (draw.plays ?? {}) as unknown as Record<string, PlayConfig>,
      next,
    });
    await tx.lotteryDraw.update({ where: { id: drawId }, data: { plays: final as unknown as Prisma.InputJsonValue } });
    return { issue: draw.issue, status: draw.status };
  }, { timeout: 20_000 });
}

/**
 * 「放松管控」批准执行 · 模板那一档:**在模板行的锁内**逐路径比对改前值,一致才写。
 * 任一项被别人改过 → 抛 `ControlRelaxError` → 引擎把这张单落成 FAILED 并把点名文案显示给人看。
 */
export async function applyLotteryConfigRelax(
  tenantId: string,
  items: readonly RelaxItem[],
  lotteryCode = DEFAULT_LOTTERY_CODE,
): Promise<{ before: Record<string, PlayConfig>; after: Record<string, PlayConfig> }> {
  let before: Record<string, PlayConfig> = {};
  let after: Record<string, PlayConfig> = {};
  await updateLotteryConfigLocked(tenantId, async (cur) => {
    before = structuredClone(cur.plays);
    const bad = pathMismatches(cur.plays as unknown as Record<string, unknown>, items, PLAYS_LEAF_IO);
    if (bad.length > 0) throw new ControlRelaxError(mismatchMessage(bad));
    const plays = structuredClone(cur.plays) as unknown as Record<string, unknown>;
    applyRelaxItems(plays, items, PLAYS_LEAF_IO);
    after = plays as unknown as Record<string, PlayConfig>;
    return { ...cur, plays: after };
  }, lotteryCode);
  return { before, after };
}

/** 「放松管控」批准执行 · 本期那一档的结果。`ok: false` = **这一项作废**(不是整单失败)。 */
export type DrawRelaxOutcome =
  | { ok: true; issue: string; before: Record<string, PlayConfig>; after: Record<string, PlayConfig> }
  | { ok: false; issue: string | null; reason: string };

/**
 * 「放松管控」批准执行 · 本期那一档:**在期次行的锁内**判状态 + 逐路径比对。
 *
 * 两种不同的结局,别混成一种(PRD §3.3 原文):
 *  · **期次已封盘** → `ok:false`,**这一项作废并写明**「本期已封盘,赔率不能再改」;
 *    同一张单里别的期次照常按比对结果处理 —— 封盘是时间到了,不是有人改了内容,
 *    整单作废会把同批别的期次一起连坐;
 *  · **内容被别人改过** → 抛 `ControlRelaxError`,**整单作废并点名**(「批的是内容」)。
 */
export async function applyDrawRelax(
  tenantId: string,
  drawId: string,
  items: readonly RelaxItem[],
): Promise<DrawRelaxOutcome> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "LotteryDraw" WHERE "id" = ${drawId} AND "tenantId" = ${tenantId} FOR UPDATE`;
    const draw = await tx.lotteryDraw.findFirst({
      where: { id: drawId, tenantId }, select: { issue: true, status: true, plays: true },
    });
    if (!draw) return { ok: false, issue: null, reason: '期次已不存在,这一项作废' };
    if (!(ODDS_EDITABLE_STATUSES as readonly string[]).includes(draw.status)) {
      return { ok: false, issue: draw.issue, reason: `第 ${draw.issue} 期已封盘,赔率不能再改,这一项作废` };
    }
    const before = ((draw.plays ?? {}) as unknown as Record<string, PlayConfig>);
    const bad = pathMismatches(before as unknown as Record<string, unknown>, items, PLAYS_LEAF_IO);
    if (bad.length > 0) throw new ControlRelaxError(mismatchMessage(bad));
    const plays = structuredClone(before) as unknown as Record<string, unknown>;
    applyRelaxItems(plays, items, PLAYS_LEAF_IO);
    await tx.lotteryDraw.update({ where: { id: drawId }, data: { plays: plays as Prisma.InputJsonValue } });
    return { ok: true, issue: draw.issue, before, after: plays as unknown as Record<string, PlayConfig> };
  }, { timeout: 20_000 });
}
