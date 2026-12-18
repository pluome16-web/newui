# T02 · 把场馆解析接到「经验」与「返水计提」两条路上

> 战役 plan:`docs/campaigns/2026-09-09-系数按场馆定价/plan.md` · **考纲 = PRD(定稿冻结)**:
> `docs/prd/2026-09-08-turnover-coef-by-venue.md` —— 动手前读完 **§3.2 / §3.3 / §3.8**。
> 前置 **T01 `e1d6029` 已核实完成**(纯层已就绪,调用点留着 `// TODO(T02/T03/T04)`)。

> ⚠️ **勘误 E-1(战役 plan §5 下方)**:PRD §3.3 与 T01 派单写的「照
> `wagerVenueSpec.resolveWagerBpsFromScope` 抄三态」**函数名是错的**。那个函数在
> `src/lib/gamePlane.ts:332`,是 **v1 五层旧解析器,没有 `venueKey`、没有三态**。
> 真正的三态样板是 **`src/lib/wagerVenueSpec.ts:178` 的 `resolveWagerBpsV2`**。**照后者。**

## 1. 背景

系数已经能按场馆行取值了(T01),但**没有一个消费方在传场馆** —— 全部传 `undefined`(「场馆这一维让开」),所以今天取值与改造前逐位相同。本单负责**经验**与**返水计提**这两条路的接线。

PRD D-7 已由 PO 拍板 **A**:场馆页配一个系数,**同时管住返水 · 打码 · 经验三样**。

## 2. 范围 + 明确不做

### 做
1. `xpForBet` 收 `venueKey`,**8 个落点各自解析并传**。
2. `rebateAccrual` 两处接线(含**顺序反转**)。
3. `vipView.ts:55` 接线。
4. 相关守卫**跟着收紧**(不是放松)。

### 明确不做
- **不碰接口、后台页、玩家页 UI**(T03)、**不碰快照解析与生效值总览**(T04)、**不碰文档**(T05)。
- **不改 `effectiveTurnoverCents`**(金额乘法与向下取整方向)、**不改六合彩归并**。
- 不动 `CoefWriteBody` 与那条 zod —— **它们必须同批改,由 T03 做**(守卫⑩ 要求类型的每个键都出现在 zod 里,只改一半会当场红)。

## 3. 交付物

### 3.1 三态,再说一遍(**本单最容易写错的一行**)

| `venueKey` | 系数 |
|---|---|
| `string` | 正常两层解析 |
| `null` —— **已解析,归不到任何场馆** | **0**(不返水 · 打码 0% · **经验也不涨**) |
| `undefined` —— **没解析出来 / 查库失败** | **100%** |

一句 `if (!venueKey)` 就能把后两档合并掉,**而合并之后测试多半还是绿的**。代价:一次数据库抖动让那段时间的经验**永久不涨**,流水已过退不回来,后台零信号。

### 3.2 八个落点(T01 交回,**以你查到的为准**)

```
src/games/engine.ts:83                      自研游戏引擎
src/integrations/cryptogame/wallet.ts:253 / :487
src/integrations/elitehubz/wallet.ts:350 / :1103
src/lib/cryptogameRecon.ts:364
src/lib/pendingRounds.ts:354
src/lib/lottery.ts:563(结算入账)/ :804(整期冲正)
src/lib/vipRewards.ts:169(礼金门槛,按周期重放)
```

### 3.3 三条硬要求

**① 六合彩那两处必须避开 N+1。** `lottery.ts:563` / `:804` 在**逐用户循环里**,而归属只由 `(租户, 游戏码, kind)` 决定、**与用户无关** —— **循环外解析一次,循环内复用**。逐笔查库会把整期结算拖垮。

**② `vipView.ts:55` 复用它自己下面那次 `venueOfGame`**(返水那一半已经在做),把它提到前面。
🔴 **但绝不能照抄那一行的 `.catch(() => null)`** —— 它把「查库失败」和「未归属」压成同一个 `null`。对返水那是对的(两者都不显示),对**系数**是两回事:一次抖动会让玩家在一款完全正常的游戏上看到**「本游戏不计成长」**。查库失败要走 `undefined`。(这条是 T01 执行会话查出来的,不是指挥官。)

**③ `rebateAccrual` 的顺序要反过来。** 现在 `:80` 先算系数、`:85` 才 `venueOfGame`。把 `venueOfGame` **提到系数之前**,传 `venue ? venue.key : null`。
`:215` 日结那个 `eff` **不必再查**:从 `daily()` 已缓存的结果里拿(`r.gk` 就是场馆 key),四个调用点手里都有那个 `r`。

### 3.4 守卫只许收紧

`test/vipXpCoef.test.ts` ④ 用**正则钉死了每个入账点的调用形状**(那是「每个入账点只经一份换算」的载体)。改签名它会红 —— **照着改,把参数一起钉进正则**,**不许放松成「只要出现 xpForBet 就算」**。T01 已经这么处理过同类的两条,照它的做法。

## 4. 完成判据

- [ ] 8 个落点**全部**传真实 `venueKey`;`grep -rn "TODO(T02" src/ scripts/` **归零**。
- [ ] **三态各一条断言,不许合并**;**证伪**:把任一落点改成 `if (!venueKey) return 0` → 必须红。
- [ ] **六合彩不 N+1**:证明解析在循环外(贴代码位置);**加一条断言**钉住它不在循环内。
- [ ] `vipView` 的失败档走 `undefined` **不是** `null`,**单独一条断言**;证伪:改成 `.catch(() => null)` → 必须红。
- [ ] `rebateAccrual` 顺序已反转;日结那处**没有新增查库**。
- [ ] **入账与冲正同源**:同一笔注、同一个 `venueKey`,发与退的经验相等(一条断言)。
- [ ] `test/vipXpCoef.test.ts` ④ 的正则**收紧了**,且拆掉任一入账点的换算仍然红(证伪)。
- [ ] `npm run typecheck` · `npm test` · `npm run docs:check` 全绿,**`; echo "EXIT=$?"` 收尾,不许接 `head`**。
      已知:别条战役的台账守卫在**已提交状态**上有 2 条红、主树绿 —— **那不是你的**。

## 5. 文件触碰面

```
src/lib/gamePlane.ts(xpForBet)· src/lib/vipXp.ts · src/lib/vipRewards.ts
src/lib/lottery.ts · src/lib/pendingRounds.ts · src/lib/cryptogameRecon.ts
src/games/engine.ts · src/integrations/{cryptogame,elitehubz}/wallet.ts
src/lib/rebateAccrual.ts · src/lib/vipView.ts
test/vipXpCoef.test.ts · test/vip.test.ts · 相关 E2E 夹具若签名变
```
⚠️ **这是指挥官 + T01 查的,不是全部。差异当场说,以你查出来的为准** —— 本战役的 PRD 四轮审查每轮都还在出新的,T01 也查出 6 处派单没列的。

## 6. 规矩摘要
① 只 `git add` 自己动过的路径,禁 `-A` / `.`;**add 与 commit 同一条命令**;commit 前 `git diff --cached --stat` 逐条确认。
② 证伪在**独立 worktree**;主树里别人的在途文件一个不许动,**含 `git stash`**;清理只用 `git worktree remove --force`。
③ 恢复**只用改动前那一刻 `cp` 的字节级备份**,恢复命令里**不许出现 `git`**,备份不跨证伪复用。
④ **不要跑 `npm run build`**。⑤ 开工与收尾各跑一次 `ls node_modules | wc -l`,两个数写进回报。

## 7. 验收方式
指挥官在独立 worktree 对**提交**跑三项判据 + 复核证伪记录。条款就是第 4 节。

## 回报请写清
1. 逐条自评;2. **证伪记录**(三态合并 / vipView 的 catch / 守卫收紧,各一条);3. 六合彩解析位置的代码位置;4. 触碰面差异;5. 依赖目录两次计数;6. **自曝**,没有就明写「这轮没有」。
