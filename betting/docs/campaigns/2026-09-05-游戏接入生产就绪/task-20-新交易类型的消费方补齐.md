# task-20 · 收回派彩之后,亏损返现与营销净额都还按「玩家赢了那笔钱」在算

> 战役 plan 的 **D-34**。**这是一整类,不是一条** —— T06 自己数出了返佣那一处,指挥官核实时又数出两处。
> 三处方向都是**少发**、且今天全部潜伏(EliteHubz 至今零真实流水),**但上真钱之前必须清**。

## 1. 背景

T06(提交 `1b22637`)让 EliteHubz 能退钱了,同时给 `ProviderTransaction.type` **新增了两个字面值**:

| 新值 | 含义 |
|---|---|
| `WINBACK` | **收回已派出的彩金**(取消整局 / Unsettle / Resettle 时)。不能复用 `REFUND` —— 那是退还本金,方向相反 |
| `ADJUST` | 对方直接调账(负数扣、正数走无锚闸) |

而**按 `type` 聚合的消费方是一整片**。指挥官逐个核过(`grep -rn "providerTransaction" src/lib src/app src/integrations` → 20 个文件,15 处按 type 过滤):

**不受影响、不要改的 8 处**(只按 `BET` 过滤 —— 那是**营业额口径**,收回派彩不是下注):
`profile360.ts:116` · `recentGames.ts:42` · `rebateAccrual.ts:191` · `risk.ts:254` · `risk.ts:356` · `tenantDashboard.ts:128` · `tenantDashboard.ts:324` · `vipRewards.ts:174`。
⚠️ **动它们就是把「收回派彩」算成一笔下注**,会让打码/返水/VIP 凭空多算 —— **本单明确不碰这 8 处**。

**受影响、要改的三处**:

| # | 落点 | 现在怎么算 | 错在哪 · 方向 |
|---|---|---|---|
| 1 | `src/lib/cashback.ts:52` | `groupBy({by:['userId','type'], where:{ type:{ in:['BET','WIN'] } }})`,`:61` `sign = type==='BET' ? 1n : -1n` | 派彩被收回后玩家其实没拿到那笔钱,而这里仍按**全额 WIN** 算 → **玩家的亏损被算小 → 亏损返现少发**。玩家直接看得见的钱 |
| 2 | `src/lib/promoSubscribers.ts:140-146` | 分别聚合 `BET` / `WIN` / `REFUND` | 新的两个字面值**一个都不在里面** → 营销触发用的净额偏离 |
| 3 | 返佣重算(T06 自报) | 该局重新结算时 `winTotal` 是 `Σ WIN`,**没减掉 `WINBACK`** | 派彩额偏高 → **少发给推广人**。锚点见 `src/integrations/elitehubz/wallet.ts:621` 那段注释 |

## 2. 范围 + 明确不做

**范围**

1. **先数一遍,再动手**(纪律 ①:数同类的优先级高于修好它)。上面三处是指挥官数出来的,**你要自己复核一遍并把结果写进回报** —— 判据是「**这个聚合的语义是不是『玩家净得了多少 / 净亏了多少』**」:是 → 必须把两个新值算进去;「**这个聚合的语义是不是『下注了多少』**」:是 → 不许动。若数出**第四处**,一并处理并在回报里点名。
2. 三处各自改对,**口径一处定义、三处共用**:建议在纯层出一个「这笔交易对玩家净额的符号与是否计入」的单一判定(无 IO、可单测),三个消费方都调它 —— **不许三处各写一遍 `type === 'X'` 的分支**(那正是这次出问题的形状)。
3. **单测钉住每一处**:同一份交易序列(含 `WINBACK` / `ADJUST`)喂进三个消费方,断言结果。**三处各一条,不许 `some` 合并**(纪律 ②⁷:一条断言盖多个落点,少一个照样绿)。
4. **守卫**:`ProviderTransaction` 的 type 值集合**只许有一处定义**,新增值时三个消费方必须都能认出来 —— 钉「值集合的单一来源」+「三个消费方都从它取」,而不是钉某个字符串出现过。

**明确不做**

- **不碰上面那 8 处只按 `BET` 过滤的**(动了就是把收回派彩算成下注);
- **不碰 `prisma/schema.prisma`** —— 那行过时的列注释(`:926` 仍写 `BET | WIN | REFUND`)由 **T15** 顺手改(裁决 D-36);本单碰它会与 T15 的 schema 改动相交(L-21);
- 不碰任何 `wallet.ts`、不碰 `route.ts`、不碰勾对层;
- 不改 cryptogame 侧的 `REFUND` 语义(那家没有 `WINBACK`,它的回滚就是退本金);
- 不做「历史数据回填」—— EliteHubz 至今零真实流水,没有存量要修(**这一条要在回报里确认一次**:真跑一次 `select count(*) from "ProviderTransaction" where provider='elitehubz'`,是 0 才成立;不是 0 就报回来别自己决定)。

## 3. 交付物

- 纯层:交易对净额的口径判定(新文件或并进既有纯层)+ 单测
- `src/lib/cashback.ts` · `src/lib/promoSubscribers.ts` · 返佣重算那一处
- 三条消费方断言 + 值集合单一来源的守卫
- `docs/CHANGELOG.md` · `docs/flows.md`(**改了账本副作用与计算口径必须回写**)

**取证(派单时已跑)**
- `grep -rn "providerTransaction" src/lib src/app src/integrations` → 20 个文件
- `sed -n 50,62p src/lib/cashback.ts` → 那两行的原文
- `sed -n 138,148p src/lib/promoSubscribers.ts` → 三个 aggregate
- `sed -n 614,630p src/integrations/elitehubz/wallet.ts` → 两个新值的定义与 T06 自己写的那段说明
- `grep -n "BET | WIN | REFUND" prisma/schema.prisma` → 926(**全仓仅此一处**枚举取值,归 T15)

## 4. 完成判据

- [ ] **数同类的结果写进回报**:三处逐个复核过;若有第四处,点名并说明处置
- [ ] `select count(*) from "ProviderTransaction" where provider='elitehubz'` **= 0**(无存量要回填);不是 0 则**停下报回来**
- [ ] 口径**只有一处定义**,三个消费方都调它(守卫钉住;`grep` 出的 `type === 'WINBACK'` 这类分支只应出现在那一处)
- [ ] **亏损返现**:构造「下注 100 → 派彩 150 → 收回 150」,断言该玩家净亏 = 100(不是 −50)。一条
- [ ] **营销净额**:同一序列喂进去,断言净额把两个新值算进来了。一条
- [ ] **返佣**:该局重新结算时,派彩额已减掉 `WINBACK`。一条
- [ ] 三条**分开断言**,各自带自己那一处的标识
- [ ] **反向断言**:那 8 处按 `BET` 过滤的**行为不变** —— 同一序列下,打码/返水/VIP 经验的结果与改前一致(**这条最容易被忽略,却是「改错了方向」的唯一防线**)
- [ ] 每条守卫**当场证伪**,回报写「拆了什么、红在哪条」
- [ ] `npm run typecheck && npm test` 绿、`npm run docs:check` 绿,**贴退出码**

**本单无渲染层产出,不需要浏览器实机。**

## 5. 文件触碰面

`src/lib/cashback.ts` · `src/lib/promoSubscribers.ts` · 返佣重算那一处(执行时取证定位)· 口径纯层(新)· `test/` · `docs/CHANGELOG.md` · `docs/flows.md`。
**不碰** `prisma/`(归 T15)· 任何 `wallet.ts`(T07 在动)· `providerReconcile.ts` · 那 8 处只按 BET 过滤的文件。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己动过的路径,**禁 `-A` / `.`**;验证与证伪在独立 worktree,主树里别人的在途文件一个不动、含 `git stash`;**本单不碰 schema**;收尾判据红了先查是不是自己造成的。
必含两条(协议 §3):① 要写的两份 `docs/*.md` **开工前逐份 `git status` 查**,在途的不碰、退回收口单;② `git commit` 之前 `git diff --cached --stat`。见 `MERGE_HEAD` / `UU` 先报回来(L-18)。
敏感目录必读:`src/lib/CLAUDE.md` · **`.claude/rules/money-and-ledger.md`**(金额只用 BigInt 最小单位、禁浮点)· `.claude/rules/change-discipline.md`(**改了写入点先列消费方** —— 本单就是上一张单没做这件事的后果)。
`docs/change-map.md` 有一行直接适用:**「新增营业额来源 → 必须挂进所有按营业额聚合的消费方,否则新品类在报表/返水/俸禄里隐形」** —— 本单是它的镜像(新增的是**非**营业额类型,漏的是净额类消费方)。
证伪恢复只用**字节级备份**,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**。条款 = 本单第 4 节。本单是**资金口径**,收口时进关卡验收考纲。
