# PRD · 香港六合彩(自研彩票 · 一期)

> 状态见 `product-architecture.md` / `CHANGELOG.md`;本文档定稿即冻结。
> 玩法规则经用户逐玩法确认冻结(2026-07-13 会话),以本文档 §3.2 为唯一口径。

## 元信息
- 编号/日期:2026-07-13-hk-lottery
- 提出人 / 负责人:运营方 / AI 实施
- 状态:已全量交付(2026-07-13,四轮审计定稿后实现;定稿即冻结)
- 关联模块:游戏(新增彩票子域)、账本、VIP/返水/打码(gamePlane)、调度器、后台权限、风控

---

## 0. 关联与复用(防"另起一套")

| 已有模块 / 规则 | 关系 | 说明(怎么接、动了什么) |
|---|---|---|
| 双分录账本 `ledger.ts#postJournal` | **复用** | 投注 `BET`(USER→HOUSE)、派彩/和局退款 `PAYOUT`(HOUSE→USER)、撤单/撤期退款 `ADJUSTMENT`(HOUSE→USER)。`ledgerKindLabel` 补 `lottery_*` reason 标签 |
| 下注闸门 `betGate.ts#assertUserActive` | **复用** | 投注事务内调用,与自研/三方两条链路同一闸门 |
| gamePlane 三旋钮(`gamePlane.ts`) | **复用** | **返水/打码/VIP XP 全部按玩法粒度走 gamePlane games 层**,gameCode = `hk6:<play>`(如 `hk6:tema`)。"是否计入打码运营可配" = 该玩法 `wagerBps`(0=不计);"返水按玩法配" = games 层逐玩法返水;**不新造第二套开关** |
| 返水计提 `rebateAccrual.ts#accrueRealtimeRebate` | **复用+扩展** | 实时:结算事务后按 (user × play) 聚合的有效投注调用(kind='inhouse')。日结:`settleDailyRebate` 现只扫 `GameRound`+`ProviderTransaction` 两个营业额源,**必须新增第三源 `LotteryBet`**(当日 `settledAt`、状态 WON/LOST;DRAWN/CANCELED 不计),否则日结模式漏计彩票返水 |
| 打码 `bonus.ts#recordWagering` | **复用** | 结算事务内按 (user × play) 聚合调用;和局/撤单不计 |
| VIP XP `gamePlane.ts#xpForBet` + `vipXp` | **复用** | 结算时按玩法 xpBps 计,随派彩事务原子累加 |
| 领域事件 `analyticsEvents.ts` | **扩展** | 结算时逐注 emit `bet.settled`(game=`hk6:<play>`, kind='inhouse', result 含期号/选项/判定);沿用既有契约不新增 type |
| 调度器 `scheduler.ts` JOBS | **复用** | 新增 `lottery-close` job:① 到点 OPEN→CLOSED 状态收敛(投注时以 `closeAt` 实时判定为权威)② 扫描并续跑崩溃遗留的 SETTLING 期次(复审 F3) |
| 游戏分类 `gameCategories.ts` | **扩展** | `BUILTIN_CATEGORIES` 增「彩票」(key=`lottery`);`resolveCategory` 对 `<lotteryCode>:*` 前缀显式归彩票分类;玩法级 gameCode `hk6:<play>` 不进大厅目录,仅作 gamePlane/返水/事件计量键(VipForm 游戏清单拼静态玩法表) |
| 风控 `risk.ts` 投注规则 | **复用+扩展** | 投注提交后 best-effort `evaluateBetRisk`;结算后按用户派彩聚合 `evaluateBigWin`(与 engine 同缝,三审 G4)。**且** `risk.ts` 内部「每分钟投注频次」(L230)与「时间窗大额流水」(L329)聚合只扫两张游戏表,**须加 `LotteryBet` 源**(按 createdAt 计频/计额),否则高频彩票投注不触发风控(四审 H6) |
| 推广返佣 `referrals.ts#accrueReferralCommission` | **复用+扩展** | 结算后按已结算注单(WON/LOST)best-effort 计提,`roundId=betId` 幂等;和局/撤单不计(三审 G3)。**且**推广统计(L271 被推荐人投注聚合)加 `LotteryBet` 源,否则纯彩票被推荐人显示为未投注(四审 H7) |
| 游戏目录 `games.ts`(catalogCodes/catalogMeta/gameHref) | **扩展(事实更正)** | 目录**无 Game 表**,= `GAMES` 注册表 + `ProviderGame`。hk6 **不得**注册成 GameDef(会被 `/games/[game]` 与 play 路由当即时游戏);新增静态彩票目录清单拼入 catalogCodes/catalogMeta,`isKnownGameCode` 同步认得,`gameHref` 对彩票码特判 → `/lottery/<code>`;`ensureTenantGames` 懒回填自动给存量租户补 TenantGame 行(默认 published=false,运营自行上架)(三审 G1/G2) |
| 责任博彩 | **确认无需接** | 已于 2026-07-10 整体下线;下注事务内 `betGate` 账户状态复检已覆盖风控冻结即时生效(三审 G5) |
| 亏损返现 `cashback.ts` | **复用+扩展** | 净亏计算只扫 GameRound+ProviderTransaction,**加 `LotteryBet` 第三源**(WON/LOST 的 投注−派彩;和局/撤单净 0 不计),否则彩票亏损不产生返现(四审 H1) |
| VIP 俸禄 `vipRewards.ts` | **复用+扩展** | 周/月俸禄活跃门槛的流水统计同样只扫两表,**加 `LotteryBet` 第三源**,否则纯彩票玩家永远不达活跃门槛(四审 H2) |
| 后台报表 `api/admin/reports` + `tenants/compare` | **复用+扩展** | GGR/盈亏聚合只扫两表,**加彩票投注/派彩聚合**,否则租户报表里彩票营收隐形(四审 H3) |
| 后台仪表盘 `admin/page.tsx` | **复用+扩展** | 局数统计卡加 `LotteryBet` 计数,否则彩票上线后仪表盘零动静(四审 H8) |
| 首页热门游戏榜 `app/page.tsx` | **不接(口径声明)** | 与 feed 同为游戏局口径,彩票不参与热门排序,记 backlog(四审 H5 同类) |
| 用户累计流水 `User.wageredPoints` | **复用** | 并未完全退役:推广页被推荐人流水、风控画像 `wageredUsd` 仍消费。结算时按 WON/LOST 注额同步 `increment`(engine 同款),否则画像/推广统计对彩票玩家失真(四审 H4) ⚠️ 指针(2026-10-03):风控画像的 `wageredUsd` 已改读 `memberMoneyTotals` 的原始注额(含三方),不再读 `wageredPoints` —— 见 PRD `2026-10-03-member-funds-and-ledger` §3.3 |
| 首页实时投注/大奖 feed `api/feed` | **一期不接** | feed 是游戏局口径(GameRound);彩票大奖上首页 feed 列非目标,记 backlog(四审 H5) |
| 后台局记录 `api/admin/rounds` | **不接(有替代)** | 该页是游戏局口径;彩票注单用自己的「注单查询」tab,不混入 |
| 后台权限 `permissions.ts` + `adminScope` + `writeAudit` | **复用** | 新 perm:`lottery.manage`(建期/配置)、`lottery.enter`(录入开奖)、`lottery.review`(审核结算);页面走 `adminScope(perm,{tenantOnly:true})`,全部动作 `writeAudit` |
| 租户配置模式(`Tenant.config` JSON) | **冲突→取舍** | 逐项赔率 ~500+ 键、按彩种扩展,塞 `Tenant.config` 会让该 JSON 失控。**新建 `LotteryConfig` 模型**(tenantId×lotteryCode 唯一),这是显式偏离,记录在案 |
| 自研游戏引擎 `games/engine.ts` | **冲突→不用** | engine 是「即时结算 + 可证明公平种子」范式;六合彩是「投注池 + 延后人工开奖」,开奖是运营录入的外部事实,不适用 provablyFair。新建第三条结算链路 `src/lib/lottery*.ts`,但账本/闸门/打码/返水/XP/事件全部与 engine 同源复用(见上) |
| 待审状态转换规则(ADR-15) | **复用** | 期次状态机全部用事务内条件 `updateMany({where:{id,status:X}})` 抢占;结算加 per-draw advisory lock |
| API 序列化 `api.ts` / 金额 `money.ts` | **复用** | BigInt 最小单位;赔率整数毫(×1000)存储,禁浮点参与金额 |
| Aurora Glass 设计系统 | **复用** | 玩家页全部用 `--au-*` 令牌与既有基元(`.glass/.au-seg/.au-btn/.au-cap/...`),金额 `font-mono tabular-nums`,图标只从 `ui/icons.tsx` 取 |
| 多租户隔离 rule | **复用** | 期次/注单/配置全部 tenantId 作用域;**开奖由租户自录,平台不参与**(用户拍板),后台页进 `TENANT_ONLY_PATHS` |
| instance 捕获 `reporting.ts` | **复用** | 新表 LotteryDraw/LotteryBet/LotteryConfig 无密钥列,默认捕获,无需排除/脱敏 |

---

## 1. 背景与问题

路线图第一波「扩品类」头号项(roadmap ①):亚洲市场核心彩种。现平台只有即时结算游戏,缺「投注池 + 期号 + 延后开奖」范式。一期以**运营手动录入开奖 + 多人审核 + 自动结算**落地,为后续彩种(lotteryCode 参数化)铺路。

## 2. 目标与非目标

**目标**
- 玩家可对当期投注 12 类玩法(§3.2),封盘前可撤单;开奖录入经 maker-checker 审核后系统自动结算,账本借贷相抵。
- 运营可:手动建期/封盘/作废期次,逐项配置赔率,按玩法配置单注限额,配置生肖年/五行映射、审核人数。
- 返水/打码/VIP XP 按玩法粒度经 gamePlane 生效。

**非目标(一期明确不做)**
- 玩法:特码合肖、七色波、总肖、独立「尾数」(由一连尾覆盖)——用户拍板砍掉。
- 自动抓取官方开奖、可证明公平开奖(手动录入是一期定义)。
- 结算后冲正/重算工具(录错靠审核流防;结算后纠错走人工客服 + `ADJUSTMENT`)。
- 敞口自动降赔、单选项接单总额上限、单期总敞口看板(限额一期只做每玩法单注上下限)。
- 路单图、咪牌、开奖动画/声音、开奖验证、快捷投注、重复投注(右栏一期只做「近期开奖」)。
- 彩票大奖进首页实时投注/大奖 feed(feed 为游戏局口径,记 backlog)。
- 多彩种(模型/引擎带 `lotteryCode` 维度,一期只实现 `hk6`)。
- 非 USD 币种投注。

## 3. 功能与规则

### 3.1 期次生命周期

```
建期(运营) → OPEN(可投注/可撤单) → [closeAt 到点] → CLOSED(封盘)
→ 录入开奖(lottery.enter) → ENTERED(待审,附结算预览)
→ 审核通过(lottery.review,达到所需人数) → SETTLING → SETTLED
→ 审核驳回 → 清空号码,回 CLOSED
任意未结算态(OPEN/CLOSED/ENTERED) → 作废 VOIDED(全额退款)
```

- 期号唯一:`@@unique(tenantId, lotteryCode, issue)`;建期填期号(如 `2026-076`)+ 截止时间,支持一次多行录入。
  > ⚠️ **勘误指针(2026-09-24)**:期号唯一已被 `2026-09-24-lottery-draw-reschedule.md` §3.4 推翻 —— 唯一约束改为 `(tenantId, lotteryCode, issue, issueSlot)`,**开盘前作废的期次让出期号**、可用同一期号重建;开盘后作废的仍占着。本 PRD 定稿即冻结,正文不改。
- 封盘双保险:投注事务内实时校验 `status=OPEN && closeAt>now`(权威);`lottery-close` job(每分钟)把过点期次收敛为 CLOSED。
- 录入前置:`status=CLOSED` 且 `closeAt < now`;录入 6 正码(**按开出顺序**,正码特依赖)+ 1 特码,7 个号互异、∈1..49。
- 审核:审核人须持 `lottery.review`,**不得是录入人**,多审核人互异;所需人数 `reviewersRequired` 租户可配(默认 1,即双人四眼)。**并发防线(复审 F4)**:审核写入在事务内 `SELECT…FOR UPDATE` 锁期次行后复检(防两名审核人同时提交把同一人计两次/超额触发);末位审核以 `updateMany({where:{id,status:'ENTERED'}})` 原子翻转 SETTLING,保证结算只触发一次。驳回或重新录入时**清空既有审核记录**,一切从头计。
- 结算原子性:per-draw `pg_advisory_xact_lock`;注单分批(500/批)事务处理,每注 `updateMany({where:{id,status:'PENDING'}})` 抢占,幂等可断点续跑;全部批次完成才置 SETTLED。
- 作废:退还全部 PENDING 注单本金(ADJUSTMENT,分批),需 `lottery.manage` + 二次确认 + 审计。

### 3.2 玩法与判定(冻结口径)

通用:**赔率含本金**,中奖入账 = 注额 × 赔率;和局退回注额;未中注额归庄。判定输入 = 6 正码(有序)+ 1 特码 + 生肖年映射 + 五行映射 + 固定色波表。

| # | 玩法 code | 选项/拆注 | 判定 | 49 和局 |
|---|---|---|---|---|
| 1 | `tema` 特码 | 01–49 逐号一注、独立注额 | 号码=特码 | **无**(49 可投可中) |
| 2 | `liangmian` 特码两面 | 10 项:大/小/单/双/大单/大双/小单/小双/家肖/野肖 | 大≥25、小≤24;单双按奇偶;半特按枚举集;家肖=羊马牛猪狗鸡、野肖=猴蛇龙兔虎鼠(按当年映射) | **有**:特码=49 十项全部和局 |
| 3 | `texiao` 特肖 | 12 生肖 | 特码所属生肖=所投 | 无(49=当年肖「马」,投马中奖 → 当年肖赔率独立配低) |
| 4 | `touwei` 特码头尾 | 15 项:头 0–4、尾 0–9 | 特码十位/个位相符(49→4头9尾) | 无 |
| 5 | `wuxing` 特码五行 | 金木水火土 5 项 | 特码 ∈ 所投五行号码集(映射按农历年配置) | 无 |
| 6 | `sebo` 特码色波 | 红/蓝/绿 3 项(固定映射:红17 蓝16 绿16含49) | 特码颜色=所投 | **有** |
| 7 | `banbo` 特码半波 | 红蓝绿 × 大/小/单/双 12 项 | 特码波色与形态均相符 | **有** |
| 8 | `zhengma` 正码 | 01–49 逐号一注 | 号码 ∈ 6 正码(**特码不算**) | 无 |
| 9 | `zhengmate` 正码特 | 正一~正六 × 01–49 = 294 项 | 所投位置(**开出顺序**)号码=所投号 | 无 |
| 10 | `lianma` 连码 | 选 N 号自动拆注:二全中/特串 C(N,2),三中二/三全中 C(N,3);每组合一注等额 | 二全中:2 号均为正码(一正一特不算)。三中二:恰 2 正码→「中二」档,3 正码→「中三」档。三全中:3 号均正码。特串:恰 1 正码 + 1 特码(双正码不算) | 无 |
| 11 | `lianxiao` 连肖 | 一~五连肖;选 M 肖按 C(M,N) 拆注 | 7 个号(含特码)的生肖集合 ⊇ 该组合 N 肖;同肖多现只计一次 | 无(49 算马) |
| 12 | `lianwei` 连尾 | 一~五连尾;选 M 尾按 C(M,N) 拆注 | 7 个号的个位集合 ⊇ 该组合 N 尾;同尾多现只计一次 | 无 |

- 连码/连肖/连尾复式:服务端**只信选项数组自行展开组合**,不信客户端注数;单次选号/肖/尾上限可配(默认 10,防注单爆炸)。
- 连尾赔率档:N(1–5)× 是否含 0 尾 = 10 档;**组合含 0 尾整注取含 0 档**。连肖按 N 5 档,不分当年肖(用户拍板)。三中二一玩法两档(中二/中三),结算按实际命中取档。
- 生肖映射推导:配置「当年生肖」一个值,`zodiacOf(n) = 生肖环[(当年肖序 − (n−1)) mod 12]`(马年验证:01/13/25/37/49=马,05=虎 ✓);五行无公式,后台可编辑 JSON(预置马年映射),农历新年由运营更新。
- **映射快照在建期时固化**(复审 F2):建期即把 zodiacYear + 五行映射快照进 `LotteryDraw.mappings`,玩家端展示与结算判定都只读期次快照——否则售中改配置会造成「玩家按旧映射投注、系统按新映射结算」的判定漂移。配置改动只影响之后新建的期次;历史期次永远可按快照复算。

### 3.3 投注 / 撤单(玩家)

- `POST /api/lottery/bet`:{drawId, play, 选项+每注金额}。事务内:`assertUserActive` → 期次 `OPEN && closeAt>now` → 逐注校验该玩法单注上下限、赔率存在且玩法启用 → 赔率**毫值快照**入注单 → 一条 BET 分录扣总额(USER→HOUSE,metadata `{game:'hk6', reason:'lottery_bet', drawId, groupId}`)→ `createMany` 注单(复式共享 groupId)。post-commit best-effort:风控评估。
- 撤单 `POST /api/lottery/bets/[id]/cancel`:事务内 `SELECT…FOR UPDATE` 注单行 → 复检 `status=PENDING` 且期次 `OPEN && closeAt>now` → ADJUSTMENT 退款 → 置 CANCELED。打码/返水/XP 都在结算时才计提,撤单**零回滚**。
- 注单状态:PENDING → WON / LOST / DRAWN(和局)/ CANCELED / VOIDED。

### 3.4 结算(审核通过后自动)

每批事务内:纯函数判定(输入 = **期次映射快照**,见 §3.5)→ 注单置状态与 `payoutCents`(WON=注额×赔率毫/1000 向下取整;DRAWN=注额)→ 按用户聚合 PAYOUT 分录,**中奖与和局退款分开两条**(reason `lottery_win` / `lottery_draw`,否则账变把退款标成派彩误导玩家,复审 F1)→ 按 (user×play) 聚合调 `recordWagering` + `vipXp` 累加 + `wageredPoints` 累加(和局不计;wageredPoints 供推广页/风控画像消费,四审 H4)→ 逐注 emit `bet.settled`。事务后 best-effort(同 engine post-commit 缝,失败吞掉不阻结算):按 (user×play) 调 `accrueRealtimeRebate`;按已结算注单(WON/LOST)调 `accrueReferralCommission`(roundId=betId 幂等);按用户派彩聚合调 `evaluateBigWin`。

**完成判据与断点恢复(复审 F3)**:结算不预先枚举清单,循环「取一批 PENDING → 处理」直到**该期无 PENDING 注单**才置 SETTLED——投注事务提交窗口内溜进的迟到注单因此必然被收进结算,不会永久滞留 PENDING(资金已扣、无人结算)。进程崩溃留下的 SETTLING 期次由 `lottery-close` job 兼职扫描并自动续跑(逐注抢占保证续跑不双付)。期次累计 `betCount/betCents/payoutCents` 回写,后台可见盈亏。

### 3.5 配置(租户后台)

`LotteryConfig`(tenantId × lotteryCode 唯一):
- `enabled` 彩种总开关 + 每玩法开关;
- `odds` JSON:`{play: {optionKey: milli}}` 逐项(预置默认表见附录,后台按玩法成组展示 + **批量填充**;正码特按位置 6 组);
- `limits` JSON:`{play: {minCents, maxCents}}`(连码等复式按**单组合注额**计);
- `zodiacYear`(当年生肖)、`wuxing` 映射 JSON;
- `reviewersRequired`(默认 1)、`maxSelections`(复式选项上限,默认 10)。

### 3.6 角色视角
- **玩家**:大厅「彩票」分类进 `/lottery/hk6`;看当期倒计时/上期结果/近期开奖;12 玩法 tab 投注(快捷金额 10/20/30/50/100 + 自定义、已选注数/总额/预计盈利=Σ注额×(赔率−1));封盘前撤单;「我的投注/今日盈亏」列表;账变含投注/派彩/退款标签。
- **租户运营**:`/admin/lottery` —— 期次管理(建期/作废/状态)、开奖录入(有序 7 号 + 结算预览:各玩法中奖注数与派彩总额)、开奖审核(通过/驳回)、赔率配置、限额与设置、注单查询(期号/玩法/状态筛选)。录入与审核靠 perm 分权。
- **平台**:不参与开奖与配置(用户拍板);仅超管默认监管可见(adminScope 常规能力)。

### 3.7 交互要点
- 玩家页照对标截图骨架:顶部彩种头(期号+截止倒计时+上期开奖球:号码+生肖/五行标签)、左玩法 tab 区(选项卡片:选项名+赔率+金额框)、右栏「近期开奖」、底部注单栏、下方我的投注。Aurora 四态(加载/空/错/pending)、昼夜双模式、reduced-motion 降级。
- 录入界面强调**按开出顺序**录正码;审核页复示号码球 + 预览差异警示(如有 closeAt 后成交注单,黄条提示)。

## 4. 验收标准

- [ ] 正常路径:建期→投注(12 玩法各至少一注,复式拆注数正确)→封盘拒投→录入→他人审核→结算,中/输/和金额与赔率快照一致,账本借贷相抵。
- [ ] 和局:开 49,两面 10 项/色波/半波投注全额退款且状态 DRAWN;特肖投马、头尾 4头/9尾、五行火正常中奖。
- [ ] 复式:二连尾选 {0,1,2,3} 拆 6 注;含 0 尾组合取含 0 档赔率;三中二命中 2/3 个正码分别取中二/中三档。
- [ ] 正码特:同号不同位置,仅位置相符者中。
- [ ] 撤单:封盘前成功退款;封盘后/已结算被拒;并发双撤只成功一次。
- [ ] 审核:录入人自审被拒;审核人数未达标不结算;驳回后号码清空可重录。
- [ ] 幂等:结算中断后重跑不双付;审核通过重复请求不双结算;两名审核人并发提交不重复计数、结算只触发一次。
- [ ] 迟到注单:模拟封盘瞬间提交的注单,结算以「无 PENDING」为终止,不遗留已扣款未结算的注单。
- [ ] 映射快照:建期后改 zodiacYear/五行配置,该期结算仍按建期快照判定;新期按新配置。
- [ ] 账变标签:中奖=「派彩」、和局=「和局退款」分开两条分录,金额各自正确。
- [ ] 作废:全部 PENDING 退款,账本相抵。
- [ ] 打码/返水/XP:按玩法 gamePlane 生效;和局与撤单不计;`bet.settled` 事件逐注落库。
- [ ] 返佣:被推荐玩家的彩票注单结算后产生返佣计提(WON/LOST 计,和局/撤单不计);结算重跑不双计。
- [ ] 流水口径全覆盖(结算类):彩票投注计入 亏损返现净亏、VIP 俸禄活跃门槛、后台 GGR 报表/仪表盘、`wageredPoints`(推广页/画像);和局/撤单均不计。
- [ ] 流水口径全覆盖(行为类):高频彩票投注触发风控频次/大额规则;被推荐纯彩票玩家在推广统计中显示为已投注。
- [ ] 大厅:彩票卡出现在「彩票」分类、点击进 `/lottery/hk6`(不落 `/games/hk6`);存量租户免手工补数据,上架开关生效。
- [ ] 隔离:期次/注单/配置跨租户不可见不可操作;开奖录入互不影响。
- [ ] 权限:三个 perm 各自把门;所有运营动作有审计。
- [ ] 限额:低于 min / 高于 max 拒单;玩法停用拒单。

## 5. 影响模块 / 改动点

- [ ] **schema**:新增 `LotteryDraw`(状态机+有序号码 JSON+**建期映射快照**+录入/审核记录+汇总;录入/审核人存 admin id 字符串,不建 FK,复审 F6)、`LotteryBet`(play/option/detail/oddsMilli/**currency**/amountCents/payoutCents/status/groupId,索引 `[tenantId,drawId,status]`、`[tenantId,userId,createdAt]`;currency 一期恒 USD,前向兼容)、`LotteryConfig`;枚举 `LotteryDrawStatus`(含 SETTLING)、`LotteryBetStatus` → generate + **双库 push**
- [ ] **服务**:新 `src/lib/lotteryRules.ts`(纯判定:映射推导/逐玩法判定/组合展开,全单测)、`src/lib/lottery.ts`(期次/投注/撤单/录入/审核/结算/配置读取);`scheduler.ts` JOBS 加 `lottery-close`
- [ ] **接口**:玩家 `/api/lottery/{draws,bet,bets,bets/[id]/cancel,summary}`;后台 `/api/admin/lottery/{draws,draws/[id]/(enter|review|void),config,bets}`(zod 校验、`jsonOk/handleError`)
- [ ] **后台 UI**:`/admin/lottery`(antd,5 个 Tab:期次/审核/赔率/设置/注单)
- [ ] **玩家 UI**:`/lottery/hk6` 页 + 组件;大厅彩票分类卡
- [ ] **权限**:`lottery.manage/enter/review` + 租户菜单「六合彩」+ AdminShell 图标 + `TENANT_ONLY_PATHS` + 角色模板说明(存量角色不自动获得)
- [ ] **导航**:玩家 `SidebarNav` 加「六合彩」入口
- [ ] **连带**:`ledgerKindLabel` 加 `lottery_bet/lottery_win/lottery_draw/lottery_cancel/lottery_void`(和局退款独立标签,复审 F1);钱包账变筛选组;`BUILTIN_CATEGORIES` 加彩票(key=`lottery`)+ `games.ts` 静态彩票目录清单(拼入 catalogCodes/catalogMeta、`isKnownGameCode` 认得、`gameHref` 特判 `/lottery/<code>`、`ensureTenantGames` 懒回填存量租户);VipForm 逐游戏清单拼 `hk6:<play>` 静态表;结算 post-commit 接 `accrueReferralCommission`(roundId=betId)+ `evaluateBigWin`;`resolveCategory`/`gameGroupKey` 对 `<lotteryCode>:*` 前缀码**显式归入彩票分类**(否则回退到 inhouse 默认组,返水/打码组配错);`settleDailyRebate`/`cashback.ts`/`vipRewards.ts`/`api/admin/reports`/`tenants/compare`/`admin/page.tsx` 各加 `LotteryBet` 第三源(结算口径:WON/LOST、按 settledAt 归期、和局/撤单不计);`risk.ts` 频次+流水聚合、`referrals.ts` 被推荐人统计加 `LotteryBet` 源(行为口径:按 createdAt 全量);结算同步 `User.wageredPoints`;风控投注评估接线;`seed.ts` 给 demo 租户预置默认 LotteryConfig(演示可用);`docs:sync`(新模型/新 lib 自动清单)
- [ ] **文档**:`product-architecture.md` 状态、`data-model.md`、`flows.md`(新链路+账本效果)、`modules.md`、`features.gen.py`、`CHANGELOG.md`、`roadmap.md`(①落地)

## 6. 数据 / 隐私 / 合规
- 无新增敏感数据/密钥;注单与期次进 instance 捕获(无需脱敏)。彩票属博彩品类,合规清单(牌照/地区)沿用 `compliance.md`,无新增硬门槛。

## 7. 风险与回滚
- **资损风险**:高赔率(特码 ~49x)+ 录错号码 = 大额错付 → maker-checker + 结算预览 + 审计;限额兜底单注敞口;结算后无自动冲正(一期明确)。
- **封盘竞态**:closeAt 后、录入前理论上可有极少量注单(事务提交窗口)→ 审核页黄条警示 + 运营应设足够封盘缓冲(如开奖前 10 分钟)。
- **性能**:单期注单量大 → 分批结算 + 抢占更新,可断点续跑;`createMany` 批量落注单。
- **回滚**:schema 纯新增(additive),关掉 `enabled` 即下线功能;无破坏性迁移。

## 8. 测试要点
- **单测**(`npm test`):`lotteryRules` 全玩法判定矩阵(49 边界、两面 10 项和局、特肖当年肖、头尾/五行/色波/半波、正码含特不算、正码特位置、三中二双档、特串、组合展开数与含 0 尾取档、生肖推导公式)。
- **E2E**(`betting_test`):§4 全部勾选项;账本逐期借贷相抵断言;打码/返水/XP 计提断言;跨租户隔离;并发撤单/重复审核幂等。

## 9. 定稿前自查(4 面)
- [ ] 正确性/资损:结算幂等(抢占+advisory lock)、撤单 FOR UPDATE、审核人互异校验、赔率快照防改配追溯。
- [ ] 重叠/冲突:打码/返水/XP 未造第二套(全走 gamePlane);账本未绕 postJournal;两处显式取舍(LotteryConfig 独立模型、不走 engine)已记录 §0。
- [ ] 连带完整:ledger 标签、钱包筛选、分类/目录/VipForm 清单、权限四件套、docs 六份,均已列 §5。
- [ ] 边界/失败/权限/隔离:封盘竞态、7 号互异、复式上限、录入人自审、TENANT_ONLY,均已覆盖。

---

## 10. 复审记录

**一审(初稿自查,2026-07-13)**:
- 发现并修:日结返水营业额源漏 `LotteryBet`(`settleDailyRebate` 只扫 GameRound+ProviderTransaction);`gameGroupKey` 对 `hk6:*` 前缀码回退错分类 → `resolveCategory` 显式归彩票分类。

**二审(对抗复审,2026-07-13)**:
- **F1 账变标签误导**:原设计中奖+和局退款合并一条 PAYOUT → 和局退款被标成「派彩」。改为按用户分 `lottery_win` / `lottery_draw` 两条分录,`ledgerKindLabel` 各配标签。
- **F2 映射快照时机错误**:原写「结算时快照」→ 售中改 zodiacYear/五行会造成玩家所见与结算判定不一致(判定漂移=资损/客诉)。改为**建期时快照**进 `LotteryDraw.mappings`,展示与结算同源。
- **F3 迟到注单滞留 + 断点恢复缺口**:投注事务提交窗口可产生 closeAt 后的 PENDING 注单,若结算预枚举清单会漏掉(已扣款无人结算);且 SETTLING 崩溃后无恢复者。改为结算以「无 PENDING」为终止判据循环取批,`lottery-close` job 兼职续跑 SETTLING 期次。
- **F4 多人审核并发竞态**:两审核人并发提交可重复计数或双触发结算。改为审核写入事务内锁期次行复检,末位以 `updateMany(status='ENTERED')` 原子翻转 SETTLING;驳回/重录清空审核记录。
- **F5(确认无虞)撤单/结算竞态**:撤单要求期次 OPEN、结算要求 CLOSED 之后,状态机天然错开;注单行 FOR UPDATE + 状态抢占双保险,无双花路径。
- **F6 schema 补强**:`LotteryBet.currency`(一期恒 USD,多币种前向兼容);录入/审核人存 admin id 字符串不建 FK(避免管理员删除级联/跨模型耦合)。

**三审(集成缝专项,2026-07-13)**:
- **G1 大厅路由错页**:`gameHref` 对 inhouse 一律 `/games/<code>`,彩票卡会被带进可证明公平游戏页模板。`gameHref` 对彩票码特判 → `/lottery/<code>`。
- **G2 目录事实更正**:初稿写「Game 表加一条 hk6」——**目录没有 Game 表**,catalog = `GAMES` 注册表 + `ProviderGame`。hk6 不得注册成 GameDef(`/games/[game]`/play 路由会当即时游戏处理);改为 `games.ts` 静态彩票目录清单拼入 catalogCodes/catalogMeta,`ensureTenantGames` 懒回填自动覆盖存量租户(默认未上架)。
- **G3 推广返佣漏接(最重)**:engine post-commit 缝除风控外还有 `accrueReferralCommission`,初稿只接了风控——漏接 = 被推荐玩家的彩票流水零返佣,与既有游戏口径分叉。补:结算后按 WON/LOST 注单计提,`roundId=betId` 幂等,和局/撤单不计。
- **G4 大奖风控漏接**:`evaluateBigWin` 同缝补上(结算后按用户派彩聚合)。
- **G5 责任博彩确认无需接**:已于 2026-07-10 整体下线(见 product-architecture);下注事务内 `betGate` 账户状态复检已覆盖,无缺口。

**四审(漏对接反向清查,2026-07-13)**:方法 = 反向枚举代码里所有消费「投注/流水/盈亏」数据的模块,逐个验彩票注单是否被漏。
- **H1 亏损返现漏计**:`cashback.ts` 净亏只扫 GameRound+ProviderTransaction → 彩票亏损不产生返现。加 `LotteryBet` 第三源。
- **H2 VIP 俸禄活跃门槛漏计**:`vipRewards.ts` 周/月俸禄的流水统计同样只扫两表 → 纯彩票玩家永远不达活跃门槛。加第三源。
- **H3 后台报表漏计**:`api/admin/reports` 与 `tenants/compare` 的 GGR/盈亏聚合只扫两表 → 租户报表彩票营收隐形。加彩票聚合。
- **H4 `wageredPoints` 未完全退役**:推广页被推荐人累计流水、风控画像 `wageredUsd` 仍在消费该字段 → 结算时按 WON/LOST 注额同步 `increment`(engine 同款),否则两处对彩票玩家失真。
- **H5 首页 feed/热门榜决策**:实时投注/大奖 feed 与首页热门游戏榜均为游戏局口径(只读 GameRound),彩票不参与,定为一期非目标,记 backlog。
- **H6 风控内部聚合漏计(穷尽扫描补获,重要)**:`risk.ts` 的「每分钟投注频次」与「时间窗大额流水」聚合只扫两张游戏表——`evaluateBetRisk` 虽被彩票投注路由调用,但计数器数不到彩票注单,高频/大额彩票投注不触发风控规则。两处聚合加 `LotteryBet` 源(投注时点 createdAt 口径,与结算口径无关)。
- **H7 推广统计漏计**:`referrals.ts` 被推荐人投注聚合只扫两表 → 纯彩票被推荐人显示为未投注。加第三源。
- **H8 后台仪表盘零动静**:`admin/page.tsx` 局数统计只 count GameRound,加 `LotteryBet` 计数。
- 统一第三源口径:**结算类消费方(日结返水/返现/俸禄/报表/对比/仪表盘)= WON/LOST 计、按 settledAt 归期、和局/撤单不计;风控频次/流水类 = 按 createdAt 全量注单计**(风控看的是行为,不等结算),两个口径写进 `lotteryRules.ts` 常量注释,禁止各写各的。
- 顺手补:`seed.ts` 给 demo 租户预置默认 LotteryConfig(本机演示可用)。
- 扫描方法与边界:对 `src/**` 全量 grep `gameRound./providerTransaction.`(findMany/groupBy/aggregate/count 全形态),消费方清单已穷尽;`games/[game]/state`(可证明公平页局记录)确认与彩票无关。

## 附录 A · 默认赔率表(预置值,运营上线前必核)

来源:对标截图实值;打 * 的截图未见,为市场参考值,**必须运营确认后启用**。

| 玩法 | 默认(毫 = ×1000) |
|---|---|
| 特码 | 全号 48995 |
| 两面 大/小/单/双 | 1990 |
| 半特 大单/大双/小单/小双 | 3990 |
| 家肖/野肖 | 1990* |
| 特肖 | 11800;当年肖 9500 |
| 头数 | 4750* · 尾数 9500*(0 尾另配) |
| 五行 | 4750* |
| 色波 | 红 2750 / 蓝 2950 / 绿 2950 |
| 半波 | 红大 6500 / 红小 4700 / 蓝大 5000 / 蓝小 6500 / 绿大 5950 / 绿小 6500;单双档* |
| 正码 | 全号 8000 |
| 正码特 | 全项 79000* |
| 连码 | 二全中 55000* / 三中二 中二 7500* 中三 150000* / 三全中 700000* / 特串 27500* |
| 连肖 | 一肖 2600* / 二连肖 7000* / 三连肖 18000* / 四连肖 45000* / 五连肖 110000* |
| 连尾 | 一连尾 2600*(含0 3600*)/ 二~五连尾逐档*(含 0 尾各独立档) |

## 附录 B · 选项编码(`LotteryBet.option`)

`tema/zhengma`: `01`–`49` · `liangmian`: `BIG/SMALL/ODD/EVEN/BIG_ODD/BIG_EVEN/SMALL_ODD/SMALL_EVEN/HOME/WILD` · `texiao/lianxiao`: 生肖 key(`RAT..PIG`,连肖 `LX3:OX+TIGER+RAT` 排序拼接)· `touwei`: `H0–H4/T0–T9` · `wuxing`: `GOLD/WOOD/WATER/FIRE/EARTH` · `sebo`: `RED/BLUE/GREEN` · `banbo`: `RED_BIG` 等 12 · `zhengmate`: `P1:01`–`P6:49` · `lianma`: `2ALL|3OF2|3ALL|TE2` + 排序号码 `05+17+23` · `lianwei`: `LW2:0+7`。三中二注单 `detail` 同时快照中二/中三两档毫值,`oddsMilli` 存结算实际取档。
