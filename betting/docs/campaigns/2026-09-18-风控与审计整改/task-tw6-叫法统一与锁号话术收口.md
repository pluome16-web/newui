# TW6 · 叫法统一与锁号话术收口(T2 档 · 走查清单 #7 #9 #18 #22 #32 #42 #49 #50 #16 + 锁号话术同形处)

> 战役「风控与审计整改」G3 走查清单(D-387)分诊后的修补单。**标准名与口径已由 PO 裁定(2026-09-21,D-391)**:① 开关叫「审批闸」、待办叫「审批待办」(顶栏「待我审批」保持,它是「我的待办数」);「多人确认」「两人点头」收掉;② 冷静期标准名为**「新收款地址冷静期」**(带单位处写「新收款地址冷静期(小时)」),玩家侧话术不变;③ 「账号安全」为标准名(菜单 / 页面标题 / 站内信引导语统一,不再写「我的账号安全」);④ **锁号话术同形处:后台改密码接口与玩家登录**(及同形的密码 / 支付密码锁定拒绝)**都改成「约 N 分钟后可再试」**,N 用已知的解锁时刻算,时长常量只有一份。D-372 验证分档 **T2 档**(文案与展示为主,但改了玩家登录侧拒绝话术 = 玩家可见 + 认证边界,所以不降到 T1);**不改任何锁号 / 准入 / 判定逻辑与时长**。派单模式:自动(D-373),一次只派一个(D-371);模型 Sonnet 5。**PRD 免**(PO 已定口径,只改叫法与说了什么)。

## 1. 背景(业务语言)

走查员发现同一件事在后台不同页面有不同叫法,运营要靠猜。本单按 PO 定的标准名收口,并顺手改掉几处低危措辞。**只改文案与展示;逻辑、数值、权限、接口形状一个字不动。**

| 类别 | 现状 | 应该 |
|---|---|---|
| **A 审批闸叫法**(#42 #50) | 单人操作条绿态标题「当前所有受控操作都需要多人确认」(`src/lib/approvalSingleOperator.ts` 的 `CALM_HEADLINE`);九个人数框写「需要几人批准」、含义(「1 人」= 除提交人之外再要 1 个别人批)只能靠读者自己对;风控策略页叫「审批闸总开关」+「所需审批人数」、审计叫「提交审批申请 / 审批通过」 | 绿态标题说成「当前所有受控操作都需要别人批准后才生效」一类**不出现「多人确认 / 两人点头」**的话;人数框旁的说明写清「需要 N 人批准(提交人之外)」;其余各页凡指这个开关的,统一叫「审批闸」(风控策略页那一行标题已是「审批闸总开关」,保持);**先 `grep -rn "多人确认\|两人点头\|两个人点头" src` 数清所有落点(取数命令 + 结论写回报),逐处判是不是在指这个开关** |
| **B 冷静期叫法**(#49) | 提现规则页写「新收款地址冷静期」;风控策略页与审计写「新地址冷静期(小时)」(来自 `src/lib/configAudit.ts` 里 `withdrawal.addressCooldownHours` 的 `label`);还有「新收款地址」「新地址」两种简写 | 后台所有落点统一「新收款地址冷静期」(带单位「新收款地址冷静期(小时)」):**改 `configAudit.ts` 里那一条 `label` 一处**,风控策略页与审计自然跟着变(它们读同一份登记);数同类:`grep -rn "新地址冷静期\|新收款地址冷静期\|新地址" src` 逐处判,后台侧改、**玩家侧(`src/components/wallet/**`、玩家页、拒绝话术)不动**;**已经写入的旧审计行不回改**(标签落库时就存成了当时的字) |
| **C 账号安全叫法**(#18) | 头像菜单「账号安全」,页面标题「我的账号安全」(`src/app/admin/security/page.tsx` 与 `src/app/platform/security/page.tsx`),站内信引导语也写「我的账号安全」 | 统一「账号安全」:两个页面标题、`src/lib/` 里两步验证被重置 / 被锁等站内信的引导语(`grep -rn "我的账号安全" src` 数清,**注释里的不用改**)、`AdminShell` 菜单项已是「账号安全」保持 |
| **D 提现要求支付密码叫法**(#7) | 提现规则页开关写「提现必须验证支付密码」(`src/app/admin/withdrawals/WithdrawalRulesForm.tsx`),页头副标题写「是否强制支付密码」(`src/app/admin/withdrawal-rules/page.tsx`),审计与风控策略页写「提现要求支付密码」 | 统一「提现要求支付密码」(开关文字与页头副标题) |
| **E 锁号话术同形处**(PO 定「后台玩家两侧都改」) | 后台 `admin/auth/change-password` 与玩家 `auth/login` 等仍是「……账户已临时锁定,请稍后再试」,不说多久(TW4 只改了后台操作员登录) | 全部同形处改成「……约 N 分钟后可再试」:复用 TW4 在 `src/lib/operatorSecuritySpec.ts` 里的 `lockedRetryText` 思路,但**玩家侧也要用**,所以把它**抽到中性的纯层叶子**(如 `src/lib/lockNotice.ts`,无 IO 无 `server-only`,可被 `operatorSecuritySpec` 与玩家路由共用;`operatorSecuritySpec` 里原来的导出改成从叶子转出、行为不变,TW4 的单测保持绿);话术前半句按各处原有的说法(「登录失败次数过多」/「密码错误次数过多」/「支付密码错误次数过多」)传入,后半句统一「约 N 分钟后可再试」;解锁时刻空 / 已过 → 回落成该处原句。**先 `grep -rn "已临时锁定" src` 列全所有同形处(取数命令 + 清单写回报),只改「解锁时刻手里就有」的那几处**(`isLocked(x.lockedUntil)` / `paymentLockedUntil` 这一形),`src/lib/passwordReset.ts` / `identityProof.ts` 里已写「15 分钟」的两处**不动**(它们已经说了时长,且常量另有出处,只在回报 ④ 提一句「与 `auth.ts` 常量是否同源」) |
| **F 低危措辞** | ① 审计导出超限「……不出残缺文件」偏内部话(`src/lib/adminAuditExport.ts`,`adminRoundSpec.ts` 同形,#9);② 黑名单说明里露出内部动作名 `withdrawal.address_block.rejected`(`src/app/admin/withdrawals/BlockedAddressesSection.tsx`,#22);「它 (拒绝时……)」全角括号前多一个空格(`WithdrawalRulesForm.tsx`);③ 拆单规则「窗口内(含本笔)达到 ≥ 5 笔」(`src/app/admin/risk/RiskRulesForm.tsx`,#32);④ 操作员管理页超管行只有一个「重置两步验证」链接、比别的行靠左约 100px,列内对不齐(`src/app/admin/operators/`,#16) | ① 改成人话(「命中 N 条,超过单次导出上限 M 条,没有生成文件。请缩小时间范围或加上其他筛选条件后再导出。」一类,**含数字的前半句不变**);② 内部动作名换成审计页里那个**中文名**(读 `auditActionLabels` 登记表,不手写第二份)、去掉多余空格;③ 改成「一个时间窗内提现笔数(含本笔)达到 ≥ N 笔」的读得通的写法(保持组件结构,只改字);④ 操作列给固定宽度容器让单个链接与别的行首对齐(**行操作 ≤ 2 平铺的设计取舍不在本单**,只对齐) |

**明确不在本单**(遇到只写进回报 ④,不改):玩家地址簿 / 提现页的措辞与 375px 布局(#25–#29,另有专单)· 风控告警页「持续」列 / 提现审核拆单标识 / 风控策略页状态词(#33 #34 #35 #38,另有专单)· 审计对象列与类型下拉、操作员管理页显示「已锁定」(#1 #15,另有专单)· 「保存把一批跟随默认的值悄悄写成显式值」(#3,行为问题,进路线图)· 顶栏「待我审批」保持不改 · 所有 `approverHint` 点名的提交提示(PO 尚未裁定统一)。

## 2. 要做的事

1. 按上表 A–F **逐类改文案**。每类先取数(`grep` 命令与命中清单写回报 ②,含「命中但判为不改」的处及理由),再改。**能只改一处登记就改一处登记**(B 的 `configAudit` label、E 的叶子),不要在页面里散写第二份;新写的话术全部经共用叶子。
2. **E 类新叶子**(建议 `src/lib/lockNotice.ts`,无 IO、无 `server-only`,零依赖):导出一个函数(如 `lockedRetryMessage(head: string, lockedUntil: Date | null | undefined, now: Date): string`),规则同 TW4 的 `lockedRetryText`:分钟数**只从「解锁时刻 − 此刻」算**、向上取整、至少 1 分钟,话术里**不许写死时长数字**;解锁时刻空 / 已过 → 返回 `head` 拼上「,请稍后再试」的原句(与该处原来说的**逐字相同**,回归钉住)。各路由只调它。
3. **守卫**:① 叫法统一要有「不许回来」的钉子:对 A–D 四类各写一条扫描(注释与「勘误」行滤掉、扫全仓字面量,参考 `test/noMarkdownLiterals.test.ts` 与 `retiredMechanisms` 的做法),**旧叫法在后台字面量里出现即红并点名**;玩家侧文案豁免要写明理由(B 类的「新地址冷静期」在 `src/components/wallet/**` 等玩家面是刻意保留的,扫描面只取后台目录 `src/app/admin/**`、`src/app/platform/**`、`src/components/admin/**` 与 `src/lib/` 里明显是后台文案的登记表,不许用「文件名里有 admin」之外的猜测);② E 类:每个被改的路由**各钉一条**接线断言(合并成「至少一处」的话删掉其中一处照样绿,纪律 ②⁷),并对叶子函数写行为单测(两个方向:未来时刻 → 含「约 N 分钟」且 N 随 `now` 变;空 / 已过 → 与原句逐字相同)。

## 3. 完成判据(T2 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);改后 `# tests` = 基线 + 你新增的条数,回报里写清两个数。
- 「旧叫法不许回来」的扫描守卫要**两个方向**证明:对真实仓库通过;对一段构造的含「多人确认」/「新地址冷静期(小时)」/「我的账号安全」/「提现必须验证支付密码」的后台字面量红(并证明玩家面 `src/components/wallet/**` 里的「新地址冷静期」**不**会让它红)。
- 锁号话术叶子的行为单测两个方向(见上)+ **各路由原句回归**:解锁时刻为空时,每一处的返回文本与改前**逐字相同**(把改前各处的原句列成表当期望值)。
- **不改判定的行为证据**:`src/lib/auth.ts`(阈值 / 时长常量)、`src/app/api/admin/2fa/**`、锁号 / 准入判定本单**零改动**(`git diff --stat` 里不出现);各路由除话术一行外**零改动**(贴 diff)。

### 行为
1. 后台实机(`next dev`,端口 **3180–3189**,库 `betting_test`;造后台操作员夹具时记得设 `twoFactorEnabled`,登录用小写邮箱,登录接口每 5 分钟限流 8 次、参数 `side` 只有 `platform` / `tenant`,造好会话后复用):逐页看叫法 —— 审批待办页(绿态标题 · 人数说明)· 提现规则页(冷静期 · 提现要求支付密码 · 黑名单说明区不再露内部动作名)· 风控策略页与审计页里那一条冷静期(新写入的一条审计行显示新名)· 账号安全页标题(两侧)· 拆单规则表单文案 · 操作员管理页超管行对齐(量该列各行操作链接起点是否同一 x);量本单碰到的页面在 1350 / 1440 / 1920 下**各列实测列宽 · 有无横滚 `scroll.x` · 逐行行高**与改前一致(操作员管理页是表格,量;其余是表单页,写不适用并一句理由);控制台零报错。
2. 锁号话术实机:对夹具账号连错密码把后台操作员锁住,分别请求后台登录与后台改密码:拒绝话术含「约 N 分钟后可再试」,N 与库里 `lockedUntil` 对得上(改 `lockedUntil` 为 +7 / +25 分钟各请求一次,话术随之变);玩家侧:造一个玩家夹具,连错登录密码到锁定,请求玩家登录:同上;**玩家登录弹窗里(375 与桌面两个宽度)看这句话真实渲染出来的样子**(不折行难读、不被截断),贴 DOM 文本。响应原文不含任何密码。
3. 既有守卫全绿:`test/operatorSecuritySpec.test.ts` · `test/operatorTwoFactorPage.test.ts` · `test/noMarkdownLiterals.test.ts` · `test/approvalsPageCompliance.test.ts` · `test/approvalOutcome.test.ts`(尤其 ⑨ 的「勘误」形状,别碰)· `test/adminDesign.test.ts` · 所有钉着被改文案的守卫;改锚只随形状改、意图不变,**红了不许改判定 / 加豁免 / 改措辞让它绿**(纪律 ②ᵈ),先判红得对不对。

### 证伪(3 份,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)
- **F1** 把玩家登录路由里的话术调用改回原来写死的「请稍后再试」→ 那条路由的接线断言红并点名。
- **F2** 把叶子里分钟数改成写死常量 → 行为单测红并点名(报错里应出现随 `now` 变的期望)。
- **F3** 把 `configAudit.ts` 里冷静期那条 `label` 改回「新地址冷静期(小时)」→ 「旧叫法不许回来」的扫描红并点名该文件与该词。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增模块 / 新文件落点 → `docs/modules.md` | ✅ 新增 `src/lib/lockNotice.ts` 时 `npm run docs:sync` 重生成清单块 | 其余手写段不动 |
| 新增 / 改后台页面 → 实机验收 | ✅ | 见上面行为 1 |
| 玩家侧规则 / 状态词类口径 → `docs/knowledge-base-player.md` | ✅ 先 `grep -n "锁定\|稍后再试" docs/knowledge-base-player.md`:只有当它写着与新话术矛盾的句子才改;遵守该文件顶部约定(不写具体数值);**没有矛盾就不改并在回报 ② 说明** | 玩家看到的锁号话术变了,AI 客服知识库不能与之矛盾 |
| 改业务流程 / 账本副作用 → `docs/flows.md` | ❌ | 只改文案(若该文档里恰有旧话术原句,只改那一句;体积接近上限,禁止大段新增) |
| 功能清单 / `product-architecture.md` | ❌ | 无新功能 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |
| 其余(schema / 命令 / 部署) | ❌ | 无 |

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx;不加 `head`)。`npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)——用「退回基线复跑、错误清单 diff」证明既有。
- 实机起服务只杀你自己起的进程(记 PID 或 `lsof -ti tcp:<端口> -sTCP:LISTEN`),**禁止 `pkill -f next-server` / `pkill node`**;夹具用完清掉并回查残留(operators / roles / sessions / 玩家 / 租户 / 登录限流窗口)。

## 4. 文件触碰面

- 写:`src/lib/lockNotice.ts`(新)· `src/lib/operatorSecuritySpec.ts`(仅把 `lockedRetryText` 转出自叶子)· 各同形锁号话术路由(`src/app/api/admin/auth/change-password/route.ts` · `src/app/api/auth/login/route.ts` · `src/app/api/account/password/route.ts` · `src/app/api/account/2fa/{enable,disable,recovery-codes}/route.ts` · `src/app/api/account/payment-password/route.ts` · `src/app/api/wallet/addresses/route.ts` · `src/app/api/wallet/withdraw/route.ts`,**以你 grep 列全并判过的为准**,每处只改话术那一行与一行 import)· `src/lib/approvalSingleOperator.ts` · `src/app/admin/approvals/ApprovalsClient.tsx`(仅人数说明措辞)· `src/lib/configAudit.ts`(仅冷静期那条 `label`)· `src/app/admin/security/page.tsx` · `src/app/platform/security/page.tsx` · 站内信引导语所在的 `src/lib/` 文件(以 grep 为准)· `src/app/admin/withdrawals/WithdrawalRulesForm.tsx` · `src/app/admin/withdrawal-rules/page.tsx` · `src/app/admin/withdrawals/BlockedAddressesSection.tsx` · `src/app/admin/risk/RiskRulesForm.tsx` · `src/lib/adminAuditExport.ts` · `src/lib/adminRoundSpec.ts` · `src/app/admin/operators/` 下操作列所在文件 · 相关测试 · 第 3 节所列文档回写 · `docs/campaigns/2026-09-18-风控与审计整改/verify/tw6/`
- **不碰**:`prisma/` · `src/lib/auth.ts` 与任何锁号阈值 / 时长常量 · 两步验证接口 · 准入 / 权限判定 · 玩家侧地址簿 / 提现页与其措辞 · `src/lib/passwordReset.ts` / `identityProof.ts` 里已写时长的两处(只报告)· 所有 `approverHint` 点名的提交提示 · `.claude/rules/` · `CLAUDE.md` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/`。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`(资金 / 认证),先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 5. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么;②ʸ 勘误留痕带「勘误」二字)· `admin-design.md`(后台文案不写 markdown 记号、不指方位词、列宽档位)· `frontend-aurora.md`(玩家文案不指方位,说入口名字)。
- 「旧叫法」在**勘误 / 历史说明**里出现是允许的(带「勘误」二字的行,守卫先滤掉);**不要为了让扫描变绿把历史说明里的旧词删掉**。
- 临时文件与证伪备份不要放进 worktree 的扫描面;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。取证大文本别存成 `.txt` 放进 `docs/`(`docsEvidenceSize` 守卫),存被忽略的 `.log` 只提交摘要。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- **绝不**把任何密码、密钥写进代码、报告、证据文件;夹具账号口令用你自己生成的随机值,用完随夹具删除。
- 测试库只连 `betting_test`(库址从主树 `.env` 里**逐个读取**,不要 `source .env`,不要把值写进报告;可用 worktree 里的 node 小脚本按键名取值、不打印);自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`。跑单个测试文件用 `PATH="$PWD/node_modules/.bin:$PATH" node scripts/heavy-gate.mjs 单测 -- tsx --test test/<文件>.test.ts`。
- 回报固定五段(① 做了什么 · ② 物证 · ③ 停下来的问题 · ④ 未做的与原因 · ⑤ 自曝),**档位在回报第一句声明并给理由**(本单预定 T2);**已知留白 / 接受的风险一律写进 ⑤**;口径类问题给选择题 + 推荐,不自己猜。**回合结束前不要留下后台监视器 / 等待进程。**

## 6. 验收方式

- 指挥官按协议 §8.3 核验(T2 档;因动到玩家登录侧拒绝话术,**多做一步**:亲自确认 `src/lib/auth.ts` 与两步验证接口零改动、各路由 diff 只有话术一行与一行 import,并复证 F1 与 F3 各一次):合并验证目录三件套 + 复证 1–2 份证伪。合并后 `docs:sync`(如需)。
