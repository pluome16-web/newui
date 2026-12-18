# T53 · 新地址冷静期:与白名单脱钩、默认 24 小时、硬挡、挪进统一判定处

> 战役「风控与审计整改」批 5 第一张(PO 2026-09-20 批 PRD,台账 D-364)。派单模式:自动。档位 **C**(资金闸默认值 + 跨服务 / 接口 / UI)。受战役附加约束 3 管。**本单不含 schema**(用的是已有的 `WithdrawalAddress` 地址簿表),可与 TS1(schema 单)、T25 同批并行。
> 规格(**定稿冻结,只读**):`docs/prd/2026-09-20-withdrawal-address-controls.md`——**本单只做 §3.1「新地址冷静期(T53)」及其对应的 §4 / §5 / §7 / §8 条目**;黑名单(§3.2,T51)与拆单(§3.3,T52)**不做**,它们是后续单。

## 1. 背景(业务语言)

现状:租户可配一个「新绑收款地址冷静期」(`withdrawal.addressCooldownHours`,默认 0 = 关),但它**嵌在白名单模式里**(只有开了「仅白名单地址可提」才判)、判定写在提现路由里、且「从绑定时刻起算」在白名单关着时没有定义。盗号者改完密码后直接提到新地址,冷静期对绝大多数租户等于没有。

本单改成:**冷静期与白名单脱钩,默认 24 小时,对没显式配置的租户也生效**;玩家**第一次**提现到一个从没用过的新地址时被拒,同时该地址被自动记进地址簿(承接「第一次提到它的时刻」),话术给出**具体开放时刻**;过了 N 小时才放行;放行后该地址视为「已认可」,以后直接放行。判定放进 `assertWithdrawalLimits`(拦提现的判定只许加在一处 —— `.claude/rules/money-and-ledger.md`)。

## 2. 范围(逐条,以 PRD §3.1 为准,下面是给你的落点提示)

1. **配置**:`withdrawal.addressCooldownHours` **默认 24**(改 `withdrawalConfigSpec.ts`;原默认 0);`0` = 关闭(**算放松**,放松方向已登记为 `down`,先读 `configAudit.ts` 确认不用改,只需确认默认值变化后放松判定与相关单测的期望同步);**与 `whitelistOnly` 脱钩**。租户**显式写了 0** 的保持关闭 —— 读取时要区分「未配置」(→ 24)与「显式 0」(→ 关闭)。
2. **`assertWithdrawalLimits`**(`src/lib/withdrawals.ts`):**新增 `family` 与 `address` 两个参数,在类型层设为必填**(不许可选:可选 = 缺参即跳过冷静期,是与既有 `if (args.tenant)` 缺省跳过同形的第二份 fail-open)。调用点全部补参:生产 2 处(路由预检 `src/app/api/wallet/withdraw/route.ts`、`requestWithdrawal` 事务内调用)+ E2E 里直接调它的地方(`scripts/e2e-promo-withdrawal-holds.ts`、`scripts/e2e-password-reset.ts` 的几处;**行号以你开工时为准,自己 grep**)。**冷静期闸的位置:在「单笔限额」之后、「日限额」之前**(PRD §3.1;T51 之后会把黑名单插在它前面,本单不做,也不要为它留 TODO 占位)。
3. **冷静期判定**(设 `N = addressCooldownHours`,`N > 0` 时;判定口径抽进**无 IO 的纯模块**并写单测,喂真实数据形状,不要写成读源码的守卫):
   - 该玩家在**未失败 / 未取消 / 未驳回**的提现里(状态集合以代码为准:`TransactionStatus` 里的 PENDING / PROCESSING / COMPLETED,只读 `Transaction`,**带 `tenantId` + `userId`**)**用过这个 `(family, address)`** → 已认可,放行;
   - 否则查地址簿该行:**没有** → **先写一行**(`createdAt = 现在`,`label` 标记「首次提现自动记入」)**再拒绝**;**有**且 `createdAt + N 小时` 未到 → 拒绝;**有**且已到 → 放行。
   - 话术带**具体开放时刻**(租户时区,与密码重置冷静期同一口径 `formatTenantMoment`),不用「N 小时后」相对说法,不写方位词,文案不写 markdown 记号。参考 PRD 给的句式:「为保护账户安全,首次使用的新收款地址需等待 N 小时后才能提现到它,预计 <时刻> 起可以」。
   - 拒绝要抛 `DomainError` 子类(不许裸 `Error`,否则玩家看到 500 而不是原因)。
4. **写地址簿行的时机与 client(实现约束,不是自动成立的,PRD §3.1 第 5 条)**:
   - 写发生在**路由预检那次**(不带事务、不传 client 的那次 `assertWithdrawalLimits`),**用 base `prisma`**;事务内那次(传 `client: tx`)**必须显式跳过写、只读判定** —— 否则 `requestWithdrawal` 后续的任何回滚会把「第一次提到它的时刻」一并抹掉,表现是冷静期每次重新起算、零报错。
   - **预检点排在支付密码校验之后**(路由现有顺序),别调整闸序把它挪到密码之前。
   - **写入用唯一键幂等**:同一玩家并发 / 重复提交同一新地址只得一行(先读 `WithdrawalAddress` 的唯一键与 `addAddress` 的既有写法;不许 `create()` + 捕获唯一冲突 —— 事务内唯一冲突会 ABORT 事务;这里预检不在事务里,但仍以 `upsert` / `createMany({skipDuplicates})` 一类幂等写法为准,先看仓库里的先例)。**写失败一律按拒绝处理(fail-closed,不放行)**。
   - **拒绝的尝试不留提现单**,所以不进拆单计数、不进日限额统计(既有形态,不改)。
5. **`withdrawalAddresses.ts`**:`assertWithdrawableTo` **删掉里面的冷静期段,函数保留**;`src/app/api/wallet/withdraw/route.ts` 里对它的**调用保留**(它仍负责白名单成员资格;白名单**关着时它本来就整个跳过**,不要动这一点)。**这个函数在全仓只有路由那一个调用点 —— 照「删调用点」做会让白名单整条消失,这是 PRD 自审抓到的坑。** 新增「地址是否已认可」与「自动记入」两个函数(供 `assertWithdrawalLimits` 与地址簿列表接口共用,**口径只有一份**)。
6. **玩家侧地址簿**:`api/wallet/addresses` 列表**随每行下发冷静期状态**(判据 = 该行**未被认可**(没在未失败提现里用过)且 `createdAt + N 小时` 未到;**一次查出该玩家已认可的地址集合,不逐行查**;开放时刻由**服务端按租户时区格式化**,与拒绝话术同一个函数);`AddressBookManager.tsx` 里**所有仍在冷静期内的行**(自动记入的,**以及玩家手动绑定的新地址** —— 冷静期已与白名单脱钩,手动绑的同样要等)都显示「冷静期中,将于 <时刻> 可用」;删除确认里「重新添加还要重新过冷静期」的说明按新定义改写(**已在未失败提现里用过的地址,删了再加仍视为已认可;从没提成功过的,删掉再提会重新自动记入、重新起算**)。
7. **后台「提现规则」页**(`WithdrawalRulesForm.tsx`):冷静期从白名单那一节里**挪出来独立成一节**,说明文字改成新语义(默认 24 小时、与白名单无关、`0` 关闭并说明关闭 = 放松管控会留痕)。**本单不加黑名单一节**(T51)。**保存通道**:该页保存走 `api/admin/tenant` 的 zod —— 先读并确认 `addressCooldownHours` 在 zod 里(纪律:zod 声明 = 请求的全部字段,漏了会静默丢),数值范围 / 类型不变。
8. **数同类(重要,结论逐条写进回报 ②)**:默认值 0→24 之后,**所有走「真提现路径」的既有 E2E / 单测夹具**都会撞新闸(夹具租户没显式配 `addressCooldownHours`,新地址会被拒)。`grep -rn "requestWithdrawal\|/api/wallet/withdraw\|assertWithdrawalLimits" scripts test --include='*.ts'` 逐个核:凡是走了 `tenant` 传参路径、又提到「没用过的地址」的,**修载体**(夹具租户显式设 `addressCooldownHours: 0`,或先让该地址成为「已认可」),**不许为让它们绿去动产品**;不传 `tenant` 的夹具新闸不生效(既有缺陷,PRD §7 已接受),但要在回报里逐个列出。`scripts/e2eFixture.ts` 的 `fixtureTenant` 默认配置是否受影响也要看。
9. **文档回写**(逐行过 Doc Maintenance 表,见第 3 节)。

### 明确不做

- **不做黑名单(T51)、拆单(T52)**,不加新表 / 新权限 / 新定时任务 / 新配置叶子(只改一个既有叶子的默认值)。
- **不动 `.claude/rules/money-and-ledger.md`**:规则文本改动**合入前原文要交 PO 过目**(CLAUDE.md「改规矩本身怎么定档」)—— 你在 `verify/t53/rule-text-proposal.md` 里写出**逐字的拟改文本**(五道闸清单加「新地址冷静期」;「新增『永远适用』的闸时照 `fundsHoldOf` 放,别照日限额放」那句下加一行勘误,说明冷静期为何与日限额同待遇:PO 选,继承 `if (args.tenant)` 缺省跳过的旧缺陷,由类型层必填的地址参数与生产路由守卫兜住;**黑名单相关的那半留给 T51**),指挥官交 PO 过目后另派小单落地。
- 不改 PRD、不写 CHANGELOG(指挥官写)。

## 3. 交付物与取证

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 充值 / 提现 / 账本 / 隔离逻辑(`src/lib/*`)→ `docs/flows.md` + 对应 rules | ✅ `docs/flows.md`(提现链路那段明写了 `assertWithdrawableTo`,改成新口径);rules 文本改动**只出拟改稿**,见上 | |
| 新增 / 改流程 · 状态 | ✅ `docs/product-architecture.md`(状态唯一来源)· `docs/change-map.md`(提现相关几处) | |
| 已实现功能 | ✅ `docs/features.gen.py` 的 `ROWS` 相应行 → **自己跑 `npm run features` 并把 `docs/features.xlsx` 一起提交** | |
| 玩家侧规则 / 状态词 / 条款口径 | ✅ **`docs/knowledge-base-player.md`**(§7 整节把冷静期挂在「如果本站开了白名单」下,要拆成两半;§6 提现条件表加一行)—— **遵守其顶部写法约定:不写具体数值(不写「24 小时」这类数)** | |
| 部署 / 运维一次性说明 | ✅ **`docs/tenant-crypto-deployment-guide.md`**(三处按旧口径:配置表里「0=关、按需」· 故障分诊「玩家提示新地址冷却中」· 上线清单「地址白名单策略已定」→ 改成「默认 24 小时、与白名单无关、对未显式配置的租户也生效」并把冷静期从白名单条目里拆开)· `docs/handover-deployment.md`(默认值变化的一次性说明:**存量没配过冷静期的租户上线后新收款地址默认要等 24 小时**) | |
| schema | ❌ | 本单不含 schema |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |
| 后台页面 | ✅ 走 `docs/operations.md`「后台页面的实机验收」(见第 4 节) | |

### 取证(以你开工时的 master 为准)

```
$ grep -n "assertWithdrawalLimits\|assertWithdrawableTo" src/lib/withdrawals.ts src/lib/withdrawalAddresses.ts src/app/api/wallet/withdraw/route.ts
$ grep -rn "assertWithdrawalLimits" scripts test --include='*.ts'        ← E2E 直调点(补参)
$ grep -n "addressCooldownHours" -r src scripts test --include='*.ts' --include='*.tsx' | head -30
$ sed -n 100,175p src/lib/withdrawalAddresses.ts                         ← assertWithdrawableTo 现状(先读再动)
```

## 4. 完成判据

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`;回报给新旧总数并解释差值(新增测试条数逐个列出)。
- 冷静期用例**必须能在构造的租户上显出差异**(纪律 ②⁶):租户「该键未写」→ 默认生效;租户「显式 0」→ 关闭。两种都要有用例。

### 行为(对应 PRD §4)
1. 冷静期(白名单**关**):玩家第一次提现到没用过的新地址 → 被拒、话术带具体开放时刻、地址簿出现该行;同一玩家 N 小时内再提 → 仍拒(开放时刻**不变**,证明「先写后拒」);过了 N 小时 → 放行且提现单建成;之后同一地址再提 → 直接放行(已认可);**并发提交同一新地址只有一行**;`addressCooldownHours = 0` → 关闭。
2. 冷静期(白名单**开**):未绑定 → 「请先绑定」话术**与改前逐字一致**;已绑定但没过冷静期 → 拒绝带开放时刻。
3. 冷静期不再依赖白名单:「该键未写」的租户默认生效(按「该键未写」构造租户断言,**不断言、不引用任何库里的租户家数**);显式 0 的保持关闭;旧地址按 `createdAt` 计。
4. 判定位置:冷静期只出现在 `assertWithdrawalLimits`(守卫钉调用点;`assertWithdrawableTo` 里已无冷静期段,且路由对它的调用**仍在**);`assertWithdrawalLimits` 的 `family` / `address` 必填(类型层;用一个 `// @ts-expect-error` 用例或守卫证明缺参编译不过)。
5. 玩家侧:提现页与地址簿的拒绝话术;**所有仍在冷静期内的地址簿行(自动记入的与手动绑定的)都带「冷静期中」标记**;`AddressBookManager` 的说明按新定义改写;**375 与桌面各一份 DOM 证据**(渲染层要真开浏览器看,不是读代码)。
6. 后台页实机:「提现规则」页冷静期独立一节 + 说明;1350 / 1920 各量一份(列宽、`scroll.x`、行高、**控制台零报错** —— 属性类水合与库告警只有 `next dev` 才打印,在 `next dev` 上看);保存 0 / 保存 24 / 刷新回读一致(zod 不吞字段)。
7. E2E(`betting_test`,**走真实路由**,自建租户、跑完删净、清理挂在「跑完」上):冷静期一条龙(白名单关 / 开各一条 · 并发 · 过期放行);**新增的 HTTP E2E 要登记进聚合器 `scripts/test-rewards.mjs`**(`test/regressionCoverage.test.ts` 会查)。⚠️ **自建租户绑域名后,服务端租户缓存最多 2 秒才看见新绑定(台账 L-155)**:用自建租户**独有的 `*.localhost` 域名**(此前没人请求过它)并从 `http://<该域名>:<端口>` 直连(Node `fetch` 丢 Host 头,别依赖改 Host),或在改绑后等待 ≥ 2.5 秒再发第一个请求;**不要复用 `localhost` 去改绑**。
8. 数同类结论(第 2 节第 8 条)逐个写进回报 ②。
9. 既有守卫与 E2E 全绿,改锚只随形状改、意图不变。

### 证伪(≥ 6 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;**证伪一律顺序跑,证伪期间不起构建**)
- F1 **拆掉「先写地址簿行」那一步**(只拒不写)→ 冷静期一条龙里「第二次提现应识别为还没到、且开放时刻不变」那条红并点名(**这是 PRD §8 点名要证的**)。
- F2 **事务内那次也去写行**(不跳过写)→ 回滚场景用例红并点名(构造:预检通过后事务内因余额不足回滚,行必须仍在、`createdAt` 不变)。
- F3 把默认值改回 0 → 「该键未写的租户默认生效」用例红并点名。
- F4 让冷静期又依赖 `whitelistOnly`(白名单关就不判)→ 「白名单关」用例红并点名。
- F5 把 `assertWithdrawalLimits` 的 `family` / `address` 改回可选 → 类型守卫红并点名。
- F6 把路由里 `assertWithdrawableTo` 的调用删掉 → 白名单开着的「未绑定 → 请先绑定」用例红并点名(证明 PRD 自审抓到的坑有守卫守着)。
- F7(若适用)把冷静期判定挪回路由 / 或在 `withdrawalAddresses.ts` 里再写一份 → 「判定位置」守卫红并点名。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ);走到那一行且初始状态能显出差异(纪律 ②⁶)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;你新增 / 改动的 E2E 在 `betting_test` 上 `EXIT=0`(需要 HTTP 实例的用自己的 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`,端口 **3190–3199**;**收尾只杀你自己起的进程**(记 PID 或按自己的端口 `lsof -ti tcp:<端口>`),**禁止 `pkill -f next-server` / `pkill node` 这类按名字的宽匹配**)。共享库上别的会话可能同时跑数据脚本,某条断言偶发红先复跑并如实写进回报。

## 5. 文件触碰面

- 写:`src/lib/withdrawals.ts` · `src/lib/withdrawalAddresses.ts` · 冷静期纯判定新模块(如 `src/lib/withdrawalCooldownSpec.ts`)· `src/lib/withdrawalConfigSpec.ts` · `src/app/api/wallet/withdraw/route.ts` · `src/app/api/wallet/addresses/**` · `src/app/**/AddressBookManager.tsx` · `src/app/admin/**/WithdrawalRulesForm.tsx` · `src/app/api/admin/tenant/route.ts`(仅在 zod 缺字段时)· 相关测试与 E2E 夹具 · 新 E2E 脚本与聚合器登记 · 第 3 节文档 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t53/`(含 `rule-text-proposal.md`)
- **不碰**:`prisma/` · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/` · 黑名单 / 拆单相关的任何文件(`risk.ts` · `riskRulesSpec.ts` · `riskTypeLabels.ts` · `riskDetailSpec.ts` · `RiskRulesForm.tsx`)。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`(资金 / 认证),先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/money-and-ledger.md`(「拦提现的判定只许加在一处」一节全文)· `multi-tenant-isolation.md`(新查询都带 `tenantId`;`tenantScopeGuard` 会扫)· `change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么 / 「搬运 = 未审视」)· `frontend-aurora.md`(玩家端:令牌、字号、`formatUsd`、无 markdown 文案、首渲染不取时间)· `admin-design.md`(后台页:列宽档位、`scroll.x`、弹层、配置页回填时机)。
- 金额一律 BigInt,不引入浮点;玩家侧文案不指方位、不写 markdown 记号;业务拒绝抛 `DomainError` 子类。
- **共享库**:`betting_test` 共用,造的租户 / 玩家 / 地址簿行用完删掉,清理挂在「跑完」上;不许清全局表(`test/e2eSharedDbScope.test.ts`)。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里**不要手写计数**;判绿只认 `; echo EXIT=$?`,不加 `head`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有范围 / 口径 / 与既有冲突 / 真金类问题(尤其「默认 24 小时对夹具 / 存量的连带」):选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验;附加约束 3:指挥官在合并提交上复跑新 E2E,并读证伪留档的末行与点名(尤其 F1、F2、F6);合并后另派小单落地 `rule-text-proposal.md`(PO 过目后);T51(黑名单)在本单合并后才派(同改 `assertWithdrawalLimits`,不并行)。
