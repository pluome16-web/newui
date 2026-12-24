'use client';

import { useState } from 'react';
import type { RewardRow, RewardsData, Tier, VipView } from '@/app/(promo)/vip/shared';
import { rebateDetailHref } from '@/components/aurora/promoRoutes';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { formatUsdCents } from '@/lib/money';
import { REWARD_LABEL, rewardStatusText, stipendRuleLine, vipBenefitRows, VIP_HEADLINE_KEYS, xpDisplay } from '@/lib/playerRewardsSpec';
import { neverRebated, rebateClaimedText, rebateClaimHint, type RebateClaimData } from '@/lib/rebateClaimView';
import { V2_HOME } from '@/lib/v2/nextPath';
import { NO_VIP_REWARDS, tierPerkNotes, tierRewardTotal, VIP_OFF_TEXT, VIP_OFF_TITLE } from '@/lib/vipTierView';
import { v2RebateClaim, v2RebateOverview, v2VipRewards, v2VipView } from '@/lib/v2/api';
import { V2Card, V2Empty, V2Failed, V2Loading, V2Tip } from '../../common/V2Kit';
import { V2Subpage } from '../../common/V2Subpage';
import { useV2Query } from '../../common/useV2Data';
import { v2MeVip } from '../me/meView';
import { ClaimBox } from './ClaimBox';
import { useV2Claim } from './useV2Claim';

const loadVip = () => v2VipView<VipView>();
const loadRewards = () => v2VipRewards<RewardsData>();
const loadRebate = () => v2RebateOverview<RebateClaimData>();
const postRebate = async () => {
  const r = await v2RebateClaim();
  return r.ok ? { ok: true as const, data: BigInt(r.data.amountCents) } : r;
};
/** 「已领取」只会因为领取而变大,所以差多少就是到账多少。 */
const rebateLanded = (a: RebateClaimData, b: RebateClaimData) => BigInt(b.claimedCents) - BigInt(a.claimedCents);

/** 记录先露几条,其余点开再看(都已经取回来了,不再请求)。 */
const SHOWN = 10;

/**
 * VIP 特权(T05)。等级、权益、礼金与旧站 VIP 中心同一份口径(`lib/vipTierView` · `lib/playerRewardsSpec`),返水与旧站返水页同一份
 * (`lib/rebateClaimView`)。礼金自动到账,没有领取按钮;返水是玩家自己领。
 * **三块各取各的**:返水与 VIP 是两个开关,VIP 没开、或 VIP 那一块没取到时,已经挣到的返水照样看得到、领得了。
 */
export function VipPage() {
  const vip = useV2Query(loadVip);
  const rewards = useV2Query(loadRewards);
  const rebate = useV2Claim<RebateClaimData>({ load: loadRebate, post: postRebate, landed: rebateLanded, paidText: rebateClaimedText });
  const [openTier, setOpenTier] = useState<number | null | undefined>(undefined); // undefined = 还没点过,默认展开当前等级
  const [all, setAll] = useState({ rewards: false, claims: false });
  const view = vip.data;

  return (
    <V2Subpage title="VIP特权">
      <V2Card>
        {vip.phase === 'loading' ? <V2Loading />
          : vip.phase === 'failed' || !view ? <V2Failed error={vip.error} onRetry={vip.retry} />
            : view.enabled ? <Level view={view} /> : <V2Empty title={VIP_OFF_TITLE} text={VIP_OFF_TEXT} />}
      </V2Card>

      <V2Card>
        <h2 className="v2s-h2">返水</h2>
        {rebate.phase === 'loading' ? <V2Loading />
          : rebate.phase === 'failed' || !rebate.data ? <V2Failed error={rebate.error} onRetry={rebate.retry} />
            : <Rebate claim={rebate} data={rebate.data} all={all.claims} onAll={() => setAll((a) => ({ ...a, claims: true }))} />}
      </V2Card>

      {view?.enabled ? (
        <>
          <V2Card>
            <h2 className="v2s-h2">等级权益<small>共 {view.tiers.length} 级 · 当前 VIP {view.level}</small></h2>
            <ul className="v2s-tiers">
              {view.tiers.map((t) => {
                const open = (openTier === undefined ? view.level : openTier) === t.level;
                return <TierRow key={t.level} tier={t} view={view} open={open} onToggle={() => setOpenTier(open ? null : t.level)} />;
              })}
            </ul>
            <Rules view={view} />
          </V2Card>
          <V2Card>
            <h2 className="v2s-h2">礼金记录<small>礼金自动到账,不用领取</small></h2>
            {rewards.phase === 'loading' ? <V2Loading />
              : rewards.phase === 'failed' || !rewards.data ? <V2Failed error={rewards.error} onRetry={rewards.retry} />
                : <Rewards rows={rewards.data.rewardRecords} all={all.rewards} onAll={() => setAll((a) => ({ ...a, rewards: true }))} />}
          </V2Card>
        </>
      ) : null}
    </V2Subpage>
  );
}

function Level({ view }: { view: VipView }) {
  const tier = view.tiers.find((t) => t.level === view.level) ?? view.tiers[0];
  const { percent } = v2MeVip({
    level: view.level,
    xpCents: BigInt(view.xpCents),
    currentThresholdCents: BigInt(tier.xpThresholdCents),
    nextTier: view.nextTier ? { level: view.nextTier.level, xpThresholdCents: BigInt(view.nextTier.xpThresholdCents) } : null,
    toNextXpCents: view.toNextXpCents === null ? null : BigInt(view.toNextXpCents),
    xpDisplay,
  });
  return (
    <div className="v2s-level">
      <b>VIP {view.level}{tier.name ? <span>{tier.name}</span> : null}</b>
      <div className="v2s-bar" role="progressbar" aria-label="升级进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><i style={{ width: `${percent}%` }} /></div>
      <p><span>经验 {xpDisplay(view.xpCents)}</span>{view.nextTier ? <span>{xpDisplay(view.nextTier.xpThresholdCents)}</span> : null}</p>
      <p>{view.nextTier && view.toNextXpCents !== null
        ? <span>再积 <em>{xpDisplay(view.toNextXpCents)}</em> 经验升到 VIP {view.nextTier.level}</span>
        : <span>已达最高等级</span>}</p>
    </div>
  );
}

function Rebate({ claim, data, all, onAll }: { claim: ReturnType<typeof useV2Claim<RebateClaimData>>; data: RebateClaimData; all: boolean; onAll: () => void }) {
  const t = useSiteTime();
  const rows = all ? data.claimRecords : data.claimRecords.slice(0, SHOWN);
  return (
    <>
      <ClaimBox label="可领取返水" amount={formatUsdCents(data.claimableCents)} can={data.canClaim} button="领取" hint={data.canClaim ? null : rebateClaimHint(data)} claim={claim} />
      <dl className="v2s-stats">
        <div><dt>昨日返水</dt><dd>{formatUsdCents(data.yesterdayRebateCents)}</dd></div>
        <div><dt>累计返水</dt><dd>{formatUsdCents(data.totalCents)}</dd></div>
        <div><dt>已领取</dt><dd>{formatUsdCents(data.claimedCents)}</dd></div>
      </dl>
      {neverRebated(data) ? <V2Tip>玩游戏就会产生返水,满门槛就能领到余额。<a className="v2s-a" href={`${V2_HOME}/games`}>去玩游戏 ›</a></V2Tip> : null}
      {data.accrualStopped ? <V2Tip><b>返水已停止计提</b> —— 之后的投注不再产生新的返水;上面这笔照常可领。</V2Tip> : null}
      <h3 className="v2s-h3">领取记录<a className="v2s-a" href={rebateDetailHref()}>返水明细 ›</a></h3>
      {rows.length === 0 ? <p className="v2s-none">暂无领取记录</p> : (
        <ul className="v2s-rows">
          {rows.map((r, i) => <li key={`${r.at}-${i}`}><div><b>返水领取</b><time>{t.dateTime(r.at)}</time></div><strong>+{formatUsdCents(r.amountCents)}</strong></li>)}
        </ul>
      )}
      <More shown={rows.length} total={data.claimRecords.length} onAll={onAll} />
    </>
  );
}

function TierRow({ tier, view, open, onToggle }: { tier: Tier; view: VipView; open: boolean; onToggle: () => void }) {
  const rows = vipBenefitRows(view.stipend);
  const notes = tierPerkNotes(tier, view, rows);
  return (
    <li data-level={tier.level} data-current={tier.level === view.level || undefined}>
      <button type="button" aria-expanded={open} onClick={onToggle}>
        <span><b>VIP {tier.level}{tier.level === view.level ? <em>当前</em> : null}</b><small>{tier.name ? `${tier.name} · ` : ''}升级门槛 {xpDisplay(tier.xpThresholdCents)} 经验</small></span>
        <span><small>总奖金</small><strong>{formatUsdCents(tierRewardTotal(tier, view))}</strong></span>
      </button>
      {open ? (
        <dl>
          {rows.filter((r) => VIP_HEADLINE_KEYS.includes(r.key)).map((r) => (
            <div key={r.key}><dt>{r.label}<small>{notes[r.key]}</small></dt><dd>{r.value(tier)}{r.key === 'dailyRebateCapCents' ? ' / 日' : ''}</dd></div>
          ))}
        </dl>
      ) : null}
    </li>
  );
}

function Rules({ view }: { view: VipView }) {
  const rule = stipendRuleLine(view.stipend);
  return rule ? <V2Tip>{rule.label}:{rule.text}</V2Tip> : null;
}

function Rewards({ rows, all, onAll }: { rows: RewardRow[]; all: boolean; onAll: () => void }) {
  const t = useSiteTime();
  const shown = all ? rows : rows.slice(0, SHOWN);
  if (rows.length === 0) return <p className="v2s-none">{NO_VIP_REWARDS}</p>;
  return (
    <>
      <ul className="v2s-rows">
        {shown.map((r) => (
          <li key={`${r.type}-${r.periodKey}`}>
            <div><b>{REWARD_LABEL[r.type] ?? r.type} · VIP {r.tierLevel}</b><time>{t.date(r.createdAt)}</time></div>
            <div><strong>+{formatUsdCents(r.amountCents)}</strong><small>{rewardStatusText(r)}</small></div>
          </li>
        ))}
      </ul>
      <More shown={shown.length} total={rows.length} onAll={onAll} />
    </>
  );
}

function More({ shown, total, onAll }: { shown: number; total: number; onAll: () => void }) {
  return shown < total ? <p className="v2s-foot"><button type="button" className="v2s-link" onClick={onAll}>查看全部 {total} 条</button></p> : null;
}
