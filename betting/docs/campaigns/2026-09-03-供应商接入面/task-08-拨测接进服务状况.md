# task-08 · 【大档】三方拨测接进服务状况页(盘点 #4)

## 1. 背景

本战役是「游戏供应商接入面」(见 task-01 §1)。**你这一单是 PO 拍板的大档新增项**,
来自 `docs/inventory/audit-2026-09-03-三方游戏.md` 的 **#4(🟠)**:

> **cryptogame 对方已连续「不可用」一个月**(拨测连败 4495 次,`downSince` 2026-07-31),
> 而这个信号**只在平台后台 → 游戏方结算页里出现**;租户后台「服务状况」没有任何游戏方的行。
> **EliteHubz 连拨测都没有**(只有每日目录同步)。
> 后果:对方挂了,租户运营看不见;EliteHubz 挂了谁都看不见,只有玩家看红字。
> 取证:`SystemState` 的 `cryptogame:health` · `grep provider src/lib/serviceHealth.ts` 零命中

⚠️ **本单必须排在 task-05 与 task-07 之后**:task-05 也改 `scheduler.ts`,
task-07 也改 `serviceHealth.ts`。三张单严格串行。

## 2. 范围 + 明确不做

**范围**
- 三家拨测状态接进 `src/lib/serviceHealth.ts`(**平台与租户都看得到**)
- EliteHubz 新增 `elitehubz-status-probe`(拨对方 `/providers` 这类免签名只读接口,60s 一次)
- `src/lib/cronDegraded.ts` 登记新 job 的降级判据
- 守卫:**`providerGames` 里每个 `*_PROVIDER` 都必须有拨测行**(与 `providerCapabilities.test` 同形)

**明确不做**
- 不动拒收动词的记录点(task-09)· 不动演示通道信号(task-07)
- 不改既有 `cryptogame-status-probe` 的判定阈值

## 3. 交付物

改 `src/lib/serviceHealth.ts` · `src/lib/scheduler.ts` · `src/lib/cronDegraded.ts` + 对应 `test/`。

**⚠️ 一个 PO 未答、你必须先问的问题(见盘点 §5 第 2 问)**:
> **cryptogame 连败一个月是「联调环境本就停了」还是「应该在跑」?**
> 前者的话,这一行接进服务状况页会**永远黄着** —— 而一页里只要有一行永远黄的,
> **整页就没人看了**,真信号被埋在里面。那是反例,不是改进。

**开工前把这个问题报给 PO**(选择题形式),不要自己猜。不依赖这个答案的部分先做完。

**与本战役开关的交互(必须想清楚再写)**:供应商被**运营主动关闭**时,拨测按 task-01 的
出站分类表属**玩法侧 → 停**。那这一行在服务状况页上显示什么?
**不能显示成「down」**(那是「对方挂了」的意思,会误导运营去查对方)——
要有一个中性的「已关闭,未拨测」档。**这一条务必写成断言。**

**标签文案的规矩**(本项目实撞过):标签跟着「这一档在这张表里是什么意思」走,不跟着枚举值走;
标签要与说明列用**同一个词**,运营才能把颜色、标签、原因连成一句话。

## 4. 完成判据(= 验收考纲)

- [ ] 三家在服务状况页各有一行,**平台侧与租户侧都看得到**
- [ ] EliteHubz 的 `elitehubz-status-probe` 已挂进 `scheduler.ts` 并登记进 `cronDegraded.ts`
- [ ] 守卫:`providerGames` 里每个 `*_PROVIDER` 都有拨测行 ——
      **按 provider 逐条断言,不许写成「至少有一个 provider 有拨测」**
- [ ] **证伪**:去掉其中一家的拨测行,守卫必须红(命令与结果贴进回复)
- [ ] 「运营主动关闭」时那一行显示**中性档**,不是 down、不是黄;一条断言钉住
- [ ] `test/cronDegraded.test.ts` 两个方向都绿(该黄的黄 · **正常的不许黄**)
- [ ] cryptogame 那一行的处置已按 PO 答复落地(答复内容抄进本单回复)
- [ ] **🖥 浏览器实机(必须开浏览器)**:平台服务状况页与租户服务状况页各看一遍,
      三家的行都在、文案是人话、零 console 报错
- [ ] **(2026-09-04 追加)** 拨测登记表**从 `*_PROVIDER` 常量动态枚举**,带前置断言,
      逐个 `for` 断言不用 `some`;加一个假的第四家常量而不登记拨测 → **必须红**(贴证伪输出)
- [ ] `npm run typecheck && npm test` 绿

## 5. 文件触碰面

`src/lib/serviceHealth.ts` · `src/lib/scheduler.ts` · `src/lib/cronDegraded.ts` · 对应 `test/`

**不可并行**:task-05(撞 `scheduler.ts`)· task-07 与 task-09(撞 `serviceHealth.ts`)。
严格串行 05 → 07 → 08 → 09。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**在途那条线的七个文件一律不碰**(`src/app/globals.css` · `TopBar.tsx` · `HallBrowser.tsx` ·
`src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`)。
报「推没推」前先 `git fetch`;**合 master / 推远端要 PO 点头**。

**本单涉及的敏感目录 rule(动手前读)**
- `src/lib/CLAUDE.md` · `.claude/rules/admin-design.md`(服务状况页)
- `.claude/rules/multi-tenant-isolation.md` —— 租户侧那一份要按租户作用域取数
- `.claude/rules/change-discipline.md` —— 「②⁷ 一条断言盖多个落点」·
  「静默失败:『没抛异常』不等于一切正常」

**证伪纪律**:备份用 `cp`,恢复那条命令里**不许出现 `git`**;每次证伪各备份一份新的。

## 7. 验收方式

- **自验**:第 4 节逐条 + 证伪结果 + PO 对 cryptogame 那一问的答复
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节
