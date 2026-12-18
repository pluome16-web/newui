'use client';
import { useState, useCallback } from 'react';

/**
 * 后台资金列表的**服务端分页 + 日期区间**共用件(2026-08-30)。
 *
 * ── 为什么收成一处 ────────────────────────────────────────────────────────
 * 充值 / 提现 / 交易三个列表原来都是「服务端 take 100 + 前端翻页」——
 * 翻到第 5 页就到底,而"到底"看起来就是"全部就这些",运营够不着历史数据。
 * 三处各写一遍分页的话,迟早出现「这一页的总数按全集算、那一页按当前页算」,
 * 而两边单看都对。
 *
 * ⚠️ **日期是「本地日期字符串」不是时刻**:传给后端的是 `YYYY-MM-DD`,
 * 由后端按**租户时区**换成绝对时刻(ADR-42)。在这里就换成 ISO 是错的 ——
 * 那会按浏览器所在时区算,运营在另一个时区打开就看到偏移的数据。
 */

export interface ServerPageState {
  page: number;
  pageSize: number;
  total: number;
  from: string | null;
  to: string | null;
}

export const SERVER_PAGE_INIT: ServerPageState = { page: 1, pageSize: 20, total: 0, from: null, to: null };

/** 把分页与日期塞进查询串。**空值不塞** —— 后端对认不出来的值一律当"没筛"。 */
export function applyPageParams(params: URLSearchParams, s: ServerPageState): URLSearchParams {
  params.set('page', String(s.page));
  params.set('pageSize', String(s.pageSize));
  if (s.from) params.set('from', s.from);
  if (s.to) params.set('to', s.to);
  return params;
}

/**
 * 当前页已经落在末页之后时,返回该退回的那一页;没越界返回 `null`。
 *
 * 什么时候会越界:列表**停在原页**刷新(提现审核通过 / 拒绝之后就是这样),而刚处理掉的
 * 恰好是末页的最后一行 —— 那一行离开了当前筛选,那一页也就不存在了。不退的话,表格是空的、
 * 空态写着「当前没有……」,页脚却写着「共 N 条」。页码是计数不是金额,用 number 没问题。
 */
export function pageBeyondEnd(s: ServerPageState, total: number): number | null {
  const last = Math.max(1, Math.ceil(total / s.pageSize));
  return s.page > last ? last : null;
}

/** antd Table 的 `pagination` 属性。**受控** —— 页码变化要回服务端取,不是前端切片。 */
export function serverPagination(s: ServerPageState, onChange: (page: number, pageSize: number) => void) {
  return {
    current: s.page,
    pageSize: s.pageSize,
    total: s.total,
    showSizeChanger: true,
    pageSizeOptions: [20, 50, 100],
    // **把总数说出来**:改造前列表封顶 100 且零提示,运营翻到底会以为就这么多。
    showTotal: (t: number) => `共 ${t} 条`,
    onChange,
  };
}

export function useServerPage(initial?: Partial<ServerPageState>) {
  const [state, setState] = useState<ServerPageState>({ ...SERVER_PAGE_INIT, ...initial });
  /** 换了筛选条件要**回到第一页** —— 不回的话会停在一个新条件下不存在的页码上,列表空着。 */
  const resetToFirst = useCallback(() => setState((s) => ({ ...s, page: 1 })), []);
  return { state, setState, resetToFirst };
}

// 日期区间的**控件**已于 2026-09-06「二档」删除(零消费方):三个资金列表页的日期
// 现在是查询表单里的 `ProFormDateRangePicker`,取值口径在 `lib/adminQuerySpec.queryDateRange`
// —— 上面那条「本地日期字符串不是时刻」的铁律也搬到了那里。留一个没人用的控件,
// 下一个人会有两种写法可选,而两处的时区处理迟早会不一样。
