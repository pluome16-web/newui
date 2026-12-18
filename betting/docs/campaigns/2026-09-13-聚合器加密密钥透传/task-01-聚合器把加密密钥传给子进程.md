# T01 · 本机回归套件从来没把加密密钥传给子进程 —— SGPay / 密码找回 / 登录提醒几套 E2E 在本机永远跑不起来

> 独立单(**B 档**:只动测试基建 `scripts/` + `test/`,不碰产品代码、不碰资金路径;若发现要改 `src/` 或 CI 工作流,**当场升档、停下来上报**)。**本单自包含**,新会话零上下文可直接开工。
> PO 2026-09-13 定:开这张单(裁决 D-212 ②)。来源:「E2E 夹具清理出口」单合入时,指挥官在 master 上复跑三条红,其中两条红在 `CUSTODY_ENC_KEY 未配置`,顺藤摸瓜查出来的**既存缺陷**,与那一单无关。
> **从当前 master 起分支**(显式写 `master`),在自己的 worktree 里干活。

## 1. 为什么要修

回归聚合器 `scripts/test-rewards.mjs`(`npm run test:rewards`)在本机跑的时候,**子进程里没有 `CUSTODY_ENC_KEY`**。凡是走到加密入库(`src/lib/secretBox.ts`:收款 xpub、邮箱密码、客服与 LLM 密钥、三方供应商凭据)的 E2E,在本机都红在「`CUSTODY_ENC_KEY 未配置`」上 —— **红在被测逻辑之前**,一条断言都没走到。

后果是**本机回归套件跑不全,而且红的位置离真原因很远**:看起来像密码找回坏了,其实是密钥没传进去。今天「夹具清理出口」那一单改了 5 个 E2E,指挥官的环境只跑通 2 个,另 3 个的运行时表现只能靠执行会话的证伪摘要 —— 这就是代价。

**CI 不受影响**:`.gitea/workflows/deploy.yml:166` 每轮现造一把随机密钥写进 `$GITHUB_ENV`,喂给全部步骤。所以这是**本机专属**的缺口,CI 绿不能说明本机能跑。

## 2. 根因(指挥官已实测,但**你要自己复现一遍再动手**)

**① 聚合器的注释写了一个不成立的假设。** `scripts/test-rewards.mjs:329-332` 原文:「脚本则在 import `src/lib/prisma` 时由 Prisma Client 顺手把 .env 整份装进 `process.env`」。

指挥官实验(不过滤输出、zsh 下 `cmd > f 2>&1; echo "EXIT=$?"` 采证):一个 tsx 脚本在 **进程起始 / import `@prisma/client` 之后 / import `src/lib/prisma` 之后** 三个时点检查 `process.env`,**`CUSTODY_ENC_KEY` 与 `DATABASE_URL` 三个时点都不在**。假设被证伪。

**② 聚合器自己从不加载 `.env`。** 它只从 `.env` 里**抠出 `DATABASE_URL` 那一行**推导测试库址(`:45-55`),其余一概不读。两处起子进程都只是透传**它自己的** `process.env` 再覆盖库址:
- `:360` `run()` —— `env: { ...process.env, DATABASE_URL: TEST_URL, ...extraEnv }`
- `:446-447` 起测试实例 —— `env: { ...process.env, DATABASE_URL: TEST_URL, PORT, ...ADMIN_HOST_OFF }`

于是只有**你的 shell 里恰好 export 了**这个变量时本机才能跑。

**③ `.env` 里有这一行、值非空**(指挥官已核,**只核了存在性,没打印值** —— 你也不许打印)。

**④ 加密层每次调用都现读 env、缺值直接抛**(`src/lib/secretBox.ts:50-51` `encKey()`)。这是对的(fail-closed),**不许改它**。

⚠️ 注释 `:333-337` 还记着上一次在这里栽的坑:第一版写了 `process.env.CUSTODY_ENC_KEY || '<E2E 专用值>'`,**用一把假钥匙盖掉了 `.env` 里的真钥匙**,库里所有用真钥匙加密的行解不开 → fail-closed → 一家供应商 12 款游戏从目录消失 → 一条完全不相干的 E2E 红在「夹具不足」上。**「聚合器不该发明钥匙」这条结论是对的,别推翻** —— 缺的只是「也没把 `.env` 里那把真的传下去」。

## 3. 范围与修法

### 3.1 修法方向(指挥官的推荐,你可以反驳但要写理由)

**只从 `.env` 补齐加密密钥这一类,不整份加载。**

⚠️ **最承重的一条:整份加载 `.env` 会把生产库址带进聚合器进程。** `.env` 里的 `DATABASE_URL` 指向本机 `betting` 库(**本机 `betting` ≠ Fly 线上生产**,但它是 `CLAUDE.md` 红线里「绝不重置、E2E 只能在 `betting_test`」的那个库)。今天两处 spawn 都把 `DATABASE_URL: TEST_URL` 写在展开之后、覆盖得住;但**聚合器进程自己**的 `process.env.DATABASE_URL` 一旦变成生产地址,任何一处**将来新加的** spawn、或聚合器里任何一处直接读 `process.env.DATABASE_URL` 的代码,就会静默打到 `betting`。所以:

- 推荐做法:**白名单**补齐(至少 `CUSTODY_ENC_KEY`;`CUSTODY_ENC_KEY_OLD` 等同族密钥要不要一起,你按 `secretBox.ts` 的读侧判),**只在 `process.env` 里没有时补**(与 Next `loadEnvConfig`、`scripts/db-backup.mjs:43-47`、`scripts/instance-setup.mjs:14-16` 的「不覆盖已有值」同口径);
- **没有 `.env` 时安静跳过**(CI 就是这种情形,密钥来自 `$GITHUB_ENV`),**不许**因此报错;
- 若你坚持整份加载:必须证明**每一处** spawn 与聚合器自身对 `DATABASE_URL` 的读取都被强制成 `betting_test`,并加守卫钉住 —— 这条路守卫面更大,理由写进回报。

### 3.2 一个要你判、判完上报的口子:shell 与 `.env` 各有一把、且不一样

先例:2026-09-02 部署终端里 export 了一把与 `.env` 不同的密钥,shell 优先,新实例读不懂库里任何密文(`test/secretHealthWatchdog.test.ts` 文件头)。部署脚本为此加了一道闸:`scripts/deploySpawn.mjs:85-119`「shell 里的密钥不许盖过 .env」,不一致直接拒绝。

聚合器里同样可能发生:shell 那把会同时喂给测试实例与脚本(两边一致,本轮自己写的密文解得开),但**测试库里上一轮用 `.env` 那把写下的密文会全部解不开** —— 正是 §2 ⚠️ 那次的形态。

**你要做的**:按「shell 优先 · 只提示 · 拒绝运行」三档里选一个推荐项,**写进回报让 PO 定,先按「shell 优先 + 醒目提示(不打印值,只说两把不一致)」落地**。

### 3.3 数同类(先数,再决定修不修)

问题的形状是:**一个 Node 脚本起子进程,子进程需要 `.env` 里的值,而父进程既不加载 `.env`、又假设「子进程会自己装」。**

- 指挥官粗看:`scripts/db-backup.mjs`、`scripts/instance-setup.mjs` **自己加载 `.env`**(不是这个形态);`scripts/deploySpawn.mjs` 有专门的密钥来源核对(不是这个形态)。**这个结论只看了 grep 命中行,不许照抄** —— 你自己逐个核。
- 扫 `scripts/` 下所有 `spawn` / `spawnSync` / `execSync` / `fork` 的调用点,逐个判「子进程要不要 `.env` 里的值、父进程给没给」。回报里给一张表:**文件:行号 · 子进程是什么 · 需不需要 · 给没给 · 判定**。
- 同形态的**只报不修**(除非就在 `test-rewards.mjs` 里),修哪几处由 PO 定。
- 还要核:我自己 scratchpad 里那个最小 runner(照聚合器口径抄的)是同一个病 —— 那不在仓库里,**不用管**,但说明「照聚合器口径写的东西都会继承这个缺口」,所以 `docs/` 里如果有教人「照 `test-rewards.mjs` 的口径起 E2E」的配方,要一起核(`grep -rn "test-rewards" docs/`)。

### 明确不做

- **不改 `src/lib/secretBox.ts`**(fail-closed 是对的);不给它加回退、不发明 E2E 专用钥匙(§2 ⚠️);
- **不改 `.gitea/workflows/deploy.yml`**(CI 路径是好的;要改就停下来升档上报);
- 不改任何 E2E 脚本的业务断言;不动 `prisma/`;不跑 `db push`;
- **任何日志、回报、提交说明里都不许出现密钥值或库址全文** —— 只许说「有 / 没有 / 长度」或「含 `betting_test` 已校验」;
- 不写 `docs/CHANGELOG.md`(指挥官合入时写)。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表逐行过,回报里逐行说命中没命中)

本单**不新增模型**、不改 schema、不碰 `src/`。

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| schema / 业务流程 / 新功能 / 玩家口径 / 后台页 | ❌ | 不碰产品代码 |
| **命令、dev/prod 流程** | 可能 | `docs/operations.md` 若写了本机跑回归要先 export 密钥之类的步骤,改掉 |
| **新的 env 配置项 / 人必须记得去做的一步** | 可能 | `docs/handover-deployment.md`:本机跑 `test:rewards` 的前置条件若写着「shell 里要有 `CUSTODY_ENC_KEY`」,改掉;若没写,说明没写 |
| `.claude/rules/*` | ❌(条件) | 若你认为 `change-discipline.md` 要登记这一条,**写出原文交指挥官转 PO 过目,不许直接提交** |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:修前在**你自己的 worktree**、**shell 里确认没有 `CUSTODY_ENC_KEY`**(`env | grep -c '^CUSTODY_ENC_KEY='` 应为 0 —— 注意 zsh 下这个 0 的退出码是 1,别放在 `&&` 链尾)的前提下,用**聚合器本身**(不是自己写的 runner)跑出至少一条红在 `CUSTODY_ENC_KEY 未配置` 的 E2E,贴原文。**shell 里若本来就有这个变量,修前复现不出来 —— 那不是没问题,是测量条件不对**;先在子 shell 里 `unset` 再测。
- [ ] **两个方向都要断**:
  ① 同一条件下修后,那几条 E2E **越过加密那一步**(红在别处可以,但必须说清红在哪、是不是 master 上已有的);
  ② 守卫:把补齐逻辑拆掉 → 守卫必红,且报错**点名这个密钥**(纪律 ②ᵉ:点不到名的红不算数);
  ③ 守卫:**构造「整份加载 `.env` 让聚合器自身 `process.env.DATABASE_URL` 变成非 `betting_test`」的反例 → 必红**(若你选白名单做法,钉「补齐的键只在白名单内」;若选整份加载,钉「聚合器每一处库址读取都是测试库」)。
- [ ] **CI 形态不回退**:模拟「没有 `.env`、密钥来自环境变量」跑一次补齐逻辑(可以是守卫里的纯函数单测),证明不报错、不覆盖已有值。
- [ ] **不打印敏感值**:回报里贴一段修后聚合器的真实输出开头,证明没把密钥或库址打出来。
- [ ] 数同类表(§3.3)交齐。
- [ ] 聚合器 `:329-337` 那段注释改成与事实一致(保留 ⚠️ 那次的教训原文,在旁边带「勘误」二字说明「Prisma 会顺手装 .env」不成立 —— 纪律 ②ʸ)。
- [ ] 全量验证:`npx tsc --noEmit` / `npm test`(**开工时自己实测基线 `# tests` 并报出来**)/ `npm run docs:check` 全 `EXIT=0`。
- [ ] 回归:**不许裸跑 e2e**,一律经聚合器;跑 `SKIP_HTTP=1 npm run test:rewards` 一轮,报通过数与红的清单,**逐条对照 master 同条件下的结果**(新红 / 既有红 / 由红转绿各几条)。

## 5. 文件触碰面

```
scripts/test-rewards.mjs                 (补齐逻辑 + 改注释)
scripts/<抽出的纯函数模块>                 (新,可选:补齐判定抽成无 IO 的纯函数方便单测)
test/                                    (守卫)
docs/operations.md · docs/handover-deployment.md   (条件:见 §3 回写表)
docs/campaigns/2026-09-13-聚合器加密密钥透传/verify/   (新)
scripts/providerIntegrationFixture.ts     (裁决补充 §8.2:改注释 + 删自编钥匙那一行)
```
**不碰**:`src/` · `prisma/` · `.gitea/workflows/` · 各 E2E 脚本的断言 · `.claude/rules/*`(改法交 PO 过目)· `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- scripts/test-rewards.mjs test/ docs/operations.md docs/handover-deployment.md` —— 有在途就停下来回报。
- **worktree 要软链 `node_modules` 与 `.env`**(否则你测到的是「没有 .env」那一档,不是本机那一档)。
- **Bash 工具是 zsh**:不加引号的变量不拆词,**测试文件逐个写出**,不塞进一个变量;`PIPESTATUS` 为空,采证写 `cmd > f 2>&1; echo "EXIT=$?"`;存在性检查用 `grep -q`,别把期望为 0 的计数放在 `&&` 链尾。
- **只 `git add` 自己动过的路径**,暂存区校验与 `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 不合并、不推远端、不动 master;守卫红了三不许一必须(纪律 ②ᵈ);证伪各自 `cp` 新备份,恢复命令里不许出现 `git`(纪律 ②⁵)。

### 提交
```
回归聚合器从 .env 补齐加密密钥传给子进程(只补缺、不整份加载、不碰库址),并钉住两个方向
```

## 7. 验收方式

- 指挥官在独立 worktree 检出你的提交,**在 shell 里没有该密钥的条件下**跑三绿 + `SKIP_HTTP=1 npm run test:rewards`,对照 master 同条件结果;读守卫与证伪摘要。
- **回报固定五段**:① 做了什么(修法与理由 · §3.2 三档的推荐 · 数同类表)② 物证(逐条 `EXIT=`;修前修后同一条 E2E 的原文;守卫三个方向的报错文案;回归对照表)③ 停下来的问题(§3.2 **必有这一条**)④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**

## 8. 裁决补充(2026-09-13 PO 定 · 台账 D-214)—— 在分支 `claude/wonderful-franklin-8e724d`(`06614339`)上继续,覆盖前文冲突条目

指挥官已核 `06614339`:独立 worktree 三绿(5074 / 5074)· 无密钥进程里补缺只进 `CUSTODY_ENC_KEY`、库址未进入进程 · 不一致提示正常 · 证伪「删掉补缺调用」红且点名。**本版不单独合,补完下面三件一起合。**

### 8.1 两把钥匙不一致 → 拒绝运行(§3.2 PO 选定)
- `FILL_KEYS` 里任一键 `mismatched`(shell 有值且与 `.env` 不同)→ 聚合器**在任何 spawn 之前**非零退出,文案只说键名与改法(`unset` 它,或把新值写进 `.env`),**不打印值与指纹**。仿 `scripts/deploySpawn.mjs` ⓪ 那道闸:**不设逃生口**。
- `emptyInShell`(shell 里设成空串)同样拒绝 —— 你现在的提示本来就要人先 `unset`;若你认为不该拒,写理由上报,先别落。
- 判定放进 `e2eEnvFill.mjs` 的纯函数(例如返回 `{ reject: string[] }`),聚合器只负责退出。
- **守卫两个方向**:① 纯函数:不一致 / 空串 → 拒绝;一致 / 只缺 / 无 `.env` → 不拒(CI 形态不回退);② 接线:把聚合器里的退出判断拆掉 → 必红且点名;另证伪一次「退出写在第一个 spawn 之后」→ 必红。
- 回报贴一段真实输出:子 shell 里 `export CUSTODY_ENC_KEY=<假值>` 跑聚合器,第 0 秒退出、没有起任何步骤、输出里没有假值原文。

### 8.2 `providerIntegrationFixture.ts` 那段同源错误(§3.3 你查出来的,PO 定一起修)
- `:42` 附近注释「import prisma 时会整份装进 .env」加勘误(同一行带「勘误」二字,纪律 ②ʸ),写明真实来源:经聚合器跑时由 `e2eEnvFill` 补缺;单独跑时来自 shell。
- **删掉那行自编钥匙的 `??=`**。先 `grep` 全仓谁依赖它(单测 / 其他脚本)并逐个说明;删后单独跑且 shell 无钥匙时应红在「CUSTODY_ENC_KEY 未配置」—— 那是诚实的红,比与测试实例各用一把钥匙好。守卫钉住它不许回来(按纪律 ②ᵃ 用 `regionFrom`,锚点丢了要炸)。
- `e2e-sweep-verify.ts` / `e2e-scheduler-split.ts` 自编钥匙:**只报不修**,但回报里各说一句它们会不会与测试实例交换密文(会的话才是同一个病)。

### 8.3 测试库残留已清,重跑一轮
- 指挥官已按 PO 批准删掉 `betting_test` 那条 2026-09-05 单腿 `ADJUSTMENT`(-100):事务内复核前置条件与软引用(`ProviderTransaction` / `Transaction` 为 0),删后全库不相抵凭证 **0**。
- 你补完 8.1 / 8.2 后,在 shell 无密钥条件下重跑 `SKIP_HTTP=1 npm run test:rewards`,报总步数与每一步状态;**第 73 步(账本不相抵)若再次变红,说明有脚本在清理夹具时把账户连腿级联删掉、留下单腿凭证** —— 查出是哪一步造出来的,**只报不修**(那是另一类缺陷,数同类后由 PO 定)。
- HTTP 层仍不跑(要构建),回报里照实写「未验」。
- `docs/operations.md:549` 那句过期说明:只报不修。

### 8.4 其余
- 三绿 `EXIT=0`;只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推。
- 提交说明:`回归聚合器:两把加密密钥不一致时拒绝运行;夹具去掉自编钥匙并勘误注释`。
- 回报照 §7 五段;第一句声明档位(预期 **B**)。
