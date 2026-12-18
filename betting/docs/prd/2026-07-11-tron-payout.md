# PRD · Tron 出款(TRC20 提现打币)

> 状态见 `product-architecture.md` / `CHANGELOG.md`,定稿即冻结。
> 与 `2026-07-11-tron-sweep.md` **共享 Tron signer + 能量管理地基**,本 PRD 只写出款差异,能量省费手段①②详见 sweep PRD,不重复。

## 元信息
- 编号/日期:2026-07-11
- 负责人:app 层后端 + signer 层(租户自己跑的两个进程)
- 状态:已交付(2026-07-11:平台侧确认 + Nile 实测 + M2 signer,见 CHANGELOG;定稿即冻结)
- 关联模块:`withdrawals.ts`、`payoutWatcher.ts`、`payoutProbe.ts`、`networkSpec.ts`、`networks.ts`、`api/wallet/withdraw`、`api/internal/payouts`、`scripts/payout-signer.mjs`、`hdWallet.ts`(Tron 地址编码可复用)

## 0. 坐标轴:app 层 vs signer 层(都是租户的,不是「平台 vs 租户」)
出款不涉及独立「平台方」。切分是租户自己技术栈内部的**数据/私钥安全边界**:

| | 有什么 | 在出款里做什么 |
|---|---|---|
| **app 层**(有数据,无私钥) | 提现请求/审核/风控/账本、TronGrid 只读确认/探针 | 记提现、冻结、审核、建出款队列、confirm/probe(纯只读) |
| **signer 层**(有私钥,无业务数据) | 金库私钥 | 领队列 → 签 TRC20 → 广播 → 回报 txHash |

> **出款为什么「问 app」**:提现意图(玩家申请了什么)只存在 app 数据库、链上看不到 → 持钥的 signer 必须向同属租户的 app 拿工单。M1(人看后台队列手动打)与 M2(signer 轮询接口)只是「人 vs 自动」,信息来源都是 app 队列。这与归集相反(归集触发写在链上,signer 不问 app)。自托管模式下 app 与 signer 都是租户在自己机器上跑的进程。

## 0. 关联与复用(**先填** — 防"另起一套")

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| 出款主链路 `withdrawals.ts`(冻结→审核→队列→claim/sent/confirm/fail) | **复用不改语义** | Tron 出款走**完全相同**的账本与状态机,只是执行层从 EVM 换 Tron;**无新账本 posting** |
| `networkSpec.payoutSupported = family==='EVM'` | **扩展** | 改为 EVM ∪ TRON(TRON 需租户 Tron 托管已握手 + payoutSecret) |
| `withdrawals.availablePayoutNetworks`(现 `family==='EVM'` 过滤) | **扩展** | 放开 TRON(按 live + 托管 verified 门控) |
| 提现地址校验 `ethers.getAddress`(EVM checksum) | **扩展** | 加 Tron 分支:base58check(T 前缀 / 0x41 / sha256²校验)。**复用** `hdWallet.ts` 的 Tron 编码逻辑做反向校验 |
| `payoutWatcher.confirmPayoutsOnce`(`getTransactionReceipt`,EVM) | **扩展** | 加 Tron 分支:TronGrid `gettransactionbyid` 校验合约=USDT合约、to=收款地址、amount≥net、确认数;**纯 fetch 只读,零私钥**(同 `scanTron`) |
| `payoutProbe.findExistingPayoutTx`(`family!=='EVM'` 返回 null) | **扩展** | 加 Tron 分支:TronGrid 查金库→收款地址近 net 金额的 TRC20 转账,防 stale 重领时重复打币 |
| signer 协议 `api/internal/payouts`(claim/sent/release,slug+secret) | **复用不改** | 领取/回报**链无关**(`network!=null`);Tron 出款自然纳入同队列 |
| `scripts/payout-signer.mjs`(EVM signer,ethers) | **扩展** | 加 Tron 签名(tronweb)+ 能量策略(①质押委托 / ②租赁 / burn);出款金库=单一热钱包,无 sweep 的粉尘问题,能量策略更直接 |
| 双分录账本 | **不接** | 冻结/手续费/退款在现出款流程已记;Tron 出款确认**无额外 posting**(资金申请时已离开 USER) |

> 判据:Tron 出款 = 现出款状态机 + Tron 执行/确认/探针三个分支,**不新建第二套提现流程/账本**。

## 1. 背景与问题
充值支持 Tron 但**提现不支持**:`payoutSupported=EVM`、地址校验只认 EVM、confirm/probe 只走 EVM、提现弹窗不给 Tron 选项。结果:**玩家充 Tron 进来的钱只能从 EVM 链提出**,加密资金闭环缺一角(能进不能出)。

## 2. 目标与非目标
- **目标**:打通 Tron 链上出款——玩家可选 Tron 提现、填 Tron 地址;M1 手动回填 / M2 signer 自动签发(TRC20);watcher 确认到账;stale 重领前链上探针防重复打币。零私钥不变,复用现出款账本/审核/风控。
- **非目标**:改出款账本语义(复用);能量市场对接代码(signer 侧);Tron **归集**(见 sweep PRD;两者共享 signer 能量地基但独立交付);法币出款。

## 3. 功能与规则
- **网络放开门控**:TRON 进 `availablePayoutNetworks` 需:租户启用该网络 + Tron 家族握手 verified + 设了 `payoutSecret` + 合约已配。任一缺失则不提供 Tron 提现(弹窗不显示)。
- **地址校验**:Tron 地址走 base58check 校验 + 规范化(T 前缀);EVM 保持 `ethers.getAddress`。按所选 `network` 的 family 分派校验器,**校验失败早拒**。
- **执行**:M1 后台回填 txHash;M2 租户 signer 领取→用离线金库私钥 tronweb 签 TRC20 转账→广播→回报 txHash(SENT)。
- **确认**:`payoutWatcher` Tron 分支查链:合约/收款方/金额≥net/确认数(19)全过 → CONFIRMED + 提现 COMPLETED;链上 revert/不符 → 依现有 `failPayout` 退款(net EXTERNAL→USER + 手续费 HOUSE→USER)。
- **防重复打币**:stale 工单重领前,Tron 探针命中已广播 → 恢复标 SENT 不重发(镜像 EVM 现有逻辑)。
- **自动放行**:沿用 `cryptoAutoApproveMaxUsd`(链无关);建议 Tron 上线初期把该额度设保守值(能量/网络新接,先人工多兜)。
- **能量省费**:出款金库是单一热钱包,付 TRC20 同样烧能量 → **手段①(金库自质押能量)直接降低每笔出款手续费**;手段②租赁同样适用。详见 sweep PRD。

## 4. 验收标准
- [ ] 正常路径:租户 Tron 托管 verified + payoutSecret 设好 → 提现弹窗出现 Tron;填合法 Tron 地址可提交;M2 signer 领取→签→回报→watcher 确认→COMPLETED。
- [ ] 地址校验:非法 Tron 地址(错校验位/长度)被拒;EVM 地址在 Tron 网络下被拒,反之亦然。
- [ ] 门控:未握手/未设 payoutSecret/未启用 → Tron 不出现在可选网络。
- [ ] 幂等/防双花:stale 重领前探针命中已广播→不重发;confirm 校验金额<net 或收款方不符→不确认。
- [ ] **资金不变量**:Tron 出款全程复用现账本,`postJournal` 调用点与 EVM 出款一致,无新增 reason;失败退款账本借贷相抵。
- [ ] 隔离:signer 以本租户 secret 领取,拉不到他租工单;跨租户仅 isPlatform。
- [ ] 零私钥:app 层代码路径无 Tron 私钥/签名;confirm/probe 纯只读 fetch;私钥只在 signer 层。

## 5. 影响模块 / 改动点(对照 change-map;实现前 grep 核实)
- [ ] `networkSpec.ts`:`payoutSupported` 含 TRON(或按 family 更细分)。
- [ ] `withdrawals.ts`:`availablePayoutNetworks` 放开 TRON(加托管 verified/payoutSecret 门控);地址校验分派。
- [ ] 新 `src/lib/tronRead.ts`(或并入 chainWatcher 只读层):`isValidTronAddress`/规范化、`getTronTxConfirm`、`findTronTransfer`(探针)——纯 fetch TronGrid,复用 `tenantRpcUrl`/`tenantTronApiKey`。
- [ ] `payoutProbe.ts`:Tron 分支(替换 `family!=='EVM' → null`)。
- [ ] `payoutWatcher.ts`:Tron 确认分支(与 EVM 并列)。
- [ ] `api/wallet/withdraw/route.ts`:按 family 校验 toAddress(EVM/Tron)。
- [ ] `scripts/payout-signer.mjs`:Tron 签名(tronweb 依赖,租户侧安装)+ 能量策略;`SIGNER_ENV_VARS` 增 Tron 相关(TronGrid URL/API key、能量模式)。
- [ ] 玩家 UI `WalletClient.tsx`:Tron 地址输入提示/占位(选 Tron 时)。
- [ ] 连带:`networkSpec.payoutSupported` 下游(部署指南页 `deployment-guide` 已用它渲染)自动反映;确认无新账本 reason。
- [ ] 文档:`flows.md`(提现「加密链上出款」段补 Tron)、`data-model.md`(无 schema 改动确认)、`decisions.md`(ADR:Tron 出款复用出款状态机 + 只读确认零私钥)、`integrations.md`、`tenant-crypto-deployment-guide.md`(Tron signer + 能量)、`product-architecture.md`(Tron 出款 ⚠️→✅)、`backlog.md`(移除 Tron 出款项)、`CHANGELOG.md`。

## 6. 数据 / 隐私 / 合规
- 无新增玩家敏感数据。金库私钥永在 signer 层,不入 app 库/日志/提交。TronGrid API key/RPC 加密存储、脱敏展示(复用 custody)。txHash/地址是公开链上信息。

## 7. 风险与回滚
- **重复打币**(最高危):stale 重领 + 广播竞态 → Tron 探针 + 原子领取 TTL(镜像 EVM 现有防线)。
- **确认误判**:Tron 确认必须校验合约地址(防假 token)、收款方、金额≥net、确认数;任一不符不 confirm。
- **测试网缺口**(见 §8):当前枚举无 Tron 测试网,E2E 需先决。
- 回滚:Tron 出款为现流程加分支 + 网络放开;门控关掉(payoutSupported 去 TRON / 不启用)即回到 EVM-only,无破坏性迁移。

## 8. 测试要点 —— ⚠️ 需先决:Tron 测试网
- 现网络枚举只有 `ARBITRUM_SEPOLIA` 一个测试网,**无 Tron 测试网**。Tron 出款/确认/探针要端到端验,需二选一:
  - **(A) 加 Tron 测试网**(Nile / Shasta)进 `DepositNetwork` 枚举 + networkSpec(testnet=true,价值隔离比照 Arb Sepolia)→ 可在 betting_test 免费币走真链。**推荐**(与项目"E2E 只在 test 库/测试网"铁律一致)。
  - (B) 主网小额实测(需真 USDT + 真 TRX/能量),违背零成本测试原则,仅作补充。
- 单测:地址校验(合法/非法/跨 family)、确认金额<net 拒绝、探针命中判定(mock fetch)。
- 收尾:typecheck + `npm test` + `docs:check` + build 绿;若加枚举则双库 db push。

## 9. 定稿前自查(4 面)
- [x] 正确性/资损:复用出款账本零新增 posting;重复打币靠探针+原子领取+确认多重校验;失败走既有退款。
- [x] 与既有模块重叠:出款状态机/signer 协议/退款全复用,只加 Tron 执行/确认/探针三分支;不建第二套。
- [x] 改动点连带:地址校验按 family 分派;payoutSupported 下游(部署指南)自动跟随;确认无新账本 reason;若加 Tron 测试网则枚举→zod/UI/价值隔离连带。
- [x] 边界/失败/权限/隔离:门控四条件缺一不给 Tron;跨 family 地址拒;signer 租户作用域;确认多校验;敏感值加密。
