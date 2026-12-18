// 「风控策略」总览的**展示层数据形状**(T41)。零依赖叶子模块:只有类型与一张分组表,没有任何 import。
//
// ── 为什么单独一个文件 ─────────────────────────────────────────────────────
// 判定层 `riskPolicySpec.ts` 要读登记表与审批配置,它的引用闭包一路连到 `node:crypto`(`approvalSpec` → `stableJson`),
// 而展示组件是 `'use client'`:它哪怕只写一句 `import type`,打包面守卫(`clientBundleSafety`)也会沿着引用链把它判红。
// 所以展示组件只从这里取类型(先例:`promoFields.ts` 从 `promoRules.ts` 里搬出来),判定层再从这里取一遍并原样再导出。

/**
 * 状态:开着(在拦)/ 关着(保护开关关掉、上限取消、下限调到 0,标红)/ 已放行(放行类开关打开,标红)/ 参考(只显示当前值,不判)。
 * 「关着」与「已放行」都是红色、都算「已放松到极端」,但**说法不同**:放行类开关打开时值写的是「开」,
 * 标签再写「关着」会自相矛盾(「提现自动放行 · 开 · 关着」)。汇总数把两者加在一起(`relaxed`)。
 */
export type PolicyStatus = 'open' | 'closed' | 'released' | 'info';

/** 业务流程分组(顺序 = 页面上的顺序)。 */
export const POLICY_GROUPS = [
  { key: 'deposit', label: '充值' },
  { key: 'withdrawal', label: '提现' },
  { key: 'custody', label: '托管:国库地址与出款密钥' },
  { key: 'manual', label: '人工调额与人工入账' },
  { key: 'gameExposure', label: '游戏投注与派彩' },
  { key: 'provider', label: '三方游戏资金' },
  { key: 'risk', label: '风控规则' },
  { key: 'approval', label: '审批' },
  { key: 'marketing', label: '营销与返佣' },
  { key: 'other', label: '未归类' },
] as const;
export type PolicyGroupKey = (typeof POLICY_GROUPS)[number]['key'];

export interface PolicyEntry {
  /** 登记表里的路径(覆盖守卫按它逐项核)。 */
  path: string;
  /** 关卡名(登记表里的中文 label)。 */
  label: string;
  /** 当前值(与审计 / 放松判定同一个 `fmtValue` 格式;取消上限显示「不限」)。 */
  valueText: string;
  status: PolicyStatus;
  /** 为什么这样判(悬停用,也给单测钉)。 */
  why: string;
  /** 去哪个页面改(租户后台地址);认不出归属时为 null。 */
  href: string | null;
  /** 那个页面在菜单里的名字。 */
  pageLabel: string;
  /** 当前操作员能不能打开那个页面。打不开时「去配置」置灰,理由在 `blockedReason`。 */
  canOpen: boolean;
  blockedReason: string | null;
}

export interface PolicyGroupView {
  key: PolicyGroupKey;
  label: string;
  entries: PolicyEntry[];
  /** 这一组里「关着」或「已放行」的条数。 */
  relaxed: number;
}

export interface RiskPolicyView {
  groups: PolicyGroupView[];
  /** 关卡总数。 */
  total: number;
  /** 其中「关着」或「已放行」的条数。 */
  relaxed: number;
}
