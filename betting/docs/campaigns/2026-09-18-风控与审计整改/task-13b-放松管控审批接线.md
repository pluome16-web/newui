# T13b · 「放松管控」审批:租户设置与审批配置的放松项按叶子路径拆开转审批,收紧立即生效

> 战役「风控与审计整改」批 1 第六张(T13 拆三之二,D-337)。**a(判定与登记)已合 `5adaefd8`;本单 b = 接线;c = 六合彩赔率限额与托管国库 / 出款密钥并入同一张审批单。** 派单模式:自动。档位 **C**(资金 · 审批层 · 配置写入口 · 后台页面)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3「行为」段 + 「审批配置本身的放松与『锁死』(Q8,PO 2026-09-18 选 A,D-329)」+「审批页告警条」(PO 2026-09-19 批)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** 六合彩与托管**不在本单**(T13c)。

## 1. 背景

T13a 已经能回答「这次保存里哪几项是放松」(`src/lib/controlWeakening.ts` 的 `weakenedControls(before, after, ctx)` 返回 `WeakenedItem[]`,含 `path` · `before` / `after`(**配置里的原始值**)· `from` / `to` · `why`;审批配置那一段在 `approvalSpec.approvalWeakenings`,`isControlWeakened` 是它的布尔外衣),并且在审计里标了 `weakened`。**但保存仍然一次性直接生效** —— 审批闸开着的租户里,一个人仍然可以单人把自动放行额度调高、把风控规则关掉、把审批人数调低。

本单把「放松」接进审批:**审批闸开着时**,一次保存按**叶子路径**拆成两部分 —— 不放松的部分立即生效,放松的那几项转成一张「放松管控」审批单,批准前这几项保持旧值;批准时逐路径比对「改前值」,别人改过就整单作废并写明哪一项变了。审批闸**关着**时行为不变(直接生效,审计标 `weakened`,T13a 已做)。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3.3)

1. **新审批动作「放松管控」**(key 你定,如 `control.relax`,加进 `src/lib/approvalSpec.ts` 的 `APPROVAL_ACTIONS` 与 `src/lib/approvalActions.ts`):
   - `submitPermission` 用 `settings.manage`(与 `PUT /api/admin/tenant`、`PUT /api/admin/approvals/config` 现有的保存权限一致);`targetType: 'Tenant'`,**`targetId = tenantId`** —— 审批单按对象去重(`approvalSpec.dedupeKeyOf`,`targetId` 有值则 `id:<targetId>`),于是**同一租户同一时刻最多一张在途「放松管控」审批单**。
   - payload:`{ items: [{ path, label, before, after }] }`(**路径 → 改前值 → 改后值**,`before` / `after` 用 T13a `WeakenedItem` 的原始值;审批配置项也用它的原始路径如 `approvals.enabled` / `approvals.required.<动作key>`)。审批页摘要写「谁要把哪几项从多少改到多少」(用 `label` · `from` → `to`,人话,不写 markdown)。
   - 新动作在 `parseApprovalConfig` / 审批人数配置里的默认所需人数按引擎现有默认走(`DEFAULT_REQUIRED_APPROVERS`),**不许另开特例**;`APPROVAL_ACTION_KEYS` 与「配置默认值里取得到人数」那条守卫(`test/approvalWiring.test.ts`)随之要绿。
2. **保存拆分**(`PUT /api/admin/tenant` 与 `PUT /api/admin/approvals/config`):审批闸开着且本次保存里 `weakenedControls`(或审批配置的 `approvalWeakenings`)判出放松项时:
   - 在 `updateTenantConfig` 的**锁内**做(读改写同一把行锁,不许锁外读):先把本次保存的改动应用到配置副本得到 `next`,用 T13a 的判定算出放松项,**真正写库时把放松项的叶子路径还原成改前值**(改前是「未设」的要删掉该键,不是写 `null`),其余改动照常生效;写库之后(或同一次请求里)提交审批单。判定输入用**完整配置**,不许用被 `diffTenantConfig` 截断过的清单。
   - **收紧与无关改动立即生效并各自审计**(与今天一样),放松项只落在审批单里。响应要让前端知道发生了什么:例如 `{ applied: [...路径], pendingApproval: { id, requiredCount, items: [{path,label,from,to}] } }`(字段名你定,写进接口注释)。审批闸关着或没有放松项时响应形状保持向后兼容。
   - **一租户一张在途**:已有一张在途「放松管控」单时,再次保存**含放松项**的内容 → **整次保存拒绝**(返回 4xx,文案「已有一张放松管控申请在等 X 批 / 等 N 人批准,等它结了再提」,说出在途单是谁提的、什么时候提的;**先判断、后写库,拒绝时一格都不写**);只含收紧 / 无关改动的保存不受影响、照常生效。(口径说明:冲突时拒绝整次保存而不是「收紧部分生效、放松部分被拒」,是为了避免运营看到一半成功一半失败;这是指挥官在 PRD 未写明处的选择,回报里保留原样,PO 可推翻。)
   - 转审批 / 被拒都写留痕(沿用 T17 的 `writePendingApprovalAudit` / `writeRejectionAudit`,动作名如 `tenant.limits.update.pending_approval` 或你按现有命名惯例定)。
3. **批准执行**(动作的 `execute`):
   - 在 `updateTenantConfig` 锁内**逐路径比对当前值是否仍等于提交时的改前值**(用 `configAudit` 里已有的比较口径,数组 / 对象叶子按 JSON 比);**任一路径已被别人改过 → 整单作废**(抛业务错,请求转 FAILED),文案**写明是哪一项变了、现在是什么值**(「批的是内容」,与营销活动指纹同一原则,粒度改为逐路径);全部一致才把每个路径写成改后值(改后是「未设」的删键)。
   - 执行也走**同一套落库后副作用**:今天 `PUT /api/admin/tenant` 落库后要做的缓存失效与重算(`invalidateGameLimits` / `invalidateAdjustLimits`、风控评分阈值变化后 `refreshRiskBands`、开关翻面写 `switchOffLog` 等,读路由源码列全)与 `PUT /api/admin/approvals/config` 落库后的撤销范围(`cancelScopedRequests`)。**这些副作用必须抽成两条路径共用的一个函数**(直接保存与审批执行各调一次),**不许在执行器里另抄一份** —— 抄一份的形态是「走审批的放松,缓存没失效、风控档没重算」,而闸正是给最该被复核的改动开的。
   - 执行时写业务审计(动作名沿用 `tenant.limits.update` 一族,metadata 含改前改后、`weakened: true`、`weakenedPaths`、批准人),与直接保存同形。
4. **审批配置自己的放松与「锁死」出口(Q8 = A,D-329,PRD 原文)**:关审批总开关、调低任一类人数也算放松,闸开着时进审批 —— 否则一个人先关闸、再调松别的,整套放松管控当场失效。**只给「锁死」留单人出口**:当某一类的所需人数已经大于「在职且有该动作审批权限的人数 − 1」(再也凑不齐)时,允许**单人把这一类调低到凑得齐的数**;**若凑得齐的数是 0(只剩一名或没有审批人),允许单人把这一类关掉**(总开关仍要审批,除非**所有类**都凑不齐);这一次保存**照今天的做法留痕 + 告警条常驻 + 通知全体审批人**;凑得齐时一律走审批。人数用现成的 `countApprovers(tenantId)`(`src/lib/approvals.ts`);「凑得齐的最大所需人数 = 在职审批人数 − 1」的判定写成**纯函数**放 `approvalSpec.ts`(无 IO),T14 会让「设人数」与「停用 / 改角色减审批人」共用它,所以**现在就写成一个可复用的函数、别内联在路由里**。在职审批人的定义就用 `countApprovers` 现有口径(按动作分权限是 T14),不要自己改它。
5. **审批页告警条**(`src/app/admin/approvals/ApprovalsClient.tsx` + 它读的接口 `src/app/api/admin/approvals/config/route.ts`):今天只读**最近一条** `approval.config` 审计的 `weakened`,下一次正常保存就把它盖掉。改为读**近 7 天所有** `weakened` 的配置审计(`approval.config` 与 `tenant.limits.update` / `tenant.update` 里 metadata 带 `weakened: true` 的),列出**是谁、什么时候、放松了哪几项**(用审计里的 `weakenedPaths` + 展示名);7 天内没有则不显示。读侧走既有审计读函数 / 租户作用域,不新写裸查询。
6. **前端**(把「已提交审批」讲清楚,别让运营以为没保存成功 —— 与 T11 那几个弹窗同一原则):`PUT /api/admin/tenant` 的六个表单页 `src/app/admin/limits/LimitsForm.tsx` · `withdrawals/WithdrawalRulesForm.tsx` · `risk/RiskRulesForm.tsx` · `referrals/ReferralSettingsForm.tsx` · `checkin/CheckinForm.tsx` · `settings/SettingsForm.tsx`(先 `grep -rn "api/admin/tenant'" src/app/admin` 核全,只改会保存资金闸 / 风控规则 / 审批配置的那几个;`VipForm` · `LoginAlertForm` · `RebateRulesClient` 若不含这类项则不动)+ 审批配置的页(`ApprovalsClient` 里的保存):保存后按响应展示 —— 有 `pendingApproval` 时明确写出「已生效:X、Y;已提交审批(等 N 人批准):Z 从 a 调到 b,批准前仍是旧值」,被拒(已有在途单)时写出原因;**保存后表单要重新读一遍服务端的值**(放松项保持旧值,表单不能继续显示运营输入的新值,那会让人以为已经改了)。**抽一个共用的展示 helper**,别六个页面各写一段解读响应的代码(同一个缺陷各处漏一处的形态)。
7. **接线到 T12 的行为用例**:`scripts/e2e-approval-wiring-http.ts` 与它的覆盖清单(T12 建的 `test/approvalWiringCoverage.ts` 读取的那个数组)加上新动作的**三态**(闸开着:放松项没生效、审批单在、收紧项已生效 · 批准后放松项生效 · 闸关着:直接生效且审计标 `weakened`),否则 T12 的覆盖清单守卫会红(那正是它的用处)。`approvalWiring.test.ts` 的提交点扫描面若新增了服务层提交点要登记。
8. **守卫与单测**(每项各一条,不合并;纯函数按真实数据形状喂):锁死出口判定纯函数(凑得齐 / 凑不齐 / 凑得齐的数为 0 / 所有类都凑不齐 各一条,含「总开关仍要审批」);拆分逻辑(纯函数:给定 before / next / 放松项 → 应写库的配置与审批 payload;收紧与放松混合、未设还原为删键、同一叶子重复出现);逐路径比对(一致 / 某路径被改 / 多路径被改,文案点名);共用副作用函数被两条路径都调用(接线守卫钉调用点,纪律 ②⁗)。

### 明确不做

- **六合彩模板 / 本期赔率与限额、托管国库地址与出款密钥**(T13c);公告修改审批、人数保存校验、执行前重核权限、过期 / 中断留痕与通知(T14)—— T14 才让「设人数」与「停用减审批人」共用同一个纯函数;本单只**写出**那个纯函数并用于锁死出口判定,不改停用 / 改角色入口(`operators/[id]` · `roles/[id]`)。
- 不改 T13a 的判定与方向表;发现方向有问题 → 停下来报,不自己改。
- 不改 `approvals.ts` 引擎的审批语义(投票 / 过期 / 状态机);只加本动作的定义与摘要。
- 不改审批闸关着时的任何行为(直接生效);不动 schema、不新增权限 key。
- 返水矩阵 / VIP 金额 / 推广比例 / 打码倍数 / 角色授权 / 支付商户配置的放松(D-326 Q7,进 roadmap)。

## 3. 交付物与取证

- `src/lib/approvalSpec.ts`(新动作条目 + 锁死出口纯函数)· `src/lib/approvalActions.ts`(新动作定义:payload / 摘要 / 执行)· 拆分与逐路径比对的纯函数(新文件或放 `controlWeakening.ts` 旁,你定,无 IO)· 共用「落库后副作用」函数(位置你定,读路由源码后抽)· `src/app/api/admin/tenant/route.ts` · `src/app/api/admin/approvals/config/route.ts` · `src/lib/tenant.ts`(仅当 `updateTenantConfig` 需要暴露锁内读改写的小接口时)· 审批页与六个表单页 · 共用展示 helper · 守卫 / 单测 / E2E · 文档 · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t13b/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 |
| 业务流程 → `docs/flows.md` | ✅ | 审批 / 配置保存一段:放松项转审批、收紧立即生效、逐路径比对、一租户一张、锁死出口 |
| 新模块 → `docs/modules.md` | ✅ | 新文件后跑 `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ✅ | 统一审批闸那一行(`:469` 附近):动作由六类变七类(以 `APPROVAL_ACTION_KEYS` 为准,别手写数,`docFacts` 钉着),补「放松管控」;`docs/deploymentConfig.ts:323` 附近「四类」措辞若涉及按实际改(T14 也会扫一遍,本单只改自己动到的) |
| 功能清单 → `docs/features.gen.py` `ROWS` + `npm run features` + xlsx | ✅ | 加一行「放松管控审批」,**xlsx 一起提交** |
| 「加功能要动哪几层」→ `docs/change-map.md` | ❌ | T13a 已加 |
| `.claude/rules/*` | ❌ | 规则文本本单不改(T13c 收口时由指挥官统一提给 PO 过目) |
| 后台页面 → `docs/operations.md`「后台页面的实机验收」 | ✅ 照做 | 见第 4 节 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `da1ef150`,2026-09-19,指挥官核过;行号以函数名为准)

```
$ sed -n 395,420p src/app/api/admin/tenant/route.ts        ← updateTenantConfig(tenant.id, (cfg) => {...}) 的保存回调;之后的缓存失效 / refreshRiskBands / 审计
$ sed -n 88,140p src/lib/controlWeakening.ts               ← weakenedControls 的输入输出(T13a)
$ sed -n 60,110p src/app/api/admin/approvals/config/route.ts   ← 审批配置保存:canEnableApprovals · cancelScopeOnConfigChange · updateTenantConfig · 审计 weakened
$ sed -n 262,305p src/lib/approvalSpec.ts                  ← approvalWeakenings / isControlWeakened
$ sed -n 104,170p src/lib/approvals.ts                     ← submitApproval:dedupe(activeDedupeKey)· 撞占位 → 「该操作已在审批中,请勿重复提交」
$ sed -n 30,60p src/lib/approvals.ts                       ← countApprovers(在职且有 approvals.review 的人数)
$ grep -rn "api/admin/tenant'" src/app/admin              ← 保存入口的前端调用方
$ sed -n 130,160p src/app/admin/approvals/ApprovalsClient.tsx  ← 告警条只读最近一条审计的 weakened
$ grep -n "APPROVAL_ACTION_KEYS\|覆盖清单" test/approvalWiring.test.ts scripts/e2e-approval-wiring-http.ts   ← T12 的覆盖清单守卫
```

## 4. 完成判据(= PRD §4「放松管控」几条 + 「一次保存同时含收紧与放松」「资金闸登记表每项有方向」)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的配置数据。
- 回报给出新旧 `# tests` 总数(基线 6829)并解释差值。
- 行为用例**走真实路由**(HTTP,`betting_test` 自建租户 / 操作员 / 审批人会话,用完删净;先例 `scripts/e2e-approval-wiring-http.ts` · `scripts/e2e-control-weakening-http.ts`(T13a))。

### 行为
1. **放松管控(闸开)**:调高自动放行额度 · 关一条风控规则 · 审批人数调低 · 调高单笔调额上限 · 调低新地址冷静期,各转审批:**提交后旧值仍在(读库)、审批单存在**;批准后新值生效;**批准前**被转审批的那几条路径有任一被别人改过 → 整单作废、文案点名哪一项;改的是无关路径 → 不作废。
2. **一次保存同时含收紧与放松(闸开)**:收紧的部分立即生效(读库确认),放松的部分转审批;响应里 `applied` 与 `pendingApproval` 各自准确;**审计**里收紧那条与「转审批」那条各在。
3. **一租户一张在途**:已有在途放松单时再次保存含放松项 → 整次保存被拒、一格没写、文案说出在等谁批;只含收紧的保存照常生效。
4. **闸关时**:直接生效,审计标 `weakened`(T13a 已做,回归不破)。
5. **锁死出口(Q8 = A)**:存量超配(某一类所需人数 > 在职审批人 − 1)时,单人把这一类调低到凑得齐的数 → 直接生效、留痕、告警条常驻、通知审批人;只剩一名审批人时单人可把该类关掉;凑得齐时关总开关仍要审批;所有类都凑不齐时可单人关总开关。
6. **只收紧的保存**直接生效,不产生审批单。
7. **执行副作用**:走审批批准的「调高 `gameLimits`」后缓存已失效、下一注读到新值(或用等价可观测断言);风控评分阈值经审批变化后物化风控档已过期重算 —— 与直接保存同一个函数,接线守卫钉两处调用点。
8. **告警条**:近 7 天有放松保存(含直接生效的与经审批生效的)→ 条里列出是谁 / 放松了哪几项;下一次正常保存不会把它盖掉;7 天外的不显示。
9. **T12 覆盖清单**:新动作三态在 `e2e-approval-wiring-http` 里各有断言;覆盖清单单测绿。
10. **隔离与资金**:`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts` 绿;不动记账;审批执行用租户作用域;权限不变(保存仍 `settings.manage`)。

### 实机(后台页,要看的:审批页 + 六个表单页里改动过的;在你自己的实例上用 `betting_test` 数据)
- **审批页**(`/admin/approvals`):新动作的摘要渲染、告警条(有 / 无两态)、原有表格的列宽不被带歪;**1350 与 1920 两种宽度**各记一份:各列实测宽度、`scroll.x` 数值、行高是否逐行一致(admin-design 判据数字)。
- **表单页**(至少 `LimitsForm` · `WithdrawalRulesForm` · `RiskRulesForm` 三个,其余同 helper 的抽查一个):闸开着时保存含放松项 → 页面上「已生效 / 已提交审批」的文案、保存后表单回读旧值;被拒(已有在途单)的文案;两种宽度下无溢出;控制台零报错(属性类水合告警只有 `next dev` 才打印,在 `next dev` 上看,见 `docs/operations.md`「后台页面的实机验收」末尾勘误表)。截图或 DOM 证据路径写进回报 ②。

### 证伪(≥ 12 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 保存拆分不再还原放松项(放松直接写库)· F2 放松项还原成 `null` 而不是删键 · F3 判定改用被截断的 `changes` 清单 · F4 有在途单时仍放行含放松项的保存(去掉一租户一张的拒绝)· F5 冲突时先写了收紧部分才拒绝(半成功)· F6 批准执行不做逐路径比对 · F7 比对只比第一条路径 · F8 执行器不调共用副作用函数(缓存不失效)· F9 锁死出口放宽到「凑得齐也能单人调低」· F10 锁死出口不认「凑得齐的数为 0 可关该类」· F11 总开关在「所有类都凑不齐」时也强制审批(或反过来在凑得齐时放行)· F12 告警条只读最近一条 · F13 新动作从 T12 覆盖清单里删掉 → 单测红 · F14 前端 helper 不显示「已提交审批」→ 相应断言红(若有源码 / DOM 断言)。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴ · ②⁶):尤其 F6 / F7 / F8,注意执行前的预检可能先挡住,必要时像 T11 的 F6 那样给 E2E 加开关蒙住更早的判据再证。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新 / 改动的 E2E 与既有 `e2e-approvals` · `e2e-approval-wiring-http` · `e2e-control-weakening-http` 在 `betting_test` 上跑一遍末行 `EXIT=0`(起 `next dev` 用自己的端口,用完杀掉并删自己的 `.next`)。

## 5. 文件触碰面

- 写:见第 3 节交付物 · 六个表单页 + 审批页 + 共用展示 helper · `test/` 下新守卫与因形状改锚的既有守卫(`approvalWiring` · `approvalSpec` · `configAudit` 等,只改锚、意图不变,回报 ② 逐条列出)· `scripts/e2e-approval-wiring-http.ts` · 新 E2E 脚本 + 聚合器 / 库址档位 / 清理登记(`scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts`)· `docs/flows.md` · `docs/product-architecture.md`(仅统一审批闸那一处)· `docs/features.gen.py` + `docs/features.xlsx` · `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t13b/`
- **不碰**:`src/lib/lottery*.ts` · `src/app/api/admin/lottery/` · `src/lib/custody.ts` · `src/app/api/admin/custody/` · `src/app/api/admin/operators/` · `src/app/api/admin/roles/` · `src/lib/approvals.ts` 的审批语义(只读)· `prisma/` · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `.env.example` · `fly.toml`。**T19 在并行改 `src/lib/lottery.ts` · `src/lib/bonus.ts` · `src/lib/withdrawals.ts` · `src/lib/pendingRounds.ts` 与三个后台页面(`lottery-draws` · `withdrawals` 的标记失败弹窗 · `promo-rules/BonusGrants.tsx`),你不要碰这些文件。**

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(资金 / 配置):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`(含「`Tenant.config` 只有一个写入口」:读也必须在锁内)· `.claude/rules/change-discipline.md` 里关于「配置 = 手写正确 / 守卫与被验对象同源 / 至少一处不等于每一处 / 走到那一行」的几条。
- 业务拒绝用 `DomainError` 子类(`ApprovalError` 已是),不抛裸 `Error`(有基线棘轮锁);运营可见文案 / 审计文案不写 markdown。
- **后台页动手前读 `.claude/rules/admin-design.md`**:每列 `width` 走档位常量、`scroll.x` = 列宽之和、成功 toast 讲结果失败透出原因、点不动的按钮悬停说明原因、表单回填走 `useIsomorphicLayoutEffect`(`LimitsForm` 是「首屏直出 + `initialValues`」的另一种正确写法,别去统一它)、`Form.useForm` 回填时机见规则文件。
- **共享库**:`betting_test` 是共用的,造的租户 / 操作员 / 审批单用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口(本战役已用过 3102–3105、3213–3215,建议 3106 起),`PLATFORM_ADMIN_HOST=` 置空。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容措辞让它绿;先判红得对不对。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。**特别提醒(T13a 教训)**:任务单里写了「发现 X 就停下来报」的地方,就停下来报,别自己做一个大的替代方案 —— T13a 那次结果无损,但程序上该先问。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 7 条要审批页 + 表单页实机证据,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与新 E2E(含逐路径比对、副作用),逐份 `tail` 证伪留档核点名。
- 批 1 关卡验收(G1)会把本单纳入资金类回看范围。
