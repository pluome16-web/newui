# T31 · 状态词表与旧名:同一件事全后台只用一套叫法

> 战役「对账优化」一期第三张。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
> 依据:PRD `docs/prd/2026-09-22-reconciliation-system.md` §5.4「状态词表」;盘点 `docs/inventory/audit-2026-09-15-对账.md` #14 · #15 · #16(另一半);裁决 D-434(从 T17 拆出)· D-435(T17 移交的英文状态词)。
> 档位预判 **T2**(改充值订单页筛选查询、状态标签、服务状况标签、文案;不碰权限键、金额运算、隔离、schema,**不改任何已存数据**)。执行者在回报第一句声明,可推翻。

## 1. 背景

对账相关的状态现在有三套叫法,且有一处筛不出来:
- **充值订单页**(#14):筛选写「金额不符 / 金额一致」,列表标签写「差异 / 已结算」,枚举注释写「待结算 / 已结算」。SGPay 金额一致的单存的是 `NOT_REQUIRED`、标签显示「—」,**按「金额一致」筛不出任何 SGPay 单** —— 月底按它核对会漏掉全部 SGPay 单。二次到账与「实付 ≠ 下单额」都标「差异」,列表和详情都分不出(`sgpayDuplicates` 只写不显示),而告警正文让运营「按对账状态筛出」。
- **服务状况页**(#16 另一半):账本核对、偿付核对这类「任务跑完了、查出了坏事实」的,标签写「没干成」,读起来像任务坏了。
- **旧名**(#15):菜单与页面标题 07-31 起叫「资金托管」,仍有 9 行代码 / 文案写「加密托管」,其中偿付说明、对账页说明、提现放行拒绝文案是运营直接看到的。
- **T17 移交**(D-435):对账页按状态分组的几行,充值 `CREATED / CONFIRMING / CREDITED / REVERSED`、提现出款态 `NONE / QUEUED / SENT / CONFIRMED / STALLED / DISPUTED` 仍显示英文。

## 2. 范围 + 明确不做

### 做
1. **订单对账标记统一词表**(PRD §5.4:无需对账 / 待对账 / 一致 / 不一致):
   - 改 `src/components/admin/index.tsx` 的 `RECON_*` 四个登记:`NOT_REQUIRED` → 无需对账 · `PENDING` → 待对账 · `MATCHED` → 一致 · `MISMATCH` → 不一致。充值订单页筛选项与列表标签用同一套词(筛选项从登记表取,不另写字面量)。
   - **「一致」要能筛出 SGPay 金额一致的单**。**指挥官已定机制(读侧,不改存量数据)**:不改 `src/lib/deposits.ts:929` 的写入口径,不回填任何已存订单;在筛选查询(`src/lib/adminDepositList.ts:76`)与列表显示两处,把「SGPay 通道 · 已入账 · `NOT_REQUIRED`」**按「一致」处理**。判「这一单算不算一致」只许有**一个函数**,查询与显示都调它。理由:改写入口径就要回填线上存量订单,属于一次性数据运维动作,本战役不为一个显示口径造它。按合入清单第 6 条,在这个函数旁写明三样:哪份是源(存的 `reconStatus`)· 哪里刻意不同(SGPay 一致的单存 `NOT_REQUIRED`,显示为「一致」)· 何时收敛(日后若改写入口径并回填,删掉这层映射)。
   - **二次到账与金额不符分开**:二次到账的单(订单 `meta.sgpayDuplicates` 非空,写入处 `src/lib/fiatAlerts.ts:87-89`)在列表与详情多挂一个「二次到账」标记,与「不一致」并列显示,运营一眼分得出是哪一种。要不要单独作为筛选项,你按页面宽度定,写理由。
   - `src/lib/fiatAlerts.ts:104-105` 告警正文里「该单已标为「金额不符」,可在充值订单页按对账状态筛出」改成新词,且与实际筛选项文字逐字一致。
2. **T17 移交的英文状态词**:对账页 `ReconciliationClient.tsx:121-126` 的 `statusWord` 现在拿**原始枚举**直接查 `STATUS_TAGS`,查不到就显示英文。充值状态已有带前缀的登记(`DEPOSIT_*`,取键函数 `depositStatusKey`,`index.tsx:255`),改成走对应的取键函数;提现出款态登记里真没有的,**按既有提现页 / 出款页的叫法补登记**(先 `grep -rn "STALLED\|DISPUTED" src/app/admin` 找现有中文说法,不自创新词),补完后这一页不再出现英文状态词。
3. **服务状况「没干成」与「核出问题」分开说**(#16 另一半):标签函数 `src/lib/cronSpec.ts:223-229` 的 `cronStatusLabel` 现在只要有降级原因就写「没干成」。给「任务跑完了、报告的事实是坏的」这一类单独一个标签(建议「核出问题」,措辞你定)。**本单只归两条**:`ledger-audit`(`src/lib/cronDegraded.ts` 第 733 行附近)、`solvency-check`(第 814 行附近)。同一形态的其他任务(如 `backup-watchdog`,第 712 行,注释自称「与备份看门狗同一形态」)**不改**,在回报第 ③ 段列出候选清单,由 PO 定要不要扩(范围是产品决定)。**降级信号本身不许变**:哪些任务算降级、是否黄、是否告警,一条都不改,只改给人看的那个词。
4. **「加密托管」旧名改「资金托管」**:当前 9 行(含 2 行注释)全部改掉。加一条文本守卫:`src/` 下不许再出现「加密托管」(量测类,见第 4 节)。

### 明确不做
- 改写入口径或回填任何已存订单的 `reconStatus`(见第 2 节第 1 条的已定机制)。
- 降级判定本身、告警通道、`backup-watchdog` 等其他任务的标签。
- 结算导入改只读、差错台 —— 归 T5 / T3。
- `STATUS_TAGS` 里与对账无关的其他状态词。

## 3. 交付物与取证

- `src/components/admin/index.tsx` · `src/app/admin/deposits/`(筛选与列表 / 详情)· `src/lib/adminDepositList.ts`(筛选查询)· 「算不算一致」的单一函数(放哪你定,纯函数优先放 `src/lib/*Spec.ts`)· `src/lib/fiatAlerts.ts`(一句文案)· `src/app/admin/reconciliation/ReconciliationClient.tsx`(状态词取键)· `src/lib/cronSpec.ts`(+ 必要时 `src/lib/cronDegraded.ts` 给两条规则打标记)· 旧名 5 个文件 · `test/` 守卫 · `docs/CHANGELOG.md` 与切片 · 实机与证伪留档 `docs/campaigns/2026-09-02-对账优化/verify/t31/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → data-model / architecture | ❌ | 不动 schema,不改存量数据 |
| 流程 / 账本副作用 → flows | ✅(一句)| `docs/flows.md` 里 SGPay 入账段若写了 `reconStatus` 的显示口径,补一句「SGPay 金额一致的单存 `NOT_REQUIRED`、后台显示为「一致」」;没写就 ❌ |
| 新文件 → `docs/modules.md` | ✅(新建 lib 文件时)| 跑 `npm run docs:sync`,以 `docs:check` 为准 |
| 功能状态 → `docs/product-architecture.md` | ❌ | 显示与筛选修正 |
| handover-deployment | ❌ | 无运维动作(刻意不回填,见第 2 节)|
| knowledge-base-player | ❌ | 全是后台词,玩家不可见 |
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| `docs/CHANGELOG.md` | ✅ | 一条,跑 `node scripts/changelog-slice.mjs` |

### 取证(master `2729cf76`,2026-09-24,指挥官核过;行号以此提交为准)

```
$ grep -n "RECON_\|export function depositStatusKey\|export function reconStatusKey" src/components/admin/index.tsx
109: RECON_NOT_REQUIRED: { color: 'default', text: '—' },
110: RECON_PENDING: { color: 'gold', text: '待结算' },
111: RECON_MATCHED: { color: 'green', text: '已结算' },
112: RECON_MISMATCH: { color: 'red', text: '差异' },
255: export function depositStatusKey(status: string): string {
258: export function reconStatusKey(status: string): string {   → `RECON_${status}`
$ grep -n "金额不符\|金额一致\|对账状态" src/app/admin/deposits/DepositsClient.tsx
362-363: <ProFormSelect name="recon" label="对账状态" … options={[{ value: '', label: '全部对账状态' }, { value: 'MISMATCH', label: '金额不符' }, { value: 'MATCHED', label: '金额一致' }]} />
$ grep -n "reconStatus" src/lib/adminDepositList.ts
76:  ...(recon ? { reconStatus: recon as never } : {}),         ← 按存的值原样筛
$ sed -n 928-931p src/lib/deposits.ts
// sgpay:实付≠下单额 → MISMATCH;一致 → NOT_REQUIRED。
reconStatus: isSgpay ? (sgpayMismatch ? 'MISMATCH' : 'NOT_REQUIRED') : (args.via === 'settlement' ? 'MATCHED' : 'NOT_REQUIRED'),
$ grep -n "sgpayDuplicates" src/lib/fiatAlerts.ts ; grep -rn "sgpayDuplicates" src/app | wc -l
87-89: meta.sgpayDuplicates = [...prev, { at, diff, via }].slice(-10);          页面读它的地方:0
$ sed -n 104-105p src/lib/fiatAlerts.ts
… 该单已标为「金额不符」,可在充值订单页按对账状态筛出。
$ sed -n 121-126p src/app/admin/reconciliation/ReconciliationClient.tsx
const statusWord = (key: string) => (STATUS_TAGS as Record<string, { text: string }>)[key]?.text ?? key;   ← 原始枚举直查
$ sed -n 223-229p src/lib/cronSpec.ts
export function cronStatusLabel(r) { if (r.statusLabel) return r.statusLabel; if (r.running) return '运行中'; if (r.degraded) return '没干成'; … }
$ grep -n "'ledger-audit'\|'solvency-check'\|'backup-watchdog'" src/lib/cronDegraded.ts
712: 'backup-watchdog': (s) => {      733: 'ledger-audit': (s) => {      814: 'solvency-check': (s) => {
$ grep -rln "cronStatusLabel" src
src/app/admin/services/ServicesClient.tsx · src/lib/cronSpec.ts · src/lib/serviceHealth.ts
$ grep -rn "加密托管" src --include='*.ts' --include='*.tsx' | wc -l     → 9
  DeploymentGuideClient.tsx:88 · :90 · :248(注释)· :306 · :329 · deposits/ManualCreditModal.tsx:22(注释)
  api/admin/reconciliation/funds/route.ts:173 · lib/withdrawals.ts:424 · lib/solvencySpec.ts:105
$ grep -n "资金托管" src/lib/permissions.ts | head -1     → 菜单名已是「资金托管」(第 259、275、285 行注释)
```

## 4. 完成判据

**档位 T2**(理由见页首)。基线 `# tests` = **8280**(pass 8265 · **todo 15** · fail 0;T17 合并提交 `3e85d999` 与子代理末提交树恒等,子代理全量结果;15 条 todo 是 PO 2026-09-24 定「照跑照报、不判红」的远端遗留,ADR-54,**与本单无关,不许去改它们**);收尾写「基线 + 新增 = 终数」并解释差值。

### 先证明测量工具是对的
- 「加密托管」守卫:两个方向都要断 —— 在构造的源码片段里放一处旧名必红并点名文件行;干净片段绿。扫的是 `src/` 全目录时,扫到的文件数写下限断言(塌成 0 要红)。
- 「算不算一致」单一函数:断言「查询与显示调的是同一个函数」(源码层面钉住调用关系),并用构造数据覆盖四种:结算导入一致 · SGPay 一致(存 `NOT_REQUIRED`)· 加密单(存 `NOT_REQUIRED`,**不许**被算成一致)· 不一致。

### 行为
1. 充值订单页:筛选项与列表标签用同一套词(无需对账 / 待对账 / 一致 / 不一致);按「一致」能筛出 SGPay 金额一致的单,**加密充值单不会混进来**;按「不一致」筛出的单里,二次到账的单多挂一个「二次到账」标记。
2. SGPay 二次到账告警正文里的筛选指引,文字与筛选项逐字一致。
3. 对账页按状态分组的几行不再出现英文状态词。
4. 服务状况页:账本核对、偿付核对查出问题时标签写「核出问题」(或你定的措辞),其他任务出错仍写「没干成」;哪些行黄、是否告警与改前完全一致。
5. `src/` 下搜不到「加密托管」。
6. 数据库里任何订单的 `reconStatus` 都没有被改写(改前改后在自己的夹具租户里各查一次核对)。

### 实机(后台页 · 充值订单页、对账页、服务状况页各 1440 宽一份;自己的实例、`betting_test` 数据)
- 用 `scripts/adminLiveFixture.ts` 起一次性租户;在**自己的夹具租户**里造四种订单(结算导入一致 · SGPay 一致 · SGPay 二次到账 · 加密充值),逐个筛选核对;看完 `down` 并回查为 0。**不许**改别的租户或全局表。
- 充值订单页表格给**列宽 / `scroll.x` / 行高**实测数字(若加了列或标记,按 admin-design 公式核 `scroll.x` = 列宽之和);服务状况页若只改标签词,写「列宽 / 横滚 / 行高:未改」并量一次确认。控制台零报错(在 `next dev` 上看)。
- 读者:三页都是租户后台(服务状况另有平台侧同一组件);中心托管与自托管同一份代码,各写一句。

### 证伪(2 份,末行 `EXIT=1`,报错点名被拆项)
- ① 让筛选查询绕开「算不算一致」函数、改回按存的值原样筛 → 守卫红并点名;② 往 `src/` 某文件里放回一处「加密托管」→ 旧名守卫红并点名文件行。
- 恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。

## 5. 文件触碰面

- 写:`src/components/admin/index.tsx` · `src/app/admin/deposits/` · `src/lib/adminDepositList.ts` · 一个新纯函数文件(`src/lib/*Spec.ts`,可选)· `src/lib/fiatAlerts.ts`(一句文案)· `src/app/admin/reconciliation/ReconciliationClient.tsx`(状态词取键)· `src/lib/cronSpec.ts` · `src/lib/cronDegraded.ts`(只给两条规则打标记)· `src/app/admin/services/ServicesClient.tsx`(如需)· `src/app/admin/deployment-guide/DeploymentGuideClient.tsx` · `src/app/api/admin/reconciliation/funds/route.ts`(一句文案)· `src/lib/withdrawals.ts`(一句文案)· `src/lib/solvencySpec.ts`(一句文案)· `test/` · `docs/flows.md`(至多一句)· `docs/CHANGELOG.md` · `docs/changelog/` · `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-02-对账优化/verify/t31/`
- **不碰** `src/lib/deposits.ts`(写入口径不改)· `prisma/` · 降级判定逻辑与告警通道 · `src/app/platform/solvency/`(另一会话正在改)· 本战役 `plan.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`(`flows.md` · `CHANGELOG.md` · `modules.md`),开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里。挪 / 删文件先暂存再跑全量(L-167)。
- worktree 没有 `node_modules` 软链就先补:`ln -s <主树>/node_modules node_modules`(L-163)。
- 后台页动手前读 `.claude/rules/admin-design.md`(每列写 width、`scroll.x` = 列宽之和 · 状态用 `StatusTag` · 快照读数用 `SnapshotAt`、三态用 `AuditTag` · 卡片标签不自闭合)。
- 敏感目录 `src/lib/`:`withdrawals.ts` / `solvencySpec.ts` / `fiatAlerts.ts` **只改文案字符串**,`adminDepositList.ts` 只改筛选条件,动之前读 `src/lib/CLAUDE.md`;查询必须保留原有的租户作用域(`.claude/rules/multi-tenant-isolation.md`)。提示文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **共享库**:`betting_test` 是共用的,造的数据只在自己的夹具租户里、用完删掉;不许清空任何全局表。实机起实例用自己的端口(不要 3000,那是 PO 的实例),先探端口。实机截图前等加载态结束(L-169)。
- 原始日志一律存成 `.log`(已被忽略),`docs/` 里只放摘要。判绿只认 `; echo EXIT=$?`。本机 shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(第 7 条实机证据,第 8 条逐条对本单第 4 节)。
- 回报第 ③ 段的「同形态任务候选清单」由指挥官转 PO 定要不要扩。
- 一期关卡 G1 与 PO 实机走双端时带上充值订单页。
