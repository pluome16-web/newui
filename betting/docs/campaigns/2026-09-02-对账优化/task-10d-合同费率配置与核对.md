# T10d · SGPay 合同费率配置 + 逐笔核对(D21)—— 运营按子通道填「费率 % + 每笔固定费」,每张单复核时顺手算一遍合同价，通道多扣了就进差错台

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:维度表第 210 行(D21:我方 = SGPay 实扣手续费，对方 = 合同费率 × 实付;逐笔;容差 1 分)· 第 349 行(取数与频率随 D05;合同费率长在 SGPay 通道配置对象上，配置入口与核对同批交付;**修改走「放松管控」审批**)· 第 395 行(判定层不许出现 SGPay 专有字段)· 第 429 行(每笔 1 分 · 取整)· 第 523 行(同 D05 的复核时点)· 第 620 行(`fee_diff` 一般、不自愈);
> - 台账 **D-519**(PO 定费率形态 A:每个子通道「费率 % + 每笔固定费」)· D-531(T10a:D05 复核流程)· D-534(自查 v2)· **D-538**(本卡口径)。
>
> 前置:T10a、T10c 已合本地 master。
>
> 流程档 **C**(资金对账判定 + 资金闸登记 + 下单路径加一个元数据字段 + 后台页)· 验证档 **T3**。不改表结构，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景与口径

`KIND_REGISTRY` 里早有 `fee_diff`(D21,一般、不自愈),但全仓没有任何合同费率字段，也没人建过这类单。D05 已经在比「我方入账时记的手续费 vs SGPay 事后查单返回的手续费」—— 那测的是**回执有没有被改或记错**;D21 测的是**通道有没有按合同扣费**,两件事不同，本卡只做后者。

**D-538 口径(指挥官代定，PO 可推翻)**:

1. **配置存哪、怎么走审批**:
   - 合同费率**单独存一个以子通道 code 为键的对象**:`tenant.config.fiatPay.sgpay.contractFees = { [code]: { rateBps, fixedMinor } }`,**不放进 `channels` 数组的元素里** —— 配置差异比对不展开数组(`controlWeakening.ts:67`、`controlRelaxSpec.ts:168`),放进数组会让改限额 / 开关也被押去审批。
   - `rateBps` = 万分之几的整数(1.85% → 185);`fixedMinor` = 每笔固定费，分，BigInt 语义(JSON 里存十进制字符串)。两者都 ≥ 0;页面输入「费率 %(最多两位小数)」与「每笔固定费(元)」,换算只在服务端做一次。
   - 在资金闸登记表 `GATES`(`configAudit.ts:219-285`)登记 `fiatPay.sgpay.contractFees`,方向 `any`(照 `custody.treasury` 的写法),fiatpay 保存改成经 `saveTenantConfigWithRelaxGate`:**只有 `contractFees` 变了才进审批**,其余字段照旧直接保存。页面对「已提交审批」要有明确提示(照资金托管页先例)。
   - 审计记改前 / 改后的费率(按 code 列出),不记密钥。
2. **老订单按下单时的合同价算**:下单时(`deposits.ts` 的 `createSgpayOrder`,第 473 行那处 `metadata`)把当时该子通道的 `{ rateBps, fixedMinor }` 快照写进订单元数据(与 `lockedRate` 同一思路)。复核时**只用订单上的快照**,不读当前配置 —— 否则改费率后，T+7 / 月末复核老单会按新价误报。**没有快照的单(本卡上线前的老单，或下单时该子通道没配费率)→ D21 判「核不了(无合同价快照)」**,不建单。`createSgpayOrder` 只加这一个字段，别的逻辑一字不改;`e2e-fiat-sgpay.ts` 改前 / 改后都要跑。
3. **计算与容差**:合同费 = 实付(分)× `rateBps` ÷ 10000 + `fixedMinor`,**四舍五入到分**(半分进位),全程 BigInt;实扣手续费与合同费之差的绝对值 > 1 分 → `fee_diff`。实付取适配器给出的 `paidMinor`(不是下单额)。
4. **实扣手续费取哪个来源**:优先取本轮复核**对方查单**返回的手续费,拿不到再用我方入账时记下的;两边都没有(运营「确认到账」路径)→ 核不了。**同一张单本轮 D05 已判手续费不一致 → D21 本轮跳过**(不让一张单同时出两张单)。D05 在实付不一致时会提前返回，D21 **另起一段**,不依赖 D05 的判定走向。
5. **挂在 D05 同一轮**:照 D20 在 `fiatRecon.ts` 第 293–311 行就地追加的先例，在同一轮里对已查过的单做 D21,**不额外查单、不新开定时任务**,复核时点自然与 D05 相同。维度 `D21:<通道>`,`dedupeKey = D21:fee_diff:order:<订单 id>`。
6. **适配器边界**:子通道 code 由适配器翻译成通用字段(例如在事实里加 `subChannel`),判定纯层 `src/lib/fiatFeeSpec.ts`(新)只认通用字段，禁出现 SGPay 字样与 `metadata.gateway`;守卫扫描面加这个新文件。
7. **熔断**:合同价配错时会整批不符 → D21 **接熔断**,在熔断登记表加 `D21` 的放行 / 重跑(重跑 = 对该窗口重新跑 D05 这一轮),门槛与 D01 一致。
8. **规则与能力登记**:`reconRuleRegistry.ts` 加 D21(容差 1 分、取整、日切来自适配器、不自愈);法币能力声明加 `feeReconImpl`,SGPay 一行填上。
9. **页面**:资金托管页 SGPay 区块的子通道表格加两列「费率 %」「每笔固定费(元)」,列宽用 `src/lib/adminColumnWidths.ts` 的档位常量，`scroll.x` 等于列宽之和。「添加通道」的默认行一起改。删除某个子通道时，它的合同费率一并删除(也算 `contractFees` 变更，要走审批)。表格原有五列的裸数字列宽本卡不改(不在范围)。

## 2. 范围 + 明确不做

### 做

1. 配置：存储、校验(zod + 业务校验，费率 0–100%、固定费 ≥ 0)、资金闸登记、保存走闸、审计改前改后。
2. 下单时写合同价快照(只加一个元数据字段)。
3. 适配器暴露子通道 code;纯层 `fiatFeeSpec.ts`(合同费计算、四舍五入、容差、核不了原因);IO 在 `fiatRecon.ts` 的 D05 同一轮追加 D21。
4. 规则登记、能力声明、熔断登记、守卫扫描面。
5. 页面两列 + 提交审批的提示。
6. 单测(纯层：取整边界、0 费率、只有固定费、只有费率、大额不溢出)+ **新 E2E** `scripts/e2e-fiat-recon-d21.ts`(betting_test、夹具租户、SGPay 桩按单号返回，不认识的单号回 10117):
   - ① **测量工具**:费率 1.00%、固定费 0.50 元，实付 100.00 → 合同费 1.50;桩返回实扣 1.50 → 一致;1.51 → 仍一致(容差 1 分);1.52 → 恰好 1 张 `fee_diff`;
   - ② 取整:实付 33.33 × 1.00% = 0.3333 → 合同费 0.33(+ 固定费),断言四舍五入口径;
   - ③ 下单后改费率(经审批生效)→ 老单仍按快照算，不误报;
   - ④ 无快照的单 → 核不了，不建单;
   - ⑤ 对方查单拿不到手续费 → 用我方记的;两边都没有 → 核不了;
   - ⑥ 同一单 D05 已判手续费不一致 → D21 跳过，只有一张单;
   - ⑦ 实付不一致(D05 提前返回)的单 → D21 仍按自己的逻辑判;
   - ⑧ 改合同费率 → 进审批、不直接生效;批准后生效;只改限额 / 开关 → 不进审批;
   - ⑨ 权限：未登录 401、无 `settings.manage` 403、租户 B 改不了租户 A;
   - ⑩ 熔断：101 张候选 → 熔断、零建单;100 张 → 不熔断;
   - ⑪ 跨租户：租户 B 的配置与订单不进租户 A 的判定;
   - ⑫ 不动钱：分录、余额、订单状态前后不变。

### 明确不做

- 不做 `MISMATCH` 单一出口与日汇总(T10b)· 不改 D05 的手续费比较(那是回执一致性，另一件事)· 不改原有五列的列宽写法 · 本单不新增模型、不改表结构(`src/lib/reporting.ts` 不用动)· 不调真实 SGPay · 不做其他法币通道。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t10d/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md` · `live-verify.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:D21 挂在 D05 同一轮、快照口径、与 D05 手续费比较的区别、去重规则;`docs/flows.md` 的 SGPay 下单段补「写合同价快照」一句 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 差错台建单来源加 D21;SGPay 配置多了合同费率 |
| 三方接入 → `docs/integrations.md` | ✅ | SGPay 一节：合同费率配置在哪、手续费单位未实测(若整批 `fee_diff` 先核单位) |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;rules 不改 |
| 新 env / 运维动作 → `handover-deployment.md` | ✅ | 一次性动作:上线后运营需为每个在用子通道填合同费率(否则 D21 全是核不了) |
| 后台页 → 实机 | ✅ | 见第 4 节 |
| 玩家可见口径 → 知识库 | ❌ | 玩家不可见 |
| CHANGELOG | ✅ 一条 | |

### 取证(本地 master `61fef36d`,只读探查，指挥官核过)

```
src/lib/sgpaySpec.ts:193-200 / :210-252        SgpayChannelCfg 五个字段 · code 格式 · 限额校验(无 code 去重)
src/lib/fiatPay.ts:40-41 / :106 / :175 / :195-213   存储 tenant.config.fiatPay.sgpay · updateTenantConfig 锁内读改写
src/app/api/admin/fiatpay/route.ts:21-105       settings.manage tenantOnly · channelSchema · 审计只记 code:on/off · 直调 saveSgpayConfig,不经资金闸
src/lib/relaxGate.ts:100-136 · src/lib/configAudit.ts:219-285 / :268-275   saveTenantConfigWithRelaxGate · GATES(无 fiatPay 路径)· custody.treasury dir:'any' 先例
src/lib/controlWeakening.ts:67 · src/lib/controlRelaxSpec.ts:168          差异比对不展开数组
src/lib/deposits.ts:415-477 (:473)              createSgpayOrder:metadata.gateway = 子通道 code
src/lib/deposits.ts:945-949 · sgpayCallback.ts:153 · sgpayPoll.ts:116-119 · manualDeposit.ts:195   sgpayCredit.fee 三个写入点;确认到账路径无 gatewayMeta
src/lib/fiatAdapters/sgpay.ts:18-20 / :42-50 / :104 / :157   手续费单位未实测 · minorOf · 我方 / 对方手续费
src/lib/fiatRecon.ts:204-385 (:293-311)         D05 一轮;D20 就地追加先例
src/lib/fiatReconSpec.ts:92-153 (:127-134)      judgeFiatOrder;D05 手续费比较(容差 0,amount_diff)
src/lib/reconExceptionSpec.ts:50                fee_diff:D21、一般、不自愈
src/app/admin/config/SgpayConfigTab.tsx:107-118 / :170-175   子通道表格(裸 antd Table,合计 650)· 默认行
.claude/rules/admin-design.md:106-145           列宽档位常量 · scroll.x = 列宽之和
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:1.50 一致 · 1.51 一致 · 1.52 恰好 1 张 `fee_diff`。断言读库里真实的差错单 / ReconRun,不许写死 `true`(L-190)。

### 行为

- 第 2 节 E2E ①–⑫ 全绿;`e2e-fiat-sgpay.ts` · `e2e-fiat-recon-d05.ts` · `e2e-fiat-recon-d06.ts` · `e2e-crypto-recon-circuit.ts` · 资金闸相关既有 E2E(执行者自查 `grep -l relaxGate scripts/e2e-*.ts` 列出并跑)改前 / 改后各跑一次，全绿。
- 调用方枚举：`createSgpayOrder` · `saveSgpayConfig` · 适配器接口 · `saveTenantConfigWithRelaxGate` · `GATES` 的全部读者，行为变没变。

### 证伪(至少 5 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 取整改成截断 → ② 红;
- 复核读当前配置而不是订单快照 → ③ 红;
- 容差改 0 → ① 的「1.51 一致」红;
- D05 已判手续费不一致时不跳过 → ⑥ 红;
- `contractFees` 不登记资金闸 → ⑧「改费率进审批」红;
- (去掉租户条件那类若做，先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189)

### 实机(后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`),夹具租户;
- 1350 / 1440 / 1920 px 看资金托管页 SGPay 子通道表格：两列输入、保存 → 「已提交审批」提示 → 另一名有权限的操作员批准 → 生效;零控制台报错;
- 改前 / 改后该表格各列实测列宽 · `scroll.x` 与 `scrollWidth` / `clientWidth` · 行高逐一量一遍(JS 量测，附数字),证明加两列没挤变形;
- 写进 `live-verify.md`;夹具删净并回查为 0(回查落日志)。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户;不写无 `tenantId` 的全局单例表(L-170)。

## 5. 文件触碰面

**写**:`src/lib/fiatPay.ts` · `src/lib/sgpaySpec.ts`(类型与校验)· `src/app/api/admin/fiatpay/route.ts` · `src/app/admin/config/SgpayConfigTab.tsx` · `src/lib/configAudit.ts`(GATES 一条)· `src/lib/deposits.ts`(**只改 `createSgpayOrder` 写元数据那一处**)· `src/lib/fiatChannelAdapter.ts` · `src/lib/fiatAdapters/sgpay.ts` · `src/lib/fiatFeeSpec.ts`(新)· `src/lib/fiatRecon.ts` · `src/lib/reconRuleRegistry.ts` · `src/lib/reconChannelCapability.ts` · `src/lib/reconCircuitBreakActions.ts` / `reconCircuitBreakSpec.ts`(登记 D21)· `src/lib/auditActionLabels.ts`(若新增审计动作)· `test/fiatReconSpecChannelNeutral.test.ts`(扫描面)· 新增单测 · `scripts/e2e-fiat-recon-d21.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/flows.md`(SGPay 下单一句)· `docs/modules.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/handover-deployment.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t10d/`

**不碰**:`src/lib/sgpayPoll.ts` · `src/lib/sgpayCallback.ts` · `src/lib/manualDeposit*.ts` · `src/lib/fiatAlerts.ts` · `src/lib/fiatBalance*.ts` · `src/lib/cryptoRecon*.ts` · `src/lib/chainEvidence*.ts` · `src/lib/relaxGate.ts` / `controlRelaxSpec.ts` / `controlWeakening.ts`(只调用)· `src/lib/ledger*.ts` · `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **工作区准备**:软链主树 `node_modules` 与 `.env`,确认 `node_modules/.bin/tsx` 存在;不跑 `npm ci`。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的 worktree 做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);单测也走本机重活闸。
- **共享库**:调 sweep 必须传 `onlyTenantIds`(L-189);夹具只在自己的租户里。**不调真实 SGPay**;不在任何地方打印密钥或请求头(含调试 console)。
- 桩按真实入参返回(按单号),喂错承重入参必须查不到;判定结论读库。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。
- 金额一律 BigInt 最小单位;差错体系不写分录。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ 自查 v2 核验 4′;第一步先 `ls verify/t10d/`,没有原始日志直接退回(L-187)。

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
