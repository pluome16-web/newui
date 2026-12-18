# T13a · 偿付新口径 —— 负债补上待领返佣 / 返水、锁定奖金单列、冻结代币移出可用资产、有法币入账的租户资产不足判「核不了」不判「资不抵债」

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` **§3.15**(第 500–512 行,PO 2026-09-22 定口径;**D-570 追补两处细节**)· §2.2.6 冻结资产 · §4.13 告警表(第 750–760 行)· B6 第 840 行标「C(偿付口径)」;
> - 盘点 `docs/inventory/audit-2026-09-15-对账.md` #16(判定文案仍按「分」写);
> - 台账 D-568(摸底结论)· **D-570**(PO 定四题 + 本卡口径)。
>
> 流程档 **C**(偿付判定口径 = 资金规则)· 验证档 **T3**。**本卡由 PO 过目后才派**。一段做完。执行者在回报第一句声明档位，可推翻。
> 本单**不新增模型、不改表结构**(快照仍写 `SystemState solvency:<租户>` 的 JSON)· `src/lib/reporting.ts` 不用动 · **不写分录、不拦提现**。

## 1. 背景与口径

现状(`src/lib/solvency.ts` · `solvencySpec.ts`,摸底 D-568):负债只算「钱包余额 + 未决提现」;被发行方冻结的代币仍算可用资产;有过法币入账的租户资产不足一律判「资不抵债」;没有已知地址 = `skipped`;判定文案金额按「分」写。

**新口径(PRD §3.15 + PO D-570)**:

1. **负债(计入判定)** = 玩家可用余额 + 未决提现 + **待领返佣** + **待领返水**:
   - 待领返佣：各玩家 `REFERRAL` 科目余额，**只取 > 0 的**(个人可为负 = 欠款，不许拿来抵别人的负债,`referrals.ts:104-133`);
   - 待领返水：不在账本，在 `RebateSettlement`:可领 = `rebateCents − claimedCents`,**先按玩家合计、再夹到 0**(`rebateClaim.ts:47-58`);
   - **门槛以下的也全算**(PO D-570 ①:门槛只是推迟领取，钱迟早要付);
   - 取数按租户聚合(`groupBy` / `aggregate`),不许 `take` 截断(`scaleGuard`),每条查询带租户作用域;单位与现有负债同为美元分 —— 执行者核实两处的单位，不一致就停下报告。
2. **或有负债(单列、不参与判定)**:锁定奖金(`BONUS` 科目余额合计,`schema.prisma:1420` 附近)。未结算注单的潜在派彩不计。
3. **资产**:链上稳定币(国库 + 入过账的充值地址)**减去冻结部分**;冻结部分单列「冻结资产」、不计入可用资产(§2.2.6):
   - **取数(PO D-570 ③)**:用本租户**未关闭**的 `token_frozen` 差错单确定「哪个地址、哪个代币被冻结」(`cryptoBalanceScreen.ts:272`,快照字段见 `:275-280`),**金额取本轮偿付当场读到的链上余额**,不用单上快照的旧数、不另查冻结接口;
   - 现在偿付那一轮只给充值地址记了逐币明细(`solvency.ts:207-219`),**国库地址没记 → 补上**,否则国库上的冻结扣不掉;
   - 同一 (地址, 代币) 有多张未关单 → 只扣一次。
4. **结论四种**(PRD §3.15 最后一条):
   - **覆盖**(`ok`):可用资产 ≥ 负债(沿用「已查到的下界就已覆盖 → ok」,`solvencySpec.ts:109-118`);
   - **资不抵债**(`insolvent`):可用资产 < 负债，且该租户**从未有过法币入账**;
   - **核不了 · 有法币入账**:可用资产 < 负债，且**历史上有过任一笔法币入账**(PO D-570 ②)—— 法币的钱在通道商户余额里，链上看不到，不能判资不抵债;
   - **核不了 · 没有已知地址**(原 `skipped`);
   - 原「部分链没查到且下界不够」的 `unverified` 保留为 **核不了 · 部分链没查到**。
   - 表达方式：级别收成 `ok` / `insolvent` / `unverified` 三个 + `unverifiedReason`(`partial_chains` / `fiat_deposits` / `no_known_addresses`);执行者可调命名，但**不许留两套并存**。**旧快照兼容**:读侧遇到旧的 `skipped` / 缺字段的快照按「核不了 · 没有已知地址」/ 分项未知展示，不报错(每天一跑会被新快照覆盖)。
5. **法币累计净入金(参考数，不参与判定)**(PO D-570 ②):= 本租户法币充值单**已入账**的 `creditedUsdCents` 合计 − 其中**已冲正**的合计(入账时锁定的美元价，`schema.prisma:1798` 附近);不扣商户出金登记(那要人民币换美元，属未做的 D24)。「有法币入账」= 历史上任一笔法币充值单入过账(含后来被冲正的)。
6. **快照多存分项**(`runSolvencyCheck` 写的 JSON):玩家余额 · 未决提现 · 待领返佣 · 待领返水 · 负债合计 · 锁定奖金(或有)· 可用资产 · 冻结资产(合计 + 逐地址逐币明细)· 法币累计净入金 · 是否有法币入账 · 级别 + 原因 · 已有字段(`unsweptCents` / `failedNetworks` / `addressesChecked`)保留。
7. **判定文案改美元**(盘点 #16 剩余):`solvencyVerdict` 的 `detail` 金额一律按美元两位显示(经 `money.ts` 现有换算，不写 `/100` 手算),分项名称用业务词(「待领返佣」「冻结资产」)。
8. **平台信号(本卡只保证不劣化，完整告警在 T13b)**:
   - `insolvent` → 照旧 `reportCondition` critical webhook(`solvency.ts:369-375`);
   - `cronDegraded` 的 `solvency-check`(`cronDegraded.ts:858-866`):「资不抵债」与「核不了 · 部分链没查到」照旧变黄;**「核不了 · 有法币入账」与「核不了 · 没有已知地址」不变黄**(前者是 PO 9-22 定的常态口径，后者原 `skipped` 本来就不黄),在 summary 里分开计数;`cronDegradedShape` / `cronDegradedOwner` 等守卫同步。
   - **给租户发站内信不在本卡**(T13b,PO D-570 ④:状态变化时发一次、恢复时再发一次，核不了也发)。
9. **改掉过时注释**:`solvencySpec.ts:53-56`「待领取的返佣 / 返水没有算进来(用户拍板 b)」已被 PRD §3.15 取代 —— 改写为新口径并注明出处(D-570 / PRD §3.15)。
10. **读侧兼容**:平台偿付页(`SolvencyOverviewClient.tsx`、`/api/platform/solvency`)与租户旧对账页(`/api/admin/reconciliation/funds`)对新级别 / 新原因**不出错、不显示成「正常」**(核不了不许绿);分项的完整展示在 T13b / T28。

## 2. 范围 + 明确不做

### 做

1. 第 1 节 1–10。
2. 单测(`test/solvency.test.ts` 扩充):四种结论各一正一反 · 部分链下界已覆盖仍 ok · 有法币入账不判资不抵债 · 返佣负值不抵 · 返水按人夹 0 且门槛以下计入 · 冻结扣减只扣一次 · 旧快照读侧兼容 · 文案不出现「分」。
3. **E2E** 扩充 `scripts/e2e-solvency.ts`(betting_test、夹具租户，链上余额经现有注入的 `fetchBalance` 桩，真实跑 `runSolvencyCheck`):
   - ① **测量工具**:造玩家余额 · 未决提现 · 返佣(一人 +、一人 −)· 返水(一人超门槛、一人门槛以下、一人已领过)· 锁定奖金 → 跑一轮 → 快照每个分项与**脚本自己从库里逐人算出的值**相等;负债合计 = 四项之和;
   - ② 冻结：一张未关 `token_frozen`(国库地址上的 USDT)→ 该额从可用资产移到冻结资产;同一 (地址, 代币) 两张未关单只扣一次;单关掉后下一轮计回可用;
   - ③ 法币：夹具租户经**真实入账路径**入账一笔法币充值 + 冲正一笔 → 资产不足时级别 = 核不了 · 有法币入账(不是资不抵债),净入金 = 入账 − 冲正;另一个从未有法币入账的租户同样资产不足 → 资不抵债 + webhook 条件成立;
   - ④ 没有已知地址 → 核不了 · 没有已知地址;
   - ⑤ 租户隔离：租户 B 的返佣 / 返水 / 冻结单 / 法币入账不进 A 的数;
   - ⑥ 平台信号:`cronDegraded` 对四种结论的黄 / 不黄与第 1 节第 8 条一致;
   - ⑦ 不动钱：全程分录与余额前后不变(造数本身除外)。

### 明确不做

- 给租户发站内信 · 平台偿付页 / 租户页的分项展示与下钻(T13b / T28)· 法币商户余额并入资产 · 人民币换美元(D24)· 未结算注单潜在派彩 · 拦提现 · 写分录 · 新模型 / 改表 · 改返佣 / 返水 / 奖金本身的发放逻辑。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t13a/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md` · `live-verify.md`(平台偿付页与租户旧对账页不出错的实机)。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | 偿付那一节(执行者 `grep -rn solvency docs/flows*.md` 找落点):新负债口径 · 冻结扣减 · 四种结论 · 净入金 · 快照分项 |
| 新文件落点 → `modules.md` | ✅ | 若新增文件则 `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 偿付核对口径更新 |
| `docs/integrations.md` | ❌ | |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;`.claude/rules/money-and-ledger.md` 若写了旧负债口径，**回报里提、不动手**(改规矩要 PO 过目) |
| `handover-deployment.md` | ❌ | 无新运维动作 |
| 后台页 → 实机 | ✅ | 平台偿付页 · 租户旧对账页(只验不出错、核不了不绿) |
| 玩家可见口径 → 知识库 | ❌ | |
| CHANGELOG | ✅ 一条 | |

### 取证(本地 master,T13 只读探查 D-568 + 指挥官核)

```
docs/prd/2026-09-22-reconciliation-system.md:500-512 · :750-760   §3.15 负债 / 资产 / 结论 · §4.13 告警表
src/lib/solvencySpec.ts:30 / :45-60 / :96-142                      级别 · 旧口径注释 · totalLiabilityCents · solvencyVerdict
src/lib/solvency.ts:121-135 / :142-243 / :207-219 / :338-375       负债取数 · 资产取数 · 只给充值地址记逐币明细 · 每日一轮与 webhook
src/lib/cronDegraded.ts:858-866                                    solvency-check 黄 / 不黄
src/lib/referrals.ts:104-133 · src/lib/rebateClaim.ts:47-58        返佣欠款为负 · 返水按人夹 0
src/lib/cryptoBalanceScreen.ts:272 / :275-280                      token_frozen 差错单与快照字段
test/solvency.test.ts · scripts/e2e-solvency.ts                    现有用例
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:期望值由脚本从库里逐人现算(不调被测函数、不写死);造数走正常写入口(返佣 / 返水 / 奖金若无 HTTP 入口，用现有服务函数写并在回报里写明)。

### 行为

- 第 2 节 E2E ①–⑦ 全绿;现有 `e2e-solvency.ts` 原有断言 · 平台偿付相关 E2E · 租户对账页 funds 相关 E2E(执行者列名)改前 / 改后各跑一次，全绿。

### 证伪(至少 5 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 返佣不夹 0(负值抵掉别人)→ ① 红;
- 返水只算超门槛的 → ① 红;
- 冻结不扣(或同 (地址, 代币) 扣两次)→ ② 红;
- 去掉「有法币入账」分支 → ③ 红(法币租户变资不抵债);
- 返水 / 返佣聚合去掉租户条件 → ⑤ 红(先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189)。

### 实机(后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`);平台偿付页(平台超管域名)与夹具租户的旧对账页，四种结论各看一眼：不报错、核不了不绿、金额按美元;零控制台报错;写进 `live-verify.md`;夹具删净并回查为 0。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户。

## 5. 文件触碰面

**写**:`src/lib/solvencySpec.ts` · `src/lib/solvency.ts` · `src/lib/cronDegraded.ts`(只动 `solvency-check` 一条)· 平台偿付页与其接口(`SolvencyOverviewClient.tsx` · `/api/platform/solvency`,只做兼容)· `/api/admin/reconciliation/funds/route.ts` 与其页面(只做兼容)· 必要时新增纯层文件 · `test/solvency.test.ts` 及守卫登记(`cronDegradedShape` 等按红补)· `scripts/e2e-solvency.ts` · `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · 偿付所在的 `docs/flows*.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/campaigns/2026-09-02-对账优化/verify/t13a/`

**不碰**:返佣 / 返水 / 奖金的发放与领取代码(只读聚合)· `src/lib/cryptoBalanceScreen*.ts`(只读差错单)· 任何写分录的代码 · `src/lib/scheduler.ts`(调度不变)· `prisma/` · `.claude/rules/` · `docs/prd/`(PRD 追补由指挥官做)· 本战役 `plan.md`

## 6. 规矩摘要

- **工作区由指挥官预建**(协议 §8.2):已在派单提交上，**不许切换 / 移动 / 重置任何分支**;第一步 `git merge-base --is-ancestor <派单提交> HEAD; echo EXIT=$?` 为 0 才开工，不为 0 停下报告。
- **只在自己的工作区目录内读写**;临时文件放自己工作区里的 `.tmp-t13a/`(不 add、不入库)。
- **取测试库地址 / 读 `.env` 一律用 `scripts/withTestEnv.mjs`,不许另写读 `.env` 的代码**(L-202);`prisma validate` / `format` 这类会自动加载 `.env` 的 CLI 也别用。**被权限拦下即停手，在回报里写明被拦的命令与理由，不换写法再试**。
- **单个测试文件也走本机重活闸**:`node scripts/heavy-gate.mjs 单测 -- npx tsx --test <文件>`(L-206)。
- **等进程结束不许用 `pgrep -f <自己命令行里也有的字样>`**(L-205);交付前确认自己起的后台进程全部已退出，回报里写一句。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);typecheck / 单测一律走 `npm run`(L-200)。
- **共享库**:夹具只在自己的租户里;全局单例表(`SystemState` 里**非本夹具租户**的键、及其他无 `tenantId` 的表)不许写 —— `solvency:<夹具租户 id>` 由被测代码写、夹具拆除时删;不调真实链上接口;不打印任何密钥 / 会话 cookie。
- 桩按真实入参返回，喂错承重入参(地址 / 合约)必须查不到 —— 要有一条直接断言。
- 金额一律 BigInt 最小单位;展示走 `money.ts`;授权后查询一律带租户作用域。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名(`solvencyVerdict` / `tenantLiabilityParts` / `checkTenantSolvency` 必然在列)。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ §8.3 第 4′ 条自查核验 + 遗留后台进程检查(L-205);第一步先 `ls verify/t13a/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(按协议 §8.2)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>`。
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
