# T24 物证 · 提现风控「充值后投注不足」排除作废 / 退款 / 撤单

> 分支 `t24-withdrawal-pass-through-refunds`(起点 `master` = `d5a63b08`)。全部 E2E 只连 `betting_test`。
> PRD `docs/prd/2026-09-13-withdrawal-pass-through-refunds.md`(D-221)。原始输出在 `raw/`。

## 1. 修前:测量工具先证明是对的(`raw/e2e-1-before-fix.txt`)

新用例写好、判定代码**未改**时跑一轮:

| 用例 | 修前结果 |
|---|---|
| 对照:充 $100 一注不下就提 | ✓ 打标=true 转人工=true(工具能抓到) |
| 绕过一 · 六合彩(真实 `cancelBet` 撤单) | ✗ 打标=false 转人工=false |
| 绕过二 · 自研(夹具写 VOID 局) | ✗ 打标=false 转人工=false |
| 绕过三 · 三方(BET + 回指原注的 REFUND) | ✗ 打标=false 转人工=false |
| 正常不误伤 / 归窗 / 隔离 | ✓(修前本就不打标) |
| 失败信号 | ✗ 退款回查从未被调用(拦截命中 0 次) |

修前那一轮之前,原脚本 18 条断言全过(`raw/e2e-base-before.txt`)。

## 2. 修后(`raw/e2e-2-after-fix.txt`)

30 条全过(原 18 + 新 12)。三条绕过都打标并转人工,`detail` 里被点名的扣除字段 = `"10000"`、另两源 = `"0"`;
失败信号那条拦截命中 1 次,`evaluateWithdrawalRisk` 抛出注入的原错误。

单测:`test/withdrawalPassThrough.test.ts` 9 条 + `test/lotteryValidBet.test.ts` 新增第四处接线 1 条(`raw/unit-after-fix.txt`)。

## 3. 证伪(`raw/falsify/`;每项各自 `cp` 新备份 → 注入 → 跑 → `cp` 恢复 → `cmp` 一致)

| # | 注入的破坏 | 单测 | E2E | 报错点名 |
|---|---|---|---|---|
| F1 | 自研已投注查询去掉 `status: 'SETTLED'` | 红 | 红(绕过二) | 「自研:…没有 status: 'SETTLED'」 |
| F2 | 六合彩已投注查询去掉 `...validLotteryBetWhere()` | 红 ×2(两份守卫) | 红(绕过一) | 「六合彩:…没带 validLotteryBetWhere()」 |
| F3 | `providerRefundCents: 0n`(退款不喂进合计) | 红 | 红(绕过三) | 「三方:退款没有喂进合计」 |
| F4 | 退款回查挂 `.catch(() => [])` | 红 | 红(失败信号:命中 1 次、抛出=null) | 见下方勘误,v2 起「三方:退款回查被 .catch 吞掉了」 |
| F5 | 提现接口第一个 `catch` 里删掉 `forceReview = true` | 红 | — | 「提现接口:…抛错时不再置 forceReview」 |
| F6 | 退款回查去掉 `args.userId` | 红 | — | 「三方:退款回查的调用变了…少了 userId…」 |
| F7 | 三方净额去掉「不低于 0」 | 红 | — | 「三方净额低于 0 时把自研 / 六合彩的投注扣掉了」 |
| F8 | 退款回查起点改成 `new Date(0)`(按退款时间归窗的形态) | 红 | 红(归窗:误报) | 「…起点不是 windowStart 会把窗外原注的退款也扣进来」 |
| F9 | `rebateAccrual` 退款 SQL 去掉 `r."tenantId"` 条件 | 绿(不在守卫面内) | 红(隔离:误报) | E2E「⑪隔离」 |
| F10 | 合计把作废 / 撤单金额加回去 | 红 ×2 | — | 「作废 / 撤单的金额被算进了已投注」 |
| F11 | E2E 夹具建完后中途 `throw` | — | 退出 1 | 收尾后 `raw/falsify/F11-residue-after-abort.txt` 前缀残留全 0、孤儿行数与跑前相同 |

**勘误(证伪当场发现并修):** 第一轮 F4 / F8 虽然红了,报错却是「少了 userId 会拿全租户的退款来扣」——
参数的精确比对排在 `.catch` 断言之前,报的不是被拆的那一项。已把 `.catch` 断言提前、参数断言的文案改成同时说清
userId 与起点两种错法,重跑 `F4-v2` / `F6-v2` / `F8-v2` 点名正确(`raw/falsify/*-v2-unit.txt`)。

## 4. 收尾清理(`raw/residue-*.txt`)

补清理前,⑥ 的两笔 REVERSED 充值单每跑一次就在共享测试库留两行孤儿(充值单表没有外键指向租户,删租户不连带)。
补上后:跑前 / 修前一轮后 / 修后一轮后 / 中途异常后,四次的 `e2e-risk-*` 前缀残留都是 0,各表孤儿行数不变
(1326 / 1 / 295 / 126 / 4607 是库里别的脚本早先留下的,不归本单)。

## 5. 全量与回归

- typecheck `EXIT=0` · `npm test` 5191 / 5191 `EXIT=0`(开工基线 5181 / 5181,新增 10 条)· `docs:check` `EXIT=0`。
- 回归 `SKIP_HTTP=1 npm run test:rewards`:82 步全绿、`EXIT=0`(655 秒,`raw/regression-test-rewards.txt`)。
  聚合器只打印每一步通没通过,不打印断言条数;风控检测那一步的条数以单独跑的为准:修前 18 条 → 修后 30 条(`raw/e2e-base-before.txt` / `raw/e2e-2-after-fix.txt`)。
