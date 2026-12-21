# X15 · 旧优惠页 `/promotions` 结束日期按新加坡时间(战役外 · §7 Q11 8②A · B 档 · T1)

> PO 2026-12-21 答 §7 Q11「全部按推荐」并经转述确认(D-712):8② 选 A —— 开一张本战役外的小单,旧优惠页也改成按新加坡时间显示,新旧两页的日期对得上【新前端为主:以新版口径为准】。派单模式:自动(协议 §8)。基点在 X13 合入(D-717)之后。

## 1. 背景

- 旧页 `src/app/(promo)/promotions/PromotionsClient.tsx:395-399` 的 `windowLabel` 把结束时刻的 ISO 串直接 `slice(0, 10)` —— 即按 **UTC** 切日。结束时刻落在新加坡时间每天 0–8 点(UTC 16:00–24:00)时,旧页比 /v2 早一天(closing-diff-P4 #5)。
- /v2 的新加坡时间口径在 `src/components/v2/pages/offers/offersView.ts`:`V2_OFFER_TZ_OFFSET_MIN = 480` · `v2OfferSgTime` · `v2OfferSgDay`(X13 加)。纯算术、不碰本地时区 API。
- 已定口径:活动倒计时与结束时刻按新加坡时区(PO D-673 ⑤);判定按绝对时刻,时区只影响**显示**。

## 2. 范围 + 明确不做

**做:**
1. 把「一个时刻在新加坡时区的日期 / 日期时分」抽成**一份**共用纯函数,放 `src/lib/`(无 IO、无 `server-only`;建议 `src/lib/sgTime.ts`,名字你定)。`offersView.ts` 的 `v2OfferSgTime` / `v2OfferSgDay` 改为调它(**导出名与行为不变**,/v2 现有测试一条不改期望)。
2. 旧页 `windowLabel` 改用这份函数切日;**卡面写法不变**(仍是「截止 2026/12/23」,只到日,不加时区字样)。
3. **数同类**:旧页(`src/app/(promo)/promotions/**`)里其它按 UTC 切日 / 本地时区显示的活动时刻,一并列出;同属「活动时间显示」的改成同一份,不属于的写进回报不改。
4. 测试:① 结束时刻 `2026-12-22T17:30:00Z` → 旧页显示「截止 2026/12/23」(UTC 切日会得 12/22,必须红);② 结束时刻 `2026-12-22T15:59:00Z` → 「截止 2026/12/22」(边界另一侧);③ 旧页与 /v2 用的是同一份函数(钉接线:旧页源码不再出现 `endsAt.slice(0, 10)`,且 import 了共用函数);④ `/v2` 原有新加坡切日测试照旧全绿。

**不做 / 遇到即停:**
- 不改旧页布局 / 文案 / 倒计时;不改活动判定;不改 /v2 卡面。
- 发现旧页某处时刻「按租户时区」是有意为之(有注释或决定号)→ 不动,写进回报。

## 3. 交付物

共用纯函数 + 旧页改动 + 测试 + `verify/X15/`(summary + 截图 + 日志)。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新文件落点 → `docs/modules.md` | ✅ | AUTO 块由 `npm run docs:sync` 生成(勿手写计数);若 modules 有手写的 lib 说明段,补一行 |
| 活动展示口径 → 打开玩家活动页 `/promotions` 看一眼 | ✅ | 见 §4 实机 |
| 玩家可见口径 → `knowledge-base-player.md` | 视情况 | 若知识库写了「活动时间按哪个时区」就核一遍 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | 不适用 | 无 schema / 流程 / 部署变更 |

## 4. 完成判据

**档位 B · T1**(两层:lib 纯函数 + 玩家页;不碰钱)。**基线 `# tests` = 9830**(X13 合入后),已知红 17 条;收尾 `not ok` 去编号逐条贴,须与这 17 条相同。

先证明测量工具是对的:新测试在改之前的代码上先跑一次,①③ 必须红、文案点名「旧页按 UTC 切日」一类;② 改前改后都该绿(边界防退化),两个方向都要断。

证伪(字节级备份 → 拆 → 跑 → 恢复 → `cmp`;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`;报错文案要点名被拆项):
- **F1** 共用函数的偏移改成 0 → ① 红,且 /v2 的新加坡切日测试也红(证明两边真用同一份)。

实机:起 `betting_test` 实例(端口 3830–3839),造一条结束时刻落在新加坡 0–8 点的活动,打开旧页 `/promotions` 与 `/v2/offers`,**375px 与桌面 1440px 各一份**截图,两页日期一致;页面报错为空。夹具跑完清掉,回查残留 0。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/lib/<新纯模块>.ts`(动手前读 `src/lib/CLAUDE.md`)· `src/components/v2/pages/offers/offersView.ts`(只把两个函数改为调共用函数)· `src/app/(promo)/promotions/PromotionsClient.tsx` · 新测试文件 `test/promoSgDate.test.ts`(名字你定)· `docs/modules.md`(仅 docs:sync 生成 + 视情况一行)· `docs/knowledge-base-player.md`(视情况)· `docs/CHANGELOG.md` · `docs/campaigns/2026-12-19-new-ui-v2/verify/X15/`
- 只读:全仓
- **不碰**:`src/app/v2/**` · `src/components/v2/**`(`offersView.ts` 除外)· 其它 `src/lib/**` · `prisma/` · `.claude/` · `CLAUDE.md` · `.env*`
- 在途并行:X12(/v2 登录注册,端口 3790–3799)· X17(申请制活动复现,端口 3820–3829)—— 文件不重叠。

## 6. 规矩摘要

- 数据库:实机只用 `betting_test`,夹具带本单前缀、跑完清;**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 不读 `.env` 的值、不打印连接串密码。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T1):读 diff · 复证一份证伪 · 合并树全量重跑 · 看截图。
