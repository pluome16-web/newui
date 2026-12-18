# task-14 · 把每天对上的账做成日汇总,并让结算页认得第二家供应商

> 战役 plan 的 T14,依据已批 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` **§3.7 B3**(深度按 **Q5=A**:只抽日汇总 + 日级勾对,不抽月度/分摊/争议)。
> **前两步已在**:T12(`0fc66b5`)每天把对方注单拉回来并冻结;T13(`00b222f`)逐笔勾对并把结果写进当日对账单。本单做**汇总与呈现**。

## 1. 背景

数据齐了、也对过了,**而平台后台的「游戏方结算」页只认 cryptogame 一家** —— EliteHubz 每天算出来的勾对结果没有任何界面在显示。

取证:
- `grep -c "cryptogame" src/app/api/admin/provider-settlement/route.ts` → 接口直接 `import … from '@/lib/cryptogameSettlement'`(第 4 行);
- `grep -nE "^export (async )?function" src/lib/cryptogameSettlement.ts` → **27 个导出、1379 行,全部硬绑 cryptogame**;
- 三张表(`ProviderDailyStatement` / `ProviderSettlement` / `ProviderBetOrder`)**都已有 `provider` 列**,结构上本来就支持多家。

## 2. 范围 + 明确不做

**范围**

1. **抽通用层** `src/lib/providerSettlementCore.ts`(新):把 `cryptogameSettlement.ts` 里**与供应商无关**的那几件搬出来并参数化 `provider` 与归日时区 —— 归日 · 分桶 · 日聚合 · 日单扫描(`settleDateOf` / `bucketDayRows` / `aggregateDay` / `sweepDailyStatements` 那一族)。
   ⚠️ **只搬不改行为**。判据很硬:**`scripts/e2e-cryptogame-settlement.ts` 必须原样绿** —— 它是这次重构唯一的安全网。
2. **cryptogame 改成薄壳**:仍导出原来那些名字(调用方不动),内部转调通用层并传自己的时区与 provider。
3. **EliteHubz 复用出日汇总**:用 T13 已经写进 `ProviderDailyStatement` 的勾对结果 + 我方当日账本聚合,产出日单视图。
   **归日必须与 T12/T13 同一把尺子**(对方 `SettleDate`,GMT+0,P-11)—— cryptogame 用的是 UTC+8,**两家不同,这正是参数化的理由**;写死任何一个都会让另一家每天首尾两批注单错日,而金额侧完全正常、一句报错都没有。
4. **结算页加供应商切换**:`/platform/provider-settlement` 顶部一个供应商选择;EliteHubz 那一档**只有日单与勾对结果,没有月单**(Q5=A:对方有没有月单接口未知,去函问题 29 未答)。**「本家没有月单」要写出来**,不许把空的月度区域直接显示成 0 —— 那是绿灯骗人。
5. **裁决 D-38 的落点**:加一档「**陈年未对上**」——「我方有对方没有」且**超出勾对回看窗口**(T13 现定 3 天)仍未对上的局。
   理由:窗口内是常态(对方还没结清,T13 已判定不上告警面);**超出窗口就再也不可能是「在途」**,那是我方有真金、对方不认账,属于争议项,不能悄悄沉底。
6. 分成率作 EliteHubz 卡上的配置字段(`revShareBp`);**未配 = 不算应付,只显示 GGR**(去函问题 29 未答,不许拿一个猜的费率算钱)。

**明确不做**
- **不抽月度 / 分摊 / 争议那一套**(Q5=A);cryptogame 那三块原样保留在它自己的文件里;
- 不碰 T12 的拉取、不碰 T13 的勾对判定(发现它们错了**先报回来**);
- 不做悬单报表(T09,与本单碰同一页,**它等本单**);
- 不碰任何 `wallet.ts`(T22 在动)· 不碰 `prisma/`。

## 3. 交付物

- `src/lib/providerSettlementCore.ts`(新)· `src/lib/cryptogameSettlement.ts`(改薄壳)· EliteHubz 日汇总
- `src/app/platform/provider-settlement/**` + `src/app/api/admin/provider-settlement/**`(供应商切换 + 陈年未对上)
- `PROVIDER_FIELDS.elitehubz` 加 `revShareBp`(**同批要有读它的代码**,否则是假配置面)
- `test/` · `docs/CHANGELOG.md` · `docs/flows.md` · `docs/product-architecture.md` · `docs/features.gen.py`

## 4. 完成判据

- [ ] **`scripts/e2e-cryptogame-settlement.ts` 原样绿** —— 这是重构的安全网,**先跑通它再往下做**
- [ ] cryptogame 的日单数字**改前改后逐字段相同**(同一份夹具,重构前后各跑一次对比)
- [ ] EliteHubz 日汇总出得来,且**归日用对方 `SettleDate`**:构造一局落在 GMT+0 与 UTC+8 分属两天的时刻,断言 EH 归到对方那天、cryptogame 仍归 UTC+8 那天。**两家各一条,分开**
- [ ] **「本家没有月单」显示成一句话**,不是显示成 0(一条断言 + 实机看一眼)
- [ ] **陈年未对上**:构造一局超出回看窗口仍是 `oursOnly` → 出现在那一档;窗口内的**不出现**。两条分开
- [ ] `revShareBp` 未配 → **不算应付、只显示 GGR**;配了 → 算得出。两条分开
- [ ] 🖥 **浏览器实机(必须)**:结算页切到 EliteHubz(日单 + 勾对 + 陈年未对上)· 切回 cryptogame(月度那套仍在)。**两张截图**;后台按 `.claude/rules/admin-design.md`(每列写 `width` 且取自档位常量、`scroll.x` = 列宽之和、空态不许裸「暂无数据」)
- [ ] 每条守卫**当场证伪**
- [ ] `npm run typecheck && npm test` 绿、`docs:check` 绿,**贴退出码**。⚠️ typecheck 前先 `rm -rf .next`(L-23)

## 5. 文件触碰面

`src/lib/providerSettlementCore.ts`(新)· `src/lib/cryptogameSettlement.ts` · `src/lib/providerIntegrationSpec.ts`(只加 `revShareBp` 一项)· `src/app/platform/provider-settlement/**` · `src/app/api/admin/provider-settlement/**` · `scripts/`(可能)· `test/` · 四份 docs。
**不碰** `prisma/` · 任何 `wallet.ts` · `elitehubzOrders.ts` · `providerReconcile.ts` · `providerTxnNet.ts`。
⚠️ **T09(悬单)与本单碰同一页,已排成串行,本单先做。**

## 6. 规矩摘要

并行会话四条:只 `git add` 自己的路径,**禁 `-A` / `.`**;证伪在独立 worktree,不动别人在途文件、含 `git stash`;**不碰 schema**;收尾红了先查是不是自己造成的。
必含两条(协议 §3):① 四份 `docs/*.md` **开工前逐份 `git status` 查**,在途的不碰、退回收口单;② `git commit` 前 `git diff --cached --stat`。见 `MERGE_HEAD` / `UU` 先报回来(L-18)。
敏感目录必读:`src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(BigInt、禁浮点)· **`.claude/rules/admin-design.md`**(后台页动手前必看;⚠️ 注意它里面那条勘误:**不刻意隐藏列,放不下就给横滚**,以及「同屏等宽是结果不是要求」)· `.claude/rules/multi-tenant-isolation.md`(结算是**平台↔游戏方**的商务数据,只放行 `isPlatform`,租户超管不许看)。
**重构纪律**:整段搬运的代码,里面写死的数字 / 上限 / 日期要**重新问一遍「规模翻十倍它还对吗」**(纪律「搬运 = 未审视」)。
证伪恢复只用**字节级备份**,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**;第 4 节那条浏览器实机**单独标出**,回报必须附两张截图。
