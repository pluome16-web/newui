'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { V2Result } from '@/lib/v2/api';
import { useV2Surfaces } from './V2Surfaces';
import { createV2Loader, V2_LIST_LOADING, type V2ListState, type V2LoadPage } from '@/lib/v2/loader';

/**
 * 二级页取列表。`load` 必须用 `useCallback` 包好,**依赖写上筛选条件** —— 它一变就从头取,上一轮没回来的作废
 * (规则在 `lib/v2/loader.ts`)。返回当前状态 + `more`(加载更多)/ `retry`(重取)/ `refresh`(静默并入最新一页)。
 */
export function useV2List<T extends { id: string }, C>(load: V2LoadPage<T, C>) {
  const [state, setState] = useState<V2ListState<T>>(V2_LIST_LOADING);
  const ref = useRef<ReturnType<typeof createV2Loader<T, C>> | null>(null);
  useEffect(() => {
    const loader = createV2Loader<T, C>(setState);
    ref.current = loader;
    return () => { loader.close(); ref.current = null; };
  }, []);
  useEffect(() => { void ref.current?.open(load); }, [load]);
  return {
    ...state,
    more: useCallback(() => { void ref.current?.more(); }, []),
    moreState: state.more,
    retry: useCallback(() => { void ref.current?.retry(); }, []),
    refresh: useCallback(() => { void ref.current?.refresh(); }, []),
  };
}

/** 二级页取一份数据(不分页)。`load` 同上要 `useCallback`;作废规则与列表是同一份。 */
export function useV2Query<T>(load: () => Promise<V2Result<T>>) {
  const page = useCallback<V2LoadPage<{ id: string; value: T }, never>>(async () => {
    const r = await load();
    return r.ok ? { ok: true, data: { items: [{ id: 'one', value: r.data }], next: null } } : r;
  }, [load]);
  const { phase, items, error, retry } = useV2List(page);
  return { phase, data: items[0]?.value ?? null, error, retry };
}

/** 外壳余额变了(资金动作之后,见 `shell/useV2LiveBalance.ts`)跑一次 `onChange`;进页面那一次不跑。页面不自己监听 `wallet:changed`。 */
export function useV2BalanceChange(onChange: () => void): void {
  const { member } = useV2Surfaces();
  const balance = member ? member.balance : null;
  const seen = useRef(balance);
  useEffect(() => {
    if (seen.current === balance) return;
    seen.current = balance;
    onChange();
  }, [balance, onChange]);
}
