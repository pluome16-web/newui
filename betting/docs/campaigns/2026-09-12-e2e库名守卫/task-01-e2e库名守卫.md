# T01 · 每个 E2E 脚本都要有「只许连测试库」的闸;把聚合器那句「双保险」变成事实

> 独立单(**B 档** · 只动 `scripts/` 与 `test/`,不碰产品代码、不动 schema)。**本单自包含**,新会话零上下文可直接开工。
> PO 2026-09-12 定:另开一张单。来源:战役「六合彩修复」教训 **L-115**(`docs/campaigns/2026-09-11-六合彩修复/plan.md`)。
> **从当前 master 起分支**(⚠️ 远端解析不了,建 worktree 时显式写 `master` 或提交哈希,别用 `origin/master`)。

## 1. 背景:一句没验证过的注释,让一整类风险没人去补

`scripts/test-rewards.mjs`(回归聚合器)第 7-8 行写着:

```
// DATABASE_URL 自动从 .env 推导并把库名换成 betting_test(各脚本内部还有自己的
// betting_test 守卫,双保险);绝不碰生产库。
```

**后半句对一部分脚本不成立。** ⚠️ **勘误(2026-09-12,本单交付后)**:原写「粗查 86 个 `scripts/e2e-*.ts` 里约 **29 个**没有像闸的代码」——那个数是宽松 grep 的产物(要求 `betting_test` 排在 `throw|exit` **之前**,而多行 block 形态里 throw 在前,两行都不命中)。执行会话按自己的判据实测:**e2e 里真实是 3 个**;把判据面扩到**全部 149 个连库脚本的 import 闭包**后是 **141 有闸 / 8 裸奔 / 33 运维脚本**。结论(那句「双保险」不成立)不变,变的只是规模。其中包括 `scripts/e2e-lottery.ts` —— 它只有文件头注释「六合彩服务层 E2E(betting_test 专用)」,**没有一行代码在拦**。

为什么这件事要紧:

- 各 e2e 脚本**自己不读 `.env`**,库址完全来自环境变量(`src/lib/prisma.ts:28` 读 `process.env.DATABASE_URL`,没有就交给 Prisma 报错);
- 而 `.env` 里的 `DATABASE_URL` 指向的是**生产库 `betting`**(聚合器正是把 `/betting?` 替换成 `/betting_test?` 才得到测试库);
- 于是**任何人裸跑一个 e2e 脚本**(`npx tsx scripts/e2e-xxx.ts`),连哪个库完全取决于那一刻环境里有什么。e2e 会建租户、建玩家、下注、结算、写账本分录、发站内信 —— 打在生产库上就是污染,而且**脚本本身不会有任何抱怨**。
- CLAUDE.md 的安全红线原文:「**绝不**重置或对 `betting`(生产)库跑破坏性迁移;E2E/测试只能在 `betting_test`」。现在这条红线**只靠调用方的纪律**守着。

⚠️ **这一单不是「加个检查」,是把一句已经被当成事实引用了很久的注释变成真的。** 那句「双保险」让读到它的人(包括指挥官)相信脚本自己会拦,于是没人去补 —— 与本仓库「把一句没验证过的话钉进守卫/文档等于给它上了锁」是同一形态。

## 2. 范围

### 2.1 逐个脚本补闸

- **判据**:脚本启动时(`main()` 之前或最开头)检查 `process.env.DATABASE_URL`,**不含 `betting_test` 就拒绝启动并退非零**,错误说清「这个脚本只许连测试库,当前库址不含 betting_test —— 用 `npm run test:rewards` 或显式传测试库地址」。
- **口径抽成一处共享**(如 `scripts/assertTestDb.ts`),不要 86 份各写一遍 —— 各写一遍就是 86 份会漂的副本,而且下一个新脚本照抄哪一份全看运气。
- **已经有闸的那些不要重复加**:先数清谁有、谁没有(见 §2.3),有的改成调共享那一份(行为等价,措辞可统一)。

### 2.2 ⚠️ 有一类脚本**本来就该连生产库** —— 不许一律加闸

`scripts/` 下不只有 e2e。这几类是**运维脚本,设计上就要连生产库**:回填(`category-key-backfill.ts` · `geo-backfill.ts` · `playerno-backfill.ts` · `rewards-backfill.ts` 之类)· 导入(`geoip-import.ts`)· 种子(`prisma/seed.ts`)· 部署(`deploy.mjs`)。**给它们加 betting_test 闸会让生产运维动作全部失效** —— 那比现在更糟。

⚠️ **名字会骗人**:`scripts/e2e-backfill.ts` / `scripts/e2e-roundno-backfill.ts` 名字里有 `backfill` 但它们是 **e2e**(测回填逻辑的端到端),该加闸;而 `category-key-backfill.ts` 没有 `e2e-` 前缀却是真运维脚本。**按它实际连谁判,不按文件名判**,逐个看文件头与用途。

做法:**登记表**(在共享模块或守卫里),每个连库脚本声明它属于哪一档 —— `test-only`(必须含 `betting_test`)/ `prod-ok`(运维脚本,不加闸,**必须写清它为什么要连生产库**)。守卫断言「每个连库脚本都在表里、且 `test-only` 的那些真的调了闸」。**新增脚本不登记就红。**

### 2.3 先数清,再动手(本单的第一步)

- 你自己定一个**可复跑的判据**去数「谁已经有真闸、谁只有注释」——⚠️ **不许照抄本派单里那个「约 29 个」**:那是指挥官用 `grep -cE "includes\('betting_test'\)|betting_test.*(exit|throw)"` 粗查出来的,**判据宽松、必然有误差**(战役教训 L-114:文档里写死的数会漂,引用前自己跑一遍)。
- 把你的判据、命令原文、以及数出来的三档(有真闸 / 只有注释 / 运维脚本)清单写进回报。

### 2.4 把聚合器那句注释改成事实

`scripts/test-rewards.mjs:7-8` 那句「各脚本内部还有自己的 betting_test 守卫,双保险」—— 补完闸之后它才成立。**同批修它的措辞**(按纪律 ②ʸ,勘误要带「勘误」二字同行留痕),并指向登记表:哪些脚本在哪一档,别再让人凭这句话推断。

### 明确不做

- 不改任何产品代码(`src/`)、不动 `prisma/schema.prisma`、不跑 `db push` / `prisma generate`;
- 不给运维脚本加测试库闸(§2.2);
- 不改各 e2e 的业务断言与夹具逻辑 —— 本单只加启动闸;
- 不动 `.env`、不连生产库(**一次都不要连**:本单全部工作在 `betting_test` 与源码层完成);
- 不写 `docs/CHANGELOG.md`(B 档一条,由指挥官在合入时写)。

## 3. 交付物与文档回写

| # | 交付物 |
|---|---|
| 1 | `scripts/assertTestDb.ts`(或同等的共享闸)+ 逐个 `test-only` 脚本接上它 |
| 2 | 登记表(`test-only` / `prod-ok` 两档,`prod-ok` 每条写清为什么要连生产库) |
| 3 | 守卫:每个连库脚本都在表里 · `test-only` 的都真的调了闸 · **新增脚本不登记就红** |
| 4 | `scripts/test-rewards.mjs` 那句注释改成事实(带勘误留痕) |
| 5 | 证伪摘要 `docs/campaigns/2026-09-12-e2e库名守卫/verify/` |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过,回报里逐行说命中没命中)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| schema / 业务流程 / 新功能 / 玩家口径 | ❌ | 一行产品代码都不动 |
| 新增模块 / 新文件落点 | ✅(条件) | 新增共享模块在 `scripts/`,`docs/modules.md` 的 AUTO 块只收 `src/` 与 `prisma/`;若它落在 `src/` 就跑 `npm run docs:sync` |
| **新增 npm 脚本 / 人必须记得做的一步** | ✅ **要判** | `docs/handover-deployment.md`:补一句「跑任何 e2e 一律经 `npm run test:rewards` 或显式传测试库地址;脚本现在会拒绝连非测试库」 |
| 后台页面 | ❌ | 不碰页面,**本单没有实机项** |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **两个方向都要断**:① 给一个 `test-only` 脚本喂不含 `betting_test` 的库址 → **拒绝启动、退非零**,报错说得出该怎么跑;② 喂测试库地址 → 照常跑完(**不许把正常路径也拦了**)。两条都要有命令原文与输出。
- [ ] **`prod-ok` 那一档没被误伤**:挑一个运维脚本证明它仍然能连非测试库(不必真跑写操作,证明闸没拦它即可)。
- [ ] 守卫**新增脚本不登记就红**:造一个临时的 `scripts/e2e-zzz-probe.ts` 不登记 → 必红,报错点名它;删掉后恢复绿。
- [ ] 「先证明测量工具是对的」:§2.3 那三档清单要用**你自己的可复跑判据**数出来,命令与输出进回报;与本派单里那个「约 29 个」**对不上时先解释这个数字差**,不许调判据去凑。
- [ ] 全量验证:`npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`(**开工时先自己实测一次基线并报出来** —— 别信派单里写死的数,那是 L-114/L-115 的教训);`npm run docs:check` → `EXIT=0`。判绿只认退出码,采证写 `cmd > f 2>&1; echo "EXIT=$?"`。
- [ ] **回归聚合器仍然跑得通**:`SKIP_HTTP=1 npm run test:rewards` → `EXIT=0`(这是本单最直接的回归 —— 闸加错了它会当场红一片)。

## 5. 文件触碰面

```
scripts/assertTestDb.ts            (新,或同等共享位置)
scripts/e2e-*.ts                   (test-only 那一档逐个接闸)
scripts/test-rewards.mjs           (那句「双保险」注释 + 指向登记表)
test/                              (守卫)
docs/handover-deployment.md        (一句)
docs/campaigns/2026-09-12-e2e库名守卫/verify/  (新)
```
**不碰**:`src/` · `prisma/` · `.env` · 各 e2e 的业务断言与夹具 · `docs/CHANGELOG.md` · `docs/roadmap.md` · 六合彩战役目录。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- scripts/ test/` —— 有在途就停下来回报。
- **一次都不要连生产库**。本单全部工作在源码层 + `betting_test`;要跑 e2e 一律经 `npm run test:rewards` 或自己从 `.env` 推导测试库地址(照 `test-rewards.mjs:34-48` 的口径,把 `/betting?` 换成 `/betting_test?`)。
- **只 `git add` 自己动过的路径**,暂存区校验与 `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 不合并、不推远端、不动 master;守卫红了三不许一必须(纪律 ②ᵈ);证伪各自 `cp` 新备份,恢复命令里不许出现 `git`(纪律 ②⁵)。

### 提交
```
E2E 只许连测试库:共享启动闸 + 两档登记表 + 守卫;聚合器那句「双保险」改成事实
```

## 7. 验收方式

- 指挥官在独立 worktree 检出你的提交跑三绿 + `SKIP_HTTP=1 npm run test:rewards`,读登记表与证伪摘要。
- **回报固定五段**:① 做了什么(附三档清单与你的判据命令)② 物证(逐条 `EXIT=`;两个方向 + 误伤检查 + 新增脚本必红的报错文案)③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**第一句声明档位(B)与理由。**
