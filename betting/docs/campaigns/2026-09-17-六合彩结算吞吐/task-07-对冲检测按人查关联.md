# T07 · 对冲刷佣检测按人查关联:查询与内存不再随「押对立两面的玩家对数」增长,告警结果不变

> 战役「六合彩结算吞吐与可续跑」第 7 单(**C 档**:风控检测的查询形状 + 结算收尾耗时;不动钱,但改的是一条风控信号)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`;修前基线 `docs/inventory/bench-2026-09-18-lottery-settle.md`(**先读第一节第 4 条与第六节**)。PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` §2 非目标、§10 第一行原把这件事列为「接受的风险、位置不动」—— **PO 2026-09-18 翻案,本战役做**(裁决 **D-294**);「位置不动」这半仍然成立:本单**只改查询形状,不挪它在结算收尾里的位置**。
> **从 master 起分支**(`8e35bcd4` 或更新;T06b 已随 `b72e093b` 合入,它改过 `risk.ts`:大奖阈值抽成 `bigWinVerdict`、`raiseFlag` 加了可选事务客户端 —— 下面取证里的行号以你开工时再 grep 为准),在自己的 worktree 里干活。本批只有这一单。
> ⚠️ 另有一份待 PO 审的 PRD `docs/prd/2026-09-18-tenant-guard-id-in.md`(别的会话,未合 master)将来要改 `risk.ts` 里一处「按一组 id 查」的写法;**本单不管它**,只要你新写的查询都带租户条件即可(每条查询带 `tenantId`,不要写成只按一组 id 查)。

## 1. 背景

六合彩一期结完、期次标成「已开奖」后,结算收尾会跑一次**对冲刷佣检测**:找出「两个已关联的账户在同一期押了互为对立面的两面盘」—— 必有一输一赢,输的一方照常给推广人产生佣金,合计只亏庄家边际却换来一笔返佣。

现在的写法有两层规模问题(修前基线实测 5 万注均匀组:这一段约 20 万次查询,占整期结算查询的 43%;1 千 → 1 万注时收尾查询涨 46 倍):
1. `findHedgePairs` 对每个(玩法, 选项)把两面的玩家**两两配对**,量级相当的全放进一个数组 —— 组合数是「押大的人数 × 押小的人数」。两面盘各两万人时就是四亿次组合、候选对可以上亿,**先撑爆的是内存**;
2. 然后**逐对**调 `linkedAccounts(userA)`(每次约四次查询)和 `usernamesOf`。而 `linkedAccounts` 的结果**只取决于 userA 这一个人** —— 同一个人出现在几千对里,就被重复查几千遍。

它跑在每分钟一次的 `lottery-tick` 里(结算的唯一入口),大期次时整段顶在 T05 的每轮预算之外。

本单的正确改法是**换遍历方向**:按人遍历 —— 对一面的每个玩家,**查一次**他的关联账户集合,再到对立面里**只看这些人**,量级判据照旧。查询次数随「玩家数」涨,内存随「关联账户数」涨,**告警结果集合与改前相同**。

## 2. 范围 + 明确不做

### 做
- `src/lib/lotteryHedge.ts` / `src/lib/risk.ts` 的 `evaluateLotteryHedge`:改成按人遍历。
  - 每个玩家的 `linkedAccounts` **本次调用内只查一次**(缓存);`usernamesOf` 同理不逐对查。
  - 判据**逐条不变**:只看两面盘(`HEDGE_PLAYS`)· 同一人押两面不算 · 按(玩法, 选项)聚合每人下注额 · 量级相当(较小一边 ≥ 较大一边的 `minRatioPct`%)· 必须「已因同 IP / 同提现地址判定关联」· 标记 `type: 'hedge_betting'`、`HIGH`、24 小时去重 · `detail` 字段与文案逐字不变 · 通知运营 best-effort。
  - **「关联」的方向**:现在是「userB ∈ linkedAccounts(userA)」,只查一个方向,而哪个人当 userA 取决于遍历顺序。**先证明这个判定是对称的**(读 `linkedAccounts` 的三个信号:同 IP[+UA] 会话 · 同提现地址 · 推广关系只加标不扩集合),写进回报;**若存在不对称的情形,停下来报**(选项:按任一方向判 = 告警可能变多 / 保持现在的方向 = 要复刻遍历顺序),不许自己挑。
  - 判定逻辑抽成**无 IO 的纯函数**(输入:注单 + 一个「查某人关联集合」的函数),单测直接喂。
- **等价性证明**:保留原 `findHedgePairs` 作为对照(或在测试里保留一份原实现),用**构造的随机注单 + 随机关联关系**(多组种子,含同一人多笔、同一人押两面、量级边界、一个人与多人关联)比对新旧两种算法的**告警集合**(被标记的玩家集合 + 被报出的对)逐一相等。
  - ⚠️ 已知的一处可能差异:同一个玩家出现在多对里时,24 小时去重只让他的**第一对**写进标记的 `detail`,新遍历顺序可能让「第一对」换成另一对。若有这种差异,**在回报里列出**并说明是否可接受;能用确定的遍历顺序消除就消除。
- **规模对照**:用 `scripts/bench-lottery-settle.ts`(只运行,不改)复测,在基线报告第七节追加一列,报**收尾那一段的查询数**改前改后(1 千 / 1 万 / 5 万注)与增长比值;**只报同机结构,不下时间结论**。
- `docs/roadmap.md` 任务池加一行(D-294 ②):「六合彩结算批内『按人 × 玩法』的打码 / 经验 / 入账那部分,每批约 700 次查询、玩家分散时近乎每注一次(基线报告第四节);**本战役不做**,挂在上线后『1 万注两分钟』的演示环境观测上,超时再立项」。写明出处(基线报告路径 + D-294)。
- `docs/flows.md` 六合彩收尾那句提到对冲检测的地方,若写了「逐对」之类的实现描述,改成新写法;没有就不动。

### 明确不做
- **不改检测的位置**(仍在 `settleDraw` 收尾、`finalizeDraw` 抢占赢家那一支,best-effort,失败不回滚)、不做可续跑(PRD §10 这一半仍是接受的风险)。
- 不改判据、不改阈值与比例、不改告警文案与 `detail`、不改 `linkedAccounts` 的三个信号本身(多账户检测 `evaluateMultiAccount` 也在用它)。
- 不改结算、作废、冲正、结算后效果的任何写法。
- **本单不新增模型、不加列**,不碰 `prisma/`。
- 不写 `docs/CHANGELOG.md`(指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/lotteryHedge.ts` · `src/lib/risk.ts`:按人遍历 + 本次调用内缓存 |
| 2 | 纯函数单测 + **新旧算法等价性测试**(多种子构造数据) |
| 3 | E2E:`betting_test` 上一期,两对关联账户押对立面(一对量级相当、一对不相当)+ 一对不关联的押对立面 → 恰好前一对被标记、各一条;重跑不重复标(加进 `scripts/e2e-lottery.ts`) |
| 4 | 基线报告追加一列(收尾查询数改前改后) |
| 5 | `docs/roadmap.md` 一行 · `docs/flows.md`(条件) |
| 6 | 证伪留档 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t07/*.log`(不 `git add -f`)+ `证伪摘要.md`(进 git) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅(条件)| `docs/flows.md` 有实现描述才改;无账本副作用 |
| 新增模块 / 新文件落点 | ✅(条件)| 新建 `src/lib` 文件才 `npm run docs:sync` |
| 新增功能 / 阶段推进 | ❌ | 功能不变 |
| 已实现功能 → 功能清单 | ❌ | 不变 |
| 充值 / 提现 / 账本 / 隔离逻辑(`src/lib/*`) | ❌ | 不碰资金;每条查询仍带租户作用域 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| 计划 / 任务池 | ✅ | `docs/roadmap.md`(D-294 ②) |
| 测量产出落文件 | ✅ | 基线报告追加一列 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `803a7b01`,2026-09-18,指挥官逐条核过;T06b 会改 `risk.ts`,**派单时行号以你开工时的 master 为准,自己再 grep 一次**)

```
① 配对(src/lib/lotteryHedge.ts)
$ grep -n "HEDGE_PLAYS =\|export function findHedgePairs\|DEFAULT_MIN_RATIO_PCT =" src/lib/lotteryHedge.ts
37:export const HEDGE_PLAYS = ['liangmian'] as const;
(DEFAULT_MIN_RATIO_PCT = 50)
82:export function findHedgePairs(bets: readonly HedgeBet[], minRatioPct = DEFAULT_MIN_RATIO_PCT): HedgePair[] {
(按 (play|option) 聚合每人金额 → 对每个 key 取对立面 → for userA of sideA · for userB of sideB 双重循环,
 pairKey = [play, ...[userA,userB].sort()] 去重,量级相当的 push 进 out)

② 逐对查关联(src/lib/risk.ts)
$ grep -n "export async function evaluateLotteryHedge\|^async function linkedAccounts\|^async function usernamesOf" src/lib/risk.ts
725:async function linkedAccounts(tenantId: string, userId: string, cfg: RiskRules['multiAccount']): Promise<{ accounts: string[]; ip: string | null; sharedAddress: boolean; selfReferral: boolean }> {
782:async function usernamesOf(ids: string[]): Promise<string[]> {
828:export async function evaluateLotteryHedge(args: { tenant: Tenant; drawId: string }): Promise<{ pairs: number; flagged: number }> {
(evaluateLotteryHedge:for (const p of pairs) { linkedAccounts(tenant, p.userA, cfg) → !accounts.includes(p.userB) 就跳过
 → usernamesOf([A,B]) → 两人各 raiseFlag('hedge_betting', HIGH, 24h 去重) → notifyOperators })
(linkedAccounts 三个信号:同 IP[+UA] 会话(窗口 cfg.windowDays)· 同提现地址(不限时)· 推广关系只加标不扩集合;
 detail 里的 sharedWithdrawalAddress 取的是 linkedAccounts(userA).sharedAddress —— 「A 与任何人共用过地址」,不是这一对)

③ 修前基线(docs/inventory/bench-2026-09-18-lottery-settle.md 第一节第 4 条)
收尾那一段:1 千 → 1 万注涨 46 倍;5 万注均匀组对冲检测约 20 万次查询,占整期结算 43%

④ 既有测试
$ grep -ln "hedge_betting\|evaluateLotteryHedge\|findHedgePairs" scripts/*.ts test/*.ts
test/auditFixes20260807.test.ts
test/riskTypeLabels.test.ts
(scripts/ 下没有对冲检测的 E2E)
```

## 4. 完成判据

### 先证明测量工具是对的
- [ ] 复测前先在**改之前的代码**上用同一脚本跑第 1、3 组,收尾查询数与基线报告对得上(报告写两轮间可差 ≤ 4 次);对不上先解释**数字差**。
- [ ] 等价性测试**先在旧实现上自比**一次(新旧都指向旧实现)必须全等,再换成新实现 —— 证明比对器本身不是恒真或恒假。

### 行为
- [ ] 等价性测试:≥ 20 个随机种子、每个种子含上述各种边界,新旧告警集合逐一相等(`detail` 里「第一对」的差异单独列出,见 §2)。
- [ ] E2E:关联且量级相当的一对被标记(两人各一条 `hedge_betting`,`detail` 字段齐全)· 量级不相当的一对不标 · 不关联的一对不标 · 重跑不重复标。
- [ ] 规模:基线报告追加列,收尾查询数随注数的增长从「超线性」变成近似「随玩家数线性」(报比值)。
- [ ] 既有 `e2e-lottery` 全部用例仍绿;`test/auditFixes20260807.test.ts` / `test/riskTypeLabels.test.ts` 仍绿。

### 守卫与证伪(**两个方向都要断**,每份报错点名被拆的那一项,≥ 5 份)
- [ ] 把缓存去掉(每次都查)→ 一条「同一玩家在一次检测里 `linkedAccounts` 只查一次」的守卫红(用计数的假查询函数喂纯函数)。
- [ ] 把量级判据的比较方向写反 → 等价性测试红。
- [ ] 把「同一人押两面不算」去掉 → 等价性测试红。
- [ ] 把关联判定改成「任一方向」(若你证明了对称,这条应当**不红**,如实留档说明)/ 改成「不查关联」→ 等价性或 E2E 红。
- [ ] 回退成两两配对的写法 → 一条钉「不许在两面玩家上做双重循环」的结构守卫红(或以规模上界的行为断言表达,你设计)。
- [ ] 证伪在自己的 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`。
- [ ] `scripts/e2e-lottery.ts` 单独跑一次 `EXIT=0`(留档)。

## 5. 文件触碰面

- 写:`src/lib/lotteryHedge.ts` · `src/lib/risk.ts`(仅 `evaluateLotteryHedge` 及它用到的缓存 / 查名字,不改 `linkedAccounts` 的信号)· `test/` 下新测试文件 · `scripts/e2e-lottery.ts` · `docs/inventory/bench-2026-09-18-lottery-settle.md`(追加一列)· `docs/roadmap.md` · `docs/flows.md`(条件)· `docs/modules.md`(条件,只经 `docs:sync`)· `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t07/`
- **不碰** `src/lib/lottery.ts`(检测位置不动)、`evaluateMultiAccount`、`prisma/`、`scripts/bench-lottery-settle.ts`(只运行)、`scripts/dbScriptScopes.ts`、`scripts/test-rewards.mjs`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 先读 `src/lib/CLAUDE.md`、`.claude/rules/multi-tenant-isolation.md`(每条查询带租户作用域)、`.claude/rules/change-discipline.md`(C 档:回报第 ① 段列「这次验证把什么恒定住了」—— 至少:玩家数与关联关系的分布 · 并发 = 1)。**改了写入点,先列消费方**:`hedge_betting` 标记的读者(风控告警页、首页动态、`riskTypeLabels`)。
- 告警文案不写 markdown(`test/noMarkdownLiterals.test.ts`),本单不改文案。
- **共享库**:`betting_test` 是多个会话共用的,E2E 人群由用例自建租户圈定;**不许清空任何全局表**(L-141),**不许自建一次性库**(L-142 待 PO 定)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;指挥官在合并提交上独立复跑 `e2e-lottery`。
- 关卡验收(收口时一次,D-282 ④)复验 PO 验收清单第 7 条(大期次结算期间其它定时任务不被整段堵住)。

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
