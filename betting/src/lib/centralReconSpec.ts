/**
 * 自托管中心链上对账的三态计数 + 服务状况文案(纯层,无 IO)。
 *
 * ── 为什么单独成层 ────────────────────────────────────────────────────────
 * 与 `cronSpec` / `ledgerAuditSpec` 同一模式:判定口径抽成纯函数,断言写在**行为**上
 * (纪律 ②ˣ)。`centralRecon.ts` 有 `server-only`,判据留在那里就只能 grep 源码。
 *
 * ── 背景(T16,PRD `2026-09-22-reconciliation-system.md` §3.10–3.12 D13)────
 * 中心页 09-15 已删,`central-recon` 定时任务是平台对自托管资金真伪的唯一信号,
 * 而它此前会饿死(每轮只取 20 行、无排序,「核不了」的行永远排在前面)且「无对象」
 * 时服务状况页显示绿色「正常」—— 对一个没核过任何东西的检查给了肯定结论
 * (PRD 附「盘点 #10 空集判真」)。本文件负责后半段:核不了/无对象/无实例怎么
 * 变成运营看得到的文案,不负责选取与轮转(那部分是 IO,在 `centralRecon.ts`)。
 *
 * 词表(D13):CLEAN→一致 · DIFF→不一致 · UNRESOLVABLE→核不了 · UNCHECKED→待判。
 */

/** 调度器注册表里的任务 key(`scheduler.ts` 的 `JOBS`),`serviceHealth.ts` 据此认出这一行。 */
export const CENTRAL_RECON_JOB_KEY = 'central-recon';

/** 一个自托管实例的三态计数(全量,不是本轮)。 */
export interface CentralReconTally {
  /** 一致(verdict = ok) */
  consistent: number;
  /** 不一致(verdict = mismatch) */
  mismatched: number;
  /** 核不了(verdict = unverified) */
  unresolvable: number;
  /** 待判:符合候选条件、但还没有任何结论的行 */
  pending: number;
  /** 总对象数(deposit + payout 两类合计) */
  objects: number;
}

export interface CentralReconState {
  /**
   * 非 null 时套 `cronSpec.cronStatusLabel` 的优先级 ①,替换掉「正常」/「运行中」
   * 这类会被读成「查过、没问题」的标签词。只有「无实例」「无对象」两种取值。
   */
  statusLabel: '无实例' | '无对象' | null;
  /** 服务状况页「说明」列的一句话。 */
  detail: string;
}

/**
 * 三态计数 → 状态词 + 说明。**不合成「至少一项」**,三格各自独立断言(T16 §4)。
 *
 * 判据顺序(D-470,本卡指挥官代定):
 * ① `instances = 0`(全平台没有任何已登记的自托管实例)→「无实例」;
 * ② `objects = 0`(有实例,但本轮候选条件下没有任何充值/出款记录)→「无对象」;
 * ③ 否则给一句含四个数的说明,数字对得上 `consistent`/`mismatched`/`unresolvable`/`pending`。
 *
 * 「不一致 > 0 → 黄」与「核不了不单独变黄」由 `cronDegraded.ts` 的 `mismatches`
 * 判据管(全仓未改字段名),本函数只负责文案 —— 两层各管各的,别在这里重判一次颜色。
 */
export function centralReconState(s: { instances: number } & CentralReconTally): CentralReconState {
  if (s.instances === 0) {
    return { statusLabel: '无实例', detail: '无实例 —— 平台还没有任何已登记的自托管中心实例上报过数据,本检查没有核过任何东西' };
  }
  if (s.objects === 0) {
    return { statusLabel: '无对象', detail: '无对象 —— 本轮没有满足条件的充值 / 出款记录待核对,本检查没有核过任何东西' };
  }
  return {
    statusLabel: null,
    detail: `一致 ${s.consistent} · 不一致 ${s.mismatched} · 核不了 ${s.unresolvable} · 待判 ${s.pending}`,
  };
}
