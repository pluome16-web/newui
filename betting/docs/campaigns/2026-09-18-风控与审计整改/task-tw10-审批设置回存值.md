# TW10 · 审批设置页:关闸后重开不再把已配置的人数悄悄改小(T3 档,战役「风控与审计整改」)

> 台账 D-393 遗留 / D-394 PO 裁定。依据 `docs/verification-tiers.md`(全局规则,取代本战役此前的 D-372/D-395 试行版):本单碰**开关默认值**(见下),按 §2 三问第一问命中 T3。**PRD 免**(修的是既有功能的读侧口径,不新增机制、不新增 schema、不新增风控闸,属于 CLAUDE.md 流程分档 A/B/C 表里的"单层功能"改动;走验证深度分档而非 PRD)。派单模式:自动;D-371「一次只派一个」适用;模型 Sonnet 5。

## 1. 背景(业务语言)

审批闸(要求多少人批准某类操作才放行)总开关关掉之后,运营原本给某一类操作配的"需要几人批准"(比如 2 人)会在页面上**悄悄消失**——不是删除,是显示成 0。如果运营这时候只是把总开关重新打开、没有逐类去改那几个数字就保存,系统会把这一类**原本配的 2 人静默改成 1 人**(靠一个"打开时自动补默认 1 人"的机制垫底,但那个机制垫的是"看起来是 0"的类别,而它看不出这个 0 到底是"从没配过"还是"配过 2、只是被关着的开关挡住了显示")。运营完全不会发现——页面上一切正常,保存也成功,审批要求却在不知不觉中被降低了。

**根子在接口,不在页面**:后台"读取审批设置"这个接口,把"总开关关着"这件事和"这一类配了几个人"这件事混在了一起返回——关着的时候一律说是 0,而不是老老实实说"配置里存的是 2,只是现在总开关关着所以暂时不需要"。

## 2. 要做的事

1. **在 `src/lib/approvalSpec.ts` 新增一个纯函数**(建议名 `storedRequiredFor`,与既有 `requiredFor` 并列),取"配置里实际存的那个数",**不受总开关状态影响**:
   - 固定开启的几类(`isAlwaysOnAction`):与 `requiredFor` 目前的行为一致,`Math.max(1, configured)`(这几类本来就不受总开关影响,`requiredFor` 在这一半没有 bug)。
   - 其余类别:直接返回 `cfg.required[key] ?? 0`(**从没配置过的类别返回 0,不是 `DEFAULT_REQUIRED_APPROVERS`**——这是 PO D-394 的原话「没存过的仍是 0」,配合前端 `defaultsOnGateToggle` 把「显示为 0」的类别在下次开闸时统一补成默认 1 人;如果这里返回 1,前端会分不清"从没配过"和"配过 1"哪个是真实存的值,后续维护会更乱)。
   - **`requiredFor` 本身一个字不许改**——它是审批放行判定(`needsApproval`)、可行性校验、单人锁死出口等一整条链路的**生效值**入口,继续保持"总开关关着 ⇒ 非固定类返回 0"的语义不变。本单只加一个新函数,不改任何既有函数的行为。
2. **`src/app/api/admin/approvals/config/route.ts` 的 `GET` 处理器**:把响应体里 `required` 那一行的 `requiredFor(cfg, k)` 换成 `storedRequiredFor(cfg, k)`。**这是本单在 `route.ts` 里唯一要改的一行**(逻辑上是一行,允许因此调整周围的映射写法)。`PUT` 处理器与其余所有校验逻辑(`raising` 判定、`alwaysOnFloorOk`、`requirementsFeasible`、撤销在途申请的 `cancelScopeOnConfigChange`)**一个字不许动**——它们都要继续用 `requiredFor` 的生效值语义,不能换成存储值。
3. **`src/lib/approvalPageSpec.ts` 的 `defaultsOnGateToggle`**:先确认它本身不需要改(它吃的是页面 `required` 状态,而这个状态现在会由**修好之后的** GET 响应初始化——存的是 2 就是 2,存的是 0/从没配过也是 0,`defaultsOnGateToggle` 现有的"关→开时,把当前值为 0 的类别补成默认 1 人"逻辑不用动,数据源准了它自然就对了)。如果实机验证发现它确实需要跟着改,当场停下来报,不许自己扩大改动范围。
4. **实机走一遍完整场景**(见下方"完成判据"里的行为条款),包括原来会踩坑的那条路径:配置 2 人 → 关总开关(页面显示 0)→ 不碰这一类,直接把总开关打开 → 保存 → 重新拉取 GET → 确认仍是 2,不是被垫成 1。

## 3. 完成判据

**档位 T3**(理由:碰审批闸这个风控关卡的**默认值读取口径**,`docs/verification-tiers.md` §2 第一问命中——虽然本单不改判定逻辑本身,但错误的读取口径会导致运营在不知情的情况下把审批要求从 N 人降到 1 人,后果等价于静默降低了一道风控闸的默认强度)。**基线 `# tests`**:开工前先跑一次 `git log -1 --format=%H` 核对起点与指挥官给的提交号一致,再跑 `npm test` 拿总数写进回报(不使用别的任务卡遗留的旧基线数字,本单是独立起跑的)。

### 行为

1. 新建一个测试租户,只配一类(如 `withdrawal.approve` 或任一非固定开启的类)为 2 人批准、总开关打开;确认 `GET /api/admin/approvals/config` 返回该类 `required` = 2。
2. 把总开关关掉;确认 `GET` 返回该类 `required` **仍是 2**(不是 0)——这是本单修复的核心行为,必须先证明它能被观测到再往下走。
3. 页面上加载这个状态(实机截图或 DOM 证据):总开关关着时那一类的输入框**回显 2**(而不是 0),且输入框仍是禁用态(不读总开关的行为不变——固定开启类除外,那几类本就一直可编辑)。
4. 把总开关重新打开(不改任何一类的数字)→ 保存 → 重新 `GET` 一次 → 确认该类仍是 2,**不是被"关→开自动补默认"逻辑垫成 1**。
5. 反向场景:另建一个从没配置过某类的租户(该类 `cfg.required` 里没有这个 key)→ `GET` 返回该类 `required` = 0(不是 1)→ 打开总开关(该类原本显示 0)→ 保存 → 重新 `GET` → 该类现在是 **1**(defaultsOnGateToggle 的默认补位仍然生效,这条行为不能被本单改坏)。
6. 固定开启的几类(`alwaysOn`)不受本单任何改动影响:关闸 / 开闸前后 `GET` 返回值不变、行为与改动前逐一致(实机或测试对比一次)。
7. `needsApproval` / `requiredFor` 驱动的**真实放行判定**不受影响——用 E2E 或单测走一遍"总开关关着 → 某操作单人直接执行放行"的既有场景,确认改动前后行为一致(这是防止本单不小心把 `storedRequiredFor` 接错到判定路径上的复检)。

### 先证明测量工具是对的(本单不是量测类任务,跳过,不适用)

### 证伪(4 份,T3 上限;字节级备份 → 拆 → 跑 → 恢复 → 回读,报错文案必须点名被拆项)

- **F1**:把 `storedRequiredFor` 改成继续调用 `requiredFor`(相当于没修)→ 步骤 2/4 的断言(关闸后仍显示存储值)红并点名。
- **F2**:把 `storedRequiredFor` 里从没配置的默认值从 `0` 改成 `DEFAULT_REQUIRED_APPROVERS`(=1)→ 步骤 5 的断言(从没配过时 `GET` 应为 0)红并点名。
- **F3**:把 `route.ts` 的 `PUT` 处理器误改成也用 `storedRequiredFor`(如果实现时手滑改错了函数)→ 校验类断言(`raising` 判定 / 可行性校验 / 单人锁死出口任一个既有测试)红并点名——这份专门盯"改动范围有没有越界渗进判定路径"。
- **F4**:把 `requiredFor` 本身的"总开关关着 ⇒ 非固定类返回 0"这一句删掉或改动 → 步骤 7 的放行判定断言红并点名——这份专门盯"新函数有没有反过来污染了旧函数"。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 改业务流程 / 账本副作用 → `docs/flows.md` | ❌ | 审批闸放行判定本身没变,只是页面读取显示值的口径修了 |
| 新增/改后台页面 → 实机验收 | ✅ | 见上方行为条款 3、6 |
| 其余(schema / 命令 / 部署 / 玩家侧口径) | ❌ | 无 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx,不加 `head`)。
- 改完之后**立刻带上一次全量 `npm test`**——本战役这一轮刚撞过"以为只改了一小块、其实影响了别处测试"的教训(见 §3a 教训台账 / D-402),不要因为改动看起来局部就跳过全量。

## 4. 文件触碰面

- 写:`src/lib/approvalSpec.ts`(新增 `storedRequiredFor` 一个函数,不改既有函数)· `src/app/api/admin/approvals/config/route.ts`(GET 处理器一行)· 相关测试(`test/approvalSpec.test.ts` 或既有覆盖该文件的测试文件,新增用例)· `docs/campaigns/2026-09-18-风控与审计整改/verify/tw10/`
- **不碰**:`src/lib/approvalPageSpec.ts` 的 `defaultsOnGateToggle`(除非实机验证发现确有必要,发现了当场停下报,不许自己动)· `requiredFor` 函数体 · `parseApprovalConfig` · `needsApproval` · `canEnableApprovals` · `alwaysOnFloorOk` · `requirementsFeasible` · `cancelScopeOnConfigChange` · `route.ts` 的 `PUT` 处理器逻辑 · `prisma/` · `CLAUDE.md` · `.claude/rules/` · `docs/commander-protocol.md` · `docs/verification-tiers.md` · `docs/CHANGELOG.md` · 本战役其它任务卡与 `verify/` 目录。
- **敏感目录**:`src/lib/` 有本地 `CLAUDE.md`,先读。

## 5. 规矩摘要

- **D-371 在本单适用**:不与其它任何任务并行;开工前 `git merge-base --is-ancestor <指挥官给的派单提交> HEAD` 核对起点,不含就 `git merge --ff-only`,快进不了停下来报。
- 只在你的 worktree 里改;只 `git add` 自己动过的路径,禁 `git add -A` / `.`;别人在途的文件一个都不许动(含 `git stash`)。
- worktree 里绝不跑 `prisma db push` / `prisma generate` / `npm run build`。
- 实机夹具用 `scripts/adminLiveFixture.ts` 与 `scripts/withTestEnv.mjs`(程序化会话,不走登录接口,不读 `.env` 的值);测试库只连 `betting_test`。
- **这是一次影响审批闸(风控关卡)默认值读取口径的改动**——严格按上面「文件触碰面」的边界执行,任何想改到 `requiredFor` / `parseApprovalConfig` / 判定逻辑本身的冲动都要停下来报,不许自己扩大范围,哪怕看起来"顺手就能一起修了"。
- 临时文件与证伪备份不要放进 worktree 的扫描面;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。
- 回报固定五段(① 做了什么 · ② 物证 · ③ 停下来的问题 · ④ 未做的与原因 · ⑤ 自曝,已知留白一律写进 ⑤),**第一句声明档位并给理由**。**回合结束前不要留下后台监视器 / 等待进程。**

## 6. 验收方式

- 指挥官按 `docs/verification-tiers.md` §6 核验(T3):读 diff、逐条对完成判据、对照原实现,**全量重跑三绿**(T3 不适用树恒等免重跑),复证 1–2 份证伪(优先 F1 与 F3,因为这两份分别盯"核心修复是否生效"与"改动有没有越界进判定路径")。合并后指挥官亲自用 `scripts/adminLiveFixture.ts` 建一个测试租户走一遍"配 2 人 → 关闸 → 开闸不改数 → 保存 → 确认仍是 2"的完整场景。
