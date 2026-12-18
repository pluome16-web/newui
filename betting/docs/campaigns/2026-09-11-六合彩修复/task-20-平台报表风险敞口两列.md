# T20 · 平台报表「风险敞口」:新增「封盘后作废」,并把「冲正」从人次改成期数

> 战役「六合彩修复」插批单(**B 档** · 只动平台报表取数与那一张视图,不碰资金逻辑、不动 schema)。**本单自包含**,新会话零上下文可直接开工。
> 依据 **PRD `docs/prd/2026-09-11-lottery-fixes.md`**(PO 定 Q-A2 = A · 审核件 R-4 = A),计划 `docs/campaigns/2026-09-11-六合彩修复/plan.md`(裁决 D-171 / D-173 / D-184)。
> **从 master `83c783df` 起分支**(T02 已合,标记已经在写了),在自己的 worktree 里干活。

## 1. 背景

平台报表的「风险敞口」视图,是超管判断「该不该盯这个租户」的那张表。两件事要改:

**① 新增一列「封盘后作废」。** T02 刚上线的能力是:已封盘 / 已录号的期次可以由一人发起、另一人确认后作废退款。这是正当的应急出口,**但它也是最容易被滥用的一个** —— 看了开奖结果再把对庄家不利的那一期作废掉,玩家全额退款、平台看不出异常。所以 PO 定:平台侧要能看见各租户「封盘之后作废」的频次。T02 已经在作废分录的元数据里留好了标记:

```
src/lib/lottery.ts:906-908
  // `afterClose` 是给平台报表数「封盘后作废频次」用的标记(T20 按它计数,**按期数不按人次**)。
  metadata: { reason: 'lottery_void', drawId, issue: draw.issue, voidReason: reason, ...(opts.afterClose ? { afterClose: true } : {}) },
```

**投注中及之前作废的不算** —— 那是正常运营动作(标记只在封盘后那一档打上,你不用再判一次)。

**② 旧列「冲正」今天数的是人次,不是期数。** 现在的取数是数分录条数,而整期冲正是**每个参与的玩家各一条分录**:

```
src/lib/platformReports.ts:621-624
  // 冲正频次(窗口内 lottery_reverse 分录数)。
  SELECT "tenantId" AS tid, COUNT(*)::int AS n
  FROM "JournalEntry" WHERE type = 'ADJUSTMENT' AND "createdAt" >= … AND metadata->>'reason' = 'lottery_reverse' GROUP BY 1
```

一期 50 个玩家就显示「50」,而实际只冲正了 1 期。**两列并排在同一张表里,单位必须一致**(R-4 = A),否则超管读到的是「这家冲正 50 次、封盘后作废 1 次」,而真实是 1 比 1。

冲正分录的元数据同样带期次:`src/lib/lottery.ts:1007` `metadata: { reason: 'lottery_reverse', drawId, issue: draw.issue }`。

## 2. 范围 + 明确不做

- **取数**(`src/lib/platformReports.ts` 的 `riskExposure`,`:602` 起):
  - 冲正那条改成**按期数**计(按元数据里的期次去重),不再数分录条数;
  - 新增**封盘后作废期数**:窗口同为 `since`(与其它列同一个时间窗),条件是作废分录且带 `afterClose` 标记,同样**按期数去重**;
  - 两项可以合成一条语句取,也可以各取一条 —— 你定,但**别为了省一次查询把两件事的口径耦合在一起**(谁将来改一个,另一个要看得出来)。
- **视图**(`src/app/admin/reports/PlatformReports.tsx`,「平台风险敞口汇总」那张表,`:285` 起;旧列在 `:307`):
  - 新增一列,**列名要让人一眼知道单位是期数**(如「封盘后作废(期)」);旧列同批改名带上单位;
  - 两列都是「越大越该看一眼」的风险信号,视觉处理与旧列保持一致(旧列是 `v > 0` 时上橙色);
  - **0 要渲染成 0,不许让格子空掉**(`.claude/rules/admin-design.md`:一格里元素的数量不许随数据变)。
- **裸 SQL 登记**:动完先跑 `node scripts/scan-rawsql-tenant.mjs`,看你这条语句落在哪一档。这些平台报表语句本来就是跨租户的(`GROUP BY "tenantId"`),既有登记在 `scripts/rawSqlTenantScopes.mjs` —— **改了语句就回去核那条登记还对不对**,新增语句就按那张表的规矩登记(要写出闸的原文片段,且闸与语句要有可验证的关系;见 `.claude/rules/multi-tenant-isolation.md`)。
- **守卫**:两列**各钉一条**(不许合并成「至少有一列在」,纪律 ②⁷):
  - 口径:构造「一期 N 个玩家」的形状,断言数出来是 **1 而不是 N**(两列各一条);拆回 `COUNT(*)` 必须红;
  - 接线:页面那两列读的是取数里那两个字段名(纯函数守卫不覆盖接线,纪律 ②⁗);
  - 「投注中作废不计入」也要一条:没有 `afterClose` 标记的作废分录不许被数进去。
  - 取数函数在带 `server-only` 的文件里时,**判定口径先抽进无 IO 的纯模块再测**(纪律 ②ᶜ:写在 `server-only` 文件里的测试等于零执行且不报错);如果只能靠 SQL 表达,就在 `betting_test` 上用真数据跑一条端到端式断言,并在回报里说明为什么。

### 明确不做

- **不改 `src/lib/lottery.ts`** —— 标记 T02 已经在写了,本单只读它;
- 不动 schema、不跑 `prisma generate` / `db push`;
- 不碰租户侧报表、不碰六合彩后台那两页、不碰敞口看板(`LotteryReports.tsx`);
- ⚠️ **不要顺手给 `PlatformReports.tsx` 补列宽**。这个文件是「一页里塞很多张三五列的小表」,PO 2026-08-24 已拍板**报表类多表页跳过列宽规范**;同一天在 `LotteryReports.tsx` 批量替换一次误伤 21 处(把统计卡片与图表卡片一起改了)。只动你这一张表需要的那几格。
- 不写 `docs/CHANGELOG.md`(B 档一条,但**由指挥官在合入时写**)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/lib/platformReports.ts`(两列取数) |
| 2 | `src/app/admin/reports/PlatformReports.tsx`(两列呈现 + 列名带单位) |
| 3 | 守卫(≥3 条,见 §2)+ 逐条证伪摘要 |
| 4 | `scripts/rawSqlTenantScopes.mjs`(条件:新增语句才登记;改了既有语句要回核登记) |
| 5 | 实机记录 `docs/campaigns/2026-09-11-六合彩修复/verify/task-20/实机记录.md` |

### 文档回写(照 Doc Maintenance 表逐行过一遍,回报里逐行说命中没命中)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| `prisma/schema.prisma` | ❌ | 不动 |
| 新增 / 改业务流程或账本副作用 | ❌ | 只读既有分录,不产生新的账本效果 |
| 新增模块 / 新文件落点 | ❌(条件) | 若新建纯模块,跑 `npm run docs:sync` 重生成 `docs/modules.md` 的 AUTO 块,**不许手改** |
| 新增功能 / 阶段推进 | ✅(一句) | `docs/product-architecture.md` 平台报表那节若逐列列了风险敞口的列,加这一列 |
| 已实现功能 → `features.gen.py` | **自己判** | 若那张表在 `ROWS` 里以「风险敞口」为一行,不用加行;判成要加就跑 `npm run features` 把 xlsx 一起提交 |
| 文档里手写的计数 | ⚠️ | `docs/` 里若有「平台侧十视图」这类数,本单**没有新增视图**,不该动;`test/docFacts.test.ts` 钉着 |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] 「封盘后作废」按**期数**计:一期 50 个玩家也只算 1;投注中及之前的作废不计入。
- [ ] 「冲正」同样按期数计,列名写明单位;两列单位一致。
- [ ] 守卫 ≥3 条,**每条各自证伪一次**,且**两个方向都要断**:拿掉已知实例(把计数拆回 `COUNT(*)`、把 `afterClose` 那道过滤去掉)必红 · 构造反例(投注中作废、一期多玩家)也必红;报错文案要点名被拆掉的那一项(纪律 ②ᵉ)。
- [ ] **先证明测量工具是对的**:两列的数**与你用另一个原理算出来的数对照过** —— 直接在库里按期次去重数一遍(或数造进去的夹具期数),与页面显示的数逐格比对;**对不上先解释这个数字差是怎么来的**,不许先调实现去凑。(理由:这两列本身就是「数出来的数」,而守卫与实现若共用同一段算法,错误会对称抵消 —— `.claude/rules/change-discipline.md`「守卫与被验对象同源」。)
- [ ] `node scripts/scan-rawsql-tenant.mjs` 跑过,结论写进回报(落哪一档、要不要登记、登记了什么)。
- [ ] 全量验证:`npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`(`# tests` 只增不减,基线 **4716**);`npm run docs:check` → `EXIT=0`。**判绿只认退出码**,采证写 `cmd > f 2>&1; echo "EXIT=$?"`(纪律 ①″)。
- [ ] **实机**(B 档不许免):在 `betting_test` 起你自己分支的实例(`next dev` + `NEXT_DIST_DIR`,别碰共享 `.next`),用**平台超管**打开报表页切到「风险敞口」:
  - 自造一期封盘后作废(一期多个玩家)+ 一期整期冲正,确认两列都显示 **1**,不是玩家人数;
  - 再造一期投注中直接作废,确认「封盘后作废」**不变**;
  - 没有数据的租户那两格显示 0(不是空白);
  - **量这张表**(协议 §8.3 第 7 条,新增一列必看):**1350 / 1920** 两档下该表的**各列宽度**、**`scroll.x`**(以及新增一列之后**横滚**有没有出现 / 消失)、**行高**,记进实机记录。⚠️ **这是「量一遍并记下来」,不是「按档位逐列定宽」** —— 报表类多表页 PO 已拍板跳过列宽规范(§2「明确不做」),两者不冲突:量是为了证明多这一列没把这张表挤坏;
  - 控制台零报错;记端口、`NEXT_DIST_DIR`、起实例时的提交哈希(纪律 ①′);
  - 夹具跑完删掉并回查残留为 0。**本机 `betting` 库 `test1` 的 2026-090 期不许碰。**

## 5. 文件触碰面

```
src/lib/platformReports.ts
src/app/admin/reports/PlatformReports.tsx
src/lib/(可选:口径纯模块)
test/(守卫)
scripts/rawSqlTenantScopes.mjs (条件)
docs/product-architecture.md (条件,一句)
docs/campaigns/2026-09-11-六合彩修复/verify/task-20/  (新)
```
**不碰**:`src/lib/lottery.ts`、`prisma/schema.prisma`、`src/app/admin/lottery*/`、`src/lib/lotteryReports.ts`、`docs/CHANGELOG.md`、`docs/roadmap.md`、`plan.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/lib/ src/app/admin/reports/ test/ scripts/` —— 有在途就停下来回报。
- **只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;暂存区校验与 `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 不合并、不推远端、不动 master;不在共享 `.next` 上 `build`;实机只连 `betting_test`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。证伪各自 `cp` 新备份,恢复命令里不许出现 `git`(纪律 ②⁵)。
- 后台页动手前读 `.claude/rules/admin-design.md`;裸 SQL 动手前读 `.claude/rules/multi-tenant-isolation.md` 最后一节。

### 提交
```
T20 平台报表风险敞口:新增「封盘后作废(期)」,冲正从人次改为期数
```

## 7. 验收方式

- 指挥官在独立 worktree 检出你的提交跑三绿、读守卫与证伪摘要、读实机记录。
- **回报固定五段**:① 做了什么 ② 物证(逐条 `EXIT=`;守卫逐条证伪文案;实机记录路径)③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**回报第一句声明档位(B)与理由。**
