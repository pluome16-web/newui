# X19 · /v2 首页与顶栏按玩家自己的写法显示名字 —— 验收摘要

A 档 · T1 · 基点 `e1ad0d3` · 分支 `cmdr/X19`。来源:验收后续 N1(D-729)。
原始日志是本目录下的 `*.log` 与 worktree 里的 `.tmp-X19/*.log`(都被 git 忽略,不入库);这里只放摘要。

## 1. 结果

| | 改前 | 改后(实测) |
|---|---|---|
| 375 首页用户卡 | 注册 `RvBig…` 显示 `rvbig…`(小写登录键) | 显示 `X19RvBig2`,即注册时的原样写法 |
| 1440 顶栏 | 同上 | `X19RvBig2` |
| `/v2/me`(两宽) | 原样(改前就对) | `X19RvBig2`,三处一致 |

- 改动只有一行取值:`src/app/v2/layout.tsx` 的 `currentMember()` 把 `user.username` 换成了 `user.displayName || user.username`。这个写法和 `/v2/me`(`src/app/v2/me/page.tsx:83`)、旧站会员布局(`src/app/(member)/layout.tsx:47`)完全一样。
- 字段名还叫 `V2Member.username`,本单没改名:改名要动 `V2Surfaces.tsx` / `PcFrame.tsx` / `HomeMobile.tsx`,超出卡上的触碰面。布局里加了一句注释,说明这个字段只用来显示。
- 消费方逐个核过(`grep -rn "member\.username\|member\b" src/components/v2 src/app/v2`)。`member.username` 只在两处用到,`HomeMobile.tsx:187` 和 `PcFrame.tsx:93`,都是 JSX 显示。其余消费方只判断 `member !== null` 或读 `member.balance`。没有地方把它当登录名或键用。

## 2. 测试 `test/v2DisplayName.test.ts`(3 条)

测法:从布局源码里切出 `currentMember` 最后一个 `return { … }` 字面量,用假用户求值,看前端拿到的名字。测的是布局里真实的那段代码,不是另造的纯函数。

| 条目 | 改前(`.tmp-X19/prefix.log`) | 改后(`.tmp-X19/postfix.log`) |
|---|---|---|
| ① displayName 有大写 → 显示原样 | 红:「外壳拿到的名字是「rvbig01」—— 显示成了小写登录名(user.username)…」 | 绿 |
| ② displayName 为 null / 空串 → 回落登录键 | 绿 | 绿 |
| ③ 接线:布局把 member 交给 V2Shell;取法与两处先例逐字一致;首页卡和顶栏读的是 `member.username` | 红:「currentMember 给前端的名字不是「user.displayName \|\| user.username」(现在是「{ username: user.username, balance }」)…」 | 绿 |

第一次跑改前代码时 ② 也红了:切片终点用的是 `export default`,把后面的 `currentBrand` 也切进来,取到的是它的 return。终点改成第一个顶格 `}` 之后,② 改前改后都绿,与卡上的预期一致。

## 3. 证伪(先 `cp -p` 字节备份成 `.tmp-X19/F*.bak.log`,改坏、跑、`cp -p` 恢复、`cmp`;恢复命令里不含 git)

| 编号 | 改坏什么 | 红在哪 | 日志 |
|---|---|---|---|
| F1 | 取法改回 `user.username` | ① ③ 红,文案点名「显示成了小写登录名(user.username)」;② 绿 | `.tmp-X19/F1.log` |
| F2(加做) | 取法改成 `user.displayName ?? user.username`(空串不回落) | ② 红,③ 红;① 绿 | `.tmp-X19/F2.log` |

两次恢复后 `cmp` 都一致(`CMP_OK`)。②⁶:F1 下 ① 求值确实走到了 return 那行,初始用户 displayName ≠ username,所以「走到」和「不走到」结果不一样。F2 的空串用例正好把 `||` 和 `??` 区分开。

## 4. 实机

- 实例:`next dev -p 3870`,库 betting_test,`NEXT_DIST_DIR=.next-x19`,`CAPTCHA_DEBUG=1`(让脚本能读到验证码)。
- 夹具:`adminLiveFixture.ts up --prefix x19lv-`,再加 `.tmp-X19/scratch-seed.ts`(不入库):给夹具租户开 `playerUiV2`,绑定 `x19lv.localhost`。
- 注册:走 `/v2/register` 真表单(Chromium,playwright),`/api/auth/register` 返回 200。共注册两个账号 `X19RvBig` 和 `X19RvBig2`;第二次是为了查控制台那条 404,截图用的是第二次。
- 库里的行(`.tmp-X19/seed-users.log`):`{"username":"x19rvbig2","displayName":"X19RvBig2"}`,另一个账号同样形状。
- 三处读出的名字(`.tmp-X19/live-shots2.log`):`home375 / me375 / bar1440 / me1440 / bar1440me` 全是 `X19RvBig2`。
- 页面报错:`pageerror` 为空。控制台有 1 条 404,是 `/favicon.ico`。访客打开同样的页面也有这条(`.tmp-X19/probe404b.log`),仓库 `public/` 下本来就没有 favicon,与本单无关。
- 截图:`live-375-home.png`、`live-375-me.png`、`live-1440-home.png`、`live-1440-me.png`,本机量化成 128 色,单张不超过 115 KiB。
- 收尾:
  - 停进程组后 3870 不再监听。
  - `tsconfig.json` 用备份恢复,`cmp` 一致;`.next-x19` 已删。
  - `seed down` 删了 1 行域名(`.tmp-X19/seed-down.log`)。`fixture down` 之后按租户 id `check`,残留全 0(`.tmp-X19/fixture-check.log`)。
  - token 文件删除前用原值扫了 35 个文件,0 处命中。
  - 注册时产生的几行 `CaptchaChallenge` 不带租户、5 分钟过期,本单没有单独删。

## 5. 文档回写

A 档只回单一事实源。`docs/design-system.md`、frontend-aurora「新玩家前端 /v2」节、`product-architecture.md`、`modules.md` 都没写名字取法(grep `displayName|currentMember|member.username` 为空),所以这些文档都没动。CHANGELOG 免。

## 6. 三绿

- `npm run typecheck`:EXIT=0(`final-typecheck.log`)。
- `npm test`:`# tests 9910`,即基线 9907 加本单新增 3 条。`# fail 0`,末行 EXIT=0(`final-test.log`)。
  - `not ok` 共 15 条,全部带 `# TODO PO 2026-09-24`(`final-test-notok.log`),与已知 15 条相同。
  - `# todo 22` 里另外 7 条是 X17 带 `# TODO` 的 `ok` 行,不是红。
- `npm run docs:check`:通过,EXIT=0(`final-docs-check.log`)。
- 第一次 `npm test` 跑在写这份摘要之前,摘要写好后又跑了一次,以第二次为准(`final-test.log`,第一次的被覆盖)。
