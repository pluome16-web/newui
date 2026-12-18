# T06 · 返佣漏斗别再把全租户的人拉进内存(#13)

> 战役:`docs/campaigns/2026-09-04-增长与忠诚修复/plan.md` · 路:乙(与甲路 T07 并行,文件无交集)
> **前置**:第 0 步先把 T04 提交掉、把那条废弃分支删掉(PO 2026-09-05 已批)。

## 0. 第一步:收尾上一张单(两件事,都已由 PO 拍板)

### 0.1 提交 T04 —— **有一个文件只能带走自己那一块**

10 个路径整文件带走:
```bash
git add src/lib/gamePlane.ts src/lib/vipView.ts src/lib/rebateLabelSpec.ts src/lib/rebateLabels.ts \
  src/app/games/providers.ts "src/app/api/vip/rewards/route.ts" test/gameVendorLevel.test.ts \
  docs/modules.md docs/change-map.md docs/CHANGELOG.md
```

`test/gameHall.test.ts` **不许整文件 `git add`**(裁决 D-18)。取证:
```
git diff -U0 -- test/gameHall.test.ts | grep "^@@"
```
→ 四块:`@@ -37,0 +38,11 @@` · `@@ -41,2 +52,2 @@` · `@@ -130,0 +142,67 @@` · `@@ -342 +420,4 @@`
**只有最后一块(4 行,`DISPLAY_ONLY` 里加 `rebateLabels.ts`)是 T04 的**;前三块共 80 行是
第三个会话正在写的(剥块注释被行注释里的 `/*` 骗到那条)。

**但也不能不带** —— 不带的话 HEAD 会红:提交进去的 `rebateLabels.ts` 引了厂商模块,
而豁免表里那一条正在这个文件里。

做法:把最后那一块导成 patch 再 `git apply --cached`(**不要 `git add -p`**,交互式在这个环境跑不了):
```bash
git diff -- test/gameHall.test.ts > /tmp/gh.patch   # 然后只保留最后一个 @@ 块,其余删掉
git apply --cached /tmp/gh.patch
```
**暂存完先自查**:`git diff --cached --stat -- test/gameHall.test.ts` 应显示 **4 insertions 左右**,
不是 84;`git diff -- test/gameHall.test.ts`(未暂存那半)应仍有前三块。

提交信息:
```
T04:运营配的自建二级返水费率,玩家表里终于有这一行(审计 #3 + #10)

返水比例表的行来源改成「所有配了费率的层」按层枚举,加一层会编译期报错;
比例表与明细共用同一本名册,厂商行不再一边「Red Tiger」一边「REDT」,
自建二级不再显示数据库 id。守卫从「按层各写一条」改成从定价链数出层再逐层断言。

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
```
**只提交,不推远端。**

### 0.2 删掉废弃分支

```bash
git branch -D claude/keen-pike-5dd80e
```
理由(裁决 D-17):那条分支的 `/account` 是裸 `<MemberHeader>`,移动端会出现**可见大标题**,
而 **PO 2026-09-05 明确定的是「不加可见大标题,只补一个读屏用的隐藏标题」** ——
工作树里(现已在 master)的版本才是对的。分支里没有任何工作树里没有的东西。
取证:`git show claude/keen-pike-5dd80e:"src/app/(member)/account/page.tsx" | grep -c sr-only` → `0`。

---

## 1. 背景(零上下文可读)

后台的**返佣漏斗**(运营看「邀请了多少人 → 多少人充值 → 多少人在玩 → 多少人产生了佣金」)
每打开一次,都会把**整个租户所有被推荐的用户**一次性拉进内存,再拿这份 id 列表去五张表里
做超大 `IN` 查询,**无分页、无上限**。

取证:
```
sed -n '592,606p' src/lib/referrals.ts
```
→ ```
  const referred = await prisma.user.findMany({
    where: { tenantId, referredById: { not: null } },
    select: { id: true, referredById: true },
  });
  const refereeIds = referred.map((r) => r.id);
  ...
    refereeIds.length ? prisma.depositOrder.groupBy({ ... userId: { in: refereeIds } ... }) : ...
```
五张表:`DepositOrder` · `GameRound` · `ProviderTransaction` · `LotteryBet` · `ReferralEarning`。

按 10 万日活的规模目标,第一步就是十万行进内存,而最终只需要「每个推广人几个人、几笔」。
**现在没有真实负载,所以它不会报错、也不会慢** —— 这正是它能活到今天的原因。

## 2. 范围

### 2.1 照隔壁已经改过的手法下推聚合

**同一个文件里就有参照实现** —— `sweepReferralMilestones` 2026-08-25 已经这么改过了。取证:
```
sed -n '512,527p' src/lib/referrals.ts
```
→ ```
    // ①+② 有效邀请数按推广人聚合,**一条查询下推数据库**(批四 ③,2026-08-25)。
    // 此前是三步内存活:拉全租户全部推广关系对 → 再查哪些下线充值过 → 内存里数 ——
    // 10 万用户量级时第一步就是十万行进内存,而最终只需要"每个推广人几个有效邀请"。
    // 口径与原实现逐位等价:有效邀请 = ... (EXISTS 与「groupBy 后 Set 命中」是同一个谓词)
    const grouped = await prisma.$queryRaw<Array<{ referrer: string; n: bigint }>>`
      SELECT u."referredById" AS referrer, count(*)::bigint AS n
      FROM "User" u
      WHERE u."tenantId" = ${tenant.id} AND u."referredById" IS NOT NULL
        AND EXISTS ( SELECT 1 FROM "DepositOrder" d WHERE ... )
      GROUP BY u."referredById"`;
```

**照它写**:结果行数 = 有下线的推广人数,比「全部推广对」低一个量级。

### 2.2 口径必须逐位等价(这是本单最容易出错的地方)

改完之后,漏斗上的四个数字**一个都不许变**。三条:
- **「活跃」是三个来源的并集**(`GameRound` ∪ `ProviderTransaction{type:'BET'}` ∪ `LotteryBet`)——
  少一源的形态是**纯彩票玩家显示为「没投过注」**,源码注释里写着这是 H7 修过的;
- **`EXISTS` 与「`groupBy` 后 Set 命中」是同一个谓词** —— 换写法不换口径;
- **每条新查询都要带 `tenantId`**(`tenantScopeGuard` 扫得到)。

### 2.3 单测:口径要能真跑,不是 grep 源码

判定口径抽进**无 IO 的纯模块**并加单测(纪律 ②ˣ:grep 能证明某个符号出现过,
永远证明不了它此刻指的是什么)。**纯 SQL 那部分测不了就测装配层** ——
至少要有一条用例喂真实数据形状,断言四个数字。

### 2.4 明确不做

- **不改漏斗的产品口径**(哪四个数、怎么定义「活跃」)—— 只改怎么算出来。
- **不加分页/上限到接口上** —— `perReferrer` 的行数由推广人数决定,不是用户数;
  真要限它是产品决定,本单不做。
- **不碰返佣的计提与冲正**(`reverseReferralForRound` 等,T02 刚落地)。
- **不碰 `sweepReferralMilestones`** —— 它已经改好了,是参照物不是改造对象。
- 不碰玩家端任何文件。

## 3. 交付物

| 交付物 | 路径 |
|---|---|
| T04 的提交 + 删分支 | 一条 commit(11 个路径,其中 `gameHall.test.ts` 只带 4 行) |
| 漏斗下推 | `src/lib/referrals.ts` |
| 口径纯层 + 单测 | 新纯模块(如 `referralFunnelSpec.ts`)+ 测试 |

## 4. 完成判据

- [ ] **第 0 步自查**:`git show --stat HEAD` 恰好 11 个路径,且 `test/gameHall.test.ts` 只有 4 行左右;
      第三个会话的 80 行**仍在工作区未暂存**;`git branch --list claude/keen-pike-5dd80e` 为空。
- [ ] **口径不变**:改前改后,同一份数据下漏斗四个数字**逐位相同**(拿真库或夹具各跑一次对照)。
- [ ] **三源并集还在**:构造一个只玩过六合彩的被推荐人 → 他仍算「活跃」。
      **拆掉彩票那一源 → 用例必须红**(证伪)。
- [ ] **不再全量进内存**:`findMany` 拉全部被推荐用户那一步已消失;新写法的返回行数 = 推广人数量级。
- [ ] **隔离**:每条新查询带 `tenantId`;`test/tenantScopeGuard.test.ts` 通过。
      ⚠️ 裸 SQL 不被守卫扫到,**要自己确认**每条 `$queryRaw` 的 where 里有 `tenantId`。
- [ ] **口径有行为断言**,不是 grep 源码。
- [ ] 收尾:`npm run typecheck && npm test` 绿 + `npm run docs:check` 绿。
      ⚠️ **判退出码,别用 `head` 看输出**(npm banner 正好占满前 3 行)。

## 5. 文件触碰面

```
src/lib/referrals.ts
新增:src/lib/referralFunnelSpec.ts(或同类命名)+ 对应测试
+ 第 0 步提交的那 11 个路径
```

**甲路 T07 同时在跑**,触碰面是 `providerRoundGap.ts`(新)· `admin/services/ServicesClient.tsx` ·
`analyticsQuery`/报表侧 —— **无交集**。第三个会话在写 `test/gameHall.test.ts` 的前三块、
`src/components/games/*`、`src/app/games/launch/*` —— **不要碰**。

## 6. 规矩摘要

1. **禁 `git add -A` / `git add .`**;第 0 步那 11 个路径按上面写死的来,其余一个不碰。
2. **不动 schema**,不跑 `db push` / `prisma generate`。
3. 验证与证伪**一律在独立 worktree**;主树里别人的在途文件一个都不许动,**含 `git stash`**。
   ⚠️ 独立 worktree 里没有 `node_modules` 与 `.env`,`npx` 会顺着往上解析用到主检出的二进制 —— 心里有数。
4. **构建前先看有没有别的会话在跑 `deploy` / `next build`**(`ps aux | grep next`)。
5. 报「推没推」前先 `git fetch`。**本单不推远端。**
6. 证伪:`cp` 备份与证伪修改**写在同一条命令里**,恢复那条命令里**不许出现 `git`**;
   每次各自备份、用完即弃;**构建与证伪串行**。

**敏感目录 rule**:`.claude/rules/multi-tenant-isolation.md`(裸 SQL 的租户条件)·
`.claude/rules/change-discipline.md`(「规模 = 极小」那一行讲的正是这条)· `src/lib/CLAUDE.md`

## 7. 验收方式

- **本单自验**:第 4 节逐条;口径对照要贴出改前改后的四个数字。
- **指挥官核实**:提交的路径数与 `gameHall.test.ts` 的行数,逐条复查(不信转述)。
