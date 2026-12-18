# T13c · 六合彩赔率限额、托管国库地址与出款密钥并入「放松管控」审批 + 这几类的改前改后审计

> 战役「风控与审计整改」批 1 第七张(T13 拆三之三,D-337)。**a(判定与登记)`5adaefd8` · b(租户与审批配置的放松审批)`dac6c950` 已合;本单 c = 把六合彩与托管这两类并进同一张「放松管控」审批单。** 派单模式:自动。档位 **C**(资金 · 审批层 · 六合彩赔率 / 限额 · 出款密钥与国库地址 · 后台页)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3 中「六合彩这两类不在租户配置里」「出款密钥进审批单时存密文」「改前改后」三段 + 「行为」段对这两类的适用(PO 2026-09-19 批;D-310 ②)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** 任务单里写了「发现 X 就停下来报」的地方,就停下来报,不要自己做一个大的替代方案(T13a 教训)。

## 1. 背景

T13b 让租户配置里的放松项(自动放行额度、风控规则、调额上限、审批人数……)在审批闸开着时转「放松管控」审批单。但**改赔率**和**改国库 / 出款地址**不在租户配置里(或不走 `PUT /api/admin/tenant`),今天仍然一个人直接生效:

- **六合彩**:模板赔率与限额存 `LotteryConfig.plays`(JSON,每玩法 `{ enabled, odds:{选项:毫值}, minCents, maxCents, maxOptionCents }`,`prisma/schema.prisma` `model LotteryConfig`;保存入口 `PUT /api/admin/lottery` → `saveLotteryConfig`,**无行锁**);**本期赔率**存 `LotteryDraw.plays`(保存入口 `POST /api/admin/lottery/draws/[id]` 的 `setOdds` / `publish` 带 `plays` → `setDrawOdds`,按状态 `ODDS_EDITABLE` 才许改,封盘后不可改)。一个持 `lottery.manage` 的人可以单人调高任一玩法的赔率 / 限额,而这直接决定庄家敞口。
- **托管**:国库地址(`tenant.config.custody.treasury.evm/tron`,归集与出款探针的口径)与出款密钥(`tenant.config.custody.payoutSecret`,`secretBox` 密文,签名器凭它领单)由 `POST /api/admin/custody` 的 `setTreasury` / `setPayoutSecret` 一个人直接改 —— 改国库地址 = 下一次归集进别人口袋。
- **还有几个漏网写入口(T13a 登记的资金闸,但写入不走 `PUT /api/admin/tenant`)**:`deposit.minUsd`(最小充值,`POST /api/admin/custody` 的 `setMinDeposit`)、`withdrawal.payoutMode`(出款模式,`setPayoutMode`;**方向是 `any`,任何变化都算放松**)—— 它们在 `configAudit.ts` 的 `GATES` 里有方向,可 T13b 只接了 `PUT /api/admin/tenant` 与审批配置两个入口,这两个动作今天仍绕过。**本单一并接上**。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3.3)

1. **六合彩放松判定(纯函数,无 IO,放 T13a 的判定旁,同一口径风格)**:输入改前 / 改后的 `plays`(模板或本期),输出放松项 —— **任一玩法的任一选项赔率调高**;**单注上限 `maxCents` 调高或改成不限**;**单选项上限 `maxOptionCents` 调高或改成不限**(先读清这两个字段里 `0` 的含义:PRD 写「改成不限」,很可能是 `0 = 不限`,以代码为准,与 `fundsGateValues` 的三态口径一致,别把 0 当成最严)。`enabled` 打开算不算放松、`minCents` 调低算不算放松:**PRD 没写,不算**,别自己加。路径前缀区分:模板 `lottery.config.<玩法>.odds.<选项>` / `lottery.config.<玩法>.maxCents` / `lottery.config.<玩法>.maxOptionCents`;本期 `lottery.draw.<期号或期次 id>.<玩法>.…`(选用 `drawId` 还是期号做路径,你定,写明理由;**审批页摘要要用人话写出期号**)。方向表要有**类型必填 + 守卫**(玩法键取自真实的玩法清单 / `defaultOdds` 形状,不手抄;新增玩法没有方向要红)。
2. **托管放松判定**:国库地址组 `custody.treasury.evm` / `custody.treasury.tron` **任何变化**都算放松(含清空、增删单个地址);出款密钥 `custody.payoutSecret` **任何变化**(新设、更换、清除)都算放松。**签名器自报的 `custody.treasury.observedEvm / observedTron / observedAt`(`noteObservedTreasury`)不是人改的、不算**。`deposit.minUsd`(调低)与 `withdrawal.payoutMode`(`any`)本来就在 T13a 的方向表里,本单只负责把**它们的写入口**接进审批(见 5)。
3. **并入同一个动作 `control.relax`(T13b 建的)**:不新增审批动作。payload 的 `items[].path` 用上面的前缀区分存放位置;**执行按前缀分派**到各自的存放位置,**每个位置在自己的行锁内逐路径比对改前值**:
   - `lottery.config.*` → `LotteryConfig` 行 `SELECT … FOR UPDATE` 后比对并写(**先读 `saveLotteryConfig` 的合并语义**:它把 patch 合并进当前配置再 upsert,审批执行只应改 payload 里那几条路径,别整份覆盖);
   - `lottery.draw.*` → `LotteryDraw` 行 `FOR UPDATE` 后比对;**批准时若该期次已封盘(状态不在 `ODDS_EDITABLE`)→ 这一项作废并写明「本期已封盘,赔率不能再改」**,不是整单失败(同一单里其它项照常按比对结果处理;你定「整单作废还是只废这一项」时以 PRD 为准:PRD 写「这一项作废并写明」);
   - `custody.*` → 租户配置行锁(`updateTenantConfig` / `patchCustody`)内比对并写,**出款密钥走密文**(见 4)。
   一个审批单里的 `items` 由**同一个提交入口**产出(六合彩模板 / 本期赔率 / 托管三条路由各自产出自己的单),不必支持跨存放位置混合;**同一租户同一时刻仍然只有一张在途放松单**(T13b 的去重口径不变,跨这几个入口共用)。
4. **出款密钥进审批单存密文**:审批单 payload 里的新出款密钥用 `secretBox` 加密后存(`src/lib/secretBox.ts`,同一把 `CUSTODY_ENC_KEY`),**审批页只显示「出款密钥将被更换」、不显示任何值**(也不显示密文);执行时解密后经 `patchCustody` / `setPayoutSecret` 写入(**复用 `setPayoutSecret` 的长度校验 ≥ 24 位**,别抄一份)。审计与审批摘要**不含密钥明文**(只记「变了」与提交人);`before` 比对只比「有没有 / 密文是否相等」,不解密。国库地址是公开信息,明文存、可进审计。
5. **接线四条保存路径**(审批闸开着且判出放松项时才走审批,**闸关着行为不变**;沿用 T13b 的「收紧立即生效、放松转审批、已有在途单则整次拒绝且一格不写」口径与共用的「落库后副作用」思路):
   - `PUT /api/admin/lottery`(模板赔率与限额;这个路由也保存审核人数 / 生肖年 / 映射 / 总开关等**非放松项 → 立即生效**;只有放松的那几个玩法路径转审批);
   - `POST /api/admin/lottery/draws/[id]` 的 `setOdds` 与 `publish`(**`publish` 同时带「发布」与「调高赔率」时:发布立即生效(按原赔率开售),调高的赔率进审批**,PRD 原文);
   - `POST /api/admin/custody` 的 `setTreasury` · `setPayoutSecret` · **`setMinDeposit` · `setPayoutMode`**(后两个是 T13a 已登记方向、T13b 没接到的写入口)。
   **先 `grep -rn "updateTenantConfig(" src`(今天 25 处)逐个判:哪些写的路径在 `GATES` / 上面新增的放松路径里** —— 除本单点名的入口外若还有别的写入口能写这些路径(平台代租户改配置的 `tenants/[id]/config` 是平台域,**不在本单**,判为「不受租户审批闸管」并在回报里写明),**停下来报,别自己扩范围**。
6. **前端**:六合彩配置页 / 本期赔率弹窗 / 托管页(国库 · 出款密钥 · 最小充值 · 出款模式)保存后按响应显示「已生效 X;已提交审批(需 N 人批准):Y 从 a 调到 b,批准前仍是旧值」并回读旧值 —— **复用 T13b 的共用提示 helper**(`src/components/admin/tenantSaveNotice.tsx`),别另写解读代码;T13b 的守卫「调了保存接口的页面一个都不许漏」若需要扩到这几个新接口,同批扩(意图不变,列进回报)。审批页对新路径前缀的摘要渲染(人话:「六合彩 平码 赔率 1:8.0 → 1:9.0」「国库地址(EVM)改为 N 个地址」「出款密钥将被更换」),**金额 / 赔率毫值要换算成人话,别把 `8000` 直接给运营**。
7. **改前改后审计**(PRD:放松判定需要改前改后,这两类今天审计不记,**本单顺带写进去**,批 3 T32 相应只剩「平台改租户基础配置」):
   - `lottery.saveConfig` 现只记 `{ enabled }` → 加**每个变化的赔率 / 限额路径的改前改后**(沿用 `configAudit` 的格式 / 脱敏 / 截断纪律,放松项优先保留、判定在截断之前);
   - `lottery.setDrawOdds`(现在无 metadata)→ 加改前改后;`lottery.publish` 带赔率时同理;
   - `custody.setTreasury`(现只记 `{ family, count }`)→ 加改前改后地址列表;`custody.setPayoutSecret` 只记「变了」,**不记值**(现状已是 `set` 布尔,核实保持);
   - 直接保存与经审批执行两条路径的审计**同形**(带 `weakened: true` / `weakenedPaths` / `via: 'approval'` 与批准人,T13b 已定的样子);T13b 的告警条读侧(`controlWeakeningFeed`)要能读到这几类审计的放松项(它以 `metadata.weakened === true` 为判据,不以动作名 —— 核实新动作名也被读到)。
8. **T13a 遗留退休一条**:`deposit.minUsd` 的取值在 `custody.ts`(`tenantMinDepositUsdRaw`),T13a 因任务单不许碰它而在纯层 `fundsGateValues.ts` 里抄了一行「显式配过」判据并加了对拍测试。**本单可以碰 `custody.ts`**:让它改调纯层那一份,对拍测试随之退休(条款 ①:它断的「两份一致」不再有两份)。
9. **T14 对接提醒(只做记录,不改)**:`control.relax` 的 `submitPermission` 是 `settings.manage`,而六合彩保存入口的权限是 `lottery.manage`(托管是 `settings.manage`)。T14 会让引擎在执行前重核「提交人仍有该动作的提交权限」—— 那时六合彩来源的放松单会被误判。**本单加一个纯函数 `submitPermissionOfRelax(payload)`(按路径前缀:`lottery.*` → `lottery.manage`,其余 → `settings.manage`)并用于提交时的权限自检**;引擎侧的重核由 T14 消费它。回报里写明这一点。
10. **守卫与测试**(每项各一条,不合并;纯函数按真实数据形状喂):六合彩放松判定(赔率调高 / 调低、上限调高 / 改 0 / 调低、单选项上限、`0` 的语义、不放松的 `enabled` / `minCents` 变化)· 托管判定(国库增删 / 清空、出款密钥新设 / 更换 / 清除、`observed*` 不算)· 按前缀分派与行锁内逐路径比对(一致 / 被改 / 期次封盘该项作废)· 密文不落明文(payload、审计、审批摘要三处都断言不含明文)· 四条保存路径的接线钉调用点(纪律 ②⁗)· `publish` 同时带发布与赔率(发布生效、赔率转审批)· 新增玩法 / 新增路径没有方向即红 · 新入口进 T12 的覆盖清单三态(`scripts/e2e-approval-wiring-http.ts`:本动作已在其中,新增**六合彩来源**与**托管来源**两组三态)。

### 明确不做

- **不改 T13a 的方向表与判定口径**(只新增六合彩 / 托管两块并沿用同一风格);发现 T13a 有问题 → 停下来报。
- **不做**审批语义(按动作权限重核、过期 / 中断留痕与通知、「等谁批」点名、只通知审批人的通道、锁死出口条件改 B)—— T14。`submitPermissionOfRelax` 只是**提供**,不改引擎。
- **不动**六合彩开奖 / 结算 / 作废 / 冲正 / 建期逻辑(T15 与六合彩线的事);只动**保存赔率与限额**那几个入口。另有一位指挥官(「六合彩结算吞吐与可续跑」战役)在改 `src/lib/lottery.ts` 的结算函数,T19 已改过 `reverseSettledDraw`;**你只改 `saveLotteryConfig` / `setDrawOdds` / `publishDraw` 里与赔率限额保存直接相关的部分及其路由**,不要顺手整理别的。
- 不新增页面、不新增权限 key、不动 schema、不做平台代租户改配置(`tenants/[id]/config`)的审批。
- `lottery.enabled` 总开关、审核人数、映射、生肖年等**非放松项**不进审批。

## 3. 交付物与取证

- 六合彩 / 托管放松判定(新纯函数,放 `controlWeakening.ts` 旁或 `controlRelaxSpec.ts` 里 —— 你按 T13a / T13b 的文件划分定,回报写明)· `src/lib/approvalActions.ts`(`control.relax` 执行器按前缀分派 + 六合彩 / 托管落库)· 前缀分派与逐路径比对(扩 T13b 的 `controlRelaxSpec.ts`)· `src/lib/lottery.ts`(仅保存赔率限额相关函数的锁内读改写接口)· `src/lib/custody.ts`(取值改调纯层 + 必要的锁内接口)· 四条保存路由 · 六合彩配置页 / 本期赔率 / 托管页 · 审批页摘要 · 审计改前改后 · 守卫 / 单测 / E2E · 文档 · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t13c/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 |
| 业务流程 → `docs/flows.md` | ✅ | T13b 那一节补:六合彩赔率限额与托管国库 / 出款密钥并入、密文、按前缀分派、期次封盘该项作废 |
| 新模块 → `docs/modules.md` | ✅ | 若新增文件,跑 `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ✅ | 统一审批闸那一行按现状补「放松管控覆盖租户配置 / 六合彩赔率限额 / 国库与出款密钥」(**别手写动作数**,`docFacts` 钉着) |
| 功能清单 → `docs/features.gen.py` `ROWS` + `npm run features` + xlsx | ✅ | T13b 那一行(放松管控审批)按覆盖范围改写,不新增行;**xlsx 一起提交** |
| 出款密钥 / 托管 → `docs/handover-deployment.md` | ❌ | 无新 env / 运维动作 |
| `.claude/rules/*` | ❌ | 规则文本本单不改(收口时由指挥官统一提给 PO 过目) |
| 后台页面 → `docs/operations.md`「后台页面的实机验收」 | ✅ 照做 | 见第 4 节 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `475fb9c5`,2026-09-19,指挥官核过;行号以函数名为准)

```
$ sed -n 157,180p src/lib/lottery.ts                       ← saveLotteryConfig:合并 patch 后 upsert,无行锁
$ sed -n 254,270p src/lib/lottery.ts                       ← setDrawOdds:按 ODDS_EDITABLE 状态才许改,updateMany 带状态条件
$ sed -n 55,75p "src/app/api/admin/lottery/draws/[id]/route.ts"   ← setOdds / publish(带 plays)分支
$ sed -n 176,196p src/app/api/admin/lottery/route.ts       ← PUT 配置:saveLotteryConfig + 审计只记 { enabled }
$ sed -n 96,200p src/app/api/admin/custody/route.ts        ← setTreasury / setPayoutSecret / setMinDeposit / setPayoutMode 分支与审计
$ sed -n 419,470p src/lib/custody.ts                       ← setPayoutSecret(≥24 位校验 + encryptSecret)· setTreasuryAddresses(整组替换 + 国库不许登记成充值地址)
$ grep -rn "updateTenantConfig(" src --include='*.ts' | cut -c1-130   ← 25 处配置写入点,逐个判
$ grep -n "minUsd\|payoutMode\|treasury\|payoutSecret" src/lib/configAudit.ts src/lib/fundsGateValues.ts src/lib/controlWeakening.ts   ← T13a 已登记的方向与那一行抄写的取值
$ sed -n 1,80p src/lib/controlRelaxSpec.ts                 ← T13b 的拆分 / 逐路径比对 / 路径分段(审批动作 key 自带点,别按 . 一刀切)
```

## 4. 完成判据(= PRD §4 放松管控几条 + 六合彩 / 托管适用)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- 回报给出新旧 `# tests` 总数(基线 6942)并解释差值。
- 行为用例**走真实路由**(HTTP,`betting_test` 自建租户 / 操作员 / 审批人会话 / 六合彩配置与期次,用完删净;先例 `scripts/e2e-control-relax-http.ts`(T13b)· `scripts/e2e-approval-wiring-http.ts`)。

### 行为
1. **六合彩模板**(闸开):调高某玩法某选项赔率 / 调高或取消单注上限 / 调高或取消单选项上限 → 转审批:**提交后旧值仍在(读 `LotteryConfig`)、审批单在**;批准后新值生效;批准前该路径被别人改过 → 整单作废并写明哪一项;同一次保存里的非放松项(审核人数等)立即生效。调低赔率 / 调低上限 → 直接生效。
2. **六合彩本期赔率**(闸开):`setOdds` 调高 → 转审批;批准时期次已封盘 → 这一项作废并写明;**`publish` 带调高赔率**:发布立即生效(按原赔率开售),调高的赔率进审批。
3. **托管**(闸开):`setTreasury` 任何变化 · `setPayoutSecret` 任何变化 · `setMinDeposit` 调低 · `setPayoutMode` 任何变化 → 转审批、批准前旧值生效、批准后生效;**出款密钥**:审批单 payload / 审计 / 审批摘要里**找不到明文**(断言),审批页只显示「出款密钥将被更换」,批准后解密写入且 ≥ 24 位校验仍在;签名器自报 `observed*` 不触发审批。
4. **一租户一张在途**:已有在途放松单(无论来自哪个入口)时,再提交这几类放松 → 整次保存被拒、一格不写、说出在等谁批;只含收紧 / 无关的保存照常生效。
5. **闸关着**:这几类直接生效,审计标 `weakened`(带改前改后,密钥只记「变了」)。
6. **改前改后审计**:`lottery.saveConfig` / `lottery.setDrawOdds` / `lottery.publish`(带赔率)/ `custody.setTreasury` 的 metadata 含改前改后(用真实路由读审计行断言);经审批执行与直接保存**同形**;告警条(`controlWeakeningFeed`)读得到这几类放松。
7. **`GATES` 覆盖**:`grep -rn "updateTenantConfig("` 逐个判过,回报列出「每个写 `GATES` 路径的入口 → 是否已受放松管控」的对照表;`setMinDeposit` / `setPayoutMode` 已接。
8. **T12 覆盖清单**:`e2e-approval-wiring-http` 里 `control.relax` 新增六合彩来源与托管来源两组三态(闸开:效果未生效 + 审批单在 · 批准:生效 · 闸关:直接生效);覆盖清单单测绿。
9. **`submitPermissionOfRelax`**:单测钉前缀 → 权限映射(`lottery.*` → `lottery.manage`,其余 → `settings.manage`);回报写明 T14 要消费它。
10. **隔离与资金**:`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts` 绿;新增的行锁读用租户作用域;不动记账;既有六合彩 / 托管 E2E 与守卫(改锚只随形状改、意图不变,回报 ② 逐条列出)全绿。

### 实机(后台页:六合彩配置页 + 本期赔率弹窗 + 托管页 + 审批页;在你自己的实例上用 `betting_test` 数据)
- 每页 **1350 与 1920 两种宽度**各记一份:各列实测宽度、`scroll.x` 数值、行高是否逐行一致(admin-design 判据数字);闸开着时保存含放松项 → 页面提示「已生效 / 已提交审批 / 批准前仍是旧值」、表单回读旧值;审批页新前缀的摘要人话渲染(赔率 / 上限 / 国库 / 「出款密钥将被更换」);两种宽度下无溢出;控制台零报错(属性类水合告警只有 `next dev` 才打印,在 `next dev` 上看,见 `docs/operations.md`「后台页面的实机验收」末尾勘误表)。截图或 DOM 证据路径写进回报 ②。**读 DOM 时选择器要选对**(T13b 教训:先确认看到的是你要看的那个元素,再下「没出现」的结论)。

### 证伪(≥ 14 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 六合彩模板放松项不再还原(直接写库)· F2 本期赔率保存不进审批 · F3 `publish` 同时带发布与赔率时把发布也押走(或赔率也放行)· F4 执行时不取 `LotteryConfig` 行锁 / 不逐路径比对 · F5 期次已封盘时该项仍被写入(或整单误废)· F6 国库地址变化不算放松(判定漏)· F7 `observed*` 被算成放松 · F8 出款密钥明文落进审批 payload / 审计 / 摘要(三处各证一份或合并成一份带三处断言 —— 每处一条断言,纪律 ②⁷)· F9 执行时不复用 `setPayoutSecret` 的 ≥ 24 位校验 · F10 `setMinDeposit` 入口不接 · F11 `setPayoutMode` 入口不接 · F12 `lottery.saveConfig` 审计不带改前改后 · F13 `submitPermissionOfRelax` 映射错 · F14 T12 覆盖清单少一组来源 → 单测红 · F15 一租户一张在途对新入口失效。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴ · ②⁶):尤其 F4 / F5,注意执行前的预检可能先挡住,必要时像 T11 的 F6 那样给 E2E 加开关蒙住更早的判据再证。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新 / 改动的 E2E 与既有 `e2e-control-relax-http` · `e2e-approval-wiring-http` · `e2e-control-weakening-http` · `e2e-approvals` · 六合彩相关既有 E2E(`grep -ln "saveLotteryConfig\|setDrawOdds\|publishDraw" scripts`)· 托管相关既有 E2E 在 `betting_test` 上跑一遍末行 `EXIT=0`(起 `next dev` 用自己的端口,用完杀掉并删自己的 `.next`)。

## 5. 文件触碰面

- 写:见第 3 节交付物 · 六合彩配置页 / 本期赔率弹窗所在页面文件 · 托管页 · 审批页(仅摘要渲染)· `test/` 下新守卫与因形状改锚的既有守卫(`fundsGateValues` 对拍随 `custody.ts` 改调纯层而退休、`controlRelax` / `controlWeakening` 若扩到新入口等,只改锚、意图不变,回报 ② 逐条列出)· `scripts/e2e-approval-wiring-http.ts` · 新 E2E 脚本 + 聚合器 / 库址档位 / 清理登记(`scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts`)· `docs/flows.md` · `docs/product-architecture.md`(仅统一审批闸那一处)· `docs/features.gen.py` + `docs/features.xlsx` · `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t13c/`
- **不碰**:`src/lib/approvals.ts` 的审批语义(只读;T14)· `src/lib/lottery.ts` 里保存赔率限额以外的任何函数 · `src/app/api/admin/operators/` · `src/app/api/admin/roles/` · `src/app/api/admin/tenants/[id]/config/`(平台域)· `prisma/` · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `.env.example` · `fly.toml`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(资金 / 配置 / 密钥):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`(含「`Tenant.config` 只有一个写入口」:读也必须在锁内)· `.claude/rules/change-discipline.md` 里关于「配置 = 手写正确 / 守卫与被验对象同源 / 至少一处不等于每一处 / 走到那一行 / 凭据待在原地」的几条。**密钥类:不写进代码 / 提交 / 日志 / 审计 / 审批摘要;测试里用构造的假串,不用真的 `CUSTODY_ENC_KEY`(读环境变量时单独读、不打印)。**
- 业务拒绝用 `DomainError` 子类(`ApprovalError` / `LotteryError` 已是),不抛裸 `Error`(有基线棘轮锁,注意 `setPayoutSecret` / `setTreasuryAddresses` 里现有的裸 `Error` 是存量,本单不新增);运营可见文案 / 审计文案不写 markdown。
- **后台页动手前读 `.claude/rules/admin-design.md`**:每列 `width` 走档位常量、`scroll.x` = 列宽之和、成功 toast 讲结果失败透出原因、点不动的按钮悬停说明原因、弹窗表单回填走 `useIsomorphicLayoutEffect`、`Form.useForm` 回填时机见规则文件。
- **共享库**:`betting_test` 是共用的,造的租户 / 操作员 / 六合彩配置与期次 / 审批单用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口(本战役已用过 3102–3106、3213–3217,建议 3107 起),`PLATFORM_ADMIN_HOST=` 置空。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容措辞让它绿;先判红得对不对。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 7 条要六合彩配置 / 托管 / 审批页实机证据,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与新 E2E(含行锁内逐路径比对、期次封盘、密文断言),逐份 `tail` 证伪留档核点名。
- **批 1 收口时**(T13c 合入后):`.claude/rules/money-and-ledger.md` 是否需要补「放松管控」一节,由指挥官与 PO 定;本单不改规则文本。
- 批 1 关卡验收(G1)会把本单纳入资金类回看范围。
