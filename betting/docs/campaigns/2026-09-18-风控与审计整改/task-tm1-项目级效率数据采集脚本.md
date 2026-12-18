# TM1 · 子代理运行数据:采集与复盘正式版(T1 档,量测类,开发工具,不碰产品行为)

> D-399「项目级效率数据台账与手动复盘」(PO 2026-09-21 选 B)落地小单。依据 `docs/campaigns/2026-09-18-风控与审计整改/DRAFT-验证深度分档规范.md` §8 与同目录 `DRAFT-子代理时长统计脚本.py`(原型)。**范围是整个项目,不是本战役**:产出的脚本与台账目录不属于任何一个战役,只是这次由本战役派单落地。派单模式:自动(D-373);D-371「一次只派一个」在此适用(**不与其它任何任务并行**,TF1 已合入,TM1 不并进它,单独排队);模型 Sonnet 5。**PRD 免**(开发工具,不改产品行为)。

## 1. 背景(业务语言)

指挥官这次战役里连续派了十几张修补单,PO 想知道钱花在哪、哪里能提速,但现在只能翻子代理完成通知里的散数字,不同战役之间没法比。原型脚本(`DRAFT-子代理时长统计脚本.py`)已经证明可行:读本机会话记录(Claude Code 内部格式),TW1/TW2/TW3/TW4 的工具调用数与完成通知逐个对上。本单把它做成正式版脚本 + 按月台账,覆盖全项目,供以后每个战役直接读基线,不用各自攒数据。

## 2. 要做的事

1. **采集入口**(建议落到 `scripts/agentMetrics.mjs` 或 `scripts/agentMetrics.py`,**先看原型是 Python、项目其余 `scripts/` 多是 `.mjs`/`.ts`,你决定语言并在回报里说明理由**;若选 Python 要确认本机 `python3` 可用且不新增第三方依赖,只用标准库,与原型一致):
   - `--collect [--since YYYY-MM-DD] [--out-dir <目录>]`:不带 `--out-dir` 只打印 CSV;带了按「开始日期的月份」写到 `<目录>/YYYY-MM.csv`,**按 `agent_id` 去重追加**(可反复跑,不产生重复行)。
   - `--review [--last-days N | --since ... [--until ...]] [--all]`:默认只看「任务卡类」运行(提示词里带 `docs/campaigns/.../task-*.md` 路径);`--all` 连验收 / 走查 / 审核类一并看;读**台账文件**(不是原始会话记录)统计,写 `docs/metrics/review-<日期>.md`:数据 → 异常 → 建议(每条标:依据 · 省时估算 · 可能多漏 · 回退信号)→ 需要 PO 定的事。**默认只打印,不落盘**;要写文件显式传 `--write`(或按原型已有的方式,先看原型的默认行为并保持一致,别新增一个没人要求的写盘默认)。
   - 列与口径与原型一致(`COLUMNS` 那份清单):`agent_id · start · agent_type · description · campaign · task · tier · model · wall_min · model_calls · tool_calls · tool_wait_min · test_wait_min · typecheck_wait_min · browser_calls · output_k · cache_read_m · ctx_start_k · ctx_end_k · followups`。**只落计数与标签,不含任何对话内容**——写完台账后过一遍 `description` 字段,确认里面不含敏感信息(路径 / 任务名之外的东西);若原型的 `description` 截取逻辑本身可能带出对话片段,加一层脱敏(只取任务卡文件名或前 N 个字,不整句摘录)。
2. **台账目录** `docs/metrics/`(新建):按月切片 `YYYY-MM.csv`;**一次性回填现有 173 条**(09-04 起,原型口径)。目录本身与 CSV 文件**不进任何 `docs/campaigns/` 战役目录**。
3. **自证用例**(写进单测或脚本自带的 `--selftest`,你决定放哪里更符合项目惯例,`test/` 下加文件更符合仓库既有做法):
   - 正例:TW1 / TW2 / TW3 / TW4 的工具调用数 188 / 153 / 232 / 201 必须与完成通知逐个吻合(把这四个数字与该脚本读出来的值做断言比对)。
   - 反例:两个方向都要断——① 会话记录目录不存在 / 传入的项目路径是空目录 → 前置断言报错退出,退出码非 0,**不许静默给空表**;② 构造一份格式对不上预期(缺字段 / 结构变了)的记录文件 → 同样报错退出并点名是哪个字段对不上,不许吞掉异常继续跑出一份看似正常的表。
4. **文档回写**(`docs/handover-deployment.md` 加两条,**判据是「人必须记得去做的一步」,漏做是静默失效**):① 新增采集脚本这件事本身(路径、一句话说明,不代运维决定要不要跑);② 「复盘由 PO 触发,不是定时任务」这一步——如果只写「有个复盘功能」,下一个新人会以为它自动跑,漏了不会报错,只是数据没人看。
5. **不做**(拟稿 §8.3 明确留到落地清单更后面的步骤,本单不碰):任务卡头部固定「战役 / 任务号 / 档位」字段(过协议规则文本小单);`commander-protocol.md` §6 / §8.7 与 `verification-tiers.md` 引用台账基线(同上,过 PO 目);`.claude/commands/` 复盘命令(PO 要再加)。**边界**:另一个会话在 worktree `token-opt-batch1` 做 token 用量统计(`docs/inventory/audit-2026-09-21-token用量-统计脚本.py`,批 1 待 PO 过目)——**不要读写那个 worktree,不要改那份脚本,只把它的产出格式当参考**;两份合并成一份口径留到它落地之后,不在本单做。

## 3. 完成判据

**档位 T1**(理由:只新增脚本、台账文件与两处文档,产品代码零改动;若你发现要改 `src/` 下任何文件,当场停下报)。这是**量测类**任务,`taskSpecCriteria` 守卫会在派单时查完成判据里有没有「先证明测量工具是对的」——本节已含,不是升档信号。**基线 `# tests`**:开工前跑一次 `npm test` 拿总数(TM1 不依赖上一次合并的产物,而是独立的开发工具,**这次例外允许你自己跑一次基线**,因为它不是「上一次合并已经验过的同一棵树」——如果你开工时 master 与 TF1 合并后的状态一致,直接用 **7995** 也可以,两者选其一并在回报里写清楚用了哪个)。开发中验单个文件用 `PATH="$PWD/node_modules/.bin:$PATH" node scripts/heavy-gate.mjs 单测 -- tsx --test test/<你的测试文件>.test.ts`。

### 先证明测量工具是对的

- **两个方向都要断**(量测类条款的要求,不是升档):① 正例——用真实会话记录跑,TW1/TW2/TW3/TW4 四个工具调用数与完成通知逐个吻合;② 反例——目录不存在 / 记录格式变了,退出码必须非 0,不许静默给空表。
- 台账**去重**要有断言:同一个 `agent_id` 反复跑 `--collect` 两次,文件里那一行**不重复**(而不是简单地「文件行数不变」这类弱断言——要真的读出行数、断言恰好一行,且内容与第二次运行的最新值一致)。

### 行为

1. `--collect --out-dir docs/metrics` 跑出 `docs/metrics/YYYY-MM.csv`(至少覆盖含 TW1–TW6、TF1 的那个月份);**一次性回填历史 173 条**(按 `agent_id` 去重后的行数与原型口径核对,写进回报 ②)。
2. `--review --last-days 2`(不带 `--write` 只打印)能跑出数据 → 异常 → 建议三段;带 `--write` 时落 `docs/metrics/review-<日期>.md`,内容与打印一致。
3. 自证用例(2 正 + 2 反)全部通过,新增测试计入总数。
4. `docs/handover-deployment.md` 的两条已加。
5. 既有守卫全绿:`test/handover.test.ts`(若新增的两条改变了它扫描的结构)· `docFacts` 类(不许在 `docs/handover-deployment.md` 或本单其它文档里手写与脚本口径矛盾的计数)。

### 证伪(2 份,量测类条款要求,各留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`;顺序跑,证伪期间不起构建)

- **F1 去重被拆**:把 `--collect` 的「按 `agent_id` 去重追加」改成无条件追加 → 「反复跑不重复」的断言红并点名(第二次跑后行数变多、且能指出是哪个 `agent_id` 重复了)。
- **F2 前置断言被拆**:把「目录不存在 / 记录格式变了报错退出」改成吞异常继续跑(捕获后返回空列表或默认值)→ 反例断言红并点名(期望非 0 退出码,实际是 0 且给出了一张空表 / 假表)。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 npm 脚本 / 常驻进程 / 一次性或周期性运维动作 → `docs/handover-deployment.md` | ✅ | 见第 2 节第 4 点,两条 |
| 新增模块 / 新文件落点 → `docs/modules.md` | ❌ | 本单产出是 `scripts/` 与 `docs/metrics/`,不是 `src/lib/`,不进该清单块;若你的实现语言选择让 `docs:sync` 误判,回报里说明 |
| 改业务流程 / 账本副作用 → `docs/flows.md` | ❌ | 无产品行为 |
| 功能清单 / `product-architecture.md` | ❌ | 开发工具,不是玩家 / 运营可见功能 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |
| 其余(schema / 命令 / 部署 / 玩家侧口径) | ❌ | 无 |

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx,不加 `head`)。`typecheck` 若红先核是不是主树 Prisma 客户端过期(L-156)。

## 4. 文件触碰面

- 写:`scripts/agentMetrics.*`(新,语言自定)· `docs/metrics/`(新目录,按月 CSV + 复盘报告)· `test/agentMetrics*.test.ts`(新,自证用例)· `docs/handover-deployment.md`(仅新增两条)· `docs/campaigns/2026-09-18-风控与审计整改/verify/tm1/`
- **不碰**:`src/` 下任何文件 · `prisma/` · `CLAUDE.md` · `docs/commander-protocol.md` · `.claude/rules/` · `docs/roadmap.md` · `docs/CHANGELOG.md` · `docs/prd/` · `.claude/commands/`(不做复盘命令)· worktree `token-opt-batch1` 与 `docs/inventory/audit-2026-09-21-token用量-统计脚本.py`(只读参考,不改)· 本战役其它任务卡与 `verify/` 目录。

## 5. 规矩摘要

- **D-371 在本单适用**:不与其它任何任务并行;开工前 `git log -1 --format=%H` 核对起点,与指挥官给的提交号不符要 `git reset --hard`。
- 只在你的 worktree 里改;只 `git add` 自己动过的路径,禁 `git add -A` / `.`;别人在途的文件一个都不许动(含 `git stash`)。
- **绝不**把会话记录的对话内容摘录进台账、报告或代码注释;原始会话记录路径可以出现在脚本注释里(它是本机固定路径,不是密钥),但**不要把任何一条记录的正文粘进任何提交的文件**。
- worktree 里绝不跑 `prisma db push` / `prisma generate` / `npm run build`。
- 临时文件与证伪备份不要放进 worktree 的扫描面;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。取证大文本别存成 `.txt` 放进 `docs/`(`docsEvidenceSize` 守卫),存被忽略的 `.log` 只提交摘要。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。
- 回报固定五段(① 做了什么 · ② 物证 · ③ 停下来的问题 · ④ 未做的与原因 · ⑤ 自曝,已知留白一律写进 ⑤),**第一句声明档位并给理由**;口径类问题(实现语言选哪个、`--review` 默认写不写文件等)给选择题 + 推荐,不自己猜。**回合结束前不要留下后台监视器 / 等待进程。**

## 6. 验收方式

- 指挥官按 D-395 核验(T1):读 diff、逐条对完成判据(承重,不省);树恒等则不重跑全量,只跑本单新增 / 变更的测试文件;复证 F1 或 F2 任一份。合并后亲自跑一次 `--collect --out-dir docs/metrics` 与 `--review --last-days 2` 核对输出。
