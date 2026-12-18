# T25 物证 · 4 处手写「排除撤单和作废」收敛到有效注条件

> 2026-09-13 · 执行会话 · worktree `affectionate-tesla-7c4f6d`,分支 `claude/infallible-rubin-09ff92`(自 master `68ba9842`)。
> 全部写库只在 `betting_test`;每个夹具都是自建租户,跑完删掉(见 §5 残留)。

## 1. 改了什么

| # | 位置 | 改前 | 改后 |
|---|---|---|---|
| ① | `src/lib/lottery.ts` `placeBets` 单选项上限累计(advisory 锁之后那次 groupBy) | `status: { notIn: ['CANCELED', 'VOIDED'] }` | `...validLotteryBetWhere()`(与锁的先后不变) |
| ② | `src/lib/lottery.ts` `finalizeDraw` | `if (r.status === 'CANCELED' \|\| r.status === 'VOIDED') continue;` | `if (!isValidLotteryBet(r.status)) continue;` |
| ③ | `src/lib/lotteryReports.ts` `drawExposure` | `status: { notIn: ['CANCELED', 'VOIDED'] }` | `...validLotteryBetWhere()` |
| ④ | `src/app/api/admin/lottery/route.ts` `GET` 期次实时聚合 | 同 ② | 同 ② |
| 注释 | `createDraw` 头注释 | 「漏配就拒建(两档,见 `requireYearMapping`)」 | 不写档数,只指向 `requireYearMapping` |

不动:`lotteryReports` 专门数撤单的 `status: 'CANCELED'` · 结算口径 `status in [WON, LOST]` · 写入 CANCELED / VOIDED 的状态迁移 · `lotteryValidBet.ts` 本身。

## 2. 行为逐位不变

**穷举**:`test/lotteryValidBet.test.ts` ④-a —— 对 schema `LotteryBetStatus` 的每一个值,旧的两种手写判定与 `isValidLotteryBet` / `validLotteryBetWhere` 说法一致。

**真库对比**:`probe.ts` 每轮自建租户、造同一份夹具,量 4 处的实际输出(输出里没有 id,可跨轮逐项比):

| 期 | 夹具 | 喂给哪几处 |
|---|---|---|
| D 已结算 | 中 $5 · 未中 $6 · 撤单 $7 · 构造 VOIDED $8 | ② ③ ④ |
| B 结算后冲正 | 两注,结算后 `reverseSettledDraw`(注单全部 VOIDED) | ② ③ ④ |
| C 整期作废 | 一注,`voidDraw` | ② ③ ④ |
| A 在售 | 特码 07 有效 $3 · 撤单 $2 · 构造 VOIDED $4,上限 $10 | ① ③ ④ |

① 用两笔探针注量出「已接有效注额」:探针用户余额为 0,押 $7.00 越过上限闸撞「余额不足」,押 $7.01 撞「接单已达上限」;两笔都整笔回滚。
「构造 VOIDED」= 直接改注单状态(不动账本):真实流程里 VOIDED 只出现在作废期 / 冲正期,而它们不再接注、不再结算 —— 不构造的话 ①② 区分不出 VOIDED 排没排除。

| 比较 | 期望 | 结果 | 文件 |
|---|---|---|---|
| 修前 vs 修前把撤单当有效注(4 处手写各改一处) | 4 处都变 | ✓ 4 处都变 | `raw/compare-pre-flipC.txt` |
| 修前 vs 修前把作废当有效注 | 4 处都变 | ✓ 4 处都变 | `raw/compare-pre-flipV.txt` |
| **修前 vs 修后** | **4 处都相同** | **✓ 4 处都相同** | `raw/compare-pre-post.txt` |
| 修后 vs 修后把全集表里撤单翻成算 | 4 处都变 | ✓ | `raw/compare-post-flipC.txt` |
| 修后 vs 修后把全集表里作废翻成算 | 4 处都变 | ✓ | `raw/compare-post-flipV.txt` |
| 修前翻转 vs 修后翻转(撤单 / 作废各一) | 相同 | ✓ | `raw/compare-preflip{C,V}-postflip{C,V}.txt` |
| 修前 vs 实机夹具那一轮 | 相同(夹具可复现) | ✓ | `raw/compare-pre-livepre.txt` |

后两行说明:修后 4 处**确实读的是那张全集表**(翻表 4 处一起变),而且翻表的效果与修前逐处手改完全一样。④ 走 HTTP,也顺带证明 dev 实例上跑的是新代码。

复现:
```
node docs/campaigns/2026-09-13-循环引用告警/verify/scripts/runner.mjs . npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/t25/probe.ts <标签> http://localhost:<端口>
node docs/campaigns/2026-09-11-六合彩修复/verify/t25/compare.mjs <基准标签> <对照标签> --expect-same|--expect-diff
```
(需要一个指向 betting_test、`PLATFORM_ADMIN_HOST` 置空的实例;runner 负责这两件。)

## 3. 守卫与证伪

守卫在 `test/lotteryValidBet.test.ts` ④(新增 7 条,文件 12 → 19 条):④-a 穷举 · ④-b 4 处接线逐处一条 · ④-c 判定器自检 + `src/` 全扫(下限 >500 个文件,断言含 3 个目标文件)。

证伪在另开的临时 worktree 里做(不触发本 worktree 的 dev 实例热重载),每次新 `cp` 备份、恢复后 `cmp`,原始输出在 `raw/falsify-*.txt`:

| 证伪 | 期望 | 结果 | 报错点名 |
|---|---|---|---|
| F1-1 ① 换回手写 | 红 | 红 2 条 | `src/lib/lottery.ts:335 placeBets(①…):上限累计的 groupBy 没带 ...validLotteryBetWhere()` + 全扫 `src/lib/lottery.ts:391(where 里 notIn 两值)` |
| F1-2 ② 换回手写 | 红 | 红 2 条 | `src/lib/lottery.ts:723 finalizeDraw(②…)` + `src/lib/lottery.ts:729(=== CANCELED \|\| === VOIDED)` |
| F1-3 ③ 换回手写(两值调换顺序) | 红 | 红 2 条 | `src/lib/lotteryReports.ts:38 drawExposure(③…)` + `src/lib/lotteryReports.ts:45(where 里 notIn 两值)` |
| F1-4 ④ 换回手写 | 红 | 红 2 条 | `src/app/api/admin/lottery/route.ts:14 GET(④…)` + `route.ts:43(=== CANCELED \|\| === VOIDED)` |
| F2-1 注释里写成对排除 | 不红 | 19/19 | — |
| F2-2 `lotteryValidBet.ts` 自身写成对排除 | 不红 | 19/19 | — |
| (基线)`lotteryReports` 专门数撤单的 `status: 'CANCELED'` | 不红 | 一直在,19/19 | — |
| F3 ① 去掉状态条件(不是换回手写) | 只红逐处那条 | 红 1 条(全扫仍绿) | `src/lib/lottery.ts:335 placeBets(①…):上限累计的 groupBy 没带 ...validLotteryBetWhere()` |
| F4 全集表 CANCELED 翻成 true | 穷举红 | 红 4 条(含 ④-a) | `状态 CANCELED:isValidLotteryBet 说 true,而 T25 替换掉的「=== CANCELED \|\| === VOIDED」说 false` |
| F5 ① 挪到 advisory 锁之前 | 红 | 红 1 条 | `placeBets(①…):上限累计必须在 (期,玩法) advisory 锁**之后**读` |

「文件:行」里 ④-b 那条是函数签名所在行,④-c 全扫那条是手写语句所在行。

## 4. 实机(`next dev`,betting_test)

实例:worktree 里 `next dev -p 3125`,runner 把库换成 betting_test、`PLATFORM_ADMIN_HOST` 置空,`DEFAULT_TENANT_SLUG=t25-live`。
夹具:`probe.ts live`(与探针同一份四期),程序化后台 / 玩家会话。修前量一遍 → 改代码 → 同一份夹具再量一遍,`live/compare-live.mjs` 深比较。

| 页面 | 宽度 | 量了什么 | 修前 vs 修后 |
|---|---|---|---|
| `/admin/lottery-draws` 期次管理 | 1350 / 1920 | 表头逐列像素宽 · 表格样式宽 · 容器宽 / 有无横滚 · 行高 · 每格文字 | 逐项相同(1350:表 1037,无横滚;1920:表 1607,无横滚) |
| `/admin/lottery-bets` 盘中敞口看板 | 1350 / 1920 | 同上 + 四张统计卡 + 49 格热力(文字与尺寸) | 逐项相同 |
| `/lottery/hk6` 玩家投注页 | 375 / 1350 | 押特码 07 $10(有效 $3 + $10 > 上限 $10)后页面上的拒绝文案 · 文档宽 | 逐项相同:「「07」本期接单已达上限($10)」,文档宽 375 / 1335 无溢出 |

控制台(dev,开发构建会打印属性类水合告警与库告警):后台两页修前修后 **0 条错误**;玩家页修前修后都是 **2 条** `400 (Bad Request)`,网络面板确认就是那两次被拒的 `POST /api/lottery/bet`(预期的拒绝,不是页面缺陷)。通道是通的(同一标签页收到 React DevTools 提示与 Fast Refresh 日志)。

两个环境坑(不影响结论,记下来省下一个人一轮):
- betting_test 里 `TenantDomain` 把 `localhost` 绑到了共享夹具租户 `e2e-fixture`,所以玩家页要用 `127.0.0.1:<端口>` 访问才会落到 `DEFAULT_TENANT_SLUG`;
- 内置浏览器面板被隐藏时玩家页不渲染(脚本超时),`preview_start` 重新调出面板后在新标签页里做。

## 5. 全量与 E2E

| 项 | 结果 | 文件 |
|---|---|---|
| `npx tsc --noEmit` | EXIT=0 | `raw/final-tsc.txt` |
| `npm test` | EXIT=0 · 5222 / 5222(修前基线 5215 / 5215,本单 +7) | `raw/final-test-summary.txt` |
| `npm run docs:check` | EXIT=0 | `raw/final-docs-check.txt` |
| `scripts/e2e-lottery.ts` | EXIT=0 · 55 断言 | `raw/e2e-lottery.txt` |
| `scripts/e2e-lottery-http.ts` | EXIT=0 · 9 组 | `raw/e2e-lottery-http.txt` |
| `scripts/e2e-lottery-history.ts` | EXIT=0 · 16 组 | `raw/e2e-lottery-history.txt` |
| 夹具残留(betting_test) | `lot-e2e-*` / `lot-http-*` / `lot-hist-*` / `t25-probe-*` / `t25-live` 全部 0 | `raw/live-clean.txt` |

修前 worktree 的 tsc 是 EXIT=2:worktree 自带的 Prisma client 比 schema 旧(缺 T15 的 `LotteryHistoryDraw`),与本单无关;在 worktree 里 `npx prisma generate`(只写本 worktree 的 `node_modules`)后 EXIT=0。
