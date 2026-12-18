# T03 · 逐注事件减负:订阅者声明收不收「彩票逐注」,扇出按声明判定

> 战役「六合彩结算吞吐与可续跑」第 3 单(**C 档**:改全站事件投递的扇出,读者是返水与营销活动这两条发钱链路)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`;PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` **§3.2**(开工先读 §1、§2 的 G4、§3.2、§4 里 G4 / G4 补 / 投注类活动 / 深回填四条、§10 第三行)。
> 落实的裁决:**D-283**(PRD 写于推广返佣改造之前,**凡 PRD 里写 `referral-commission` 的地方,一律按下文执行**)· **D-285**(PO 定照做)。
> **从 master 起分支**(`3bef6fac` 或更新),在自己的 worktree 里干活。与 T02(压测脚本)同时在跑,两单不碰同一个文件。

## 1. 背景

每一笔下注结算都会写一条事件(`bet.settled`),再按订阅了这个事件类型的订阅者,各写一行投递任务到全站共用的投递队列(`EventDispatch`)。队列每 15 秒一轮、每轮最多 200 行、逐行串行 —— 上限约每分钟 800 行。

六合彩每张注单结算时也发一条 `bet.settled`(载荷里 `result.drawId` 存在,下称「彩票逐注事件」)。订阅 `bet.settled` 的现在有两个:
- `promo-executor`(营销活动执行器):**要收**。PO 定彩票注单照旧计入投注类活动(Q2′=A);
- `rebate-accrual`(实时返水):**收到就直接跳过**。六合彩的返水按期、按玩法在 `lottery.settled` 里算,逐注这一行纯空转。

所以一期 5 万注会往全站队列里塞 5 万行白跑的任务,按上限约排一个小时,期间全站的实时返水、投注类活动奖励都排在它们后面。本单要做到:**彩票逐注事件只给声明「收」的订阅者写投递行**,并且补漏和深回填不会把省掉的行补回来。

(PRD 原文写的是「每注 3 行、空转 2 行,`referral-commission` 与 `rebate-accrual` 声明不收」。推广返佣的逐局订阅者已于 2026-09-17 删除,改为次日按天结算(提交 `a5b32448`),所以现状是 2 行、空转 1 行,声明不收的只有 `rebate-accrual`。裁决 D-283。)

## 2. 范围 + 明确不做

### A · 声明 + 纯判定
- `src/lib/promoDispatch.ts` 的 `Subscriber` 加一个声明字段,表达「收不收彩票逐注事件」。字段名、取值你定(回报里写「我选了 X,因为 Y」)。
- **注册校验**:订阅了 `bet.settled` 的订阅者**必须显式声明**(不许用默认值糊过去),在 `registerSubscriber` 里校验,不声明就抛。没订阅 `bet.settled` 的不必声明。
- `src/lib/promoSubscribers.ts`:`promo-executor` 声明收;`rebate-accrual` 声明不收。
- 新建纯模块(建议 `src/lib/dispatchFanOutSpec.ts`;**无 IO、不挂 `server-only`**,能被单测直接 import):
  - 判定「这条事件是不是彩票逐注事件」:`bet.settled` 且载荷 `result.drawId` 存在。**全仓只许这一份** —— `rebate-accrual` handler 里现有的那句 `(p.result as …)?.drawId` 判断改成调它;
  - TS 判定:给定事件类型、载荷、订阅者列表 → 返回应写投递行的订阅者;
  - **SQL 片段**:给补漏端和深回填用的「排除彩票逐注事件」条件,**与 TS 判定从同一份声明生成**。

### B · 四处出口只调它(PRD 点名的四处,少一处就是静默失效)
| 出口 | 位置 | 要做的 |
|---|---|---|
| 写入端 | `src/lib/analyticsEvents.ts` `insert`(:39,扇出在 :54) | 改调 TS 判定 |
| 补发写入端 | 同文件 `emitForBackfill`(:67,扇出在 :77) | 改调 TS 判定(今天不补发彩票逐注,但签名与声明改了必须一起改) |
| 补漏端 | `src/lib/promoBackfill.ts` `dispatchBackfillSweep`(:208) | **在 SQL 里**排除,不许查出来再在内存里过滤 |
| 深回填 | 同文件 `backfillSubscriberFrom`(:245) | 同上 |

⚠️ 补漏端为什么必须在 SQL 里排除:补漏每轮每个(类型 × 订阅者)只取 500 行(`LIMIT_PER_TYPE`,:30),游标照样前进。内存过滤的话,大期次的彩票逐注事件会永久占满这 500 个名额,真正漏掉的事件被挤掉、从此补不回来,而且零报错。

### C · 存量兜底保留
- `rebate-accrual` handler 里「彩票逐注跳过」**保留**(改成调纯模块的判定即可):它兜的是上线前已写下、还没跑完的存量投递行。
- 收敛条件(上线后投递队列里「彩票逐注 + `rebate-accrual`」的待处理行为 0 就可以删这句跳过)写进 `docs/roadmap.md` 任务池一行 —— **本单不删**。

### D · 文档
- `docs/roadmap.md`「事件投递吞吐」那一行里「自研 / 三方每注约 3 行投递」的推算,按现状核一遍改掉(D-283 ③):推广逐局订阅者删除后是几行、临界点随之是多少,**你按代码数、写出取证**,别照抄本单的数。另加 C 那一行。
- `docs/flows.md` 事件投递相关段落写明「扇出按订阅者声明判定、彩票逐注只投给声明收的订阅者、补漏与深回填同一口径」。

### 明确不做
- 不改事件类型、不改 `bet.settled` 的载荷结构、不改 `lottery.ts`(批量写入是 T04 的事)。
- 不做「按租户有没有生效活动决定写不写投递行」(PO Q6=A 明确不做:静默少发风险)。
- 不改投递队列吞吐本身(另立「事件投递吞吐」)。
- **不新建 E2E 脚本**:用例加进既有脚本(见 §3)。T02 同时在改 `scripts/dbScriptScopes.ts`,新建脚本就要登记它,会撞;真加不进去就停下来报。
- **不改 `prisma/schema.prisma`,本单不新增模型、不加列**。
- 不写 `docs/CHANGELOG.md`(指挥官写)、`docs/features.gen.py`(不是新功能)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/promoDispatch.ts`:声明字段 + 注册校验 |
| 2 | 新纯模块(TS 判定 + SQL 片段 + 彩票逐注判定)+ 单测 `test/dispatchFanOutSpec.test.ts`(名字可改) |
| 3 | `src/lib/promoSubscribers.ts`:两个订阅者的声明;handler 跳过改调纯模块 |
| 4 | `src/lib/analyticsEvents.ts` 两处 · `src/lib/promoBackfill.ts` 两处接入 |
| 5 | E2E 用例(加进既有脚本):G4 · G4 补 · 深回填 · 投注类活动照旧触发 |
| 6 | 守卫:四处出口只调纯模块;SQL 片段与 TS 判定同样例一致 |
| 7 | `docs/roadmap.md` · `docs/flows.md` |
| 8 | 证伪留档 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t03/*.log`(不 `git add -f`)+ `证伪摘要.md`(进 git) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 投递段 |
| 新增模块 / 新文件落点 | ✅ | 新纯模块 → `npm run docs:sync` 重生成 `docs/modules.md` 的 AUTO 块(别手写计数) |
| 新增功能 / 阶段推进 | ❌ | 不是新功能;若 `docs/product-architecture.md` 有写「每注几行投递」的句子,顺手改(指挥官开工时跑 `grep -n "每注.*行投递\|逐注.*投递" docs/product-architecture.md` 为空;你再用宽一点的 `grep -n "投递"` 核一遍) |
| 已实现功能 → 功能清单 | ❌ | 同上 |
| 充值 / 提现 / 账本 / 隔离逻辑(`src/lib/*`) | ❌ | 不碰资金写入与隔离口径;`.claude/rules/*` 不改 |
| 「加功能要动哪几层」 | ✅(条件)| 若 `docs/change-map.md` 有「加订阅者」一行,补「订阅 `bet.settled` 须声明收不收彩票逐注」 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| 玩家侧规则 → 知识库 | ❌ | 玩家可见口径不变 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `3bef6fac`,2026-09-18,指挥官逐条核过)

```
① 订阅者接口与注册校验(src/lib/promoDispatch.ts)
$ grep -n "export interface Subscriber" -A 14 src/lib/promoDispatch.ts
30:export interface Subscriber {
32:  name: string;
36:  events: EventType[];
38:  mode: 'immediate' | 'batch';
40:  anchor: string;
42:  timeoutMs: number;
43:  handler: (ev: DispatchEvent) => Promise<void>;
$ grep -n "export function registerSubscriber\|export function subscribersFor" -A 3 src/lib/promoDispatch.ts
49:export function registerSubscriber(sub: Subscriber): void {
50:  if (sub.events.length === 0) throw new Error(`订阅者 ${sub.name} 未声明事件类型`);
64:export function subscribersFor(type: EventType): Subscriber[] {
65:  return [...REGISTRY.values()].filter((s) => s.events.includes(type));

② 现存订阅者(推广逐局订阅者已删,D-283)
$ grep -n "name: '\|events: \[" src/lib/promoSubscribers.ts
81:    name: 'referral-milestone',
82:    events: ['deposit.credited'],
116:    name: 'promo-executor',
123:    events: ['deposit.credited', 'bet.settled', 'round.settled'],
156:    name: 'promo-progress-draw',
157:    events: ['lottery.settled'],
181:      name: 'rebate-accrual',
182:      events: ['bet.settled', 'bet.placed', 'lottery.settled'],
$ grep -n "drawId) return" src/lib/promoSubscribers.ts
192:          if (p.kind !== 'inhouse' || (p.result as Record<string, unknown> | null)?.drawId) return; // 同上:彩票逐注跳过

③ 两处写入端扇出(src/lib/analyticsEvents.ts)
$ grep -n "subscribersFor" src/lib/analyticsEvents.ts
6:import { subscribersFor } from './promoDispatch';
54:  const subs = subscribersFor(type);
77:  const subs = subscribersFor(p.type);

④ 补漏与深回填的「查缺投递行」SQL(src/lib/promoBackfill.ts)
$ grep -n "LIMIT_PER_TYPE =\|export async function dispatchBackfillSweep\|export async function backfillSubscriberFrom\|NOT EXISTS" src/lib/promoBackfill.ts
30:const LIMIT_PER_TYPE = 500;
208:export async function dispatchBackfillSweep(
245:export async function backfillSubscriberFrom(sub: Subscriber, from: Date, to = new Date()): Promise<number> {
(两处 SQL 都是 WHERE e.type = ${type} AND occurredAt 窗口 AND NOT EXISTS (… d.subscriber = ${sub.name}),
 补漏那处 LIMIT ${LIMIT_PER_TYPE},深回填那处不限行)

⑤ 彩票逐注事件的载荷(src/lib/lottery.ts)
$ sed -n 727,733p src/lib/lottery.ts
(const betResult = buildLotteryBetResult({ drawId, issue, play, option, outcome });
 AnalyticsEvents.betSettled(tx, { … kind: 'inhouse', … result: betResult, roundId: b.id })

⑥ 可加用例的既有 E2E(都已在回归聚合器里)
$ grep -n "e2e-backfill\|e2e-lottery.ts\|e2e-promo-executor" scripts/test-rewards.mjs
109:  ['补漏 ×2 E2E', 'npx', ['tsx', 'scripts/e2e-backfill.ts']],
114:  ['L3 发放执行器 E2E', 'npx', ['tsx', 'scripts/e2e-promo-executor.ts']],
133:  ['六合彩结算 E2E', 'npx', ['tsx', 'scripts/e2e-lottery.ts']],
$ ls scripts/e2e-promo-bet-trigger.ts
(投注触发的营销活动 E2E,文件头写着要钉「深回填会给存量注单补投递行」)
$ grep -n "dispatch-cursor" scripts/e2e-backfill.ts
32:  await prisma.systemState.deleteMany({ where: { key: { in: ['promo-backfill:emit-cursor', 'promo-backfill:dispatch-cursor'] } } });

⑦ 已有的订阅者守卫
$ ls test | grep -i "subscriber\|dispatch"
subscriberAnchors.test.ts
```

## 4. 完成判据

### 先证明测量工具是对的(本单要数投递行数、要装守卫)
- [ ] 改之前在 `betting_test` 上结算一期 N 注,数出每注投递行数 = **2**(`promo-executor` + `rebate-accrual`)。数出别的数,先解释**数字差**再往下(可能是夹具没挂上订阅者、可能是数错了表)。

### 行为(PRD §4 四条,按 D-283 改过对象)
- [ ] **G4**:结算一期 N 注后,该期彩票逐注事件的投递行 = **N 行且全部是 `promo-executor`**;跑一轮补漏后仍是 N 行。
- [ ] **G4 补**:构造「窗口内 600 条彩票逐注事件 + 1 条真正漏投的自研事件」,补漏一轮后那条自研事件有投递行(证明彩票逐注没占 500 个名额)。⚠️ `betting_test` 是共用的,T02 同时在上面造 5 万注;补漏扫的是**全租户**的时间窗 —— 窗口和人群要你自己圈定,别让别的会话的事件进窗口(L-138)。
- [ ] **深回填**:对 `rebate-accrual` 调一次 `backfillSubscriberFrom`,覆盖一期彩票逐注事件的时间段,**新增投递行 = 0**;同一时间段里的自研事件照常补。
- [ ] **投注类活动照旧触发**:配一条不限游戏的投注结算活动,彩票注单结算后照旧发放(Q2′=A)。
- [ ] 注册校验:订阅 `bet.settled` 而不声明 → 注册时抛,报错点名订阅者名。

### 守卫与证伪(**两个方向都要断**,每份报错要点名被拆的那一项,≥ 6 份)
- [ ] **四处出口逐处各钉一条**(不许合成「至少一处调了」,纪律 ②⁷):把任一处改回 `subscribersFor` 全量扇出 → 该处那条红。
- [ ] **SQL 片段与 TS 判定一致**:同一组样例载荷(至少含:彩票逐注 / 非彩票 `bet.settled` / `round.settled` / `lottery.settled` / `result` 为 null / `result` 里没有 `drawId`)同时喂 TS 单测与 `betting_test` 真库查询,结论逐条相同;把 SQL 片段改成只看 `e.type` → 真库那条红。
- [ ] **补漏在 SQL 里排除**:把排除挪到查出来之后的内存过滤 → G4 补那条红(不是 G4 那条)。
- [ ] 彩票逐注判定全仓只一份:在任一订阅者里另写一份 `?.drawId` 判定 → 红。
- [ ] 注册校验:删掉校验 → 红;构造一个订阅了 `bet.settled` 却没声明的订阅者 → 红。
- [ ] 证伪在自己的 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ)。

### 隔离与裸 SQL
- [ ] 改前、改后各跑一次 `node scripts/scan-rawsql-tenant.mjs`,两处补漏 SQL 的档位不变(输出留档);若落到需登记档,按 `.claude/rules/multi-tenant-isolation.md` 自检 7 处理,改 `scripts/rawSqlTenantScopes.mjs` 前先停下来报(不在本单触碰面)。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`。
- [ ] 改动的三个 E2E 脚本各自单独跑一次 `EXIT=0`(输出留档)。

## 5. 文件触碰面

- 写:`src/lib/promoDispatch.ts` · `src/lib/promoSubscribers.ts` · `src/lib/analyticsEvents.ts` · `src/lib/promoBackfill.ts` · 新纯模块(`src/lib/` 下)· `test/` 下新测试文件与 `test/subscriberAnchors.test.ts`(若注册接口变化需要跟改)· `scripts/e2e-backfill.ts` · `scripts/e2e-lottery.ts` · `scripts/e2e-promo-bet-trigger.ts`(用例加在哪几个由你按用例归属定,只限这三个)· `docs/flows.md` · `docs/roadmap.md` · `docs/modules.md`(只经 `docs:sync`)· `docs/change-map.md`(条件)· `docs/product-architecture.md`(条件)· `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t03/`
- **不碰** `src/lib/lottery.ts`、`prisma/`、`scripts/dbScriptScopes.ts`、`scripts/test-rewards.mjs`、`scripts/rawSqlTenantScopes.mjs`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- C 档:动手前过一遍 `.claude/rules/change-discipline.md`,在回报第 ① 段列「这次验证把什么恒定住了」(至少想一下:并发 = 1 · 共享库上别人的事件 · 存量投递行)。**改了写入点,先列消费方**:投递行的读者是 `dispatchPendingBatch` / `dispatchImmediate` / 服务状况页的投递统计,逐个确认不受影响。
- 隔离:`.claude/rules/multi-tenant-isolation.md`。补漏 SQL 本来就是跨租户的,别给它加 `tenantId` 条件改变语义。
- 金额:本单不碰金额;E2E 里断言发放金额用 BigInt。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;合入排在 T02 之后(基线要量改之前的每注 2 行)。
- 关卡验收(收口时一次,D-282 ④)复验 PO 验收清单第 5 条(投注类活动照旧计入彩票)。

# 【自动派单模式 · 指挥官追加,子代理必读】
- 你是指挥官 spawn 的执行子代理,在独立 worktree 里干活;主工作树与别人的分支一个字节都不碰。
- 遇到 CLAUDE.md 第 0 步「必须问」的五类(范围 / 归属 / 口径 / 与既有冲突 / 真金)—— **停下来**,
  把问题(选择题 + 你的推荐)和已完成的部分一起写进回报,**不许猜一个默认值往下做**。
  能从文档或先例推断的照旧自己定,回报里写「我选了 X,因为 Y」。
- 交付物在本 worktree 里**提交到当前分支**(只 add 自己动过的路径,禁 -A);**不合并、不推、不动 master**。
- **worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
  `node_modules` 是从主树软链过来的**共享**目录,`generate` 会把共享 Prisma 客户端改成你这个分支的形状;
  `db push` 会把你分支的 schema 推进**两个共享数据库**,别的子代理的 schema 当场作废。
  改了 `prisma/schema.prisma` 的任务:只改文件 + 写守卫,**不 push、不 generate**,在回报第 ① 段
  写明「schema 有改动,等指挥官合并后统一 push」。单测里需要新字段的类型时用 `as` 断言过渡并注明。
- **验证用 `npm run typecheck` / `npm test`,各占一次命令调用,不直接调 tsc / tsx**:两者过本机重活闸
  (同一时刻只跑一件,别的会话在跑就排队)。**退出码 75 = 排队超时、命令没有运行**,稍后重跑,不是红。
- 回报固定五段,少一段按未完成处理:
  ① 做了什么(文件级)· ② 物证(判据输出末行 EXIT= · 证伪留档路径,每份末行 EXIT=1)·
  ③ 停下来的问题(没有就明写「无」)· ④ 未做的与原因 · ⑤ 自曝(没有就明写「这轮没有」)。
  指挥官只核物证,不信自述。
