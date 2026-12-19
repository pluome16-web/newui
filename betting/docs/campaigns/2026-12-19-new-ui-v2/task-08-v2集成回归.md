# T08 · /v2 集成回归(C 档 · T2 · 只读;红项回报,由指挥官另派修单)

> 战役「新玩家前端 /v2 接入」页面批全部合入后的集成回归。派单模式:自动(协议 §8)。plan:`docs/campaigns/2026-12-19-new-ui-v2/plan.md`(§2 PO 验收清单 A1–A10 · D-668 ⑤ · D-678 ⑤ · D-685)。PRD:`docs/prd/2026-12-19-new-ui-v2-integration.md`(PO 已批)。
> 全量回归聚合器(协议 §8.5,一次性私有库)**由指挥官自己跑**,不在本单里;本单做的是**跨页、跨租户、跨构建的实机**,以及「旧站零变化」核对。

## 1. 背景

T00–T02c、P1–P4、P4b 都已逐单核验合入,但每张单只看自己那几页。三类问题只有拼起来才看得见:① 页与页之间的跳转、回跳、登录态在两种宽度间切换;② 两个租户同时存在时谁看得到谁;③ 生产构建(`next start`)与开发服务器行为不同(404 响应体、属性类水合在生产不报)。另有 PO 验收清单 A10 的后半句「旧玩家端除了 `/v2` 不套旧顶栏之外一字未变」,至今没有人按全量核过。

## 2. 范围 + 明确不做

做(每项都要实机,贴关键行原文):
1. **PO 验收清单 A1–A10 逐条走一遍**(plan §2 原文):每条写「怎么走的 · 看到了什么 · 判过 / 不过」,手机 375 与桌面 1440 各一遍(A5 拉宽拉窄 375 → 1440 → 375 不掉登录)。A4 三种情况(输错密码 / 账号被锁 / 需两步验证并输码完成)各一次。A8 的 28 个「暂未开放」入口逐个点,贴点到的数量与每个的结果。
2. **跨租户(A9 · D-678 ⑤)**:两个自建租户 甲(开 /v2)、乙(关 /v2)+ 丙(开 /v2,用来测「开着的两家互不串」):
   - 乙的域名下 `/v2` 各地址 404;
   - 甲的会话 cookie 带去丙的域名:`/v2`、`/v2/me`、`/v2/login` 显示的都不是甲的账号与余额(按 `signedInHere` 判为未登录);
   - 甲与丙各建一条只属于自己的活动、一款只属于自己的上架游戏、一条横幅:各自的 `/v2/offers`、`/v2/games/*`、首页只出现自己的那一条。
3. **生产构建(D-668 ⑤)**:在你自己的工作区跑 `npm run build:verify`(不是 `npm run build`,见第 6 节),用 `npx next start -p <本卡端口>` 起:
   - 开关关的租户 `/v2`、`/v2/login`、`/v2/me` 的 404 响应体**不含任何 /v2 页面内容**(贴 `curl -s` 的响应体里搜 `w2` / `pc-frame` / 页面标题的命中数,应为 0);
   - 生产构建下把 A3 / A6 / A7 再走一遍(登录、回跳、进游戏),截图与开发服务器版逐页比对。
4. **旧站零变化(A10 后半句)**:
   - 机械部分:`git diff --name-only aac049f..<派单提交> -- betting` 去掉 `docs/` `test/` `src/app/v2/` `src/components/v2/` `src/lib/v2/` `public/v2/` 之后剩下的每个文件,逐个写「哪张单改的(台账 D 号)· 改了什么 · 为什么不影响旧站玩家可见面」。派单时这份清单是:`package.json` · `scripts/` 下 13 个 · `src/app/admin/settings/SettingsForm.tsx` · `src/app/api/admin/tenant/route.ts` · `src/app/layout.tsx` · `src/lib/configAudit.ts` · `src/lib/homePage.ts` · `src/lib/playerUiV2Config.ts` · `src/lib/trackPaths.ts`。**你的清单与这份不一致就停下报。**
   - 实机部分:在 `aac049f`(战役开始前)与 `<派单提交>` 各起一份开发服务器(各自独立 worktree,同一夹具租户),旧站 `/` · `/games` · `/promotions` · `/account` · `/login` · `/register` 五页以上,375 与 1440 各截一张,逐对做像素差(贴每对的差异像素数);非 0 的逐处判「时间 / 随机数据 / 真变化」。
5. **一份口径抽查**:/v2「我的」余额与旧站 `/account` 余额、/v2 优惠状态与旧 `/promotions` 状态、/v2 首页「实际盈亏」与旧「我的数据」同周期值,各对一次(同一夹具玩家)。

不做:改任何产品代码 / 测试 / 规则;跑全量回归聚合器(指挥官做);「返水返佣」「彩金优惠」两列(D-684 收口再定,看到「—」是对的);页脚(D-674 ②)。发现红项:**不修**,写进回报第 ③ 段(现象 · 复现步骤 · 证据文件 · 你判是哪张单的面),由指挥官派修单。

## 3. 交付物

- `docs/campaigns/2026-12-19-new-ui-v2/verify/T08/report.md`(A1–A10 逐条表 + 跨租户 + 生产构建 + 旧站零变化清单与像素差表 + 口径抽查),配 ≤ 8 张代表性并排图(每张 ≤ 300 KiB,PNG 压缩)。其余原始日志放 `.tmp-T08/`,不入库。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 / 改玩家页 → 实机验收 | ✅ | 本单就是全量实机 |
| 动了活动展示口径 → 打开 `/promotions` 看一眼 | ✅ | 第 2 节第 5 项,与 /v2 对照 |
| 玩家可见口径 → `knowledge-base-player.md` | ❌ | 不改口径 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 不新增代码 |
| `docs/CHANGELOG.md` | ❌ | 战役收口单写 |

## 4. 完成判据

**档位 C · T2**(理由:跨租户隔离 + 生产构建 + 旧站零变化,任一项漏看都是上线后才暴露)。
**基线 `# tests` = 9706**(指挥官在 `ebc26ad` 合并树全量实测)。本单不改代码,收尾跑 `npm run docs:check` 一次即可;`typecheck` / `npm test` 免跑(写明「零代码改动」并贴 `git diff --name-only <派单提交>..HEAD`,只应有 `verify/T08/` 下的文件)。**已知红(17 条)**:15 条 `# TODO PO 2026-09-24` +「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」·「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」(规则 `paths:` 两行,T10 收口改,**本单不许碰 `.claude/`**)。

先证明测量工具是对的:
- 像素差脚本:先拿同一张图对自己(应为 0),再拿两张已知不同的(例如在 `.tmp-T08/` 里把其中一张涂一个 10×10 的块)确认报出 ≥ 100 个差异像素,再去比真的。
- 跨租户「看不到甲的数据」:先在甲自己的域名下用同一段判定代码跑一次,确认它**能**认出甲的账号名与余额(正对照),再去丙的域名下跑(否则「没找到」可能只是选择器写错)。
- 404 响应体检查:先对一个开着的租户的 `/v2` 跑同一条 `curl | grep -c`,确认命中数 > 0,再对关着的跑。

实机通用要求:最小渲染字号 ≥ 12px(`currentCSSZoom` 乘出来)· 输入框渲染 16px · 水合报错 0(在 `next dev` 上看)· 控制台报错 0(favicon 404 除外,单列)。

证伪:本单不装守卫,不证伪;上面三条「先证明测量工具是对的」就是本单的反向验证,每条贴正、反两次的原文。

## 5. 文件触碰面

- 写:`docs/campaigns/2026-12-19-new-ui-v2/verify/T08/`(report.md + 图)
- 只读:全仓
- **不碰** `src/` · `test/` · `scripts/` · `prisma/` · `.claude/` · `public/` · 其余 `docs/`
- 端口:**3600–3609**(开发服务器)· **3610**(`next start` 生产构建)· 旧站对照的 `aac049f` 那份用 **3611**。
- 数据库:只连 `betting_test`;夹具自建租户 + 独有域名(照 `scripts/e2e-v2-switch.ts`),跑完清并回查为 0。`aac049f` 那份 worktree 与当前 schema 若不兼容(起不来或报字段缺失)就停下报,**不许为它 db push**。

## 6. 规矩摘要

- 只 `git add` 自己的那几个文件;add + 校验 + commit 写在同一条命令里。临时目录 `.tmp-T08/` 不入库。
- **构建只许 `npm run build:verify`**(同一条 `next build`,但不跑 `prisma generate`、不重写 `docs/` 生成块);`npm run build` / `prisma generate` / `prisma db push` 一律不许。`build:verify` 过重活闸,退出码 75 = 排队超时没跑,重跑不算红。`next build` 会给 `tsconfig.json` 加一行 include —— **那一行不许提交**,收尾 `git status` 确认工作区里除 `verify/T08/` 外无改动(有就用你在改动前 `cp` 的字节级备份恢复,命令里不许出现 `git`)。
- 旧站对照用的 `aac049f` worktree 建在 `.tmp-T08/base`(`git worktree add --detach`),软链 node_modules / .env,用完 `remove --force` + `prune`,回报贴删后 `git worktree list`。
- 端口只用本卡那几个;判端口读 `/proc/net/tcp`;起站 `node scripts/withTestEnv.mjs -- npx next dev -p <端口>`,只杀自己的 PID,收尾确认端口空。**5432 不通就停下报,不许启动或停止任何 Postgres 簇**(L-219)。
- 设计稿原件按 `design-source/README.txt` 的命令取到 `.tmp-T08/design-source/`,`file://` 打开、所有 http/https 请求 abort。
- 程序化会话(`scripts/adminLiveFixture.ts` / `scripts/withTestEnv.mjs`),不走真实密码登录接口之外的捷径时也不许打印 token;要标识只用哈希前 8 位。
- 回报写给产品负责人能看懂:每条 A 先说「过 / 不过」一句人话,证据在后。实机关键行、并排图路径原文贴进回报(工作区合入后会删,L-221)。
- 中文显示规范:中文字体栈、12px 下限、输入框 16px、不出现英文占位 / 报错文案 —— 走查时看到违反的一律记红项。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2):`verify/T08/` 只有约定文件 · 抽 2 条 A 项与 1 条跨租户项自己重走 · 看并排图 · 「旧站零变化」清单与指挥官自己的 `git diff` 对一遍。红项由指挥官判归属并派修单;修单合入后终点前移,指挥官重跑 §8.5 聚合器。
