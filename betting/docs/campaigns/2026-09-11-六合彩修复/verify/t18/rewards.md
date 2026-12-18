# T18 · 回归一轮与残留核对(2026-09-13)

## 回归聚合器

`SKIP_HTTP=1 npm run test:rewards` → **EXIT=0**,「✅ 全量回归通过(310s)」;
其中「▶ 六合彩结算 E2E … ✓ 2.6s」(含本单新增的本命肖对调用例)。
HTTP 层 E2E 本轮按派单跳过(`SKIP_HTTP=1`)。

## 终轮三绿(文档回写之后重跑)

| 项 | 结果 |
|---|---|
| `npx tsc --noEmit` | EXIT=0 |
| `npm test` | EXIT=0 · # tests 5167 / pass 5167 / fail 0 |
| `npm run docs:check` | EXIT=0 |

## betting_test 残留(只读查询)

`t18-repro-*` 租户 = 0 · `lot-e2e-*` 租户 = 0 · 期号 `T18-SAME` / `T18-CROSS` / `T-BENMING-SAME` / `T-BENMING-CROSS` 残留 = 0。
