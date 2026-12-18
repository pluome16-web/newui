# task-04 · 开关接进两处判定 + 关闭语义

## 1. 背景

见 task-01 §1。task-02 已造好 `src/lib/providerIntegration.ts`,其中 `providerEnabled(provider)`
就是给你用的。**你这一单把「这家关了」这件事接进玩家能碰到的两处判定。**

**一个让设计变干净的实测事实**:开局/下注的唯一判定 `isGameAvailable` 有 **9 个调用点** ——
自研详情页、自研下注接口、三方启动页,以及三家钱包各自的「认证」与「下注」。
**没有一个是派彩路径。** 所以开关落进这个函数,天然就得到「拒新局、放行结清」的语义,
不必在三家钱包里逐处加判断。
(取证:`grep -rn "isGameAvailable" src/ | grep -v "export function"`)

> ⚠️ 顺带纠一处漂移:`test/cryptogameHealth.test.ts:76` 的注释写着「六个调用点」,实际 9 个
> (接 EliteHubz 时多了 2 处没回改)。本单一并改对。

## 2. 范围 + 明确不做

**范围**
- `src/lib/games.ts` 的 `isGameAvailable`:加供应商闸(用 task-02 的 **`providerEnabled(provider)`,它是 async**;`isGameAvailable` 本身就是 async,直接 await)
- `src/lib/providerGames.ts` 的 `listProviderGames`:闸**只加在玩家口径那一支**
  (`includeHidden` 为假时),**后台口径不许被过滤**
- 玩家端表现:**复用**单款停用的四档原因与遮罩规则,不自造
- 必要时 `src/lib/gameBrowse.ts` / `src/components/lobby/LobbySections.tsx` 的读侧合成

**明确不做**
- **绝不写 `ProviderGame.enabled` / `upstreamEnabled` / `TenantGame.published`** ——
  开关是**第三根独立的轴**(PO 拍板)。一个开关一开一关之后,这三列必须逐行比对无变化
- 不在三家钱包里逐处加供应商判断(9 个调用点已自动受益)
- **绝不**把闸加到派彩 / 结算完成 / 冲正 / 退款路径上
- 不动 `scheduler.ts`(task-05)· 不动 `src/integrations/`(task-03)

## 3. 交付物

**关闭语义**(PRD §3.4,一句话):
> **关闭 = 不能开新局;已经在飞的钱照常结清;财务对账照常进行。**

| 动作 | 关闭时 | 理由 |
|---|---|---|
| 大厅显示 | **按关闭原因分流**(见下) | |
| 启动游戏 | **拒**,人话文案 | |
| 钱包 · 认证(开新会话) | **拒** | |
| 钱包 · 下注 / 扣款 | **拒** | 与「租户停用」同口径 |
| 钱包 · **派彩 / 结算完成 / 冲正 / 退款** | **一律放行** | **拒派彩 = 玩家赢的钱卡在对方那边,而我方账目看起来完全正常** |
| 已铸出的启动令牌 | 不主动作废,1 小时后自然过期 | 主动作废等于把正在玩的人当场踢出,且无补偿路径 |

**玩家端表现复用既有规则,不自造**(`src/lib/gameStateSpec.ts`,2026-08-29 PO 拍板):
- 关闭时**必填原因**,取值就是 `DISABLE_REASONS` 四档
- 选「上游维护」→ 该供应商全部游戏显示**遮罩卡**;其余三档 → **整卡消失**

**实现口径**:供应商级状态**在读侧合成进单款的状态行**(把 `enabled:false` + 供应商的原因
喂给已有的五态纯函数),**不写库**。这样玩家侧只有一套判定,而第三根轴仍然独立。
⚠️ **合成只用于玩家侧。后台侧两个事实必须分开显示** —— 否则运营分不清
「这款被单独停用」和「整家关了」。

**多闸同时关闭的优先级**:供应商关闭 / 单款停用 / 对方下架可以叠加。
**后台一律显示供应商级那一条** —— 否则运营会去修单款,修完发现玩家还是看不到。

## 4. 完成判据(= 验收考纲)

- [ ] `isGameAvailable` 加了供应商闸;函数注释里的调用点数**改成 9**,
      `test/cryptogameHealth.test.ts:76` 那句「六个调用点」同批改对
- [ ] `listProviderGames`:`includeHidden` 为**假**时才过供应商闸;**为真时一条都不过滤**
      (两个方向各一条守卫;合并成 `some` 的话删掉一个照样绿)
- [ ] 供应商级状态是**读侧合成**,`grep` 确认没有任何代码在开关变化时写
      `ProviderGame.enabled` / `upstreamEnabled` / `TenantGame.published`
- [ ] 四档原因来自 `gameStateSpec.DISABLE_REASONS`,**没有第二份字面量**
- [ ] 单测:四档原因 → 遮罩卡还是消失,**逐档各一条断言**
- [ ] **证伪**:把供应商闸那一行删掉,守卫必须红(把命令与结果贴进回复)
- [ ] **🖥 浏览器实机(必须开浏览器,标出来是因为渲染层缺陷只有肉眼看得见)**:
      关掉一家选「上游维护」→ 玩家大厅是**遮罩卡**;换成「商务结算」→ **整卡消失**;
      昼夜两模式各看一遍
- [ ] `npm run typecheck && npm test` 绿

## 5. 文件触碰面

`src/lib/games.ts` · `src/lib/providerGames.ts` · `src/lib/gameBrowse.ts`(如需)·
`src/components/lobby/LobbySections.tsx`(如需)· 对应 `test/` 文件

**可与本单并行**:task-03 · task-05 · task-06(触碰面两两不相交)。

⚠️ **在途那条线(玩家端搜索/游戏厅)动着 `src/components/games/HallBrowser.tsx`。**
已核实它**不消费五态**(`grep -n "mask\|disable" HallBrowser.tsx` 零命中),所以不撞;
但它调 `/api/games/browse` —— **你如果改了那个接口的响应形状,回复里必须点名说**,
指挥官要去提醒那条线。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**在途那条线的七个文件一律不碰**:`src/app/globals.css` · `src/components/aurora/TopBar.tsx` ·
`src/components/games/HallBrowser.tsx` · `src/components/ui/icons.tsx` ·
`test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`。
报「推没推」前先 `git fetch`;**合 master / 推远端要 PO 点头**。

**本单涉及的敏感目录 rule(动手前读)**
- `.claude/rules/frontend-aurora.md` —— 玩家端只用 Tailwind + `--au-*` 令牌,禁 antd
- `.claude/rules/money-and-ledger.md` —— **「派彩永不因关闭被拒」是本单最重要的一条**
- `.claude/rules/multi-tenant-isolation.md` —— 玩家口径查询必须带租户作用域
- `.claude/rules/change-discipline.md` —— 「②⁷ 至少有一处 ≠ 每一处」:
  两个方向(玩家口径过滤 / 后台口径不过滤)要**各写一条**断言

**证伪纪律**:备份用 `cp`,恢复那条命令里**不许出现 `git`**;每次证伪各备份一份新的,用完即弃。

## 7. 验收方式

- **自验**:第 4 节逐条;**实机那条必须开浏览器**,截图或逐条描述看到了什么
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节
