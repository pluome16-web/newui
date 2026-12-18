'use client';
import { useState } from 'react';
import Link from 'next/link';
import { RightOutlined } from '@/components/ui/icons';

// 账户总览的「待办」。数据全部来自 memberBadges(复用各功能自己的读侧函数,不重算口径)。
//
// **一条都没有时,调用方整块不渲染** —— 不显示「暂无待办」的空占位。
// 空状态占着总览顶部一块位置,比没有更烦。
export interface TodoItem {
  tone: 'info' | 'warn' | 'good' | 'muted';
  title: string;
  desc: string;
  href: string;
  cta: string;
}

export interface TodoSummary {
  claimableCount: number;
  claimableAmount: string | null;
  pendingCount: number;
  missingCount: number;
}

const DOT: Record<TodoItem['tone'], string> = {
  info: 'var(--au-tag)',
  warn: 'var(--au-down)',
  good: 'var(--au-up)',
  muted: 'var(--au-sub)',
};

/**
 * 电脑端原型 `.todo .ti` 那一格的 emoji(PO 2026-09-23 定电脑端小图标照原型用 emoji)。**只看落点与档位**(都是页面已经给的字段),
 * 不重算任何口径:在途两类同落 `/wallet`,按 tone 分(info = 充值待到账 ⬇️ · warn = 提现处理中 ⬆️)。认不出来的给一个中性的 📌。
 */
function pcIconOf(it: TodoItem): string {
  if (it.href === '/wallet') return it.tone === 'warn' ? '⬆️' : '⬇️';
  if (it.href === '/checkin') return '📅';
  if (it.href === '/rebate') return '💧';
  if (it.href === '/referral') return '👥';
  if (it.href === '/account/security') return '🔑';
  if (it.href === '/wallet/addresses') return '🔗';
  return '📌';
}

export function TodoList({ items, summary }: { items: TodoItem[]; summary: TodoSummary }) {
  const [open, setOpen] = useState(false);
  const rows = (
    <div className="flex flex-col gap-2">
      {items.map((it) => (
        <Link key={it.title} href={it.href}
          className="glass-hover flex items-center gap-3 rounded-2xl px-4 py-3"
          style={{ background: 'var(--au-chip)' }}>
          <span aria-hidden className="h-2 w-2 shrink-0 rounded-full" style={{ background: DOT[it.tone] }} />
          <span className="min-w-0 flex-1">
            <b className="block truncate text-[13px] font-bold">{it.title}</b>
            <small className="block truncate text-[11.5px]" style={{ color: 'var(--au-sub)' }}>{it.desc}</small>
          </span>
          <span className="shrink-0 text-[11.5px] font-bold" style={{ color: 'var(--au-tag)' }}>{it.cta}</span>
          <span className="shrink-0 text-xs" style={{ color: 'var(--au-sub)' }} aria-hidden><RightOutlined /></span>
        </Link>
      ))}
    </div>
  );

  return (
    <>
      <div className="glass overflow-hidden rounded-3xl lg:hidden">
        <button type="button" className="nfgg-account-todo-bar w-full text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <span className="nfgg-account-todo-icon" aria-hidden>!</span>
          <span className="text-base font-extrabold">待办</span>
          <span className="nfgg-account-todo-pills">
            {summary.claimableCount > 0 && (
              <i data-tone="good">{summary.claimableCount} 项可领{summary.claimableAmount ? ` ${summary.claimableAmount}` : ''}</i>
            )}
            {summary.pendingCount > 0 && <i data-tone="warn">{summary.pendingCount} 笔在途</i>}
            {summary.missingCount > 0 && <i>{summary.missingCount} 项待补</i>}
          </span>
          <span className="shrink-0 text-[11px] font-bold" style={{ color: 'var(--au-sub)' }}>{open ? '收起' : '展开'}⌄</span>
        </button>
        {open && <div className="border-t p-3" style={{ borderColor: 'var(--au-hair)' }}>{rows}</div>}
      </div>
      {/* 电脑端:原型「待办」卡 —— 图标 + 标题 / 说明 + 右侧文字链接;「待你补」那一档(muted)按原型标成琥珀色图标底。 */}
      <div className="pc-ac-card hidden lg:block">
        <h3>待办</h3>
        <div className="pc-ac-todo">
          {items.map((it) => (
            <div key={it.title} className={`pc-ac-ti${it.tone === 'muted' ? ' pc-ac-warn' : ''}`}>
              <span className="pc-ac-ic" aria-hidden>{pcIconOf(it)}</span>
              <div className="min-w-0"><b>{it.title}</b><small>{it.desc}</small></div>
              <Link href={it.href}>{it.cta}</Link>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
