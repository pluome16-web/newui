# T10 · /v2 首批收口 —— 物证摘要

> 原始输出存在本目录的 `*.log`(被 .gitignore 忽略,不入库),这里只放摘要;每份末行 `EXIT=`。基点 `663a2d5`,端口 3850,库 betting_test。

## 1. 规则文本五处(逐字照 `closing-decisions.md` §一第 1 题 ①–⑤ + 9A)

落笔前核锚点:`frontend-aurora.md` 第 21–22 行(`minigames/**` · `ui/**`)、第 30 行原句、第 412–422 行「营销小游戏」节、第 424 行「首页」节;`CLAUDE.md` 第 113、129 行 —— 均与题面「改前」逐字一致(脚本 `assert` 比对通过后才写)。

改后机械比对(`diff` 题面原文与落地文本):
- ① `paths:` 四行 · ② 第 32 行(原第 30 行,前面多了 ① 的两行)· ④ `CLAUDE.md:113` · ⑤ `CLAUDE.md:129`:`diff` 无输出。
- ③ 新节 12 行:与题面只差一处 ——「引用外部资源(字体 / 脚本 / 图片外链)」后补「,根布局继承来的 Google 字体除外」(9A,题面写「在后面补」)。
- `wc -l CLAUDE.md` = 198(改前 198,不加行)。

## 2. 两条「反方向」:改前红 → 改后绿 → 证伪

| 步 | 结果 | 日志 |
|---|---|---|
| 改前 | `# tests 52 / fail 2`:`反方向:玩家端文件都被 frontend-aurora 覆盖`(点名 `src/app/v2/…` 8 个)· `反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖`(点名 `src/components/v2/…`) | `01-contextBudget-before.log` |
| 改后 | `# tests 54 / pass 54`(多出 2 条 = 新 `paths` 两项各一条「能匹配到仓库文件」) | `02-contextBudget-after.log` |
| 证伪 F1:删 `paths:` 里 `src/components/v2/**` | `# tests 53 / fail 1`,只红 `反方向:src/components 下每个文件…`,点名 `src/components/v2/common/Dock.tsx` 等 | `03-F1-falsify.log` |

F1 恢复:`cp -p` 当次新鲜备份(`.tmp-T10/frontend-aurora.md.F1.bak.log`)拷回,`cmp` 退出码 0。

## 3. 孤儿样式(D-717)

删 `home.css` 的 `.w2 .awards>.f48{…min-height:237.5px…}` 与它的注释;`test/v2Home.test.ts`「字号下限」清单删同一行 + 勘误(T10 · D-717),断言消息去掉「获奖空态」四字。删前确认:`HomeMobile.tsx` 里 `.awards` 的直接子元素只有 `.f44`(卡片行),全仓 `src/` `test/` 再无引用。`v2Home` + `v2Styles` 35/35 绿(`04-v2Home-v2Styles.log`)。

## 3′. 2-10 核对 `closing-diff-P1.md` 第 9、17 条(`05-P1-9-17-check.log`)

第 9 条含「X12 · D-712 起」(照设计稿盖在首页上)、第 17 条含「X13 · D-712 起」(访客点充值走外壳 `v2GuestDepositHref`)—— 两条都已更正,本单未改该文件。代码侧:`shellActions.ts:86` 导出 `v2GuestDepositHref`;`src/lib/v2/actions.ts` 里「请先登录」只剩第 29 行勘误注释。

## 4. 实机(`next dev -p 3850` · betting_test · 夹具 `t10fx-` · 域名 `t10.localhost`)

补种 `.tmp-T10/seed.ts`(不入库):开 `playerUiV2`、绑域名、一个玩家;第二步补两局大奖(dice ×99、limbo ×80)。

| 项 | 实测 | 日志 / 截图 |
|---|---|---|
| 无获奖 375 | `.f39` / `.awards` 不存在、无「近期获奖」「暂无近期获奖」字样;页面高 812 = 视口,无空洞 | `13-live-noawards-r2.log` · `375-noawards-home.png` |
| 无获奖 1440 | `.pc-win-title` / `.pc-wins` 不存在;页面高 900 = 视口;横向 1440 无溢出 | 同上 · `1440-noawards-home.png` |
| 有获奖 375 | 获奖卡 2 张;`.awards>.f48` 命中 0 个;游戏名格 `white-space:nowrap` · `text-overflow:ellipsis` · `overflow:hidden`,高 16 / 18px(单行) | `15-live-awards.log` · `375-awards-home.png` |
| 有获奖 375 · 长名 | 页面里把第一张卡游戏名改成 26 字长串:`scrollWidth 756 > clientWidth 138`、高 18px(仍一行)、截成「一个非…」 | `16-live-ellipsis.log` · `375-awards-longname-ellipsis.png` |
| 有获奖 1440 | 「近期获奖」标题 + 列表两行(Limbo $80.00 / 80X · 骰子 $99.00 / 99X) | `15-live-awards.log` · `1440-awards-home.png` |
| 页面报错 | 四次 `pageerror` 均为空;控制台只有一条 `favicon.ico` 404(浏览器自取,夹具租户无 favicon,只在 375 那次出现) | `12/13/15-*.log` |

第一次无获奖跑(`12-live-noawards.log`)控制台那条 404 没带地址,第二次(`13-…-r2.log`)加了地址确认是 `favicon.ico`。1440 两张截图原图超 300 KiB(文档体积守卫),已降为 256 色 PNG 重存。

收尾:实例按进程组停(第一次 `kill` 用错了组号 —— `$!` 是 `setsid` 之前的号,第二次按 `ps` 查到的组号停掉,端口 3850 关闭);`tsconfig.json` 用 `.tmp-T10/tsconfig.json.log` 恢复后 `cmp` 一致、`git diff -- tsconfig.json` 为空;`.next-t10` 已删;夹具 `down`(`17-fixture-down.log`)→ 按租户 id `check` 残留全 0(`18-fixture-check.log`);token 文件删前用原值扫本目录与 `.tmp-T10/` 30 个文件:0 处。

## 5. 三绿

- `npm run typecheck` → `EXIT=0`(`20-typecheck.log`)
- `npm test` → `# tests 9863`:**基线 9861 + 新增 2 = 9863**(新增 2 条 = `contextBudget`「paths 每条都能匹配到仓库文件」对新加的两项各一条);`# fail 0` · `# todo 22`,末行 `EXIT=0`(`21-test.log`)。`not ok` 去编号共 15 条,全是 `# TODO PO 2026-09-24`(`23-test-notok.log`)—— 已知红 17 → 15,两条「反方向」转绿;另 7 条 todo 是 X17 的守卫草稿,状态 `ok`。
- `npm run docs:check` → `EXIT=0`(`22-docs-check.log`)第一次全量(`21-test-run1.log`)多红一条 `docsEvidenceSize`「docs/ 下不许出现超过 300 KiB 的文件」—— 点名的正是本单两张 1440 原图,压缩后重跑。
