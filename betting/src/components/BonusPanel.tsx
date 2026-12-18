'use client';
import { useCallback, useEffect, useState } from 'react';
import { GiftOutlined, NfggGiftOutlined } from '@/components/ui/icons';
import { useSiteTime } from '@/components/aurora/SiteTime';
import { formatUsd } from '@/lib/money';
import { NfggStateCard } from '@/components/aurora/NfggStateCard';

// 奖金中心(只读):进行中(FIFO 最早未完成,置顶大卡)+ 排队中(灰卡编号)+ 历史。
// 奖金来自 充值/返现/手动/VIP 四件套礼金;锁定后打够流水自动转入可提现余额。范围外游戏的
// 打码顺延推进后续礼金。wallet:changed 时刷新(一笔下注可能推进/解锁)。

// 每笔奖金下面原来有一块「打码范围」(比例标签 + 说明 + 存量老格式的旧标签),
// 2026-09-11 PO 定删(PRD `2026-09-11-venue-name-vendor-only` §3.4):打码怎么推进一个字没改,
// 只是不在这里列出来;玩家要看某款游戏算几成,打开那款游戏,游戏头上有「打码 X%」标签。
interface ActiveGrant { id: string; name: string; position: number; amount: string; required: string; progress: string; progressPct: number; expiresAt: string }
interface HistoryItem { id: string; status: string; amount: string; converted: string; createdAt: string }
/** 出款条件(2026-09-11,积木台批 2)。`blocking` = 现在真的挡着提现;
 *  不挡的(人工稽核)同样要显示 —— 提现被审时玩家得知道为什么。 */
interface Hold { id: string; ruleName: string; kind: string; blocking: boolean; text: string }
interface Summary { lockedDisplay: string; active: ActiveGrant[]; history: HistoryItem[]; withdrawalHolds?: Hold[] }

const STATUS_LABEL: Record<string, string> = { COMPLETED: '已转入余额', EXPIRED: '已过期', CANCELLED: '已取消' };

export function BonusPanel() {
  const t = useSiteTime();

  const [data, setData] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/account/bonus');
      const json = await res.json();
      if (!json.ok) throw new Error();
      setData(json.data);
      setFailed(false);
    } catch {
      // 刷新失败保留旧数据，但不能再用无限骨架把失败吞掉。
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const onChange = () => load();
    window.addEventListener('wallet:changed', onChange);
    window.addEventListener('focus', onChange);
    return () => {
      window.removeEventListener('wallet:changed', onChange);
      window.removeEventListener('focus', onChange);
    };
  }, [load]);

  const sub = { color: 'var(--au-sub)' };
  const current = data?.active.find((a) => a.position === 0);
  const queued = data?.active.filter((a) => a.position > 0) ?? [];
  const holds = data?.withdrawalHolds ?? [];

  if (!data && failed) {
    return <NfggStateCard tone="error" title="奖金信息加载失败" description="当前没有读取到你的奖金与解锁进度，请检查网络后重试。" actionLabel="重新加载" onAction={load} />;
  }

  return (
    <>
    <div className="nfgg-bonus-panel glass space-y-5 rounded-3xl p-5 sm:p-6 lg:hidden">
      {failed && data && <NfggStateCard compact tone="error" title="刷新失败" description="下面保留的是上次加载结果，重新加载后才会更新。" actionLabel="重试" onAction={load} />}
      {/* 锁定奖金总额概要(页面 h1 已承载「奖金中心」标题,此处仅留资金概要) */}
      <div className="nfgg-bonus-total flex items-center justify-between rounded-2xl p-3.5" style={{ background: 'var(--au-chip)', border: '1px solid var(--au-hair)' }}>
        <span className="inline-flex items-center gap-2 text-sm font-semibold" style={{ color: 'var(--au-ink)' }}>
          <span className="hidden lg:inline"><GiftOutlined style={{ color: 'var(--au-tag)' }} /></span><span className="lg:hidden"><NfggGiftOutlined /></span>锁定奖金总额
        </span>
        <span className="font-mono text-xl font-bold tabular-nums" style={{ color: 'var(--au-prize)' }}>{data ? formatUsd(data.lockedDisplay) : loading ? '加载中…' : '—'}</span>
      </div>

      {/* ── 出款条件 ───────────────────────────────────────────────────────────
          **放在最上面**:玩家来这一页最常见的问题就是「我为什么提不了现」。
          挡着的用警示色、只是要审的用普通色 —— 两者对他的意义完全不同
          (一个是「现在提不了」,一个是「能提,但要等人看一眼」)。 */}
      {holds.length > 0 && (
        <div className="nfgg-bonus-holds rounded-2xl p-4" style={{ background: 'var(--au-chip)', border: '1px solid var(--au-hair)' }}>
          <p className="text-sm font-bold" style={{ color: 'var(--au-ink)' }}>出款条件</p>
          <div className="mt-2 space-y-1.5">
            {holds.map((h) => (
              <p key={h.id} className="text-xs leading-relaxed" style={h.blocking ? { color: 'var(--au-down)' } : sub}>
                {h.text}
              </p>
            ))}
          </div>
        </div>
      )}

      {/* 进行中(置顶大卡) */}
      {current && (
        <div className="nfgg-bonus-grant rounded-2xl p-4" style={{ background: 'var(--au-chip)', border: '1px solid var(--au-hair)' }}>
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-sm font-bold" style={{ color: 'var(--au-ink)' }}>
              <span className="rounded-pill px-2 py-0.5 text-xs" style={{ background: 'var(--au-prize)', color: 'var(--au-onacc)' }}>进行中</span>
              {current.name}
            </span>
            <span className="font-mono text-base font-bold tabular-nums" style={{ color: 'var(--au-prize)' }}>{formatUsd(current.amount)}</span>
          </div>
          <div className="mt-2.5 h-2.5 overflow-hidden rounded-full" style={{ background: 'var(--au-hair)' }}>
            <div className="h-full rounded-full transition-all" style={{ width: `${Math.min(100, current.progressPct)}%`, background: 'linear-gradient(90deg, var(--au-acc-from), var(--au-acc-to))' }} />
          </div>
          <div className="mt-1 flex items-center justify-between text-xs" style={sub}>
            <span className="font-mono tabular-nums">打码 {formatUsd(current.progress)} / {formatUsd(current.required)}({current.progressPct}%)</span>
            <span>到期 {t.date(current.expiresAt)}</span>
          </div>
        </div>
      )}

      {/* 排队中(灰卡编号) */}
      {queued.length > 0 && (
        <div className="nfgg-bonus-queue space-y-2">
          <p className="text-[11px] uppercase tracking-wider" style={sub}>排队中</p>
          {queued.map((g) => (
            <div key={g.id} className="nfgg-bonus-queued glass-thin rounded-2xl p-3 opacity-80">
              <div className="flex items-center justify-between text-sm">
                <span className="inline-flex items-center gap-1.5" style={{ color: 'var(--au-ink)' }}>
                  <span className="rounded-pill px-1.5 py-0.5 text-xs font-mono" style={{ background: 'var(--au-hair)', color: 'var(--au-sub)' }}>#{g.position + 1}</span>
                  {g.name}
                </span>
                <span className="font-mono tabular-nums" style={{ color: 'var(--au-sub)' }}>{formatUsd(g.amount)}</span>
              </div>
              <p className="mt-1 text-xs" style={sub}>将在上一个完成后开始打码</p>
            </div>
          ))}
        </div>
      )}

      {data && data.active.length === 0 && data.history.length === 0 && (
        <NfggStateCard title="暂无奖金记录" description="充值奖励、亏损返现与 VIP 礼金到账后，会在这里显示金额和解锁进度。" />
      )}

      {/* 历史 */}
      {data && data.history.length > 0 && (
        <div className="nfgg-bonus-history space-y-1 border-t pt-3" style={{ borderColor: 'var(--au-hair)' }}>
          <p className="text-[11px] uppercase tracking-wider" style={sub}>历史奖金</p>
          {data.history.slice(0, 5).map((h) => (
            <div key={h.id} className="flex items-center justify-between text-xs" style={sub}>
              <span>{t.date(h.createdAt)} · {STATUS_LABEL[h.status] ?? h.status}</span>
              <span className="font-mono tabular-nums">{h.status === 'COMPLETED' ? `+${formatUsd(h.converted)}` : formatUsd(h.amount)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
    {/* 电脑端(2026-09-23 PO 定电脑端严格照 PC 原型 VIP 页「我的奖金」的 `.bn` 行):同一份 `data`,只换画法。 */}
    <div className="pc-bnlist hidden lg:flex">
      {failed && data && <p className="pc-note pc-note-bad">刷新失败,下面保留的是上次加载结果。<button type="button" className="pc-link" onClick={load}>重试</button></p>}
      {data && (
        <div className="pc-rsum">锁定奖金总额 <b>{formatUsd(data.lockedDisplay)}</b><span>打够流水后自动转入可提现余额</span></div>
      )}
      {holds.map((h) => (
        <p key={h.id} className={`pc-note ${h.blocking ? 'pc-note-bad' : ''}`}>{h.text}</p>
      ))}
      {current && (
        <div className="pc-bn">
          <div className="pc-bh"><span aria-hidden>🎫</span><b>{current.name} · {formatUsd(current.amount)}</b><span className="pc-st" data-tone="run">打码中</span></div>
          <div className="pc-bp"><span>打码进度 {formatUsd(current.progress)} / {formatUsd(current.required)} · 到期 {t.date(current.expiresAt)}</span><b>{current.progressPct}%</b></div>
          <div className="pc-bnbar" aria-hidden><i style={{ width: `${Math.min(100, current.progressPct)}%` }} /></div>
        </div>
      )}
      {queued.map((g) => (
        <div key={g.id} className="pc-bn">
          <div className="pc-bh"><span aria-hidden>🎫</span><b>{g.name} · {formatUsd(g.amount)}</b><span className="pc-st" data-tone="mut">排队 #{g.position + 1}</span></div>
          <div className="pc-bp"><span>将在上一个完成后开始打码</span></div>
        </div>
      ))}
      {data && data.history.slice(0, 5).map((h) => (
        <div key={h.id} className="pc-bn">
          <div className="pc-bh">
            <span aria-hidden>🎫</span>
            <b>{t.date(h.createdAt)} · {formatUsd(h.amount)}</b>
            <span className="pc-st" data-tone={h.status === 'COMPLETED' ? 'ok' : h.status === 'EXPIRED' ? 'bad' : 'mut'}>{STATUS_LABEL[h.status] ?? h.status}</span>
          </div>
          <div className="pc-bp"><span>{h.status === 'COMPLETED' ? `打码已完成,已自动转入可提现余额 +${formatUsd(h.converted)}` : (STATUS_LABEL[h.status] ?? h.status)}</span></div>
        </div>
      ))}
      {data && data.active.length === 0 && data.history.length === 0 && (
        <div className="pc-empty2"><span aria-hidden>🎫</span>暂无奖金记录 —— 充值奖励、亏损返现与 VIP 礼金到账后会显示在这里。</div>
      )}
      {!data && loading && <div className="au-skel h-24 w-full rounded-2xl" />}
    </div>
    </>
  );
}
