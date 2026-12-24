'use client';
import { useState, type ComponentType } from 'react';
import { Alert } from '@/components/ui/Alert';
import { CopyButton } from '@/components/ui/CopyButton';
import { copyText } from '@/components/ui/clipboard';
import {
  ArrowUpOutlined, NfggCheckOutlined, NfggCoinOutlined, NfggDocumentOutlined,
  NfggShareOutlined, NfggWarningOutlined, TeamOutlined, UserOutlined,
} from '@/components/ui/icons';
import { formatUsd, formatUsdCents } from '@/lib/money';
import { EXAMPLE_TURNOVER_CENTS, referralRateExample } from '@/lib/referralRateDisplaySpec';
import { REFERRAL_LEVEL_WHO, referralLevelCount } from '@/lib/referralPageView';
import type { ReferralView } from './referralView';

/**
 * 推广分销的**手机形态**(2026-09-22,设计稿 `NFGG-H5-推广分销.html`)。
 *
 * ── 与桌面刻意不同的是什么 ─────────────────────────────────────────────────
 * **共用的那一半是数据与口径**:两端读同一个 `/api/account/referrals`,金额一律 `formatUsd`,
 * 比例与算例一律走 `referralRateDisplaySpec` —— 各算一遍的形态是「手机说返 0.6%、电脑说 0.5%」。
 * **刻意不同的那一半是排版**:手机把一长条八张卡拆成**四个页内标签**(概览 / 我的邀请 /
 * 佣金明细 / 比例表),因为在 390px 上一路滚到「佣金明细」要滑过六屏;电脑一屏能并排看完,
 * 拆标签反而多两次点击。**不收敛** —— 这是两端各自的设计,不是过渡态。
 *
 * ── 标签是组件状态,不是路由 ───────────────────────────────────────────────
 * 设计稿如此,且这四个标签**不是对外地址**:没有 Banner、没有菜单、没有客服话术指向它们
 * (与游戏厅那几个厅地址正相反 —— 那些是对外资产,所以必须是真路由)。代价是刷新回到「概览」,
 * 已知并接受。要改成路由之前先答:谁会链到它、进不进 `trackPaths`。
 *
 * ── 与设计稿的取舍 ─────────────────────────────────────────────────────────
 * **二维码**:2026-09-22 我曾按「删了手机上扫码拉人归零」留下它,**PO 当日推翻** ——
 * 「严格和原型一致」。改成设计稿那一版:链接行上「复制 + 分享」,分享走系统分享面板
 * (面板里本来就有微信 / 相册等去处,比一张只能当面扫的码更实用)。桌面的二维码不动。
 * **仍然与设计稿不同的只剩一条**:**未开放 / 已暂停两档收起推广码与比例**。设计稿在这两档下
 * 照样摆推广码卡,而返佣盘点 #2 明确定过:此刻拉人一分钱都不会产生,摆着就是在招揽。
 * 这一条改不改是 PO 的决定,已单独提出。这一条比设计稿晚、也更硬。
 */
export type ReferralTab = 'home' | 'invites' | 'earn' | 'rates';

/** 存的是图标**组件**不是元素:模块顶层放 JSX 的话,它在 import 那一刻就求值,
 *  比测试里补的 React 全局还早,整个文件 import 不进来(2026-09-22 实撞)。 */
const TABS: [ReferralTab, string, ComponentType][] = [
  ['home', '概览', TeamOutlined],
  ['invites', '我的邀请', UserOutlined],
  ['earn', '佣金明细', NfggCoinOutlined],
  ['rates', '比例表', NfggDocumentOutlined],
];

const SUB = { color: 'var(--au-sub)' };
const INK = { color: 'var(--au-ink)' };

/** 编号说明块。序号是装饰,内容才是给玩家看的。 */
function Rules({ items }: { items: React.ReactNode[] }) {
  return (
    <div className="nfgg-ref-rules glass-thin">
      {items.map((node, i) => <div key={i}><i aria-hidden>{i + 1}</i><span>{node}</span></div>)}
    </div>
  );
}

function SectionHead({ title, note }: { title: string; note?: React.ReactNode }) {
  return <div className="nfgg-ref-h2"><b style={INK}>{title}</b>{note && <span>{note}</span>}</div>;
}

/** 一张比例表(分类 / 场馆共用)。列数跟着真实层数走,与桌面同一个 `levels` 数组。 */
function RateTable({ title, rows, levels, boostActive }: {
  title: string; rows: ReferralView['ratesByCategory']; levels: number; boostActive: boolean;
}) {
  if (rows.length === 0) return null;
  const cols = { gridTemplateColumns: `minmax(0,1fr) repeat(${levels}, 52px)` };
  return (
    <>
      <SectionHead title={title} note={boostActive
        ? <span className="nfgg-ref-boost"><ArrowUpOutlined />活动加成中</span>
        : undefined} />
      <section className="nfgg-ref-rates glass">
        <div style={cols}>
          <span>场馆 / 分类</span>
          {Array.from({ length: levels }, (_, i) => <span key={i} className="lv">{i + 1} 级</span>)}
        </div>
        {rows.map((r) => (
          <div key={r.key} style={cols}>
            <span className="nm" style={INK}>{r.label}</span>
            {Array.from({ length: levels }, (_, i) => {
              const v = r.levels[i];
              return <span key={i} className="lv" data-zero={!v || /^0(\.0+)?%$/.test(v)}>{v ?? '—'}</span>;
            })}
          </div>
        ))}
      </section>
    </>
  );
}

export function ReferralMobile({ data, link, claiming, msg, moreBusy, moreErr, openDay, setOpenDay, onClaim, onMore, fmtDate, initialTab = 'home' }: {
  data: ReferralView;
  link: string;
  claiming: boolean;
  msg: { text: string; variant: 'success' | 'error' } | null;
  moreBusy: 'earnings' | 'invitees' | null;
  moreErr: string | null;
  openDay: string | null;
  setOpenDay: (d: string | null) => void;
  onClaim: () => void;
  onMore: (kind: 'earnings' | 'invitees') => void;
  fmtDate: (iso: string) => string;
  /**
   * 首屏停在哪个标签。默认「概览」。
   * 存在的理由有两个:① 四个标签的内容**只在选中时渲染**,守卫要逐个验就得进得去
   *(`test/referralMobile.test.ts`);② 将来若要做深链(客服说「去比例表看看」),接缝就在这里。
   */
  initialTab?: ReferralTab;
}) {
  const [tab, setTab] = useState<ReferralTab>(initialTab);
  const [shareHint, setShareHint] = useState<string | null>(null);
  const onShare = async () => {
    setShareHint(null);
    try {
      if (typeof navigator !== 'undefined' && navigator.share) {
        await navigator.share({ title: '来玩', text: '用我的链接注册', url: link });
        return;
      }
      // 复制走全站单源 `copyText`:`navigator.clipboard` **只在 https / localhost 存在**,
      // 而演示环境与局域网联调都走 http —— 直接用它那里会静默失效(守卫 `clipboardFallback` 钉着)。
      const ok = await copyText(link);
      setShareHint(ok ? '这台设备没有系统分享,已把链接复制到剪贴板。' : '这台设备没有系统分享,请用旁边的「复制」。');
    } catch (e) {
      // 玩家自己取消分享面板不算失败,不要报错(那会让他以为哪里坏了)
      if (e instanceof DOMException && e.name === 'AbortError') return;
      setShareHint('分享没成功,可以用旁边的「复制」把链接发给好友。');
    }
  };
  const paused = data.programState === 'off';
  const levels = referralLevelCount(data.ratesByCategory, data.venueRates);
  const lifetime = data.earningsTotals[0]?.total ?? '0';
  const example = referralRateExample(data.ratesByCategory);
  // 下一档里程碑:没有更高档时不写「还差 N 人」—— 全部达成还提示「还差」是自相矛盾的。
  const next = data.milestones.find((m) => data.effectiveInvites < m.invites);

  return (
    <div className="space-y-3 lg:hidden">
      <nav aria-label="推广分销" className="nfgg-promo-tabs">
        <div className="au-chiprow relative">
          {TABS.map(([key, label, Icon]) => (
            <button
              key={key} type="button" onClick={() => setTab(key)}
              className="au-seg inline-flex items-center gap-1.5" data-active={tab === key}
            >
              <span className="nfgg-promo-tab-icon" aria-hidden><Icon /></span>{label}
            </button>
          ))}
        </div>
      </nav>

      {paused && (
        <div className="nfgg-ref-owe glass-thin">
          <NfggWarningOutlined />
          <div>
            推广返佣<b>已暂停</b>:好友下注不再产生新的佣金,里程碑奖金也暂停发放。
            已经算出来的佣金不受影响,满门槛照常领取。
          </div>
        </div>
      )}

      {tab === 'home' && (
        <>
          <section className="nfgg-ref-sum glass">
            <div className="nfgg-ref-sum-top">
              <div>
                <div className="nfgg-ref-cap">未领佣金</div>
                <div className="nfgg-ref-big" style={data.claimable ? undefined : INK}>{formatUsd(data.pendingUsd)}</div>
              </div>
              <button type="button" className="nfgg-ref-claim" disabled={!data.claimable || claiming} onClick={onClaim}>
                {claiming ? '领取中…' : data.claimable ? '领取' : '未达门槛'}
              </button>
            </div>
            <div className="nfgg-ref-cells">
              <div><div className="k">累计佣金</div><div className="v" style={INK}>{formatUsd(lifetime)}</div></div>
              <div>
                <div className="k">有效邀请</div>
                <div className="v" style={INK}>{data.effectiveInvites}<span className="ml-1 text-[11px] font-semibold" style={SUB}>/ {data.total} 人</span></div>
              </div>
            </div>
            {!data.claimable && (
              <p className="text-xs leading-relaxed" style={SUB}>满 <b style={INK}>{formatUsd(data.minClaim)}</b> 才能领取,继续推广就会攒起来。</p>
            )}
            {Number(data.owedUsd) > 0 && (
              <div className="nfgg-ref-owe">
                <NfggWarningOutlined />
                <div>
                  当前有 <b>{formatUsd(data.owedUsd)}</b> 待抵扣:之前有下线的注单被撤销、那部分佣金你已经领走了,
                  <b>新产生的佣金会先抵扣这部分</b>,抵完后重新开始累计。
                </div>
              </div>
            )}
            {msg && <Alert msg={msg.text} variant={msg.variant} />}
          </section>

          {/* 已暂停时不摆推广码与二维码:此刻拉人不会产生任何收益(返佣盘点 #2) */}
          {!paused && (
            <section className="nfgg-ref-code glass">
              <SectionHead title="我的推广码" note="别人注册时填它,或直接用链接" />
              <div className="nfgg-ref-codebox">
                <code>{data.referralCode}</code>
                <CopyButton value={data.referralCode} className="shrink-0 !px-3 !py-1.5 !text-xs" />
              </div>
              {link && (
                <div className="nfgg-ref-linkrow">
                  <span>{link}</span>
                  <CopyButton value={link} className="shrink-0 !px-2.5 !py-1 !text-xs" />
                  {/* 分享走系统分享面板。**不按「浏览器支不支持」决定渲不渲染** ——
                      那是个服务端与浏览器必然不同的值,首渲染读它会导致水合失败;
                      一律渲染,点的时候不支持就退回复制,并且**要给信号**(不能点了没反应)。 */}
                  <button type="button" className="nfgg-ref-share" onClick={onShare}>
                    <NfggShareOutlined />分享
                  </button>
                </div>
              )}
              {shareHint && <p className="text-xs" style={SUB}>{shareHint}</p>}
            </section>
          )}

          {!paused && data.milestones.length > 0 && (
            <>
              <SectionHead title="邀请里程碑" note={<>按<b style={INK}>有效邀请</b>算,不是注册数</>} />
              <section className="nfgg-ref-code glass">
                <div className="flex items-baseline gap-2">
                  <b className="text-sm" style={INK}>已有效邀请 <span className="font-mono tabular-nums" style={{ color: 'var(--au-tag)' }}>{data.effectiveInvites}</span> 人</b>
                  {next && <span className="ml-auto text-[11px]" style={SUB}>下一档还差 {next.invites - data.effectiveInvites} 人</span>}
                </div>
                <div className="nfgg-ref-pbar">
                  <i style={{ width: `${next ? Math.min(100, Math.round((data.effectiveInvites / next.invites) * 100)) : 100}%` }} />
                </div>
                <div className="nfgg-ref-miles">
                  {data.milestones.map((m) => {
                    const on = data.effectiveInvites >= m.invites;
                    return (
                      <div key={m.invites} className="nfgg-ref-mile" data-on={on}>
                        <span className="d">{on ? <NfggCheckOutlined /> : m.invites}</span>
                        <span className="n">{m.invites} 人</span>
                        <span className="a" style={on ? undefined : INK}>{formatUsd(m.reward)}</span>
                      </div>
                    );
                  })}
                </div>
                <Rules items={[
                  <>里程碑奖励{data.milestoneWagering > 0
                    ? <>需完成 <b>{data.milestoneWagering} 倍流水</b>后才可提现,<b>{data.milestoneExpiryDays} 天</b>内未完成将过期收回</>
                    : <><b>无需打码</b>,直接进可提现余额</>}。</>,
                  <><b>有效邀请</b>指累计充值与累计有效投注都达到本站门槛的好友;注册了没玩的不计入。好友当天的下注次日计入。</>,
                ]} />
              </section>
            </>
          )}
        </>
      )}

      {tab === 'invites' && (
        <>
          <SectionHead title="我的邀请" note={`共 ${data.total} 人 · 有效 ${data.effectiveInvites} 人`} />
          {data.referrals.length === 0 ? (
            <div className="nfgg-record-empty glass-thin">
              <TeamOutlined />
              <b>还没有邀请记录</b>
              <span>把上一页的推广码或链接分享给好友吧。</span>
            </div>
          ) : (
            <div className="nfgg-record-list">
              {data.referrals.map((r) => (
                <div key={r.id} className="nfgg-record-card glass-thin">
                  {/* 有效 / 未有效两档:头像圈与右侧小字都跟着走。判据来自服务端的 `effective`
                      (与里程碑数人头同一个 SQL 片段),**页面不拿投注额去猜**。 */}
                  <span className="nfgg-record-icon nfgg-ref-invitee" data-effective={r.effective} aria-hidden><UserOutlined /></span>
                  <div className="nfgg-record-main">
                    <div className="min-w-0">
                      <div className="nfgg-record-title"><b>{r.username}</b></div>
                      <div className="nfgg-record-meta"><span>注册于 {fmtDate(r.joinedAt)}</span></div>
                    </div>
                    <div className="nfgg-record-right" data-effective={r.effective}>
                      <b>{formatUsd(r.wageredUsd)}</b>
                      <span>{r.effective ? '有效邀请' : '未达有效'}</span>
                    </div>
                  </div>
                </div>
              ))}
              {data.referralsNext && (
                <button type="button" className="nfgg-record-loader" disabled={moreBusy === 'invitees'} onClick={() => onMore('invitees')}>
                  {moreBusy === 'invitees' ? '加载中…' : '加载更多'}
                </button>
              )}
            </div>
          )}
          <Rules items={[
            <>用户名<b>按站点规则打码</b>显示,你只看得到前两位。</>,
            <>「共 {data.total} 人」是<b>数据库真计数</b>,不是这一页几行加出来的 —— 翻到第几页都不影响它。</>,
          ]} />
        </>
      )}

      {tab === 'earn' && (
        <>
          <section className="nfgg-ref-sum glass">
            <div className="nfgg-ref-sum-top">
              <div>
                <div className="nfgg-ref-cap">累计佣金</div>
                <div className="nfgg-ref-big">{formatUsd(lifetime)}</div>
              </div>
            </div>
            <div className="nfgg-ref-cells">
              <div><div className="k">本月</div><div className="v" style={INK}>{formatUsd(data.monthUsd)}</div></div>
              <div><div className="k">昨日</div><div className="v" style={INK}>{formatUsd(data.yesterdayUsd)}</div></div>
            </div>
            <p className="text-xs leading-relaxed" style={SUB}>全部历史佣金合计(含已领取的,也含规则调整前按旧规则算出的佣金)。</p>
          </section>
          <SectionHead title="每日佣金" note="按结算日列,点开看各游戏分类" />
          {data.earnings.length === 0 ? (
            <div className="nfgg-record-empty glass-thin">
              <NfggCoinOutlined />
              <b>暂无佣金记录</b>
              <span>好友的投注次日结算后会出现在这里。</span>
            </div>
          ) : (
            <div className="nfgg-record-list">
              {data.earnings.map((e) => {
                const open = openDay === e.dateKey;
                return (
                  <div key={e.dateKey} className="nfgg-record-card glass-thin" data-open={open}>
                    <span className="nfgg-record-icon" aria-hidden><NfggCoinOutlined /></span>
                    <button
                      type="button" className="nfgg-record-main text-left" aria-expanded={open}
                      onClick={() => setOpenDay(open ? null : e.dateKey)}
                    >
                      <div className="min-w-0">
                        <div className="nfgg-record-title"><b>{e.dateKey}</b></div>
                        {/* 「下线有效投注」读的是 `ReferralDailyEarning.turnoverCents` 的当天求和 ——
                            与计佣用的是同一张表同一个字段,不另算(各算一遍就是分佣纠纷)。 */}
                        <div className="nfgg-record-meta"><span>下线有效投注 {formatUsd(e.turnoverUsd)}</span></div>
                      </div>
                      <div className="nfgg-record-right">
                        <b style={{ color: 'var(--au-up)' }}>+{formatUsd(e.amount)}</b>
                        <span>{open ? '收起' : '明细'}</span>
                      </div>
                    </button>
                    {open && (
                      <div className="nfgg-record-bits">
                        {e.byCategory.map((c) => (
                          <div key={c.key}><span>{c.label}</span><span>+{formatUsd(c.amount)}</span></div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
              {data.earningsNext && (
                <button type="button" className="nfgg-record-loader" disabled={moreBusy === 'earnings'} onClick={() => onMore('earnings')}>
                  {moreBusy === 'earnings' ? '加载中…' : '加载更多'}
                </button>
              )}
            </div>
          )}
        </>
      )}

      {tab === 'rates' && (
        data.ruleState === 'adjusting' ? (
          <div className="nfgg-ref-owe glass-thin">
            <NfggWarningOutlined />
            <div>
              <b>比例规则调整中</b>,新规则尚未生效,这里暂不列出比例 ——
              列一个即将作废的比例比不列更糟。已经算出来的佣金可照常领取。
            </div>
          </div>
        ) : paused ? (
          <p className="px-1 text-xs leading-relaxed" style={SUB}>推广返佣已暂停,暂不列出比例。已算出的佣金照常领取。</p>
        ) : (
          <>
            <RateTable title="按游戏分类" rows={data.ratesByCategory} levels={levels} boostActive={data.boostActive} />
            <RateTable title="按场馆(覆盖分类)" rows={data.venueRates} levels={levels} boostActive={false} />
            <Rules items={[
              <>比例按<b>有效投注</b>计算,不看输赢,每日结算一次;<b>页面显示的数就是结算用的数</b>。</>,
              <>场馆有单独配置时<b>覆盖</b>该场馆所属分类的比例。</>,
              <>{Array.from({ length: levels }, (_, i) => `${i + 1} 级 = ${REFERRAL_LEVEL_WHO[i]}`).join(' · ')}。</>,
              ...(example ? [<>例:1 级好友某天在「{example.label}」有效投注 <b className="font-mono tabular-nums">{formatUsdCents(EXAMPLE_TURNOVER_CENTS)}</b> → 次日你得 <b className="font-mono tabular-nums" style={{ color: 'var(--au-amt)' }}>{formatUsdCents(example.cents)}</b>。</>] : []),
              ...(data.boostActive ? [<>当前有<b>活动加成</b>,上表已是<b>含加成后的比例</b>,不用再自己乘一遍。</>] : []),
            ]} />
          </>
        )
      )}

      {moreErr && <Alert msg={`加载更多失败:${moreErr}`} variant="error" />}
    </div>
  );
}
