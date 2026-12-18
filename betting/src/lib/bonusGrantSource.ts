// 一笔锁定奖金的「来源」显示名 —— 后台发放记录页那一列,以及玩家奖金中心那一行,
// 回答的是同一个问题:**这笔钱是哪条活动发的?**
//
// ── 为什么要有这个文件(2026-09-09)──────────────────────────────────────────
// 后台发放记录原来只按 `campaignId` 解析,取不到就回落成常量「里程碑奖励」:
//
//     campaignName: (g.campaignId ? campById.get(g.campaignId) : undefined) ?? '里程碑奖励'
//
// 而 `BonusGrant` 有**两列**归属:`campaignId`(旧活动体系,已退役)与 `ruleId`
// (L3 营销规则)。schema 里那句话写得很清楚 ——「双轨退役后原生规则的 campaignId
// 全是 null」,归属落在 `ruleId` 上。于是运营在发放记录里看到的来源**几乎全是
// 「里程碑奖励」**:哪条活动发的分不出来,而真正的推广返佣里程碑与规则发放
// 混在同一个词下面。VIP 生日礼金也被写成「里程碑奖励」—— 那是后台显示了一个
// **错的事实**,比不显示更糟。
//
// ── 口径从哪来:活动 ROI 报表已经写对了 ─────────────────────────────────────
// `tenantReports.campaignRoi` 的那条 SQL 早就 LEFT JOIN 了 `PromoRule`,并且把
// 命名优先级连同理由写在注释里。**这里逐条照抄它**,不另立一套 —— 同一个后台的
// 两个页面对同一笔奖金说两个名字,是本项目反复栽的形态。
// 唯一的扩写在最后一档:报表按桶聚合,只能说「非活动发放(推广/VIP 礼金等)」;
// 发放记录是**逐笔**,所以那一档改用 `sourceType` 说得更准(生日礼金 / 推广奖励)。
//
// 纯层:无 IO、无 `server-only`,所以判定本身有行为断言可跑(纪律 ②ˣ ——
// grep 源码只能证明某个符号出现过,永远证明不了它此刻指的是什么)。

/**
 * 奖金来源标签(VIP 四件套 + 常见活动)。**玩家奖金页与后台发放记录共用这一份** ——
 * 玩家在奖金中心看到「生日礼金」,后台不能管同一笔叫别的名字(admin-design
 * 「后台显示玩家看不看得到时,数必须与玩家端同源」)。
 *
 * ⚠️ 这里**没有** `promo` 这一档,是刻意的:`sourceType='promo'` 说明它是 L3 规则发的,
 * 而规则名要从 `ruleId` 查出来,不能拿一个笼统的词顶上。查不到规则时另有一档
 * 「规则发放(规则已不存在)」,与「非活动发放」分开 —— 语义不同的钱不混桶。
 */
export const BONUS_SOURCE_LABEL: Record<string, string> = {
  vip_levelUp: '升级礼金', vip_weekly: '周礼金', vip_monthly: '月礼金', vip_birthday: '生日礼金',
  deposit: '充值奖励', cashback: '亏损返现', manual: '手动奖金', milestone: '推广奖励',
};

/** 两列归属都指不到活动、`sourceType` 也认不出来时的兜底。与报表那一行同词。 */
export const NO_CAMPAIGN_LABEL = '非活动发放';
/** `sourceType='promo'` 但归属两列皆空:钱是规则发的,而规则查不回来。 */
export const ORPHAN_RULE_LABEL = '规则发放(规则已不存在)';

export interface BonusGrantOrigin {
  campaignId: string | null;
  ruleId: string | null;
  sourceType: string | null;
}

/**
 * 逐笔奖金的来源显示名。**规则名优先于活动名** —— 迁移产物两列都有,而活动名往往是
 * 历史叫法,运营现在在「营销活动」页维护的是规则名;报表里出现他改不到的名字会很困惑
 * (理由与优先级出自 `campaignRoi`,两处必须同序)。
 *
 * @param ruleNames   ruleId → PromoRule.displayName(调用方批量查一次,别在 map 里逐条查)
 * @param campaignNames campaignId → Campaign.name
 */
export function bonusSourceName(
  g: BonusGrantOrigin,
  ruleNames: ReadonlyMap<string, string>,
  campaignNames: ReadonlyMap<string, string>,
): string {
  if (g.ruleId) {
    const name = ruleNames.get(g.ruleId);
    if (name) return name;
  }
  if (g.campaignId) return campaignNames.get(g.campaignId) ?? '(已删除活动)';
  if (g.ruleId) return '(已删除规则)';
  if (g.sourceType === 'promo') return ORPHAN_RULE_LABEL;
  return (g.sourceType ? BONUS_SOURCE_LABEL[g.sourceType] : undefined) ?? NO_CAMPAIGN_LABEL;
}

/** 有标签的那几种 `sourceType`(两列归属皆空时,来源列显示的就是它们的标签)。 */
export const LABELLED_SOURCE_TYPES = Object.keys(BONUS_SOURCE_LABEL);
/** 两列归属皆空、且 `sourceType` 认不出来 → 显示「非活动发放」。搜索要能反推出这一档。 */
export const UNLABELLED_SOURCE_TYPES = [...LABELLED_SOURCE_TYPES, 'promo'];

/**
 * 关键字命中了哪几档**兜底标签**(2026-09-09,服务端搜索接上来源列时补)。
 *
 * 服务端搜索按「屏幕上写着的那个词」解析 —— 规则名与活动名各自查表,而剩下三档
 * (`sourceType` 标签 / 规则发放(规则已不存在) / 非活动发放)是**算出来的**,
 * 库里没有这几个字。这里把「哪个词对应哪一档」算成纯数据,调用方再翻成 where。
 *
 * ⚠️ **「(已删除规则)」「(已删除活动)」故意不参与搜索**:那两个词是诊断,不是名字 ——
 * 要匹配它们得反查「外键指着的行不存在」,Prisma 表达不了,而运营也不会拿它当关键字搜。
 *
 * 三档都只在**两列归属皆空**的行上成立(有归属的行显示的是名字,不是标签),
 * 所以调用方拼 where 时必须带上 `campaignId: null, ruleId: null`。
 */
export function matchedSourceBuckets(q: string): {
  sourceTypes: string[];
  orphanRule: boolean;
  noCampaign: boolean;
} {
  const k = q.trim();
  if (!k) return { sourceTypes: [], orphanRule: false, noCampaign: false };
  return {
    sourceTypes: LABELLED_SOURCE_TYPES.filter((t) => BONUS_SOURCE_LABEL[t].includes(k)),
    orphanRule: ORPHAN_RULE_LABEL.includes(k),
    noCampaign: NO_CAMPAIGN_LABEL.includes(k),
  };
}
