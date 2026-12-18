# T36 实机验收(2026-09-26)

**环境**:`betting_test`,一次性夹具租户 `t36lv-`(`adminLiveFixture.ts up/down`)+ 一次性超管会话;dev 服务器起在端口 3241(非 3000),`NEXT_DIST_DIR` 未特别隔离但用完即 `rm -rf .next`;`node_modules` 用主工作树符号链接补齐(worktree 里原来没有,不影响主实例)。

## 步骤

1. `adminLiveFixture.ts up --prefix t36lv-` 建租户 + 超管操作员 + 程序化会话。
2. 一次性脚本手写 2 条历史结算行(候选)、2 张 SGPay MISMATCH 单(一张纯金额不符、一张纯二次到账)、1 条归集 MISMATCH 未处置行,调用 `backfillStockExceptions({ tenantId })`,返回 `{"suspense":{"created":2},"sgpayAmountDiff":{"created":1},"sgpayOursMissing":{"created":1},"sweep":{"created":1}}`——与预期完全一致。
3. `rm -rf .next` → `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 3241` 起服务。
4. 浏览器注入 `bs_admin_session` cookie(非 httpOnly 的 JS 写法能被服务端读到,常规实机手法),打开 `/admin/reconciliation/exceptions`。

## 结论

- **列表页**:「待认领」页签角标正确显示 5(2 条 D08 一般 + 1 条 D05 一般 + 1 条 D05 严重 + 1 条 D03 严重);差额列正负号与金额都对(-$2.78 / $2.78 / 空);严重度标签颜色区分正确(严重=红、一般=灰)。
- **详情抽屉**(逐张打开核对):
  - D05 金额不符(一般):差额 `2000 CNY —— 正 = 平台多出` / `$2.78`,两边证据 `oursSnapshot`(orderId/reconStatus/requestedAmount/requestedCurrency)与 `theirsSnapshot`(lockedRate/providerNo/receivedAmount/sgpayDuplicates)逐字段可读,关联对象「订单」可复制。
  - D05 对方有我方无(严重,二次到账):差额 `-2000 CNY` / `-$2.78`,符号与「金额不符」那张相反,与设计一致。
  - D08 挂账(一般):差额显示「-(无差额)」,`oursSnapshot`(无记录)、`theirsSnapshot` 里 `source`/`batchId`/`channel` 可读。
  - D03 我方有对方无(严重,归集):`oursSnapshot` 的 `txHash`/`baseUnits`/`toAddress`/`fromAddress`/`tokenContract` 全部可读,`theirsSnapshot._verifyNote` 中文文案正常显示。
  - 处置按钮(认领/放弃认领/转派/重开/关闭/去人工入账/去冲正)按状态正确置灰/可点。
- **控制台**:除一条与本次改动无关的既有 hydration 警告(见下)外,零新增 console error。

## 发现的问题(不在本单修,已用 `spawn_task` 抛给单独任务)

**详情抽屉的「两边证据」字段渲染器遇到"值是对象数组"时显示成 `[object Object]`,不可读**:命中的字段是我方新建的 D08 `theirsSnapshot.lines`(结算行明细)与 D05 `theirsSnapshot.sgpayDuplicates`(二次到账明细)。

- **根因不在本单新写的代码里**:通用渲染函数 `snapshotBlock`(`src/app/admin/reconciliation/exceptions/ExceptionDetailDrawer.tsx` 第 85–103 行)对每个字段值一律 `String(v)`,遇到对象数组就会是这个结果。
- **这是 T5(2026-09-25,先于本单)就已经带上的既有缺陷**:`src/lib/reconStatementImport.ts` 第 207–210 行构造的 `theirsSnapshot.lines` 就是同一种「对象数组」形状,本单的 D08 `lines` 字段是刻意照抄 T5 这个约定(T34 人工配对下拉就靠认这个形状),所以从一开始就会踩中同一个坑——不是本单引入的新缺陷,只是本单第一次在实机把它看见。
- **判断**:不在本单顺手改(渲染函数是所有维度共用的组件,改它要过一遍其余维度会不会受影响,不属于 T36 的改动面),已用 `spawn_task` 抛给单独任务,标题「差错单详情抽屉:证据字段是对象数组时不可读」。

## 清理

`adminLiveFixture.ts down --prefix t36lv-` → 租户/操作员/角色/会话/结算行/订单/归集行/差错单全部回查为 0;额外显式回查并删除 3 条跨轮持久游标(`SystemState`,无 `tenantId` 列,不在 `down` 的生成表扫描面内)——删前 3 条、删后回查为 0。`.next` 已删除,dev 服务器已 `pkill` 停止。
