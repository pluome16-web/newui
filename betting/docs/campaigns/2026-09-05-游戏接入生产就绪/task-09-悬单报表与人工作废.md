# task-09 · 玩家的钱被扣了、局却一直没有下文,运营看不见也退不了

> 战役 plan 的 T09,依据已批 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` **§3.4**。PO 已拍板 **P-4**(人工作废,不做超时自动作废)与 **Q3 = 24 小时**(可配)。
> **前置已腾出**:T14(`726ddb1`)刚把结算页改成两家共用、并加了「陈年未对上」那一档,**结算页现在没人占**。

## 1. 背景

游戏方扣了玩家的钱之后,可能既不派彩也不退款 —— 局就那么悬着。今天:**没有任何界面列得出这些局**,也没有任何人工退款的入口。玩家的钱卡在那儿,而账面完全平、一句报错都没有。

T13 的逐笔勾对只回答「两份账对不对得上」,回答不了「我方这一注有没有下文」—— 对方那边可能压根没这一局(那正是 `theirsOnly` / `oursOnly` 管的),也可能有而一直是 `Ongoing`。**悬单是从我方账本这一侧看的**:有 BET,没有 WIN / REFUND / 完结锚。

## 2. 范围 + 明确不做

**范围**

1. **口径抽进无 IO 的纯层** `src/lib/pendingRoundsSpec.ts`:输入 = 某段时间内的三方交易行(按局聚合)+ 阈值小时数 + 当前时刻;输出 = 悬单清单(供应商 · 租户 · 玩家 · 游戏 · 局号 · 下注额 · 下注时刻 · 悬了多久)。
   **判据**:有 `BET`,且同局**没有** `WIN` / `REFUND` / `WINBACK` / 完结锚,且 `BET` 早于 `now − pendingRoundHours`。
   ⚠️ **「同局」的键不许手拼** —— 用既有的 `providerRoundKey`(`src/lib/providerCapabilities.ts`);cryptogame 的局号会跨游戏撞号,手拼会把两个玩家的局并成一个。
   ⚠️ **交易类型集合不许手写** —— 从 `src/lib/providerTxnNet.ts` 的 `PROVIDER_TXN_TYPES` 派生。**新增一个字面值而这里没跟上,就是又一次「新类型漏了消费方」**(本战役已为此单开过两张单:`task-20`、`task-21`)。
2. **三家通用**(按 `provider` 维度),不只 EliteHubz。
3. **页面**:`/platform/provider-settlement` 加「悬单」页签(**平台侧** —— 作废是平台↔游戏方的商务动作,租户运营不给)。
   后台规范照 `.claude/rules/admin-design.md`:**每列写 `width` 且取自 `src/lib/adminColumnWidths.ts` 的档位常量**、`scroll.x` = 列宽之和、空态用 `<AdminEmpty>` 说清「这里是什么、为什么是空的」,**不许裸「暂无数据」**。
4. **人工作废**:二次确认弹窗(**回显金额** + **原因必填,服务端校验非空含纯空白**)→ **走 T06 已建好的退款族冲正路径**(`ehApplyPlan` 那一套),锚 `txRef = manual:{局锚}:VOID`;**不许另写一套记账**。
   退款不会让余额转负(退的是本金),所以**不传 `allowNegative`**。
   四样副作用(打码 / VIP 经验 / 返佣 / 返水)经 `reverseRoundEffects`,与 T06 同一条路。
   写审计(操作员 · 原因 · 局号 · 金额)。
5. **权限新键 `providers.void`**(裁决,已定):「能配接入」≠「能退钱」,与「能封号 ≠ 能发钱」同一条先例。进 `permissions.ts` + 平台菜单 + 角色模板;⚠️ **新增平台专属键要同时看 `TENANT_SCOPE_PERMISSIONS` 的排除集**(裁决 D-02 的坑:那里曾经硬编码只排除一个键,加第二个会静默失效)。
6. **作废之后对方又发派彩/退款**:按已取消的锚判 → **拒 + 计数**,不静默吃掉。
7. **阈值** `pendingRoundHours` 默认 24,**平台级、不给租户覆盖**(报表是平台侧的);取值经 `providerLimits` 那套,不许另读配置。

**明确不做**
- **不做超时自动作废**(P-4:PO 拍板只做人工);
- 不碰 T13 的勾对、不碰 T14 的日汇总与「陈年未对上」(**那一档回答的是「对方认不认账」,悬单回答的是「我方这一注有没有下文」,两件事**);
- 不碰任何 `wallet.ts` 的动词实现(T10 在动 —— **但你要调用 T06 建的冲正函数,只读不改**);
- 不碰 `prisma/`。

## 3. 交付物

- `src/lib/pendingRoundsSpec.ts`(纯层,新)+ 取数层
- 结算页「悬单」页签 + 接口 + 作废动作
- `permissions.ts`(新键)+ 角色模板 + `TENANT_SCOPE_PERMISSIONS`
- `test/` · `docs/CHANGELOG.md` · `docs/flows.md` · `docs/product-architecture.md` · `docs/features.gen.py`

**取证(派单时已跑,执行时复核)**
- `grep -rn "REJECTED_ACTIONS = " "src/app/api/integrations/elitehubz/wallet/[action]/route.ts"` → 只剩 `refreshtoken`,退款族已可用
- `grep -n "providerRoundKey" src/lib/providerCapabilities.ts` → 局锚单源
- `grep -n "PROVIDER_TXN_TYPES" src/lib/providerTxnNet.ts` → 类型集合单源
- `grep -n "COL\b\|ops(" src/lib/adminColumnWidths.ts | head` → 列宽档位

## 4. 完成判据

**每条独立断言。**

- [ ] 纯层:超阈的裸 BET → 进清单;**同局有派彩 / 有退款 / 有完结锚 → 各不进(三条分开)**;未到阈值 → 不进
- [ ] **局键用 `providerRoundKey`**:两个玩家同局号 → 两条悬单,不是一条(证伪:退回按 `roundRef` 分组 → 红)
- [ ] **类型集合从 `PROVIDER_TXN_TYPES` 派生**:守卫钉住本文件里没有手写的类型字面值数组
- [ ] 作废:账本一条 `ADJUSTMENT`、金额 = 原注、**不传 `allowNegative`**;四样副作用经 `reverseRoundEffects` 并断言其**返回值**
- [ ] 作废后对方再派彩 → **拒 + 计数**(一条)
- [ ] 原因空白(含纯空白)→ **服务端**拒(前端禁用按钮直接打接口就绕过去了)
- [ ] 权限:只有 `providers.void` 点得到;`providers.manage` **点不到**;租户超管**看不到这一页签**。三条分开
- [ ] 🖥 **浏览器实机(必须)**:悬单页签列出构造的悬单 · 二次确认弹窗(金额回显 + 原因空时不给点)· 真点一次作废,回库核对账本与审计。**截图 ≥2 张**,昼夜各看一眼,**零 console 报错**
- [ ] 每条守卫**当场证伪**
- [ ] `npm run typecheck && npm test` 绿、`docs:check` 绿,**贴退出码**

## 5. 文件触碰面

`src/lib/pendingRoundsSpec.ts`(新)+ 取数层 · `src/app/platform/provider-settlement/**` · `src/app/api/admin/provider-settlement/**` · `src/lib/permissions.ts` · `test/` · 四份 docs。
**不碰** `prisma/` · 任何 `wallet.ts`(T10 在动)· `providerReconcile.ts` · `providerSettlementCore.ts` 的判定。

## 6. 规矩摘要

并行会话四条:只 `git add` 自己的路径,**禁 `-A` / `.`** —— ⚠️ **本战役已因此第四次把别人的文档卷进提交**(裁决 D-45),`git commit` 前**逐个**核对暂存区里的每个路径都在本单第 5 节里;不动别人在途文件、含 `git stash`;不碰 schema;收尾红了先查是不是自己造成的。
必含两条(协议 §3):① 四份 `docs/*.md` **开工前逐份 `git status` 查**,在途的不碰、退回收口单;② `git commit` 前 `git diff --cached --stat`。见 `MERGE_HEAD` / `UU` 先报回来(L-18)。
**⚠️ 跑 typecheck 前的 `rm -rf .next` 要先看有没有实例正开着** —— 本机 :3000 跑着生产模式实例,删掉会把它打成 500(本战役已发生两次)。用 `NEXT_DIST_DIR=.next-verify` 隔离,别动共享的 `.next`。
敏感目录必读:`src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md` · **`.claude/rules/admin-design.md`**(列宽档位、`scroll.x`、空态、动钱用 Modal 二次确认 + 原因必填)· `.claude/rules/multi-tenant-isolation.md`(平台侧数据只放行 `isPlatform`)。
证伪恢复只用**字节级备份**,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**;第 4 节那条浏览器实机**单独标出**,回报必须附截图。**资金路径**,进关卡验收考纲。
