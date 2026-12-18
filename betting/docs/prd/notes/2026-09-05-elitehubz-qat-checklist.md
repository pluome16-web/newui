# EliteHubz · QAT 自建清单(对方 §2.1–2.12 逐动词)

> **这是一份工作清单,不是状态页**:「实测值 / 差异」两列在 QAT 那天填,填完的那一版进 `docs/CHANGELOG.md`;
> 做没做到哪只看 `docs/product-architecture.md` §H。2026-09-05 建(战役 T17 / 块 C4),
> 对方一直说「QAT 通过才给生产账号」但从未给过清单(去函问题 2 未答),所以先按我方自己的期望列;
> **对方给了清单再逐行对齐**,对得上的行保留、对不上的加一行「对方要求」。
>
> 对方文档:EliteHubz Merchant Integration Document **v1.19.4**,本机 `~/Documents/project/baowang/游戏对接/`,
> **不入库**;下表章节号都是它的。PRD = `docs/prd/2026-09-05-elitehubz-production-readiness.md`(块 A/B/C,定稿冻结)。
> 「906 + 计数」= 我方回对方码表现成的 `906 UnsupportedAction`,并计进 `SystemState[elitehubz:unsupported]`
> 让服务状况页标黄(`src/lib/providerUnsupportedSpec.ts`);它是**块 A 之前**的现状,块 A 交付后以 PRD 小节为准。

## 0. 每一行都适用的前置

| 项 | 我方期望 | 来源 |
|---|---|---|
| 入站回调路由 | `/api/integrations/elitehubz/wallet/[action]`;**HTTP 恒 200,业务结果在 `Code`**(0 = 成功) | 路由文件注释;对方 Callback Endpoints 章 |
| 验签 | 对方来包必须带签名且验过才进业务;签错回 400 档业务码;块 A5 之后副密钥签的也通过、两把都不对的拒 | PRD §3.5 |
| 重复回调 | 同报文再来一次 → **返回首次结果**(不再记账、不重复冲正);撞 `(provider, txRef)` 先查归属,他人交易号拒 | PRD §3.1 共同规则;`.claude/rules/money-and-ledger.md`「无缝钱包撞唯一约束」 |
| 未知动词 / 未实现动词 | 906 + 计数,不静默吃掉 | `src/lib/providerUnsupportedSpec.ts` |
| 金额 | 对方四位小数 ↔ 我方两位小数分,换算全程 BigInt;`IsTest` 字段不改变记账 | 去函问题 12 / 18 |
| 租户 | 每条回调按令牌解出的用户带 `tenantId`,跨租户令牌拒 | `.claude/rules/multi-tenant-isolation.md` |

## 1. 逐动词(§2.1–2.12,共 12 行)

| 章节 | 动词(方向) | 我方期望 | 实测值 | 差异 |
|---|---|---|---|---|
| 2.1 | `/start` Start game(我方 → 对方) | 传 `AuthToken`(我方铸的启动票)、`Demo`(两道闸都开才 `true`)、`BackUrl`;对方回 `Code=0` + 启动地址(相对路径,拼 `gameHost`)。**对方会在 `/start` 内同步回调我方 `/auth` 验票,只打登记在册的那一个回调地址** —— 所以 QAT 必须在**登记地址所在的那台机器**上做;票验不过时对方现在回 HTTP 500 空体,我方期望它回业务错误码(对方缺陷,QAT 时记差异)。令牌有效期跟随玩家会话(块 A5) | | |
| 2.2 | `/lobby` Start Lobby(我方 → 对方) | **我方目前不调用**(按游戏逐款 `/start` 启动,`client.ts` 无大厅启动);QAT 若要求走大厅启动,记差异并回来定 | | |
| 2.3 | `/auth` Auth(对方 → 我方) | 用启动票换身份:回 `Code=0` + `PlayerCode` / 币种 / 余额;票无效或过期回 **203**;票只能用一次的口径按现有实现(执行时取证);玩家会话已失效 → 203 | | |
| 2.4 | `/balance` Balance(对方 → 我方) | 回该玩家当前可用余额(两位小数),读的是账本实时值;资金保护态下仍如实回余额(块 A3) | | |
| 2.5 | `/deduct` Deduct(对方 → 我方) | 只收 `Type=1 Bet`(7 Gift / 10 Reserve / 12 Reserve Bet → 906 + 计数,非目标);余额不足回 **301** 且 `Value` 只带 `CurrentBalance`;超单笔上限 `gameLimits.maxBetCents` 拒(判定在幂等短路之后);**余额 < 0 或资金保护态 → 一律 301**(块 A3,P-6);记 BET 行 + 打码 / 经验 / 返佣 / 返水四样 | | |
| 2.6 | `/win` Win(对方 → 我方) | `Type=2 Win`:派彩入账,`CompleteRound=true` 时同时完结该局;**0 元 Win 跳过记账、只发完结事件**(块 A6);`Type=3 Resettle`:块 A 之前 906 + 计数,块 A1 后按 `RefundPreviousWin` 先收回上一笔 WIN(允许负)再派新 WIN,同一事务 | | |
| 2.7 | `/refund` Refund(对方 → 我方) | 块 A 之前:**906 + 计数**。块 A1 后按子类型:4 Cancel round 退全部 BET + 收回全部 WIN(`Amount=0` 由我方算,对方 `Amount≠0` 拒 `BAD_PARAMETER`);9 Cancel round txn 按 `OriginalTransactionId` 退 / 收回,多笔合计不超未退回部分、第三笔超额拒;17 Unsettle `Amount` 恒负、只对 WIN/Resettle;8 Adjust 正 → 走无锚入账闸(§3.2),负 → 扣款允许负;11 Release reserve 仍 906 + 计数。四样副作用只经 `reverseRoundEffects` | | |
| 2.8 | `/complete` Complete Round(对方 → 我方) | 只收 `Type=5 End round / 6 Force end round`(其余 906 + 计数);完结该局、`TotalPayout` 只做核对不入账;**Win 已带 `CompleteRound=true` 之后再来 `/complete` → 第二次不再入账、返佣不高估**(块 A6,盘点 #11) | | |
| 2.9 | `/refreshtoken` Refresh Token(对方 → 我方) | 块 A 之前:**906 + 计数**。块 A5 后:收 `PlayerCode + ProviderCode` → 签新 `ProviderGameToken`(有效期 = 玩家会话剩余)→ 回 `SessionToken + Balance`;旧令牌用到过期仍可用;玩家会话已失效 → 203 | | |
| 2.10 | `/promowin` Promo Win(对方 → 我方) | 块 A 之前:**906 + 计数**。块 A2 后:`Type=14`,正数走无锚入账闸(单笔 / 当日累计阈值,超阈**照常入账** + 资金保护态 + 风控标记 + 告警 + 人工放行;未超阈只留痕),负数走普通扣款、不足 301;`PromotionEventType/RefNo/Name` 原样存 metadata;账本类型 `CREDIT` **不算营业额** | | |
| 2.11 | `/wallet` Wallet(对方 → 我方) | 块 A 之前:**906 + 计数**。块 A2 后:`Type=16 Credit` 走无锚入账闸(同上);`Type=15 Debit` 普通扣款、不足 301;`Reason` 必填且原样存;`CompleteRound` 恒 true 不另起局 | | |
| 2.12 | `/reopenround` Reopen round(对方 → 我方) | 块 A 之前:**906 + 计数**。块 A1 后:`Type=18`,必须先有该局「已取消」的锚,否则拒;重新扣该局 BET(允许负);`RestorePrevWin=true` 时连该局 WIN 一起恢复(对方 §2.12 场景 A `(−10+50)`)、`false` 只扣 BET(场景 B `(−10)`)。<br>⚠️ **首次真收到 `/reopenround` 时回来复议**:取消那一刻撤掉的**打码 / VIP 经验 / 返水**,重开局时**不恢复**(裁决 D-35 明写接受)。今天接受它是因为对方从没发过这个报文、无从判断它多常见;真发生一次之后,要按实际频次重新判「值不值得把三样也做成可逆」 | | |

## 2. 场景(先以块 A6 的模拟器为准,QAT 时逐条跑)

| # | 场景 | 我方期望 | 实测值 | 差异 |
|---|---|---|---|---|
| S1 | 超时重试:同报文两次 | 第二次 ≤ 200ms 返首次结果,账本只有一笔 | | |
| S2 | 部分退款:两笔合计 = 原注,第三笔超额 | 前两笔成功,第三笔拒,四样副作用按「累计已退 / 原注」比例反转 | | |
| S3 | 余额不足下注 | 301 + `CurrentBalance`,不记 BET 行 | | |
| S4 | Unsettle → Resettle 全流程 | 余额与「原注 − 旧派彩 + 新派彩」对得上,凭证借贷相抵 | | |
| S5 | Cancel round 后 Reopen(`RestorePrevWin` 两种) | 对方 §2.12 场景 A 终余额 50、场景 B 终余额 0(以 10 注 / 50 派彩为例) | | |
| S6 | 0 元 Win | 不记账、局完结事件一次 | | |
| S7 | `/complete` 双发 | 第二次不入账、返佣不高估 | | |
| S8 | 负余额路径 | Cancel round 收回派彩后余额为负 → 下注 301 → 充值到账抵平 → 保护态自动解除、能下注 | | |
| S9 | 无锚入账超阈 | 入账 + 提现被拒并透出原因 + 风控标记一行 + 告警;后台「解除」后能提现 | | |

## 2b. 联调时要**量**的数(不是勾选项,是要填回来的数)

这几个数今天填的都是**猜的**,而猜错不报错 —— 所以联调那天要真量一次再回来改。

| # | 要量什么 | 今天用的值 | 猜的依据 | 量错了会怎样 |
|---|---|---|---|---|
| M1 | **对方多久把在途局结清** | 勾对回看窗口 **3 天** | 无依据,取的是「感觉够用」的下限(裁决 D-37) | 窗口比对方实际结清周期短 → 每天都有一批局被判成「我方多一局」的假差异,而真差异被淹在里面;窗口太长则每轮勾对越跑越慢 |

量法:连续观察对方 Bet Data,记「一局从建局到 `Complete=true` 的最长间隔」,取 P99 再留一倍余量。

## 3. 对方给了清单之后怎么对齐(C4)

1. 对方清单逐条找到上表对应行,**同一行加「对方要求」**;找不到对应行的新增一行,来源写对方清单文件路径(`docs/prd/correspondence/` 下的回函);
2. 对方要求与我方期望冲突的,不在这里定 —— 列进 `docs/campaigns/2026-09-05-游戏接入生产就绪/` 的问题清单交 PO;
3. 实测值只填**在登记地址那台机器上**跑出来的数(§2.1 那条:本地开发机永远启动不了)。
