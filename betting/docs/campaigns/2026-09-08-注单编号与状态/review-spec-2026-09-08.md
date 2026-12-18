# 需求审查 · 注单编号与状态整改(2026-09-08,指挥官)

> **审的是什么**:本战役**没有 PRD 文件**(`docs/prd/` 里最近的一份是相邻的
> `2026-09-07-rounds-columns-drawer.md`,那是 A–D 那批)。所以审的是**战役令草稿 §2–§6 + `plan.md`**
> 这份事实上的需求说明。按 CLAUDE.md「跨 ≥3 层必须先 PRD」,派开发单前还要一份正式 PRD ——
> **本审查就是它的输入**;PRD 起草后仍要 PO 批(协议 §8.6 硬停点)。
>
> **每条都附取证**。分档:🔴 = 不解决就派单必返工 · 🟡 = 要 PO 定(产品判断 / 范围 / 真金)·
> 🟢 = 指挥官可定,写进任务单即可。**§2 与 §5 已裁的决定一条不重裁**;下面凡是碰到它们的,
> 都是「已裁项缺了一个实现前提」,不是「重新发明」。

## 0. 结论先行

| 档 | 数 | 一句话 |
|---|---|---|
| 🔴 | 2 | ① **P0 照 G 原样接线,会把 cryptogame 每一笔输局都显示成「待结算」并在 24 小时后标黄**;② 三方与六合彩「一个号对应几行」的粒度没定,登记表建不出来 |
| 🟡 | 5 | 露出面比 K 写的多两处(AI 客服 + 六合彩玩家页)· 16 位号进 Excel 会被吃掉末位 · 发号失败挡不挡下注 · 三方玩家没有结算面板 · 词表定稿 |
| 🟢 | 13 | 事务内发号写法 · 10 个写入点逐处表态 · 日期取租户时区 · 回填锚定义 · 隔离 · 文档面 · 等 |

**审完的总判断**:方向对,决定齐,但**状态那一档(P0)有一条实现前提草稿没写,照原样做会把 bug 翻个面**;
编号那一档(P1)的载体粒度要先定,否则 T03 的 schema 写不出来。这两条解开之后,其余都能落进任务单。

---

## 1. 目标与达成判据

**判据 ①「玩家看到的号,客服在一个框里查到同一笔」** —— 可测,但「客服」有两个:人工客服(后台注单页)
与 **AI 客服**(`supportDataApi`)。今天 AI 客服给玩家报的「单号」是各表的 **cuid**,按 cuid 查:

```
src/lib/supportDataApi.ts:421   const idWhere = f.id ? { id: f.id } : {};
docs/knowledge-base-player.md:924  | 单号 xxx 那笔怎么回事 | 按单号精确查(只能查这位玩家自己名下的单)
```

不改它,战役结束后玩家从 AI 客服拿到 cuid、从钱包流水拿到注单号,人工客服只认后者 ——
**一套东西两个号,正是本战役要消灭的形态**。→ 见 🟡-1。

**判据 ②「不再把还没结算显示成已结算·输」** —— 可测,但**在 cryptogame 上按 G 原样做会变成
「把输显示成待结算」**。→ 见 🔴-1。

## 2. 🔴 阻塞项

### 🔴-1 · cryptogame 全输局没有任何「下文」事件 —— 按 `pendingRoundsSpec` 判,每一笔输局都是悬单

草稿 §3.2 / §4 P0 要求「判定必须复用 `pendingRoundsSpec`」。那份纯层的判据是:有 `BET`、无 `WIN/REFUND/WINBACK/完结锚` = 悬单。
而 cryptogame **输局不发任何事件**:

```
src/lib/providerRoundGapSpec.ts:15   于是全输局天然没有终结事件,返佣一分不计。
src/lib/providerRoundGapSpec.ts:134  cryptogame: '结构性暴露:整局结算事件只在派彩路径里发,全输局天然没有'
src/lib/pendingRoundsSpec.ts  ROLE_OF = { BET:'stake', WIN:'closes', REFUND:'closes', WINBACK:'closes', ADJUST/CREDIT:'openEnded' }
grep -n "cryptogame\|roundSettleTime" src/lib/pendingRoundsSpec.ts src/lib/pendingRounds.ts   → 零命中
```

**后果**:今天 cryptogame 的输局显示「已结算·输」(碰对的);接线后全部变成「待结算」,24 小时后**全部标黄**,
一页里永远黄着的行会让整页没人看(G 自己写的理由)。这不是把 bug 修掉,是把它翻个面。

**它同时暴露了一个存量问题**:平台侧「悬单」面板(T09,2026-09-06)用的是同一份纯层,
按同样的逻辑,cryptogame 每一笔 24 小时前的输局**今天就在那张表里**(本机测试数据少,没人撞到)。
数同类:修在纯层,两个消费方一起好。

**cryptogame 有自己的「结没结」信号**:`ProviderTransaction.roundSettleTime`(建局即排定、下注时确定、
后续不变,`prisma/schema.prisma:1005-1010`)。判据应是:
- cryptogame:无 `closes` 且 `now ≤ roundSettleTime`(+ 阈值宽限)= 待结算;`now > roundSettleTime` 仍无 `closes` = 已结算·输;
- EliteHubz:有独立完结锚 `COMPLETE`,维持现有 24 小时判据;
- 供应商维度的差异走 `providerCapabilities` 那张能力表表态(它已经按 provider 区分 `multiWinPerRound` 等),**不在读侧 if 供应商名**。

**这条不改 G 的结论**(单独一档 + 超时标黄 + 24 小时阈值),只补 G 缺的那个前提:「有没有下文」在两家供应商上的信号不同。
**归宿**:T02 的核心条款;`pendingRoundsSpec` 加 provider 维度判据 + 单测(喂 cryptogame 输局 + 过期 / 未过期两组)。
执行会话开工先在 `cryptogame/wallet.ts` 复核「输局确实不来 `/win`」(文档说的是事实,但要在钱包代码上再看一眼)。

### 🔴-2 · 「一个号对应几行」在三方与六合彩两条线上都没定,登记表的锚写不出来

D-102 定了号存登记表、一行指向「哪条线 + 哪个锚」。锚是什么,自研清楚(`GameRound.id`),另两条不清楚:

| 线 | 一行 = | 「一笔注单」= | 取证 |
|---|---|---|---|
| 三方 | 一笔钱(`txRef` 幂等键) | **一局**(1 BET : N WIN),折叠键 `providerRoundKey` | `schema.prisma` ProviderTransaction 注释;`providerCapabilities.ts:167` |
| 六合彩 | 一注 | **一次提交**(`groupId`,复式一组)—— 而**钱包流水一行 = 一次提交**(`reference: lottery:${drawId}:${groupId}`) | `src/lib/lottery.ts` 343 附近;`LotteryBet.groupId` |

三方按局没有争议(§5 I 的意图就是这个)。**六合彩要定**:按注发号,钱包流水那一行要显示 N 个号;
按提交发号,后台六合彩注单页同组 N 行同号(与三方一局多行同形)。→ 🟡-2 交 PO,推荐按提交。
**归宿**:定完写进 T03 的 schema 设计(锚 = `source + anchorKey` 唯一;三方 anchorKey = `providerRoundKey`,六合彩 = `groupId`)。

## 3. 🟡 要 PO 定的

### 🟡-1 · 露出面比 K 多两处:AI 客服、六合彩玩家「我的投注」

K 定了「结算面板 + 钱包流水」。取证发现还有两处玩家会拿到「单号」:

```
src/lib/supportDataApi.ts:487-503   AI 客服给玩家的 id = GameRound.id / ProviderBetOrder.id / LotteryBet.id(三个 cuid)
src/app/api/lottery/bets/route.ts:25  玩家六合彩「我的投注」返回 id: b.id(cuid)
```

不纳入的形态:AI 客服说「你的单号是 cmryvs3gq…」,人工客服说「请给我 16 位注单号」。
**推荐纳入**(AI 客服 = `supportDataApi` 的 id 查询与输出字段改认注单号;六合彩玩家页露号)。这是范围扩大,PO 定。

### 🟡-2 · 六合彩按「一次提交」发号,还是按「一注」

见 🔴-2。**推荐按提交(`groupId`)**:与三方「一局一个号」同构;钱包流水一行一号;客服查到一组,
组内每注在后台六合彩注单页各自一行、同号。被否掉的「按注」:钱包流水一行要塞 N 个号,而复式一次可以几十注。

### 🟡-3 · 16 位号会被 Excel 吃掉末位

H 定了 `YYMMDD + 10 位 = 16 位`。两个上限:JS 安全整数 2^53 ≈ 9.007e15(要到 2090 年 `YY=90` 才超,可忽略);
**Excel 只保留 15 位有效数字**:`2609081234567890` 粘进表格变成 `2609081234567890` → 显示 `2.60908E+15`、末位归零。
产品本身没有导出(`grep -rni csv src/app/admin/rounds/` 零命中),但客服 / 运营手工复制进表格是常态,
而「抄错一位就查不到」正是 `playerNoSpec` 口径 ② 防的那类事。

三个选项:
- **(a)存 16 位、展示带分隔符 `260908-1234567890`,搜索框剥掉分隔符**(推荐:Excel 当文本、人念有停顿、H 的位数与结构不变);
- (b)改 15 位(`YYMMDD` + 9 位):每日 10 亿个号,10 万日活 × 100 注/日时日末单次撞号率 ≈ 1%,重试兜得住,但 H 要改;
- (c)维持 16 位纯数字,文档写明「进表格要设文本格式」(靠人记得,不推荐)。

### 🟡-4 · 发号连撞 N 次失败,挡不挡下注(真金 / 可用性)

`playerNo` 的先例是撞 4 次就抛错(注册接口 500)。注单号长在**下注事务里**:三方钱包回 500 → 供应商重投;自研 → 玩家下注失败。
**推荐:不挡** —— 号是身份不是资金;重试 4 次仍撞就**降级为无号 + `warn` 告警**,列表显示「编号未分配」占位
(`adminRoundSpec.PLAYER_NO_UNASSIGNED` 已有同款先例),回填脚本可重跑兜底。
被否掉的「挡」:拿资金可用性换标识完整性,而撞 4 次的概率在每日 10¹⁰ 空间里实际不可达 —— 挡住的只会是别的故障。

### 🟡-5 · 三方游戏的玩家**没有结算面板**(iframe),K 的「结算面板」只覆盖自研

三方玩家只能在钱包流水看到号。不是缺陷,是知情项:K 的两处露出在三方线上只剩一处。PO 知情即可,不用改决定。

### 🟡-6 · 词表定稿(草稿 §4 P2 交指挥官出方案、PO 定)

今天**三套**词并存(取证 `supportDataShape.ts:259-290` + `components/admin/index.tsx:129`):

| 处 | 赢 | 平 | 输 | 未结 | 退 | 废 |
|---|---|---|---|---|---|---|
| 后台 `STATUS_TAGS` | 已结算·赢 | 已结算·平局 | 已结算·输 | (无) | 已退款 | 已作废 |
| AI 客服·三方注单 | 已结算·赢 | 已结算·平局 | 已结算·输 | **进行中** | — | — |
| 六合彩(双端) | 已中奖 | **和局退款** | 未中奖 | 待开奖 | 已撤单 | 期次作废退款 |

**方案**:① 新档统一叫**「待结算」**,后台与 AI 客服逐字同(`settledOutcomeLabel` 那条守卫扩到它);AI 客服的「进行中」改掉;
② 六合彩词表**保留不并**:「和局退款」与「平局」不是同一件事(前者退本金,后者派彩=投注),硬统一会说错话;「待开奖」≠「待结算」(开了奖还要结);
③ 退款族三档(退款 / 冲正 / 作废)各自的来源不同,词各留,但抽屉里写明来源。
PO 定稿这三条。

## 4. 🟢 指挥官可定,写进任务单

| # | 角度 | 发现(取证) | 落法 |
|---|---|---|---|
| G1 | **事务** | 发号在下注事务里;`create`+catch P2002 会 ABORT 整个事务(ADR-21 约束 1,`docs/decisions.md:226`) | 登记表用 `createMany({skipDuplicates})` 判 `count` / `ON CONFLICT DO NOTHING`;登记表**双唯一**:号 PK + `(source, anchorKey)` unique —— 后者让幂等重投、并发两笔同局 WIN 都天然不发第二号 |
| G2 | **写入点覆盖** | 三方写入点 **10 处**不是 2 处:两个 wallet 7 处 + `cryptogameRecon.ts:351` + `pendingRounds.ts:333`(`grep -rn "providerTransaction.create" src/`) | T03 逐处表态:BET 路径「按锚找,没有才发」;WIN/退款/补录/作废「按锚找,找不到也发」(存量局第一次被摸到时补号) |
| G3 | **自研无待结算** | `RoundStatus` 只有 `SETTLED / VOID`(`schema.prisma:1383`),下注与派彩同一事务 | `statusAppliesTo('ROUND_PENDING','inhouse') = false`,整源跳过(与已作废/已退款同形) |
| G4 | **SQL 与纯层** | 注单页状态筛选在 SQL 里做(`providerRoundsSql.ts:56-61,103`),而 `foldPendingRounds` 是内存折叠 | 共享的是**角色登记表 `ROLE_OF`**,SQL 从它生成 CASE(与 `PROVIDER_TXN_TYPES` 生成 payout CASE 同一手法),不复用 fold 函数;守卫钉「SQL 生成源 = ROLE_OF」 |
| G5 | **日期部分时区** | 注单页日期按租户时区(ADR-42) | `YYMMDD` 取**租户时区**的下注日;回填按该局第一笔 BET 的 `createdAt` 换算。我选它因为客服对着注单页看,两边同一天 |
| G6 | **回填锚** | 三方历史行 `roundRef` 可空 → `providerRoundKey` 已处理(`?? txRef`) | 三方按 `providerRoundKey` 折叠、一局一号;六合彩按 🟡-2 定的粒度;跑前打印三线各多少行/局;cursor 分批 500;幂等 = 有号跳过,中断续跑就是重跑 |
| G7 | **隔离** | 新表要过 `tenantScopeGuard`;租户客服只能查本租户,平台可跨 | 登记表带 `tenantId`;查号函数收 `tenantId`(平台侧 `null` = 跨);玩家侧只能查自己(`userId` 双作用域,与 `findOwnTx` 同形) |
| G8 | **随机源** | H 要求密码学随机 | `roundNoGen` 用 `crypto.randomInt` / `getRandomValues`;守卫扫 `roundNo*` 文件不许出现 `Math.random`(先证伪) |
| G9 | **血缘·钱包流水** | `JournalEntry.reference` 14 个文件读;资金锚**不用**它(rewards / referrals / deposits 各有自己的 reference 或 idempotencyKey),自研那条 `<game>:<userId>:<nonce>` 只到 `getUserLedgerHistory → /api/wallet/history → WalletClient`(`route.ts:69` 回退链 `withdrawalId ?? depositOrderId ?? reference`);无测试钉格式 | T07 改 engine 的 `reference` 为注单号安全;`history/route.ts` 的回退链加一档「注单号」;六合彩那条 `lottery:…` reference **不动**(它同时是幂等键,`lottery.ts:15`) |
| G10 | **第四张表** | `ProviderBetOrder`(对方拉回来的注单,`schema.prisma:1053`)是 AI 客服三方注单的数据源,不是 `ProviderTransaction` | 查号走登记表 → 锚 → 两张表都能到;`ProviderBetOrder` 经 `(provider,userId,gameCode,roundRef)` 拼 `providerRoundKey` 即可关联,**不给它加列** |
| G11 | **AI 客服守卫** | `test/supportDataShape.test.ts` 钉「三源」;`STATUS_TAGS` 与 `settledOutcomeLabel` 逐字同的守卫已在 | 新档进两处 + 守卫扩;知识库 `471`「投注/交易记录里能看到全部三个来源」与 `924` 那行同步 |
| G12 | **文档面** | `docs/change-map.md` 里**没有**注单条目(`grep 注单 docs/change-map.md` 零命中);`data-model` / `flows` / `features.gen.py` / `handover`(回填是一次性动作 → 「漏了会静默失效」那节)都要动 | 各任务单第 3 节列全;T04 负责 handover;T03 负责 data-model + change-map 加「注单」一行 |
| G13 | **D-102 勘误** | 我上一轮说「生产库人工动作 0 次」—— **只对 SQL 成立**。`npm run roundno:backfill` 是一次性人工动作,与 `playerno:backfill` 同类 | plan.md D-102 措辞改为「人工 SQL 0 次;回填 1 次(登记进交接文档)」;T05 验的是前者 |

其余核过、无问题的角度(不展开):性能(每注 +1 插入,PK + 唯一索引,可接受;回填分批)· 六合彩后台页**没有任何 id 列也没有搜索框**
(`LotteryBetsClient.tsx:79-85`)→ 进 T06 范围(E 说分页保持,不说不加列)· 三源守卫(本战役不新增聚合,查号是新读路径,四源都认)·
号露给玩家后**不可变、位数不可改**(与 `PLAYER_NO_LEN` 同款警告写进 spec 头)· e2e 夹具 10 处直插 `GameRound`(无号行要能显示占位,不能塌)。

## 5. 对 plan.md 的连带修改(PO 批这份审查后我来改)

1. D-102 措辞按 G13 勘误;
2. T02 条款加 🔴-1(provider 维度判据 + 纯层单测 + 两个消费方);
3. T03 加 🔴-2 定稿后的锚定义、G1 事务写法、G2 十处表态、G7 隔离;
4. T06 加六合彩注单页「注单号列 + 搜索框」;
5. 🟡-1 若纳入:T07 加 AI 客服(`supportDataApi`)与六合彩玩家页两处,或拆成 T08(触碰面 `src/lib/supportData*` 与 T07 不交,可并行);
6. 新增裁决:🟡-1 … 🟡-6 各一条 D-NN(编号当场重取)。
