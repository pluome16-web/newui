# X12 · /v2 手机登录 / 注册照设计稿盖在首页上 +「记住账号」· 摘要与实机证据

> 档位 B · T1(/v2 登录页 + 外壳两层,不碰钱 / 接口 / `src/lib/`)。依据 D-712(PO 答 §7 Q11 5①B · 5④B)。
> 实例 `next dev -p 3790`(`scripts/withTestEnv.mjs`,库 `betting_test`,`NEXT_DIST_DIR=.next-x12`,起前 `tsconfig.json` 字节备份、停后恢复 `cmp` 一致)。
> 夹具 `adminLiveFixture.ts up --prefix x12-` + `.tmp-X12/seed.ts`(不入库:开 `playerUiV2`、绑 `x12.localhost`、品牌名「壬子测试站」);零横幅、零游戏、访客。
> 跑完 `seed down`(还原租户名、删域名)→ `down` → 按租户 id `check` 全 0(`fixture-down2.log` · `fixture-check2.log`;第一次 `down` 被拒见下「自曝」)。
> `.log` 被忽略、不入库。图:宽 ≤1400、128 色、单张 ≤101 KiB。会话 token 没有进任何输出(本单只用访客,token 文件用完即删)。

## 改了什么(玩家看到的)

| | 修前(X9 合入后) | 修后(实测,`shots-after.log`) | 图 |
|---|---|---|---|
| 375 直开 `/v2/login` | 登录卡铺在页面里,上半屏页面底色,底栏照常可点 | 浮层铺满一屏 `[0,0,375,812]`,灰遮罩 `rgba(0,0,0,.6)` 盖住整屏;背后是手机首页(访客版,`[data-auth-behind]` 设 inert);底栏 `#dock` inert、滚动锁住;底栏中心点命中的是登录底卡(不是底栏);底栏「首页」选中 | `375-direct-login.png` |
| 375 直开 `/v2/register` | 同上 | 同上,底卡 `[0,101,375,712]` | `375-direct-register.png` |
| 375 `/v2/offers` 点「我的」(访客)→ 登录 → 点「×」 | 关闭去 `?next=/v2/me` → 被「我的」的登录闸送回登录页(关不掉) | 进 `/v2/login?next=%2Fv2%2Fme`(背后首页 + 遮罩);点「×」回到 `/v2/offers`,底栏不再 inert、滚动恢复;再进一次点遮罩同样回 `/v2/offers` | `375-offers-me-login.png` · `375-offers-close-back.png` |
| 375 直开登录点遮罩 | — | 没有站内上一页 → 去 `/v2` | (读数) |
| 1440 登录 / 注册 | 弹窗进 `#auth-layer`,背后首页,侧栏「首页」选中 | 不变:`.pc-dialog` 375×467 居中、遮罩 1440×900、`.pc-body` 有首页、侧栏「首页」选中;勾选项「记住账号」 | `1440-direct-login.png` |
| 中间宽度 | — | 800×1000(手机框 375×812 居中)与 414×700:浮层矩形与 `#app` 完全重合 | `mid.log` |
| 服务端 HTML | 表单在第一帧 | 仍在第一帧:账号 / 密码两个输入框所在行见 `curl-ssr-login.log`;同一份 HTML 里浮层 / 遮罩 / 背后首页各 1 处,「记住密码」0 处 | `curl-ssr-login.log` |

控制台:第一轮 375 有 1 条 `Failed to load resource: 404`(`shots-after.log`);单独复跑四个页面逐个记 ≥400 的响应,0 条(`r404.log`),判为首次编译时的既有项(X9 同样记过),新增 0 条。

## 写法(为什么不直接进 `#auth-layer`)

`#auth-layer` 只能 `createPortal`,服务端没有挂载点 → 进去就意味着服务端直出的第一帧没有表单(D-678 ① 当初的理由,任务卡要求保住)。
所以手机浮层是**等价写法**:外壳新件 `V2AuthCover` 直接画在 `#stage` 里,`auth.css` 把它做成 sticky / top 0 / 高 0(不占文档流,首页照常从顶上排)、
层级 6(= `#auth-layer`)压住底栏(层级 3;`#stage` / `#scroller` 不建层叠上下文),里面的 `.auth-board` 高一屏,底卡 / 出错提示照抄设计稿 `#auth-layer` 那几条。
挂载后外壳锁底栏 / 宽屏骨架 / 滚动、背后首页设 inert(`#stage` 本身不锁,浮层在里面)。宽屏照旧进 `#auth-layer`。

## 守卫与证伪

- 新测试 `test/v2AuthCover.test.ts` 15 条(报错以「X12-①…④」开头)。**修前**(src 一个字节没改时)跑:①③④ 与「关闭」共 11 条红、各点名;② 两条绿(修前表单本来就在第一帧),
  另 2 条绿是不退化断言(宽屏首帧不出手机浮层、底栏不到处选中首页)(`pre-fix.log`)。
- 证伪(`.tmp-X12/falsify.sh`:`cp -p` 字节备份为 `.log` → 改 → 跑 → `cp -p` 恢复 → `cmp`,恢复命令不含 git):
  F1 手机背后首页返回 null → 只红 ① 四条「浮层背后没挂手机首页」(`falsify-F1.log`);
  F2 `V2AuthCover` 改成挂载后才渲染子树 → ② 两条红「直出 HTML 里没有账号输入框(表单要等客户端挂载后才出)」,连带 ① 四条与 ④ 手机一条(`falsify-F2.log`);
  F3 底栏另写一份 `['/v2/login','/v2/register']` → 只红 ③「Dock.tsx 里另写了一份登录 / 注册地址名单」(`falsify-F3.log`;第一轮报错点名的是接线那句,把「另写名单」断言挪到前面后重跑,`falsify-F3-run1.log` 留档);
  F4 手机留「记住密码」→ 只红 ④ 手机那条(`falsify-F4.log`)。
- 既有守卫按 D-712 改期望(注释写勘误):`v2Auth`「宽屏进 V2AuthLayer、手机在 #stage」· `v2Auth` 关闭去向那一句 · `v2Home`「宽屏登录背后的首页只在宽屏渲染」· `v2HandsOnX9` #22 · `v2Games` 侧栏两条(sideState 调 `v2DockActive` / 底栏不选中首页)。
- **没改、仍红的一条**:`test/v2Engine.test.ts`「接线:底栏五个入口与设计稿一致」断言 Dock 里有 `v2DockActive(usePathname()`。该文件是 X13 的「不碰」项,原样上报(回报 ③)。
  把那一句换成 `v2NavActive(usePathname()` 后整份 106 条全绿(字节备份 → 改 → 跑 → 恢复 `cmp`,`guard-G1-v2Engine-patched.log`)。

## 三绿

`npm run typecheck` EXIT=0(`typecheck.log`)· `npm test` `# tests` 9819 = 基线 9804 + 新增 15;`not ok` 18 条 = 已知 17 条(15 TODO + `paths:` 反方向 2)+ 上面那条 v2Engine(`npm-test.log`)· `npm run docs:check` 见 `docs-check.log`。

## 增量:合入主线 4dc8fc8(含 X13 / X14)之后(指挥官裁定 Q1=B · Q2=A)

- 合并提交:冲突只在 `docs/CHANGELOG.md`(两边都留,X12 在最上)与 `closing-diff-P1.md`(第 16 条取 X12、第 17 条取 X13);`HomeMobile.tsx` / `v2Home` / `v2HandsOnX9` 自动合并。
- 合并后补一个提交:`test/v2Engine.test.ts`「底栏五个入口」正则改为 `v2NavActive(usePathname()`(勘误行另起);`HomePage.tsx` `HomeWideBackdrop` 过期注释更正;
  `AuthHomeBehind` 注释改为「X13 起 loading = 整块不画」,`v2AuthCover` ① 加一句「背后首页不画近期获奖块」。
  证伪 F5:背后首页喂一条获奖数据 → ① 四条红、点名「背后首页画出了…近期获奖块」(`falsify-F5.log`)。
- 三绿:typecheck EXIT=0(`merge-typecheck.log`)· `npm test` `# tests` 9845 = 基线 9830 + 15,`not ok` 17 条 = 已知 17 条逐字相同(`merge-npm-test.log`)· docs:check EXIT=0(`merge-docs-check.log`)。
- 实机 375 直开 `/v2/login`(`merge-375-direct-login.png`,`merge-shot.log`):背后首页子块依次 f2 → f23 → f32 访客卡 → f50 → f50 → 下载卡,间距都是 10px,没有获奖块、没有空洞;浮层 / 遮罩 `[0,0,375,812]`,底栏 inert 且「首页」选中。
  控制台 1 条 404(与上一轮同,首次编译)。夹具 `down` + `check` 全 0(`m-fixture-check.log`);tsconfig 恢复 `cmp` 一致。
