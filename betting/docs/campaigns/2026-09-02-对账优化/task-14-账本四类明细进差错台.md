# T14 · 账本四类严重项逐条进差错台，租户收到告警;游戏方结算页补「两笔账」说明与表格宽度

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§3.14 D15(第 496–498 行)· 维度表 D15(第 204 行)· 细类表「`ledger_*` 四类 严重 不可自愈」(第 622 行)· 关闭原因「已转技术处理 D15」(第 660 行)· P3 游戏方结算「+ 两笔账说明」(第 794 行)· §3.13 D14(两笔账的原意);
> - 台账 D-444(游戏方结算四张表移交本卡)· **D-472**(本卡指挥官代定的口径)。
>
> 前置:T3 差错台底座、T30 复核闸、T37 巡检已合本地 master。新严重单给租户发通知，走的是现有巡检第 1 步(`reconExceptionEscalate.ts`),本卡不新造通知。
>
> 流程档 **C**(账本核对 + 差错服务 + 平台页面，跨 3 层)· 验证档 **T3**(新的租户数据写入;账本类严重信号)。**本卡不改表结构**,一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

每天的账本自洽核对(`scheduler.ts:642` `ledger-audit` → `ledgerAudit.ts:61` `runLedgerAudit`)能数出四类严重问题。它们在理论上都应恒为 0,一旦出现就说明有人绕过了记账函数:
- **缓存余额 ≠ 分录合计的账户**(`driftedAccounts`);
- **借贷不相抵的凭证**(`unbalancedEntries`);
- **跨租户的凭证**(`crossTenantEntries`);
- **重复的系统账户组**(`duplicateSystemAccountGroups`)。

但现在它只写一个**计数**进 `SystemState`(`ledger-audit:<租户>`),没有逐条明细、没有人认领、不会通知租户。差错台的四个细类 `ledger_*` 已经登记(`reconExceptionSpec.ts:54-61`),**全仓没有建单方**。

另外,D-444 把游戏方结算页的 4 张表移交给本卡：它们的列宽和 `scroll.x` 没算全，现在躺在横滚守卫的临时名单里(`test/adminTableScrollX.test.ts:33-36`)。PRD 还要求这一页写明它和「向租户收的计费分成」是两笔账。

## 2. 范围 + 明确不做

### 做

1. **四类明细查询**(`src/lib/ledgerAudit.ts`,或新文件 `src/lib/ledgerAuditDetails.ts`):
   - 每类一个按租户收窄的明细查询，返回可以落进差错单的逐条事实:
     - 漂移账户：账户 id、类型、币种、缓存余额、分录合计、差额;
     - 不相抵凭证：凭证 id、合计;
     - 跨租户凭证：凭证 id、涉及的租户;
     - 重复系统账户组：租户 + 类型 + 币种 + 行 id 列表。
   - **明细的判定条件必须与现有计数查询同一口径**。计数数的是哪些行，明细就返回哪些行。例如现有 `driftedAccountDetails` 只看玩家账户(`userId IS NOT NULL`),而计数查询看的范围未必一样，先查清楚再对齐。E2E 要断言「计数 = 建单数」。
   - 跨租户凭证：照现有 `crossByTenant` 的归属口径，涉及的每个租户各建一张单(各自只看得到自己那一侧的事实，不把另一个租户的账户明细写进本租户的快照)。
2. **建单**:在 `ledger-audit` 那一轮，逐租户、逐条 `openOrRecur`:
   - 维度 `D15`,来源 `SYSTEM`,细类为对应的 `ledger_*`;
   - `dedupeKey` = `D15:<细类>:<实体键>`,实体键依次是账户 id / 凭证 id / `<类型>:<币种>`;
   - 快照写上面的事实;漂移账户的差额写 `diffMinor` 与 `diffUnit`(账户币种),能换算美元的写 `diffUsdCents`,不能换算的留空，不许用浮点;
   - 同一问题第二天仍在，走 `openOrRecur` 现有的「复现」逻辑，不重复建单。
   - 每类每租户每轮设上限(比如 500 条)。**撞上限要有信号**:任务结果里置 `truncated` 并写一句带数字的说明;不许静默只建前 N 条(L-186)。
   - 建单失败不许拖垮核对本身，也不许让别的租户少建：逐租户 try/catch,计入结果。
   - **只读账本、不写分录**(资金规则「对账体系不写分录」)。
3. **登记表守卫**(`test/`):`KIND_REGISTRY` 里维度含 `D15` 的每个细类，都必须有对应的明细查询和建单分支;缺一个就红，名字点出来。
4. **告警到租户**:新建的严重单由现有巡检第 1 步发站内信(每 10 分钟一轮，按「租户 × 维度」合并)。本卡**不新写通知**,只在 E2E 里断言它发出去了。
5. **游戏方结算页**(`src/app/platform/provider-settlement/`):
   - 页头加一段说明：本页是平台与游戏厂商之间的结算(平台付给厂商的成本分摊);向租户收取的计费分成是另一笔账，目前留位未上线(PRD §3.13)。按 `admin-design.md` 写，别写成大段文字;
   - 4 张表补齐列宽与 `scroll.x`:`ProviderSettlementClient.tsx` 的 `monthlyCols` / `dailyCols` / `cols`,`EliteHubzSettlementPanel.tsx` 的 `dailyCols`(展开列也要算进 `scroll.x`);
   - 从 `test/adminTableScrollX.test.ts` 的 `HANDOFF_TO_RECON_CAMPAIGN` 里删掉这 4 条(`ReconciliationClient.tsx` 那条是 T11 的，不动)。
6. **审计标签 / 文档**:
   - `flows.md` 账本自洽一节加「严重项逐条进差错台」;
   - `product-architecture.md` 一句;
   - `modules.md`(仅 `docs:sync`);
   - `CHANGELOG`。
   - 注意 `flows.md` 离 300 KiB 体积守卫不远(T16 刚拆过一次),加之前先量余量;超了就照 `flows-lottery.md` / `flows-promo-trigger.md` 的先例拆分册，不许加豁免。

### 明确不做

- 核对频率改成「租户日界后固定时刻」(PRD §2.5):留给日终确认那一批(T22),本卡保持 24 小时间隔;
- `negativeUserAccounts`(玩家负余额)进差错台:它不在四类严重里，保持现状;
- 资金安全页(T28)上的明细展示与「无对象」标题;
- 差错单的系统自愈(四类都不可自愈，修好后由人以「已转技术处理」等原因关单);
- 改关闭原因登记表。

## 3. 交付物与取证

- 至少一个提交，不 amend。
- 留档 `docs/campaigns/2026-09-02-对账优化/verify/t14/`:
  - 每个 E2E 的原始日志都存进这里(L-183);
  - 另写一份入库的 `证伪摘要.md` 与 `live-verify.md`,原因是 `.log` 被 gitignore。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不改表(本单不新增模型) |
| flows | ✅ | 账本自洽一节 |
| modules | ✅ | 仅 `docs:sync` |
| product-architecture | ✅ | 一句 |
| rules | ❌ | 不改资金规则 |
| handover / knowledge-base-player | ❌ | 挂在已有的每日任务上;玩家不可见 |
| 后台页面 → 实机 | ✅ | 游戏方结算页 + 差错台，见第 4 节 |
| CHANGELOG | ✅ | 一条 |
| reporting.ts | ❌ | 本单不改 schema,不涉及 |

### 取证(本地 master `56656e38`,2026-09-25,指挥官核过)

```
src/lib/scheduler.ts:642-670            ledger-audit:每 24 小时;逐租户写 SystemState ledger-audit:<租户> 计数
src/lib/ledgerAudit.ts:61               runLedgerAudit;:95 跨租户计数 · :135-137 三个计数 · :222-224 逐租户归属
src/lib/ledgerAudit.ts:251              driftedAccountDetails(只看 userId IS NOT NULL,与计数口径是否一致待核)
src/lib/ledgerAuditSpec.ts:34-63        LedgerAuditFacts 四类定义
src/lib/reconExceptionSpec.ts:54-61     ledger_* 四个细类已登记,全仓零建单方
src/lib/reconExceptionEscalate.ts       巡检第 1 步:新严重单按「租户 × 维度」合并发站内信
test/adminTableScrollX.test.ts:33-36    游戏方结算 4 张表在移交名单里
```

## 4. 完成判据

**档位 T3**。基线 = 本地 master `56656e38` 全量:**8478 / pass 8463 / todo 15 / fail 0**。15 条 todo 按 ADR-54 照跑照报，不许改。收尾写「基线 + 新增 − 删除 = 终数」;有动态生成的用例变化，也逐条说明。

### 先证明测量工具是对的

- 登记表守卫：临时删掉一个细类的建单分支(构造 fixture,不改真代码)→ 守卫红并点名那个细类。
- 纯层(如有「事实 → 快照 / dedupeKey」的纯函数)逐格断言：四类各一格。

### 行为(服务层 E2E,新脚本 `scripts/e2e-ledger-audit-exceptions.ts`)

用自建夹具租户，用**裸 SQL** 造出四类问题。这四类本来就是只有绕过记账函数才造得出来的形态;造完必须在清理时还原。

1. 四类各造 1 条 → 跑一轮核对建单 → 本租户各有 1 张对应细类的严重单，快照事实对得上;**计数 = 建单数**。
2. 再跑一轮 → 不重复建单(每张单 `seenCount` 增加或 `lastSeenAt` 更新，按 `openOrRecur` 现有语义断言)。
3. 跨租户凭证 → 涉及的两个夹具租户各一张单;A 的快照里没有 B 的账户明细。
4. 造超过上限的条数(把上限做成可注入参数，用小上限测)→ 结果置 `truncated`、说明带数字。
5. 其中一个租户建单时抛错(构造)→ 别的租户照常建单，核对结果照常落库。
6. 巡检一轮 → 本租户持 `recon.manage` 的人收到「新严重差错单」站内信(断条数或内容)。
7. **不动钱**:核对与建单前后，分录数、账户余额完全不变(夹具自己造的不一致除外，逐字段比)。
8. **隔离**:A 租户的差错台查不到 B 租户的 D15 单。
9. 守卫：新文件在禁 import 扫描面内，或说明为什么不在(明细查询属账本核对，不属差错台;不许 import 记账执行层)。

### 实机(1440;自己的实例、`betting_test`、自己的夹具租户)

- **差错台**:夹具租户里能看到 D15 的严重单，抽屉里快照可读(账户、差额、凭证号)。
- **游戏方结算页**(平台视图):
  - 页头说明可见;
  - 4 张表**各列实测列宽、`scroll.x`、行高是否一致，附数字**(admin-design 判据);
  - 本单改了表格列，按 verification-tiers §4 加量 1350 与 1920 两档。
- 控制台零报错。
- 读者：租户财务 / 运营(差错台);平台运营(结算页)。中心托管与自托管各写一句。
- 用完删夹具并回查为 0,裸 SQL 造的不一致要还原。**不借用现成租户**。

### 证伪(4 份，日志最后一行必须是 `EXIT=1`,用 `; echo EXIT=$? >> 日志` 追加，报错点名被拆项)

1. 漂移账户明细查询的口径与计数不一致(比如去掉一个条件)→ 行为 1「计数 = 建单数」红;
2. 去掉上限截断的信号 → 行为 4 红;
3. 明细查询去掉租户收窄 → 行为 3 或行为 8 红;
4. 去掉逐租户 try/catch → 行为 5 红。

恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- L-181:`runLedgerAudit` / `driftedAccountDetails` / `openOrRecur` 的全部调用方(含定时任务、路由)逐个核;`test-rewards.mjs` 里名字带「账本」「差错」的 E2E 全部实跑，原始日志存 `verify/t14/`。
- 已知旧红(另有会话在修，不许在本卡改;跑到时写明「已知旧红，非本卡引入」):`scripts/e2e-audit-same-tx-http.ts` 第 ② 段 · `scripts/e2e-approval-semantics-http.ts` 第 ⑦ 段。

## 5. 文件触碰面

**写**:
- `src/lib/ledgerAudit.ts`(及新明细文件，如拆)
- `src/lib/scheduler.ts`(只改 `ledger-audit` 那一段)
- `src/app/platform/provider-settlement/ProviderSettlementClient.tsx` · `EliteHubzSettlementPanel.tsx`
- `test/adminTableScrollX.test.ts`(只删那 4 条)· 新登记表守卫 · 其余相关测试同步(不许放宽)
- `scripts/e2e-ledger-audit-exceptions.ts`(新，登记 `dbScriptScopes.ts` 与 `test-rewards.mjs`;裸 SQL 如要登记 `rawSqlTenantScopes.mjs`,照 T16 先例)
- `docs/flows.md`(或分册)· `docs/product-architecture.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t14/`

**不碰**:
- `prisma/` · `src/lib/ledger.ts`(记账执行层，只读)· `src/lib/reconExceptions.ts` · `src/lib/reconExceptionSpec.ts`(登记表已有四个细类，不改;确实要改就停下报告)· `src/lib/reconExceptionEscalate.ts`
- `src/app/admin/reconciliation/ReconciliationClient.tsx`(T11 的)
- 两份已知旧红脚本 · `.claude/rules/` · 两份 PRD · 本战役 `plan.md` · `docs/inventory/overview-2026-09-10.html`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:
  - 只 `git add` 自己动过的路径，禁 `git add -A` / `git add .`;
  - 不认识的路径不碰;
  - 验证与证伪在自己的 worktree 做;
  - 别人在途的文件一个都不许动(含 `git stash`)。
- 凡本单要写的 `docs/*.md`,开工前 `git status` 查，在途的不碰、退回指挥官。
- `git commit` 前 `git diff --cached --stat`;add + 校验 + commit 写在同一条命令里;不 amend;单个 `-m`。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**。
  - 后果(L-185):build 会在 `.next/standalone/` 留下指向全机共享 `node_modules` 的软链，下一次 `next dev` 清理 `.next` 时会把它整个删空，本机所有会话一起停摆。
  - 起服务一律用 `node_modules/.bin/next dev -p <端口>`(不用 npx),起之前和关掉之后都 `rm -rf .next`。
- `node_modules` 没软链先补;E2E 需要 `.env` 就软链主树的 `.env`,**绝不提交它**。
- **C 档**:
  - 动手前 Read `.claude/rules/change-discipline.md`,回报列「这次验证把什么维度恒定住了」。
  - 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md`(含「对账体系不写分录」「账本自洽核对查什么」)· `.claude/rules/multi-tenant-isolation.md`;平台页读 `.claude/rules/admin-design.md`。
  - 金额一律 `BigInt` 最小单位;业务拒绝抛 `DomainError` 子类。
- **资金红线**:核对与建单只读账本、不写分录。E2E 用裸 SQL 造的不一致，只许在自己的夹具租户里造，跑完必须还原并回查。
- **共享库**:`betting_test` 的夹具只在自己的租户里;不借用现成租户;不许写任何无 `tenantId` 的全局单例表(L-170)。整轮核对是跨租户的，E2E 里只断言自己夹具租户的结果。实机用自己的端口(不要 3000),先探端口。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T3:全量重跑 + 复证 1–2 份;第 8 条逐条对本卡第 4 节)。
- 指挥官亲跑 `test-rewards.mjs` 里账本 / 差错族 E2E。
- 一期关卡 G1 与 PO 走查带上：差错台里的一张 D15 单;游戏方结算页的说明与横滚。
