# T33(含 T37)验证目录 · 审计按对象筛 · 导出(导出留痕)· 三方成本分摊导出补留痕 · 页头写明永久保存

> 原始日志是同目录下的 `.log`(已被忽略、只在本 worktree 里),这里只放摘要。T2 档:三绿 + 一份实机 + 2 份证伪。

## 基线与终点

- 基线(开工时 `3d855370` 上跑 `npm test`):`baseline.log` — `# tests 7634` / `# fail 0` / `EXIT=0`。
- 终点(`final-test-2.log`,在提交之后的 worktree 上):`# tests 7670` / `# pass 7669` / `# fail 1`。差值 +36 = 新增 `test/adminAuditExport.test.ts` 的 36 条(筛选解析 4 · CSV 转义 2 · CSV 内容 7 · 上限文案 1 · 读侧隔离 / 全集 / 上限 / 窗口 / 类型下拉(含替身自证)7 · 留痕接线与判定函数自证 5 · 同源与作用域接线 5 · 页面与客户端叶子 5)。
- **唯一的红是「功能清单 xlsx 与它的源 ROWS 一致」(`docsTooling`)—— 按任务单设计如此**:本单改了 `docs/features.gen.py` 的 `ROWS`,但任务单要求不跑 `npm run features`、不提交 `features.xlsx`(合并后由指挥官统一重生成)。证明「只有这一条」:备份 xlsx → 跑 `npm run features` → `docstooling-with-regenerated-xlsx.log`(`# tests 3` / `# fail 0`)→ 用备份 `cp` 回去并 `cmp` 一致(`git status` 里 xlsx 无改动)。
- `npm run typecheck`:`final-typecheck.log` 末行 `EXIT=0`。`npm run docs:check`:`final-docs-check.log` 末行 `EXIT=0`。

## 第一次全量红过 4 条,3 条是我这单造成的、已修(`final-test.log` 是那一轮)

| 红的守卫 | 原因 | 处理 |
|---|---|---|
| 打包面 `clientBundleSafety` | 审计页(客户端)引了 `adminAuditExport`,它为复用游戏注单的 CSV 转义引了 `adminRoundExport`,类型引用被追到带 `server-only` 的取数层 | 筛选解析(含「只填一个」判定)拆进无依赖的叶子 `adminAuditFilterSpec.ts`,客户端只引它;导出模块只留 CSV 与上限;补一条守卫钉「客户端只引叶子、叶子只依赖 `domainError`」 |
| `docFacts` 数量主张 | 新增导出接口后 `src/app/api` 下 route.ts 总数 213 → 214;`product-architecture.md` 与全景页 `overview-2026-09-10.html` 各有一处手写的「31/213」 | 两处改 `31/214` |
| `scaleGuard` A1 | 新增「对象类型」下拉的 `distinct` 取值与动作下拉同形同上限(`take: 200`),同文件命中 2 处、一条登记只许罩一处 | 按守卫自己的机制:两条登记各带 `near`(distinct 的列)各罩一处,新的一条写明理由(类型是写审计调用点里的固定字符串,十几种,不随数据量长)。**这是登记新增的、有理由的上限,不是放宽判定** |

## T37 核对「审计记录永久保存,系统不会自动清理」是否成立(`t37-grep.log`)

命令(任务单原文,外加三处收口检查):

```
$ grep -rnE "auditLog.delete|auditLog.deleteMany|DELETE FROM \"AuditLog\"" src --include=*.ts
(无输出)  exit=1
```

- **`src/`(运行期代码):零命中。** 定时任务里唯一的 `DELETE FROM` 是 `detail-archive`(`scheduler.ts`),只删 `GameRound` / `LotteryBet` / `MiniGameRound` 三张注单类明细表,不碰审计表;`src/` 里没有 `TRUNCATE`,也没有 raw SQL 删审计表。
- `AuditLog` 模型里没有 `@relation`(无外键、无级联):删租户不会连带删审计。
- **`scripts/` 里的命中(全是非运行期路径)**:`scripts/purge-tenants.ts`(运维脚本,整租户清除时按租户删审计);其余 22 个都是 `scripts/e2e-*.ts` 的测试夹具收尾(只在 `betting_test` 上清自己造的夹具租户 / 标记行)。
- 结论:**句子成立**,已写进审计页两侧共用页头说明:「记录永久保存,系统不会自动清理」。`docs/flows.md` 审计一节已补同样口径(含上面的例外)。库层「只追加」约束(PRD 决定 20)按任务单已推迟、没做。

## 证伪(各留档,末行 `EXIT=1`;恢复只用改前 `cp` 的字节级备份,恢复命令里无 git,恢复后 `cmp` 一致)

跑了两轮:`run1` 是重构前,`run2` 是终点代码(拆叶子之后)。脚本 `t33-falsify.sh`(未提交,只在 worktree 里)。

| 文件 | 拆掉了什么 | 红在哪一条(错误文案点名了被拆的那一项) |
|---|---|---|
| `falsify-F1-run1.log` / `falsify-F1-run2.log` | 导出路由里整段 `writeAudit({ … })` 删掉(导出不留痕) | 「⑥ 导出必须留痕」——`没有 writeAudit({ action: 'audit.export' }) —— 导出没有留痕`;同时「留痕内容」一条因锚点丢失也红 |
| `falsify-F2-run1.log` / `falsify-F2-run2.log` | 导出路由调读侧时去掉 `accountScope`(`exportAdminAudit({ ...filters } as never)`) | 「⑦ 导出接口:作用域 accountScope」——`exportAdminAudit 的入参里没有 accountScope` |

守卫的判定函数本身也在测试里各配了「合成坏样例必红 + 正常样例必绿」两个方向(`⑥` / `⑦` 的两条自证),避免只对真源码绿。

## 实机(`next dev`,端口 3130,连 `betting_test`,程序化会话;两个夹具租户 A / B + 三名夹具操作员,租户 A 34 行审计、租户 B 与平台各有一行与 A 同 `user` + `u-shared`)

- **接口**:只给 `targetType` → 400「按对象筛选时,对象类型与对象 ID 要一起填 —— 现在只填了对象类型,请补上对象 ID。」;只给 `targetId` → 400(另一句);两个都给 → 只返回该对象的 4 行(操作者全是 A)。**隔离**:同一组 `user` + `u-shared`,租户 A 导出 4 行、租户 B 导出 1 行(B 自己的)、平台导出 1 行(平台自己的),互不串(`export-full.csv` / `export-tenantB.csv` / `export-platform.csv`)。
- **导出文件**(`curl` 拿原始字节):开头 `ef bb bf`(BOM);表头 `时间(UTC+8),操作者,动作,动作键,对象类型,对象ID,详情,来源IP`;动作列「人工调整余额」+ 动作键列 `user.adjust`;详情「金额:+$50.00;原因:补偿;操作编号:op-0」(5000 分渲染成 $50.00);公式注入样例(原因 `=HYPERLINK(...)` 在详情里不在行首、整格加引号;操作者 `+cmd0` → `'+cmd0`、对象 ID `-0` → `'-0`);`Content-Disposition: attachment; filename="audit-2026-09-20.csv"`;`Cache-Control: no-store`。
- **导出本身留痕**:导出后审计里出现 `audit.export`(操作者 = 导出者,`metadata = { rows, total, window{from,to}, filters{action,actor,targetType,targetId} }`,不含内容,来源 IP 落了 `::1`),页面上显示「导出审计日志」。三方成本分摊(平台会话,`?alloc=2026-09&export=1`)导出后出现 `provider.settlement.export`(`{ provider: cryptogame, period, rows, tenantRows, gapDayRows }`);测试库里该月没有租户数据所以只有舍入差一行,导出内容与计算未改。
- **页面点一遍**:对象类型下拉列出窗口内真出现过的类型(tenant / user / withdrawal);只选类型点「查询」→ 顶部 toast 说人话、列表不变;补上对象 ID → 列表只剩 4 行;点「导出 CSV」→ 拿到 667 字节、只含这 4 行、文件名 `audit-2026-09-20.csv`、toast「已导出当前筛选下的全部记录(这次导出已记入审计日志)」;把导出请求改成只带类型模拟失败 → toast 读出接口给的原因;按钮点击期间 loading。
- **1350 宽**(租户侧与平台侧各量):列宽 操作 240 · 操作者 180 · 对象 360 · 详情 360 · 来源 IP 150 · 时间 170,和 = 1460 = `scroll.x`,比容器 1052 宽 → 横向滚动;行高全部 67;文档无横向溢出(`scrollWidth` = `clientWidth` = 1350)。筛选区 88 高,5 个条件折成两行(前 4 个 + 「对象 ID」与查询 / 重置按钮同一行),没有乱形。
- **1920 宽**:表格拉伸到 1622(与该宽度下别的列表页同宽),各列 267 / 200 / 400 / 400 / 167 / 189,无横向滚动;租户侧 37 行行高全部 67;平台侧 50 行行高全部 65(平台页行内边距不同,同页恒定,T31 已记)。
- **控制台**:干净标签页刷新后只有 1 条 `Prop className did not match`(`ant-col-6` vs `ant-col-8`,来自 ProComponents `QueryFilter` 首渲染取 `document.body.clientWidth` 的已知问题,`admin-design.md` 外壳一节已交底「只在 <1350px 才错到不同栅格档、未修」),与本单无关。服务端日志无 error。
- **收尾**:夹具 `down` 后回查 `residue {"tenants":0,"operators":0,"sessions":0,"auditByTenant":0,"auditByActor":0}`(`fixture-cleanup.log`);dev 进程用记下的 PID 杀掉,`lsof -ti tcp:3130 -sTCP:LISTEN` 无输出;`.next` 已删;`git status` 里 `tsconfig.json` 无改动。
