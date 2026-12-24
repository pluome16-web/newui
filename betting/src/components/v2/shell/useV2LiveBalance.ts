'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { formatUsdCents } from '@/lib/money';
import { v2Wallet } from '@/lib/v2/api';
import { createV2BalanceSync, V2_BALANCE_EVENT } from '@/lib/v2/balanceSync';
import type { V2Member } from '../common/V2Surfaces';

/**
 * 外壳的会话,余额跟着资金动作更新(T01,D-765)。新版前端只有这一处监听 `wallet:changed`:页面做完资金动作
 * `window.dispatchEvent(new Event('wallet:changed'))` 就行,不用自己重取余额、也不用自己 `router.refresh()`。
 * 口径(值变了才更新并重渲、连发只算一轮)在 `lib/v2/balanceSync.ts`。
 * 服务端给的余额一换新(重渲回来了、换了账号),就以服务端的为准。
 */
export function useV2LiveBalance(member: V2Member): V2Member {
  const router = useRouter();
  const [live, setLive] = useState<{ of: V2Member; balance: string } | null>(null);
  const current = member && live && live.of?.username === member.username && live.of.balance === member.balance
    ? { ...member, balance: live.balance }
    : member;
  const ref = useRef({ member, current });
  ref.current = { member, current };
  const signedIn = member !== null;
  useEffect(() => {
    if (!signedIn) return;
    const sync = createV2BalanceSync({
      read: async () => {
        const r = await v2Wallet();
        return r.ok ? formatUsdCents(r.data.balance) : null;
      },
      shown: () => ref.current.current?.balance ?? null,
      onChange: (balance) => {
        setLive({ of: ref.current.member, balance });
        router.refresh();
      },
    });
    window.addEventListener(V2_BALANCE_EVENT, sync.signal);
    return () => {
      window.removeEventListener(V2_BALANCE_EVENT, sync.signal);
      sync.close();
    };
  }, [signedIn, router]);
  return current;
}
