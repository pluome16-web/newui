# 三方接入手册(接入缝在哪 · 上线要做什么 · 不报错的坑)

> **本文不写状态。** 每一项做没做、做到哪,唯一来源是 `docs/product-architecture.md` §H(及 §G ⑥)。
> 2026-08-27 重写:此前本文自带一份状态副本,与唯一来源漂移出多处矛盾(EliteHubz 批二、AI 客服档二/档三
> 都在这里被标成「未做」而实际已交付/已定不做)—— 状态副本整体删除,只留下面三样:
> **接入缝的位置 · 上线要做的动作 · 只有实机才看得见的坑**。

## 接入缝与上线动作

| 模块 | 接入缝 / 关键位置 | 上线要做 |
|---|---|---|
| 支付渠道(法币充值) | **已接 SGPay 代收**(2026-09-02 task-03,真金联调待 task-05):建单 `createSgpayOrder` → 回调 `/api/integrations/payments/sgpay`(租户签名密钥验签)→ 兜底轮询 `sgpay-order-poll`。租户配置在后台资金托管页「法币支付」Tab;PRD `docs/prd/2026-09-02-fiat-deposit-sgpay.md`,接口摘要 `docs/法币充值/README.md`(联调 checklist 在 PRD §11)。mock 通道与结算单导入保留原样。⚠️ `getPaymentProvider()` 零调用点、`PAYMENT_PROVIDER` env 无消费方 —— 别从那里接 | 生产上线动作:① 租户后台配置(密钥亲填,不经会话/仓库)+「测试连接」;② `TRUSTED_PROXY=1`(fly.toml 已带)—— 取不到玩家 IP 时建单 fail-closed 拒;③ 玩家访问域名即回调域名(notify_url 按下单请求 Host 现拼)。坑(2026-09-03 本地联调实撞):轮询兜底靠 `worker` 心跳,worker 不在 = 轮询与定时任务**静默停摆**;-9999 拒单无细分码,应答 `data` 整包在订单 metadata.failData;查询响应**无 sign**(信任锚 = TLS + 配置域名);通道限额配在 SGPay 商户侧,拒单形态就是 -9999;收银台是 SGPay 托管页,品牌白标要问对方;同 order_no 重试(10105 是对方幂等锚,绝不换号);SGPay 后台时区 UTC+8。**余额接口(D06 余额粗核,2026-09-27 T10c)**:读返回里的 `balance`(商户总余额),**不用** `available_balance`(可用余额随结算冻结变化,与入账不同步);与查单**共用同一道按商户号的 2 秒间隔闸**(文档没说两者是否共用额度,按共用处理;「测试连接」只是可能多等一个间隔)。⚠️ 两条未实测的已知风险:① `balance` 的单位按文档示例当「元」解析(与查单手续费同一条);② 文档没说 `balance` 是付款即入还是结算(如 T+1)才入 —— 实现按「付款即入」;若实际是结算才入,每个粗核窗口都会差约一整天的入账,D06 会每天报严重单。**首次真实运行若每天都报、且差额≈前一日入账,先核这一条**。代付不做(D1);**同一 order_no 能不能二次付款是必问项**(2026-09-04 PO 裁定「不能」,我方按异常事件处理:不重复入账 + 标 MISMATCH + 审计 + 告警运营。若对方确认允许,尤其是指引型银行卡转账,这条要重新评估 —— 玩家转两次是很普通的人为失误)。**逐笔复核(2026-09-27 T10a,`flows-recon.md`「法币逐笔复核」)**:SGPay 没有按日明细下载,对账只能逐笔查单 —— 已入账 / 已过期 / 已失败的单按 UTC+8 日切在 T+1、T+7、月末各查一次(每商户号每 2 秒最多一次,限频闸在 `sgpay.ts` 请求层,**轮询与复核共用、轮询优先**;每轮全平台 600 次查单预算)。加第二个法币通道 = 在 `src/lib/fiatAdapters/` 加一个适配器 + `reconChannelCapability.ts` 加一行能力声明,判定层不动(守卫钉着)。坑:① **手续费单位未实测**(按「元」解析;若对方给的是分,第一次真实复核会整批出现手续费不符,先核单位别先处理单子);② 认不出的订单状态判「核不了」并记原文,不会被当成成功或失败 —— 对方新增状态值时要来补映射;③ 复核的 E2E(`scripts/e2e-fiat-recon-d05.ts`)走本地桩(`SGPAY_E2E_ALLOW_LOCAL` 只放行回环地址),从不调真实 SGPay。**合同费率与费率核对(2026-09-28 T10d,`flows-recon.md`「法币通道费率核对(D21)」)**:合同费率配在后台「资金托管 → 法币支付」通道表的「费率 %」「每笔固定费(元)」两列,按 SGPay 子通道编码(= 下单时的 `gateway`)各一份,改动走放松管控审批;下单时快照进订单 `metadata.contractFee`,核对只认快照。上线动作:**给每个在用子通道按合同填一遍**,没填的子通道 D21 一律「核不了」(不报错、不建单,只在结论行写原因)。坑:① 实扣手续费用的就是查单返回的 `fee`,**单位同样未实测**(与上面①同一条)—— 若是分,D21 会整批报「多扣 / 少扣」,先核单位;② 合同价按实付(对方查单的实付优先)算,若 SGPay 实际按下单金额计费,实付≠下单金额的单会报小额 `fee_diff`,出现时要问对方计费基数。 |
| 加密充值地址 / 到账监听 | `src/lib/{hdWallet,custody,networks,deposits}.ts`、`src/integrations/chainWatcher.ts` | `.env` 填 RPC key(Alchemy / TronGrid)+ 租户 xpub |
| 加密出款执行 | `src/lib/withdrawals.ts`、`src/integrations/payoutWatcher.ts`、`src/app/api/internal/payouts`、`scripts/payout-signer.mjs` | 归集 sweep(signer 侧);能量策略 `PAYOUT_TRON_FEE_LIMIT_SUN` |
| 资金对账 + worker 心跳 | 后台「对账 → 资金监控」页(`/admin/reconciliation/monitor`);心跳 `src/app/api/internal/watch` | 告警落点配 `OPS_ALERT_WEBHOOK`(见 `handover-deployment.md`) |
| 对账 · 链上独立取数第三方数据源(TronScan,2026-09-27 T7b 第①段) | `src/lib/chainEvidenceTronScan.ts`、`src/lib/tronScanRate.ts`;资金托管页「TronScan API Key」输入框(`src/lib/custody.ts#tenantTronScanApiKey`,优先级本租户 > 平台 env) | 平台 env 填 `TRONSCAN_API_KEY`(可选,不填就退回同源,不是阻断项);租户也可以自己在资金托管页填自己的 key。**坑**:请求 URL 不要带 `confirm=true`——TronScan 把它理解成"只要自己 `confirmed` 字段字面为 true",而刚上链的真实转账长期是 `confirmed:false`,带这个参数会把新转账全部过滤掉(主网实测撞过,已去掉,见 `docs/campaigns/2026-09-02-对账优化/verify/t7b/主网实测.md`)。**坑**:`relatedAddress` 这个地址过滤参数**匿名请求下不生效**(返回的是与地址无关的全局流),**带 key 才生效**——写代码/联调时如果用匿名请求测"能不能按地址查",会得到误导性的"不支持"结论。限频(env `TRONSCAN_MIN_GAP_MS`,不配 = 1200ms,T7d 起可配)默认值是照抄同源 TronGrid 的保守值,不是对方官方文档给的数字(`docs.tronscan.org` 抓不到) |
| 对账 · 链上独立取数第三方数据源(Etherscan V2 多链,2026-09-27 T7b 第②段) | `src/lib/chainEvidenceEtherscan.ts`(IO)、`src/lib/chainEvidenceEtherscanSpec.ts`(chainid 表 / 响应分类 / 对半切 / 脱敏,纯层);选源在 `chainEvidenceEvm.ts`;资金托管页「Etherscan API Key」输入框(`custody.ts#tenantEtherscanApiKey`,本租户 > 平台 env) | 平台 env 填 `ETHERSCAN_API_KEY`(可选,不填回落同源,不是阻断项);一把 key 覆盖 Ethereum(chainid 1)/ Arbitrum One(42161)/ Arbitrum Sepolia(421614),三条在官方 supported-chains 页 Free Tier 均为 Yes。限频按官方 rate-limits 页 Free 档「3 calls/second, up to 100,000 calls/day」取 400ms 一次。**坑**:key 在**查询参数**里(`apikey=`)——任何错误原因 / 日志落盘前必须经 `redactEtherscanSecret`,且先脱敏后截断。**坑**:`account/tokentx` 不返回 `logIndex`,对不上同源的事实键,必须用 `logs/getLogs`(按 topic、不带合约地址)。**坑**:`logIndex = 0` 被编成 `"0x"`(不是 `"0x0"`),`BigInt("0x")` 会抛。**坑**:单次最多返回 `offset`(我们用 1000)条,`page × offset > 10000` 报错,大区间还会报 "Query Timeout occured"——一律按块闭区间对半切,不翻页。**坑**:无结果时是 `status:"0"` + `message:"No records found"` + 空数组,不是错。实测见 `docs/campaigns/2026-09-02-对账优化/verify/t7b/字段对照表.md` 第②段 |
| 汇率 | `src/lib/rates.ts`(静态表**就是事实**,ADR-29) | 仅当开放 ETH/BTC 充提时才接价格源 |
| 游戏方 · cryptogame | `src/integrations/cryptogame/*`、`src/app/api/integrations/cryptogame/wallet` | 剩余验收用例(部分等对方触发)→ 正式合同 → 生产凭据填**平台后台那张卡**(不再写 `.env`,2026-09-04)。留在 `.env` 的只剩非凭据开关:回调 IP 白名单 / 孤儿自愈 / 注单保留期。**坑 · 一个 operator 只登记一个回调地址(2026-09-11 实测)**:本机/局域网实例点 cryptogame 游戏红字「供应商暂时无法完成鉴权」(对方码 5000,原文「平台鉴权暂不可用」)**不是本机坏了、也不是对方繁忙** —— 对方只认这个 operator 登记的那一个 walletBaseUrl,登记在哪个环境就只有那个环境能进;别的环境铸的启动令牌,对方拿去登记的那台换身份,必然失败,**重试一次都不会好**(与 EliteHubz 那行「登记机制」同形)。判别:带签名调一次 launch,数本库 `ProviderNonce` 有没有新增(没增 = 对方没打本机)。**改登记之前先想清楚另一边会断**:把回调改指开发机,用同一个 operator 的生产就开始一律 5000。长期解:向对方要第二个 operatorId 专给开发机。启动失败埋点里这类记为「供应商拒绝」(2026-09-11 前误记为「未知」) |
| 游戏方 · EliteHubz | `src/integrations/elitehubz/*`;PRD `docs/prd/2026-08-17-elitehubz-integration.md`;对外清单 `docs/prd/correspondence/2026-08-17-elitehubz-questions-zh.md` | 等对方登记我方 Callback URL(真钱 `/start` 500 的根因)(**2026-09-05 勘误**:这个根因已被当日诊断推翻 —— 回调地址早已登记(2026-08-18 提供的那个),真实根因是对方在 `/start` 里回调**已登记**的演示站地址验票,本地签的票在那边不存在 → 我方回 203 → 对方返 500 空体;所以除演示站外任何机器都启动不了,这是登记机制不是缺陷。诊断:`docs/campaigns/2026-09-03-供应商接入面/诊断-2026-09-05-start500-根因.md`;上线材料与 QAT 清单见下方「EliteHubz · 上线材料」节)→ QAT(过了才给生产账号;币种 staging=MYR → 生产=USD)。生产凭据填**平台后台「游戏供应商接入」那张卡**(不再写 `.env`,2026-09-04)。试玩现在是**两道闸**:服务器 `ELITEHUBZ_DEMO=1` 是总闸,后台 EliteHubz 卡上还有一个开关,两道都开才走试玩通道(不经钱包、无账本流水;出事时不登服务器也能立刻切回真钱)。**在线拨测**(2026-09-04 task-08;方法 2026-09-05 task-19 修):`elitehubz-status-probe` 每 60s **签名 GET** `/api/sm/services/providers`(只读;对方没有免签名状态页),`Code=0` 才算在线,连续 3 次失败判不可用 → 服务状况页(平台 + 租户)那张卡变红 + 任务表标黄 + 告警通道;后台关闭 / 未配置时那张卡显示中性「未拨测」。**坑:对方的只读接口只收 GET、写接口只收 POST,搞反一律 405**(实测 2026-09-05:`GET /providers`、`GET /allproviders` 通;`POST` 打这两个 405;`POST /api/sm/services/games` 通,该接口反过来不收 GET)—— 原来拨测写成 POST,从上线起一次都没成功过,而卡片红着说「对方不可用」。**拨不通分两类报**:4xx = 我方请求形状错(黄「拨测异常」,找研发);5xx / 超时 / 连不上 = 对方挂了(红「不可用」)。**「测试连接」按钮回的「对方原始清单 N 条」不能与卡上「在库 N 款」对比**(未去重、未按我方不做的类型过滤;对方清单里常态有 ~27 个重复游戏码)。**两把签名密钥(2026-09-06 T10)**:卡上多了选填的「副签名密钥」,**只参与入站验签、出站永远只用主密钥**,平时留空 —— 它存在的唯一理由是换钥不必双方同秒切(切换窗口里的失败是 907,而 907 消息恒空,与「配错了」完全同形)。换钥四步与每步「漏了会怎样」在 `handover-deployment.md`「EliteHubz 换签名密钥」。**时钟偏差(同批)**:每条出站拿对方响应头 `Date` 与本机相减 → `SystemState[elitehubz:clockSkew]` + 服务状况页 EliteHubz 卡第三行,`\|Δ\| > 5s` 告警(阈值内不亮)。坑:**双方的 `X-Ts` 时间窗是 ±120 秒**,差出去之后回调与出站互相全拒,而两边看到的都只是「全部失败」—— 排查会从签名密钥、站点码、白名单一路查过去,而根因是机器的钟不准。这一行就是让它在还只有几秒的时候被看见 |
| 大模型(AI 功能) | `src/lib/llm/*`、后台「AI 供应商」页 | 平台无需对接:**密钥由租户自配、平台不代付**;自建代理走 `LLM_BASE_URL_*` env |
| 地理封锁 | 判定在 `src/lib/geoGate.ts` 纯层,`src/middleware.ts` 接闸 | 配 `BLOCKED_COUNTRIES`;VPN/代理识别另议 |
| 通知触达 | `src/lib/notifications.ts` · `src/lib/mailer.ts`(SMTP 租户自配) | 营销邮件(模板/退订/节流)/ 社交渠道 / 短信 / 推送按需另立项 |

设计原则:新增适配器即可,不改核心逻辑。
> ⚠️ **2026-09-04 勘误**:上一句原写「新增适配器并在 `.env` 切换即可」—— 三家凭据已搬进平台后台,
> `.env` 里再也没有可切的东西;接一家新的要动哪几张表见下一节那份被守卫钉住的清单。
> ⚠️ 三方游戏 launch 按 `game.provider` 派发适配器(`src/integrations/launch.ts`),
> `GAME_AGGREGATOR` env **什么都不 gate**(2026-08-01 勘误:`getGameAggregator()` 零调用点,目录走 DB)。
> 接下一家游戏方,要改的**不是**这个 env,也**不再是** `launch.ts`(2026-09-04 起它没有任何按厂商的分支):
> 在 `src/integrations/providerRegistry.ts` 登记聚合器与目录同步函数 + 在 `src/lib/providerCapabilities.ts`
> 登记前缀/派彩形态/同步函数名 + `providerGames.ts` 加 `*_PROVIDER` 常量 —— 漏任何一张表,
> `test/providerRegistry.test.ts` / `test/providerCapabilities.test.ts` 会红并说出缺的是哪张。
> 目录同步的**调度节奏**各家自己定(`scheduler.ts` 一家一条任务,cryptogame 10 分钟、EliteHubz 每日);
> 有调度任务的家必须调登记的那个函数(守卫钉)。**判定按「这家在 `scheduler.ts` 里有没有 `provider:` 任务」**,
> 不是「登记了同步函数就必须有任务」—— 一家可以只有种子表、没有跟随任务(已退役的那家直连供应商
> 就是这个形态),**别为了让守卫绿去给它造一个任务**。

## 链上独立取数 · 第三方用量估算(2026-09-28,T7c)

取数层每轮扫哪些地址见 `docs/flows-recon.md`「超预算时的选址」。第三方(TronScan / Etherscan)按**每链每天**估:

> 调用数 ≈ (金库数 + 当天有动账的地址数 + 入过账地址数 ÷ 7 + 从没入过账地址数 ÷ 7)× 每地址请求数 × 3
>
> 「× 3」= 定时轮 + T+1 复核 + T+7 复核(同一窗口各取一遍)。每地址请求数:Etherscan 收付各 1 = **2**;TronScan 一次拉全部代币 = **1**(翻页另计)。
> 地址少(装得下)时上式里「入过账地址数 ÷ 7」要换成「入过账地址数」—— 入过账的天天扫。
> **封顶**:每轮第三方预算默认 400 次(`CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET` / `EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET`,T7d 起可调,见下一节),所以默认每租户每链每天**最多 1,200 次**(= 预算 × 3),与地址数无关。

对照免费档额度:

| 数据源 | 免费额度 | 按封顶算,一把 key 撑得住 |
|---|---|---|
| Etherscan V2(一把 key 覆盖 Ethereum / Arbitrum One / Arbitrum Sepolia) | 约 10 万次 / 天(官方 rate-limits 页 Free 档) | 约 83 个「租户 × 链」 |
| TronScan | 进程级请求间隔默认 1.2 秒一次(`TRONSCAN_MIN_GAP_MS`),约 7.2 万次 / 天 | 约 60 个「租户 × 链」 |

**坑(不报错)**:平台 env 的 key(`ETHERSCAN_API_KEY` / `TRONSCAN_API_KEY`)**所有没自填 key 的租户共用**,额度按「租户 × 链」相加;超了对方回限频,取数按「真失败」回落同源,页面上只看到「最近一轮实际数据来源:同源」,不会报错。租户数上来之前让大租户在资金托管页填自己的 key。

## 链上独立取数 · 升级第三方套餐后改哪几个变量(2026-09-28,T7d,D-557)

「每轮最多约 200 个 EVM 地址」**不是第三方接口的上限**,是每轮请求预算(默认 400)÷ 每地址请求数(EVM 2)换算出来的;真正按免费档写死过的是**请求间隔**(Etherscan 每 key 400ms、TronScan 全进程 1200ms)。T7d 起两者都是平台级 env,改完**重启进程**生效(规则与校验见 `docs/flows-recon.md`「预算与第三方请求间隔的来源」)。本节**不写任何套餐的价格与额度数字** —— 以服务商官网当前页面为准。

| 想要 | 改哪个 env | 怎么算 |
|---|---|---|
| Etherscan 每秒打得更快 | `ETHERSCAN_MIN_GAP_MS`(每个 key 各算各的) | ≈ 1000 ÷ 套餐每秒次数,再**留余量**(例:每秒 N 次 → 取 1000 ÷ N 往上加两三成);不配 = 400 |
| TronScan 每秒打得更快 | `TRONSCAN_MIN_GAP_MS`(全进程共用一个闸,所有租户排队) | 同上;不配 = 1200 |
| 一轮扫更多 EVM 地址 | `EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET` **和** `EVM_CHAIN_EVIDENCE_REQUEST_BUDGET` | 每轮预算 ≈ 套餐**每小时**可用次数(取数每小时一轮),再按「租户 × 链」数分摊;一轮容量 = 两份预算里**较小的** ÷ 2,**两份都要调**,只调一份不生效 |
| 一轮扫更多 TRON 地址 | `CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET` **和** `CHAIN_EVIDENCE_REQUEST_BUDGET` | 同上;一轮容量 = 较小的那份 ÷ 代币数 |

**每天大约要多少额度**(每链每租户,「× 3」= 定时轮 + T+1 复核 + T+7 复核):
- **全扫模式**(地址数 ≤ 一轮容量):≈ 地址数 × 每地址请求数 × 3。每地址请求数:Etherscan = 2(收付各 1);TronScan = 1(一次拉全部代币,翻页另计)。
- **选址模式**(地址多到一轮装不下):按 T7c 的计划规模算,即上一节的「(金库数 + 当天有动账的 + 入过账 ÷ 7 + 从没入过账 ÷ 7)× 每地址请求数 × 3」;选址模式下第三方每轮最多花掉一份第三方预算,所以也不超过「第三方预算 × 3」。
- **一轮跑多久**:≈ 本轮请求数 × 间隔。例:1 万个 EVM 地址全扫 = 2 万次请求,间隔不改(400ms)≈ 2.2 小时,已经超过每小时一轮的节奏 —— **只调大预算不调间隔,等于把一轮拖长**,两个要一起改。

**三条限制(不报错,要知道)**:
1. **填错不会让取数停,但会告警**:非正整数 / 越界(预算 1–100000,间隔 50–60000ms)一律按默认值跑,每小时的取数任务发一条平台告警「链上独立取数的预算 / 请求间隔配置无效」,改好重启后自动恢复。
2. **TRON 同源容量受 TronGrid 节奏限制**:同源 TronGrid 的间隔(`TRON_MIN_GAP_MS`,`tronRate.ts`)与充值入账扫链共用,改它会碰资金链路,**本批不动**;TRON 同源这一侧要抬高需另行评估。只调大 TRON 预算会让同源一轮跑得更久,而不是更快。
3. **租户自带 key 不分档**:租户在资金托管页填了自己的 key 时,仍用**同一组平台级**预算与间隔(大租户买了更高档也不会自动扫得更快);按 key 分档另行评估,未做。

## 接一家新供应商要动哪几处(2026-09-04 · task-14)

> **这份清单是被守卫钉住的,不是备忘录。** 每一行对应 `test/providerOnboarding.test.ts` 里
> `STEPS` 的一条,行数与条目数必须相等、「要动的地方」必须逐字相等 —— 改了这张表不改守卫(或反过来)会红。
>
> 怎么验它是全的:往 `src/lib/providerGames.ts` 加一个假的
> `export const QUARTUS_PROVIDER = 'quartus'`、别的什么都不做,然后 `npm test` ——
> (别用 `'fourth'` 这个值:已有几条用例拿它当「未登记供应商」的占位名,会混进无关的红)
> **下面每一行都会有一条守卫红**,逐行补登记,红的条数逐条掉到 0。
> 那个循环就是这份清单的正确性证明,不是「我记得差不多是这些」。

| # | 要动的地方 | 漏了会怎样(全都不报错) | 会红的守卫 |
|---|---|---|---|
| 1 | `src/lib/providerGames.ts` 的 `*_PROVIDER` 常量 | 下面十五条守卫全都枚举不到这家 —— 一个都不会红 | `test/providerOnboarding.test.ts` |
| 2 | `src/lib/providerCapabilities.ts` 的 `PROVIDER_CAPS` | 走兜底档:幂等前缀用厂商名、返佣按快照算 | `test/providerCapabilities.test.ts` |
| 3 | `src/integrations/providerRegistry.ts` 的 `PROVIDER_ADAPTERS` | 玩家点开这家的游戏,报「暂不支持的游戏供应商」 | `test/providerRegistry.test.ts` |
| 4 | `src/lib/providerIntegrationSpec.ts` 的 `PROVIDER_FIELDS` | 后台没有这家的配置卡,它永远是「未配置」 | `test/providerIntegrationSpec.test.ts` |
| 5 | `src/lib/providerIntegrationSpec.ts` 的 `OUTBOUND_CLASS` | 关闭这家时,它的定时任务该停该跑没人定 | `test/providerIntegrationSpec.test.ts` · `test/schedulerOutbound.test.ts` |
| 6 | `src/lib/providerConsoleSpec.ts` 的 `PROBE_SCOPE_OF` | 后台「测试连接」按钮点下去直接抛错 | `test/providerConsole.test.ts` |
| 7 | `src/lib/providerProbeSpec.ts` 的 `PROVIDER_PROBES` | 服务状况页没有这家的在线卡,对方挂了没人知道 | `test/providerProbe.test.ts` |
| 8 | `src/lib/providerUnsupportedSpec.ts` 的 `UNSUPPORTED_SINKS` | 拒收的动词没人记,对方一直在发、我方一直在拒,零信号 | `test/providerUnsupported.test.ts` |
| 9 | `test/providerLandings.ts` 的 `PROVIDER_LANDINGS` | 下面七条**文件级**守卫全都够不着这家 | `test/providerOnboarding.test.ts` |
| 10 | 无缝钱包实现 + 单笔上限接线 | 这家的敞口护栏等于不存在,而后台还显示着配置值 | `test/betLimits.test.ts` · `test/walletFundGates.test.ts` · `test/fundsHold.test.ts` · `test/fundsEntrances.test.ts` |
| 11 | 钱包回调的 API 路由 | 对方回调 404,下注扣不到钱、派彩发不出去 | `test/providerOnboarding.test.ts` · `test/providerInboundReject.test.ts` |
| 12 | 跟随对方目录的同步(打/清 `missingSince` 时间锚) | 那批游戏永远停在「维护中」,升级不到「疑似退市」 | `test/gameState.test.ts` |
| 13 | 种子目录表(运行时常量 ↔ `prisma/seed.ts`) | 重装环境后游戏归错厅;种子把对方同步来的新名刷回旧名 | `test/seedCatalogSync.test.ts` · `test/upstreamCatalogSync.test.ts` |
| 14 | 「这一注不算数了」的路径要走共用冲正件(打码/经验/返佣/返水四样逐样表态) | 少撤其中一样:退款成功而那一样留着,账还对得上,完全静默(2026-09-04 实撞:返水从来没被撤过) | `test/referralReversal.test.ts` |
| 15 | 至少一个跑这家接入面的回归脚本 | 这家一条 E2E 都没有,而文档写着「已测」 | `test/providerOnboarding.test.ts` |
| 16 | 运营文案里点名这一家 | 运营读「三方游戏」时不知道自己接的那家算不算 | `test/betTriggerScope.test.ts` |

**第 3 条含两件事。** 除了在 `PROVIDER_ADAPTERS` 里登记,还要把新那家的聚合器类名写进
`test/providerRegistry.test.ts` 的启动分发快照 —— 「登记了」和「分发到对的类上」是两件事,
后者只有快照钉得住,所以它红是**设计内的**,不是守卫过时了。

**没有的那一处怎么写。** 不是每家都有每一处(EliteHubz 没有退款动词、也没有种子表)。(**2026-09-05 勘误**:「EliteHubz 没有退款动词」说的是**演示批我方实现**没有,对方协议 §2.7 有 `/refund`(Cancel round / Cancel round txn / Unsettle / Adjust / Release reserve 五子类型)、§2.12 有 `/reopenround`,块 A 会实现,见 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` §3.1;原句不改,留作演示批的口径。**2026-09-06 追记**:已实现并交付(T06),`PROVIDER_LANDINGS.elitehubz.refund` 已从 `{ none: … }` 改成指向钱包文件;仍拒的只剩 `Type 11 Release reserve` 与 `Type 8 Adjust 正数`。)
`PROVIDER_LANDINGS` 允许写 `{ none: '为什么这家没有' }`,但**理由必须是一句话** ——
与 `src/lib/crossTenantSweeps.ts` 的跨租户豁免同一条规矩:**随手可加的白名单等于没有守卫**,
所以出口是登记表 + 理由,不是注释豁免。写了 `none` 不等于跳过,它会出现在下一轮验收里。

### 反过来:**退掉**一家要动的是同一张表(2026-09-04 实走一遍)

我方直连的「PP 电子」(一个内置的 Pragmatic Play 协议模拟器)整家退役时,是照着上面这 16 行
**倒着**走的 —— 每一行不是「加一条」,而是「删那一条,并确认删完之后守卫仍然会为下一家红」。
两件事必须当场做,漏了都不报错:

1. **前置断言的下限跟着在册家数走,不是一个永远不动的数。** 那些 `assert.ok(n >= 3, '扫描面塌了')
   一律为「三家」写的,删到两家会集体红 —— 而它红的理由和「登记表塌了」**长得一模一样**。
   逐条判过来:哪些是「产品决定少了一家」(改数),哪些是真的塌了(修代码)。本轮改动的下限:
   供应商常量 3→2 · 无缝钱包家数 3→2 · 资金动词 7→6 · 派彩动词 5→4 · 种子表 2→1 ·
   legacy env 10→8 · D-07 异步入口 16→11 · `isGameAvailable` 调用点 9→7。
2. **只剩一家在用的「档位」要跟着删,别留成死枚举。** 那家的「测试连接」档 `reachability`
   (只验地址通不通、不验签)没有第二个消费方,一并删除:下一家漏登记档位时
   `probeProvider` 直接抛「没有登记测试连接的档位」,比默默跑一个什么都不验的探针好。
   反过来,`PROVIDER_PROBES` 的 `kind: 'none'`(这家没有只读状态接口)是**通用**的一档,
   留着,并给它补了一条不依赖任何具体厂商的行为用例 —— 没有用例走到的分支,改坏了不会红。
3. **幂等锚不跟着删。** 已落库的 `pp:{txRef}` 是资金红线:`capsOf(undefined)` 仍回一个
   `codePrefix: 'pp'` 的回落档(`LEGACY_CAP`),只是它**不在**在册的 `PROVIDER_CAPS` 里 ——
   退役不能让存量事件换幂等域,换了就是同一笔返佣可能再发一次。

**这份清单只覆盖「接一家新供应商」。** 商务/凭据/QAT 那一半在上面的「接入缝与上线动作」表里,
功能状态的唯一来源仍是 `docs/product-architecture.md`,本文不写状态。

## EliteHubz · 上线材料(合规 / 商务;2026-09-05 · task-17)

> **本节仍然不写状态。** 它回答的是「上线前要交给持牌方 / 商务的材料,仓库里有没有、在哪」——
> 每张表三列「项 / 现状 / 来源」,**缺的写成缺**(「缺,待对方提供」「未答」「未提供」),不替对方填任何数字。
> 对方答复到了就改这里的「现状」列并写来源(答复文件路径);做没做到哪仍只看 `docs/product-architecture.md` §H。
> 去函 = `docs/prd/correspondence/2026-08-17-elitehubz-questions-zh.md`(问题编号按它);PRD = `docs/prd/2026-09-05-elitehubz-production-readiness.md`;
> QAT 自建清单 = `docs/prd/notes/2026-09-05-elitehubz-qat-checklist.md`。

### 1. RNG / RTP 证书(按厂牌)

厂牌清单取自 `betting_test` 库 `ProviderGame.vendorName`(`provider = elitehubz`)去重,2026-09-05;
IBC 一行来自去函 §1.1「本站已开通 13 家」,目录里没有它的游戏行(我方不同步对方 Type 3 体育盘)。
**没有任何一家的证书在仓库里**;对方文档 v1.19.4 也没有证书章节。

| 项 | 现状 | 来源 |
|---|---|---|
| Pragmatic Play | 缺,待对方提供 | 厂牌清单:`betting_test` 去重 |
| Red Tiger | 缺,待对方提供 | 同上 |
| JILI | 缺,待对方提供 | 同上 |
| NetEnt | 缺,待对方提供 | 同上 |
| Hacksaw | 缺,待对方提供;对方游戏清单里该厂牌带 `rtp` 键(去函问题 24 已问其含义与稳定性,未答) | 同上;去函问题 24 |
| No Limit City | 缺,待对方提供 | 同上 |
| JDB | 缺,待对方提供 | 同上 |
| Evolution Gaming | 缺,待对方提供 | 同上 |
| In Out | 缺,待对方提供;对方游戏清单里该厂牌带 `rtp` 键(同上,未答) | 同上;去函问题 24 |
| Spribe | 缺,待对方提供 | 同上 |
| Dream Gaming | 缺,待对方提供 | 同上 |
| SBOBet | 缺,待对方提供 | 同上 |
| IBC | 缺,待对方提供 | 去函 §1.1 |
| 聚合商自身(EliteHubz 平台)的 RNG / 平台认证 | 缺,待对方提供;去函未含此问,待补入下一轮 | — |

### 2. 地域限制

| 项 | 现状 | 来源 |
|---|---|---|
| 对方文档里的地域限制 / 禁入国家字段 | 未提供;对方文档 v1.19.4 的游戏清单字段表(§1.1)与厂牌清单(§1.2 / §1.3)都没有这一项 | 对方文档 |
| 各厂牌的禁入辖区清单(持牌方要看的那份) | 未提供;去函(2026-08-17)未含此问,待补入下一轮 | 去函 |
| 我方侧的地理封锁 | 判定在 `src/lib/geoGate.ts`、配置 `BLOCKED_COUNTRIES`,按站而不按厂牌 —— 对方给出厂牌级清单之前,只有这一道 | 本文「接入缝与上线动作」表「地理封锁」行 |

### 3. 分成率 / 结算周期 / 负 GGR / 签核

| 项 | 现状 | 来源 |
|---|---|---|
| 分成率(按厂牌分别约定,还是聚合商统一一个) | 未答 | 去函问题 29a |
| 跨调价日的退款 / 调整按哪一天的费率 | 未答 | 去函问题 29b |
| 月度 GGR 为负:对方支付还是结转冲抵、结转期限 | 未答 | 去函问题 29c |
| 日 / 月对账单签核方式、争议期、逾期视同签核否 | 未答 | 去函问题 29d |
| 结算周期(多久结一次、结算日) | 未答;去函问题 29 没有单列此问,待补入下一轮;对方文档只有 Bet Data 拉取接口,无结算周期条款 | 去函;对方文档 Bet Data 章 |
| 分成率在我方系统的落点 | EliteHubz 卡上的 `revShareBp` 字段,对方未答之前为空 = 不算应付、只显示 GGR(块 B3 交付时生效) | PRD §3.7 B3 · §3.9 |

### 4. 汇率与币种口径

| 项 | 现状 | 来源 |
|---|---|---|
| staging 币种 | MYR;我方按 1:1、两位小数联调与 QAT(P-1),对方是否接受这个联调计划**未答** | 去函 §1.2 d;PRD 元信息 P-1 |
| 生产币种 | USD,我方按 1:1;**待对方书面确认**(对方币种体系有 1:100 与 1:1000 的档位,开户配错每笔差两到三个数量级,所以开通生产账号时必须拿到书面确认) | 去函问题 28b |
| 完整币种清单、`UUS` 的含义与换算比例 | 未答 | 去函问题 28a |
| 生产切 USD 后是否要重做 QAT、切换动作与时长 | 未答 | 去函 §1.2 d |
| 一笔交易按哪个时刻、哪个时区归日 | 未答;我方对账按对方 Bet Data 的 `SettleDate`(GMT+0)归日(P-11) | 去函问题 26;PRD §3.7 B1 |

### 5. 币种覆盖(staging 账号视角)

下表从去函 §1.2 **原样搬来**(2026-08-17 调 `/api/sm/services/allproviders` 实测)。
**它是 staging 账号(MYR 商户)视角**,反映的是「厂牌本身的币种能力」还是「本账号的开通情况」尚未答(去函 §1.2 a);
生产环境开 USD 后有多少家仍可用,待去函问题 1.2 b 答复。

| 厂商 | `SupportedCurrencies` 实际返回值 |
|---|---|
| **JILI** | MYR, **USD**, THB |
| **Pragmatic Play**(游戏数占目录约三分之二) | MYR, IDR, THB, VND, BDT, TWD |
| Evolution Gaming · Playtech · NetEnt · Hacksaw · No Limit City · Red Tiger · SBOBet · Spribe · JDB · Dream Gaming · In Out | **仅 MYR** |
| IBC | MYR, UUS |

去函当时的结论:**全部 31 家厂商中,`SupportedCurrencies` 含 USD 的只有 JILI 一家。**
块 C1 的币种闸(PRD §3.8)据此只放行厂牌币种含本站币种的上架;这张表在那之前是唯一依据,对方答了 1.2 就以答复为准。

**上线动作(2026-09-05,T15 交付后)**:闸的数据源**不再是这张表**,而是目录同步每天顺带拉的
`GET /api/sm/services/allproviders`(落 `ProviderVendor`)。三条接入缝要知道:

1. **`SupportedCurrencies` 的类型对方没写进文档** —— 我方手上只有上面这张**人读的表格**,
   反推不出 JSON 里是数组还是逗号串。解析两种都接(`src/integrations/elitehubz/vendors.ts`),
   厂牌码与名各有两个候选键(`Code`/`ProviderCode`、`Name`/`ProviderName`)。
   ⚠️ **接得住 ≠ 接对了**:两种形状都能解析,意味着「解析成功」证明不了读的是对的字段。
   真拉通那天看目录同步结果里的「其中不支持本站结算币种的厂牌」—— 它恒为 0 而厂牌数不为 0 时,
   先怀疑键取错了。
2. **拉不到清单不打断目录同步**(目录是主任务),但服务状况页会标黄:
   那一刻币种闸退到「判不出来就放行」,fail-open 必须有人看得见。
3. **币种闸挡不住「双方对 1 USD 理解不同」** —— 它只判对方声不声明支持 USD。
   倍率对不对要靠生产开通那天的最小注对照,表在
   `docs/prd/notes/2026-09-05-elitehubz-min-bet-check-template.md`。

## EliteHubz · 回调协议增补(2026-09-15,战役「三方游戏修复」T05 收尾)

**一家供应商可能不止一个下注入口,接入新供应商时逐入口而不是逐供应商登记。**
EliteHubz 的 `/deduct` 是第一个下注入口(单次扣款),`/betnsettle`(Type 19)是第二个 ——
对方一次回调里同时完成下注与派彩(`src/integrations/elitehubz/wallet.ts` 的 `ehBetNSettle`)。
上面「接一家新供应商要动哪几处」表里第 10 条(无缝钱包实现 + 单笔上限接线)要按**入口**逐个过,
不是接一次「这家供应商」就算完 —— `test/providerLandings.ts` 的落点表按入口登记
(`betFn` 之外第二个下注入口字段),漏登记会被反向检查器(「函数体里发了下注事件就是下注入口」)点名。

**BetNSettle 撞上人工作废过的局:回 403,不回 `ehWin` 那一档的 401**——对方 BetNSettle 码表
(文档 2593–2603 行)没有 401 这一档,`ehBetNSettleVoidedError` 专门为此另写。

**批量两段地址走兜底,不单独实现闸。** 对方五个批量地址(`/batch/deduct` `/batch/win`
`/batch/promowin` `/batch/refund` `/batch/complete`)都是两段路径,批量路由
(`src/app/api/integrations/elitehubz/wallet/batch/[action]/route.ts`)不自己写任何一道闸——
整个请求原样交给单段入口、动作名换成 `batch/<动词>`,验签通过之后落进单段入口 switch 的
`default` → 906 UnsupportedAction +「未实现动词」计数(`batch/<动词>`),与「未知动词」同一条通路。

**「未实现动词」计数带上是哪家游戏商(2026-10-07)。** 计数键是 `action#Type@厂商码`,
厂商码只取对方回调里的必填字段 `ProviderCode`(不从游戏码前缀猜,猜错会让运营去下架一家没出事的游戏商);
没带或认不出就退回 `action#Type`。告警正文另写这一次的游戏码。用途:PO 2026-10-07 定「不做预留金方式
(Reserve 10 / ReserveBet 12 / Release reserve 11),用它的游戏商先下架」,而「哪家在用」对方文档不写、
游戏列表也没有这一项 —— 这个计数是唯一来源。预留金一族的告警直接给下架指引(「游戏管理 → 游戏上架」
按厂商筛选后批量下架),其余被拒类型仍是「与对方确认」。口径在 `src/lib/providerUnsupportedSpec.ts`。

**重开局 Type 15 受理并计契约偏离,Type 18 正常受理不计。** 判定在 `src/lib/ehRefundSpec.ts`
的 `ehReopenTypeVerdict`:对方文档只写了 Type 18,但实测生产/QAT 环境也会发 Type 15 ——
受理(重扣本金)但记一条 `reopen_type_15` 契约偏离(`src/lib/providerContractDeviationSpec.ts`),
同一笔重投不重复计。

**验签接受两种编码口径。** `src/integrations/elitehubz/spec.ts` 除现口径的 `ehSortedQuery`
外还有 `ehSortedQueryAltEncoding`——值带空格按第二种编码签时受理并计一条契约偏离,
现口径签正常受理不计,两种都签不出来才是真正的 907。

**金额串解析不出来时回参数错,不回 -1。** `amount_format_invalid`(`src/app/api/integrations/
elitehubz/wallet/[action]/route.ts`)——旧行为回 -1 会让对方一直重投同一条坏请求。

**Bet Data 请求体的 `SiteCode` 字段与对方文档不符(待联调确认,K-18)。** 对方文档说站点码只在
URL 上,而 `src/integrations/elitehubz/betdata.ts` 的 `pullBetData`(约 155 行起)请求体里仍带了
`SiteCode`——本单未改,等联调确认对方是否真的需要/接受这个字段。

**三项已知接受项(非缺陷,判据来自战役收尾单 T05,证据见
`docs/campaigns/2026-09-15-三方游戏修复/verify/t01/恒定量.md`)：**

1. **派彩 / 冲正侧的币种检查仍排在防重复短路之前**(下注侧已挪到幂等短路之后,见 T01);
   派彩侧本次不动 —— 接受的风险是「结算币种改动后重投被拒」,而不是资金错发,
   影响面窄且已知触发条件(运营中途改结算币种)。
2. **入站拒绝计数写入非原子**(`src/lib/providerSignal.ts` 的 `recordProviderSignal`,
   先读后写、不加锁)——拒绝风暴时可能少记一两次,但至少记一次且告警照发,
   不影响「拒没拒」这个结论本身,只影响计数的精确度。
3. **回调被拒 / 契约偏离告警无最低次数门槛**(D-257)——先上线观察,
   如果实测发现噪音太大(比如某种拒绝原因高频出现却不是真故障),上线后按实测量复核阈值。

## 坑 · 回调入站 IP 白名单:「对方来源 IP」在 Fly 上不是你以为的那个(2026-09-05 实测)

**配 `*_ALLOWED_IPS` 之前先读这一节** —— 配错的表现是**对方全部回调被拒、玩家侧所有三方
下注失败**,而且是 fail-closed 的静默锁死(我方日志里只有一行 `ip_not_allowed`,对方那侧看到的
是我方拒收)。

### 事实

Fly 追加到 `X-Forwarded-For` **最右**的是**我方 app 自己的公网地址**,不是对端。
Fly 官方文档原话:XFF「The rightmost address represents the IP assigned to your app」。
而我方此前的口径是「永远取最右项」—— 那在 nginx 那类反代下对(它追加的是它看到的对端),
在 Fly 上恒错。

实测(演示站 `wcc`,专属 IPv4 `137.66.5.186`):从一台公网地址为 `175.139.204.135` 的机器
发四次回调探针,四条入站日志的来源 IP **全部是 `137.66.5.186`**;其中一次故意带
`X-Forwarded-For: 9.9.9.9`,结果不变 —— 说明最右项既不是对端、也不由调用方决定。

### 现在的口径

取哪一跳**按部署形态定**,判定在 `src/lib/clientIpSpec.ts`(纯层、有行为断言):

| 部署形态 | 判据 | 取哪个 |
|---|---|---|
| Fly | 进程里有 `FLY_APP_NAME`(平台注入,请求头伪造不了) | `Fly-Client-IP`(代理**设置**的,不是追加);缺席时退到 XFF **掐掉最右一项** |
| 通用反代 / 自托管 | 其余 | XFF 最右项 → `x-real-ip`(口径不变) |

Fly 上 `trustForwarded` 恒为真 —— 跑在 fly-proxy 后面是平台事实,不用再让人配开关确认它。
`fly.toml` 里那行 `TRUSTED_PROXY = "1"` 因此变成冗余但无害的显式声明,**别去删它**
(守卫钉着它必须留在看得见的地方;自托管实例仍然全靠它)。

### 上线动作

1. **先看一次回调日志里那行 `ip=`**,确认它是对方的地址而不是本站地址,再把清单配上去。
   两个变量当前都**刻意留空 = 该闸不启用**,主闸是 HMAC 签名。
2. Fly 前面若再叠一层 CDN,要让它**透传 `Fly-Client-IP`**;否则解析会退到那条尽力而为的
   分支上。这一档不用记 —— 平台后台「服务状况」页会报「本实例没收到 Fly-Client-IP」。

### 已知的、明写接受的风险

「Fly 究竟会不会把对端地址也追加进 XFF」**没有实测到**(手上唯一的观测口只看得见解析结果,
看不见原始头)。所以 `Fly-Client-IP` 缺席时那条回退分支是**尽力而为、最坏情况可伪造**。
接受它,因为:走到那一路的前提本身就是异常,而这个异常**已经接到服务状况页上报警**,
不是写在注释里等人想起来;资金侧的主闸从来是 HMAC 签名,IP 白名单是减噪层。

## 数据集署名(许可证要求)

IP → 国家数据来自 **DB-IP Lite Country**(<https://db-ip.com>),依 **CC BY 4.0** 授权。
CC BY 的署名是**许可证义务不是可选项**,删掉这一行等于违约。导入脚本 `scripts/geoip-import.ts`,
表 `GeoIpRange`(入库不落盘,见 2026-08-01 CHANGELOG)。

---

## AI 客服(ai-support)· 接入手册

**这是一个独立系统,不是本仓库的模块。** 独立仓库 `~/Documents/AI/ai-support`、独立数据库,
与 betting-saas 严格隔离(对方的 ADR-02);两边只通过接口连通,绝不共享库表。
接入到哪一档、各档状态见 `docs/product-architecture.md` §G ⑥。

**betting-saas 不存任何客服会话数据。** 对话、留言、工单都在 ai-support 那边,
由它的保留期策略管;这边删不掉,也查不到 —— 要查得去 ai-support 后台。

### 运营要做的三件事(缺任何一件玩家端都没有客服入口)

1. 在 ai-support 平台后台**为本品牌建一个租户**(一个 betting-saas 品牌 = 一个 ai-support 租户);
2. 把它「接入指引」页的三个参数 + 一次性密钥填进本站「系统配置 → AI 客服接入」;
3. **在 ai-support 那边把本站域名登进白名单** —— 漏了这一步的表现是悬浮球加载失败,
   而本侧不会有任何报错(这是本接入最容易漏的一步)。

### 两个容易踩的坑(都不报错)

- **`slug` 与 `tenantId` 是两个不同的值**:前者给 widget 加载用,后者写进身份凭条。
  填反的症状是「客服窗口打得开,但客服看不出玩家是谁」。
- **凭条一次性、5 分钟过期**:不许缓存复用。`/api/account/support-token` 因此是 POST 而非 GET
  —— GET 会被浏览器预取,预取一次就把凭条烧掉了。

### 关键落点

| 能力 | 谁提供 | 落点 |
|---|---|---|
| 玩家端客服悬浮球 + 聊天面板 | ai-support 的 `widget.js` | `src/components/aurora/SupportWidget.tsx` 注入,`src/app/layout.tsx` 决定要不要渲染 |
| 身份带入(客服认得出玩家) | 我方签一次性凭条 | `src/lib/supportIntegration.ts` + `POST /api/account/support-token` |
| 出站身份字段的白名单 | 我方 | `src/lib/supportAttrs.ts`(唯一构建口,ADR-38) |
| 业务数据接口(AI 答个人问题) | 我方 | `src/lib/supportDataApi.ts` + `/api/integrations/support/data`(口径钉在 `supportDataShape.ts`) |
| 登出时切断客服会话 | 我方 | `src/lib/playerLogout.ts`(三个退出入口共用) |

历史通信稿(口径怎么定下来的)在 `docs/archive/`(reply-to-ai-support-* 等,只作归因凭据)。
