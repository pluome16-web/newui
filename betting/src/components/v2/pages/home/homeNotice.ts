// /v2 首页公告条的服务端取数(T09a)。**只给服务端页面用**(`src/app/v2/page.tsx`),客户端组件不许 import(会把 prisma 带进浏览器包)。
//
// 与旧首页同一个读侧:`loadHomeNotice`(`src/lib/homePage.ts`,`listPublishedAnnouncements` 第一条,只给已登录玩家)。
// 会话与租户只信服务端:`getCurrentUser()` + `resolveTenant()`(Host),不接受传参;两者对不上当未登录(同 /v2 外壳布局)。

import { getCurrentUser } from '@/lib/auth';
import { resolveTenant } from '@/lib/tenant';
import { loadHomeNotice } from '@/lib/homePage';
import type { V2HomeNotice } from './HomeMobile';

export async function loadV2HomeNotice(): Promise<V2HomeNotice | null> {
  const [user, tenant] = await Promise.all([getCurrentUser(), resolveTenant()]);
  return loadHomeNotice({ tenant, user });
}
