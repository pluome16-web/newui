# T06 · 后台露出注单号:注单页 · 六合彩注单页 · 360 抽屉 + 共用查号层

> 战役「注单编号与状态整改」第 6 单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md` · PRD `docs/prd/2026-09-08-round-number-and-status.md` §3.5「露出」(已批、冻结)。
> 落实的裁决:D-106(露出面)· D-108(展示带分隔符)· D-124 / D-129(锚口径)· **D-131(T06 建共用查号层,T07 / T08 在它合入后派)** · **D-133(搜索保留按对方局号查 · 360 抽屉经下注交易号对号)**。
> **从 master 起分支**(`4e575d8` 或更新;T03 发号、T04 回填、`lotteryAnchorKey` 都已在上面)。

## 1. 背景

每一笔注单都已经有 16 位注单号(登记表 `RoundNo`,T03 发号、T04 补老注),但**没有任何读取 / 展示的地方用它** ——
在 `src/`、`test/` 下 grep `roundNo|RoundNo`,命中的只有写入端。本单把号露给**运营**看:后台游戏注单页、后台六合彩注单页、
用户 360 抽屉的「三方注单明细」;并建一个**共用的批量查号层**,T07(玩家端)与 T08(AI 客服 / 六合彩玩家页)都要用它 ——
三处各写一份,就会出现「后台一个号、玩家看到另一个号」而两边各自看都对。

## 2. 范围 + 明确不做

### A · 共用查号层 `src/lib/roundNoLookup.ts`(新,本单唯一允许建它的地方)
- `roundNosByAnchor(db, tenantId, source, anchorKeys[]) → Map<anchorKey, no>`:**一页一次查询**(按需分块),带 `tenantId`;查不到的锚不在 Map 里。
- `anchorOfRoundNo(db, tenantId, no) → { source, anchorKey } | null`:按号反查锚,**必须带租户** —— 别的租户的号查不到。
- 锚只经既有函数算:自研 = `GameRound.id` · 三方 = `providerRoundKey(...)` · 六合彩 = `lotteryAnchorKey(...)`(`src/lib/roundNo.ts`)。**本单不改 `roundNo.ts`**。
- 展示一律 `formatRoundNo`,输入一律 `parseRoundNo`(剥分隔符;**不认部分匹配**,PRD §3.1),都在 `src/lib/roundNoSpec.ts`。

### B · 后台游戏注单页(`/admin/rounds`)
- **首列「局号」→「注单号」**(PRD §3.5):显示 `formatRoundNo(no)` + 可复制;**没有号的行显示「编号未分配」**(PRD §4 I),不许留空、不许回退显示别的 id。
- **详情抽屉**:加「注单号」一行;原来的「局号」改名并写明口径 ——「对方局号(缺则为交易号)」(三方)/「本地局 id」(自研)。
- **搜索框认号**:输入像注单号(`looksLikeRoundNo` / `parseRoundNo`)→ 按号反查锚 → 只返回那一局;**带不带分隔符都能查到**。
  **按对方局号查的能力保留**(D-133):输入不像注单号时,照旧按今天的 `roundId` 精确匹配 —— 运营核对供应商要用对方局号,删掉就是能力消失。
  字段标签改成「注单号 / 局号」。
- **三方行的 SQL 折叠**要 join 登记表:在 SQL 里把 `providerRoundKey` 再拼一遍(`provider|userId|coalesce(gameCode,'')|coalesce(roundRef, txRef)`),
  **守卫喂真实行形状断言「SQL 算出的键 === JS `providerRoundKey` 算出的键」**,已知边缘 `gameCode` 为 NULL 与空串两种都要喂(PRD §3.5)。
  或者不在 SQL 里 join、改为按页用查号层批量查 —— 二选一,写理由;选前者就必须有那条等值守卫。
- 页头副标题那句「可核对供应商侧单号」按新列名改写。

### C · 后台六合彩注单页(`/admin/lottery-bets`)
- 加「注单号」列(同一次提交同号;没有 `groupId` 的老注一注一个号,D-129),无号显示「编号未分配」;加一个**按注单号查**的输入框(接口侧过滤,不是在前端过滤那 200 条)。
- 接口 `/api/admin/lottery/bets` 返回 `roundNo`(批量查,不许 N+1);`take: 200` 被 `test/scaleGuard.test.ts` 钉着,**不许改大**。
- **这一页的表格顺手按 admin-design 规范改齐**(本单要加列,不改齐就是在不合规的表上再加一列):每列 `width` 走 `src/lib/adminColumnWidths.ts` 档位、
  `scroll.x` = 列宽之和(今天是 `'max-content'` + 裸数字 140/150/110,「投注」列没写 width)。

### D · 用户 360 抽屉「三方注单明细」
- 加「注单号」列。**对号必须经我方下注记录**(D-133):`ProviderBetOrder.betTxnId` → 我方 BET 行(`ProviderTransaction`,`provider` + `txRef = betTxnId`)→ `providerRoundKey(BET 行)` → 查号层。
  **不许直接拿 `ProviderBetOrder` 自己的字段拼锚** —— 它的 `gameCode` 与我方 `ProviderTransaction.gameCode` 未必同一种写法(客服那边是拼上厂商前缀再去查游戏名的,见取证 ⑥);
  你若能用真实数据证明两者恒等,可以改用直拼,但要在回报里给出证据。找不到我方 BET 行的对方注单 → 显示「编号未分配」。

### E · 隔离与规模
- 每一条查号都带 `tenantId`;若写了裸 SQL 碰 `RoundNo` / `ProviderTransaction`,按 `scripts/rawSqlTenantScopes.mjs` 的规矩登记(`test/rawSqlTenantGuard.test.ts` 会查)。
- 一页(20 行)的查号**是固定次数的批量查询**,不随行数增长 —— 用守卫钉住(源码或计数都可,写理由)。

### 明确不做
- 不做玩家端(T07)、AI 客服 / 六合彩玩家页(T08)、AI 客服换源(T09);**不改 `src/lib/supportData*`**(T09 同时在做);
- 不改 `src/lib/roundNo.ts` 与发号 / 回填;不改 schema;不动任何金额;
- 平台(超管)跨租户按号查不在本单(PRD §3.7 那一句),回报里写明留给谁;
- 不写 `docs/CHANGELOG.md`(D-73)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/roundNoLookup.ts`(新)+ 单测 |
| 2 | 后台注单页:`RoundsTable.tsx` · `adminRoundList.ts` · `adminRoundSpec.ts` · `providerRoundsSql.ts` · `adminRoundDetail.ts`(按需) |
| 3 | 后台六合彩注单页:`LotteryBetsClient.tsx` · `/api/admin/lottery/bets/route.ts` |
| 4 | 360 抽屉:`Profile360Drawer.tsx` · `/api/admin/users/[id]/orders` 及其取数函数 |
| 5 | 端到端:新建 `scripts/e2e-roundno-admin.ts`(或扩 `e2e-rounds-fold.ts`,写理由),登记进 `scripts/test-rewards.mjs` |
| 6 | 文档(见下表) |
| 7 | 证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-06/*.log`,≥5 份,末行 `EXIT=1`(`.gitignore` 有 `*.log`,用 `git add -f`) |
| 8 | 实机记录 `verify/task-06/实机记录.md`(见 §4 L) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema |
| 新增 / 改业务流程 | ✅ | `docs/flows.md` 注单号那一节:后台按号查的链路 |
| 新增模块 / 新文件 | ✅ | `docs/modules.md`(AUTO,`npm run docs:sync`)—— `roundNoLookup.ts` |
| 功能状态 | ✅ | `docs/product-architecture.md`:注单号「后台已露出(注单页 / 六合彩注单页 / 360 抽屉)」 |
| **已实现功能 → 功能清单** | ✅ | `docs/features.gen.py` 的 `ROWS` 加一行,**跑 `npm run features` 把 `docs/features.xlsx` 一起提交**(`test/docsTooling.test.ts` 钉着) |
| **新增 / 改后台页面** | ✅ | 按 `docs/operations.md`「后台页面的实机验收」跑浏览器实机(§4 L) |
| 「加功能要动哪几层」 | ❌ | 约定没变(T03 已加「注单写入点」一行) |
| 玩家侧口径 → 知识库 | ❌ | 玩家看不到(T08) |
| 新 npm 脚本 / 运维动作 | ❌ | 没有 |
| CHANGELOG | ❌(不归你) | D-73 |

### 取证(master `4e575d8`,2026-09-10,指挥官逐条核过)

```
① 后台注单页
src/app/admin/rounds/RoundsTable.tsx:187  title: '局号', dataIndex: 'id', width: COL.shortId,
src/app/admin/rounds/RoundsTable.tsx:278  <AdminPageHeader title="游戏注单" desc="…可核对供应商侧单号…
src/app/admin/rounds/RoundsTable.tsx:312  <ProFormText name="roundId" label="局号" placeholder="按局号精确查" />
src/app/admin/rounds/RoundsTable.tsx:340  { key: 'id', label: '局号', children: <Text copyable …
src/lib/adminRoundList.ts:161             ...(roundId ? { id: roundId } : {}),          (自研按本地局 id 精确查)
src/lib/adminRoundList.ts:176 / :254      id: r.id,(自研)/ id: r.roundId,(三方)
src/lib/providerRoundsSql.ts:201          COALESCE(t."roundRef", t."txRef") = ${args.roundId}   (三方按对方局号精确查)
src/lib/providerRoundsSql.ts:212          COALESCE(t."roundRef", t."txRef") AS round_id
src/lib/adminRoundSpec.ts:210             export function parseRoundsQuery(…)   :220 roundId: text('roundId'),
src/lib/adminColumnWidths.ts:43           shortId: 160,

② 钉着这一页的守卫(改列名 / 字段名要随改,**这是需求变更,不是为了让守卫变绿** —— 注释里写明依据 PRD §3.5)
test/adminRoundSpec.test.ts:205-213       逐列标题含 '局号' · order[0] === '局号'(PO 2026-09-08 定「局号排第一」→ PRD §3.5 改为「注单号」排第一)
test/adminQueryFilter.test.ts:40          RoundsTable 筛选字段 ['range','category','vendorAxis','game','user','roundId','status']
test/providerRounds.test.ts:114-122       /\bid: r\.roundId,/ · 不许退回用局号当行键

③ 后台六合彩注单页
src/app/admin/lottery-bets/LotteryBetsClient.tsx:74     scroll={{ x: 'max-content' }}
src/app/admin/lottery-bets/LotteryBetsClient.tsx:79-85  期号 140 · 用户 150 · 投注(无 width)· 注额 110 · 派彩 110 · 状态 110 —— 没有任何 id 列
src/app/api/admin/lottery/bets/route.ts:16-17           findMany({ where: { tenantId: tid, drawId?, play?, status? }, orderBy createdAt desc, take: 200 })
test/scaleGuard.test.ts:104                              钉 take: 200
test/adminTable.test.ts:38                               '<AdminTable ghost reload={query}'

④ 360 抽屉
src/app/admin/users/Profile360Drawer.tsx:130  orders: Array<{ orderId; roundRef; gameCode; betType; betValue; result … }>
src/app/admin/users/Profile360Drawer.tsx:138  fetch(`/api/admin/users/${…}/orders`)

⑤ ProviderBetOrder(对方注单拉取表)
字段:id · provider · tenantId · userId · orderId · roundRef(非空)· gameCode(非空)· betTxnId · winTxnId? · betAmount · payout · betTime · settleTime? …
@@unique([provider, orderId]) · @@index([provider, betTxnId]) · @@index([provider, roundRef])

⑥ 客服那边对 ProviderBetOrder.gameCode 的用法(说明它未必是我方 gameCode 的同一种写法)
src/lib/supportDataApi.ts:499   product: names.get(`${o.provider}:${o.gameCode}`) ?? o.gameCode,

⑦ 查号相关的既有函数(src/lib/roundNo.ts / roundNoSpec.ts)
roundNo.ts:143  export function lotteryAnchorKey(…)    providerCapabilities.ts:207  export function providerRoundKey(…)
roundNoSpec.ts:113 formatRoundNo · :128 parseRoundNo · :139 looksLikeRoundNo
「给一批锚一次查出号」的函数:**不存在**(roundNo.ts 的 noOfAnchor 未导出、一次一个;scripts/roundno-backfill.ts 的 numberedAmong 私有且不返回号)

⑧ PRD §3.5(节选)
后台注单页:首列「局号」→「注单号」;搜索框认号;详情抽屉里保留供应商原局号 / 交易号,并写明「局号 = 对方局号,缺则为交易号」
六合彩注单页:加「注单号」列(同组同号)+ 搜索框 · 用户 360 抽屉「三方注单明细」加「注单号」列 —— 第 7 个露出面
后台三方行的 SQL 折叠:join 登记表要在 SQL 里再拼一遍 providerRoundKey;守卫喂真实行形状断言 SQL 键 === JS 键(已知边缘:gameCode NULL/空串)
每一处只显示号,不显示内部用户 id
```

## 4. 完成判据

### 行为(`betting_test`,端到端;夹具租户自建、跑完删掉)
- [ ] **A 查号层**:一批锚一次查出;查不到的不在结果里;别的租户的号 `anchorOfRoundNo` 查不到;三条线各一条。
- [ ] **B 注单页列**:自研 / 三方各一局,首列显示带分隔符的号;无号的局显示「编号未分配」。
- [ ] **C 注单页搜索**:按号(带 / 不带分隔符)→ 恰好那一局(两条线各一条);号的一部分 → 查不到(不认部分匹配);**按对方局号查照旧能查到**;别的租户的号 → 查不到。
- [ ] **D SQL 键 === JS 键**(若选 SQL join):喂真实行形状,`gameCode` 为 NULL / 空串 / 正常值三种都断。
- [ ] **E 六合彩注单页**:同一次提交同号、无 groupId 老注各自一号、无号显示占位;按号查只回那一次提交的注。
- [ ] **F 360 抽屉**:三方注单经 `betTxnId` 对到我方那一局的号;找不到我方下注的显示「编号未分配」。
- [ ] **G 规模**:一页的查号次数固定、不随行数增长(守卫钉住)。
- [ ] **H 只显示号**:三处都不出现内部用户 id(PRD §3.5 末句)。

### 证伪(≥5 份,守卫**两个方向都要断**,报错点名被拆项)
- [ ] F1 查号层去掉 `tenantId` → 跨租户那条红;F2 搜索改成前缀匹配 → 「不认部分匹配」红;F3 SQL 键里 `gameCode` 去掉 `coalesce`(或 JS 侧改拼法)→ D 红;
  F4 360 抽屉改成直拼 `ProviderBetOrder` 字段 → F 红(或你给出恒等证据后改为别的证伪,写理由);F5 查号改成逐行查 → G 红;F6 无号时回退显示别的 id → B 红。

### 收尾(判绿只认退出码)
- [ ] `npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`(若 master 上有别的会话留下的红,逐名列出并证明与本单无关),`# tests` 只增不减;`npm run docs:check` → `EXIT=0`;`npm run features` 后 xlsx 已提交。
- [ ] 新端到端全绿;`e2e-rounds-fold` · `e2e-round-no` 仍全绿。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
按 `docs/operations.md`「后台页面的实机验收」起 `betting_test` 实例(**`next dev`**,属性类水合警告在生产构建里不打印,见该节勘误),两页 + 抽屉各看一遍,`实机记录.md` 写:
- **后台游戏注单页与六合彩注单页各自的实测列宽**(每列一个数)、**`scroll.x` 与列宽之和**、**行高是否一致**(注单号那一格有号 / 无号两种行都要在同一屏);
- 1350 与 1920 两种宽度下有无横滚、有无列被挤压;
- 搜索框带 / 不带分隔符各查一次的截图或 DOM 证据;
- 控制台零报错(`next dev` 下)。

## 5. 文件触碰面

```
src/lib/roundNoLookup.ts                              (新)
src/lib/adminRoundList.ts · src/lib/adminRoundSpec.ts · src/lib/providerRoundsSql.ts · src/lib/adminRoundDetail.ts
src/app/admin/rounds/RoundsTable.tsx · src/app/api/admin/rounds/route.ts(按需)
src/app/admin/lottery-bets/LotteryBetsClient.tsx · src/app/api/admin/lottery/bets/route.ts
src/app/admin/users/Profile360Drawer.tsx · src/app/api/admin/users/[id]/orders/route.ts 及其取数函数
scripts/rawSqlTenantScopes.mjs(若写了碰业务表的裸 SQL)
scripts/e2e-roundno-admin.ts(新)· scripts/test-rewards.mjs(一行)
test/(新测试;既有守卫随改须在注释写依据)
docs/flows.md · docs/modules.md · docs/product-architecture.md · docs/features.gen.py · docs/features.xlsx
docs/campaigns/2026-09-08-注单编号与状态/verify/task-06/   (新)
```
**不碰** `src/lib/supportData*`(T09 在做)、`src/lib/roundNo.ts`、`src/lib/ledger.ts`、`src/app/(member)/`、`src/app/games/`、`src/app/lottery/`、`prisma/`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报;本单要写的 5 份 `docs/*` 逐份查过再动。
- **只 `git add` 自己动过的路径,禁 `-A`**;暂存区校验与提交写在同一条命令里;提交前 `git diff --cached --stat`。
- 不合并、不推远端、不动 master;**不跑 `npm run build` / `prisma generate` / `db push`**(本单不改 schema;共享客户端已含 `RoundNo`)。
- 端到端与实机**只连 `betting_test`**;实机实例用隔离的 `NEXT_DIST_DIR` 与探过的空闲端口,收尾关实例、删目录、`tsconfig.json` 只摘自己那一行。
- 证伪在独立 worktree:只用 `cp` 备份恢复,恢复命令里不许出现 `git`,恢复后 `cmp`;判绿只认退出码,并确认报错点名被拆项。
- 守卫红了三不许(②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。**改列名是 PRD 定的需求变更**,随改的守卫要在注释里写依据。
- 后台页动手前读 `.claude/rules/admin-design.md`(列宽档位 · `scroll.x` = 列宽和 · 空态 `AdminEmpty` · 表格 `AdminTable`)。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;可能为 0 的 `grep -c` 写 `|| true`;模拟类脚本把恢复挂在 `trap` 上。

### 提交
```
T06 后台露出注单号:注单页 / 六合彩注单页 / 360 抽屉 + 共用查号层 roundNoLookup
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:独立 worktree 跑 typecheck / 单测 / 端到端 / docs:check,证伪逐份 `EXIT=1` 且点名,`git show --stat` 不出 §5,第 4 节逐条对到实现上;**第 7 条:实机记录里必须有两页的实测列宽 / `scroll.x` / 行高**。
- **回报固定五段**:① 做了什么(文件级;SQL join 还是按页批量查,选了哪个、为什么)② 物证(`EXIT=`;证伪留档;实机记录路径)③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。
  遇到范围 / 归属 / 口径 / 与既有冲突 / 真金停下来问;对派单有不同意见照样停下来说。
