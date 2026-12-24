'use client';

import { SupportWidget } from '@/components/aurora/SupportWidget';
import { openSupport } from '@/lib/openSupport';
import { V2_SUPPORT_ACTION } from '@/lib/v2/entries';
import { useV2Action, useV2Surfaces } from '../common/V2Surfaces';

/**
 * /v2 的在线客服(T03):挂与旧站同一个挂件,接「联系客服」入口 —— 就地打开面板,不跳页;本站没接客服就说明。
 *
 * `key` 按玩家:登录、换账号后重挂一次,向客服重新报身份(挂件脚本本身只挂一次)。退出时切断身份在 `v2Logout()`。
 * 挂件自带的悬浮球两种宽度都不显示(`globals.css` <1024 · `styles/pc/shell.css` ≥1024,/v2 也吃这两份):
 * 它钉在右下角,会盖住底栏「我的」。
 */
export default function V2Support({ support }: { support: { origin: string; slug: string } | null }) {
  const { member, openPanel } = useV2Surfaces();
  useV2Action(V2_SUPPORT_ACTION, () => {
    if (support) { openSupport(); return; }
    openPanel({
      title: '联系客服',
      body: <p>本站暂未接入在线客服</p>,
      actions: <button type="button" className="primary" data-action="panel-close">知道了</button>,
    });
  });
  return support ? <SupportWidget key={member?.username ?? ''} origin={support.origin} slug={support.slug} authed={member !== null} /> : null;
}
