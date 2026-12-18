import type { Prisma } from '@prisma/client';

/**
 * 「一致」的判定口径(T31,PRD `2026-09-22-reconciliation-system.md` §5.4;裁决:指挥官已定机制,
 * 读侧处理,不改写入口径、不回填任何已存订单)。
 *
 * ── 为什么「一致」不是逐字对应 `reconStatus === 'MATCHED'` ─────────────────
 * 结算导入真的比对上了才会写 `MATCHED`(`deposits.ts:929`)。但 SGPay 通道「实付 = 下单额」
 * 的单,写入口径给的是 `NOT_REQUIRED`(与加密单共用同一个值)—— 按「金额一致」筛这些单
 * 时,SGPay 单会因为存的是 `NOT_REQUIRED` 而筛不出来,月底核对会漏掉全部 SGPay 单。
 * 改写入口径要回填线上存量订单(一次性数据运维动作),本战役不为一个显示口径造它,
 * 所以只在**显示与筛选**这一层把「SGPay 通道 · 已入账 · `NOT_REQUIRED`」按「一致」处理。
 *
 * · **哪份是源** —— 数据库里 `DepositOrder.reconStatus` 存的值不变,`deposits.ts` 的写入
 *   口径一个字不改;
 * · **哪里刻意不同** —— SGPay 一致的单库里仍是 `NOT_REQUIRED`,这一层把它显示 / 筛选为「一致」;
 *   加密单同样存 `NOT_REQUIRED`,但 channel 不是 `sgpay`,不会被算成一致;
 * · **何时收敛** —— 日后若改写入口径并回填存量订单,这层映射可以删掉,调用方不用跟着改。
 *
 * ── 只许有一个函数,查询与显示都调它(合入清单第 6 条 · T31 完成判据)──────────
 * 用重载给两种调用方各自的形状:`reconMatched('where')` 给筛选查询(`adminDepositList.ts`)
 * 拿 Prisma 条件片段;`reconMatched(order)` 给列表 / 详情显示拿布尔结果。判定逻辑只写这一处,
 * 改一边不会漏另一边 —— 证伪:把查询改回按存的值原样筛,守卫会点名。
 */
export function reconMatched(mode: 'where'): Prisma.DepositOrderWhereInput;
export function reconMatched(order: { channel: string; status: string; reconStatus: string }): boolean;
export function reconMatched(
  arg: 'where' | { channel: string; status: string; reconStatus: string },
): Prisma.DepositOrderWhereInput | boolean {
  if (arg === 'where') {
    return {
      OR: [
        { reconStatus: 'MATCHED' },
        { channel: 'sgpay', status: 'CREDITED', reconStatus: 'NOT_REQUIRED' },
      ],
    } as Prisma.DepositOrderWhereInput;
  }
  return arg.reconStatus === 'MATCHED'
    || (arg.channel === 'sgpay' && arg.status === 'CREDITED' && arg.reconStatus === 'NOT_REQUIRED');
}
