# T09 · 打码贡献按场馆(块 B 第一张,**含读侧,不只是页面**)

> 战役 plan:`docs/campaigns/2026-09-07-返水按场馆定价/plan.md` · PRD(冻结,别改):`docs/prd/2026-09-07-rebate-venue-split.md` §3.4
> **块 A 已全部交付并通过关卡验收**(条件项已由 T20 解除)。本单是块 B 的第一张。
> **单独派,没有并行单。**

## 0. 先读这一节:一个写反就会卡住所有玩家的默认值

**打码贡献的默认方向与返水相反,而两者都在同一张场馆表上。**

| | 场馆行**没定过价**时 | 游戏**归不到任何场馆**时 |
|---|---|---|
| **返水**(块 A 已交付) | **不计提**(不发钱 = 安全方向) | 不返水 |
| **打码贡献**(本单) | **100%**(照常推进 = 安全方向) | **0%**(PRD D-11 c,fail-closed) |

PRD §3.4 原文:`wager.byVenue[venueKey] = bps`(**默认 100%**);未归属游戏贡献 **0%**。

**为什么这条最危险**:本单之后、T11 物化之前,`wager.byVenue` 是**空的**。
如果你把「没定过价」也当成 0%,那么**每一笔新发的奖金都永远打不完码** —— 玩家的钱锁死在奖金里,
而后台每一页都正常、账目全对、零报错。**这是本战役最坏的一种失败形态,而它只差一个默认值。**

判据在第 4 节第一条,**先写那条断言再写实现**。

## 1. 背景

打码贡献 = 「在这款游戏下的注,按百分之几推进奖金的打码进度」。它是风控的闸。
今天它和 VIP 经验比例挤在同一页(`/admin/game-plane`),共用那条**五层运行时继承链** ——
而返水已经在块 A 搬到场馆表上了。本单把打码也搬过来,**旧页从此只剩经验比例**。

## 2. 范围 + 明确不做

### 做
1. `Tenant.config.wager` 配置块(`byVenue` + `excluded`)+ **逐键守卫** + **新路由**(见 3.2)。
2. 新页 `src/app/admin/wager-rules/`(**游戏管理组,权限 `games.manage`**,PRD D-8)。
3. **读侧同批**:发放奖金时冻结 `v: 2` 快照;`recordWagering` 按新顺序解析。**存量 `v` 缺失的快照一行不动。**
4. 旧页摘掉打码那一段(**只剩经验比例**)+ **改名**(见 3.5)。
5. 菜单 + 图标 + 部署指南 + 审计中文名同批。

### 明确不做
- **不做玩家可见面**(奖金详情显示冻结范围、游戏页打码标签)—— 那是 **T10**。
- **不做打码物化**(把老的 `wagerBps` 搬进 `wager.byVenue`)—— 那是 **T11**。
- **不碰返水**:`rebate` 配置块、返水规则页、`rebateAccrual.ts` 一行不动。
- **不碰 VIP 经验比例**(C 阶段)。旧页的经验那一段原样留着可编辑。
- **不做活动级打码范围覆盖**(PRD 明确不在本 PRD)。

> ⚠️ **为什么读侧必须和页面同批**:只上页面不上读侧 = 运营配了打码贡献而系统仍按旧五层算 ——
> 那正是 CLAUDE.md 点名的**假配置面**(后台显示正常、实际不生效、零报错)。
> 块 A 的 T03 / T04 都是这么切的。

## 3. 交付物

> 取证命令与 2026-09-08 输出。**开工前逐条重跑。**

### 3.1 读侧:5 个冻结点 + 1 个读取点

```
grep -rn "wagerScopeSnapshot(\|promoWagerScope(" src | grep -v gamePlane.ts
grep -rn "resolveWagerBpsFromScope" src
```
2026-09-08 输出:
```
冻结(写快照)5 处:
  promoExecutor.ts:305 · :570      promoWagerScope(...)
  promoSweepExecutor.ts:167        promoWagerScope(...)
  promoInvocationExecutor.ts:146   promoWagerScope(...)
  vipRewards.ts:44                 wagerScopeSnapshot(tenant)
读取(算进度)1 处:
  bonus.ts:270-272   g.wageringGameScope == null ? … : resolveWagerBpsFromScope(...)
```
**新快照形状**(PRD §3.4):`{ v: 2, venues: {key: bps}, excluded: [code], coef: {code: bps} }`。
**存量兼容是硬要求**:`v` 缺失 → 走旧解析器,**旧解析器一行不动**(PRD §0:存量快照不迁移,
留到最后一笔存量奖金过期)。`bonus.ts:270` 那条 `== null` 的分支也别动。

**解析顺序**(PRD §3.4):**系数 → 打码排除名单 → 场馆贡献**。
系数纯层已由 T03 交付,直接用:
```
grep -nE "^export (function|const)" src/lib/turnoverCoef.ts
```
→ `COEF_FULL_BPS` · `turnoverCoefOf` · `coefBpsOf` · `effectiveTurnoverCents` · `effectiveTurnoverOf` …

### 3.2 配置块 + 新路由(战役裁决 D-20)

页面权限是 `games.manage`,而 `Tenant.config` 那条 PUT 是 `settings.manage` ——
**照 T03 的先例新开一条路由**,不要往那条 PUT 里塞:
```
ls src/app/api/admin/turnover-coef/     # → route.ts(T03 建的,照它抄)
grep -n "adminScope(" src/app/api/admin/tenant/route.ts   # → 两处都是 settings.manage
```
新路由 `src/app/api/admin/wager-rules/route.ts`,内部调 `updateTenantConfig` 回调**只改 `wager` 那一块**。

**逐键守卫必须有**(`z.object()` 默认剥掉未声明的键、不报错不警告 —— 2026-08-06 提现三键实撞)。
照 T04 的 `REBATE_BLOCK_KEYS` 那套写:类型的键清单与 zod 的键集合必须相等,**证伪(加键不加 zod → 红)**。

### 3.3 新页

`src/app/admin/wager-rules/`,内容只有两样(PRD §3.4):**场馆默认表** + **排除名单**。
排除名单语义:进名单的游戏 —— **算流水、返水照返、打码进度不推**。

**页面规矩**(`.claude/rules/admin-design.md`,块 A 踩过的都在这):
每列写 `width` 且取自 `src/lib/adminColumnWidths.ts` 档位 · `scroll.x` == 列宽之和 ·
**新页 = 菜单 + 图标同批** · 拒绝抛 `DomainError` 子类 ·
**给运营看的字符串里不许有 markdown `**` 或 HTML 实体**(块 A 两次实撞,守卫已装) ·
**新后台页要么服务端直出首屏、要么进豁免表**(`test/adminFirstPaint.test.ts`;⚠️ T05 发现那条既有守卫
只判目录名在不在集合里、不判真的直出了,它另钉了一条判真事实的,**照它的写法**)。

**收尾比稿**:与 `docs/prototypes/2026-09-07-rebate-three-knobs-split.html` 并排看过再说「已按原型」。

### 3.4 D-26 在这里同样适用(PO 2026-09-08 定)

自动建的厂商场馆行**不写显式值**(块 A 对返水就是这么定的)。
对打码而言这意味着:**`wager.byVenue` 里没有那个 key = 100%**,由**解析器给默认值**,
不是靠物化脚本往每一行写一个 100。理由与块 A 同:少一次写入、且能把「运营还没设」与「运营决定设成 X」分开。

### 3.5 旧页:摘打码 + **第二次改名**

```
grep -n "AdminPageHeader title" src/app/admin/game-plane/GamePlaneForm.tsx
grep -n "/admin/game-plane" src/lib/permissions.ts
```
2026-09-08 输出:
```
GamePlaneForm.tsx:210   <AdminPageHeader title="游戏打码返水规则" …
permissions.ts:192      { path: '/admin/game-plane', label: '打码与经验', … }
```
⚠️ **两处已经对不上了**:菜单叫「打码与经验」,页头还叫「游戏打码返水规则」(块 A 改名时漏了页头)。
本单摘掉打码之后**只剩经验**,所以两处都要改成同一个新名字(名字你定,在回报里说明)。

**这是战役裁决 D-24 的到期提醒**:那次改名时就登记了「B 阶段打码搬走后这个名字会再次过期」。
**同时把旧标签登记进 `src/lib/retiredMechanisms.ts`**(块 A 的 T17 已为「游戏返水规则」做过,照它抄)——
⚠️ 登记必须带 `aliases`:别把**新页**的名字一起判死(规则头部点名过这个坑:粗粒度的词撞同音词比不扫更糟)。

⚠️ **地址 `/admin/game-plane` 不动**(对外资产:书签、部署指南 href;拆页纪律第 3 条)。

⚠️ **别把 `gamePlane` 的 zod 或透传删掉** —— 经验比例还在用它,而且那条 PUT 对 `gamePlane` 是**按层整块替换**:
表单提交时少带一层,那一层的配置**当场没了**(T04 的注释里写着这个坑,`GamePlaneForm.tsx:23`)。

## 4. 完成判据

- [ ] 🔴 **默认值方向(先写这条断言)**:`wager.byVenue` **为空**时,任一游戏的打码贡献是 **100%** 不是 0% ——
      发一笔新奖金、下一注,**打码进度照常推进**。**证伪:把默认改成 0 → 这条必须红。**
- [ ] **未归属游戏贡献 0%**(PRD D-11 c):归不到任何场馆的游戏,打码进度**不推进**。
- [ ] **PRD §4「排除名单」**:进打码排除名单的游戏 —— 算流水、**返水照返**、打码进度不推。
- [ ] **PRD §4「存量快照」**:`v` 缺失的 `wageringGameScope` 仍按旧解析器算;
      `e2e-refund-wagering` 与 `e2e-settle-batch` **保持绿**。
- [ ] **v2 快照真的被冻结**:新发的奖金,`wageringGameScope` 里有 `v: 2` 与 `venues` / `excluded` / `coef`;
      **5 个冻结点逐个各钉一条**(合并成「至少有一处」的话删掉其中一个照样绿 —— 纪律 ②⁷)。
- [ ] **系数共读**:某游戏系数 50% → 打码进度**减半**(与返水那一路同一个底数)。
- [ ] **PRD §4「zod ↔ 类型」**:`wager` 块逐键守卫,**证伪(加键不加 zod → 红)**。
- [ ] **权限**:只持 `games.manage`(无 `settings.manage`)的操作员**能保存打码贡献**;反向不能。**真调一次接口验。**
- [ ] **运营点得到**:页面有入口、能改、刷新还在。
- [ ] **旧页只剩经验**:打码那一段没了,**经验比例仍可编辑、保存后生效**(这条**必须实机点一遍** —— 它是本单唯一「做错了不会红」的判据);菜单与页头**改成同一个新名字**;旧标签已进退役登记表且 `aliases` 没误伤新页名。
- [ ] **返水零改动**:`rebate` 配置块 / `admin/rebate-rules/` / `rebateAccrual.ts` 零改动(`git show --stat` 自证)。
- [ ] 收尾:`typecheck` · `npm test` · `docs:check` 全绿,**`; echo "EXIT=$?"` 收尾,不许接 `head`**。
- [ ] 守卫**写完立刻证伪**;`cp` **当时那一刻**的备份,**恢复命令里不许出现 `git`**。
- [ ] **后台页做完当场浏览器实机** + 比稿;实机证据写页面文案原文 / DOM 断言(截图可选,这环境产不出 PNG)。

## 5. 文件触碰面

```
src/app/api/admin/tenant/route.ts        ← wager 块 zod(仅 zod;写入走新路由)
src/app/api/admin/wager-rules/route.ts   ← 新建(games.manage,D-20)
src/app/admin/wager-rules/               ← 新建(页面)
src/lib/bonus.ts                         ← v2 解析(旧解析器一行不动)
src/lib/promoExecutor.ts · promoSweepExecutor.ts · promoInvocationExecutor.ts · vipRewards.ts  ← 5 个冻结点
src/lib/gamePlane.ts                     ← 仅 wagerScopeSnapshot 那一支改产 v2;五层解析别动(经验还在用)
src/app/admin/game-plane/GamePlaneForm.tsx ← 摘打码 + 页头改名
src/lib/permissions.ts · AdminShell.tsx  ← 新页进菜单 + 图标 + 旧页改名
src/lib/deploymentConfig.ts · configAudit.ts · retiredMechanisms.ts
test/                                    ← 逐键守卫 + 默认值方向 + 5 个冻结点
```
**不许出现在提交里**:`rebateAccrual.ts` · `rebate.ts` · `venues.ts` / `venueSpec.ts` · `turnoverCoef.ts` · `admin/rebate-rules/` · `admin/venues/` · `scripts/materialize-venues.ts`(T11 的)。

⚠️ **这是我查到的,不是全部。差异当场说** —— 本战役里我的触碰面清单漏过**五次**,每次都是执行会话接住的。这不是客套。

## 6. 规矩摘要

① 只 `git add` 自己的路径,**禁 `-A` / `.`**;② **`git add` 与 `git commit` 写在同一条命令里**
(`git add … && git diff --cached --stat && git commit …`)—— 拆成两次工具调用的话,中间那几十秒
**别的会话的提交会把你暂存的东西一起带走**(2026-09-08 指挥官实撞,教训 L-43);
③ 证伪在**独立 worktree**,主树别人的在途文件一个不许动(**含 `git stash`**);
④ **worktree 清理只用 `git worktree remove --force`**,绝不对其路径 `rm -rf`。

**本单专属**:
⑤ **开工与收尾各跑一次 `ls /Users/luckin/Documents/AI/betting-saas/node_modules | wc -l`**,两个数字写进回报;不一致立刻停手上报,别自己 `npm ci` 修完继续(L-31)。
⑥ **凡本单要写的 `docs/*.md` 开工前逐份 `git status` 查**;在途的不碰。**CHANGELOG 归指挥官写**(裁决 D-73),你别写。
⑦ **要判一个 `*.gen.*` 产物新不新,读文件、不跑脚本**(L-34:生成器没有只读模式)。
⑧ **改任何字段前跑血缘 grep,并逐个命中点标注「取值」还是「判据」**(L-28);
   **另外对每个「返回含该字段整个对象」的函数再 grep 一次函数名** —— grep 字段名找不到**搬运者**(L-40)。
⑨ 动 `bonus.ts` / `vipRewards.ts` / `promo*` 前读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md` —— 这是资金路径。

## 7. 验收方式

- 指挥官**对着提交核**(干净 worktree 检出跑三项判据 + `git show --stat`)。
- **页面与「旧页仍能改经验」由 PO 实机看。**
- B 阶段收口后**不另开关卡验收**(PO 的 Q3 定案:只在 A 收口开一次)。
- 条款就是第 4 节。

## 回报请写清
1. 逐条自评(**第一条默认值方向要贴证伪记录**);2. 每条守卫的证伪记录;3. **实机证据 + 比稿结论**;
4. **旧页新名字你定了什么、为什么**;5. 触碰面差异(**当场说**);6. 依赖目录两次计数;7. **自曝**,没有就明写「这轮没有」。
