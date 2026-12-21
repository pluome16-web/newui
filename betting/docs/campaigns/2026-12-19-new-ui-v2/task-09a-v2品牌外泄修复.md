# T09a · /v2 品牌外泄:logo 与公告条换成本租户的(B 档 · T1 · 不动钱)

> T09 走查第 10 条(`verify/T09/walkthrough.md`)。派单模式:自动(协议 §8)。

## 1. 背景

白标平台上,每个租户打开 /v2 看到的都是**设计稿那家**的品牌:
- logo 写死设计稿素材 `logo.webp`(「W.CC 小梦想 大乐透 2U博千万」),`alt="W国际"`:`src/components/v2/shell/PcFrame.tsx:84`、`src/components/v2/pages/auth/AuthPc.tsx:56`,以及手机顶栏(走查截图 `verify/T09/g375-v2.png` / `g1440-v2.png`;手机顶栏的落点自己 grep)。
- 首页公告条写死「欢迎光临W国际,集团经营,信誉品牌!」:`src/components/v2/pages/home/HomeMobile.tsx:48`(宽屏同类落点自己 grep)。而 PRD `docs/prd/2026-12-19-new-ui-v2-integration.md` 第 50 行写首页数据源含「公告」。

旧站先例(照它做,不另立口径):
- logo:`src/app/layout.tsx:105` `tenantLogoUrls(tenant)`(`src/lib/tenant.ts:160`,`{ wide, mark }`);没配 logo 时显示**品牌名文字**(`AuthForm.tsx:194-202` 是一例:有 mark 用图,没有用品牌名首字 + 品牌名)。
- 公告:`src/lib/homePage.ts:181` —— **只给已登录玩家看**,与原 `/api/announcements` 同一可见范围。

## 2. 范围 + 明确不做

做:
1. /v2 所有出现 logo 的地方(宽屏侧栏 / 顶栏、手机顶栏、登录注册页,自己 grep `logo.webp` 与 `W国际` 数全)改成:租户配了 logo → 用租户的(宽版 / 方版按位置选,选法写进回报);没配 → 显示品牌名文字(字号、颜色用 `--au-*` 或设计稿既有文字样式,不写裸十六进制)。`alt` 用品牌名。
2. 首页公告条改读本租户公告,与旧站同一个来源、同一个可见范围(复用 `homePage.ts` 已有的取数,不另写一份);**没有公告时整条不渲染**(还是显示一句中性文案,照旧站对应位置的做法;旧站没有先例就**停下来问**)。
3. 数同类:全 /v2 源码与样式里再搜一遍设计稿那家的品牌字样(`W国际`、`w.cc`、`W.CC`、`小梦想`、`2U博千万` 等,大小写都搜),每处列进回报:改了 / 是图片素材里的(列出文件名,不改,进 PO 清单)/ 其它。**大厅轮播图里印着 w.cc 标(走查第 14 条)是 PO 已定的素材,本单不动,只列出。**
4. 守卫:/v2 源码(`src/components/v2/**`、`src/app/v2/**`)的字符串字面量与 JSX 文本里不许再出现第 3 项那批他牌字样(注释豁免;扫描面要有前置断言「扫到 ≥ N 个文件,且含本单改过的那几个」)。
5. 实机:两个租户(一个配 logo + 有公告,一个都没配)× 375 / 1440 × 访客 / 已登录,首页 + 登录页各截图;另截一张「没配 logo」时文字 logo 的特写。

不做:轮播图素材 · 旧站任何文件 · 后台 · 公告的新增 / 编辑 · `.claude/`。

## 3. 交付物

见第 2 节;截图压到宽 1400、128 色、单张 <300 KiB,放 `verify/T09a/`。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 玩家端设计 token / 组件原语 → `frontend-aurora.md` + `design-system.md` | ❌ | 不新增 token / 原语 |
| 页面 / 玩家可见 → 实机看一眼 | ✅ | 第 2 节第 5 项 |
| 玩家可见口径 → `knowledge-base-player.md` | ❌ | 不改规则口径 |
| `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P2.md` 等页面差异记录 | ✅ | 公告条 / logo 那几行按新行为改写(带「勘误」二字) |
| `docs/CHANGELOG.md` | ✅ | 一条(B 档) |

## 4. 完成判据

**档位 B · T1**(理由:跨两层 —— 页面组件 + 读租户配置 / 公告的数据接线;不碰资金)。
**基线 `# tests` = 9717**(指挥官在 T08a 合并树实测)。**已知红 17 条**:15 条 `# TODO PO 2026-09-24` + 规则 `paths:` 两条「反方向」;收尾 `not ok` 去编号须与这 17 条相同。**本单不许碰 `.claude/`。**

先证明测量工具是对的:
- 第 2 节第 4 项的守卫先在**修前**代码上跑一次,必须红且点名 `PcFrame.tsx` / `AuthPc.tsx` / `HomeMobile.tsx` 这几处;然后才改代码。

实机证据(玩家页):**375px** 与 **桌面 1440px** 各一套(第 2 节第 5 项),每张注明租户(配没配 logo / 有没有公告)与身份。

证伪(字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`):
- **F1** 把任一处 logo 改回写死 `logo.webp` + `alt="W国际"` → 守卫红并点名那个文件;
- **F2** 把公告条改回写死那句 → 守卫红。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/components/v2/**`(logo 与公告条相关的组件与样式)· `src/app/v2/**`(若数据要从服务端传下来)· `src/lib/homePage.ts` **只许新增导出、不许改既有函数体**(要改函数体就停下升档)· `test/` 下一条守卫 · `docs/campaigns/2026-12-19-new-ui-v2/closing-diff-P*.md` · `docs/CHANGELOG.md` · `docs/campaigns/2026-12-19-new-ui-v2/verify/T09a/`
- 只读:全仓
- **不碰** 旧站组件 · `src/app/layout.tsx` · `src/app/globals.css` · 后台 · `prisma/` · `.claude/`
- **敏感目录**:`src/lib/`(只许新增导出;先读 `src/lib/CLAUDE.md`)
- 端口:实机 **3660–3669**。

## 6. 规矩摘要

- 数据库:实机只连 `betting_test`;夹具用 `scripts/adminLiveFixture.ts`,跑完 `down` + `check` 回查为 0。**5432 不通就停下报,不许启动或停止任何 Postgres 簇。**
- 隔离:logo / 品牌名 / 公告的租户只认 Host 解析或会话,不信传参;两个租户互看不到对方的 logo 与公告(实机截图里要能看出来)。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。`.tmp-T09a/` 不入库。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T1):读 diff · 看两租户 × 两宽截图 · 复证 F1 或 F2 · 合并树全量重跑。
