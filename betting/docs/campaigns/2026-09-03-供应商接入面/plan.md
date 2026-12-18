# 战役 · 游戏供应商接入面

> 指挥官会话的活文档。战役期内持续更新,状态以本文台账为准。
> 吸收自 `docs/campaigns/draft-2026-09-03-供应商接入面.md`(已删,不留两份)。
> 核心材料:PRD `docs/prd/2026-09-03-provider-integration-console.md`(**v2 已获 PO 批准 2026-09-03**)·
> 盘点 `docs/inventory/audit-2026-09-03-三方游戏.md`

## 0. 战役令(定稿)

**战役名**:游戏供应商接入面

**目标**:三家游戏供应商(Pragmatic Play / cryptogame / EliteHubz)的接入凭据从环境变量搬进平台后台,
每家配一个连接开关与一个测试连接;关闭时不卡住在飞的钱、不断掉财务对账。
**怎么算达成**:PRD §4 的 14 条验收逐条勾完,收口走关卡验收会话。

**范围档位**:**大档**(PO 2026-09-03 拍板)= PRD 全部 + 盘点三条紧邻项:
`#2` 演示通道摆到真玩家面前(EliteHubz 试玩闸并进 PP 那套 + 玩家端标识 + 后台可见)·
`#4` 三方拨测接进服务状况页(EliteHubz 补拨测)· `#5` 拒收动词统一记录点(现在只有 `console.log`)。

**2026-09-04 PO 追加**:**「以后新增的游戏厂商也需要统一配置和维护」**(取大档)。
已折进 PRD **v3** §3.7 与新增的 task-13 / task-14。三种读法只做第二种,详见裁决 **D-06**。

**明确不做**(草稿 §4 照抄,PO 未改):租户级供应商开关 · 动 PP 演示厅那两道闸的语义 ·
孤儿扣款自愈开关进后台 · 三方注单保留期进后台 · 密钥轮换界面 · 供应商级费率分成 ·
收编平台级运维告警通道的配置面(**但新表形状不许把它挡在外面**)。

**优先级 / 时机**:PO 拍板 **等出款/归集那条线合入 master 后再派第一张单**;plan 先出。
理由见下方「派单前置条件」。

**验收方式**:每个功能点做完由执行会话自验(含浏览器实机),战役收口另开干净会话走
`docs/review-protocol.md` 的关卡验收(只读,出 `docs/reviews/REVIEW-*.md`)。**本文各任务的
「完成判据」就是验收会话的考纲** —— 拆解者出考纲、执行者答卷、第三方判卷。

## 1. 派单前置条件

### ✅ 条件一:出款/归集那条线已合入(**2026-09-03 22:10 核实通过**)

那条线落在提交 `6b2194d`(56 文件,+1919/−387),含 `prisma/schema.prisma` ·
`src/lib/deploymentConfig.ts` · `src/lib/payoutRetrySpec.ts` · `src/lib/withdrawals.ts`。
指挥官自己跑的核实(不信转述):

```
git fetch && git status --porcelain prisma/schema.prisma   # 空 → 通过
git status --porcelain src/lib/                            # 空 → 通过
git show --stat --format='' 6b2194d | grep -E "payoutRetrySpec|schema.prisma|deploymentConfig"
```

⚠️ **附带事实,PO 需知**:`6b2194d` **尚未推远端**(`git rev-list --left-right --count HEAD...origin/master` = `1 0`)。
本战役不碰它,但发布说明(task-12)的 `--from` 基线要按目标机器实际在跑的提交算,不是按本地 HEAD。

### ⚠️ 条件二:第三条在途的线(**开工时未算到,现登记为常驻约束**)

工作树里还有一条**玩家端搜索 / 游戏厅**的线在途未提交(`git status --porcelain src/ test/`):

```
 M src/app/globals.css
 M src/components/aurora/TopBar.tsx
 M src/components/games/HallBrowser.tsx
 M src/components/ui/icons.tsx
 M test/gameHall.test.ts
 M test/playerNav.test.ts
 M tsconfig.json          （另有 .claude/rules/frontend-aurora.md 等文档在途）
```

**判定结果:不撞,可以开工。** 取证:
`grep -rln "maskLabelOf\|visibleToPlayer\|MASKED_DISABLE_REASON" src/` → 命中
`LobbySections.tsx` · `gameStateSpec.ts` · `providerGames.ts` · `gameBrowse.ts`,**四个都不在途**;
`grep -n "mask\|disable" src/components/games/HallBrowser.tsx` → **零命中**(它不消费五态)。

**但它给全部 12 张单加了一条硬约束,已写进每张单的第 6 节**:
上列七个文件 + `.claude/rules/frontend-aurora.md` **一律不碰**。
两处要特别当心:task-07 若需要新图标(`icons.tsx` 在途)必须先报 PO;
task-04 若改了 `/api/games/browse` 的响应形状必须点名(`HallBrowser` 在调它)。

## 2. 任务拆解台账

> 状态:`未派` / `已派` / `进行中` / `待验` / `完成` / `移交` / `砍掉`
> 「可并行」按**文件触碰面不相交**判,不按依赖判。

| # | 任务 | 交付物 | 文件触碰面 | 依赖 | 状态 |
|---|---|---|---|---|---|
| T01 | 数据模型 + 纯层判定与出站分类表 | `prisma/schema.prisma` 新增 `ProviderIntegration`;新建 `src/lib/providerIntegrationSpec.ts`(无 IO、无 `server-only`);`test/providerIntegrationSpec.test.ts` | `prisma/schema.prisma` · `src/lib/providerIntegrationSpec.ts`(新)· `test/`(新) | 前置条件 ✅ | **完成 · 指挥官已核(2026-09-04)**;交付物:`prisma/schema.prisma` +27 行 · `src/lib/providerIntegrationSpec.ts` · `test/providerIntegrationSpec.test.ts`(23 条)· 顺带 `src/lib/reporting.ts` 把新表加进不上报中心的排除集(合理,见 §7)。**已提交 `b5d7936`(2026-09-04,与 T02 同一提交)** |
| T02 | 唯一写入口 + 取值层(锁内读改写 · TTL 缓存 · fail-closed · 首次自愈导入) | 新建 `src/lib/providerIntegration.ts` | `src/lib/providerIntegration.ts`(新) | T01 ✅ | **完成 · 指挥官已核(2026-09-04)**;交付物:`src/lib/providerIntegration.ts` · `test/providerIntegration.test.ts`(25 条)· 顺带登记 `PROVIDER_FORCE_OFF`(`deploymentConfig.ts:198`,T12 已划掉)。**已提交 `b5d7936`(2026-09-04,与 T01 同一提交,PO 授权指挥官代提)** |
| T03 | 三家取值换源 + **杀两个凭据兜底** + **修演示厅总闸(裁决 D-01)** | 改 `src/integrations/pragmaticPlay.ts` · `pp/signing.ts` · `cryptogame/signing.ts` · `elitehubz/client.ts` · `src/lib/ppDemoSpec.ts` | `src/integrations/**` · `src/lib/ppDemoSpec.ts` · `src/lib/deploymentMode.ts`(只读) | T02 ✅ | **完成 · 指挥官已核(2026-09-04)**;交付物:5 个适配器/纯层文件换源 · `test/providerSourceSwap.test.ts`(41 条)· 16 个异步入口 `ensure` 守卫 · 库级三态证伪;**已提交 `f2f5f00`**(该提交说明写了整波,实际只含 T03,见 §7 勘误)|
| T04 | 开关接进两处判定(开局闸 + 玩家口径目录 SQL)+ 关闭语义 + 目录缓存失效 | 改 `src/lib/games.ts` · `src/lib/providerGames.ts` | `src/lib/games.ts` · `src/lib/providerGames.ts` | T02 ✅ | **完成 · 指挥官已核(2026-09-04)**;交付物:`games.ts`(开局闸 + 玩家目录整家过滤/遮罩合成)· `providerIntegrationSpec.ts`(`withProviderGate` 读侧合成)· `test/providerGate.test.ts`(13 条)· 实机昼夜;**落点偏离已裁(D-08)**;**已提交 `6d5f6a1`** |
| T05 | 调度器按出站分类表分流(玩法侧停 / 结清侧继续) | 改 `src/lib/scheduler.ts` | `src/lib/scheduler.ts` | T01 · T02 ✅ | **完成 · 指挥官已核(2026-09-04)**;交付物:`scheduler.ts`(6 job 接线 · 中性 skipped · 开启补跑 · 启动预热)· `cronSpec.ts` · `test/schedulerOutbound.test.ts` · `e2e-scheduler-split` ⑤ 段;**已提交 `6d5f6a1`** |
| T06 | 平台后台页 + 四个接口 + **权限键与租户排除表** + 菜单图标 | 新建 `src/app/platform/providers/` · `src/app/api/platform/providers/`;改 `src/lib/permissions.ts` · `AdminShell` 的 `ICONS` | `src/app/platform/providers/**` · `src/app/api/platform/providers/**` · `src/lib/permissions.ts` · `src/components/admin/AdminShell.tsx` | T02 ✅ | **完成 · 指挥官已核(2026-09-04)**;交付物:`app/platform/providers/**` · `api/platform/providers/**`(GET/PUT/toggle/test)· `providerConsole(.Spec).ts` · `PLATFORM_ONLY_PERMISSIONS`(D-02)· 图标/菜单 · 两侧游戏库标记 · `test/providerConsole.test.ts`(25 条)· HTTP 六项 + 浏览器四态;**已提交 `6d5f6a1`** |
| T07 | **【大档】演示通道信号**(盘点 #2):EliteHubz 试玩闸并进 `ppDemoSpec` 那套 + 玩家启动页试玩角标 + 服务状况页一行 | 改 `src/lib/ppDemoSpec.ts` · `src/integrations/elitehubz/client.ts` · `src/app/games/launch/[code]/page.tsx` · `src/lib/serviceHealth.ts` | 同左 | **T03** ✅ | **主体已核(2026-09-04):判定并轨 · `/start` 接判定 · 玩家页「试玩」胶囊(昼夜/桌面/移动实机)· 服务状况通道行 · 8 守卫 8 证伪 · 90/90;D-16 开关已落 EH 卡(GET/PUT `providers/demo`、审计、只挂 EH 卡,守卫⑤⑥证伪)。**完成 · 已核 · 已提交 `6d90c25`**(16 文件,含 docs:sync)。⚠️ 验收考纲追加:开关「开」方向的确认弹窗未被鼠标实点(面板隐藏),走接口验的 —— 关卡验收补点一次 |
| T08 | **【大档】三方拨测接进服务状况页**(盘点 #4):EliteHubz 加 `elitehubz-status-probe`,三家拨测状态平台/租户都看得到 | 改 `src/lib/serviceHealth.ts` · `src/lib/scheduler.ts` · `src/lib/cronDegraded.ts` | 同左 | **T05** ✅ · **T07** ✅ | **完成 · 已核 · 已提交 `d590ff0`**(三家拨测卡进平台+租户两侧 · EH 新增 60s 拨测 · 五档标签 · 关闭时中性档三态各一断言 · 八轮证伪 · 2725/2725 · 两侧实机);**顺带修掉一个生产缺陷,见 §7**。派前按 L-05 复核了取证:`scheduler.ts:321` `cryptogame-status-probe` 在、`serviceHealth.ts` 无 provider 行(`grep -c provider` 0 → 现有 T07 的 EH 通道行 1 处)、`cronDegraded.ts` 有 `DEGRADED_OF` 表 |
| T09 | **【大档】拒收动词统一记录点**(盘点 #5):新建 `recordUnsupported()`,三家路由接线,服务状况页黄灯 + `opsAlert` | 新建 `src/lib/providerUnsupported.ts`;改三家 wallet 路由 · `src/lib/serviceHealth.ts` | 同左 | **T08** ✅ | **完成 · 已核 · 已提交 `f2dfa1e`**(4 个拒收落点全接线 · 含 EH 领域层 Type 闸 · 平台+租户两侧一行 · 计数 0 常绿 24h 窗口 · 15 轮证伪 · 2764/2764 · 实机三态)|
| T10 | E2E:三个脚本改成写库那一行 + 新增关闭语义与自愈导入用例 | 改 `scripts/e2e-cryptogame.ts` · `e2e-cryptogame-settlement.ts` · `e2e-nonce-replay.ts`;新建关闭语义 E2E;`regressionCoverage` 登记 | `scripts/**` · `test/regressionCoverage.test.ts` | T02–T05 ✅ | **完成 · 已核 · 已提交 `45734a8`**(三脚本零凭据 env · 两新 E2E 16 组 · 聚合器两向绿 · 探针 10 个预热 · typecheck 绿;`regressionCoverage.test.ts` 未动即绿)|
| T11 | 守卫批(**每条写完当场证伪**) | `test/` 若干 | `test/**` | T03–T09 ✅ | **完成 · 已核 · 已提交 `ab7f18b`**(14 条里 13 条已覆盖→逐条亲手拆验红、不重写;新写 2 文件 39+8 条;**G14 全表 33 条形状契约,无第二处 L-07**;D-19 软点当场补)|
| T13 | **【PO 追加】把真分发点收进登记表** —— `launch.ts` 的 `switch` · 三个 code 前缀函数 · 目录同步函数 | 改 `src/integrations/launch.ts` · `src/lib/providerGames.ts` · `src/lib/providerCapabilities.ts` · `src/integrations/elitehubz/catalog.ts` | 同左 | **T04** ✅ | **核心交付已核(2026-09-04):证伪 ① 指挥官重跑四表各红 · 62/62 · launch.ts 零 switch;三问已裁 D-13/14/15 并已落地(调度接线守卫 · betResultSchemas 补 eh: · seed 走单一构造点)。**完成 · 已提交 `35bed3a`** |
| T14 | **【PO 追加】守卫扫描面泛化 + 《接一家新供应商要动哪几处》清单** | 改 `test/betLimits.test.ts` · `test/gameState.test.ts` · `test/upstreamCatalogSync.test.ts` + 新总守卫;`docs/integrations.md` 新小节 | 同左 | **T11** ✅ | **完成 · 已核 · 已提交 `fd1e4d2`**;7 道按厂商写死的守卫改动态枚举(含盘点 #15 点名的 `betLimits` —— EliteHubz 此前从未被它覆盖)· 16 条会红的接入清单 · 总守卫 8 条;**指挥官独立复跑核心证伪:加假第四家常量 → 全量 25 红,恢复零残留** |
| T12 | 连带项与文档 | `src/lib/deploymentConfig.ts` · `.env.example` · `docs/handover-deployment.md` · `product-architecture.md` · `data-model.md` · `flows.md` · `integrations.md` · `features.gen.py` · `CHANGELOG.md` · `roadmap.md` | 同左 | T01–T11 ✅ | **完成 · 已核 · 已提交 `424c265`** |

### 并行度(文件触碰面不相交的才可同时派)

| 波次 | 可同时派 | 说明 |
|---|---|---|
| 波 1 | **T01 单独** | 它动 schema,动完要 `generate` + 两库 `db push`,不与任何任务并行 |
| 波 2 | **T02 单独** | 后面四张单全依赖它的签名 |
| 波 3 | **T03 · T04 · T05 · T06 四张可并行** | 触碰面两两不相交(integrations / games+providerGames / scheduler / app+permissions) |
| 波 4 | **T07 → T08 → T09 必须串行** | 三张单都要动 `serviceHealth.ts`;T07 还与 T03 撞 `ppDemoSpec` |
| 波 5 | **T10 · T11 可并行** | scripts 与 test 不相交 |
| 波 3.5 | **T13 单独**(T04 之后) | 撞 `providerGames.ts`,必须等 T04 合完 |
| 波 5.5 | **T14 单独**(T11 之后) | 撞 `test/`,必须等 T11 合完 |
| 波 6 | **T12 单独**(T14 之后) | 文档收口;撞 `integrations.md` 与出款线的 `deploymentConfig.ts` |

## 3. 裁决台账

| # | 问题 | 结论 | 理由(附取证命令) | 落地位置 | 谁执行 |
|---|---|---|---|---|---|
| **D-01** | 凭据搬进后台后,PP 演示厅的「已接真供应商就禁止演示厅」这道总闸还成不成立? | **不成立,会静默变成 fail-open。T03 必须同批修掉,并配守卫。** | `ppDemoServerGate` 的第二条判据写的是 `if (env.PP_API_URL) return 'realProvider'` —— 它**认的是 env 里那个凭据键**。凭据搬进后台之后 `PP_API_URL` 恒为空,这道闸永远认为「没接真供应商」→ 演示厅在**已接真 PP 的服务器上仍然可开**,而演示厅是自签自结、往真账本记账的。PRD §3.2 写「模拟器能不能用只由演示厅那两道闸决定」,而那两道闸里有一道正是靠这个 env 站着的,PRD 没发现。<br>取证:`sed -n '49,64p' src/lib/ppDemoSpec.ts`(看 `realProvider` 那一行)· `grep -rn "PP_API_URL" src/` | `src/lib/ppDemoSpec.ts`:判据改成读**后台配置里 PP 的接口地址已配齐**(经 T02 的取值层,不读 env);`test/` 加一条守卫:该函数体内不许再出现 `PP_API_URL` | T03 执行会话 |
| **D-02** | 新增的平台专属权限键会不会被租户超管自动拿到? | **会。T06 必须同批把 `TENANT_SCOPE_PERMISSIONS` 改成集合排除,并配守卫。** | `src/lib/permissions.ts:227` 是 `ALL_PERMISSION_KEYS.filter((k) => k !== 'tenants.manage')` —— **硬编码只排除一个键**。而租户超管自动拥有全部租户作用域权限。新增 `providers.manage` 而不改这一行,后果是**每个租户超管自动获得配置三家供应商密钥的权限**,不报错、界面上直接多一个菜单。<br>取证:`sed -n '225,250p' src/lib/permissions.ts` | `src/lib/permissions.ts`:`PLATFORM_ONLY_PERMISSIONS` 常量(含 `tenants.manage` + `providers.manage`),`TENANT_SCOPE_PERMISSIONS` 从它派生;`test/permissions.test.ts` 加两条:平台专属集合 ≥2 且新键在内 · 租户可授予集合里查不到新键 | T06 执行会话 |
| **D-03** | 权限键叫什么(草稿 §8-C 未定,决定 #4 只定了「新增」)? | **`providers.manage`,标签「管理游戏供应商接入(平台)」,group「平台」。** | 全表都是 `<名词>.<动词>`;`games.manage` 已被**租户上架**占用,不能复用;`providers` 与既有的 `providerCapabilities.ts` / `providerGames.ts` / `provider-settlement` 同源,运营看菜单能对上。<br>取证:`grep -nE "key: '" src/lib/permissions.ts` | `src/lib/permissions.ts` 的 `PERMISSIONS` 与 `PLATFORM_MENUS` | T06 执行会话 |
| **D-04** | 老虎机那家的「测试连接」调什么接口(草稿 §8-B)? | **只验「通不通 + 必填齐不齐」,不验签;按钮上写明。**(PO 2026-09-03 拍板) | PP 的适配器只调过 `/game/start`,没有只读探针(`grep -n "fetch(" src/integrations/pragmaticPlay.ts` → 只有 `${apiBase()}/game/start`);且它当前接的是我方内置模拟器、**没有真对手方**。做一个假装验了签的按钮比没有按钮更糟。 | T06 的 `POST test` 接口按 provider 分支:PP 走「HTTP 可达性 + 必填项齐全」,另两家走真只读接口(EH `/api/sm/services/games` 拉一页、cg 状态页)。卡片上标明 PP 这一档不验签 | T06 执行会话 |
| **D-05** | `DEV_FALLBACK_SECRET`(源码公开的开发兜底密钥)算不算决定 #11 说的「凭据兜底」? | **算,一起杀。本地与 E2E 改成写库那一行。**(PO 2026-09-03 拍板) | `src/integrations/pp/signing.ts:22` 的 `DEV_FALLBACK_SECRET = 'mock-pp-secret-key'` 是提交进源码的公开值,`secretKey()` 在非生产环境取不到 env 时返回它。决定 #13 本来就要把三个 E2E 改成写 `ProviderIntegration` 行,改完这个兜底没有消费方了。留着的代价是「凭据不许兜底」那条守卫要带一个例外,而带例外的守卫下一个人看不懂。<br>取证:`sed -n '18,38p' src/integrations/pp/signing.ts` | T03 删常量与回落分支(`secretKey()` 一律 fail-closed);T10 三个 E2E 改成写库;T11 守卫「凭据取值零 `||` 兜底、零源码字面密钥」**无例外** | T03 + T10 |

| **D-06** | PO 2026-09-04 追加「以后新增的游戏厂商也需要统一配置和维护」,这条该怎么落? | **拆三种读法,只做第二种;第三种明确挡回去。已折进 PRD v3。** | 逐处核过全仓 21 个按厂商分支的落点(`grep -rln "CRYPTOGAME_PROVIDER\|ELITEHUBZ_PROVIDER\|PP_PROVIDER" src/ test/ scripts/`),按用法分四类:<br>**A 真分发点(收)**:`launch.ts:20-27` 的 `switch (game.provider)` 是**全仓唯一的真分发**;`providerGames.ts` 的 `ppCode/cgCode/ehCode` 与 `PROVIDER_CAPS.codePrefix` 是**第二份**同样的知识;三个目录同步函数。<br>**B 单厂商专有能力(不收)**:`cryptogameSettlement.ts` / `cryptogameRecon.ts` / `cryptogameOrders.ts` / `scripts/cg-*.ts` —— 常量用法**全是 `where: { provider: … }` 数据过滤条件,不是分支**(`grep -n "CRYPTOGAME_PROVIDER" src/lib/cryptogame*.ts` 逐行核过)。商业结算/注单拉取/孤儿自愈是 cg 独有能力,泛化会造出对另外两家永远空转的代码。<br>**C 适配器自我标识(无可收)** · **D 已经收了**:`providerCapabilities.test.ts:43` 那条动态守卫**就是要照抄的形状**。<br>**读法三(后台自助新增供应商)挡回去**:每家都要写签名适配器/钱包回调路由/目录与分类映射,没有代码接不了一家;后台放按钮 = 假配置面。 | PRD v3 §2 目标 7 · §2 非目标两条 · §3.7;新增 task-13 / task-14;task-01(已派,已补追加块)· task-08 · task-09 各加一条动态枚举判据 | T13 · T14;task-01 的追加由 PO 转给已在跑的那个执行会话 |
| **D-07** | task-02 报「派单写『三家取值全是同步的所以换源安全』只对了一半」—— 是不是真的? | **是。同步取值读进程内快照,进程刚起时为空即 fail-closed;每个异步入口须先 `await ensureProviderIntegration(p)`。已写进 T03(逐入口守卫)· T05(调度器启动预热)· T04(用 async `providerEnabled`)。** | `sed -n '297,309p' src/lib/providerIntegration.ts`:`peek()` 为 null → 返回 `''` / `false`;`test/providerIntegration.test.ts`「同步取值:进程刚起(无快照)= fail-closed 且触发后台加载」钉住。不修的形态:**重启后第一笔回调被拒一次、之后全对** —— 最难查的一类。 | task-03 §1.5 + 判据 · task-05 §2 · task-04 §2 | T03 / T04 / T05 执行会话 |
| **D-08** | task-04 没把闸放进派单指定的 `listProviderGames` 玩家口径 SQL,改放 `publishedGameMeta` + `isGameAvailable`,算不算偏离? | **接受,且这才是对的落点。派单写错了。** | `grep -rn "listProviderGames(" src/`:那条默认支路(`includeHidden` 为假)**还被 `catalogCodes()`(租户上架回填)与 `pragmaticPlay.ts:78` 用着**;闸放那里,未启用供应商的游戏会从回填里消失、租户后台整家不见 —— 与 PRD §3.5「后台仍看得见并标未启用」正相反。玩家真正的两个出口是 `publishedGameMeta`(可见)与 `isGameAvailable`(可玩),闸落在那里等价且不伤后台。守卫两个方向各钉(玩家出口必须过闸 / `providerGames.ts` 与租户后台不许过闸)。 | `games.ts:333` · `providerIntegrationSpec.ts` 的 `withProviderGate` · `test/providerGate.test.ts` | 已落地,无需再动 |
| **D-09** | task-05:开关开启时拨测会与目录同步一起被补跑一次,接受吗? | **接受,无害。** 补跑是按「玩法侧且上一轮因供应商关闭被跳过」查表触发,拨测多跑一次只是一次免签名 GET。要区分得给出站表加一维,那是为一次无害请求改一张承重的表。 | — | 不动 |
| **D-10** | task-05 改了 `cronSpec.ts`、task-06 改了 `adminSession.ts` / `components/admin/index.tsx` / 两侧游戏库页,都在派单触碰面之外,接受吗? | **接受。** `cronSpec` 必须有「中性档」否则只能借黄灯;`adminSession.ts:111` 是 D-02 那个硬编码的**第二处**(派单只点了 `permissions.ts`,漏了它);游戏库标记是 PRD §3.5 明写的。三处都是执行会话数同类数出来的,且**互不相交、全量 2670/2670**。 | 已在树里 | — |
| **D-11** | task-03 提出:D-01 让「后台配了 PP 接口地址 = 已接真供应商 = 禁演示厅」,而 task-04 的开局闸要求 PP 必填齐才在大厅可见 → **演示厅从此只能直接输地址进,大厅里看不到**。要不要给例外? | **待 PO 定;指挥官推荐 A(接受)。** 理由:盘点 #9 已经指出真玩家大厅里不该有一个「真实调用下注/结算的模拟器」,PO 当时未决;现在两道闸叠加**恰好**把它挤出了玩家大厅,只剩内部直链 —— 这是往正确方向走的副作用,不是缺陷。选 B(给演示厅例外)等于在开局闸上开一个只为模拟器存在的口子,与「模拟器只由演示厅两闸决定」的解耦相反。 | **PO 2026-09-04 选 A**;PRD §2 非目标已补一句 | 已落地 |
| **D-12** | 波 4 起的执行会话由谁开?(PO 2026-09-04 问「能不能不用我手动开」) | **PO 选 A:指挥官直接起后台子会话,同一工作树、并行、只喂 task 文件。协议「PO 是必经节点」松一格:执行中的问题先到指挥官再到 PO。** | 三个选项给过 PO(A 子会话 / B 一键卡片·独立工作树需合并 / C 手动)。保住的:独立性(零上下文、只读派单)、决策权(子会话被要求一碰到「需要 PO 定」就停下写成选择题,指挥官原话转 PO,不代选)、提交纪律(子会话不提交,指挥官统一提)。让出的:PO 不再实时看到执行过程,只看结果与问题。 | 三张子会话的开工提示词均含第 5 条「停下来写选择题」;plan 本行 | 指挥官 |
| **D-13** | T13 问:目录同步「调用方按表遍历」怎么落 —— 唯一调用方是 `scheduler.ts` 两条节奏不同的任务(cg 10 分钟、EH 每日),PP 根本没有调度且 `syncPragmaticCatalog` 全仓零调用 | **A 保持现状,不并成循环。** 「按表遍历」的目的是漏登记会叫,登记表 + 键集守卫已做到;并成一条循环 = 改节奏 = 改行为,违背收口不改行为。补一条守卫:登记了 `syncCatalog` 且有调度任务的家,两边必须一致;PP 的死函数**本单不删**,事实写进 CHANGELOG 与 T14 的接入清单 | 指挥官核:T13 证伪 ① 重跑四表各红一条,恢复后 62/62 绿;`grep -rn syncPragmaticCatalog src/` 由 T13 报零调用方 | T13 |
| **D-14** | T13 问:`src/lib/betResultSchemas.ts:65,77` 读前缀判「三方游戏」却**漏了 `eh:`**(EH 注单在促销补漏里会被当彩票形状校验、计进 legacy 计数;不动钱)—— 本单顺手改还是进任务池? | **A 改,读 `PROVIDER_CAPS` 前缀。** 是行为变化(变对),所以要求:列全消费方 · 补单测「三家前缀都认成三方」· 证伪一次 | 与 PRD v3 目标 7「接第四家配置面零改动」同一条线:这个分类器不认识第四家 | T13 |
| **D-15** | T13 问:`prisma/seed.ts:128-132` 写死 `pp:` 与 `'pragmatic'`(当初为躲 server-only;纯表现在零 import) | **A 改成 `providerGameCode(PP_PROVIDER, …)`**,改完确认 seed 仍能加载;只在 `betting_test` 跑 | 前缀事实源只许一处 | T13 |
| **D-16** | T07 问:EliteHubz 试玩的「后台开关」放哪?判定层已收 `adminOn`、IO 层读 `ehDemo.adminOn`,但**没有任何后台页面能改它** | **A:长在平台后台「游戏供应商接入」页 EliteHubz 那张卡上**(task-06 的页面,已合入 `6d5f6a1`,此刻无人在动)。并且**T07 在写入口落地前不许提交** —— 读方在、写方不在正是 CLAUDE.md 禁止合入的假配置面(「配置入口与执行代码同批交付,少任何一半都不许合入」)。B(复用 PP 演示厅那个键)会让关 PP 顺手把 EH 切回真钱;C(不要开关)失去出事时不登服务器切回真钱那一层,而那正是派单要求并进 PP 那套形状的理由。 | 指挥官核:`grep -rn "ehDemo.adminOn\|EH_DEMO_SWITCH_KEY" src/app/` → **0**(零写方);其余交付已核(`ELITEHUBZ_DEMO` 只剩纯层一处读、90/90、typecheck 绿) | T07 子会话续做:卡片开关 + 接口 + 守卫⑤「读方有写方」⑥「只挂 EH 卡」+ 实机切换前后 | T07 |
| **D-17** | T08 派单预埋之问:cryptogame 拨测连败一个月(4495 次,自 2026-07-31)是「环境本就停了」还是「应该在跑」? | **PO 2026-09-04 答:应该在跑。** → 那一行是**真故障信号**,照常接进服务状况页、该黄该红不降级;中性「未拨测」档只给「运营主动关闭 / 未配置 / 总闸切断」三种情形;说明列带「连败自 07-31 · 累计 N 次」 | 盘点 #4 的原始取证(`SystemState cryptogame:health` downSince 2026-07-31);PO 口述事实 | T08 |
| **D-18** | T09 问:① 服务状况页那一行的说明正文里,供应商用键名还是展示名?② 告警响度 warn/6h 还是 critical/1h? | **两条都取 A(它已按推荐交付)**:① **维持键名**(`src/lib` 不许引厂商展示名注册表;为一行正文造一套接口层字符串替换,是多一处会漂的东西;task-08 贴的是**标题**,与正文不同层)· ② **维持 warn + 6h 节流 + 24h 黄灯窗口**:这些动词虽在真金路径上,但**全部已被拒、一分钱没动**,升 critical 只会让通道更吵,而「吵到没人看」正是本战役一直在防的 | 与 task-08 的 EH 通道行同尺度(24h);`.claude/rules/change-discipline.md`「正常的不许黄」 | 已随 `f2dfa1e` 落地 |
| **D-19** | T11 问:`SgpayPollSummary` 的 `[k: string]: number` 索引签名让降级判据写错字段名时 tsc 也不红(全表 33 条里唯一一处软点),要不要去掉? | **B 现在做 + A 转出去**:① T11 当场补一条**源码级断言**(三键必须显式声明,逐键不合并,test-only 零撞车);② 根治(删索引签名)归**法币充值那条线** —— 那个文件此刻被另一会话改着,不去撞。理由:本轮主题就是「不留已知软点」,而 C(接受现状)会让这条判据将来被改坏时**与 L-07 一模一样地静默** | 指挥官独立证伪:删 `backlog` 显式声明留索引签名 → 守卫 `not ok 37`,而**同一破坏下 `typecheck EXIT=0`**(tsc 确实不响,洞属实) | T11(B,已随 `ab7f18b` 落地)· 法币线(A,见 W-8) |

| **D-20** | `e2e-elitehubz` 的场景⑤ 跑出盘点 #3(停用后派彩被拒),断言该怎么写? | **A:断言当前行为 + 脚本内写明翻面提示;#3 另行排期修。** 不选 B(立刻翻成正确断言、让聚合器红着)—— 那会让所有会话的回归红在一个不属于本单的缺陷上,而「红在正确的代码上比不扫更糟,它会被人关掉」。不选 C/D(本单就地修)—— 派单明确不改 `src/**` 业务逻辑,且这是三家共有的资金路径,该另开单 | 指挥官代码层核实:`resolveGame` 停用闸(L83-84)排在幂等锚 `findOwnTx` 之前(ehWin L277→280 · ehComplete L362→365) | 已随 `9ccbdbf` 落地;**#3 的修复待 PO 定** |
| **D-21** | PP 的钱包 HTTP 面同样零 E2E,本单要不要顺手补? | **A:不扩范围**,以登记表形式挂着(不是注释豁免),单独排期。PP 现在还没接真供应商;登记就是为了「挂着让人看见」,补上后守卫会反过来要求删掉登记 | 盘点 #14 原文点名 | 已随 `9ccbdbf` 落地 |

| **D-22** | task-16 自己做了一处范围决定并回报:派彩路径**不只放开 `enabled`,而是整个不再查目录**。接受吗? | **接受(A)。** ① 目录行会被每日同步下架 —— 保留「这款必须在目录里」等于把同一类缺陷换个触发源留在**钱进玩家口袋**的路径上;② PP 一直就是这个形状,本轮正是把三家拉齐;③ **不会退化归类**:分类/返水的 `gamePlaneKeys` 是在**下注**路径算的(`ehDeduct` 里,那里仍有目录行),派彩路径本来就不用它 —— 指挥官已核实。真金影响方向是「宁可多收下,不拦玩家赢的钱」,与本单口径一致 | `sed -n '288,340p' src/integrations/elitehubz/wallet.ts` → ehWin 只用 `game.ext`/`game.code`;`grep -n gamePlaneKeys` → 只在 L219(ehDeduct) | 已随 `c0b82e0` 落地 |
| **D-23** | PO 2026-09-04:「产品里删除 PP 电子供应商,这个是模拟的,所以要删除」—— 删到哪一层? | **PO 选大档:连适配器一起删干净。** 拆成 task-17(代码面)+ task-18(数据面与文档)。**账本 12 条分录与 `ProviderTransaction` 20 笔绝对保留**(资金红线:删了历史余额会算错**而且账目仍然平**,查不出来);数据面只删目录 8 行 / 上架 1 行 / 令牌 13 枚,且**由 PO 亲自在 `betting` 上执行**,子会话只交付幂等 dry-run 脚本 | 生产库只读点数(见 task-18 §1 表);`grep -rl "PP_PROVIDER\|'pragmatic'" src/ scripts/ test/ prisma/` → 25 文件 | T17(已派)· T18 |


| **D-24** | task-18 报:`ProviderIntegration` 里还有一行 `pragmatic`(**存着已退役那家的密钥密文**),我的派单处置表里**没有它**;另外 `TenantGame` 是 48 行不是 1 行。要不要一并清? | **两条都并入清理。** ① 那 48 行里 47 行未上架,目录删掉后全是悬空引用;我派单写的「1 款」是**已上架数**,是我把两个口径混了。② 那一行凭据无任何读取方(全仓按 provider 精确 `findUnique`),而**已退役供应商的密钥不该留在库里**,与已在表内的 `SystemState` 开关同类。无取证价值:那家从来没有真对手方 | 指挥官复核:`TenantGame` 48 行 / 1 已上架 / 6 租户;`ProviderIntegration.pragmatic` 存在且 config 含密文 | 已随 `911e180` 落地(脚本内);**生产执行仍待 PO** |


| **D-25** | PO 2026-09-05 问「同步周期差 144 倍为什么」+「能不能做成可配」,并选了 **B 档**(立即同步按钮 + 周期可配带下限)。两个默认值谁定? | **PO 2026-09-05 拍板:两个都取 1 小时**(把指挥官原定的「限流 5 分钟」改成 1 小时)。① **立即同步限流 = 每家每 1 小时 1 次**;② **周期下限 = 1 小时,写死在代码里、后台改不了**。两道闸挡的是同一件事(打对方太频),取同一个数。<br>⚠️ **已知代价**:排障时「改配置 → 同步 → 再改 → 再同步」要等一小时;PO 已知情,将来嫌难用改的是一个常量。共同理由:EliteHubz 一次同步 **50 秒 / 4 次拉目录 + 990 次封面下载**,而**我方没有任何关于对方频率限制的文档依据** —— 不知道多快算过分时,下限要保守;调慢的代价在自己身上,调快的代价在对方身上,**只需要防后者**(所以不设上限) | `SystemState['cron:elitehubz-catalog-sync']` 今日 `elapsedMs=50320`、`coversUpdated=990`;`grep -niE "限流\|rate.?limit\|QPS" docs/integrations.md` 对 EliteHubz **零命中** | task-20 |
| task-21 | 提交前置守卫:暂存文件的相对/`@/` import 必须能在索引里解析(L-16 机器判据;与 L-04 守卫共用一个 commit-msg 安装入口) | ✅ **`7161164`**(回报 `7528a53`)—— 并**顺带查出一个已存在缺陷:L-04 那道守卫按交接文档的 `ln -sf` 命令装上后一次都不会跑**(经软链调起时 `argv[1]` 是钩子名,旧的主模块判据 `endsWith('changelog-completeness.mjs')` 恒为假,`main()` 静默不执行;两个脚本已改 realpath 比对,文档加勘误)。**指挥官独立核实见 §16** |
| **D-26** | task-20 加了一个配置项、一个新路由、一个 UI 动作,并**改变我方打对方的频率** —— 按 CLAUDE.md 的「复杂需求」判据(跨 ≥3 层 **或涉及对外对接**)是不是该先写 PRD? | **判为 PRD v3 的增量,不另写 PRD;但把这个判断明写给 PO,由 PO 推翻。** 理由:① 这块面(供应商接入面 · 测试连接限流 · 后台配置项)**已在 v3 里定过形状**,本单是同形增量而非新设计;② v3 已有先例——「测试连接限流 6 次/分钟」就是 PO 当时拍的同类决定;③ 真正需要产品拍板的两个数(限流、下限)已在 D-25 定并写进派单,PO 可一句话改。**PO 2026-09-05 确认:不另写 PRD**,按增量做。 | CLAUDE.md「复杂需求」那条 · PRD `2026-09-03-provider-integration-console.md` v3 §3.5 | PO 可推翻 |

| **D-27** | task-19 实机时没按 `docs/operations.md` 的验收配方(`NEXT_DIST_DIR=… npm run build` + `npm run start`),改用 `next dev` + 隔离 distDir 起在 3100 —— 这绕开了 CLAUDE.md「绝不同时运行 `next dev` 与 `next start`」。接受吗? | **接受,并提议改规则措辞。** 那条规则**自己写明的理由**是「二者共用 `.next`,会互相破坏构建」—— 隔离 distDir 之后这个理由不成立。而它避开的风险是**有记录的实撞**:`npm run build` 第一步 `prisma generate` 会重写所有实例共用的 `node_modules/.prisma`,2026-08-17 因此把 :3000 上的生产实例弄没了;当时 :3000 正开着。**它选的那条路更安全。** 收尾核过:`tsconfig.json` 字节未变 · `.next-verify` 已删 · :3000 仍 200 · 自己铸的后台会话按 tokenHash 精确删(库里另有 17 条别人的,一条没动)。<br>**提议 PO**:把 CLAUDE.md 那条改成「**共用 `.next` 时**不许同时跑」,并在 operations.md 的验收配方里写明「:3000 开着时别用 `npm run build` 建验收实例」 | 规则原文的理由句 · 2026-08-17 实撞记录(operations.md 第 330 行起) | PO(改 CLAUDE.md 只能你来) |

| **D-28** | task-20 报:PO 拍的「统一下限 1 小时」派生出一个事实 —— cryptogame 默认周期是 **10 分钟**(它是 88 毫秒、1 次请求的**状态轮询**,不是 EH 那种 50 秒全量同步),所以运营一旦在它那格填数字,**最小只能填 60,比不填还慢**。要不要给它单独的下限? | **维持 A(一个下限),不改。** 理由:① PO 拍板时的原话就是「取同一个数,省得下一个人猜为什么这两个数不一样」;② **cryptogame 那格本来就没人需要填**(默认 10 分钟已经比下限快),留空不受任何影响;③ 选 B(按「有没有全量同步」分档)会多出一个数,以后每加一家都要判它归哪一档 —— 而这正是本战役一路在防的形态。**代价明写**:运营若真在那格填了数,会把 cg 调慢,而界面不会拦(它是合法值)。 | task-20 实测:cg 那条 88ms/1 次请求;EH 50s/4 次拉目录 + 990 次封面 | 不动;PO 可推翻 |


## 4. 教训台账

> 记形态,不记流水账。归宿三选一:① 派任务变成守卫/写进 rule · ② 向 PO 提议修订指挥官协议 ·
> ③ 同一形态第二次出现 → 必须升级成机器判据,不许再写一条纪律。

| # | 问题形态 | 归宿 | 兑现状态 |
|---|---|---|---|
| L-01 | **「把凭据搬走」会让以它为判据的闸静默失效** —— 判据长在被搬走的那个东西上(D-01)。这一类的共同形状是:A 的存在性被 B 当作信号用,搬 A 的人不知道 B 在看它。 | ① 派任务:T11 加守卫「`ppDemoSpec` 不许再读凭据类 env」;并在 `.claude/rules/change-discipline.md` 的恒定量表加一行(由 T12 执行,指挥官无写入权) | 未兑现 |
| L-02 | **「新增一个受限键」撞上硬编码的单例排除**(D-02)。`filter(k => k !== 'X')` 这种写法在加第二个 X 时静默失效。 | ① 派任务:T06 改成集合 + T11 两条守卫(集合 ≥2 · 新键在内) | 未兑现 |
| L-03 | **排他判据只覆盖了「别人提醒我的那条线」,没有自己数一遍全部在途。** 战役令草稿点名了出款/归集那条线,我就照它写了前置条件;而工作树里其实有**两条**在途,第二条(玩家端搜索/游戏厅)是我核实第一条时顺手 `git status` 全量才撞见的。它这次恰好不撞 —— 但「恰好」不是判据。 | ② 向 PO 提议修订指挥官协议:开工顺序第 1 步(能力自检)加一条 **`git status --porcelain` 全量 + `git worktree list`,把在途面数全了写进 plan**,而不是只抄战役令里点名的那条 | 未兑现(待 PO 定) |
| L-04 | **共享文件整文件 `git add`,把别的会话的 hunk 卷进自己的提交**(2026-09-04:归集线 `cdf7fbf` 整文件加 `docs/CHANGELOG.md`,把 T01/T02 的两条条目一起提走;内容无误,归属错挂)。**这是 2026-09-01「`-A` 卷走别人验收协议」那条的第二次出现**,只是这次的载体从 `-A` 换成了「整文件加共享文件」—— 纪律(「只 add 自己的路径」)对**同一文件里别人的 hunk** 无能为力。 | **③ 升级成机器判据**(同形第二次):提议派一张守卫单 —— `CHANGELOG.md` / `data-model.md` / `modules.md` 这类共享文档,提交前脚本检查「本次提交的 CHANGELOG 新增段落里提到的文件路径,是否都在同一提交里」,不在就拒。**PO 2026-09-04 拍板 A:并进 T12**(交付物与两向证伪判据已写进 task-12) | 已派入 T12,待 T12 交付时核兑现 |
| L-05 | **派单里从 PRD 抄来的代码事实,第二次被执行会话证伪**:D-07(「三家取值是同步的所以换源安全」—— 同步读的是启动时为空的快照)· D-08(「闸加在玩家口径 SQL」—— 那条支路还被回填用着)。两次都是我把 PRD 的技术断言当事实写进派单,没自己 grep 一遍。形状:**PRD 写的是意图,派单要的是落点;两者之间隔着一次取证,我省了。** | ③(同形第二次)→ 升级成指挥官自己的机器动作:**派单第 2/3 节里每一条「改 X 文件的 Y」都要附一条取证命令及其输出**(如 `grep -rn "listProviderGames(" src/`),没有输出的断言不许写进派单。**PO 2026-09-04 拍板进协议**;已按 PO 明示授权写进 `docs/commander-protocol.md` §3 第 2/3 节(指挥官写入面之外的一次性授权,diff 见提交) | 已兑现 |
| L-06 | **多步提交脚本里承重的一步失败了,后面的「排除项没被暂存」检查照样绿** —— 因为它是**负向断言**,暂存区空着时恒真(2026-09-04 波 3 提交:`git add $FILES` 在 zsh 下整串路径当一个文件、fatal;`set -e` 没拦住;负向检查绿;于是 `f2f5f00` 只含 T03 却写着整波)。与纪律 ②ᵃ「负向断言在锚点消失时静默变绿」同形,这次发生在指挥官自己的提交脚本上。 | ① 指挥官自用判据:提交脚本必须带**正向断言**(暂存文件数 == 预期数 / 预期新文件逐个在 `--diff-filter=A` 里),负向检查只能作补充;路径列表经 `tr '\n' '\0' \| xargs -0`,不裸展开 | 已兑现(补提交 `6d5f6a1` 即按此写:先印新文件清单再提交) |
| L-07 | **守卫/谓词喂的是「我以为的形状」,不是被验对象真正产出的形状** —— `cronDegraded` 的拨测谓词读顶层 `downSince`,而 job 实际返回 `HealthTransition{next,…}`,谓词恒 null、**对方挂一个月页面全绿**,而单测因为喂了摊平形状全绿(T08 查出,指挥官已独立核实)。与纪律 ②ˣ 同形,这次载体是「判定层与产出层的形状契约」。 | ③(②ˣ 的第 N 次)→ 已派进 **T11 守卫 G14**:`DEGRADED_OF` 全表逐条,谓词输入必须来自对应 job 的真实 `run` 返回值,不许测试里手捏对象;先扫全表核形状 | 已派入 T11(G14),待 T11 交付时核兑现 |
| L-08 | **另一条线的「冻结窗口」通知稿写好了,但没有任何机制把它送到被冻结的会话手里** —— 它是一份未跟踪的 md,第 1 步写着「PO 去通知这些会话」,而 PO 没转、我也不会去翻别人的 `docs/reviews/`。结果:冻结件写成后 12 分钟内我又提交了两笔(**恰好都在两个关卡的验收区间之外,主树也是绿的,未造成实际损害**)。形状:**跨会话的阻塞性状态靠「人记得转达」传递,而转达失败是静默的。** | ② 向 PO 提议修订指挥官协议:冻结窗口不靠通知稿,靠**仓库里一个会红的东西** —— 例如 `docs/reviews/FREEZE-*.md` 存在时,提交前脚本(与 L-04 那条同一个钩子)直接拒绝 commit 并打印窗口信息;开窗的人**必须提交那个文件**才算开窗(未提交 = 没开)。指挥官无权改协议,提 PO 定。<br>**⚠️ 归宿已更新(2026-09-04):方案被取代,不再需要。** 资金补验那条线的指挥官在 `dcf0120` 里把 `review-protocol.md` 改对了 —— 根因不是「通知没送到」,而是**冻结范围过宽 + 判定方式没写明**:验收判的是 `git archive <终点哈希>` 的快照,后续提交本就不影响;规矩已收窄为「只冻结判定面相交的那条线」。**我提的 commit 钩子是在为一个不该存在的约束造设施**,与本项目「不预先造迁移设施」同一个错误形态。 | **已由他人以更好的方式兑现**(`dcf0120`);我的方案作废 |
| L-09 | **共享文档被整文件 `git add` 卷走条目 —— 第三次**(2026-09-01 `-A` 卷验收协议 · 2026-09-04 归集线卷 T01/02 的 CHANGELOG · 同日 `dcf0120` 卷 T14 的 CHANGELOG)。每次都无害(内容没丢、只是归属挂错),但**它稳定复发,说明纪律层面已经解决不了**。 | ③ 同形第三次 —— **已派进 T12**(L-04 那条守卫:提交前检查 CHANGELOG 新增段落提到的路径是否都在同一提交里)。⚠️ 收口复盘要核它是否真的兑现;**若 T12 交不出这条守卫,它必须转成独立任务,不许随战役收口消失** | 已派入 T12,待交付时核 |
| L-10 | **指挥官对自己的证伪没有执行派给别人的那套纪律。** 收口核 T12 那道守卫时,我的恢复步骤用了 `git checkout-index -f docs/CHANGELOG.md` —— **把执行会话未提交的 CHANGELOG 条目整段抹掉**(已让它重写,无内容损失)。而「恢复只许用字节级备份、命令里不许出现 `git`」这句话,**是我亲手写进本战役每一张派单第 6 节的**。同一轮里还连着两次证伪装置自身失效(空文件当 git index · 用例前提没成立),两次的输出都「看起来像结论」。 | ③ 同形第 N 次(与 ②⁵ 同源)→ **指挥官自用硬动作**:① 我自己的任何证伪一律 `cp` 备份、恢复只用 `cp`,与派给别人的完全同一套,**不许因为「我只是核一下」而降级**;② **任何证伪先证明破坏成立(`grep -c` 确认),再看守卫反应** —— 本战役我与执行会话合计在这一点上栽了四次;③ 提交脚本的每一步失败都必须阻断后续(python 与 git 拆成独立命令),**这条 L-06 登记过而没做到,现在与本条合并升级** | 已写入本行;**建议 PO 一并纳入协议 §6 指挥官纪律**(与 L-03 同批定) |
| L-11 | **「本地验不了」的自曝,不能只靠一句话交底 —— 它的失败信号必须与别的原因区分得开。** EliteHubz 拨测本地无凭据验不了,task-08 如实自曝了「第一次真跑才有结论,判错的形态是那张卡红」。而它真的判错了(POST 打只收 GET 的接口 → 405),**红灯却和「对方挂了」长得一模一样** —— 看到的人会去催对方,不会去查我方请求形状。自曝写了,信号没设计。 | ① 派任务:① 修方法(GET);② **拨测失败要把「我方请求形状错」(4xx,尤其 405/404/400)与「对方挂了」(5xx/超时/连不上)分开报**,两者处置人完全不同;③ 注释里凡是「实测某接口通」必须写明**方法 + 路径 + 日期**,只写路径等于没写 | 未兑现(待 PO 定;拟派 task-19) |
| L-12 | **把外部系统的原始计数直接摆到我方计数旁边 = 邀请一个不可比的对比。** 「对方共 3366 款」与「在库 3333 款」并排,而两者中间隔着三层过滤(27 个重复码 · 10 款我方不做的类型 · 7 款已从清单消失),没有任何一端能推出另一端。运营看到的第一个结论必然是「少了 33 款」。 | ① 派任务:① 要么显示**可比的那个数**(对方去重后我方会收的 = 3326),要么在文案里说清这个数**不该**和在库数对比;② **对方返回重复码时要有信号**(同步结果里报出来)—— 现在 27 个重复码、25 个数据不一致,全程零提示,而它只是**恰好**因为我方映射不区分那个字段才无害 | 未兑现(待 PO 定;与 L-11 并成 task-19) |
| L-13 | **一条「根因已定位」的结论,依据是一次没有复现过的观察 —— 而它让整条线停了九天。** `/start` 500 的根因被记成「对方未登记 Callback URL」,依据是 2026-08-27 那次「`Demo=true` 返 200、`Demo=false` 返 500」的对比。今天同样的凭据、同样的接口,**四家厂商八次全 500**,那个对比根本不成立。这九天里我们一直拿这条结论去催对方登记回调地址,而它可能从一开始就指错了方向。 | ① 派任务/写进 rule:**排查报告里的「根因」必须写明「靠哪次观察、什么时候、能不能复现」**;凡是**单次观察**得出的根因,复查时要先重跑那次观察 —— 跑不出来就先把根因降级成「待复现」,而不是继续拿它对外沟通。与本项目「①‴ 拿量下结论之前先问这批数据是什么」同源,这次的对象是**一次性的现象**而不是一批数据 | 未兑现(待 PO 定) |
| L-14 | **「取不到」有自检,「取到一个恒定的错值」没有 —— 而后者更糟。** Fly 上 `clientIp` 恒返回 app 自己的地址,服务状况页那条自检只判「IP 为 null」,于是一路绿灯。同类:本战役 §12 的拨测(判据读错字段 → 恒 null → 永不降级)也是「判定层拿到一个恒定值而没人怀疑」。 | ③ 同形第二次 → 升级判据:**凡是「从请求/返回里解析出一个值」的自检,不能只判「有没有值」,要判「这个值合不合理」** —— 例如「全平台所有会话的来源 IP 都相同」本身就该报警。建议派一张小单把这条落成守卫 | 未兑现(待 PO 定) |
| L-15 | **名单式守卫对每一批新代码都是瞎的** —— 「取 IP 必须调共享实现」那条守卫钉的是一张写死的四文件名单,于是 EliteHubz 路由自己写一份私有实现、逐字复制一份白名单判定,全程无人叫。与 ②ᶻ″(`git ls-files` 取扫描面对新文件是瞎的)同源,这次的载体是**人手维护的文件名单**。 | ① 已兑现(该会话把守卫改成扫全仓找内联解析)。**判据推广**:守卫的扫描面若由人维护,它守的就只是「写这条守卫那天存在的那些文件」 | ✅ 已兑现(随 `3082b59`)|
| L-16 | **「指挥官核实通过」核的是工作树,不是提交 —— 而 PO 拿到的是提交。** §15 我写「typecheck 0 · 3049/3049 · 已随 `3082b59` 提交」,四项全在工作树上量的;那个提交里 `clientIp.ts` import 的 `clientIpSpec.ts` **根本不在提交里**(新增未跟踪文件被按路径挑选时漏掉),干净 checkout 上 typecheck 必红,master 在 18:03–20:36 之间是坏的,由另一会话 `46ca3ec` 补上。与 L-06/L-10(提交脚本负向断言空转)同一个病根:**我核实的对象与 PO 拿到的对象不是同一个**。**归宿③机器判据(待 PO 定)**:提交前置守卫 —— 对每个暂存的 `.ts`,它相对路径 import 的模块必须「已跟踪 ∪ 已暂存」,否则拒绝提交(与 L-04 那道 CHANGELOG 守卫同一挂点);在此之前指挥官核实提交一律 `git worktree add --detach <tmp> <提交>` 里跑 typecheck,不在主树跑 | ✅ **两档都兑现**:①协议 `commander-protocol.md` §6 + §7 步骤 1(2026-09-05 PO 定「L-16 进协议」);②机器判据 task-21 `7161164`(commit-msg 前置守卫,漏 add 的 import 目标当场拒绝提交) |

## 5. 我自己定的(不问 PO,理由写在这里)

| 项 | 我选了什么 | 因为 |
|---|---|---|
| 权限键命名 | `providers.manage` | 见裁决 D-03 |
| 任务粒度 | 12 张单,按**文件触碰面**切而不按功能切 | 本工作树常有并行会话,触碰面是排他的唯一可判据;按功能切会切出「三张单都要改 serviceHealth」这种不可并行的伪并行 |
| T07–T09 强制串行 | 不拆细以求并行 | 三张单都动 `serviceHealth.ts`,拆细只会把冲突推给执行会话手工合并 |
| PRD 不重写 | 沿用 v2,新发现走裁决台账追加 | PRD 定稿即冻结(CLAUDE.md);D-01 是 v2 之后才核实出来的,记在裁决台账里比改 PRD 更符合「定稿不当状态追踪器」 |

## 6. 一条要让 PO 知道的事实(影响你后续排优先级)

草稿 §5 写「它挡着 EliteHubz 那条线」。核实后:**只挡住一半。**
那条线真正的卡点是**对方没登记我方回调地址**(真钱 `/start` 恒 500)与**生产 USD 只有 JILI 一家支持**
(2341 款降到 259 款),两件都在对方手里,仓库里一条答复记录都没有
(见 `docs/inventory/audit-2026-09-03-三方游戏.md` 附录「卡点」)。
本战役做完,能让你在本地配得上、复现得了、把演示通道的信号补齐,**但不会让 EliteHubz 真钱链路往前走一步**。

## 7. 核实记录(指挥官逐单核实,不信转述)

### T01(2026-09-04)—— 判据全部满足

| 判据 | 结果 | 取证 |
|---|---|---|
| 纯加表 | ✅ `git diff prisma/schema.prisma` 只有 27 行 `+`,零 `-` | |
| 两库都建了表 | ✅ `psql -p 5601 -d betting_test / -d betting` 各查到 1 张 `ProviderIntegration` | 用 `information_schema.tables`,只读 |
| `generate` 跑过 | ✅ 生成的 client 里 353 处引用 | |
| 纯模块 | ✅ 只 import `./gameStateSpec`;测试第 1 条钉住无 `server-only`/无 IO | |
| 四态 / 必填 / 掩码 / 出站分类逐条 | ✅ 23/23,分类结果:settle = order-pull · orphan-sweep · daily-statement;play = status-probe · game-sync · catalog-sync(与 T05 起点一致) | `npx tsx --test test/providerIntegrationSpec.test.ts` |
| 键集相等 + 动态枚举 + for 不用 some | ✅ 第 2/3/4 条 | |
| **证伪(追加项)** | ✅ 加假常量 `FOURTH_PROVIDER` → 第 3、4 条各红一条,报错点名 `PROVIDER_FIELDS` / `OUTBOUND_CLASS`;`cp` 备份字节级恢复(md5 前后一致) | 指挥官自己跑的,不是看执行会话贴的 |
| typecheck / 全量单测 / docs:check | ✅ 0 错 / **2556/2556** / 91 模型 179 路由 282 lib | |
| 没碰在途七文件 | ✅ 七个文件的 diff 里零 `ProviderIntegration` | |

**超出触碰面的一处,判合理、接受**:`src/lib/reporting.ts` +5 行,把 `ProviderIntegration` 加进
`CAPTURE_EXCLUDED_TABLES`(自托管实例不把这张表上报中心)。理由成立 —— `config` 里是三家签名密钥密文,
**凭据绝不许离开实例**,与 `ChainToken` 同性质。这是执行会话数同类数出来的,比派单写得全。

**顺带发现(不是 T01 的问题)**:`docs/handover-deployment.md` 有另一条线的在途改动(2026-09-03 发布排障勘误,
写着 `[skip-ci-checks]` 跳不过 `db` job)。**T12 要改这份文档,派 T12 前要再核一次这个文件是否已提交。**

### T02(2026-09-04)—— 判据全部满足

| 判据 | 结果 | 取证 |
|---|---|---|
| `prisma.providerIntegration.*` 全 `src/` 只在本文件 | ✅ | `grep -rln "providerIntegration\.\(find\|create\|update\|upsert\|delete\)" src/` → 1 个文件 |
| 写入口:回调 · `FOR UPDATE` 先于读 · `bumpCatalogCacheInTx` 同事务 · `secretBox` | ✅ | 模块 L367 / L443 / L4;单测「写入口:事务内先 FOR UPDATE 再读…」 |
| fail-closed 三态 · 自愈导入 · 第二次不碰 env · 5 秒 TTL · 写后即新 | ✅ 25/25 | `npx tsx --test test/providerIntegration.test.ts` |
| 无 `\|\|` 兜底 · 四态调纯层 | ✅ 结构守卫两条 | |
| typecheck | ✅ 0 错 | |
| 全量单测 | **2579/2581 —— 红的 2 条不是 T02 的**:`test/payoutProbe.test.ts` 两条(探针金库 / Tron 领取时刻),源文件 `src/lib/payoutProbe.ts` 是**归集线**的在途改动 | `git status --porcelain src/lib/payoutProbe.ts` → ` M` |
| docs:check | **漂移 1 处,不是 T02 的**:`modules.md` 缺归集线未跟踪的新文件 `payoutStuck.ts`;`providerIntegration` 已在 AUTO 块里。按规矩**不替别人 sync** | `grep -c providerIntegration docs/modules.md` → 1;`grep -c payoutStuck` → 0 |
| 在途七文件未碰 | ✅ | |

**归集线第二轮在途(2026-09-04 新事实)**:验收 `322e347` 判归集 🔴 不通过,那条线又在改 ——
`withdrawals.ts` · `payoutProbe.ts` · `sweepVerify.ts` · `payoutStuck.ts`(新)· `deploymentConfig.ts`(!)·
`api/admin/reconciliation` · `api/internal/sweep` · `schema.prisma` L1200 那一行 · 两个 e2e 脚本 · `test/payoutRetry.test.ts`。
**波 3 四张单(T03–T06)与它零交集**,可派。**但 `deploymentConfig.ts` 现在同时有 T02 与归集线的改动** ——
T02 提交时只 `git add -p` 自己那三行,或者等归集线先提;这条已写进「需要 PO 操作」。

### 波 3(T03 · T04 · T05 · T06,2026-09-04)—— 四单叠加的最终态核实

**这次核的是四张单同时在工作树里的整合态**,不是各自单独态:

| 判据 | 结果 |
|---|---|
| 全量单测(整合态) | ✅ **2670/2670**(各单单独报的 2616–2670 之间的红,全是彼此在途造成,整合后归零) |
| typecheck / docs:check | ✅ 0 错 / 91 模型 · 182 路由 · 286 lib |
| T03 两个兜底 | ✅ `DEV_FALLBACK_SECRET` 只剩注释(`pp/signing.ts:21`);`apiBase()` 无 `\|\|` 取不到抛人话;`mockRgsBase()` 只在 `ppDemoStateNow().effective` 为真时走(`pragmaticPlay.ts:71`);`src/integrations/` 凭据 env 零命中;`ensure` 15 个文件 |
| T03 演示厅总闸 | ✅ `ppDemoSpec.ts` 里 `PP_API_URL` 只剩注释(L47) |
| T04 落点 | ✅ 见 D-08;`isGameAvailable` 注释已改 9(L320/329/337);`cryptogameHealth.test.ts:76` 同改 |
| T05 接线 | ✅ 6 条 job 带 `provider:`(L116/131/320/337/349/367);`runsWhenDisabled` ×3;`warmProviderIntegrations` 预热;`cronSpec` 有 `skipped` 档;文件里零 `'play'/'settle'` 字面量 |
| T06 权限 | ✅ `PLATFORM_ONLY_PERMISSIONS = ['tenants.manage','providers.manage']`(L237),`TENANT_SCOPE_PERMISSIONS` 从它派生(L253),`adminSession.ts:111` 第二处硬编码同改;图标 `'/providers'`(AdminShell L72);菜单 L121;游戏库标记数据源 `providerStatesMap`(不是玩家侧合成)|
| 共享文件 `providerIntegrationSpec.ts` | ✅ 只有 T04 的合成函数 + T06 的一句 hint 文案,无冲突 |
| 在途搜索线七文件 | ✅ 未被四单碰到(`git status` 仍只显示它自己的) |

**未亲手复跑的**:各单的证伪(T03 六轮 + 库级三态、T04 六轮、T05 五轮、T06 三轮)与浏览器实机(T04 昼夜、T06 四态)——
按上轮交底的核实深度,这些**信了执行会话贴的输出**;收口的关卡验收会抽查重跑。

**提交形态**:T03 已把自己 22 个路径 `git add` 进暂存区;T04/T05/T06 未暂存。四单都已终态、彼此不再有归属之争,
**建议一次提交「波 3」**,排除搜索线七文件 + `CLAUDE.md`(归集线的 db push 教训,不是我们的)+ `.claude/rules/frontend-aurora.md`。
`docs/CHANGELOG.md` 里有四单各一段,整文件加**只要搜索线没往里写**(核:`git diff docs/CHANGELOG.md | grep -c "搜索\|HallBrowser"`)。

**T06 自曝的一件事,PO 需知**:它收尾清测试库会话时把 `super@demo.com` 名下其它会话铸的 10 条后台会话一起删了(`betting_test`);T04 实机已做完,无实际损失。

**提交勘误(2026-09-04)**:`f2f5f00` 的提交说明写了「task-03/04/05/06」,**实际只含 task-03 的 22 个文件**(暂存脚本在 zsh 下未拆分路径,`git add` 失败而后续检查为负向、恒绿)。
T04/T05/T06 在 **`6d5f6a1`**(32 文件,说明里已注明)。两者相加 = 波 3 全部。战役文档在 `374dc23`。不改写历史(同一 master 上有别的会话在提交)。

### 尾巴清单(各单交底、不阻塞、收口时定去向)

| # | 来源 | 内容 | 建议去向 |
|---|---|---|---|
| W-1 | T10 | `providerIntegration.ts` 写入口在**零键导入**时也记 `env_migrated` 审计(`importedKeys: []`、`configSource: admin`)—— 动作名与内容不符 | 一行改法:零键时动作改 `row_created`;归 T11 之后的小修或 roadmap |
| W-2 | T10 | 「5 秒内生效」实测 5.0–5.1s:快照 stale-while-revalidate,首个成功请求 = 5s + 一次往返(task-02 头注释写明的设计) | PRD 措辞「5 秒是可接受窗口」已覆盖;T12 在 flows.md 写清 |
| W-3 | T10 | 验收实例启动即跑进程内调度器,对 `betting_test` 真跑定时任务(既有);`e2e-cryptogame` 不复原 `cryptogame:ledgerEpoch*` 两行(既有) | roadmap 任务池「E2E 夹具卫生」 |
| W-4 | T13 | `syncPragmaticCatalog` 全仓零调用(PP 8 款由 seed 建行)= 死代码;`src/integrations/gameAggregator.ts` 尾注已改指 registry | T14 接入清单写明;删除另开小单 |
| W-9 | T14 | **EliteHubz 无缝钱包在 `scripts/` 里零运行时回归脚本** —— 唯一提到它的那条只做源码扫描,不算跑过。盘点 #14 早已点名(「2341 款游戏的资金路径只有源码守卫,行为一次没跑过」),本战役未收 | **PO 定**:开一张 `e2e-elitehubz` 小单(HTTP 层五动词 + 同笔重投 + 他人 txRef 拒 + 停用后派彩仍到账),或进 roadmap 任务池 |
| W-8 | D-19 | `src/lib/sgpayPoll.ts` 的 `SgpayPollSummary` 带 `[k: string]: number` 索引签名 —— 判据写错字段名时 tsc 不红(现由 T11 的源码级断言兜着,但那是补丁不是根治)。**该文件此刻被法币充值/资金补验那条线在改**,本战役不去撞 | **PO 转法币充值线**:去掉索引签名、显式声明剩余字段(约十分钟)。改完 T11 那条补丁自动仍绿(T11 已模拟验过) |
| W-7 | T09 | `tsconfig.json` 里积了 4 条已删验收构建目录的 glob(`.next-verify-search` / `-t06` / `-t07` / `-t08`)—— Next 构建**自动追加**的副作用,不是谁手写的。该文件是搜索线在途,本战役没碰。判据推广:**「隔离了 `.next` ≠ 这条命令只碰 `.next`」**,本仓库已知第二个出口(第一个是 `node_modules/.prisma`) | T12 或搜索线提交时顺手删这 4 行;`docs/operations.md` 的实机配方补一句「验收构建会往 tsconfig 追加 glob,收尾删掉」 |
| W-6 | D-17 | **cryptogame 对方已连不上一个月,而 PO 说它应该在线** —— 这是一条本战役之外的真故障:要么催对方,要么查我方出站(IP 白名单 / 地址变更)。T08 接进服务状况页后它会一直黄/红着,那是对的 | **PO 持有**:催对方或派一个只读排查小单;不进本战役 |
| W-5 | T06 | 收尾清测试库会话时删了 `super@demo.com` 名下其它会话铸的 10 条后台会话(`betting_test`) | 已发生、无损失;T12 在 operations.md 实机配方里加「只删自己铸的会话(按 token 前缀)」 |

### T08(2026-09-04)—— 顺带查出并修掉一个**生产缺陷**(指挥官已独立核实)

`src/lib/cronDegraded.ts` 的 `'cryptogame-status-probe'` 谓词读的是 **summary 顶层的 `downSince`**;
而该 job 的 `run` 返回的是 `probeProviderStatus()` → `HealthTransition{ next, wentDown, recovered }` ——
**`downSince` 住在 `next` 里面**,顶层永远取不到 → 谓词恒返回 `null` → **永不降级**。

后果:cryptogame 对方**连败一个月**(4495 次,自 2026-07-31),而平台后台「服务状况」页的定时任务表
那一行**一直是绿的**。单测全绿是因为它们喂的是**摊平后的形状**,不是 job 的真实返回。

指挥官取证(不信转述):
```
git show HEAD~1:src/lib/cronDegraded.ts | grep -n "'cryptogame-status-probe'" -A 6   # 谓词读 str(s,'downSince')
git show HEAD~1:src/lib/cryptogameHealth.ts | grep -n "probeProviderStatus" -A 4     # 返回 HealthTransition|null
```
修法:job 改 `run: async () => (await probeProviderStatus())?.next ?? null`,守卫改用**状态机的真实产出**
喂谓词,两个方向各钉。**教训 L-07 已派进 T11 的 G14:整张 `DEGRADED_OF` 要逐条核形状契约,很可能还有同类。**

## 8. ⛔ 验收冻结(2026-09-04 17:10 指挥官发现并自停)

**发现经过**:T14 交付时报出工作树里有 `docs/reviews/FREEZE-2026-09-04.md`(**未跟踪**,mtime 16:53:55,
由**资金补验那条线**的指挥官会话所写)。它是**给 PO 照着做的通知稿** —— 第 1 步就是「通知这些会话」,
而**本战役从未收到过这个通知**(PO 未转达;该文件至今未提交)。

**我在冻结件写成之后仍提交了两笔**:`ab7f18b`(17:04:33,T11)· `ac7cf16`(17:05:52,plan 回填)。

**影响核算(指挥官自跑,不信转述)**:

| 项 | 结论 | 取证 |
|---|---|---|
| 落在 G1(资金补验 `c1a8908..757e90b`)区间? | **否,0 个** | `git log --format=%h c1a8908..757e90b \| grep -c ...` |
| 落在 G2(法币充值 `5f43c49..e10a9ae`)区间? | **两笔都否**(它们晚于 `e10a9ae`)。区间内确有本战役 16 笔,但冻结件自己写明 G2「**夹带大量非法币提交,只判条款覆盖的内容**」 | 同上 |
| 冻结件担心的「主树 `npm test` 红 1 条(`形状契约 · detail-archive`)」 | **已不存在**:那条红来自 T11 当时**未提交**的中间版守卫;最终版已修好并随 `ab7f18b` 入库。主树现 **2820/2820 绿** | `npm test` EXIT=0 |

**✅ 已解除(2026-09-04 PO:「资金和法币那边已经完成验收,不冻结了」)。** T14 随后提交为 `fd1e4d2`。

**另一条线已把冻结规矩改对了**(`dcf0120`,`docs/review-protocol.md`),结论与本节的影响核算一致:
验收会话判的是 `git archive <终点哈希>` 导出的冻结快照,**根本不看工作树与后续提交** ——
所以窗口内别的线推提交**不影响判定**;规矩同时收窄为「**只冻结文件触碰面与判定面相交的那条线**」。
**这直接取代了 L-08 我提的那个 commit 钩子方案**(见 L-08 的归宿更新)。

**当时已采取**:**T14 的交付一律不提交**(2 个新测试文件 + 7 个泛化守卫 + `integrations.md` 清单 + CHANGELOG),
全部留在工作树;T12 暂不派。等 PO 明示窗口状态后统一处理。

**教训归宿见 L-08。**

## 9. 战役收口(2026-09-04)

> **战役到此为止。** 十四张单全部终态,无一移交、无一砍掉。

### 交付了什么(业务语言)

三家游戏供应商(Pragmatic Play / cryptogame / EliteHubz)的接入凭据**从服务器文件搬进了平台后台**,
每家一张卡:参数表单(密钥永不回显)· 测试连接(限流)· 连接开关(关闭必填四档原因、关闭即发运维告警)。
**关闭 = 不能开新局,已经在飞的钱照常结清,财务对账照常跑** —— 落在开局判定的唯一出口上,
派彩 / 结算完成 / 冲正 / 退款一律放行。玩家端按关闭原因分流(「上游维护」遮罩卡,其余整卡消失),
后台仍看得见并标「供应商未启用」(运营要在开启前先配好上架清单)。

**顺带堵掉两个开在钱上的口子**:老虎机那家「取不到接口地址就打到本站内置模拟器」的回落(模拟器往真账本记账)·
源码里那个公开的开发兜底密钥(拿着它任何人都能伪造派彩回调刷余额)。

**顺带修好两处「看起来正常」的监控**:三家在线拨测接进平台与租户两侧服务状况页 ·
三家「未实现动词」的拒收从一行控制台日志变成后台看得见的信号。

**并且接第四家会自己叫**:16 条接入清单被守卫钉住,加一个新供应商常量而不登记 → 全量 25 条红,逐条点名缺哪张表。

### 提交清单

T01+02 `b5d7936` · T03 `f2f5f00` · T04+05+06 `6d5f6a1` · T13 `35bed3a` · T10 `45734a8` ·
T07(含 D-16)`6d90c25` · T08 `d590ff0` · T09 `f2dfa1e` · T11 `ab7f18b` · T14 `fd1e4d2` · T12 `424c265`;
战役文档 `374dc23` `a0d43ec` `fe8911e` `def9e49` `6ad8b6e` `5bd6bf8` `d368497` `4ccb8ab` `ac7cf16` `23641ba`。
**未推远端** —— 等 PO 点头;发布说明 `docs/releases/2026-09-04-23641ba.md` 已生成。

### 战役中查出并修掉的、不在原目标里的真缺陷(五条)

1. **拨测降级判定从未生效**(T08 查出,指挥官独立复核):判据读顶层 `downSince`,而任务返回值里它在下一层 →
   谓词恒 null → **cryptogame 连不上一个月而服务状况页一直是绿的**。旧单测挡不住(手捏 summary):
   同一缺陷下 54/54 全绿。已修,并由 T11 的 G14 把整张表 33 条的形状契约钉住。
2. **EliteHubz 的下注上限护栏从未被守卫覆盖**(T14 查出):守卫标题写「三个下注入口」而实际只扫两家。已泛化。
3. **`betResultSchemas` 认三方前缀漏了 `eh:`**(T13 查出):EH 注单被当成彩票形状校验、计进 legacy 计数。已修。
4. **新增平台权限键会被租户超管自动拿到**(指挥官核实出来的,D-02):租户排除表硬编码只排除一个键;
   已改集合派生,并连带修掉 `adminSession.ts` 里的**第二处**同形硬编码。
5. **演示厅总闸认的是被搬走的那个 env 键**(指挥官核实出来的,D-01):凭据进后台后它恒为空 →
   闸永远认为「没接真供应商」→ 在已接真 PP 的服务器上演示厅仍开得起来。已改成读后台配置。

### 复盘 · 教训台账逐条核归宿(登记了归宿而没兑现,比没登记更糟)

| # | 归宿 | 兑现了吗 | 证据 |
|---|---|---|---|
| L-01 | ① 守卫 + 写进 change-discipline | ✅ | T03 的 `ppDemoSpec` 守卫(G3,指挥官证伪过);规则恒定量表新增一行(T12,`424c265`) |
| L-02 | ① 守卫(平台专属键集合) | ✅ | `providerConsole.test.ts` 三条,拿掉新键 → 3 红(T11 证伪) |
| L-03 | ② 提议改协议(自检时数全在途面) | ❌ **未兑现,PO 未定** → 转下方「未完成项」 |
| L-04 | ③ 机器判据(共享文档提交完整性) | ✅ | `scripts/changelog-completeness.mjs` + `test/changelogCompleteness.test.ts`(T12,`424c265`);指挥官两向证伪 |
| L-05 | ② 提议改协议(派单代码事实须附取证) | ✅ | PO 拍板,已写进 `docs/commander-protocol.md` §3(`374dc23`) |
| L-06 | ① 指挥官自用判据(提交脚本要正向断言) | 🟡 **部分** —— 此后提交脚本都带了正向断言(暂存数 == 预期、新文件点名),但**同一形态在本战役内又出现两次**(python 断言失败仍走到 commit · `git apply` 失败仍走到 `git add`)。**判据没落到会红的东西上,只落在我的习惯上** |
| L-07 | ③ 派进 T11 的 G14 | ✅ | `test/cronDegradedShape.test.ts` 39 条(`ab7f18b`);指挥官复核「同一缺陷下旧守卫 54/54 全绿、新守卫红」 |
| L-08 | ② 提议改协议(冻结靠钩子) | ✅ **但方案作废** —— 由资金补验线以更好的方式兑现(`dcf0120`:验收判 `git archive <终点>` 快照,冻结收窄到判定面相交的线)。**我的方案是在为一个不该存在的约束造设施** |
| L-09 | ③ 已派入 T12(与 L-04 同一道守卫) | ✅ | 同 L-04 |

**新增 L-10(收口时自查出来的)**:见教训台账。

### 未完成项去向(逐个,不许消失在会话里)

| 项 | 是什么 | 去向 |
|---|---|---|
| **L-03** | 提议:指挥官开工自检加「`git status --porcelain` 全量 + `git worktree list`,把在途面数全」 | **PO 持有** —— 待定;不定则下一个指挥官会重蹈(本战役开工时只抄了战役令点名的那条线,第二条是核实时偶然撞见的) |
| **L-10** | 提议:指挥官自用证伪纪律入协议 §6 | **PO 持有** —— 建议与 L-03 同批定 |
| **W-1** | 零键导入也记 `env_migrated` 审计(名不符实,一行改法) | **roadmap 任务池** |
| **W-3** | E2E 夹具卫生(验收实例跑真定时任务 · `e2e-cryptogame` 不复原纪元行) | **roadmap 任务池** |
| **W-4** | `syncPragmaticCatalog` 全仓零调用 = 死代码(PP 8 款由 seed 建行) | **roadmap 任务池**;删除另开小单 |
| **W-6** | **cryptogame 对方连不上一个月,而 PO 说它应该在线** —— 要么催对方,要么查我方出站(IP 白名单/地址变更) | **PO 持有**(战役外的真故障;T08 已让它在服务状况页红着) |
| **W-8** | `SgpayPollSummary` 的 `[k: string]: number` 索引签名(现由 T11 源码级断言兜着,非根治) | **已转法币充值线**(PO 转达) |
| **W-9** | **EliteHubz 无缝钱包零运行时回归**(2341 款游戏的资金路径只有源码守卫) | ✅ **PO 2026-09-04 选 A** —— 派单已出:`task-15-e2e-elitehubz.md`(战役收口后派生的**独立单任务**,不重开战役);**已完成 · 已核 · 已提交 `9ccbdbf`**(8 场景 7 绿;**跑出一个资金方向的真缺陷,见下方 §10**)|
| **W-2 / W-5 / W-7** | 5s+一次往返口径 · 清会话别踢别人 · 验收构建往 tsconfig 追加 glob | **已由 T12 收进 flows.md / operations.md**(`424c265`) |
| **CHANGELOG 引用写全路径** | L-04 守卫的已知盲区:只写裸文件名的引用拦不住(放宽方案实测误拒 17%,否掉) | **PO 定**:要不要立这个写作约定 |
| **推远端** | 生产停在 `ba1f751`,本地领先 96 个提交(四条主线);发布后有一步只能人做:**去平台后台确认三家显示「已启用」** | ⏸ **PO 2026-09-04:先别推**。发布说明 `docs/releases/2026-09-04-23641ba.md` 已生成待用;真推之前记得按当时生产实报的提交**重新生成**(`--from` 不是本地 HEAD)|

## 10. task-15 跑出来的真缺陷(盘点 #3 首次被行为证实)

**现象**:运营在后台对一款**正有人在玩**的 EliteHubz 游戏点「停用」,那一局**玩家赢的钱进不来** ——
我方回 905 拒收、玩家余额一分不动,而后台账目看起来完全正常。已受理的注重投、以及「结算完成」也一起被拒。

**指挥官独立核实(代码层,不信转述)**:
```
grep -nE "async function ehWin|resolveGame\(|findOwnTx\(" src/integrations/elitehubz/wallet.ts
  78: async function resolveGame(...)        # L83-84:!game.enabled → throw game_not_open
 266: export async function ehWin(...)
 277:   const game = await resolveGame(...)  # ← 停用闸
 280:   const existing = await findOwnTx(...)# ← 幂等锚(在闸之后)
 354/362/365: ehComplete 同形
```
`resolveGame` 的停用闸排在幂等锚**之前**,所以两件事同时成立:**派彩被停用拦下** ·
**已受理的注重投也被拦下**(违反「拒绝性检查必须在幂等短路之后」那条资金红线)。
执行会话的对照实验:恢复启用后,同一笔派彩当场到账。

**这不是本战役引入的**,是 `docs/inventory/audit-2026-09-03-三方游戏.md` **#3(🔴)** 早已标红、至今未修的那条;
盘点还点名 **cryptogame 有同一半问题**(`wallet.ts:275→277`),**PP 不查游戏、没有这个毛病**。
本单第一次让它以「跑一遍就看得见」的方式显出来 —— 此前只有静态源码判断。

**当前处置(指挥官裁定 D-20,选 A)**:`e2e-elitehubz` 的 ⑤ 断言的是**今天的行为**,并在脚本里写明
「#3 修好时这三条会红,那时正确动作是把断言翻面,不是回滚修复」。
理由:写成正确断言会让**整条回归聚合器**从今天起一直红在一个不属于本单范围的缺陷上,
而本仓库明写过「红在正确的代码上比不扫更糟,它会被人关掉」。
**代价明写**:这几天里 ⑤ 记录的是错误行为,时间越久越像是我们认可了它 —— 所以 #3 必须尽快排期(见下)。

**PP 的钱包 HTTP 面同样零 E2E**(盘点 #14 原文也点了)——**裁定 D-21,选 A**:以**登记表**形式挂着
(不是注释豁免),PP 那一半单独排期;它现在还没接真供应商。一旦有人给它补上 E2E,守卫会反过来要求删掉那条登记。

## 11. 战役收口后的派生单任务(战役本身仍是收口状态)

| 单 | 内容 | 状态 |
|---|---|---|
| task-15 | `e2e-elitehubz`(尾巴 W-9) | ✅ `9ccbdbf` —— 并跑出盘点 #3 |
| task-16 | 停用不许拦派彩(盘点 #3,🔴 资金) | ✅ `c0b82e0` —— EH 3 处 + cg 1 处修好,PP 未改;守卫扩成「幂等锚之前只许参数校验」三家逐家证伪;E2E 实跑 $1020→$1050 / $90→$120 |
| task-17 | 退役 PP 电子(代码面) | ✅ `db811ce`(删 13 文件 / 88 文件改;EH 试玩通道经指挥官证伪确认完好;`prisma migrate diff` 证明零 DDL)|
| task-18 | 退役 PP 电子(数据面 + 文档);**`betting` 的执行交 PO 亲自做** | ✅ `911e180`(清理脚本 + 15 份文档;**生产库一行未动**,指挥官复核 8/13/20 未变;prod 闸经一次性空库实证会拒)—— **只剩 PO 在生产库执行那一步** |

⚠️ **T18 有一个不可逆点,派单里已写明**:目录那 8 行删掉之后**重建不了**(适配器已随 T17 删除,
没有任何目录同步能把它们拉回来)。执行前建议 PO 先备份那三张表的相关行。

## 12. 验收期实撞:EliteHubz 在线拨测用错 HTTP 方法(2026-09-05)

PO 手工验收时,指挥官查 `SystemState['elitehubz:health']` 发现:
`{"fails":11,"downSince":"2026-09-05T07:41:04Z","lastOkAt":null,"lastError":"HTTP 405"}`
—— **从未成功过一次**,服务状况页那张卡一直红着。

**根因**:`src/lib/elitehubzHealth.ts:47-48` 用 **POST** 打 `/api/sm/services/providers`,
而对方那个只读接口**只收 GET**。

**实测矩阵**(同一套签名 / 同一个 UA / 真凭据,只换方法与路径):

| 方法 | 路径 | 结果 |
|---|---|---|
| POST | `/api/sm/services/providers` | **HTTP 405** ← 拨测现在打的 |
| **GET** | `/api/sm/services/providers` | **HTTP 200 · `Code:0`** ✅ |
| POST | `/api/sm/services/allproviders` | HTTP 405 |
| **GET** | `/api/sm/services/allproviders` | **HTTP 200 · `Code:0`** ✅ |
| POST | `/api/sm/services/games` | 通(目录同步在用) |
| GET | `/api/sm/services/games` | HTTP 405 |

**影响面:只误报,不挡玩家。** `<provider>:health` 全仓只有一个消费方
(`cryptogameSettlement.ts:923` 的展示);`grep -c health` 在 `games.ts` / `launch.ts` /
`providerGames.ts` 三个文件全是 **0**。后果是**监控在说谎** —— 运营看到红灯会以为对方挂了。

**为什么会漏 —— 它被预告过,而预告没有承重**:task-08 自曝第 8 条原话
「EliteHubz `/providers` 的真实响应**没在本地验过**(betting_test 无 staging 凭据),
实现按 task-06 探针同一写法(签名 POST);第一次在配了凭据的环境跑就会有结论;
**判错的形态是那张卡红,不是静默**」。今天配上真凭据它就红了 —— **形态完全命中**。
问题在于「那张卡红」这个信号**与「对方真挂了」长得一模一样**,所以预告本身没起到作用:
看到红灯的人的第一反应是去查对方,不是去查我方的请求形状。

同批 `elitehubzHealth.ts:13-14` 的注释写着「2026-08-17 staging 实测这三个只读接口都通」——
那句话**没写方法**,而方法正是错的那一格(纪律 ②ˣ 的又一形态:字符串是对的,它指的东西变了)。

**归入教训 L-11**(见教训台账)。修法与判据见下方派单建议。

## 13. 验收期实撞二:「对方共 3366 款」在误导(2026-09-05)

PO 问「测试连接说 3366,卡片说在库 3333,到底哪个对」。实测四个数,**都对,但数的不是同一件事**:

| 数 | 是什么 | 现在显示在哪 |
|---|---|---|
| **3366** | 对方 API 返回的**原始条数**(`Value.Total`) | 测试连接:「目录可读,对方共 3366 款」 |
| **3336** | 去掉 **27 个重复游戏码**后,对方真正的不同游戏数 | 无处显示 |
| **3326** | 再去掉我方明确不做的 10 款(体育 Type3 ×2 + 其他跳过档 ×8) | 无处显示 |
| **3333** | 我方库里的行数 = **3326 + 7**(7 款今天刚从对方清单消失,标「维护中」) | 卡片「在库 3333 款」· 游戏库 |

**一款都没漏**(`3326 + 7 = 3333`,库内对账严丝合缝)。**给玩家的答案是 3326。**

**缺陷:那句话邀请了一个不可比的对比。** 「对方共 3366」与「在库 3333」并排出现,
运营的第一反应必然是「少了 33 款没同步进来」—— 而实际一款没少。3366 里含 27 个重复码
与 10 款我方不做的类型,3333 里含 7 款已从清单消失的。**两个数没有任何一端可以推出另一端。**

**顺带查出的潜在风险(今天无害,记着)**:对方返回里有 **27 个重复游戏码**,其中 **25 个两条记录数据不一致** ——
差的是 `Category`(13 vs 99)。我方 `EH_TYPE_SUBCATEGORY` 里这两个键都没登记,双双回落到
`EH_TYPE_CATEGORY[1] = 'egame'`,**所以今天两条记录算出同一个分类,谁覆盖谁都一样**。
风险在将来:一旦有人给 `1:13` 或 `1:99` 配了不同的分类,同一款游戏落哪个分类就取决于
**对方返回的先后顺序**(upsert 后写覆盖,静默)。现在没有任何信号会报出「对方给了重复码」。

**取证命令**(scratchpad `eh-count.ts` / `eh-dups.ts`,已跑):
拉全量 → 数 `Code` 去重 → 按 `Type` 过滤 → 与 `ProviderGame` 按 `missingSince` 分组对账。

**归入教训 L-12。** 修法与判据见派单建议(与 §12 的拨测方法错并成一张单)。

### 派生单任务(续)

| 单 | 内容 | 状态 |
|---|---|---|
| task-19 | 监控面不许说谎:拨测方法错(GET)+ 4xx/5xx 分开报 + 「对方共 N 款」改不诱导对比 + 重复码信号 | ✅ **`088a1ca`**(8 条守卫逐条证伪 · 2978/2978 · typecheck 0)。⚠️ **生产实例仍是旧构建,那盏灯要等发布才真正变绿** |
| task-20 | 「立即同步」按钮 + 同步周期可配(下限 1 小时写死)+ 启动通道卡读开关 | ✅ **`5bcee75`**(假配置面两向证伪 · 真库 E2E 5 条证明调度器真按配置认领 · 3029/3029)。**顺带自愈了 master 上的 `docFacts` 红** |

### task-19 收尾:那盏灯还会再红,直到发布(2026-09-05,指挥官核实)

修复本身是真的:`elitehubzHealth.ts` 已改 `method: 'GET'`,真凭据真跑一次拿到 `Code=0`
(`elitehubz:health.lastOkAt = 2026-09-05T08:25:48`)。

**但 :3000 上跑的是 `de51efd`(06:40 构建),不含本次修复。** PO 于 08:36 把两家开关重新打开后,
旧代码的拨测恢复出站,又开始写 405 —— 08:37 那一轮 `fails: 2`,而 `DOWN_THRESHOLD = 3`。
**所以那张卡会在几分钟内重新变红,而代码已经是对的。**

这是「修好了但没生效」的标准形态,**不是回归**。判据:发布后第一轮拨测应写出
`lastOkAt` 更新且 `fails: 0`;在那之前,服务状况页那一行的红**不可信**。

## 14. 验收期实撞三:EliteHubz `/start` 本地全 500,而演示环境能开(2026-09-05)

PO 在本地玩家端打 `eh:HSW_201325`,报「游戏启动失败:elitehubz 非 JSON 响应 (HTTP 500): <空>」,
并指出**同一款在演示环境能打开**。

**指挥官实测(真凭据、真接口,直接打 `/api/sm/services/start`)**:

| 厂商 | 游戏码 | Demo=false | Demo=true |
|---|---|---|---|
| HSW | HSW_201001 | **500 空体** | **500 空体** |
| JDB | JDB_120002 | **500 空体** | **500 空体** |
| JILI | JILI_1 | **500 空体** | **500 空体** |
| PRGM | PRGM_1001 | **500 空体** | **500 空体** |

**三条结论**:
1. **不是这一款的问题,是 `/start` 整个不通** —— 四家厂商、两个通道,八次全 500 空体。
2. **不是代码问题,也不是本轮改动引入的** —— **同一套凭据**下,读接口全通
   (目录同步今天拉了 3366 款、拨测 `GET /providers` 回 `Code=0`)。
   签名、API Key、站点码都是对的,**只有 `/start` 这一个动作 500**。
3. **`docs/prd/notes/2026-08-18-elitehubz-start-500-report.md` 的 2026-08-27 补注今天不复现。**
   那条写着「同一游戏 `Demo=true` 返 200、`Demo=false` 返 500」,并据此把根因指向
   「对方未登记我方 Callback URL」。**今天两个通道都是 500**,回到了报告正文最初的现象
   (「任何合法参数均返回 500」)。→ **那条补注要打勘误**;根因判断的依据没了,得重新问对方。

**本地的可对比项**(非密钥,给 PO 拿去和演示环境比):

| 项 | 本地 |
|---|---|
| 接口地址 | `https://product-api-staging.thisiscallbackurl.com`(**staging**) |
| 站点码 | `EH479` |
| 币种 | `MYR` |
| 游戏站域名 | (未配) |
| 我方出站 IP | `175.139.204.135` |

**差别只可能在环境层**,按可能性排:① 演示环境用的是**不同的接口地址**(生产 vs staging)或
**不同的站点码** · ② 出站 IP 白名单(演示环境在 Fly、有固定出站 IP,本机是家宽动态 IP)·
③ Callback URL 只对某一个站点码登记了。**这三条只有 PO 能对比**(要登演示环境后台看同一页)。

**归入教训 L-13。**

### §14 续:排除法做完,矛头指向对方服务端(2026-09-05,PO 确认两环境同一套凭据后)

**PO 确认**:演示环境(`http://137.66.5.186`,跑 `ba1f751`)与本地用的是**同一个接口地址、同一个站点码**。

**指挥官逐项排除(全部真调对方接口)**:

| 排除项 | 做法 | 结果 |
|---|---|---|
| 是不是这一款游戏 | 4 家厂商各取一款(HSW/JDB/JILI/PRGM) | 八次全 500 空体 |
| 是不是试玩通道没开 | `Demo` true / false 各一遍 | 都 500 |
| 是不是 `BackUrl` | 演示环境那个 IP · localhost · example.com · 空 | 都 500 |
| 是不是代码版本差异 | `git show ba1f751:…/client.ts` 与现版 diff `/start` 载荷 | **载荷形状逐字相同** |
| 是不是签名/密钥/站点码 | 读接口(目录 3366 款 · 拨测 `Code=0`)用同一套凭据 | **全通** |
| **是不是被 IP 白名单拦了** | 见下方「决定性一组」 | **排除** |

**决定性的一组**(同一次会话、同一套凭据,只改一个变量):

```
错的站点码    → HTTP 400  {"Code":907}                      ← 签名/站点校验生效
错的游戏码    → HTTP 400  {"Code":905,"Message":"Invalid GameCode."}  ← **请求进到了它的业务逻辑**
错的签名密钥  → HTTP 400  {"Code":907}
正常载荷      → HTTP 500  <空>                                ← **一切都对的时候它自己崩了**
```

~~**「错的游戏码」拿到 905 这一条排除了 IP 白名单**~~ ——
**⚠️ 勘误(2026-09-05 17:05,指挥官自纠):这个推理是错的。** 905 只证明请求走到了「校验游戏码」这一步,
**不能证明后面没有 IP 检查**。对方的流程若是「签名 → 站点 → 游戏码 → **IP/回调登记检查** → 建会话」,
那么错游戏码在第 3 步就返回 905(看不到第 4 步),而**全对的请求走到第 4 步才崩** ——
现象与实测**完全吻合**。IP 白名单**没有被排除,反而是现在的首要嫌疑**。

**结论(已按上方勘误修正)**:请求**通过了对方的签名、站点、游戏码三道校验**,然后在**某一步之后**抛异常(500 空体)。那一步是什么,只有对方知道 —— 但**它区分调用方**(见下)。
这不是我方代码、不是凭据、不是网络。与 2026-08-18 报告正文的原始现象一致,
而 08-27 那条「`Demo=true` 返 200」的补注**今天完全不复现**。

**唯一没验到的一半**:演示环境「能打开」这件事本身 —— 它的启动页要玩家会话(未登录 307 到 /login),
指挥官验不了。**而两边站点码相同**,同一个 `/start` 对不同调用方给不同结果,这件事我方解释不了。

**给对方的工单材料现成**:上面那组四行比任何描述都硬 —— 它证明请求格式正确、能被它自己的校验器读懂,
崩在它自己的业务逻辑里。比 08-18 那份「任何参数都 500」的报告有力得多。

### §14 再续:同一时刻的对照拿到了(2026-09-05 17:00/17:01)

**PO 17:00 在演示环境(`137.66.5.186`)成功打开 `eh:HSW_201325`;指挥官 17:01 从本地打同一款,仍 500 空体。**
同一个接口地址、同一个站点码、同一个游戏码、载荷形状逐字相同。

**→ 这条路径按「谁在调用」区别对待。** 而我方两边**唯一**的差别是**源 IP**:

| | 出站 IP |
|---|---|
| 演示环境 | `137.66.5.186`(固定) |
| 本地开发机 | `175.139.204.135`(**家宽,动态,会变**) |

**首要行动**:把 `175.139.204.135` 报给对方加进 `/start` 的白名单。
⚠️ **家宽 IP 会变** —— 所以「本地能不能开」这件事**不适合作为长期判据**;
真正要保的是**部署环境的固定出站 IP**(与交接文档里那条「上生产前要报对方加白名单」是同一件事)。

**顺带一条要对方改的**:被白名单拒绝时返回 **500 + 空体**是它们的缺陷 ——
正确做法是返回一个业务码(它们自己的码表里 907/905 这类)。500 空体让调用方无法自诊断,
我方为此查了两天。这条值得写进工单。

## 15. `/start` 500 结案 + 顺带修掉一个上膛的问题(2026-09-05,PO 另开会话查出,指挥官已核)

### 根因(诊断文档 `诊断-2026-09-05-start500-根因.md`,已随 `3082b59` 入库)

**对方在 `/start` 里回头调我方钱包 `auth` 去验那张启动票,而它调的是登记在册的那一个地址
(演示站 `137.66.5.186`)。本地铸的票只存在本地库,演示站不认识 → 回 `203 token_invalid`
→ 对方崩 → HTTP 500 空体。**

时间戳对齐的实测:本地 `09:16:51.789Z` 发 `/start` 得 500 ↔ 演示站 `09:16:52Z` 入站日志
`[elitehubz] ← auth … 业务拒:203 token_invalid`。Demo=true 那次同形。

**→ 除了演示站,任何机器都不可能启动成功。这是登记机制决定的,不是缺陷。**
`BackUrl` 彻底排除(演示站实际发的字符串已由 `git show ba1f751:fly.toml` + `flyctl secrets list`
坐实为 `http://137.66.5.186/games`,与指挥官此前的猜测一字不差)。
**对方真正的缺陷只剩一条**:票验不过时应回业务错误码,而不是 500 空体 —— 这一条仍值得发工单。

### 顺带修掉的真问题(§5 那条「顺带发现」的归宿)

`clientIp` 旧口径写「永远取最右项」,而 **Fly 追加到 `X-Forwarded-For` 最右的是我方 app 自己的
公网地址**(Fly 文档原话 + 四次探针实测,其中一次带伪造 XFF 结果不变)。

- **后果一**:游戏方回调的 IP 白名单**一配就把对方全部回调拒光**。两个 `*_ALLOWED_IPS`
  当前留空 = 该闸不启用,**今天零影响**,但这是个一配就炸的雷。
- **后果二(比诊断文档写的大)**:同一口径还喂**会话来源 IP / 按 IP 限流 / 玩家归属地**。
  生产库 33 条会话来源 IP 全空、最后一条停在 08-31,而 `TRUSTED_PROXY=1` 是 09-01 上线的 ——
  **下一个登录的玩家开始,这三样会全站变成同一个值**;而那个值**非空**,自检只判「取不到」,
  所以一路绿灯。**「取不到」与「取到一个恒定的错值」后果一样,而后者没有任何信号。**
- 修法:按部署形态分岔取值(Fly 走 `Fly-Client-IP`);**唯一没实测到的假设**(Fly 一定发该头)
  **接到了服务状况页**而不是写进注释 —— 头真来了永不出现,没来当场黄灯。
- **数同类**:EliteHubz 路由自己写了一份取 IP、还逐字复制了一份白名单判定。它逃过守卫是因为
  那条守卫钉的是**一张写死的四文件名单** —— **名单式守卫对每一批新代码都是瞎的**(与 ②ᶻ″ 同源)。
  已收编,守卫改成扫全仓找内联解析。

**指挥官核实**:typecheck 0 · `npm test` **3049/3049** · `docs:check` 绿(181 路由 / 306 lib)·
`clientIp` 确已按形态分岔 · EliteHubz 路由的私有实现已收编。已随 `3082b59` 提交。

**勘误(2026-09-05 晚,指挥官)**:上面那行「已随 `3082b59` 提交」**不完整** —— 该提交漏了两个新增文件(`src/lib/clientIpSpec.ts` 判定本体 + `test/clientIpSpec.test.ts` 15 条守卫),而 `clientIp.ts` 已经 import 它。我核实的四项全在工作树上量,**没有对着提交本身核**;干净 checkout 上 typecheck 会红。20:36 由另一会话 `46ca3ec` 补齐(含 CHANGELOG)。IP 修复的**完整落地提交是 `46ca3ec`**,不是 `3082b59`。教训进 L-16。

### 教训 L-14(见台账)

## 16. task-21 指挥官独立核实(2026-09-05,不采信回报)

核实**对着提交 `7161164`** 做,不在主树量(协议 §6 L-16 本身)。取证命令与输出:

| # | 判据 | 我自己跑的 | 结果 |
|---|---|---|---|
| 1 | 提交本身能编译 | `git worktree add --detach <tmp> 7161164` + 软链 `node_modules` → `npx tsc --noEmit` | **EXIT=0**;三个新增文件都在提交里(`--diff-filter=A` = 3) |
| 2 | **重放事故本体** | worktree 检出 `3082b59^`,把 `3082b59` 的 `clientIp.ts` 暂存、`46ca3ec` 的 `clientIpSpec.ts` 只放工作树 | **EXIT=1**,点名 `src/lib/clientIpSpec.ts`、说「在工作树里找到但没被暂存」、给出 `git add src/lib/clientIpSpec.ts`;补 add 后 **EXIT=0** |
| 3 | 大提交里也真会红(防空转) | `db811ce`(75 文件)全量暂存后抽掉新增的 `src/lib/ehDemo.ts` | **EXIT=1**,四个消费方逐个列出,`@/lib/ehDemo` 与 `./ehDemo` 两种写法都认 |
| 4 | 不误拒(**我自选的四个提交**,与执行会话选的三个不重合) | `46ca3ec`(3 文件)/ `db811ce`(75)/ `c0b82e0`(8)/ `5bcee75`(22),按 `--diff-filter=AM` 逐路径暂存 | 四个全 **EXIT=0** |
| 5 | **真钩子端到端** | 临时仓按交付后文档那条 `ln -sf ../../scripts/commit-msg-checks.mjs .git/hooks/commit-msg` 装上,提交一个 import 了未 add 文件的改动 | `git commit` **被拒(EXIT=1)、提交没落地**;补 add 后落地,两道检查都打印了结论 |
| 6 | 注释 / 字符串里的 import 不误拒 | 造 `// import … from './deletedModule'`、块注释、字符串里的 import | **EXIT=0** |
| 7 | 多行 import 真的认得出 | 造 `import {\n a,\n b,\n} from './missingMulti'` | **EXIT=1**,点名 `./missingMulti`(执行会话自曝①的修复经我复验有效) |
| 8 | 主树全量 | `npm test`(交付的 7 个文件与提交逐字节一致,`git diff 7161164 -- …` 为空) | **3063/3063 pass · 0 fail**,总数 3049 → **3063**(只增不减 = 没有测试文件被静默停跑);`docs:check` 绿 |

**顺带确认执行会话报的那个已存在缺陷是真的**(我自己复现):
```
$ ln -sf ../scripts/changelog-completeness.mjs hooks/commit-msg && ./hooks/commit-msg
argv1=…/hooks/commit-msg
$ node -e "console.log('…/hooks/commit-msg'.endsWith('changelog-completeness.mjs'))"
false
```
即 **L-04 那道守卫从装上那天起就是空的** —— 按交接文档的命令软链之后,主模块判据恒假、`main()` 从不执行。
这台机器一直没装钩子(`.git/hooks/commit-msg` 不存在),所以没人撞到,但**已经按旧命令装过的机器要重新装一次**。
形态归入 L-14 同族(「取不到」有信号、「取到一个恒定的假值」没有):守卫存在、可执行、零输出、恒过。

**结论:task-21 判据全部满足,交付可信。** 两个提交只碰自己的路径(`7161164` 七个文件 / `7528a53` 一个),
无别人的在途文件被卷入;我的三个核实 worktree 已 `remove --force` + `prune`。
