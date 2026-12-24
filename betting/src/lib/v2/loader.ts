// /v2 列表 / 单份数据的**取数状态机**(T01)。纯逻辑,不引 React,单测直接驱动(`test/v2Loader.test.ts`);
// React 侧的壳是 `components/v2/common/useV2Data.ts`,页面用那两个 hook,不直接用这里。
//
// 承重的一条:**旧请求作废**。切筛选 / 切时间段会 `open()` 一轮新的,上一轮还没回来的响应一律丢掉
// (`round` 对不上就不写状态)—— 否则快速连切时,先点的那个后回来,列表显示的是别的筛选的结果。
//
// 失败不自动重试(`api.ts` 约定):首屏失败 → `phase: 'failed'`,加载更多失败 → `more: 'failed'`(已有的行留着),
// 都由玩家点「重试」。

import { appendById, mergeById } from '../listById';
import type { V2Result } from './api';

/** 一页。`next` = 下一页的游标(偏移量或接口给的游标),没有下一页给 null。`total` 接口有就带上。 */
export type V2Page<T, C> = { items: T[]; next: C | null; total?: number };
export type V2LoadPage<T, C> = (cursor: C | null) => Promise<V2Result<V2Page<T, C>>>;
export type V2LoadError = { status: number; message: string };

export type V2ListState<T> = {
  phase: 'loading' | 'ready' | 'failed';
  items: T[];
  total: number | null;
  hasMore: boolean;
  more: 'idle' | 'loading' | 'failed';
  error: V2LoadError | null;
};

const LOADING: V2ListState<never> = { phase: 'loading', items: [], total: null, hasMore: false, more: 'idle', error: null };

export function createV2Loader<T extends { id: string }, C>(onChange: (s: V2ListState<T>) => void) {
  let round = 0;
  let load: V2LoadPage<T, C> | null = null;
  let next: C | null = null;
  let state: V2ListState<T> = LOADING;
  const set = (patch: Partial<V2ListState<T>>) => { state = { ...state, ...patch }; onChange(state); };

  /** 从头取一轮(进页面、切筛选、点重试)。 */
  async function open(loadPage: V2LoadPage<T, C>): Promise<void> {
    const mine = ++round;
    load = loadPage;
    next = null;
    set(LOADING);
    const r = await loadPage(null);
    if (mine !== round) return; // 旧请求作废
    if (!r.ok) { set({ phase: 'failed', error: { status: r.status, message: r.message } }); return; }
    next = r.data.next;
    set({ phase: 'ready', items: r.data.items, total: r.data.total ?? null, hasMore: next !== null });
  }

  /** 加载更多;正在加载时再点不重复发。 */
  async function more(): Promise<void> {
    if (!load || state.phase !== 'ready' || next === null || state.more === 'loading') return;
    const mine = round;
    set({ more: 'loading', error: null });
    const r = await load(next);
    if (mine !== round) return; // 旧请求作废
    if (!r.ok) { set({ more: 'failed', error: { status: r.status, message: r.message } }); return; }
    next = r.data.next;
    set({ more: 'idle', items: appendById(state.items, r.data.items), total: r.data.total ?? state.total, hasMore: next !== null });
  }

  /** 静默刷新最新一页并回列表(状态变了就地更新、新的插到最前,已加载的不丢)。失败不打扰玩家。 */
  async function refresh(): Promise<void> {
    if (!load || state.phase !== 'ready') return;
    const mine = round;
    const r = await load(null);
    if (mine !== round || !r.ok) return; // 旧请求作废
    set({ items: mergeById(state.items, r.data.items), total: r.data.total ?? state.total });
  }

  return {
    open,
    more,
    refresh,
    retry: async () => { if (load) await open(load); },
    /** 页面卸载:在途的都作废。 */
    close: () => { round += 1; },
  };
}

export const V2_LIST_LOADING = LOADING;
