# T07 · 把两个「看不见的缺口」变成看得见的数(#6 + D-5)

> 战役:`docs/campaigns/2026-09-04-增长与忠诚修复/plan.md` · 路:甲(与乙路 T06 并行,文件无交集)
> 依据 PRD:`docs/prd/2026-09-04-growth-audit-fixes.md` §3.4(**已定稿冻结**,D-4 = 宽限期 24h)

## 1. 背景(零上下文可读)

两个缺口,共同点是**它们不产生任何行,所以现有的补漏机制结构上发现不了**
(新缺陷类 **C-29 · 缺席的事实不产生证据**)。

**#6 · 三方「输光的局」可能永远不产生整局结算事件。** 返佣是按整局净亏算的,而净亏最大的
正是全输局 —— 那一局如果没有终结事件,返佣**一分不计**。取证:
```
grep -n "AnalyticsEvents.roundSettled" src/integrations/cryptogame/wallet.ts src/integrations/elitehubz/wallet.ts
```
→ `cryptogame/wallet.ts:349`(在**派彩函数体内**,没赢就不发)· `elitehubz/wallet.ts:459`
两家的暴露程度**不一样**,所以下面要求按供应商分开显示:
- **cryptogame 是结构性暴露** —— 事件只在派彩路径里发,全输局天然没有;
- **EliteHubz 有独立的「局已完结」动词**(不发钱也落行),它的缺口只在「对方不发 complete」时出现。

而现有的补漏 `promoBackfill` 是**按已有的 WIN 行反推**的,连行都没有的局它看不见。

**D-5 · 日结之后才到达的回滚,那部分返水不追** —— 这是 PO 2026-09-04 明确接受的。
**但接受的是「不追」,不是「看不见」。** T02 已经把计数产出来了,取证:
```
sed -n '/export async function noteReversalAnomaly/,/^}/p' src/lib/roundReversal.ts
```
→ 发 `reversal.anomaly` 事件,带 `rebateLateAfterDailySettle` / `rebateLegacySkipped` /
`effectFailures` 三个数。**现在没有任何界面在读它** —— 本单负责把它接到人眼前。

## 2. 范围

### 2.1 #6 · 新增只读判定 `providerRoundGap`

新增 `src/lib/providerRoundGap.ts`,**无 IO 判定与查询分离**(纯层可单测,别把口径埋进 SQL 里)。

- **口径**:某 `(provider, tenantId, userId, gameCode, roundRef)` 存在 BET 行,
  而 `AnalyticsEvent` 里从未出现该局的 `round.settled`;
- **宽限期 24 小时**(PRD D-4 已裁):只统计 `createdAt < now − 24h` 的局。
  短了会把正常的长局算成缺口,而**一行永远黄着等于没人看** —— 本项目已有的教训;
- **产出两个数**:缺口局数 · **缺口局的下注额合计**。后者才说得清「涉及多少钱的返佣没算」;
- **按供应商分开显示**,不许合并成一个数 —— 一家正常一家不正常会互相稀释,
  而上面写了两家的暴露机理根本不同。

### 2.2 D-5 · 迟到回滚的计数接到界面上

把 `reversal.anomaly` 的三个数接到同一个面上。**三个数各有各的含义,不要合并**:
- `rebateLateAfterDailySettle` —— 日结后到达的回滚,那部分返水没追(**接受项,但要可见**);
- `rebateLegacySkipped` —— 存量注(锚行没有 `grantedCents`)冲正时跳过;
- `effectFailures` —— 共用冲正件里某一样没撤成。**这一个不是接受项,它黄了就得有人查。**

### 2.3 落在哪一页

**服务状况页**:`src/app/admin/services/ServicesClient.tsx`。
**按现有权限,不新开权限键**(PRD §4)。

### 2.4 规模(这条别省)

`AnalyticsEvent` 是全平台事件表,按 10 万日活会很大。**「不存在对应 `round.settled`」这种
反连接查询天然贵。** 三条要求:
- 判定要**带时间窗**(不许全表扫历史);
- **确认走得上索引** —— 走不上就说清楚,别默默留一条全表扫的查询在每小时刷新的页面上;
- 拿不准就**先只算最近 N 天**并把 N 写进界面文案(「最近 7 天」),而不是假装算的是全量。

### 2.5 明确不做

- **不据此自动补计提**(PRD §2 非目标,PO 已拍板)。量出来之后由 PO 决定下一步。
- **不改返佣的计提锚**(「按整局净亏计提」这个口径不动)。
- **不追迟到回滚的那部分返水**(D-5 接受项)—— 本单只让它可见。
- **不碰 `roundReversal.ts` / `rebateAccrual.ts`** —— T02 刚落地,本单只读它产出的事件。
- 不碰玩家端任何文件;不碰 `referrals.ts`(乙路 T06 正在改)。

## 3. 交付物

| 交付物 | 路径 |
|---|---|
| 缺口判定(纯层 + 查询分离) | `src/lib/providerRoundGap.ts`(新)+ 单测 |
| 界面 | `src/app/admin/services/ServicesClient.tsx`(+ 取数接口,若需要) |
| 功能登记 | `docs/features.gen.py` 的 `ROWS` 加一行(**别手改 xlsx**)· `docs/product-architecture.md` 状态 |
| 实机证据 | 见第 4 节。**文字证据即可**(页面文案 / DOM 断言 / 两个数字),截图可选 |

> 上面两份文档是**跑血缘反查**列的:新增一个后台可见的功能点 → `features.gen.py` 的 `ROWS`
> (`features.xlsx` 由 prebuild 自动重生成)+ `product-architecture.md`(功能状态唯一来源)。
> **开工前逐份 `git status` 查在途**;在途的退回 T09。

## 4. 完成判据

- [ ] **#6 该黄的要黄**:构造一局只有 BET、无 `round.settled` 且**超过 24h** → 面板显示缺口 1 局及其下注额。
- [ ] **#6 正常的不许黄**:正常结算的局、以及**未超过宽限期**的局,都不进缺口
      (两个方向都要验 —— 一行永远黄着等于整页没人看)。
- [ ] **#6 分供应商**:两家的数**分开显示**,不合并。拆掉分组 → 守卫红。
- [ ] **D-5 三个数各自可见**:构造一次日结后到达的回滚 → `rebateLateAfterDailySettle` 那个数 > 0
      且页面上看得到;三个数**不许合并成一个**。
- [ ] 🟡 **D-5 的接受项呈现**:那一行要让人看得出「这是已接受不追的量」,不是一个待办告警。
      判定列「不满足」· 处置列「PO 已接受 · 2026-09-04」。
- [ ] **规模**:判定带时间窗;说明走不走得上索引;若只算最近 N 天,**界面文案要写明 N**。
- [ ] **隔离**:每条查询带租户作用域;`test/tenantScopeGuard.test.ts` 通过。
- [ ] **权限**:不新开权限键,沿用服务状况页现有权限。
- [ ] 🖥 **实机**:打开服务状况页,两处都看得到;零 console 报错。
- [ ] **口径有行为断言**(喂真实数据形状跑一遍),不是 grep 源码。
- [ ] **守卫按落点各钉一条,不许合并成 `some`** —— 缺口面与迟到回滚面是两个会各自出错的单位。
- [ ] 收尾:`npm run typecheck && npm test` 绿 + `npm run docs:check` 绿。
      ⚠️ **判退出码,别用 `head` 看输出**(npm banner 正好占满前 3 行)。

## 5. 文件触碰面

```
src/lib/providerRoundGap.ts        (新)
src/app/admin/services/ServicesClient.tsx
(可能)取数接口 src/app/api/admin/...
docs/features.gen.py
docs/product-architecture.md
新增测试文件
```

**乙路 T06 同时在跑**,触碰面是 `src/lib/referrals.ts` + 一个新纯模块 —— **无交集**。
第三个会话在写 `test/gameHall.test.ts`、`src/components/games/*`、`src/app/games/launch/*` —— **不要碰**。

## 6. 规矩摘要

1. **禁 `git add -A` / `git add .`**;只 add 自己动过的路径。不认识的路径一个都不碰。
2. **不动 schema**,不跑 `db push` / `prisma generate`(共享 Prisma 客户端,重写会波及别人正跑的实例)。
3. 验证与证伪**一律在独立 worktree**;主树里别人的在途文件一个都不许动,**含 `git stash`**。
   ⚠️ 独立 worktree 里没有 `node_modules` 与 `.env`,`npx` 会顺着往上解析用到主检出的二进制。
4. **构建前先看有没有别的会话在跑 `deploy` / `next build`**(`ps aux | grep next`)—— 共用 `.next` 会互相破坏。
5. 报「推没推」前先 `git fetch`。**本单不推远端。**
6. 证伪:`cp` 备份与证伪修改**写在同一条命令里**,恢复那条命令里**不许出现 `git`**;
   每次各自备份、用完即弃;**构建与证伪串行**(陈旧产物会冒充本次证据)。
7. 证伪时**改前缀不改后缀**;守卫按名字匹配时先问「这个名字是不是别的名字的前缀」。
8. 后台页动手前读 `.claude/rules/admin-design.md` —— 尤其**列宽档位**与
   **状态标签的文案跟着「这一档在这张表里是什么意思」走,不跟着枚举值走**
   (服务状况页正是那条教训的出处:同一张四态表被定时任务复用,`warn` 顶着「延迟」两个字,
   而说明写的是「跑完了但没干成」)。

**敏感目录 rule**:`.claude/rules/admin-design.md` · `.claude/rules/multi-tenant-isolation.md` ·
`.claude/rules/change-discipline.md` · `src/lib/CLAUDE.md`

## 7. 验收方式

- **本单自验**:第 4 节逐条;两个 🖥/🟡 条款要有文字证据;守卫要贴证伪结果。
- **关卡验收**:甲路(T02 / T05 / T07)全部合入后,由 PO 新开干净会话按 `docs/review-protocol.md`
  只读验收。考纲 = 本单第 4 节 + T02/T05 单第 4 节 + PRD §4,**外加 T02 欠下的那条**:
  HTTP 层 cryptogame 钱包 E2E 必须在那一轮补跑(裁决 D-14)。
