# X16 · /v2「我的」两列接真实数字 + 三列箭头跳旧页 —— 验收摘要

C 档 · T2 · 基点 `4dc8fc8` · 分支 `cmdr/X16` · 规格 `docs/prd/2026-12-21-v2-me-two-columns.md`(未改)。
原始日志是本目录下的 `*.log`(被 git 忽略,留在 worktree 供核验);这里只放摘要。

## 1. 结果

- 「返水返佣」「彩金优惠」两列按今日 / 近 3 天 / 近 7 天显示进了钱包的钱。归列只有一份:`src/lib/playerRewardColumnsSpec.ts`,返水家族 import `REBATE_CREDIT_REASONS`。读数靠 `src/lib/playerRewardCredits.ts`:一条 SQL,三处租户条件,时间边界加 `AT TIME ZONE 'UTC'`。
- 三列箭头整页跳 `/account` · `/rebate` · `/bonus`(地址常量在 `src/components/v2/pages/me/meLegacyLinks.ts`)。
- 取数失败时两列六格显示「—」,并打 `console.error`。眼睛按下时两列也遮住。

## 2. PRD §4 逐条

| 条目 | 结果 | 物证 |
|---|---|---|
| R1 / R1′ / R2(+R17 不加)/ R8 现金与锁定 / R13a | ✅ | `final-e2e-v2-me-columns.log` ①组 |
| R3 事件现金(`runExecutorForEvent`) | ✅ | 同上 |
| R4 进度 / 挑战现金 | ✅ **偏离**:没走进度执行器,直接调原语 `creditCash`(reason `promo_cash`)。进度达标的现金走的是同一个原语、同一个 reason | 同上 |
| R5 手动发放:现金档 +、锁定档不变 | ✅ | 同上 |
| R6 签到 / R7 VIP 免打码 +、需打码不变 | ✅ | 同上 |
| R9 亏损返现只算一次(占位 `BonusGrant` 不重算) | ✅ **偏离**:两期都调 `grantSweepAward`,定时结算和审批后发放最终都落这个函数,没有分两个上层入口各跑一条 | 同上 |
| R10 打满转可用 + 封顶额;过期 / 撤销两列不变 | ✅ | 同上 |
| R11 管理员加钱 / R12 三方促销派奖(实际盈亏照旧 +16)/ R13b `daily_bonus` | ✅ | 同上 |
| 充值 / 派彩 / 提现退回两列不变 | ✅ 这一组放在 B 租户跑:A 租户的事件规则在充值时会触发 | 同上 |
| 不数两次:单测整表 deepEqual、两列不相交、返水取自常量;E2E 先计提后领取一次;锁定奖金只在转可用那一刻加一次 | ✅ | `final-unit-new.log` · E2E ①② |
| 跨租户(同用户名;换租户读为 0)+ 证伪 F1 | ✅ | E2E ③ · `falsify-F1-tenant.log` |
| 时区 +480 / 0 / −300,本地 23:59:59 与 00:00:00 两侧;UTC 会话和 Asia/Kuala_Lumpur 会话各跑一遍 + 证伪 F3b | ✅ | E2E ④ · `falsify-F3b-at-time-zone.log` |
| 三列同一时刻取窗 | ✅ 单测钉 `windows` 只算一次、`new Date()` 只出现一次 | `final-unit-new.log` |
| 跳转:两宽各点三列,整页到达 | ✅ 实机:主框架发出 document 导航;跳前挂在 window 上的记号跳后消失 | `live-me.log` |
| 跳转常量 ≠ `/records` | ✅ | `final-unit-new.log` |
| 零显示 `$0.00`;失败显示「—」+ 服务端日志 | ✅ 单测(渲染失败常量 + 源码钉 catch 分支) | `final-unit-new.log` |
| 眼睛遮两列 | ✅ 单测 + 实机两宽 | `live-me.log` · `live-*-me-masked.png` |
| 刷新后两列拿到新数 | ⚠️ 只有单测钉「沿用 `router.refresh()` 重跑服务端」。实机没做「签到后点刷新」 | `final-unit-new.log` |
| 实际盈亏负数同色 | ✅ 单测 | `final-unit-new.log` |
| 实机 375 / 1440 截图、三期切换、不溢出 | ✅。「与设计稿并排看一眼」没做 | `live-375-me.png` · `live-1440-me.png` |
| 人工对账 | ✅ 见 §4 | `live-me.log` |
| 查询代价 | ✅ 见 §5 | `bench-query-cost.log` |

## 3. 证伪

每次都先 `cp -p` 备份成 `.tmp-X16/*.bak.log`,再改坏、跑、`cp -p` 恢复、`cmp`。恢复命令里不含 git。

| 编号 | 改坏什么 | 红在哪(报错原文节选) | 日志 |
|---|---|---|---|
| F1 | 拆掉读函数三处租户条件 | 「跨租户:拿 B 租户去读 A 租户玩家:返水返佣 · 今日 应为 0,实际 2500」 | `falsify-F1-tenant.log` |
| F2 | `bonus_convert` 改成读 `BonusGrant.convertedCents` | 「R9 亏损返现(若算了两次会是 54):彩金优惠 · 今日 应为 2700,实际 5400」 | `falsify-F2-bonus-convert.log` |
| F3 | `REBATE_CREDIT_REASONS` 加假 reason `x16_fake_rebate` | 单测「归列整表」红,diff 里点名 `x16_fake_rebate: 'rebates'` | `falsify-F3-rebate-reasons.log` |
| F3b | 去掉 `AT TIME ZONE 'UTC'` | 「时区日界(会话 Asia/Kuala_Lumpur,租户偏移 480):本地 23:59:59 / 00:00:00 两侧归错了期」 | `falsify-F3b-at-time-zone.log` |

②⁶:这几条断言能区分对错,依据是改坏前同一组夹具是绿的(`final-e2e-v2-me-columns.log`),而且红的那一格数值正好等于被拆项多算的量:F1 是别家的 2500,F2 是多算一次的 2700。

另外两条记录:
- 先写测试后写模块。模块不存在时,新单测整文件红,报错是 `Cannot find module '../src/lib/playerRewardColumnsSpec'`(`pre-module-red.log`)。
- 占位期望改之前跑 `v2Me` + `v2MeColumns`:45 条里 1 条红,就是「数据概览接线」那条(`v2Me-before-expect-change.log`)。改之后 45 / 45 绿(`v2Me-after-expect-change.log`)。

## 4. 实机

环境:`next dev -p 3840` · betting_test · 夹具 `x16lv-` · 域名 `x16lv.localhost`。

造数(`.tmp-X16/seed.ts`,不入库):
- 走真入口:当天一笔返水领取 $25、一笔签到 $3。
- 回拨时间的两笔:2 天前推广佣金到账 $4,5 天前 VIP 礼金 $6。

| 周期 | 返水返佣 | 彩金优惠 | 375 / 1440 |
|---|---|---|---|
| 今日 | $25.00 | $3.00 | 一致 |
| 近 3 天 | $29.00 | $3.00 | 一致 |
| 近 7 天 | $29.00 | $9.00 | 一致 |

**对账**:后台「会员账变」页的 4 行(`live-me.log` 末段,截图 `live-1440-admin-member-ledger.png`)按 reason 手加:
- 返水返佣 = 返水领取 25 + 推广佣金到账 4 = 29
- 彩金优惠 = 签到奖励 3 + VIP 礼金 6 = 9

两项都与 /v2 近 7 天一致。今日和近 3 天按账变时间(租户时区 12-22 / 12-20 / 12-17)分段后也一致。

**其他检查**:
- 横向溢出 0 px。
- 眼睛按下后三格全是 `••••••`。
- 三个箭头在两种宽度下都整页落地 `/account` · `/rebate` · `/bonus`。
- 页面报错为 `[]`。

**收尾**(`live-teardown.log`):
- 进程组已停,3840 不再监听。
- `tsconfig.json` 已用备份恢复,`cmp` 一致,git diff 为空;`.next-x16` 已删。
- 补种 down 之后夹具 down,再按租户 id `check`,残留全 0。
- 删 token 文件前,用原值扫了 45 个文件,0 处命中。

**截图**:两张 1440 截图原图超过 300 KiB 文档上限,已在本机量化成 256 色 PNG(约 75 KiB),内容不变。

## 5. 查询代价(`bench-query-cost.log`,一次性库 `betting_test_x16`)

| 玩家 | 5 次耗时(ms) | 中位数(ms) |
|---|---|---|
| 终身 USER 分录 200 000 条(Posting 全表 400 020 行) | 47.69 / 45.37 / 97.34 / 47.87 / 48.94 | **47.87** |
| 10 条 | 1.71 / 1.60 / 1.89 / 1.89 / 3.85 | 1.89 |

- 两者中位数相差 45.98 ms,低于 100 ms 阈值,所以没有加索引。
- `EXPLAIN (ANALYZE, BUFFERS)`:规划器对 `Posting` 和 `JournalEntry` 都走并行顺序扫描,没有用上 `Posting(accountId)` 单列索引。原因是这个玩家占了全表一半的行,按账户筛选不够选择性,而且时间窗没有复合索引。执行时间 45.718 ms。
- 生产上普通玩家在 Posting 里的占比远低于这个比例,走 accountId 索引会更快。上面是最坏形状的上界。
- PRD §4.5 的可选索引 `Posting(accountId, createdAt)` 这次按卡不做,交指挥官定。

**建库与删库**(命令原文见 `x16db-create.txt`、`x16db-drop.log`):
- 建库:`CREATE DATABASE betting_test_x16`,再 `pg_dump --schema-only betting_test | psql betting_test_x16`,得到 124 张表。
- 删库:`DROP DATABASE betting_test_x16`。
- 删后回查 `select datname from pg_database where datname like 'betting%'`,只剩 `betting`、`betting_test`。

## 6. 这次验证把什么维度恒定住了

| 维度 | 恒定成了什么 | 判断 |
|---|---|---|
| 数据库会话时区 | E2E 两遍都跑(UTC + Asia/Kuala_Lumpur) | 已放开,不是盲点 |
| 租户时区 | +480 / 0 / −300 三种 | 已放开 |
| 此刻 | 实机与 E2E 都用真实当前时刻,没覆盖跨月或夏令时 | 租户偏移是固定分钟数、没有夏令时,风险低 |
| 币种 | 只有 USD(`ACCOUNT_CURRENCY`) | 产品当前单币种,同口径 |
| 写入方 | 大部分走真入口;R4 / R8 / R12 / R13 用原语或直造行 | 见 §2 偏离;reason 与账户方向和真入口一致 |
| 分录量 | 实机只有个位数行;代价只在一次性库量过 20 万行 | 已单独量 |
| 负数分录 | 没造这些 reason 的负数分录(PRD §3.2:今天没有写入方) | 带符号合计;将来出现冲正会被抵掉,符合 PRD |
| 浏览器 | 只用 Chromium(playwright) | 两宽断言都过 |

## 7. 三绿

- `npm run typecheck`:EXIT=0(`final-typecheck.log`)。
- `npm test`:`# tests 9874` = 基线 9830 + 新增 44。新增的 44 条是 `test/playerRewardColumns.test.ts` 18 条加 `test/v2MeColumns.test.ts` 26 条。`test/v2Me.test.ts` 改了一条的期望,条数不变。
  - 结果:`# fail 2` + `# todo 15`,共 17 条。去掉编号后与已知 17 条相同:15 条 `# TODO PO 2026-09-24`,2 条「反方向」。
  - 来源:`final-test.log`(末行 `EXIT=1` 就是这 2 条已知 fail)和 `final-test-notok.log`。
- `npm run docs:check`:通过(`final-docs-check.log`)。
- E2E `scripts/e2e-v2-me-columns.ts`:21 组断言全过,残留 0(`final-e2e-v2-me-columns.log`)。
