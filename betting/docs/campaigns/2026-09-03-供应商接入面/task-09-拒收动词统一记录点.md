# task-09 · 【大档】拒收动词统一记录点(盘点 #5)

## 1. 背景

本战役是「游戏供应商接入面」(见 task-01 §1)。**你这一单是 PO 拍板的大档新增项**,
来自 `docs/inventory/audit-2026-09-03-三方游戏.md` 的 **#5(🟠)**:

> EliteHubz 承诺的「未实现动词收到即拒 **+ 告警**」,那个「告警」**只是一行 `console.log`** ——
> 不进 `opsAlert`、不进 `SystemState`、任何页面都不显示。
> 对方开始用 `Adjust` / `Reserve` / `PromoWin` / `refund` 那天,**零信号**,直到玩家投诉;
> 而 Fly 上日志不留。
> 取证:`src/app/api/integrations/elitehubz/wallet/[action]/route.ts:23-28,106-111`
> (`REJECTED_ACTIONS = new Set(['refund','refreshtoken','promowin','wallet','reopenround'])`,
> 拒的时候只 `console.log`)· `grep -i alert` 在 EliteHubz 路由与钱包**零命中**

这与本项目已登记的一条教训同形:`promoSweepExecutor.failed` 的**字段注释原文**就写着
「>0 = 有人该拿没拿到,且不会自动补 —— 必须有人看」,而没有任何东西在看。
**知识写在注释里等于没写。**

⚠️ **本单必须排在 task-08 之后**(都要改 `serviceHealth.ts`)。

## 2. 范围 + 明确不做

**范围**
- 新建 `src/lib/providerUnsupported.ts`:`recordUnsupported(provider, action, type)`,
  写 `SystemState` 计数
- 三家 wallet 路由的**所有**「未实现 / 拒收」分支统一经它,**不许再有裸 `console.log`**
- 服务状况页黄灯 + `opsAlert.fireAlert`
- 守卫:拒绝分支必须经这个记录点

**明确不做**
- **不实现任何被拒的动词**(退款 / 预留 / PromoWin / 批量回调都仍然拒)——
  那是盘点 #1,另行排期,不在本战役
- 不改拒绝返回的错误码(对方码表)· 不动拨测(task-08)· 不动演示通道(task-07)

## 3. 交付物

新建 `src/lib/providerUnsupported.ts` · 改三家 wallet 路由 · 改 `src/lib/serviceHealth.ts` + 对应 `test/`。

**三家的拒收面要先数一遍再动手**(不要只改 EliteHubz 一家):
```
grep -rn "UNSUPPORTED\|not_supported\|REJECTED_ACTIONS\|906" src/app/api/integrations/ src/integrations/
```
把数出来的清单写进回复,逐处标「已接线 / 不需要接(理由)」。

**告警节流要想清楚**:对方如果开始批量打某个未实现动词,不节流的话会把告警通道刷爆。
用 `opsAlert` 现成的节流,**不自己写第二套**。

**黄灯的规矩**(本项目实撞过,别复发):
- **「正常的不许黄」和「该黄的要黄」一样重要**。计数为 0 是常态,**不许因此常亮**;
  只有「近 N 小时内真的收到过未实现动词」才黄
- 标签文案跟着「这一档在这张表里是什么意思」走,**不跟着枚举值走**;
  标签要与说明列用同一个词

## 4. 完成判据(= 验收考纲)

- [ ] 三家 wallet 路由的拒收分支**逐处**经 `recordUnsupported`;
      `grep` 确认这些分支里**零裸 `console.log`**
- [ ] 守卫**按落点逐条钉**(三家各一条),**不许写成「至少有一处调了它」** ——
      合并的话删掉其中一家照样绿
- [ ] **证伪**:把其中一家的接线拆掉,守卫必须红(命令与结果贴进回复)
- [ ] 计数为 0 时那一行**不黄**;构造一次未实现动词后**变黄**;两个方向各一条断言
- [ ] `fireAlert` 走现成节流,**没有第二套计数**
- [ ] 数同类清单已列全并逐处标注处置
- [ ] **🖥 浏览器实机(必须开浏览器)**:服务状况页那一行的两种状态(0 / 有)各看一遍,
      文案是人话、零 console 报错
- [ ] **(2026-09-04 追加)** 拒收记录点的守卫**从 `*_PROVIDER` 常量动态枚举**,带前置断言,
      逐个 `for` 断言不用 `some`;加一个假的第四家常量而不接线 → **必须红**(贴证伪输出)
- [ ] `npm run typecheck && npm test` 绿

## 5. 文件触碰面

`src/lib/providerUnsupported.ts`(新)· `src/app/api/integrations/**/wallet/**` ·
`src/lib/serviceHealth.ts` · 对应 `test/`

**不可并行**:task-07 · task-08(都撞 `serviceHealth.ts`)。严格串行 07 → 08 → 09。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**在途那条线的七个文件一律不碰**(`src/app/globals.css` · `TopBar.tsx` · `HallBrowser.tsx` ·
`src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`)。
报「推没推」前先 `git fetch`;**合 master / 推远端要 PO 点头**。

**本单涉及的敏感目录 rule(动手前读)**
- `.claude/rules/money-and-ledger.md` —— **你改的是钱包回调路由**。
  改动**不许影响幂等短路的位置**:所有拒绝性检查必须在幂等短路**之后**,
  否则已受理的下注重投会被拒,两边状态永久分叉
- `.claude/rules/multi-tenant-isolation.md` —— 三方回调必须断言 `user.tenantId === token.tenantId`
- `.claude/rules/admin-design.md`(服务状况页)
- `.claude/rules/change-discipline.md` —— 「静默失败」那一维就是本单的主题

**证伪纪律**:备份用 `cp`,恢复那条命令里**不许出现 `git`**;每次证伪各备份一份新的。

## 7. 验收方式

- **自验**:第 4 节逐条 + 证伪结果 + 数同类清单
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节
