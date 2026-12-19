'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { CSSProperties } from 'react';
import { useV2Action, useV2Surfaces, V2Wide } from '@/components/v2/common/V2Surfaces';
import { v2Wallet } from '@/lib/v2/api';
import { formatUsdCents } from '@/lib/money';
import { copyText } from '@/components/ui/clipboard';
import { V2PcTitle } from '../offers/OffersPage';
import { useV2Logout } from './useV2Logout';
import { V2_BALANCE_MASK, V2_ME_PERIODS, v2SignedUsdCents, type V2MeProfit, type V2MeVip } from './meView';

/**
 * /v2 个人中心(P4;设计稿 `templates/view-me.html` + 宽屏演示脚本 `pcProfile()`)。类名照模板原样,`data-n` 已删。
 *
 * 服务端页面给:显示名、「加入<站名>的第 N 天」整句(租户时区)、VIP 卡(VIP 中心同一口径;VIP 没开 / 取不到 = null 不画)。
 * 余额:外壳布局取的那一份(`member.balance`,`money.ts` 换算、`$` 前缀);「刷新」走 `v2Wallet` 重取;眼睛只切遮挡。
 * 点击:`recover`(收回额度)与 `info/*`、`wallet-deposit` 由外壳弹「暂未开放」;本页接 `balance` · `refresh` · `period/*` ·
 * `share`(复制本站地址)· `logout`(先确认)。
 *
 * 数据概览(D-680 选 B):「实际盈亏」三个周期由服务端页面按租户时区窗口取 `memberMoneyTotals(...).netCents` 传进来,
 * 切周期只换显示;「刷新」连同 `router.refresh()` 重取。显示走 `v2SignedUsdCents`(正数 `+$…`、负数 `-$…`),颜色沿用设计稿
 * 那一格的类(正负同色,设计稿没有负数色)。⚠️ **「返水返佣」「彩金优惠」六格没有现成口径,等 PO 定,保持「—」**,不自造口径。
 */
const asset = (f: string) => `/v2/assets/${f}`;
const Img = ({ src, className = 'f6', alt = '' }: { src: string; className?: string; alt?: string }) => (
  <img alt={alt} className={className} src={asset(src)} draggable={false} decoding="async" />
);

export const V2_ME_PENDING = '—';
export const V2_SHARE_OK = '已复制本站地址,发给好友即可';
export const V2_SHARE_FAIL = '复制失败,请手动复制浏览器地址栏里的网址';
export const V2_REFRESHED = '数据已刷新';

type Period = (typeof V2_ME_PERIODS)[number];

type ViewProps = {
  name: string;
  joinNote: string;
  vip: V2MeVip | null;
  balance: string;
  hidden: boolean;
  period: Period;
  periodTouched: boolean;
  /** 当前周期「实际盈亏」的显示串(取数失败 = 「—」)。 */
  profit: string;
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

function MeMobile({ name, joinNote, vip, balance, hidden, period, periodTouched, profit }: ViewProps) {
  return (
    <div className="f284 board profile-board" data-screen="me">
      <div className="f285"><Img src="56ec5.svg" /></div>
      <div className="f286 profile-content">
        <div className="f287">
          <div className="f288">
            <div className="f289"><div className="f290"><img alt="" className="f22" height="107.017" src={asset('b3f65.webp')} width="107.013" draggable={false} decoding="async" /></div></div>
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
                  <div className="f187" data-action="balance" role="button" tabIndex={0} aria-label={hidden ? '显示钱包余额' : '隐藏钱包余额'} aria-pressed={hidden}>
                    <div className="f188"><Img src="02ff7.svg" /></div>
                  </div>
                </div>
                <p className="f322">{hidden ? V2_BALANCE_MASK : balance}</p>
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
                  <div key={p} className="f337 period" data-action={`period/${p}`} role="button" tabIndex={0} aria-pressed={periodTouched && p === period}>
                    <div className="f338"><p className="f14" style={{ lineHeight: '36.0px' }}>{p}</p></div>
                  </div>
                ))}
              </div>
              <div className="f339">
                <div className="f340">
                  <div className="f341"><p className="f14" style={{ lineHeight: '45.0px' }}>{profit}</p></div>
                  <div className="f342"><div className="f343"><p className="f14" style={{ lineHeight: '34.0px' }}>实际盈亏</p></div><Arrow /></div>
                </div>
                <div className="f340">
                  <div className="f346"><p className="f14" style={{ lineHeight: '45.0px' }}>{V2_ME_PENDING}</p></div>
                  <div className="f342"><div className="f343"><p className="f14" style={{ lineHeight: '34.0px' }}>返水返佣</p></div><Arrow /></div>
                </div>
                <div className="f347">
                  <div className="f346"><p className="f14" style={{ lineHeight: '45.0px' }}>{V2_ME_PENDING}</p></div>
                  <div className="f348">
                    <div className="f342"><div className="f349"><p className="f14" style={{ lineHeight: '34.0px' }}>彩金优惠</p></div><Arrow /></div>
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
          </div>
        </div>
      </div>
      {/* 顶部假手机状态栏:演示图不画,框留着(同 P2 首页 / 本单优惠页) */}
      <div className="f365"><div className="f4" /></div>
    </div>
  );
}

function MoreRow({ cls, action, icon, label }: { cls: string; action: string; icon: string; label: string }) {
  return (
    <div className={cls} data-action={action} role="button" tabIndex={0}>
      <div className="f357"><div className="f358"><Img src={`${icon}.svg`} /></div></div>
      <p className="f359">{label}</p>
      <div className="f360"><Img src="03896.svg" /></div>
    </div>
  );
}

function MeWide({ name, joinNote, vip, balance, hidden, period, profit }: ViewProps) {
  const shortcuts: Array<[string, string]> = [['资金明细', '342ad'], ['投注记录', '88b6c'], ['盈亏报表', '122e2'], ['钱包管理', '0d699']];
  const actions: Array<[string, string, string]> = [['充值', 'recharge', 'wallet-deposit'], ['提款', 'withdraw', 'info/提款'], ['转账', '36ebe', 'info/转账']];
  // 外框(T02c,D-680 ③):设计稿账户页的宽屏骨架是 `.pc-frame.pc-profile-frame`(`pcDraw()`;顶栏下边距 13→20px 等,
  // 规则在 w2.css)。骨架属外壳 `PcFrame`,本页挂载时给它挂上这个类、卸载时摘掉;只在浏览器里跑(`V2Wide` 首渲染为 null)。
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const frame = root.current?.closest('.pc-frame');
    frame?.classList.add('pc-profile-frame');
    return () => frame?.classList.remove('pc-profile-frame');
  }, []);
  return (
    <main ref={root} className="pc-profile" aria-labelledby="pc-profile-title">
      <V2PcTitle title="个人中心" id="pc-profile-title" />
      <section className="pc-vip" aria-label="会员信息与 VIP 特权">
        <div className="profile-id"><Img src="75878.webp" className="" /><div><h2>{name}</h2><p>{joinNote}</p></div></div>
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
              <button type="button" data-action="balance" aria-label={hidden ? '显示钱包余额' : '隐藏钱包余额'} aria-pressed={hidden}>
                <Img src="02ff7.svg" className="pc-icon" />
                <svg viewBox="0 0 24 18" width="20" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M1.5 9Q12-6 22.5 9Q12 24 1.5 9Z" /><circle cx="12" cy="9" r="3" /></svg>
              </button>
            </div>
            <div className="profile-cash">
              {/* 设计稿这里叠一张画着演示金额的图(`profile-amount.svg`),真金额只做读屏文字 —— 图不搬,直接显示真金额 */}
              <output><span>{hidden ? V2_BALANCE_MASK : balance}</span></output>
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
          {['实际盈亏', '返水返佣', '彩金优惠'].map((label, i) => (
            <button key={label} type="button">
              <span className="profile-more">{label}</span><strong>{i === 0 ? profit : V2_ME_PENDING}</strong>{i === 2 ? <small>不含返水</small> : null}
            </button>
          ))}
        </div>
      </section>
    </main>
  );
}

export function MePage({ name, joinNote, vip, profit }: { name: string; joinNote: string; vip: V2MeVip | null; profit: V2MeProfit }) {
  const router = useRouter();
  const { member, notice } = useV2Surfaces();
  const [balance, setBalance] = useState<string>(member?.balance ?? V2_ME_PENDING);
  const [hidden, setHidden] = useState(false);
  const [period, setPeriod] = useState<Period>('今日');
  const [periodTouched, setPeriodTouched] = useState(false);

  useV2Logout();
  useV2Action('balance', () => setHidden((h) => !h));
  useV2Action('period/', (a) => {
    const p = a.slice('period/'.length);
    const hit = V2_ME_PERIODS.find((x) => x === p);
    if (!hit) return;
    setPeriod(hit);
    setPeriodTouched(true);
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
      router.refresh(); // 「实际盈亏」三个周期在服务端取,重跑页面服务端那段拿新数
      notice(V2_REFRESHED);
    } finally {
      refreshing.current = false;
    }
  });
  // 分享好友:点击时才取站点地址(首渲染不取浏览器值);只复制 `/v2` 首页地址,不带账号信息。
  // 写剪贴板走全站唯一出口 `copyText`(http 环境下退回旧路径),成功 / 失败各给一句。
  useV2Action('share', async () => {
    const url = `${window.location.origin}/v2`;
    notice((await copyText(url)) ? V2_SHARE_OK : V2_SHARE_FAIL);
  });

  const cents = profit[period];
  const props: ViewProps = { name, joinNote, vip, balance, hidden, period, periodTouched, profit: cents === null ? V2_ME_PENDING : v2SignedUsdCents(cents) };
  return (
    <>
      <MeMobile {...props} />
      <V2Wide>
        <MeWide {...props} />
      </V2Wide>
    </>
  );
}
