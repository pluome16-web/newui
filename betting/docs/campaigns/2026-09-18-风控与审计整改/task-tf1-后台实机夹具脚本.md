# TF1 · 后台实机夹具脚本:抽成可复用的 `scripts/adminLiveFixture.ts` + `scripts/withTestEnv.mjs`(T1 档,只加脚本与文档)

> D-395「验证深度分档」试行条款的配套小单(拟稿 §0 第 5 项):TW2 / TW3 / TW5 各自重写了 3.6–9.7 KB 的 `fixture.ts`,TW2 与 TW3 的 `run-with-test-env.mjs` 逐字节相同 —— 每张后台页修补单都在重造「租户 + 操作员 + 角色 + 程序化会话 + 清理回查」。本单把它抽成一份,以后子代理直接用,不再各写一份。**与 TW7 同批并行(D-395 的一次性例外,两张用不同端口段)**;模型 Sonnet 5。**PRD 免**(开发工具,不碰产品行为)。

## 1. 要做的事

1. **`scripts/withTestEnv.mjs`**(环境包装,原型 `docs/campaigns/2026-09-18-风控与审计整改/verify/tw2/run-with-test-env.mjs`):
   - 用法 `node scripts/withTestEnv.mjs -- <命令> [参数…]`。从**主工作树**的 `.env` **按键名逐个读取**需要的几项(`DATABASE_URL` · `AUTH_SECRET` · `DEFAULT_TENANT_SLUG` · `APP_URL` · `CUSTODY_ENC_KEY`;白名单写死,**不 source、不打印任何值、不把值写进任何文件或日志**),把库址换成 `betting_test`,**换不成就中止(退出码非 0)**,并把 `PLATFORM_ADMIN_HOST` 清空后执行 `--` 之后的命令。
   - **主树 `.env` 路径不许写死用户目录**:用 `git rev-parse --git-common-dir` 求主工作树根(在 worktree 里也对);求不出来就中止并说明。
   - 库址判定抽成**无 IO 的纯函数**(如 `testDbUrlOf(url)`:只在库名恰为 `betting` 时换成 `betting_test`;已是 `betting_test` 原样返回;其它库名——含 `betting_prod`、`betting_test_x`、空串、无法解析——一律返回 `null` = 拒绝),有单测。
2. **`scripts/adminLiveFixture.ts`**(原型:`verify/tw5/fixture.ts` 与 `verify/tw3/fixture.ts`、`verify/tw2/fixture.ts`):
   - 用法 `node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts up --prefix <前缀> --spec <json 文件或内联 JSON> --out <输出文件>` / `... down --prefix <前缀>`。
   - `up`:先按前缀 `down` 一遍;建一个一次性租户(slug 与名称带前缀)、按 spec 建若干**角色**(名称带前缀,权限键列表来自 spec)与**操作员**(邮箱 = `<前缀><key>@fixture.test`,全小写;可指定 `super` / 角色 / `twoFactorEnabled`(默认 true,避免被强制两步验证挡成红屏)/ `mustChangePassword`(默认 false);另支持 spec 里加一个**平台操作员**(`tenantId` 为空,邮箱同样带前缀)),为每个操作员**程序化签发会话**(口径照抄 `src/lib/adminSession.ts`,**不走登录接口** —— 它每 5 分钟限流 8 次;密码哈希用占位串,夹具不涉及密码),把 `{ tenantId, operators: { key: { id, email, token } } }` 写到 `--out` 指定的文件(**文件名由调用方给,提醒调用方放在被忽略的位置且用完删除**,脚本本身不写进仓库受管路径)。
   - `down`:**只按前缀 / 自己建的租户 id 清**:先删该租户下本夹具会产生的行(通知 · 审批单 · 审计 · 玩家 · 登录事件 · 会话 · 已读记录 · 限流窗口里带该前缀的键等,以原型 `down()` 覆盖的表为准并在你的测试里列全),再删操作员 / 角色 / 租户;**不许出现任何无租户 / 无前缀条件的批量删除**(`deleteMany({})`、无 where 的 `$executeRaw DELETE`),共享库上清全表会把别人的夹具带走(L-141,`test/e2eSharedDbScope.test.ts` 的同一判据);清完做**残留回查**:按前缀数操作员 / 角色 / 会话 / 租户,并对「任何带 `tenantId` 列的表」做全表扫描(原型 `residue()` 的做法),任一非 0 就以非 0 退出码结束并打印哪张表。
   - **拒绝非 `betting_test` 库**:启动时读 `DATABASE_URL`,不满足 `testDbUrlOf` 就立刻退出(不读不写任何表)。前缀必须非空且以字母开头、长度 ≥ 3(防止 `--prefix ''` 匹配全部)。
3. **单测 `test/adminLiveFixture.test.ts`**(新):纯函数 `testDbUrlOf` 的多个方向(`betting` → `betting_test`;`betting_test` 不变;`betting_prod` / `betting_test_x` / `''` / 乱串 → 拒绝);**源码守卫**:`adminLiveFixture.ts` 里没有无条件批量删除(去掉注释后扫);前缀校验存在。
4. **文档**:按 CLAUDE.md Doc Maintenance 表判断并回写 —— `docs/operations.md`「后台页面的实机验收(测试实例 + 程序化会话)」一节把配方改成「用 `scripts/adminLiveFixture.ts` + `scripts/withTestEnv.mjs`」,给一个最短的可复制例子;`docs/handover-deployment.md` 是否需要(判据:它是不是「人必须记得去做的一步」;这是开发工具、不是运维动作,若不需要,回报 ② 写一句理由)。**只改这两份文档里与实机夹具直接相关的段落**,别的不动。

## 2. 完成判据

**档位 T1**(理由:只新增脚本、一个单测文件与两份文档,产品代码零改动)。**基线 `# tests` = `7975`**(TW6 合并验证后的数;你不跑基线,收尾写「`7975` + 新增 = 终数」;开发中验单个文件用 `node scripts/heavy-gate.mjs 单测 -- tsx --test test/adminLiveFixture.test.ts`,需要时 `PATH="$PWD/node_modules/.bin:$PATH"`)。若你做着做着发现要改 `src/` 下任何文件,当场停下报(升档信号)。

0. **先证明测量工具是对的**(一条):`testDbUrlOf` 与残留回查**两个方向都要断** —— 该拒绝的拒绝、该换的换;故意在夹具租户下留一行残留,回查必须非 0 并点名那张表,清掉后回查才是 0(证明回查不是恒 0)。
1. **冒烟(真库,`betting_test`)**:`up` 一个含租户超管 + 普通角色 + 平台操作员的 spec → 用 `--out` 里的 token 对一个后台接口(如 `GET /api/admin/2fa`,需起 dev 服务,端口 **3200–3209**)拿到 200 且是对应邮箱;`down` 后残留回查全 0;再 `up` / `down` 一次证明**可重复**;**贴 `up` / `down` 输出**(不含任何 token 值,token 用 `<redacted>` 代替)。
2. 拒绝路径:把 `DATABASE_URL` 手工换成 `betting`(生产库名,**只是让脚本的判定函数看到这个串,脚本在读写任何表之前就退出**,不许真的连生产库)→ 脚本退出码非 0 且没有任何库连接尝试(可在判定通过前不构造 `PrismaClient` 来保证,并在回报里说明证据)。
3. 单测新增全绿;`typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(各占一次命令调用,不直接调 tsc / tsx,不加 `head`)。
4. 证伪(**1 份**,T1 上限):把 `down` 里对租户下某张表的清理条件删掉 / 或加一处无条件批量删除 → 你的源码守卫红并点名(或残留回查红并点名那张表)。字节级备份 → 拆 → 跑 → 恢复 → 回读,报错文案必须点名被拆项。

## 3. 文件触碰面

- 写:`scripts/withTestEnv.mjs`(新)· `scripts/adminLiveFixture.ts`(新)· `test/adminLiveFixture.test.ts`(新)· `docs/operations.md`(仅「后台页面的实机验收」一节)· `docs/handover-deployment.md`(仅当你判定需要,先 `git status` 查)· `docs/campaigns/2026-09-18-风控与审计整改/verify/tf1/`
- **不碰**:`src/` 下任何文件 · `prisma/` · `scripts/e2e*.ts` 与其它既有脚本(不去改 TW2 / TW3 / TW5 的 `verify/*/fixture.ts`,它们是归档证据)· TW7 的写入路径(`src/app/admin/risk/**` · `src/app/admin/withdrawals/WithdrawalsManager.tsx` · `src/app/admin/risk-policy/**` · `src/lib/riskPolicySpec.ts`)· `docs/modules.md` · `docs/flows.md` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `CLAUDE.md` · `docs/commander-protocol.md` · `.claude/rules/`。

## 4. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;别人在途的文件一个都不许动(含 `git stash`);**本单与 TW7 并行,你只写第 3 节「写」列表里的路径**。
- 读 `.claude/rules/change-discipline.md`(证伪红了也要看为什么;共享库上不许清全表 L-141)。
- **绝不**把 `.env` 里的任何值写进代码、报告、证据文件或命令历史可见处;**绝不**连 `betting`(生产库名)读或写。
- 临时文件与证伪备份不要放进 worktree 的扫描面;文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`。zsh:多路径别塞进一个变量;`echo ======` 会中止整条命令;通配符没匹配会中止整行,先 `ls`。取证大文本别存成 `.txt` 放进 `docs/`(`docsEvidenceSize` 守卫),存被忽略的 `.log` 只提交摘要。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 收尾只杀自己起的进程(按 PID 或自己端口),禁止 `pkill -f next-server` / `pkill node`;夹具用完清掉并回查残留。
- 回报固定五段(① 做了什么 · ② 物证 · ③ 停下来的问题 · ④ 未做的与原因 · ⑤ 自曝,已知留白一律写进 ⑤),**第一句声明档位并给理由**。**回合结束前不要留下后台监视器 / 等待进程。**

## 5. 验收方式

- 指挥官按 D-395 核验(T1):读 diff、逐条对完成判据(承重,不省);合并树与子代理末提交树恒等则不重跑全量,只跑 `test/adminLiveFixture.test.ts`,复证 1 份证伪并**亲自 `up` / `down` 一次核对残留为 0**;**并行同批里若本单先合并,则 TW7 后合并时按「不恒等」全量重跑**。合并后更新 `docs/commander-protocol.md` 的尾注指针**不做**(试行期间协议不动)。
