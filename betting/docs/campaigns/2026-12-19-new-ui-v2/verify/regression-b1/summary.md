# 回归聚合(§8.5)· 第 1 批 · 指挥官跑 · 2026-12-19

终点 `d6a8d23`(T02c + P4b 合入后);一次性库 `betting_test_v2ui_b1`(建 → 改属主 → `db push --skip-generate` → seed → 跑 → **删**;删后回查 `pg_database` 只剩 `betting_test`)。`build:verify` EXIT=0。

## 聚合器是「遇红即停」,所以分了四轮

| 轮 | 一次性 worktree 里从聚合器拿掉的步骤(不入库) | 停在 |
|---|---|---|
| r1 | 无 | 「单测」—— 17 条已知红(15 条 TODO PO 2026-09-24 + 规则 `paths:` 两条,PO 定到 T10) |
| r2 | 单测 | 「兄弟路径一致性 E2E」 |
| r3 | + 兄弟路径 | 「返水明细游标分页 E2E」(之前约 41 步全过) |
| r4 | + 返水明细 | 「D05法币逐笔复核 E2E」(之前 130 步全过,`rewards.log` 里 `▶` 开头的行 131 条、`✓` 130 条) |

## 三条红,都在派单前代码 `aac049f` 上同样红 = 战役之前就有,与本战役无关

同一份脚本分别在 `aac049f`(战役起点)与终点上跑,报错逐字相同:

1. **兄弟路径一致性 E2E**(`scripts/e2e-promo-siblings.ts`):`src/integrations/elitehubz/wallet.ts 的 vipXp 那一格没经 vipXpDelta`。
   `wallet.ts:1526-1530` 是 `vipXp: pushVoid ? {skip} : betCents > 0n ? { deltaCents: vipXpDelta(...) } : {skip}`,`vipXpDelta` 在第 4 行,守卫只看 3 行窗口 → **疑似守卫误报**(代码确实经了 `vipXpDelta`)。要改守卫还是改写法,按 ②ᵈ 是要判的事,不在本战役触碰面。X1b 子代理独立撞到同一条。
2. **返水明细游标分页 E2E**(`scripts/e2e-rebate-detail-feed.ts`):`✗ 筛 slots 时 dayTotals 只含 slots 的钱` · `✗ 只看 slots:两条日结,一条都不多` · `✗ 只看 slots:合计 = 9000 + 7500`。按场馆筛选时把别的场馆的钱也算进来 —— **可能是真缺陷**(后台返水明细按场馆筛时合计不对),也可能是夹具问题,未判。
3. **D05法币逐笔复核 E2E**(`scripts/e2e-fiat-recon-d05.ts`):`✗ ⑧e 09-26 那张单:T+1 与月末各查一次` · `✗ ⑧f 09-23 那张单:只有 T+7,没有月末` · `✗ ⑧i 同一时刻再跑:全部跳过…`。断言里写死 9 月日期,**疑似夹具随日历漂移**(change-discipline「时钟 = 此刻」那一行的形态),未判。

4. **原因必填 HTTP E2E**(`scripts/e2e-reason-required-http.ts`,r5 撞到;r5 终点 `d7bda13`,之前 144 步全过):`整期冲正 不传原因 的文案要说得出「必须填原因」` —— 实际返回 `参数错误`,脚本期待 `/整期冲正必须填写原因/`。**这句文案在源码里根本不存在**:`git grep "整期冲正必须填写原因" aac049f -- betting/src` 0 处,当前终点同样 0 处;脚本与它调的 `/api/admin/lottery/draws` 路由自 `aac049f` 起都没改过 → 战役前就有。⚠️ 这条的「战役前就有」是**静态证据**(源码比对),没有在 `aac049f` 上起实例重跑 —— HTTP 类要起整套实例。

## 还没跑到的

r5 跑到第 4 条红为止。r6 在 `d978f4d`(X1b + X2 + T08 合入后)改用**继续跑**模式:一次性 worktree 里只拿掉单测一步(已知红 17 条在每个合并树上单独核过),其余失败不停、末尾列出全部失败步骤 —— 不再一轮撞一条。
