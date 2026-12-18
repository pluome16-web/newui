'use client';

import Link from 'next/link';
import { siteShort } from '@/lib/siteTime';
import { useSiteTime } from '@/components/aurora/SiteTime';

import { useState } from 'react';
import { fromMinorUnits } from '@/lib/money';
import {
  GiftOutlined, CalendarOutlined, RocketOutlined, FireOutlined, AppstoreOutlined,
  NfggEgameOutlined, NfggLiveOutlined, NfggSportsOutlined, NfggFishingOutlined,
  NfggBoardcardOutlined, NfggLotteryOutlined, NfggCryptoIndexOutlined, NfggInhouseOutlined,
} from '@/components/ui/icons';
import { formatUsdCents } from '@/lib/money';
// 阶梯排序在纯层(与服务端同一个函数,有单测);前端不另写一份。
import { sortTieredVenues } from '@/lib/rebatePlayerView';
// 归属日 / 按天分组 / 当日汇总也在纯层 —— 手机端那一页调的是同一个函数(PRD §12)。
import { type RebateDetailRow } from '@/lib/rebateDetailSpec';
import { rebateDetailHref } from '@/components/aurora/promoRoutes';

// 共享给 VIP 中心页(/vip)与返水中心页(/rebate)的类型、格式化与基础组件。
// 两页都消费 /api/vip(view)+ /api/vip/rewards(rewards),各取所需切片。

// ---- types (mirror /api/vip + /api/vip/rewards; bigints arrive as strings) ----
export interface Tier {
  level: number; name: string;
  xpThresholdCents: string; levelUpCents: string; weeklyCents: string; monthlyCents: string;
  birthdayCents: string;
  // 周/月礼金双门槛(2026-09-05):经验 ∨ 充值,任一即发;0 = 那条不启用。
  weeklyXpThresholdCents: string; monthlyXpThresholdCents: string;
  weeklyDepositCents: string; monthlyDepositCents: string;
  dailyRebateCapCents: string;
}
// 返水比例表的三层(PRD §3.6,战役 T07):**一级类别 → 场馆行 → 费率**。
// 行的来源是后台场馆表里 `enabled` 的行,装配在服务端(`lib/rebatePlayerView`),
// 这里一个数都不算 —— 页面自己算一遍的形态是后台一个数、玩家页另一个数。
export interface RebateVenue {
  venueKey: string; venueName: string; categoryKey: string;
  rule: 'vendor' | 'subcat' | 'games';
  /** 「厂商 / 自建分类 / 指定游戏」——与后台同词。 */
  ruleLabel: string;
  /** 这一行进没进价目表。`false` = 此刻不计提(不是「返 0%」)。 */
  priced: boolean;
  mode: 'realtime' | 'daily'; pricing: 'matrix' | 'tiered';
  /** 阶梯行在「今日已打」为空时也为空(按 0 算出来的 0% 是错的)。 */
  myRateBps: number | null; tiers?: { minCents: number; bps: number }[];
  /** 今日在这个场馆的有效投注。**null = 没算或取不到**,原因看 `VipView.rebateLiveStatus`(返水第二期)。 */
  todayTurnoverCents: string | null;
  /** 阶梯:当前第几档(0 = 未达档);下一档门槛 / 还差多少 / 下一档比例;今天玩没玩。都由服务端算好。 */
  tierIndex: number | null;
  nextTierMinCents: number | null; toNextTierCents: string | null;
  nextTierBps: number | null;
  playedToday: boolean | null;
  /** 今日已返 / 昨日返(2026-09-11 返水页改版)。老接口没有这两列时按 0 显示。 */
  todayRebateCents?: string; yesterdayRebateCents?: string;
}
export interface RebateCategory { categoryKey: string; categoryLabel: string; venues: RebateVenue[] }
export interface VipView {
  enabled: boolean;
  level: number; xpCents: string; tiers: Tier[];
  nextTier: { level: number; name: string; xpThresholdCents: string } | null;
  toNextXpCents: string | null;
  rewardWager: Record<'levelUp' | 'weekly' | 'monthly' | 'birthday', { wagerX: number; expiryDays: number }>;
  stipend: { weeklyStipendDay: number; monthlyStipendDay: number; birthdayMinSetDays: number; weeklyEnabled: boolean; monthlyEnabled: boolean };
  /** **VIP 关着时也有**(PRD D-1:返水与 VIP 总开关脱钩)。 */
  rebateCategories: RebateCategory[];
  /** 返水开关关着 = 不再产生新的计提;已挣到的照常显示与领取。 */
  rebateAccrualStopped: boolean;
  /** 活动加成中的那一句(含「还剩多少额度」)。没有加成时为 null(那一行整个不出现)。 */
  rebateBoostNote: string | null;
  /** 全站定价模式(2026-09-11):决定返水页顶部条出不出现 —— 只有阶梯定价说上限,矩阵不出现(2026-09-12 删 VIP 进度)。 */
  rebatePricing: 'matrix' | 'tiered';
  /** 这个玩家等级的每日返水上限(分),'0' = 不限。与计提侧读同一个函数。 */
  dailyRebateCapCents: string;
  /** 次日场馆「今日已打」的取数状态:算了 / 没要(VIP 页不带 live=1)/ 取不到(返水第二期)。 */
  rebateLiveStatus: 'ok' | 'skipped' | 'failed';
  /** 服务端取数时刻(ISO)。「进度截至几点」用它,不用玩家电脑的钟。 */
  rebateAsOf: string;
  timezoneOffsetMin: number;
}
/** 返水明细一行。名字都由接口算好(`rebateLabelSpec.rebateDetailNames`),页面不拼:
 *  `groupName` 场馆当前名字 · `gameName` 实时行的游戏名(查不到 / 老记录 / 次日行为空)· `chipName` 筛选按钮名(撞名时带类别)。
 *
 *  **形状长在纯层**(2026-09-12):手机端那一页(`/rebate/detail`)与这里是**两套取数、一份口径**
 *  (PRD `2026-09-12-rebate-detail-page.md` §12)—— 类型各写一份的形态是加一个字段时只想起改一处。 */
export type RebateRow = RebateDetailRow;
export type RewardStatus = 'DIRECT' | 'ACTIVE' | 'COMPLETED' | 'EXPIRED' | 'CANCELLED';
export interface RewardRow {
  type: string; tierLevel: number; amountCents: string; periodKey: string; createdAt: string;
  status: RewardStatus; // 免打码直入 / 打码中 / 已转可提现 / 过期 / 取消(读关联 BonusGrant 实时状态)
  progressCents: string | null; requiredCents: string | null; convertedCents: string | null;
}
export interface RewardsData { rebateDetail: RebateRow[]; rewardRecords: RewardRow[] }

// ---- formatters ----
// (原来这里有个 `usd()`,各页拿它再拼一次 `$` —— 已收进 `money.formatUsdCents`,2026-08-30)
// 经验值与返水比例的写法**与后台奖励分块同一份**(2026-09-05):后台 360 抽屉现在也要
// 显示这两个数,各写一遍的形态就是同一个玩家在两个页面上看到两个数字 ——
// 那正是「美元五种写法」那次事故的形状(2026-08-30)。实现在纯层,那边有单测。
import { xpDisplay as xp, rateBpsPct as pct, WEEKDAY_CN, REWARD_LABEL as LABELS, rewardStatusText, stipendGateText } from '@/lib/playerRewardsSpec';
export { xp, pct, stipendGateText };
// "MM-DD HH:mm"(逐笔实时返水的到账时刻,**站点时区**)。
export const fmtDateTime = (iso: string, tzOffsetMin: number) => {
  const d = new Date(iso);
  // 勘误(2026-08-12,ADR-42 批四):这里原来手写本地取值 —— 既是**设备时区**,
  // 又因为不含 `toLocale` 任何字样而躲过了按关键词列出来的落点清单。
  // 现在由调用方传入站点时区,统一走 `siteShort`。
  return siteShort(d, tzOffsetMin);
};
export const WEEKDAYS = WEEKDAY_CN;
export const REWARD_LABEL = LABELS;

// 礼金状态 → 展示文案 + 颜色。读关联 BonusGrant 的实时状态(打码/转真金唯一事实源):
// 免打码直入、打码中(带进度)、已转可提现、过期作废、已取消。
const REWARD_STATUS_COLOR: Record<string, string> = {
  DIRECT: 'var(--au-up)', COMPLETED: 'var(--au-up)', EXPIRED: 'var(--au-down)', CANCELLED: 'var(--au-sub)',
};
export function rewardStatusView(r: RewardRow): { text: string; color: string } {
  // **文案在纯层**(`rewardStatusText`),后台 360 抽屉念的是同一句(2026-09-05,T14);
  // 这里只补玩家端的颜色令牌 —— 后台用的是 antd 的 Tag 色,颜色本来就不该共用。
  return { text: rewardStatusText(r), color: REWARD_STATUS_COLOR[r.status] ?? 'var(--au-tag)' };
}
export const REWARD_ICON: Record<string, typeof GiftOutlined> = { LEVEL_UP: RocketOutlined, WEEKLY: CalendarOutlined, MONTHLY: CalendarOutlined, BIRTHDAY: GiftOutlined };

// ---- shared layout primitives ----
export function Section({ title, icon, sub, children, className = '' }: { title: string; icon: React.ReactNode; sub?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`glass rounded-3xl p-5 sm:p-6 ${className}`}>
      <div className="mb-3 flex items-center gap-2">
        <span className="pc-sec-ic" style={{ color: 'var(--au-tag)' }}>{icon}</span>
        <h2 className="text-base font-bold" style={{ color: 'var(--au-ink)' }}>{title}</h2>
        {sub && <span className="ml-auto hidden text-xs sm:block" style={{ color: 'var(--au-sub)' }}>{sub}</span>}
      </div>
      {children}
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return <p className="py-6 text-center text-sm" style={{ color: 'var(--au-sub)' }}>{text}</p>;
}

// ── 返水比例表:三层(PRD §3.6,战役 T07)──────────────────────────────────────
//   一级类别 → 该一级下的场馆行(带「厂商 / 自建分类 / 指定游戏」标记)→ 费率。
//
// **行由服务端给全,这里不筛也不算**:哪几行出现、每行多少费率、阶梯落在哪一档,
// 全部来自 `/api/vip` 的 `rebateCategories`(装配在 `lib/rebatePlayerView`,那里有单测)。
// 页面自己再判一次的形态是后台一个数、玩家页另一个数,而两处代码单看都对。
//
// 一级下没有任何启用场馆行时,那个一级**整个不出现**(PO 2026-09-07 定的 Q6 子题)——
// 这条是服务端的结构保证(分组由行长出来),这里不需要、也不许再补一层过滤。
export function RebateTable({ view, detailLinks }: { view: VipView; detailLinks?: boolean }) {
  const cats = view.rebateCategories;
  const stopped = view.rebateAccrualStopped;
  // 类别切换(2026-09-11 返水页改版):手机左侧图标列、电脑顶部一行胶囊,示意图
  // `docs/prototypes/2026-09-11-rebate-redesign.html`。
  // 类别内的顺序:**等级定价不动**(与后台返水规则页行序一致,见 `buildRebateCategories`);
  // **阶梯模式按冲档远近排**(返水第二期 PRD §3.4,PO D-3 = A):打过的在前、离下一档近的最前 ——
  // 玩家在阶梯模式下的问题是「在哪打最划算」。比例表只在返水页渲染;360 抽屉仍是后台行序。
  const [cat, setCat] = useState<string | null>(null);
  const [showUnpriced, setShowUnpriced] = useState(false);
  if (cats.length === 0) {
    return (
      <Section title="返水比例" icon={<FireOutlined />} sub="有效投注自动计提返水,满门槛可领取">
        {stopped && <StoppedNote />}
        <p className="p-2 text-sm" style={{ color: 'var(--au-sub)' }}>本站还没有配置返水场馆,暂时不会产生返水。</p>
      </Section>
    );
  }
  const cur = cats.find((c) => c.categoryKey === cat) ?? cats[0];
  const priced = (view.rebatePricing === 'tiered' ? sortTieredVenues(cur.venues) : cur.venues).filter((v) => v.priced);
  const unpriced = cur.venues.filter((v) => !v.priced);
  const levelLabel = view.enabled ? `VIP ${view.level}` : null;
  const pick = (k: string) => { setCat(k); setShowUnpriced(false); };
  return (
    <Section className="nfgg-rebate-table" title="返水比例" icon={<FireOutlined />} sub="按游戏所属场馆计提;实时逐笔或次日结算">
      {stopped && <StoppedNote />}
      {/* 活动加成(批 4b)。**下面每张卡显示的比例已经是加成后的** ——
          这一行说的是「为什么比平时高」以及「还剩多少」,不是另一个数。 */}
      <BoostNote note={view.rebateBoostNote} />
      {/* 电脑(2026-09-23 PC 改版,原型 `NFGG-PC-优惠中心` 返水页的 `.vcat`):**所有类别上下铺开**,
          每类一个小标题 + 两列场馆卡。勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 9 条):
          原来电脑端是网格上方一行类别胶囊、一次只看一类,照原型改成全部铺开;卡片还是同一个
          `VenueRateCard`(阶梯走 `TieredVenueCard`),一张卡都没另写。手机那一半(左侧图标列)不动。 */}
      <div className="pc-vcats hidden lg:block">
        {cats.map((c) => <DesktopRebateCategory key={c.categoryKey} c={c} view={view} />)}
      </div>
      <div className="flex gap-2.5 lg:hidden">
        {cats.length >= 2 && (
          // 手机:左侧 66px 图标列,与游戏厅手机端同一个基元;桌面由 `.au-halls` 自己的媒体查询藏掉。
          <nav aria-label="返水类别" className="au-halls nfgg-rebate-rail">
            {cats.map((c) => <RebateCatButton key={c.categoryKey} c={c} active={c.categoryKey === cur.categoryKey} onPick={pick} />)}
          </nav>
        )}
        <div className="min-w-0 flex-1 space-y-2.5">
          {/* 这里原来有一行「类别名 · N 个场馆」,2026-09-11 PO 定删掉(两端都删):当前类别在电脑端的
              胶囊、手机端的左侧图标列上已经高亮着,手机图标列上还带着场馆数 —— 同一件事一屏说两遍。 */}
          {priced.length > 0 ? (
            <div className="items-start gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
              {priced.map((v) => <VenueRateCard key={v.venueKey} v={v} stopped={stopped} live={view.rebateLiveStatus} levelLabel={levelLabel} detailLinks={detailLinks} />)}
            </div>
          ) : (
            <p className="p-2 text-sm" style={{ color: 'var(--au-sub)' }}>这个类别下的场馆都还没设比例,暂时不会产生返水。</p>
          )}
          {/* 没设比例的场馆收在最后,默认收起:它们不返水,铺在前面只会让玩家以为在那里玩也算。 */}
          {unpriced.length > 0 && (
            <>
              <button type="button" aria-expanded={showUnpriced} onClick={() => setShowUnpriced(!showUnpriced)}
                className="w-full rounded-2xl border border-dashed px-3 py-2 text-xs" style={{ borderColor: 'var(--au-hair)', color: 'var(--au-sub)' }}>
                {showUnpriced ? '收起未设比例的场馆 ▴' : `还有 ${unpriced.length} 个场馆暂未设比例(不返水) ▾`}
              </button>
              {showUnpriced && (
                <div className="items-start gap-2.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
                  {unpriced.map((v) => <VenueRateCard key={v.venueKey} v={v} stopped={stopped} live={view.rebateLiveStatus} levelLabel={levelLabel} detailLinks={detailLinks} />)}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </Section>
  );
}

/** 电脑端的一个返水类别:小标题 + 两列场馆卡;没设比例的场馆收在这一类最后、默认收起(与手机同一个口径)。 */
function DesktopRebateCategory({ c, view }: { c: RebateCategory; view: VipView }) {
  const [showUnpriced, setShowUnpriced] = useState(false);
  const stopped = view.rebateAccrualStopped;
  const priced = (view.rebatePricing === 'tiered' ? sortTieredVenues(c.venues) : c.venues).filter((v) => v.priced);
  const unpriced = c.venues.filter((v) => !v.priced);
  return (
    <section className="pc-vcat">
      <h4>{c.categoryLabel}</h4>
      {priced.length > 0 ? (
        <div className="pc-vgrid">
          {priced.map((v) => <DesktopVenueCard key={v.venueKey} v={v} stopped={stopped} live={view.rebateLiveStatus} />)}
        </div>
      ) : (
        <p className="pc-vcat-empty">这个类别下的场馆都还没设比例,暂时不会产生返水。</p>
      )}
      {unpriced.length > 0 && (
        <>
          <button type="button" className="pc-vcat-more" aria-expanded={showUnpriced} onClick={() => setShowUnpriced(!showUnpriced)}>
            {showUnpriced ? '收起未设比例的场馆 ▴' : `还有 ${unpriced.length} 个场馆暂未设比例(不返水) ▾`}
          </button>
          {showUnpriced && (
            <div className="pc-vgrid">
              {unpriced.map((v) => <DesktopVenueCard key={v.venueKey} v={v} stopped={stopped} live={view.rebateLiveStatus} />)}
            </div>
          )}
        </>
      )}
    </section>
  );
}

/**
 * 电脑端场馆卡(2026-09-23 PO 定电脑端严格照 PC 原型 `.vcard`):一行「场馆名 · 结算方式 · 定价 … 比例」,
 * 下面「今日已打 / 今日已返」,阶梯场馆再加进度条与「再打 $X 升到 Y% 这一档」。
 * **数全部来自同一份 `RebateVenue`**(服务端算好的当前档 / 下一档 / 差额),这里只换画法,不另算。
 * 与手机卡(`VenueRateCard` / `TieredVenueCard`)刻意不同的两处:
 *   · 原型没有「明细 ›」与档位表 —— 电脑端看明细走左竖栏「└ 返水明细」;
 *   · 成员规则标记(厂商 / 分类)**不显示**:PO 2026-09-11 定删(`test/rebatePage.test.ts` 钉着),原型写了,已报待定。
 */
function DesktopVenueCard({ v, stopped, live }: { v: RebateVenue; stopped: boolean; live: VipView['rebateLiveStatus'] }) {
  const tiers = v.tiers ?? [];
  const tiered = v.pricing === 'tiered' && tiers.length > 0;
  const realtime = v.mode === 'realtime';
  const known = live === 'ok' && v.todayTurnoverCents != null;
  const today = BigInt(v.todayTurnoverCents ?? '0');
  const played = v.playedToday ?? today > 0n;
  const rate = !v.priced ? null
    : tiered ? (v.tierIndex ? pct(v.myRateBps ?? 0) : `${pct(tiers[0].bps)} 起`)
    : pct(v.myRateBps ?? 0);
  const bar = v.priced && tiered && known && v.nextTierMinCents != null ? tierBarWidth(v) : null;
  return (
    <div className="pc-vcard">
      <div className="pc-vh">
        <span className="min-w-0 truncate">{v.venueName}</span>
        <small>{realtime ? '实时' : '日结'}{v.priced ? ` · ${tiered ? '阶梯' : '固定'}` : ''}</small>
        <span className="pc-rate" data-na={rate === null || undefined}>{rate ?? '暂未定价'}</span>
      </div>
      {!v.priced ? (
        <div className="pc-hint">此刻不计提 —— 不是返 0%,是这一档还没定价</div>
      ) : !realtime && live === 'failed' ? (
        <div className="pc-hint">今日数据暂时取不到,稍后再看</div>
      ) : !realtime && !known ? (
        <div className="pc-hint">今日流水明天结算</div>
      ) : !played ? (
        <div className="pc-hint">今日未打</div>
      ) : (
        <>
          <div className="pc-vm">
            <span>今日已打 <b>{formatUsdCents(v.todayTurnoverCents ?? '0')}</b></span>
            {realtime
              ? <span>今日已返 <b>{formatUsdCents(v.todayRebateCents ?? '0')}</b></span>
              : <span>昨日已返 <b>{formatUsdCents(v.yesterdayRebateCents ?? '0')}</b></span>}
          </div>
          {bar !== null && <div className="pc-vbar2" aria-hidden><i style={{ width: `${bar}%` }} /></div>}
          {tiered && known && !stopped && (
            v.nextTierMinCents == null
              ? <div className="pc-hint">已到最高档,今天全部流水按 <b>{pct(v.myRateBps ?? 0)}</b> 返</div>
              : <div className="pc-hint">再打 <b>{formatUsdCents(v.toNextTierCents ?? '0')}</b> 升到 <b>{pct(v.nextTierBps ?? 0)}</b> 这一档</div>
          )}
        </>
      )}
    </div>
  );
}

/** 手机分类图标与 NFGG 优惠原型同源；桌面不渲染这根竖栏。 */
const EMOJI_HEAD = /^\p{Extended_Pictographic}[️‍]*/u;
const REBATE_CATEGORY_ART: Record<string, { icon: React.ReactNode; gradient: string }> = {
  egame: { icon: <NfggEgameOutlined />, gradient: 'linear-gradient(140deg,#2F6BFF,#22B8E6)' },
  live: { icon: <NfggLiveOutlined />, gradient: 'linear-gradient(140deg,#E5397A,#F0902B)' },
  sports: { icon: <NfggSportsOutlined />, gradient: 'linear-gradient(140deg,#0E9F6E,#5BD99A)' },
  fishing: { icon: <NfggFishingOutlined />, gradient: 'linear-gradient(140deg,#0891B2,#38BDF8)' },
  boardcard: { icon: <NfggBoardcardOutlined />, gradient: 'linear-gradient(140deg,#8B5CF6,#EC4899)' },
  lottery: { icon: <NfggLotteryOutlined />, gradient: 'linear-gradient(140deg,#F59E0B,#EF4444)' },
  cryptoindex: { icon: <NfggCryptoIndexOutlined />, gradient: 'linear-gradient(140deg,#B68A00,#8ABF3E)' },
  inhouse: { icon: <NfggInhouseOutlined />, gradient: 'linear-gradient(140deg,#5B3DF6,#2F6BFF)' },
};

function RebateCatButton({ c, active, onPick }: { c: RebateCategory; active: boolean; onPick: (k: string) => void }) {
  const m = c.categoryLabel.match(EMOJI_HEAD);
  const emoji = m ? m[0] : null;
  const text = (emoji ? c.categoryLabel.slice(emoji.length) : c.categoryLabel).trim() || c.categoryLabel;
  const art = REBATE_CATEGORY_ART[c.categoryKey];
  return (
    <button type="button" className="au-hall" data-active={active} aria-pressed={active} onClick={() => onPick(c.categoryKey)}>
      <span className="au-hall-ic" style={art ? { background: art.gradient } : undefined}>
        {art?.icon ?? (emoji ? <span aria-hidden>{emoji}</span> : <AppstoreOutlined />)}
      </span>
      <span className="au-hall-tx" title={text}>{text}</span>
      <span className="au-hall-n">{c.venues.filter((v) => v.priced).length}</span>
    </button>
  );
}

// 返水开关关着时的那一句。**「今日已打」照显示**(PRD §3.3):停的是新计提,
// 玩家今天已经打出来的流水是事实,藏起来他会以为连打过的都不算了。
function StoppedNote() {
  return (
    <div className="mb-3 rounded-2xl px-3.5 py-2.5 text-xs" style={{ background: 'var(--au-chip)', color: 'var(--au-sub)' }}>
      <b style={{ color: 'var(--au-down)' }}>返水已停止计提</b> —— 之后的投注不再产生新的返水;
      已经挣到的照常显示,也照样能领。下面的比例与「今日已打」仍按实际数据显示。
    </div>
  );
}

/**
 * 活动加成中的那一句(批 4b)。**没有加成时整行不出现** —— 常年挂一条「当前无加成」
 * 的横幅,真有加成时没人会注意到(与后台健康行同一条判据)。
 *
 * 措辞由服务端给(单源 `promoBoostSpec.boostPlayerLine`),这里只负责画:
 * 页面自己拼一句的形态是同一件事在玩家页与后台说两个数。
 *
 * 2026-09-12 汇流搬迁:远端那条线把它加在 `src/app/(member)/vip/shared.tsx`,
 * 而本地这条线已把这个文件搬到 `(promo)`(优惠中心改版)。逐处搬过来,不是重写。
 */
function BoostNote({ note }: { note: string | null }) {
  if (!note) return null;
  return (
    // ⚠️ **不要在这里再加一句「活动加成中」** —— `boostPlayerLine` 的第一句就是
    // 「活动「X」加成中:…」,加了会变成「活动加成中 —— 活动「X」加成中:…」。
    <div
      className="mb-3 rounded-2xl px-3.5 py-2.5 text-xs"
      style={{ background: 'var(--au-chip)', color: 'var(--au-ink)', borderLeft: '3px solid var(--au-up)' }}
    >
      {note}
    </div>
  );
}

// 一张场馆卡片(2026-09-11 改版):主数字是比例;**不再显示「厂商 / 自建分类 / 指定游戏」标记**(PO 定)。
//   · 实时场馆:当天就有结算行 →「今日有效投注 / 今日已返」都是真实数字;
//   · 次日场馆:当天没有结算行,「今日有效投注」取**实时汇总**(返水第二期,与次日结算同一个函数)
//     →「今日有效投注 $X · 明天结算」+「昨日返」;取不到就明说取不到。**不写预计返水**(PO 决定 1);
//   · 阶梯:整张换成 `TieredVenueCard`(冲档进度)。
/**
 * 场馆卡片上的「明细 ›」—— **只在手机**:跳独立页并带上场馆筛选。
 * 勘误(2026-09-23):原来电脑端还有一个落点(滚到本页内嵌明细区);PO 定电脑端照 PC 原型不内嵌明细,
 * 原型的场馆卡片上也没有「明细 ›」,那个落点随之删除。电脑端看明细走左侧竖栏「└ 返水明细」与「累计返水」卡上的「明细 ›」。
 */
function VenueDetailLink({ venueKey }: { venueKey: string }) {
  return <Link href={rebateDetailHref(venueKey)} className="shrink-0 font-semibold lg:hidden" style={{ color: 'var(--au-tag)' }}>明细 ›</Link>;
}

function VenueRateCard({ v, stopped, live, levelLabel, detailLinks }: {
  v: RebateVenue; stopped: boolean; live: VipView['rebateLiveStatus']; levelLabel: string | null; detailLinks?: boolean;
}) {
  const tiered = v.pricing === 'tiered' && !!v.tiers && v.tiers.length > 0;
  const realtime = v.mode === 'realtime';
  if (v.priced && tiered) return <TieredVenueCard v={v} stopped={stopped} live={live} detailLinks={detailLinks} />;
  return (
    <div className="nfgg-rebate-venue flex flex-col gap-2 rounded-2xl p-3.5" style={{ background: 'var(--au-chip)', border: '1px solid var(--au-hair)',marginBottom:"15px" }}>
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold" style={{ color: 'var(--au-ink)' }}>{v.venueName}</span>
        {v.priced && <span className="au-cap shrink-0">{realtime ? '实时' : '次日'}</span>}
      </div>
      {v.priced ? (
        <div className="flex flex-wrap items-baseline gap-2">
          <span className="font-mono text-2xl font-extrabold tabular-nums" style={{ color: 'var(--au-tag)' }}>{pct(v.myRateBps ?? 0)}</span>
          <span className="text-xs" style={{ color: 'var(--au-sub)' }}>{levelLabel ? `我的比例 · ${levelLabel}` : '我的比例'}</span>
        </div>
      ) : (
        // 「还没进价目表」和「返 0%」是两回事:前者整个不计提,连今日已打都不会记。
        // 写成 0% 的话玩家会以为自己在这里打的流水有在算,只是比例低。
        <span className="text-sm" style={{ color: 'var(--au-sub)' }}>暂无返水(这个场馆还没设比例)</span>
      )}
      {v.priced && (
        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs" style={{ color: 'var(--au-sub)' }}>
          {realtime ? (
            <>
              <span>今日有效投注 <b className="font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{formatUsdCents(v.todayTurnoverCents ?? '0')}</b></span>
              <span>今日已返 <b className="font-mono tabular-nums" style={{ color: 'var(--au-amt)' }}>{formatUsdCents(v.todayRebateCents ?? '0')}</b></span>
            </>
          ) : (
            <>
              <span>
                {live === 'ok' && v.todayTurnoverCents != null
                  ? <>今日有效投注 <b className="font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{formatUsdCents(v.todayTurnoverCents)}</b> · 明天结算</>
                  : live === 'failed' ? '今日有效投注暂时取不到' : '今日流水明天结算'}
              </span>
              <span>昨日返 <b className="font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{formatUsdCents(v.yesterdayRebateCents ?? '0')}</b></span>
            </>
          )}
        </div>
      )}
      {v.priced && (
        <div className="flex items-center justify-between gap-2 border-t pt-2 text-xs" style={{ borderColor: 'var(--au-hair)', color: 'var(--au-sub)' }}>
          <span>{realtime ? '下注结算后即到可领取' : '每天次日到可领取'}</span>
          {detailLinks && <VenueDetailLink venueKey={v.venueKey} />}
        </div>
      )}
    </div>
  );
}

// 阶梯场馆卡片(返水第二期,照已批示意图「阶梯定价」一节;PRD §3.3)。
//   主角是冲档进度:「今日 $X · 下一档 $Z」+ 进度条 +「再打 $X,今天全部流水按 Y% 返」——
//   阶梯是**整天**按达到的档算、不是分段算,冲上一档前面打的也跟着提档,那句话要把这点说出来。
//   · 今天没玩:整张变淡,只写起返门槛与最高比例(示意图 PG 那张);
//   · 取不到:明说取不到,**不画进度、不说当前档**(按 0 算出来的「未达档」正是这一期修的缺陷);
//   · 档位表默认收起,点开逐档、已达到的打勾;展开用网格行 1fr↔0fr,减少动效下不做动画。
function TieredVenueCard({ v, stopped, live, detailLinks }: {
  v: RebateVenue; stopped: boolean; live: VipView['rebateLiveStatus']; detailLinks?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const tiers = v.tiers ?? [];
  const known = live === 'ok' && v.todayTurnoverCents != null && v.myRateBps != null;
  if (known && v.playedToday === false && tiers.length > 0) {
    return (
      <div className="nfgg-rebate-venue flex flex-col gap-1 rounded-2xl border border-dashed p-3.5" style={{ borderColor: 'var(--au-hair)' }}>
        <div className="flex items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold" style={{ color: 'var(--au-sub)' }}>{v.venueName}</span>
          <span className="shrink-0 text-xs" style={{ color: 'var(--au-sub)' }}>今天还没玩</span>
        </div>
        <p className="text-xs" style={{ color: 'var(--au-sub)' }}>
          满 {formatUsdCents(tiers[0].minCents)} 起返 {pct(tiers[0].bps)},最高 {pct(tiers[tiers.length - 1].bps)}
        </p>
      </div>
    );
  }
  return (
    <div className="nfgg-rebate-venue flex flex-col gap-2 rounded-2xl p-3.5" style={{ background: 'var(--au-chip)', border: '1px solid var(--au-hair)' }}>
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-sm font-semibold" style={{ color: 'var(--au-ink)' }}>{v.venueName}</span>
        {known ? (
          <span className="shrink-0 font-mono text-xs font-bold tabular-nums" style={{ color: 'var(--au-tag)' }}>
            {v.tierIndex ? `第 ${v.tierIndex} 档 · ${pct(v.myRateBps ?? 0)}` : '未达档 · 0%'}
          </span>
        ) : (
          <span className="au-cap shrink-0">次日·阶梯</span>
        )}
      </div>
      {known ? <TierProgress v={v} stopped={stopped} /> : (
        <p className="text-xs" style={{ color: 'var(--au-sub)' }}>
          {live === 'failed' ? '今日进度暂时取不到,稍后刷新' : '今日进度暂未计算'}
        </p>
      )}
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className="self-start text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>
        {tiers.length} 个档位 {open ? '▴' : '▾'}
      </button>
      {/* 被动画的这一层不许有 padding(border-box 下是高度下限,收不到 0);间距挂在里层。 */}
      <div className="grid transition-[grid-template-rows] duration-200 motion-reduce:transition-none"
        style={{ gridTemplateRows: open ? '1fr' : '0fr' }} aria-hidden={!open}>
        <div className="min-h-0 overflow-hidden">
          <div className="space-y-1">
            {tiers.map((tr, i) => {
              const hit = known && v.tierIndex != null && i < v.tierIndex;
              return (
                <div key={i} className="flex items-center justify-between text-xs" style={{ color: hit ? 'var(--au-ink)' : 'var(--au-sub)' }}>
                  <span>满 {formatUsdCents(tr.minCents)}</span>
                  <span className="font-mono tabular-nums" style={{ color: hit ? 'var(--au-tag)' : 'var(--au-sub)', fontWeight: hit ? 700 : 400 }}>{pct(tr.bps)}{hit ? ' ✓' : ''}</span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2 border-t pt-2 text-xs" style={{ borderColor: 'var(--au-hair)', color: 'var(--au-sub)' }}>
        <span>次日到账 · 昨日返 <b className="font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{formatUsdCents(v.yesterdayRebateCents ?? '0')}</b></span>
        {detailLinks && <VenueDetailLink venueKey={v.venueKey} />}
      </div>
    </div>
  );
}

// ── 顶部那一条(2026-09-11 返水页改版)─────────────────────────────────────
//   · 阶梯定价:放**每日上限与重置时间** —— 这个模式下等级不影响比例,只决定上限。
//   · 等级定价(矩阵):**整条不出现**。
//
// ⚠️ **2026-09-12 用户定:返水页删除 VIP 进度模块**(2026-09-14 在 master 上落地 —— 当日那版
// 留在一条未合入的分支上,没有生效)。等级定价那一支原来画的是
// 「VIP N · 进度条 · 还差 X 经验升 VIP N+1 · 查看 VIP ›」,整支删除 ——
// 返水页只说返水,升级进度归 VIP 页(优惠中心的「VIP」标签,底部 Tab 与左竖栏都到得了)。
// **这不是漏了,别顺手加回来**:要加回来先回答「它与 VIP 页那份是不是一屏两处」。
// 阶梯那一支**一个字没动** —— 它说的是「今日返水上限」,不是 VIP 进度
//(括号里那句「VIP N · 等级只影响上限」是在解释上限,不是进度)。
// 这一条**不是整卡入口**(个人中心起就有的规矩)。
export function RebateModeStrip({ view }: { view: VipView }) {
  if (view.rebateCategories.length === 0) return null;
  if (view.rebatePricing === 'tiered') {
    const cap = BigInt(view.dailyRebateCapCents || '0');
    return (
      <div className="glass flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-2xl px-4 py-3 text-xs" style={{ color: 'var(--au-sub)' }}>
        <span>
          {cap > 0n
            ? <>今日返水上限 <b className="font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{formatUsdCents(cap)}</b></>
            : '今日返水不设上限'}
          {view.enabled ? `(VIP ${view.level} · 等级只影响上限)` : ''}
        </span>
        <span>
          今日 24:00(站点时间)重置 · 阶梯返水次日结算
          {/* 取数时刻来自服务端(`rebateAsOf`),页面只在打开时取一次数 —— 写明截至几点,不假装是实时的。 */}
          {view.rebateLiveStatus === 'ok' ? ` · 进度截至 ${fmtDateTime(view.rebateAsOf, view.timezoneOffsetMin).slice(6)}` : ''}
        </span>
      </div>
    );
  }
  // 等级定价:这里曾经是 VIP 等级进度条(见上方说明),2026-09-12 用户定删除,整条不出现。
  return null;
}

// 冲档进度(阶梯卡片的主角,返水第二期)。当前档、下一档、差额、下一档比例**全部由服务端算好**
// (`rebatePlayerView.tierProgress`,有单测),这里只画 —— 页面自己推一遍的形态是两处各有一个档。
//   · 进度条从「当前档门槛」画到「下一档门槛」;已到最高档画满、不标下一档;
//   · 进度条是装饰(`aria-hidden`),读屏读旁边那句话;
//   · 返水停了不说那句话:让玩家为一个不会发的档去追打是误导(现有规矩)。
/** 冲档进度条宽度(%):从「当前档门槛」画到「下一档门槛」,已到最高档画满。
 *  手机阶梯卡(`TierProgress`)与电脑场馆卡(`DesktopVenueCard`)**共用这一份**,两端的条不会画得不一样。 */
function tierBarWidth(v: RebateVenue): number {
  const tiers = v.tiers ?? [];
  const idx = v.tierIndex ?? 0;
  const today = BigInt(v.todayTurnoverCents ?? '0');
  if (v.nextTierMinCents == null) return 100;
  const from = idx > 0 ? BigInt(tiers[idx - 1].minCents) : 0n;
  const to = BigInt(v.nextTierMinCents);
  // 只用来画进度条宽度(比例,不是金额),转 Number 是安全的。
  return Math.min(100, Math.max(0, Number(((today - from) * 1000n) / (to > from ? to - from : 1n)) / 10));
}

function TierProgress({ v, stopped }: { v: RebateVenue; stopped: boolean }) {
  const top = v.nextTierMinCents == null;
  const width = tierBarWidth(v);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-xs" style={{ color: 'var(--au-sub)' }}>
        <span>今日 <b className="font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{formatUsdCents(v.todayTurnoverCents ?? '0')}</b></span>
        {!top && <span>下一档 <b className="font-mono tabular-nums" style={{ color: 'var(--au-ink)' }}>{formatUsdCents(v.nextTierMinCents as number)}</b></span>}
      </div>
      <div aria-hidden className="h-1.5 overflow-hidden rounded-full" style={{ background: 'var(--au-hair)' }}>
        <i className="block h-full rounded-full" style={{ width: `${width}%`, background: 'linear-gradient(90deg, var(--au-acc-from), var(--au-acc-to))' }} />
      </div>
      {!stopped && (
        <p className="text-xs" style={{ color: 'var(--au-sub)' }}>
          {top
            ? <>已到最高档,<b style={{ color: 'var(--au-ink)' }}>今天全部流水</b>按 <b className="font-mono" style={{ color: 'var(--au-tag)' }}>{pct(v.myRateBps ?? 0)}</b> 返</>
            : <>再打 <b className="font-mono tabular-nums" style={{ color: 'var(--au-tag)' }}>{formatUsdCents(v.toNextTierCents ?? '0')}</b>,<b style={{ color: 'var(--au-ink)' }}>今天全部流水</b>按 <b className="font-mono" style={{ color: 'var(--au-tag)' }}>{pct(v.nextTierBps ?? 0)}</b> 返</>}
        </p>
      )}
    </div>
  );
}

// 勘误(2026-09-23):这里原有电脑端内嵌的 `RebateDetail`(最近 300 条 + 前端分页),PO 定电脑端照 PC 原型不内嵌明细,
// 组件与它的两个常量一并删除;明细只剩 `/rebate/detail` 一处,两端共用下面两块渲染。

// ── 明细的两块渲染,**两端共用**(2026-09-12 抽出)─────────────────────────────
// 明细页 `/rebate/detail`(两端同一页)画的行都走这里。各写一遍的形态是
// 「同一个视觉元素两处各画一遍」—— 项目里那次实拍教训:全站 5 处画头像圆,
// 只有 2 处读了 `avatarUrl`,每一处单看都对,错在少了一个分支。

/** 一天的分组标题 + 当日汇总。`totalCents` 由纯层算好(`groupRebateByDay`)。
 *  电脑端明细页专用(手机那一支有自己的行),画法照 PC 原型 `.day .dh`:「MM-DD · 站点时间 UTC+8 … 当日合计 $X」。 */
export function RebateDayHeader({ day, totalCents }: { day: string; totalCents: bigint }) {
  const t = useSiteTime();
  return (
    <div className="pc-dh">
      <span>{day.slice(5)} · 站点时间 {t.tzLabel}</span>
      <span>当日合计 <b>{formatUsdCents(totalCents)}</b></span>
    </div>
  );
}

/** 明细行左侧的小图标(原型 `.fi .ic` 用 emoji;PO 2026-09-23 定电脑端照原型)。按场馆键散列,同一场馆每次同一个。 */
const ROW_EMOJI = ['🎰', '🃏', '🀄', '🚀', '🎲', '🐟', '⚽'];
function rowEmoji(key: string): string {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return ROW_EMOJI[h % ROW_EMOJI.length];
}

/** 明细一行(电脑端,原型 `.fi`:图标 · 两行文字 · 金额 + 计提方式)。 */
export function RebateRowItem({ row: r }: { row: RebateRow }) {
  const t = useSiteTime();
  // 实时=逐笔(显示到分钟),日结=按日汇总(整天一行)。日期已经在分组标题上,这里只写时刻。
  const when = r.mode === 'daily' ? '全天' : fmtDateTime(r.at, t.tzOffsetMin).slice(6);
  const daily = r.mode !== 'realtime';
  return (
    <div className="pc-fi">
      <span className="pc-fi-ic" aria-hidden>{rowEmoji(r.groupKey)}</span>
      <div className="pc-fi-t">
        {/* 实时行写游戏名、次日行写场馆(厂商)名 —— 游戏名为空时回落场馆名(PRD `venue-name-vendor-only` §3.3)。 */}
        <b>{r.gameName ?? r.groupName}</b>
        <small>
          {when} · {r.turnoverCents != null ? <>{`有效投注 ${formatUsdCents(r.turnoverCents)}`} × {pct(r.rateBps)}</> : pct(r.rateBps)} · {daily ? '日结' : '实时'}
        </small>
      </div>
      <span className="pc-fi-amt">+{formatUsdCents(r.rebateCents)}<small>{daily ? '次日汇总' : '即时计提'}</small></span>
    </div>
  );
}
