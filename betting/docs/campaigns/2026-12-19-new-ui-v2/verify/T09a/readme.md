# T09a · /v2 品牌外泄修复 · 实机证据

> 开发实例 `next dev -p 3660`(经 `scripts/withTestEnv.mjs`,库 `betting_test`)。夹具 `scripts/adminLiveFixture.ts up --prefix t9al- / t9an-`;
> 补种(域名 `t9al.localhost` / `t9an.localhost`、`playerUiV2` 开关、品牌名、logo 图、公告、每家一个玩家 + 程序化会话)用本地不入库脚本。
> 跑完:补种脚本 `down` 删掉自建的两张 logo 图(`GameImage` 不带租户列,夹具 `down` 清不到,`seed-down.log`)→ 两家夹具 `down` + 按租户 id `check` 全 0。
> 原始日志是同目录 `.log`(被忽略,不入库);每张图的 logo 位读数(画法 / 图地址 / alt / 盒子 / 字号)与公告条文字在 `live-shots.log`。

| 租户 | 配置 |
|---|---|
| **A**(`t9al`)| 品牌名「甲星娱乐」· 配了宽版 + 方版 logo(测试图「J JIAXING 甲星」)· 一条已发布置顶公告「甲星春节公告」 |
| **B**(`t9an`)| 品牌名「乙辰国际棋牌」· 没配 logo · 没有公告 |

## 图(375 原尺寸;1440 压到宽 1400 · 128 色)

| 文件 | 租户 / 身份 | 看什么 |
|---|---|---|
| `A-logo-ann-375-guest-home.png` | A · 访客 | 顶栏是 A 的宽版 logo;**没有公告条**(访客不给) |
| `A-logo-ann-375-member-home.png` | A · 已登录 | 顶栏 A 的 logo;公告条是 A 的公告 |
| `A-logo-ann-375-guest-login.png` | A · 访客 | 登录卡头 A 的 logo |
| `A-logo-ann-1440-guest-home.png` / `-member-home.png` | A · 访客 / 已登录 | 宽屏顶栏 A 的 logo(宽屏设计稿没有公告位) |
| `A-logo-ann-1440-guest-login.png` | A · 访客 | 宽屏顶栏 + 登录弹窗头都是 A 的 logo |
| `B-nologo-375-*` / `B-nologo-1440-*` | B · 访客 / 已登录 | 四处 logo 位都是品牌名文字「乙辰国际棋牌」;已登录也没有公告条(B 没有公告) |
| `closeup-B-nologo-text-375.png` / `-1440.png` | B · 访客 | 没配 logo 时文字 logo 的特写(手机 40 设计像素 = 渲染 20px;宽屏 26px) |

已登录打开 `/v2/login` 会被送回 `/v2`(`live-shots.log` 里 `url` 为 `/v2`),截出来与已登录首页同一张,所以不另存。
两家互看不到对方:A 的图里只有「甲星」,B 的图里只有「乙辰」;每张页面整份 HTML 里设计稿那家的字样(`W国际 / W.CC / 小梦想 / 博千万 / logo.webp / 910b0`)一处都没有(`live-shots.log` 每行 `"foreign":false`)。

## 守卫与证伪

- 守卫 `test/v2BrandLeak.test.ts` 修前先跑:红,点名 `PcFrame.tsx:84` · `AuthPc.tsx:56` · `AuthMobile.tsx:116–120` · `HomeMobile.tsx:33–37 / 48` · `V2Shell.tsx:59`(`guard-prefix-red.log`)。
- F1:`AuthPc.tsx` 的 logo 改回 `logo.webp` + `alt="W国际"` → 红并点名 `AuthPc.tsx:57`(`falsify-F1.log`);F2:公告条改回写死那句 → 红并点名 `HomeMobile.tsx:46`(`falsify-F2.log`)。两次都是字节级备份 → 改 → 跑 → `cp` 恢复 → `cmp` 一致。
