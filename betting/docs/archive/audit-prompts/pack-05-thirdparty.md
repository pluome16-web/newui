# 事实包 · 模块「三方游戏」(PP / cryptogame / EliteHubz + 游戏方结算)

> 生成日期 2026-09-03,由主线会话整理。标「**已实查**」的是我跑过命令确认的;
> 标「**未核实**」的由你实查。

## ① 本次模块

**要盘的模块:三方游戏** —— 三家厂商 × 五条链:
**目录**(拉游戏进库)· **钱包**(无缝钱包回调,真扣钱真加钱)· **启动**(玩家点开游戏)·
**对账**(与对方核数)· **商业结算**(平台↔游戏方的商务账)。

**它为什么排在这一轮**:上游 `隔离与权限` 🟢 与 `领域事件流` 🟢 都已验收通过,依赖满足;
而三方是**现在最大的未盘资金入口** —— 玩家在三方厅下注是直接扣款加款,
而这一块**从来没被系统盘过**,只在接入那几天验过。它同时是 `增长与忠诚`(#12)与
`报表`(#13)的上游,不盘它那两轮的结论建在假设上。

---

## A · 状态

- **三家**:Pragmatic Play(接入最早,mock RGS)· cryptogame(体育/球单,有独立商业结算层)·
  **EliteHubz**(聚合商,2026-08-17~18 交付,**2349 款 / 13 厂商**真拉入库,量最大)
- **ADR-07**:三方游戏走**无缝钱包 + 幂等**。玩家余额在我方,对方每次下注/派彩回调我方扣加钱。
- **敞口护栏**:`gameLimits.overBetLimit` 单笔上限,**每条下注路径都要挂**,
  且**必须在幂等短路之后**校验(否则调低上限后重投已受理的注会我方报错而对方已成局,状态永久分叉)。
- **`(provider, txRef)` 是跨玩家唯一约束** —— 撞了要**先查归属**再决定:
  自己的重复→当成功;**他人交易号→拒绝**。无条件当成功 = 玩家免费下注,账目全对且静默。

---

## B · 代码落点(已实查)

| 层 | 文件 | 行数 |
|---|---|---|
| **钱包** | `integrations/pp/wallet.ts` | 425 |
| | `integrations/cryptogame/wallet.ts` | 456 |
| | `integrations/elitehubz/wallet.ts` | 440 |
| **签名** | `pp/signing.ts` 64 · `cryptogame/signing.ts` 155 · `elitehubz/spec.ts` 203 | |
| **客户端** | `cryptogame/client.ts` 114 · `elitehubz/client.ts` 163 · `pragmaticPlay.ts` 93 | |
| **目录** | `elitehubz/catalog.ts` 138 · `providerGames.ts` 304 · `upstreamCatalog.ts` 37 · `upstreamCover.ts` 139 | |
| **启动** | `integrations/launch.ts` 33 · `gameAggregator.ts` 53 | |
| **商业结算** | `cryptogameSettlement.ts` **1379** · 页面 `platform/provider-settlement/` | |
| **对账** | `cryptogameRecon.ts` · `cryptogameOrders.ts` · `cryptogameHealth.ts` | |
| **护栏/口径** | `gameLimits.ts` 54 · `gamePlane.ts` 331 · `providerCapabilities.ts` | |

**回调路由三条**(已实查):`/api/integrations/{pp,cryptogame,elitehubz}/wallet/[action]`

**已有守卫 23 个测试文件**,但**偏科严重**(已实查):
cryptogame 独占 8 个(多为结算/对账)· `walletGuards` / `providerBetOrder` / `providerCapabilities` 各 1 ·
**`elitehubz.test.ts` 只有 1 个** —— 而 EliteHubz 是唯一真跑着 2349 款游戏的那家。

**相关规则**:`money-and-ledger.md`(必读:无缝钱包撞唯一约束那节)· `multi-tenant-isolation.md`
(三方 token 必须断言 `user.tenantId === token.tenantId`)· `change-discipline.md`

---

## C · 三家写法差异对照表(**我实查的,这是本轮的核心线索**)

五个动词各家叫法就不同(已实查):

| | PP | cryptogame | EliteHubz |
|---|---|---|---|
| 认证 | `walletAuthenticate` | `cgAuthenticate` | `ehAuth` |
| 查余额 | `walletBalance` | (无独立函数) | `ehBalance` |
| 下注 | `walletBet` | `cgBet` | `ehDeduct` |
| 派彩 | `walletWin` | `cgWin` | `ehWin` |
| **冲正** | `walletRefund` | `cgRollback` | **❌ 没有** —— 第五个是 `ehComplete` |

结算副作用的接线(已实查 import 与调用点):

| 副作用 | PP | cryptogame | EliteHubz |
|---|---|---|---|
| `recordWagering`(打码) | ✅ `pp:${txRef}` | ✅ `cg:${txRef}` | ✅ `eh:${txRef}` |
| VIP XP + `materializeVipLevel` | ✅ | ✅ | ✅ |
| `accrueRealtimeRebate`(实时返水**直调**) | ✅ | ❌(**有意** —— 靠事件覆盖) | ❌(**未核实是否有意**) |
| `reverseWagering`(冲正打码) | ✅ | ✅ | ❌ 未 import |
| `reverseVipXpInTx` | ✅ | ✅ | ❌ 未 import |
| `reverseReferralForRound` | ✅ | ✅ | ❌ 未 import |
| `AnalyticsEvents.betPlaced` / `roundSettled` | ✅ | ✅ | ✅ |

> ⚠️ **cryptogame 不直调返水/返佣是设计**(`change-map.md` 明写:「照 `pp/wallet.ts` 抄直调会**重复计提**」)。
> **所以差异本身不等于缺陷** —— 你要判的是**每一处差异是有意的还是漏的**,
> 而这正是「每一处单看都对,错在少了一个分支」那一类最爱藏的地方。

### 血缘图

```
对方服务器 ──签名校验──► /api/integrations/<provider>/wallet/[action]
     │
     ├─ 幂等锚 ProviderTransaction(provider, txRef) ← **跨玩家唯一**
     │     ⚠️ P2002 必须先 findOwnTx 查归属:自己的→当成功;他人的→拒绝
     ├─ 单笔上限 overBetLimit ← **必须在幂等短路之后**
     ├─ 租户断言 user.tenantId === token.tenantId
     └─ 事务内:扣/加钱(postJournal)+ recordWagering + XP + emit 事件
              └─► round.settled ──► promoSubscribers ──► 真的发钱
              └─► ❌ **不发 `bet.settled`(逐注)** ← 已登记缺口

目录:对方 game/list ──► upstreamCatalog ──► providerGames ──► 平台授权 → 租户上架 → 玩家可见
对账:cryptogameRecon(权威粒度=**钱包交易**,不是球单,ADR-40)
结算:ProviderDailyStatement / ProviderSettlement ──► /platform/provider-settlement(**零账本分录**)
```

**你必须自己数的五条**(我没做完):
1. **上面那张差异表逐格判「有意还是漏」** —— 尤其 EliteHubz 那一列的四个 ❌。
2. **`overBetLimit` 三条路径都挂了吗?挂的位置都在幂等短路之后吗?**
   (`test/betLimits.test.ts` 钉过,但 EliteHubz 是它之后才接入的 —— **未核实**)
3. **P2002 先查归属**:三家的每个 catch 分支都这么写了吗?
   (2026-07-27 从 cryptogame 照抄补齐过 PP 三处;**EliteHubz 那批是 08-17 才有的**)
4. **「不发 `bet.settled`」的实际后果有多大** —— 涉及多少钱、多少玩家、哪些活动类型。
   这是已登记缺口,但**没有人算过这个数**。领域事件流那轮刚验收通过,把它留给了这一轮。
5. **反向**:`gamePlane`(打码/返水/XP 三旋钮)对三方游戏怎么解析?
   `resolveCategory` 认不认这三家的 gameCode 前缀?认不出会**回退成 inhouse 组配错返水**。

---

## D · 已拍板 / 已登记的(**报了就是浪费用户一轮**)

| 编号 | 内容 |
|---|---|
| **ADR-07** | 三方走无缝钱包 + 幂等 |
| **ADR-25** | 「孤儿扣款自愈」的**开启时机**是用户拍板过的 —— 别报"没有自愈" |
| **ADR-27** | 游戏方商业结算层:归日口径与对账单冻结 |
| **ADR-28** | **游戏厂商是展示维度,不是资金口径** —— 厂商不许接进 `gameCategories` 的资金口径解析 |
| **ADR-40** | cryptogame 对账的**权威粒度是钱包交易,不是球单**(双方书面确认)。⚠️ 该 ADR 最初误记为 ADR-27,已勘误 |
| #164 契约 | **三方 `result` 恒 null,无字典** —— 别报"三方游戏没有结构化结果" |
| 已登记缺口 | **PP 与 cryptogame 只发 `round.settled`,不发 `bet.settled`** —— 订阅逐注的返水与投注类活动不覆盖三方。已在 `modules.md` 明写。**但"后果有多大"没人算过,算出来是新信息** |
| 设计 | **cryptogame 钱包不直调返水/返佣计提**,靠 `promoSubscribers` 事件覆盖 —— 直调会重复计提 |
| 已知 | 商业结算**零账本分录**(平台↔游戏方的商务账,不进玩家账本) |
| 已知 | 自托管 instance 模式**不开三方钱包**(404 闸) |

---

## E · 已知会栽的形态(数同类)

| 类 | 历史实例 | 现在该问什么 |
|---|---|---|
| **C-15 P2002 无条件当成功** | cryptogame 先做对,PP 三个 catch 照抄补齐(2026-07-27) | **EliteHubz 是 08-17 才接入的,它补了吗?** |
| **C-16 护栏只接了部分路径** | 单笔上限一度只接自研引擎,三方完全不校验,而后台显示着一个像模像样的配置值 | 三条路径 × 「挂了没」×「位置对不对」= 6 个格子 |
| **C-10 同一件事各写一遍** | 三家钱包 425/456/440 行,做的是同一件事 | 差异表里每个 ❌ 都要判 |
| **C-21 消费方漏喂** | 新增营业额来源表要挂进**所有**按营业额聚合的消费方,否则新品类在报表/返水/俸禄里隐形 | EliteHubz 的注单挂全了吗?(日结返水 / 亏损返现 / VIP 俸禄 / 报表 / 仪表盘 / 风控 / 推广活跃) |
| **C-24 外部故障无信号** | cryptogame 拉单挂了一个月,注单表一条不涨,**零信号** | 三家各自的健康信号在哪?对方挂了这一页说得出吗? |
| **C-13 覆盖为零** | 守卫偏科:cryptogame 8 个、EliteHubz 1 个 | 那 1 个守的是什么?钱包五动词有守卫吗? |
| **C-22 规模** | 2349 款游戏 / 13 厂商 | 目录同步、封面镜像、上架页在这个量级上还成立吗? |

---

## F · 必须实机看的清单(不看不许下结论)

实例 `http://localhost:3000`(测试库在 **5601** 端口)。**开工先记基线**:
`git rev-parse --short HEAD; git status --porcelain; curl -s http://localhost:3000/api/health`
—— 两个提交号不一致时,源码结论与实机结论**分开写**。

⚠️ **工作区当前有归集那条线的在途未提交改动**(`sweepByChain.ts` / `src/app/admin/sweep/` /
`solvency.ts` / `ReconciliationClient.tsx` 等)。与本模块**不重叠**,但看到它们不要当成本模块的东西。

| # | 看什么 | 回答哪个问题 |
|---|---|---|
| 1 | 玩家端游戏厅 → 打开一款 EliteHubz 游戏(桌面 + 移动) | 真能进吗?余额显示对吗?下注沉浸页的顶栏与余额接管正常吗? |
| 2 | 玩家端打开一款 PP 游戏 | 同上;两家的启动链路表现一致吗? |
| 3 | 租户后台 → 游戏上架 | 2349 款在这一页怎么翻?按厂商筛得动吗?**分页还是截断**? |
| 4 | 租户后台 → 游戏记录(含三方) | 三家的注单都在吗?金额口径一致吗? |
| 5 | 平台后台 → 游戏方结算 | 日对账单 / 月度应付 / 差异标志显示正常吗?**只有 cryptogame 有,还是三家都有**? |
| 6 | 服务状况页 | 三家各自的健康信号在不在?对方挂了看得出来吗? |

---

## G · 我已经实查到的预发现(交给你,不用重新找)

**EliteHubz 的钱包没有任何冲正路径。**

- 动词只有五个:`ehAuth` / `ehBalance` / `ehDeduct` / `ehWin` / `ehComplete` ——
  **没有 rollback / refund**;
- 文件里 grep `rollback|refund|cancel|reverse` **零命中**;
- 而 PP 有 `walletRefund`、cryptogame 有 `cgRollback`,两家都 import 了
  `reverseWagering` / `reverseVipXpInTx` / `reverseReferralForRound`,**EliteHubz 一个都没有**。

**这不必然是缺陷** —— 有可能对方的聚合协议本来就没有取消动词(`ehComplete` 也许承担了收口)。
**但它是本轮最该先答的问题**:

> **对方取消一局 / 回滚一笔时,我方怎么办?玩家被扣的钱怎么回去?
> 已经记进去的打码额、VIP 经验、推广返佣怎么回退?**

三种可能的结论,请判到底是哪一种,并给出证据:
① 对方协议确实没有冲正动词(那要问:那对方怎么处理取消?我方敞口是什么?);
② 有而我方没接(**那是能力缺失,🔴**);
③ `ehComplete` 里已经含了冲正语义(**那要看它有没有回退打码/XP/返佣**)。

---

## H · 恒定量表(逐条判,答"按住了"的就是盲区)

| 维度 | 该问什么 |
|---|---|
| **并发** | 同一 `txRef` 并发回调两次?bet 与 win 乱序到达?对方重试风暴? |
| **历史/存量** | EliteHubz 08-17 接入前的注单、目录变更(对方下架一款我方已上架的游戏)怎么办? |
| **规模** | 2349 款 × 13 厂商:目录同步耗时、封面镜像、上架页分页、`ProviderTransaction` 索引 |
| **时钟** | 商业结算按 **UTC+8 结算日**归日(ADR-27);三家的归日口径一致吗?跨月冲正落哪个月? |
| **租户 = 1** | token 校验必须断言 `user.tenantId === token.tenantId` —— 三家都断言了吗? |
| **渲染** | 游戏厅、启动页、上架页、结算页 —— **只有肉眼看得见** |
| **故障** | 对方接口挂 / 超时 / 返回畸形 —— 各是什么表现?**有信号吗**(cryptogame 挂过一个月零信号) |
| **行为=良性** | 玩家能不能构造回调?签名校验挡得住重放吗?时间戳窗多宽? |
