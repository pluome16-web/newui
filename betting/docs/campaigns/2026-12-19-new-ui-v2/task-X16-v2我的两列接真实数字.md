# X16 · /v2「我的 · 数据概览」两列接真实数字 + 三列箭头跳旧页(战役外 · C 档 · T2)

> PO 2026-12-21 答 §7 Q11 第 4 题 A(D-712),指挥官写 PRD,PO「按推荐批准」(D-715:1A 旧站 / 后台不加列 · 2A 接受 VIP 礼金两边口径不同 · 3A「彩金优惠」箭头跳 `/bonus`)。**PRD 是本单的唯一规格**:`docs/prd/2026-12-21-v2-me-two-columns.md`(下称 PRD),按它做,不另起口径。派单模式:自动(协议 §8)。基点在 X13 合入(D-717)之后。

## 1. 背景

- /v2「我的」页数据概览六格(返水返佣 / 彩金优惠 × 今日 / 近 3 天 / 近 7 天)从 P4 起一直显示「—」(`src/app/v2/me/page.tsx:58` 注释、`test/v2Me.test.ts` 钉着占位)。
- PRD 已定:只读玩家 `USER` 账户上的账本分录,按分录 `metadata.reason` 归列(PRD §3.1 归列表);同一笔钱不数两次(§3.2);租户作用域三处都写、按租户时区切日,与「实际盈亏」共用同一个窗口函数与同一个 `now`(§3.3);三列箭头:实际盈亏 → `/account` · 返水返佣 → `/rebate` · 彩金优惠 → `/bonus`(§3.4 + PO 3A);不新增接口(D-661)。
- 不碰钱:只读展示,不写账、不改「实际盈亏」口径。但口径错 = 玩家看到错的数、零报错,所以按 C 档走。

## 2. 范围 + 明确不做

**做:**按 PRD §5 改动点逐层落地:
1. 新纯模块(无 IO、无 `server-only`,PRD 建议 `src/lib/playerRewardColumnsSpec.ts`):两列 reason 集合(返水家族**只许** import `REBATE_CREDIT_REASONS`,不手抄)+ 若取行则归桶纯函数。`daily_bonus` 归彩金优惠(PRD 指挥官已定 2)。
2. 新读函数(带 `server-only`,PRD 建议 `src/lib/playerRewardCredits.ts`):三期一次取齐,**一条聚合查询**;不许按期各查一次、不许无上限拉行进内存;没 USER 账户 → 全 0。
3. `src/app/v2/me/page.tsx` 调它(失败该列三格 `null` + `console.error`);`meView.ts` 加类型与显示函数;`MePage.tsx` 两端接新 prop、过 `v2MaskMoney`、三列加 `data-action` 整页跳转;原占位注释与 `test/v2Me.test.ts` 占位断言按 PO 新决定改期望并写「勘误」(勘误与状态标记分行,②ʸ)。
4. 测试按 PRD §4 / §8 全量:归列 R1–R13b + 充值 / 派彩 / 提现退回不变;不数两次;跨租户 + 证伪;时区 +480 / 0 / −300 三种偏移的 23:59:59 / 00:00:00 两侧;跳转常量不等于 `/records`;零 / 失败 / 遮挡 / 刷新 / 负数同色。新 E2E 脚本接进回归聚合器 `scripts/test-rewards.mjs`(`test/regressionCoverage.test.ts` 会查)。
5. **查询代价实测**(PRD §7 处置 A + 指挥官已定 3):在一次性库 `betting_test_x16` 造一个终身 **20 万条**分录的玩家,量读函数单次耗时(取 5 次中位数)。**先证明测量工具是对的**:同一脚本先量一个只有 10 条分录的玩家,报出两数之差并解释;再用 `EXPLAIN (ANALYZE)` 贴出这条查询走了哪个索引。**中位数超过 100 ms → 不加索引、停下来报**(加 `Posting` 索引是 schema 变更,另开单由 PO 定)。

**不做 / 遇到即停:**
- 不改后台资金汇总、不改旧站「我的数据」(PO 1A);不改「实际盈亏」口径(D-712 ⑦);不改 schema、不加索引;不新增玩家接口。
- 发现 PRD §3.1 归列表里某个 reason 在代码里的真实写入方与 PRD 描述不符(例如有负数写入方、或进了别的账户)→ 停下来报,不自行改归列。
- 实现中要动第三层以外(账本写入、发放代码)→ 停。

## 3. 交付物

两个 lib 新文件 + 页面 / 组件改动 + 单测 + E2E 脚本 + 实测报告 + `verify/X16/`(summary 含 PRD §4 逐条勾选结果、证伪、实测数字、截图)。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 业务流程 / 账本副作用 → `docs/flows.md` | 视情况 | 无账本副作用;若 flows 有「我的」页取数一节则补读侧口径 |
| 新文件落点 → `docs/modules.md` | ✅ | AUTO 块 `npm run docs:sync`;`src/lib/` 两个新文件说明一行 |
| 新增功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2「我的」两列由「占位」改「已接真实数字」 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 补「我的」两列各算什么(不写具体数值,遵守其顶部写法约定) |
| `docs/CHANGELOG.md` | ✅ | 一条(含合入清单六条与两套并存三件事,PRD §3.5) |
| 其余各行 | 不适用 | 无 schema / 部署 / 后台页 / 发放规则变更 |

## 4. 完成判据

**档位 C(资金口径、跨 lib / 页面 / 测试三层)· T2**。动手前显式读 `.claude/rules/change-discipline.md`,在 summary 里列「这次验证把什么维度恒定住了」并逐条判(C 档要求)。**基线 `# tests` = 9830**(X13 合入后),已知红 17 条;收尾 `not ok` 去编号逐条贴,须与这 17 条相同。

先证明测量工具是对的:新单测在改之前的代码上先跑一次,归列整表断言必须红(模块不存在);`v2Me` 占位断言改期望前后各跑一次。查询代价见 §2 第 5 条。

证伪(字节级备份 → 拆 → 跑 → 恢复 → `cmp`;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`;报错文案要点名被拆项),PRD §8 三条全做:
- **F1** 拆读函数里的租户条件 → 跨租户那条红;
- **F2** 把 `bonus_convert` 换成读 `BonusGrant.convertedCents` → R9 / 不数两次那条红;
- **F3** 改 `REBATE_CREDIT_REASONS`(加一个假 reason)→ 纯模块整表断言跟着变 / 红(证明不是手抄);若用裸 SQL,再加去掉 `AT TIME ZONE 'UTC'` → 非 UTC 会话边界用例红。

实机:`betting_test` 实例(端口 3840–3849),自建夹具租户造数(含一个当日签到、一笔返水领取),打开 `/v2/me`,**375px 与桌面 1440px 各一份**截图:三期切换、数字不溢出、箭头三处整页到达 `/account` · `/rebate` · `/bonus`;按眼睛后两列遮挡;页面报错为空。人工对账一次:某一期两列数 = 后台「会员账变」按 reason 手工加总。夹具跑完删,回查残留 0。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`,写「基线 + 新增 = 终数」;新 E2E 在 `betting_test` 跑一次末行 `EXIT=`;一次性库 `betting_test_x16` 建库、删库两条命令 + 删后 `select datname from pg_database` 回查。

## 5. 文件触碰面

- 写:`src/lib/playerRewardColumnsSpec.ts` · `src/lib/playerRewardCredits.ts`(名字可定;动手前读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`、`multi-tenant-isolation.md`)· `src/app/v2/me/page.tsx` · `src/components/v2/pages/me/{MePage.tsx,meView.ts}` 及本目录新常量文件 · `test/v2Me.test.ts`(只改占位那几条,写勘误)· 新单测文件 · `scripts/e2e-v2-me-columns.ts`(名字可定)· `scripts/test-rewards.mjs`(只加一行接入)· 一次性实测脚本放 `.tmp-X16/`(不入库)· `docs/{modules.md,product-architecture.md,knowledge-base-player.md,CHANGELOG.md}` · `docs/flows.md`(视情况)· `docs/campaigns/2026-12-19-new-ui-v2/verify/X16/`
- 只读:全仓(含 PRD,**PRD 不许改**)
- **不碰**:账本写入 / 发放 / 结算代码 · `src/lib/adminMemberFunds.ts` · 旧站 `src/app/(member)/**`、`src/app/(promo)/**` · 其它 `src/components/v2/**` · `prisma/` · `.claude/` · `CLAUDE.md` · `.env*`
- 在途并行:X12(/v2 登录注册,3790–3799)· X15(旧优惠页日期,3830–3839)· X17(申请制活动复现,3820–3829)—— 文件不重叠。

## 6. 规矩摘要

- 数据库:E2E 与实机只用 `betting_test`(自建夹具租户,收尾挂在「跑完」上);大量造数只在一次性库 `betting_test_x16`(`pg_dump --schema-only betting_test` 复制结构),跑完必删;**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 不读 `.env` 的值、不打印连接串密码;不跑 `prisma db push` / `generate` / `npm run build`。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。`.tmp-X16/` 先放一个只写 `*` 的 `.gitignore`。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2):读 diff · 复证一份证伪(与执行方不同)· 合并树全量重跑 · 核 PRD §4 勾选 · 看截图与实测数字。
