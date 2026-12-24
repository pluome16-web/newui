'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { CSSProperties } from 'react';
import { useV2Action, useV2Surfaces, V2Wide } from '@/components/v2/common/V2Surfaces';
import { v2Wallet } from '@/lib/v2/api';
import { formatUsdCents } from '@/lib/money';
import { V2_AVATAR_FILE, V2_AVATAR_SRC, v2MaskMoney } from '@/components/v2/common/shellActions';
import { V2PcTitle, useV2ProfileFrame } from '../offers/OffersPage';
import { useV2Logout } from './useV2Logout';
import { V2_ME_PERIODS, V2_ME_REWARDS_FAILED, v2SignedUsdCents, v2UsdCents, type V2MeProfit, type V2MeRewards, type V2MeVip } from './meView';
import { V2_ME_LEGACY_ACTION_PREFIX, v2MeLegacyHref } from './meLegacyLinks';

/**
 * /v2 个人中心(P4;设计稿 `templates/view-me.html` + 宽屏演示脚本 `pcProfile()`)。类名照模板原样,`data-n` 已删。
 *
 * 服务端页面给:显示名、「加入<站名>的第 N 天」整句(租户时区)、VIP 卡(VIP 中心同一口径;VIP 没开 / 取不到 = null 不画)。
 * 余额:外壳布局取的那一份(`member.balance`,`money.ts` 换算、`$` 前缀);「刷新」走 `v2Wallet` 重取;眼睛只切遮挡。
 * 遮挡(#27,X9 · D-706):眼睛切的是**外壳**那一份 `balanceHidden`,同屏所有金额(钱包余额、实际盈亏,宽屏还有顶栏余额)一起藏 / 一起显,
 * 显示一律经 `v2MaskMoney`;离开本页即恢复显示、刷新也恢复(沿用改前:状态原在本页、不持久化)。
 * 点击:`recover`(收回额度)与 `info/*`、`wallet-deposit` 由外壳弹「暂未开放」;本页接 `balance` · `refresh` · `period/*` ·
 * `logout`(先确认)。分享好友(`share`)由外壳接(T09b #21,与宽屏侧栏同一份,`common/shellActions.ts`)。
 *
 * 数据概览(D-680 选 B):「实际盈亏」三个周期由服务端页面按租户时区窗口取 `memberMoneyTotals(...).netCents` 传进来,
 * 切周期只换显示;「刷新」连同 `router.refresh()` 重取。显示走 `v2SignedUsdCents`(正数 `+$…`、负数 `-$…`),颜色沿用设计稿
 * 那一格的类(正负同色,设计稿没有负数色;PO ⑨A 维持)。
 * 「返水返佣」「彩金优惠」六格(PRD `2026-12-21-v2-me-two-columns`,D-712 / D-715):服务端页面经 `playerRewardCredits` 一次取齐两列三期,
 * 以 `rewards` 传进来;显示走 `v2UsdCents`(不带正号,零 = $0.00,取数失败 = 「—」),同样经 `v2MaskMoney` 跟眼睛走。
 * 勘误(2026-12-21,X16):P4 原写这六格「没有现成口径,等 PO 定,保持「—」」—— PO 已定(D-712),六格已接真实数字。
 * 三列箭头(实机清单 #26):手机每列「标题 + 箭头」那一行、宽屏每列整个按钮。「实际盈亏」进新版盈亏报表(站内跳转,由外壳接);
 * 另两列 `legacy/*` 整页跳旧站(地址表 `meLegacyLinks.ts`)。
 * 手机「更多功能」末尾一组(联系客服 · 消息 · 公告)是设计稿没有的(D-772),宽屏的在外壳侧栏(`PcFrame`)。
 */
const asset = (f: string) => `/v2/assets/${f}`;
const Img = ({ src, className = 'f6', alt = '' }: { src: string; className?: string; alt?: string }) => (
  <img alt={alt} className={className} src={asset(src)} draggable={false} decoding="async" />
);

export const V2_ME_PENDING = '—';
export const V2_REFRESHED = '数据已刷新';

type Period = (typeof V2_ME_PERIODS)[number];

type ViewProps = {
  name: string;
  joinNote: string;
  vip: V2MeVip | null;
  /** 钱包余额显示串(已按遮挡处理)。 */
  balance: string;
  hidden: boolean;
  period: Period;
  /** 当前周期「实际盈亏」的显示串(取数失败 = 「—」;已按遮挡处理)。 */
  profit: string;
  /** 当前周期「返水返佣」「彩金优惠」的显示串(取数失败 = 「—」;已按遮挡处理)。 */
  rebate: string;
  bonus: string;
};

const Arrow = () => <div className="f344"><div className="f239"><div className="f345"><Img src="27a43.svg" /></div></div></div>;

function VipCard({ vip }: { vip: V2MeVip }) {
  return (
    <div className="f39">
      <div className="f294">
        <div className="f166">
          <div className="f295"><div className="f296"><Img src="3dab0.webp" className="f12" /></div><p className="f297">VIP特权</p></div>
          <div className="f298" data-action="info/VIP特权" role="button" tabIndex={0} aria-label="查看 VIP 特权">
            <p className="f299">查看详情</p><div className="f300"><Img src="42235.svg" /></div>
          </div>
        </div>
        <div className="f301" role="progressbar" aria-label="升级进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(vip.percent)}>
          <div className="f302"><div className="f303"><p className="f304">{vip.current}</p></div></div>
          <div className="f302"><div className="f305" /><div className="f306" style={{ width: `${vip.percent}%` }} /></div>
          <div className="f307"><p className="f308">{vip.next ?? vip.current}</p></div>
        </div>
      </div>
      {'text' in vip.line
        ? <p className="f309"><span className="f310">{vip.line.text}</span></p>
        : <p className="f309"><span className="f310">{vip.line.before}</span><span className="f311">{vip.line.value}</span><span className="f310">{vip.line.after}</span></p>}
    </div>
  );
}

function MeMobile({ name, joinNote, vip, balance, hidden, period, profit, rebate, bonus }: ViewProps) {
  return (
    <div className="f284 board profile-board" data-screen="me">
      <div className="f285"><Img src="56ec5.svg" /></div>
      <div className="f286 profile-content">
        <div className="f287">
          <div className="f288">
            <div className="f289"><div className="f290"><img alt="" className="f22" height="107.017" src={V2_AVATAR_SRC} width="107.013" draggable={false} decoding="async" /></div></div>
            <div className="f291 profile-name-block"><p className="f292">{name}</p><p className="f293">{joinNote}</p></div>
          </div>
          {vip ? <VipCard vip={vip} /> : null}
        </div>
        <div className="f287">
          <div className="f312">
            <div className="f166">
              <p className="f313">我的钱包</p>
              <div className="f34" data-action="recover" role="button" tabIndex={0} aria-label="收回额度">
                <div className="f314"><div className="f315"><div className="f316"><Img src="bbf42.svg" /></div></div></div>
                <p className="f317">收回额度</p>
              </div>
            </div>
            <div className="f166">
              <div className="f318"><div className="f319">
                <div className="f320">
                  <p className="f321">钱包余额</p>
                  <div className="f187" data-action="balance" role="button" tabIndex={0} aria-label={hidden ? '显示金额' : '隐藏金额'} aria-pressed={hidden}>
                    <div className="f188"><Img src="02ff7.svg" /></div>
                  </div>
                </div>
                <p className="f322">{balance}</p>
              </div></div>
              <div className="f323">
                <div className="f94">
                  <div className="f154" data-action="wallet-deposit" role="button" tabIndex={0}>
                    <div className="f155"><Img src="efe31.svg" /><div className="f156"><Img src="3f43a.svg" /></div></div>
                    <p className="f157" style={{ lineHeight: '34.0px' }}>充值</p>
                  </div>
                  <div className="f154" data-action="info/提款" role="button" tabIndex={0}>
                    <div className="f158"><Img src="7da09.svg" /></div><p className="f159" style={{ lineHeight: '34.0px' }}>提款</p>
                  </div>
                  <div className="f154" data-action="info/转账" role="button" tabIndex={0}>
                    <div className="f158"><Img src="36ebe.svg" /></div><p className="f159" style={{ lineHeight: '34.0px' }}>转账</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <div className="f324 wallet-shortcuts">
          {[['资金明细', '342ad'], ['投注记录', '88b6c'], ['盈亏报表', '122e2'], ['钱包管理', '0d699']].map(([label, icon]) => (
            <div key={label} className="f325" data-action={`info/${label}`} role="button" tabIndex={0}>
              <div className="f326"><div className="f327"><Img src={`${icon}.webp`} className="f107" /></div></div>
              <p className="f328">{label}</p>
            </div>
          ))}
        </div>
        <div className="f329">
          <div className="f330">
            <div className="f331">
              <div className="f332"><Img src="01ddf.svg" /></div>
              <div className="f333 overview-label"><p className="f14" style={{ lineHeight: '26.0px' }}>数据概览</p></div>
              <div className="f334" data-action="refresh" role="button" tabIndex={0} aria-label="刷新数据">
                <div className="f315"><div className="f316"><Img src="5451c.svg" /></div></div>
              </div>
            </div>
            <div className="f335">
              <div className="f336">
                {V2_ME_PERIODS.map((p) => (
                  <div key={p} className="f337 period" data-action={`period/${p}`} role="button" tabIndex={0} aria-pressed={p === period}>
                    <div className="f338"><p className="f14" style={{ lineHeight: '36.0px' }}>{p}</p></div>
                  </div>
                ))}
              </div>
              <div className="f339">
                <div className="f340">
                  <div className="f341"><p className="f14" style={{ lineHeight: '45.0px' }}>{profit}</p></div>
                  <div className="f342" data-action="info/盈亏报表" role="button" tabIndex={0}><div className="f343"><p className="f14" style={{ lineHeight: '34.0px' }}>实际盈亏</p></div><Arrow /></div>
                </div>
                <div className="f340">
                  <div className="f346"><p className="f14" style={{ lineHeight: '45.0px' }}>{rebate}</p></div>
                  <div className="f342" data-action="legacy/rebate" role="button" tabIndex={0}><div className="f343"><p className="f14" style={{ lineHeight: '34.0px' }}>返水返佣</p></div><Arrow /></div>
                </div>
                <div className="f347">
                  <div className="f346"><p className="f14" style={{ lineHeight: '45.0px' }}>{bonus}</p></div>
                  <div className="f348">
                    <div className="f342" data-action="legacy/bonus" role="button" tabIndex={0}><div className="f349"><p className="f14" style={{ lineHeight: '34.0px' }}>彩金优惠</p></div><Arrow /></div>
                    <div className="f350">
                      <div className="f342">
                        <div className="f351"><p className="f14" style={{ lineHeight: '34.0px' }}>不含返水</p></div>
                        <div className="f344"><div className="f239"><div className="f345"><Img src="2cb4c.svg" /></div></div></div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <div className="f352" data-action="refresh" role="button" tabIndex={0} aria-label="刷新数据" />
        </div>
        <div className="f353">
          <p className="f354">更多功能</p>
          <div className="f353">
            <div className="f355">
              <MoreRow cls="f356" action="info/TG小程序" icon="00bc1" label="TG小程序" />
              <MoreRow cls="f356" action="share" icon="56b6c" label="分享好友" />
              <MoreRow cls="f361" action="info/安全中心" icon="d9a77" label="安全中心" />
            </div>
            <div className="f355">
              <MoreRow cls="f362" action="info/APP下载" icon="376b2" label="APP下载" />
              <MoreRow cls="f363" action="info/新手教程" icon="44d41" label="新手教程" />
            </div>
            <div className="f355">
              <MoreRow cls="f361" action="logout" icon="32991" label="退出登录" />
            </div>
            <div className="f355">
              <MoreRow cls="f356" action="info/联系客服" icon="0ae48" label="联系客服" tint />
              <MoreRow cls="f356" action="info/消息" icon="58db0" label="消息" tint />
              <MoreRow cls="f361" action="info/公告" icon="460b7" label="公告" tint />
            </div>
          </div>
        </div>
      </div>
      {/* 顶部假手机状态栏:演示图不画,框留着(同 P2 首页 / 本单优惠页) */}
      <div className="f365"><div className="f4" /></div>
    </div>
  );
}

/** `tint`:借来的图标原本是别的颜色,只取形状、染成这一栏的灰。 */
function MoreRow({ cls, action, icon, label, tint = false }: { cls: string; action: string; icon: string; label: string; tint?: boolean }) {
  return (
    <div className={cls} data-action={action} role="button" tabIndex={0}>
      <div className="f357"><div className="f358">{tint ? <span className="me-more-icon" aria-hidden="true" style={{ '--menu-icon': `url('${asset(`${icon}.svg`)}')` } as CSSProperties} /> : <Img src={`${icon}.svg`} />}</div></div>
      <p className="f359">{label}</p>
      <div className="f360"><Img src="03896.svg" /></div>
    </div>
  );
}

function MeWide({ name, joinNote, vip, balance, hidden, period, profit, rebate, bonus }: ViewProps) {
  const shortcuts: Array<[string, string]> = [['资金明细', '342ad'], ['投注记录', '88b6c'], ['盈亏报表', '122e2'], ['钱包管理', '0d699']];
  const actions: Array<[string, string, string]> = [['充值', 'recharge', 'wallet-deposit'], ['提款', 'withdraw', 'info/提款'], ['转账', '36ebe', 'info/转账']];
  const metrics: Array<[string, string, string]> = [['实际盈亏', profit, 'info/盈亏报表'], ['返水返佣', rebate, 'legacy/rebate'], ['彩金优惠', bonus, 'legacy/bonus']];
  // 外框:与优惠页共用 `useV2ProfileFrame`(OffersPage.tsx,D-682)。
  const root = useV2ProfileFrame<HTMLElement>();
  return (
    <main ref={root} className="pc-profile" aria-labelledby="pc-profile-title">
      <V2PcTitle title="个人中心" id="pc-profile-title" />
      <section className="pc-vip" aria-label="会员信息与 VIP 特权">
        <div className="profile-id"><Img src={V2_AVATAR_FILE} className="" /><div><h2>{name}</h2><p>{joinNote}</p></div></div>
        {vip ? (
          <div className="profile-level">
            <div><h2><Img src="3dab0.webp" className="" />VIP特权</h2><button type="button" data-action="info/VIP特权" className="profile-more">查看详情</button></div>
            <div className="profile-upgrade">
              <strong>{vip.current}</strong>
              <span role="progressbar" aria-label="升级进度" aria-valuenow={Math.round(vip.percent)} aria-valuemin={0} aria-valuemax={100}
                aria-valuetext={'text' in vip.line ? vip.line.text : `${vip.line.before}${vip.line.value}${vip.line.after}`}
                style={{ '--v2-progress': `${vip.percent}%` } as CSSProperties} />
              <strong>{vip.next ?? vip.current}</strong>
            </div>
            {'text' in vip.line ? <p>{vip.line.text}</p> : <p>{vip.line.before}<b>{vip.line.value}</b>{vip.line.after}</p>}
          </div>
        ) : <div aria-hidden="true" />}{/* VIP 关:中间那格留空,徽记仍落在第三列(`.pc-vip` 是三列网格) */}
        <div className="profile-emblem" aria-hidden="true"><Img src="profile-mark.svg" className="" /><Img src="profile-vip.webp" className="" /></div>
      </section>
      <section className="pc-wallet" aria-labelledby="pc-wallet-title">
        <h2 id="pc-wallet-title">我的钱包</h2>
        <div className="profile-funds">
          <div>
            <div className="profile-label">钱包余额
              <button type="button" data-action="balance" aria-label={hidden ? '显示金额' : '隐藏金额'} aria-pressed={hidden}>
                <Img src="02ff7.svg" className="pc-icon" />
                <svg viewBox="0 0 24 18" width="20" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M1.5 9Q12-6 22.5 9Q12 24 1.5 9Z" /><circle cx="12" cy="9" r="3" /></svg>
              </button>
            </div>
            <div className="profile-cash">
              {/* 设计稿这里叠一张画着演示金额的图(`profile-amount.svg`),真金额只做读屏文字 —— 图不搬,直接显示真金额 */}
              <output><span>{balance}</span></output>
              <button type="button" data-action="recover"><Img src="5451c.svg" className="pc-icon" />收回额度</button>
            </div>
          </div>
          <div className="profile-actions">
            {actions.map(([text, icon, action]) => <button key={action} type="button" data-action={action}><Img src={`${icon}.svg`} className="pc-icon" />{text}</button>)}
          </div>
        </div>
        <div className="profile-tools">
          {shortcuts.map(([label, icon]) => (
            <button key={label} type="button" data-action={`info/${label}`} className="profile-more"><span><Img src={`${icon}.webp`} className="" /></span>{label}</button>
          ))}
        </div>
      </section>
      <section className="pc-summary" aria-labelledby="pc-summary-title">
        <div>
          <h2 id="pc-summary-title">数据概览<button type="button" aria-label="刷新数据" data-action="refresh"><Img src="5451c.svg" className="pc-icon" /></button></h2>
          <div className="profile-periods" role="group" aria-label="统计周期">
            {V2_ME_PERIODS.map((p) => <button key={p} type="button" data-action={`period/${p}`} aria-pressed={p === period}>{p}</button>)}
          </div>
        </div>
        <div className="profile-metrics">
          {metrics.map(([label, value, action]) => (
            <button key={label} type="button" data-action={action}>
              <span className="profile-more">{label}</span><strong>{value}</strong>{action === 'legacy/bonus' ? <small>不含返水</small> : null}
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}

/**
 * `rewards` 可不传 = 两列六格「—」:服务端页面总会传(`test/v2Me.test.ts` 钉着接线);可选只为别处的渲染测试
 * (只关心眼睛 / 头像那几处)不必跟着造两列的数。
 */
export function MePage({ name, joinNote, vip, profit, rewards = V2_ME_REWARDS_FAILED }: {
  name: string; joinNote: string; vip: V2MeVip | null; profit: V2MeProfit; rewards?: V2MeRewards;
}) {
  const router = useRouter();
  const { member, notice, balanceHidden: hidden, setBalanceHidden: setHidden } = useV2Surfaces();
  const [balance, setBalance] = useState<string>(member?.balance ?? V2_ME_PENDING);
  // 余额卡跟着外壳那一份走(D-769):别处做了资金动作、或服务端重渲带来新数,这里一起变
  const shellBalance = member?.balance;
  useEffect(() => setBalance(shellBalance ?? V2_ME_PENDING), [shellBalance]);
  // 默认「今日」,两宽同一份(T09b #25:手机原先进页时三个周期都不选中)
  const [period, setPeriod] = useState<Period>('今日');

  useV2Logout();
  useV2Action('balance', () => setHidden((h) => !h));
  // 离开本页恢复显示(改前遮挡状态在本页、随页面卸载丢掉;收归外壳后照旧,不把「藏着」带到别的页)
  useEffect(() => () => setHidden(false), [setHidden]);
  // 后两列箭头:整页跳旧站(不用 router.push —— 软跳转不换根布局,旧页丢旧站顶栏 / 底栏,同优惠页 T09b #17)。
  useV2Action(V2_ME_LEGACY_ACTION_PREFIX, (a) => {
    const href = v2MeLegacyHref(a);
    if (href) window.location.assign(href);
  });
  useV2Action('period/', (a) => {
    const p = a.slice('period/'.length);
    const hit = V2_ME_PERIODS.find((x) => x === p);
    if (!hit) return;
    setPeriod(hit);
  });
  // 连点只发一次:上一次还没回来时再点直接忽略(实机连点两下曾发两次 GET /api/wallet)。
  const refreshing = useRef(false);
  useV2Action('refresh', async () => {
    if (refreshing.current) return;
    refreshing.current = true;
    try {
      const r = await v2Wallet();
      if (!r.ok) { notice(r.message); return; }
      setBalance(formatUsdCents(r.data.balance));
      router.refresh(); // 「实际盈亏」与两列的三个周期都在服务端取,重跑页面服务端那段拿新数
      notice(V2_REFRESHED);
    } finally {
      refreshing.current = false;
    }
  });

  const cents = profit[period];
  // 先得出显示串,再统一过「隐藏余额」(#27):两处金额同一个遮挡口径
  const shown = { balance, profit: cents === null ? V2_ME_PENDING : v2SignedUsdCents(cents) };
  const rebateCents = rewards.rebates[period];
  const bonusCents = rewards.promos[period];
  const props: ViewProps = {
    name, joinNote, vip, hidden, period,
    balance: v2MaskMoney(shown.balance, hidden),
    profit: v2MaskMoney(shown.profit, hidden),
    rebate: v2MaskMoney(rebateCents === null ? V2_ME_PENDING : v2UsdCents(rebateCents), hidden),
    bonus: v2MaskMoney(bonusCents === null ? V2_ME_PENDING : v2UsdCents(bonusCents), hidden),
  };
  return (
    <>
      <MeMobile {...props} />
      <V2Wide>
        <MeWide {...props} />
      </V2Wide>
    </>
  );
}
