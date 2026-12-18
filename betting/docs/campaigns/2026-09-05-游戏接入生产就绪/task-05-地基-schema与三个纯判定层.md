# task-05 · 块 A 地基:三个纯判定层 + 玩家「资金保护态」三列

> 战役 `docs/campaigns/2026-09-05-游戏接入生产就绪/plan.md` 的 T05。**PRD 已批(2026-09-06)**,依据 `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.1 / §3.2 / §3.3 / §3.9。
> **本单是块 A 的地基:T06 / T07 / T08 都等它。** 本单**不接线、不改钱包、不改接口** —— 只出判定层与库结构。

## 1. 背景

EliteHubz 现在把五个会动钱的动词整个拒掉(906)。块 A 要把它们实现出来,而三件事必须先有一份**无 IO、可单测**的判定:
① 退款族每个子类型退多少、允不允许负余额;② 无前置下注的入账超没超阈值;③ 玩家该不该进「资金保护态」、什么时候自动解除。

**「资金保护态」今天不存在** —— 取证:`grep -rn -i "withdrawFrozen\|freezeWithdraw\|withdrawalHold\|canWithdraw" src/lib/*.ts prisma/schema.prisma` → 空。
现有的只有整户封禁(`UserStatus.SUSPENDED`,`prisma/schema.prisma:238`)、单笔提现风控标记(`src/lib/risk.ts:208 markWithdrawalForReview`)、支付密码锁(`User.paymentLockedUntil`)。
三者都不够:封禁过重(一笔大额奖金把玩家整个账号封了)、风控标记只对**已提交**的单有效且管不到下注。PO 已拍板 Q9=A:新造玩家级状态。

## 2. 范围 + 明确不做

**范围**

1. **schema**(`prisma/schema.prisma`):`User` 加三列 —— `fundsHoldReason String?`(取值 `negative_balance` / `unanchored_credit`)· `fundsHoldAt DateTime?` · `fundsHoldBy String?`(系统写 `system:<原因>`,人工写操作员邮箱)。**可空、无默认、不加索引**(按 userId 查,主键已够)。
   `npx prisma generate` + **`betting` 与 `betting_test` 两库都 `db push`**;push 前先 `git diff HEAD -- prisma/schema.prisma` 确认没有别人在途的改动。
2. **`src/lib/ehRefundSpec.ts`**(新,无 IO、无 `server-only`):退款族判定。输入 = 回调字段(`Type` / `Amount` / `OriginalTransactionId` / `RestorePrevWin`)+ 我方库内该局的行摘要(每笔 `type` / `amount` / `txRef` / 已退合计);输出 = `{ 方向, 金额分, allowNegative, 拒绝原因? }`。**按 PRD §3.1 那张表逐子类型实现**:
   - `4 Cancel round`:退该局全部 BET **并收回**该局全部 WIN/Resettle 已派额(对方 `Amount` 恒 0,由我方算);
   - `9 Cancel round txn`:按 `OriginalTransactionId` 那一笔全额;
   - `17 Unsettle`:按回调 `Amount`(**恒负**),原交易必须是 WIN/Resettle;
   - `8 Adjust`:按回调 `Amount`,正负都可(**正数要交给 §3.2 的阈值闸**,本层只标记 `needsUnanchoredGate: true`);
   - `11 Release reserve`:**拒**(非目标);
   - `Win Type 3 Resettle`:`RefundPreviousWin=true` 时先收回该局上一笔 WIN;
   - `/reopenround Type 18`:重扣该局 BET,`RestorePrevWin=true` 时重派该局 WIN;必须先有「已取消」的锚,否则拒。
   **共同规则**:多笔退款合计不超该注**未退回**部分;回调 `Amount` 与我方算出的不符(Cancel round 时 `Amount≠0`、Unsettle 为正)→ 拒 `BAD_PARAMETER`,**不按对方数发**。
3. **`src/lib/unanchoredCreditSpec.ts`**(新,无 IO):无锚入账阈值判定。输入 =(本笔金额分、当日已入账合计分、单笔上限、日上限);输出 = `{ overPerTx, overPerDay, shouldHold }`。三态口径**照抄 `gameLimits`**(未配 = 平台默认、0 = 不限;取证 `src/lib/gameLimits.ts:36 overBetLimit`)。**只判入账侧**;Debit / PromoWin 负数不过这道闸(PRD §3.2)。
4. **`src/lib/fundsHoldSpec.ts`**(新,无 IO):资金保护态判定。输入 =(当前余额分、负余额阈值、当前 `fundsHoldReason`、本次事件类型);输出 = `{ next: 'enter' | 'clear' | 'unchanged', reason? }`。规则(PRD §3.3,Q10=A):
   - 余额 **≤ 阈值** 且当前无保护态 → `enter('negative_balance')`;
   - 任何入账后余额 **≥ 0** 且当前原因是 `negative_balance` → `clear`;
   - 原因是 `unanchored_credit` → **永不自动 clear**(只人工);
   - 其余 → `unchanged`。
5. **取值单源 `effectiveProviderLimits(tenant, provider)`**(放 `src/lib/providerIntegrationSpec.ts` 或紧邻的纯文件):**租户覆盖 ?? 平台默认**(Q2=C)。三个读方(§3.2 / §3.3 / 提现入口)将来都调它,**不许各自拼一遍**。本单只出这个函数与它的单测,**不接线**。
6. **配置字段声明**(只加声明,不加读方 —— 读方在 T06/T07/T08,见「明确不做」):
   - 平台默认进 `PROVIDER_FIELDS.elitehubz`(`src/lib/providerIntegrationSpec.ts:143`):`unanchoredMaxPerTx` / `unanchoredMaxPerDay` / `negativeBalanceThreshold` / `pendingRoundHours`,默认 500 / 2000 / −100 / 24;
   - 租户覆盖键 `Tenant.config.providerLimits.elitehubz.*` 的**类型 + zod**:⚠️ **`z.object()` 默认剥掉未声明的键、不报错**(2026-08-06 提现三键被静默丢弃的教训),`test/loginAlert.test.ts` 有一条结构守卫要求 Config 类型里每个键都在 PUT 的 zod 里出现 —— 加类型就必须同批加 zod。
7. **单测**:三个 spec 各一份,每条规则**分开断言**(不许 `some` 合并);`effectiveProviderLimits` 的「租户填了用租户 / 租户留空用平台 / 租户填 0 被拒」三条分开。

**明确不做**

- **不改任何钱包文件、不改路由的 `REJECTED_ACTIONS`**(那是 T06/T07);
- **不接线**:提现入口、三家 deduct、后台页、玩家页一处不碰(T08);
- 不做悬单(T09)、不做刷新令牌(T10);
- 不写 E2E(块 A 的 E2E 统一在 T11,但 T06 起每单要有自己的行为断言);
- 不动 `RiskFlag` 表结构(新增的是 `type` 字面值,由 T07/T08 写入时带上)。

## 3. 交付物

- `prisma/schema.prisma`(User 三列)+ 两库 `db push` + `docs/data-model.md` 同步
- `src/lib/ehRefundSpec.ts` · `src/lib/unanchoredCreditSpec.ts` · `src/lib/fundsHoldSpec.ts`(全新,无 IO、无 `server-only`)
- `effectiveProviderLimits` + `PROVIDER_FIELDS.elitehubz` 四个新字段 + 租户覆盖类型与 zod
- `test/ehRefundSpec.test.ts` · `test/unanchoredCreditSpec.test.ts` · `test/fundsHoldSpec.test.ts` · `effectiveProviderLimits` 的断言
- `docs/CHANGELOG.md` 一条

**取证(派单时已跑,执行时可复核)**
- `awk '/^model ProviderTransaction \{/,/^\}/' prisma/schema.prisma` → `type String // BET | WIN | REFUND`,`@@unique([provider, txRef])`,已有 `referenceTxRef` / `refundsTxRef`
- `grep -n "PROVIDER_FIELDS" src/lib/providerIntegrationSpec.ts` → 第 143 行起是 `elitehubz` 的六个字段
- `grep -n "export function overBetLimit" src/lib/gameLimits.ts` → `:36`(三态口径样板)
- `sed -n 145,165p src/lib/providerCapabilities.ts` → `providerRoundKey` 已在(局锚口径,本单不动)
- 对方文档 v1.19.4 §2.7 / §2.12 的四个 Explainer 是退款族的**唯一权威**,文档在本机 `~/Documents/project/baowang/游戏对接/`,**不许拷进仓库**

## 4. 完成判据

- [ ] 两库 `db push` 成功,`npx prisma generate` 后 typecheck 绿;`docs/data-model.md` 已同步(`npm run docs:sync`)
- [ ] `ehRefundSpec` 按对方文档 §2.7 / §2.12 的**四个 Explainer 逐个复算**:每个场景把回调序列喂进去,断言每一步的方向与金额,**最终余额与文档写的数字一致**(正常重结算流 → 总赢 100;Unsettle-before-settle → 总赢 100;Reopen `RestorePrevWin=true` → 余额 50;`false` → 余额 0)。四条**分开断言**
- [ ] 多笔退款:两笔合计 = 原注 → 都放行;第三笔任意金额 → 拒。分开断言
- [ ] `Amount` 与我方算出的不符(Cancel round 带非 0 / Unsettle 带正数)→ 各一条拒绝断言
- [ ] `Release reserve` → 拒且原因可读
- [ ] `unanchoredCreditSpec`:超单笔 / 超日累计 / 都不超 / 未配用默认 / 配 0 = 不限,**五条分开**
- [ ] `fundsHoldSpec`:进保护态 / 抵平自动解除 / `unanchored_credit` 不自动解除 / 不变,**四条分开**
- [ ] `effectiveProviderLimits`:租户覆盖优先 / 留空回落 / 租户填 0 被拒,三条分开
- [ ] 结构守卫:`test/loginAlert.test.ts` 那条「Config 类型每个键都在 zod 里」**必须绿**(加了类型没加 zod 会红)
- [ ] **每条守卫写完当场证伪一次**,回报写「拆了什么、红在哪一条」
- [ ] `npm run typecheck && npm test` 绿、`npm run docs:check` 绿,**贴退出码**(不许用 `head` 截断输出判绿)

## 5. 文件触碰面

`prisma/schema.prisma` · `src/lib/ehRefundSpec.ts` / `unanchoredCreditSpec.ts` / `fundsHoldSpec.ts`(全新)· `src/lib/providerIntegrationSpec.ts`(字段表 + `effectiveProviderLimits`)· 租户 config 类型与 `src/app/api/admin/tenant/route.ts` 的 zod · `test/`(新)· `docs/data-model.md` · `docs/CHANGELOG.md`。
**不碰** `src/integrations/**` · 任何 `wallet.ts` · 任何页面 · `src/lib/withdrawals.ts` · `src/lib/deposits.ts`。
⚠️ **`prisma/schema.prisma` 与 T15(币种闸)串行** —— T15 未派,本单开工时独占。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己动过的路径,**禁 `git add -A` / `git add .`**;验证与证伪在独立 worktree,主树里别人的在途文件一个不动、**含 `git stash`**;**跑 `db push` 前先 `git diff HEAD -- prisma/schema.prisma` 确认为空**;收尾判据红了先查是不是自己造成的。
必含两条(协议 §3):① 要写的 `docs/*.md`(data-model / CHANGELOG)**开工前逐份 `git status` 查**,在途的一份都不碰、退回收口单并在回报里写明;② **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径。
**开工前若 `git status` 见 `MERGE_HEAD` 或 `UU`,先报回来,别自己想办法绕**(教训 L-18)。
敏感目录:`prisma/CLAUDE.md`(schema)· `src/lib/CLAUDE.md`(资金)· `.claude/rules/money-and-ledger.md`(金额一律 BigInt 最小单位,禁浮点;`allowNegative` 的语义)· `.claude/rules/change-discipline.md`(动手前列「这次验证把什么恒定住了」)。
**新表/新列要想清楚存量行**:三列可空,存量玩家为 NULL = 无保护态,这是对的;**但要在回报里明写这个判断**。
证伪恢复只用**字节级备份**,每次证伪各 `cp` 一份新的、用完即弃,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**(临时 worktree 检出该提交跑 typecheck + `git show --stat` 数新增文件)。条款 = 本单第 4 节。
本单**无渲染层产出,不需要浏览器实机**。
