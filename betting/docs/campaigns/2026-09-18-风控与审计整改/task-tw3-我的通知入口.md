# TW3 · 「我的通知」入口:安全提醒每个租户操作员都够得着、有未读提示(T2 档 · 走查清单 #13)

> 战役「风控与审计整改」G3 走查清单(D-387)分诊后的修补单。**归属已由 PO 裁定(2026-09-21,D-391,方案 A)**:把操作员收件箱从「消息中心」拆出来,做成每个租户操作员都能进的「我的通知」,放在头像菜单里(与「账号安全」同一处),带未读提示;消息中心只留发站内信与公告。D-372 验证分档 **T2 档**(新增一个后台页 + 外壳角标;准入判定不改,只新增一个「租户侧、不要求权限键」的页面)。派单模式:自动(D-373),一次只派一个(D-371);模型 Sonnet 5。**PRD 免**(PO 已裁定归属,展示与入口层)。

## 1. 背景(业务语言)

走查员锁了一个账号(连错密码),以租户超管身份去找那条提醒:
- 提醒在「消息中心」页面的「平台通知」页签里(标题「后台账号已被临时锁定」,含解锁时刻、脱敏 IP、「如果不是账号本人在操作…请联系管理员核查」),**但侧栏与顶栏都没有任何未读红点 / 数字**,页面页头写的还是「给玩家发站内信与公告」——安全提醒没有任何主动提示位置,页签叫「平台通知」也不像「这是发给你自己账号的安全提醒」。
- **更深一层(指挥官查代码发现,D-390)**:收件箱的接口只要求登录会话,而消息中心页面(`src/app/admin/notifications/page.tsx`)的准入是 `notifications.manage`(发站内信 / 发布公告的权限);锁号 / 新设备 / 异地 / 两步验证被重置的提醒发给的是**被锁本人与同租户有 `operators.manage` 的管理员** —— 只有 `operators.manage`、没有 `notifications.manage` 的收件人**连页面都进不去**,光加红点也够不着。

## 2. 要做的事

1. **新增页面「我的通知」**(租户侧,`src/app/admin/inbox/page.tsx`,先 `ls src/app/admin` 确认名字不冲突;若你有更好的路径名在回报里说明):
   - 准入:`pageGuard(undefined, { side: 'tenant' })` —— **不要求任何权限键**(每个能登进租户后台的人都有自己的收件箱),平台侧操作员被弹回(平台操作员没有收件箱,`GET /api/admin/notifications` 对他们本来就回空)。**不许**顺手给它加 `notifications.manage`。
   - 内容 = 把 `src/app/admin/notifications/AdminNotificationsClient.tsx` 里现成的 `OperatorInbox`(收件箱列表 · 「全部已读」· 点一条标已读)**搬过来**,**只搬不抄**(admin-design「拆页纪律」:组件只搬不抄,同一份不许在两个页面各有一份)。页头 `AdminPageHeader`:标题「我的通知」,说明写清楚它装的是什么(发给你这个账号的通知:账号安全提醒、平台通知)。
   - **消息中心**(`AdminNotificationsClient` 租户分支)去掉「平台通知」页签,只剩「发送站内信」「公告管理」两个页签(默认落第一个);页头文案不变。**拆页纪律的第 1、5 条**:拆之前列「原页面提供哪几件事」,拆之后逐件确认落点;守卫钉「收件箱组件被新页面渲染」(不是「文件存在」),并钉「消息中心不再渲染它」——**两个方向都钉**。
2. **入口与未读提示**(`src/app/admin/AdminShell.tsx`,外壳两侧共用,**只在租户侧生效**):
   - 头像下拉菜单里,在「账号安全」旁加「我的通知」(与它一样**不挂权限**,`onClick` 走本侧 `ADMIN_PREFIX`);有未读时菜单项带未读数,**头像上带一个红点**(没有未读时什么都不画,不占位)。
   - 顶栏待办条加一项「未读通知」:**没有未读不出现**(`show` 含 `count > 0`,理由与「风控待处理」「六合彩两项」一样,是宽度:见该处注释与 `verify/t04/`),点进去到「我的通知」;**只租户侧、任何租户操作员都显示**(不看权限键)。
   - **未读数只有一个口径,页面与角标同源**:在 `src/lib/notifications.ts` 里加一个读侧函数(只数不取行,租户 + 操作员双重作用域,与 `listForOperator` 的可见范围**同一份 where**,抽成共用),`listForOperator` 的 `unread` 也改由它给 —— 两处各数一遍的形态是「角标说 3、页面里只有 2 条未读」。取数走既有 `GET /api/admin/notifications` 加一个 `?countOnly=1`(只回 `{unread}`)**或**新增一条更轻的路由二选一:**优先复用现有路由加参数**(新增路由会让 `docs:check` 的路由计数与 `product-architecture.md` / `docs/inventory/overview-2026-09-10.html` 里手写的分母不符,要同步改;新增页面本身也要 +1,见文档回写);外壳与其它待办同一个轮询节奏(先看 `pendingApprovals` 是怎么取的,照抄形状)。
   - **标已读后角标立刻更新**,不等下一轮轮询:「我的通知」页里标已读后派发一个事件(名字自取,参照 `wallet:changed` 的做法,外壳监听),外壳收到就重取一次未读数。
   - **实机量宽度(硬约束)**:顶栏那一行「不许写 overflow」,放不下的表现是撑高顶栏或把右侧账号区挤出屏。1350 宽下,把**最坏组合**(风控待处理 + 六合彩待录号 + 六合彩无在售期 + 你新增的未读通知 + 常驻三项,能造数据就造,造不出就分项量宽度求和)量一遍,**账号区必须仍完整在屏内**;放不下就**只保留头像红点与菜单项、去掉顶栏那一项**,并在回报 ③ 写明实测数字。
3. **不改**:通知的发送、内容与收件人(锁号 / 新设备提醒发给谁、写什么话都不动 —— 「话术对管理员不成立」另有安排);`notifications.manage` 对发送 / 公告的准入不变;平台侧「通知租户」页不动。

## 3. 完成判据(T2 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);改后 `# tests` = 基线 + 你新增的条数,回报里写清两个数。
- **准入用行为证据,不是 grep**:沿用 TW2 留下的 `test/pageGuardHarness.ts` 与 `test/adminAdmissionBehavior.test.ts` 的写法,喂真实形状的操作员 —— ① 租户超管 ② 只有 `operators.manage` + `audit.view`、**没有** `notifications.manage` 的租户运营 ③ 完全没有权限键的租户操作员 ④ 平台超管 —— 对新页面的结论:①②③放行、④弹回平台首页;**②与③放行是本单的核心**。
- 未读数两个方向:构造「一批可见通知 + 一部分已读 + 别的操作员 / 别的租户的通知」,读侧函数的数 = 列表里 `read === false` 的条数;换操作员(别人的定向通知)数字不同;别的租户的不计入。

### 行为
1. 没有 `notifications.manage`、有 `operators.manage` 的租户运营:被锁时收到的提醒,**能在头像菜单进「我的通知」看到**,菜单项与头像有未读提示,顶栏(若量宽度后保留)有「未读通知」项;点进去看到那条提醒;点「全部已读」后提示当场消失。
2. 消息中心页面(有 `notifications.manage` 的运营):只剩「发送站内信」「公告管理」;原来这两个页签的所有能力仍在;`test/adminDesign.test.ts` 里「拆页后每一项都还有落点」类守卫绿。
3. 平台侧:头像菜单没有「我的通知」、顶栏没有该项(平台操作员无收件箱);直接打开该地址被弹回平台首页。
4. 本单主要是列表页 + 外壳角标。实机(`next dev`,端口 **3160–3169**,库 `betting_test`;造后台操作员夹具时记得设 `twoFactorEnabled`,否则超管会被 T36 的强制两步验证拦成红屏;登录接口每 5 分钟限流 8 次、参数 `side` 只有 `platform` / `tenant`,造好会话后复用):「我的通知」页在 1350 / 1440 / 1920 三宽下量**各列实测列宽 · 有无横滚 `scroll.x` · 逐行行高**(若是列表 `List` 而非表格,行高逐条量、列宽写不适用并一句理由);顶栏最坏组合量宽度(见上);控制台零报错。
5. 既有守卫全绿:`test/adminMenu.test.ts` · `test/adminShellPro.test.ts` · `test/adminDesign.test.ts` · `test/adminSides.test.ts` · `test/adminAdmissionBehavior.test.ts` · 与通知相关的守卫(`ls test | grep -i notif`);改锚只随形状改、意图不变。

### 证伪(3 份,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)
- **F1** 让读侧的未读计数函数不带操作员维度(或让 `listForOperator` 的 `unread` 不再走它)→ 「角标数 = 列表未读数」的断言红并点名。
- **F2** 给新页面加上 `notifications.manage` 准入 → 「只有 `operators.manage` 的运营能进」的行为断言红并点名(**本单的钉子**)。
- **F3** 让平台操作员也能进新页面(去掉 `side: 'tenant'`)→ 「平台超管被弹回」的断言红并点名。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增模块 / 新文件落点 → `docs/modules.md` | ✅ `npm run docs:sync` 重生成清单块 | 新页面 / 新 lib 函数都会被收录 |
| 新增 / 改后台页面 → 实机验收 | ✅ | 「我的通知」+ 消息中心 + 外壳角标 |
| 新增 / 改业务流程 → `docs/flows.md` | ✅ 若该文档有「操作员通知 / 安全提醒」一节 | 先 `grep -n "收件箱\|安全提醒\|平台通知" docs/flows.md`,**只改与本单相关的一两句**(该文件体积接近上限,禁止大段新增) |
| 新增功能 → `docs/product-architecture.md`(状态唯一来源)与 `docs/features.gen.py` 的 `ROWS` | ✅ 加 / 改一行,**然后跑 `npm run features` 并把 `docs/features.xlsx` 一起提交** | 新页面 +1 会让路由计数 +1:同步改 `docs/product-architecture.md` 与 `docs/inventory/overview-2026-09-10.html` 里手写的分母(`docs:check` 会点名) |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |
| 其余(schema / 命令 / 部署 / 玩家侧口径) | ❌ | 无(本单无 schema 改动) |

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx;不加 `head`)。`npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)——用「退回基线复跑、错误清单 diff」证明既有。
- 实机起服务只杀你自己起的进程(记 PID 或 `lsof -ti tcp:<端口> -sTCP:LISTEN`),**禁止 `pkill -f next-server` / `pkill node`**;夹具用完清掉并回查残留(operators / roles / sessions / 通知 / 登录限流窗口)。

## 4. 文件触碰面

- 写:`src/app/admin/inbox/page.tsx` 与其客户端组件(新)· `src/app/admin/notifications/AdminNotificationsClient.tsx`(仅搬走收件箱与去掉页签)· `src/app/admin/AdminShell.tsx`(头像菜单一项 + 头像红点 + 待办条一项 + 未读轮询与事件监听)· `src/lib/notifications.ts`(共用 where + 只数不取行的读侧函数)· `src/app/api/admin/notifications/route.ts`(仅加 `?countOnly=1` 分支)· 相关测试 · 第 3 节所列文档回写与 `docs/features.xlsx` · `docs/campaigns/2026-09-18-风控与审计整改/verify/tw3/`
- **不碰**:`prisma/` · 通知的发送侧(`sendToTenantOperators` / 锁号 / 新设备提醒的写入与文案)· `src/lib/permissions.ts` 的权限与菜单登记(「我的通知」不是权限菜单项,只进头像菜单)· `notifications.manage` 对发送与公告的准入 · 平台侧页面 · `.claude/rules/` · `CLAUDE.md` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/`。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 5. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么)· `admin-design.md`(拆页纪律、顶栏待办条「只取数不算口径」、水合安全、后台图标与菜单同批)· `multi-tenant-isolation.md`(新读侧函数租户 + 操作员双重作用域,会被 `tenantScopeGuard` 扫)。
- 后台文案不写 markdown 记号、不指方位词;首渲染不取服务端与浏览器必然不同的值。
- 临时文件与证伪备份不要放进 worktree 的扫描面;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。取证大文本别存成 `.txt` 放进 `docs/`(`docsEvidenceSize` 守卫),存被忽略的 `.log` 只提交摘要。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 测试库只连 `betting_test`(库址从主树 `.env` 里**逐个读取**,不要 `source .env`,不要把值写进报告;可以用 worktree 里的 node 小脚本按键名取值、不打印);自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`。跑单个测试文件用 `PATH="$PWD/node_modules/.bin:$PATH" node scripts/heavy-gate.mjs 单测 -- tsx --test test/<文件>.test.ts`。
- 回报固定五段(① 做了什么 · ② 物证 · ③ 停下来的问题 · ④ 未做的与原因 · ⑤ 自曝),**档位在回报第一句声明并给理由**(本单预定 T2);**已知留白 / 接受的风险一律写进 ⑤**;口径类问题给选择题 + 推荐,不自己猜。**回合结束前不要留下后台监视器 / 等待进程。**

## 6. 验收方式

- 指挥官按协议 §8.3 核验(T2 档;因新页面准入不要权限键,**多做一步**:亲自复跑「只有 `operators.manage` 的运营能进、平台超管被弹回」的行为断言并复证 F2):合并验证目录三件套 + 复证 1 份证伪。合并后 `docs:sync` 与 `npm run features`(xlsx **快进到最终提交**)。
