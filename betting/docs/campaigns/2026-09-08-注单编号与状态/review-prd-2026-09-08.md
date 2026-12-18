# PRD 审查 · `docs/prd/2026-09-08-round-number-and-status.md`(2026-09-08,指挥官自审)

> 审的是自己写的稿,所以按「找茬」审:每个角度先问「这句话有没有取证」「照它做会不会出错」。
> 分档同上一份:🔴 照做必错 · 🟡 要 PO 定/知情 · 🟢 指挥官已改进 PRD。**已裁决定一条不重裁。**

## 0. 结论

| 档 | 数 | 一句话 |
|---|---|---|
| 🔴 | 1 | §3.4 给 cryptogame 的「宽限 = 24h」**会让每笔 cryptogame 输局在结算后 24 小时内都显示「待结算」** —— 正是 D-105 要防的那个形态,只是从「永远」缩成了「一天」 |
| 🟡 | 2 | AI 客服与后台对「结没结」用**两个判据来源**(对方注单 vs 我方账本),PRD 只统一了词;cryptogame 到期输局按 D-105 不再是悬单 → **不能再从悬单面板人工作废** |
| 🟢 | 10 | 老流水行怎么显示号没写 · 六合彩 `groupId` 可空没兜 · 360 抽屉是第 7 个露出面 · 发号失败没有告警 · SQL 折叠键与 JS 键要钉同源 · 等,已全部改进 PRD |

## 1. 🔴 cryptogame 的宽限不能是 24 小时(§3.4)

PRD 原文:「cryptogame:无 closes 且 `now ≤ roundSettleTime + 宽限` = 待结算;宽限 = 同一个 `pendingRoundHours`」。
`roundSettleTime` 是**回合定长、建局即排定**的结算时刻(`schema.prisma:1005-1010`),输局在这一刻之后**永远不会有事件**。
宽限 24h = 每笔输局在结算后一整天都显示「待结算」;而 cryptogame 回合以分钟计,一天内的输局几乎全部落在这个窗口里 —— 一页列表大半是「待结算」,与 G 的目的相反。

**改法**:cryptogame 宽限 = **0**。`now ≤ roundSettleTime` 且无 closes = 待结算;`now > roundSettleTime` 仍无 closes = 已结算·输(今天的行为,是对的);迟到的 WIN 到了再翻成赢(今天也是这样)。cryptogame **没有「超时」档** —— 到点没派彩就是输,不是悬;真丢了派彩的局由「结算缺口」面板度量(它已经把 cryptogame 标成「结构性 · 已知」)。
**已改进 PRD §3.4。**

## 2. 🟡 要 PO 定 / 知情

### 🟡-A · AI 客服与后台的「结没结」来源不同,PRD 只统一了词
- 后台注单页:我方账本 `ProviderTransaction` 按 `ROLE_OF` 判(本 PRD 的判据);
- AI 客服三方注单:**对方拉回来的注单** `ProviderBetOrder.settleTime`(`supportDataApi.ts:501`;cryptogame 与 EliteHubz 都有,`cryptogameOrders.ts:351` / `elitehubzOrders.ts:296`),**每日拉取**,滞后最多一天。
两边都叫「待结算」之后,同一局可能后台说「已结算·输」、AI 客服说「待结算」(对方注单还没拉到)。
**推荐:接受并写明** —— 对方数据是「结没结」更权威的信号,只是慢一天;把 AI 客服也切到我方账本判定要重写它的三方查询(它按 `ProviderBetOrder` 的字段筛赢输),不在本战役范围。代价:玩家问 AI 客服会得到最多滞后一天的状态(今天叫「进行中」,已经如此)。若 PO 要两边一致,加一单 T09 切 AI 客服数据源。

### 🟡-B · D-105 之后,cryptogame 到期无派彩的局不再是悬单 → 悬单面板不能再对它「人工作废」
今天平台可以把任何 24h 无下文的三方局作废退本金;D-105 后 cryptogame 到点无 WIN 判成「已结算·输」,不进悬单表,**作废入口随之关闭**。
这是对的方向(它本来就是输局,作废等于退一笔不该退的本金),但要知情:对方真丢了派彩的 cryptogame 局(极少),只能走「结算缺口」面板的度量 + 人工调额,不能一键作废。**推荐接受。**

## 3. 🟢 已改进 PRD 的

| # | 角度 | 发现 | 改法 |
|---|---|---|---|
| 1 | 露出·老数据 | §3.5「`getUserLedgerHistory` 关联注单号」没说**老流水行怎么关联** —— 老行的 `reference` 是 `<game>:<userId>:<nonce>`,不是 `GameRound.id`,登记表按它找不到 | 每页按来源批量解析:自研 `(game,userId,nonce)→GameRound.id→登记表`;三方 `metadata.{provider,game,roundRef}+userId→providerRoundKey`;六合彩 `reference lottery:draw:group→groupId`。**不改老账本行**。三条解析各钉一条守卫 |
| 2 | 锚·可空 | `LotteryBet.groupId` 是**可空列**(`String?`);新路径恒有(`randomUUID`,`lottery.ts:304`),历史行可能 NULL | 回填与展示:`groupId` 为 NULL 的注以 `LotteryBet.id` 为锚(一注一组) |
| 3 | 露出·第 7 面 | 用户管理 360 抽屉有「三方注单明细」表(`Profile360Drawer.tsx:119-155`,读 `ProviderBetOrder`),客服在这里看玩家注单 | 加「注单号」列(经锚关联),并入 T06 |
| 4 | 失败有信号 | D-109 挡下注只回了错误码,运营看不见;产品底线「失败必须有信号」 | 发号失败写 `warn` 告警(现有告警面),T03 |
| 5 | 同源·SQL 键 | 注单页三方行由 SQL `GROUP BY provider,userId,gameCode,COALESCE(roundRef,txRef)` 折叠,要 join 登记表就得在 SQL 里**再拼一遍 `providerRoundKey`** —— 两处各拼一份必漂(已知边缘:`gameCode` NULL 与 `''` 在 GROUP BY 是两组、在键里一组) | T06 守卫:喂真实行形状,断言 SQL 拼出的键 === `providerRoundKey(row)`(纪律 ②ˣ,不 grep) |
| 6 | 折叠·时刻 | cryptogame 判据要 `roundSettleTime`,而 SQL 是按局折叠、该列在 BET 行上 | 折叠取 `MAX(roundSettleTime)`;能力表 `settleSignal:'scheduledTime'` 的供应商才读它 |
| 7 | 措辞·目标 | §2 目标 1「每一笔注单玩家在 4 处看得到」不成立:三方 iframe 没有结算面板(🟡-5 已知情) | 改为「按线列出可见面:自研 4 / 三方 2 / 六合彩 3」 |
| 8 | 分批发布 | D-104 两次发布;T02(第一次)改 AI 客服的词,知识库同步却归 T08(第二次)→ 中间一段 AI 拿旧词说话 | 知识库「状态词」那一行归 T02;「单号」两行归 T08(同一文件,两单本就串行) |
| 9 | 错误码 | §3.3「三方回业务错误码而非 500」没指明码 | T03 逐家按其错误码表选「拒绝且对方不无限重投」的码,派单附取证;不许猜 |
| 10 | 验收 I | 只写了 `GameRound` 直插 | 扩到三线(e2e 直插 `ProviderTransaction` / `LotteryBet` 的行同样占位不塌) |

其余核过无问题:`groupId` 全局唯一(UUID)· AI 客服接口确为对方平台读(`/api/integrations/support/data`,保留 cuid 字段一版是对的)· 发号行随事务回滚 · 三条唯一性/幂等路径 · 隔离双作用域 · 号不可变警告 · 权限无新增 · 观测:D-109 之后新注单**结构上不可能无号**,不另造巡检。
