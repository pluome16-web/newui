'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Alert } from '@/components/ui/Alert';
import { CheckinCelebration } from '@/components/CheckinCelebration';
import { CheckCircleOutlined, NfggCalendarOutlined, NfggCheckOutlined, NfggCloseOutlined } from '@/components/ui/icons';
import { formatUsd } from '@/lib/money';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { NfggStateCard } from '@/components/aurora/NfggStateCard';

// 每日签到(「我的」内嵌)。连签奖励递增,满 7 天后每天固定发第 7 天奖励,断签回第 1 天。
// 复用 /api/account/checkin;领取后派发 wallet:changed 让余额胶囊与资产速览刷新。
// 成功后弹中央庆祝层 + 撒花(与首页 CheckinStrip 共用 CheckinCelebration)。

// 窄屏 4 列两行(7 个格子放不下带小数的美元金额),第 7 天(封顶奖励、金额最大)占两格铺满第二行;
// ≥sm 回到 7 列一排,此时它只占一格。骨架屏与真格共用,免得加载前后布局跳。
const LAST_DAY_SPAN = 'col-span-2 sm:col-span-1';

interface Day { day: number; amount: string; claimed: boolean; isNext: boolean }
interface Status { canClaim: boolean; streak: number; nextDay: number; schedule: Day[] }

export function CheckinPanel({ compact = false, onClose, closeHref }: { compact?: boolean; onClose?: () => void; closeHref?: string }) {
  const [data, setData] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [celebrate, setCelebrate] = useState<{ amount: string; streak: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/account/checkin', { cache: 'no-store' });
      const json = await res.json();
      if (!json.ok) throw new Error();
      setData(json.data);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  async function claim() {
    if (busy || !data?.canClaim) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/api/account/checkin', { method: 'POST' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '签到失败');
      window.dispatchEvent(new CustomEvent('wallet:changed'));
      setCelebrate({ amount: String(json.data.amount), streak: Number(json.data.streak) });
      await load(); // 庆祝层展示期间静默刷新格子,关掉即见新状态
    } catch (e) {
      setMsg('❌ ' + (e instanceof Error ? e.message : '签到失败'));
    } finally {
      setBusy(false);
    }
  }

  if (failed && !data) return <NfggStateCard tone="error" title="签到信息加载失败" description="暂时无法确认今天是否可签到，请重新加载后再操作。" actionLabel="重新加载" onAction={load} />;

  const siteTime = useSiteTime();
  const next = data?.schedule.find((day) => day.isNext) ?? data?.schedule.find((day) => day.day === data.nextDay) ?? null;

  return (
    <div className={compact ? 'nfgg-checkin-panel' : 'glass rounded-3xl p-5'}>
      {failed && data && <NfggStateCard compact tone="error" title="签到状态刷新失败" description="下面保留的是上次结果，请重试后再签到。" actionLabel="重试" onAction={load} />}
      {compact && (
        <div className="nfgg-checkin-head lg:hidden">
          <span className="nfgg-checkin-head-icon" aria-hidden><NfggCalendarOutlined /></span>
          <b>每日签到</b>
          {onClose ? (
            <button type="button" className="nfgg-checkin-close" onClick={onClose} aria-label="关闭"><NfggCloseOutlined /></button>
          ) : closeHref ? (
            <Link href={closeHref} className="nfgg-checkin-close" aria-label="关闭"><NfggCloseOutlined /></Link>
          ) : null}
        </div>
      )}
      <div className={`flex items-start justify-between gap-4${compact ? ' lg:hidden' : ''}`}>
        <div className="min-w-0">
          {!compact && <h2 className="text-base font-extrabold" style={{ color: 'var(--au-ink)' }}>每日签到</h2>}
          {!compact && <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--au-sub)' }}>
            连签奖励递增,满 7 天后每天按第 7 天发放;断签从第 1 天重新开始。
          </p>}
          {compact && <p className="nfgg-checkin-streak">已连签 <b>{data?.streak ?? '—'}</b> 天</p>}
        </div>
        <div className={compact ? 'nfgg-checkin-reset' : 'shrink-0 text-right'}>
          {compact ? <span>断签从第 1 天重来</span> : null}
          {!compact && <>
          <p className="text-[10px] font-semibold uppercase tracking-wider" style={{ color: 'var(--au-sub)' }}>连续</p>
          {data
            ? <p className="font-mono text-lg font-extrabold tabular-nums" style={{ color: 'var(--au-tag)' }}>{data.streak} 天</p>
            : <div className="au-skel mt-1 h-6 w-12 rounded" />}
          </>}
        </div>
      </div>

      <div className={`nfgg-checkin-grid mt-4 grid grid-cols-7 gap-1.5${compact ? ' lg:hidden' : ''}`}>
        {data
          ? data.schedule.map((d) => <DayTile key={d.day} day={d} />)
          : Array.from({ length: 7 }, (_, i) => (
            <div key={i} className={`au-skel h-[62px] rounded-xl ${i === 6 ? LAST_DAY_SPAN : ''}`} />
          ))}
      </div>

      {compact && data && !data.canClaim ? (
        <div className="nfgg-checkin-done lg:hidden"><NfggCheckOutlined aria-hidden /><span>今天已经签过了，明天回来继续领取。</span></div>
      ) : (
        <button onClick={claim} disabled={busy || !data || !data.canClaim} className={compact ? 'nfgg-checkin-claim lg:hidden' : 'au-btn mt-4 h-11 w-full'}>
          {!data ? '加载中…' : data.canClaim ? (busy ? '签到中…' : compact ? `签到 · 领 ${formatUsd(next?.amount ?? '0')}` : '立即签到') : '今日已签到'}
        </button>
      )}

      {compact && <p className="nfgg-checkin-note lg:hidden">第 7 天金额最大；领满 7 天后下一轮从第 1 天重新开始。</p>}

      {/* 电脑端弹窗(2026-09-23 PO 定电脑端严格照 PC 原型 `#ckModal`):标题 · 连签大字 + 说明 · 七格一排(金额 + 状态)·
          右下「关闭 / 立即签到」。数与签到动作和上面手机那一套同源(同一份 `data`、同一个 `claim`),只换画法。 */}
      {compact && (
        <div className="pc-ck hidden lg:block">
          <h3>每日签到</h3>
          <div className="pc-ckhead">
            <span className="pc-ckn">已连签 {data?.streak ?? '—'} 天</span>
            <small>断签从第 1 天重来 · 第 7 天金额最大;领满 7 天后下一轮从第 1 天重新开始。<br />站点时间 {siteTime.tzLabel}</small>
          </div>
          <div className="pc-ckgrid">
            {data
              ? data.schedule.map((d) => (
                <div key={d.day} data-state={d.claimed ? 'done' : d.isNext ? 'today' : undefined}>
                  第 {d.day} 天<b>{formatUsd(d.amount)}</b>
                  <small>{d.claimed ? '✓ 已签' : d.isNext ? (data.canClaim ? '今天' : '明天') : d.day === 7 ? '金额最大' : ''}</small>
                </div>
              ))
              : Array.from({ length: 7 }, (_, i) => <div key={i} className="au-skel h-[74px]" />)}
          </div>
          <div className="pc-ckacts">
            {onClose ? <button type="button" className="pc-pghost" onClick={onClose}>关闭</button>
              : closeHref ? <Link href={closeHref} className="pc-pghost">关闭</Link> : null}
            <button type="button" className="pc-bigbtn" onClick={claim} disabled={busy || !data || !data.canClaim}>
              {!data ? '加载中…' : data.canClaim ? (busy ? '签到中…' : '立即签到') : '今天已经签过了,明天回来能领'}
            </button>
          </div>
        </div>
      )}

      {msg && <div className="mt-3"><Alert msg={msg} /></div>}

      {celebrate && (
        <CheckinCelebration amount={celebrate.amount} streak={celebrate.streak} onDone={() => setCelebrate(null)} />
      )}
    </div>
  );
}

function DayTile({ day: d }: { day: Day }) {
  // 已签 = --au-up 柔和底;今日可签 = --au-tag 柔和底 + 描边;未解锁 = 中性 chip。
  const tone = d.claimed ? 'var(--au-up)' : d.isNext ? 'var(--au-tag)' : null;
  return (
    <div
      // 第 7 天跨两格(`LAST_DAY_SPAN`)是设计稿与线上共有的形态,**别在换 data-state 时顺手丢掉** ——
      // 丢了的话七格挤成一行,第 7 天那格的「连签满一轮」说明放不下。
      className={`nfgg-checkin-day flex flex-col items-center justify-center gap-1 rounded-xl px-1 py-2.5 text-center ${d.day === 7 ? LAST_DAY_SPAN : ''}`}
      data-state={d.claimed ? 'done' : d.isNext ? 'today' : 'idle'}
      style={tone
        ? {
          background: `color-mix(in srgb, ${tone} 12%, transparent)`,
          border: `1px solid color-mix(in srgb, ${tone} ${d.isNext ? 45 : 25}%, transparent)`,
        }
        : { background: 'var(--au-chip)', border: '1px solid transparent' }}
    >
      <span className="text-xs leading-none" style={{ color: 'var(--au-sub)' }}>第{d.day}天</span>
      {d.claimed
        ? <span className="text-sm leading-none" style={{ color: 'var(--au-up)' }}><span className="lg:hidden"><NfggCheckOutlined /></span><span className="hidden lg:inline"><CheckCircleOutlined /></span></span>
        : (
          <span
            className="font-mono text-xs font-bold leading-none tabular-nums"
            style={{ color: d.isNext ? 'var(--au-tag)' : 'var(--au-ink)' }}
          >
            {formatUsd(d.amount)}
          </span>
        )}
    </div>
  );
}
