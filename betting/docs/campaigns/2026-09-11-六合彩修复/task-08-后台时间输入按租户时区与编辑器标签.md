# T08 · 建期的截止 / 开盘时间按租户时区生效;赔率编辑器的五行生肖标签取当前生效的那一年

> 战役「六合彩修复」第 08 单(**B 档**:新后台组件 + 期次管理页 + 配置页,不改资金口径;要改接口的时间语义或 schema 就停下来升档上报)。**本单自包含**,新会话零上下文可直接开工。
> **执行位置:worktree**(不在本地主工作树)。理由:主树常有别的会话在途;本批 T18 与本单并行,另有 T15 在跑,都在六合彩后台附近;卡片若开在主工作树,也要先 `git worktree add` 建独立目录;成果落在分支上,由指挥官核验、PO 批准后合入 master。
> 依据:台账 `docs/campaigns/2026-09-11-六合彩修复/plan.md` §2 T08 行(盘点 #6 · #5 后台侧)、裁决 D-175;依赖 T04 ✅ 已合。
> ⚠️ **合入顺序:T18 先合,本单后合** —— 第 3 件要写的模板说明「建期时系统会自动对调本命肖那一档」由 T18 实现。

## 1. 为什么要做(业务语言)

1. **运营电脑的时区与租户时区不同时,建期填的时间会错。** 期次管理页建期弹窗里「截止投注时间」「开盘时间」用浏览器所在时区解释,再转成 UTC 存。运营在 UTC+9 的电脑上给一个 UTC+8 的租户建期,截止时间就差一小时,列表按租户时区显示出来又和填的对不上。
2. **赔率编辑器的五行 / 生肖标签读的是配置顶层那一年**,不是当前生效的那一年:跨春节之后,标签上写的号码分组是旧年的。
3. T04 留下一件:整期冲正的场馆解析失败次数已经进了接口返回值,但期次管理页的成功提示没显示。

## 2. 事实(指挥官已核,行号以你开工时为准,自己复核)

| # | 位置 | 现状 |
|---|---|---|
| ① | `src/app/admin/lottery-draws/LotteryDrawsClient.tsx` 建期弹窗 | 「截止投注时间」「开盘时间」是 `DatePicker showTime`;提交时 `(v.closeAt as Dayjs).toISOString()` / `openAt` 同形 —— **按浏览器时区解释** |
| ② | 同文件「开奖日期」| `DatePicker` 只选日期,存 `YYYY-MM-DD`,口径是**香港时间 UTC+8 的日历日**(T21 / D-198)—— **不是租户时区,本单不改它** |
| ③ | `src/app/admin/lottery-config/LotteryConfigTabs.tsx` 年份映射「年界」| T21(Q-8 = A)已改成**只选日期、固定按 UTC+8 解释**。⚠️ 台账 T08 行原写「年份映射起始改用新组件」**已过时,本单不改年界** |
| ④ | 后台时区上下文 | `src/components/admin/adminTime.tsx` 的 `AdminTimeProvider` / `useAdminTime`,时区偏移由 `AdminRootLayout` 按租户报表时区注入;列表显示时间用它 —— 新的输入组件用**同一个偏移**解释输入,显示与输入才对得上 |
| ⑤ | 赔率编辑器标签 | `LotteryConfigTabs.tsx` 给 `OddsEditor` 传 `zodiacNumbers={cfg.zodiacNumbers} wuxing={cfg.wuxing}`(配置顶层);同页已有「当前生效生肖」`effectiveZodiacYear` |
| ⑥ | 冲正结果 | `reverseSettledDraw` 返回 `venueResolveErrors`(T04);期次管理页 `act(d.id, 'reverse', '已整期冲正:…')` 成功提示是写死的一句 |

## 3. 要做的

1. **新后台组件「按租户时区解释输入的日期时间选择」**(`src/components/admin/`):显示与输入都按 `useAdminTime` 的租户偏移,对外吐 UTC 时刻;纯换算抽成无 IO 函数单测(含跨日、负偏移、夏令时无关)。
2. **期次管理页建期弹窗的「截止投注时间」「开盘时间」改用它**;「开奖日期」保持只选日期(事实 ②),与截止时间联动带出开奖日期的那一行逻辑不变(循环引用告警单刚改过,`setFieldsValue`)。
3. **赔率编辑器标签取当前生效的那一年**:五行 / 生肖号码分组按当前生效年份映射解析(复用 `resolveYearMappingByDay` 这类既有纯函数,不另写判定);模板编辑器上标明「本模板按基准年 X 编写,建期时系统会按每期的生肖年自动对调本命肖那一档,不要手工改」(D-175)。
4. **冲正成功提示带上场馆解析失败次数**:>0 时多一句「另有 N 次场馆解析失败,已按 100% 计入,请到服务状况页核对」;=0 不出(正常的不许多说)。
5. **守卫**:① 建期弹窗的截止 / 开盘不许用裸 `DatePicker`(开奖日期那一个明确豁免,守卫里写理由);② 后台赔率编辑器不许读配置顶层 `wuxing` / `zodiacNumbers`;③ 冲正提示接线。

### 明确不做
- 不改开奖日期与年界的 UTC+8 口径;不改接口入参语义(接口仍收 UTC 时刻);不改建期、开盘的服务层;
- 不碰 `src/lib/lottery.ts`、`src/lib/lotteryConfig.ts`(T18 在改);不做期次列表翻页与列宽(那是 T09)。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表;本单**不新增模型**)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 后台页面 | ✅ | 实机(§4) |
| 新增组件 / 文件落点 | ✅ | `docs/modules.md`(AUTO 块由 `docs:sync` 算)|
| 规矩文本 | 核一次 | `.claude/rules/admin-design.md` 若要登记「后台时间输入按租户时区」这条通用口径,**写出原文交指挥官转 PO 过目,不直接提交** |
| CHANGELOG | ❌ | 指挥官写(D-169) |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:修前把浏览器时区设成与租户不同(本机 headless Chrome 用 `TZ` 环境变量或 CDP `Emulation.setTimezoneOverride`),建期弹窗填同一个截止时间,贴出落库的 UTC 与列表显示**差了几小时**的原文;对照组:浏览器时区与租户相同时一致。复现不出来先查为什么。**不点「建期」提交到共享库之外的地方** —— 造的期次在 `betting_test` 自建租户里,跑完清掉。
- [ ] **两个方向都要断**:① 修后同样的时区差,填的时间 = 落库 UTC 换回租户时区 = 列表显示;② 守卫:把截止时间换回裸 `DatePicker` → 必红并点名;编辑器改回读顶层 `wuxing` → 必红并点名;冲正提示去掉失败次数 → 必红。每次证伪报错要点名被拆的那一项。
- [ ] **实机**(`next dev`):期次管理页与六合彩配置页,量 **1350 / 1920** 两档**各列宽度**、**`scroll.x`**(横滚有无)与**行高**修前修后不变;跨春节配置下编辑器标签显示当前生效年份的号码;控制台零报错(含 `useForm is not connected` 与 `circular references`)。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`。

## 5. 文件触碰面

```
src/components/admin/<新:按租户时区的日期时间选择组件>.tsx
src/lib/<新:时区换算纯函数>.ts                     (或并入组件同目录的无 IO 模块)
src/app/admin/lottery-draws/LotteryDrawsClient.tsx
src/app/admin/lottery-config/LotteryConfigTabs.tsx
src/app/admin/lottery/OddsEditor.tsx                (条件:标签取数要改签名时)
test/
docs/campaigns/2026-09-11-六合彩修复/verify/t08/     (新)
```
**不碰**:`src/lib/lottery.ts` · `src/lib/lotteryConfig.ts` · 开奖日期与年界的口径 · 期次列表翻页与列宽 · `.claude/rules/*`(改法交 PO 过目)· `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/components/admin src/app/admin/lottery-draws src/app/admin/lottery-config src/app/admin/lottery/OddsEditor.tsx` —— 有在途就停下来回报。
- **从当前 master 起分支**(显式写 `master`),独立 worktree,软链 `node_modules` 与 `.env`。
- **Bash 工具是 zsh**:变量不拆词,测试文件逐个写;`$变量` 紧挨 `:` 或中文写 `${变量}`;采证 `cmd > f 2>&1; echo "EXIT=$?"`;正文含反引号或 `$` 的脚本先用带引号的 here-doc 写成文件再跑。
- 提交进仓库的脚本不许写死本机绝对路径;只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推、不动 master;守卫红了三不许一必须;证伪各自 `cp` 新备份,恢复不用 git、恢复后 `cmp`;写库只在 `betting_test`。

### 提交
```
六合彩 T08:建期截止 / 开盘按租户时区解释输入;赔率编辑器标签取当前生效年份;冲正提示带场馆解析失败次数
```

## 7. 验收方式

- 指挥官在独立 worktree 检出提交,试合到当前 master(**T18 合入之后**)跑三绿,读时区复现、证伪与实机物证,按 §4 逐条对。
- **回报固定五段**:① 做了什么 ② 物证 ③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**
