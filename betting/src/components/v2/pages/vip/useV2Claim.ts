'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { V2Result } from '@/lib/v2/api';
import { createV2Claim, v2ClaimNeedsLook, v2ClaimNote, type V2ClaimOutcome } from '@/lib/v2/claimFlow';
import { useV2Query } from '../../common/useV2Data';

/**
 * 一份「能领钱」的数据 + 领取动作(T05;VIP 页的返水、代理页的佣金共用)。流程与说什么话在 `lib/v2/claimFlow.ts`。
 * 入参都要是稳定引用(模块级常量函数)。确认到账发一次 `wallet:changed`,余额由外壳去更新。
 */
export function useV2Claim<S>({ load, post, landed, paidText }: {
  load: () => Promise<V2Result<S>>;
  post: () => Promise<V2Result<bigint>>;
  landed: (before: S, after: S) => bigint;
  paidText: (cents: bigint) => string;
}) {
  const query = useV2Query(load);
  // 领取后重取到的那份盖在首屏那份上;首屏重取(点重试)之后以新的首屏为准
  const [newer, setNewer] = useState<{ of: S | null; data: S } | null>(null);
  const data = newer && newer.of === query.data ? newer.data : query.data;
  const first = useRef(query.data);
  first.current = query.data;

  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<V2ClaimOutcome | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const flow = useMemo(() => createV2Claim<S>({
    post, read: load, landed,
    onData: (d) => { if (alive.current) setNewer({ of: first.current, data: d }); },
    onPaid: () => window.dispatchEvent(new Event('wallet:changed')),
  }), [post, load, landed]);

  const run = useCallback(async (go: () => Promise<V2ClaimOutcome | null>) => {
    setBusy(true);
    setOutcome(null);
    const r = await go();
    if (r === null || !alive.current) return; // null = 上一次还没了结,由那一次收尾
    setBusy(false);
    setOutcome(r);
  }, []);

  return {
    phase: query.phase, error: query.error, retry: query.retry, data, busy,
    claim: () => { if (data) void run(() => flow.claim(data)); },
    look: () => { void run(flow.check); },
    note: outcome ? v2ClaimNote(outcome, paidText) : null,
    needsLook: outcome ? v2ClaimNeedsLook(outcome) : false,
    expired: outcome?.kind === 'refused' && outcome.status === 401,
  };
}
