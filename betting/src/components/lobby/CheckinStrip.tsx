'use client';
import { useCallback, useEffect, useState } from 'react';
import { CheckinCelebration } from '@/components/CheckinCelebration';
import { formatUsd } from '@/lib/money';

interface Day { day: number; amount: string; claimed: boolean; isNext: boolean }
interface Status { enabled: boolean; canClaim: boolean; streak: number; nextDay: number; schedule: Day[] }

/* ---------------- 首页签到条 ----------------
   位于 banner 上方;未签到时显示连签进度 + 一键签到;
   签到成功 → 中央庆祝弹窗(撒花)→ 弹窗结束后本条自动隐藏。
   今日已签 / 未登录不渲染。 */
export function CheckinStrip() {
  const [data, setData] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [celebrate, setCelebrate] = useState<{ amount: string; streak: number } | null>(null);
  const [hidden, setHidden] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/account/checkin');
      const json = await res.json();
      if (json.ok) setData(json.data);
    } catch { /* 未登录/瞬时错误:不渲染 */ }
  }, []);
  // 挂载时取一次;此后**监听 `wallet:changed`**(登录/注册成功、钱包变动都会发)。
  // 只发不收是这个组件原来的缺陷:它在未登录的首页就已挂载并拿到空结果,而登录走的是
  // `router.refresh()` —— 那只重渲染服务端组件,客户端组件不重挂载,于是它永远停在空态。
  useEffect(() => {
    load();
    const onChange = () => { setHidden(false); load(); };
    window.addEventListener('wallet:changed', onChange);
    return () => window.removeEventListener('wallet:changed', onChange);
  }, [load]);

  async function claim() {
    if (busy || !data?.canClaim) return;
    setBusy(true);
    try {
      const res = await fetch('/api/account/checkin', { method: 'POST' });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '签到失败');
      window.dispatchEvent(new CustomEvent('wallet:changed'));
      setCelebrate({ amount: String(json.data.amount), streak: Number(json.data.streak) });
    } catch {
      setBusy(false); // 失败保留按钮可重试
    }
  }

  // 租户关掉每日签到 → **整条不渲染**(T13)。这里显式判 `enabled`,不借 `canClaim`
  // 顺带盖住:`canClaim` 的语义是"今天还没签",借它的话谁改了那个口径,
  // 这条就会在关闭的站点上悄悄回来,而它自带一颗直接发起领取的按钮。
  // ⚠️ 本组件目前**没有任何页面在渲染**(首页 2026-08-16 换成静态稿之后失去宿主),
  // 闸照样要装:它复活的那天不该带着一个绕过开关的领取按钮回来。
  if (data && !data.enabled) return null;
  if (hidden || !data || !data.canClaim) {
    // 弹窗可能仍在展示(条已无需渲染内容,但要保住 portal)
    return celebrate ? <CheckinCelebration amount={celebrate.amount} streak={celebrate.streak} onDone={() => { setCelebrate(null); setHidden(true); }} /> : null;
  }
  const today = data.schedule.find((d) => d.isNext);

  return (
    <>
      <div className="glass flex items-center gap-3 rounded-2xl px-4 py-2.5 sm:gap-4">
        <span aria-hidden className="text-lg leading-none">📅</span>
        <b className="whitespace-nowrap text-sm font-extrabold">连续签到第 {data.streak} 天</b>
        <span className="hidden items-center gap-1 sm:flex" aria-hidden>
          {data.schedule.map((d) => (
            <i key={d.day} className="h-[5px] w-[18px] rounded" style={{ background: d.claimed ? 'var(--au-tag)' : 'var(--au-hair)' }} />
          ))}
        </span>
        {today && (
          <span className="whitespace-nowrap font-mono text-xs font-semibold" style={{ color: 'var(--au-sub)' }}>
            今日可领 <b style={{ color: 'var(--au-tag)' }}>{formatUsd(today.amount)}</b>
          </span>
        )}
        <span className="flex-1" />
        <button onClick={claim} disabled={busy} className="au-btn au-btn-sm shrink-0">
          {busy ? '签到中…' : '签到'}
        </button>
      </div>
      {celebrate && <CheckinCelebration amount={celebrate.amount} streak={celebrate.streak} onDone={() => { setCelebrate(null); setHidden(true); }} />}
    </>
  );
}
