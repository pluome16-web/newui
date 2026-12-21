# X15 · 旧活动页 `/promotions` 截止日期按新加坡时间 —— 验证摘要

> 档位 B · T1。基点 `4dc8fc8`。原始日志都在本目录(`*.log`)。

## 1. 改了什么

- 新纯模块 `src/lib/singaporeTime.ts`:`SG_TZ_OFFSET_MIN = 480` · `sgDateTime(at)`「2026/04/23 23:59」· `sgDay(at)`「2026/04/23」。
- `/v2` `offersView.ts`:`v2OfferSgTime` → `sgDateTime`,`v2OfferSgDay` → `sgDay`,`V2_OFFER_TZ_OFFSET_MIN = SG_TZ_OFFSET_MIN`(导出名、值与行为不变)。
- 旧页 `PromotionsClient.tsx`:`windowLabel` 由 `endsAt.slice(0, 10)`(UTC 切日)改为 `sgDay(new Date(endsAt))`;函数导出(参数收窄为 `Pick<PromoView, 'endsAt'>`)供单测直接调。卡面写法不变。

## 2. 测量工具先证明是对的(`pre-change.log` · `post-change.log`)

改前代码(只把 `windowLabel` 导出、逻辑未动)上跑新测试:

| 条 | 改前 | 改后 |
|---|---|---|
| ① UTC 12/22 17:30 →「截止 2026/12/23」 | 红:`旧页按 UTC 切日(ISO 串截前 10 位)…`(改前那一版文案,改后措辞补了「或共用函数的新加坡偏移没生效」) | 绿 |
| ② UTC 12/22 15:59 →「截止 2026/12/22」(边界另一侧) | 绿 | 绿 |
| ③ 新旧两页同一刻切出同一天 | 红:`2026-12-22T16:00:00.000Z:旧页与 /v2 切出的日期不同` | 绿 |
| ④ 接线(旧页不再 `endsAt.slice(0, 10)`、两边都引 `@/lib/singaporeTime`、/v2 无自己的 `getUTC*` 算术) | 红:`旧页仍在按 UTC 切日(endsAt.slice(0, 10))` | 绿 |

改后 `promoSgDate` + `v2Offers` 合跑 19 条全绿(`post-change.log`)。

## 3. 证伪(`F1.log`)

| # | 拆什么 | 结果 |
|---|---|---|
| F1 | `singaporeTime.ts` 的 `SG_TZ_OFFSET_MIN` 480 → 0 | ① 红(`旧页截止日按 UTC 切日…`)· `v2Offers`「结束时刻:按新加坡时区格式化」红(`结束时刻没有按新加坡时区(UTC+8)显示`)· `v2Offers` 卡片剩余毫秒那条也红;③ 照绿(两页都错成同一天 —— 正说明两页用的是同一份) |

备份 `cp -p` → `.tmp-X15/F1-singaporeTime.ts.bak.log`,恢复用 `cp -p` 回写,`cmp` 一致(无输出)。

## 4. 实机(`next dev -p 3830` · betting_test · 夹具 `x15fx-` · 域名 `x15.localhost`)

补种(`.tmp-X15/seed.ts`,不入库):夹具租户开 `playerUiV2`、绑域名、挂两条活动(起 12/01 00:00Z):

- 「x15fx-跨日活动」结束 `2026-12-22T17:30:00Z`(新加坡 12/23 01:30,落在新加坡 0–8 点)
- 「x15fx-边界活动」结束 `2026-12-22T15:59:00Z`(新加坡 12/22 23:59)

| 宽 | 旧页 `/promotions` | `/v2/offers` | 截图 |
|---|---|---|---|
| 375 | 跨日「截止 2026/12/23」· 边界「截止 2026/12/22」 | 跨日「2026/12/01-2026/12/23」· 边界「2026/12/01-2026/12/22」 | `375-promotions.png` · `375-v2-offers.png` |
| 1440 | 同上 | 同上 | `1440-promotions.png` · `1440-v2-offers.png` |

两页同一条活动的结束日一致(`live.log`)。两张旧页整页截图首次存成 316 / 278 KiB,超了 docs 体积守卫(300 KiB),已用 PIL 量化到 256 色重存(74 / 46 KiB,内容不变,原图留在 `.tmp-X15/` 未入库)。页面报错(`pageerror`)四页都为空;`/v2/offers` 控制台无错误。旧页控制台有一条 `401`:定位为访客打开旧站页面时 `POST /api/track` 被拒(`live-401-probe.log`:首页 `/` 也同样一条,/v2 没有)—— 与本单无关的既有行为,未改,写进回报。

收尾:实例按进程组停掉,端口回查空闲;`tsconfig.json` 用 `.tmp-X15/tsconfig.json.log` 恢复后 `cmp` 一致;`.next-x15` 已删;补种 `down`(`seed-down.log`:活动 2 · 预算 2 · 域名 1)→ 夹具 `down`(`fixture-down.log`)→ 按租户 id `check` 残留全 0(`fixture-check.log`)。

## 5. 三绿

见 `typecheck.log` · `test.log` · `test-notok.log` · `docs-check.log`(数字在回报里,来源即这几份)。
