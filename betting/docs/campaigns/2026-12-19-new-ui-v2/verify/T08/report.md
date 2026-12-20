# T08 · /v2 集成回归 · 实机报告

> 派单提交 `6700784`,分支 `cmdr/v2-T08`。只读;本目录只有这一份报告与 7 张并排图。
> 原始日志在工作区 `.tmp-T08/*.log`(不入库;工作区合入后会删,关键行已原样抄在下面)。
> 实机环境:开发服务器 `next dev -p 3600`(派单提交)· `next dev -p 3611`(`aac049f`,独立 worktree `.tmp-T08/base`,用完已删)·
> 生产构建 `npm run build:verify` + `next start -p 3610`。库只连 `betting_test`(全程经 `scripts/withTestEnv.mjs`)。
> 夹具:`scripts/adminLiveFixture.ts` 建三家租户(前缀 `t08a-` 甲 · `t08b-` 乙 · `t08c-` 丙),`.tmp-T08/seed.ts` 往里补域名 / 开关 / 玩家 / 余额 / 横幅 / 活动 / 上架游戏;跑完 `down` + 按租户 id `check` 全 0(见文末)。
> 浏览器:预装 Playwright Chromium;`*.localhost` 独有域名,每家一个。

## 一句话结论

**A1–A10 里 8 条过、2 条有红项**:
- **A10(外观)红 1 处**:手机版首页「近期获奖」没有数据时,空态文字「暂无近期获奖」渲染成 **8px、一字一行竖排**(低于 12px 下限)。开发与生产构建一样。归属判断:P2 首页面。
- **A10(外链)红 1 处(待判)**:/v2 每页都会请求 `fonts.googleapis.com`(根布局 `globals.css` 第 1 行的 `@import`,旧站本来就有,/v2 继承了)。PRD §6 写的是「外部资源一律不引用」。设计稿的演示账号与 `chatgpt.site` 外链确实没进页面(14 种禁带模式命中 0)。
- 其余:跨租户隔离过,生产构建 404 响应体干净,旧站六页 375/1440 像素差除随机验证码 / 渲染抖动外为 0,三处口径一致。

## 1. PO 验收清单 A1–A10(375 与 1440 各一遍)

| # | 判 | 怎么走的 | 看到了什么(原文摘录,日志在 `.tmp-T08/`) |
|---|---|---|---|
| A1 | **过** | 乙租户:无「租户设置」权限的后台账号 N 打开 `/admin/config` 并直接调接口;有权限的 S 在「站点基础」点开开关 → 玩家看 `/v2` → 刷新后台 → 再点关 → 玩家看 `/v2` 各地址 | `N 直接 PUT /api/admin/tenant {playerUiV2:true} → 403 {"ok":false,"error":"无权限"}`;N 的页面上开关控件数 0;`S 点开 → aria-checked=true;提示「已开启新版玩家前端」`;`开之后 玩家 /v2 → 200 screen=guest 旧顶栏=false;旧首页 / → 200 旧顶栏=true`;刷新后台仍 `aria-checked=true`;`关之后 玩家 /v2、/v2/login、/v2/games/slots、/v2/offers、/v2/me → 404 screen=null`;旧首页照旧。`失败 0 条`(a1-dev.log)。注:日志里写的「/admin/settings」是标签笔误,实际打开的是 `/admin/config`(开关在「站点基础」页签) |
| A2 | **过** | 乙租户 config 里没有 `playerUiV2` 键(从没配过),curl 七个地址 | `乙 /v2 status=404 w2=0 pc-frame=0 data-screen=0`,/v2/login /v2/register /v2/me /v2/offers /v2/games /v2/games/slots 同样 404、命中全 0;同一条命令先对开着的甲跑:`甲 /v2 status=200 w2=1 pc-frame=1 data-screen=1`(a2-dev.log);后台开关初值 `aria-checked=false`(a1-dev.log) |
| A3 | **过** | 真实登录 `t08jia`;注册新号(验证码经测试钩子 `CAPTCHA_DEBUG=1` 的 `x-captcha-code` 头取到) | 375:`t08jia 真实登录 → /v2 screen=home … 显示账号=true`,余额与 `/api/wallet` 一致;`注册 t08r375… → /v2 screen=home … 显示新账号=true 显示余额 $0.00=true`。1440 同样两条 ✓(flows-dev-m.log / flows-dev-d.log) |
| A4 | **过** | 输错密码 · 账号被锁(用对的密码)· 两步验证输码,两种宽度各一次 | `输错密码:页面「账号或密码错误」接口 [{"status":401,"msg":"账号或密码错误"}]`;`账号被锁(密码正确):页面「登录失败次数过多,账户已临时锁定,约 348 分钟后可再试」接口 429 同句`;`两步验证 第一步:页面「需要两步验证动态码」接口 428`,补出动态码框 → 输码 → `/v2 … 显示 t08tfa=true`。页面显示的就是接口回的原句 |
| A5 | **过** | 已登录,在 /v2 · /v2/games/slots · /v2/offers · /v2/me 上依次把视口拉成 375 → 1440 → 375 | 每页三次都是 `375:wide=0 #pc=none #dock=block` / `1440:wide=1 #pc=block #dock=none`,地址不变;/v2 与 /v2/me 三次都看得到账号与余额;手机版大厅 / 优惠页设计上不显示账号,改用「点底栏我的 → 直接进 /v2/me(没被送去登录页)」判断,三次都直达(flows-dev-m.log) |
| A6 | **过** | 访客看首页 + 6 个大厅 + 优惠;点「我的」→ 登录 → 回来;点游戏「骰子」→ 登录 → 进游戏 | 8 个地址全 200;`访客点「我的」→ /v2/login?next=%2Fv2%2Fme` → 登录后 `/v2/me`;`访客点「骰子」→ /v2/login?next=%2Fv2%2Fgames%2Fslots%3Fplay%3Ddice` → 登录后 `/games/dice`。两种宽度都过 |
| A7 | **过** | 已登录进 /v2/games/slots,点骰子,在现有游戏页下注一次 | `可见游戏卡:["game/dice","game/coinflip"]`(甲在库里上架、归「电子」的就是这两款);`进入 /games/dice;按钮「投注 $10.00」;钱包前 124436 → 后 125416`(1440 同样有变化) |
| A8 | **过** | 手机 375 上,访客首页 · 登录页(空 / 已填 / 出错三态)· 注册页 · 已登录首页 · 个人中心,把所有可见的「info/…」与「收回额度」入口逐个点 | **点到 28 个,28 个都弹「<入口名> · 暂未开放」,不跳走**:访客首页 2 · 登录页三态各 2 · 注册页 3 · 已登录首页 5 · 个人中心 12(含 VIP特权、收回额度)。`A8 375 合计可见入口 28 个,其中点不到 0 个`(flows-dev-m-a8vip.log)。宽屏 1440 另点了 67 个可见入口,47 个全部弹「暂未开放」;另外 20 个是宽屏侧栏的入口,登录 / 注册层开着时被遮罩盖住、点不到,这是弹层该有的行为(flows-dev-d.log)。说明:VIP 卡只在租户开了 VIP 时才画,第一轮夹具没开 VIP,只点到 27 个;给甲开了 VIP 后重跑才是 28 |
| A9 | **过** | 见第 2 节 | — |
| A10 | **不过(2 红)** | ① 14 种禁带模式(design-diff §3 F1–F14:`admin` `Demo026` `demo_player` `oi213o4po214` `DEMOUqAsK…` `demoqr` `chatgpt.site` `w-demo-member` `W国际用户001` `2,132,124` `演示` 等)在 7 个页面 × 访客 / 已登录 × 两种宽度的 HTML 与可见文字里搜;② 站外链接与站外请求;③ 与设计稿并排看 | ① 命中**全 0**;② 页面里的站外链接 0,但**站外请求 5–7 次,都是 `https://fonts.googleapis.com/css2?family=Rajdhani…`**(a10-dev.log);③ 并排图见下。**8px 红项**:`375 访客 /v2:最小 8px p.f48「暂无近期获奖」`,复测 `{"cls":"f48","parent":"f44","fontSize":"16px","zoom":0.5,"rendered":8,"box":[14,337,8,66]}`,宽 8px、高 66px,一字一行(dbg-font-awards.log;图 `pair-375-home.png` 第三列) |

**通用要求**:输入框渲染全为 16px;1440 下最小字号 12px;375 下除上面那一处 8px 外最小 12px。字体栈是 `"PingFang SC", -apple-system, BlinkMacSystemFont, "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`。开发服务器上**水合报错 0**,favicon 404 也是 0。控制台其它报错只有 A4 故意制造的 401 / 428 / 429 登录失败各一对(`[http 401] …/api/auth/login` + `Failed to load resource`)。生产构建上控制台报错 0(flows-prod.log)。

## 2. 跨租户(A9 · D-678 ⑤)

甲开 /v2,乙从没配过(A1 走完后为「关」),丙开 /v2。每家一个独有域名。开发与生产构建各跑一遍,判定代码是同一段(tenant-dev.log / tenant-prod.log,两份都是 `失败 0 条`)。

| 检查 | 结果 |
|---|---|
| **正对照(先证明判定代码认得出甲)**:甲的会话在甲的域名 | `[正对照] 甲域名+甲会话 /v2 → /v2 screen=home 认出账号=true 认出余额=true`;/v2/me 同样认得出;/v2/login 已登录 → 回 /v2 |
| 甲的会话 cookie 带去丙的域名 /v2 | `screen=guest 认出账号=false/false(可见/HTML) 认出余额=false/false` |
| … /v2/me | `→ /v2/login?next=%2Fv2%2Fme`,按未登录处理,页面上没有甲的账号与余额 |
| … /v2/login | 停在登录页、不回跳(`signedInHere` 判为未登录),页面上没有甲的账号与余额 |
| 优惠页只有自己的活动 | `甲 /v2/offers:含「T08甲站专属充值活动」=true 含「T08丙站专属充值活动」=false`,丙反之 |
| 大厅只有自己的独有游戏 | 甲:骰子、掷币,没有 Plinko;丙:骰子、Plinko,没有掷币 |
| 首页横幅只有自己那条 | `甲 /v2 首页横幅:含自己横幅图=true 含对方横幅图=false`,丙反之 |
| 乙域名下 `/v2` 各地址 | 7 个地址全 404(第 3 节表) |

375 与 1440 各一遍,开发与生产各一遍,全部通过。生产构建那一轮,第一次跑时正对照报了 2 个 ✗:我把甲的余额写死成 $1,234.56,而 A7 下过注后余额已经变了。改成跑之前先读一次 `/api/wallet` 后重跑,30 个 ✓、`失败 0 条`。第一次的日志留在 `tenant-prod-run1-hardcoded-balance.log`。这正好说明正对照有用:写错时它会红,而不是让「认不出」悄悄成立。

## 3. 生产构建(D-668 ⑤)

`node scripts/withTestEnv.mjs -- npm run build:verify` → `EXIT=0`(build-verify.log),之后 `next start -p 3610`。构建前后 `cmp tsconfig.json` 与备份一致。

**404 响应体**(`curl -s … | grep -o … | wc -l`;先对开着的甲跑,确认量具能命中):

```
甲 /v2 status=200  w2=1 pc-frame=1 data-screen=1 … 标题=<title>T08甲站
甲 /v2/login status=200  w2=1 pc-frame=1 data-screen=1 登录框占位「请输入账号」=1 标题=<title>登录
乙 /v2 status=404  w2=0 pc-frame=0 data-screen=0 登录框占位「请输入账号」=0 标题=<title>T08乙站
乙 /v2/login status=404  w2=0 pc-frame=0 data-screen=0 登录框占位「请输入账号」=0 标题=<title>T08乙站
乙 /v2/me status=404  w2=0 pc-frame=0 data-screen=0 … 标题=<title>T08乙站
(/v2/register /v2/offers /v2/games /v2/games/slots 同样全 0)
```

开发服务器上同样全 0(a2-dev.log)。量具自曝:a2 的第一次运行时,主机名变量为空,于是连「开着的甲」也是 404、命中 0。是正对照把它当场揭穿的,修好后重跑,上面贴的就是重跑结果。

**A3 / A6 / A7 在生产构建上复走**(flows-prod.log):两种宽度下登录、注册、访客 8 页、「我的」回跳、进游戏回跳、大厅卡片、下注全部 ✓。唯一的 ✗ 仍是那处 8px(`全部画面最小渲染字号 8px`)。控制台:`favicon 404:0 条;水合:0 条;其它:0 条`。

**截图逐页比对开发与生产**(devprod-diff.log):

| 画面 | 差异像素 | 判 |
|---|---|---|
| login-375 · 大厅访客 375/1440 · 优惠访客 375/1440 | 0 | 一致 |
| login-1440(457)· guest 首页 375/1440(833 / 1020)· register 375/1440(6447 / 2600) | 非 0 | 都在三类地方:注册按钮的高光扫过动画帧不同、毛玻璃遮罩帧不同、验证码是随机图(图 `devprod-crops.png`)。**不是真变化** |
| home-member 375/1440 · slots-member | 254 / 231 / 6–231 | 余额数字不同(两次之间 A7 下过注)。**数据** |
| dice 375/1440 | 51796 / 4039 | 游戏页局号、结果、余额。**数据 / 随机** |

图 `devprod-home-375.png`:开发与生产各一张,375 首页加 1440 登录页。

## 4. 旧站零变化(A10 后半句)

### 4.1 机械清单

`git -c core.quotepath=false diff --name-only aac049f..6700784 -- betting` 去掉 `docs/ test/ src/app/v2/ src/components/v2/ src/lib/v2/ public/v2/` 后剩 **20 项**:package.json · scripts/ 12 个 · src 7 个。卡上写的「scripts/ 下 13 个」是笔误,指挥官已裁定以 12 个为准。

| 文件 | 哪张单(台账) | 改了什么 | 为什么旧站玩家看不到 |
|---|---|---|---|
| package.json | T01b(D-667) | 加 `v2:assets` `v2:styles` 两条 npm 脚本 | 只是开发命令,不进运行时 |
| scripts/changelog-completeness.mjs | T00d(D-671) | 按仓库形状取路径 | 开发 / 发布工具 |
| scripts/dbScriptScopes.ts | T01a(D-668) | 登记 `e2e-v2-switch.ts` 为测试库专用 | 守卫登记表 |
| scripts/e2e-v2-switch.ts(新) | T01a(D-668)· P2 返修(D-676) | /v2 开关 HTTP E2E | 测试脚本 |
| scripts/release-notes.mjs | T00d(D-671) | 关掉路径加引号、按仓库形状取路径 | 发布工具 |
| scripts/repo-shape.mjs(新) | T00c(D-669)· T00d(D-671) | 仓库形状统一取法 | 工具库,`src/` 无引用(`grep` 查过) |
| scripts/scan-campaign-ledger.mjs | T00(D-665)· T00d(D-671) | 取号工具认得出子目录 | 工具 |
| scripts/scan-guards.mjs | T00c(D-669) | 基线红清零 | 守卫扫描 |
| scripts/staged-imports-resolve.mjs | T00c(D-669) | 按仓库形状 | 提交前检查 |
| scripts/test-rewards.mjs | T01a(D-668) | 聚合器加一行跑 `e2e-v2-switch` | 测试聚合器 |
| scripts/v2-assets.mjs(新) | T01b(D-667) | 设计稿素材管线 | 构建前工具,只写 `public/v2/` |
| scripts/v2-styles.mjs(新) | T01b(D-667) | `.w2` 作用域样式管线 | 只写 `src/components/v2/` |
| scripts/withTestEnv.mjs | T00c(D-669) | 主树 `.env` 位置改由 repo-shape 求 | 实机测试包装 |
| src/app/admin/settings/SettingsForm.tsx | T01a(D-668) | 后台「站点基础」加开关 | 后台页,玩家端看不到 |
| src/app/api/admin/tenant/route.ts | T01a(D-668) | zod 加 `playerUiV2`,写进 config | 后台接口;玩家端不读 |
| src/app/layout.tsx | T01a(D-668) | `isBare` 多认一种 `isPlayerUiV2Path`(=`/v2` 或以 `/v2/` 开头) | 只让 `/v2…` 不套旧外壳。旧页路径都不满足,`/v2x` 仍套旧外壳(e2e-v2-switch 钉住)。这就是 A10 里「除 /v2 不套旧顶栏外」那一处 |
| src/lib/configAudit.ts | T01a(D-668) | 审计中文名表加一行 | 后台审计显示 |
| src/lib/homePage.ts | T02c(D-682 / D-685) | `bannerSlides` 由私有改为 `export` | 函数体一字未改,只多一个导出 |
| src/lib/playerUiV2Config.ts(新) | T01a(D-668) | 开关读取 + `/v2` 路径判定 | 旧站唯一调用方是 layout.tsx(上一行) |
| src/lib/trackPaths.ts | T01a(D-668)· P1(D-678)· P3(D-677 / D-679)· P4(D-681) | `NOT_TRACKED` 加 7 条 `/v2…` | 埋点豁免表只认 `/v2` 地址,旧页埋点不变 |

### 4.2 实机像素差

`aac049f`(3611)与 `6700784`(3600),同一夹具租户甲,同一浏览器、同一视口,整页截图,两边交替各拍一张。

**量具自检**(pixcheck.log):同一张图对自己 `diff_pixels=0`;在副本上涂一个 10×10 的块,报 `diff_pixels=100 regions=1`。

| 页面 | 375 第 1 轮 / 第 2 轮 | 1440 第 1 轮 / 第 2 轮 | 判 |
|---|---|---|---|
| `/` | 0 / 0 | 0 / 0 | — |
| `/games` | 0 / 0 | 0 / 0 | — |
| `/promotions` | 0 / 0 | 0 / 0 | — |
| `/login`(→ `/?auth=login`) | 0 / 0 | 0 / 0 | — |
| `/register`(→ `/?auth=register`) | 313 / 20 | 1197 / 876 | **随机数据 + 渲染抖动**:1440 两轮都落在 (736,704)–(864,768) 的验证码图(随机字符,局部截图核过);375 的散点在毛玻璃背景与文字抗锯齿上。**同一个服务器自己拍两轮也差这么多**:3611 自己 r1/r2 = 313 / 1161,3600 自己 = 20 / 886 |
| `/account`(已登录) | 4 / 0 | 0 / 0 | **渲染抖动**:3611 自己两轮也差 4 像素,放大看是标题渐变的抗锯齿 |
| `/`(已登录) | 1 / 0 | 0 / 0 | **渲染抖动**:同上,1 像素 |

结论:**真变化 0 处**。图 `olddiff-register-375.png` 是 375 注册页两边加差异图,红点在验证码、毛玻璃与个别字的抗锯齿上。

## 5. 一份口径抽查(同一夹具玩家 t08jia,kouj-dev.log)

| 口径 | /v2 | 旧站 | 判 |
|---|---|---|---|
| 余额 | `/v2/me` 第一处金额「$1,253.96」 | `/account` 上的 `"$1,253.96"`;`/api/wallet` `display:"1253.96"` | 一致 |
| 优惠状态 | `T08甲站专属充值活动 \| 可参与 \| 长期有效` | `可参与 \| T08甲站专属充值活动 \| … \| 长期有效` | 一致 |
| 实际盈亏(近 7 天) | `/v2/me` 近7天「+$19.40」 | `/account` 我的数据,选中「近 7 天」:`净输赢 \| +$19.40` | 一致 |

注:卡上写的是「/v2 首页实际盈亏」,但这个数实际在 `/v2/me`(P4 / D-680),首页上没有,所以按 `/v2/me` 对。

旁注(不在本单范围,仅供指挥官知悉):同一屏旧「我的数据」近 7 天显示 `有效投注 $0.00`,而这位玩家近 7 天下过多注 $10 的骰子。可能是「有效投注」口径有意排除了某类注单,我没查。

## 6. 并排图(本目录)

| 文件 | 内容 |
|---|---|
| `pair-375-home.png` | 设计稿 home 375 · /v2 已登录 375 · /v2 访客 375(第三列「近期获奖」空态 8px 竖排,红项) |
| `pair-1440-home.png` | 设计稿 home 1440 · /v2 已登录 1440(横幅是夹具的纯色图;近期获奖为空态 14px,正常) |
| `pair-375-me.png` | 设计稿 me 375 · /v2/me 375 |
| `pair-1440-slots.png` | 设计稿 slots 1440 · /v2/games/slots 1440 |
| `olddiff-register-375.png` | 旧站注册页:aac049f · 派单提交 · 差异图 |
| `devprod-home-375.png` | 开发 / 生产:/v2 375 首页与 1440 登录页 |
| `devprod-crops.png` | 开发 / 生产差异的三处放大(按钮高光动画、验证码、遮罩帧) |

## 7. 夹具清理

`adminLiveFixture.ts down --prefix t08a- / t08b- / t08c-` 三家都回报 `清理后残留 {… 全 0}`。按 4 个用过的租户 id(含中途重建前的乙)逐个 `check --tenant-id`,也全是 `残留回查 {… 全 0}`。直查结果:`tenants|0 domains|0 users|0 images|0`(fx-down.log)。夹具建的 2 张横幅图(GameImage 不带 tenantId)按 id 删 2 条,回查剩 0。

由页面自己写、不带租户的两类行没删:验证码题(`CaptchaChallenge`,5 分钟过期)与登录限流窗口(`RateWindow login:127.0.0.1`,带清理逻辑)。
