# PRD · 加密货币出款(链上打币 · 自托管方案 T · EVM · M1 手动 + M2 签名服务)

> 覆盖"审核通过的提现在链上真实打币到玩家地址"。范围仅 EVM(Arbitrum / Ethereum,含 Arb Sepolia 测试);Tron 出款、资金归集 sweep、平台计费为独立后续。

## 元信息
- 编号/日期:2026-07-04 / crypto-withdrawal
- 提出人 / 负责人:平台业主 / 研发
- 状态:P1+P2 已实现(2026-07-05;EVM · M1 手动 + M2 signer 自动出款 + 确认监听,E2E 14+9 项全绿。Tron 出款 / 归集 / 白名单为后续)
- 关联模块:6 提现(Withdrawals)、4 钱包与账本、5 充值(复用 networks/custody/watcher)、11 风控、14 系统配置

---

## 0. 关联与复用(动手前先对齐,防"另起一套")
| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| 提现 `withdrawals.ts`(request/approve/reject/autoApprove/fee/limits/幂等/支付密码) | 扩展 | 冻结/手续费入 HOUSE/限额/支付密码/幂等全复用;加 network+toAddress、出款队列/状态、payout 函数 |
| 风控 `risk.ts` `riskRules`(largeWithdrawal/rapidWithdrawal)+ `evaluateWithdrawalRisk` | **复用不改** | 审核判定复用;加密上限叠加(见 §3.3.1) |
| `riskProfile`(高风险画像 + forceReviewHighRisk) | **复用不改** | 同上 |
| 账本 `ledger.postJournal` | 复用 | 扣账/退款/手续费入 HOUSE 均经 postJournal,借贷相抵 |
| 充值 `networks.ts`(EVM 网络/合约/`explorerTx`/`isNetworkAllowed`) | 复用 | 出款网络门禁 + testnet 门禁 + 浏览器链接复用 |
| 充值 `custody.ts`(per-tenant RPC + `secretBox`) | 复用+扩展 | 确认监听用租户 RPC;新增 payout secret 加密存(同套 secretBox) |
| 充值 `chainWatcher`/watch tick/`watch:chain` | 扩展 | 出款确认并入同一 tick/worker |
| `notifications.sendToTenantUsers` | 复用 | 到账/失败通知玩家 |
| 权限 `permissions.ts`(`withdrawals.review`/`settings.manage`) | 复用 | **无新权限 key** |
| 后台 `admin/withdrawals`(WithdrawalsManager)、玩家 `WalletModals` + 钱包历史 | 扩展 | 加出款队列/回填;提现选网络+地址;历史加状态/txHash |
| `Transaction` + `TransactionStatus` | 扩展 | +字段;+`PROCESSING`;+`PayoutStatus` |

## 1. 背景与问题
现状:提现是**账本级**的——玩家申请→冻结→审核→账本扣减,**没有链上真正打币**。玩家能真充但不能真提,是真金上线前最大缺口。本 PRD 补齐**链上出款执行**。

**核心约束(方案 T):** 出款要用**私钥签名**,而方案 T 下私钥在**租户**手上、不在平台。⟹ 平台管账与审核,**签名打币由租户方完成**。平台永不持私钥。

## 2. 目标与非目标

### 目标
- 审核通过的提现,把 **USDT/USDC** 从**租户金库热钱包**打到玩家填写的 **EVM 地址**,链上确认后标记完成。
- 两种执行并存:**M1 手动**(运营用自有钱包转账、回填 txHash)、**M2 签名服务**(租户跑 signer 自动签发)。共用同一出款队列与状态机。
- 复用现有提现审核链:冻结、自动放行阈值、风控 review、支付密码、手续费入 HOUSE、限额、幂等。
- 出款失败**(未广播/链上证明失败)**退回余额;已广播久未确认**转人工核对、不自动退**(防双付)。账本可对账,全程幂等防重复打币。

### 非目标(本期不做)
- ❌ Tron 出款(TRC20 能量/带宽模型不同,后续)。
- ❌ 资金归集 sweep(叶子→金库;需私钥,租户先手动用「归集清单」注资金库)。
- ❌ 平台热钱包托管出款(违背方案 T)。
- ❌ 提现地址簿 / 白名单 / 冷却(本期仅提现时填地址 + 格式校验)。
- ❌ 法币出款、更多链、gas 自动补给。

## 3. 功能与规则

### 3.1 支持范围
- 网络:`ETHEREUM`、`ARBITRUM`(+ `ARBITRUM_SEPOLIA` 供测试);token 同充值(主网 USDT、测试网 USDC),token-agnostic。
- 稳定币≈$1:出款代币数量 = 到手 USD(净额,扣手续费后);base units = `netCents × 10^(decimals-2)`,纯 BigInt。

### 3.1.1 出款可用网络门禁(镜像充值 `liveNetworks`,复用 `isNetworkAllowed`)
- `payoutNetworks(tenant)` = **租户启用出款的网络 ∩ `isNetworkAllowed`(生产屏蔽 testnet)∩ token 合约已配**。玩家提现**只显示**这些网络。
- 🔴 **生产禁 testnet 出款**:否则玩家用**真实余额**提到测试网地址,换来废币且真金余额被扣。复用充值的 testnet 门禁。
- 提现选项**仅 EVM 稳定币**(USDT/USDC);现有 `payoutCurrency` 里的 BTC/ETH 不在链上出款范围 → 从新流程选项移除(不做"能选但打不出"的误导)。
- **新旧双模式(向后兼容)**:
  - 租户**有** `payoutNetworks` → 玩家走**新链上出款流程**(选网络+地址,自动/审核后打币)。
  - 租户**无**(未配出款) → **回落现有提现流程不变**(玩家按旧方式提交,运营 `approve` 即完成、线下结算)——**不是"提现不可用"**。
  - 判据(见 §5):提现单 `network != null` 走新流程(PROCESSING+QUEUED);`network == null` 走旧流程(需人工 approve→COMPLETED)。
  - 🔴 **防静默假成功**:租户已配出款网络时,`/api/wallet/withdraw` 拒绝无 network 的提现(强制链上);且**旧流程(network=null)绝不自动放行**(`maybeAutoApproveWithdrawal` 直接返回 PENDING),必须人工审核——否则会"标完成但没打链"。老在途提现单不受影响。

### 3.2 提现地址收集(新)
- 玩家提现时**选网络 + 填目标地址**(本期只填,不做地址簿/白名单)。
- **校验**:EVM checksum 地址(`ethers.getAddress`);拒非法地址。
- 存于该提现 `Transaction`(`network` + `toAddress`)。
- 前台强提示:**务必填对应链的地址,转错链/错址不可追回**。

### 3.3 状态机(扩展现有提现)
```
PENDING(申请即冻结,已实现)
  → 审核:自动放行 / 人工通过 / 风控 review(已实现)
  → [加密 EVM 出款] PROCESSING(扣账已发生,进出款队列 payoutStatus=QUEUED)
       → SENT(txHash 已广播)        [M1 运营回填 / M2 signer 回报]
       → COMPLETED(链上达确认数 + 校验 to/token/amount)  [出款确认监听]
       → FAILED(未广播就失败 / receipt status=0 / nonce 被替换)→ 退回冻结余额
       ⚠️ 已 SENT 但久未确认 ≠ FAILED:不自动退款,转人工核对(防双付)
  → 拒绝 → CANCELLED(退回,已实现)
  → [法币/旧流程] 审核通过直接 COMPLETED(不变)
```
- **账本时点(已核对 `withdrawals.ts` 代码)**:现有机制是**申请即扣**,非"审核才扣" ——
  - `requestWithdrawal`(**申请时**)即 post `USER −amount / EXTERNAL +amount`(全额扣走=冻结,钱当场离开玩家余额);
  - `approveWithdrawal` **不再扣账**,仅**手续费 `EXTERNAL→HOUSE`** + 置状态;`rejectWithdrawal` 退 `EXTERNAL→USER`。
  - 加密出款沿用此模型:net 始终在 `EXTERNAL`(=已冻/待打链),链上确认后**无账本变动**;`failPayout` 退款 = net `EXTERNAL→USER` + 手续费 `HOUSE→USER`(此模型下天然正确)。
- **幂等**:一笔提现最多广播一次——出款执行用原子抢占(`updateMany where payoutStatus=QUEUED`)领取,防 M1/M2 或并发重复打币。

### 3.3.1 审核判定(整合现有风控提现规则,不另起一套)
加密出款的"是否需人工审核"= **复用现有风控提现规则 ∪ 加密专属上限**:

**自动放行 ⟺ 同时满足:**
1. 租户开启 `withdrawalConfig.autoApprove`;
2. **未被现有风控命中**(复用 `evaluateWithdrawalRisk` + `riskProfile`):
   - `riskRules.largeWithdrawal`(默认 > $500)→ 审;
   - `riskRules.rapidWithdrawal`(无充值即提现)→ 审;
   - `riskRules.scoring.forceReviewHighRisk` + 高风险画像 → 审;
3. 提现 `amount`(与 largeWithdrawal 同口径的 USD 金额)≤ `cryptoAutoApproveMaxUsd`(加密专属更严上限,默认 $50;链上不可逆故比风控 $500 更紧,补上中间段)。

任一不满足 → `metadata.riskReview=true`,进现有「提现审核」队列 + `ackRisk` 强确认;通过后才进出款队列。风控命中/画像逻辑、审核 UI、徽标全部**复用现有**,加密出款只是在其后再叠加"链上打款"执行段。

### 3.4 出款执行:M1 手动
- 后台「提现审核」→ 新增**出款队列**视图(payoutStatus=QUEUED 的已审核提现:网络/地址/应付代币数/手续费)。
- 运营用**自有钱包**(Ledger/MetaMask 等)把代币转到玩家地址 → 回后台**回填 txHash** → 系统置 SENT + 原子抢占防重复。
- 🔴 回填的 txHash **不直接信任**:置 SENT 后交由 3.6 出款监听**校验链上内容**(to/token/amount)才 COMPLETED——防运营填错或伪造。
- 私钥全程不碰平台。

### 3.4.1 出款钱包(金库)
- **每租户一个专用出款热钱包**;**EVM 一个地址通吃 Ethereum + Arbitrum + Arb Sepolia**。
- 它**独立于充值 xpub 派生树**(出款要私钥、充值只要公钥),由归集把各充值地址的币汇入当金库(归集本期不做,租户先手动注资)。
- 单钱包 = nonce 须**串行**发(M2 自动化的吞吐瓶颈,需 nonce 管理 + 卡单重发 RBF,重发换 txHash 要能更新记录);单点风险 → 冷热分层,热钱包只放操作浮动。
- 平台不持该钱包私钥:M1 运营用它转,M2 signer 持它的私钥。

### 3.5 出款执行:M2 签名服务(自动)
- 租户跑一个 **signer 守护进程**(持金库热钱包私钥,在租户主机,**不在平台**)。
- 协议(内部 API,`payout secret` 鉴权,每租户可配、加密存储):
  - `GET /api/internal/payouts` → 拉取本租户 `QUEUED` 出款(payoutId、network、tokenContract、toAddress、amountBaseUnits)。
  - signer 原子领取(`claim`)→ 用金库私钥签名+广播 → `POST /api/internal/payouts/{id}` 回报 `{txHash}` 置 SENT;或回报失败。
- 平台永不见私钥;signer 与 M1 共用同一队列/状态机/幂等。
- ⚠️ **每金库钱包只跑单实例 signer**(或自行协调 nonce):单钱包并行签发会用同一 nonce 撞车。
- 出款 **token = 该网络配置的 token**(如 Arbitrum→USDT);金库须持有**该 token** + 原生币付 gas;不足由租户补(本期不自动管理)。

### 3.6 出款确认监听(新)
- 复用 watcher 思路:对 `SENT` 的 payout tx 轮询回执(`eth_getTransactionReceipt`),达确认数(可配,默认同充值)。
- 🔴 **必须校验 tx 真实内容**再置 COMPLETED:该 tx 的 ERC20 Transfer 满足 `to==toAddress && token==tokenContract && amount≥net`。**防 M1 回填错误/伪造 txHash 而实际未打款**(仅凭 txHash 标"已付"是不够的)。校验不过 → 告警/拒绝,不置 COMPLETED。
- 达确认且校验通过 → COMPLETED + 站内信"提现已到账"。`amount≥net` 允许多付(多付是租户损失,不影响玩家)。
- **深 reorg**(COMPLETED 后该 tx 被重组掉,罕见)→ 靠足够确认数防范;若发生转人工核对,不自动改动余额。
- 🔴 **超时不自动退款(防双付)**:已广播(SENT)的 tx 可能长时间后才确认。仅当**可证明失败**(receipt status=0、或该 nonce 被替换/被丢弃)才 FAILED→退款;单纯"久未确认" → **转人工核对链上**,绝不自动退回余额(否则 tx 后续确认 = 租户双付)。
- 用**该租户的 RPC**(复用充值的 per-tenant RPC)。

### 3.7 配置(复用 + 扩展)
- 复用 `withdrawalConfig`:autoApprove 阈值、requirePaymentPassword、min/max、feePercent/feeFixed、dailyMax。
- 扩展:**出款启用网络**(EVM 子集)、出款确认数、M2 `payout secret`(加密)、**`cryptoAutoApproveMaxUsd`**(加密链上出款自动放行上限:≤ 此额度自动进队列打款,> 此额度转人工审核;**风控命中始终转审**。`0` = 每笔都审;默认 **50 USD**,无地址白名单期的关键防线)。挂「系统配置 · 提现规则」。

### 3.8 角色视角
- **玩家**:提现选网络+填地址+金额+支付密码;看状态(审核中→打款中→已到账/已退回)+ 出款 txHash。
- **租户运营**:出款队列 M1 回填 txHash;查看出款状态/失败原因;(M2)配置 signer secret。
- **平台**:不参与签名;跨租户监管(只读)。

## 流程图

### A. 提现全流程
```mermaid
flowchart TD
  P[玩家: 选网络+填地址+金额+支付密码] --> FR[申请即扣: USER→EXTERNAL 全额冻结]
  FR --> RV{审核: 阈值/风控/支付密码}
  RV -- 拒绝 --> RJ[退回 EXTERNAL→USER · CANCELLED]
  RV -- 通过 --> DB[确认 + 手续费 EXTERNAL→HOUSE · PROCESSING]
  DB --> Q[出款队列 payoutStatus=QUEUED]
  Q --> EX{执行}
  EX -- M1 运营回填txHash --> SENT[SENT]
  EX -- M2 signer 签发回报 --> SENT
  SENT --> CF{链上结果?}
  CF -- 达确认 + 校验 to/token/amount --> DONE[COMPLETED · 通知到账]
  CF -- 证明失败 receipt=0/nonce被替换 --> FAIL[FAILED · 退款 · 通知]
  CF -- 久未确认 --> MAN[转人工核对 · 不自动退款 · 防双付]
```

### B. M2 签名服务(私钥在租户侧)
```mermaid
flowchart TD
  S[租户 signer 守护进程<br/>持金库私钥] -->|GET /api/internal/payouts + secret| PL[平台: 返回 QUEUED 出款]
  PL --> CLM[signer 原子 claim 一笔]
  CLM --> SIGN[用金库私钥签名+广播]
  SIGN -->|POST txHash| PL2[平台: 置 SENT]
  SIGN -.广播失败/未上链.-> ERR[回报失败 → FAILED → 安全退款]
  PL2 --> W[出款确认监听 → COMPLETED]
```

## 4. 验收标准
- [ ] 正常:玩家提现→审核通过→出款队列;M1 回填 txHash / M2 signer 签发→SENT→确认→COMPLETED,玩家收到"提现到账"+txHash。
- [ ] 幂等:同一提现不会被 M1+M2 或并发重复打币(原子抢占)。
- [ ] 失败退款:**未广播失败 / 链上证明失败(receipt=0)**→FAILED→余额如数退回,账本冲回相抵;**已广播久未确认 → 不自动退款、转人工**(防双付)。
- [ ] 地址校验:非法 EVM 地址被拒;记录的 `toAddress` 与实际打款地址一致。
- [ ] 隔离:A 租户出款队列/signer 只见 A;跨租户不可串;signer secret 加密不回显。
- [ ] 资金:扣账/退款借贷相抵(和为 0),手续费入 HOUSE,net 代币数正确(稳定币 $1)。
- [ ] 权限:出款执行仅 `withdrawals.review`;signer secret 配置仅 `settings.manage`。
- [ ] 私钥:平台侧代码/DB 无任何私钥;M2 仅存 signer 鉴权 secret(加密)。

## 5. 影响模块 / 改动点(第二轮补全)
- [ ] 数据模型 · schema(generate + **双库 push**):
  - `enum TransactionStatus` **新增 `PROCESSING`**(已审核扣账、待/在链上打款);**连带**:`assertWithdrawalLimits` 日限额计入 PROCESSING、报表 & UI 状态标签补 PROCESSING。
  - **新增 `enum PayoutStatus { NONE QUEUED SENT CONFIRMED FAILED }`**。
  - `Transaction` 加 `network DepositNetwork?`、`toAddress String?`、`txHash String?`、`payoutStatus PayoutStatus @default(NONE)`、`payoutError String?`;`@@index([tenantId, payoutStatus])`(出款队列/监听查询)。
- [ ] 服务 `src/lib/withdrawals.ts`:
  - `requestWithdrawal` 增 `network`+`toAddress`(**EVM checksum 校验**,复用 ethers);
  - `approveWithdrawal` **和** `maybeAutoApproveWithdrawal`:EVM 加密提现 → status `PROCESSING` + payoutStatus `QUEUED`(**不是**直接 COMPLETED);`maybeAutoApproveWithdrawal` 返回值需加 `PROCESSING` 出款态(现为 PENDING|COMPLETED),连带 withdraw 路由的玩家提示("打款中" vs "审核中");自动放行判定 = **复用现有 `evaluateWithdrawalRisk`/`riskProfile`(risk.ts 的 largeWithdrawal/rapidWithdrawal/高风险画像)未命中** 且 `金额 ≤ cryptoAutoApproveMaxUsd`,否则 `metadata.riskReview=true` 转现有审核队列;法币/旧流程不变;
  - **风控模块 `risk.ts`(`riskRules` 提现规则 + `riskProfile`)不改,直接复用**;加密上限只是叠加的更严门槛。
  - `approveWithdrawal`/`maybeAutoApproveWithdrawal` 分支判据:提现单 `network != null` → 新流程(PROCESSING+QUEUED);`network == null` → 旧流程(COMPLETED,向后兼容,老提现单不变);路由在 `requestWithdrawal`(freeze)**之前**校验 payout-live 网络 + 地址(或靠事务回滚兜底);
  - 新 `claimPayout`(原子抢占 QUEUED→领取)、`markPayoutSent(txHash)`→SENT、`confirmPayout`(链上校验通过→COMPLETED)、`failPayout`(**全额退款:`net` EXTERNAL→USER + 手续费 HOUSE→USER;非复用 reject**——reject 只处理未扣账的 PENDING)。**所有转换均用条件 `updateMany where payoutStatus=<期望>` 保证幂等**(防 watcher 重扫重复确认/退款)。⚠️ **failPayout 只自动作用于未广播(无 txHash)**;已 SENT 的仅在链上**证明失败**(receipt=0/nonce 被替换)后经核对才退(防双付,见 §7)。
- [ ] 出款确认:新 `payoutWatcher`(或并入 watch tick):对 `SENT` 出款按 `txHash` 拉 `getTransactionReceipt` + **校验 ERC20 Transfer 的 `to==toAddress && token==contract && amount≥net`**,达确认→confirmPayout;**per-tenant RPC**;**并入 `/api/internal/watch` tick + `watch:chain` worker**。
- [ ] 托管/配置 `src/lib/custody.ts`(或 withdrawals 配置):M2 `payout secret` 加密存取(secretBox)+ 出款启用网络 + `cryptoAutoApproveMaxUsd` + 出款确认数。
- [ ] 接口:`/api/wallet/withdraw`(收 network+toAddress、限启用 EVM 及其 token)、`/api/admin/withdrawals`(出款队列 GET + M1 回填 txHash action,`withdrawals.review`)、`/api/internal/payouts`(M2 GET 拉取 / POST 回报,payout secret 鉴权 + 原子 claim)。
- [ ] Worker:`scripts/payout-signer.mjs`(**M2 signer 参考实现**,持金库私钥、拉取→签名广播→回报;**租户侧运行**)。
- [ ] 后台 UI `admin/withdrawals`:出款队列 + 回填 txHash + 状态/txHash 浏览器链接;`admin/config` signer secret + 出款网络 + 强制审核开关。
- [ ] 玩家 UI `WalletModals` 提现:选网络(仅 `payoutNetworks`)→ **token 随网络定**;填地址 + EVM 校验 + 转错链强提示;**+ 玩家钱包历史(`WalletClient`/`/api/wallet/history`)提现记录展示 PROCESSING/payout 状态 + 出款 txHash 链接**(不只弹窗)。
- [ ] 连带:出款 COMPLETED/FAILED **站内信通知玩家**(`sendToTenantUsers`);现有 `payoutCurrency` 的 BTC/ETH 不在 EVM 稳定币出款范围 → 禁用或保留旧"仅账本"流。
- [ ] 配置:`withdrawalConfig` 扩展(出款网络/确认数/强制审核/payout secret)。
- [ ] 文档:product-architecture(出款✅)、integrations(加密出款 桩→真实)、flows(提现链路)、data-model、modules、features.gen.py、CHANGELOG。

## 6. 数据 / 隐私 / 合规
- **私钥永不上平台**;M2 仅存 signer 鉴权 secret(AES-GCM 加密,同 xpub/RPC)。
  > 例外(2026-09-30):演示环境 `wcc` 的签名器在平台 Fly worker 机器上跑,见 `docs/decisions.md` ADR-55 与 `2026-09-30-payout-signer-on-fly.md`。面向真实租户不变。
- 玩家出款地址属敏感数据,按 `tenantId` 隔离。
- 出款是不可逆的链上转账 → 审核 + 支付密码 + (未来)地址白名单是关键防线;本期靠审核 + 支付密码 + 二次确认。
- KYC/AML(大额出款合规)沿用现有桩。

## 7. 风险与回滚
- 🔴 **重复打币**(最严重):M1/M2/并发重复广播 → 原子抢占 `payoutStatus=QUEUED→SENT` 单次领取 + 幂等键兜底。
- 🔴 **超时双付**:已广播 tx 后续才确认,若超时就退款 = 租户双付。**已 SENT 绝不自动退款**,只在可证明失败(receipt=0 / nonce 被替换)时退,否则转人工。
- 🔴 **伪造/填错 txHash**:M1 回填不直接信任 → 出款监听**校验链上 to/token/amount** 才 COMPLETED。
- **转错地址/错链**:地址校验 + 前台强提示;错址不可追回(链上特性)——本期无白名单兜底,靠玩家谨慎 + 支付密码(白名单/冷却列后续)。
- **金库余额/gas 不足**:M1 转账失败、M2 signer **未广播**即报错 → 可安全 FAILED→退款;租户需自行保证金库有币+gas + 余额告警。
- **单钱包 nonce/卡单**:串行发 + nonce 管理;卡单 RBF 重发换 txHash,需更新记录。
- 🟠 **卡在 QUEUED / SENT 的出款**(审核即扣账 → 钱已扣但久未打款/未确认):按**时效告警**(QUEUED 超 N 分钟未 SENT、SENT 超 M 分钟未确认)→ 运营介入,防"扣了钱静默不到账"。复用 watcher 健康告警口。
- 回滚:schema 增量可逆;出款执行未启用时提现回落"仅账本"(现状),不影响其它模块。

## 8. 测试要点
- 单测:EVM 地址校验;net 代币 base units 换算(6 位)。
- `betting_test` E2E:提现→审核→QUEUED;模拟 M1 回填 txHash→SENT;模拟确认→COMPLETED;并发/重复领取只成一次(幂等);失败→退款账本相抵;隔离(A signer 不见 B)。
  - **负例**:回填的 tx 内容不符(to/token/amount 不对)→ **不置 COMPLETED**(校验防线);
  - **门禁**:生产环境 testnet 网络不出现在 `payoutNetworks`(不可用真余额提到测试网);
  - **账本**:确认退款后 `USER/EXTERNAL/HOUSE` 三方相抵(net 回 USER + 手续费从 HOUSE 回 USER)。
- 端到端真验:**Arb Sepolia** 用测试金库钱包 M1 打一笔真出款→确认→完成;再验 M2 signer 自动签发一笔。

## 9. 分期
- **P1**:schema + 地址收集 + 审核后进队列 + M1 手动回填 + 出款确认监听 + 前台状态。→ Arb Sepolia 实盘验 M1。
- **P2**:M2 signer API + 鉴权 + claim 协议 + signer 参考实现。→ 验 M2 自动。
- 后续:Tron 出款、归集 sweep、地址白名单/冷却。
