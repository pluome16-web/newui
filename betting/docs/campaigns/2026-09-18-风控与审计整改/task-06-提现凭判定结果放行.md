# T06 · 提现凭「本笔判定结果」自动放行:风控转人工写失败不再被自动打款

> 战役「风控与审计整改」批 0(止血)。派单模式:自动。档位 **C**(资金规则:决定一笔提现是否自动打款)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-withdrawal-risk-verdict.md`(PO 2026-09-18 批,台账 D-318)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。**

## 1. 背景

今天自动放行的判据是「这笔提现没有待审标记」,读的是库里那一格。三处命中后写标记的调用挂着 `.catch(() => {})`,写失败时单子上看起来和「真的没命中」一模一样,随后照常自动打款(PRD §1)。默认配置下真正会走到的是「无充值即提现」与「过账套现」两种小额单;大额那种只在租户把自动放行额度调到大额阈值之上时发生。

PRD 定的修法:自动放行只认**四道判定全部到场、全部通过**的「本笔判定结果」(内存里合成,不依赖任何一次写库成功);判定改成**先判后写**,写失败不打断其余写入、收进「写入失败清单」;规则被租户关掉时**照样报到、报通过**。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3 业务规则 1–7,细节以 PRD 为准)

1. **四道必须到场的判定**:提现风控(大额 / 无充值即提现 / 过账套现)· 活动出款人工稽核 · 高风险档强制人工 · 多账号检测(命中算通过、**抛错算转人工**)。规则关着 = 报到并报通过。
2. **合成纯函数 + 必须到场清单常量**(新文件,无 IO)+ 单测:全到场且全通过 → 通过;缺席 / 出错 / 转人工 → 转人工。
3. **先判后写**:`evaluateWithdrawalRisk` 先判完三条规则得命中清单,再逐条「待审标记 → 风控告警 → 通知」;`markPromoReview` 同理。写失败不打断其余写入,收进返回的写入失败清单。删 `risk.ts:541 :564 :616` 三处写标记的 `.catch`(PRD 里写的是 T01 合入前的 `:535 :558 :606`)(由收集逻辑接住)。通知那几处 `.catch` 保留。
4. **`markWithdrawalForReview` 改到 0 行记为写入失败**(返回改到的行数)。适用除兜底 `route.ts:228` 外的 5 个调用点;`route.ts:222`(高风险档)由接口层收进清单。
5. **接口层**:收集四道结果 → 合成 → 传给自动放行;汇总写入失败,有则补写**一次** `risk_eval_error`;兜底那条自己写失败不进清单、仍吞(PRD §10)。写入失败的条数**本单只需要交得出来**(返回值 / 局部变量),接服务状况页是 T07 的事。
6. **`maybeAutoApproveWithdrawal` 加必传参数「本笔判定结果」**,结果非通过直接返回待审核;原有检查全部保留、排在它之后。
7. **规则文本**:`.claude/rules/money-and-ledger.md`「拦提现的判定只许加在一处」那一节末尾加 PRD §3 末尾那一句(PO 已批原文;`<纯模块名>` 换成你实际的文件名,**其余一字不改**)。
8. **测试注入点**(仅测试用,先例 `src/lib/lottery.ts:70` `_setSettleBatchForTest`):让标记写入失败 / 改到 0 行。

### 明确不做

- 判定结果落库(批 2)· 写入失败接服务状况页(T07)· 多账号**命中**是否转人工(不在本战役止血范围)· 拆单(批 5)· 人工审核页显示(T05)。
- 不改自动放行的另外几道条件、不改 `approveWithdrawal`、不改记账、不动 schema(**本单不新增模型,不加字段**)。
- 不碰 T03 正在改的 `src/lib/adminRiskList.ts` / `src/app/api/admin/risk/route.ts` 与风控告警页。

## 3. 交付物与取证

- `src/lib/risk.ts` · 合成纯模块(新文件)+ `test/<名>.test.ts` · `src/lib/withdrawals.ts` · `src/app/api/wallet/withdraw/route.ts` · `test/withdrawalPassThrough.test.ts`(锚点随形状改,**不许删**;多账号那一段另钉一条)· E2E(走**真实提现入口**的注入用例,放进已有脚本;先例 `scripts/e2e-promo-withdrawal-holds.ts` ⑦′)· `.claude/rules/money-and-ledger.md`(一句)· `docs/flows.md`(提现风控段 `:99-102`)· 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t06/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 本单不新增模型,不加字段 |
| 业务流程 → `docs/flows.md` | ✅ | 提现风控段:自动放行凭本笔判定结果、先判后写、四道必须到场 |
| 新模块 → `docs/modules.md` | ✅ | 新建纯模块后跑 `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ❌ | 状态不变 |
| `src/lib/*` 资金逻辑 → `.claude/rules/money-and-ledger.md` | ✅ | 只加 PRD 批过的那一句 |
| 功能清单 / 玩家可见口径 / handover | ❌ | 无新功能;玩家无感;无运维动作 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `2fbd29bd`,2026-09-18,指挥官核过;PRD §5 另有一份)

```
$ grep -rn "markWithdrawalForReview(\|markPromoReview(\|evaluateWithdrawalRisk(\|maybeAutoApproveWithdrawal(" src scripts test | grep -v "export async function"
src/app/api/wallet/withdraw/route.ts:192 evaluateWithdrawalRisk · :210 markPromoReview · :222 markWithdrawalForReview(high_risk_user) · :228 markWithdrawalForReview(risk_eval_error,.catch) · :234 maybeAutoApproveWithdrawal
src/lib/risk.ts:407 (promo_review) · :541 (large_withdrawal,.catch) · :564 (rapid_withdrawal,.catch) · :616 (pass_through,.catch)
scripts/e2e-risk-detection.ts:102 · :182 · :312(直调 evaluateWithdrawalRisk)
test/withdrawalPassThrough.test.ts:137(文本锚 'maybeAutoApproveWithdrawal({')
$ sed -n 186,229p src/app/api/wallet/withdraw/route.ts   ← 四段 try/catch → forceReview;:196-200 多账号出错转人工
$ sed -n 388,402p src/lib/withdrawals.ts   ← 自动放行只看 metadata.riskReview === true
$ sed -n 355,386p src/lib/risk.ts          ← markWithdrawalForReview;:372 起 UPDATE … WHERE status = 'PENDING',改到 0 行不报错
$ sed -n 30,42p src/lib/riskRulesSpec.ts · sed -n 89,90p src/lib/withdrawalConfigSpec.ts   ← 大额阈值 500 · 自动放行额度 50
```
注意:T01 已合入(`8994515b`),`risk.ts` 的行号比 PRD 取证时后移 4–10 行(上面是合入后的真实行号);PRD 里的行号以本块为准,改的时候按函数名定位。

## 4. 完成判据(= PRD §4 验收,逐条)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- 回报给出新旧 `# tests` 总数并解释差值。

### 行为
1. 正常:四道都通过、额度内、租户开了自动放行 → 自动放行。
2. 前三道任一命中 → 待审核,队列原因齐全;多账号命中 → 只落标记,不影响放行。
3. 注入「标记写入失败」(大额 / 无充值即提现 / 过账套现各一次)→ 待审核、不自动放行,且其余命中的规则照样落了标记与告警。**大额那一条的夹具先把自动放行额度调到大额阈值之上**(默认 $50 < $500,不调测不出差别);另两条用 $50 以内金额。**改前这三条应当红** —— 回报里给出改前跑的那一份。
4. 注入「标记改到 0 行」→ 进写入失败清单、补 `risk_eval_error`、待审核。
5. 合成纯函数单测:PRD §4 第 5 条列的七种情形各一条。
6. 接线:租户关掉高风险档强制人工、其余全通过 → 自动放行。
7. 隔离守卫绿(`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts`);本单不产生任何记账。

### 证伪(≥ 6 份,各一份留档,末行 `EXIT=1`,报错点名被拆项)
- 删掉四道判定的调用各一次(4 份)· 拆「多账号出错转人工」· 拆「先判后写」(改回写一条判一条且写失败即中断)。
- `test/withdrawalPassThrough.test.ts` 两条守卫改锚后各证伪一次仍会红。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`(纪律 ②⁵)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;改动的 E2E 在 `betting_test` 上跑一遍末行 `EXIT=0`。

## 5. 文件触碰面

- 写:`src/lib/risk.ts` · `src/lib/<合成纯模块>.ts`(新)· `src/lib/withdrawals.ts` · `src/app/api/wallet/withdraw/route.ts` · `test/` 下新测试与 `test/withdrawalPassThrough.test.ts` · `scripts/e2e-risk-detection.ts` 或 `scripts/e2e-promo-withdrawal-holds.ts`(放注入用例,二选一)· `.claude/rules/money-and-ledger.md`(一句)· `docs/flows.md`(提现风控段)· `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t06/`
- **不碰** `src/lib/adminRiskList.ts` · `src/app/api/admin/risk/route.ts` · `src/app/admin/` 下任何页面 · `src/lib/cronDegraded.ts`(T07)· `prisma/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/product-architecture.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 敏感目录 `src/lib/`(资金):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`「拦提现的判定只许加在一处」(含勘误:`requestWithdrawal` 不传 `tenant` 会跳过五道闸 —— 本单不改它,但别把它弄坏)。
- 业务拒绝用 `DomainError` 子类,不抛裸 `Error`;告警文案不写 markdown。
- **共享库**:`betting_test` 是共用的,造的租户 / 玩家 / 提现用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节(= PRD §4);附加约束 3:指挥官在合并提交上独立复跑 typecheck 与注入类 E2E,逐份 `tail` 证伪留档核点名。
- 批 1 关卡验收(G1)会把本单纳入资金类回看范围。
