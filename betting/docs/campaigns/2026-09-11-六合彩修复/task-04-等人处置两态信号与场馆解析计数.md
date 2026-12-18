# T04 · 「已录号没人审核」也要有信号;场馆解析失败要被数出来

> **执行位置:worktree**(不在本地主工作树)。理由:主树常有别的会话的在途文件,且本批 T04 / T10 / T11 / T15 四单同时跑,挤在一个工作树里会互相覆盖。 卡片若开在主工作树,也要先 `git worktree add` 建独立目录再动手;成果落在分支上,由指挥官核验、PO 批准后合入 master。
> 战役「六合彩修复」第 04 单(**B 档**:服务层 + 定时任务降级 + 配置页一处提示,不改资金口径;若发现要改结算 / 冲正的金额算法或 schema,**当场升档停下来上报**)。**本单自包含**,新会话零上下文可直接开工。
> 依据:台账 `docs/campaigns/2026-09-11-六合彩修复/plan.md` §2 T04 行(盘点 #4 · #7);依赖 T03 已合 ✅。

## 1. 为什么要修(业务语言)

1. **录了号、没人审核,和没人录号一样冻着玩家的钱,但只有后者有信号。** 定时任务 `lottery-tick` 只数「封盘超过 2 小时还没录号」的期次;期次录完号进入「待审核」之后,再放多久都**零信号** —— 玩家注单一直「待开奖」、投注款一直冻着,服务状况页恒绿。
2. **审核人数可以配成永远凑不齐。** 配置页「开奖审核所需人数」能填 1–10,而录号人不能审核自己录的那一期。本租户有审核权的只有 2 人、却配成 2,每一期都会卡在「待审核」,保存时一句提示都没有。
3. **场馆解析失败被静默吞掉。** 结算 / 冲正 / 周期经验三处都是 `try { 解析场馆 } catch { venueKey = undefined }`,解析失败就按 100% 系数计入打码与经验(**这个方向是对的,不改**),但失败了多少次**没有任何地方数**。

## 2. 事实(指挥官已核,行号以你开工时为准,自己复核)

| # | 位置 | 现状 |
|---|---|---|
| ① | `src/lib/lottery.ts` `runLotteryTick`(`STALE_CLOSED_MS` 附近)| `staleClosed = count({ status: 'CLOSED', closeAt <= now − 2h })`;**不数 `ENTERED`**。`ENTERED` 期次有 `enteredAt` 字段(`enterDraw` 写入) |
| ② | `src/lib/cronDegraded.ts` `'lottery-tick'` | 四条降级句;`staleClosed` 那句的补救动作由 `lotteryDrawActions.staleClosedRemedy()` 从「状态→动作」表生成(T02),**不许在这里写死** |
| ③ | `src/lib/lottery.ts` `reviewDraw` | `if (d.enteredBy === adminId) throw '录入人不能审核本期'` · 同一人不能审两次 · `reviewedBy.length >= reviewersRequired` 进结算 |
| ④ | 审核人数保存 | 页面 `src/app/admin/lottery-config/LotteryConfigTabs.tsx`(`InputNumber min=1 max=10`)→ 接口 `src/app/api/admin/lottery/route.ts` 的配置 zod `reviewersRequired: z.number().int().min(1).max(10)` |
| ⑤ | 场馆解析 · 结算 | `src/lib/lottery.ts` 结算里 `venueByCode` 那段 `catch { venueKey = undefined }`(结算由 `lottery-tick` 续跑,T03)|
| ⑥ | 场馆解析 · 冲正 | `src/lib/lottery.ts` `reverseSettledDraw` 里同形 `catch`;**冲正由运营在后台手动触发**(`src/app/api/admin/lottery/draws/[id]/route.ts` 调它),不走 `lottery-tick`;冲正结果已有一段给运营看的提示(「注意:另有 N 笔返水计提无法自动核减…」那组 `parts`)|
| ⑦ | 场馆解析 · 周期经验 | `src/lib/vipRewards.ts` `periodXpByUser` 里 `venueKeyOf` 的 `catch`;经验决定 VIP 等级,等级决定周 / 月礼金发多少 |

## 3. 要做的

1. **「待审核」超期也数,两态分开说。** `runLotteryTick` 摘要加一个与 `staleClosed` 并列的计数(如 `staleEntered`):`status: 'ENTERED'` 且 **`enteredAt` 超过 2 小时**(指挥官选定沿用同一个 2 小时:两态都是「玩家的钱冻着、只能靠人」;PO 可推翻)。`cronDegraded` 的 `'lottery-tick'` 加一句独立的话:说清是「已录号、还差审核」,补救动作**从状态→动作表生成**(照 `staleClosedRemedy` 的做法,在 `lotteryDrawActions.ts` 加对应函数),**不许写死、不许出现 markdown**(这串会原样显示在 antd `<Text>` 里)。
2. **审核人数保存时提示,不拦。** 保存配置时算「本租户持有 `lottery.review` 的操作员人数」,若 `reviewersRequired > 人数 − 1`,接口照常保存并在响应里带一条提示,页面 `message.warning` 显示,文案说清「录号人不能审核自己录的期次,按现在的人数每一期都会卡在待审核」。人数查询**必须带租户作用域**(`tenantScopeGuard` 会扫);仓库里目前没有「数某权限持有人」的现成函数,新写的放 `src/lib/`、判定口径抽纯函数。
3. **三处场馆解析失败计数**(方向不改,仍按 100%):
   - **结算**:失败次数进 `lottery-tick` 摘要,`cronDegraded` 加一句(黄灯);
   - **冲正**:失败次数进 `reverseSettledDraw` 的返回值,并在给运营的那段提示里加一句(运营当时就在页面上,比等定时任务更直接)—— ⚠️ **这一条按事实调整了台账原写「前两处进 lottery-tick 降级」**,理由是冲正不走定时任务;
   - **周期经验**:`periodXpByUser` 把失败次数带出来,调用它的定时任务摘要里出现这个数,并在 `DEGRADED_OF` 为那条任务登记判据(>0 即黄灯)—— 经验决定礼金,属于「有人少拿 / 多拿」的一类。先查清是哪几条任务调它(`grep -rn "periodXpByUser" src`),逐条接。
4. **正常的不许黄**:计数为 0 时三处都不出句子(`test/cronDegraded.test.ts` 两个方向的写法照抄)。

### 明确不做
- 不改解析失败时按 100% 计入的方向;不改结算 / 冲正金额;不改 `reviewDraw` 的判定;
- 不给 `DEGRADED_OF` 加「处置方」字段、不清其余条目的 markdown(那是 T06,排在本单之后);
- 不动 `LotteryDrawsClient.tsx`、开奖管理页、`createDraw`(T08 / T18 在排队)。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表;本单**不新增模型**、不改 schema)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 业务流程 / 账本副作用 | 可能 | `docs/flows.md` 六合彩那节若写了「超期信号只看封盘」,改;没写就说明没写 |
| 新增模块 / 文件落点 | 可能 | 新纯函数文件 → `docs/modules.md`(AUTO 块由 `docs:sync` 算) |
| 后台页面 | ✅ | 配置页设置 Tab 实机(§4) |
| 出事手册 | 核一次 | `docs/incident-runbook.md` 若按告警标题分诊到 `lottery-tick`,补新句子的分诊;今天 grep 零命中,核完说明 |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:修前在 `betting_test` 造一期 `ENTERED` 且 `enteredAt` 早于 2 小时的期次,跑一次 `runLotteryTick`(或聚合器里调它的那条 e2e),摘要里**没有**这一档、降级判定为 null —— 复现出「零信号」再改。造的数据跑完清掉(收尾挂在跑完上,两条出口都清)。
- [ ] **两个方向都要断**:① 超期 `ENTERED` → 降级句出现、文案点名「待审核」、补救动作来自动作表;② 未超期 / 0 期 → 不出句子;③ 场馆解析三处各一条:注入解析抛错 → 计数 +1 且信号出现;不抛 → 0 且不出句子;④ 审核人数:人数 2 配 2 → 带提示且**仍保存成功**;配 1 → 无提示。每条守卫当场拆掉被守的东西看它红,报错要点名被拆的那一项(②ᵉ)。
- [ ] 周期经验那条:列出调 `periodXpByUser` 的任务清单,逐条证明摘要里有数、`DEGRADED_OF` 有判据(按 key 查表的守卫能断言 key 是真任务)。
- [ ] **实机**(`next dev`,开发构建):六合彩配置页设置 Tab,人数配成超过上限保存 → 看到提示且保存成功;控制台零报错。设置 Tab 是描述列表不是表格:**列宽 / `scroll.x` / 行高**这三维记为「本页无表格,不适用」并截一张 1350 与 1920 两档的截图说明布局没变。服务状况页看一眼新句子没有字面星号。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`;回归 `SKIP_HTTP=1 npm run test:rewards` 一轮,报每步状态。

## 5. 文件触碰面

```
src/lib/lottery.ts                                (只动 runLotteryTick · 结算与冲正里场馆解析那两段 · reverseSettledDraw 返回值与提示)
src/lib/lotteryDrawActions.ts                     (新增「待审核超期」的补救动作生成函数)
src/lib/vipRewards.ts                             (periodXpByUser 带出失败次数)
src/lib/cronDegraded.ts                           (只动 lottery-tick 与调 periodXpByUser 的那几条任务)
src/lib/scheduler.ts                              (条件:周期经验任务摘要要在这里拼时)
src/lib/<新:数权限持有人 + 判定纯函数>.ts
src/app/api/admin/lottery/route.ts                (配置保存响应带提示)
src/app/api/admin/lottery/draws/[id]/route.ts     (条件:冲正提示透传)
src/app/admin/lottery-config/LotteryConfigTabs.tsx (显示提示)
test/
scripts/e2e-lottery*.ts                           (条件:加超期 ENTERED 用例)
docs/campaigns/2026-09-11-六合彩修复/verify/t04/  (新)
```
**不碰**:`prisma/` · `src/app/admin/lottery-draws/` · `src/app/admin/lottery/`(开奖管理页)· `createDraw` · `DEGRADED_OF` 其余条目 · `.claude/rules/*` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **共享文档规则(台账 D-169)**:`docs/CHANGELOG.md` **不写**(指挥官核过后写);其余共享文档照 Doc Maintenance 表写,**开工前 `git status` 查到在途的就不碰**,把要写的内容放进回报第 ④ 段,由收口单 T17 统一回写。
- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <本单触碰面>` —— 有在途就停下来回报。
- **从当前 master 起分支**(显式写 `master`),在独立 worktree 里干活,软链 `node_modules` 与 `.env`。
- **Bash 工具是 zsh**:不加引号的变量不拆词,测试文件逐个写出;`$变量` 后面紧跟 `:` 或中文一律写 `${变量}`;采证写 `cmd > f 2>&1; echo "EXIT=$?"`;存在性用 `grep -q`,别把期望为 0 的计数放在 `&&` 链尾。
- 提交进仓库的脚本不许写死本机绝对路径;只 `git add` 自己动过的路径,暂存区校验与 commit 同一条命令(纪律 ②ᶠ);不合并、不推、不动 master;守卫红了三不许一必须(②ᵈ);证伪各自 `cp` 新备份,恢复命令里不许出现 `git`(②⁵),恢复后 `cmp`。
- e2e 不许裸跑:经 `npm run test:rewards` 聚合器,或只连 `betting_test` 的 runner;任何写库只在 `betting_test`。

### 提交
```
六合彩 T04:待审核超期也报降级;审核人数凑不齐时保存给提示;三处场馆解析失败有计数
```

## 7. 验收方式

- 指挥官在独立 worktree 检出提交,试合到当前 master 跑三绿,读守卫证伪与实机物证,按 §4 逐条对。
- **回报固定五段**:① 做了什么(含周期经验任务清单)② 物证(`EXIT=` · 修前复现 · 两个方向的报错文案 · 实机截图说明)③ 停下来的问题 ④ 未做的与原因(含按共享文档规则退回的回写内容)⑤ 自曝。**第一句声明档位与理由。**
