# T09b · /v2 外壳与页面细节十条 · 实机证据

> 实例 `next dev -p 3670`(经 `scripts/withTestEnv.mjs`,库 `betting_test`,`NEXT_DIST_DIR=.next-t9b`)。同一份夹具拍修前与修后(修后靠 dev 热更新,中间没重建数据):
> `scripts/adminLiveFixture.ts up --prefix t9b-`(租户 `t9b-probe`)+ 本地不入库补种脚本(开关 `playerUiV2`、品牌名「丙辰测试站」、域名 `t9b.localhost`、
> 玩家 `t9bplayer` + 程序化会话、一张横幅(宽屏图 2560×600、手机图 750×300,图上画同心圆和左右红边,压扁 / 裁切一眼看得出)、一条进行中的优惠「T09b 充值加赠」)。
> 跑完:补种 `down` 删掉两张横幅图(`GameImage` 不带租户列)→ 夹具 `down` → 按租户 id `check` 全 0(`seed-down.log` · `fixture-down.log` · `fixture-check.log`)。
> 读数(每张图对应的 DOM 量值)在 `shots-before.log` / `shots-after.log` / `probe-extra-after.log`;这些 `.log` 被忽略,不入库。图:宽 ≤1400、128 色。

| 图 | # | 宽度 | 修前 / 修后 | 看什么 |
|---|---|---|---|---|
| `06-1440-before-hero.png` | 6 | 1440 | 修前 | 横幅同心圆被压成扁椭圆(`object-fit: fill`,2560×600 → 788×280) |
| `06-1440-after-hero.png` | 6 | 1440 | 修后 | 同心圆是正圆(`cover`,居中;左右超出部分裁掉) |
| `08-375-before-home-bottom.png` | 8 | 375 | 修前 | 滚到底,「下载」按钮(742–767)压在底栏(顶 750)下,点中心命中底栏 |
| `08-375-after-home-bottom.png` | 8 | 375 | 修后 | 滚到底,「下载」按钮 680–705 在底栏之上,点中心命中下载卡 |
| `09-375-before-me-avatar.png` | 9 | 375 | 修前 | 「我的」头像是 `b3f65.webp`(女),首页是 `75878.webp`(男) |
| `09-375-after-me-avatar.png` | 9 | 375 | 修后 | 「我的」头像 `75878.webp`,与首页同一张 |
| `09-375-after-home-avatar.png` | 9 | 375 | 修后 | 首页用户卡头像(对照用,`75878.webp`) |
| `13-375-before-lobby-top.png` | 13 | 375 | 修前 | 大厅顶上画着「9:41 / 信号 / 电池」 |
| `13-375-after-lobby-top.png` | 13 | 375 | 修后 | 只留空框,不画图 |
| `15-1440-before-search-from-home.png` | 15 | 1440 | 修前 | 首页点侧栏「搜索游戏」:留在 `/v2`、没有面板 |
| `15-1440-after-search-from-home.png` | 15 | 1440 | 修后 | 进 `/v2/games/slots`,「搜索游戏」面板已打开(地址栏参数已摘掉) |
| `17-375-before-promotions.png` | 17 | 375 | 修前 | 点优惠卡后的旧 `/promotions`:软跳转,**没有旧站顶栏 / 底栏** |
| `17-375-after-promotions.png` | 17 | 375 | 修后 | 整页跳转,旧 `/promotions` 带旧站顶栏与底部 Tab(这一页也就是「动了活动展示 → 看一眼 /promotions」那一眼) |
| `19-1440-before-back-fresh-tab.png` | 19 | 1440 | 修前 | 新标签直开 `/v2/offers` 点「‹」→ `about:blank`(白屏) |
| `19-1440-after-back-fresh-tab.png` | 19 | 1440 | 修后 | 同样操作回到 `/v2` 首页 |
| `21-1440-before-share-from-home.png` | 21 | 1440 | 修前 | 首页点侧栏「分享好友」:只变选中态,没有提示,剪贴板空 |
| `21-1440-after-share-from-home.png` | 21 | 1440 | 修后 | 提示「已复制本站地址,发给好友即可」,剪贴板 = `http://t9b.localhost:3670/v2` |
| `25-375-before-me-periods.png` | 25 | 375 | 修前 | 数据概览三个周期都没选中 |
| `25-375-after-me-periods.png` | 25 | 375 | 修后 | 「今日」选中 |
| `30-1440-before-logout-dialog.png` | 30 | 1440 | 修前 | 退出确认弹窗顶上有拖拽条 |
| `30-1440-after-logout-dialog.png` | 30 | 1440 | 修后 | 没有拖拽条 |
| `page-375-home.png` | — | 375 | 修后 | 整页:首页(已登录、有横幅) |
| `page-375-lobby.png` | — | 375 | 修后 | 整页:大厅(电子) |
| `page-375-offers.png` | — | 375 | 修后 | 整页:优惠 |
| `page-375-me.png` | — | 375 | 修后 | 整页:我的 |
| `page-1440-home.png` | — | 1440 | 修后 | 整页:首页 |
| `page-1440-lobby.png` | — | 1440 | 修后 | 整页:大厅 |
| `page-1440-offers.png` | — | 1440 | 修后 | 整页:优惠 |
| `page-1440-me.png` | — | 1440 | 修后 | 整页:我的 |

另在 `probe-extra-after.log` 核了修法没把别处改坏:站内 `/v2/me` → 侧栏「优惠活动」→「‹」回到 `/v2/me`(站内历史照常退);大厅里点侧栏「搜索游戏」仍就地开面板、不跳;
宽屏「我的」页侧栏分享、手机「我的」页「分享好友」都复制 `/v2` 并提示。

#17 说明:走查记的是「375 点优惠卡没反应」;修前实机按鼠标 / 触屏、访客 / 已登录、卡片三处位置共九次点击都到了 `/promotions`,复现不出「没反应」,
实际抓到的缺陷是软跳转后旧优惠页丢了旧站外壳(上表 `17-375-before-promotions.png`)。修法(整页跳转)两种情形都覆盖。

## 守卫与证伪

- `test/v2ShellDetails.test.ts` 15 条,修前在旧代码上跑(8 个改动文件换回派单提交的版本、新文件移走,跑完字节级恢复 + `cmp`):15 条全红,每条文案以 `#编号` 开头(`guard-prefix-red.log`)。
- F1 横幅改回 `fill` → 只红 #6(`falsify-F1.log`);F2 页头去掉 `canGoBack` 判断 → 只红 #19 接线那条(`falsify-F2.log`);
  F3 侧栏「分享好友」动作改成外壳不接的 `share-side`(点了只变选中态)→ 只红 #21 侧栏那条,「我的」页分享那条仍绿(`falsify-F3.log`);
  F4 手机「我的」周期选中态改回 `false` → 只红 #25(`falsify-F4.log`)。四次都是 `cp -p` 备份 → 改 → 跑 → `cp -p` 恢复 → `cmp` 一致。
