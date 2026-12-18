# T52 · 拆单检测 —— 验证物证索引

> 战役「风控与审计整改」批 5 第三张。档位 C(风控判定 + 配置 + 后台页 + 类型登记五处联动)。
> 原始全量输出都在 worktree 里(`*.log`,已被 git 忽略,不入库);这里只放摘要与各份证伪的留档。

## 1. 基线与新旧测试总数

| | `# tests` | `# pass` | `# fail` | 说明 |
|---|---|---|---|---|
| 开工基线(master `0253b0c1` 上) | 7438 | 7437 | 1 | 那 1 条红是 `taskSpecCriteria`「活战役里碰页面 / 组件的每张派单,完成判据都含实机证据条款」,点名任务单 task-36 与本单:任务单第 5 节的 `src/app/**/RiskRulesForm.tsx` 通配写法被派单守卫当成玩家页。指挥官已在 master 修了任务单(`a042b489`),**不是本单代码问题,本单没碰守卫与任务单** |
| 收尾(本分支) | 见下方「收尾判据」 | | | 新增 31 条,列在下面 |

新增 31 条 = `test/splitWithdrawal.test.ts` 23 条(前置 1 · 判定口径与夹值 10 · 类型 / 配置登记七处各一条 · 接线五条)+ `controlWeakening` 三个叶子的放松方向各一条(方向表加了 `minCount` / `windowHours` 两行,`enabled` 由 `RISK_RULE_DEFAULTS` 现算)+ `riskCaseModel` 拆单落点一条 + `e2eCleanupGuard` 两份新脚本各两条(收尾接共享出口 · 不许自己 `process.exit`)。另有两条**改了名 / 锚点、意图不变**:`riskCaseModel` 「行为型恰为 PRD 定的那几种」(集合加了 `split_withdrawal`)、`withdrawalRiskVerdict` 「先判后写」(最后一条规则的锚点从过账套现改成拆单命中那一句,断言意图 —— 写标记 / 告警必须排在最后一条规则判完之后 —— 一字没变,并加了一条「拆单确实排在过账套现之后」防锚点静默失效)。`fundsGateValues` ⑥(搬运等价性,对拍的是搬运前那份**冻结原文**)加了一份「搬运之后才加进来的规则组」名单,新组不在原文里所以从对拍里剔掉,其余组一组不许剔。

## 2. 物证

| 项 | 命令 | 结果 |
|---|---|---|
| 新增单测 | `npx tsx --test test/splitWithdrawal.test.ts` | 23 / 23 绿 |
| E2E · 提现接口本体(betting_test) | `scripts/e2e-split-withdrawal.ts` | 23 条 `✓` 0 条 `✗`,`EXIT=0`(两次:改 E2E 夹具前后各一次) |
| E2E · 配置面 HTTP(betting_test + `next dev -p 3161`,`PLATFORM_ADMIN_HOST=` 置空) | `scripts/e2e-split-withdrawal-http.ts` | 3 组断言全过,`EXIT=0` |
| 既有相关 E2E 不受影响 | `e2e-risk-detection` · `e2e-risk-band` · `e2e-risk-eval-signal` · `e2e-promo-withdrawal-holds` · `e2e-risk-case` | 五份各 `EXIT=0`、0 条 `✗` |
| 夹具残留 | 收尾按 `e2e-t52*` / `t52live*` 查 `betting_test` 的租户与玩家 | 租户 0 · 玩家 0(含 F4 那次 E2E 故意跑红后的收尾、实机夹具的 purge) |

E2E 每一组都造了「若被误数就会命中」的对照形状(纪律 ②⁶):窗口外 2 笔 + 失败 1 笔 + 取消 1 笔的历史再提 → 第 1 笔不命中;窗口 1 小时 vs 24 小时同一批 2 小时前的历史;被单笔上限拒绝的 4 次尝试不留提现单、后面成功的 4 笔都不命中、成功的第 5 笔才命中;别的玩家已提 4 笔不影响本玩家、那位玩家自己的第 5 笔命中。

## 3. 证伪(每份一个文件,末行 `EXIT=1`)

| # | 拆的东西 | 留档 | 点名了什么 |
|---|---|---|---|
| F1 | `>=` 改 `>` | `F1-阈值判定改成大于不含等于.md` | 「第 5 笔(含本笔)起要转人工」 |
| F2 | 含本笔 → 不含本笔 | `F2-含本笔改成不含本笔.md` | 「含本笔不对:4 笔旧单 + 本笔应恰好是 5」(第一轮文案对少数一笔这个方向是反的,已改成两个方向都说得通再重跑) |
| F3 | 失败 / 取消 / 驳回也计入 | `F3-失败取消驳回也计入.md` | 「FAILED 的提现被算进了拆单笔数」 |
| F4 | `RISK_CASE_KIND` 拿掉拆单(变事件型) | `F4-案件种类登记拿掉(变事件型).md` | 单测三条 + E2E「案件累加:第 6 笔命中后仍只有 1 个案件…案件 2 通知 2」 |
| F5a | `RISK_LEAVES` 去掉 `windowHours` | `F5a-放松方向登记里漏掉窗口小时.md` | tsc `Property 'windowHours' is missing` + 三条单测 |
| F5b | `minCount` 放松方向写反 | `F5b-放松方向登记里笔数阈值的方向写反.md` | 「minCount 的方向与期望不一致(登记 down,期望 up)」 |
| F6 | zod 整组去掉 `splitWithdrawal` | `F6-服务端zod整组去掉拆单.md` | 既有守卫「risk.splitWithdrawal 不在 PUT 的 zod 里」 |
| F7 | 拆单挪进 `assertWithdrawalLimits` | `F7-拆单挪进硬挡判定.md` | 「拆单被挪进了 assertWithdrawalLimits —— 那是硬挡」 |
| F8 | `RiskRulesForm` 本地 `interface Rules` 不同步 | `F8-风控规则表单的本地接口不同步.md` | 「本地 Rules 接口与 RiskRules 的键对不上」(此前**没有任何守卫**盯这份手抄件) |
| F9 附加 | 拆单查询去掉租户条件 | `F9-拆单查询去掉租户条件(附加).md` | 接线 ③;**`tenantScopeGuard` 没红**(见下) |
| F10 附加 | schema 注释漏掉新类型 | `F10-schema注释里漏掉新类型(附加).md` | 「type 的注释里没有列出 split_withdrawal」 |
| F11 附加 | 窗口下界不划 | `F11-窗口下界不划(附加).md` | 「早于窗口 1 毫秒的还被数进来了」 |

恢复方式:每份证伪改前在**同一条命令里** `cp` 一份新的字节级备份(`t52-bak-<轮次>.log`),跑完 `cp` 回去并 `cmp` 确认字节相同,恢复命令里没有 git、不跨证伪复用备份。证伪之间顺序跑、期间没有构建。

**F9 的发现**:`tenantScopeGuard` 按既有口子 ②(「按行收敛的查询不判」—— `userId: x` 这类单值等值条件视为已收敛)放行了「只带 `userId`、不带 `tenantId`」的那句拆单查询。这不是本单引入的缺陷(口子写在守卫头部),而是说明**拆单查询的租户 + 玩家双重作用域目前只有本单的接线守卫在钉**。

## 4. 实机(后台三页,`next dev -p 3161`,betting_test,程序化会话)

夹具:自建租户 + 一个玩家 4 笔历史完成提现 + 第 5 笔待审,经 `evaluateWithdrawalRisk` 命中(同时命中「异常提现」,因夹具没造充值单,是两条原因并列的真实形态)。

- **风控规则页**:「拆单提现」一组与「过账套现」同形(开关 · 「触发后:转人工审核」标签 · 说明 · 笔数 + 时间窗两个输入),输入框 `aria-valuemin/max` 为 2–1000 / 1–168。第一版说明文字过长在 1350 宽下折成两行,已缩短;1350 与 1920 下该行高度都是 24px(单行)、页面无横向溢出(`scrollWidth = clientWidth`)。保存(笔数 3 · 窗口 48,都是收紧)→ `GET` 与刷新后页面读到的都是 3 / 48,与 HTTP E2E 一致。
- **风控告警页**:两行(异常提现 · 拆单提现)行高一致(1350 宽 66px、1920 宽 49px),类型列写「拆单提现」,详情格写「窗口内提现笔数(含本笔) 5 · 统计窗口(小时) 24」;1920 下表宽 1607 = 容器宽、无横滚;1350 下与该页原有形态一致(表内横滚,列定义本单没碰)。
- **提现审核页**:那笔待审提现的风控标签「需审核」悬停显示「异常提现 · 拆单提现 · 请核实后再放行」;点「通过」弹出「该提现被风控标记为需审核,请确认已核实无误后放行」二次确认(已点取消,没放行)。
- **控制台**:除已登记接受的 antd `InputNumber addonAfter` 弃用告警(`test/adminAntdDeprecations.test.ts` 的 `ACCEPTED`,该页原来就有)外,页面加载没有新增报错;**保存那一下多一条 `[antd: message] Static function can not consume context`** —— 来自 `notifyTenantSave` 没收到页面自己的 message 实例,`tenantSaveNotice.tsx` 头部写明「仍在用静态 message 的页面本来就有那条告警,先原样留着,已交底」,不是本单引入,**本单没动**(见回报 ④)。

## 5. 收尾判据

见回报正文(`EXIT=` 数字以回报为准;本文件在收尾之前写成,不抄数字以免漂)。
