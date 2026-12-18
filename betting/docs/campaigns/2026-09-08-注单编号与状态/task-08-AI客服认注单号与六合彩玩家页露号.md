# T08 · AI 客服认注单号 + 六合彩玩家页露号 + 知识库 / 交接文档

> 战役「注单编号与状态整改」第 8 单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md` · PRD `docs/prd/2026-09-08-round-number-and-status.md` §3.5「露出」(已批、冻结)。
> 落实的裁决:D-106 · D-108(展示带分隔符)· D-129(六合彩锚)· D-131(查号走 T06 的共用查号层)· D-132(T09 先于本单)· D-133 ③(三方旧 id 兼容)· **D-138(对外声明变了要点「测试连接」,写进交接文档)**。
> **从 master 起分支,且必须在 T06 合入之后**(本单用 T06 新建的 `src/lib/roundNoLookup.ts`,函数名以 T06 合入后的实际导出为准)。T09 已合(`5740ff8`)。

## 1. 背景

每一笔注单都有了 16 位注单号;T06 让后台看得到,T07 让玩家的结算面板与钱包流水看得到。本单补齐 PRD §3.5 剩下的两面:
- **AI 客服**:玩家报一个注单号(带不带分隔符都行),AI 能查到那一笔;AI 返回的每一行带上注单号 —— 它读的是 `/api/integrations/support/data`,**对方平台在读**;
- **六合彩玩家页**:「我的投注」显示注单号(同一次提交同号)。
外加两处文档:**知识库**(AI 拿它跟玩家说话)与**交接文档**(对外声明变了,租户要去点一次「测试连接」,D-138)。

## 2. 范围 + 明确不做

### A · AI 客服按注单号查(`src/lib/supportDataApi.ts`)
- `filters.id` 的输入**像注单号**(`parseRoundNo` / `looksLikeRoundNo`,`src/lib/roundNoSpec.ts`)→ 查号层按号反查锚 → **再核这个号属于当前玩家**(登记表 `RoundNo` 有 `userId` 列;租户 + 玩家双作用域,别人的号一律查不到)→ 按来源落到那一笔:
  自研 → `GameRound.id`;六合彩 → 锚是 `groupId`(同一次提交的几注都回)或 `bet:<注单 id>`(那一注);三方 → 锚就是 `providerRoundKey`,落到 T09 按局折叠的那一局。
- 输入**不像注单号**:照今天的行为(自研 / 六合彩按原 id,三方按 T09 的新 id + 旧拉单表 id 兼容)—— **原 id 保留一版**(PRD §3.5「以免对方平台断」)。
- **不认部分匹配**(PRD §3.1)。

### B · AI 客服输出带注单号(`src/lib/supportDataShape.ts`)
- 每一行加注单号,**展示形态带分隔符**(`formatRoundNo`,AI 会原样念给玩家);查不到号的行**不给这个键**(与 `settledAt` 同样的可选写法),不许回退成别的 id。
- ⚠️ **先查清对方协议允不允许多一个键**:`SUPPORT_DATA_KEYS.order` 被 `test/supportDataShape.test.ts:252` 钉成「**恰好等于协议规定**」的 8 个键;
  对外声明(`buildCapabilities`)对订单类只写 `key` + `filters`,`fields` 省略 = 沿用对方预置值(对方 ADR-48 §7.5 / §2②)。
  - 协议允许追加字段(或声明里写 `fields` 就能扩)→ 照做,白名单与守卫随改(**需求变更,注释写 PRD §3.5**);
  - 协议不允许、或要对方改预置才认得 → **停下来报**:这是外部依赖,不是我方能单方面定的(可选的退路之一是把号放进对方已认识的字段,但那会改变 `id` 的含义,必须 PO 定)。
  在回报里写清你查的是哪份协议、原文怎么说。
- 每页批量查号,**查询次数固定、不随行数增长**。

### C · 六合彩玩家页
- `/api/lottery/bets`(`src/app/api/lottery/bets/route.ts`)返回注单号(批量查,锚经 `lotteryAnchorKey({ groupId, id })`);`take: 100` 被 `test/scaleGuard.test.ts:108` 登记着,**不许改**。
- `LotteryPlay.tsx` 的「我的投注」:移动端卡片与桌面表格各显示注单号(`formatRoundNo`,`font-mono tabular-nums`,可复制);无号显示「编号未分配」;
  **375px 与桌面两种宽度都不许把卡片 / 表格撑宽或挤成多行**(桌面表头今天是 期数 / 玩法 / 投注项 / 赔率 / 投注额 / 状态派彩 / 撤单)。
- 撤单仍用 `LotteryBet.id`(不变)。

### D · 知识库(`docs/knowledge-base-player.md`,AI 客服的源文)
- 第 29 行、第 961 行讲「单号」的两处,改成与页面一致的叫法(注单号 / 单号的关系按 T07 在钱包流水里定的文案对齐,**先看 T07 合入后的实际文案**,T07 若还没合就停下来问);
  写明玩家报注单号时带不带分隔符都能查、只能查自己的。遵守文件顶部的写法约定(不写具体数值 · 能查接口的不靠知识库猜 · 用词与页面一致)。
- T09 已在状态表加了「已退款」一行,**不要重复加**。

### E · 交接文档(D-138)
- `docs/handover-deployment.md` §2「⑥之二 AI 客服的业务数据接口」那节,**照第 238 行「2026-08-13 又扩了一批,同样要回去点一次」的先例**加一条带日期的:
  2026-09-11 起对外声明两次变更(T09 新增状态词「已退款」· T08 订单行加注单号、`id` 认注单号),**上线后每个租户要回 ai-support 后台点一次「测试连接」**,不点的后果写清。
  (D-138 原写「§3」,取证见交接文档第 224 / 238 行,先例在 §2 那节 —— 写在先例旁边,读的人才找得到。)

### 明确不做
- 不改后台(T06)、玩家钱包与结算面板(T07);**不改 `src/lib/roundNo.ts` / `roundNoLookup.ts`**(要改就停下来报);
- 不改 T09 的三方判定口径与翻页;不改 `SupportOrderRow` 以外的九类响应;
- 不写 `docs/CHANGELOG.md`(D-73)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/supportDataApi.ts` · `src/lib/supportDataShape.ts`(认号 · 输出带号 · 白名单 / 声明随协议) |
| 2 | `src/app/api/lottery/bets/route.ts` · `src/app/lottery/[code]/LotteryPlay.tsx` |
| 3 | 测试:`test/supportData*.test.ts` 随改(注释写依据)+ 新守卫 |
| 4 | 端到端:扩 `scripts/e2e-support-filters.ts` 或新建(新建的登记进 `scripts/test-rewards.mjs`) |
| 5 | 文档(见下表) |
| 6 | 证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/*.log`,≥5 份,末行 `EXIT=1`(`git add -f`) |
| 7 | 实机记录 `verify/task-08/实机记录.md`(§4 L) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 |
| 新增 / 改业务流程 | ✅ | `docs/flows.md`:AI 客服按注单号查的链路 |
| 功能状态 | ✅ | `docs/product-architecture.md`:注单号「AI 客服与六合彩玩家页已露出」 |
| **已实现功能 → 功能清单** | ✅ | `docs/features.gen.py` 的 `ROWS` 加一行,跑 `npm run features` 把 `docs/features.xlsx` 一起提交 |
| **玩家侧口径 → 知识库** | ✅ | `docs/knowledge-base-player.md`(§2 D) |
| **人必须记得做的一步 → 交接文档** | ✅ | `docs/handover-deployment.md` §2 ⑥之二(§2 E,D-138) |
| 新增模块 / 新文件 | ❌ | 预计不新增 |
| CHANGELOG | ❌(不归你) | D-73 |

### 取证(master `a9e015d`,2026-09-11,指挥官逐条核过)

```
① AI 客服按 id 匹配(src/lib/supportDataApi.ts)
:522  const idWhere = f.id ? { id: f.id } : {};          (自研 :537 与六合彩 :556 共用,匹配各自主键)
:446  const bet = await findScopedBet(tenantId, userId, f.id);   (三方:按 ProviderTransaction.id,T09)
:491  return own ?? legacyBetOrderBet(tenantId, userId, id);     (三方旧拉单表 id 兼容,D-133 ③)
src/lib/supportDataShape.ts:521  if (typeof o.id === 'string' && o.id.trim()) out.id = o.id.trim();

② 输出与对外协议
src/lib/supportDataShape.ts:1131  order: ['id', 'product', 'amount', 'currency', 'status', 'createdAt', 'settledAt', 'payout'],
test/supportDataShape.test.ts:252  白名单:十类响应的键集合被钉死(多一个键就红)—— 断言「恰好相等」,注释:防的是「哪天顺手往响应里加了个 email」
src/lib/supportDataShape.ts:1094-1097  逐类型声明(对方 ADR-48 §7.5):这十类都是对方的预置类型,只写 key + filters;
                                         label / shape / triggers / fields 一律省略 = 沿用预置值(对方 §2②「部分声明合法」)
src/lib/supportDataApi.ts:864-866  对方不轮询 —— 声明在租户点「测试连接」那一刻读取并落库(ping → buildCapabilities)

③ 六合彩玩家接口与页面
src/app/api/lottery/bets/route.ts:14-16  findMany({ where: { tenantId, userId }, orderBy createdAt desc, take: 100 })(无 select,groupId 在行上)
                                  :25-30  返回 id · play · desc · issue · status · statusLabel · amountCents · payoutCents · oddsMilli · canCancel · createdAt · special(无 groupId、无号)
test/scaleGuard.test.ts:108  登记 take: 100(A1-08)
src/app/lottery/[code]/LotteryPlay.tsx:671 MyBets · 移动卡片 :706-725 · 桌面表格 :727-760 · 撤单 onCancel(b.id)(:720 / :753)

④ 知识库
docs/knowledge-base-player.md:29   | 转人工 | 查别的玩家的数据(接口按账号锁死,报别人的单号一律查不到) |
docs/knowledge-base-player.md:961  | 单号 xxx 那笔怎么回事 | 按单号精确查(只能查这位玩家自己名下的单;别人的单号一律查不到) |
顶部写法约定 :5-18(不写具体数值 · 能查接口的不靠知识库猜 · 用词与页面一致)

⑤ 交接文档(先例在 §2,不在 §3)
docs/handover-deployment.md:224  ⚠️ 每次改动这条接口的能力,都要有人回 ai-support 后台再点一次「测试连接」
docs/handover-deployment.md:238  2026-08-13 又扩了一批,同样要回去点一次 …

⑥ 查号层与锚
src/lib/roundNoLookup.ts —— T06 新建,本单开工时须已在 master 上
src/lib/roundNo.ts:143  lotteryAnchorKey(…)(groupId 为空时必须带注单 id)· src/lib/providerCapabilities.ts:207 providerRoundKey(…)
```

## 4. 完成判据

### 行为(`betting_test`;夹具租户自建、跑完删掉)
- [ ] **B1 按号查**:三条线各一笔,玩家报注单号(带 / 不带分隔符)→ 查到那一笔(六合彩一次提交的几注都回);号的一部分 → 查不到;**别的玩家的号 → 查不到**;别的租户的号 → 查不到。
- [ ] **B2 原 id 仍可查**:自研 / 六合彩原 id、三方 T09 新 id、三方旧拉单表 id,各一条仍能查到。
- [ ] **B3 输出带号**:三条线的行都带带分隔符的注单号;无号的行不带这个键;对外协议允许的前提下白名单与声明随改,守卫注释写依据。
- [ ] **B4 规模**:一页的查号次数固定、不随行数增长。
- [ ] **B5 六合彩玩家页**:同一次提交同号;无 groupId 老注各自一号;无号显示「编号未分配」;撤单照常。
- [ ] **B6 文档**:知识库两处与页面用词一致;交接文档 ⑥之二那节有 2026-09-11 那条。
- [ ] **B7 旧行为不变**:自研 / 三方 / 六合彩在不带 `filters.id` 时的输出,除多了注单号这个键之外,改前改后逐字相同(拿同一批夹具对比)。

### 证伪(≥5 份,守卫**两个方向都要断**,报错点名被拆项)
- [ ] F1 按号查时不核「号属于当前玩家」→ B1「别的玩家的号」红;F2 改成前缀匹配 → B1「号的一部分」红;F3 三方行不带号 → B3 红;F4 六合彩页查号改成逐行 → B4 红;F5 输入像注单号时不再兜底原 id(或反之)→ B2 红。

### 收尾(判绿只认退出码)
- [ ] `npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`(若 master 上有别的会话留下的红,逐名列出并证明与本单无关),`# tests` 只增不减;`npm run docs:check` → `EXIT=0`;`npm run features` 后 xlsx 已提交。
- [ ] 端到端全绿;T09 的 `e2e-support-filters` 既有组仍全绿。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
按 `docs/operations.md` 起 `betting_test` 的 **`next dev`** 实例,`实机记录.md` 写六合彩「我的投注」**375px 与桌面各一份** DOM 证据或截图路径(含同组同号、老注各自一号、无号占位),两种宽度页面不能左右拖、控制台零报错。

## 5. 文件触碰面

```
src/lib/supportDataApi.ts · src/lib/supportDataShape.ts
src/app/api/lottery/bets/route.ts · src/app/lottery/[code]/LotteryPlay.tsx
test/supportData*.test.ts(随改)· test/(新测试)
scripts/e2e-support-filters.ts(扩)或新 e2e + scripts/test-rewards.mjs(一行)
docs/knowledge-base-player.md · docs/handover-deployment.md · docs/flows.md · docs/product-architecture.md · docs/features.gen.py · docs/features.xlsx
docs/campaigns/2026-09-08-注单编号与状态/verify/task-08/   (新)
```
**不碰** `src/lib/roundNo.ts` · `src/lib/roundNoLookup.ts` · `src/lib/adminRound*` · `src/lib/providerRoundsSql.ts` · `src/lib/ledger.ts` · `src/games/` · `src/app/(member)/` · `src/app/admin/` · `prisma/` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:确认 T06 已在 master 上(`git log master --oneline | grep T06`);再 `git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报;要写的 6 份 `docs/*` 逐份查过再动。
- **只 `git add` 自己动过的路径,禁 `-A`**;暂存区校验与提交写在同一条命令里;提交前 `git diff --cached --stat`。
- 不合并、不推远端、不动 master;**不跑 `npm run build` / `prisma generate` / `db push`**;端到端与实机**只连 `betting_test`**。
- 隔离(`.claude/rules/multi-tenant-isolation.md`):AI 客服这一支是玩家级查询,租户 + 玩家双作用域,来源只信验过签的请求;**按号反查之后必须再核号的归属**。
- 玩家端动手前读 `.claude/rules/frontend-aurora.md`(`--au-*` 令牌 · 编号 `font-mono tabular-nums` · 一行多元素 `flex-wrap` / `min-w-0 truncate` · 首渲染不许取服务端与浏览器必然不同的值)。
- 证伪在独立 worktree:只用 `cp` 备份恢复,恢复命令里不许出现 `git`,恢复后 `cmp`;判绿只认退出码,并确认报错点名被拆项。
- 守卫红了三不许(②ᵈ);**白名单随改是 PRD 定的需求变更,且以对方协议允许为前提**,注释写依据。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;变量紧挨中文时一律写成 `${…}`;可能为 0 的 `grep -c` 写 `|| true`;模拟类脚本把恢复挂在 `trap` 上。

### 提交
```
T08 AI 客服认注单号 + 六合彩玩家页露号 + 知识库 / 交接文档(测试连接)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:独立 worktree 跑 typecheck / 单测 / 端到端 / docs:check,证伪逐份 `EXIT=1` 且点名,`git show --stat` 不出 §5,第 4 节逐条对到实现上;**第 7 条:实机记录里必须有 375px 与桌面各一份**。
- **回报固定五段**:① 做了什么(对方协议怎么说 · 号放在哪个键)② 物证 ③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。
  遇到范围 / 口径 / 与既有冲突 / **外部依赖(对方协议)** 停下来问;对派单有不同意见照样停下来说。
