# T8d · 地址余额筛查(D04)+ 代币被发行方冻结检查 —— 每天把充值地址和国库地址的实际余额读一遍，和「按我方记录应该有多少」比;被发行方拉黑冻结的地址直接开严重单

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526;原 D-430 的 Sonnet 5 已作废)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§2.2.6 D04 地址余额筛查与冻结检查(第 334–340 行)· §3.4 D04(「不出逐笔差错(冻结除外),只送地址进逐笔枚举并给覆盖存疑计数」)· 第 108 行(地址余额筛查**沿用既有取余额函数**)· §2.2.5 Arbitrum「冻结:USDC 发行方冻结接口(开发前核对)」;
> - 台账 D-502(T8 拆法:冻结只建单并落冻结余额，偿付单列留 T13)· D-512(交付前自查，见 §8)· **D-517**(本卡口径)。
>
> 前置:T8a 三段已合(熔断、自愈、维度登记表可用);T7a / T7e 取数层已合。与 T8b / T8c 的先后见 §6 最后一条。
>
> 流程档 **C**(资金对账判定 + 新定时任务 + 对外只读链上调用)· 验证档 **T3**。本卡不改表结构，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

T8a–T8c 核的是**逐笔流水**。D04 从另一头兜底：直接读地址余额，和「按我方记录这个地址应该剩多少」比。两者不等，说明逐笔那一层漏了东西(漏记的转入、漏记的转出、取数层没翻全)。

另一件只有读余额才能发现的事:**代币发行方冻结**。USDT / USDC 的发行方可以把某个地址拉进黑名单，里面的币就再也转不出去 —— 账面上还是资产，实际已经动不了。

**D-517 代定口径(PO 可推翻)**:
1. **筛哪些地址**:「真收到过钱的充值地址」(`fundedAddresses.ts` 的 `fundedDepositTargets`,归集与偿付共用的唯一取数点)∪ 本租户国库地址(`treasuryAddressSet`)。**从没入过账的充值地址不读** —— 它们由取数层的 7 天轮转覆盖(T7a D-486),全量读余额在 10 万日活规模下调用量不可接受。写进 flows-recon 与回报。
2. **自己读余额，不借偿付那一轮的结果**:偿付核对(`solvency.ts`)每天也读这些地址，但它存的是折成美分的汇总(`sweepByChain` 快照)、读的是最新块，精度与时点都不够 D04 用。本卡**复用取余额函数**(`solvency.ts:48` `BalanceFetcher` / `defaultBalanceFetcher`,可注入),扩出「按指定块读」的能力(EVM `eth_call` 带块号);**不复用偿付的结果**。调用量约与偿付那一轮持平(每天一次)。EVM 用 JSON-RPC 批量或 Multicall3 聚合(你实测选一种，写理由);TRON 走既有节流闸。设每轮请求预算(独立常量),用完即停，没读到的计入「核不了(覆盖 N%)」。
3. **应有余额**(每地址 × 每代币，原始单位):Σ 已入账转入(`CREDITED` 充值单的 `receivedBaseUnits`)+ Σ「低于最小额留痕」单(`status = FAILED` 且 `metadata.skipped = 'below_min'`,`deposits.ts:661-684`)− Σ 从该地址归集出去的 `SweepRecord.baseUnits`(`MISMATCH` 的不算);国库地址的应有余额本卡**不算**(出入太多种，由 D02 逐笔核),国库只做冻结检查。
4. **时点对齐**:EVM 先取块号、按该块读余额，应有余额只算 `createdAt` ≤ 该块时间 − 10 分钟的单据;TRON 不能指定块，读余额前 10 分钟内的单据不计入(PRD 原文)。两族统一留 10 分钟缓冲，写明「缓冲内落地的转账会造成一次假的『覆盖存疑』,不建单，下一轮自然消失」。
5. **判定与出口**(PRD §3.4):实读 = 应有 → 一致;实读 ≠ 应有 → **「覆盖存疑」计数 +1,不建单**,并把该地址 × 代币写一条观测(`ReconObservation`,维度 `D04:<网络>`,`factKey = <地址>:<代币合约>`,`raw` 含实读、应有、块号 / 读取时刻);`ReconRun` 维度 `D04:<网络>` 记四数 + 覆盖率。地址本来就在取数层必扫集里(入过账 = 必扫),不需要另送。
6. **冻结检查**:对「实读余额 > 0 的地址 × 代币」与全部国库地址，调发行方黑名单只读接口(USDT 一般是 `isBlackListed(address)`、USDC 一般是 `isBlacklisted(address)`;**每个代币合约在主网上实测核对函数名与返回值**,写成「代币 → 冻结接口」能力表入库;没有冻结接口的代币(如 DAI)记「不适用」)。被冻结 → `token_frozen`(D04,严重，不可自愈),快照写地址、代币、冻结时余额(原始单位与美分)、查询块号 / 时刻;dedupeKey `D04:token_frozen:<网络>:<地址>:<代币合约>`,次日仍冻结 = 复现，不重复建。**冻结资产在偿付里单列归 T13**:T13 读 OPEN 的 `token_frozen` 单的快照金额，本卡不改 `solvency.ts`,只在 flows-recon 写明这条交接。
7. **调度**:新定时任务 `crypto-recon-d04`,每天一次(按租户日界 + 1 小时后跑前一天，幂等键 (租户, `D04:<网络>`, 窗口, trigger))。与 T8a 的 `crypto-recon-d01` 分开 —— 读余额的节奏与失败面和逐笔勾对不同，混在一个任务里一方拖垮另一方。失败留痕、`onlyTenantIds` 同 T8a。
8. **熔断**:`token_frozen` 一轮新增超过 100 张同样按维度熔断(复用 T8a),在维度登记表登记 `D04`,重跑函数 = 本卡单窗口函数。

## 2. 范围 + 明确不做

### 做

1. 新模块 `src/lib/cryptoBalanceScreen.ts`(IO)+ `src/lib/cryptoBalanceScreenSpec.ts`(纯层：应有余额、一致判定、冻结判定、四数)。
2. 取余额函数扩「按块读」:在 `solvency.ts` 的 `BalanceFetcher` 上加可选块号参数，**默认行为逐字不变**(偿付那一轮不传);EVM 聚合读另写在本卡模块里。**这是本卡唯一改 `solvency.ts` 的地方**,只加可选参数，偿付的 E2E 前后都绿为证。
3. 冻结检查函数 + 「代币 → 冻结接口」能力表(与 `networkSpec.ts` 代币清单对应;放纯层常量，不改 `networkSpec.ts`)。
4. `reconRuleRegistry.ts` 登记 D04;熔断维度登记表登记 D04;调度登记(`scheduler.ts` · `jobAreas.ts` · `cronDegraded*` 等守卫逼的)。
5. **新 E2E** `scripts/e2e-crypto-recon-d04.ts`(betting_test、夹具租户;取余额与冻结查询全部注入桩):
   - ① 入账 100、归集 60、实读 40 → 一致;
   - ② 实读 41(多了)/ 39(少了)→ 覆盖存疑 +1、不建单、写了一条 `D04:<网络>` 观测;
   - ③ 低于最小额留痕单计入应有余额(留痕 1 USDC、实读 1 → 一致);
   - ④ `MISMATCH` 的归集不扣(扣了就会判错)→ 一致;
   - ⑤ 缓冲：读取前 5 分钟才入账的一笔不计入应有 → 按「缓冲外」判;
   - ⑥ 冻结：桩返回「已拉黑」→ `token_frozen` 严重单，快照金额正确;再跑一轮 → 复现不重复;国库地址被拉黑 → 同样建单;
   - ⑦ 没有冻结接口的代币 → 不查、记「不适用」;
   - ⑧ 取余额失败 → 该地址核不了、不建单、不当 0;预算用尽 → 覆盖率 < 100% 且结论「核不了(覆盖 N%)」;
   - ⑨ 从没入过账的充值地址不读(桩里给它余额，断言没被查询、没进计数);
   - ⑩ 跨租户隔离;⑪ 不动钱(分录、余额、订单、归集记录前后不变);⑫ 熔断 100 / 101 两侧。
6. **主网只读实测**(冻结接口):每个有冻结接口的代币，对一个公开已知被拉黑的地址与一个正常地址各调一次(只读 `eth_call` / `triggerconstantcontract`),结果写进 `冻结接口实测.md`;找不到公开已知的被拉黑地址就只测正常地址，并写明「拉黑返回值未实测」。

### 明确不做

- 不改偿付的判定与展示(冻结资产单列是 T13);不改 `networkSpec.ts`;不读从没入过账的充值地址;不算国库地址的应有余额(D02 逐笔核)。
- 不做页面(地址余额页签归 T9)。
- 不自动把冻结地址从归集 / 出款里剔除(那是动钱的行为，要另立卡、要 PO 定)。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t8d/`:原始日志 `.log`(gitignore,L-187)、入库的 `证伪摘要.md`、`冻结接口实测.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:D04 筛哪些地址、应有余额口径、10 分钟缓冲、冻结检查与交给 T13 的交接 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 加密对账加 D04 与冻结检查 |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 / 隔离 → flows + rules | ✅ | flows 同上;rules 不改 |
| 页面 / 玩家侧 / 发放规则 | ❌ | |
| 新 env / 定时任务 / 运维动作 → `handover-deployment.md` | 视情况 | 新定时任务随既有 worker 跑;若新增 env(如请求预算)必须回写 |
| `docs/deployment-config.md`(生成物) | 视情况 | 新增 env 走 `deploymentConfig.ts` 登记后重生成 |
| CHANGELOG | ✅ 一条 | |

### 取证(本地 master,2026-09-27,指挥官核过)

```
src/lib/fundedAddresses.ts:1-30          fundedDepositTargets:「真收到过钱的地址 × 网络」唯一取数点
src/lib/solvency.ts:48-70                BalanceFetcher / defaultBalanceFetcher(EVM eth_call balanceOf 取最新块;TRON triggerconstantcontract)
src/lib/sweepByChainSpec.ts:10-19        偿付那一轮的地址级明细只存美分(精度不够 D04 用)
src/lib/deposits.ts:661-684              低于最小额留痕单(FAILED + metadata.skipped = below_min)
src/lib/networkSpec.ts:80-167            代币清单(TRON USDT / USDD · ETH USDT / USDC / DAI · ARB USDC)
src/lib/reconExceptionSpec.ts            KIND_REGISTRY token_frozen(D04,严重，不可自愈)
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;先比对用例名再解释数字差(D-510 ③)。

### 先证明测量工具是对的

- E2E 第一步：只造 ① 那一个一致地址 → 断言一致 1、覆盖存疑 0、建单 0;再只把实读改大 1 个原始单位 → 断言恰好覆盖存疑 1。
- 冻结两侧(拉黑 / 未拉黑)都断言;断言必须承重(L-190)。

### 行为

- 第 2 节 E2E ①–⑫ 全绿;偿付 E2E(`solvency` 相关脚本，自己 grep 全)与 T8a 的 E2E 重跑全绿。
- 调用方枚举(L-181):`BalanceFetcher` / `defaultBalanceFetcher` / `fundedDepositTargets` 的全部既有调用方行为不变。

### 证伪(至少 4 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 应有余额不扣归集 → ① 红;
- 把 `MISMATCH` 归集也扣 → ④ 红;
- 取余额失败当 0 → ⑧ 红;
- 冻结判定返回值取反 → ⑥ 红;
- (去掉租户条件那类若做，先查共享库，有别的租户数据就用一次性库并删库回查,L-189)

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;夹具删净并回查为 0;不借用现成租户;不写无 `tenantId` 的全局单例表(L-170)。

## 5. 文件触碰面

**写**:`src/lib/cryptoBalanceScreen.ts`(新)· `src/lib/cryptoBalanceScreenSpec.ts`(新)· `src/lib/solvency.ts`(只给 `BalanceFetcher` 加可选块号参数)· `src/lib/reconRuleRegistry.ts` · T8a 的熔断维度登记表文件 · `src/lib/scheduler.ts` 及守卫要求的登记文件(`jobAreas.ts` / `cronDegraded*.ts` 等)· `scripts/e2e-crypto-recon-d04.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · 必要时 `src/lib/deploymentConfig.ts` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/handover-deployment.md`(视情况)· `docs/deployment-config.md`(视情况)· `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t8d/`

**不碰**:`src/lib/cryptoRecon.ts` · `src/lib/cryptoReconSpec.ts`(T8b / T8c 在改)· `src/lib/chainEvidence*.ts` · `src/lib/fundedAddresses.ts` · `src/lib/sweepByChain*.ts` · `src/lib/networkSpec.ts` · `src/lib/deposits.ts` · `src/lib/withdrawals.ts` · `src/lib/payout*.ts` · `src/lib/ledger*.ts` · `src/app/` 全部 · `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/flows.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的 worktree 做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;单个 `-m`(或 `-F <文件>`);git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185)。
- `node_modules` / `.env` 软链主树，绝不提交。
- **共享库**:调 sweep 必须传 `onlyTenantIds`(L-189);夹具只在自己的租户里。
- **主网只读调用**只许 `eth_call` / `triggerconstantcontract` 这类只读接口，不许任何写链操作;节点地址用配置里的公开节点，不用任何私钥。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;shell 是 zsh。
- 金额一律 BigInt 最小单位;差错体系不写分录。
- **与其它卡的先后**(指挥官排，执行者不用管):本卡改 `scheduler.ts` 与登记表，与 T8b / T8c 的共用登记文件(`dbScriptScopes.ts` · `test-rewards.mjs` · `reconRuleRegistry.ts`)有交集，按 D-515 判据不与它们并行。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份);第一步先 `ls verify/t8d/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(试行 v2,D-534)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>` —— 上下文压缩会把它冲掉,试行第一轮 5 张里 2 张因此答成了别的清单。
第 ② 段按 ①–⑦ 题号原样作答,每条三行:**跑了什么**(命令原文)· **输出**(原样贴,可截断,不许改写)· **结论**。
只有结论、没有命令和输出的一条按「没做」算;「不适用」要写理由。
**回报里任何一个数字(条数 / EXIT / 证伪红几条)后面括号写它来自哪份日志**;找不到文件的数字不许写。

① 并发与重试:把本单的并发 / 重试场景**连跑两遍**,贴两次末行;写出保证「只生效一次」的那一行代码(文件:行号)。
② 取数与轮转:贴 `git diff <派单提交>..HEAD -U0 -- src | grep -nE 'take:|limit|cursor|budget|orderBy'`,
   逐条写:没轮到的行下一轮从哪接上;有没有一条测试让预算不够、并断言下一轮取到了不同的行(贴测试名)。
③ 测试是不是真测:列出本单测试里的**每个桩**:它读哪几个入参 · 承重的是哪个 · 喂**错误的承重入参**必须查不到的那条断言(贴测试名)。
   测试有没有替被测代码做它该做的事(改库、撤销、手工重放步骤)—— 有就列出并给理由。
④ 谁看得到:未登录 / 无权限 / 别的租户三种请求各一条断言(贴测试名)。
   涉及密钥的单:key 原文不许出现在提交、日志、留档、回报,**以及你自己调试时打印出来的任何输出**;要标识只用哈希前 8 位。
⑤ 一份口径:同一个数 / 判定有没有两处各算一次;有,写哪一份是唯一来源(文件:行号)。
⑥ 调用方全过:贴 `git diff <派单提交>..HEAD -U0 -- src | grep -E '^[-+].*export'`;对每个被改的导出函数贴 `grep -rn "<函数名>(" src scripts`,
   填表:调用方 · **行为变没变**(变了一句话说怎么变)· 跑了哪个测试 / E2E · 日志文件名。**行为变了的调用方在回报第 ① 段点名。**
⑦ 物证齐、只有该入库的入库:原样贴三条命令的输出 ——
   ls -1 <verify 目录>
   for f in <verify 目录>/*.log; do echo "$(tail -1 "$f")  $f"; done
   git diff --name-only <派单提交>..HEAD | grep -cE '\.log$'
   第二条每行开头都得是 `EXIT=`;第三条必须是 `0`(日志不入库,不许 `git add -f`);回报里提到的每份日志都要在第一条里找得到。
