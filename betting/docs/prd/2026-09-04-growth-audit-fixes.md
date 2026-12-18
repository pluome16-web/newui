# PRD · 增长与忠诚盘点修复(资金与语义四条)

> 来源:2026-09-04「增长与忠诚(VIP/返水/返佣/签到)」模块盘点,14 条发现。
> **本 PRD 只覆盖触碰资金规则与发放语义的四条(#1 / #2 / #4 / #6)**;
> 其余十条(#3 #5 #7–#14)是局部修正,不进本 PRD,按盘点报告的决定直接实现。

## 元信息
- 编号/日期:2026-09-04
- 提出人 / 负责人:PO / 执行会话
- 定稿日期:**2026-09-04 定稿冻结**(PO 批准;D-1~D-6 见 §3.5)。
  > PRD 定稿即冻结,**不当状态追踪器** —— 实现进度看 `docs/campaigns/2026-09-04-增长与忠诚修复/plan.md`,
  > 功能状态看 `docs/product-architecture.md`,迭代历史看 `docs/CHANGELOG.md`。
- 关联模块:增长与忠诚(`modules.md` 之 VIP/返水/返佣/签到)、账本、三方游戏、领域事件流

---

## 0. 关联与复用(防"另起一套")

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `referrals.reverseReferralForRound` | **扩展** | 已经是「这一注不算数了」的唯一冲正实现,#1 把返水并进同一处,不另造第二个冲正 |
| `test/referralReversal.test.ts` 的动态枚举守卫 | **扩展** | 已按 `PROVIDER_LANDINGS.refund` 枚举退款路径;#1 把断言从「调了返佣冲正」升级为「调了共用冲正件」 |
| `referrals.sweepReferralMilestones` + `cronDegraded` | **复用形态** | #2 的补发巡检照它的形状写(逐人失败计 `failed`、判据报黄),不发明新形态 |
| `referralConfig.referralEnabled` 的开关语义 | **对齐** | #4 把返水开关改成与它同一口径(只停新计提,已挣到的不动) |
| `promoBackfill` 事件补漏 | **冲突/互补** | 它按已有行反推事件,结构上发现不了「连行都没有」的缺口;#6 是从我方 BET 行出发的**期望值**度量,不重叠 |
| `rebateAccrual` 的日封顶与 advisory lock | **复用** | 冲正只减金额,不动封顶与锁的结构 |

---

## 1. 背景与问题

四条,全部是「钱算完之后」的洞:

1. **#1 三方回滚撤了打码、经验、返佣,唯独没撤返水。** 被撤销的注照样发返水,玩家「累计打码」也照样算。方向是**多发**。cryptogame 的部分回滚是常态,不是边缘情况。
2. **#2 升级礼金发放失败 = 永久丢失。** 等级先落库、礼金后发,失败被 `.catch(() => {})` 吞掉;而 `materializeVipLevel` 之后永远短路,该级礼金再也不会重试。周/月/生日都靠每小时 tick 自愈,只有它是一次性的。
3. **#4 租户关掉 VIP 开关,玩家已计提未领的返水当场既看不见也领不了。** 而返佣的同类开关明写「只停新计提、已挣到的不动」。**同模块两个相反语义**,且返水这一半没人写下来。
4. **#6 三方「输光的局」可能永远不产生整局结算事件** → 那一局的返佣一分不计;而返佣正是按净亏算的,净亏最大的正是全输局。**没有任何东西在数这个缺口。**

---

## 2. 目标与非目标

**目标**
- 被撤销的注不再产生返水,且「哪几样副作用要撤」在结构上不可能再漏一样。
- 升级礼金失败可被看见、且会自动补发。
- 关闭 VIP 开关不再冻结玩家已挣到的返水。
- 「有多少局的返佣因为等不到终结事件而没计提」从看不见变成看得见。

**非目标(明确不做)**
- **不改返佣的计提锚**(#6 只做度量,不动「按整局净亏计提」这个口径 —— PO 已拍板)。
  ⚠️ **推翻(2026-09-15,战役「三方游戏修复」T06,D-268)**:「只做度量,不据此自动补计提」
  已被推翻——`payoutOnly` 厂牌的全输局现在由补计任务补发结算事件,返佣按新净额正常计提。
  权威规格见 `docs/prd/2026-09-15-provider-loss-accrual.md`。
- **不追已经发出去的历史多发返水**(口径见 D-2)。
- **不追「日结之后才到达的回滚」对应的那部分返水**(D-5,PO 2026-09-04 明写接受)——
  但**必须计数并在服务状况页可见**,不许变成又一个静默缺口。
- 不做视觉回归设施、不做返水的反滥用闸(本轮范围外)。
- 不动 `RebateSettlement` 的领取制模型(计提不触账本这条不变)。

---

## 3. 功能与规则

### 3.1 #1 · 冲正收成一个共用件

**新增** `src/lib/roundReversal.ts`(暂名),导出唯一入口:

```
reverseRoundEffects(tx, { tenantId, userId, roundAnchor, betRefKey, ratioNum, ratioDen, reason })
```

它内部依次撤:打码流水(`reverseWagering`)· VIP 经验(`reverseVipXpInTx`)· 推广返佣(`reverseReferralForRound`)· **返水(新增)**。
**现存三条**退款路径一律只调它,将来的第 N 家同样(数目以 `test/providerLandings.ts` 的 `refund` 登记为准,别在这里手抄):

| 路径 | 文件 | 取证 |
|---|---|---|
| cryptogame 回滚(可部分、可多笔) | `src/integrations/cryptogame/wallet.ts:452-465` | `grep -n "reverseWagering\|reverseVipXpInTx\|reverseReferralForRound" src/integrations/cryptogame/wallet.ts` |
| cryptogame 孤儿自愈 | `src/lib/cryptogameRecon.ts:361-372` | 同上换文件 |
| 六合彩整期冲正 | `src/lib/lottery.ts:777-789` | 同上换文件 |

> **EliteHubz 没有第四条** —— `test/providerLandings.ts:101` 明确登记
> `refund: { none: '对方钱包只有 auth/balance/deduct/win/complete,没有回滚/退款动词;真来了走拒收记录点' }`。
> 原稿写「四条」是把「将来的第 N 家」算了进去,会让执行会话去找一个不存在的文件,已改正。

**为什么是共用件而不是各自补一行**:2026-08-07 那轮修的是「哪几条**路径**要冲」,守卫也就只数路径;返水从来不在被数的集合里,所以全绿。收成一个件之后,「少撤一样」在结构上写不出来。(新缺陷类 **C-28 · 冲正只撤了一部分下游**。)

**返水怎么撤 —— 两个子问题,见 §3.5 待定项 D-1 / D-2。**

**日结那一半(口径修正)**:`settleDailyRebateForDate` 的三个营业额来源里,`providerTransaction`
那一支改为 `Σ(BET) − Σ(REFUND)`,与 `promoSubscribers` 重查整局的口径一致(那边 2026-08-07
已经这么做了,这边一直没有)。同一处理同批应用到 `vipRewards.rawTurnoverByUser`(俸禄活跃门槛),
否则被撤销的注仍能顶活跃门槛。三条实现口径,**少一条就是新的错**:

① **REFUND 归到原注那一天**(D-6),经 `referenceTxRef` 回查原 BET 的归日,**不按 REFUND 自己的
   `createdAt`**。日结三个源都是按「当日窗口内的 createdAt」取的,而 REFUND 行的 createdAt 是
   **回滚到达时刻** —— 照字面减就是拿玩家 D+1 的营业额去抵 D 的回滚,他 D+1 的返水被吃掉,
   而两处代码单看都对(纪律「时钟 = 此刻」那一类);
② **减完夹到 0**(`net > 0n ? net : 0n`),照 `promoSubscribers` 已有的写法。不夹的话负营业额
   会让费率档、日封顶累计一起算反;
③ **覆盖边界要写清**:这个修正只在**回滚发生在该日日结之前**时有效。日结跑过之后
   `settleDailyRebateForDate` 有一句 `if (existing) continue;`,那一天那一组的行永远不再重算 ——
   所以「迟到回滚」不在本条覆盖范围内,走 D-5 的接受 + 留痕。

> ⚠️ **D-1 的三列只覆盖实时返水。** `RebateAccrualLog` 全仓只有 `accrueRealtimeRebate` 会写
> (取证:`grep -n "rebateAccrualLog" src/lib/rebateAccrual.ts` → 只有一处 `createMany`),
> 日结模式的返水按 (用户,日,组) 聚合直接建 `RebateSettlement` 行,**没有任何单笔锚**。
> 所以返水冲正实际是**两条路**:实时走三列精确减,日结走上面的营业额口径修正 + D-5 接受项。
> 原稿把这两半说成一件事,是本次复审补上的最重要一处。

### 3.2 #2 · 升级礼金补发巡检(PO 选定方案 B)

新增调度任务 `vip-levelup-backfill`:
- 逐租户、游标分批扫用户,比对 `User.vipLevel` 与该用户已有的 `VipReward{type:LEVEL_UP}` 档位集合;
- 缺哪一级补哪一级,金额取**该级**的 `levelUpCents`,幂等键沿用 `L{level}`(与即时路径同锚,不会重发);
- 逐人失败计入 `failed`,`cronDegraded` 加判据报黄(与 #5 同批的写法一致);
- **即时路径保持不变**(仍是 post-commit best-effort),巡检只是兜底。

频率与扫描面见 §3.5 待定项 **D-3**。

### 3.3 #4 · 返水开关语义对齐返佣

- `GET /api/vip/rebate/claim`:VIP 关闭时**不再**直接返 `enabled:false`,改为返回真实的三数字与 `canClaim`,并带一个 `accrualStopped: true` 标记;
- `POST`:VIP 关闭时**不再** 400,允许领取存量;
- 玩家返水页:VIP 关闭且仍有可领取时,显示「返水已停止计提,你还有 $X 可领取」;可领取为 0 时维持现有「返水暂未开放」;
- **计提侧不变**:`accrueRealtimeRebate` / `settleDailyRebate` 仍然在 VIP 关闭时不计提(这一条与返佣一致)。

### 3.4 #6 · 返佣覆盖缺口度量(只度量,不改判据)

新增只读判定 `providerRoundGap(tenantId, window)`:
- 口径:某 `(provider, tenantId, userId, gameCode, roundRef)` 存在 BET 行,而 `AnalyticsEvent` 里从未出现该局的 `round.settled`;
- **要给宽限期**:局可能还在进行中,建议只统计 `createdAt < now - 宽限期` 的局(宽限期见 D-4);
- 产出两个数:缺口局数、缺口局的下注额合计(后者才说得清「涉及多少钱的返佣没算」);
- 落在服务状况页(或对账页)一行,按供应商分开显示 —— 合并成一个数的话,一家正常一家不正常会互相稀释。

**不做**:不据此自动补计提。量出来之后由 PO 决定下一步。
⚠️ **推翻(2026-09-15,战役「三方游戏修复」T06,D-268)**:PO 已经决定下一步——
`payoutOnly` 厂牌(cryptogame 全部、EliteHubz 的 JILI/JDB)的输局由补计任务
(`src/lib/lossAccrual.ts`)自动补发结算事件,返佣与「输了才发」类活动照常触发;
本节口径已推翻,面板同时改成按厂牌分行、八列。权威规格见
`docs/prd/2026-09-15-provider-loss-accrual.md`,判定层 `src/lib/providerRoundGapSpec.ts`。

### 3.5 待定项 —— **已由 PO 于 2026-09-04 全部裁定**

| 编号 | 问题 | 选项 | **PO 裁定(2026-09-04)** |
|---|---|---|---|
| **D-1** | 冲正返水要**减多少**?`RebateSettlement` 是按 (用户,日,组) 聚合的,不记录单笔;而单笔当时可能被日封顶截断过,按 `bet × 费率` 反算会**减多了** | (a) 给 `RebateAccrualLog` 加三列(`grantedCents` / `dateKey` / `groupKey`),冲正按实际计提额精确减 —— **需要 schema 变更**,存量行为 null(存量注回滚时跳过并留痕);(b) 按 `bet × 当时费率` 反算,接受封顶日会多减 | **(a)** —— 加三列精确减。⚠️ 只覆盖实时返水,日结那一半见 §3.1 的说明与 D-5 |
| **D-2** | 如果那笔返水**已经被领走了**(`claimedCents` 已覆盖),还追不追? | (a) 只冲未领取部分,已领走的不追;(b) 照返佣的做法允许记「欠」,由后续计提抵扣(玩家页可领取夹到 0) | **(b)** —— 记「欠」,由后续计提抵扣,可领取夹到 0。PO 已知悉玩家侧「累计返水」会下降 |
| **D-3** | #2 的补发巡检**多久扫一次、扫多大面**? | (a) 每天一次、全租户游标分批(便宜,最坏延迟 24h);(b) 每小时一次(延迟 ≤1h,但按 10 万日活是每小时全表扫) | **(a)** —— 每天一次,全租户游标分批 |
| **D-4** | #6 的**宽限期**多长算「这局不会再有终结事件了」? | 需要一个数。候选:2h / 24h | **24h** |
| **D-5** | **日结跑完之后**才到达的回滚,那部分返水追不追?(日结行建出来后不再重算) | (a) 明写接受 + 计数留痕;(b) 给日结也留单笔锚;(c) 允许已结算日被下调 | **(a)** —— 不追,但**必须计数并在服务状况页可见**。理由与 #6 同一基调:先把看不见的变看得见,再决定要不要追。(c) 碰的是日结的幂等结构,本轮风险最高 |
| **D-6** | 日结减 REFUND 时,那笔回滚算**哪一天**? | (a) 归到原注那一天(经 `referenceTxRef` 回查);(b) 减在到达那天、夹到 0 | **(a)** —— 归原注那天。(b) 会拿玩家次日的营业额去抵前一日的回滚 |

---

## 4. 验收标准

- [ ] **#1 正常路径**:三方全额回滚后,该注产生的返水从 `RebateSettlement` 减掉;打码/经验/返佣仍照旧撤。
- [ ] **#1 边界**:部分回滚按实际比例减;同一笔回滚重投不二次减(幂等);存量注(无 `grantedCents`)回滚时跳过**并留痕**,不静默。
- [ ] **#1 结构**:把共用件里的返水那一步删掉 → 守卫红(**当场证伪**);新增一条假的退款路径不调共用件 → 守卫红。
- [ ] **#1 日结**:回滚发生在日结**之前**时,当日营业额已扣除该注;俸禄活跃门槛同样扣除。
- [ ] **#1 日结归日(D-6)**:回滚在 D+1 到达、原注在 D → 减的是 **D** 的营业额,**D+1 的营业额一分不动**
      (两个方向都验:D 少了、D+1 没少)。某组减成负数时夹到 0,不出现负营业额。
- [ ] 🟡 **#1 迟到回滚(D-5,接受项)**:日结跑过之后到达的回滚 → **判定「不满足」**(那部分返水不追);
      **处置:PO 已接受(2026-09-04)**。但必须验到:这类回滚被计数,且服务状况页看得见 ——
      计数为 0 或页面上找不到这个数,则本条**不算通过**(接受的是「不追」,不是「看不见」)。
- [ ] **#2**:构造一次升级礼金发放失败(注入 `RewardBudgetError`)→ 等级已升、礼金未发 → 巡检跑一轮后礼金补上;失败时 `failed>0` 且服务状况页黄。
- [ ] **#2 幂等**:巡检与即时路径并发不重发(`L{level}` 唯一键)。
- [ ] **#4**:关闭 VIP 后玩家仍能看到并领取存量返水;领取后账本一条 `rebate_claim`,借贷相抵;关闭期间新下注不再计提。
- [ ] **#6**:构造一局只有 BET、无 `round.settled` 且超过宽限期 → 面板显示缺口 1 局及其下注额;正常局不进缺口(**「正常的不许黄」与「该黄的要黄」两个方向都要验**)。
- [ ] **隔离**:四条改动的每一条查询都带租户作用域;`tenantScopeGuard` 通过。
- [ ] **资金**:所有新增分录借贷相抵;返水冲正**不写账本**(返水是账本外应计,只改计数器)——这一条要在守卫里钉住,避免下一个人顺手给它加分录。
- [ ] **权限**:#6 的面板按现有服务状况页/对账页权限,不新开权限键。

---

## 5. 影响模块 / 改动点

- [ ] **数据模型 `prisma/schema.prisma`**:若 D-1 选 (a) → `RebateAccrualLog` 加 `grantedCents BigInt?` / `dateKey String?` / `groupKey String?`(全部可空,存量不回填)。→ `npx prisma generate` + **betting 与 betting_test 双库 db push**(⚠️ 跑之前先确认 `schema.prisma` 没有别的会话在途改动)
- [ ] **服务**:
  - 新增 `src/lib/roundReversal.ts`(共用冲正件)
  - `src/lib/rebateAccrual.ts`:加返水冲正函数;日结 provider 源减 REFUND
  - `src/lib/vipRewards.ts`:`rawTurnoverByUser` 减 REFUND;新增升级礼金补发巡检
  - `src/lib/referrals.ts`:`reverseReferralForRound` 保持不变,改由共用件调用
  - 新增 `src/lib/providerRoundGap.ts`(#6 度量,无 IO 判定 + 查询分离)
  - `src/lib/scheduler.ts`:注册 `vip-levelup-backfill`
  - `src/lib/cronDegraded.ts`:加新任务判据
- [ ] **接口**:`src/app/api/vip/rebate/claim/route.ts`(#4 两处判定)
- [ ] **后台 UI**:服务状况页/对账页加 #6 那一行
- [ ] **玩家 UI**:`(member)/rebate/RebateCenter.tsx`(#4 的「已停止计提但可领取」文案)
- [ ] **三方钱包**:`cryptogame/wallet.ts`、`cryptogameRecon.ts`、`lottery.ts` 三处改调共用件
- [ ] **连带项**:`test/providerLandings.ts` 的 `refund` 登记不变(仍是枚举源);`test/referralReversal.test.ts` 断言升级为共用件
- [ ] **文档**:
  - **文档漂移(2026-09-04 指挥官实测复核,与原稿描述不同)**:
    · `docs/change-map.md:41` 仍点名 **`PP pp/wallet.ts`**(该文件在 `db811ce` 已删)—— 未修,无人在途;
    · `docs/flows.md` 的「三方游戏变体」那句 **PP 文件名已被另一个会话在途改掉**(未提交),
      但**「事务后 best-effort 直调 `accrueRealtimeRebate`」这句仍在**,而 change-map 同一行写的是
      「cryptogame 钱包**不**直调返水/返佣,靠订阅者覆盖」—— **两份文档互相打架,这才是要修的那一半**;
    · `docs/flows.md` 文件清单里的 `src/lib/vip.ts` 已不存在(写成 `{provablyFair,bonus,vip,vipXp,referrals}.ts`
      的花括号形式,grep `src/lib/vip\.ts` 扫不到),一并删。
    ⚠️ **动 `flows.md` 之前先 `git status`** —— 它此刻是别的会话的未提交文件,
    按 CLAUDE.md 并行会话铁律不许碰;仍在途就只改 `change-map.md`,那半退回下一轮。
  - `docs/flows.md`:新增返水冲正的账本效果(说明它**不触账本**)
  - `docs/handover-deployment.md`:新增常驻任务 `vip-levelup-backfill`
  - **`docs/data-model.md` + `docs/architecture.md`**:D-1 动了 schema,按 CLAUDE.md 的
    Doc Maintenance 表是硬要求(`npm run docs:sync` 只重生成 AUTO 清单块,散文那半要人写)
  - **`docs/knowledge-base-player.md`**:#4 改的是**玩家可见的返水口径与状态词**
    (「返水暂未开放」→「已停止计提但仍可领取」)。漏了它的形态是 AI 客服拿旧规则跟玩家说话,
    页面上完全看不出来。遵守该文件顶部的写法约定(不写具体数值)
  - **`docs/features.gen.py` 的 `ROWS`**:新增「升级礼金补发巡检」「三方整局缺口度量」两行;
    `features.xlsx` 由 prebuild 自动重生成,**不要手改 xlsx**
  - `docs/CHANGELOG.md`、`docs/product-architecture.md` 状态

  > 本节的四份是 2026-09-04 指挥官复审补的 —— 原稿只列了 change-map / flows / handover /
  > CHANGELOG / product-architecture 五份。判据就是 CLAUDE.md 那句:**新人读了旧文档会被误导就必须更新**。

---

## 6. 数据 / 隐私 / 合规

不涉及新的敏感数据。`RebateAccrualLog` 新增三列均为业务数值,无 PII。无地理封锁与密钥变更。

---

## 7. 风险与回滚

| 风险 | 说明 | 缓解 |
|---|---|---|
| **D-2 选 (b) 时玩家「累计返水」会下降** | 玩家可能来问 | 文案说明;或改选 (a) |
| **D-1 的三列只覆盖实时返水** | 日结模式没有单笔计提行,三列加上去对它一行都用不上 | 已在 §3.1 写明「两条路」;日结走营业额口径 + D-5 接受项。**实现时不许假装一套机制盖住两种模式** |
| **D-5 的接受项退化成静默缺口** | 「不追」很容易做成「不知道」 | 验收条款 §4 把「计数为 0 或页面上找不到 = 不通过」写死了 |
| **共用件把四样副作用绑在一起** | 其中一样抛错会打断整个冲正,而冲正是对方已认定的事实 | 逐样独立 try,失败计数并留痕,不互相打断;这一点必须写进实现并有用例 |
| **补发巡检误发** | 若 `vipLevel` 因等级表被缩表而被 `tierAt` 夹过,可能补出一个运营已删的档位 | 巡检只补 `vipLevel` 已达且 `levelUpCents > 0` 的级;沿用 `tierAt` 的夹取口径,与即时路径同源 |
| **schema 变更** | 三列全部可空,`db push` 不带 `--accept-data-loss`,加列不会被判破坏性 | 若 CI 的 `db` job 仍报警则停下来找 PO,不强推 |
| 回滚 | 代码可回滚;新增列留着无害(存量为 null 的分支本来就要处理) | — |

---

## 8. 测试要点

- **单测**:冲正的比例/封顶/已领取三种情形(纯函数层);`providerRoundGap` 的判定喂真实数据形状跑一遍(不 grep 源码,纪律 ②ˣ)。
- **守卫(每条写完当场证伪)**:每条退款路径都调共用件 · 共用件必须撤四样 · 返水冲正不许写分录 · 新 cron 必须有逐项判据。
- **E2E(`betting_test`)**:`e2e-cryptogame` 扩一段「回滚后返水归零」;`e2e-rewards` 扩一段「关闭 VIP 后仍可领存量返水」。
- ⚠️ 跑 E2E 前确认没有别的会话在用 `betting_test`。

---

## 9. 定稿前自查

- [ ] 正确性/资损:回滚重投幂等、部分回滚按比例、已领取部分的口径由 D-2 定死
- [ ] 与既有模块重叠:§0 逐条核过,冲正只有一份实现、巡检照里程碑那条的形状
- [ ] 改动点连带完整:schema→zod 无涉;新 cron→交接文档 + 降级判据;新事件面→无新事件类型
- [ ] 边界/失败/权限/隔离:存量 null 分支留痕、逐样独立 try、查询全部带租户作用域
