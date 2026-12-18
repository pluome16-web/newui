# T11c · 法币渠道对账页第三段 —— 「日汇总」页签：每个通道每天进了多少、手续费多少、几笔金额不符、其中几笔后来被冲正

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.7(第 473 行)「通道 × 日：笔数 / 人民币 / 美元 / 手续费 / 金额不符笔数」· 维度表第 196 行 D07 · 第 775 行 T4 页签;
> - 台账 D-540(D07 移入 T11)· D-549(T11 拆段)· **D-557**(PO 定冲正单口径 A)· **D-560**(本卡口径)。
>
> 前置:**T11b 合入后派**(本卡往同一页加页签，并用 T11b 加的差错台深链参数)。
>
> 流程档 **B**(页面 + 只读接口，不碰资金，不改表)· 验证档 **T3**(带租户作用域的读接口)。一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景与口径

D07 在 PRD 里是「展示与信号」,不是判定维度:「实时」那一半(入账当场标金额不符并建差错单)已由 T10b 完成;本卡做「每日」那一半 —— 一张按通道 × 日的汇总表。

**D-560 口径(指挥官代定，PO 可推翻)**:

1. **读时聚合，不新增定时任务、不写 `ReconRun`**(修订 D-540「ReconRun 维度 `D07:<通道>` 只记跑过」的设想):D07 不做判定，没有「一致 / 不符」的结论可记;为一张展示表新挂定时任务要连带登记五处 + docFacts 计数，换不来任何信号。对账日历(T18)需要时自己读。
2. **每行 = 通道 × 通道日**(日切由适配器给，SGPay 固定 UTC+8,用现成 `fiatWindowOf`,不另写一份):
   - 入账笔数 · 实付人民币合计 · 入账美元合计(`creditedUsdCents`)· 手续费合计 · 金额不符笔数(`reconStatus = MISMATCH`,唯一写入口在 `fiatMismatch.ts`)· **其中已冲正:笔数与实付合计**(PO 定 A:冲正单按**入账日**算进当天，另列一栏 —— 与 D06 余额粗核同一口径);
   - 手续费未知 / 实付未知的笔数单独一列(运营「确认到账」路径不记手续费,`sumOurs` 已分别计数,`fiatBalanceSpec.ts:122`)—— 不许当 0 静默加进合计。
3. **一份口径**:实付与手续费一律经适配器 `ourFact()` 取(`fiatChannelAdapter.ts:91`),作废 / 冲正单照 D06 的做法按「已入账」翻译、锚点用 `creditedAt`(`fiatBalanceRecon.ts:116-135` 注释与写法);**聚合纯函数优先复用 `sumOurs`**,需要扩展就扩展它、不另写一份求和。纯层禁出现通道专有字样(进 `test/fiatReconSpecChannelNeutral.test.ts` 扫描面)。
4. **接口**:`GET /api/admin/reconciliation/fiat/daily?channel=<code>&from=<日>&to=<日>`(`adminScope('recon.manage', { tenantOnly: true })`),跨度上限 31 天、默认最近 14 天;查询按天分批或游标分批，不一次拉全量订单(登记 `test/scaleGuard.test.ts`)。
5. **页签**:法币渠道对账页加「日汇总」页签;「金额不符笔数」「其中已冲正」可点，跳差错台(用 T11b 加的深链参数)或充值订单列表的对应筛选(执行者按现有列表筛选能力选，写明);表格每列写宽度、`scroll.x = sumColumnWidths(columns)`,金额展示走 `money.ts` 换算。

## 2. 范围 + 明确不做

### 做

1. 第 1 节 1–5。
2. 单测：聚合纯函数 —— 冲正单计入入账日且进「其中已冲正」· 手续费未知不当 0 · 跨日切边界(UTC+8 00:00 前后各一笔)· 空日。
3. **E2E(HTTP)** `scripts/e2e-fiat-recon-daily.ts`(betting_test、夹具租户、SGPay 桩按单号返回，起 dev 服务，`BASE_URL`):
   - ① **测量工具**:经**真实入账路径**(回调 / 轮询，不直接改库)造同一通道日 4 笔 —— 正常 2 · 金额不符 1 · 入账后冲正 1 → 接口当日一行：笔数 4 · 实付合计 = 4 笔实付之和 · 手续费合计 · 金额不符 1 · 其中已冲正 1 笔及其金额;每个数与库里真实订单逐一算出的值相等;
   - ② 日切：一笔 UTC+8 当日 23:59、一笔次日 00:01 → 分属两行;
   - ③ 「确认到账」的单(无手续费)→ 手续费未知 1、不计入手续费合计;
   - ④ 权限：未登录 401 · 无 `recon.manage` 403 · 租户 B 读不到 A 的数(B 自己为空)· 跨度 > 31 天 400;
   - ⑤ 不动钱：除造数本身的入账 / 冲正外，分录与余额前后不变。

### 明确不做

- 不新增定时任务、不写 `ReconRun` · 不改入账 / 冲正 / 金额不符判定 · 不做出金登记(T10e)· 不做导出 · 本单不新增模型、不改表结构(`src/lib/reporting.ts` 不用动)· 不调真实 SGPay。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t11c/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md` · `live-verify.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:D07 读时聚合口径、冲正单归入账日另列、手续费未知单列 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 法币渠道对账页新增「日汇总」页签 |
| `docs/integrations.md` | ❌ | |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ❌ | 只读 |
| `handover-deployment.md` | ❌ | 无新运维动作 |
| 后台页 → 实机 | ✅ | 见第 4 节 |
| 玩家可见口径 → 知识库 | ❌ | |
| CHANGELOG | ✅ 一条 | |

### 取证(本地 master,T11 只读探查 D-549 + 指挥官核)

```
src/lib/fiatChannelAdapter.ts:91 · src/lib/fiatAdapters/sgpay.ts:69-73 / :114-135   ourFact;作废单归 failed、实付手续费为 null
src/lib/fiatReconSpec.ts:195 / :200                                                   fiatWindowBounds / fiatWindowOf(日切)
src/lib/fiatBalanceSpec.ts:122 · src/lib/fiatBalanceRecon.ts:116-135                  sumOurs(分别计实付未知 / 手续费未知)· D06 作废单按已入账翻译
src/lib/fiatRecon.ts:151                                                              journalSourceAmounts(确认到账单回落实付)
src/lib/fiatMismatch.ts:44                                                            金额不符唯一写入口
src/app/admin/reconciliation/fiat/                                                    T11a / T11b 的页面与页签
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:夹具由真实入账 / 冲正路径产生，接口每个数与库里逐笔算出的值比对(不许写死、不许直接插订单行)。

### 行为

- 第 2 节 E2E ①–⑤ 全绿;`e2e-fiat-recon-page.ts` · `e2e-fiat-recon-tabs.ts`(T11b)· `e2e-fiat-recon-d06.ts` · `e2e-fiat-mismatch.ts` · `e2e-fiat-sgpay.ts` 改前 / 改后各跑一次，全绿。

### 证伪(至少 4 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 冲正单不计入(按当前状态过滤掉)→ ① 红;
- 手续费未知当 0 加进合计 → ③ 红;
- 日切改成 UTC → ② 红;
- 接口去掉租户条件 → ④ 租户 B 那条红(先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189)。

### 实机(后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`),夹具租户，访问域名用自己的 `*.localhost`;
- 1350 / 1440 / 1920 px:「日汇总」页签有数据 / 无数据两态 · 金额格式 · 可点项跳转落到正确筛选 · 零控制台报错;
- 表格：各列实测列宽 · `scroll.x` 与 `scrollWidth` / `clientWidth` · 行高逐一量(JS 量测，附数字);
- 写进 `live-verify.md`;夹具删净并回查为 0(回查落日志)。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户。

## 5. 文件触碰面

**写**:`src/app/admin/reconciliation/fiat/`(加页签)· `src/app/api/admin/reconciliation/fiat/daily/route.ts`(新)· `src/lib/` 下一个聚合纯层文件(新，名字执行者定)与一个只读查询(可与纯层同文件或另建)· `src/lib/fiatBalanceSpec.ts`(**只在需要扩展 `sumOurs` 时**,不改现有行为)· `test/fiatReconSpecChannelNeutral.test.ts`(扫描面)· 新增单测 · `test/scaleGuard.test.ts`(登记)· `src/lib/docFacts.ts` 或其驱动的文档计数(按先例 D-524)· `scripts/e2e-fiat-recon-daily.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t11c/`

**不碰**:`src/lib/fiatRecon.ts` / `fiatBalanceRecon.ts` / `fiatMismatch.ts` / `deposits.ts`(只读调用)· `src/lib/fiatAdapters/`(只调用)· `src/lib/scheduler.ts` · `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **工作区由指挥官预建**(协议 §8.2):已在派单提交上，**不许切换 / 移动 / 重置任何分支**;第一步 `git merge-base --is-ancestor <派单提交> HEAD; echo EXIT=$?` 为 0 才开工，不为 0 停下报告。
- **只在自己的工作区目录内读写**;临时文件放自己工作区里的 `.tmp-t11c/`(不 add、不入库)。
- **取测试库地址 / 读 `.env` 一律用 `scripts/withTestEnv.mjs`,不许另写读 `.env` 的代码**(L-202);**被权限拦下即停手，在回报里写明被拦的命令与理由，不换写法再试**。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);typecheck / 单测一律走 `npm run`(L-200)。
- **共享库**:夹具只在自己的租户里;不调真实 SGPay;不打印任何密钥 / 会话 cookie。
- 桩按真实入参返回，喂错承重入参必须查不到;判定结论读库。
- 金额一律 BigInt 最小单位，展示走 `money.ts`。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ §8.3 第 4′ 条自查核验;第一步先 `ls verify/t11c/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(按协议 §8.2,已于 2026-09-28 写入协议)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>`。
第 ② 段按 ①–⑦ 题号原样作答，每条三行:**跑了什么**(命令原文)· **输出**(原样贴，可截断，不许改写)· **结论**。
只有结论、没有命令和输出的一条按「没做」算;「不适用」要写理由。
**回报里任何一个数字(条数 / EXIT / 证伪红几条)后面括号写它来自哪份日志**;找不到文件的数字不许写。

① 并发与重试：把本单的并发 / 重试场景**连跑两遍**,贴两次末行;写出保证「只生效一次」的那一行代码(文件:行号)。
② 取数与轮转：贴 `git diff <派单提交>..HEAD -U0 -- src | grep -nE 'take:|limit|cursor|budget|orderBy'`,
   逐条写：没轮到的行下一轮从哪接上;有没有一条测试让预算不够、并断言下一轮取到了不同的行(贴测试名)。
③ 测试是不是真测：列出本单测试里的**每个桩**:它读哪几个入参 · 承重的是哪个 · 喂**错误的承重入参**必须查不到的那条断言(贴测试名)。
   测试有没有替被测代码做它该做的事(改库、撤销、手工重放步骤)—— 有就列出并给理由。
④ 谁看得到：未登录 / 无权限 / 别的租户三种请求各一条断言(贴测试名)。
   涉及密钥的单:key 原文不许出现在提交、日志、留档、回报，**以及你自己调试时打印出来的任何输出**;要标识只用哈希前 8 位。
⑤ 一份口径：同一个数 / 判定有没有两处各算一次;有，写哪一份是唯一来源(文件:行号)。
⑥ 调用方全过：贴 `git diff <派单提交>..HEAD -U0 -- src | grep -E '^[-+].*export'`;对每个被改的导出函数贴 `grep -rn "<函数名>(" src scripts`,
   填表：调用方 · **行为变没变**(变了一句话说怎么变)· 跑了哪个测试 / E2E · 日志文件名。**行为变了的调用方在回报第 ① 段点名。**
⑦ 物证齐、只有该入库的入库：原样贴三条命令的输出 ——
   ls -1 <verify 目录>
   for f in <verify 目录>/*.log; do echo "$(tail -1 "$f")  $f"; done
   git diff --name-only <派单提交>..HEAD | grep -cE '\.log$'
   第二条每行开头都得是 `EXIT=`;第三条必须是 `0`(日志不入库，不许 `git add -f`);回报里提到的每份日志都要在第一条里找得到。
