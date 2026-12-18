# T03 · 启动页与玩家提示(盘点 #8 · #16 · #17 · #21)

> 战役「三方游戏修复」第 3 单(**B 档**:玩家页 + 行为数据页 + 启动适配器一处,跨 2 层,不碰资金)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`。落实的裁决:**D-246**(同批三单的三条规矩)· **D-249 ③**(#21 不等对方确认返回按钮)· **D-251**(返回地址取法)。
> 盘点原件 `docs/inventory/audit-2026-09-15-三方游戏.md`:**开工先读 §2 的 #8 #16 #17 #21 四行。**
> **从 master 起分支**(`f712dea0` 或更新),在自己的 worktree 里干活。

## 1. 背景

玩家点开一款三方游戏,我方向游戏方要一个启动地址再跳过去。要地址失败时,启动页现在把**错误原文直接印给玩家**:「游戏供应商尚未接入 —— 平台后台『游戏供应商』→ … 未配齐」「请联系技术:多为我方回调地址未登记」、对方英文原文、`provider_http_502`。埋点那边专门不记原文,页面却原样展示。两个失败分支也没有页面标题。

运营侧同样看不清:「未上架或不可用」那个分支根本不发失败事件;适配器抛「游戏不存在」匹配不上关键词,落进「未知」(本机 cryptogame 4 条失败全是「未知」);**没有任何按原因的占比汇总**,只能在事件流里逐条翻。

另两件小事:资金保护态的「欠款」档,账户页横幅只说「请联系在线客服」,其实充值补平会自动解除 —— 可自助解决的玩家被引去排队;EliteHubz 启动时传给对方的「返回地址」读部署环境变量 `APP_URL`,多品牌部署下玩家从游戏里点返回可能落到别的品牌、会话丢失。

## 2. 范围 + 明确不做

### A · #8 启动失败按原因给人话
- 启动页 `src/app/games/launch/[code]/page.tsx`:
  - `catch` 分支(`:82-86`)**不许再渲染 `e.message`**;按 `launchFailureReason(e)`(`src/lib/launchFailureSpec.ts:61`)的类别映射成**玩家文案**。玩家文案与后台用的 `LAUNCH_FAILURE_REASON_LABELS`(`:30`,写给运营看)**分成两份**:玩家那份新建在同一纯层里,每个类别一条。
  - 「未上架或不可用」分支(`:43-50`)同样给人话。
  - **两个失败分支都补标题**(`h1`,可见或 `sr-only` 你按版面定;成功分支的标题在 `GameHeader.tsx:21`)。每页有且只有一个 `h1`。
- 文案口径(`.claude/rules/frontend-aurora.md`「玩家文案一律不指方位」):说入口名「联系在线客服」,不写「右下角」;不写后台菜单路径、不写对方原文、不写内部代号。**写好之后文案原文列进回报第 ①,PO 在首个可见单实机时过目**。
- **客服入口必须点得到**:启动页属于下注沉浸页(顶栏与底部 Tab 双端都隐藏,判定 `aurora/gameRoutes.isBettingPath`),而客服悬浮球在 <1024px 被隐藏 —— 只写一句「联系在线客服」的话,**手机玩家在这一页一个客服入口都没有**(与忘记密码页 2026-09-05 那次同形)。失败页放一个 `SupportEntry`(调起动作单源 `lib/openSupport.ts`)。守卫**按屏宽形态拆开钉**:手机那一半必须有入口。

### B · #16 失败事件补全 + 按原因占比汇总
- 「未上架或不可用」分支补发 `gameLaunchFailed`(新增一个原因类别,如 `unavailable`,加进 `LAUNCH_FAILURE_REASONS`)。
- `launchFailureReason` 的关键词匹配补上「游戏不存在」这类适配器原文(去两家适配器 `src/integrations/{cryptogame,elitehubz}/client.ts` 里**只读** grep 它们抛出的中文 / 英文原文,逐条归类;归不进任何已有类别的**不硬塞**,写进回报)。
- 行为数据页(`src/app/admin/analytics/`,读侧唯一消费方 `src/lib/analyticsQuery.ts:355-358`)加「三方游戏启动失败 · 按原因占比」:时间窗内 打开次数 / 失败次数 / 失败率 + 按原因分行(次数、占比)。**租户作用域**;聚合**必须带时间窗下界**、在数据库里聚合(不许把事件拉进内存数)—— 「规模:增量不许再犯」。
- 口径只一份:原因中文名只从 `LAUNCH_FAILURE_REASON_LABELS` 来,汇总与事件流摘要共用。

### C · #17 欠款档横幅说清可自助解除
- 账户页 `src/app/(member)/account/page.tsx:132-150` 那条横幅:按 `user.fundsHoldReason` 分档,**欠款(负余额)那一档**说清「充值补平后自动解除」;其它档照旧「联系在线客服」。原因键从 `src/lib/fundsHoldSpec.ts` 取,不手写字符串。
- ⚠️ 标题「账户处于资金保护中」**一字不改**(`test/fundsHold.test.ts:147` 钉着;那个文件本批 T01 在改,**你不碰它**)。你的新守卫写新测试文件。
- 不做:保护态玩家进得去游戏却每注被拒的提示、派彩 / 退款回正不解除负余额档 —— 两件都进 roadmap(T05 登记)。

### D · #21 EliteHubz 返回地址用租户自己的域名(D-251)
- `src/integrations/elitehubz/client.ts:185` 的 `BackUrl` 现在读 `APP_URL`。改为:**本次请求的 Host,且该 Host 属于这个租户的 `TenantDomain`** → 用它(协议头按全站既有取法,别手读转发头);不属于 / 取不到 → 回落 `APP_URL`。
- 为什么要核归属:Host 头是玩家可控的,不核就是一个开放跳转(把玩家从游戏里送到任意站点)。
- 从启动页把「对外来源」经 `launchProviderGame` 的参数传下去(启动页已在用 `headers()`);两家适配器签名的改动只加一个可选参数,cryptogame 不用它。

### E · 知识库
- `docs/knowledge-base-player.md` 补「三方游戏打不开 / 启动失败」玩家口径(先读文件顶部写法约定:不写具体数值);欠款档「充值补平自动解除」若文中有保护态口径一并对齐。

### 明确不做
- 不改 `src/integrations/*/wallet.ts`、回调路由、`src/lib/ehRefundSpec.ts`、`src/lib/serviceHealth.ts`、`test/fundsHold.test.ts`(T01);不改 `src/lib/cronDegraded.ts`、`src/app/admin/limits/`、`src/lib/providerLimitsSpec.ts`(T02)。
- 不改适配器抛出的错误原文(那些是运营 / 日志看的),只在页面侧映射。
- **不改 `prisma/schema.prisma`,本单不新增模型、不加列**。
- 不写 `docs/CHANGELOG.md`(指挥官写)、`docs/product-architecture.md` / `docs/features.gen.py`(T05,要点写回报第 ④ 段)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/launchFailureSpec.ts`:玩家文案表 · 新原因类别 · 关键词补全 + 单测 |
| 2 | 启动页两个失败分支:人话 + 标题 + `SupportEntry` + 未上架分支发事件 |
| 3 | 行为数据页「启动失败按原因占比」+ 读侧聚合 |
| 4 | 账户页欠款档横幅 |
| 5 | `src/integrations/elitehubz/client.ts` 返回地址 + 启动参数透传 |
| 6 | 守卫(新测试文件)|
| 7 | `docs/knowledge-base-player.md` |
| 8 | 证伪留档 `docs/campaigns/2026-09-15-三方游戏修复/verify/t03/*.log`(不 `git add -f`)+ `证伪摘要.md`(进 git)|
| 9 | 实机记录 `verify/t03/实机记录.md` |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ❌ | 只改提示与埋点 |
| 新增模块 / 新文件落点 | ✅(条件)| 有新文件就 `npm run docs:sync`(合并冲突只在 AUTO 块时指挥官重跑,D-252)|
| 新增功能 / 阶段推进 | ❌(不归你)| `product-architecture.md` 由 T05 回写 |
| 已实现功能 → 功能清单 | ❌(不归你)| 「启动失败占比」是新功能,T05 加 `ROWS` |
| 「加功能要动哪几层」 | ❌ | 约定没变 |
| 玩家端设计 token / 组件原语 | ❌ | 不新增基元(缺基元先停下报)|
| 新增 / 改后台页面 | ✅ | 行为数据页实机见 §4 L |
| 玩家侧规则 / 状态词 → 知识库 | ✅ | `docs/knowledge-base-player.md`(**本批只有你写它**)|
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有(`APP_URL` 仍是回落值,不新增)|
| CHANGELOG | ❌(不归你)| 指挥官写 |

### 取证(master `f712dea0`,2026-09-15,指挥官逐条核过)

```
① #8 启动页印原文;未上架分支不发事件
$ grep -n "游戏启动失败:{e instanceof Error\|该游戏未上架或不可用\|gameLaunchFailed(prisma\|launchFailureReason(e)" "src/app/games/launch/[code]/page.tsx"
(四处都在:未上架分支 <p>该游戏未上架或不可用。</p> 无埋点;catch 分支先发 gameLaunchFailed、再渲染
 <p …>游戏启动失败:{e instanceof Error ? e.message : '未知错误'}</p>)
$ grep -n "export const LAUNCH_FAILURE_REASONS\|export const LAUNCH_FAILURE_REASON_LABELS\|export function launchFailureReason" src/lib/launchFailureSpec.ts
17:export const LAUNCH_FAILURE_REASONS = [
30:export const LAUNCH_FAILURE_REASON_LABELS: Readonly<Record<LaunchFailureReason, string>> = {
61:export function launchFailureReason(e: unknown): LaunchFailureReason {

② #16 唯一读侧消费方
$ grep -n "case 'game.launch_failed'" src/lib/analyticsQuery.ts
(在 summarize() 里,用 LAUNCH_FAILURE_REASON_LABELS 把 reason 翻成中文,只做单条摘要,无汇总)

③ #17 账户页横幅;钉着标题的守卫(T01 在改那个文件)
$ grep -n "账户处于资金保护中\|请联系在线客服协助处理\|user.fundsHoldReason &&" "src/app/(member)/account/page.tsx"
(user.fundsHoldReason && … 账户处于资金保护中 … 提现与下注暂不可用,充值与查看记录不受影响。请联系在线客服协助处理。)
$ grep -n "账户处于资金保护中" test/fundsHold.test.ts
147:  assert.match(page, /账户处于资金保护中/, '那一行没说清账户处于什么状态');

④ #21 返回地址读部署变量;租户域名表无「主域名」
$ grep -n "BackUrl" src/integrations/elitehubz/client.ts
185:      BackUrl: `${(process.env.APP_URL ?? 'http://localhost:3000').replace(/\/$/, '')}/games`,
$ awk '/^model TenantDomain /,/^}/' prisma/schema.prisma
model TenantDomain {
  id        String   @id @default(cuid())
  tenantId  String
  host      String   @unique // e.g. "brand-a.example.com"
  createdAt DateTime @default(now())
  ...
  @@index([tenantId])
}

⑤ 客服入口单源(失败页要用)
$ ls src/lib/openSupport.ts && grep -rln "SupportEntry" src/components | head -3
src/lib/openSupport.ts
(SupportEntry 组件所在文件,开工 grep 定位)
```

## 4. 完成判据

### 行为
- [ ] 让适配器抛出 `launchFailureReason` 的**每一个**类别各一次(单测 / 夹具),启动页渲染的文案逐类与玩家文案表一致;**任何类别下 DOM 里都找不到**「平台后台」「请联系技术」「provider_http_」、英文原文。
- [ ] 「未上架或不可用」分支:显示人话 + 发一条 `game.launch_failed`(原因 = 新类别)。
- [ ] 两个失败分支各有且只有一个 `h1`。
- [ ] 适配器原文「游戏不存在」这类(你 grep 出来的清单逐条)归到正确类别,不再落「未知」。
- [ ] 行为数据页:造 10 次打开 + 3 次失败(2 条 A 类、1 条 B 类)→ 显示失败率 30%、A 类 2 次 67%、B 类 1 次 33%;时间窗外的事件不计;**他租户的事件不计**。
- [ ] 账户页:欠款档玩家看到「充值补平后自动解除」;其它档看到「联系在线客服」;标题两档都是「账户处于资金保护中」。
- [ ] EliteHubz 启动:请求 Host 属于本租户 → `BackUrl` 用它;Host 是别的租户的域名或任意串 → 回落 `APP_URL`(单测覆盖三档)。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项,≥ 6 份)
- [ ] 启动页不许渲染 `e.message`:把原文加回去 → 红;构造一个 `${err.message}` 变体 → 红。
- [ ] 玩家文案表覆盖 `LAUNCH_FAILURE_REASONS` 全部类别:删掉一条 → 红(用类别清单循环,不手写几条)。
- [ ] 失败页客服入口**按屏宽形态拆开钉**:删掉手机那一半的入口 → 红(不许合成「至少有一个入口」,`frontend-aurora.md`「入口守卫要按屏宽形态拆开钉」)。
- [ ] 占比汇总的原因中文名来自 `LAUNCH_FAILURE_REASON_LABELS`:手写一份 → 红。
- [ ] 返回地址核归属:去掉 `TenantDomain` 归属判断 → 「他租户域名」用例红。
- [ ] 欠款档文案:把欠款档改回通用文案 → 红。
- [ ] 证伪在独立 worktree 做,每次各自 `cp` 新备份,恢复命令里不许出现 `git`,恢复后 `cmp`;核对每份报错文案点名了被拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(先记开工基线);`npm run docs:check` → `EXIT=0`。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
起连 `betting_test` 的实例(`next dev`,做法见 `docs/operations.md`「后台页面的实机验收」;玩家端按 Host 解析租户 —— 自建夹具租户时同时建 `TenantDomain { host: '<slug>.localhost' }`,清理时一并删),`实机记录.md` 写:
- **玩家启动失败页**:**375px 与桌面(1440)各一份** DOM 证据或截图 —— 人话文案、标题、客服入口在两种宽度下都**点得到**(手机那一份要证明悬浮球被隐藏时仍有入口)、无横向滚动;
  本机连游戏方大概率超时,**失败页正好能看到**;若要看特定类别,用夹具让适配器抛对应错误。
- **账户页欠款档横幅**:375px 与桌面各一份;昼夜两模式各看一眼(`data-mode="light"`)。
- **后台行为数据页新块**:**列宽**(各列实测宽度)、1350 与 1920 两种宽度下有无**横滚**(`scroll.x` = 列宽之和)、**行高**是否逐行一致(admin-design「一格里元素数量不许随数据变」);
- 控制台零报错(属性类水合告警只在 `next dev` 下打印);
- 实例是你这个分支起的:端口、`NEXT_DIST_DIR`、提交哈希;关实例后 `git diff tsconfig.json` 为空;夹具跑完删、回查残留 0。

## 5. 文件触碰面

```
src/app/games/launch/[code]/page.tsx
src/lib/launchFailureSpec.ts
src/lib/analyticsQuery.ts · src/app/admin/analytics/      (启动失败占比)
src/app/(member)/account/page.tsx                          (横幅一段)
src/integrations/elitehubz/client.ts                       (只改 BackUrl 与参数)
src/integrations/launch.ts(启动参数透传,开工 grep 定位 launchProviderGame 所在文件)
src/lib/(如需新读侧聚合文件)
test/(新守卫文件)
docs/knowledge-base-player.md · docs/modules.md(条件)
docs/campaigns/2026-09-15-三方游戏修复/verify/t03/
```
**只读参照** `src/integrations/cryptogame/client.ts`(grep 错误原文)、`src/lib/fundsHoldSpec.ts`(原因键)、`src/lib/openSupport.ts`。**不碰** `src/integrations/elitehubz/wallet.ts` · `src/integrations/cryptogame/wallet.ts` · `src/app/api/integrations/` · `src/lib/ehRefundSpec.ts` · `src/lib/serviceHealth.ts` · `test/fundsHold.test.ts`(T01)· `src/lib/cronDegraded.ts` · `src/app/admin/limits/` · `src/lib/providerLimitsSpec.ts`(T02)· `prisma/` · `docs/CHANGELOG.md` · `docs/product-architecture.md` · `docs/features.gen.py` · `docs/flows.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,主树有人在途就在回报里写明。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里(纪律 ②ᶠ)。
- **D-246 同批三条**:① 不许改同批 T01 / T02 的代码文件(见 §5「不碰」);② 新守卫一律写新测试文件;③ 必须改下面这些**共读测试文件**时先停下报指挥官:`categoryOverrides` · `cryptogameContract` · `ehRefreshTokenClockKeys` · `elitehubz` · `fundsHold` · `providerBatch20260807` · `providerGate` · `providerSourceSwap` · `singleSiteRegistry` · `bareThrowBaseline` · `ehDemoChannel`(均在 `test/` 下,`.test.ts`)。
- **玩家端**:动手前读 `.claude/rules/frontend-aurora.md`(文案不指方位 · 入口守卫按屏宽拆开钉 · 每页一个 `h1` · 首渲染不许取服务端与浏览器必然不同的值 · 颜色只用 `--au-*` 令牌);读 `docs/design-system.md` 的基元清单,**页面禁止私有样式类**。
- **后台页**:读 `.claude/rules/admin-design.md`(列宽走档位常量 · `scroll.x` = 列宽之和 · 空态 `AdminEmpty`)。
- **隔离**:读 `.claude/rules/multi-tenant-isolation.md`;汇总查询带 `tenantId`;Host 不核归属不许用。
- 造数据与实机只连 `betting_test`;本机 `betting` 只许读。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。

### 提交
```
T03 启动页与玩家提示:启动失败按原因给人话 + 客服入口 · 失败占比汇总 · 欠款档横幅 · EliteHubz 返回地址用租户域名(盘点 #8 #16 #17 #21)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:合并验证目录里对合并提交跑 typecheck / 单测;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上;实机记录里玩家页 375px + 桌面、后台页三维齐。
- 本单并入**收口关卡**(plan §5);若它是第一个合入的可见单,合入后 PO 五分钟实机(启动失败页手机 + 桌面 · 行为数据页新块 · 账户页横幅),顺带过目玩家文案原文。
- 收口前 PO 实机走 plan §4 第 9 条。
- **回报固定五段**:① 做了什么(文件级;玩家文案原文逐条;适配器原文归类清单)② 物证(`EXIT=`;证伪摘要;实机记录)③ 停下来的问题(没有写「无」)④ 未做的与原因(含给 T05 的回写要点)⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(B)与理由。
