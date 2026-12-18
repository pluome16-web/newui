# T04 · 存量注单补号:分批 · 可重跑 · 先报数的回填命令

> 战役「注单编号与状态整改」第 4 单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md` · PRD `docs/prd/2026-09-08-round-number-and-status.md`(冻结;与本单冲突处以 plan 的裁决为准)。
> 落实的裁决:D-102(号存登记表)· D-107(六合彩按一次提交发号)· D-124(只有下过注的局才有号)·
> **D-128 ⑤(补号的日期段 = 这一局第一笔下注的落库时刻,不是「现在」)** · **D-129(六合彩没有 `groupId` 的老注:一注一个号)**。
> **从 master 起分支**(`afa62dc` 或更新 —— T03 已在上面)。本单**写库**(只写 `RoundNo` 一张表),§6 的规矩一条都不能省。

## 1. 背景

T03(已合 master `1f4ac9f`)让**新下的注**在下注那一刻拿号;**老局**第一次被派彩 / 退款 / 作废碰到时补号。
但大量老局**永远不会再被碰到**(早就结算完了),它们永远没有号。T06–T08 把号露出来之后,运营、客服、玩家看这些老注单
全是「编号未分配」,客服按号也查不到。本单交付一条**回填命令**,把三条线的存量注单一次补齐。

战役令对本单的硬要求(原样):**分批 · 可重跑 · 可中断续跑 · 先打印行数再动手**。「Fly 生产环境先不管」—— 本单只交付命令与本地验证,**不在任何生产环境跑**。

## 2. 范围 + 明确不做

### A · 命令本身:`scripts/roundno-backfill.ts` + npm 脚本 `roundno:backfill`
- **默认只报数、不写**:按「租户 × 三条线」打印 **总局数 / 已有号 / 待补**,然后退出;加 `--write` 才真写(先例见取证 ⑦:先试跑、再 `--write`)。
- **分批**:游标分页,每批默认 500,可 `--batch N`。**不许把某条线的全部行一次读进内存**(规模目标 10 万日活,见 `docs/product-goals.md`)。
- **可中断续跑**:中途 Ctrl-C / 崩溃之后再跑一次,**从头扫也只补还没号的** —— 幂等靠 `RoundNo` 的 `(tenantId, source, anchorKey)` 唯一锚,**不靠进度文件**。可选 `--tenant <id>` 只跑一个租户。
- **进度**:每批一行(线 · 租户 · 已处理 / 总数 · 本批新发)。
- **末尾复核**(照取证 ⑥ `playerno-backfill` 的写法):再数一遍待补,应为 0;不为 0 就列出是哪一档没补上。

### B · 三条线怎么补 —— 发号一律走 T03 的 `src/lib/roundNo.ts`,**不许另写一套发号**
- **自研**:每个 `GameRound` 一个号。锚 = `GameRound.id`,日期段 = `GameRound.createdAt`。调 `ensureRoundNo`。
- **三方**:**按局补,不按笔补**。
  - 锚 = `providerRoundKey(BET 行)`。**只许调这个函数算锚,不许在 SQL 里再拼一遍** —— 两处各写一份必然漂开,漂开的表现是同一局派彩时又补出第二个号,而两边各自看都对。
    做法建议:按批取 BET 行 → 在 TS 里算锚 → 按批查哪些锚已有号 → 只对缺号的调 `ensureProviderRoundNo`。
  - 日期段 = 这一局第一笔 BET 的落库时刻(D-128 ⑤)。`ensureProviderRoundNo` 本身就这样取、局内没有 BET 就返回 `null`。
  - **只从 `type = 'BET'` 的行出发** —— 一笔下注都没有的局天然不在回填面里(D-124)。
- **六合彩**:
  - 有 `groupId` 的:一组一个号,锚 = `groupId`,日期段 = 组内最早一注的 `createdAt`;
  - **`groupId` 为空的老注:一注一个号**(D-129),锚 = `bet:<LotteryBet.id>`(`bet:` 前缀让它与 UUID 形态的 groupId 不可能相撞);
  - **锚的规则抽成一个函数**(建议 `roundNo.ts` 的 `lotteryAnchorKey({ groupId, id })`):`placeBets` 改调它(一行),本脚本也调它。
    T08 露出时「按一注查号」也必须用同一个函数 —— 各写一份,六合彩玩家页就会查不到老注的号。

### C · 与线上发号并发安全
回填跑的同时,线上仍在给新注发号、给老局补号。**同一个锚两边同时到,只能有一个号** —— T03 的 `createMany({ skipDuplicates })` + 按锚回读已经保证,本单**用端到端钉住**(B8)。
**不许为回填开锁住业务表的长事务**:只读业务表、只写 `RoundNo`。

### D · 时区
日期段按**租户时区**:每个租户取一次(`reportTzOf`,带缓存),不要每行查一次。

### E · 自托管实例模式的提示(只写文档,不改代码)
`DEPLOYMENT_MODE=instance` 下,`RoundNo` 每插一行,捕获触发器就往 `OutboxEvent` 写一行(取证 ⑧)——**回填 N 局 = N 条待上报事件**。
在交接文档那一节写明:量大时按 `--tenant` 分批跑、观察 outbox 积压。
(捕获触发器按 `id` 取主键、`RoundNo` 主键叫 `no` 的问题**另开单处理**,本单不碰 `reporting.ts`。)

### F · 交接文档
- `docs/handover-deployment.md` §3「漏了会静默失效的动作」加一节,写法照取证 ⑦ 的样板:
  先试跑、再 `--write` · **为什么必须跑**(漏跑的表现:老注单全显示「编号未分配」、客服按号查不到 —— 不报错)·
  **什么时候跑:必须在 T03 那版代码上线之后**(先跑的话,「回填完 → 新代码上线」之间下的注又漏了;幂等,可以上线后再补跑一次)·
  幂等可反复跑 · 实例模式的 outbox 提示(E)。
- §4「命令分类」表加 `roundno:backfill` 一行(`test/handover.test.ts` 钉着:新 npm 脚本不分类 = 红;像一次性动作的脚本必须进 §3)。

### 明确不做
- 不露出(T06–T08);不改 T03 的发号口径;**不改 schema**;不动任何金额与账本;
- **不在 Fly 或任何生产环境跑**;本机 `betting` 库**只许跑只报数**(不加 `--write`,见 §4 最后一条);
- 不修捕获触发器的主键问题(另开单);不写 `docs/CHANGELOG.md`(D-73,归指挥官)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `scripts/roundno-backfill.ts`(新) |
| 2 | `package.json` 加 `"roundno:backfill": "tsx scripts/roundno-backfill.ts"` 一行 |
| 3 | `src/lib/roundNo.ts` 加 `lotteryAnchorKey`;`src/lib/lottery.ts` 的 `placeBets` 改调它(一行) |
| 4 | 单测(`test/` 下,锚函数 · 若把分批 / 游标抽成纯函数也一并测) |
| 5 | `scripts/e2e-roundno-backfill.ts`(新)+ 登记进回归聚合器 `scripts/test-rewards.mjs`(`test/regressionCoverage.test.ts` 要求每个 `e2e-*` 都在里面) |
| 6 | 文档(见下表) |
| 7 | 证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-04/*.log`,≥5 份,每份末行 `EXIT=1`。仓库 `.gitignore` 有 `*.log`,**用 `git add -f` 提交**(T03 / T10 先例) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 本单不改 schema |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 注单号那一节加一句:存量由 `roundno:backfill` 补,口径同补号(日期段按第一笔下注) |
| 新增模块 / 新文件 | ✅ | `docs/modules.md`(AUTO 块,`npm run docs:sync`) |
| 功能状态 | ✅ | `docs/product-architecture.md`:注单号「存量可回填,尚未露出」 |
| **新增 npm 脚本 / 一次性运维动作** | ✅ | `docs/handover-deployment.md` §3 新一节 + §4 一行(见 §2 F) |
| 「加功能要动哪几层」的约定 | ❌ | 约定没变(T03 已加「注单写入点」那一行) |
| 命令 / dev·prod 流程 | ❌ | 交接文档已覆盖,不另写 `operations.md` |
| 已实现功能 → 功能清单 · 玩家口径 → 知识库 | ❌ | 玩家与运营还看不到号 |
| CHANGELOG | ❌(不归你) | D-73 |

### 取证 ① T03 已在 master 的发号函数(`afa62dc`)

```
$ grep -nE '^export ' src/lib/roundNo.ts
41:export const ROUND_NO_MAX_TRIES = 4;
52:export class RoundNoExhaustedError extends DomainError {
59:export type RoundNoTx = Pick<Prisma.TransactionClient, 'roundNo'>;
61:export type ProviderRoundNoTx = Pick<Prisma.TransactionClient, 'roundNo' | 'providerTransaction'>;
63:export interface RoundNoAnchor {          (tenantId · source · anchorKey · userId · at · tzOffsetMin)
100:export async function ensureRoundNo(tx: RoundNoTx, a: RoundNoAnchor): Promise<string> {
137:export function ensureProviderRoundNoForBet(
157:export async function ensureProviderRoundNo(      ← 有号沿用;没号且局内有 BET 就按第一笔 BET 的 createdAt 补;没有 BET 返回 null
```

### 取证 ② 三方「一局」的锚(`src/lib/providerCapabilities.ts`)

```
199:export interface ProviderRoundKeyInput { provider; userId; gameCode: string | null; roundRef: string | null; txRef }
207:export function providerRoundKey(t: ProviderRoundKeyInput): string {
      return `${t.provider}|${t.userId}|${t.gameCode ?? ''}|${t.roundRef ?? t.txRef}`;
```

### 取证 ③ 三张业务表的字段与索引(`prisma/schema.prisma`)

```
GameRound           id · tenantId · userId · createdAt ;@@index([tenantId, createdAt]) · @@index([tenantId, userId, createdAt])
ProviderTransaction id · provider · tenantId · userId · type · gameCode? · roundRef? · txRef · createdAt ;
                    @@unique([provider, txRef]) · @@index([tenantId, createdAt]) · @@index([provider, createdAt]) · @@index([roundRef])
LotteryBet          id · tenantId · userId · groupId?(复式同批共享)· createdAt ;@@index([tenantId, userId, createdAt])
RoundNo             no(PK)· tenantId · source(INHOUSE|PROVIDER|LOTTERY)· anchorKey · userId · createdAt ;
                    @@unique([tenantId, source, anchorKey]) · @@index([tenantId, userId])
```

### 取证 ④ 本机两个库的存量(2026-09-10,T03 合入后)

```
betting      · 自研局 74 · 三方下注 308 · 六合彩提交 3 · 已有号 0    · 租户 6
betting_test · 自研局 0  · 三方下注 2   · 六合彩提交 60 · 已有号 1156 · 租户 4
```
(`betting` 的 :3000 实例还跑着 T03 之前的构建,所以那里一个号都还没有。)

### 取证 ⑤ 六合彩 `groupId` 为空的老注

```
betting      · 六合彩注 10  · groupId 为空 0
betting_test · 六合彩注 128 · groupId 为空 56(最早 2026-03-07;来自几个 E2E 夹具直接 prisma.lotteryBet.create 不带 groupId)
$ git grep -nE 'lotteryBet\.(create|createMany)\(' -- src    → 只有 src/lib/lottery.ts:346,且 placeBets 每次都 crypto.randomUUID() 生成 groupId(:305)
```
生产上有没有 `groupId` 出现之前的老注,本机查不到 —— 所以口径必须覆盖空值(D-129)。

### 取证 ⑥ 回填命令的先例:`scripts/playerno-backfill.ts`

```
① 幂等:已有编号的跳过,可以反复跑 · ② 只写 null 的行,绝不覆盖已有编号 · ③ 逐个分配、撞号自动重试,与注册路径共用同一套逻辑
开头:「玩家共 N 人,其中 M 人没有编号」→ 逐个分配(前 5 个与每 500 个打一行)→ 末尾复核「仍无编号 0 · 形态不合法 0 · 去重后 X/X」
package.json:34  "playerno:backfill": "tsx scripts/playerno-backfill.ts"
```

### 取证 ⑦ 交接文档的写法与守卫

```
docs/handover-deployment.md:253  ## 3. 漏了会**静默失效**的动作
docs/handover-deployment.md:393  ### 归集记录的 Tron 代币合约回填(…)   ← 样板:
    npx tsx scripts/sweep-token-contract-backfill.ts          # 先试跑,看会改什么
    npx tsx scripts/sweep-token-contract-backfill.ts --write  # 再真写
    **为什么必须跑** … 幂等、可反复跑;**执行时机不敏感**(…)
docs/handover-deployment.md:963  ## 4. 命令分类(全部 npm 脚本)  | 命令 | 类别 | 说明 |
test/handover.test.ts:16  每个 npm 脚本都被分类过(加了脚本不写说明 = 这里红)
test/handover.test.ts:48  形如「一次性运维动作」的脚本必须进 §3,不能只躺在 §4 的表里
scripts/release-notes-ops.mjs:23-24  新增的 scripts/*.ts **且** 被 §3 点了名 → 自动进发布说明「一次性运维动作」那一条(T05 靠它)
```

### 取证 ⑧ 实例模式下的捕获(`src/lib/reporting.ts`)

```
226  export function isInstanceMode(): boolean { return process.env.DEPLOYMENT_MODE === 'instance'; }
234  export async function installCaptureTriggers(db) { … 每张业务表 AFTER INSERT/UPDATE/DELETE → INSERT INTO "OutboxEvent" … }
本机两库:非内部触发器 0 个(中心化模式,不装)
```
→ 本机跑回填不产生 outbox;实例模式下每补一个号多一条待上报事件。

### 取证 ⑨ 触碰面此刻干净(2026-09-10)

```
git -C <主树> status --porcelain -- package.json docs/handover-deployment.md docs/operations.md src/lib/roundNo.ts scripts/test-rewards.mjs scripts/   → 空
各未合分支 git log master..<分支> -- 上述路径                                                                        → 都为空
```
**开工时再跑一次**(连同 `src/lib/lottery.ts`、`docs/flows.md`、`docs/product-architecture.md`)。

## 4. 完成判据

### 行为(真库 `betting_test`,端到端 `scripts/e2e-roundno-backfill.ts`;夹具租户自建、跑完删掉)
- [ ] **B1 只报数不写**:造三条线的无号老数据 → 默认运行打印每租户 × 每线的「总 / 已有 / 待补」,`RoundNo` 行数不变。
  **测量工具先证明是对的**:脚本报的待补数必须等于端到端用**另写的独立 SQL** 数出的数;有数字差先解释差在哪,说不清 = 工具不可信,别往下做。
- [ ] **B2 `--write` 补齐**:三条线待补全部拿到号、号合法(`isValidRoundNo`);末尾复核待补 = 0。
- [ ] **B3 日期段**:号的前 6 位 = 这一局第一笔下注那一刻的**租户时区日** —— 三条线各造一条「UTC 与租户时区不同日」的时刻来验。
- [ ] **B4 幂等**:再跑一次 `--write`,零新增。
- [ ] **B5 中断续跑**:跑到一半中止(`--max N` 或注入中断均可)→ 再跑补完剩余;总号数 = 局数,无重复。
- [ ] **B6 口径**:只有 CREDIT / ADJUST、没有 BET 的三方局**不补号**;没有 `groupId` 的老六合彩注**一注一个号**;有 `groupId` 的**一组一个号**;三方同一局多笔 BET 只有一个号。
- [ ] **B7 已有号不动**:T03 下注时发的、派彩时补的号,回填后号不变、行数不变。
- [ ] **B8 并发**:回填与线上 `ensureProviderRoundNo` / `ensureRoundNo` 对**同一个锚**同时发 → 只有一个号。
- [ ] **B9 租户**:`--tenant A` 只动 A;两个租户同一个锚各自一个号。
- [ ] **B10 分批**:把批大小设成 2 跑一次 → 分多批完成、每批一行进度;源码层钉住三条线的查询都带分页(`take` + 游标),没有一次性全量读取。
- [ ] **B11 锚单源**:`placeBets` 与回填都经 `lotteryAnchorKey`;三方回填的锚只经 `providerRoundKey` —— 各一条会红的守卫(纪律 ②⁷,不合并成一条)。

### 证伪(≥5 份,守卫**两个方向都要断**,每份末行 `EXIT=1`,报错文案要点名被拆的那一项)
- [ ] **F1** 三方改成按笔补(每笔 BET 一个锚)→ B6「同一局多笔 BET 只有一个号」红。
- [ ] **F2** 日期段改用「现在」→ B3 红。
- [ ] **F3** 去掉「默认只报数」(默认就写)→ B1 红。
- [ ] **F4** 空 `groupId` 的老注共用一个锚 → B6 红。
- [ ] **F5** 游标不前进(每批重复取第一批)→ B5 或 B10 红。
证伪恢复:改前 `cp` 字节级备份,备份与修改写在同一条命令里;恢复只用这份备份,**恢复命令里不许出现 `git`**;每次证伪各自一份新备份,恢复后 `cmp` 核一次。

### 收尾(判绿只认退出码)
- [ ] `npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先在 master 上跑一次基线);`npm run docs:check` → `EXIT=0`。
- [ ] `e2e-roundno-backfill`(新)全绿;T03 的 `e2e-round-no` 与 `e2e-lottery` 仍全绿(`betting_test`)。
- [ ] **本机主库演练(只报数)**:对本机 `betting` 跑一次**不加 `--write`** 的 `npm run roundno:backfill`,把输出贴进回报;
  与取证 ④ 的「74 / 308 笔 / 3」对一遍 —— 三方那一栏脚本报的是**局数**不是笔数,说清两者差在哪。**不许对 `betting` 加 `--write`**(是否在本机主库真写,由 PO 定)。

## 5. 文件触碰面

```
scripts/roundno-backfill.ts                          (新)
scripts/e2e-roundno-backfill.ts                      (新)
scripts/test-rewards.mjs                             (只加一行登记)
package.json                                         (只加一行脚本)
src/lib/roundNo.ts                                   (加 lotteryAnchorKey)
src/lib/lottery.ts                                   (placeBets 改调 lotteryAnchorKey,一行)
test/                                                (新测试;既有守卫若必须随改,列进回报并写理由)
docs/handover-deployment.md · docs/flows.md · docs/modules.md · docs/product-architecture.md
docs/campaigns/2026-09-08-注单编号与状态/verify/task-04/   (新,证伪留档)
```
**不碰** `prisma/`、两个钱包、`src/games/`、`src/lib/pendingRounds.ts`、`src/lib/reporting.ts`、`docs/CHANGELOG.md`。
全租户扫描写在 `scripts/` 里(`tenantScopeGuard` 只扫 `src/`);若你判断要把扫描抽进 `src/lib/`,须在 `src/lib/crossTenantSweeps.ts` 登记一条并写清理由,**列进回报**。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报,不碰。
  本单要写的 4 份 `docs/*.md` 逐份查过再动。
- **只 `git add` 自己动过的路径,禁 `-A`**;暂存区校验与提交写在同一条命令里:
  `git add <路径…> && test "$(git diff --cached --name-only | wc -l)" -eq <N> && git commit …`;提交前 `git diff --cached --stat` 确认没有别人的路径。
- 不合并、不推远端、不动 master;**不跑 `npm run build` / `db push`**。本单不改 schema,不需要 `prisma generate`:
  共享数据库客户端已于 2026-09-10 由指挥官重生成、含 `RoundNo`;若你的 `node_modules` 是自己的一份而里面没有 `RoundNo`,
  按 T03 的规矩(确认不是软链)再在**自己那份**上 generate,**绝不在软链上 generate**。
- **端到端只连 `betting_test`**;本机 `betting` 只许跑只报数那一次(只读)。测试读 `.env` 用 `node/tsx --env-file=<主树 .env>`,命令里预设的 `DATABASE_URL` 优先(T03 先例)。
- 证伪一律在独立 worktree;主树里别人的在途文件一个都不许动(含 `git stash`)。
- 判绿只认退出码(`cmd > f 2>&1; echo "EXIT=$?"`),不许 `| head -N` 判有没有错。
- 守卫红了三不许(change-discipline ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;结果可能为 0 的 `grep -c` 写 `|| true`(教训 L-78)。
- 仓库已设 `core.quotePath=false`。
- 涉及的 rule:`.claude/rules/multi-tenant-isolation.md`(回填是全租户扫描,每条查询带 `tenantId`;写入的号必须落在它所属的租户下)·
  `.claude/rules/change-discipline.md`(②′ 写完守卫当场证伪 · ②ˣ 口径用真数据喂 · ②⁵ 恢复不许用 git · ②⁷ 逐处钉 · ①‴ 当前数据不是生产数据)。

### 提交
```
T04 注单号存量回填:roundno:backfill(默认只报数 · 分批 · 可重跑)+ 六合彩锚单源
```
末尾按仓库约定加 `Co-Authored-By:` 那一行。

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:独立 worktree 检出你的提交跑 typecheck / 单测 / 端到端 / docs:check,证伪留档逐份 `EXIT=1` 且点名被拆项,
  `git show --stat` 不出 §5,**第 4 节逐条对到实现上**。本单无页面改动,不需要实机截图。
- **回报固定五段**:① 做了什么(文件级;三条线各自的锚与日期口径一句话)② 物证(命令末行带 `EXIT=`;证伪留档路径;本机 `betting` 只报数的原始输出;与取证 ④ 的数字差)
  ③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。
  遇到 CLAUDE.md 第 0 步「必须问」的五类(范围 / 归属 / 口径 / 与既有冲突 / 真金)停下来问;对派单有不同意见照样停下来说,不要自己改口径。
