# T30 · 年界「中间缺年」拒建闸补盲区:漏配一年时,那一年的头一个月不再能静默建期

> 战役「六合彩修复」第 30 单(**C 档**:改的是「哪些期次能建」这条资金规则 + 保存配置的校验;补充 PRD 已批冻结)。**本单自包含**,新会话零上下文可直接开工。
> **执行位置:worktree**(不在本地主工作树)。理由:改的是建期闸与配置保存,主树常有别的会话在途,证伪要临时改判定;成果落在分支上,由指挥官核验、PO 批准后合入 master。
> 依据:**补充 PRD `docs/prd/2026-09-14-year-mapping-gap.md`(已批冻结,正文为准,动手前完整读)** · 收口关卡报告 `docs/reviews/REVIEW-六合彩收口-2026-09-14.md` §5′ G-1 与 §5.2 末段 · 台账 `docs/campaigns/2026-09-11-六合彩修复/plan.md` 裁决 **D-233 / D-234**。

## 1. 为什么要做(业务语言)

运营漏配某一年的年界时(例:配了 2026 马年、2028 猴年,漏 2027 羊年),2027-02-06 到 03-09 这一个多月的期次能正常建出,整期按马年算生肖、五行和**本命肖赔率**,零提示;历史导入同样放行。原判据「离所取年界超过 385 天才拒」挡不住,因为农历年最短只有 353 天。这张单把盲区补上,并在运营保存年界时就拦住缺年。

## 2. 事实(指挥官已核,行号以你开工时为准,自己复核)

| # | 位置 | 现状 |
|---|---|---|
| ① | `src/lib/lotteryConfig.ts` `requireYearMapping` · `yearMappingSpanDays`(年界当天为第 0 天)· `YEAR_MAPPING_MAX_SPAN_DAYS = 385` | `gapYear` 档:所取年界到开奖日期 > 385 天才拒 |
| ② | 调用点 | 建期 `createDraw`(`lottery.ts`)· 历史导入逐行与编辑改日期(`lotteryHistorySpec.ts` / `lotteryHistory.ts`)· 建期表单实时预览(`LotteryDrawsClient.tsx`)—— 都走 ① |
| ③ | 保存配置 `saveLotteryConfig`(`lottery.ts` 约 `:70`)· PUT `/api/admin/lottery`(`route.ts`,`handleError` 透出 `DomainError`)| 年界只做规范化(过滤、排序),**不校验间隔**;「默认赔率模板」页保存只提交 `{ plays }`(`LotteryConfigTabs.tsx` 约 `:27`)|
| ④ | 越界形状的测试夹具(审核点名)| `test/lotteryHistorySpec.test.ts:25-27` 与 `:124-132` · `scripts/e2e-lottery-history.ts:82-84` 与 `:180` —— 见 PRD §5 |
| ⑤ | 种子 `demoYearMappings`(`lotteryConfig.ts:227-234`)· `prisma/seed.ts` 约 `:81` 注释 | 本年与下一年两条 1 月 1 日年界(单独使用合法);注释是否教「混用真实春节」开工核 |

## 3. 要做的(按 PRD §3)

1. **建期 / 导入判据(PRD §3.1)**:有下一条年界 N 且 N 离所取年界 P **超过 385 天**、且开奖日期离 P **不少于 353 天** → 拒(档仍叫 `gapYear`,话术按 PRD);没有 N 时维持旧规则。判定抽成一个无 IO 纯函数(「相邻年界间隔是否合法」+ 最短农历年常量 353),§3.1 与 §3.2 共用。
2. **保存校验(PRD §3.2)**:**只在本次提交带了 `yearMappings` 时**,规范化之后逐对查相邻间隔,< 353 或 > 385 → 抛 `DomainError` 子类拒存(话术点名那一对),整份不写入。
3. **夹具与种子(PRD §5 连带)**:改 §2 ④ 四处(`:180` 那处改成直接写库造存量形态,另加「保存被拒」断言);全仓再 `grep` 一遍其余越界夹具;种子注释若教混用就改。
4. **线上只读查询两条(PRD §6)**:写出只读 SQL —— ① 所有租户六合彩配置里「相邻年界间隔不在 353–385 天」的那几对(租户、两条年界日与生肖、间隔天数);② 「开奖日期落在盲区」的期次(配置有缺年、且期次开奖日期离所取年界不少于 353 天、在下一条年界之前)。**先在 `betting_test` 上造样例证明两条都查得出、且对合法配置查出 0 行**,原文放进回报交指挥官(线上由 PO 本人执行)。本机 `betting` / `betting_test` 各跑一次,结果写进回报。
5. **文档**:两份旧 PRD 与台账 D-223 的勘误指针**指挥官已随 PRD 定稿提交**,本单不重复;`docs/flows.md` 建期三道闸那段改判据描述;`docs/product-architecture.md` 若写了缺年判据同步。

### 明确不做
- 不内置春节表(D-222);不回算已建期次与已导入历史;不改 `yearAhead` / `beforeAll` / `unconfigured` 三档与宽容版 `resolveYearMappingByDay`;不加生肖顺序校验(PRD §10);**本单不新增模型、不改 schema**。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 业务流程 | ✅ | `docs/flows.md` 建期闸那段(§3.5)|
| 功能状态 | 核一次 | `docs/product-architecture.md` 若写了缺年判据 |
| `prisma/schema.prisma` | ❌ | 本单不新增模型、不改 schema(只可能改 `seed.ts` 注释)|
| 后台页面 | ✅ | §4 实机(配置页保存被拒提示、建期弹窗报错)|
| 玩家侧口径 | ❌ | 玩家看不到年界配置 |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:修前在 `betting_test` 自建租户,只配马 `2026-02-17` + 猴 `2028-01-26`,贴原文证明 2027-02-06 / 02-20 / 03-09 建期**成功**且快照 HORSE、历史导入 2027-02-20 放行(复现报告 §5.2);复现不出来先查为什么。夹具跑完两条出口都清。
- [ ] **两个方向都要断**:① 修后 2027-02-05 / 02-06 / 02-20 / 03-09 / 03-10 / 06-01 建期与导入全拒、原因同一句;2027-02-04 / 2026-12-01 放行;配齐三年(1 月 1 日与真实春节两种形态)全年放行且生肖正确;② 保存:间隔 708 → 拒并点名那一对;300 → 拒;353 / 385 → 放行;不带年界的保存在已存缺年配置的租户上仍能保存;③ 存量配置「马 2026-01-01 + 羊 2027-02-06」:离 P 不少于 353 天的日子拒建、改年界拒存,改成马 2026-02-17 后放行;④ 证伪:353 放宽回 385 → 02-06 / 03-09 红并点名;「不少于 353」改「超过 353」→ 02-05 红;删保存校验 → 708 那条红;保存校验改成不管有没有带年界都校验 → 「不带年界仍能保存」那条红。每次证伪报错要点名被拆的那一项,点不到名的红不算数。
- [ ] **实机**(`next dev`,`betting_test`):六合彩配置页年界编辑器保存被拒时的提示原文(**1350 / 1920**,本单不改页面结构,核一眼**各列宽度、`scroll.x`、行高**与修前一致)· 期次管理页建期弹窗在盲区日期的报错原文 · 历史导入预览那一行的错误原文;控制台零报错。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`;`e2e-lottery-history` 与建期相关 E2E 对 `betting_test` 跑一轮全过、残留 0。

## 5. 文件触碰面

```
src/lib/lotteryConfig.ts                  (判据 + 纯函数 + 常量)
src/lib/lottery.ts                        (只动 saveLotteryConfig 的保存校验)
src/lib/lotteryHistorySpec.ts             (条件:只核原因原样透出)
test/lotteryHistorySpec.test.ts · test/(新守卫)
scripts/e2e-lottery-history.ts            (夹具与新断言)
prisma/seed.ts                            (条件:只改注释)
docs/flows.md · docs/product-architecture.md(条件)
docs/campaigns/2026-09-11-六合彩修复/verify/t30/   (新,摘要;原始输出存 .log)
```
**不碰**:`prisma/schema.prisma` · 两份旧 PRD 与台账(指挥官已写)· `.claude/rules/*` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/lib/lotteryConfig.ts src/lib/lottery.ts src/lib/lotteryHistorySpec.ts test/lotteryHistorySpec.test.ts scripts/e2e-lottery-history.ts prisma/seed.ts docs/flows.md` —— 有在途就停下来回报。
- **从当前 master 起分支**(显式写 `master`),独立 worktree,软链 `node_modules` 与 `.env`;若 `tsc` 报 Prisma 模型缺失,不要在软链目录里 `prisma generate`,停下来回报。
- **Bash 工具是 zsh**:变量不拆词;`$变量` 紧挨 `:` 或中文写 `${变量}`;`echo ======` 这类以 = 开头的词会让整条命令中止;采证 `cmd > f 2>&1; echo "EXIT=$?"`;正文含反引号或 `$` 的脚本先用带引号的 here-doc 写成文件再跑;输出里不打印库址与密钥。
- 只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推、不动 master;守卫红了三不许一必须;证伪各自 `cp` 新备份,恢复不用 git、恢复后 `cmp`;写库只在 `betting_test`;线上库一律不连。

### 提交
```
六合彩 T30:年界缺年拒建闸补盲区(相邻年界超 385 天时离所取年界不少于 353 天即拒)· 保存配置校验相邻年界间隔 353–385 天 · 越界夹具改形 · 线上只读查询两条
```

## 7. 验收方式

- 指挥官在独立 worktree 检出提交,试合到当前 master 跑三绿,读修前复现、证伪、实机与两条只读查询的样例证明,按 §4 逐条对;合入后收口关卡按 🟡 重判,只重测 G-1。
- **回报固定五段**:① 做了什么 ② 物证(含两条只读 SQL 原文与样例输出)③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**
