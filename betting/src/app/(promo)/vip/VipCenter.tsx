'use client';

import { useCallback, useEffect, useState } from 'react';
import { BonusPanel } from '@/components/BonusPanel';
import Link from 'next/link';
import {
  GiftOutlined,
  NfggMedalOutlined, NfggUpgradeOutlined, NfggWeekCalendarOutlined,
  NfggMonthCalendarOutlined, NfggCakeOutlined, NfggShieldOutlined,
} from '@/components/ui/icons';
import { PromoIntro } from '@/components/aurora/PromoNav';
import {
  xp, REWARD_LABEL, REWARD_ICON, rewardStatusView,
  Section, Empty, type VipView, type RewardsData, type Tier,
} from './shared';
import { vipBenefitRows, stipendRuleLine, VIP_HEADLINE_KEYS } from '@/lib/playerRewardsSpec';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { formatUsdCents } from '@/lib/money';
import { NfggStateCard } from '@/components/aurora/NfggStateCard';
import { openComingSoon } from '@/components/aurora/MobileFeedback';

export function VipCenter() {
  const [view, setView] = useState<VipView | null>(null);
  const [rewards, setRewards] = useState<RewardsData | null>(null);
  const [viewFailed, setViewFailed] = useState(false);
  const [rewardsFailed, setRewardsFailed] = useState(false);

  const load = useCallback(async () => {
    const [viewResult, rewardsResult] = await Promise.allSettled([
      fetch('/api/vip').then((r) => r.json()),
      fetch('/api/vip/rewards', { cache: 'no-store' }).then((r) => r.json()),
    ]);
    if (viewResult.status === 'fulfilled' && viewResult.value.ok) {
      setView(viewResult.value.data);
      setViewFailed(false);
    } else {
      setViewFailed(true);
    }
    if (rewardsResult.status === 'fulfilled' && rewardsResult.value.ok) {
      setRewards(rewardsResult.value.data);
      setRewardsFailed(false);
    } else {
      setRewardsFailed(true);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  if (!view && viewFailed) return <Shell><NfggStateCard tone="error" title="VIP 信息加载失败" description="当前无法读取等级、经验与权益，请检查网络后重试。" actionLabel="重新加载" onAction={load} /></Shell>;
  if (!view) return <Shell><Skeleton /></Shell>;
  if (!view.enabled) return <Shell><NfggStateCard title="VIP 俱乐部暂未开放" description="当前站点没有开放 VIP 升级与权益，开放后会在这里显示等级和礼金。" /></Shell>;

  return (
    <Shell>
      <LevelCard view={view} />
      <div className="lg:hidden">
        <MobileBenefitAccordion view={view} />
      </div>
      <div className="hidden lg:block">
        <DesktopTierLadder view={view} />
      </div>
      <DesktopMyBonus />
      <Link href="/bonus" className="nfgg-vip-bonus-entry glass-thin flex items-center gap-3 rounded-2xl p-4 lg:hidden">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl" style={{ background: 'var(--au-chip)', color: 'var(--au-gold)' }}><GiftOutlined /></span>
        <span className="min-w-0 flex-1">
          <b className="block text-sm" style={{ color: 'var(--au-ink)' }}>我的奖金</b>
          <small className="block truncate text-xs" style={{ color: 'var(--au-sub)' }}>查看真实礼金、排队状态与流水进度</small>
        </span>
        <span className="shrink-0 text-xs font-bold" style={{ color: 'var(--au-tag)' }}>查看 ›</span>
      </Link>
      <RewardRecords rewards={rewards} failed={rewardsFailed} onRetry={load} />
      <RulesFooter view={view} />
    </Shell>
  );
}

function tierRewardTotal(tier: Tier, view: VipView): bigint {
  return BigInt(tier.levelUpCents)
    + (view.stipend.weeklyEnabled ? BigInt(tier.weeklyCents) : 0n)
    + (view.stipend.monthlyEnabled ? BigInt(tier.monthlyCents) : 0n)
    + BigInt(tier.birthdayCents);
}

function MobileBenefitAccordion({ view }: { view: VipView }) {
  const [openLevels, setOpenLevels] = useState<Set<number>>(() => new Set([view.level]));
  const allOpen = view.tiers.length > 0 && openLevels.size === view.tiers.length;
  const toggle = (level: number) => setOpenLevels((current) => {
    const next = new Set(current);
    if (next.has(level)) next.delete(level); else next.add(level);
    return next;
  });

  return (
    <section className="nfgg-vip-benefits">
      <div className="nfgg-vip-section-title">
        <span><b>等级权益</b><small>共 {view.tiers.length} 级 · 当前 VIP {view.level}</small></span>
        <button type="button" onClick={() => setOpenLevels(allOpen ? new Set() : new Set(view.tiers.map((tier) => tier.level)))}>
          {allOpen ? '全部收起' : '全部展开'}
        </button>
      </div>
      <div className="nfgg-vip-tiers">
        {view.tiers.map((tier) => {
          const open = openLevels.has(tier.level);
          const current = tier.level === view.level;
          return (
            <article key={tier.level} className="nfgg-vip-tier glass" data-open={open} data-current={current}>
              <button type="button" className="nfgg-vip-tier-head" aria-expanded={open} onClick={() => toggle(tier.level)}>
                <span className="nfgg-vip-tier-medal"><NfggMedalOutlined /><b>{tier.level}</b></span>
                <span className="nfgg-vip-tier-name"><b>{tier.name || `VIP ${tier.level}`}{current && <i>当前</i>}</b><small>升级门槛 {xp(tier.xpThresholdCents)} 经验</small></span>
                <span className="nfgg-vip-tier-total"><small>总奖金</small><b>{formatUsdCents(tierRewardTotal(tier, view))}</b></span>
                <span className="nfgg-vip-tier-toggle">{open ? '收起' : '展开'}⌄</span>
              </button>
              {open && <MobileTierPerks tier={tier} view={view} />}
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** 每一档权益格下面那句说明。手机手风琴与电脑等级行共用这一份(门槛说法来自纯层清单,不另拼)。 */
function tierPerkNotes(tier: Tier, view: VipView, rows: ReturnType<typeof vipBenefitRows>): Record<string, string> {
  const rowOf = (key: string) => rows.find((row) => row.key === key);
  return {
    levelUpCents: `首次达到 VIP ${tier.level} 时一次性发放`,
    weeklyCents: rowOf('weeklyGate')?.value(tier) ?? '',
    monthlyCents: rowOf('monthlyGate')?.value(tier) ?? '',
    birthdayCents: `生日当天自动发放，需提前 ${view.stipend.birthdayMinSetDays} 天设置生日`,
    dailyRebateCapCents: '每日返水上限，等级越高上限越高',
  };
}

function MobileTierPerks({ tier, view }: { tier: Tier; view: VipView }) {
  const rows = vipBenefitRows(view.stipend);
  const icons: Record<string, React.ReactNode> = {
    levelUpCents: <NfggUpgradeOutlined />, weeklyCents: <NfggWeekCalendarOutlined />,
    monthlyCents: <NfggMonthCalendarOutlined />, birthdayCents: <NfggCakeOutlined />, dailyRebateCapCents: <NfggShieldOutlined />,
  };
  const notes = tierPerkNotes(tier, view, rows);
  const perks = rows.filter((row) => VIP_HEADLINE_KEYS.includes(row.key));

  return (
    <div className="nfgg-vip-tier-perks">
      {perks.map((perk) => (
        <div key={perk.key} className="nfgg-vip-perk" data-perk={perk.key}>
          <span className="nfgg-vip-perk-icon">{icons[perk.key]}</span>
          <span className="nfgg-vip-perk-copy"><b>{perk.label}</b><small>{notes[perk.key]}</small></span>
          <strong>{perk.value(tier)}{perk.key === 'dailyRebateCapCents' ? ' / 日' : ''}</strong>
        </div>
      ))}
      {tier.level > view.level && (
        <div className="nfgg-vip-tier-cta"><span>还差 {tier.level - view.level} 级</span><Link href="/wallet/deposit">去充值升级</Link></div>
      )}
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-5">
      <PromoIntro subtitle="有效投注得经验、逐级升级,返水与礼金自动到账。" />
      {children}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="space-y-4">
      <div className="au-skel h-40 w-full rounded-3xl" />
      <div className="au-skel h-56 w-full rounded-3xl" />
      <div className="au-skel h-48 w-full rounded-3xl" />
    </div>
  );
}

// ① 等级卡 + XP 进度
function LevelCard({ view }: { view: VipView }) {
  const tier = view.tiers.find((t) => t.level === view.level) ?? view.tiers[0];
  const cur = Number(BigInt(view.xpCents));
  const base = Number(BigInt(tier.xpThresholdCents));
  const nextThr = view.nextTier ? Number(BigInt(view.nextTier.xpThresholdCents)) : null;
  const span = nextThr !== null ? Math.max(1, nextThr - base) : 1;
  const progress = nextThr !== null ? Math.min(100, Math.max(0, ((cur - base) / span) * 100)) : 100;

  return (
    <>
      <div className="nfgg-vip-mobile-level glass lg:hidden">
        <div className="nfgg-vip-mobile-level-top">
          <span className="nfgg-vip-mobile-medal"><NfggMedalOutlined /><b>{view.level}</b></span>
          <span className="nfgg-vip-mobile-level-copy">
            <b>VIP {view.level}</b>
            {view.nextTier && view.toNextXpCents !== null
              ? <small>再积 <strong>{xp(view.toNextXpCents)}</strong> 经验升到 VIP {view.nextTier.level}</small>
              : <small>已达最高等级</small>}
          </span>
          <button
            type="button"
            onClick={() => openComingSoon({
              feature: '任务奖励',
              description: '任务奖励正在接入；当前 VIP 经验仍会按已上线的有效投注规则正常累计。',
              alternativeLabel: '先去玩游戏',
              alternativeHref: '/games',
            })}
          >做任务攒经验</button>
        </div>
        <div className="nfgg-vip-mobile-progress"><i style={{ width: `${progress}%` }} /></div>
        <div className="nfgg-vip-mobile-progress-numbers">
          <span>{xp(view.xpCents)}</span>
          <span>{view.nextTier ? xp(view.nextTier.xpThresholdCents) : xp(view.xpCents)}</span>
        </div>
      </div>

      {/* 电脑端等级卡(2026-09-23 PC 改版,原型 `NFGG-PC-优惠中心` VIP 页的 `.vipcard`)。 */}
      <div className="pc-vipcard hidden lg:flex">
        <span className="pc-vipcard-lv">V{view.level}</span>
        <div className="pc-vipcard-vt">
          <b>VIP {view.level}{tier?.name ? ` · ${tier.name}` : ''}</b>
          <small>当前 · 经验 {xp(view.xpCents)}{view.nextTier ? ` / ${xp(view.nextTier.xpThresholdCents)}` : ''}</small>
          <div className="pc-vbar" aria-hidden><i style={{ width: `${progress}%` }} /></div>
          {view.toNextXpCents !== null && view.nextTier ? (
            <small>
              再积 <em>{xp(view.toNextXpCents)}</em> 经验升级 VIP {view.nextTier.level} ·{' '}
              <button
                type="button"
                className="pc-link"
                onClick={() => openComingSoon({
                  feature: '任务奖励',
                  description: '任务奖励正在接入；当前 VIP 经验仍会按已上线的有效投注规则正常累计。',
                  alternativeLabel: '先去玩游戏',
                  alternativeHref: '/games',
                })}
              >做任务攒经验</button>
            </small>
          ) : (
            <small>已达最高等级</small>
          )}
        </div>
        <Link href="/wallet/deposit" className="pc-pghost">去充值升级</Link>
      </div>
    </>
  );
}

/**
 * 电脑端「等级权益」(2026-09-23 PC 改版,原型 VIP 页的 `.ladder`):每级一行,点开看五格权益。
 * 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.2 第 9 条):这里原来是一张「福利总览」横表
 * (等级为列、门槛格逐条换行,`BenefitTable` / `GateCell`),照原型换成可展开的等级行。
 * 行清单仍按租户开关取(关掉周礼金 → 那一格与它的门槛说明一起没有),格子与手机手风琴同一份子集、同一份说明。
 */
function DesktopTierLadder({ view }: { view: VipView }) {
  const [openLevels, setOpenLevels] = useState<Set<number>>(() => new Set([view.level]));
  const allOpen = view.tiers.length > 0 && openLevels.size === view.tiers.length;
  const rows = vipBenefitRows(view.stipend);
  const cap = rows.find((r) => r.key === 'dailyRebateCapCents');
  const toggle = (level: number) => setOpenLevels((current) => {
    const next = new Set(current);
    if (next.has(level)) next.delete(level); else next.add(level);
    return next;
  });
  return (
    <section className="pc-card">
      <h2>
        等级权益
        <small>
          共 {view.tiers.length} 级 · 当前 VIP {view.level} ·{' '}
          <button type="button" className="pc-link" onClick={() => setOpenLevels(allOpen ? new Set() : new Set(view.tiers.map((t) => t.level)))}>
            {allOpen ? '全部收起' : '全部展开'}
          </button>
        </small>
      </h2>
      <div className="pc-ladder">
        {view.tiers.map((tier) => {
          const open = openLevels.has(tier.level);
          const current = tier.level === view.level;
          const notes = tierPerkNotes(tier, view, rows);
          return (
            <div key={tier.level} className="pc-lv-row" data-current={current || undefined} data-open={open || undefined}>
              <button type="button" className="pc-lv-head" aria-expanded={open} onClick={() => toggle(tier.level)}>
                <span className="pc-lv-tag">VIP {tier.level}</span>
                <span className="min-w-0 truncate">
                  <b>{current ? '当前' : `经验 ${xp(tier.xpThresholdCents)}`}</b>
                  {cap && <small> · 每日返水上限 {cap.value(tier)} / 日</small>}
                </span>
                <span className="pc-lv-tot">总奖金 {formatUsdCents(tierRewardTotal(tier, view))}</span>
                <span className="pc-lv-chev" aria-hidden>{open ? '▴' : '▾'}</span>
              </button>
              {open && (
                <div className="pc-lv-body">
                  {vipBenefitRows(view.stipend)
                    .filter((r) => VIP_HEADLINE_KEYS.includes(r.key))
                    .map((r) => (
                      <div key={r.key}>
                        {r.label}
                        <b>{r.value(tier)}{r.key === 'dailyRebateCapCents' ? ' / 日' : ''}</b>
                        {notes[r.key]}
                      </div>
                    ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/**
 * 电脑端「我的奖金」(原型 VIP 页最后一块;PRD §-1 第 8 条:奖金并进 VIP)。内容就是奖金页那个 `BonusPanel`,
 * 不另写一份。**只在电脑宽度下挂载**:`BonusPanel` 挂上就会取数,手机这一页没有这块,不该替它多打一次接口。
 * 首渲染两端都是「不挂」(服务端不知道屏宽),挂载后才看 `matchMedia` —— 只决定要不要取数,不影响水合。
 */
function DesktopMyBonus() {
  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => setDesktop(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  if (!desktop) return null;
  return (
    <section className="pc-card pc-mybonus hidden lg:block">
      <h2>我的奖金<small>发出去的钱,在这里看流水进度 · <button type="button" className="pc-link" onClick={() => openComingSoon({
        feature: '领取记录',
        description: '跨活动、返水、VIP、签到的统一领取记录正在整合；各项现有记录仍可从对应真实入口查看。',
        alternativeLabel: '先看已上线活动',
        alternativeHref: '/promotions',
      })}>全部记录 ›</button></small></h2>
      <BonusPanel />
      <p className="pc-note mt-3">流水完成是<b>自动转可提现</b>的,不需要你来领 —— 所以这里<b>没有领取按钮</b>,别去别处找。</p>
    </section>
  );
}

// ④ 礼金记录
function RewardRecords({ rewards, failed, onRetry }: { rewards: RewardsData | null; failed: boolean; onRetry: () => void }) {
  const t = useSiteTime();

  return (
    <Section title="礼金记录" icon={<GiftOutlined />}>
      {failed && <NfggStateCard compact tone="error" title="礼金记录加载失败" description={rewards ? '下面保留的是上次记录。' : '等级权益不受影响，可以单独重试礼金记录。'} actionLabel="重试" onAction={onRetry} />}
      {!rewards ? (
        failed ? null :
        <div className="au-skel h-24 w-full rounded-2xl" />
      ) : rewards.rewardRecords.length === 0 ? (
        <Empty text="暂无礼金记录" />
      ) : (
        <>
        {/* 电脑端(2026-09-23 PO 定照 PC 原型「领取记录」的 `.ri` 行):图标块 + 名称/时间 + 金额 + 状态。同一份 `rewardRecords`。 */}
        <div className="pc-rl hidden lg:flex">
          {rewards.rewardRecords.map((r, i) => {
            const sv = rewardStatusView(r);
            return (
              <div key={i} className="pc-ri">
                <span className="pc-ri-ic" aria-hidden>👑</span>
                <div className="pc-ri-tt"><b>{REWARD_LABEL[r.type] ?? r.type} · VIP {r.tierLevel}</b><small>{t.date(r.createdAt)} · 站点时间</small></div>
                <span className="pc-ri-amt" data-tone={r.status === 'ACTIVE' ? 'pend' : r.status === 'EXPIRED' || r.status === 'CANCELLED' ? 'exp' : undefined}>+{formatUsdCents(r.amountCents)}</span>
                <span className="pc-st" data-tone={r.status === 'ACTIVE' ? 'run' : r.status === 'EXPIRED' ? 'bad' : r.status === 'CANCELLED' ? 'mut' : 'ok'}>{sv.text}</span>
              </div>
            );
          })}
        </div>
        <div className="space-y-1.5 lg:hidden">
          {rewards.rewardRecords.map((r, i) => {
            const Icon = REWARD_ICON[r.type] ?? GiftOutlined;
            const sv = rewardStatusView(r);
            return (
              // 六个元素一行放不下窄屏(实测 390px 下「打码中 $0.00/$80.00」把文档撑宽 20px,
              // 整页可横向拖动)。允许换行 + 标题可截断,状态胶囊窄屏自动落到第二行。
              <div key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl px-3 py-2 text-sm" style={{ background: 'var(--au-chip)' }}>
                <span style={{ color: 'var(--au-tag)' }}><Icon /></span>
                <span className="min-w-0 truncate" style={{ color: 'var(--au-ink)' }}>{REWARD_LABEL[r.type] ?? r.type}</span>
                <span className="au-cap">VIP{r.tierLevel}</span>
                <span className="ml-auto text-xs" style={{ color: 'var(--au-sub)' }}>{t.date(r.createdAt)}</span>
                <span className="font-mono text-sm font-bold tabular-nums" style={{ color: 'var(--au-up)' }}>+{formatUsdCents(r.amountCents)}</span>
                <span className="au-cap" style={{ color: sv.color }}>{sv.text}</span>
              </div>
            );
          })}
        </div>
        </>
      )}
    </Section>
  );
}

function RulesFooter({ view }: { view: VipView }) {
  const [open, setOpen] = useState(false);
  const tzH = view.timezoneOffsetMin / 60;
  const rule = stipendRuleLine(view.stipend);
  return (
    <div className="glass-thin rounded-2xl p-4">
      <button className="flex w-full items-center justify-between text-sm font-semibold" style={{ color: 'var(--au-ink)' }} onClick={() => setOpen(!open)}>
        <span>规则说明</span><span style={{ color: 'var(--au-sub)' }}>{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <ul className="mt-3 space-y-1.5 text-xs leading-relaxed" style={{ color: 'var(--au-sub)' }}>
          {/* 经验的口径 2026-09-08(战役 T12,PRD D-3)与返水、打码**并成同一个底数**:
              都按「有效投注」算,而有效投注 = 注额 × 该游戏的有效投注系数。
              所以这一句和下一句刻意用**同一个词**(有效投注)—— 玩家问「为什么这局没涨经验」
              与「为什么这局没返水」时,答案本来就是同一个。 */}
          <li>· <b>经验值</b>:按<b>有效投注</b>累计(与返水同一个口径),只升不降,终身有效。<b>不计流水的游戏也不涨经验</b> —— 游戏页上会标出来。</li>
          <li>· <b>返水</b>:按有效投注 × <b>该游戏所属场馆</b>的比例计提,免二次打码;到返水中心自己领取,直入可提现余额。<b>返水与 VIP 是两个开关</b> —— 比例表和领取都在返水中心。</li>
          {/* 两档都关 → `stipendRuleLine` 返回 null,整条不渲染:关掉的东西不许还在规则里被提起。 */}
          {rule && <li>· <b>{rule.label}</b>:{rule.text}</li>}
          <li>· <b>生日礼金</b>:生日当天发放,需提前 {view.stipend.birthdayMinSetDays} 天设置生日。</li>
          <li>· 结算时区:UTC{tzH >= 0 ? '+' : ''}{tzH}。所有比例/门槛以当前配置为准。</li>
        </ul>
      )}
    </div>
  );
}
