# T05 · 钱包测试进流水线 + 守卫形态修正 + 共享文档统一回写(盘点 #11 · #26 · D-263 · D-267 · D-269)

> 战役「三方游戏修复」第 5 单(**B 档**:两个 E2E 脚本改造 + 四处守卫形态 + 多份共享文档回写,跨 2 层,不碰钱包业务逻辑本身)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`。落实的裁决:**D-249 ⑥**(共享文档由本单统一回写)· **D-263**(租户作用域守卫盲区)· **D-267**(N3/N4 守卫形态 · 三项已知接受项文档标注)· **D-269**(规则原文 · PO 验收清单,后者指挥官已直接改完不用你动)。
> **前置单已全部合入 master**:T01(`e0b310b0`)· T01b(`421d7048`)· T02(`99de994f`)· T03(`2df548ae`)· T04(`cba5646c`)· T07(`4ea191ec`)。T01 独立关卡验收 🟢 通过(重判报告 `docs/reviews/REVIEW-三方游戏钱包资金检查-重判-2026-09-15.md`)。
> **从 master 起分支**(`e1f3701c` 或更新),在自己的 worktree 里干活。

## 1. 背景

本单是收尾单,做两类事:
1. **两家钱包的行为测试一直在 CI 跳过的那张表里**(`SKIP_HTTP=1`,`.gitea/workflows/deploy.yml:172`),自动化闸一次都没拦过钱包改动——09-06~09-10 EliteHubz 用例真的停跑过四天没人发现。这轮五个单新写的 `scripts/e2e-wallet-fund-gates.ts` 已经证明「直接调钱包导出函数 + 路由处理函数,不需要 `next build`」这条路可行,本单把旧的两个 HTTP 版脚本也改成这个形状,挪进真正会跑的那张表。
2. **战役开发过程中攒了一堆「给 T05 的回写要点」**,散落在六个子代理的回报里,本单一次性收口:四处守卫形态问题、多份共享文档、两句规则原文(需要你交 PO 过目才能真正改进规则文件)。

## 2. 范围 + 明确不做

### A · #11 两家钱包 HTTP E2E 改函数调用、挪进 CI 会跑的表
- `scripts/e2e-elitehubz.ts` 与 `scripts/e2e-cryptogame.ts`:把 `fetch(\`${BASE}${path}\`, …)` 的调用改成直接 `import` 并调用钱包导出函数(`ehDeduct` / `ehWin` / … 、`cgBet` / `cgWin` / …)与回调路由的处理函数,不再需要 `BASE_URL` / `next build` 起实例。**照抄 `scripts/e2e-wallet-fund-gates.ts` 已经验证过的模式**,不要另起一套。
- 改完之后:
  - `scripts/test-rewards.mjs` 里这两行从 `httpSteps`(`SKIP_HTTP=1` 会跳过)挪到 `steps`(真正会跑的那张表);
  - `docs/roadmap.md` 那一行 🔴(`EliteHubz 无缝钱包补一条运行时回归`,约 `:91`)改写:用例已经存在且已进 CI 流水线,不再是「行为一次没跑过」——**原文改动列进本单要点 ⑤,交 PO 过目**(散文类计划文档,不是规则文件,但内容会被下一个人当作「已解决」的依据,谨慎起见一并过目)。
- **不许改这两个脚本原有断言的判据**,只改「怎么发起请求」这一层;所有既有断言必须逐条照原样通过。
- `test/regressionCoverage.test.ts`(盘点 #11 提到的「每家要有 E2E」守卫)按新形态核实一遍:它现在只核「脚本路径字符串出现过」,改完之后请确认它确实能核到「进了会跑的那张表」而不只是「文件存在」;需要收紧的话一并改,写进回报理由。

### B · 守卫形态四处(D-263 · D-267)

#### B1 · D-263 租户作用域守卫的判据盲区
- `test/tenantScopeGuard.test.ts` 的 `ROW_SCOPED` 正则(`:41`)把 where 里带 `id:`(含 `id: { gt: … }` / `id: { notIn: […] }` 这类**范围**条件)一律当成「按行收敛」放行——但只有**等值** `id: '...'` 或**在列表里** `id: { in: [...] }` 才是真的「只查特定几行」,`{ gt }` / `{ notIn }` 这类是跨租户的范围查询,今天被误判成安全。
- **收紧判据**:只认「等值 id」与「`id: { in: [...] }`」两种形状为按行收敛,其余(含 `gt` / `lt` / `gte` / `lte` / `not` / `notIn` 等范围或否定操作符)不再豁免。
- `src/lib/crossTenantSweeps.ts`:T02 因为这条守卫误判被迫删掉的 `cryptogameRecon.ts` 的 `theirsBy` 那条跨租户登记(孤儿扫描,原来在 `:117` 附近),**收紧判据之后恢复这条登记**(理由沿用它原来的登记理由:孤儿扫描是跨租户任务)。
- 证伪两个方向:构造一个 `id: { gt: 'xxx' }` 且确实跨租户的查询 fixture → 新判据下必须被守卫捕获(不再误判为按行收敛);构造一个真正 `id: { in: [...] }` 的按行查询 → 仍然放行,不许误伤。

#### B2 · N3 白名单守卫认不出内联判状态
- `test/betLimits.test.ts` 的 `PRE_IDEM_ALLOWED` 白名单(`:236` 附近)扫的是「幂等短路之前出现过哪些**函数调用**」——T01 关卡验收证伪时,在 `cgBet` 防重复之前插了一句内联 `if (user.status !== 'ACTIVE') throw new ...Error(...)`(不调用任何函数,直接访问字段判断),守卫全绿,因为它不在「函数调用」这个检测范围内。
- **收紧方向**:守卫除了扫函数调用,还要能识别「直接读取运行时状态字段并据此分支」这类内联写法。具体判据形状你设计(例如:扫幂等短路之前的代码段里,是否出现了 `if (...)` 分支且条件里引用了 `user.` / `player.` / `account.` 这类运行时对象的属性,而不是走白名单函数)。**不要求做成通用的静态分析**,只要能堵住「插一句内联 if 判状态」这个具体证伪场景即可,过度设计的边界见 `docs/product-goals.md` 第七节。
- 证伪:往幂等短路之前插一句内联状态判断(不经过白名单函数)→ 必须被守卫捕获;白名单里的函数调用、纯参数校验、`if (!roundId)` 这类不读运行时状态的判断 → 不许误伤。

#### B3 · N4「计数失败不许变 500」守卫是文本匹配
- `test/providerInboundReject.test.ts:149` 与 `test/providerUnsupported.test.ts`(同形,先找到对应行):`assert.match(fn, /try \{[\s\S]*\} catch \(e\) \{[\s\S]*console\.error\(/, ...)` 只检查函数体里出现过 `try {` 和 `catch` 与 `console.error(` 这几个字符串,不检查**记录点的调用本身**是否真的被包在 try 块里——T01 关卡验收证伪时在 `try` 之前插了一个 `throw`,守卫照样绿。
- **收紧方向**:改成结构性检查——记录点的调用(写库 / 发告警那一行)必须出现在 `try` 到匹配的 `catch` 之间的**范围内**,而不是全文件正则命中过这几个字符串。可以用现有的 `regionFrom` 或 `fnBody` 一类切片工具(仓库里其它守卫已经在用),不要再写一个新的全文件正则。
- 证伪:在 try 块之前插入会抛异常的代码 → 必须被守卫捕获;记录点确实在 try 块内 → 不许误伤。

### C · 三项已知接受项的文档标注(D-267)
在 `docs/integrations.md`(EliteHubz 或钱包相关章节,你定具体位置)标注为「已知接受,非缺陷」,各一句 + 理由:
1. 派彩 / 冲正侧的币种检查仍排在防重复短路之前(下注侧已挪,派彩侧本次不动,理由:结算币种改动后重投被拒的风险接受,详见 `verify/t01/恒定量.md`);
2. 入站拒绝计数写入非原子,拒绝风暴时可能少记,但至少记一次且告警照发;
3. 回调被拒 / 契约偏离告警无最低次数门槛(D-257),先上线观察,上线后按实测量复核。

### D · 共享文档统一回写(D-249 ⑥)

**下面每一份都要逐条核对、写完整,不要只写摘要**。信息来源是各单回报的 ④ 段,已经逐条摘录在下面,你只需要落地,不用重新去读六份原始回报(除非某条要点你觉得需要更多上下文)。

#### D1 · `docs/product-architecture.md`(三方游戏 / 钱包状态段)
- 三方钱包新增:重新结算两道检查(局内必须有下注、作废/取消过拒收)· 两家作废检查共用一份 · 封号不再打断已受理注的重投 · 平台服务状况页新增「游戏方回调被拒」「游戏方契约偏离」两行 · EliteHubz 批量两段地址兜底 · 重开局 Type 18/15 都收 · 验签两种编码口径都认 · EliteHubz 新增 BetNSettle 动词(一次回调下注+派彩,接口总数**不变**,203 条)· 三方局无对方和局标记时判「已结算」不判「和局」。
- **删除**过期说法:「作废后派彩照常入账」这类文案(`PendingRoundsPanel.tsx` 相关文案 T04 已经在代码里改了,这里是同步状态文档描述)。
- 新增:租户三方资金阈值只许收紧、`/admin/limits` 页新增「三方游戏资金闸」一块;接入面数值字段保存时校验;孤儿注退款按水位处理不再饿死;两家注单拉取按游标补拉最多 7 天;EliteHubz 注单拉取按对方文档时间窗与日期格式对齐。
- 新增:三方游戏启动失败按原因给玩家人话 + 手机端客服入口;行为数据页新增「三方游戏启动失败按原因占比」;资金保护欠款档账户页横幅说明可自助解除;EliteHubz 返回地址核租户域名归属。
- 新增:注单导出不再截断(超限拒绝)· 导出六列补齐、状态列中文 ·「有效投注」改名「输赢额」· 平台悬单表排除已退役供应商 · 悬单折叠补游戏码。
- 事实包里「租户可收紧平台阈值」一类过期说法改成「只许收紧」。

#### D2 · `docs/integrations.md`
- 《接一家新供应商要动哪几处》清单第 10、11 行(T01 已经按 D-256 改过第四列,这里确认无需再动,如有遗漏补齐)。
- EliteHubz 回调新增 BetNSettle 一节;批量两段地址兜底;重开局 Type 18/15;验签两口径;金额格式非法回参数错(不再是 -1)。
- 一家供应商可能不止一个下注入口(BetNSettle 是 EliteHubz 的第二个下注入口),接入新供应商时逐入口而不是逐供应商登记。
- EliteHubz Bet Data 请求窗改为「当天零点到次日零点,带时区」;返回日期两种格式(ISO / 日-月-年 12 小时制)都认;认不出计数进黄灯;请求体 `SiteCode` 字段待联调确认(不确定是否需要去掉)。
- 回调拒绝现在有统一计数与告警出口;C 节那三项已知接受项(见上)。

#### D3 · `docs/roadmap.md`
- `:91` 附近那行 🔴(EliteHubz 无缝钱包缺运行时回归)按本单 A 节的结果改写为已解决状态,原文过目见要点 ⑤。
- 新增一条:AI 客服注单号回查在 BetNSettle 局上仍显示「编号未分配」(T07 发现,纯展示不影响资金,`src/lib/cryptogameOrders.ts` 的 `ourBetTxRefOf` 需要接上 BetNSettle 的候选函数,约十行改动)——进任务池,不在本单修。
- 新增一条(#27 规模,T04 顺手量到):2 万局堆在窗口内时注单页服务端首屏 60~86 秒,导出超限判断要等数据折叠完才拒绝(约 38 秒);建议只算总数的探针或把折叠下推,进「规模:先量再定」那一档,不在本单修。
- `docs/inventory/audit-2026-09-07-A规模-分诊.md` 里「孤儿扫描有界批,会继续跑到干净」那一行已被 D-245/T02 判错(不排序 + 不标记跑不干净),**这份文档不归你回写**(盘点主线会话的写入面),只在 roadmap 里另起一行提醒有这个已知的文档漂移待盘点会话处理。

#### D4 · `docs/flows.md`
- T01b 提到两处需要补的文字(它自己没能改,主树当时有疑似在途改动):
  1. 「只挡入账方向」那节(约 `:905` `:930-931` 附近)补一句:EliteHubz `/refund` Type 8 Adjust **正数**现在也挂作废/取消检查(局内派彩类方向),负数不挂;
  2. 那张表格里「`/refund` Type 8 Adjust 正数」那一行(约 `:996`)写的是「906 + 计数(无锚入账,等 T07 的阈值闸)」——这一行本来就是旧的(T07 早就落地、Adjust 正数正常入账而不是 906),现在还要再加一句「局已作废/被取消时拒」。
- 孤儿退款改为「重试名单先重查 → 水位之后按时间取 200 → 查不到结论进名单(上限 100)→ 名单满就停在原位 → 超过 48 小时出名单并亮黄」。
- 两家注单拉取改为「按游标补拉最多 7 天,超期的亮黄并给首尾日期,EliteHubz 拉不到仍然亮红」。
- 第二份账归日改为按对方文档的日期格式解析(EliteHubz)。
- BetNSettle 一次回调两行的记账与副作用链路。
- 悬单作废出口对已退役供应商拒绝、折叠前补游戏码。

#### D5 · `docs/features.gen.py` 的 `ROWS`(跑 `npm run features` 重生成 xlsx,一并提交)
- 服务状况页「游戏方回调被拒」「游戏方契约偏离」两行,可登记为运维能力;
- 「资金限额」页新增「三方游戏资金闸」一块;
- 行为数据页新增「三方游戏启动失败按原因占比」;
- BetNSettle:「三方游戏 · 一次回调下注 + 派彩(BetNSettle)」。

#### D6 · `docs/knowledge-base-player.md`
- 检查是否需要补充(T03 已经补过「无法打开这款游戏」一节与横幅两档说法,T04 已经按 D-272 三处统一改「已结算」——本单只需要确认这两处已经在,不需要重复写;如发现遗漏才补)。

### E · 规则原文(交 PO 过目,不许自己改规则文件后直接合入——**本单可以改 `.claude/rules/` 文件,但改动原文必须在回报里逐字列出,等指挥官转交 PO 过目并点头**)

在 `.claude/rules/money-and-ledger.md`「无缝钱包撞唯一约束」那一节之后,加两段(两个来源,内容不同,都要加):

1.(T01 回报建议)「钱包里每个会让玩家余额增加的步骤,挂不挂作废检查 / 无锚入账阈值检查,按**资金方向**逐项登记在 `test/providerCreditSteps.ts`(局内派彩必须挂作废检查;退回本金不许挂),不按动词名分族。」
2.(T07 回报建议)「**一家供应商可以不止一个下注入口**(2026-09-15 T07:EliteHubz 的 `/deduct` 与 `/betnsettle`,后者一次回调同时下注与派彩)。每个入口各自挂单笔上限、冻结、资金保护态、租户停用、上架与停用,且全部排在幂等短路之后;守卫按**入口**枚举而不是按**供应商**枚举——登记在 `test/providerLandings.ts` 的 `betFn` / 第二个下注入口字段,漏登记会被「函数体里发了下注事件就是下注入口」那条反向检查点名(判据与登记无关,不会跟着登记一起漏)。」

**这两段改动只许追加,不许改写规则文件里其它任何内容**(改动范围要在回报里用 diff 或逐字引用说清楚)。

### 明确不做
- 不改两家钱包的业务判定逻辑本身(A 节只改测试脚本的调用方式,不改断言)。
- 不改 `prisma/schema.prisma`(**本单不新增模型、不加列**)。
- 不做「AI 客服注单号回查 BetNSettle 局显示未分配」的修复(进 roadmap,D4 已写)。
- 不做 #27 规模优化(进 roadmap,D3 已写)。
- 不碰 `docs/inventory/` 下任何文件(盘点主线会话的写入面)。
- 不写 `docs/CHANGELOG.md`(指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `scripts/e2e-elitehubz.ts` / `scripts/e2e-cryptogame.ts` 改函数调用 |
| 2 | `scripts/test-rewards.mjs` 两行从 httpSteps 挪进 steps |
| 3 | `test/tenantScopeGuard.test.ts` 判据收紧 + `src/lib/crossTenantSweeps.ts` 恢复登记 |
| 4 | `test/betLimits.test.ts` 白名单守卫加内联状态判断检测 |
| 5 | `test/providerInboundReject.test.ts` / `test/providerUnsupported.test.ts` 计数守卫改结构性检查 |
| 6 | `docs/integrations.md` 三项已知接受项标注 |
| 7 | `docs/product-architecture.md` / `docs/integrations.md` / `docs/roadmap.md` / `docs/flows.md` / `docs/knowledge-base-player.md`(如需)回写 |
| 8 | `docs/features.gen.py` 的 `ROWS` + 重生成 `docs/features.xlsx` |
| 9 | `.claude/rules/money-and-ledger.md` 追加两段(回报里逐字列出原文,等 PO 过目)|
| 10 | 证伪留档 `docs/campaigns/2026-09-15-三方游戏修复/verify/t05/*.log`(`.log` 被 gitignore,不 `git add -f`)+ `证伪摘要.md`(进 git)|

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 本单不改 schema、不新增模型 |
| 新增 / 改业务流程或账本副作用 | ❌ | 本单不改钱包业务逻辑本身,只改测试脚本调用方式与守卫判据 |
| 新增模块 / 新文件落点 | ❌ | 无新增 `src/lib` 文件 |
| 新增功能 / 阶段推进 / 桩 → 真实 | ✅ | §2 D1 `product-architecture.md`、§2 D2 `integrations.md`(EliteHubz 新入口回顾 + 三项已知接受项)、§2 D3 `roadmap.md`(W-9 那行改写 + 两条新增待办) |
| 已实现功能 → 功能清单 | ✅ | §2 D5:`docs/features.gen.py` 的 `ROWS` 加 BetNSettle / 三方资金闸 / 行为数据页三行,`npm run features` 重生成 `docs/features.xlsx` 一并提交 |
| 「加功能要动哪几层」的约定 | ❌ | 本单不改这条约定本身 |
| 充值 / 提现 / 账本 / 隔离逻辑(`src/lib/*`) | ✅(条件) | §2 B1 收紧 `test/tenantScopeGuard.test.ts` 判据、恢复 `crossTenantSweeps.ts` 一条登记 —— 属于隔离**守卫**收紧,不改 `.claude/rules/multi-tenant-isolation.md` 规则文本本身;若判据形状变化大到需要更新该 rule 的常驻守卫说明,写进回报④ |
| 玩家侧规则 / 状态词 → 知识库 | ❌(条件) | 默认不改 `knowledge-base-player.md`;§2 D6 要求先核对是否已有 T03/T04 的既有内容覆盖,如发现遗漏才补,补了就在回报里勾✅ |
| 新增 / 改后台页面 | ❌ | 本单不碰任何后台页面渲染 |
| 新 npm 脚本 / 运维动作 / env 配置项 | ❌ | 不新增脚本入口,只改现有两个 E2E 脚本内部实现;不新增 env |
| 规则文本(`.claude/rules/*.md`) | ✅(待过目) | §2 E:`.claude/rules/money-and-ledger.md` 追加两段,回报里逐字列出原文,指挥官转交 PO 过目前不算最终生效 |
| 每次迭代发布 CHANGELOG | ❌(不归你) | 指挥官统一写,战役层面收口时处理 |

### 文档回写(本单本身就是文档回写单,不再套用 Doc Maintenance 表——D 节已经把要写的内容列全)

### 取证(master `e1f3701c`,2026-09-15,指挥官逐条核过)

```
① 两个脚本当前用 fetch 打 HTTP
$ grep -n "fetch(\`\${BASE}" scripts/e2e-elitehubz.ts scripts/e2e-cryptogame.ts
scripts/e2e-elitehubz.ts:105:  const res = await fetch(`${BASE}${WALLET_PATH}/${action}`, {
scripts/e2e-cryptogame.ts:73:  const res = await fetch(`${BASE}${path}`, {
$ grep -n "e2e-elitehubz.ts\|e2e-cryptogame.ts" scripts/test-rewards.mjs
343:  ['cryptogame 钱包 HTTP E2E', 'scripts/e2e-cryptogame.ts'],
348:  ['EliteHubz 钱包 HTTP E2E', 'scripts/e2e-elitehubz.ts'],
(这两行目前都在 httpSteps 里,与 SKIP_HTTP=1 一起被 CI 跳过;.gitea/workflows/deploy.yml:172)

② roadmap 那一行
$ grep -n "行为一次没跑过" docs/roadmap.md
91:| **EliteHubz 无缝钱包补一条运行时回归**(供应商接入面 W-9) | S–M | 🔴 | 这家 2341 款游戏的**资金路径至今只有源码守卫,行为一次没跑过**…

③ D-263 守卫盲区
$ grep -n "ROW_SCOPED" test/tenantScopeGuard.test.ts
41:const ROW_SCOPED = /\b(id|userId|journalEntryId|notificationId|readerId|operatorId)\s*[:,}]/;
152:      if (whereVal !== null && ROW_SCOPED.test(whereVal)) continue; // 按行/按用户收敛,是另一类风险
$ grep -n "theirsBy" src/lib/crossTenantSweeps.ts
117:    file: 'src/lib/cryptogameRecon.ts', symbol: 'theirsBy', model: 'providerTransaction',
(此登记已被 T02 删除,收紧判据后需要恢复)

④ N3 白名单守卫
$ sed -n 229,237p test/betLimits.test.ts
(PRE_IDEM_ALLOWED 是一个 Set<string>,扫的是「函数名」形式的调用)

⑤ N4 计数守卫文本匹配
$ sed -n 149p test/providerInboundReject.test.ts
  assert.match(fn, /try \{[\s\S]*\} catch \(e\) \{[\s\S]*console\.error\(/, '记录点没有兜住自己的异常 —— 库挂了的那一刻,回调会从 907 / 1003 变成 500');
```

## 4. 完成判据

### 行为
- [ ] `scripts/e2e-elitehubz.ts` / `scripts/e2e-cryptogame.ts` 单跑(直接函数调用,不需要 `BASE_URL` / 起实例)→ `EXIT=0`,原有全部断言逐条通过。
- [ ] `npm run test:rewards` 或对应聚合命令跑一遍(不设 `SKIP_HTTP=1`)→ 这两个脚本被真正执行到。
- [ ] D-263:构造真实跨租户的 `id: { gt }` 查询 fixture → 守卫捕获;真实按行收敛的 `id: { in }` 查询 → 不误伤。
- [ ] N3:幂等短路之前插一句内联状态判断 → 守卫捕获;白名单函数调用与不读运行时状态的参数校验 → 不误伤。
- [ ] N4:try 之前插会抛异常的代码 → 守卫捕获;记录点确实在 try 块内 → 不误伤。
- [ ] `docs/features.xlsx` 与 `ROWS` 一致(`test/docsTooling.test.ts` 应该已经钉着)。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项)
- [ ] B1/B2/B3 三处各自两个方向的证伪(共 ≥6 份),恢复命令里不许出现 `git`,核对报错点名被拆的那一项。
- [ ] A 节:把改造后的脚本某个用例的断言删掉一条 → `test-rewards.mjs` 跑起来后能反映出这条用例没跑(不是「文件存在就算」)。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减;`npm run docs:check` → `EXIT=0`;两个改造后的脚本单跑 → `EXIT=0`。

## 5. 文件触碰面

```
scripts/e2e-elitehubz.ts · scripts/e2e-cryptogame.ts
scripts/test-rewards.mjs
test/tenantScopeGuard.test.ts · test/regressionCoverage.test.ts
test/betLimits.test.ts
test/providerInboundReject.test.ts · test/providerUnsupported.test.ts
src/lib/crossTenantSweeps.ts
.claude/rules/money-and-ledger.md
docs/product-architecture.md · docs/integrations.md · docs/roadmap.md · docs/flows.md · docs/knowledge-base-player.md(条件)
docs/features.gen.py · docs/features.xlsx
docs/campaigns/2026-09-15-三方游戏修复/verify/t05/
```
**不碰**:任何钱包实现文件(`src/integrations/`)、回调路由、`src/lib/ehRefundSpec.ts`、`src/lib/providerRoundVoid.ts`、T04 的注单/悬单文件、T07 的 BetNSettle 实现、`prisma/`、`docs/CHANGELOG.md`、`docs/inventory/`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,主树有人在途就在回报里写明(隔离机制拒绝时改用逐文件 `cmp` 比对主树与 master)。**本单要写的 `docs/*.md` 特别多,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段退回。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径。
- **规则文件改动**(§2 E)是本单唯一一处「改了但不能直接算数」的地方:回报里必须逐字列出你追加的那两段原文,指挥官会转交 PO,过目之前不算最终生效。
- **C 档不适用**(本单是 B 档),但涉及资金语义的文档描述(D1/D2/D4/E)要如实反映代码行为,不能凭印象写。
- **worktree 环境**:没有 `.env` —— 用 runner 把主树 `.env` 读进进程环境再跑 E2E(库名换 `betting_test`);`node_modules/.bin` 不在 worktree 里,**测试一律经 `npm run` / `npm test`,裸调 `tsx` 退出码 127 = 没运行,不是红**(教训 L-132);串联命令里每个检查后面跟 `|| exit 1`(教训 L-133)。
- 造数据只连 `betting_test`;本机 `betting` 只许读。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。
- 不合并、不推、不动 master;不跑 `prisma generate` / `db push` / `npm run build`。

### 提交
```
T05 钱包 E2E 改函数调用挪进流水线 · 守卫形态四处修正(D-263/N3/N4)· 共享文档统一回写 · 规则原文两段待过目
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:合并验证目录里对合并提交跑 typecheck / 单测 / docs:check / 两个改造后脚本单跑;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上。
- 本单不改页面,§8.3 第 7 条实机证据不适用。
- **规则文件改动单独走一次确认**:指挥官在回报里核对追加的两段原文,转交 PO;PO 点头之前,这一步不计入"完成",但不阻塞本单其它部分合入。
- **回报固定五段、中文**:① 做了什么(文件级;两个脚本改造前后调用方式对比;三处守卫新判据的设计思路)② 物证(`EXIT=` · 证伪摘要)③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(B)与理由。
