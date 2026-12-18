import { resolveTenant } from '@/lib/tenant';
import { checkinEnabled } from '@/lib/checkinConfig';
import { getCurrentUser } from '@/lib/auth';
import { listPlayerPromotions } from '@/lib/promoPlayer';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { toCopyTerms } from '@/lib/promoPlayerCopy';
import { PromotionsClient, type PromoView } from './PromotionsClient';
import { PromoIntro } from '@/components/aurora/PromoNav';
import { loadCategoryMaps } from '@/lib/gameCategories';

// 活动页(2c C6,替换 33 行占位页)。RSC 取数走**单一读侧解析器** promoPlayer.ts ——
// 数据源单一:PromoRule(visible=true)。双轨与 promoRulesV2 开关已于 2026-07-24 退役,
// 本页不感知发放侧。未登录可看列表,登录后才有个人态(已参与/返现进度)。

export const dynamic = 'force-dynamic'; // 个人态跟会话走,不能静态化

// 进度那两个数**不走共享换算**:它有「金额 / 次数」两种档,判据是本页独有的
// `periodLabel`,而条款那边没有这个概念。硬塞进共享层会让共享层多一个只有一个调用方
// 用得上的分支。
const fmt = (cents: string | null) => (cents == null ? null : fromMinorUnits(BigInt(cents), ACCOUNT_CURRENCY));


export default async function PromotionsPage() {
  const tenant = await resolveTenant();
  const user = await getCurrentUser().catch(() => null);
  let failed = false;
  const [promos, categoryMaps] = tenant
    ? await Promise.all([
      listPlayerPromotions(tenant.id, user?.id ?? null).catch(() => {
        failed = true;
        return [];
      }),
      loadCategoryMaps(tenant.id).catch(() => null),
    ])
    : [[], null] as const;

  // BigInt 分 → 人类可读字符串在服务端做完;client 层只做展示(金额红线:换算只走 money.ts)
  const views: PromoView[] = promos.map((p) => ({
    id: p.id, kind: p.kind, categoryKeys: p.categoryKeys, name: p.name, description: p.description, state: p.state,
    stateNote: p.stateNote,
    enrolledNote: p.enrolledNote,
    // 申请制 / 人工审核(批 3)。金额已经是字符串分,展示侧目前只用状态,不显示金额 ——
    // 卡片上已经有「预计金额」那一行,再写一个数会让玩家对着两个数字问哪个才算数。
    application: p.application,
    applyCta: p.applyCta,
    participation: p.participation,
    terms: {
      // **分 → 美元走共享换算**(`toCopyTerms`),与后台「玩家会看到什么」预览同一份。
      // 各写一遍的形态是两处显示的钱不一样,而金额是玩家最不该看到分歧的东西。
      ...toCopyTerms(p.terms),
      // 下面这几项只有玩家页要(拼「去玩」的地址、判徽标),文案层用不上,所以不在共享结构里。
      betGame: p.terms.betGame,
      eventTerms: p.terms.eventTerms,
      withdrawalTerms: p.terms.withdrawalTerms,
      challengeKind: p.terms.challengeKind,
      challengeGame: p.terms.challengeGame,
    },
    // **按「是不是金额」决定要不要换算**。返现的进度是金额(分)、游戏挑战的「连中几次」
    // 是次数 —— 无条件走 fmt 会把「3 次」显示成「0.03」(2026-08-03 实机当场抓到)。
    // 判据是 periodLabel:挑战的次数档标 'count',其余(返现周期标签 / 挑战金额档)都是金额。
    progress: p.progress
      ? {
        basis: p.progress.periodLabel === 'count' ? p.progress.basisCents : fmt(p.progress.basisCents)!,
        estimated: p.progress.periodLabel === 'count' ? p.progress.estimatedCents : fmt(p.progress.estimatedCents)!,
        periodLabel: p.progress.periodLabel,
      }
      : null,
    endsAt: p.endsAt,
  }));

  // 手机活动左栏按原型使用「综合 + 游戏分类」，但名称与顺序仍取租户真实目录。
  // 原型固定展示的六类即使当前没有活动也保留；租户额外分类只在真有活动时追加，
  // 这样不会为了贴稿把加密指数 / 原创等真实活动藏掉。
  const prototypeKeys = ['egame', 'live', 'sports', 'fishing', 'boardcard', 'lottery'];
  const usedKeys = new Set(views.flatMap((promo) => promo.categoryKeys));
  const categories = (categoryMaps?.categories ?? [])
    .filter((category) => category.key && (prototypeKeys.includes(category.key) || usedKeys.has(category.key)))
    .sort((a, b) => {
      const ai = prototypeKeys.indexOf(a.key ?? '');
      const bi = prototypeKeys.indexOf(b.key ?? '');
      if (ai >= 0 || bi >= 0) return (ai < 0 ? Number.MAX_SAFE_INTEGER : ai) - (bi < 0 ? Number.MAX_SAFE_INTEGER : bi);
      return a.sortOrder - b.sortOrder;
    })
    .map((category) => ({ key: category.key!, label: category.label }));

  return (
    <div className="space-y-5">
      {/* 大标题「优惠」由优惠中心外框渲染(2026-09-11),本页只留说明那一行。 */}
      <PromoIntro subtitle="充值奖励、亏损返现与限时活动" />
      <PromotionsClient promos={views} categories={categories} loggedIn={!!user} checkinEnabled={checkinEnabled(tenant?.config ?? null)} failed={failed} />
    </div>
  );
}
