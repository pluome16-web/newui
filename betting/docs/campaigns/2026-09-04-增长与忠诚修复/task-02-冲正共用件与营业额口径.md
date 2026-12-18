# T02 · 冲正共用件与「被撤销的注不再算数」(#1 + #8 + #14)

> 战役:`docs/campaigns/2026-09-04-增长与忠诚修复/plan.md` · 路:甲(与乙路 T03 并行,文件无交集)
> 依据 PRD:`docs/prd/2026-09-04-growth-audit-fixes.md`(**2026-09-04 已定稿冻结**,D-1~D-6 已裁)

## 1. 背景(零上下文可读)

三方游戏的回滚(玩家那一注被供应商撤销)会撤三样东西:打码流水、VIP 经验、推广返佣。
**唯独没撤返水** —— 那一注照样给玩家算了返水,而它已经不算数了。方向是**多发钱**。
cryptogame 的部分回滚是常态,不是边缘情况。

为什么 2026-08-07 那轮修「三方退款不冲返佣」时没连返水一起修:那轮数的是「**哪几条路径**要冲」,
守卫也就只数路径;**返水从来不在被数的那个集合里**,所以守卫全绿。
(新缺陷类 **C-28 · 冲正只撤了一部分下游**:要撤的下游数量 = 当初产生的副作用数量,少撤一样不报错。)

同一批顺手清掉两条小的:日结返水自己手拼彩票计量码(与 2026-07-25 那个 P0 同形)、
`lottery.ts` 一条死 import。

## 2. 范围

### 2.1 建共用冲正件(#1 主体)

新增 `src/lib/roundReversal.ts`,把「这一注不算数了」要撤的东西收成**一处登记**。

> ⚠️ **裁决 D-07:共用件不许硬写「依次撤四样」。** 三条现存路径的形状本来就不一样,
> 照 PRD 字面写会让六合彩**扣两遍 VIP 经验**(新的资损方向)。取证:
>
> ```
> sed -n '770,792p' src/lib/lottery.ts
> ```
> 输出里写着:
> ```
> // **不在这里反转经验**:上面那条 SQL 已经把 XP 与 wageredPoints 一起回退了,
> // 再调一次 reverseVipXpInTx 就是对同一期扣两遍(PRD R7 明确写死的分工)。
> ```
> 而且六合彩**打码按 (用户,玩法) 循环撤、返佣按 (用户) 循环撤**,两个粒度不同 ——
> 单一签名套不上去。

三条路径的实况(每条都取证过):

| 路径 | 文件:行 | 撤了什么 | 取证命令 |
|---|---|---|---|
| cryptogame 回滚(可部分、可多笔) | `src/integrations/cryptogame/wallet.ts:452-465` | 打码(带比例 `already+amount / bet.amount`)· 经验(按本次回滚额)· 返佣(整局) | `sed -n '445,470p' src/integrations/cryptogame/wallet.ts` |
| cryptogame 孤儿自愈 | `src/lib/cryptogameRecon.ts:361-372` | 同上三样,比例恒 1(不传 ratio) | `sed -n '355,378p' src/lib/cryptogameRecon.ts` |
| 六合彩整期冲正 | `src/lib/lottery.ts:777-789` | 打码(按 用户×玩法 循环)· **经验:刻意不撤** · 返佣(按 用户 循环) | `sed -n '770,792p' src/lib/lottery.ts` |

**EliteHubz 没有第四条**,取证:
```
grep -n "refund" test/providerLandings.ts
```
→ `101:    refund: { none: '对方钱包只有 auth/balance/deduct/win/complete,没有回滚/退款动词;真来了走拒收记录点' }`

**要求**:
- 共用件的入参里要有一份**显式的「这条路径撤哪几样」**,跳过某一样**必须带一句理由**
  (照 `src/lib/crossTenantSweeps.ts` 的豁免登记形态 —— **随手可加的白名单等于没有守卫**,
  所以出口是带理由的登记,不是一个裸布尔);
- **副作用清单是唯一事实源**:新增第五样副作用时,不填的路径要红,而不是静默少撤一样;
- 逐样**独立 try**,一样抛错不打断其余(冲正是对方已认定的事实,不能因为我方某一步失败就整体回滚);
  失败要计数并留痕,不许静默。

### 2.2 返水冲正 —— **两条路,不是一套机制**(裁决 D-01)

> 这是本单最容易做错的一处,PRD 原稿把两半说成了一件事。

取证:
```
grep -n "rebateAccrualLog" src/lib/rebateAccrual.ts
```
→ 全文件**只有一处**:`69:    const claimed = await tx.rebateAccrualLog.createMany({`,在 `accrueRealtimeRebate` 内。

也就是说 **`RebateAccrualLog` 只有实时返水会写**。日结返水由 `settleDailyRebateForDate`
按 (用户,日,组) 聚合**直接建 `RebateSettlement` 行**,一条单笔锚都没有。所以:

**(a) 实时返水 —— 精确减(D-1 选 (a))**

`prisma/schema.prisma` 的 `RebateAccrualLog` 加三列,全部可空、存量不回填:
```
grantedCents BigInt?
dateKey      String?
groupKey     String?
```
取证(当前只有五列):
```
awk '/model RebateAccrualLog/,/^}/' prisma/schema.prisma
```
冲正时按 `grantedCents` 精确减,**不按 `bet × 费率` 反算** —— 反算在日封顶那天会把玩家
别的注的返水一起减掉。**存量行(三列为 null)回滚时跳过并留痕,不许静默跳过。**

**(b) 日结返水 —— 改营业额口径,不是减计提额**

`settleDailyRebateForDate` 的 `providerTransaction` 那一支改为 `Σ(BET) − Σ(REFUND)`;
同一处理同批应用到 `vipRewards.rawTurnoverByUser`(俸禄活跃门槛),否则被撤销的注仍能顶活跃门槛。

三条实现口径,**少一条就是新的错**:

① **REFUND 归到原注那一天**(裁决 D-03),经 `referenceTxRef` 回查原 BET 的归日。
   REFUND 行的 `createdAt` 是**回滚到达时刻**,而日结三个源都按「当日窗口内的 createdAt」取 ——
   照字面减就是拿玩家 D+1 的营业额去抵 D 的回滚。取证(REFUND 行确实带 `gameCode`、可归日):
   ```
   sed -n '425,445p' src/integrations/cryptogame/wallet.ts
   ```
   → `gameCode: bet.gameCode, roundRef: bet.roundRef, txRef, amount, ... referenceTxRef: refBet,`
② **减完夹到 0**(`net > 0n ? net : 0n`),照 `src/lib/promoSubscribers.ts` 已有的写法;
③ **覆盖边界**:本条只在**回滚发生在该日日结之前**时有效。取证:
   ```
   sed -n '129,213p' src/lib/rebateAccrual.ts
   ```
   → `      if (existing) continue; // already settled (idempotent)`
   那一天那一组的行一旦建出,重跑永远是空操作。

**(c) 迟到回滚 —— 不追,但必须计数(裁决 D-02,PO 已接受)**

日结跑完之后才到达的回滚,那部分返水**不追**。但必须:
- 在冲正路径里**识别出这种情况并计数**;
- 把这个数接到**人看得见的地方**(展示归 T07,本单只负责产出);
- 照 `AnalyticsEvents.rewardBudgetBlocked` 的形状写一个留痕事件,取证:
  ```
  grep -n "rewardBudgetBlocked\|promoExecAnomaly" src/lib/analyticsEvents.ts
  ```
  → `303:  rewardBudgetBlocked(client: Client, p: {...})` · `313:  promoExecAnomaly(client: Client, p: {...})`

> **接受的是「不追」,不是「看不见」。** 计数为 0 或没有落点 = 本单不算完成。

### 2.3 #8 · 日结返水手拼彩票计量码 → 改调唯一构造点

取证:
```
sed -n '178p' src/lib/rebateAccrual.ts
sed -n '43p' src/lib/lottery.ts
```
→ 手拼处:`  for (const b of lbets) { const d = await daily(\`${b.lotteryCode}:${b.play}\`, 'inhouse'); ... }`
→ 唯一构造点:`export const gameCodeFor = (play: string, lotteryCode = DEFAULT_CODE) => \`${lotteryCode}:${play}\`;`

改调 `gameCodeFor`(**注意参数顺序是 `(play, lotteryCode)`,与拼接顺序相反**)+ 加守卫。

### 2.4 #14 · 删死 import

取证:
```
sed -n '17p' src/lib/lottery.ts ; grep -c "accrueRealtimeRebate" src/lib/lottery.ts
```
→ `import { accrueRealtimeRebate } from './rebateAccrual';` · 计数 `1`(**只有 import 那一行,零调用**)

### 2.5 明确不做

- **不追已经发出去的历史多发返水**(PRD §2 非目标)。
- **不追日结之后到达的迟到回滚**(D-02,只计数)。
- **不改 `src/lib/referrals.ts`** —— `reverseReferralForRound` 保持原样,只是改由共用件调用
  (乙路 T06 正在改这个文件,动它会撞车)。
- **不动 `RebateSettlement` 的领取制模型**(计提不触账本这条不变)。
- 不碰 `cronDegraded.ts` / `scheduler.ts` / `vipRewards.ts` 的俸禄与巡检部分 —— 那是 T05。
  **本单在 `vipRewards.ts` 里只许改 `rawTurnoverByUser` 一个函数。**

## 3. 交付物(必须落成文件)

| 交付物 | 路径 |
|---|---|
| 共用冲正件 | `src/lib/roundReversal.ts`(新) |
| schema 三列 | `prisma/schema.prisma` 的 `RebateAccrualLog` |
| 返水冲正 + 日结口径 + #8 | `src/lib/rebateAccrual.ts` |
| 俸禄活跃门槛减 REFUND | `src/lib/vipRewards.ts`(**仅 `rawTurnoverByUser`**) |
| 三条路径改调共用件 + 删死 import | `src/integrations/cryptogame/wallet.ts` · `src/lib/cryptogameRecon.ts` · `src/lib/lottery.ts` |
| 守卫升级 | `test/referralReversal.test.ts`(断言从「调了返佣冲正」升级为「调了共用件」) |
| 返水冲正/归日的纯函数单测 | 新测试文件(项目当前**没有** `rebate*.test.ts`,返水用例散在 `test/vip.test.ts`) |
| 证伪记录 | 写进本单的完成回报:每条守卫拆掉后**红在哪一行** |

## 4. 完成判据(逐条可判定)

- [ ] **正常路径**:三方全额回滚后,该注产生的返水从 `RebateSettlement` 减掉;打码/经验/返佣仍照旧撤。
- [ ] **部分回滚**:按实际比例减;同一笔回滚重投**不二次减**(幂等)。
- [ ] **存量注**:三列为 null 的旧行回滚时**跳过并留痕**,不静默。
- [ ] **六合彩不许扣两遍经验**(D-07):整期冲正后 VIP 经验只回退一次。**拆掉共用件的「跳过经验」登记 → 用例必须红。**
- [ ] **日结归日(D-03)**:回滚 D+1 到达、原注在 D → 减的是 **D** 的营业额,**D+1 一分不动**(两个方向都验)。某组减成负数时夹到 0。
- [ ] **日结之前的回滚**:当日营业额已扣除该注;俸禄活跃门槛同样扣除。
- [ ] 🟡 **迟到回滚(D-02,接受项)**:判定**「不满足」**(那部分返水不追);**处置:PO 已接受(2026-09-04)**。
      但必须验到**这类回滚被计数且留痕** —— 计数恒为 0 或找不到落点,则本条**不算通过**。
- [ ] **结构守卫 ①**:把共用件里的返水那一步删掉 → 守卫红(**当场证伪,贴出红在哪一行**)。
- [ ] **结构守卫 ②**:新增一条假的退款路径、不调共用件 → 守卫红。
- [ ] **结构守卫 ③**:某条路径跳过一样副作用却不写理由 → 守卫红。
- [ ] **#8**:日结不再手拼计量码;守卫钉住「唯一构造点」。**注意参数顺序相反,写反了值仍然像个合法字符串。**
- [ ] **#14**:死 import 已删,`grep -c accrueRealtimeRebate src/lib/lottery.ts` → `0`。
- [ ] **资金**:返水冲正**不写账本**(返水是账本外应计,只改计数器)—— 这一条要**在守卫里钉住**,
      避免下一个人顺手给它加分录。
- [ ] **隔离**:每条新增查询都带租户作用域;`test/tenantScopeGuard.test.ts` 通过。
- [ ] 收尾:`npm run typecheck && npm test` 绿 + `npm run docs:check` 绿。
      ⚠️ **判退出码,别用 `head` 看输出** —— npm 的 banner 正好占满前 3 行,`head -3` 恒定看不到错误(纪律 ①″)。

## 5. 文件触碰面(指挥官据此排他)

```
prisma/schema.prisma
src/lib/roundReversal.ts            (新)
src/lib/rebateAccrual.ts
src/lib/vipRewards.ts               (仅 rawTurnoverByUser)
src/lib/lottery.ts
src/lib/cryptogameRecon.ts
src/integrations/cryptogame/wallet.ts
test/referralReversal.test.ts + 新增测试文件
```

**乙路 T03 同时在跑**,它的触碰面是 `api/vip/rebate/claim/route.ts`、`(member)/rebate/RebateCenter.tsx`、
`(member)/checkin/page.tsx` —— 与本单无交集。**不要顺手改乙路的文件。**

## 6. 规矩摘要

**并行会话(当前工作树里有多个会话在写,已实测):**
1. 提交只 `git add` 自己动过的路径;**禁 `git add -A` / `git add .`**。不认识的路径一个都不碰。
2. **跑 `db push` 前先 `git diff HEAD -- prisma/schema.prisma`,确认没有别人的在途改动** ——
   2026-09-04 实撞过:替自己的一列 push,把另一会话尚未提交的整张表一起建进了两个库。
   本单要动 schema,这条是硬闸。改完 `npx prisma generate` + **betting 与 betting_test 双库 `db push`**。
3. 验证与证伪**一律在独立 worktree 做**;主工作树里别人的在途文件一个都不许动,**含 `git stash`**。
4. 报「推没推」前先 `git fetch`。
5. **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查** —— 在途的一律不碰,退回收口单 T09。
   (本单原则上不写文档,文档回写归 T09。)

**证伪纪律(本单守卫多,是重灾区):**
- 改文件做证伪前,**`cp` 备份与证伪修改写在同一条命令里**;恢复那条命令里**不许出现 `git`**。
- **每次证伪各自 `cp` 一份新的,用完即弃,不跨证伪复用** —— 复用旧备份与 `git checkout` 是同一个错误。
- **构建与证伪串行**,不共享同一段时间(陈旧产物会冒充本次证据)。
- 证伪时**改前缀不改后缀** —— 后缀改名时 `indexOf` 照样命中,那次证伪等于没做。

**敏感目录 rule(动手前读):**
- `.claude/rules/money-and-ledger.md`(本单核心)· `.claude/rules/change-discipline.md`
- `src/lib/CLAUDE.md` · `prisma/CLAUDE.md`(要动 schema)

## 7. 验收方式

- **本单自验**:第 4 节逐条,证伪结果贴进完成回报(红在哪一行)。
- **关卡验收**:甲路资金批(T02 / T05 / T07)全部合入后,由 PO 新开干净会话按
  `docs/review-protocol.md` 只读验收,考纲 = 本单第 4 节 + PRD §4。
- **接受项按 🟡 呈现**:判定列写「不满足」,处置列写「PO 已接受 · 2026-09-04」。接受 ≠ 满足。
