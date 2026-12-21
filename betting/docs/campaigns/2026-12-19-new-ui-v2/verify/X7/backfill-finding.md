# X7 · 历史回补路径核实(任务卡 §2 第 1 项,先于改代码完成)

## 结论

**否 —— 历史回补今天没有在静默不查单,不是真缺陷。** 回补传给 D05 的 `now` 是定时任务这一次心跳开跑时的「此刻」,
不是被回补的那一天;被回补的那一天走的是另一个参数 `windowDate`。所以回补那一轮的 40 分钟时限与真实时钟一致,查单照常发生。

问题**不止时限**的迹象:没有发现。回补按 `windowDate` 取那一天的单(`windowOrders(tenant.id, adapter, windowDate)`),
取数不看 `now`;本单没有扩范围。

## 一路往上读(基点 `8dc9510`)

| 位置 | 传给下一层的「时刻」 |
|---|---|
| `scripts/worker.mjs:82` 每约 15 秒请求 `/api/internal/jobs` → `src/app/api/internal/jobs/route.ts:28` `runDueJobs()` | 不传 → `src/lib/scheduler.ts:1142` 默认 `now = new Date()`(这次心跳开跑的此刻) |
| `src/lib/scheduler.ts:1172` `await job.run(now)` | 同一个 `now`,同一次心跳里所有到期任务**共用** |
| `src/lib/scheduler.ts:414` `run: (now) => runReconBackfillJob(now)` | 原样 |
| `src/lib/reconBackfill.ts:319` `runReconBackfillTick(now, opts)` | 原样 |
| `src/lib/reconBackfill.ts:246` `const day = nextBackfillDay(job)` | **被回补的那一天**(过去的日子)—— 单独一个变量 |
| `src/lib/reconBackfill.ts:272` `runD05ForTenantChannel(tenant, target.channel, day, 'BACKFILL', { now, … })` | `windowDate = day`(过去),`now` = 心跳此刻 |
| `src/lib/fiatRecon.ts:362-363`(修前)`startedAt = opts.now`;`newFiatQueryBudget(startedAt)` → `deadlineAt = 心跳此刻 + 40 分钟` | 与真实时钟一致,不会一开跑就「到点」 |

其余调用方:`reconCircuitBreakActions.ts:146/152/164/170` 不传 `now`(= `new Date()`);后台接口 `src/app/api/admin/reconciliation/backfill/route.ts` 只发起 / 取消 / 列表,不直接跑执行器。

## 实测(betting_test · 自建租户 · 修前)

用真实回补入口跑 `scripts/e2e-recon-backfill.ts`(服务层;租户 `e2e-t9c-*` 由脚本自建并 `trackTenant`,跑完逐表回查为 0)。
执行器入口 `runReconBackfillTick(new Date(), { onlyTenantIds })` 与生产同一语义(传此刻),回补的是 **2026-08-04**(距今四个多月,远超 1 小时)。

原文(`verify/X7/backfill-before.log`,EXIT=0):
```
✓ ⑧回补的查单存证按 BACKFILL 落 — 1
✓ 法币推一次:FW2 这一天跑完 → 已完成 1 / 1 — {"f1":{…,"windowDate":"2026-08-04",…
✓ 法币:D05 这一天多一行 BACKFILL 结论
✓ 法币:回补重新查单(桩按这张单的单号多收到 1 次) — 2 → 3
✓ 收尾:夹具租户本身也删干净了 — 0
全部通过
```
- 查单存证行数:回补轮次下 1 行(> 0);通道桩按那张单的单号多收到 1 次查单 —— 这一轮**查了单**,没有被跳过。
- 对照:同一机理下「传入过去时刻」会整轮跳过,见 D05 E2E 修前 ⑧e / ⑧f / ⑧i 三条红(`verify/X7/d05-before.log`,`nowT = 2026-10-02T02:00:00Z`)。

## 仍然碰得到的一处(本单一并修掉,不扩范围)

同一次心跳里所有到期任务共用开跑时的 `now`(`scheduler.ts:1142/1172`)。若排在前面的任务合计跑满 40 分钟,
轮到 D05 定时轮(`scheduler.ts:376`)或回补(`:414`)时,按 `now` 起算的截止已经过了 —— 那一轮同样整轮不查单,
只写「本轮复核到达时间上限,下一轮接着查」(回补那一天会被记成「跑完」、结论为核不了)。这是**代码推导**,
本机没有构造出「前序任务跑满 40 分钟」来实测,也没有生产数据说明它发生过。本单把时限改成只按这一轮真实耗时算之后,
这种情形也不再出现。
