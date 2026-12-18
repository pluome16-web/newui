# T01 · 两家钱包的资金检查(盘点 #2 · #3 · #5 · #14 · #29 · #31 · #26 前半)

> 战役「三方游戏修复」第 1 单(**C 档**:资金规则 · 两家钱包 + 回调路由 + 判定层 + 守卫,跨 ≥3 层)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`。落实的裁决:**D-246**(同批三单的三条规矩)· **D-249 ②**(告警走现成 `opsAlert`)· **D-250**(本单不另写 PRD,规格 = 盘点 §3.5 做法 + §6 PO 拍板 + 本单)。
> 盘点原件 `docs/inventory/audit-2026-09-15-三方游戏.md`:**§2 证据列逐行亲读过,开工先读 §2 的 #2 #3 #5 #14 #29 #31 #26 七行与 §3.5 的对应方案。**
> **从 master 起分支**(`f712dea0` 或更新),在自己的 worktree 里干活。

## 1. 背景

三方游戏走「无缝钱包」:对方(cryptogame、EliteHubz 两家聚合商)每次下注 / 派彩 / 退款都回调我方,我方直接动玩家余额。盘点查出这条链上**会多发钱或让两边账永久分叉的四个口子**,都在主路径之外:
- EliteHubz 的「重新结算」(Win Type 3)**不设上限**:这一局一笔下注都没有它照付,局被运营作废过它也照付;而 T11 那条守卫把它归进「退款族」,**明文禁止**给它挂作废检查 —— 可它其实是往玩家账户里打钱的方向。PO 已决定推翻那条守卫口径。
- cryptogame 的局也能在平台悬单表里被人工作废,但 cryptogame 的派彩**不查**这一局作废过没有 —— 作废退了本金,对方再补发派彩照付,就是一笔双付。
- 两家下注入口都把「玩家必须是正常状态」的检查排在「这笔是不是已受理过(幂等短路)」之前:首次扣款成功但响应丢了,期间运营封了这个号,对方重投拿到「账户冻结」,判这注失败,而我方已扣钱。**这是 09-03 同一类问题的第二次**,当时守卫写成了「幂等之前不许出现这几个闸」的黑名单,漏了玩家状态。
- 对方回调因签名错 / 时间戳超窗 / IP 不在白名单等被拒时,**只打一行日志**:对方回调主机时钟一偏,全部下注被拒,唯一信号是玩家投诉。

另有三件小事同批:`/reopenround` 不检查 `Type`、EliteHubz 金额格式非法抛裸 `Error`(对方拿到 -1 可能反复重试)、几条资金闸守卫「手写两家」(第三家接入不挂闸也不红)。

## 2. 范围 + 明确不做

### A · #2 重新结算加两道检查 + 守卫按资金方向列
- 判定层 `planEhResettle`(`src/lib/ehRefundSpec.ts:285`):**这一局没有任何下注 → 拒**(用本层已有的 `reject(...)` 口径,原因写人话)。
- 钱包层 `ehResettle`(`src/integrations/elitehubz/wallet.ts:796`):**挂作废检查**,形状照 `ehWin` 的 `:494-495`(`ehVoidedRoundAt` → `ehRejectVoidedRound`)。
- **把「会让余额增加的钱包步骤」收成一张登记表**(纯层,新文件或放进现有纯层,你定并写理由):EliteHubz 的 派彩 / 完结 / 重新结算 / `wallet` 类型 16 / `promowin` / Adjust 正数,cryptogame 的 派彩;每一项对「作废检查」「无锚入账阈值检查」**逐项表态**(挂 / 不挂 + 一句理由)。守卫按这张表断言,**不再按动词名分族**。
- 守卫 `test/ehDoublePayGuards.test.ts:60-69`「退款族三个动词一个都不许挂」:把 `ehResettle` 从「不许挂」挪到「必须挂」;`ehRefund` / `ehReopenRound`(减钱方向)保持不许挂。**这是 PO 授权的推翻**(盘点 §6 #2),在守卫注释里写明原判定为什么错(纪律 ②ᵈ「一必须」)。

### B · #3 作废检查收成两家共用件
- 把 `ehVoidedRoundAt` / `ehRejectVoidedRound`(`elitehubz/wallet.ts:160-194`)提成两家共用(按 `providerRoundKey` + `voidTxRef`,锚只从 `pendingRoundsSpec` 取,守卫 ① 已钉「不许手拼」),EliteHubz 改调共用件;**cryptogame `cgWin`(`cryptogame/wallet.ts:329`)接上**。
- cryptogame 拒收时回什么错误码:**照 EliteHubz 那条的语义选**(对方不应把它当成功、也不应无限重试)。cryptogame 协议里若找不到语义对等的码 → **停下来问**(真金:回错码决定对方会不会重投)。
- 守卫改为按 `test/providerLandings.ts` 的 `PROVIDER_LANDINGS` 枚举:**每家的入账函数都必须挂作废检查**,第三家接入不挂就红。

### C · #5 玩家状态检查挪到幂等短路之后 + 守卫改白名单
- cryptogame `cgBet`:`resolvePlayer(…, { requireActive: true })`(`:203`)在 `findOwnTx`(`:206`)之前 → 拆成「解析身份」在前、「判是否正常状态」在幂等短路之后。
- EliteHubz `ehDeduct`:同形(盘点证据 `:301` 早于 `:313`,开工重新 grep 定位)。
- 同一入口里的 `assertCurrency`(改结算币种后已受理的注重投会被拒,盘点 #5 同形低危)一并挪到幂等之后;**只动两家的下注入口**,退款族 / 派彩里的 `assertCurrency` 不动。
- 守卫 `test/betLimits.test.ts:151-153` 的 `statefulGates` 黑名单 → **白名单**:「幂等短路之前**只许**调用这几个参数校验 / 身份解析函数」,名单外的任何调用出现在幂等之前即红。

### D · #14 入站回调拒绝统一计数出口 + 告警
- 两个回调路由的**所有拒绝分支**(签名错 / 时间戳超窗 / IP 不在白名单 / 未配置 / 非 JSON / 其它你数到的):EliteHubz `src/app/api/integrations/elitehubz/wallet/[action]/route.ts`(盘点证据 `:62-65,94-136`)· cryptogame `src/app/api/integrations/cryptogame/wallet/[action]/route.ts`(`:37-63`)。统一经一个「入站拒绝计数」出口,**与「未实现动词」计数同形**:`SystemState` 计数 + `opsAlert.fireAlert` 节流(节流锚 = 供应商 + 拒绝原因)+ 服务状况页一行。先例 `src/lib/providerUnsupported.ts` / `providerUnsupportedSpec.ts`,**照抄形状、不另造一套**(D-249 ②)。
- 计数出口本身失败不许让回调变成 500(先例文件头口径 ①)。
- `/refund` 未知 `Type`(`src/lib/ehRefundSpec.ts` `default: reject('BAD_PARAMETER', …)`)→ 改回「未实现」那一档(906)并进「未实现动词」计数。
- 守卫:路由里的拒绝分支**逐条**必须经计数出口(不许只 `console.log`);合并成「文件里出现过一次」不算(纪律 ②⁷)。

### E · #29 / #31
- `ehReopenRound`(`elitehubz/wallet.ts:828`):请求体 `Type !== 18` → 拒(参数错)。先核 `ehRefundCtx(body, EH_REOPEN_TYPE)` 现在到底校不校验 `body.Type`,核的结论写进回报。
- `ehToCents`(`src/integrations/elitehubz/spec.ts:251`)金额格式非法:裸 `Error` → 参数错(对方拿到参数错码而不是 -1)。用本仓库 `DomainError` 体系或 EliteHubz 已有的钱包错误类型,你按先例选。

### F · #26 前半:资金闸守卫不再手写两家
- 资金保护态检查(`test/fundsHold.test.ts` 读方 ②③ 按文件名手写两家)、作废检查(B 已改)、租户停用检查(`tenantSuspendedFresh`,守卫位置开工 grep)三类守卫改为从 `PROVIDER_LANDINGS` 循环,并各带「核到 ≥ 2 家」前置断言。
- ⚠️ `test/fundsHold.test.ts` **只改读方 ②③ 那几条**:同文件 `:141-165` 钉着账户页横幅(T03 在改横幅文案、承诺不动这个文件),你别碰那一段,也别改它钉的字面量。

### 明确不做
- #25 派彩不校验原注 · #24 cryptogame 0 元派彩 / 回滚先于下注(等对方口径)· #1 补漏锚(T06)· #33 悬单折叠(T04)。
- 不改 `src/integrations/elitehubz/client.ts`、启动页、账户页(T03);不改 `src/lib/cronDegraded.ts`、`src/lib/cryptogameRecon.ts`、`providerLimitsSpec.ts`(T02);不改 `prisma/schema.prisma`(**本单不新增模型、不加列**,计数一律进现成的 `SystemState`)。
- 不改 `scripts/e2e-elitehubz.ts` / `scripts/e2e-cryptogame.ts` 的 HTTP 调用方式、不改 `scripts/test-rewards.mjs` 的 CI 表归属(T05);**新增**的行为用例脚本要登记进聚合器时,**只加一行,且紧跟在 `['EliteHubz 厂牌币种闸 E2E', …]`(master 上 `scripts/test-rewards.mjs:244`)之后** —— 同批 T02 登记在 `:285` 之后,两处分开是为了合并时不冲突(D-252);写进回报。
- 不写 `docs/CHANGELOG.md`(指挥官写)、`docs/product-architecture.md` / `docs/integrations.md` / `docs/features.gen.py`(T05 统一回写,你把要点写进回报第 ④ 段)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/ehRefundSpec.ts`(重新结算无下注拒 · 未知 refund Type 走 906)|
| 2 | 入账步骤登记表(纯层)+ 单测 |
| 3 | 两家共用的作废检查件 + `elitehubz/wallet.ts` / `cryptogame/wallet.ts` 接线 |
| 4 | 两家下注入口:状态检查与币种检查挪到幂等之后 |
| 5 | 入站拒绝计数出口(lib + 纯层)+ 两个回调路由接线 + 服务状况页一行 |
| 6 | `#29` `#31` 两处 |
| 7 | 守卫:`test/ehDoublePayGuards.test.ts`(改)· `test/betLimits.test.ts`(改)· `test/fundsHold.test.ts` 读方 ②③(改)· 其余**新守卫写新测试文件**(D-246 ②)|
| 8 | 行为用例:新 `scripts/e2e-*.ts`,**直接调钱包导出函数**(`ehResettle(body)` / `cgWin(body)` 等,不走 HTTP,不需要 build),只连 `betting_test`,自建夹具租户、跑完删(挂在「跑完」上,不是「跑绿」上)|
| 9 | 证伪留档 `docs/campaigns/2026-09-15-三方游戏修复/verify/t01/*.log`(`.log` 被 gitignore,**不 `git add -f`**)+ 同目录 `证伪摘要.md`(进 git:每份的命令 · 退出码 · 报错点名的那一项 · sha256)|
| 10 | 实机记录 `verify/t01/实机记录.md`(见 §4 L)|
| 11 | 恒定量清单 `verify/t01/恒定量.md`(见 §4 C 档)|

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 三方钱包那节:重新结算的两道检查 · 两家派彩的作废检查 · 入站拒绝计数(**本批只有你写 flows.md**)|
| 新增模块 / 新文件落点 | ✅ | `docs/modules.md`(AUTO 块跑 `npm run docs:sync`;合并冲突只在 AUTO 块时由指挥官重跑,D-252)|
| 新增功能 / 阶段推进 | ❌(不归你) | `product-architecture.md` / `integrations.md` 由 T05 回写,要点写回报第 ④ 段 |
| 已实现功能 → 功能清单 | ❌(不归你) | T05 |
| 「加功能要动哪几层」 | ✅(条件) | 若入账登记表成了「接新供应商必须登记的一处」,`docs/change-map.md` 加一行;否则不动,回报写明查过 |
| 充值/提现/账本/隔离逻辑 → rule | ✅(条件) | `.claude/rules/money-and-ledger.md`「无缝钱包」那节若要补一句「入账方向的检查按登记表」,**原文写进回报第 ④ 段交 PO 过目,不直接改**(规则文本改动要 PO 过目)|
| 新增 / 改后台页面 | ✅ | 服务状况页新一行,实机见 §4 L |
| 玩家侧口径 → 知识库 | ❌ | 玩家不可见 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有;若新增告警需要人配置接收方,**停下来报** |
| CHANGELOG | ❌(不归你) | 指挥官写 |

### 取证(master `f712dea0`,2026-09-15,指挥官逐条核过)

```
① #2 判定层与钱包层
$ grep -n "export function planEhResettle\|needsUnanchoredGate: false, scope: 'round'" src/lib/ehRefundSpec.ts
285:export function planEhResettle(input: EhResettleInput): EhRefundOutcome {
302:  return plan({ deltaCents: delta, legs, needsUnanchoredGate: false, scope: 'round' });
$ grep -n "async function ehVoidedRoundAt\|async function ehRejectVoidedRound\|export async function ehWin\|ehVoidedRoundAt(user\|export async function ehComplete\|export async function ehResettle\|export async function ehReopenRound" src/integrations/elitehubz/wallet.ts
160:async function ehVoidedRoundAt(
182:async function ehRejectVoidedRound(
452:export async function ehWin(body: Record<string, unknown>) {
494:  const voidedAt = await ehVoidedRoundAt(user.tenantId, user.id, game.code, roundId, txRef);
588:export async function ehComplete(body: Record<string, unknown>) {
610:  const voidedAt = await ehVoidedRoundAt(user.tenantId, user.id, game.code, roundId, txRef);
796:export async function ehResettle(body: Record<string, unknown>) {
828:export async function ehReopenRound(body: Record<string, unknown>) {

② 要推翻的守卫(PO 授权)
$ sed -n 60,69p test/ehDoublePayGuards.test.ts
test('① 作废闸 · **只挡入账方向**:退款族三个动词一个都不许挂它', () => {
  const src = code(read(WALLET));
  ...
  for (const verb of ['ehRefund', 'ehResettle', 'ehReopenRound'] as const) {
    const body = fnBody(src, verb, `T11 ① 退款族 · ${verb}`);
    assert.doesNotMatch(body, /ehVoidedRoundAt\(|ehRejectVoidedRound\(/,
      `${verb} 挂上了作废闸 —— 闸只许挡入账方向`);

③ #3 cryptogame 派彩(无作废检查)
$ grep -n "export async function cgBet\|export async function cgWin\|resolvePlayer(body.playerId\|findOwnTx(user" src/integrations/cryptogame/wallet.ts
198:export async function cgBet(body: Record<string, unknown>) {
203:  const user = await resolvePlayer(body.playerId, { requireActive: true });
206:  const existing = await findOwnTx(user.tenantId, user.id, txRef);
329:export async function cgWin(body: Record<string, unknown>) {
336:  const user = await resolvePlayer(body.playerId, { requireActive: false });
342:  const existing = await findOwnTx(user.tenantId, user.id, txRef);
$ grep -n "PROVIDER_LANDINGS" test/providerLandings.ts
78:export const PROVIDER_LANDINGS: Record<string, ProviderLanding> = {

④ #5 状态检查在幂等之前(cryptogame 见 ③ 的 203 / 206);要改成白名单的黑名单
$ sed -n 151,153p test/betLimits.test.ts
const statefulGates = (gate: string) => [
  `${gate}(`, 'isGameAvailable(', 'loadGameLimits(', 'overBetLimit(', 'tenantSuspendedFresh(',
];

⑤ #14 回调路由只打日志;先例出口
$ grep -n "console\." "src/app/api/integrations/elitehubz/wallet/[action]/route.ts" "src/app/api/integrations/cryptogame/wallet/[action]/route.ts"
src/app/api/integrations/elitehubz/wallet/[action]/route.ts:64:  console.log(`[elitehubz] ← ${action} ip=${ip ?? '?'} ${outcome}`);
src/app/api/integrations/cryptogame/wallet/[action]/route.ts:22:  console.log(`[cryptogame] ← ${action} ip=${ip ?? '?'} ${outcome}`);
src/app/api/integrations/cryptogame/wallet/[action]/route.ts:95:    console.error('[cryptogame] wallet error:', e);
$ grep -n "fireAlert\|prisma.systemState" src/lib/providerUnsupported.ts
3:import { fireAlert } from './opsAlert';
37:    const row = await prisma.systemState.findUnique({ where: { key }, select: { value: true } });
40:    await prisma.systemState.upsert({ where: { key }, update: { value }, create: { key, value } });
42:    await fireAlert({
$ grep -n "providerUnsupported" src/lib/serviceHealth.ts
19:import { UNSUPPORTED_SINKS, UNSUPPORTED_SERVICE_KEY, unsupportedVerdict } from './providerUnsupportedSpec';
20:import { readUnsupportedStates } from './providerUnsupported';
$ sed -n 169,172p src/lib/ehRefundSpec.ts
      return reject('UNSUPPORTED', 'Release reserve 属 Reserve 流,我方不做 Reserve,不受理');
    default:
      return reject('BAD_PARAMETER', `未知的 refund Type=${input.type}`);

⑥ #29 / #31
$ sed -n 829,831p src/integrations/elitehubz/wallet.ts
  assertCurrency(body.Currency);
  const ctx = await ehRefundCtx(body, EH_REOPEN_TYPE);
  const restorePrevWin = body.RestorePrevWin === true;
$ grep -n "throw new Error(\`elitehubz 金额格式非法" src/integrations/elitehubz/spec.ts
251:  if (!m) throw new Error(`elitehubz 金额格式非法: ${amount}`);

⑦ #26 前半:手写两家的资金保护态守卫;同文件里 T03 相关的那一段(你不碰)
$ grep -n "read('src/integrations/elitehubz/wallet.ts')\|read('src/integrations/cryptogame/wallet.ts')\|account/page.tsx\|账户处于资金保护中" test/fundsHold.test.ts
50:    strip(read('src/integrations/elitehubz/wallet.ts')),
74:    strip(read('src/integrations/cryptogame/wallet.ts')),
141:  const page = read('src/app/(member)/account/page.tsx');
147:  assert.match(page, /账户处于资金保护中/, '那一行没说清账户处于什么状态');
```

## 4. 完成判据

### 行为(新 E2E 脚本里逐条一个编号,只连 `betting_test`)
- [ ] EliteHubz:局内**零下注**时来一条重新结算 → 被拒、玩家余额不变、不落流水行。
- [ ] EliteHubz:局被人工作废(走平台作废出口造作废锚)后来一条重新结算 → 被拒、余额不变、风控标记落一条(与派彩被拒同形)。
- [ ] EliteHubz:正常「取消整局 → 重开局 → 重新结算」那条路径**照常到账**(两道检查不许把它挡死 —— 盘点 `product-architecture.md:104` 附近写过这条正常路径)。
- [ ] cryptogame:局被作废后来派彩 → 被拒、余额不变、风控标记落一条;同一局未作废时派彩照常到账。
- [ ] 两家:首次扣款成功 → 冻结玩家 → 同一笔下注重投 → **返回首次结果**(不回冻结码);冻结后的**新**下注仍被拒。
- [ ] 两家:签名错 / 时间戳超窗 / IP 不在白名单各打一次 → 各自计数 +1,告警出口被调用,节流窗口内同原因第二次不重复告警;回调响应码与改前一致。
- [ ] `/refund` 未知 `Type` → 906 + 「未实现动词」计数 +1;`/reopenround` 带 `Type` ≠ 18 → 参数错;金额串 `"1.23456"` / `"abc"` → 参数错码(不是 -1)。
- [ ] 隔离:计数与告警不含其它租户的数据;作废检查按本租户本玩家本局判(他租户同局号不串)。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项,≥ 8 份)
- [ ] 入账登记表:拿掉 `ehResettle` 的作废检查 → 红;在 `ehRefund` 上挂作废检查 → 红;登记表里删掉 cryptogame 派彩那一行 → 红。
- [ ] 作废共用件:`cgWin` 拿掉调用 → 红;往 `PROVIDER_LANDINGS` 构造一家不挂检查的假供应商(fixture,不改真表)→ 红。
- [ ] 白名单:把 `resolvePlayer(…requireActive:true)` 挪回幂等之前 → 红;构造一个名单外调用插在幂等之前 → 红。
- [ ] 入站拒绝:删掉某一条拒绝分支的计数调用(逐条各证伪一次,至少签名 / IP 两条)→ 红。
- [ ] 前置断言:每条「从 `PROVIDER_LANDINGS` 循环」的守卫,核到的家数 < 2 → 红(**扫描面塌了要红,前置断言写下限不写等号**)。
- [ ] 证伪在独立 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;**核对每份报错文案点名了被拆的那一项**(纪律 ②ᵉ,点不到名的红不算)。

### C 档
- [ ] 动手前按 `.claude/rules/change-discipline.md` 列「这次验证把什么恒定住了」(至少:并发 = 1 · 故障 = 无 · 行为 = 良性 · 路径 = 单条),逐条判「接受风险 / 装约束」,落 `verify/t01/恒定量.md`。并发盲区至少写清一条:作废与迟到派彩同时到时锁序是什么。
- [ ] 合入清单六条逐条过,结论写进回报第 ① 段。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`;新 E2E 脚本单跑 → `EXIT=0`。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
按 `docs/operations.md`「后台页面的实机验收(测试实例 + 程序化会话)」起连 `betting_test` 的实例,`实机记录.md` 写:
- 平台服务状况页上「入站拒绝计数」那一行:造几次拒绝之前 / 之后各一份 DOM 证据或截图(数字变了、文案是人话、无 markdown 记号);
- 该区块**列宽**(若以表格呈现,给各列实测宽度;非表格写明「非表格」)、1350 与 1920 两种宽度下有无**横滚**(`scroll.x`)、与相邻行**行高**是否一致;
- 控制台零报错(注意 `docs/operations.md` 那节末尾的勘误:属性类水合告警只在 `next dev` 下打印,**用 dev 构建看**);
- 实例是你这个分支起的:端口、`NEXT_DIST_DIR`、起实例时的提交哈希;关实例后 `git diff tsconfig.json` 为空。

## 5. 文件触碰面

```
src/lib/ehRefundSpec.ts
src/lib/(新)入账步骤登记表纯层 · 作废检查共用件 · 入站拒绝计数 lib + spec
src/lib/serviceHealth.ts                                    (服务状况页一行)
src/lib/providerUnsupported.ts · src/lib/providerUnsupportedSpec.ts   (如 906 计数需要)
src/integrations/elitehubz/wallet.ts · src/integrations/elitehubz/spec.ts
src/integrations/cryptogame/wallet.ts
src/app/api/integrations/elitehubz/wallet/[action]/route.ts
src/app/api/integrations/cryptogame/wallet/[action]/route.ts
src/app/admin/services/(仅当服务状况页需要改渲染才碰)
test/ehDoublePayGuards.test.ts · test/betLimits.test.ts · test/fundsHold.test.ts(仅读方 ②③)· test/(新守卫文件)
scripts/(新 e2e 脚本)· scripts/test-rewards.mjs(只加一行登记)
docs/flows.md · docs/modules.md · docs/change-map.md(条件)
docs/campaigns/2026-09-15-三方游戏修复/verify/t01/
```
**不碰** `src/integrations/elitehubz/client.ts` · `src/app/games/` · `src/app/(member)/` · `src/lib/launchFailureSpec.ts`(T03)· `src/lib/cronDegraded.ts` · `src/lib/cryptogameRecon.ts` · `src/lib/providerLimitsSpec.ts` · `src/lib/providerConsole.ts` · `src/app/admin/limits/`(T02)· `prisma/` · `docs/CHANGELOG.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/features.gen.py`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,主树有人在途就在回报里写明(你在 worktree 里改不受影响,但合并会撞)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里(纪律 ②ᶠ)。
- **D-246 同批三条**:① 不许改同批 T02 / T03 的代码文件(见 §5「不碰」);② 新守卫一律写新测试文件;③ 必须改下面这些**共读测试文件**时先停下报指挥官:`categoryOverrides` · `cryptogameContract` · `ehRefreshTokenClockKeys` · `elitehubz` · `providerGate` · `providerSourceSwap` · `singleSiteRegistry` · `concurrencyGuard` · `ehUnanchoredCredit` · `elitehubzIpWatch` · `providerBatch20260807` · `providerOnboarding` · `providerReconcile` · `roundNoLookup` · `roundNoWiring` · `roundReversal` · `scaleGuard` · `vipXpCoef` · `wagerReversal`(均在 `test/` 下,`.test.ts`)。**`fundsHold.test.ts` 已授权,只限读方 ②③。**
- **资金**:读 `.claude/rules/money-and-ledger.md`(「无缝钱包撞唯一约束先查归属」「敞口护栏覆盖每一条下注路径」「三方钱包的上限校验必须在幂等短路之后」三节)与 `src/lib/CLAUDE.md`;余额变动只经 `postJournal`;拒收路径**一分不动**;业务拒绝抛 `DomainError` 子类不抛裸 `Error`。
- **隔离**:读 `.claude/rules/multi-tenant-isolation.md`;新查询带 `tenantId`,跨租户扫的要进 `crossTenantSweeps.ts` 登记表并写理由。
- **C 档**:动手前过一遍 `.claude/rules/change-discipline.md`;**改了写入点,先列消费方**。
- 造数据与实机只连 `betting_test`;本机 `betting` 只许读。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。**唯一例外是 A 节那条 PO 授权推翻的守卫**,推翻时注释写明原因。

### 提交
```
T01 两家钱包资金检查:重新结算两道检查 · 作废检查两家共用 · 状态检查挪到幂等之后 · 入站拒绝计数(盘点 #2 #3 #5 #14 #29 #31 #26)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:合并验证目录里对合并提交跑 typecheck / 单测;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上;实机记录三维齐。
- **T01 合入后单独做一次关卡验收**(plan §5):考纲 = plan §4 第 2、3 条 + §0 判据 1 + 盘点 §2 #2 #3 #5 #14 证据列。
- 收口前 PO 实机走 plan §4 第 3 条。
- **回报固定五段**:① 做了什么(文件级;登记表放哪、为什么;合入清单六条结论)② 物证(`EXIT=`;证伪摘要;实机记录;恒定量)③ 停下来的问题(没有写「无」)④ 未做的与原因(含给 T05 的回写要点、给 PO 的规则原文)⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(C)与理由。
