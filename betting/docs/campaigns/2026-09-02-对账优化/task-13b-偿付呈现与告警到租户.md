# T13b · 偿付呈现与告警到租户 —— 平台偿付页显示负债分项、冻结资产、法币净入金；偿付结论一变就给租户对账运营发站内信

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Opus 5.5(D-526)。
>
> 依据:
> - PRD `docs/prd/2026-09-22-reconciliation-system.md` §3.15(含 2026-09-28 追补第 ④ 条)· §4.13 告警表(第 750–760 行:资不抵债 → 租户运营站内信 + 平台 webhook;维度级核不了 → 租户运营站内信 + 平台降级判据)· 平台页要求(第 794 行);
> - 盘点 `docs/inventory/audit-2026-09-15-对账.md` #12「告警只到平台」· #16 平台页标签与美元;
> - 台账 D-568 · D-570(PO 定：状态变化发一次、恢复再发一次，核不了也发)· D-576(T13a 合入与留给本卡的三件事)· **D-577**(本卡)。
>
> 前置:T13a 已合入(`a472a7c2`)。
>
> 流程档 **C**(告警服务 + 平台读接口 + 两个页面，跨三层)· 验证档 **T3**。**本卡由 PO 过目后才派**(PO 2026-09-28 已过目、按卡派,D-579)。一段做完。本单**不新增模型、不改表结构**(上一轮结论从 `SystemState solvency:<租户>` 快照里读)· `src/lib/reporting.ts` 不用动 · 不写分录、不拦提现、不改判定口径(口径在 T13a)。

## 1. 背景与口径

T13a 已把偿付口径改成 PRD §3.15:结论 = 覆盖 / 资不抵债 / 核不了(部分链没查到 · 有法币入账 · 没有已知地址),快照里存了全部分项。但:① 告警仍只发平台 webhook(`OPS_ALERT_WEBHOOK` 可选，没配 = 没有),租户运营不知道(盘点 #12);② 平台偿付页只显示级别和一句文案，分项、冻结资产、法币净入金都没显示;③ 租户旧对账页那格「链上可见资产」现在装的是**可用资产**(已扣冻结),标题会误导。

**D-577 口径(PO D-570 ④ + 指挥官代定;PO 2026-09-28 过目照准，含「缺口扩大不另发」「发送失败不重发」两项取舍,D-579)**:

1. **什么时候给租户发信**:每日偿付那一轮，逐租户比较「**上一轮快照**的结论(级别 + 核不了原因)」与「本轮结论」:
   - 变成 **资不抵债** / **核不了(任一原因)** → 发一条「偿付结论变为 X」;
   - 从非覆盖**恢复为覆盖** → 发一条「已恢复」;
   - 核不了**原因之间互换**(如 部分链没查到 → 有法币入账)→ 算变化，发一条;
   - 结论不变 → **不发**(每天跑不能天天发);
   - **没有上一轮快照**(新租户 / 首次)且本轮不是覆盖 → 发一条;是覆盖 → 不发;
   - 旧快照(`skipped` / 缺原因)一律经 T13a 的 `readSolvencySnapshotLevel` 读成新口径再比，**不许自己再写一份兼容**。
2. **发给谁**:本租户持有 `recon.manage` 的运营(`listPermissionHolders(tenantId, 'recon.manage')` + `sendToOperator`,先例 `cryptoBalanceScreen.ts:243-250`),发件人「偿付核对」;玩家看不到。
3. **写什么**(业务语言、美元、不写代码词):结论 · 缺口或覆盖余量 · 负债四项 · 可用资产 · 冻结资产 · 法币累计净入金(仅供参考,有法币入账时)· 一句「去哪看 / 先做什么」(照判定文案的建议)· 链接到租户对账页。
4. **顺序与失败信号**:先写本轮快照，再比较上一轮(比较用写之前读出的旧值)再发信;单个运营发信失败不打断其他人和下一个租户，**失败条数计入本轮 summary**,`cronDegraded` 的 `solvency-check` 在失败 > 0 时变黄(「偿付结论变了，但有 N 条站内信没发出去」)—— 静默失败是最坏形态。发信失败**不重发**(下一轮结论不变就不会再发)—— 这是已知取舍，写进 flows。
5. **平台 webhook 不变**:仍只在「资不抵债」时 critical(T13a 口径);`cronDegraded` 黄灯规则除第 4 条新增一项外不变。
6. **平台偿付页**(`/platform/solvency`,`SolvencyOverviewClient.tsx` + `/api/platform/solvency`):每个租户一行加列 —— 结论(T13a 词表)· 负债合计(悬停列四项)· 或有负债(锁定奖金)· 可用资产 · 冻结资产 · 法币累计净入金(参考)· 快照时刻(显示完整日期 + 新鲜度，超 26 小时标旧 —— 用现有快照时刻展示原语，执行者找出并复用)· 行可展开：判定文案全文 + 冻结明细(链 / 地址缩写 / 代币 / 金额)+ 没查到的链。金额一律美元(`money.ts`,盘点 #16 剩余)。核不了不许绿。
7. **租户旧对账页**(`ReconciliationClient.tsx` + `/api/admin/reconciliation/funds`,只做最小修正，分项完整展示归 T28):「链上可见资产」改名「可用链上资产(已扣冻结)」并在旁边多一格「冻结资产」;「待归集」加悬停说明「含被发行方冻结、仍在充值地址上的币，可能大于可用资产」(D-576 风险二)。
8. **一份口径**:结论变化的判定写成纯函数(上一轮、本轮 → 发不发 / 发哪种),放在 `solvencySpec.ts` 旁;消息正文拼装也在纯层，IO 层只取人、发信。

## 2. 范围 + 明确不做

### 做

1. 第 1 节 1–8。
2. 单测：变化判定全表(覆盖→资不抵债 / 覆盖→核不了三原因 / 核不了原因互换 / 不变 / 恢复 / 无上一轮且非覆盖 / 无上一轮且覆盖 / 旧 `skipped` 快照)· 正文含美元不含「分」· 失败计数进 summary · `cronDegraded` 失败 > 0 变黄。
3. **E2E** 扩充 `scripts/e2e-solvency.ts` 或另起 `scripts/e2e-solvency-notify.ts`(betting_test、夹具租户，链上余额经注入桩，真实跑 `runSolvencyCheck`,`onlyTenantIds` 只含夹具租户):
   - ① **测量工具**:租户 A(有 `recon.manage` 运营 2 人 + 无此权限运营 1 人)第一轮覆盖 → 0 条;把桩余额调低 → 第二轮资不抵债 → 恰好 2 条站内信(只给两个持权人)、正文金额与快照分项一致;第三轮不变 → 仍 2 条(不新增);第四轮恢复 → 再各 1 条「已恢复」;
   - ② 有法币入账的租户 B:首轮资产不足 → 核不了 · 有法币入账 1 条;再跑一轮不变 → 不新增;
   - ③ 旧快照：预置 A 的 `solvency:` 快照为旧形状 `level: 'skipped'` → 本轮没有已知地址 → 不发(读成同一结论);
   - ④ 租户隔离:A 的变化不给 B 的运营发;B 的运营看不到 A 的信;
   - ⑤ 平台接口：带回分项 / 冻结明细 / 净入金 / 快照时刻;未登录 401 · 租户身份 403;
   - ⑥ 发信失败：注入一次失败 → summary 失败计数 1、`cronDegraded` 黄、其余运营照常收到;
   - ⑦ 不动钱：分录与余额前后不变。

### 明确不做

- 改判定口径 / 负债资产取数(T13a 已定)· 平台 webhook 规则 · 发信失败重发机制 · 玩家侧任何展示 · 租户页分项完整展示与下钻(T28)· 资金安全页 · 新模型 / 改表 · 人民币换美元(D24)。

## 3. 交付物与取证

- 一个提交，不 amend。`docs/campaigns/2026-09-02-对账优化/verify/t13b/`:原始日志 `.log`(gitignore,**绝不 `git add -f`**,每份末行 `EXIT=<n>`)· 入库 `证伪摘要.md` · `live-verify.md`。

### 文档回写(对照 CLAUDE.md Doc Maintenance 表逐行)

| 表里那一行 | 本卡 | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改表 |
| 业务流程 → flows | ✅ | `docs/flows-recon.md`「偿付新口径」节:结论变化才发信 · 发给谁 · 失败计数与黄灯 · 不重发的取舍 |
| 新文件落点 → `modules.md` | ✅ | 若新增文件则 `docs:sync` |
| 功能状态 → `product-architecture.md` | ✅ | 平台偿付页分项 · 租户收到偿付站内信 · 盘点 #12 / #16 关闭 |
| `docs/integrations.md` | ❌ | |
| `change-map.md` | ❌ | |
| `src/lib/*` 资金 → flows + rules | ✅ | flows 同上;`.claude/rules/` 不动 |
| `handover-deployment.md` | ❌ | 无新 env / 运维动作 |
| 后台页 → 实机 | ✅ | 平台偿付页 · 租户旧对账页 · 站内信箱 |
| 玩家可见口径 → 知识库 | ❌ | 玩家看不到 |
| CHANGELOG | ✅ 一条 | |

### 取证(本地 master `a472a7c2` + 指挥官核)

```
docs/prd/2026-09-22-reconciliation-system.md:500-513 / :750-760 / :794   §3.15(含追补 ④)· §4.13 告警表 · 平台页要求
src/lib/solvency.ts:422-480                                              runSolvencyCheck:写快照 · webhook(只资不抵债)· opts.onlyTenantIds / reportConditionFn
src/lib/solvencySpec.ts(T13a)                                           结论 / 原因码 · readSolvencySnapshotLevel · solvencyLevelLabel
src/lib/cronDegraded.ts 的 solvency-check                                 黄灯规则(T13a 改过)
src/lib/cryptoBalanceScreen.ts:243-250                                    listPermissionHolders + sendToOperator 先例
src/lib/permissionHolders.ts:30 · src/lib/notifications.ts:52            取持权人 · 发站内信
src/app/platform/solvency/SolvencyOverviewClient.tsx · src/app/api/platform/solvency/route.ts
src/app/admin/reconciliation/ReconciliationClient.tsx · src/app/api/admin/reconciliation/funds/route.ts
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 照跑照报;数字差先比对用例名再解释。

### 先证明测量工具是对的

- E2E ①:站内信条数与收件人读库核对(不信函数返回值);正文里的金额与脚本从快照分项自己格式化的值相等。

### 行为

- 第 2 节 E2E ①–⑦ 全绿;原 `e2e-solvency.ts`(T13a 的 ⓪–⑦)· `e2e-recon-monitor.ts` · 站内信相关现有 E2E(执行者列名)改前 / 改后各跑一次，全绿。

### 证伪(至少 5 份，末行 `EXIT=1`,恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`)

- 去掉「结论不变不发」→ ① 第三轮红;
- 不发「已恢复」→ ① 第四轮红;
- 收件人不看 `recon.manage`(发给全体运营)→ ① 条数红;
- 比较时不经 `readSolvencySnapshotLevel`(旧 `skipped` 直接比)→ ③ 红;
- 取持权人去掉租户条件 → ④ 红(先查共享库，有别的租户数据就用一次性库 `betting_test_<n>` 并删库回查,L-189)。

### 实机(后台页)

- `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>` 起服务(起前、关后都 `rm -rf .next`);平台偿付页(平台超管域名)五种结论各一行：分项列、展开明细、美元、快照新鲜度、核不了不绿;租户旧对账页改名与冻结格、待归集悬停;租户运营站内信箱里的偿付信(标题 / 正文 / 链接可点);1350 / 1440 / 1920 px 列宽 · `scroll.x` · 行高 JS 量测;零控制台报错;写进 `live-verify.md`;夹具删净并回查为 0。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;不借用现成租户。

## 5. 文件触碰面

**写**:`src/lib/solvencySpec.ts`(变化判定 + 正文纯层)· `src/lib/solvency.ts`(`runSolvencyCheck` 内比较与发信、summary 失败计数)· `src/lib/cronDegraded.ts`(只加 `solvency-check` 一项)· `src/app/platform/solvency/` 与 `src/app/api/platform/solvency/route.ts` · `src/app/admin/reconciliation/ReconciliationClient.tsx` 与 `/api/admin/reconciliation/funds/route.ts`(只做第 1 节第 7 条)· 必要时新增纯层文件 · 单测与守卫登记(`cronDegradedShape` 等按红补)· E2E · `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows-recon.md` · `docs/modules.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `docs/campaigns/2026-09-02-对账优化/verify/t13b/`

**不碰**:偿付判定与取数口径(T13a 的函数只调用，要改先停下报告)· `opsAlert` · 站内信模块本身 · 任何写分录代码 · `src/lib/scheduler.ts` · `prisma/` · `.claude/rules/` · `docs/prd/` · 本战役 `plan.md`

## 6. 规矩摘要

- **工作区由指挥官预建**(协议 §8.2):已在派单提交上，**不许切换 / 移动 / 重置任何分支**;第一步 `git merge-base --is-ancestor <派单提交> HEAD; echo EXIT=$?` 为 0 才开工，不为 0 停下报告。
- **只在自己的工作区目录内读写**;临时文件放自己工作区里的 `.tmp-t13b/`(不 add、不入库)。
- **取测试库地址 / 读 `.env` 一律用 `scripts/withTestEnv.mjs`**(L-202);`prisma validate` / `format` 这类会自动加载 `.env` 的 CLI 也别用。**被权限拦下即停手，在回报里写明被拦的命令与理由，不换写法再试**。
- **单个测试文件也走本机重活闸**:`node scripts/heavy-gate.mjs 单测 -- npx tsx --test <文件>`(L-206)。
- **等进程结束 / 数进程不许用 `pgrep -f <自己命令行里也有的字样>`**(会匹配到自己,L-205);交付前确认自己起的后台进程全部已退出，回报里写一句。
- **并行会话四条**:只 `git add` 自己动过的路径(禁 `-A` / `.`)· 不认识的路径不碰 · 验证与证伪在自己的工作区做 · 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;git 命令不接管道，看 `; echo EXIT=$?`(L-191)。
- **绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185);typecheck / 单测一律走 `npm run`(L-200)。
- **共享库**:夹具只在自己的租户里;`runSolvencyCheck` 必须带 `onlyTenantIds`(不许替别的会话的租户写快照、发站内信);全局单例表不许写;不调真实链上接口;不打印任何密钥 / 会话 cookie。
- 桩按真实入参返回，喂错承重入参必须查不到 —— 要有一条直接断言。
- 金额一律 BigInt 最小单位;展示走 `money.ts`;授权后查询一律带租户作用域。
- 动了共用函数 → 回报列出全部调用方与各自行为是否变化，行为变了的在回报第 ① 段点名(`runSolvencyCheck` 必然在列)。
- 卡上做法照字面做不通或照做等于没改 → 停下说明，或回报里写明「偏离卡第 X 条 + 理由」。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T3:合并树全量重跑 + E2E + 复证 1–2 份)+ §8.3 第 4′ 条自查核验 + 遗留后台进程检查(L-205);第一步先 `ls verify/t13b/`,没有原始日志直接退回(L-187)。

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
