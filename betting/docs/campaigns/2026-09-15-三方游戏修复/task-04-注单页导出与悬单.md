# T04 · 注单页、导出与悬单折叠(盘点 #4 · #9 · #23 · #15 · #22 · #33)

> 战役「三方游戏修复」第 4 单(**B 档**:后台两页 + 列表取数 / 导出 / 悬单纯层,跨 ≤2 层,不改钱包、不动账本)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`。落实的裁决:**D-247**(「有效投注」改名「输赢额」+ 三方无和局标记显示「已结算」)· **D-249 ⑥**(共享文档规则)· roadmap「超时判据两份实现差一毫秒」(D-121,碰悬单折叠时顺手收成一份)。
> 盘点原件 `docs/inventory/audit-2026-09-15-三方游戏.md`:**开工先读 §2 的 #4 #9 #15 #22 #23 #33 六行与 §3.5 对应方案。**
> **从 master 起分支**(`e0b310b0` 或更新,含 T01 / T02 / T03),在自己的 worktree 里干活。

## 1. 背景

租户后台「游戏注单」页与平台「游戏方结算 → 悬单」表,是运营对账、处置三方局的两个主要落点。盘点查出:
- **导出只出 20 行**:导出接口传 2 万条的页大小,却经列表的分页解析,超过 100 就回落成 20;审计照记「导出了 N 行」。实机:列表 54 局,CSV 20 行。
- **导出六列恒空、状态列是英文键**:选项 / 赔率 / 每线注额×线数 / 对局 / 启动 IP / 启动设备 —— 列表行对象根本没这几个字段,导出用 `as` 强转掩盖,编译器看不见;状态列输出 `ROUND_LOSE`。PO 09-13 明确要带的玩家 IP 从来没导出过。
- **「有效投注」同名不同义**:注单页那列 = |派彩 − 投注|,返水 / 打码的「有效投注」= 注额 × 系数;而且「和局」是按「派彩恰好等于投注」猜出来的,与 PO 09-10「三方和局只认对方标记」冲突。
- **SQL 版「待结算」不要求局内有下注**:EliteHubz `/wallet` 这类带局号的纯钱包动作在注单页永久「待结算」;厂牌分支没有真库对账夹具。
- **抽屉文案错归因**:cryptogame 局写「供应商未提供本局明细 —— 对方文档写明 optional」,其实是我方没接。
- **平台悬单表把 10 局早已结清的已退役直连 PP 局当成「没有下文」,每行挂「作废退回」**:当年 PP 派彩行没写游戏码,折叠键带游戏码,派彩对不上下注。运营点作废 = 把已结清的局再退一遍本金。

## 2. 范围 + 明确不做

### A · #4 导出不截断
- 列表取数函数 `listAdminRounds` 把「翻页」与「导出全集」**分成两种入参**(导出不再经 `parseFundsPage`);导出行数上限沿用 `ROUNDS_EXPORT_MAX`,**超过上限拒绝导出**并告诉运营收窄筛选(`DomainError`,人话,说清上限与本次命中数),不截断、不出残缺文件。
- **不改** `src/lib/fundsListSpec.ts` 的分页口径(那是全后台共用的解析器,其它列表页在用)。

### B · #9 导出六列有值 + 状态列中文
- 列表行类型补上 `roundInfo` / `betIp` / `betDevice`(SQL 已取、没往下传);**删掉导出里的 `as` 强转**,漏传编译不过。
- CSV 状态列输出中文状态词,**从现有状态词单源取**(注单页状态列用的那一份),不另写一份。

### C · #23「有效投注」改名 + 和局只认对方标记(D-247)
- 注单页表格列头、详情抽屉那一格、CSV 表头:「有效投注」→ **「输赢额」**(口径不变 = |净输赢|;待结算仍画「—」)。
- **和局**:三方局派彩等于投注**而对方回调里没有和局标记**时,状态不判「和局」,判「**已结算**」(不细分输赢和);**自研游戏照旧**。
- **先取证**:两家回调 / `roundInfo` 里到底有没有和局标记(push / tie / draw / void 一类)。有 → 按标记判;两家都没有 → 三方局一律不出「和局」。取证结论写进回报 ①。
- 「已结算」这一档要同时进:纯层状态判定(`adminRoundSpec`)· SQL 筛选(`providerRoundsSql.statusCond`)· 状态筛选下拉 · CSV。**判定只许一份**,SQL 与纯层用行为守卫钉同值(照 `e2e-rounds-fold` ⑥ 的做法)。
- ⚠️ 状态词若与**玩家端 / AI 客服**共用同一个状态词源(战役「注单编号与状态」统一过),**停下来问**:加一档会改变玩家与 AI 客服的说法。

### D · #15 SQL 版「待结算」要求有下注 + 厂牌分支真库对账
- `providerRoundsSql.pendingExpr` 补「局内投注 > 0」:没有下注行的局不算待结算(与纯层 `pendingRoundsSpec` 的 `betCount > 0` 同口径)。
- `scripts/e2e-rounds-fold.ts` 夹具补厂牌码(如 `eh:JILI_…` / `eh:PRGM_…` / 无下划线老码 / `gameCode` 为 NULL),真库断言 SQL 与纯层对同一批局给同一结论。

### E · #22 抽屉文案
- cryptogame 局明细为空时:改为说明「这家供应商的局内明细我方暂未接入」,**不许**再写「对方文档写明 optional」。
- cryptogame 局「启动本局时的 IP / 设备」为空时,说明「该供应商启动时未记录」(而不是空白)。
- 文案口径:不指方位、说入口名、无 markdown 记号。

### F · #33 悬单折叠补游戏码 + 排除已退役供应商
- **折叠前补游戏码**:同一 `provider + tenantId + userId + roundRef` 下,`gameCode` 为空的行(当年 PP 派彩行)取同局有游戏码的下注行的 `gameCode` 再入折叠键。补码在纯层 `pendingRoundsSpec` 做,喂数据可跑。
- **悬单表与作废出口都排除已退役供应商**:判据 = 供应商**不在** `PROVIDER_CAPS`(能力表是「现在接了哪几家」的唯一登记)。悬单表不列;作废接口 / `voidPendingRound` 收到这类局 → 拒(`DomainError`,人话:「已退役供应商的局不走作废」),账本一分不动。
- **D-121 顺手收成一份**:悬单表的超时判据改调 `adminRoundSpec` 的 `pendingOverdue` / `pendingOverdueCutoff`(目前悬单表用 `firstBetAt < cutoff`,注单页用 `>=`,差一毫秒),补一条「两边对同一局给同一结论」的断言,喂恰好等于阈值的那一刻。
- **平台悬单面板文案纠正**:`PendingRoundsPanel.tsx` 作废确认里「对方那边如果之后又发派彩或退款,会照常入账」已不成立 —— T01(已合入)起**派彩 / 完结 / 重新结算对作废过的局拒收**,退款照常。按事实改写;该页顶部「两边对同一局的结论分叉了 —— 这几笔已经照常入账」那一段同样核对一次。

### 明确不做
- 不改两家钱包、回调路由、`src/lib/providerRoundVoid.ts` / `providerRoundStateSpec.ts`(T01 已合入;T07 会动钱包)。
- 不做 #27 规模落点(注单 JOIN 无时间下界、悬单 5 万行上限:先量再定)。
- 不改 schema(**本单不新增模型、不加列**);不补存量设备字段(09-13~14 存量局设备显示 `web` 属历史,不回填)。
- 不写 `docs/CHANGELOG.md`(指挥官写)、`docs/product-architecture.md` / `docs/integrations.md` / `docs/features.gen.py`(T05 统一回写,要点写回报 ④)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | 列表取数:翻页 / 导出两种入参;导出超限拒绝 |
| 2 | 列表行类型补三字段 + 导出删强转 + 状态列中文 |
| 3 | 「输赢额」改名(表头 / 抽屉 / CSV)+「已结算」一档(纯层 / SQL / 筛选 / CSV 同源)|
| 4 | SQL 待结算要求有下注 + `e2e-rounds-fold` 厂牌夹具 |
| 5 | 抽屉两处文案 |
| 6 | 悬单折叠补游戏码 + 退役供应商排除(悬单表 + 作废出口)+ 超时判据收成一份 + 平台悬单面板文案 |
| 7 | 守卫(新测试文件)+ 行为用例 |
| 8 | 证伪留档 `docs/campaigns/2026-09-15-三方游戏修复/verify/t04/*.log`(`.log` 被 gitignore,不 `git add -f`)+ `证伪摘要.md`(进 git)|
| 9 | 实机记录 `verify/t04/实机记录.md`(见 §4 L)|

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅(条件)| 悬单作废出口拒退役供应商 → `docs/flows.md` 悬单作废那节补一句(本批只有你写 flows.md;若在途则写进回报 ④)|
| 新增模块 / 新文件落点 | ✅(条件)| 有新 lib 就 `npm run docs:sync` |
| 新增功能 / 阶段推进 | ❌(不归你)| `product-architecture.md` 由 T05 回写,要点写回报 ④ |
| 已实现功能 → 功能清单 | ❌(不归你)| T05 |
| 「加功能要动哪几层」 | ❌ | 约定没变 |
| 玩家侧规则 / 状态词 → 知识库 | ✅(条件)| 仅当「已结算」一档进了玩家 / AI 客服共用状态词源(C 节要求先停下问)|
| 新增 / 改后台页面 | ✅ | 注单页 + 平台悬单面板实机,见 §4 L |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `e0b310b0`,2026-09-15,指挥官逐条核过)

```
① #4 导出经列表分页解析,上限 100 回落 20
$ grep -n "listAdminRounds\|pageSize: String(ROUNDS_EXPORT_MAX)" src/app/api/admin/rounds/export/route.ts
2:import { listAdminRounds } from '@/lib/adminRoundList';
40:    const { rounds, total } = await listAdminRounds({
45:      page: '1', pageSize: String(ROUNDS_EXPORT_MAX),
$ grep -n "FUNDS_PAGE_MAX =\|FUNDS_PAGE_DEFAULT =\|s <= FUNDS_PAGE_MAX" src/lib/fundsListSpec.ts
19:export const FUNDS_PAGE_MAX = 100;
20:export const FUNDS_PAGE_DEFAULT = 20;
33:  const pageSize = Number.isInteger(s) && s >= 1 && s <= FUNDS_PAGE_MAX ? s : FUNDS_PAGE_DEFAULT;

② #9 导出强转取不存在的字段
$ grep -n "as { roundInfo\|as { betIp\|as { betDevice" src/lib/adminRoundExport.ts
57:  const legs = parseRoundInfo((r as { roundInfo?: unknown }).roundInfo);
84:    { header: '启动本局时的IP', pick: (r) => (r as { betIp?: string | null }).betIp ?? null },
85:    { header: '启动本局时的设备', pick: (r) => (r as { betDevice?: string | null }).betDevice ?? null },
$ grep -n "roundInfo\|betIp\|betDevice" src/lib/adminRoundList.ts
11:import { parseRoundInfo, betTypeLine, effectiveStakeCents } from './roundInfoSpec';
310:        betTypeLabel: betTypeLine(parseRoundInfo(r.roundInfo)),
(行对象只留了 betTypeLabel,没有把 roundInfo / betIp / betDevice 往下传)

③ #23 列名与和局判定
$ grep -n "title: '有效投注'\|有效投注(= |净输赢|)\|有效投注(=|净输赢|)" src/app/admin/rounds/RoundsTable.tsx src/lib/adminRoundExport.ts
src/app/admin/rounds/RoundsTable.tsx:276:      title: '有效投注', dataIndex: 'effectiveStake', width: COL.money, align: 'right',
src/app/admin/rounds/RoundsTable.tsx:420:                key: 'eff', label: '有效投注(= |净输赢|)',
src/lib/adminRoundExport.ts:81:    { header: '有效投注(=|净输赢|)', pick: (r) => r.effectiveStake },
$ grep -n "ROUND_DRAW" src/lib/adminRoundSpec.ts src/lib/providerRoundsSql.ts
src/lib/adminRoundSpec.ts:84:  if (r.payoutCents === r.betCents) return 'ROUND_DRAW';
src/lib/providerRoundsSql.ts:217:  if (status === 'ROUND_DRAW') return Prisma.sql`AND NOT a.refunded AND a.payout = a.bet`;

④ #15 SQL 待结算只看有无终结行,不看有无下注
$ sed -n 95,96p src/lib/providerRoundsSql.ts ; grep -n "return Prisma.sql\`(NOT a.has_closing" src/lib/providerRoundsSql.ts
function pendingExpr(now: Date): Prisma.Sql {
  const silent = payoutOnlyProviders();
  return Prisma.sql`(NOT a.has_closing AND ${providerSilent} AND ${vendorSilent})`;

⑤ #22 抽屉错归因文案
$ grep -n "对方文档写明 optional" src/app/admin/rounds/RoundsTable.tsx
455:                  供应商未提供本局明细 —— 这一格由对方选填(对方文档写明 optional),不是我方漏存。

⑥ #33 悬单折叠键带游戏码;作废出口不判供应商在不在册
$ grep -n "export function providerRoundKey" -A 2 src/lib/providerCapabilities.ts
268:export function providerRoundKey(t: ProviderRoundKeyInput): string {
269-  return `${t.provider}|${t.userId}|${t.gameCode ?? ''}|${t.roundRef ?? t.txRef}`;
$ grep -n "const key = providerRoundKey(t);" src/lib/pendingRoundsSpec.ts
(foldPendingRounds 内,直接按原始 gameCode 折叠)
$ grep -n "export async function voidPendingRound" -A 7 src/lib/pendingRounds.ts
273:export async function voidPendingRound(input: VoidPendingRoundInput): Promise<VoidPendingRoundResult> {
274-  const { provider, tenantId, userId, gameCode, roundRef, txRef } = input;
277-  if (!reason) throw new PendingVoidError('作废原因必填');
279-  const key = providerRoundKey({ provider, userId, gameCode, roundRef, txRef });
(无「供应商在不在册」判定)
$ grep -n "export const PROVIDER_CAPS" src/lib/providerCapabilities.ts
82:export const PROVIDER_CAPS: Record<string, ProviderCapability> = {
$ ls src/app/platform/provider-settlement/
EliteHubzSettlementPanel.tsx  PendingRoundsPanel.tsx  ProviderSettlementClient.tsx  page.tsx
$ grep -n "作废退回\|会照常入账" src/app/platform/provider-settlement/PendingRoundsPanel.tsx
142:        ? <Button size="small" danger onClick={() => { setVoiding(r); setReason(''); }}>作废退回</Button>
283:              description="本金原路退回玩家余额,…对方那边如果之后又发派彩或退款,会照常入账并出现在下方「作废之后对方又动了这一局」里。" />

⑦ D-121 超时判据两份
$ grep -n "firstBetAt < cutoff\|pendingOverdue" src/lib/pendingRoundsSpec.ts src/lib/adminRoundSpec.ts
(悬单表按 firstBetAt < cutoff;注单页 pendingOverdue 用 >=;见 docs/roadmap.md「超时判据有两份实现」一行)
```

## 4. 完成判据

### 行为(E2E / 单测逐条一个编号)
- [ ] 导出:夹具 25 局 → CSV 25 行;把上限临时调到 10 → 拒绝导出、文案含上限与命中数、不出文件;审计行数与实际一致。
- [ ] 导出:带局内明细与启动 IP / 设备的夹具 → 选项 / 赔率 / 每线注额×线数 / 对局 / IP / 设备六列非空;状态列是中文,与注单页状态列同词。
- [ ] 改名:注单页列头、抽屉、CSV 表头都叫「输赢额」;全仓后台文案里不再出现把 |净输赢| 叫「有效投注」的地方。
- [ ] 和局:自研局派彩 = 投注 → 仍「和局」;三方局派彩 = 投注且无对方标记 → 「已结算」;(若取证到对方有标记)带标记 → 「和局」。纯层与 SQL 筛选对同一批局给同一结论。
- [ ] 待结算:EliteHubz 带局号、无下注行的纯钱包动作不再出现在「待结算」;有下注无下文的局仍在;JILI / JDB / PRGM / 老码 / NULL 码五种夹具 SQL 与纯层同值。
- [ ] 抽屉:cryptogame 局明细为空时文案不含「optional」;IP / 设备为空时有说明。
- [ ] 悬单:一局已退役 PP(下注行带游戏码、派彩行游戏码为空、同局号)→ 补码后折成一局且判「已结清」、不进悬单表;已退役供应商任何局 → 悬单表不列、作废接口拒绝且账本一分不动;在册供应商的真悬单照常列出、照常可作废。
- [ ] 超时:恰好等于阈值那一刻,悬单表与注单页对同一局给同一结论。
- [ ] 隔离:导出只含本租户;悬单作废接口仍只平台可调。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项,≥ 8 份)
- [ ] 导出改回经分页解析 → 25 行用例红;导出恢复 `as` 强转 → 类型或守卫红。
- [ ] 状态列改回英文键 → 红;「输赢额」改回「有效投注」→ 红(表头 / 抽屉 / CSV 逐处各一条,不许合成「至少一处」)。
- [ ] 三方局派彩 = 投注判回「和局」→ 红;SQL 与纯层判定拆开其一 → 同值守卫红。
- [ ] `pendingExpr` 去掉「有下注」条件 → 纯钱包动作用例红。
- [ ] 折叠去掉补游戏码 → 已退役 PP 局重新出现在悬单表 → 红;作废出口去掉退役判定 → 拒绝用例红。
- [ ] 超时判据改回 `<` → 等于阈值那一刻的同值断言红。
- [ ] 扫描类守卫(如「后台文案不再叫有效投注」)**扫描面塌了要红,前置断言写下限不写等号**;先证明测量工具是对的:构造一个含旧词的临时文件必红。
- [ ] 证伪在独立 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`;`scripts/e2e-rounds-fold.ts` 单跑 → `EXIT=0`。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
按 `docs/operations.md`「后台页面的实机验收(测试实例 + 程序化会话)」起连 `betting_test` 的实例(`next dev`),`实机记录.md` 写:
- **租户「游戏注单」页**:1350 与 1920 两档,表格**各列实测列宽**、`scroll.x` 与列宽之和是否相等、有无横滚、**行高**是否逐行一致(admin-design「一格里元素数量不许随数据变」);「输赢额」列头与「已结算」状态标签的实际渲染;详情抽屉两处文案;导出一次(25 行 / 超限被拒两种)的实际文件行数与提示原文。
- **平台「游戏方结算 → 悬单」**:已退役 PP 局不再出现;在册供应商悬单仍在;作废确认弹窗新文案原文;该表列宽 / 横滚 / 行高三维。
- 控制台零报错(属性类水合告警只在 `next dev` 下打印)。
- 实例是你这个分支起的:端口、`NEXT_DIST_DIR`、提交哈希;关实例后 `git diff tsconfig.json` 为空;夹具跑完删、回查残留 0。

## 5. 文件触碰面

```
src/app/api/admin/rounds/export/route.ts
src/lib/adminRoundList.ts · src/lib/adminRoundExport.ts
src/lib/adminRoundSpec.ts · src/lib/roundInfoSpec.ts · src/lib/providerRoundsSql.ts
src/app/admin/rounds/RoundsTable.tsx · src/app/admin/rounds/page.tsx(如状态筛选下拉在此)
src/lib/pendingRoundsSpec.ts · src/lib/pendingRounds.ts
src/app/api/admin/provider-settlement/pending/route.ts
src/app/platform/provider-settlement/PendingRoundsPanel.tsx
scripts/e2e-rounds-fold.ts
test/(新守卫文件)
docs/flows.md(条件)· docs/modules.md(条件)
docs/campaigns/2026-09-15-三方游戏修复/verify/t04/
```
**只读参照**:`src/lib/fundsListSpec.ts`(不改分页口径)、`src/lib/providerCapabilities.ts`(取 `PROVIDER_CAPS` / `providerRoundKey`,不改)。**不碰** `src/integrations/` 下全部文件 · `src/app/api/integrations/` · `src/lib/providerRoundVoid.ts` · `src/lib/providerRoundStateSpec.ts` · `src/lib/elitehubzOrders.ts` · `prisma/` · `docs/CHANGELOG.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/features.gen.py`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,主树有人在途就在回报里写明(隔离机制拒绝时改用逐文件 `cmp` 比对主树与 master,并注明是代理判断)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里(隔离机制拒绝时分开跑并在回报自曝)。
- 本单现在是唯一在跑的开发单,但 T07 可能随后派出并改钱包;**你不碰钱包**,互不相交。
- **后台页**:动手前读 `.claude/rules/admin-design.md`(列宽走档位常量 · `scroll.x` = 列宽之和 · 状态一律 `StatusTag` / `STATUS_TAGS` · 一格元素数量不随数据变 · 空态 `AdminEmpty`)。
- **隔离**:读 `.claude/rules/multi-tenant-isolation.md`;导出与列表取数带租户作用域;悬单作废仍只平台。
- **资金**:作废出口的拒绝一分不动账本;业务拒绝抛 `DomainError` 子类。
- **worktree 环境**:没有 `.env`,用 runner 把主树 `.env` 读进进程环境再起实例 / 跑 E2E(库名换 `betting_test`,不落盘不打印);`node_modules/.bin` 不在 worktree 里,**测试一律经 `npm run` / `npm test`,裸调 `tsx` 退出码 127 = 没运行,不是红**(教训 L-132)。
- 造数据与实机只连 `betting_test`;本机 `betting` 只许读。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。
- 不合并、不推、不动 master;不跑 `prisma generate` / `db push` / `npm run build`。

### 提交
```
T04 注单页导出与悬单:导出不截断 · 六列有值与状态中文 · 有效投注改名输赢额 · 三方和局只认标记 · 待结算要求有下注 · 悬单补游戏码并排除退役供应商(盘点 #4 #9 #23 #15 #22 #33)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:合并验证目录里对合并提交跑 typecheck / 单测;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上;实机记录三维齐(两页各一份)。
- 本单并入**收口关卡**(plan §5);收口前 PO 实机走 plan §4 第 4、5、6 条。
- **回报固定五段、中文**:① 做了什么(文件级;和局标记取证结论;状态词源是否与玩家端 / AI 客服共用)② 物证(`EXIT=` · `# tests` · 证伪摘要 · 实机记录)③ 停下来的问题(没有写「无」)④ 未做的与原因(含给 T05 的回写要点)⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(B)与理由。
