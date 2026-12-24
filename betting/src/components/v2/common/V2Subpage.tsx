'use client';

import type { ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { V2_HOME } from '@/lib/v2/nextPath';
import { V2PcTitle, useV2ProfileFrame } from '@/components/v2/pages/offers/OffersPage';
import { useV2Logout } from '@/components/v2/pages/me/useV2Logout';
import { useV2Surfaces, V2Wide } from './V2Surfaces';

type Props = {
  title: string;
  /** 右侧链接,走外壳公共分派(如 `info/盈亏报表`)。 */
  right?: { label: string; action: string };
  children: ReactNode;
};

/**
 * 二级页框架(T01;用法见 docs/campaigns/2026-12-24-v2-features/v2-subpage-pattern.md)。
 * 手机 = 「‹」+ 标题 + 右侧链接 + 内容(底栏是外壳的);宽屏 = `V2PcTitle` + 内容,放进 `V2Wide`。
 * 两种宽度**只渲染一份** children(表单不会出现两套同 id 的输入框),切宽度会重挂 ——
 * 所以页面状态放在调用 `V2Subpage` 的那个组件里,别放在 children 里的小组件上。
 */
export function V2Subpage(props: Props) {
  const { wide } = useV2Surfaces();
  return wide ? <V2Wide><Wide {...props} /></V2Wide> : <Phone {...props} />;
}

function RightLink({ right }: Pick<Props, 'right'>) {
  return right ? <button type="button" className="v2s-link" data-action={right.action}>{right.label}</button> : null;
}

function Phone({ title, right, children }: Props) {
  const router = useRouter();
  const { canGoBack } = useV2Surfaces();
  const back = () => {
    if (canGoBack()) router.back();
    else router.push(V2_HOME);
  };
  return (
    <div className="board v2s v2s-phone">
      <header className="v2s-head">
        <button type="button" className="v2s-back" onClick={back} aria-label="返回上一页">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none"><path d="M15 5l-7 7 7 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </button>
        <h1>{title}</h1>
        <span className="v2s-head-right"><RightLink right={right} /></span>
      </header>
      {children}
    </div>
  );
}

function Wide({ title, right, children }: Props) {
  const root = useV2ProfileFrame<HTMLElement>();
  useV2Logout(); // V2PcTitle 右边的「退出登录」
  return (
    <main ref={root} className="v2s v2s-wide" aria-labelledby="v2s-title">
      <V2PcTitle title={title} id="v2s-title" />
      {right ? <div className="v2s-wide-right"><RightLink right={right} /></div> : null}
      {children}
    </main>
  );
}
