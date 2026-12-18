# task-16 · 停用一款游戏,不许拦住玩家赢的钱(盘点 #3)

> **单任务**(PO 2026-09-04 选 A)。「供应商接入面」战役已收口,本单是派生的独立执行单,做完直接报 PO。

## 1. 背景

运营在后台对一款**正有人在玩**的三方游戏点「停用」,那一局**玩家赢的钱进不来** ——
我方拒收,玩家余额一分不动,**而后台账目看起来完全正常**。对方拿到拒绝后重试或标坏账,
两边状态永久分叉。

这条是 `docs/inventory/audit-2026-09-03-三方游戏.md` **#3(🔴)**,2026-09-04 由
`scripts/e2e-elitehubz.ts` 场景⑤ **第一次以行为方式证实**(此前只有静态源码判断)。

**根因(指挥官已核实,取证附后)**:`resolveGame()` 要求 `game.enabled`,而它排在幂等锚
`findOwnTx()` **之前**。于是两件事同时成立:① 派彩被停用闸拦下;② **已受理的注重投也被拦下** ——
后者违反资金红线「拒绝性检查必须在幂等短路之后」。

```
grep -nE "resolveGame\(|findOwnTx\(" src/integrations/elitehubz/wallet.ts
  L83-84  resolveGame:!game.enabled → throw game_not_open
  ehDeduct   L177 resolveGame → L180 findOwnTx     ← 闸在锚之前
  ehWin      L277 resolveGame → L280 findOwnTx     ← 闸在锚之前(派彩!)
  ehComplete L362 resolveGame → L365 findOwnTx     ← 闸在锚之前(结算完成!)

grep -nE "resolveGame\(|findOwnTx\(" src/integrations/cryptogame/wallet.ts
  cgBet L182 findOwnTx → L188 resolveGame          ← 顺序已对
  cgWin L281 resolveGame → L283 findOwnTx          ← 闸在锚之前(派彩!)
```

**PP 不用改**:`src/integrations/pp/wallet.ts` 的 `walletWin`(L241)**不查游戏可玩性**,
只有 `walletAuth`(L98)与 `walletBet`(L139)查 —— 那正是本单要的形状。

## 2. 范围 + 明确不做

**范围(两个方向,都要做)**
1. **派彩 / 结算完成 / 冲正 / 退款路径不许查游戏停用状态。** 钱是玩家赢的,与「这款还上不上架」无关
   —— 与「派彩不查冻结」同一口径。落点:EliteHubz `ehWin` / `ehComplete`(如有冲正路径一并)· cryptogame `cgWin`。
2. **下注路径的拒绝性检查一律挪到幂等短路之后。** 落点:EliteHubz `ehDeduct`(cryptogame `cgBet` 已经是对的)。

**明确不做**
- 不动 `isGameAvailable` 本身、不动供应商开关语义(那是本战役 T04 的成果,与本单正交:
  **供应商开关**关闭时下注拒、派彩放行 —— 已经是对的;本单修的是**单款停用**这一条轴)
- 不实现任何被拒动词(退款能力是盘点 #1,另行排期)
- 不改 PP(它已经是对的)· 不改前端 · 不动 schema

## 3. 交付物

改 `src/integrations/elitehubz/wallet.ts` · `src/integrations/cryptogame/wallet.ts` + 守卫 + 翻面既有断言。

**守卫要扩(盘点 3.5 对 #3 的原始处置建议)**:
`test/betLimits.test.ts` 现有那条「三方钱包的上限校验在幂等短路之后」(L81,已由 task-14 泛化成
按登记表动态枚举)——**扩成「`findOwnTx` 之前只许参数校验与身份解析,不许任何业务性 throw」**,三家一起扫。

**必须翻面的既有断言**:`scripts/e2e-elitehubz.ts` 的场景⑤ 现在断言的是**今天的错误行为**,
脚本里写着翻面提示。修完**把它翻成正确断言**(停用后派彩仍到账、已受理的注重投仍回首次结果),
**不要回滚修复来迁就它**。

## 4. 完成判据

- [ ] EliteHubz:`ehWin` / `ehComplete` 不再经停用闸;`ehDeduct` 的停用闸挪到 `findOwnTx` **之后**
- [ ] cryptogame:`cgWin` 不再经停用闸
- [ ] **PP 未改**(`git diff --stat src/integrations/pp/` 为空)
- [ ] 守卫扩成「幂等短路之前不许业务性 throw」,**三家逐家断言**(不许 `some` 合并);
      **证伪**:把其中一家的某个业务检查挪回幂等锚之前 → 必须红并点名那一家
- [ ] `scripts/e2e-elitehubz.ts` 场景⑤ 已翻面并**跑绿**:停用后派彩到账、余额真的增加、账本借贷相抵;
      已受理的注重投仍回首次结果
- [ ] **新增一条同形 E2E 覆盖 cryptogame**(它也有这个毛病,修完要有行为证据 ——
      在 `scripts/e2e-cryptogame.ts` 里加,或新起一段,你判断)
- [ ] 只在 `betting_test`;夹具收尾挂在「跑完」上、异常出口也收
- [ ] `npm run typecheck && npm test` 退出码 0,`# tests` 只涨不掉
- [ ] `docs/CHANGELOG.md` 最上方独立成段;提交前跑 `npm run check:changelog`

## 5. 文件触碰面

`src/integrations/elitehubz/wallet.ts` · `src/integrations/cryptogame/wallet.ts` ·
`test/betLimits.test.ts` · `scripts/e2e-elitehubz.ts` · `scripts/e2e-cryptogame.ts`(如需)· `docs/CHANGELOG.md`

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**。
**在途不许碰**:玩家端搜索线七文件(`src/app/globals.css` · `TopBar.tsx` · `HallBrowser.tsx` ·
`ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`)· 归集线的
`src/lib/sweepVerify*.ts` 与 `src/app/api/internal/sweep/` · `docs/campaigns/2026-09-04-资金补验/`。
⚠️ **可能有另一条线在处置「PP 电子供应商下架/删除」** —— 若你发现 `src/integrations/pp/` 或
`src/app/api/mock-pp/` 有在途改动,**停下来报 PO**,不要与它同时改。
报「推没推」前先 `git fetch`;**合 master / 推远端只等 PO 点头(PO 已说:先别推)**。

**必读 rule**:`.claude/rules/money-and-ledger.md`(幂等表态 · 撞号先查归属 · 拒绝性检查在幂等短路之后)·
`.claude/rules/multi-tenant-isolation.md` · `.claude/rules/change-discipline.md`。

**证伪纪律**:`cp` 备份、恢复命令里不许出现 `git`、每次各备一份新的、
**破坏之后先 `grep -c` 确认落地再跑测试**、多步脚本任何一步失败都要阻断后续。

## 7. 验收方式

- **自验**:第 4 节逐条 + 证伪输出;**翻面后的场景⑤ 必须真跑绿并贴出余额与分录数字**
- **谁验**:PO;需要第三方时按 `docs/review-protocol.md` 另开验收会话
- 本单**无须浏览器实机**
