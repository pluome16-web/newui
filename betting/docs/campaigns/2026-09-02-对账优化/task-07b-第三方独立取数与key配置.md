# T7b · 第三方独立取数(TronScan · Etherscan 多链)+ 资金托管页 key 配置 —— 配了第三方 key 的链，对账用的链上事实改由第三方浏览器提供，不再只是「同一节点再查一遍」

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526;原 D-430 的 Sonnet 5 已作废)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:§2.2.1 独立供应商与同源兜底对照表(第 280–290 行，**第 289 行：资金托管页加两项 key、没填读平台环境变量、都没有回落同源、页面显示「本租户 key / 共用平台 key / 同源」三态**)· §2.2.2 必扫集与轮转(第 295–297 行)· TRON 第 305 行 · Ethereum 第 318 行 · Arbitrum One 第 329 行;
> - 台账 D-485(同源先、第三方另起 T7b)· D-486(T7 拆卡、`sourceKey` 拼法)· D-494 ⑦(清单外代币归 T7b)· D-512(交付前自查，见 §8)· **D-522**(PO key 已到手;key 归属与派单顺序)· **D-523**(本卡口径)。
>
> 前置:T7a / T7e 已合(同源取数、能力声明、取数禁 import 守卫可用)。
>
> 流程档 **C**(对外对接 + 密钥落库 + 后台页 + 调度)· 验证档 **T3**。**分两段，段间停下回报，等指挥官回「继续」**:
> - **第①段 · TRON**:key 存取与解析(两项都做存取，但页面只放 TronScan 输入框)+ TronScan 取数 + 选源与回落 + 三态显示 + 主网只读实测;
> - **第②段 · EVM**:Etherscan 输入框上页面 + Etherscan 多链取数(Ethereum / Arbitrum)+ 主网只读实测。
>
> 分段理由：配置入口与读它的代码必须同批交付(假配置面禁令)—— Etherscan 输入框要等第②段的取数代码一起上。执行者在每段回报第一句声明档位，可推翻。

## 1. 背景与口径

今天三条链的对账事实都来自「同源」:用我们自己的链节点重新取一遍，虽然代码、游标、地址筛选都和扫链程序分开，但节点是同一个 —— 节点漏块、或者错币 / 清单外代币根本没被识别，同源核对查不出来。第三方浏览器是真正独立的第二个数据源。

**D-523 口径(指挥官代定，PO 可推翻)**:

1. **key 的来源与优先级**:本租户 key(资金托管页填)> 平台环境变量 > 都没有则回落同源。
   - 环境变量名:**`TRONSCAN_API_KEY`**(第①段登记)· **`ETHERSCAN_API_KEY`**(第②段登记)。登记三处同批：`.env.example` · `src/lib/deploymentConfig.ts`(`owner: 'platform'`、`secret: true`、`required: false`,照 `TRONGRID_API_KEY` 那一行)· 过 `test/deploymentConfig.test.ts`。
   - 租户 key 存 `Tenant.config.custody` 子树(`tronScanApiKey` / `etherscanApiKey`),**只用 `secretBox.encryptSecret` 加密**,读用 `decryptOrNull` 惯例(解不开 = 没配，不抛)—— 照 `custody.ts:433-439` 的 `tronApiKey` 先例。
   - 解析函数放 `custody.ts`,返回 `{ key, origin: 'tenant' | 'platform' } | null`,**全仓只有这一份**;取数层与页面都读它。
2. **选源与回落**(每个 租户 × 网络 × 窗口 一轮):
   - 能解析出 key 且该网络能力声明为「第三方已实现」→ 用第三方;否则同源(现状不变)。
   - 用第三方但本轮失败(HTTP 错 / 限频 / 翻页未完)→ **本轮回落同源重取**,`ReconRun.sourceKind` 如实写 `SAME_SOURCE`,并在 `<网络>:THIRD_PARTY` 的来源健康表记一次失败(原因写清)。不许静默：页面能看到「配置了第三方、最近一轮实际用的是同源」。
   - `sourceKey` = `<网络>:THIRD_PARTY`(与 `data-model.md` 既有拼法一致);`ReconRun.sourceKind` / `ReconObservation.sourceKind` 用已有枚举值 `THIRD_PARTY`,**不改表结构**。
3. **两个来源写出来的观测必须长得一样(承重)**:`ReconObservation` 以 `(租户, 维度, factKey, contentHash)` 去重，而 `contentHash` 是对 `raw` 整体取哈希。同一笔转账，第三方写的 `raw` 若与同源形状不同，会被当成「这笔事实的内容变了」,T8c 的复核 / 重组判定会全部误报;D01 的解析也读 `raw` 里的字段。所以:
   - 第三方适配器把对方返回**逐字段映射成同源取数写入的那个形状**(TRON = 同源写入的 TronGrid trc20 条目形状;EVM = `chainEvidenceEvm.ts` 写入的形状),`factKey` 拼法也一致;
   - **写代码前先列「字段对照表」**(同源 `raw` 的每个字段 → 第三方哪个字段、单位 / 大小写 / 进制怎么换),入库到 `verify/t7b/字段对照表.md`;
   - **有字段第三方给不出、或给不出同样的值 → 停下报告指挥官，不许自己编、不许改同源的形状**(改同源形状会让已存的观测全部「内容变了」);
   - 验收的核心断言：同一笔转账，桩分别以同源和第三方返回，写出来的观测是**同一行**(contentHash 相同)。
4. **清单外代币(错币，D-494 ⑦)**:第三方按地址查全部代币转账;`networkSpec.ts` 清单外的代币转账也写观测，维度相同，`raw` 在同源形状之外加 `{ outsideTokenList: true }`(清单内的不加这个键 —— 不影响第 3 条的哈希一致)。**本卡只取数、不判定**,判定和建单归后续卡;`flows-recon.md` 写明谁来读它。
5. **「取全了」与确认数**:沿用同源判据(`windowVerdict`、覆盖 N%)。EVM 另加窗口终点确认数 ≥ Ethereum 12 / Arbitrum 20(与 T7e 同)。Etherscan 单次查询有结果条数上限(以对方现行文档为准)→ 撞上限时按块区间对半切，切到单块仍撞 → 核不了，不许截断当「取全了」。
6. **限频与预算**:第三方**不共用**扫链的 TRON 节流闸(独立性，PRD §2.2.1);每个 key 一个进程内间隔闸 + 每轮请求预算(常量),数值按对方现行文档的限频定，**把文档原文出处写进回报**(PRD 写的是「开发前实测」)。预算用尽 → 覆盖 N%,下一轮从未扫的接着(起点轮转)。
7. **密钥不外泄(承重)**:Etherscan 的 key 放在查询参数里 —— 任何写库的错误原因(来源健康表的说明、`ReconRun` 备注)、`console` 输出、E2E 日志里**不许出现 key 原文**(记 URL 前先去掉 `apikey` 参数)。TronScan 的 key 走请求头。页面**只写不读**:只显示「已配置 / 未配置」,不回显任何字符;审计只记 `{ set: true/false }`(照 `setTronApiKey` 先例)。
8. **能力声明**:`reconChannelCapability.ts` 给每条链加一个「第三方取数是否已实现」字段;`evidenceReady` 的语义保持「这条链能进取数定时任务」(同源或第三方有一个实现即可)。测试网:TronScan 与 Etherscan 是否支持 NILE / Arbitrum Sepolia 以对方文档为准 —— 支持就实现，不支持就声明未实现并写明出处。
9. **页面三态**(资金托管页，照 `.claude/rules/admin-design.md`):key 输入框放在 RPC 节点那一组旁边;每条链显示两行事实 ——「第三方 key:本租户 / 共用平台 / 未配置(同源)」和「最近一轮实际数据源：第三方 / 同源(第三方失败，原因……)/ 还没跑过」。后者读该网络取数维度最近一条 `ReconRun.sourceKind` 与来源健康表，不另存一份。
10. **不碰 `cryptoRecon.ts`**:它在 D01 建单时把 `ReconRun.sourceKind` 写死成 `SAME_SOURCE`(第 221 行),改成透传取数层的实际来源归 **T8c**(T8b 此刻正在改这个文件)。本卡在回报里写一句「已知口子：D01 那一行的来源仍写同源，T8c 修」。

## 2. 范围 + 明确不做

### 第①段 · 做(TRON)

1. `custody.ts`:两项 key 的存取 + 解析函数(第 1 条);`custodyView()` 给页面的只读视图加 `tronScanApiKeySet` / `etherscanApiKeySet` 与解析来源。
2. `/api/admin/custody` 加 `setTronScanApiKey` 动作(`settings.manage`、`tenantOnly`、审计只记 set;空串 = 清除)。**第①段不加 Etherscan 的动作**。
3. 资金托管页:TronScan 输入框 + 三态显示(第 9 条)。
4. 新文件 `src/lib/chainEvidenceTronScan.ts`(命名以 `chainEvidence` 开头 → 被取数禁 import 守卫自动纳入):按地址 × 窗口拉转账(收付两向、翻到底),映射成同源形状(第 3 条),清单外代币加标记(第 4 条)。
5. `chainEvidence.ts` 的单窗口函数加选源与回落(第 2 条);同源分支行为逐字不变。
6. 能力声明 TRON / NILE 两行加第三方字段;`TRONSCAN_API_KEY` 三处登记。
7. **E2E** `scripts/e2e-chain-evidence-thirdparty.ts`(本地 TronScan 桩，照 `e2e-chain-evidence-tron.ts` 的「先起桩、设 env、再动态 import」顺序;NILE;夹具租户):
   - ① **测量工具**:同一笔转账，同源桩与第三方桩各返回一次 → 观测表只有 1 行、contentHash 相同;再只把第三方桩那笔金额改 1 → 恰好多 1 行;
   - ② 本租户 key > 平台 env > 同源:三种配置各跑一轮，断言 `ReconRun.sourceKind` 与桩收到的请求(哪个桩被打、用的是哪个 key 的**哈希**,不打印原文);
   - ③ 第三方翻页第二页 500 → 本轮回落同源，`sourceKind = SAME_SOURCE`,来源健康表记失败、原因可读;
   - ④ 预算用尽 → 覆盖 < 100%,下一轮起点轮转(两轮请求的地址集合不重叠);
   - ⑤ 清单外代币 → 写观测且带标记;清单内的不带;
   - ⑥ **key 不外泄**:让桩返回错误，断言来源健康表的说明、`ReconRun` 所有文本字段、脚本捕获的 `console` 输出里都不含 key 原文;
   - ⑦ 页面接口：只写不读(GET 视图里没有 key 原文、只有布尔);无 `settings.manage` → 403;租户 B 改不了租户 A;审计只有 `set`;
   - ⑧ 跨租户：租户 A 的 key 不会被租户 B 的取数用到;
   - ⑨ 不动钱：分录、余额、订单前后不变。
8. **主网只读实测(TRON)**:新脚本 `scripts/probe-thirdparty-evidence.ts`(只读，不写任何库):取一个本机 `betting` 库里真实入过账的 TRON 充值地址(只读查询)或国库地址，选一个有转账的 UTC 日，分别用同源和 TronScan 取一遍，输出两边条数、`factKey` 差集、同一 `factKey` 的 contentHash 是否一致。key 从 `.env` 读(PO 已填),**日志只写 key 是否存在，不写值**。结果写进 `verify/t7b/主网实测.md`。两边不一致时如实写，不许为了一致去改映射之外的东西;差异原因判断不了就停下报告。

### 第②段 · 做(EVM)

1. `/api/admin/custody` 加 `setEtherscanApiKey`;资金托管页加 Etherscan 输入框;`ETHERSCAN_API_KEY` 三处登记。
2. 新文件 `src/lib/chainEvidenceEtherscan.ts`:多链接口(`chainid` 区分 Ethereum / Arbitrum One / 测试网若支持),按地址查代币转账，翻到底，撞条数上限按块对半切(第 5 条),映射成 `chainEvidenceEvm.ts` 的同源形状。
3. `chainEvidenceEvm.ts` 的单窗口函数加选源与回落(同第①段);同源分支逐字不变。
4. E2E 补 EVM 段(同 ①–⑨,另加：撞条数上限对半切、确认数不足 → 核不了、`chainid` 与网络对应正确)。
5. 主网只读实测(Ethereum 与 Arbitrum One 各一个地址、各一天)。

### 明确不做

- 不做错币 / 不明来款的判定与建单(第 4 条只取数)。
- 不改 `cryptoRecon.ts`(第 10 条)· 不改同源取数的形状与行为 · 不改表结构。
- 不做平台级 key 配置页(平台 key 只走 env)。

## 3. 交付物与取证

- 每段一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t7b/`:原始日志 `.log`(gitignore,L-187,每份末行 `EXIT=<n>`)· 入库 `字段对照表.md`(两段各补)· `证伪摘要.md` · `主网实测.md` · `live-verify.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:选源与回落、两源同形状的约束、清单外代币观测由谁读、`cryptoRecon` 来源一行的已知口子 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 加密对账数据源：同源 → 可配第三方 |
| 三方接入 → `docs/integrations.md` | ✅ | TronScan / Etherscan 两节：接入缝、限频出处、坑(key 在查询参数里)|
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;rules 不改 |
| 新 env → `handover-deployment.md` | ✅ | 两个 env 的用途与「不配会怎样」(回落同源，不报错);`deploymentConfig.ts` 登记 |
| 后台页 → 实机 | ✅ | 见第 4 节 |
| CHANGELOG | ✅ 每段一条 | |

### 取证(本地 master,2026-09-27,只读探查 + 指挥官核过)

```
src/lib/custody.ts:17-57 / :99-129 / :159-161 / :303-344 / :433-439   CustodyConfig · decryptOrNull · tenantRpcUrl · custodyView · tronApiKey 加密先例
src/app/api/admin/custody/route.ts:65,101 / :228-232                  settings.manage tenantOnly · setTronApiKey(审计只记 set)
src/app/admin/config/CustodyForm.tsx:387-428                           RPC 节点组 · TronGrid key 输入框(只显示「已配置」)
src/lib/secretBox.ts                                                   全仓唯一加密出口(CUSTODY_ENC_KEY)
src/lib/chainEvidence.ts:142 / :147 / :155 / :221-227                  单窗口函数 · sourceKeyOf · sourceKind 写死 SAME_SOURCE · raw = TronGrid 条目原样
src/lib/chainEvidenceEvm.ts:131                                        EVM 单窗口函数
src/lib/chainEvidenceSpec.ts:21-23                                     sourceKey = <网络>:SAME_SOURCE
src/lib/reconEvidence.ts:66-80                                         recordObservation 以 (租户, 维度, factKey, contentHash) 去重，哈希取 raw 整体
src/lib/reconChannelCapability.ts:24-78                                EvidenceImplStatus 只有 SAME_SOURCE / NOT_IMPLEMENTED · evidenceReady
src/lib/cryptoRecon.ts:221                                             D01 的 ReconRun.sourceKind 写死 SAME_SOURCE(本卡不改，T8c 修)
src/lib/deploymentConfig.ts:140 · .env.example:126                     TRONGRID_API_KEY 登记先例
test/reconExceptionImportGuard.test.ts:147-169                         chainEvidence*.ts 自动纳入扫描面
scripts/e2e-chain-evidence-tron.ts:1-30                                本地桩先例(先起桩、设 env、再动态 import)
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释(D-510 ③)。

### 先证明测量工具是对的

- E2E ①:两源同一笔转账 → 观测 1 行;第三方那笔金额改 1 → 恰好 2 行。断言承重，不许写死 `true`(L-190)。

### 行为

- 第 2 节各段 E2E 条目全绿;`e2e-chain-evidence-tron.ts` / `e2e-chain-evidence-evm.ts`(同源)与 `e2e-crypto-recon-d01.ts` 重跑全绿(证明同源分支与 D01 读观测不受影响)。
- 调用方枚举(L-181):两个单窗口函数的全部调用方(取数定时任务 · 熔断重跑 `reconCircuitBreakActions.ts`)行为不变或只多「选源」;`custodyView()` 的全部读者不受新字段影响。

### 证伪(每段至少 3 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 映射里漏掉一个字段(或大小写不一致)→ ① 的「同一行」红;
- 回落分支去掉(第三方失败直接返回)→ ③ 红;
- 记错误原因时不去掉 `apikey` → ⑥ 红(第②段必做;第①段对 TronScan 请求头做同类证伪：把 key 拼进错误原因 → ⑥ 红);
- 优先级写反(平台 env 优先于本租户)→ ② 红;
- 去掉租户条件那类若做，先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查(L-189)。

### 实机(每段，后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`),夹具租户;
- 在 1350 / 1440 / 1920 px 看资金托管页 RPC 节点组：输入框、保存、清除、「已配置 / 未配置」、三态两行文字都对;不折成竖排;零控制台报错;
- 新增内容前后，该组表单行的实测列宽(标签列 / 输入列)· 页面 `scroll.x` 与 `scrollWidth` / `clientWidth` · 行高逐一量一遍(JS 量测，附数字),证明没把现有表单挤变形;
- 写进 `live-verify.md`。

### 收尾

- 每段:`npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;夹具删净并回查为 0;不借用现成租户;不写无 `tenantId` 的全局单例表(L-170)。

## 5. 文件触碰面

**写**:`src/lib/custody.ts` · `src/app/api/admin/custody/route.ts` · `src/app/admin/config/CustodyForm.tsx` · `src/lib/chainEvidence.ts` · `src/lib/chainEvidenceEvm.ts` · `src/lib/chainEvidenceTronScan.ts`(新)· `src/lib/chainEvidenceEtherscan.ts`(新)· 必要时 `src/lib/chainEvidenceSpec.ts` / `chainEvidenceShared.ts` · `src/lib/reconChannelCapability.ts` · `src/lib/deploymentConfig.ts` · `.env.example` · `src/lib/auditActionLabels.ts`(新审计动作)· `scripts/e2e-chain-evidence-thirdparty.ts`(新)· `scripts/probe-thirdparty-evidence.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · 新增或扩展的 `test/*.test.ts` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/handover-deployment.md` · `docs/deployment-config.md`(生成物，按生成器)· `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t7b/`

**不碰**:`src/lib/cryptoRecon*.ts` · `src/lib/reconCircuitBreak*.ts` · `src/lib/reconException*.ts` · `src/integrations/chainWatcher.ts` · `src/lib/deposits.ts` · `src/lib/withdrawals.ts` · `src/lib/ledger*.ts` · `src/lib/sgpay*.ts` · `src/lib/secretBox*.ts`(只调用)· `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/flows.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的 worktree 做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185)。
- `node_modules` / `.env` 软链主树，绝不提交。**key 原文不许出现在任何提交、日志、回报、截图里**;要证明「用的是哪个 key」时只写哈希前 8 位。
- **共享库**:调 sweep 必须传 `onlyTenantIds`(L-189);夹具只在自己的租户里。**主网只做只读查询**,不写 `betting`,不写任何库。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份);第一步先 `ls verify/t7b/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(PO 2026-09-27 试行,D-512)

交付前自查(逐条写结论：命令 + 输出，或「不适用 + 理由」,放进回报第 ② 段):
① 并发与重试：同一窗口两个进程同时取数，会不会写出两份不同来源的观测?同一笔转账两源各写一次，是不是只有一行?
② 取数与轮转：预算用尽时下一轮从哪开始?撞条数上限的对半切会不会漏块(区间两端开闭)?
③ 测试是不是真测：「同一行」断言读的是观测表真实行数与 contentHash,不是测试自己算的哈希。
④ 谁看得到：key 原文在 GET 视图、审计、日志、错误原因里都不出现;别的租户看不到、改不了。
⑤ 一份口径：key 解析只有 `custody.ts` 一份函数;页面「最近一轮实际数据源」读的是 `ReconRun` / 来源健康表，不另存。
⑥ 调用方全过：两个单窗口函数与 `custodyView()` 的全部调用方 / 读者都跑过了。
⑦ 物证齐：回报前真的 `ls verify/t7b/`,把列表原样贴进回报。
