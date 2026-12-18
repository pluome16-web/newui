# T09 · 对冲告警里的玩家名按 A、B 对齐:详情与通知里「谁押了哪面」一眼对得上

> 战役「六合彩结算吞吐与可续跑」第 9 单(**A 档**:单文件的展示口径 —— 只改告警详情与通知文案里名字的先后,不改检测判据、不碰资金)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`。落实的裁决:**D-303**(PO 2026-09-18 选 A:按 A、B 对齐);来历见 **D-301 ⑥ 1)**。
> **从 master 起分支**(`09d4ad8d` 或更新),在自己的 worktree 里干活。与 T08 同时在跑,两单不碰同一个文件。

## 1. 背景

六合彩结完一期后,对冲刷佣检测会给「两个已关联的账户在同一期押了互为对立面」的一对玩家各建一条风控告警(`hedge_betting`),并通知运营。告警详情里并排放着三组东西:

- `sides`:两人各押的一面,**按 A、B 的顺序**;
- `amounts`:两人各押的金额,**按 A、B 的顺序**;
- `accounts`:两人的账号名,**按用户 id 升序**。

第三组的顺序和前两组不一样,所以运营在风控告警页看到的「第一个账号」不一定押的是「第一面」,可能把谁押了哪面读反。给运营的通知文案 `名字1 / 名字2 在同一期六合彩押了对立面(面A vs 面B)` 也是同一个问题。这是旧行为,战役 T07 重写检测时原样保留了(判据逐条不变),PO 定改成按 A、B 对齐。

## 2. 范围 + 明确不做

### 做
- `src/lib/risk.ts` 的 `evaluateLotteryHedge`:详情 `accounts` 改成 `[A 的名字, B 的名字]`,通知文案里的名字也按这个顺序,与 `sides` / `amounts` 逐位对应。
- 把「一对 → 告警详情」的拼法抽成**无 IO 的纯函数**(放 `src/lib/lotteryHedge.ts`,输入:这一对 + 「id → 名字」的映射),`evaluateLotteryHedge` 调它;单测直接喂。
- **名字取不到的情形**(账号被删、查询没带回)今天是直接从数组里过滤掉,于是数组可能只剩一个名字、与 `sides` 错位。改成固定两个位置,取不到的那一位放一个明确的占位(你定写什么,回报里写「我选了 X,因为 Y」)—— **位置永远对齐**比「看起来整齐」要紧。
- 改后在后台「风控告警」页看一眼这类告警的详情显示(见 §4 实机)。

### 明确不做
- **不改检测判据**、不改谁当 A(由检测结果决定)、不改 `sides` / `amounts` / `sharedWithdrawalAddress` / `why` 等其余字段、不改标记类型与严重度、不改 24 小时去重。
- 不改「一次检测里可能多通知运营」那个旧行为(D-301 ⑥ 2),已进任务池,由 T08 写)。
- 不改 `src/app/admin/risk/` 的页面代码(详情由页面通用渲染,本单只改数据的顺序)。
- 不改 `usernamesOf`(另一条线在改它的签名,分支 `claude/youthful-shirley-0b1da2`,未合 master)。
- 不碰 `scripts/e2e-lottery.ts`(T08 正在改);**本单不新增模型、不加列**,不写 `docs/CHANGELOG.md`(指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/lotteryHedge.ts`:拼告警详情的纯函数 |
| 2 | `src/lib/risk.ts`:`evaluateLotteryHedge` 改调它;通知文案名字顺序对齐 |
| 3 | 新测试文件(纯函数单测 + 接线守卫) |
| 4 | 实机记录 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t09/实机记录.md` + 证伪留档 `verify/t09/*.log`(不 `git add -f`) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 |
| 新增 / 改业务流程或账本副作用 | ❌ | 只改告警详情里名字的先后 |
| 新增模块 / 新文件落点 | ❌ | 不新建 `src/lib` 文件 |
| 新增功能 / 阶段推进 | ❌ | 无 |
| 新增 / 改后台页面 | ❌(页面不改,只实机看一眼) | — |
| 新 npm 脚本 / 运维动作 / env | ❌ | 无 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `09d4ad8d`,2026-09-18,指挥官逐条核过)

```
① 详情与通知的拼法(src/lib/risk.ts,evaluateLotteryHedge 内)
$ grep -n "orderBy: { id: 'asc' }\|const namesOf\|const names = namesOf\|sides: \[p.optionA, p.optionB\]\|amounts: \[p.amountA\|names.join(' / ')" src/lib/risk.ts
(namesOf:按 rankOf(用户 id 升序)排序,取不到名字的 id 被 filter 掉;
 detail:sides: [p.optionA, p.optionB] · accounts: names · amounts: [p.amountA, p.amountB];
 通知:`${names.join(' / ')} 在同一期六合彩押了对立面(${p.optionA} vs ${p.optionB}),…`)

② 页面怎么显示详情(只读,不改)
$ grep -n "function renderDetail" src/app/admin/risk/RiskClient.tsx
57:function renderDetail(detail: Record<string, unknown>): string {
(把 detail 的每个键值拼成一段文字;数组按顺序显示)
```

## 4. 完成判据

### 先证明测量工具是对的
- [ ] 纯函数单测**两个方向都要断**:构造一对「A 的 id 比 B 大」的输入(按 id 升序会排反的那种),断言 `accounts[0]` 是 A 的名字、与 `sides[0]` / `amounts[0]` 对应;把实现临时改回「按 id 升序」→ 这条必红(证伪留档)。

### 行为
- [ ] 纯函数单测:A、B 两种 id 大小关系都覆盖;名字取不到时占位、数组长度恒为 2、位置不错。
- [ ] 接线守卫:`evaluateLotteryHedge` 调这个纯函数拼详情,通知文案的名字来自同一个顺序(过滤注释行,锚点取不到要报错 —— 用 `test/sliceAt.ts` 的 `regionFrom`)。
- [ ] 既有 `test/lotteryHedgeEquivalence.test.ts` / `test/auditFixes20260807.test.ts` / `test/riskTypeLabels.test.ts` 仍绿。

### 实机(A 档不免实机)
- [ ] 起一个连 `betting_test` 的实例(做法见 `docs/operations.md`「后台页面的实机验收」;用你自己的端口,别用 3000),造一条 A 的 id 比 B 大的对冲告警,在后台「风控告警」页看它的详情那一格:两个名字的先后与两面、金额一一对应。1350 宽度下给一份 DOM 证据或截图(那一格的文字、行高是否与相邻行一致),记进 `实机记录.md`;造的数据用完删掉。

### 证伪(每份报错点名被拆的那一项,≥ 2 份)
- [ ] 改回按 id 升序 → 单测红。
- [ ] 通知文案改回用另一份顺序 → 接线守卫红。
- [ ] 证伪在自己的 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减;`npm run docs:check` → `EXIT=0`。

## 5. 文件触碰面

- 写:`src/lib/lotteryHedge.ts` · `src/lib/risk.ts`(仅 `evaluateLotteryHedge` 拼详情与通知那几行)· `test/` 下新测试文件 · `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t09/`
- **不碰** `usernamesOf`、`linkedAccounts`、`src/app/`(风控告警页只看)、`scripts/`、`prisma/`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 告警文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **共享库**:`betting_test` 是共用的,造的告警与用户用完删掉;不许清空任何全局表。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节。
- 收口时 PO 实机清单里带上这一格(风控告警页对冲告警的详情)。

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
