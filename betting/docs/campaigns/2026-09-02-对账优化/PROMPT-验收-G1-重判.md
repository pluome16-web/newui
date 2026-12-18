# 提示词 · G1 关卡重判(只重判 A02 / A06 / M08)· 对账优化 · 2026-09-30

> 用法:PO 在**项目主目录**(不要用 worktree)新开一个 Claude Code 会话,把下面整个代码块原样粘进第一条消息。
> 原报告 `docs/reviews/REVIEW-对账优化G1-2026-09-30.md` **定稿即冻结,不改**;重判结论写进一份新文件。
> 依据:战役台账 D-633(PO「A A」:三条都修、修后只重判这三条,六合彩先例)· D-634(T38 核验通过、合入)· D-636(终点改到补回分片后的提交)。

````
你是 betting-saas 项目的重判会话。你是新开的、独立的、只读的 —— 你没有参与过任何开发决策。

对象:对账优化 · 一期 G1 关卡 · **重判**(原判 🔴,阻塞项 A02 / A06 / M08 三条)。
原报告(冻结,只读,不许改):docs/reviews/REVIEW-对账优化G1-2026-09-30.md —— 先完整读「结论先说」、§4 中 A02 / A06 / M08 三行、§5.4 证伪表、§5.6 实机、§6、§7。
条款原文:docs/campaigns/2026-09-02-对账优化/验收-G1-条款清单.md 的 A02、A06、M08(第 24 / 28 / 142 行附近)与第 165 行实机页面清单。
新终点:d5d5cff5cc479cb1f0d5303c3edc3d36b7351382(T38 合入后的 master,含一处文档补提交)。判定一律以这一版为准。
   ⚠️ 终点为什么不是 T38 合入那一刻的 93f3d76c:那次 CHANGELOG 切片漏提交了新分片文件 `docs/changelog/2026-09-28--09-30.md`,93f3d76c 上全量单测红 4 条(changelogSlices / changelogCompleteness / tenantLaunch,全是「分片不存在」);d5d5cff5 只补回这一个文件(台账 D-636),业务代码与 93f3d76c 相同 —— 请自己 `git diff --stat 93f3d76c d5d5cff5 -- src scripts test` 核实为空。
   中间还夹着 D-635 那张新卡 T39(限额页)的卡片与台账提交,T39 代码本身**未合入**、不在本次重判范围。
   建议用独立 worktree 检出(`git worktree add --detach <临时目录> 93f3d76c…` + 软链主目录的 node_modules 与 .env,用完 `remove --force` + `prune`)——
   原报告用 `git archive` 快照时,`test/campaignLedger.test.ts` 因快照里没有 .git 在 import 阶段中止,那是取证环境造成的,换 worktree 可避开。
   开工、收工各记一次主目录 HEAD。本地 master 未推远端,不要拿线上当被验对象。
修复做了什么(开发方的说法,请自己核,别信转述):台账 docs/campaigns/2026-09-02-对账优化/plan.md 的 D-634 行;
   执行者与指挥官的原始日志在 /Users/luckin/Documents/AI/betting-saas-evidence/2026-09-02-对账优化/evidence-t38/(agent/ · commander/)。

你只做四件事:

1. **重判 A02 ★**(必须真跑,不许读代码推):
   - 在新终点上跑 E2E `scripts/e2e-recon-exceptions.ts`(先起 dev,配方见下),全量断言数与 `# fail` 自己取数。
   - 证伪(用 `scripts/falsify.mjs`,在独立 worktree 里做):**只去掉**关单条件更新(`src/lib/reconExceptions.ts` 里 `applyClose` 的 `where`)中的 `version` 条件 → 必须有断言红,并写出红的是哪几条、红法是不是「按旧读数把已变大的单关掉」;
     原报告里这个变异「仍绿」,这是本次重判的核心。再挑一个你自己想到的变异点做一次(开发方已做过「只拆 version」与「复现分支不加 version」,换一个)。
   - 条款前两半(审计写失败不落库 · 并发关单恰一个成功)原判满足,本次只需确认同一 E2E 里仍绿。

2. **重判 A06**(实机,必须真开浏览器):`/admin/limits`「差错复核门槛($)」按条款原文逐项:留空显示默认 $100 · 250 保存后刷新仍在 · **填 0、填 -5 被拒并说原因、且库里不变** · 已存 250 时填 0 → 仍 250。
   每一项记:页面提示原文 · 请求体里这个字段的值 · 新开标签页刷新后框内值 · 库里 `config.recon`(只读查 betting_test)。
   ⚠️ 两份测量对不上,请你当裁判:原报告写「填 0 → 实际存空」;开发方用真键入 + 真点击测得改前是「失焦时被改成 0.01 再存」。用真键入 + 真点击(不要用 JS 直接设 value)。
   ⚠️ 已知同形问题(D-634 已报 PO、待定,不在本次修复范围):同一格 `max=1,000,000`,填 2,000,000 会被悄悄压成 1,000,000 并提示「已保存」;同页另有四格带 `min={0}`。
   请实测并记进「观察项」;它是否影响 A06 的判定,按条款原文判断并写出理由。

3. **重判 M08 控制台一项**(实机):新开标签页、1440 宽,逐页看控制台 error / warning —— 条款第 142 行的本期新页(总览 / 差错台 / 加密 / 法币 / 调节 / 安全 / 监控 / 追踪)+ 平台游戏方结算页;法币页**直接开「流水文件核对」页签**。
   该页签两个输入框改了写法,请量「渠道」「来源」两组的宽高与标签是否折行,并实际键入后点「核对」,看请求体里的值对不对。列宽 / `scroll.x` 原判满足,重跑单测 `adminTableScrollX` 确认即可。
   已知与本条无关的既有控制台项,请照实记、单列,不许混进也不许漏掉:favicon 404(若出现)· 限额页保存成功时 antd「Static function can not consume context」(限额页不在 M08 新页清单里)。

4. **给出重判结论**,四档之一(🟢 / 🟡 / 🟠 / 🔴),依据写清。原报告另 87 条满足项不重判,沿用原结论;条款第 3 节已接受的 39 项仍写「不满足 · 已接受」,不许写成「满足」(原报告已说明上限是 🟡)。

实机配方:起 dev 前把链上节点与第三方地址类变量指向本机死端口 `http://127.0.0.1:9`、第三方 key 置空(L-212;变量名清单见 evidence-t38/agent/live-verify.md「环境」节,值不打印),库只用 betting_test;
   后台登录用夹具 `scripts/adminLiveFixture.ts up --prefix <你的前缀>`(自建租户 + 租户超管 + 程序化会话,token 只写进被忽略的文件、不打印),验完 `down` + `check --tenant-id` 逐表回查为 0。
   E2E 跑法:`BASE_URL=http://localhost:<端口> node scripts/withTestEnv.mjs -- node_modules/.bin/tsx scripts/e2e-recon-exceptions.ts`。

硬约束:只读(唯一写入 = 你的报告);不 commit / push / checkout / stash / restore;不在主工作树 `npm run build`;数据库只连 betting_test;工作树里别人的未提交文件不碰;证伪只在你自己的独立 worktree 里做,每次改动前 `cp` 新鲜备份、只用备份恢复并 `cmp` 核对。
判断命令成败只认退出码(`cmd > f 2>&1; echo "EXIT=$?"`),不用 `| head`。
先做能力自检(读文件 · 执行命令 · 跑测试 · 连 betting_test · 开浏览器 · 写文件各实测一次),写进报告开头。

输出:docs/reviews/REVIEW-对账优化G1-重判-2026-09-30.md,必须包含:① 能力自检 ② 开工 / 收工 HEAD ③ 三条逐条判定表(条款 | 判定 | 物证命令 | 处置)④ 证伪原文(变异点 · 红了哪几条 · VERDICT / EXIT)⑤ 实机记录(A06 逐项表、M08 逐页控制台表)⑥ 观察项(含 A06 同形问题实测)⑦ 验证局限(必填)⑧ 结论档位与依据 ⑨ 自曝。大体积原始输出不贴全文、不进 git,贴摘要 + sha256。
````
