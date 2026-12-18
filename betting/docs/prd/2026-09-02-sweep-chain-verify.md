# PRD · 归集回报链上验真与补录(SweepRecord 以链为准)

> 状态:**定稿即冻结**(2026-09-02 用户批 v2 并授独占窗口,当日全量交付)。
> ⚠️ **验真失败的处置流程已被 `2026-09-22-reconciliation-system.md`(T35,战役「对账优化」)取代**——本文原写的一键「已核实,知悉」已改经差错服务(选原因+填说明,严重的转两人复核),验真判定本身(三态/原因/补录)不变。
> v1 由归集盘点会话起草;v2 经多角度自审修订,审出 9 处(R1–R9,见 §9 审查记录 ——
> 其中 R1 是会让幂等锚整个失效的 C-27 复发)。
> 交付状态只看 `product-architecture.md` / `CHANGELOG.md`,不回改本 PRD。

## 元信息
- 编号/日期:2026-09-02 · sweep-chain-verify
- 提出人 / 负责人:归集盘点会话(W2)
- 定稿日期:待审
- 关联模块:归集(`/api/internal/sweep` · `sweep-signer.mjs` · `SweepRecord`)、偿付能力、对账页

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `fundedAddresses.ts`(#1/#6 刚收的共用件) | 复用 | 「合法 fromAddress」判定的口径源;**校验实现用单条 exists 查询,不拉全量**(R6) |
| `custody.treasuryAddressSet` | 复用 | 「合法 toAddress 集合」;补录扫描的 topic 过滤锚点(R4) |
| `chainWatcher.ts` 的 Transfer-log 解析 | **复用其手法** | topic 解码、**全程 lowercase 比较**(R5 的先例就在这);补录扫描按 `to=国库` 过滤(国库地址个位数,funded 集合大 —— 方向反了成本差一个量级) |
| `payoutProbe.ts` | 参考 | 只借「分页 getLogs + MAX_LOOKBACK 封顶」的形状给**补录**用;**验真不用它**(R4:已知 txHash 用 `eth_getTransactionReceipt`,一次调用、不受深度限制) |
| `tronRead.getTronTxConfirm` | 复用 | Tron 侧按 txid 查证**已有现成函数** —— Tron 验真跟上,不再写「现成则做」的模糊话(R8) |
| `solvency.runSolvencyCheck`(每日轮) | 扩展 | 验真 + 补录挂进这一轮,不另起定时任务 |
| `opsAlert.reportCondition` | 复用 | `sweep-verify:<slug>` 告警;恢复条件含「mismatch 已处置」(R3) |
| `SweepRecord` 幂等锚 | 扩展(schema) | 锚扩为 `[tenantId, network, txHash, tokenContract]`;**tokenContract 必须 NOT NULL DEFAULT ''(R1,C-27:nullable 进唯一键 = PG 视 NULL 互不相等 = 锚失效)** |
| ADR-20(归集不触账本) | 复用(红线) | 验真/补录**只写 SweepRecord**,绝不 `postJournal` |
| `money-and-ledger.md` P2002 判据 | 复用 | 仍走 `createMany + skipDuplicates` |
| `adminScope('recon.manage')` + `writeAudit` | 复用 | mismatch 处置动作的权限与留痕(R3) |

## 1. 背景与问题
`SweepRecord` 目前 signer 说什么就记什么:① 持密钥者可向「累计已归集」灌任意数字(监控面沦为自报面);② 广播成功但回报丢失时永久缺行、无补录(出款侧同形态已用 payoutProbe 修过,归集没接,C-16);③ 表不存代币、锚少 token 维,批量 tx 第二个币被静默丢弃(盘点新类 K)。

## 2. 目标与非目标
- 目标:SweepRecord 的可信来源变成**链**,自报降级为线索。自报行被链上验真(三态,R2);链上有而库里无的被补录(含批 G 前存量、含回报丢失的);POST 当场归属校验;记录带代币、锚含 token 维。
- **非目标**:不动账本(ADR-20);不做 Tron 归集本体(签名器仍显式「尚未实现」);**Tron 补录不做**(归集本体未实现,Tron 自报行基本不存在,扫了是空转 —— R8 落定,Tron 只做验真);不做实时验真(随每日核对轮验,归集不是分钟级业务)。

## 3. 功能与规则

### 3.1 schema(R1/R2/R10)
- `tokenContract String @default("")` —— **NOT NULL,落库前转小写**(R5:锚维度必须归一化,EVM 合约大小写混写会绕锚开两行)。默认空串只为存量行迁移;新写入一律有值。
- `status` 枚举 `SweepRecordStatus`:**PENDING / VERIFIED / MISMATCH**(R2:Boolean 把「还没验」与「验过是假的」折成一维,而两者的处置完全相反 —— 等下一轮 vs 查密钥泄露)。
- `source String @default("signer")`('signer' | 'chain',R10:要按来源查询,不塞 metadata)。
- `verifyNote String?`(mismatch 的原因:链上无此 tx / 金额不符 / 收款方不符…)。
- `acknowledgedAt DateTime?`(R3:mismatch 的运营处置留痕)。
- `@@unique` 扩为 `[tenantId, network, txHash, tokenContract]`(放宽方向,旧锚是新锚子集)。

### 3.2 POST 归属校验(当场拒绝,R5/R6)
- `toAddress`:lowercase 后 ∈ `treasuryAddressSet`(内存集合,便宜)。
- `fromAddress`:**单条 exists 查询**(`depositOrder.findFirst`,tenantId + address `mode:'insensitive'` + status CREDITED)—— 不拉全量(拉全量会把 #7 刚收窄的又放大)。
- 不合法 → 400,错误说清哪一项;把「灌任意数字」收窄成「只能谎报金额/txHash」,那一半交给轮验。
- 落库:tokenContract 转小写;status=PENDING、source='signer'。

### 3.3 验真(挂 runSolvencyCheck,R4)
- 对 `status=PENDING` 的行逐条 `eth_getTransactionReceipt(txHash)`(Tron 走 `getTronTxConfirm`):
  - receipt 存在且其中有一条 Transfer log 满足 contract/from/to/amount 与行一致(**全部 lowercase 比较**,R5;amount 按「该 (contract,from,to) 的 log 金额求和」判 —— 一笔 tx 同路径多条 Transfer 的非标准形态按和算)→ `VERIFIED`。
  - receipt 不存在(链上没有这笔)或字段对不上 → `MISMATCH` + `verifyNote`。
  - RPC 挂/超时 → 保持 PENDING,本轮跳过(与偿付「失败绝不当 0」同口径,既不误判也不误清)。
- receipt 按 hash 查不受 lookback 深度限制 —— 老行也验得了,不存在「超深度永远 pending」。

### 3.4 补录(挂 runSolvencyCheck,R4/R9,仅 EVM)
- 按链 `eth_getLogs`:topic0=Transfer、**topic2(to)= 该租户国库地址**(个位数,索引过滤);结果里筛 from ∈ funded 地址集合(lowercase)。分页 ≤9000 块、`SWEEP_BACKFILL_MAX_BLOCKS` 封顶(默认沿用 payoutProbe 的量级);游标记 `SystemState`(`sweep-backfill:<tenantId>:<network>`),扫过的段不重扫;**游标只推进到 `head − confirmations`**(该链既有确认数配置)—— 推到 head 的话,链重组会让最后几块「已扫过但事实变了」,漏的形态是永久的且零信号(与扫链游标同一取舍)。
- 命中且锚不在库 → 插入(`createMany + skipDuplicates`;status=VERIFIED、source='chain')。撞锚已存在 → 跳过(已存在的 PENDING 行由 3.3 转正)—— **两步各自幂等、顺序无关**(R9)。
- 首轮会把批 G 前的历史与丢失回报的行捕回(封顶深度内)。

### 3.5 展示与告警(R3/R7)
- 对账页 sweep 块:「累计已归集」**排除 MISMATCH 行**(验过是假的还计入 = 假数字继续抬累计);另两句有才显示:「N 笔待验真」「M 笔验真失败」——**分开说,不折成一个数**(K 类)。
- `sweep-verify:<slug>` 告警(warn):存在**未处置**(acknowledgedAt 为空)的 MISMATCH 行时亮;处置后自动清 —— mismatch 数据不会自愈,没有处置路径就是一行永远红,整页没人看(cronDegraded 学费,R3)。
- 处置动作:对账页 mismatch 行「已核实,知悉」按钮(`recon.manage`,二次确认写明 txHash 与原因,`writeAudit` 留痕;**不许删行** —— 审计痕迹只标注不销毁)。

## 4. 验收标准
- [ ] 假回报(to 非国库 / from 非本租户充值地址,含大小写变体)被 400 拒,原因可读
- [ ] 合法回报用**小写地址**提交不被误拒(R5 的反方向)
- [ ] 谎报金额的行轮验后 MISMATCH + 告警;运营处置后告警清、行保留
- [ ] 停掉回报(模拟丢失)→ 补录出该行(VERIFIED / source='chain'),金额币种与链一致
- [ ] 同一 txHash 两个 token 各留一行;同一行重复回报/重复补录仍只一行(含大小写变体的合约地址)
- [ ] 累计已归集不含 MISMATCH;待验真/验真失败分开显示
- [ ] 隔离:A 租户密钥报 B 的地址被拒
- [ ] 无 `postJournal`(守卫扩展到新模块)
- [ ] E2E 注入 receipt/log 桩(照 `BalanceFetcher` 形状),不打外网;**进回归聚合器**

## 5. 影响模块 / 改动点
- [ ] **schema**:§3.1 全部 → generate + **双库 db push(独占窗口)**;存量行 tokenContract 空串,由验真轮回填(receipt 里有合约地址)
- [ ] 服务:新 `src/lib/sweepVerify.ts`(判定层无 IO + 执行层可注入 fetcher,照 solvency 拆法);`runSolvencyCheck` 挂两个调用
- [ ] 接口:`/api/internal/sweep` POST(校验 + 新列);新 `/api/admin/reconciliation/sweep-ack`(处置动作)
- [ ] 后台 UI:对账页 sweep 块(两句 + mismatch 行与处置按钮)
- [ ] 签名器:不变
- [ ] 守卫:`test/sweep.test.ts` 加:归属校验在 · 验真/补录接线在 · 锚含 token 且**列上有 NOT NULL**(R1 的守卫要钉「非空」本身,不只钉锚)· 累计排除 MISMATCH;各当场证伪
- [ ] 文档:`product-architecture.md`、`data-model.md`、`flows.md`、`CHANGELOG.md`;`features.gen.py` 加「归集链上验真」行

## 6. 数据 / 隐私 / 合规
只读链上公开数据;RPC 走既有 `tenantRpcUrl`(出站闸在写入口);无新增敏感配置。

## 7. 风险与回滚
- RPC 用量:验真 = PENDING 行数次 receipt(正常≈每日新归集笔数);补录 = 每租户每链一次 getLogs 分页(to 过滤,便宜)。
- 锚扩维是放宽,db push 无数据丢失方向警告;加 NOT NULL 列带 default,同样安全。回滚:功能层摘两个调用点即可;schema 不回滚(缩锚在已有双 token 行时缩不回,接受 —— 那正是要留的数据)。
- 误 MISMATCH 的代价是一条要人看的告警,不动钱;宁可误红不误绿。

## 8. 测试要点
判定层纯单测(receipt/log 解析、匹配口径、大小写归一、锚判重);执行层 E2E 注入桩;POST 校验 HTTP 层用例(合法/非法/大小写变体)。

## 9. 审查记录(v1 → v2,2026-09-02 自审)

| # | 严重度 | 发现 | 处置 |
|---|---|---|---|
| R1 | 🔴 | v1 倾向 tokenContract nullable 且进唯一锚 —— **C-27 原型复发**(PG 视 NULL 互不相等,锚整个失效,重复回报每次插新行)。台账 C-27 收口状态里写着「去数别处的不变量」,差点在自家 PRD 里再犯 | NOT NULL DEFAULT '' + 守卫钉非空 |
| R2 | 🟠 | verified Boolean 把「还没验」与「验过是假的」折成一维(新类 K 的又一形态),两者处置相反 | 三态 status 枚举 |
| R3 | 🟠 | mismatch 不会自愈 → sweep-verify 告警恒亮 →「一行永远红整页没人看」;v1 无处置路径 | acknowledge 动作 + 告警条件含未处置 |
| R4 | 🟡 | v1 验真照 payoutProbe 用 getLogs 分页 —— 工具用反:那是「不知 txHash 找回」;已知 txHash 一次 receipt 即可且不受深度限制。补录方向也反了:按 from(大集合)应改按 to=国库(个位数,topic 索引) | §3.3/3.4 重写 |
| R5 | 🟡 | 地址大小写:库里 EVM 地址是 checksum 格式,第三方 signer 报小写会被精确匹配**误拒合法回报**(恰是 #3 要防的形态);合约大小写变体还能绕锚 | 比较全 lowercase(chainWatcher 先例)、tokenContract 落库转小写 |
| R6 | 🟡 | fromAddress 校验若拉全量再 includes,把 #7 刚收窄的又放大 | 单条 exists 查询 |
| R7 | 🟡 | v1「累计计全量」会让验假的行继续抬累计直到处置 | 累计排除 MISMATCH;两句分开说 |
| R8 | ⚪ | 「Tron 现成则做」是模糊话;实查 `getTronTxConfirm` 现成 | Tron 验真做、补录不做,写死 |
| R9 | ⚪ | 补录与验真的交互没写(撞锚的 PENDING 行谁转正) | 两步正交、各自幂等、顺序无关 |
