# X6 · 既有回归红的测试侧修复 —— 物证摘要

> 档位 A · T1(只改测试脚本与聚合器,一行产品代码没改)。基点 `8dc9510`,分支 `cmdr/X6`。
> 全部在一次性库 `betting_test_x6` 上跑(结构 `pg_dump --schema-only betting_test` 复制,`db push --skip-generate` 核对 already in sync,再 `npm run seed`);HTTP 实例端口 3730 / 3732(`next start`,本工作区 `npm run build:verify` 的产物),F2 用 3731 上的 `next dev`(`NEXT_DIST_DIR=.next-x6dev`)。
> 原始日志是同目录的 `*.log`(已被 `.gitignore` 忽略、不入库),每份末行 `EXIT=`。跑法:`scripts/test-rewards.mjs` 复制到 `.tmp-X6/agg.mjs`,只加三处补丁(按步骤名过滤、遇红不停、把每步完整输出写成单独的 `.log`),起实例的方式与 env 注入原样沿用 —— 所以「after」跑的就是改后的聚合器。

## 0. 先证明测量工具是对的(改前 10 条各跑一次)

`before-10steps.log`(EXIT=1,`X6_FAILED 10`)+ `before-n10-support-claim-full.log`(#10 的完整 ✗ 行,聚合器默认只留末 3000 字)。与 `verify/X5/triage.md` 的失败原文逐条比对,**10 条全部一致**:

| # | 步骤 | 改前失败原文(摘) | 与 triage |
|---|---|---|---|
| 1 | 兄弟路径一致性 | `src/integrations/elitehubz/wallet.ts 的 vipXp 那一格没经 vipXpDelta:vipXp: pushVoid ? { skip: pushVoided } : betCents > 0n` | 一致 |
| 2 | 返水明细游标分页 | `✗ 筛 slots 时 dayTotals 只含 slots 的钱` · `✗ 只看 slots:两条日结,一条都不多` · `✗ 只看 slots:合计 = 9000 + 7500` | 一致 |
| 4 | 原因必填 HTTP | `actual: '参数错误'` / `expected: /整期冲正必须填写原因/` | 一致 |
| 5 | 人工入账统一入口 HTTP | `+ 'skipped' - 'credited'` at `e2e-manual-deposit-http.ts:318:10` | 一致 |
| 6 | 审批闸接线 HTTP | `[recon.inflowClaim|闸开] … 实得 400 {"ok":false,"error":"这条链在当前环境不允许入账(测试网的币不入生产账)"}` | 一致 |
| 7 | 历史开奖导入 HTTP | `9 !== 8` at `e2e-lottery-history.ts:329:10` | 一致 |
| 8 | 期次列表 HTTP | `冲正最早一期应 200,实为 400(参数错误)` | 一致 |
| 9 | 不明来款 HTTP | `✗ ⑧b $5,000 → 进审批(pending) — {"status":400,…"测试网的币不入生产账"}` 等 | 一致 |
| 10 | 客服代建单 HTTP | `✗ ① 预置客服模板(没有 recon.manage)能建:200 — {"ok":false,"error":"这条链当前未开放"}` 等 **15 行 ✗** | 一致(triage 记 15 行) |
| 11 | 对账回补接口 HTTP | `✗ ⑨接口发起:200 · … — {"status":400,"err":"链「NILE」没有开通或还没接入对账取数,不能回补"}` 等 | 一致 |

## 1. 每项一行:改了什么 · 单独跑的末行 · 证伪

| 单 | 改了什么 | 改后单独跑(末行) | 证伪 |
|---|---|---|---|
| ① #5 #6 #9 #10 #11 | `scripts/test-rewards.mjs` / `scripts/test-http.mjs`:与 `MOCK_FIAT_OFF_ENV` 同处新增 `TESTNET_DEPOSITS_ON = { ALLOW_TESTNET_DEPOSITS: '1' }`,**只展开进 `next start` 实例的 env**(HTTP 脚本那一侧不注入);注释写明原因与「不许进 `.env` / 部署配置」 | `after-n5-manual-deposit.log` `✅ 人工入账统一入口 HTTP 端到端通过(26 组断言)` EXIT=0 · `after-n6-approval-wiring.log` EXIT=0 · `after-n9-unidentified-inflow.log` `全部通过` EXIT=0 · `after-n10-support-claim.log` `全部通过` EXIT=0 · `after-n11-recon-backfill-http.log` `全部通过` EXIT=0 | **F1** 去掉实例 env 里 `...TESTNET_DEPOSITS_ON, ` 那一处展开 → `F1-5steps.log` `X6_FAILED 5`,5 条全红,文案与改前逐字同形:#6 #9 点名「这条链在当前环境不允许入账(测试网的币不入生产账)」,#10「这条链当前未开放」×15 行 ✗,#11「链「NILE」没有开通…」,#5 `'skipped' !== 'credited'`(#5 的断言文案本身不带「测试网」三字,改前原文同样如此,见 §3)。恢复 `cmp` 一致 |
| ② #4 #8 | `scripts/e2e-reason-required-http.ts` ①、`scripts/e2e-lottery-draw-list.ts` ⑤:删掉测已下线「整期冲正」的断言(守卫退休条款 ①,删处注释写明 2026-09-22 下线与出处 `docs/changelog/2026-09-21--09-28.md:1046`);各加一条反向断言 —— **带着正当原因**发 `{action:'reverse'}` 必须 400、期次(及注单)状态不变、零条 `lottery.reverse` 审计;两份聚合器步骤名改为「原因必填 HTTP E2E(标记打款失败 / 撤销奖金;已下线的整期冲正须被拒)」 | `after-n4-reason-required.log` `全部通过(6 组)` EXIT=0 · `after-n8-draw-list.log` `✅ 六合彩期次列表 HTTP E2E 通过(8 组断言)` EXIT=0 | **F2** 只在工作区副本把 `src/app/api/admin/lottery/draws/[id]/route.ts` 改成接受 `reverse`(枚举加一项 + 一个把期次改成 REVERSED 并 200 的分支),3731 上 `next dev`:对照(未改路由)`F2-control-dev-n4-reason-required.log` EXIT=0;改后 `F2-n4-reason-required.log` 红在「已下线的整期冲正(action:'reverse',带了原因)必须被拒成 400,实为 200」、`F2-n8-draw-list.log` 红在「已下线的整期冲正(action:'reverse')必须被拒成 400,实为 200」。恢复 `cmp` 一致 |
| ③ #7 | `scripts/e2e-lottery-history.ts` ⑦:`total` 期望值 = `historyCount()` + 本租户 `hk6` 已结算正式期次数(两项都从库里现数),外加前置断言「已结算期 > 0」(否则等于没测「合并」) | `after-n7-lottery-history.log` `六合彩历史开奖导入 HTTP E2E:16 组全部通过` EXIT=0 | 卡未要求;改前 `9 !== 8` 即「写死 8」的红 |
| ④ #1 | `scripts/e2e-promo-siblings.ts`:窗口从「固定 3 行」改成 `vipXpCellAt` ——按括号深度取**到这一格结束为止**(深度 0 的逗号或闭合外层对象的括号;字符串与行尾注释里的括号不算;扫不到结尾当场红),并**逐分支**判:值里每个对象字面量要么自己是 `{ skip: … }`,要么经 `vipXpDelta` / `xpForBet` | `after-n1-siblings.log` `✅ 兄弟路径一致性 E2E 通过(7 组断言)` EXIT=0 | **F3** 被扫那格(`wallet.ts:1529`)改成 `{ deltaCents: betCents * 3n / 10n }` → `F3-n1-siblings.log` 红并点名 `src/integrations/elitehubz/wallet.ts … 分支 { deltaCents: betCents * 3n / 10n } 手写一份换算`。**F3b**(不是简单放宽的证据):只把同一格的另一分支 `{ skip: noBet }` 改成 `{ deltaCents: betCents / 10n }`(经门的分支保留)→ 新判据红(`F3b-n1-siblings.log`),旧判据换成固定 4 行 / 5 行窗口都放行(`F3b-oldwindow-compare.log`:`W=4 PASS` · `W=5 PASS`)。两次恢复 `cmp` 一致 |
| ⑤ #2 | `scripts/e2e-rebate-detail-feed.ts`:夹具锚日从写死 2026-07 改成「站点墙钟今天往前 65 天」,所有时刻 / 日期键都从这一个锚日按天数派生(`at` / `dk`),**断言一条没改、没删** | `after-n2-rebate-feed.log` `✓ 全部通过` EXIT=0 | **F4** 锚日改回 `Date.UTC(2026, 6, 1)` → `F4-n2-rebate-feed.log` 红同三条(= 改前原文)。恢复 `cmp` 一致 |

## 2. 收尾

- `npm run typecheck` EXIT=0;`npm test` `# tests 9747`(基线 9747 + 新增 0 = 9747;本单没加单测)· `# fail 2` · `# todo 15`,`not ok` 17 条 = 15 条 `# TODO PO 2026-09-24` + 2 条规则 `paths:`「反方向」,与已知红相同。
- 全量回归聚合(`full-aggregate.log`,EXIT=1,一次性库 `betting_test_x6`,实例 :3732):步骤 191 · ✓ 189 · ❌ 2,`X6_FAILED 2`:
  - **D05 法币逐笔复核 E2E** —— 预期内(X7 在修;红的三条 ⑧e / ⑧f / ⑧i 与 triage §3 原文相同,⑧i 同为 `0 · 42→50`);
  - **单测** —— 即上面那 2 条已知 `# fail`(规则 `paths:`「反方向」),基线上同样红;r6 / r7 的继续跑补丁是把「单测」这一步整个拿掉后跑的(`verify/regression-b1/r6-aggregator-patch.txt`),本轮保留了它,所以多出这一行。
  - 原来 11 条里的另外 10 条全部绿;**原本绿的步骤没有一条翻红**。
- 一次性库已删:`drop database betting_test_x6` → 回查 `pg_database` 只剩 `betting` / `betting_test` / `postgres` / `template0` / `template1`。
- `npm run build:verify` 往工作区根外写的游离目录 `newui/`(336K,L-223 同形)已删;收尾 `ls -la /home/user/wt/X6` 只有 `.git` 与 `betting`。
- 本目录 `*.log` 对 `.env` 各值逐个反查 0 命中。

## 3. 如实记下的

- **F1 的「点名测试网」**:#6 #9 的报错原文逐字含「测试网的币不入生产账」;#10 是「这条链当前未开放」、#11 是「链「NILE」没有开通或还没接入对账取数」,都是测试网被生产闸挡下后那两处入口各自的话术(triage §5);#5 的断言只比 `status`(`'skipped' !== 'credited'`,原因 `network_not_allowed` 在响应体里、断言文案没带出来)—— 与改前原文同形。改 #5 的断言文案让它带出原因不在本单文件触碰面(`scripts/e2e-manual-deposit-http.ts` 未列),没做。
- **②⁶ 反问**:② 的反向断言里「期次仍 SETTLED / 注单仍 LOST」在「请求根本没发出去」时也成立,所以承重的是前面那条 `status === 400`(带着正当原因发,被拒只可能是「没有这个动作」;401 / 403 / 200 都红),F2 红在的正是这一条。③ 的期望值若已结算期数为 0 就退化成旧断言,所以加了前置断言「> 0」。⑤ 的 ③ 冷门场馆段在新锚日下仍要在一次调用内连跨两个空窗(第 1 天约在此刻往前 64 天,落在首批第三个窗口)。
