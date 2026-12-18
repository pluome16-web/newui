# PRD · AI 客服业务数据接口（我方实现侧）

> 状态见 `product-architecture.md` / `CHANGELOG.md`，**本文件定稿即冻结**，不当状态追踪器。

## 元信息
- 编号/日期：2026-08-10
- 提出人 / 负责人：用户提出，本会话执行
- 定稿日期：待用户审后填
- 关联模块：`supportIntegration.ts`（档一）、`ledger.ts`、`withdrawals.ts`、`deposits.ts`、
  `GameRound` / `ProviderBetOrder` / `LotteryBet` 三张注单表

## 0. 关联与复用（先填这张表，防"另起一套"）

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| **档一 `supportIntegration.ts`** | **扩展** | 同一个租户配置块 `config.support` 下加 `dataApi` 子块；同一个后台页 `/admin/support`；同一份秘钥加密工具 `secretBox`。**不新建配置入口** —— 运营心智里"AI 客服"就是一件事 |
| **`supportAttrs.ts` 白名单构建器** | **扩展（同型不同表）** | 档一是「凭条随身份推送」的白名单；本期是「玩家主动问、按需查」的白名单。两份白名单**口径不同不能合并**（见 §3.3），但**构建手法照抄**：产出类型里不存在被禁字段，调用方传不进去 |
| `ledger.ts` `getUserBalance` | 复用 | 余额直接取，不另写查询 |
| `withdrawals.ts` 状态机 | 复用（只读） | 提现状态与 `payoutStatus` 的合并口径见 §3.3，**不新增状态枚举** |
| `getUserLedgerHistory` | **不复用** | 它是"余额变动流水"（一笔提现在里面是一行账本分录），协议要的是"业务单据"（提现单号 + 审核状态 + 拒绝原因）。两者形状不同，硬套会丢单号与状态 |
| `cryptogame/signing.ts` 入站验签 | **同型不复用** | 签名规范由对方定义（`t=<ms>,v1=<hex>` 对 `${t}.${body}`），与 cg 的 `METHOD\npath\nbody\nts\nnonce` 是两套。**照抄它的纪律**（原文字节验签、时间窗、`timingSafeEqual`），不照抄它的串 |
| `rateLimit` | 复用 | 对外入口必须限流 |
| `deploymentConfig.ts` | 扩展 | 新增一条必配项登记，否则部署指南页看不到它 |
| ADR-38（AI 客服身份例外；原误记 ADR-36 与密码找回撞号，2026-08-10 勘误） | **冲突→需扩写** | ADR-38 写死的例外范围是「只有 userId 和 name」。本期出站面扩到资金明细，**必须新写 ADR-39 并在 ADR-38 上加指针**，不能默默突破 |

> 判据自查：本需求没有与任何已有模块"在同一件事上各有一套"。唯一近似的是
> `getUserLedgerHistory`，已在表里说明为什么它不是同一件事。

## 1. 背景与问题

AI 客服（档一，2026-08-10 已在 test1 租户接入验证）现在只会答知识库里写过的内容。
玩家问「我昨天充的 500 怎么还没到账」「我那笔提现到哪了」，知识库里永远不会有
这个玩家的那笔单子——AI 只能背政策条文，或者直接说不知道并转人工。

**这类账户维度的问题是客服量最大的一块，AI 当前的分担率是零。**

ai-support 侧已于 2026-08-10 定稿《业务数据智能问答》（Rev.4），做法是定义一份
**通用业务数据接口协议**：接入方在自己服务端实现一条端点，ai-support 带签名来查，
查到的真实数据进模型上下文，AI 据此作答。该 PRD 两处明写
「betting-saas 侧的 API 实现（另一仓库，另行排期）」——**本 PRD 就是那一半**。

**为什么现在做**：协议已定稿冻结（字段白名单标注「此后只增不删不改义」），我方是被调用方，
与对方开发天然并行。等对方做完再开工是纯串行浪费。

## 2. 目标与非目标

**目标**
- 实现协议要求的单端点，五种请求类型（`ping` / `balance` / `deposits` / `withdrawals` / `orders`）全部可用
- 租户可在 `/admin/support` 配置密钥（密钥即总开关，见 §3.5），配置动作可审计
- 玩家问账户问题时，AI 能给出**来自我方真实数据**的答案

**非目标（明确不做）**
- **任何写操作**。这条端点永远只读：不提现、不改资料、不发奖金。协议里也没有写操作类型，
  我方实现层再加一道结构性保证（见 §3.4）
- **奖金/打码进度查询**。协议没有对应类型，玩家问「我的奖金什么时候能提」本期仍转人工。
  想做要等协议扩类型，不自造私有类型（那就破坏了"按外部标准接入"的前提）
- **缓存**。对方已拍板实时直查，我方不加缓存层
- **推送**。不主动向 ai-support 推数据
- **给 ai-support 之外的任何调用方开放**。这条端点只服务这一个用途

## 3. 功能与规则

### 3.1 端点与协议

单条路由 `POST /api/integrations/support/data`。请求体：

```
{ v: 1, type: "ping"|"balance"|"deposits"|"withdrawals"|"orders", userId?, limit? }
```

- `ping` **不带 userId**（连通性探测无用户语义），其余四类必带
- `limit` 对方钳制 ≤10，我方**再钳一次**（不信任对方钳制，`Math.min(limit ?? 5, 10)`）
- `v` 目前恒为 1；不等于 1 直接 400，不做兼容猜测

**响应字段（协议白名单，多给的对方会丢弃，所以我方也不给）**

| type | 字段 |
|---|---|
| `ping` | `{ ok: true }` |
| `balance` | `{ currency, available, frozen? }` |
| `deposits` | `{ rows: [{ id, amount, currency, status, channel?, createdAt }] }` |
| `withdrawals` | `{ rows: [{ id, amount, currency, status, reason?, createdAt }] }` |
| `orders` | `{ rows: [{ id, product?, amount, currency, status, createdAt, settledAt?, payout? }] }` |

**类型约定（协议冻结，错一点对方就解析不了）**
- 金额一律**字符串**（`"100.50"`），走 `fromMinorUnits`。**不是数字** —— 避免 JSON 浮点
- 时间一律 **ISO 8601 UTC**（`toISOString()`）
- `status` 是自由字符串，我方给**中文标签**（AI 要拿它组织给玩家看的话，英文枚举
  会被模型直译成生硬的词）

**错误码（协议约定）**：`404 user_not_found` / `403 forbidden` / 其余视为暂时性故障。
我方补充：验签失败与**未配置**一律 `403`，请求体不合法 `400`。
> 初稿写"未配置 404"，审查改正：协议里 **404 = 查无此人**——未配置的租户返回 404，
> ai-support 会把它理解成「用户不存在」，运营点"测试连接"看到的是一句完全误导的话。
> 403 与验签失败同码，顺带不泄露"这个租户配没配"。

### 3.2 签名验证（我方是验签方）

对方头：`X-AiSupport-Signature: t=<ms>,v1=<hex>`，HMAC-SHA256 对 `${t}.${rawBody}`。

- **rawBody 必须是原文字节**：路由先 `await req.text()` 再自行 `JSON.parse`，
  绝不 parse 后 re-stringify（键序/空白一变签名就废——cryptogame 那条纪律原样适用）
- **时间窗 ±5 分钟**，超窗拒绝（防重放）。不做 nonce 去重：这是**只读**端点，
  重放一次只是多读一次自己的数据，没有资损面。cryptogame 那边要 nonce 是因为那是扣款路径
- **`timingSafeEqual` 比较**，不用 `===`
- **换钥**：密钥由 ai-support 侧生成并一次性展示，我方只是存一把。对方换钥时会在 24h 内
  同时带 `v1` 与 `v1prev` 双签，我方**任一段验通即放行** —— 这样运营在灰度期内任何时刻
  把新密钥填进来都不会中断服务
- **头解析必须容忍未知段**：`t=...,v1=...` 之外出现 `v1prev=` 或将来新增的段，
  解析器照常取自己认识的段，不许因为多一段就 400
- **请求体 zod 用宽松模式**（不 `.strict()`）：body 已被签名鉴权，对方将来在 v1 里
  加可选字段时我方不该炸——协议白名单管的是**我方响应**，不是对方请求

### 3.3 四类查询的口径（**本 PRD 最需要仔细看的一节**）

我方数据结构与协议字段不是一一对应，逐类定死：

**① `balance` —— 可用与冻结是两个数**

我们的提现是「**申请即冻结**」：提现单一建，钱就已经通过 `postJournal` 从 USER 账户扣走了。
所以：

- `available` = `getUserBalance(userId, tenantId, 'USD')` —— **已经不含在途提现**
- `frozen` = 在途提现总额 = `Transaction` 中 `type=WITHDRAWAL ∧ status ∈ {PENDING, PROCESSING}` 的 `amount` 之和

**这两个数必须都给。** 只给 `available` 的话，玩家提现后问余额会看到一个"变少了"的数字，
AI 答完他更慌；给了 `frozen`，AI 才能说「可用 300，另有 500 在提现处理中」。

**② `deposits` —— 源是 `DepositOrder`，不是 `Transaction`（2026-08-10 审查 P0 改正）**

初稿写从 `Transaction type=DEPOSIT` 查——审查核代码发现 **`Transaction` 行只在入账那一刻
（`CREDITED`）才创建**，充值的完整生命周期在 `DepositOrder`：
`CREATED → CONFIRMING → CREDITED / EXPIRED / FAILED / REVERSED`。
玩家最常问的「我充的钱怎么还没到」对应的状态是 `CONFIRMING`——用 `Transaction` 做源，
**这种单查不到，AI 会说"你没有充值记录"，比不接数据还糟**。

- 源：`DepositOrder`，按 `createdAt` 倒序（有 `(tenantId, userId)` 可用索引，实现时确认）
- `id`：`DepositOrder.id`
- `amount` / `currency`：**请求侧金额** `requestedAmount` + `requestedCurrency` ——
  玩家记得的是"我转了 500 USDT"，不是入账折算值。当前只开稳定币（ADR-29），两者 1:1；
  将来开波动币时此口径要重议
- `channel`：`network ?? channel`（链名对玩家可读性更好）
- `status` 中文标签（六态全覆盖，进枚举全覆盖守卫）：
  `CREATED`→「待支付」· `CONFIRMING`→「链上确认中」· `CREDITED`→「已到账」·
  `EXPIRED`→「已过期」· `FAILED`→「失败」· `REVERSED`→「已冲正」

**③ `withdrawals` —— 状态要把两个维度合并**

- 源：`Transaction` where `type=WITHDRAWAL`
- `reason`：`metadata.rejectReason`（仅拒绝时有）
- **`status` 必须合并 `status` 与 `payoutStatus` 两个字段** —— 这是玩家最关心的那一格：
  一笔 `status=COMPLETED` 但 `payoutStatus=SENT` 的单子，钱**还在链上确认中没到账**。
  只给 `status` 的话 AI 会告诉玩家"已完成"，而他的钱包里什么都没有——**这是本功能最容易
  制造客诉的一个点**。合并表：

  | status | payoutStatus | 对玩家说 |
  |---|---|---|
  | PENDING | — | 审核中 |
  | PROCESSING | NONE / QUEUED | 已通过，等待打款 |
  | PROCESSING / COMPLETED | SENT | 已打款，链上确认中 |
  | COMPLETED | CONFIRMED / NONE | 已到账 |
  | CANCELLED | — | 已拒绝，金额已退回（带 reason） |
  | 任意 | FAILED | 打款失败，请联系客服 |

  > **与玩家钱包页对齐**（两个出口角度审查补）：钱包页的状态胶囊是
  > 审核中 / 打款中 / 已完成 / **已退回**（`WalletClient.tsx`）。AI 的口径比它细
  > （打款中拆成"等待打款"和"链上确认中"）——是细化不是矛盾；唯 CANCELLED 一档
  > 玩家页叫「已退回」，AI 若只说「已拒绝」，玩家对照页面会以为是两件事，
  > 所以 AI 的文案定为「已拒绝，金额已退回」把两头接住。
  >
  > 枚举已核（2026-08-10）：`TransactionStatus = PENDING|PROCESSING|COMPLETED|FAILED|CANCELLED`；
  > `PayoutStatus = NONE|QUEUED|SENT|CONFIRMED|FAILED`。**没有 `PayoutStatus.PENDING`** ——
  > 本 PRD 初稿写成 PENDING，核代码时改正，实现时别照初版记忆写。

**④ `orders` —— 三张表合并**

我们的投注记录分散在三处，玩家不知道也不关心这个区别：

- `GameRound`（自研游戏）：`product` = 游戏名（`getGameDef(game).name`），`amount` = `betAmount`，`payout` = `payoutAmount`
- `ProviderBetOrder`（三方游戏）：`product` = 按 **`(provider, externalCode)`** 查
  `ProviderGame.name` —— **不能按 `ProviderGame.code` 查**：`gameCode` 列存的是对方原生编码
  （如 `vs20fruitsw`），而 `code` 是带前缀的平台码（`pp:vs20fruitsw`），按 code 查恒为空。
  查不到时回退显示 `gameCode` 原文。`settledAt` = `settleTime`
- `LotteryBet`（六合彩）：`product` = 「六合彩 · <玩法中文名>」，`amount` = `amountCents`，`payout` = `payoutCents`

**合并做法**：三张表各按时间倒序取 `limit` 条，内存合并后再按时间倒序取前 `limit` 条。
`limit ≤ 10`，最多 30 行进内存，不需要 SQL union。

**`status` 三个来源各有各的判法，不能用一张表套** —— 核代码时发现它们的状态模型根本不同：

| 来源 | 真实状态字段 | 映射 |
|---|---|---|
| `GameRound` | `RoundStatus = SETTLED \| VOID`（**只有两态，自研游戏即时结算，没有"进行中"**） | SETTLED ∧ `payoutAmount > 0` → 「已结算 · 赢」；SETTLED ∧ `= 0` → 「已结算 · 输」；VOID → 「已作废」 |
| `ProviderBetOrder` | **没有状态字段**（只有 `settleTime?` 与原样透传的 `result?`） | `settleTime == null` → 「进行中」；否则按 `payout > 0` 判赢输。**不要读 `result`** —— 它是对方原样透传的自由字符串，取值集合我方尚未拿全 |
| `LotteryBet` | `LotteryBetStatus = PENDING\|WON\|LOST\|DRAWN\|CANCELED\|VOIDED` | 待开奖 / 已中奖 / 未中奖 / 和局退款 / 已撤单 / 期次作废退款 |

> 这三行是本节最容易写错的地方：**`ProviderBetOrder` 没有 status 列**，
> 按"三张表都有状态枚举"去实现会直接编译不过或读到 undefined。

### 3.4 安全模型

这条端点能读任意玩家的资金数据，是**我方安全面最大的一次对外开放**。四道闸：

1. **只读，结构性保证**：路由只 `export async function POST`，内部 `switch(type)` 五个分支
   全部是 `prisma.*.findMany` / `findFirst`。守卫钉住：该文件不许出现
   `create|update|delete|postJournal|upsert`（见 §8）
2. **租户作用域**：按 **Host 解析租户**（`resolveTenant()`，与全站同一惯例——
   我们展示给运营的端点地址本来就是租户自己的域名），再用**该租户**存的密钥验签。
   `tenantId` **绝不从请求体取**；A 租户的密钥打到 B 租户的域名，验签直接不过。
   > 初稿写"密钥反查"（哪把密钥验通就是哪个租户）——审查改正：那要遍历解密
   > **全部租户**的密钥逐个试 HMAC，O(n) 且给平台凭空造出"任何域名 + 任何租户密钥
   > 都可组合"的等价类。Host 解析一次查库、语义与全站一致
3. **userId 是对方 token 里的我方真实 ID**（档一已确立），查询同时带 `tenantId + userId` 双作用域
4. **限流**：`rateLimit` 按租户，60 次/分钟。AI 一次对话最多查几次，正常用量远低于此；
   超了说明对方在循环拉数据（对方 PRD 里轮次上限是 5，超限即异常）

5. **暂停租户不出数据**（生命周期角度审查补）：路由里显式断言 `tenant.status === 'ACTIVE'`，
   暂停即 403。按 Host 解析（上面第 2 条的修法）本来就继承了这道闸——`resolveTenant()`
   只认 ACTIVE 租户；但**不依赖它的内部行为**，路由自己再断言一次。反面参照：初稿的
   "密钥反查"方案下，暂停租户的玩家资金数据会继续出站，正是软控原则（告警不断服）
   之外多送出去的一块

**运维注意（审查补）**：middleware 的**地理闸**自 2026-08-07 起对 `/api` 也生效
（`BLOCKED_COUNTRIES` 命中直接 451）。这条端点的调用方是 **ai-support 的服务器**，
不是玩家——如果生产开了地理封锁而 ai-support 部署在被封国家/未带地理头的环境，
调用会被 451 拦掉且两边都看不出为什么。上线联调时如遇 451，先查这里。

**为什么不逐笔记审计**：这是高频读路径（每次 AI 对话可能查 2-3 次），逐笔写
`AuditLog` 会把审计表冲成流水表，真正该被看见的操作反而被淹没。对方那边已经记了
`ai.data_query`。我方只记**异常**：验签失败、`user_not_found`、限流命中——
这些才是安全事件。**异常的落点写死**（可观测性角度审查补——初稿只说"记异常"没说记到哪，
合入清单第 4 条「失败了有信号吗」会卡在这）：记 `AuditLog`（动作 `support.data_denied`，
meta 带 reason 分类），**同租户同类限频每小时 1 条**——防外部扫描把审计表刷成流水表。
运营排障路径：ai-support 侧「测试连接」+ 我方审计日志。配置变更（填密钥/换密钥）照常全量记审计。

### 3.5 租户配置面

配置块挂在 `config.support.dataApi`（档一的 `config.support` 之下）：

```
{ secretEncrypted }
```

- **密钥即总开关**：有密钥 = 开，删密钥 = 整块关。就这一项
- **不做我方分类开关**（初稿有四个，审查砍掉）：ai-support 侧的租户配置里**已经有**
  四类查询各自的开关（关了就不给 AI 注册那个工具）。我方再做一份 = 同一件事两处控制，
  漂移形态是：我方关「余额」、对方开着 → 工具照常注册、AI 照常查 → 我方 403 →
  AI 每次答「查不到」+ 我方错误计数狂涨，而**两边后台都显示"已配置正常"**。
  分类粒度归注册工具的那一侧（对方），我方只管"整条链路通不通"
- 密钥 write-only 加密存（`secretBox`），界面只显示「已配置」
- 界面在 `/admin/support` 现有页面下加一段「业务数据接口」，**不新开页面**
- 页面上要给出**我方端点地址**（`https://<租户域名>/api/integrations/support/data`）
  供运营复制到 ai-support 后台——不给的话运营根本不知道该填什么

## 4. 验收标准

- [ ] 正常路径：五种 type 各返回协议规定的形状；金额是字符串、时间是 ISO UTC
- [ ] `balance` 的 `available` + `frozen` 与手工核算一致（建一笔在途提现后复核）
- [ ] `withdrawals` 的六种状态组合各映射到正确的中文标签（尤其 SENT → 「链上确认中」）
- [ ] `orders` 三个来源都能出现在同一份结果里，按时间正确排序
- [ ] 边界：`limit` 传 999 被钳到 10；`v` 非 1 返回 400；未知 type 返回 400
- [ ] 验签：正确签名通过；改一个字节的 body 拒绝；超时间窗拒绝；`v1prev` 灰度双签通过
- [ ] 隔离：A 租户密钥查 B 租户玩家 → `user_not_found`（不是 403，不泄露"这个人存在"）
- [ ] 未配置密钥的租户 → 403（与验签失败同码），且**零信息泄露**
- [ ] `deposits` 能查到 `CONFIRMING`（链上确认中）的单——这正是玩家最常问的那种，也是初稿选错数据源时会丢的那种
- [ ] 权限：配置面仅 `settings.manage` 且 `tenantOnly`
- [ ] 资金：本功能**零写入**，账本无任何变化

## 5. 影响模块 / 改动点（已对着真实代码核过）

- [ ] **数据模型**：**无 schema 改动** —— 配置进 `Tenant.config` Json，四类数据全部读现有表
- [ ] **服务** `src/lib/supportDataApi.ts`（新）：验签、请求体 zod、五个查询、字段裁剪、金额/时间格式化
- [ ] **服务** `src/lib/supportIntegration.ts`（改）：`dataApi` 配置的读/写/视图，
      沿用 `applySupportConfigPatch` 的形态
- [ ] **纯层** `src/lib/supportDataShape.ts`（新）：状态映射表 + 金额/时间格式化 + 三源合并排序。
      **纯函数、可单测、不 import prisma**（与 `supportAttrs.ts` 同一分层纪律）
- [ ] **接口** `src/app/api/integrations/support/data/route.ts`（新）：POST only
- [ ] **接口** `src/app/api/admin/support/route.ts`（改）：GET/POST 带上 dataApi 段
- [ ] **后台 UI** `src/app/admin/support/SupportForm.tsx`（改）：加「业务数据接口」段
      （密钥 + 我方端点地址复制框；分类开关在 ai-support 侧，见 §3.5）
- [ ] **玩家 UI**：无
- [ ] 权限：无新增（复用 `settings.manage`）
- [ ] 导航：无新增
- [ ] **连带项**：`deploymentConfig.ts` 加一条登记；`.env.example` 无新增（密钥在库里不在 env）
- [ ] **文档**：`product-architecture.md` 状态 · `flows.md` 新增一条链路 · `modules.md` ·
      `docs/features.gen.py` 加一行 · `handover-deployment.md`（运营要做的一次性动作）·
      **`decisions.md` 新增 ADR-39 并在 ADR-38 加指针**（ADR-36→38 的撞号勘误已随本次审查完成）·
      `compliance.md` 登记这条数据流（玩家资金数据 → ai-support → 租户 BYOK 模型商）

## 6. 数据 / 隐私 / 合规

**本期把 AI 客服的出站面从「身份 + 档位」扩到「资金明细」，这是一次红线变更，必须显式记录。**

| | 档一（已上线） | 本期 |
|---|---|---|
| 余额 | 档位「1000–10000 USD」 | **精确可用额 + 冻结额** |
| 充值 | 「最近有充值」 | **每笔金额、渠道、状态、时间** |
| 提现 | 「有 1 笔待审核」 | **单号、金额、状态、拒绝原因** |
| 投注 | 无 | **每注金额、游戏、输赢、派彩** |

**用户 2026-08-10 拍板：按协议全开。** 判断依据（记录在案，便于日后复核）：
档一那三组字段是**随身份凭条常驻推给客服看的**，客服不需要精确数字；
本期是**玩家自己主动问自己的数字**，他在钱包页本来就看得到，AI 答"大概在某区间"
等于没答。两个场景口径不同不矛盾。

**仍然永不出站**（比档一更需要强调，因为这次响应体是我方拼的）：
邮箱、手机号、密码相关、充值地址、提现目标地址、链上哈希、身份证件类信息。
协议白名单里本来就没有这些字段——**白名单是唯一出口，不额外加字段**。

**数据流向提醒**：这些字段进入 ai-support 后会随对话发往**租户自己配置的模型服务商**
（BYOK）。也就是说数据出了我方边界、也出了 ai-support 的边界。这一点要在
`/admin/support` 配置页上向租户讲明白，与档一同一处。

## 7. 风险与回滚

| 风险 | 处置 |
|---|---|
| **状态映射说错话**（如 SENT 说成"已到账"） | §3.3 的合并表逐行单测；这是最可能造成客诉的点 |
| 对外端点被扫描/爆破 | 验签 + 限流 + 未配置返 403；配置状态与验签失败不可区分 |
| 三源合并性能 | limit ≤10，最多 30 行；三张表都有 `(tenantId, userId, 时间)` 索引 |
| 出站面扩大后反悔 | **回滚是关一个开关**：租户配置里删掉密钥即整块关闭，玩家侧与 AI 侧零残留 |

**回滚代价极低**：无 schema 迁移、无数据写入、无玩家端改动。删密钥即回到档一状态。

## 8. 测试要点

**已知边界（审查补，三条——都是口径不是缺陷，写在这免得日后被当缺陷修）**

1. **手续费明细不出站**（核了 `requestWithdrawal` 确认）：申请时扣**全额面额**，手续费
   出款时才切走（到账 = 面额 − 手续费），`frozen` 求和与账本严格一致。但协议提现行
   **没有 fee 字段**——玩家问「为什么到账比申请少」，AI 只能按知识库答政策。
   **连带**：知识库文档给「提现手续费怎么算」留【待填】，租户自己写费率。
2. **只看得到最近 10 条**：协议 `limit ≤ 10` 且没有时间范围查询。玩家问三周前的一笔，
   不在最近 10 条里时 AI 手里就是没有——「查不到」≠「不存在」。对方提示词已有
   「工具没返回就明说查不到」，但租户最好在知识库里写一句「更早的记录请到
   钱包-交易记录页查看」，把玩家引回自助面。
3. **时间戳是 UTC**（协议冻结 ISO 8601 UTC）：UTC+8 玩家凌晨的单，AI 复述日期可能差一天
   （「8 月 9 日 18:30 UTC」= 玩家的 8 月 10 日凌晨）。协议内无解；租户可在 ai-support
   侧的提示词/知识库注明站点时区口径。

单测（`npm test`，纯层不碰库）：
- 提现状态映射六行逐行断言（**尤其 `payoutStatus=SENT` 那行必须是「链上确认中」而不是「已到账」**）
- 充值状态映射六态逐个断言（`DepositOrderStatus` 全集），并断言**源查询打的是
  `depositOrder` 而不是 `transaction`**（源码守卫——初稿的 P0 就错在这）
- `orders` 三个来源的状态判法各自断言：`GameRound` 的 VOID、`ProviderBetOrder` 的
  `settleTime == null`、`LotteryBet` 的六个枚举值
- **枚举全覆盖守卫**：映射表必须覆盖 `TransactionStatus` / `PayoutStatus` / `LotteryBetStatus`
  的**每一个**取值 —— 将来 schema 加一个新状态而映射表没跟上时变红，
  否则表现是 AI 对着新状态说出一句默认的错话
- 金额格式：`12345n` → `"123.45"`；`0n` → `"0.00"`；大额不丢精度
- 三源合并排序：构造三张表各 3 条交错时间，断言合并后顺序与截断正确
- 白名单：响应对象的键集合**恰好等于**协议规定（多一个键就红——防止哪天顺手加了个
  `email` 进去）
- 签名：固定向量正反例；改 body 一字节失败；超时间窗失败；`v1prev` 通过；头带未知段仍通过
- **协议快照守卫**（跨仓库契约角度）：把对方 PRD §3.1 的五类响应字段白名单**快照成我方测试
  常量**并断言我方响应形状与之一致——对方哪天出 Rev.5 改字段，我方一跑测试就红，
  而不是等玩家问出乱码才发现（与档一跨仓库签名对拍同一思路，从"签名"扩到"形状"）
- **源码守卫**：`route.ts` 不许出现写操作动词（`create|update|delete|upsert|postJournal`）
- **证伪**：每条新守卫都要拆掉被守对象验证变红

`betting_test` E2E（HTTP 层，扮演 ai-support）：
- 造一个租户 + 玩家 + 一笔在途提现 + 一笔充值 + 三种投注，逐 type 打接口核对数值
- 跨租户：A 的密钥查 B 的玩家 → `user_not_found`
- **与对方对拍**：ai-support 仓库有 `scripts/dev-data-stub.mjs`（协议参考实现）。
  用它的签名代码给我方端点发一次请求，验证两边签名算法真的一致——
  **这一步不能省**：档一时的跨仓库签名对拍就抓出过 slug/tenantId 填反的坑

## 9. 定稿前自查（4 面）

- [x] **正确性/资损**：本功能零写入，无资损面。最大风险是"说错话"，已用 §3.3 状态表 + 单测覆盖
- [x] **与既有模块重叠/冲突**：§0 表逐项标注。唯一冲突是 ADR-38 的例外范围，已明确要写 ADR-39 而不是默默突破；`getUserLedgerHistory` 明确说明为什么不复用
- [x] **改动点连带完整**：§5 每条都 `grep` 核过（`Transaction` 字段、三张注单表字段、
      `getUserBalance` 签名、`metadata.rejectReason` 写入点、`applySupportConfigPatch` 形态均确认存在）；
      无 schema 改动所以无双库 push。
      **核代码时抓出本 PRD 初稿的三处错误，已改正**：① `PayoutStatus` 没有 `PENDING`（真实是 `QUEUED`）；
      ② `GameRound` 只有 `SETTLED|VOID` 两态，初稿的「进行中」不存在；
      ③ **`ProviderBetOrder` 根本没有状态列**，初稿按"三表都有状态枚举"写，照它实现会直接读到 undefined。
      —— 记在这里是因为这三条正是"凭印象写 PRD"的典型产物
- [x] **边界/失败/权限/隔离**：未配置 403、跨租户 `user_not_found`、限流、验签四类失败路径均在 §4 有断言；密钥加密存不回显
