# X9 · /v2 玩家端收口前七处 · 摘要与实机证据

> 档位 B · T1(/v2 组件 + 页面元数据两层,不碰钱 / 接口 / `src/lib/`)。依据 D-706(PO 答 HS4「全部按照他的推荐」)。
> 实例 `next dev -p 3760`(`scripts/withTestEnv.mjs`,库 `betting_test`,`NEXT_DIST_DIR=.next-x9`),同一份夹具拍修前与修后(修后靠热更新)。
> 夹具:`scripts/adminLiveFixture.ts up --prefix x9-` / `--prefix x9b-`(两个租户)+ `.tmp-X9/` 里不入库的补种脚本:开关 `playerUiV2`、
> 品牌名「己巳测试站」(x9-,域名 `x9.localhost`)/「庚午对照站」(x9b-,域名 `x9b.localhost`)、x9- 下一个玩家(随机密码 + 程序化会话)、**零横幅**。
> 跑完:补种 `down`(删会话 / 域名)→ 两个夹具 `down` → 按租户 id `check` 全 0(`seed-down.log` · `fixture-down-*.log` · `fixture-check-*.log`)。
> 读数在 `shots-before.log` / `shots-after.log`(DOM 量值、跳转地址、标题);`.log` 被忽略、不入库。图:宽 ≤1400、128 色、单张 ≤136 KiB。
> 会话 token 与密码只进浏览器 cookie / 登录框,不在任何输出里(交付前用原值扫过本目录与 `.tmp-X9/` 全部日志:0 处)。

## 七处:改了什么 · 证据

| # | 修前(实测) | 修后(实测) | 图(375 / 1440) |
|---|---|---|---|
| 7 | 1440 零横幅:`.pc-hero` 788×280 空框在左,右栏两卡 319 宽竖排 | 不画 `.pc-hero`;两卡同一行:优惠 741×210、APP下载 365×210,`.pc-feature` 1120×210,下面大厅卡整体上移 70px,无洞 | `07-1440-{before,after}-home.png`;375:`07-375-*`(手机零横幅本来就整块不画,修前修后一致,对照用) |
| 11 | 1440 标题 / 读屏名「近期获胜」,375「近期获奖」 | 两宽「近期获奖」 | `11-375-*` · `11-1440-*-awards-title.png` |
| 20 | 375 访客在 `/v2/offers` 点底栏「充值」:留在原页,弹「充值 × 请先登录 知道了」 | 直接到 `/v2/login?next=%2Fv2%2Foffers`;填账号密码回车 → 落回 `/v2/offers`(已登录) | `20-375-before-guest-deposit.png` · `20-375-after-guest-deposit.png` · `20-375-after-back-to-offers.png`;1440 不适用:访客宽屏顶栏只有「登录 / 注册」,没有充值入口(按钮数 0,`20-1440-*-guest-head.png`) |
| 22 | 375 直开 `/v2/login`:`.auth-shade` 0–750px、`rgba(0,0,0,.6)` 整块灰,底栏中心点命中底栏(浮在遮罩上可点) | 不画遮罩:卡片上方是页面底色,底栏在卡片下方照常可点(不再「浮在遮罩之上」);`/v2/register` 同 | `22-375-{before,after}-{login,register}.png`;1440 修前就是首页在背后 + 遮罩 + 底栏 inert,本单未改(对照图 `22-1440-*`) |
| 27 | 1440「我的」点眼睛:钱包余额变点,右上角余额与实际盈亏照常 | 三处一起变点;再点一起显;藏着去首页 / 刷新 → 恢复显示(沿用改前:不持久化);375 钱包余额与实际盈亏一起藏 | `27-1440-*-me-hidden.png` · `27-375-*-me-hidden.png` |
| 32 | 首页 / 大厅标签 = 品牌名;优惠「优惠」、登录「登录」、注册「注册」、我的「我的」 | 3 种身份(x9 访客 / x9 已登录 / x9b 访客)× 2 宽 × 6 页共 36 次:x9 全是「己巳测试站」、x9b 全是「庚午对照站」 | `32-both-{before,after}-titles.png`(把 `document.title` 列成表拍的;标题与宽度无关) |
| 33 | 375 APP 下载卡左侧 60×60 空白方框(`f76`) | 不画(`f75/f76/f77` 不在) | `33-375-*-download.png`;1440 不适用:宽屏下载卡本来就没画二维码框(`33-1440-*` 修前修后一致) |

控制台:修前、修后各 2 条 `Failed to load resource: 404`(分别在 x9 / x9b 首次打开 `/v2` 时,文案相同);单独复跑同一页面没能复现,判为与本单无关的既有项,**新增 0 条**。

### #22 修法为什么取「不出遮罩」

先实机看清:手机登录卡渲染在 `#stage`(D-678 ①,`test/v2Auth.test.ts`「手机在 #stage」钉着;`test/v2Home.test.ts` 钉着「手机不渲染背后首页」),遮罩画在卡片自己的底板里,
后面本来就没有页面;底栏 `z-index:3` 在 `#stage` 之上,所以浮在遮罩上。两种修法:
- **A(本单取)不出遮罩**:删 `AuthMobile` 里那一层 `f163 auth-shade`。一行,不动既有守卫;代价是关闭只剩右上角「×」(点空白处不再关)。
- **B 设计稿做法**:手机也进 `#auth-layer`、背后挂首页、遮罩盖住底栏。要改上面两条钉 D-678 ① 的既有守卫与 D-682 的侧栏例外,超出卡里「只改 #7 那条守卫」 → 回报 ③ 问。

## 守卫与证伪

- 新测试 `test/v2HandsOnX9.test.ts` 14 条,报错以「#编号」开头。**修前**(15 个改动的 src 文件字节级备份 → 换成 `ac07488` 的版本 → 跑 → `cp -p` 恢复 → `cmp` 全一致):
  10 条红、各点名编号;4 条绿,都是不退化 / 前提断言(#7 有横幅时不带收拢样式、#27 默认不藏、#32 根布局给品牌名、`playerSiteMeta` 前提)。`v2Home` 改了期望的 #7 那条修前红(`guard-prefix-red.log`)。
- 证伪(各自 `cp -p` 备份 → 改 → 跑 → `cp -p` 恢复 → `cmp`):
  F1 宽屏右上角余额改回 `member.balance ?? '—'` → 只红「#27 同屏每一处金额」(`falsify-F1.log`);
  F2 优惠页写回 `metadata = { title: '优惠' }` → 只红「#32」,点名 `src/app/v2/offers/page.tsx`(`falsify-F2.log`);
  F3 宽屏没横幅时又返回空框 → 红「#7」新守卫 + `v2Home` 改了期望的那条(`falsify-F3.log`);
  F4 二维码框画回去 → 只红「#33」(`falsify-F4.log`)。
- 既有守卫:改两条(都在 `test/v2Home.test.ts`)。① 「没有横幅时留空框」→ 按 D-706 改成「不画横幅框」,注释写了原判定为什么被推翻;
  ② 字号下限那条的 `<div class="pc-feature-rail">` 放开开标签属性 —— 它要钉的是「字号规则对得上元素」,没有横幅时右栏带收拢用的行内样式,规则照样命中,原写法红错了(注释写明)。
  `test/v2Me.test.ts` 钉的 `profit: cents === null ? V2_ME_PENDING : v2SignedUsdCents(cents)` 与 `useV2Action('balance', () => setHidden((h) => !h))` 两句保留原样(实现按它们写,未改守卫)。

## 三绿

`npm run typecheck` EXIT=0 · `npm test` `# tests` 9784 = 基线 9770 + 新增 14;`# fail` 2 + `# todo` 15 = 已知 17 条,条目与基线相同 · `npm run docs:check` EXIT=0。
