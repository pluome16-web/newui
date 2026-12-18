// 「法币渠道对账」页的页签键(T11b)。**不放进 `FiatReconClient.tsx`**:那是 `'use client'` 模块,服务端页面
// `page.tsx` 从它 import 的常量会变成客户端引用,调 `.includes()` 当场抛错(T11b 自己的 E2E 抓到的)。
export const FIAT_RECON_TABS = ['recheck', 'balance', 'daily', 'fee', 'statement', 'capability'] as const;
export type FiatReconTab = typeof FIAT_RECON_TABS[number];
