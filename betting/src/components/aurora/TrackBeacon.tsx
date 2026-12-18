'use client';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

// 玩家端行为 beacon(地基批 3):页面浏览 + 在线心跳。
//
// ── 几条刻意的取舍 ────────────────────────────────────────────────────────
// · **不判断登录态**:客户端拿不到可信的登录状态,判了也只是"看起来省了一次请求"。
//   服务端 `/api/track` 会用会话拒掉匿名(401),这里静默吞掉即可 —— 埋点失败
//   永远不该在玩家的控制台里报红,更不该影响页面。
// · **路径原样发,归一化在服务端**:白名单是安全边界,放在客户端等于没放
//   (谁都能直接 POST)。这里发什么不重要,服务端只认它自己的白名单。
// · **心跳 5 分钟**:在线时长由**跳数 × 间隔**推导,不发客户端自报的时长 ——
//   自报时长等于让浏览器决定一个会进画像的数字。
// · **切走页面时不补发**:`visibilitychange` 上报会在移动端疯狂触发(切 App、
//   锁屏、来电各一次),把"在线时长"抬成一个没人能解释的数。宁可少算。

const HEARTBEAT_MS = 5 * 60 * 1000;

function send(body: { type: 'page.viewed'; path: string } | { type: 'session.heartbeat' }) {
  fetch('/api/track', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    keepalive: true, // 页面正在卸载时也尽量发出去
  }).catch(() => {});
}

export function TrackBeacon() {
  const pathname = usePathname();
  const last = useRef<string | null>(null);

  useEffect(() => {
    // 同一路径重复渲染不重复上报(Next 的 re-render 会让 effect 再跑一次)
    if (last.current === pathname) return;
    last.current = pathname;
    send({ type: 'page.viewed', path: pathname });
  }, [pathname]);

  useEffect(() => {
    const id = setInterval(() => send({ type: 'session.heartbeat' }), HEARTBEAT_MS);
    return () => clearInterval(id);
  }, []);

  // 获客来源采集:middleware 判到来源后塞进一个 60 秒的一次性 cookie,
  // 这一发把它换成库里的一行(cookie 是 httpOnly,这里读不到也不需要读)。
  //
  // **只在整页加载时发一次,不跟着路由变化发**:能带来新来源的只有
  // 「外链点进来 / 粘贴带 UTM 的地址 / 广告短链重定向落地」—— 全都是整页导航。
  // 站内的客户端跳转不可能凭空产生一个外部来源,跟着发只是每次换页多一个空跑请求。
  useEffect(() => {
    fetch('/api/acq', { method: 'POST', keepalive: true }).catch(() => {});
  }, []);

  return null;
}
