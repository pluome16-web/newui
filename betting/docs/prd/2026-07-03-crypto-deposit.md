# PRD · 加密货币充值(自托管 HD · 每租户独立托管 · USDT)

> 本 PRD 覆盖"链上 USDT 充值到账"的完整需求。链上出款/提现打币、资金归集(sweep)、平台计费结算为**独立需求**,不在本 PRD。

## 元信息
- 编号/日期:2026-07-03 / crypto-deposit
- 提出人 / 负责人:平台业主 / 研发
- 状态:已实现(2026-07-03;充值到账链路 + 托管配置 + 运维口全部落地,E2E 全绿。归集/出款/计费为独立后续需求)
- 关联模块(见 `modules.md`):5 充值(Deposits)、4 钱包与账本、1 多租户、14 系统配置、11 风控

---

## 1. 背景与问题
当前加密充值是**桩**:地址是 sha256 假地址(`mockAddress`),没有链上监听,到账靠 mock/测试路由手动触发。要把它换成**真实链上充值**:玩家把 USDT 打到自己的专属地址,系统探测到账后自动为其加值。

平台是**多租户白标**,已确认走**每租户独立托管(方案 T)**:每个租户自持私钥,只把**收款公钥(xpub)**交给平台;平台仅用它派生地址、监听、记账,**私钥永不上平台**。

## 2. 目标与非目标

### 目标(可衡量)
- 支持 **Tron / Ethereum / Arbitrum 主网(USDT)+ Arbitrum Sepolia 测试网(USDC,仅验证)**;入账 token-agnostic。
- 每个玩家获得 **2 个确定性派生地址**:1 个 EVM(通吃 Ethereum+Arbitrum+Arb Sepolia)、1 个 Tron。
- 玩家向专属地址转 USDT,达确认数后**自动入账**(折 USD 分记入该租户账本),端到端零人工。
- **零私钥**:平台只持 xpub;到账入账全程不接触任何私钥。
- 每租户上线前完成**地址校验握手**,杜绝 xpub 配错导致资金灭失。
- 幂等:同一笔链上转账绝不重复入账。

### 非目标(明确不做)
- ❌ 资金归集(sweep 叶子→金库)—— 需私钥,随出款期做。
- ❌ 链上出款 / 提现打币 —— 独立需求。
- ❌ 平台计费/结算/预付账户 —— 独立需求(方案 T 收款机制)。
- ❌ 主网 USDC 及其它代币、其它公链 —— 生产只 USDT / 上述四网(Arb Sepolia 用测试 USDC 仅为流程验证)。
- ❌ 价格预言机 —— 稳定币按 $1 记,不引入。
- ❌ KYC / 地理封锁 —— 沿用现有桩,不在本期。
- ❌ 租户自建节点/RPC —— 监听由平台统一运维。

## 3. 功能与规则

### 3.1 支持矩阵
每条链的 token 做成可配置的 `{符号, 合约, 小数}`,入账逻辑 **token-agnostic**(6 位稳定币按 $1,不区分 USDT/USDC)。

| 网络(enum) | 地址家族 | 代币 | 合约(env 可配) | 小数 | 默认确认数 |
|---|---|---|---|---|---|
| `TRON` | TRON | USDT (TRC20) | `TOKEN_CONTRACT_TRON` | 6 | 19 |
| `ETHEREUM` | EVM | USDT (ERC20) | `TOKEN_CONTRACT_ETH` | 6 | 12 |
| `ARBITRUM` | EVM | USDT | `TOKEN_CONTRACT_ARB` | 6 | 20 |
| `ARBITRUM_SEPOLIA` | EVM | **USDC(测试)** | `TOKEN_CONTRACT_ARBSEPOLIA` | 6 | 3 |

- **生产链只做 USDT**;`ARBITRUM_SEPOLIA` 用 **Circle 官方测试 USDC** 仅供端到端验证(Arb Sepolia 无官方 Tether;USDC 与 USDT 同为 6 位稳定币,流程完全同构)。
  - 合约:`0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d`;水龙头:`faucet.circle.com`。
- 🔴 **测试网价值隔离(硬红线)**:测试网(Arb Sepolia)**仅非生产环境可启用**,生产构建里硬禁用。否则任何人领免费测试 USDC 即可刷出真实余额 = 无限印钞。每个 `network` 标 `isTestnet`,生产 watcher 拒绝载入 testnet 网络。
- **EVM 家族一址三链**:同一个 `0x` 地址在三条 EVM 链共用,靠三条 RPC 分别监听。
- 玩家端**按链显示真实币种符号**(Arb Sepolia 显示 USDC,其余显示 USDT),避免转错币。
- 将来主网加 USDC 只是多配一行 token,不动代码。

### 3.2 地址体系(确定性派生)
- 每租户提供 **2 个 xpub**:`EVM xpub`、`TRON xpub`(仅公钥)。
- 派生路径:EVM `m/44'/60'/0'/0/{index}`、Tron `m/44'/195'/0'/0/{index}`;`index` 为**该租户内**单调递增序号。
- 每个 `(tenant, user, family)` 唯一地址,固定可复用、可续充。地址↔归属存 `DepositAddress`。
- 🔴 **index 原子分配**:并发首取地址不得撞号(否则两人共用一地址、资金混同)。用 DB 序列/`updateMany` 抢占原子自增,并以 `(family, address)` 唯一约束兜底。
- **地址驱动模型**:加密充值不再"下单填金额"。玩家动作 = **取本人地址**(`getOrCreateDepositAddress`);`DepositOrder` 由 watcher 按**实际收到金额**创建。`requestedAmount` 语义从"意图金额"→"链上实收金额";现有 amount-based `createDepositOrder` 对加密弃用(法币不变)。

### 3.3 租户托管配置 + 地址校验握手(方案 T 强制)
- 租户在后台「系统配置 · 加密托管」Tab 填:EVM xpub、TRON xpub、启用哪些链、(路径默认可改)。
- **上线前握手**:平台用 xpub 派生 `index=0` 地址回显 → 租户在自己钱包确认该地址属己(或用该地址签 challenge,平台验签)→ 校验通过该家族方可"上线可充值",否则锁定。
- xpub **加密存储**,前端只回显派生地址,不回显 xpub 明文。

### 3.4 到账入账规则
- 监听:平台统一 watcher,按 network 轮询,过滤"USDT 合约 `Transfer` 事件 && 收款方 ∈ 我方派生地址"。
- 确认:达该网确认数才入账;未达标记 `CONFIRMING`(同 `externalId` 键更新,不重复建单)。
- 金额口径:`usdCents = 链上最小单位 × 100 / 10^tokenDecimals`(**从 token 配置读 decimals,不写死 6**),**纯 BigInt**,稳定币≈$1 不折算预言机。
- 记账(复用现有账本缝,不改逻辑):该租户内 `EXTERNAL −usdCents` / `USER +usdCents`,`type=DEPOSIT`。
- **幂等**:先以 `externalId = ${txHash}:${logIndex}` 唯一插入订单再记账,撞 `@@unique([channel, externalId])` 直接跳过 —— 防重扫/多实例/重启重复入账。
- 入账后 best-effort 触发:首充赠金 `applyDepositBonus`、推广里程碑 `applyReferralMilestones`、充值风控 `evaluateDepositRisk`、**站内信通知玩家"充值到账"**(现有模块)。
- 最小到账(dust)阈值:低于阈值(如 1 USDT)只记录不入账,避免 gas 灰尘账。
- 🔴 **reorg 策略**:确认数为主要防线;若已入账 tx 被深度重组掉,走人工冲正(复用 `reverseDeposit`)。Arbitrum 可对大额分级(等 L1 终局再入账)。

### 3.5 角色视角
- **玩家**:充值弹窗选链 → 看到专属地址 + 二维码 + 最低到账 + 所需确认数 + "务必用对应链转 USDT"警告;充值记录看到 `CONFIRMING → CREDITED`。
- **租户运营**:配置托管 xpub/启用链、完成地址校验握手;查看本租户充值订单、到账/确认状态(沿用 `admin/deposits`)。
- **平台**:运维统一 watcher/RPC、跨租户监管充值(`adminScope`,只读监管)。

### 3.6 交互要点
- 玩家端遵从 `.claude/rules/frontend-aurora.md`(定稿时文件名为 `frontend-nova.md`):金额 `font-mono`、设计令牌、弹窗走 `ui/Modal`;二维码组件需内联(玩家端无 antd)。
- 租户后台托管配置遵从 antd + 现有「系统配置」Tab 框架。
- **充提不对称提示**:本期可**真实链上充值**,但链上出款/提现打币未上(独立需求)。提现仍走现有审核+账本扣减,玩家端须明示"提现处理中/暂人工",防挤兑客诉。

### 3.7 运维与异常口(必备)
- **Admin 手工补记**:后台凭 `txHash`(+可选 `logIndex`)幂等补入账,兜底漏块/watcher 宕机期到账/异常金额;走同一 `creditCryptoTransfer` 与 `externalId` 幂等。
- **Watcher 健康监控**:心跳 + 游标滞后/RPC 失败告警;watcher 幂等,可安全重启续扫,避免充值静默停摆。
- **租户归集清单(只读)**:导出本租户 `(index → 地址 → 当前余额)`,供租户用自有私钥归集 —— 方案 T 下自托管者据此找钱,平台不签名。

### A. 租户托管配置 + 地址校验握手
```mermaid
flowchart TD
  T[租户运营] -->|填 EVM/TRON xpub + 选链| C[系统配置·加密托管]
  C --> V{校验和/格式合法?}
  V -- 否 --> E1[拒绝并提示]
  V -- 是 --> D[平台用 xpub 派生 index=0 地址回显]
  D --> H[租户在自有钱包确认该地址属己 / 签 challenge]
  H --> K{验签或确认通过?}
  K -- 否 --> E2[家族锁定·不可充值]
  K -- 是 --> ON[该家族标记『上线可充值』]
  ON --> W[纳入平台 watcher 监听范围]
```

### B. 玩家充值(地址驱动)
```mermaid
flowchart TD
  P[玩家] -->|选链 TRON/ETH/ARB| A1[请求充值地址]
  A1 --> A2{该家族已上线?}
  A2 -- 否 --> X[提示该链暂不可用]
  A2 -- 是 --> A3[getOrCreateDepositAddress: 用『本租户 xpub』派生]
  A3 --> A4[返回地址 + 二维码 + 确认数 + 转错链警告]
  A4 --> P2[玩家用对应链转 USDT 到该地址]
  P2 --> CHAIN[(链上)]
```

### C. Watcher 探测 → 入账
```mermaid
flowchart TD
  WK[平台 Watcher · 按 network 轮询] --> SC[读游标 ChainCursor.lastScannedBlock]
  SC --> SCAN[拉区块 · 过滤 USDT Transfer 到我方地址]
  SCAN --> M{收款地址命中 DepositAddress?}
  M -- 否 --> SKIP[忽略]
  M -- 是 --> CF{确认数达标?}
  CF -- 否 --> MARK[订单置 CONFIRMING]
  CF -- 是 --> IDEM{externalId=txHash:logIndex 已入账?}
  IDEM -- 是 --> SKIP2[幂等跳过]
  IDEM -- 否 --> CREDIT[creditCryptoTransfer: 反查 tenant+user]
  CREDIT --> LEDGER[postJournal: EXTERNAL- / USER+ 该租户 · USD分]
  LEDGER --> SIDE[best-effort 首充赠金/推广/充值风控]
  SIDE --> CUR[推进 ChainCursor 游标]
  MARK --> CUR
```

## 4. 验收标准(可勾选)
- [ ] 正常路径:玩家选链拿到本租户 xpub 派生的正确地址;向其转 USDT,达确认数后余额按 `×100/10^6` 精确加值,充值记录 `CONFIRMING→CREDITED`。
- [ ] 一址三链:同一 EVM 地址在 Ethereum / Arbitrum / Arb Sepolia 收到的 USDT 都能被各自 RPC 探测并入账。
- [ ] 幂等:同一 `txHash:logIndex` 重复扫描/重启 watcher 不重复入账。
- [ ] 校验握手:未通过握手的家族无法生成充值地址、不纳入监听;xpub 格式非法被拒。
- [ ] 边界/异常:低于 dust 阈值不入账;未达确认数只置 `CONFIRMING`;未启用链不返回地址;Arb Sepolia 合约未配则锁定。
- [ ] 隔离:A 租户玩家地址由 A 的 xpub 派生;到账只记入 A 租户账本;跨租户不可见/不可串。
- [ ] 资金:每笔入账 `EXTERNAL+USER` 借贷相抵(和为 0);金额纯 BigInt,无浮点;USDT 按 $1。
- [ ] 权限:托管配置仅 `settings.manage`;充值监管按 `deposits.view` + `adminScope`。

## 5. 影响模块 / 改动点(对照 `change-map.md`)
- [ ] 数据模型 `prisma/schema.prisma` → generate + **双库 db push**:
  - 新增 `enum DepositNetwork { TRON ETHEREUM ARBITRUM ARBITRUM_SEPOLIA }`
  - `DepositOrder` 加 `network DepositNetwork?`、`tokenContract String?`、`receivedBaseUnits BigInt?`、`logIndex Int?`
  - `DepositAddress` 键改为 `(tenantId, userId, family)`,加 `family`(EVM/TRON)、`derivationIndex Int`
  - 新增 `ChainCursor { network 主键, lastScannedBlock BigInt, updatedAt }`
  - 新增租户托管:`tenant.config.custody`(xpub 加密/启用链/握手状态)或独立 `TenantCustodyKey` 表 + 每租户派生序号计数器
- [ ] 服务 `src/lib/`:
  - 新 `hdWallet.ts`(xpub 派生地址,依赖 `ethers` / `tronweb`)
  - 新 `custody.ts`(租户 xpub 读写/加密/握手校验/家族上线状态)
  - `deposits.ts` 加 `creditCryptoTransfer(...)`;`getOrCreateDepositAddress` 改用本租户 xpub 派生
  - `rates.ts` USDT 保持 =1(不改)
- [ ] 三方适配 `src/integrations/`:新 `chainWatcher.ts`(EVM via Alchemy、Tron via TronGrid;适配器 + `.env` 切换;mock 保留供测试)
- [ ] Worker:可后台运行的扫链进程(`npm run watch:chain`),游标断点续扫 + **心跳/滞后告警**;**生产禁载 testnet 网络**
- [ ] 接口 `src/app/api/`:`/api/wallet/deposit` 改为按链返回本租户派生地址;`/api/admin/tenant` 增托管配置读写 + 握手校验端点;`/api/admin/deposits/manual-credit`(凭 txHash 幂等补记);租户归集清单只读导出端点
- [ ] 后台 UI:`admin/config` 新增「加密托管」Tab(xpub 配置 + 启用链 + 派生地址回显 + 握手);`admin/deposits` 加手工补记 + watcher 状态 + 归集清单导出
- [ ] 连带:入账后触发**站内信到账通知**(`notifications`);充提不对称的玩家端提示
- [ ] 玩家 UI:充值弹窗改为**选链** → 地址 + 内联二维码 + 确认数 + 转错链警告
- [ ] 权限 `permissions.ts`:托管配置归 `settings.manage`(无新 key);无新菜单(并入系统配置)
- [ ] 连带项:`DEPOSIT_CURRENCIES` 语义(币种→网络+币种)、zod 枚举同步、`applyDepositBonus`/`applyReferralMilestones`/`evaluateDepositRisk` 复用不改
- [ ] 依赖:新增 `ethers`、`tronweb`
- [ ] RPC:**每租户可在后台自配 RPC URL**(加密存 `custody.rpc`,provider 无关;链上监听走该租户配额),留空回退平台 env。平台默认 env:`RPC_URL_{ETH,ARB,ARBSEPOLIA}`(兼容 `ALCHEMY_URL_*`/`INFURA_URL_*`)、`TRONGRID_URL`/`TRONGRID_API_KEY`。watcher 按 (租户×链) 用各自 RPC 扫描,游标 `ChainCursor(@@id[tenantId,network])`。
- [ ] 其它环境变量:`TOKEN_CONTRACT_{TRON,ETH,ARB,ARBSEPOLIA}`(每网 token 符号/合约/小数)、`CONFIRMATIONS_*`、`WATCH_TICK_SECRET`、`CUSTODY_ENC_KEY`、dust 阈值(xpub/RPC 存库加密,不入 env)。租户 xpub 用 `npm run gen:xpub` 离线生成
- [ ] 文档:`product-architecture.md` 状态、`integrations.md`(桩→真实)、`flows.md`(充值链路)、`data-model.md`、`modules.md`、`features.gen.py`、`CHANGELOG.md`

## 6. 数据 / 隐私 / 合规
- **私钥永不上平台**;平台只存 xpub(公钥)。xpub 虽不可花费,但泄露暴露该租户全部地址(隐私)→ **加密存储**,前端不回显明文。
- 密钥/合约地址等只放 `.env` 或加密库字段,不入代码/种子/提交(红线)。
- 租户数据严格 `tenantId` 隔离;地址派生源=本租户 xpub,到账只记本租户。
- KYC / 地理封锁沿用现有桩,本期不强化;充值风控 `evaluateDepositRisk` 复用。

## 7. 风险与回滚
- 🔴 **测试网印钞**:生产启用 testnet → 领免费测试币刷真实余额 → 生产硬禁 testnet 网络(`isTestnet` 门禁)。
- **最高风险:xpub 配错/租户无对应私钥 → 玩家充值币灭失、平台背锅** → 用"派生地址回显 + 租户签名/确认握手"强制关卡 + 未握手不可充值。
- **充提不对称**:能真充不能真提 → 玩家端明示提现暂人工/处理中,防挤兑客诉;必要时临时限提额。
- **转错链/转错币**:玩家用未启用链或非 USDT 转账 → 无法入账 → 前端强警告 + 地址页标注链与币种;客服可凭 txHash 人工核。
- **重扫/重启重复入账** → `externalId` 幂等兜底。
- **RPC 故障/漏块** → 游标续扫 + 确认数缓冲;watcher 幂等可安全重跑。
- 回滚:schema 为增量加字段/表(可逆);watcher 可停;未启用真实 env 时回落 mock,不影响其它模块。

## 8. 测试要点
- 单测(`npm test`):`hdWallet` 派生地址向量(已知 xpub→已知地址)、`usdCents = baseUnits×100/10^tokenDecimals` 精度、confirmations 边界、index 原子分配防撞号。
- `betting_test` E2E:
  - 模拟 USDT `Transfer` 事件 → `creditCryptoTransfer` → 校验 `EXTERNAL/USER` 借贷相抵、余额正确。
  - 幂等:同 `txHash:logIndex` 二次调用不重复加值。
  - 隔离:A 租户地址到账不进 B 租户;B 无法读 A 充值订单。
  - 握手:未通过家族拒发地址;非法 xpub 被拒。
  - 未达确认数只置 `CONFIRMING`;dust 不入账。
- 端到端真实验证:**Arbitrum Sepolia 测试网**领 Circle 测试 USDC(`faucet.circle.com`)跑通到账入账,再放主网。
- 🔴 回归:生产构建下 testnet 网络被拒载入(印钞门禁)。

## 9. 后续/可选优化(不阻塞本期)
- xpub 轮换策略(失窃/换钱包:新派生纪元,老地址仍监听)。
- 握手 challenge 加 nonce + 过期防重放;xpub 币种/前缀类型校验。
- HD gap-limit 说明(确保租户钱包能扫到跳号地址)。
- 加密对账报表:账本 `EXTERNAL` 累计 vs 链上实收,查偏差。
- Arbitrum 大额分级确认(等 L1 终局);RPC 配额/轮询批量/限流。
- 充值二维码用 EIP-681 URI(可选)。
