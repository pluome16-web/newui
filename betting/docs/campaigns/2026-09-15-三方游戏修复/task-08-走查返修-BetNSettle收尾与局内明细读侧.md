# T08 · PO 走查返修:BetNSettle 局被当成「没结算」· 局内明细读侧二次解析

> 战役「三方游戏修复」第 8 单(**C 档**:① 那一半碰钱 —— 运营按悬单页的「作废退回」会把玩家已经输掉的本金退回去;跨判定层 / SQL / 详情 / AI 客服取数 / E2E)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`。落实的裁决:**D-286**(PO 2026-09-18:两处不一致都派单、挡收口)。教训:**L-139 / L-140**。
> 来源:收口前 PO 实机走查准备(2026-09-18)在 `betting_test` 上走真签名回调造数时发现。两处都在关卡验收(T04 / T07 / 收口)全绿之后。
> **从 master 起分支**(`d3d8c8e7` 或更新),在自己的 worktree 里干活。

## 1. 背景

两处缺陷,都是「每张单单看都对、拼起来错」:

**① BetNSettle 的局被当成「还没结算」(碰钱)。** T07 给 EliteHubz 接了 BetNSettle(Type 19:一次回调同时完成下注与派彩)。钱包在 `ehBetNSettle` 里**强制要求 `CompleteRound=true`**,所以这种局在契约上一回调就已完结。派彩为 0(输了)时我方只落**一行 BET**,没有任何收尾行。而「这一局有没有下文」的判定(悬单折叠、注单页 SQL、详情抽屉、AI 客服取数)只看**行类型**,认不出这是一局已完结的局:
- 注单页状态恒为「待结算」,满 24 小时变「待结算 · 超时」;
- **满 24 小时后进平台「游戏方结算 → 悬单」,带「作废退回」按钮** —— 运营一点,玩家已经输掉的本金被退回(实测:`walk_bns` 一局 $5 已在悬单列表里,局号 `PW2-BL24-MU6DWVAF`);
- 输局补计任务**已经**认得 BetNSettle(`lossAccrual.ts:157` 用 `isBetNSettleTxRef` 跳过它),其余消费方不认得 —— 同一件事有两套口径。
T07 派单当时写的是「注单页如何显示 BetNSettle 局沿用既有折叠,E2E 断言其状态即可」,并把悬单 / 注单文件列为不碰;而 `scripts/e2e-eh-betnsettle.ts` 实际只断言了「输局发了整局结算事件」,**从没断言过它在悬单 / 注单页上的状态**(L-140)。

**② 局内明细:写侧存的是归一化后的形状,读侧又当成对方原始格式再解析一遍。** 钱包收到 `GameRoundInfo` 时调 `parseRoundInfo` 把对方的大写字段(`Match / BetType / Selection / OddsType / Odds / BetPerLine / Lines`)归一化成小写字段(`match / betType / …`)**再存**;注单列表与详情抽屉读库时**又对存下来的值调一次 `parseRoundInfo`**,大写字段一个都找不到 → 判成「没给」。后果:
- 注单列表「玩法」恒为「—」,导出里「玩法 / 选项 / 赔率 / 每线注额×线数 / 对局」五列恒空;
- 详情抽屉写着「**供应商未提供本局明细 —— 这一格由对方选填,不是我方漏存**」—— 对方给了、我方也存了,这句是反话,运营会去找供应商白跑一趟。
T04 当时的实机与 E2E 都是夹具**直接往库里写对方原始大写格式**(`scripts/e2e-rounds-fold.ts:374-383`),绕过了写侧那次归一化,所以一直是绿的(L-139)。

## 2. 范围 + 明确不做

### ① BetNSettle 局算作已完结
- 「这一局有没有下文 / 还在不在等结算」只许有**一个**判据来源:把「BetNSettle 的下注行本身就是收尾」接进它。判据复用 `src/lib/elitehubzReconcileSpec.ts` 的 `isBetNSettleTxRef`(`:84`),**不许另写一个正则**;SQL 侧必须有等价表达(注单页走 SQL),并由一条「同一批数据喂纯层与 SQL 两边、结论逐局相同」的断言钉住。
- 覆盖全部消费方(下面取证列出的每一处):平台悬单折叠、注单列表状态(SQL)、详情抽屉状态(`adminRoundDetail.ts:174-179` 那处自己另算的「有没有收尾」)、AI 客服取数(`supportDataShape.ts`)、缺口面板的迟到派彩判定(`providerRoundGap.ts:174`)。补计任务那一处已经对,改成与大家同源(或写明为何保留),不许两套。
- 已经在悬单里的 BetNSettle 输局:判据改了之后**自然消失**,不做数据迁移。
- 我选了「BetNSettle 输局的注单状态 = 已结算 · 输」而不是另起一个状态名,因为钱包已强制 `CompleteRound=true`(见取证),与普通「下注 + 完结」的输局是同一件事;如果你查到有例外(比如对方文档允许 `CompleteRound=false` 而我方将来要放开),**停下来问**,不要自己加分支。

### ② 局内明细读侧读已归一化的形状
- 读侧(列表、详情、导出)读**已归一化的形状**;写侧不动。怎么收成一处由你定(例如在 `roundInfoSpec.ts` 加一个「读库」函数、两个读点都调它),**不许在读点各写一遍**。
- 存量:`betting_test` 里带局内明细的行只有 1 行,是小写形状(取证见下);生产库查不了,但写侧从 `57909ca1`(2026-09-13)起就只存归一化形状 —— 读侧兼不兼容大写形状你定,写进回报 ①(我倾向**不兼容**:兼容就是给「夹具直写原始格式」留一条永远绿的路)。
- **把 `scripts/e2e-rounds-fold.ts:374-383` 的夹具改成经写侧那次归一化产出**(或直接走钱包函数),不许再直写对方原始格式。
- 抽屉那句「供应商未提供本局明细」只在真的没有时出现;文案本身不改。

### 明确不做
- 不改钱包写侧(`src/integrations/elitehubz/wallet.ts` 只读)、不改 BetNSettle 的记账与校验;
- 不改页面组件与文案(`src/app/admin/rounds/`、`src/app/platform/provider-settlement/` 只读);
- 不修「补漏任务会给『派彩与完结分开发』的局 / BetNSettle 赢局补出第二条整局结算事件」(走查时一并看到,消费方按局号去重、没多发钱,与 D-274 同档,**不在本单**);
- 不修 C-28(撤注时活动奖金不撤);
- 不改 schema、不新增模型。

## 3. 交付物与取证

交付物:
- 判定层 / SQL / 读侧的改动(见 §5);
- 守卫:`test/pendingRoundsSpec.test.ts`、`test/roundInfoSpec.test.ts`、`test/roundsExportPendingT04.test.ts`、`test/supportDataShape.test.ts` 按需加用例,或新建 `test/<新名>.test.ts`;
- E2E:`scripts/e2e-eh-betnsettle.ts` 加「输局 / 赢局在悬单、注单列表、详情、AI 客服取数里的状态」;`scripts/e2e-rounds-fold.ts` 夹具改走归一化,加「真回调带局内明细 → 列表 / 导出 / 详情有值」;
- 证伪留档:`docs/campaigns/2026-09-15-三方游戏修复/verify/t08/`;
- 实机记录:`verify/t08/实机记录.md`。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ✅ | `docs/flows.md` 三方钱包 / 悬单那节写一句「BetNSettle 局一回调即完结,下注行即收尾」 |
| 新增模块 / 新文件落点 | ✅(条件)| 有新 lib 就 `npm run docs:sync` |
| 新增功能 / 阶段推进 | ❌ | 返修,不是新功能 |
| 已实现功能 → 功能清单 | ❌ | 同上 |
| 「加功能要动哪几层」 | ✅(条件)| 若「新下注入口要回头数悬单 / 状态判定这组消费方」值得写成接新供应商必知的一条,`docs/change-map.md` 加一句;否则回报写明查过 |
| 充值/提现/账本/隔离逻辑 → rule | ❌ | 不改规则文本;要补的话**原文写进回报 ④ 交 PO 过目** |
| 新增 / 改后台页面 | ❌ | 不改页面组件,但页面显示会变,§4 要实机 |
| 玩家侧口径 → 知识库 | ✅(条件)| 若 AI 客服对 BetNSettle 输局的说法从「还在等结算」变成「已结算」,查 `docs/knowledge-base-player.md` 有没有相关措辞,有就回写,没有写明查过 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `d3d8c8e7`,2026-09-18,指挥官逐条核过)

```
$ grep -n "CompleteRound" src/integrations/elitehubz/wallet.ts   (节选 ehBetNSettle 内)
517:  if (body.CreditToWallet === false || body.CompleteRound === false) {
518:    throw new EhWalletError(EhCode.BAD_PARAMETER, 'betnsettle_CreditToWallet_and_CompleteRound_must_be_true');

$ sed -n 84,86p src/lib/elitehubzReconcileSpec.ts
export function isBetNSettleTxRef(txRef: string): boolean {
  return txRef.includes(`:${EH_BETNSETTLE_TYPE}`) && /:19(#win)?$/.test(txRef);

$ grep -rn "isBetNSettleTxRef" src --include='*.ts' | grep -v elitehubzReconcileSpec
src/lib/lossAccrual.ts:6:  import …
src/lib/lossAccrual.ts:157:    const isBetNSettle = row.txRefs.some(isBetNSettleTxRef);
（悬单 / 注单 / 详情 / AI 客服一处都没有)

$ grep -rln "foldPendingRounds\|nonClosingTxnTypes\|pendingRoleOf" src --include='*.ts'
src/lib/providerRoundsSql.ts · src/lib/providerRoundGap.ts · src/lib/adminRoundDetail.ts · src/lib/providerRoundGapSpec.ts
src/lib/lossAccrual.ts · src/lib/pendingRounds.ts · src/lib/lossAccrualSpec.ts · src/lib/pendingRoundsSpec.ts
src/lib/supportDataShape.ts · src/lib/adminRoundSpec.ts

$ grep -n "nonClosing" src/lib/adminRoundDetail.ts
174:  const nonClosing = new Set(nonClosingTxnTypes());
179:    hasClosing: txns.some((t) => !nonClosing.has(t.type)),

$ grep -n "待结算\|foldPending\|listAdminRounds" scripts/e2e-eh-betnsettle.ts
27:import { voidPendingRound } from '../src/lib/pendingRounds';      （只用于作废场景;没有一条断言输局的悬单 / 注单状态)

$ grep -rn "parseRoundInfo(" src --include='*.ts'
src/integrations/elitehubz/wallet.ts:399 / 579 / 767 / 870   ← 写侧:解析对方原始值后存库
src/lib/adminRoundList.ts:319:      const legs = parseRoundInfo(r.roundInfo);                        ← 读侧:对库里的值再解析
src/lib/adminRoundDetail.ts:202:    roundInfo: parseRoundInfo(txns.find((t) => t.type === 'BET')?.roundInfo),   ← 读侧

$ sed -n 374,383p scripts/e2e-rounds-fold.ts   （夹具直写对方原始大写格式,绕过写侧)
374:    Match: 'Spain vs Germany', BetType: '1X2', Selection: 'Germany', OddsType: 'Decimal', Odds: 2.1,
383:        roundInfo: legs as Prisma.InputJsonValue, betIp: '203.0.113.7', betDevice: 'mobile',

写读两次解析实测(npx tsx,parseRoundInfo 原样):
写侧存库的值: [{"match":"Spain vs Germany","betType":"1X2","selection":"Germany","oddsType":"Decimal","odds":"2.1","betPerLine":"0.5","lines":"20"}]
读侧再解析一遍: null

betting_test 存量(只读):select count(*), 小写键, 大写键 from "ProviderTransaction" where "roundInfo" is not null
 n=1 | lower_keys=1 | upper_keys=0
```

## 4. 完成判据

### 行为(E2E,只连 `betting_test`,走**真钱包函数或真回调路由**,不许直写流水表来「演」结果)
- [ ] ① BetNSettle 输局(下注 5、派彩 0)与赢局(下注 5、派彩 12),下注时间拨到 25 小时前:**平台悬单折叠不列这两局**(`pendingRoundsView` 或 `foldPendingRounds` 结果里没有);作废接口对它们拒绝(「已经不是悬单」);注单列表状态分别是「已结算 · 输」「已结算 · 赢」;详情抽屉状态同上;AI 客服取数不说「还在等」。
- [ ] ① 对照不许误伤:同一厂商普通「下注 + 无下文」的局(非 BetNSettle)25 小时后仍在悬单里、仍可作废;cryptogame / JILI 这类只在派彩给信号的输局照旧不进悬单。
- [ ] ① 纯层与 SQL 同源:同一批局(至少含 BetNSettle 输 / 赢、普通悬单、普通完结、纯钱包动作)分别喂纯层判定与注单页 SQL,**逐局结论相同**。
- [ ] ② 走真回调(或钱包函数)下一注带 `GameRoundInfo` → 注单列表「玩法」有值、导出五列有值、详情抽屉显示明细、**不出现**「供应商未提供本局明细」;一局真没给明细的 EliteHubz 局仍显示那句话。
- [ ] ② `scripts/e2e-rounds-fold.ts` 的夹具不再直写对方原始大写格式(改成写侧产出的形状或走钱包),原有 X / R / D / A 各组断言照旧绿。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项,≥ 6 份)
- [ ] 把 BetNSettle 那条判据从共用判定里拿掉 → 悬单用例、注单状态用例、详情用例**各自**红(逐处一条,不许合成「至少一处」,纪律 ②⁷);在 SQL 侧单独拿掉 → 「纯层与 SQL 同源」那条红。
- [ ] 读侧改回「对库里的值调 `parseRoundInfo`」→ 列表、详情、导出用例各自红;夹具改回直写大写格式 → 必须有一条红(这是本缺陷藏了三天的原因,守卫要先证明测量工具是对的:用写侧真实产出当 fixture,不拿手写的原始格式当唯一样本)。
- [ ] 证伪在独立 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ);**退出码 127 / 75 的那一份不算数**(L-132)。

### 实机(后台页显示会变,必须开浏览器)
- [ ] 另起 `betting_test` 实例(`docs/operations.md`「后台页面的实机验收」),造一局 BetNSettle 输局(拨 25 小时)+ 一局带局内明细的局:平台悬单页不再列 BetNSettle 那局;注单页两局状态与「玩法」列正确;抽屉明细有值。1350 与 1920 两档记各列实测列宽、`scroll.x` 与列宽之和、有无横滚、行高是否逐行一致(列表一格里元素数不许随数据变)。记进 `verify/t08/实机记录.md`。

### C 档
- [ ] 动手前按 `.claude/rules/change-discipline.md` 列恒定量(至少:路径 = 单条〔同一局既有 BetNSettle 又有普通 deduct〕· 历史 = 空〔已经挂在悬单里的 BetNSettle 输局改后如何显示〕),落 `verify/t08/恒定量.md`;**改了判定,先列消费方**(取证里那 10 个文件逐个表态:改 / 不用改 / 为什么)。
- [ ] 合入清单六条逐条过,结论写进回报 ①;第 6 条「两套并存」写清:补计任务与悬单判定对 BetNSettle 的口径改完后是否只剩一份。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`;`scripts/e2e-eh-betnsettle.ts`、`scripts/e2e-rounds-fold.ts`、`scripts/e2e-loss-accrual.ts`、`scripts/e2e-wallet-fund-gates.ts` 单跑各 `EXIT=0`。

## 5. 文件触碰面

```
src/lib/pendingRoundsSpec.ts · src/lib/pendingRounds.ts
src/lib/providerRoundsSql.ts · src/lib/adminRoundSpec.ts
src/lib/adminRoundDetail.ts · src/lib/adminRoundList.ts · src/lib/adminRoundExport.ts(条件)
src/lib/roundInfoSpec.ts
src/lib/supportDataShape.ts · src/lib/providerRoundGap.ts · src/lib/providerRoundGapSpec.ts(条件)
src/lib/lossAccrual.ts · src/lib/lossAccrualSpec.ts(仅为收成同源)
test/pendingRoundsSpec.test.ts · test/roundInfoSpec.test.ts · test/roundsExportPendingT04.test.ts · test/adminRoundSpec.test.ts · test/adminRoundExport.test.ts · test/supportDataShape.test.ts · test/providerRoundGap.test.ts · test/(新守卫文件)
scripts/e2e-eh-betnsettle.ts · scripts/e2e-rounds-fold.ts
docs/flows.md · docs/change-map.md(条件)· docs/knowledge-base-player.md(条件)· docs/modules.md(条件)
docs/campaigns/2026-09-15-三方游戏修复/verify/t08/
```
**只读参照**:`src/integrations/elitehubz/wallet.ts`、`src/lib/elitehubzReconcileSpec.ts`(只调 `isBetNSettleTxRef`)、`src/app/admin/rounds/`、`src/app/platform/provider-settlement/`。**不碰** `prisma/` · `docs/CHANGELOG.md` · `docs/product-architecture.md` · `docs/integrations.md` · `docs/features.gen.py` · `.claude/rules/`(需要改先停下问)。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,主树有人在途就在回报里写明。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里。
- **资金**:读 `.claude/rules/money-and-ledger.md` 与 `src/lib/CLAUDE.md`;本单不新增任何资金动作,但作废出口是动钱的 —— 「不许误伤」那条对照用例是承重的。
- **隔离**:读 `.claude/rules/multi-tenant-isolation.md`;改 SQL 时作用域照旧在查询点上(`test/tenantScopeGuard.test.ts`、`test/rawSqlTenantGuard.test.ts` 会扫)。
- **后台**:读 `.claude/rules/admin-design.md`(列宽档位、一格元素数不随数据变)。
- **C 档**:动手前过一遍 `.claude/rules/change-discipline.md`;改了判定先列消费方。
- **worktree 环境**:没有 `.env` —— 用 runner 把主树 `.env` 读进进程环境再跑 E2E(库名换 `betting_test`,不落盘不打印);测试一律经 `npm run` / `npm test`,裸调 `tsx` 退出码 127 = 没运行,不是红(L-132);串联命令每个检查后跟 `|| exit 1`(L-133)。
- **`betting_test` 此刻有别的会话在压测 / 跑回归**(六合彩战役,待投递行 7 万+):E2E 自建租户、跑完删;不跑全局投递批次;全局补漏 / 补计任务只在确认窗口内没有别人的数据时才调。
- 造数据只连 `betting_test`;本机 `betting` 只许读。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。
- 不合并、不推、不动 master;不跑 `prisma generate` / `db push` / `npm run build`。

### 提交
```
T08 PO 走查返修:BetNSettle 局一回调即完结(悬单 / 注单 / 详情 / 客服取数同源,不再可被「作废退回」)· 局内明细读侧读归一化形状(列表 / 导出 / 抽屉有值)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:合并验证目录里对合并提交跑 typecheck / 单测 / docs:check;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;实机记录有列宽 / 横滚 / 行高;第 4 节逐条对到实现上。
- **收口前置(D-286)**:本单合入后,PO 在走查实例上复走 plan §4 第 2、4、5、6 条涉及本单的那几段(悬单页、注单页、导出、详情抽屉),PO 说「过」才收口。
- **回报固定五段、中文**:① 做了什么(文件级;BetNSettle 判据怎么接进单一来源、SQL 等价表达与同源断言;读侧收成一处的方式、兼不兼容大写形状及理由;消费方逐个表态;合入清单六条)② 物证(`EXIT=` · `# tests` 基线与终值 · 证伪摘要 · 恒定量 · 实机记录路径)③ 停下来的问题(没有写「无」)④ 未做的与原因(含要给 PO 过目的规则原文、没碰的在途文档)⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(C)与理由。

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
