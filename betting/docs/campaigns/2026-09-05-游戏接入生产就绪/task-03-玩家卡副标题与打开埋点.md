# task-03 · 玩家游戏卡不再写内部术语;「打开游戏」只在真的打开后才算一次

> 战役 `docs/campaigns/2026-09-05-游戏接入生产就绪/plan.md` 的 T03(块 D3,盘点 #12 + #13)。不依赖 PRD,PO 批 plan 即可派。

## 1. 背景

盘点 `docs/inventory/audit-2026-09-03-三方游戏.md`:
- **#12**:玩家游戏卡副标题写着「第三方 · 无缝钱包」—— 内部术语给玩家看,226 张卡全是;
- **#13**:「打开游戏」埋点在启动**之前**发,启动失败也算一次,失败本身没有事件 —— 25 次「打开」里有多少是红字失败无从知道。

派单前取证(两处都**未修**):
- `grep -n "无缝钱包" src/components/lobby/GameTile.tsx` → 73 行 `{sub ?? (g.kind === 'provider' ? '第三方 · 无缝钱包' : g.description)}`;
- `grep -n "gameLaunched\|launchProviderGame({" "src/app/games/launch/[code]/page.tsx"` → 51 行埋点、55 行启动,**埋点在前**;
- 卡片数据里有厂牌:`grep -n "provider\|vendor" src/components/lobby/LobbySections.tsx` → `LobbyGame.provider`(21 行);目录表有 `vendorCode/vendorName`(`awk '/^model ProviderGame \{/,/^\}/' prisma/schema.prisma | grep vendor`);读侧 `src/lib/providerGames.ts:155-156` 已把 `vendorName` 读出来 —— **执行时取证 `LobbyGame` 是否已带 `vendorName`**,没带就从服务端组装处补(`grep -rn "kind: 'provider'" src/lib/*.ts src/app/*.tsx` 找组装点);
- 厂牌显示名注册表:`src/app/games/providers.ts:122 providerLabel(key)`(聚合商级:cryptogame / elitehubz);EH 下面的真实厂牌是 `vendorName`(JILI / Pragmatic Play …);
- 事件注册表:`src/lib/analyticsSpec.ts:169 'game.launched': '打开游戏'`,`analyticsEvents.ts:250 gameLaunched(...)`;**事件类型总数被 `docFacts` 数着**(`src/lib/docFacts.ts:132-134`),加一种就要改文档里写了那个数的地方 —— `npm run docs:check` 会指出来。

## 2. 范围 + 明确不做

**范围**
1. 副标题口径:`vendorName ?? providerLabel(g.provider)`(EH 显示 JILI / Pragmatic Play,cg 显示 cryptogame 的展示名);空值兜底不许露出 key;`sub` 传入时仍优先 `sub`(首页楼层的 notes);
2. 埋点:`gameLaunched` 挪到 `launchProviderGame` **成功返回之后**;失败分支发新事件 `game.launch_failed`(payload:`game`、`kind`、`reason` 取错误消息的**类别**不取原文 —— 原文可能带对方地址);注册进 `analyticsSpec.ts` 的类型表与标签表,**不进任何触发源**(`neverTrigger`,照 `game.launched` 那一档);
3. 自研游戏的启动埋点若也在启动前(执行时 `grep -rn "gameLaunched" src/app`),**数同类一起改**;
4. 文档:`docFacts` 指到哪一份就改哪一份;`docs/CHANGELOG.md` 一条;`docs/knowledge-base-player.md` 若提到「第三方 · 无缝钱包」字样则删(`grep -n "无缝钱包" docs/knowledge-base-player.md`)。

**明确不做**
- 不改厂商厅入口(产品决定,`test/gameHall.test.ts`「厂商厅:目前全站零入口」钉着);
- 不改分类 / 楼层逻辑;
- 不做「失败原因分析报表」,只把事件落下(报表归行为数据模块)。

## 3. 交付物

- `src/components/lobby/GameTile.tsx`(副标题)· 组装 `LobbyGame` 的服务端文件(若需补 `vendorName`)
- `src/app/games/launch/[code]/page.tsx`(埋点位置 + 失败事件)· `src/lib/analyticsSpec.ts` · `src/lib/analyticsEvents.ts`
- `test/`:① 副标题守卫(`GameTile.tsx` 不含「无缝钱包」,且含 `vendorName`)② 埋点次序守卫(`regionFrom` 切 `launchProviderGame(` 到 `catch` 之间必须**没有** `gameLaunched`,`catch` 块内必须有 `gameLaunchFailed`)③ 事件注册表单测(新类型在类型表、标签表、`neverTrigger` 三处都在,逐处断言)
- 文档:事件类型数落点 · `docs/CHANGELOG.md`

## 4. 完成判据

- [ ] `grep -c "无缝钱包" src/components/lobby/GameTile.tsx` → 0;`grep -c "无缝钱包" src/ -r` 只剩注释或退役登记(执行时列出每一处并说明);
- [ ] 副标题守卫 + 埋点次序守卫 + 注册表单测各自证伪过一次(回报里写「拆了什么、红在哪条」);
- [ ] `npm run docs:check` 绿(事件类型数已同步);
- [ ] **浏览器实机(必须)**:`betting_test` 实例玩家大厅桌面 + 移动端各一张截图,EH 卡副标题显示厂牌名;昼夜各看一眼;
- [ ] 启动失败一次(把某款游戏的 `externalCode` 改成不存在的,或断开对方地址),`AnalyticsEvent` 表多一条 `game.launch_failed`、**没有** `game.launched`;成功一次则相反(两条分开验);
- [ ] `npm run typecheck && npm test` 绿。

## 5. 文件触碰面

`src/components/lobby/GameTile.tsx` · `LobbyGame` 组装处(服务端,执行时取证)· `src/app/games/launch/[code]/page.tsx` · `src/lib/analyticsSpec.ts` · `src/lib/analyticsEvents.ts` · `test/` · 文档事件数落点 · `docs/CHANGELOG.md`。
**不碰** `src/integrations/**`、`prisma/`、`HallBrowser.tsx`。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己的路径,禁 `-A`/`.`;证伪在独立 worktree,不动别人在途文件、不 `stash`;不碰 schema;收尾红了先查是不是自己造成的。
必含两条(协议 §3):① 要写的 `docs/*.md` **开工前 `git status` 查**,在途的不碰、退回收口单;② **`git commit` 前 `git diff --cached --stat`**。
玩家端规范(`.claude/rules/frontend-aurora.md`):不写裸色值;副标题一行 `min-w-0 truncate`;`data-mode="light"` 下看。
首渲染不许取 `Date.now()` 之类(`test/hydrationSafety.test.ts` 钉着)。证伪恢复只用字节级备份,命令里不许出现 `git`。

## 7. 验收方式

指挥官核实(对着提交);第 4 节两条「浏览器实机」单独标出,回报附截图。条款 = 本单第 4 节。
