# T14 · 客服要能答「他上周三那笔月俸禄到底发了没」(T08 的后半)

> **战役外附带项**(PO 2026-09-05 定「补」)。放本目录只为不丢,**不阻塞战役收口**。
> 单任务,不走 PRD。前置:T08 已完成并提交(`db8f608`)。

## 1. 背景(零上下文可读)

T08 给后台 360 抽屉加了「奖励」块,客服现在看得到 VIP 的**规则** ——
「这个档位周俸禄 $2、每周三结算、上周期要打满 $200」。

**但看不到实际发放**:他上周三那笔到底发了没?发了的话打码走到哪了?转成可提现了吗?
客服只能答「可能是活跃门槛没够」,答不出「实际发了没」。

原因是那份流水**没有被抽成函数**,它内联在玩家路由体里。取证:
```
grep -rn "vipReward.findMany" src/lib/ src/app/api/vip/
```
→ `src/app/api/vip/rewards/route.ts:24:      prisma.vipReward.findMany({ where: scope, orderBy: { createdAt: 'desc' }, take: 90 }),`
(`src/lib/vipRewards.ts:362` 那处是补发巡检在用,不是展示面)

而 T08 的取数层**只准调玩家侧的读函数、不准自己查库** —— 那是它守着的红线,不能为了这一块破例。
所以本单要做的是:**把那段映射抽成共享函数,玩家路由与后台抽屉两边同调。**

## 2. 范围

### 2.1 把礼金流水的映射抽成共享函数

现在内联在 `src/app/api/vip/rewards/route.ts` 里,形状取证:
```
sed -n '20,50p' src/app/api/vip/rewards/route.ts
```
它做的是:查 `VipReward`(近 90 条)→ 收集 `grantId` → 关联查 `RewardGrant`
(`status` / `wageringProgressCents` / `wageringRequiredCents` / `convertedCents`)→ 合并成展示行。

**抽成一个函数**(建议 `src/lib/vipRewardHistory.ts` 或并进 `vipView.ts`,你判断),
**玩家路由改调它,不许保留第二份实现。**

> ⚠️ **本单的红线**:抽完之后**玩家侧的返回内容必须逐位不变** —— 这是玩家看得见的页面,
> 抽函数是重构不是改需求。改动前后各取一次同一个玩家的响应,**逐位比对**。

### 2.2 后台抽屉接上这一块

`src/lib/adminPlayerRewards.ts` 调那个新函数,`Profile360Drawer.tsx` 的「奖励」块里
加「已发放礼金」一段。**不许在后台重算任何一个数**。

T08 已经把这条从能力上封死了:取数层**只准有一次数据库查询**(判租户归属),取证:
```
grep -cE "prisma\.[a-zA-Z]+\.(findMany|findFirst|findUnique|count|aggregate|groupBy)" src/lib/adminPlayerRewards.ts
```
→ `1`。**新函数自己去查库是对的,但取数层不许多出第二次直查。** 守卫会红,别改宽它。

### 2.3 客服真正要的三个答案

那一段至少要说清:
- **发了没**(哪一天、哪一档、多少钱);
- **打码走到哪**(进度 / 要求,`RewardGrant` 里现成有);
- **转没转成可提现**(`convertedCents` / `status`)。

金额一律走 `money.ts`,不许自己拼 `$`。

### 2.4 明确不做

- **不改发放逻辑、不改打码规则、不加补发按钮** —— 本块只读。
- **不动 T08 那三块**(返水 / VIP 规则 / 签到)的现有内容与空态。
- **不碰 `vipRewards.ts` 的补发巡检与俸禄结算**(T05 刚落地;而且 T09 收口单此刻可能正在改
  该文件第 112 行的金额格式化 —— **开工前 `git status` 查它在不在别人手里**)。
- 不做「按时间范围筛选」之类的扩展;90 条够客服用了,不够再说。

## 3. 交付物

| 交付物 | 路径 |
|---|---|
| 共享函数 | `src/lib/vipRewardHistory.ts`(新)或并进 `vipView.ts` |
| 玩家路由改调 | `src/app/api/vip/rewards/route.ts` |
| 后台取数 + 展示 | `src/lib/adminPlayerRewards.ts` · `src/app/admin/users/Profile360Drawer.tsx` |
| 守卫 | 「只有一份实现」+「后台不重算」+ 逐位同源 |
| 实机证据 | 文字证据即可(同一个玩家两边的流水行逐位对照) |

## 4. 完成判据

- [ ] **玩家侧零变化(证伪方向)**:抽函数前后,同一个玩家 `/api/vip/rewards` 的响应**逐位相同**。
- [ ] **只有一份实现**:玩家路由不再自己拼那段映射;**把共享函数删掉 → 两边都编译不过**。
- [ ] **同源**:同一个玩家,后台看到的礼金流水与玩家端**逐位相同**(至少 5 行,含一条未打码完成的)。
- [ ] **后台不重算**:`adminPlayerRewards.ts` 的直查次数仍是 **1**;加一次 → 守卫红(**证伪**)。
- [ ] **三个答案都在**:发了没 / 打码走到哪 / 转没转成可提现。
- [ ] **金额口径**:走 `money.ts`;`test/usdDisplayGuard.test.ts` 通过。
- [ ] **空态**:这个玩家一笔礼金都没发过时,说得出是哪一步(没到档 / 没达活跃门槛 / 租户没开 VIP),
      **不许裸「暂无数据」**。
- [ ] **隔离 / 权限**:沿用 T08 的租户作用域与权限,不新开权限键。
- [ ] 🖥 **实机**:打开一个真有礼金记录的玩家的抽屉,那一段渲染正常、零 console 报错。
- [ ] 收尾:`npm run typecheck && npm test` 绿。
      ⚠️ **判退出码,别用 `head` 看输出**(npm banner 正好占满前 3 行)。
      ⚠️ `docs:check` 此刻本来就可能是红的(别的会话未提交的新文件)——**先查归属再决定修不修**。

## 5. 文件触碰面

```
src/lib/vipRewardHistory.ts   (新)
src/app/api/vip/rewards/route.ts
src/lib/adminPlayerRewards.ts
src/app/admin/users/Profile360Drawer.tsx
新增/扩守卫文件
```

⚠️ 同时在跑:**T09 收口**(改 `referrals.ts` / `vipRewards.ts` 的金额格式化 + 多份文档)·
**T13 签到开关**(改 `checkin.ts` / `MemberMenu.tsx` / `CheckinStrip.tsx` 等)。
与本单**无交集**,但开工前仍要 `git status` 逐个确认。

## 6. 规矩摘要

1. **禁 `git add -A` / `git add .`**;只 add 自己动过的路径。不认识的路径一个都不碰。
2. **不动 schema**,不跑 `db push` / `prisma generate`。
3. 验证与证伪**一律在独立 worktree**;主树里别人的在途文件一个都不许动,**含 `git stash`**。
4. **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回并写明。
5. `docs:sync` 只在自己新增了 lib/路由文件时跑 —— 别人在途的新文件会被写进文档,归属会乱。
6. 报「推没推」前先 `git fetch`。**只提交,不推远端**(PO 2026-09-05 明确:本轮一律不推)。
7. 证伪:`cp` 备份与证伪修改**写在同一条命令里**,恢复那条命令里**不许出现 `git`**;
   每次各自备份、用完即弃;**构建与证伪串行**。

**敏感目录 rule**:`.claude/rules/admin-design.md` · `.claude/rules/money-and-ledger.md` ·
`.claude/rules/multi-tenant-isolation.md`

## 7. 验收方式

- **本单自验**:第 4 节逐条;「玩家侧零变化」与「后台不重算」两条各贴一次证伪结果。
- **指挥官核实**:直查次数仍是 1 · 玩家侧响应逐位不变 —— 这两条我会亲自查。
