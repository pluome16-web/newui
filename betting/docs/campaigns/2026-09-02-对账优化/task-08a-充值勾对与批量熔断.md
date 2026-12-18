# T8a · 加密充值勾对(D01 + D20 三方闭合)与批量熔断 —— 链上观测对上我方充值单和凭证，对不上就进差错台;一轮对不上太多先停下等运营放行

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:
>   - §2.0.4「取全了」判据(第 262–266 行);
>   - §3.0.3 三方闭合(第 418–420 行)· §3.0.4 容差(链上逐笔 0);
>   - §3.1 D01 加密充值(第 432–446 行);
>   - §3.9 维度级「核不了」与**批量异常熔断**(第 481–485 行,门槛 100 张);
>   - §4.6.1 不明来款(本卡只识别、建单，四条出路归 T12)。
> - 台账 D-485(复核调度与回补并入 T8)· D-486(取数层维度按链记，判断由 T8 按地址集做)· **D-502**(T8 拆 a–d 与本卡范围)· **D-503**(谁建单谁补自愈判据)· **D-504**(PO 定熔断放行挂差错台列表页顶部)。
>
> 前置:T7a / T7e 已合本地 master(`chainEvidence.ts` · `chainEvidenceEvm.ts` · `chainEvidenceSpec.ts` · `reconEvidence.ts` 可用)。
>
> 流程档 **C**(新增 schema 模型 + 资金对账判定 + 后台页)· 验证档 **T3**。**本卡分三段，每段一个提交，段间停下回报指挥官**:
> - **第①段 · 表结构**:只加熔断记录表，不写业务代码。**落库由指挥官做**(betting 与 betting_test 两库),你不许跑 `db push` / `generate`。
> - **第②段 · 判定与建单**:D01 + D20 勾对、建单、熔断闸(超门槛就停、不建单、告警)、调度接线。
> - **第③段 · 运营入口与自愈**:差错台列表页顶部熔断横幅 +「放行 / 重跑」两个动作 + D01 自愈判据 + 实机。
>
> **第②段合入后、第③段合入前，本地 master 上熔断了没有按钮可按** —— 指挥官保证②③同一次推远端，你不用管。执行者在每段回报第一句声明档位，可推翻。

## 1. 背景

T7a / T7e 已经把 TRON、Ethereum、Arbitrum 的链上转账按租户日窗取回来存成观测(`ReconObservation`,维度 `CHAIN:<网络>`,`factKey = 交易哈希:logIndex`),每窗口一行 `ReconRun` 写明「取全了」还是「核不了」。但**取回来之后没有任何人拿它去比**:
- 链上到了钱、我方没有充值单(玩家充了没入账);
- 我方有已入账的单、链上找不到(人工入账填了编造的哈希);
- 单子入账了、凭证缺或金额不等(账本少记 / 多记);
- 外部直接转进国库 / 出款地址的钱(不明来款);

这些今天都没人发现。`KIND_REGISTRY`(`reconExceptionSpec.ts:32`)里 D01 / D20 的细类早已登记好，只差判定与建单。

另一个风险:一次节点抖动可能让一整天的观测都「对不上」,不设闸的话一轮能建出几千张单，把真正那一张埋掉。PRD §3.9 要求:单维度单轮新增超过 100 张 → 暂停建单、这一轮结论改「核不了(疑似数据源批量异常)」、发严重告警，运营确认后「放行」或「重跑」。

**D-502 / D-504 代定口径(PO 可推翻)**:
1. **判定只读落库数据**:只读 `ReconObservation`(本租户、`CHAIN:<网络>`、本窗口)与我方表，本卡**不发起新的取数**。唯一例外是第 5 条的按哈希点查。取数层那一行 `ReconRun` 是「核不了」时，本窗口 D01 直接判「核不了」、继承原因、**一张单都不建**。
2. **维度 = `D01`,每 (租户, 网络, 窗口) 一轮**。结论写 `ReconRun`:`dimension = 'D01:<网络>'`(与取数层 `CHAIN:<网络>` 同一拼法思路;要是你查到有更好的既有惯例，按惯例并在回报里说明)。四个数(一致 / 不一致 / 核不了 / 待判)+ 覆盖率照写。**只追加**,当前结论 = 最新一行(D-473)。
3. **对象分类按地址集**(D-486):
   - 转入**充值地址**的观测 → 走 D01 逐笔对单;
   - 转入**国库 / 出款地址**(`custody.ts:577` `treasuryAddressSet`)、且不对应任何归集记录(`SweepRecord`)的外部转入 → **不明来款**(`unidentified_inflow`,严重度按金额走 `severityOfKind`);
   - 充值地址 / 国库地址的**转出** → 本卡不判，留给 T8b(D02 / D03 反向),不计入 D01 的四个数。
4. **键与比对**(PRD §3.1):
   - 键 `(network, lower(txHash), logIndex)` ↔ 充值单 `externalId = txHash:logIndex`(`deposits.ts:654`);
   - 人工入账的单(没有 logIndex)退化键 `(network, txHash, 地址, 金额)`,**唯一命中才算**,多命中 → 不一致(`field_diff`,快照里写明「退化键多命中」);
   - 比：地址 · 代币 · `receivedBaseUnits`(原始单位，容差 0)· 凭证金额;
   - 「低于最小额留痕」单(`deposits.ts:661-684`)算一致。
5. **我方集合与日界缓冲**:我方集合 = 本网络 CRYPTO 充值单中 `createdAt ∈ [窗口起点, 窗口终点 + 2 小时)`(战役口径 ③:逐笔类日界缓冲 2 小时);链上侧用本窗口观测。两侧各自没配上的项:
   - **链上有、我方无**(`ours_missing`,严重):先查缓冲带外有没有这笔的单(前一窗口创建的);还没有才建单。**灰尘例外**:折合不足 1 美分的忽略，不建单、不计不一致(计数单列「已忽略灰尘 N 笔」写进 `ReconRun.unresolvableReason` 以外的地方 —— 若 `ReconRun` 没有合适字段，写进本轮的运行结果返回值与日志，**不加列**)。
   - **我方有、链上无**(`theirs_missing`,严重):订单 `createdAt` 在窗口内、本窗口观测里没有 → **先按哈希点查一次**(TRON `gettransactioninfobyid` / EVM `eth_getTransactionReceipt`,节点地址沿用取数层惯例)。点查到且相等 → 一致(说明那笔落在相邻窗口);点查不到或不等 → 建单;点查失败 → 这一笔计「核不了」,不建单。
   - **待判**:订单仍是 `CONFIRMING` → 计待判，不建单。
6. **三方闭合 · D20**:每张 `CREDITED` 的链上充值单必须有对应凭证(`JournalEntry` `type = DEPOSIT`,幂等键 `deposit:chain:<channel>:<externalId>`,见 `deposits.ts:750-753`)。缺凭证或凭证金额与订单入账额不等 → `ledger_link_missing`(维度 D20,严重)。**查找凭证只按幂等键 / reference 精确查，不许按金额 + 时间模糊找。**快照里写明断在哪一环(外部↔单据 / 单据↔凭证)。
7. **dedupeKey**:`D01:<细类>:<网络>:<txHash>:<logIndex>`;人工入账单用 `D01:<细类>:order:<订单 id>`;D20 用 `D20:ledger_link_missing:order:<订单 id>`;不明来款 `D01:unidentified_inflow:<网络>:<txHash>:<logIndex>`。全部走 `openOrRecur`(`reconExceptions.ts:145`),下一轮仍在 = 复现，不重复建。
8. **同源模式检测不到的两种不明来款**:错币(清单外代币转入充值地址)与错链(EVM 地址在本链不收该币)—— 同源取数只拉清单内代币，观测里根本没有它们。**本卡不做，在代码注释与回报里写明「归 T7b 第三方模式」**,不许假装覆盖了。
9. **批量熔断**(PRD §3.9):
   - 门槛 **100**,写死在纯层常量，注释写「上线后按实测改」;
   - 判定口径:本轮**准备新建**的差错单张数(`openOrRecur` 会判为「复现」的不算)> 100 → 熔断;
   - 熔断时：一张都不建、本轮 `ReconRun` 结论改「核不了(疑似数据源批量异常,候选 N 张)」、写一行熔断记录(第①段的表)、发严重告警(复用 T14 通知持有「对账管理」权限运营的那条路，以及既有运维告警 `opsAlert.fireAlert`,两条都要);
   - 同一 (租户, 维度, 窗口) 已有未处理的熔断记录时，后续轮次不再重复告警、不再重复写记录，结论继续是「核不了(疑似批量异常，待运营处理)」;
   - **熔断判定只在纯层做一次**,IO 层照结论执行，不许各判一遍。
10. **运营的两个动作**(第③段;PO D-504 定挂差错台列表页顶部):
    - **放行**:确认是真差异 → 该窗口下一轮不看门槛、逐笔建单(只对这一条熔断记录生效，下一个窗口照样受门槛管);
    - **重跑**:确认是数据源问题 → 对该窗口重新取数(调取数层单窗口函数，`trigger: 'MANUAL'`,绕过取数层「已有 `ReconRun` 就跳过」的幂等短路)后重新判定;重跑后仍超门槛 → 再次熔断(新记录);
    - 两个动作都要：权限 `recon.manage` · 本租户作用域 · 写审计 · 记录谁、何时、选了哪个;
    - **不走复核闸**:放行只是允许系统逐笔建单，不关单、不动钱。

## 2. 范围 + 明确不做

### 第①段 · 做(只加表)

在 `prisma/schema.prisma` 新增熔断记录表(命名可调，调了在回报里说理由):

```prisma
model ReconCircuitBreak {
  id          String @id @default(cuid())
  tenantId    String
  dimension   String            // 如 'D01:TRON'
  windowDate  String            // YYYY-MM-DD,租户日界
  trigger     ReconRunTrigger   // 哪一类轮次触发的熔断
  candidateCount Int            // 本轮准备新建的张数
  threshold   Int               // 触发时的门槛(常量改了也能看出当时按多少判)
  status      ReconCircuitBreakStatus @default(OPEN)
  decidedBy   String?           // Operator.id
  decidedAt   DateTime?
  createdAt   DateTime @default(now())
  tenant      Tenant   @relation(fields: [tenantId], references: [id], onDelete: Cascade)
  @@index([tenantId, status])
  @@index([tenantId, dimension, windowDate])
}

enum ReconCircuitBreakStatus {
  OPEN       // 等运营处理
  RELEASED   // 运营放行:下一轮逐笔建单
  RERUN      // 运营选择重跑
}
```

- 「同一 (租户, 维度, 窗口) 同时只能有一条 OPEN」在应用层保证(同 `ReconBackfillJob` 先例);**不加唯一约束**(重跑后可能再次熔断，要留历史)。
- `src/lib/reporting.ts` 登记新表归属(`test/capture.test.ts` 会逼)。
- `Tenant` 模型补反向关系字段。
- `docs/data-model.md` 用 `npm run docs:sync` 重生成 AUTO 块，手写部分补一段说明;`prisma/CLAUDE.md` 若有表清单一并补。

### 第①段 · 明确不做

- 不跑 `prisma db push` / `prisma generate` / `npm run build`(L-185);typecheck 用不到新类型，所以第①段 typecheck 照常能绿。
- 不写任何读写这张表的代码。

### 第②段 · 做(判定与建单)

1. **纯层** `src/lib/cryptoReconSpec.ts`(无 IO,不带 `server-only`):
   - 观测分类(充值地址转入 / 国库转入 / 转出 / 其余);
   - 逐笔对单(主键 + 人工入账退化键 + 唯一命中);
   - 灰尘判定(1 美分，按代币精度从 `networkSpec.ts` 读);
   - D20 判定;
   - 本轮结论四数 + 覆盖率;
   - 熔断判定(门槛常量 + 「已有 OPEN 记录」「已 RELEASED」两个输入)。
2. **IO 层** `src/lib/cryptoRecon.ts`:
   - `runD01ForTenantNetwork(tenant, network, windowDate, opts)`:读观测与我方单 → 点查 → 调纯层 → 按结论建单 / 写熔断记录 / 写 `ReconRun`;
   - `runCryptoReconSweep(now, { onlyTenantIds })`:逐租户逐网络，只处理「取数层该窗口已有 `ReconRun`」的窗口。幂等:该 (租户, `D01:<网络>`, 窗口) 已有 `SCHEDULED` 的 `ReconRun` 就跳过。失败按 `failureNoter` 惯例留痕(照 `runChainEvidenceSweep`)。`onlyTenantIds` **只给 E2E 用**(L-189)。
3. **规则登记表**:`reconRuleRegistry.ts` 登记 `D01`(匹配键优先级、比较字段、容差 0、候选窗口 = 日界缓冲 2 小时、可自愈细类)。D01 的缓冲时长**只从这里读**,纯层不另写常量。
4. **调度**:`scheduler.ts` 新任务 `crypto-recon-d01`,每小时，跑 `runCryptoReconSweep`。任务要进 `jobAreas` / `cronDegraded` 等既有登记(守卫会逼，照做)。
5. **告警**:熔断时两条告警(见第 1 节第 9 条);告警文案写明租户、网络、窗口、候选张数、去哪处理(差错台)。
6. **新 E2E** `scripts/e2e-crypto-recon-d01.ts`(`betting_test`、夹具租户、TRON 与一条 EVM 网络各至少一组;观测直接用 `recordObservation` 造，点查用本地桩):
   - ① 一致:观测 ↔ 订单 ↔ 凭证三方对上 → 计一致、不建单;
   - ② 链上有我方无 → `ours_missing` 严重单;灰尘(< 1 美分)→ 不建单、计入已忽略;
   - ③ 我方有链上无:点查桩返回「存在且相等」→ 一致;返回「不存在」→ `theirs_missing`;点查失败 → 计核不了、不建单;
   - ④ 字段不等(金额差 1 个原始单位)→ `amount_diff`;退化键多命中 → `field_diff`;
   - ⑤ D20:删掉凭证 → `ledger_link_missing`;凭证金额改 1 → 同上;
   - ⑥ 国库地址收到非归集的外部转入 → `unidentified_inflow`;同一笔是归集(有 `SweepRecord`)→ 不建单;
   - ⑦ 订单 `CONFIRMING` → 计待判;
   - ⑧ 取数层该窗口是「核不了」→ D01 核不了、继承原因、零建单;
   - ⑨ 再跑一轮不重复建单(`seenCount` 递增、张数不变);
   - ⑩ **熔断**:造 101 条「链上有我方无」→ 零建单、结论「核不了(疑似批量异常,候选 101 张)」、一条 OPEN 熔断记录、两条告警各一次;再跑一轮 → 不再告警、不再写记录;**造 100 条 → 不熔断、建 100 张**(门槛边界两侧都要断);
   - ⑪ 跨租户:租户 B 的观测与订单不影响租户 A 的结论与建单;
   - ⑫ 不动钱：全程分录数、余额前后不变。
7. **守卫**:差错体系不许 import 记账函数与入账执行层(PRD §4.7,既有守卫)—— 新文件要落在它的扫描面内。你用 grep 核一遍，写进回报;没落进去就扩扫描面，并证明**两个方向**:拆掉扩面必红、构造反例必红。

### 第②段 · 明确不做

- 不做 D02 / D03 反向、D04 余额、T+1 / T+7 复核、重组、历史回补(T8b–d)。
- 不做错币 / 错链检测(归 T7b,见第 1 节第 8 条)。
- 不做不明来款的处置出路(T12)。
- 不做放行 / 重跑入口与自愈判据(第③段)。
- 不改取数层的判定与写入(只 import 它的读函数与单窗口取数函数)。

### 第③段 · 做(运营入口与自愈)

1. **接口**:`/api/admin/reconciliation/circuit-breaks`(GET 列本租户 OPEN 记录;POST `{id, action: 'release' | 'rerun'}`)。`recon.manage` · 租户作用域只信会话 · 审计 · 同一条记录只能处理一次(并发点两次 → 第二次明确拒绝，不是静默成功)。
2. **差错台列表页顶部横幅**(`src/app/admin/reconciliation/exceptions/`):有 OPEN 记录时显示一条(多条就列多行):「<网络> <窗口日期> 这一轮准备新建 N 张差错单，超过 100 张的门槛，已暂停建单」+ 两个按钮「确认是真差异，放行」「数据源有问题，重跑」,各带二次确认。没有 OPEN 记录时横幅不出现。照 `.claude/rules/admin-design.md`。
3. **放行的执行**:下一轮 `runD01ForTenantNetwork` 看到该窗口有 RELEASED 记录 → 不看门槛逐笔建单(只对该窗口生效);**立即触发一次**该窗口的判定(不等下一个整点),失败则留给下一轮，页面提示「已放行，下一轮建单」。
4. **重跑的执行**:按第 1 节第 10 条。
5. **D01 自愈判据**(D-503;`reconExceptionSelfHealSpec.ts` 的 `SELF_HEAL_RESOLVER_KINDS` 加键):
   - D01 `ours_missing`:后来出现了对应订单且三方闭合 → 自愈关单;
   - D01 `theirs_missing`:后来按哈希点查到且相等 → 自愈关单;
   - D01 `status_diff`:本卡要是建了这一类才做，没建就不做并在回报里说明;
   - **D03 的 `theirs_missing` 必须继续被 `NEVER_SELF_HEAL_DIMENSIONS` 排除** —— 加判据时按维度过滤，不许整个细类放开。
6. **E2E 补段**(接着 `e2e-crypto-recon-d01.ts` 或另起 `e2e-crypto-recon-circuit.ts`,走 HTTP):放行 → 下一次判定逐笔建 101 张;重跑(桩改成正常数据)→ 不再熔断;无权限操作员 → 403;租户 B 的操作员看不到、也处理不了租户 A 的记录;同一条点两次 → 第二次拒绝;自愈三条各一正一反;D03 `theirs_missing` 不被自愈。

### 第③段 · 明确不做

- 不做 T9 加密对账页，不做历史回补手动入口(PO D-504:随 T9)。
- 放行 / 重跑不走复核闸。

## 3. 交付物与取证

- 三段各一个提交，不 amend;段间停下回报指挥官，**等指挥官回「继续」再做下一段**。
- `docs/campaigns/2026-09-02-对账优化/verify/t8a/`:
  - 原始日志 `.log`(gitignore,留在工作区磁盘上,L-187),每份末行 `EXIT=<n>`;
  - 入库的 `证伪摘要.md`(②③段)、`live-verify.md`(③段)。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` → `data-model.md` · `architecture.md` · `prisma/CLAUDE.md` | ✅ ① | 新模型 + 枚举;AUTO 块用 `docs:sync` |
| 新增 / 改业务流程 → flows | ✅ ②③ | **写 `docs/flows-recon.md`**(D-497,不写 `flows.md`):D01 勾对链路、三方闭合、熔断与放行 / 重跑 |
| 新增模块 / 新文件落点 → `modules.md` | ✅ ②③ | AUTO 块 `docs:sync`,手写说明补一句 |
| 功能状态 → `product-architecture.md` | ✅ ②③ | 「对账差错台」条目的建单来源加 D01 / D20(08a),「还没接入」里去掉加密勾对中 D01 那部分;熔断横幅一句 |
| 改了「加功能要动哪几层」→ `change-map.md` | ❌ | 不改约定 |
| 充提 / 账本 / 隔离逻辑(`src/lib/*`)→ flows + rules | ✅ ② | flows 同上;`.claude/rules/*` 不改(不新增规则) |
| 玩家端设计 token | ❌ | 不碰玩家端 |
| 命令 / 部署 → `operations.md` | ❌ | |
| 新 npm 脚本 / 常驻进程 / 运维动作 / env → `handover-deployment.md` | 视情况 | 新定时任务随既有 worker 跑，不是新常驻进程;**若新增 env 或人必须记得做的一步，必须回写**并说明 |
| 新增后台页面 → 实机 | ✅ ③ | 见第 4 节 |
| 发放规则 / 玩家可见口径 | ❌ | |
| 玩家侧规则 → `knowledge-base-player.md` | ❌ | 对账不改玩家侧口径 |
| CHANGELOG | ✅ 每段一条 | 合入后指挥官跑切片 |

### 取证(本地 master `8e76a7b8`,2026-09-27,指挥官核过)

```
src/lib/chainEvidenceSpec.ts:16         dimensionOf → 'CHAIN:<网络>';注释「判断由 T8 按地址集做」
src/lib/chainEvidence.ts:223-226        TRON 观测 factKey = 哈希:event_index(无 event_index 时退化键)
src/lib/chainEvidenceEvm.ts:271-273     EVM 观测 factKey = 哈希:logIndex
src/lib/chainEvidence.ts:302            runChainEvidenceSweep(onlyTenantIds 只给 E2E)
src/lib/reconExceptionSpec.ts:32-66     KIND_REGISTRY:ours_missing / theirs_missing / amount_diff / field_diff / status_diff / ledger_link_missing / unidentified_inflow(AMOUNT_BASED)
src/lib/reconExceptionSelfHealSpec.ts:31-36   NEVER_SELF_HEAL_DIMENSIONS(theirs_missing: D03)· SELF_HEAL_RESOLVER_KINDS 只有 awaiting_credit
src/lib/reconExceptions.ts:145          openOrRecur
src/lib/reconRuleRegistry.ts:47         只登记了 D08
src/lib/deposits.ts:654 / :661-684 / :750-753   externalId = txHash:logIndex · 低于最小额留痕 · 凭证幂等键 deposit:chain:<channel>:<externalId>
src/lib/custody.ts:577                  treasuryAddressSet
prisma/schema.prisma:2073 / :2548 / :2648 / :2689   SweepRecord · ReconRun · ReconBackfillJob(应用层单任务先例)· ReconRunTrigger(含 MANUAL)
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 按 ADR-54 照跑照报。新 E2E 会让 `test/e2eCleanupGuard.test.ts` 自动多出条目，照实写进算式;数字对不上先解释数字差。

### 先证明测量工具是对的

- E2E 第一步：只造「三方全对上」的一组，断言一致数 = 组数、不一致 = 0、建单 = 0;再只删一条凭证，断言恰好多 1 张 `ledger_link_missing` —— 证明判定会动、且只动该动的那一格。
- 熔断门槛两侧(100 / 101)都有断言;不许只断「超了会停」。
- 所有 E2E 断言必须承重：结论行不许写死 `true`,不许拿「函数没抛错」当「判对了」(L-190)。

### 行为

- 第 2 节各段 E2E 条目全绿，原始日志齐。
- 调用方枚举(L-181):`openOrRecur`、`recordRun`、`latestRun`、取数层单窗口函数的既有调用方未改行为，写进回报。

### 证伪(②段至少 4 份，③段至少 2 份，每份末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- ② 拆掉 D20 查凭证 → ⑤ 红;
- ② 熔断比较改成 `>=`(差一格)→ ⑩ 的「100 张不熔断」红;
- ② 去掉观测查询的租户条件 → ⑪ 红(**先只读查 `betting_test` 里别的租户有没有观测行;有就改用一次性库 `betting_test_<任务号>`,跑完删库并回查**,L-189);
- ② 灰尘判定去掉 → ② 的灰尘断言红;
- ③ 放行接口去掉「已处理过」判断 → 点两次断言红;
- ③ 自愈判据去掉 D03 排除 → D03 不自愈断言红。

### 实机(第③段,后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`);造一条 OPEN 熔断记录;
- 在 1350 / 1440 / 1920 px 看横幅：文字不折成竖排、按钮可点、二次确认弹出;点放行后横幅消失、列表出现新单;零控制台报错;
- 横幅出现前后，差错单表格各列实测列宽 · `scroll.x` 与 `scrollWidth` / `clientWidth` · 行高逐一量一遍(JS 量测，附数字),证明横幅没把表格挤变形;
- 截图或 DOM 量测结论写进 `live-verify.md`。

### 收尾

- 每段:`npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`。
- 用完删夹具并回查为 0;不借用现成租户;不写无 `tenantId` 的全局单例表(L-170)。

## 5. 文件触碰面

**写**:
- ①:`prisma/schema.prisma` · `src/lib/reporting.ts` · `docs/data-model.md` · `docs/architecture.md` · `prisma/CLAUDE.md`(若有表清单)
- ②:`src/lib/cryptoReconSpec.ts`(新)· `src/lib/cryptoRecon.ts`(新)· `src/lib/reconRuleRegistry.ts` · `src/lib/scheduler.ts` 及其守卫要求的登记文件(`jobAreas.ts` / `cronDegraded*.ts` 等)· `scripts/e2e-crypto-recon-d01.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs`(登记常规回归)· 必要时 `test/` 里扩扫描面的守卫
- ③:`src/app/api/admin/reconciliation/circuit-breaks/`(新)· `src/app/admin/reconciliation/exceptions/`(横幅)· `src/lib/reconExceptionSelfHealSpec.ts` 与其 IO 层 · E2E 补段
- 每段:`docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t8a/`

**不碰**:`src/lib/chainEvidence*.ts`(只 import)· `src/lib/deposits.ts` · `src/lib/ledger*.ts` / `postJournal` 一族 · 出款执行层 `payout*.ts` · 扫链 `chainWatcher` 一族 · 玩家端 `src/app/` 非 admin 部分 · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/inventory/` · `docs/flows.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:
  - 只 `git add` 自己动过的路径，禁 `git add -A` / `git add .`;
  - 不认识的路径不碰;
  - 验证与证伪在自己的 worktree 做;
  - 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;单个 `-m`;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185)。第②段开始前指挥官会落库并告诉你，你那边 `node_modules` 是软链、共享 client 已是新结构。
- `node_modules` 没软链先补;E2E 需要 `.env` 就软链主树的 `.env`,**绝不提交它**。
- **共享库**:`betting_test` 的夹具只在自己的租户里;不借用现成租户;**调任何全库执行的 sweep 时必须传 `onlyTenantIds`**,不许在共享库上全库跑(L-189;T7e 违反过一次，见 D-499)。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。
- 金额一律 BigInt 最小单位;差错体系不写分录。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:全量重跑 + 复证 1–2 份);每段第一步先 `ls verify/t8a/`,没有原始日志直接退回(L-187)。
- 第①段由指挥官核 schema 后两库落库(D-457),再回「继续」。

## 8. 交付前自查(PO 2026-09-27 试行,D-512;第③段起适用)

交付前自查(逐条写结论：命令 + 输出，或「不适用 + 理由」,放进回报第 ② 段):
① 并发与重试：同一单、同一动作并发两次或重试，是不是只生效一次?靠的是什么(唯一约束 / 锁 / 幂等键)?
② 取数与轮转：分批取、带游标或排序的查询，会不会有行永远轮不到、或被跳过?
③ 测试是不是真测：断言走的是生产代码路径，不是测试自己改库、自己撤销状态;金额等关键值由服务端取，不信传参。
④ 谁看得到：新字段 / 附件 / 接口，未登录或别的租户能不能读到?
⑤ 一份口径：列表与计数、页面与接口，是不是派生自同一份条件?
⑥ 调用方全过：改了共享服务，它的所有调用方的测试 / E2E 都跑过了吗?
⑦ 物证齐：卡里要求的留档(原始日志、实机记录)都已落盘。
