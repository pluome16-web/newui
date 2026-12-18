# T42(含 T44 与审批事项中文名补全)验证目录

> 档位:B 档(T2 验证)。基线 `c7a1abee`(本地 master 快进后无自有提交),交付提交见 `git log`(`b9ff83aa` 主体 + `44754a71` 注释一处)。原始日志 `*.log` 被 gitignore,留在本目录(worktree 内);这里只放摘要。

## 1. 基线与终点

| | `# tests` | `# fail` |
|---|---|---|
| 基线(`npm-test-基线-c7a1abee.log`,末行 EXIT=0) | 7670 | 0 |
| 终点(`npm-test-终点.log`,末行 EXIT=0;提交 `010a4e69` 上跑) | 7694 | 0 |

差值 +24 = 新增测试:`test/approvalsPageCompliance.test.ts` **24 条**(单人操作判定 10 · 接线 3 · 表格合规 6 · 审批标签 5;含前置断言各一);
`test/auditDetailSpec.test.ts` 里既有那条「approval.*」用例的**预期改了**(申请事项从借审计名表的「人工调整余额」/ 原样英文键,改成审批动作自己的中文名),条数不变;`test/lotteryVoidApproval.test.ts` 一条既有守卫的**锚随形状改**(设置表「批得了这一类的人」列宽从字面 `width: 180` 改成 `SETTINGS_W.approvers`,值仍 180,意图不变 —— 首次全量红在这一条,改锚后 39/39 绿,见 `lotteryVoid-改锚后.log`)。

## 2. 实机(`next dev` :3120,`betting_test` 自建租户,跑完已删)

夹具:自建租户 + 两个操作员(都设 `twoFactorEnabled`)+ 程序化会话 + 14 张形状各异的审批单(长摘要 / 无详情链接 / 失败原因 / 执行回写 / 自批灰态)+ 每类审批事项一条审计行。

**行高逐行实测(改前 → 改后)**

| 页签 | 改前(1350,`max-content` 表宽 1733) | 改后(1350 / 1920) |
|---|---|---|
| 待我审 | 67.8 ×6 · 48.6 ×1 | 67.8 ×7 / 67.8 ×7 |
| 我提交的 | 67.8 · 65.8 · 90.3 · 48.6 混排 | 67.8 ×12 / 67.8 ×12 |
| 历史 | 90.3 · 66.7 · 67.8 混排 | 67.8 ×7 / 67.8 ×7 |

改前成因(逐项对上):有无「查看详情」链接(2 行 vs 1 行)· 失败原因 / 执行回写按有无多渲染一行 · 「操作类型」列 140px 放不下 8~9 个字的名字 · 灰态说明折行。

**列宽 / scroll.x**:八列 `180 · 360 · 240 · 180 · 120 · 170 · 120 · 230` = **1600**(`scroll.x` 由列宽表加出来)。1350:表宽 1600(挂横滚,操作列 `fixed: right`);1920:容器 1622,表被拉伸到容器宽(各列按比例 182 / 365 / 243 …),无横滚。审批设置那张表 660(1350 拉伸到 1052 / 1920 拉伸到 1622),行高 57 一致。
**控制台**:1350 与 1920 各开新标签页干净加载,零 error(1350 读全部级别、1920 读 error 级别,仅 React DevTools 提示)。
**单人操作条**:警示态(总开关关)「当前有 9 类操作由一人直接执行,没有第二人确认:提现放行、调整用户余额、人工入账 等」+「点开看全部」(展开写全部 9 类与其余 2 类)+「调整审批设置」(页内滚到「审批设置」卡,顶栏 fixed 52px,留 68px 边距);平静态(总开关开 · 全默认)「当前所有受控操作都需要多人确认」(success 色)。在页面里改一类的人数并保存后,条随配置重取(9 → 8 类)。
**审计页**:`/admin/audit` 里 11 类审批事项的 `approval.submit` 行「申请事项」全部显示中文名,`approval.executed` 行显示「启用营销活动」。

收尾:夹具 `--clean` 后回查 租户 / 操作员 / 角色 / 审批单 / 审计行 / 会话 / 站内信 全为 0;:3120 上自己起的 next-server 已停(只杀自己那条进程链)。

## 3. 证伪(2 份,均核过错误文案点名被拆项)

| | 拆法 | 结果 |
|---|---|---|
| F1 `F1-单人操作判定改恒多人.log` | `approvalSingleOperator.ts` 里 `(required > 0 ? multi : solo).push(item)` 改成恒 `multi.push(item)` | 末行 `EXIT=1`;5 条红:「总开关关着(默认)…」`'calm' !== 'warning'`、「只有一类被单独调成 0」、「分组口径 = 运行时 requiredFor」等 |
| F2 `F2-删审批标签叶子里一个键.log` | `approvalLabels.ts` 删掉 `'promo.activate'` 一行 | 末行 `EXIT=1`;红点名:「审批动作「promo.activate」在 approvalLabels 里没有中文标签」+ 审计页那条「approval.submit 里「promo.activate」显示成了「promo.activate」」 |

恢复只用改前 `cp` 的字节级备份(命令里没有 git),`cmp` 回读一致,`git status` 干净。

## 4. 与既有守卫

`clientBundleSafety`(叶子干净、审计详情不引 `approvalSpec`)· `adminTable`(审批表仍是 `AdminTable ghost reload={() => load(page)}`)· `adminListPaging`(页头仍从注册表渲染)· `auditDetailSpec` · `approvalSpec` 均在全量里绿。

## 5. features.xlsx

按任务单只改了 `docs/features.gen.py`,**没提交 `features.xlsx`**。为让终点全量里 `docsTooling`(xlsx 与 `ROWS` 一致)不红,跑全量前本地临时重生成了 xlsx,跑完用 `cp` 备份还原(工作树里不带这个改动)。指挥官合并后需 `npm run features`。

## 终点数字

`npm run typecheck` EXIT=0 · `npm test` `# tests 7694 / # pass 7694 / # fail 0` EXIT=0 · `npm run docs:check` EXIT=0(`typecheck-终点.log` / `npm-test-终点.log` / `docs-check-终点.log`)。
