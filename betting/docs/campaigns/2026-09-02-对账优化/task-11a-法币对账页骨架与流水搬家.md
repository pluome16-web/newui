# T11a · 法币渠道对账页第一段 —— 新页上线，「流水文件核对」从旧对账页搬过来，历史批次能点开看逐行结果

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` 第 775 行(T4 页定义，权限 `recon.manage`)· §5.3 第 805 行(旧对账页拆分：导入与批次表去 T4 流水页签，原路径让给 T1 总览);
> - 台账 T11 行 · D-444(搬走的批次表补列宽)· **D-549**(本卡口径与 T11 拆段)。
>
> 前置：无(只读现有数据)。**本卡是 T18(旧路径改成对账总览)的前置之一**。
>
> 流程档 **B**(页面 + 只读接口两层，不碰资金)· 验证档 **T3**(新增带租户作用域的读接口 + 新菜单项用权限键)。不改表结构，一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景与口径

只读探查(master `1c69d523`)结论:`/admin/reconciliation/fiat` 还不存在;旧「对账管理」页 `ReconciliationClient.tsx` 下半是「导入对账单 + 本次结果 + 对账批次表」(:272-423),接口 `api/admin/settlements/route.ts`,服务 `reconStatementImport.ts` / `reconStatementSpec.ts`,表 `SettlementBatch` / `SettlementLine` / `ReconMatch`。**历史批次的逐行结果现在只在导入那一次的响应里出现，之后再也看不到**。批次表「核对结果」列没写宽度、表没写 `scroll`,是全后台横滚守卫「移交对账战役」临时名单里剩下的唯一一条(标注 T11)。

**T11 拆段(D-549,指挥官代定，PO 可推翻)**:

- **T11a(本卡)**:新页 + 菜单 + 「通道能力与盲区」页签 + 「流水文件核对」页签(原样搬家、补列宽、历史批次可查逐行)。先做它，解锁 T18。
- **T11b**:逐笔复核(D05)· 余额粗核(D06)· 费率核对(D21)三个只读页签。
- **T11c**:D07 日汇总(新判定面 + 定时任务;作废单口径待 PO 定)。
- **不在 T11**:流水文件的**真实文件上传 / 解析**与**候选匹配**(现在候选恒为空)—— 移交单第 ④ 项本来就是低优先，且文件解析是新攻击面;进 roadmap 任务池，不在本战役一期。

**本卡口径**:

1. **页面**:`src/app/admin/reconciliation/fiat/page.tsx`,`pageGuard('recon.manage', { tenantOnly: true })`(与同组三页同写法);Client 组件照 `monitor/MonitorClient.tsx` 的结构(页头 `AdminPageHeader` · 每块包 `AdminBlockErrorBoundary` · 加载三态)。页签用 antd `Tabs`(先例 `config/ConfigClient.tsx`)。**只放本卡真做了的两个页签**,不放「即将上线」的空页签(那是没人能用的假入口)。
2. **菜单**:`src/lib/permissions.ts` 对账组加一项「法币渠道对账」(路径 `/admin/reconciliation/fiat`,权限 `recon.manage`),位置在「差错台」之后;`AdminShell.tsx` 图标表登记;`test/adminMenu.test.ts` 对账组归属断言补一条。
3. **通道能力与盲区**:只读 `reconChannelCapability.ts` 的 `FIAT_CHANNEL_CAPABILITIES`,逐通道显示：能否单笔查询(最小间隔)· 能否列账单(SGPay 否)· 能否查余额 · 有无推送回调 · 有无退款通知 · 日切(UTC+8)· 已接入的核对(逐笔 / 余额 / 费率)。盲区说明一段人话：SGPay 没有账单接口，所以「对方有、我方完全没有的单」只能靠回调与流水文件发现。字段 → 中文的映射只写一处。
4. **流水文件核对 = 原样搬家**:
   - 导入卡片(粘贴「单号,金额,币种」)、本次结果表、批次表、「拉取待到账订单」按钮，**行为一字不变**,接口仍是 `api/admin/settlements`(不挪路由)。
   - 批次表每列写宽度(`COL` / `COL_TEXT` 档位常量,`src/lib/adminColumnWidths.ts`),`scroll={{ x: sumColumnWidths(columns) }}`;从 `test/adminTableScrollX.test.ts` 临时名单删掉这一条，并把过时的「5 张」注释改成实数(名单会自清洁，表修好还留着会红)。
   - **历史批次可看逐行**:新增只读接口 `GET /api/admin/settlements/[id]/lines`(`adminScope('recon.manage', { tenantOnly: true })`,批次按 `(id, tenantId)` 取，别的租户的批次 id 一律 404);批次表每行加「查看明细」,抽屉里列出逐行结果(单号 · 金额 · 币种 · 结果 · 关联订单 · 关联差错单)。逐行结果的中文词与导入当次结果表**共用一份映射**。
   - 旧页 `ReconciliationClient.tsx` 删掉导入与批次那几段(:249-270、:275-357、:371-420 附近,以执行时为准),页头说明改写，并放一行「流水文件核对已移到『法币渠道对账』」带链接。旧页上半(偿付与账本)一字不动。
5. **守卫跟着改，不许删**:`test/adminTable.test.ts:56`(按字符串钉着 `<AdminTable<Batch>`,挪到新文件)· `test/scaleGuard.test.ts:135`(新接口若有 `take`,登记)· docFacts 的接口 / 限流计数(`src/lib/docFacts.ts`,先例 D-524)· 其余受影响的守卫逐条列「原断言 → 新断言」。
6. **路线图引用移交单**:台账 T11 行要求「移交单须被路线图引用」。`docs/roadmap.md` 加一行引用 `handoff-对账模块-SGPay对账.md`(写明第 ④ 项「导出文件导入核对」仍是低优先、不在本战役一期),并加一条守卫钉住这个引用。

## 2. 范围 + 明确不做

### 做

1. 第 1 节 1–6。
2. **E2E(HTTP)** `scripts/e2e-fiat-recon-page.ts`(betting_test、夹具租户，起 dev 服务，`BASE_URL`):
   - ① **测量工具**:夹具租户导入一批 3 行(1 行已匹配 · 1 行金额不符 · 1 行挂账)→ 新接口按批次 id 取回恰好 3 行、三种结果各 1、关联订单 / 差错单 id 与库里一致;
   - ② 新接口权限：未登录 401 · 无 `recon.manage` 403 · 租户 B 的会话读租户 A 的批次 id → 404(读库确认 A 的批次存在);
   - ③ 页面：未登录跳登录 · 无权限挡住 · 有权限 200;
   - ④ 旧导入接口 `POST /api/admin/settlements` 搬家前后同一批输入结果逐行一致(改前 / 改后各跑一次，结果落日志比对);
   - ⑤ 不动钱：分录、余额、订单状态前后不变。

### 明确不做

- 不做 D05 / D06 / D21 / D07 页签(T11b / T11c)· 不做文件上传 / 解析 / 候选匹配 · 不改导入判定规则与 `reconStatementImport.ts` 写库逻辑 · 不挪 `api/admin/settlements` 路由 · 不动旧页上半的偿付与账本块 · 不做 T18 的总览 · 本单不新增模型、不改表结构(`src/lib/reporting.ts` 不用动)。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t11a/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md` · `live-verify.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md` 流水文件核对一节(约 :68-76):入口位置改到新页、历史批次可查逐行 |
| 新文件落点 → `modules.md` | ✅ | `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 法币渠道对账页上线(两个页签);旧对账页去掉导入块 |
| `docs/integrations.md` | ❌ | |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ❌ | 不碰资金逻辑 |
| `handover-deployment.md` | ❌ | 无新运维动作 |
| 后台页 → 实机 | ✅ | 见第 4 节 |
| 玩家可见口径 → 知识库 | ❌ | |
| `docs/roadmap.md` | ✅ | 引用移交单(第 1 节第 6 条) |
| CHANGELOG | ✅ 一条 | |

### 取证(master `1c69d523`,只读探查，指挥官核过关键行)

```
src/app/admin/reconciliation/{page.tsx,monitor/page.tsx,exceptions/page.tsx}:5   pageGuard('recon.manage', { tenantOnly: true })
src/lib/permissions.ts:28 / :106 / :289-294      权限键 · 对账分组 · 组内三项
src/app/admin/AdminShell.tsx:59 / :62 / :142     图标表
src/app/admin/reconciliation/ReconciliationClient.tsx:249-270 / :272-423 (:339-357 列定义 · :371-388 导入 · :390-414 本次结果 · :417-420 批次表)
src/app/api/admin/settlements/route.ts:9-31 / :52-67      GET 最近 50 批 · POST 导入
src/lib/reconStatementImport.ts:88 / :132-236 · reconStatementSpec.ts:156      导入与判定
src/lib/reconChannelCapability.ts:136-173        FIAT_CHANNEL_CAPABILITIES
src/app/admin/reconciliation/monitor/MonitorClient.tsx:88-89    页面结构先例
src/lib/adminColumnWidths.ts:30 / :69 / :82 / :143 · .claude/rules/admin-design.md   列宽档位 · scroll.x 规则
test/adminTableScrollX.test.ts:21-33 / :62-66 · test/adminMenu.test.ts:12-36 / :85-88 / :284-307 · test/adminTable.test.ts:56 · test/scaleGuard.test.ts:135
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释，比对结果落日志。

### 先证明测量工具是对的

- E2E ①:取回的行数、三种结果计数、关联 id 全部读库比对，不许写死(L-190)。

### 行为

- 第 2 节 E2E ①–⑤ 全绿;既有覆盖 settlements 导入的 E2E(执行者 `grep -l "api/admin/settlements" scripts/e2e-*.ts` 列出)改前 / 改后各跑一次，全绿。

### 证伪(至少 4 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 新接口去掉租户条件(只按 id 取)→ ②「租户 B → 404」红(先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189);
- 新接口换成 `adminScope` 以外的权限键 / 去掉权限 → ② 403 那条红;
- 批次表某列去掉 width → 横滚守卫红;
- 路线图删掉移交单引用 → 新守卫红。

### 实机(后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`),夹具租户，访问域名用自己的 `*.localhost`(别覆盖别的会话在 localhost 上的后台 cookie);
- 1350 / 1440 / 1920 px:菜单「对账」组里能点到「法币渠道对账」· 两个页签可切换 · 导入一批 → 批次表出现 → 「查看明细」抽屉逐行对 · 旧对账页上半照常、下半只剩跳转提示;零控制台报错;
- 批次表与明细表：改前 / 改后各列实测列宽 · `scroll.x` 与 `scrollWidth` / `clientWidth` · 行高逐一量(JS 量测，附数字);
- 写进 `live-verify.md`;夹具删净并回查为 0(回查落日志)。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户。

## 5. 文件触碰面

**写**:`src/app/admin/reconciliation/fiat/`(新)· `src/app/admin/reconciliation/ReconciliationClient.tsx`(只删导入与批次段、改页头)· `src/app/api/admin/settlements/[id]/lines/route.ts`(新)· `src/lib/permissions.ts`(菜单一项)· `src/app/admin/AdminShell.tsx`(图标一项)· `src/lib/docFacts.ts`(计数)· 受影响的 `test/*.test.ts`(只许改指新位置)+ 新守卫 · `scripts/e2e-fiat-recon-page.ts`(新)· `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/roadmap.md`(一行引用)· `docs/CHANGELOG.md` · `docs/changelog/` · `docs/campaigns/2026-09-02-对账优化/verify/t11a/`

**不碰**:`src/lib/reconStatementImport.ts` / `reconStatementSpec.ts`(判定与写库)· `src/app/api/admin/settlements/route.ts`(除非守卫逼出登记，要写明)· `src/lib/fiat*.ts` · `src/lib/cryptoRecon*.ts` · `src/lib/reconExceptions*.ts` · `src/app/admin/reconciliation/exceptions/` · `monitor/` · `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD`;不通过就停下报告(派单消息会说明工作区怎么准备)。
- **工作区准备**:软链主树 `node_modules` 与 `.env`,确认 `node_modules/.bin/tsx` 存在;不跑 `npm ci`。
- **临时文件一律放 `<scratchpad>/t11a/` 子目录**(L-199)。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **工作区里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);typecheck / 单测一律走 `npm run`(L-200)。
- **共享库**:夹具只在自己的租户里;不打印任何密钥 / 会话 cookie。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ 自查 v2 核验 4′;第一步先 `ls verify/t11a/`,没有原始日志直接退回(L-187)。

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
