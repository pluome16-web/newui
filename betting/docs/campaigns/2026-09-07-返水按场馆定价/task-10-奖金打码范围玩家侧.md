# T10 · 打码范围的玩家可见面(块 B 第二张)

> 战役 plan:`docs/campaigns/2026-09-07-返水按场馆定价/plan.md` · PRD(冻结,别改):`docs/prd/2026-09-07-rebate-venue-split.md` §3.4 / §3.6
> **前置 T09 已完成**(`37b456e` + `d2a85fd`):打码贡献已按场馆算,新奖金冻结 `v: 2` 快照。
> **单独派,没有并行单。**

## 0. 先读这一节:快照里没有名字

`v: 2` 快照冻结的是**场馆的编号**,**不是名字**。取证:
```
sed -n 120,130p src/lib/wagerVenueSpec.ts
```
2026-09-08 输出:`v: 2` · `venues?: Record<string, number>`(**`{场馆key: bps}`**)· `excluded?: string[]` · `coef?: Record<string, number>`。

而**场馆行是可以被删的**(PRD §3.2 明写允许删除)、名字也可以随时改。
所以玩家打开一笔三个月前的奖金时,**很可能有几个编号已经查不到名字了**。

⚠️ **查不到名字时绝不许把编号显示给玩家。** 那正是 `docs/roadmap.md` 上 P-13 那条缺陷的形态 ——
奖金页把裸游戏码(`EH_xxx_1234`)直接显示给玩家。**本单是来消灭这个形态的,不是来复制它的。**

兜底怎么写由你定(一句「已下架的场馆」之类),但**判据是:玩家侧任何位置都不许出现场馆编号或游戏码**,
第 4 节有一条守卫钉它。

## 1. 背景

T09 之后,新发的奖金已经按场馆算打码了 —— **但玩家看不到是按什么算的**。
T09 为了不说假话,把 v2 快照暂时显示成既有的「特定游戏」那一档(它自己在注释里写明这是留给本单的)。
取证:
```
grep -n "v === 2" src/app/api/account/bonus/route.ts
```
→ `36: if ((scope as { v?: unknown }).v === 2) return { all: false, include: [], exclude: [] };`

本单把它换成真的:**奖金详情列出冻结的场馆与比例 + 排除名单**;**游戏页在玩家有进行中奖金时挂打码标签**。

## 2. 范围 + 明确不做

### 做
1. **奖金详情显示冻结的打码范围**(PRD §3.6):按场馆列 + 排除名单,配现有进度条。
2. **游戏页打码标签**:**只在玩家有进行中奖金时**显示该游戏的贡献,或「不计打码」。
3. **改掉 D-75 那两处过期文案**(见 3.4)。

### 明确不做
- **不动 `v` 缺失的旧快照的显示** —— 存量走旧解析器、旧显示,PRD §0 定的「不迁移」。
  roadmap 的 **P-13 已按 Q7 收窄成「仅存量 v1 快照」**,本单**不负责**修它。
- **不碰打码的计算**(T09 已交付):`wagerVenueSpec.ts` / `bonus.ts` 的解析逻辑一行不动。
- **不做打码物化**(T11)。
- **不碰返水与 VIP 经验。**
- 不做活动级打码范围覆盖(PRD 明确不在本 PRD)。

## 3. 交付物

### 3.1 奖金详情:把编号翻成人话

落点:
```
grep -n "describeScope\|scopeChips" src/app/api/account/bonus/route.ts
```
→ `22: function describeScope(...)` · `72: scope: describeScope(a.scope, catMaps)`

要显示的是**冻结那一刻的比例**(快照里的数),**不是今天的配置** —— 奖金的打码规则在发放时就定死了,
运营后来改了场馆价目**不影响已发出的奖金**。显示今天的数 = 告诉玩家一个他并不适用的比例。

场馆名从场馆表查(T01 交付的服务层):
```
grep -nE "^export (async )?function (listVenues|venueOfGame)" src/lib/venues.ts
```
→ `listVenues(tenantId)` · `venueOfGame(...)`

⚠️ **查不到就走兜底,别显示编号**(见 §0)。

### 3.2 游戏页打码标签

落点:
```
ls src/app/games/[game]/page.tsx src/app/games/launch/[code]/page.tsx
```
两处都要(自研详情页 + 三方启动页)。**两个落点各钉一条守卫** ——
合并成「至少有一处」的话删掉其中一个照样绿(纪律 ②⁷,本项目实撞过)。

**PRD 审查 #11 定的口径**:玩家**同时持有多笔进行中奖金**时,标签取**奖金中心排在最前、正在打码的那一笔**。
⚠️ 这条要写成守卫 —— 「取哪一笔」是产品判断,写错了不会红,而玩家看到的比例会是另一笔奖金的。

**没有进行中奖金时不显示这个标签**(PRD §3.6)。理由是它此刻对玩家没有信息量,而游戏页标签位很挤。

### 3.3 玩家端规矩(`.claude/rules/frontend-aurora.md`,本战役踩过的都在这)

- 金额只走 `money.formatUsd` / `formatUsdCents`,**页面不许自己拼 `$`**;
- 颜色只用 `--au-*` 令牌,图标从 `ui/icons.tsx` 取;
- **每页有且只有一个 `h1`**,加载/空/成功三态都要有;
- 一行放不下要 `flex-wrap` + `min-w-0 truncate`(窄屏撑宽文档 = 页面能左右拖,桌面看不出来);
- **文案不许指方位**(说入口的名字);
- **不许有 markdown `**` 或 HTML 实体字面量** —— 块 A / 块 B 各撞过一次,守卫已装。

### 3.4 顺手改掉两处过期文案(战役裁决 D-75)

```
sed -n '98,100p;329,331p' src/app/admin/game-plane/GamePlaneForm.tsx
```
2026-09-08 输出(两处都说「总览接口要的是 `games.manage`」):
```
:99   * 这一页的准入是 `settings.manage`,而总览接口 `/api/admin/game-plane/effective` 要的是
:330  description="这一页的准入是「管理租户设置/忠诚度」,而生效值总览要的是「游戏上架管理」…
```
**这两句已经不成立了。** 战役裁决 D-23 早已把那个接口放开成「两把钥匙任一」,指挥官核过:
```
sed -n 49,52p src/app/api/admin/game-plane/effective/route.ts
```
→ `adminScope(undefined, …)` 之后紧接着
`if (!hasPermission(operator,'games.manage') && !hasPermission(operator,'settings.manage')) return jsonError('无权限',403)`

所以持 `settings.manage` 的运营**看得到**总览。改文案,**不要改权限**(接口是对的)。
失败提示改成不预设原因的说法即可。

## 4. 完成判据

- [ ] 🔴 **玩家侧不许出现场馆编号或游戏码**:配一条守卫扫玩家端 —— 奖金详情与游戏页的任何渲染路径,
      拿不到名字时走兜底文案。**证伪:让兜底返回编号 → 必须红。**
- [ ] **PRD §4「打码范围呈现」**:奖金详情显示**冻结那一刻**的场馆与比例 + 排除名单;
      **改今天的场馆价目,已发奖金的显示不变**(真改一次配置验)。
- [ ] **游戏页标签**:有进行中奖金时显示该游戏的贡献 / 「不计打码」;**没有进行中奖金时不显示**。
- [ ] **多笔奖金取哪一笔**(PRD 审查 #11):取奖金中心排在最前、正在打码的那一笔。**配守卫。**
- [ ] **两个落点各钉一条**(自研详情页 · 三方启动页),不许合并成「至少有一处」。
- [ ] **存量 v1 显示零变化**:`v` 缺失的旧快照,玩家看到的与改动前**逐字相同**(拿一笔真的旧快照比对)。
- [ ] **D-75 两处文案已改**,且**没有改那个接口的权限**(`effective/route.ts` 零改动,`git show --stat` 自证)。
- [ ] **打码计算零改动**:`wagerVenueSpec.ts` 与 `bonus.ts` 的解析逻辑零改动(自证)。
- [ ] 收尾:`typecheck` · `npm test` · `docs:check` 全绿,**`; echo "EXIT=$?"` 收尾,不许接 `head`**。
      ⚠️ 干净检出上此刻**有 2 条红在别的战役的台账里**(不是你的);跑之前先记下基线,收尾时对比**没有新增**。
- [ ] 守卫**写完立刻证伪**;`cp` **当时那一刻**的备份,**恢复命令里不许出现 `git`**。
- [ ] **玩家端实机**:奖金详情 + 游戏页各看一遍(动了玩家可见字段,玩家页就是必看页面)。
      实机证据写页面文案原文 / DOM 断言(截图可选,这环境产不出 PNG)。

## 5. 文件触碰面

```
src/app/api/account/bonus/route.ts       ← v2 那一档换成真的范围
src/app/(member)/bonus/                  ← 奖金详情渲染
src/app/games/[game]/page.tsx            ← 打码标签(落点一)
src/app/games/launch/[code]/page.tsx     ← 打码标签(落点二)
src/lib/                                 ← 若要抽纯层(判定口径别写在页面里)
src/app/admin/game-plane/GamePlaneForm.tsx ← D-75 两处文案
test/                                    ← 守卫
```
**不许出现在提交里**:`src/lib/wagerVenueSpec.ts` · `bonus.ts` 的解析逻辑 · `api/admin/game-plane/effective/route.ts` · `rebateAccrual.ts` / `rebate.ts` / `venues.ts` / `venueSpec.ts` / `turnoverCoef.ts` · `admin/wager-rules/` / `admin/rebate-rules/` / `admin/venues/` · `scripts/materialize-venues.ts`。

⚠️ **这是我查到的,不是全部。差异当场说** —— 本战役里我的触碰面清单漏过**六次**,每次都是执行会话接住的。
**上一张单就替我接住了两处玩家侧的假话**(奖金页会对每笔新奖金说「全部游戏」· 返水中心那句「打码不受影响」)。
**这不是客套。**

## 6. 规矩摘要

① 只 `git add` 自己的路径,**禁 `-A` / `.`**;
② **`git add` 与 `git commit` 写在同一条命令里**(中间可串 `git diff --cached --stat`)——
   拆成两次工具调用的话,中间那几十秒**别的会话的提交会把你暂存的东西一起带走**(指挥官 2026-09-08 实撞,L-43);
③ 证伪在**独立 worktree**,主树别人的在途文件一个不许动(**含 `git stash`**);
④ **worktree 清理只用 `git worktree remove --force`**,绝不对其路径 `rm -rf`。

**本单专属**:
⑤ **开工与收尾各跑一次 `ls /Users/luckin/Documents/AI/betting-saas/node_modules | wc -l`**,两个数字写进回报;不一致立刻停手上报(L-31)。
⑥ **`docs/*.md` 开工前逐份 `git status` 查**;在途的不碰。**CHANGELOG 归指挥官写**(D-73),你别写。
⑦ **改任何字段前跑血缘 grep,逐个命中点标注「取值」还是「判据」**(L-28);
   **另外对每个「返回含该字段整个对象」的函数再 grep 一次函数名**(L-40:grep 字段名找不到搬运者)。
⑧ **凡是「放开 / 收紧 / 改变一道闸」,还要 grep「谁在文案里描述过这道闸」**(L-45:上一张单差点按一句
   已被推翻的说明去改权限;解释性文案不会报错,而且往往只在失败分支里显示)。
⑨ 玩家端动手前读 `.claude/rules/frontend-aurora.md`。

## 7. 验收方式

- 指挥官**对着提交核**(干净 worktree 检出跑三项判据 + `git show --stat`)。
- **玩家端由 PO 实机看**(奖金详情 + 游戏页)。
- B 阶段收口后**不另开关卡验收**(PO 的 Q3 定案)。
- 条款就是第 4 节。

## 回报请写清
1. 逐条自评(**🔴 那条要贴证伪记录**);2. 每条守卫的证伪记录;3. **玩家端实机证据**;
4. **查不到名字时你的兜底文案是什么**;5. 触碰面差异(**当场说**);6. 依赖目录两次计数;7. **自曝**,没有就明写「这轮没有」。
