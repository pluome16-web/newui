# T17 · 共用展示原语:对账数字说清「截至哪天、还新不新、核了几个」

> 战役「对账优化」一期第二张。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
> 依据:PRD `docs/prd/2026-09-22-reconciliation-system.md` §5.4「跨页共用的展示原语」;盘点 `docs/inventory/audit-2026-09-15-对账.md` #4 · #10 · #16(一半)· #17 ①②③④⑥;裁决 D-433(T2 遗留三件)· D-434(词表与旧名拆给 T31)。
> 档位预判 **T2**(改渲染逻辑、两个接口多下发字段、一处 lib 文案;不碰权限键、金额运算、隔离、schema)。执行者在回报第一句声明,可推翻。

## 1. 背景

对账相关页面现在有三类「看起来对、其实会骗人」的显示:
- **陈旧冒充新鲜**(#4):核对结论只显示时刻(`20:26:53`),不显示日期、也不判断是否过期。调度停了两天,页面读起来仍像今天刚核过。
- **空集判真**(#10):一个玩家账户都没有的租户,平台偿付页与租户对账页照样标绿色「自洽」—— 核了 0 个对象,却给出肯定结论。
- **杂项**(#16 一半 · #17):平台侧差额写「1030000 最小单位」,运营读不出多少钱;原始枚举 `CANCELLED` 直出;负数写成「$ -92.00」;内部代号「EXTERNAL」「M2 signer」「M1」给运营看;页头「对账管理」夹在页面中间;漂移标题「N 个账户对不上」取的是明细数组长度(上限 20)。

本单做一组**共用展示原语**(后面对账各新页面都要用),先落在现有两页:**租户对账页** `/admin/reconciliation`、**平台偿付页** `/platform/solvency`。同时收掉 T2 留下的三件小事。
状态词表与「加密托管」旧名不在本单,归 T31。

## 2. 范围 + 明确不做

### 做
1. **快照读数原语**(#4):显示「完整日期 + 时刻 + 相对时间」(如 `09-22 20:26 · 2 天前`);超过 **2 个运行周期**标黄、写「已过期」。周期从调度登记处取(`src/lib/scheduler.ts` 的任务表,先 `grep -n "ledger-audit\|solvency-check\|system-balance-rollup" src/lib/scheduler.ts` 找到各自的间隔),**不在页面里另写一份数字**;取不到周期的读数只显示日期时刻、不判新鲜度,并在回报里列出是哪几个。落地:对账页「截至 …」两处(第 151、186 行)、账本自洽的核对时间(第 206 行)、扫链心跳(第 255 行);平台偿付页「最后核对」列(第 97 行)。
2. **三态标签原语**(#10):一致 / 不一致 / 核不了(带原因)/ 待判 / 无对象;**对象数为 0 时不许出绿色肯定标签**,改显示「无对象」(灰)。落地:对账页「账本自洽」统计(第 190–199 行)、平台偿付页「账本自洽」列(第 36–40、90–95 行)。判「对象数为 0」需要的数据当前没下发到前端(`accountsChecked` 只在 `src/lib/ledgerAudit.ts:238` 用来改说明文字),你决定从哪个接口多下发一个字段;**只许加字段、不许改已有字段的形状**。
3. **金额原语**(#16 一半 · #17②):
   - 平台侧差额从「最小单位」换成美元:改 `src/lib/ledgerAuditSpec.ts:134` 那句明细文案。**改前先列消费方**(`grep -rn "driftAbsMinor\|最小单位" src test`),确认没有代码解析这段文字;有的话停下来报。
   - 对账页「EXTERNAL 余额」(第 148 行)`Statistic` 用 `prefix="$"` 拼负数,显示成「$ -92.00」→ 改走 `formatUsd`(负号在 `$` 外)。
4. **对账页杂项**(#17 ①③④⑥):
   - ① 「提现(按单据态)CANCELLED: 1 笔」原始枚举直出(第 76 行 `line` 渲染 `x.key`)→ 显示中文状态词。**用仓库现有的状态登记**(`src/components/admin/index.tsx` 的 `STATUS_TAGS` / `StatusTag`),不另写一张表;登记里没有的词,本单**不新增**,留给 T31,并在回报列出。
   - ③ 内部代号换成人话:「EXTERNAL 余额(净头寸)」(第 148 行)· 「M2 signer」(第 256 行)· 「出款走 M1 手动回填」(第 143 行)。措辞你定,写清「是什么」,不写代号。
   - ④ 页头「对账管理」(第 440 行 `AdminPageHeader`)挪到页面最上方,上半卡片在页头之下。
   - ⑥ 漂移标题「N 个账户对不上」(第 220 行)改用真实个数(接口第 94–95 行已算出 `driftedAccounts`);明细只列前 20 条时,标题写「共 N 个,下面列出差额最大的 20 个」。
5. **两条展示守卫**(PRD §5.4,量测类):① 「截至 / 最后核对 / 核对于」同一行不许只用取时刻的格式(`T.time`);② 三态标签在对象数为 0 时不许给绿色。扫描面你定(至少覆盖本单两页),在回报写明选了什么、为什么。
6. **T2 遗留三件**(D-433):
   - 错误边界 `src/components/admin/ErrorBoundary.tsx` 接住错误后能自己复位:给它一个复位钥匙(如随取数轮次变化的 `resetKey`),下一轮取数成功就恢复,不必刷新页面;
   - 同文件注释里写死的「44 处」计数去掉(数字会过时);
   - **补写 T2 的 `docs/CHANGELOG.md` 一条**(T2 = 对账页有账本漂移时不再整页白屏、取数失败不再静默消失,合并提交 `ea4fa37b`),连同本单自己的一条;CHANGELOG 已切片,写完跑 `node scripts/changelog-slice.mjs`。

### 明确不做
- 订单对账状态词表、充值订单页筛选、服务状况页「没干成」标签、「加密托管」旧名 —— 归 T31。
- 页面拆分与新页面(总览 / 资金监控 / 资金安全等)—— 归 T18 / T29 / T28。
- `T.time` 本身的行为不改(全站在用),新原语另起;`formatUsd` / `fmtUsd` 两个函数的行为不改。
- 偿付判定口径(负债分项、冻结资产等)—— 归 T13。

## 3. 交付物与取证

- `src/components/admin/` 下原语(新文件或并入既有文件,你定)· `src/app/admin/reconciliation/ReconciliationClient.tsx` · `src/app/platform/solvency/SolvencyOverviewClient.tsx` · 两个接口各最多多下发一个字段 · `src/lib/ledgerAuditSpec.ts`(一句文案)· `src/components/admin/ErrorBoundary.tsx` · `test/` 守卫 · `docs/CHANGELOG.md` 与切片 · 实机与证伪留档 `docs/campaigns/2026-09-02-对账优化/verify/t17/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → data-model / architecture | ❌ | 不动 schema |
| 流程 / 账本副作用 → flows | ❌ | 不改流程 |
| 新文件 → `docs/modules.md` | ✅(新建 lib 文件时)| 只新建 `src/components/admin/` 文件则不影响 lib 清单;跑一次 `npm run docs:sync` 以 `docs:check` 为准 |
| 功能状态 → `docs/product-architecture.md` | ❌ | 显示修正,功能状态不变 |
| handover-deployment / knowledge-base-player | ❌ | 无运维动作,玩家不可见 |
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| `.claude/rules/admin-design.md` | ✅ | 新原语若成为后台通用写法,在该文件相应节加一句「快照读数 / 三态标签用 X」(规矩文本改动,**原文写进回报第 ① 段供 PO 过目**)|
| `docs/CHANGELOG.md` | ✅ | T2 补一条 + 本单一条,跑切片脚本 |

### 取证(master `59e1a64a`,2026-09-24,指挥官核过;行号以此提交为准)

```
$ grep -n "T\.time(\|截至\|CANCELLED\|EXTERNAL\|M2 signer\|M1\|AdminPageHeader title\|driftDetails.length" src/app/admin/reconciliation/ReconciliationClient.tsx
143: {!h.signerConfigured && <li>signer 未配置(出款走 M1 手动回填)</li>}
148: <Statistic title="EXTERNAL 余额(净头寸)" value={d.externalBalance} prefix="$" />
151: <Text …>截至 {T.time(d.externalAsOf, '—')}</Text>
186: …`截至 ${T.time(d.ledger.solvency.at, '—')}` : '每天核对一次'}
206: : d.ledger.audit ? T.time(d.ledger.audit.ranAt, '') : '每天核对一次'}
220: message={`${d.ledger.driftDetails.length} 个账户的缓存余额与分录求和对不上(实时查询,按差额排序)`}
255: <Statistic title="扫链心跳" … value={T.time(h.watcherLastTick, '无')} />
256: <Statistic title="M2 signer" value={h.signerConfigured ? '已配置' : '未配'} />
440: <AdminPageHeader title="对账管理" …
$ sed -n 190,199p 同文件   → value={!d.ledger.audit ? '还没核对过' : level === 'ok' ? '自洽' : level === 'warn' ? '需注意' : driftUsd ? '对不上' : '有异常'}
$ grep -n "driftedAccounts" src/app/api/admin/reconciliation/funds/route.ts
94-95: 读 SystemState 里 ledger-audit 的 driftedAccounts(真实个数)
$ sed -n 44p src/components/admin/adminTime.tsx
time: (v, dash) => … siteDateTimeSec(d, tz).slice(11)      ← 只取时分秒
$ sed -n 36-40p src/app/platform/solvency/SolvencyOverviewClient.tsx
const LEDGER_TAG = { ok: { color: 'green', text: '自洽' }, warn: …, critical: … }
$ sed -n 96-97p 同文件      → { title: '最后核对', … render: … T.time(r.solvency?.at ?? null, '—') }
$ sed -n 229-241p src/lib/ledgerAudit.ts
// 一个玩家账户都没有的租户 —— **不能说「全部自洽」** …
const detail = f.accountsChecked === 0 ? '这个租户还没有玩家账户,本轮无需核对' : v.detail;
return { …, level: v.level, detail }                     ← level 仍是 ok,标签照样绿
$ sed -n 132-135p src/lib/ledgerAuditSpec.ts
`${f.driftedAccounts} 个账户的余额与分录对不上(差额绝对值合计 ${f.driftAbsMinor} 最小单位)`
$ sed -n 152-158p src/lib/money.ts
formatUsd:负号在 `$` 外面 —— `-$5.00`,不是 `$-5.00`(test/usdDisplay.test.ts 钉着)
$ git log -1 --format="%h %cd" --date=short ea4fa37b   → ea4fa37b 2026-09-24(T2 合并提交,已在远端)
```

## 4. 完成判据

**档位 T2**(理由见页首)。基线 `# tests` = **8260**(pass 8245 · **todo 15** · fail 0;master `59e1a64a`,指挥官已跑。15 条 todo 是 PO 2026-09-24 定「照跑照报、不判红」的远端遗留,ADR-54,**与本单无关,不许去改它们**);收尾写「基线 + 新增 = 终数」并解释差值。

### 先证明测量工具是对的
- 两条展示守卫各自两个方向都要断:拿掉已知实例必红 · 构造反例必红;fixture 用构造的源码片段,不拿真实文件当唯一样本。扫描面是一组文件时,扫到的文件数写下限断言(塌成 0 要红)。

### 行为
1. 调度停了超过 2 个周期的租户:对账页与平台偿付页的读数显示完整日期 + 相对时间,并标黄「已过期」;正常运行的租户不标黄。
2. 没有玩家账户的租户:对账页「账本自洽」与平台偿付页「账本自洽」列都显示灰色「无对象」,不是绿色「自洽」;有账户且一致的租户仍显示绿色「自洽」。
3. 平台偿付页与服务状况里账本核对的明细写美元金额,不再写「最小单位」。
4. 对账页:负数显示为 `-$92.00`;不出现 `CANCELLED` 等原始枚举(登记里没有的词除外,须在回报列出);不出现「EXTERNAL」「M2」「M1」字样;页头在最上方;漂移标题写真实个数。
5. 错误边界接住错误后,下一轮取数成功自己恢复(不刷新页面)。

### 实机(后台页 · 租户对账页与平台偿付页各 1440 宽一份;自己的实例、`betting_test` 数据)
- 用 `scripts/adminLiveFixture.ts` 起一次性租户(租户超管一个 + 平台操作员一个);造「无玩家账户」与「有漂移」两种状态,造「已过期」可在**自己夹具租户**的 `SystemState` 行里把核对时间改早;看完 `down` 并回查为 0。**不许**改别的租户或全局表。
- 两页的表格各给**列宽 / `scroll.x` / 行高**实测数字(平台偿付页若改了列,按 admin-design 公式核 `scroll.x` = 列宽之和);控制台零报错(在 `next dev` 上看)。
- 读者:租户对账页 = 租户运营(中心托管与自托管同一份代码);平台偿付页 = 平台运营(只在中心托管部署存在)。各写一句即可。

### 证伪(2 份,末行 `EXIT=1`,报错点名被拆项)
- ① 把对账页某处「截至」改回 `T.time(...)` → 守卫①红并点名;② 让对象数为 0 的分支重新返回绿色标签 → 守卫②红并点名。
- 恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。

## 5. 文件触碰面

- 写:`src/components/admin/`(新原语 · `ErrorBoundary.tsx` · `index.tsx` 导出)· `src/app/admin/reconciliation/ReconciliationClient.tsx` · `src/app/api/admin/reconciliation/funds/route.ts`(只许加字段)· `src/app/platform/solvency/SolvencyOverviewClient.tsx` · `src/app/api/platform/solvency/route.ts`(只许加字段)· `src/lib/ledgerAuditSpec.ts`(一句文案)· `test/`(守卫)· `.claude/rules/admin-design.md`(一句)· `docs/CHANGELOG.md` · `docs/changelog/`(切片脚本产物)· `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-02-对账优化/verify/t17/`
- **不碰** `src/components/admin/adminTime.tsx` 里 `time` 的行为 · `src/lib/money.ts` · `src/components/admin/usdFormat.ts` · `src/lib/ledgerAudit.ts` 的判定逻辑 · `src/lib/cronSpec.ts` · `src/app/admin/deposits/`(T31)· `prisma/` · 本战役 `plan.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`(`CHANGELOG.md` · `modules.md`)与 `.claude/rules/admin-design.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里。**挪 / 删文件先暂存再跑全量**(T2 的教训 L-167)。
- worktree 没有 `node_modules` 软链就先补:`ln -s <主树>/node_modules node_modules`(T2 的教训 L-163)。
- 后台页动手前读 `.claude/rules/admin-design.md`(每列写 width、`scroll.x` = 列宽之和 · 状态用 `StatusTag` · 加载 / 错误态不许静默 · 卡片标签不自闭合,见 L-164)。
- 敏感目录 `src/lib/` 只改 `ledgerAuditSpec.ts` 的一句文案;动之前读 `src/lib/CLAUDE.md`。金额只走 `money.ts` 的函数展示,不许 `Number` / `parseFloat` 参与金额;提示文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **改规矩文本**(`.claude/rules/admin-design.md`)按 CLAUDE.md 至少 B 档、原文要 PO 过目:改动原文逐字写进回报第 ① 段。
- **共享库**:`betting_test` 是共用的,造的数据只在自己的夹具租户里、用完删掉;不许清空任何全局表。实机起实例用自己的端口(不要 3000,那是 PO 的实例),先探端口。
- 原始日志一律存成 `.log`(已被忽略),`docs/` 里只放摘要。判绿只认 `; echo EXIT=$?`。本机 shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(第 7 条实机证据,第 8 条逐条对本单第 4 节)。
- `.claude/rules/admin-design.md` 的改动原文随合并汇报呈 PO 过目。
- 一期关卡 G1 与 PO 实机走双端时带上两页。
