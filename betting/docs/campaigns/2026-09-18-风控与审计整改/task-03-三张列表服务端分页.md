# T03 · 风控告警、审批工作台、六合彩注单三张列表改服务端分页:量上来之后这三页仍打得开

> 战役「风控与审计整改」批 0(止血)。派单模式:自动。档位 **B**(跨服务读侧 + 后台页两层,不碰资金)。
> 依据:盘点 `docs/inventory/audit-2026-09-18-风控与审计.md` #8 · #24③;`docs/campaigns/2026-09-18-风控与审计整改/plan.md` §2 T03。**本单是本战役第一个可见任务,合入后 PO 五分钟实机**(协议 §8.6)。

## 1. 背景

09-15 提交 `0c92632f` 为修「列表截断到 200 条」,把三处列表的上限整个删掉,并同时从 `test/scaleGuard.test.ts` 删了那三条登记。现在风控告警页点「已处理」或「全部」会一次拉下整张表(本机已处理 24,171 条),审批工作台的「我提交的」「历史」、六合彩注单页不带筛选时同理 —— 10 万日活下这几页会打不开。`scaleGuard` 只判「写死了一个数字的截断」,判不出「干脆没有上限」,所以删掉上限反而让它变绿(盘点归因 R-03:守卫形状过期)。

本单把三处改成**服务端分页**(先例:提现审核 / 充值 / 交易 / 注单页的 `serverPagination`),并给 `scaleGuard` 加一种判法:登记过的列表读侧**必须分页**,删掉分页就红。顺带把审批页页头那句「支持四类动作」改成实际的六类(#24③)。

## 2. 范围 + 明确不做

### 做

1. **风控告警列表**:`listRiskFlags` 按页取(页码 + 每页条数,排序不变:严重度降序、创建时间降序),返回当前页 + 总数;**把「待处理总数」抽成一个单独导出的读侧函数**(名字你定,如 `countOpenRiskFlags(tenantFilter)`),`listRiskFlags` 与页面角标都调它 —— **下一张单 T04(顶栏「风控待处理」)要调同一个函数**,计数只许有一份。
2. **审批工作台**:`listApprovals` 的三个页签都按页取(「待我审批」按创建时间升序、另两个降序,不变);总数一并返回。`sweepStale` 不动。
3. **六合彩注单**:`/api/admin/lottery/bets` 的注单查询按页取,总数一并返回;按页取完之后再查那一页涉及的用户与期次(那两处 `id: { in: … }` 天然随页收窄)。**已有消费方** `scripts/e2e-lottery-draw-list.ts:121` 读 `items`,保持 `items` 字段名不变、按期号筛时仍能拿到该期的注单。
4. **三个页面**:改用服务端分页(照 `src/components/admin/serverPage.tsx` 的 `useServerPage` / `serverPagination` / `applyPageParams`,先例 `src/app/admin/withdrawals/WithdrawalsManager.tsx:628`);切换状态 / 页签 / 筛选条件时回到第 1 页;表头计数显示**全量总数**,不是本页条数。
5. **`scaleGuard` 新判法**:在 `test/scaleGuard.test.ts` 加一张「必须分页的列表读侧」登记表(文件 + 函数 / 路由),三条起步;守卫断言每一条对应的查询**带可变的条数上限**(`take: <变量>`)**且**带翻页参数(`skip` 或 `cursor`),缺一即红并点名那一条;登记表里每条指向的文件与函数必须真实存在(改名后不会静默失效)。
6. **审批页页头说明**:「支持哪几类」按 `src/lib/approvalSpec.ts` 的 6 类动作写全(最好直接从注册表渲染,避免再漂;做不到就写死并加一条守卫比对条数,你定)。

### 明确不做

- 风控告警页的「处理」弹窗、列宽、详情格 —— T05 与批 2。本单只动列表取数与分页控件;**列宽不许顺手改**(T05 在同一文件上改,你改了会撞)。
- 顶栏待办 —— T04。本单只负责把计数函数抽出来。
- `scaleGuard` 里既有的「写死截断」登记与判法不动;不做「全仓每个 findMany 都要有上限」那种扫法(面太宽,会红在大量正确的有界查询上)。
- 审批的语义(过期、人数、批内容)—— 批 1。

## 3. 交付物与取证

- `src/lib/adminRiskList.ts`(分页 + 抽出计数函数)· `src/app/admin/risk/page.tsx`(首屏直出改按第 1 页)· `src/app/api/admin/risk/route.ts`(**只动 GET 的查询参数**;POST 处置不动,T05 要改它)
- `src/lib/approvals.ts`(`listApprovals`)· `src/app/api/admin/approvals/route.ts`(GET 透传分页参数)
- `src/app/api/admin/lottery/bets/route.ts`
- `src/app/admin/risk/RiskClient.tsx` · `src/app/admin/approvals/ApprovalsClient.tsx` · `src/app/admin/lottery-bets/LotteryBetsClient.tsx`(分页控件与取数)
- `test/scaleGuard.test.ts`(新判法)· 各读侧的单测或 E2E(分页口径:第 N 页、总数、筛选后总数)
- 实机记录与证伪留档:`docs/campaigns/2026-09-18-风控与审计整改/verify/t03/`(写在你自己 worktree 里,不许写进任何 scratchpad,L-144)

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 schema,不新增模型;分页若要索引,**停下来报**,不许自己加 |
| 业务流程 → `docs/flows.md` | ❌ | 读侧分页不改流程 |
| 新模块 → `docs/modules.md` | ❌ | 不新增文件(除非你把分页口径抽成纯模块,那就跑 `npm run docs:sync`) |
| 功能状态 → `docs/product-architecture.md` | ❌ | 不碰(六合彩吞吐 T10 在改);状态没变 |
| 后台页面 → `docs/operations.md`「后台页面的实机验收」 | ✅ 照做 | 三页都要实机,见第 4 节 |
| 功能清单 / 玩家可见口径 / handover | ❌ | 无新功能、玩家不可见、无运维动作 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `d699005c`,2026-09-18,指挥官逐条核过)

```
$ sed -n 20,26p src/lib/adminRiskList.ts
  const flags = await prisma.riskFlag.findMany({
    where: { ...tenantFilter, ...(status !== 'ALL' ? { status: status as never } : {}) },
    orderBy: [{ severity: 'desc' }, { createdAt: 'desc' }],   ← 无 take / skip
  const openCount = await prisma.riskFlag.count({ where: { ...tenantFilter, status: 'OPEN' } });
$ grep -rn "listRiskFlags" src
src/app/admin/risk/page.tsx:11 · src/app/api/admin/risk/route.ts:15      ← 两个调用方
$ sed -n 417,420p src/lib/approvals.ts
  const rows = await prisma.approvalRequest.findMany({ where, orderBy: ... });   ← 无 take / skip
$ grep -rn "listApprovals(" src
src/app/api/admin/approvals/route.ts:27
$ sed -n 47,54p src/app/api/admin/lottery/bets/route.ts
    const bets = await prisma.lotteryBet.findMany({ where: {...}, orderBy: { createdAt: 'desc' } });   ← 无 take / skip
$ grep -rn "api/admin/lottery/bets\|api/admin/approvals?\|/api/admin/risk?" src scripts | grep -v "^src/app/api"
src/app/admin/lottery-bets/LotteryBetsClient.tsx:96 · src/app/admin/approvals/ApprovalsClient.tsx:208 · src/app/admin/risk/RiskClient.tsx:92 · scripts/e2e-lottery-draw-list.ts:121
$ grep -n "pagination" src/app/admin/risk/RiskClient.tsx src/app/admin/approvals/ApprovalsClient.tsx
RiskClient.tsx:274: pagination={{ pageSize: 20, showSizeChanger: false }}                      ← 前端分页
ApprovalsClient.tsx:243: pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
$ git show --stat 0c92632f      ← 删上限的那次:lottery/bets/route.ts · adminRiskList.ts · approvals.ts · test/roundNoLookup.test.ts · test/scaleGuard.test.ts
$ grep -n "export function" src/components/admin/serverPage.tsx
29: applyPageParams · 50: serverPagination · 63: useServerPage
$ grep -n "key:" src/lib/approvalSpec.ts   ← 6 类:withdrawal.approve · user.adjust · deposit.manualCredit · promo.activate · notification.broadcast · user.passwordReset
```

## 4. 完成判据

### 先证明测量工具是对的
- 新的 `scaleGuard` 判法**两个方向都要断**:把三条里任一条的分页拿掉必红并点名 · 构造一段「有 take 常数但没有 skip / cursor」的源码字符串必红(用构造的 fixture,不拿真实文件当唯一样本)。
- 前置断言:登记表 ≥ 3 条,且每条都在源码里找到了对应查询(扫到 0 要红,写下限不写等号)。
- 回报给出新旧 `# tests` 总数并解释差值。

### 行为
1. 三张列表各自:第 1 页 20 条、第 2 页接着往下、最后一页条数正确;总数等于筛选条件下的全量(**三张表各一条断言**,不许合成一条,纪律 ②⁷)。
2. 风控告警的「待处理总数」只来自新抽出的那一个函数:页面角标与接口返回值都调它(一条断言钉接线,纪律 ②⁗)。
3. 六合彩注单按期号筛选时,`scripts/e2e-lottery-draw-list.ts` 照常通过;每页的用户名、期号都齐(不是只有第 1 页齐)。
4. 所有查询仍带租户作用域(`test/tenantScopeGuard.test.ts` 绿)。

### 实机(后台页,三页都要;在你自己的实例上用 `betting_test` 数据)
- 风控告警(`/admin/risk`)、审批工作台(`/admin/approvals`)、六合彩注单(`/admin/lottery-bets`)三页,**1350 与 1920 两种宽度**各记一份:**各列实测宽度、`scroll.x` 数值、行高是否逐行一致**(admin-design 判据数字),翻页、切状态 / 页签回到第 1 页、表头总数与接口 `total` 一致;控制台零报错(注意生产构建不打印属性类水合告警,在 `next dev` 上看,见 `docs/operations.md`「后台页面的实机验收」末尾勘误表)。截图或 DOM 证据路径写进回报 ②。
- 造数:风控标记造到 > 40 条、审批单 > 40 条、注单 > 40 条才看得出第 3 页;造的数据用完删掉。

### 证伪(每份报错点名被拆的那一项,≥ 3 份,各一份留档,末行 `EXIT=1`)
- 三张列表各拆一次分页(去掉 `skip` / 页码)→ `scaleGuard` 新判法红并点名那一条,对应行为断言也红
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`(纪律 ②⁵)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` 末行 `EXIT=0`;`npm test` 末行 `EXIT=0`;`npm run docs:check` 末行 `EXIT=0`;`scripts/e2e-lottery-draw-list.ts` 在 `betting_test` 上末行 `EXIT=0`。

## 5. 文件触碰面

- 写:`src/lib/adminRiskList.ts` · `src/app/admin/risk/page.tsx` · `src/app/api/admin/risk/route.ts`(仅 GET)· `src/lib/approvals.ts`(仅 `listApprovals`)· `src/app/api/admin/approvals/route.ts`(仅 GET)· `src/app/api/admin/lottery/bets/route.ts` · `src/app/admin/risk/RiskClient.tsx`(仅列表取数与分页)· `src/app/admin/approvals/ApprovalsClient.tsx` · `src/app/admin/lottery-bets/LotteryBetsClient.tsx` · `test/scaleGuard.test.ts` · `test/` 下读侧新测试 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t03/`
- **不碰** `src/lib/risk.ts`(T01)· `src/app/admin/AdminShell.tsx`(T04)· `src/app/admin/withdrawals/`(T05)· `src/app/admin/lottery/LotteryClient.tsx`(六合彩吞吐 T10)· `docs/product-architecture.md` · `docs/roadmap.md` · `docs/CHANGELOG.md` · `prisma/`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 后台页动手前读 `.claude/rules/admin-design.md`:表格用 `AdminTable`、服务端分页页面**保留**每页条数切换器(它在服务端分页下是真能用的)、每列写 width、`scroll.x` = 列宽之和(本单不改列宽,但实机要量)。
- 隔离:`.claude/rules/multi-tenant-isolation.md` —— 分页不许丢掉租户条件;平台身份目前能读风控接口(决定 8 要收成租户专属,那是批 4 T43,**本单不改权限**)。
- **共享库**:`betting_test` 是共用的,造的标记 / 审批单 / 注单用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`)。实机要起实例时用自己的端口,别用 3000;起之前探端口,别把别人的实例当成自己的(纪律 ①′)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 7 条要三页实机证据,第 8 条逐条对本单第 4 节。
- 合入后 **PO 五分钟实机**(本战役第一个可见任务):指挥官给清单(地址 · 看哪三处 · 预期)。
