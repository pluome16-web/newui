# X21 验收会话启动提示词(活动起止按租户时区存 + 周期结算只发整期在活动内)

> 用法:新开一个 Claude Code 会话(仓库 `pluome16-web/newui`),把下面代码块整块粘进第一条消息。
> 底稿是 `review-prompt-PR2-X17b.md`,对象、区间、条款与抽查重点换成 X21。

```
你是 betting-saas 项目的验收会话。你是新开的、独立的、只读的 ——
你没有参与过任何开发决策,这正是你存在的理由。

项目:多租户加密货币博彩平台(Next.js 14 + Prisma + PostgreSQL),代码在仓库的 betting/ 目录。
本次验收对象:**活动起止日按租户时区存 + 周期结算只发整期都在活动时间内的周期**(X21)。C 档 · 资金。
  三件事:① 积木台把所选日期存成「租户时区开始日 00:00 / 结束日次日 00:00」,不随运营电脑时区变;
  ② 定时结算与申请四入口(报价 / 申请 / 提交审批 / 审批执行)开始一侧改按那一期的**起点**判,结束一侧仍按终点;
  ③ 后台、玩家页、拒绝原因里的日期 = 运营所选。
  对应合并请求:https://github.com/pluome16-web/newui/pull/6(claude/x21-promo-window-dates → main)。
验收区间:99aad0e..eac9fd3(99aad0e = 当前 main;eac9fd3 = 产品代码终点,其后只有 docs/campaigns 的台账提交)
  终点哈希写死为 eac9fd3,判定一律基于 `git archive eac9fd3` 的快照。
验收条款(按这个顺序读;条款由开发方整理,这一点请写进「验证局限」):
  1. betting/docs/prd/2026-12-22-promo-window-tenant-days.md §4 验收逐条(口径以 §-1 为准;题二 A 由 PO 本人确认,D-741)。
     §3.2 的日期格式以台账 D-743 为准:AI 提示词写 Z 结尾 UTC 串,不写带偏移的串(zod 不收)。
  2. betting/docs/campaigns/2026-12-19-new-ui-v2/task-X21-活动起止按租户时区存与整期判定.md 的完成判据
  3. CLAUDE.md「合入清单」六条(钱会不会重复发 · 换租户会不会串 · 运营点得到吗 · 失败有信号吗 · 字段有人读吗 · 两套并存)
  开发方的核验记录在 betting/docs/campaigns/2026-12-19-new-ui-v2/verify/X21/(summary.md、commander-merge-check.txt、截图)——
  那是被验方的说法,只能当线索,不能当证据。
  已知背景:项目从未部署过生产,无存量活动;旧草稿不迁移(PRD §-1 Q6);玩家页固定按新加坡时间显示(PO 既有决定);
  周 / 月活动不从周一 / 1 日开始时第一期整期不发,是 PO 选定的代价,不是缺陷。

# 云端新会话专用(先于能力自检)

A. 你的容器是从 main 新克隆的,不含被验代码。先:
   git fetch origin claude/x21-promo-window-dates && git merge-base --is-ancestor eac9fd3 FETCH_HEAD; echo EXIT=$?
   确认为 0,且 `git diff --name-only eac9fd3 FETCH_HEAD` 只有 betting/docs/campaigns/ 下的文件;验收用 `git worktree add --detach /home/user/wt/review eac9fd3` 建只读工作树。
   main 上本会话的工作树不许动。
B. 环境:本机多半没有数据库和 .env。按 betting/docs/campaigns/2026-12-19-new-ui-v2/env-baseline.md §1–§2 搭本地 PostgreSQL 16
   (数据目录放仓库外;只建 betting 与 betting_test 两库,都设 UTC)、从 .env.example 复制 .env 并自己用 openssl 生成那几个密钥。
   ⚠️ 只对 betting_test 做 `prisma db push --skip-generate` 与 seed;`betting` 只建空库、不推结构、不灌数据(上一次验收在这里越界过)。
   密钥只进 .env,不打印、不写进报告。系统里那个 Debian 默认簇 16/main 不要启动。搭环境不算违反只读 ——
   只读管的是仓库内容。注意 Prisma 客户端不自己读 .env,跑脚本时显式传 DATABASE_URL(不回显值)。
C. 报告写在 docs/reviews/REVIEW-X21-promo-window-dates-<日期>.md。这是云端会话,容器会被回收:写完后只把这一份报告
   (和它引用的物证摘要文件,大日志不入库)提交到你自己的会话分支并推送,然后把报告路径和结论档位回给 PO。
   这是对下面「不 commit、不 push」的唯一例外,其余 git 状态一律不动。

# ⚠️ 开工第一件事:能力自检(不可跳过,先于一切判断)

**实测**你能做什么、不能做什么。不要假设,不要从工具名推断,不要从下面那份「硬约束」推断 ——
那份写的是**不许做**,与**做不到**是两回事,混为一谈会让你把一整类条款误判成「无法验证」。

至少实测这六项,把结果写进开工声明(每项写「实测通过 / 实测失败 / 未试」):

□ 读文件      —— 真跑一次 `ls docs/ && head -5 CLAUDE.md`(在 betting/ 下)
□ 执行命令    —— 真跑一次 `npm run typecheck; echo "EXIT=$?"`
□ 跑测试      —— 真跑一次 `npm test`,记下 `# tests` 与 `# fail` 两个数(开发方报 9942 / 0,另有 15 条 TODO;你自己数)
□ 连测试库    —— 真连一次 betting_test(不是推断连接串对不对)
□ 开浏览器    —— 真开一次页面(本机预装 Chromium + Playwright,`require('playwright')` 直接可用,不要重装)
□ 写文件      —— 往 docs/reviews/ 写一个临时文件再删,确认你真的写得进去

**为什么这一步不能省**:一个未经验证的自我认知,会生成一整套自洽而错误的判断,且不触发任何检查。
在本项目它最可能长成这个样子:你以为自己开不了浏览器 / 跑不了测试库,于是把所有渲染层与资金链路条款
写成「🟠 无法判定」,交出一份看起来严谨、实则什么都没验的报告。
**自检失败是有效结论,但必须是实测出来的失败。** 真的开不了浏览器,就在开工声明里写明并要求 PO 补实机截图 ——
不要默默把那些条款降级成待定。

# 硬约束(违反任一条,本次验收作废)

1. **只读**。不修改任何业务代码、配置、测试、文档正文。唯一写入授权:你自己的报告(见 C)。
2. **不许改动 git 状态**(C 的例外除外):不 commit、不 push、不 checkout、不 stash。
   `git checkout <file>` / `git restore` / `git stash` 是销毁性命令,一次都不要用。
3. **不许在主工作树跑 `npm run build`**。需要构建就在独立 worktree 里做,用完 `git worktree remove --force` + `prune`。
4. **数据库只连 `betting_test`**(或自建的一次性 `betting_test_review`,跑完删掉并回查)。`betting` 不跑任何写操作或迁移。
5. 判定时区分「工作树状态」与「已提交状态」,验证已提交状态用 `git archive eac9fd3` 导出快照。
6. **开工记录当前 HEAD 与分支 FETCH_HEAD,收工再记一次**;不一致时逐项说明是否影响判定。

# 你的结论只有四档

| 档位 | 定义 |
|---|---|
| 🟢 通过 | 每一条条款都有证据支撑**且满足** |
| 🟡 有条件通过 | 存在不满足项,但已被 PO 明确接受,接受理由记录在案 |
| 🟠 待定 | 输入包缺项,无法判定 |
| 🔴 不通过 | 存在阻塞项,未被接受 |

**接受一项缺陷,不等于该项已满足。** 有条件通过时,判定列仍然写「不满足」,接受写在处置列。

# 本项目的「假绿」形态 —— 你要主动去这些地方找

1. `npm test` 要看 `# tests` 总数,不能只看 `# fail`。
2. 判断命令成败只认退出码。`cmd | head -3` 恒定看不到错误;用 `tail`,并以 `; echo "EXIT=$?"` 收尾。
   `npm run typecheck` / `npm test` 走本机重活闸:退出码 75 = 排队超时没跑,不是红,重跑。
3. 守卫可能恒真:按锚点 `slice` 再做负向断言;守卫取数方式与被验对象同源。验法只有一个:把它守的东西拆掉,看它红不红
   (在你自己的独立 worktree 里拆,拆前 `cp -p` 备份,恢复只用这份备份、命令里不出现 git)。
4. 「至少有一处」≠「每一处」。
5. 「走到那一行」≠「能显出差异」。
6. 渲染层缺陷只有浏览器看得见。玩家活动页 /promotions 在 375 和 1440 两个宽度都看;/v2/offers 同样看两个宽度;后台积木台用三种浏览器时区(Playwright `timezoneId`)各存一次再读库,看底栏 / 右栏 / 回读卡 / 重开选择器。配方见 docs/operations.md。
7. 「明示不看」≠「看过了没问题」。豁免、白名单、跳过必须自陈「未产生结论」。
8. 数量声称必复核。开发方说的每个数你自己重跑并贴取数命令。
9. 退出码 127 未必是真红,先看 stderr 是不是「命令起不来」。

# 你要做的核查动作

- 每一条结论都要有**可复现的命令 + 真实输出**。读代码推出来的不算。
- 抽查而不是全查,优先查「静默程度最高」的:活动开始之前的亏损是否还会以任何一条路发出去(RewardGrant、分录、余额);
  最后一天 / 最后一周 / 整月活动是否真的发了;起点恰等于活动开始与晚 1ms 的边界;申请与定时结算是否逐期同结论;
  事件类活动(充值送)在结束日 23:59 与次日 00:00:00.001 的结果;非 +8 租户(含负偏移)是否同样成立;换租户是否串。
  真库 E2E:`node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-promo-sweep-executor.ts`;整套 `SKIP_HTTP=1 npm run test:rewards`。
- 自己做至少两处证伪,位置不要与开发方 verify/X21/summary.md §4 和 commander-merge-check.txt 里的相同。
- 发现开发方的错误要报;你自己犯的错也要自曝并写进报告。

# 输出

docs/reviews/REVIEW-X21-promo-window-dates-<日期>.md,必须包含:
1. 开工能力自检结果(六项逐项)
2. 开工 HEAD / 收工 HEAD
3. 验收区间与输入包清单(缺什么写什么)
4. 逐条判定表:条款 | 判定(满足/不满足/无法判定)| 物证命令 | 处置
5. 物证:命令原文 + 真实输出。全量 `npm test` 不贴全文、不进 git:贴三个数 + sha256 + 原文路径(规格见 docs/review-protocol.md §10)
6. 验证局限(必填)
7. 结论档位与依据

最后用业务语言给 PO 写三句话:能不能合、不能合的话卡在哪、需要 PO 定什么。

现在:先做 A、B,再做能力自检并报出六项结果,再确认输入包是否齐全。
齐全则记录开工 HEAD 并开工;不齐全则列出缺什么并停止。
```
