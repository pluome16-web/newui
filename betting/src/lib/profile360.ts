import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { profileConfigOf } from './profileConfig';
import {
  lifecycleOf, safetyAxisOf, scoreDimension, scoreValueAxis,
  type AxisResult, type LifecycleKey,
} from './profileEngine';
import { allMetricRefs, loadMetricValues, loadProfileContext, metricRefsOf } from './profileMetrics';
import { bandHistory } from './profileSnapshot';
import { churnRisk, CHURN_MODEL, type ChurnResult } from './churnRisk';
import { scoreUsers } from './riskProfile';
import { ACCOUNT_CURRENCY } from './money';
import { validLotteryBetWhere } from './lotteryValidBet';

// 用户 360(PRD §3.5 画像抽屉):五轴实时求值 + 生命周期 + 标签卡。单人聚合,开抽屉时算,
// 永远新鲜(与列表的物化列是同一算法、不同时效 —— 列表 6h、抽屉即时)。
// 安全轴 = 100 − 实时风险分;风险因子明细走既有 risk-profile 接口,这里不重复。

const CUR = ACCOUNT_CURRENCY;
const DAY_MS = 86_400_000;

export interface Profile360 {
  axes: AxisResult[]; // value / activity / safety / bonusHealth / stickiness(禁用的维度不出现)
  lifecycle: { key: LifecycleKey; at: string | null };
  cards: {
    preference: { label: string; turnoverCents: bigint }[]; // 近 90 天主玩 Top3
    referral: { count: number; isPro: boolean };            // 推广达人(有效下线数)
    tags: string[];
  };
  /** 流失风险(基线口径,未经真实历史训练 —— `trained` 为 false 时界面必须说出来)。 */
  churn: ChurnResult & { trained: boolean };
  /** 档位变点(近 90 天,同档连续折成一段)。快照从地基批 4 落地日起攒,之前的日子没有行。 */
  bandHistory: Array<{ day: string; band: string | null; score: number | null }>;
  meta: { valueBandAt: string | null; configInvalid: boolean };
}

export async function getProfile360(tenant: Tenant, userId: string, now = new Date()): Promise<Profile360 | null> {
  const user = await prisma.user.findFirst({
    where: { id: userId, tenantId: tenant.id },
    select: { id: true, createdAt: true, tags: true, valueBandAt: true, lifecycleAt: true },
  });
  if (!user) return null;

  const { config, invalid } = profileConfigOf(tenant);
  const d90 = new Date(now.getTime() - 90 * DAY_MS);

  const [ctxBy, valuesBy, riskBy, pref, referralCount] = await Promise.all([
    loadProfileContext(tenant.id, [userId], config, now),
    // **取全量指标并集**:流失打分要用 balanceRatio / withdrawCount,而它们不一定被
    // 当前价值轴配置引用到。只取配置引用的那些,打分会因为"运营没启用某个因子"而缺特征 ——
    // 那不是"没数据",是"我们没查",两者在界面上长得一样(与批 5 那条同源教训)。
    loadMetricValues(tenant.id, [userId], allMetricRefs(), config, now),
    scoreUsers(tenant, [{ id: user.id, createdAt: user.createdAt }], now),
    preferenceTop3(tenant.id, userId, d90),
    prisma.user.count({ where: { tenantId: tenant.id, referredById: userId } }),
  ]);
  const ctx = ctxBy.get(userId);
  if (!ctx) return null;
  const values = valuesBy.get(userId) ?? new Map();
  const lookup = (m: string, w: string) => values.get(`${m}:${w}`);

  const axes: AxisResult[] = [];
  axes.push(scoreValueAxis(config, lookup as never, ctx));
  if (config.dimensions.activity.enabled) axes.push(scoreDimension('activity', config, lookup as never, ctx));
  axes.push(safetyAxisOf(riskBy.get(userId)?.score ?? 0));
  if (config.dimensions.bonusHealth.enabled) axes.push(scoreDimension('bonusHealth', config, lookup as never, ctx));
  if (config.dimensions.stickiness.enabled) axes.push(scoreDimension('stickiness', config, lookup as never, ctx));

  // 推广达人:有效下线 ≥5 即亮;"下线净存合计 ≥$500" 的另一半门槛留给效果归因阶段
  // (逐下线扫账本对一张抽屉卡太重,v1 以下线数为准 —— 判据从宽,亮灯不放钱,无资损面)。
  const isPro = referralCount >= 5;

  return {
    axes,
    lifecycle: { key: lifecycleOf(config.lifecycle, ctx), at: user.lifecycleAt?.toISOString() ?? null },
    cards: {
      preference: pref,
      referral: { count: referralCount, isPro },
      tags: user.tags,
    },
    // 流失风险(2026-08-02):与档位并列的第二个判断 —— 档位说「他值多少钱」,
    // 这个说「他还会不会来」。运营最想要的那个动作(把要走的高价值玩家捞回来)
    // 需要两个一起看。
    churn: (() => {
      const get = (k: string) => {
        const v = values.get(k) as { v?: bigint | number } | { noData: true } | undefined;
        if (!v || 'noData' in v) return null;
        return typeof v.v === 'bigint' ? Number(v.v) : (v.v ?? null);
      };
      const r = churnRisk({
        recencyDays: ctx.daysSinceLastBet,
        activeDays30: ctx.activeDays30,
        activeDaysPrev: ctx.activeDaysPrev,
        activeDaysRecent: ctx.activeDaysRecent,
        tenureDays: ctx.tenureDays,
        balanceRatioBps: get('balanceRatio:lifetime'),
        withdrawCount90: get('withdrawCount:d90'),
      });
      return { ...r, trained: CHURN_MODEL.trained };
    })(),
    // 档位历史(地基批 4):没有它,快照就是一张**只写不读**的表 ——
    // 而"存了数据但没有任何界面在看"正是本项目反复踩的那种形态。
    bandHistory: await bandHistory(tenant.id, userId),
    meta: { valueBandAt: user.valueBandAt?.toISOString() ?? null, configInvalid: invalid },
  };
}

/** 近 90 天主玩 Top3(按投注流水):自研按游戏名、六合彩一档、三方按 provider·游戏码。 */
async function preferenceTop3(tenantId: string, userId: string, since: Date): Promise<{ label: string; turnoverCents: bigint }[]> {
  const [rounds, lottery, provider] = await Promise.all([
    prisma.gameRound.groupBy({
      by: ['game'], where: { tenantId, userId, currency: CUR, createdAt: { gte: since } }, _sum: { betAmount: true },
    }),
    // 六合彩只算有效注(D-158):撤单与作废(含冲正)不进主玩流水。
    prisma.lotteryBet.aggregate({ _sum: { amountCents: true }, where: { tenantId, userId, ...validLotteryBetWhere(), createdAt: { gte: since } } }),
    prisma.providerTransaction.groupBy({
      by: ['provider', 'gameCode'], where: { tenantId, userId, type: 'BET', createdAt: { gte: since } }, _sum: { amount: true },
    }),
  ]);
  const rows: { label: string; turnoverCents: bigint }[] = [
    ...rounds.map((r) => ({ label: r.game, turnoverCents: r._sum.betAmount ?? 0n })),
    ...(lottery._sum?.amountCents && lottery._sum.amountCents > 0n ? [{ label: '六合彩', turnoverCents: lottery._sum.amountCents }] : []),
    ...provider.map((r) => ({ label: r.gameCode ? `${r.provider}·${r.gameCode}` : r.provider, turnoverCents: r._sum.amount ?? 0n })),
  ];
  return rows.filter((r) => r.turnoverCents > 0n).sort((a, b) => (a.turnoverCents < b.turnoverCents ? 1 : -1)).slice(0, 3);
}
