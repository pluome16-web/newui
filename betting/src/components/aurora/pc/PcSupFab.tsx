'use client';
import { usePathname } from 'next/navigation';
import { PcHeadsetOutlined } from '@/components/ui/icons';
import { isBettingPath } from '@/components/aurora/gameRoutes';
import { openSupport } from '@/lib/openSupport';

/**
 * 电脑端 24H 客服悬浮钮(原型 `.sup-fab`:右 22 / 底 110,渐变圆钮 + 在线点 + 「24H」角标,悬停展开文字)。
 *
 * ① **租户没开通客服就整个不渲染** —— 由根布局按 `supportWidgetParams`(= `isSupportEnabled`)决定挂不挂;
 * ② 调起动作走 `openSupport` 单源,与手机浮钮、登录弹窗那行字同一个口;
 * ③ 电脑端有了这颗,客服 widget 自带的悬浮球在 ≥1024 被 `shell.css` 摁住 —— 同一入口一屏两处玩家分不清。
 *    ⚠️ `.ai-support-bubble` 是**对方的类名**(见 `globals.css` 那段长注释),他们改名的话那颗球会回来,与这颗并存;
 *    那时的表现是「右下角两颗客服」,不会丢入口。
 * 下注沉浸页照原型保留(原型 `immersive` 页的外壳里仍有 `SUPFAB`),并与控制台一起挪到左侧(右侧留给游戏侧板)。
 */
export function PcSupFab() {
  const betting = isBettingPath(usePathname() ?? '');
  return (
    <button type="button" className={`pc-sup-fab${betting ? ' pc-immersive' : ''}`} onClick={openSupport} aria-label="24H 在线客服">
      <span className="pc-sf-ico"><PcHeadsetOutlined /><i className="pc-pip" /><i className="pc-h24">24H</i></span>
      <span className="pc-sf-lab">在线客服<small>24H · 在线</small></span>
    </button>
  );
}
