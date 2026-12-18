# T09 · AI 客服的三方注单改由我方账本判定(结没结 · 赢输)

> 战役「注单编号与状态整改」第 9 单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md`。落实的裁决:**D-111**(AI 客服三方注单的「结没结」切到我方账本,与后台同一套判据)·
> D-115(预定结算时刻为空视为已结算)· **D-132(T09 先于 T08;与 T06 并行,触碰面不交)** · **D-133 ③(三方行 id 换源后,旧 id 兼容一版)**。
> **从 master 起分支**(`4e575d8` 或更新)。

## 1. 背景

AI 客服读的是 `/api/integrations/support/data`(**对方平台在读**,`src/app/api/integrations/support/data/route.ts:152` → `runSupportDataQuery`)。
它查三方注单时读的是 **`ProviderBetOrder`**(对方每天拉回来的注单,滞后 ≤1 天),并用对方的 `settleTime` 判「结没结」;
而后台游戏注单页读的是**我方账本**(`ProviderTransaction` 按局折叠 + `pendingRoundsSpec` 判)。**同一局,AI 客服和后台可能说两种状态**。
PO 2026-09-08 定(D-111):AI 客服这一支整个换源到我方账本,与后台同一套判据。本单做这件事;
做完之后 T08 给 AI 客服加注单号时,三方那一支直接按同一套「局」去查登记表(D-132)。

## 2. 范围 + 明确不做

### A · 三方分支换源
- `queryOrders` 的三方那一支(`supportDataApi.ts:447` 起)改为读**这一个玩家**(`tenantId` + `userId`,原来的 `scope`)的 `ProviderTransaction`,
  **按局折叠**:局的键只经 `providerRoundKey(...)`(`src/lib/providerCapabilities.ts:207`)—— **不许手拼**。
- 每一局的状态用**后台同一组纯函数**判:`pendingRoundsSpec`(`awaitingSettlement` / `foldPendingRounds`,含各供应商的结算信号与 D-115 空值视为已结算)
  + `adminRoundSpec.roundStatusKey({ source: 'provider', refunded, awaiting, betCents, payoutCents })`(后台的用法见取证 ④)。
  **只 import,不改** `src/lib/adminRoundSpec.ts` / `src/lib/adminRoundList.ts` / `src/lib/providerRoundsSql.ts` —— T06 正在改这三个文件;你若必须改它们,**停下来报**。
- 每一局映射成一行 `SupportOrderRow`(字段不变,取证 ⑤):金额 = 这一局下注合计 · 派彩 = 这一局入账合计 · `createdAt` = 第一笔下注时刻 ·
  `settledAt` = 结算那一刻(口径由你定,写进注释)· `status` 的**用词与后台 `STATUS_TAGS` 逐字相同**(今天「待结算」那一档已经相同,赢 / 输 / 已退款各档照此)。
- **状态筛选重写**:`orderStatusPredicate`(`supportDataShape.ts:684`)给三方的 `{ settled, outcome }` 要在折叠后的局上判,不再落成 `settleTime` 的 where 条件。
- **翻页**:今天是 `(时间 desc, id desc)` 游标。换成按局折叠后,**一局的流水可能跨两页** —— 必须保证同一局不在两页各出现一次、也不会被跳过(做法由你定,写理由)。
- 查询量:这是单个玩家、带日期范围上限的查询(`supportDataCaps`),不许变成全租户扫描。

### B · 输出 id 的连续性(D-133 ③)
对方平台可能已经缓存了、或者玩家已经报过旧的三方行 id(`ProviderBetOrder.id`)。换源后:
- 三方行的 `id` = **这一局第一笔 BET 的 `ProviderTransaction.id`**;
- `filters.id` **同时认新 id 与旧的 `ProviderBetOrder.id`**(旧 id 经 `betTxnId` → 我方 BET 行 → 它所在的那一局),**保留一版**;在代码注释里写明「哪一版之后可以去掉」由谁定(PO)。
- 仍然只在**这个玩家自己**的范围里认 —— 报别人的单号一律查不到(知识库 `docs/knowledge-base-player.md:29` 的口径)。

### C · `ProviderBetOrder` 在 AI 客服里的去留
判「结没结」与赢输**不再读它**;它只剩旧 id 的兼容映射一个用途。`providerOrderStatusLabel(settleTime, …)` 若因此不再被用到,删掉并随改测试,
**测试随改是需求变更(D-111),不是为了让守卫变绿** —— 注释里写依据。

### 明确不做
- **不加注单号**(T08);不改后台任何文件(T06);不改 `src/lib/roundNo*`;
- 不改自研与六合彩两支(只动三方);不改 `SupportOrderRow` 的字段集(对方平台在读);
- 不写 `docs/CHANGELOG.md`(D-73)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/supportDataApi.ts`(三方分支换源 · 筛选 · 翻页 · id 兼容) |
| 2 | `src/lib/supportDataShape.ts`(三方状态用词 / 谓词随改) |
| 3 | 测试:`test/supportData*.test.ts` 随改 + 新的「同一局 AI 客服与后台同一状态」守卫 |
| 4 | 端到端:扩 `scripts/e2e-support-filters.ts` 或新建,写理由;新建的要登记进 `scripts/test-rewards.mjs` |
| 5 | 文档(见下表) |
| 6 | 证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-09/*.log`,≥5 份,末行 `EXIT=1`(`git add -f`) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 |
| 新增 / 改业务流程 | ✅ | `docs/flows.md`:AI 客服数据接口三方那一支改读我方账本、判据同后台 |
| 新增模块 / 新文件 | ❌ | 不新增(若新增,`npm run docs:sync`) |
| 功能状态 | ✅ | `docs/product-architecture.md`:AI 客服三方注单状态与后台同源 |
| **玩家侧口径 → 知识库** | ✅ | `docs/knowledge-base-player.md`:grep 「对方 / 拉取 / 延迟 / 结算时间」这类讲三方注单状态来源的句子,若描述的是旧来源就改;没有就在回报里写「查过,无需改」并给出 grep 命令 |
| 已实现功能 → 功能清单 | ❌ | 功能没增减,只换判据 |
| CHANGELOG | ❌(不归你) | D-73 |

### 取证(master `4e575d8`,2026-09-10,指挥官逐条核过)

```
① 三方分支今天读对方注单、按对方 settleTime 判
src/lib/supportDataApi.ts:447   pred && !pred.provider ? [] : prisma.providerBetOrder.findMany({
src/lib/supportDataApi.ts:451   pred.provider.settled ? { settleTime: { not: null }, ...outcomeWhere(…) } : { settleTime: null }
src/lib/supportDataApi.ts:455   ...timeAndCursorWhere('betTime', f, cur),      orderBy: [{ betTime: 'desc' }, { id: 'desc' }]
src/lib/supportDataApi.ts:497-505  fromProvider: id: o.id · status: providerOrderStatusLabel(o.settleTime, o.betAmount, o.payout)
src/lib/supportDataShape.ts:283 注释:「判据本身(拿对方的 settleTime 说结没结)是 D-111 要换掉的东西:T09 会改成按我方账本用 pendingRoundsSpec 判」

② 状态筛选谓词
src/lib/supportDataShape.ts:684  export function orderStatusPredicate(label) → { rounds, provider: { settled, outcome } | { settled: false } | null, lottery }

③ 后台用的纯函数(只 import,不改)
src/lib/adminRoundSpec.ts:72   export function roundStatusKey(r: RoundOutcomeInput)   入参 source · status? · refunded? · awaiting?(布尔)· betCents · payoutCents
src/lib/adminRoundSpec.ts:154  export function pendingOverdue(firstBetAt, now, pendingRoundHours)
src/lib/pendingRoundsSpec.ts:195  export function awaitingSettlement(i: AwaitingInput)   :245 export function foldPendingRounds(
src/lib/providerCapabilities.ts:207  export function providerRoundKey(…)

④ 后台三方行怎么判(src/lib/adminRoundList.ts:245-270)
foldKey = providerRoundKey({ provider, userId, gameCode, roundRef: r.roundId, txRef: r.roundId })
statusKey: roundStatusKey({ source: 'provider', refunded: r.refunded, awaiting: r.awaiting, betCents: r.betCents, payoutCents: r.payoutCents })
(awaiting 在 SQL 侧算,`providerRoundsSql.ts`;SQL 与纯层的一致性由 T10 的对账守卫钉着)

⑤ 输出行形状(对方平台在读,字段集不许变)
src/lib/supportDataShape.ts:45-54  SupportOrderRow { id, product?, amount, currency, status, createdAt, settledAt?, payout? }

⑥ 钉着旧判据的测试(随改,注释写 D-111)
test/supportDataShape.test.ts:135-150   providerOrderStatusLabel(settleTime…) 的几档
test/supportDataApi.test.ts:344          /providerOrderStatusLabel\(\s*o\.settleTime\s*,\s*o\.betAmount\s*,\s*o\.payout\s*\)/
test/supportDataCaps.test.ts:173         providerOrderStatusLabel(null, 0n, 0n)
test/supportDataApi.test.ts:253-262      queryOrders 必须同时带 tenantId 与 userId(这一条不许放宽)
```

## 4. 完成判据

- [ ] **B1 同一局同一状态(守卫两个方向都要断)**:构造真实行形状的 `ProviderTransaction` 流水,同一批喂给 AI 客服这一支与后台的判定(`roundStatusKey` 那一组),
  状态必须逐局相同;至少覆盖:EliteHubz 显式结算信号 · cryptogame 只靠派彩 + 预定结算时刻 · 预定结算时刻为空(D-115)· 已退款 · 还在等下文。
- [ ] **B2 端到端**(`betting_test`,经 `runSupportDataQuery`):上面几种局各一条,状态词与后台逐字相同;按「待结算 / 已结算 · 赢 / 已结算 · 输」各筛一次,只回对应的局。
- [ ] **B3 翻页**:一局的流水跨两页时,这一局只出现一次、不被跳过。
- [ ] **B4 id**:新 id 能查到;旧的 `ProviderBetOrder.id` 能查到同一局;别的玩家的 id 查不到(租户 + 用户双作用域)。
- [ ] **B5 不再读对方判结没结**:三方这一支的判定路径里不再出现 `settleTime` / `ProviderBetOrder` 作为判据(源码守卫 + B1 行为守卫各一条)。
- [ ] **B6 对方平台看到的形状不变**:`SupportOrderRow` 字段集不变;自研与六合彩两支的输出逐字不变(拿改前改后同一批夹具对比)。
- [ ] 证伪 ≥5 份(报错点名被拆项):F1 判据退回 `settleTime` → B1 / B2 红 · F2 去掉用户作用域 → B4 红 · F3 局键手拼(漏 `gameCode`)→ B1 或 B3 红 ·
  F4 游标按流水不按局 → B3 红 · F5 去掉旧 id 兼容 → B4 红。
- [ ] 收尾:`npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`(若 master 上有别的会话留下的红,逐名列出并证明与本单无关),`# tests` 只增不减;`npm run docs:check` → `EXIT=0`。

## 5. 文件触碰面

```
src/lib/supportDataApi.ts · src/lib/supportDataShape.ts
test/supportData*.test.ts(随改)· test/(新守卫)
scripts/e2e-support-filters.ts(扩)或新 e2e + scripts/test-rewards.mjs(一行)
docs/flows.md · docs/product-architecture.md · docs/knowledge-base-player.md(若需)
docs/campaigns/2026-09-08-注单编号与状态/verify/task-09/   (新)
```
**不碰** `src/lib/adminRoundSpec.ts` · `src/lib/adminRoundList.ts` · `src/lib/providerRoundsSql.ts`(T06 在改)· `src/lib/roundNo*` · `src/app/` · `prisma/` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报;要写的 `docs/*.md` 逐份查过再动。
- **只 `git add` 自己动过的路径,禁 `-A`**;暂存区校验与提交写在同一条命令里;提交前 `git diff --cached --stat`。
- 不合并、不推远端、不动 master;不跑 `npm run build` / `prisma generate` / `db push`。端到端**只连 `betting_test`**。
- 证伪在独立 worktree:只用 `cp` 备份恢复,恢复命令里不许出现 `git`,恢复后 `cmp`;判绿只认退出码,并确认报错点名被拆项。
- 守卫红了三不许(②ᵈ);**本单随改的测试是 D-111 定的需求变更**,注释里写依据。
- 隔离:`.claude/rules/multi-tenant-isolation.md` —— 这一支是玩家级查询,`tenantId` + `userId` 双作用域,来源只信请求里验过签的租户与玩家。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;可能为 0 的 `grep -c` 写 `|| true`。

### 提交
```
T09 AI 客服三方注单改由我方账本判定(与后台同一套判据 · 旧 id 兼容一版)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:独立 worktree 跑 typecheck / 单测 / 端到端 / docs:check,证伪逐份 `EXIT=1` 且点名,`git show --stat` 不出 §5,第 4 节逐条对到实现上。本单无页面改动,不需要实机截图。
- **回报固定五段**:① 做了什么(翻页怎么做的、`settledAt` 取哪个时刻)② 物证 ③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。
  遇到范围 / 口径 / 与既有冲突停下来问;对派单有不同意见照样停下来说。
