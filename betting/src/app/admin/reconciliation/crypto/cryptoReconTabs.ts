import type { CryptoRunDimension } from '@/lib/cryptoReconRunsViewSpec';

// 「加密渠道对账」页的页签键(T9a)。**不放进 `CryptoReconClient.tsx`**:那是 `'use client'` 模块,服务端页面
// `page.tsx` 从它 import 的常量会变成客户端引用,调 `.includes()` 当场抛错(T11b 踩过)。
export const CRYPTO_RECON_TABS = ['deposit', 'withdrawal', 'sweep', 'balance'] as const;
export type CryptoReconTab = typeof CRYPTO_RECON_TABS[number];

/** 页签 → 读哪个维度、页签名。顺序照 PRD T3 页:充值 · 提现 · 归集 · 地址余额与冻结。 */
export const CRYPTO_TAB_META: Record<CryptoReconTab, { dimension: CryptoRunDimension; label: string }> = {
  deposit: { dimension: 'D01', label: '充值' },
  withdrawal: { dimension: 'D02', label: '提现' },
  sweep: { dimension: 'D03', label: '归集' },
  balance: { dimension: 'D04', label: '地址余额与冻结' },
};
