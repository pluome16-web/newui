# T06b · 结算后效果可续跑:中奖信 / 大奖标记 / VIP 定级改由「本期结算了」事件的订阅者成组处理,重启能补、不重发

> 战役「六合彩结算吞吐与可续跑」第 6 单的后半(**C 档**:发给玩家的中奖信、给运营的大奖风控标记、VIP 定级;改结算收尾的触发方式)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-17-六合彩结算吞吐/plan.md`;PRD `docs/prd/2026-09-17-lottery-settle-throughput.md` **§3.5 全文**(开工先读 §1 第 4 条、§2 的 G5、§3.5、§3.6、§4 里 G5 / 上线过渡 / 即时投递 / 冲正赛跑 / 冲正穿插分组发信 / 过渡 · 大奖来源六条、§4.5、§7、§10 最后一行)。
> 落实的裁决:**D-284 ①**(中奖信标题与发件人逐字沿用旧格式)· **D-284 ②**(「上线满 24 小时后删上线过渡判断」写进 `docs/roadmap.md` 任务池)· **D-292 / D-293**(锚表 `LotteryDrawEffect` 已由 T06a 合入 `21534cd8`,**本机 `betting` / `betting_test` 两库已建表、共享 Prisma 客户端已 generate** —— 你直接用 `prisma.lotteryDrawEffect`,不需要任何 `as` 过渡)。
> **从 master 起分支**(`feaed795` 或更新),在自己的 worktree 里干活。本批只有这一单。

## 1. 背景

六合彩一期结完、期次标成「已开奖」之后,现在由 `settleDraw` 在事务外直调 `accruePostSettlement`:**逐人串行**做三件事 —— 大奖判定(派彩过阈值建风控标记 + 通知运营)、VIP 定级、给中奖玩家发站内信,每件都 `try { … } catch {}` 吞掉。两个缺陷:
- **崩溃即丢**:期次已标「已开奖」后进程若重启,没做完的人**永远不补**(没有任何东西会再调它);
- **不能重试**:真要重跑,中奖信会**重发**(大奖标记的 10 分钟去重窗口也挡不住晚到的重试)。

本单把这三件事交给「本期结算了」(`lottery.settled`)事件的一个新订阅者 `lottery-post-settle`,**按期成组处理**;锚是 T06a 建好的 `LotteryDrawEffect`:每个(期次, 玩家, 效果种类)先写一行锚,**锚写成功才发信 / 建标记,锚与信 / 标记同一个事务** —— 重启能补、重试不重发。触发照充值那套「即时投递 + 批量兜底」:结完立即投递,失败或进程在那之前退出,由 15 秒一轮的批量投递兜底。

## 2. 范围 + 明确不做

### A · 触发(`src/lib/lottery.ts`)
- `finalizeDraw` 抢占成功时**返回它发出的 `lottery.settled` 事件 id**(`AnalyticsEvents.lotterySettled` 本来就返回 `{ id }`);抢占失败照旧不发。
- `settleDraw` 在 `finalizeDraw` 抢占成功后 `await dispatchImmediate(事件 id)` —— 照 `src/lib/deposits.ts` 的 `dispatchDepositCreditedNow` 写法(先 `ensurePromoSubscribers()`,`dispatchImmediate` 内部全程吞异常,批量投递是唯一可靠性保证)。即时投递跑在 `lottery-tick` 里,耗时计入 T05 的本轮预算(不用你另算)。
- **删掉 `accruePostSettlement` 直调与函数本体**。对冲刷佣检测(`evaluateLotteryHedge`)**位置与写法都不动**(等 PO 定)。
- `test/lotterySettleDeferred.test.ts` ⑤ 用 `'\nasync function accruePostSettlement'` 当 `finalizeDraw` 切片的终点锚 —— 函数删掉后锚会丢、守卫当场红:**改锚,不许删守卫**(换一个仍然存在、紧跟 `finalizeDraw` 的锚,并确认 ⑤ 仍然切得到整个 `finalizeDraw`)。

### B · 新订阅者 `lottery-post-settle`(`src/lib/promoSubscribers.ts` 注册,handler 本体建议放新文件)
- 订阅 `lottery.settled`,**`mode: 'immediate'`**,`timeoutMs: 30_000`,`anchor` 写明「`LotteryDrawEffect @@unique(tenantId, drawId, userId, kind)`」(`test/subscriberAnchors.test.ts` 会逐个核锚是否真的存在)。它不订阅 `bet.settled`,不需要 T03 的声明字段。
- handler 按期**成组处理,不逐人串行**(PRD §3.5 第 0–4 步):
  0. **先判期次仍是「已开奖」**,不是就整条跳过(不写锚、不发信)—— 冲正只要求期次是「已开奖」,而兜底路径可能晚到几分钟;不判的话,玩家刚收到「冲正」通知,紧跟着收到一封「恭喜中奖」。
  1. 一次读出该期 WON / LOST / DRAWN 的(玩家 → 本金、派彩)汇总。
  2. **中奖信**:对有派彩(WON)的玩家,在一个事务里先 `lotteryDrawEffect.createManyAndReturn({ skipDuplicates: true })` 写 `WIN_NOTICE` 锚并取回实际新写的玩家,再对这些玩家 `notification.createMany` —— 锚与信同事务。**超大期次按 1000 人一组分事务**(组大小给一个仅测试用的注入口)。
     **每组事务开头对期次行加共享锁(`SELECT … FOR SHARE`)并复判仍是「已开奖」**,不是就整组跳过。冲正的状态抢占是对期次行 `updateMany`(`reverseSettledDraw`),需要行锁,会等正在发信的那一组提交后再执行,下一组复判时就看到已冲正。
     **信的文案逐字沿用旧格式**(D-284 ①):`senderLabel: '六合彩开奖'`,标题 `${issue} 期开奖 · 恭喜中奖`,正文与现在 `accruePostSettlement` 里那句一致(开奖号码 + 派彩金额 + `PLAYER_BETS_ENTRY`);字段与 `notifications.sendToTenantUsers` 写的一致(`audience: 'USER'`、`targetUserId`、`senderType: 'TENANT'`)。**把文案构造抽成一个函数,新旧两处(发信与下面的过渡判断)共用**,不许各写一份。
  3. **大奖**:对派彩(含和局退款,与现在口径一致)超过租户大奖阈值的玩家 —— **阈值判定抽成纯函数,与 `risk.ts` 的 `evaluateBigWin` 共用**(不许第二份阈值口径)—— 同样「共享锁复判 → 先写 `BIG_WIN` 锚 + 同事务建风控标记」,**提交后**再逐个通知运营(best-effort)。`raiseFlag` 增加可选事务客户端参数;标记的 `detail` 与严重度与现在 `evaluateBigWin` 写的逐字一致(`source` 仍是彩种码)。
  4. **VIP 定级**:一次读出参与玩家的 `vipXp / vipLevel`,在内存里用 `vipConfig.vipLevelForXp` 算目标等级,**只对需要升级的玩家**调 `materializeVipLevel`(它本身幂等:`updateMany where vipLevel < target`)。
- 效果种类常量(`WIN_NOTICE` / `BIG_WIN`)、分组、目标等级计算、下面的过渡判定,放进一个**无 IO、不挂 `server-only` 的纯模块**,单测直接喂。

### C · 上线过渡(PRD §3.5「上线过渡」,三问:存量 = 上线前约 1 小时内结完的期次 · 无开关 · 上线满 24 小时后的下一个发布删除)
- 补漏的回看窗口是 1 小时(`promoBackfill.ts` 的 `OVERLAP_MS`),上线前由旧代码结完、已直接发过信和报过大奖的期次会被新订阅者再处理一次。handler 对「**该期一个锚都没有**」的情形逐类判旧痕迹,有则**只补锚、不再做**:
  - 中奖信:目标是该玩家 · `senderLabel = '六合彩开奖'` · 标题等于旧格式 · **`createdAt` 不早于该期 `settledAt`**;
  - 大奖:该玩家 `type = 'big_win'` 的风控标记 · **`detail->>'source'` 等于该期彩种码** · `createdAt` 不早于该期 `settledAt`(自研 / cryptogame / EliteHubz 也会建 `big_win`,`source` 分别是游戏码 / `cg:…` / `eh:…`)。
- 这段判断**集中在一处**、注释写明删除条件;装一条守卫钉住它的存在与删除条件文字(删的时候同批删守卫)。
- **`docs/roadmap.md` 任务池加一行**(D-284 ②):「上线满 24 小时后,下一个发布删除六合彩结算后效果的上线过渡判断 + 同批删守卫」,写明判据(回看窗口 1 小时,24 小时足够)与代码位置。

### D · 文档
- `docs/flows.md` 六合彩「结算」与「续跑」段:收尾之后的效果改由 `lottery-post-settle` 订阅者做(即时 + 兜底、成组、共享锁复判、锚表)。
- `docs/product-architecture.md:40` 六合彩那一行里「**开奖后给中奖玩家发站内信**」补一句「进程中途重启会补发、不重发」。
- `docs/features.gen.py` 的 `ROWS`:若有「开奖站内信」一行,改描述;**改完跑 `npm run features`,把 `docs/features.xlsx` 一起提交**(`test/docsTooling.test.ts` 钉着两者一致)。没有相关行就不动,回报里说明。
- `docs/handover-deployment.md`:写明本单**不新增人工动作**(新订阅者随代码注册,新表已由 T06a 进 CI 的 `db` job);按 CLAUDE.md Doc Maintenance 那一行的判据,先读一遍该文件确认没有要加的步骤。
- `docs/modules.md`:新文件经 `npm run docs:sync`。

### 明确不做
- 不改 `prisma/schema.prisma`(T06a 已落),**本单不新增模型、不加列**。
- 不改对冲刷佣检测、不改整期冲正的回收逻辑(冲正只是本单要赛跑的对手)。
- 不改中奖信文案、不改大奖阈值与严重度口径、不改 VIP 等级表。
- 不跑 `prisma generate` / `db push` / `npm run build`(尾注;表与客户端已就绪)。
- 不写 `docs/CHANGELOG.md`(指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/lottery.ts`:`finalizeDraw` 返回事件 id · 抢占成功后即时投递 · 删 `accruePostSettlement` |
| 2 | 订阅者 `lottery-post-settle`(注册在 `src/lib/promoSubscribers.ts`,handler 新文件)+ 纯模块 |
| 3 | `src/lib/risk.ts`:大奖阈值纯函数(`evaluateBigWin` 同调)· `raiseFlag` 可选事务客户端 |
| 4 | 测试注入口(组大小 · 即时投递失败 · 发信中途失败),照 `_setSettleBatchForTest` 先例,守卫钉只许 `scripts/e2e-*` 调 |
| 5 | E2E 用例加进 `scripts/e2e-lottery.ts`(见 §4)· 单测 · 守卫(`test/lotterySettleDeferred.test.ts` ⑤ 改锚 · 过渡判断守卫 · 文案单源守卫) |
| 6 | `docs/flows.md` · `docs/product-architecture.md` · `docs/features.gen.py` + `docs/features.xlsx`(条件)· `docs/handover-deployment.md` · `docs/roadmap.md` · `docs/modules.md`(`docs:sync`) |
| 7 | 证伪留档 `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t06b/*.log`(不 `git add -f`)+ `证伪摘要.md`(进 git) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | T06a 已落,本单不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 六合彩结算 / 续跑段(无账本副作用变化,触发方式变了) |
| 新增模块 / 新文件落点 | ✅ | `npm run docs:sync` → `docs/modules.md` |
| 新增功能 / 阶段推进 | ✅ | `docs/product-architecture.md` 六合彩那一行 |
| 已实现功能 → 功能清单 | ✅(条件)| `docs/features.gen.py` 有相关行才改,改了必须 `npm run features` 并提交 xlsx |
| 充值 / 提现 / 账本 / 隔离逻辑(`src/lib/*`) | ❌ | 不碰资金写入与隔离口径;`.claude/rules/*` 不改 |
| 新 npm 脚本 / 运维动作 / env | ✅(确认无)| `docs/handover-deployment.md` 写明不新增人工动作;「删过渡判断」是开发动作,进 `docs/roadmap.md`(D-284 ②) |
| 玩家侧规则 → 知识库 | ❌ | 中奖信文案逐字不变;`docs/knowledge-base-player.md` 不改 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `feaed795`,2026-09-18,指挥官逐条核过)

```
① 收尾调用点与要删的函数(src/lib/lottery.ts)
$ grep -n "finalizeDraw(\|accruePostSettlement(\|evaluateLotteryHedge(\|export async function reverseSettledDraw" src/lib/lottery.ts
907:  const won = await finalizeDraw(tenantId, drawId, now);
908:  if (won) await accruePostSettlement(tenantId, drawId);
914:      await evaluateLotteryHedge({ tenant, drawId });
923:async function finalizeDraw(tenantId: string, drawId: string, now: Date): Promise<boolean> {
951:async function accruePostSettlement(tenantId: string, drawId: string) {
1231:export async function reverseSettledDraw(tenantId: string, drawId: string): Promise<{
(accruePostSettlement 逐人:evaluateBigWin(source = draw.lotteryCode) · materializeVipLevel · u.payout > 0 时
 sendToTenantUsers({ senderLabel: '六合彩开奖', title: `${draw.issue} 期开奖 · 恭喜中奖`,
   body: `本期开奖号码 ${numbersText}。您中奖派彩 $${fromMinorUnits(u.payout, ACCOUNT_CURRENCY)} 已到账,详情见${PLAYER_BETS_ENTRY}。` }),
 三件各自 try/catch 吞掉;大奖判定的派彩 = WON 派彩 + DRAWN 退款)
(finalizeDraw:事务内 updateMany SETTLING→SETTLED,count=0 返回 false,否则同事务 AnalyticsEvents.lotterySettled 后返回 true)
(reverseSettledDraw:开头 draw.status !== 'SETTLED' 就拒;事务内 updateMany { status: 'SETTLED' } → REVERSED 抢占)

② 事件出口返回 id(src/lib/analyticsEvents.ts)
$ grep -n "lotterySettled(" -A 3 src/lib/analyticsEvents.ts
298:  lotterySettled(client: Client, p: { … }) {
299:    return insert(client, p.tenantId, null, 'lottery.settled', { … });
(insert 返回 { id })

③ 即时投递先例(src/lib/deposits.ts)
$ grep -n "async function dispatchDepositCreditedNow" -A 4 src/lib/deposits.ts
116:async function dispatchDepositCreditedNow(eventId: string | null): Promise<void> {
117:  if (!eventId) return;
118:  ensurePromoSubscribers(); // 注册表是进程内状态;投递前必须已注册
119:  await dispatchImmediate(eventId); // 内部全程吞异常,batch 仍是唯一可靠性保证

④ 现有 lottery.settled 订阅者(src/lib/promoSubscribers.ts)
$ grep -n "name: '\|events: \[" src/lib/promoSubscribers.ts
(promo-progress-draw 与 rebate-accrual 订阅 lottery.settled,都是 batch;新订阅者是第三个)

⑤ 大奖判定与风控标记(src/lib/risk.ts)
$ grep -n "export async function evaluateBigWin\|^async function raiseFlag\|dedupeWindowMs: 10 \* 60_000" src/lib/risk.ts
156:async function raiseFlag(args: {
233:    dedupeWindowMs: 10 * 60_000,      ← 别的规则,不是本单的
273:    dedupeWindowMs: 10 * 60_000,      ← 别的规则,不是本单的
500:export async function evaluateBigWin(args: { tenant: Tenant; userId: string; currency: string; payoutAmount: bigint; source: string }): Promise<void> {
509:    dedupeWindowMs: 10 * 60_000,      ← 大奖的 10 分钟去重窗口(挡不住 1 小时回看,PRD §3.5)
(evaluateBigWin:rule = riskRules(tenant).bigWin;usd >= thresholdUsd;严重度 usd >= thresholdUsd*5 ? HIGH : MEDIUM;
 detail { payoutUsd, source, currency };dedupeWindowMs 10 分钟;created 后 notifyOperators)

⑥ 站内信字段与 VIP 定级
$ grep -n "export async function sendToTenantUsers" -A 9 src/lib/notifications.ts
(notification.create({ tenantId, audience: 'USER', targetUserId, senderType: 'TENANT', senderLabel, title, body }))
$ grep -n "export function vipLevelForXp\|export function getVipTiers\|export function vipEnabled" src/lib/vipConfig.ts
61:export function vipEnabled(tenant?: Tenant | null): boolean {
71:export function getVipTiers(tenant?: Tenant | null): VipTier[] {
102:export function vipLevelForXp(xp: bigint, tiers: VipTier[]): number {
$ grep -n "export async function materializeVipLevel" src/lib/vipXp.ts
70:export async function materializeVipLevel(tenant: Tenant, userId: string): Promise<void> {

⑦ 锚表已在库里(T06a,D-293)
$ grep -n "^model LotteryDrawEffect" prisma/schema.prisma
(存在;@@unique([tenantId, drawId, userId, kind]);kind 字符串,取值 WIN_NOTICE / BIG_WIN 由本单纯层定常量)
两库 db push 输出「now in sync」;共享客户端已 generate

⑧ 守卫 ⑤ 的锚
$ grep -n "accruePostSettlement" test/lotterySettleDeferred.test.ts
151:  const fin = codeOnly(regionFrom(LOTTERY, 'async function finalizeDraw', '\nasync function accruePostSettlement', '守卫⑤ finalizeDraw'));
```

## 4. 完成判据

### 先证明测量工具是对的
- [ ] 用来数「几封信 / 几条标记 / 几个锚」的查询,先在**改之前的代码**上跑一期「3 个中奖玩家、1 个过大奖阈值」:数出 3 封中奖信、1 条大奖标记、0 个锚;对不上先解释**数字差**再往下(比如别的 E2E 在同一玩家身上留下的旧信 —— 人群必须由用例自建租户圈定)。

### 行为(PRD §4 六条 + 基本面)
- [ ] **基本面**:一期结完,每个中奖玩家恰好一封中奖信(文案与改前逐字相同)、过阈值的恰好一条大奖标记(detail / 严重度与改前逐字相同)、需要升级的玩家 VIP 等级升上去;输家不收信。
- [ ] **即时投递**:期次「已开奖」的同一轮 `lottery-tick` 结束时,中奖信已发出(不等批量投递);把即时投递注入失败,批量兜底后恰好一封。
- [ ] **G5 中途失败**:handler 发完前一组信后注入失败(或模拟超时),重试后每个中奖玩家恰好一封信、大奖标记恰好一条。
- [ ] **冲正赛跑**:期次已开奖、即时投递注入失败 → 运营冲正 → 批量兜底跑到该行 → **零封中奖信、零条大奖标记、零个锚**。
- [ ] **冲正穿插分组发信**:注入组大小使中奖人数跨两组,第一组提交后、第二组开始前冲正 → 第二组零封信、零个锚。
- [ ] **上线过渡**:造一期「旧格式已发信、已有旧大奖标记、无锚、结算于 50 分钟前」,handler 处理后不发第二封信、不建第二条大奖标记、锚补齐;另造一封「标题相同但早于该期 `settledAt`」的信,不被当成本期已发。
- [ ] **过渡 · 大奖来源**:玩家在该期结算后于自研游戏中大奖(`big_win`、source 为游戏码)→ 该期仍建自己的大奖标记。
- [ ] 既有 `e2e-lottery` 全部用例仍绿(T01 / T03 / T04 / T05 的全部)。
- [ ] 隔离:handler 的每条查询都带 `ev.tenantId`;两租户各一期同时结完,信、标记、锚逐租户核对不串。

### 守卫与证伪(**两个方向都要断**,每份报错点名被拆的那一项,≥ 8 份)
- [ ] 去掉第 0 步「期次仍是已开奖」→ 冲正赛跑那条红。
- [ ] 去掉每组开头的共享锁复判 → 冲正穿插分组那条红。
- [ ] 锚与信拆成两个事务(先提交锚再发信,或反过来)→ G5 那条红(注入点设在两者之间)。
- [ ] 改回 `create()` + 捕获唯一冲突(而不是 `createManyAndReturn` + `skipDuplicates`)→ 守卫红(ADR-21 约束 1:事务内唯一冲突会 ABORT 整个事务)。
- [ ] 删掉即时投递(只留批量)→ 即时投递那条红。
- [ ] 过渡判断去掉 `createdAt >= settledAt` → 「早于 settledAt 的同标题信」那条红;去掉 `source = 彩种码` → 大奖来源那条红。
- [ ] 文案另写一份(不走共用函数)→ 文案单源守卫红。
- [ ] 大奖阈值另写一份口径 → 守卫红。
- [ ] `test/lotterySettleDeferred.test.ts` ⑤:改锚后证一次它仍会红(往 `finalizeDraw` 里塞一句写 `LotteryDraw` 的非收尾语句之外的写入,或按 ⑤ 原本的证伪方式)。
- [ ] 注入口在非 E2E 文件里被调用 → 守卫红。
- [ ] 证伪在自己的 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`。
- [ ] `scripts/e2e-lottery.ts` 单独跑一次 `EXIT=0`(留档);另跑一次 `scripts/e2e-promo-executor.ts` 与 `scripts/e2e-backfill.ts`(投递注册表多了一个订阅者)各 `EXIT=0`。
- [ ] 改前、改后各跑一次 `node scripts/scan-rawsql-tenant.mjs`(留档):新增的共享锁查询落在「带租户条件」档。

## 5. 文件触碰面

- 写:`src/lib/lottery.ts`(`finalizeDraw` / `settleDraw` 收尾 · 删 `accruePostSettlement` · 注入口)· `src/lib/promoSubscribers.ts` · `src/lib/` 下新文件(handler、纯模块)· `src/lib/risk.ts`(阈值纯函数 · `raiseFlag` 可选事务客户端)· `test/lotterySettleDeferred.test.ts`(⑤ 改锚)· `test/lotterySettleBatchInjection.test.ts`(注入口守卫,若同文件)· `test/` 下新测试文件 · `scripts/e2e-lottery.ts` · `docs/flows.md` · `docs/product-architecture.md` · `docs/features.gen.py` + `docs/features.xlsx`(条件)· `docs/handover-deployment.md` · `docs/roadmap.md` · `docs/modules.md`(只经 `docs:sync`)· `scripts/rawSqlTenantScopes.mjs`(条件)· `docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t06b/`
- **不碰** `prisma/`、`src/lib/reporting.ts`、`evaluateLotteryHedge` 与整期冲正的回收逻辑、`src/lib/notifications.ts`(只读它的字段写法)、`src/lib/vipXp.ts` / `src/lib/vipConfig.ts`(只调用)、`scripts/dbScriptScopes.ts`、`scripts/test-rewards.mjs`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 先读 `src/lib/CLAUDE.md`、`.claude/rules/money-and-ledger.md`(本单不动钱,但锚的写法要守 ADR-21 约束 1:事务内不许 `create()` + 捕获唯一冲突)、`.claude/rules/multi-tenant-isolation.md`、`.claude/rules/change-discipline.md`。
- C 档:在回报第 ① 段列「这次验证把什么恒定住了」(至少:并发 = 1 · 时钟 · 共享库上别人的 `lottery-tick` / 批量投递会不会先把你的投递行处理掉)。**改了写入点,先列消费方**:`lottery.settled` 的全部订阅者、站内信的读者(玩家消息中心、客服取数)、`big_win` 风控标记的读者(风控告警页、首页「今日动态」大奖)。
- 站内信 / 风控告警文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **共享库**:`betting_test` 是多个会话共用的;别的会话的 `lottery-tick` 与批量投递 `promo-dispatch` 可能先把你的期次结掉、把你的投递行处理掉 —— 「即时投递注入失败 → 批量兜底」这类用例要能分辨「兜底是谁做的」,被别人抢先时点名原因红,不许静默误判。**不许清空任何全局表**(教训 L-141),**不许自建一次性库**(L-142 待 PO 定)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;指挥官在合并提交上独立复跑 `e2e-lottery`。
- 关卡验收(收口时一次,D-282 ④)复验 PO 验收清单第 2、3、6 条。

# 【自动派单模式 · 指挥官追加,子代理必读】
- 你是指挥官 spawn 的执行子代理,在独立 worktree 里干活;主工作树与别人的分支一个字节都不碰。
- 遇到 CLAUDE.md 第 0 步「必须问」的五类(范围 / 归属 / 口径 / 与既有冲突 / 真金)—— **停下来**,
  把问题(选择题 + 你的推荐)和已完成的部分一起写进回报,**不许猜一个默认值往下做**。
  能从文档或先例推断的照旧自己定,回报里写「我选了 X,因为 Y」。
- 交付物在本 worktree 里**提交到当前分支**(只 add 自己动过的路径,禁 -A);**不合并、不推、不动 master**。
- **worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
  `node_modules` 是从主树软链过来的**共享**目录,`generate` 会把共享 Prisma 客户端改成你这个分支的形状;
  `db push` 会把你分支的 schema 推进**两个共享数据库**,别的子代理的 schema 当场作废。
  改了 `prisma/schema.prisma` 的任务:只改文件 + 写守卫,**不 push、不 generate**,在回报第 ① 段
  写明「schema 有改动,等指挥官合并后统一 push」。单测里需要新字段的类型时用 `as` 断言过渡并注明。
- **验证用 `npm run typecheck` / `npm test`,各占一次命令调用,不直接调 tsc / tsx**:两者过本机重活闸
  (同一时刻只跑一件,别的会话在跑就排队)。**退出码 75 = 排队超时、命令没有运行**,稍后重跑,不是红。
- 回报固定五段,少一段按未完成处理:
  ① 做了什么(文件级)· ② 物证(判据输出末行 EXIT= · 证伪留档路径,每份末行 EXIT=1)·
  ③ 停下来的问题(没有就明写「无」)· ④ 未做的与原因 · ⑤ 自曝(没有就明写「这轮没有」)。
  指挥官只核物证,不信自述。
