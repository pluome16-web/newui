# task-03 · 三家取值换源 + 杀两个凭据兜底 + 修演示厅总闸

## 1. 背景

见 task-01 §1。task-02 已造好唯一的读写模块 `src/lib/providerIntegration.ts`。
**你这一单把三家适配器的取值从 `process.env` 换成它**,并杀掉两个会开在钱上的兜底。

**本单是整个战役里最危险的一单** —— 两个兜底都会让「模拟器在真实站点上往真账本记账」:

- 🔴 **接口地址兜底**:`src/integrations/pragmaticPlay.ts:20` 现在写的是
  `process.env.PP_API_URL || \`${APP_URL}/api/mock-pp\`` —— **取不到就打到本站内置模拟器**,
  而那套模拟器会自己给自己结算并**写进真实账本**。凭据搬进后台后库里为空就会走到它。
- 🔴 **开发兜底密钥**:`src/integrations/pp/signing.ts:22` 的
  `DEV_FALLBACK_SECRET = 'mock-pp-secret-key'` 是**提交进源码的公开值**,
  `secretKey()` 在非生产环境取不到 env 时返回它 —— 拿着它任何人都能伪造派彩回调刷余额。

还有一个 PRD 没发现、由指挥官核实出来的洞(**裁决 D-01,必须本单一起修**):

- 🔴 **演示厅的总闸认的是那个 env 键本身。** `src/lib/ppDemoSpec.ts` 的 `ppDemoServerGate`
  第二条写着 `if (env.PP_API_URL) return 'realProvider'`(意思是「已接真供应商就禁止开演示厅」)。
  凭据搬进后台之后 `PP_API_URL` 恒为空 → **这道闸永远认为「没接真供应商」→
  在已接真 PP 的服务器上,演示厅仍然开得起来**。
  PRD §3.2 恰好写着「模拟器能不能用只由演示厅那两道闸决定」,而其中一道正是靠这个 env 站着的。
  取证:`sed -n '45,66p' src/lib/ppDemoSpec.ts`

必读:PRD §3.2 · `.claude/rules/change-discipline.md`(尤其「③ 改动前画血缘」)。

## 1.5 ⚠️ task-02 交付后的硬前提(2026-09-04 指挥官核实,裁决 D-07)

派单原文写「三家现有取值函数全是同步的,所以换源是安全的」——**只对了一半**。
task-02 的同步取值(`providerConfigValue` / `providerConfigured`)读的是**进程内快照**;
进程刚起时没有快照,它们按 fail-closed 返回空串 / false。
取证:`sed -n '297,309p' src/lib/providerIntegration.ts`(`peek(provider)` 为 null 即返回空)。

**所以:每个异步入口(路由 handler / 适配器的 async 函数)在调同步取值之前,
必须先 `await ensureProviderIntegration(provider)`**;否则进程起来后的**第一笔回调会被拒一次**,
而且只在重启后出现一次、之后全对 —— 最难查的那种。三家的钱包路由与启动函数都是 async,
加一行就够。**签名函数本身仍保持同步**,不改签名。

## 2. 范围 + 明确不做

**范围**
- `src/integrations/pragmaticPlay.ts` · `pp/signing.ts` · `cryptogame/signing.ts` ·
  `elitehubz/client.ts`:取值换源,**签名算法一个字不改**
- 杀两个兜底(见上)
- `src/lib/ppDemoSpec.ts`:`realProvider` 那条判据改成读**后台配置里 PP 的接口地址已配齐**
  (经 task-02 的取值层),不读 env
- **数同类**:列一遍还有谁把这三家的 env 键当信号用(见第 4 节)

**明确不做**
- 不动演示厅那两道闸的**语义**(战役非目标)—— 只修它读错了地方
- 不动 `isGameAvailable`(task-04)· 不动 `scheduler.ts`(task-05)
- 不改三家的签名算法、不改回调验签口径
- 不动 `ELITEHUBZ_DEMO` 的试玩通道行为(那是 task-07 的事,本单只换取值来源)

## 3. 交付物

改动上述 5 个文件 + 一份**数同类清单**写进回复(不必落文件):
「还有哪些地方把这三家的 env 键当信号用」。

已知的检索起点(**你要跑一遍并把结果列全,别只信这几个**):
```
grep -rn "PP_API_URL\|PP_SECRET_KEY\|PP_HASH_ALGO\|CRYPTOGAME_\|ELITEHUBZ_" src/ scripts/ test/
```
已知会命中的两处非适配器消费方:`src/lib/ppDemoSpec.ts`(本单修)·
`src/lib/deploymentConfig.ts`(**归属档改动归 task-12,本单不碰这个文件**)。

## 4. 完成判据(= 验收考纲)

- [ ] 三家适配器里 `process.env` 对**凭据键**零命中(扫 `src/integrations/`)
- [ ] `pragmaticPlay.ts` 的接口地址取值:**取不到直接抛**,没有 `||`,抛的是人话
- [ ] `DEV_FALLBACK_SECRET` 常量与它的回落分支**已删除**;`secretKey()` 一律 fail-closed
      (不再按 `NODE_ENV` 分档)
- [ ] `ppDemoSpec.ts` 的函数体里 **grep 不到 `PP_API_URL`**;判据改成经 task-02 取值层判
      「PP 的接口地址已配齐」
- [ ] **证伪**:把后台 PP 配置清空 → 启动**报错**,而**不是**打到 `/api/mock-pp`;
      同一次操作后 `JournalEntry` **零新增**(证明没打到模拟器)。把这次证伪的命令与结果贴进回复
- [ ] **证伪**:在「后台已配 PP 接口地址」的状态下,演示厅总闸返回 `realProvider`(即禁止开演示厅)
- [ ] **(D-07)** 三家每个异步入口(钱包路由 · 启动 · 目录同步)在同步取值之前都 `await ensureProviderIntegration(p)`;
      **逐入口各一条守卫**;证伪:去掉其中一处 → 红
- [ ] 三家的签名回归向量仍然全绿(`test/elitehubz.test.ts` 顶部那组 · cg 与 pp 各自的)
- [ ] 数同类清单已列全并逐条给出处置(改 / 归别的单 / 不用改 + 理由)
- [ ] `npm run typecheck && npm test` 绿

⚠️ **本单会让本地跑不起来一些东西**,这是预期内的:杀掉两个兜底之后,本地要玩演示厅
必须先在后台填一个任意密钥。三个 E2E 脚本的适配由 **task-10** 负责,**你不要为了修红
给配置层加 env 回退** —— 那正好把双源带回来。本单跑 `npm test` 时如果三个 cryptogame/nonce
E2E 相关的**源码守卫**红了,在回复里注明「留给 task-10」,不要自己回退。

## 5. 文件触碰面

`src/integrations/pragmaticPlay.ts` · `src/integrations/pp/signing.ts` ·
`src/integrations/cryptogame/signing.ts` · `src/integrations/elitehubz/client.ts` ·
`src/lib/ppDemoSpec.ts` · 对应 `test/` 文件

**可与本单并行**:task-04(`games.ts`/`providerGames.ts`)· task-05(`scheduler.ts`)·
task-06(`src/app/platform/**` + `permissions.ts`)—— 三者与本单触碰面不相交。
**不可并行**:task-07(它也要改 `ppDemoSpec.ts` 与 `elitehubz/client.ts`,必须等本单合完)。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**在途那条线(玩家端搜索/游戏厅)的七个文件一律不碰**:`src/app/globals.css` ·
`src/components/aurora/TopBar.tsx` · `src/components/games/HallBrowser.tsx` ·
`src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`。
报「推没推」前先 `git fetch`;**合 master / 推远端要 PO 点头**。

**证伪纪律(本单要做至少两次证伪,踩过坑,照这条走)**
- 备份用 `cp`,**恢复那条命令里不许出现 `git`**(`git checkout <file>` 恢复的是上次提交,
  在长期未提交的工作区里是销毁性命令,本项目已栽过三次)
- **每次证伪各 `cp` 一份新的,用完即弃,不跨证伪复用** —— 备份的时间点必须正好是修改前那一刻
- **构建与证伪串行**,不要一边后台 `next build` 一边改文件(陈旧产物会冒充本次证据)

**本单涉及的敏感目录 rule(动手前读)**
- `src/lib/CLAUDE.md` · `src/integrations/` 相关约定
- `.claude/rules/money-and-ledger.md` —— 三把密钥都能动钱
- `.claude/rules/change-discipline.md` —— 「② 知识必须落到会红的东西上」「②′ 写完守卫立刻证伪」

**绝不**:把密钥写进代码、种子或提交;E2E/测试只能在 `betting_test`。

## 7. 验收方式

- **自验**:第 4 节逐条 + 两次证伪的命令与结果贴进回复
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节
- 本单**无须浏览器实机**(渲染层没有产出);但证伪那条「启动报错不打模拟器」建议顺手看一眼页面文案
