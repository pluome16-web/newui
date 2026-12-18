# PRD · Tron 资金归集(signer 侧工具 · 省手续费)

> 状态见 `product-architecture.md` / `CHANGELOG.md`,定稿即冻结。
> **架构修订(2026-07-11)**:归集是**纯 signer 侧**操作。此前草稿把它拆出一个「平台侧 SweepTask/调度/接口」引擎——**那是伪命题,已删除**。归集的触发信息(哪个地址有钱)写在**链上**,持钥方自己扫链就知道,**不需要问 app**(对比出款:提现意图只存在 app 数据库,signer 必须问 app)。因此归集 = 一个租户自己跑的 signer 侧工具,app 层顶多提供地址清单(已有)。

## 元信息
- 编号/日期:2026-07-11(架构修订同日)
- 负责人:租户运营(signer 侧执行)
- 状态:设计定稿(ADR-20);**signer 侧归集工具尚未实现**,状态见 product-architecture §H
- 关联模块:`api/admin/custody/addresses`(地址清单,已有)、`hdWallet.ts`(派生)、`tronRead.ts`(只读余额,可复用)、`scripts/payout-signer.mjs`(同构参照)

## 0. 坐标轴:app 层 vs signer 层(都是租户的)
归集不涉及「平台方」。真实切分是租户自己技术栈内部的**数据/私钥安全边界**:

| | 有什么 | 在归集里做什么 |
|---|---|---|
| **app 层**(有数据,无私钥) | 派生序号→地址清单、(可选)只读余额 | **仅提供地址清单**——已由 `api/admin/custody/addresses` 提供。别的不做 |
| **signer 层**(有私钥,无业务数据) | 租户离线 xpriv、金库私钥 | 读清单 → 扫余额 → 阈值筛 → 逐地址派生私钥签 TRC20 归集 → 管能量 |

> 出款必须「问 app」是因为提现意图只存在 app;归集**不问 app**,因为余额写在链上、signer 自己读得到。这是两者的本质区别。

## 0.1 关联与复用

| 已有 | 关系 | 说明 |
|---|---|---|
| 地址清单 `api/admin/custody/addresses`(只读,派生序号→地址) | **复用** | signer 归集的输入;app 层唯一贡献 |
| `hdWallet.ts` 派生(xpub→地址) | **对称** | signer 用 xpriv 在同序号派生**私钥**(与 app 用 xpub 派生地址对称) |
| `tronRead.ts`(base58 校验、只读余额可扩) | **复用** | 若做「余额标注」便利,app 侧读余额复用之 |
| `scripts/payout-signer.mjs`(signer 侧,持金库私钥,EVM) | **同构参照** | 新 `scripts/sweep-signer.mjs` 同套 signer 形态 + 能量策略 |
| 双分录账本 | **不接** | 归集是自有地址间搬钱,充值入账时已记 EXTERNAL/USER,**绝无 postJournal**(再记=重复计) |

## 1. 背景与问题
充值落在每个玩家专属派生地址上,租户需归集到金库。Tron 归集贵在:① 每笔 TRC20 转账烧 ~65k 能量(≈$7~18,首次收币翻倍);② 手续费由发送方付 → 每个地址得先有 TRX 才能转出(粉尘问题)。当前无归集自动化(仅只读地址清单,无余额)。

## 2. 目标与非目标
- **目标**:一个租户自己跑的归集工具(`sweep-signer`),读地址清单 → 阈值筛 → 签 TRC20 归集到金库,**用 Stake 2.0 质押+委托(手段①)或能量租赁(手段②)把每笔手续费压到近零**。零私钥模型不变(私钥只在 signer 侧)。
- **可选**:app 层给地址清单加只读余额标注(纯后台运营便利/监控,**非归集必需**)。
- **非目标(明确不做)**:~~平台侧 SweepTask 模型 / sweep-scan 调度 job / api/internal/sweeps 接口 / sweep 确认 watcher~~ —— **全部删除**(伪命题:app 不是归集工作的来源);能量市场对接的具体代码(signer 侧适配,文档给参考);Tron **出款**(见 payout PRD,共享 signer 能量地基但独立)。

## 3. 功能与规则(signer 侧)
- **输入**:地址清单(app 的 `custody/addresses`,或 signer 直接用 xpub 自行派生——两者等价,signer 有 xpub)。
- **候选/阈值**:signer 扫每个地址的 TRC20 余额,仅归集 `余额 ≥ sweepThreshold` 的(减少笔数 = 省费手段③)。阈值是 signer 侧配置。
- **签名**:signer 用离线 xpriv 在该地址派生序号处派生私钥,签 TRC20 `transfer(金库, 全额)` 广播。**按签名时链上实时余额全额转**(无快照漂移问题——signer 现读现签)。
- **能量(省费核心)**:
  - **手段①**:金库一次性 `freezeBalanceV2(_, 'ENERGY')` 质押;每归集地址 D `delegateResource(能量→D)` → D 用委托能量签转出(**D 零 TRX**)→ `undelegateResource` 收回。边际≈0,仅锁一笔 14 天可赎回的 TRX 本金。
  - **手段②**:调能量租赁市场借能量覆盖单笔,无本金锁定。
  - 由 signer `.env`/配置选(与 `payout-signer` 同风格)。
- **归集目的地**:金库地址(signer 配置);复用已持 USDT 的温金库,避首转能量溢价(手段④)。
- **幂等/安全**:signer 单实例串行或对地址加本地锁,避免并发对同一地址双扫(浪费能量,不损资金);现读现签天然不双花。

## 4. 验收标准
- [ ] signer 读清单 → 只对 ≥ 阈值地址归集;低于阈值不动。
- [ ] 归集后金库余额 = Σ 各地址转出;各充值地址余额归零(全额转)。
- [ ] 手段①:归集全程金库能量委托覆盖,**充值地址上零 TRX**、零烧币;质押本金可赎回。
- [ ] **资金不变量**:归集**不触任何账本**——玩家余额、`DepositOrder`、账本 postings 总和不变(delta=0)。
- [ ] 零私钥:app 层无任何签名/私钥;私钥只在 signer 进程。
- [ ] 隔离:signer 只处理本租户 xpub 派生的地址,归集到本租户金库。

## 5. 影响模块 / 改动点
- [ ] **app 层**:基本无需改动。可选——`api/admin/custody/addresses` 加只读余额标注(复用 `tronRead` 扩一个 TRC20 `balanceOf` 只读查询),纯后台监控便利。
- [ ] **signer 层**:新增 `scripts/sweep-signer.mjs`(参考实现)——tronweb 派生私钥 + 阈值 + 能量策略①②/burn + 签名广播;`.env` 增 xpriv/金库私钥/能量模式/阈值/TronGrid。租户侧安装 tronweb。
- [ ] 文档:`flows.md` 加「资金归集(signer 侧,不触账本)」段;`decisions.md`(ADR:归集为纯 signer 侧、app 只出清单、零账本);`integrations.md`(能量①②);`tenant-crypto-deployment-guide.md`(sweep-signer 部署 + 能量策略);`product-architecture.md`(归集 sweep:signer 工具);`roadmap.md`;`CHANGELOG.md`。
- [ ] **不改**:schema(无 SweepTask)、调度器、内部接口、账本。

## 6. 数据 / 隐私 / 合规
无新增玩家敏感数据。金库/派生私钥永在 signer 侧,不入 app 库/日志/提交。金库地址、txHash 是公开链上信息。

## 7. 风险与回滚
- **误接账本**(最高危):归集绝不 `postJournal`。app 层不参与归集资金动作,天然规避;文档红线明写。
- **浪费能量/双扫**:signer 单实例 + 地址本地锁;现读现签不双花。
- **能量本金锁定**:手段①锁 14 天可赎回 TRX;量小可改手段②租赁。
- 回滚:纯 signer 侧脚本,不跑即回到「不归集」,app 侧零改动、无迁移。

## 8. 测试要点
- signer 工具在 **Nile 测试网**上真机验:金库质押/委托 → 对测试地址归集 → 金库到账、地址归零、零 TRX 烧币;需 Nile faucet TRX + 测试 USDT。
- app 侧(若加余额标注):只读查询单测(mock TronGrid)+ live Nile 只读。
- 不涉及账本/schema,`npm test` 不新增资金断言(归集不碰账本)。

## 9. 定稿前自查(4 面)
- [x] 正确性/资损:归集零账本(app 不参与资金动作);现读现签防漂移;单实例+锁防双扫。
- [x] 与既有模块重叠:signer 同构 `payout-signer`;地址清单复用已有;**删除了伪平台侧引擎**,不再各造一套。
- [x] 改动点连带:无 schema/枚举/账本连带;app 层至多一个只读余额查询。
- [x] 边界/失败/权限/隔离:阈值筛;私钥只在 signer;只处理本租户派生地址;金库为本租户。

---
### 省费三手段落点(修订版)
- **③ 阈值+批量**(减少笔数)= signer 侧阈值配置(不再是「平台调度」)。
- **① 质押+委托**(边际≈0,消灭 TRX 粉尘)= signer `energyMode='self-stake'`,tronweb `freezeBalanceV2`/`delegateResource`。
- **② 能量租赁**(无本金锁定)= signer `energyMode='rental'`。
- **④ 温金库**(避首转溢价)= 金库地址复用,signer 配置。
- 全在 signer 侧,app 不参与。
