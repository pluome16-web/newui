# T9a · 加密渠道对账页 —— 充值 / 提现 / 归集 / 地址余额与冻结四个页签：每条链每个窗口日每一轮的最新结论，非一致不绿，一键去差错台

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` §5.1 T3 页(第 774 行)· 看板规则第 483 行 · 覆盖率第 297 行 · 无对象不许绿第 816 行;
> - 台账 **D-569**(T9 摸底结论与拆卡;本卡口径)· D-567 ①(审批驳回文案，PO 定 A,挂本卡带走)。
>
> 流程档 **B**(读接口 + 页面 + 菜单，不碰资金、不改表)· 验证档 **T3**(带租户作用域的读接口)。一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景与口径

后端加密判定已全部完成(D01 充值勾对 · D02 出款反向 · D03 归集反向 · D04 地址余额筛查与冻结 · T+1 / T+7 复核 · 熔断 · 第三方独立取数),**但没有任何加密对账的读接口或页面**。法币那一侧(T11b)已有同形态的结论页签，本卡照它做加密那一侧。

**D-569 口径(指挥官代定，PO 可推翻)**:

1. **只做结论表**:每行 = (链, 窗口日, 轮次) 的**最新一轮** `ReconRun`,列：一致 / 不一致 / 核不了 / 待判四个数 · 覆盖率(`scannedCount / expectedCount`)· 数据源(**只显示「第三方 / 同源」**,与资金托管页口径一致)· 核不了原因 · 是否熔断中 · 未关闭差错单数 + 「去差错台」。「日汇总」= 这张按日一行的表本身(不另做聚合)。**逐笔三方明细、选址 / 预算显示、D04 地址明细、历史回补不在本卡**(见第 2 节不做)。
2. **维度与链**:`ReconRun.dimension` 形如 `D01:<网络>` / `D02:<网络>` / `D03:<网络>` / `D04:<网络>`(`cryptoRecon.ts:737 / 383 / 610`,`cryptoBalanceScreen.ts:317`);接口参数拆成 `dimension`(白名单 D01–D04)+ `network`(白名单 = 链注册表里的网络，不许手写一份);`CHAIN:<网络>` 取数行不在本页。D20 没有独立 `ReconRun`,不单列。
3. **D04 计数含义不同**(`cryptoBalanceScreenSpec.ts:318`):「一致」= 余额一致且未冻结 ·「不一致」= 被冻结 ·「待判」= 覆盖存疑 —— 地址余额页签的列头照这个含义写，不许沿用「一致 / 不一致」原词。
4. **抽通用读取纯层(一份口径)**:把 `fiatReconRunsViewSpec.ts` 里与通道无关的「每 (窗口, 轮次) 取最新一行 · 状态(熔断中 > 不一致 > 核不了 > 待判 > 一致;应核 0 = 无对象不绿)· 覆盖率 · 起止范围校验 · 日期加减 · 轮次中文」抽到新文件(建议 `src/lib/reconRunsViewSpec.ts`),**法币层改成重新导出，现有法币测试一行不改仍绿**;加密层只加自己的维度 / 网络白名单。**顺手收掉台账遗留**:轮次中文 `FIAT_RUN_TRIGGER_LABEL` 与 `fiatRecon.ts` 未导出的 `TRIGGER_LABEL` 两份并存 —— 合成通用层一份，两处都读它(D-561 小尾巴)。
5. **窗口日按租户日界**(加密与法币不同：法币按 SGPay UTC+8);`RangeBar` 里写死的「SGPay 为 UTC+8」说明改成参数传入，法币页显示不变。
6. **接口**:`GET /api/admin/reconciliation/crypto/runs?dimension=&network=&from=&to=`(`adminScope('recon.manage', { tenantOnly: true })`),跨度上限 62 天、默认 30 天(复用通用范围校验);维度 / 网络不在白名单 → 400;按日期区间取、不截断(`scaleGuard`)。
7. **页面** `/admin/reconciliation/crypto`:四个页签 充值(D01)· 提现(D02)· 归集(D03)· 地址余额与冻结(D04),页签内一个网络选择(只列本租户启用的链);复用 `fiatRunsShared.tsx` 的列与单元格(`RUN_TAG` · `openExceptionsCell` · `reasonText` · `TimeCell` 等;必要时把与通道无关的挪到共享位置，法币页行为不变)。熔断中的行给「去差错台处理熔断」链接(横幅已在差错台,`reconCircuitBreakSpec.ts:12-15` 已登记 D01–D04)。
8. **「去差错台」深链**:带维度 + 细类 + 窗口日(`reconExceptionDeepLinkSpec.ts`);**差错台不能按链筛**(差错单 `dimension` 是纯 `D01`,链只在去重键里)—— 页面在链接旁写一句「差错台不区分链，会看到这一天所有链的该类单子」。不给差错台加链筛选。
9. **菜单**:「对账」组，放在「差错台」之后、「法币渠道对账」之前(PRD 页序 T3 在 T4 前),权限 `recon.manage`;`AdminShell.tsx` 图标不与同组重复;`test/adminMenu.test.ts` 补断言。
10. **顺带(D-567 ①,PO 定 A)**:审批中心驳回确认框(`src/app/admin/approvals/ApprovalsClient.tsx:328`)写死「只是这次操作不通过，业务本身回到待处理，不等于拒绝这笔提现。」—— 9 类审批动作共用，对出金登记 / 关单等是误导;改成通用说法「只是这次操作不通过，原业务不受影响。」(执行者可微调措辞，不许再出现具体业务名)。

## 2. 范围 + 明确不做

### 做

1. 第 1 节 1–10。
2. 单测：通用纯层(取最新 · 状态优先级 · 应核 0 不绿 · 覆盖率 · 范围校验)· 加密白名单(D01–D04 收、D05 / D20 / `CHAIN` / 带网络的串 / 空值不收;网络只收注册表里的)· 法币重新导出后原测试原样绿。
3. **E2E(HTTP)** `scripts/e2e-crypto-recon-tabs.ts`(betting_test、夹具租户，起 dev 服务,`BASE_URL`;造数照现有 `e2e-crypto-recon-*.ts` 的做法，经**真实判定函数**跑出 `ReconRun`,不直接插结论行):
   - ① **测量工具**:同一 (链, 窗口日, 轮次) 真实跑两遍、第二遍结论不同 → 接口只返回第二遍，四个数 / 覆盖率 / 数据源与库里最新一行逐字段相等;
   - ② 两条链(如 TRON 与一条 EVM)同一窗口日各有结论 → 按 `network` 取互不混入;
   - ③ D04 一行：冻结 1 · 覆盖存疑 1 → 接口与页面列头按 D04 含义;
   - ④ 权限：未登录 401 · 无 `recon.manage` 403 · 租户 B 读同一区间 0 行;
   - ⑤ 白名单 / 范围:`dimension=D05` · `network=` 不存在的 · 跨度 > 62 天 → 400;
   - ⑥ 深链：页面「去差错台」的链接落地后筛选 = 维度 + 细类 + 窗口日;
   - ⑦ 不动钱：分录与余额前后不变。

### 明确不做

- 逐笔三方明细(外部 / 单据 / 凭证三列)· 选址计划 / 预算 / key 来源显示 · D04 地址 × 代币明细(T9b)· 历史回补执行器与入口(T9c)· 差错台按链筛选 · 另做按日笔数金额聚合 · 新判定 · 新定时任务 · 本单不新增模型、不改表结构(`src/lib/reporting.ts` 不用动)。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t9a/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md` · `live-verify.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`:加密渠道对账页读口径(取最新一轮 · D04 计数含义 · 深链不分链)· 通用读取层 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 加密渠道对账页上线(四页签);审批驳回文案 |
| `docs/integrations.md` | ❌ | |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ❌ | 只读 |
| `handover-deployment.md` | ❌ | 无新运维动作 |
| 后台页 → 实机 | ✅ | 见第 4 节 |
| 玩家可见口径 → 知识库 | ❌ | |
| CHANGELOG | ✅ 一条 | |

### 取证(本地 master,T9 只读探查 D-569 + 指挥官核)

```
docs/prd/2026-09-22-reconciliation-system.md:774 / :483 / :297 / :816   T3 页要求 · 看板规则 · 覆盖率 · 无对象不绿
src/lib/cryptoRecon.ts:737 / :383 / :610 · src/lib/cryptoBalanceScreen.ts:317   D01 / D02 / D03 / D04 的 ReconRun 维度拼法
src/lib/cryptoBalanceScreenSpec.ts:318                                        D04 四个数的含义
src/lib/fiatReconRunsViewSpec.ts:16-125 · src/lib/fiatReconRunsView.ts        法币读取层(要抽通用的那部分)
src/app/admin/reconciliation/fiat/fiatRunsShared.tsx:29-208                   可复用的列与单元格;:104 RangeBar 写死 UTC+8
src/lib/reconExceptionDeepLinkSpec.ts:30                                      深链维度只认 D\d{2}
src/lib/reconCircuitBreakSpec.ts:12-15                                        熔断已登记 D01–D04
src/lib/permissions.ts:289-297 · src/app/admin/AdminShell.tsx:144             菜单与图标
src/app/admin/approvals/ApprovalsClient.tsx:328                               驳回确认框文案
test/fiatReconRunsViewSpec.test.ts:15-18                                      法币维度白名单(不许改)
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:结论行由真实判定函数产生、同格两遍取后一遍;接口每个数与库里最新一行逐字段比对(不许写死、不许直接插 `ReconRun`)。

### 行为

- 第 2 节 E2E ①–⑦ 全绿;`e2e-fiat-recon-tabs.ts` · `e2e-fiat-recon-daily.ts` · `e2e-fiat-recon-page.ts` · 现有 `e2e-crypto-recon-*.ts`(执行者列名)· `e2e-recon-exceptions-http.ts` · 审批相关 E2E(驳回文案)改前 / 改后各跑一次，全绿。

### 证伪(至少 4 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 同格不取最新(留第一条)→ ① 红;
- 取数去掉 `network` 条件 → ② 红;
- 接口去掉租户条件 → ④ 租户 B 那条红(先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189);
- 维度白名单放开 → ⑤ 红;
- (建议)通用层状态优先级把「应核 0」判成一致 → 单测红。

### 实机(后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`),夹具租户，访问域名用自己的 `*.localhost`;
- 1350 / 1440 / 1920 px:四个页签有数据 / 无数据两态 · 切链 · 熔断行 · 「去差错台」落地筛选 · 法币页四个结论页签不变 · 审批中心驳回确认框新文案 · 零控制台报错;
- 表格：各列实测列宽 · `scroll.x` 与 `scrollWidth` / `clientWidth` · 行高(JS 量测，附数字);antd 表格要有列声明 `ellipsis` 才走固定布局;
- 写进 `live-verify.md`;夹具删净并回查为 0。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户。

## 5. 文件触碰面

**写**:`src/lib/reconRunsViewSpec.ts`(新，通用纯层)· `src/lib/fiatReconRunsViewSpec.ts`(改为重新导出，行为不变)· `src/lib/fiatRecon.ts`(**只改**轮次中文改读通用层，行为不变)· `src/lib/cryptoReconRunsViewSpec.ts` / `cryptoReconRunsView.ts`(新，名字执行者定)· `src/app/api/admin/reconciliation/crypto/runs/route.ts`(新)· `src/app/admin/reconciliation/crypto/`(新)· `src/app/admin/reconciliation/fiat/fiatRunsShared.tsx`(只做与通道无关部分的共享化 + `RangeBar` 说明参数化)· `src/app/admin/approvals/ApprovalsClient.tsx`(只改驳回文案)· `src/lib/permissions.ts` · `src/app/admin/AdminShell.tsx` · `src/components/admin/index.tsx`(`STATUS_TAGS` 如需登记)· 新增单测 · `test/adminMenu.test.ts` · 表格守卫登记 · `test/scaleGuard.test.ts`(如需)· `scripts/e2e-crypto-recon-tabs.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/inventory/overview-2026-09-10.html`(**只改**接口路由分母，docFacts 要求)· `docs/CHANGELOG.md` · `docs/campaigns/2026-09-02-对账优化/verify/t9a/`

**不碰**:`src/lib/cryptoRecon.ts` / `cryptoBalanceScreen*.ts` / `chainEvidence*.ts`(只读调用)· 任何判定 / 入账 / 出款代码 · `src/lib/scheduler.ts` · `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **工作区由指挥官预建**(协议 §8.2):已在派单提交上，**不许切换 / 移动 / 重置任何分支**;第一步 `git merge-base --is-ancestor <派单提交> HEAD; echo EXIT=$?` 为 0 才开工，不为 0 停下报告。
- **只在自己的工作区目录内读写**;临时文件放自己工作区里的 `.tmp-t9a/`(不 add、不入库)。
- **取测试库地址 / 读 `.env` 一律用 `scripts/withTestEnv.mjs`,不许另写读 `.env` 的代码**(L-202);`prisma validate` / `format` 这类会自动加载 `.env` 的 CLI 也别用。**被权限拦下即停手，在回报里写明被拦的命令与理由，不换写法再试**。
- **单个测试文件也走本机重活闸**:`node scripts/heavy-gate.mjs 单测 -- npx tsx --test <文件>`,不许直接 `node_modules/.bin/tsx --test`(L-206)。
- **等进程结束不许用 `pgrep -f <自己命令行里也有的字样>`**(会匹配到自己、永远等不完,L-205);交付前确认自己起的后台进程(dev 服务、等待循环)全部已退出，回报里写一句。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);typecheck / 单测一律走 `npm run`(L-200)。
- **共享库**:夹具只在自己的租户里;全局单例表(`SystemState` 等无 `tenantId` 的表)不许写;不调真实链上接口 / 第三方;不打印任何密钥 / 会话 cookie。
- 桩按真实入参返回，喂错承重入参必须查不到 —— 要有一条直接断言。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名(法币读取层、`RangeBar`、`fiatRunsShared` 必然在列)。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ §8.3 第 4′ 条自查核验 + 遗留后台进程检查(L-205);第一步先 `ls verify/t9a/`,没有原始日志直接退回(L-187)。

## 8. 交付前自查(按协议 §8.2)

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
