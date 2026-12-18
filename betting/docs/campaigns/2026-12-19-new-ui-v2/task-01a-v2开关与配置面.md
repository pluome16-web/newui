# T01a · /v2 租户开关:读取函数 + 接口声明 + 后台开关 + 根布局一行 + /v2 路由守卫(C 档 · T3)

> 战役「新玩家前端 /v2 接入」第二批,与 T01b 并行(D-660)。派单模式:自动(协议 §8)。PRD:`docs/prd/2026-12-19-new-ui-v2-integration.md`(PO 已批,D-663)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`。

## 1. 背景

我们要在现有玩家端旁边并存一套新玩家前端,挂在 `/v2` 下。它按租户灰度:每个租户在后台「租户设置」里有一个开关「启用新版玩家前端(/v2)」,**没配过 = 关**(PRD §-1 第 5 问:fail-closed,读不到配置按关处理)。本单交付开关的**全部「配置面」一半**:读取函数、写入接口声明、后台开关、以及让 `/v2` 不套旧玩家外壳的根布局一行。**读开关的那一半也在本单**:`/v2` 的路由布局读开关、关着就 404(D-664:原拟放在 T01b,为让并行的两张单互不依赖挪到本单)。这样「运营能改的地方」与「真的去读它的代码」在同一张单里交付(CLAUDE.md「配置入口与执行代码同批交付」)。并行的 T01b 只做素材 / 样式管线与外壳组件,不写路由。

## 2. 范围 + 明确不做

做(每条附派单时的取证):
1. **新建 `src/lib/playerUiV2Config.ts`**:`playerUiV2Enabled(config: unknown): boolean` —— 纯函数、无 IO、不 import `server-only`;`config.playerUiV2 === true` 才为真,缺键 / 非布尔(含字符串 `"true"`)/ `null` / 非对象一律 `false`。口径照先例 `src/lib/minigameConfig.ts`:
   `grep -n "export function minigameEnabled" src/lib/minigameConfig.ts` → `45:export function minigameEnabled(tenantConfig: unknown, code: string): boolean {`;文件头注释写着「存量租户升级那一刻不许自动开张」(`:10`)。
   PRD §3.4 还要求「读取异常按关处理**并写服务端日志**」:纯函数里不能写日志(无 IO),所以日志落在调用方(T01b 的路由布局)。本单只保证函数本身不抛 —— 任何输入都返回布尔。
2. **`src/app/api/admin/tenant/route.ts` 的 zod 加 `playerUiV2: z.boolean().optional()`**(平铺在顶层,与先例并列):
   `grep -nE "referralEnabled|checkinEnabled|minigames" src/app/api/admin/tenant/route.ts` → `103:  referralEnabled: z.boolean().optional(),` · `123:  checkinEnabled: z.boolean().optional(),` · `127:  minigames: z.object({ … }).strict().optional(),`。
   权限沿用该接口现有的 `adminScope('settings.manage', { tenantOnly: true })`(`:317`),**不新增权限键**。zod 不声明会被静默剥掉(change-discipline「zod 声明 = 请求的全部字段」那一行),所以这一行不能省。
3. **后台「租户设置」页加一个开关**「启用新版玩家前端(/v2)」,说明文案写明「关闭时 /v2 不可访问」(PRD §3.4)。表单文件与手抄类型:
   `grep -n "interface TenantConfig" src/app/admin/settings/SettingsForm.tsx` → `22:interface TenantConfig {`(该文件里的本地手抄 interface,要同步加 `playerUiV2?: boolean`)。
   页面是否已有开关类控件的先例,开工时自己 `grep -n "Switch" src/app/admin/settings/SettingsForm.tsx`;派单时这条 grep **无命中**,而 `src/app/admin/minigames/MinigamesClient.tsx:3` 用的是 antd `Switch`、`:50` 提交 `{ minigames: { [g.code]: on } }` —— 照这个写法即可,控件样式按 `.claude/rules/admin-design.md`。
4. **`src/app/layout.tsx` 的 `isBare` 加 `|| pathname.startsWith('/v2')`**(PRD §11 E,PO 已允许;对旧玩家端文件唯一一处代码改动):
   `sed -n 75,80p src/app/layout.tsx` → `const isBare = isAdminSurface(pathname) || pathname.startsWith('/play');`。
   注意前缀撞名:`/v2` 不许误伤以 `/v2` 开头的其它地址(如将来的 `/v2x`)—— 判据写成「等于 `/v2` 或以 `/v2/` 开头」,并写一条用例。
5. **埋点豁免登记**:`src/lib/trackPaths.ts` 的 `NOT_TRACKED` 加 `/v2` 一行并写理由(PRD §11 F:首批不接埋点):
   `grep -n "export const NOT_TRACKED" src/lib/trackPaths.ts` → `68:export const NOT_TRACKED: Record<string, string> = {`。
   守卫 `test/trackPaths.test.ts` 若按页面文件扫,本单同时新建 `/v2` 占位页,登记与页面同批进,守卫应能对上;对不上就停下报,别改守卫判定(纪律 ②ᵈ)。
6. 单测:`playerUiV2Enabled` 的行为断言(缺键 / `true` / `"true"` / `null` / 非对象 / `false`);`isBare` 判据的用例(`/v2`、`/v2/login` 为真;`/v2x`、`/`、`/promotions` 为假)—— 判据若写在 `layout.tsx` 里不好测,抽成一个纯函数放 `src/lib/` 再测(T3 要求测行为,不 grep)。

7. **`src/app/v2/layout.tsx`(新)**:服务端组件,`resolveTenant()` 取当前租户(按 `Host`,与旧站同一条解析,`grep -n "export async function resolveTenant" src/lib/tenant.ts` 由你开工时取证),`playerUiV2Enabled(tenant.config)` 为假 → `notFound()`;读配置时抛异常 → 按关处理 **并写一条服务端日志**(PRD §3.4「不静默」;用仓库现有的日志方式,不用 `console.log`)。**本单不套任何设计稿外壳**(外壳组件在 T01b,接进布局是 T02 的事),只渲染 `children`。
8. **`src/app/v2/page.tsx`(新,占位)**:一个最小页面(如一个 `<main>` 写「新版玩家前端」),只为让「开关开 → `/v2` 可访问」能被验证;P2 会整个替换它。不放设计稿内容、不取数。
9. 路由守卫的**行为**测试(不是 grep):开关缺失 / `false` / `"true"` 时 `/v2` 与 `/v2/任意子路径` 都 404;`true` 时 `/v2` 200;**两个租户 Host**:A 开 B 关,同一时刻请求 A 的 `/v2` 200、B 的 `/v2` 404(PO 验收清单 A1 A2 A9)。用 `scripts/withTestEnv.mjs` 起站,夹具只建自己的租户、跑完删。

明确不做:不写 `src/components/v2/**` 与 `public/v2/**`(T01b 的);不写 `src/components/v2/**`;不改 `prisma/schema.prisma`(本单不新增模型、不加列,开关存在现有 `Tenant.config` JSON 里);不新增玩家接口;不改 `middleware.ts`;不碰旧玩家端其它文件。

## 3. 交付物

- `src/lib/playerUiV2Config.ts`(新)+ `test/playerUiV2Config.test.ts`(新)
- `src/app/api/admin/tenant/route.ts`(改一行声明)
- `src/app/admin/settings/SettingsForm.tsx`(加开关 + 手抄 interface 一个键)
- `src/app/layout.tsx`(`isBare` 一处)+ 若抽函数则对应 `src/lib/` 文件与测试
- `src/lib/trackPaths.ts`(`NOT_TRACKED` 一行)
- `src/app/v2/layout.tsx`(新)· `src/app/v2/page.tsx`(新,占位)· 路由守卫的行为测试(`test/` 下或 `scripts/e2e-*.ts`;若写成 E2E 脚本,按 `test/regressionCoverage.test.ts` 的要求接进聚合器)
- `docs/modules.md`(新增 lib 文件后跑 `npm run docs:sync` 的产物;只提交它改出来的那部分)

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增模块 / 新文件落点 → `docs/modules.md` | ✅ | 新增 `src/lib/playerUiV2Config.ts`,`npm run docs:sync` 重生成清单块 |
| 新增 / 改后台页面 → 实机验收 | ✅ | 见第 4 节 |
| `docs/data-model.md#租户配置` | ❌ | 留给收口单 T10(PRD §5 文档那一行;避免与 T01b 并行时在文档上冲突) |
| 新增功能 → `docs/product-architecture.md` | ❌ | 收口单 T10 写(功能尚未成形) |
| 玩家端设计 token / 规则文本 | ❌ | 不改规则文件(样式例外句由 T10 写、PO 过目) |
| `docs/CHANGELOG.md` | ❌ | 收口单写 |
| schema / 流程 / 部署 / 新 env | ❌ | 无 |

## 4. 完成判据

**档位 T3**(理由:新增一个开关并决定它的默认值 —— 「开关或阈值的默认值」按 `docs/verification-tiers.md` §2 第 1 问即 T3;同时碰后台写入接口)。**基线 `# tests` = `9402`**(T00 合并 `2f719e6` 后)。

**已知基线红(T00 量出,`env-baseline.md` §3;你只需证明没有新增红)**:基线 `# tests 9402`(T00 量出 9399 + T00 新增 3),其中非 TODO 红 7 条 —— `docsEvidenceSize` 两条(「docs/ 下不许出现白名单以外、超过 300 KiB 的文件」「自清洁:在册的每一条都必须仍然超标」)· `preLaunchFixes2`「版本库里没有构建产物」· 「物证豁免不许变宽」· `stagedImportsResolve` 三条(①⑨⑩)。另有 15 条带 `# TODO PO 2026-09-24` 的既有 TODO 红。收尾 `npm test` 的 `not ok` 清单(去掉编号)必须与这 22 条逐条相同,多一条即你引入的;**不许为让它们变绿而改守卫或加豁免**(②ᵈ)。

先证明测量工具是对的:读取函数与 `isBare` 判据的守卫**两个方向都要断**(该真的真 · 该假的假),并且判据用例要真走到边界(`"true"` 字符串、`/v2x` 前缀撞名),不只测显然的值。

证伪(T3 上限 4 份,本单点名 3 处最易假绿的;字节级备份 → 拆 → 跑 → 恢复 → 回读,报错文案必须点名被拆项):
- **F1** 读取函数改成 `Boolean(config?.playerUiV2)`(把 `"true"` 当真)→ 单测红并点名字符串那条。
- **F2** 删掉 zod 那一行 → 必须有一条断言红(`test/loginAlert.test.ts` 那道「Config 类型每个键都在 zod 里」的守卫,或你新写的;若现有守卫不覆盖顶层键,就补一条行为断言:提交 `{ playerUiV2: true }` 经 schema 解析后键仍在)。
- **F3** `isBare` 判据改成 `startsWith('/v2')` → `/v2x` 那条用例红。
- **F4** 把路由布局里的 `notFound()` 分支去掉 → 「开关关 → 404」与「B 租户 404」两条行为用例红并点名。

行为:
1. 合入清单六条逐条过,写进回报(第 2 条「换租户会不会串」:开关只存在本租户 `config`、写入经 `tenantOnly: true`;第 5 条「有人读吗」:消费方是本单的 `src/app/v2/layout.tsx`,贴 `grep -rn playerUiV2Enabled src/` 输出)。
2. **实机 · 后台页(1440 一次)**:用 `scripts/adminLiveFixture.ts` 造夹具,打开租户设置页,开关可见、可开可关、刷新后状态保持;另用一个**没有 `settings.manage` 权限**的操作员确认改不了(接口返回拒绝,贴状态码)。本页不是表格,写「列宽 / 横滚 / 行高:未改」并量一次确认(贴量到的数)。
3. **实机 · 玩家页(375px 与桌面各一次)**:旧首页 `/` 与 `/promotions` 照旧渲染旧外壳(顶栏、底部 Tab 在),证明 `isBare` 没误伤旧页面;贴两宽度的 DOM 证据或截图路径。另开 `/v2` 占位页:开关开 → 375 与桌面都**不出现**旧顶栏与底部 Tab;开关关 → 404 页。
4. 收尾三绿:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=0`;写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/layout.tsx` · `src/app/v2/page.tsx` · `src/lib/playerUiV2Config.ts` · `src/app/api/admin/tenant/route.ts` · `src/app/admin/settings/SettingsForm.tsx` · `src/app/layout.tsx` · `src/lib/trackPaths.ts` · `test/playerUiV2Config.test.ts` · 若抽 `isBare` 判据则再加一个 `src/lib/` 文件及其测试 · `docs/modules.md`(仅 `docs:sync` 产物)· 若路由守卫写成 E2E:`scripts/e2e-v2-switch.ts` 与聚合器 `scripts/test-rewards.mjs`(只加一行引用)
- **不碰** `src/components/v2/` · `public/v2/` · `scripts/v2-*` · `prisma/` · `middleware.ts` · 其余旧玩家端文件
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`(资金 / 认证),先读

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;别人在途的文件一个都不许动(含 `git stash`);**本单与 T01b 并行,你只写第 5 节「写」列表里的路径**;T01b 写 `src/components/v2/` · `public/v2/` · `scripts/v2-*` · `test/v2Assets*.test.ts` / `test/v2Styles*.test.ts`。
- 凡本单要写的 `docs/*.md`(此处只有 `docs/modules.md`),**开工前逐份 `git status` 查**,在途的一份都不碰、退回并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;add + 校验 + commit 写在同一条命令里(纪律 ②ᶠ)。
- 读 `.claude/rules/admin-design.md`(后台页)· `.claude/rules/multi-tenant-isolation.md` · `.claude/rules/change-discipline.md`(本单 C 档,动手前过一遍:先列「验证把什么恒定住了」)。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码,不加 `head`(①″)。
- 实机起站只杀自己的 PID;端口先 `lsof -ti tcp:<端口>` 为空;不同时跑 `next dev` 与 `next start`。

## 7. 验收方式

指挥官按协议 §8.3 核验(T3:读 diff + 全量重跑 + 复证 1–2 份证伪,逐条对第 4 节)。PO 实机在 HS2(首个可见任务合入后)一并看后台开关。
