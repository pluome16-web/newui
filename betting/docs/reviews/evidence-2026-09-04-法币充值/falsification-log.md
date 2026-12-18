# 证伪日志 · G2 法币充值(验收会话自跑)

环境:`snap-falsify/`(第二份 `git archive e10a9ae` 导出,与出报告用的快照分开,互不干扰)。
每次证伪**各自 `cp` 一份新备份**、用完即弃(纪律 ②⁵ / ②⁵ 第三次复发的教训:不跨证伪复用备份)。
恢复只用那份备份,**恢复命令里不出现 `git`**。每次恢复后回读关键行确认。

基线:`npx tsx --test test/fiatDepositSignals.test.ts` → `# tests 17 / # pass 17 / # fail 0`

| # | 条款 | 注入的破坏 | 结果 |
|---|---|---|---|
| F1 | FP-01 接口 | `paidAmount: recordedArrival(m)?.receivedAmount` → `paidAmount: null` | **红** 16/1 |
| F2 | FP-01 组件 | 页头恒取 `order.requestedAmount`、去掉「实付 」字样(回到缺陷形态) | **红** 16/1 |
| F3 | FP-01 组件 | `order.reconStatus === 'MISMATCH'` → `false`(差额说明块消失) | **红** 16/1 |
| F4 | FP-02 回调 | DepositError 分支里 `markFiatCreditRejected(` 改名(等于不叫人) | **红** 16/1 |
| F5 | FP-02 轮询 | 同上,改 `sgpayPoll.ts` 那一支 | **红** 16/1 |
| F6 | FP-02 告警 | `markFiatCreditRejected` 内 `sendToTenantOperators(` 改名(只写审计) | **红** 16/1 |
| F7 | FP-03 接线 | **只**拿掉事务外早退那一处 `noteIfDuplicateArrival`(锁内那处保留) | **红** 16/1 —— 证明②⁷ 按落点分开钉,没有合并成「至少一处」 |
| F8 | FP-03 纯层 | `arrivalDiff` 不再比金额(只比单号) | **红** 15/2 |
| F9 | FP-06 | `patchDepositMetadata` 改成「先读后锁」 | **红** 16/1 |
| F10 | FP-08 | mid 分支把 `writeAudit` 挪到 `overBadLimit` 之前 | **红** 16/1 |
| F11 | FP-08 | 删掉五个出口中的一个限流(计数 5→4) | **红** 16/1 |
| F12 | FP-11 | 交接文档「法币收单」那行换回旧说法 | **红** 16/1 |
| F13 | FP-11 | 部署清单 impact 换回「由后台手工确认到账」 | **红** 16/1 |
| F14 | 锚点鲁棒性 | `noteIfDuplicateArrival` → `xnoteIfDuplicateArrival`(**改前缀**,不是后缀) | **红**,且报错原文是「找不到起点锚点…守卫已失去目标,不是代码没问题」 |

每次恢复后复跑 → 17/17 绿。收尾复跑 → 17/17 绿。

## 顺带核过的「恒真」形态(协议 §假绿 3)

- 守卫全部走 `test/sliceAt.ts` 的 `regionFrom`,两个锚点任一找不到即断言失败(F14 实测)——
  不存在「锚点没了切出空串 → 负向断言恒真」的老形态。
- `regionFrom(head, '预计到账', null, …)` 之后那条 `assert.ok(est.length > 0)` 是**冗余**的
  (`regionFrom` 已经保证锚点存在),真正承重的是下一行 `assert.match(head, /: order\.lockedRate &&/)`。
  不构成缺陷,记为观察项。
