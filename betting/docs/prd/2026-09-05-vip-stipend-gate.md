# PRD · VIP 周/月礼金:改名、租户开关、双门槛(经验值 ∨ 充值)+ 日返上限说明

> 来源:PO 2026-09-05 提的三条调整。第 1 条是小修,第 2、3 条改**发钱规则**,按 CLAUDE.md 走 PRD。
> **状态:2026-09-05 PO 批准,定稿冻结。** 不当状态追踪器 —— 进度看 `docs/CHANGELOG.md` / `docs/product-architecture.md`;开发单 `docs/campaigns/2026-09-04-增长与忠诚修复/task-16-VIP礼金双门槛.md`。

## 元信息
- 编号/日期:2026-09-05
- 提出人 / 负责人:PO / 指挥官起草,执行会话实现
- 关联模块:增长与忠诚(VIP)、租户后台、AI 客服知识库

---

## 0. 关联与复用(防"另起一套")

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `vipRewards.settleStipend` 的门槛判定(`rawTurnoverByUser` ≥ `activeOf(tier)`) | **替换** | 单门槛(有效打码)→ 双门槛(经验值 ∨ 充值),**结算日 / 水位 / 幂等键 / 逐人 catch 计数一律不动** |
| `rawTurnoverByUser` 的三源 + 减回滚口径 | **复用形状** | 「本周期经验值」按同一批下注行重算,乘每个游戏的经验比例(`xpForBet`);游戏→比例的解析照 `settleDailyRebateForDate` 那个 per-game 缓存写 |
| `DepositOrder.creditedUsdCents` + `creditedAt` + `status=CREDITED` | **直接用** | 充值口径不用换汇 —— 到账 USD 分已落在订单上(`prisma/schema.prisma`,取证见 §3.3) |
| `referralEnabled` / `checkinEnabled` 的开关形状(`typeof v === 'boolean' ? v : true`) | **照抄** | 周/月礼金开关默认开、未配 = 开、存量零回填 |
| `admin/tenant` PUT 的 zod 档位声明(`route.ts:204-220`) | **必须同步** | 新字段不声明会被静默剥掉(2026-08-06 实撞两道提现闸) |
| 后台 360 抽屉「奖励」块(T08/T14)与玩家 VIP 页 | **同源展示** | 都调 `vipCenterView`,门槛字段一换两边同时变;**不许各写一遍** |

---

## 1. 背景与问题

1. **日返上限「配 0 = 不限」已实现但没人知道** —— `src/lib/rebate.ts:32` `if (capCents <= 0n) return newRebate;`;后台档位表那一列**没有任何说明文字**(`VipForm.tsx` 只在打码倍数那有一句)。运营不知道 0 的含义,只能猜。
2. **「俸禄」这个词与 VIP 其余礼金不统一**(升级礼金 / 生日礼金 / 周俸禄 / 月俸禄),且 PO 想让租户能整体开关这两档。当前**没有开关** —— 只能把每档金额改成 0。
3. **周/月俸禄的门槛只有一条(有效打码)**,PO 要改成**双门槛,满足任一即发**:本周期经验值 ≥ X,或本周期到账充值 ≥ Y。

PO 已裁的四条(2026-09-05):叫**周礼金 / 月礼金**(不叫奖金,避免与「奖金中心」的锁定奖金撞名)· 门槛 **0 = 这条不启用**(不是不限)· 存量「活跃门槛」**作废,新字段用默认值** · 充值按**到账时间**归期。

## 2. 目标与非目标

**目标**
- 运营在档位表里看得到「日返上限 0 = 不限」这句话。
- 「俸禄」全站改叫「礼金」;租户可分别开关周礼金、月礼金。
- 周/月礼金按新双门槛发:经验值达标 **或** 充值达标,任一满足即发;两条都配 0 = 该档不发。

**非目标**
- 不改结算日、水位、幂等、逐人失败计数、补发巡检(T05 刚落地)。
- 不给玩家加「差多少才能领」的提示 —— 现状是未达不通知,**维持**(要改是另一个产品决定)。
- 不动升级礼金、生日礼金。
- 不做存量门槛数值迁移(PO 已定作废)。

## 3. 功能与规则

### 3.1 日返上限说明文字(第 1 条)

`VipForm.tsx` 档位表下方加一句(照现有 `<Paragraph type="secondary">` 那句的形状):
> 日返上限:一个玩家一天内所有分组合计最多计提多少返水;**配 0 = 不限**。

⚠️ **同一张表里 0 会有两种含义**(日返上限 0=不限,新门槛 0=不启用),**必须两列都写清**,见 3.3。

### 3.2 改名 + 租户开关(第 2 条)

**改名**:所有玩家/运营可见文案里「周俸禄 / 月俸禄 / 俸禄」→「周礼金 / 月礼金 / 礼金」。**内部标识符(`WEEKLY` / `MONTHLY` / `weeklyCents` / `stipend*`)不改** —— 改标识符是重构不是需求,且幂等键 `periodKey` 与已发放记录相关。已发出的历史站内信不动。
取证(要动的落点):`grep -rl "俸禄" src docs/knowledge-base-player.md test` → 26 个文件。**其中 `src/lib` 的 16 个里只有 4 个是运行时文案,其余是注释**(注释顺手改,不作验收项):

| 运行时文案(运营/玩家看得见) | 位置 | 取证 |
|---|---|---|
| 站内信标题 | `vipRewards.ts:23` `LABEL` | `WEEKLY: '周俸禄', MONTHLY: '月俸禄'` |
| **服务状况页黄灯说明** | `cronDegraded.ts:281-282` | `stipendDegraded(s, '周俸禄')` |
| **调度器任务显示名** | `scheduler.ts:259 / 266` | `name: 'VIP 周俸禄发放'` |
| **租户报表标签** | `tenantReports.ts:476` `VIP_REWARD_LABEL` | 与 `vipRewards.ts:23` 是**两份一样的表** —— 顺手收成一处,否则改名必漂一边 |
| 玩家 VIP 页 | `(member)/vip/VipCenter.tsx:44,102,125,126,217` · `page.tsx:15` | 其中 `:217` 那句「需上周期有效打码达门槛」要改成双门槛说法 |
| **360 抽屉** | `admin/users/Profile360Drawer.tsx:261`(`activeGate` 类型)· `:385-386`(渲染句) | 类型块会随字段删除**编译红**(好事);渲染句要手改 |
| 后台档位表 | `admin/vip/VipForm.tsx:122-124` | — |

**开关**:`Tenant.config.vip.weeklyEnabled` / `monthlyEnabled`,布尔,**未配 = 开**(照 `referralEnabled` 的 `typeof v === 'boolean' ? v : true`)。放在 VIP 配置页顶部、与结算日并列。
- 关闭 → `settleStipend` 该档直接返回 `{granted:0}`,**不发不通知**;
- **关闭期间的周期不补发**(D-3),机制写准:**结算日命中 → 开关关着 → 先 `upsert` 水位 = 今天 → 再 `return {granted:0}`**。取证:水位现在写在 `vipRewards.ts:230`(循环之后);非结算日的早返(`:176/:179`)**不推进水位,照旧**。写反(先 return 后写水位)的形态是开回来一次性补发,而两边代码单看都对;
- 计提侧无存量问题:礼金是即时入账,没有「已计提未领」。

### 3.3 双门槛(第 3 条)

每档新增两个字段,替换 `weeklyActiveCents` / `monthlyActiveCents`:

| 新字段 | 含义 | 单位 |
|---|---|---|
| `weeklyXpThresholdCents` / `monthlyXpThresholdCents` | 本周期新获得的经验值 ≥ 此值 | 与 `xpThresholdCents` 同单位(经验值 = 下注分 × 游戏经验比例) |
| `weeklyDepositCents` / `monthlyDepositCents` | 本周期到账充值 ≥ 此值 | USD 分 |

**判定**:`xpOk = xpThreshold > 0 && periodXp ≥ xpThreshold`;`depOk = depThreshold > 0 && periodDeposit ≥ depThreshold`;**`xpOk || depOk` 才发**。两条都是 0 → 恒不发(等价于「该档无礼金」,与金额配 0 同效)。

**经验值口径**:本周期 `[periodStart, settleDay)` 内三源下注行(自研局 / 三方 BET / 六合彩 WON|LOST,**减回滚**,与 `rawTurnoverByUser` 完全同源),逐游戏乘 `xpForBet` 的比例。取证:`src/lib/vipXp.ts:24` `vipXpDelta(tenant, gameCode, betCents, keys)` → `xpForBet(...)`。**不读 `User.vipXp`**(那是终身累计,减不出周期)。
- **重算 = 实际入账**:`addVipXpInTx`(`vipXp.ts:32-35`)是裸 `increment`,**无封顶无取整**,所以按下注行重算出来的周期经验与当时真加进去的逐位相同;
- **默认比例 100%**(`gamePlane.ts:52` null → 10000),即没配经验比例的租户 **经验 = 打码,D-1 沿用旧数是完全等价的**;只有配了 <100% 比例的游戏才会「略严」。

**充值口径**:`DepositOrder` where `tenantId` ∧ `userId` ∧ `status='CREDITED'` ∧ `creditedAt ∈ [periodStart, settleDay)`,sum `creditedUsdCents`。
- **人工调额不算充值**:`manualCredit.ts:104` 只对充值单做去重查询,**不建充值单**;运营给玩家手工加钱不会顶这条门槛。这是正确的默认(否则运营一笔调额就能让玩家领礼金),**明写在此**;
- **后来被冲正的充值不追礼金**:`REVERSED` 只改状态、`creditedUsdCents` 不清零(`deposits.ts:910`),所以判定时必须按 `status` 排除;但若礼金**已经按它发了**、充值之后才被冲正 → **不追回**(礼金即时入账、无待领态)。判定「不满足 · 接受」,进 §7。取证:`awk '/^model DepositOrder /,/^}/' prisma/schema.prisma` → `creditedUsdCents BigInt @default(0) // actual USD credited` · `creditedAt DateTime?`;状态枚举含 `CREDITED` / `REVERSED`。**`REVERSED` 的不算**(已被退回)。加密与法币都算(同一张表)。

**旧字段**:`weeklyActiveCents` / `monthlyActiveCents` 从类型、zod、表单、读取处**全部删除**;存量 `Tenant.config` 里残留的键**不读不删**(jsonb 里多一个死键无害;删要写迁移,PO 定不做)。

### 3.4 后台档位表

列变化:`周俸禄→周礼金` · `月俸禄→月礼金` · `周活跃门槛` → **两列**「周经验门槛」「周充值门槛」· 月同 · `日返上限` 加说明。**每个门槛列表头带 tooltip「0 = 不启用」,日返上限列带「0 = 不限」** —— 同表两种 0,不写清必出事。**经验门槛列还要与「XP门槛」列区分**:前者是**本周期新得的**经验,后者是**终身累计**、用来升级;同单位不同含义,tooltip 各写一句。列宽照 `adminColumnWidths.ts` 档位,`scroll.x` = 列宽之和(admin-design 那条)。

### 3.5 待定项 —— **已由 PO 于 2026-09-05 全部裁定**

| 编号 | 问题 | 选项 | **PO 裁定(2026-09-05)** |
|---|---|---|---|
| **D-1** | 新经验门槛的**默认档位表**数值 | (a) 沿用旧「活跃门槛」的默认数(黄金周 $200 / 铂金 $500 …)作为经验门槛默认值;(b) 全部 0(默认不启用,租户自己配) | **(a)** —— 沿用旧活跃门槛的默认数当经验门槛。已知代价:比原来略严,CHANGELOG 明写 |
| **D-2** | 新充值门槛的**默认值** | (a) 全部 0(默认只看经验值);(b) 取一个数(如周 $100 / 月 $400) | **(a)** —— 全部 0,默认只看经验;租户按需打开充值这条 |
| **D-3** | 租户**关闭期间**的周期,重新开启后补不补 | (a) 不补(关闭时水位照常推进);(b) 补(水位不动,开回来一次性发) | **(a)** —— 不补;关闭时水位照常推进,开回来从下一个周期算 |
| **D-4** | 经验值门槛是否也**要求 VIP 开着** | 现状 `vipXpDelta` 在 `!vipEnabled` 时返回 0 → VIP 关着经验门槛恒不满足 | **维持** —— VIP 关着不发 VIP 礼金;`settleStipend` 先查 `vipEnabled`,关着走不到门槛判定 |

## 4. 验收标准

- [ ] **说明文字**:后台档位表能看到「日返上限 0 = 不限」与每个门槛列的「0 = 不启用」。
- [ ] **改名**:玩家 VIP 页、站内信标题、后台表单、360 抽屉、**服务状况页黄灯说明、调度器任务名、租户报表标签**、知识库**全部**不再出现「俸禄」;`grep -rn "俸禄" src docs/knowledge-base-player.md` 只剩注释/勘误留痕(注释行另计)。
- [ ] **两份标签表收成一处**:`vipRewards.ts:23` 与 `tenantReports.ts:476` 不再各自维护一份 `LABEL`。
- [ ] **档位字段 ↔ zod 守卫**:往 `VipTier` 加一个键、不加进 PUT zod → **守卫红**(证伪)。现有 `test/loginAlert.test.ts` **不覆盖档位对象**(取证:grep vip/tiers 零命中),而 2026-08-06 那类「保存了却被剥掉」的缺陷对档位目前**无守卫**。
- [ ] **开关**:关周礼金 → 结算日不发、不通知、`granted=0`;月礼金不受影响(两开关独立)。开回来后**关闭期间的周期不补**(D-3)。
- [ ] **双门槛 · 经验达标**:玩家本周期经验 ≥ X、充值 0 → **发**。
- [ ] **双门槛 · 充值达标**:经验 0、到账充值 ≥ Y → **发**。
- [ ] **双门槛 · 都不达** → 不发不通知。
- [ ] **0 = 不启用**:经验门槛 0、充值门槛 100 → 经验再多也不发,只看充值;两条都 0 → 恒不发。**证伪:把「0 = 不启用」改成「0 = 不限」→ 用例必须红**。
- [ ] **充值口径**:`REVERSED` 的订单不计;`creditedAt` 在周期外的不计;`CREATED` 未到账的不计。
- [ ] **经验口径**:与 `rawTurnoverByUser` 同源 —— 被回滚的注不贡献经验;三源都算(纯彩票玩家能达标)。
- [ ] **zod**:新字段保存后刷新仍在(2026-08-06 那个形态);旧字段提交进来被剥掉不报错。
- [ ] **同源**:玩家 VIP 页与 360 抽屉显示的门槛值**逐位相同**。
- [ ] **幂等 / 水位 / 逐人计数**:与改前行为一致(现有 `test/vip.test.ts` 与 T05 的守卫继续绿)。
- [ ] 隔离:新增查询带 `tenantId`;`tenantScopeGuard` 通过。

## 5. 影响模块 / 改动点

- [ ] **配置类型 + 默认表**:`src/lib/vipConfig.ts`(`VipTier` 字段换;`row()` 默认表;新增 `weeklyEnabled()` / `monthlyEnabled()`)
- [ ] **zod**:`src/app/api/admin/tenant/route.ts:204-220` 档位对象 + 顶层 `vip.weeklyEnabled/monthlyEnabled`
- [ ] **判定**:`src/lib/vipRewards.ts` `settleStipend`(门槛判定换;开关早返;水位推进见 D-3)+ 新增 `periodXpByUser` / `periodDepositByUser`(放纯层可测的部分进 `vipPeriods.ts` 或新 spec 文件)
- [ ] **站内信文案**:`src/lib/vipRewards.ts:23` `LABEL`
- [ ] **后台**:`src/app/admin/vip/VipForm.tsx`(列 + tooltip + 两个开关)
- [ ] **玩家端**:`src/app/(member)/vip/{VipCenter,page,shared}.tsx`(文案 + 门槛展示改双条)
- [ ] **360 抽屉**:`src/lib/adminPlayerRewards.ts:55,142-143` / `playerRewardsSpec.ts` / **`admin/users/Profile360Drawer.tsx:261,385-386`**(经 `vipCenterView` 同源,字段名变要跟;渲染句手改)
- [ ] **AI 客服数据面**:`src/app/api/account/bonus` 里那处「俸禄」
- [ ] **守卫**:`test/vip.test.ts` · `test/playerRewardsPanel.test.ts` · 其余含「俸禄」的 3 个测试文件;新增双门槛行为用例(喂真实数据形状,不 grep 源码);**新增「`VipTier` 键 ↔ PUT zod 档位键」逐键比对守卫**(照 `test/loginAlert.test.ts` 解析 interface 的写法,含「解析出的键数 ≥ N」前置断言防空转)
- [ ] **运营可见文案**:`src/lib/cronDegraded.ts:281-282` · `src/lib/scheduler.ts:259,266` · `src/lib/tenantReports.ts:476`
- [ ] **文档**:`docs/knowledge-base-player.md`(639/640/650/874 行,玩家可见规则变了;**12.4 那条答案要改成双门槛**)· `docs/features.gen.py:117` · `docs/flows.md:240/241/244`(**`:241` 写着「原始有效打码(不乘 XP 比例)≥ weeklyActiveCents」,是与新规则直接矛盾的那一行**)· `docs/CHANGELOG.md` · `docs/product-architecture.md`
- [ ] **不动**:schema(全在 `Tenant.config` jsonb)· 调度器 · `cronDegraded` · 补发巡检

## 6. 数据 / 隐私 / 合规

无新表新列;充值金额只做租户内聚合,不出租户。

## 7. 风险与回滚

| 风险 | 说明 | 缓解 |
|---|---|---|
| **同一张表两种 0** | 日返上限 0=不限、门槛 0=不启用,运营极易记混 | 每列 tooltip 写死;验收里有专门一条 |
| **默认表让存量租户礼金变严**(D-1 选 a) | 经验 ≤ 打码,同数当经验门槛比原来严 | CHANGELOG 明写;运营公告一句 |
| **经验值重算成本** | 逐游戏乘比例比 `rawTurnoverByUser` 多一次解析 | 照日结返水的 per-game 缓存,结果行数 = 活跃用户 × 玩过的游戏数,同一量级 |
| **改名漏一处** | 26 个文件 | 验收有 grep 兜底;守卫按落点各钉 |
| 🟡 **礼金已按某笔充值发出,该充值随后被冲正** | 礼金即时入账、无待领态,追不回 | **PO 2026-09-05 已接受**:判定「不满足」,处置「接受」。金额是该档周/月礼金那几美元,而充值冲正本身有自己的风控 |
| 回滚 | 纯代码 + jsonb 新键,回滚代码即可;新键留着无害 | — |

## 8. 测试要点

- 纯函数:双门槛判定(四象限 + 两个 0 的语义)· 周期窗口 · `REVERSED` 排除。
- 守卫(当场证伪):门槛 0 语义 · 开关早返 · 关闭期间水位推进 · zod 含新键。
- 实机:后台改门槛 → 玩家页与 360 抽屉同时变;两个开关各拨一次。

## 9. 定稿前自查

- [ ] 资损:两条都 0 恒不发(不会变成无条件发);开关关闭不补发;`REVERSED` 不计。
- [ ] 复用:判定与展示都经 `vipCenterView` / `settleStipend` 既有入口,没另起一套。
- [ ] 连带:zod ✓ 知识库 ✓ features ✓ flows ✓ 360 抽屉 ✓ 站内信 ✓。
- [ ] 边界:VIP 总开关关着时的耦合(D-4)已明写。
