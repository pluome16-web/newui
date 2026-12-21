# X20 · 清理 /v2 无引用素材 · 物证摘要

> 档位 **A · T1**(素材 + 生成脚本 + 测试;不碰页面代码、不碰钱)。基点 `e1ad0d3`,分支 `cmdr/X20`。
> 原始日志都是同目录的 `.log`(被 .gitignore 忽略,不入库);截图入库 4 张(见 §5)。

## 1. 结果

| | 删前 | 删后 |
|---|---|---|
| `public/v2/assets` 个数(`ls -1 \| wc -l`) | 228 | **107** |
| 字节(`du -sb`) | 5,780,077 | **1,999,940** |
| 删掉 | — | 121 个 · 3,780,137 B |
| 无引用但留下 | — | 11 个(充值页素材,登记在 `KEEP_UNREFERENCED`) |

删除走的是生成脚本本身:改 `scripts/v2-assets.mjs` 的 `EXCLUDE` 后重跑
`npm run v2:assets -- --src .tmp-X20/design-source`(`v2-assets-run.log`:排除 141 = 原 20 + 新 121;落地 107 个;本次写 0 · 删 121 —— 其余 107 个字节没变)。
样式管线 `scripts/v2-styles.mjs` 也读这张排除表(设计稿样式引用了被排除的素材会直接报错):重跑到 `.tmp-X20/w2-regen.css`,`v2-styles-run.log` EXIT=0,与入库的 `src/components/v2/w2.css` `cmp` 逐字节一致 —— 新排除的 121 个没有一个被设计稿样式引用。

## 2. 清单怎么算的(自己重算,与验收那 129 个逐项对比)

扫描面:`src/components/v2` · `src/app/v2` · `src/lib/v2` 下的 `.ts/.tsx/.css`(56 个文件),**先去掉注释**再查。
一个素材算「有引用」,满足其一:① 完整文件名(`27a43.svg`);② 不带扩展名、整个是一个字符串字面量(`'7da09'`,页面按 `${icon}.svg` 拼名)。
按编号拼名(`slot${i}` 一类)在 src 里一处都没有(grep `\$\{[^}]+\}[A-Za-z0-9_-]*\.(svg|webp)` 只有 `${name}` `${id}` `${icon}` `${t.key}` 四种,都是 ② 覆盖的)。

- 结果:**132 个无引用**(3,820,915 B)。66 个按 ① 引用,另 30 个只按 ② 引用 —— 只查 ① 会多误删这 30 个。
- **与验收 129 个的差异:验收的 129 个全部在我这 132 个里;我多出 3 个**,都是「只在注释里提到」或「src 里没写这个名字」:
  - `b3f65.webp` —— 只在 `shellActions.ts` 注释里出现(原话「不再用」),`test/v2ShellDetails.test.ts` 还禁止 src 写它;
  - `profile-amount.svg` —— 只在 `MePage.tsx` 注释里出现(原话「图不搬」);
  - `logo.webp` —— 设计稿那家站点的 logo,`test/v2BrandLeak.test.ts` 禁止 src 引用;验收大概是把 src 里随处可见的单词 logo 算成了引用。
- 没有「无引用其实被 CSS `url()` / 运行时拼名引用」的情况:实机走查(§4)请求到的 86 个素材全部在删后目录里,0 个 404。

## 3. 分类(删 121 · 留 11)

| 类 | 个数 | 依据 |
|---|---|---|
| 演示图 `promo*` `slot<N>` `vlive*` `vfish*` `vfishdb*` `vsports*` | 45 | 任务卡 §2 第 2 条 |
| App 版独有图标(`e7004` `520a1` `32cfe` `80910` `b9c8a` `eb770` `f89d8`) | 7 | design-diff.md D1c / D4 已定以 PC/H5 为准 |
| 设计稿那家的品牌图(`logo` `910b0`) | 2 | T09a;v2BrandLeak 守卫 |
| 示意二维码 `26995` | 1 | design-diff.md F7 |
| 实现时已写明不用(`b3f65` `profile-amount`) | 2 | 见 §2 |
| 登录页演示密码圆点 `f2101` | 1 | 设计稿演示态 `passwordArt()` |
| 设计稿 slotCatalog 演示封面 | 10 | 大厅取真游戏封面 |
| 设计稿演示厂商标志(PG/PP/Hacksaw/Nolimit/JDB/BG/DB) | 7 | 大厅厂商胶囊取真厂商 |
| 已做页面上没采用的演示图与装饰(首页/登录 16 · 优惠 3 · 大厅 25 · 我的 2) | 46 | 按设计稿模板 `view-*` 定位,这些页面都已做完 |
| **留**:只在充值页 / 钱包充值页模板里出现(或也出现在那里)的 11 个 | 11 | 充值页还没做(D-673 ⑥「留到最后一次性做」),拿不准用不用 → 留下,`KEEP_UNREFERENCED` 每条写了原因 |

`KNOWN_DUPLICATES` 清空:原 5 对 10 个里 9 个删了;`23f1b.svg` 作为充值页素材留着,它的另一半 `7482f.svg` 删了,目录里已没有重复(该表的守卫要求「登记的每一对仍是重复」,留着那一对会恒红)。

## 4. 实机(`next dev -p 3880` · betting_test · 夹具 `x20fx-` · 域名 `x20.localhost`)

补种(`.tmp-X20/seed.ts`,不入库):开 `playerUiV2`、绑域名、建一个玩家 + 程序化会话。走查脚本 `.tmp-X20/walk.mjs`(Playwright,不入库)。
375 与 1440 各走 13 页:首页(访客 / 已登录)· 七个大厅地址(彩票 · 电子 · 视讯 · 体育 · 捕鱼 · 链游,外加捕鱼 DB)· 优惠 · 我的(已登录)· 登录 · 注册。

- `walk.log`:`{"assetReqs":882,"asset404":0,"other4xx":0,"pageErrors":0,"consoleErrors":0,"uniqueAssets":86}` · `EXIT=0`
- 26 个页面全部 200、落在原地址(`walk-requests.log` 里的 `PAGE` 行);逐条请求清单(宽度 · 页 · 状态 · 路径)同一文件。
- 请求到的 86 个 ⊂ 删后 107 个;没请求到的 21 个 = 留下的 11 个 + 10 个在用但本轮状态没显示的(选中态图标、VIP 图等,都在 src 里有引用)。
- 收尾:实例按进程组停;`tsconfig.json` 用备份恢复后 `cmp` 一致;`.next-x20` 已删;`seed-down.log` → `fixture-down.log` → 按租户 id `fixture-check.log` 残留全 0;两个 token 文件删前用原值扫过本目录与 `.tmp-X20/` 共 69 个文件:0 处。

## 5. 截图

全量 26 张原图留在 `.tmp-X20/shots/`(不入库:1440 的每张 330–650 KiB,超过 docs 300 KiB 体积守卫)。入库 4 张,由原图量化到 256 色:
`375-home-guest.png` · `375-me.png`(已登录)· `1440-home-guest.png` · `1440-slots.png`。

## 6. 新判据与证伪(`test/v2Assets.test.ts` ⑥)

- 每个素材要么在扫描面里被引用,要么在 `KEEP_UNREFERENCED` 登记原因;登记项自清洁(仍在目录、仍无引用、有原因、不在排除表);
- 反方向:扫描面里写明的完整文件名、以及五位十六进制的不带扩展名字面量,都得在目录里;
- 扫描面外的 src 文件不许出现 `v2/assets`(扫描面不会悄悄漏掉引用方)。

| | 做法 | 结果(日志) |
|---|---|---|
| 量具先验 | 删之前的目录上跑 | `pre-delete.log` EXIT=1;`not ok 12` 点名 121 个无引用文件(首个 `0137e.svg`);另 `not ok 5`(重复登记表已清空)`not ok 7`(排除表里的文件还在)也是删前应有的红 |
| 删后 | 同一测试文件 | `post-delete.log` 14/14 EXIT=0 |
| F1 | 往目录放 `zzx20f1.svg`(没人引用) | `F1-run.log` EXIT=1,`not ok 12` 点名 `zzx20f1.svg`;删掉后目录 sha256 清单与证伪前 `cmp` 一致 |
| F2a | 删在用的 `27a43.svg`(完整文件名引用) | `F2a-run.log` EXIT=1,`not ok 14`(反方向)点名 `27a43.svg`;备份 `cp` 回、`cmp` 一致 |
| F2b | 删在用的 `7da09.svg` | `F2b-run.log` EXIT=1,`not ok 4`(代表性素材)+ `not ok 14` 都点名 `7da09.svg` |
| F2c | 删在用的 `00bc1.svg`(只按不带扩展名引用) | `F2c-run.log` EXIT=1,`not ok 14` 点名 `00bc1` |
| F3 | 从 `KEEP_UNREFERENCED` 删掉 `d96d2.svg` 那一条 | `F3-run.log` EXIT=1,`not ok 12` 点名 `d96d2.svg`;脚本用备份恢复、`cmp` 一致 |

每次证伪各自 `cp` 一份新备份(`.tmp-X20/F*-*.log`),恢复命令里没有 `git`。

## 7. 收尾三条

见 `typecheck.log` · `test.log` · `docs-check.log` 末行。基线 `# tests` 9907 + 本单新增 5 = 9912。
