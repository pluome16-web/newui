# T2 · 对账页白屏单修:账本一漂移、运营最该看的那一页就打不开

> 战役「对账优化」一期第一张。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
> 依据:盘点 `docs/inventory/audit-2026-09-15-对账.md` #8 · #17⑤ · #18①;裁决 D-414(白屏单修先行,独立轨道)· D-416(路线图挂两条)。
> 档位预判 **T2**(改运行时渲染逻辑与取数失败分支;不碰权限键、金额运算、隔离、schema)。执行者在回报第一句声明,可推翻。

## 1. 背景

租户后台「对账管理」页 `/admin/reconciliation`,只要任一账户出现「缓存余额 ≠ 分录求和」(账本漂移),**整页白屏**,报 `SyntaxError: Cannot convert 20336.14 to a BigInt`。
根因是口径分叉:接口给漂移明细三列下发**美元小数串**(`usd()` = `fromMinorUnits`),前端这三列用按**分**解析的 `fmtUsd` 渲染 —— 两边单看都对,合起来炸。
后果:**恰恰在账本漂移、最需要看对账页的那一刻,页面打不开**。
同一页还有一处同族缺陷:上半「资金对账」块取数失败或无权限时 `catch` 吞掉、`return null`,**整块静默消失**,运营看不出是「没问题」还是「没取到」(盘点 #17⑤)。
本单只止血这两处,不做页面重构 —— 重构在本战役后面的 T18 / T28 / T29 / T11,那时本页内容会被拆到新页面。

## 2. 范围 + 明确不做

### 做
1. **漂移明细三列改成与本接口其余美元字段同一口径**:本接口所有 `*Usd` / `usd` 字段都下发美元串、前端用 `formatUsd`(`@/lib/money`)渲染(同文件第 76、127 行即此形态);漂移三列(`balanceUsd` · `postingsSumUsd` · `diffUsd`)是唯一的例外,改成同一形态。**不许**另起第三种写法,也**不许**改接口其他字段的形状。
2. **单块渲染出错不带走整页**:本页各块(至少「资金对账」上半块与漂移明细表)包一层错误边界,某块抛错时该块显示「这一块加载失败:<原因>」,其余块照常。错误边界用仓库已有的就复用(先 `grep -rn "ErrorBoundary\|componentDidCatch" src/`),没有就在 `src/components/admin/` 新建一个最小的,不引新库。
3. **上半块取数失败不再静默消失**(#17⑤):区分三态并各给一句人话 —— 加载中 · 失败(带接口返回的原因;网络错写「网络错误,稍后自动重试」)· 无权限(接口 `adminScope('recon.manage')` 拒绝时)。30 秒轮询保留;失败后下一轮成功要自己恢复。
4. **守卫**(量测类,见第 4 节「先证明测量工具是对的」):钉住「`fmtUsd`(按分)不许喂美元串字段」这一形态 —— 至少覆盖本页;盘点称全后台同族只命中本页这三列(`fmtUsd` 喂 `*Usd` 字段),你**先重跑这个 grep 核实**再决定守卫的扫描面(全后台 vs 本页),在回报里写明选了哪个、为什么。
5. **路线图回写**(`docs/roadmap.md`,**按文字定位,行号会漂**):
   - 「**对账页整页崩溃(有账本漂移的租户)**」那一行(当前第 117 行):标 ✅ 已修,写本单合并后的提交号占位 `<合并提交>`(指挥官合并后替换),保留现象描述不删;
   - 「已积到它名下的两条(见资金/风控表):对账页整页崩溃(🔴)· 对账页判死单文案」那一句(当前第 286 行):两条都写明已处理 —— 整页崩溃由本单修;**判死单文案已由 `50147731`(2026-09-11,出款存疑单)做掉**,盘点 #18① 指出路线图仍列为未做;
   - **任务池新增两条**(D-416,放在第 117 行那张表里、紧挨白屏那一行之后;措辞可改、依赖不许改):
     - 「对账报告导出」:依赖 BO-01 导出底座;设计见 `docs/prd/2026-09-22-reconciliation-system.md` 第六部分 B13;出处:战役「对账优化」D-416。
     - 「对账日结表 `/admin/reconciliation/daily`」:依赖对账战役二期的日终确认 · **统一日界待 PO 定**(现有六种尺,见 feature-gap §⑧)· BO-01;口径见同一 PRD §3.18;出处同上。

### 明确不做
- 本页其余杂项(#17 ①②③④⑥:原始枚举直出、负号位置、内部代号、页头位置、漂移标题取数组长度)—— 归 T17 共用展示原语。
- 页面拆分与重构、菜单改动 —— 归 T18 / T28 / T29 / T11。
- 接口其余字段形状、`fmtUsd` / `formatUsd` 两个函数本身的行为。
- 结算导入区块(本页下半)任何改动 —— 归 T5 / T11。

## 3. 交付物与取证

- `src/app/admin/reconciliation/ReconciliationClient.tsx` · (如需)`src/components/admin/` 下错误边界组件 · `test/` 守卫 · `docs/roadmap.md` · 实机与证伪留档 `docs/campaigns/2026-09-02-对账优化/verify/t02/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → data-model / architecture | ❌ | 不动 schema |
| 流程 / 账本副作用 → flows | ❌ | 不改流程 |
| 新文件 → `docs/modules.md` | ✅(仅当新建组件)| 新建了错误边界组件就跑 `npm run docs:sync`;没新建则 ❌ |
| 功能状态 → `docs/product-architecture.md` | ❌ | 缺陷修复,功能状态不变 |
| features.gen.py | ❌ | 不新增功能 |
| handover-deployment / knowledge-base-player | ❌ | 无运维动作,玩家不可见 |
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| roadmap | ✅ | 第 2 节第 5 条 |
| `docs/CHANGELOG.md` | ❌ | 指挥官合并时写 |

### 取证(master `e540a627`,2026-09-24,指挥官核过)

```
$ grep -n "fmtUsd" src/app/admin/reconciliation/ReconciliationClient.tsx
6:   import { AdminTable, AdminEmpty, AdminPageHeader, useAdminTime, fmtUsd } from '@/components/admin';
190: { title: '缓存余额', dataIndex: 'balanceUsd', ... render: (v: string) => ...{fmtUsd(v)}
191: { title: '分录求和', dataIndex: 'postingsSumUsd', ... {fmtUsd(v)}
192: { title: '差额', dataIndex: 'diffUsd', ... {fmtUsd(v)}
$ grep -n "formatUsd" src/app/admin/reconciliation/ReconciliationClient.tsx | head -3
7:   import { formatUsd } from '@/lib/money';
76:  ...{formatUsd(x.usd)}...        127: ...formatUsd(d.ledger.solvency.assetsUsd)...
$ sed -n 26,29p src/components/admin/usdFormat.ts
26: export function fmtUsd(cents: string | number | bigint | null | undefined, dash = '—'): string {   ← 参数是「分」
$ grep -n "const usd\|driftDetails\|balanceUsd: usd" src/app/api/admin/reconciliation/funds/route.ts
85:  const usd = (c: bigint | null | undefined) => fromMinorUnits(c ?? 0n, ACCOUNT_CURRENCY);   ← 下发美元串
166: driftDetails: driftRows.map((r) => ({
167:   balanceUsd: usd(BigInt(r.balance)), postingsSumUsd: usd(BigInt(r.postings_sum)), diffUsd: usd(BigInt(r.diff)),
$ grep -n "adminScope" src/app/api/admin/reconciliation/funds/route.ts
28:  const { operator, tenantFilter } = await adminScope('recon.manage', { tenantOnly: true });
$ sed -n 58,66p src/app/admin/reconciliation/ReconciliationClient.tsx
  const load = useCallback(async () => {
    try { const res = await fetch('/api/admin/reconciliation/funds'); const json = await res.json();
      if (json.ok) setD(json.data as FundsRecon);
    } catch { /* ignore */ }                     ← 失败吞掉
  }, []);
  ...
  if (!d) return null;                            ← 整块静默消失(#17⑤)
$ git log -1 --format="%h %cd" --date=short 4f1ba1d     → 4f1ba1dd 2026-08-31   (白屏起点)
$ git log -1 --format="%h %cd" --date=short 50147731    → 50147731 2026-09-11   (判死单文案已做)
$ git show 50147731 -- src/app/admin/reconciliation/ReconciliationClient.tsx | grep "^+" | grep "打款存疑"
+ {a.stuckSent.map((t) => <li ...>{t.payoutStatus === 'DISPUTED' ? '打款存疑·待核实' : '已广播未确认'} ...
$ grep -n "对账页整页崩溃\|判死单文案" docs/roadmap.md
117: | **对账页整页崩溃(有账本漂移的租户)** | S | 🔴 | ...
286:    已积到它名下的两条(见资金/风控表):对账页整页崩溃(🔴)· 对账页判死单文案。
```

## 4. 完成判据

**档位 T2**(理由见页首)。基线 `# tests` = **8228**(master `e540a627`,指挥官已跑);收尾写「基线 + 新增 = 终数」并解释差值。

### 先证明测量工具是对的
- 守卫两个方向都要断:把任一列改回 `fmtUsd(v)` → 必红并点名文件与列;构造的正确形状(fixture 用构造的源码片段,不拿真实文件当唯一样本)→ 绿。扫描面若是全后台:扫到的文件数写下限断言(塌成 0 要红),并先解释这个数与盘点「只命中本页三列」的关系。

### 行为
1. 有漂移的租户打开 `/admin/reconciliation`:页面正常渲染,漂移明细三列显示美元金额,与接口 `driftDetails` 的美元串**相等**(同一个数,不是四舍五入后的近似);控制台无报错。
2. 无漂移的租户:页面与改前一致(上半块、漂移区「无」、下半块)。
3. 上半块三态:接口失败时显示失败原因且其余块照常;无 `recon.manage` 时显示无权限说明(不是空白);恢复后下一轮轮询自己回到正常显示。
4. 人为让某块渲染抛错(证伪时做):只有那一块显示「加载失败」,整页不白。

### 实机(后台页;自己的实例、`betting_test` 数据)
- 用 `scripts/adminLiveFixture.ts` 起一个一次性租户(超管一个 + 无 `recon.manage` 的操作员一个);在**自己的夹具租户**里把一个账户的缓存余额改得与分录求和不等,造出漂移;看完用 `down` 清干净并回查为 0。**不许**改别的租户或全局表。
- **1440 宽一份**:漂移明细表**列宽 / `scroll.x` / 行高:未改**,各量一次确认(给实测数字);上半块失败态与无权限态各一张截图或 DOM 摘录(失败态可在浏览器里拦截该接口请求制造)。控制台零报错(在 `next dev` 上看)。
- 读者:本页只有租户后台;中心托管与自托管实例同一份代码,各写一句「读者 = 租户运营,自托管同」即可,不必起两种实例。

### 证伪(2 份,末行 `EXIT=1`,报错点名被拆项)
- ① 把 `diffUsd` 那一列改回 `fmtUsd(v)` → 守卫红并点名;② 去掉错误边界后让漂移块抛错 → 有断言红(若只能靠实机看出,写明并附实机记录代替)。
- 恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。

## 5. 文件触碰面

- 写:`src/app/admin/reconciliation/ReconciliationClient.tsx` · `src/components/admin/`(仅新建错误边界时,一个文件 + `index` 导出一行)· `test/`(新守卫文件)· `docs/roadmap.md` · `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-02-对账优化/verify/t02/`
- **不碰** `src/app/api/admin/reconciliation/funds/route.ts`(接口形状不改)· `src/components/admin/usdFormat.ts` · `src/lib/money.ts` · `prisma/` · `docs/CHANGELOG.md` · 本战役 `plan.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`(`roadmap.md` · `modules.md`),开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(隔离环境拒绝长命令时可改用 `git commit --only <路径>`,提交后 `git show --stat` 核数)。
- 后台页动手前读 `.claude/rules/admin-design.md`(每列写 width、`scroll.x` = 列宽之和 · 点不动的要说出为什么 · 加载 / 错误态不许静默)。
- 金额只走 `money.ts` 的函数展示,不许用 `Number` / `parseFloat` 参与金额(`.claude/rules/money-and-ledger.md`);提示文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **共享库**:`betting_test` 是共用的,造的数据只在自己的夹具租户里、用完删掉,清理挂在「跑完」上;不许清空任何全局表。实机起实例用自己的端口(不要 3000,那是 PO 的实例),先探端口。
- 原始日志一律存成 `.log`(已被忽略),`docs/` 里只放摘要。判绿只认 `; echo EXIT=$?`。本机 shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(第 7 条实机证据,第 8 条逐条对本单第 4 节)。
- 一期关卡 G1 与 PO 实机走双端时带上本页。
