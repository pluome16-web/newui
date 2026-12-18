# T02 · 注单状态补「待结算」+ 状态词统一

> 战役「注单编号与状态整改」第 2 单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md` · PRD `docs/prd/2026-09-08-round-number-and-status.md`(**PO 已批**)。
> 本单**与注单号无关**(那是 T01/T03),只做状态这一件事,可以独立发布。**PO 已定这一单单独先推**(裁决 D-104)。

## 1. 背景

后台「游戏注单」页对三方注单只有五档状态:已结算·赢 / 平局 / 输 / 已作废 / 已退款。判赢输的口径是「派彩 vs 投注」,而三方一局的派彩是流水加总 —— **下注到了、派彩还没到的时候,派彩 0 < 投注,这一局被判成「已结算 · 输」**。

于是「输了」和「对方还没给下文」在这一页上长得一模一样。客服照着页面回玩家「你这把输了」,而实际那一局还在途 —— 这是**现在就在发生**的错话,也是本单要止的血。

判定逻辑**已经存在**:`src/lib/pendingRoundsSpec.ts` 的「悬单」判据(有下注、这一局既没派彩也没退款也没完结),纯层、有单测,目前只服务平台侧「游戏方结算」页。**租户的游戏注单页没有接它。** 本单把它接上,并补上它今天缺的一个前提(见 §2 的坑 A / 坑 B)。

## 2. 范围 + 明确不做

### 做(六件事)

**① 纯层补「供应商维度的结算信号」**(`src/lib/pendingRoundsSpec.ts` + `src/lib/providerCapabilities.ts`)

今天纯层对所有供应商用同一条判据:无 `closes` 行 + 超过阈值 = 悬。**这条对 cryptogame 是错的**,见坑 B。

- 在 `providerCapabilities.ts` 的能力表加一个字段,建议名 `settleSignal: 'closeEvent' | 'scheduledTime'`:
  - `elitehubz` → `'closeEvent'`(它输局也会落一行完结锚,见取证 ④)
  - `cryptogame` → `'scheduledTime'`(输局什么都不落,只能看预定结算时刻)
  - **其余每一档(含 pp 与 `capsOf` 的兜底)→ `'closeEvent'`** —— 那是**今天的行为**,保守的一边;新供应商不表态就沿用现状,而不是掉进一个没人验过的分支。
- 纯层据此判定,**读侧一律不许 `if (provider === 'cryptogame')`** —— 供应商差异只在能力表上表态一处。

**② `adminRoundSpec.ts` 加两个状态键**

- `ROUND_PENDING`(「待结算」)与 `ROUND_PENDING_OVERDUE`(「待结算 · 超时」)。
- **两个键,不是一个键 + 两种颜色**:后台规范是「同状态全后台同色同文案」,同一个键按数据变色会破它(理由已写进 PRD,不要合并)。
- `statusAppliesTo(f, 'inhouse')` 对这两档返回 **false** —— 自研没有这个状态(见取证 ⑤),整源跳过,与已有的 `ROUND_VOID` / `ROUND_REFUNDED` 同形。
- `isRoundStatusFilter` / `STATUS_FILTER_VALUES` 一并加。

**③ `STATUS_TAGS` 加两档**(`src/components/admin/index.tsx`)

- `ROUND_PENDING`:文案「待结算」,颜色用**中性/蓝**(`default` 或 `blue`,与三档已结算区分开但不报警);
- `ROUND_PENDING_OVERDUE`:文案「待结算 · 超时」,颜色 **`gold`(黄)** —— 「久到该有人去查了」。
- ⚠️ 一页里只要有一行**永远**黄着,整页就没人看了。所以超时那一档**必须**是真超时才黄(坑 B 就是防这个)。

**④ 读侧接线**(`src/lib/adminRoundList.ts` + `src/lib/providerRoundsSql.ts` + `src/app/admin/rounds/RoundsTable.tsx`)

- SQL 聚合补三样:**有没有 `closes` 行**(坑 A!)· `MAX(t."roundSettleTime")` · `provider`(已有);
- `statusCond` 补两档;
- 状态列渲染出两档;筛选下拉加两项。

**⑤ AI 客服的词统一**(`src/lib/supportDataShape.ts`)

`providerOrderStatusLabel` 今天在未结算时返回**「进行中」**(取证 ⑥),改成**「待结算」**,与后台逐字相同(裁决 D-110 ①)。同步 `docs/knowledge-base-player.md` 第 877 行那张状态词表。

> ⚠️ **本单只改这一个词。** AI 客服判「结没结」用的是**对方拉回来的注单**(`ProviderBetOrder.settleTime`,每日拉取、滞后 ≤1 天),与后台用我方账本是两个来源 —— 把它切到我方账本是 **T09**,不在本单。所以本单交付后,同一局可能后台说「已结算·输」而 AI 客服说「待结算」,**这是已知且 PO 已定要在 T09 修的**,不要在本单顺手改。

**⑥ 平台悬单面板同修**(`src/app/platform/provider-settlement/PendingRoundsPanel.tsx`)

它和注单页读**同一份纯层**,所以坑 B 修好之后它自动受益:cryptogame 到期输局不再被列成悬单。
面板文案要写明这件事(裁决 D-112):**cryptogame 到点无派彩 = 输局,不在此表;疑似真丢了派彩看「结算缺口」那一档。** 不写的话运营会以为悬单表漏了。

### 两个坑(照做必错,单独列出来)

#### 坑 A · SQL 里的「有没有下文」**必须用补集算,不能正向枚举**

纯层的规则是:`closes` = 派彩 / 退还本金 / 收回派彩 / **完结锚** / **任何未登记的字面值**(取证 ③)。
而 `COMPLETE`(EliteHubz 的完结锚)**不在** `PROVIDER_TXN_TYPES` 登记表里(取证 ④,`grep -c COMPLETE` = 0)。

所以 SQL 若写成 `bool_or(t.type IN ('WIN','REFUND','WINBACK'))`,`COMPLETE` 落在外面 →
**每一个已完结的 EliteHubz 输局都会显示「待结算」,24 小时后全部变黄**。这正是本单要修的 bug 的镜像版本。

**正确写法**:`closes` = `NOT IN (stake 类 ∪ openEnded 类)`,即
`bool_or(t.type NOT IN ('BET','REFUND','ADJUST','CREDIT'))` —— 但**这四个字面值也不许手抄**,要从
`PROVIDER_TXN_TYPES` + `ROLE_OF` 派生(取证 ③ 说明 `ROLE_OF` 是 `Record<ProviderTxnType,…>`、逐值表态)。
> ⚠️ `REFUND` 在 `ROLE_OF` 里是 `closes`、在 `PROVIDER_TXN_TYPES` 里 bucket 是 `stake` —— **两张表说的不是同一件事**,补集要按 `ROLE_OF` 的角色算,不是按 bucket。写之前把两张表并排看一遍。

#### 坑 B · cryptogame 的宽限是 **0**,而且**没有超时档**

cryptogame **输局不发任何事件**(取证 ②:「整局结算事件只在派彩路径里发,全输局天然没有」)。
它的「结没结」看 `ProviderTransaction.roundSettleTime` —— 该局**预定结算时刻**,建局即排定、下注时确定、后续不变(取证 ①)。

- `now ≤ roundSettleTime` 且无 `closes` → **待结算**;
- `now > roundSettleTime` 且无 `closes` → **已结算 · 输**(= 今天的行为,是对的);迟到的派彩来了再翻成赢,也和今天一样;
- **不给宽限、不进超时档。** 给 24 小时的话,cryptogame 回合以分钟计,一天内几乎**每一笔输局**都落在窗口里 —— 一页大半是「待结算」,与本单目的正好相反。
- `roundSettleTime` 为 NULL 的行(历史行 / 对方漏发)→ 按 `'closeEvent'` 那条规则(24 小时阈值)兜。

阈值用**既有的那一个**:`pendingRoundHours`,平台级默认 24 小时、供应商卡上配、不给租户覆盖(取证 ⑦)。**不新开配置项。**

### 明确不做

- **不碰注单号**(T01/T03)· 不动 `prisma/schema.prisma` · 不建表;
- **不做**「待接单」「半赢/半输」(PO 已否,没有对应玩法);
- **不改** AI 客服三方注单的**数据源**(那是 T09,见 §2 ⑤ 的警告);
- **不并六合彩词表** —— 「和局退款」≠「平局」、「待开奖」≠「待结算」(裁决 D-110 ②),一个字都不要动;
- **不做**超时悬单自动作废(PO 已否);
- 不动返水 / 返佣 / 报表的任何金额口径。

## 3. 交付物(每条附取证命令及其输出)

| # | 文件 | 动作 |
|---|---|---|
| 1 | `src/lib/providerCapabilities.ts` | 加 `settleSignal`,逐档表态 |
| 2 | `src/lib/pendingRoundsSpec.ts` | 判据按 `settleSignal` 分档 |
| 3 | `src/lib/adminRoundSpec.ts` | 两个新状态键 + 筛选 + `statusAppliesTo` |
| 4 | `src/components/admin/index.tsx` | `STATUS_TAGS` 两档 |
| 5 | `src/lib/providerRoundsSql.ts` | 聚合 + `statusCond` |
| 6 | `src/lib/adminRoundList.ts` | 接线 |
| 7 | `src/app/admin/rounds/RoundsTable.tsx` | 状态列 + 筛选下拉 |
| 8 | `src/lib/supportDataShape.ts` | 「进行中」→「待结算」 |
| 9 | `src/app/platform/provider-settlement/PendingRoundsPanel.tsx` | 文案(D-112) |
| 10 | `docs/knowledge-base-player.md` | **只改第 877 行那一行状态词** |
| 11 | `test/pendingRoundsSpec.test.ts` · `test/adminRoundSpec.test.ts` · `test/providerRounds.test.ts` | 判据 §4 |
| 12 | 证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-02/*.log` | ≥5 份 |

### 取证 ① cryptogame 的 `roundSettleTime` 是什么(坑 B 的依据)

```
$ sed -n 1005,1010p prisma/schema.prisma
  // cryptogame v1.0 §5.2/§10(2026-07-28):该局**预定结算时刻**(`/bet.roundSettleTime`,
  // 回合定长、建局即排定、下注时确定、后续不变)。**这是商业结算的归日基准**(定版口径 A)
  // 可空:仅 cryptogame 下发;PP 等其他 provider 无此概念。WIN/ROLLBACK 经原注回查同日。
  roundSettleTime DateTime?
```

### 取证 ② cryptogame 输局不发任何事件

```
$ grep -n "cryptogame" src/lib/providerRoundGapSpec.ts
15: *   于是全输局天然没有终结事件,返佣一分不计。
134:  cryptogame: '结构性暴露:整局结算事件只在派彩路径里发,全输局天然没有 —— 而净亏最大的正是全输局。'
```

而纯层今天**零处**提到 cryptogame 或 `roundSettleTime`:
```
$ grep -c "cryptogame\|roundSettleTime" src/lib/pendingRoundsSpec.ts src/lib/pendingRounds.ts
0
0
```
→ 所以直接接线 = 每笔 cryptogame 输局显示「待结算」。**这是本单最容易搞错的一处。**

### 取证 ③ 纯层今天的判据与「未登记 = 有下文」这条规则(坑 A 的依据)

```
$ grep -n "ROLE_OF\|pendingRoleOf" -A 8 src/lib/pendingRoundsSpec.ts | head -20
const ROLE_OF: Record<ProviderTxnType, PendingRole> = {
  BET: 'stake', WIN: 'closes', REFUND: 'closes', WINBACK: 'closes',
  ADJUST: 'openEnded', CREDIT: 'openEnded',
};
export function pendingRoleOf(type: string): PendingRole {
  return (ROLE_OF as Record<string, PendingRole | undefined>)[type] ?? 'closes';
}
```

文件头原文:「登记表里**没有**的字面值(如 EliteHubz `/complete` 落的完结锚 `COMPLETE`)一律当成「这一局有下文」。方向是安全的那一边:**不知道就别说它悬着**」。

`foldPendingRounds` 的三条判据(`src/lib/pendingRoundsSpec.ts:180` 附近注释原文):
```
 * ① 这一局有至少一笔 `stake` 行;
 * ② 这一局**没有任何** `closes` 行(…/ 完结锚 / 任何未登记字面值);
 * ③ 最早那一笔下注早于 `cutoff`。
```

### 取证 ④ `COMPLETE` 不在登记表里,而它正是 EliteHubz 输局唯一落的行

```
$ grep -c "COMPLETE" src/lib/providerTxnNet.ts
0

$ grep -n "'COMPLETE'" src/integrations/elitehubz/wallet.ts
613:          type: credit > 0n ? 'WIN' : 'COMPLETE',
```

登记表全文(坑 A 的补集要从它 + `ROLE_OF` 派生):
```
$ sed -n 78,83p src/lib/providerTxnNet.ts
  { type: 'BET',     bucket: 'stake',  sign: 1n,  … }
  { type: 'REFUND',  bucket: 'stake',  sign: -1n, … }
  { type: 'WIN',     bucket: 'payout', sign: 1n,  … }
  { type: 'WINBACK', bucket: 'payout', sign: -1n, … }
  { type: 'ADJUST',  bucket: 'payout', sign: -1n, … }
  { type: 'CREDIT',  bucket: 'payout', sign: 1n,  … }
```
⚠️ 注意 `REFUND`:`bucket` 是 `stake` 而 `ROLE_OF` 里是 `closes`。**补集按 `ROLE_OF` 算。**

### 取证 ⑤ 自研没有「待结算」这个状态

```
$ grep -n "enum RoundStatus" -A 4 prisma/schema.prisma
1383:enum RoundStatus {
1384-  SETTLED
1385-  VOID
1386-}
```
自研下注与派彩在同一个事务里落账,所以不存在「下注到了派彩没到」。

### 取证 ⑥ AI 客服今天说「进行中」

```
$ sed -n 271,279p src/lib/supportDataShape.ts
/** 三方注单:`settleTime` 为空即未结算。**不要读 `result`** —— 它是对方原样透传的自由字符串。 */
export function providerOrderStatusLabel(settledAt, betCents, payoutCents): string {
  if (!settledAt) return '进行中';
  return settledOutcomeLabel(betCents, payoutCents);
}

$ sed -n 877,880p docs/knowledge-base-player.md
| **进行中** | 还没结算(第三方游戏可能有延迟) |
| **已结算 · 赢** | 派彩 > 下注 |
```

### 取证 ⑦ 阈值已有,不要新开

```
$ grep -n "pendingRoundHours" src/lib/pendingRounds.ts
126:  const { pendingRoundHours } = await providerLimitsFor(null, PENDING_LIMITS_PROVIDER);
128:  const cutoff = pendingCutoff(now, pendingRoundHours);
125:  // 里 `pendingRoundHours` 不读租户档)。传 null 租户就是「只看平台默认」,不是漏了参数。
```

### 取证 ⑧ 文案逐字同源的守卫**已经存在**,新档要进去

```
$ sed -n 64,69p test/adminRoundSpec.test.ts
  assert.equal(textOf('ROUND_WIN'), settledOutcomeLabel(CENTS(1), CENTS(2)));
  assert.equal(textOf('ROUND_DRAW'), settledOutcomeLabel(CENTS(1), CENTS(1)));
  assert.equal(textOf('ROUND_LOSE'), settledOutcomeLabel(CENTS(2), CENTS(1)));
  // 这两档客服那边没有对应文案…只钉住它们存在且不为空。
  assert.ok(textOf('ROUND_VOID').length > 0);
```
`STATUS_TAGS` 现状(`src/components/admin/index.tsx:129-135`):`ROUND_WIN/DRAW/LOSE/VOID/REFUNDED` 五档。

### 取证 ⑨ SQL 的聚合是**从登记表生成的**,照这个手法加

```
$ sed -n 43,64p src/lib/providerRoundsSql.ts
/** 金额表达式**从 `PROVIDER_TXN_TYPES` 生成,不手写** —— 那张表的注释原文就是
 *  「SQL 与内存两侧都由它派生」。手抄一份的形态是加了新的流水类型之后 SQL 少算一块,
 *  而页面照常显示、没有任何报错。 */
function foldExprs() { … }

$ grep -n "function statusCond" -A 6 src/lib/providerRoundsSql.ts
/** 状态筛选 → 聚合后的条件。`ROUND_VOID` 不在这里(三方没有作废态,调用方整源跳过)。 */
function statusCond(status: RoundStatusFilter): Prisma.Sql {
  if (status === 'ROUND_REFUNDED') return Prisma.sql`AND a.refunded`;
  if (status === 'ROUND_WIN') return Prisma.sql`AND NOT a.refunded AND a.payout > a.bet`;
  …
```

### 取证 ⑩ 触碰面此刻全干净(可立即开工)

```
$ git status --short -- src/lib/pendingRoundsSpec.ts src/lib/providerCapabilities.ts \
    src/lib/adminRoundSpec.ts src/lib/adminRoundList.ts src/lib/providerRoundsSql.ts \
    src/lib/supportDataShape.ts src/components/admin/index.tsx src/app/admin/rounds/ \
    docs/knowledge-base-player.md test/
(无输出 = 全部干净)
```
A–D 那批(注单页首列改局号等)已随提交 `9783dc9` 落地,`RoundsTable.tsx` 与 `test/adminRoundSpec.test.ts` **已不在在途面**。**从 master 起分支。**

## 4. 完成判据

### 行为断言(喂真实数据形状跑,不许 grep 源码代替)

**纯层 · cryptogame(`settleSignal = 'scheduledTime'`)**
- [ ] **B1** 有 BET、无任何 closes、`now < roundSettleTime` → **待结算**。
- [ ] **B2** 有 BET、无任何 closes、`now > roundSettleTime` → **已结算 · 输**(不是待结算、不是超时)。
- [ ] **B3** 有 BET + WIN → 按派彩判赢输,与今天一致。
- [ ] **B4** `roundSettleTime` 为 NULL + 下注在 24 小时内 → 待结算;超过 24 小时 → 超时(回落到 `closeEvent` 规则)。
- [ ] **B5** cryptogame **永远不出现**「待结算 · 超时」(只要 `roundSettleTime` 非空)。

**纯层 · EliteHubz(`settleSignal = 'closeEvent'`)**
- [ ] **B6** 有 BET、无 closes、下注在 24 小时内 → 待结算。
- [ ] **B7** 同上但超过 24 小时 → **待结算 · 超时**。
- [ ] **B8** 有 BET + **`COMPLETE`** → **不是**待结算,按派彩判(派彩 0 → 已结算 · 输)。**这一条是坑 A 的探针,必须单独有用例。**
- [ ] **B9** 有 BET + `ADJUST` / `CREDIT`(openEnded)→ **仍是**待结算(旁挂调整不结清这一局)。
- [ ] **B10** 有 BET + 一个**登记表里没有的新字面值**(自己编一个,如 `'FOOBAR'`)→ **不是**待结算(「未登记 = 有下文」)。

**自研**
- [ ] **B11** `statusAppliesTo('ROUND_PENDING','inhouse') === false` 且 `('ROUND_PENDING_OVERDUE','inhouse') === false`;筛这两档时自研**整源跳过**(列表里不出现任何自研行)。

**SQL 侧**
- [ ] **B12** SQL 聚合出的「有没有下文」与纯层 `pendingRoleOf` 的结论**在同一批数据上一致** —— 喂一组含 `COMPLETE`、`ADJUST`、未登记字面值的行,两侧逐局比对。
- [ ] **B13** 筛「待结算」只返回待结算的局;筛「超时」只返回超时的局;不筛时两档都出现在结果里。

**文案**
- [ ] **B14** `STATUS_TAGS.ROUND_PENDING.text === '待结算'`,且 `supportDataShape` 未结算时返回的字符串与它**逐字相同**(扩取证 ⑧ 那条守卫)。
- [ ] **B15** 六合彩词表(`LOTTERY_STATUS_LABEL`)**一个字没变**(钉住六档原文)。

### 源码守卫

- [ ] **S1** `settleSignal` 是 `Record<供应商, …>` 形态、**少一档编译不过**(与 `ROLE_OF` 同一手法)。
- [ ] **S2** `adminRoundList.ts` / `providerRoundsSql.ts` / `RoundsTable.tsx` 里**不出现** `'cryptogame'` 字面量做判据(供应商差异只在能力表)。
- [ ] **S3** SQL 的 closes 表达式**从 `ROLE_OF` 派生**,源码里不出现手抄的类型字面值清单。
- [ ] **S4** 判据只有一处:`adminRoundList` / `providerRoundsSql` 里不许再写一份「什么算下文」的谓词。

### 证伪(≥5 份,留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-02/*.log`,末行 `EXIT=1`)

- [ ] **F1** 把 SQL 的 closes 改成正向枚举 `IN ('WIN','REFUND','WINBACK')` → **B8 / B12 必须红**(坑 A 的探针)。
- [ ] **F2** 把 cryptogame 的宽限从 0 改成 `pendingRoundHours` → **B2 或 B5 必须红**(坑 B 的探针)。
- [ ] **F3** 把 `statusAppliesTo` 对 inhouse 的两档改成 `true` → **B11 必须红**。
- [ ] **F4** 把 `STATUS_TAGS.ROUND_PENDING.text` 改成「等待结算」→ **B14 必须红**。
- [ ] **F5** 删掉能力表里 `cryptogame` 的 `settleSignal` → **编译不过**(S1)。

**证伪的恢复纪律(硬要求)**:改文件前 `cp` 字节级备份,**备份与修改写在同一条命令里**;恢复**只用那份备份**,恢复命令里**不许出现 `git`**(`git checkout <file>` 恢复的是上次提交,不是「改之前」);**每次证伪各自 cp 一份新备份,不跨证伪复用**;恢复后 `grep` 关键行确认回到改前状态。

### 实机(**必须开浏览器**,渲染层缺陷只有这样看得见)

做法见 `docs/operations.md`「后台页面的实机验收」(另起 `betting_test` 实例 + 程序化会话,不用密码)。

- [ ] **V1** 后台游戏注单页:两档状态标签**颜色与文案**都对;超时那档是黄的;
- [ ] **V2** 筛选下拉里两项都在,各筛一次结果对;
- [ ] **V3** **不是每一行都黄** —— 造一批 cryptogame 输局,确认它们显示「已结算 · 输」而不是待结算/黄(坑 B 的实机探针);
- [ ] **V4** 平台「游戏方结算」页悬单那一档:cryptogame 到期输局不在表里,且文案写明了去向;
- [ ] **V5** 零 console 报错。

### 收尾

- [ ] `npx tsc --noEmit; echo EXIT=$?` → `EXIT=0`
- [ ] `npm test 2>&1 | tail -5; echo EXIT=$?` → `EXIT=0`,且 `# tests` 总数比开工前多(总数掉了 = 有文件没跑起来,只看 `# fail` 看不出来)
  > ⚠️ 判绿只认退出码。**不许用 `| head -N` 判断有没有错误** —— npm banner 占开头几行、错误在末尾,`head -3` 恒定看不到 tsc 报错(本仓库因此宣布过多轮假绿)。
- [ ] `npm run docs:check` 绿(本单不新增 lib 文件,应该无漂移;若红且是别人在途文件造成的,**不要 `docs:sync`**,在回报里写明)

## 5. 文件触碰面

```
src/lib/pendingRoundsSpec.ts
src/lib/providerCapabilities.ts
src/lib/adminRoundSpec.ts
src/lib/adminRoundList.ts
src/lib/providerRoundsSql.ts
src/lib/supportDataShape.ts
src/components/admin/index.tsx
src/app/admin/rounds/RoundsTable.tsx
src/app/platform/provider-settlement/PendingRoundsPanel.tsx
docs/knowledge-base-player.md          (只改第 877 行那张状态词表)
test/pendingRoundsSpec.test.ts · test/adminRoundSpec.test.ts · test/providerRounds.test.ts
docs/campaigns/2026-09-08-注单编号与状态/verify/task-02/   (新,证伪留档)
```

**除此之外一个文件都不许动。** 特别是:**不碰 `prisma/schema.prisma`**(本单不改模型)、**不碰 `src/lib/supportDataApi.ts`**(那是 T09 的换源)、**不碰任何 `roundNo*` 文件**(T01/T03 在写)。发现别处要改 → 写进回报,别顺手改。

## 6. 规矩摘要

### 并行会话(这棵树上常有多个会话同时在写)

- **只 `git add` 自己动过的路径;禁 `git add -A` / `git add .`** —— 实撞过:一次 `-A` 把另一会话未提交的文件卷进不相干的提交,归属全乱且零报错。不认识的路径一个都不碰。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径。`git commit` 交的是**整个暂存区**,不是「你刚 add 的那几个」。
- **`docs/knowledge-base-player.md` 开工前先 `git status -- docs/knowledge-base-player.md`**(开工时是干净的,取证 ⑩);在途就一个字都不碰,退回并在回报里写明。
- **不合并、不推远端、不动 master**;报「推没推」前先 `git fetch`。
- **别跑 `npm run build` / `prisma generate` / `npx prisma db push`** —— 本单不动 schema,而这几条会重写共享的 Prisma 客户端,可能弄死本机在跑的实例。
- 实机要起实例的话:**只连 `betting_test`,绝不对 `betting`(生产库)做任何破坏性动作**。

### 本单涉及的 rule

- **`.claude/rules/admin-design.md`**(后台页动手前必看):同状态全后台同色同文案、`StatusTag` 走注册表不许页面自配色、状态标签文案跟「这一档在这张表里是什么意思」走 —— **服务状况页那个「延迟」标签就是同一个坑的先例**(同一枚举值在两张表里含义不同时,标签要各写各的)。
- **`.claude/rules/change-discipline.md`**:②′ 写完守卫立刻证伪 · ②ˣ 判定口径的守卫必须喂真实数据跑、不许 grep 源码(本单 B12 就是为此) · ②⁵ 证伪备份只用 `cp`、恢复不许用 `git` · ②ᵃ 按锚点切片 + 负向断言会静默变绿(用 `test/sliceAt.ts` 的 `regionFrom`,别裸 `slice(indexOf(...))`) · **②⁷ 一条断言盖多个落点 = 少一个照样绿**(两档状态、三处文案要逐处各钉一条,别合并成 `some`)。
- `src/lib/` 有本地 `CLAUDE.md`,编辑时自动加载。
- TypeScript:禁 `any`;named export 优先;不留注释掉的代码或 `console.log`。

### 提交

```
T02 注单状态补「待结算」:按供应商结算信号分档 + 状态词后台与客服同源
```
末尾按仓库约定加 `Co-Authored-By:` 那一行。

## 7. 验收方式

- **谁验**:指挥官核机械证据(不信自述)—— 交付物逐个 `ls` · **在独立 worktree 检出你那个提交**跑 `npx tsc --noEmit` 与 `npm test`(主树常年混着别人的在途改动,主树的绿不算数)· 证伪留档逐份 `tail -1` 是 `EXIT=1` 且份数 ≥5 · `git show --stat` 列出的文件全部在 §5 内(出界一个就退回)。
- **实机那五条(V1–V5)由 PO 或指挥官开浏览器验** —— 你也要自己先走一遍并留截图/描述,`typecheck` 与单测**看不见**颜色和文案。
- **条款在哪**:就是本单 §4。
- **回报固定五段**,少一段按未完成处理:① 做了什么(文件级)② 物证(判据命令输出末行带 `EXIT=`;证伪留档路径;实机结果)③ 停下来的问题(没有就明写「无」)④ 未做的与原因 ⑤ **自曝**(没有就明写「这轮没有」)。
  遇到 `CLAUDE.md` 第 0 步「必须问」的五类(范围 / 归属 / 口径 / 与既有冲突 / 真金)**停下来问**,别猜默认值;能从文档或先例推断的自己定,写明「我选了 X,因为 Y」。
