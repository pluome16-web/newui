# TS1 · 批 3 / 批 5 的两张新表(只做 schema 与登记,不写业务代码)

> 战役「风控与审计整改」批 3(T36)与批 5(T51)共用的 schema 单,PO 2026-09-20 批两份 PRD(台账 D-364)。派单模式:自动。档位 **C**(新增 schema 模型)。**含 schema,单独成单:合入后由指挥官统一 `prisma generate` + 两库 `db push`,之后才派 T36 / T51 的代码单。** 受战役附加约束 3 管。
> 规格(**定稿冻结,只读**):`docs/prd/2026-09-20-operator-account-security.md` §3.2 与 §5 / §6(`OperatorLoginEvent`)· `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.2 与 §5 / §6(黑名单表)。

## 1. 背景

两张新表,各服务一件事,但都要先落库(否则后面的代码单在类型层就过不了):

1. **`OperatorLoginEvent`**(T36 ②「陌生设备登录提醒」):与玩家侧 `LoginEvent` 同形的租户侧子集,记后台操作员每次登录的设备 / 国家 / 脱敏 IP 与判定结果。**存储另建的理由**(PRD 批 3 §0):玩家表 `LoginEvent` 的 `userId` / `tenantId` 非空且挂玩家外键,装不下操作员。
2. **收款地址黑名单表**(T51,建议名 `BlockedWithdrawalAddress`,名字你定,回报里写明):租户内的一张五六列小表,「在表里 = 被拉黑,删行 = 移除」,无到期、无状态列。

**本单只做:** 两个 model + 上报捕获登记 + 文档 + 一条 schema 守卫。**不写任何业务代码**(那是 T36 / T51 的事);表现在**没有消费方是预期的**(消费方在后面两张单,同批交付纪律由那两张单承担;本单在回报里如实写「本单交付的是先落库的一半」)。

## 2. 范围

### 做

1. `prisma/schema.prisma` 新增两个 model,**照现有先例写**(先读 `model LoginEvent` 与 `model WithdrawalAddress` 的写法、索引、注释风格与关系写法):
   - **`OperatorLoginEvent`**:`id` · `tenantId`(**非空**,外键到 Tenant)· `operatorId`(外键到 Operator,**级联删除**)· `deviceHash` · `deviceLabel` · `country`(可空)· `ipMasked` · `newDevice`(布尔)· `newCountry`(布尔)· `notifiedAt`(可空)· `createdAt`;索引 `(operatorId, createdAt)`,另按租户清理保留期需要的索引(参照 `LoginEvent` 的清理查询用什么索引)。**不存原始 IP、不存 UA 原文**(只存归一化后的设备标签)。字段类型与 `LoginEvent` 对应列**保持一致**(同一份 `loginDeviceSpec` 判定函数的入参会同时喂两张表)。
   - **黑名单表**:`id` · `tenantId`(非空,外键)· `family`(网络族,**类型与 `WithdrawalAddress.family` 一致**)· `address`(规范化后的地址,规范化规则由 T51 代码单定,这里只写注释说明「存规范化后」)· `reason`(必填字符串)· `createdById`(操作员 id;是否加外键照 `WithdrawalAddress` 里 `createdBy` 类字段的先例)· `createdAt`;**唯一键 `(tenantId, family, address)`**;索引 `(tenantId)`。**无到期列、无状态列。**
   - 每个 model 与每个非显然字段都写**行内注释**(语义、谁写谁读、「T36 / T51 消费」)。
2. **上报捕获登记**(`src/lib/reporting.ts`,先读 `test/capture.test.ts` 与文件里两个集合的注释):`OperatorLoginEvent` → **EXCLUDED**(设备指纹 + 地理,不离开租户服务器,同 `LoginEvent`);黑名单表 → **INCLUDED**(照 `WithdrawalAddress` 先例)。**注意 `capture.test.ts` 只判「不在任一集合即红 / 同时在两个集合即红」,选错集合它不会红** —— 回报 ② 里逐个写明你选了哪个、依据是什么。
3. **数同类**:凡是**枚举了带 `tenantId` 的表**的地方,核对 `LoginEvent` / `WithdrawalAddress` 各在哪些地方出现,新表是否也要在同处出现:租户删除 / 夹具清理(`scripts/e2eFixture.ts` 之类的租户级联清理)· `test/tenantScopeGuard.test.ts` 与相关守卫的表清单 · `docs/data-model.md` · `docs/architecture.md` 若列了模型字段 · `prisma/CLAUDE.md`。逐处写进回报 ②(取数命令 + 结论);**该同步的同步,不该的写明为什么不该**。
4. **一条 schema 守卫**(新测试文件,如 `test/twoNewTablesSchema.test.ts`):读 `prisma/schema.prisma`,断言 ① `OperatorLoginEvent` 有 `tenantId` 非空、`operatorId` 关系带级联、`@@index([operatorId, createdAt])` ② 黑名单表有 `@@unique([tenantId, family, address])`、没有到期 / 状态列 ③ 两张表在 `reporting.ts` 各自落在约定的集合。**两个方向都要断**:拿掉修复必红 · 正常样例必绿(**构造一份缺一项的 schema 文本喂守卫,证明它会红**;不依赖仓库当前内容)。用 `test/sliceAt.ts` 的 `regionFrom` 切 model 段,**锚点丢了要炸,不许切出空串继续跑**(纪律 ②ᵃ)。
5. `docs/data-model.md`(两个 model 的说明行 + `npm run docs:sync` 产物)。

### 明确不做

- **不写**任何 `src/` 业务代码(`recordOperatorLogin` · 黑名单增删接口 · 提现闸 · UI 一律不做);不加权限;不建定时任务;不改清理任务(T36 代码单扩表)。
- **不跑** `prisma db push` / `prisma generate` / `npm run build`(尾注硬规矩)。在回报第 ① 段写明「schema 有改动,等指挥官合并后统一 generate + 两库 push」。单测里若需要新模型的类型,用 `as` 断言过渡并注明(本单守卫读文本,不需要)。
- 不改 PRD、不改 `.claude/rules/`、不写 CHANGELOG。

## 3. 交付物与取证

- `prisma/schema.prisma`(仅这两个 model)· `src/lib/reporting.ts`(仅两条登记)· `test/twoNewTablesSchema.test.ts`(新)· `docs/data-model.md` · 数同类需要同步的文件 · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/ts1/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → `docs/data-model.md` / `docs/architecture.md` / `prisma/CLAUDE.md` | ✅ `data-model.md`;`architecture.md` 若写了同类模型清单则同步,没写不动;`prisma/CLAUDE.md` 不涉及 | |
| 流程 / 状态 / 功能清单 / `features.gen.py` | ❌ | 消费方在 T36 / T51,由它们回写 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(以你开工时的 master 为准)

```
$ git diff HEAD --stat -- prisma/schema.prisma       ← 空 = 没有别人在途的 schema 改动(开工前与提交前各核一次)
$ grep -n "model LoginEvent" -A32 prisma/schema.prisma          ← 先例
$ grep -n "model WithdrawalAddress" -A25 prisma/schema.prisma   ← 先例
$ grep -n "LoginEvent\|WithdrawalAddress" src/lib/reporting.ts   ← 两个集合里各自的先例
$ grep -rn "loginEvent\|LoginEvent" scripts/e2eFixture.ts test/tenantScopeGuard.test.ts docs/data-model.md | head
```

## 4. 完成判据

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`;回报给新旧总数并解释差值(新增你的守卫文件的条数,逐条列出)。

### 行为
1. `npm run typecheck`(注意:**没有 generate,这一步只证明你没在代码里引用新模型**)· `npm test` · `npm run docs:check` 末行 `EXIT=0`。
2. **验证「纯加表」**(不 push,只预览):在**不改共享库**的前提下,用 `prisma migrate diff --from-schema-datamodel <改前 schema 文件副本> --to-schema-datamodel prisma/schema.prisma --script` 输出,证明**只有两条 `CREATE TABLE`(及其索引 / 外键)**,没有 `ALTER` / `DROP`(粘贴原文)。
3. `capture.test.ts` 绿,且回报写明两个集合的选择与依据。
4. 数同类逐处结论。

### 证伪(≥ 4 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑)
- F1 去掉 `OperatorLoginEvent` 的 `@@index([operatorId, createdAt])` → 守卫红并点名该索引。
- F2 去掉黑名单表的 `@@unique([tenantId, family, address])` → 守卫红并点名。
- F3 把 `OperatorLoginEvent` 挪进 INCLUDED 集合(或黑名单表挪进 EXCLUDED)→ 你的守卫红并点名集合选择(证明这一处「选错不会红」的盲区被你补上了)。
- F4 给黑名单表加一个到期列 → 守卫红并点名「无到期 / 状态列」。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

## 5. 文件触碰面

- 写:`prisma/schema.prisma`(仅两个 model)· `src/lib/reporting.ts`(仅两条登记)· `test/twoNewTablesSchema.test.ts` · `docs/data-model.md` · 数同类里确认要同步的文件 · `docs/campaigns/2026-09-18-风控与审计整改/verify/ts1/`
- **不碰**:`src/` 其它任何文件 · `prisma/` schema 以外任何文件 · `docs/CHANGELOG.md` · `docs/roadmap.md` · `.claude/rules/` · `docs/prd/`。
- 开工前逐份 `git status` 查你要写的每个文件有没有别人的在途改动,有就不碰并退回指挥官。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `-A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 敏感目录 `prisma/` 有本地 `CLAUDE.md`,先读。读 `.claude/rules/multi-tenant-isolation.md`(新表所有将来的查询都要带租户条件;本单不写查询)与 `change-discipline.md` 里「守卫恒真 / 至少一处 ≠ 每一处 / 证伪红了也要看为什么」。
- **两张表都不许存原始 IP 与 UA 原文**;不存任何密钥。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里不要手写计数;判绿只认 `; echo EXIT=$?`。zsh 通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。回报第 ③ 段有范围 / 口径 / 与既有冲突 / 真金类问题:选择题 + 推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验;含 schema:**合并后由指挥官** `git diff HEAD~1 -- prisma/schema.prisma` 确认只有本单改动 → `npx prisma generate` → 两库 `db push`(不带 `--accept-data-loss`)→ 回合并验证目录再跑 `npm run typecheck` 与 `npm test` → 才派 T36 / T51 代码单。
