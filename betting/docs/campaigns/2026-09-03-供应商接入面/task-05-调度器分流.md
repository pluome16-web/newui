# task-05 · 调度器按出站分类表分流

## 1. 背景

见 task-01 §1。task-01 已在 `src/lib/providerIntegrationSpec.ts` 里定好 **出站分类表**
`OUTBOUND_CLASS`,task-02 已提供 `providerEnabled(provider)`。**你这一单只做一件事:
按那张表决定关闭时哪几条定时任务停、哪几条继续。**

**这一单最容易写错的地方是「一刀切」。** PRD v1 就写窄了:只写「目录同步 / 拨测停止」。
实际那家有 **6 条定时任务**,结算对账层还有多处出站。按 v1 字面执行会
**断掉日对账单**(财务口径,断了要人工补)和**孤儿扣款自愈**(玩家被扣的钱一直挂着没人退)。

正确判据一句话:
> **它结清的是已经发生的历史,还是在促成新的一局?** 前者继续,后者停。

⚠️ **归错的代价不对称**:把结清侧误判成玩法侧 = 断财务对账 + 玩家的钱没人退;
反过来只是多跑几次无用出站。**拿不准就归结清侧。**

## 2. 范围 + 明确不做

**范围**
- `src/lib/scheduler.ts`:每条相关 job 在跑之前查 `OUTBOUND_CLASS` + `providerEnabled`,
  玩法侧且已关闭 → skip;结清侧 → **无条件继续**
- 开关**开启**时触发一次目录同步(否则运营开了之后要等到明天才有游戏)
- **(2026-09-04 追加,裁决 D-07)调度器启动时调一次 `warmProviderIntegrations()`** ——
  task-02 的同步取值读的是进程内快照,刚起时为空即 fail-closed;不预热的话每条 job 第一轮都会被当成「未配置」跳过一次

**明确不做**
- **不在 `scheduler.ts` 里另写一份分类判定** —— 分类表在 task-01 的纯模块里,这里只查表
- 不动 job 本身的业务逻辑 · 不动 `src/integrations/`(task-03)· 不动 `games.ts`(task-04)
- 不新增拨测(那是 task-08)· 不动 `cronDegraded`(task-08)

## 3. 交付物

改 `src/lib/scheduler.ts`。已实查的 6 条相关 job(`grep -nE "key: '(cryptogame|elitehubz)" src/lib/scheduler.ts`):

`cryptogame-order-pull` · `elitehubz-catalog-sync` · `cryptogame-orphan-sweep` ·
`cryptogame-status-probe` · `cryptogame-game-sync` · `cryptogame-daily-statement`

**逐条按 task-01 定好的分类表接线,一条不漏。**
如果你读 job 函数体后认为 task-01 的某条归类错了,**不要自己改**——报给 PO 转指挥官裁决
(改分类表会同时影响 task-01 的单测与 task-11 的守卫)。

**skip 时不许静默。** 本项目有一条实撞的教训:周期任务刻意让局部失败不冒泡,
调度器只记「有没有抛」,于是服务状况页恒绿,对方接口挂一个月零信号。
所以 skip 要走 `CronOutcome` 里能被人看见的那一档(读 `src/lib/cronDegraded.ts` 的 `DEGRADED_OF` 表)。
⚠️ 但 **「因为运营主动关了这家而 skip」是正常状态,不是异常** ——
按异常标黄会让某一行**永远**黄着,而一页里只要有一行永远黄的,整页就没人看了。
正确做法:skip 记成「已跳过(供应商已关闭)」这种**中性**状态,不是 degraded。

## 4. 完成判据(= 验收考纲)

- [ ] 6 条 job **逐条**接线;`scheduler.ts` 里**没有第二份分类字面量**(只查 task-01 那张表)
- [ ] 单测/守卫:**每条 job 各一条断言**它归哪侧、关闭时跑不跑
      (合并成「至少有一条会 skip」的话,删掉其中一条照样绿)
- [ ] **证伪**:把结清侧某条 job 误改成玩法侧,守卫必须红(命令与结果贴进回复)
- [ ] 关闭状态下 skip 的那几条**不标黄**(它是正常状态);
      `test/cronDegraded.test.ts` 的「正常的不许黄」那个方向仍绿
- [ ] 开关开启 → 触发一次目录同步(可用日志或一条断言证明)
- [ ] `npm run typecheck && npm test` 绿
- [ ] `docs/handover-deployment.md` 若因此多/少了一步人工动作,在回复里点名 —— 文档改动归 task-12

## 5. 文件触碰面

`src/lib/scheduler.ts` · 对应 `test/` 文件

**可与本单并行**:task-03 · task-04 · task-06。
**不可并行**:task-08(它也要改 `scheduler.ts`,必须等本单合完)。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**在途那条线的七个文件一律不碰**:`src/app/globals.css` · `src/components/aurora/TopBar.tsx` ·
`src/components/games/HallBrowser.tsx` · `src/components/ui/icons.tsx` ·
`test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`。
报「推没推」前先 `git fetch`;**合 master / 推远端要 PO 点头**。

**本单涉及的敏感目录 rule(动手前读)**
- `src/lib/CLAUDE.md`
- `.claude/rules/money-and-ledger.md` —— 孤儿扣款自愈与日对账单**断了就是资损/财务口径断档**
- `.claude/rules/multi-tenant-isolation.md` —— 定时任务是跨租户全局任务,
  加/改集合查询要看 `src/lib/crossTenantSweeps.ts` 登记表
- `.claude/rules/change-discipline.md` —— 「②⁷ 一条断言盖多个落点」:6 条 job 要写 6 条断言

**证伪纪律**:备份用 `cp`,恢复那条命令里**不许出现 `git`**;每次证伪各备份一份新的。

## 7. 验收方式

- **自验**:第 4 节逐条 + 证伪结果贴进回复
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节
- 本单**无须浏览器实机**
