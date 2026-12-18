# T33(含 T37)· 审计读侧:按对象筛 · 导出(导出本身留痕)· 三方成本分摊导出补留痕 · 页面写明「永久保存」

> 战役「风控与审计整改」批 3 的 B 级任务(D-358 收窄;D-372 验证分档 **T2 档**:B 档、不动钱、不动认证的单层功能)。派单模式:自动(D-373)。模型 Sonnet 5。**T33 与 T37 合成一张单**(都碰审计页与审计读侧;T37 只有一句话,并进来省一次派单 + 核验 + 合并的固定开销)。受战役附加约束 3 管。
> 来源:`docs/inventory/audit-2026-09-18-风控与审计.md` #20(审计不能导出、接口不支持按对象筛)与决定 10(审计保存口径写明永久)。**PRD 免**(B 档)。依赖 T31 已合(动作中文名登记表与详情渲染纯层已在 master:`src/lib/auditActionLabels.ts` · `src/lib/auditDetailSpec.ts`,**导出与页面共用它们,不另写一份**)。

## 1. 背景(业务语言)

审计页回答「谁在什么时候动了什么」,但今天:只能看不能导出(月底对账、给风控同事复盘得截屏);接口不支持「只看某一个对象(某个玩家 / 某笔提现 / 某个活动)的全部操作」;而三方成本分摊那个导出本身不留痕(谁把这份带成本的数据拉走了查不到);页面上也没说审计记录会保存多久。本单补这几件。

## 2. 范围

### T33
1. **按对象筛**:读侧 `src/lib/adminAuditList.ts` 早就有 `target?: { type, id }` 入参(营销活动「操作日志」页签在用,**租户作用域、时间窗、游标、返回形状全在这一份,别另写查询**);本单让**审计接口 `src/app/api/admin/audit/route.ts` 也接 `targetType` + `targetId`**(两个一起给才生效,只给一个 → 明确的 400 提示,不静默忽略),并在审计页(`src/app/admin/audit/AuditTable.tsx` 与平台侧页面共用的那个筛选区)加「对象类型」「对象 ID」两个筛选项(对象类型下拉取该时间窗内真的出现过的类型,做法参照现有「动作」下拉的 distinct 限定在时间窗内,别扫全表)。筛选走现有的服务端取数,**进页即加载第一页**。
2. **导出 CSV**(**导出的是当前筛选命中的全集**):
   - 新增导出路由(如 `src/app/api/admin/audit/export/route.ts`),**照 `src/app/api/admin/rounds/export/route.ts` 与 `src/lib/adminRoundExport.ts` 的先例写**:筛选参数与列表**同一份解析**(命中数与导出行数不许对不上);取数走读侧的「导出全集」入参(不经分页),**硬上限**(如 `AUDIT_EXPORT_MAX = 20000`),命中数超过 → 抛业务拒绝(`DomainError` 子类,人话:「命中 N 条,超过导出上限 20000,请缩小时间范围」),**不截断**;权限沿用审计页的 `audit.view`(**不新增权限**);作用域 `accountScope` 不变(平台导平台自己的、租户导本租户的)。
   - CSV 内容:时间(**按租户时区,表头写明时区**;平台侧用 `DEFAULT_TZ_OFFSET_MIN`)· 操作者 · **动作(中文名 + 原始英文键各一列)**· 对象类型 · 对象 ID · **详情(用 T31 的 `renderAuditDetail` 纯层渲染成人话文本)**· 来源 IP。金额只走 `money.ts`(BigInt / `formatUsdCents`),CSV 里金额纯数字不带符号(先例注释里的三条口径照抄)。
   - **CSV 公式注入防护**:单元格以 `=` `+` `-` `@` `\t` `\r` 开头的文本必须转义(前置单引号或等价做法;先看 `adminRoundExport.ts` 有没有现成的转义函数,**有就复用、没有就补一个并单测**)—— 审计详情里有运营 / 玩家可控的文本(备注、原因、昵称),导出去用 Excel 打开就是攻击面。
   - **导出本身留痕**:导出成功后 `writeAudit` 一条(动作键如 `audit.export`,`metadata`:筛选条件、行数、时间窗;**不记内容本身**),**动作键必须登记进 T31 的中文名表**(否则 T31 的「漏登记」守卫会红)。谁在什么时候导了什么窗口的多少行必须查得到。
   - 页面上加「导出」按钮(放列表工具栏,不放页头 `extra`:admin-design 勘误);点了走真实下载,失败透出原因(命中过多时显示上面那句话);按钮 loading 态。
3. **三方成本分摊导出补留痕**:`src/app/api/admin/provider-settlement/route.ts` 的 GET `export=1` 现在**不写审计**(同一文件里 POST 的 repull / resolve / dispute 都写)。补一条(动作键如 `provider.settlement.export`,`metadata`:导出的月份 / 范围、行数、谁),**登记中文名**;不改导出内容与计算。

### T37(只做这一句)
4. **页面写明「审计记录永久保存,系统不会自动清理」**:在审计页两侧的页头说明(`AdminPageHeader` 的 `desc`)里写这一句人话。**先核这句话是不是对的**:`grep -rn "auditLog.delete\|auditLog.deleteMany\|DELETE FROM \"AuditLog\"" src scripts --include='*.ts'`。① `src/` 里若有**正常运行期就会删审计行**的代码(保留期清理任务之类)→ 这句话不成立,**停下来在回报第 ③ 段报**,不许写进页面;② 只有租户整体清除(`scripts/purge-tenants.ts` 这类运维脚本)、测试夹具清理(`scripts/` 与 `e2eCleanup`)等**非运行期路径**→ 句子成立,在回报第 ② 段列出这些例外(PRD 决定 20「库层只追加」已推迟,不做),并在 `docs/flows.md` 审计一节补一句同样的口径(**flows.md 现在 281 KiB,只加一两句,别写长**,超 300 KiB 守卫会红)。

### 明确不做
- 不做:审计详情的新渲染器(T31 已做)· 审批事项标签补全 · 库层只追加 / 改现有 10 处删除 · 玩家 360 抽屉看审计(D-358 已砍)· 平台对租户动作双写(T34 已推迟)· License 入口(T35)。
- 不新增权限、不改 schema、不改 `writeAudit` 写入语义;不重命名任何现有动作键。

## 3. 交付物与取证

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 改流程 / 状态 → `docs/flows.md`(审计一节)· `docs/product-architecture.md` | ✅ 各补一两句(按对象筛 · 导出留痕 · 保存永久口径);**`flows.md` 别写长** | |
| 新增模块 → `docs/modules.md` | ✅ 由 `npm run docs:sync` 重生成 AUTO 块 + 若有手写模块行则补 | 别手写计数 |
| 已实现功能 → `docs/features.gen.py` 的 `ROWS` | ✅ **只改 `features.gen.py`,不要跑 `npm run features`、不要提交 `features.xlsx`**(指挥官合并后统一重生成) | |
| 新增 / 改后台页面 → 后台实机验收 | ✅ 见第 4 节 | |
| schema / 玩家侧口径 / 部署 | ❌ | 无 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(以你开工时的 master 为准)

```
$ sed -n 1,80p src/app/api/admin/rounds/export/route.ts ; sed -n 1,80p src/lib/adminRoundExport.ts   ← 导出先例
$ grep -n "target" src/lib/adminAuditList.ts src/app/api/admin/audit/route.ts                      ← 读侧已有 target,接口没接
$ grep -rn "auditLog.delete" src scripts --include='*.ts' | head                                    ← T37 核「永久」是否成立
$ grep -n "export\|writeAudit" src/app/api/admin/provider-settlement/route.ts | head                ← 成本分摊导出无留痕
```

## 4. 完成判据(T2 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);回报给新旧总数并解释差值(新增测试条数逐个列出)。
- 「导出必须留痕」「导出与列表同一份筛选解析」两条守卫**两个方向都要断**:拿掉留痕 / 换成另一份解析必红 · 正常样例必绿;用真实数据形状喂纯层,不只 grep 源码字符串(纪律 ②ˣ)。

### 行为
1. 按对象筛:只给 `targetType` 不给 `targetId`(或反之)→ 400 明确提示;两个都给 → 只返回该对象的行;**别的租户的同 id 对象不会漏进来**(隔离用例:两个租户各有一行同 `targetType` + `targetId`,各看各的)。
2. 导出:命中全集(不是当前页);超上限 → 人话拒绝、不截断;CSV 公式注入转义有单测(`=SUM(1)`、`+1`、`-1`、`@x`、`\t`、`\r` 开头各一条);金额纯数字;时区表头写明;动作列同时有中文名与英文键;详情列与页面 `renderAuditDetail` 同源(用例:同一行两处渲染文本一致)。
3. 导出成功写 `audit.export` 审计(含筛选与行数,不含内容),动作键已登记中文名;三方成本分摊导出写 `provider.settlement.export`,已登记。
4. T37:页头写了「永久」句,且核对结论写进回报 ②(`grep` 命令原文与输出)。
5. **后台页实机(本档唯一要看浏览器的一处)**:审计页两侧 1350 与 1920 各量一份 —— 新增筛选项后筛选区不折成乱形、列宽 / `scroll.x` 未被破坏、逐行行高不参差、控制台零报错(`next dev` 上看,端口 **3130–3139**);点一次「导出」拿到真文件,用命令行看前几行(表头时区、动作两列、详情人话)。
6. 既有守卫全绿(尤其营销活动「操作日志」页签、审计读侧作用域、`test/adminDesign.test.ts`、T31 的三个守卫),改锚只随形状改、意图不变。

### 证伪(2 份,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)
- **F1** 把导出路由里的 `writeAudit`(留痕)删掉 → 「导出必须留痕」守卫红并点名。
- **F2** 把导出的作用域去掉 `accountScope`(或让导出用另一份筛选解析)→ 隔离 / 同源守卫红并点名。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx;**边写边别每改一点就跑全量**,收尾前跑一次 + 证伪各一次)。本单没有新增 E2E;实机那一步自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`,**收尾只杀你自己起的进程**(记 PID 或按自己端口 `lsof -ti tcp:<端口>`),**禁止 `pkill -f next-server` / `pkill node`**;实机造的夹具用完清掉并回查残留。
- `npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)—— 用「退回基线复跑、错误清单 diff」证明既有。

## 5. 文件触碰面

- 写:`src/app/api/admin/audit/route.ts` · 新 `src/app/api/admin/audit/export/route.ts` · 导出纯层(新,如 `src/lib/adminAuditExport.ts`,可参照 `adminRoundExport.ts`)· `src/lib/adminAuditList.ts`(仅「导出全集」入参与对象类型 distinct,如需要)· `src/app/admin/audit/AuditTable.tsx` · `src/app/platform/audit/page.tsx`(仅页头说明与共用筛选,如需要)· `src/app/api/admin/provider-settlement/route.ts`(仅导出留痕)· `src/lib/auditActionLabels.ts`(仅登记两个新动作键)· 相关测试 · 第 3 节文档 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t33/`
- **不碰**:`prisma/` · `src/lib/audit.ts` 写入语义 · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/` · 审批 / 提现 / 风控 / 操作员安全相关业务文件。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 至少一处 ≠ 每一处 / 走到那一行 / 证伪红了也要看为什么)· `multi-tenant-isolation.md`(审计读侧作用域是隔离面)· `admin-design.md`(后台页:列宽档位、`scroll.x`、工具栏主操作位置、点不动的按钮说得出原因)。
- 金额只走 `money.ts`,不引入浮点;后台文案不写 markdown 记号;业务拒绝抛 `DomainError` 子类。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`,不加 `head`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有范围 / 口径 / 与既有冲突 / 真金类问题(尤其 T37「永久」是否成立、导出上限取多少):选择题 + 你的推荐,不自己猜。这是 B 档小任务,按上面要求做完即可,不要扩大范围。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T2 档):合并验证目录三件套 + 复证 1 份证伪(F1)+ 读 T37 的核对输出。合并后 `docs:sync` + 重生成功能清单 xlsx。
