# task-13 · 块 B 第二步:把两份账逐笔对上,对不上的要说得出是哪一局

> 战役 plan 的 T13,依据已批 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` **§3.7 B2**。
> **前置已就位**:T12(`0fc66b5`)已经每天把对方的注单拉进 `ProviderBetOrder(provider='elitehubz')` 并冻结归档。本单只做**比对**,不改拉取。

## 1. 背景

有了第二份账,还没有人去比。对方多扣一笔、漏派一笔,现在仍然看不出来 —— 两份数据静静躺在库里。
本单产出一个**供应商无关**的勾对层(cryptogame 将来也能用),把结果写进当日 `ProviderDailyStatement`,红灯接到已有的服务状况页与结算页。

## 2. ⚠️ 开工前必须知道的两件事(T12 交接,别当噪音)

**① 交易号不能直接等值比。** T12 存进 `ProviderBetOrder.betTxnId` 的是对方的**原始**交易号;而我方 `ProviderTransaction.txRef` 是**拼过的超集**:`{厂商码}:{GameRoundId}:{TransactionId}:{Type}`(演示批定的口径,不可逆)。
勾对时**要自己拼出来再比**,直接等值比会得到「全部对不上」。取证:`grep -n "txRef" src/integrations/elitehubz/wallet.ts | head` 看写侧怎么拼的;局锚一律经 `providerCapabilities` 算,**不许手拼**。

**② 带 `Gift` 的局现在一定对不上,而那是真结论。** 对方账上的促销赠额通过 `/promowin` 与 `/wallet` 下发,而这两个动词**现在还是 906 拒**(块 A 的 T07 才实现)。所以今天对方有、我方没有 —— **勾对报「对方有我方没有」是对的**,不是噪音。
**不许为此写死豁免**;正确做法是让这一类**可区分**(结果里带上「对方这一局的金额构成」,让人一眼看出是促销赠额而不是普通派彩),并在 T07 落地后自然消失。

## 3. 范围 + 明确不做

**范围**

1. `src/lib/providerReconcile.ts`(新,**供应商无关**,参数化 `provider`):输入 = 某日我方 `ProviderTransaction` 按局聚合 + 同日 `ProviderBetOrder`;输出四类,**逐类可枚举出是哪几局**:
   - `matched`:两边都有且金额相等;
   - `theirsOnly`(**对方有我方没有** → 🔴 我方可能漏记了一笔钱);
   - `oursOnly`(我方有对方没有 → 🟡 对方漏记或归日不同);
   - `amountDiff`(两边都有但金额不等 → 🔴)。
   **判定层要无 IO、可单测**(IO 那半单独一层);金额一律 BigInt。
2. 结果写当日 `ProviderDailyStatement(provider, settleDate)` 的 `diffFlag` 与 `raw`(证据链:每一类的局号清单 + 金额)。**`diffFlag` 的取值用既有枚举**(`CLEAN` / `DIFF` / `UNRESOLVABLE` / 「从未拉到对方单」那一档),不新增。
   ⚠️ **「从未拉到对方单」不许落 `CLEAN`** —— schema 注释已写明理由:绿灯骗人比红灯误报糟得多。
3. 归日口径**必须与 T12 落库时用的同一把尺子**(对方 `SettleDate`,GMT+0,P-11)。**不许自己再算一次日界** —— 差 8 小时会让每天首尾两批注单永远对不上,而金额侧完全正常、没有任何报错(2026-08-07 撞过同形)。
4. 降级/告警:勾对结果有 🔴 类 → 接到已有的服务状况页(照 T12 那条 `elitehubz-betdata-pull` 的判据形状);**「正常的不许黄」**。
5. 触发:并进 T12 那条每日任务之后跑(拉完就对),**不新开调度任务**(新开一条只是多一个会被漏跑的东西)。
6. E2E `scripts/e2e-elitehubz-reconcile.ts`(新):**mock 对方 Bet Data**(照 `scripts/e2e-cryptogame-settlement.ts:39` 的 `http.createServer`),构造四类各一;进回归聚合器。

**明确不做**
- 不做日汇总与结算页 UI、不做月度/分摊/争议(T14);
- 不改 T12 的拉取与冻结逻辑(真发现它错了**先报回来**);
- 不碰任何 `wallet.ts`、不碰块 A;
- 不改 schema(`ProviderDailyStatement` 的 `diffFlag` / `raw` / `ours*` 列都已在 —— 取证 `awk '/^model ProviderDailyStatement \{/,/^\}/' prisma/schema.prisma`);
- **不给 cryptogame 接线**(勾对层做成供应商无关是为了将来,但本单只接 EliteHubz 一家;给 cg 接线要单独评估它既有的那套 `cryptogameSettlement` 会不会重复)。

## 4. 完成判据

**每条独立断言。**

- [ ] 四类各一条:两边全等 → `CLEAN` · 对方多一局 → `DIFF` 且 `raw` 里点得出是哪一局 · 我方多一局 → `DIFF` · 金额不等 → `DIFF` 且两边金额都在 `raw` 里
- [ ] **交易号拼接**:构造一局,断言我方 `txRef`(拼过的)与对方 `betTxnId`(原始)**能对上** —— 直接等值比会红的那种构造
- [ ] **归日**:构造一局落在 GMT+0 日界附近,断言两边归到同一天(**不许各算各的**)
- [ ] 「从未拉到对方单」的那一天 → **不落 `CLEAN`**
- [ ] 降级判据两向:有 🔴 → 黄/红且文案说得出是哪一类;全对 → **不黄**
- [ ] 纯判定层**无 IO、无 `server-only`**(带它的话测试文件 import 会整个中止、覆盖为零而汇总看不出来)
- [ ] 新 E2E 进回归聚合器 `scripts/test-rewards.mjs`
- [ ] 每条守卫**当场证伪**,回报写「拆了什么、红在哪条」
- [ ] `npm run typecheck && npm test` 绿、`npm run docs:check` 绿,**贴退出码**
- [ ] `docs/CHANGELOG.md` + `docs/flows.md`(勾对是新的业务流程)

**本单无渲染层产出,不需要浏览器实机**(结算页 UI 在 T14)。

## 5. 文件触碰面

`src/lib/providerReconcile.ts`(新)+ 它的 IO 层(新)· `src/lib/elitehubzOrders.ts` 或 `scheduler.ts` 一处调用点 · `src/lib/cronDegraded.ts`(判据)· `scripts/e2e-elitehubz-reconcile.ts`(新)· `scripts/test-rewards.mjs` · `test/` · `docs/CHANGELOG.md` · `docs/flows.md`。
**不碰** `prisma/` · 任何 `wallet.ts` · `cryptogameSettlement.ts` · 页面。
⚠️ 与 T06 无交集(它只碰 EliteHubz 钱包与路由),**可并行**。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己动过的路径,**禁 `-A` / `.`**;验证与证伪在独立 worktree,主树里别人的在途文件一个不动、含 `git stash`;不碰 schema;收尾判据红了先查是不是自己造成的。
必含两条(协议 §3):① 要写的两份 `docs/*.md` **开工前逐份 `git status` 查**,在途的不碰、退回收口单;② `git commit` 之前 `git diff --cached --stat`。见 `MERGE_HEAD` / `UU` 先报回来(L-18)。
敏感目录:`src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(金额 BigInt、禁浮点)· `.claude/rules/multi-tenant-isolation.md`(**新加的集合查询会被 `tenantScopeGuard` 扫到**;对账按供应商侧全局键取数是**合法的跨租户**,要进 `crossTenantSweeps.ts` 并写清理由,**不许写「同上」**)。
E2E 改 `betting_test` 的供应商接入行**必须经 `scripts/providerIntegrationFixture.ts`**(2026-09-06 起带占用标记,`d767496`)。
证伪恢复只用**字节级备份**,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**。条款 = 本单第 4 节。
