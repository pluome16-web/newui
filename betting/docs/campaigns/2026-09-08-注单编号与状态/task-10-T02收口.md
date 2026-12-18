# T10 · T02 收口:超时单独筛 + 旧编号改新号 + 文档回写 + SQL/纯层对账守卫

> 战役「注单编号与状态整改」第 10 单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md`(裁决 D-102 ~ D-118,**编号对照见 §3a**)·
> PRD `docs/prd/2026-09-08-round-number-and-status.md`(已冻结;与本单冲突处**以 plan 的裁决为准**,主要是 D-115 / D-116)。
> **从 master 起分支。** 下文行号取自 master `89bd59b` 前后,master 常被别的会话推进 —— **开工第一步按取证命令重新 grep 一遍行号**。

## 1. 背景

T02 已合进 master(`4033c4a`):后台游戏注单页的三方局多了「待结算」档,cryptogame 按对方给的「预定结算时刻」判,
平台悬单表共用同一个判据。它留下四件收尾:

1. **PO 定「待结算 · 超时」要能单独筛**(裁决 D-116)。今天下拉里只有一个「待结算(第三方)」,超时只是它的黄色显示变体。
2. **本战役的裁决改过号**。原 D-74 ~ D-84 与另两个战役撞号,现为 D-102 ~ D-112(plan §3a)。T02 在代码注释和测试标题里引用的是旧号,
   而那些旧号在 master 上**现在属于别的战役** —— 读代码的人按号去翻,会翻到一条不相干的裁决。
3. **文档说错了一句话**:功能状态页 `product-architecture.md` 与流程文档 `flows.md` 都写着悬单判定「三家通用」,
   T02 之后不成立(cryptogame 看预定结算时刻;缺时刻按已结算处理,PO 已接受,裁决 D-115)。功能清单也没提新状态。
4. **「还在等吗」这条判据有 SQL 与纯层两份实现,只有一条读源码的守卫钉着**(查写法是不是 `NOT IN`)。
   项目纪律 ②ˣ:读源码证明得了写法,证明不了此刻两边算出同一个答案。T02 判据 B12 只满足了一半,本单补一条会红的行为对账。

## 2. 范围 + 明确不做

### A · 「待结算 · 超时」单独可筛(D-116)

- 下拉新增一项「待结算 · 超时(第三方)」。**显示用的标签键 `ROUND_PENDING_OVERDUE` 已经在 `STATUS_TAGS` 里,不要再加第二个**;
  需要加的是**筛选值**(今天 `RoundStatusFilter = '' | RoundStatusKey`,要能容纳这一项 —— 类型怎么扩由你定,写明理由)。
- **两档互斥**(裁决 D-116,口径已定,不要改):
  - 「待结算」= 还在等 **且未超时**(蓝);
  - 「待结算 · 超时」= 还在等 **且已超时**(黄);
  - 两者的并集 = 全部还在等的局,交集为空。理由:运营在列表里看到什么标签,就该能筛出什么标签。
- **超时的判据只有一份**:显示层的 `adminRoundSpec.pendingOverdue(firstBetAt, now, pendingRoundHours)`(用 `>=`)。
  SQL 侧的边界**必须与它一致**(「刚好等于阈值」两边都算超时),并由 D 段的对账钉住。
- 自研局两档都**整源跳过**(`statusAppliesTo(…, 'inhouse') === false`),与已有的「待结算」「已退款」同形。
- 阈值沿用平台级 `pendingRoundHours`(`adminRoundList` 已经读了它),**不新开配置项**;需要的话把它传进 SQL 的入参。

### B · 本战役旧编号改新号(D-114)

只换编号,**上下文一个字不动**。对照:**D-77 → D-105 · D-82 → D-110 · D-83 → D-111 · D-84 → D-112**(代码里只出现这四个)。

**要改的**(按取证 ① 重新 grep 核对,master 移动过就以你 grep 到的为准):

| 文件 | 行 | 旧号 |
|---|---|---|
| `src/app/platform/provider-settlement/PendingRoundsPanel.tsx` | 181 | D-84 |
| `src/components/admin/index.tsx` | 136 | D-82 |
| `src/lib/adminRoundSpec.ts` | 42 | D-77 |
| `src/lib/pendingRounds.ts` | 119 | D-77 |
| `src/lib/pendingRoundsSpec.ts` | 175 / 185 / 191 / 193 | D-77 / D-84 / D-77 / D-84 |
| `src/lib/providerCapabilities.ts` | 63 | D-77 |
| `src/lib/supportDataShape.ts` | 274 / 281 / 283 | D-82 / D-82 / D-83 |
| `test/adminRoundSpec.test.ts` | 74 / 94 / 104 / 277 / 325 | D-82 / D-84 / D-82 / D-77 + D-82 / D-82 |
| `test/pendingRoundsSpec.test.ts` | 254 · 269 · 274 · 275 · 281 · 283 · 289 · 296 · 304 · 316 · 331 | D-77(316 行另有 D-84) |
| `test/providerCapabilities.test.ts` | 21 | D-77 |
| `test/supportDataShape.test.ts` | 143 | D-82 |

**同形但绝不许动**:
- `src/app/admin/game-plane/GamePlaneForm.tsx:143` 的 **D-75** —— 那是「返水按场馆定价」战役的裁决;
- `test/campaignLedger.test.ts` 里的 **D-80 / D-81** —— 那是编号守卫的示例夹具;
- 提交信息 `82fc181` / `71fc8ec` 里的旧号 —— 改不了,plan §3a 负责对照;
- `docs/campaigns/2026-09-08-注单编号与状态/verify/task-01/` 与 `verify/task-02/` 下的证伪留档 —— **证据冻结,不改**。

### C · 文档回写(照 CLAUDE.md「文档回写」表逐行过了一遍,命中的是下面四份)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 新增 / 改已实现功能 → 功能清单 | ✅ | `docs/features.gen.py` 两行 + **跑 `npm run features`**,把重生成的 `docs/features.xlsx` 一起提交 |
| 新增 / 改业务流程 → `flows.md` | ✅ | 悬单判定那一节 |
| 功能状态 → `product-architecture.md`(状态唯一来源) | ✅ | 注单那一行 + 悬单那一段 |
| 新增 / 改后台页面 → 实机验收 | ✅ | 见 §4 实机条款 |
| 玩家侧口径 → `knowledge-base-player.md` | ❌ | 本单只改后台筛选与内部判据,玩家与 AI 客服能看到的词不变 |
| CHANGELOG | ❌(不归你) | 本战役的 CHANGELOG 由指挥官写(裁决 D-73) |

要写对的三件事(措辞由你定,事实不许错):
1. **悬单判定不再是「三家通用」**。三家通用的是「局键」与「什么算下文」;**「没有下文」怎么读按供应商的结算信号分**
   (能力表 `settlementSignal`):EliteHubz `explicit` —— 输了也落完结锚,没有下文 + 过阈值才算悬;
   cryptogame `payoutOnly` —— 输了不发任何事件,**看预定结算时刻**:没到 = 还在等,到了仍无派彩 = 输局;
   **缺预定结算时刻 = 按已结算处理**(D-115,PO 已接受,理由与代价见 plan D-115 那行)。
   同一个判据同时驱动租户注单页的「待结算」与平台悬单表。cryptogame 到点无派彩的局**不在悬单表、不能从那里作废**(D-112)。
2. 注单页三方局的状态多了「待结算」「待结算 · 超时」两档,**两档各自可筛、互斥**(D-116)。
3. **不许手写计数**(`test/docFacts.test.ts` 会对着代码核);保留被推翻的旧句作留痕的话,**同一行带「勘误」二字**(纪律 ②ʸ)。

### D · SQL 与纯层对「还在等」给同一个答案(补 T02 判据 B12)

扩 `scripts/e2e-rounds-fold.ts`(它已在回归聚合器里,`scripts/test-rewards.mjs:175`,跑 `betting_test`)。
今天它只造 EliteHubz 的行、只比投注 / 派彩 / 退款 / 时间,**没比「还在等」**。补:

- 造数至少覆盖七种形状:cryptogame 只有下注 × {预定结算时刻在未来 · 已过 · 为空};
  EliteHubz 只有下注 × {阈值内 · 阈值外};EliteHubz 下注 + `COMPLETE`;EliteHubz 下注 + `ADJUST`。
- 对每一局断言:SQL 折出来的 `awaiting` **===** 纯层 `awaitingSettlement(...)` 对同一批行给的结论;
- 断言 A 段两个筛选项在 SQL 侧的结果,与 JS 侧用 `awaitingSettlement` + `pendingOverdue` 算出来的**互斥划分逐局相同**;
- 边界:在阈值 **−1 分钟** 与 **+1 分钟** 各放一局,两侧对「超时」的结论一致(精确等于阈值的那一刻受时钟抖动影响,不要依赖它)。

### 明确不做

- **不改 `docs/commander-protocol.md`**(三处协议改动由 PO 指定的另一个会话做,裁决 D-118);
- 不碰注单号(T03 起)、不动 `prisma/schema.prisma`、不建表;
- 不改 AI 客服的数据源(T09);不改玩家知识库;
- 不写 CHANGELOG(D-73);不改任何证伪留档;不改别的战役的编号。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | A 段:`adminRoundSpec.ts`(筛选值 + `statusAppliesTo`)· `providerRoundsSql.ts`(`statusCond` 两档互斥 + 阈值入参)· `adminRoundList.ts`(把阈值传进 SQL)· `RoundsTable.tsx`(下拉加一项) |
| 2 | B 段:上表 11 个文件的编号替换 |
| 3 | C 段:`docs/product-architecture.md` · `docs/flows.md` · `docs/features.gen.py` · `docs/features.xlsx` |
| 4 | D 段:`scripts/e2e-rounds-fold.ts` |
| 5 | 测试:`test/adminRoundSpec.test.ts` 补两档互斥与整源跳过的用例 |
| 6 | 证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-10/*.log`,≥4 份,每份末行 `EXIT=1` |

### 取证 ① 旧编号现在在哪(开工先重跑这条)

```
git grep -n -E "(^|[^0-9A-Za-z-])(D-7[4-9]|D-8[0-4]|L-4[5-7])([^0-9]|$)" master -- src test scripts
```
2026-09-10 的输出(节选;全表见 §2 B):`PendingRoundsPanel.tsx:181 D-84` · `components/admin/index.tsx:136 裁决 G/D-82` ·
`adminRoundSpec.ts:42 裁决 G/D-77` · `pendingRounds.ts:119 D-77` · `pendingRoundsSpec.ts:175,185,191,193` · `providerCapabilities.ts:63 D-77` ·
`supportDataShape.ts:274,281,283` · `test/adminRoundSpec.test.ts:74,94,104,277,325` · `test/pendingRoundsSpec.test.ts` 11 行 ·
`test/providerCapabilities.test.ts:21` · `test/supportDataShape.test.ts:143` · **不许动**:`GamePlaneForm.tsx:143 D-75` · `test/campaignLedger.test.ts` D-80/D-81 共 15 行。

**这些旧号只出现在注释、测试标题和断言提示语里,没有任何断言去源码里比对编号字面值**:
```
git grep -n -E "(match|includes|indexOf|test)\([^)]*D-(7[4-9]|8[0-4])" master -- test/ ':!test/campaignLedger.test.ts'
```
→ 命中的全是 `test('…')` 的标题。改哪边都不会让断言红。

### 取证 ② 超时今天只是显示变体,下拉只有一项

```
$ git show master:src/app/admin/rounds/RoundsTable.tsx | grep -nE "ROUND_PENDING|STATUS_OPTIONS"
89:const STATUS_OPTIONS = [
95:  { value: 'ROUND_PENDING', label: '待结算(第三方)' },
261:        <StatusTag status={v === 'ROUND_PENDING' && r.pendingOverdue ? 'ROUND_PENDING_OVERDUE' : v} />,

$ git show master:src/lib/adminRoundList.ts | grep -nE "pendingRoundHours|pendingOverdue\("
139:  const { pendingRoundHours } = await providerLimitsFor(null, PENDING_LIMITS_PROVIDER);
263:        pendingOverdue: r.awaiting && pendingOverdue(r.firstBetAt, now, pendingRoundHours),

$ git show master:src/lib/adminRoundSpec.ts | sed -n 131,134p
export function pendingOverdue(firstBetAt: Date | null, now: Date, pendingRoundHours: number): boolean {
  if (!firstBetAt) return false;
  return now.getTime() - firstBetAt.getTime() >= pendingRoundHours * 3_600_000;
}
```
SQL 侧:`providerRoundsSql.ts` 的 `statusCond(status, now)`(约第 150 行)里 `ROUND_PENDING` 分支是
`AND NOT a.refunded AND ${pending}` —— **不排除超时**,所以今天选「待结算」会连黄色的一起出来。入参 `ProviderRoundsSqlArgs`(约第 124 行)没有阈值。

### 取证 ③ 「还在等」的纯层判据(D-115 就是在说它的最后一行)

```
$ git show master:src/lib/pendingRoundsSpec.ts | sed -n 195,199p
export function awaitingSettlement(i: AwaitingInput): boolean {
  if (i.hasClosing) return false;
  if (capsOf(i.provider).settlementSignal === 'explicit') return true;
  return i.roundSettleTime !== null && i.now < i.roundSettleTime;
}
```
SQL 版在 `providerRoundsSql.ts` 的 `pendingExpr(now)`(约第 95 行,注释写「与 `pendingRoundsSpec.awaitingSettlement` 是同一条判据」)。

### 取证 ④ 今天钉着两侧一致的只有一条读源码的守卫

```
$ git show master:test/adminRoundSpec.test.ts | sed -n 330,340p
test('⑧ SQL 侧与 JS 侧对「还在等吗」用的是同两份名单,且都写成 NOT IN', () => {
  const sql = read('src/lib/providerRoundsSql.ts');
  const agg = regionFrom(sql, 'hasClosing:', 'settleAt:', 'providerRoundsSql 的 hasClosing 聚合');
  assert.match(agg, /t\.type NOT IN/, 'hasClosing 写成了 IN —— 已完结的局会永远显示待结算');
```
⚠️ **这条守卫按锚点 `hasClosing:` / `settleAt:` / `pendingExpr` 切片**。你改 `providerRoundsSql.ts` 时要么保住这几个锚点,
要么同步改守卫 —— 锚点消失时 `regionFrom` 会直接报「锚点丢了」而不是静默变绿,这是它该有的行为。

### 取证 ⑤ 端到端脚本现状

```
$ git show master:scripts/e2e-rounds-fold.ts | grep -nE "const PROV|assert\.equal\(r\."
27:const PROV = 'elitehubz';
114:    assert.equal(r.betCents, m.bet, `${m.key} 投注不一致`);
115:    assert.equal(r.payoutCents, m.payout, `${m.key} 派彩不一致`);
116:    assert.equal(r.refunded, m.refunded, `${m.key} 退款标记不一致`);

$ git grep -n "e2e-rounds-fold" master -- scripts/test-rewards.mjs
scripts/test-rewards.mjs:175:  ['注单三方折叠 E2E', 'npx', ['tsx', 'scripts/e2e-rounds-fold.ts']],
```
只有 EliteHubz、没比 `awaiting`。它已在回归聚合器里,补的断言会随回归一起跑。

### 取证 ⑥ 文档里那句错话

```
$ git show master:docs/product-architecture.md | grep -nE "游戏注单\(含三方\)|三家通用"
273:- ✅ 提现审核、游戏注单(含三方)
338:  判定在纯层 `pendingRoundsSpec`(**三家通用**,按 `provider` 维度):局键用 `providerRoundKey`
$ git show master:docs/flows.md | grep -n "三家通用"
1076:### 判定(纯层 `pendingRoundsSpec.ts`,三家通用)
$ git show master:docs/features.gen.py | grep -nE "\"交易 / 游戏注单\"|三方悬单报表与人工作废"
85:    ("租户端", "后台运营", "交易 / 游戏注单", …
203:    ("平台端", "平台管理", "三方悬单报表与人工作废", "…三家通用,超过 24 小时…
```
功能清单与 xlsx 的一致性由 `test/docsTooling.test.ts` 钉着:改了 `ROWS` 不跑 `npm run features` 会红。

### 取证 ⑦ 触碰面此刻干净

```
git status --porcelain -- <§5 全部路径>
```
2026-09-10 输出为空;也没有未合进 master 的分支改过这些文件。**开工时再跑一次。**

## 4. 完成判据

### 行为(喂真实数据跑,不许 grep 源码代替)
- [ ] **A1** 选「待结算」:只出「还在等且未超时」的局。
- [ ] **A2** 选「待结算 · 超时」:只出「还在等且已超时」的局。
- [ ] **A3** 两档**无交集**,并集 = 全部还在等的局。
- [ ] **A4** 选任一档,**一条自研局都不出现**。
- [ ] **A5** 阈值 −1 分钟的局属于「待结算」,+1 分钟的局属于「待结算 · 超时」,SQL 与显示层结论一致。
- [ ] **D1** 七种形状逐局:SQL `awaiting` === `awaitingSettlement(...)`。
- [ ] **D2** 两个筛选项在 SQL 侧的结果 === JS 侧互斥划分,逐局相同。

### 改号
- [ ] **B1** 重跑取证 ① 那条 grep:只剩 `GamePlaneForm.tsx:143` 与 `test/campaignLedger.test.ts` 的那些行。
- [ ] **B2** 除新增用例外,测试数量不变(只改了标题 / 提示语,没有断言被删)。

### 文档
- [ ] **C1** `product-architecture.md` 与 `flows.md` 不再把「还在等吗」说成三家通用;写明缺预定结算时刻按已结算处理(D-115)与超时单独可筛(D-116)。
- [ ] **C2** `features.gen.py` 两行已改,`npm run features` 已跑,`docs/features.xlsx` 一并提交。
- [ ] **C3** 没有手写计数。

### 证伪(≥4 份,留档 `verify/task-10/*.log`,末行 `EXIT=1`)
- [ ] **F1** SQL「待结算」分支去掉「未超时」条件 → A1 / A3 / D2 必须红。
- [ ] **F2** SQL 超时边界改成严格大于(与显示层 `>=` 不一致)→ A5 必须红(若只在精确等于时才差,换成把 SQL 阈值偏移 1 小时来证伪,并在留档里写明)。
- [ ] **F3** SQL `pendingExpr` 把缺预定结算时刻当成「还在等」→ D1 必须红。
- [ ] **F4** `statusAppliesTo` 对新筛选值放行自研 → A4 必须红。

证伪恢复纪律:改前 `cp` 字节级备份、**备份与修改同一条命令**;恢复只用该备份,**恢复命令里不许出现 `git`**;
每次证伪各自一份新备份;恢复后 grep 关键行确认。

### 实机(**必须开浏览器**;每个子检查单独一行 —— 教训 L-74:一个勾不许盖住几件事)

复用已在 master 上的实机工具:`docs/campaigns/2026-09-08-注单编号与状态/verify/t02-live/实机验收流程.md`
+ 造数脚本 `verify/t02-live/t02-live-fixture.ts`(造 6 个探针局 S1–S6,`--clean` 精确拆除)。
- [ ] **V1** 状态下拉里同时有「待结算(第三方)」与「待结算 · 超时(第三方)」。
- [ ] **V2** 选「待结算」:S1、S3、S6 出现。
- [ ] **V3** 选「待结算」:**S4 不出现**。
- [ ] **V4** 选「待结算 · 超时」:S4 出现。
- [ ] **V5** 选「待结算 · 超时」:S1、S3、S6 **都不出现**。
- [ ] **V6** 两档里 S2、S5 **都不出现**(它们是已结算 · 输)。
- [ ] **V7** 任一档里没有自研局。
- [ ] **V8** 状态列颜色不变:S1 / S3 / S6 蓝,S4 黄。
- [ ] **V9** 零 console 报错。
- [ ] **V10** 跑完 `--clean`,复查 `betting_test` 残留为 0。

### 收尾
- [ ] `npx tsc --noEmit; echo EXIT=$?` → `EXIT=0`
- [ ] `npm test > <文件> 2>&1; echo EXIT=$?` → `EXIT=0`,`# tests` 比开工前多(新增用例)
- [ ] `npx tsx scripts/e2e-rounds-fold.ts`(`DATABASE_URL` 指向 `betting_test`)→ `EXIT=0`
- [ ] `npm run docs:check` → `EXIT=0`
- ⚠️ 判绿只认退出码,**不许用 `| head -N` 判断有没有错误**(错误在输出末尾)。

## 5. 文件触碰面

```
src/lib/adminRoundSpec.ts
src/lib/providerRoundsSql.ts
src/lib/adminRoundList.ts
src/lib/pendingRoundsSpec.ts            (仅注释改号)
src/lib/pendingRounds.ts                (仅注释改号)
src/lib/providerCapabilities.ts         (仅注释改号)
src/lib/supportDataShape.ts             (仅注释改号)
src/components/admin/index.tsx          (仅注释改号)
src/app/admin/rounds/RoundsTable.tsx
src/app/platform/provider-settlement/PendingRoundsPanel.tsx   (仅注释改号)
test/adminRoundSpec.test.ts
test/pendingRoundsSpec.test.ts          (仅标题 / 注释改号)
test/providerCapabilities.test.ts       (仅注释改号)
test/supportDataShape.test.ts           (仅注释改号)
scripts/e2e-rounds-fold.ts
docs/product-architecture.md
docs/flows.md
docs/features.gen.py
docs/features.xlsx
docs/campaigns/2026-09-08-注单编号与状态/verify/task-10/   (新,证伪留档与实机记录)
```
**与 T03 同触 `src/lib/pendingRounds.ts`**,指挥官不会同时派 T03。除此之外一个文件都不许动;发现别处要改,写进回报。

## 6. 规矩摘要

### 并行会话
- **只 `git add` 自己动过的路径;禁 `git add -A` / `git add .`**。
- **`git commit` 前先 `git diff --cached --stat`**,暂存区里不许有 §5 以外的路径(`git commit` 交的是整个暂存区)。
- **本单要写的四份 `docs/*`,开工前逐份 `git status --short -- <路径>`**;在途就一个字都不碰,退回并在回报里写明。
- 不合并、不推远端、不动 master;报「推没推」前先 `git fetch`。
- **别跑 `npm run build` / `npx prisma generate` / `npx prisma db push`**:会重写共享的 Prisma 客户端,可能弄死本机实例。
- E2E 与实机**只连 `betting_test`**,绝不对 `betting` 做任何破坏性动作。

### 本单涉及的 rule
- `.claude/rules/admin-design.md`:状态一律走 `StatusTag` 注册表、同状态全后台同色同文案(新筛选项复用已有的 `ROUND_PENDING_OVERDUE` 标签,不新加)。
- `.claude/rules/change-discipline.md`:②′ 写完守卫当场证伪 · ②ˣ 判定口径用真数据喂、不许只读源码 · ②⁵ 证伪恢复不许用 `git` ·
  ②ᵃ 按锚点切片的负向断言会静默变绿(用 `test/sliceAt.ts` 的 `regionFrom`)· ②⁷ 一条断言盖多个落点少一个照样绿。
- **改任何对象前先 `grep -rl "<对象名>" test/`**,把钉它的守卫一起列进改动(教训 L-70 —— 上一张单漏列了三个,执行会话只能出界)。
- `src/lib/` 有本地 `CLAUDE.md`,编辑时自动加载。TypeScript 禁 `any`;不留注释掉的代码或 `console.log`。

### 提交
```
T10 注单页「待结算 · 超时」可单独筛(两档互斥)+ 本战役旧编号改新号 + 文档回写 + SQL/纯层对账守卫
```
末尾按仓库约定加 `Co-Authored-By:` 那一行。

## 7. 验收方式

- **指挥官核两层**:
  1. 机械证据 —— 在独立 worktree 检出你的提交跑 typecheck / 单测 / 端到端 / docs:check;证伪留档逐份 `tail -1` 是 `EXIT=1`;`git show --stat` 不出 §5;
  2. **完成判据逐条对到实现上**(教训 L-73,PO 已同意把这一步写进协议)—— 偏离的逐条列出,先裁决再合。
- 实机 V1–V10 你自己先走一遍并留记录;PO 可抽看。
- **回报固定五段**:① 做了什么(文件级)② 物证(命令末行带 `EXIT=`;证伪留档路径;实机记录)
  ③ 停下来的问题(没有就明写「无」)④ 未做的与原因 ⑤ 自曝(没有就明写「这轮没有」)。
  遇到 CLAUDE.md 第 0 步「必须问」的五类**停下来问**;能从文档或先例推断的自己定,写明「我选了 X,因为 Y」。
  **对派单有不同意见时照样停下来说**,不要自己改口径 —— T02 那两处偏离这次碰巧是你们对了,但靠碰巧不行。
