# T51 · 收款地址黑名单:租户内一张小表 + 提现闸 + 绑定门 + 后台增删

> 战役「风控与审计整改」批 5 第二张(PO 2026-09-20 批 PRD,台账 D-364;执行模型 Sonnet 5,D-366)。派单模式:自动。档位 **C**(资金闸 + 跨服务 / 接口 / 后台页)。受战役附加约束 3 管。
> 规格(**定稿冻结,只读**):`docs/prd/2026-09-20-withdrawal-address-controls.md` —— **本单只做 §3.2「收款地址黑名单(T51)」及其对应的 §4 / §5 / §8 条目**;冷静期(§3.1)**T53 已合入 master**(你要在它写好的闸上加一道),拆单(§3.3)T52 在别的分支做,**都不要动**。
> **新表 `BlockedWithdrawalAddress` 已由 TS1 落库并已 generate、上报登记 INCLUDED 已在 master**(你**不要动 `prisma/schema.prisma` 与 `reporting.ts`)。**先读 `prisma/schema.prisma` 里该 model 的行内注释** —— 它把「唯一键 · 无到期无状态列 · `createdById` 不建外键 · 规范化两侧必须调同一个函数」都写清了。

## 1. 背景(业务语言)

租户风控运营发现一个被盗币 / 洗钱的收款地址后,今天没有办法拦:只能在每一笔提现审核里靠人工认。本单加一张**租户内的黑名单**:运营在后台「提现规则」页登记一个地址(必须写原因),此后这个租户的任何玩家**提现到它、或把它绑进自己的地址簿都被拒**;移除后恢复。**只做收款地址**,不做玩家(已有封号)、付款账户、设备、IP 段;**不设到期**。

## 2. 范围(以 PRD §3.2 为准;下面是落点提示与你容易踩的地方)

1. **服务层**:新增 `src/lib/blockedWithdrawalAddresses.ts`(读写)与无 IO 纯模块(如 `blockedAddressSpec.ts`:地址规范化 · 命中判定 · 话术)+ 单测:
   - **规范化只有一个函数**,**写入(添加)与比对(提现闸 · 绑定门 · 移除)全部调它**;先读 `withdrawalAddresses.ts` 里现有的地址归一化 / 网络族识别(EVM checksum / Tron base58),**复用而不是再写一份**。各归一化一遍的形态是「运营明明拉黑了,玩家换个大小写照样提得出去」,两处代码单看都对。
   - 添加:**原因必填**(服务端校验,纯空白也拒)· 网络由地址格式识别、识别不了要求手选 · 重复添加(唯一键)→ 提示「已在黑名单」、**不报 500、不产生第二行**(用幂等写法,先看仓库里 `createMany({skipDuplicates})` / `upsert` 的先例;不许 `create()` + 捕获唯一冲突)· 记 `createdById`(操作员 id)。
   - 移除:二次确认(UI);**删行**;**不走放松审批**(PO 选:黑名单是表里的行,不是配置叶子,放松闸够不着,只留审计)。
   - **所有查询带 `tenantId`**(`tenantScopeGuard` 会扫);别的租户的黑名单不影响本租户。
2. **提现闸**(`src/lib/withdrawals.ts#assertWithdrawalLimits`,T53 已把冷静期放进去了,先读它的现状):新增**黑名单闸,排在冷静期之前**(即:单笔限额 → **黑名单** → 冷静期 → 日限额)。命中本租户黑名单的 `(family, address)` → 拒绝(`WithdrawalError` 一族),话术:「该收款地址暂时无法使用,请联系在线客服」——**不透露「黑名单」三个字**,只说入口名字、不指方位、不写 markdown 记号。
   - **黑名单在冷静期之前的后果要有用例**:提到一个「既在黑名单、又是全新地址」的地址 → 得到的是黑名单话术,**且地址簿里没有被自动记入一行**(冷静期的自动记入在它后面,不应被走到)。
   - 类型层:T53 已把 `family` / `address` 设为必填,你不用再改签名;**不许把它们改回可选**。
   - 被拦截的提现尝试写被拒审计 `withdrawal.address_block.rejected`(`writeRejectionAudit`,带玩家 id 与地址),运营能在审计页查到「谁试图提到黑名单地址」。**不落风控标记**(PO 选)。
3. **绑定门**:`withdrawalAddresses.ts#addAddress` 同样拒绝绑定黑名单地址(照 `internalDepositAddressReason` 的写法与位置,先读它)。
4. **后台「提现规则」页**(`src/app/admin/withdrawals/WithdrawalRulesForm.tsx`,T53 已把冷静期拆成独立一节,先读现状)新增一节「收款地址黑名单」:列表(地址 · 网络 · 原因 · 谁加的 · 何时)+ 添加(地址 · 原因必填)+ 移除(二次确认)。**权限沿用该页(`settings.manage`),仅租户侧**(平台侧访问被拒,`isPlatform` 判据用 `tenantId === null`,不用 `isSuper`)。增删接口挂在提现规则那一页的接口体系下(先读该页现有的保存通道与同页其它接口的路径 / 权限写法)。
   - 后台页规范(`admin-design.md`):这是一个**小表**(列数 ≤ 8,每列写 `width` 取自档位常量 `src/lib/adminColumnWidths.ts`,`scroll.x` = 列宽之和,空态用 `AdminEmpty`,状态 / 时间 / 金额走共享外壳 `timeCell` 等)。**「点不动的按钮必须说得出为什么」**、成功 toast 讲结果、失败透出原因。
5. **留痕**:添加 `withdrawal.address_block.add`、移除 `withdrawal.address_block.remove`(`metadata`:地址、原因、操作人);被拒 `withdrawal.address_block.rejected`。审计动作名先用英文键(T31 之后统一登记中文名,不阻塞;若仓库有「审计动作必须登记」的守卫,按它办)。
6. **`scripts/purge-tenants.ts` 里 TS1 留的过渡断言换回直调**(数同类连带,不是新功能):TS1 因为当时客户端还没有 `blockedWithdrawalAddress` 委托,留了约 6 行类型断言,注释里写了怎么换;现在客户端已有,**换回一行直调**,并核对脚本文件头「三类孤儿」的说明仍对。
7. **数同类**:`grep -rn "assertWithdrawableTo\|internalDepositAddressReason\|addAddress" src scripts test --include='*.ts' --include='*.tsx'` 取「拦提现 / 绑地址」的所有落点,逐个判「黑名单要不要在这一处也挡」(取数命令 + 结论写回报 ②);尤其**不许有第二个绕过黑名单的绑定 / 提现入口**(玩家端「保存收款地址」类接口、批量导入、第三方提现回调等)。
8. **规则文本拟改稿(黑名单那半)**:T53 已出 `docs/campaigns/2026-09-18-风控与审计整改/verify/t53/rule-text-proposal.md`(只写新地址冷静期那半,黑名单留给你)。你在 `verify/t51/rule-text-proposal-blacklist.md` 里写出**逐字的拟改文本**:把「拦提现的判定只许加在一处」那一节的闸清单再加「收款地址黑名单」,并在同节「对照 / 勘误」里补一句黑名单同样是「与日限额同待遇」(放在 `if (args.tenant)` 里,靠类型层必填的 `family` / `address` 与生产路由必传 `tenant` 的守卫兜底,PO 选)。**不要改 `.claude/rules/` 本体**(规则文本改动合入前原文要交 PO 过目,指挥官把两半合并后交 PO 再派小单落地)。

### 明确不做
- 不做冷静期(T53 已做)、拆单(T52 在做);不做到期 / 状态 / 批量导入 / 放松审批 / 风控标记 / 玩家或付款账户或设备或 IP 段黑名单(PRD §2 非目标)。
- **不改** `prisma/schema.prisma` · `src/lib/reporting.ts` · `.claude/rules/` · PRD · CHANGELOG(指挥官写);不加权限、不加定时任务、不加配置叶子。

## 3. 交付物与取证

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 充值 / 提现 / 账本 / 隔离逻辑(`src/lib/*`)→ `docs/flows.md`(提现链路加黑名单闸与绑定门)+ 对应 rules | ✅ `flows.md`;rules 文本只出拟改稿,见第 2 节第 8 条 | |
| 新增 / 改流程 · 状态 → `docs/product-architecture.md` · `docs/change-map.md`(提现相关几处) | ✅ | |
| 新增模块 → `docs/modules.md` | ✅ 由 `npm run docs:sync` 重生成 AUTO 块,别手写计数 | |
| 已实现功能 → `docs/features.gen.py` 的 `ROWS` | ✅ **只改 `features.gen.py`,不要跑 `npm run features`、不要提交 `features.xlsx`**(别的单也改它,xlsx 是二进制会冲突;指挥官合并后统一重生成) | |
| 新增 / 改后台页面 → 后台实机验收 | ✅ 见第 4 节 | |
| 玩家侧规则 / 话术口径 → `docs/knowledge-base-player.md` | ❌ | 黑名单话术不透露黑名单;若知识库里列了「提现被拒的原因」,核一下是否需要,写明结论 |
| schema / `docs/data-model.md` | ❌ | TS1 已做 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(以你开工时的 master 为准)

```
$ grep -n "assertWithdrawalLimits" -n src/lib/withdrawals.ts | head        ← 现状(T53 加了冷静期闸)
$ grep -n "internalDepositAddressReason" -r src --include='*.ts' | head    ← 绑定门先例
$ grep -n "model BlockedWithdrawalAddress" -B22 -A24 prisma/schema.prisma  ← TS1 落的表与注释
$ grep -n "writeRejectionAudit" -r src --include='*.ts' | head -5           ← 被拒审计先例
$ sed -n 1,40p test/twoNewTablesSchema.test.ts                              ← TS1 的守卫(不许红)
```

## 4. 完成判据

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`;回报给新旧总数并解释差值(新增测试条数逐个列出)。
- 每条用例**要能显出差异**(纪律 ②⁶):「命中被拒」与「未命中放行」成对;规范化用例用**大小写不同的同一地址**(EVM)分别写入与提现,证明两侧走同一个归一化。

### 行为(对应 PRD §4 黑名单条与判定位置)
1. 添加需要原因(为空 / 纯空白拒绝);命中地址提现被拒、话术**不含「黑名单」**;绑定同一地址被拒;移除后恢复;重复添加提示且不报 500、只有一行;被拦截的尝试有 `withdrawal.address_block.rejected` 审计;增删各有审计;**别的租户的黑名单不影响本租户**。
2. 闸序:单笔限额 → 黑名单 → 冷静期 → 日限额;「既在黑名单又是全新地址」→ 黑名单话术,且地址簿未被自动记入。
3. 判定位置:黑名单只出现在 `assertWithdrawalLimits` 与 `addAddress` 两处(守卫钉调用点;读源码守卫用 `regionFrom` 切段,锚点丢了要炸,纪律 ②ᵃ);路由里没有第二份判定。
4. 隔离:新表所有查询带租户条件(`tenantScopeGuard` 绿);`test/twoNewTablesSchema.test.ts` 与 `capture.test.ts` 绿。
5. 后台页实机(`next dev` 上看,端口 **3150–3159**):「提现规则」页黑名单一节(空态 · 有数据 · 添加 · 移除二次确认 · 置灰说明);1350 / 1920 各量一份(列宽、`scroll.x`、行高、**控制台零报错**;属性类水合与库告警只有 `next dev` 才打印);平台侧访问被拒。**玩家页** 375 与桌面各一份 DOM 证据:提现页命中黑名单地址的拒绝话术、地址簿绑定被拒的话术都渲染出来且不含「黑名单」。
6. E2E(`betting_test`,**走真实路由**,自建租户、跑完删净、清理挂在「跑完」上;新 E2E 要登记进聚合器 `scripts/test-rewards.mjs` 与 `scripts/dbScriptScopes.ts`,`test/regressionCoverage.test.ts` 会查):黑名单一条龙(加 · 拦提现 · 拦绑定 · 移除后恢复 · 审计)。⚠️ 自建租户绑域名后服务端租户缓存最多 2 秒才看见(台账 L-155):用该租户**独有的 `*.localhost` 域名**并从 `http://<该域名>:<端口>` 直连,或改绑后等 ≥ 2.5 秒;**不要复用 `localhost` 去改绑**。(T53 的 `scripts/e2e-withdrawal-address-cooldown.ts` 是「直接 import 路由处理函数 + 请求作用域」的先例,可照它写。)
7. `scripts/purge-tenants.ts` 过渡断言已换回直调,`npm run typecheck` 仍绿。
8. 既有守卫与 E2E 全绿(尤其 T53 的 `test/withdrawalAddressCooldown.test.ts` 与 `e2e-withdrawal-address-cooldown`),改锚只随形状改、意图不变。

### 证伪(≥ 8 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;**顺序跑,证伪期间不起构建**;日志文件名带轮次)
- F1 去掉 `assertWithdrawalLimits` 里的黑名单闸 → 「命中被拒」E2E 红并点名。
- F2 去掉 `addAddress` 的黑名单门 → 「拦绑定」红并点名。
- F3 **写入与比对用两个不同的归一化**(例如比对时不归一化)→ 大小写用例红并点名(这是「同一个函数」的证明)。
- F4 黑名单查询去掉 `tenantId` 条件 → 「别的租户不受影响」红并点名。
- F5 去掉被拒审计 `withdrawal.address_block.rejected` → 红并点名。
- F6 把黑名单闸挪到冷静期之后 → 「既在黑名单又是全新地址」用例红(得到冷静期话术 / 地址簿被自动记入)并点名。
- F7 允许空原因添加 → 「原因必填」红并点名。
- F8 拒绝话术改成含「黑名单」三个字 → 「话术不透露」红并点名。
- F9(建议)移除不写审计 → 红。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;新增 / 改动的 E2E 在 `betting_test` 上 `EXIT=0`(需要 HTTP 实例的自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`;**收尾只杀你自己起的进程**(记 PID 或按自己端口 `lsof -ti tcp:<端口>`),**禁止 `pkill -f next-server` / `pkill node`**)。共享库偶发红先复跑并如实写进回报。
- `npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)—— 用「退回基线复跑、错误清单 diff」证明既有,别据此去动无关文件。

## 5. 文件触碰面

- 写:`src/lib/blockedWithdrawalAddresses.ts`(新)· 纯模块(新,如 `src/lib/blockedAddressSpec.ts`)· `src/lib/withdrawals.ts`(仅黑名单闸)· `src/lib/withdrawalAddresses.ts`(仅 `addAddress` 的门与规范化复用)· 黑名单增删接口(新,在提现规则那一页的接口体系下,`src/app/api/admin/` 下)· `src/app/admin/withdrawals/WithdrawalRulesForm.tsx`(仅黑名单一节)· `scripts/purge-tenants.ts`(仅换回直调)· 相关测试与 E2E · 聚合器与 `scripts/dbScriptScopes.ts` 登记 · 第 3 节文档 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t51/`(含 `rule-text-proposal-blacklist.md`)
- **不碰**:`prisma/` · `src/lib/reporting.ts` · `src/lib/risk*.ts` · `src/lib/configAudit.ts` · `src/lib/auth.ts` · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/` · 冷静期 / 拆单 / 操作员账号安全相关文件(别的单在做或已合)。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`(资金 / 认证),先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/money-and-ledger.md`(「拦提现的判定只许加在一处」一节全文)· `multi-tenant-isolation.md` · `change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么 / 「搬运 = 未审视」)· `admin-design.md`(后台页规范)。
- 业务拒绝抛 `DomainError` 子类,不许裸 `Error`;后台与玩家侧文案不写 markdown 记号;玩家可见话术不透露「黑名单」;金额一律 BigInt。
- **共享库**:`betting_test` 共用,造的租户 / 玩家 / 黑名单行 / 地址簿行用完删掉,清理挂在「跑完」上;不许清全局表(`test/e2eSharedDbScope.test.ts`)。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里不要手写计数;判绿只认 `; echo EXIT=$?`,不加 `head`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有范围 / 口径 / 与既有冲突 / 真金类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验;附加约束 3:指挥官在合并提交上复跑新 E2E,并逐份读 F1–F9 留档的末行与点名;C 档关键守卫(F3 归一化同一个函数、F6 闸序、F4 租户隔离)指挥官自己再复证一份。合并后 `docs:sync` + 重生成功能清单 xlsx。
