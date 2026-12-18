# task-02 · 三方游戏里余额不足那一刻,玩家要有一条路去充值(退全屏 + 弹充值)

> 战役 `docs/campaigns/2026-09-05-游戏接入生产就绪/plan.md` 的 T02(块 D2)。**派出前置:PO 答 Q8(推荐 A,本单按 A 写)。**
> 本单不依赖 PRD。**必须在块 A 的 T06 之前合入**(同碰三家 `wallet.ts`)。

## 1. 背景

自研游戏页与六合彩投注页在余额不足时**弹充值弹窗**(全站唯一的弹窗例外,`test/inGameTopup.test.ts` 钉着,理由:玩家正在局里,跳走等于丢这一局)。
三方游戏(cryptogame / EliteHubz)走 iframe,画面里的「余额不足」由游戏自己画,我方页面**收不到任何信号**。

**现状不是零入口,而是「页面级有、画面内与全屏态没有」**(派单前取证):
- `grep -n "GameWallet" "src/app/games/launch/[code]/page.tsx"` → 114 行 `right={<GameWallet fullscreenTargetId="game-stage" />}`;
- `grep -n "openWallet" src/components/games/GameWallet.tsx` → 65 行 `onClick={() => openWallet('deposit')}`;
- `git log --format='%h %ad' --date=short -S"GameWallet" -- "src/app/games/launch/[code]/page.tsx" | tail -1` → `d63644c 2026-07-30`(头部充值按钮自那天起就在);
- `GameWallet.tsx:12` 注释:「三方游戏页额外轮询」—— 它**已经在轮询** `/api/wallet`。
- 全屏由 `fullscreenTargetId` 指向 `#game-stage`(iframe 容器),**全屏后头部不可见** → 那一刻确实零入口。
- 钱包侧被拒的那一笔就是最准的信号:`grep -n "INSUFFICIENT" src/integrations/elitehubz/wallet.ts` → 41 行 `INSUFFICIENT = 301`、271 行 `throw new EhWalletError(EhCode.INSUFFICIENT, 'insufficient_fund', …)`;cryptogame 对应 `grep -n "INSUFFICIENT\|insufficient" src/integrations/cryptogame/wallet.ts`(执行时取证)。

roadmap 那行(「三方游戏(cryptogame)· 游戏内『去充值』跳转 · S · 🔴」)写的方案是「对方 launch 加可选参数」——
cg 已提未答,EH 文档 `/start` 只有 `BackUrl`(`src/integrations/elitehubz/client.ts:148`),没有充值地址参数。本单按 **Q8=A 我方侧**做,不等对方。

## 2. 范围 + 明确不做

**范围**
1. 纯层 `src/lib/lowBalanceSignalSpec.ts`(无 IO):信号形状 `{tenantId,userId,provider,at}`,新鲜度判定(≤ 60 秒算「刚刚」),同一玩家 60 秒内只算一次;单测。
2. IO 层 `src/lib/lowBalanceSignal.ts`:写(三家钱包 deduct 在**判定余额不足并抛错之前**落一条,用 `SystemState` 或进程内 Map —— **选进程内 + `SystemState` 双写**中的一种,写明理由;多实例部署下只有落库才跨实例)· 读(`/api/wallet` 响应加一个 `lowBalanceAt` 字段,**只对本人本租户**);
3. `GameWallet.tsx`:轮询到 `lowBalanceAt` 比上次新 → `document.exitFullscreen()`(若在全屏)→ `openWallet('deposit')`;同一信号只弹一次;弹窗关闭后不再弹直到下一条新信号;
4. 三家钱包各**一行**:EliteHubz `wallet.ts:271` 之前、cryptogame 对应处;**PP 已退役,没有第三家**(`ls src/integrations/` 执行时取证);
5. `test/inGameTopup.test.ts` 加第三处:三方启动页的 `GameWallet` 必须保留弹窗调用(不许改成跳页);
6. 守卫:两家钱包的「余额不足」分支**各钉一条**「落了信号」(纪律 ②⁷:不许 `some` 合并);
7. `docs/roadmap.md` 那一行移出(做完的事不留在计划源),`docs/CHANGELOG.md` 一条,`docs/knowledge-base-player.md` 若有「三方游戏余额不足怎么办」的口径则同步(执行时 `grep -n "余额不足" docs/knowledge-base-player.md`)。

**明确不做**
- 不动对方 launch 参数、不发函;
- 不改自研/六合彩那两处弹窗;
- 不做「余额不足自动充值」之类的资金动作 —— 本单只**打开入口**,一分钱不动;
- 负余额限玩(块 A 的 T08)拒下注时也该落同一条信号 —— **由 T08 调用本单的写函数**,本单只暴露函数,不做 T08 的判定。

## 3. 交付物

- `src/lib/lowBalanceSignalSpec.ts` · `src/lib/lowBalanceSignal.ts`(新)
- `src/components/games/GameWallet.tsx`(消费)
- `src/app/api/wallet/route.ts`(响应加字段;执行时先 `ls src/app/api/wallet/` 取证真实文件名)
- `src/integrations/elitehubz/wallet.ts` · `src/integrations/cryptogame/wallet.ts`(各一行)
- `test/lowBalanceSignalSpec.test.ts`(新)· `test/inGameTopup.test.ts`(加一处)· 两条接线守卫
- `docs/roadmap.md`(移出一行)· `docs/CHANGELOG.md`

## 4. 完成判据

- [ ] 纯层单测:60 秒内重复信号只算一次;61 秒后算新;跨玩家互不影响(三条分开);
- [ ] 接线守卫:EH `wallet.ts` 的 `INSUFFICIENT` 抛出前**紧邻**调用了写函数(用 `test/sliceAt.ts` 的 `regionFrom` 取段,锚点丢了要炸);cg 同形一条;
- [ ] `test/inGameTopup.test.ts` 第三处:`GameWallet.tsx` 含 `openWallet('deposit')` 且不含 `href="/wallet/deposit"`;
- [ ] `/api/wallet` 响应字段**只对本人**:换一个用户的会话看不到别人的 `lowBalanceAt`(接口层单测或 E2E 一条);
- [ ] **浏览器实机(必须)**:`betting_test` 实例,开一款 EH 目录游戏进启动页 → 进全屏 → 用 `scripts/e2e-elitehubz.ts` 的签名工具对该玩家发一笔超余额的 `deduct` → 页面在 ≤ 轮询周期内退出全屏并弹出充值弹窗;关闭弹窗后不再弹;截图两张(全屏中 / 弹窗出现)附回报;
- [ ] `npm run typecheck && npm test` 绿;`npm run docs:check` 绿。

## 5. 文件触碰面

`src/lib/lowBalanceSignal*.ts`(新)· `src/components/games/GameWallet.tsx` · `src/app/api/wallet/**` · `src/integrations/elitehubz/wallet.ts`(一行)· `src/integrations/cryptogame/wallet.ts`(一行)· `test/` · `docs/roadmap.md` · `docs/CHANGELOG.md`。
**不碰** `route.ts`(回调路由)、`prisma/`、`GamePlay.tsx` / `LotteryPlay.tsx`。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己的路径,禁 `-A`/`.`;证伪在独立 worktree,不动别人在途文件、不 `stash`;本单不碰 schema;收尾判据红了先查是不是自己造成的。
必含两条(协议 §3):① 要写的 `docs/*.md`(roadmap / CHANGELOG / knowledge-base-player)**开工前 `git status` 查**,在途的不碰、退回收口单;② **`git commit` 前 `git diff --cached --stat`**。
敏感目录:`src/lib/CLAUDE.md`(资金)—— 本单在钱包里只加一行「落信号」,**必须在幂等短路之后、抛错之前**,不许动记账;`.claude/rules/frontend-aurora.md`「弹窗只剩一个用途:游戏内余额不足」那条正是本单要扩的例外,别顺手「统一入口」。
玩家端规范:退全屏 + 弹窗都要在 `data-mode="light"` 下看一眼;弹窗用 `ui/Modal`(既有 `openWallet`)。
证伪恢复只用字节级备份,命令里不许出现 `git`。

## 7. 验收方式

指挥官核实(对着提交);第 4 节「浏览器实机」条款**单独标出**,回报必须附两张截图。条款 = 本单第 4 节。
