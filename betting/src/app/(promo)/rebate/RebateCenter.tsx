'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { CalendarOutlined, DollarOutlined } from '@/components/ui/icons';
import { PromoIntro } from '@/components/aurora/PromoNav';
import { rebateDetailHref } from '@/components/aurora/promoRoutes';
import {
  RebateTable, RebateModeStrip,
  type VipView,
} from '../vip/shared';
import { formatUsdCents } from '@/lib/money';
import { NfggStateCard } from '@/components/aurora/NfggStateCard';

// 返水页(优惠中心「返水」标签)。2026-09-11 改版第一期,示意图 `docs/prototypes/2026-09-11-rebate-redesign.html`:
//   顶部 = 可领取 + 「昨日返水 / 累计返水 / 已领取」;下面一条按定价模式说话(阶梯定价说上限,
//   **等级定价什么都不说** —— VIP 进度模块 2026-09-12 用户定删除);
//   比例表按类别切换;场馆卡片的「明细 ›」只看那一个场馆。
// 领取制(PRD 2026-07-13):返水计提进「可领取」,满门槛手动领取到可用余额。
interface ClaimData {
  enabled: boolean;
  // 返水开关关 = 不再产生新的返水,但已经挣到的照常显示与领取(2026-09-04 审计 #4;
  // 开关按 PRD D-1 是返水自己那个,不是 VIP 总开关)。
  accrualStopped: boolean;
  totalCents: string; claimedCents: string; claimableCents: string; minClaimCents: string;
  /** 昨日返水(2026-09-11,PO 定口径 A):昨天打的流水产生的返水,含今天凌晨结出的日结部分。 */
  yesterdayRebateCents: string;
  canClaim: boolean;
  claimRecords: { at: string; amountCents: string }[];
}

export function RebateCenter() {
  const [view, setView] = useState<VipView | null>(null);
  const [claim, setClaim] = useState<ClaimData | null>(null);
  const [viewFailed, setViewFailed] = useState(false);
  const [claimFailed, setClaimFailed] = useState(false);

  const loadClaim = useCallback(async () => {
    try {
      const json = await fetch('/api/vip/rebate/claim', { cache: 'no-store' }).then((r) => r.json());
      if (!json.ok) throw new Error();
      setClaim(json.data);
      setClaimFailed(false);
    } catch {
      setClaimFailed(true);
    }
    // (原来这里还有一个 `claimDone`,是给「VIP 关闭」那个分支判「显示可领取还是显示暂未开放」用的。
    //  2026-09-07 T07 把那个分支整个去掉之后它再没有消费方 —— 留着就是一个没人读的开关。)
  }, []);

  const loadCore = useCallback(async () => {
    // 勘误(2026-09-23):原来这里同时取 `/api/vip/rewards` 喂电脑端内嵌明细;PO 定电脑端照 PC 原型不内嵌明细
    // (明细只在 `/rebate/detail`),那份数据再没有消费方,一并不取。
    const [viewResult] = await Promise.allSettled([
      fetch('/api/vip?live=1').then((r) => r.json()),
    ]);
    if (viewResult.status === 'fulfilled' && viewResult.value.ok) {
      setView(viewResult.value.data);
      setViewFailed(false);
    } else {
      setViewFailed(true);
    }
  }, []);

  useEffect(() => {
    // `live=1`:次日场馆的「今日已打」要实时汇总(返水第二期);VIP 页不显示比例表,不带。
    loadCore();
    loadClaim();
  }, [loadClaim, loadCore]);

  if (!view && viewFailed) return <Shell><NfggStateCard tone="error" title="返水信息加载失败" description="当前无法读取返水比例与进度，请检查网络后重试。" actionLabel="重新加载" onAction={loadCore} /></Shell>;
  if (!view) return <Shell><Skeleton /></Shell>;

  // ── 这一页**不再按 VIP 开关分岔**(2026-09-07 战役 T07,PRD D-1)────────────
  // 返水改按场馆定价之后,比例表的行来自场馆表、费率来自 `config.rebate`,
  // 两样都与 VIP 无关 —— 所以「VIP 关着就看不到比例表」这条旧行为一并去掉了
  // (T04 在这里留过一句待办,指名交给本单)。
  // 停不停计提由**返水自己的开关**决定,只影响页面上说哪句话,不影响能看到什么:
  //   · `view.rebateAccrualStopped` → 比例表顶部那条「返水已停止计提」;
  //   · `claim.accrualStopped` → 领取卡片旁边那句(同一个开关,两处各说各的位置)。
  // 已挣到的钱**任何一档都照常显示与领取**(审计 #4:开关只停计提,不没收)。
  // 顶部那一条是否出现由 `RebateModeStrip` 自己判:**只有阶梯定价才出现**(说今日上限),
  // 等级定价下整条不渲染 —— VIP 进度 2026-09-12 用户定从这一页删除,升级进度归 VIP 页。
  // 这一页仍然不读 VIP 开关。
  return (
    <Shell>
      {!claim && !claimFailed && <div className="au-skel h-32 w-full rounded-3xl" />}
      {claimFailed && (
        <NfggStateCard
          compact={Boolean(claim)}
          tone="error"
          title={claim ? '金额刷新失败' : '可领取返水加载失败'}
          description={claim ? '下面保留的是上次读取结果。' : '比例表仍可查看，可领取金额暂时没有读取到。'}
          actionLabel="重试"
          onAction={loadClaim}
        />
      )}
      <MyRebateCard claim={claim} onClaimed={loadClaim} />
      <DesktopRebateTop claim={claim} onClaimed={loadClaim} />
      <div className="nfgg-rebate-mode-strip"><RebateModeStrip view={view} /></div>
      <RebateTable view={view} detailLinks />
      {/* ── 明细:**只在独立页 `/rebate/detail`**(手机 2026-09-12 起;电脑 2026-09-23 PO 定照 PC 原型不内嵌)──
          手机从下面这一行进;电脑从左侧竖栏「└ 返水明细」与「累计返水」卡上的「明细 ›」进(原型同款)。
          `test/rebatePage.test.ts` 钉两端的入口。 */}
      <RebateDetailEntry />
      <RulesFooter view={view} />
    </Shell>
  );
}

/**
 * 手机端通往返水明细独立页的入口(电脑端不渲染 —— 那边明细就在下面,
 * 再放一个下钻入口就是同一件事一屏两处)。
 *
 * **一行,不是整卡式入口**:它是同一功能的下钻,不是导航卡,所以不堆数字
 * (个人中心那批「整卡式入口」被逐页删掉时定下的判据)。
 *
 * ⚠️ 这是手机端看明细的**唯一入口**(另一处是比例表卡片上的「明细 ›」),删它之前
 * 先按屏宽形态数一遍还剩哪些门。
 */
function RebateDetailEntry() {
  return (
    <Link
      href={rebateDetailHref()}
      className="glass-thin flex items-center gap-3 rounded-2xl p-4 lg:hidden"
    >
      <span className="shrink-0" style={{ color: 'var(--au-tag)' }}><CalendarOutlined /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-bold" style={{ color: 'var(--au-ink)' }}>返水明细</span>
        <span className="block text-xs" style={{ color: 'var(--au-sub)' }}>按天查看每笔返水与领取记录</span>
      </span>
      <span className="shrink-0 text-sm font-semibold" style={{ color: 'var(--au-tag)' }}>查看 ›</span>
    </Link>
  );
}

/** 领取返水这一个动作(POST + 刷新余额 + 回报结果)。手机卡与电脑三格卡**共用这一份**,不各写一遍。 */
function useRebateClaim(onClaimed: () => void) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const doClaim = async () => {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch('/api/vip/rebate/claim', { method: 'POST' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '领取失败');
      setMsg({ ok: true, text: `已领取 ${formatUsdCents(json.data.amountCents)},已入可用余额` });
      window.dispatchEvent(new Event('wallet:changed'));
      onClaimed();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : '领取失败' });
    } finally { setBusy(false); }
  };
  return { busy, msg, doClaim };
}

// 我的返水:可领取(主视觉)+ 领取按钮 + 昨日返水 / 累计 / 已领取。领取成功派发 wallet:changed 刷新余额。
// 电脑端(2026-09-23 PC 改版)不渲染这张,由下面的 `DesktopRebateTop` 三格卡承接。
function MyRebateCard({ claim, onClaimed }: { claim: ClaimData | null; onClaimed: () => void }) {
  const { busy, msg, doClaim } = useRebateClaim(onClaimed);

  if (!claim) return null;

  // 从来没有产生过返水的玩家:第一眼要看到「怎么才有」,而不是一张 $0.00 的卡片。
  const never = BigInt(claim.totalCents) <= 0n;

  return (
    <div className="nfgg-rebate-sumcard glass rounded-3xl p-5 sm:p-6 lg:hidden">
      <div className="nfgg-rebate-sumtop flex flex-wrap items-center gap-4">
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--au-sub)' }}><DollarOutlined />可领取返水</p>
          <p className="mt-1 font-mono text-3xl font-extrabold tabular-nums" style={{ color: 'var(--au-tag)' }}>{formatUsdCents(claim.claimableCents)}</p>
        </div>
        <div className="flex flex-col items-end gap-1.5">
          <button className="au-btn" disabled={busy || !claim.canClaim} onClick={doClaim}>
            {busy ? '领取中…' : <><span className="lg:hidden">领取</span><span className="hidden lg:inline">领取到余额</span></>}
          </button>
          {!claim.canClaim && (
            <span className="text-xs" style={{ color: 'var(--au-sub)' }}>
              {/* 门槛配成 0 时不能写「满 $0.00 可领取」—— 那句话解释不了按钮为什么灰着(审计 #11)。 */}
              {BigInt(claim.claimableCents) <= 0n ? '暂无可领取返水' : `满 ${formatUsdCents(claim.minClaimCents)} 可领取`}
            </span>
          )}
        </div>
      </div>
      {/* 三个都是已经发生的钱(PO 定:不放「今日预计」)。「昨日返水」按口径 A:昨天打的流水产生的返水。 */}
      <div className="nfgg-rebate-sumstats mt-3 grid grid-cols-2 gap-2 border-t pt-3 lg:grid-cols-3" style={{ borderColor: 'var(--au-hair)' }}>
        <div data-stat="yesterday"><Stat label="昨日返水" value={formatUsdCents(claim.yesterdayRebateCents ?? '0')} color="var(--au-amt)" /></div>
        <div data-stat="total"><Stat label="累计返水" value={formatUsdCents(claim.totalCents)} /></div>
        <div data-stat="claimed" className="hidden lg:block"><Stat label="已领取" value={formatUsdCents(claim.claimedCents)} /></div>
      </div>
      {never && (
        <p className="mt-2 text-xs" style={{ color: 'var(--au-sub)' }}>
          在下面这些场馆玩游戏就会产生返水,满门槛就能领到余额。
          <Link href="/games" className="ml-1 whitespace-nowrap font-semibold" style={{ color: 'var(--au-tag)' }}>去玩游戏 ›</Link>
        </p>
      )}
      {/* 停了要说清「停的是计提,不是这笔钱」—— 只把按钮留着不说话的话,玩家会以为钱要没。
          没停时**一个字都不说**:没停却说停了是反话的另一半(test/rebateSwitchSemantics ⑥)。 */}
      {claim.accrualStopped && (
        <p className="mt-2 text-xs" style={{ color: 'var(--au-sub)' }}>
          <b style={{ color: 'var(--au-down)' }}>返水已停止计提</b> —— 之后的投注不再产生新的返水;上面这笔照常可领。
        </p>
      )}
      {msg && <p className="mt-2 text-xs" style={{ color: msg.ok ? 'var(--au-up)' : 'var(--au-down)' }}>{msg.text}</p>}
    </div>
  );
}

/**
 * 电脑端返水顶部三格(2026-09-23 PC 改版,原型 `NFGG-PC-优惠中心` 的 `.rbtop`):
 * 可领取(主格,带领取按钮)· 累计返水(带「明细 ›」进明细页)· 昨日返水。数与领取动作和手机那张卡同源。
 */
function DesktopRebateTop({ claim, onClaimed }: { claim: ClaimData | null; onClaimed: () => void }) {
  const { busy, msg, doClaim } = useRebateClaim(onClaimed);
  if (!claim) return null;
  const never = BigInt(claim.totalCents) <= 0n;
  return (
    <div className="hidden lg:block">
      <div className="pc-rbtop">
        <div className="pc-rb pc-rb-main">
          <small>可领取返水</small>
          <b>{formatUsdCents(claim.claimableCents)}</b>
          {claim.canClaim ? (
            <button type="button" className="pc-bigbtn" disabled={busy} onClick={doClaim}>{busy ? '领取中…' : '领取'}</button>
          ) : (
            // 门槛配成 0 时不能写「满 $0.00 可领取」—— 那句话解释不了为什么领不了(审计 #11)。
            <small>{BigInt(claim.claimableCents) <= 0n ? '暂无可领取返水' : <>满 <em>{formatUsdCents(claim.minClaimCents)}</em> 才能领取,继续游戏就会攒起来。</>}</small>
          )}
        </div>
        <div className="pc-rb">
          <small>累计返水</small>
          <b>{formatUsdCents(claim.totalCents)}</b>
          <small>已领取 {formatUsdCents(claim.claimedCents)} · <Link href={rebateDetailHref()} className="pc-rb-link">明细 ›</Link></small>
        </div>
        <div className="pc-rb">
          <small>昨日返水</small>
          <b>{formatUsdCents(claim.yesterdayRebateCents ?? '0')}</b>
          <small>含今天凌晨结出的日结部分</small>
        </div>
      </div>
      {never && (
        <p className="pc-note mt-3">
          在下面这些场馆玩游戏就会产生返水,满门槛就能领到余额。
          <Link href="/games" className="pc-rb-link ml-1 whitespace-nowrap">去玩游戏 ›</Link>
        </p>
      )}
      {claim.accrualStopped && (
        <p className="pc-note pc-note-warn mt-3">返水已停止计提:<b>之后的投注不再产生新的返水</b>,上面这笔照常可领。</p>
      )}
      {msg && <p className={`pc-note mt-3 ${msg.ok ? 'pc-note-good' : 'pc-note-bad'}`}>{msg.text}</p>}
    </div>
  );
}

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>{label}</p>
      <p className="truncate font-mono text-sm font-bold tabular-nums" style={{ color: color ?? 'var(--au-ink)' }}>{value}</p>
    </div>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-5">
      <PromoIntro subtitle="有效投注自动计提返水,满门槛一键领取到可用余额。" />
      {children}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="space-y-4">
      <div className="au-skel h-32 w-full rounded-3xl" />
      <div className="au-skel h-52 w-full rounded-3xl" />
      <div className="au-skel h-48 w-full rounded-3xl" />
    </div>
  );
}

function RulesFooter({ view }: { view: VipView }) {
  const [open, setOpen] = useState(false);
  const tzH = view.timezoneOffsetMin / 60;
  return (
    <div className="glass-thin rounded-2xl p-4">
      <button className="flex w-full items-center justify-between text-sm font-semibold" style={{ color: 'var(--au-ink)' }} onClick={() => setOpen(!open)}>
        <span>返水规则</span><span style={{ color: 'var(--au-sub)' }}>{open ? '▲' : '▼'}</span>
      </button>
      {open && (
        <ul className="mt-3 space-y-1.5 text-xs leading-relaxed" style={{ color: 'var(--au-sub)' }}>
          <li>· <b>比例</b>:每款游戏归属<b>一个场馆</b>,按该场馆的比例计算;上面的比例表按「类别 → 场馆」列出。</li>
          <li>· <b>不落任何场馆的游戏不返水</b>:比例表里没有的场馆,在那里下注不产生返水(VIP 经验不受影响)。</li>
          <li>· <b>实时</b>:每笔下注结算即时计提;<b>日结</b>:次日按当日累计有效投注统一计提。结算方式按场馆各自设定。</li>
          <li>· <b>领取</b>:计提进「可领取」,满最低领取金额后一键领取,直入可提现余额,无需二次打码;可领取余额不过期。</li>
          <li>· <b>阶梯</b>:按<b>当日在该场馆</b>的累计有效投注定档,达档后当日全额按该档比例计;各场馆各自定档,互不相干。</li>
          <li>· <b>昨日返水</b>:昨天打的流水产生的返水,含今天凌晨才结出来的日结部分(日结在零点后约 1 小时内完成)。</li>
          <li>· 结算时区:UTC{tzH >= 0 ? '+' : ''}{tzH},日结每日零点切日。所有比例/门槛以当前配置为准。</li>
        </ul>
      )}
    </div>
  );
}
