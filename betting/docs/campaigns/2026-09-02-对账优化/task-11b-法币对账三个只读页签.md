# T11b · 法币渠道对账页第二段 —— 逐笔复核 / 余额粗核 / 费率核对三个页签，运营第一次在页面上看到这三项核对的结论

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` 第 775 行(T4 页签)· §3.9(维度每轮四个数 + 覆盖率 + 数据源标签;非「一致」不许显示绿);
> - 台账 D-531(D05)· D-532 / D-537(D06)· D-538 / D-542(D21)· D-549(T11 拆段)· **D-550**(本卡口径)。
>
> 前置:**T11a 合入后派**(本卡往 T11a 建的新页里加页签)。
>
> 流程档 **B**(页面 + 只读接口，不碰资金)· 验证档 **T3**(带租户作用域的读接口)。不改表结构，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景与口径

D05 / D06 / D21 三项核对已经在跑、结论已落库(`ReconRun` 维度 `D05:<通道>` / `D06:<通道>` / `D21:<通道>`;D06 另有 `ChannelBalanceSnapshot` 快照;差错单在差错台),但**没有任何页面读接口** —— 运营只能在差错台看到「建了单的那几张」,看不到「哪天核平了、哪天核不了、覆盖了多少」。可复用的读函数在 `src/lib/reconEvidence.ts`:`latestRun :128` · `latestRunAnyWindow :142` · `runHistory :152` · `balanceSnapshots :188` / `balanceSnapshotsFrom :199`。

**D-550 口径(指挥官代定，PO 可推翻)**:

1. **一个读接口，三个页签共用**:`GET /api/admin/reconciliation/fiat/runs?dimension=D05|D06|D21&channel=<code>&from=<日>&to=<日>`(`adminScope('recon.manage', { tenantOnly: true })`,`dimension` 白名单只收这三个前缀，其它 400;日期跨度上限 62 天、默认最近 30 天)。返回每个 (窗口, 轮次) 的最新一条结论：一致 / 不符 / 核不了 / 待判四个数 · 覆盖率 · 数据源标签 · 核不了原因 · 是否处于熔断;另附该窗口该维度**未关闭差错单数**。D06 额外返回窗口两端快照(时间 · 余额)。**数据全部读现成表，不另算判定**。
2. **逐笔复核页签**:表格按窗口日 × 轮次(T+1 / T+7 / 月末)列四个数 + 覆盖率 + 状态标签。**非「一致」一律不显示绿**(PRD §3.9);熔断中的窗口显示「已熔断，待放行 / 重跑」并链到差错台的熔断横幅。
3. **余额粗核页签**:表格按窗口列：起止快照时间与余额 · 期间我方应得(Σ实付 − Σ手续费)· 差额 · 结论(一致 / 超容差 / 合并待重判 / 核不了及原因)。`balance_down` 的窗口给一句提示「如果是商户出金，到差错台用关闭原因『登记为商户出金』关单(需复核)」+ 链接。**出金登记本卡不做**:PO 指出 SGPay 会时不时被提现，「先登记出金、核余额时扣掉」(PRD 第 195 行原设计)待 PO 定(D-556),选了就另开卡(要新表);本卡只做展示 + 上面这句提示。
4. **费率核对页签**:按窗口列 D21 四个数 + `fee_diff` 未关闭单数;页签顶部列出「在用但**没配合同价**的子通道」(读配置，配置入口在资金托管页，给链接)—— 这些子通道的单全是「核不了」,不提醒运营就不知道要去填。
5. **差错台深链**:`src/app/admin/reconciliation/exceptions/ExceptionsClient.tsx` 现在不读 URL 参数。本卡给它加 `?dimension=<维度前缀>&kind=<细类>&window=<日>` 三个**可选**筛选参数(只影响初始筛选，不改现有交互);三个页签的「去差错台」都走这个深链。不复制详情抽屉。
6. **状态词只有一份**:四态中文词与颜色复用差错台 / 资金监控已有的映射(执行者先 grep 现有映射，找不到再在一处新建);数据源标签同理。
7. **表格规范**:每列写宽度(`COL` 档位常量),`scroll.x = sumColumnWidths(columns)`;时间用 `SnapshotAt`,状态用 `AuditTag`(`.claude/rules/admin-design.md`)。

## 2. 范围 + 明确不做

### 做

1. 第 1 节 1–7。
2. **E2E(HTTP)** `scripts/e2e-fiat-recon-tabs.ts`(betting_test、夹具租户，起 dev 服务，`BASE_URL`):
   - ① **测量工具**:夹具租户直接调现成的 D05 / D06 / D21 一轮(桩按单号返回，照 `e2e-fiat-recon-d05.ts` / `d06` / `d21` 的造法),造出已知结论(例：D05 某窗口 一致 2 · 不符 1 · 核不了 1;D06 某窗口超容差;D21 某窗口 1 张 `fee_diff`)→ 接口返回的每个数与 `ReconRun` / 差错单表读库逐一相等;
   - ② 同一窗口同一轮次跑两遍 → 接口只返回最新一条，不重复计;
   - ③ 权限：未登录 401 · 无 `recon.manage` 403 · 租户 B 读租户 A 的维度 → 只得到 B 自己的(空)· `dimension=D01:TRON` → 400;
   - ④ 没配合同价的子通道 → 出现在费率页签的提醒列表;配上后消失;
   - ⑤ 差错台深链：带 `dimension=D05&kind=amount_diff` 打开 → 初始列表只含该维度该细类(读库比对条数);
   - ⑥ 不动钱：分录、余额、订单状态前后不变。

### 明确不做

- 不做 D07 日汇总(T11c)· 不做文件上传 / 候选匹配 · 不改任何判定逻辑与定时任务 · 不做出金登记(待 PO 定,见第 1 节第 3 条)· 不复制差错台详情抽屉 · 本单不新增模型、不改表结构(`src/lib/reporting.ts` 不用动)。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t11b/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md` · `live-verify.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:D05 / D06 / D21 结论在哪看;差错台深链参数 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 法币渠道对账页新增三个页签 |
| `docs/integrations.md` | ❌ | |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ❌ | 不碰资金逻辑 |
| `handover-deployment.md` | ❌ | 无新运维动作 |
| 后台页 → 实机 | ✅ | 见第 4 节 |
| 玩家可见口径 → 知识库 | ❌ | |
| CHANGELOG | ✅ 一条 | |

### 取证(master `7b346db9`,只读探查)

```
src/lib/fiatRecon.ts:349 / :395 / :300 · fiatReconSpec.ts:42 / :47 / :213 · fiatFeeSpec.ts:31   D05 / D21 结论与存证维度
src/lib/fiatBalanceRecon.ts:72-105 / :144 / :236 / :257         D06 快照 · 合并说明 · balance_down 提示 · 结论
src/lib/reconEvidence.ts:84 / :128 / :142 / :152 / :188 / :199   现成读函数
src/lib/reconExceptionSpec.ts:204-208                            关闭原因「登记为商户出金」(一律复核)
src/app/admin/reconciliation/exceptions/ExceptionsClient.tsx:45 / :178 / :229   不读 URL 参数 · Segmented 视图
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:接口的每个数与库里真实行逐一比对，不许写死(L-190);夹具结论必须由**真实的** D05 / D06 / D21 一轮产生，不许直接往 `ReconRun` 插行(那样测不出接口取错维度 / 取错轮次)。

### 行为

- 第 2 节 E2E ①–⑥ 全绿;`e2e-fiat-recon-d05.ts` · `d06` · `d21` · `e2e-fiat-recon-page.ts`(T11a)· 差错台相关 HTTP E2E(执行者 grep 列出)改前 / 改后各跑一次，全绿。

### 证伪(至少 4 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 接口去掉租户条件 → ③ 租户 B 那条红(先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189);
- 接口不按轮次取最新(取第一条)→ ② 红;
- `dimension` 白名单放开 → ③ 400 那条红;
- 深链参数不生效 → ⑤ 红。

### 实机(后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`),夹具租户，访问域名用自己的 `*.localhost`;
- 1350 / 1440 / 1920 px:三个页签各看一遍(有数据 / 无数据两态)· 非一致不显示绿 · 「去差错台」深链落到正确筛选 · 零控制台报错;
- 三张表：各列实测列宽 · `scroll.x` 与 `scrollWidth` / `clientWidth` · 行高逐一量(JS 量测，附数字);
- 写进 `live-verify.md`;夹具删净并回查为 0(回查落日志)。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户。

## 5. 文件触碰面

**写**:`src/app/admin/reconciliation/fiat/`(加三个页签)· `src/app/api/admin/reconciliation/fiat/runs/route.ts`(新)· `src/lib/` 下一个只读查询文件(新，名字执行者定;若只是组合 `reconEvidence.ts` 的现成函数可直接写在路由里)· `src/app/admin/reconciliation/exceptions/ExceptionsClient.tsx`(只加 URL 初始筛选)· `src/lib/docFacts.ts`(计数)· 受影响的 `test/*.test.ts` + 新守卫 · `scripts/e2e-fiat-recon-tabs.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t11b/`

**不碰**:`src/lib/fiatRecon*.ts` / `fiatBalance*.ts` / `fiatFeeSpec.ts`(只读调用)· `src/lib/reconEvidence.ts`(只调用;确需新增读函数时只追加、不改现有)· `src/lib/reconExceptions*.ts` · 差错台详情抽屉 · `src/lib/scheduler.ts` · `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过就停下报告(派单消息会说明工作区怎么准备)。
- **工作区准备**:软链主树 `node_modules` 与 `.env`,确认 `node_modules/.bin/tsx` 存在;不跑 `npm ci`。
- **临时文件一律放 `<scratchpad>/t11b/` 子目录**(L-199)。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **工作区里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);typecheck / 单测一律走 `npm run`(L-200)。
- **共享库**:调 sweep 必须传 `onlyTenantIds`(L-189);夹具只在自己的租户里;不调真实 SGPay;不打印任何密钥 / 会话 cookie。
- 桩按真实入参返回，喂错承重入参必须查不到;判定结论读库。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ 自查 v2 核验 4′;第一步先 `ls verify/t11b/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(试行 v2,D-534)

**写回报前先重读本节**:`sed -n '/^## 8\./,$p' <本卡路径>` —— 上下文压缩会把它冲掉，试行第一轮 5 张里 2 张因此答成了别的清单。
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
