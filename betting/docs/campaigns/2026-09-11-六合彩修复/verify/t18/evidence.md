# T18 物证 · 本命肖赔率随本期生肖年

执行位置:worktree(分支 `t18-benming-odds`,起点本地 `master` = `5f808d11`)。采证日期 2026-09-13。

## 1. 修前复现(betting_test)

原文见同目录 `repro-before.txt`。夹具:模板基准年马;年映射 2026-01-01 马 · 2027-01-01 羊(种子年界,每年 1 月 1 日换年)。

- 开奖日期 2026-09-13 那期:本期生肖年马,特肖马 9500 / 羊 11800 —— 一致;
- **开奖日期 2027-01-05 那期:本期生肖年羊,特肖仍是马 9500 / 羊 11800,连肖五档的 85 折仍在马上** ——
  「本命肖折扣仍在旧年生肖上」复现。
- 造的数据走 `runE2E` + `trackTenant`,成功与异常两条出口都清(残留核对见 §4)。

## 2. 证伪(每次各自 `cp` 新备份,恢复不用 git,恢复后 `cmp` 一致)

守卫 `test/lotteryBenmingOdds.test.ts`(8 条)。

| # | 拆掉什么 | 结果 | 点名原文 |
|---|---|---|---|
| F1 | 对调函数里拿掉连肖 | 8 条红 5 条 | 覆盖面:「这些玩法的默认赔率随生肖年变,建期却没有对调本命肖:**lianxiao**」;全组合:`lianxiao[LX1:OX,LX1:RAT,…]` |
| F2 | `createDraw` 不调对调函数、原样拷模板 | 红 1 条(接线) | 「createDraw 没有按「模板基准年 → 本期生肖年」调 swapBenmingOdds」 |
| F3 | 默认赔率里给头尾数加一个随生肖年变的折扣(不改对调) | 红 3 条 | 覆盖面:「……建期却没有对调本命肖:**touwei**」;全组合:`touwei[H0]` |
| F4 | 连肖只换 1–4 档(漏第 5 档) | 红 3 条 | 「连肖5:羊没拿到本命肖折扣」;逐键:expected 含 `LX5:HORSE,LX5:RAT`,actual 没有 |
| F5 | 同 F2,改跑六合彩 E2E | E2E `EXIT=1` | 「跨年那期 texiao 的 HORSE:应为 11800,实 9500」 |

恢复后复跑守卫 8/8 绿;`createDraw` 里对调调用计数 = 1。

## 3. 三绿

| 项 | 结果 |
|---|---|
| `npx tsc --noEmit` | EXIT=0 |
| `npm test` 修前基线(`master` 5f808d11,独立 worktree) | EXIT=0 · # tests 5159 / fail 0 |
| `npm test` 修后 | EXIT=0 · # tests 5167 / fail 0(+8 = 新守卫) |
| `npm run docs:check` | EXIT=0 |
| 六合彩 E2E 单跑(betting_test) | EXIT=0 · 55 断言,含「本命肖对调:开奖日期落在明年(羊)那期……同年那期原样」 |

## 4. 回归与残留

见同目录 `rewards.md`(聚合器一轮结果 + betting_test 残留租户核对)。
