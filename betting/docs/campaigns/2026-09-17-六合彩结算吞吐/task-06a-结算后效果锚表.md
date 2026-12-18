# T06a · 结算后效果的锚表 `LotteryDrawEffect`(只加表结构 + 上报中心登记)

> 战役「六合彩结算吞吐与可续跑」第 6 单的前半(**C 档**:新增 schema 模型)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`;PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` **§3.5 第一条、§-1 第 6 行(存量 ③)、§4.5 第一行、§5 数据模型那一行**。
> 落实的裁决:**D-292**(T06 拆成两半:本单只落表结构,逻辑在 T06b —— 表先进库,T06b 的 E2E 才跑得起来)。
> **从 master 起分支**(`c82f305a` 或更新),在自己的 worktree 里干活。本批只有这一单。

## 1. 背景

六合彩一期结完后,要给中奖玩家发中奖信、给运营建大奖标记、给参与玩家定 VIP 等级。今天这几件事在结算收尾里「事务外逐人串行、失败就吞掉」:期次已标「已开奖」后进程若重启,没做完的人**永远不补**;重试的话又会**重发**。PRD §3.5 的方案是:新订阅者按期成组处理,每个(期次, 玩家, 效果种类)先写一行锚、锚写成功才发信 / 建标记,锚与信同事务 —— 唯一约束保证「恰好一次」。

**本单只做这张锚表**,不写任何读写它的逻辑(那是 T06b)。拆开的原因:子代理不许跑 `db push`(共享库),而 T06b 的 E2E 需要表真的在 `betting_test` 里。所以先让表结构合入,由指挥官统一 `generate` + 两库 `db push`,再派 T06b。

## 2. 范围 + 明确不做

### 做
- `prisma/schema.prisma` **新增一个模型** `LotteryDrawEffect`(PRD §3.5):`tenantId` · `drawId` · `userId` · `kind`(中奖信 / 大奖两种)· `createdAt`;`@@unique([tenantId, drawId, userId, kind])`;`@@index([tenantId, drawId])`。放在 `LotteryBet` 附近,字段注释写清每列是什么、唯一约束保证什么。
  - `kind` 用 Prisma 枚举还是字符串 + 代码常量,**你按仓库先例定**(回报里写「我选了 X,因为 Y」);用枚举的话 `docs/data-model.md` 的枚举清单跟着变。
  - 外键:与 `LotteryBet` 同风格(`LotteryBet` 本身不对 `LotteryDraw` / `User` 建外键,期次与注单不随租户级联 —— `docs/roadmap.md` 里「`betting_test` 残留的六合彩期次与注单」那条就是这么来的)。**你按先例定并说明**;若建外键,想清楚删租户 / 删用户时的行为。
- `src/lib/reporting.ts`:新模型必须在「上报中心捕获」或「排除」二者之一登记归属并写理由(`test/capture.test.ts` 查)。判据参照同一文件里对相邻表的理由写法:它是**业务事实**(推导不出来、自托管回放重建后缺了会出错)还是**运行时幂等痕迹**?写清你的判断,别写「同上」。
- `docs/data-model.md`:经 `npm run docs:sync` 重生成 AUTO 块;另在六合彩那几行表格里加一行说明这张表是什么(照 `LotteryHistoryDraw` 那行的写法)。
- `docs/architecture.md` / `prisma/CLAUDE.md`:按 CLAUDE.md Doc Maintenance「改了 schema」那一行,**有需要才改**(开工时 `grep -n "Lottery" docs/architecture.md prisma/CLAUDE.md` 看一眼有没有逐表列举的地方)。

### 明确不做
- **不写任何读写这张表的代码**、不加订阅者、不改 `lottery.ts` / `risk.ts` / `promoSubscribers.ts`(T06b)。
- **不跑 `prisma generate` / `prisma db push` / `npm run build`**(尾注),指挥官合并后统一做。不需要为新模型写 `as` 过渡断言 —— 本单没有代码用它。
- 不给已有表加列、不加唯一约束(PRD §-1 第 6 行:给已有表加唯一约束会让 CI 的 `db` job 判「可能丢数据」整体红;新建表是纯增量)。
- 不写 `docs/CHANGELOG.md`(指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `prisma/schema.prisma`:`LotteryDrawEffect` 模型(+ 枚举,若选枚举) |
| 2 | `src/lib/reporting.ts`:归属登记 + 理由 |
| 3 | `docs/data-model.md`(`docs:sync` + 六合彩说明一行)· 条件:`docs/architecture.md` / `prisma/CLAUDE.md` |
| 4 | 回报里给出 `npx prisma validate` 与 `npx prisma format --check`(或 `format` 后无 diff)的输出 —— 这两条只读 schema、不碰库、不改共享客户端,可以跑 |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ✅ | `docs/data-model.md`(`docs:sync` + 说明一行)· `docs/architecture.md` / `prisma/CLAUDE.md`(有逐表列举才改) |
| 新增 / 改业务流程或账本副作用 | ❌ | 本单无逻辑;流程在 T06b 回写 `docs/flows.md` |
| 新增模块 / 新文件落点 | ❌ | 不新建 `src/` 文件 |
| 新增功能 / 阶段推进 | ❌ | T06b 回写 `docs/product-architecture.md` |
| 已实现功能 → 功能清单 | ❌ | T06b |
| 新 npm 脚本 / 运维动作 / env | ❌ | 新表由 CI 的 `db` job 自动建,不新增人工动作 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `c82f305a`,2026-09-18,指挥官逐条核过)

```
① 相邻模型位置与写法
$ grep -n "^model LotteryDraw \|^model LotteryBet \|^model LotteryConfig " prisma/schema.prisma
2953:model LotteryDraw {
3018:model LotteryBet {
3043:model LotteryConfig {
(LotteryBet:id cuid · tenantId / userId / drawId 三个裸字符串列,不建外键;@@index([tenantId, drawId, status]) 等)
$ grep -n "LotteryDrawEffect" -r prisma src
(无输出 —— 表还不存在)

② 上报中心登记(src/lib/reporting.ts)
$ grep -n "'LotteryDraw', 'LotteryBet', 'LotteryConfig'\|export const CAPTURE_EXCLUDED_TABLES\|export const CAPTURE_INCLUDED_TABLES" src/lib/reporting.ts
21:export const CAPTURE_EXCLUDED_TABLES = new Set<string>([
199:  'LotteryDraw', 'LotteryBet', 'LotteryConfig',
(LotteryHistoryDraw / LotteryRuleDoc 各有一段「为什么捕获」的理由,可照写法)
$ grep -n "reporting.ts 决定" test/capture.test.ts
23:    `以下表未登记捕获归属 —— 请在 reporting.ts 决定:上报中心(CAPTURE_INCLUDED_TABLES)`

③ 主树 schema 无别人在途改动
$ git diff HEAD --stat -- prisma/schema.prisma
(空)
```

## 4. 完成判据

### 先证明测量工具是对的
- [ ] 守卫要能看见新表:在本单提交**之前**的代码上,把新模型临时加进 schema、**不**登记 `reporting.ts`,跑 `npm test` 里的 `test/capture.test.ts` 必须红、且报错点名 `LotteryDrawEffect`(证明这条守卫在管新表,留档 `EXIT=1`);登记后变绿。另一个方向:在 `reporting.ts` 里登记一个不存在的表名 → 该守卫若有「登记了不存在的表」一条,应红(没有这一条就在回报里写明,不必新增)。

### 行为
- [ ] `npx prisma validate` 通过;`npx prisma format` 后 schema 无 diff。
- [ ] 模型字段、唯一约束、索引与 PRD §3.5 一致;`kind` 两个取值能表达「中奖信」「大奖」。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`(共享客户端没有新模型不影响,本单无代码用它);`npm test` → `EXIT=0`,`# tests` 只增不减;`npm run docs:check` → `EXIT=0`。
- [ ] 回报第 ① 段写明「**schema 有改动,等指挥官合并后统一 push**」。

## 5. 文件触碰面

- 写:`prisma/schema.prisma` · `src/lib/reporting.ts` · `docs/data-model.md` · `docs/architecture.md`(条件)· `prisma/CLAUDE.md`(条件)· `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t06a/`
- **不碰** `src/lib/lottery.ts`、`src/lib/risk.ts`、`src/lib/promoSubscribers.ts`、`scripts/`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- schema:先读 `prisma/CLAUDE.md`。**绝不 `db push` / `generate`**,也**不许自建一次性库**(L-142 的做法 PO 还没定)。
- 证伪用字节级备份恢复,恢复命令里不许出现 `git`,恢复后 `cmp`。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验;合入后指挥官按 §8.4:主树确认 `prisma/schema.prisma` 只有本单改动 → `npx prisma generate` → `betting` 与 `betting_test` 两库 `db push`(不带 `--accept-data-loss`)→ 回合并验证目录再跑一次 typecheck 与全量单测 → 派 T06b。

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
