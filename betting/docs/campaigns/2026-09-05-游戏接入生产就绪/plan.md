# 战役 · 游戏接入生产就绪(EliteHubz 资金闭环 + 对账 + 上线就绪 + 三方尾巴)

> 指挥官会话的活文档。战役期内持续更新,状态以本文台账为准。
> 吸收自 `docs/campaigns/draft-2026-09-05-游戏接入生产就绪.md`(已删,不留两份)。
> 上一战役 `docs/campaigns/2026-09-03-供应商接入面/plan.md` 的裁决 D-01…D-28 与教训 L-01…L-16 **直接继承**,本文新编号从 **D-29 / L-17** 起。
> 核心材料:PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md`(**草案,待 PO 审**)· 盘点 `docs/inventory/audit-2026-09-03-三方游戏.md`
> · 对方接入文档 v1.19.4(本机 `~/Documents/project/baowang/游戏对接/`,不在仓库里)。

## 0. 战役令

**战役名**:游戏接入生产就绪

**目标**:EliteHubz 从「能演示」变成「能收真钱」—— 对方任何一条会动钱的回调(退款族 / 无锚入账 / 重开局 / 刷新令牌)
我方都有确定的处置,玩家的钱不会因对方一条报文凭空多或少;每一天的注单有第二份账(对方 Bet Data)可比;
上线前的运营与合规材料在仓库里有落点。顺带把 cryptogame 与玩家侧的三方尾巴收干净。

**达成判据(收口关卡验收的考纲,逐条落到任务单第 4 节)**:草稿 §2 的八条,原文照抄进 PRD §4。

**范围**:块 A(EH 资金闭环)· 块 B(EH 对账与结算)· 块 C(上线就绪)· 块 D(尾巴)。**大档,全做**(PO 2026-09-05 拍板,Q1=A)。

**明确不做**(草稿 §4 照抄):预留额度(Reserve 族)· 批量回调五接口 · 体育类 Type 3 · 第二家聚合商选型 ·
租户级供应商开关 / 供应商级费率界面 · 三方逐注事件 · 视觉回归设施。
**本轮追加不做**(指挥官定,理由见 §7):Freespin API(第 3 章)· 转账钱包(第 4 章)—— 与无缝钱包是两套模式,我方不走。

**PRD 要求**:块 A+B+C 跨 schema / 服务 / 接口 / UI 且涉资金 → **PRD 审完才派实现单**;块 D 不需要 PRD。

**验收方式**:每张单执行会话自验(含浏览器实机);块 A 每张单必须有 `scripts/e2e-elitehubz.ts` 的**行为断言**,不许只有源码守卫;
收口另开干净会话走 `docs/review-protocol.md`;指挥官核实**对着提交**做(协议 §6,L-16)。

### 已拍板的决定(草稿 §7,照单全收,不重新裁)

| # | 决定 | 谁 / 何时 |
|---|---|---|
| P-1 | 测试环境用 MYR、按 1:1 当 USD;生产 USD。币种是配置项,账本内部一律 USD 分,同一条代码路径,**不改代码** | PO,8 月 |
| P-2 | 无前置下注的入账阈值:**单笔 500 USD / 日累计 2000 USD**,超阈 = 入账 + 冻结提现 + 告警 + 人工放行;**可配置** | PO,2026-09-05 |
| P-3 | 负余额阈值:**−100 USD**,负到即限玩;**可配置** | PO,2026-09-05 |
| P-4 | 悬单处置:**人工作废**(报表 + 运营核对注单后手动退),不做超时自动作废 | 指挥官推荐、PO 未反对 |
| P-5 | IP 白名单:不做「只记录」模式;留空 = 关闭,部署后看回调日志 `ip=` 再配 | 2026-09-05 |
| P-6 | 负余额只对 Refund / Adjust / Unsettle / Reopen 四条路径放开,其余路径保持防穿透;负余额期间下注一律拒 | 8 月,沿用 |
| P-7 | 入站时间窗维持 ±120 秒;出站发送前取时戳 + 量对方响应头偏差,超 5 秒告警 | 8 月,沿用 |
| P-8 | 重复回调:完全重复 → 502 + 余额快照;同号不同额 → 502 + 异常告警;他人撞号 → 拒(现有 `ELITEHUBZ_DUP_RETURNS_502` 两支,联调后收敛成一支) | 8 月,沿用 |
| P-9 | `IsTest=true` 生产拒 + 告警,测试放行(已实现) | 8 月,沿用 |
| P-10 | 四位小数:玩家整分、尾差进舍入差处理、原始金额串原样存流水 | 8 月,沿用 |
| P-11 | 归日:GMT+0 + 对方 `SettleDate`,做成配置 | 8 月,沿用 |
| P-12 | 阈值的**平台默认值**长在 `/platform/providers` 的 EliteHubz 卡上;**租户可覆盖**,覆盖入口在租户后台「限额」页(与 `gameLimits` 同一处) | PO 2026-09-05 拍板 Q2=C(**推翻**指挥官推荐的纯平台级) |

### 对齐结果(2026-09-05,PO 逐条拍板;问题原文与选项见 §2)

| # | 答案 | 落地 |
|---|---|---|
| Q1 | **A 大档** | 台账 T01–T17 全部生效 |
| Q2 | **C 平台默认 + 租户可覆盖**(推翻推荐) | PRD §3.9:EH 卡存默认值;`Tenant.config.providerLimits.elitehubz.*` 存覆盖值,入口在租户后台「限额」页;取值 = 租户覆盖 ?? 平台默认;T05 加 zod 与读方,T08 加租户入口 |
| Q3 | **A 24 小时** | `pendingRoundHours` 默认 24,平台级不覆盖(报表是平台侧的) |
| Q4 | **维持现状**(PO:「现在在开发,test1 也是本地测试租户,游戏上架没问题吧」→ 是,没问题) | 研发阶段演示环境等同测试环境(product-goals §7 第三步),222 款不动。**登记一条上线前重评**:真玩家租户上架 EH 之前,真钱链路必须先过 C1 的最小注对照 |
| Q5 | **A 只抽日汇总 + 日级勾对** | T14 范围按此;EH 月度只出只读累加视图 |
| Q6 | **A 单独开战役,排在块 B 收口后** | 不并入;对账页整页崩溃那条 PO 可另开小单 |
| Q7 | **A 换 `recon/transactions`** | T01 按此派出 |
| Q8 | **A 我方侧退全屏 + 弹充值** | T02 按此派出 |
| Q9 | **A 新增玩家级资金保护态** | PRD §3.3;T05/T08 |
| Q10 | **A 负即拒下注;≤ −100 才标记 + 告警 + 冻结** | PRD §3.3 |

## 1. 事实包重跑(草稿 §8,派单前逐条重跑 —— L-05)

| # | 草稿说 | 2026-09-05 重跑 | 结论 |
|---|---|---|---|
| 1 | 五动词整个拒收(906) | `grep -n "REJECTED_ACTIONS" "src/app/api/integrations/elitehubz/wallet/[action]/route.ts"` → 第 34 行 `new Set(['refund','refreshtoken','promowin','wallet','reopenround'])` | ✅ 不变 |
| 2 | EH 目录下无任何注单拉取/对账代码 | `ls src/integrations/elitehubz/` → `catalog.ts client.ts spec.ts wallet.ts`;`grep -rln elitehubz src/lib \| grep -iE "statement\|order\|reconc\|settle"` → 空(退出码 1) | ✅ 不变 |
| 3 | 本地真钱 `/start` 永远 500 是设计使然 | 只读诊断文档,未重跑(不打对方接口) | 照抄 |
| 4 | cg 结算层 **22 个导出** / 1379 行 | `grep -cE "^export (async )?function" src/lib/cryptogameSettlement.ts` → **27**;`wc -l` → 1379 | ⚠️ **导出数漂了**(草稿少数了 5 个);行数对 |
| 5 | `e2e-elitehubz` 覆盖下注→派彩→余额、同笔重投、停用不拦派彩;不含退款/负余额/无锚入账 | `grep -n "── [①-⑫]" scripts/e2e-elitehubz.ts` → ①五动词 ②同笔重投 ③他人撞号 ④单笔上限 ⑤停用后派彩仍到账 ⑧未实现动词 906 ⑥供应商开关关闭 ⑦验签/时戳/未配置;`grep -c "^test(" test/elitehubz.test.ts` → **36**(草稿写 28) | ✅ 场景对;**单测数漂了** |
| 6 | 8 月自解项落地情况 | `grep -rlc "IsTest\|DUP_RETURNS_502\|missingSince\|ELITEHUBZ_ALLOWED_IPS"` 于 EH 四个文件 → 四个都命中;`grep -rn -i "clock\|skew\|偏差" src/integrations/elitehubz \| wc -l` → **0**;双密钥 → **0**(草稿那条 `grep dual` 的 6 个命中全是 `residual`,不是双密钥) | ✅ 结论不变,但草稿的双密钥取证命令是**误命中**,本文已换 |
| 7 | 盘点 #6 未核 | `sed -n 199,208p src/lib/providerGames.ts` → `take: limit * 6` / `const key = t.roundRef ?? t.txRef` | ❌ **未修**,D4 成立 |
| 7b | #12 / #13 | `GameTile.tsx:73` 仍是 `'第三方 · 无缝钱包'`;`launch/[code]/page.tsx:51` 埋点在 `launchProviderGame` 之前 | ❌ 未修,D3 成立 |
| 8 | 生产库关键数 | **未重跑**(不碰 `betting`;数字只用于排优先级,不进派单) | 照抄 |
| 9 | 对方零书面答复 | `ls docs/prd/correspondence/ \| grep -i elitehubz` 只有去函 | ✅ 不变 |

**重跑时多查出来的事实(草稿没写,派单要用)**:
- **玩家级「冻结提现」机制今天不存在**:`grep -rn -i "withdrawFrozen\|freezeWithdraw\|withdrawalHold\|canWithdraw" src/lib/*.ts prisma/schema.prisma` → 空。
  现有的只有整户 `UserStatus.SUSPENDED`、单笔提现 `metadata.riskReview`(`risk.ts:208 markWithdrawalForReview`)、`paymentLockedUntil`(PIN 锁)。A2/A3 要的「冻结提现 + 限玩 + 自动解除」必须新造一个玩家级状态(问题 Q9)。
- **`ProviderIntegration` 没有 `tenantId`**(`prisma/schema.prisma:1483-1502`),配置整包在 `config Json`,字段表在 `providerIntegrationSpec.ts:143` `PROVIDER_FIELDS.elitehubz`。阈值放这里 = 平台级,结构上零改动;租户级要新表。
- **`ProviderGame` 没有币种字段**,只有 `vendorCode/vendorName`;币种在对方 **厂商清单接口** `GET /api/sm/services/allproviders?SiteCode=`(文档 §1.3)的 `SupportedCurrencies`,我方目录同步**没有调它**(`grep -n allproviders src/integrations/elitehubz/*.ts` → 空)。C1 要加一次拉取 + 一个落点。
- **对方文档里「取消整局」= 退下注 + 收回派彩**(§2.7 Cancel round:Amount=0 由我方算;§2.12 示例 `/refund cancelRound (+10−50)`),不是只退本金。这就是负余额的来源。
- **Win 的 Type 3 = Resettle**(`RefundPreviousWin` 决定先收回上一笔 win),我方现在按「win≠2 一律拒」处理(`providerUnsupportedSpec.ts:71`);它与 Unsettle/Reopen 同属重结算流,**并进 A1**。
- **Bet Data 接口有文档**:`POST {Platform API URL}/api/rp/reports/{siteCode}/betdata`,按 `StartDate/EndDate` + `PageNo/PageSize(5000)` 翻页,返回「局 + 交易」两层,局带 `Status(Ongoing/Complete/Cancel)`、`SettleDate`、`Bet/Win/JackpotWin/Gift`。B1 不用等对方答复即可按此实现;问题 27(历史是否冻结)仍未答,归档策略按「拉到即冻结」做。
- **刷新令牌只收 `PlayerCode + ProviderCode`,返 `SessionToken + Balance`**(§2.9)—— A5 不需要新的会话模型,签一枚新的 `ProviderGameToken` 即可。
- **`/wallet` 的 Debit(Type 15)有 301 余额不足码**(§2.11 错误码表)—— 所以无锚通道只有 **Credit 一侧**受阈值闸,Debit 走普通防穿透。
- **D1 根因线索已在代码注释里**:`src/lib/cryptogameOrders.ts:66-85` 勘误写明 `recon/orders` **只支持按 `gameCode + roundId` 查**,而 `pullTheirOrders` 仍按日期窗打它(`/provider/recon/orders` + `{from,to,cursor,limit}`,不带 gameCode)——「未知游戏码: null」正是对方对缺 gameCode 的回应。改造(任务 #462)一直卡在「对方是否在 `recon/transactions` 也返回 betType/betValue」。
- **三方启动页头部已有充值按钮**:`launch/[code]/page.tsx:114` `right={<GameWallet …/>}`,`GameWallet.tsx:65` `openWallet('deposit')`,自 `d63644c`(2026-07-30)起。D2 的「零入口」在**画面内 / 全屏态**,不在页面级(问题 Q8)。
- **分析事件类型是注册表 + `docFacts` 数着的**(`docFacts.ts:132-134`):D3 加「启动失败」事件会改事件类型总数,文档里凡写了那个数的都要同批改。

## 2. 待 PO 对齐的问题清单(选择题,每题带推荐;答完才定稿 plan 与 PRD)

> Q1–Q6 是草稿 §10 的六项;Q7–Q10 是重跑事实包时冒出来的、影响真金或范围的,按 CLAUDE.md 第 0 步「必须问」。**逐个回一个字母即可。**

| # | 问题 | 选项 | 推荐 + 理由 |
|---|---|---|---|
| **Q1** | 档位 | **A 大档** = A+B+C+D · B 中档 = A+C+D(B 等 Bet Data 细节)· C 小档 = A+D | **A**。B1/B2 是盘点附录里明写的「资损口」,没有第二份账,对方漏发派彩 / 多发扣款我方一条都看不见;而 Bet Data 接口文档**已经有**(§1 重跑事实),中档的前提「等细节」已不成立。B3 的深度另按 Q5 收窄 |
| **Q2** | P-12 阈值归属 | **A 平台级**(EH 卡上,`ProviderIntegration.config`)· B 租户级(新表 + 租户后台入口)· C 平台默认 + 租户可覆盖 | **A**。①结构上 `ProviderIntegration` 无 tenantId,零改动;②阈值防的是**对方报文**,不是租户运营策略;③B/C 要两处配置面,「两个入口各配一半」比一个入口更糟(纪律:配置项长在它所属的对象上)。将来真有租户差异再加覆盖 |
| **Q3** | 悬单 N 小时 | **A 24 小时** · B 12 小时 · C 48 小时 | **A**。对方问题 15c(退款时间上限)未答;24 小时与 cryptogame 日单节奏一致,报表按日看正好一屏。做成配置项 `pendingRoundHours`,默认 24 |
| **Q4** | test1 那 222 款在真钱链路走通前 | **A 关 EH 平台连接开关**(玩家端整家遮罩,222 行上架数据不动,通了再开)· B 下架 222 款(动数据,恢复要重新上架)· C 保持现状(有试玩标识) | **A**。现在两条通道都不该见玩家:试玩通道玩家以为真玩(已有标识但仍是演示范围),真钱通道启动必 500。A 一键可逆、由 PO 自己在 `/platform/providers` 点,不占任务 |
| **Q5** | B3 通用层抽取深度 | **A 只抽日汇总 + 日级逐笔勾对**(月度/分摊/争议沿用 cg 现有,EH 月度先只出「日汇总累加」只读视图)· B 连月度/分摊/争议一起抽 | **A**。月度那套依赖对方**月单接口**,EH 有没有月单未知(问题 29 未答),抽了没有输入;日级两家形状一致(表 `ProviderDailyStatement` 已有 `provider` 列)。B 是 L 档且大半空转 |
| **Q6** | 「对账板块盘点」(roadmap 审计 backlog 第 6 条)并不并进来 | **A 单独开战役,排在本战役块 B 收口之后** · B 并进本战役 | **A**。本战役已经 A/B/C/D 四块、十几张单;对账盘点横跨资金侧(充值/归集/出款)与游戏侧,是「盘点」节奏不是「实现」节奏;而本战役 B2 的勾对口径是它的输入,先出后盘。roadmap 里那条「对账页整页崩溃(🔴,`4f1ba1d` 起)」不依赖本战役,PO 可另开小单先修 |
| **Q7** | D1 修法(cryptogame 拉单) | **A 换到对方确认的日常全量接口 `recon/transactions`**(缺 betType/betValue 时落 null 并计入降级计数,不等对方答复)· B 按我方当天局号逐局打 `recon/orders`(不依赖对方,但**原理上查不到「对方有我方没有」的孤儿单**,且一局一次请求)· C 只修红灯文案、等对方答复 | **A**。这条任务的目的是「第二份账」,B 从原理上做不到;C 让红灯继续红。对方 r16 已确认 `transactions` 是日常全量接口 |
| **Q8** | D2「三方游戏内余额不足」的形态 | **A 我方侧**:钱包 deduct 回 301 时落一条短时信号,启动页的 `GameWallet` 轮询到即**退出全屏 + 弹充值弹窗**(两家一次覆盖,不依赖对方)· B 等对方 launch 参数(cg 已提未答,EH 文档无此参数)· C 关掉这条 —— 头部按钮(2026-07-30 起就在)即入口,roadmap 那行按「已有入口」移出 | **A**。缺口在画面内与全屏态,头部按钮在全屏下看不见;A 的信号来源正是被拒的那笔 deduct,不用猜 |
| **Q9** | A2/A3 的「冻结提现 + 限玩 + 自动解除」用什么机制(今天不存在,见 §1) | **A 新增玩家级「资金保护态」**(`User.fundsHoldReason/At/By`;提现入口与三家钱包 deduct 各读一次;负余额抵平自动解除,无锚超阈由后台用户详情人工解除)· B 复用 `SUSPENDED`(整户封,含登录后一切动作,过重;且不能自动解除)· C 复用单笔提现 `riskReview`(只对已提交的单有效,玩家仍能提交,且限不了玩) | **A**。B 会把「对方一笔大额 PromoWin」变成玩家整个账号被封;C 管不到下注。A 是 P-2/P-3 两条都能落的唯一形状 |
| **Q10** | P-3「−100 负到即限玩」的口径 | **A** 负余额本身 = 拒下注(P-6 已定,账本防穿透天然保证)+ 充值自动抵扣;**≤ −100 才**打风控标记 + 告警 + 冻结提现(抵平自动解除) · B 任何负余额都打标记 + 告警 | **A**。B 会让每一笔正常的「取消整局」(退本金收派彩,常态会负几块钱)都响一次告警,一页里永远有一行黄的,整页就没人看了 |

**不问、我自己定了的**:见 §7。

## 3. 任务拆解台账(2026-09-05 定稿:Q1=A 大档、Q5=A)

> 状态:`未派` / `已派` / `进行中` / `待验` / `完成` / `移交` / `砍掉`。「可并行」按**文件触碰面不相交**判。
> 块 D 四张 + 块 C 两张文档单(`task-16` / `task-17`)已于 2026-09-05 派出(任务卡片);块 A/B 的实现单**下一轮写**(PRD 已随 Q1–Q10 定稿)。

| # | 块 | 任务 | 交付物 | 文件触碰面 | 依赖 | 状态 |
|---|---|---|---|---|---|---|
| T01 | D1 | ✅ **完成 · 已核** `0791be3`(已在 master)· `cryptogame-order-pull` 红灯根因 + 换接口(Q7) | 改 `src/lib/cryptogameOrders.ts`;`cronDegraded.ts` 那条判据补「缺押注字段」降级;单测 | `src/lib/cryptogameOrders.ts` · `src/lib/cronDegraded.ts` · `test/` | Q7 | **已派**(2026-09-05,`task-01`) |
| T02 | D2 | ✅ **完成 · 已核** `6fbf685`(**分支 `claude/task-02-low-balance`,未合**)· 三方游戏内余额不足 → 退全屏 + 弹充值(Q8=A) | `src/lib/lowBalanceSignal.ts`(纯层 + 读写)· 三家钱包 deduct 拒 301/余额不足处落信号 · `GameWallet.tsx` 轮询消费 · `test/inGameTopup.test.ts` 加第三处 | `src/components/games/GameWallet.tsx` · `src/integrations/{elitehubz,cryptogame}/wallet.ts`(各一行)· `src/app/api/wallet/**`(可能) | Q8 | **已派**(2026-09-05,`task-02`) |
| T03 | D3 | ✅ **完成 · 已核** `c6be284`(已在 master)· 玩家卡副标题改厂牌名(#12)+ 打开埋点挪到启动成功后、失败另发事件(#13) | `GameTile.tsx` · `launch/[code]/page.tsx` · `analyticsEvents.ts`/`analyticsSpec.ts` 加 `game.launch_failed` · 文档里事件类型数同批改 | `src/components/lobby/GameTile.tsx` · `src/app/games/launch/[code]/page.tsx` · `src/lib/analytics*.ts` · docs 事件数 | — | **已派**(2026-09-05,`task-03`) |
| T04 | D4 | ✅ **完成 · 已核** `8010274`(已在 master)· 后台「游戏记录」三方流水分组键含 provider+userId+gameCode(#6) | `providerGames.ts:listProviderRounds` 分组键 · 守卫 | `src/lib/providerGames.ts` · `test/` | — | **已派**(2026-09-05,`task-04`) |
| T05 | A0 | ✅ **完成 · 已核** `323ee77` · schema + 纯层:退款族判定表、无锚阈值判定、资金保护态判定(无 IO) | `prisma/schema.prisma`(User 三列 · ProviderIntegration 无改)· `Tenant.config.providerLimits` 覆盖键进 `api/admin/tenant` PUT 的 zod + 读方 `effectiveProviderLimits`(租户覆盖 ?? 平台默认,Q2=C)· `src/lib/ehRefundSpec.ts` · `src/lib/fundsHoldSpec.ts` · `src/lib/unanchoredCreditSpec.ts` · 单测 | `prisma/` · `src/lib/*Spec.ts`(新)· `test/` | PRD 批 | 未派 |
| T06 | A1 | ✅ **完成 · 已核** `1b22637` · `/refund` 五子类型(Cancel round / Cancel round txn / Unsettle / Adjust;Release reserve 明拒)+ Win Type 3 Resettle;合计不超未退回部分;负余额只对这四条放开;走 `reverseRoundEffects` | `src/integrations/elitehubz/wallet.ts` · 路由从 `REJECTED_ACTIONS` 摘 `refund` · E2E 正反两向 | `src/integrations/elitehubz/wallet.ts` · `route.ts` · `scripts/e2e-elitehubz.ts` | T05 | 未派 |
| T07 | A2 | ✅ **完成 · 已核** `82d5c33` · `/wallet` Credit/Debit + `/promowin`(正负):Credit 侧过阈值闸 → 入账 + 资金保护态 + 风控标记 + 告警;`Reason/PromotionEvent*` 原样存 | `wallet.ts` 新两动词 · `route.ts` 摘两动词 · E2E | 同 T06 文件(**与 T06 串行**) | T05 · T06 | 未派 |
| T08 | A3 | ✅ **完成 · 已核** `51b4c67` · 负余额限玩:三家钱包 deduct + 提现入口读资金保护态;≤ 阈值(租户覆盖 ?? 平台默认)打标记 + 告警;充值入账后抵平自动解除;后台用户详情「解除」按钮;租户后台「限额」页加三个覆盖字段(Q2=C) | `src/lib/fundsHold.ts`(IO)· `withdrawals.ts` 一处 · 三家 `wallet.ts` 各一处 · `deposits.ts` 入账后钩子 · 后台用户抽屉 | `src/lib/fundsHold.ts`(新)· `src/lib/withdrawals.ts` · `src/lib/deposits.ts` · `src/integrations/*/wallet.ts` · `src/app/admin/users/**` | T05 | 未派 |
| T09 | A4 | ✅ **完成 · 已核** `81d3810` · 悬单报表 + 人工作废(平台后台;作废走 T06 的冲正路径) | `src/lib/pendingRounds.ts` · `/platform/provider-settlement` 加页签或独立页 · 接口 · 权限 | `src/lib/pendingRounds.ts`(新)· `src/app/platform/**` · `src/app/api/admin/**` | T06 | 未派 |
| T10 | A5 | ✅ **完成 · 已核** `be6ea9f` · `/refreshtoken` + 令牌有效期跟随玩家会话;出站时钟偏差量测 + 告警(P-7);双密钥(任一验过即通过) | `wallet.ts`/`route.ts` · `client.ts` · `spec.ts` 验签 · `PROVIDER_FIELDS.elitehubz` 加第二密钥 | `src/integrations/elitehubz/{client,spec,wallet}.ts` · `route.ts` · `providerIntegrationSpec.ts` | T07 后(同文件串行) | 未派 |
| T11 | A6 | ✅ **完成 · 已核** `99a76a4`(+ 文档 `1f96df4` / 清单 `f7e72fd`)· 异常场景模拟器扩进 `e2e-elitehubz`:超时重试 / 部分退款 / 余额不足 / 反结算 / 重开局 / 0 元 Win / `/complete` 双发 | `scripts/e2e-elitehubz.ts` ⑨–⑮ | `scripts/e2e-elitehubz.ts` | T06–T10 | 未派 |
| T12 | B1 | ✅ **完成 · 已核** `0fc66b5` · 每日 Bet Data 拉取落 `ProviderBetOrder`(provider=elitehubz)+ 冻结归档 + 保留期;调度器一条任务 + 降级判据 + 跨租户登记 | `src/integrations/elitehubz/betdata.ts` · `src/lib/elitehubzOrders.ts` · `scheduler.ts` · `cronDegraded.ts` · `crossTenantSweeps.ts` | 以上文件 | PRD 批 | 未派 |
| T13 | B2 | ✅ **完成 · 已核** `00b222f` · 逐笔勾对 + 孤儿单核对(对方有我方没有 / 我方有对方没有),结果进 `ProviderDailyStatement(provider=elitehubz)` | `src/lib/providerReconcile.ts`(通用)· E2E(mock 对方 Bet Data) | `src/lib/providerReconcile.ts`(新)· `scripts/e2e-elitehubz-reconcile.ts`(新) | T12 | 未派 |
| T14 | B3 | ✅ **完成 · 已核** `726ddb1` · 日汇总通用层:从 `cryptogameSettlement.ts` 抽 `settleDateOf/bucketDayRows/aggregateDay` 的供应商无关部分;EH 复用;`/platform/provider-settlement` 加供应商切换;分成率作配置 | `src/lib/providerSettlementCore.ts`(新)· `cryptogameSettlement.ts` 改成薄壳 · 结算页 + 接口 | `src/lib/cryptogameSettlement.ts` · `src/lib/providerSettlementCore.ts` · `src/app/platform/provider-settlement/**` · `src/app/api/admin/provider-settlement/**` | T13 · Q5 | 未派 |
| T15 | C1 | ✅ **完成 · 已核** `ccea797` · 上架闸按币种:同步时拉 `allproviders` 存 `SupportedCurrencies`;上架接口与页面只放币种含本站 `currency` 的厂牌;生产开通最小注对照记录模板 | `prisma/schema.prisma`(新表 `ProviderVendor` 或 `ProviderGame.vendorCurrencies`)· `catalog.ts` · 上架接口 · 上架页 | `prisma/` · `src/integrations/elitehubz/catalog.ts` · `src/app/api/admin/games/**` · `src/app/admin/games/**` | PRD 批(与 T05 的 schema 改动**串行**) | 未派 |
| T16 | C2 | 白名单切换流程进交接文档 + 出站/入站 IP 变更告警 | `docs/handover-deployment.md` §3 · `opsAlert` 一条 · 服务状况页一行 | `docs/handover-deployment.md` · `src/lib/opsAlert.ts` · 服务状况页 | — | ✅ **完成 · 已核** `57602ba`(已在 master)|
| T17 | C3+C4 | ✅ **完成 · 已核** `fe722dc`(**分支 `task-17-eh-materials`,未合;同内容还留在主树工作区**)· `docs/integrations.md` 加 EH 一节(证书清单 / 地域限制 / 分成 / 结算周期 / 汇率口径,缺的明写缺)+ QAT 自建清单;`product-architecture.md` §H 那句「根因指向对方未登记 Callback URL」勘误(已被 2026-09-05 诊断推翻) | `docs/integrations.md` · `docs/prd/notes/2026-09-05-elitehubz-qat-checklist.md` · `product-architecture.md` | docs | — | **已派**(2026-09-05,`task-17`) |

### 波 6 的排他(2026-09-06)—— 战役最后一波实现单

| 单 | 关键文件 | 交集 |
|---|---|---|
| **T09**(已派) | 结算页与接口 · `pendingRoundsSpec.ts`(新)· `permissions.ts` | 空(T14 已腾出结算页) |
| **T10**(已派) | `elitehubz/{wallet,client,spec}.ts` · `route.ts` · 服务状况页一行 | 空(T22 已腾出钱包) |
| T11(块 A 的 E2E 收口) | `scripts/e2e-elitehubz.ts` | **等 T09 与 T10 都合入**(两张都会往这个脚本加场景) |

**这两张合入后,战役只剩 T11 + 收口。**

### 波 5 的排他(2026-09-06)

| 单 | 关键文件 | 交集 |
|---|---|---|
| **T22**(已派,新 · D-42) | `elitehubz/wallet.ts` 一处 · `fundsHold.ts` · `risk.ts` | 空 |
| **T14**(已派) | `cryptogameSettlement.ts` · `providerSettlementCore.ts`(新)· 结算页与接口 | 空 |
| T10(刷新令牌) | `elitehubz/wallet.ts` | **等 T22** |
| T09(悬单) | 结算页 | **等 T14** |
| T11(块 A 的 E2E 收口) | `e2e-elitehubz.ts` | 等 T10 |

**剩余任务只有 4 张**(T09 · T10 · T11 · 收口),战役进入尾段。

### 波 4 的排他(2026-09-06)

| 单 | 关键文件 | 交集 |
|---|---|---|
| **T08**(已派) | 两家 `wallet.ts` · `withdrawals.ts` · `deposits.ts` · 后台用户页 · 玩家账户页 | 空 |
| **T21**(已派,新 · D-39) | `providerTxnNet.ts` 一行 + 断言 | 空 |
| **T14**(未派,随时可派) | `cryptogameSettlement.ts` · `providerSettlementCore.ts`(新)· 结算页 | 与上两张空交集;**与 T09 互斥**(同一页) |
| T09 · T10 · T11 | 结算页 / `elitehubz/wallet.ts` / `e2e-elitehubz.ts` | 等 T14、T08 |

### 波 3 的排他(2026-09-06,逐文件求交集)

| 单 | 关键文件 | 交集 |
|---|---|---|
| **T07**(已派) | `elitehubz/wallet.ts` · `route.ts` · `e2e-elitehubz.ts` | 与另两张空交集 |
| **T15**(已派) | `prisma/schema.prisma` · `catalog.ts` · 上架页与接口 | 独占 schema |
| **T20**(已派,新) | `cashback.ts` · `promoSubscribers.ts` · 返佣重算处 | **明确不碰 `prisma/`**(schema 注释归 T15),故与 T15 无交 |
| T08 · T10 | `elitehubz/wallet.ts` | **等 T07** |
| T09 · T14 | `/platform/provider-settlement` 同一页 | **两者互斥**,T14 先(D-38 的「陈年未对上」在它里面) |
| T11 | `scripts/e2e-elitehubz.ts` | 等 T07 / T10 收完 |

### 波 2 的排他(2026-09-06,按 L-21 的新判据:逐文件求交集,不看「动哪几层」)

| 单 | 触碰的关键文件 | 与谁相交 |
|---|---|---|
| **T06**(已派) | `elitehubz/wallet.ts` · `route.ts` · `e2e-elitehubz.ts` | **与 T08 相交**(同一个 `wallet.ts`)→ **T08 不同时派,等 T06 合入** |
| **T13**(已派) | `providerReconcile.ts`(新)· `cronDegraded.ts` · 新 E2E | 与 T06 空交集 → 可并行 |
| **T19**(已派) | `docs/CHANGELOG.md` 一个文件 | 与两者空交集 → 可并行(但三张单收尾时都要写 CHANGELOG,**谁先写完谁提交**,后到的按规矩退回收口单) |
| T07 · T09 · T10 | 都碰 `elitehubz/wallet.ts` | 全部**等 T06** |
| T08 | 三家 `wallet.ts` + `withdrawals.ts` + `deposits.ts` + 后台页 | **等 T06** |
| T14 | `cryptogameSettlement.ts` + 结算页 | **等 T13** |
| T15 | `prisma/schema.prisma` | schema 此刻无人占,可随时派 |

⚠️ **CHANGELOG 是本战役唯一的常态交叉点**:每张单都要写它。目前靠「开工前查、在途就退回收口单」兜着,已经因此欠过三条(见 §11)。**不再增加新机制**(研发阶段不预造设施),但指挥官排波时要意识到:同时派 N 张单 = 大概率欠 N−1 条 CHANGELOG。

### 并行度

- **块 D 四张互不相交**,可同时派;它们与块 A/B/C 也不相交(T02 碰三家 `wallet.ts` 各一行,与 T06/T07/T08 同文件 —— **T02 必须在 T06 之前合入**,否则串行)。
- 块 A 内:T06 → T07 → T10 串行(同一个 `wallet.ts`);T08、T09 与它们并行(T09 依赖 T06 的冲正函数签名,可先按接口约定写)。
- T05 与 T15 都动 `prisma/schema.prisma`,**串行**,并遵守「`db push` 前 `git diff HEAD -- prisma/schema.prisma` 为空」。
- 块 B 三张串行(T12 → T13 → T14);T12 与块 A 不相交,可与 T06 同时派。
- T16 / T17 随时可派。

## 4. 裁决台账(从 D-29 起;D-01…D-28 见上一战役)

| # | 问题 | 结论 | 理由(附取证) | 落地位置 | 谁执行 |
|---|---|---|---|---|---|
| **D-29** | T17 报:PRD §4 的 C3 验收条款写「`product-architecture.md` §H **不再含**『未登记 Callback URL』」,而派单要求旧说法**保留在勘误句里**。两条打架,按哪个? | **按派单。PRD 那条措辞是我写错的,已勘误。** | 纪律 ②ʸ:勘误必须留痕,删干净的话下一个人只看到新说法、不知道旧的错在哪、为什么改;而守卫按行滤「勘误」正是为这个设计的。取证:`grep -n "未登记.*Callback" docs/product-architecture.md` → 第 423 行整行含「**2026-09-05 勘误**」,旧说法在勘误句内;`test/preLaunchFixes2.test.ts` 的 `noErrata` 会滤掉该行。**验收以派单第 4 节为准。** | PRD §4 C3 加一句勘误(指挥官已改) | 指挥官 |
| **D-30** | T01 报:`src/lib/providerIntegrationSpec.ts:399` 的 `why` 文案还写着「ingestYesterday 调 **recon/orders**」,而 T01 已把它换成 `recon/transactions`。不在 T01 触碰面,归谁? | **归 T16 顺手改**(它本来就要动出站分类那一片),不单开单。 | 取证:`sed -n 399p src/lib/providerIntegrationSpec.ts` → `why: 'ingestYesterday 调 recon/orders 拉**昨天**已成局的注单明细…'`,而 `grep -n "cgReconPost(" src/lib/cryptogameOrders.ts` 现在打的是 `/provider/recon/transactions`。它是**出站分类表的说明文字**,不是判据,不影响行为;但「删一个机制要 grep 它在文案里的名字」同一条 —— 留着会误导下一个查出站的人 | `src/lib/providerIntegrationSpec.ts:399` | T16 执行会话(派单已补) |
| **D-50** | T11 报:派单要求「作废后拒派彩」的同时「继续计数」,但**拒绝就不落流水行,而那张计数表数的正是落库的行** —— 两者不可兼得。它把信号改成了风控标记 + 运营通知。接受吗? | **接受,而且这比原方案对。派单要求了一件结构上做不到的事,是我写错了。** | 拒绝一笔入账**本来就不该落流水行**(那张表与账本同源,为被拒的请求造一行会污染它);要两者兼得只能新造一个交易类型,而那会动净额登记表的六个消费方 —— 正是我在同一张派单里划出的不碰范围。**我把两个互斥的要求写进了同一节。**<br>它的替代更贴事实:**一次被拒的双付企图是「现在就得有人看」的事件,不是「每天过一遍」的清单项**;而那张表仍然有用 —— 作废之后**真的落了行**的动作(退款、调整)照旧进表。 | 已在 `99a76a4` 内 | — |
| **D-51** | T11 报:`ehComplete` 的 0 元完结锚行**留着了**(派单 ② 要求它也不写行),因为那一行正是判据 ③ 要断言「挡得住重投」的**那个锚**,删了 ③ 当场失效。 | **接受。派单 ②③ 两条互相打架,是我没想清楚。** | 缺陷本体在 `ehWin`(0 元凭证 + 两条 0 元 posting + 一行 0 元 WIN),那里已经跳过了;`ehComplete` 的那一行**不是派彩记录,是完结锚** —— 它承担的是幂等,删了就等于把重复完结的闸拆了。**同一个「0 元」在两个函数里是两种东西**,我按字面统一要求「都不写行」是错的。 | 已在 `99a76a4` 内 | — |
| **D-46** | 🔴 T09 报:PRD §3.4 的「作废之后对方又发派彩 → **拒** + 计数」只做了计数,**没做拒** —— 它要动 `wallet.ts`,而 T09 的硬约束是不碰那个文件(T10 当时在里面)。 | **必须做,不接受现状。并进 `task-11`**(T09/T10 都已收工,`wallet.ts` 现在空着)。 | **这是一条双付路径**:运营作废一局 = 把本金退还玩家;对方随后补发的派彩若照常入账,玩家**两头都拿**。今天只靠运营盯那张「作废之后对方又动了这一局」的表兜着 —— **人不看就是钱出去了**。<br>T09 的处理是对的(不越界改别人正在动的文件,把缺口显式抛出并**刻意不写守卫** —— 写了就成了「看起来做过了」)。取证:`grep -n "voidedThenTouched" src/lib/pendingRounds.ts` → 只有计数视图,`elitehubz/wallet.ts` 里无已作废锚的判定。 | `task-11` | T11 |
| **D-47** | T10 问:本单超出派单第 5 节触碰面五处(`betdata.ts` · `providerGames.ts` · 新建 `providerTokenSpec.ts` · 新建 `elitehubzClockSkew{,Spec}.ts` · `providerUnsupportedSpec.ts`),接受吗? | **五处全部接受。** | 逐处核过,**每一处都是派单第 2/3 节明写的范围在文件层面的必然落点**:`betdata.ts` 是「拉注单」那条出站(§2 点名三条出站中的一条)· 两个 `elitehubzClockSkew*` 是 §3 交付物明列的「时钟偏差量测 + 告警」· `providerTokenSpec.ts` 是把票期算法搬出 `server-only` 文件(**不搬的话写了测试也跑不起来**,这是本项目既有纪律 ②ᶜ)· `providerUnsupportedSpec.ts` 的 `shape` 说明必须跟着改,**既有守卫钉着**。<br>**是我的第 5 节写得不够全** —— 我按「主战场文件」列,而没把「范围必然牵到的纯层与登记表」算进去。 | — | — |
| **D-48** | T10 问:时钟偏差量测只挂在两条日频出站上,**60 秒一次的在线拨测那条没挂**(它按派单 §2 的三条做,没自行扩范围)。要不要加? | **加,并进 `task-11`。** | T10 自己的分析是对的:目录同步每日一次、拉注单每日一次、启动看玩家 —— **可能一天才量到一次**。而拨测每 60 秒一次,是天然最好的采样点。<br>更关键的是**这个功能存在的理由**:时钟差超窗的表现是「对方全部回调失败」,而对方的错误信息**恒为空**,与密钥配错、站点码配错完全同形 —— 排查会一路查错方向。**一天才量一次的告警,救不了正在发生的那次故障。**<br>成本是在既有调用点加一行(那条拨测本来就每分钟打对方一次)。<br>**T10 没自行加是对的**(不扩范围,显式抛出),这条是我该裁的。 | `task-11` | T11 |
| **D-49** | 文档被别的会话 `git add -A` 卷走,**第五次**(这次方向相反:T10 的四份文档进了 T09 的提交)。协议 §6 说同形第二次就该升级成机器判据 —— 我上次说找不到便宜的判据,这次要给个结论。 | **永久接受,不再升级,不再重复登记。但加一条零成本的缓解。** | **五次的损失合计为零**:内容每次都完整落在 master 里,错的只有 `git blame` 的归属。<br>**能真正防住它的机器判据都不便宜**:要么让钩子知道「本会话该碰哪些路径」(得约定每次提交带上派单路径 + 钩子解析派单第 5 节),要么让钩子识别「这个文件是别人改的」(git 里没有这个信息)。**造设施的成本远超损害** —— 而本项目为「预造设施」付过一次大代价。<br>**零成本缓解(本轮起写进派单)**:**文档改完就先提交,别等验收跑完**。五次的共同前提都是「文档在工作区躺了几小时,期间别人收工了」;先提交把那个窗口从几小时压到几分钟。 | 本轮起写进派单第 6 节 | 指挥官 |
| **D-43** | T22 报:我在 `task-22` 里写「全仓真正用 `allowNegative` 的只有一处」是**错的**,实际有四处、三处打在玩家现金账户上。它按派单要求先复核才发现。这是不是要追认? | **追认它的处置(三条全接),并记我的错。** T22 做对了。 | **指挥官复核**:`grep -rn "allowNegative: true\|allowNegative," src/ --include='*.ts'` → 四处:`elitehubz/wallet.ts:847`(退款族,我点名的)· **`deposits.ts:965`(充值冲正/退单 —— 我漏了)** · **`lottery.ts:765`(六合彩整期冲正 —— 我漏了)** · `referrals.ts:84`(打在**待结算佣金**账户、不是玩家现金,T22 正确排除)。<br>充值冲正那条的代码注释自己就写着「May push the player negative … (= the debt owed)」。**只接我点名那一条的话,一次拒付、一期冲正造成的欠款照样零信号,而三方那条好好的 —— 谁也不会发现少了三分之二。** | 已在 `c7e7136` 内 | — |
| **D-44** | T22 问:已被「凭空发钱」冻着的玩家再欠款,要不要**另出**一条欠款信号?(现在不出) | **不出,维持现状;明写接受,不排期。** | 取严那一档已经把人冻着了,钱一分也走不掉 —— **缺的只是「人工放行之后那笔欠款没有标记」这一个窄缝**,而且要走完「先被凭空发钱冻住 → 后又欠款 → 再被人工放行」这条特定顺序才现形。<br>补它要先答两个产品问题(同一个人在风控页出现两行算不算噪音 · 重复欠款开不开去重窗),而**我方至今零真实流水**,没有任何数据支撑这两个答案。现在定就是拍脑袋。<br>**触发条件写明**:第一次真出现「人工放行了一个还欠着款的玩家」时回来复议。已在 T22 的 CHANGELOG 里。 | CHANGELOG 未做项 | 不做 |
| **D-45** | T22 报:它的五份文档改动被 T14 的提交 `726ddb1` 卷走(`git add -A` 形态)。要不要重整归属? | **不重整。内容完好,不改写历史。** | ① 五份文档的**内容逐字在 master 里**,只是挂在别人名下 —— 损失是 `git blame` 指错人,不是工作丢失;② `c7e7136` 已经是 `726ddb1` 的**子提交**,重整要连着改两个提交,而这棵树上同时有几十个会话在跑,任何一次历史改写都可能让别人的工作对不上;③ 改写别的会话的提交**超出指挥官权限**(写入面只有 `docs/campaigns/` 与 `docs/prd/`)。<br>**代价明写**:以后按提交追「这段文档是哪一单写的」会指到 T14。本条台账就是那个更正记录。 | 本行即记录 | 不做 |
| **D-42** | T08 报:PRD §3.3 的 `negative_balance` 那一档**没有任何写方** —— 判定层与解除路径都在,但生产上永远进不去。要不要补、排哪一波? | **补,但范围收窄:它缺的是「信号」,不是「闸」。成单 `task-22`,本波派出。** | **指挥官核实过这一档的实际效力,结论与直觉相反**:<br>· **下注**:`src/lib/ledger.ts:182` 的不变量是「借记不得使余额转负」—— 玩家已经在 −50,再下任何一注都是让余额更负的借记,**已经被账本挡死**,不需要保护态;<br>· **提现**:余额为负时本就无款可提,同样走不通;<br>· **可见性**:`ledgerAudit` 第 ③ 条已经在列玩家负余额(注释原文「不是异常,只是要可见」)。<br>所以这一档**真正缺的只有三样**:风控标记 · 告警 · 后台列表那个角标 —— 即「有人欠着平台的钱,该有人去追」这个**信号**。<br>**但必须补**:P-3 是 PO 明确拍过的(「−100,负到即限玩,可配」),PRD 也写了;不补的话 PRD 描述了一个不存在的东西,而后台、玩家页、E2E 看起来全是好的 —— **正是 T08 这一单开头要消灭的那种形态**。<br>**写方位置**:余额转负只可能来自带 `allowNegative` 的那几笔,而全仓只有一处真正使用(`src/integrations/elitehubz/wallet.ts:834` 的 `plan.allowNegative`)—— 所以是**一个调用点**,不是散落各处。 | `task-22` | T22 执行会话 |
| **D-39**(✅ 已修:`task-21` → `2db20f2`,指挥官已核)| 🔴 **核实中查出的跨单资金口径错误**:`ADJUST`(对方直接扣钱)**没有计进玩家净额**,而它的理由已经过期。 | **是错的,必须修。成单 `task-21`。** `ADJUST` 应当按「派彩侧、负号」计入。 | T20(`2c737eb`)在登记表里写:`{ type: 'ADJUST', bucket: 'none', sign: 0n, why: '方向存不进行里(金额恒为正),故不进净额口径' }`。**那句话在 T20 落地时是对的,在 T07(`82d5c33`)落地后就不对了** —— T07 的写侧 `src/integrations/elitehubz/wallet.ts:1198` 是 `type: isCredit ? 'CREDIT' : 'ADJUST'`,**正负两向各自一个字面值**:`CREDIT` = 加钱、`ADJUST` = 扣钱,方向**完全明确**。<br>**后果**:对方每扣玩家一笔,该玩家的净亏就被算小一次 → **亏损返现少发**;玩家战绩也显示得比实际多。方向与 T20 修的那三处**一模一样**(少发),等于那一类漏了第七处。<br>**没人做错**:T20 定规则时 T07 还没落地;T07 登记 `CREDIT` 时没回头复核 `ADJUST` 那一行的理由还成不成立。**错在接缝**。<br>取证:`sed -n 65,72p src/lib/providerTxnNet.ts`(登记表原文)· `grep -n "isCredit ? EH_UNANCHORED_ROW_TYPE" src/integrations/elitehubz/wallet.ts` → 1198 行。 | `src/lib/providerTxnNet.ts` + 六个消费方的断言 | `task-21` |
| **D-40** | T15 问:拉不到对方厂牌清单时,是放行还是全判不支持? | **认它选的「放行 + 说出来」。** | 它的理由成立且是本项目的既有判据:全判不支持 = 对方接口抖一次,整个上架页当场瘫掉,**把外部抖动变成我方能力消失**。而「判不出来」≠「判定为不行」。配套的两条(页面写出那一档 · 服务状况页标黄)**少一条这个选择就不成立**,两条都装了、都证伪过。<br>⚠️ **它自己点出的剩余敞口要记住**:这道闸挡不住「对方认了 USD 但两边对『一个 USD 是多少』理解不同」—— 那只能靠生产开通当天用最小注对一次,模板已建(`docs/prd/notes/2026-09-05-elitehubz-min-bet-check-template.md`),**空表,PO 那天填**。 | 已在 `ccea797` 内 | — |
| **D-41** | T07 问:后台「游戏记录」会把无锚入账折成一条「下注 $0 / 派彩 = 入账额」的伪局,撤掉还是保留? | **保留,不改。** | 它**不影响钱**,只影响运营看到的样子;而「一笔没有局的钱要不要在按局展示的页面里出现」是产品判断。**保留的理由**:撤掉就等于运营在游戏记录里**看不到**对方凭空发的那笔钱,而那正是最需要被看见的一类(它已经触发了保护态与告警)。「下注 $0」本身就是可辨识的标记。真要改,是后台侧的展示决定,不在本战役。 | — | 不做 |
| **D-34** | T06 报「返佣重算时派彩额没减掉收回部分」,并把它归给了 T13。T13 已提交且范围是勾对,这条成了孤儿 —— 归谁? | **不归 T13,也不是一条孤儿缺陷 —— 它是一整类,T06 只数出了其中一个。自成一张单 `task-20`,本波派出。** | **指挥官核实时数同类的结果**:T06 给 `ProviderTransaction.type` 新增了 `WINBACK`(收回派彩)与 `ADJUST` 两个字面值,而**按 type 聚合的消费方有一整片**。逐个核过(`grep -rn "providerTransaction" src/lib src/app src/integrations` → 20 个文件,其中按 type 过滤的 15 处):<br>· **只按 `BET` 过滤的 8 处**(`profile360` · `recentGames` · `rebateAccrual` · `risk` ×2 · `tenantDashboard` ×2 · `vipRewards`)—— 那是**营业额口径**,收回派彩不是下注,**不受影响,正确**;<br>· **`cashback.ts:52` 按 `type: { in: ['BET','WIN'] }` 算净亏** —— 派彩被收回后玩家其实没拿到那笔钱,而它仍按全额 WIN 算,**玩家的亏损被算小 → 亏损返现少发**;<br>· **`promoSubscribers.ts:140-146` 分别聚合 BET / WIN / REFUND** —— 新的两个字面值一个都不在里面;<br>· 加上 T06 自报的返佣那一处,**已知三处**。<br>三处方向都是**少发**(不是资损),且**今天全部潜伏**(EH 至今零真实流水),但上真钱之前必须清。<br>这正是纪律 ① 的标本:**T06 查出一个没数同类,而同类里有玩家直接看得见的钱。** | `task-20`(新)| T20 执行会话 |
| **D-35** | T06 问:重开一局要不要把取消时撤掉的打码 / VIP 经验 / 返水加回来?(现在不加,方向是少给玩家) | **接受现状,不做;登记为明写风险,联调看到对方真发过 reopen 再议。** | 要加回来得先造一个「按比例重新推进」的共用件 —— 而**我方至今没有收到过一条 reopen 回调**(EH 钱包流水 0、事件 0,盘点原文)。为一个没见过的回调造共用件,正是本项目付过大代价的「预造设施」。**代价写明**:真出现时玩家要重新打码,方向是少给玩家、不是资损。**触发条件**:联调/生产第一次真收到 `/reopenround` 时回来复议(已写进 QAT 清单那张表的对应行)。 | QAT 清单 `docs/prd/notes/2026-09-05-elitehubz-qat-checklist.md` 的 2.12 行 | T15 顺手补一句(它不改代码时也开着那份文档)|
| **D-36** | T06 问:`prisma/schema.prisma:926` 的列注释还写着 `BET \| WIN \| REFUND`,而现在有五种。归谁? | **归 T15**(它本来就要开 `prisma/schema.prisma`),一行注释,不单开单。 | 取证:`grep -n "BET | WIN | REFUND" prisma/schema.prisma` → 926 行,**全仓仅此一处**枚举它的取值(其余都是按值过滤,由 D-34 那张单负责)。T20 **不碰 `prisma/`**,正是为了与 T15 的 schema 改动不相交(L-21 的逐文件求交集)。 | `prisma/schema.prisma:926` | T15 |
| **D-37** | T13 问:勾对回看 3 天够不够? | **保持 3 天,并把「对方多久结清在途局」列成联调必须量的一个数。** | 这个值取决于对方的结算延迟,而我方**手上零真实数据**(EH 从未有过真钱流水)。3 天是自愈链的最短长度(昨天在途 → 后天拉到 → 再对一次昨天)。再往下猜没有依据 —— **正确动作不是拍一个更大的数,是在第一次真联调时量出来**。已进 QAT 清单。 | QAT 清单 + `providerReconcile` 的常量注释 | T15 顺手补进 QAT 清单 |
| **D-38** | T13 问:「我方有对方没有」不上告警面,认不认? | **认。但补一条:超出回看窗口仍未对上的,必须出现在人会看的地方 —— 归 T14(结算页)。** | 认的理由是 T13 自己给的、也正是本项目的既有判据:拉取时对方还没结清的局是常态,报了这一行**每天都亮**,而「一页里只要有一行永远黄的,整页就没人看了」。它照样让当天记 `DIFF`(结算页看得见),只是不上告警面 —— **告警面 = 现在就得有人动手;结算页 = 每天有人过一遍**,这个切分是对的。<br>**但有个缺口**:超过回看窗口(3 天)之后就不再复查,一局若永远停在 `oursOnly`,它**再也不可能是「在途」**了 —— 那是我方有真金、对方不认账,属于争议项,不能悄悄沉底。 | T14 的结算页加「陈年未对上」一档 | T14 |
| **D-33** | T12 自己做了三处产品判断并回报,要不要认? | **三条全认。** | ① **只有终态局(Complete / Cancel)才冻结,在途局可更新** —— 这是对的,而且派单没写到:把在途局也冻结的话,它一结束就是一条「对方篡改」误报;干脆不落在途局的话,那些局永远进不了第二份账、勾对会报「我方有对方没有」。②**`Gift` 不落库、只进摘要** —— 核过实现:它被解析、累加进 `giftCents` 并写进 summary,**不是静默丢弃**,且**刻意不并进 `payout`**(并进去会让「对方派了多少」这个数含上促销赠额,与我方账本的派彩口径对不上)。取证 `grep -n -i gift src/lib/elitehubzOrders.ts` → 第 114 行注释写明理由。③ **拉取失败最终要抛** —— 派单第 3 节说「两段各自 catch」、第 4 节说「报错→红」,而红灯只来自 `run()` 抛异常;T12 的折中(两段都跑完再把拉取的错抛出去)同时满足两条,**比派单写得对**。 | 已在 `0fc66b5` 内 | — |
| **D-32**(✅ **PO 2026-09-06 答:6 小时**)| T16 报:入站来源 IP 只在**验签之后**记(防伪造刷屏),所以**白名单已配且不含对方新地址**时,回调在白名单闸就被拒、根本到不了记录点 —— 这条告警响不了。要不要在拒收分支上补一条节流告警? | **不在拒收分支加告警(T16 的顾虑成立);但也不维持现状 —— 换一条不可伪造的判据,且不现在做。** 三条:<br>① **拒收分支不加告警**:那一处在验签**之前**(`route.ts:72` 白名单闸 vs `:93` 验签),任何人一串伪造来源就能触发,而节流只能限频率、限不住「真信号被假信号淹掉」;<br>② **改钉「真实流量消失」**:判据写成「白名单已配 **且** 距上一次通过验签的回调超过 X」→ 服务状况页 EliteHubz 卡变黄。攻击者能刷计数,**造不出「真实流量消失」**,所以这条从原理上不可伪造;它还顺带覆盖三种同形态(对方挂了 / 凭据过期 / 我方路由改坏)。数据 T16 已经存好了(`SystemState[elitehubz:ip:inbound]` 带 `updatedAt`,卡片那行已经在显示「最近一次 N 前」),**只差一个谓词**;<br>③ **不现在做,挂到「打开白名单」那一刻**:闸现在是关的(P-5 留空 = 不启用),缺口是潜在的;现在做就是为一个没人打开的开关造判据(本项目为「预造设施」付过大代价)。做法:`docs/handover-deployment.md` 那节的「配清单」步骤**之前**加一条前置「先把陈旧度判据装上」,`test/handover.test.ts` 已钉住那一节不许删 —— 挂在**那一刻必然会被打开的东西**上,而不是写在注释里等人想起来。 | 取证:`grep -n "ipAllowed\|ehSign(" "src/app/api/integrations/elitehubz/wallet/[action]/route.ts"` → 白名单闸 72 行、验签 93 行、`noteCallbackSourceIp` 98 行(确在验签之后);`sed -n '/export function ehIpCardLines/,/^}/p' src/lib/elitehubzIpWatchSpec.ts` → 入站行已含「最近一次 N 前」与「白名单已配 N 项」,谓词所需的两个量都在手 | ① 交接文档那节加前置行(**待派,与打开白名单同批**)· ② 谓词落 `elitehubzIpWatchSpec.ts` | 打开白名单那一批 |
| **D-31** | T02 与 T17 的交付都挂在临时分支上(主树当时处于另一会话的合并中态),要不要指挥官代合? | **不代合,交 PO。** 但指挥官已把「能不能合、合了绿不绿」验完:两条分支合进 `186f54d` 后 typecheck 0 / 3151 单测全过 / docs:check 0;唯一冲突是 `docs/modules.md` 的**自动生成清单块**,`npm run docs:sync` 重生成即解。 | 记忆铁律:合 master / 推远端只等 PO 点头,任务单写了也不算授权。取证见 §10 核实记录 | PO 决定;步骤见 §10 | PO |

## 5. 教训台账(从 L-17 起;L-01…L-16 见上一战役)

| # | 形态 | 归宿(守卫 / 协议 / 升级判据) | 兑现 |
|---|---|---|---|
| **L-17** ✅ 归宿已兑现(`task-18` → `d767496`)| **「整个租户自建、跑完删掉」这条夹具纪律,在没有租户维度的表上结构性地不成立。** T03 做实机时,它启动的 EliteHubz 游戏**成功了** —— 而那台本机根本没有对方凭据。原因是同一时刻 T02 把 `betting_test` 的 `ProviderIntegration` 那一行指向了自己的 mock 服务器。**两边都没做错**:T02 按 task-10 建的 `providerIntegrationFixture` 做了快照与复原,T03 用的是自建租户 —— 而 `ProviderIntegration` 的主键是 `provider`,**全库一行、没有 tenantId**,自建租户躲不开它。这是「共享夹具 = 只有我在用」的**第二次出现**,载体从「共享租户里的数据行」换成「全局唯一的配置行」。<br>⚠️ 更值得记的是:**T03 差一点把这次成功当成自己的正向用例**(它本来就要验「启动成功发 game.launched」),是它自己查了那一行十分钟内被改过两次才发现。**假绿只差一步。** | ③ **同形第二次 → 升级成机器判据**(协议 §6):派一张小单 —— 凡是要改 `ProviderIntegration` 的 E2E,先在该行上打一个「占用者」标记(脚本名 + 时刻),拿不到就**直接失败并说清是谁占着**,跑完清掉;`providerIntegrationFixture` 里实现,`regressionCoverage` 断言每个改这张表的脚本都经它 | **未** —— 待派(见 §11) |
| **L-25** | 🔴 **我在派单里下了一个全称判断(「全仓只有一处」),而支撑它的取证命令只扫了一个文件。** `task-22` 第 2 节写「全仓真正使用 `allowNegative` 的只有一处」,附的取证是 `grep -n "allowNegative" src/integrations/elitehubz/wallet.ts` —— **范围是一个文件,结论却是全仓**。实际有四处,三处打在玩家现金账户上(D-43)。<br>**更难堪的是我本来有这个信息**:同一战役早些时候我跑过 `grep -rl "allowNegative" src/`,返回里就有 `deposits.ts`、`lottery.ts`、`referrals.ts` —— 我看过,没把它和后来那句「唯一」连起来。<br>**这次没出事,是因为我在同一张派单里写了「⚠️ 先自己复核这个『唯一』」** —— 那一句救了这张单的三分之二。但那是我碰巧写了,不是判据。 | ① **指挥官自用判据,即刻生效**:派单里凡出现**全称词**(「唯一」「只有一处」「全仓」「所有」「一个都没有」),取证命令**必须是全仓范围**(`grep -rn … src/`,不许限定单文件),并且**必须同时写「先自己复核」**。两条缺一不可 —— 范围对了也可能过时,复核那一句是第二道。<br>② 与 L-05(派单代码事实必须附取证)是**同一族的下一层**:L-05 管「有没有取证」,本条管「**取证的范围配不配得上结论的范围**」。取证做了、命令也贴了、结论仍然是错的 —— 这是取证形式做全而实质落空的形态。 | ✅ 本轮起兑现(下一波派单照此写) |
| **L-24** | **我的「干净 worktree 核实」有一个洞:软链共享 `node_modules`,而生成的 prisma 客户端就住在里面。** 也就是说凡是依赖 schema 的类型检查,我量的是「这个提交的代码 + 别人的 schema 生成出来的客户端」,不是这个提交自己的。本轮上一次部署被拦时暴露:master 的代码引用了一列,而共享客户端是按旧 schema 生成的 —— 反过来同样成立,**我可能把「靠别人的客户端才编译得过」判成绿**。<br>不能靠「在 worktree 里重跑 `prisma generate`」解决 —— 那会**覆盖共享客户端**,比原问题更糟。 | ① **指挥官自用判据,本轮起兑现**:核实前先比对 `git rev-parse <提交>:prisma/schema.prisma` 与 `git hash-object prisma/schema.prisma`,**逐字节相同才认这次 typecheck 的绿**;不同则必须另建隔离依赖再核。本轮核 T08/T21 时已照此做(两者哈希均为 `8c07682…`)。 | ✅ 本轮兑现 |
| **L-22** | 🔴 **库比 master 超前,而我的派单一直在让执行会话跑 `db push`。** T15 报:另一个会话给 `LoginEvent` 加了 `ip` 列并**已经 push 进 `betting` 与 `betting_test` 两个库**,而 master 的 schema 里没有这一列。指挥官复核确认:两库都有该列、**全为 NULL**(生产 29 行 / 测试 1225 行,非空 0),`npx prisma migrate diff --from-url <生产> --to-schema-datamodel prisma/schema.prisma --script` 生成的**第一条也是唯一一条**语句是 `ALTER TABLE "LoginEvent" DROP COLUMN "ip";` —— 而列全空时 prisma 不会要 `--accept-data-loss`,**会直接删掉,包括生产库**。<br>那一列在分支 `claude/tenant-user-management-optimize-503679`(`c285ef5`)上**是已提交的**,所以代码没丢;丢的是「库与 master 一致」这个前提。<br>**我的责任**:`task-05` 与 `task-15` 两张派单都写着「两库都 `db push`」,而**前置检查我只写了「`git diff HEAD -- prisma/schema.prisma` 为空」** —— 那只查得出「有没有人正在改 schema 文件」,**查不出「库里有没有 master 没有的东西」**。T15 是自己想到用 `migrate diff` 先算一遍才躲开的,不是我教的。 | ① **指挥官自用判据 + 写进后续每张碰 schema 的派单**:`db push` 之前必须先 `npx prisma migrate diff --from-url <目标库> --to-schema-datamodel prisma/schema.prisma --script`,**输出里出现 `DROP` 就停下报回来**,不许直接 push。<br>② **向 PO 提议**:这条值得变成机器判据(包一层 `npm run db:push:safe`),但那要改 `package.json` 与脚本,**不在指挥官写入面** —— 提给 PO 定。 | 🟡 **①已兑现**(本波两张碰 schema 的派单都写了);②待 PO 定 |
| **L-23** | **`npm run typecheck` 的绿不绿,取决于这台机器上跑没跑过 `next build`。** T07 报、指挥官复核确认:`tsconfig` 收了 `.next/types`,而 `next build` 生成的路由类型校验文件与本仓库的路由签名对不上(Next 期望 `params: Promise<…>`),留着它 typecheck 多出 35 条错;**删掉 `.next` 就绿**。本轮指挥官核三张单时正是先 `rm -rf .next` 才拿到 EXIT=0。<br>形态与「环境 = 我这台机器」那一行同源(②ᶻ‴):**同一份代码在两台机器上判据不同**,而差异来自构建产物这种**不在版本控制里**的东西。下一个人撞上会以为自己改坏了什么。 | ② **向 PO 提议**:要么把 `.next/types` 从 `tsconfig` 的收录面拿掉,要么让 `typecheck` 脚本自己忽略它。**指挥官写入面不含 `tsconfig.json` 与 `package.json`**,只能提。<br>**在那之前**:核实一律在 `rm -rf .next` 之后跑(本轮起兑现),并写进后续派单的收尾判据。 | 🟡 指挥官侧已兑现;根治待 PO 定 |
| **L-21** | **我把两张单派成并行,而它们碰同一个文件 —— 我在两张派单里都写了「先报回来由指挥官排序」,然后同时派了出去。** 结果是 T05 与 T12 都在改 `src/lib/providerIntegrationSpec.ts` 的同一个字段数组:T12 开工时它是干净的,做到一半发现 T05 的改动**已经进了暂存区**,只好轮询等对方提交完才 `git add` 自己那几行。**没出事,但出事与否取决于执行会话够不够小心 —— 而排他本来是指挥官的活**(协议 §3 第 5 节原话:「触同一层的任务不同时派」)。我做的是「把冲突写进派单让他们自己处理」,那是**把排他的责任推给了执行方**。<br>附带:plan §3 的并行度分析里我确实点了「T05 与 T15 都动 schema,串行」,却**漏了 T05 与 T12 都动 `providerIntegrationSpec.ts`** —— 我按「大文件」想排他,而真正会撞的是**同一个数组**。 | ① **指挥官自用判据**(不派任务):**排并行度时不看「动哪几层」,看「动哪几个文件」** —— 派单前把每张单第 5 节的触碰面**逐文件求交集**,交集非空就串行,不许写成「先报回来」推给执行会话。**本轮起兑现:下一波 T06 与 T08 都碰 `elitehubz/wallet.ts`,已排成串行,不同时派。** | ✅ 本轮兑现(见 §11 下一波) |
| **L-20** | **给 PO 的可执行命令,我连着两轮在同一条链上出错,错法不同。** 第一轮:命令直接动 `docs/modules.md`(全仓最高频的共享生成物)却没让 PO 先确认它不在别人手里 → 撞上 T16 在途,`git merge` 中止。第二轮:补了前置检查,但 `git merge` **遇冲突返回非零**,`&&` 链当场断掉 —— 解冲突那几步一步没跑,仓库停在 `UU` 中间态,而中间态会挡住所有并行会话(正是 L-18)。第三轮 PO 重跑,链又停在「没有可提交的改动」,这次无害。**同一条链、三种停法。** | ① **指挥官自用判据**(不派任务):凡是给 PO 的多步命令,写之前过两问 —— **(a) 它碰的每个文件此刻在不在别人手里?(b) 中间任何一步失败,它会停在哪个状态,那个状态有没有害?** 只要有一步失败会留下中间态,就**不许用 `&&` 串**,改成「一步一条、每步给判据」或写成带 `set -e` + 显式冲突处置的脚本。**记进本条,下次给命令时对照。** | ✅ 本轮兑现:T02/T17 的合并由指挥官分步收口(逐步核暂存区 → 重生成解冲突 → 字节级备份后清路 → 合并后 `cmp` 比对),未再用 `&&` 串 |
| **L-19** | **收尾钩子的文档漂移检查按「整棵工作树」判,而不是按「本会话动过什么」判 —— 在并行会话仓库里,它会被别人在途的未跟踪文件恒定拉红,而被拉红的那个会话做什么都无法让它变绿。** 本轮实撞:T16 执行会话新建了 `src/lib/elitehubzIpWatch.ts` / `elitehubzIpWatchSpec.ts`(未跟踪),于是指挥官会话每次收尾都收到「运行 `docs:sync` 并提交」的提示 —— **连报八轮**。而正确处置恰恰是**不照它说的做**(照做会把别人在途的文件名写进 `docs/modules.md` 并由我提交,正是并行会话那条禁止的形态)。<br>⚠️ 代价不是这一次的噪音,是**它训练所有人忽略这道提示**:同一段文字既可能是「你真的漏了 `docs:sync`」,也可能是「别人正在写文件」,两种在提示里长得一模一样。而前者是真信号 —— 与「一页里只要有一行永远黄的,整页就没人看了」同一条判据,这次的载体是收尾钩子。<br>查过的既有事实:CLAUDE.md「并行会话」节已写明「Stop hook 的文档漂移常来自别人在途的未提交文件…那种不修也不 `docs:sync`」—— **纪律早就写对了,缺的是让提示自己说出这件事**。 | ② **向 PO 提议改钩子判据**(指挥官无权改):最轻的一档是**在提示文案里加一句**「若清单差额来自 `git ls-files --others --exclude-standard src/` 里别人在途的文件,则不要 sync,等对方提交自愈」,并把那条命令的输出一并打出来 —— 人一眼就能分清两种情形;更彻底的一档是漂移只按**本次会话触碰过的路径**判,但那需要钩子知道会话边界,成本高。**先做轻的那一档。** | **未** —— 待 PO 定 |
| **L-18** | **主工作树长期处于另一会话的「合并中」态,两张单的交付被挡在分支上。** T02 与 T17 都做完了、都绿,但 `git commit` 在 `MERGE_HEAD` 存在时会替对方把合并收掉,于是一个挂临时分支、一个用独立索引打包 —— **两种都是正确的自保,代价是交付没进 master、CHANGELOG 也写不了**。形态:并行会话的**提交面**被另一会话的中间态阻塞,而阻塞信号只有执行会话自己看得见。 | ② **向 PO 提议修订协议**:派单第 6 节的两条(开工前查文档在途、提交前看暂存区)只管**文件**冲突,不管**仓库状态**冲突。建议加第三条:「**开工前 `git status` 若见 `MERGE_HEAD` 或 `UU`,先报回来,别自己想办法绕**」—— 绕过去的代价是交付停在分支上没人知道 | **未** —— 待 PO 定 |

## 6. 卡在谁手里(开工前就知道的)

| 卡点 | 谁 | 挡住什么 |
|---|---|---|
| USD 覆盖(问题 1)与完整币种清单(28) | 对方 | C1 的**最终**过滤依据(实现可按 staging 的 `SupportedCurrencies` 先做);**整个 EH 投入值不值** |
| 历史注单是否冻结(27)· 分成率/负 GGR/签核(29) | 对方 | B1 归档策略的**确认**(实现按「拉到即冻结」做);B3 的分成率数值 |
| 四个资金语义(`IsTest` 12 / 双发 11 / 0 元 Win 10 / 重复回调码 7) | 对方 | A6 的预期值;先按 P-8/P-9 做,联调时证实 |
| 已登记回调地址的部署 | 我方运维 | 真钱联调 |
| ~~Q1–Q10~~ | 已答(2026-09-05,见 §0 对齐结果) | — |

## 7. 我自己定的(不问 PO,理由写在这里)

- **Freespin API(第 3 章)与转账钱包(第 4 章)不做**:与无缝钱包是并列的两种模式,我方只走无缝;Freespin 是营销侧发免费旋转,与本战役「钱不会凭空多或少」无关。
- **Win Type 3(Resettle)并进 A1**:它与 Unsettle/Reopen 是同一条重结算流(对方文档 §2.7 的两个 Explainer 都以它收尾),拆开做会留一个 906。
- **`/wallet` 的 Debit 不走阈值闸**:对方错误码表给了 301 余额不足,说明 Debit 期望遵守余额;它只是普通扣款,防穿透即可。阈值闸只管 **Credit + PromoWin 正数**(P-2 的原意「无前置下注的入账」)。
- **块 D 的四张单先写好**(协议说「plan 批准后才写 task」,但 PO 在战役令里明写「块 D 不需要 PRD 可先派」):写好等批,批了立刻派,省一轮。**没批之前一张都不派。**
- **B1 不等对方答复问题 27**:Bet Data 接口文档已具体到字段;「历史是否冻结」影响的是**归档策略的信心**,不影响实现 —— 按「拉到即冻结、再拉到不同版本记 tamperCount」做(`ProviderDailyStatement` 已有该列)。
- **PRD §9 的四个小项我自己定了**(都有先例或不影响玩家所见,PO 可在循环里推翻):① 未超阈的无锚入账**留** LOW 级风控留痕,不进未处置清单;② 悬单作废用**新权限键** `providers.void`(「能配接入」≠「能退钱」,与「能封号 ≠ 能发钱」同一条);③ 0 元 Win **跳过不记分录、只发完结事件**(与退役前 PP 一致,三家三种写法收成一种);④ 存量已上架但不支持本站币种的游戏**标黄不动**(下架是产品动作;test1 是测试租户)。
- **T17 顺手勘误 `product-architecture.md` §H**:它现在仍写「根因指向对方未登记 Callback URL」,而 2026-09-05 的诊断文档已把根因改为「本地签的票在对方已登记的钱包地址那边不存在」(L-13)。**过期的根因比没有根因更糟**。

## 8. 派单前置(继承草稿 §5,PO 持有,不属于本战役任务)

1. 上一战役成果**推远端 + 部署**(拨测 GET 修复 / IP 取值修复 / 立即同步按钮 / PP 退役全在本地);
2. 每台开发机装 commit-msg 钩子:`ln -sf ../../scripts/commit-msg-checks.mjs .git/hooks/commit-msg && chmod +x scripts/commit-msg-checks.mjs`;
3. 给对方发复现报告(`docs/prd/notes/2026-09-05-elitehubz-start-500-repro.md`)+ 精简追问函(必答:USD 覆盖、500 空体改业务码、1:1 书面;顺带:时间窗、超时后是否仍结算)。

**闸**:块 A / D 不等任何答复;块 B 按文档先做;块 C1 按 staging 字段先做;**真钱联调必须在已登记回调地址的部署上做**。

## 9. 在途面(开工自检,L-03 的做法:数全,不只抄战役令点名的那条)

`git status --porcelain`(2026-09-05 开工时):`docs/deployment-config.md` / `docs/features.xlsx` 两份**生成物**被改(别的会话跑过 build);
`docs/campaigns/2026-09-04-增长与忠诚修复/task-16-*.md` 与 `docs/prd/2026-09-05-vip-stipend-gate.md` 两份**别人的未跟踪文件**。
`git worktree list` 另有三个 worktree(`claude/fiat-sgpay-impl` · `claude/nice-davinci-c3e73c` · `claude/session-f29330`)。
**`src/` `test/` `prisma/` 零在途** —— 块 D 派出时没有排他冲突;那四个文件本战役一个都不碰。

## 12. 🏁 战役收口(2026-09-06)

> **战役到此为止。** 全部 22 张任务单终态,块 A / B / C / D 四块全部交付并逐单核实。
> 收口之后本文停止更新,视作过程记录;状态看 `product-architecture.md`,计划看 `roadmap.md`。

### 12.1 交付了什么(业务语言)

战役开始时 EliteHubz 是这样的:**2341 款游戏对真玩家上架着,而它的资金路径一次都没跑过钱** —— 对方任何一条会动钱的回调(退款、凭空发钱、重开局、换票)我方一律拒收;拉不到对方的账,也没有第二份账可比;上线要交的材料一份都没有。

现在:

| 面 | 结果 |
|---|---|
| **对方要退钱** | 五种退款子类型 + 重结算 + 重开局全部实现;取消整局会退本金**并收回已派彩金**,玩家可能欠款,而那正是对方文档的口径 |
| **对方凭空发钱** | 超过额度照常入账(拒收会让两边账目永久对不上),但玩家被冻住、出风控标记、发告警,**必须人工放行** |
| **玩家欠着平台的钱** | 后台看得见、风控页有得处置、值班群收得到,充值抵平自动解除 |
| **冻结真的挡得住** | 提现被拒(说得出原因)、三方下注被拒、玩家自己在账户页看得到 |
| **钱卡在对方那儿** | 悬单页列得出来,运营可人工作废退回;**作废后对方补发派彩会被拒**(否则双付) |
| **第二份账** | 每天拉对方注单、拉到即冻结、逐笔勾对,对不上的说得出是哪一局;日汇总进结算页,「陈年未对上」单列 |
| **上线材料** | 证书清单 / 地域限制 / 分成 / 汇率 / 币种覆盖五张表,**缺的写成缺**;十二个动词的自建验收清单 |
| **上架** | 币种对不上的厂牌整批灰掉并拒绝上架 |
| **运维** | 白名单切换六步、换钥四步进交接文档;两端 IP 变了会告警;两边时钟差多少每分钟量一次 |

**顺带修掉的、不在原目标里的**:cryptogame 注单拉取那盏红了一整轮的灯(根因在我方打错接口)· 后台游戏记录把两个玩家同号的局并成一行 · 玩家游戏卡写内部黑话 · 「打开游戏」埋点算进失败 · 三方游戏里余额不足零入口 · **三轮资金口径漏项**(收回派彩后亏损返现/返佣/玩家战绩/营销净额算错,共七处消费方)。

### 12.2 数字

| | 值 |
|---|---|
| 任务单 | **22 张**,全部终态 |
| 交付提交 | 39 笔(不含指挥官的台账提交) |
| 单测 | 3140 → **3571** |
| EliteHubz 钱包 E2E | 8 → **56 组断言** |
| 本战役新增 E2E 脚本 | 4 个(注单拉取 / 逐笔勾对 / 币种闸 / 夹具占用) |
| 裁决 | D-29 … D-51 |
| 教训 | L-17 … L-25 |

### 12.3 复盘:教训台账逐条核归宿

> **登记了归宿而没兑现的教训,比没登记更糟。** 逐条核。

| # | 归宿 | 兑现了吗 |
|---|---|---|
| **L-17** 全局配置行让「自建租户」纪律失效 | ① 派守卫单 | ✅ `task-18` → `d767496`,占用者标记 + 扫描守卫,证伪过 |
| **L-18** 主树合并中态挡住提交面 | ② 提议改协议 | ✅ **提议已提出**,并**已写进此后每一张派单**(「见 `MERGE_HEAD`/`UU` 先报回来」);协议正文的修订**归 PO** |
| **L-19** 收尾钩子按整棵工作树判漂移 | ② 提议改钩子文案 | ✅ **提议已提出**(轻档:提示里附 `git ls-files --others` 的输出);钩子不在指挥官写入面,**归 PO** |
| **L-20** 给 PO 的多步命令三种停法 | ① 指挥官自用判据 | ✅ 此后合并改为分步收口,未再用 `&&` 串 |
| **L-21** 把碰同一文件的两单派成并行 | ① 判据:逐文件求交集 | ✅ 波 3–6 每一波都先出「排他表」,再无同文件并行 |
| **L-22** 库比 master 超前,`db push` 会删列 | ①派单加 `migrate diff` 前置 ②提议机器判据 | ✅ ① 兑现;②**提议已提出**(包一层 `db:push:safe`),`package.json` 不在写入面,**归 PO** |
| **L-23** typecheck 绿不绿取决于跑没跑过构建 | ②提议改 tsconfig | ✅ 指挥官侧兑现(核实一律先删构建产物);**根治归 PO** |
| **L-24** 核实 worktree 软链共享 prisma 客户端 | ① 判据:先比 schema 哈希 | ✅ 此后每次核实都先比,不一致就不认那次绿 |
| **L-25** 全称判断配了单文件取证 | ① 判据:全称词必须全仓取证 + 写「先复核」 | ✅ 此后派单照此写(`task-09`/`10`/`11` 均无全称断言未取证的情形) |

**九条全部兑现或已提出。** 四条落在 PO 手里(L-18/19/22/23),它们的共同点是**要改协议、钩子或构建配置,而那三样都不在指挥官的写入面** —— 提议就是我这一侧归宿的终点。

### 12.4 未完成项去向(逐个,不许消失在会话里)

| 项 | 是什么 | 去向 |
|---|---|---|
| **对方零书面答复** | 32 条清单一条没回;最要紧的三条:**USD 厂商覆盖**(决定这家值不值)· **Bet Data 的报表接口地址**(块 B 的基地址是猜的回落)· **分成率**(未配则结算页只显示 GGR 不算应付) | **PO 持有** —— 发函 |
| **真钱联调没做过** | 本地 `/start` 永远 500 是设计使然,必须在已登记回调地址的部署上做 | **PO 持有** —— 部署后做 |
| **最小注对照** | 空模板已建(`docs/prd/notes/2026-09-05-elitehubz-min-bet-check-template.md`);挡的是「对方认了 USD 但两边对『一个 USD 是多少』理解不同」,这道闸挡不住 | **PO 持有** —— 生产开通当天填 |
| **`providers.void` 要有人授出去** | 新权限键不进内置角色模板;不授的表现是那一列按钮永远显示「—」,不报错 | **PO 持有** —— 上线后在角色页勾 |
| **白名单打开那一刻的前置**(D-32) | 「距上一次通过验签的回调超过 **6 小时**」→ 卡片变黄。**PO 已定 6 小时**,但闸现在是关的,判据挂在交接文档「配清单」那一步之前 | **随「打开白名单」那一批做** |
| **已冻玩家再欠款不另出信号**(D-44) | 窄缝:先被凭空发钱冻住 → 再欠款 → 人工放行后那笔欠款没标记 | **明写接受**;第一次真出现时复议 |
| **重开局不恢复打码/经验/返水**(D-35) | 方向是少给玩家;至今零 reopen 回调 | **明写接受**;第一次真收到 reopen 时复议 |
| **`ADJUST` 方向若将来变成双向** | 现在正负各一个字面值所以方向明确;若写侧改了,净额口径要跟着改 | 已由 `providerTxnNet` 登记表 + 守卫钉住 |
| **后台侧裸 `Error` → 500** | `provider-settlement` 路由还有 10 处;T09 已弹卡片 | **roadmap 任务池**(既有条目,随各模块盘点清) |
| **`tsconfig.json` 两行残渣** | `.next-t13` / `.next-t10` 指向已不存在的目录,别的会话留的 | **PO 持有** —— 下一个动 tsconfig 的会话顺手清 |
| **`node_modules` 被清空两次** | T22 那轮 20:30 / 20:38,无 npm 在跑;本机约 60 个并行会话 | **PO 持有** —— 只有 PO 看得到是谁 |
| **对账板块盘点**(Q6) | 块 B 的勾对口径是它的输入,已就位 | **单独开战役**,排在本战役之后 |
| **本战役未推远端** | 全部交付停在本地 master | **PO 持有** —— 推之前按规矩先跑 `npm run release:notes -- --from <目标机器现在跑的提交>` |

### 12.5 关卡验收

按战役令,收口后另开干净会话走 `docs/review-protocol.md`。**考纲 = 各任务单的第 4 节**(拆解者出考纲、执行者答卷、第三方判卷)。
建议重点:块 A 的资金路径(退款族 / 无锚入账 / 保护态 / 悬单作废)· 块 B 的勾对与日汇总 · **三轮资金口径漏项的修复是否真的覆盖了全部消费方**。

---

## 10. 核实记录(指挥官逐单核实,对着提交做)

### 波 1(T01 · T02 · T03 · T04 · T17,2026-09-06 核)

**方法**(协议 §6 / L-16:核提交不核工作树):`git worktree add --detach <临时目录> <提交>` + 软链 `node_modules`,在里面跑;主树的绿不算数。

**① 提交在不在、含哪些文件**(`git show --stat`):

| 单 | 提交 | 文件数 | 新增的关键文件 | 在 master? |
|---|---|---|---|---|
| T01 | `0791be3` | 4 | `test/cryptogameOrdersMap.test.ts` | ✅ 是 |
| T03 | `c6be284` | 14 | `src/lib/launchFailureSpec.ts` · `test/gameLaunchTelemetry.test.ts` | ✅ 是 |
| T04 | `8010274` | 8 | `src/lib/providerRoundsSpec.ts` · `test/providerRounds.test.ts` · 实机截图 | ✅ 是 |
| T02 | `6fbf685`(+ 回报 `13b6913`) | 14 | `src/lib/lowBalanceSignal.ts` · `lowBalanceSignalSpec.ts` · `test/lowBalanceSignalSpec.test.ts` · 3 张实机截图 | ❌ 分支 `claude/task-02-low-balance` |
| T17 | `fe722dc` | 4 | `docs/prd/notes/2026-09-05-elitehubz-qat-checklist.md` | ❌ 分支 `task-17-eh-materials` |

**② 干净 worktree 跑判据**:

| 对象 | typecheck | 单测 | docs:check |
|---|---|---|---|
| master `186f54d`(含 T01/T03/T04) | 0 | **3140 / 3140** | 0 |
| T02 交付提交 `6fbf685` 单独 | 0 | (随合并结果一起跑) | — |
| **五单全合后**(master + T02 + T17) | **0** | **3151 / 3151** | **0** |

合并只有一处冲突:`docs/modules.md` 的 `<!-- AUTO:inventory -->` 块(三张单各加了自己的 lib 文件)。`npm run docs:sync` 重生成即解(311 lib),**不是内容冲突**。

**③ 完成判据抽查(不信转述,逐条读代码)**:

- **T01**:`grep -n "recon/orders" src/lib/cryptogameOrders.ts` → 三处**全是注释**(15 / 46 / 207,含勘误留痕);真实调用 `cgReconPost('/provider/recon/transactions', {from,to,cursor,limit,status:'CONFIRMED'})`(第 218 行)✓。`missingBetFields` 从映射层(`:166` 缺字段即 ++)一路接到 summary(`:289`)再到降级判据(`cronDegraded.ts:234`),且注释明写「为 0 的一轮**不黄**」✓ —— 「正常的不许黄」这一半在。
- **T03**:`grep -c "无缝钱包" src/components/lobby/GameTile.tsx` → **0** ✓。启动页次序:`launchProviderGame` 在 52 行 → `gameLaunchFailed` 在 65 行(catch 内)→ `gameLaunched` 在 **80 行**(成功之后)✓。
- **T04**:`providerRoundKey` 定义在 `providerCapabilities.ts:151`,返回 `${provider}|${userId}|${gameCode ?? ''}|${roundRef ?? txRef}` ✓,读侧唯一调用点在 `providerRoundsSpec.ts:45`;`take: limit * 6`(`providerGames.ts:206`)**一字未动**且旁边注释写明是已知接受项 ✓。
- **T02**:两家钱包的 `recordLowBalance` 都在 `catch (e) { if (e instanceof InsufficientFundsError)` 分支内、`throw` 之前(EH `:272` · cg `:280`)—— 即**幂等短路(`findOwnTx` 在 `:200`)之后、事务已回滚**,不动账 ✓。另**我额外查了一件派单没要求的事**:`recordLowBalance` 自己整段 `try/catch { return false }`(`lowBalanceSignal.ts`),所以它**不可能反噬那个 301** —— 否则一次写库抖动会把对方看到的「余额不足」变成 500。`/api/wallet` 的 `lowBalanceAt` 读的是会话里的 `user.tenantId` + `user.id`,无传参 ✓。
- **T17**:`product-architecture.md:423` 与 `integrations.md:18` 两处勘误**都在同一行**、旧说法保留在勘误句内 ✓(守卫按行滤「勘误」的前提成立);QAT 清单 `2.1`–`2.12` **十二个动词齐** ✓;`integrations.md` 里「缺 / 未答 / 未提供」出现 **28** 次 ✓(判据要求 ≥5)。

**④ 顺带核到的、报告里没提的**:`betting_test` 的 `ProviderIntegration` 两行现在 `apiUrl` 均为空、`updatedAt` 停在 09-05 上午(早于当天所有会话)—— **T02 确实把那一行原样放回了**,没有留下指向 mock 的残留。(取证:只读 `psql` 查 `provider, enabled, config->>'apiUrl', updatedAt`。)

**⑤ 我没能核的**:五张单的**浏览器实机**我只核到截图与它们自己的描述,没有复跑(复跑要另起实例、另造夹具,而 L-17 刚证明并行起实例会互相顶)。T04 的截图已随提交入库,T02 的三张也在;T03 的四张只发到会话、**未入库**(见 §11)。

## 11. 待办与去向(波 1 之后)

| 项 | 是什么 | 去向 |
|---|---|---|
| **T02 / T17 合入 master** | 两条分支,合并已验绿(见 §10) | **PO 点头**;步骤见下方汇报 |
| **CHANGELOG 两条** | T02 与 T17 都因主树合并中态没写成 | 合入时补;T02 的条目文本在它的回报文件 §6,T17 的在它的回报里 |
| **L-17 的守卫单** | `ProviderIntegration` 占用者标记 + 守卫 | ✅ **完成 · 已核** `d767496`(`task-18`)|
| **L-18 的协议修订** | 派单第 6 节加「见 `MERGE_HEAD`/`UU` 先报回来」 | **PO 定**(指挥官无权改协议) |
| ~~CHANGELOG 欠三条~~ | T02 / T17 / T05 | ✅ **已补 · 已核** `04df3e3`(`task-19`;+82 行、**删除 0 行**,即没动已有条目)|
| **留给 T13 的两件事** | ① T12 存的 `betTxnId` 是对方**原始**交易号,而我方 `ProviderTransaction.txRef` 是**拼过的**(`{厂商码}:{局号}:{交易号}:{类型}`)—— 勾对时要自己拼,不能直接等值比;② 对方账上带 `Gift` 的局,在块 A 的 T07 落地之前**我方一定没有对应流水**(`/promowin` 与 `/wallet` 现在还是 906 拒),勾对会把它们报成「对方有我方没有」——**那是真结论不是噪音**,别写死成豁免 | ✅ 已写进 `task-13` 派单第 2 节 |
| **T03 的四张实机截图未入库** | 只发到会话,会话一关就没了 | 低优;下次动玩家端的单顺手补,或 PO 说不要 |
| **D-30 的过期文案** | `providerIntegrationSpec.ts:399` | 已并进 T16 派单 |
| ~~T16~~ | 已完成并核实(`57602ba`) | — |
| **块 B 的基地址未知** | 对方 Bet Data 挂在 `{Platform API URL}` 下,而开户材料只给了 `{Provider API URL}`,两者可能同主机也可能不是 | **不挡开工**:T12 加选填字段 `platformApiUrl`(留空 = 回落 `apiUrl`),失败消息带上用的是哪个基地址;**同时进对外追问清单**(PO 发函时捎带) |
| **D-32 的「X 取多少」** | 「多久没有通过验签的回调算异常」是产品决定:定短了安静的小站晚上就整页变黄、没人再看;定长了对方换 IP 后要好几个钟头才发现 | **PO 定**,与「打开白名单」同批;指挥官建议 **6 小时**(比一晚短、比一次运维响应长) |
