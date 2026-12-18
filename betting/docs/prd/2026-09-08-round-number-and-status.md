# PRD · 注单编号与状态整改

> **状态**:**已批(PO 2026-09-10),定稿冻结**。(勘误 2026-09-10:此行原写「草稿,待 PO 批」,PO 批后一直没改,读到的人会以为还不能派单。)
> **定稿即冻结** —— 交付状态只看 `product-architecture.md` / `CHANGELOG.md`,进度看
> `docs/campaigns/2026-09-08-注单编号与状态/plan.md`。本文写**意图与口径**;每条改动的**落点取证**在各 task 单第 2、3 节。

## 元信息
- 编号/日期:2026-09-08 · 战役「注单编号与状态整改」
- 提出人 / 负责人:PO / 指挥官起草,执行会话按 task 单落地
- 定稿日期:待 PO 批
- 关联模块:游戏注单(后台)· 三方无缝钱包 ×2 · 自研引擎 · 六合彩 · 钱包流水(玩家)· AI 客服数据面 · 悬单报表(平台)
- 已裁决定(不重裁):草稿 §2 A–F、§5 G–K;战役裁决 D-102 ~ D-110(`plan.md` §3)。**本文引用编号,不复述理由。**

## 0. 关联与复用(防"另起一套")

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `playerNoSpec.ts` / `playerNo.ts`(玩家编号) | **复用推理** | 随机不自增 · 首位非 0 · 存字符串 · 密码学随机 · 撞号重试。注单号照搬这套口径,**不复用代码**(位数与日期前缀不同) |
| `pendingRoundsSpec.ts`(悬单判定纯层) | **扩展** | 「待结算」= 悬单判定;本 PRD 给它补供应商维度(D-105),平台悬单面板同受益。**不在读侧再拼一套** |
| `providerCapabilities.ts`(供应商能力表 + `providerRoundKey`) | **复用 + 扩展** | 三方「一局」的键就是它;供应商「结没结」的信号差异在这张表上表态 |
| `providerTxnNet.PROVIDER_TXN_TYPES` / `pendingRoundsSpec.ROLE_OF` | 复用 | SQL 状态 CASE 从登记表生成(`providerRoundsSql.ts` 已按此手法生成派彩 CASE) |
| `adminRoundSpec.ts` + `STATUS_TAGS` + `supportDataShape.settledOutcomeLabel` | 扩展 | 加 `ROUND_PENDING` / `ROUND_PENDING_OVERDUE` 两键;文案三处逐字同的守卫扩到新键 |
| `adminRoundSpec.PLAYER_NO_UNASSIGNED` 占位先例 | 复用 | 无号行显示占位,不塌行(e2e 夹具直插 `GameRound` 的 10 处、D-109 挡下注前的极端态) |
| `ledger.ts` 幂等纪律(ADR-21 约束 1) | 复用 | 发号在事务内:`createMany({skipDuplicates})` 判 count,禁 `create`+catch P2002 |
| `tenantScopeGuard` / `findOwnTx` 双作用域 | 复用 | 登记表带 `tenantId`;玩家侧查号 `tenantId + userId` |
| `/api/wallet/history` 单号回退链(`withdrawalId ?? depositOrderId ?? reference`) | 扩展 | 加一档「注单号」,放在 `reference` 之前 |
| `supportDataApi` 三源合并 + `{id}` 精确查 | 扩展 | id 查询改认注单号;`ProviderBetOrder`(第四张表)经锚关联,**不加列** |
| `scripts/playerno-backfill.ts` | 复用形状 | 回填脚本同款:幂等、分批、跑前打印量 |
| `docs/handover-deployment.md` §3 唯一约束两步 | **不适用**(D-102) | 新建整表不触发 `db push` 闸;T05 验证这一预期 |

## 1. 背景与问题

一笔注单今天有三套互相对不上的号(后台局号 = cuid;玩家钱包流水「单号」= `<游戏码>:<内部用户id>:<第几注>`,下注与派彩两行同号;三方给局号或交易号看运气),都不是给人用的,玩家端连局号都不显示 —— 「请提供单号」这条客服路径对玩家是断的。同时三方注单缺「待结算」档:下注到了、派彩没到,后台显示「已结算 · 输」,客服把在途说成输了。

## 2. 目标与非目标

**目标(可衡量)**
1. 三条业务线(自研 / 三方 / 六合彩)的每一笔注单有**一个 16 位注单号**。玩家可见面按线:自研 = 结算面板 + 钱包流水 + AI 客服;三方 = 钱包流水 + AI 客服(iframe 内无面板);六合彩 = 我的投注 + 钱包流水 + AI 客服。客服在后台注单页 / 六合彩注单页 / 360 抽屉 / AI 客服数据面**按同一个号查到同一笔**;
2. 三方注单多一档**「待结算」**,超过阈值另标「待结算 · 超时」;cryptogame 输局**不会**被误判为待结算;
3. 存量注单**全量回填**号,回填在任何量级上可分批、可重跑、可中断续跑。

**非目标(明确不做)**:合并六合彩页与游戏注单页(E)· 「待接单」「半赢/半输」(F)· 跨三源合并视图 · 动返水/返佣/报表的**金额口径** · 三方 iframe 内露号(对方页面,做不了)· 超时悬单自动作废(P-4 已否)。

## 3. 功能与规则

### 3.1 注单号(H · D-108)
- 形态 `YYMMDD` + 10 位随机 = 16 位,**存字符串**;随机位用密码学随机源(`crypto.randomInt` 类),禁 `Math.random`。
- `YYMMDD` = **租户时区**的下注日(与注单页日期口径 ADR-42 一致);回填取该笔的首笔 `createdAt` 换算。
- **展示**一律 `260908-1234567890`(纯层 `formatRoundNo`);**输入**(后台搜索框 / AI 客服 id 参数)剥掉非数字后按 16 位精确匹配(`parseRoundNo`);**不认部分匹配**(与 `looksLikePlayerNo` 同款:输了 8 位当关键字模糊查别的字段)。
- 位数与形态**定了就不能改**(已发出去的号不能变长),spec 文件头写同款警告。

### 3.2 载体(I · D-102 · D-107)
- 新表 `RoundNo`(名字由 T03 定,下同):`no`(PK,16 位串)· `tenantId` · `source`(`inhouse | provider | lottery`)· `anchorKey` · `userId` · `createdAt`。
- **唯一**:`no`(PK)+ `(tenantId, source, anchorKey)`。后者是幂等锚:同一笔注单再来一次(供应商重投 / 并发两笔同局 WIN)天然不发第二号。
- 锚:自研 = `GameRound.id`;三方 = `providerRoundKey`(一局一号,BET/WIN/退款多行共享);六合彩 = `groupId`(一次提交一号,同组各注共享;`groupId` 为 NULL 的历史注以 `LotteryBet.id` 为锚)。
- 三张业务表**不加列**;`ProviderBetOrder` 经 `(provider,userId,gameCode,roundRef)` 拼 `providerRoundKey` 关联。
- **跨表不重号在结构上不可能**(一张表一个 PK),不另造巡检。

### 3.3 发号(D-109)
- 纯层 `roundNoSpec.ts`(无 IO):`roundNoFrom(day, rand)` / `isValidRoundNo` / `formatRoundNo` / `parseRoundNo`;生产 `roundNoGen.ts` 注密码学随机。
- 分配 `roundNo.ts`(server-only):`ensureRoundNo(tx, {tenantId, source, anchorKey, userId, at})` —— 先按锚 `findUnique`,有则返回;无则生成号 `createMany({skipDuplicates})`,`count===0` 表示号撞了(或锚被并发抢先)→ 再按锚读一次,读到就用;都没有再换号,**最多 4 次,仍失败抛 `DomainError` 子类挡住下注**(PO 定 D-109)并写 `warn` 告警(失败必须有信号)。三方钱包据此回业务错误码不回 500 —— **每家按其错误码表选「拒绝且对方不无限重投」的码,派单附取证,不许猜**。
- **必须在同一事务里**、在幂等短路**之后**调用(重投的注不进这里)。
- 写入点表态(T03 逐处):自研 `engine.ts:149` 建局处发号;cryptogame BET 发号,WIN / ROLLBACK 按锚找,找不到也发(存量局第一次被摸到时补号);EliteHubz 同理(7 处);`cryptogameRecon.ts:351` 补录、`pendingRounds.ts:333` 人工作废:按锚找,找不到也发;六合彩 `lottery.ts:343` 建组处发号。

### 3.4 状态「待结算」(G · D-105 · D-110)
- 新键 `ROUND_PENDING`(「待结算」)与 `ROUND_PENDING_OVERDUE`(「待结算 · 超时」,黄)。两档分开:合成一档会让正常在途与真出事长得一样。
- **判据在 `pendingRoundsSpec` 纯层,按供应商维度**:
  - EliteHubz:有 `stake`、无 `closes`(WIN / REFUND / WINBACK / 未登记字面值含完结锚 `COMPLETE`)= 待结算;超过 `pendingRoundHours`(平台级默认 24h,不新开配置项)= 超时;
  - cryptogame:无 `closes` 且 `now ≤ roundSettleTime` = 待结算;`now > roundSettleTime` 仍无 `closes` = **已结算 · 输**(输局不发事件是对方结构,不是悬单;迟到的 WIN 到了再翻成赢,与今天一致)。**宽限 = 0、没有「超时」档** —— 到点没派彩就是输不是悬(审查 🔴-1:宽限给 24h 会让每笔输局在结算后一天内都显示待结算)。真丢了派彩的局由「结算缺口」面板度量。`roundSettleTime` 为 NULL 的历史行按 EliteHubz 规则;SQL 折叠取 `MAX(roundSettleTime)`;
  - 差异在 `providerCapabilities` 的能力表上表态(新字段,如 `settleSignal: 'closeEvent' | 'scheduledTime'`),读侧**不许 if 供应商名**。
- 自研无此档(`RoundStatus` 只有 SETTLED/VOID,下注派彩同事务):`statusAppliesTo('ROUND_PENDING*','inhouse') = false`,整源跳过。
- 后台注单页:状态列显示两档,筛选下拉各一项;SQL 侧的 CASE 从 `ROLE_OF` + 能力表生成,**不复用 `foldPendingRounds`**(它是内存折叠,有 5 万行上限);守卫钉「SQL 生成源 = `ROLE_OF`」。
- 平台悬单面板**同修**(同一纯层):cryptogame 到期输局不再列为悬单 —— **连带:它们不能再从悬单面板人工作废**(PO 已接受,D-112);面板文案写明「cryptogame 到点无派彩 = 输局,不在此表;疑似丢派彩看结算缺口面板」。
- **AI 客服三方注单的「结没结」切到我方账本判定**(D-111,T09):按 `ProviderTransaction` 折叠 + 同一份 `pendingRoundsSpec`,与后台对同一局给同一状态(守卫钉);不再读 `ProviderBetOrder.settleTime`(它每日拉取、滞后 ≤1 天),该表只再供注单明细字段。
- 词表(D-110):新档文案后台 / AI 客服逐字同(AI 客服「进行中」改「待结算」);六合彩词表保留;退款 / 冲正 / 作废各留其词,抽屉写明来源。

### 3.5 露出(K · D-106)
| 面 | 改法 |
|---|---|
| 自研结算面板 | `/api/games/[game]/play` 返回 `roundNo`,`GamePlay` 结算区显示(带分隔符 + 复制) |
| 钱包流水 | `getUserLedgerHistory` 关联注单号 —— **老行不改账本,每页按来源批量解析**:自研 `(game,userId,nonce)→GameRound.id`、三方 `metadata.{provider,game,roundRef}+userId→providerRoundKey`、六合彩 `reference lottery:draw:group→groupId`,再查登记表;三条各钉守卫。`/api/wallet/history` 回退链加一档;自研 `engine.ts` 的 `reference` 改为注单号(下注与派彩两行同号是**对的**,同一笔注单;单号列名从「单号」改「注单号」由 T07 定文案)。六合彩 `lottery:…` reference **不动**(它同时是幂等键) |
| 后台注单页 | 首列「局号」→「注单号」(B 已定首列);搜索框认号;详情抽屉里保留供应商原局号 / 交易号,并写明「局号 = 对方局号,缺则为交易号」(修 §3.3 第 2 条歧义) |
| 六合彩注单页 | 加「注单号」列(同组同号)+ 搜索框(今天没有任何 id 列与搜索) |
| 用户 360 抽屉「三方注单明细」 | 加「注单号」列(`Profile360Drawer.tsx:119-155` 读 `ProviderBetOrder`,经锚关联)—— 第 7 个露出面 |
| 后台三方行的 SQL 折叠 | join 登记表要在 SQL 里再拼一遍 `providerRoundKey`;守卫喂真实行形状断言 **SQL 键 === JS 键**(已知边缘:`gameCode` NULL/空串) |
| AI 客服 | `supportDataApi` 的 `id` 参数认注单号(剥分隔符 → 按登记表锚 → 三源);输出字段 `roundNo`,原 cuid `id` 保留一版以免对方平台断(`/api/integrations/support/data` 是对方平台读的);`supportDataShape` 状态词同步;**三方状态判据换源到我方账本(T09,D-111)** |
| 六合彩玩家页 | `/api/lottery/bets` 返回 `roundNo`,页面显示 |

**每一处只显示号,不显示内部用户 id**(修 §3.3 第 4 条)。

### 3.6 回填(J)
- `scripts/roundno-backfill.ts`(`npm run roundno:backfill`):**跑前打印**三线各多少行 / 局 / 组;cursor 分批(500);幂等(锚已有号跳过);中断续跑 = 重跑。
- 三方按 `providerRoundKey` 折叠,一局一号;历史行 `roundRef` 空的按 `txRef`(与 `providerRoundKey` 一致)。
- 顺序:代码发出 → 跑回填(登记表建表由 CI `db push` 完成,**无人工 SQL**;T05 验证 `db push` 末行是「in sync … Done in」)。
- 交接文档「漏了会静默失效」那节登记回填(与 `playerno:backfill` 同列)。

### 3.7 角色视角
- 玩家:看到自己每笔注单的号(4 处),只能查自己的;
- 租户运营 / 客服:两张注单页按号查、抽屉看来源原号;
- 平台:悬单面板判据修正;跨租户按号查(`tenantId=null` 视角)。

## 4. 验收标准
- [ ] **A 号**:任一线下一注 → 登记表新增一行;同一笔重投 / 并发 → 仍一行;号 16 位、首 6 位 = 租户时区下注日、后 10 位非 `Math.random`(守卫红)。
- [ ] **B 唯一**:模拟撞号(注入固定 `rand`)→ 换号重试;连撞 4 次 → 抛业务错误、下注失败、账本零变动(事务整体回滚)。
- [ ] **C 待结算**:EliteHubz 有 BET 无下文 → 「待结算」;>24h → 「待结算 · 超时」黄;来了 WIN/COMPLETE → 恢复赢输判。cryptogame 有 BET 无 WIN 且未到 `roundSettleTime` → 「待结算」;到了仍无 WIN → 「已结算 · 输」(**不是**待结算)。自研永远不出现这两档。平台悬单面板对 cryptogame 到期输局不列。
- [ ] **D 文案同源**:`STATUS_TAGS` 与 `settledOutcomeLabel`/AI 客服对同一状态逐字同(含新档);六合彩词表原样。
- [ ] **E 露出 6 处**(§3.5 表逐处一条,**须开浏览器**):自研结算面板 · 钱包流水 · 后台注单页首列+搜索 · 六合彩注单页列+搜索 · AI 客服接口按号查得到且回 `roundNo` · 六合彩玩家页。展示一律带分隔符;搜索输入带不带分隔符都能查。
- [ ] **F 隔离**:租户 A 的客服按 B 的号查 → 查不到;玩家按别人的号经 AI 客服查 → 查不到。
- [ ] **G 回填**:跑前打印数量;中途 kill 再跑 → 无重复、无遗漏;重跑零新增;回填后后台按号查得到老注单。
- [ ] **H 部署**:CI `db` job 末行为「in sync … Done in」(真建了表),无人工 SQL;交接文档登记回填。
- [ ] **I 无号行不塌**:e2e 直插 `GameRound` / `ProviderTransaction` / `LotteryBet` 的行都显示占位「编号未分配」,三线各一条。
- [ ] **L AI 客服同源**:同一三方局,AI 客服接口与后台注单页给出**同一个状态**(待结算 / 待结算·超时 / 已结算·赢输 / 已退款),四档各一条,cryptogame 与 EliteHubz 各一组。
- [ ] **K 老流水行**:回填后,改动前产生的自研 / 三方 / 六合彩钱包流水行都显示出注单号(三条解析各一条)。
- [ ] **J 血缘**:改 `engine.ts` reference 后,返佣 / 返水 / 奖金幂等锚零影响(它们不读该 reference,T07 逐个 grep 取证)。

## 5. 影响模块 / 改动点(落点取证在 task 单;这里列层)
- [ ] 数据模型:新表 `RoundNo`(§3.2)→ generate + **双库 db push**(先确认 `schema.prisma` 无他人在途)· `providerCapabilities` 能力表加结算信号字段 · `data-model.md` · `change-map.md` 补「注单」行 —— T03
- [ ] 服务:`roundNoSpec` / `roundNoGen` / `roundNo`(T01·T03)· `pendingRoundsSpec` 供应商维度(T02)· `adminRoundSpec` 新键 + 解析号(T02·T06)· `adminRoundList` / `providerRoundsSql`(T02·T06)· `engine.ts` / 两 wallet / `lottery.ts` / `cryptogameRecon` / `pendingRounds` 写入点(T03)· `supportDataApi` / `supportDataShape`(T02·T08·**T09 换源**)· `ledger.getUserLedgerHistory`(T07)
- [ ] 接口:`/api/games/[game]/play`(T07)· `/api/wallet/history`(T07)· `/api/admin/rounds`、`/api/admin/lottery/bets`(T06)· `/api/lottery/bets`(T08)· AI 客服数据接口(T08)
- [ ] 后台 UI:`admin/rounds/RoundsTable` + 抽屉(T02·T06)· `admin/lottery-bets`(T06)· `components/admin` `STATUS_TAGS`(T02)· 平台 `PendingRoundsPanel` 文案(T02)
- [ ] 玩家 UI:`games/[game]/GamePlay`(T07)· `(member)/wallet/WalletClient`(T07)· 六合彩玩家页(T08)
- [ ] 权限:无新 key(查号沿用各页既有权限)
- [ ] 导航:无
- [ ] 连带:`STATUS_TAGS` 新键 → 筛选 zod / `isRoundStatusFilter` / `statusAppliesTo`;能力表新字段 → `test/providerCapabilities` 逐供应商表态;`retiredMechanisms` 不涉及;`features.gen.py` 加行 + `npm run features`
- [ ] 脚本 / 运维:`scripts/roundno-backfill.ts` + `package.json`(T04)· `handover-deployment.md`(T04)· 发布说明 ×2(D-104,T05)
- [ ] 文档:`product-architecture.md` · `flows.md`(发号进下注链路)· `modules.md` · `knowledge-base-player.md`(状态词那行归 **T02**,单号两行归 T08 —— 两次发布之间 AI 不能拿旧词说话)· `CHANGELOG.md`(每单)

## 6. 数据 / 隐私 / 合规
- 号不含用户信息,日期前缀不泄露规模(随机位才是身份);玩家界面**不再**印内部用户 id。
- 按号查一律租户作用域 + 玩家侧 `userId` 双作用域;号可预测性靠密码学随机源(守卫)。
- 无密钥、无 KYC、无地理约束变化。

## 7. 风险与回滚
- **资金**:发号失败挡下注(D-109)—— 事务整体回滚,零资金变动;三方回业务错误码而非 500,避免对方无限重投。
- **判据翻面**:cryptogame 规则写反的形态是「输局全部待结算」,验收 C 两组用例直接钉。
- **回填量级未知**(Fly):分批 + 可中断,跑前先看数量;失败只影响「老注单没号」,不影响资金。
- **回滚**:新表可删、三张业务表未动、`reference` 改动只影响玩家流水显示;`providerCapabilities` 新字段有默认值。号一旦露给玩家不可变 —— 所以形态在 T01 定死后不再改。

## 8. 测试要点
- 单测:`roundNoSpec`(形态 / 日期 / 分隔符往返 / 夹紧)· `pendingRoundsSpec`(两供应商 × 到期/未到期 × 有无下文)· `adminRoundSpec`(新键筛选与整源跳过)· 守卫:`Math.random` 扫描 · 文案三处逐字同 · SQL CASE 生成源 · 能力表逐供应商表态 · `supportDataShape` 三源。
- E2E(`betting_test`):三线各下一注拿号 · 三方重投不发第二号 · 并发两笔同局 WIN 一号 · 撞号重试与 4 次挡注 · 回填中断续跑 · 按号查隔离。
- **实机**(须开浏览器):§4 E 六处 + 后台两页状态列与筛选 + 昼夜两模式(玩家端)。

## 9. 定稿前自查
- [ ] 正确性/资损:发号在幂等短路之后、事务之内,失败整体回滚;重投 / 并发路径各有用例。
- [ ] 与既有重叠:§0 表每个「复用」都指向真实文件;待结算判据只在 `pendingRoundsSpec` 一处。
- [ ] 改动点连带:新状态键的筛选 / zod / 标签 / AI 客服 / 知识库五处都在 §5。
- [ ] 边界/失败/隔离:无号行占位;跨租户查号拒;号解析剥分隔符后严格 16 位。
