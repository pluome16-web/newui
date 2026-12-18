# T08 · 六合彩 E2E 的共享测试库卫生:批量投递只投本租户、历史时间窗不与补漏 E2E 相撞

> 战役「六合彩结算吞吐与可续跑」第 8 单(**B 档**:只改一个 E2E 脚本 + 路线图一行,不碰产品代码与资金规则)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`。落实的裁决:**D-295 ②**(这一条遗留由本战役认领)· **D-301 ⑥ 2)**(对冲检测「通知多发」进任务池,由本单写)。
> 背景规则:`.claude/rules/change-discipline.md`「共享夹具 = 只有我在用」那一行的判据 (c)(2026-09-18 新加,**先读**)。
> **从 master 起分支**(`10348af3` 或更新),在自己的 worktree 里干活。本批只有这一单。

## 1. 背景

`betting_test` 是多个会话、多个子代理同时在用的共享测试库。2026-09-18 已经出过一次事故(教训 L-141):补漏 E2E 开头清空全库投递表,把同时在跑的压测数据清掉了。那一次的修复(合入 master `ffda0e17`)给批量投递函数加了「只投某个租户」的参数 `onlyTenantId`,并装了守卫 `test/e2eSharedDbScope.test.ts`(脚本里的批量删改不带租户条件就红)。

它当时留下一条「守卫看不见的」遗留,由本战役认领,就是本单:**六合彩结算 E2E(`scripts/e2e-lottery.ts`)**——
1. **仍调全库批量投递**:`drain()` 与两处裸 `dispatchPendingBatch()` 都不带 `onlyTenantId`,会把**别的会话排队的投递行**拿去投(真订阅者会真的去计提、发活动奖励),也会被别人的积压拖慢或挤掉自己的行;
2. **历史时间窗与补漏 E2E 相撞**:G4′ 那段把本期事件挪到 `2001-01-01` 的窗口里做补漏,而 `scripts/e2e-backfill.ts` 用的正是 `2001-01-01` ~ `2001-01-05`。两个脚本同时跑,补漏窗口里就有对方的事件,「恰好 N 行」的断言会被对方顶红或顶绿;
3. **G4′ 临时改了全库唯一的补漏游标**(`promo-backfill:dispatch-cursor`)再改回来 —— 这段时间里任何别的会话(或连着 `betting_test` 的实例的定时任务)跑补漏,都会从 2001 年开始扫。

## 2. 范围 + 明确不做

### 做
- `scripts/e2e-lottery.ts`:
  - `drain()` 与所有直接调 `dispatchPendingBatch()` 的地方都传 `onlyTenantId`(当前用例自建的那个租户;一个用例里有两个租户的,两个各投一次)。**先逐处确认**每一处要投的是哪个租户的行,再改 —— 别一刀切成同一个租户。
  - G4′ 的历史时间窗换成一段**不与 `e2e-backfill.ts` 相交**的时间(那个脚本占着 2001-01-01 ~ 2001-01-05;你挑一段,并在两个脚本里都写一句注释说明各自占哪段),并在补漏前**先断言窗口里没有别的租户的事件**(照 `e2e-backfill.ts` 现在的写法),有就点名红,不许静默往下跑。
  - 全库补漏游标:能不改就不改(读 `src/lib/promoBackfill.ts` 的 `dispatchBackfillSweep` 是否能不经全局游标、按参数指定窗口 —— **只读,不许改 `src/`**);做不到就保留「改 → 跑 → 恢复」,但把窗口期缩到最短、恢复写在 `finally`,并在回报里写明这段时间对共享库的影响。
- `docs/roadmap.md` 任务池加一行(D-301 ⑥ 2)):「六合彩对冲刷佣检测的运营通知可能多发:`evaluateLotteryHedge` 里触发通知的判断是 `flagged > 0`,而这个计数是一次检测里累计的 —— 只要有一对新建了标记,后面每个被 24 小时去重挡掉的关联对也会通知运营。旧行为,战役『六合彩结算吞吐』T07 按『判据逐条不变』原样保留」。写明代码位置(自己 grep 取当前行号)与出处 D-301。

### 明确不做
- **不改 `src/` 任何文件**(包括 `promoDispatch.ts` / `promoBackfill.ts`),不改 `scripts/e2e-backfill.ts` 的逻辑(只许在它的时间窗那一行加一句注释说明它占哪段)。
- 不改守卫 `test/e2eSharedDbScope.test.ts`(它只管脚本里的批量删改,库函数内部的全库扫描本来就不归它)。
- **本单不新增模型、不加列**,不碰 `prisma/`。
- 不写 `docs/CHANGELOG.md`(指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `scripts/e2e-lottery.ts`:批量投递圈租户 · G4′ 换窗 + 窗口前置断言 · 游标处理 |
| 2 | `scripts/e2e-backfill.ts`:只加一行注释(它占哪段时间窗) |
| 3 | `docs/roadmap.md` 一行 |
| 4 | 留档 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t08/*.log`(不 `git add -f`)+ `证伪摘要.md`(进 git) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 |
| 新增 / 改业务流程或账本副作用 | ❌ | 只改测试脚本 |
| 新增模块 / 新文件落点 | ❌ | 不新建文件 |
| 新增功能 / 阶段推进 | ❌ | 无 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 无 |
| 计划 / 任务池 | ✅ | `docs/roadmap.md`(D-301 ⑥ 2)) |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `10348af3`,2026-09-18,指挥官逐条核过)

```
① 六合彩 E2E 的全库批量投递
$ grep -n "dispatchPendingBatch\|const drain" scripts/e2e-lottery.ts
16:import { dispatchPendingBatch, dispatchImmediate } from '../src/lib/promoDispatch';
37:const drain = async () => { await dispatchPendingBatch(); await dispatchPendingBatch(); };
1474:        await dispatchPendingBatch();
1543:      await dispatchPendingBatch(); // 再跑一轮也不多
(drain() 在 :364 / :376 等处调用;:789 附近注释已写明「批投递按 createdAt 全库取最老的 200 行」)

② 批量投递已有圈租户参数(合入 master ffda0e17,L-141)
$ grep -n "export async function dispatchPendingBatch" -A 4 src/lib/promoDispatch.ts
213:export async function dispatchPendingBatch(
214-  limit = 200,
215-  registry: Map<string, Subscriber> = REGISTRY,
216-  onlyTenantId?: string,

③ 两个脚本的历史时间窗相撞
$ grep -n "2001-" scripts/e2e-lottery.ts scripts/e2e-backfill.ts
scripts/e2e-lottery.ts:873:    const T0 = new Date('2001-01-01T00:00:00.000Z');
scripts/e2e-backfill.ts:205:    const T4 = new Date('2001-01-03T00:00:00.000Z');
scripts/e2e-backfill.ts:231:    const T5 = new Date('2001-01-04T00:00:00.000Z');
scripts/e2e-backfill.ts:275:    const SAMPLE_AT = new Date('2001-01-05T00:00:00.000Z');
scripts/e2e-backfill.ts:302:    const T0 = new Date('2001-01-01T00:00:00.000Z');
scripts/e2e-backfill.ts:327:    const T1 = new Date('2001-01-02T00:00:00.000Z');

④ G4′ 改全库补漏游标
$ grep -n "dispatch-cursor\|dispatchBackfillSweep(" scripts/e2e-lottery.ts
872:    const CURSOR = 'promo-backfill:dispatch-cursor';
879:      const sweep = await dispatchBackfillSweep(new Date(T0.getTime() + 2 * 3600_000), 0);
(:878 upsert 游标为 T0,:886-887 finally 恢复)
```

## 4. 完成判据

### 先证明测量工具是对的
- [ ] 换窗后的「窗口里没有别人」前置断言要**两个方向都断**:在窗口里造一条别的租户的事件 → 断言点名红;窗口干净 → 通过(留档)。

### 行为
- [ ] `scripts/e2e-lottery.ts` 全绿(断言数不少于改前的 80 条),**并且不再碰别人的行**:照 L-141 那一单的做法,跑之前在共享库里放一条别的租户的待投递行作哨兵,跑完核它仍是待投递、0 次尝试(留档,核完删掉哨兵)。
- [ ] `scripts/e2e-lottery.ts` 与 `scripts/e2e-backfill.ts` **同时起跑**一次,两者都 `EXIT=0`(证明时间窗与投递不再互相顶)。
- [ ] 每处 `onlyTenantId` 传的是该用例自建的租户(回报里逐处列:行号 · 传的是哪个租户 · 为什么)。

### 证伪(每份报错点名被拆的那一项,≥ 3 份)
- [ ] 把某一处 `drain()` 改回不传租户 → 哨兵那条红(哨兵被投或被计了尝试)。
- [ ] 把 G4′ 的窗口改回与 `e2e-backfill.ts` 相交的一天、并在那天造一条别人的事件 → 前置断言点名红。
- [ ] 去掉窗口前置断言 → 用同样的别人事件证明「恰好 N 行」会被顶歪(或说明为什么顶不歪)。
- [ ] 证伪在自己的 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`(含 `test/e2eSharedDbScope.test.ts`);`npm run docs:check` → `EXIT=0`。

## 5. 文件触碰面

- 写:`scripts/e2e-lottery.ts` · `scripts/e2e-backfill.ts`(仅一行注释)· `docs/roadmap.md` · `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t08/`
- **不碰** `src/`、`prisma/`、`test/`、`scripts/dbScriptScopes.ts`、`scripts/test-rewards.mjs`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- **共享库**:`betting_test` 是共用的;**不许清空任何全局表**;哨兵行用完删掉。需要独占平台级数据时可按 CLAUDE.md 安全红线那条自建一次性库 `betting_test_t08`(跑完必删并回报删后回查)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;指挥官在合并提交上独立复跑 `e2e-lottery`。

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
