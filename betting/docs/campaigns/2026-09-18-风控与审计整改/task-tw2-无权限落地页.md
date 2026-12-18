# TW2 · 没权限时的落地页:不再是英文红屏,被弹回时说清原因(T2 档 · 走查清单 #40 #39 #48)

> 战役「风控与审计整改」G3 走查清单(D-387)分诊后的第二张修补单。D-372 验证分档 **T2 档**(页面层展示;**准入判定本身一个字不改**,只改「被挡之后落在哪、说什么」;若你做着做着发现要改判定逻辑,当场停下回报,不继续 —— 那是升档信号)。派单模式:自动(D-373),一次只派一个(D-371);模型 Sonnet 5。**PRD 免**。

## 1. 背景(业务语言)

走查员用一个「只有『用户与权限』『审计』权限、没有『经营概览』权限」的操作员登录后台:

| 走查条 | 现状 | 应该 |
|---|---|---|
| **#40(高)** | 登录后落在 `/admin`(租户后台首页),整页是红色叉 + 英文「Something went wrong.」+「FORBIDDEN」,左下角开发红条「1 error」。没权限的人不知道是没权限还是系统坏了 | 该操作员看到一句人话:「你的账号没有『经营概览』的查看权限」+ 指向他**自己能用的**功能入口;不出现任何英文错误页 |
| **#39** | 没有「设置管理」权限的人直接输 `/admin/risk-policy`(或点过期书签)被**静默弹回** `/admin`,什么说明也没有 | 弹回后首页顶部有一条可关闭的提示:「你没有权限打开『风控策略』(需要『xx』权限),请联系管理员开通」 |
| **#48** | 平台账号在平台域名下打开租户后台页面(如 `/admin/risk` / `/admin/risk-policy`),静默回到 `/platform`,没有说明 | 弹回后平台首页顶部有一条提示:「这个页面属于租户后台,平台账号不能打开」(反方向同理:租户账号进平台页) |

**根因(已核实,先自己再读一遍代码确认)**:
- `/admin` 首页 `src/app/admin/page.tsx` 开头 `adminScope('dashboard.view')`,没权限就 `throw new Error('FORBIDDEN')`,页面没人接,落到框架默认错误页。平台首页 `src/app/platform/page.tsx` 同形。
- 各后台页的准入闸 `pageGuard`(`src/lib/adminSession.ts`)权限不够时 `redirect(homePathOf(...))`,没带原因;两侧准入 `AdminRootLayout`(`src/components/admin/AdminRootLayout.tsx`)里 `accessVerdict` 的 `wrong-side` 同样静默 `redirect`。

**明确不在本单**:接口 `GET /api/admin/risk/open-count` 对平台账号返回 200 `{count:0}`(#48 的另一半)—— 那是顶栏待办条为平台侧留的安全空值,是否改另议,只在回报 ④ 写现状;消息中心未读提示(TW3)· 两步验证页(TW4)· 任何权限判定 / 菜单可见性判定的改动。

## 2. 要做的事

1. **首页没有「经营概览」权限时不再抛错**:`src/app/admin/page.tsx` 与 `src/app/platform/page.tsx` 在调 `adminScope('dashboard.view')` 之前先判「有没有这个权限」(用同一个判定函数 `hasPermission` / `operatorPermissions`,**不另写第二套**);没有就渲染一个**说明页**(新组件,后台页用 antd、放 `src/app/admin/` 下两侧共用):标题「欢迎使用后台」类的中性话 + 「你的账号没有『经营概览』的查看权限,菜单里是你可以使用的功能」+ 一个指向**该操作员第一个可见菜单项**的按钮(用 `src/lib/permissions.ts` 的 `TENANT_MENUS` / `PLATFORM_MENUS` + `canSeeMenu` 取,**不在页面里另写菜单**;一个可见项都没有就只显示说明与「联系管理员」)。**有权限时一切照旧**,数据查询与展示一行不动。
2. **被弹回时带原因**:
   - 新增无 IO 的纯层(建议 `src/lib/adminDeniedNotice.ts`):① 把「被拒的地址 + 原因(`permission` / `wrong-side`)」编成弹回地址上的一个**查询参数**(如 `?denied=<被拒的 pathname>&why=permission|side`,只放 pathname 与固定枚举,**不放任何用户数据**);② 首页读回它,**只按菜单登记表(`PLATFORM_MENUS` / `TENANT_MENUS`)按 path 查中文名与所需权限**(`menuPerms` + `permissionLabel`),查不到就用「那个页面」,**绝不把查询参数的原文渲染进页面**(防伪造提示 / 注入);`wrong-side` 用固定话术。
   - 接线只在两处发出:`pageGuard` 权限不够那一支、`AdminRootLayout` 里 `wrong-side` 那一支(`accessVerdict` 纯函数的返回值**不改**,`test/adminSides.test.ts` 钉着它;参数在 redirect 时拼上)。未登录去登录页、强制改密 / 强制两步验证的弹回**都不加**参数(它们各有自己的页面说明)。
   - 首页渲染一条**可关闭**的提示条(antd `Alert`,`closable`,不用 toast);没有参数时不渲染,占位不留空行。有权限的操作员、没有参数的正常访问,页面与今天逐位相同。
3. **不改任何准入判定**:谁能进哪一页、菜单谁可见,一个字不变。你新增的只是「被挡之后的一句话」。**先证明这一点**(见完成判据「先证明测量工具是对的」)。

## 3. 完成判据(T2 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);改后 `# tests` = 基线 + 你新增的条数,回报里写清两个数。
- **准入没变要有行为证据,不是 grep**:喂真实形状的操作员(平台超管 / 平台普通角色 / 租户超管 / 只有 `operators.manage` + `audit.view` 的租户运营)与一批页面路径,`accessVerdict` 与 `pageGuard` 的**结论**(放行 / 弹回到哪)在改前改后逐项相同 —— 改前先把这张「操作员 × 地址 → 结论」的表打印留档,改后再打印比对(两份输出进 `verify/tw2/`)。
- 「说明页」两个方向:没有 `dashboard.view` 的操作员**不抛错、渲染说明**;有 `dashboard.view` 的**仍渲染原概览**(不能变成恒显示说明页)。
- 提示文案的纯层要有**两个方向**:登记表里的路径 → 出对应中文名与所需权限;**登记表里没有的路径(含 `<script>`、超长串、`//evil.example`)→ 出通用话且不含原文**。

### 行为
1. 没有 `dashboard.view` 的租户操作员进 `/admin`:看到说明页与「去 xx」按钮,**没有**英文错误页、控制台零报错(`next dev`,端口 **3140–3149**,库 `betting_test`;造后台操作员夹具时记得设 `twoFactorEnabled`,否则超管会被 T36 的强制两步验证拦成红屏;超管夹具与普通角色夹具各一个)。平台侧同形:没有 `dashboard.view` 的平台角色进 `/platform`。
2. 没有 `settings.manage` 的租户操作员直接打开 `/admin/risk-policy`:落在 `/admin`,顶部有可关闭提示,写着「风控策略」与所需权限的中文名;关掉后刷新 / 再进首页不再出现(参数只在那一次跳转里)。
3. 平台账号打开 `/admin/risk-policy`:落在 `/platform`,顶部提示「这个页面属于租户后台…」;租户账号打开 `/platform/...` 任一页同理。
4. 未登录、强制改密、强制两步验证三种弹回**行为不变、地址上不带新参数**(各有单测钉)。
5. 本单**不涉及表格**,下面三项实机证据各写「不适用(无表格)」并各写一句理由,另量首页提示条与说明页在 1350 / 1440 / 1920 三宽下的整体宽度与是否出现**横滚**:各列实测列宽(不适用)· 有无横滚 `scroll.x`(量提示条 / 说明页有无横向溢出)· 逐行行高(不适用);控制台零报错。
6. 既有守卫全绿:`test/adminSides.test.ts` · `test/adminMenu.test.ts` · `test/adminShellPro.test.ts` · `test/permissions.test.ts` · `test/adminDesign.test.ts`;改锚只随形状改、意图不变。

### 证伪(3 份,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)
- **F1** 把提示纯层对「登记表里没有的路径」改成直接回显原文 → 「不含原文」的单测红并点名。
- **F2** 让 `pageGuard` 权限不够时**不再重定向**(放行渲染页面)→ 你新增的「没权限仍被挡」行为断言红并点名(这条是**准入没被顺手放松**的钉子;如果现有测试已有,指出是哪一条,并证明它此刻真的会红)。
- **F3** 把首页「没有 `dashboard.view` 就渲染说明」的判定改成恒为「有权限」→ 「没有权限不抛错」的断言红并点名。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增模块 / 新文件落点 → `docs/modules.md` | 若新增 `src/lib/` 文件才回写;`npm run docs:sync` 重生成清单块 | 新纯层文件会被 AUTO 清单块收录 |
| 新增 / 改后台页面 → 实机验收 | ✅ | 两个首页各看一遍(有权限 / 无权限 / 被弹回三态) |
| 新增 / 改业务流程或账本副作用 → `docs/flows.md` | ❌ | 只改被挡之后的展示 |
| 功能清单(`docs/features.gen.py`) | ❌ | 没有新功能(提示与说明页不算功能行) |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |
| 其余(schema / 命令 / 部署 / 玩家侧口径) | ❌ | 无 |

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx;不加 `head`)。`npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)——用「退回基线复跑、错误清单 diff」证明既有。
- 实机起服务只杀你自己起的进程(记 PID 或 `lsof -ti tcp:<端口> -sTCP:LISTEN`),**禁止 `pkill -f next-server` / `pkill node`**;夹具用完清掉并回查残留;**登录接口每 5 分钟限流 8 次**(参数 `side` 只有 `platform` / `tenant`,写错也计次),造好会话后尽量复用。

## 4. 文件触碰面

- 写:`src/app/admin/page.tsx` · `src/app/platform/page.tsx` · 新增说明页与提示条组件(放 `src/app/admin/` 下,后台页)· 新增纯层 `src/lib/adminDeniedNotice.ts` · `src/lib/adminSession.ts`(仅 `pageGuard` 里权限不够那一支的 redirect 目标)· `src/components/admin/AdminRootLayout.tsx`(仅 `wrong-side` 那一支的 redirect 目标)· 相关测试 · 第 3 节所列文档回写 · `docs/campaigns/2026-09-18-风控与审计整改/verify/tw2/`
- **不碰**:`prisma/` · `src/lib/adminSides.ts` 里 `accessVerdict` 的判定 · `permissions.ts` 的权限与菜单登记(只读它)· 任何业务页面里对 `pageGuard` 的调用点 · 接口路由 · `.claude/rules/` · `CLAUDE.md` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/`。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 5. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么)· `admin-design.md`(后台页:antd 客户端组件才能进 RSC 的边界、水合安全、反馈必须说得出原因)· `multi-tenant-isolation.md`(准入闸是隔离的一部分,不许放松)。
- 后台文案不写 markdown 记号、不指方位词(说入口的名字,不说「左侧」「右上角」);首渲染不取服务端与浏览器必然不同的值。
- 临时文件与证伪备份不要放进 worktree 的扫描面;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 测试库只连 `betting_test`(库址从主树 `.env` 里**逐个读取**,不要 `source .env`,不要把值写进报告);自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`。
- 回报固定五段(① 做了什么 · ② 物证 · ③ 停下来的问题 · ④ 未做的与原因 · ⑤ 自曝),**档位在回报第一句声明并给理由**(本单预定 T2);口径类问题给选择题 + 推荐,不自己猜。**回合结束前不要留下后台监视器 / 等待进程。**

## 6. 验收方式

- 指挥官按协议 §8.3 核验(T2 档;因触及准入闸的弹回路径,**多做一步**:亲自复跑「操作员 × 地址 → 结论」前后对照并复证 F2):合并验证目录三件套 + 复证 1 份证伪(F2)。合并后 `docs:sync`(如需)。
