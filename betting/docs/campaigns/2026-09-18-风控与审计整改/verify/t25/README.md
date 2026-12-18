# T25 · G2 收口修补(N1 / N3)证伪留档

> 战役「风控与审计整改」批 2 收口修补。档位 **B**(只改两个 E2E 夹具,产品代码一个字没动)。
> 原始日志留在本机 `.log`(不进 git,文档体积守卫限 300 KiB);这里只留摘要与**报错原文**。
> 恢复一律用改前 `cp` 的字节级备份,恢复命令里没有出现过 `git`;四轮**顺序跑**,证伪期间没有起过构建。

## 0. 基线(开工时,改动之前)

| 判据 | 结果 |
|---|---|
| `npm test` | `# tests 7425` · `# pass 7425` · `# fail 0` · EXIT=0 |
| `scripts/e2e-risk-band.ts` | EXIT=0 —— **11 组全绿**(这正是 N1 的问题:它改前就是绿的) |
| `scripts/e2e-risk-case.ts` | EXIT=0 —— 全绿(N3 同理) |

## 1. 四轮证伪(各一份 `.log`,末行 EXIT=1)

### F1 · 把产品 `computeScore` 改回「按条计分」→ `e2e-risk-band` 必须红

改法:`src/lib/riskProfile.ts:84` 的 `for (const s of worstByType.values()) kinds[s] += 1;`
临时换成 `for (const f of sig.openFlags) kinds[f.severity] += 1;`(去掉按类折叠)。

```
AssertionError [ERR_ASSERTION]: 同类型混合严重度算出 30 分,期望按类的 20 分 —— 按条计分会是 30 分
30 !== 20
    at main (scripts/e2e-risk-band.ts:158:14)
```

- **点名的正是新加的那一组**(⑧′ 同类型混合严重度),数值与手算一致:按类 20 / 按条 20+8+2=30。
- **另附(任务单要求)**:同一份日志里,原有的「同类同级 5 行」用例**仍然绿** ——
  `✓ ⑧同类同级 5 行:读侧折成一组 → 8 分 / 低档…`,证明它没被弄丢,
  同时**也再次复现了 N1 本身**:那一组在按条计分下照样通过。
- 留档:`F1-riskband.log`(末行 `EXIT=1`)

### F2 · 去掉 `raiseBehaviorCase` 条件更新里的 `status:'OPEN'` → `e2e-risk-case` 必须红

改法:`src/lib/risk.ts:114` 的 `where: { id: fresh.id, tenantId: args.tenantId, status: 'OPEN' }`
临时去掉 `status: 'OPEN'`。

```
✗ ③′结案与命中交错:这一次命中落在**新开的**案件上(共 2 行、未结 1 行) — 1 行 · 未结 0
✗ ③′被结掉的那一行「详情」没被这次命中覆盖 — 结案前 {"usd":150,…} → 此刻 {"usd":600,…}
✗ ③′被结掉的那一行「严重度」没被这次命中升级 — 结案前 MEDIUM → 此刻 HIGH
✗ ③′被结掉的那一行「最近一次命中」没被这次命中推进 — 结案前 …T16:01:04.157Z → 此刻 …T16:12:04.462Z
```

- **新补的三条各自点名、各自带证据**(结案前 → 此刻),这正是 N3 说「标签承诺了却没验」的那三格。
- **同一份日志里,原来那条 status / resolution 的断言仍然绿**
  (`✓ ③′被结掉的那一行没有被复活:状态与结论原样 — RESOLVED · e2e 交错结案`)
  —— 逐字复现了 N3 的结论:旧断言在这个注入下抓不到东西。
- 留档:`F2-riskcase.log`(末行 `EXIT=1`)

### F3 · 把新夹具的「不同严重度」改回同级 → 前置自检必须点名「区分度不足」

改法:`scripts/e2e-risk-band.ts:147` 的 `['HIGH','MEDIUM','MEDIUM','LOW','LOW']` 临时换成五个 `'HIGH'`。

```
AssertionError [ERR_ASSERTION]: 前置:区分度不足 —— 同一类型下只有 1 种严重度,按类与按条会算出同一个分
    at main (scripts/e2e-risk-band.ts:155:14)
```

- 这一条是纪律 ②⁶ 的落地:同级夹具下两个口径都算 20 分,**主断言会恒绿**;
  前置自检让它当场说出根因,而不是悄悄空转。
- 留档:`F3-riskband.log`(末行 `EXIT=1`)

### F4 · 数同类那一处:更新时不写 `detail` → `e2e-risk-case` ① 必须红

改法:`src/lib/risk.ts:118` 的 `detail: args.detail as Prisma.InputJsonValue,` 临时删掉。

```
✗ ①过窗更新会覆盖写详情(运营看到的是最近一次那笔 $200 的金额,不是新开那笔 $150)
  — {"usd":150,"amount":"15000","currency":"USD"}
```

- **全场只有这一条红**,点名准确。
- 关键在证据那一串:`{"usd":150,…}` —— **改之前那条断言写的是 `detail` 里含 `'150'`,
  而它在这个注入下恰好为真**,即旧写法在 F4 下是绿的。这就是这次数同类要修的东西。
- 留档:`F4-riskcase.log`(末行 `EXIT=1`)

## 2. 改完之后(收尾)

| 判据 | 结果 |
|---|---|
| `scripts/e2e-risk-band.ts` | EXIT=0 —— **12 组**(比基线多的一组 = 新加的 ⑧′) |
| `scripts/e2e-risk-case.ts` | EXIT=0 —— ③′ 由 3 条变 6 条 |
| `npm test` | `# tests 7425` · `# pass 7425` · `# fail 0` · EXIT=0(与基线同为 7425 —— 本单没加单测,E2E 不计入) |
| `npm run docs:check` | EXIT=0(`108 模型 / 211 路由 / 498 lib`) |
| `npm run typecheck` | **EXIT=2 · 66 条 —— 环境所致,与本单无关**,见下 |
| `git diff -- src/ prisma/` | **空**(四轮证伪的临时改动全部按字节备份还原) |

### typecheck 那一条红:是共享 Prisma client 过期,不是本单改的

**不许拿它当绿糊过去,也不能由我这边修** —— 子代理在 worktree 里**绝不许跑 `prisma generate`**
(`node_modules` 是沿目录向上解析到**主工作树**那一份,重新生成会把所有并行会话共用的 client
改成我这个分支的形状)。如实交底:

- 66 条**全部**是 Prisma client 形状错(`promoApplication` 不存在 · `TenantVendorImage.categoryId` ·
  `LoginEvent.baseline` · 游戏分类 / 厂商那几处),落在 `src/lib/promoApplications.ts` ·
  `promoPlayerContext.ts` · `gameCategories.ts` · `gameVendors.ts` 等 **15 个我一行没碰的文件**里;
  **我改的两个脚本一条报错都没有**(`grep -c 'e2e-risk-band\|e2e-risk-case'` = 0)。
- 取证:主树 `node_modules/.prisma/client/index.d.ts` 里 `promoApplication` 出现 **0 次**,
  其内嵌 schema 与本分支 `prisma/schema.prisma` 差 **538** 行 —— 生成时间 09-20 14:32,
  早于本分支的 schema。
- **直接证明它是既有的**:把两个脚本按字节备份临时退回基线版本(`b2945800`)再跑一次
  `npm run typecheck` —— 同样 `EXIT=2`、同样 **66** 条,两份报错清单 `diff` **差 0 行**。
  随后按备份恢复(恢复命令里没有 `git`)。
- 处置:交给指挥官在合并侧解决(主树 `npx prisma generate` 跟上 `origin/master` 的 schema)。

## 3. 数同类结论(任务单第 3 项)

扫描面 = 本战役(提交说明含「风控与审计整改」)批 1 / 批 2 动过的 `scripts/` 与 `test/`,
以风控 / 审批 / 人工入账 / 放松管控为主;判据是**「标签 / 注释承诺的东西,断言有没有验」**。

| 处 | 结论 |
|---|---|
| `e2e-risk-case` ①「过窗更新会覆盖写详情」 | **同形,已修**(见 F4)。原断言是 `detail` 含 `'150'`,而新开那笔本来就是 $150 —— 覆盖与不覆盖逐字节同值。改成过窗那注打 $200 并断言「含 200 且不含 150」 |
| `e2e-risk-case` ③「已结的那个不被复活、也不被覆盖写」 | **不是同形,不改**。它断了 `lastHitAt === null`,而那条更新语句**每次都会写 `lastHitAt`** —— 任何覆盖都必然让它非空,所以「不被覆盖写」是真的被验着的。③′ 之所以不能照搬,是那一行的 `lastHitAt` 已被 `ageCase` 写过,拿不到「恒为空」这个探针 |
| `e2e-risk-case` ①②④⑤⑥⑦ 其余各条 | 逐条核过,标签里的每个承诺在条件里都有对应项 |
| `e2e-audit-same-tx` ⑤g「抛错、订单状态不变、余额不动」 | 三个承诺三项断言(`INJECTED` · `status==='CREATED'` · `balance()===balC`),对得上 |
| `e2e-audit-same-tx-t19` ⑥b「期次状态不变、注单仍待结、一分钱没退、没多出分录」 | 四个承诺四项断言,对得上 |
| `e2e-approvals`「六合彩没有被并入(reviewedBy / reviewersRequired 原样还在)」 | 两列各断一次,对得上 |
| `riskScoreByCase` / `riskBandDualRead` / `riskCaseModel` / `riskCasePage` / `riskDedupeSpec` | 用例名逐条核过,没有「承诺多于断言」的。其中两条本身就是在防这个形态(`riskCasePage` ⑤「进**返回体**,不是『文件里出现过这个字段名』」· `riskBandDualRead` ②-5「两处各一条:合并成一条时删掉一处照样绿」) |

**没有为了让谁变绿去动产品代码**;也没有发现「要靠改产品才能绿」的项。
