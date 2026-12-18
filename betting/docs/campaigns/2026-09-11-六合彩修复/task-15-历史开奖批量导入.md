# T15 · 历史开奖批量导入:新租户的玩家六合彩页一开张就有走势

> **执行位置:worktree**(不在本地主工作树)。理由:主树常有别的会话的在途文件,且本批 T04 / T10 / T11 / T15 四单同时跑,挤在一个工作树里会互相覆盖;本单还要改 `prisma/schema.prisma` 并对 `betting_test` 跑 `db push`,更不能与别人的在途改动混在一起。 卡片若开在主工作树,也要先 `git worktree add` 建独立目录再动手;成果落在分支上,由指挥官核验、PO 批准后合入 master。
> 战役「六合彩修复」第 15 单(**C 档**:新增 schema 模型 + 服务 + 后台接口 + 后台页签 + 玩家接口口径)。**本单自包含**,新会话零上下文可直接开工。
> 依据 **PRD `docs/prd/2026-09-11-lottery-history-and-rules.md` 的 F1(§3.1)**,已批(D-173),**2026-09-13 复审后按 PO 两条补定加了勘误(D-218)** —— **先完整读 §3.1、§4、§5、§7、§8,尤其每一条「勘误(2026-09-12)」「勘误(2026-09-13)」**,本派单只补「怎么落地」与「哪些坑」。F2 玩法规则是 T16,**本单不做**。
> 依赖:T21(期次开奖日期)✅ 已合 · T14 拆页 ✅ · T07 ✅ · T03 ✅。**schema 单串行**:开工时主树 `git diff HEAD -- prisma/schema.prisma` 必须为空。

## 1. 为什么要做(业务语言)

新租户刚开张,玩家六合彩页的「上期号码 / 近期开奖 / 历史开奖弹窗 / 路单」四处都是空的 —— 它们只取系统里真实结算过的期次,新站一期都没有,玩家看不到走势。PO 要租户在后台**粘贴一批官方历史号码**,预览无误后导入,四处立刻有数据,**生肖按每期自己的年份**;这些数据**不进任何报表、结算、冲正、返水、风控**。

## 2. 事实(指挥官已核,行号以你开工时为准,自己复核)

| # | 位置 | 现状 |
|---|---|---|
| ① | 开奖管理页 `src/app/admin/lottery/page.tsx` | 页面准入 = `lottery.manage` / `lottery.enter` / `lottery.review` 任一;传 `canEnter` / `canReview` 给 `LotteryClient` |
| ② | `src/app/admin/lottery/LotteryClient.tsx` | 拆页后只剩「开奖录入 / 审核」一块,注释写明「**不留 Tabs 容器**(拆页纪律 6);将来加『历史开奖』时再恢复成两个 Tab」 |
| ③ | 玩家接口 `src/app/api/lottery/draws/route.ts` | `recentSettled(tenantId, 'hk6', 30)` → `playerDrawsPayload`;**T15 不碰 `src/lib/lottery.ts`**(PRD §5),导入历史另取、在纯函数里合并 |
| ④ | `src/lib/lottery.ts` `recentSettled` | 只取 `status: 'SETTLED'`,按 `drawDate desc nulls last, settledAt desc` —— 这就是 D-218 的「真实期次」口径 |
| ⑤ | `src/lib/lotteryPlayerSpec.ts` | `PlayerSettledRow`(issue · drawDate · closeAt · drawNumbers · specialNumber · settledAt · mappings)· `playerRecentDraws` 每行出 `drawDate` 与 `zodiacYear` —— 文件头写明这两格就是**给导入历史留的合并键与快照位** |
| ⑥ | `src/lib/lotteryConfig.ts` | `lotteryDayOf` / `LOTTERY_DAY_TZ_OFFSET_MIN`(开奖日期一律 UTC+8 日历日)· `requireYearMapping(cfg, drawDate)` 严格版:通过时 `{ ok: true, zodiacYear, … }`,否则 `unconfigured` / `beforeAll` / `yearAhead` · `zodiacNumbers(zodiacYear)` |
| ⑦ | 种子与 4 个 E2E 的年界 | `demoYearMappings` 把年界设在**每年 1 月 1 日**(不是春节)—— 种子租户里 1 月 1 日到春节前的导入行**应当**出现不一致提示 |
| ⑧ | 期次状态 | `LotteryDrawStatus` 9 种;整期冲正后期次是 `REVERSED`、注单置 `VOIDED` |
| ⑨ | 上报中心 | `src/lib/reporting.ts` 的 `CAPTURE_INCLUDED_TABLES` 含 `LotteryDraw` / `LotteryBet` / `LotteryConfig`;`test/capture.test.ts`「每个 model 必须显式登记」 |
| ⑩ | 审计 | `src/lib/audit.ts` `writeAudit`;六合彩后台路由里已有多处先例(`src/app/api/admin/lottery/route.ts`) |

## 3. 要做的(按 PRD §3.1 与勘误;逐件都有坑)

1. **新表**(PRD §3.1.2):`tenantId` · `lotteryCode` · `issue` · **开奖日期 `String` `YYYY-MM-DD`(UTC+8 日历日,不存时刻,与 T21 `LotteryDraw.drawDate` 同形)** · 6 个正码 · 特码 · `zodiacYear` 快照 · 创建 / 更新人与时间;`@@unique([tenantId, lotteryCode, issue])`,按(租户, 彩种, 开奖日期)建索引。**同批**在 `src/lib/reporting.ts` 登记(按与期次表同一性质,核一次再定)、改 `docs/data-model.md`。
2. **春节日期表**(PRD §3.1.3 + 2026-09-13 勘误,**R-1 三条随表移交**):
   - 新纯模块,表头写**权威出处 + 核对日期**;**只写你核对过的年份**(「宁可短」优先于「覆盖 2000–2050」),表外日期拒导;
   - 断言分四类:**用别的原理算的三条**(春节必落在公历 1/21–2/21 · 相邻两年间隔 353–385 天 · 逐年单调递增)+ 已知日期至少 6 个(含春节当天 / 前一天边界)。拿表自己验表的单测不算(「守卫与被验对象同源」);
   - 回报第 ③ 段**必须**列出覆盖年份与出处,交 PO 过目。
   - ⚠️ **别从这两处抄日期**(第二轮复审核出):① PRD §3.1.3 那句「与 `test/lottery.test.ts:272-273` 已有用例一致」**行号指针已失效** —— 那两行现在是开盘校验用例,整个文件里搜不到那两个日期;② `test/lotteryDrawDate.test.ts` 开头的夹具把羊年年界写成 `2027-02-07`,**真实春节是 2027-02-06**(PRD 写对了)—— 那是 T21 的夹具值,不是春节表。
3. **行解析纯模块**(PRD §3.1.1):分隔符认空格 / 逗号 / 制表符;一批最多 500 行;逐行校验与错误原因;**有错行整批不导**(Q-F1 = A)。判重:
   - 期号  × 本批其它行 / 已导入 → 拒;
   - 开奖日期 × **已结算**真实期次(`SETTLED`)→ 拒(D-218;作废 / 冲正那天**不拒**);
   - 开奖日期 × 本批其它行 / 已导入 → **拒**(⚠️ PRD 没写这一条,指挥官按 PRD §3.1.4 自己的理由「香港六合彩一天最多开一期,日期是可靠判重键」推定,PO 可推翻;回报里单列一句)。
4. **年界不一致提示**(D-218,**提示不是错误,不拒导**):某行 `requireYearMapping(cfg, 开奖日期)` 返回 `ok: true` 且 `zodiacYear` ≠ 春节表算出的生肖年 → 该行标「与年份映射配置不一致:配置算作 X 年、春节表算作 Y 年」;返回 `ok: false` 的三档都视为「该年没配」,不提示。**判定必须调这个函数,不许另写一份年界判定。**
5. **后台接口**(新路由,放 `src/app/api/admin/lottery/` 下的新子目录,**不改** `route.ts` 与 `draws/[id]/route.ts`):预览(只解析不落库)· 确认导入(服务端**重新解析、重新判重**,不信预览结果)· 列表(服务端分页)· 编辑(改日期重算生肖年、重跑判重)· 删除。权限:写 = `lottery.enter` 或 `lottery.manage`;读 = 三种任一(Q-F2 = A);直接调写接口也要拒。每次导入 / 改 / 删 `writeAudit`(导入记条数与期号范围)。租户一律取会话。
6. **后台页签**(PRD §3.1.1 · admin-design):`LotteryClient` 恢复成两个 Tab(「开奖录入 / 审核」·「历史开奖」);列表走 `AdminTable`、列宽取档位常量、`scroll.x` = 列宽之和、服务端分页;被已结算真实期次覆盖的行标「已被真实期次覆盖」(与第 3 条同一个口径函数);只读用户看不到导入 / 改 / 删按钮。
7. **玩家端合并**(PRD §3.1.4 + 勘误):新纯函数把「已结算真实期次」与「导入历史」按开奖日期合并 —— **同一天以真实期次为准**、按开奖日期倒序(同日次级键沿用 `settledAt`)、取 30 期;导入行的 `zodiacYear` 直接用快照、`settledAt` 为空;「上期号码」取合并后第一期,「待开奖」逻辑不变。接口里导入历史另取(新服务),**不改 `recentSettled`**。
8. **读者白名单守卫**(PRD §3.1.2):新表只许被导入服务、后台导入接口、玩家合并那条取数、上报中心登记读写;出现在别处(报表、仪表盘、结算、返水、风控)即红。

### 明确不做
- **不碰 `src/lib/lottery.ts`**;不往 `LotteryDraw` 里写任何导入数据、不加「导入」状态;
- 不改正式期次的生肖年判定(仍按运营年界);不做玩法规则(T16);不改 `docs/knowledge-base-player.md`(D-166 ④);
- 不从外部数据源抓取;玩家端仍最多 30 期(D-161)。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表逐行过)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| **schema(新模型)** | ✅ | `docs/data-model.md`、`docs/architecture.md`(必要时 `prisma/CLAUDE.md`);上报中心登记 `src/lib/reporting.ts` |
| 业务流程 | ✅ | `docs/flows.md` 六合彩一节:导入历史不进资金链路、玩家端合并口径 |
| 新增功能 | ✅ | `docs/product-architecture.md`;`docs/features.gen.py` 加一行后 `npm run features`,xlsx 一起提交 |
| 新增模块 | ✅ | `docs/modules.md`(AUTO 块由 `docs:sync` 算) |
| 后台页面 | ✅ | 实机(§4) |
| 玩家侧口径 | ❌ | 知识库不动(D-166 ④) |
| CHANGELOG | ❌ | 指挥官写(D-169);共享文档开工前 `git status` 查到在途就不碰,写进回报 ④ |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:① 修前在 `betting_test` 自建一个无期次的租户,玩家接口近期开奖为空(复现「新站空白」);② 春节表那三条「别的原理」断言:把表里任意一年的日期挪一天 → 至少一条必红,报错点名那一年(不红就说明断言写成了拿表验表)。
- [ ] **两个方向都要断**:判重三类(期号 / 已结算真实期次同日 / 导入之间同日)各给「应拒」与「不应拒」的用例 —— **作废与冲正那天可导入**必须是其中一条;年界提示给「配过且一致 / 配过且不一致 / 没配(三档 `ok: false`)」各一条;读者白名单守卫:在报表文件里加一处读新表 → 必红且点名文件。每次证伪报错要点名被拆的那一项。
- [ ] **资金路径不受影响**:E2E 导入前后,后台报表、仪表盘、平台报表、返水、风控的数**一个不变**(PRD §4)。
- [ ] **E2E**(`betting_test`,夹具租户自建、两条出口都清):导入 → 玩家接口四处有数据、每期生肖按自己的年份 → 改日期跨春节生肖随之变 → 删除后玩家端消失 → 建一期同日已结算真实期次后玩家端只显示真实那条 → 三种动作都有审计 → 只读用户调写接口被拒。
- [ ] **实机**(`next dev`):
  - 后台「历史开奖」页签:粘贴含一个错行的批次 → 整批不导、错行原因可读;种子租户粘 1 月初的日期 → 那几行出现不一致提示且仍可导入;量 **1350 / 1920** 两档**各列宽度**、**`scroll.x`**(横滚有无)与**行高**;只读账号看不到按钮;控制台零报错。
  - 玩家六合彩页 **375** 与**桌面**:上期号码 / 近期开奖 / 历史开奖弹窗 / 路单四处都有导入的数据,跨年两期生肖不同。
- [ ] **落库顺序**(照 T02 / T21 先例):你只对 **`betting_test`** 跑 `db push`(先 `prisma migrate diff` 预览、确认只有新建表、不带 `--accept-data-loss`,worktree 独立 `node_modules` 时注意 `generate` 写到哪 —— 台账 L-121);**本机 `betting` 的 `db push` 与主树 `generate` 由指挥官合入时做**,线上由 CI 做。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`;回归 `SKIP_HTTP=1 npm run test:rewards` 一轮。

## 5. 文件触碰面

```
prisma/schema.prisma                                   (只新增一个模型 + 租户关系行)
src/lib/reporting.ts                                   (登记新表)
src/lib/<新:春节日期表>.ts
src/lib/<新:历史开奖行解析与判重 纯函数>.ts
src/lib/<新:历史开奖导入 / 列表 / 改 / 删 服务>.ts
src/lib/lotteryPlayerSpec.ts                           (新增合并纯函数;不改既有函数语义)
src/app/api/admin/lottery/<新子目录>/                   (预览 / 导入 / 列表 / 改 / 删)
src/app/api/lottery/draws/route.ts                     (另取导入历史,调合并函数)
src/app/admin/lottery/LotteryClient.tsx                (恢复两个 Tab)
src/app/admin/lottery/<新:历史开奖页签组件>.tsx
test/
scripts/e2e-lottery-history.ts + scripts/test-rewards.mjs 聚合器登记   (新 E2E)
docs/data-model.md · docs/architecture.md · docs/flows.md · docs/product-architecture.md · docs/modules.md · docs/features.gen.py · docs/features.xlsx
docs/campaigns/2026-09-11-六合彩修复/verify/t15/        (新)
```
**不碰**:`src/lib/lottery.ts` · `LotteryDraw` 的读写与状态 · `src/app/api/admin/lottery/route.ts` · `src/app/api/admin/lottery/draws/[id]/route.ts` · `src/app/admin/lottery-draws/` · `src/app/admin/lottery-config/` · `docs/knowledge-base-player.md` · `.claude/rules/*` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- prisma/schema.prisma src/lib/reporting.ts src/app/admin/lottery src/app/api/lottery/draws src/lib/lotteryPlayerSpec.ts` 与 `git -C /Users/luckin/Documents/AI/betting-saas diff HEAD -- prisma/schema.prisma` —— 有在途就停下来回报。
- **从当前 master 起分支**(显式写 `master`),独立 worktree,软链 `node_modules` 与 `.env`。
- **Bash 工具是 zsh**:变量不拆词,测试文件逐个写;`$变量` 紧挨 `:` 或中文写 `${变量}`;采证 `cmd > f 2>&1; echo "EXIT=$?"`。
- **证伪期间用备份临时覆盖 `prisma/schema.prisma` 的那几秒里,绝不跑 `db push` / `generate`**。
- 提交进仓库的脚本不许写死本机绝对路径;只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推、不动 master;守卫红了三不许一必须;证伪各自 `cp` 新备份,恢复不用 git、恢复后 `cmp`。
- e2e 不许裸跑;写库只在 `betting_test`。

### 提交
```
六合彩 T15:历史开奖批量导入(新表 + 春节表 + 预览判重 + 年界不一致提示 + 后台页签 + 玩家端按开奖日期合并)
```

## 7. 验收方式

- 指挥官在独立 worktree 检出提交,试合到当前 master 跑三绿 + 回归,读守卫证伪、E2E、两端实机物证,按 §4 逐条对;合入时做本机 `betting` 的 `db push` 与主树 `generate`。
- **回报固定五段**:① 做了什么(含「导入之间同日也拒」这条推定)② 物证 ③ 停下来的问题(**春节表覆盖年份与出处交 PO 过目,必有这一条**)④ 未做的与原因(含按共享文档规则退回的回写)⑤ 自曝。**第一句声明档位与理由。**

## 8. 返修补充(2026-09-13 晚 · PO 定 · 台账 D-222)—— 覆盖前文所有与之冲突的条目

> **执行位置:worktree**,在原分支 `claude/kind-jemison-bbfdf6` 上继续(它的 worktree 与独立 `node_modules` 还在)。原实现指挥官已核验通过(试合到 master 全量 5198 / 5198、证伪成立),**因本条裁决未合入**。

**PO 定**:导入历史的生肖年**全部依赖运营在六合彩配置里配的年份映射,不内置春节日期表**;该年没配 → 该行拒导。(推翻 D-162 与 D-200 里「春节表移交 T15」那句;D-218 ① 的「年界不一致提示」随之作废,D-218 ② 真实期次只算已结算**不变**;「导入之间同一天也拒」PO 已定**保留**;春节表覆盖范围那道题因此不再需要答。)

### 8.1 要做的
1. **删掉内置春节表**:`src/lib/lunarNewYear.ts` 与 `test/lunarNewYear.test.ts` 删除;物证目录里的天文台抽取文件保留,在 `verify/t15/README.md` 加一行勘误说明已作废及原因。
2. **导入逐行解析改用 `requireYearMapping(cfg, 开奖日期)`**(与建期同一个函数,不许另写判定):通过 → 生肖年快照取它的 `zodiacYear`;不通过(三种)→ 该行错误,原因**原样用它给出的那句话**,整批不导。删掉「年界不一致提示」与「日期在春节表范围内」两项校验。
3. **编辑改日期**同样走它:新日期所在年份没配 → 拒绝并给同一句原因。
4. **快照语义**:导入 / 改日期那一刻按当时的配置算好存下;运营之后改年界**不回算**(与正式期次 `mappings` 快照同一处理),在代码注释与 `docs/flows.md` 写明。
5. **schema 只改注释**(模型上那几行提到春节表的注释),结构不动 —— 改完 `prisma migrate diff` 对 `betting_test` 必须为空,不需要再 `db push`。
6. **文档**:你回写过的 `docs/data-model.md` / `docs/flows.md` / `docs/product-architecture.md` / `docs/features.gen.py`(连同 `features.xlsx`)里凡是提到春节表、「按春节表算生肖年」、「年界不一致提示」的,全部改成按运营配置、没配拒导(`grep -rn "春节" <这几份>` 逐条过)。
7. **守卫**:① 导入逐行生肖年**只许**来自 `requireYearMapping`(接线断言;拆掉改成硬编码或另一个判定必红);② 删掉春节表相关单测后,扫描确认仓库里不再有 `lunarNewYear` 引用;③ 读者白名单等其余守卫不变。
8. **E2E 夹具**:导入的日期所在年份必须先在夹具租户上配好年份映射;补一组「导入一行没配年份 → 整批不导、原因点名那一年」;原「编辑跨春节生肖变」改成「编辑跨运营配置的年界生肖变」。

### 8.2 完成判据(在 §4 基础上改)
- [ ] **先证明测量工具是对的**:在当前分支上导入一行「运营没配那一年」的日期 —— 现状(春节表)能导入并标出生肖,贴原文;改完后同一行预览报错、原因点名那一年、整批不导。
- [ ] **两个方向都要断**:配过 → 生肖年 = `requireYearMapping` 的结果;三种没配 → 各自报错;拆掉接线改成别的来源 → 守卫必红并点名。每次证伪报错要点名被拆的那一项。
- [ ] 实机:后台「历史开奖」预览出现「该年未配置」的错行文案(截图替换原「不一致提示」那张);玩家页四处照常;控制台零报错;后台 1350 / 1920 各列宽度、`scroll.x`、行高与上一版一致。
- [ ] 全量:`npx tsc --noEmit` / `npm test` / `npm run docs:check` 全 `EXIT=0`;回归 `SKIP_HTTP=1 npm run test:rewards` 一轮;`e2e-lottery-history` 对开发实例再跑一次。
- [ ] 回报照 §7 五段;第 ③ 段不再需要春节表过目。

### 8.3 追加(2026-09-13 晚 · PO 定 · D-223)—— 年界判定收紧:中间缺年也要拦,建期与导入一起

PRD 勘误复审查出:`src/lib/lotteryConfig.ts` 的 `requireYearMapping` 用「年界 ≤ 开奖日 中最新的一条」,**拦不住中间缺一年**(配了 2026、2028 漏配 2027 → 2027 年的日期套用 2026 那条,正式建期与导入都会静默标错生肖与本命肖赔率);「早于最早年界」那档提示按开奖日期的**公历年**点名,年界配在春节时会让运营去补一个已配的年份。PO 定两边一起收紧:

1. **合入顺序**:T18 已合入 master(它也改了 `lotteryConfig.ts`)—— 先把 master 合进你的分支再改。
2. **`requireYearMapping` 加第四档** `reason: 'gapYear'`:取到的那条年界到开奖日期**超过 385 天**(一个农历年最长 385 天)→ 不通过,提示点名「开奖日期 X 之前缺一条年界,请在『六合彩配置』页补上」。判定抽成可单测的纯逻辑,**建期与导入调同一个函数**,不许导入另写一份。
3. **`beforeAll` 那档提示**改为点名「请补一条起点早于 X 的年界」,不再按公历年点名;`yearAhead` 那档行为不变(PO 已知情的元旦副作用照旧)。
4. **§8.1 第 2 条「三种不通过」改为四种**;E2E 与守卫同步:① 纯函数喂「配 2026、2028 漏 2027」→ 2027 日期判 `gapYear`;配齐 → 通过;② 建期接线:缺年时建期被拒、原因为 `gapYear` 的那句话;③ 导入接线:缺年那行拒导、整批不导。拆掉第四档必红并点名 `gapYear`。
5. **正式建期多一种拒建**:`docs/flows.md` 六合彩建期那段写明;T21 已有的建期守卫若断言「只有三档」,按「红得对」改并在注释写明原因。
6. 文件触碰面在 §5 基础上加 `src/lib/lotteryConfig.ts`(只动 `requireYearMapping` 与它的内部判定)与建期相关守卫;不动 `pickYearMapping` 的宽容版调用方(配置页展示与玩家端回退仍用宽容版)。

