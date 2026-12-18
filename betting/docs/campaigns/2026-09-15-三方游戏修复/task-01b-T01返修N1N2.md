# T01b · T01 关卡验收返修:Adjust 正数不许绕过作废检查 + 事后信号不依赖时间先后(N1 · N2)

> 战役「三方游戏修复」返修单(**C 档**:资金判定 + 钱包 + 守卫登记表 + 纯层检测,跨 ≥3 层)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`。落实的裁决:**D-266**(N1 修 · N2 窗口接受、事后信号修)。
> 来源:T01 独立关卡验收 🔴 报告 `docs/reviews/REVIEW-三方游戏钱包资金检查-2026-09-15.md`(冻结,不改;§5.5 / §5.6 / §7)。
> **从 master 起分支**(含 T01 合并 `e0b310b0` 及其后的台账 / PRD 提交,或更新),在自己的 worktree 里干活。**这是 T01 的返修,不是新分支重开 —— 直接在 `e0b310b0` 之后的 master 上分支即可,不需要回到 T01 原 worktree。**

## 1. 背景

T01 关卡验收(只读、冻结快照 `e0b310b0`)查出两个真金问题,PO 均已裁「修」:

- **N1**:EliteHubz `/refund` 的 Type 8「Adjust 正数」是一条无原注入账通道,今天只受无锚阈值(单笔默认 $500)约束,**不查这一局是否已被人工作废或被对方取消**。验收子代理实测:局作废退回 $40 后,再来一笔 Adjust +$20,受理、余额 $100→$120。根因:入账步骤登记表 `test/providerCreditSteps.ts` 把整个 `ehRefund` 函数登记为**一行**、方向 `principalBack`(退回本金),`voidGate.gate: false`(理由「退回的是玩家自己的本金…Adjust 正数由阈值闸管」)——**这句理由本身就是错的**:退款族(取消整局 / 取消指定交易)与 Adjust 正数是**两个相反的资金方向**,挤在同一行、同一个 `voidGate` 值下,方向检查看不见 Adjust 那一支该挂作废检查。
- **N2**:平台悬单面板「作废之后对方又动了这一局」表(`src/lib/pendingRoundsSpec.ts` 的 `foldVoidedThenTouched`)用 `r.createdAt > voidedAt` 判定「作废之后又来了一笔」。当派彩事务与作废操作并发、且**派彩行的落库时刻早于作废行**(检查在事务外、二者无共同锁)时,这笔本该被标记的入账在时间序上「更早」,`later` 过滤不到它 —— 双付发生了,而运营看的这张表**一行都不出**。

## 2. 范围 + 明确不做

### A · N1:Adjust 正数挂作废 / 取消检查
- `test/providerCreditSteps.ts`:把 `ehRefund` 那一行**拆成两行**——
  - 「`/refund` 退款族(取消整局 Type 4 / 取消指定交易 Type 9 / 收回派彩 Type 17)」,方向 `principalBack`(或对应减钱方向),`voidGate.gate: false`(理由不变:退的是玩家自己的钱,作废时机不影响退款合法性);
  - 「`/refund` Type 8 Adjust 正数入账」,方向改为**局内派彩类**(与 `ehWallet` / `ehPromoWin` 的 `unanchoredCredit` 同一档,或你认为更准确的新方向,写理由),`voidGate.gate: true`。
- `src/integrations/elitehubz/wallet.ts` 的 `ehRefund`:对 `type === EH_REFUND_TYPE.ADJUST && amountCents > 0n` 这一支,在走 `ehUnanchoredGate` 之前(或之后,你定顺序并写理由 —— 判据:作废检查与无锚阈值检查都必须挡住,谁在前不影响结论,但要避免其中一个被短路跳过)先调 T01 已有的共用件 `refuseIfRoundVoided`(`src/lib/providerRoundVoid.ts`),命中 → 拒(`verb: 'refund_adjust'`,回什么码由你定:与 N1 报告里 EliteHubz 派彩类拒绝同码 403,还是沿用 `/refund` 现有码,写理由)。
- **不许误伤正常路径**:取消整局退本金、取消指定交易退本金、收回派彩(Type 17 减钱)三支**不挂**这道检查(它们本来就是在处理作废/取消场景,挂上会把合法的退款流程堵死)。只有 Adjust **正数**这一支挂。Adjust **负数**(扣钱)同样不挂 —— 扣钱不可能造成多发。

### B · N2:事后信号不依赖两行谁先落库
- `src/lib/pendingRoundsSpec.ts` 的 `foldVoidedThenTouched`:**判据从「时间先后」改成「作废标记是否存在 + 是否有未被这次作废本身核销的入账类行」**。具体做法由你设计,硬约束:
  1. **不依赖 `createdAt` 的先后比较**做判定的核心逻辑(可以用 `createdAt` 做展示排序,但不能用它决定「算不算」);
  2. 一局若有作废锚(`isVoidTxRef`)且存在**任何**入账类型的行(WIN / CREDIT / ADJUST 正 / 派彩类)**不是作废本身的反转腿**,一律计入,不论该行的 `createdAt` 早于还是晚于作废行;
  3. 既有的「未作废的局不进这张表」「已作废且之后没有任何动静的局不进这张表」两条行为不能变(不能把这张表变成把所有作废局都列出来)。
- 用一条**真正的并发用例**证明修复生效(不是纯函数喂固定数据):构造「派彩事务开始 → 作废提交 → 派彩事务提交(晚于作废)」这个时序,派彩行的 `createdAt` 因为事务提交延迟而**晚于**作废行也好、**早于**也好,两种时序都要能被 `foldVoidedThenTouched` 抓到。测试库里造这个时序:两个事务分别控制提交时机(用 `await new Promise` 卡住一个事务、先提交另一个,再放开),或直接构造两行 `createdAt` 故意早于 `voidedAt` 的夹具数据(**纯函数层面可以这样验,但至少要有一条独立的说明写清楚「为什么这样验证等价于验证了真实并发」**)。

### C · 数同类(纪律 ①「查出一个缺陷先数同类,不是先修」)
- N1 的根因是「守卫按登记表的一整行判方向,而实现里那一行内部混了两个方向」。**扫一遍 `test/providerCreditSteps.ts` 全表**:cryptogame 与 EliteHubz 其余每一行,是否也存在「一个函数内部有多个资金方向分支,却只登记了一行」的情况(尤其看 `ehWin` / `ehComplete` 有没有减钱分支、`cgRollback` 有没有加钱分支)。查到就在回报里报,**是否顺手修**由你判断并写理由(本单目标是堵 N1 的洞,不是重做整张表;若数量大,登记进 roadmap 而不是本单展开)。

### 明确不做
- 不改 T04(`src/app/admin/rounds/` 等)、T07(BetNSettle,尚未合入)相关文件。
- 不改 `ehRefundSpec.ts` 的 `planAdjust` 判定逻辑本身(金额、`needsUnanchoredGate` 的算法不变)—— 只加作废检查这一道闸,不碰既有判定。
- 不改 schema(**本单不新增模型、不加列**)。
- 不写 `docs/CHANGELOG.md`(指挥官写)、`docs/product-architecture.md` / `docs/integrations.md`(T05 统一回写,要点写回报 ④)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `test/providerCreditSteps.ts`:`ehRefund` 拆成两行 |
| 2 | `src/integrations/elitehubz/wallet.ts`:`ehRefund` 的 Adjust 正数分支挂作废检查 |
| 3 | `src/lib/pendingRoundsSpec.ts`:`foldVoidedThenTouched` 判据改为不依赖时间先后 |
| 4 | 数同类结果(回报 ①,是否有连带修改按你判断) |
| 5 | 守卫(新测试或改 `test/providerCreditSteps.test.ts` / `test/pendingRoundsSpec.test.ts` 一类既有文件,若不存在就新建)+ 行为用例 |
| 6 | 证伪留档 `docs/campaigns/2026-09-15-三方游戏修复/verify/t01b/*.log`(`.log` 被 gitignore,不 `git add -f`)+ `证伪摘要.md`(进 git)|
| 7 | 恒定量清单 `verify/t01b/恒定量.md`(C 档,重点是「并发」那一维 —— 本单直接修的就是这一维的暴露面)|

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 三方钱包 Adjust 那一句补上作废检查(本批只有你写 flows.md,若在途则写进回报 ④)|
| 新增模块 / 新文件落点 | ❌(条件)| 若新建纯层文件才 `docs:sync` |
| 新增功能 / 阶段推进 | ❌(不归你)| T05 |
| 已实现功能 → 功能清单 | ❌(不归你)| T05 |
| 「加功能要动哪几层」 | ❌ | 约定没变(登记表本来就要求逐条拆到资金方向,本单是在纠正一次没做到位的登记,不是新约定)|
| 充值/提现/账本/隔离逻辑 → rule | ❌ | 不改判定算法,只加一道闸;`money-and-ledger.md` 的规则原文改动已在 T05(D-269)|
| 新增 / 改后台页面 | ❌ | 不改页面 |
| 玩家侧口径 → 知识库 | ❌ | 玩家无感 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master 含 `e0b310b0` 及其后台账,2026-09-15,指挥官逐条核过)

```
① N1 验收报告实测(冻结快照 e0b310b0 上取得)
$ cat docs/reviews/REVIEW-三方游戏钱包资金检查-2026-09-15.md   # §5.5「N1 取证」
(作废退回 4000 分 → 完结 $25 被拒 401 → Adjust +$20 受理 code=0,余额 10000 → 12000 分)

② 入账步骤登记表把 ehRefund 整个登记成一行、退回本金方向、voidGate 关闭
$ grep -n "fn: 'ehRefund'" -A 8 test/providerCreditSteps.ts
108:    provider: 'elitehubz', fn: 'ehRefund', label: '/refund(取消整局 / 取消指定交易 退本金;Type 8 Adjust 正数入账)',
109-    direction: 'principalBack',
110-    voidGate: {
111-      gate: false,
112-      why: '退回的是玩家自己的本金;作废写的 REFUND 行已让「未退回部分」为 0,再退由 ALREADY_REVERSED 挡。Adjust 正数由阈值闸管',
113-    },
114-    unanchoredGate: { gate: true, why: 'Type 8 Adjust 正数没有前置下注,与 /wallet Credit 同一类风险(T07)' },

③ 判定层 Adjust 分支(不改这里的算法,只在钱包层加一道闸)
$ grep -n "function planAdjust" -A 10 src/lib/ehRefundSpec.ts
315:function planAdjust(input: EhRefundInput): EhRefundOutcome {
319-  return plan({
320-    deltaCents: input.amountCents,
321-    legs: [{ refTxRef: null, amountCents: abs, kind: 'adjust' }],
322-    needsUnanchoredGate: input.amountCents > 0n,
323-    scope: 'transaction',
324-  });

④ 共用作废检查件的签名(直接复用,不改它)
$ grep -n "export async function refuseIfRoundVoided" -A 10 src/lib/providerRoundVoid.ts
71:export async function refuseIfRoundVoided(
72-  p: RoundVoidProbe & { verb: string; cents: bigint },
78-  reject: (voidedAt: Date) => Error,
79-  opts?: { rejectRefunded?: (lastRefundJournalEntryId: string | null) => Promise<Error> },
80-): Promise<RoundCreditCheck>

⑤ N2:判据按 createdAt 先后
$ grep -n "export function foldVoidedThenTouched" -A 20 src/lib/pendingRoundsSpec.ts
326:export function foldVoidedThenTouched(txns: readonly PendingTxnLike[]): Array<{...}> {
338:    const voids = rows.filter((r) => isVoidTxRef(r.txRef));
340:    const voidedAt = voids.reduce((m, r) => (r.createdAt < m ? r.createdAt : m), voids[0].createdAt);
341:    const later = rows.filter((r) => !isVoidTxRef(r.txRef) && r.createdAt > voidedAt);
342:    if (later.length === 0) continue;

⑥ N2 验收报告纯函数取证
$ cat docs/reviews/REVIEW-三方游戏钱包资金检查-2026-09-15.md   # §5.6「N2 取证:并发窗口」
(派彩行先插入、作废后提交 → 事后表命中 0 行)
```

## 4. 完成判据

### 行为(E2E / 单测逐条一个编号)
- [ ] N1:局被人工作废 → 对方发 Adjust 正数 → 拒(不入账,风控标记落一条,`cause: 'manual_void'` 或对应值);局被对方取消(K-01 判定命中)→ 同上,`cause: 'provider_cancelled'`。
- [ ] N1:未作废 / 未取消的局 → Adjust 正数照常入账(不许误伤正常路径,这是本单最容易犯的方向)。
- [ ] N1:同一局的退款族三支(取消整局 / 取消指定交易 / 收回派彩)在局已作废时**仍然放行**(它们本来就是处理这种局面的路径,不许被新加的检查挡住)。
- [ ] N1:Adjust 负数(扣钱)不受影响,作废与否都照常处理。
- [ ] N2:构造「派彩事务提交晚于作废提交,但派彩行 `createdAt` 早于作废行 `createdAt`」的夹具(或真并发用例)→ `foldVoidedThenTouched` 仍然把这一局列出来。
- [ ] N2:未作废的局、或作废后再无任何动静的局 → 不出现在这张表里(既有行为不能破坏)。
- [ ] 隔离:两处改动都不引入跨租户查询。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项,≥ 6 份)
- [ ] N1:把 `ehRefund` 的 Adjust 分支挂的检查拿掉 → 用例红;把检查错误地也挂到退款族三支上 → 「未作废时退款族正常放行」用例红(证明误伤)。
- [ ] N1:登记表把 Adjust 那一行的 `voidGate.gate` 改回 `false` → 守卫红(如果守卫是从登记表读取并断言实现调用了对应函数,这条应天然覆盖;若守卫独立于登记表判断,单独证伪）。
- [ ] N2:`foldVoidedThenTouched` 改回按 `createdAt > voidedAt` → 早于作废时刻的派彩行用例红。
- [ ] N2:「未作废局不进表」「作废后无动静局不进表」两条各证伪一次(拆掉判据的其余部分,不能只删「早于」修复那一步就把这两条也带崩)。
- [ ] 证伪在独立 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ);**退出码 127 / 75 的那一份不算数**(教训 L-132)。

### C 档
- [ ] 动手前按 `.claude/rules/change-discipline.md` 列恒定量,重点写「并发」这一维:N2 本身就是在修「并发 = 1」这条盲区暴露出的一个洞,落 `verify/t01b/恒定量.md`。
- [ ] 合入清单六条逐条过,结论写进回报 ①;第 6 条「两套并存」:`ehRefund` 内部现在有「挂检查」与「不挂检查」两条分支路径,写清哪一半刻意不同(Adjust 正数 vs 退款族)、为什么(资金方向相反)。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(开工基线是合入 `e0b310b0` 之后的 5929,先确认);`npm run docs:check` → `EXIT=0`;既有 `scripts/e2e-wallet-fund-gates.ts` 单跑 → `EXIT=0`(证明没碰坏 T01 原有行为)。

## 5. 文件触碰面

```
src/integrations/elitehubz/wallet.ts(仅 ehRefund 函数内 Adjust 分支)
test/providerCreditSteps.ts
src/lib/pendingRoundsSpec.ts(仅 foldVoidedThenTouched)
test/(新守卫或改既有守卫文件,与上面两处一一对应)
docs/flows.md(条件)
docs/campaigns/2026-09-15-三方游戏修复/verify/t01b/
```
**只读参照**:`src/lib/providerRoundVoid.ts`(调用 `refuseIfRoundVoided`,不改判定)、`src/lib/risk.ts`(调用 `raiseVoidedRoundCreditFlag`,不改)。**不碰** T04 / T07 的文件(见各自派单 §5)、`prisma/` · `docs/CHANGELOG.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/features.gen.py`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,主树有人在途就在回报里写明(隔离机制拒绝时改用逐文件 `cmp` 比对主树与 master,并注明是代理判断)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里(隔离机制拒绝时分开跑并在回报自曝)。
- **与 T04 / T07 并行**:触碰面互不相交(见 §5「不碰」),三者可同时跑。
- **资金**:读 `.claude/rules/money-and-ledger.md`(「无缝钱包撞唯一约束」「敞口护栏必须覆盖每一条下注路径」)与 `src/lib/CLAUDE.md`;拒收路径一分不动;业务拒绝不抛裸 `Error`。
- **隔离**:读 `.claude/rules/multi-tenant-isolation.md`;新查询带 `tenantId`。
- **worktree 环境**:没有 `.env` —— 用 runner 把主树 `.env` 读进进程环境再跑 E2E(库名换 `betting_test`,不落盘不打印);`node_modules/.bin` 不在 worktree 里,**测试一律经 `npm run` / `npm test`,裸调 `tsx` 退出码 127 = 没运行,不是红**(教训 L-132);串联命令里每个检查后面跟 `|| exit 1`(教训 L-133)。
- 造数据只连 `betting_test`;本机 `betting` 只许读。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。
- 不合并、不推、不动 master;不跑 `prisma generate` / `db push` / `npm run build`。

### 提交
```
T01b 返修:Adjust 正数挂作废/取消检查(N1)· 事后信号不依赖时间先后(N2)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:合并验证目录里对合并提交跑 typecheck / 单测 / docs:check;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上。本单不改页面,实机证据条款不适用(回报写明「不改页面」)。
- 合入后**触发第二次 T01 关卡验收**(只重测 N1、N2 两项,原报告冻结不改,照六合彩战役「收口关卡 · 重判」的先例)。
- **回报固定五段、中文**:① 做了什么(文件级;数同类结果;两处闸的先后顺序与理由;合入清单六条)② 物证(`EXIT=` · `# tests` · 证伪摘要 · 恒定量)③ 停下来的问题(没有写「无」)④ 未做的与原因(含给 T05 的回写要点)⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(C)与理由。
