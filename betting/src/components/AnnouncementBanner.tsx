'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { SoundOutlined } from '@/components/ui/icons';

interface Ann { id: string; title: string; body: string }

// 首页公告位:**静态一行、可关闭**(PO 2026-09-20 定;顶部跑马灯 2026-09-13 已删 —— 自己动的东西抢注意力,
// 而公告多数时候不需要被读第二遍)。取数在服务端(`homePage` 取最新一条已发布公告,置顶优先),这里只管展示与关闭。
//
// 关闭记在浏览器 localStorage、按公告 id 各记各的(换一条新公告会再出现)。
// **首渲染是隐藏的、挂载后才按 localStorage 决定要不要出来** —— 服务端拿不到 localStorage,首渲染就画出来的话
// 关过的玩家每次刷新都会先闪一下(还得靠水合后再收回);读存储失败(隐私模式)按「没关过」处理,宁可多显示一条公告。
export function AnnouncementBanner({ ann }: { ann: Ann | null }) {
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (!ann) return;
    let dismissed = false;
    try { dismissed = localStorage.getItem(`ann_dismissed_${ann.id}`) === '1'; } catch { /* 读不了就当没关过 */ }
    setShow(!dismissed);
  }, [ann]);

  if (!ann || !show) return null;
  return (
    <div
      className="flex items-center gap-2.5 rounded-2xl px-3 py-2.5 text-xs"
      style={{ background: 'var(--au-chip)', border: 'var(--au-bw) solid var(--au-hair)' }}
      role="status"
    >
      <span
        className="grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full"
        style={{ background: 'linear-gradient(135deg, var(--au-acc-from), var(--au-acc-to))', color: 'var(--au-onacc)' }}
        aria-hidden
      >
        <SoundOutlined />
      </span>
      <p className="min-w-0 flex-1 truncate">
        <b style={{ color: 'var(--au-tag)' }}>{ann.title}</b>
        <span className="ml-2" style={{ color: 'var(--au-sub)' }}>{ann.body}</span>
      </p>
      <Link href="/notifications" className="shrink-0 font-bold" style={{ color: 'var(--au-tag)' }}>查看</Link>
      <button
        type="button"
        onClick={() => { try { localStorage.setItem(`ann_dismissed_${ann.id}`, '1'); } catch { /* 存不了就只关这一次 */ } setShow(false); }}
        className="shrink-0 text-sm leading-none transition-opacity hover:opacity-100"
        style={{ color: 'var(--au-sub)', opacity: 0.7 }}
        aria-label="关闭公告"
      >
        ✕
      </button>
    </div>
  );
}
