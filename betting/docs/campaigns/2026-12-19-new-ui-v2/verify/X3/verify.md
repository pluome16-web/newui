# X3 · 验证摘要

> 原始日志在同目录 `*.log`(被 git 忽略,不入库;每份末行 `EXIT=`)。本页只放摘要。

## 测量工具先证明自己是对的(修前代码上跑 E2E)

`e2e-prefix.log`(`src/lib/profileMetrics.ts` 字节级还原为 `dd0bf03` 版本 → 跑 → `cp` 回备份 → `cmp` 一致):

```
✗ ① 门槛:… — 完成率 {"v":7500} · 轴 ok/53 —— 占位行被算成锁定奖金
✗ ② 完成率 … — 完成率 {"v":8000}(应为 6666) —— 占位行被算成锁定奖金
✗ ③ 复充分母不含占位行 … — 复充 {"v":6000}(应为 10000) —— 占位行被算成锁定奖金(进了复充分母)
EXIT=1
```

修后 `e2e-run1.log` / `e2e-run2.log`:全部通过、回查残留 0,`EXIT=0`。

## 证伪(字节级备份 `.tmp-X3/F*.bak.log` → 拆 → 跑 → `cp` 恢复 → `cmp`)

| 份 | 拆了什么 | E2E(`falsify-F*-e2e.log`) | 守卫(`falsify-F*-guard.log`) |
|---|---|---|---|
| F1 | 只删完成率查询的 `AND ${LOCKED_GRANT_ROWS}` | ① ② 红(「占位行被算成锁定奖金」),③ 绿 | 「完成率查询」红 |
| F2 | 只删复充查询的 `AND ${LOCKED_GRANT_ROWS}` | ③ 红(「进了复充分母」),① ② 绿 | 「复充查询」红 |
| F3 | 两处都换成 `g."sourceType" <> 'cashback'` | ① ② ③ 红(「普通锁定奖金被一起排除了(判别漏了 sourceType 为空)」) | 三条红 |
| F4 | 删完成率查询的时点上界(核 `featureStore.test.ts` 放宽别名后仍会红) | — | 「奖金指标没有时点上界」红(`falsify-F4-upperbound-guard.log`) |

## 实机(后台 · 用户列表 → 用户 360 抽屉 · 画像与明细)

同一夹具玩家(2 笔普通终态锁定奖金 + 经真实入口发的 2 期周期结算现金),`next dev -p 3700` 连 `betting_test`,页面不改,只换 `profileMetrics.ts`:

- `before-profile360.png`:奖金健康轴 **30 分**;因子明细「奖金完成率 75.0%」「拿奖后复充 0.0%」(`live-before.log`)。
- `after-profile360.png`:奖金健康轴 **数据不足**;因子明细三项「无数据」(`live-after.log`)。
- 夹具 `adminLiveFixture down --prefix x3fx-` 回查残留全 0(`live-fixture-down.log`)。

## 三绿

- `typecheck.log`:`EXIT=0`
- `npm-test.log`:`# tests 9723` = 基线 9717 + 新增 6(`test/profileCashbackPlaceholder.test.ts` 4 条 + 按脚本生成的 E2E 收尾守卫 ④ ⑪ 各 1 条);`# fail 2`(两条「反方向」)+ `# todo 15`(`TODO PO 2026-09-24`)= 已知 17 条,无新增
- `docs-check.log`:`EXIT=0`
- `rawsql-scan.log`:未登记 0 条,`EXIT=0`
