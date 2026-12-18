# task-07 · 【大档】演示通道信号(盘点 #2)

## 1. 背景

本战役是「游戏供应商接入面」(见 task-01 §1)。**你这一单是 PO 拍板的大档新增项**,
来自 `docs/inventory/audit-2026-09-03-三方游戏.md` 的 **#2(🔴)**:

> **演示范围的实现摆到了真玩家面前,且看不出走的是哪条通道。**
> 租户 test1 上架了 EliteHubz 222 款(JILI 95 / Evolution 79 / Pragmatic Play 40 …),
> 30 天 25 次启动、2 个玩家,而 EliteHubz 钱包流水与事件**均为 0**。
> 两种可能都糟:**试玩通道**下玩家在真实站点里以为在真玩,余额不动、零提示;
> **真钱通道**下启动一直 500,玩家看红字「游戏启动失败」,运营零信号。
> 而 `ELITEHUBZ_DEMO` 全仓只有 `src/integrations/elitehubz/client.ts:41` 一个读方,
> 后台与服务状况页都不显示。

PP 那边**已经有一套正确的形状**(`src/lib/ppDemoSpec.ts`:服务器总闸 + 后台开关 + 阻断文案),
EliteHubz 接入时没数同类,于是又写了一份只读 env 的 `ehDemo()`。**本单把它并进同一套。**

⚠️ **本单必须排在 task-03 之后** —— task-03 也改 `ppDemoSpec.ts` 与 `elitehubz/client.ts`,
并且它已经修掉了「演示厅总闸认错了地方」那个洞(裁决 D-01)。你要在它的成果之上做。

## 2. 范围 + 明确不做

**范围**
- EliteHubz 的试玩判定并进 `ppDemoSpec` 那一套(服务器总闸 + 后台开关 + 阻断文案),
  不再是一个裸读 env 的 `ehDemo()`
- 玩家启动页:试玩通道下给玩家一个**「试玩」标识**
- 服务状况页:加一行「EliteHubz:通道 = 试玩 / 真钱 · 近 24h 回调数」

**明确不做**
- **不改试玩通道本身的行为**(试玩仍然不经钱包、不产生账本流水)—— 本单只补**信号**
- 不下架 test1 那 222 款(那是 PO 的产品决定,不在本战役)
- 不动 `scheduler.ts`(task-05/08)· 不新增拨测(task-08)· 不动拒收动词(task-09)

## 3. 交付物

改 `src/lib/ppDemoSpec.ts`(或新抽一个共用的演示通道判定模块)·
`src/integrations/elitehubz/client.ts` · `src/app/games/launch/[code]/page.tsx` ·
`src/lib/serviceHealth.ts` + 对应 `test/`。

**判定必须是纯层、无 IO、无 `server-only`** —— 带 `server-only` 的文件在 `tsx --test` 下
import 会让整个测试文件中止,写了也是零执行。

**玩家端标识的规矩**(`.claude/rules/frontend-aurora.md`):
只用 Tailwind + `--au-*` 令牌,不写裸十六进制;图标只从 `src/components/ui/icons.tsx` 取;
**禁止 antd**。标识要在昼夜两模式下都成立。

**服务状况页那一行的规矩**(本项目实撞过的教训,别复发):
- 标签文案跟着「这一档在这张表里是什么意思」走,**不跟着枚举值走**。
  服务状况页的四态标签是给**常驻进程心跳**写的,`warn` 那一档叫「延迟」——
  直接复用会写出「通道:延迟」这种自相矛盾的话
- **「正常的不许标黄」和「该黄的要黄」一样重要**。「当前是试玩通道」在开发环境是常态,
  按它标黄会让这一行**永远**黄着,而一页里只要有一行永远黄的,整页就没人看了

## 4. 完成判据(= 验收考纲)

- [ ] `ELITEHUBZ_DEMO` 的读方**只剩判定模块一处**(`grep -rn "ELITEHUBZ_DEMO" src/`),
      `elitehubz/client.ts` 改成调判定函数
- [ ] 判定模块无 IO、无 `server-only`;单测:总闸开/关 × 后台开关开/关 四种组合各一条
- [ ] **证伪**:把玩家端那个试玩标识删掉,守卫必须红(命令与结果贴进回复)
- [ ] 服务状况页那一行:**「真钱通道」这一档不标黄**(它是正常状态);
      `test/cronDegraded.test.ts` 的「正常的不许黄」那个方向仍绿
- [ ] **🖥 浏览器实机(必须开浏览器)**:
      · 试玩通道下打开一款 EliteHubz 游戏 → 玩家页面上**看得到「试玩」标识**;昼夜两模式各看一遍
      · **移动端也看一遍**(启动页在移动端不渲染顶栏,标识不能被挤没)
      · 平台后台服务状况页那一行显示正确、零 console 报错
- [ ] `npm run typecheck && npm test` 绿

## 5. 文件触碰面

`src/lib/ppDemoSpec.ts`(或新抽的共用判定模块)· `src/integrations/elitehubz/client.ts` ·
`src/app/games/launch/[code]/page.tsx` · `src/lib/serviceHealth.ts` · 对应 `test/`

**不可并行**:task-03(撞 `ppDemoSpec.ts` 与 `elitehubz/client.ts`,本单必须在它之后)·
task-08 与 task-09(都要改 `serviceHealth.ts`,三张单严格串行 07 → 08 → 09)。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**在途那条线的七个文件一律不碰**:`src/app/globals.css` · `src/components/aurora/TopBar.tsx` ·
`src/components/games/HallBrowser.tsx` · `src/components/ui/icons.tsx` ·
`test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`。
⚠️ `src/components/ui/icons.tsx` 在途 —— **如果你需要一个新图标,先报给 PO**,不要自己加。
报「推没推」前先 `git fetch`;**合 master / 推远端要 PO 点头**。

**本单涉及的敏感目录 rule(动手前读)**
- `.claude/rules/frontend-aurora.md` —— 玩家端设计系统(令牌 / 图标 / 昼夜 / reduced-motion)
- `.claude/rules/admin-design.md` —— 服务状况页那一行
- `.claude/rules/change-discipline.md` —— 「渲染 = 不看也知道」那一维**只有实机能抓**

**证伪纪律**:备份用 `cp`,恢复那条命令里**不许出现 `git`**;每次证伪各备份一份新的;
**构建与证伪串行**,不要一边后台构建一边改文件(陈旧产物会冒充本次证据,2026-09-03 实撞过)。

## 7. 验收方式

- **自验**:第 4 节逐条;**实机那几条必须开浏览器**,桌面 + 移动端各一遍
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节
