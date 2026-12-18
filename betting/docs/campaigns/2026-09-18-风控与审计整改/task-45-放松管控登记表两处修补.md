# T45 · 「放松管控」登记表两处修补:布尔值不再被脱敏成 `***` · 有效值展示单位与登记单位对齐

> 战役「风控与审计整改」收口修补(T41 子代理发现,台账 D-380 记为待办;D-372 验证分档 **T2 档**:B 档、不动钱的单层修补,但**改的是审计与放松判定的展示口径,要小心别漏敏感值**)。派单模式:自动(D-373)。模型 Sonnet 5。受战役附加约束 3 管。**PRD 免**。

## 1. 背景(业务语言)

`src/lib/configAudit.ts` 是「放松管控」登记表:每个资金闸有中文名、放松方向、有效值取法;审计页和放松判定的摘要都靠它把「改前 → 改后」写成人话。T41 做总览页时发现两处缺陷(只读发现、没改):

1. **敏感词脱敏误伤布尔值**:`fmtValue`(约 364 行)按**路径末段**含 `secret|password|token|…` 就一律显示 `***`。「提现要求支付密码」的路径是 `withdrawal.requirePaymentPassword`,末段含 `password`,于是审计里改这道保护开关,记成 `*** → ***`——**看不出到底是开了还是关了**。布尔值不可能是密钥,不该脱敏。
2. **展示单位不一致**:`deposit.manualCreditMaxUsd`(约 215 行)登记 `fmt: 'usd'`(配置里存的是美元),但它的 `eff`(有效值取法)返回的是**分**。审计只拿有效值做比较所以没暴露,一旦把有效值按 `fmt` 展示就差 100 倍。T41 的 `src/lib/riskPolicySpec.ts` 里用一张 `EFF_DISPLAY_FMT` 表绕开了它。

## 2. 范围

1. **`fmtValue` 的脱敏只对「可能是密钥的值」生效**:布尔值(开 / 关)**不脱敏**,正常渲染成「开」「关」。**不许因此泄漏真密钥**:字符串 / 对象 / 数组值的敏感键**仍必须**显示 `***`(出款密钥、xpub、token 等都是字符串)。数字值的处理由你按「不泄漏」原则判断并在回报里写明(我的倾向:**数字保持脱敏,除非该路径是登记表里的 `GateSpec`**——登记过的闸按构造就不是密钥,其数值本来就要展示;若你的实现更简单更安全,回报里写「我选了 X,因为 Y」)。
   - **守卫两个方向都要断**(用真实数据形状喂 `fmtValue` 与放松判定摘要,不只 grep 源码):`withdrawal.requirePaymentPassword` 的 `true → false` 显示「开 → 关」;真敏感键(如 `custody.xpub`、任一含 `secret` / `token` 的字符串值)仍是 `***`;**遍历现有 `SENSITIVE` 词表的每一个词各构造一条字符串值路径**,断言全部仍脱敏(防有人改词表 / 改条件时静默漏掉一类)。
   - 检查调用方:`grep -rn "fmtValue" src` —— 审计写入、放松判定的 `from` / `to`、T31 的详情渲染是否各自另做了一遍脱敏或另有绕过;**口径只有一份**(都走 `fmtValue`),发现第二份就并回来。
2. **有效值展示单位与登记单位对齐**:给 `GateSpec` 一个**显式**的有效值展示格式(如可选字段 `effFmt?: Fmt`,缺省 = `fmt`),`deposit.manualCreditMaxUsd` 设 `effFmt: 'usdCents'`(其 `eff` 返回分);**逐个核对所有 `GATES` 里 `fmt` 为 `usd` / `usdCents` 的项**,凡 `eff` 单位与 `fmt` 不一致的都设对(先数一遍:`grep -n "fmt: 'usd'" src/lib/configAudit.ts`;不要只修 `manualCreditMaxUsd` 一个)。然后**删掉 T41 里的绕开**:`src/lib/riskPolicySpec.ts` 的 `EFF_DISPLAY_FMT` 改为直接读 `gate.effFmt ?? gate.fmt`(该文件其它逻辑不动,总览页显示应与改前**完全一致**——T41 已核过每项数值)。
   - **不变量守卫**(这是本单的核心,防同类再漏):对每个 `fmt` 为 `usd` / `usdCents` 的 `GateSpec`,用**同一个显式数值**构造配置(原始值按 `fmt` 的单位写入路径:USD 类写 `1234`,分类写 `123400`),断言「按 `fmt` 展示原始值」与「按 `effFmt ?? fmt` 展示 `eff(config)`」**逐字相同**;拿掉某项的 `effFmt` 必红并点名该路径。缺省值 / 「不限(`Infinity`)」等特殊态另有各自展示,守卫只覆盖「显式具体数」这一态并写明。
3. **数同类**:`grep -rn "Infinity" src/lib/configAudit.ts src/lib/controlWeakening.ts` 与展示路径,确认「不限」等特殊有效值仍能正常展示;放松判定 `controlWeakening` 的比较逻辑**只读、不改**(它按有效值比,不受展示格式影响;用一条既有单测证明改前改后放松判定输出不变)。

### 明确不做
- 不改放松方向 / 有效值取法 / 任何闸的判定语义 · 不改 `controlWeakening` 比较逻辑 · 不动审计写入语义 · 不新增权限 / 配置项 / schema · 不新增页面。

## 3. 交付物与取证

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 改流程 / 状态 → `docs/flows.md` · `docs/product-architecture.md` | ❌(如无口径变化则不写;若 flows 里有「审计里敏感值一律 `***`」这类说法,核一下是否要改成「非布尔的敏感值」,**flows.md 现在 284 KiB,别写长**) | |
| 新增模块 → `docs/modules.md` | ❌ 无新文件则不动;有则由 `npm run docs:sync` 处理 | |
| 已实现功能 → `docs/features.gen.py` | ❌ | 无新功能 |
| `docs/change-map.md`(「新增一道闸」连带项) | ✅ 若那里写了 `GateSpec` 必填项,补一句 `effFmt` 何时要写 | |
| schema / 玩家侧 / 部署 | ❌ | 无 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(以你开工时的 master 为准)

```
$ sed -n 60,130p src/lib/configAudit.ts                    ← GateSpec
$ sed -n 340,392p src/lib/configAudit.ts                   ← SENSITIVE / fmtValue
$ grep -n "fmt: 'usd" src/lib/configAudit.ts               ← 所有美元 / 分类闸
$ grep -rn "fmtValue\|EFF_DISPLAY_FMT" src --include='*.ts' --include='*.tsx'
$ sed -n 150,200p src/lib/riskPolicySpec.ts                ← T41 的绕开
```

## 4. 完成判据(T2 档)

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`(应 0 红);回报给新旧总数并解释差值(新增测试条数逐个列出)。
- 单位不变量守卫 **必须先在「未修」的代码上红过一次**(在你自己的 worktree 里,改前先写守卫、跑一次看它对 `manualCreditMaxUsd` 红并点名,再修)——证明它能抓到这一类,而不是只对修完的代码恒绿(纪律 ②⁶ / ②ʸ)。

### 行为
1. `withdrawal.requirePaymentPassword` 在审计摘要与放松判定摘要里显示「开 → 关」;所有字符串 / 对象值的敏感键仍是 `***`;词表每个词各一条守卫。
2. 所有美元 / 分类闸的有效值展示与原始值展示逐字一致(不变量守卫);`EFF_DISPLAY_FMT` 已删。
3. 总览页 `/admin/risk-policy` 显示与改前一致(T41 的 `riskPolicySpec` 单测全绿,不改期望值)。
4. **实机(一处,看一眼)**:`next dev` 上(端口 **3090–3099**)看两处:① 风控策略总览页里「人工入账单笔上限」显示的美元数正确(默认租户应为 $1,000.00,不是 $10.00 / $100,000.00);② 在 `betting_test` 自建租户里把「提现要求支付密码」在租户设置里关掉再打开,审计页那两行的详情显示「开 → 关」「关 → 开」而不是 `*** → ***`;夹具用完清掉并回查残留(造后台操作员夹具时**记得设 `twoFactorEnabled`**,否则被 T36 的超管强制两步验证拦成红屏)。控制台零报错。
5. 既有守卫全绿(尤其 `test/configAudit.test.ts`、`test/controlWeakening.test.ts`、T31 的审计守卫、T41 的 `riskPolicySpec` / `riskPolicyWiring`),改锚只随形状改、意图不变。

### 证伪(2 份,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)
- **F1** 把 `fmtValue` 的布尔放行去掉(恢复「路径末段含敏感词一律 `***`」)→ 「开 → 关」守卫红并点名 `withdrawal.requirePaymentPassword`。
- **F2** 把 `manualCreditMaxUsd` 的 `effFmt` 拿掉 → 单位不变量守卫红并点名 `deposit.manualCreditMaxUsd`。
- 另做一份 **F3(方向:别漏密钥)**:把布尔放行写宽(例如对所有值都不脱敏)→ 「字符串敏感值仍脱敏」守卫红并点名——证明守卫防的是「放行放过了头」。
- 每份核错误文案点名的正是你拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx;**提交前**先跑一次全量)。本单没有新增 E2E;实机自起 `PLATFORM_ADMIN_HOST= npx next dev -p <端口>`,**收尾只杀你自己起的进程**(记 PID 或按自己端口 `lsof -ti tcp:<端口> -sTCP:LISTEN`),**禁止 `pkill -f next-server` / `pkill node`**。
- `npm run typecheck` 若红,先核是不是主树 Prisma 客户端过期(台账 L-156)—— 用「退回基线复跑、错误清单 diff」证明既有。

## 5. 文件触碰面

- 写:`src/lib/configAudit.ts`(`fmtValue` 与 `GateSpec.effFmt` 及各闸登记)· `src/lib/riskPolicySpec.ts`(仅删 `EFF_DISPLAY_FMT`、改读 `effFmt`)· 相关测试(`test/configAudit.test.ts` 加守卫,可新增 `test/configAuditFmt.test.ts`)· 第 3 节文档 · `docs/campaigns/2026-09-18-风控与审计整改/verify/t45/`
- **不碰**:`prisma/` · `src/lib/controlWeakening.ts` 比较逻辑 · 审计写入语义 · `.claude/rules/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/` · 各配置页。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。**凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 读 `.claude/rules/change-discipline.md`(守卫恒真 / 走到那一行 / 证伪红了也要看为什么)· `money-and-ledger.md`(金额只走 BigInt / 换算函数,不引浮点;展示单位口径)。
- **脱敏是安全面,宁可多脱不可少脱**:任何对 `fmtValue` 的放宽都要有「真密钥仍脱敏」的反向守卫;后台文案不写 markdown 记号。
- 临时文件与证伪备份**不要放进 worktree 的扫描面**;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`,不加 `head`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有范围 / 口径类问题(尤其数字值脱敏怎么处理):选择题 + 你的推荐,不自己猜。这是 B 档小任务,按上面要求做完即可,不要扩大范围;**你的回合结束前不要留下后台监视器 / 等待进程**。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T2 档):合并验证目录三件套 + 复证 1 份证伪(F3,即「别漏密钥」那份)+ 自己读 `fmtValue` 的 diff 确认没有放过头。合并后 `docs:sync`(如需)+ 重生成功能清单 xlsx(**快进到最终提交**)。
