# T7e · 链上独立取数：Ethereum / Arbitrum One 同源取数(按日窗对应的区块区间枚举 Transfer 日志，落库存证，不建单、不入账)

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md`:
>   - §2.0.4「取全了」判据;
>   - §2.2.1 独立性边界(第 106 行：不得 import 扫链、不得读 `ChainCursor` / `watchUntil`);
>   - §2.2.2 地址集与覆盖(第 295 行，已按 D-489 勘误);
>   - §2.2.4 Ethereum · §2.2.5 Arbitrum One(量级承重，两种切法先各实测一次再定);
> - 台账 D-485(T7 先同源)· D-486(T7 拆法、存证维度按链记、`sourceKey` 拼法)· D-489 / D-491 / D-493(T7a 定稿的必扫集与测试要求)· **D-494**(本卡口径)。
>
> 前置:T7a 已合本地 master(`src/lib/chainEvidence.ts` · `chainEvidenceSpec.ts` · `reconChannelCapability.ts` 可用)。
>
> 流程档 **C**(取数模块 + 抽出出款探针里的公共函数 + 真实主网实测)· 验证档 **T3**。**本卡不改表结构**,一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

T7a 已经为 TRON 建好链上独立取数:
- 每小时按租户日窗从头枚举;
- 必扫集 = 国库地址 ∪ 有过入账订单的地址，其余地址 7 天轮转;
- 「取全了」要同时满足「节点追上窗口终点 + 缓冲」和「每个地址都翻到末页」;
- 结果落 `ReconObservation`(维度 `CHAIN:<网络>`),一轮一行 `ReconRun`,数据源健康记 `<网络>:SAME_SOURCE`。

本卡把同一套做到两条 EVM 链上。EVM 与 TRON 有三处根本不同:
1. **没有「按地址查转账」的接口**:要用 `eth_getLogs` 按区块区间查 Transfer 事件，地址放进 topic 过滤(收:`topic2`,付:`topic1`),每组 ≤ 200 个地址。
2. **日窗要先换算成区块区间**:按区块时间戳二分。仓库里已有现成实现 `payoutProbe.ts` 的 `firstBlockAtOrAfter`,但 `payout*.ts` 在取数层的禁止 import 名单里(T7a 守卫)。
3. **Arbitrum One 每天约 34.56 万块，是 Ethereum 的 48 倍**。PRD 要求两种切法各实测一次再定:
   - ① 段大小自适应，带地址 topic 过滤;
   - ② 按 USDC 合约全量拉 Transfer、本地按地址集过滤(调用次数与地址数无关)。

**D-494 代定(PO 可推翻)**:
1. **公共函数抽出来，不复制**:
   - 把 `firstBlockAtOrAfter` 挪到新的中立文件 `src/lib/evmBlockTime.ts`(无 `server-only` 依赖以外的出款 / 扫链引用);
   - `payoutProbe.ts` 改为从那里 import,**行为逐字不变**;
   - 取数层也从那里 import。
   - 这是本卡唯一碰出款执行层文件的地方，只改 import 与删掉原函数体。
2. **`factKey = 交易哈希:logIndex`**。EVM 日志天然有 `logIndex`,不存在 T7a 那种退化键。
3. **确认数**:窗口终点对应的区块必须已有足够确认(Ethereum 12、Arbitrum 20,读 `networkSpec.ts`),否则「核不了(节点未追上)」。「取全了」在 T7a 判据之外再加这一条。
4. **切片**:默认 2,000 块一段(独立常量),节点报错(区间过大 / 结果过多)就对半切，切到 1 块仍报错 → 该窗口「核不了」并写明原因。
5. **Arbitrum 切法由实测定**:
   - 两种都实现成可切换的策略，用真实主网公开节点各跑一次同一个历史日窗;
   - 把调用次数、耗时、有没有撞限都写进 `实测记录.md`;
   - 选定一种作为默认，另一种保留为可选策略，**不删**(PRD 要求留对比)。
   - 选择理由写进回报，指挥官裁定。
6. **限频**:EVM 同源没有现成的节流闸(扫链也没有)。本卡给取数层设每轮请求预算(独立常量),用完即停，没扫到的计入覆盖率缺口。**不新建节流闸**,写进接受的风险。
7. **代币清单只从 `networkSpec.ts` 读**:Ethereum 三个(USDT、USDC、DAI)、Arbitrum 一个(USDC)。只记清单内代币的 Transfer;清单外代币(错币检测)归 T7b 的第三方模式。

## 2. 范围 + 明确不做

### 做

1. **公共函数抽出**(D-494 ①):`src/lib/evmBlockTime.ts` + `payoutProbe.ts` 改 import。守卫里新文件不在禁止名单(文件名不以 `payout` 开头)。
2. **EVM 同源取数**(扩展 `src/lib/chainEvidence.ts`,或新建同前缀文件，命名须能被 T7a 守卫的 `chainEvidence.*\.ts` 入口正则覆盖):
   - 日窗 → 区块区间(二分);
   - 地址分组 ≤ 200,收(`topic2`)付(`topic1`)两向都查;
   - 按 D-494 ④ 切片;
   - 每条日志 `recordObservation`:`dimension = CHAIN:<网络>`,`factKey = 哈希:logIndex`,`raw` 原样存那条日志;
   - `recordSourceAttempt`(`<网络>:SAME_SOURCE`);一轮结束 `recordRun`(覆盖率、「核不了」原因)。
   - 节点地址沿用 `tenantRpcUrl(tenant, network) || cfg.rpcUrl` 惯例。**只 import 读配置的函数，不 import 扫链与出款执行层。**
   - 必扫集 / 轮转 / 地址集连续性 / 「取全了」全部复用 T7a 的纯层;EVM 两条链共用 `family = EVM` 的地址表，入过账的地址按本链族的网络集合取(T7a 的 `familyOf` 做法)。
3. **Arbitrum 两种切法**(D-494 ⑤):策略可切换;真实主网实测一次;选定默认。
4. **通道能力声明**:`reconChannelCapability.ts` 里 `ETHEREUM` / `ARBITRUM` / `ARBITRUM_SEPOLIA` 改为同源已实现。定时任务因此开始跑这三条链，「未接入对账」列表相应变短 —— E2E 断言这一变化。
5. **文档**:`docs/flows-recon.md`(对账分册,2026-09-27 从 `flows.md` 拆出,D-497)「链上独立取数」一节加 EVM 小节(区块换算、切片、确认数、Arbitrum 切法与实测结论)· `docs/product-architecture.md` 一句 · `docs/modules.md`(`docs:sync`)· CHANGELOG 一条 · 全景页定时任务数**不变**(本卡不加任务)。

### 明确不做

- 不做第三方接口(Etherscan 多链)与 key 配置页(T7b)。
- 不做勾对、不建差错单、不做 T+1 / T+7 复核(T8)。
- 不做冻结 / 黑名单查询(T8 的 D04)。
- 不改扫链程序;`payoutProbe.ts` 只改 import,不改行为。
- 不新建 EVM 节流闸。
- 不改表结构。

## 3. 交付物与取证

- 至少一个提交，不 amend。
- `docs/campaigns/2026-09-02-对账优化/verify/t07e/`:
  - 原始日志 `.log`(被 gitignore,留在工作区磁盘上,L-187),**每份末行都有 `EXIT=<码>`**;
  - 入库的 `证伪摘要.md` · `实测记录.md`(两条主网链的真实日志形状、Arbitrum 两种切法的调用次数 / 耗时 / 限流情况、选定理由)· `live-verify.md`。
  - **只读调用公开节点**,不带任何 key、任何租户真实地址进日志。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不改表 |
| flows | ✅ | EVM 小节，写进分册 `docs/flows-recon.md`,**不写** `flows.md`(它离 300 KiB 线只剩约 3.9 万字节) |
| modules | ✅ | `docs:sync` |
| product-architecture | ✅ | 一句 |
| rules | ❌ | 不改资金规则 |
| handover / knowledge-base-player | ❌ | 不加运维步骤、不加任务;玩家不可见 |
| 后台页面 → 实机 | ❌ | 无页面;服务状况页任务结果看一眼 |
| CHANGELOG | ✅ | 一条 |

### 取证(本地 master `7f8a980e`,2026-09-26,指挥官核过)

```
src/lib/payoutProbe.ts:101-118            firstBlockAtOrAfter:按时间戳二分找块(未导出)
test/reconExceptionImportGuard.test.ts:58-79 / :144-155   禁止名单含 payout*.ts(*Spec.ts 除外);入口含 chainEvidence*.ts 与 reconChannelCapability.ts
src/lib/reconChannelCapability.ts:57-66   ETHEREUM / ARBITRUM / ARBITRUM_SEPOLIA 目前标「未实现」
src/integrations/chainWatcher.ts:129-182  扫链的 EVM 取法(只作对照，不许 import):getLogs + TRANSFER_TOPIC + 每 200 个地址一批
src/lib/networkSpec.ts:109-148            ETHEREUM(USDT/USDC/DAI,12 确认,12 秒)· ARBITRUM(USDC,20 确认,0.25 秒)· ARBITRUM_SEPOLIA(测试网)
scripts/e2e-deposit-scan-lag.ts:36-99     本地 JSON-RPC 桩(eth_chainId / eth_blockNumber / eth_getLogs),env 先赋值再 import networks
scripts/e2e-chain-evidence-tron.ts        T7a 的 E2E(结构与断言写法照它)
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 按 ADR-54 照跑照报。新 E2E 会让 `test/e2eCleanupGuard.test.ts` 自动多出 ④ / ⑪ 两条，照实写进算式。

### 先证明测量工具是对的

纯层逐格断言(新增的 EVM 部分):
- 二分找块：目标时间正好落在某块、落在两块之间、早于回看窗口、晚于链头，各一格;
- 切片：2,000 块默认;报错一次对半;切到 1 块仍报错 → 「核不了」;
- 地址分组：199 / 200 / 201 个地址的分组数;
- 确认数：窗口终点块确认数 = 所需 − 1(核不了)、= 所需(取全)。

### 行为(服务层 E2E,新脚本 `scripts/e2e-chain-evidence-evm.ts`,本地 JSON-RPC 桩 + `ARBITRUM_SEPOLIA`)

1. 夹具租户：充值地址若干(含入过账的、没入过账的)+ 国库地址;桩给出**收、付两向**各几笔 Transfer,**国库地址有一笔付出**→ 跑一轮 → 全部进 `ReconObservation`,`factKey = 哈希:logIndex`,`raw` 原样;`ReconRun` 覆盖率对。
2. **请求形状锁住**:桩记录每个 `eth_getLogs` 的参数，断言:
   - 收、付两种 topic 位置都查过;
   - 国库地址出现在某组 topic 里;
   - 每组地址数 ≤ 200;
   - 区块区间在窗口换算出的范围内。
3. 同一窗口再跑 → 存证不增行;内容改了再补跑 → 新写一行、旧行不动。
4. 桩对大区间报错 → 自动对半切后取全;对 1 块区间也报错 → 「核不了」并写明原因。
5. 窗口终点块确认数不够 → 「核不了(节点未追上)」。
6. 地址 `derivationIndex` 缺一个 → 「核不了(地址集不完整)」。
7. 请求预算调小 → 覆盖率 < 100%,原因带百分比。
8. 能力声明改为已实现之后，定时任务跑 EVM 网络，「未接入对账」列表里不再有它们。
9. **不经扫链**:`ChainCursor`、`ChainScanStatus`、`DepositOrder` 数量不变。
10. **不动钱**:分录数、余额不变。
11. **隔离**:租户 B 的地址不出现在 A 的存证与请求里;带 `tenantId = A` 调用不碰 B。
12. Arbitrum 两种切法在同一桩数据上产出**相同的存证集合**(切法只影响调用方式，不影响结果)。
13. `payoutProbe.ts` 行为不变：跑 `test-rewards.mjs` 里出款探针 / 出款存疑相关的 E2E,全绿。

### 实测(只读，主网公开节点)

- Ethereum、Arbitrum One 各取一个历史日窗的一小段，确认日志形状、`logIndex` 字段、节点对区间 / 结果数的限制;
- Arbitrum 两种切法各跑同一个日窗(可只取几个小时的一段，写明取了多长、怎么外推到全天)。

### 实机(轻量)

- 起自己的 dev 实例(不用 3000),让定时任务在夹具租户上跑一轮，服务状况页确认新网络出现在任务结果里、「未接入对账」列表变短。控制台零报错。
- 用完删夹具并回查为 0。**不借用现成租户**。

### 证伪(5 份，双向(L-190),末行必须是 `EXIT=1`,报错点名被拆项)

1. 只查收方向(去掉 `topic1` 那组)→ 行为 1 或 2 红;
2. 待扫名单去掉国库地址 → 行为 1 或 2 红;
3. 确认数判据拿掉 → 行为 5 或纯层那格红;
4. 对半切拿掉(报错直接判取全)→ 行为 4 红;
5. 在取数模块里 import `payoutProbe.ts` → 禁 import 守卫红。

恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。
- L-181:`firstBlockAtOrAfter`(抽出前后)的全部调用方逐个核;`test-rewards.mjs` 里名字带「扫链」「充值」「出款」「探针」「对账」「证据」的 E2E 全部实跑，原始日志存 `verify/t07e/`。

## 5. 文件触碰面

**写**:
- `src/lib/evmBlockTime.ts`(新)· `src/lib/payoutProbe.ts`(只改 import、删原函数体)
- `src/lib/chainEvidence.ts` / `chainEvidenceSpec.ts`(或同前缀新文件)· `src/lib/reconChannelCapability.ts`(三行状态)
- `test/`(新纯层测试;同步现有测试，不许放宽)
- `scripts/e2e-chain-evidence-evm.ts`(新，登记 `dbScriptScopes.ts` 与 `test-rewards.mjs`)
- `docs/flows-recon.md` · `docs/product-architecture.md` · `docs/modules.md`(`docs:sync`)· `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t07e/`

**不碰**:
- `prisma/` · `src/integrations/chainWatcher.ts` · `src/lib/networkSpec.ts` / `networks.ts` / `custody.ts`(只 import)· `src/lib/reconEvidence.ts`(只 import)· 其余出款 / 记账执行层
- `.claude/rules/` · `docs/prd/` · 本战役 `plan.md` · `docs/inventory/overview-2026-09-10.html`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD && echo OK` **单独跑，必须看到 OK**;没有 OK 且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:
  - 只 `git add` 自己动过的路径，禁 `git add -A` / `git add .`;
  - 不认识的路径不碰;
  - 验证与证伪在自己的 worktree 做;
  - 别人在途的文件一个都不许动(含 `git stash`)。
- 凡本单要写的 `docs/*.md`,开工前 `git status` 查，在途的不碰、退回指挥官。
- `git commit` 前 `git diff --cached --stat`;add + 校验 + commit 写在同一条命令里;不 amend;单个 `-m`。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185:build 留下的软链会让下一次 `next dev` 删空全机共享的 `node_modules`)。起服务一律用 `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>`,起之前和关掉之后都 `rm -rf .next`,关掉用 `pkill -f "next dev -p <端口>"`。
- `node_modules` / `.env` 没软链先补，绝不提交 `.env`。
- **C 档**:
  - 动手前 Read `.claude/rules/change-discipline.md`,回报列「这次验证把什么维度恒定住了」;
  - 动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md` · `.claude/rules/multi-tenant-isolation.md`。
- **资金红线**:取数只写存证与数据源健康，绝不 `postJournal`、绝不建 `DepositOrder`(ADR-20)。
- **共享库与跨租户任务**(L-189):
  - E2E 一律带自己夹具租户的 `tenantId` 调取数函数;
  - 实机让定时任务跑之前，先只读数一遍共享库 `betting_test` 里别的租户有没有 EVM 地址;有就只对夹具租户调用，或改用一次性库 `betting_test_<n>`(用完删库，回报写明建库、删库与删后回查)。
- **证伪双向**(L-190):每条行为断言都要确认缺陷存在时会红;不许有判定写死 `true` 的「只记结论」断言。
- **外部网络**:只对主网公开只读节点实测;E2E 一律走本地桩;任何 key、租户真实地址都不许进日志与提交。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh(变量后紧跟冒号写 `${B}`)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T3:全量重跑 + 复证 1–2 份;第 8 条逐条对本卡第 4 节)。
- 第一步先 `ls verify/t07e/`,没有原始日志直接退回(L-187)。
- Arbitrum 切法的选定由指挥官读 `实测记录.md` 后裁定。
