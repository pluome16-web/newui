# T03 · 有效投注系数(块 A)

> 战役 plan:`docs/campaigns/2026-09-07-返水按场馆定价/plan.md` · PRD(冻结,别改):`docs/prd/2026-09-07-rebate-venue-split.md` §3.1
> **前置 T01 已完成**(提交 `de2dce3`)。本单与 T02 / T05 **可并行**。

## 1. 背景

返水、打码贡献、VIP 成长值这三件事今天各有一套「这笔注算多少流水」的口径,对不上账。
PO 定的新做法:**「算不算流水」只定一次** —— 每款游戏一个**有效投注系数**(0–100%,默认 100%,只存例外),
三个消费方**都**乘它。系数 0 = 该游戏整个不算流水。

本单只做**系数本身 + 返水这一路的接线**。打码那一路在 B 阶段、成长值那一路在 C 阶段各自接。
**「三方共读」这条验收要到 C 阶段才能整体验完**,本单只验返水那一方(见第 4 节)。

## 2. 范围 + 明确不做

### 做
1. 纯层 `src/lib/turnoverCoef.ts`(默认 100%,只存例外)。
2. `Tenant.config.turnoverCoef` 的 zod + **逐键守卫** + **新路由**(见 3.2,战役裁决 D-20)。
3. 游戏目录页加系数列(权限 `games.manage`),列表默认只显示非 100% 的行,带「共 N 款 · 例外 M 款」。
4. `rebateAccrual.ts` 计提时**乘系数**。

### 明确不做
- **不改分桶键**。`RebateSettlement.groupKey` 这一轮仍是旧语义,改它是 **T04**。
- **不改任何 E2E 夹具**。那六个写 `config.gamePlane` 的夹具在 T04 才会红(本单系数默认 100%,行为不变),归宿清单已把它们排给 T04。
- **不碰打码与成长值**(B / C 阶段各自接系数)。
- 不做页面以外的后台改动(场馆页是 T05)。

## 3. 交付物

### 3.1 纯层 `src/lib/turnoverCoef.ts`

照 T01 的 `venueSpec.ts` 形状写:**无 IO、不 import 任何带 `server-only` 的模块**。

⚠️ **一条理由更正(重要)**:T01 派单里说「引了带 `server-only` 的模块,`tsx --test` 下整个测试文件一条断言都不跑」——
**这条机制今天已经不成立**,T01 执行会话当场证伪了它。取证:
```
grep -n '"server-only"' package.json          # → "server-only": "file:vendor/server-only"
git ls-files | grep server-only                # → vendor/server-only/{index.js,package.json} 已跟踪
```
仓库自 2026-08-05(`ae9497c`)起把 `server-only` **vendor 成空实现**并提交进仓库,所以干净 checkout 上也是空实现。

**结论没变,理由变了**:纯层仍然不许引 `gameCategories.ts` / `games.ts` —— 真正承重的是
**那几个模块的引用链上有 `prisma`**,拉进来纯层就不再是纯的、断言要连库跑。按这条理由写注释,
**不要照抄那句已经作废的机制说明**(把没验证的话钉进守卫等于给它上锁)。

### 3.2 zod + 逐键守卫 + 新路由(战役裁决 D-20)

**为什么要新路由**:PRD 把系数列的权限定为 `games.manage`,但 `Tenant.config` 今天**只有 `settings.manage` 写得动**。取证:
```
grep -n "adminScope(" src/app/api/admin/tenant/route.ts
```
→ `23:` 与 `295:` 两处都是 `adminScope('settings.manage', { tenantOnly: true })`。

照 `custody` / `mail` / `support` 的先例**新开一条路由** `src/app/api/admin/turnover-coef/`,
用 `games.manage`,内部调 `updateTenantConfig` 回调**只改自己那一块**。取证有先例:
```
grep -rl "updateTenantConfig" src/app/api
```
→ **7 个路由文件**各自调它(`custody` / `mail` / `support` / `user-profile` / `tenant/logo` / `tenants/[id]/config` / `tenant`)。
所以「`Tenant.config` 只有一个写入口」这条铁律**约束的是函数不是路由**,新开路由不破它。

**zod 与逐键守卫**照现成先例写:
```
sed -n 268,278p src/app/api/admin/tenant/route.ts     # providerLimits 那段注释就是这条教训的现场
ls test/providerLimitsSpec.test.ts test/loginAlert.test.ts
```
`z.object()` **默认剥掉未声明的键、不报错不警告** —— 运营改了、界面显示改了、值被静默丢弃(2026-08-06 提现三键实撞)。

### 3.3 游戏目录页系数列

页面落点:
```
ls src/app/admin/games/ src/app/api/admin/games/
```
→ `admin/games/{GamesClient.tsx,page.tsx}`;API 已有 `[code]` / `bulk` / `catalog` / `category` / `delist` / `enabled` / `route.ts`

⚠️ **这个页面另一个会话正在动**(2026-09-07 实测 `GamesClient.tsx` 与 `adminGameListSpec.ts` 是别的会话的在途文件)。
**开工前先 `git status` 查一次**;还在途就先做 3.1 / 3.2 / 3.4,页面这半等它落地,并在回报里写明。

后台页规矩(`.claude/rules/admin-design.md`):每列都要写 `width` 且取自 `src/lib/adminColumnWidths.ts` 档位、
`scroll.x` = 列宽之和、金额/时间/状态走共享外壳、**拒绝抛 `DomainError` 子类不抛裸 `Error`**。

### 3.4 计提乘系数

```
grep -n "server-only" src/lib/rebateAccrual.ts        # → 1:import 'server-only';(服务层,正常)
grep -rln "accrueRealtimeRebate(" src                  # → src/lib/promoSubscribers.ts(唯一外部调用点)
```
**顺序按 PRD §3.3**:系数 → 返水排除名单 → 场馆费率 → 日封顶。本单只做**第一步**,后三步是 T04。
**系数不回溯**已计提(PRD §4)。

## 4. 完成判据

- [ ] **默认 100%、只存例外**:没配过系数的租户,计提金额与改动前**逐位相同**(拿一个真实夹具跑一次对照)。
- [ ] 某游戏系数 50% → **返水计提减半**;系数 0 → 该游戏返水为 0。
- [ ] **系数不回溯**:改系数后,改前已计提的返水不变。
- [ ] **zod 逐键守卫**:类型里每个键都必须在 zod 里出现;**证伪(加一个键不加 zod → 红)**。
- [ ] **权限真的对**:只持 `games.manage`(无 `settings.manage`)的操作员**能保存系数**;只持 `settings.manage` 的**不能**。这条要真调一次接口验,不能只看代码。
- [ ] **运营点得到**:系数列有入口、能改、改完刷新还在(合入清单第 3 条)。
- [ ] **这个字段真的有人读**:`grep` 消费方,能指出计提里读它那一行(合入清单第 5 条)。
- [ ] **分桶键零变化**:`RebateSettlement.groupKey` 的写入语义本单不动(`git diff` 自证)。
- [ ] 收尾:typecheck / test / docs:check 全绿,`; echo "EXIT=$?"` 收尾,**不许接 `head`**。
- [ ] 守卫**写完立刻证伪**;`cp` 当时那一刻的备份,**恢复命令里不许出现 `git`**。
- [ ] **页面做完当场浏览器实机**(`docs/operations.md`「后台页面的实机验收」),不攒到最后。实机证据写**页面文案原文 / DOM 断言 / 账本分录**(截图可选,这个环境产不出 PNG)。

## 5. 文件触碰面

```
src/lib/turnoverCoef.ts                  ← 新建(纯层)
src/app/api/admin/turnover-coef/route.ts ← 新建(games.manage,D-20)
src/app/api/admin/tenant/route.ts        ← 加 turnoverCoef 的 zod
src/lib/rebateAccrual.ts                 ← 只加「乘系数」这一处
src/app/admin/games/GamesClient.tsx      ← 系数列 ⚠️ 别的会话在途,先查
src/app/api/admin/games/*                ← 系数列的取数/存数
test/                                    ← 纯层单测 + 逐键守卫
docs/product-architecture.md             ← 新增路由 → 路由计数 +1(docFacts 在数)
```
**不许出现在提交里**:`gamePlane.ts` · `gameCategories.ts` · `venues.ts` / `venueSpec.ts`(T01 的,别改)· 任何 `scripts/e2e-*.ts`(夹具归 T04)· `admin/venues/`(T05 的)。

**并行**:T02 与 T05 同时在跑。T02 碰 `catalog.ts` / `cronDegraded.ts` / `venues.ts`;T05 碰 `admin/venues/` / `game-plane` / `permissions.ts` / `AdminShell.tsx`。**都与本单无交集** —— 你若发现要碰,停下来问 PO。

## 6. 规矩摘要

并行四条(同 T02 第 6 节 ①–④)+ 本单专属:
⑤ **新增路由要回写 `docs/product-architecture.md` 的路由计数**(`docFacts` 守卫在数,不改会红)。
⑥ **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**;在途的不碰,退回 T08。
⑦ 动 `rebateAccrual.ts` 前读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md` —— 这是资金路径。

## 7. 验收方式

指挥官**对着提交核**(worktree 检出跑 typecheck + `git show --stat` 数新增文件)。
**页面那半由 PO 实机看**。条款就是第 4 节。

## 回报请写清
1. 逐条自评;2. 证伪记录;3. **实机证据**(文案原文 / DOM 断言);4. 触碰面差异;5. **自曝**(没有就明写)。

---

## ⚠️ 开工前必读:本单要改的文件里,有几个**此刻是别的会话的在途改动**

2026-09-07 17:5x 指挥官实测(`git status --porcelain`),与本单触碰面相交的在途文件:

| 文件 | 在途内容 | 对你的影响 |
|---|---|---|
| `src/lib/permissions.ts` | 别的会话在改菜单项名称(「游戏记录」→「游戏注单」,4 增 3 删) | T05 要在同一张菜单表里加一行 |
| `docs/product-architecture.md` | 别的会话已改(2 增 2 删) | T03 / T05 都要动路由计数 |
| `src/app/admin/games/GamesClient.tsx` · `src/lib/adminGameListSpec.ts` | 别的会话在改游戏目录页 | T03 的系数列长在这一页上 |
| `test/gameVendorLevel.test.ts` | 别的会话在改(5 增 2 删) | 它在本战役归宿清单上(A 阶段要删返水那几条) |
| `docs/features.gen.py` / `.xlsx` · `docs/handover-deployment.md` · `.claude/rules/admin-design.md` | 别的会话在改 | 收口单 T08 会碰 |

**做法(上一战役 D-18 实撞过,照那次的解法)**:

1. **开工前自己再跑一次 `git status --porcelain`** —— 上面这份是快照,几分钟就会变;
2. 这些文件**能不碰就不碰**;非碰不可时:
   - **绝不 `git add <整个文件>`**。那会把别人的改动一起提交,**归属全乱且零报错** ——
     本仓库实撞两次,一次某单的提交带走了另一单的全部工作;
   - 只暂存**你自己那一块**:`git diff -U0 -- <file> | grep "^@@"` 看清有几块,
     把属于你的那块导成 patch 再 `git apply --cached`;
   - **提交前 `git diff --cached --stat`**,逐条确认暂存区里每一个路径都是你的。
3. 如果某个文件在途改动太多、拆不干净,**退回收口单 T08 并在回报里写明**,别硬拆。
