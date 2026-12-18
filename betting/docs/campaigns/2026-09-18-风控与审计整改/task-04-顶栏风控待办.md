# T04 · 顶栏待办加「风控待处理」:风控告警进运营的日常视线

> 战役「风控与审计整改」批 0。派单模式:自动。档位 **B**(读口 + 外壳两层)。
> 依据:盘点 `docs/inventory/audit-2026-09-18-风控与审计.md` #7;决定 7(先不催办,只进顶栏待办);T03 已抽出唯一计数函数(`11c235f1`)。

## 1. 背景

风控告警到不了运营的日常视线:顶栏待办条只有「提现待审核 / 待我审批 / 游戏方结算 / 六合彩」几项,侧栏也没有风控角标,本机最老一条待处理标记挂了 55 天无人再提醒。本单给顶栏与侧栏各加一处「风控待处理」,数字与风控告警页同一个计数函数。后面批 4 的「待办中心」在它上面长。

## 2. 范围 + 明确不做

### 做
1. **轻量读口** `src/app/api/admin/risk/open-count/route.ts`(新):照抄 `src/app/api/admin/withdrawals/pending-count/route.ts` 的形状 —— `adminScope('risk.view', { tenantOnly: true })`,直接调 `countOpenRiskFlags(tenantFilter)`(`src/lib/adminRiskList.ts:87`),**不另写 where**;取不到 / 无权限都回 0,不让页面 500。
2. **外壳三处同批**(`src/app/admin/AdminShell.tsx`,admin-design「加一项 = 三处同批」):一份 state + 一个 60 秒轮询的 effect(照 `:229-243` 提现那一段)· `BADGES` 加 `'/risk'` · `TODOS` 加一行「风控待处理」,落点风控告警页,**只对有 `risk.view` 的租户操作员显示**,平台侧不显示(决定 8:风控接口将收成租户专属)。与现有三项一样挂 `showZero`(常驻灰 0)还是与六合彩两项一样「没事不出现」,你按待办条那一行的宽度定并写理由(文件里 `:307-313` 那段注释说了宽度约束)。
3. **守卫按项逐条钉**:在 `test/adminShellPro.test.ts`(或同文件既有的待办条守卫处)加这一项的断言 —— 读口调的是 `countOpenRiskFlags`、外壳这一行的 show 带权限条件、侧栏角标与顶栏读同一个 state。不许合成「至少有一项」(纪律 ②⁷)。
4. 菜单图标无变化(风控告警页已在菜单里)。

### 明确不做
- 超时催办(决定 7)· 待办中心(批 4 T42)· 风控告警页本身(T05)。

## 3. 交付物与取证

- `src/app/api/admin/risk/open-count/route.ts`(新)· `src/app/admin/AdminShell.tsx` · `test/` 守卫 · 实机与证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t04/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema / flows / features / handover / knowledge-base | ❌ | 不改流程、不新增功能条目、无运维动作 |
| 新文件 → `docs/modules.md` | ✅ | 新路由,跑 `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ✅ | 后台「顶栏待办条」那一处列举的项里补「风控待处理」(先 `grep -n "待办" docs/product-architecture.md` 找到那一句) |
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `f3012066`,2026-09-18,指挥官核过)

```
$ grep -n "TODOS\|BADGES\|pending-count\|todo-count" src/app/admin/AdminShell.tsx
199: fetch('/api/admin/approvals/pending-count') · 235: fetch('/api/admin/withdrawals/pending-count') · 263: fetch('/api/admin/lottery/todo-count')
285: const BADGES · 299: const TODOS
$ sed -n 1,20p src/app/api/admin/withdrawals/pending-count/route.ts   ← 调列表页读侧取 total,不另写 where;catch 回 0
$ grep -n "export async function countOpenRiskFlags" src/lib/adminRiskList.ts
87: export async function countOpenRiskFlags(tenantFilter: { tenantId?: string }): Promise<number>
$ grep -n "'/admin/risk'" src/lib/permissions.ts
294: { path: '/admin/risk', label: '风控告警', perm: 'risk.view', group: 'risk' }
$ grep -ln "TODOS" test/*.ts
test/adminShellPro.test.ts · test/cronDegradedOwner.test.ts · test/lotteryTodo.test.ts
```

## 4. 完成判据

### 先证明测量工具是对的
- 新守卫两个方向都要断:拿掉这一行 / 读口改成自己 `prisma.riskFlag.count` → 红并点名;构造的正常形状 → 绿。回报给出新旧 `# tests` 总数并解释差值。

### 行为
1. 租户操作员有 `risk.view`:顶栏出现「风控待处理 N」,N 与风控告警页标签角标、接口 `open-count` 三处一致;侧栏风控告警项带同一个数。
2. 没有 `risk.view` 的操作员:顶栏与侧栏都不出现这一项;平台侧不出现。
3. 处理掉一条后,60 秒内(或刷新后)数字减一。

### 实机(后台页;自己的实例、`betting_test` 数据)
- 1350 与 1920 两种宽度各记一份:**顶栏待办条那一行的实测宽度是否放得下、有没有撑高顶栏或挤压右侧**(这一行不许写 overflow,见 `AdminShell.tsx` 注释)· 侧栏角标位置 · 控制台零报错(在 `next dev` 上看)。顶栏不是表格,列宽 / `scroll.x` / 行高三项写「不适用 · 本单无表格」并说明量了什么代替。

### 证伪(≥ 2 份,末行 `EXIT=1`,报错点名被拆项)
- 删掉 `TODOS` 那一行 · 读口改成自己数一遍。恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。

## 5. 文件触碰面

- 写:`src/app/api/admin/risk/open-count/route.ts`(新)· `src/app/admin/AdminShell.tsx` · `test/adminShellPro.test.ts`(或新守卫文件)· `docs/product-architecture.md`(一句)· `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t04/`
- **不碰** `src/app/admin/risk/` · `src/app/api/admin/risk/route.ts`(T05)· `src/lib/risk.ts` · `src/lib/serviceHealth.ts`(T07)· `prisma/` · `docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ;隔离环境拒绝长命令时可改用 `git commit --only <路径>`,提交后 `git show --stat` 核数)。
- 后台页动手前读 `.claude/rules/admin-design.md`(列表页标准形态 · 每列写 width、`scroll.x` = 列宽之和 · 状态用 `StatusTag` · 点不动的按钮要说出为什么 · 顶栏待办「加一项 = 三处同批」)。
- 告警与提示文案不写 markdown(`test/noMarkdownLiterals.test.ts`);业务拒绝抛 `DomainError` 子类。
- **共享库**:`betting_test` 是共用的,造的数据用完删掉,清理挂在「跑完」上;不许清空任何全局表。实机起实例用自己的端口(不要 3000,那是 PO 的实例),先探端口。
- 原始日志一律存成 `.log`(已被忽略),`docs/` 里只放摘要。跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(第 7 条实机证据),第 8 条逐条对本单第 4 节。
- 收口前 PO 走查带上这一项。
