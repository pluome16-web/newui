# task-12 · 块 B 第一步:每天把对方的注单拉回来当第二份账

> 战役 plan 的 T12,PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.7 B1。**PRD 已批(2026-09-06)**。
> **与块 A 完全不相交**,可与 T05 同时做。逐笔勾对是下一张单(T13),本单只管**把数据拉回来并冻结**。

## 1. 背景

EliteHubz 现在**只有我方一份账**:对方多扣一笔、漏派一笔,我方账面全平、零信号。盘点附录把这一条明写为**资损口**。
cryptogame 早就有这条链(`src/lib/cryptogameOrders.ts`,每日拉 → 落 `ProviderBetOrder` → 保留期清理),EliteHubz 一行没有 ——
取证:`ls src/integrations/elitehubz/` → `catalog.ts client.ts spec.ts wallet.ts`;`grep -rln elitehubz src/lib | grep -iE "statement|order|reconc|settle"` → 空。

对方的接口在文档 v1.19.4「Bet Data」章:`POST {Platform API URL}/api/rp/reports/{siteCode}/betdata`,
按 `StartDate` / `EndDate` + `PageNo` / `PageSize`(默认 5000)翻页,返回 `{Data[], TotalCount}`;
每条是**一局**,带 `GameRoundId` / `PlayerCode` / `GameCode` / `Status`(Ongoing/Complete/Cancel)/ `SettleDate` / `Bet` / `Win` / `JackpotWin` / `Gift` / `Complete`,
局内还嵌一层 `Transactions[]`(逐笔,带 `Refund` / `Resettle` / `Freespin` 布尔)。

## 2. ⚠️ 开工第一件事:基地址我方没有

对方文档把两组接口挂在**两个不同的基地址**上,这是派单取证时才发现的(PRD 起草时漏了,已在 PRD §3.7 补了勘误):

| 接口 | 基地址 | 我方有没有 |
|---|---|---|
| `/api/sm/services/*`(目录、启动、厂商清单) | `{Provider API URL}` | ✅ 配着,就是 `PROVIDER_FIELDS.elitehubz` 的 `apiUrl` |
| **`/api/rp/reports/{siteCode}/betdata`** | **`{Platform API URL}`** | ❌ **没有** |

取证:`grep -n "Platform API URL\|Provider API URL" <对方文档>` → `/api/sm/services/*` 全标 Provider,betdata 那行(文档第 2423 行)标 Platform;
开户材料的 Initialization 只列了 `ApiUrl`(“Provider’s api url”);`grep -rn "product-api" docs/` → 我方配的 `product-api-staging.…` 是 Provider 那个。

**处置(照做,别自己猜)**:
- `PROVIDER_FIELDS.elitehubz` 加**选填**字段 `platformApiUrl`(`secret: false`, `required: false`,hint 写明「Bet Data / 报表类接口的基地址,与游戏接口可能不同;留空 = 用上面的接口地址」);
- 取值:`platformApiUrl` 留空则**回落 `apiUrl`**;
- **失败消息必须带上「这次用的是哪个基地址、来自哪个字段」** —— 否则表现是「拉不到,原因不明」,而真正的原因是基地址不对;
- **不许对对方接口试打**(本机凭据不该由执行会话拿去打第三方);联调留给已登记回调地址的部署。

## 3. 范围 + 明确不做

**范围**

1. `src/integrations/elitehubz/betdata.ts`(新):出站客户端。**复用 `ehCall` 的形状**(`client.ts:55`:先 `ensureProviderIntegration` 再取值、带 `X-Sign`/`X-Ts`/`User-Agent`、非 JSON 响应给出可读错误),但基地址走上面那条规则。翻页到 `TotalCount` 取完,**上限页数**防对方计数异常打穿(照 `ehFetchAllGames` 的 20 页上限)。
2. `src/lib/elitehubzOrders.ts`(新):映射 + 落库 + 保留期。
   - 落 `ProviderBetOrder`(`provider='elitehubz'`):`orderId = GameRoundId`(`@@unique([provider, orderId])` 已在)· `roundRef = GameRoundId` · `betTxnId` = 局内首笔 Bet 的 `TransactionId` · `betAmount` = 局级 `Bet` · `payout` = `Win + JackpotWin` · `gameCode` · `result = Status` · `betTime` = 局 `Date` · `settleTime` / `settleDate` 按对方 `SettleDate`(**P-11:GMT+0 + 对方 SettleDate**)· `Gift` 与逐笔 `Transactions` 摘要进 metadata 类字段(schema 没有 metadata 列则**不硬塞**,写进 CHANGELOG 说明取舍);
   - **`PlayerCode` 认不出我方玩家的**:计 `unknownPlayer`,**不落行、不静默丢**(照 `cryptogameOrders.OrderIngestSummary` 那份注释:「必须出现在 summary 里 —— 静默丢弃是最坏形态」);
   - **金额一律 BigInt 最小单位**,对方是四位小数字符串 → 复用 `ehToCents`(`src/integrations/elitehubz/spec.ts:210`),**禁止 `Number` / `parseFloat` 参与**;
   - **拉到即冻结**:同 `orderId` 再拉到**金额不同**时 **不覆盖**,计 `tamperCount`(`ProviderDailyStatement` 已有该列)并写进 summary;
   - 保留期清理:照 `cryptogameOrders.pruneOrders` 的形状,复用同一个保留天数配置。
3. 调度器一条任务 `elitehubz-betdata-pull`(`src/lib/scheduler.ts`,照 `elitehubz-catalog-sync` 的形状):每日一次拉**前一日**;**未配置 → `{ skipped: 'not_configured' }`**(「正常的不许黄」);拉取与清理两段**各自 catch 成返回值**(一段挂了另一段照跑)。
4. `src/lib/cronDegraded.ts` 的 `DEGRADED_OF` 加一条判据。⚠️ **这是本单最容易做假的一处**:`cryptogame-order-pull` 当年就是「两段各自 catch → 外层恒记 `ok: true` → 服务状况页恒绿」。判据至少覆盖:拉取报错 → **红**;`unknownPlayer > 0` 或 `tamperCount > 0` → **黄**;`skipped` / 正常一轮 → **不黄**。
5. `src/lib/crossTenantSweeps.ts` 登记(这是跨租户全局任务,`tenantScopeGuard` 会扫到)。**理由要写清楚,不许写「同上」,守卫会拒**;形状照 `cryptogameOrders.pruneOrders` 那条。
6. 单测:映射层抽成**无 IO 的纯函数**单独测(喂对方文档里的**响应形状**,不是自己想的形状 —— 教训 L-07:守卫喂错形状会让判定恒空而全绿);降级判据三向各一条。

**明确不做**

- **不做逐笔勾对 / 孤儿单核对**(T13)、不做日汇总与结算页(T14);
- 不碰 `cryptogameOrders.ts` / `cryptogameSettlement.ts`;
- 不碰任何 `wallet.ts` 与 `REJECTED_ACTIONS`(块 A);
- 不改 `prisma/schema.prisma`(`ProviderBetOrder` / `ProviderDailyStatement` 都已有 `provider` 列 —— 取证 `awk '/^model ProviderBetOrder \{/,/^\}/' prisma/schema.prisma`);**若真需要新列,先报回来,别自己加**(schema 与 T05 串行);
- 不对对方真实接口发请求。

## 4. 完成判据

- [ ] **mock 对方 Bet Data 的 E2E**(照 `scripts/e2e-cryptogame-settlement.ts:39` 的 `http.createServer` 自建假服务):两页数据 → `ProviderBetOrder` 行数 = 局数;**分页真的翻了第二页**(第二页里的局也要落库)
- [ ] 同一 `orderId` 第二次拉到**不同金额** → **不覆盖**,`tamperCount` = 1;第二次拉到**相同金额** → 幂等、无新增行、`tamperCount` = 0。**两条分开**
- [ ] `PlayerCode` 认不出 → 不落行且 `unknownPlayer` 计数 ≥ 1(**不是静默丢**)
- [ ] 金额:对方 `"12.3456"` → 分级 BigInt,尾差按 P-10 处理;全链路 `grep -n "parseFloat\|Number(" src/lib/elitehubzOrders.ts src/integrations/elitehubz/betdata.ts` **在金额路径上零命中**
- [ ] 降级判据三向:报错 → 红 · `unknownPlayer>0` → 黄且文案说得出是什么 · 正常一轮 → **不黄**。三条分开,**各证伪一次**
- [ ] 基地址:未配 `platformApiUrl` 时用 `apiUrl`;配了用配的;**失败消息里能看出用的是哪一个**(一条断言)
- [ ] `crossTenantSweeps` 登记了且守卫绿(它会断言登记指向的文件与函数**真实存在**)
- [ ] 新 E2E 进回归聚合器 `scripts/test-rewards.mjs`(`test/regressionCoverage.test.ts` 会逼着做:写了不跑等于没写)
- [ ] `npm run typecheck && npm test` 绿、`npm run docs:check` 绿,**贴退出码**
- [ ] `docs/CHANGELOG.md` 一条;`docs/handover-deployment.md` 加新任务与新配置项(**判据不是「改了部署才更新」,是「任何加了『人必须记得去做的一步』的功能都要更新它」**;`test/handover.test.ts` 会检查每个常驻任务都出现)

**本单无渲染层产出,不需要浏览器实机。**

## 5. 文件触碰面

`src/integrations/elitehubz/betdata.ts`(新)· `src/lib/elitehubzOrders.ts`(新)· `src/lib/scheduler.ts` · `src/lib/cronDegraded.ts` · `src/lib/crossTenantSweeps.ts` · `src/lib/providerIntegrationSpec.ts`(**只加 `platformApiUrl` 一个字段**)· `scripts/e2e-elitehubz-betdata.ts`(新)· `scripts/test-rewards.mjs` · `test/` · `docs/CHANGELOG.md` · `docs/handover-deployment.md`。
⚠️ **`providerIntegrationSpec.ts` 与 T05 同文件**:T05 加的是四个阈值字段、本单加的是 `platformApiUrl`,**两单都只往 `PROVIDER_FIELDS.elitehubz` 数组里追加一项**。若 T05 已在改该文件,**先报回来**,由指挥官排序。
**不碰** `prisma/` · 任何 `wallet.ts` · `cryptogame*` · 页面。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己动过的路径,**禁 `-A` / `.`**;验证与证伪在独立 worktree,主树里别人的在途文件一个不动、含 `git stash`;本单不碰 schema(真要碰先报);收尾判据红了先查是不是自己造成的。
必含两条(协议 §3):① 要写的 `docs/*.md`(CHANGELOG / handover)**开工前逐份 `git status` 查**,在途的一份都不碰、退回收口单并写明;② **`git commit` 之前先 `git diff --cached --stat`**。
**开工前若见 `MERGE_HEAD` 或 `UU`,先报回来**(L-18)。
敏感目录:`src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(**金额只用 BigInt 最小单位,禁浮点**)· `.claude/rules/multi-tenant-isolation.md`(**新加的集合查询会被 `tenantScopeGuard` 扫到** —— 该带作用域就带,真是全局任务就进 `crossTenantSweeps.ts` 并写清理由)。
E2E 夹具:**整个租户自建、跑完删掉**(`scripts/e2eFixture.ts` 的 `fixtureTenant`);**改 `ProviderIntegration` 那一行要经 `scripts/providerIntegrationFixture.ts` 快照/复原** —— 那是全库一行、没有租户维度,别的会话同时在用(教训 L-17,守卫单另派)。
证伪恢复只用**字节级备份**,每次各 `cp` 一份新的,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**(临时 worktree + `git show --stat`)。条款 = 本单第 4 节。
