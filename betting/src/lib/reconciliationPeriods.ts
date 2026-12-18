/**
 * 对账相关快照的刷新周期(T17 共用展示原语 #4)。**只用于展示"多久前刷新的"**,
 * 不参与任何资金判定 —— 判定仍然只看数据本身(driftedAccounts / level 等)。
 *
 * 这是「两套并存」的一个实例(CLAUDE.md 合入清单第 6 条),三样写明在这里:
 *
 * - **哪份是源**:`src/lib/scheduler.ts` 的 `JOBS` 任务表(每项的 `intervalMs`)才是权威值,
 *   这里的三个常量是它的手抄副本。找当前值:
 *   `grep -n "ledger-audit\|solvency-check\|system-balance-rollup" src/lib/scheduler.ts`
 * - **为什么不能共用**:`scheduler.ts` 是服务端定时任务模块(拽着 prisma),这几个常量要给
 *   客户端组件用(`SnapshotAt` 判断"已过期")——间接 import 服务端模块进客户端组件会在
 *   构建期或运行期出问题(`adminTime.tsx` 文件头写过同一类教训 —— antd/prisma 经 barrel
 *   进客户端组件只有打开页面才炸,typecheck/build 都不报),所以只能手抄一份数字。
 * - **什么时候收敛/删除**:等这几个接口(`/api/admin/reconciliation/safety`、
 *   `/api/platform/solvency`)把周期值随时间戳一起下发(例如 `ranAt` 旁边带上
 *   `periodMs`)、前端改成直接消费接口返回值时,删掉这份手抄常量与本文件。
 *   在那之前,`test/reconciliationPeriods.test.ts` 按 `scheduler.ts` 的真实任务表逐项
 *   校验这三个常量,调度间隔改了但这里没跟着改会红并点名。
 */
export const LEDGER_AUDIT_PERIOD_MS = 24 * 3_600_000; // scheduler.ts 任务键 'ledger-audit'
export const SOLVENCY_CHECK_PERIOD_MS = 24 * 3_600_000; // scheduler.ts 任务键 'solvency-check'
export const SYSTEM_BALANCE_ROLLUP_PERIOD_MS = 5 * 60_000; // scheduler.ts 任务键 'system-balance-rollup'

/**
 * 对账各维度**出一轮结论**的周期(T18 对账总览维度卡片「最近一轮」的快照读数用)。
 *
 * 与上面三个不同,它**不是**某个任务的 `intervalMs`:对账任务(`crypto-recon-d01` / `crypto-recon-d04` /
 * `fiat-recon-d05` / `fiat-recon-d06` / `recon-balance-sheet` / `chain-evidence-tron`)每小时唤醒一次,
 * 但每个 (维度, 对象, 窗口日) 的定时轮只落一行 —— 结论是**按窗口日一天一轮**出的。拿唤醒间隔(1 小时)
 * 当周期的话,「最近一轮」超过 2 小时就会标黄「已过期」,而那正是正常状态。
 * `test/reconciliationPeriods.test.ts` 钉两件事:这几个任务键都还在任务表里,且唤醒间隔能整除一天
 * (唤醒比出结论慢的话,这个周期就不再成立)。
 */
export const RECON_WINDOW_PERIOD_MS = 24 * 3_600_000; // 一个窗口日一轮;不对应单个任务键,见上
