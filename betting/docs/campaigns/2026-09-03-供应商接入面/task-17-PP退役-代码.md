# task-17 · 退役「PP 电子」直连供应商(代码面)

> **单任务**(PO 2026-09-04 拍板「删除 PP 电子供应商,这个是模拟的」,选**大档:连适配器一起删干净**)。
> 战役已收口,本单是派生的独立执行单。**先做代码面;数据面与文档收口是 task-18。**

## 1. 背景

玩家大厅里有**两个 Pragmatic Play**:
- **「PP 电子」= 我方直连的那家,是内置模拟器**(自签自结、**往真账本记账**)—— **本单要删的就是它**
- **「Pragmatic Play」(EliteHubz 聚合商下的真厂牌,库里 759 款)—— 绝对不许碰**

盘点 `docs/inventory/audit-2026-09-03-三方游戏.md` #9 早已点名两者同屏;PO 现在拍板**整家退役**。

**取证(2026-09-04,生产库只读)**:`ProviderGame` pragmatic **8 款** · `TenantGame` 已上架 **1 款** ·
`ProviderTransaction` **20 笔**(BET 10 / WIN 10)· `ProviderGameToken` **13 枚** · 账本相关分录 **12 条**。
代码面 `grep -rl "PP_PROVIDER\|'pragmatic'" src/ scripts/ test/ prisma/` → **25 个文件**。

## 2. 范围 + 明确不做

**范围(仓库内的一切)**
- 适配器与钱包:`src/integrations/pragmaticPlay.ts` · `src/integrations/pp/{signing,wallet}.ts` ·
  `src/app/api/integrations/pp/wallet/[action]/route.ts`
- 模拟 RGS:`src/app/api/mock-pp/{game/start,round,state}/route.ts` · `src/components/MockPPGame.tsx` ·
  `src/app/play/pp/page.tsx`
- 演示厅(PP 那一半):`src/lib/ppDemoSpec.ts` 与 `src/lib/ppDemo.ts` 的 PP 部分
- 六张登记表移除 PP:`providerCapabilities.ts` · `providerRegistry.ts` · `providerIntegrationSpec.ts` ·
  `providerProbeSpec.ts` · `providerUnsupportedSpec.ts` · `test/providerLandings.ts`
- 常量 `PP_PROVIDER` 与 `ppCode`(`src/lib/providerGames.ts`)· 种子表(`prisma/seed.ts` 的 PP 8 款)
- 受影响的守卫与脚本:`test/provider*.test.ts` 一批 · `scripts/e2e-*.ts` 里引用 PP 的几支
- **`docs/integrations.md` 的《接一家新供应商要动哪几处》16 条清单**:删一家与加一家是同一张表,
  跑一遍它、把该改的改了(task-14 的总守卫会钉住清单↔守卫条目相等)
- **`src/lib/retiredMechanisms.ts` 登记**:名字要带**中文名**(「PP 电子」「直连 PP」「模拟 RGS」「演示厅」),
  否则只扫标识符 = 只扫了自己写的那一半

**明确不做**
- **绝不碰 EliteHubz 下的 Pragmatic Play 厂牌**(759 款,那是真的那家)
- **绝不删任何账本分录或 `ProviderTransaction` 历史**(资金红线)—— 数据面归 task-18,本单**一行库都不动**
- 不动在途文件(见第 6 节),尤其 **`src/app/globals.css`** —— 它顶部那块旧 Nova 令牌正是给
  `play/pp` 外壳与 `MockPPGame` 留的,PP 删了之后那块也能删,但**那个文件搜索线在途**:
  只在回复里点名「globals.css 的旧 Nova 令牌块现在可以删了」,留给 task-18 或后续

## 3. 三个必须先想清楚的坑(都已核实)

**坑① 演示厅那套现在同时住着 EliteHubz 的试玩通道。**
`src/lib/ppDemoSpec.ts` 里既有 `ppDemoServerGate` / `ppDemoState` / `PP_DEMO_SWITCH_KEY`,
**也有 task-07 并进来的** `ehDemoServerGate` / `ehDemoState` / `EH_DEMO_BLOCKED_TEXT` /
`EH_CHANNEL_LABEL` / `EH_DEMO_SWITCH_KEY`。
**删 PP 那一半不许碰 EH 那一半** —— EH 的试玩通道是活的能力(玩家页「试玩」胶囊、服务状况页通道行、
后台 EH 卡上的开关都读它)。文件名叫 `ppDemoSpec` 而里面住着两家,**改完考虑要不要改名**(改名要连
所有 import 一起改,你判断值不值)。

**坑② `retiredMechanisms` 的守卫会扫全仓所有被跟踪文件。**
登记之后,那些名字**不许再出现在活文档与代码里**。豁免只有 `docs/CHANGELOG.md` 与
`docs/prd/` `docs/inventory-` `docs/archive/` `docs/reviews/` 这些前缀(`test/retiredMechanisms.test.ts:34-50`)。
所以登记前先 `grep` 一遍还有谁在用这些中文名,该改的改。
**别登记粗粒度的词** —— 文件里已经写着教训:粗词会逼人把**活着的**东西改成「已退役」,那比不扫更糟。
特别当心「演示厅」这个词:**EliteHubz 的试玩通道不是演示厅,但用词接近**。

**坑③ 删一家会让 task-14 建的一整套守卫连锁反应。**
六张登记表 + 16 条清单 + 「每个 `*_PROVIDER` 至少一份 E2E 打到钱包路由」+ 「每家有拨测行」+
「每家在拒收登记表里」…… 删掉 `PP_PROVIDER` 常量之后,这些动态枚举的守卫会自动少查一家 —— **这是对的**。
但要确认:**没有哪条守卫的前置断言(「至少 N 家」)因此塌掉**。三家变两家,`>= 2` 还成立,`>= 3` 会红。
**逐条跑一遍,红的那条要判断是「前置断言该改」还是「真的漏了」。**

## 4. 完成判据

- [ ] `grep -rn "PP_PROVIDER\|'pragmatic'" src/ scripts/ test/ prisma/` 零命中(EliteHubz 的 `PRGM` / 厂牌名不算)
- [ ] `src/app/api/mock-pp/` 整个目录已删;`/play/pp` 页面与 `MockPPGame.tsx` 已删
- [ ] **EliteHubz 试玩通道完好**:`ehDemoServerGate` / `ehDemoState` / `EH_DEMO_SWITCH_KEY` 都在,
      `test/ehDemoChannel.test.ts` 全绿(**这条最重要,单独跑一遍贴结果**)
- [ ] 六张登记表已移除 PP;`test/providerOnboarding.test.ts`(清单↔守卫)绿
- [ ] `retiredMechanisms.ts` 已登记(**含中文名与 aliases**),`test/retiredMechanisms.test.ts` 绿
- [ ] 所有动态枚举守卫的**前置断言**逐条确认没塌(「至少 N 家」那类);改了哪条要说明理由
- [ ] `docs/integrations.md` 的 16 条清单已按「现在只有两家」更新
- [ ] **证伪**:把 EliteHubz 的试玩通道判定删掉 → `ehDemoChannel` 必须红(证明你删 PP 时没顺手削弱 EH)
- [ ] `npm run typecheck && npm test` 退出码 0;`# tests` 掉了多少要**逐条解释**(删一家必然掉一些,
      但**不许有测试文件在 import 阶段中止**)
- [ ] `npm run build` 绿(删页面/路由容易漏 import)
- [ ] `docs/CHANGELOG.md` 最上方独立成段;`npm run check:changelog` 绿

## 5. 文件触碰面

`src/integrations/{pragmaticPlay.ts,pp/**,providerRegistry.ts}` · `src/app/api/{integrations/pp/**,mock-pp/**}` ·
`src/app/play/pp/**` · `src/components/MockPPGame.tsx` · `src/lib/{ppDemoSpec,ppDemo,providerCapabilities,providerGames,providerIntegrationSpec,providerProbeSpec,providerUnsupportedSpec,retiredMechanisms,games,adminGameListSpec}.ts` ·
`prisma/seed.ts` · `test/provider*.test.ts` 一批 · `scripts/e2e-*.ts` 若干 · `docs/integrations.md` · `docs/CHANGELOG.md`

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**。
**在途不许碰**:`src/app/globals.css` · `src/components/aurora/TopBar.tsx` · `src/components/games/HallBrowser.tsx` ·
`src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json` ·
`.claude/rules/frontend-aurora.md` · `docs/design-system.md`(搜索线)· 归集线的 `src/lib/sweepVerify*.ts` 与
`src/app/api/internal/sweep/`。
⚠️ **`test/betLimits.test.ts` 与 `src/integrations/{elitehubz,cryptogame}/wallet.ts` 归 task-16** ——
本单开工前先 `git log --oneline -3` 确认 task-16 已合入;**没合入就停下来报 PO**。
**合 master / 推远端只等 PO 点头(PO 已说:先别推)**。

**必读 rule**:`.claude/rules/money-and-ledger.md` · `.claude/rules/change-discipline.md`
(尤其 **②ᶻ 删机制要 grep 它在运营文案里的中文名**、②ʸ 勘误留痕要带「勘误」二字)。

**证伪纪律**:`cp` 备份、恢复命令里不许出现 `git`、每次各备一份新的、
**破坏之后先 `grep -c` 确认落地再跑测试**、多步脚本任何一步失败都要阻断后续。

**绝不**:碰 `betting` 生产库(本单一行库都不动)· 删任何账本分录或流水历史。

## 7. 验收方式

- **自验**:第 4 节逐条;**「EliteHubz 试玩通道完好」那条必须单独跑并贴结果**
- **谁验**:PO;需要第三方时按 `docs/review-protocol.md` 另开验收会话
- 本单**无须浏览器实机**(但 `npm run build` 必须绿)
