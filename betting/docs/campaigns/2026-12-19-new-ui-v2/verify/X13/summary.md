# X13 · /v2 收尾杂项(§7 Q11 · D-712)—— 验收摘要

档位 B · T1(/v2 组件 + 后台设置页一句说明 + `src/lib/v2/actions.ts` 删一支走不到的分支;不碰钱 / 接口)。基点 `1f44993`。两轮:首轮 `8d24625`(六项)停下报 6①B / 8①B;指挥官裁 A 后第二轮补齐(本文件已按第二轮更新)。
原始日志都在本目录的 `*.log`(已忽略、不入库),这里只放摘要。

## 0. 八项落地情况

| # | 结果 | 证据 |
|---|---|---|
| 2A 「区块链」→「链游」 | ✅ 手机首页小入口改字;/v2 源码里再无「区块链」(数同类:只有这一处) | ① 两条 · `375-chain-entry.png` · `live-noawards.log`(`{"aria":"链游","text":"链游"}`) |
| 6①B 近期获奖无数据整块不画 | ✅(第二轮,指挥官批改 `v2HandsOnX9` #11 那一条):取数前 / 空列表 / 取失败两端都不画 | ② 四条 · `r2-*-noawards-home.png` · `live-round2.log`;首轮现状图 `375-noawards-home.png` · `1440-noawards-home.png` 作改前对照 |
| 6②B 点获奖卡直接进游戏 | ✅ 两端 `award/<游戏码>`,地址 = 大厅的 `v2PlayLoginHref` | ③ 三条 · `live-awards.log` · `375-award-*-landing.png` · `1440-award-member-landing.png` |
| 7①A 后台说明补一句 | ✅ | ④ 两条 · `admin-1440-switch-help*.png` · `live-admin.log` |
| 8①B 优惠卡起止日期 | ✅(第二轮,指挥官批在 `PlayerPromotion` 加 `startsAt`) | ⑤ 五条 · `r2-375-offers-dates.png` · `r2-1440-offers-dates.png` · `live-round2.log` |
| 2-1 删「请先登录」死分支 | ✅ 删前 grep 调用方:`v2ActionTarget` 只有外壳 `V2Surfaces.tsx:155` 一处,访客充值在它之前已被 `v2GuestDepositHref` 截走 | ⑥ · `v2Engine` 那条勘误 |
| 2-6 眼睛读屏名 | ✅ 两宽「隐藏金额 / 显示金额」(`test/v2Me.test.ts` 里没有钉旧句的断言,未改该文件) | ⑦ 四条 · `live-noawards.log` |
| 2-8 T02c #4 优惠页外框 | ✅ **早已做掉**(T02c 返修 `210aa27`,D-682 / D-685),本单只复核;T02c #1 同样复核 | ⑧ · `1440-offers-frame.png` · `1440-login-side-home.png` |

## 1. 先证明测量工具是对的(修前跑新测试)

`prefix-red.log`:新测试 `test/v2ClosingX13.test.ts` 13 条,修前 **12 条红**、各点名编号(①「这些 /v2 文件还写着『区块链』:…HomeMobile.tsx」· ③「awards.ts 里没有 v2AwardHref」· ④「开关说明(厅名 3 个)没提『没有分类』的游戏」· ⑥「v2ActionTarget('deposit', 访客) 还返回『请先登录』那一支」· ⑦「手机眼睛按钮读屏名不是『隐藏金额』」…)。
**修前就绿 1 条**:⑧(T02c 返修已给优惠页挂上 `pc-profile-frame`,见上表)。

第二轮 `prefix-red-round2.log`(把本轮改的 5 个 src 文件换成 `8d24625` 的版本 → 跑 → `cp -p` 恢复 → `cmp` 全一致):22 条里 **6 条红**、各点名编号(②「手机首页(访客)没有获奖记录时还画着获奖块 .f39」「宽屏首页没有获奖记录时还画着标题 .pc-win-title」· ⑤「卡面时间行不是起止两个日期」「手机优惠卡没渲染出起止两个日期」「PlayerPromotion 类型里没有 startsAt」…);**修前就绿的**:② 两条「有数据照画」(不退化断言)· ⑤ 宽屏接线(宽屏本来就渲染 `c.endText`,只钉不许换成别的)· 首轮那 13 条。

## 2. 证伪(各自字节级备份 `.tmp-X13/F*-*.bak.log` → 拆 → 跑 → `cp -p` 恢复 → `cmp`)

| | 拆了什么 | 红了哪几条(原文) | 日志 |
|---|---|---|---|
| F1 | 宽屏 `Wins` 去掉 `if (cards.length === 0) return null;`(手机照旧不画) | ② `宽屏首页没有获奖记录时还画着标题 .pc-win-title`(只红这一条) | `falsify-F1.log` |
| F2 | `v2AwardHref` 改手写拼接(结果字符串与原来一字不差) | ③ `v2AwardHref 没有直接用大厅的 v2PlayLoginHref(另写了一份地址拼法)`;值断言照绿(这正是要钉接线的理由) | `falsify-F2.log` |
| F3 | `v2OfferCards` 的 `endText` 改回 `v2OfferEndText(end)`(只显示截止) | ⑤ 三条:`卡面时间行不是起止两个日期(新加坡切日):截止 2027/01/01 01:30` · `有起无止的写法不对` · `手机优惠卡没渲染出起止两个日期` | `falsify-F3.log` |
| F4 | `actions.ts` 恢复 `member ? COMING_SOON_TEXT : '请先登录'` | ⑥ `v2ActionTarget('deposit', 访客) 还返回「请先登录」那一支`;`v2Engine` #44(改了期望那条) | `falsify-F4.log` · `falsify-F4-engine.log` |

四次恢复后 `cmp` 无输出(一致),并回读关键行确认。

## 3. 实机(`next dev -p 3800` · betting_test · 夹具 `x13fx-` · 域名 `x13.localhost`)

补种(`.tmp-X13/seed.ts`,不入库):开 `playerUiV2`、绑域名、上架 dice / limbo、一个玩家 + 程序化会话;第二阶段补两局大奖(dice、limbo)。

| 项 | 实测(原文见 `live-*.log`) |
|---|---|
| 375「链游」入口 | `{"aria":"链游","text":"链游"}`(`375-chain-entry.png`) |
| 无获奖记录的首页(首轮 = 改前) | 375 `.f39` 347×142「暂无近期获奖」;1440 标题 y=696 + 列表 1120×438(`*-noawards-home.png`) |
| 访客点获奖卡 | 375 点 dice → `/v2/login?next=%2Fv2%2Fgames%2Fslots%3Fplay%3Ddice`;1440 点 limbo → `…play%3Dlimbo`(`375-award-guest-landing.png`) |
| 已登录点获奖卡 | 375 / 1440 都落地 `/games/dice`(`*-award-member-landing.png`);已登录点的是与访客同一个 `/v2/login?next=` 地址(登录页服务端见已登录直接回 next),所以这也证明 next 指向的 `/v2/games/slots?play=dice` 能进游戏;访客真的输密码登录后的那一跳本轮没走(夹具玩家没有密码) |
| 获奖卡读屏名 | `award/dice|进入获奖游戏 骰子` 等 |
| 1440 优惠页外框(T02c #4) | 优惠 `pc-frame pc-profile-frame` · `.pc-head` 下边距 20px · 正文顶边 y=101;个人中心同值(= T02c 表里设计稿 101 / 20px) |
| 1440 宽屏登录侧栏(T02c #1) | `aria-current="page"` 在「首页」(`1440-login-side-home.png`) |
| 「我的」眼睛 | 1440 默认「隐藏金额」,点后「显示金额 · pressed=true」;375「隐藏金额」 |
| 控制台 / 页面报错 | 三轮都是 `[]` |

**后台「系统配置 · 站点基础 · 启用新版玩家前端」**(`live-admin.log`,1440 与 1280 两宽一致):

- 说明原文:「…「棋牌」「加密指数」「原创」分类的游戏在新版里不显示(大厅和搜索都看不到);没有分类、或放在租户自建分类里的游戏,新版同样不显示。要在新版露出请到「游戏上架」把游戏改到其它分类。切换即时保存。」
- 标签列宽 520px(竖排表单),标签高 20px = 行高 20.43px → **不折行**;相邻「大奖倍率阈值(×)」「结算时区(建站时定,不可修改)」同为 20px。
- 控件行高 32px,与上下两行(32 / 32)一致;整项高 163px(改前 X11 实测 142,多出的是说明多一行)。
- 横向溢出:1440 `scrollWidth 1430 ≤ 1440`;1280 `1270 ≤ 1280` → 无。本页签没有表格(`tables: 0`),不涉及 `scroll.x`。

收尾:实例按进程组停掉;`tsconfig.json` 用备份恢复后 `cmp` 一致、`git diff -- tsconfig.json` 为空;`.next-x13` 已删;补种 `down`(`seed-down.log`)→ 夹具 `down`(`fixture-down.log`)→ 按租户 id `check` 残留全 0(`fixture-check.log`);两个 token 文件删前用原值扫过本目录与 `.tmp-X13/` 全部文件:0 处。

## 3′. 第二轮实机(同实例端口 3800 · 夹具 `x13fy-` · 补种多两条活动:起止 12/01 16:30Z–01/15 17:30Z、无起点止 01/20 09:00Z)

`live-round2.log`:

| 项 | 实测 |
|---|---|
| 375 无获奖首页(访客 / 已登录) | `.f39` 不存在、页面无「近期获奖」;访客卡底 159 → 分类第一行顶 169(已登录 178 → 188),间距 10px 与原先「卡 → 获奖块」相同,无洞(`r2-375-*-noawards-home.png`) |
| 1440 无获奖首页 | `.pc-win-title` / `.pc-wins` 都不存在;大厅卡底 682 = 正文底 682,页面高 900 = 视口,无洞(`r2-1440-guest-noawards-home.png`) |
| 375 优惠卡 | 起止活动「2026/12/02-2027/01/16」,悬停「2026/12/02 00:30 至 2027/01/16 01:30(新加坡时间)」,倒计时「剩余 24 天 22 时 5 分」;无起点活动「截止 2027/01/20 17:00」;时间行高 15px(单行)(`r2-375-offers-dates.png`) |
| 1440 优惠卡 | 同上两条文字;时间行高 19 / 17px(单行)(`r2-1440-offers-dates.png`) |
| 报错 | `[]` |

收尾同首轮:实例按进程组停、`tsconfig.json` 恢复 `cmp` 一致、`.next-x13` 删、`seed-down-round2.log` → `fixture-down-round2.log` → `fixture-check-round2.log` 残留全 0;token 文件删前原值扫 80 个文件 0 处。

## 4. 三绿

- `npm run typecheck` → `EXIT=0`(`typecheck.log`)
- `npm test` → `# tests 9826`:**基线 9804 + 新增 22 = 9826**(新增全在 `test/v2ClosingX13.test.ts`;改期望的既有守卫不增不减);`# fail 2` + `# todo 15` = 已知 17 条,去编号逐条见 `test-notok.log`,与基线 17 条相同(`test.log`,末行 `EXIT=1` 即这 2 条已知 fail)
- `npm run docs:check` → `EXIT=0`(`docs-check.log`)

## 5. 首轮停下的两项 → 第二轮裁定与落地

- **6①B**(指挥官裁 A):`v2HandsOnX9.test.ts` 只改 #11 那一条(喂一条获奖数据,勘误注释);#22 未碰。`v2Home.test.ts` 获奖空态三条按勘误改期望。取数前 / 取失败也不画(指挥官接受)。留着的一处:`home.css` `.w2 .awards>.f48` 已不命中任何元素,被 `v2Home`「字号下限」逐条钉住,不在可改范围,未删。
- **8①B**(指挥官裁 A):`src/lib/promoPlayer.ts` 只在 `PlayerPromotion` 类型与 `ruleToPromo` 返回值里各加一行 `startsAt`,`windowEnded` 相关行未碰。没有开始时刻的写法:**我选了「沿用改前『截止 YYYY/MM/DD HH:mm』」**,因为左半没有真实起点可写,「即日起」会把活动说成今天才开始;有起无止写「起始日-长期有效」,右半沿用现有「长期有效」。
