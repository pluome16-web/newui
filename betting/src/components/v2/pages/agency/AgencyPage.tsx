'use client';

import { useCallback, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import type { ReferralDailyEarningView, ReferralInvitee, ReferralView } from '@/app/(member)/referral/referralView';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { copyText } from '@/components/ui/clipboard';
import { ACCOUNT_CURRENCY, formatUsd, formatUsdCents, toMinorUnits } from '@/lib/money';
import {
  REFERRAL_ADJUSTING_TEXT, REFERRAL_LEVEL_WHO, REFERRAL_OFF_TEXT, REFERRAL_OFF_TITLE, REFERRAL_OWED_TEXT, REFERRAL_PAUSED_TEXT, referralLevelCount, referralLinkOf,
} from '@/lib/referralPageView';
import { EXAMPLE_TURNOVER_CENTS, referralRateExample, type RateLine } from '@/lib/referralRateDisplaySpec';
import { v2ReferralClaim, v2ReferralList, v2ReferralView } from '@/lib/v2/api';
import type { V2LoadPage } from '@/lib/v2/loader';
import { V2Card, V2Empty, V2Failed, V2Filters, V2ListFoot, V2Loading, V2Tip } from '../../common/V2Kit';
import { V2Subpage } from '../../common/V2Subpage';
import { useV2Surfaces } from '../../common/V2Surfaces';
import { useV2List } from '../../common/useV2Data';
import { ClaimBox } from '../vip/ClaimBox';
import { useV2Claim } from '../vip/useV2Claim';

const cents = (v: string) => toMinorUnits(v, ACCOUNT_CURRENCY);
const lifetime = (v: ReferralView) => v.earningsTotals.find((t) => t.currency === ACCOUNT_CURRENCY)?.total ?? '0';

const loadView = () => v2ReferralView<ReferralView>();
const postClaim = async () => {
  const r = await v2ReferralClaim();
  return r.ok ? { ok: true as const, data: r.data.claimed.reduce((sum, c) => sum + toMinorUnits(c.amount, c.currency), 0n) } : r;
};
/**
 * 到账了多少 = 「累计 − 待领」涨了多少(中途新结算的佣金两边同时加,不会被算成到账)。
 * 待领没有变少就一律当没到账:宁可说「还没看到」,不说错「已到账」。
 */
export function commissionLanded(a: ReferralView, b: ReferralView): bigint {
  if (cents(b.pendingUsd) >= cents(a.pendingUsd)) return 0n;
  const taken = (v: ReferralView) => cents(lifetime(v)) - cents(v.pendingUsd) + cents(v.owedUsd);
  const got = taken(b) - taken(a);
  return got > 0n ? got : 0n;
}
const claimedText = (c: bigint) => `已领取 ${formatUsdCents(c)} 到余额`;

type DayRow = ReferralDailyEarningView & { id: string };
type Tab = 'invitees' | 'earnings';

/**
 * 代理(T05)。与旧站推广页同一组接口、同一份口径(`lib/referralPageView` · `lib/referralRateDisplaySpec`)。
 * 下级用户名由服务端脱敏,这里只显示接口给的那几样。推广链接指向旧站注册页,二维码在本地画,不经过外部服务。
 */
export function AgencyPage() {
  const claim = useV2Claim<ReferralView>({ load: loadView, post: postClaim, landed: commissionLanded, paidText: claimedText });
  const invitees = useV2List(useCallback<V2LoadPage<ReferralInvitee, string>>(async (cursor) => {
    const r = await v2ReferralList<ReferralInvitee>('invitees', cursor);
    return r.ok ? { ok: true, data: { items: r.data.items, next: r.data.nextCursor } } : r;
  }, []));
  const days = useV2List(useCallback<V2LoadPage<DayRow, string>>(async (cursor) => {
    const r = await v2ReferralList<ReferralDailyEarningView>('earnings', cursor);
    return r.ok ? { ok: true, data: { items: r.data.items.map((d) => ({ ...d, id: d.dateKey })), next: r.data.nextCursor } } : r;
  }, []));
  const [tab, setTab] = useState<Tab>('invitees');
  const [openDay, setOpenDay] = useState<string | null>(null);
  const t = useSiteTime();
  const v = claim.data;

  if (claim.phase === 'loading') return <V2Subpage title="代理"><V2Card><V2Loading /></V2Card></V2Subpage>;
  if (claim.phase === 'failed' || !v) return <V2Subpage title="代理"><V2Card><V2Failed error={claim.error} onRetry={claim.retry} /></V2Card></V2Subpage>;
  // 从没配过推广:不摆链接、不摆名单,只说明
  if (v.programState === 'unconfigured') return <V2Subpage title="代理"><V2Card><V2Empty title={REFERRAL_OFF_TITLE} text={REFERRAL_OFF_TEXT} /></V2Card></V2Subpage>;

  // 已暂停:已经算出来的佣金照常领;链接、二维码、比例收起来 —— 此刻拉人没有收益,摆着就是在招揽(与旧站同)
  const paused = v.programState === 'off';
  const list = tab === 'invitees' ? invitees : days;
  return (
    <V2Subpage title="代理">
      {paused ? <V2Card><p>{REFERRAL_PAUSED_TEXT}</p></V2Card> : null}
      <V2Card>
        <ClaimBox label="可领佣金" amount={formatUsd(v.pendingUsd)} can={v.claimable} button="领取到余额"
          hint={v.claimable ? null : `未达门槛(${formatUsd(v.minClaim)})`} claim={claim} />
        <dl className="v2s-stats">
          <div><dt>昨日佣金</dt><dd>{formatUsd(v.yesterdayUsd)}</dd></div>
          <div><dt>本月佣金</dt><dd>{formatUsd(v.monthUsd)}</dd></div>
          <div><dt>累计佣金</dt><dd>{formatUsd(lifetime(v))}</dd></div>
        </dl>
        {Number(v.owedUsd) > 0 ? <V2Tip>有 <b>{formatUsd(v.owedUsd)}</b> 待冲抵:{REFERRAL_OWED_TEXT}</V2Tip> : null}
      </V2Card>

      {paused ? null : <V2Card><Invite code={v.referralCode} /></V2Card>}
      {!paused && (v.ruleState === 'adjusting' || v.ratesByCategory.length > 0) ? (
        <V2Card>
          <h2 className="v2s-h2">返佣比例</h2>
          {v.ruleState === 'adjusting' ? <p>{REFERRAL_ADJUSTING_TEXT}</p> : <Rates categories={v.ratesByCategory} venues={v.venueRates} boost={v.boostActive} />}
        </V2Card>
      ) : null}

      <div className="v2s-agency-tabs">
        <V2Filters<Tab> label="下级与佣金" value={tab} items={[{ v: 'invitees', l: '我的下级' }, { v: 'earnings', l: '每日佣金' }]} onChange={setTab} />
        {tab === 'invitees' ? <span>共 {v.total} 人 · 有效 {v.effectiveInvites} 人</span> : null}
      </div>
      <V2Card>
        {list.phase === 'loading' ? <V2Loading />
          : list.phase === 'failed' ? <V2Failed error={list.error} onRetry={list.retry} />
            : list.items.length === 0 ? (tab === 'invitees'
              ? <V2Empty title="还没有邀请记录" text={paused ? '已暂停推广返佣。' : '把上面的链接分享给好友吧。'} />
              : <V2Empty title="暂无佣金记录" text="好友的投注次日结算后会出现在这里。" />
            ) : (
              <>
                <ul className="v2s-rows">
                  {tab === 'invitees'
                    ? invitees.items.map((r) => (
                      <li key={r.id}>
                        <div><b>{r.username}</b><time>注册于 {t.date(r.joinedAt)}</time></div>
                        <div><strong data-plain>{formatUsd(r.wageredUsd)}</strong><small>累计投注 · {r.effective ? '有效邀请' : '未达有效'}</small></div>
                      </li>
                    ))
                    : days.items.map((d) => <Day key={d.id} d={d} open={openDay === d.id} onToggle={() => setOpenDay(openDay === d.id ? null : d.id)} />)}
                </ul>
                <V2ListFoot list={{ ...list, more: list.moreState }} onMore={list.more} />
              </>
            )}
      </V2Card>
    </V2Subpage>
  );
}

function Invite({ code }: { code: string }) {
  const { notice } = useV2Surfaces();
  const link = referralLinkOf(window.location.origin, code); // 数据回来才渲染,一定在浏览器里
  const copy = async (text: string) => notice((await copyText(text)) ? '已复制' : '复制失败,请长按选择后复制');
  return (
    <>
      <h2 className="v2s-h2">我的推广链接</h2>
      <div className="v2s-invite">
        <div className="v2s-qr"><QRCodeSVG value={link} size={240} level="M" title="推广链接二维码" /></div>
        <dl>
          {([['推广码', code], ['专属注册链接', link]] as const).map(([label, text]) => (
            <div key={label}><dt>{label}</dt><dd>{text}</dd><button type="button" className="v2s-link" aria-label={`复制${label}`} onClick={() => { void copy(text); }}>复制</button></div>
          ))}
        </dl>
        <p>好友扫码或打开链接注册,就会成为你的下级。</p>
      </div>
    </>
  );
}

/** 每个分类各占一行、写自己的各级比例,不合并也不挑「默认」(旧站 2026-09-17 的勘误);单独设定的场馆另列。 */
function Rates({ categories, venues, boost }: { categories: RateLine[]; venues: RateLine[]; boost: boolean }) {
  const n = referralLevelCount(categories, venues);
  const levels = REFERRAL_LEVEL_WHO.slice(0, n);
  const example = referralRateExample(categories);
  const row = (r: RateLine, venue: boolean) => (
    <tr key={`${venue}-${r.key}`}><th scope="row">{r.label}{venue ? <small>单独设定</small> : null}</th>{levels.map((who, i) => <td key={who}>{r.levels[i] ?? '—'}</td>)}</tr>
  );
  return (
    <>
      <table className="v2s-rates">
        <thead><tr><th scope="col">分类</th>{levels.map((who, i) => <th key={who} scope="col">{i + 1} 级<small>{who}</small></th>)}</tr></thead>
        <tbody>{categories.map((r) => row(r, false))}{venues.map((r) => row(r, true))}</tbody>
      </table>
      <V2Tip>
        按好友每天的有效投注计,不看输赢,次日结算。
        {venues.length > 0 ? `以下场馆单独设定,不按所属分类的比例算:${venues.map((v) => v.label).join('、')}。` : null}
        {boost ? <b>活动加成中,已按加成后的比例显示。</b> : null}
        {example ? `例:1 级好友某天在「${example.label}」有效投注 ${formatUsdCents(EXAMPLE_TURNOVER_CENTS)} → 次日你得 ${formatUsdCents(example.cents)}` : null}
      </V2Tip>
    </>
  );
}

function Day({ d, open, onToggle }: { d: DayRow; open: boolean; onToggle: () => void }) {
  return (
    <li data-day={d.dateKey}>
      <div><b>{d.dateKey}</b><span>下线有效投注 {formatUsd(d.turnoverUsd)}</span></div>
      <div><strong>+{formatUsd(d.amount)}</strong><button type="button" className="v2s-link" aria-expanded={open} aria-label={`${d.dateKey} 明细`} onClick={onToggle}>{open ? '收起' : '明细'}</button></div>
      {open ? <dl>{d.byCategory.map((c) => <div key={c.key}><dt>{c.label}</dt><dd>+{formatUsd(c.amount)}</dd></div>)}</dl> : null}
    </li>
  );
}
