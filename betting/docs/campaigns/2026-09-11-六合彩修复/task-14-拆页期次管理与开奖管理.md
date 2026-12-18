# T14 · 拆页:「期次管理」与「开奖管理」两个菜单

> 战役「六合彩修复」第 14 单(B 档 · 单层功能,不碰资金)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-11-六合彩修复/plan.md`(PO 2026-09-11 批)。落实的裁决:**D-164**(地址与名字)· **D-165**(菜单可见性)· D-167(本单排第一批)。
> **从 master 起分支**(`ca52716e` 或更新),在自己的 worktree 里干活。

## 1. 背景

后台「开奖管理」(`/admin/lottery`)今天是一页两个 Tab:「期次管理」(建期 / 赔率 / 开盘 / 封盘 / 作废 / 冲正)与「开奖录入 / 审核」。
PO 2026-09-11 定:**拆成两个菜单**,分别叫「期次管理」「开奖管理」;之后「历史开奖导入」(T15)并进开奖管理。
顺带修一个现存缺陷:这一页的**页面**允许三种六合彩权限任一进入,而**菜单**只认 `lottery.manage` ——
只有录号或审核权限的运营,在侧栏里根本看不到自己要干活的那一页(只能手输地址)。

后面还有五张单(T02 / T03 / T08 / T09 / T15)要改这两个页面,所以本单**只搬家、不改任何动作的行为**,让它们在拆好的文件上各改各的。

## 2. 范围 + 明确不做

### A · 地址与页面(D-164)
- **`/admin/lottery` 保留原地址与名字「开奖管理」**,只放「开奖录入 / 审核」那一块(`ReviewTab` 的内容)。
  现在只剩一块内容 → **不留 Tabs 容器**(admin-design 拆页纪律 6);T15 加「历史开奖」时再恢复成两个 Tab。
- **「期次管理」开新地址 `/admin/lottery-draws`**,放 `DrawsTab` 的全部内容(建期 / 本期赔率 / 开盘 / 封盘 / 作废 / 冲正)。
  页面准入 `pageGuard('lottery.manage', { side: 'tenant' })`(与 `lottery-bets` / `lottery-config` 两页同一写法)。
- 两页的 `AdminPageHeader` 标题与说明各写各的(一句人话:这页做什么;另一件事去哪一页)。
  「彩种未启用」那条提醒两页都要有(今天在 `LotteryClient` 顶部,两件事都受它影响)。
- 两页都读 `/api/admin/lottery`(配置 + 期次列表),**不改接口**。

### B · 菜单可见性(D-165)
- 开奖管理:`lottery.manage` / `lottery.enter` / `lottery.review` **任一**可见;期次管理:`lottery.manage`。
- 写法:**给 `MenuDef` 加一个可选的「任一权限」字段,不要把 `perm` 改成数组** —— 至少 8 个测试文件按 `m.perm` 读它
  (取证 ④),改类型会连带一片不相关的测试。`AdminShell.tsx:217` 的过滤改成「`perm` 或任一可选权限命中」。
  `test/adminMenu.test.ts:27`「菜单 perm 必须在权限表里」要同样覆盖新字段里的每个键。
- 侧栏图标:`AdminShell.tsx` 的 `ICONS` 为 `/lottery-draws` 登记一个图标(与 `/lottery` 区分开),`test/adminMenu.test.ts` 两个方向都钉着。
- 菜单顺序:同组条目必须连续(`permissions.ts` 注释),期次管理排在开奖管理前面(先建期后开奖)。

### C · 组件只搬不抄(拆页纪律 2)
- `DrawsTab` → 期次管理页;`ReviewTab` → 开奖管理页。
- `OddsTab` / `SettingsTab` **只有配置页在用**(取证 ②)→ 搬进 `src/app/admin/lottery-config/`;
  `OddsEditor` 期次管理(本期赔率)与配置页(默认模板)**两处共用** → 放一处共享位置(你定,写理由),两边 import 同一份。
- `LotteryReports.tsx`(敞口 / 报表,六合彩注单页在用)若随目录调整搬家,`LotteryBetsClient.tsx:6` 的 import 跟着改;不搬就不动。
- 搬完 `src/app/admin/lottery/LotteryClient.tsx` 若只剩开奖管理的内容,改名还是保留由你定;**任何一个组件不许出现两份**。

### D · 既有守卫改落点,不许删(取证 ③)
- `test/adminDesign.test.ts:383-384`「六合彩拆页后,每一项能力都还有落点」:`DrawsTab` 的落点改成期次管理页、`ReviewTab` 改成开奖管理页、`OddsTab` / `SettingsTab` 若搬家则跟着改 —— **判据仍是「组件被渲染」**。
- `test/adminTable.test.ts:54`(`LotteryClient.tsx` 里的 `<AdminTable reload={reload}`)· `test/adminAntdDeprecations.test.ts:147`(`LotteryClient.tsx` 的弃用 prop 登记,**会自清洁**)· `test/adminMenu.test.ts:87`(两个地址在六合彩组):落点随搬家改,注释写依据「PO 2026-09-11 拆页,D-164」。

### E · 新守卫(本单要装)
- **菜单可见条件 = 页面准入条件**(L-99):对开奖管理与期次管理两页各钉一条 —— 菜单那边能看到的权限集合,与 `page.tsx` 放行的权限集合一致。
  写法你定(读 `permissions.ts` 与两个 `page.tsx`),**两个方向都要断**:菜单比页面窄(今天的缺陷)要红 · 菜单比页面宽(看得到进不去)也要红。
- 逐页各一条,**不许合成「至少有一页对得上」**(纪律 ②⁷)。

### F · 文档
- `docs/product-architecture.md:308` 那一段的页面结构(原写「`/admin/lottery` 4 Tab」,实为 2 个 Tab + 独立配置页)改成拆页后的现状:期次管理 · 开奖管理 · 六合彩注单 · 六合彩配置 四个菜单,各放什么。
- `docs/modules.md` 六合彩那一节(`:93` 的「页面」一行)补新地址。

### 明确不做
- **不改任何动作的行为**:作废 / 冲正 / 录号 / 审核 / 开盘 / 封盘 / 改赔率 的逻辑、文案、确认弹窗一个字不动(T02 / T03 的事);
- 不改接口、不改 `src/lib/lottery.ts`、不改 schema;
- 不改表格列宽与分页(T09);不加「历史开奖」Tab(T15);不加顶栏待办条(T05,排在本单之后,会用你加的「任一权限」字段);
- 不写 `docs/CHANGELOG.md`(D-169:指挥官写)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/app/admin/lottery-draws/`(新:`page.tsx` + 客户端组件) |
| 2 | `src/app/admin/lottery/`(开奖管理只剩录入 / 审核) |
| 3 | `src/app/admin/lottery-config/`(两个 Tab 搬入 + import) |
| 4 | `src/lib/permissions.ts`(新菜单项 + 可选「任一权限」字段)· `src/app/admin/AdminShell.tsx`(过滤 + 图标) |
| 5 | 守卫:E 两条新的 + D 四处落点 |
| 6 | 证伪留档 `docs/campaigns/2026-09-11-六合彩修复/verify/task-14/*.log`,≥4 份,末行 `EXIT=1`(**不 `git add -f`**,`.log` 留本机;进 git 的是同目录 `证伪摘要.md`:每份的命令、退出码、报错点名的那一项、sha256 —— `docs/review-protocol.md` §10) |
| 7 | 实机记录 `verify/task-14/实机记录.md`(见 §4 L) |
| 8 | 文档(见下表) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不改 schema |
| 新增 / 改业务流程或账本副作用 | ❌ | 流程不变,只是页面分家 |
| 新增模块 / 新文件落点 | ✅ | `docs/modules.md` 六合彩一节的「页面」行 |
| 新增功能 / 阶段推进 | ✅ | `docs/product-architecture.md:308` 页面结构改成现状 |
| 已实现功能 → 功能清单 | ✅(条件) | `docs/features.gen.py` 的 `ROWS` 若按页面列了六合彩后台,按两个菜单改并跑 `npm run features`;没按页面列就不动,回报里写明查过 |
| 「加功能要动哪几层」 | ❌ | 约定没变 |
| 新增 / 改后台页面 | ✅ | 按 `docs/operations.md`「后台页面的实机验收(测试实例 + 程序化会话)」跑实机(§4 L) |
| 玩家侧口径 → 知识库 | ❌ | 玩家看不到 |
| 新 npm 脚本 / 运维动作 / env | ❌ | 没有 |
| CHANGELOG | ❌(不归你) | D-169 |

### 取证(master `ca52716e`,2026-09-11,指挥官逐条核过)

```
① 今天的页面结构与准入
$ sed -n 121,124p src/app/admin/lottery/LotteryClient.tsx
      <Tabs
        items={[
          { key: 'draws', label: '期次管理', children: <DrawsTab draws={draws} cfg={cfg} canManage={canManage} reload={load} /> },
          { key: 'review', label: '开奖录入 / 审核', children: <ReviewTab draws={draws} canEnter={canEnter} canReview={canReview} reload={load} /> },
$ cat src/app/admin/lottery/page.tsx   (节选)
// 六合彩后台:三种运营角色(建期/录入/审核)任一即可进入 —— 所以不传单一权限键,
  const op = await pageGuard(undefined, { side: 'tenant' });
  if (!canManage && !canEnter && !canReview) redirect('/admin');
$ sed -n 257,259p src/lib/permissions.ts
  { path: '/admin/lottery', label: '开奖管理', perm: 'lottery.manage', group: 'lottery' },
  { path: '/admin/lottery-bets', label: '六合彩注单', perm: 'lottery.manage', group: 'lottery' },
  { path: '/admin/lottery-config', label: '六合彩配置', perm: 'lottery.manage', group: 'lottery' },
$ sed -n 217p src/app/admin/AdminShell.tsx
  const visible = menuSet.filter((m) => permissions.includes(m.perm));
$ grep -n "pageGuard(" src/app/admin/lottery-config/page.tsx src/app/admin/lottery-bets/page.tsx
src/app/admin/lottery-config/page.tsx:5:  const op = await pageGuard('lottery.manage', { tenantOnly: true });
src/app/admin/lottery-bets/page.tsx:6:  await pageGuard('lottery.manage', { side: 'tenant' });

② 组件与跨目录引用
$ grep -n "^export function\|^function OddsEditor\|<OddsEditor" src/app/admin/lottery/LotteryClient.tsx
87:export function LotteryClient({ canManage, canEnter, canReview }: { canManage: boolean; canEnter: boolean; canReview: boolean }) {
147:export function DrawsTab({ draws, cfg, canManage, reload }: { draws: Draw[]; cfg: Config | null; canManage: boolean; reload: () => void }) {
266:            <OddsEditor                                    (DrawsTab 里的「本期赔率」)
279:export function ReviewTab({ draws, canEnter, canReview, reload }: { draws: Draw[]; canEnter: boolean; canReview: boolean; reload: () => void }) {
368:function OddsEditor({ plays, canEdit, onSave, saveLabel = '保存赔率', onPublish, publishLabel, zodiacNumbers, wuxing }: {
437:export function OddsTab({ cfg, canManage, reload }: { cfg: Config | null; canManage: boolean; reload: () => void }) {
447:      <OddsEditor plays={cfg.plays} canEdit={canManage} onSave={save} saveLabel="保存默认模板"     (OddsTab)
454:export function SettingsTab({ cfg, canManage, reload }: { cfg: Config | null; canManage: boolean; reload: () => void }) {
$ grep -n "\.\./lottery" src/app/admin/lottery-config/LotteryConfigClient.tsx src/app/admin/lottery-bets/LotteryBetsClient.tsx
src/app/admin/lottery-config/LotteryConfigClient.tsx:5:import { OddsTab, SettingsTab, type Config } from '../lottery/LotteryClient';
src/app/admin/lottery-bets/LotteryBetsClient.tsx:6:import { ExposureTab, ReportsTab } from '../lottery/LotteryReports';

③ 钉着这几个文件的既有守卫
test/adminDesign.test.ts:383   DrawsTab: ['src/app/admin/lottery/LotteryClient.tsx'],
test/adminDesign.test.ts:384   ReviewTab: ['src/app/admin/lottery/LotteryClient.tsx'],
                               (同一条还钉 OddsTab / SettingsTab 在 LotteryConfigClient.tsx、ExposureTab / ReportsTab 在 LotteryBetsClient.tsx)
test/adminTable.test.ts:54     ['src/app/admin/lottery/LotteryClient.tsx', '<AdminTable reload={reload}'],
test/adminAntdDeprecations.test.ts:147   'src/app/admin/lottery/LotteryClient.tsx': 1,
test/adminMenu.test.ts:87      for (const p of ['/admin/lottery', '/admin/lottery-bets']) { … group === 'lottery' }
AdminShell.tsx:83-85           '/lottery': <TrophyOutlined />, '/lottery-bets': …, '/lottery-config': …

④ 按 m.perm 读菜单的测试(改 perm 类型会连带它们)
$ grep -rln "TENANT_MENUS\|PLATFORM_MENUS" test
test/adminMenu.test.ts  test/providerConsole.test.ts  test/analyticsWiring.test.ts  test/wagerVenueSpec.test.ts
test/rebateVenueSpec.test.ts  test/adminSides.test.ts  test/venuePage.test.ts  test/approvalWiring.test.ts  test/pendingRoundVoid.test.ts
test/adminMenu.test.ts:27  assert.ok(ALL_PERMISSION_KEYS.includes(m.perm), …)

⑤ 文档里今天的说法
docs/product-architecture.md:308   ✅ 六合彩管理(`/admin/lottery` 4 Tab:期次管理/开奖录入+审核/默认赔率模板/设置 + 独立页 `/admin/lottery-bets` …
docs/modules.md:93                 - 页面:`src/app/lottery/[code]/`(投注页)、`admin/lottery`(建期/赔率/录号/审核)、`admin/lottery-bets`(注单)

⑥ 指向 /admin/lottery 的站内链接(说的都是录号审核那件事,地址不变即可)
src/lib/tenantDashboard.ts:209   key: 'lottery', label: '六合彩待处理', href: '/admin/lottery',
```

## 4. 完成判据

### 行为
- [ ] 只有 `lottery.enter` 的运营:侧栏看得到「开奖管理」、看不到「期次管理」,打开开奖管理能录号;直接输 `/admin/lottery-draws` 被弹回。
- [ ] 只有 `lottery.review` 的运营:同上,能审核。
- [ ] 只有 `lottery.manage` 的运营:两个菜单都看得到;期次管理里建期、改本期赔率、开盘、封盘、作废、冲正按钮与拆页前**完全一致**(逐个点到确认弹窗为止,不真的执行动钱的动作)。
- [ ] 六合彩配置页的「默认赔率模板」「设置」两个 Tab 照常可用;六合彩注单页的敞口与报表照常可用。
- [ ] 首页「六合彩待处理」点进去落在开奖管理。
- [ ] 每个组件在仓库里只有一份定义(`grep -rn "function DrawsTab\|function ReviewTab\|function OddsEditor\|function OddsTab\|function SettingsTab" src/` 每个名字恰好 1 行)。

### 守卫与证伪(守卫**两个方向都要断**,报错必须点名被拆的那一项,≥4 份)
- [ ] F1 把开奖管理的菜单改回只认 `lottery.manage` → E 那条红(菜单比页面窄);
- [ ] F2 把期次管理的菜单改成三种权限任一 → E 那条红(菜单比页面宽);
- [ ] F3 期次管理页不渲染 `DrawsTab` → `adminDesign` 拆页那条红;
- [ ] F4 删掉 `/lottery-draws` 的图标 → `adminMenu` 图标那条红。
- [ ] 证伪在独立 worktree 做,备份用 `cp`、恢复命令里不许出现 `git`,恢复后 `cmp`。

### 收尾(判绿只认退出码)
- [ ] `npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减(若 master 上有别的会话留下的红,逐名列出并证明与本单无关);`npm run docs:check` → `EXIT=0`。

### L · 实机证据(协议 §8.3 第 7 条;**没有 = 未完成**)
按 `docs/operations.md`「后台页面的实机验收(测试实例 + 程序化会话)」起 `betting_test` 实例(**`next dev`**,属性类水合警告在生产构建里不打印),`实机记录.md` 写:
- 期次管理与开奖管理两页表格各自的**实测列宽**(每列一个数)、**`scroll.x` 与列宽之和**、**行高是否一致**(本单不改表格 —— 记下来是给 T09 当基线,并证明搬家没把表格搬坏);
- 1350 与 1920 两种宽度下有无横滚;
- 三种单权限账号各登录一次的侧栏截图或 DOM 证据(菜单项有无);
- 两页 + 配置页 + 注单页控制台零报错(`next dev` 下)。

## 5. 文件触碰面

```
src/app/admin/lottery/                 (开奖管理:只剩录入 / 审核)
src/app/admin/lottery-draws/           (新:期次管理)
src/app/admin/lottery-config/          (两个 Tab 搬入 + import 路径)
src/app/admin/lottery-bets/LotteryBetsClient.tsx   (仅当 LotteryReports.tsx 搬家时改 import 一行)
src/lib/permissions.ts · src/app/admin/AdminShell.tsx
test/adminDesign.test.ts · test/adminMenu.test.ts · test/adminTable.test.ts · test/adminAntdDeprecations.test.ts · test/(新守卫)
docs/product-architecture.md · docs/modules.md · docs/features.gen.py + docs/features.xlsx(条件)
docs/campaigns/2026-09-11-六合彩修复/verify/task-14/   (新)
```
**不碰** `src/lib/lottery.ts`、`src/app/api/`、`prisma/`、`src/app/lottery/`(玩家页,T07 在做)、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报。
  **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一份都不碰**,把要写的内容写进回报第 ④ 段退回收口单(D-169)。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;**`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 —— 暂存区校验与提交写在同一条命令里。
- 不合并、不推远端、不动 master;**不跑 `npm run build` / `prisma generate` / `db push`**(本单不改 schema)。
- 实机只连 `betting_test`;实机实例用隔离的 `NEXT_DIST_DIR` 与探过的空闲端口,收尾关实例、删目录、`tsconfig.json` 只摘自己那一行。**本机 `betting` 库 `test1` 的 2026-090 期是 PO 指定样本,任何写操作都不许碰它。**
- 守卫红了三不许(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿。**改落点是 PO 定的拆页,不是为了变绿**,随改的守卫注释里写依据。
- 后台页动手前读 `.claude/rules/admin-design.md`「拆页纪律」「新增后台页面:图标与菜单同批交付」两节。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;可能为 0 的 `grep -c` 写 `|| true`。

### 提交
```
T14 拆页:期次管理(/admin/lottery-draws)与开奖管理(/admin/lottery)两个菜单;开奖管理三种六合彩权限任一可见
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:在独立 worktree 检出你的提交跑 typecheck / 单测 / docs:check;证伪逐份 `EXIT=1` 且点名;`git show --stat` 不出 §5;第 4 节逐条对到实现上;**实机记录里必须有两页的实测列宽 / `scroll.x` / 行高与三种权限的菜单证据**。
- **合入后 PO 五分钟实机**(本战役首个可见任务):指挥官给清单 —— 三种权限各看一眼侧栏 · 期次管理按钮齐 · 首页待办落点。
- **回报固定五段**:① 做了什么(文件级;共享的赔率编辑器放哪、为什么)② 物证(`EXIT=`;证伪摘要路径;实机记录路径)③ 停下来的问题(没有写「无」)④ 未做的与原因(含退回收口单的文档内容)⑤ 自曝(没有写「这轮没有」)。
  回报第一句声明档位(B)与理由。遇到范围 / 归属 / 口径 / 与既有冲突 / 真金停下来问。
