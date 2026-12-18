'use client';
import { Alert } from 'antd';

/**
 * **被弹回首页时顶部那一条可关闭的提示**(TW2,走查清单 #39 #48),两侧首页共用。
 *
 * 文字由服务端在 `lib/adminDeniedNotice` 里算好传进来:每个字都来自菜单 / 权限登记表或固定话术,
 * **不是地址参数的原文**(所以这里直接渲染是安全的,不需要也不许再回头读 `location`)。
 *
 * 「关掉后刷新不再出现」:参数只该活在那一次跳转里。关闭时把地址上的查询串抹掉(`replaceState`,不触发导航),
 * 这样关掉之后刷新、或者从别处回到首页,都不会再冒出来。没抹掉的话,书签 / 刷新会让它一遍遍出现。
 */
export function DeniedNoticeBar({ text }: { text: string }) {
  return (
    <Alert
      type="warning"
      showIcon
      closable
      message={text}
      style={{ marginBottom: 16 }}
      onClose={() => {
        try {
          window.history.replaceState(window.history.state, '', window.location.pathname);
        } catch {
          // 抹不掉只是刷新后还会再出现一次,不影响功能。
        }
      }}
    />
  );
}
