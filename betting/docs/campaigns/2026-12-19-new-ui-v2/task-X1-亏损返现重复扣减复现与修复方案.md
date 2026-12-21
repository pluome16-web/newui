# X1 · 亏损返现「同一笔奖金扣两次」复现 + 修复方案(第一段:复现与 PRD · C 档 · T2)

> **本战役范围外**的真金单,PO 2026-12-19 在另一会话写「1 先复现再修」(选 A:开修复单,先在测试库复现,确认了再修)转来,台账 D-686。
> 派单模式:自动(协议 §8)。来源:P4b 摸底 `docs/campaigns/2026-12-19-new-ui-v2/rewards-credit-map-P4b.md` §6 第 3 条。
> **分两段**:本段只复现 + 写 PRD(CLAUDE.md:C 档 PRD 审完才许动手);PO 批 PRD 后指挥官另派第二段改代码。**本段不改任何 `src/` 文件。**

## 1. 背景

亏损返现(以及所有吃 `netLossByUser` 的地方)算净亏的公式是:**(投注 − 派彩)− 同期已领取返水 − 同期已发放的活动奖金**。活动奖金分两项扣:②a 活动**现金**(`RewardGrant`,`primitive = creditCash.grant`,`ruleId` 非空)与 ②b 活动**锁定奖金**(`BonusGrant`,`ruleId` 非空、`status ∈ {ACTIVE, COMPLETED}`)。`docs/flows.md` 写着「现金与锁定分两条查、互不重叠」。

而周期返现的**现金档**发放(`src/lib/promoGrantCore.ts` 约 `:150` 起)在写 `creditCash.grant` 那条 `RewardGrant` 之后,**又写了一条占位 `BonusGrant`**(`status = COMPLETED`、`ruleId` 非空、`sourceType = 'cashback'`,约 `:170-180`;注释说明是为了跨路径幂等锚)。这一笔同时满足 ②a 与 ②b 的条件 → **在下一个窗口的净亏里被扣两次** → 玩家下一期返现少发,零报错。指挥官只读代码确认了两处写入与两项扣减都在(`src/lib/cashback.ts` `netLossByUser`),**没有实测**。

## 2. 范围 + 明确不做

做:
1. **复现(先证明问题真实存在)**:在一次性私有库 `betting_test_x1`(见第 6 节)上,用自建租户 + 一个玩家 + 一条「周期亏损返现、现金发放」规则,走**真实发放入口**发一期返现现金,再对下一期窗口调 `netLossByUser`,贴三个数:毛净亏、②a 扣了多少、②b 扣了多少。期望(若问题属实):同一笔金额在 ②a、②b 各出现一次。同时贴库里那一笔的 `RewardGrant` 与 `BonusGrant` 两行(只贴 id 前 8 位、primitive / status / ruleId 是否非空 / sourceType / amountCents / createdAt)。
2. **数同类**:除周期返现现金档外,还有谁写「`ruleId` 非空 + 状态 ACTIVE/COMPLETED」的 `BonusGrant`,同时也写 `creditCash.grant` 的 `RewardGrant`?(`cashback.ts` 的 CASH 分支、旧路径、其它活动类型)逐个列「文件:行号 · 是否重叠」。反方向也查一遍:有没有只写 `BonusGrant` 而 `RewardGrant` 是 `grantLockedBonus` 的(那是 flows.md 说的「不重叠」的正常情况,作对照)。
3. **影响面**:`netLossByUser` 的每个消费方(flows.md 写「五个消费方」,自己 grep 数)逐个写:吃到重复扣减后**行为怎么变**(发钱少了 / 门槛判错 / 只是展示数偏小)。哪几个是真金。
4. **存量估计**:不连生产。只说明「要知道生产上已经少发了多少,需要跑哪条只读 SQL」(写出 SQL 草稿,按租户 + 期次汇总被重复扣的金额),不执行。
5. **写 PRD**:`docs/prd/2026-12-19-cashback-double-deduct.md`,照 `docs/prd/_template.md`,至少含:问题与复现证据 · 根因 · 修法候选 ≥ 2 个(例:② b 排除 `sourceType='cashback'` 的占位行 / ②a 与 ②b 改为按发放键去重 / 占位行改用不被 ②b 命中的状态)各自的利弊与「改了之后哪些既有守卫或 E2E 会变」· 推荐项 · **已少发的存量要不要补、怎么补**(这一条是 PO 的,写成选择题)· `docs/flows.md` 那句「互不重叠」怎么改 · 回归计划(哪条 E2E 钉住「同一笔只扣一次」,含证伪设计)。PRD 写完跑一次 `/prd-review` 自审(`.claude/skills/prd-review/`),结论贴进 PRD 尾部。

不做:改任何 `src/` · `test/` · `scripts/`(复现脚本放 `.tmp-X1/`,不入库)· `prisma/` · `docs/flows.md`(PRD 里写怎么改,第二段再改)· 连生产库或 `betting` 库 · 替 PO 定「存量补不补」。

## 3. 交付物

- `docs/prd/2026-12-19-cashback-double-deduct.md`(PRD,状态写「待 PO 审」)
- `docs/campaigns/2026-12-19-new-ui-v2/verify/X1/repro.md`(复现关键行原文 + 数同类表 + 消费方影响表)

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 业务流程 / 账本副作用 → `docs/flows.md` | ❌ | 本段不改;PRD 写明第二段怎么改那一句「互不重叠」 |
| 充提 / 账本 / 隔离逻辑 → `flows.md` + rules | ❌ | 本段零代码 |
| 动了发放规则 / 活动展示口径 → 打开 `/promotions` 看一眼 | ❌ | 本段不改口径;第二段要 |
| 玩家可见口径 → `knowledge-base-player.md` | ❌ | 同上 |
| `docs/CHANGELOG.md` | ❌ | 第二段写 |

## 4. 完成判据

**档位 C · T2**(理由:真金,发钱口径,多个消费方)。基线 `# tests` = 9706(指挥官在 `ebc26ad` 合并树实测);本段零代码改动,`typecheck` / `npm test` 免跑,收尾 `npm run docs:check` 一次。已知红 17 条同 T08 卡,本单不碰 `.claude/`。

先证明测量工具是对的:
- 复现脚本先跑一个**对照组**:同一租户、同一玩家,改发**锁定奖金**档(`grantLockedBonus`)一期,下一期 `netLossByUser` 里那笔只应被扣一次(②b 有、②a 无)—— 对照组扣一次、实验组扣两次,才算复现成立;两组都扣两次或都扣一次,说明脚本自己有问题,停下报。
- 扣减金额要从 `netLossByUser` 的真实返回值反推(毛额 − 返回值),不许在脚本里自己再算一遍 ②a / ②b 当证据(那是替被测代码做事);②a / ②b 分项只作辅助,用与代码**不同**的写法(直接 SQL)各查一次。
- 若复现**不成立**(只扣一次):停下报,贴两组原文,PRD 不写。

证伪:本段不装守卫。

## 5. 文件触碰面

- 写:`docs/prd/2026-12-19-cashback-double-deduct.md` · `docs/campaigns/2026-12-19-new-ui-v2/verify/X1/repro.md`
- 只读:全仓
- **不碰** `src/` · `test/` · `scripts/` · `prisma/` · `.claude/` · 其余 `docs/`
- **敏感目录**:`src/lib/`(只读;读一遍 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`)
- 端口:不起服务。

## 6. 规矩摘要

- 数据库:**一次性私有库 `betting_test_x1`**,不用共享 `betting_test`(复现要跨两个周期窗口、要控制时间,别和别人的数据混)。建库:管理连接 `CREATE DATABASE betting_test_x1` → 属主改成 `.env` 里 `DATABASE_URL` 那个用户 → 在你的 worktree 里 `DATABASE_URL=<私有库地址> npx prisma db push --skip-generate`(**必须** `--skip-generate`,不许动共享 Prisma 客户端);跑完 `DROP DATABASE betting_test_x1`,回报贴删后 `select datname from pg_database where datname like 'betting_test%'`。名字以 `betting_test_` 开头的其它库都不是你的,不许碰。**5432 不通就停下报,不许启动或停止任何 Postgres 簇。**
- 复现脚本通过 `scripts/withTestEnv.mjs` 或显式 `DATABASE_URL` 跑,**不读、不打印 `.env` 的值**;私有库地址在脚本里拼,别打印整条连接串。
- 只 `git add` 那两个文件;add + 校验 + commit 写在同一条命令里。`.tmp-X1/` 不入库。
- 文档写给产品负责人:PRD 开头两句用业务语言说「玩家少拿了什么、什么时候开始、大概多少(只说算法,不编数)」。
- 「存量补不补」「从哪天起算」是 PO 的,写成选择题 + 推荐,不许在 PRD 里写成已定。

## 7. 验收方式

指挥官核:两个文件 · 对照组 / 实验组原文 · 数同类表抽 2 行回读 · 私有库已删。复现成立 → 指挥官把 PRD 交 PO 审(HS);PO 批后派第二段(改 `cashback.ts` 或发放侧 + E2E + `flows.md`)。
