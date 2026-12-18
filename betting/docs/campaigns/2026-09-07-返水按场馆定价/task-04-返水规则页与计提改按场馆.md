# T04 · 返水规则页 + 计提改按场馆(块 A · **最大的一张,动钱的路径**)

> 战役 plan:`docs/campaigns/2026-09-07-返水按场馆定价/plan.md` · PRD(冻结,别改):`docs/prd/2026-09-07-rebate-venue-split.md` §3.3
> 原型:`docs/prototypes/2026-09-07-rebate-three-knobs-split.html`
> **前置全部已完成**:T01 `de2dce3`(场馆表 + 归属纯层)· T02 `14550c2`(自动建行 + 根因修)· T03 `5466516`(有效投注系数)· T05 `d77e7ed`(场馆页 + 生效值总览)。
> **本单单独派,没有并行单。** 它同时动资金计提、新页面、三处配置搬家 —— 触碰面太宽,排不出安全的并行。

## 0. 先读这一节:这一单为什么危险

前面四张单**都没有改玩家拿到的钱**。本单是第一张改的:分桶键从「哪一层定的价」换成场馆 key,费率从五层继承链改成读场馆表。

**PRD §7 定的硬闸**:物化对照报告里**返水与日封顶差异必须为零**才允许切换。那份报告是 T06 出的,
所以**本单交付之后、T06 跑出零差异之前,新读侧不许部署**。你的活是把读侧写对,不是让它上线。

**范围大,允许你分两次提交**(建议 A:zod + 计提 + 日返上限搬家 + 夹具;B:返水规则页 + VIP 页)。
真觉得一张单吃不下,**在回报里说,别硬扛** —— 拆单是指挥官的事,不是你硬做完。

## 1. 背景

运营今天在「游戏返水规则」页配返水,费率沿五层继承链(逐游戏 → 自建二级 → 厂商 → 一级 → 默认)运行时算出。
T01–T05 已经把新地基铺好:场馆表建起来了、会自动长行、每款游戏归得到一行、有了「算多少流水」的系数、
场馆页和生效值总览都能看。**但返水费率本身还在老路上。**

本单把它搬过来:费率只剩一张显式的「场馆 × 等级」矩阵或「场馆 × 阶梯」表,每格真值,**没有运行时兜底**。

## 2. 范围 + 明确不做

### 做
1. `Tenant.config.rebate` 的 zod + **逐键守卫**(在 `api/admin/tenant/route.ts`,用 `settings.manage` —— 见 3.2)。
2. 新页 `src/app/admin/rebate-rules/`(游戏管理组,**`settings.manage`**,PRD D-13)。
3. `rebateAccrual.ts`:**分桶键改场馆 key** + **费率读场馆表**。
4. **日返上限搬存储**到 `rebate.dailyCapByLevel`(PRD D-10),VIP 等级表删那一列、留指路。
5. VIP 页开关旁补一句「不再连带停返水」(PRD D-1)。
6. **改写六个 E2E 夹具**(它们现在写 `config.gamePlane`,本单一改就红)。
7. **顺手做战役裁决 D-23**:把生效值总览的接口权限放开成「`games.manage` 或 `settings.manage` 任一」。

### 明确不做
- **不动 `src/lib/rebate.ts`**(PRD §0 定为一行不改):`rebateRateBps` / `computeRebate` / `applyDailyCap` / 日界四个纯函数照用。
- **不动打码与成长值**(B / C 阶段)。`gamePlane.ts` 的打码与经验解析**原样留着**。
- **不做物化脚本**(T06)、**不做玩家端**(T07)。
- 不做阶梯模式下的实时结算(PRD D-5,阶梯仅日结)。
- 不回填历史 `RebateSettlement` 行的 `groupKey`(展示走快照列 `groupName`)。

## 3. 交付物

> 每条附取证命令与 **2026-09-07 第 2 轮**(T01–T05 落地后)的输出。**开工前逐条重跑**。

### 3.1 计提改两处,其余一个字不动

```
grep -n "rt:\|dy:\|const rtKey\|const dyKey" src/lib/rebateAccrual.ts
```
2026-09-07 输出:
```
22:const rtKey = (groupKey: string | undefined) => `rt:${groupKey ?? 'default'}`;
23:const dyKey = (groupKey: string) => `dy:${groupKey}`;
```
**`rt:` / `dy:` 两个前缀保留**(PRD §0)—— 它们防的是「同一天同一用户的实时行与日结行撞唯一键」,与场馆无关。
变的是**冒号后面那半**:从「哪一层定的价」变成**场馆 key**。
⚠️ `rtKey` 现在有个 `?? 'default'` 兜底 —— **新模型没有默认行**,归不到场馆的注**不该计提**,别把它兜成一个叫 `default` 的桶。

**T03 已经把系数接好了,别重复做**:
```
grep -n "eff(" src/lib/rebateAccrual.ts
```
→ `209` / `215` / `223` / `235` 四处日结 + 实时那一处,共 5 个落点已乘系数。**你只改分桶与费率,系数别碰。**

**顺序按 PRD §3.3**:系数(T03 已做)→ 返水排除名单 → 场馆费率 → 日封顶。

### 3.2 zod 放在 `api/admin/tenant/route.ts`(与 T03 不同,这次是对的)

T03 的系数**新开了一条路由**(裁决 D-20),因为它的权限是 `games.manage`,而那条 PUT 是 `settings.manage`。
**返水规则页本身就是 `settings.manage`**(PRD D-13),所以 `rebate` 这块**直接加进那条 PUT 的 zod**,不新开路由。

照现成先例写,并配逐键守卫:
```
sed -n 268,278p src/app/api/admin/tenant/route.ts     # providerLimits 那段注释就是这条教训的现场
ls test/providerLimitsSpec.test.ts test/loginAlert.test.ts
```
`z.object()` **默认剥掉未声明的键、不报错不警告** —— 少声明一个键,运营改了、界面显示改了、值被静默丢弃(2026-08-06 提现三键实撞)。
`rebate` 块的键按 PRD §5:`enabled` / `mode` / `matrix` / `tiers` / `settleMode` / `dailyCapByLevel` / `excluded`。

⚠️ **合并方式要想清楚**:那条 PUT 对 `vip` 是**浅合并、数组不合并**,对 `gamePlane` 是**按层整块替换**:
```
sed -n 344,357p src/app/api/admin/tenant/route.ts
```
`rebate.matrix` / `tiers` 是整块管理的(编辑器一次提交全表),`dailyCapByLevel` 是数组 —— **照 `gamePlane` 那种按键替换写**,别用浅合并(浅合并会让删掉一行场馆的费率删不掉)。

### 3.3 日返上限搬家(PRD D-10)——**13 个消费方,逐个过**

```
grep -rln "dailyRebateCapCents" src test scripts | sort
```
2026-09-07 输出(**13 个**):
```
scripts/bench-play.ts · e2e-rewards-concurrency.ts · e2e-round-reversal.ts · e2e-settle-batch.ts
src/app/(member)/vip/VipCenter.tsx · (member)/vip/shared.tsx · admin/vip/VipForm.tsx
src/app/api/admin/tenant/route.ts
src/lib/playerRewardsSpec.ts · rebateAccrual.ts · vipConfig.ts · vipStipendSpec.ts
test/vipStipendGate.test.ts
```
**为什么必须搬存储而不只是搬入口**(PRD D-10 原话):值留在 `vip.tiers` 数组里而入口在返水页,
返水页每次保存都要整包提交 `tiers`,而接口**对数组不浅合并** → 会把 VIP 页刚改的等级表打回去。

**这一条是本单最容易漏的**:13 个里有 4 个是 E2E 夹具、2 个是玩家端、3 个是纯层。
`vipStipendSpec.ts` 与 `test/vipStipendGate.test.ts` 是 T16(上一战役)刚交付的礼金门槛,**跟着改口径,不是删**。

### 3.4 返水规则页

新页 `src/app/admin/rebate-rules/`,权限 `settings.manage`,菜单在**游戏管理组**(PRD D-13)。
内容(PRD §3.3):模式全站二选一(矩阵 / 阶梯)· 网格 · **每行结算方式**(实时 / 日结,存 `rebate.settleMode[venueKey]`,默认日结)· 日封顶页脚 · 领取门槛(沿用 `vip.rebateClaimMinCents`,已在此页)· 排除名单 · **返水独立开关**。

**两条硬规则**:
- **矩阵 → 阶梯切换时,若有场馆行配着实时结算 → 拒绝切换并列出这些行**(PRD 审查 #5);切换后另一套数据**保留不生效**。
- **VIP 未开启的租户**:全员按 VIP0 取值,页面提示「VIP 未开启,只有 VIP0 列生效」(PRD 审查 #12)。

**页面规矩**(`.claude/rules/admin-design.md`,T05 刚踩过):每列写 `width` 且取自 `src/lib/adminColumnWidths.ts` 档位、
`scroll.x` == 列宽之和、**新页面 = 菜单 + 图标同批**、拒绝抛 `DomainError` 子类、
**给运营看的字符串里不许有 markdown `**`**(antd 会显示成字面星号,T05 当场被守卫抓到)、
**新后台页要么服务端直出首屏、要么进豁免表**(`test/adminFirstPaint.test.ts`)。
⚠️ T05 发现那条既有守卫**只判目录名在不在集合里**,不判真的直出了 —— 它另钉了一条判真事实的,照它的写法。

**收尾比稿**:实机与原型并排看过再说「已按原型」。T05 是本项目第一次真做(在同一个无头浏览器里渲染原型),照它的做法。

### 3.5 六个 E2E 夹具改写

```
grep -n "gamePlane" scripts/e2e-cryptogame.ts scripts/e2e-lottery.ts scripts/e2e-promo-wiring.ts scripts/e2e-rewards-concurrency.ts scripts/e2e-round-reversal.ts scripts/e2e-settle-batch.ts
```
**归宿清单(T01 交付)第 3 节已逐条写好换成哪种场馆行**,照它做,别自己重新设计:
`docs/campaigns/2026-09-07-返水按场馆定价/task-01-归宿清单.md`

⚠️ 清单里写着「谁来改 = T03」——**那是清单写的时候按旧计划排的,实际归本单**(T03 只做系数、默认 100%,夹具那时不会红)。

**指挥官已定死那四条 `default` 夹具换哪个一级**(它们下注在哪就是哪,查过了):
| 夹具 | 下注游戏 | 换成 |
|---|---|---|
| `e2e-promo-wiring.ts:65` | `dice` | `vendorKey='inhouse' + categoryKey='inhouse'` |
| `e2e-rewards-concurrency.ts:274` | `dice` | 同上 |
| `e2e-settle-batch.ts:66` | `dice` | 同上 |
| `e2e-round-reversal.ts:28/32` | `cg:x` | `vendorKey='cryptogame' + categoryKey='cryptoindex'` |

⚠️ **`e2e-round-reversal` 那两处是同一个 (厂商, 一级),而场馆表对它有唯一约束** —— 一行实时一行日结**建不出来**。
先看清那两处是不是两个不同的夹具租户;是就各建各的,不是就改成「同一行改结算模式跑两遍」。**这一条我没验,标为「未验证 · 推断」,你自己看。**

### 3.6 顺手做 D-23(战役裁决)

生效值总览的接口要 `games.manage`,而它所在的旧页准入是 `settings.manage` ——
只持后者的运营看到的曾是「共 0 款,全部已归属」(T05 已改成显式报错)。
**裁定:放开成「两把钥匙任一」**。理由:只读诊断面、不发钱;PRD §3.7 唯独这一行漏写权限;
两个角色都真的需要它;它是「未归属 = 不返水 + 打码 0%」的唯一信号面,被权限挡住等于闸没人看得见。
落点:`src/app/api/admin/game-plane/effective/route.ts` 的 `adminScope`。**本单顺手做,别单开单。**

## 4. 完成判据

引用 PRD §4 条目编号。⚠️ **PRD §4 的「权限」那条有错**(战役勘误 E-4):它写「场馆页与返水页 `settings.manage`」,
而 D-13 / §3.7 / §5 都写场馆页 `games.manage`。**以 D-13 为准**,返水页确实是 `settings.manage`。

- [ ] **PRD §4「矩阵物化逐位等价」的读侧那半**:给一个租户建好场馆行与矩阵后,每款游戏的返水生效值与改动前**逐位相同**。(整份对照报告是 T06,本单只验读侧算得对。)
- [ ] **PRD §4「阶梯按场馆」**:两个场馆各自的门槛各自生效;**同一玩家当日两个场馆各落各档**。
- [ ] **PRD §4「排除名单」**:进返水排除名单的游戏 —— 算流水、打码进度照推、**返水为 0**。
- [ ] **PRD §4「没有兜底」**:一款不落任何场馆的游戏**不计提**(不是落进一个叫 `default` 的桶)。
- [ ] **PRD §4「切换定价模式」**:有场馆行配着实时结算时,矩阵→阶梯**被拒并列出那些行**;改成日结后可切;切回矩阵原数据仍在。
- [ ] **PRD §4「日返上限只有一处可改」**:返水页改完保存,再去 VIP 页保存等级表,**日返上限不被打回**;VIP 等级表没有那一列。**这条要真的两页各存一次**。
- [ ] **PRD §4「zod ↔ 类型」**:`rebate` 块逐键守卫,**证伪(加键不加 zod → 红)**。
- [ ] **返水独立开关**(PRD D-1):关掉返水 → 停止新计提,**已计提可领取照常**;VIP 总开关关掉**不再连带停返水**。
- [ ] **分桶键真的变了**:新计提行的 `groupKey` 是 `rt:<场馆key>` / `dy:<场馆key>`;历史行**不回填**、玩家返水明细靠 `groupName` 快照照旧显示。
- [ ] **六个 E2E 夹具全绿**,且**每个夹具的断言仍然承重**(改夹具时别顺手把断言放松;`e2e-rewards-concurrency` 尤其别把并发降成串行 —— 那是它唯一的价值)。
- [ ] **D-23 做了**:只持 `settings.manage` 的操作员能看到生效值总览。真登一次验。
- [ ] **`rebate.ts` 零改动**(`git show --stat` 自证)。
- [ ] 收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 全绿,**用 `; echo "EXIT=$?"` 收尾,不许接 `head`**。
- [ ] 守卫**写完立刻证伪**;证伪前 `cp` 一份**当时那一刻**的备份,**恢复命令里不许出现 `git`**。
- [ ] **页面做完当场浏览器实机** + **比稿**;实机证据写页面文案原文 / DOM 断言 / 账本分录(截图可选,这环境产不出 PNG)。

## 5. 文件触碰面

```
src/app/api/admin/tenant/route.ts        ← rebate 块 zod + 合并逻辑
src/app/admin/rebate-rules/              ← 新建(页面)
src/app/admin/vip/VipForm.tsx            ← 删日返上限列 + 留指路 + 开关旁提示
src/lib/rebateAccrual.ts                 ← 分桶键改场馆 + 读场馆费率(系数别碰,T03 已做)
src/lib/vipConfig.ts · vipStipendSpec.ts · playerRewardsSpec.ts   ← 日返上限取值处
src/app/(member)/vip/VipCenter.tsx · shared.tsx                   ← 玩家端日返上限展示
src/lib/permissions.ts · AdminShell.tsx  ← 新页进菜单 + 图标
src/app/api/admin/game-plane/effective/route.ts  ← D-23 放开权限
scripts/e2e-{cryptogame,lottery,promo-wiring,rewards-concurrency,round-reversal,settle-batch}.ts  ← 六个夹具
scripts/bench-play.ts                    ← 日返上限
test/                                    ← zod 逐键守卫 + 分桶守卫 + vipStipendGate 跟改
docs/                                    ← 见第 6 节 ⑥
```
**不许出现在提交里**:`src/lib/rebate.ts`(PRD 定为不动)· `gamePlane.ts` 的打码与经验部分 · `venueSpec.ts` / `venues.ts`(T01 的)· `turnoverCoef.ts`(T03 的)· `admin/venues/`(T05 的)。

**并行**:本单单独派,**当前没有别的战役单在跑**。但主树常有战役外的会话在写 —— 见第 6 节。

## 6. 规矩摘要

① 提交只 `git add` 自己动过的路径,**禁 `git add -A` / `.`**;② **`git commit` 前先 `git diff --cached --stat`**,逐条确认每个路径都是你的;③ 验证与证伪一律在**独立 worktree**,主树别人的在途文件一个不许动(**含 `git stash`**);④ 报「推没推」前先 `git fetch`。

**本单专属**:
⑤ **worktree 清理只用 `git worktree remove --force`,绝不对 worktree 路径跑 `rm -rf`**(尤其**带尾斜杠** —— 带斜杠会穿过 `node_modules` 软链删到主树真目录)。2026-09-07 主树 `node_modules` 被清空过一次,成因未证实,这条是收紧。
⑥ **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**;在途的不碰,退回收口单 T08。CHANGELOG 归 T08,别自己写。
⑦ **动 `rebateAccrual.ts` 前读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`** —— 这是资金路径,幂等锚、日封顶锁、冲正记欠一个都不许动。
⑧ **新增/改字段前先跑一条血缘 grep**,并**逐个命中点标注「取值」还是「判据」**(本战役教训 L-28:T02 那单差点因此删掉运营删分类的能力,而全绿)。日返上限那 13 处尤其要这么过一遍。

## 7. 验收方式

- 指挥官**对着提交核**(协议 §6 / L-16):干净 worktree 检出你的提交跑 typecheck + `npm test` + `docs:check`,`git show --stat` 数新增文件。**新文件记得 `git add`**。
- **页面由 PO 实机看**。
- **A 阶段关卡验收**在 T08 之后,考纲 = plan §1 十条 + PRD §4 全表(**§4 权限那条按勘误 E-4 修正**)。
- 条款就是第 4 节。

## 回报请写清
1. 逐条对第 4 节自评(满足/不满足 + 证据);2. 每条守卫的证伪记录;3. **实机证据 + 比稿结论**;
4. **3.5 里那条标「未验证 · 推断」的**(`e2e-round-reversal` 两处是不是同一个租户)你验出来是什么;
5. 触碰面与第 5 节的差异 —— 派单漏了是指挥官的问题,当场说,**别默默扩大范围**;
6. **这一单是不是太大了** —— 觉得该拆就说,拆单是指挥官的事;
7. **自曝**:这轮踩的坑,没有就明写「这轮没有」。
