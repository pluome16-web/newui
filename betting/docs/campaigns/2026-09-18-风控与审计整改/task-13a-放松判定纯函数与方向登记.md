# T13a · 「放松」判定:一个纯函数、每个资金闸都有方向、风控规则 10 组补登记,审计里所有放松项都标出来

> 战役「风控与审计整改」批 1(资金入口与内控)第五张。**T13 拆成 a / b / c 三张串行**(指挥官 2026-09-19 拆:原 T13 一张单要同时做判定、审批接线、六合彩赔率、托管密钥、锁死出口,单张过大,验收抓不住):**a = 判定与登记(本单,不改任何闸的行为)** · b = 租户配置与审批配置的「放松管控」审批(叶子拆分、一租户一张、锁内逐路径比对、锁死出口、告警条)· c = 六合彩赔率限额与托管国库 / 出款密钥并入同一张审批单 + 改前改后审计。
> 派单模式:自动。档位 **C**(定义「哪些改动算放松资金闸」;不改闸的行为,但审计元数据会多出 `weakened` 标记)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3 第一段「一个放松判定」+「行为」段里最后一句(审批闸关着时审计标 `weakened`,改为所有放松项都标)(PO 2026-09-19 批;D-326 Q7、D-329 Q8)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** T12 已合(`609cb75a`):资金入口登记表在 `test/fundsEntrances.ts`。

## 1. 背景

「放松管控」(把自动放行额度调高、把风控规则关掉、把审批人数调低……)是运营手里最危险的一类改动:闸在防的那个人,手里就有关闸的开关。PRD 要让这类改动在审批闸开着时进审批 —— 但**前提是有一个说得清「什么算放松」的判定**。今天没有:

- `isControlWeakened`(`src/lib/approvalSpec.ts`)只判审批总开关与各类人数;
- 配置审计里只有审批配置那一条保存路径标 `weakened`(`src/app/api/admin/approvals/config/route.ts:100`),租户设置保存(`PUT /api/admin/tenant`)改再多资金闸也不标;
- `configAudit.ts` 的 `GATES` 资金闸登记表只有中文名与展示格式,**没有方向**(调高算松?调低算松?关掉算松?);
- 风控规则 10 组(`riskRulesSpec.ts`)在登记表里只有 `risk.scoring.*` 两项。

本单只做**判定与登记**:一个无 IO 的纯函数 + 每个资金闸都有方向的登记表 + 审计里标 `weakened`。**把「放松」接进审批、按叶子路径拆开保存、一租户一张在途单,是 T13b 的事;六合彩赔率与托管密钥是 T13c。**

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3.3)

1. **放松判定纯函数**(`src/lib/` 新文件,无 IO、无 `server-only`,名字你定,回报里写明):输入改前 / 改后两份 `tenant.config`(或其中相关子树),输出「放松了哪几项」—— 每项含 `path` · 中文名 · 改前 · 改后 · 为什么算放松。**口径单源**,覆盖 PRD §3.3 前三类(六合彩与托管在 T13c):
   1. **资金闸登记表** `configAudit.ts` 的 `GATES`:**每一项补一个方向**(类型上必填,没有方向编译不过):`up`(调高算松)· `down`(调低算松)· `off`(关掉算松)· `on`(打开算松)· `any`(任何变化都算)。`GATES` 里**已登记的推广与签到几项**(`loyalty.referralLifetimeCapCents` / `referralDailyCapCents` / `referralMinClaimCents` / `referralEnabled` · `checkinEnabled`)一并算(D-326 Q7:以这张登记表为唯一口径)。**`providerLimits.<供应商>.<键>` 三方资金闸**(`providerGateOf` 那个形状,T02 登记)同样要有方向,守卫要覆盖到它。
   2. **风控规则 10 组补登记**(`src/lib/riskRulesSpec.ts` 的 `RISK_RULE_DEFAULTS` 里 `largeBet · betVelocity · largeWithdrawal · rapidWithdrawal · multiAccount · largeDeposit · depositVelocity · chargeback · passThrough · bigWin`,每组的每个叶子键):`enabled` 关掉 = 松;阈值按 PRD 写的口径定方向 —— **金额阈值调高 · 频次调高 · 比例调低 · 窗口缩短 = 松**。`scoring` 那两项已在 `GATES` 里,补方向即可。**登记表 / 规则默认值任一边新增一个叶子而没有方向,守卫红**(用 `RISK_RULE_DEFAULTS` 的叶子集合反向比对,不许手抄一份键清单)。
   3. **审批配置**(`tenant.config.approvals`:总开关关 · 任一类 `required` 调低):就是今天的 `isControlWeakened`,**并入同一个判定**;`isControlWeakened(prev, next)` 保留为薄包装(调用同一个纯函数、只看审批配置那一段),两处各判一套的形态不许出现(守卫钉「它内部调用统一判定」)。
2. **「有效值」口径**(**这是本单最容易写错的地方,先读**):配置项是三态 —— **留空 / 缺失 / 非法 = 回退平台默认 · `0` = 不限(上限类)/ 不要(审批类)· 正数 = 该值**(`approvalSpec.ts#parseApprovalConfig` 注释、`adjustLimits.ts`、`gameLimits.ts`、`withdrawalConfigSpec.ts`、`providerLimitsSpec.ts` 各有取值层)。判定必须**按有效值比,不按原始 JSON 值比**,并复用各自的取值层与默认值,**不许另抄一份默认值**:
   - 上限类:`未设 → 0`(变成不限)算松;`未设 → 与平台默认相同的数`不算(有效值没变);`数 → 未设`要按平台默认换算再比;`0 → 正数`是收紧;
   - `null` / 空串 / 非数字不许被当成 `0`(那会把「留空」误判成「取消上限」,或反过来漏判)—— 这与 `pickCount` 那段注释是同一个坑;
   - 布尔类:按方向表的 `on` / `off`;
   - 你在读取值层时发现某项**没有可复用的取值函数**(要自己拼默认值)→ 停下来报,别自己发明。
3. **方向表**(下面是指挥官按语义给的**建议口径**,你逐项对着代码里该项的真实含义核;**认为哪一项不对,照你判断的方向登记并在回报 ③ 列出「我选了 X,因为 Y」,不阻塞**):
   | 类 | 项 | 方向 |
   |---|---|---|
   | 上限 / 额度 | `gameLimits.maxBetCents` · `gameLimits.maxPayoutCents` · `adjustLimits.maxPerTxCents` · `deposit.manualCreditMaxUsd` · `withdrawal.maxUsd` · `withdrawal.dailyMaxUsd` · `withdrawal.dailyMaxCount` · `withdrawal.cryptoAutoApproveMaxUsd` · `loyalty.referralLifetimeCapCents` · `loyalty.referralDailyCapCents` · `risk.scoring.highThreshold` | `up`(调高 / 改成不限 = 松) |
   | 下限 / 冷却 / 费用 | `deposit.minUsd` · `withdrawal.minUsd` · `loyalty.referralMinClaimCents` · `withdrawal.addressCooldownHours` · `withdrawal.resetCooldownHours` · `withdrawal.feePercent` · `withdrawal.feeFixedUsd` | `down`(调低 = 松) |
   | 保护开关 | `withdrawal.requirePaymentPassword` · `withdrawal.whitelistOnly` · `risk.scoring.forceReviewHighRisk` | `off`(关掉 = 松) |
   | 放行 / 发钱开关 | `withdrawal.autoApprove` · `loyalty.referralEnabled` · `checkinEnabled` | `on`(打开 = 松:开始自动放行 / 开始发钱) |
   | 无大小之分 | `withdrawal.payoutMode`(出款模式)· `providerLimits.*`(若各键无明确大小含义,你判) | `any` |
   风控规则 10 组:`enabled` → `off`;金额阈值(`thresholdUsd`)→ `up`;频次(`perMin` · `perDay` · `maxCount` · `minAccounts`)→ `up`;比例(`minWagerRatioPct`)→ `down`;窗口(`windowHours` · `windowDays`)→ `down`(窗口缩短 = 松);`multiAccount.matchUa`(布尔)→ 你读 `risk.ts` 里它怎么用后判方向。
4. **审计标 `weakened`**:`ConfigChange` 类型加 `weakened: boolean`(或等价字段);`diffTenantConfig` 对每条变更标上;`PUT /api/admin/tenant`(`src/app/api/admin/tenant/route.ts:530` 附近写 `tenant.update` / `tenant.limits.update` 审计处)在**有任一放松项时**于审计 metadata 写 `weakened: true` 与 `weakenedPaths`;`PUT /api/admin/approvals/config` 的 `weakened` 改由统一判定给出。**放松判定必须在截断之前跑**:`diffTenantConfig` 结尾会 `slice(0, MAX_CHANGES)`(40 条),放松项要**优先保留**并保证判定读的是**完整差异**(不许因截断漏判 —— 纪律 「搬运 = 未审视」那类形态)。审计里资金闸排前的现有规则保持。
5. **守卫与单测**(纯函数按真实数据形状喂,纪律 ②ˣ;每项各一条,不合并,纪律 ②⁷):
   - **方向完整性**:`GATES` 每项有方向;`RISK_RULE_DEFAULTS` 每个叶子有方向(反向集合相等);`providerLimits` 形状门也有方向;类型层必填。
   - **方向行为**:每个登记项**两个方向各一条**(松 → 被判为放松;紧 → 不被判为放松);`any` 类(`payoutMode`)任何变化都算;布尔类 `on` / `off` 各验。
   - **有效值三态**:上面第 2 条列出的形状各一条(`未设 → 0` 松 · `未设 → 平台默认同值` 不松 · `null` / 空串不当 0 · `数 → 未设`按默认换算 · `0 → 正数` 紧)。
   - **接线**(钉调用点,纪律 ②⁗):`isControlWeakened` 内部调用统一判定;`approvals/config` 路由的 `weakened` 来自统一判定;`tenant` 路由把统一判定的结果写进审计 metadata。
   - **截断**:构造 >40 条变更且放松项排在后面,断言放松项没有被截掉、判定完整。

### 明确不做

- **不接审批、不拆保存、不改任何闸的行为**:保存仍然一次性直接生效(那是 T13b);不新增审批动作;不改 `approvals.ts` / `approvalActions.ts`;不动审批页。
- **不做六合彩赔率限额与托管国库 / 出款密钥的放松判定**(T13c;这样本单的纯函数不会在 T13c 之前出现「没人读」的分支)。
- 不动 schema、不新增权限 / 配置项、不动 `fly.toml`、不改规则文本(`.claude/rules/`)。
- 不新增返水矩阵 / VIP 金额 / 推广比例 / 打码倍数 / 角色授权 / 支付商户配置的方向(D-326 Q7:进 roadmap)。
- 审计页 / 审批页的展示不改(告警条读近 7 天 `weakened` 是 T13b)。

## 3. 交付物与取证

- 放松判定新文件 + 单测 · `src/lib/configAudit.ts`(`GATES` 加方向、`ConfigChange` 加字段、`diffTenantConfig` 标记与截断顺序)· `src/lib/riskRulesSpec.ts`(仅当方向登记需要挂在它旁边,优先放放松判定文件里)· `src/lib/approvalSpec.ts`(仅 `isControlWeakened` 变薄包装)· `src/app/api/admin/tenant/route.ts`(仅审计 metadata)· `src/app/api/admin/approvals/config/route.ts`(仅 `weakened` 来源)· 守卫与既有测试(`test/configAudit.test.ts` 等随字段形状改锚,意图不变)· 文档 · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t13a/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 |
| 业务流程 → `docs/flows.md` | ✅ | 审批 / 配置审计一段补「放松判定单源:方向登记表;审计里所有放松项标 `weakened`」一句 |
| 新模块 → `docs/modules.md` | ✅ | 新文件后跑 `npm run docs:sync` |
| 功能状态 / 功能清单 / handover / 玩家口径 | ❌ | 无新功能、无运维动作、玩家不可见 |
| 「加功能要动哪几层」→ `docs/change-map.md` | ✅ | 加一行:「新增资金闸 / 风控规则键 → 登记方向(放松判定)」 |
| `.claude/rules/*` | ❌ | 规则文本本单不改(T13b 收口时由指挥官统一提给 PO) |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `a6b715e9`,2026-09-19,指挥官核过;行号以函数名为准)

```
$ sed -n 50,80p src/lib/configAudit.ts            ← GATES:25 项,只有 label + fmt,无方向;moneyGateOf = GATES ∪ providerGateOf(providerLimits.<供应商>.<键>)
$ sed -n 185,215p src/lib/configAudit.ts          ← diffTenantConfig:flatten → 逐叶子比较 → 资金闸排前 → slice(0, MAX_CHANGES=40)
$ sed -n 255,265p src/lib/approvalSpec.ts         ← isControlWeakened:只判总开关与各类人数
$ grep -rn "isControlWeakened\|weakened" src --include='*.ts' --include='*.tsx'   ← 仅 approvals/config/route.ts:100 与 ApprovalsClient.tsx:138(读最近一条审计的 weakened)
$ sed -n 13,45p src/lib/riskRulesSpec.ts          ← RISK_RULE_DEFAULTS:10 组 + scoring
$ sed -n 96,106p src/lib/approvalSpec.ts          ← parseApprovalConfig:显式 0 = 不要,缺失 / 非法 = 平台默认;pickCount 的 null / 空串坑
$ sed -n 520,540p src/app/api/admin/tenant/route.ts   ← tenant PUT 写审计处(`diffTenantConfig` + `auditActionFor`)
```

## 4. 完成判据

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的配置数据(不依赖仓库当前值)。
- 回报给出新旧 `# tests` 总数(基线 6744)并解释差值。

### 行为
1. `GATES` 每项都有方向(类型必填 + 守卫);`RISK_RULE_DEFAULTS` 每个叶子键、`providerLimits` 形状门都有方向;新增任一叶子而没方向,守卫红并点名。
2. 每个登记项两个方向各一条断言(松 → 判放松,紧 → 不判);`any` 类任何变化都判。
3. 有效值三态五种形状各一条断言(`未设 → 0` 松 · `未设 → 默认同值` 不松 · `null` / 空串不当 0 · `数 → 未设` 按默认换算 · `0 → 正数` 紧)。
4. `isControlWeakened` 与统一判定同口径(同一组输入结果一致的单测 + 内部调用的接线守卫);审批配置保存的 `weakened` 与今天一致(原有单测 / E2E 不改断言)。
5. `PUT /api/admin/tenant` 保存一个放松项(如把单笔调额上限调高)→ 审计 metadata 有 `weakened: true` 与该路径;保存一个收紧项 → 无;混合保存 → 有且只列放松的那几项。**走真实路由**(HTTP,`betting_test` 自建租户与操作员会话,用完删净;先例 `scripts/e2e-audit-same-tx-http.ts`)。
6. 截断场景:>40 条变更、放松项在尾部 → 放松项仍被判出并进审计。
7. 既有守卫 / 单测(`test/configAudit.test.ts` · `test/approvalSpec.test.ts` · 资金类)全绿,改锚只随字段形状改、意图不变(回报 ② 逐条列出)。隔离守卫(`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts`)绿;不动记账、不动 schema、闸的行为一字不变(审批闸开着时保存仍直接生效)。

### 证伪(≥ 10 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 删掉某个 `GATES` 项的方向 → 完整性守卫红并点名 · F2 把一个上限类的方向 `up` 翻成 `down` → 方向行为红 · F3 在 `RISK_RULE_DEFAULTS` 新增一个叶子而不登记方向 → 红 · F4 把 `未设 → 0` 判成「没变」→ 有效值红 · F5 把 `未设 → 默认同值` 判成放松 → 红 · F6 让 `null` 被当成 `0` → 红 · F7 让 `isControlWeakened` 自己另写一套判据 → 接线守卫红 · F8 让 `tenant` 路由不再写 `weakened` → E2E / 接线守卫红 · F9 让放松判定在 `slice` 之后才跑 → 截断用例红 · F10 删掉 `providerLimits` 形状门的方向 → 红 · F11 让 `any` 类只在数值变大时才算 → 红。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴),不红时先问用例走到了吗、初始状态下走到与不走到结果一样吗(纪律 ②⁶)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新 / 改动的 E2E 与既有 `e2e-approvals` · `e2e-approval-wiring-http` 在 `betting_test` 上跑一遍末行 `EXIT=0`(起 `next dev` 用自己的端口,用完杀掉并删自己的 `.next`)。

## 5. 文件触碰面

- 写:放松判定新文件 + 其单测 · `src/lib/configAudit.ts` · `src/lib/approvalSpec.ts`(仅 `isControlWeakened`)· `src/app/api/admin/tenant/route.ts`(仅审计 metadata)· `src/app/api/admin/approvals/config/route.ts`(仅 `weakened` 来源)· `test/` 下新守卫与因字段形状改锚的既有守卫 · 新 E2E 脚本 + 聚合器 / 库址档位 / 清理登记(`scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts`)· `docs/flows.md`(一句)· `docs/change-map.md`(一行)· `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t13a/`
- **不碰**:`src/lib/approvals.ts` · `src/lib/approvalActions.ts` · `src/app/admin/`(含审批页)· `src/lib/lottery*.ts` · `src/lib/custody.ts` · `prisma/` · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `.env.example` · `fly.toml`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(资金):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`(含「`Tenant.config` 只有一个写入口」)· `.claude/rules/change-discipline.md` 里关于「时钟 / 配置 = 手写正确 / 守卫与被验对象同源 / 至少一处不等于每一处」的几条。
- 业务拒绝用 `DomainError` 子类,不抛裸 `Error`(裸 `Error` 有基线棘轮锁);运营可见文案 / 审计文案不写 markdown。
- **共享库**:`betting_test` 是共用的,造的租户 / 玩家 / 操作员用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口,别用 3000;`PLATFORM_ADMIN_HOST=` 置空。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容措辞让它绿;先判红得对不对。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜(方向表里个别项的争议按第 2 节第 3 条处理:登记你的判断 + 回报列出,不阻塞)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与新 E2E,逐份 `tail` 证伪留档核点名;**方向表里子代理与建议口径不一致的项,指挥官逐项判并报 PO**。
- 批 1 关卡验收(G1)会把本单纳入资金类回看范围。
