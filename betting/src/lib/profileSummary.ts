import 'server-only';
import { Prisma, type Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { getProfile360 } from './profile360';
import { playerContext } from './llm/redact';
import { complete, failureText } from './llm/client';
import { recordTrace } from './llm/trace';
import { summaryFingerprint } from './llm/summaryFingerprint';
import { PROMPT_VERSION, parseSummary, summaryMessages, type SummaryPoint } from './llm/prompts/profileSummary';
import { isLlmReady } from './llm/config';
import { CHURN_BAND_LABEL } from './churnRisk';

// 画像摘要(2026-08-02,第一个真正的 AI 功能)。
//
// ── 它做的事,一句话 ──────────────────────────────────────────────────────
// 把画像五轴已经算出来的分数翻成人话。**只读、不碰钱、没有资损面** ——
// 选它当第一个 AI 功能,是因为它会把管道的所有真实问题逼出来,而代价最小。
//
// ── 三件事必须一起成立,少一件这个功能就是错的 ────────────────────────────
// ① **数据红线**:上下文只经 `playerContext` 组装(白名单),标签绝不出站;
// ② **成本**:点按钮才生成 + 分桶指纹缓存 —— 这是用户拍板的设计,`summaryFingerprint` 是它的全部;
// ③ **可回放**:每次调用落一条留痕,带提示词版本。没有版本号的留痕不叫回放。

export interface SummaryResult {
  points: SummaryPoint[];
  /** 这条摘要是什么时候生成的 —— 界面要显示,否则运营不知道自己在看多旧的东西 */
  generatedAt: string;
  /** 命中缓存(没有花钱)还是刚生成的 */
  cached: boolean;
  promptVersion: number;
}

export type SummaryFailure =
  | { kind: 'not-configured' }
  | { kind: 'no-profile' }
  | { kind: 'unusable'; message: string }   // 模型返回了但不可用
  | { kind: 'llm'; message: string };       // 未配置以外的调用失败(限额/供应商/红线)

export type SummaryOutcome = { ok: true; data: SummaryResult } | { ok: false; failure: SummaryFailure };

/** 只读缓存,不生成。**这条路径不花钱**,所以权限比生成宽(见路由)。 */
export async function readSummary(tenant: Tenant, userId: string): Promise<SummaryResult | null> {
  const row = await prisma.profileSummary.findFirst({ where: { tenantId: tenant.id, userId } });
  if (!row) return null;
  return {
    points: row.points as unknown as SummaryPoint[],
    generatedAt: row.createdAt.toISOString(),
    cached: true,
    promptVersion: row.promptVersion,
  };
}

/**
 * 生成(或命中缓存)。**这条路径花钱**,调用方必须先过 `users.manage`。
 *
 * 顺序是承重的:算指纹 → 比缓存 → 抢锁 → 调用。
 * 先比缓存能省掉绝大多数调用;抢锁挡住"两个运营同时点同一个人"。
 */
export async function generateSummary(tenant: Tenant, userId: string, now = new Date()): Promise<SummaryOutcome> {
  if (!isLlmReady(tenant)) return { ok: false, failure: { kind: 'not-configured' } };

  const profile = await getProfile360(tenant, userId, now);
  if (!profile) return { ok: false, failure: { kind: 'no-profile' } };

  // VIP 等级与账龄 `getProfile360` 不返回,但两者都要用:
  // VIP 进指纹(离散、变化少,变了摘要该重写),账龄只喂模型不进指纹(每天 +1,进了缓存天天失效)。
  // **必须带租户作用域** —— 这条查询和别的一样,不因为"上面已经查过一次"就省掉。
  const u = await prisma.user.findFirst({
    where: { id: userId, tenantId: tenant.id },
    select: { vipLevel: true, createdAt: true },
  });
  if (!u) return { ok: false, failure: { kind: 'no-profile' } };
  const tenureDays = Math.floor((now.getTime() - u.createdAt.getTime()) / 86_400_000);

  const axes: Record<string, number | null> = {};
  for (const a of profile.axes) axes[a.dimension] = a.score;
  const topGame = profile.cards.preference[0]?.label ?? null;
  const fingerprint = summaryFingerprint({
    axes,
    lifecycle: profile.lifecycle.key,
    churnBand: profile.churn.band,
    vipLevel: u.vipLevel,
    topGame,
  });

  // ① 缓存命中(且提示词版本一致)→ 直接给,一分钱不花。
  //    **版本也要比**:模板改了之后,旧摘要是用旧模板产出的,继续给它就是给过时的东西
  const cached = await prisma.profileSummary.findFirst({ where: { tenantId: tenant.id, userId } });
  if (cached && cached.fingerprint === fingerprint && cached.promptVersion === PROMPT_VERSION) {
    return {
      ok: true,
      data: {
        points: cached.points as unknown as SummaryPoint[],
        generatedAt: cached.createdAt.toISOString(),
        cached: true,
        promptVersion: cached.promptVersion,
      },
    };
  }

  // ② 组装出站上下文。**只经白名单构建器** —— 标签(`profile.cards.tags`)刻意不传:
  //    它是运营手打的自由文本,可能含玩家真名与手机号(ADR-30)。
  const ctx = playerContext({
    valueBand: profile.axes.find((a) => a.dimension === 'value')?.band ?? null,
    lifecycle: profile.lifecycle.key,
    tenureDays,
    churnScore: profile.churn.score,
    axes: Object.fromEntries(Object.entries(axes).filter(([, v]) => v != null)) as Record<string, number>,
    churnFactors: profile.churn.factors.map((f) => f.label),
    topGames: profile.cards.preference.map((p) => p.label),
  }, 0);

  // ③ 真调用
  const started = Date.now();
  const r = await complete({
    tenant, feature: 'profileSummary', maxTokens: 512, temperature: 0.4,
    messages: summaryMessages(ctx),
  });

  if (!r.ok) {
    await recordTrace({
      tenantId: tenant.id, feature: 'profileSummary', promptVersion: PROMPT_VERSION,
      input: ctx, provider: '-', model: '-', ms: Date.now() - started, ok: false,
      error: failureText(r.failure),
    });
    if (r.failure.kind === 'not-configured') return { ok: false, failure: { kind: 'not-configured' } };
    return { ok: false, failure: { kind: 'llm', message: failureText(r.failure) } };
  }

  const parsed = parseSummary(r.text);
  // **留痕在解析之前落**:解析失败那次恰恰是最需要看原始输出的一次
  await recordTrace({
    tenantId: tenant.id, feature: 'profileSummary', promptVersion: PROMPT_VERSION,
    input: ctx, output: r.text, provider: r.provider, model: r.model,
    ms: r.ms, ok: parsed.ok, error: parsed.ok ? null : parsed.reason,
  });
  if (!parsed.ok) return { ok: false, failure: { kind: 'unusable', message: parsed.reason } };

  // ④ 落缓存。**upsert 而不是 create** —— 唯一约束是并发抢锁的锚:
  //    两个运营同时点,后到的那个覆盖同一行,不会长出第二行、也不会撞唯一约束报错。
  const saved = await prisma.profileSummary.upsert({
    where: { tenantId_userId: { tenantId: tenant.id, userId } },
    create: {
      tenantId: tenant.id, userId, fingerprint,
      points: parsed.points as unknown as Prisma.InputJsonValue, promptVersion: PROMPT_VERSION,
    },
    update: {
      fingerprint, points: parsed.points as unknown as Prisma.InputJsonValue,
      promptVersion: PROMPT_VERSION, createdAt: now,
    },
  });

  return {
    ok: true,
    data: { points: parsed.points, generatedAt: saved.createdAt.toISOString(), cached: false, promptVersion: PROMPT_VERSION },
  };
}

/** 给人看的失败文案(界面统一用它,别各处各写一遍)。 */
export function summaryFailureText(f: SummaryFailure): string {
  switch (f.kind) {
    case 'not-configured': return '尚未配置 AI 供应商';
    case 'no-profile': return '这个玩家还没有画像数据';
    case 'unusable': return `本次生成结果不可用:${f.message}`;
    case 'llm': return f.message;
  }
}

export { CHURN_BAND_LABEL };
