# X5 · 全量回归 11 条既有失败分诊(只读 · T1)

> 本单只出分诊件,一行产品代码、脚本、守卫都没改。分诊基准:`dd0bf03`(分支 `cmdr/X5`)。
> 原始日志在执行者 worktree 的 `.tmp-X5/*.log`(不入库);下文「出处」一栏写的就是那些文件名。

## 结论先说

- **11 条里没有一条是产品缺陷,也没有一条碰钱。** 玩家与运营今天看到的行为都是对的。
- 按根因分成**四类、六张修单**:
  - **环境**:5 条。测试实例用 `next start` 起,运行时就是「生产」;这时测试网(Arb Sepolia / NILE)默认不准入账。这 5 条脚本却默认「非生产、测试网放行」。单独给实例加上放行测试网的开关后,**5 条全绿**。
  - **功能已下线,断言没跟着改(守卫误报)**:3 条。其中两条测的是 2026-09-22 已下线的「六合彩整期冲正」;另一条的列表总数没跟上 2026-09-26「历史开奖列表并入正式期次」的口径。把过期的那一段拿掉或改对,**3 条全绿**。
  - **守卫误报(源码扫描的窗口太窄)**:1 条。被扫的代码确实经过 `vipXpDelta`,但写法折成了 4 行,而守卫只看 3 行。把窗口放到 4 行,原文绿、改成手写公式的版本红,说明放宽后**仍然抓得到要抓的东西**。
  - **夹具 / 时钟**:2 条。写死的日期随日历漂出了产品的取数窗口:返水明细从 2026-10-20 起红,D05 从 2026-10-02 起红。把时钟钉回那时就全绿,钉到那天之后就复现出与 r6 逐字相同的红。

| # | 步骤名 | 根因类 | 真缺陷? | 碰钱? | 建议单 |
|---|---|---|---|---|---|
| 1 | 兄弟路径一致性 E2E | 守卫误报(3 行窗口截断 4 行三元) | 否 | 否 | ④ |
| 2 | 返水明细游标分页 E2E | 夹具 / 时钟(写死 2026-07,产品按「此刻往前 90 天」取首批) | 否 | 否 | ⑤ |
| 3 | D05 法币逐笔复核 E2E | 夹具 / 时钟(注入 `now`=2026-10-02,时限却按真实墙钟判) | 否(见 §3 的潜在不一致) | 否 | ⑥ |
| 4 | 原因必填 HTTP E2E | 守卫误报(测的「整期冲正」已于 2026-09-22 下线) | 否 | 否 | ② |
| 5 | 人工入账统一入口 HTTP E2E | 环境(实例未放行测试网) | 否 | 否 | ① |
| 6 | 审批闸接线行为用例 HTTP E2E | 环境(同上) | 否 | 否 | ① |
| 7 | 六合彩历史开奖导入 HTTP E2E | 守卫误报(列表总数没跟上 2026-09-26 合并口径) | 否 | 否 | ③ |
| 8 | 六合彩期次列表 HTTP E2E | 守卫误报(同 #4:冲正已下线) | 否 | 否 | ② |
| 9 | 不明来款认领与挂账 HTTP E2E | 环境(同 #5) | 否 | 否 | ① |
| 10 | 客服代建单 HTTP E2E | 环境(同 #5) | 否 | 否 | ① |
| 11 | 对账历史回补接口 HTTP E2E | 环境(同 #5) | 否 | 否 | ① |

**「何时开始红」的总前提**:仓库历史在 `05a4be3`(2026-12-19「Import betting folder」)处截断,之前没有提交记录。所以每一条用 `git log -S` 找到的都是 `05a4be3`,那是导入提交,**不是真正引入失败的提交 → 引入提交一律记「找不到」**。下文改用 CHANGELOG 或产品文档里的日期,或者用钉时钟的实验,给出「从哪天起红」。

## 0. 先证明测量工具是对的

**搭法**:
1. 一次性库 `betting_test_x5`:结构从 `pg_dump --schema-only betting_test` 复制,再跑 `prisma db push --skip-generate` 核对,结果「already in sync」;之后 `npm run seed`。
2. 聚合器 `scripts/test-rewards.mjs` 复制一份到 `.tmp-X5/agg.mjs`。补丁只有三处:改 import 路径;加按步骤名过滤的 `X5_ONLY`(「E2E 共享夹具」恒跑);遇红不停。起实例的方式、env 注入、`E2E_DATABASE_URL` / `E2E_PORT` 都原样沿用。
3. HTTP 实例端口用 3720–3724。

**对照组第一次跑,服务层那条红了**:「返水按场馆定价 E2E」(r6 绿)红在 `prisma.gameCategory.findUniqueOrThrow` → `No GameCategory found`。

- 原因:内置分类行是 `ensureBuiltinCategories()`(`src/lib/gameCategories.ts:63`)**首次使用时惰性写入**的。全量聚合时,排在前面的步骤会顺手把它写进去;新库上单独跑,就没有前序步骤替它写。这是「单独重跑」与「聚合顺序跑」的搭法差异,不是对照组本身坏了。
- 处理:在 `.tmp-X5/warm.ts` 里对一次性库调一次 `ensureBuiltinCategories()`,写入 8 行分类,出处 `.tmp-X5/warm.ts` 的输出 `categories 8`。之后对照组重跑。

**对照组(预热之后)两条都绿**:

| 对照 | 结果 | 出处 |
|---|---|---|
| 服务层:返水按场馆定价 E2E | `X5_FAILED 0` · EXIT=0 | `.tmp-X5/ctl-service.log` |
| HTTP:后台调整余额 HTTP E2E(:3720) | `X5_FAILED 0` · EXIT=0 | `.tmp-X5/ctl-http.log` |

**与 r6 的失败原文比对**:

- #1–#4:r6 的原文在 `verify/regression-b1/summary.md`、`head-*.txt`、`siblings-base-vs-head.txt` 里。本次单独重跑的原文**逐字一致**:
  - #1 是同一句 AssertionError;
  - #2 是同三条 ✗;
  - #3 是同三条 ✗,⑧i 的明细同为 `0 · 42→50`;
  - #4 同为 `actual: '参数错误'`、`expected: /整期冲正必须填写原因/`。
- #5–#11:r6 只留下步骤名,外加 summary 里一句「报错多指向『这条链在当前环境不允许入账(测试网的币不入生产账)』」,**完整原文没有入库,逐条比对做不了**。本次复现里,#6 和 #9 的原文含这一句(出处 `.tmp-X5/h3.log`、`.tmp-X5/h6.log`),与 summary 的描述一致;其余几条无从比对,如实记在这里。

## 1. 兄弟路径一致性 E2E —— 守卫误报

**失败原文**(`.tmp-X5/s1.log`):
```
AssertionError [ERR_ASSERTION]: src/integrations/elitehubz/wallet.ts 的 vipXp 那一格没经 vipXpDelta:vipXp: pushVoid       ? { skip: pushVoided }       : betCents > 0n —— 手写一份换算,冲正就会退多或退少
```
**判错的那一行**:`scripts/e2e-promo-siblings.ts:300` `const line = lines.slice(li, li + 3).join(' ');`

- 被扫的代码 `src/integrations/elitehubz/wallet.ts:1526-1530` 是一个两层三元,共 5 行,`vipXpDelta(...)` 在第 4 行(1529)。
- 3 行窗口看不到第 4 行,于是判成「没经 vipXpDelta」。**代码是对的。**

**区分输入**(`.tmp-X5/siblings-window.mjs` → `.tmp-X5/siblings-window.log`):把同一段判据分别喂给原文,和一个把第 1529 行换成手写公式 `betCents * 3n / 10n` 的篡改版:
```
W=3 原文: RED   W=3 篡改: RED                    ← 3 行窗口分不出对错
W=4 原文: PASS  W=4 篡改: RED [...{ deltaCents:]  ← 4 行窗口分得出
```
另外,用 4 行窗口的整份脚本副本(`.tmp-X5/siblings-w4.ts`)在一次性库上跑:EXIT=0,`✅ 兄弟路径一致性 E2E 通过(7 组断言)`,出处 `.tmp-X5/siblings-w4.log`。说明这条断言后面没有藏着别的红。

**何时开始红**:引入提交找不到(历史截断)。第 4 行是「三方真人局和局退本」加了 `pushVoid ?` 这一层之后才出现的(CHANGELOG `docs/CHANGELOG.md:46`「2026-10-11 · 三方真人局和局退本不计流水」),所以约**从 2026-10-11 起红**。

## 2. 返水明细游标分页 E2E —— 夹具 / 时钟

**失败原文**(`.tmp-X5/s2.log`):
```
  ✗ 筛 slots 时 dayTotals 只含 slots 的钱
  ✗ 只看 slots:两条日结,一条都不多
  ✗ 只看 slots:合计 = 9000 + 7500
```
**机理**:

- 夹具时刻写死在 2026-07:`scripts/e2e-rebate-detail-feed.ts:36` 注释写着「固定年月,不看今天」。两条 slots 日结分别在 07-30 00:40(UTC+8,`:73`)和 07-23 01:05(`:75`)到账。
- 按场馆筛选时,首批从**真实的此刻**往前开窗:`src/lib/rebateDetailFeed.ts:289` `let upper = cursor ? new Date(cursor.at) : new Date();`。每窗 30 天,最多挪 3 次(`src/lib/rebateDetailSpec.ts:194-196`),所以首批只覆盖「此刻往前 90 天」。
- 脚本 ①‴(`:183-185`)和 ④(`:235-238`)都只拉**首批**就下断言。

**产品行为是对的**:

- 首批为空时,返回 `hasMore: true` 和一个纯时刻游标。
- 玩家端 `src/app/(promo)/rebate/detail/RebateDetailFeedClient.tsx:104-108` 遇到空窗会自己往更早续(③ 冷门场馆那段断言就是这么续的,它是绿的)。
- `dayTotals` 拿不到时,客户端退回「已加载行之和」,这是设计内的行为。

**区分输入**:脚本副本把无参 `new Date()` / `Date.now` 钉到给定时刻(`.tmp-X5/rebate-clock.ts`),出处 `.tmp-X5/rebate-clock-<时刻>.log`:

| 钉的时刻(UTC) | EXIT | 红的条目 |
|---|---|---|
| 2026-08-15 00:00 | 0 | 无 |
| 2026-10-20 17:00 | 0 | 无 |
| 2026-10-24 00:00 | 1 | 只看 slots 两条 |
| 2026-10-27 16:30 | 1 | 只看 slots 两条 |
| 2026-10-27 16:50 | 1 | + 筛 slots 时 dayTotals |
| 2026-12-21 00:00 | 1 | 三条(= r6 原文) |

边界与算出来的一致:07-22 17:05Z + 90 天 = **2026-10-20 17:05Z**,④ 从这一刻起红;07-29 16:40Z + 90 天 = **2026-10-27 16:40Z**,①‴ 从这一刻起红。

**何时开始红**:2026-10-20 17:05 UTC(北京时间 10-21 01:05)。引入提交找不到(历史截断;脚本从写下那天起就带着这个时钟假设)。

## 3. D05 法币逐笔复核 E2E —— 夹具 / 时钟(另附一处潜在不一致)

**失败原文**(`.tmp-X5/s3.log`、`.tmp-X5/d05-full.log`):
```
✗ ⑧e 09-26 那张单:T+1 与月末各查一次(trigger 各自独立) — []
✗ ⑧f 09-23 那张单:只有 T+7,没有月末 — []
✗ ⑧i 同一时刻再跑:全部跳过、零查单、不追加结论行(三个 trigger 各自幂等) — 0 · 42→50
```
**机理**:

1. 脚本 `scripts/e2e-fiat-recon-d05.ts:471` 把 `nowT` 写死为 `2026-10-02T02:00:00Z`,传给 `runFiatReconSweep(nowT, …)`。
2. 这一轮的查单时限按注入的 `now` 起算:`src/lib/fiatRecon.ts:602` 调 `newFiatQueryBudget(now)`,在 `:76-77` 得出 `deadlineAt = now + 40 分钟`(`FIAT_RECON_ROUND_DEADLINE_MS`,`src/lib/fiatReconSpec.ts:29`)。
3. 但逐单判超时用的是**真实墙钟**:`src/lib/fiatRecon.ts:386` `if (Date.now() >= budget.deadlineAt) { …'本轮复核到达时间上限,下一轮接着查'; continue; }`。
4. 真实时间一旦晚于 2026-10-02 02:40Z,⑧ 段一张单都不查,也就一条查单存证都不落,于是 ⑧e / ⑧f 是空数组。⑧i 第二轮也不会全部跳过,而是又追加了 8 行结论(42→50)。

**区分输入**:脚本副本把墙钟平移到给定起点、照常走表(`.tmp-X5/d05-clock.ts`):

| 墙钟起点(UTC) | EXIT | 红的条目 | 出处 |
|---|---|---|---|
| 2026-10-02 01:50 | 0 | 无 | `.tmp-X5/d05-clock-2026-10-02T01:50:00Z.log` |
| 2026-10-02 03:00 | 1 | ⑧e / ⑧f / ⑧i(= r6 原文) | `.tmp-X5/d05-clock-2026-10-02T03:00:00Z.log` |

**生产里不触发**:`src/lib/scheduler.ts:376` 传的是当次心跳的此刻,`startedAt ≈ Date.now()`,两个时钟一致。所以对玩家和运营**今天没有影响**,不判真缺陷。

**但这是一处「同一个预算两种时钟」的潜在不一致**:凡是给 `runFiatReconSweep` / `runD05ForTenantChannel` 传入过去时刻的调用方,查单都会被静默跳过。目前唯一传入 `now` 的另一处是 `src/lib/reconBackfill.ts:272`,它传的是什么时刻本单没有深挖。归入建议单 ⑥。

**何时开始红**:真实时间 2026-10-02 02:40 UTC 起。引入提交找不到。

## 4 & 8. 原因必填 HTTP E2E / 六合彩期次列表 HTTP E2E —— 守卫误报(功能已下线)

**失败原文**:

#4(`.tmp-X5/h1.log`):
```
❌ T19 原因必填 HTTP E2E 失败: AssertionError [ERR_ASSERTION]: 整期冲正 不传原因 的文案要说得出「必须填原因」
  actual: '参数错误',
  expected: /整期冲正必须填写原因/,
```
#8(`.tmp-X5/h5.log`):
```
❌ 六合彩期次列表 HTTP E2E 失败: AssertionError [ERR_ASSERTION]: 冲正最早一期应 200,实为 400(参数错误)
```
**判错的那几行**:
- `scripts/e2e-reason-required-http.ts:85-107`(① 整期冲正整段)
- `scripts/e2e-lottery-draw-list.ts:127-135`(⑤「冲正照常」)

两处都发 `{ action: 'reverse' }`。

**产品现状**:

- `src/app/api/admin/lottery/draws/[id]/route.ts:43-46` 的 `action` 枚举里已经没有 `reverse`,zod 校验不过,在 `:147` 返回 `参数错误`。
- 整期冲正已于 **2026-09-22 整体下线**:
  - `docs/changelog/2026-09-21--09-28.md:1046`「三个后台能力整体下线……③ 六合彩整期结算后的『冲正』纠错按钮」;
  - `docs/product-architecture.md:43`;
  - `src/lib/lotteryDrawActions.ts:118, 272`。
- 「整期冲正必须填写原因」这句文案在源码里不存在,与 `summary.md` 的静态证据一致。

**区分输入**:两份脚本副本只删掉过期那一段,其余原样,在 :3724 实例上跑(`.tmp-X5/run-copies.sh`):
- `rr-no-reverse EXIT=0`:② 标记打款失败、③ 撤销奖金的原因必填全绿;
- `dl-no-reverse EXIT=0`:翻页、聚合、待办、注单下拉、配置 view 全绿。

出处 `.tmp-X5/copy-rr-no-reverse.log`、`.tmp-X5/copy-dl-no-reverse.log`。说明过期那一段后面**没有藏着别的红**。

**何时开始红**:2026-09-22(功能下线当天)。引入提交找不到(历史截断)。

## 7. 六合彩历史开奖导入 HTTP E2E —— 守卫误报(口径已改)

**失败原文**(`.tmp-X5/h4.log`):
```
❌ 六合彩历史开奖导入 HTTP E2E 失败: AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:
9 !== 8
    at main (…/scripts/e2e-lottery-history.ts:329:10)
```
**判错的那一行**:`scripts/e2e-lottery-history.ts:329` `assert.equal(readerList.json?.data?.total, 8);`

- 8 是导入表的行数。
- 但脚本自己在 `:153` 造了一期**已结算正式期次**(`mkRealDraw(tid, '2026-030', '2026-03-03', 'SETTLED')`)。
- 后台列表从 2026-09-26 起是「已结算正式期次 ∪ 导入历史」:`src/lib/lotteryHistory.ts:104-111` 注释写着「2026-09-26 PO 选『合并列表』」;`docs/product-architecture.md:46` 写着「2026-09-26 PO 定,原先只列导入行」。
- 所以 total = 8 + 1 = 9,**产品对、断言旧**。同一节 `:339` 那条 `historyCount()` 数的是导入表,仍然是 8,不受影响。

**区分输入**:副本只把 `:329` 的 8 改成 9(`.tmp-X5/hist-total9.ts`),`EXIT=0`,⑦ 之后的 ⑧ 跨租户等段全绿。出处 `.tmp-X5/copy-hist-total9.log`。

**何时开始红**:2026-09-26(合并列表上线)。引入提交找不到。

## 5 / 6 / 9 / 10 / 11. 五条 HTTP —— 环境(测试实例没放行测试网)

**判据链**:

- 聚合器用 `next start` 起实例(`scripts/test-rewards.mjs:913`;`scripts/test-http.mjs:336` 同形),`NODE_ENV` 是 `production`。
- `src/lib/networks.ts:155-163`:`isProductionRuntime() = NODE_ENV === 'production' && ALLOW_TESTNET_DEPOSITS !== '1'`。测试网(Arb Sepolia / NILE)在「生产」运行时一律不允许。
- 聚合器给实例注入了 `ADMIN_HOST_OFF` / `MOCK_FIAT_OFF_ENV` / `TRUSTED_PROXY_ON`(`:807-819`),**没有** `ALLOW_TESTNET_DEPOSITS`。
- 5 份脚本都用测试网,并且注释写明它们的假设是非生产,例如:
  - `scripts/e2e-manual-deposit-http.ts:39` / `scripts/e2e-approval-wiring-http.ts:82` `const NETWORK = 'ARBITRUM_SEPOLIA'; // 测试网;非生产运行时允许`
  - `scripts/e2e-recon-unidentified-inflow.ts:57`、`scripts/e2e-recon-support-claim.ts:128` 用 Arb Sepolia
  - `scripts/e2e-recon-backfill.ts:56` 用 NILE

**配置项对照**(只写名字与有无):

| 配置项 | 脚本假设 | 本机 `.env` | 聚合器给实例注入 |
|---|---|---|---|
| `ALLOW_TESTNET_DEPOSITS` | 有(`=1`,或实例非生产) | **无** | **无** |
| `NODE_ENV` | 非 production | 无(`next start` 自带 production) | 无 |

**各条失败原文**(末 30 行内摘):

- #5 人工入账(`.tmp-X5/h27-full.log`):`+ 'skipped'  - 'credited'  at main (…/scripts/e2e-manual-deposit-http.ts:318:10)`。手工补记命中 `src/lib/deposits.ts:712` `if (!isNetworkAllowed(args.network)) return { status: 'skipped', reason: 'network_not_allowed' };`。
- #6 审批闸接线(`.tmp-X5/h3.log`):`[recon.inflowClaim|闸开] 闸开时提交应在响应里说明转审批了(实得 400 {"ok":false,"error":"这条链在当前环境不允许入账(测试网的币不入生产账)"})`,来源 `src/lib/manualDepositRun.ts:447`。
- #9 不明来款(`.tmp-X5/h6.log`):`✗ ⑧b $5,000 → 进审批(pending) — {"status":400,"body":{"ok":false,"error":"这条链在当前环境不允许入账(测试网的币不入生产账)"}}` 等 ✗ 行,来源同上。
- #10 客服代建单(`.tmp-X5/h27-full.log`):`✗ ① 预置客服模板(没有 recon.manage)能建:200 — {"ok":false,"error":"这条链当前未开放"}` 等 15 行 ✗,来源 `src/lib/reconExceptionSupportClaim.ts:378`。
- #11 对账回补(`.tmp-X5/h8.log`):`✗ ⑨接口发起:200 · … — {"status":400,"err":"链「NILE」没有开通或还没接入对账取数,不能回补"}` 等,来源 `src/lib/reconBackfillSpec.ts:128`(`targetOpen` ← `src/lib/reconBackfill.ts:54-56`)。

**区分输入**:同一个聚合器副本、同一个库,只在进程环境里加 `ALLOW_TESTNET_DEPOSITS=1`(实例与脚本都会继承;脚本是 tsx 跑的,不是 production,所以只有实例一侧受影响),八条 HTTP 重跑一遍。出处 `.tmp-X5/t1.log`–`t8.log`:

| 条目 | EXIT |
|---|---|
| #5 人工入账 | 0 |
| #6 审批闸接线 | 0 |
| #9 不明来款 | 0 |
| #10 客服代建单 | 0 |
| #11 对账回补 | 0 |
| #4 原因必填(对照) | 1 |
| #7 历史开奖(对照) | 1 |
| #8 期次列表(对照) | 1 |

翻绿的恰好是报错点名测试网闸的 5 条;另 3 条照红,它们的根因与这个开关无关(见 §4、§7)。

**何时开始红**:找不到。脚本从写下起就依赖「实例放行测试网」。旁证是作者那边当时是绿的,例如 `docs/changelog/2026-09-28--09-30.md:102` 记「e2e-recon-support-claim……改后 110 / 0」,可见作者机器的 `.env` 有这一项;本机 `.env` 没有。所以红的起点是「换到一台 `.env` 没有这一项的机器」,不是某个提交。

## 建议单(同根因已合并,6 张)

| 单 | 覆盖 | 档位 | 要改的文件 | 一句话修法 | 要不要 PO 定 |
|---|---|---|---|---|---|
| ① | #5 #6 #9 #10 #11 | A | `scripts/test-rewards.mjs`、`scripts/test-http.mjs` | 起测试实例时与 `MOCK_FIAT_OFF_ENV` 同处显式注入 `ALLOW_TESTNET_DEPOSITS: '1'`(只进实例 env,不进 `.env`),并在注释写明「实例是 `next start` = production,E2E 用测试网」 | 不需要 —— 只影响测试实例。但这个开关在生产是资损级的,修单要(a)先查 `test/deployPipeline.test.ts` 等守卫有没有钉实例 env 的形状;(b)跑一遍全部 HTTP 层,确认原本绿的步骤里没有一条依赖「测试网被拒」 |
| ② | #4 #8 | A | `scripts/e2e-reason-required-http.ts`(① 整段)、`scripts/e2e-lottery-draw-list.ts`(⑤),外加聚合器步骤名「(整期冲正 / …)」 | 删掉测已下线功能的段落。可选:加一条反向断言,`action:'reverse'` 必须被拒、期次不变 | 不需要(下线已由 2026-09-22 定);删断言按守卫退休条款 ①「它断的那个功能已不存在」 |
| ③ | #7 | A | `scripts/e2e-lottery-history.ts:329` | 期望值改成「导入行数 + 本租户已结算正式期次数」,或直接断言 9 并写明来源 | 不需要(口径 2026-09-26 PO 已定) |
| ④ | #1 | A | `scripts/e2e-promo-siblings.ts:300` | 窗口从 3 行放到「到这一格结束为止」(最少 4 行),保留篡改版必红的证伪 | 不需要;按 change-discipline ②ᵈ 附上区分证据(§1 已有一份) |
| ⑤ | #2 | A | `scripts/e2e-rebate-detail-feed.ts` | ①‴ 与 ④ 改成像 ③ 那样续页到拿到行为止;或者把夹具日期改成相对此刻 | 不需要 |
| ⑥ | #3 | B(`src/lib` 对账,不动钱) | `src/lib/fiatRecon.ts:76-77, 386` | 时限只按真实耗时判:记下真实起点 `Date.now()`,与注入的 `now` 脱钩。这样注入过去时刻的调用方(测试、可能还有回补 `reconBackfill.ts:272`)不再静默不查单 | 不需要定口径;修单先核实回补路径传入的 `now` 是不是过去时刻,是的话回补也受这处影响,要写进修单 |

## 顺带看到的(不在 11 条里,不判)

- `scripts/e2eCleanup.ts:137` 删夹具时撞 `ReconExceptionNote_exceptionId_fkey` 外键,打出 `prisma:error`。出现在 #3 #6 #9 #10 的输出里,r6 的 `head-d05.txt` 里也有。随后的「收尾回查为 0」断言都是绿的,所以不是失败原因,只是噪音,可能是删表顺序的问题。
