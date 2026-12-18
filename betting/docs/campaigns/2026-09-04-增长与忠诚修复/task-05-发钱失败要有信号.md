# T05 · 发钱失败要有信号,失败的礼金要能补上(#2 + #5)

> 战役:`docs/campaigns/2026-09-04-增长与忠诚修复/plan.md` · 路:甲
> 依据 PRD:`docs/prd/2026-09-04-growth-audit-fixes.md` §3.2(**已定稿冻结**,D-3 = 每天一次、游标分批)
> **前置**:本单第 0 步要先把甲路 T02 的改动提交掉 —— 本单与它共用两个文件,不先提交,你的提交会把它的工作一起卷走。

## 0. 第一步:提交 T02(PO 2026-09-05 已批,清单经指挥官逐路径查实)

```bash
git add prisma/schema.prisma src/lib/roundReversal.ts src/lib/roundReversalSpec.ts \
  src/lib/rebateAccrual.ts src/lib/rebateClaim.ts src/lib/vipRewards.ts src/lib/lottery.ts \
  src/lib/cryptogameRecon.ts src/lib/eventTypes.ts src/lib/analyticsEvents.ts src/lib/analyticsSpec.ts \
  src/integrations/cryptogame/wallet.ts scripts/e2e-round-reversal.ts scripts/test-rewards.mjs \
  test/roundReversal.test.ts test/referralReversal.test.ts test/wagerReversal.test.ts \
  test/providerOnboarding.test.ts test/eventTypes.test.ts test/analyticsArchive.test.ts \
  docs/integrations.md
```

**21 条,一条不多一条不少。** `docs/modules.md` 与 `docs/CHANGELOG.md` **不许带** —— 前者混着别的会话的在途内容,后者混着第三个会话的条目(整文件提交 = 把别人的工作记到本单名下,归属全乱且零报错)。

提交信息(照抄,末行不许删):
```
T02:被撤销的注不再发返水 —— 冲正收成一个共用件(审计 #1 + #8 + #14)

三方回滚以前撤打码/经验/返佣三样,唯独返水照发,方向是多发钱且全程零报错。
现在四样收成一处登记,逐样表态、缺一样编译不过、跳过必须写理由;六合彩整期冲正
也接了进来(此前是发站内信让运营人工核减)。日结返水与俸禄门槛都减掉回滚,
且回滚归到原注那一天;已领走的部分记「欠」由后续计提抵扣;迟到到日结之后的回滚
不追但计数留痕。顺带:日结不再手拼彩票计量码、删一条死 import。

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
```

**只提交,不推远端。** 推送要 PO 单独点头(推 master 会触发自动发布)。

**提交完自查**:`git show --stat HEAD` 恰好 21 个路径;`git status --porcelain` 里别的会话的在途文件一条不少。

---

## 1. 背景(零上下文可读)

两件事,共同点是**发钱失败了却没有任何人知道**。

**#2 · 升级礼金发不出去 = 永久丢失。** 玩家升级时,等级先落库、礼金后发;礼金那一步失败被吞掉,
而下一次跑到这里会因为「等级已经是目标值」直接短路,**该级礼金再也不会重试**。取证:
```
sed -n '53,69p' src/lib/vipXp.ts
```
→ ```
  if (target <= u.vipLevel) return;                                    ← 永久短路
  ...
    await grantLevelUpRewards(tenant, userId, u.vipLevel, target).catch(() => {});   ← 失败被吞
```
周礼金 / 月礼金 / 生日礼都靠每小时 tick 自愈,**只有升级礼金是一次性的**。
而 `grantLevelUpRewards` 全仓没有任何巡检在调:
```
grep -rn "grantLevelUpRewards" src/
```
→ 只有定义处与 `vipXp.ts:68` 那一处调用。

**#5 · 逐项失败一个都不计数,服务状况页恒绿。** 三处:
```
grep -n "catch { continue; }" src/lib/rebateAccrual.ts        → 240:      } catch { continue; }
grep -n "catch(() => false)" src/lib/vipRewards.ts            → 221:      if (await grantVipReward(...).catch(() => false)) granted += 1;
sed -n '234,238p' src/lib/cronDegraded.ts                     → 'rebate-daily' 只读 tenantErrors(**租户级**)
```
「为了不中断整轮而 catch 掉局部失败」本身是对的 —— 一个租户失败不该拖垮另外六个。
**代价是失败被降级成一个没人读的返回值**:整租户挂了会报黄,而「这个租户里 30 个玩家的返水没发」
一点信号都没有。

## 2. 范围

### 2.1 #2 · 升级礼金补发巡检(PRD 选定方案 B,**别再提议改回「挪进物化事务」** —— PO 明确没选那个)

新增调度任务 `vip-levelup-backfill`:
- **每天一次,逐租户游标分批扫用户**(PRD D-3 已裁定;不要做成每小时);
- 比对 `User.vipLevel` 与该用户已有的 `VipReward{type:'LEVEL_UP'}` 档位集合,缺哪一级补哪一级;
- 金额取**该级**的 `levelUpCents`,**幂等键沿用 `L{level}`** —— 与即时路径同锚,并发不会重发。取证:
  ```
  sed -n '122,130p' src/lib/vipRewards.ts
  ```
  → `await grantVipReward(tenant, { userId, type: 'LEVEL_UP', periodKey: \`L${lv}\`, ... })`
- **即时路径一个字都不改**(仍是 post-commit best-effort),巡检只是兜底;
- 只补 `vipLevel` 已达且 `levelUpCents > 0` 的级,**沿用 `tierAt` 的夹取口径**,与即时路径同源 ——
  否则等级表被缩表之后会补出一个运营已经删掉的档位。

### 2.2 #5 · 逐项失败要计数、要报黄

三处各自把「这一项失败了」计进返回值:
- `rebateAccrual.ts` 日结:**逐组**失败计数(现在是 `catch { continue; }` 直接吞);
- `vipRewards.ts` 俸禄/生日:**逐人**失败计数(现在是 `.catch(() => false)`);
- 新巡检:**逐人**失败计数。

**catch 可以留** —— 不中断整轮是对的。要补的是「这一轮到底干成了没有」这个答案,并接到人看得见的地方。

`cronDegraded.ts` 的判据相应改:`rebate-daily` 不再只看 `tenantErrors`,逐组失败也要报黄;
新任务加自己的判据。**判据必须抽在无 IO 的纯模块里按 key 查表**(它已经是这个形状了,别破坏)。

⚠️ **两个方向一样重要**:该黄的要黄,**正常的不许黄**。一页里只要有一行永远黄着,整页就没人看了,
真信号被埋在里面。`test/cronDegraded.test.ts` 现有用例是按这两个方向写的,照它扩。

### 2.3 #5 的另一半 · 把结构守卫从「有判据」升级为「有逐项判据」

现有守卫只保证「每条发钱任务都有一个判据、且调度器真的调了它」,取证:
```
sed -n '182,198p' test/cronDegraded.test.ts
```
→ ```
  for (const key of Object.keys(DEGRADED_OF)) {
    assert.ok(jobKeys.has(key), `DEGRADED_OF 里的「${key}」不是任何一条任务的 key —— 这个谓词永远不会被调用`);
  assert.ok(Object.keys(DEGRADED_OF).length >= 8, ...);
  assert.match(body, /DEGRADED_OF\[job\.key\]\?\.\(summary\)/, '判定层写好了但调度器没接 —— 故障形态与没写一模一样');
```
**它挡不住「判据读的是租户级字段,而失败发生在玩家级」** —— 那正是 2026-08-11 那轮修 sweep 静默失败时
漏掉的一格,本次 #5 就是它的复发。

升级方向:凡是**逐项发钱**的任务,判据必须读得到「逐项失败数」这个字段,而不只是租户级错误数。
**怎么表达由你定**(登记表加一列 / 判据函数签名带约束都行),硬要求是:
**把一条逐项发钱任务的判据改成只读租户级字段 → 守卫必须红**(这是本节的证伪条款)。

### 2.4 明确不做

- **不改即时发放路径**(`materializeVipLevel` / `grantLevelUpRewards` 的调用时机与 best-effort 语义)。
- **不动 T02 刚落地的冲正与营业额口径** —— 你会碰到 `rebateAccrual.ts` 与 `vipRewards.ts`,
  但只许改「失败计数」那一面,冲正相关的行一个字不动。
- **不碰返水的展示口径与命名**(#3 / #10 是乙路 T04)。
- **不碰玩家端任何文件**(乙路 T10 正在改 `(member)` 下的三页)。
- 不做 `#12` 的金额口径改造(归 T09)。

## 3. 交付物

| 交付物 | 路径 |
|---|---|
| T02 的提交 | 一条 commit,恰好 21 个路径 |
| 补发巡检 | `src/lib/vipRewards.ts` + `src/lib/scheduler.ts` 注册 |
| 逐项失败计数 | `src/lib/vipRewards.ts` · `src/lib/rebateAccrual.ts` |
| 降级判据 | `src/lib/cronDegraded.ts` |
| 守卫升级 + 两个方向的用例 | `test/cronDegraded.test.ts` |
| **交接文档** | `docs/handover-deployment.md` 新增常驻任务 `vip-levelup-backfill`(`test/handover.test.ts` 钉着) |
| **任务计数** | `docs/product-architecture.md:154` 现写「40 个 job」**两处**,加一条要改成 41 —— **不改 `test/docFacts.test.ts` 会红**(它对着 `scheduler.ts` 的 `JOBS` 数,不许手写) |
| 证伪记录 | 每条守卫拆掉后红在哪一行 |

> 上面这两份文档是**跑血缘反查查出来的**,不是从 PRD §5 抄的 —— PRD 只列了交接文档。
> 判据:新增一条 cron,有四张登记表在数它(`scheduler.JOBS` · `cronDegraded.DEGRADED_OF` ·
> `docFacts` 的任务计数 · `handover.test` 的脚本分类)。**开工前先确认这四张现在各是什么状态。**

## 4. 完成判据(逐条可判定)

- [ ] **提交精确**:`git show --stat` 恰好 21 个路径;`modules.md` / `CHANGELOG.md` 不在里面;别的会话在途文件一条不少。
- [ ] **#2 补发**:构造一次升级礼金发放失败(注入 `RewardBudgetError`)→ 等级已升、礼金未发 →
      **巡检跑一轮后礼金补上**;失败时 `failed > 0` 且服务状况页那一行**黄**。
- [ ] **#2 幂等**:巡检与即时路径并发**不重发**(`L{level}` 唯一键);同一天连跑两轮不重发。
- [ ] **#2 不误发**:等级表缩表后,巡检**不补**运营已删的档位(与即时路径同源的 `tierAt` 夹取)。
- [ ] **#5 计数**:三处逐项失败各自计进返回值;构造一次逐项失败 → 那个数 > 0。
- [ ] **#5 报黄**:逐项失败 → 服务状况页黄;**全部成功 → 不许黄**(两个方向都要有用例)。
- [ ] **#5 守卫升级(证伪条款)**:把某条逐项发钱任务的判据改成只读租户级字段 → **守卫必须红**。
      不红就说明升级没生效,和没升级一样。
- [ ] **文档**:交接文档有新任务;`product-architecture.md` 的 job 数已改;`npm run docs:check` 绿。
- [ ] **隔离**:巡检是跨租户全局任务 —— 要么带租户作用域,要么按 `src/lib/crossTenantSweeps.ts` 登记并**写清理由**(不许写「同上」,守卫会拒)。`test/tenantScopeGuard.test.ts` 通过。
- [ ] **规模**:巡检游标分批,不许一次性把全租户用户拉进内存(`vipRewards` 已有两处是这么改过的,照它)。
- [ ] 收尾:`npm run typecheck && npm test` 绿 + `npm run docs:check` 绿。
      ⚠️ **判退出码,别用 `head` 看输出**(npm banner 正好占满前 3 行,`head -3` 恒定看不到错误)。

## 5. 文件触碰面

```
src/lib/vipRewards.ts
src/lib/rebateAccrual.ts       (只许改「失败计数」那一面)
src/lib/cronDegraded.ts
src/lib/scheduler.ts
test/cronDegraded.test.ts
docs/handover-deployment.md
docs/product-architecture.md   (只改 job 计数那一行)
+ 第 0 步提交的那 21 个路径
```

**乙路同时在跑**(T10 收尾三页页头 → 之后 T04),它们的触碰面是 `src/app/(member)/*`、
`test/memberCenter.test.ts`、`src/lib/vipView.ts`、`gamePlane.ts`、`api/vip/rewards` —— **无交集**。

## 6. 规矩摘要

1. **禁 `git add -A` / `git add .`**;只 add 第 0 步与本单自己改的路径。不认识的路径一个都不碰。
2. **不动 schema**,不跑 `db push`(T02 已经加过列,库和代码此刻是一致的)。
3. 验证与证伪**一律在独立 worktree**;主工作树里别人的在途文件一个都不许动,**含 `git stash`**。
4. 报「推没推」前先 `git fetch`。**本单不推远端。**
5. **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查** —— 在途的一律不碰,退回收口单 T09。
   (2026-09-05 指挥官实测:`handover-deployment.md` 与 `product-architecture.md` 当时都是干净的,
   但那棵树上有三个会话在写,**开工时要重查**。)
6. 证伪:`cp` 备份与证伪修改**写在同一条命令里**,恢复那条命令里**不许出现 `git`**;
   每次证伪各自备份、用完即弃、**不跨证伪复用**;**构建与证伪串行**。
7. 证伪时**改前缀不改后缀** —— 改后缀时 `indexOf` 照样命中,那次证伪等于没做。

**敏感目录 rule**:`.claude/rules/money-and-ledger.md` · `.claude/rules/change-discipline.md` ·
`.claude/rules/multi-tenant-isolation.md`(巡检是跨租户任务)· `src/lib/CLAUDE.md`

## 7. 验收方式

- **本单自验**:第 4 节逐条,证伪结果贴进完成回报(红在哪一行)。
- **关卡验收**:甲路(T02 / T05 / T07)全部合入后,由 PO 新开干净会话按 `docs/review-protocol.md`
  只读验收。考纲 = 本单第 4 节 + T02 单第 4 节 + PRD §4,**外加一条 T02 欠下的**:
  HTTP 层 cryptogame 钱包 E2E 必须在那一轮补跑(裁决 D-14,判定「不满足 · PO 已接受 · 须补跑」)。
