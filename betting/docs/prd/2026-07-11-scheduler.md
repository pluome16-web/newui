# PRD · 通用定时调度器(in-process job registry)

> 状态见 `product-architecture.md` / `CHANGELOG.md`,本 PRD 定稿即冻结。

## 元信息
- 编号/日期:2026-07-11
- 负责人:平台后端
- 状态:已交付(2026-07-11,见 CHANGELOG;定稿即冻结)
- 关联模块:`risk.ts`、`cashback.ts`、`bonus.ts`、`api/internal/watch`、`scripts/watch-chain.mjs`、`SystemState`

## 0. 关联与复用(防"另起一套")

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `maybeRunRiskSweeps()`(risk.ts,SystemState `risk:lastSweep` 自节流) | **收编** | 把这个"每 tick 调、约一天跑一次"的私有节流模式**上升为通用调度器**;风控巡检改为注册成一个 job,删掉 `maybeRunRiskSweeps` 的私有节流 |
| `/api/internal/watch` tick(扫链/确认出款,已由 worker 每 15s POST) | **复用载体** | 调度器搭在现有 tick 上跑,不新增进程/端口/密钥;tick 内 `maybeRunRiskSweeps()` 一行换成 `runDueJobs()` |
| `scripts/watch-chain.mjs`(15s 轮询 worker,`WATCH_TICK_SECRET`) | **复用** | 无需改动,已经是常驻心跳源 |
| `SystemState{key,value,updatedAt}`(心跳/节流已在用) | **复用** | 每个 job 一行 `cron:<key>`,`updatedAt` = 上次跑,`value` = 上次结果 JSON;原子认领防并发重跑 |
| `settleCashback(tenantId, now)`(cashback.ts,每租户) | **复用** | job 遍历 ACTIVE 租户逐个调;函数本身幂等(unique sourceRef) |
| `expireUserBonuses(tenantId,userId)`(bonus.ts,惰性按用户) | **扩展** | 新增批量 `expireDueBonuses()` 扫全表到期 ACTIVE grant,复用 `forfeitGrantInTx` chokepoint;惰性入口保留(读时仍精确) |
| `runRiskSweeps()`(risk.ts,已遍历全租户) | **复用** | job 直接调,内部已是幂等-ish |

> 判据:三处"手动结算 / 惰性过期 / ad-hoc 巡检"合并到同一个 job registry,不各留一套节流。

## 1. 背景与问题
返现只能运营手点结算、奖金只在被读到时才过期、风控巡检塞在扫链 tick 里用私有 SystemState 节流 —— 三个"该定时干的活"各写各的 hack。且未来六合彩开奖、AI 活动时间规则、画像批量计算都需要一个**统一、可自节流、可观测**的定时执行点。

## 2. 目标与非目标
- 目标:一个进程内 job registry,`runDueJobs()` 在现有 watch tick 上被调用;每个 job 声明 `intervalMs`,SystemState 原子认领防并发重跑,记录上次运行/结果/错误;首批注册 `cashback-settle`、`bonus-expire`、`risk-sweep`。
- **非目标**:不引入 cron/队列中间件(BullMQ/Redis);不做分布式多 worker 选主(当前单 worker,认领用 SystemState 原子 update 已够);不做每租户不同调度周期的 UI 配置;**不碰**六合彩/规则引擎(缓做)。

## 3. 功能与规则
- Job 形态:`{ key, intervalMs, run(): Promise<unknown> }`。`run` 幂等、自吞错(单 job 失败不影响其它)。
- 认领(防并发/多实例重跑):`SystemState.updateMany({ where:{ key, updatedAt<threshold }, data:{value:'running'} })`,`count===1` 才算抢到;行不存在则 `create`(首跑)。`@updatedAt` 自动推进 = 下次到期基线。**先认领再执行**,认领即占坑。
- 结果:跑完写回 `value = JSON({ ok, ranAt, ...摘要 or error })`(String 存 JSON);失败也写回,便于服务页/排障读。
- 首批周期:`cashback-settle` 每 1h(遍历 ACTIVE 租户 → `settleCashback`);`bonus-expire` 每 10min(`expireDueBonuses`);`risk-sweep` 每 ~20h(`runRiskSweeps`,沿用原节流量级)。
- 角色:纯后台机器对机器,无玩家/后台 UI 入口(观测走既有 services/recon 心跳页,后续可加)。

## 4. 验收标准
- [ ] tick 连续多次调用,job 仅在到期后各跑一次(认领生效,不重复结算/过期)。
- [ ] `cashback-settle` 对到期周期结算,重复 tick 幂等(unique sourceRef 不双发)。
- [ ] `bonus-expire` 把 `expiresAt<=now` 的 ACTIVE grant 过期(账本 BONUS− / EXTERNAL+,和为 0),未到期不动。
- [ ] `risk-sweep` 仍每约一天一次,行为与原 `maybeRunRiskSweeps` 等价。
- [ ] 隔离:cashback 遍历以 `tenantId` 作用域;过期扫描按 grant 自带 tenantId,不跨租户串。
- [ ] 单个 job 抛错被吞,不影响其它 job 与扫链/出款 tick。

## 5. 影响模块 / 改动点
- [ ] 数据模型:**无 schema 改动**(复用 SystemState)。
- [x] 服务 `src/lib/scheduler.ts`(新增):registry + `runDueJobs()` + 认领。
- [x] `src/lib/bonus.ts`:新增 `expireDueBonuses()` 批量过期(复用 `forfeitGrantInTx`)。
- [x] `src/lib/risk.ts`:`maybeRunRiskSweeps` 保留导出但改为薄封装/或直接由 scheduler 注册 `runRiskSweeps`;删除其在 tick 的直接调用。
- [x] 接口 `src/app/api/internal/watch/route.ts`:`maybeRunRiskSweeps()` 一行 → `runDueJobs()`。
- [ ] 连带项:无 ledger reason 新增(复用 bonus_expire / cashback);无枚举。
- [ ] 文档:`flows.md`(返现/奖金改"定时+惰性双保险")、`decisions.md`(ADR 收编 ADR-12「无 cron」的更新)、`product-architecture.md`(cashback 自动结算/奖金过期标 done)、`modules.md`(新 lib)、`CHANGELOG.md`。

## 6. 数据 / 隐私 / 合规
无新增敏感数据;调度只跑既有资金 chokepoint,金额一律 BigInt 经 postJournal。

## 7. 风险与回滚
- 风险:并发 tick 重复结算 → 认领用原子 `updateMany` count 判定挡住;job 抛错 → 各自 try/catch 吞。
- 回滚:纯新增 + 一行替换,删 `runDueJobs()` 调用即回到手动/惰性,无迁移不可逆。

## 8. 测试要点
- `betting_test`:构造到期 CASHBACK 活动 + 有净亏用户 → 连跑两次 tick,只结算一次;构造 `expiresAt` 过去的 ACTIVE grant → tick 后变 EXPIRED 且账本平;typecheck + 16 单测 + build + docs:check 绿。

## 9. 定稿前自查
- [x] 正确性/资损:认领原子(updateMany count),job 幂等(cashback unique sourceRef / 过期走 chokepoint),失败吞错不阻断资金 tick。
- [x] 与既有模块重叠:收编 `maybeRunRiskSweeps` 私有节流,不再各写一套;cashback/expire 复用既有函数。
- [x] 改动点连带:无 schema/枚举/zod 连带;仅一行 tick 替换 + 两个 lib。
- [x] 边界/失败/权限/隔离:tick 仍受 `WATCH_TICK_SECRET`;遍历带 tenantId;单 job 失败隔离。
