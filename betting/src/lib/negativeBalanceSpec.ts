// 玩家欠款(负余额)信号的**判定层**(纯函数、无 IO、无 `server-only`)。
//
// T22,PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.3。
// 「进不进保护态」在 `fundsHoldSpec.ts`(本文件不重判一次),这里只回答另外两件:
// **这条欠款有多严重** 与 **告警要说哪句话**。
//
// ── 为什么这两件也要抽成纯层 ────────────────────────────────────────────────
// 它们都长在 `risk.ts` 里,而那个文件顶上有 `import 'server-only'` —— 在 `tsx --test`
// 下 import 它会让整个测试文件在 import 阶段中止(纪律 ②ᶜ 那 14 个零覆盖文件同因)。
// 写在里面的话「分档对不对」「文案说不说得出是哪一笔」两条**永远跑不了一次**,
// 而汇总只报 fail 数,看不出来某个文件一条断言都没执行。

/** 风控标记与告警共用的 type 键;与 `FundsHoldReason` 的那一档同值(照 `UNANCHORED_CREDIT_FLAG`)。
 *  定义在唯一登记表 `riskTypeLabels.ts`(2026-09-18 T09),这里原样再导出,既有引用点不用动。 */
export { NEGATIVE_BALANCE_FLAG } from './riskTypeLabels';

/** 阈值配成 0(含义:任何负余额都进保护)时拿来当刻度的兜底金额($100)。见 `negativeBalanceSeverity`。 */
export const SEVERITY_YARDSTICK_FLOOR_CENTS = 10_000n;

/** 把余额压成负的那条路径。**只用于文案与留痕**,不参与任何判定。 */
export type NegativeBalanceSource = 'eh_refund' | 'deposit_reversal' | 'lottery_reverse';

const SOURCE_LABEL: Record<string, string> = {
  eh_refund: '游戏方退款/取消整局(退本金并收回已派出的彩金)',
  deposit_reversal: '充值冲正/退单(钱已被花掉,退回去之后就成了欠款)',
  lottery_reverse: '六合彩整期冲正(已派出的彩金被收回)',
};

/** 来源的中文名。认不出来**退回原始值**,不给空串 —— 空白让人以为界面坏了。 */
export function negativeBalanceSourceLabel(source: string): string {
  return SOURCE_LABEL[source] ?? source;
}

/**
 * 这条欠款报 HIGH 还是 MEDIUM。
 *
 * 分档形状照 `risk.ts` 既有的 `largeWithdrawal`(**超出刻度 4 倍 → HIGH**),
 * 刻度就是运营配的那个阈值 —— 「欠到刚跌破阈值」和「欠到阈值的四倍」不是同一件事,
 * 全报 HIGH 的话运营分不出先追哪一个,而**一页里只要有一批永远高危的行,整页就没人看了**。
 *
 * ⚠️ **阈值 0 不能当刻度用**:它的含义是「任何负余额都进保护」,不是「刻度为零」。
 * 照 `debt >= 0 * 4` 算的话**每一条**都是 HIGH,分档等于没有 —— 而这一档恰恰是
 * 运营把闸调到最灵敏的那一档,信号量最大,最不该失去分级。此时用平台默认 $100 当刻度。
 */
export function negativeBalanceSeverity(input: {
  /** 欠款(正数,分)= −余额。 */
  debtCents: bigint;
  /** 已取值的阈值(≤ 0,分)。 */
  thresholdCents: bigint;
}): 'HIGH' | 'MEDIUM' {
  const magnitude = input.thresholdCents < 0n ? -input.thresholdCents : 0n;
  const yardstick = magnitude > 0n ? magnitude : SEVERITY_YARDSTICK_FLOOR_CENTS;
  return input.debtCents >= yardstick * 4n ? 'HIGH' : 'MEDIUM';
}

/** 告警去重键。**按玩家**,不按笔:同一个人连着被压两次,运营要追的是同一件事。 */
export function negativeBalanceAlertKey(tenantId: string, userId: string): string {
  return `negative-balance:${tenantId}:${userId}`;
}

/** 分 → `$x.xx`。与 `unanchoredCredit` 的告警同口径(运营看的是美元,不是"分")。 */
function usd(cents: bigint): string {
  return `$${(Number(cents) / 100).toFixed(2)}`;
}

export interface NegativeBalanceAlertInput {
  /** 运营拿它一搜就到的那个号(`playerNo` 优先,回落用户名/内部 id)。 */
  who: string;
  /** 欠款(正数,分)。 */
  debtCents: bigint;
  thresholdCents: bigint;
  source: string;
  /** 那一笔的业务号(局号 / 充值单号 / 期号)。 */
  refKey: string;
}

/**
 * 告警的标题与正文。**必须说得出哪个玩家、欠多少、因为哪一笔** ——
 * 只说「有玩家余额为负」的话,运营收到之后第一件事仍然是回来翻库,
 * 那条告警就只起了「有事发生」的作用(与无锚入账那条同一条判据)。
 *
 * 同时要说清**我方现在拦不拦得住**:这一档不需要新的闸(账本的防穿透已经让他
 * 既提不了也下不了注),运营该做的是**去追这笔钱**,不是去后台找开关。
 */
export function negativeBalanceAlertText(input: NegativeBalanceAlertInput): { title: string; detail: string } {
  return {
    title: `玩家 ${input.who} 欠款 ${usd(input.debtCents)},已进入资金保护态`,
    detail:
      `玩家 ${input.who} 的余额被压到 ${usd(-input.debtCents)}(欠平台 ${usd(input.debtCents)}),`
      + `已跌破负余额保护阈值 ${usd(input.thresholdCents)}。`
      + `起因:${negativeBalanceSourceLabel(input.source)};业务单号 ${input.refKey}。`
      + `他现在提不了现也下不了注(账本不允许把余额扣得更负),充值抵平后会自动解除 ——`
      + `所以要做的不是去后台改什么开关,而是去追这笔钱:核实这次冲正/退款是否成立,`
      + `再决定催缴、核销还是人工调账。`,
  };
}
