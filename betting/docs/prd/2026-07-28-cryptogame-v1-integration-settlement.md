# PRD · 游戏方接入全量对齐(v1.1)+ 商业结算层 + 按游戏方分厅

> 状态见 `product-architecture.md` / `CHANGELOG.md`,本 PRD 定稿即冻结,不当状态追踪器。
> **本文取代**:`2026-07-25-cryptogame-integration.md`(对接)与 `2026-07-27-cryptogame-settlement.md`
> (结算 v2)。取代原因:对方 2026-07-28 发布**单一权威文档 v1.0**,合并并取代其旧版分散文档;
> 我方 PRD 随之合并重写。旧两份保留作历史,顶部各加"已被本文取代"标注(见 §5 文档项)。

## 元信息
- 编号/日期:2026-07-28-cryptogame-v1
- 提出人 / 负责人:用户 / AI
- 状态:已交付(对接面 v1.1 对齐 + §3B 商业结算层 + 分厅 + 双向 IP 白名单,均于 2026-07-28 落地并过 E2E)。**沙箱联调 2026-07-29 已开始**,进展与剩余用例以 `CHANGELOG.md` 与 §3C 为准(本 PRD 冻结,不再追踪状态)
- 关联模块:`integrations/cryptogame/{signing,client,wallet}.ts` · `lib/cryptogameRecon.ts` ·
  `lib/scheduler.ts` · `lib/providerGames.ts` · `components/games/HallBrowser.tsx` ·
  `app/admin/provider-settlement`(新)· `prisma/schema.prisma`
- 外部依赖文档:《Provider 对接文档 v1.0(2026-07-28)》= 对方单一权威文档,下文引用记作【v1.0 §x】
- 外部确认项:第四轮清单 Q1–Q4 **对方已于 2026-07-28 全部回复,文档升 v1.1**
  (`~/Downloads/provider-reply-r4-20260728.md`)。Q1 币种改配 USD、联调阻塞解除;
  Q2/Q3/Q4 全确认。**Q4「归日回调优先」已落实到钱包代码**(见 §3A 表、CHANGELOG v1.1 条目)。
  仅剩联调前置:双向 IP 白名单登记 + 内网回调地址(与本 PRD 实现无关)。

---

## 0. 关联与复用(防"另起一套")

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `cryptogame/signing.ts`(HMAC v2 双向签名) | **复用·已对齐** | METHOD+path 纳入签名串、验签通过才消费 nonce,与【v1.0 §3】逐字一致,零改动 |
| `cryptogame/wallet.ts`(钱包四接口) | **复用·已对齐** | 2026-07-28 B 批已改:金额数值等价解析 / 错误码 1010·1011 / `roundSettleTime` 落库与继承。本 PRD 不再动它 |
| `cryptogame/client.ts`(launch / recon 出站) | 扩展 | `cgReconPost` 已剥一层 `data` 返回(**新调用一律按此口径,勿再 `.data`**——B2 踩过);本 PRD 新增 daily-statement / settlement 两个拉取调用 |
| `lib/cryptogameRecon.ts`(逐笔勾对 + 孤儿自愈 + tenantSplit) | **扩展(结算层长在它上面)** | `pullTheirTransactions` / `reconcileTransactions` / `tenantSplit` / `sweepOrphanBets` 全部保留复用;结算层是在其上加**按结算日汇总 + 对单存档 + 差异钻取**,不重写勾对 |
| `ProviderTransaction.roundSettleTime`(2026-07-28 新列) | **复用(归日基准)** | 结算层归日**直接读本列**,不再回填对方 settleDate(v2 的回填方案作废,见 §3B.1) |
| `lib/scheduler.ts`(JOBS 间隔型注册表) | 复用 | 结算 job 照 `promo-sweep-settle` 形态加一条(间隔 1h),不另造调度 |
| `permissions.ts` `PLATFORM_MENUS`(数据驱动菜单) | 扩展 | **独立菜单页**(2026-07-28 用户拍板):`PLATFORM_MENUS` 加一行,页面走 pageGuard。权限用现有 `reports.view`(它就是报表类;TENANT_MENUS 不加 = 租户侧永远不可见,即隔离)。注意菜单渲染按数组顺序切分组,`test/permissions.test.ts` 钉着"同组必须连续" |
| `lib/audit.ts` + `AuditLog`(后台写操作留痕惯例) | **复用** | 月单状态标记(CONFIRMED/PAID + 凭证号)是动结算凭据的写操作,**必须写审计**(谁/何时/改成什么);照现有惯例,不另造 |
| `lib/rebate.ts` `rebateDateKey(now, offsetMin)` | **复用(归日日界)** | 归日 = `rebateDateKey(roundSettleTime, 480)` —— **固定 UTC+8**(【v1.0 §10】与游戏方约定的日切时区)。**不是租户时区**:这是平台↔游戏方的商务口径,与玩家属哪个租户无关,勿误用 `tenantTzOffsetMin` |
| `lib/platformReports.ts` `monthlySettlement`(平台↔租户计费) | **明确不复用口径** | 那是"平台向租户收多少"(HOUSE 账本、按账本事件时间归月);本 PRD 是"平台应付**游戏方**多少"(ProviderTransaction、按 `roundSettleTime` 归日)。**两套结算,对象不同、归日口径不同,绝不合并计算**;报表上并列展示可以,数字来源各自独立 |
| `lib/deploymentConfig.ts`(配置清单单一事实源) | 扩展 | 新增 env 项(复算费率、对方 API 地址已有)登记进清单,部署指南页自动带出 |
| `.claude/rules/money-and-ledger.md` | 复用(护栏) | 金额一律 BigInt 分;结算层**只读账本与流水做聚合,不产生任何资金动作**(公司间打款线下进行) |
| `scripts/e2e-cryptogame.ts`(HTTP 层 E2E,mock 对方) | 扩展 | mock 已有 transactions / transaction / final-state 三接口;本 PRD 加 daily-statement / settlement 两个 mock 分支 + 结算断言 |
| `HallBrowser` + 楼层基元 + `.claude/rules/frontend-aurora.md` | **复用(分厅)** | 厂商厅 = HallBrowser 第三种初始状态,不新建厅组件;首页厂商行(若拍板)复用 `.au-shelf` 横滑楼层;守卫形态照 FE1-E(数据驱动)与 FE4(真实路由)既有先例 |
| `GameCategory` 三层解析 + 返水/VIP 游戏分组 | **明确不动(分厅)** | 厂商是**展示维度**,分类归属与资金分组仍走玩法分类 —— 分厅绝不许改变任何一笔返水/打码的分组结果(§3D 口径 1,验收有隔离断言) |

> 判据自检:结算层没有第二套勾对、第二套归日、第二套调度;与平台↔租户计费的重名风险已显式隔离。

---

## 1. 背景与问题

对方(游戏内容供应商 crypto-game-backend)发布 v1.0 单一权威对接文档。**对接面**(签名 / 会话 /
钱包回调 / 错误码 / 对账 API / 可证明公平)我方已在 2026-07-25~28 分批实现并于 07-28 完成 B 批
四项对齐(金额数值解析、final-state 退款闸、错误码拆分、归日字段落库),全链路自测绿。

**还没做的是商业结算层**:玩家玩一整天,两家公司之间一分钱不动(【v1.0 §7.1】"游戏结果实时
流动,公司间的钱周期结算");到对账日按 GGR × 分成比例结清。我方目前只有逐笔勾对,没有
「按结算日汇总 → 拉对方日对账单核对 → 月度应付金额 → 运营可见的报表」这一层——即**没有能力
回答"这个月我们该付游戏方多少钱、和对方算的是否一致"**。

结算 v2 PRD 当时的硬伤是"我方不知道每笔属于哪个结算日",只能设计成事后回填对方 settleDate。
v1.0 把「该局预定结算时刻」(`roundSettleTime`)直接放进下注回调【v1.0 §5.2/§10 口径 A】,
我方已落库——**下注那一刻归日就定了,双方同源同值**,回填方案整体作废,结算层大幅变简单。

## 2. 目标与非目标

**目标**
1. 对接面:以 v1.0 为唯一口径,固化"已对齐清单"(本文 §3A),此后对接类改动一律引用 v1.0 章节。
2. 结算层:实现**日汇总 → 对方日对账单拉取与存档(冻结版)→ 差异比对 → 月度结算单与应付金额
   → 后台报表**全链,调度器自动逐日补齐,幂等可重跑。
3. 结算数字可解释:任一差异能从日对账单下钻到逐笔交易(复用现有勾对)。
4. **按游戏方分厅**(2026-07-28 用户拍板新增):玩家可按厂商浏览游戏,厂商清单数据驱动、
   厅地址为真实路由;设计见 §3D。

**非目标(明确不做)**
- **多游戏方框架收口不在本 PRD**:Provider 注册表、退役 `GAME_AGGREGATOR` 旧单选开关、
  「每个在库 provider 都有启动适配器」完整性守卫 —— 按抽象纪律留到**第三家接入时**首批做
  (两个样本不抽框架,2026-07-28 评估结论)。分厅只做读侧,不顺手做这批。
- **厂商厅装修不做**(专属横幅/厅图标/厅内排序运营位):先上结构,装修看运营反馈进 backlog。
- **不做资金动作**:应付分成是报表数字,打款线下进行(【v1.0 §8.6】"线下确认、打款并留存凭证号");
  我方不为公司间结算记账本分录。
- **不做贵方侧签核工作流**(签核/盖章/回传):pilot 期线下邮件确认,系统只存档单据与核对结论。
- **不动钱包四接口与签名**(已对齐,B 批完);不实现对方侧才有的接口(redeem 是游戏前端调的)。
- **不做多币种结算**:单 operator 单币种(【v1.0 §10】),币种以 Q1 答复为准;多币种=每币种
  独立对账,等真出现再扩。
- 调整分录(adjustment)pilot 期**只展示对方单内数值**(对方 §8.6 注明 pilot 恒 0),不做我方
  发起调整的入口。

---

## 3. 功能与规则

### 3A. 对接面 · v1.0 对齐清单(已交付,固化为验收基线)

| v1.0 条款 | 内容 | 我方状态 |
|---|---|---|
| §3 签名 v2 | `HMAC(secret, METHOD\npath\nrawBody\nts\nnonce)`,path 含 base 前缀、不归一化;±60s / nonce 120s / 验签通过才消费 nonce | ✅ `signing.ts`,E2E「签名面」钉住 |
| §4 launch / 会话 | 出站 launch 带 platform;gameUrl 原样使用(含 `/cryptogamepad` 前缀);LAUNCH 令牌一次性、PLAY 会话 120min 由对方管理 | ✅ `client.ts` + 聚合器 |
| §5.1 authenticate | token 换 playerId+余额;令牌失效 → **1010** | ✅ B3 已对齐 |
| §5.2 bet | 3s 内响应;幂等重放返首次结果;`roundSettleTime` 落库;冻结 → **1011**;超限 → 1008(定版无专码) | ✅ B3/B4 |
| §5.3 win | 1 BET : N WIN;金额按**数值等价**(8 位小数尾零可收、分位后非零拒 1008 不截断);归日 v1.1 起回调携带、**回调优先 ?? 回查继承** | ✅ B1/B4 + Q4(v1.1);E2E 两分支钉住 |
| §5.4 rollback | 部分/多笔回滚超集;找不到原注 1006;归日继承原注 | ✅ 既有 + B4 |
| §5.2/§8.7 孤儿退款 | **唯一放行位 = `order/final-state.refundable`**;`NOT_FOUND` 才退,`WON/PENDING/LOST/REFUND` 一律不退(与补推互斥) | ✅ B2,E2E `CGB-LOST` 钉住 |
| §6 错误码 | 1002/1010/1011 处置方式相反不混用;1009 IP 白名单 | ✅ 码表 + launch 客户端分支 |
| §8.1 拉流水 | 显式传 `status=CONFIRMED`;游标分页;`settleDate` 字段(结算层用作核对,见 §3B.4) | ✅ 拉取已实现;settleDate 解析随结算层补 |
| §11 游戏清单 | 12 款逐一一致;threedragons/crashrocket 未开放未收录 | ✅ |
| §9 可证明公平 | 玩家/我方可经 round/verify 复算;多价格模型 | 我方不阻塞资金链路,复算入口列入 backlog(玩家侧展示,非本 PRD) |
| §12 验收 checklist | 12 条联调用例 | 待联调执行(卡 Q1 币种 + 内网地址),mock 钱包脚本可先自查 |

### 3B. 结算层(本 PRD 的实现主体)

#### 3B.1 归日口径(单一权威,写死)

- **归日 = `ProviderTransaction.roundSettleTime` 按 UTC+8 取自然日**(【v1.0 §10 口径 A】)。
  BET 直接读本列;WIN/REFUND 落库时已从原注继承(B4),天然同局同日。
- **不按我方 `createdAt`、不按对方回执时间、不回填**。v2 的"回填 + 未归日"框架保留一个残留
  用途:**`roundSettleTime IS NULL` 的行**(本列上线前的历史行 + 对方漏发字段的行)进「未归日」
  桶,单独计数计金额、在报表并列展示,**绝不静默排除**(v2 §3.2 的教训保留)。
- 拉流水返回的 `settleDate` 用作**双源核对**(见 3B.4),不作归日来源。

#### 3B.2 我方日汇总(自己的账自己先算)

按(结算日 × gameCode)聚合 `ProviderTransaction`(provider=cryptogame):

```
turnover = Σ BET.amount − Σ REFUND.amount     // 净有效投注(对方口径:turnover 已扣 ROLLBACK)
payout   = Σ WIN.amount
ggr      = turnover − payout                   // 与【v1.0 §7.3】两种等价写法一致
betCount / playerCount(去重)
```

- 我方行全部等价 CONFIRMED(只有成功入账才落行),与对方"只统计 CONFIRMED"口径一致。
- **孤儿退款行(txRef 前缀 `orphan:`)在聚合的最前面整体排除,不进任何桶**(2026-07-28 自审
  定死,防两处系统性错账):
  ① 它 `type='REFUND'` —— 不排除会在 `turnover = ΣBET − ΣREFUND` 里**把我方净流水扣小**,
    与对方永久差一截(对方侧该注不存在,refundable=true 才退的);
  ② 它 **`roundSettleTime` 为 NULL**(sweep 落行不带归日,见 cryptogameRecon)—— 排除若放在
    归日之后,同一笔还会**再掉进「未归日」桶被数第二遍**。
  定版:`WHERE txRef NOT LIKE 'orphan:%'` 于聚合与未归日统计**之前**生效;孤儿单独一列展示
  (笔数+金额),证伪用例见 §8。
- 金额 BigInt 分;对方字符串金额解析沿用**数值等价**规则(同 B1,分位后非零 → 该行标解析异常
  进差异,不吞不截)。

#### 3B.3 对方日对账单:拉取、存档、冻结校验

`POST /provider/recon/daily-statement {settleDate}`【v1.0 §8.4】,新表存档:

```
ProviderDailyStatement
  provider · settleDate("yyyy-MM-dd") · statementId · version · frozen · generatedAt
  currency · byGame Json(对方原样)· 对方 total{turnover,payout,rollback,ggr,revShareRate,providerShare}(转分存)
  我方 total{turnover,payout,ggr,orphanRefund,未归日笔数/金额}(拉取时同步快照)
  diffFlag(clean / diff / unresolvable)· pulledAt · raw Json(原始响应全量)
  @@unique([provider, settleDate])
```

- **冻结恒定性校验**:过去日 `frozen=true`,重复拉取**必须**与已存档的 `generatedAt`/金额一致;
  不一致 = 对方违反冻结承诺 → 该日标 `unresolvable` 并保留两份(存 raw),**绝不静默覆盖**——
  存档就是将来签核纠纷时我方的证据。当天(`frozen=false`)允许刷新覆盖,不作核对结论。
- 修正版(`_v2` 等独立 statementId,【v1.0 §8.4】)**定版**:unique 键保持 `(provider, settleDate)`
  一日一主行;拉到更高 `version` 时,主行更新为最新版,**旧版原样追加进 raw 的版本数组**
  (证据不丢),报表该日标「有修正版 v2」。与"冻结篡改"(同 statementId 同 version 内容变了)
  是两回事:后者才标 `unresolvable`。
- 未来日对方返回 1008,job 天然不会拉(只拉"应已有对账单的日子")。

#### 3B.4 差异判定(三层,自动)

1. **汇总层**:我方 3B.2 vs 对方单 total/byGame,按数值比较(turnover / payout / ggr 三值)。
   全等 → `clean`。
2. **逐笔层**(仅 diff 时钻取):复用 `reconcileTransactions` 拉当日流水逐笔勾对,差异清单
   (对方多 / 我方多 / 金额不符 / 未归日)挂在该日报表下。**双源核对**:逐笔的 `settleDate`
   若与我方 `roundSettleTime` 推出的归日不一致,单列"归日分歧"——按口径 A 这不该发生,
   出现即联调期要报给对方的缺陷信号。
3. **处置**:确属多派/少派走对方 §8.5(补推 `recon/repush` / 调整分录);我方侧入口 pilot 期
   为 CLI + 报表标注,不做自动处置。

#### 3B.5 月度结算与应付金额

`POST /provider/recon/settlement {period:"yyyy-MM"}`【v1.0 §8.6】,新表:

```
ProviderSettlement
  provider · period · byGame Json · payableCents · adjustmentsCents · status(DRAFT/CONFIRMED/PAID)
  dailyStatementIds Json · pulledAt · raw Json
  @@unique([provider, period])
```

- `payable = providerShare + adjustments`(对方口径),**我方复算校验**:Σ(我方存档的当月日单
  providerShare)≈ 对方月单 providerShare,差值超 1 分即标 diff。
- `revShareRate` **以对方单为准**(单子自带);可选 env `CRYPTOGAME_REV_SHARE_RATE` 作独立
  复算基准(配了就把「我方 GGR × 本地费率」与对方 providerShare 并列展示,不配则只做单内
  一致性校验)。**不新建 UI 配置面**——费率是商务合同值,env 登记进 `deploymentConfig.ts`
  即有部署页可见(配置入口与读它的代码同批交付,不留假配置面)。
- status 流转:pilot 期对方恒 DRAFT;我方存档后线下核对,确认/打款由运营在报表上手工标记
  (`CONFIRMED`/`PAID` + 凭证号备注)——这是唯一的写操作(**2026-07-28 用户拍板:要做**)。
  服务端校验:状态只能前进(DRAFT→CONFIRMED→PAID)不能回退;**每次标记写 `AuditLog`**
  (操作者/时间/前后状态/凭证号)——结算凭据的改动必须可追责,照 `lib/audit.ts` 现有惯例。

#### 3B.6 调度与幂等

- `JOBS` 加 `cryptogame-daily-statement`:间隔 1h;每次算出"按 UTC+8 应已有对账单且未存档/
  未冻结确认的日子"(回看窗口 7 天),逐日拉取补齐。幂等:`(provider, settleDate)` 唯一 +
  冻结行跳过,重复执行零副作用。
- **我方侧快照要重算,对方侧存档绝不动**(2026-07-28 二审新发现):对方单冻结后,**我方的账
  仍会变** —— 补推(对方几天后重推一笔漏掉的派彩,【v1.0 §8.5】)、孤儿退款、晚到回调都落在
  "已核对完"的那一天。若我方快照与 diffFlag 随首拉定格,就会出现两种失真:当时标 diff 的日子
  我方补完账其实已平(红灯常亮),或当时 clean 的日子被补推改动后不再平(**绿灯骗人,更糟**)。
  定版:job 每轮对**回看窗口内所有已存档行**重算我方侧快照并重判 diffFlag;对方侧字段
  (statementId/version/金额/raw)一律不碰 —— "冻结"约束的是对方单,不是我方的核对结论。
- 月单拉取并入同一 job(每月 1 日后拉上月;已 CONFIRMED/PAID 的不再覆盖)。
- 对方接口失败:该日跳过下轮重试,**不造成半写**(拉取+存档单事务);连续失败在报表顶部亮
  "对账单拉取中断 N 天"信号(静默失败是最坏形态)。

#### 3B.7 后台报表(运营可见,否则全是死代码)

**独立菜单页 `/admin/provider-settlement`**(2026-07-28 用户拍板:不并入报表页):
`PLATFORM_MENUS` 加 `{ path:'/admin/provider-settlement', label:'游戏方结算', perm:'reports.view' }`;
仅平台菜单挂(TENANT_MENUS 不加 = 租户不可见);页面 pageGuard 同权限。页面内容:
- 顶部:本月应付(payable)· 上月状态 · 拉取健康(最后成功时间/中断天数)。
- 中部:逐日表 —— 日期 · 注数 · 我方 turnover/payout/GGR · 对方 GGR · providerShare ·
  diffFlag(clean 绿 / diff 红 / unresolvable 橙)· 孤儿退款 · 未归日笔数。差异行可展开逐笔清单。
- 月度卡:byGame 分成明细 + 我方复算并列 + 状态标记操作(CONFIRMED/PAID + 凭证号)。
- 顶部一句口径说明:归日按该局预定结算时刻(UTC+8)、金额 USD、费率以对方单为准。

### 3D. 玩家端「按游戏方分厅」(2026-07-28 用户拍板:要做)

**现状与问题**:cryptogame 12 款按玩法落进通用分类(8 款「🚀 快开」、4 款「🃏 桌游」),
与其他来源的游戏混排;玩家端**没有厂商维度**。亚洲平台惯例是厂商专区(「XX 电子」「XX 真人」),
接的游戏方越多,混排越没法逛。

**设计(定版口径,零 schema 改动)**:

1. **厂商是第二维度,不是新的分类行**。游戏本来就带 `provider` 字段(目录表固有),分厅纯读侧:
   从**租户已上架**的三方游戏里去重出厂商清单 → 渲染厂商区块 → 厅页按 provider 过滤。
   **不动** GameCategory 三层解析,**不动**返水/打码/VIP 的游戏分组(它们仍走玩法分类)——
   分厅是展示维度,**绝不许污染资金口径**(返水分组一旦跟着厂商走,费率就全错了)。
2. **清单数据驱动,显示名注册表**。厂商清单必须由上架数据生成(与「品类条不许硬编码分类名」
   同一条规则:硬编码的话新签的游戏方永远上不了墙);玩家可见的厂商名走一个
   `PROVIDER_LABELS` 注册表(key → 显示名 + 排序),集中一处、组件里不许出现厂商名字面量。
   显示名初值我给默认(pragmatic →「PP 电子」、cryptogame →「加密指数」),随时可改,定名见 §9。
3. **厅地址是真实路由** `/games/provider/[provider]`(对外资产规则:首页/横幅要能链到它);
   复用 `HallBrowser`(它已是「/games 与分类厅同一组件的两个初始状态」,加第三种:厂商过滤)。
4. **入口按屏宽逐形态给**(守卫按屏宽拆开钉,不许 `some` 合并):桌面 = 游戏厅左树加
   「游戏厂商」分组;移动 = 厅内分类列表同位置。首页是否加「一厂商一行」楼层见 §9 拍板。
5. **边界**:自研游戏不属于任何厂商厅(它是「⚡ 原创」);空厂商(该租户没上架其游戏)不渲染
   (空厅不渲染既有规则);自托管实例禁三方游戏 → 厂商区块随上架数据自然为空,零特判。

### 3C. 联调验收(对方 §12 的 12 条 → 我方执行映射)

前置(2026-07-28 更新):~~Q1 币种~~ 已解 · ~~内网地址~~ 已给(`http://192.168.0.114:8080`,
已确认可达,`CRYPTOGAME_API_BASE` 已指向)→ **仅剩双向 IP 白名单登记**。执行时逐条对照
§12:1–4 基础链路、5–8 幂等异常(用 `FAIL_WIN_TIMES` mock 或真实断网)、9–11 对账(逐笔 +
日单冻结 + round/verify 抽 3 局复算)、12 安全(1003/1004/1009)。每条留证据(请求/响应存档),
完成后在本 PRD 关联的 CHANGELOG 条目记录结论。

---

## 4. 验收标准

**结算层(betting_test E2E,mock 对方)**
- [ ] 归日:构造跨零点场次(下注 UTC+8 23:5x、`roundSettleTime` 落次日)→ 该注及其 WIN/REFUND
      全部归**次日**,不随我方落库时间。
- [ ] 日汇总:多游戏多玩家多类型交易 → turnover/payout/ggr 与手算一致;
      **孤儿行既不扣减 turnover、也不进未归日桶(不数两遍)**,单列笔数金额;
      `roundSettleTime IS NULL` 的非孤儿行进未归日桶且报表可见。
- [ ] 审计:月单状态每次标记落一条 AuditLog(操作者/前后状态/凭证号);状态回退被服务端拒。
- [ ] 存档与冻结:首拉落库;重复拉冻结日返回不一致 → 标 `unresolvable` 且**原存档不被覆盖**;
      重复 job 零新行零变更(幂等)。
- [ ] 差异:对方单金额抹改一处 → 该日标 diff,逐笔钻取能定位到具体 txRef。
- [ ] 月单:payable = providerShare + adjustments;我方按日累加复算并列;状态标记落库且只有
      平台权限可操作。
- [ ] 调度:回看窗口内缺口日自动补齐;对方接口 500 → 该日跳过、下轮补、报表亮中断信号。
- [ ] **我方快照重算**:已存档且 clean 的一天,补进一笔该日的补推 WIN → 下轮 job 后该日
      我方数字更新、diffFlag 翻红;对方侧存档字段逐字节不变。
- [ ] 隔离:结算表无租户维度(平台↔游戏方一张总账),但 `tenantSplit` 内部拆账继续可用且两者
      总额对得上(内外一致)。
- [ ] 资金:全程零账本分录(结算层只读)。

**分厅(§3D,浏览器实机 + 守卫)**
- [ ] 玩家在游戏厅能看到「游戏厂商」区块,点开 `/games/provider/cryptogame` 只列该厂商已上架
      游戏;**桌面与移动两种形态各自有入口**(守卫分开钉,不许 some 合并)。
- [ ] 厂商清单由上架数据生成:下架某厂商全部游戏 → 该厂商从墙上消失(空厅不渲染);
      组件源码 grep 不到厂商 key 字面量(数据驱动守卫,照品类条守卫形态)。
- [ ] 返水/打码/VIP 分组**不受分厅影响**:分厅上线前后,同一笔三方注的返水分组与金额不变
      (资金口径隔离断言)。
- [ ] 厅地址直达可用(未登录访问走公开租户解析),实机验收昼夜双模式。

**对接面(回归,已绿,防退化)**
- [ ] `e2e-cryptogame.ts` 14 组维持全绿(含 8 位小数、1010/1011、final-state 三态、归日落库/继承)。

## 5. 影响模块 / 改动点(逐层对真实代码核过)

- [ ] **schema `prisma/schema.prisma`**:新表 `ProviderDailyStatement` + `ProviderSettlement`
      (字段见 3B.3/3B.5,金额 BigInt 分,raw Json)→ generate + **双库 push**。存量无影响(纯新表)。
      **同批给 `ProviderTransaction` 补 `@@index([provider, roundSettleTime])`**(2026-07-28 自审:
      现无此索引,逐日聚合会全表扫;纯加索引非破坏性)。
- [ ] **服务 `lib/cryptogameSettlement.ts`(新)**:日汇总聚合(读 ProviderTransaction 按
      roundSettleTime 归日)· 日单拉取/存档/冻结校验 · 差异判定 · 月单拉取/复算 · 状态标记 ·
      **已存档行我方侧重算**(3B.6 二审项)。**勾对与拉流水复用 `cryptogameRecon`,不重写**;
      连带一处小改:`cryptogameRecon` 的 `TheirTx` 接口**补解析 `settleDate` 字段**
      (3B.4 双源核对的数据来源,§3A 表已注"随结算层补",此处点名防漏)。
- [ ] **服务 `integrations/cryptogame/client.ts`**:`cgReconPost` 复用,新增两个薄封装
      (daily-statement / settlement);注意返回已剥 `data`(B2 教训写进注释)。
- [ ] **调度 `lib/scheduler.ts`**:JOBS 加 `cryptogame-daily-statement`(1h,形态照
      `promo-sweep-settle`)。
- [ ] **接口 `app/api/admin/provider-settlement`**:GET 报表数据(平台权限 `reports.view`)+
      POST 月单状态标记(`CONFIRMED/PAID` + 凭证号;服务端校验只能前进不能回退;**写 AuditLog**)。
- [ ] **后台 UI `app/admin/provider-settlement/`(新独立页)**:内容见 3B.7;antd,列宽给足
      `scroll.x`(实机验收教训);做完单页实机验收(布局/空态/干净 console)。
- [ ] **菜单/权限 `lib/permissions.ts`**:`PLATFORM_MENUS` 加「游戏方结算」行(perm `reports.view`,
      放「全平台报表」旁);TENANT_MENUS 不动;`test/permissions.test.ts` 的分组连续性约束自动覆盖。
- [ ] **配置 `lib/deploymentConfig.ts`**:登记 `CRYPTOGAME_REV_SHARE_RATE`(可选,复算用)。
- [ ] **E2E `scripts/e2e-cryptogame.ts`**:mock 加 daily-statement(含冻结/篡改分支)+ settlement;
      新增结算断言组(§4 清单);孤儿排除断言。
- [ ] **权限**:结算视图与状态标记挂平台侧(`adminScope.isPlatform`),租户管理员不可见
      (公司间商务数据)。
- [ ] **分厅 · 读侧 `lib/providerGames.ts`**:`PROVIDER_LABELS` 注册表(key → 显示名/排序)+
      `buildProviderList(tenantId)`(从租户已上架三方游戏去重厂商,带款数;空的不出现)。
- [ ] **分厅 · 路由与 UI**:`/games/provider/[provider]` 真实路由(公开页走 `resolveTenant`);
      `HallBrowser` 加厂商过滤初始态;游戏厅左树(桌面)与移动分类列表各加「游戏厂商」区块 ——
      **只加区块渲染,厂商清单来自 buildProviderList,组件零厂商字面量**。首页楼层视 §9 拍板④。
- [ ] **分厅 · 守卫 `test/`**:①双屏宽入口分开钉(照 FE1-E 形态);②数据驱动守卫(组件文件
      grep 厂商 key 字面量 = 红,含"扫到目标"前置断言);③资金口径隔离(返水分组断言不随
      分厅改变);④`test/playerNav.test.ts` 确认既有 12 入口不受影响。
- [ ] **分厅 · 实机**:昼夜双模式 + 桌面/移动四种形态走查(渲染层缺陷只有肉眼可见)。
- [ ] **连带项**:`operations.md` 补"游戏方结算对账 runbook"(差异了先看哪、找对方要什么);
      `docs/flows.md` 补结算数据流;`data-model.md` 随 docs:sync 带出新表;
      `docs/features.gen.py` ROWS 加「按游戏方分厅」行(xlsx 随 build 自动重生成)。
- [ ] **文档**:旧两份 PRD 顶部加"已被 2026-07-28-cryptogame-v1 取代";`product-architecture.md`
      游戏方段更新;`CHANGELOG.md` 追加。

## 6. 数据 / 隐私 / 合规
- 结算表存对方商业数据(GGR/分成),平台侧权限;raw 原样存档作签核证据,不含玩家 PII 之外的
  敏感信息(playerId 为我方 cuid)。
- 无密钥入库;对方 API 凭据沿用 `.env` 既有三项。

## 7. 风险与回滚

- **对方冻结承诺失效**(过去日单内容变化):已设计为 `unresolvable` + 双份留证,不覆盖不吞;
  这是签核纠纷的核心证据链,**绝不做成"以最新为准"**。
- **归日分歧**(逐笔 settleDate ≠ 我方 roundSettleTime 推导):口径 A 下不该发生;出现即对方
  缺陷信号,单列展示并在联调期报给对方,不自动"信一边"。
- ~~Q1 币种~~ **已解除**(2026-07-28 对方改配 USD),联调可开始;生产另发 USD 商户,我方无改动。
- ~~Q4 未决~~ **已确认并落实**(2026-07-28):对方 v1.1 起 win/rollback 也带 roundSettleTime,
  我方已改为「回调优先 ?? 回查继承」,E2E 两分支钉住 —— 兑现了"只增不改、无返工"的预留。
- **回滚**:纯新表 + 新 job + 新视图;回退 = 摘 job、隐藏视图,存量零影响。无迁移风险。

## 8. 测试要点
- 归日纯函数(UTC+8 日界、跨零点)单测;聚合口径(净 turnover、孤儿排除、未归日桶)单测。
- E2E:§4 全部断言 + **证伪**至少六处 —— ①把归日改回 createdAt → 跨零点断言红;②冻结校验
  删掉 → 篡改存档不报 unresolvable 断言红;③孤儿排除删掉 → turnover 被扣小断言红;
  ④孤儿排除挪到归日之后 → 未归日桶多出一笔断言红;⑤我方快照重算删掉 → 补推后 clean 日
  不翻红断言红(绿灯骗人正是最坏形态);⑥分厅数据驱动守卫:组件里硬编码一个厂商名 → 守卫红。
- 幂等:同一日重复 job ×3,行数/内容零变化(我方侧重算是**内容随账本变**,与幂等不矛盾:
  账本不变时重跑零变化)。

## 9. 定稿前自查 + 待用户拍板

### 4 面自查(2026-07-28 三审更新)
- [x] **正确性/资损**:结算层零资金动作;"数字错但像对的"用双源核对 + 冻结留证 + 未归日/孤儿
      显式列桶钉住;**三审新增**:已存档日我方快照必须随账本重算(补推会让 clean 定格成
      "绿灯骗人",3B.6)。分厅侧的资损风险 = 展示维度污染返水分组,已用隔离断言钉死(§4)。
- [x] **与既有重叠**:勾对/拉取/调度/厅组件/楼层基元全部复用;与平台↔租户计费、与玩法分类
      体系的撞车都已显式隔离(§0 两行「明确不动/不复用」)。
- [x] **改动点连带**:schema/服务/调度/接口/UI/权限/配置/守卫/文档逐层列出,均对真实代码核过
      (scheduler JOBS 形态、HallBrowser 双初始态、PROVIDER 常量散落点、cgReconPost 返回口径、
      TheirTx 缺 settleDate);features.gen.py 行已入连带。
- [x] **边界/失败/权限/隔离**:冻结篡改、接口中断、未归日、未来日、重复 job、平台权限收口、
      分厅空厅/实例模式/双屏宽入口均入验收;证伪清单扩到六处。

### 已拍板(2026-07-28)

1. ✅ **报表入口**:**独立菜单页** `/admin/provider-settlement`(不并入 reports),挂平台菜单。
2. ✅ **月单状态标记要做**:CONFIRMED/PAID + 凭证号,状态只前进不回退,每次写 AuditLog。

### 仍需你定(3 项)

3. **开工时机**(2026-07-28 更新:对方 Q1–Q4 已全回复,外部再无未决):结算层 + 分厅均
   不依赖对方,**推荐立即开工**;联调实测只等双向 IP 白名单。
4. **分厅入口范围**(三选一,推荐 B):
   - A 仅游戏厅(左树/移动列表加「游戏厂商」区块 + 厂商厅页)——最小;
   - **B(推荐)= A + 首页「一厂商一行」楼层**(复用现有横滑楼层基元,厂商墙是亚洲平台
     首页的标配曝光位;空厂商不渲染,楼层数量随上架自然伸缩);
   - C = B + 顶栏品类条也加厂商入口 —— 不推荐:品类条语义是玩法,混入厂商会让两套维度
     打架,且顶栏空间有限。
5. **厂商显示名**:我拟的默认 —— pragmatic →「PP 电子」,cryptogame →「加密指数」。
   这是玩家可见的商务名,你可改;不回复则按默认上,随时可换(注册表一处改)。
