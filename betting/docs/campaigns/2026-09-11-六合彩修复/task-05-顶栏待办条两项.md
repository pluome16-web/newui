# T05 · 顶栏待办条:六合彩待录号 / 待审核 · 当前无在售期(盘点 #3 · Q-3)

> 战役「六合彩修复」第 5 单(B 档 · 后台一层 + 读侧,不碰资金)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-11-六合彩修复/plan.md`。落实的裁决:**D-153**(与首页同源、同一个数)· **D-168**(「无在售期」只给建期权限、点进期次管理)· D-165(权限判定走 `canSeeMenu` 那一套)。
> **从 master 起分支**(含 T14 拆页的合并,即 `e2cc2646` 或更新),在自己的 worktree 里干活。

## 1. 背景

封盘之后系统不会再自己动:录号是纯人工动作,没人录就一直停着、玩家的钱一直冻着。本机生产库里就有一期封盘 28 天没人录。
今天这件事**只有租户后台首页的「待你处理」里有一项**「六合彩待处理」(`tenantDashboard.ts:209`),离开首页就看不到;平台服务状况页有一条降级,但平台运营进不了租户的开奖页。
另外「当前一期在售的都没有」(运营忘了建下一期 = 彩票实际停售)今天任何地方都没有信号。

本单把这两件事放到**后台顶栏的常驻待办条**上(`AdminShell.tsx` 的 `TODOS`),并且**与首页那一项共用同一个读函数** —— 两处数字对不上,比少一处提示更糟。

## 2. 范围 + 明确不做

### A · 抽一份共用读函数(新文件,如 `src/lib/lotteryTodo.ts`)
- 产出两件事:① 待录号 / 待审核的期数(状态 `CLOSED` + `ENTERED`,**全部,不只超时的**)+ 最久那期的期号 / 状态 / 封盘时间;② 「当前有没有在售期」。
- **「无在售期」的口径**:彩种已启用,且这个租户这个彩种**既没有 `OPEN` 也没有 `SCHEDULED`** 的期次 —— 与调度器判「下一期顶不上来」看的是同一个集合(`lottery.ts:993` 的 `status: { in: ['OPEN','SCHEDULED'] }`,**只读参照,本单不改 `lottery.ts`**)。有草稿(`DRAFT`)时文案带上草稿数(「N 期草稿待确认赔率」),因为草稿不开卖。
- 租户作用域必须带 `tenantId`(`.claude/rules/multi-tenant-isolation.md`)。
- **首页那一项改为调它**(`tenantDashboard.ts:170-173` 现在自己查 `lotteryDraw`),数字与顶栏永远一致(D-153)。

### B · 轻量读口(新路由,如 `src/app/api/admin/lottery/pending-count/route.ts`)
- 照现成样板 `src/app/api/admin/withdrawals/pending-count/route.ts` 写:`adminScope(<权限>, { tenantOnly: true })` → 调 A 那个函数 → `jsonOk({...})`;**取不到 / 无权限一律返回 0 值,不让任何页面 500**(样板注释原话)。
- 权限键:两项各自需要的权限不同(见 C),**一个读口返回两项的数**、由前端按权限决定显不显示即可;若你选拆成两个读口,写理由。
- **不许在这里另写口径**(admin-design「顶栏待办条只取数、不算口径」)。

### C · 顶栏待办条两项(`src/app/admin/AdminShell.tsx`)
照现有三项的形状(`:243-247` 的 `TODOS`,每项 `key/label/icon/count/path/show`)加两项:

| 项 | 文案 | 谁看得到 | 点进哪 |
|---|---|---|---|
| 待录号 / 待审核 | 「六合彩待录号 / 待审核 N 期」 | `lottery.manage` / `lottery.enter` / `lottery.review` **任一**(用 T14 建好的那套判定,`permissions.ts:132` 的 `canSeeMenu` 或它同源的 helper —— **不许自己再写一遍「perm 或 anyPerms」**) | 开奖管理 `/admin/lottery` |
| 当前无在售期 | 「六合彩当前无在售期」(有草稿时带「N 期草稿待确认赔率」) | **只给 `lottery.manage`**(D-168:建期在期次管理,别人点进去会被弹回) | 期次管理 `/admin/lottery-draws` |

- 「无在售期」是「有 / 没有」,不是件数:用 1 / 0 表达(为 0 不渲染,与现有项一致)。
- 侧栏角标(`BADGES`,`:234`)要不要同步加由你判断并写理由 —— 加的话必须与顶栏读同一份 state(现有三项就是这么做的)。
- ⚠️ admin-design 明写:**待办条那一行不许写 `overflow`**(角标比行高多几像素,纵向 `auto` 会常驻一根竖滚动条,看着像分隔线)。

### D · 首页也出「无在售期」
首页「待你处理」同步加这一项(D-153),与顶栏同一个读函数。**首页现在不按权限过滤**(`tenantDashboard.ts` 零 `hasPermission`),照现状不动,不要在本单引入权限过滤。

### 明确不做
- 不改 `src/lib/lottery.ts`(T01 正在改它的另一处);不改降级登记表 `cronDegraded.ts`(T04 / T06 的事);
- 不做「超时 2 小时」那一档(它留在平台侧的降级信号里,D-153);
- 不碰期次管理 / 开奖管理两页本身(T09);不写 `docs/CHANGELOG.md`(D-169:指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/lotteryTodo.ts`(新,共用读函数)+ 单测 |
| 2 | `src/lib/tenantDashboard.ts` 改为调它(首页两项) |
| 3 | 新读口路由 |
| 4 | `src/app/admin/AdminShell.tsx` 两项 |
| 5 | 守卫(见 §4)|
| 6 | 证伪留档 `docs/campaigns/2026-09-11-六合彩修复/verify/task-05/*.log` ≥4 份,末行 `EXIT=1`(**不 `git add -f`**;进 git 的是同目录 `证伪摘要.md`:命令、退出码、报错点名的那一项、sha256 —— `docs/review-protocol.md` §10) |
| 7 | 实机记录 `verify/task-05/实机记录.md`(见 §4 L) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema |
| 新增 / 改业务流程或账本副作用 | ❌ | 只加信号,流程不变 |
| 新增模块 / 新文件落点 | ✅ | `docs/modules.md`(AUTO 块,`npm run docs:sync`)+ 六合彩那节的「服务」行 |
| 新增功能 / 阶段推进 | ✅ | `docs/product-architecture.md`:顶栏待办条那一段补这两项 |
| 已实现功能 → 功能清单 | ✅(条件) | `docs/features.gen.py` 的 `ROWS` 若按「后台待办」列了条目就加一行并跑 `npm run features`;没列就不动,回报写明查过 |
| 「加功能要动哪几层」 | ❌ | 约定没变 |
| 新增 / 改后台页面 | ✅ | 实机(§4 L) |
| 玩家侧口径 → 知识库 | ❌ | 玩家看不到 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| CHANGELOG | ❌(不归你) | D-169 |

### 取证(master 含 T14 合并,2026-09-12,指挥官逐条核过)

```
① 首页那一项(本单要把它改成调共用函数)
$ grep -n "六合彩待处理" src/lib/tenantDashboard.ts
209:      key: 'lottery', label: '六合彩待处理', href: '/admin/lottery', tone: 'hot',
$ sed -n 170,173p src/lib/tenantDashboard.ts
    prisma.lotteryDraw.findMany({
      where: { tenantId: t, status: { in: ['CLOSED', 'ENTERED'] } },
      select: { issue: true, status: true, closeAt: true }, orderBy: { closeAt: 'asc' },
    }),
$ grep -c "hasPermission" src/lib/tenantDashboard.ts
0        ← 首页不按权限过滤(D-168 照现状)

② 顶栏待办条现有三项与角标
$ sed -n 234,247p src/app/admin/AdminShell.tsx
  const BADGES: Record<string, number> = {
    '/approvals': pendingApprovals,
    '/provider-settlement': settlementTodo,
    '/withdrawals': pendingWithdrawals,
  };
  … 顶栏常驻待办条(2026-09-06)… 只列这个人**有权限看**的项:
  const TODOS: Array<{ key: string; label: string; icon: React.ReactNode; count: number; path: string; show: boolean }> = [
    { key: 'withdrawals', label: '提现待审核', icon: <BankOutlined />, count: pendingWithdrawals, path: `${prefix}/withdrawals`, show: canViewWithdrawals },
    { key: 'approvals', label: '待我审批', icon: <AuditOutlined />, count: pendingApprovals, path: `${prefix}/approvals`, show: canApprove },
    { key: 'settlement', label: '游戏方结算', icon: <AccountBookOutlined />, count: settlementTodo, path: `${prefix}/provider-settlement`, show: canSettle },
  ];
$ grep -n "canViewWithdrawals\|pending-count" src/app/admin/AdminShell.tsx | head -4
201:  const canViewWithdrawals = !isPlatform && permissions.includes('withdrawals.view');
207:        const r = await fetch('/api/admin/withdrawals/pending-count');

③ 权限判定(T14 建好的,别再写一遍)
$ grep -n "anyPerms\|export function canSeeMenu\|export function menuPerms" src/lib/permissions.ts
119:  anyPerms?: string[];
128:  return [m.perm, ...(m.anyPerms ?? [])];
132:export function canSeeMenu(m: MenuDef, permissions: readonly string[]): boolean {
$ sed -n 280,281p src/lib/permissions.ts
  { path: '/admin/lottery-draws', label: '期次管理', perm: 'lottery.manage', group: 'lottery' },
  { path: '/admin/lottery', label: '开奖管理', perm: 'lottery.manage', anyPerms: ['lottery.enter', 'lottery.review'], group: 'lottery' },

④ 轻量读口样板(照它写)
$ sed -n 1,18p src/app/api/admin/withdrawals/pending-count/route.ts
import { adminScope } from '@/lib/adminScope';
import { listAdminWithdrawals } from '@/lib/adminWithdrawalList';
import { jsonOk } from '@/lib/api';
// 顶栏待办条 / 侧栏角标专用的轻量读口(2026-09-06)。
// **口径 = 提现审核页默认筛选的总数**:直接调列表页那个读侧函数、只取 1 行看 total,
// 不在这里另写 where —— 角标数字与列表条数对不上,比没有角标更糟。
export async function GET() {
  try {
    const { tenantFilter } = await adminScope('withdrawals.view', { tenantOnly: true });
    const r = await listAdminWithdrawals({ tenantFilter, status: 'PENDING', page: '1', pageSize: '1' });
    return jsonOk({ count: r.total });
  } catch {
    // 角标不该让任何页面 500 —— 无权限 / 平台侧访问 / 取不到,都当 0。
    return jsonOk({ count: 0 });
  }
}

⑤ 「无在售期」的口径来源(只读参照)
$ sed -n 992,994p src/lib/lottery.ts
  const lanes = await prisma.lotteryDraw.groupBy({
    by: ['tenantId', 'lotteryCode'], where: { status: { in: ['OPEN', 'SCHEDULED'] } },
  });
```

## 4. 完成判据

### 行为
- [ ] 造一期 `CLOSED` + 一期 `ENTERED` → 顶栏「待录号 / 待审核 2 期」,首页那一项也是 **2**(同一个数)。
- [ ] 把这两期都结算 / 作废掉 → 两处都不显示这一项。
- [ ] 彩种已启用、没有 `OPEN` 也没有 `SCHEDULED` → 顶栏与首页都出「当前无在售期」;有 `DRAFT` 时文案带草稿数;有 `OPEN` 或 `SCHEDULED` 时不出。
- [ ] 彩种未启用 → 两项都不出。
- [ ] 权限:只有 `lottery.enter`(或只有 `lottery.review`)的运营,顶栏**只看到**第一项;只有 `lottery.manage` 的看到两项;三个权限都没有的一项都看不到。
- [ ] 点击落点:第一项 → `/admin/lottery`;第二项 → `/admin/lottery-draws`。
- [ ] 隔离:读口只数本租户;平台侧访问返回 0 值、不报错。

### 守卫与证伪(**两个方向都要断**,报错点名被拆项,≥4 份)
- [ ] **逐项各一条**(纪律 ②⁷,不许合并成「至少有一项」):每项的 state → 读口 → `TODOS` 一行三处齐;
- [ ] 首页与顶栏**同源**:两处都调同一个函数(拆掉任一处的调用 → 红);
- [ ] 「无在售期」的状态集合 = `['OPEN','SCHEDULED']`(改成只看 `OPEN` → 红);
- [ ] 权限:第二项的显示条件必须是 `lottery.manage`(改成三选一 → 红);第一项必须是三选一(改成只认 `lottery.manage` → 红);
- [ ] 证伪在独立 worktree 做,`cp` 备份、恢复命令里不许出现 `git`、恢复后 `cmp`。

### 收尾(判绿只认退出码;**在提交之后的 worktree 上跑**)
- [ ] `npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减;`npm run docs:check` → `EXIT=0`。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
按 `docs/operations.md`「后台页面的实机验收」起 `betting_test` 实例(`next dev`),自建租户与三种单权限算子,`实机记录.md` 写:
- 三种权限各登录一次:顶栏看到哪几项、点进去落在哪一页(DOM 证据或截图);
- 1350 与 1920 两种宽度下**待办条那一行有没有竖滚动条**(admin-design 明写不许写 `overflow`)、有没有把顶栏撑高、有没有横滚;
- 期次管理与开奖管理两页的表格**实测列宽、`scroll.x`、行高**与 T14 实机记录里的基线一致(本单不改表格,这一条是证明没被撞坏);
- 控制台零报错;
- 实例是你这个分支起的:端口、`NEXT_DIST_DIR`、起实例时的提交哈希(纪律 ①′)。
- 夹具跑完删掉(挂在「跑完」上,不是「跑绿」上),回查残留为 0。**本机 `betting` 库 `test1` 的 2026-090 期不许碰。**

## 5. 文件触碰面

```
src/lib/lotteryTodo.ts                         (新)
src/lib/tenantDashboard.ts                     (首页两项改调共用函数)
src/app/api/admin/lottery/pending-count/route.ts  (新;或你定的等价新路由)
src/app/admin/AdminShell.tsx                   (TODOS 两项 + state + 读口)
test/(新守卫)
docs/modules.md · docs/product-architecture.md · docs/features.gen.py + docs/features.xlsx(条件)
docs/campaigns/2026-09-11-六合彩修复/verify/task-05/   (新)
```
**只读参照**:`src/lib/lottery.ts`(取「无在售期」的状态集合)。**不碰** `src/lib/lottery.ts`(T01 在改)、`src/lib/cronDegraded.ts`(T04 / T06)、期次管理 / 开奖管理两页(T09)、`prisma/`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报。
  **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段退回收口单(D-169)。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里。
- 不合并、不推远端、不动 master;不在共享 `.next` 上 `build`,不跑 `prisma generate` / `db push`。
- 造数据与实机只连 `betting_test`。
- 后台页动手前读 `.claude/rules/admin-design.md`「顶栏待办条只取数、不算口径」那一节(含「不许写 overflow」与「只列有权限看的项」两条)。
- 编辑 `src/lib/` 前读 `src/lib/CLAUDE.md`:查询必须带租户作用域。
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。

### 提交
```
T05 顶栏待办条:六合彩待录号 / 待审核 · 当前无在售期(与首页同源;盘点 #3 · Q-3,D-153 / D-168)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:独立 worktree 检出你的提交跑 typecheck / 单测 / docs:check;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上;**实机记录里必须有三种权限的顶栏证据与待办条那一行的竖滚 / 行高 / 两页表格基线**。
- 收口前 PO 实机走 plan §4 第 3 条。
- **回报固定五段**:① 做了什么(文件级;读口拆一个还是两个、为什么)② 物证(`EXIT=`;证伪摘要;实机记录)③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(B)与理由。
