# TW1 · 审计页与审批历史「读得懂」修补(T2 档 · 走查清单 #2 #4 #5 #6 #10 #45)

> 战役「风控与审计整改」批 3–5 关卡前的走查(`WALKTHROUGH-G3-走查清单.md`,51 条)分诊后的第一张修补单。D-372 验证分档 **T2 档**:单层展示(纯层渲染器 + 两个后台页),不碰资金 / 认证 / schema / 风控闸;派单模式:自动(D-373),一次只派一个(D-371);模型 Sonnet 5。**PRD 免**(B 档以下:改的是已批 PRD 内的展示口径,不是新规则)。

## 1. 背景(业务语言)

走查员以运营身份把审计页与审批页从头点了一遍,这几处「读不懂」都是**我们自己新做的记录在页面上的样子**:

| 走查条 | 现状 | 应该 |
|---|---|---|
| #45(高)审批页「历史」页签「结果说明」列 | 已批准的单子显示程序数据原文,如 `{"paths":["withdrawal.addressCooldownHours"],"cancelledApprovals":0}` | 显示一句人话,如「已生效:新地址冷静期(小时)」;有其他结果字段的也要读得懂;**绝不再显示 JSON 原文** |
| #5 审计「导出审计日志」详情 | `rows:1 · total:1 · window.to:— · window.from:2026-09-14T16:00:00.000Z · filters.actor:— …`(键值原样、一堆「—」、时间是 UTC 的 ISO 串,而本页别处一律按租户时区) | 中文名称行:导出条数 / 时间范围(按租户时区,与「时间」列同一口径)/ 只列**设了的**筛选条件(不设的不出现,不写「—」) |
| #6 审计「操作员登录被锁定」详情 | `ip:… · via:login_password · until:2026-09-21T01:57:38…`(键值原样,时刻 ISO UTC,IP 与「来源 IP」列重复) | 「锁定到:<租户时区时刻>」「登录方式:密码登录 / 动态码」;IP 不进详情(「来源 IP」列已有) |
| #4 审计「修改租户设置」详情 | 「bigWinMultiplier 未设 → 60;brandName 甲站 → 甲站(走查改名)」——英文键名夹在中文句子里 | 键名换成中文名(`bigWinMultiplier` = 大额中奖倍数;`brandName` = 品牌名);**同一张标签表里同形缺口一并补齐(数同类)** |
| #2 审计页列顺序 | 六列宽度之和 1460,「来源 IP」「时间」在最右,1440 / 1350 宽要横滚才看得到——**审计页最关键的「什么时候」默认看不见** | 「时间」挪到第一列(操作者之前);其余列顺序不变;宽度档位 / `scroll.x` = 列宽之和 的规矩不变 |
| #10 审计「放松管控」详情 | 「放松管控:放松管控 1 项:新地址冷静期(小时) 24 → 0」——「放松管控」说了两遍 | 去掉重复(如「放松管控 1 项:新地址冷静期(小时) 24 → 0」);**只改这一处措辞** |

**明确不在本单**(走查清单里的相邻项,另有安排,别顺手做):#10 里「无实际改动」那一行审计**是否还要写**(改的是审计写入行为,不是展示)· 审批总开关 / 冷静期 / 「账号安全」等**叫法统一**(要 PO 定标准名)· #44 提交后那句长提示 · 平台账号 / 无权限落地页 · 消息中心未读提示。遇到就写进回报 ④,不改。

## 2. 要做的事

1. **审批历史「结果说明」**(`src/app/admin/approvals/ApprovalsClient.tsx` 的「结果说明」列,现在对 `executedMeta` 直接 `JSON.stringify`):
   - 先**数清 `executedMeta` 有哪些形状**:`grep -n "executedMeta" -r src`,再读 `src/lib/approvalActions.ts` 里每个动作 `execute` 的返回值(取数命令 + 形状清单写回报 ②)。
   - 把「`executedMeta` → 一句人话」收成**纯函数**放进无 IO 的纯层(建议放 `src/lib/approvalLabels.ts` 同一叶子或新增 `src/lib/approvalOutcomeText.ts`,先看 `src/lib/approvalLabels.ts` 与 `test/approvalOutcome.test.ts` 现有边界再定;不要放进带 `server-only` 的文件)。放松管控类的 `paths` 用现有的路径中文名登记(放松管控登记表 / `relaxItemText` 用的那一份,**只用一份,不另抄**);认不出形状的一律回落成「已执行」——**任何情况下都不出现 JSON 原文**。
   - 组件只调这一个函数(接线),失败原因 `failReason` 分支不动。
2. **审计详情渲染器**(`src/lib/auditDetailSpec.ts` 的 `DEDICATED` 表):
   - 新增 `audit.export`、`admin.login_locked` 两个专用渲染器(动作键写入处:`src/app/api/admin/audit/export/route.ts` 的 `writeAudit`、`src/lib/operatorLockAlert.ts` 的 `onOperatorLocked`,元数据形状以它们写的为准,**先读再写**)。渲染器现在是纯的、不认时区:**给渲染入口加一个可选的租户时区偏移参数**,页面(`src/app/admin/audit/AuditTable.tsx` 的 `DetailCell`,用与「时间」列同一份偏移)与 CSV(`src/lib/auditCsv` 一类导出处已有 `tzOffsetMin`)都传它;**不传时的默认口径要写明并有单测**(建议:不传就不假装本地化,退回原有显示——但两个新渲染器必须有时间显示,所以默认取平台固定 UTC+8 并注明)。时刻只有一个格式化函数,别各写一遍。
   - `operator.2fa_reset` 那条「被重置的账号 · 是超级管理员 · 原因」在窄列被截断——**不改渲染器顺序**(它已是最重要的在前);走查看到的是列宽内的正常截断,悬停可看全,本单**不动**。
3. **英文键名补中文**(#4):读 `src/lib/platformConfigAudit.ts`(约 65 行起的标签表)与 `src/lib/configAudit.ts`(租户设置保存的「改前改后」),查清「大额中奖倍数 / 品牌名」这类键为何有的有中文、有的没有;把同一条保存路径(租户设置保存 `src/app/api/admin/tenant` 一类)zod 声明里**所有**顶层与常用嵌套键对照标签表,缺的补上(数同类:取数命令 + 缺口清单 + 补了哪些写回报 ②)。**不许**把英文键当兜底继续显示成「看起来像已翻译」——回落时的格式保持现状(单测钉着的那种),本单只补表。
4. **审计页列顺序**(#2):`AuditTable.tsx` 的 columns 数组里「时间」挪到最前(其余顺序不变);每列 `width` 取自 `COL*` 档位、`scroll.x` 恒等于列宽之和的既有规矩不变(`test/adminDesign.test.ts` 有守卫);**用真实浏览器量 1350 / 1440 / 1920 三个宽度**:首屏是否看得到「时间」「操作者」「动作」、是否还有多余横滚。
5. **放松管控详情措辞**(#10):去掉「放松管控:放松管控 1 项」里的重复(改渲染处的措辞,不改审计写入的字段,也不改审批页「放松管控」的其他文案)。

## 3. 完成判据(T2 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);改后 `# tests` = 基线 + 你新增的条数,回报里写清两个数。
- 「JSON 原文绝不出现」要**两个方向**证明:喂 `{"paths":[...],"cancelledApprovals":0}`、每种真实 `executedMeta` 形状、以及一个**故意认不出的形状**(如 `{"x":1}`)、`null` / 空对象,渲染结果都不含 `{` `}` `"`;同时对**已知形状**断言文本里确实出现该形状的关键信息(有「已生效」与路径中文名),防止「恒回落成已执行」也绿。
- 时间口径要有**换偏移会变**的断言:同一个 UTC 时刻,偏移 +8 与 +0 渲染结果不同(证明真的读了偏移,不是写死)。

### 行为
1. 审批历史页签:一张已批准并执行的放松管控单,「结果说明」显示人话(实机截图描述写回报,关键字对得上路径中文名)。
2. 审计页:一条 `audit.export`、一条 `admin.login_locked`、一条租户设置保存(含大额中奖倍数与品牌名)、一条放松管控审批行,详情列都是中文名称行;导出记录没有「—」占位行,时间与「时间」列同一时区。
3. 审计页「时间」是第一列,1350 / 1440 / 1920 三宽的表格宽度 / `scroll.x` / 首屏可见列各量一份(**各列实测列宽 · 有无横滚 `scroll.x` · 逐行行高**)(**实机**:`next dev`,端口 **3130–3139**,库 `betting_test`;造后台操作员夹具时记得设 `twoFactorEnabled`,否则超管会被 T36 的强制两步验证拦成红屏);控制台零报错。
4. CSV 导出的「详情」列与页面详情同一份渲染(没有第二套);表头与既有导出守卫(`test/adminAuditExport.test.ts`)不变。
5. 既有守卫全绿:`test/auditDetailSpec.test.ts` · `test/auditActionLabels.test.ts`(每个写入的动作键都登记 / 无死键)· `test/auditBeforeAfter.test.ts` · `test/approvalOutcome.test.ts` · `test/approvalsPageCompliance.test.ts` · `test/adminDesign.test.ts`;改锚只随形状改、意图不变。

### 证伪(2 份,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)
- **F1** 把审批结果说明纯函数改成对认不出的形状回落成 `JSON.stringify` → 「不出现 JSON 原文」的单测红并点名。
- **F2** 把 `admin.login_locked` 渲染器里的时间格式化改成写死不读偏移(或去掉渲染器让它回落到键值)→ 「换偏移会变」/「专用渲染器存在」的单测红并点名。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增模块 / 新文件落点 → `docs/modules.md` | 若新增了 `src/lib/` 文件才回写;`npm run docs:sync` 重生成清单块(改 modules 之外的手写段不动) | 新纯层文件会被 AUTO 清单块收录 |
| 新增 / 改后台页面 → 实机验收 | ✅ | 审计页 + 审批页各看一遍 |
| 新增 / 改业务流程或账本副作用 → `docs/flows.md` | ❌ | 只改展示 |
| 功能清单(`docs/features.gen.py`) | ❌ | 没有新功能 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |
| 其余(schema / 命令 / 部署 / 玩家侧口径) | ❌ | 无 |

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx;不加 `head`)。`npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)——用「退回基线复跑、错误清单 diff」证明既有。
- 实机起服务只杀你自己起的进程(记 PID 或 `lsof -ti tcp:<端口> -sTCP:LISTEN`),**禁止 `pkill -f next-server` / `pkill node`**;夹具用完清掉并回查残留。

## 4. 文件触碰面

- 写:`src/lib/auditDetailSpec.ts` · `src/lib/platformConfigAudit.ts`(仅补标签)· `src/lib/configAudit.ts`(仅在需要时,措辞 / 标签取值)· `src/lib/approvalLabels.ts` 或新增 `src/lib/approvalOutcomeText.ts` · `src/lib/controlRelaxSpec.ts`(仅 #10 的重复措辞,若措辞源在这里)· `src/app/admin/approvals/ApprovalsClient.tsx` · `src/app/admin/audit/AuditTable.tsx` · 导出侧渲染入口传时区偏移那一处 · 相关测试 · 第 3 节所列文档回写 · `docs/campaigns/2026-09-18-风控与审计整改/verify/tw1/`
- **不碰**:`prisma/` · 审批 / 放松管控 / 提现 / 风控的业务逻辑与接口 · 审计**写入**行为(`writeAudit` 的调用点与元数据形状)· `.claude/rules/` · `CLAUDE.md` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/`。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 5. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么)· `admin-design.md`(列宽档位、`scroll.x` 恒等于列宽之和、状态标签、时间一律走共享外壳 `timeCell` / `fmtDateTime`)。
- 后台文案不写 markdown 记号、不指方位词;时间只有一个格式化出口。
- 临时文件与证伪备份不要放进 worktree 的扫描面;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 测试库只连 `betting_test`(库址从主树 `.env` 里**逐个读取**,不要 `source .env`,不要把值写进报告);自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`。
- 回报固定五段(① 做了什么 · ② 物证 · ③ 停下来的问题 · ④ 未做的与原因 · ⑤ 自曝),**档位在回报第一句声明并给理由**(本单预定 T2);口径类问题给选择题 + 推荐,不自己猜。**回合结束前不要留下后台监视器 / 等待进程。**

## 6. 验收方式

- 指挥官按协议 §8.3 核验(T2 档):合并验证目录三件套 + 复证 1 份证伪(F1)+ 自己在审计页与审批页各看一眼。合并后 `docs:sync`(如需)。
