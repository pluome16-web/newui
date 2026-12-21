# X7 · D05 查单时限按真实耗时 · 验证摘要

档位 **B · T1**(对账服务层 + 回补调用方两层;不动钱、不动 schema)。基点 `8dc9510`。原始日志在本目录 `*.log`(不入库)。

## 回补路径核实

否 —— 不是真缺陷。回补传的是心跳此刻,被回补的那一天走 `windowDate`。详见 `backfill-finding.md`。

## 测量工具先验:D05 E2E 修前 / 修后(脚本断言未改)

修前(`d05-before.log`,EXIT=1):
```
✗ ⑧e 09-26 那张单:T+1 与月末各查一次(trigger 各自独立) — []
✗ ⑧f 09-23 那张单:只有 T+7,没有月末 — []
✗ ⑧i 同一时刻再跑:全部跳过、零查单、不追加结论行(三个 trigger 各自幂等) — 0 · 42→50
```
与 `verify/X5/triage.md` §3 原文逐字一致。

修后两遍(`d05-after-1.log` / `d05-after-2.log`,均 EXIT=0,`✗` 0 条):
```
✓ ⑧e 09-26 那张单:T+1 与月末各查一次(trigger 各自独立) — ["MONTH_END","RECHECK_T1"]
✓ ⑧f 09-23 那张单:只有 T+7,没有月末 — ["RECHECK_T7"]
✓ ⑧i 同一时刻再跑:全部跳过、零查单、不追加结论行(三个 trigger 各自幂等) — 0 · 42→42
✅ 全部断言通过
```
脚本改动只限时钟注入方式:4 处 `newFiatQueryBudget(时刻, n)` → `newFiatQueryBudget(n)`,外加一行过时注释。

回补 E2E(调用方):修前 `backfill-before.log` EXIT=0 · 修后 `backfill-after.log` EXIT=0。

## 证伪(字节级备份 `.tmp-X7/*.bak.log` → 拆 → 跑 → `cp -p` 恢复 → `cmp`)

| | 拆项 | 结果 | 出处 |
|---|---|---|---|
| F1 | `fiatRecon.ts` 判超时改回按注入时刻起算:`fiatRoundWithinTimeLimit(startedAt.getTime(), Date.now())` | D05 E2E ⑧e/⑧f/⑧i 三条红(原文同修前);单测 `fiatReconRoundClock` 源码守卫红「判超时的入参应为真实时钟,实为 startedAt.getTime()…」;恢复 cmp=0 | `f1.log` |
| F2 | `fiatReconSpec.ts` `FIAT_RECON_ROUND_DEADLINE_MS` 40 分钟 → 0 | 「真实耗时没到上限 → 继续查」红(另「上限就是 40 分钟」红);恢复 cmp=0 | `f2.log` |

注:F1 红的是同一测试文件里的**源码守卫**,纯函数本身在 F1 下没变,所以纯函数两条不红 —— 这是预期。

## 收尾三绿

- `npm run typecheck`:EXIT=0(`typecheck.log`)
- `npm test`:`# tests 9752`,基线 9747 + 新增 5 = 9752;`not ok` 17 条,去编号后与已知 17 条相同(15 条 `# TODO PO 2026-09-24` + 规则 `paths:` 两条「反方向」);EXIT=1 来自这 2 条已知红(`test.log`)
- `npm run docs:check`:EXIT=0(`docs-check.log`)
