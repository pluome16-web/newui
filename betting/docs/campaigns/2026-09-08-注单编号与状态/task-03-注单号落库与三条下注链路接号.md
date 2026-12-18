# T03 · 注单号落库 + 三条下注链路接号

> 战役「注单编号与状态整改」第 3 单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md` · PRD `docs/prd/2026-09-08-round-number-and-status.md`(已冻结,与本单冲突处**以 plan 的裁决为准**)。
> 本单落实的裁决:D-102(号存新建登记表)· D-107(六合彩按一次提交发号)· D-109(发号连撞 4 次挡下注)· D-119(本地跑通 EliteHubz 钱包端到端)· **D-123(发号失败回什么码)· D-124(什么算注单)**。
> **从 master 起分支。** ⚠️ **本单改数据库结构、改三条下注的资金事务 —— 全战役风险最高的一单。§6 的五条硬规矩一条都不能省。**

## 1. 背景

一笔注单今天在平台里有三套互相对不上的号,都不是给人用的。T01 已经做好了 16 位注单号的纯层(`src/lib/roundNoSpec.ts` / `roundNoGen.ts`,已在 master)。
**本单把「每一笔注单都有一个号」落进数据库**:新建一张号登记表;自研游戏、三方游戏(cryptogame / EliteHubz)、六合彩三条下注链路,在**各自的下注事务里**调同一个发号函数。

本单**只落库、不露出**:后台注单页显示号是 T06,玩家端是 T07,AI 客服与六合彩玩家页是 T08;存量注单补号是 T04;发布验证是 T05。

## 2. 范围 + 明确不做

### A · 新表(D-102)

- 新建一个模型,建议名 `RoundNo`(另起名要写理由):
  - `no String @id` —— 16 位注单号,**存字符串**;
  - `tenantId String` · `source` 三档(自研 / 三方 / 六合彩;用 Prisma 枚举还是字符串由你定,写理由)· `anchorKey String` · `userId String` · `createdAt DateTime @default(now())`;
  - **`@@unique([tenantId, source, anchorKey])`** —— 这是幂等锚:同一笔注单再来一次(对方重投、并发两笔同局派彩),天然不会发出第二个号;
  - `@@index([tenantId, userId])`(T08 按玩家查号要用)。
- **锚是什么**:自研 = `GameRound.id`;三方 = `providerCapabilities.providerRoundKey(...)`(**不许手拼**,它的注释写明了为什么:局号跨玩家跨游戏会撞);六合彩 = `groupId`(一次提交一个号,同组各注共享,D-107)。
- **不给三张业务表加任何列,不给任何已有表加唯一约束。** 这是 D-102 的全部意义:给已有表加唯一约束会被发布流水线的数据库闸整批拦下(`docs/handover-deployment.md` §3 两次实撞);新建一整张表不触发它。

### B · 发号函数 `src/lib/roundNo.ts`(带 `server-only`,分配层)

签名建议 `ensureRoundNo(tx, { tenantId, source, anchorKey, userId, at, tzOffsetMin }): Promise<string>`,顺序:

1. 按 `(tenantId, source, anchorKey)` 查,**有就原样返回**;
2. 没有 → `newRoundNo(siteDate(at, tzOffsetMin))` 生成一个 → `tx.<模型>.createMany({ data: [...], skipDuplicates: true })`;
3. `count === 1` → 返回;`count === 0`(号撞了,或同一个锚被并发抢先)→ **再按锚读一次**,读到就用它;
4. 读不到 → 换一个号重试,**最多 4 次**;仍失败 → 抛一个 `DomainError` 子类 **并** 用 `opsAlert.fireAlert` 发一条运营告警(D-109;失败必须有信号)。

两条硬口径:
- **禁止 `create` + 捕获 `P2002`**。事务里撞唯一约束会让 Postgres 把**整个下注事务**标成 ABORT,之后每条语句都失败(ADR-21 约束 1,`docs/decisions.md:226`)。`createMany({ skipDuplicates: true })` 走的是 `ON CONFLICT DO NOTHING`,不会毒化事务。
- **时区在事务外取**:`reportTzOf(tenantId)`(它读的是带缓存的 `tenantById`,不会每注多查一次库)。号的前 6 位 = **下注那一刻的租户时区日**。

### C · 12 个写入点逐处表态(D-124:**只有下过注的局才有号**)

规则一句话:**发号的触发 = 这一局里有下注。** 下注时发;同一局后来的派彩、退款、作废、补录**沿用**那一局的号 —— 这一局还没号(上线前下的老注第一次被碰到)就**补发**;一局里一笔下注都没有的纯入账 / 调整**不发号**(它不是注单)。

| 写入点(master 行号,开工先重 grep) | 所在函数 | 写的是 | 表态 |
|---|---|---|---|
| `src/games/engine.ts:155` | `playGame` | 自研一局 | **发号**(锚 `GameRound.id`) |
| `src/integrations/cryptogame/wallet.ts:273` | `cgBet` | BET | **发号** |
| `src/integrations/cryptogame/wallet.ts:351` | `cgWin` | WIN | **补号**(局内有 BET 且无号时) |
| `src/integrations/cryptogame/wallet.ts:476` | `cgRollback` | REFUND | **补号** |
| `src/integrations/elitehubz/wallet.ts:373` | `ehDeduct` | BET | **发号** |
| `src/integrations/elitehubz/wallet.ts:506` | `ehWin` | WIN | **补号** |
| `src/integrations/elitehubz/wallet.ts:612` | `ehComplete` | WIN / COMPLETE | **补号** |
| `src/integrations/elitehubz/wallet.ts:1027` | `ehApplyPlan` | 退款族多腿 | **补号**(局内有 BET 才补) |
| `src/integrations/elitehubz/wallet.ts:1423` | `ehUnanchoredCall` | CREDIT / ADJUST(无锚入账) | **不发**(不是注单;挂在有下注的局上的,那一局下注时已经有号) |
| `src/lib/cryptogameRecon.ts:393` | `sweepOrphanBets` | REFUND(孤儿注退款) | **补号** |
| `src/lib/lottery.ts:342` | `placeBets` | 六合彩一次提交 | **发号**(锚 `groupId`,`lottery.ts:303` 生成) |
| `src/lib/pendingRounds.ts:348` | `voidPendingRound` | REFUND(人工作废) | **补号** |

**每一处的表态都要有一条会红的测试钉住**(纪律 ②⁷:一条断言盖 12 处 = 少一处照样绿)。你判断某处表态应该不同,**停下来说**,不要自己改口径。

### D · 发号失败怎么回(D-123)

- **三方钱包回各家的「我方内部错误」码**:cryptogame `CgError.BUSY`(5000),EliteHubz `EhCode.ERROR`(-1)—— 与两家现有的 `internal_error` 同一档。
  理由(已裁,不要改):撞号是纯随机的,对方重投一次几乎一定成功;回「拒绝」类的码(参数错、超限)反而给玩家一个误导性的失败原因。
- **自研**:`DomainError` → 玩家看到一句能懂的「下注失败,请重试」类原因,**不许 500**。
- **发号必须在幂等短路之后**:同一笔的重投要原样返回首次结果,不进发号(与单笔上限同一条顺序规矩,`test/betLimits.test.ts` 钉着那一条,照它的写法给发号也钉一条)。
- **发号失败 → 整个下注事务回滚**:账本零变动、没有半截流水、没有半截号。

### 明确不做

- 不回填存量(T04);不露出号(T06 / T07 / T08);不改发布说明(T05);
- **不给已有表加列 / 唯一约束**;不改 `providerRoundKey`;不动三方钱包的幂等锚与任何金额逻辑;不改账本记账;
- 不给纯入账 / 调整发号(D-124);
- 不写 `docs/CHANGELOG.md`(D-73,归指挥官)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `prisma/schema.prisma` 新模型(+ 可能的枚举) |
| 2 | `src/lib/roundNo.ts`(新,分配层) |
| 3 | §2 C 表里 12 处写入点的接线(`engine.ts` · 两个 wallet · `lottery.ts` · `cryptogameRecon.ts` · `pendingRounds.ts`) |
| 4 | 两个钱包路由的错误映射(若需要改):`src/app/api/integrations/{cryptogame,elitehubz}/wallet/[action]/route.ts` |
| 5 | 测试:单测(`test/` 下新文件)+ 新端到端 `scripts/e2e-round-no.ts`,**并登记进回归聚合器 `scripts/test-rewards.mjs`**(`test/regressionCoverage.test.ts` 要求每个 `e2e-*` 都在聚合器里) |
| 6 | 文档(见下方回写表) |
| 7 | 证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-03/*.log`,≥5 份,每份末行 `EXIT=1` |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ✅ | `docs/data-model.md`(AUTO 块跑 `npm run docs:sync` 重生成 + 新模型的说明)· `docs/architecture.md` |
| 新增 / 改业务流程 | ✅ | `docs/flows.md`:三条下注链路各写一句「下注事务内发号」+ 失败怎么回 |
| 新增模块 / 新文件 | ✅ | `docs/modules.md`(AUTO 块,`npm run docs:sync`) |
| 「加功能要动哪几层」的约定 | ✅ | `docs/change-map.md` 加一行「注单写入点」:改任何下注 / 流水写入点,连带 `ensureRoundNo` 表态 |
| 功能状态 | ✅ | `docs/product-architecture.md` 一句:注单号已落库、**尚未露出** |
| 已实现功能 → 功能清单 | ❌ | 玩家与运营还看不到任何东西,T06–T08 露出时再加 |
| 玩家侧口径 → 知识库 | ❌ | 同上 |
| 运维动作 → 交接文档 | ❌ | 回填是 T04 的事 |
| CHANGELOG | ❌(不归你) | D-73 |

### 取证 ① T01 已在 master 的函数

```
$ git show master:src/lib/roundNoSpec.ts | grep -n "^export"
47:export const ROUND_NO_LEN = 16;
50:export const ROUND_NO_RAND_LEN = 10;
59:export const ROUND_NO_RE = /^\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{10}$/;
67:export function isValidRoundNo(v: string | null | undefined): boolean {
93:export function roundNoFrom(siteDay: string, rand: () => number): string {
113:export function formatRoundNo(no: string): string {
128:export function parseRoundNo(q: string | null | undefined): string | null {
139:export function looksLikeRoundNo(q: string | null | undefined): boolean {
$ git show master:src/lib/roundNoGen.ts | grep -n "^export"
34:export function newRoundNo(siteDay: string): string {
```
`roundNoFrom` 收 `YYYY-MM-DD`(`siteTime.siteDate()` 的输出),不合法就抛。

### 取证 ② 12 个写入点

```
$ git grep -n -E "providerTransaction\.(create|createMany)\(|gameRound\.create\(|lotteryBet\.createMany\(" master -- src
src/games/engine.ts:155                  gameRound.create
src/integrations/cryptogame/wallet.ts:273 / 351 / 476
src/integrations/elitehubz/wallet.ts:373 / 506 / 612 / 1027(createMany)/ 1423
src/lib/cryptogameRecon.ts:393
src/lib/lottery.ts:342                   lotteryBet.createMany
src/lib/pendingRounds.ts:348             providerTransaction.createMany
```
所在函数与流水类型见 §2 C 表(逐行从源码取的)。`ehUnanchoredCall`(1423)写的是 `type: isCredit ? 'CREDIT' : 'ADJUST'`、`roundRef: roundId || null` —— 没有下注。

### 取证 ③ 租户时区取数有缓存

```
$ git show master:src/lib/reportTz.ts | sed -n 17,20p
export async function reportTzOf(tenantId: string): Promise<number> {
  const t = await tenantById(tenantId);
  return t ? tenantTzOffsetMin(t) : DEFAULT_TZ_OFFSET_MIN;
}
$ git show master:src/lib/tenant.ts | sed -n 85,87p
export async function tenantById(id: string): Promise<Tenant | null> {
  return cachedTenantById(id);
}
```

### 取证 ④ 两家的错误码与「我方内部错误」的先例(D-123 的依据)

```
cryptogame(src/integrations/cryptogame/wallet.ts:46 起):OK 0 · INSUFFICIENT 1001 · PLAYER_INVALID 1002 · TXN_NOT_FOUND 1006 ·
  GAME_NOT_OPEN 1007 · BAD_PARAMS 1008 · IP_FORBIDDEN 1009 · SESSION_INVALID 1010 · ACCOUNT_FROZEN 1011 · BUSY 5000
  先例:路由 catch 段 `return cgErr(CgError.BUSY, 'internal_error')`(route.ts:96)
EliteHubz(src/integrations/elitehubz/wallet.ts:52 起):ERROR -1 · OK 0 · PLAYER_NOT_FOUND 201 · PLAYER_INACTIVE 202 · SESSION_EXPIRED 203 ·
  INSUFFICIENT 301 · STAKE_OUT_OF_RANGE 302 · ROUND_NOT_FOUND 401 · TXN_NOT_EXIST 501 · DUPLICATED 502 · BAD_PARAMETER 905 · UNSUPPORTED 906
  先例:路由 catch 段 `return envelope(EhCode.ERROR, 'internal_error', null)`(route.ts:186);
  wallet.ts:175–177 的注释写明 -1 / 500 对方会当成我方故障并重投 —— 对「作废之后」那种重投多少次都一样的情形不对,对「随机撞号」恰好是对的
```

### 取证 ⑤ 告警与表的位置

```
$ git show master:src/lib/opsAlert.ts | grep -n "^export async function fireAlert"
84:export async function fireAlert(alert: OpsAlert): Promise<'sent' | 'throttled' | 'no-channel' | 'failed'> {
$ git show master:prisma/schema.prisma | grep -nE "^model (User|ProviderTransaction|GameRound|LotteryBet) "
66:model User {   975:model ProviderTransaction {   1349:model GameRound {   2884:model LotteryBet {
```
`prisma/CLAUDE.md`:业务表必须有 `tenantId` 并建索引;改完 `npx prisma generate`;绝不对 `betting` 跑破坏性迁移(本单是纯新增表,不破坏)。

### 取证 ⑥ 端到端覆盖,以及 CI 不跑的那两条

```
$ git show master:scripts/test-rewards.mjs | grep -nE "e2e-(lottery|nonce-replay|cryptogame|elitehubz)\.ts|httpSteps"
90:  ['六合彩结算 E2E', 'npx', ['tsx', 'scripts/e2e-lottery.ts']],
217:  ['nonce 防重放 E2E', 'npx', ['tsx', 'scripts/e2e-nonce-replay.ts']],
245:const httpSteps = [
248:  ['cryptogame 钱包 HTTP E2E', 'scripts/e2e-cryptogame.ts'],
253:  ['EliteHubz 钱包 HTTP E2E', 'scripts/e2e-elitehubz.ts'],
$ git grep -n "SKIP_HTTP: '1'" master -- .gitea/workflows/deploy.yml
.gitea/workflows/deploy.yml:172:          SKIP_HTTP: '1'
```
→ **两个钱包的 HTTP 端到端 CI 都不跑**,本单两个钱包都要改,所以**两条都要本地跑通**(EliteHubz 那条是 D-119 写死的;cryptogame 那条同理)。跑法见 §6 第 5 条。

### 取证 ⑦ 触碰面此刻干净

```
F=(prisma/schema.prisma src/games/engine.ts src/integrations/cryptogame/wallet.ts src/integrations/elitehubz/wallet.ts
   src/lib/lottery.ts src/lib/cryptogameRecon.ts src/lib/pendingRounds.ts
   "src/app/api/integrations/cryptogame/wallet/[action]/route.ts" "src/app/api/integrations/elitehubz/wallet/[action]/route.ts")
git status --porcelain -- "${F[@]}"                      → 空
各分支 git log master..<分支> -- "${F[@]}"               → 都为空
```
2026-09-10 的结果:主树没有人在改这些文件,也没有未合进 master 的分支碰过它们。**开工时再跑一次。**

### 取证 ⑧ 依赖目录可能是软链到主树的共享那一份(§6 第 1 条的依据)

```
2026-09-10 实查各 worktree 的 node_modules:
  l76-spec-guard / protocol-d118 / 某执行会话临时目录 → 软链 → /Users/luckin/Documents/AI/betting-saas/node_modules
  fervent-euler-4f997f / laughing-haibt-378417          → 自己的一份(实目录)
主树 :3000 上有一个实例(pid 95192),它用的就是主树 node_modules 里的 Prisma 客户端
```

## 4. 完成判据

### 行为(喂真实数据跑,不许只 grep 源码)
- [ ] **B1** 三条线各下一注 → 登记表各多一行;号 16 位、过 `isValidRoundNo`、前 6 位 = **租户时区**的下注日(拿一个 UTC 与租户时区跨日的时刻验)。
- [ ] **B2** 同一笔重投(走幂等短路)→ **不发第二个号**,返回首次结果。
- [ ] **B3** 同一局并发两笔派彩 → 这一局**只有一个号**。
- [ ] **B4** 三方同一局 BET / WIN / REFUND 共用一个号;六合彩同一次提交各注同号;自研一局一号。
- [ ] **B5** 局内一笔下注都没有的纯入账 / 调整 → **不发号**(D-124)。
- [ ] **B6** 上线前就存在的老局(有 BET、无号),第一次被派彩 / 退款 / 作废碰到 → **补发**,且只补一次。
- [ ] **B7** 注入固定随机源让号撞上 → 换号重试后成功;连撞 4 次 → 抛业务错误、**下注失败、账本零变动、没有半截流水**、`fireAlert` 恰好一条;cryptogame 回 5000、EliteHubz 回 -1、自研不是 500(D-123)。
- [ ] **B8** 租户隔离:两个租户用同一个锚各自发号互不影响(唯一键含 `tenantId`)。
- [ ] **B9** 发号在幂等短路**之后**(照 `test/betLimits.test.ts` 的写法钉顺序)。
- [ ] **B10** §2 C 表 12 处**逐处**有一条会红的测试钉住表态(发号 / 补号 / 不发)。

### 证伪(≥5 份,留档 `verify/task-03/*.log`,末行 `EXIT=1`,报错文案要点到被拆的那一项)
- [ ] **F1** 从 `cgBet` 拿掉发号 → B1 / B10 红。
- [ ] **F2** 把发号挪到幂等短路之前 → B2 / B9 红。
- [ ] **F3** 唯一键里去掉 `tenantId` → B8 红。
- [ ] **F4** 重试上限改成 1 → B7 红。
- [ ] **F5** 纯入账也发号 → B5 红。
证伪恢复:改前 `cp` 字节级备份、备份与修改写在同一条命令里;恢复只用该备份,**恢复命令里不许出现 `git`**;每次证伪各自一份新备份。

### 端到端(判绿只认退出码,**不许 `| head -N` 判有没有错**)
- [ ] **E0 基线**:开工前先在 master 上跑一次两个钱包的 HTTP 端到端,**记下基线结果** —— 基线就红的组,之后照原样上报,不当成你的问题,也不许去改它。
- [ ] **E1** `npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减;`npm run docs:check` → `EXIT=0`。
- [ ] **E2** `scripts/e2e-round-no.ts`(新,已登记进聚合器)→ 全绿。
- [ ] **E3** `e2e-lottery` · `e2e-nonce-replay` · `e2e-rounds-fold`(`betting_test`)→ 全绿。
- [ ] **E4** **`scripts/e2e-cryptogame.ts` 与 `scripts/e2e-elitehubz.ts` 本地整个脚本跑通**(EliteHubz 那条到最后一行「✅ EliteHubz 钱包 HTTP E2E 通过(N 组断言)」,2026-09-10 为 56 组;D-119)。
- [ ] **P(只报数,不设门槛)** `scripts/bench-play.ts` 改前改后各跑一次,报两个数 —— 每注多一次查询 + 一次插入,「10 万日活」要先量(`docs/product-goals.md`)。

## 5. 文件触碰面

```
prisma/schema.prisma
src/lib/roundNo.ts                                   (新)
src/games/engine.ts
src/integrations/cryptogame/wallet.ts
src/integrations/elitehubz/wallet.ts
src/lib/lottery.ts
src/lib/cryptogameRecon.ts
src/lib/pendingRounds.ts
src/app/api/integrations/cryptogame/wallet/[action]/route.ts   (仅错误映射,若需要)
src/app/api/integrations/elitehubz/wallet/[action]/route.ts    (仅错误映射,若需要)
scripts/e2e-round-no.ts                              (新)
scripts/test-rewards.mjs                             (只加一行登记)
test/                                                (新测试;既有守卫若必须随改,列进回报并写理由)
docs/data-model.md · docs/architecture.md · docs/flows.md · docs/modules.md · docs/change-map.md · docs/product-architecture.md
docs/campaigns/2026-09-08-注单编号与状态/verify/task-03/   (新,证伪留档)
```
**钉着这些文件的既有守卫很多**(`git grep -l` 出 70 个测试文件),其中最相关的:`walletGuards` · `betLimits` · `ehDoublePayGuards` · `cryptogameContract` · `elitehubz` · `lottery` · `pendingRoundVoid` · `tenantScopeGuard` · `rawSqlTenantGuard` · `concurrencyHygiene` · `ledgerJournal`。改之前先读它们钉的是什么(教训 L-70)。除此之外一个文件都不许动。

## 6. 规矩摘要

### 五条硬规矩(本单特有,一条都不能省)

1. **依赖目录必须是你自己的一份,才许重新生成数据库客户端。** 开工先 `ls -ld node_modules`:是软链的话,**只许用 `unlink node_modules` 断开**(**绝不许 `rm -rf node_modules/`** —— 带结尾斜杠会顺着软链把主树的依赖整个删掉),再 `cp -Rc /Users/luckin/Documents/AI/betting-saas/node_modules ./node_modules`(macOS 写时复制,几秒钟)。**之后**才许 `npx prisma generate`。
   理由:软链时 `generate` 会改写**所有会话共用**的客户端,主树 :3000 上正在跑的实例就用着它 —— 2026-08-17 就这样弄挂过一个实例。
2. **推数据库放到交付前最后一步,两个库都推。** 先确认主树里 `prisma/schema.prisma` 没有别人的在途改动(`git -C <主树> status --short -- prisma/schema.prisma` 为空);
   对本机 `betting_test` 与 `betting` 各 `DATABASE_URL=<库> npx prisma db push`(**不带** `--accept-data-loss`;本单是纯新增表,出现数据丢失警告就说明改错了,停下来)。
   回报里写明推库的时间 —— 从那一刻起,两个库比 master 多一张表,别的会话从旧 schema `db push` 会被拦(安全方向),指挥官需要尽快合入。
3. **发号在幂等短路之后、同一个事务之内;失败整笔回滚。** 事务里**绝不用 `create` + 捕获唯一冲突**(见 §2 B)。
4. **资金铁律不因本单放松**:不改任何金额、不改账本记账、不改幂等锚;`src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md` 编辑时会自动加载,照办。
5. **两个钱包 HTTP 端到端的跑法**(D-119 写死,配方原文在 `docs/campaigns/2026-09-09-系数按场馆定价/task-103-e2e-elitehubz夹具补场馆行.md` §7):
   - **不许 `npm run build`,不许不带 `SKIP_HTTP=1` 的 `npm run test:rewards`**;
   - 起隔离的 dev 实例:`DATABASE_URL=<betting_test> NEXT_DIST_DIR=.next-t03-dev PLATFORM_ADMIN_HOST= npx next dev -p <先用 lsof 探过的空闲端口>`,
     再 `DATABASE_URL=<betting_test> BASE_URL=http://localhost:<端口> npx tsx scripts/e2e-elitehubz.ts`(cryptogame 那条同理);
   - cryptogame 那条要求实例与脚本用**同一把** `CUSTODY_ENC_KEY`,两边都从 `.env` 读,**别给任何一边单独塞一把**(脚本头第 18–19 行);
   - `next dev` 冷启时 ㊶a 可能红一次(首次编译慢于拨测的 5 秒),**热实例重跑即绿**,不当缺陷修、不改断言;
   - 真红了**原样上报**:不改断言、不加豁免、不改被扫内容的措辞(纪律 ②ᵈ);
   - 收尾关实例、删 `.next-t03-dev`,`next dev` 往 `tsconfig.json` 加的那一行**只摘自己那一行**。

### 并行会话
- **只 `git add` 自己动过的路径;禁 `-A`**;暂存区校验与提交写在**同一条命令**里:`git add <路径…> && test "$(git diff --cached --name-only | wc -l)" -eq <N> && git commit …`。
- **本单要写的 6 份 `docs/*.md`,开工前逐份 `git status --short -- <路径>`**;在途就一个字都不碰,退回并在回报里写明。
- 不合并、不推远端、不动 master;E2E 与实机**只连 `betting_test`**(推库那一步除外,见第 2 条)。
- 仓库已设 `core.quotePath=false`,git 输出里的中文路径是原样的。复杂的核验命令建议写成 `bash` 脚本、带 `set -euo pipefail` 执行(指挥官这边 zsh 的拆词和修饰符坑过三次,教训 L-78)。

### 本单涉及的 rule
- `.claude/rules/money-and-ledger.md`(下注事务)· `.claude/rules/multi-tenant-isolation.md`(新表带 `tenantId`,查号带租户;新加的集合查询会被 `tenantScopeGuard` 扫到)· `prisma/CLAUDE.md`。
- `.claude/rules/change-discipline.md`:②′ 写完守卫当场证伪 · ②ˣ 判定口径用真数据喂 · ②⁵ 证伪恢复不许用 `git` · ②⁷ 12 处逐处钉 · ②ᵈ 守卫红了三不许 · ②ᶠ 暂存区校验与提交同一条命令。

### 提交
```
T03 注单号落库:新建号登记表 + 三条下注链路在事务内发号(12 处逐处表态)
```
末尾按仓库约定加 `Co-Authored-By:` 那一行。

## 7. 验收方式

- **指挥官核两层**:① 机械证据 —— 独立 worktree 检出你的提交跑 typecheck / 单测 / 端到端 / docs:check,证伪留档逐份 `EXIT=1`,`git show --stat` 不出 §5;② **完成判据逐条对到实现上**(协议 §8.3 第 8 条),偏离的先裁决再合。
- 本单**没有**后台 / 玩家页面改动,不需要实机截图;但两个钱包的 HTTP 端到端**必须本地整条跑通**(E4)。
- **回报固定五段**:① 做了什么(文件级,含 12 处写入点的最终表态表)② 物证(命令末行带 `EXIT=`;证伪留档路径;E0 基线结果;推库时间)③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。
  遇到 CLAUDE.md 第 0 步「必须问」的五类(范围 / 归属 / 口径 / 与既有冲突 / **真金**)**停下来问**,别猜默认值;**对派单有不同意见照样停下来说**,不要自己改口径。
