# 流程分册 · 六合彩(投注池 + 手动开奖 + 多人审核 + 自动结算)

> 本文是 `docs/flows.md` 的分册,原在其中「六合彩(投注池 + 手动开奖 + 多人审核 + 自动结算)」一节,2026-09-21 因文档体积守卫(`test/docsEvidenceSize.test.ts`,单文件不超过 300 KiB)拆出。以下自第一个二级标题起是那一节的原文,逐字搬出、一字未改。

## 六合彩(投注池 + 手动开奖 + 多人审核 + 自动结算)
```
建期(运营, lottery.manage)  → LotteryDraw **DRAFT(草稿,不开卖)**;**一次一期**(2026-09-12 T21,接口收单期对象、不再收 draws[])
                               → 期次带一个**开奖日期 drawDate**(`YYYY-MM-DD`,**按彩种所在地香港 UTC+8 的日历日**,不是租户时区;
                                 建期表单默认 = 截止时间那一天,运营可改;不早于截止时间那一天,跨度不限)
                               → 按**开奖日期**解析生效农历年映射(requireYearMapping:每条年界 startAt 也折成 UTC+8 日历日再比字符串,取 ≤ 中最新一条)
                                 快照生肖年/五行 + 所需审核人数 + **默认模板赔率(仅预填,运营可改)**
                               → **本命肖赔率跟本期生肖年走**(2026-09-13 战役「六合彩修复」T18,PRD 2026-09-11-lottery-benming-odds):
                                 模板按基准年(配置的生肖年字段,默认马)编;本期生肖年 ≠ 基准年时,快照前把特肖基准年↔本期年两格、
                                 连肖五档各自 `LX{n}:基准年`↔`LX{n}:本期年` **互换**(swapBenmingOdds,纯函数),其余格 / 玩法 / 限额 / 开关不动;
                                 同年原样拷。用互换不用重套默认值 —— 保住运营调过的赔率。已建期次不补(发布前建好的跨年草稿 / 排队期运营人工核一次)
                               → **漏配 fail-closed,三道闸**:① 早于所有年界 / 一条都没配 → 拒建(提示「补一条起点早于开奖日期的年界」,不按公历年点名);
                                 ② **开奖年 > 最后一条年界所在公历年 → 拒建**(年映射只有起点没有终点,不拦就会静默套上一年的映射);
                                 ③ **中间漏配一年 → 拒建**(D-223;**判据 2026-09-14 由补充 PRD year-mapping-gap 取代**):
                                   所取年界 P 之后还有下一条 N、**P→N 超过 385 天**(一个农历年最长)= 中间缺年,
                                   **且开奖日期离 P 不少于 353 天**(农历年最短,年界当天为第 0 天)→ 拒;没有 N 时维持「离 P 超过 385 天才拒」。
                                   如配了 2026 马年、2028 猴年漏 2027:2027-02-05 起全拒(真实羊年 02-06 起,多拒的一天是「判不准就拒」)。
                                   勘误:D-223 原判据「离 P 超过 385 天」漏掉缺年那一年的头约 30 天(收口关卡 G-1)。
                                   提示点名缺在哪两条年界之间。**历史开奖导入同一个函数、同样拒导**;
                               → **保存六合彩配置**(PUT /api/admin/lottery,仅当本次提交带了年界):相邻两条年界间隔不在 353–385 天 → 整份拒存,
                                 话术点名那一对(缺年 / 离得太近)。「默认赔率模板」页只提交 plays,不校验。判定与 ③ 共用 classifyYearMappingSpan;
                                 各档都说得出去哪补。⚠️ 副作用 PO 已接受:每年元旦起未配下一年即拒建。
                                 那一年**配了映射但五行为空** → 不拒建,回退系统默认五行 + 建期响应带 warnings(页面 message.warning 不自动消失 + 进审计)
                               ⚠️ 宽容版 resolveYearMapping(早于→最早一年;一条都没配→硬默认马年)**只留给**配置页展示与玩家侧快照缺格时的回退,那两处不能因没配就 500
确认赔率并开盘(publish)      → 校验本期赔率/限额完整(validateDrawPlays)→ 留痕 confirmedBy/At
                               → 无在售期 && openAt 已到 → OPEN;否则 SCHEDULED(排队)。**同一租户+彩种同时只卖一期**(advisory lock 串行化)
自动开盘(lottery-tick/后台)  → 上期封盘后,把最早该开的 SCHEDULED 顶上(openAt 优先,其次 closeAt);多期并存时 enforceSingleOpen 收敛(有注单的期不动)
投注 POST /api/lottery/bet   → 事务: OPEN && closeAt>now 复检 → assertUserActive → 赔率毫值快照入注单
                               → 一条 BET(USER −总额 / HOUSE +总额, reason lottery_bet)→ createMany 注单(复式共享 groupId)
                               连码/连肖/连尾服务端用 rules.expand* 展开组合(不信客户端注数),含 0 尾整注取含 0 档
撤单 POST …/cancel           → 注单 FOR UPDATE + OPEN&&未封盘复检 → ADJUSTMENT 退款(reason lottery_cancel)→ CANCELED
封盘                          → 调度器 lottery-tick(每分钟)OPEN→CLOSED(投注以 closeAt 实时判定为权威)→ 随即自动开下一期
修改期次(lottery.manage)    → 官方延期 / 排错(2026-09-24,PRD `2026-09-24-lottery-draw-reschedule`)。口径在纯层 `lotteryRescheduleSpec`,
                               服务 `rescheduleDraw`:彩种 advisory lock(与开盘同一把)→ 动作表前置 → `planReschedule` → 带状态条件 updateMany → 同事务审计 `lottery.reschedule`(改前改后)
                               可改项:草稿 = 期号/开盘/截止/开奖日期 · 待开盘 = 开盘/截止/开奖日期 · 投注中 = 截止/开奖日期 · 已封盘(未挂作废申请)= 开奖日期 + 可选截止
                               · 排期校验与建期共用 `checkDrawSchedule`(开奖日 ≥ 截止那天、开盘 < 截止);改了截止必须晚于现在
                               · 开奖日期换了生肖 / 五行年份:投注中 / 已封盘**一律拒**(已下注单的押中范围会变,PO 定 A1);
                                 草稿 / 待开盘按新年重拍 `mappings`、本命肖赔率旧年→新年对调(`swapBenmingOdds`),**待开盘退回草稿**、清赔率确认人
                               · **已封盘填了截止 = 重开投注**(CLOSED→OPEN,PO 定 C2):同一彩种此刻不能有别的期次在卖(锁内判);
                                 重开后玩家可继续下注、**也可撤单**(撤单判定本来就是「投注中且未到截止」)。**这是状态机里唯一一条倒着走的边**
                               · 延期**不发玩家站内信**(PO 定 B2);钱不动,账本无副作用
录入(lottery.enter)         → CLOSED→ENTERED, 录 6 正码(开出顺序)+ 特码, 7 号互异; 清空审核记录
审核(lottery.review, ≠录入人)→ 锁期次行复检 → 达 reviewersRequired 人则 updateMany(ENTERED→SETTLING)**并立刻返回**; 驳回→回 CLOSED 清号可重录
                               ⚠️ **本期挂着待确认的作废申请时,审核被拒**(两个动作意图矛盾);录号 / 驳回号码 / 到点封盘照常
                               ⚠️ **审核那一下不结算**(2026-09-11 T03,PRD §3.5 A5):它只置「结算中」,派彩交下面那条 lottery-tick 续跑
结算(lottery-tick 续跑, per-draw advisory lock)→ 循环取批 PENDING 直到无 PENDING(收进封盘窗口迟到注单;tick 里每次只给一批,见下「续跑」):
                               judgeBet 判中/输/和(内存里逐注算好结果与派彩)→ 注单状态抢占(PENDING→final)→ **本批内**逐用户聚合
                                 · 抢占 = **每批一条** `UPDATE "LotteryBet" … FROM unnest(注单 id, 结果, 派彩) … WHERE tenantId AND drawId
                                   AND status='PENDING' RETURNING id`(2026-09-18 战役「六合彩结算吞吐」T04 起;原来逐注一条 updateMany)。
                                   **只有取回的 id** 进派彩汇总、打码与逐注事件 —— 被别的调用先改掉的注单不在里面,不入账、不发事件
                                   (= 原来的「改到 0 行就跳过」);派彩额以十进制串进 SQL、库里 `::bigint` 转型;settledAt 以 UTC 串写,
                                   与期次 settledAt 逐毫秒相等
                                 · 锚 = 本批**实际改到**的该用户注单里**取批顺序**(`ORDER BY id`)最靠前的那张,中奖 / 和局分开求;
                                   只把 RETURNING 当集合用,**不依赖它的返回顺序**,也不在 JS 里比字符串求最小(库的排序规则与 JS 不同序时锚会变)。
                                   口径单源纯层 `lotterySettleBatchSpec.aggregateSettledBatch`
                                 · 中奖 PAYOUT(HOUSE→USER, reason lottery_win, 派彩=注额×赔率毫/1000)
                                 · 和局 PAYOUT(reason lottery_draw, 退本金)—— 与中奖分开两条,账变不混淆
                                 · 幂等键 `lottery-win|lottery-draw:{draw}:{user}:{本批该用户最早一注 id}`(2026-09-17 起带批次锚:
                                   一个玩家注单超过一批(300)且跨批都有派彩时,原来的三段式键两批相同,第二批永远撞唯一约束、期次卡在结算中;
                                   存量三段式分录不动,玩家钱包按前缀解析两种都认)
                               → recordWagering + vipXp + wageredPoints(WON/LOST 计,和局不计)→ emit bet.settled
                                 (彩票逐注事件:只给声明收它的订阅者写投递行 —— 今天只有 promo-executor,每注 1 行;见「事件投递:扇出按订阅者声明判定」)
                                 (T04 起**每批一次**批量写:`analyticsEvents.betSettledMany` —— 逐条过注册表校验(与单条出口同一个 `assertPayload`)
                                  → 一次 `createManyAndReturn` 落事件 → 按取回行自己的载荷调同一个 `fanOutTargets` → 一次 `createMany` 写投递行)
                                 批内逐注固定往返从每注 3 次降到每批 3 次;逐人入账与逐 (人 × 玩法) 打码不变
                               收尾:`finalizeDraw` 原子抢占 SETTLING→SETTLED,**同事务**发一条 `lottery.settled`(每期恰好 1 条);
                               抢占赢家随即对这条事件**即时投递**(`dispatchImmediate`,照充值 #170;失败或进程在这之前退出 → 15 秒一轮的批量投递兜底)
                               结算后效果**全部挂在这条事件的订阅者上**,结算收尾不再直调(实时返水 = `rebate-accrual` · 游戏挑战 = `promo-progress-draw`;
                               推广佣金 2026-09-17 起由 referral-daily 按 settledAt 归日次日结算,不在这里)
                               **中奖信 / 大奖标记 / VIP 定级 = 订阅者 `lottery-post-settle`(immediate)**(2026-09-18 战役「六合彩结算吞吐」T06b,PRD §3.5):
                                 原来由 settleDraw 在收尾后逐人串行直调、吞异常 —— 期次已标「已开奖」之后进程若重启,没做完的人永远不补;重跑会重发信。
                                 现在按期成组做,**重启能补、重试不重发**:
                                 0. 期次仍是「已开奖」才做,否则整条跳过(冲正只要求「已开奖」,兜底可能晚到几分钟 —— 不判就会冲正之后再发「恭喜中奖」)
                                 1. 一次读出本期(玩家, 状态)汇总;人群 = 有 WON/LOST 注单的玩家(只押和局的不进,与改前同口径)
                                 2. 中奖信(有中奖派彩的人,输家不发):每组(1000 人)一个事务 ——
                                    `SELECT … FOR SHARE` 锁期次行复判「已开奖」→ 写 `LotteryDrawEffect`(WIN_NOTICE)锚(`createManyAndReturn` + `skipDuplicates`,
                                    取回**实际新写**的人)→ 只对这些人 `createMany` 站内信。**锚与信同事务**:锚在 = 一定发过
                                    (冲正的状态抢占要这一行的写锁,会等正在发信的那一组提交;下一组复判看到已冲正就整组跳过)
                                 3. 大奖标记(派彩含和局退款过租户阈值的人,阈值口径单源 `risk.bigWinVerdict`):同样「共享锁复判 → 写 BIG_WIN 锚 + 同事务建风控标记」,
                                    提交之后再逐个通知运营(best-effort)。标记**不再有 10 分钟去重窗口**(锚兜住;窗口会把「开奖后在别的游戏中大奖」那条吞掉本期的)
                                 4. VIP 定级:一次读出参与玩家的经验与等级,内存算目标等级,只对要升级的人调 `materializeVipLevel`(它本身条件更新,幂等)
                                 中奖信文案逐字沿用改前(发件人「六合彩开奖」· 标题「{期号} 期开奖 · 恭喜中奖」· 正文开奖号码 + 到账金额),构造单源 `lotteryPostSettleSpec.winNotice`
                                 ⚠️ 上线过渡(**上线满 24 小时后的下一个发布删除**,见 roadmap 任务池):补漏回看 1 小时,旧代码结完、已直接发过信 / 报过大奖的期次会被再处理一次 ——
                                 该期一个锚都没有时,认出旧痕迹的人只补锚不再做(信:同人 · 旧发件人 · 旧标题 · 不早于本期 settledAt;
                                 标记:同人 · big_win · source = 本期彩种码 · 不早于 settledAt)
                                 失败信号:handler 抛错 → 投递行重试,5 次仍失败 → `failed`,服务状况页 `failedTotal`
作废 —— **两档,按状态分**(2026-09-11 战役「六合彩修复」T02;封盘后那一档 2026-09-20 T15 并入通用审批引擎,
        PRD `2026-09-18-funds-entry-and-internal-control` §3.5):
  草稿 / 待开盘 / 投注中       → `lottery.manage` 一个人直接作废(**必须填原因**,D-171)
                               **草稿 / 待开盘作废让出期号**(2026-09-24,PO 定 D1):同一事务里把 `issueSlot` 挪到同期号最大值 + 1,
                                 同一期号可重建;「作废前是不是开盘前」由**带 DRAFT/SCHEDULED 条件的那次写入**说了算(读完到写之间被自动开盘就走普通抢占、不让出)。
                                 投注中及封盘后作废的**不让出**(玩家注单 / 退款信里有这个期号)。作废审计带 `issueReleased`
  已封盘 / 已录号              → `lottery.manage` **发起** → 建一张 **`lottery.void` 审批单**(`lotteryVoidApproval.requestDrawVoid`)
                                 ⚠️ **固定开启**:这一类**不读租户审批总开关**,总开关关着也要另一个人批;
                                    人数可在审批设置里调高,**不能调成 0**(服务端拒);关总开关**不会**撤销它的在途申请
                                 **批准权限 `lottery.review`**(其余动作是 `approvals.review`)—— 六合彩复核员通常进不了审批待办页,
                                    所以**开奖管理页那组「确认作废 / 驳回作废」按钮保留**,改为调引擎;有 `lottery.review` 又进得了
                                    审批待办页的人在那里同样能批(按动作过滤的自然结果)
                               → **另一名 `lottery.review` 批准**(引擎闸①:不许自批)→ 执行器复检期次行(`FOR UPDATE`,仍要 CLOSED/ENTERED)
                                 复检不过(期间已被审核 / 结算 / 已作废)→ 这张单落 **FAILED** 并写明原因,**提交人收到站内信**,业务效果一点不发生
                                 中途可**撤回**(引擎的 `cancelRequest`,**只有提交人本人**)/ **驳回**(引擎的 `rejectRequest`,`lottery.review`,**不含提交人自己**)
                                 **7 天惰性过期**:过期后期次回到可发起状态,写 `approval.expired` 审计 + 通知提交人
                                 ⚠️ **与并入之前的两处差异**(PO 按 D-326 Q5 定):发起人不能再「驳回」自己的申请(改用撤回)· 申请会过期
                                 「这一期挂着申请吗」的唯一来源 = **未结(PENDING / EXECUTING)的 `lottery.void` 审批单**
                                 (`lotteryVoidRequests.ts`;`LotteryDraw.voidRequestedBy/At/Reason` 三列**已停止读写**,删列进 roadmap)
                                 ⚠️ **上线前若有在途作废申请**(旧三列非空的期次):本单**不做迁移脚本**,
                                    上线后它们不会出现在审批单里,那几期会重新变成「可发起」状态,**需要运营重新发起**
  两档共用同一段退款           → 分批退还全部 PENDING 本金(reason lottery_void,幂等键 lottery-void:{draw}:{user}:{本批该用户最早一注 id},2026-09-17 起带批次锚,理由同结算)→ VOIDED
                               (T04 起每批一条 `UPDATE … WHERE tenantId AND drawId AND status='PENDING' AND id = ANY(本批) RETURNING id`,
                                退款汇总与锚只对取回的 id、按取批顺序求,口径同结算:`lotterySettleBatchSpec.aggregateVoidBatch`)
                               → **每个被退款的玩家一条站内信**(期号 + 原因**原文** + 退回金额,best-effort;发信成功/失败人数进审计)
                               封盘后那一档的分录 metadata 带 `afterClose: true`(平台报表按它数「封盘后作废频次」,按期数)
                               **业务审计 `lottery.void` 与退款的原子抢占同一个事务**(2026-09-20 T15;两档共用那一条,路由不再写):
                                 退款是分批的,没有一个事务装得下全部退款 —— 承重的那一刻是**抢占为「已作废」**,抢不到就一分钱都不退。
                                 审计写不进去 → 抢占回滚 → 期次状态不变、注单不动、一分没退。
                                 那一条带:期号 · `afterClose` · 原因原文 · 本次会退几张注单 · (封盘后档)发起人 / 发起时间 /
                                 「**如果照常结算,庄家本期盈亏**」(已录号走 previewSettlement:投注合计 − 应派彩;未录号写「未录号,无法计算」)/ 封盘时间 / 作废时间。
                               > 站内信成功 / 失败人数只有事务提交之后才知道,所以由事务外尽力而为的 `lottery.void.note` 补(与整期冲正同一处理)。
                               ⚠️ 原子抢占**任何一档都不含 SETTLING**(那一档正在派彩,抢过来就是双付);单人档也不含 CLOSED/ENTERED(否则双人确认绕得过去)
结算后整期冲正(lottery.manage)→ SETTLED→REVERSED 原子抢占(advisory lock, 单事务):逐用户净额=Σ(本金−派彩)一条 ADJUSTMENT(reason lottery_reverse, allowNegative 赢家记负=欠款)→ 注单置 VOIDED(移出报表 GGR)→ 反转 XP/打码额(GREATEST(0,…))+ 推广返佣(旧逐局行按 roundId 冲回受益人 + 删 ReferralEarning, reason referral_reverse;2026-09-17 起的按天佣金结算后不追回,只计 referralLateAfterDailySettle)→ 期次聚合清零;事务后重算 VIP 等级 + **给每个参与的玩家一条站内信**(本金合计 / 派彩合计(含和局退回)/ 余额变动;净额为负加一句「后续充值会先抵扣」,**净额为 0 写「余额不受影响」**,不许写「本金已退回」)+ 实时返水**能自动核减的已自动核减**,只有存量计提行与该日已日结的那部分要人工,且只在真出现时才站内信提醒运营
续跑(lottery-tick, 每分钟)   → **这是结算的唯一入口**(2026-09-11 T03):原来它只当崩溃恢复用,审核那一下会同步结算完;
                               现在审核只置状态,派彩全走这里 —— 延迟通常一分钟内、最慢约两分钟(PO 定 Q-A3 = A);
                               更大的期次允许分几轮结完,以「持续有进展」为准(PRD 2026-09-17-lottery-settle-throughput Q4=A)
                               **结算阶段(2026-09-18 战役「六合彩结算吞吐」T05,PRD 同上 §3.4)** —— 每轮有预算、多期按批轮询:
                                 · 预算 30 秒(`SETTLE_BUDGET_MS`,tick 周期 60 秒的一半;调整前要在常量注释里写明依据的线上观测),
                                   **从结算阶段开始计时**,不含前面的封盘与开盘;用完就不再开新批,已开的批照常提交,剩下的下一轮接着结
                                 · 捞**全部** SETTLING 期次(不设上限:被上限挡在外面的期次排不上序、也判不了滞留),
                                   **一次**按 (租户, 期次) 聚合注单:最后结算时刻 + 待结注单数
                                 · ① 待结为 0、还没标已开奖的期次(上一轮最后一批恰好用完预算 / 进程在收尾前退出)**先全部收尾**:
                                   标已开奖 + 发 `lottery.settled` + 即时投递结算后效果(见上「收尾」),不算批、不占保底、不参与轮询
                                 · ② 其余按「最近一次进展时刻」升序,**每期每次只给一批**(`settleDraw` 的「最多结几批」= 1),一圈给完再从头给;
                                   每给一批之前查预算,**本轮第一批无条件**(否则预算小于「走到第一批」的耗时时一批都不结)
                                 · 某期刚结完最后一批(待结归 0)→ 紧接着收尾(不查预算),结完的期次不留到下一轮
                                 · 某期这一轮抛错 → `settleErrors` 计一次、留首例,本轮不再给它批(不占别人的预算)
                                 · 最近进展时刻 = max(该期注单 settledAt 的最大值, 期次 updatedAt);**排序与下面的滞留判据共用
                                   同一个函数**(`lotteryTickSpec.lastProgressAt`)。不能按 updatedAt 排:结算过程一行都不写期次,
                                   大期次的 updatedAt 永远最老,会永远排第一、小期次被饿死
                                 · 本轮固定开销(租户、打码配置、场馆归属)按租户缓存一份,所有批共用;场馆缓存是「租户 → (玩法码 → 归属)」两层,
                                   一轮多租户不串。场馆查库失败会被缓存一整轮,`venueResolveErrors` 对同一 (租户, 码) 每轮只记一次
                                 · 判定口径全在纯层 `src/lib/lotteryTickSpec.ts`(单测直接喂),`runLotteryTick` 只接线
                               summary 只报事实:`settleBatches`(批数,收尾不算)· `settledBets` · `drawsFinished`(本轮收尾的期数)·
                               `drawsLeft`(留待下轮)· `settleBudgetExhausted`(停下时还有期次没结完)· `resumed`(本轮捡到的结算中期数)
                               ⚠️ **滞留 = 结算中且 10 分钟没有进展**(按上面那个进展时刻;推翻 D-189 的「结算中超过 10 分钟」,
                               见 PRD 2026-09-17-lottery-settle-throughput §3.4 —— 分轮续跑下大期次跨好几轮、每轮都在推进,旧判据会误报),
                               本轮跑完之后数,进 summary 的 `staleSettling`,`cronDegraded` 据此亮黄灯并**分两种说法**:
                               本轮预算没用尽 = 「卡住」(有能力却没推进,多半每轮都在报错)· 用尽 = 「积压」(同时结算的期次太多、轮不到)。
                               这条任务推不动的表现是「后台一切正常、玩家奖金一分不到」,而 `settleErrors` 只数抛异常。
                               进展时刻里 `updatedAt` 那一半是一注没结时的兜底,成立的前提仍是 settleDraw 全程不写期次这一行(守卫钉着)
                               「等人」有两档,分开数(2026-09-13 T04):`staleClosed` = 封盘超 2 小时没录号(按 closeAt;2026-09-24 起官方延期、开奖日期晚于截止那天的期次,起算点平移到开奖日同一时刻,`lotteryTickSpec.closedStaleAnchor`,定时任务与租户服务状况页共用)·
                               `staleEntered` = 录完号超 2 小时没审核通过(按 enteredAt;驳回会清掉它)。两档各一句降级,补救动作都从动作表生成
                               结算里场馆归属查库失败按 100% 计入打码与经验(方向不变),失败次数进 summary 的 `venueResolveErrors`
                               (+ 首例 `venueFirstError`),非 0 亮黄灯;整期冲正同形失败进冲正返回值、审计与给运营的冲正站内信
                               周 / 月礼金的「本周期经验」重放(`periodXpByUser`)场馆解析失败同样计数,进 vip-weekly / vip-monthly 的 summary 与降级判据
配置保存(lottery.manage)      → 带「开奖审核所需人数」时,保存后按本租户启用中、有「开奖审核」权限的人数判一次(`reviewersShortfall`):
                               人数 > 有权人数 − 1(录号人不能审自己录的期)→ **照常保存**,响应带一句提示;不拦(T04)
```
> **「这一刻能做什么」只有一张表**(2026-09-11 T02):`src/lib/lotteryDrawActions.ts`(纯层,无 IO)按「状态 + 有没有待确认作废申请」给出允许的动作、各要什么权限、要不要第二个人。**三个消费方都读它** —— 期次管理 / 开奖管理两页的按钮 · 服务层每个动作入口的前置判断 · `cronDegraded.ts` 里 `lottery-tick`「封盘超 2 小时没录号」与「录号超 2 小时没审核」(T04)两条降级的补救动作文案。守卫 `test/lotteryVoidRequest.test.ts` 钉「每个等人动手的未结算状态都有一条**通往退款**的路」(**不认派彩** —— 派彩要外部开奖结果,官方延期 / 取消时那条路走不通,而那正是这条守卫存在的理由)。作废 / 冲正两封玩家信的文案模板也收在这个纯文件里(净额分档的措辞要能单测);中奖信的模板 2026-09-18 起随结算后效果搬进 `lotteryPostSettleSpec.ts`(三封信共用同一个入口名 `PLAYER_BETS_ENTRY`)。
>
> **打码/返水/XP 按玩法**计量,gameCode=`hk6:<play>`(2026-09-07~08 起返水与打码按场馆、XP 按有效投注系数;系数对六合彩按**彩种码**归并)(新增内置「彩票」分类 + `hk6:*` 前缀显式归类,`resolveCategory`)。开奖由**租户手动录入,平台不参与**(全部租户级数据,天然隔离)。日结返水/亏损返现/VIP 俸禄/后台报表/租户对比/仪表盘均加 `LotteryBet` 第三源(WON/LOST 按 settledAt 归期);风控频次 + 推广活跃加 `LotteryBet`(按 createdAt 行为口径);提现风控「充值后投注不足」(穿透)的已投注额 2026-09-13 起六合彩按有效注(撤单 / 作废不算,待开奖与和局照算)、自研只算已结算、三方扣回退款(按原注时间归窗,回查失败抛出 → 提现转人工),PRD `2026-09-13-withdrawal-pass-through-refunds`。
> **玩家展示与结算同读本期快照**(2026-09-11 战役「六合彩修复」T07,盘点 #5 玩家侧):玩家接口 `GET /api/lottery/draws` 的五行 / 生肖号码取**当前期** `LotteryDraw.mappings`(没有当前期时按「现在」走 `resolveYearMapping`,与建期同一个函数);近期开奖**每一期带自己的** `zodiacYear` 与 `drawDate`(生肖年取该期快照;快照缺键的老期按**该期自己的开奖日期**解析 —— `drawDate` 为空的存量期才退到它的 `closeAt` 那一天,绝不回退成当前期的年份),列表**按开奖日期倒序**(同一天多期按 `settledAt` 次级;T15 合并导入历史时用同一个键),玩家页头部「上期」特码生肖 / 近期开奖 / 历史开奖弹窗 / 路单家野肖逐期按它画。配置顶层单值 `wuxing` / `zodiacYear` 在玩家侧**已无读者**(后台赔率编辑器那两处标签另案)。组装口径在纯模块 `lotteryPlayerSpec.ts`,守卫 `test/lotteryPlayerSpec.test.ts`。`recent[].zodiacYear` 也是历史开奖导入要填的那一格。
> **号码下面显示「生肖/五行」**(2026-09-14 PO 定,如马年 11 = 猴/火):近期开奖每一期还带**自己那一年**的五行号码表 `recent[].wuxing`,与 `zodiacYear` 取自同一次 `mappingOfDraw`(快照 → 该期开奖日期解析),近期开奖与历史开奖弹窗两处逐球按它查(`lotteryRules.wuxingOfNumber`,查不到不回退默认表,显示「—」)。头部「上期」那一格仍只标特码生肖。**导入历史行的五行现算、不存**(PO 2026-09-14 选 A,`lotteryPlayerSpec.importedRowWuxing`):按那一行的开奖日期走 `requireYearMapping` 取此刻配置里当年的五行;那一年查不到 / 五行没填 / **算出的生肖年与该行快照的生肖年不同**(导入后改过年界)三种情况都给 null、显示「生肖/—」,不拿别的表顶上。接受的代价:运营改某一年的五行号码,已导入行的五行跟着变而生肖不变(生肖年是导入时快照)。
> **玩家页「不在卖」的三种阶段**(2026-09-17 PO 定):`GET /api/lottery/draws` 另返回 `nextDraw`(`nextScheduledDraw`:已确认赔率、排队等开盘的 SCHEDULED 期;**先取「已经该开」的,与 `openDueDraws` 共用同一个 where / 排序**,没有再取开盘时间最早的;DRAFT 不算)与 `currentDraw.drawDate`。没有当前期时赔率 / 生肖读**下一期的快照**,两者都没有才回退模板。玩家页按浏览器时钟分 open / closed / upcoming / idle(纯层 `lotteryPlayerPhase`),非 open 时投注区只读(idle 收起)、每 30 秒重取(标签页可见时),封盘与开盘时间到点各补取一次。**只读、不碰资金**:下注接口的收注判定不变(仍是 OPEN 且 closeAt > now)。
>
> **历史开奖导入**(2026-09-13 战役「六合彩修复」T15,PRD `2026-09-11-lottery-history-and-rules` §3.1 · D-218 · D-222):
> ```
> 开奖管理页「历史开奖」页签(写 = lottery.enter 或 lottery.manage;读 = 三种六合彩权限任一;接口同样复检)
>   预览  POST /api/admin/lottery/history {action:preview} → 逐行解析(期号 · 开奖日期 · 6 正码 · 特码,空格/逗号/制表符)
>         → 逐行 requireYearMapping(配置, 开奖日期):通过取生肖年 / 那一年没配 → 该行错误(原因用它那句话)→ 判重三类 → 只返回,不落库
>   导入  {action:import} → 事务 + 租户级 advisory lock → **重新解析、重新判重(不信预览)**
>         → 有任何错行整批不导(把新预览还给页面)· 全对 createMany → 审计 lottery.history.import(条数 + 期号范围)
>   编辑  PUT …/history/[id]  → 锁内重跑判重(排除自己)、按当前配置重算生肖年(新日期那年没配 → 拒)→ 审计 lottery.history.update(改前改后)
>   删除  DELETE …/history/[id] → 审计 lottery.history.delete
> 判重三类:期号 × 本批 / 已导入 · 开奖日期 × **已结算(SETTLED)**正式期次(作废 / 冲正那天可导入)· 开奖日期 × 本批 / 已导入(PO 2026-09-13 晚确认保留)
> 生肖年:与正式期次**同一个来源**(运营年份映射,requireYearMapping 严格版)。四种不通过(一条没配 / 早于最早年界 / 晚于最后配的那年 / 中间缺年 —— 判据见 `requireYearMapping`,2026-09-14 T30)都拒导。
>   **快照不回算**:导入 / 改日期那一刻算好存下,运营之后改年界已导入的行不变(与 LotteryDraw.mappings 同一处理);要纠正就逐条改日期或删了重导
> 玩家 GET /api/lottery/draws → recentSettled(30,**不改**)+ historyForPlayer(60)→ mergeRecentWithHistory:
>   同一开奖日期以已结算正式期次为准(导入那条不显示,后台标「已被真实期次覆盖」,同一个口径函数 settledDayCovers)
>   → 导入行按日期插入(正式期次之间先后不动)→ 取 30;导入行 settledAt 为空、zodiacYear 用快照
> ```
> **玩法规则**(2026-09-13 战役「六合彩修复」T16,PRD `2026-09-11-lottery-history-and-rules` §3.2 · D-163 · D-166):
> ```
> 六合彩配置页「玩法规则」页签(读写都要 lottery.manage;接口同样复检)
>   GET  /api/admin/lottery/rules → LotteryRuleDoc 原文(没有 = 空串)
>   PUT  /api/admin/lottery/rules {content} → ruleDocIntent:超 20,000 字(按码点)→ 400 说清多少 / 删多少
>        只有空白 → 删掉那一行(有行才留审计 lottery.rules.clear)· 否则 upsert(租户, 彩种)→ 审计 lottery.rules.save(改前 / 改后字数 + 全文)
> 玩家 GET /api/lottery/draws → 另带 hasRules(hasRuleDoc 只选 id,**不读原文**)→ false 时标题旁入口不渲染
>      点「玩法规则」→ GET /api/lottery/rules(租户取会话)→ content | null → 弹层三态(加载中 / 失败重试 / 空)
> 渲染:后台预览与玩家弹层同一个组件 LotteryRuleMarkdown(不渲染原始 HTML、不渲染图片、链接只放行 http/https/mailto)
> ```
> **规则不进下注 / 结算链路**:规则另存 `LotteryRuleDoc`,`api/lottery/bet`、`placeBets`、`loadLotteryConfig` 都不读它(`test/lotteryRuleDocReaders.test.ts` 点名钉着);无账本副作用。
> **账本效果:无**。不写 `LotteryDraw`、不碰 `lottery.ts`、不发事件;报表 / 仪表盘 / 平台报表 / 返水 / 风控**不读**这张表(`test/lotteryHistoryReaders.test.ts`),E2E `e2e-lottery-history` 钉「导入 / 改 / 删前后这些数一个不变」。解析、判重与生肖年口径在纯层 `lotteryHistorySpec.ts`(不内置春节日期表,D-222)。
> **注单号**(2026-09-10 T03):投注事务里 `createMany` 注单之后**同事务**发号,**一次提交一个号**(锚 = `groupId`,同组各注共享,D-107);发不出号整笔回滚,玩家看到「下注失败,请重试」。详见「注单号」一节。
文件:`src/lib/{lottery,lotteryRules,lotteryConfig}.ts`、`src/app/api/{lottery,admin/lottery}/*`、`src/app/lottery/[code]/*`、`src/app/admin/lottery/*`(开奖管理)、`src/app/admin/lottery-draws/*`(期次管理)、`src/app/admin/lottery-config/*`(六合彩配置)、`src/app/admin/lottery-bets/*`(注单)、`src/app/admin/lottery-exposure/*`(盘中敞口看板)、`src/app/admin/lottery-reports/*`(期次数据报表:总览 + 单期复盘子页;2026-09-17 重做,口径 `lotteryDrawReportSpec.ts`、取数 `lotteryDrawReport.ts`,只读无账本副作用)。判定纯函数在 `lotteryRules.ts`(17 单测)。

