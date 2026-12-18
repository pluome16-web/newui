# T21 · 期次加「开奖日期」;生肖年按它解析;建期一次一期

> 战役「六合彩修复」第 21 单(**C 档** · 改 schema + 服务层 + 接口 + 后台页 + 玩家可见口径)。**本单自包含**,新会话零上下文可直接开工。
> 依据 **PRD `docs/prd/2026-09-12-lottery-draw-date.md`(第三版,PO 2026-09-12 已批 · D-204)** —— ⚠️ **第二版已作废**:`prd-review` 的 12 条判定表判「不可开工」,PO 就两条拍板(Q-7 漏配下一年也要拒建 · Q-8 年界输入改只选日期),五条已改进第三版 —— **先完整读那份 PRD**,本派单只补「怎么落地」与「哪些坑」。
> 自审件 `review-prd-2026-09-12.md`(R-1 ~ R-8 + 第四节)里有几条是**写给你的**:R-2 R-3 R-8 直接决定改法。
> ⚠️ **依赖:T22 必须先合入**(两单同改 `LotteryDrawsClient.tsx`,审核 R-5)。**从含 T22 的 master 起分支**;远端现在解析不了,建 worktree 时显式写 `master` 或提交哈希,别用 `origin/master`。

## 1. 一句话背景

运营建期时**没地方说明这一期哪天开奖**,系统就拿**封盘时刻**当开奖时刻去解析生肖年(`src/lib/lottery.ts:94-95`)。封盘与开奖跨春节的那一期(一年最多一期)整期的生肖、家野肖、**本命肖赔率**全错;运营漏配某一年时更糟 —— 静默退到「最早一年」,一条都没配就**硬默认马年**(`lotteryConfig.ts:168-177`),零信号。

PO 定的方案(PRD 第二版):**加一个开奖日期字段**,生肖年按它解析;**年界仍以运营配的 `startAt` 为准**(不内置春节表,理由见 PRD §3.3a);漏配就**拒绝建期**;建期表单**当场显示解析结果**让运营自己核。同批:**建期从多行批量收成一次一期**。

## 2. 七件事(逐件都有坑,别跳读)

### ① schema:加开奖日期(`String`,`YYYY-MM-DD`)

- `LotteryDraw` 加一列(Q-1 = A 定的是字符串,不是 `DateTime`)。可空(存量要回填),**不加唯一约束**。
- **不新增模型**,所以**不必动 `src/lib/reporting.ts` 的上报登记册**(那张册子按 model 登记,已有表加列不涉及;`test/capture.test.ts` 钉的是「每个 model 都有归属」)。
- **落地顺序写死**(照 T02 的先例 D-188,顺序错了别人的会话会撞到没有这一列的库):
  `betting` 与 `betting_test` 两库 `db push`(**不带 `--accept-data-loss`**)→ 主树 `prisma generate` → **先跑回填脚本** → 重跑六合彩端到端 → 才提交代码。
  ⚠️ `db push` 前先确认 `git diff HEAD -- prisma/schema.prisma` 为空(别人可能有在途 schema 改动);**动库之前先停下来问指挥官**,`betting` 是生产库。

### ② 日历日一律按 **UTC+8**,不是租户时区

PRD §3.1a 是本单最容易写错的一条:**开奖日期、它的默认值、与年界的比较,全部按 UTC+8(彩种所在地 / 香港时间)**,`tenantTzOffsetMin` **不参与**。

- 偏移写成**具名常量**(如 `LOTTERY_DAY_TZ_OFFSET_MIN = 480`)+ 注释「这是彩种所在地时区,不是租户时区,别改成读租户配置」。否则下一个人看到别处都在用 `tenantTzOffsetMin` 会顺手「统一」掉。
- 日历日折算**复用 `src/lib/cashbackPeriods.ts` 的算法**(它的函数收 `tzOffsetMin` 参数,`:58`),传 480,不自己算偏移。
- 反面代价(写在注释里):某租户时区配成 UTC−5 时,香港初一凌晨开的那一期按租户时区会落在除夕 → 判成上一个生肖年 → 本命肖赔率全错,而两边代码单看都对。

### ③ 生肖年解析:保留函数,只换比较对象与方式

- **`resolveYearMapping(cfg, at)` 的函数与签名都保留**(审核 R-2):它有**三个**调用点,另两处手上**没有期次**——配置页展示「当前生效的生肖年」(`src/app/api/admin/lottery/route.ts:57`,传 `new Date()`)· 玩家侧期次快照缺失时的回退(`src/lib/lotteryPlayerSpec.ts:90`)。**把签名改成收生肖年,那两处就无从调用。**
- 变的两件:`createDraw` 传的是**开奖日期**(不再是 `closeAt`);比较时**两边都折成 UTC+8 的 `YYYY-MM-DD` 再比字符串**,取 `≤` 中最大的那条。
- **另导出一个严格版**(如 `requireYearMapping(cfg, drawDate)`):取不到就返回 null。`createDraw` 用它,取不到**抛领域错**(`LotteryError`,不是裸 `Error` —— 裸的会变成 HTTP 500 + 一句与事实无关的「服务器错误」,见 `.claude/rules/admin-design.md`「透出原因是有载体的」)。报错要说得出去哪补:「本期开奖日期 2027-02-10 没有对应的生肖 / 五行映射 —— 请先在「六合彩配置」页补 2027 年的映射」。
- **漏配是两道闸,不是一道(Q-7 · 12 条判定第 5 条抓到第二道原先漏了)**:
  - **闸一 · 早于所有年界 / 一条都没配** → 拒建(原来就写了的那一档)。
  - **闸二 · 漏配下一年** → **开奖日期所在公历年 > 最后一条年界所在公历年,就拒建**。理由:`YearMapping` **只有起点没有终点**,而解析取「`startAt ≤ 开奖日` 中最新的一条」(`lotteryConfig.ts:168-177`)—— 配到 2027 为止时建 **2028** 年的期会**静默套用 2027 的映射**,整期生肖 / 家野肖 / **本命肖赔率**全错且零信号;闸一拦不到它(它晚于、不是早于)。
    ⚠️ 副作用 PO 已知情并接受:**元旦起未配下一年即拒建**(即使还没到春节、旧映射语义上仍够用)。报错说清「20XX 年的映射还没配,请先去「六合彩配置」页补一条」。**不许用「跨一个公历年也放行」缓解** —— 那会让「春节后仍未配」落回静默套错年。
- ⚠️ **宽容行为只在建期这条路上收紧,另两处原样保留** —— 它们不能因为没配就 500。
- **玩家侧那处回退的入参也要换(12 条判定第 4 条)**:`src/lib/lotteryPlayerSpec.ts:101` / `:118` 现在把 `closeAt` 传给解析函数,而该文件注释(`:9` / `:84-86`)把「**与建期解析同一个时刻**」写成了不变量 —— 建期改成按开奖日期之后那句注释就是假话**而代码不报错**。改法:回退取该期**开奖日期**,为空再退 `closeAt`(与 ⑥ 的过渡期兜底合流);同批改注释,加守卫钉「回退不许再直接用 `closeAt`」。
- **配置页要改三样(Q-8 —— 第二版写的「配置页不动」已作废)**:① 年界输入从「日期 + 时间」改成**只选日期、固定按 UTC+8 解释**(现在是 `src/app/admin/lottery-config/LotteryConfigTabs.tsx:87-88` 的 `DatePicker showTime` + `toISOString()`,新增默认值 `:51` 是 `dayjs().toISOString()` —— 存的是**运营浏览器本地时区**解释出的瞬间:UTC+9 机器上选「02-07 00:00」落库 `02-06T15:00Z`、折 UTC+8 得 02-06,**年界差一天**);② **存量配置一次性折算**,折算前把每条的前后值列给运营看(不静默改写别人配的东西);③ 两句过期文案:`:74-75`「按每期**开奖时刻**自动匹配生效映射」→ 改成按开奖日期 · `:81`「**未配置时系统按马年默认展示/判定**」→ 现在是拒建,而这句恰好在劝运营「不配也行」。**那个输入框不删**,只改形态。
- 那一年**配了映射但五行为空**:回退系统默认五行 + **警示字段**(见 ⑤),不拒建(Q-3 = A)。

### ④ 建期:一次一期

- 服务层 `createDraw` 加开奖日期入参,**不给默认值**(PRD §3.2 写死):给了默认值,「忘了传」就静默退回今天的近似,而那正是本单要消灭的形态。让 typecheck 把调用点全逼出来 —— `scripts/e2e-lottery.ts`(≥6 处)· `scripts/e2e-round-no.ts` · `scripts/e2e-roundno-player.ts` · 接口。(`prisma/seed.ts` 里**没有**建期,已核。)
- 接口 `POST /api/admin/lottery` 的建期分支从 `draws[]` 收成**单个对象**(`route.ts:99-106` 那个 for 循环去掉)。**审计动作名 `lottery.createDraws` 保留**(对外资产),`metadata` 改成单期。全仓**没有**代码读 `metadata.issues`,已核。
- 页面弹窗改单期表单:**期号 · 开奖日期 · 截止投注时间 · 开盘时间(可选)**。开奖日期**默认 = 截止时间按 UTC+8 那一天**,跟着截止时间变,运营手改后不再被覆盖。
- **不限制开奖日期与截止时间的跨度**(审核 R-7,只按 Q-2 校验「不早于截止时间那一天」)。

### ⑤ 建期表单当场显示解析结果 + 警示

- 填完开奖日期,表单立刻显示「本期生肖年:羊 · 五行:金 01 02 …」。`src/lib/lotteryConfig.ts` 是纯模块(文件头明写「后台配置表单、种子、服务层共享同一份默认与解析逻辑」),**前端直接调同一个函数** —— **不许另写一份判定**,那正是关卡验收 F-1 抓到的形态(加一个第二来源,守卫答不出)。
- 五行缺失那一档:接口在成功响应里带 `warnings: string[]`,页面 `message.warning` 显示原文且**不自动消失**,同批进审计 `metadata`。⚠️ **不许只在服务端 `console.warn`**。

### ⑥ 展示:后台一列 + 玩家端换日期与排序

- **后台期次列表加「开奖日期」一列**。**Q-6 = A:只加一列、保持现状形态** —— 那张表现在 10 列里只有 2 处 `width:`、`scroll={{ x: true }}`(`LotteryDrawsClient.tsx:118`)。**不要顺手补全 11 列的档位宽度**(那是独立改造,会让 T14 刚验的基线作废;已另记归 T17)。
- **玩家端近期开奖**(审核 R-8 更正过对现状的描述):现状是 `recentSettled` **按 `settledAt` 倒序**取 30 期(`lottery.ts:261-265`),payload 带 `closeAt` 与 `settledAt` 两个时刻(`lotteryPlayerSpec.ts:22/31/34`)。改三处:① 展示的日期换成开奖日期;② **排序也改成按开奖日期倒序**(同一天多期按 `settledAt` 次级)—— T15 要把导入历史与真实期次合并成一个列表,**合并键必须是同一个**;③ 两个时刻字段保留。
- **读侧对空值要有兜底**(审核 R-3):取不到开奖日期时回退到「该期 `closeAt` 按 UTC+8 那一天」,注释写明**这是过渡期兜底**、**新建路径不许依赖它**。少了这一条,存量期次在玩家端那一栏会显示空白且不报错。

### ⑦ 存量回填 + T15 的两处勘误

- 回填脚本:`drawDate` = 该期 `closeAt` 按 UTC+8 那一天;**幂等、可反复跑**(先例 `scripts/rewards-backfill.ts`)。
- ⚠️ **把 `closeAt` 落在 UTC+8 日界附近的期次单独列出来给运营看一眼**,不要静默改写(PRD §3.5)。
- 合入后复查「开奖日期为空的期次数 = 0」。
- **T15 PRD 两处勘误**(那份已冻结,按纪律 ②ʸ:原文不删,加带「勘误」二字的行):§3.1.4「真实期次的开奖日期 = 它的截止时间按租户时区落在哪一天」——① 改成读本单这个新字段;② 口径是 **UTC+8 不是租户时区**;同一份里历史导入表字段说明的「按租户时区的日历日」同样要改。
- **内置春节表不在本单范围**(PO 定,PRD §3.3a):它归 T15,连同自审件 R-1 的三条校验一起。**本单不许建那张表。**
> ⚠️ **勘误(2026-09-13 晚,D-222)**:上一处「它归 T15」已不成立 —— T15 也不建春节表,全部依赖运营配置的年份映射。

### ⑧ 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍,回报里逐行说命中没命中)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| `prisma/schema.prisma`(模型 / 字段) | ✅ | `docs/data-model.md`;**不新增模型**,`src/lib/reporting.ts` 不用动(见 ①) |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md`:建期那一段(开奖日期 → 生肖年 → 快照进期次;漏配拒建) |
| 新增模块 / 新文件落点 | ✅(条件) | 新增回填脚本 → 跑 `npm run docs:sync` 重生成 AUTO 块,**不许手改** |
| 新增功能 / 阶段推进 | ✅ | `docs/product-architecture.md` 六合彩那一段(建期一次一期 · 开奖日期 · 漏配拒建) |
| 已实现功能 → 功能清单 | ✅ | `docs/features.gen.py` 的 `ROWS` 改一行 → 跑 `npm run features`,把重生成的 `docs/features.xlsx` **一起提交**(勿手改 xlsx) |
| **玩家侧规则 / 状态词 / 口径** | ✅ | 玩家端历史开奖的日期换了来源与排序 → 看 `docs/knowledge-base-player.md` 有没有相关说法,按它顶部约定判断要不要同步 |
| **新增运维动作 / 人必须记得做的一步** | ✅ | `docs/handover-deployment.md`:**回填脚本要跑一次**、以及「每年要在配置页补下一年的生肖 / 五行映射,否则建期会被拒」 |
| 新增 / 改后台页面 | ✅ | 实机(§5) |
| PRD 勘误 | ✅ | `docs/prd/2026-09-11-lottery-history-and-rules.md` 两处(见 ⑦) |
| CHANGELOG | ❌ | C 档一条,**由指挥官在合入时写** |

## 3. 明确不做

- ~~不改六合彩配置页~~ **已作废(Q-8)**:配置页现在要改输入形态 + 存量折算 + 两句文案(见 ③);但**年界这个字段本身保留**,不删不改语义;
- **不建内置春节日期表**;
- 不改结算 / 作废 / 冲正 / 赔率快照的任何逻辑;不动 `lotteryDrawActions.ts`;
- 不补全期次列表 11 列的宽度(Q-6 = A);
- 不做「按周期自动排期建期」(PRD §2 非目标);
- 不写 `docs/CHANGELOG.md`(C 档一条,由指挥官在合入时写);不碰 `docs/roadmap.md`、`plan.md`、`docs/reviews/`。

## 4. 交付物

| # | 交付物 |
|---|---|
| 1 | `prisma/schema.prisma` + 两库 `db push` + 回填脚本(新) |
| 2 | `src/lib/lotteryConfig.ts`(严格版解析 + 日历日折算 + UTC+8 常量)· `src/lib/lottery.ts`(`createDraw`) |
| 3 | `src/app/api/admin/lottery/route.ts`(建期收单期 + `warnings`)· `src/app/api/lottery/draws/route.ts` / `src/lib/lotteryPlayerSpec.ts`(日期与排序) |
| 4 | `src/app/admin/lottery-draws/LotteryDrawsClient.tsx`(单期表单 + 解析结果 + 新列) |
| 5 | 守卫(见 §5)+ 逐条证伪摘要 · `scripts/e2e-lottery.ts` 等三个脚本的调用点 |
| 6 | 文档:`docs/{data-model,flows,product-architecture}.md` · `docs/features.gen.py` + `features.xlsx`(跑 `npm run features`)· `docs/handover-deployment.md`(回填是「人必须记得做的一步」)· T15 PRD 勘误 · 实机记录 `verify/task-21/` |

## 5. 完成判据

- [ ] **跨春节那一期判对**:封盘在除夕、开奖日填初一 → 生肖年是**新的一年**;把开奖日期改回除夕 → 变回旧的一年。(这正是今天判错的那一档。)
- [ ] **漏配 fail-closed · 两档都要验**:① 清掉某一年的映射 → 建那一年的期被拒;② **配到 2027 为止,建 2028 年的期 → 也被拒**(闸二,原来拦不住);两档报错都说得出去哪补;补上后成功。
- [ ] **年界输入改成只选日期**后:同一个年界在 UTC+9 / UTC+8 两种浏览器时区下配出来,**解析出的生肖年相同**;存量折算前后的对照清单给运营看过;配置页那两句文案与新规则一致。
- [ ] 玩家侧期次快照缺格时的回退取的是**开奖日期**(为空才退 `closeAt`),注释已跟着改,守卫钉住。
- [ ] (原判据)清掉某一年的映射后建那一年的期次 → 被拒。⚠️ 同一份配置下**配置页与玩家侧回退仍然正常**(不许 500)。
- [ ] 建期**只能建一期**;开奖日期默认跟着截止时间变、手改后不被覆盖;**不早于截止时间那一天**的校验生效;跨度不限制。
- [ ] 建期表单显示的生肖年 / 五行,与服务端快照进 `mappings` 的值**一致**(同一个纯函数)。
- [ ] 存量回填后无空值;回填重跑结果不变;日界附近的期次被单独列出。**先证明测量工具是对的**:回填前后的「空值期次数」要用**另一条独立查询**数一遍(别只信脚本自己的输出),两个数对不上**先解释这个数字差**,不许先调脚本去凑。
- [ ] 玩家端近期开奖的日期来自新字段、排序按它倒序;**存量(回填前)走兜底不显示空白**。
- [ ] **守卫两个方向都要断**(拿掉已知实例必红 · 构造反例也必红),下面五处逐处各有一条,每条红都点名被拆的那一项(纪律 ②ᵉ):把 `createDraw` 的解析对象改回 `closeAt` 必红 · 新入参加默认值必红 · 建期接口收回数组必红 · 拿掉漏配那道闸(退回静默马年)必红 · 前端另写一份年份判定必红。
- [ ] 三绿 + 端到端:`npx tsc --noEmit` / `npm test`(`# tests` 只增不减)/ `npm run docs:check` / `npx tsx scripts/e2e-lottery.ts` 全 `EXIT=0`。采证写 `cmd > f 2>&1; echo "EXIT=$?"`(纪律 ①″)。
- [ ] **实机**(C 档不许免):`betting_test` + 自建租户 —— 建期表单(默认值联动 · 解析结果 · 漏配报错)· 期次列表新列在 **1350 / 1920** 两档的**各列宽度 / `scroll.x` / 行高**,与 T14 基线(1037 / 1607)比对并解释差异 · 配置页那一段没变 · 玩家端历史开奖的日期与顺序。记端口、`NEXT_DIST_DIR`、起实例时的提交哈希(纪律 ①′);夹具跑完删掉并回查残留为 0。
- [ ] ⚠️ **控制台要用 `next dev` 看**:生产构建下属性类水合失败与 antd 告警一个字都不打(`docs/operations.md` 的勘误)。

## 6. 文件触碰面

```
prisma/schema.prisma
src/lib/lotteryConfig.ts · src/lib/lottery.ts · src/lib/lotteryPlayerSpec.ts(回退入参 + 注释)
src/app/admin/lottery-config/LotteryConfigTabs.tsx  (Q-8:年界输入只选日期 + 两句文案)
scripts/(年界存量折算脚本,新)
src/app/api/admin/lottery/route.ts · src/app/api/lottery/draws/route.ts
src/app/admin/lottery-draws/LotteryDrawsClient.tsx
scripts/e2e-lottery.ts · scripts/e2e-round-no.ts · scripts/e2e-roundno-player.ts · scripts/(回填,新)
test/ · docs/{data-model,flows,product-architecture,handover-deployment}.md · docs/features.gen.py + features.xlsx
docs/prd/2026-09-11-lottery-history-and-rules.md(仅加勘误行)
docs/campaigns/2026-09-11-六合彩修复/verify/task-21/(新)
```
**不碰**:`src/lib/lotteryDrawActions.ts` · `src/lib/serviceHealth.ts` · `src/lib/cronDegraded.ts` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `plan.md` · `docs/reviews/`。

## 7. 规矩摘要

- ⚠️ **与另一条线的交集(它已交底,按这个走)**:「E2E 只许连测试库」那条线正在改这三个脚本 —— `e2e-lottery.ts`(只在文件头加 4 行)· `e2e-round-no.ts` 与 `e2e-roundno-player.ts`(文件头加 4 行 **+ 删掉 `main()` 里那一行旧闸**,分别在 :516 / :378)。它的 diff 里 `createDraw` 出现 0 次,**与你要改的调用行不重叠**;你也**只改 `createDraw` 那几行,别动文件头、别把它删掉的旧闸合回来**(那行是旧闸的第 142 份副本,口径已收进 `scripts/assertTestDb.ts`)。`docs/handover-deployment.md` 两边各加不同段,冲突我在合并树里解。
- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- prisma/ src/ test/ scripts/` —— 有在途就停下来回报;**确认 T22 已合入**(`git log --oneline -5 master | grep T22`)。
- **动库之前先问指挥官**(`betting` 是生产库);`db push` 不带 `--accept-data-loss`;证伪期间不跑 `db push` / `generate`(纪律:schema 恢复了库不会跟着恢复)。
- **只 `git add` 自己动过的路径**,暂存区校验与 `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 不合并、不推远端、不动 master;不在共享 `.next` 上 `build`;实机只连 `betting_test`。
- 守卫红了三不许一必须(纪律 ②ᵈ);证伪各自 `cp` 新备份,恢复命令里不许出现 `git`(纪律 ②⁵)。
- 资金路径动手前读 `.claude/rules/money-and-ledger.md`;后台页读 `.claude/rules/admin-design.md`;schema 读 `prisma/CLAUDE.md`。

### 提交
```
T21 期次加开奖日期:生肖年按它解析(年界仍读运营配的)· 漏配拒建 · 建期一次一期
```

## 8. 验收方式

- 指挥官在独立 worktree 检出你的提交跑四项,读守卫与证伪摘要、读实机记录(含 `next dev` 下的控制台原文),并核对回填的幂等与空值复查。
- **回报固定五段**:① 做了什么 ② 物证(逐条 `EXIT=`;五个方向的证伪文案;实机记录路径与列宽/行高;回填前后的空值计数)③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**第一句声明档位(C)与理由。**
