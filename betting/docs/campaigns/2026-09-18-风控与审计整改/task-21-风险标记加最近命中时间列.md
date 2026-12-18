# T21 · `RiskFlag` 加「最近命中时间」一列 + 补全 `type` 注释(批 2 唯一含 schema 的一张单)

> 战役「风控与审计整改」批 2(风控案件模型)第一张。派单模式:自动。档位 **C**(新增 schema 字段)。受战役附加约束 3 管。**含 schema,单独一批:不与任何别的任务同批 spawn;合入后由指挥官统一 `prisma generate` + 两库 `db push`,你不许跑。**
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-risk-case-model.md` §3.1「案件累加」、§5 第一条「数据模型」(PO 2026-09-19 批;台账 D-343 / D-344 / D-345)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。**
> **指挥官的排布(与 PRD §5 任务表略有不同,等价)**:PRD 把「类型种类登记(行为型 / 事件型)」列在 T21;它的**消费方在 T22**(`raiseFlag` 按它分派),为免「登记了没人读」的假配置面,登记表挪进 T22 一起做。本单只做 schema 与注释。

## 1. 背景

批 2 把「行为型」风控标记(大额投注 · 高频投注 · 大额充值 · 充值高频 · 大额提现 · 异常提现 · 过账套现 · 多账户关联 · 对冲下注)改成「同一玩家同一类只有一个未结案件,反复命中只更新最近命中时间与详情」。案件沿用 `RiskFlag` 表(`prisma/schema.prisma` `model RiskFlag`),**只需要加一个列**记录最近一次命中时间(10 分钟写入节流的判据、告警页「持续」列的读源)。不建新表、不加唯一约束、不加命中次数(复审已去掉,见 PRD §3.1「写入节流」)。

另有一处既有缺陷(盘点 F2):`RiskFlag.type` 的行内注释只写了 4 种类型(`large_bet | large_withdrawal | bet_velocity | rapid_withdrawal`),而实际会写入该列的有 19 种。

## 2. 范围 + 明确不做

### 做

1. `prisma/schema.prisma` 的 `model RiskFlag` 加 **`lastHitAt DateTime?`**(可空,**不给默认值**:存量行不回填,读侧回落到 `createdAt`;事件型永远为空)。行内注释写清语义:「案件最近一次命中时间;只有行为型案件累加时才写;空 = 从未累加过(新开时也为空,读侧回落 `createdAt`)」。
2. **补全 `type` 的行内注释**:列出全部可写入该列的类型(取自 `src/lib/riskTypeLabels.ts` 的 `RISK_TYPE_LABELS`,**排除只作提现复核原因、不建风控标记的 `high_risk_user`**,该文件对它有注释)。并在 model 上方注释里用两三句话写明案件语义:「行为型 9 种同一玩家同一类只有一个未结案件(应用层 advisory 锁保证,无数据库唯一约束);事件型每条对应一笔单 / 一个事件」。行为型 / 事件型的具体清单**以 PRD §3.1 为准**,注释里写 PRD 指针即可,不要在 schema 里再抄一份清单(会漂)。
3. `docs/data-model.md` 里 `RiskFlag` 的两处描述(约 `:43` 与表格 `:163` 附近)同步:加 `lastHitAt`,`type` 描述改成「见 `riskTypeLabels.ts`」。**先 `git status` 查 `docs/data-model.md` 有无别人在途改动**。跑 `npm run docs:sync` 与 `npm run docs:check`(AUTO 清单块由生成器管,别手写)。
4. **一条守卫**(新测试文件,如 `test/riskFlagSchemaComment.test.ts`):读 `prisma/schema.prisma` 的 `model RiskFlag` 段,断言 ① 有 `lastHitAt DateTime?` ② `type` 行的注释里出现 `RISK_TYPE_LABELS` 的**每一个键**(`high_risk_user` 除外,写在守卫头部并说明理由)—— 以后新增一种告警类型没补注释即红(这正是 F2 这类漂移的机器判据,纪律 ②「知识必须落到会红的东西上」)。**切片要用 `test/sliceAt.ts` 的 `regionFrom`**(取不到 model 段要炸,不许返回空串继续跑,纪律 ②ᵃ)。

### 明确不做

- **不跑** `prisma db push` / `prisma generate` / `npm run build`(尾注硬规矩);在回报第 ① 段写明「schema 有改动,等指挥官合并后统一 generate + 两库 push」。
- 不加唯一约束、不加索引、不加 `hitCount`、不建新表、不动其它模型;不改任何 `src/` 代码(读写 `lastHitAt` 是 T22 / T24 的事,此时 Prisma 客户端里还没有这个字段,**代码里引用它会编译不过,别引用**)。
- 不做类型种类登记(T22)。

## 3. 交付物与取证

- `prisma/schema.prisma`(仅 `model RiskFlag`)· `docs/data-model.md`(仅 `RiskFlag` 两处 + `docs:sync` 产物)· `test/riskFlagSchemaComment.test.ts`(新)· 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t21/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema → `docs/data-model.md` / `docs/architecture.md` / `prisma/CLAUDE.md` | ✅ `data-model.md`;`architecture.md` 若写了 `RiskFlag` 字段清单同步,没写不动;`prisma/CLAUDE.md` 不涉及 | |
| 其余各行(flows / modules / 功能状态 / 功能清单 / handover / 规则) | ❌ | 无新流程、无新模块(`test/` 不进 modules)、无新功能、无运维动作 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `46b098fe`,2026-09-19,指挥官核过)

```
$ sed -n 1177,1197p prisma/schema.prisma          ← model RiskFlag:type 注释只写 4 种;无 lastHitAt
$ grep -n "RISK_TYPE_LABELS = {" -A40 src/lib/riskTypeLabels.ts | grep "^\S*[0-9]*-  [a-z_\[]"   ← 全部类型键(20 个含 high_risk_user)
$ sed -n 43p docs/data-model.md ; sed -n 163p docs/data-model.md                 ← RiskFlag 的两处描述
$ git diff HEAD --stat -- prisma/schema.prisma    ← 空 = 没有别人在途的 schema 改动(开工前与提交前各核一次)
```

## 4. 完成判据

### 先证明测量工具是对的
- 新守卫**两个方向都要断**:拿掉修复必红 · 正常样例必绿(**构造一份缺一个类型的 schema 文本喂守卫,证明它会红**;不依赖仓库当前内容)。
- 回报给出新旧 `# tests` 总数(基线以你开工时实测为准)并解释差值。

### 行为
1. `model RiskFlag` 有 `lastHitAt DateTime?`(无默认值、无 `@unique` / `@@index` 改动);`git diff` 该文件只动 `RiskFlag` 一个 model。
2. `type` 注释含全部 19 种可写入类型,不含 `high_risk_user`;守卫绿。
3. `npm run docs:sync` / `docs:check` 绿;`data-model.md` 的 `RiskFlag` 两处已同步。
4. `npm run typecheck`(注意:**没有 generate,这一步只证明你没在代码里引用新字段**)· `npm test` · `npm run docs:check` 末行 `EXIT=0`。
5. **验证「纯加列」**(不 push,只预览):在**不改共享库**的前提下,用 `prisma migrate diff --from-schema-datamodel <改前 schema 文件> --to-schema-datamodel prisma/schema.prisma --script` 输出只有一条 `ALTER TABLE "RiskFlag" ADD COLUMN "lastHitAt" TIMESTAMP(3)`(改前 schema 用 `git show 46b098fe:prisma/schema.prisma` 存到你 worktree 里的临时文件;该命令只读文件、不连库)。输出存进留档。

### 证伪(≥ 3 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;证伪一律顺序跑)
- F1 从 `type` 注释里删掉一个类型名 → 守卫红并点名该类型 · F2 删掉 `lastHitAt` 行 → 守卫红 · F3 给 `lastHitAt` 加上默认值 `@default(now())` → 守卫红(它要求无默认值:存量行回落 `createdAt` 的语义依赖「空」)。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);不红时先问用例走到了吗(纪律 ②‴)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`。

## 5. 文件触碰面

- 写:`prisma/schema.prisma`(仅 `model RiskFlag`)· `docs/data-model.md`(仅 `RiskFlag` 两处 + `docs:sync` 产物)· `test/riskFlagSchemaComment.test.ts` · `docs/campaigns/2026-09-18-风控与审计整改/verify/t21/`
- **不碰**:`src/` 下任何文件 · `prisma/` 下 schema 以外任何文件 · `docs/CHANGELOG.md` · `docs/roadmap.md` · `.claude/rules/`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`prisma db push` / `prisma generate` / `npm run build` 绝不许跑**(共享 `node_modules` 与两个共享数据库)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验;含 schema:**合并后由指挥官** `git diff HEAD~1 -- prisma/schema.prisma` 确认只有本单改动 → `npx prisma generate` → 两库 `db push`(不带 `--accept-data-loss`)→ 回合并验证目录再跑一次 typecheck 与 `npm test` → 再派依赖它的 T22。
- 批 2 关卡验收(G2)会把本单纳入回看范围。
