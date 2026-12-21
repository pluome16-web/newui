'use client';

import { useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useV2Action, useV2Surfaces } from '@/components/v2/common/V2Surfaces';
import { v2Logout } from '@/lib/v2/api';
import { V2_HOME } from '@/lib/v2/nextPath';

/** 退出确认弹层的话(设计稿 `openPanel('退出登录', …)`;演示稿里的「演示账号」不搬)。 */
export const V2_LOGOUT_TITLE = '退出登录';
export const V2_LOGOUT_ASK = '确认退出当前账号?';

/**
 * 「退出登录」(`logout`)两步:先弹确认(按钮类名照设计稿 `secondary` / `primary`),确认(`confirm-logout`)后
 * `POST /api/auth/logout` → **先跳 `/v2` 再 `router.refresh()`**(先刷新的话,个人中心的服务端闸会先把人送去登录页)。
 * 接口失败原样提示 `message`、不重试(`api.ts` 约定)。个人中心与宽屏优惠页顶栏(`pcTitle` 的退出按钮)共用这一份。
 */
export function useV2Logout(): void {
  const router = useRouter();
  const { openPanel, closePanel, notice } = useV2Surfaces();
  useV2Action('logout', () => {
    openPanel({
      title: V2_LOGOUT_TITLE,
      body: <p>{V2_LOGOUT_ASK}</p>,
      actions: (
        <>
          <button type="button" className="secondary" data-action="panel-close">取消</button>
          <button type="button" className="primary" data-action="confirm-logout">退出登录</button>
        </>
      ),
    });
  });
  // 连点「确认退出」只发一次:登出接口「先取人再销毁会话」,两次并发时两次都取得到人,会记两条 `user.logout`(实机抓到过)。
  // 失败才放开,让玩家能再点;成功后页面就走了,不必放开。
  const leaving = useRef(false);
  useV2Action('confirm-logout', async () => {
    if (leaving.current) return;
    leaving.current = true;
    const r = await v2Logout();
    if (!r.ok) {
      leaving.current = false;
      notice(r.message);
      return;
    }
    closePanel();
    router.push(V2_HOME);
    router.refresh();
  });
}
