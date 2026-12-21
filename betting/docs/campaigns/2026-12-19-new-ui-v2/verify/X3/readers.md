# X3 · 数同类:画像(`src/lib/profile*.ts` 与画像引擎)读 `BonusGrant` 的每一处

> 任务卡 `task-X3-画像奖金指标排除现金返现占位行.md` 第 2 节第 1 项(先于改代码)。基于派单提交 `dd0bf03`;行号先写**修前**(`dd0bf03`),本单改过的两处另给修后行号。
> 判据同 X2:占位行 = 周期结算现金档在 `src/lib/promoGrantCore.ts:170-180` 写的那条(`sourceType='cashback'`、`COMPLETED`、`ruleId` 非空、`amountCents = convertedCents = 发放额`)。
> 取法:`grep -rn -iE 'bonusGrant|"BonusGrant"' src/lib/profile*.ts src/lib/eventFeature* src/lib/analyticsArchive.ts`,再对 `profile360.ts` / `profileEngine.ts` / `profileRefresh.ts` / `profileSnapshot.ts` / `profileSummary.ts` / `profileConfig.ts` / `profileMetricDefs.ts` 逐个 `grep -n -iE 'bonus|grant'`。
> 画像引擎的取数**只有一个入口** `profileMetrics.ts`(文件头:「唯一接触业务库的层」),其余文件只消费它算出的值。X2 `verify/X2/readers.md` 已列过的非画像读者不重列。

## 一、读 `BonusGrant` 做计数 / 金额的

| # | 文件:行号(修前 → 修后) | 指标 · 进哪个轴 | 读什么 | 占位行会不会被算进去(修前) | 本单 |
|---|---|---|---|---|---|
| 1 | `src/lib/profileMetrics.ts:116-122` → `:121-128` | `bonusCompletion` 奖金完成率 · 默认进「奖金健康」轴(`profileConfig.ts:170`,权重 40);**同一查询的 `terminal` 还是整条奖金健康轴的小样本门槛**(`:165` → `:172`,终态 < 3 笔 = 数据不足,完成率 / 复充 / 依赖度三个成分一起变「数据不足」)。租户可把它配进「价值」轴 → `User.valueBand`(`profileRefresh.ts:58` 批量物化)→ 活动圈人条件 `player.valueBand`(`segmentSpec.ts:98` / `promoPlayerContext.ts:54`) | 按人 `COUNT(*)` / `FILTER terminal` / `FILTER COMPLETED` | **会**:一行占位 = 一笔「终态、已完成」。抬高完成率,并帮终态笔数越过门槛 | **改**:补别名 `g`,带 `AND ${LOCKED_GRANT_ROWS}` |
| 2 | `src/lib/profileMetrics.ts:123-134` → `:129-141` | `bonusRedeposit` 拿奖后复充 · 默认进「奖金健康」轴(`profileConfig.ts:171`,权重 30);同上可配进价值轴 | 按人数发放满 14 天的奖金笔数(分母)、其后 14 天内有到账充值的笔数(分子) | **会**:发放满 14 天的占位行进分母;其后 14 天有充值时也进分子 | **改**:带 `AND ${LOCKED_GRANT_ROWS}`(已有别名 `g`) |

## 二、画像里**不**读 `BonusGrant`、但同属奖金健康轴的(核过,不改)

| 文件:行号(修前) | 指标 | 读什么 | 占位行 | 本单 |
|---|---|---|---|---|
| `src/lib/profileMetrics.ts:136-145` | `bonusDependency` 奖金依赖度 | 账本 USER 侧到账,`reason ∈ COST_REASONS` | 不读 `BonusGrant`;现金真到手,本就该计 | **不改**(卡:范围外,不许动) |
| `src/lib/profileMetrics.ts:146-148` | 同上的分母 | `DepositOrder` 到账充值 | 不读 `BonusGrant` | 不改 |

## 三、画像其余文件(只消费,不取数)

| 文件 | 与奖金的关系 | 结论 |
|---|---|---|
| `profileMetricDefs.ts:73-75` | 三个奖金指标的元数据与说明文案 | 完成率说明写的是「已到终态的**锁定奖金**中……」,修后口径与它一致;复充说明「收到奖金后」未限定种类,修后只数锁定奖金,不矛盾 —— 文案不改 |
| `profileConfig.ts:167-172` | 默认权重 | 不取数 |
| `profileEngine.ts:203` | 轴的人话说明(「终态奖金不足 3 笔显示数据不足」) | 不取数;修后「终态奖金」不再含占位行,与说明一致 |
| `profile360.ts:53` · `profileRefresh.ts:58` / `:179` | `loadMetricValues` 的调用方(抽屉实时 / 每日物化价值档 / 分布预览) | 行为随第 1、2 项变;见回报第 ② 段 ⑥ |
| `profileSnapshot.ts` · `profileSummary.ts` | 存 / 读快照、AI 摘要 | 不读 `BonusGrant`;已存快照不回算(卡:不补存量) |
| `eventFeature*.ts` · `analyticsArchive.ts:59` | 埋点特征 / 归档表清单 | 不读 `BonusGrant` 的行(后者只是注释里的表名) |

## 四、结论

- 画像侧读 `BonusGrant` 的只有第 1、2 两处,都会把占位行算进去,本单都接上共享行判定 `LOCKED_GRANT_ROWS`(`src/lib/promoGrantSql.ts:64`,与 X2 报表同一份;本单未改它)。
- **没有发现画像之外、会直接决定发钱、又把占位行算进去的新读者**:X2 表里的发钱判定类读者(第 6、7、8、13、14、16、17 项)已逐条核过,本单不重列;画像这条线影响发钱只经「价值轴 → 价值档 → 圈人条件」这一条间接路径,即本单修的那条。
