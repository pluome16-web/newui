# 核心业务流程(运行时链路)

每条标注:入口 → 服务 → **账本 postings** → 副作用 → 涉及文件。改资金相关功能前务必先读对应流程,避免漏改副作用。账本恒等式:每个 `JournalEntry` 的 postings 之和 = 0。

---

## 加密资金闭环(充值 → 归集 → 出款)总览

方案 T · **零私钥**:充值/提现/归集**都是租户自己的需求,不涉及独立「平台方」**。切分是租户技术栈内部的**数据/私钥安全边界**——两个进程都是租户的:

| | 有什么 | 干什么 |
|---|---|---|
| **app 层**(有数据,无私钥) | 派生地址、提现请求/审核/风控/账本、链上只读确认/探针 | 记账、出队列、confirm/probe |
| **signer 层**(有私钥,无业务数据) | 金库私钥、离线 xpriv | 出款签名、归集签名、管能量 |

**两套钱包,别混**:
- **充值派生地址**:每玩家一个,从租户 xpub HD 派生(`m/44'/60'/0'/0/{i}`);**to-地址归属**。
- **出款金库钱包**:**单独一个**,由 signer 侧 `PAYOUT_PRIVATE_KEY` 控制;M2 出款从它打出。

**资金流**:
```
玩家充值 → 派生地址(资金分散) ──归集(sweep)──▶ 金库钱包 ──M2 signer 出款──▶ 玩家提现地址
                                              ↑ PAYOUT_PRIVATE_KEY(signer 侧)
```
- **出款「问 app」**:提现意图只存在 app 数据库(链上看不到)→ signer 必须向 app 领队列。
- **归集「不问 app」**:哪个地址有钱写在链上 → signer 自己扫链就知道,app 不参与(app 顶多出地址清单)。
- 金库要有余额才能出款,余额靠**归集**把分散的充值资金汇进来——所以归集是闭环必需件。

**当前状态**(详见各段与 `product-architecture.md`):
| 环节 | app 层 | signer 层 |
|---|---|---|
| 充值 | ✅ EVM + Tron | —(无需签名) |
| 提现 | ✅ EVM + Tron | ✅ M1 手动(EVM+Tron)· ✅ M2 EVM · 🟡 M2 Tron(代码已实现,真机未验 —— 2026-08-27 勘误:原标 ⬜,与另三处文档冲突) |
| 归集 | ✅ 清单接口 + 回报入库 + 归集页 + 超阈值提醒 | ✅ EVM + ✅ Tron(2026-09-03 实现;真机待 Nile 金库,与 Tron 出款同一前置) |

---

## 充值(confirm-then-credit)
```
建单: POST /api/wallet/deposit → createDepositOrder()        [DepositOrder=CREATED, 加密分配固定地址]
到账: confirmCryptoDeposit() / creditFiatDeposit()           [幂等: 已 CREDITED 直接返回]
  └─ 账本: EXTERNAL −usd / USER +usd  (JournalType=DEPOSIT)
  └─ DepositOrder=CREDITED, creditedUsdCents/creditJournalId
  └─ 副作用(best-effort, 独立事务, 不阻塞充值):
       dispatchDepositCreditedNow(eventId) → promo-executor 订阅者按规则发充值奖金(见下方"奖金发放")
冲正: reverseDeposit() → USER −/EXTERNAL +(allowNegative)    [chargeback]
  └─ **同事务作废这笔充值发出的奖金**(`bonus.voidGrantsForReversedDeposit`):认 `sourceRef = 单号` 且
     `sourceType ∈ {promo(营销执行器,今天唯一的写入方), deposit(旧 Campaign 存量)}`。
     锁定中 → 没收 BONUS −/EXTERNAL +,名下打码流水置 MOOT;已转真金 → 不追讨,出 `bonus_leak` 风控告警。
     ⚠️ 2026-09-30 前只认 `deposit`,营销充值奖金**一笔都没作废过**(E2E 自造 `deposit` 行,一直绿)。
     不在范围内:进度类奖金(锚是轮次,不是某一笔充值)、加成额度(不是 BonusGrant)。
  └─ **原因必填(服务端 zod refine,非空白)** + 连同操作者 IP 写审计 —— 这是从玩家账上
     扣回资金的动作,事后追责只能靠它(与「驳回提现原因必填」「调整余额原因必填」同一判据)
人工入账的审计(2026-09-19 T17,四种人工来源:确认到账 · 冲正 · SGPay 反查 · 手工补记;**结算导入已于 2026-09-25 T5 摘掉入账支,见下方「结算导入改只读核对」**):
  入账 / 冲正函数(confirmCryptoDeposit / creditCryptoTransfer / creditFiatDeposit / reverseDeposit)各收一个可选 `audit` 参数,
  在**自己的入账事务内、订单状态改变之后**写 —— 审计写不进去 → 入账整体回滚,钱不动;幂等短路(已入账 / 已冲正)不写。
  自动路径(链上监听 · 重扫 · 支付回调 · SGPay 回调与轮询)不传,行为不变。
  被拒 → `deposit.<动作>.rejected`{原因原文};手工补记的「没真的入账」(低于最低额等)同样记;转审批 → `deposit.manualCredit.pending_approval`。
  ~~客服解绑邮箱的两条审计~~ —— 该功能已于 2026-09-22 整体下线,见下方「客服解绑玩家邮箱 / 客服协助重置密码 —— 已整体下线」。

人工入账统一入口(2026-09-19 战役「风控与审计整改」T11,PRD `prd/2026-09-18-funds-entry-and-internal-control.md` §3.1;**结算导入已摘出,2026-09-25 T5**):
  人工入账 = 由**人的输入**决定入账金额、而链上 / 通道没有凭据在验的入口。此前四套各写各的闸,现在收成一套 ——
  后台两个路由(确认到账·反查 / 手工补记)**只许调 `manualDeposit.ts`**(守卫 `test/manualDepositEntry.test.ts`:admin 路由直调
  `creditFiatDeposit` / `confirmCryptoDeposit` / `creditCryptoTransfer` 即红并点名);审批执行器只调执行层 `manualDepositRun.runManualDeposit`。
  入口三步:整理 payload → **预检**(与执行时同一份判定,被拒写 `.rejected`)→ 审批闸(开着 = 建审批单、**一分不入**、写 `.pending_approval`;关着 = 直接执行)。

  来源            金额从哪来            上限   原因   审批闸  额外规则
  法币确认到账    运营填的实到金额(不填 = 下单金额)  ✅  必填  ✅   只许 CREATED / CONFIRMING;SGPay 单必须填实到金额
  加密确认到账    下单金额              ✅     必填   ✅      **必带链上哈希**(不再用 manual_<id> 占位);只许 CREATED / CONFIRMING
  手工补记        运营填的金额          ✅     必填   ✅      必带链上哈希
  SGPay 反查      通道返回的实到金额    ❌     不要求 ❌      只许 CREATED / CONFIRMING / EXPIRED;必留痕;不落 manual_credit 标记

  **在途审批单兼容**:payload `source: 'settlement_import'` 的 `deposit.manualCredit` 单子(改造前提交、还没被批准执行的)执行时一律抛业务拒绝
  (`ManualDepositError('结算导入已改为只读核对,本审批不再入账')`),写 `.rejected` 审计,不入账;`riskDetailSpec.ts` / `auditDetailSpec.ts` 里
  `settlement_import` 的中文来源标签保留,供历史记录显示(`settlement.credit` 这个专用渲染器随 `runSettlementImport` 一并退役,回落通用展示)。

  · **单笔上限**(`deposit.manualCreditMaxUsd`,资金限额页「人工入账单笔上限」):没配 = **$1,000**、配 0 = 不限、配正数 = 该值;**上限在执行那一刻读**(走审批的也是,不因走了审批而豁免)。
    法币「本笔入账美元分」只有一份口径 `manualDepositSpec.fiatCreditUsd`,`creditFiatDeposit` 与入口的上限判定共用(各算一遍 = 上限按 A 口径判、入账按 B 口径入)。
  · **链上哈希全平台只入一次**(含已冲正的、含别的租户的):提交(或闸关直接执行)时查一次;**入账事务的锁内再查一次**(64 位 advisory 锁 + 全平台查询,
    经入账函数的可选 `guard` 参数传入,自动路径不传)—— 等批的几天里同一个哈希可能已被别的单用掉。哈希先去空白转小写再判。
    这条是唯一新增的跨租户查询(`findTxHashUse`,登记在 `crossTenantSweeps.ts`,带 anchor):只返回「用过 / 没用过」,拒绝文案**不透出别家租户的订单 / 租户信息**。
    带哈希 ≠ 链上核实过(核实进 roadmap,D-326 Q2)。
  · **状态闸**:已入账 / 已失败 / 已过期 / 已冲正的单子确认到账一律拒绝并说明(此前前两种能入账、第三种报 500);`guard` 排在入账函数的「已入账」幂等短路**之前**,
    人工入账从不当成「重复点一下也无妨」。SGPay 反查遇已入账:拒绝(此前返回原成功结果)。
  · **审批**:动作 key 仍是 `deposit.manualCredit`(在途单子可执行),标签「人工入账」,payload 带 `source`;**旧 payload(无 source)= 手工补记**。
    去重:确认到账按订单、补记按链上哈希(同地址不同转账互不挡)。
  · **`manual_credit` 风控标记**:四种人工来源(法币确认到账 · 加密确认到账 · 手工补记 · 不明来款认领,后者 T12a 起)入账**成功**都落(写在执行层,走审批的也覆盖);SGPay 反查不落。中文名「人工入账(待复核)」。
  · 记账形状不变(`DEPOSIT` 分录、幂等锚 `deposit:credit:<订单>` / `deposit:chain:<通道>:<txHash:logIndex>` 一字未改)。
  文件:`src/lib/manualDeposit.ts`(提交入口 + SGPay 反查)、`manualDepositRun.ts`(预检 / 执行 / 标记)、`manualDepositSpec.ts`(纯口径层)、`manualCredit.ts`(上限与换算小件)。
```
文件:`src/lib/deposits.ts`、`ledger.ts`、`promoExecutor.ts`(规则发放)、`rates.ts`(汇率)。
**法币的真实通道是 SGPay,模拟通道(`mock-fiat-bank`)默认关(2026-09-19,战役「风控与审计整改」T18)**:
上面 `createDepositOrder()` 建的是**模拟单**,只在环境变量 `ENABLE_MOCK_FIAT=1` 时才建得出(关着抛 `DepositError` →
接口 400「该品牌未开放法币充值,请联系在线客服」),对应的模拟回调 `POST /api/integrations/payments/<非 sgpay>` 关着时**验签之前**一律 404。
开着(仅开发机 / E2E)时行为与改前一致。判定只此一处 `src/lib/mockFiat.ts`;SGPay 那条不经过它。
**SGPay 真实法币通道(2026-09-02,task-03)** —— 与 mock 法币是两个入口,mock 一行未动:
```
建单: POST /api/wallet/deposit {gateway,amount} → createSgpayOrder()   [锁牌价进 metadata,expiresAt=+2h,
      在途≤3/日上限闸,IP 与 Host 归属 fail-closed] → 调 SGPay 下单 → payForm 存 metadata,externalId=<mid>:<no>
      [T10d:该子通道配了合同费率时,下单那一刻的合同价快照进 metadata.contractFee,供费率核对 D21 用,见 flows-recon.md]
回调: POST /api/integrations/payments/sgpay → handleSgpayCallback()    [验签(常数时间,只签 data 内)→
      creditFiatDeposit(sgpay 分支:按锁定牌价换算 / fxRate 不覆写 / 缺实付或缺牌价拒入账)
      → 实付≠下单额 reconStatus=MISMATCH(列值取自 fiatMismatch.mismatchColumns,事务里只写列);应答纯文本 ok]
      [T10b:事务**提交之后**、且本次调用确实完成了入账时 → raiseFiatMismatch(amount):审计 sgpay.credit.amountMismatch
       + 当场建 D05 amount_diff 差错单;建单失败不影响入账,留审计 sgpay.mismatch.raiseFailed,10 分钟巡检补建兜底。
       轮询 / 反查 / 运营确认到账同一入账函数,同一出口、同一个键]
兜底: cron sgpay-order-poll(2min)→ pollSgpayOrders()                  [按 order_no 反查;每轮≤200+退避;
      10117=正常态;succeeded 走同一入账函数;EXPIRED 由 deposit-expire 按 2h 统一标,迟到回调仍入账]
```
**出岔子时的副作用(2026-09-04,法币修复批 FP-02/FP-03)** —— 都不改入账判定,只补信号:
```
入账被拒(fail-closed 四条出口任一,回调与轮询同一处理):
  markFiatCreditRejected() → 订单 metadata.creditBlocked + 审计 sgpay.callback.creditRejected
                           + 站内告警租户运营(按订单 10 分钟去重)
  └─ 玩家页据 creditBlocked 把「到账后会自动入账」换成「已转人工处理」——
     这张单没有任何自动路径会再碰它(SGPay 重发 5 次即止,2h 后退出轮询扫描面)
同单二次到账(已 CREDITED 又来一笔,且**单号或实付金额与首次不同**):
  仍然不入账(幂等) + noteDuplicateSgpayArrival() → 委托 raiseFiatMismatch(duplicate)(T10b 唯一出口):
                   metadata.sgpayDuplicates 追加 + reconStatus=MISMATCH(后台可筛,同一次锁内写)
                   + 审计 sgpay.callback.duplicateArrival + 当场建 D05 ours_missing 差错单(严重)
                   + 站内告警(仍只在 fiatAlerts 发,出口不另发)
  └─ 打标写失败(如订单行锁等待超时)→ 审计 sgpay.mismatch.raiseFailed(改前 .catch(() => {}) 静默)
  └─ 同号同额的重发是 SGPay 正常重试,**不留痕不告警**(正常的不许黄)
```
`DepositOrder.metadata` 的**唯一写入口**是 `depositMetadata.patchDepositMetadata`(锁内读改写)——
建单/重试/轮询退避此前都是「调用前读、返回后整包盖」,HTTP 往返期间回调先到账会把入账证据整包抹掉。

文件:`sgpaySpec.ts`(口径纯层)、`sgpaySign.ts`(签名)、`fiatPay.ts`(租户配置)、`sgpay.ts`(HTTP)、
`sgpayCallback.ts`、`sgpayPoll.ts`、`fiatAlerts.ts`(告警)、`depositMetadata.ts`(metadata 唯一写入口)、
`fiatMismatch.ts`(「金额不符」打标 / 审计 / 建单唯一出口,T10b,见 flows-recon.md)。
E2E:`scripts/e2e-fiat-sgpay.ts`(本地 stub 打桩)· `scripts/e2e-fiat-mismatch.ts`(金额不符单一出口)。

**加密链上入账(`creditCryptoTransfer`)的幂等键 · TRON 按回执逐笔入账**(2026-09-29,战役「对账优化」T8i,D-625):
```
EVM(扫链 / 重扫):键 = 交易号:日志序号(节点日志自带)· 原防重组闸:同交易 + 同地址 + 同金额已入账 → 跳过(不变)
TRON(扫链 scanTron / 重扫 rescanTron,共用 tronDepositIntake.intakeTronRows):
  TronGrid 按地址查的行**不带事件序号** → 只当线索「这笔交易里有给本地址的钱」
  ├─ 本地址本合约下这几行都已有着落(新键 / 旧键的**已入账**单,按金额计件)→ 不拉回执,记「已入过账」;
  │   **失败留痕单(新旧键都一样)不算着落** —— 每次重扫都拉回执交给入账函数按**当前**最低额判,最低额调低后同一张单 FAILED → CREDITED(r2 返修)
  ├─ 否则过 tronThrottle → /wallet/gettransactioninfobyid(不取链头)→ 回执 log 解析(tronRead.tronTransfersOfLogs,
  │   与出款确认 matchTronTransfer / readTronTx 同一份)→ 每条「本合约 + 收款方 = 本地址」各调一次入账,键 交易号#回执下标,
  │   订单 logIndex = 真实下标;**新键格式刻意与旧的 交易号:数字 不同**
  ├─ 回执拉不到(非 2xx / 查无此交易 / 交易号对不上 / 日志解析失败)→ 这几行不入账、该地址算没翻完、**游标不推进**(DEP-5),绝不退回 交易号:0
  └─ 回执里找不到 TronGrid 报的那笔 → 不入账 + 运维告警(不卡游标)
  入账事务内(tronDepositSpec.allocateTronTx,输入 = 同交易号全平台的单 + 各单入账分录的玩家那一腿):
  ├─ 先取「按交易号」advisory 锁(与人工补记 txHashGuard 同一把)—— 新键与人工补记的旧键不相撞,靠这把锁互斥
  ├─ 被串过的旧单(**旧键**已入账 / 已冲正却留着 skipped=below_min;或单上玩家 ≠ 分录玩家)→ **整笔不自动入账** + 运维告警
  │   (新键单留着这个标记 = 最低额调低后被同一笔钱改成已入账,正常路径,不算串单)
  ├─ 新键单 交易号#i:认领回执第 i 笔(形状对不上 → 整笔拦下)
  ├─ 旧键已入账 / 已冲正单(含人工补记填错下标的):按「同地址 + 同合约 + 同金额」按件数抵掉回执里下标最小的未认领同形转账
  │   → 抵掉的跳过(= 已入账);**一张旧单找不到可抵的转账 → 整笔拦下**(金额 / 地址对不上,不猜)
  └─ 其余入账 —— 历史上被吞的第二笔,修好后重扫碰到时自动补入账(PO 定 A)
  低于最低额的留痕:旧键失败单也参与抵扣(不重复留痕);入账那一步不抵(最低额调低后按新键入账,旧失败单保持失败)
所有路径:命中的失败留痕单与本笔不是同一笔钱(地址 / 金额 / 合约任一不同)→ 不改写它、不入账、告警(failed_order_mismatch)
  —— 旧键时代「A 的低于最低额留痕单被 B 的钱改成已入账、A 收到到账通知」就是这里
人工补记:仍用旧键 交易号:填写的下标,链上哈希全平台只入一次(不放开,PO 定 A)
```
告警走 `opsAlert.fireAlert`(键 `deposit-chain-blocked:<链>:<交易号>` / `deposit-tron-receipt-mismatch:<链>:<交易号>`,按交易号节流);
玩家重扫结果里被拦下的记进「其它跳过」,不说成「已入过账」。EVM「同交易 + 同地址 + 同金额」第二笔仍会被原防重组闸吞(形态窄,进 roadmap 任务池)。
E2E:`scripts/e2e-deposit-tron-multi-transfer.ts`;单测 `test/tronDepositSpec.test.ts`。

注意:**改充值入账逻辑,必须同时考虑奖金触发**(immediate 投递挂在 credit 之后;
旧 applyDepositBonus 直调已随双轨退役删除,2026-07-24)。

## 提现

> **提现只有链上出款这一条路。** 租户在「资金托管 → 提现 → 开放提现的网络」一条都没勾时,
> 玩家提现页整页显示「暂未开放提现」,接口也直接拒 —— **不建单、不冻钱**(2026-08-10)。
> 原来这里还有一条「只选到账币种、不填地址」的旧路,它建出的单子 `network=null`,
> 而 `approveWithdrawal` 只认链上出款,所以运营既批不了也只能拒;玩家那一侧看到的是
> 「申请已提交」+ 余额被冻,页面上却没有填地址的地方。已整条删除。

```
申请: POST /api/wallet/withdraw  → **出款网络已开放?**(否则整单拒) → 地址白名单校验 → 校验支付密码 → 限额校验 → 扣手续费 → 即冻结
  ├─ 地址白名单(assertWithdrawableTo,仅当租户 withdrawal.whitelistOnly 开):toAddress 必须是本人该 family(EVM/TRON)已绑定的地址,否则拒。地址簿增删走 `/api/wallet/addresses`(加地址需支付密码);关闭时保持自由填地址
  │     ⚠️ **勘误(2026-09-20 T53)**:原文这里还写着「且过 addressCooldownHours 冷静期」—— 冷静期**已经不在这个函数里**了(见下一行),
  │     这一处现在只判**白名单成员资格**。它是 `assertWithdrawableTo` 在全仓的唯一调用点,别跟着冷静期一起删
  ├─ assertWithdrawalLimits(路由预检, UX 早失败): **先判活动出款条件**(evaluateHolds: 打码没打够 / 时间锁没到 → 直接拒, 拒绝话术说得出还差多少或什么时候可以)→ 单笔最小/最大 → **收款地址黑名单** → **新地址冷静期** → 每日额度/每日笔数(tenant.config.withdrawal, 0=不限)
  │     **收款地址黑名单**(2026-09-21 T51,PRD `2026-09-20-withdrawal-address-controls` §3.2;2026-09-22 拆成独立页「提现地址黑名单」`/admin/withdrawal-blacklist`):本租户运营登记的地址(表 `BlockedWithdrawalAddress`,
  │     **每租户各一份、无到期无状态列,在表里 = 被拉黑,删行 = 移除**)。本笔的 `(family, address)` 命中 → **硬挡**,话术「该收款地址暂时无法使用,请联系在线客服」(**不说「黑名单」三个字**)。
  │     ⚠️ **闸序承重:排在冷静期之前**。排在后面的话,「既在黑名单又是全新地址」会先被告知「等 24 小时」(等完了仍然提不了),而冷静期的「自动记入地址簿」已经把它写进了玩家的地址簿。
  │     **规范化只有一个函数**(`blockedAddressSpec.normalizeAddress`:EVM → checksum、Tron → 去空白 base58):后台添加、提现闸比对、绑定门比对、移除全走它 —— 各归一化一遍的形态是「运营拉黑了,玩家换个大小写照样提得出去」。
  │     **第二道门**:`addAddress`(绑定进地址簿)同样拒绝,话术同一句(照 `internalDepositAddressReason` 的位置:规范化与内部充值地址门之后、写库之前)。
  │     **留痕**:添加 `withdrawal.address_block.add`、移除 `withdrawal.address_block.remove`(各与写行 / 删行**同一事务**,`metadata`:地址 · 原因 · 操作人);
  │     被拦的提现尝试写被拒审计 `withdrawal.address_block.rejected`(带玩家 id 与地址,尽力而为、不抛)。**不落风控标记**(PO 选);**移除不走放松审批**(黑名单是表里的行,不是配置叶子)。
  │     **与日限额同待遇**:放在 `assertWithdrawalLimits` 里(`if (args.tenant)` 之内),继承「不传 tenant 就整条跳过」的旧缺陷,靠类型层必填的 `family` / `address` 与生产路由必传 tenant 的守卫兜底。
  │     后台增删:`/api/admin/withdrawal-rules/blocked-addresses`(GET / POST / DELETE,`settings.manage` + 仅租户侧);页面与接口读侧同一个 `listBlockedAddresses`。
  │     **新地址冷静期**(2026-09-20 T53,PRD `2026-09-20-withdrawal-address-controls` §3.1):`withdrawal.addressCooldownHours`,**默认 24 小时、与白名单无关、对没显式配过它的租户也生效**;显式写 0 的租户保持关闭。
  │     判据不是「绑了多久」,是「**有没有在未失败 / 未取消 / 未驳回的提现里用过它**」——用过 = 已认可,直接放行(删了再加回来仍算认可)。
  │     没用过又不在地址簿里 → **先往地址簿写一行(label「首次提现自动记入」,createdAt = 现在)再拒**,那一行的 createdAt 就是冷静期起点;
  │     已有行但没到点 → 拒。拒绝话术带**租户时区的具体开放时刻**(与密码重置冷静期同一个 `formatTenantMoment`),**拒绝的尝试不留提现单**(不进日限额)。
  │     ⚠️ **写那一行只发生在路由预检那一次**(不传事务 client 的那次,用 base prisma);事务内那次(传 `client: tx`)**只读**——
  │     写进提现事务的话,后面任何回滚都会把「第一次提到它那一刻」一并抹掉,表现是冷静期每次重新起算、零报错。写失败一律按拒绝处理(fail-closed)。
  │     判定口径在纯层 `withdrawalCooldownSpec.ts`(无 IO、有单测),取数在 `withdrawalAddresses.ts`(`isAddressAcknowledged` / `recordFirstWithdrawalAddress`);
  │     地址簿列表接口 `/api/wallet/addresses` 随每行下发「冷静期中 + 开放时刻」,与拒绝话术共用同一份判定与同一个时刻写法
  │     **出款条件只在这一处挡人**(2026-09-11)。它是提现的唯一 choke point, 另开一条判定就是两套口径;
  │     **人工稽核那一档永不硬挡** —— 它只把这笔提现推进人工队列(下面 evaluateWithdrawalRisk 那一步), 做成硬挡会让完全合规的玩家提不出钱
  ├─ computeWithdrawalFee: fee=金额×feePercent+feeFixedUsd; 到账按 net=金额−fee 折 crypto
  ├─ requestWithdrawal(单事务): pg_advisory_xact_lock(租户,用户) 串行化 → 事务内**权威**日限额复检(计 PENDING/PROCESSING/COMPLETED, 防 TOCTOU)→ 账本 USER −amount(全额)/ EXTERNAL +amount (JournalType=WITHDRAWAL); fee/net 记 metadata
  ├─ **四道必须到场的判定**(提现接口那一段收集,2026-09-18 风控整改 T06;清单 = withdrawalRiskVerdict.REQUIRED_WITHDRAWAL_CHECKS):
  │   ① evaluateWithdrawalRisk(withdrawalId): 大额 / 无充值即提现 / 过账套现 / **拆单**。**先判后写**:四条规则全部判完(只读)得命中清单,
  │      再逐条「待审标记 metadata.riskReview → 风控告警 → 通知运营」(**告警走案件累加**, 打标不去重);某一条写失败不打断其余的写入, 收进写入失败清单
  │      四条都是**行为型**(2026-09-19 批 2;拆单 2026-09-20 批 5 T52 加入):告警侧一人一类一个未结案件, 原来各 60 分钟的去重窗已退役;待审标记那一半一个字没动 ——
  │      去重的是告警, 标记一旦被吞掉这笔就像没命中一样(原注释已写明, 案件累加不改这条)
  │      **拆单检测**(2026-09-20 批 5 T52,PRD `prd/2026-09-20-withdrawal-address-controls.md` §3.3):同一玩家在窗口 [此刻 − windowHours, 此刻)(默认 24 小时)内、状态未失败 / 未取消 / 未驳回
  │      (= PENDING / PROCESSING / COMPLETED,驳回落成 CANCELLED)的提现笔数**含本笔**达到 minCount(默认 5 笔)→ 转人工(严重度 MEDIUM,落 split_withdrawal 案件,不拒绝玩家,提现进「审核中」)。
  │      只数笔数不看金额;租户配置 risk.splitWithdrawal { enabled(默认开), minCount(≥2), windowHours(1–168) },口径全在纯层 splitWithdrawalSpec(哪些状态算 / 窗口 / 含本笔 / 夹值上下限,读侧夹值与 PUT 的 zod 同一组常量);
  │      「含本笔」显式传本笔单号(行里读不到本笔也补上,库时钟比调用方快几秒时不会把第 5 笔数成第 4 笔);冷静期 / 黑名单 / 额度的拒绝发生在建单之前、不留提现单,所以不进计数;
  │      **判定只在 evaluateWithdrawalRisk 这一处**(不进 assertWithdrawalLimits —— 那里是硬挡),是 withdrawal_rules 检查的又一条命中项,**不新增必须到场项**;规则被租户关掉时照样报到并报通过
  │      过账套现(充值后投注不足)的「已投注」:下注侧各聚合与三方退款回查共用同一个时间窗 [窗口起点, 此刻) —— 同一笔注要么同时进下注与退款扣除、要么都不进(2026-09-18 风控整改 T01)
  │   ② evaluateMultiAccount: 命中只落 multi_account 标记、算通过;**抛错算转人工**
  │   ③ markPromoReview(withdrawalId): 该玩家背着活动的「人工稽核」义务(evaluateHolds 的结论)→ 同样打 riskReview 并把原因写成「参加了活动「X」,按活动设置需要人工稽核」
  │      原因累积在 metadata.reviewReasons(jsonb 去重数组)—— 一笔单子可能同时命中风控与活动两类, 只留一条会让运营看不到另一半
  │   ④ 高风险档强制人工(forceReviewHighRisk 开且 riskBandOf=high → 打 high_risk_user);**租户关着 = 报到并报通过**, 不是缺席
  │   每道产出「通过 / 转人工 / 出错」;任一道缺席、出错或转人工 → 本笔判定结果 = 转人工(纯函数 composeWithdrawalVerdict)
  └─ 兜底原因: 有判定出错 / 缺席, 或有任何一条标记 / 告警写入失败(含标记改到 0 行)→ 补写**一次** risk_eval_error(它自己写失败仍吞, 放行已不依赖它)。
        写入失败**不改变判定结果** —— 命中了本来就转人工;条数交服务状况页(T07 接)
放行判定: maybeAutoApproveWithdrawal(verdict 必传)—— **只认本笔判定结果**:结果不是「通过」直接 PENDING;通过之后仍要 未打 riskReview(第二道保险)且 autoApprove 开 且为加密链上出款(network≠null)且 ≤ cryptoAutoApproveMaxUsd → 自动放行; 命中风控者保持 PENDING 进人工审核
           (2026-09-18 前放行只看库里那格 riskReview —— 标记写失败被 .catch 吞掉的单子看起来和没命中一样, 会被自动打款)
           (network=null 的单子新路径已不会再产生;判定与 approve 里那道闸都保留,**存量单据**仍要靠它们挡住「假成功」)
审核(仅命中风控的): POST /api/admin/withdrawals → approveWithdrawal / rejectWithdrawal
  ├─ 原子抢占: 事务内 updateMany where status=PENDING(count!==1 报已处理)→ 并发 approve/reject 不双花
  ├─ 被打标(riskReview)的提现: 队列显示「需审核」徽标, approve 需 ackRisk 二次确认, 放行后清标记(riskReview=false + 写 riskClearedBy)
  │    队列「风控」列三档(2026-09-18 风控整改 T05,口径单源 adminWithdrawalList.withdrawalRiskMark):待审「需审核」· 曾被标记「曾标记」
  │    (悬停与详情抽屉写「由 X 放行」/「未放行」+ 全部原因 reviewReasons)· 从未标记「—」;拒绝不清 riskReview,但单子已不在待审,归「曾标记」
  ├─ 通过: 加密→status=PROCESSING + payoutStatus=QUEUED(入待打款队列); 法币/账本→COMPLETED
  │        **手续费入账**: 若 feeCents>0 → EXTERNAL −fee / HOUSE +fee (reason=withdrawal_fee)
  └─ 拒绝: 退回全额 USER +amount (reason=withdrawal_rejected)

风控告警处置(POST /api/admin/risk action=resolve,账本效果:无):处置结论必填(前端置灰 + 服务端 400)·
  **已处理的告警不可再处理**:条件更新 where status=OPEN,改到 0 行 → 409「该告警已被处理」,原结论不变;两个人同时点只成一个;
  审计只在真的改到那一行之后写(2026-09-18 风控整改 T05)
  **风控接口租户专属**(2026-09-21 T43,决定 8):`api/admin/risk/**` 每个 handler 都走 `adminScope(…, { tenantOnly: true })`,平台账号一律 403(原来平台可读 / 处置任意租户的案件,该放行随之去掉);
  平台看风控只有服务状况页「风控健康度」块 —— 各租户未结 / 未结高危 / 超时(未结超 24 小时)三个计数 + 「风控巡检」状态,不含案件内容,超时只显示、不催办、不触发黄灯(读侧 `riskHealth.riskHealthOverview`,两次 groupBy,登记在 `crossTenantSweeps`)

加密链上出款(方案 T · app 层零私钥 · 金库私钥在 signer 层, 承接 PROCESSING+QUEUED; EVM + Tron):
  ├─ 网络可选性: availablePayoutNetworks —— EVM 恒可; TRON 需该家族握手 verified + 已设 payoutSecret(否则不给玩家选)
  ├─ 地址校验按 family: EVM=ethers.getAddress(checksum); TRON=base58check(tronRead.isValidTronAddress)
  ├─ 确认(payoutWatcher)按 family: EVM=getTransactionReceipt+日志; TRON=TronGrid gettransactioninfobyid(纯只读)校验 合约/收款方/金额≥net/确认数(tronRead.getTronTxConfirm)
  ├─ 探针(payoutProbe)按 family: EVM=getLogs; TRON=TronGrid 查收款方近 net 入账(tronRead.findTronTransferTo)—— stale 重领防重复打币
  ├─ txHash 形状按 family 判(fundsMath.TX_HASH_SHAPE): EVM=0x+64 hex; **TRON=64 hex 不带 0x**
  │   —— 2026-08-12 前两侧都只认 EVM 形状,Tron 单据回填必被拒:钱已上链而单子停在排队中,
  │   而重打就是打两次。后台输入框按所选网络给不同提示/占位符,判定与服务层同一份
  ├─ 出款执行: M1 手动回填 txHash(EVM+Tron 均可); M2 signer 自动签发(EVM + **Tron TRC20 均已实现**,`payout-signer.mjs`;Tron 用原生 TronGrid triggersmartcontract + secp256k1 签名,无 tronweb 依赖)
  ├─ claimQueuedPayouts: signer 原子领取(payoutClaimedAt TTL 防双签; **首次领取写 payoutFirstClaimedAt,只写一次**); **stale 重领前链上探针**(payoutProbe.findExistingPayoutTx: 只认金库发出 + **时间/块高下限锚在首次领取**(EVM 二分块时间戳,取不到不认领)+ **txHash 未被本租户其它提现占用**,2026-09-04 验收 D1)命中已广播→恢复标 SENT 不重发; 每单随带 **rpcUrl 下发**(租户后台「资金托管」配的该链 RPC→平台 env 兜底; signer 本机 RPC_URL_* 优先; 归集清单同口径, 2026-09-02)
  ├─ **广播前失败链路(PRD 2026-09-03 payout-reliability)**: signer Phase-0 预检金库**双币**(原生币付手续费 + 出款币付本金,
  │     不够→release+具体差额原因,不广播);release 计次(claimedAt 旧值条件原子防双计)+ 退避(5min×n,claimQueuedPayouts 过滤 payoutRetryAt)
  │     + 原因落 metadata.payoutFailNote;**5 次耗尽(约 20 分钟)→payoutStatus=STALLED**(2026-09-03 PO 从 15min×3 调成 5min×5:主因「金库空了」不会自愈,早叫人比多等更值)(钱未动未退款,≠FAILED 已退款);
  │     STALLED: 告警 payout-stalled(持续条件,detail 带最近原因)+ 提现审核页「重新打款」(retryStalledPayout 清计次回 QUEUED,
  │     走全部既有闸不强制发)或退回(failPayout 收 STALLED);玩家侧仍显示「打款中」(status 不变)。
  │     偿付每日轮加前瞻: checkPayoutFunds 按 QUEUED 需求(只算 QUEUED)对照金库双币余额→payout-funds 告警
  ├─ markPayoutSent: 原子 QUEUED/STALLED→SENT + txHash(至多广播一次; 收 STALLED 是探针恢复路径); signer 广播成功后永不 release
  ├─ confirmPayout(payoutWatcher 校验 to/token/amount≥net + 确认数后): SENT→CONFIRMED + status=COMPLETED(**无额外过账**, 资金申请时已离开)
  ├─ **打款存疑·待核实(PRD 2026-09-11 payout-disputed)**: 监听发现一笔 SENT 单对得上的转账全都已确认过别的提现(confirmPayout 返回 taken)
  │     → markPayoutDisputed: SENT→DISPUTED **只做一次**(不动钱 / 账本 / 哈希;payout_transfer_contested 告警一单一条、先去重;payout-disputed:<slug> 持续告警);此后监听不再碰它
  │     出口只有运营的三个按钮(withdrawals.review,提现审核页「核实处理」):
  │     · 核实并退回 refundDisputedPayout: 原因必填 + 必勾「未经金库以外的方式付过」+ 三道闸 —— ① 哈希仍绑在本租户另一笔 CONFIRMED 上
  │       ② transferOwnership 按链上金额判归属(occupier / 同玩家同地址同金额 fungible 放行;self / unclear 拒)③ 探针「不少于」无未占用候选(有 → 拒并回显候选;查不了 → 拒)
  │       → postPayoutRefund(与 failPayout **同一份账本效果、同一个幂等键** withdraw:payout-failed:<id>)+ 哈希挪进 metadata.disputedTxHash + 同类告警一并关闭
  │     · 核实已打款 repointDisputedPayout: 新哈希当场查链(payoutChainCheck.readPayoutTx:进块 / 成功 / **金库发出** / 收款方 / 币 / 金额 ≥ 净额)→ DISPUTED→SENT,监听常规确认到账(到账时关同类告警)
  │     · 标记已付 markDisputedPaid: 登记付款证明(链上:哈希当场核对、确认数够、发出方不限、绑 payoutLogRef;链下:凭证号 / 付款时间 / 付款方 / 说明;付款时间按**租户时区**解释、存 UTC 时刻,晚于此刻不可选(T26))
  │       **不走审批**(PO 2026-09-11)→ CONFIRMED + COMPLETED,**账本不动**(钱在申请时已离开);列表常驻「人工标记已付」
  ├─ **探针三态 + 两个方向的金额口径(同批)**: findExistingPayoutTx 返回 unknown | scanned(全部候选,新的在前),结论交 payoutDisputeSpec.decideProbe:
  │     超时重领只认**等额**、查不了本轮不派(noteProbeHold,内容没变不写库);failPayout 等额未占用 → 恢复 SENT、只满足「不少于」→ 拒并回显、查不了 / 没钉币 → 拒(原来当成没付过直接退)
  ├─ **confirmPayout 写库前预查 payoutLogRef 占用**:预期内的「已被占用」不再靠撞唯一约束判(Prisma 会把被捕获的 P2002 也打成 prisma:error,本机九天两万多条);P2002 分支保留兜并发
  ├─ 对账页「已广播未确认」线 = 超 30 分钟的 SENT **或** DISPUTED(payoutStuck.stuckSentWhere);出款监听的诊断话内容没变不写库 —— 否则 updatedAt 每 15 秒被刷新,这条线永远算不满时长
  └─ failPayout(仅 QUEUED/STALLED 未广播 / watcher 证明链上 revert;**原因必填**,T19): **退款** net EXTERNAL→USER + 手续费 HOUSE→USER, 全额回 USER (reason=payout_failed);
        退款前对**已被领取**的 QUEUED/STALLED 先链上探针, 命中已广播→恢复标 SENT 不退款(防边广播边退款)
```
**埋点副作用**(2026-08-02 小补,与账本无关、失败不影响资金):申请时发 `withdraw.requested`;
四个终态收口点各发一条 `withdraw.resolved`(`APPROVED` / `REJECTED` / `PAID` / `FAILED`)。
**一律在事务外用 base client 发** —— 埋点写失败不能带崩一笔真钱操作,也不能因事务回滚
留下一条"结局已发生"的假事实;抢不到状态的那一次(重复失败/重复确认)不补发。
payload 只带金额与链名,**不带收款地址与链上单号**(事件表只追加,身份线索写进去收不回)。
接线由 `scripts/e2e-withdraw-tracking.ts` 行为验证钉住,不是源码 grep。

文件:`src/lib/withdrawals.ts`、`src/lib/payoutProbe.ts`、`src/integrations/payoutWatcher.ts`、`src/lib/tronRead.ts`(Tron 只读)。审核/放行是**租户自己的管理员**(`adminScope('withdrawals.review', { tenantOnly:true })`);跨租户越权才需 `isPlatform`(见 isolation rule)。**并发资损防线**(FOR UPDATE 锁 + 复检 / advisory 锁 / 链上探针)见 `.claude/rules/money-and-ledger.md` 与 CHANGELOG「资金核心审计」。

## 归集(sweep · 纯 signer 侧,不触账本)
```
目的: 把分散在各玩家充值派生地址上的资金,汇集到出款金库钱包(喂 M2 出款余额)。
执行方: 租户 signer 侧工具(持种子/账户级 xprv),app 不参与资金动作。
  ├─ 回报/补录入库 **txHash 与 tokenContract 一律小写归一化**(2026-09-04 验收 B1/B3);存量由每日验真轮开头 normalizeSweepTxHashes 自愈(变体重复行标 MISMATCH 不删)
  ├─ GET /api/internal/sweep(与出款签名器同一套认证: slug + signer 密钥, 恒定时间比较 + 限流)
  │    清单 = 「真收到过钱的地址 × 网络 × 代币」+ 派生序号 + 国库目的地 + rpcUrl 随单下发
  │    口径共用件 fundedAddresses.ts(与偿付能力同一份; distinct 两维; 关链只打标不过滤 —— 存量仍归)
  ├─ signer 回头核对派生地址 → 阈值筛(SWEEP_MIN_USD)→ 先垫 gas → 签 ERC20 transfer(国库, 全额)广播
  ├─ POST /api/internal/sweep 回报 → 归属校验(to∈国库 · from∈真收到过钱的地址, EVM 不分大小写)
  │    → SweepRecord 一行, status=PENDING(幂等锚 tenantId+network+txHash+tokenContract, 合约转小写)
  ├─ 每日验真轮(挂偿付核对, sweepVerify.ts): PENDING 行按 txHash 查 receipt 逐笔核对
  │    → VERIFIED / MISMATCH(带原因 + 原因码); RPC 挂保持 PENDING。MISMATCH 进告警,
  │    同一事务里按原因码建一张 D03 差错单(链上核不到→theirs_missing 严重·金额不符→amount_diff
  │    一般·缺合约→field_diff 一般,T35);建单失败整体回滚、行留 PENDING 下轮重验,不出现
  │    「MISMATCH 无单」。归集页「处置」按钮(选原因+填说明)= 差错台「关闭」的一个特化壳,
  │    经 closeWithReview 走同一套判定(严重单转复核、另一人批准);acknowledgedAt 的写入/
  │    清空由差错单 applyClose/reopenException 在同一事务内做,归集页与差错台看到同一事实,
  │    告警据此恢复。大小写重复行(变体)直接在归一化那条语句里写 acknowledgedAt,不建差错单。
  ├─ 每日补录轮(仅 EVM): 按 to=国库的 Transfer topic 扫链(游标只推进到 head−确认数),
  │    from∈充值地址集合且库里无锚 → 补一行(VERIFIED / source='chain')—— 回报丢失与存量都捕得回
  └─ 读侧(2026-09-02 sweep-ops-page 起集中在「资金归集」页 /admin/sweep, 资金管理组):
       · 按链待归集: 每日核对轮把逐地址明细落盘 sweep-bychain 快照(链级 + top50, 失败链保留旧数
         只翻标记 —— 没查到 ≠ 0); **全站「待归集」展示只读这一个快照**(新页/对账页总数/平台偿付列,
         S1 单源 —— 重查后三处才是同一个数); 「重查这条链」按链异步触发 + 页面轮询, 每链 10 分钟节流
       · 归集状态: 累计已归集(排除 MISMATCH)/ 最后一次 / 待验真 / 验真失败 + 「处置」弹窗
         (选原因 + 填说明,经差错服务关单;显示关联差错单号,可点到差错台;对账页只留待归集
         总数行 + 提醒计数 + 链接)
       · 历次归集记录: **按批次汇总**(2026-09-03 用户拍板真批次): 签名器每趟生成 runId 随回报上传,
         主列表 (runId × 链) 一条(笔数/总额/验真三态汇总), 展开按需拉明细; 补录与无批次旧行归
         「未分批次」组; 分组分页在 DB 层(groupBy+skip/take)
       超阈值走告警通道(阈值三态: 托管页归集 Tab 配, 留空=平台默认 $1000 · 0=关; 判定挂每日偿付核对)
```
- **红线:归集绝不 `postJournal`** —— 充值到账时已记 `EXTERNAL−/USER+`,归集只是自有地址间搬钱(链上 EXTERNAL→EXTERNAL),对应用账本**不可见**;再记 = 重复计。
- **不问 app 拿私钥**:哪个地址有钱写在链上,signer 自己读得到;app 出清单与目的地、收回报留痕。
- 文件:`api/internal/sweep`(清单+回报)、`fundedAddresses.ts`(口径共用件)、`hdWallet.ts`(派生对称)、`scripts/sweep-signer.mjs`(signer 侧参考实现,EVM 与 Tron 均已实现;Tron 手续费 = 垫 TRX + fee_limit 兜底,能量质押链下手动、与出款同口径)。托管页的「归集地址清单」块与其接口已删(2026-09-03 用户拍板)—— 地址视角看「资金归集」页的下钻。
- 文件补充:`sweepVerifySpec.ts`(验真判定纯层,T35 加原因码 `SweepMismatchReason`)+ `sweepExceptionSpec.ts`(T35 新增,原因码→差错细类映射与差额计算,纯层)+ `sweepVerify.ts`(验真/补录执行层,取数可注入;MISMATCH 时同事务建 D03 差错单)+ `api/admin/reconciliation/sweep-ack`(T35 改写:收 `{id,reason,note}`,原因收窄到 3 个判断型码,找到或建出 D03 单后转 `reconCloseReview.closeWithReview`)。E2E:`scripts/e2e-sweep-verify.ts`(验真/补录本身,进聚合器)+ `scripts/e2e-sweep-exception.ts`(T35 新增,处置改经差错服务的 10 条行为,进聚合器)。
- 剩余:**Tron 归集真机验证**(代码 2026-09-03 已实现,一次真机没跑过 —— 需 Nile 金库 TRX/测试 USDT,与「Tron 出款真机」同一前置);Tron 补录不做(TronGrid 事件面与 EVM 不同,等有真实 Tron 归集流量再评估)。

## 投注结算(自研游戏)
```
POST /api/games/[game]/play → playGame()  (单事务原子)
  1. 账户状态校验(assertUserActive,事务内复检)
  2. 取 SeedState, nonce+1, 可证明公平判定
  3. 记 GameRound → 发注单号(锚 = 这一局的 id)
  4. 账本: USER −bet / HOUSE +bet            (JournalType=BET,reference = 注单号)
  5. 若赢: HOUSE −payout / USER +payout       (JournalType=PAYOUT,reference = 同一个注单号);推进 SeedState.nonce
  6. User.wageredPoints += bet(旧统计)+ User.vipXp += **有效投注**(注额×该游戏的有效投注系数, 仅 VIP 开启期; gamePlane.xpForBet → turnoverCoef)
  7. recordWagering(tx, bet)                 (推进活动打码, 见"奖金")
  事务后(best-effort, 不阻断游戏):
  8. evaluateBetRisk()                       (大额/高频告警, USD 归一化; 三方 walletBet 同样调;
                                              投注类命中固定"通知运营", 阈值/开关按 config.risk;
                                              大额投注 / 高频投注是**行为型**: 一人一类一个未结案件, 反复命中只更新, 10 分钟写入节流, 升级才重发通知
                                                (2026-09-19 批 2, 见下方「行为型风控标记 = 案件累加」一节; 勘误: 原写它们与大额中奖共用 24 小时去重窗,
                                                 那是 T01 的止血口径, 已随案件累加退役 —— **大额中奖仍是**那个口径, 它是事件型);
                                              判定出错不打断下注, 但计入「风控判定」信号: noteRiskEvalFailure 按 租户×环节 计数进 SystemState,
                                              服务状况页「风控判定」一行近 24 小时有出错即黄 —— 大额中奖 / 充值 / 退单 / 提现写入失败同一出口, 2026-09-18 T07)
  9. (推广佣金不在这里:2026-09-17 起按下线每日有效投注由 referral-daily 定时任务次日结算, 见"返佣")
  10. AnalyticsEvents.betSettled()           (领域事件, 带结构化结果; analytics/AI 地基, 见 ADR-18)
  11. materializeVipLevel()                  (VIP 经验跨门槛→物化升级, 只升不降, 发 vip.levelup;
                                              升级后逐级补发升级礼金 (旧级,新级], 幂等 by VipReward)
  12. accrueRealtimeRebate()                 (仅 realtime 分组: 打码×等级矩阵率, 日上限截断,
                                              领取制: 不触账本, 只累加 RebateSettlement.rebateCents
                                              + 同事务 emit rebate.settled(明细唯一数据源);
                                              玩家在返水中心满门槛领取才 EXTERNAL→USER(rebate_claim);
                                              日上限用 per-(用户,日) advisory lock 串行化, 零超发;
                                              日结分组走调度器 rebate-daily job)
```
> **步骤 10–12 谁来跑**:`engine.ts` 事务内只 emit `bet.settled`,**返水/返佣计提没有任何一条链路直调** —— 由 `promoSubscribers.ts` 订阅 `bet.settled`/`bet.placed`/`round.settled`/`lottery.settled` 统一做(2026-09-05 核过:`accrueRealtimeRebate` 的调用点只有它;推广返佣 2026-09-17 起不再逐注计提,改由定时任务 `referral-daily` 从注单表按天汇总)。自研与三方在这一点上**没有差异**,与 `change-map.md`「改下注结算」那行同一口径;在任何钱包里补一句直调 = 同一注计提两遍。
> 步骤 1 在事务内复检 `User.status`(`betGate.ts`):`getCurrentUser()` / provider token 校验都发生在事务开启前,风控冻结若落在请求中途,必须在这里拦下(TOCTOU)。三方游戏 `walletBet` 同样调。
> (责任博彩「自我排除 / 每日亏损限额」已于 2026-07-10 整体下线,见 `compliance.md` §4。)
> **注单号**(2026-09-10 T03;2026-09-11 T07 调顺序):第 3 步**先建局、再发号、再记账**,三步同一个事务(锚 = 这一局的 id);下注 / 派彩两行的 `reference` 就是这一局的注单号(PRD §3.5 · D-134 ②,同一笔注单两行同号是对的),T07 时幂等键没动。**幂等键 2026-09-11 改为 `bet:` / `payout:{游戏}:{服务器种子承诺哈希}:{nonce}`**:原来编的是「玩家 + nonce」,而轮换种子会把 nonce 清零,回到玩过的游戏就撞上轮换前那一局的键 → 整局回滚 + 500;带上种子承诺之后换种子就是新键(可证明公平的 nonce 语义不变,老分录的键不改,见 `scripts/e2e-seed-rotate.ts`)。发不出号整局回滚,玩家看到「下注失败,请重试」(不是 500)。号随 `playGame` 带出,下注接口返回 `roundNo`(16 位纯数字),结算条显示。详见下方「注单号」一节。
> **回应丢了怎么办**(2026-12-25):事务提交后回应可能到不了玩家,而接口**没有幂等键**,重发就是另一注。所以页面把回应分三种(`components/games/playRequest.ts`):有结果 / 明确拒绝(4xx + JSON,原文案)/ **结果不明**(断网、非 JSON、形状不对、5xx)。结果不明时只重新读取余额与「我的投注」并请玩家核对,**绝不自动重发**。
文件:`src/games/engine.ts`、`src/lib/{provablyFair,bonus,vipXp,referrals}.ts`。边际来自每游戏 `def.edgeBps`(P2 边际下沉,弃全局 houseEdgeBps)。
**三方游戏变体**:`integrations/{cryptogame,elitehubz}/wallet.ts` 的下注/派彩/退款动词(幂等 `ProviderTransaction`),下注动词内同样调 `recordWagering`,并同样走事务后 best-effort 链(风控/XP 升级);日结返水聚合也覆盖 `ProviderTransaction`。三方边际由 provider 定。

## 营销小游戏(幸运转盘 · 猜单双,2026-09-19)

PRD `docs/prd/2026-09-19-minigames-wheel-chohan.md` · ADR-53。与上一节同骨架、**刻意不同路**:

```
POST /api/minigames/<code>/play(限流 · 会话取租户)
  └─ playMinigame(src/games/minigames/engine.ts)
       事务外:参数校验 → 开关(tenant.config.minigames.<code>,未配 = 关)→ 租户停用 → 单笔上限
               → 最高派彩预检(整数:抽数 × 最高奖)→ getOrCreateSeedState → reportTzOf
       事务内(withTxRetry):SeedState FOR UPDATE → assertUserActive → nonce+1
               → 纯函数出结果(floatStream,第 0 块即 floatsFromHmac)
               → MiniGameRound.create → ensureRoundNo(MINIGAME)
               → postJournal BET(USER − / HOUSE +)→ 有派彩 postJournal PAYOUT(HOUSE − / USER +)
               → SeedState.nonce 推进
  └─ 提交后:evaluateBetRisk(整次总额)· evaluateBigWin(净赢 = 派彩 − 注额,≤0 不调)
```

- **账本效果**:`BET` / `PAYOUT` 两笔凭证,`reference` = 注单号,`metadata = { game, nonce, minigame: true }`;
  幂等键 `minigame-bet|payout:<code>:<serverSeedHash>:<nonce>`。转盘一次请求(1/10/50 抽)只记一笔下注、一笔派彩(每抽都有奖,派彩恒 > 0)。
- **不做**(PO 定「全都不计营销」):不写 `GameRound` · 不推进打码(`recordWagering`)· 不加 VIP 经验 / `wageredPoints` · 不发 `bet.settled` · 不 `materializeVipLevel`。
  所以日结返水 / 推广日结 / 亏损返现 / 活动提现门槛 / 营销补漏(都扫 `GameRound` 或 `bet.settled`)天然看不见小游戏。
- **读侧**:玩家交易记录(纯账本,自动出现,游戏名走 `minigameConfig`)· 经营报表 `adminReports` 补了 `MiniGameRound` 一源 ·
  画像 / 评级 / 玩家价值报表:价值侧按 `metadata.minigame` 排除,活跃侧 union `MiniGameRound` · 资金毛利桥 / 月度可结算 GGR 按账本自动含 ·
  后台「营销 → 小游戏」按天汇总与逐局列表 · 明细归档 180 天一并清理。
- **开关**:写入走 `PUT /api/admin/tenant` 的 `minigames` 块(`settings.manage`),两条路径登记为资金闸;关掉只挡新下注,历史与验证照常。

## 六合彩(投注池 + 手动开奖 + 多人审核 + 自动结算)
> 2026-09-21 起本节正文已拆到分册 [`docs/flows-lottery.md`](flows-lottery.md)(逐字搬出,内容未改;拆分原因是 `docs/` 单文件体积守卫,本文件超过 300 KiB)。六合彩的链路、账本副作用、开奖 / 审核 / 结算口径一律去分册看;本文件其余各节的写法与位置不变。

## VIP 打码返水(领取制)
> 旧「投注 × 庄家优势 × 等级返水%」逐笔返水已于 2026-07-12 随 VIP 重构下线(`rakeback.ts` 等全删)。「打码返水」(比例矩阵/阶梯 · 实时/日结)见 PRD `docs/prd/2026-07-12-vip-rebate-bonus.md`;**2026-07-13 起改领取制**(PRD `2026-07-13-rebate-claim.md`):
> - **计提不触账本**:实时=每笔下注事务后计提(per-(用户,日) advisory lock 串行日上限),日结=调度器 `rebate-daily` 每小时结算、回补 `BACKFILL_DAYS`(=3)个**返水开关开着的日子**幂等(开关整天关着的日子不占名额;一天里关过的时段不计,「今日已打」同口径;2026-09-17 PRD `switch-off-no-backfill`)——两者只累加 `RebateSettlement.rebateCents` + 在**同事务内** emit `rebate.settled` 事件(玩家返水明细的唯一数据源)。
> - **领取才入账**(`rebateClaim.ts`):可领取 = Σ(`rebateCents - claimedCents`),不过期;满门槛(`config.vip.rebateClaimMinCents`,默认 $10)玩家在返水中心一键领取 → per-(租户,用户) advisory lock + 锁行复检 → 一条 `EXTERNAL→USER`(reason `rebate_claim`)→ 逐行 `claimedCents` **increment 差额**(防并发计提增量被误标已领)。
> - **账本效果**:钱包只出现领取分录;EXTERNAL 返水成本时点=领取时,未领取部分为账本外应计(`RebateSettlement` 可查)。存量自动入账时代的行已回填 `claimedCents=rebateCents`(防双付)。
> `RebateSettlement.groupKey` 按模式前缀 `rt:`/`dy:`,同一场馆混配两模式互不覆盖。旧 `AccountType.RAKEBACK` 枚举值保留未用。
> - **页面上的「今日已打」**(返水页 / 游戏页阶梯标签 / 360 抽屉,2026-09-11 返水第二期):实时场馆读当天结算行;**次日场馆读实时汇总** `rebateAccrual.todayDailyVenueTurnover` —— 与次日结算**同一个函数** `aggregateDailyVenueBuckets`(只多传一个玩家条件),同一份注单同一份配置下逐位相同;两路**替代不相加**。取不到返回 `failed` 并写服务端日志,**不返回 0**。视图默认不算,返水页(`/api/vip?live=1`)与 360 抽屉显式要;VIP 页与 AI 客服不要。只读,不产生任何账本效果。
> - **返水明细的读侧有两条路,一份口径**(2026-09-12,PRD `2026-09-12-rebate-detail-page.md`):桌面端 `/rebate` 走 `/api/vip/rewards`(一次最近 **300** 条 + 前端翻页);手机端 `/rebate/detail` 走 `/api/vip/rebate/detail`(`(occurredAt,id)` keyset 游标,每批 40,**能拉到最早一条**)。两条都经 `rebateDetailFeed.rebateDetailRows` 取名、经纯层 `rebateDetailSpec` 算归属日 / 按天分组 / 当日汇总。手机端**只渲染「完整的天」**(还有更早数据时,最早那天先不画);而**最新那一天**永远只加载了一部分(不渲染它首屏就是空的),所以它的「当日 +$X」由服务端给**权威值** (`rebateDayTotal`,2026-09-12 PO 定:只按已加载行求和的话,玩家第一眼看到的今日返水偏小 —— 实测一天 200 笔的账号显示 $100 而真值 $500)。**那个合计走同一张事件表、同一个 `rebateDayOf`**,**不读 `RebateSettlement`** —— 计提表会被冲正减掉而明细里那一行还在,拿它当合计就会与「下面各行加起来」对不上。只算最新那一天、只在首批算(依据:`completeRebateDays` 返回的天里只有第一天可能不完整)。按场馆筛选走 `payload.groupKey`(无索引),因此每批带 30 天时间窗、最多挪 3 次,并用 `RebateSettlement` 跳过空窗;判「到底了」只认**该玩家最早一条事件的时刻**,不认 `RebateSettlement` 的 dateKey(两者在延迟结算跨日时差一天,拿它判会静默丢最后一行)。明细事件**永不归档**(`rebate.settled` 标着 `playerVisible`,`analyticsArchive.archivableTypes()` 跳过它)—— 这是「拉到全部历史」成立的前提。
> - **返水明细的名字**(2026-09-11,PRD `venue-name-vendor-only`):实时计提事件的 payload 多带 `gameCode`,明细实时行写游戏名(`gameNames.loadGameNames`);次日行写场馆名;场馆名取**当前**场馆表,场馆删了才用计提快照;撞名的筛选按钮补类别。算法在纯层 `rebateLabelSpec.rebateDetailNames`。

### 一笔注怎么算出返水(2026-09-07 起:按**场馆**定价,不再按五层继承)

**链路五步,顺序承重**(PRD `2026-09-07-rebate-venue-split` §3.3;实时在 `rebateAccrual.accrueRealtimeRebate`,
日结在同文件的 `rebate-daily` 结算段,**两条走同一串判定**):

```
① 归属   venues.venueOfGame → venueSpec.venueOf(纯层)
         优先级 games > subcat > game > vendor,恰好落一行或零行;**没有默认行**
         (`game` = 单游戏行:平台自研游戏每款一行,目录同步自动建,2026-09-08 PRD
          `platform-game-own-venue`。它夹在中间是两条约束压出来的 ——
          低于前两档 = 运营手工建的行仍能盖过它;高于 vendor = 否则它永远收不到游戏)
         归不到 → 不计提(fail-closed),不许兜进一个叫 default 的桶
② 系数   turnoverCoef.effectiveTurnoverOf(config, gameCode, betCents, { venueKey })
         有效投注 = 注额 × 系数。**两层**:逐游戏例外 > 该行的行价 > 默认 100%
         (2026-09-09,PRD `turnover-coef-by-venue`;旧平表兼容读成「全是逐游戏例外」)。
         `venueKey` 是**三态**:字符串走两层;**null**(归不到场馆)= 0(与 ①③ 同向
         fail-closed);**undefined**(没解析出来/查库失败)= 100%,那是临时故障不是配置状态。
         **从这一步往下 betCents 就是有效投注** ——
         费率、turnoverCents、阶梯门槛底数全用它,不许只乘进费率
         ⚠️ 顺序因此变了:**归属 ① 要排在系数 ② 之前**。**2026-09-09 已全部接线完毕**
         (T02 返水计提 · T04 奖金打码取值 · T02 `xpForBet` 一族 10 处落点),
         调用点不再传 `venueKey: undefined`。⚠️ **别再照抄那句「当前全传 undefined」** ——
         那是接线之前的过渡态描述,现在传 undefined 就是漏传,而漏传恒按 100% 算且不报错。
③ 排除   rebateVenueSpec.isRebateExcluded —— 命中就整注不进返水链
         (不是「按 0 费率算」:按 0 算的话它的流水仍会把玩家顶进更高一档)
④ 费率   rebateVenueSpec.venueRateConfig(block, venue.key) → rebate.rebateRateBps
         矩阵按 VIP 等级取列;阶梯按**当日该场馆有效投注**取档(PRD D-2)
         这一行没进价目表 → 不计提(**不是**费率兜底)
④′加成 promoBoost.activeBoostOf → promoBoostSpec.boostedRateBps(批 4b,2026-09-12)
         活动发的**加成额度**:在原费率之上额外加一个比例。**加在 `rebateRateBps` 里面**,
         所以实时计提 / 日结 / **玩家页**三处拿到的是同一个数 —— 在计提点各乘一次的形态是
         「页面说 0.5%、到账 0.75%」。多条加成**取最高不叠加**(PO 拍板)
         后台的**价目表**刻意不带它:那张表是配置本身的档位,与某个玩家无关
⑤ 封顶   rebateVenueSpec.dailyCapCentsFor(block, level) → rebate.applyDailyCap
         按 (用户, 租户时区当日) 跨场馆合计,advisory lock 内读-算-写
         **加成不能把封顶架空** —— 封顶仍排在加成之后
⑥ 核销   promoBoost.consumeBoostInTx(与落 settlement **同一个事务**,行锁内读-扣)
         扣的是**封顶之后**的实付差额(`封顶后的加成额 − 封顶后的原价额`)——
         按毛额差扣的形态是「被封顶截掉的那部分没发给玩家,却把运营的额度用掉了」。
         额度不够时**只给到用完为止**,并在同一次写里落 `USED` 终态
```

- **实际顺序是 ③ 排除 → ① 归属 → ② 系数 → ④⑤**(2026-09-09 T02 起;此前是 ③②①④⑤)。
  排除名单仍先短路,省掉一次乘法与一次查库;**对结果无影响** —— 排除命中就整注不进链。
  归属挪到系数之前是**必须的**:系数现在按场馆行取值,不先知道归哪一行就取不到行价。
  那次解析本来就要做(④ 要用),顺序反过来**不多查一遍**。
- **分桶键 = 场馆 key**(`rt:<key>` / `dy:<key>`)。运营在返水规则页看到的一行、玩家返水明细里的一行、
  这里的一个桶,是**同一个东西**。`groupName` 存场馆展示名快照,历史行不回填。
- **返水有自己的开关**(`config.rebate.enabled`,未配 = 开):**VIP 总开关关掉不再连带停返水**(PRD D-1)。
  等级仍取 `User.vipLevel` —— VIP 关着时那个值不再变动,矩阵取的是**冻结等级**那一列。
- **系数不回溯**:改系数不重算已计提的行(幂等锚 `RebateAccrualLog` 拦着重放)。
- **玩家侧三层**(`rebatePlayerView.ts`,纯层):一级类别 → 场馆行 → 费率。行 = 后台 `enabled` 的场馆行,
  **一行不多一行不少**;一级下没有任何 `enabled` 行时该一级整个不出现。
  ⚠️ **不许在展示侧另写一份费率解析** —— 费率一律经 `venueRateConfig` + `rebateRateBps`,与计提侧同两个函数;
  另写一份的形态是玩家页显示「看起来对的错值」,比不显示更糟。
- ✅ **打码贡献 2026-09-07 起也按场馆**(战役 T09,PRD §3.4)。取值口径 `wagerVenueSpec.ts`,
  配置块 `config.wager`(`byVenue` + `excluded`),写入走专用路由 `api/admin/wager-rules`(`games.manage`)。
  链路见下面「奖金打码推进」那一段。**它与返水共读同一个系数**,所以「同一笔注返水与打码同时减半」现在成立。
- ✅ **VIP 成长值 2026-09-08 也迁完**(战役 T12,PRD D-3):经验比例这个旋钮**整个取消**,
  `xpForBet` 改按「注额 × 该游戏的有效投注系数」算。**「同一笔注返水/打码/成长同时减半」
  自此整体成立** —— 三者共读同一个 `turnoverCoef`。系数 0 的游戏三样都不给。
- ✅ **系数本身 2026-09-09 改按场馆行定价**(战役「系数按场馆定价」,PRD `2026-09-08-turnover-coef-by-venue`):
  存储从逐游戏平表扩成 `{ byVenue, byGame }`(见 ② 的两层解析),配置面从游戏上架页搬到
  **`/admin/venues` 场馆页**(行价一列 + 下方「游戏例外」板块),游戏上架页那一列改**只读**。
  **新游戏落进已定价的行,零配置就继承行价** —— 这是平表天生做不到的那件事。
  **零迁移**:判别式靠形状(`byVenue`/`byGame` 是对象),旧平表原样读成「全是逐游戏例外」、逐位等价;
  ⚠️ 这条兼容读**要长期留着**,删掉的形态是存量租户的系数全部静默回落 100%。

### 改分类之后场馆归属怎么跟上(2026-09-09 T06)

**归属判定要求「游戏的一级 == 场馆行记着的一级」**(`venueSpec.rowMatches`,规则三种都要过这一关)。
一级可以被运营事后改,所以每次改分类都要把受影响的行跟着动。两类行**表现完全不同**:

| 行 | 唯一键 | 改分类之后 |
|---|---|---|
| 厂商行 `v:<厂商>:<一级>` | 带一级类别 | **自愈** —— 新一级下会建出一个新行收它 |
| 单游戏行 `g:<码>` | `(tenantId, gameCode)`,**不带一级** | **卡死** —— 既不建新行也不更新老行,那一款**永久未归属** |

「永久未归属」的语义从 2026-09-09 起是**三样一起归零**:不返水 · 打码 0% · **经验也不涨**,
且完全静默(后台那一行看着建得好好的、启用着)。

**对齐逻辑只有一份**:`venues.realignGameVenueRows`(把过期的一级对回去,失败不抛、计进 `failed`,
改动后自己 bump 场馆缓存)。**触发点有两类,少一类就是半好半坏**:

| 触发点 | 在哪 | 覆盖范围 |
|---|---|---|
| 聚合商目录同步 | `ensureAutoVenues`(24 小时一次,未配 EliteHubz 的实例根本不跑) | 全部单游戏行 |
| **运营改分类**(T06 新增) | `venues.realignVenuesAfterCategoryChange`,由 `api/admin/games/[code]/category`(PUT 平台 / PUT 租户 / DELETE 清除)与 `api/admin/games/category/bulk` **四支各调一次** | 这次改到的那几款 |

⚠️ **平台侧那一改要跑所有租户**:一级解析是「租户覆盖 > 平台指派 > 内置默认」,平台改的是
`GameCatalogCategory`,**没有自己覆盖的租户全都跟着变**;而平台操作员根本没有「自己的租户」,
只跑当前租户等于这条路一行都不对齐 —— 偏偏它是影响面最大的那条。

⚠️ **对齐失败不让改分类失败**(运营的正事是改分类),但**必须进回执** ——
接口回 `venueRealigned` / `venueRealignFailed`,游戏上架页把两个数说出来。静默的形态是
那几款继续未归属,而零信号。

### 删一级分类 / 删自建二级时场馆行怎么收(2026-09-14)

PRD `docs/prd/2026-09-14-category-delete-venue-cleanup.md`。起因:线上 test1 删了自建分类,按它建的自动行
`v:cryptogame:t_…` 留下,场馆页挂着一个内部编号组名且删不掉(同一形态第二次出现)。
更要紧的是删除那一刻游戏**换到另一行场馆、按那一行的价**,而回落行可能还不存在(= 未归属最长 24 小时)。

**两步**:`GET` 预演(`api/admin/game-categories/[id]` · `api/admin/game-subcategories?deletePreview=`)→ 运营在弹窗里看清单 →
`DELETE ?digest=` 确认。**没有指纹的 DELETE 一律拒绝**。

**判定**全在纯层 `categoryDeletePlanSpec.planVenueCleanup`(预演与执行调同一个):

| 名下的行 | 处理 |
|---|---|
| 自动 `vendor` 行(一级 = 被删分类) | 删 |
| `subcat` 行(二级被删,或挂在被删一级下被级联删) | 删(推翻旧 PRD 审查 #8 的「标已失效」) |
| `game` 单游戏行 | 一级对齐到游戏回落后的一级 |
| 手工 `vendor` 行 · `games` 行 | **拒绝删除** |
| 活动条件 `event.category` / `event.venue` 引用被删对象(eq / in / ne;草稿 / 生效中 / 已暂停) | **拒绝删除**(`≠ X` 删后对所有人成立)。**已结束的不挡**:终态改不了,挡了分类就永远删不掉,且它不再匹配事件 |

回落需要的 (厂商, 一级) 自动行**当场建**(只给「因这次删除失去归属」的三方游戏建:一级变了,或原来就落在被删行上)。
被删行在五块按场馆 key 记价的配置里的键一并删 —— 清单单源 `venueKeyedConfig.VENUE_KEYED_BLOCKS`,目录同步清孤儿键也读它。

**执行**(`categoryDelete.executeDelete`,一个事务):按租户 id 升序锁住受影响租户的配置行 → 锁内重算计划 →
有拒绝项 / 指纹不一致就拒(409)→ 删行 · 对齐 · `createMany({ skipDuplicates })` 建回落行并读回确认(事务里不许撞 P2002 再查)·
`updateTenantConfigInTx` 删配置键 · 删分类 / 二级 → 提交后刷场馆 / 租户 / 目录三份缓存 → 接口写审计(metadata 带删 / 建 / 对齐 / 清键 / 换场馆计数)。

**账本副作用:无**。场馆行只是「游戏怎么分堆」,删除不改任何人的余额;变的是**之后**的计提落哪一行、按什么价。
⚠️ 日结场馆在结算时才解析(`rebateAccrual`),删除当天、删除之前的流水整天按回落行的价结算(PRD §10 接受)。

指纹里**不含**「要新建哪几行」:回落行被目录同步抢先建出且同样没价时,删除照常成功;抢建的行若已定价,游戏前后价变了,指纹照样拦住。

### 手工「指定游戏」行的成员会**悄悄掉出去**(2026-09-09 T06,PO 拍板 B)

`rule='games'` 的行装着一份显式的游戏码清单,而 `rowMatches` 同样要求一级匹配 ——
某一款被改了一级之后就**掉出这一行**。

🔴 **掉出去比未归属更糟**:优先级是 `games > subcat > game > vendor`,所以那一款会落到
下一档能收它的行(多半是新一级的厂商行/单游戏行,而那些会自愈建出来)——
于是它**按另一个价继续发钱**,而「归属场馆」那一列还是绿的、一切看着正常。

**PO 拍板 B:不自动改手工行的一级**,改成把掉出去的那款标出来。理由:那一行是运营明确
指定的一批游戏,悄悄换它的一级等于替运营改了他的分组;而且一行可能装着多款,改后分到
不同一级就没法「一行一个一级」(PRD 冻结项)。

判定在纯层 `venueOverviewSpec.lostGamesRowMembers`(**判一级,不判「此刻归到哪一行」**——
后者会把运营自己禁用的行误报成掉出),数据由 `api/admin/game-plane/effective` 与归属**同一次**
算出来,两个信号面各取一个视角:场馆页那一列「掉出名单」是按行的数,生效值总览「手工名单」
那一列是按游戏的标记(**同一份事实翻出来的,不许各算一遍**)。
名单里那些接口看不见的码(彩种目录码、已被平台停用的三方)**一律不下结论** ——
对看不见的东西下结论得到的是一个永远为真的假警报,而一页里只要有一个永远红的,整页就没人看了。

### 五层继承的**残余**:现在只剩一支,别当死代码删(2026-09-08 战役 T13;2026-09-09 收窄)

三个旋钮搬完之后,T13 拆掉了五层链上**发放侧零消费方**的那些导出
(`gameXpBps` / `gameWagerBps` / `resolveRebate` / `REBATE_LAYERS` / `rebateRowKeys` /
`planeKeysOfRow` / `gamesWithOwnRebate` / `gameOwnRebate`),并关掉了 `config.gamePlane`
的写入口(那条 PUT 的 zod 与合并分支)。**数据没删**,从此只读。

⚠️ **勘误(2026-09-09,战役「打码实时读配置」T01/T02)**:本节原写「留下的**两支**各有一个真读者」,
第一支是「`resolveWagerBpsFromScope` + `WagerScope` + `PlaneKeys`,以及四个下注入口把 `gamePlaneKeys`
喂进 `recordWagering` 这条接线」。**那一支已经整条删除** —— PO 拍板「不管老格式」(PRD
`2026-09-09-wagering-live-config` §10 第 9 条),打码推进改读**租户当前配置**,v1 五层解析器
零消费方,连同 `resolveWagerContrib`(按 `v` 分流)、`AnyWagerScope`、`recordWagering` 的 `keys`
参数与四个下注入口那四次 `gamePlaneKeys` 查库一起删净。

现在**只剩一支**,它有一个真读者:

| 残余 | 谁在读 | 删了会怎样 |
|---|---|---|
| `rebateSource` / `effectiveKnob` / `rebateKeysOf` + 五层解析器与**层的先后顺序** | `scripts/materialize-venues.ts`(**可重跑**,对还没物化过的租户仍要跑) | 取不到「切换前是什么价」,PRD §3.8 那道「差异为零才许切换」的硬闸算不出来;顺序取错 = 搬错价而报告说「逐位相同」 |

⚠️ **`gamePlaneKeys` 本体仍然活着,别顺手删**:下注路径上一个调用点都没有了,但它还有两个真消费方 ——
`api/admin/game-plane/effective/route.ts`(生效值总览的归属原因)与 `scripts/materialize-venues.ts`。
`test/wagerLiveConfig.test.ts` ④ 逐个钉住。

⚠️ **这一支此前没有守卫**。T13 按纪律 ②″ 做证伪时当场撞到:把 v1 解析器的 `subcats` 那一层
整行删掉、或把自研引擎那行的 `keys: planeKeys` 改成 `undefined`,`npm test` **全绿** ——
五层链活着的时候有 live 用例顺带压着,链一删它就是唯一那条路、而它在裸奔。
补的那批断言在 `test/wagerVenueSpec.test.ts`;**其中 v1 五层与四个入口接线那些已随 T01/T02 删除**
(被验的东西没了),留下的是物化取值源那一半。
- ⚠️ **切换前必须先跑一次存量物化**(`scripts/materialize-venues.ts`),**顺序在部署新读侧之前**:
  读侧已经改了而存量配置没搬 = 配过返水的租户一分不计提、日返上限回落平台默认,**两件事都不报错**。
  步骤与硬闸见 `handover-deployment.md` §3。

## VIP 四件套礼金(升级/周/月/生日)
> `src/lib/vipRewards.ts`。全部幂等 by `VipReward` 唯一键 `(tenant,user,type,periodKey)`;每种礼金
> 独立配 `wagerX`(0=免打码直入 `EXTERNAL→USER`;≥1=建锁定奖金 `rewards.grantLockedBonus` required=金额×wagerX,
> 附游戏范围快照)+ `expiryDays`。金额/门槛按发放时刻玩家等级取值。发放即发站内信 + `vip.reward.granted`。
```
升级礼金  触发=下注结算后 materializeVipLevel 升级 → grantLevelUpRewards 逐级补发 (旧级,新级]
          periodKey=`L{级}`(终身一次,降级重升不重发)
周礼金    调度器 `vip-weekly` 每小时 tick;租户时区当天==weeklyStipendDay(默认周一) → 结算上周期
          [今-7, 今) **双门槛**(2026-09-05):本周期经验(`periodXpByUser`:三源下注行 − 回滚,逐游戏 × xpForBet,
          不读 User.vipXp)≥ weeklyXpThresholdCents **或** 本周期到账充值(`periodDepositByUser`:DepositOrder
          CREDITED 且 creditedAt 在窗内,REVERSED 不计)≥ weeklyDepositCents,任一满足才发;**门槛 0 = 不启用**,
          两条都 0 恒不发(`vipStipendSpec.stipendGate`)。periodKey=周期起始日;
          per-(租户,周/月)水位 SystemState `vip:<kind>:<tenant>` 存上次周期结束日,新周期与之重叠即跳过
          (改结算日「从下一周期生效」,不重复发;同日多 tick 也靠水位跳过)。
          **租户开关** `config.vip.weeklyEnabled`(未配=开):结算日命中且关着 → **先写水位=今天再返回**,
          关闭期间的周期开回来不补发(D-3);非结算日早返不动水位
月礼金    调度器 `vip-monthly`;当天==monthlyStipendDay(1–28,默认1) → 结算上月同款(门槛 monthlyXp/DepositCents,
          开关 `monthlyEnabled`);未达门槛不发不通知
生日礼金  调度器 `vip-birthday`;生日当天(租户时区)且 birthdaySetAt 满 birthdayMinSetDays(默认30) → 发;
          periodKey=年;02-29 生日非闰年按 02-28 触发
```
**「已发放」只认 `VipReward` 自己那一维**(2026-09-09,C3-25)。发放事务里还有别人会撞唯一约束
(记账的 `JournalEntry(tenantId,idempotencyKey)`、发放锚 `RewardGrant`、锁定奖金 `BonusGrant`),
而兜底 catch 原来只看错误码 —— **别的表撞了也被翻译成「已发放」**:一分钱没发,调用方按「跳过」计数,
不报错、不重试、服务状况页恒绿。现在按维度判(`uniqueConflictSpec.uniqueConflictOn`,纯层可跑),
**其余一律抛**,由三个巡检任务的 `fail.noteItem` 计进 `itemErrors` → `DEGRADED_OF['vip-*']` 在
服务状况页标黄并说清「N 个玩家该拿的这一轮没拿到」。合法重投不受影响(走事务外预查 + `skipDuplicates`,
根本到不了那个 catch)。守卫 `test/concurrencyGuard.test.ts` + E2E `e2e-rewards-concurrency`。
```
```
> 数据源:`GameRound.betAmount`(SETTLED)+ `ProviderTransaction`(BET − REFUND 按原注归日)+ `LotteryBet`(WON/LOST)按 (user, game) groupBy 汇总当期打码再乘每游戏经验比例;充值来自 `DepositOrder.creditedUsdCents`。
> 打码贡献 2026-09-07(T09)起**按场馆**;礼金未配自己的 scope 时回退租户全局 wager 快照
> (`wagerScopeSnapshot` → v2)。**发放侧仍然逐笔冻结快照,推进侧已经不读它的价目了**
> (2026-09-09 起实时读租户当前配置)—— 见下面「奖金打码推进」。

## 奖金打码推进(2026-09-07 T09 起按场馆;**2026-09-09 起实时读当前配置**)

⚠️ **勘误(2026-09-09,战役「打码实时读配置」)**:本节原写「发放那一刻**冻结一份快照**落在
`BonusGrant.wageringGameScope`,推进时**只读快照、不读活配置** —— 否则运营中途调低一档,
在途奖金的进度条会当场倒退」。**整段已被推翻。**
⚠️ **勘误(同上)· 那条理由查证后不成立**:进度是**累加器**,改配置不重算历史增量,进度条不会倒退
(PRD `2026-09-09-wagering-live-config` §1 逐条查证了三条旧理由,三条全不成立)。
唯一站得住的代价是「改配置会改变玩家**剩余**的打码门槛」,PO 拍板接受。

**现在的口径:发放侧仍然逐笔冻结快照(停读不停写),推进侧读租户当前配置。**
那一列在取值链上只剩一个用途 —— **判它是不是 `null`**。

```
冻结(5 个点,各钉一条守卫;写入侧一个字没改):
  promoExecutor ×2 · promoSweepExecutor · promoInvocationExecutor   → promoWagerScope()
  vipRewards(四件套礼金)                                            → wagerScopeSnapshot()
  形状 v2:{ v:2, venues:{场馆key:bps}, excluded:[游戏码], coef:{byVenue,byGame} }
  ⚠️ 活动里选「全部游戏」(ALL_GAMES)仍落 null = 全游戏 100%,一个字没改 ——
     那是运营显式选的档,改它等于替他改了活动条款。
  ⚠️ 这份快照的**价目从此没有消费方**,留着是「发放时规则长什么样」的历史记录。

取哪一份规则(wagerVenueSpec.wagerContribSourceOf,推进与玩家展示**共用这一个判据**):
  快照为 null            → grantAllGames     恒 100%,**一个字都不读配置**(活动的承诺)
  配置取不到(undefined) → configUnavailable 恒 100%,**故障兜底** + 一条 warn 信号
  其余一律              → liveConfig        读**租户当前配置**(v1 存量快照也走这一档)
  🔴 三档在返回值上一模一样(都可能是 100%),**只有那个标签能把它们分开**,不许合并。
  🔴 顺序承重:`null` 排在「配置取不到」之前 —— 反过来会把「活动承诺全游戏」报成故障兜底。

按当前配置算(resolveWagerBpsV2:系数 → 打码排除名单 → 场馆贡献):
  · 系数 0                → 0%(这款游戏整个不算流水)
  · 在打码排除名单里      → 0%(算流水、返水照返、打码不推)
  · 归不到任何场馆(null) → 0%(fail-closed,PRD D-11 c)
  · 场馆**没定过价**      → **100%**(⚠️ 与返水方向相反)
  · 否则 floor(系数 × 场馆价 / 10000)
  最终 bps 交给 scopedWagerStep 算「推进多少 / 消费多少原值」,并原样写进 WagerEntry.contribBps
```

🔴 **贡献比例必须逐笔奖金算,绝不许提到循环外**(PRD §3.3c′):同一个玩家的一次下注,
`recordWagering` 的循环里会同时有 `null` 快照(恒 100%)与其余(读配置)两种来源。
「反正都读配置了,提出去算一次」是个看起来完全合理的优化,而它会把 `null` 那一档吃掉 ——
一笔承诺「全部游戏都算」的奖金开始被排除名单卡住,**不报错**。`test/wagerLiveConfig.test.ts` 钉住。

**配置在打开下注事务之前解析好,当参数传进来**(`liveWagerConfig(tenant)` → `recordWagering`
的必填属性 `wagerConfig`)。`recordWagering` 除奖金行外**不发任何查询**,一次配置查库失败
绝不能回滚一笔真实下注。口径因此是「**下注那一刻**读到的配置」,不是事务提交那一刻 ——
并发改配置时正在途中的那一笔用旧值,这是唯一能同时满足「实时」与「不在事务里查库」的做法。
🔴 **不许**为了"更实时"而在 `recordWagering` 内部重读配置(§3.3e)。
四个下注入口各自解析:自研引擎 / cryptogame 钱包 / EliteHubz 钱包(三者在打开下注事务之前)、
六合彩结算(**整轮一次,在所有批事务之外** —— 结算是分批 × 逐(用户 × 玩法),放进去就是逐笔白发查询)。

**历史值不受影响**:每笔注的增量当场写进 `WagerEntry`(`progressCents` + 当时的 `contribBps`),
奖金进度是**累加器**、不重算,冲正 `reverseWagering` 读 `WagerEntry` 原样退回。
改配置只改**下一笔**怎么算。
⚠️ **`WagerEntry.contribBps` 从此只代表首次推进的比例**:`writeWagerEntry` 的
`ON CONFLICT … DO UPDATE` 只累加金额、不更新比例,而六合彩分批结算会让同一个锚跨批推进 ——
跨批之间配置可能已经改过。**不影响资金**(冲正用的是 `progressCents`,没有任何地方拿
`contribBps` 反算),但它是全库唯一一份「这笔注按什么比例算的」逐笔记录(PRD §7 风险①ᵇ)。

**场馆归属在下注那一刻现算**(`venueOfGame`),不冻结:运营把一款游戏挪到别的场馆行之后,
那款游戏的打码就该按新行算 —— 冻结归属会让挪行对在途奖金完全不生效。
归属的解析结果是**三态**:行 key / `null`(已解析,未归属 → 0%)/ `undefined`(没解析出来 → 这一维让开,按 100%)。
后两态分开是有意的:临时故障不该让那一笔的打码永久不推进,而它在后台一个信号都不会留下。
(六合彩那一处按游戏码缓存、整轮共用,查库失败落 `undefined`,一次抖动不带塌整批派彩。)

**已完成的奖金不会被重新判定**:`recordWagering` 的锁只捞 `status = 'ACTIVE'`,
COMPLETED / EXPIRED 根本进不来 —— 改配置动不了它们的状态与金额。

## 奖金生命周期
```
发放(锁定): rewards.grantLockedBonus()   ← 全站唯一的发放原语(2026-09-19 T19:旧的
                                             bonus.ts#grantBonusInTx / grantLockedBonusInTx
                                             已是 0 调用方的死代码,当日删除)
  └─ 账本: EXTERNAL −amount / BONUS +amount  (ADJUSTMENT reason=bonus_grant)
  └─ BonusGrant=ACTIVE, wageringRequired, sourceType/sourceRef
打码: recordWagering(tx, {amountCents, gameCode, venueKey, wagerConfig})  (挂在每次下注事务内)
  └─ FIFO 先旧后新;每笔奖金的贡献比例**逐笔算**:快照 null=恒 100%(活动选了「全部游戏」),
     其余=按**租户当前配置**(0%=跳过顺延)。详见上面「奖金打码推进」那一段。
     §3.5:有效推进=min(剩余×比例,还需),消费原值=推进÷比例(向下取整)
  └─ `wagerConfig` 与 `venueKey` 都由调用点在**开事务前**解析好传进来(两个都是必填属性,
     漏传编译不过);recordWagering 除奖金行外不发任何查询,一次配置/归属查库失败
     绝不回滚真钱下注(取不到 → 100% + 一条 warn 信号)
  └─ 推进 wageringProgress;达标 → 自动转入:
       BONUS −amount / USER +convert (+ 超 maxConvert 部分 EXTERNAL 没收)
       (ADJUSTMENT reason=bonus_convert) → COMPLETED
到期/取消: BONUS −amount / EXTERNAL +amount → EXPIRED/CANCELLED
  └─ 过期双保险: 调度器 job `bonus-expire` 每 10min 批量 `expireDueBonuses()`(全租户到期 ACTIVE grant)
     + 读时惰性 `expireUserBonuses(tenantId,userId)`(打开奖金面板时精确)—— 两者都经 `forfeitGrantInTx` chokepoint,幂等
  └─ **运营撤销** `cancelGrant(tenantId, grantId, { reason, actorLabel })`(2026-09-19 T19):
     **原因必填**(空 / 纯空白拒,抛 `BonusCancelError`);`bonus.cancel` 审计与没收**同一个事务**
     (`writeAudit({ …, tx })`)—— 审计写不进去,没收整体回滚、奖金还在玩家名下。
     被拒(没填原因 / 找不到 / 已结算)写 `bonus.cancel.rejected`(事务外尽力而为)。
     **过期没收不写这条审计** —— 它是系统按到期时间跑的,没有操作员
```
出款条件(2026-09-11):活动配了「出款」轨道的积木时,**同一个事务里**多落几行 `PromoWithdrawalHold`
  (`createHoldsInTx`,`createMany({skipDuplicates})` 作锚 —— 事务内唯一冲突会 ABORT 整个事务,
  所以绝不 create+catch)。义务挡的是**提现**,不是奖金本身:奖金照常打码、照常转入,
  而这个玩家的提现要另外满足打码 / 时间锁,或者进人工稽核队列。判定见「提现」那一节。

发放入口(**全部经 L3 规则引擎**,双轨已于 2026-07-24 退役):① 充值 `promoExecutor`(EVENT 规则,immediate 投递)② 手动 `grantByRuleInvocation`(INVOCATION 规则,`POST /api/admin/promo-rules/[id]/grant`)③ 返现 `promoSweepExecutor`(SWEEP 规则,见下)。(优惠码入口已于 2026-07 下线)
> 所有发放路径经 `rewards.ts` 的发放原语(`grantLockedBonus` / `creditCash` …,底下是 `move`)这个 chokepoint,**事务内**记一条 `AnalyticsEvents.bonusGranted`(领域事件,全路径覆盖不漏,见 ADR-18)。充值入账 `deposits.ts` 三处 credit 同理记 `depositCredited`(best-effort)。
> **手动发放的运营审计也在发放事务里**(2026-09-19 T19):`grantByRuleInvocation` 收一个 `audit` 参数,传了才写 `promo_rule.invoke_grant`(写不进去这一笔发放回滚);幂等短路(同 opRef 重投)与不传 `audit` 的脚本 / 夹具都不写。被拒(规则未生效 / 不满足条件 / 限领耗尽 / 预算不足)在路由层写 `promo_rule.invoke_grant.rejected`。
文件:`src/lib/bonus.ts`、`campaigns.ts`。

## 充值奖金触发(promoExecutor,L3 规则引擎)
> 2026-09-25 起本节正文已拆到分册 [`docs/flows-promo-trigger.md`](flows-promo-trigger.md)(逐字搬出,内容未改;拆分原因是 `docs/` 单文件体积守卫,本文件超过 300 KiB)。充值奖金触发的规则匹配、预算闸、发放链路口径一律去分册看;本文件其余各节的写法与位置不变。

## 周期结算类活动(SWEEP 规则,调度器自动结算)

> ⚠️ **本节原标题是「亏损返现」**,2026-09-20 起 SWEEP **有两个人群**,标题跟着改
> (PRD `prd/2026-09-18-deposit-sum-sweep.md`):
> · **`netLoss` 按周期净亏损** —— 亏损返现 / 救援金,下面整节描述的就是它;
> · **`netDeposit` 按周期净存款**(充值 − 提现)—— 「累计存款阶梯」,见本节末尾。
>
> 两者**只有基数那一步不同**,窗口、周期键、门槛、条件求值、发放、幂等**全部共用**。
> 人群名字在 `promoRules.POPULATION_PROVIDERS`(DSL 白名单)与
> `cashback.POPULATION_REGISTRY`(实现表)两处登记,**必须一一对应**
> (对不上的表现:运营在下拉里选得到,执行器取不到 provider,那条活动永远不发钱且零报错)。

```
runPromoSweepExecutor  ← 调度器 job `promo-sweep-settle` 每 1h 遍历 ACTIVE 租户
  对每条 ACTIVE 的 SWEEP 规则:
    按 spec.trigger.population 取 provider(netLoss / netDeposit),取上一**完整**周期窗口(见下「周期边界」)
    时间窗:windowNotStarted(spec, 那一期**起点**) || windowEnded(spec, 那一期终点) → 整条跳过,汇总 outsideWindow +1
      (只发整期都在活动内的周期,X21 · PRD `2026-12-22-promo-window-tenant-days.md` §3.3;outsideWindow 不进 DEGRADED_OF)
      → 各用户净亏 = Σ(bet−payout) [GameRound + ProviderTransaction + LotteryBet]
                     − 同期**已领取**返水 − 同期**已发放且未作废**的活动奖金
        三方那一源的 bet/payout 口径见「三方流水的净额口径」一节(providerTxnNet 单一定义)
        扣减那一半的口径见下「净亏的扣减项」
    人群门槛 trigger.minBasisCents(applyMinBasis 单一实现:净亏 ≥ 门槛才参与)
    conditions 求值(player.*)→ 金额 = min(净亏×percent, capCents)
    creditCash → EXTERNAL −/USER + 直接到账(无打码),并写假 BonusGrant 当锚
    grantLockedBonus → 锁定(需打码)
  幂等两层:组级 BonusGrant(campaignId, sourceRef=periodKey:userId)【对旧路径历史行也生效】
           + RewardGrant 键 promo:{ruleId}:{periodKey}:{userId}
```

**玩家页的「本期累计净亏 / 预计返现」**(X21b,2026-12-22;`promoPlayer.ts`,`/promotions` 与客服数据接口同一份):

- 基数 = **本结算期起点到此刻**(租户时区的今天 / 本周一起 / 本月 1 日起),窗口取 `cashbackPeriods.currentPeriodTz`
  (由结算用的 `previousPeriodTz` 推出),聚合与公式仍是 `netLossByUser` + `amountFor`。改前取「最近 7 天」(月结也是)。
- **这一期不会发就不报数**:`unsettledPeriodNote` 用上面「时间窗」那同一句判本期,命中时 `progress = null`,改在 `stateNote` 说一句
  (从哪天起累计 / 活动不足一个完整周期 / 活动先截止),登录与否都给。客服数据接口随之不带 `progress`。
- **期中报名的那一期也不报数**(D-748):要报名的活动,报名晚于本期起点时结算不发(`periodCountsForEnrollment`,与结算同一个函数),
  `stateNote` 说从下一期首日起累计;活动截止前没有下一个完整周期的另说一句。活动时间那三句优先。
- **没到参与门槛 → 累计照报,预计报 0**(D-748):`minBasisNote` 复用结算的 `applyMinBasis`(基数 >= 门槛才发),`stateNote` 写「本期净亏满 $X 才参与结算。」,达到后不显示。没登录看不到这两句。
- **本期基数 <= 0 → 预计报 0**(D-748):结算只取基数 > 0 的人(`cashback.ts` 两个 provider),而固定金额的公式不看基数;不另加说明。
- **玩家条件(`player.*`)分两类**(X23,`promoConditionDisclosure`):能写明的(VIP、注册天数、余额……)逐条进「参与条件」,登录后此刻不符合 → 预计报 0、
  `stateNote` 说「你目前不符合参与条件…」(所有活动类型,状态与按钮不变);不透露的(价值档、生命周期、流失分、标签、国家、账号状态)只出一句
  「本活动只面向部分玩家…」,且对所有人 `progress = null`(含挑战进度)。判断走 `conditionsMet`,取数用将来判这条活动的那条发放路径自己的函数与窗口。
  几句同时命中的先后:活动时间 → 期中报名 → 条件不符 → 门槛。〔勘误:X21b 原写「`conditions` 不在这个预计里」〕
- 风控**不在**这个预计里(风控档不向玩家透露),预算没配 / 用完、人工审核结果也不在,以实际结算为准。

### 人群二:按周期累计净存款(`netDeposit`,2026-09-20)

**本期净存款 = Σ(本期入账成功的充值) − Σ(本期未被退回的提现)**,负数不参与(与净亏 `> 0n` 同一行判定)。

- **充值侧**:`DepositOrder`,`status='CREDITED'`,取 `creditedUsdCents`,按 **`creditedAt`** 归期
  (钱真正到账的时刻;`createdAt` 是玩家点下单的时刻,跨周期下单的会落进错误的月)。冲正过的是 `REVERSED`,天然不计。
- **提现侧**:`Transaction`,`type='WITHDRAWAL'`,`status ∈ {PENDING, PROCESSING, COMPLETED}`,按 **`createdAt`** 归期
  (**申请即冻结**,那一刻钱就离开了可用余额)。被拒和失败退回的不算。
  ⚠️ 这个状态集与 `withdrawals.ts#assertWithdrawalLimits` 的日限额查询**逐字相同**,不是巧合 ——
  两处问的是同一个问题「哪些提现已经把钱带走了」。**改一处必须同改另一处**,
  否则同一个玩家在「今天还能提多少」与「本期净存款是多少」两个界面上看到的钱对不上。

⚠️ **不走账本**(写下来,否则下一个人会「顺手统一」过去):账本里**冲正与拒绝都记成 `ADJUSTMENT`**,
不是反向的 `DEPOSIT`/`WITHDRAWAL`,所以按 journal type 求和拿到的是**毛额** ——
被冲正的充值仍计入(**发钱方向的误差**)、被拒的提现算成提走了(玩家会说「我明明充了这么多」)。
⚠️ **既有偏差,本批不修**:`tenantReports.ledgerByUser` 给「玩家价值」「渠道效果」两张报表算的
「累计充值 / 净存款」正是那个毛额口径。

**运营宣传不能写「充值满 X」** —— 基数是充值**减**提现(PO 2026-09-20 定)。写成「充值满」的话,
中途提过款的玩家达不到标,而他看到的宣传语是对的,客服说不清。

文件:`src/lib/promoSweepExecutor.ts`、`src/lib/cashback.ts`(净亏聚合+provider)、
`src/lib/cashbackPeriods.ts`(周期边界,纯函数)、`src/lib/scheduler.ts`。
(旧 `settleCashback` 与手动「结算返现」入口已随双轨退役删除,2026-07-24。)

### 净亏的扣减项(2026-09-18,PRD `2026-09-18-promo-p0-coverage` §3.4)

**净亏 = (投注 − 派彩) − 同期已领取返水 − 同期已发放且未作废的活动奖金**,下限 0
(下限由消费方各自 `> 0n` 过滤时兑现,**不夹在聚合里** —— 后台今日输赢榜靠负数区分输赢)。

| 扣什么 | 取哪一列 | 按哪个时间维度 | 为什么不是另一个 |
|---|---|---|---|
| 返水 | `RebateSettlement.claimedCents`(**已领取**) | `dateKey`(**归属日**,租户时区) | 取 `rebateCents`(计提)= 扣玩家还没领到手的钱,等于罚他手慢;按 `createdAt`(到账日)= 补结的日结行到账最晚而归属日很早,会落进错误的周期,且与返水明细页(`rebateDayOf`)对不上 |
| 活动现金奖金 | `RewardGrant.amountCents`,`primitive = creditCash.grant` 且 `ruleId` 非空 | `createdAt` | `ruleId` 为空的是人工调额 / VIP / 签到 / 返佣,**不是活动奖金** |
| 活动锁定奖金 | `BonusGrant.amountCents`,`ruleId` 非空且 `status ∈ {ACTIVE, COMPLETED}` | `createdAt` | `EXPIRED`(到期没打完被没收)/ `CANCELLED`(运营撤销)那两档玩家一分钱没拿到,扣了就是凭空把他的亏损算小 → 返现少发 |

现金与锁定分两条查。锁定档的 `RewardGrant` 是 `grantLockedBonus`,不进现金那条;周期结算现金档另写的占位
`BonusGrant`(`sourceType='cashback'`,`promoGrantCore.ts` `grantSweepAward` 末尾,#231 的跨路径锚)在锁定那条里被排除
—— 否则同一笔现金扣两次(X1,PRD `2026-12-19-cashback-double-deduct`)。排除写成「`sourceType` 为空**或**不等于
`'cashback'`」:单写 `<> 'cashback'` 会把 `sourceType` 为空的真锁定奖金一起排除。前提是**真锁定奖金永不用
`sourceType='cashback'` 发**,`test/netLossDeduction.test.ts` ④″ 扫全部 `grantLockedBonus(` 调用点钉着。
勘误(2026-12-19):本段原写「现金与锁定分两条查、互不重叠」—— 那句只推理了锁定档,没覆盖现金档的占位行。

**扣减用的窗口与毛额是同一个** `[start, end)`,没有第二个周期键(各算一次就会错位)。
窗口 → 归属日清单的换算在纯层 `src/lib/netLossSpec.ts`(`tenantDayKeysInWindow`)。

⚠️ **全量切换、只有一个实现**:五个消费方(周期结算真发 —— 亏损返现 / 救援金,经人群门槛 `netLossPopulation`
进 `promoSweepExecutor`,是同一个执行器 / 玩家申请制报价 `promoApplications` / 玩家活动页预估 /
后台试算 / 后台今日输赢榜)都吃 `cashback.netLossByUser` 这一个函数(清单按 X1 `verify/X1/repro.md` §4 校正:
原清单把人群门槛与救援金发放拆成两个,漏了申请制报价)。前两个直接决定发多少钱。
上线即生效 —— **正在跑的亏损返现下一个周期金额就会变小**,后台今日输赢榜的数字同步变化。
(2026-12-19 X1 修复「周期结算现金被扣两次」后,上一期领过这类现金的玩家下一期返现**变大,回到应得**。)
守卫:`test/netLossSpec.test.ts`(行为)· `test/netLossDeduction.test.ts`(取数口径 + 消费方逐条 + ④′④″ 只扣一次)·
`scripts/e2e-promo-basis-scope.ts` ⑤(真库,手造行)· `scripts/e2e-cashback-single-deduct.ts`(真库,经真实发放入口)。

### 周期边界(**幂等的承重件**,#219)

窗口口径的**唯一权威**是 `cashbackPeriods.ts` 的 `previousPeriod` —— `netLossPopulation`
(→ `promoSweepExecutor`)经它取键。任何在别处重算窗口的做法,差一天就是不同的幂等锚。

| 周期 | 窗口 | 键 |
|---|---|---|
| DAILY | `[昨天 00:00, 今天 00:00)` | `D:{昨天}` |
| WEEKLY | `[上周一 00:00, 本周一 00:00)` —— **ISO 自然周,不是"往回 7 天"** | `W:{上周一}~{上周日}` |

**为什么必须锚在日历边界**:两级幂等锚(`BonusGrant(campaignId, sourceRef)` 与 L3 的
`promo:{ruleId}:{periodKey}:{userId}`)都**只防同 key 重放**。曾经的 WEEKLY 写成「今天往回 7 天」,
键每天前移一天、窗口重叠 6 天 → 同一笔净亏落进 7 个滚动窗口,两级锚全部失配 → **周返现被按天
重发最多 7 次**(cashback-settle 每小时 tick,是确定性多发而非竞态)。

锚到自然周同时给了两个性质:① 一整周内键恒定,每小时重跑幂等;② **不要求 job 必须在周一跑成功** ——
周中任何一天补跑拿到的都是同一个键、同一个窗口(按「只在结算日结算」写会在周一停机时永久漏发一周)。

(历史注脚:口径升级时的一次性过渡闸 `SystemState['cashback:weekly:{campaignId}']` 已随
legacy `settleCashback` 一起删除 —— L3 的锚天生就是自然周键,没有旧滚动键要防。)

### 申请制(玩家申请 + 运营审批)的时间窗闸(2026-12-21,X17b · PRD `2026-12-21-promo-application-window.md`)

申请制 = 周期结算规则带 `review.selfApply`:玩家点「申请领取」落申请单 → 运营点「批准发放」进统一审批闸 →
另一人批准后由 `promoApplicationExec.executeApprovedApplication` 经 `grantSweepAward` 发钱。
**过了活动结束时间,状态往往仍是「生效中」**(没有进程会到点改 ENDED),所以这条路上**四个入口都按时间窗判**,
口径与上面定时结算那一句**逐字相同**(PO D-724;开始一侧由 X21 改为按起点,PO D-736 题二 A):

```
「这一期在不在活动时间内」= !windowEnded(spec, 那一期终点) && !windowNotStarted(spec, 那一期起点)    (promoRules.ts,唯一一对)
  = 只发**整期都在活动内**的周期:起点早于活动开始 → 不在(活动开始前的亏损一分不返);终点晚于活动结束 → 不在
  按被申请的那一期判(不是「此刻」):截止 / 开始那一毫秒算期内;截止前提交、截止后才批的,看那一期在不在窗口内
  报价 selfApplyQuote        起止 = previousPeriodTz 现成的 start / end;判在算钱之前;不在 → 金额 0 + 玩家文案
  玩家申请 applySelf          经报价抛出,不落申请单
  运营提交审批 submitApplicationApproval   T 由申请单 periodKey 反解(cashbackPeriods.periodBoundsOfKey);
                              在 requireApproval 之前判;不在 → 报错给运营,申请单仍 PENDING、不建审批单
  审批执行 executeApprovedApplication       同上反解;在风控复查 / 发放之前判;不在 → 抛错 →
                              approvalActions 的 failApplication 写回:申请单 FAILED + 审批单 FAILED + 通知提交人,零发放、零分录
  反解不出周期键 → 按「不在」拒(fail-closed),原因写明「周期无法识别」
```

- 文案:玩家「活动已结束,不能再申请」/ 开始一侧分两句(X21 · O-2):**此刻**活动还没开始 →「活动尚未开始,不能申请」;
  此刻已开始、只是被申请的那一期在开始之前 →「这一期在活动开始之前,不能申请」(判「此刻」用同一个 `windowNotStarted`)。
  运营「活动已于 {结束日} 结束,这一期({周期})不在活动时间内,不发放」/「活动于 {开始日} 开始,这一期({周期})在活动开始之前,
  不在活动时间内,不发放」—— 结束日 / 开始日经 `promoWindowDays.windowDays`(租户时区,结束日 = 结束时刻减 1ms 那天)。
- 提交审批与审批执行共用 `promoApplicationExec.applicationWindowRefusal`(该文件不许 import 审批闸,import 环规矩)。
- **不追回**修复前已按截止之后的周期发出去的钱;在途单**不做一次性处理**(上线后提交被拒 / 执行失败并写回原因,
  或运营拒绝 / 7 天惰性作废兜底)。生产存量量级用 `docs/campaigns/2026-12-19-new-ui-v2/verify/X17/prod-check.sql` 只读核查。
- ~~已知同口径后果(PRD Q3b,另开单):积木台把结束日存成当天 23:59:59.999,跨截止的最后一期两条路都不发。~~
  **已由 X21 修在「存」**(勘误留痕 2026-12-22):积木台按**租户时区**存「开始日 00:00 / 结束日次日 00:00」
  (`promoWindowDays.windowFromDays`,积木台设置弹窗是唯一写入点;按日显示一律 `windowDays`),于是「运营以为的最后一期」
  终点恰好 = 结束时刻,两条路都发;周 / 月结算不从周一 / 1 日开始时第一期整期不发(题二 A 的已知代价,设置弹窗有提示)。
  开发库里旧草稿仍是「当天 23:59:59.999」,不迁移(PRD §-1 Q6),运营下次改日期再保存即按新存法。
- 守卫(X21):`test/promoWindowDays.test.ts`(存值 / 往返 / 首尾两期 / 显示接线 / outsideWindow 不标黄)·
  `scripts/e2e-promo-sweep-executor.ts` ⑧(真库:首尾两期 32 档 · 事件类首尾 · 申请四入口 vs 定时结算 4 时区 168 档)。
- 守卫:`test/promoApplicationWindow.test.ts`(四入口 × 两方向 · 口径 ⑥⑦⑧ · 对拍 · fail-closed · 源码守卫)·
  `test/cashbackPeriods.test.ts`(反解往返)· `scripts/e2e-promo-sweep-executor.ts` ⑦(真库,走真实申请 → 提交 → 批准)。

## 推广返佣(计提 → 领取 → 里程碑)

**2026-08-08 补写。** 此前本文件只在别处写着「见"返佣"」,而这一章根本不存在 ——
顺着找过来的人只会找到「返水」,然后按返水的口径理解返佣(两者的计算基数、结算周期、
领取方式全都不同)。

> **2026-09-17 整章按新规则重写**(ADR-52;PRD `docs/prd/2026-09-17-referral-turnover-commission.md`)。
> 原先的「逐局净亏计佣」已删除,那一套只剩两样还在:`ReferralEarning` 里的旧行(只读、计入累计)与它们的冲正。

### 一、计提:按下线**每天的有效投注**逐级向上分,次日结算

定时任务 `referral-daily`(每小时,`referralDaily.settleReferralDailyAll`),骨架与返水日结相同:

```
逐租户:总开关 referralEnabled 关 / 新规则没起算(referralTurnoverSince 为空)→ 跳过
      → 结算日 = 租户时区的昨天,往前补 3 个**推广开关开着的日子**(整天关着的不占名额,最远看 62 天);整天早于起算时刻的日期不结,起算当天从起算时刻开始;
        推广开关关着的时段切掉不计(开关关闭记录由配置写入口 `updateTenantConfigInTx` 在翻面时自动记,切段与补哪几天在纯层 `switchOffSpec`,返水日结共用;2026-09-17 PRD `switch-off-no-backfill`)
逐日:共用汇总内核 aggregateDailyTurnover(与返水日结同一份):
        玩家 × 场馆的当天净有效投注 = 下注 − 结算前已到的退款(退款按原注那天归日)× 系数,负数夹 0
        进桶:不在返水排除名单、归得到场馆(不看返水是否定价)
      → 有效判定:下线「当天结束之前到账」的 CREDITED 充值合计 ≥ X(referralMinDepositCents)
      → 沿 referredById 往上最多 referralRateLevels 级(环路守卫)
      → 每个(推广人, 下线, 场馆, 级)一行:比例 = 场馆单独行 ?? 所属大类(存「每 $10,000 返多少分」;运营填的是百分比),
        佣金 = ⌊有效投注 × 比例 / 1,000,000⌋;金额为 0 也写行并写原因
        (not_effective / referrer_inactive / no_rate / below_one_cent / capped)
逐「推广人 × 结算日」一个事务:
        advisory lock refday:{tenant}:{referrer}:{dateKey} → 锁内查已有行 → 有就整笔跳过
      → 单人封顶(终身 = 旧逐局 + 新按天;单日 = 这个结算日),原价与加成价各过一遍 → 加成核销
      → accrueClaimable 进 REFERRAL「待结算」(幂等键 referralDaily(referrer, dateKey, currency))
      → createMany 写全部行(唯一约束兜底)
      → 写过一级行的推广人顺手复查里程碑
失败:推广人那一层计 itemErrors,租户那一层计 tenantErrors → 服务状况页 referral-daily 黄灯
```

**配置**(`tenant.config.loyalty`,推广返佣设置页):`referralRateLevels`(1~3)· `referralRateByCategory` ·
`referralRateByVenue`(整行盖过大类)· `referralMinDepositCents`(X)· `referralMinTurnoverCents`(Y,只管里程碑)·
`referralTurnoverSince`(**只由服务端**在首次合格保存时写入)。
保存时带了这些键才校验(缺级数 / 缺门槛 / 级数不符 / 合计超 100% 拒绝);超出利润空间**只提示不拦**,
返水规则页与推广设置页调同一个 `venueMarginSpec.rebateOverMargin`(返水最高 + 推广合计)。

**冲正**:任何「这一注不算数了」的路径都经 `reverseRoundEffects`,推广那一样表态 `{ roundAnchors, dateKey }`:
旧逐局行按局冲回(`reverseReferralForRound`);**新按天佣金结算后不追回**(PO 5A),
只在该下线那一天已有金额 > 0 的按天行时计 `referralLateAfterDailySettle`,进 `reversal.anomaly` 留痕,
服务状况页冲正异常面板「结算后到达的退款 · 推广佣金未追」一行可见。结算之前到的退款在汇总时已扣,不需额外动作。

### 二、领取:待结算 → 可提现,由玩家主动点

```
玩家点「领取」→ 事务内:账号状态闸(非 ACTIVE 拒绝,文案说清是账号状态不是门槛)
              → 逐币种 SELECT … FOR UPDATE 锁 REFERRAL 账户
              → 低于 referralMinClaimCents 跳过该币种
              → claimClaimable:REFERRAL − / USER +(可提现现金,**无打码要求**)
```

### 三、里程碑:邀满 N 个**有效邀请**发一次性奖金

有效邀请(2026-09-17 起)= 一级下线中「累计到账充值 ≥ X」且「按天行里他作为这位推广人一级下线的有效投注合计 ≥ Y」的人数,
单人与补发扫描共用一条 SQL(`effectiveInviteSql`)。新规则没起算、或 X/Y 没填 → 里程碑暂停。

两条路径共用 `awardMilestonesFor`,幂等锚 `ReferralMilestoneAward @@unique(tenantId,userId,threshold)`:

| 路径 | 何时跑 | 覆盖 |
|---|---|---|
| 即时(`applyReferralMilestones`) | 下线**任一笔**充值到账时(累计充值可能在任意一笔跨过 X) | 让玩家立刻看到到账 |
| 按天结算之后(`refreshReferralMilestones`) | 写过一级行的推广人 | 累计有效投注跨过 Y |
| 补发扫描(`referral-milestone-sweep`,每日) | 定时 | 运营**新增低门槛档位**、推广人**封禁期间**达标 —— 即时路径结构上够不到这两种 |

发放形态由打码倍数决定:`>0` 发**锁定奖金**(需打码 奖金×倍数,到期未完成过期没收,
有效期由租户配);`=0` 发可直接提现的现金。

**总开关管里程碑**(2026-09-11,PO 定,返佣盘点 #3):`referralEnabled` 关着时共用发放函数直接跳过
(这一轮不发、不落任何记录),补发扫描也整家跳过;开回后下一轮扫描重算,关闭期间达标的档位随之补发。
此前开关只接在计提入口上,运营关了「启用推广返佣」,里程碑奖金照发真金。

> 全量重算是安全的:幂等锚在唯一约束上,扫描反复跑只会跳过。
> 扫描失败计进 `summary.failed`,由 `cronDegraded` 渲成黄灯 —— 否则又是一个没人读的计数。

### 账本副作用一览

| 动作 | 分录 |
|---|---|
| 计提(按天) | 一个推广人一个结算日一笔:`EXTERNAL −` / `REFERRAL +`(经 `accrueClaimable`,reason `referral_commission`,reference `referral-day:{dateKey}`;佣金不进可结算 GGR) |
| 领取 | `REFERRAL −` / `USER +`(经 `claimClaimable`) |
| 冲正(只对旧逐局行) | `ADJUSTMENT` + `allowNegative`(佣金可能已领走,欠款记着由后续佣金抵扣)+ 删计提行;新按天佣金结算后不冲 |

> **欠款要给玩家看见**(2026-08-08):待结算账户为负 = 有注单被撤销而佣金已领走。
> 读取分两条 —— `getReferralPending` 只返正数(领取用),`getReferralOwed` 返欠款(展示用)。
> 此前负余额被前者过滤掉,玩家页显示 `$0` 且零解释:佣金好几天不动,而他无从判断原因。
| 里程碑(锁定档) | 走 `grantLockedBonus`,进锁定奖金而非可提现余额 |
| 里程碑(现金档) | 走 `creditCash.grant` |

## 签到
```
GET/POST /api/account/checkin → getCheckinStatus / claimCheckin
  每日一次;连续天数走 7 天递增表(断签重置);现金直接入余额
  └─ 账本: EXTERNAL −amount / USER +amount (ADJUSTMENT reason=checkin)
  └─ User.lastCheckinAt/checkinStreak 更新
```
文件:`src/lib/checkin.ts`。

## 三方游戏(EliteHubz)无缝钱包(2026-08-17~18 交付;真钱启动卡对方登记回调 URL)

五动词:`/auth`(启动 token 换身份)→ `/balance` → `/deduct`(Type 1 扣款)→ `/win`(Type 2
派彩,`CompleteRound=true` 时同事务发 `round.settled`)→ `/complete`(Type 5/6,完结锚 +
可选一次性派彩)。账本副作用与 cryptogame 同构:BET = USER−/HOUSE+,PAYOUT 反向,
恒经 `postJournal`。三条本家口径:

- **真人局和局退本不计流水**(2026-10-11,PRD `2026-10-11-live-push-void`):订阅者 `push-void`
  收 `round.settled`(批量投递,**派彩提交之后**、自己的事务里跑 —— 放进派彩事务会把派彩拖到超时,实测过)→
  `pushVoid.applyPushVoid`:游戏商类型为真人(`ProviderGame.category = 'live'`)→ 锁这一局的交易行
  (与 `ehLockRound` 同一组、同序)→ 按当下的行重算两个总额(`providerRoundTotals`,与事件同一口径)→
  下注总额 = 派彩总额 > 0 → 写 `ProviderRoundPushVoid`(唯一键含玩家,`createMany skipDuplicates`,
  写进去才往下)→ 同事务经 `reverseRoundEffects` 冲掉打码 / 实时返水 / VIP 经验。
  派彩之后、认定之前被取消的局,重算出的投注已扣掉退回的本金,不认定。**账本零副作用**(不写 REFUND 行、不动余额)。日结一侧(日结返水、推广日结、
  玩家有效投注、「我的数据」、VIP 周期门槛)按认定记录的 `deductCents` 在原注那一天扣;活动出款流水扣 `betCents`。
  实时返水订阅者计提前查认定记录(两边都是批量异步,先后不定;计提在先的由认定按同一锚冲掉)。认定后又被 `/refund` 取消:取消路径跳过已冲的几样,
  并把 `deductCents` 减去退回的本金(取消的 REFUND 行日结本来就减,合计只扣一次)。
- **幂等键是保守超集** `{厂商}:{局号}:{交易号}:{类型}`(对方未答唯一性范围,清单 7/8/10/11;
  落库后不回改)。撞约束先查归属:自己的重复回放首次快照,他人的拒绝。
- **余额快照存 `JournalEntry.metadata`**(startBalance/endBalance)—— 对方要求重复回调
  "返回与首次相同的响应",快照回放比事后从账本反推便宜且无并列风险。
- **仍未实现的动词(refreshtoken / promowin / wallet)一律 906 + 经 `recordUnsupported` 落计数**,
  绝不静默成功 —— 全在真金路径上(`promowin` / `wallet` 是无锚入账,`refreshtoken` 是会话续期)。
  ⚠️ **2026-09-06 起 `refund` 与 `reopenround` 已实现**,见下一节;此前它们也在这张名单里。
- **注单号**(2026-09-10 T03):`/deduct` 落 BET 行之后同事务发号(同一局第二注沿用);`/win` · `/complete` ·
  退款族沿用或补号(局内有下注才补);`/wallet` · `/promowin` 不发。发不出号整笔回滚、回 `-1`(D-123)。
  cryptogame 同形:`/bet` 发号、`/win` · `/rollback` 补号,发不出号回 `5000`。详见「注单号」一节。
- `IsTest=true`:生产拒 + 告警(疑似对方环境串了),联调环境收
  (`ELITEHUBZ_ACCEPT_TEST_TX` 放行阀)。
- 验签在**原始 parse 结果**上(不经 zod —— 样例存在参数表没有的字段,剥键会让验签必败);
  出站与回调响应恒带常规 User-Agent / X-Sign。

### 三条入账方向的闸(2026-09-06,战役 T11)

派彩/完结这一侧现在有三道判定,**全部排在幂等短路之后**(排前面的话,一笔已受理的回调
重投时会突然报错,而对方那边早已成局,两边状态永久分叉):

1. **这一局被人工作废过吗** —— 作废(悬单页「作废退回」)= 本金已经退还玩家,对方随后补发的
   派彩若照常入账,**玩家两头都拿**,而账目仍然是平的、零报错。命中回 `401 ROUND_NOT_FOUND`
   + 落一条 `voided_round_credit` 风控标记与运营通知(拒绝不落流水行,「作废之后对方又动了
   这一局」那张表数不到它,信号只能由拦截点自己承担)。锚 = `providerRoundKey` + `voidTxRef`,
   **两个都从 `pendingRoundsSpec` / `providerCapabilities` 取,不许手拼**。
   **只挡入账方向,按资金方向列、不按动词名分族**:退回本金的动词(退款 / 重开局)不挂 —— 对方在作废后发退款是合理的,
   重复退由「合计不超未退回部分」挡(`ehRefundSpec`);**重新结算挂**(它那条「派新彩」的腿是往玩家账户打钱)。
   勘误(2026-09-15,战役「三方游戏修复」T01 · 盘点 #2,PO 拍板推翻 T11 口径):本条原写「退款族四个动词一个都不挂它」,把重新结算按名字并进了退款族。
   逐步表态见下方「2026-09-15 T01 补」一节与 `test/providerCreditSteps.ts`。
   **N1 补(2026-09-15,T01b 返修,验收报告 §5.5)**:`/refund` Type 8 Adjust **正数**现在也挂这道检查
   (它那条「往玩家账户打钱」的腿与重新结算/派彩同性质)——局已被人工作废,或对方自己取消过整局
   (`/refund` Type 4/9/17)之后再来一笔 Adjust 正数,同样拒;**Adjust 负数不受这道检查影响**。
   退款族三支(取消整局 / 取消指定交易 / 收回派彩)本身在局已作废时仍要放行,不许被这道新检查误挂 ——
   证伪用的是「负向判据」:这三支只要求「不许抛 round_voided / round_refunded」,不是重新计算它们的结果。
2. **金额是不是 0** —— 0 元派彩**不记分录、不落流水行**,完结事件照发、回 `Code 0`。
   判据是**等于 0**,不是「很小」(1 分的派彩照常入账)。副作用:0 元那一笔没有幂等锚,
   重投会再发一次完结事件 —— `round.settled` 的唯一消费方(推广返佣)按整局锚去重,无资金后果。
3. **这一局是不是已经结算过、而且之后一个字节都没动过**(只在 `/complete` 上)——
   是则不入账、不重发 `round.settled`,回 `Code 0`。判据**故意收得很窄**:
   「结算过就拒」会把「取消整局 → 重开局 → 重新完结」挡死(玩家少拿钱、推广人少拿佣金,
   而且完全静默);重开局会写新行,所以「有没有新行」正好把两种形态分开。
   ⚠️ 命中时**不落锚行** —— 落了的话「结算之后没有新行」就不再成立,第三次完结反而会被放行。

### 2026-09-15 T01 补:两家钱包的资金检查(战役「三方游戏修复」,盘点 #2 #3 #5 #14 #29 #31)

**账本副作用:全部是「拒」的那一半 —— 被拒的请求一分钱不动、不落流水行、不落分录。** 变的是「哪些请求会被拒」与「被拒之后谁知道」:

1. **重新结算(EliteHubz Win Type 3)加两道检查**,都在幂等短路之后:
   - **局内必须有下注**(判定层 `planEhResettle` 的 `NO_BET`)—— 这一局在我方库里一笔 BET 行都没有(库里什么都没有 / 只有派彩行)→ 回 `401 ROUND_NOT_FOUND`。
     判据是「有没有 BET 行」,不看它被退过没有:取消整局 → 重开局 → 重新结算那条正常路径上原始 BET 行一直在,照常到账;
   - **作废过就拒** —— 与 `ehWin` / `ehComplete` 同一个共用件、同一个码(401)、同一条风控标记(verb=`resettle`)。
2. **作废检查收成两家共用件** `src/lib/providerRoundVoid.ts`(`refuseIfRoundVoided`;局锚只从 `providerRoundKey` + `voidTxRef` 取),
   **cryptogame 派彩 `cgWin` 接上**:作废过的局来派彩 → 回 `1006`(对方码表「查无此单」,书面口径为终态、不进重试链路)+ 风控标记 + 运营通知。
   派彩没带 `roundId` 时回落原注那一行的局号算键(作废按下注行算键,不回落的话这道检查静默恒为「没作废」)。
   哪一步挂、哪一步不挂按**资金方向**逐项表态,守卫按表断言(`test/providerCreditSteps.ts` · `test/walletFundGates.test.ts`):
   局内派彩(派彩 / 完结 / 重新结算 / cryptogame 派彩)必须挂 · 无局入账(`/wallet` Credit / `/promowin` 正数)挂阈值检查、无局可查作废 ·
   退回本金(`/refund` / `/reopenround` / cryptogame 回滚)不挂。
   局内派彩(含 BetNSettle 的派彩那一半与 `/refund` Type 8 Adjust 正数)**并且必须报大额中奖**(`evaluateBigWin`,庄家敞口预警;
   2026-09-18 起完结 / 重新结算 / Adjust 正数三条补上,重新结算按新彩全额报):事务提交之后、吞异常、幂等重放不报;
   无局入账与退回本金不报 —— 登记在同一张表(`bigWinGate`)。
3. **两家下注入口的「玩家必须是正常状态」与「结算币种」挪到幂等短路之后**(`ehDeduct` / `cgBet`):首次扣款成功但响应丢了、期间运营封了号,
   对方重投现在拿到**首次结果**(不扣第二次),不再拿到 202 / 1011 然后判这注失败、与我方永久分叉;封号之后的**新**下注仍被拒。
   解析身份(查无此人)仍在前面。守卫从黑名单换成白名单:幂等之前只许调用参数校验 / 身份解析那几个函数(`test/betLimits.test.ts`)。
4. **回调在进门之前被拒,统一经 `recordInboundReject` 计数 + 告警**(`src/lib/providerInboundReject.ts`,形状照抄「未实现动词」):
   签名错 / 签名头缺失 / 时间戳超窗 / IP 不在白名单 / 未配置 / 本实例未开放三方 / 非 JSON / 运营商账号不符 / 随机串重复 / 生产收到测试交易,
   **回对方的码一个都没改**。计数进 `SystemState[<provider>:inbound-reject]`(按原因分)· 告警走 `opsAlert.fireAlert`,节流锚 = 供应商 + 原因(warn 档 6 小时一次)·
   **平台**服务状况页一行「游戏方回调被拒」(近 24 小时被拒过 → 黄,窗口滑过自己变绿;只在平台视图 —— 被拒时认不出玩家,也就说不出影响了哪个租户)。
   记录点自己绝不抛(记不下来也不许把拒绝变成 500)。已通过鉴权之后的业务拒绝**不**进这个计数。
5. **`/refund` 未知 Type 改回 906**(原回 905)并进「未实现动词」计数;**`/reopenround` 的 Type 必须是 18**(原来只拿 18 拼幂等锚、从不校验请求体,
   签名又不覆盖路径 —— 「取消整局」的请求体被原样打到 `/reopenround` 会把本金重扣一次)→ 否则 905;
   **EliteHubz 金额串认不出**(超过 4 位小数 / 不是数字)→ 905 `amount_format_invalid`(原落 `-1 internal_error`,对方会一直重投同一个认不出的金额)。
   勘误(2026-09-15 D-258 · 契约对照 K-05):上面「Type 必须是 18」已放宽 —— 18 与 15 都收(文档参数表 18、请求示例 15),15 另记「契约偏离」;其它值仍 905。见下方 D-258 小节。

⚠️ 接受的残留(写在 `docs/campaigns/2026-09-15-三方游戏修复/verify/t01/恒定量.md`):作废检查在派彩事务**之外**读,
「派彩读完检查 → 运营作废提交 → 派彩提交」这一段交错里双付窗口仍在(需要运营点作废与对方补发落在同一瞬间);
计数「读 → 加一 → 写」不是原子的,拒绝风暴时次数会少记(信号仍在)。

#### D-258 追加:EliteHubz 契约对照六条(依据 `docs/inventory/audit-2026-09-15-EliteHubz契约对照.md` §5,PO 拍板「有歧义处只计数」)

**账本副作用:只有 K-01 多了一种「拒」;其余几条都是「照常处理 + 记一笔契约偏离」,钱的走向不变。**

1. **K-01 对方自己取消过的局,再来入账 → 403 Game Round Refunded**(派彩 / 完结 / 重新结算三步)。与人工作废**同一个共用件**
   `refuseIfRoundVoided`:先判人工作废(仍回 401,风控标记 `cause=manual_void`);再按这一局在我方库里的冲抵投影判
   「有下注、净下注为 0」→ 403(带退款那笔的起止余额 + 当前余额)+ 风控标记 `cause=provider_cancelled`。
   冲抵投影只有一份(`providerRoundStateSpec.projectRoundRows`,退款族 `ehLockRound` 同调它;腿方向的字面值解读在 `providerTxnNet.refundLegOffsetSign`)。
   **取消整局 → 重开局**之后,重开写回的下注腿让净下注回正,派彩照常入账。局内一笔下注都没有的重新结算仍回 401(`NO_BET`)。
   只有 EliteHubz 挂这一档;cryptogame 的派彩行也回指原注,按这份冲抵口径会被误读,所以它只挂人工作废。
   代价:派彩 / 完结 / 重新结算各多一次按局取行(带租户 + 玩家 + 局号作用域,一局通常几行)。
2. **K-03 批量回调五个两段地址**(`/batch/deduct|win|promowin|refund|complete`)有了兜底入口
   `wallet/batch/[action]/route.ts`:整请求原样交给单段入口,动作名 `batch/<动词>` —— 鉴权、验签、入站拒绝计数只有一份;
   落到默认分支回 906 并进「未实现动词」计数。此前两段路径进不了单段入口,是 404 网页、零计数。
3. **K-04 入站验签两种编码口径**:先按现口径(JS 样例,空格 `%20`);不中再按「空格编 `+`、编码 `! ' ( ) *`」算一次(同一把密钥)。
   第二种命中照常受理,记契约偏离(验签通过之后才记)。出站签名不动。已知缺口:PHP 编 `~`、C# 不编 `! ( ) *`,这些字符出现时两种口径都对不上。
4. **K-05 `/reopenround` 的 Type**:18 与 15 都收,15 记契约偏离(幂等之后记,重投不重复计);其它值 905。
5. **K-10** 派彩 / 完结所在的局内没有下注 → 照常入账,记契约偏离。**K-11** 重新结算仍只收回最后一笔派彩;
   局内还有 ≥ 2 笔未收回派彩时记契约偏离。**K-12** `/refund` 的原交易按子类型要求的行类型精确匹配(收回派彩 17 只认派彩行);
   同类型下同号多行 → 原串交回判定层回「查无原交易」,不猜。
6. **计数出口收敛**:「未实现动词」「回调被拒」「契约偏离」三类共用中性纯层 `providerSignalSpec`(累加 / 读回 / 24 小时窗口判黄)
   与写出口 `providerSignal.recordProviderSignal`(`SystemState` 计数 + `opsAlert` 节流告警,记不下来绝不抛)。
   各类只保留自己的存储键、计数键、文案。**平台**服务状况页多一行「游戏方契约偏离」(近 24 小时出现过 → 黄;只在平台视图),
   计数键 `SystemState[<provider>:contract-deviation]`,告警节流锚 `provider.contract_deviation.<provider>.<原因>`。

E2E:`scripts/e2e-wallet-fund-gates.ts`(betting_test,直调钱包导出函数与回调路由处理函数,不需要实例;D-258 起 23 组断言,已进回归聚合器)。

#### 2026-09-15 T07:`/betnsettle`(Type 19)—— 一次回调完成下注 + 派彩(契约对照 K-02,D-260 / D-265)

对方 v1.20.1 新增的发法:**一次回调同时带 `BetAmount` 与 `WinAmount`**,按净额动玩家余额并立即完结这一局
(`CreditToWallet` / `CompleteRound` 文档写「Always is true」)。此前我方回调面没有这个动词 → 落兜底分支回 906,
**用这种发法的厂牌玩家第一注就失败**。

**账本副作用:一次回调 = 两行 + 两张凭证**(与 `/deduct` + `/win` 各自的形状逐字相同):
`BET`(USER− / HOUSE+,金额 = `BetAmount`)与 `PAYOUT`(HOUSE− / USER+,金额 = `WinAmount`);
`WinAmount = 0` 时**不记派彩凭证、不落派彩行**(与 `ehWin` 的 0 元口径一致),整局结算事件照发。

- **交易锚**:下注行拿规范锚 `{厂商}:{局号}:{交易号}:19`(**防重复查的就是它** —— 派彩行可能不存在),
  派彩行 = 规范锚 + `#win` 后缀。拼法只有一份(`src/lib/elitehubzReconcileSpec.ts`),写侧与勾对推算侧共用。
  后缀**不许带冒号**:退款族按「锚的倒数第二段 = 交易号」反解原交易,带冒号会让收回派彩(Type 17)找不到这一行。
- **检查顺序**:参数 → 身份解析 → **防重复短路** → 币种 · 玩家状态 · 上架与停用 · **单笔上限(按 `BetAmount` 判,超限 302)**
  · 租户停用 · 资金保护态 → **作废 / 对方已取消的局**(与派彩共用件 `refuseIfRoundVoided`,命中回 **403** 并落风控标记 ——
  BetNSettle 的码表里没有 401)→ 记账。**余额不足按 `BetAmount` 判、不是按净额**(文档注释原文):
  两张凭证里下注那张在前,防穿透在下注那一步就拦住,回 301 + 余额不足信号(游戏页据此弹充值)。
- **副作用与两个老入口逐样对齐**:注单号(下注行落库后发,同局沿用)· 下注事件 · 打码与 VIP 经验(**按 `BetAmount`**)·
  局内明细 · 下注 IP / 设备 · 下注风控 · 大额中奖风控 · **整局结算事件**(按这一局全部 BET / WIN 行聚合 ——
  与普通下注混用同一局时也算得对)。返佣与每局活动仍由整局结算事件按净输赢驱动。
- **逐笔勾对**:第二份账不存交易类型,所以推算给**两个候选**(Type 1 / Type 19),按我方这一局实际落的锚挑;
  都没落回落普通下注那一种 —— 普通下注局的推算与改动前逐字一致。
- **已知口径缺口(不改判定,已上报)**:`/refund` Type 9(取消指定交易)引用 BetNSettle 的交易号时,
  同号下有下注与派彩两行,按子类型精确匹配会同时命中 → 判定层回「查无原交易」(501),**一分钱不动**。
  取消整局(Type 4)不受影响,照常退本金 + 收回派彩。
- **BetNSettle 的局一回调即完结,下注行本身就是收尾**(2026-09-18,T08 · D-286)。钱包强制 `CompleteRound=true`,
  所以输局虽然只有一行 `BET`,在「这一局有没有下文」上也算已完结:平台悬单表不列、作废出口拒绝(「已经不是悬单了」,一分不动)、
  注单列表与抽屉显示「已结算 · 输 / 赢」、AI 客服不说「还在等」。与普通下注混用同一局时**整局**算完结。
  判据全仓只有一个:`pendingRoundsSpec.closesRound`(类型是下文,或锚是 BetNSettle 的锚 —— 复用 `isBetNSettleTxRef`);
  注单页 SQL 的 `hasClosing` 是它的第二份实现(`closingTxRefSqlPattern`),`e2e-eh-betnsettle` ⑬ 拿真钱包落的行逐局对账。
  补计任务认 BetNSettle 也改走同一组函数(原来它自己 import `isBetNSettleTxRef`,悬单 / 注单 / 抽屉 / 客服都不认得,两套口径)。

E2E:`scripts/e2e-eh-betnsettle.ts`(betting_test,直调钱包与回调路由处理函数;正常 / 输局 / 301 / 重投 / 撞锚 /
五道闸 / 作废与对方取消 / 参数 / 勾对 / 退款族 / 隔离 / 并发 / 与普通下注混用 / ⑬ 悬单·注单·抽屉·客服四处同源,已进回归聚合器)。

E2E:`scripts/e2e-elitehubz.ts`(betting_test,走真 HTTP + 真签名 + 真账本,场景 ①–㊶ /
56 组断言,已在回归聚合器里)。⚠️ **勘误(2026-09-06)**:本行原指向 `scratchpad/e2e-eh-wallet.ts`
并写着「尚未进回归聚合器」—— 那份早已被 `scripts/` 下这条取代,而临时目录里的东西
换个会话就没了,照它去找只会扑空。

## 三方游戏(EliteHubz)退款族:对方取消一局时玩家的钱退得回来(2026-09-06,PRD §3.1)

**为什么有它**:在此之前 `/refund` 与 `/reopenround` 被整个拒掉(906)——
对方取消或作废一局,**玩家被扣的钱永远回不去**,打码 / VIP 经验 / 推广返佣 / 返水也不回退,
而我方账面从头到尾是平的、零报错(盘点 #1,🔴)。

七个入口,**「退多少、允不允许负余额」只有一份判定**(纯层 `src/lib/ehRefundSpec.ts`,
按对方文档 §2.7 / §2.6 / §2.12 的四个 Explainer 逐条复算过);钱包只做接线。

| 动词 | 对方语义 | 我方处置 | 账本 |
|---|---|---|---|
| `/refund` Type 4 取消整局 | 全额退,`Amount=0` 由我方算 | 退该局**全部 BET** + **收回全部 WIN** | `ADJUSTMENT`,净额一张凭证 |
| `/refund` Type 9 取消指定交易 | 按 `OriginalTransactionId` 全退 | BET → 退本金;WIN → 收回派彩 | 同上 |
| `/refund` Type 17 Unsettle | 收回指定派彩,`Amount` 恒负 | 可分多笔,合计 ≤ 该笔未收回部分 | 同上 |
| `/refund` Type 8 Adjust 负数 | 任意扣款,必须遵循 | 照扣,允许负余额;**不挂**作废/取消检查(N1,见下方勘误) | 同上 |
| `/refund` Type 8 Adjust **正数** | 任意加钱 | ⚠️ **勘误(2026-09-06 T07 落地,本行原写「906 + 计数,等 T07 的阈值闸」已过期)**:正常入账,走 T07 的无锚入账阈值检查(超阈值才拦,不是全拒)。**2026-09-15(N1,T01b 返修)再加一道**:局已被人工作废,或已被对方取消过(`/refund` Type 4/9/17)时也拒——`401 round_voided` / `403 round_refunded`,与派彩/重新结算同一条判据(局内派彩方向都挂,退回本金方向不挂) | 命中入账时同上;被 N1 那道拒时不动账 |
| `/refund` Type 11 Release reserve | Reserve 流专用 | **906 + 计数**(我方不做 Reserve) | 不动账 |
| `/win` Type 3 Resettle | 先退上一笔 win 再派新 win | 同一事务内两条腿;`CompleteRound` 时重发 `round.settled` 让返佣按新净额重算 | 同上 |
| `/reopenround` Type 18 | 重开已退款的局 | 重扣本金(+ `RestorePrevWin` 时重派彩);**没有「已取消」的锚就拒** | 同上 |

账本副作用(与 cryptogame 回滚同构):

- **一次回调 = 一张凭证**(`ADJUSTMENT`,`HOUSE ↔ USER` 两腿,金额 = 判定层算出的**净变动**),
  幂等锚 `wallet:elitehubz:{厂商码}:{局号}:{交易号}:{Type}`;
- **每条腿各落一行 `ProviderTransaction`**(第 0 条拿规范锚,其余带 `#n` 后缀)——
  「取消整局」同时冲两条不同的原行,合成一行就再也分不出各冲了谁。
  行类型:退本金 `REFUND` · 收回派彩 `WINBACK` · 重开扣款 `BET` · 重开派彩 `WIN` ·
  Resettle 新派彩 `WIN` · 无锚调整 `ADJUST`(**方向由 type 承担,金额恒正**);
- **收回派彩时显式 `allowNegative: true`** —— 玩家余额可以被压成负数(对方 §2.7 明写
  negative balance supported),那是我方被欠的债,充值/派彩会自然抵平;负余额期间
  一切扣款按账本防穿透回 301;
- **上限 = 未退回部分**:事务内先 `SELECT … FOR UPDATE` 锁该局全部行(按 id 排序,
  ABBA 死锁结构性不可能)、再按 `referenceTxRef` 求「已冲抵合计」喂给判定层 ——
  并发两笔同时读旧合计就会双退;
- **四样副作用只经 `reverseRoundEffects`**(打码 / VIP 经验 / 推广返佣 / 返水,逐样表态),
  比例传**累计已退 / 原注额**;只收回派彩、不撤下注时,前三样按「注还在」跳过并写明理由;
- **`/refund` 与 `/reopenround` 不重发 `round.settled`**(冲正不是结算)。

一条**明写接受的缺口**(不是漏了):

1. **重开局不恢复四样副作用** —— 取消那一步撤掉的打码 / 经验 / 返水不会加回来
   (返佣会随该局下次结算重算)。方向是少给玩家(fail-closed),共用冲正件只能撤不能补。

> **原第 2 条「整局重查的 `winTotal` 尚未减掉 `WINBACK`」已于 2026-09-06 收口(D-34)**,
> 且收口时数出这**不是一条而是一类**:净额类消费方共**六处**,一处都没认出这两个新字面值。
> 口径已收进 `src/lib/providerTxnNet.ts` 单一定义,详见下一节。

守卫:`test/ehRefundWallet.test.ts`(`allowNegative` 只许在退款族区段 · 判定只调
`ehRefundSpec` · 拒收名单与对外说明同步)· `test/ehRefundSpec.test.ts`(判定层四个 Explainer)。
E2E:`scripts/e2e-elitehubz.ts` 场景 ⑨–⑮(四个子类型正向 · 负余额 · 多笔与超额 ·
幂等与撞号 · 四样副作用逐样断言 · 对方四个 Explainer 全链路)。

## 三方流水的净额口径(`providerTxnNet`,2026-09-06 D-34)

`ProviderTransaction.type` 在退款族上线时新增了 `WINBACK`(收回已派出的彩金)与 `ADJUST`
(对方直接调账)。**按 type 聚合的消费方是一整片**,而这两个新值一处都没被认出来 ——
表现是「派彩已经被收回了,全站仍按玩家拿到了那笔钱在算」,方向一律是**少发**且零报错。

口径现在**只在 `src/lib/providerTxnNet.ts` 定义一处**(纯层:无 IO、无 `server-only`,可单测),
给的是**两个桶**而不是一个净数 —— 消费方要的东西不一样(有的要净亏,有的要把下注额与派彩额
分别喂返佣):

| 桶 | 口径 | 为什么 |
|---|---|---|
| `stake` 玩家押出去的钱 | `Σ BET − Σ REFUND` | `REFUND` 是退还本金,这一注不算数了 |
| `payout` 玩家净收到的钱 | `Σ WIN − Σ WINBACK + Σ CREDIT − Σ ADJUST` | `WINBACK` 是收回派彩,玩家其实没拿到;`CREDIT` 是对方**无前置下注**直接发的钱;`ADJUST` 是对方**直接扣走**的钱 |
| — | 净得 = `payout − stake`;净亏 = `stake − payout` | |

**`WINBACK` 不能并进 `REFUND`**:REFUND 从押注侧减、WINBACK 从派彩侧减,并进去会把下注额减没。

**`CREDIT` 进 `payout` 而不是 `stake`**(2026-09-06,T07 加的第三个字面值)。它只在**入账**侧落
(`/wallet` Type 16 · `/promowin` 正数 · `/refund` Type 8 正数,三条通道共用一个字面值),
所以方向是确定的、可以进净额口径。进 `stake` 就错了 —— 无锚入账**不是一笔注**,
算成投注额会让打码 / 返水 / VIP 经验凭空多算。

**`ADJUST` 进 `payout`、符号 `−`**(2026-09-06,T21 修的跨单接缝)。它是对方**直接扣钱**那一向 ——
写侧 `elitehubz/wallet.ts:1198` 是 `type: isCredit ? 'CREDIT' : 'ADJUST'`,**正负两向各自一个字面值**,
所以方向由字面值本身承担、完全确定。口径 `净亏 = stake − payout`,扣款让 `payout` 变小、净亏变大,
玩家该拿的亏损返现随之变多 —— 这正是对方真扣了他的钱该有的方向。

⚠️ **【勘误 2026-09-06】本节原写「`ADJUST` 明确不进净额口径,因为方向从行上恢复不出来」。**
那句话**在 T20(`2c737eb`)写下时是对的**(当时正负两向共用同一个字面值、金额列恒为正),
**在 T07(`82d5c33`)落地后就不对了** —— T07 让加钱那一向改落 `CREDIT`,`ADJUST` 只剩扣钱一个方向,
而没有人回头复核这一行的理由还成不成立。后果:对方每扣玩家一笔,该玩家净亏就被算小一次
(**亏损返现少发**、战绩显示得比实际多)。**教训:新增一个字面值时,要回头把已有各行的理由
逐条重读,问「它凭什么成立的那个前提,是不是被我这次的改动拿掉了」。**

**六个消费方全部从它派生**(两个裸 SQL 的用 `sqlSignedAmount()` 生成 `CASE` 片段):

| # | 消费方 | 这个数用来干什么 | 漏掉 `WINBACK` 的后果 |
|---|---|---|---|
| ① | `cashback.netLossByUser` | 亏损返现的净亏 | 亏损算小 → **返现少发**(玩家直接看得见) |
| ② | `promoSubscribers` 整局重查 | 喂推广返佣的下注额/派彩额 | 派彩偏高 → **少发给推广人** |
| ③ | `playerStats` | 玩家战绩的净得 | 战绩显示「赢了那笔已被收回的钱」 |
| ④ | `promoBackfill.sweepRoundSettled` | 补漏发的 `round.settled`,同样喂返佣 | 补漏发的佣金与实时发的不一致 |
| ⑤ | `platformReports` 三方 RTP | 实测 RTP 的 payout | RTP 算高,异常检测跟着偏 |
| ⑥ | `providerRoundsSpec` 折局 | 后台流水按局显示的派彩额 | 后台看到的派彩额不是玩家实得 |

**反过来,按「下注了多少」聚合的 8 处一个都不许动**(`profile360` · `recentGames` ·
`rebateAccrual` · `risk` ×2 · `tenantDashboard` ×2 · `vipRewards`)——
那是**营业额口径**,把收回派彩算成一笔下注会让打码 / 返水 / VIP 经验**凭空多算**。
它们全部按 `type: 'BET'` 过滤,所以 `WINBACK` / `ADJUST` / `CREDIT` 三个新字面值天然被排除,
加值时**一处都不用改** —— 这正是「新增字面值要数消费方」这条动作每次都能很快做完的原因。

守卫 `test/providerTxnNet.test.ts`:净额口径行为断言 · 值集合单一来源(扫写侧字面值,
没登记就红)· 不许在 `src/lib`/`src/app` 另写 `=== 'WINBACK'` 分支 ·
**六个消费方各一条**(接线 + 行为两半:同一份含 `ADJUST` 的序列喂进那一处自己调的原语,
断言它真的把对方的扣款算进来了)· **8 处营业额口径各一条反向断言**(合并成一条的话,
删掉其中一处照样绿)。
证伪(2026-09-06,T21):把登记表里 `ADJUST` 的 `sign` 改回 `0n` → **六条全红,且各红在自己那半行为断言上**,
8 条反向断言全绿 —— 「登记表加一行、六处当场全都认得」这个结构由此被证明是真的,不再是一句说法。
两个裸 SQL 消费方的行为断言**不读登记表**:它把 `sqlSignedAmount` 吐出的 `CASE` 片段按 Postgres 的
读法真跑一遍(照登记表生成、再照登记表比对的话,错误会对称抵消)。

## 三方游戏(EliteHubz)无锚入账阈值闸(2026-09-06,PRD §3.2)

对方有**三条通道**可以在没有任何前置下注的情况下改玩家余额:`/wallet` 的 Credit(Type 16)·
`/promowin`(Type 14,可正可负)· `/refund` 的 Adjust 正数(Type 8)。这三条路上没有「注」
可以对照,也就没有任何东西能证明这笔钱该发 —— 对方系统出错或被人操纵时,它是**最短的一条提款路**。
此前 `/wallet` 与 `/promowin` 整条拒收,`Adjust` 正数由退款族临时拒掉。

**超阈的处置是「照常入账 + 冻住」,不是拒收。** 拒收等于告诉对方「这笔没发成」,而对方那边
已经记了账 —— 两边金额从此永久分叉,且对不上的是我方少记,查起来最贵。所以钱一定进来,
拦的是**提得走**那一步。

| 方向 | 走哪条路 | 落库 `type` | 过不过阈值闸 |
|---|---|---|---|
| Credit(16)· PromoWin 正数 · Adjust 正数 | 入账,`ADJUSTMENT` / `HOUSE − · USER +` | `CREDIT` | **过** |
| Debit(15)· PromoWin 负数 · Adjust 负数 | 扣款,普通防穿透 | `ADJUST` | 不过(余额不足回 **301**) |

**超阈时四件事缺一不可**(少任何一件,形态都是「看起来正常但没拦住」):

1. **照常入账** —— 见上;
2. **玩家进资金保护态**(`User.fundsHoldReason='unanchored_credit'` + `fundsHoldAt` + `fundsHoldBy`),
   判定调 `fundsHoldSpec`,**与入账同一事务** —— 分开写的话「钱进来了但没冻住」会成为一种可达状态;
3. **`RiskFlag(type='unanchored_credit', severity=HIGH, status=OPEN)`**;
4. **`opsAlert` 告警 + 审计行**(`user.funds_hold.enter`),文案说得出**是哪个玩家、多少钱、
   为什么冻、对方给的理由是什么**。

**未超阈同样留一条痕**(`severity=LOW`),便于事后按对方 `Reason` 汇总它到底在发什么钱;
但那一条**建出来就是 `RESOLVED`**,不进未处置清单 —— 同一行写着「已核实无需处理」却挂在待办里,
运营永远清不完,而一页里只要有一批清不完的行整页就没人看了。

**阈值取值只有一处**:`providerLimitsFor(tenant, provider)` = 租户覆盖 ?? 平台默认 ?? 代码默认
(判定纯层 `providerLimitsSpec`)。平台默认 $500 / 单笔、$2000 / 单日;租户可在「限额」页收紧。
**三个读方**(本节的入账闸 · §3.3 的资金保护态 · 提现入口)一律调它 —— 各自拼一遍的形态是
「后台改了一个数,三处只有两处跟着变」。

**日累计按对方 `TransactionDate` 的 GMT+0 自然日**(P-11),与拉单 / 勾对同一把尺子
(`ehDateKeyUtc`,2026-09-06 从 `betdata.ts` 搬进纯层 `elitehubz/spec.ts`,原处再导出)。
自己算日界差 8 小时的表现是**金额侧完全正常、只有归属错**,一句报错都没有 ——
那种错会让这道闸在每天首尾几小时形同虚设。

> **归日怎么存的(执行时的取舍,写在这里免得下一个人去翻代码)**:`ProviderTransaction`
> 上**没有**放对方交易时刻的列,而 `roundSettleTime` 是 cryptogame 的归日基准、不能借用
> (本单不碰 `prisma/`)。所以对方那个时刻与折出来的日键存进**凭证 `metadata`**
> (`providerTxDate` / `unanchoredDay`),日累计按「落库时刻取一批候选行 → 按日键筛」两段取数。
> 候选窗的宽度不是拍的:归日与落库时刻的偏差被 `resolveProviderTxDate` 夹在 ±7 天内
> (超出的判为不可信、回落我方此刻并留痕),所以窗口取 `[日起点 − 7天, 日起点 + 1天 + 7天)`
> **不可能漏行**。读不出日键的行**保守计入**(只会把累计做大 → 更容易触发保护态);
> 反过来「读不出就跳过」会让这道闸静默变成永不触发。
>
> 对方随钱一起给的 `Reason` 与促销三件套(`PromotionEventType/RefNo/Name`,以及文档里另一种
> 形态的 `PromotionEvent` 数组)**原样存进同一份凭证 metadata** —— 人工放行时唯一能看的就是
> 「对方为什么发这笔钱」,丢掉它等于事后无法回答。**不硬塞进别的列**(塞 `gameCode` 会污染
> 按游戏聚合的报表)。

**并发**:玩家级 `pg_advisory_xact_lock('unanchored:{provider}:{租户}:{玩家}')`,锁内重算当日
累计(形状照 `requestWithdrawal` 的日限额闸)。不锁的话两笔并发入账会同时读到旧累计、
双双判为未超阈 —— 而「两笔各 $400、日上限 $500」正是这道闸唯一要挡的形态。

**幂等**:锚仍是 `{厂商码}:{局号}:{交易号}:{Type}`(这两条通道没有局,局号段为空);
撞唯一约束**先查归属** —— 自己的重复回放首次快照,他人的交易号拒 `txRef_conflict`。

**读方在 T08**(2026-09-06 已落地,见下一节)—— 在它之前三列写得下、没有人读,
冻结不生效。`enterUnanchoredHold` 也随 T08 搬进了 `src/lib/fundsHold.ts`(那三列读写的唯一入口)。

守卫:`test/ehUnanchoredCredit.test.ts`(归日与扫描窗的行为断言 · 租户覆盖 ·
`allowNegative` 不许进本区段 · 判定只调纯层 · 取值只经 `providerLimitsFor` ·
保护态只经 `enterUnanchoredHold` 且传 `tx` · 301 · 撞号先查归属 · 路由接线 · LOW 不进待办)。
E2E:`scripts/e2e-elitehubz.ts` 场景 ⑯–㉓。

## 玩家「资金保护态」:写方 · 读方 · 解除(2026-09-06,PRD §3.3 · T08 + T22)

**它是什么**:玩家级的一档**部分冻结** —— 提现被拒、下注被拒(三方 + 本站自研游戏 + 六合彩 + 营销小游戏),其余照常(能登录、能充值、
能看记录)。既有三样都不合身:整户封禁太重、单笔提现风控标记管不到下注、支付密码锁锁的是授权。

**判定只有一份**(纯层 `fundsHoldSpec.evaluateFundsHold`),**读写只有一处**
(IO 层 `src/lib/fundsHold.ts`)。各处直接碰那三列的失败形态是「后台显示已解除,而提现还在被拒」——
两边代码单看都对,只有玩家打客服电话才会被发现。

### 读方(少一个这条链就是断的)

⚠️ 勘误(2026-09-19):原来只有前四行,本站自研游戏与六合彩下注**不拦**,而玩家账户页、拒绝原文、AI 客服知识库一直说「提现与下注都不可用」。
当初 PRD §3.3 的读方清单是从三方接入那一仗的视角列的,自研与六合彩从没被讨论过 —— 漏了,不是定过。
缺口落在「来历不明入账」那一档:余额是正的,那笔钱能在本站游戏下注、变成流水,再变成推荐人可提走的佣金
(推广日结与返水共用 `aggregateDailyTurnover`,含自研局与六合彩)。PO 当日定选项 A,补上下面两行。
欠款那一档行为不变:账本本来就不许借记使余额更负。

| 读方 | 落点 | 拒绝形态 |
|---|---|---|
| 提现入口 | `withdrawals.requestWithdrawal` **开头**,建单事务之前 | 抛 `WithdrawalError`(`DomainError` 子类)→ HTTP 400 + 原文 |
| EliteHubz 扣款 | `ehDeduct`,**幂等短路之后** | `EhCode.PLAYER_INACTIVE`(202)`player_funds_hold` |
| cryptogame 扣款 | `cgBet`,**幂等短路之后** | `CgError.ACCOUNT_FROZEN`(1011)`player_funds_hold` |
| 自研游戏下注 | `games/engine.playGame`,**下注事务内**紧跟 `assertUserActive`、记账之前 | `BetGateError` → `GameError` → HTTP 400 + 原文 |
| 六合彩下注 | `lottery.placeBets`,**下注事务内**紧跟 `assertUserActive`、记账之前 | `BetGateError` → `LotteryError` → HTTP 400 + 原文 |
| 营销小游戏下注(2026-09-19) | `games/minigames/engine.playMinigame`,**下注事务内**紧跟 `assertUserActive`、记账之前(与 `playGame` 同位,闸对齐守卫钉着) | `BetGateError` → `MinigameError` → HTTP 400 + 原文 |
| 看得见 | 后台用户详情(360 抽屉)「资金保护」一格(2026-10-04 前另有用户列表一列,已收进详情);玩家账户页一行 | `StatusTag` 两档 / 玩家端 `--au-*` 状态条 |

三条口径,每一条都有一个安静的错法:

- **拒绝必须透得出原因**。裸 `Error` 会被 `handleError` 当未预期异常 → HTTP 500 +
  「服务器错误,请稍后重试」,真原因被吞掉;更贵的是它把一批**正常拒绝**灌进监控面的
  服务器错误率,真故障被淹掉。
- **钱包侧必须排在幂等短路之后**(与单笔上限闸、租户停用闸同一口径):运营中途挂上/放行时,
  一笔已受理的注重投仍要回首次结果,否则我方报错而对方已成局,两边永久分叉。
- **绝不顺手落低余额信号**(`recordLowBalance`)。那条信号会让玩家页面退全屏 + 弹充值,
  而**充值解不开这种冻结** —— 玩家会一直充、一直被拒。回码同理:不用「余额不足」那一档。

**玩家看到的那句话只有一份**(`FUNDS_HOLD_PLAYER_MESSAGE`),各读方共用,且**不指方位**
(FP-04:客服悬浮球在 <1024px 被摁住,移动端右下角没有那个按钮,而服务端不知道屏宽)。

### 两种原因,解除方式相反

| 原因 | 谁挂的 | 怎么解除 |
|---|---|---|
| `unanchored_credit` | 无锚入账超阈(上一节) | **永不自动解除**,只能后台人工 |
| `negative_balance` | **三条会把玩家现金账户扣成负数的路径**(下一节) | 任何入账落账后余额 ≥ 0 → **同事务自动清空三列** |

**抵平自动解除**接在三条入账路径上(`confirmCryptoDeposit` / `creditCryptoTransfer` /
`creditFiatDeposit`),**逐条各接一次**:合成「文件里调过一次」的话,漏掉的那条路上的玩家
把欠款还清了也永远解不开,而另外两条路的玩家好好的、零报错。落账后从账户行现读余额
(玩家账户是有主账户,恒为实时值),调 `clearFundsHoldOnCredit` → 写审计
`user.funds_hold.auto_clear`,**与入账同事务**。

⚠️ **入账路径只解除、绝不挂上**:没挂保护态时直接短路返回 ——「进保护态」是扣款侧的职责。

**账本副作用:零。** 这一节全部是 `User` 上那三列的读写 + 审计行,不产生任何分录。

### 后台人工解除

`fundsHold.releaseFundsHold`,四条硬要求:**权限 `users.manage`**(不是 `users.view` ——
「能查看 ≠ 能放行」)· **原因必填且服务端校验非空含纯空白**(前端禁用按钮只省一次往返)·
**租户作用域**(来源是会话)· **写审计 `user.funds_hold.release`**,与清空三列同事务。
已经不在保护态时按幂等成功返回(并发双击 / 刚被充值抵平),不是错误。

### `negative_balance` 的写方:玩家欠着平台的钱,要有人知道(2026-09-06 · T22)

**它补的是信号,不是闸。** PRD §3.3 承诺这一档「禁下注禁提现」,而那两道闸**账本早就挡死了**:
不变量是「借记不得使余额转负」,玩家在 −$50 时再下任何一注都是让余额更负的借记,
`postJournal` 当场抛 `InsufficientFundsError`;提现同理无款可提。
**所以本档不许再造第二套判定** —— 两套口径分叉之后「后台说冻着、账本说能扣」最难查。
真正缺的是:**有人欠着平台的钱,今天没有任何人会知道**。

**两条写方**(原第三条「六合彩整期冲正」已随该功能整体下线,2026-09-22;不是一条 —— T22 复核时数同类查出来的):

| 写方 | 为什么它会把玩家扣成负数 | 来源标签 |
|---|---|---|
| `elitehubz/wallet.ehApplyPlan` | 退款族:「取消整局」退本金**并且**收回已派出的彩金(对方 §2.7 明写允许负余额) | `eh_refund` |
| `deposits.reverseDeposit` | 充值冲正/退单:钱已经被花掉,退回去就成了欠款 | `deposit_reversal` |

> `referrals.reverseReferralForRound` 也用 `allowNegative`,但它打在 **REFERRAL 待结算佣金**
> 账户上、不是玩家现金余额 —— 佣金欠款由后续佣金抵扣,与「玩家提不了现」是两件事,不进本档。
> `test/negativeBalanceHold.test.ts` ④ 用**登记表**钉住:`allowNegative` 新出现一个调用点
> 而没进表就红,免得下一条路径造出来的欠款一个信号都没有,而另外几条好好的。

**三样信号,一样都不能少**(挂上那一刻):

1. **保护态**:`enterNegativeBalanceHold`(在 `fundsHold.ts`,与那笔扣款**同一事务**)+ 审计
   `user.funds_hold.enter`。分开写的话存在「钱扣走了、没冻住」的窗口。
2. **风控标记**:`RiskFlag(type='negative_balance')`,严重度 = 欠款 / 阈值,**4 倍以上 HIGH**
   (照 `largeWithdrawal` 的分档)。阈值配成 0 时用平台默认 $100 当刻度 —— 拿 0 当刻度的话
   每一条都是 HIGH,分档等于没有,而那恰恰是信号量最大的一档。
3. **运维告警**:`reportCondition`(**两半都接**)—— 挂上时报警,充值抵平自动解除时报恢复。
   只写报警那一半的形态是「他早就还清了而告警一直挂着,下一次真出事被当成那条还没消」。
   文案说得出**哪个玩家 · 欠多少 · 因为哪一笔**,并且明说「要做的是去追这笔钱,不是去后台改开关」。
   **不带 `href`**(2026-09-19 批 2):这条发给**平台**运维,而 `/admin/risk` 是**租户**页,平台账号点进去会被弹回来 ——
   一个点了到不了的链接比没有链接更糟。无前置下注入账那条告警同理,已一并去掉。

**抵平时,风控标记也一并结掉**(2026-09-19 批 2,PRD `prd/2026-09-18-risk-case-model.md` §3.4)。
`clearNegativeBalanceAlert` 原来只收第 3 样(运维告警),第 2 样一直挂在风控页上 —— 而那是同一件事的两半。
现在把该玩家未结的 `negative_balance` 标记置为已处理(结论「欠款已抵平,系统自动结案」,`resolvedById` 留空 = 系统结的)。
**事务外、尽力而为**:失败只在服务端日志留一行,绝不阻塞入账(与告警那一半同一取舍)。
作用域带**租户 + 玩家 + 类型 + 未结**四件:少任何一件都会结到不该结的行上,而那不会报错。

**阈值取值只有一处** `providerLimits.negativeBalanceThresholdFor`(租户覆盖 ?? 平台默认 ?? 代码默认
−$100)。⚠️ 它长在 **EliteHubz 那张供应商卡**上(全站唯一带这个字段的卡),而三条写方里有两条
根本不属于任何供应商 —— 所以取值收成这一个函数。哪天第二张卡也有了这个字段,必须先回答
「两张填了不同的数取哪个」(取更严 / 按来源分),那是产品决定;守卫会在那一刻变红。

**两档同时存在时谁盖谁:`unanchored_credit` 单向盖过 `negative_balance`**(取严的赢)。
纯层第 1 条让无锚那一档盖过一切,而本档要求 `currentReason === null` 才进 —— 所以:
先欠款、再收到超阈无锚入账 → **升级**成 `unanchored_credit`;先被无锚冻住、再欠款 → **不降级**。
理由是两者解除方式相反:留成 `negative_balance` 的话,玩家充一笔钱就把「对方凭空发的钱要人工看」
静默冲掉了。**已知取舍**:已被无锚冻着的玩家再欠款时**不另出欠款信号** ——
运营人工放行无锚那一档之后,那笔欠款就没有标记了(见 CHANGELOG 未做项)。

**账本副作用:零。** 写方只读刚落账的余额、写 `User` 那三列 + 审计行;标记与告警在**事务之外**
best-effort —— 放进事务里会让一次告警发不出去连带把已经落定的退款整个回滚,而对方那边已经成了。

守卫:`test/fundsHold.test.ts`(读方**逐处各一条**,含本站下注两条 + 「调了 `assertUserActive` 就必须调 `fundsHoldOf`」的反向扫描 · 拒绝类型与码 · 不落低余额信号 ·
文案不指方位 · 那三列的落库写只在 `fundsHold.ts` · 判定层只有一个调用方 · 三条入账路径逐条 ·
入账只解除不挂上 · 阈值与非空原因的裁决无关)· `test/negativeBalanceHold.test.ts`
(分档 · 告警文案 · 谁盖谁 · `allowNegative` 登记表 · 两条写方逐条 · 三个动词逐条 ·
三条入账路径报恢复逐条 · 阈值单源 · **没有新增第二套禁下注/禁提现判定**)。
E2E:`scripts/e2e-elitehubz.ts` 场景 ⑨(真路径挂上 + 标记 + 审计)· ⑩(**未跌破阈值不挂**,
且扣款仍由账本 301 拒)· ㉔–㉗ · ㉘㉙(租户覆盖 / 留空回落,两条分开)· ㉚(两档谁盖谁);
`scripts/e2e-funds-hold-bets.ts`(自研 / 六合彩两条下注路径各走「基线能下 → 挂上被拒且什么都没发生 → 放行恢复」)。

## 三方游戏(EliteHubz)第二份账与逐笔勾对(2026-09-06,PRD §3.7 B1/B2)

**为什么有它**:在此之前这家只有我方一份账 —— 对方多扣一笔、漏派一笔,我方账面全平、零信号。

链路(一条调度任务 `elitehubz-betdata-pull`,每日一次,**勾对没有单独的任务**):

1. **拉**(T12 · 2026-09-15 T02 改按游标补拉,盘点 #13):对方 Bet Data 按**游标补拉**,不再只拉昨天 ——
   游标 = 上次成功拉到的那一天(GMT+0,`SystemState[elitehubz:betdataPull:cursor]`),本轮从
   游标之后一天拉到昨天,**昨天总是重拉一次**(唯一键幂等,不怕重复);判定在纯层
   `src/lib/providerPullCursorSpec.ts` 的 `pullPlan`(cryptogame 的 `cryptogameOrders.ts` 同一套口径)。
   **一轮最多补 7 天**,更早的算超期:不再拉,进服务状况页 summary **亮黄**并给出缺口的首尾日期与天数
   (只给首尾不给整份清单——`SystemState` 存 summary 时截 2000 字,一年的日期列表会把 JSON 截坏)。
   **首次部署没有游标时只拉昨天,不往回补**——没有依据知道之前哪几天缺,补 7 天等于替产品决定回填历史。
   **某一天真拉失败**(网络/对方接口报错)与「超期未拉」是两回事:前者仍然像改造前一样直接抛出、
   进服务状况页 🔴(判据在 `runEhBetdataPull`),已拉成的日子游标照样推进;cryptogame 一天拉失败不抛
   (`failedDay` 记首例、整轮计数照进 summary,前面拉成的日子游标同样已推进)。
   **拉到即冻结**:终态局第二次拉到不同金额不覆盖,`tamperCount+1` 进那一局归属日的 `ProviderDailyStatement`。
2. **对**(T13,`elitehubzReconcile.runEhReconcile`):把**最近 3 天**逐日对一遍,输出四类 ——
   `matched` · `theirsOnly`(对方有我方没有 🔴)· `oursOnly`(我方有对方没有 🟡)· `amountDiff`(🔴)。
3. **写**:结论落当日 `ProviderDailyStatement.diffFlag`,逐局证据链进 `raw.reconcile`
   (每一类的局号 + **两边的金额构成**,单日上限 200 条,超出记 `truncated`)。
4. **报**:🔴 接服务状况页(`cronDegraded` 的 `elitehubz-betdata-pull` 判据)。

**账本副作用:零。** 勾对只读两张表、只写对账单那一行,不产生任何分录 ——
第二份账是每天批量事后拉回的对方账,拿它发钱等于把对方的批处理延迟变成我方的资损面。

五条口径(每一条错了都不报错,只是「差异表看起来很正常」):

- **交易号要拼,不能等值比**。第二份账存的是对方**原始**交易号,我方 `txRef` 是拼过的超集
  `{厂商码}:{局号}:{交易号}:{Type}`。拼法单源 `elitehubzReconcileSpec.ehExpectedBetTxRef`;
  直接等值比的表现是「两张表全部连不起来」,看起来像对方的问题。
- **归日由对方说了算,且要按对方文档的日期格式解析**(2026-09-15 T02,盘点 #13 · K-07)。
  我方 `ProviderTransaction` 上没有对方的结算时刻(`roundSettleTime` 只有 cryptogame 下发),
  所以一局的归属日 = 对方那一局的 `SettleDate`(GMT+0,与拉取落库**同一个函数** `ehDateKeyUtc`);
  对方那边根本没有这一局时才退回用我方落库时刻。两边各算一次日界的话,每天首尾两批注单永远对不上,
  而金额侧完全正常。`Date`/`SettleDate` 字段**两种格式都认**(ISO,与「日-月-年 12 小时制」),
  两种都认不出的局数进服务状况页**亮黄**——认不出不是报错,是悄悄退回按我方落库时刻算归日,
  归属日会悄悄漂移。
- **回看 3 天已改成按游标补拉**(见上文「拉」那一步,最多补 7 天)。拉的时候对方还没结的局是常态,
  它在当天会落成 `oursOnly`;等它真结清、进了后天那一轮的拉取,归日跟着对方挪走 ——
  **只有再对一次才会自愈**。改造前固定回看 3 天,进程停摆超过 3 天的缺口永久对不上;
  现在游标补拉最多兜 7 天,超过 7 天的缺口才会亮黄放弃。
- **「从未拉到对方单」的那一天落 `UNCHECKED`,绝不 `CLEAN`**。两边都是 0 时,
  「对方那天没有交易」与「我方根本没去拉」在数据上一模一样,而后者落绿灯是骗人的。
- **🟡 不上告警面**。`oursOnly` 照样让当日落 `DIFF`(结算页看得见),但不标黄 ——
  在途局天天有,标了这一行永远黄着,真信号被埋在里面。

两处**已知的说不清**(不是缺陷,是今天的数据边界):

- **带促销赠额的局现在一定对不上**。对方的赠额经 `/promowin` 与 `/wallet` 下发,而这两个动词
  我方还是 906 拒 —— 于是对方有、我方没有。结果里用「对方这一局金额全 0」把这一类**标出来**
  (`theirsZeroAmount`),但**不豁免**:它照样算 `theirsOnly`、照样让当日落 `DIFF`。
  那两个动词落地后这一类会自然消失。⚠️ 逐局的 `Gift` 金额**没有落库的列**(拉取批不改 schema),
  所以只能按「金额全 0」这个特征区分,不能直接显示赠额多少。
- **带退款族腿(REFUND/CREDIT)的局,勾对结果对它不作数**。退本金与收回派彩方向相反,
  判定层**不猜** —— 猜错会把一局错判成 `matched`(绿灯骗人)。这类局单独计数并标黄。

E2E:`scripts/e2e-elitehubz-reconcile.ts`(自建 mock 对手盘;我方那份账由**真钱包**写 ——
那是交易号拼法唯一的真凭据)。纯层单测 `test/providerReconcile.test.ts`。

## 游戏方结算的日汇总通用层与两家的结算页(2026-09-06,PRD §3.7 B3)

**账本副作用:零。** 这一层只读两张表 + 一份配置,产出页面数字;公司间打款线下进行。

### 归日是入参,不是常量

归日 / 分桶 / 日聚合 / 日单扫描从 `cryptogameSettlement.ts` 抽进
**`providerSettlementCore.ts`**(取数与落库)+ **`providerSettlementSpec.ts`**(判定,无 IO
无 `server-only`,单测直接喂数据)。`cryptogameSettlement` 改成薄壳,导出的名字一个没变。

| 供应商 | 结算日界 | 日汇总的数从哪来 | 有没有月单 |
|---|---|---|---|
| CryptoGame | **UTC+8**(对方 `roundSettleTime` 口径 A) | 我方 `ProviderTransaction` 按归日分四桶(`aggregateProviderDay`) | 有 |
| EliteHubz | **GMT+0**(对方 `SettleDate`,P-11) | **T13 逐笔勾对那一遍算出来的当日合计**,读 `raw.reconcile` | **没有** |

**两家不同,这就是必须参数化的理由**:写死任何一把,另一家每天首尾两批注单都会错日 ——
而金额侧完全正常、总额也对得上,一句报错都没有。`test/providerSettlementSpec.test.ts` 两家各钉一条,
其中 cryptogame 那条直接钉它自己导出的 `settleDateOf`(用本地造的日历钉的话,把
`SETTLE_TZ_OFFSET_MIN` 改掉照样绿 —— 证伪实测过)。

**EliteHubz 用不上 `bucketDayRows`/`aggregateProviderDay`**:那一族要的是对方下发的归日基准,
这家没有(我方行上只有落库时刻)。硬喂进去每一行都掉进「未归日」桶,而那看起来像
「这一天没有交易」。所以它的当日金额**只有一处**来源 —— 勾对那一遍(归日由对方那一局的
`SettleDate` 决定,判定在 `providerReconcile.resolveDay`)。另算一遍就要再实现一次归日。

### 「陈年未对上」(裁决 D-38)

`oursOnly`(我方有对方没有)在**回看窗口内是常态** —— 对方还没结清的在途局,下一轮勾对会自愈,
所以不上告警面。但窗口一过(EliteHubz 现定 3 天),那一天**再也不会被重对**,剩下的这些
就不可能是在途:**我方账上有真金,对方不认这一局**。结算页单列一档,最陈的排最前。

判据单源 `providerSettlementSpec.isStaleUnmatchedDay`(勾对覆盖的最早那天 = 昨天 −(回看天数−1),
严格早于它 = 陈年)。**窗口内的不许出现在这一档**,两个方向各一条断言。
⚠️ 逐日证据链有单日 200 条上限,所以这一档可能**数不全** —— 页面把「有几天被截断过」写出来,
少列一条就是少一笔要去找对方要的钱。

### 分成率:未配 = 不算应付,只显示 GGR

`PROVIDER_FIELDS.elitehubz.revShareBp`(基点,1500 = 15%),平台卡上配。
取值单源 `revShareBpOf` —— **认不出来一律 `null`,绝不回落成默认值**:对方问题 29
(分成率 / 结算周期 / 汇率口径)至今未答,而一个猜出来的「应付」在页面上和真数长得一模一样,
会被拿去打款。`0` 是配出来的合法费率(对方不分成),**与「没配」分得开**。

### 「本家没有月单」是一句话,不是 0

对方有没有月度结算接口未知。页面显示 `EH_NO_MONTHLY_REASON` 那句话,**不显示一张写着
$0.00 的月度卡片** —— 后者会被当成真数,是「绿灯骗人」的标准形态。

## 三方悬单报表与人工作废(2026-09-06,PRD §3.4 · T09)

**账本副作用:只读那一半为零;作废那一步会真的动钱** —— 一张 `ADJUSTMENT` 凭证
(`HOUSE −` / `USER +`),金额 = 那一局的下注合计。

### 悬单是从我方账本这一侧看的

| | 问的问题 | 数据来自 |
|---|---|---|
| 「陈年未对上」(T14) | **对方认不认这笔账** | 我方的局 ↔ 对方给的注单明细 |
| **悬单(本节)** | **我方这一注有没有下文** | 只看我方 `ProviderTransaction` |

同一局可以同时上两张表,也可以只上一张(对方那边可能压根没这一局,也可能有而一直是 Ongoing)。
**所以它们是两张表,不是一张表的两个筛选** —— 合了之后「对方没给注单」会把「我方这一注悬着」盖掉。

### 判定(纯层 `pendingRoundsSpec.ts`;局键与「什么算下文」三家通用,「没有下文」怎么读按供应商分)

> 勘误(2026-09-10,T10):本节标题原写「三家通用」,判据 ② 原写「没有任何有下文的行」—— T02(裁决 D-105)之后只对 EliteHubz 成立,cryptogame 见下方「按供应商分」那条。

三条**同时**成立才是悬单:① 这一局有 `BET`;② 这一局**还在等下文**(`awaitingSettlement`,见下);
「有没有下文」逐行只问 `closesRound`(2026-09-18 T08 · D-286):派彩 / 退款 / 收回 / 完结锚 / 任何未登记字面值,
**以及 BetNSettle 的下注行**(一回调即完结,输局只有这一行)。
③ 最早那一笔 `BET` **不晚于** `now − pendingRoundHours`(刚好到点算,与注单页「待结算 · 超时」同一个比较 `adminRoundSpec.pendingOverdueAt`)。

> 勘误(2026-09-15,战役「三方游戏修复」T04 · D-121):③ 原写「早于」—— 悬单表折叠用 `<`、注单页用 `>=`,刚好到点的那一局两处结论相反;现在两处同一个比较。

另外两条(2026-09-15 T04 · 盘点 #33):**已退役供应商**(不在能力表 `PROVIDER_CAPS` 里,如 2026-09-04 退役的直连 PP)的局**不进悬单表**(`pendingTableRounds`);
**存量行缺游戏码时折叠前补齐**(`fillMissingRoundGameCodes`,只改判定用的副本、不改库)—— 直连 PP 当年派彩行没写游戏码,
折叠键含游戏码,派彩对不上下注,早已结清的局被判悬单、挂着「作废退回」。同一局(供应商 + 租户 + 玩家 + 局号)只有一款游戏下过注时补上那个码;
两款以上对不上是哪一款时不补,那条下文**对每个候选局都算**(不知道就别说它悬着)。

- **「没有下文」怎么读,按供应商的结算信号分**(能力表 `settlementSignal`,2026-09-08 T02,裁决 D-105):
  EliteHubz `explicit` —— 输了也落完结锚,**没有下文就是还在等**,过阈值才算悬;
  cryptogame `payoutOnly` —— 输了**不发任何事件**,沉默不代表还在跑,所以看对方在下注时给的**预定结算时刻**:
  没到 = 还在等,到了仍无派彩 = 这一局就是输了。**缺预定结算时刻 = 按已结算处理**(裁决 D-115,PO 已接受):
  判「继续等」的话这些输局过阈值后会进悬单表,运营一键作废就是把一笔输掉的注退回去,而且它们永远等不到下文。
  代价:对方真丢派彩、又恰好没给时刻的局,悬单表看不到,走「结算缺口」面板 + 人工调额。
  于是 **cryptogame 到点无派彩的局不在悬单表、也不能从这里作废**(裁决 D-112)。
- **同一个谓词驱动两处**:这张平台悬单表,与租户后台注单页三方局的「待结算」档。注单页在它上面多一档
  **「待结算 · 超时」**(同一个阈值 `pendingRoundHours`,从最早那笔下注起算,刚好到点算超时 ——
  `adminRoundSpec.pendingOverdue`)。**两档各自可筛、互斥**(裁决 D-116):选「待结算」只出还在等且未超时的,
  选「待结算 · 超时」只出已超时的,并集 = 全部还在等的局;自研局两档都整源跳过。
  注单页的筛选在 SQL 里做(`providerRoundsSql` 的 `pendingExpr` / `overdueExpr`),两条判据的 SQL 版
  由 `scripts/e2e-rounds-fold.ts` ⑥ 喂同一批局与纯层逐局对账 —— 读源码的守卫证明不了两边此刻算出同一个答案。
  SQL 版同样**要求局内有下注**(`has_stake`,名单从 `stakeTxnTypes()` 派生;2026-09-15 T04 · 盘点 #15)——
  EliteHubz `/wallet`、`/promowin` 这类带局号、一笔下注都没有的纯钱包动作不算待结算(原来在注单页永久「待结算」)。
  对账夹具含厂牌码(`eh:JILI_…` / `eh:JDB_…` / `eh:PRGM_…` / 无下划线老码 / 游戏码为空)。

- **局键只有一处**:`providerRoundKey`(provider + 玩家 + 游戏码 + 局号)。
  **绝不按 `roundRef` 分组** —— 两家的局号都只是场次号、跨游戏跨玩家会撞号
  (能力表 `compositeRoundRef` 就是为此存在),并成一条之后金额是两个人的和,
  作废它就是照着一个错的数退钱。
- **「什么算下文」由 `PROVIDER_TXN_TYPES` 逐值表态**(`Record<ProviderTxnType, …>`,
  少一个键**编译不过**):`WIN` / `REFUND` / `WINBACK` = 有下文;
  `ADJUST` / `CREDIT` = **旁挂调整,不结清这一局**(对方不经下注直接改余额;
  记成「有下文」的话,给玩家发一笔促销金就会让同一局悬着的本金从报表上消失)。
- **登记表以外的字面值一律当「有下文」**。今天走这一档的是 EliteHubz `/complete` 落的
  完结锚 `COMPLETE`(它不进净额桶,所以不在那张登记表里)。方向是安全的那一边:
  **不知道就别说它悬着** —— 把已经结清的局报成悬单,运营点一下作废就是二次退款。
  代价是新字面值会被当成下文而少报,而少报的那一条下一轮勾对仍然看得见。
- 阈值 `pendingRoundHours` 走 `providerLimits` 那套,**平台级默认 24 小时**,不给租户覆盖
  (这张报表本身是平台侧的)。窗口只看最近 `PENDING_WINDOW_DAYS`(90)天;
  超扫描上限时**明说不出数**,不给半截数 —— 半截的悬单表会让人以为剩下的都结清了。

### 作废:走退款族同一套记账,不另写一套

1. **锁内复检**:锁住这一局全部下注行,**重新折叠一次判定**。从运营看到列表到他点确认,
   中间可能已经派彩了 —— 不复检的形态是「对方刚派完彩,我方又把本金退了一遍」。
2. **一张 `ADJUSTMENT`**:`HOUSE −total` / `USER +total`,`reference` 与幂等键都按局锚拼。
   **不传 `allowNegative`** —— 退的是玩家自己押出去的本金,余额只会上升。
3. **每笔下注一行 `REFUND`**,`txRef = manual:{局锚}:VOID`(多笔时其余带 `#n`),
   `referenceTxRef` 回指原注。`@@unique([provider, txRef])` 天然幂等:重复点击、
   并发两个标签页各点一次,第二次撞唯一约束。
4. **四样副作用经唯一冲正入口** `reverseRoundEffects`(打码 / VIP 经验 / 返佣 / 返水),
   逐样表态、比例恒 1(整局全额撤销)。锚 `{供应商前缀}:{下注 txRef}`,前缀取自
   `providerCapabilities.codePrefix`,**不在这里手拼**。
5. **审计**:操作员 · 原因 · 局号 · 金额 · 四样冲正的返回值。`tenantId` 记 `null`(平台域动作),
   被作废的租户写进 metadata。
6. **原因必填在服务端判两处**(接口层 + 领域层),都判 `trim()` 之后 ——
   前端那个禁用按钮直接打接口就绕过去了。
7′. **作废的审计在退款事务里**(2026-09-19 T19):`provider.pending.void`(`tenantId = null`,平台域;被作废的
   租户写进 metadata)经 `writeAudit({ …, tx })` 写在退款那一个事务里 —— 写不进去退款整体回滚,不会出现
   「钱退了而这一笔没有痕迹」。被拒(原因为空 / 已不是悬单 / 供应商已退役 / 缺参数)在路由写 `.rejected`。

7. **已退役供应商的局拒绝作废**(2026-09-15 T04 · 盘点 #33):`voidPendingRound` 第一步判 `retiredProviderVoidRefusal`,
   命中抛 `PendingVoidError`(人话:已退役供应商的局不走作废),**排在任何取数与记账之前,账本一分不动**。
   悬单表本来就不列这些局,这一道守的是直接打接口的那条路。

**权限是新的一把钥匙 `providers.void`**(平台专属,进 `PLATFORM_ONLY_PERMISSIONS`)。
与 `providers.manage` 分开:**「能配接入」≠「能退钱」**,与「能封号 ≠ 能发钱」同一条先例。

**明确不做超时自动作废**(PO 拍板 P-4):「对方那边到底成没成局」我方答不上来,
自动退款会与对方的补推双付 —— 那是 cryptogame 孤儿自愈必须先查 `final-state` 的同一条理由,
而 EliteHubz 没有对应的权威查询。

### 作废之后对方又发派彩 / 退款

- **退款那一半自动被拒**:作废写的 `REFUND` 行让该注的「已冲抵合计」= 原额,
  退款族判定(`ehRefundSpec`)算出 `remaining = 0` → `ALREADY_REVERSED`。
- **派彩那一半被拒**(2026-09-06 T11 补齐,裁决 D-46):`ehWin` / `ehComplete` 在幂等短路之后
  各判一次「这一局是不是已被作废」(锚 = `providerRoundKey` + `voidTxRef`,与作废写侧同源),
  命中回 `401 ROUND_NOT_FOUND` 并落 `voided_round_credit` 风控标记 + 运营通知。
  **不落流水行**,所以这一笔不会再出现在「作废之后对方又动了这一局」那张表里 ——
  两边结论分叉这件事改由风控标记说出来(拒了之后仍然要有人拿着局号去找对方核)。
  那张表仍然有用:作废之后**真的落了行**的动作(退款族、调整)照旧进表。
- **重新结算与 cryptogame 派彩同样被拒**(2026-09-15 战役「三方游戏修复」T01 · 盘点 #2 #3):检查收进两家共用件
  `refuseIfRoundVoided`(`src/lib/providerRoundVoid.ts`),EliteHubz 的 `ehResettle` 与 cryptogame 的 `cgWin` 接上
  (cryptogame 回 `1006`)。作废接口本来就不按供应商收窄,此前 cryptogame 长局作废之后对方补发派彩照付。

## 三方输局补计:全输局的返佣与活动从「永远拿不到」到自动补上(2026-09-15,战役「三方游戏修复」T06)

> 勘误(2026-09-17):「返佣」那一半已不再依赖补计事件(推广佣金改按每日有效投注结算);补计仍为「输了才发」类活动与缺局监控服务。

**账本副作用**:补计本身**不直接动账本** —— 它只补发一条 `round.settled` 整局结算事件,
真正记账的是返佣计提(`postJournal` 的 `ADJUSTMENT`,`EXTERNAL→REFERRAL`)与活动执行器发放,
两者都是既有路径,补计只是把「没有事件所以没触发」这个洞补上。

### 问题:只在派彩时给信号的厂牌,全输局天然没有终结事件

上一节(悬单报表)已经说明 cryptogame(`payoutOnly` 整家)与 EliteHubz 的 JILI/JDB
(`VENDOR_SETTLEMENT_SIGNAL` 登记的厂牌级 `payoutOnly`)**输了不发任何整局结算信号**。
悬单表按 D-112/D-115 把这类局归为「按已结算处理,不作废、不显示」——那只解决了「别误伤」,
没解决「返佣与『输了才发』类活动永远等不到这一局」这件事。补计任务就是补上这后半截。

### 统一发事件出口(`src/lib/providerRoundSettled.ts`,修盘点 #1)

三条路径(实时 / 补漏 / 补计)**改成统一经这一个函数发 `round.settled`**——此前各自手拼,
锚与聚合口径一旦漂开,同一局会按不同锚被返佣 / 活动各算一次:

- 聚合走 `providerTxnNet.bucketsOf`(投注 = Σ BET − Σ REFUND,派彩 = Σ WIN − Σ WINBACK + Σ CREDIT − Σ ADJUST);
- 局号只经 `eventRoundRef(provider, gameExt, rawRoundRef)`;
- `source` 字段(新增,可选,不 bump 版本)标注来源:`realtime` / `backfill` / `lossAccrual`——
  缺失(老事件)按 `realtime` 处理。

EliteHubz `emitRoundSettled`(五个调用点共用)、cryptogame `cgWin` 内联发射、
`promoBackfill.sweepRoundSettled` 都已改调这一个出口;`test/providerRoundSettledSingleSource.test.ts`
扫全仓,不许再手拼。

### 补计判定(纯层 `src/lib/lossAccrualSpec.ts`)与执行件(`src/lib/lossAccrual.ts`)

一局同时满足六个条件才补计:① 厂牌信号是 `payoutOnly`;② 净投注 > 0;③ 没有任何下文行、
也没有已发出的整局结算事件(BetNSettle 局直接排除,D-261);④ 没有被人工作废;⑤ 已到期
(有 `roundSettleTime` 复用 `awaitingSettlement`,没有就是 `firstBetAt + pendingRoundHours`——
**与悬单表同一个悬单判定小时数**,宽限期同源);⑥ 到期时刻不早于上线水位(`SystemState[
provider-loss-accrual:since]`,首跑只钉水位不出候选,不回补上线前已到期的局)。

补计任务(调度键 `provider-loss-accrual`,10 分钟一轮,跨租户,全平台扫描 `ProviderTransaction`)
按判定补发事件,`txRef` 取该局最后一笔 BET 的 txRef、`occurredAt` = 到期时刻、`source: 'lossAccrual'`。

### 返佣代次键:修 L-131(取消整局 → 重开局 → 重新完结,佣金曾经静默归零)

> 勘误(2026-09-17):本节与下面「迟到派彩重算」描述的逐局计佣入口(`accrueReferralCommission` / `reaccrueReferralCommissionAfterLateSettlement` / 订阅者 `referral-commission`)已随新规则删除 —— 推广佣金改按下线每日有效投注次日结算(见「推广返佣」一章),不再依赖整局结算事件,代次键问题随之不存在。本节保留作历史;`keys.referral` 只剩存量 `RewardGrant` 行在用。

返佣的幂等键此前是稳定值 `ref:{roundId}:{level}`(`RewardGrant` 落一次就永久占住)。
`reverseReferralForRound` 冲回时只删 `ReferralEarning`(账本正确性判据),**不删**
`RewardGrant`(那是「这把键发过」的永久记录)——所以任何「冲回之后按新净额重算」的场景,
若沿用同一把稳定键,`accrueClaimable` 的幂等探针会命中那笔早已存在的 `RewardGrant`,
直接短路、佣金静默归零。这不是补计独有的新缺陷,EliteHubz「取消整局 → 重开局 → 重新完结」
一直在踩(L-131,已用改前代码复现:同一场景改前实测 $0,改后 $7)。

修法是**代次键**:`keys.referral(roundId, level, gen)`——`gen=0`(缺省)是存量键逐字不变;
每冲回一次,下一次重算取 `gen` = 锁内查到的本局本级已有 `RewardGrant` 行数,键变成
`ref:{roundId}:{level}:{n}`。生成计算与写入都在同一个 round 级 advisory 锁
(`ref:{tenantId}:{roundId}`)内完成,两个并发请求不会都查到 `n=0` 而抢同一把新键。

**迟到派彩重算**(`src/lib/promoSubscribers.ts` 的 `referral-commission` 处理器):
非 `lossAccrual` 来源的 `round.settled` 到达时,若同一局之前已有 `source: 'lossAccrual'`
事件、这一局有既有计提行,就在同一把锁内先 `reverseReferralForRound` 再按当下净额重新计提
(`reaccrueReferralCommissionAfterLateSettlement`)。补计按「输」发过的活动奖金**不追回**(勘误 2026-09-17:已随逐局计佣删除)
(PO ③);同一条迟到事件重复投递只是代次再加一,佣金金额不变(允许,PRD §10 已登记)。

### 退役日判定:老存量事件缺 `provider` 时怎么办

`round.settled` 的 `provider` 字段改必填(此前可选)。消费侧遇到缺 `provider` 的事件
(只可能来自上线前已入队的补漏事件):`occurredAt` 早于 PP 退役日
(`providerCapabilities.PP_RETIRED_AT`,2026-09-04)→ 按历史回落(锚逐字不变:返佣 `pp:{roundRef}`、
活动 `provider:{roundRef}`);晚于退役日 → 判畸形,**让这次投递失败**(抛出,走
`promoDispatch` 现有的失败/重试/服务状况页信号),正常路径产生不出这类事件。

### 缺口面板按厂牌重画(`src/lib/providerRoundGapSpec.ts` / `providerRoundGap.ts`,修盘点 #10)

折叠单位从「供应商」改成「供应商 + 厂牌」(`vendorSegmentOfPlatformCode`,与悬单折叠处同一
个函数)。每行八列:① 总局数 ② 实时有结算 ③ 我方补计 ④ 待补 ⑤ 上线前到期 ⑥ 仍缺口
⑦ 补计后迟到派彩 ⑧ 补计后对方注单仍非 Complete(只读核对,D-254 红线不变——不进任何
发放判定)。`explicit` 厂牌(如 EliteHubz 的 PRGM)③④⑤⑦⑧ 恒为 0,没有结算事件直接算
「仍缺口」。宽限期改读各供应商自己的 `pendingRoundHours`,删掉原来全供应商共用的
`GAP_GRACE_HOURS`;`PROVIDER_GAP_STRUCTURAL`(「结构性 · 已知,本面板只度量」)一并删除——
本面板起从只读度量变成同时反映补计覆盖情况。

## 三方游戏(cryptogame)双向签名口径(2026-07-27 与游戏方定版)

```
sign = hex( HMAC-SHA256( secretKey, METHOD \n path \n rawBody \n timestamp \n nonce ) )
四头:X-Operator-Id / X-Timestamp(UTC ms) / X-Nonce / X-Sign(小写 hex)
```

**为什么把端点签进去**:不含端点的签名,同一份请求体能被原样重放到另一个接口,防线只剩
「随机串两分钟内不许重复」这块缓存 —— 而我方是**单进程内存**(对方是 Redis),扩到多实例或
进程重启即出现窗口。可走通的故障:抓一笔派彩回调打到退款接口,派彩金额不超本注时能真的落一笔
退款并占用那个交易号,**真正的派彩随后被幂等吞掉、玩家奖金永不入账**,账本上还变成一笔退款。

**path 的定义(错一点全部验签失败)**:完整 URL 路径,不含协议/域名/端口/查询串;大小写敏感、
不做编码归一、不补也不删尾斜杠;METHOD 一律大写;不允许带查询串。
**运维红线:反向代理不许改写路径**(见 operations.md)。

`test/cryptogameContract.test.ts` 钉住口径,`scripts/e2e-cryptogame.ts` 有一条「拿为 /win 签的
签名打到 /rollback → 1003」的跨端点重放用例——那条用例就是本次改签名的理由本身。

## 三方游戏下注的单笔上限(2026-07-27)

`tenant.config.gameLimits.maxBetCents` 这道闸原本只长在自研游戏引擎上。2026-07-27 补齐到
**三条下注路径共用一个判定** `gameLimits.overBetLimit`:

| 路径 | 拦在哪 | 超限返回 |
|---|---|---|
| 自研游戏 | `games/engine.ts` 下注前 | `GameError`(玩家看到中文原因) |
| cryptogame 无缝钱包 | `cgBet`,**幂等短路之后**、扣款事务之前 | `1008`(不可重试语义) |
| EliteHubz 无缝钱包 | 下注动词,同上 | 见 `integrations/elitehubz/wallet.ts` |

两条口径要记住:

- **必须在幂等短路之后判**。运营中途调低上限时,一笔已受理过的注在重投时仍要返回首次结果 ——
  否则我方开始报错而游戏方那边这注早已成局,两边状态永久分叉。
- **三方拦的是「一次提交的合计金额」**:游戏方把玩家一次多项下注合并成 1 笔扣款发来,
  我们能看见的就是这个合计值(自研那边一注就是一注)。

游戏方 2026-07-25 明确「pilot 阶段服务端不强制限额,超限由平台侧风控处理」——
球在我们这边,漏一个入口就等于该租户的敞口护栏不存在,而后台还显示着一个配置值。
超限错误码待对方定版 `1011` 后替换(第二轮问题清单已提)。

## 注单号:三条下注链路在下注事务内发号(2026-09-10,战役「注单编号与状态」T03)

一笔注单一个 16 位注单号(`YYMMDD` + 10 位随机,前 6 位 = **租户时区的下注日**),三条线共用一个号池,
存进登记表 `RoundNo`(号 = 主键;`(租户, 线, 锚)` 唯一 = 幂等锚)。**后台三处已露出**(2026-09-10 T06)、
**玩家端两处已露出**(2026-09-11 T07:自研结算面板 · 钱包流水)、**AI 客服与六合彩玩家页已露出**(2026-09-11 T08),
见本节末「露出与按号查」与「AI 客服反查业务数据」一节的「注单号」。
**只有下过注的局才有号**(D-124):下注时发;同一局后来的派彩 / 退款 / 作废沿用;上线前的老局第一次被碰到时
**补发**(日期段按这一局第一笔下注那一刻,不是「现在」);一笔下注都没有的纯入账 / 调整**不发**。
**存量**(永远不会再被碰到的老局)由一次性命令 `npm run roundno:backfill` 补(T04,见交接文档 §3),口径与上面的补号一致:
三方按局补(只从 BET 行出发,锚经 `providerRoundKey`)、日期段按这一局第一笔下注那一刻;六合彩没有 `groupId` 的老注一注一个号(D-129)。
它只写 `RoundNo`、业务表只读、不开长事务,与线上发号同时跑时同一局只会有一个号。

| 写入点 | 表态 | 锚 |
|---|---|---|
| 自研 `playGame` | 发号(记 `GameRound` 之后、记账之前,同事务;T07 起记账的 `reference` 就是这个号) | `GameRound.id` |
| cryptogame `cgBet` / EliteHubz `ehDeduct` | 发号(落 BET 行之后;同一局第二注沿用) | `providerRoundKey(BET 行)` |
| cryptogame `cgWin` / `cgRollback` | 补号(按回指的原 BET 行定位这一局;找不到原注不发) | 同上 |
| EliteHubz `ehWin` / `ehComplete` / 退款族(`ehApplyPlan`,取消整局 · 取消指定交易 · 收回派彩 · Resettle · 重开局都经它落账) | 补号(局内有 BET 才补) | 同上 |
| EliteHubz `/wallet` · `/promowin`(`ehUnanchoredCall`)· 退款族里局内无注的调整 | **不发**(不是注单) | — |
| 孤儿注退款 `sweepOrphanBets` · 人工作废 `voidPendingRound` | 补号 | 同上 |
| 六合彩 `placeBets` | 发号(一次提交一个号,同组各注共享,D-107) | `groupId`(规则单源 `roundNo.lotteryAnchorKey`;没有 `groupId` 的老注 = `bet:<注单 id>`,一注一号,D-129) |

三条口径:
- **排在幂等短路之后、同一个事务之内**。同一笔重投走幂等短路原样返回首次结果,根本到不了发号;
  发号失败整笔回滚 —— 账本零变动、没有半截流水、没有半截号。
- **事务里绝不 `create` + 捕获唯一冲突**(会把整个下注事务标成 ABORT,ADR-21 约束 1)。一律
  `createMany({ skipDuplicates })`,没插进去就按锚再读一次:读到 = 同一局被并发抢先,用它;读不到 = 号撞了别的局,换号。
- **连撞 4 次挡下这笔**(D-109)并发一条 `critical` 运营告警(`round-no:exhausted`,不在事务里等它)。
  各协议回自己的「我方内部错误」档(D-123):自研 / 六合彩 → 业务错误「下注失败,请重试」(不是 500);
  cryptogame → `5000`;EliteHubz → `-1` —— 撞号纯随机,对方重投一次几乎一定成功。

时区在事务外取(`reportTzOf`,带缓存)。代价:每注多一次按锚查 + 一次插入;三方每笔派彩多一次按锚查
(cryptogame 的派彩原本「回调带了归日就不回查原注」,现在补号要知道原注是哪一局,所以原注固定查一次、两用)。

### 后台露出与按号查(2026-09-10,T06)

读侧只有一处:`roundNoLookup.ts`(D-131,玩家端 T07 / AI 客服 T08 也经它)。两个函数,**都按租户查**:
`roundNosByAnchor`(给一批锚一次查出号,1000 个一块)· `anchorOfRoundNo`(给一个号反查锚;输入经 `parseRoundNo`,
带不带分隔符都认、号的一部分不认)。锚只经既有函数算(自研 `GameRound.id` · 三方 `providerRoundKey` · 六合彩 `lotteryAnchorKey`);
展示一律 `formatRoundNo`,没有号显示「编号未分配」,**不回退显示别的 id**。只读,不写任何表。

| 露出面 | 号从哪来 | 按号查 |
|---|---|---|
| 后台游戏注单页(首列 + 详情抽屉) | 取完这一页的行之后,每条线各查一次(自研 / 三方),次数不随行数变 | 「注单号 / 局号」框:像注单号 → 反查锚 → 自研按 `id`,三方按 `providerRoundKey` 的四段在折叠 SQL 的**候选阶段**过滤(`COALESCE(gameCode,'')`:NULL 与空串是键里同一段);号属于六合彩 → 空;不像号、或本租户没有这个号 → 照旧按对方局号 / 本地局 id 精确查(D-133) |
| 后台六合彩注单页 | 取回的这批注一次查回(同一次提交同号,无组老注一注一号) | **接口侧**过滤:号 → 锚 → `groupId` 或注单 `id`(`lotteryBetWhereOfAnchor`,`lotteryAnchorKey` 的反函数);认不出 / 别的线 → 空。`take: 200` 不变 |
| 用户 360 抽屉「三方注单明细」 | 对方注单 → 我方那一笔 BET → `providerRoundKey(BET 行)` → 查号;固定两次查询 | — |
| 玩家自研结算面板(T07) | 下注接口直接带出这一局的号(`playGame` 接住 `ensureRoundNo` 的返回值);接口给 16 位纯数字,结算条用 `formatRoundNo` 加分隔符 + 复制 | — |
| 玩家钱包流水「编号」一格(T07) | `walletRoundNo.resolveWalletRefs`:整页按来源**各批量查一次**(最多 8 次,不随行数变),**租户 + 玩家**双作用域,见下 | — |
| AI 客服投注记录(`/api/integrations/support/data` 的 `orders`,2026-09-11 T08) | 取完这一页的行之后三条线各查一次(自研 `GameRound.id` · 三方折叠键 · 六合彩 `lotteryAnchorKey`),次数不随行数变;有号的行多一个 `roundNo`(带横杠),没号的行没有这个键 | `filters.id`:原 id 照样认;像注单号 → 反查锚 → 自研那一局 / 三方那一局 / 六合彩那一次提交的各注;**号属于谁在落到那一笔时核**(三张表都带租户 + 玩家,三方先比锚里的玩家段);号的一部分不认。详见「AI 客服反查业务数据」一节的「注单号」 |
| 六合彩玩家页「我的投注」(`/api/lottery/bets`,2026-09-11 T08) | 取回的这批注一次查回(同一次提交同号,无组老注一注一号);移动卡片与桌面表格各一格,可复制,没号显示「编号未分配」。`take: 100` 不变 | — |

**钱包流水那一格怎么解析(T07,老行不改账本)**:
- **自研新行**:`reference` 本身就是号;**自研老行**(`reference` 仍是 `{游戏}:{玩家}:{nonce}`):`metadata.{game,nonce}` + 当前玩家 →
  `GameRound` → 局 id → 查号。种子轮换会把 nonce 清零,同一玩家同一 (游戏, nonce) 可能有多局,取与这一行时刻最近的那局(下注与建局同一事务)。
- **三方**(D-134 ①):**不从流水 metadata 拼锚**(派彩 / 退款行拿不到下注交易号、孤儿退款没有局号、无锚调账连游戏都可能缺、metadata 里没有玩家)。
  改为分录 id → `ProviderTransaction.journalEntryId` 找到那一笔;它回指了原注(`referenceTxRef`)就从原注那一行算 `providerRoundKey`
  (与 `cgWin` 补号同一个做法 —— 派彩自己的局号可能缺席),否则从它自己算。一局里一笔下注都没有 → 没有号。
- **六合彩**:下注 `lottery:{期}:{组}` → 组锚;撤单 `lottery-cancel:{注单}` → 那一注的组锚(无组老注一注一个锚);
  **按「期 × 玩家」汇总的派彩行**(中奖 / 和局 / 作废退款 / 冲正)对不到单个注单,显示期号「第 N 期」(D-135;期号写侧已在 metadata,缺了才按期次补查)。
- **充值 / 提现**:照旧是充值订单号 / 提现单号(**不叫注单号**);其余行(奖励 / 调整 / 返佣……)与改动前一样显示分录上的关联号。
- 查不到号的游戏行显示「编号未分配」,**不回退显示别的 id**。接口 `/api/wallet/history` **不再原样下发分录的 `reference`**(D-134 ③:
  自研老行与六合彩汇总行里是内部用户 id),改下发 `refKind` + `refValue`;页面每一格自带名字(注单号 / 提现单号 / 充值单号 / 第 N 期),列头改叫「编号」。

360 那一行的连接键按供应商分:cryptogame 对方交易号**就是**我方 txRef;EliteHubz 我方 txRef 是拼过的超集,
经 `ehExpectedBetTxRef` 还原(与勾对同一个函数)。**不拿对方注单自己的字段拼锚**:对方的 `gameCode` 是原始码,
我方流水存的是平台码(`cg:` / `eh:` 前缀),拼出来的锚永远查不到号。找不到我方下注的对方注单 → 「编号未分配」。
平台(超管)跨租户按号查不在这一版(PRD §3.7)。

## 游戏供应商接入开关:关闭 = 拒新局,不是拔电源(2026-09-04,战役 `2026-09-03-供应商接入面`)

在册游戏方(2026-09-04 起**两家**:cryptogame / EliteHubz)的凭据住在库里(`ProviderIntegration` 一家一行),每家有一个平台侧的连接开关。
判定单源 `providerIntegrationSpec.integrationState`,**四态按「最根本的原因」先命中先返回**:

| 态 | 什么时候 | 玩家看到什么 |
|---|---|---|
| `forced-off` | 服务器总闸 `PROVIDER_FORCE_OFF` 命中(优先级最高,后台开着也是关的) | 同下 |
| `disabled` | 平台后台关掉了,必填一个原因(四档,同单款停用) | 「上游维护」→ 整家显示遮罩卡;其余三档整家**从大厅消失** |
| `unconfigured` | 必填项缺任何一个 | 整家不可见(fail-closed,不半开) |
| `enabled` | 配齐且开着 | 正常 |

**关闭的语义是「拒新局」,不是「把这家的一切停掉」** —— 这条最容易写反,写反的形态是资损:

- **拒**:游戏启动 · 钱包认证 · 下注。玩家开不了新局。
- **照常放行**:派彩 · 结算 · 冲正 · 退款 —— 关闭那一刻已经在对方那边成局的注**必须结得掉**,
  否则钱卡在中间,而玩家的余额里没有、对方那边也拿不回来。
- **财务对账照跑**:日结算单拉取、注单明细同步、佣金反转这些**结清侧**的定时任务不受开关影响;
  只有**出站侧**(目录同步、启动探活这类"去招揽新生意"的)跟着停。
  分类在 `providerIntegrationSpec.OUTBOUND_CLASS`,调度器据它分流 —— **接第四家不登记会红**。

**开关生效有一个 5 秒的窗口,这是设计内的**:取值层是 5 秒 TTL 的进程内快照
(stale-while-revalidate)。所以「后台点了关闭 → 真的开不了新局」实测 5.0–5.1 秒 ——
**5 秒 TTL 加一次刷新往返**,不是 5 秒整。多实例部署时这个窗口对每个实例各算一次。
服务器总闸 `PROVIDER_FORCE_OFF` 不受这个窗口影响(判定每次现读环境变量、不进快照),
但改它本身要改 `.env` 并重启进程 —— 所以它快在「不用等 TTL、也不用登后台」,
不在「比点后台开关更快」。日常切断用后台开关,总闸留给「库配错了或后台被误操作」。

**派彩这一侧看的是「配没配齐」(`configured`),不是「开没开」(`state`)** ——
这是上面那条「关闭不拦结清」在代码里的落点,改它之前先想清楚钱会卡在哪。

⚠️ **玩家侧的闸落在 `publishedGameMeta`(可见)与 `isGameAvailable`(可玩),不在
`listProviderGames` 那条目录 SQL 上** —— 后者还被租户上架回填用着,闸放那里会让未启用
供应商的游戏从**后台**也消失,与「后台仍看得见并标未启用」正相反(裁决 D-08)。

## 后台调整用户余额(内控护栏,2026-07-27)

```
POST /api/admin/users {action:'adjust', userId, currency, amount, opRef, reason}
  ① adminScope('users.manage', tenantOnly)   → 平台运营被拒(不代租户调玩家余额)
  ② hasPermission('users.adjust')            → **发钱与封号分权**;租户超管自动持有
  ③ 目标玩家须同租户(!isPlatform 时比对 tenantId)
  ④ overAdjustLimit(minor, maxPerTxCents)    → **按绝对值**判,超限拒绝(主护栏)
  ⑤ 加钱(>0):creditCash.grant(idempotencyKey=adminadj:{userId}:{opRef},
                budgetRef=scope 'mech:admin_adjust')
       └─ 账本: EXTERNAL −amount / USER +amount (ADJUSTMENT reason=admin_adjust)
       └─ RewardGrant(primitive=creditCash.grant) + 统一发放事件
     扣钱(<0):RewardGrant.createMany(skipDuplicates) 作幂等锚
                (primitive=adminAdjust.debit, budgetKind=none —— 往回收不占预算)
       └─ 同一条 ADJUSTMENT 分录,方向相反
  ⑥ 幂等命中 → 返回 {duplicated:true} 并**不写审计**(否则审计笔数比真实发生的多)
  ⑦ AuditLog(user.adjust){currency, amount, reason, opRef} —— **写在上面那笔业务事务里**(2026-09-19 T17):
     审计写不进去 → 余额 / 发放留痕 / 分录一起回滚;幂等短路不写(扣钱那支在事务里 `return`,加钱那支靠 duplicated)
  ⑧ **被拒也记**:超上限 / 预算不足 / 金额为 0 / 格式不对 / 扣到负数 → `user.adjust.rejected`{…, rejectReason=原因原文}
     (写在服务层,直接点与审批通过后执行共用;事务外尽力而为 —— 写失败不改变拒绝本身);路由层的拒绝
     (无权限 / 参数不合法如原因为空 / 越租户 / 提交审批被拒)同一个动作名;转审批 → `user.adjust.pending_approval`
     {金额, 原因, opRef, approvalId, requiredCount}(`approval.submit` 只带 payloadHash,金额与原因要靠这一条)
```

- `opRef` 由后台弹窗 `crypto.randomUUID()` 生成:重试 / 双击 / 刷新重提带同一个值 → 只发一笔;
  换一次操作换一个 opRef → 同额两次不会被误吞。
- 单笔上限 `config.adjustLimits.maxPerTxCents`(租户后台「资金限额」页 `/admin/limits`;
  未配 = 平台默认 $1,000 / 0 = 不限)。**二次确认门槛 = 上限的一半,派生而非另设配置项。**
- 累计预算档 `mech:admin_adjust` 是可选加强:scope 档语义是「没配 = 不限」,所以它挡不住"没人去配",
  真正防手滑的是单笔上限。

文件:`src/app/api/admin/users/route.ts`、`src/lib/adjustLimits.ts`、`src/lib/rewards.ts`。

## 注册 / 登录 / 会话
- 玩家:`/api/auth/{register,login,logout}`(验证码 + 可选 2FA,缺码返回 428);会话 `session.ts` 不可逆 token + httpOnly Cookie。
- 后台:`/api/admin/auth/*`,**独立会话**(`adminSession.ts`,Cookie `bs_admin_session`);玩家账号无法登录后台。域名分离见 `adminHost.ts`。
- 后台账号安全四件(锁号审计 + 通知 · 陌生设备提醒 · 超管强制两步验证 · 替人重置两步验证,2026-09-20)见下文「操作员账号安全」一节。
- **演示一键登录**(2026-09-23,PRD `2026-09-23-mobile-demo-panel`):`POST /api/auth/demo-login { slot }` → 租户只信 Host → `tenant.config.demoMode.enabled` 不为真即 **404** →
  取演示账号 userId(本租户 · PLAYER · ACTIVE;**修订一起两颗按钮是同一个账号**)→ `createSession` + 审计 `demo.login` + 埋点 `user.login` →
  按按钮写 / 清首页版式 Cookie `nfgg_demo_home`(演示 2 = `lotto`)。首页 `loadHomePage` 经 `demoHomeVariant`(开关 + 演示号 + Cookie 三条同时成立)决定是否换成开奖版并多取一块六合彩读侧。**刻意不走**密码 / 2FA / 失败锁定 / 新设备提醒 / 最近国家
  (共享账号:锁定会被别人乱输密码锁死,提醒会刷屏;`test/loginAlert.test.ts` 钉着「必须不接」)。
  演示账号的保护(`isDemoAccount`,**只在开关开着时为真**):已登录接口开头 `assertNotDemoAccount` → 403(账户设置 11 个路由、收款地址增删、
  提现路由——**排在支付密码校验与额度预检之前**、充值建单);`requestWithdrawal` 开头再兜一道(与资金保护闸同位);
  找回类三条(邮箱找回 / 凭证找回 / 完成重置)按「查无此人」回、凭证找回**不累计支付密码失败次数**。无账本副作用。

## 定时调度器(通用 job registry)
```
scripts/worker.mjs (常驻 worker, 每 ~15s) → POST /api/internal/watch (WATCH_TICK_SECRET)
  tick 内: scanAllOnce() + confirmPayoutsOnce() + runDueJobs()
  scanAllOnce (2026-09-13, PRD deposit-scan-idle-cursor-and-lag):
    租户 = 有热地址的 ∪ 有 EVM 链游标行的(空闲租户只处理 EVM 链,波场照旧跳过)
    EVM: 先读链头、再读热地址(顺序承重);零热地址 → 游标跟到 链头−确认数,不拉日志;
         成功时把落后秒数写进 ChainScanStatus.lagSeconds/lagMeasuredAt(报错那轮不写)
    落后判定 chainLagSpec:5 分钟黄 / 30 分钟红 → 服务状况「本租户充值扫描」+ 资金对账各链行
  充值地址接口取加密地址 → issueCryptoDepositAddress:
    getOrCreateDepositAddress 用条件更新认领「冷→热」(续期只延长,永久监听不被缩短)
    认领成功 → 后台 rescanOwnAddress(与「已转账但没到账?」同一个函数,入账幂等锚不变),接口不等
runDueJobs(now)  (src/lib/scheduler.ts, 无 cron/队列中间件, 进程内)
  对每个注册 job:
    认领 claim(cron:<key>, intervalMs): 原子 updateMany where updatedAt<now-interval → count===1 才抢到
      (行不存在则 create;并发/多实例 tick 不会重复跑同一 due job)
    抢到 → 执行 run(),结果写回 SystemState.value = JSON({ok,ranAt,summary|error})(也重置 updatedAt=完成时刻)
    单 job 抛错被吞,不影响其它 job 与扫链/出款
```
已注册 job(周期可在 `JOBS` 调):
- `promo-sweep-settle`(1h)遍历 ACTIVE 租户 → `runPromoSweepExecutor`(SWEEP 规则返现自动结算)
- `promo-dispatch`(15s)批投递事件订阅者;`promo-dispatch-backfill` 补漏
- `bonus-expire`(10min)→ `expireDueBonuses`(锁定奖金到期批量没收,惰性过期仍作读时兜底)
- `risk-sweep`(~20h)→ `runRiskSweeps`(收编原 `maybeRunRiskSweeps` 的私有 `risk:lastSweep` 节流)
- `risk-band-refresh`(6h)→ `refreshRiskBandsAll`(物化风控档;营销硬闸读列,提现仍实时)
- `analytics-archive`(24h)→ 行为埋点归档 + **获客 touch 的 180 天清理**(同一趟车:都是「保留期到了就删」)
- `profile-refresh`(6h)→ `refreshProfilesAll`(用户画像物化:valueScore/valueBand + lifecycle,只写变化行;`invalidConfigs>0` = 有租户坏配置回退默认在跑)

## 事件投递:扇出按订阅者声明判定(2026-09-18,战役「六合彩结算吞吐」T03 · PRD `2026-09-17-lottery-settle-throughput` §3.2)

一条领域事件落库时,同一事务里给「该收它的」每个订阅者写一行投递任务(`EventDispatch`,待处理);
`promo-dispatch`(15s)批量投、immediate 档由发事件方提交后直调。**「该收」不只看事件类型,还看载荷与订阅者声明**:

```
彩票逐注事件 = bet.settled 且载荷 result.drawId 是非空字符串(六合彩每张注单结算发一条)
订阅了 bet.settled 的订阅者注册时必须声明收不收它(Subscriber.lotteryPerBet = 'receive' | 'skip';不声明注册就抛)
  promo-executor  收   (PO Q2′=A:彩票注单照旧计入投注类活动)
  rebate-accrual  不收 (六合彩返水按期、按玩法在 lottery.settled 里算;逐注那一行收到也只是跳过)

四处出口,判定只有一份(dispatchFanOutSpec):
  写入端        analyticsEvents.insert          → fanOutTargets(类型, 载荷, 全部订阅者)
  补发写入端    analyticsEvents.emitForBackfill → 同上
  补漏端        promoBackfill.dispatchBackfillSweep  → 「查缺投递行」SQL 里拼 fanOutExclusionSql(订阅者)
  深回填        promoBackfill.backfillSubscriberFrom → 同一个 SQL 片段
```

- **补漏与深回填必须在 SQL 里排除,不在内存里过滤**:补漏每轮每个(类型 × 订阅者)只取 500 行、游标照样前进 ——
  内存过滤的话,大期次的彩票逐注事件会永久占满这 500 个名额,真正漏投的事件被挤掉、从此补不回来,且零报错。
  深回填不限行数,漏接的形态是「照 runbook 给返水重做一次深回填,几十万行彩票逐注投递行原样回来」。
- **TS 判定与 SQL 片段从同一组常量生成**,同一组样例(`FAN_OUT_SAMPLES`)同时喂单测
  (`test/dispatchFanOutSpec.test.ts`)与 `betting_test` 真库(`scripts/e2e-backfill.ts` ⑥)。
  SQL 片段用 `COALESCE(…, false)` 收口成严格布尔 —— 缺 `drawId` 时不收口,`NOT (NULL)` 会把普通注单也一起滤掉。
- **存量兜底**:`rebate-accrual` 里「收到彩票逐注事件就跳过」那一句**保留**(改成调同一个判定),
  兜上线前已写下、还没跑完的投递行。收敛条件与删除时机见 `docs/roadmap.md` 任务池。
- **账本效果:无变化**。只少写投递行:六合彩每注从 2 行降到 1 行(2026-09-18 改前在 `betting_test` 实测 5 注 = 10 行,
  改后 5 行全是 `promo-executor`;`scripts/e2e-lottery.ts` 钉着)。自研与三方注单的投递行数不变。
- **读投递行的地方**(改写入点先列消费方):`dispatchPendingBatch` / `dispatchImmediate` 按行投递,少掉的那一行本来就会被订阅者跳过;
  服务状况页「事件投递」黄灯读的是累计失败数,只会随之变小;一次性运维巡检只数已退役返佣订阅者的行,不相干。
  **「事件投递补漏」那一行的黄灯是补漏端必须接排除片段的另一个理由**:它的判据是「补回了 N 行 → 应恒为 0」
  (`cronDegraded.ts`),补漏端漏接的话,每一期六合彩都会被补回几万行 `rebate-accrual`,那盏灯从此常亮。

## 获客来源采集(2026-08-02,PRD `2026-08-02-acquisition-capture`)

```
① 判定 + 种标识   middleware.ts (edge runtime, 零 IO 零 fetch)
     地理封锁 451 → 直接返回,**一个 cookie 都不种**(进不了站的人不是获客)
     /admin/*    → 直接返回,既不种标识也不记来源
     缺 bs_av    → 种匿名标识(180 天,httpOnly,SameSite=Lax,**不续期**)
     detectTouch(纯函数,acquisitionSpec.ts):UTM 五件套 / ?ref= / 外部 referrer 任一命中才算
                 直接访问、站内 referrer、空值参数 → null,不记
     命中 → 把来源 base64url 塞进 bs_acq(60 秒,一次性)
             ↓  用 cookie 不用 header:广告落地常带重定向,重定向后 header 会丢
② 玩家端 beacon  TrackBeacon.tsx,整页加载时打一发 POST /api/acq(路由变化不重发)
             ↓
③ 落库          /api/acq:读 bs_acq(**不收请求体**)→ IP 限流 → resolveTenant(按 Host)
                → 30 分钟同来源去重 → GeoIP 查国家(查完即弃,IP 不落库)
                → 建 AcquisitionTouch → 裁到每访客 50 条 → 清掉 bs_acq
                  · 渠道位按 **UTM 优先**(运营显式打的标记更具体,对渠道报表正确)
                  · **推广码 `?ref=` 无条件独立记一列 `refCode`**(2026-08-08 补):
                    此前 UTM 优先会把它挤掉,同时带 UTM 的推广链接归属回落不了 ——
                    代理白带一个人。去重指纹与待归因 cookie 同步带上它:
                    同渠道换个代理是**两次**触达,漏了会被当重复丢弃
             ↓
④ 注册物化      /api/auth/register:读 bs_av → 取本租户最后一条 touch(**只查一次**)
                → **并进 user.create 的 data**(天然原子,不是二次 update)
                → 查询失败吞掉走空值、注册照常成功,但计数 acq:drop:lookup
⑤ 代理归属回落  同一条 touch 再用一次(2026-08-05):注册请求**没带**推广码时,
                referralCodeFromTouch(纯函数):来源是 referral + 活动位非空 + 30 天内
                → 用它当推广码去查上级 → 查得到才算一次回落(查不到静默:过期来源,玩家无从改正)
                → 埋点 user.registered 落 referredVia: 'code' | 'lastTouch'
⑥ 显式推广码校验(2026-09-11,返佣盘点 #5 + PO):注册框可**手填**邀请码,链接带来的码预填在框里
                → 注册框实时调 GET /api/auth/referral-code(按 Host 解析租户、IP 限流、只回答有没有)
                → 注册接口用**同一个** findReferrerByCode 再核:**玩家填的码查不到人 → 400 拦下**
                  (PO 定「拦住,提示改正」;此前静默当普通注册,而注册框写着「已应用」)
                → 推广码格式 10 位数字 + 大写字母(去 0/O/1/I,referralCodeSpec);新注册建号时生成,
                  存量经 ensureReferralCode 换新(推广页懒更新 + 一次性 referralcode:backfill,旧链接失效)
⑦ 回落码预填(2026-09-28 PO:「回落归属可以,但邀请码文本框要自动填上」):
                地址里没带码时,注册框打开即调 GET /api/auth/referral-code/prefill
                → 读 bs_av + 按 Host 解析租户(**不收任何传参**)→ lastTouchFor + referralCodeFromTouch
                  + findReferrerByCode(与⑤同一套判定)→ 查得到人才回码,否则 code: null
                → 框里预填该码(可改可清空,界面不说明来处;玩家已动过这一栏就不覆盖)
                → 提交时带 ref + refPrefilled:归属照显式码走;服务端核 ref 等于本次 touch 算出的回落码
                  才把埋点记成 referredVia: 'lastTouch'(否则预填上线那天「回落在不在跑」的信号就断)
                → 清空后仍按⑤回落(PO 2026-09-14 定 A,不变)
```
- **归因口径 = last non-direct touch**:注册前最后一次**可识别**来源。直接访问不算一次触达,
  否则玩家看完推广链接、隔天自己打开首页再注册,来源会被覆盖成「直接」。
**返佣冲正(2026-08-07 收成一处)**:任何「这一注不算数了」的路径都要调
`referrals.reverseReferralForRound(tx, tenantId, roundId)` —— 全额冲回受益人的待结算账户
(`ADJUSTMENT` / `allowNegative`,佣金可能已被领走,欠款要记着由后续佣金抵扣)并**删掉计提行**。
**两条**路径共用:cryptogame 回滚 · 孤儿扣款自愈退款。(2026-09-04 前是四条,第四条是我方直连 PP 电子的退款 —— 那家整家退役,路径随适配器一起删除;原三条之一「六合彩整期冲正」已于 2026-09-22 随该功能整体下线。)

**孤儿注扫描改成「水位 + 重试名单」,不再每轮从头扫**(2026-09-15,战役「三方游戏修复」T02,
盘点 #12 · 裁决 D-245)。改造前每轮取 48 小时窗口里 200 笔 BET、**不排序**,已判「对方已知」的注
不留任何记号——输掉的注永远没有派彩行指回它,于是每一轮都被重新选中,窗口里超过 200 笔之后
真孤儿可能永远排不进来(被扣的钱不退,服务状况页恒绿)。判定纯层 `src/lib/orphanSweepSpec.ts`:

1. **先重试名单里的**——上一轮查不到结论的那些注,本轮优先重查;
2. **水位之后按时间取 200 笔**(按 `createdAt, id` 升序,不再是"这一轮凑够 200 笔就换一批"那种不排序的取法);
3. **查不到结论进名单**(对方终态接口报错 / 退款事务失败),水位照样推过它——名单记着它,不会丢,
   下一轮继续重查;名单上限 **100 条**,满了就停住水位、不再往后推(后面的注不会被跳过,只是暂时排不到);
4. **名单条目超过 48 小时**——离开重试窗口,从名单里剔掉、**亮黄**(`cryptogame-orphan-sweep` 的
   `retryExpired`)。剔掉不等于没事:其中若有真孤儿,钱要人工核对后退,不会再被自动处理。

推过水位不会漏掉真孤儿的依据:对方契约 `order/final-state` 的 `refundable=false`
(WON / PENDING / LOST / REFUND)不会再变回 NOT_FOUND(注单与扣款同事务落库、读主库);
唯一例外是对方清库,由纪元闸(`cryptogameRecon.ts`)整轮挡住。

**孤儿扣款自愈的退款失败现在有计数**(2026-09-09,C3-13)。那个 catch 原来只看错误码,
而它罩着整个退款事务(`postJournal` / `providerTransaction.create` / `reverseRoundEffects` 全部写入)——
**任何一张表**抛唯一冲突都被当成「已经退过了」跳过,而 `OrphanSweepResult` 里没有 `failed` 这一栏,
于是那笔既不进 `refunded` 也不进任何计数:玩家被扣的钱没退回、服务状况页恒绿。
现在按本仓库对唯一冲突的规矩办 —— **先回查这笔注的退款腿到底落没落地**(`refundLandedFor`,
回查失败倒向「没退到」),真落地了才当幂等竞态跳过,否则 `failed++` + 记首例,
由 `DEGRADED_OF['cryptogame-orphan-sweep']` 标黄。下一轮 sweep 仍会重试,**持续非 0 = 有笔永远退不出去**。
删行是有意的 —— `ReferralEarning` 是「这一局计提过」的整轮判据,留着会让同一局无法重算,
也会让累计口径把撤销掉的佣金算进去。**各写一遍的形态是「某条路径漏了冲正」而两边各自看都正常**,
所以守卫钉住「每条退款路径都必须调它」+「别处不许再写第二份」。

- 与推广返佣仍是**两条不同的线**:`User.referredById` = 谁带来的(分佣依据);
  `User.acq*` = 从哪条路径来的(渠道效果)。同一个推广员可以在多个渠道发链接,两者都记。
- **2026-08-05 起两条线之间有一个方向的连接:代理归属回落。** 玩家点了推广链接当时没注册、
  隔天自己回来注册时,归属从来源回落过来,推广员不再白带一个人。三条口径,都是用户拍板的:
  · **窗口 30 天**(行业惯例;超期不回落)
  · **显式推广码永远优先** —— 玩家此刻用的链接比历史更近
  · **不回填存量玩家** —— 归属是分佣依据,佣金已按旧归属发过钱,改它会让账对不上且两边都不报错
  已知边界(接受并写明):`detectTouch` 里 **UTM 优先于 ref**,所以同时带 UTM 参数的推广链接
  推广码根本没被存下来,那种链接回落不了。推广页生成的是纯 `?ref=` 链接,不受影响。
- **账本零副作用**,不碰钱。
- 保留 180 天(与匿名标识同寿命),清理搭 `analytics-archive` job。

## 用户画像(评分 → 物化 → 圈人;2026-07-29,PRD `2026-07-29-user-profile-dimensions`)
```
指标层 profileMetrics(唯一触库层,批量签名)→ 引擎 profileEngine(纯层:曲线/归一/档位/生命周期)
  ├─ 物化:profile-refresh job(6h)/ scripts/profile-backfill.ts(部署回填,顺序硬性:push 后先回填再放开入口)
  │    → User.valueScore/valueBand/lifecycle → 用户列表筛选 · 营销快照 promoPlayerContext(+valueBand/lifecycle)
  │      · 报表玩家价值分层(S/A/B/C,鲸鱼退役)· 提现审核展示(纯参考)
  ├─ 实时:抽屉用户 360(profile360:五轴雷达 + 生命周期 + 主玩/推广/标签卡;安全轴=100−风险分)
  └─ 配置:Tenant.config.profile(「用户画像」页;保存前预演=previewDistribution 试算不落库;立即重算)
圈人两条路:
  ① 条件式:营销向导「目标人群」→ spec.conditions(player.valueBand/lifecycle in [...])→ 引擎求值
     (riskBand='high' 硬闸不动;fieldValue 加字段必须接线,配对守卫钉住)
  ② 触达式:站内信按玩家维度群发 sendToSegment → 快照圈人(剔高风险+非 ACTIVE,不可关)
     → createMany 逐人定向 Notification(玩家读路径零改动)+ NotificationBatch 批次锚((tenantId,opRef) 幂等)
**两条路 2026-08-05 起共用同一份维度清单**(`segmentSpec.SEGMENT_DIMS`):此前 ① 有九个玩家维度、
② 只有价值档 + 生命周期两个 —— 挽留活动能按流失分发钱,挽留私信却发不出去,运营只能去用户列表
筛出来一个个发。现在站内信也有八个维度(价值档 / 生命周期 / 流失分 / VIP 等级 / 注册天数 /
连续签到 / 注册地 / 运营标签),界面控件由注册表生成。第九个 `player.status` **有意不接**:
账号状态是那两道不可关红线之一,做成可选条件等于让运营勾掉它给封禁账号发促销
(`segmentSpec.SEGMENT_EXCLUDED` 登记,守卫拿营销白名单逐个来对,漏一个就红)。
账本副作用:无 —— 画像只读账本,发钱仍全部经既有营销引擎与其三道闸。
```

文件:`src/lib/scheduler.ts`、`src/app/api/internal/watch/route.ts`、`scripts/worker.mjs`。
> 复用既有 worker / `WATCH_TICK_SECRET` / `SystemState`,**不新增进程/端口/密钥**(勘误 2026-08-25:入口已从 watch tick 拆成独立的 `/api/internal/jobs`,worker 内两条循环各调各的)。新增周期任务只往 `JOBS` 加一条(六合彩开奖、AI 活动时间规则、画像批量计算等未来都挂这)。

## 平台开通租户
```
POST /api/admin/tenants → 事务:
  建 Tenant → 建锁定「超级管理员」角色(全部租户权限) + 标准角色模板
  → 建管理员 Operator(isSuper + 该角色) → ensureTenantGames(初始化游戏可见性)
```
文件:`src/app/api/admin/tenants/route.ts`、`adminSession.ts`、`games.ts`。

## 异地 / 新设备登录提醒(2026-08-06,PRD `2026-08-06-login-alert`)

**触发点只有两处**,都在 `createSession()` **之后**(顺序是机制的一部分,守卫钉住):

| 入口 | 做什么 |
|---|---|
| `api/auth/login` | 完整判定 → 落 `LoginEvent` → 命中就发提醒 |
| `api/auth/register` | `baselineOnly`:只落第一条基线,不判定不发信(注册即首个设备)。**这一行在库里标 `baseline = true`**(2026-09-19,积木台批 4)—— `user.login` 的补漏把这张表当源表,基线行不标出来的话每个新注册玩家都会被补出一条登录事件(详见「账户类触发」那一节) |

**链路**:`recordLogin()` → 读已知集合(近 `knownWindowDays` 天的 `LoginEvent`)
→ 集合两边都空时取**冷启动种子**(该玩家当前有效 `Session` 的 UA + `User.country/lastCountry`)
→ `loginVerdict()` 两维度独立判(设备:归一化 UA 指纹;地点:`lookupCountry(ip)` 的国家)
→ 命中则过降噪闸(滚动 24 小时上限)→ `deliver()` 发站内信(必发)+ 邮件(三条件齐才发)
→ **无论发没发都落一行**(`notifiedAt` 为空表示静默基线 / 被闸拦下 / 租户关了开关)。

**账本副作用:无。** 这条链路不动钱,也不拦提现(ADR-37:只提醒不拦)。

**全程 best-effort**:地理解析、站内信、邮件任一失败都不冒泡,登录照常成功
(调用点还有一层 `.catch`,两层是有意的)。

**保留期**:调度任务 `login-event-cleanup` 每日按**各租户自己的** `retentionDays` 删(默认 180 天)。

**IP 落两列**(2026-09-06 用户拍板,PRD `2026-09-06-tenant-user-list` §6):
`recordLogin` 在同一处、同一刻写 `ip`(**完整值**)与 `ipMasked`(脱敏,`203.0.113.*`)。
⚠️ 这**推翻了**本机制上线时「完整 IP 一律不落库」的口径 —— 旧注释里那句话在
`loginDeviceSpec.ts` / `Profile360Drawer.tsx` 都已加勘误,但你可能先读到别处的旧文案。
- **为什么并存**:存量行只有脱敏值(原始值从没存过,补不回来),而两列由同一处代码同时写,
  脱敏值是完整值的纯函数,不存在漂移;
- **谁读得到**:只有后台 —— `listLoginEvents({ withIp: true })` 返回字段 `ip`(值 = `ip ?? ipMasked`)。
  **玩家侧那条调用连这个键都没有**,「在线会话」给的仍是 `maskIp` 的脱敏值,一个字节没变;
- **不出租户服务器**:`LoginEvent` 整表在捕获排除名单里,完整 IP 不上报中心;
- 隐私边界完整版见 `docs/compliance.md` §8。

**后台用户列表读它**(2026-09-06):`adminUserList` 取每个玩家**最近一条** `LoginEvent`,
渲染成「最后登录 IP / 时间」与「最后登录位置」两列。2026-10-04 起这两列收进用户详情「概览」的「最后登录」一格
(PRD `2026-10-04-user-list-funds`),数据仍由 `adminUserList` 随列表行下发,取法不变。
⚠️ 取法是 **`groupBy` 求每人最近时刻 + 按 (userId, createdAt) 精确取行**,
**不是 Prisma 的 `distinct`** —— 实测(2026-09-06 探针)`distinct` 生成的 SQL 里没有
`DISTINCT ON`,它把符合条件的行全部拉回来在客户端去重,结果完全正确、SQL 看起来也正常,
所以除非再跑一次探针否则没人会发现。守卫 `test/tenantUserList.test.ts` 钉着别改回去。

## 审计页可读与「平台改租户基础配置」的改前改后(2026-09-21,战役「风控与审计整改」批 3 · T31)

审计行写入语义不变(`writeAudit`,资金类同事务 / 被拒转审批尽力而为);变的是**读与展示**:
`adminAuditList.listAdminAudit` 多返回 `ip`(作用域仍是 `accountScope`,只给本组织)→ 两侧共用的 `AuditTable` 渲染:
操作列 = `auditActionLabel(action)`(`.rejected` →「(被拒)」、`.pending_approval` →「(待审批)」由表推导)+ 下一行原始键;
详情格 = `auditDetailSpec.renderAuditDetail(action, metadata)` 一行摘要 + 悬停逐行 + 可展开原文;来源 IP 一列,无 IP 显示「—」。
**平台改租户基础配置**(`PUT /api/admin/tenants/[id]/config`,动作 `tenant.config`):改前快照在 `updateTenantConfig` 行锁内取,
经 `platformConfigAudit.buildPlatformConfigAudit` 走租户侧同一个 `diffTenantConfig`,`metadata = { summary, changes[{path,label,from,to}] }`(只含变化的键);
密钥类路径(词表 + `custody` 整棵子树)`from`/`to` 换成固定文案、路径进 `redactedPaths`。

**审计按对象筛 · 导出 · 保存口径(2026-09-21,T33 含 T37)**:接口 `GET /api/admin/audit` 多收 `targetType` + `targetId`(成对给才生效,只给一个 → 400 说人话),筛选解析与导出**同一个函数** `adminAuditExport.parseAuditFilters`;
`GET /api/admin/audit/export` 导出当前筛选命中的**全集**(`exportAdminAudit`,与列表共用 `filtersOf` 与 `accountScope`;权限仍 `audit.view`),命中超过 `AUDIT_EXPORT_MAX`(2 万)→ 业务拒绝、不截断;
**先写审计 `audit.export`(只记筛选 / 行数 / 时间窗,不记内容)再出文件**。三方成本分摊导出(`provider-settlement` 的 `export=1`)同样先写 `provider.settlement.export`。
审计记录**永久保存、系统不会自动清理**:`src/` 里没有任何运行期代码删审计行(定时任务 `detail-archive` 只删注单类明细表);删除只发生在运维脚本 `scripts/purge-tenants.ts`(整租户清除)与 E2E 夹具清理。库层「只追加」约束未做(PRD 决定 20 已推迟)。

## 操作员账号安全:锁号通知 · 陌生设备提醒 · 超管强制两步验证 · 替人重置(2026-09-20,PRD `2026-09-20-operator-account-security`,战役「风控与审计整改」批 3 · T36)

后台操作员是这个平台最值钱的门。此前连错密码会锁 15 分钟,但**锁了没人知道**;换个陌生设备登录**没有任何提醒**(玩家侧早就有);超管可以只靠一个密码进门、也能自己把两步验证关掉;
⚠️ **2026-09-22 勘误**:「连错密码锁 15 分钟」这句只在这次改动之前成立 —— PO 当天拍板操作员登录改用独立常量 `OPERATOR_LOGIN_LOCK_MS`(5 分钟),不再与玩家登录共用 `LOGIN_LOCK_MS`(15 分钟不变);同批支付密码锁定 `PAYMENT_LOCK_MS` 也从 15 分钟改到 5 分钟。下面「阈值 5 次 · 锁 15 分钟」那句已按新值改写。
操作员丢了验证器**没有任何人能替他重置**。四件事各自的链路:

```
① 锁号(三个调用点只调一个函数 failOperatorAttempt,src/lib/operatorLockAlert.ts)
   登录密码错 · 登录动态码错 · 改密码时旧密码错
     → recordOperatorFailure(数失败次数,阈值 5 次 · 锁 5 分钟 —— 2026-09-22 起用独立常量 `OPERATOR_LOGIN_LOCK_MS`,不再与玩家登录的 `LOGIN_LOCK_MS`(15 分钟)共用)
     → 返回 lock = true 的那一次(且仅那一次,此后锁定期内的请求在路由最前面被 isLocked 挡下,走不到这里):
         审计 admin.login_locked(tenantId = 该操作员的租户,平台操作员为 null;targetId = 操作员 id;
                                 metadata = { until 解锁时刻, via login_password | login_totp | change_password, ip })
         站内信(仅租户侧;平台操作员只有审计):本人 + 同租户持 operators.manage 的其余在职操作员,逐人 sendToOperator
     写审计 / 发通知失败:不阻塞「密码错误」响应,服务端日志留一行
     锁定期内(含输对密码)登录一律被拒,话术带「约 N 分钟后可再试」:N = 解锁时刻向上取整(operatorSecuritySpec.lockedRetryText;时长常量只在 auth.ts,话术里不另写数字)

② 陌生设备提醒(recordOperatorLogin,src/lib/operatorLoginAlert.ts;admin/auth/login 在 createAdminSession 之后调一次)
   平台操作员(tenantId = null)→ 直接返回:不落行、不通知
   租户侧 → 判定全部走共享的 loginDeviceSpec(deviceIdentity / loginVerdict / alertQuotaVerdict / loginAlertConfig,逐字不改)
         → 已知集合 = 该操作员近 knownWindowDays 天的 OperatorLoginEvent(空则用当前有效 OperatorSession 的 UA 当冷启动种子)
         → 命中:总开关(租户「登录提醒」enabled)关着 → 照判、照落行,只是不通知;开着 → 过每日条数上限(maxPerDay)→ 站内信
           收件人同 ① 一份解析(operatorAlertRecipients:本人 + 同租户持 operators.manage 的在职者,必带 tenantId)
         → 无论发没发都落一行 OperatorLoginEvent(notifiedAt 为空 = 静默基线 / 被闸拦下 / 开关关着)
   不存原始 IP、不存 UA 原文,只落 deviceHash / deviceLabel / 脱敏 IP。保留期沿用 login-event-cleanup(同一个任务,扩一张表,不新增定时任务)。
   全程 best-effort:任何一步失败都不挡登录,调用点还有一层 .catch。

③ 超管强制两步验证(页面层闸,与「强制改密」同一处:src/components/admin/AdminRootLayout.tsx)
   Operator.isSuper 这一列为真(平台超管与租户超管都算;不认「挂了超级管理员角色名」那一路)且 twoFactorEnabled 为假
     → 外壳不渲染,除「我的账号安全」页(/admin/security · /platform/security)外一律重定向到那一页,页头写明为什么、带退出登录
       (提示是 warning 样式、标题「请先完成两步验证绑定」;绑定步骤在浏览器本地画二维码(内容 = otpauth 地址,不外送)+ 手输密钥 + 「重新生成」按钮,与「开始设置」调同一个接口)
     → 顺序:先强制改密、后强制绑 2FA;无宽限期、不进放松管控登记表
     → 勘误(2026-09-24):原写「无租户级开关(平台级硬规则)」,已被推翻 —— 见下方 ⑥

⑥ 后台两步验证开关(PRD 2026-09-24-operator-2fa-switch)
   存储:平台总开关 SystemState「operator2fa:enabled」(只有值 '0' 算关,缺失 = 开);租户覆盖 Tenant.config.security.operator2fa ∈ on / off / 缺失(跟随平台)
   取值只走 operatorTwoFactorPolicy.operator2faPolicyFor(读失败按开启并留日志);平台侧操作员只看总开关
   消费方四处:admin/auth/login(loginRequiresTotp —— 关着时不要码、不校验、不累计失败、不写 lastTotpStep)
             · AdminRootLayout 强制绑定闸 · 两个账号安全页(页头强制态与「已被平台关闭」提示)
   改开关:PUT /api/platform/security/operator-2fa(总开关)· PUT /api/admin/tenants/[id]/operator-2fa(租户覆盖,目标只取路径参数)
     → 两个都只放行平台超管(tenantId 为空且 isSuper,assertPlatformSuper);不进审批闸
     → 写入与审计同一事务(security.operator2fa_platform_change / security.operator2fa_tenant_change,metadata 改前改后)
     → 租户覆盖真的变了才通知该租户在职超管一条站内信(事务外、尽力而为);总开关只写审计
   重新开启时不作废关闭期间建立的会话(最长 7 天自然过期,PO 2026-09-24 接受)
     → 不拦接口(PRD §10 已接受的取舍,与强制改密同形)
   admin/2fa/disable:超管直接拒绝(DomainError 子类,话术「超级管理员的两步验证只能由另一位管理员替你重置」);非超管行为不变

④ 替人重置两步验证(POST /api/admin/operators/[id]/reset-2fa,权限 operators.manage,不进审批闸)
   三道账号闸只有一份(operatorSecuritySpec.operatorManageVerdict,与 operators/[id] PATCH 共用):
     同组织(平台只管平台账号、租户只管本租户)· 非超管不能动超管 · 不能重置自己
   原因必填(服务端校验,纯空白也拒);目标没开 2FA → 明确提示、不写审计
   一个事务内:条件更新清空 twoFactorEnabled / twoFactorSecret / lastTotpStep(where twoFactorEnabled = true,
     并发只有先到的那个成功)· 删除该操作员全部会话 · 写审计 operator.2fa_reset(reason / 被重置者邮箱 / wasSuper)
   事务外:通知被重置的本人(租户侧;平台操作员只有审计)
   被重置的超管下次登录仍会被 ③ 强制重新绑定 —— 重置不是绕过强制的通道
   入口:操作员管理页每行操作里的「重置两步验证」(平台与租户共用同一组件);点不动时置灰并说明原因
        (判定与服务端读同一份 operatorSecuritySpec.resetTwoFactorGreyReason)
```

**账本副作用:无。** 四件都不动钱。**读「操作员是否开了 2FA」的地方**(改它先过一遍):登录闸(admin/auth/login)· `2fa` 的 GET / setup / enable / disable 四个接口 ·
操作员列表接口与页面的 2FA 列 · 强制闸(`AdminRootLayout` + 账号安全页)· 重置接口。

**已知取舍(PRD §10)**:平台超管收不到任何通知(通知表要求租户非空);强制只在页面层;操作员没有恢复码;锁号仍只能等锁定时长自愈(操作员登录 5 分钟,2026-09-22 起改短);
有存量会话的老账号第一次被判定后,基线是「本表的行」—— 存量会话里那台别的设备之后再来会被判成新设备一次(与玩家侧 `recordLogin` 逐字同一语义,不是缺陷)。

文件:`src/lib/operatorSecuritySpec.ts`(纯层)· `operatorLockAlert.ts` · `operatorLoginAlert.ts` · `operatorAlertRecipients.ts` · `adminSides.securityPathOf` ·
`src/app/api/admin/operators/[id]/reset-2fa/route.ts` · `src/app/admin/operators/OperatorsClient.tsx`。守卫 `test/operatorSecuritySpec.test.ts` · `test/operatorSecurityWiring.test.ts`,
E2E `scripts/e2e-operator-security-http.ts`(聚合器登记,实例要 `TRUSTED_PROXY=1`)。

## 密码找回 / 重置(2026-08-05)

```
玩家忘记密码
  ├─ 邮箱   : /forgot-password → POST /api/auth/forgot-password
  │            → 只认 emailVerifiedAt != null 的邮箱 → 建令牌 + 发信(不等待,防耗时泄漏)
  │            → 邮件链接 /reset-password?token=…
  └─ 两步验证/支付密码 : POST /api/auth/recover-by-credential
               → 验过直接换到令牌 → 前端带令牌跳 /reset-password

  ⚠️ 原第四条「客服协助」(后台用户列表「协助重置密码」→ 核身说明 + 审批闸 → 一次性码口头交玩家)
     已于 2026-09-22 随该功能整体下线,不再有后台代玩家重置密码的入口。

三条汇合于 POST /api/auth/reset-password → completeReset()
  └─ 同一事务:写新 passwordHash · 吊销**全部**会话 · 落 passwordResetAt/Via · 清登录失败计数
     **不解除两步验证**

账本副作用:无(不动钱)。
**资金侧的连带**:`requestWithdrawal` → `assertWithdrawalLimits` 里的冷静期闸
读 `passwordResetAt`,距上次重置 < `withdrawal.resetCooldownHours`(默认 24)则拒付,
拒绝文案带按租户时区算出的开放时刻。玩家端提现页用同一个判定提前显示。
```


## 玩家进 AI 客服(2026-08-10,PRD `2026-08-10-ai-support-integration-stage1`)

**账本副作用:无。** 这条链路一分钱都不动,也不在本库写任何行 —— 会话存在 ai-support 那边。

```
玩家打开任意玩家端页面
  └─ layout 服务端:resolveTenant() → supportWidgetParams(tenant)
       ├─ 未开通(四项缺一 或 总开关关) → 一个字都不输出,链路到此为止
       └─ 已开通 → 渲染 <SupportWidget origin slug authed>
            ├─ 放占位队列 window.AiSupport = { q: [] }(必须在 loader 之前)
            ├─ 挂 <script src="{origin}/widget.js" data-tenant="{slug}" async>
            └─ authed 时:POST /api/account/support-token
                 ├─ requireUser() → 未登录 401(前端静默走匿名分支)
                 ├─ rateLimit(userId, 30/min)
                 ├─ resolveSupportTarget(tenant) → 解密接入密钥;未开通 → 404
                 ├─ loadSupportAttrs(user) → supportAttrs() 白名单构建(ADR-38 主闸)
                 │    读:User.vipLevel/createdAt · USD 账户余额(落档) · 最近一笔 DEPOSIT
                 │        · WITHDRAWAL 的 PENDING / PROCESSING 计数
                 └─ signSupportToken() → base64url(payload) + "." + hex(HMAC-SHA256)
                      payload = { tenantId(ai-support 的), userId, name, attrs, exp=+5min, jti }
            → window.AiSupport.identify(token)

玩家登出(顶栏菜单 / 个人中心菜单 / 账户页按钮 三个入口)
  └─ playerLogout():先 AiSupport.logout() 切断客服会话,再 POST /api/auth/logout
       顺序不能反 —— 反了页面可能已在跳转,客服那步执行不完
```

**跨仓库的唯一对拍点**:签名口径在两边各有一份实现(ADR-02 禁止共享代码),
`test/supportToken.test.ts` 的固定测试向量是它们唯一的对齐处 —— 该向量已用
ai-support 真实的 `verifySignatureOnly` 验通过。对面改口径而我们不知道时,只有那一条会红。

## AI 客服反查业务数据(2026-08-10,PRD `2026-08-10-support-data-api`,ADR-39)

**方向与上面那条相反**:上面是玩家→我方→客服;这条是**客服→我方**,来查这个玩家的钱。

```
玩家问「我那笔提现到哪了」
  → ai-support 的 AI 判断需要查数据,调它注册的工具
  → POST https://<租户域名>/api/integrations/support/data
       头 X-AiSupport-Signature: t=<ms>,v1=<hex>(灰度期附 v1prev)
       体 { v:1, type:"withdrawals", userId:"<我方真实 userId>", limit:5 }
  → 我方路由:
       ① req.text() 取**原文字节**(先 parse 再 stringify 会让签名失效)
       ② resolveTenant() 按 Host 解析租户 —— tenantId 绝不从请求体取
       ③ 限流(按租户 60/分钟)
       ④ 取该租户的 dataApi 密钥;没有 → 403
       ⑤ 验签:HMAC-SHA256(secret, `${t}.${rawBody}`),±5 分钟窗,任一段验通即放行
       ⑥ 租户 status 必须 ACTIVE
       ⑦ 用户必须属于本租户(tenantId + userId 双作用域),否则 404 user_not_found
       ⑧ 查 → 经 supportDataShape 裁剪成协议白名单字段 → 返回
  → AI 拿到「已打款,链上确认中」这类**中文状态**,组织成回答
```

**五种 type**:`ping`(连通性探测,不带 userId)/ `balance` / `deposits` / `withdrawals` / `orders`。

**账本副作用:零。** 这条路径**永远只读**,源码守卫钉住(出现任何 Prisma 写操作即红)。

**三处口径不是想当然的**(详见 PRD §3.3):

- `balance` **给两个数**:`available` 与 `frozen`。我们是「申请即冻结」(ADR-13),
  提现一提交钱就从余额扣走了 —— 只给 available 的话玩家会看到一个"莫名变少"的数字。
- `deposits` 源是 **`DepositOrder` 而不是 `Transaction`**:Transaction 行只在入账那一刻创建,
  而玩家最常问的「我充的钱怎么还没到」正处于 `CONFIRMING`。用 Transaction 做源这种单查不到,
  AI 会回答"你没有充值记录" —— 比不接数据还糟。
- `withdrawals` 的状态**必须合并 `status` 与 `payoutStatus`**:`COMPLETED` + `SENT`
  意味着钱还在链上确认、没进玩家钱包 —— 说成"已到账"是本功能最容易制造客诉的一格。

**投注记录来自三个来源**(自研 `GameRound` / 三方 / 六合彩 `LotteryBet`),各取 limit+1 条后
内存归并 —— 玩家不知道也不关心这个区别,他问"我昨天玩的那局"三个来源都得能查到。
三个来源的状态模型互不相同。

**三方那一支读我方账本,与后台游戏注单页同一套判据**(2026-09-10,战役「注单编号与状态」T09,裁决 D-111)。
勘误(2026-09-10):本段原写「投注记录来自三张表(… `ProviderBetOrder` …),三方只能看 `settleTime`」——
那是换源之前:读对方每天拉回来的注单表、拿对方的结算时间判结没结(滞后 ≤1 天),同一局 AI 客服与后台可能说两种状态。
现在:

```
这个玩家的 ProviderTransaction(tenantId + userId,只扫这一个人)
  → 按 (时刻, id) 降序一批 200 笔扫**下注**流水(时间窗 / 游标落在下注时刻上)
  → 取这批下注所在各局的**全部**流水(不受时间窗限制 —— 跨窗的局金额不截断)
  → 按 providerRoundKey 折叠:金额 = groupProviderRounds · 还在等吗 = foldPendingRounds
     (各供应商的结算信号 + D-115「预定结算时刻为空 = 不再等」)· 状态键 = roundStatusKey
  → 只认领「第一笔下注就在这一批里」的局 → 按状态筛 → 凑满 limit+1 局才停(先筛后取)
```

- **一行 = 一局**:`id` = 这一局第一笔下注的 `ProviderTransaction.id`,`createdAt` = 第一笔下注时刻;
  金额 = 下注合计,派彩 = 入账合计(与后台注单页的「派彩」同一个数);状态词与后台 `STATUS_TAGS` 逐字相同
  (比原来多出「已退款」一档)。`settledAt` = 最后一笔下文的时刻;cryptogame 沉默的输局取对方给的预定结算时刻;
  还在等、或连预定结算时刻也没有时**省略**(不编一个时间)。只出下过注的局(纯入账不是一笔注单)。
- **翻页锚在第一笔下注**:同一局更晚的下注先被扫到时它不是锚、跳过 —— 一局的流水跨两页也只出现一次;
  游标落在锚上,锚更早的局一定还没出过,所以也不会被跳过。
- **扫描有上限**(每批 200、最多 25 批,不许变成全租户扫描,也不许悄悄截断):翻到上限还没凑够时,
  这一页只给比停下处更新的行、`hasMore = true`、游标从停下处接着翻 —— 可能是**空页**,
  意思是「这一段没有,更早的还没看」,不是「没有」。
- **旧单号兼容一版**(D-133 ③):`filters.id` 同时认换源前的 `ProviderBetOrder.id`(经 `betTxnId` 找到我方那笔下注
  → 它所在的那一局),仍只在这个玩家名下认。拉单表在 AI 客服里只剩这一个用途;**哪一版之后去掉由 PO 定**。
- 守卫:`test/supportProviderRounds.test.ts`(同一局两边同一状态,两个方向各断 · 翻页按局 · 判定路径不读对方);
  真库与后台 SQL 对账:`scripts/e2e-support-filters.ts` ⑪–⑬。

**注单号**(2026-09-11,战役「注单编号与状态」T08,PRD §3.5):

```
filters.id 进来
  → 原 id 照样认(自研 GameRound.id · 六合彩 LotteryBet.id · 三方 T09 新 id / 旧拉单表 id —— 原 id 保留一版)
  → 另外:像注单号吗(parseRoundNo:剥掉横杠空白后是完整 16 位)?
       是 → 查号层 anchorOfRoundNo(只在本租户里查;号的一部分不认)→ 锚 + 属于哪条线
            自研   → 按 GameRound.id 落到那一局
            六合彩 → lotteryBetWhereOfAnchor:groupId(那一次提交的各注都回)或 bet:<注单 id>(那一注)
            三方   → 先核锚里的玩家段 = 当前玩家,再在这个玩家名下按其余三段取第一笔下注 → 它所在那一局
  → 三张表各自仍带 (tenantId, userId):同租户别的玩家的号反查得出锚,落不到他名下的任何一笔 → 空
出站每一行:三条线各查一次号(roundNosByAnchor,次数不随行数变)→ 有号给 roundNo(带横杠),没号不给这个键
```

- **对外协议**:`roundNo` 是我方在对方预置的 `orders` 类型上**追加**的字段(ai-support ADR-48 §二「字段级合并」)。
  对方按「预置 + 声明」的字段清单逐键取值、清单外的键静默丢弃,所以 ping 的 `types[]` 里 `orders` 带
  `fields: [{ key: 'roundNo', label: 注单号 }]`(`supportDataShape.SUPPORT_DECLARED_FIELDS`);合并后 9 个字段,对方上限 10,
  超了整类的字段声明会被丢弃。**声明只在租户点「测试连接」那一刻生效**(交接文档 §2 ⑥之二,D-138)。
- 守卫:`test/supportRoundNo.test.ts`(协议两条硬约束 · 纯层 · 接线);真库:`scripts/e2e-support-filters.ts` ⑭。

**失败信号**:验签失败 / 未配置 / 暂停租户 / 查无此人 → 审计 `support.data_denied`
(同租户同类每小时限一条,防外部扫描把审计表刷成流水表);成功**不记审计**(高频读路径,
一次对话可能查 2-3 次,逐笔写会把真正该看见的操作淹掉)。

**开关**:租户在 `/admin/support` 配的那把密钥即总开关。删掉 = 整块关闭,
AI 立刻回到「账户问题一律转人工」,无 schema 迁移、无数据写入、玩家端零改动。

### 筛选 · 翻页 · 能力声明(2026-08-12,PRD `2026-08-12-support-data-api-capabilities`)

上面那版每次只能给「最近 N 条」。玩家问的其实是**带条件的问题**:「上个月那笔」
「被拒的那笔」「单号 W2026… 那笔」。所以这一版加了三个筛选维度 + 翻页,
并在 `ping` 里**声明**我们支持哪些 —— 声明是对方启用这些参数的唯一依据。

```
POST /api/integrations/support/data
  { v:1, type:"withdrawals", userId, limit:5,
    filters: { status:"已拒绝，金额已退回", dateFrom:"…Z", dateTo:"…Z", id:"…", cursor:"…" } }
  → 我方:
     ① 状态原文 → 反解成数据库条件(充值直查 / 提现枚举 5×5 组合 / 投注按表分派)
     ② 反解不出 → **直接返回空**,绝不退回「最近 N 条」(见下方红线二)
     ③ 条件进 SQL(先筛后取),take = limit + 1 判断还有没有下一页
     ④ 按 (createdAt, id) 键集游标翻页 —— 不用 offset,新数据插进来不会漏行/重行
  ← { rows, hasMore, nextCursor? }

POST … { v:1, type:"ping" }
  ← { ok:true, capabilities: {
        filters: ["dateRange","status","id"], paging: true,
        statusValues: { deposits:[…6], withdrawals:[…7], orders:[…12] },   // orders 2026-09-10 T09 多「已退款」一档
        entries: [{ key:"deposit", label:"去充值", url:"https://<本次请求的域名>/wallet/deposit" }, …7] } }
```

**三条口径,每条都对应一种「不报错但答错」**:

- **红线二 · 先实现再声明。** 没声明的维度对方一律当不支持 —— 那是安全的。
  反过来是事故:声明了 `status` 却没真按它筛,对方把我们原样返回的最近 10 条当成
  筛选结果,AI 于是说**「你没有被拒绝的提现」而其实有**。这不是「答不上」,
  是一个**确定的错误结论**,且两边后台都看着正常。
  所以状态清单**由 label 函数推导**(`STATUS_VALUES`),不手抄第二份;
  反解不出的状态一律返回空;`test/supportDataCaps.test.ts` 两个方向都钉
  (声明 ⊆ 可反解 · 真实枚举 ⊆ 声明),`scripts/e2e-support-filters.ts` 拿真数据验筛得对。
- **对方的硬上限:每类状态 ≤20 个、每个 ≤24 字,超了整类丢弃、不截断、不报错。**
  勘误(2026-08-12):原写「≤12 个,投注类 11 个贴着上限」—— 我方把这个约束提给对方后,
  他们确认 12 是当初拍的保守值、不是技术约束,已放宽到 20。
  我方另设**软线 16**(比硬上限低 4 格):碰到它时该做的是回头合并玩家分不清的档,
  而不是把数字调大 —— 枚举越长,模型选错的概率越高。守卫钉住软线。
- **入口按钮的域名 = 本次请求到达我方所用的 Host**(甲方案)。对方逐条过三道闸
  (域名已登记 / https / 非内网),不合规**整条丢弃且不报错**,表现是「按钮从来不出现」。
  用对方自己填的接口地址的域名,按构造必然在他们白名单里,零配置、不会漂。

**红线三 · 声明只在有人点「测试连接」时被读取,对方不轮询。**
所以改了这里的能力,必须有人回 ai-support 后台点一次,否则「我们说做好了,AI 还是不会用」——
落点写在 `docs/handover-deployment.md` ⑥之二。

**向后兼容**:不带 `filters` 的请求行为与上一版逐字节相同(E2E 有专门一组钉住),
所以先部署我方、再让对方点测试连接,中间任何时刻都不会退化。

## 「放松管控」进审批:一次保存按叶子路径拆开(2026-09-19,战役「风控与审计整改」T13b,PRD `prd/2026-09-18-funds-entry-and-internal-control.md` §3.3「行为」段)

T13a 之后系统能回答「这次保存里哪几项是放松」,但保存仍然一次性直接生效 —— 审批闸开着的租户里,
一个人照样可以单人把自动放行额度调高、把风控规则关掉、把审批人数调低。T13b 把这类改动接进审批闸。

```
PUT /api/admin/tenant  ·  PUT /api/admin/approvals/config
  updateTenantConfig 的**行锁内**(读改写同一把锁):
    before = 锁内快照 → 应用本次全部改动得到 next
    → weakenedControls(before, next, …)                       ← 完整配置,不是被 diff 截断过的清单
    → 闸开不开按**改前**的审批配置判(needsApproval(parseApprovalConfig(before.approvals), 'control.relax'))
       ·「用改后的判」会留一个洞:同一次保存里先关总开关,别的放松项就跟着直接生效了
    → splitWeakenedSave:收紧 / 无关改动照常落库;放松的那几项**还原成改前值**(改前未设的删掉那个键,不写 null)
    → 有要转审批的项 → 先查在途单(有 = 整次拒绝、事务回滚、一格不写)→ 锁内 submitApproval 建单
  锁外:applyTenantConfigEffects(缓存失效 / 撤销在途申请 / 风控档重算)→ 审计 → 响应
       { applied: [路径], pendingApproval: { id, requiredCount, items }, soloExitPaths, soloExitNotice }
```

- **新审批动作 `control.relax`「放松管控」**:提交权限 = 配置保存权限(`settings.manage`),`targetType: 'Tenant'`、
  `targetId = 租户 id` —— 去重键因此是 `id:<租户>`,**同一租户同时只有一张在途单**。
  第二次提交含放松项的保存被**整次拒绝**(409,文案说出在等谁批、多久以前提的);只含收紧的保存不受影响。
  (「整次拒绝而不是收紧生效、放松被拒」是指挥官在 PRD 未写明处的选择:避免运营看到一半成功一半失败。)
- **payload 记「路径 → 改前值 → 改后值」**,`beforeSet` / `afterSet` 显式说「那个键在不在」——
  JSON 会把 `undefined` 整个丢掉,靠字段缺席去猜分不出「未设」与「值是 undefined」。
- **批准执行时在同一把行锁内逐路径比对改前值**(`pathMismatches`,**每一条都比**),任一项被别人改过 →
  整单作废(FAILED)并**点名是哪几项、现在是什么值**;改的是无关路径不作废。
  「批的是内容」,与营销活动的内容指纹同一原则,粒度改为逐路径。
  ⚠️ **审批人数按有效值比,不按原始 JSON 值比** —— 配置里「缺这个键」与「显式写 1」生效完全一样,
  按原始值比会把一张没人动过的单判成「被改过」。
- **落库后的副作用只有一个函数** `tenantConfigEffects.applyTenantConfigEffects`(敞口 / 调额缓存失效 ·
  关闸撤销在途申请 · 风控评分阈值变化后重算物化风控档),**直接保存与审批执行器各调一次**。
  另抄一份的形态是「走审批的那些放松,缓存没失效、风控档没重算」—— 而闸恰恰是给最该被复核的那批改动开的。
- **审批配置本身的放松与「锁死」出口**(Q8 = A,D-329):关总开关、调低任一类人数也算放松,闸开着时进审批。
  只给「锁死」留单人出口 —— 某一类的所需人数已经大于「在职审批人 − 1」(`maxFeasibleRequired`,再也凑不齐)时,
  允许**单人**把这一类调低到凑得齐的数(凑得齐的上限是 0 时即关掉该类);**关总开关只有在所有类都凑不齐时**才许单人做。
  走了这个出口的保存:直接生效 + 审计 `approval.solo_relax_exit` + 通知全租户运营 + 告警条常驻。
  判定纯函数 `approvalSpec.soloRelaxExit`(T14 会让「设人数」与「停用 / 改角色减审批人」共用同一套)。
- **审批页告警条**读**近 7 天所有**放松过管控的配置保存(`controlWeakeningFeed`,判据是审计 metadata 里的
  `weakened: true`,不是动作名),列出是谁、什么时候、放松了哪几项、是不是经过审批 / 走了单人出口。
  原来只读最近一条 `approval.config`,下一次正常保存就把它盖掉。
- **前端**:九个配置表单页 + 审批设置卡都调共用的 `notifyTenantSave`(`components/admin/tenantSaveNotice`)——
  有东西转审批时给一条 10 秒黄色提示说清「哪些已生效 / 哪几项在等谁批 / 批准前仍是旧值」,并**当场回读服务端的值**
  (不回读的话表单上留着运营刚输入的新值,他会以为已经改了)。
- **闸关着时行为不变**:直接生效,审计标 `weakened`(T13a 已做)。
- ~~不在范围:六合彩模板 / 本期赔率与限额、托管国库地址与出款密钥(T13c)。~~
  **勘误(2026-09-19,T13c 已做)**:这两类现在也走同一张「放松管控」审批单,见下一节。
- 文件:`src/lib/controlRelaxSpec.ts`(拆分 / 逐路径比对 / 文案,纯层)· `src/lib/approvalSpec.ts`(新动作 + 锁死出口判定)·
  `src/lib/approvalActions.ts`(执行器)· `src/lib/tenantConfigEffects.ts`(共用副作用)· `src/lib/controlWeakeningFeed.ts`(告警条读侧)·
  `src/lib/tenantSaveResult.ts` + `src/components/admin/tenantSaveNotice.tsx`(前端共用提示)。
  守卫 `test/controlRelax.test.ts`;HTTP E2E `scripts/e2e-control-relax-http.ts`(新动作三态另在 `scripts/e2e-approval-wiring-http.ts`)。

## 六合彩赔率限额与托管国库 / 出款密钥并入「放松管控」(2026-09-19,战役「风控与审计整改」T13c,PRD `prd/2026-09-18-funds-entry-and-internal-control.md` §3.3)

T13b 之后,**租户配置里**的放松项已经要人批。而**改赔率**与**改国库 / 出款地址**不在租户配置里
(或不走 `PUT /api/admin/tenant`),仍然一个人直接生效:一个持 `lottery.manage` 的人可以单人调高任一玩法的赔率,
而那直接决定庄家敞口;改国库地址 = 下一次归集进别人口袋。T13c 把这四条入口接进同一张审批单。

```
PUT  /api/admin/lottery                       模板赔率与限额(同一次请求还带总开关 / 审核人数 / 映射)
POST /api/admin/lottery/draws/[id]  setOdds   本期赔率
                                    publish   本期赔率 + 开盘
PUT  /api/admin/custody  setTreasury · setPayoutSecret · setMinDeposit · setPayoutMode

  各自那一行的锁内(模板 = LotteryConfig 行 · 本期 = LotteryDraw 行 · 托管 = 租户配置行):
    before = 锁内快照 → next = 本次想写的那一份
    → lotteryPlaysWeakenings(before, next, scope) / weakenedControls(before, next, …)
    → 闸开不开按**租户配置里改前的**审批开关判(relaxGateOpen)
    → splitWeakenedSave(…, io: PLAYS_LEAF_IO):放松项还原成改前值,其余照常落库
    → 有要转审批的项 → submitRelaxOrThrow(查在途 + 核提交权限 + 建单,六条保存路径共用一份)
  锁外:审计(带改前改后 + weakened 一族)+ 转审批留痕 + 响应 { applied, pendingApproval }
```

- **路径前缀分派**(`controlRelaxSpec.relaxTargetOf`):`lottery.config.<玩法>.odds.<选项>` / `.maxCents` /
  `.maxOptionCents` · `lottery.draw.<drawId>.<玩法>.…` · 其余 = 租户配置。
  **本期用 `drawId` 不用期号**:期号是运营自己输的自由文本,里面可能有点,而路径按 `.` 分段;
  期号放在 `label` 里(「六合彩 第 20260919001 期 · 特码 · 赔率 01」),审批人看到的仍然是它认得的那个号。
- **什么算放松(PRD 原文,不自己加)**:任一选项赔率调高 · 单注上限 `maxCents` 调高或改成不限 ·
  单选项上限 `maxOptionCents` 调高或改成不限。**两个上限的 `0` = 不限**(与下注闸 `> 0n` 同一口径),
  所以「$1,000 → 0」是调高。`enabled` 打开、`minCents` 调低**不算**。
- **托管那三项进了资金闸登记表**(`configAudit.GATES`,方向 `any`):`custody.treasury.evm` / `.tron` /
  `custody.payoutSecret` —— 任何变化(新设 / 更换 / 清空 / 增删一个地址)都算放松。
  **签名器自报的 `treasury.observed*` 不登记**(`noteObservedTreasury` 是 10 秒一次的轮询,登记它等于每轮开一张单)。
  `deposit.minUsd`(调低)与 `withdrawal.payoutMode`(`any`)本来就在登记表里,T13c 把它们的**写入口**接上。
- **出款密钥全程只有密文**:审批单 payload 存 `secretBox` 密文(加密在 `custody.payoutSecretMutation` 里,锁外做);
  审批页与保存提示只显示「**出款密钥将被更换**」(连密文都不给看,靠 `GateSpec.display` 把展示串换掉);
  审计只记「变了」。执行时 `assertEncryptedPayoutSecretOk` 解密**只为核一遍 ≥24 位的长度闸**(复用 `assertPayoutSecretLength`),
  明文不进返回值、不进日志。国库地址是公开信息:**审计留地址本身,审批摘要只说「N 个地址」**(两个消费方要的东西不一样)。
- **批准执行按前缀分派**(`approvalActions` 的 `control.relax`):一张单只许碰一个存放位置(混了就整单拒绝,
  否则「整单作废」不再成立);模板走 `lotteryConfigStore.applyLotteryConfigRelax`(行锁 + advisory 锁,行可能还不存在),
  本期走 `applyDrawRelax`(逐 drawId 行锁)。
- **两种结局要分开**:内容被别人改过 → **整单作废**并点名(与 T13b 同一条);
  **期次已封盘** → **这一项作废并写明**「第 X 期已封盘,赔率不能再改」,同一张单里别的期次照常处理 ——
  封盘是时间到了,不是有人改了内容,整单作废会让别的期次连坐。作废项写一条 `lottery.setDrawOdds.voided` 审计。
- **`publish` 同时带发布与调高赔率**:**发布立即生效(按原赔率开售)**,调高的赔率进审批。
  顺序是「先落赔率(放松项已还原)→ 再开盘」;赔率的改前改后**并进那一条 `lottery.publish` 审计**,
  不另写一条同名的(一次开盘只留一条,既有 E2E 数的就是这个)。
- **改前改后进审计**(原来 `lottery.saveConfig` 只记 `{ enabled }`、`lottery.setDrawOdds` 连 metadata 都没有):
  `diffLotteryPlays` 产出与租户配置同形的 `changes`,截断口径共用 `configAudit.sortAndCapChanges`。
  告警条的扫描面加了这七个动作名(`controlWeakeningFeed.WEAKENED_ACTIONS`)—— **漏一个 = 那一类放松在页面上整类不可见**;
  审计里另记 `weakenedLabels`,告警条优先读它(本期那一档的人话名里有期号,而路径里只有 drawId)。
- **`submitPermissionOfRelax`**(给 T14):按路径前缀算这张单该要什么权限 —— `lottery.*` → `lottery.manage`,
  其余 → `settings.manage`。注册表里 `control.relax` 的 `submitPermission` 只有一个值,T14 按动作名重核时
  会把六合彩来源的单误判成「提交人没权限」。提交时已按它自检一次。
- **写入口收敛**:`saveLotteryConfig` / `setDrawOdds` 改成调 `lotteryConfigStore` 的带锁写入口
  (模板此前是「锁外读 → 合并 → upsert」,两个运营同时保存会互相整份覆盖);
  `custody.setTreasuryAddresses` / `setPayoutSecret` / `setMinDepositUsd` 只剩 E2E 夹具在用,
  **后台路由不许直调**(守卫扫 `src/app/api/admin`)。
- 文件:`src/lib/lotteryRelaxSpec.ts`(六合彩判定 / 人话渲染 / 审计差异,纯层)· `src/lib/lotteryConfigStore.ts`(两处带锁写入口 + 审批执行)·
  `src/lib/relaxGate.ts`(查在途 + 核权限 + 建单;租户配置保存壳与六合彩 plays 闸)· `src/lib/configAudit.ts`(托管三项进登记表 + `display`)·
  `src/lib/controlRelaxSpec.ts`(前缀分派 / `LeafIO` / `submitPermissionOfRelax`)· `src/lib/custody.ts`(改动回调化 + 长度闸复用)。
  守卫 `test/lotteryCustodyRelax.test.ts`;HTTP E2E `scripts/e2e-lottery-custody-relax-http.ts`
  (两个新提交来源的三态另在 `scripts/e2e-approval-wiring-http.ts` 的 `RELAX_SOURCES`)。

## 「放松管控」判定与审计里的 `weakened` 标记(2026-09-19,战役「风控与审计整改」T13a,PRD `prd/2026-09-18-funds-entry-and-internal-control.md` §3.3)

「放松管控」= 把自动放行额度调高、把风控规则关掉、把审批人数调低……闸在防的那个人,手里就有关闸的开关。T13a 只做**判定与标记**;**接审批是 T13b,见上面那一节**(六合彩与托管仍是 T13c)。

```
PUT /api/admin/tenant
  锁内读改写(updateTenantConfig)→ 取到 before(锁内快照)与 updated.config
  → weakenedControls(before, updated.config, { platformMinDepositUsd })   ← 完整配置,在 diff 截断之前判
  → diffTenantConfig(before, after, weakened)                             ← 只负责标记 + 排序(放松项 > 资金闸 > 其余),再截到 40 条
  → 审计 tenant.limits.update / tenant.update;有放松项时 metadata 多 { weakened: true, weakenedPaths: [...] }(完整清单,不受截断影响)
PUT /api/admin/approvals/config → 同一个 weakenedControls(审批配置那一段在它里面)→ approval.config 审计的 weakened + weakenedPaths
```
⚠️ T13b 之后这两条链上多了「按叶子路径拆开 + 转审批」那一步,判定的位置也挪进了行锁内 —— 见上面那一节。

- **口径只有一份**:资金闸登记表 `configAudit.ts#GATES` 每一项**必填放松方向**(`up` 调高算松 · `down` 调低算松 · `off` 关掉算松 · `on` 打开算松 · `any` 任何变化都算)与**有效值取法**;
  风控规则 10 组 + 评分按 `RiskRules` 类型逐叶子登记;三方资金闸 `providerLimits.<供应商>.<键>` 按 `TENANT_OVERRIDE_KEYS` 逐键登记;审批配置(总开关关 / 某类人数调低)在 `approvalSpec.approvalWeakenings`,`isControlWeakened` 只是它的布尔外衣。
  **固定开启的那几类**(今天只有「六合彩封盘后作废」)**不读审批总开关,所以总开关关着时把它的人数调低照样算放松**(2026-09-20,T20;关卡验收 G1 的 N-2)——
  这时 `control.relax` 本身不要审批,于是按 PRD §4 第 10 条**直接生效、审计标放松、审批页告警条列出**;
  普通动作在总开关关着时有效人数本来就是 0,不报(总开关由开变关只报 `approvals.enabled` 那一条,不再逐类重复一遍)。
  统一入口 `controlWeakening.weakenedControls`(纯层,无 IO)。
- **按有效值比,不按原始 JSON 比**:留空 / 缺失 / 非法 = 回退平台默认,`0` = 不限(上限类)/ 不要(审批类),正数 = 该值。「未设 → 平台默认同值」有效值没变、不算;「未设 → 0」变成不限、算松;`null` / 空串 / 非数字不许被当成 `0`。
  取值一律经各自的取值层(`fundsGateValues` / `withdrawalConfigSpec.parseWithdrawalConfig` / `riskRulesSpec.resolveRiskRules` / `referralConfig` / `checkinConfig` / `providerLimitsSpec`)—— 这些取值 T13a 从带 `server-only` / `prisma` 的原文件**逐字节搬进了纯层**,原文件改成调它(判定与闸读同一段)。
  `deposit.minUsd` 没配时的平台默认取自 env,判定不读 env,由调用方经 `EffectiveContext` 传入。
- **风控规则现在也是资金闸**:改风控规则的审计动作名从 `tenant.update` 变为 `tenant.limits.update`,条目带中文名。
- 不在范围:六合彩赔率与限额、托管国库 / 出款密钥(T13c);返水矩阵 / VIP 金额 / 推广比例 / 打码倍数 / 角色授权 / 支付商户配置(D-326 Q7,进 roadmap 任务池)。
- 文件:`src/lib/controlWeakening.ts`(判定)、`src/lib/configAudit.ts`(登记表与 diff 标记)、`src/lib/fundsGateValues.ts`(自研敞口 / 调额 / 人工入账 / 最小充值的取值)。守卫 `test/controlWeakening.test.ts` · `test/fundsGateValues.test.ts`;HTTP E2E `scripts/e2e-control-weakening-http.ts`。
- **「风控策略」只读总览页是这张登记表的另一个消费方**(2026-09-21 T41):`lib/riskPolicySpec.ts`(纯层)从 `MONEY_GATE_PATHS` / 三方资金闸 / 审批各类推出条目、按方向判「关着」/「已放行」(有效值在放松方向的极端,`on` 方向叫已放行;`any`、取值失败、以及 `REFERENCE_ONLY` 小表里的营销开关与费用 / 最低额类记参考,不判红),`app/admin/risk-policy/` 服务端直出、只读。**登记表新加一道闸,总览自动多一行,但要在 `riskPolicySpec.ROUTES` 补「归哪个流程 · 去哪页」**(漏了落进「未归类」,`test/riskPolicySpec.test.ts` 点名红)。

## 行为型风控标记 = 案件累加(2026-09-19,战役「风控与审计整改」批 2 · T22,PRD `prd/2026-09-18-risk-case-model.md` §3.1)

**一句话**:会随正常行为反复命中的 9 种风控告警,从「每命中一次新开一行」改成「同一玩家同一类只有一个未结**案件**」。
改前一个每分钟下大注的正常大户几分钟被刷成高风险(每笔提现强制人工 · 营销硬拦 · 群发被剔除),运营每分钟收一封站内信。

**种类登记在 `riskTypeLabels.RISK_CASE_KIND`**,`Record<RiskFlagType, …>` 按类型穷举 —— **加一种告警没登记种类,编译不过**。
它是 `raiseFlag` 的**分派依据**,不是展示用的分类:

| 种类 | 类型 | 写入规则 |
|---|---|---|
| **行为型** | 大额投注 · 高频投注 · 大额充值 · 充值高频 · 大额提现 · 异常提现 · 过账套现 · 拆单提现 · 多账户关联 · 对冲下注 | 案件累加(下) |
| **事件型** | 大额中奖 · 充值退单 · 退款后奖金已兑付 · 无前置下注的入账 · 玩家欠款 · 作废后对方仍来派彩 · 活动人工稽核 · 风控判定失败 · 人工入账 · 出款转账争用 ·(`high_risk_user` 只作提现复核原因,不建标记,登记为事件型仅为类型完备) | **一字未动**:窗口去重 + 每次新开一行 |

**两条路二选一,不并存** —— 同一个类型不会两条都走。大额中奖归事件型的理由:六合彩结算后按期落的大奖标记有自己的按期锚
(`LotteryDrawEffect`),`lotteryPostSettle` 还靠标记详情识别旧格式标记,并进案件会让「详情覆盖写」与「按期识别」冲突。

```
raiseFlag(type, severity, detail, [事务客户端])
  ├─ 事件型 → 原路径:窗口内查未处理标记 → dedupeSwallows 判吞不吞 → 每次 create 一行
  └─ 行为型 → raiseBehaviorCase
       ① **不加锁**读一次「最新一条未结案件」(租户+玩家+类型+OPEN,createdAt desc)
          decideCaseWrite = skip → **什么都不写、不开事务、不加锁、不通知**,返回 false
            判 skip 的条件:有未结案件 且 `lastHitAt ?? createdAt` 距现在 < 10 分钟 且 这次严重度不高于已有
       ② 要写才进事务(调用方传了事务就用它,没传就自己开一个 —— advisory 锁只能在事务里取):
          pg_advisory_xact_lock(hashtextextended('risk-case:<租户>:<玩家>:<类型>', 0))   ← 64 位,键带租户与类型
          **加锁后重新读一遍**再判(不重读的话并发会各按锁外快照 create,同一类冒出两条)
       ③ update / escalate → **条件更新** WHERE id=? AND tenantId=? AND status='OPEN'
            写 lastHitAt=现在 · severity=两者较高 · detail=这一次(覆盖写)
            命中 0 行 = 运营刚把它结了(结案路由不取这把锁)→ 视作没有未结案件,**新开一条**,已结的那条不被复活
          create → 新开一行(lastHitAt 不写,读侧回落 createdAt)
       返回值 = 「这一次是新开**或升级**」—— 调用点全是 `if (created) notifyOperators…`,含义不许悄悄改
```

判定在纯层 `riskDedupeSpec.decideCaseWrite`(`create` / `skip` / `update` / `escalate`,无 IO、可喂真实形状跑)。
**升级判在节流之前**:反过来的话,大户在 10 分钟里从中档打到高危,那次升级会被吞掉 = 预警失声。

**为什么要 10 分钟写入节流**(`CASE_TOUCH_INTERVAL_MS`):命中是**热路径**(大户每一注都命中),
而 `RiskFlag` 整表被上报捕获(每次 `UPDATE` 都落一条出站事件)—— 每次命中都改库,就把原来「一天一条」变成「每注一条」。
代价:`detail` 与 `lastHitAt` 最多滞后 10 分钟,PRD §10 已登记。

**账本副作用:零。** 本节不动任何钱。

**连带**:多账号的两条写入路径(注册 / 提现时的实时命中,与每 20 小时的巡检)现在**同走一个累加**,
不再每约 40 小时对同一个没处理的人再打一条(盘点 #16)。**存量重复未结行不合并、不写清理脚本**(开发阶段数据);
新命中只更新**最新那一条**,旧的留着让运营结掉。**不加数据库唯一约束**(在已有表上加会被发布流水线判成「可能丢数据」)。

守卫 `test/riskCaseModel.test.ts`(种类登记 / 纯判定 / 接线四件 / 9 个落点逐条 / 两处小修);
行为端到端 `scripts/e2e-risk-case.ts`(零写入探针 · 并发 20 次 · 结案与命中交错 · 跨租户 · 多账号两条路径 · 两处小修);
`scripts/e2e-risk-detection.ts` ⑨ ⑫ 按新口径改了断言(事件型那一组一个字没改,另加「事件型的 `lastHitAt` 必须保持为空」)。

## 风险档按「未结案件的类别」计分(2026-09-19,批 2 · T23,PRD `prd/2026-09-18-risk-case-model.md` §3.2)

**一句话**:风险分从「有几条未处理告警」改成「**有几类未结案件**」——同一玩家同一类只计一次,取该类里最严重的那一档。
T22 让写入侧「一人一类一个未结案件」,这一步把**读侧的计分口径**对齐;库里存量的重复未结行(T22 之前留下的)因此**立刻不再重复计分**,不依赖任何合并脚本。

```
computeScore(未结标记[], 高风险阈值)          ← src/lib/riskProfile.ts,**全站唯一一处算分**
  ① 按 type 分组,每组取最高严重度            ← 同类 60 行 = 1 类;行为型与事件型一视同仁
  ② 旗标分 = 高类数×20 + 中类数×8 + 低类数×2   ← 权重一个没动
  ③ + 新号大额充值 10(账户 < 3 天 且 已入账充值 ≥ $1,000)
  ④ 夹到 0–100 → 档位:≥ 阈值 = 高 · ≥ 阈值/2(四舍五入)= 中 · 其余 = 低
```

**去掉的两项**(PO 批,D-343 Q2):「充值退单 / 冲正」(按 REVERSED 充值单数 ×20)与「充提比偏高」(提/充 ≥ 80% 加 15)——
前者与「充值退单」告警重复计分,后者与「过账套现」告警是同一关注点。两条对应的聚合查询(退单计数、提现求和)**也一并从批量算分里删掉**;
抽屉里的「累计提现」「充值退单」两格**保留**,它们是展示,不是计分。
**连带**:租户把「充值退单」规则关掉之后,退单从此完全不计分(原来那一项不看规则开关)。已在 PRD §10 登记。

**五个读口径共用这一个函数**,改一处五处同时变:
提现路由实时判档(`riskBandOf`)· 6 小时物化档刷新(`refreshRiskBands`,阈值改动后 `PUT /api/admin/tenant` 也会触发一次)·
用户列表(`adminUserList`)· 玩家 360(`profile360`)· 风险画像抽屉(`getRiskProfile`)。
**两条口径刻意不同、算分必须同源**:提现走实时(低频、安全判定),营销硬闸与群发剔除走物化列(高频)。
前一半由 `scripts/e2e-risk-band.ts` ⑦ 钉(提现不许改读物化列),后一半由 `test/riskBandDualRead.test.ts` 钉(五个落点逐条)。

**账本副作用:零。** 本节不动任何钱,变的是「谁被判成高风险」——高风险的后果仍是那三样:每笔提现强制人工 · 营销奖励硬拦 · 群发剔除。
**行为变化如实写明**:凑够默认 60 分需要约**三类**不同的高危未结案件,「高」比改前难触发(有意;要更敏感就在风控规则页调低阈值)。
物化档按既有 6 小时周期自然更新,**不做一次性刷新**,上线后最多滞后 6 小时才全部反映新口径。

守卫 `test/riskScoreByCase.test.ts`(纯函数喂真实形状:同类多行只计一次 / 取最高 / 多类叠加 / 夹 0–100 / 阈值边界与租户改阈值 / 新号大额充值两条边界 / 因子文案);
`test/riskBandDualRead.test.ts`(接线,五个读口径逐条 —— 这个文件此前**被注释引用却并不存在**,T23 补出来并改了那段注释);
端到端 `scripts/e2e-risk-band.ts` ⑧⑨(真实数据回归:5 笔退单 + 90% 充提比 = 0 分 · 同类 5 行 = 8 分 · **60 分钟每分钟一注 $150 → 一个案件 / 8 分 / 低档,提现与营销都不被拦**)。

⚠️ **既有用例里「造一个高风险玩家」的夹具要写成三个不同类型**,不能同一类型连开三行 ——
按类计分之后那是 20 分、低档。`scripts/e2e-risk-band.ts` ② 与 `scripts/e2e-risk-detection.ts` 的
`threeHighFlags` 两处已按此改(**断言意图一字未变**,仍是「达阈 → 高风险」)。
这两处的检索面是「谁造了多条风控标记」(`riskFlag.create` / `createMany` 全仓),
**不是**「谁提到了 `riskBand` / `scoreUsers`」—— 后者漏掉走 HTTP 间接依赖分数的那一批。

### 告警页怎么把这些案件摆给运营看(2026-09-19 批 2 · T24,PRD §3.3)

`/admin/risk`。**账本副作用:零**;处置接口与所有写入路径一字未动,本节只改「怎么排、怎么显示」。

- **排序**(读侧 `adminRiskList.riskListOrder`,口径只有这一份,列表查询直接用它):
  「待处理」= 严重度降序 → 创建时间**升序**(**等待最久的在前**)→ `id` 升序;
  「已处理 / 全部」= 原来的严重度降序 → 创建时间降序 → `id` 降序。
  改前三档都是时间降序,于是老的高危案件被新的挤到后面几页,而运营每天只看第一页。
  末尾那个 `id` 是**翻页稳定**用的(关联扫描一次建一簇,同一时刻的几条只按时间排会在两页之间重复或丢失)。
  计数口径 `countOpenRiskFlags` 没动 —— 顶栏待办、侧栏角标与页内角标仍是同一个数。
- **「持续」列**:行为型显示「首次 → 最近一次」(相对时间;`lastHitAt` 为空 = 还没被累加过 / 批 2 之前的存量行,
  **回落首次**,于是两段相同);事件型一律占位「—」。**按类型的种类判(`RISK_CASE_KIND`),不按字段是不是空判**。
  相对时间的**基准由服务端给**(读侧多返回 `createdAgoMs` / `lastHitAgoMs`,先例是服务状况页的 `lastSeenMs`)——
  页面自己取 `Date.now()` 的话,服务端直出那一份 HTML 与浏览器首渲染必然算出不同值 = 水合失败,
  而属性 / 文本类水合失败在生产构建里几乎不留痕迹。
- **详情格**:改前是把 `detail` 逐项拼成「英文键: 原始值」(`amount: 25000` 是**分**,`sides: ["BIG","SMALL"]`)。
  现在按类型登记一张**详情字段表**(纯层 `riskDetailSpec.RISK_DETAIL_FIELDS`,`Record<RiskFlagType, …>` 穷举,
  **漏登记编译不过**):关键字段用中文名 + 美元直接展开在格子里,其余进悬停;
  **金额一律走共享金额外壳**(`money.formatUsd` / `formatUsdCents`),每个键的单位逐个核过写入处 ——
  有的是美元数、有的是最小单位串、有的带 ` USD` 后缀,喂错的形态是数字大一百倍而不是报错;
  时间按**租户时区**(格式化器由页面传进纯层);**没登记的键按键名原样进悬停,不许消失、也不进格子**。
  对冲告警的 A / B 是谁、押的哪两面、各多少钱**直接展开且逐位对齐**(`accounts` / `sides` / `amounts` 三组同序,
  `buildHedgeAlert` 那边钉着这个顺序)—— roadmap 那两行(D-306 ② · 英文字段名与「分」)由这张表一起承接。
- 列宽走档位常量,`scroll.x` = 各列宽之和(实机量过:1350 与 1920 下逐行行高一致、零 console 报错)。

守卫 `test/riskCasePage.test.ts`(排序三条 / 持续列四条 / 登记表穷举与自洽 / 渲染按真实 `detail` 形状逐条 / 接线四条);
列宽那条仍在 `test/riskWithdrawalUi.test.ts` ④。

## 审批语义:按动作的批准权限 · 人数与现实对齐 · 执行前重核 · 每种结局留痕与通知(2026-09-20,战役「风控与审计整改」T14,PRD `prd/2026-09-18-funds-entry-and-internal-control.md` §3.4 + 台账 D-341)

闸本身(谁提、几人批、怎么执行)是 2026-08-02 交付的;T14 补的是**语义上的四个缝** —— 每一个的失效形态都是「后台看起来一切正常」。

### ① 谁批得了:权限长在动作上

```
APPROVAL_ACTIONS[].approvePermission   ← 今天全是 approvals.review(T15 会给六合彩作废配 lottery.review)
  ├ GET  /api/admin/approvals      → approvableActionKeys(租户, 我) → 待我审只列「我批得了的、且不是我自己提交的」(TW5,2026-09-21;此前也列自己提交的灰态),历史列「我批得了的 + 我提交的」;一类都批不了才 403
  ├ POST /api/admin/approvals      → actionKeyOfRequest → approvePermissionOf(动作) → 按这一类判,不写死
  └ 侧栏角标 pendingCountFor        → 页签条件 `inboxWhereOf` 再收窄(只要待审 · 我没批过)= 页签里 canApprove 的行数(各算一遍 = 角标说 3 条、点进去能批的 1 条)
```

### ② 人数与现实对齐(「设人数」与「减审批人」共用一个判定)

```
approvals.countApproversByAction(租户) → { 动作 → 批得了这一类的在职操作员数 }   ← 按动作分,不是一个总数
  ├ 保存审批人数 PUT /api/admin/approvals/config → requirementsFeasible(改前, 改后, 计数)
  │    只判**这次调高**的那几类:required > 该类人数 − 1 → 400 并说出是哪一类、现有几人、最多能要求几人
  │    ⚠️ 调低 / 关掉 / **维持原值**都不判 —— 存量已经超配的租户要靠 Q8 单人出口逐类解开,判了就连自救都做不成
  └ 减审批人四个入口(审批配置 PUT / 操作员停用·改角色 / 删操作员 / 角色改权限)
       → approverCountsAfter(租户, 这次改了什么) → canReduceApprovers → 任一类凑不齐就拒,并点名是哪一类、还剩几人
```
旧口径只要求「总审批人 ≥ 2」:一类要 3 人批而只剩 3 名审批人时照样放行,而那一类从此永远凑不齐、7 天后静默过期。

**Q8 = B(D-341)**:`approvals.enabled` 的单人锁死出口只看**「放松管控」这一类**凑不凑得齐 —— 关总开关这件事自己就要经它批。原口径(所有类都凑不齐)会被一个与它无关的类堵死(某类配成 0 = 永远凑得齐 → 不给出口 → 总开关再也关不掉)。

### ③ 执行前重核(在 `action.execute` 之前)

```
approveRequest → 达标 → executeClaimed
   recheckActors: 逐个已投票的人仍在职 + 仍有该动作的**批准**权限
                  提交人仍在职 + 仍有该动作的**提交**权限(control.relax 按路径前缀算,见 submitPermissionOfRelax)
   任一不过 → fail(说清谁、为什么) → FAILED + approval.failed 审计 + 通知提交人;**业务动作一点都不执行**
```

### ④ 每种结局留痕 + 通知提交人

```
finalizeStale(唯一实现,三处清扫都调它:提交撞占位 / 批准前惰性判定 / 列表读取)
   updateMany(带状态守卫) → 命中 0 行就什么都不写(三处会先后碰到同一行,写两条审计运营会数成两次)
   → approval.expired | approval.interrupted 审计(两个动作名,分得开「烂在那里」与「执行崩了」)
   → sendToOperator(提交人)  ← 新通道:audience OPERATOR + targetUserId = 操作员 id,**不改 schema**
执行失败:既有 approval.failed 审计 + 同一个 notifySubmitter
通知发送失败不打断终态落库(best-effort),但在服务端日志留一行
```
⚠️ **批准前那一次惰性判定原来落不了库**:`update` 写在事务里,紧接着 `throw` 让整个事务回滚 —— 终态从来没写进去过,靠列表读取时的清扫兜着。T14 把它挪到事务外由 `finalizeStale` 落。

**收件箱隔离两个方向**:`listForOperator` 读 `OPERATORS`(全租户)∪(`OPERATOR` 且 targetUserId = 本人);`listForUser` 只读 `USERS` / `USER`。`OPERATOR` 与 `USER` 共用 `targetUserId` 这一列(无外键的纯字符串),所以**两侧都必须把 audience 钉死** —— 少钉一边就会串收件箱,而两边代码单看都对。**后台收件箱的入口是头像菜单里的「我的通知」**(`/admin/inbox`,2026-09-21 TW3 从「消息中心」拆出;租户侧、不要求任何权限键,平台操作员没有收件箱):列表的 `unread`、头像红点与菜单项条数**同一个函数** `countUnreadForOperator`(与 `listForOperator` 共用受众条件 `operatorInboxAudience`,租户条件写在各自查询点上),是**全量**未读、不是露出来那 50 条里的;「全部已读」也按全量标(`markAllReadForOperator`)。消息中心只剩发站内信与公告。

### ⑤ 走审批也写业务审计

- 执行器补齐与**直接路径同名同形**的业务审计:`promo_rule.transition`(带 `via: 'approval'`)。缺了的表现是审计页按动作筛时,走了审批的那条一条都查不到。
- 🚫 **2026-09-22「审批闸瘦身」**:`notification.broadcast`(群发/建公告,原 2026-08-02 首批四类之一)与 `announcement.edit`(「公告修改」,原 2026-09-20 T14 新增)两个动作**不再进审批闸** —— 提交即生效,不再走「建审批单 → 另一人批准」那条路,`via: 'approval'` 与内容指纹校验一并删除。功能本身没变:群发、改公告(标题/正文/草稿→已发布/撤下/置顶/删除)照常做,只是不再等人批;前端「已提交审批,等待审核」提示相应改成「已发送」/「已保存」。`announcementEditSpec.ts`(公告 PATCH 拆分与内容指纹的纯层)已随之删除。

### ⑥ 「等谁批」点名

`submitApproval` 的返回值多两样:`approvers`(批得了这一类、且不是提交人的人)与 `approverHint`(成句,口径只有 `waitingForText` 一份)。每个提交点的「已提交审批」提示都带上它;没有可批准的人时如实说并指去操作员管理。

- 文件:`src/lib/approvalSpec.ts`(`approvePermission` 列 · `requirementsFeasible` · `canReduceApprovers` · `soloRelaxExit` · `waitingForText`)· `src/lib/approvals.ts`(按动作计数 / 名单 / 重核 / `finalizeStale` / 通知)· `src/lib/approvalActions.ts`(执行器 + 业务审计)· `src/lib/notifications.ts`(`sendToOperator` + `listForOperator`)。
- 守卫 `test/approvalOutcome.test.ts`(按落点逐条钉)· `test/approvalSpec.test.ts`(纯函数)· 行为用例 `scripts/e2e-approval-semantics-http.ts`。

### ⑦ 审批页常驻「当前单人操作」条 · 审批标签一份(2026-09-21,T42 / T44,决定 9)

`GET /api/admin/approvals/config` 多返回 `singleOperator`:纯层 `approvalSingleOperator.summarizeSingleOperator(已保存的配置)` 用**运行时同一个 `requiredFor`** 逐类算 ——
0 = 这一类一人点了就直接执行、≥1 = 还要别人批(固定开启的几类总开关关着也算「多人」)。任一类单人 → 警示条(列前几类 + 点开看全部 + 链到本页「审批设置」卡),全部多人 → 平静条;页面只渲染、不另算,保存设置后随配置一起重取。
页面版面(TW5,2026-09-21):页头 → 单人操作条 → 待我审 / 我提交的 / 历史三个页签;设置卡的总开关**从关拨到开**那一刻,把非固定开启且为 0 的类别在表单里补成 1 人(`approvalPageSpec.defaultsOnGateToggle`;闸关着时接口回的是生效值 0,不补的话「只拨开关就保存」存成各类 0 人),服务端不改数、显式改回 0 仍可保存。
审批动作的中文名全站只有一份,在零依赖叶子 `approvalLabels.ts`:`approvalSpec` 的动作清单从它取(客户端引不了带 `node:crypto` 的 `approvalSpec`),审计页「申请事项」也从它取,每一类都显示中文。守卫 `test/approvalsPageCompliance.test.ts`。

⚠️ **勘误(2026-09-22)**:上面「页头 → 单人操作条 → 三个页签」后面原接的是「「审批设置」卡(待办在前)」——**这一半已不成立**,设置卡当天已从待办页拆成独立页 `/admin/approval-settings`,详见下面「⑧」。待办页现在的版面是「页头(右上角『审批设置』按钮)→ 单人操作条(『调整审批设置』改成真实页面跳转,不再是锚点)→ 三个页签 → 每个页签自己的过滤条(操作类型下拉 + 提交人搜索,后者「我提交的」页签没有)→ 表格」。

### ⑧ 审批待办拆成两页 + 列表加筛选(2026-09-22)

`/admin/approvals`「审批待办」与 `/admin/approval-settings`「审批设置」拆成两个独立路由,共用同一个 `approvals.review` 权限(不新造权限点),互相各有一处跳转入口:待办页头「审批设置」按钮、单人操作条「调整审批设置」链接、设置页「返回审批待办」按钮。拆出去的 `SettingsCard` 组件逻辑一字未改(总开关、每类人数表单、单人自救提示),只是换了个文件(`src/app/admin/approval-settings/ApprovalSettingsClient.tsx`),共享的类型与 `callJson` 抽进 `src/app/admin/approvals/approvalsShared.ts` 给两个页面一起用。

列表筛选(读侧 `listApprovals` 加 `actionKey` / `requestedBy` 两个可选参数,`GET /api/admin/approvals` 原样透传):**操作类型**下拉在三个 Tab 都有(选项来自既有的 `APPROVAL_ACTION_LABELS`,不新造文案);**提交人**文本搜索只在「待我审」「历史」两个 Tab —— 「我提交的」天生已经是按自己筛过的,不需要再加一层。两个过滤条件用 `AND` 叠加在各 Tab 原有的 where 上(`tabWhere` 展开成 `{ ...tabWhere, AND: extraFilters }` 而不是把它塞进 `AND` 数组的元素——纯粹是为了让 `tenantScopeGuard` 静态扫描顺着 `...tabWhere` 追得到租户条件,语义上与数组写法等价)。分页本来就是服务端分页(默认 20/页、上限 100/页),这次没有改。

## 🚫 客服解绑玩家邮箱 / 客服协助重置密码 —— 已整体下线(2026-09-22)

原「客服协助重置密码」(四条密码恢复路径之一)与「客服解绑玩家邮箱」(2026-09-20,战役「风控与审计整改」
T16,PRD `prd/2026-09-18-funds-entry-and-internal-control.md` §3.6 曾把两者拉到同一审批档)两个后台能力,
连同各自的审批闸、双人核身细节(脱敏存储 / 执行时复查 / 失败通知)已随功能本体一并删除。玩家自助的密码找回
(见「密码找回 / 重置」一节的三条路径)与邮箱换绑/验证不受影响。删除文件:`src/lib/agentReset.ts` ·
`src/lib/emailUnbindSpec.ts` · `src/app/api/admin/users/reset-password/route.ts` ·
`src/app/admin/users/AgentResetModal.tsx`;`src/lib/emailVerify.ts` 里的 `unbindEmailByAgent` 与
`src/app/api/admin/users/route.ts` 里的 `unbindEmail` 分支一并删除。
2026-09-25 补删同批遗留:权限 `users.resetPassword`(两者共用的提交权限)从权限目录删除;存量角色里的这个字符串
不清理(PO 定),角色编辑时按「目录里已不存在的键」忽略,不算越权。

## 首页(玩家端 `/`)取数链路(2026-09-20,PRD `prd/2026-09-20-asia-home.md`)

**纯读页,不写任何业务数据、不产生账本副作用**(所以没有幂等锚:玩家点「去领取 / 立即签到」是跳到既有页面,由那些页面自己的幂等锚兜住)。

1. `app/page.tsx`(服务端,`force-dynamic`)取 `getCurrentUser()`;**租户来源只有两条**:登录用会话里的租户(`tenantById(user.tenantId)`)、未登录用 Host(`resolveTenant()`)。
2. `lib/homePage.ts#loadHomePage` 并发取各功能**现成的读侧**,每一块包在 `block()` 里 —— 失败落一条 `[home] … 取数失败` 的 warn 并返回该块的「没有」形态,该块本次不渲染,**不整页白屏**:
   - 楼层:`gameBrowse.homeCatalog`(与游戏厅同一个 `catalogOf`)+ `loadVendorOverrides`(平台厂商覆盖)+ `loadTenantVendorImages`(租户自传厂商图,**分类 id → 厂商码 → 图 id**,**不进目录缓存面**、每次按租户查)+ `loadCategoryMaps(...).homeHiddenIds`;
   - Banner:`getEnabledBanners`;公告:`listPublishedAnnouncements`(**只给已登录玩家**,与原 `/api/announcements` 同一可见范围);
   - 活动:`listPlayerPromotions`(与 `/promotions` 同源,文案走 `promoPlayerCopy.headline`);
   - 角标:`memberBadges`(与个人中心 / 优惠中心同一个读侧,**不在首页重算口径**);返水:`rebateOverview` / `rebateYesterdayCents`;VIP 进度:`getVipTiers` + `user.vipXp`;余额:`getUserBalance`;
   - **热门 / 最近玩过**(两个虚拟楼层,各自再包一层 `block()`):`homeHot.hotGameCodes(tenantId)`(`GameRound` / `ProviderTransaction`(只认 BET)/ `LotteryBet` 三源 `groupBy`,**每条都带 `tenantId`**;窗口 7→30→90 天直到 ≥6 款有投注;进程内缓存 10 分钟)· `recentGames(tenantId, userId)`(只在已登录时取);展示前由纯层滤掉目录里没有的 / 遮罩的 / 被首页隐藏厅里的游戏;
   - **签到卡**:`checkin.getCheckinStatus`(已登录)/ `checkinSchedule`(未登录只要奖励表),奖励与天数只搬读侧的,首页不算;
   - 开奖:`lottery.currentDraw / nextScheduledDraw / recentSettled / pendingResultDraw`(与 `/api/lottery/draws` 同样的读函数),**阶段由前端按纯层 `lotteryPlayerPhase` 现算**(倒计时要跟着切;首渲染用服务端给的 `serverNowMs`,水合才对得上)。
3. 交给纯层 `lib/homePageSpec` 判定(有单测):`buildHomeFloors`(展示单位由「这个厅有没有厂商」推出来 · `homeHidden` 只影响首页 · 主推排序 · 空态标记)· `guestHeadline`(未登录首屏:读真活动,没配就不许诺金额)。勘误(2026-09-20 PO 两次定):原来的非游戏宫格(`quickGridCells`)、「领优惠」玩法卡(`promoRailCards`)、「待领」一行(`claimRowOf`)、开奖上期号码(`lastDrawView`)、余额卡 / 返水·VIP 卡 / 客服卡**整块删除**(电脑首页右栏整块删除)、六合彩开奖卡(手机也删除),这些块用的读侧首页一律不再取;活动读侧只给未登录欢迎卡那一句用。晚上照设计稿在手机加了三块:余额卡(`getUserBalance` → `formatUsd`)、分类卡片(`categoryCards`,由楼层推出来)、四个按钮(`quickLinks`,开关取 `referralEntryVisible` / `isSupportEnabled` / `vipEnabled` / `rebateEnabledOf`)。楼层顺序 **最近玩过 → 热门 → 各分类**,虚拟楼层不参与「空态」判定。
4. 厂商图 **租户自传(`TenantVendorImage`,按 (租户, 分类, 厂商) 各存一行)→ 厂商内置封面(`art`:渐变 + 图案,不跟主题色走)** 只在 `providers.mergeVendorDefs` 一处算,楼层里**只取本分类自己的图**(同一家厂商在别的分类里的图不会串过来)。**没有「平台默认图」这一档**(PO 2026-09-20 定平台后台不支持上传);「清除」= **删租户在这个分类下的那一行**(回到内置封面),不存空 id。**有租户图时首页直接展示图,不叠厂商名 / 款数 / 遮罩**(图上要自带名字);内置封面才叠。上限 1MB。
5. 后台三个写口(同批交付,不是假配置面):分类覆盖 `PUT /api/admin/game-categories/[id]/override` 的 `homeHidden`(平台分类与自建分类都认)· 租户游戏 `PUT /api/admin/games` 的 `homeFeatured / homeFeaturedSort`(只对已上架的游戏可设)· 厂商图 `POST|DELETE /api/admin/game-vendors/image`(**仅租户后台**:`games.manage` + `tenantOnly`,平台角色调用被挡;**必须带 `categoryId`**,按分类各传各的)。

## 对账体系:差错单生命周期 · 存量自动补建 · 账本自洽核对 · 流水文件核对 · 数据接入层 · 链上独立取数 · 自托管中心对账 · 卡单计时锚(2026-09-24 至 2026-09-27,战役「对账优化」)
> 2026-09-27 起本节(原 8 个二级标题:差错单生命周期 · 三类存量差错自动补建 · 账本自洽核对四类严重项进差错台 · 流水文件核对 · 对账数据接入层 · 链上独立取数 · 自托管中心链上对账 · 对账页「卡单」三线计时口径)正文已拆到分册 [`docs/flows-recon.md`](flows-recon.md)(逐字搬出,内容未改;末节「对账页「卡单」三线计时口径」按 D-496 之前的完整版本补回了此前为躲避体积上限而压缩掉的细节。拆分原因是 `docs/` 单文件体积守卫,本文件超过 300 KiB)。对账体系的差错单流程、账本自洽核对接入、流水核对、数据接入层、链上独立取数、自托管中心对账、卡单计时锚口径一律去分册看;本文件其余各节的写法与位置不变。
