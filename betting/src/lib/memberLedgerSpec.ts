// 后台「会员账变」的常量(零依赖叶子:客户端页面与服务端共用,**别往这里加 import** ——
// 客户端组件的引用闭包会把它们一并打进浏览器包)。PRD 2026-10-03-member-funds-and-ledger §3.2。
// 导出 CSV 的拼装在 `memberLedgerCsv.ts`。

/** 导出上限,与注单导出同一个数(`adminRoundSpec.ROUNDS_EXPORT_MAX`)。超过直接拒绝,不截断。
 *  放在纯层:页面上的导出按钮与服务端的拒绝读同一个数。 */
export const MEMBER_LEDGER_EXPORT_MAX = 20_000;

/** 账变「状态」一格的文字 —— 与页面上 `<StatusTag>` 画出来的**同一句话**(`components/admin` 的 `STATUS_TAGS`)。
 *  `test/memberLedger.test.ts` 逐项比对那张注册表,改了一边另一边会红。 */
export const MEMBER_LEDGER_STATUS_TEXT: Record<string, string> = {
  PENDING: '待处理',
  PROCESSING: '处理中',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
  FAILED: '失败',
};
