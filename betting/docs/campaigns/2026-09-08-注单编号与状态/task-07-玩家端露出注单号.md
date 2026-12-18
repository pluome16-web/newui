# T07 · 玩家端露出注单号:自研结算面板 + 钱包流水

> 战役「注单编号与状态整改」第 7 单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md` · PRD `docs/prd/2026-09-08-round-number-and-status.md` §3.5「露出」(已批、冻结)。
> 落实的裁决:D-106 · D-108(展示带分隔符)· D-131(查号走 T06 建的共用查号层)· **D-134(三方流水经三方交易表对号 · 自研记账先定号 · 接口不再透出旧自研串)** ·
> **D-135(六合彩按期汇总的派彩行显示期号)**。
> **从 master 起分支,且必须在 T06 合入之后**(本单用 T06 新建的 `src/lib/roundNoLookup.ts`;函数名以 T06 合入后的实际导出为准)。
> ⚠️ 本单改**自研下注的资金事务**(`src/games/engine.ts`,敏感目录,编辑时会自动加载 `src/games/CLAUDE.md`)。

## 1. 背景

每一笔注单都有了 16 位注单号,T06 让运营在后台看得到。本单让**玩家**看得到,PRD §3.5 定了两个面:
- **自研游戏结算面板**:下注接口 `/api/games/[game]/play` 返回 `roundNo`,结算区显示(带分隔符 + 可复制);
- **钱包流水**:游戏相关的行,「单号」那一格显示注单号 —— **老行不改账本,每页按来源批量解析**;自研 `engine.ts` 的 `reference` 从今往后直接写注单号。

同时修掉 PRD §3.3 第 4 条:玩家界面不再出现内部用户 id(今天自研的 `reference` 是 `{游戏}:{内部用户 id}:{nonce}`,钱包流水原样显示它)。

## 2. 范围 + 明确不做

### A · 自研结算面板
- `engine.ts` 里 `ensureRoundNo(...)` **返回的号今天被丢掉了**(取证 ①)—— 接住,随 `playGame` 的返回值带出;
- `/api/games/[game]/play` 返回体加 `roundNo`(存的是 16 位纯数字;**展示由前端 `formatRoundNo` 负责**,接口不拼分隔符);
- `GamePlay.tsx` 结算区显示「注单号 260908-1234567890」+ 复制按钮;**375px 与桌面两种宽度都不许把结算条挤成多行或撑宽页面**(frontend-aurora 规则:一行多元素要 `flex-wrap` / `min-w-0 truncate`)。

### B · 自研记账的 `reference` 改为注单号(PRD §3.5,新行)
- 今天的顺序是 **先记账(下注 :124、派彩 :139)→ 再建局(:159)→ 再发号(:172)**,记账那一刻还没有号(取证 ①)。
  要把 `reference` 写成注单号,**必须先有号** —— 做法由你定(例如先生成这一局的 id、以它为锚先发号、再记账、再用同一个 id 建局),写理由。
- **硬约束**:幂等键 `bet:… / payout:…` **一个字都不许动**(它们是防重复记账的锚,取证 ①);分录形状、金额、账户、同一事务、失败回滚(发号失败 → `GameError('下注失败,请重试')`)全部不变。
- T03 的守卫 `test/roundNoWiring.test.ts:53` 钉着「`playGame` 在 `tx.gameRound.create(` 之后才发号」。改顺序后这条要随改 —— **这是需求变更(PRD §3.5「reference 改为注单号」),不是为了让守卫变绿**,注释写依据;
  改完的守卫仍要钉住「号与局、与账在同一个事务里」「发号失败整局回滚」。
- 消费方已查清(取证 ②):全仓**只有钱包流水**读 `JournalEntry.reference`,且原样透出、不拆分不解析;返水 / 打码 / 返佣 / 事件的锚都用 `round.id`,不读它。改之前**你自己再 grep 一遍确认**(change-discipline ③:改写入点先列消费方)。

### C · 钱包流水按来源解析注单号(老行不改账本)
每页(接口默认 20、页面每页 10)按来源**批量**查号,**一页的查询次数固定、不随行数增长**,一律经 T06 的共用查号层:
- **自研**:新行的 `reference` 本身就是号;老行按 `metadata.game` + `metadata.nonce` + 当前玩家 → `GameRound`(同租户同玩家)→ 锚 `GameRound.id`。
- **三方(D-134)**:**不从流水的 metadata 拼锚** —— 取证 ③ 显示那条路走不通(派彩 / 退款行拿不到下注的交易号;孤儿退款没有局号;EliteHubz 无锚调账连游戏都可能缺)。
  改为:分录 id → `ProviderTransaction.journalEntryId` 找到那一笔 → 那一局的锚用 `providerRoundKey(...)` 算;**派彩行没有局号时,顺 `referenceTxRef` 找到它的下注那一行再算**
  (与 T03 `cgWin` 补号同一个做法,取证 ④)。一局里一笔下注都没有的调账(D-124)→ 没有号。
- **六合彩**:下注行 `reference = lottery:{期}:{groupId}` → `lotteryAnchorKey({ groupId })`;撤单行 `lottery-cancel:{注单 id}` → 那一注的锚(`lotteryAnchorKey` 需要那一注的 `groupId` 与 `id`);
  **按「期 × 玩家」汇总的派彩行(中奖 / 和局 / 作废退款 / 冲正)显示期号「第 {issue} 期」**(D-135,PO 2026-09-10 定)—— 它们对不到单个注单。
- **充值 / 提现行照旧**:提现单号 / 充值订单号,**不许叫「注单号」**。
- 查不到号的游戏行显示「编号未分配」(PRD §4 I),不许回退显示那串带内部用户 id 的 `reference`。
- 列头「单号」要不要改名、游戏行的号前面要不要加「注单号」字样:由你定文案(PRD 授权 T07),但**一列里混着提现单号与注单号时,玩家必须分得清是哪一种**;写理由。
- **接口侧**:`/api/wallet/history` 今天会把 `reference` 原样放进返回体(取证 ⑤ `:87`),老的自研行因此仍带内部用户 id。改为不再原样透出这类串(返回解析后的号 / 期号,或置空 —— 由你定,写理由),
  并确认页面上没有别的地方用到这个字段。

### 明确不做
- 不改 AI 客服、六合彩玩家页、知识库(T08);不改后台(T06);不改 `src/lib/roundNo.ts` / `roundNoLookup.ts`(要改就停下来报);
- **不改六合彩的 `lottery:…` reference**(它同时是幂等键,PRD §3.5);不改任何金额、分录形状、幂等键;不改 schema;
- 「我的投注」列表今天显示 `#nonce`(`GamePlay.tsx:395`)—— 不在 PRD 露出面里,不动;
- 不写 `docs/CHANGELOG.md`(D-73)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/games/engine.ts`(接住号 · `reference` 改为注单号 · 顺序调整)· `src/app/api/games/[game]/play/route.ts` · `src/app/games/[game]/GamePlay.tsx` |
| 2 | 钱包流水:`src/lib/ledger.ts`(`getUserLedgerHistory` 若需带出解析所需字段)· `src/app/api/wallet/history/route.ts` · `src/app/(member)/wallet/WalletClient.tsx` |
| 3 | 测试:单测 + `test/roundNoWiring.test.ts` 随改(注释写依据)+ 新守卫 |
| 4 | 端到端:新建 `scripts/e2e-roundno-player.ts`(或扩既有,写理由),登记进 `scripts/test-rewards.mjs` |
| 5 | 文档(见下表) |
| 6 | 证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-07/*.log`,≥5 份,末行 `EXIT=1`(`git add -f`) |
| 7 | 实机记录 `verify/task-07/实机记录.md`(§4 L) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 |
| **新增 / 改业务流程或账本副作用** | ✅ | `docs/flows.md`:自研下注记账的 `reference` 改为注单号(幂等键不变)· 钱包流水按来源解析注单号 |
| 新增模块 / 新文件 | ❌ | 预计不新增(新增则 `npm run docs:sync`) |
| 功能状态 | ✅ | `docs/product-architecture.md`:注单号「玩家端已露出(结算面板 · 钱包流水)」 |
| **已实现功能 → 功能清单** | ✅ | `docs/features.gen.py` 的 `ROWS` 加一行,**跑 `npm run features` 把 `docs/features.xlsx` 一起提交** |
| 充值 / 提现 / 账本逻辑 → 对应 rule | ✅ | 检查 `.claude/rules/money-and-ledger.md` 有没有写死自研 `reference` 的格式;没有就在回报里写「查过,无需改」 |
| 玩家侧口径 → 知识库 | ❌ | 归 T08(PRD §5:知识库「单号」两行归 T08) |
| CHANGELOG | ❌(不归你) | D-73 |

### 取证(master `1973147`,2026-09-10,指挥官逐条核过)

```
① 自研记账与发号的顺序(src/games/engine.ts)
:126  reference: `${def.code}:${args.userId}:${nonce}`,            (下注)
:129  idempotencyKey: `bet:${def.code}:${args.userId}:${nonce}`,
:141  reference: `${def.code}:${args.userId}:${nonce}`,            (派彩,与下注同一个 reference)
:142  idempotencyKey: `payout:${def.code}:${args.userId}:${nonce}`,
:159  const round = await tx.gameRound.create({
:172  await ensureRoundNo(tx, {        ← 返回值没有赋给任何变量;src/lib/roundNo.ts:100 签名返回 Promise<string>
test/roundNoWiring.test.ts:53   钉「playGame 在 tx.gameRound.create( 之后有 ensureRoundNo(」

② JournalEntry.reference 的消费方(只读子代理全仓核查 + 指挥官抽核)
src/lib/ledger.ts:315   SQL 原样选出 j."reference"(getUserLedgerHistory :276),WHERE 不按 reference 过滤
src/app/api/wallet/history/route.ts:69   orderNo = it.withdrawalId ?? it.depositOrderId ?? it.reference
src/app/(member)/wallet/WalletClient.tsx:251 / :386   前端同一条回退链
其余:返水 / 打码 / 返佣 / 事件锚都用 round.id(engine.ts:190 refKey: `game:${round.id}` · :201 roundId: round.id);
全仓没有任何 reference.split / startsWith / 按 reference 反查;没有任何测试断言自研 reference 的格式。
schema:reference 是「给人看的关联号(可以重复)」,只有 @@index([reference]),唯一约束在 idempotencyKey 上。

③ 三方分录的 reference / metadata(为什么不能从 metadata 拼锚)
cryptogame  下注 reference=txRef,metadata{provider,game,roundRef};派彩 reference=本笔 txRef,metadata 另有 referenceTxRef;
            孤儿退款(cryptogameRecon.ts:390)reference=`orphan:${bet.txRef}`,metadata **没有 roundRef**
elitehubz   各行 metadata{provider,game,roundRef,…};无锚调账(:1450-1455)game 与 roundRef **都是有条件才写**;metadata **没有 referenceTxRef**
所有三方分录的 metadata 都没有 userId;键名是 game,不是 gameCode

④ 三方交易表能把分录对回那一局(prisma/schema.prisma,ProviderTransaction)
journalEntryId  String?     referenceTxRef  String?
T03 cgWin 补号的先例:派彩行按 referenceTxRef 找到原 BET 行,再用 providerRoundKey(BET 行) —— 派彩自己的 roundId 可能缺席

⑤ 钱包流水接口与页面
src/app/api/wallet/history/route.ts:17  limit 默认 20、上限 100 · :87  reference: it.reference,(原样透出)
src/app/(member)/wallet/WalletClient.tsx:96  PAGE_SIZE = 10 · :244 列头「单号」· :267-270 {orderNo} + CopyButton · :407 移动卡片「单号 {orderNo}」

⑥ 六合彩的 reference(src/lib/lottery.ts)
:340  下注 `lottery:${drawId}:${groupId}`(同时是幂等键,不动)   :384  撤单 `lottery-cancel:${betId}`
:549 / :559 / :722 / :803  中奖 / 和局 / 作废退款 / 冲正:`lottery-{win|draw|void|reverse}:${drawId}:${userId}`(按期 × 玩家汇总)

⑦ 下注接口与结算面板
src/app/api/games/[game]/play/route.ts:81-91  返回 roundId · nonce · win · multiplier · result · payout · balanceAfter · serverSeedHash · clientSeed(无注单号)
src/app/games/[game]/GamePlay.tsx:30-34  PlayResult 类型(无注单号)· :353-363 结算条只显示倍数与「赢了 +… / 未中奖」
```

## 4. 完成判据

### 行为(`betting_test`,端到端;夹具租户自建、跑完删掉)
- [ ] **B1 结算面板**:自研下一注 → 接口返回 `roundNo`(16 位合法号,等于登记表里这一局的号)→ 页面显示带分隔符的号。
- [ ] **B2 新行 reference**:这一注的下注与派彩两条分录 `reference` 都等于这一局的注单号;两条幂等键**与改动前逐字相同**;发号失败(注入)→ 整局回滚、账本零变动、玩家看到「下注失败,请重试」。
- [ ] **B3 钱包流水逐来源各一条**:自研新行 · 自研老行(`reference` 仍是旧串)· 三方下注 · 三方派彩(有局号)· 三方派彩(无局号、靠 `referenceTxRef`)·
  六合彩下注 · 六合彩撤单 → 各自显示正确的号;六合彩中奖 / 作废退款 → 显示「第 {issue} 期」;充值 / 提现 → 照旧;无号 → 「编号未分配」。
- [ ] **B4 规模**:一页的查号次数固定、不随行数增长(守卫钉住)。
- [ ] **B5 隔离**:只解析当前玩家自己的行;别的租户 / 别的玩家同锚的号不会出现(租户 + 玩家双作用域)。
- [ ] **B6 不露内部 id**:两种宽度的页面上、以及 `/api/wallet/history` 的返回体里,都不再出现 `{游戏}:{内部用户 id}:{nonce}` 这种串。
- [ ] **B7 血缘不受影响**:自研下注后的打码 / 返水 / 返佣 / 事件照常(跑 `SKIP_HTTP=1 npm run test:rewards` 全绿,或列出与本单相关的那几组逐一跑,写理由)。

### 证伪(≥5 份,守卫**两个方向都要断**,报错点名被拆项)
- [ ] F1 `ensureRoundNo` 返回值不带出 → B1 红;F2 幂等键跟着改成含号 → B2「幂等键逐字不变」红;F3 三方派彩改成从 metadata 拼锚 → B3「无局号派彩」那条红;
  F4 查号改成逐行 → B4 红;F5 去掉玩家作用域 → B5 红;F6 六合彩汇总派彩行回退显示 reference → B3 或 B6 红。

### 收尾(判绿只认退出码)
- [ ] `npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`(若 master 上有别的会话留下的红,逐名列出并证明与本单无关),`# tests` 只增不减;`npm run docs:check` → `EXIT=0`;`npm run features` 后 xlsx 已提交。
- [ ] 新端到端全绿;`e2e-round-no` · `e2e-roundno-backfill` 仍全绿。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
按 `docs/operations.md` 起 `betting_test` 的 **`next dev`** 实例,`实机记录.md` 写:
- **375px 与桌面各一份** DOM 证据或截图路径:① 自研下一注后的结算条(号 + 复制)② 钱包流水(至少含自研行、三方行、六合彩下注行、六合彩中奖行「第 N 期」、充值行);
- 两种宽度下页面**不能左右拖**、结算条与流水行不折成多行;昼 / 夜两种模式各看一眼;
- 控制台零报错(`next dev` 下)。

## 5. 文件触碰面

```
src/games/engine.ts
src/app/api/games/[game]/play/route.ts · src/app/games/[game]/GamePlay.tsx
src/lib/ledger.ts(getUserLedgerHistory,若需)· src/app/api/wallet/history/route.ts · src/app/(member)/wallet/WalletClient.tsx
test/roundNoWiring.test.ts(随改)· test/(新测试)
scripts/e2e-roundno-player.ts(新)· scripts/test-rewards.mjs(一行)
docs/flows.md · docs/product-architecture.md · docs/features.gen.py · docs/features.xlsx · .claude/rules/money-and-ledger.md(仅当查到写死了格式)
docs/campaigns/2026-09-08-注单编号与状态/verify/task-07/   (新)
```
**不碰** `src/lib/roundNo.ts` · `src/lib/roundNoLookup.ts` · `src/lib/lottery.ts` · `src/lib/supportData*` · `src/app/admin/` · `src/app/lottery/` · `prisma/` · `docs/knowledge-base-player.md` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:确认 T06 已在 master 上(`git log master --oneline | grep T06`);再 `git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报;要写的 `docs/*` 逐份查过再动。
- **只 `git add` 自己动过的路径,禁 `-A`**;暂存区校验与提交写在同一条命令里;提交前 `git diff --cached --stat`。
- 不合并、不推远端、不动 master;**不跑 `npm run build` / `prisma generate` / `db push`**;端到端与实机**只连 `betting_test`**。
- **资金铁律不因本单放松**(`src/games/CLAUDE.md` · `.claude/rules/money-and-ledger.md`):余额只经 `postJournal`、幂等键不动、同一事务、失败回滚。
- 玩家端动手前读 `.claude/rules/frontend-aurora.md`(`--au-*` 令牌 · 金额与编号 `font-mono tabular-nums` · 一行多元素 `flex-wrap` · 首渲染不许取服务端与浏览器必然不同的值)。
- 证伪在独立 worktree:只用 `cp` 备份恢复,恢复命令里不许出现 `git`,恢复后 `cmp`;判绿只认退出码,并确认报错点名被拆项。
- 守卫红了三不许(②ᵈ);随改的守卫注释写依据(PRD §3.5 / D-134)。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;可能为 0 的 `grep -c` 写 `|| true`;模拟类脚本把恢复挂在 `trap` 上。

### 提交
```
T07 玩家端露出注单号:自研结算面板 + 钱包流水(自研记账 reference 改为注单号 · 老行按来源批量解析)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:独立 worktree 跑 typecheck / 单测 / 端到端 / docs:check,证伪逐份 `EXIT=1` 且点名,`git show --stat` 不出 §5,第 4 节逐条对到实现上;
  **第 7 条:实机记录里必须有 375px 与桌面各一份**。本单动资金事务,指挥官会亲跑 `e2e-round-no` 与相关钱包 / 打码端到端。
- **回报固定五段**:① 做了什么(先发号的做法 · 三方怎么对号 · 列头文案)② 物证 ③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。
  遇到范围 / 口径 / 与既有冲突 / 真金停下来问;对派单有不同意见照样停下来说。
