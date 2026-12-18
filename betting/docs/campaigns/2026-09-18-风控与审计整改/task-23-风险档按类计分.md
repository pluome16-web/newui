# T23 · 风险档按「未结案件的类别」计分:每类只计一次,权重与阈值不动,去掉「退单」「充提比」两项

> 战役「风控与审计整改」批 2(风控案件模型)第三张。**T21(加列)· T22(行为型改案件累加)已合。** 派单模式:自动。档位 **C**(风险档 = 提现强制人工 / 营销硬拦 / 群发剔除的判据)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-risk-case-model.md` §3.2 · §4 · §8 · §10(PO 2026-09-19 批;台账 D-343 Q2 / D-345)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** 任务单里写了「发现 X 就停下来报」的地方,就停下来报,不要自己做一个大的替代方案。

## 1. 背景

风险分现在按**未处理标记的条数**计分(高 20 / 中 8 / 低 2),外加「充值退单 / 冲正」(REVERSED 充值单数 × 20)、「充提比偏高」(提 / 充 ≥ 80% +15)、「新号大额充值」(+10)。一个每分钟下大注的正常大户因为标记条数堆积被判高风险 → 每笔提现强制人工、营销奖励被硬拦、群发被剔除(盘点 #3)。T22 已让行为型标记「同一玩家同一类只有一个未结案件」,本单把**计分口径**改成与之一致:**看有几类未结案件,不看有几条记录**。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3.2)

1. **只有一处算分函数**(`src/lib/riskProfile.ts#computeScore`),改它:
   - **旗标分**:把该玩家所有**未结**标记(行为型 + 事件型)按**类型**分组,**每个类型只计一次**,取该类型里**最高**的严重度,按现有权重计分(**高 20 / 中 8 / 低 2 不变**)。同类多行(含 T22 之前留下的存量重复未结行)→ 只计一次。
   - **去掉两项**:「充值退单 / 冲正」(`chargebacks` × `W.chargeback`)与「充提比偏高」(`W.passThrough`)。删除对应的权重常量、`Signals` 字段、聚合查询(`scoreUsers` / `getRiskProfile` 里的 `depositOrder` REVERSED 计数与 CREDITED 求和 / `transaction` 提现求和:**只在别处不再用时才删**,`getRiskProfile.stats` 里展示用的 `depositedUsd` / `withdrawnUsd` / `chargebacks` 是抽屉的信息栏,**保留**,那是展示不是计分)。
   - **保留**「新号大额充值」(账户 < 3 天且已充 ≥ $1,000,+10)—— 它没有对应的案件类型;因此 `scoreUsers` 仍要查已入账充值总额(保留那一次聚合,别一起删)。
   - 分数夹在 0–100;**高档阈值(租户可配,默认 60)与中档(阈值的一半)不变**;`bandOf` 不动。
   - **评分因子的展示文案**(`factors` 里的「待处理风控告警 高 N · 中 N · 低 N」)改成按类的说法(如「未结风险类别 N 类:高 a · 中 b · 低 c」,让抽屉里说得清「几类」);`getRiskProfile.stats.openFlags` 仍是**未结行数**(信息栏,不改口径)。
2. **消费方逐个核一遍(不改,只核并在回报 ② 列出结论)**:提现路由实时算分(`src/app/api/wallet/withdraw/route.ts` 的 `riskBandOf`)· 6 小时物化档 `User.riskBand`(`refreshRiskBandsAll` / `refreshRiskBands`,及 `PUT /api/admin/tenant` 改高风险阈值后触发的那次)· 营销硬闸 `riskBandBlocks`(`promoExecutor.ts` · `promoSweepExecutor.ts` · `promoDryRunGates.ts`,读物化档)· 群发剔除(`segmentSpec.ts` · `notifications.ts`,读物化档 `riskBand != 'high'`)· 用户列表(`adminUserList.ts`)· 玩家 360(`profile360.ts`)· 风险画像接口(`getRiskProfile`)。**它们全部经 `computeScore` 这一个函数**(接线守卫钉,见 6);物化档上线后最多滞后 6 小时才全部反映新口径(既有的双口径设计,**不新增任何一次性刷新动作**,PRD §7)。
3. **补上原先「指着不存在文件」的那条双口径断言**:`riskProfile.ts` 约 `:167` 的注释称「两条口径由 `test/riskBandDualRead.test.ts` 钉死」,**该文件不存在**。补一条真的断言:实时读口径(`riskBandOf`)与物化刷新(`refreshRiskBands`)**经同一个 `scoreUsers` → `computeScore`**(读源码钉调用点;`riskBandOf` 不得改读物化列的既有守卫在 `scripts/e2e-risk-band.ts`,别动它);并把那句注释改成指向真实存在的测试。
4. **行为用例(验收)**:一个玩家 60 分钟里每分钟下一注 $150(大额投注阈值默认 $100)→ 只有**一个** `large_bet` 案件(T22 已保证)→ 得分 **8(中档权重)** → 风险档为**低**(默认高档阈值 60、中档 30)→ 提现路由不因风险档被强制人工、营销硬闸不拦。走真实入口(下注风控入口 `evaluateBetRisk` 逐注调用 + `riskBandOf`),不是只喂纯函数。
5. **守卫与单测**(每项各一条,不合并;纯函数按真实数据形状喂,纪律 ②ˣ):同类多行只计一次(取最高严重度)· 多类叠加(如高 + 中 + 低 = 30)· 事件型与行为型一视同仁 · 夹在 0–100(超 100 → 100)· 阈值边界(59 / 60,以及租户把阈值配成 40 / 80 时中高档随之移动)· 去掉两项后的回归(**多笔退单不再 +20 · 充提比 ≥ 80% 不再 +15**)· 「新号大额充值」仍在(账户 2 天已充 $1,000 → +10;账户 3 天 → 不加)· 抽屉里 `factors` 文案与 `stats.openFlags` 口径。

### 明确不做

- **不改**权重(20 / 8 / 2)、默认阈值(60)、中档比例(一半)、`bandOf` —— PO 决定(D-343 Q2):现在没有真实数据,不凭空重新校准;要放宽,运营用**现有**的「风控规则」页把高风险阈值调低。
- **不改**风控标记的写入(T22 已做)、告警页(T24)、任何消费方的代码(只核)。
- **不做**一次性刷新脚本 / 迁移(物化档按既有 6 小时周期自然更新);不新增配置项 / 权限 / 页面;不动 schema。
- 不动 `scripts/e2e-risk-band.ts` 里「提现路径不得改读物化列」那条既有断言。

## 3. 交付物与取证

- `src/lib/riskProfile.ts`(`computeScore` · `scoreUsers` · `getRiskProfile` · 注释)· 守卫 / 单测 / 行为用例(新测试文件 + 必要时扩 `scripts/e2e-risk-band.ts` 或新 E2E)· `docs/flows.md`(风险档一段)· `docs/product-architecture.md`(风控一行,T22 已写到写入路径,本单补到计分)· 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t23/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema / 新模块 / 功能清单 / handover / 玩家口径 | ❌ | 无 |
| 业务流程 → `docs/flows.md` | ✅ | 风险档按类计分、去掉两项、消费方不变 |
| 功能状态 → `docs/product-architecture.md` | ✅ | 风控那一行补计分口径(**写明「高风险更难触发」的后果**,PRD §3.2) |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master 以你开工时的提交为准,指挥官核过)

```
$ sed -n 22,60p src/lib/riskProfile.ts             ← 权重 W · Signals · bandOf · computeScore(按条数 + 退单 + 充提比 + 新号大额充值)
$ sed -n 62,110p src/lib/riskProfile.ts            ← scoreUsers:四组聚合(flag groupBy [userId, severity] · REVERSED 计数 · CREDITED 求和 · 提现求和)
$ sed -n 112,160p src/lib/riskProfile.ts           ← getRiskProfile:同一算分 + stats
$ sed -n 160,175p src/lib/riskProfile.ts           ← riskBandOf(实时)+ 指向不存在测试的注释
$ sed -n 176,235p src/lib/riskProfile.ts           ← 物化档 + refreshRiskBands(批内复用 scoreUsers)
$ grep -rn "riskBandOf\|materializedRiskBands\|riskBandBlocks\|scoreUsers" src --include='*.ts' | cut -c1-120   ← 消费方
```

## 4. 完成判据(= PRD §4「风险档」「行为用例」「五个读口径」三条)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- 回报给出新旧 `# tests` 总数(基线以你开工时实测为准)并解释差值。

### 行为
1. 同类多行 → 计一次(取最高);多类叠加;夹 0–100;阈值边界与租户改阈值。
2. 「退单」「充提比」两项已去掉(多笔退单、充提比 ≥ 80% 均不再加分);「新号大额充值」仍在。
3. 行为用例「60 分钟每分钟一注 $150」:一个案件、得分 8、风险档低、提现与营销不被拦。
4. 五个读口径全部经同一个 `computeScore`(接线守卫);补上的双口径断言真实存在,注释指向它。
5. 抽屉 `factors` 文案按类、`stats.openFlags` 口径不变。
6. 既有守卫 / E2E(`e2e-risk-band` · `e2e-risk-detection` 等)全绿,改锚只随形状改、意图不变(回报 ② 逐条列出);隔离守卫(`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts`)绿;不动记账、不动 schema。

### 证伪(≥ 8 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 改回按条数计分 · F2 同类多行不去重(按行数计)· F3 不取最高严重度(取第一行 / 最低)· F4 把「退单」项加回去 · F5 把「充提比」项加回去 · F6 去掉「新号大额充值」· F7 权重被改(如高档 30)→ 权重断言红 · F8 阈值边界写错(`>` 与 `>=`)· F9 `refreshRiskBands` 不经 `scoreUsers`(自己算)→ 双口径接线守卫红 · F10 「60 分钟每分钟一注」用例:把 T22 的累加拆掉(每次新开)→ 行为用例红(证明该用例真的依赖案件累加)。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴ · ②⁶):初始状态下走到与不走到结果一样时要换初始值。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新 / 改动的 E2E 在 `betting_test` 上跑一遍末行 `EXIT=0`。

## 5. 文件触碰面

- 写:`src/lib/riskProfile.ts` · `test/` 下新守卫 / 单测与因形状改锚的既有守卫 · `scripts/e2e-risk-band.ts`(仅新增断言,不改既有)· 新 E2E(如需)+ 聚合器 / 库址档位 / 清理登记 · `docs/flows.md` · `docs/product-architecture.md`(仅风控那一行)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t23/`
- **不碰**:`src/lib/risk.ts`(T22)· `src/lib/adminRiskList.ts` · `src/app/admin/` 下任何页面 · `src/app/api/` 下任何路由 · 任何消费方文件 · `prisma/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `.claude/rules/`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(风控 / 资金判据):先读 `src/lib/CLAUDE.md`;`.claude/rules/change-discipline.md` 里「改了写入点,先列消费方」「守卫与被验对象同源」「走到那一行」几条。
- 业务拒绝用 `DomainError` 子类;运营可见文案不写 markdown。
- **共享库**:`betting_test` 是共用的,造的租户 / 玩家 / 标记用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口(建议 3111 起)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与新 E2E,逐份 `tail` 证伪留档核点名。
- 批 2 关卡验收(G2)会把本单纳入回看范围。
