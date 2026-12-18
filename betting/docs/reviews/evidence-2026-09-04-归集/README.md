# 物证 · 归集关卡返修(2026-09-04)

> 对应验收报告 `REVIEW-归集-2026-09-04.md` §4/§5.3–5.5 的三条阻塞项(B1/B3 · D1 · D6)。
> 只修这三条,不扩范围。返修基线 HEAD = `322e347`(含验收报告提交);返修提交见 `git log`。
> **所有输出文件都是命令原始输出重定向**(`cmd > 文件 2>&1; echo EXIT=$? >> 文件`),末行是退出码。

## 命令与结果

| 文件 | 命令 | 结果 |
|---|---|---|
| `typecheck.txt` | `npm run typecheck` | EXIT=0 |
| `unit-tests.txt` | `npm test` | 2583 / 2583 pass,EXIT=0 |
| `docs-check.txt` | `npm run docs:check` | 通过,EXIT=0 |
| `e2e-sweep-verify.txt` | `DATABASE_URL=<betting_test> npx tsx scripts/e2e-sweep-verify.ts` | 31 ✅ / 0 ❌,EXIT=0(新增 6 条:变体重报 duplicate、补录归一化、存量自愈 ×3、累计口径) |
| `e2e-payout-flow.txt` | `DATABASE_URL=<betting_test> npx tsx scripts/e2e-payout-flow.ts` | 39 ✓ / 0 ✗,EXIT=0 |
| `e2e-payout-probe.txt` | `DATABASE_URL=<betting_test> npx tsx scripts/e2e-payout-probe.ts` | 14 ✓ / 0 ✗,EXIT=0(**新脚本**:本地 JSON-RPC 桩,探针第一次真跑到链上) |

## 三条阻塞项 → 修法 → 载体

| # | 修法 | 会红的载体 |
|---|---|---|
| B1/B3 | POST 回报与链上补录入库前 `txHash.toLowerCase()`;存量由 `normalizeSweepTxHashes` 在每日验真轮开头自愈(无冲突→小写;变体重复行→标 MISMATCH 不删) | `e2e-sweep-verify` 6 条 |
| D1 | ① EVM 探针加块高下限(二分块时间戳,取不到不认领);② `Transaction.payoutFirstClaimedAt` 首次领取只写一次,release/重新打款不碰,两家族时间下限锚在它(历史行退 createdAt);③ 认领前查 txHash 未被本租户其它提现占用(两个探针调用点 + `markPayoutSent` 防御) | `e2e-payout-probe` ①②③④ + `test/payoutProbe.test.ts` 5 条接线 |
| D6 | 卡单线判定抽进 `payoutStuck.ts`,`OR [{retryAt:null},{retryAt:{lte:now}}]`;守卫改喂数据(E2E ⑤ 四种单),源码 grep 那条删 | `e2e-payout-probe` ⑤ ×4 |

## 证伪(每处一次,`cp` 字节级备份 → 改 → 跑 → 恢复;恢复后核对 `git diff --stat` 与关键锚点计数)

| 破坏 | 载体 | 结果 |
|---|---|---|
| POST 不归一化 txHash | e2e-sweep-verify | 🔴 变体重报 recorded 两行 |
| 补录不归一化 | e2e-sweep-verify | 🔴 补录行 txHash 仍大写 |
| 自愈函数空转 | e2e-sweep-verify | 🔴 存量大写行未改、变体行仍 VERIFIED、累计 400 |
| EVM 探针去掉块高下限 | e2e-payout-probe | 🔴 60 分钟前的旧转账被认成 B 的付款(B → SENT/0x3333…)—— **第一次没红**:用例①旧转账复用了 A 的 hash,被占用检查先拦(纪律 ②‴),改成无单记着的旧转账后红 |
| 派单探针不查占用 | e2e-payout-probe | 🔴 ② A 的付款被认领给 B |
| 领取时刻每次改写 | e2e-payout-probe | 🔴 ④ 再领取改写了首次时刻 |
| 卡单线回到 `NOT { gt }` | e2e-payout-probe | 🔴 ⑤ retryAt 为空的 STALLED 不在列 |
| 接线守卫 ×7(EVM 去下限 / 派单锚回 payoutClaimedAt / release 改首次 / 回填 `false &&` / 派单不查占用 / 退款不查占用) | test/payoutProbe.test.ts | 🔴 各 1;其中「回填 `false &&`」**第一次没红**(只断言了函数被调用),改钉「判定直接构成 if 条件」后红 |

## 存量回填(两库,`normalizeSweepTxHashes` 按租户跑一遍)

- 生产 `betting`:5 行,非小写 0,改动 0。
- `betting_test`:3 行非小写/变体行是验收脚本(§5.3)自建租户删除后留下的**孤儿行**(`SweepRecord` 无级联),按租户跑的自愈看不见它们;确认生产 0 孤儿后清掉测试库的。

## 不在本次范围(报告里的 🟡 与小漂移,原样留给 PO 排)

B5 `mismatches.length` 上限 20 · D2 schema 注释「≥3」(本次顺手改成引用常量,因为同一行加了新字段)· D7 `/api/wallet/history` 下发原始 payoutStatus · 对账页整页崩溃(§9 已交对账板块)。
