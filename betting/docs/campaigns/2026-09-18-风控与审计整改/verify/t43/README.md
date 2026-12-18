# T43(含 T51b)验证目录

> 档位:B 档(T2 验证)。基线 `d5f7a7e8`(本地 master 快进后无自有提交),交付提交 `eb76a952`(代码 + 文档),本目录 README 另一个提交补终点数字。原始日志 `*.log` 被 gitignore,留在本目录的 worktree 里(指挥官从 worktree 路径读)。

## 1. 基线与终点

| | `# tests` | `# fail` |
|---|---|---|
| 基线(`npm-test-基线-d5f7a7e8.log`,末行 EXIT=0) | 7694 | 0 |
| 终点(`npm-test-终点.log`,末行 EXIT=0;提交 `eb76a952` 上跑) | 7725 | 0 |

差值 +31,逐个对得上(基线 / 终点两份日志的测试名做 diff):
- `test/riskHealthSpec.test.ts` **17 条**:纯层口径 8(常量 · 超时边界 · 截止时刻对拍 · 未结 vs 已处理 · HIGH vs 中低 · 超时不分严重度 · 排序 · 缺租户 / 空表)+ 读侧接线 5 + 出口 4;
- `test/riskApiTenantOnly.test.ts` **12 条**:扫描面 2 · 每个 handler 各一条 4(告警列表 GET / 处置 POST / 多账号扫描 POST / 待处理数 GET)· isPlatform 不许回来 1 · 判定两个方向(正常样例必绿 · 拿掉 tenantOnly 必红 · 绕过 adminScope 必红 · tenantOnly 写在别处不算 · 认不出的导出写法必炸)5;
- 既有的两条「按脚本逐个钉」的守卫对新脚本 `e2e-risk-tenant-only.ts` 各多一条(收尾接在共享出口上 · runE2E 用户不许自己 process.exit)= 2。
`test/cronDegraded.test.ts` 里 1 条既有用例**改了锚**(见 §4),条数不变。

## 2. 回报口径(我的选择)

- **超时口径**:采用任务单给的默认(未结等待 `now − createdAt` > 24 小时,不分严重度),写成纯层具名常量 `RISK_TIMEOUT_HOURS`,不做配置项。`>` 不是 `>=`(恰好 24 小时不算)。
- **表的列**:任务单写「租户名 · 未结高危 · 超时」,我多加了一列「未结」(任意严重度的未结总数)—— 因为「只列有未结案件的租户」而超时又不分严重度,只有中低未结的租户会出现「高危 0 · 超时 0」的行,没有总数那一列看不出它为什么在表里。合计行覆盖四列。
- **「风控巡检」怎么接**:服务状况接口平台分支的 `cron` 清单里本来就有 `key = risk-sweep` 那一行(`cronHealth()` 全部任务);块里按 `RISK_SWEEP_JOB_KEY` 取同一行,标签走与「后台定时任务」表**同一个 `cronTag` 函数**(原来内联在状态列里,抽成一处),不另写判定。实机核过:运行中(绿)与「没干成」(橙)两种状态下,块里的标签与定时任务表那一行的标签文案 / 颜色一致。
- **降级判据**:不新增。超时只显示计数、数字不着色;`cronDegraded` 里没有任何风控案件数 / 超时数的读取(有一条守卫钉着)。
- **数据下发**:挂在既有的 `/api/admin/services` 平台分支上(15 秒轮询、与整页同一次刷新),取数失败落 `null`,页面显示「取数失败」而不是空态那句(不让「没查到」冒充「没有案件」)。没有新增路由。
- **查询次数**:`riskHealthOverview` 恒为 3 次(2 次 `riskFlag.groupBy` + 1 次租户名单),与租户数无关;源码守卫钉「groupBy 恰好 2 次、tenant.findMany 恰好 1 次、无循环、不碰案件内容字段」。
- **平台原来能做什么、现在不能**:原来 `api/admin/risk` 的 GET 对平台放开 `tenantFilter`(读全租户案件),POST 里 `!isPlatform && flag.tenantId !== admin.tenantId` 让平台可处置任意租户的案件、封 / 解封任意租户玩家(`ban` / `unban`)、给任意租户玩家发提醒(`notify`)。现在四类都是 403「无权限」,租户账号照旧只能处理本租户的(处置别家的案件 → 403「无权操作」)。平台页面本来就没有风控页(2026-09-15 已删),所以这一改只堵接口。
- **触碰面超出任务单的三处(都是必须同批的)**:`src/app/admin/services/ServicesClient.tsx`(块要渲染在这一页里 · 页面壳 `platform/services/page.tsx` 只是一句 `<ServicesClient audience="platform" />`,没有可挂的位置)· `src/app/api/admin/services/route.ts`(下发数据)· `scripts/dbScriptScopes.ts`(新 E2E 脚本不登记会红,同时把 `e2e-split-withdrawal.ts` 的登记说明从「五个租户」改成「七个」)· `scripts/test-rewards.mjs`(新脚本不进聚合器会红)。

## 3. 实机(`next dev` :3110,**一次性库 `betting_test_t43`**,跑完已删)

为什么用一次性库而不是共享的 `betting_test`:空态要「没有任何租户有未结案件」才是真的,共享库里别的夹具留着别的租户的未结案件(实测合计 18 条),拿它验空态不成立。库结构用 `pg_dump --schema-only betting_test` 复制,实例只带库址(没有搬 `.env` 里别的东西),`PLATFORM_ADMIN_HOST` 置空。

夹具:平台超管 + 租户 A 操作员(都设 `twoFactorEnabled`)+ 4 个租户(甲 5 未结 3 高危 2 超时 · 乙 5 未结 1 高危 0 超时(其中一条等了 23 小时 59 分)· 丙只有已处理案件 · 一个名字很长的租户 1246 未结 12 高危 12 超时)。

| 视口 | 表宽 | 列宽(租户 / 未结 / 未结高危 / 超时) | 行高 | 横向溢出 |
|---|---|---|---|---|
| 1350 | 1068(与同页定时任务表同宽) | 503 / 188 / 188 / 188 | 3 行数据 + 合计行全是 37 | 无(容器 1068 = 表 1068,页面 scrollWidth = 视口) |
| 1920 | 1638 | 771 / 289 / 289 / 289 | 37 ×3 | 无 |

声明列宽 `240 + 90 × 3 = 510` = `scroll.x`;容器更宽时 antd 按比例拉伸填满,与本页其它表一致。长租户名在 1350 下被省略号截断但仍是一行。
- **有数据态**:三个租户按「未结高危降序、超时降序」排列(长名租户 12 高危在最前,甲 3、乙 1),丙(只有已处理)不占行;合计行 1256 / 16 / 14;超时为 0 的格是灰色、非 0 加粗,没有任何橙 / 红。
- **空态**:「没有租户有未结风控案件 —— 这里只列有未结案件的租户,平台只看数量、不看案件内容」。
- **风控巡检那一行**:从未运行(红「停止」)· 运行中(绿)· 没干成(橙,附「跑完了但没干成:…」原因)三种状态都看过,标签与定时任务表同一行一致。
- **平台顶栏**:只有「游戏方结算 0」,**没有「风控待处理」**(平台侧菜单表里没有 `/admin/risk`,所以待办项的可见条件恒为假,不显示 0)。
- **租户对照**:租户 A 顶栏「风控待处理 5」照旧;它的服务状况页没有风控健康度块(卡片标题清单里没有)。
- **控制台**:1350 下读全部级别,只有 React DevTools 提示与 Fast Refresh 日志,零 error / warn(`next dev` 才会打库告警与水合警告,所以这一份是有效的)。

收尾:`next dev` 只杀了自己那条进程链(`npm exec` → `next` → `next-server` 三个 PID),3110 上回查无监听;没有生成 `.env`(实例只带库址等环境变量,试过整份复制 `.env` 被权限拦下,没有绕过);验完删了 worktree 里的 `.next`;`tsconfig.json` / `next-env.d.ts` 无变化;一次性库 `DROP DATABASE … WITH (FORCE)` 后回查 `residual-db-count=0`;共享 `betting_test` 里本单夹具(`t43-*` / `e2e-t52-*` 租户、`t43-*` 操作员、T51b 的黑名单行、T43 的风控标记)回查全为 0(`残留回查.log`)。

## 4. 证伪(每份都核过错误文案点名的正是被拆的那一项)

| | 拆法 | 结果 |
|---|---|---|
| F1 `F1-删scan路由tenantOnly.log` | `api/admin/risk/scan/route.ts` 的 `adminScope('risk.resolve', { tenantOnly: true })` 去掉第二个参数 | 末行 `EXIT=1`;恰好 1 条红,点名「`src/app/api/admin/risk/scan/route.ts` 的 POST:adminScope 没带 { tenantOnly: true }」,其余三个 handler 的断言仍绿(证明是逐个 handler 各钉) |
| F2a `F2a-阈值大于改大于等于.log` | `riskHealthSpec.isRiskCaseTimedOut` 的 `>` 改 `>=` | 末行 `EXIT=1`;2 条红:「超时边界:…恰好 24 小时不超时」与「截止时刻与逐条判定是同一条不等式」 |
| F2b `F2b-去掉未结条件.log` | `buildRiskHealth` 第一个循环里去掉 `status !== 'OPEN'` 的跳过 | 末行 `EXIT=1`;红点名「未结 vs 已处理:已处理的(故意数得更大)一律不进任何一列」 |
| F3 `F3-拿掉冷静期闸.log` | `withdrawals.ts` 冷静期那句 `if (` 前加 `false &&` | 末行 `EXIT=1`;3 条红全在 ⑧a:被拒的 2 次实际成功(`200`)且留下 2 张提现单、随后第 3 笔起就命中拆单、最终 7 张提现单而不是 5 |
| F4 `F4-拿掉黑名单闸.log` | `withdrawals.ts` 黑名单那句 `if (` 前加 `false &&` | 末行 `EXIT=1`;4 条红全在 ⑧b:被拒的 2 次实际成功、被拒审计 0 条、随后第 3 笔起命中拆单、最终 7 张提现单 |
| F5 `F5-cronTag改套META.log` | `ServicesClient.cronTag` 里标签文字从 `cronStatusLabel(r)` 改成 `META[r.status].label` | 末行 `EXIT=1`;红点名「状态标签没走 cronStatusLabel」(这份是验我改过锚的那条既有守卫还有牙) |

F1–F4 是任务单要求的四份,F2 拆成两种拆法各一份(任务单写「或」),F5 是额外的。恢复只用改前 `cp` 的字节级备份(命令里没有 git),恢复后 `grep` 回读关键行,`git diff` 对应文件为空。

**既有守卫改锚一处**:`test/cronDegraded.test.ts`「降级行的状态标签不许直接套 META」原来断言「状态列源码里出现 `cronStatusLabel(r)`」,标签渲染抽成 `cronTag` 之后那句字面不在状态列里了(红得「对」—— 形状变了、意图没变)。改成两截钉:状态列调 `cronTag(r)` + `cronTag` 函数体调 `cronStatusLabel(r)` 且不取 META 的标签文案;守的事(页面上那个词不许来自 META)不变,注释里写明了为什么改。F5 证明改后的守卫仍会红。

## 5. 与既有守卫

`tenantScopeGuard`(新增的两句 groupBy 各登记一条带 anchor 的跨租户放行,理由写明「只读计数 · 只有平台视图 · 不落租户页面」)· `regressionCoverage`(新脚本已进聚合器)· `testDbGate` / 库址档位登记(新脚本登记为只许连测试库 + 收尾已接共享出口)· `adminDesign` / `adminTable`(块用与本页其它表同一写法的 `Table`,每列 `width`、`scroll.x` = 列宽之和)· `clientBundleSafety`(`RiskHealthCard` 只 import 纯层与 `AdminEmpty`)· `scaleGuard` · `docFacts`(全量绿)。

## 6. features.xlsx

按任务单只改了 `docs/features.gen.py`(加一行「风控健康度(服务状况页)」),**没提交 `features.xlsx`**。为让终点全量里 `docsTooling`(xlsx 与 `ROWS` 一致)不红,跑全量前本地临时重生成了 xlsx,跑完用 `cp` 从改前备份恢复并 `cmp` 一致,`git status` 里 xlsx 干净。

## 7. E2E(betting_test,进程内直调路由,库址显式喂环境变量、`PLATFORM_ADMIN_HOST` 置空)

- `e2e-risk-tenant-only.ts`(新):平台操作员读 / 处置 / 封号 / 提醒 / 扫描全部 403 且案件与玩家原样不动 · 顶栏读口对平台恒 0(库里有 5 条未结,放开的话会是合计)· 租户 A 只看到自己的 2 条、处置别家的 403「无权操作」、处置自己的 200 · 健康度数值(A:2 / 1 / 1,B:3 / 1 / 0,已处理与 23 小时 59 分不计)· 服务状况接口对平台带 `riskHealth`、对租户没有这个字段。
- `e2e-split-withdrawal.ts`(T51b):⑧a 被冷静期拒 2 次(话术带开放时刻与 24 小时,零提现单)后到已认可地址成功 4 笔不命中、第 5 笔命中;⑧b 同一形状用黑名单闸(另外核了 2 条被拒审计,证明拒绝确是黑名单闸拒的)。期望值都是字面。
- `e2e-withdrawal-address-cooldown.ts` / `e2e-withdrawal-address-block.ts`:F3 / F4 拆装闸之后各复跑一遍确认 `withdrawals.ts` 已恢复(终点 EXIT=0)。

## 终点数字

`npm run typecheck` EXIT=0 · `npm test` `# tests 7725 / # pass 7725 / # fail 0` EXIT=0 · `npm run docs:check` EXIT=0(`typecheck-终点.log` / `npm-test-终点.log` / `docs-check-终点.log`)。
