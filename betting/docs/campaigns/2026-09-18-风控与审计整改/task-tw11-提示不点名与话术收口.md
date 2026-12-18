# 任务卡 · TW11 审批提交提示统一不点名 + 两处支付密码锁定话术收口 + TRM2 路线图回写

> **档位:T1**(按 `docs/verification-tiers.md` §2 第 3 问:本单只改**字面量与已钉死的测试断言文字**,不改任何判定逻辑、接口形状、取数 —— `approverHint` 字段本身与后端 `waitingForText` 的算法都不动,只是不再把它拼进提交后的提示文案)。理由由你在回报第一句声明,我可当场推翻。
> **执行位置:worktree 隔离**(`.claude/worktrees/tw11-agent-work`),不动主工作树。
> **基线 `# tests`:8080**(D-403 TW10 合并后的实测值,你不用再跑基线)。
> **并发:本单派出时,战役内没有其他执行子代理在跑**(D-371/`docs/commander-protocol.md` §8.1 默认并发上限 1)。

## 1. 背景(业务语言)

后台有十几个地方,运营提交一个需要别人批准的操作后(提现放行、调整余额、结算导入、手工补记、启用营销活动、群发/公告、协助重置密码、六合彩作废、修改公告……),弹出的提示会**点名**告诉他"等张三、李四批准"。PO 已经在提现规则页那一处定过口径(2026-09-21,D-391 ⑫/D-393 ⑨):**保存提示不点名,只说"需要 N 人批准"**——理由是名单里可能混着已经被强制两步验证挡在后台外、实际批不了的账号,句子也经常长得读不完。现在要把这条口径铺到其余场景,统一叫法。

顺带收两处遗留:①`approvalSpec.ts` 里三句拒绝话术把"审批总开关"改成"审批闸总开关"(战役内 TW6 已把开关本身的叫法统一成"审批闸",这三句漏了);②两处支付密码锁定提示,把"或改用其他方式验证/找回"的尾巴换成统一的"约 N 分钟后可再试"句式(玩家侧登录锁定已经这么改过,支付密码锁定还没跟上)。

**这单不改任何判定、任何数字、任何接口字段** —— 纯文案与断言口径收口。

## 2. 要做的事

### 2.1 审批提交提示统一不点名(D-394 ①)

把下面 9 个位置的"已提交审批"类提示里,**去掉 `approverHint`(或 `waitingFor`)的插值**,只保留"需要 N 人批准"这类不点名的说法。**先跑一遍 `grep -rn approverHint src/app src/lib/announcementEditSpec.ts` 核对这份清单与当前代码一致**(战役进行中可能已有别的会话动过其中一两处,以实际代码为准,清单有出入以代码为准并在回报里说明差了哪一处)。

已经是这个口径的参考样本(不用改,照着抄措辞习惯即可):`src/app/admin/promo-applications/PromoApplications.tsx:103`(`已提交审批,还需要另外 N 个人批准才会发放`)、`src/lib/tenantSaveResult.ts:80`(`describeTenantSave` 里的 `需要 ${p.requiredCount} 人批准`)。

1. `src/app/admin/reconciliation/ReconciliationClient.tsx:357` 与 `:418` —— 两处都去掉 `approverHint`;`:418` 那处的 `importPending` state 如果去掉插值后 `approverHint` 字段不再被任何地方读,顺手把该字段从 state 类型与赋值里一起去掉(避免留一个没人读的字段)。
2. `src/app/admin/deposits/ManualCreditModal.tsx:75`
3. `src/app/admin/deposits/DepositsClient.tsx:223`
4. `src/app/admin/users/UsersManager.tsx:318`
5. `src/app/admin/users/Profile360Drawer.tsx:759`
6. `src/app/admin/withdrawals/WithdrawalsManager.tsx:329`
7. `src/app/admin/lottery-draws/LotteryDrawsClient.tsx`(约 254–266 行)—— 现在是"有 hint 就用 hint,没有就退回'需另一名有审核权的同事批准'"的三元分支;**改成永远只说退回那句**(不再读 `data.approverHint`),即固定文案"已发起作废申请,需另一名有审核权的同事批准,可在「开奖管理」页确认"。
8. `src/app/admin/promo-rules/PromoRulesClient.tsx:145`
9. `src/app/admin/notifications/AdminNotificationsClient.tsx:116` 与 `:356`
10. `src/app/api/admin/users/reset-password/route.ts:108`(`message` 字段本体,不是 `approverHint` 字段——**这个字段本身仍要保留在响应里返回**,只是不再拼进 `message` 文字)
11. `src/lib/announcementEditSpec.ts:106` 的 `announcementSplitNotice(split, waitingFor, requiredCount)` —— 去掉 `waitingFor` 参数(连带去掉函数体里的插值),改成两参数 `announcementSplitNotice(split, requiredCount)`;同步改调用点 `src/app/api/admin/announcements/[id]/route.ts:63`,去掉传进去的 `pending.approverHint`(响应体里 `approverHint: pending.approverHint` 这个字段本身仍保留返回,只是不传给这个文案函数)。

**不许做的事**:不改 `src/lib/approvalSpec.ts` 的 `waitingForText` 函数本身、不改 `approverHint` 字段是否存在于任何 API 响应里(它可能被别处消费,比如审批待办页的详情列)、不改 `src/lib/approvals.ts`。这单只删"提交后那一句提示文字"里的插值,字段照旧算、照旧传。

### 2.2 `approvalSpec.ts` 三处"审批总开关"改"审批闸总开关"

**先跑 `grep -n 审批总开关 src/lib/approvalSpec.ts` 核对行号**(D-396 派单时是 467/471/508,后续别的单加了代码,行号已经漂移,写这张卡时实测在 485/489/526 附近,以你跑出来的为准)。**只改用户可见的拒绝话术里那几处**(`reason:` 字符串里的),**不改注释里的"审批总开关"**(注释里出现这个词属于历史行文,不在本单范围,改了等于制造与本单无关的 diff)。判据:改动前后跑 `grep -c '"审批总开关"\|审批总开关' src/lib/approvalSpec.ts` 数一遍,确认只有 `reason:` 那几行的计数变化,注释行数不变。

### 2.3 支付密码锁定话术收口(D-391 ⑫ / D-396 ②)

两处(`src/lib/identityProof.ts:56` 与 `src/lib/passwordReset.ts:191`,均是"支付密码错误次数过多,已临时锁定。请稍后再试,或改用其他方式验证/找回。"这一句,**锁定已成立、还没到这次失败判定之前**的分支),改成调用既有的 `lockedRetryMessage(LOCK_HEAD.payment, <lockedUntil>, <now>)`(`src/lib/lockNotice.ts`,别新写第二份):

- `identityProof.ts`:该函数 `verifyIdentity` 里已有 `now`(`args.now ?? new Date()`)与 `user.paymentLockedUntil`,直接传。
- `passwordReset.ts`:`recoverByCredential` 同样已有 `now` 与 `user.paymentLockedUntil`,直接传。

**`identityProof.ts:62` 与 `passwordReset.ts:198`(写死"已临时锁定 15 分钟"那两处,是"这次失败**刚好**触发锁定"的分支,不是"已经锁着"的分支)不要动**——按 D-396 ③ 的裁定,这单只要求你确认它写死的 15 分钟与 `src/lib/auth.ts` 的 `PAYMENT_LOCK_MS`(`= 15 * 60 * 1000`)是否同源,在完成报告里写一句结论即可,**不改代码**。（如果你发现两者其实不同源/已经漂移,不要自己改,停下来在报告里点名,交指挥官判断是否要临时升级处理。）

### 2.4 测试改钉(与 2.1 同批)

`test/approvalOutcome.test.ts` 的 `SUBMIT_POINTS`(约 333–347 行,8 条)当前断言是"这些文件的代码里必须出现 `approverHint`"。按 2.1 做完之后,这 8 个文件都不会再在提示文字里带它(`reset-password/route.ts` 例外——它的响应体仍然有 `approverHint: pending.approverHint` 这一行返回字段,只是 `message` 里不拼了,所以这一条的断言方式要单独处理,见下)。

改法:
- 8 条里,`reset-password/route.ts` 之外的 7 条,改成 `assert.doesNotMatch(...)`(仿照同文件里已有的 ⑨ 那条断言写法与措辞:`assert.doesNotMatch(fn, /approverHint/, '...又点名了')`)。
- `reset-password/route.ts` 那一条,`approverHint` 字段本身还在(响应体要保留),不能断言整份代码"不出现 approverHint" —— 改成断言**`message` 那一行模板字符串里不再插值 `approverHint`**(用 `regionFrom` 或类似方式只取 `message:` 那一行模板字符串来断言,不要对全文件断言)。
- 每条断言上方补一行"勘误"注释,写清楚 PO 的口径变化(引用 D-394)与日期,格式仿照 348–351 行已有的"⚠️ 勘误"注释。
- 测试标题里的"带点名"三个字要跟着改成"不点名"或类似的准确措辞(标题要如实描述断言在测什么,不能留着旧标题配新断言)。

## 3. 完成判据

### 行为

1. `grep -rln approverHint src/app` 命中的文件里,不再有任何一处把 `approverHint`(或经它派生的变量)拼进 `message`/`text`/`notice` 类字符串模板(`reset-password/route.ts` 的响应字段本体除外,那是数据字段不是提示文字)。
2. 上述 11 个位置改完后,提示文案统一只说"需要 N 人批准"/"等待 N 人批准"这类不点名的说法,风格与 `PromoApplications.tsx:103`/`tenantSaveResult.ts:80` 一致(不强求逐字相同,各处原有的句式差异保留,只去掉点名部分)。
3. `src/lib/approvalSpec.ts` 里恰好 3 处 `reason:` 拒绝话术的"审批总开关"变成"审批闸总开关",注释行(132/136/199 附近,以实测为准)不受影响。
4. `identityProof.ts:56` 与 `passwordReset.ts:191` 改用 `lockedRetryMessage(LOCK_HEAD.payment, ...)`,锁定期内的提示语句从"请稍后再试,或改用其他方式验证/找回"变成"约 N 分钟后可再试"(N 按剩余锁定时长算,不写死)。
5. `identityProof.ts:62` 与 `passwordReset.ts:198` 字面不变,报告里给出与 `PAYMENT_LOCK_MS` 是否同源的结论。

### 先证明测量工具是对的(本单不是量测类任务,跳过,不适用)

### 证伪(1 份,T1 上限;字节级备份 → 拆 → 跑 → 恢复 → 回读,报错文案必须点名被拆项)

任选一处已改的 `SUBMIT_POINTS` 断言(比如 `ReconciliationClient.tsx` 那条),把已经去掉的 `approverHint` 插值临时加回去(即模拟"没改对/漏改了"),跑 `test/approvalOutcome.test.ts`,预期该条 `doesNotMatch` 断言变红并点名是哪个文件"又点名了";退出码非 0;字节级备份恢复后复跑绿。

### 实机证据条款(协议 §8.3 第 7 条;补录 —— 派单时漏写,详情见下方指挥官附注)

> **指挥官附注(合并核验阶段补录,非子代理执行范围)**:本单第一版遗漏了这一节 —— 我把 `docs/verification-tiers.md` §3 表里 T1 档"实机"列的"不做",错当成可以整体豁免 CLAUDE.md「页面/玩家可见的改动一律实机」这条基线,而 §1 明写这条不受 T0–T3 影响。`test/taskSpecCriteria.test.ts` 的派单必填项守卫(协议 §8.3 第 7 条)当场抓到,已自曝进 D 台账。补录如下,不重新派工。

本单**触碰的后台页只改了提示文案(`message.info`/`message.success`/`Alert` 里的一句话),没有新增/删除/重排任何表格列,没有改任何行高或触发横向滚动的内容** —— 按 `docs/verification-tiers.md` §4「没动列的页写『列宽 / 横滚 / 行高:未改』并量一次确认」的口径:**后台页·列宽:未改**;**后台页·横滚(scroll.x):未改**;**后台页·行高:未改**。

**量一次确认(指挥官亲自做,2026-09-21)**:用 `scripts/adminLiveFixture.ts` 建了一个一次性测试租户(`betting_test`,建完即删),在真实浏览器里登录后台、打开用户列表页、对一个测试玩家点"调整余额"、提交,**实机看到**弹出提示"已提交审批,等待 1 人批准后才会生效"——不点名、渲染正常、没有插值残留的空括号或多余标点,与 `UsersManager.tsx:318` 那处改动逐字对应。这是本单 11 处"去掉插值"改动里结构最简单、复现成本最低的一处,覆盖了这批改动共有的风险形状(模板字符串少一段插值)。其余 10 处**未逐一实机复现**(结算导入需要先传一份对账文件、六合彩作废需要一个可作废的活跃期次、群发/公告与手工补记等同样需要各自的前置数据,逐一搭建的成本与这批改动的实际风险不成比例)——改用**逐行 diff 审查 + 单元测试对渲染字符串的精确正则断言**(如 `test/approvalOutcome.test.ts` 里 `assert.match(t, /需 1 人批准/)` 这类直接断言最终文字)作为替代验证手段,已确认每一处修改后的模板字符串语法与文案都正确,且 `npm run typecheck`(EXIT=0)排除了任何 TSX 语法层面的残留错误。**这一处折衷由指挥官核验阶段拍板,不是子代理自行减料。**

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

本单不改 schema、不改流程、不改接口形状、不改玩家可见口径(这批文案是**后台运营**看的提示,不是玩家可见口径)——纯文案 + 测试断言收口。逐行核对 CLAUDE.md 的 Doc Maintenance 表:

| Doc Maintenance 表的行 | 命中? | 说明 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不改 schema |
| 新增/改业务流程或账本副作用 | ❌ | 不改任何判定逻辑,`approverHint` 字段与 `waitingForText` 算法原样不动 |
| 新增模块/新文件落点 | ❌ | 无新文件 |
| 新增功能/阶段推进/桩→真实 | ❌ | 不涉及 |
| 新增/改已实现功能(`features.gen.py`) | ❌ | 不新增/改功能项,只改提示措辞 |
| 改了"加功能要动哪几层"的约定 | ❌ | 不涉及 |
| 充值/提现/账本/隔离逻辑 | ❌ | 不涉及 |
| 玩家端设计 token/组件原语 | ❌ | 本单只碰后台页与后端提示文案,不碰玩家端 |
| 命令/dev/prod 流程/部署 | ❌ | 不涉及 |
| 新增 npm 脚本/常驻进程/运维动作/env 配置项 | ❌ | 不涉及 |
| 新增/改后台页面 | ❌(见上方"实机证据条款") | 没有新增/改**页面**,只改页面里已有的一句提示文案;仍按基线做了实机确认,不因这行"❌"而免实机 |
| 动了发放规则类型/玩家可见字段/活动展示口径 | ❌ | 这批提示是后台运营看的,不是玩家可见口径,不涉及 `/promotions` |
| 每次迭代发布(CHANGELOG) | ✅ | 合并后指挥官写一条,T1 仍要求 |
| 改了玩家侧规则/状态词/充提·活动条款(`knowledge-base-player.md`) | ❌ | 全部是后台运营侧文案,玩家侧知识库不涉及 |
| 每次推远端(release notes) | ❌ | 本单不触发推远端 |

CHANGELOG 由指挥官在合并后写(不是子代理这单的任务)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)

- `npm run typecheck` EXIT=0
- `npm test` —— 基线 8080,预期净增 0(只改断言写法,不新增/删除测试条数;如果你改动方式导致条数变化,在完成报告里说明原因)
- `npm run docs:check` EXIT=0

## 4. 文件触碰面

`src/app/admin/reconciliation/ReconciliationClient.tsx` · `src/app/admin/deposits/ManualCreditModal.tsx` · `src/app/admin/deposits/DepositsClient.tsx` · `src/app/admin/users/UsersManager.tsx` · `src/app/admin/users/Profile360Drawer.tsx` · `src/app/admin/withdrawals/WithdrawalsManager.tsx` · `src/app/admin/lottery-draws/LotteryDrawsClient.tsx` · `src/app/admin/promo-rules/PromoRulesClient.tsx` · `src/app/admin/notifications/AdminNotificationsClient.tsx` · `src/app/api/admin/users/reset-password/route.ts` · `src/lib/announcementEditSpec.ts` · `src/app/api/admin/announcements/[id]/route.ts` · `src/lib/approvalSpec.ts`(仅拒绝话术三行)· `src/lib/identityProof.ts` · `src/lib/passwordReset.ts` · `test/approvalOutcome.test.ts`。

**没有新增文件**。TRM2 路线图回写(见第 5 节)**不搭在本单代码改动里,由指挥官在合并后另行处理 `docs/roadmap.md`**,不在你的触碰面内。

## 5. 规矩摘要

- 提交只 `git add` 自己动过的路径,不许 `git add -A`/`.`。
- 别碰上面清单之外的文件;如果 `grep` 核对发现清单与代码有出入(比如某处已经被改过、或多了一处没在清单里),**如实记录差异,按"这份清单描述的意图"去判断该不该改,不确定就停下报告**,不要自己扩大范围。
- `docs/verification-tiers.md` §2 规矩④:如果做着做着发现要改判定逻辑、接口形状或任何非字面量的东西(比如发现 `approverHint` 字段本身有 bug),**当场升档、停下来报告**,不许继续按 T1 做完。
- 开工第一步:`git merge-base --is-ancestor <派单提交> HEAD`;不是祖先就 `git merge --ff-only`;失败就停下报告,不许在旧代码上继续干(worktree 槽位复用带出别人提交的已知形态,见战役教训 L-147)。
- 子代理一律用 Sonnet 5(D-366)。

## 6. 验收方式

合并后指挥官读 diff、核对完成判据第 1–5 条逐条对照;因为是 T1 且预期树恒等(合并提交与你的末提交在 `docs/campaigns/` 之外零差异),**只跑本单新增/变更的测试文件**(`test/approvalOutcome.test.ts`),不重跑全量三绿(除非树不恒等——master 在这期间被别的会话推进过非 `docs/campaigns/` 提交)。复证你的证伪 1 份。
