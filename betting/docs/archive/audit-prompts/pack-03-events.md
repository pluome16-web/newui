# 事实包 · 模块「领域事件流」(Analytics Events / L2 投递 / 埋点读侧)

> 生成日期 2026-09-02,由主线会话整理。标「**已实查**」的是我跑过命令确认的;
> 标「**未核实**」的由你实查。

## ① 本次模块

**要盘的模块:领域事件流**

三样东西合成一个模块,它们是同一条链的三段:
① **写侧**(谁在 emit、emit 在事务内还是事务外)· ② **投递**(EventDispatch fan-out → 订阅者 → 发钱)
· ③ **读侧**(埋点查询面 / 360 时间线 / 报表与画像消费)。

**为什么它排在这一轮**:实查它的消费方有 **35 个文件**,其中 `vipXp` / `rebateAccrual` /
`vipRewards`(增长与忠诚)、`promo*` 六个文件(营销)、`analyticsQuery`(埋点与报表)
—— **它是 4 个未盘模块的共同上游**。先盘它,后面那四轮的结论质量都会更高。

---

## A · 是什么 / 当前状态

- **单一事实源是 `src/lib/eventTypes.ts`**(注册表:每型的档位 tier / 版本 / payload zod /
  是否在事务内 emit)。**要知道"现在有哪些事件型",看这张表,不看任何文档。**
- **三档投递等级**:
  - `trigger`(至少一次,有补漏 job)—— **已实查:5 型**
  - `telemetry`(可丢)—— **已实查:19 型**
  - `critical` —— **尚无**。原因已登记:差异告警未接真实告警通道
- **两道硬闸**(已实查):`assertSubscribable`(telemetry 档**不许挂订阅者**——
  在可丢的地基上发钱)· `neverTrigger`(行为埋点类锁死,永不作触发源)
- **ADR-18 追加(2026-07-22)**:`bet.settled` / `deposit.credited` **升「承重必达」**——
  emit 挪进业务事务,与钱原子:**没有事件就没有这笔钱**。emit 失败回滚业务是设计不是风险。
- **ADR-23 · 零游标 fan-out**:emit 时在同一业务事务内为每个订阅者写一行 `EventDispatch(pending)`,
  批投递退化为 `WHERE status='pending'`。**没有游标就没有游标 bug**。
  语义是**至少一次**,重复由订阅者自己的幂等锚兜;**订阅者无幂等锚不许注册**。
- **埋点面按可靠性分两类**:资金/业务事实(多数在业务事务内 emit)· 行为轨迹
  (post-commit + `.catch` 吞,按设计允许丢)。
- **浏览器直写口 `/api/track`** —— 全站唯一一个由浏览器写事件表的口子,四条硬约束:
  仅登录玩家 · 租户只认会话 · type 白名单只收两型 · 路径先归一化再白名单(`trackPaths.ts`,
  含「有意不埋」豁免表)。
- **读侧(2026-08-02 埋点查询面)**:`analyticsSpec.ts`(口径层,无 IO:漏斗六步判据 /
  队列成熟度 / 租户时区日界 / 时间窗上限 / 事件型中文名)+ `analyticsQuery.ts`(查询层,
  每个函数以 tenantId 收口)+ `/admin/analytics` 三 Tab + 360 抽屉时间线。

---

## B · 代码落点(已实查)

| 文件 | 行数 | 角色 |
|---|---|---|
| `src/lib/eventTypes.ts` | 468 | **注册表 = 单一事实源**;版本快照锁被 `eventTypes.test.ts` 钉着 |
| `src/lib/analyticsQuery.ts` | 403 | 读侧查询层,每个函数以 tenantId 收口 |
| `src/lib/analyticsEvents.ts` | 320 | 每型一个 helper,接受 tx 或 prisma |
| `src/lib/promoSubscribers.ts` | 275 | **订阅者**(发钱的那一端) |
| `src/lib/promoDispatch.ts` | 262 | L2 投递宿主 |
| `src/lib/analyticsSpec.ts` | 196 | **口径层,无 IO** —— 断言写在行为上 |
| `src/lib/analyticsArchive.ts` | 182 | 保留期归档 |
| `src/lib/trackPaths.ts` | 112 | 路径归一化 + 白名单 + 「有意不埋」豁免 |
| `src/lib/eventFeatureSpec.ts` | 90 | |

**合计 2308 行。** emit 调用点分布在 **28 个文件**(已实查)。
**已有守卫 5 个**:`eventTypes` / `analyticsSpec` / `analyticsWiring` / `eventFeature` / `trackPaths`。

**相关规则**:`change-discipline.md`(必读)· `multi-tenant-isolation.md`(读侧每个函数以 tenantId 收口)
· `money-and-ledger.md`(承重必达那两型直接决定钱发不发)

---

## C · 血缘图(本模块的核心,**先做这个**)

```
28 个 emit 调用点(自研引擎 / deposits / withdrawals / lottery / PP / cryptogame / 营销 / VIP / 密码找回…)
        │
        ├─【事务内 emit · 承重必达】bet.settled · deposit.credited · rebate.settled
        │        └─► 同事务写 EventDispatch(pending) 一行/订阅者  ← ADR-23 零游标
        │                    └─► promoDispatch 批投递 ──► promoSubscribers
        │                              └─► 返佣 / 返水 / 充值奖励 / 投注类活动 = **真的发钱**
        │
        ├─【post-commit · 可丢】user.login / page.viewed / session.heartbeat / …19 型 telemetry
        │        └─► assertSubscribable 硬闸:**不许挂订阅者**
        │
        └─► 读侧 ──► analyticsSpec(口径)──► analyticsQuery ──► /admin/analytics 三 Tab
                                                          └─► 用户 360 抽屉时间线
                                                          └─► 画像 / AI 客服 / 精准营销(未来)
```

**已实查的两个关键数**:
- **挂了订阅者的只有 5 型**:`bet.placed` · `bet.settled` · `deposit.credited` ·
  `lottery.settled` · `round.settled`
- **trigger 档 5 型 / telemetry 档 19 型 / critical 档 0 型**

**你必须自己画的四条**(我没做完):
1. **28 个 emit 调用点,逐个判「它在事务内还是事务外」**,并与注册表里那一型声明的档位对照。
   **声明是 trigger 而实际在事务外 emit** = 承诺了必达却可丢,**而两边代码单看都对**。
2. **每个订阅者的幂等锚是什么?** ADR-23 的语义是**至少一次** —— 重复投递是设计内的正常事件。
   锚不对的形态是**重复发钱**,而账本仍然自洽(C-14 那一族)。
3. **补漏 job 覆盖哪几型?** trigger 档"有补漏 job"是 ADR 写的,**去确认它现在真的在跑、
   真的覆盖 5 型**(纪律:「已测」指着不存在的东西比写「未测」更糟)。
4. **反向**:读侧 35 个消费方里,有几个是**按事件型硬编码**的?
   已知先例:漏斗「下过注」必须同时看 `bet.settled` / `bet.placed` / `round.settled` ——
   只看自研的话**只玩三方的玩家会整批显示为流失**。新增下注来源要回来改 `BET_EVENT_TYPES`。
   **同样形状的硬编码还有几处?**

---

## D · 已拍板 / 已登记的(**报了就是浪费用户一轮**)

| 编号 | 内容 |
|---|---|
| **ADR-18** | 只追加、绝不 update/delete;payload 金额一律最小单位整数字符串;每型 payload 带 version,字段演进递增、**老数据不回改** |
| **ADR-18 追加** | `bet.settled` / `deposit.credited` 升承重必达,**emit 失败回滚业务是设计**,别报"事件失败会影响下注" |
| **ADR-23** | 零游标 fan-out;**至少一次**,重复由订阅者幂等锚兜;订阅者无幂等锚不许注册。别报"可能重复投递" —— 那是语义,不是缺陷 |
| ADR-34 | 圈人条件:营销与站内信共用一份维度清单 |
| 前向兼容护栏 3 | 「任何资金/游戏/营销动作顺手 emit 一条领域事件」是护栏,不是待办 |
| **已登记缺口** | **PP 与 cryptogame 只发 `round.settled`(整局),不发 `bet.settled`(逐注)** —— 订阅逐注的返水与投注类活动**不覆盖三方游戏**。这条**已在 modules.md 明写**,别当新发现;但**它的实际后果有多大**(涉及多少钱、多少玩家)没人算过,**算出来是新信息** |
| 已登记缺口 | 获客来源与匿名行为尚未采集 |
| 已登记 | **仍不接 `UserDayStat`** —— 它只在原始行超 90 天后才写(现在是空表),且按 UTC 日与租户时区差 8 小时。接它要先统一日界口径。**所以埋点面时间窗上限 = 90 天**,别报"只能查 90 天" |
| 已登记 | `critical` 档**尚无** —— 差异告警未接真实告警通道 |
| 三方 result | 三方 `result` 恒 null(#164 契约,无字典),别报"三方游戏没有结构化结果" |

---

## E · 这个模块历史上真栽过的缺陷类(数同类,不要重新发现)

| 类 | 历史实例 | 现在该问什么 |
|---|---|---|
| **C-21 消费方漏喂** | 漏斗「下过注」只看自研 → 只玩三方的玩家**整批显示为流失** | 读侧还有几处按事件型硬编码?新增一型时会漏掉谁? |
| **C-13 覆盖为零而全绿** | `server-only` 让 14 个测试文件 import 阶段中止,包括 `capture` / `docFacts` 这类专门防漂移的 | 事件流的 5 个守卫里,有几个真的跑起来了?`# tests` 总数对得上吗? |
| **C-12 守卫恒真** | `analyticsSpec` 用「注册表里所有 `bet.`/`round.` 型都在判据里」钉住 —— **这条是对的写法**,去看别的守卫有没有这么钉 | 版本快照锁真的会红吗?改一型的 version 试试 |
| **C-04 静默失败** | 行为轨迹 post-commit + `.catch` 吞,**按设计允许丢** —— 但"丢了多少"有人看吗? | 投递失败的 `EventDispatch` 行会堆积吗?堆积了谁知道? |
| **C-01 假配置面** | 「有意不埋」豁免表(`trackPaths`)—— 表里的条目还都对吗? | 豁免表里有没有已经该埋的路径? |
| **C-07 时钟** | 埋点面的租户时区日界与 `UserDayStat` 的 UTC 日**差 8 小时**,已登记 | 读侧其它地方的日界呢?漏斗、留存 cohort 用的是哪个日界? |
| **C-22 规模** | 保留期归档 `analyticsArchive` 存在 | 事件表现在多少行?按 10 万日活算,`page.viewed` + `session.heartbeat` 两型会长多快?读侧查询有没有走索引? |

---

## F · 必须实机看的清单(不看不许下结论)

实例 `http://localhost:3000`(测试库在 **5601** 端口)。**开工先记基线**:
`git rev-parse --short HEAD; git status --porcelain; curl -s http://localhost:3000/api/health`
—— 两个提交号不一致时,源码结论与实机结论**分开写**。

| # | 看什么 | 回答哪个问题 |
|---|---|---|
| 1 | 租户后台 `/admin/analytics` 三个 Tab | 漏斗六步的数看着合理吗?**只玩三方的玩家在哪一步掉下去?** |
| 2 | 用户 360 抽屉 → 时间线 | 一个真实玩家的事件时间线完整吗?有没有明显缺段(比如三方下注不出现)? |
| 3 | 平台后台同一页 | 平台身份看到的是跨租户聚合还是某一个租户的?(隔离面) |
| 4 | 玩家端点几页,再回后台看 `page.viewed` | `/api/track` 真的写进去了吗?路径归一化对不对? |
| 5 | 服务状况页 → 定时任务那一段 | 补漏 job / 归档 job 在不在?上次跑是什么时候?**是绿的还是黄的?** |

---

## G · 我已经实查到的、需要你核准的一处

**事件型数量我用两种数法得到了不一样的结果**:
- `grep -c "^\s*'[a-z][a-zA-Z.]*':" src/lib/eventTypes.ts` → **24**
- 按 `'xxx.yyy'` 形状取型名去重 → **19 个**(bet.settled / deposit.credited / vip.levelup /
  bonus.granted / bonus.resolved / rebate.settled / reward.granted / bet.placed / round.settled /
  lottery.settled / user.login / game.launched / withdraw.requested / deposit.initiated /
  page.viewed / session.heartbeat / user.registered / user.logout / withdraw.resolved)

**未核实** —— 差的 5 个可能是我的正则把别的键也数进去了,也可能是有型名不符合 `x.y` 形状。
**准确数以注册表为准**,`docFacts` 守卫钉着文档里声称的数量必须等于注册表真值。
**如果文档里写的数与注册表对不上,那本身是一条发现(C-20)。**

---

## H · 恒定量表(逐条判,答"按住了"的就是盲区)

| 维度 | 该问什么 |
|---|---|
| **并发** | 同一笔业务事务内 fan-out 多行 `EventDispatch`,批投递并发捡起同一行会怎样?ADR-23 说"至少一次",**订阅者的幂等锚扛得住并发重复吗** |
| **历史/存量** | 老事件的 payload version 与今天的 zod 对不上时,读侧怎么处理?**存量行不回填**是 ADR 口径 —— 那读侧读到旧 version 会崩还是会静默跳过? |
| **规模** | 事件表按 10 万日活会长多快?`page.viewed`/`session.heartbeat` 两型占比多少?归档真的在跑吗? |
| **时钟** | 漏斗 / 留存 cohort / 队列成熟度用的是哪个日界?与租户时区一致吗? |
| **租户 = 1** | 读侧每个函数"以 tenantId 收口"是声称,**去验**;`/api/track` 的租户"只认会话"也要验 |
| **渲染** | 埋点三 Tab 与 360 时间线**只有肉眼能看见**数字对不对 |
| **故障** | 投递失败堆积、订阅者抛错、归档 job 挂掉,各是什么表现?**有信号吗** |
| **行为=良性** | `/api/track` 是浏览器直写口 —— 玩家能不能刷?白名单挡得住伪造的 type / path 吗? |
