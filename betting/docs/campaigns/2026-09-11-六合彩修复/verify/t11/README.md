# T11 验证包 · 有效注谓词一份

> 分支 `t11-lottery-valid-bet`(从 master `c11d99c0` 起)。行号按 master。

## 1. 修前 / 修后(betting_test,同一批数据)

脚本 `scripts/measure.ts`:临时租户里给玩家造「未中 $10(已结算)· 待开奖 $10 · 和局 $10 · 撤单 $100 · 作废 $100 · 冲正 $100(原中奖,行上留着派彩 $485)」+ 三方 BET $50。跑完两条出口都删租户(复查残留 0)。

| 统计 | 修前(`raw/measure-before.txt`) | 修后(`raw/measure-after.txt`) | 应得 |
|---|---|---|---|
| 我的数据 · 今日盈亏 | **+$115.00**(把被冲正的那笔 $485 派彩算成赢) | −$70.00 | 六合彩 30 投 / 10 回 = −20,三方 −50 |
| 我的数据 · 注单数 | 7 | 4 | 3 注六合彩 + 1 注三方 |
| 后台首页输赢榜 · 主玩品类 | **六合彩**(330 > 50) | 三方厅(30 < 50) | 三方厅 |
| 玩家画像 · 主玩 Top3 | **六合彩 $330** 排第一 | mock·slot1 $50 · 六合彩 $30 | 同修后 |
| 风控「过账套现」(只报不修) | 充 $100 → 下注 $100 → 撤单:**不报** · 对照(不下注):报 | 同左,未改 | 撤单的注不该算投注 |

## 1b. 实机(修后构建 `.next-verify`,betting_test,端口 3111,test1 租户)

夹具 `scripts/ui-seed.ts`:玩家 t11-ui「中奖 $10(派彩 $485)· 待开奖 $10 · 和局 $10 · 撤单 $100 · 作废 $100 · 冲正 $100(派彩 $485)」+ 三方 BET $50;看完 `--clean`(`raw/ui-clean.txt`)。

| 页面 | 看到的 | 应得(修后) | 修前同一批数据会是 |
|---|---|---|---|
| 玩家 `/account` · 375 | 我的数据 · 今日:实际盈亏 **+$415.00** · 注单数 **4** | +$415.00 · 4 | +$600.00 · 7 |
| 玩家 `/account` · 桌面 | 同上 | 同上 | 同上 |
| 后台 `/admin` 今日输赢榜 | `t1***ui · 三方厅 · 未分档 · +$425.00` | 主玩品类「三方厅」 | 「六合彩」 |

三页控制台 error 均为 0(生产构建,只看得见结构类问题)。
顺带看见:同页「今日活跃玩家 1 · **7 笔**」—— 那是 `windowCounts`(§3 🟡 那一行)仍把撤单 / 作废数进注单数,本单不改。
「修前」一列是服务层测量的结论(§1),没有另建一份 master 构建去截图。

## 2. 守卫与证伪

- `test/lotteryValidBet.test.ts`:① 六个状态逐值 ② schema 枚举全集必须被全集表显式分到两边(另有 `satisfies Record<LotteryBetStatus, boolean>`,漏登记直接编译不过)③ 三处接线**逐处**一条。
- 接线前跑:三处各红一条(`raw/guard-before-wiring.txt`);接线后 41/41 绿(`raw/guard-after-wiring.txt`,连同 tenantDashboard / memberCenter 两个既有守卫文件)。
- 证伪(`raw/falsify.txt`,每次新 `cp` 备份、`cp` 恢复、`cmp` 一致):拆 playerStats / buildTop / preferenceTop3 的谓词 → 各红且点名文件与函数;全集表漏 DRAWN → 单测红 2 条 + tsc 红;作废改成计入 → 单测红 3 条。

## 2b. 三绿与回归

- `npm test`:开工基线 5096/5096 `EXIT=0`;修后 5108/5108 `EXIT=0`(+12 = 本单新守卫)
- `npx tsc --noEmit` `EXIT=0` · `npm run docs:check` `EXIT=0`(`docs:sync` 把新文件登进 `docs/modules.md` 的 AUTO 块)
- `SKIP_HTTP=1 npm run test:rewards`:✅ 全量回归通过(1627s)`EXIT=0`
- `next build` 会往 `tsconfig.json` 追加 `.next-verify/types`,构建后已用构建前的字节备份还原(`git diff` 为空),未提交

## 3. 数同类

派单口径 `grep -rnE 'lotteryBet\.(aggregate|groupBy|count)|FROM "LotteryBet"' src` 实数 **38 行**(另有 `findMany/findFirst` 18 行,凡是拿来做统计的也一并判了)。

| 文件:行 | 统计的是什么 | 该不该排除撤单 / 作废 | 现状 | 判定 |
|---|---|---|---|---|
| `playerStats.ts:52` | 我的数据:注单数、盈亏 | 该 | 未排除 | **本单已修** |
| `tenantDashboard.ts:332` | 输赢榜「主玩品类」 | 该 | 未排除 | **本单已修** |
| `profile360.ts:114` | 画像主玩 Top3 | 该 | 未排除 | **本单已修** |
| `risk.ts:560` | **提现风控「过账套现」**:近 72h 充值后的投注量,低于充值 30% 就把提现转人工审核 | 该 | **未排除** | 🔴 **资金闸,停下上报**:下注 → 撤单能把投注量刷够,提现绕过人工审核。已复现(见 §1 末行) |
| `risk.ts:459` | 1 分钟下注频次(按投注动作 groupId 计) | 不必:撤单前那一下也是一次下注动作 | 未排除 | 有意为之(多算只会多报频次告警,不放钱) |
| `risk.ts:765` | 对冲押注检测(关联账户同期押对立面) | 该(撤了的注不形成对赌) | 未排除 | 🟡 只会误报 HIGH 告警、不放钱;只报 |
| `tenantDashboard.ts:131` | 首页今日「注单数」与活跃人数 | 注单数该、活跃人数不必 | 未排除 | 🟡 注单数含撤单 / 作废,只报(派单限定只动 buildTop) |
| `app/admin/page.tsx:32` · `app/platform/page.tsx:22` | 首页兜底视图 / 平台首页「局数」 | 该 | 未排除 | 🟡 只报(总局数含撤单 / 作废) |
| `promoWithdrawalHolds.ts:151` | 活动出款条件打码 | 该 | 已排除(WON/LOST + settledAt) | ✅ |
| `promoSubscribers.ts:164` | 推广返佣(lottery.settled) | 该 | 已排除(WON/LOST) | ✅ |
| `promoSubscribers.ts:291` | 实时返水 | 该 | 已排除(WON/LOST) | ✅ |
| `promoExecutor.ts:457` | 营销进度(bet.settled) | 该 | 已排除(WON/LOST/DRAWN,和局按中性) | ✅ |
| `rebateAccrual.ts:306` | 返水日结第三源 | 该 | 已排除(WON/LOST) | ✅ |
| `vipRewards.ts:226` | VIP 周期经验 | 该 | 已排除(WON/LOST) | ✅ |
| `cashback.ts:55` | 净亏(亏损返现、输赢榜排名) | 该 | 已排除(WON/LOST) | ✅ |
| `adminReports.ts:36` | 报表 GGR / 注数 | 该 | 已排除(WON/LOST) | ✅ |
| `lotteryReports.ts:43` | 本期敞口 | 该 | 已排除(手写 notIn) | ✅(手写副本,见 §4) |
| `lotteryReports.ts:116` · `:251` | 撤单笔数 / 金额 | 专门统计撤单 | 只取 CANCELED | ✅ 有意 |
| `lotteryReports.ts:119` · `:250` | 期次参与人数 / 注额 | 该 | 已排除(WON/LOST/DRAWN) | ✅ |
| `lotteryReports.ts:160` · `:184` · `:205` | 玩法 RTP / 热号 / 玩家排行 | 该 | 已排除(WON/LOST) | ✅ |
| `lottery.ts:383` | 单选项上限已接注额 | 该 | 已排除(手写 notIn) | ✅(手写副本) |
| `lottery.ts:710` | 期次结算回写注数 / 注额 | 该 | 已排除(循环里跳过) | ✅(手写副本) |
| `app/api/admin/lottery/route.ts:32` | 期次列表实时注数 / 注额 | 该 | 已排除(循环里跳过) | ✅(手写副本) |
| `lottery.ts:743` · `:758` | 结算后返水 / 返佣 / 大奖汇总 | 该 | 已排除(WON/LOST、DRAWN) | ✅ |
| `lottery.ts:227` | 多余在售期有没有注(决定能否降级) | 不涉钱 | 未排除 | 有意:只影响一期全是撤单的多余期能否自动降级 |
| `lottery.ts:433` · `:478` · `:583` · `:957` · `:1031` | 撤单锁行 / 预览 / 分批结算 / 作废 / 冲正取注 | 非统计,按状态取行 | — | ✅ |
| `tenantDashboard.ts:259` · `:451` | 今日大奖(WON)· 彩票在售(PENDING) | — | 按状态取 | ✅(派单明确不动 PENDING 那处) |
| `platformReports.ts:351` · `:620` | 特码热度(WON/LOST)· 未结算敞口(PENDING) | — | 按状态取 | ✅ |
| `platformReports.ts:81` · `:424` · `:431` · `:479` · `:738` | 活跃人数 / 留存 / 成长曲线 | 不必 | 未排除 | 有意:只看「来没来过」 |
| `tenantReports.ts:208` · `:453` | 最近下注时间 / 注册留存 | 不必 | 未排除 | 有意:同上 |
| `profileMetrics.ts:64` | 画像最近活跃 / 活跃天数 | 不必 | 未排除 | 有意:同上 |
| `recentGames.ts:47` | 玩家「最近玩过」 | 不必 | 未排除 | 有意:进过那个游戏就算 |
| `scheduler.ts:771` · `:776` | 注单保留期清理 / 卡住的待开奖计数 | 非统计 | — | ✅ |
| `walletRoundNo.ts:201` · `supportDataApi.ts:597` · `api/lottery/bets` · `api/admin/lottery/bets` | 查注单号 / 注单列表 | 非统计(列表按状态展示) | — | ✅ |

**需要裸 SQL 片段吗**:不需要。裸 SQL 里读 `LotteryBet` 的只有活跃 / 留存(有意不排除)和按状态取的几处,没有该用谓词的,所以没有造 SQL 版本。

## 4. 「两套并存」

谓词现在有一份(`src/lib/lotteryValidBet.ts`),但仓库里还有 **4 份手写的同一口径**(`lottery.ts:385` / `lottery.ts:715` / `lotteryReports.ts:44` / `api/admin/lottery/route.ts:40`)。
- 共用口径:「不算撤单与作废」只该有 `LOTTERY_BET_COUNTED` 这一份;
- 刻意不同:无 —— 那 4 处是历史手写,不是有意分叉;返水 / 打码 / 经验 / 出款条件走的是**结算口径**(WON/LOST + settledAt),与本谓词语义不同,**不许**收敛进来;
- 收敛条件:`lottery.ts` 本单明确不碰,另开一单把 4 处换成 `validLotteryBetWhere()` / `isValidLotteryBet()`。
