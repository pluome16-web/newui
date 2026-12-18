# T10b · 法币「金额不符」单一出口 —— 入账时发现实付≠下单额，当场建差错单，不再等 10 分钟巡检

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.7(第 473 行)「`MISMATCH` 打标、告警、建单只经一个函数」· 维度表第 196 行(D07:`MISMATCH` → 差错单)· 第 347 行(D07 实时 + 每日);
> - 台账 D-518(T10 拆法)· **D-540**(本卡口径与重切：D07 日汇总移入 T11)。
>
> 前置:**T10d 合入后派**(两张卡都碰 `src/lib/deposits.ts`,虽然函数不同，串行避免合并时猜)。
>
> 流程档 **C**(资金入账点的事务边界)· 验证档 **T3**。不改表结构，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景与口径

只读探查(master `220e3aeb`)结论：给法币充值单打「金额不符」(`DepositOrder.reconStatus = MISMATCH`)的地方**全仓只有两处**(D-518 说三处不准，第三处是补建，不是打标):

| | 在哪 | 打标后做了什么 |
|---|---|---|
| W1 入账实付≠下单额 | `deposits.ts:933-936`(`creditFiatDeposit` 的资金事务内;回调 / 轮询 / 人工入账 / 运营确认到账共 5 个调用方都落到这里) | **只打标**,没审计、没告警、不建单 |
| W2 同一张单二次到账 | `fiatAlerts.ts:92`(`noteDuplicateSgpayArrival`,资金事务外) | 追加 `metadata.sgpayDuplicates` + 审计 + 站内信给租户运营;**打标那次写被 `.catch(()=>{})` 吞掉**(:93)|
| 补建(不是打标) | `reconStockBackfill.ts`(挂在 10 分钟巡检 `reconExceptionEscalate.ts:447`)| 扫已打标的单，建 `D05:amount_diff:order:<id>` / `D05:ours_missing:order:<id>` |

所以现在「金额不符」最快 10 分钟后才进差错台;打标、告警、建单分在三个文件里各做一半。

**D-540 口径(指挥官代定，PO 可推翻)**:

1. **唯一出口**:新建服务层文件 `src/lib/fiatMismatch.ts`,它是全仓**唯一**产生 `reconStatus: 'MISMATCH'` 写入值、唯一给「金额不符」建差错单的地方。
   - 事务内那一半：导出一个只返回「要写的列」的纯函数(例如 `mismatchColumns()`),W1 在资金事务内用它写列 —— **资金事务里只写列，不建单、不发信**(差错单写失败会让入账回滚，且 `withTxRetry` 会重试整笔)。
   - 事务外那一半：导出 `raiseFiatMismatch({ tenantId, orderId, reason: 'amount' | 'duplicate' })`,做「幂等打标(W2 用)+ 审计 + 调 `openOrRecur` 建单」。
   - 守卫(新增):`DepositOrder` 的 `'MISMATCH'` 写入字面量只许出现在 `fiatMismatch.ts`;现有守卫里钉着旧位置字面量的断言(`fiatDepositSignals.test.ts:97-106` 等)**改指新位置，不许删**,回报里逐条列出「原断言 → 新断言」(守卫退休条款①:它断的那一行已搬走)。
2. **W1 当场建单**:`creditFiatDeposit` 事务**提交之后**,且**本次调用确实完成了入账、结果是金额不符**时，调 `raiseFiatMismatch(reason:'amount')`。已入账的重投 / 并发落败那一次不调。调用失败**不许让入账返回失败**(钱已经入了)—— 要有信号(审计或平台告警，执行者按仓库先例选一种并写明)、下一轮巡检补建兜底。
3. **键只有一份来源**:差错单去重键沿用现有 `D05:amount_diff:order:<id>` / `D05:ours_missing:order:<id>`(`reconStockBackfillSpec.ts:25-34`)。当场建单与巡检补建**调同一个键函数**,不许各拼一次。**维度仍记 D05,不改成 D07** —— `ours_missing` 只适用 D01/D05(`openOrRecur` 会抛错),自愈判据对 D07 没有分支、会误走 D01 的判法，且换前缀会让存量单全部重复建一遍。
4. **补建改走同一出口**:`reconStockBackfill.ts` 的 SGPay 一段改为调 `raiseFiatMismatch`(或它导出的建单内核)。巡检保留，作为「当场建单失败 / 进程在提交后崩了」的兜底。
5. **W2 委托**:`noteDuplicateSgpayArrival` 的打标 + 建单委托给 `raiseFiatMismatch(reason:'duplicate')`;**吞错那一处改成有信号**。
6. **告警接收面本卡不改**:W2 原有的站内信(发给租户全体运营)**保持原样**,差错台自己的推送(严重单即时推给有对账权限的人、一般单进每日汇总)也照旧。`raiseFiatMismatch` **自己不再额外发站内信**,免得同一件事发三遍。是否把 W2 站内信并进差错台推送，等 PO 定(见 D-540),本卡不做。
7. **严重度不变**:金额不符 `amount_diff` 一般(进每日汇总)· 二次到账 `ours_missing` 严重(即时推送)。
8. **D07 日汇总不在本卡**:探查确认 `/admin/reconciliation/fiat` 页面还不存在(归 T11),日汇总的唯一消费方就是那个页面;现在先做聚合函数 = 没人看的数字。**D07 日汇总连同页签移入 T11**(读时聚合、不新增模型;金额经适配器取;作废单另处理 —— 这些写进 T11 卡)。

## 2. 范围 + 明确不做

### 做

1. `src/lib/fiatMismatch.ts`(新):事务内列值纯函数 + 事务外 `raiseFiatMismatch`;不 import `deposits.ts`(`reconExceptionImportGuard.test.ts` 约束)。
2. W1 接线(提交后调用 + 失败有信号)· W2 委托 + 修吞错 · 补建改走同一出口 · 去重键只有一份来源。
3. 新守卫(写入字面量只在一处)+ 旧守卫断言改指新位置。
4. 单测 + **新 E2E** `scripts/e2e-fiat-mismatch.ts`(betting_test、夹具租户、SGPay 桩按单号返回、不认识的单号回 10117):
   - ① **测量工具**:金额不符的回调入账 → **不跑巡检**,库里当场恰好 1 张 `amount_diff`(键 `D05:amount_diff:order:<id>`)+ 1 条审计;金额一致的单 → 0 张;
   - ② 同一回调重投两次 + 并发两路 → 入账 1 笔、差错单仍 1 张、审计不重复;
   - ③ 当场建单后再跑一轮巡检补建 → 不新增;
   - ④ 注入建单失败 → 入账照常成功、订单仍 CREDITED + MISMATCH、有失败信号;下一轮巡检补上恰好 1 张;
   - ⑤ 二次到账 → 1 张 `ours_missing`、原站内信 1 条(不因新出口变成 2 条);
   - ⑥ 注入二次到账打标写失败 → 有信号(改前这里静默);
   - ⑦ 人工入账 / 运营确认到账金额不符 → 走同一出口、同一个键;
   - ⑧ 跨租户：租户 B 的单不在租户 A 建单，键带租户作用域;
   - ⑨ 不动钱：除正常入账那一笔外，分录与余额前后不变。

### 明确不做

- 不做 D07 日汇总与页面(移入 T11)· 不改告警接收面(第 1 节第 6 条)· 不改金额不符的判定规则(`manualDepositSpec.ts`)· 不改 D05 复核 · 不改严重度 · 本单不新增模型、不改表结构(`src/lib/reporting.ts` 不用动)· 不调真实 SGPay。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t10b/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md` · `live-verify.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows.md` 法币入账段：金额不符提交后当场建单、失败兜底;`docs/flows-recon.md`:单一出口、键来源、巡检降为兜底 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 差错台建单来源：金额不符由「10 分钟补建」改为「入账当场 + 补建兜底」 |
| `docs/integrations.md` | ❌ | 不碰对接 |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;rules 不改 |
| `handover-deployment.md` | ❌ | 无新运维动作 |
| 后台页 → 实机 | ✅(只看，不改页)| 见第 4 节 |
| 玩家可见口径 → 知识库 | ❌ | 玩家侧文案不变 |
| CHANGELOG | ✅ 一条 | |

### 取证(master `220e3aeb`,只读探查，指挥官核过)

```
src/lib/deposits.ts:826-844 / :863 / :884-957 (:889-891 / :903 / :933-936 / :973)   二次到账两出口 · 资金事务 · 幂等锚 · W1 打标
src/lib/manualDepositSpec.ts:65-69                 金额不符判定
src/lib/fiatAlerts.ts:22-32 / :49 / :80-93         进程内 10 分钟去重 · W2 · 吞错
src/lib/depositMetadata.ts:25                      W2 的元数据写自带事务
src/lib/reconStockBackfill.ts:199 / :245 · reconStockBackfillSpec.ts:25-34 / :114   补建候选 · 键 · sgpayBackfillPlan
src/lib/reconExceptionEscalate.ts:447              10 分钟巡检挂补建
src/lib/reconExceptionSpec.ts:33 / :37             ours_missing(D01/D05,严重)· amount_diff(ANY,一般)
src/lib/reconExceptions.ts:136 / :145-146          openOrRecur 可传 tx · 维度不适用即抛错
src/lib/reconExceptionSelfHealSpec.ts:346-371      自愈判据无 D07 分支
prisma/schema.prisma:1711-1716 / :1793             DepositReconStatus · 只有 DepositOrder 用
test/fiatDepositSignals.test.ts:60-73 / :97-106 / :153-172 · test/fiatRemainder.test.ts:376-380 · test/auditSameTx.test.ts:101-114 · test/manualDepositEntry.test.ts:145 · test/reconExceptionImportGuard.test.ts:51-76   钉着入账点的守卫
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:金额不符 → 不跑巡检当场 1 张;金额一致 → 0 张。断言读库里真实的差错单与审计行，不许写死 `true`(L-190)。

### 行为

- 第 2 节 E2E ①–⑨ 全绿;`e2e-fiat-sgpay.ts` · `e2e-manual-deposit-http.ts` · `e2e-mock-fiat-http.ts` · `e2e-audit-same-tx.ts` · `e2e-fiat-recon-d05.ts` · `e2e-fiat-recon-d06.ts` · `e2e-recon-stock-backfill.ts` · `e2e-rewards-concurrency.ts` 改前 / 改后各跑一次，全绿。
- 调用方枚举:`creditFiatDeposit` 的 5 个调用方 · `noteDuplicateSgpayArrival` · 补建入口 · `openOrRecur`,行为变没变。

### 证伪(至少 5 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 去掉提交后的调用 → ①「当场 1 张」红;
- 当场建单自己拼键(不走共用键函数，差一个字符)→ ③ 红;
- 把建单挪进资金事务并注入失败 → ④「入账照常成功」红;
- 恢复 W2 的吞错 → ⑥ 红;
- 在别的文件加一处 `reconStatus: 'MISMATCH'` 写入 → 新守卫红;
- (去掉租户条件那类若做，先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189)

### 实机(只看，不改页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`),夹具租户;
- 造一笔金额不符入账 → 不等巡检，打开差错台 `/admin/reconciliation/exceptions`:那张单在、细类 / 严重度 / 标题 / 关联订单对;后台充值单列表的「对账」列仍显示金额不符;零控制台报错;
- 本卡不改页面布局，列宽 / `scroll.x` / 行高不适用(写明理由);
- 写进 `live-verify.md`;夹具删净并回查为 0(回查落日志)。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户;不写无 `tenantId` 的全局单例表(L-170)。

## 5. 文件触碰面

**写**:`src/lib/fiatMismatch.ts`(新)· `src/lib/deposits.ts`(**只改 `creditFiatDeposit` 的打标一行与提交后调用**)· `src/lib/fiatAlerts.ts` · `src/lib/reconStockBackfill.ts` · `src/lib/reconStockBackfillSpec.ts`(只在键函数需要导出时)· `src/lib/auditActionLabels.ts`(若新增审计动作)· 新增 / 改动的 `test/*.test.ts`(旧守卫只许改指新位置)· `scripts/e2e-fiat-mismatch.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows.md` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t10b/`

**不碰**:`src/lib/manualDepositSpec.ts`(判定规则)· `src/lib/fiatRecon*.ts` · `src/lib/fiatFeeSpec.ts` · `src/lib/fiatBalance*.ts` · `src/lib/reconExceptions.ts` / `reconExceptionSpec.ts` / `reconExceptionSelfHeal*.ts`(只调用)· `src/lib/sgpayCallback.ts` / `sgpayPoll.ts` / `manualDeposit*.ts`(调用方，不改)· `src/lib/cryptoRecon*.ts` · `src/lib/ledger*.ts` · `prisma/` · `src/app/`(不改页面)· `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **工作区准备**:软链主树 `node_modules` 与 `.env`,确认 `node_modules/.bin/tsx` 存在;不跑 `npm ci`。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的 worktree 做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);单测也走本机重活闸。
- **共享库**:调 sweep / 巡检必须传 `onlyTenantIds`(L-189);夹具只在自己的租户里。**不调真实 SGPay**;不在任何地方打印密钥或请求头(含调试 console)。
- 桩按真实入参返回(按单号),喂错承重入参必须查不到;判定结论读库。
- **资金事务边界**:事务内只允许多出「写列」这一件事;任何建单 / 发信 / 外部调用放事务外。动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。
- 金额一律 BigInt 最小单位;差错体系不写分录。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ 自查 v2 核验 4′;第一步先 `ls verify/t10b/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(试行 v2,D-534)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>` —— 上下文压缩会把它冲掉，试行第一轮 5 张里 2 张因此答成了别的清单。
第 ② 段按 ①–⑦ 题号原样作答，每条三行:**跑了什么**(命令原文)· **输出**(原样贴，可截断，不许改写)· **结论**。
只有结论、没有命令和输出的一条按「没做」算;「不适用」要写理由。
**回报里任何一个数字(条数 / EXIT / 证伪红几条)后面括号写它来自哪份日志**;找不到文件的数字不许写。

① 并发与重试：把本单的并发 / 重试场景**连跑两遍**,贴两次末行;写出保证「只生效一次」的那一行代码(文件:行号)。
② 取数与轮转：贴 `git diff <派单提交>..HEAD -U0 -- src | grep -nE 'take:|limit|cursor|budget|orderBy'`,
   逐条写：没轮到的行下一轮从哪接上;有没有一条测试让预算不够、并断言下一轮取到了不同的行(贴测试名)。
③ 测试是不是真测：列出本单测试里的**每个桩**:它读哪几个入参 · 承重的是哪个 · 喂**错误的承重入参**必须查不到的那条断言(贴测试名)。
   测试有没有替被测代码做它该做的事(改库、撤销、手工重放步骤)—— 有就列出并给理由。
④ 谁看得到：未登录 / 无权限 / 别的租户三种请求各一条断言(贴测试名)。
   涉及密钥的单:key 原文不许出现在提交、日志、留档、回报，**以及你自己调试时打印出来的任何输出**;要标识只用哈希前 8 位。
⑤ 一份口径：同一个数 / 判定有没有两处各算一次;有，写哪一份是唯一来源(文件:行号)。
⑥ 调用方全过：贴 `git diff <派单提交>..HEAD -U0 -- src | grep -E '^[-+].*export'`;对每个被改的导出函数贴 `grep -rn "<函数名>(" src scripts`,
   填表：调用方 · **行为变没变**(变了一句话说怎么变)· 跑了哪个测试 / E2E · 日志文件名。**行为变了的调用方在回报第 ① 段点名。**
⑦ 物证齐、只有该入库的入库：原样贴三条命令的输出 ——
   ls -1 <verify 目录>
   for f in <verify 目录>/*.log; do echo "$(tail -1 "$f")  $f"; done
   git diff --name-only <派单提交>..HEAD | grep -cE '\.log$'
   第二条每行开头都得是 `EXIT=`;第三条必须是 `0`(日志不入库，不许 `git add -f`);回报里提到的每份日志都要在第一条里找得到。
