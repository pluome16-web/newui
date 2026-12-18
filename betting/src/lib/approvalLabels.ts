// 审批动作的中文名 —— **零依赖叶子模块**(什么都不引,连类型都不引)。
//
// ── 为什么单独一个文件(2026-09-21,战役「风控与审计整改」T42)──────────────────────────
// 审批动作清单在 `approvalSpec.ts`,而那个文件要算审批载荷指纹,顶部引了带 `node:crypto` 的
// `stableJson`。客户端组件引它 = `next build` 直接失败(typecheck 与单测全绿、真构建才红,
// `test/clientBundleSafety.test.ts` 钉着)。审计页(浏览器里跑)要把「申请事项」显示成中文,
// 于是当时只能借审计动作名表,结果只有恰好也是审计动作键的那几类显示中文,
// 其余原样显示英文键(T31 子代理实机踩到)。
//
// 做法:把「键 → 中文名」搬进这个不带任何依赖的叶子,`approvalSpec` 的动作清单与审计页**同取这一份**。
// 全站审批动作的中文名**只有这一处**;守卫 `test/approvalsPageCompliance.test.ts`(③ 各条)钉着
//  · 注册表里每个动作键都有中文名(漏一个红并点名) · 这里不许留注册表里没有的键 ·
//  · 注册表条目的 `label` 必须是从这里取的、不许自己再写一份。

export const APPROVAL_ACTION_LABELS = {
  'withdrawal.approve': '提现放行',
  'user.adjust': '调整用户余额',
  'deposit.manualCredit': '人工入账',
  'promo.activate': '启用营销活动',
  'control.relax': '放松管控',
  'lottery.void': '六合彩封盘后作废',
  'promo.applicationApprove': '批准活动发放',
  'recon.exceptionClose': '差错单复核关闭',
  'recon.merchantWithdrawalRegister': '商户出金登记',
  'recon.inflowClaim': '不明来款认领',
} as const;

/** 审批动作键的中文名;认不出来的键(已下线的动作留在历史单里)原样返回键本身。 */
export function approvalActionLabel(key: string): string {
  return Object.prototype.hasOwnProperty.call(APPROVAL_ACTION_LABELS, key)
    ? APPROVAL_ACTION_LABELS[key as keyof typeof APPROVAL_ACTION_LABELS]
    : key;
}
