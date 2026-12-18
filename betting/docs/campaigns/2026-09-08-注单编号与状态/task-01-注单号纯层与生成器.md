# T01 · 注单号纯层 + 生成器

> 战役「注单编号与状态整改」第 1 单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md` · PRD `docs/prd/2026-09-08-round-number-and-status.md`(**PO 已批,2026-09-08**)。
> 本单是整个战役的地基:后面 8 单都调这里产出的函数。**只写两个新 lib + 一个新测试,不碰任何既有代码。**

## 1. 背景

一笔注单今天在平台里有三套互相对不上的号:后台注单页显示 25 位 cuid(`cmryvs3gq000exsenzlj0r60r`,人念不出、工单里抄错一位就查不到)· 玩家钱包流水显示 `<游戏码>:<内部用户id>:<第几注>`(而且把内部用户 id 印在了玩家界面上)· 三方给的是局号或交易号,看对方下发什么。玩家端连局号都不显示,所以「请提供单号」这条客服路径对玩家是断的。

战役要给每一笔注单一个**人能念、客服能查、三条业务线通用**的 16 位号。**本单只做「号长什么样、怎么生成、怎么显示、怎么解析」这一层纯逻辑**;号存哪张表(T03)、谁来发(T03)、存量回填(T04)、界面露出(T06/T07/T08)都不在本单。

这件事有一份**可直接照搬推理的先例**:2026-08-29 给玩家加「玩家编号」时把口径写在 `src/lib/playerNoSpec.ts`、生成器单独放 `src/lib/playerNoGen.ts`、分配与重试放 `src/lib/playerNo.ts`。本单照这个三层结构做前两层。

## 2. 范围 + 明确不做

### 做

**新建 `src/lib/roundNoSpec.ts`** —— 纯层:无 IO、无 `import`(一个都不要)、无 `server-only`、无 `crypto`、无 `Math.random`。导出:

| 导出 | 签名 / 值 | 口径 |
|---|---|---|
| `ROUND_NO_LEN` | `16` | 总位数。**唯一定义在这里**,gen 与测试都引它,不许手抄字面量 16 |
| `ROUND_NO_RAND_LEN` | `10` | 随机段位数,同上不许手抄 |
| `ROUND_NO_RE` | 正则 | `YYMMDD` + 10 位数字;**月必须 01–12、日必须 01–31**(写成 `/^\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])\d{10}$/`)。随机段**允许前导零**(见下) |
| `isValidRoundNo(v)` | `(v: string \| null \| undefined) => boolean` | 形态校验,喂 `ROUND_NO_RE` |
| `roundNoFrom(siteDay, rand)` | `(siteDay: string, rand: () => number) => string` | 生成。`siteDay` 收 **`YYYY-MM-DD`**(就是 `siteTime.siteDate()` 的输出格式);内部转成 `YYMMDD`;`rand` 返回 `[0,1)` |
| `formatRoundNo(no)` | `(no: string) => string` | 展示形态 `260908-1234567890`(第 6 位后插一个 `-`)。形态不合法时**原样返回**,不抛(展示层不许因为一条坏数据整页炸) |
| `parseRoundNo(q)` | `(q: string \| null \| undefined) => string \| null` | 输入解析:**剥掉所有非数字字符**,剩下的恰好 16 位且过 `ROUND_NO_RE` 才返回,否则 `null` |
| `looksLikeRoundNo(q)` | `(q: string \| null \| undefined) => boolean` | `parseRoundNo(q) !== null`。给搜索框决定「按号精确查」还是「当关键字模糊查」 |

四条实现口径,**每条都有理由,别自由发挥**:

1. **随机段允许前导零**(`0000000000` 是合法随机段)。这与玩家编号「首位不为 0」**不冲突也不矛盾**:那条是因为整个编号就是那串数字,前导零会被 Excel / 表单自动填充吃掉;而注单号的前 6 位是 `YYMMDD`,2026–2099 年首位恒为 `2`,整串号不存在前导零,所以随机段可以用满 10¹⁰ 的空间。
   > ⚠️ 在 spec 文件头写一句:`YY` 走到 `00`(2100 年)时整串号首位变 0,那时要重新考虑位数语义。**不是现在的问题,但要留一句话。**
2. **`roundNoFrom` 拿到不是 `YYYY-MM-DD` 的 `siteDay` 必须抛错**,不许兜底成某个默认日期。理由是一个真实的陷阱:`siteDate()` 对非法时间**返回 `'—'`**(不是抛错,见 §3 取证 ④),照 `'—'` 拼出来的号是畸形的,而它**不会报错**——库里会静默混进一批查不到的号。抛错让它在开发期就炸。
3. **`rand()` 返回 1 时要夹紧**(违反 `[0,1)` 契约时会算出 11 位随机段 = 17 位号)。`playerNoSpec.playerNoFrom` 已经这么做了,照抄那一行注释的思路。
4. **`parseRoundNo` 只认完整 16 位**。输了 8 位数字**不认**(当他在搜别的东西);玩家编号是 10 位,与 16 位不会撞。

**新建 `src/lib/roundNoGen.ts`** —— 生成器:`export function newRoundNo(siteDay: string): string`,内部 `import crypto from 'node:crypto'` 用**加密级随机源**(照 `playerNoGen.cryptoRandom`:`crypto.randomBytes(6).readUIntBE(0,6) / 2**48`),调 `roundNoFrom`。
- **不许带 `server-only`**、不许 import prisma —— `prisma/seed.ts` 与回填脚本要在普通 Node 下用它(先例理由见 §3 取证 ③)。
- 文件头写一句:含 `node:crypto`,**客户端组件不许引它**(浏览器打不进 `node:` 内置模块,真构建会失败;`test/clientBundleSafety.test.ts` 会挡)。

**新建 `test/roundNoSpec.test.ts`** —— 行为断言 + 源码守卫,判据见 §4。

### 明确不做

- **不建表、不动 `prisma/schema.prisma`**(T03 做);
- **不写「分配」层**(`roundNo.ts`:按锚查、撞号重试、事务内发号 —— 全是 T03);
- **不接任何调用点**(engine / 两个 wallet / lottery —— T03);
- **不碰任何既有文件**,除了 §3 说的那个 AUTO 清单块(且带条件);
- **不写 `docs/CHANGELOG.md`** —— 战役的 CHANGELOG 由指挥官写(裁决 D-73);
- 不做 `ROUND_NO_*` 之外的常量、不做 i18n、不做 React 组件。

## 3. 交付物(每条附取证命令及其输出)

| # | 文件 | 状态 |
|---|---|---|
| 1 | `src/lib/roundNoSpec.ts` | 新建 |
| 2 | `src/lib/roundNoGen.ts` | 新建 |
| 3 | `test/roundNoSpec.test.ts` | 新建 |
| 4 | `docs/modules.md` 的 AUTO 清单块 | **条件性**,见取证 ⑥ |
| 5 | 证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-01/*.log` | 新建,≥4 份 |

### 取证 ① 三个目标文件此刻都不存在(所以是纯新建,不会覆盖别人的东西)

```
$ ls src/lib/roundNo* test/roundNo* 2>&1 | tail -2
(eval):1: no matches found: src/lib/roundNo*
```

### 取证 ② 口径层的先例与要照搬的三条推理

```
$ sed -n 36,48p src/lib/playerNoSpec.ts
/** 编号位数。**改它要连带想清楚存量怎么办** —— 已发出去的编号不能变长。 */
export const PLAYER_NO_LEN = 10;
...
export const PLAYER_NO_RE = /^[1-9][0-9]{9}$/;
export function isValidPlayerNo(v: string | null | undefined): boolean { ... }
```

`playerNoSpec.ts` 文件头写着三条设计口径(随机不自增 / 首位不为 0 / 存字符串)与一句「全平台唯一,不是租户内唯一」。**注单号的 spec 文件头要写同样规格的说明**,并写明与玩家编号的两处差异:带日期前缀(碰撞压力只落在当天那一格)· 随机段允许前导零(理由见 §2 口径 1)。

### 取证 ③ 生成器为什么必须单独一个文件、且不许带 `server-only`

```
$ head -20 src/lib/playerNoGen.ts
 * ── 为什么单独一个文件(2026-08-29)────────────────────────────────────────
 * 三个调用方对「能 import 什么」的要求互相冲突:
 *   · 注册路由 / 回填脚本 → 走 `playerNo.ts`(它带 `server-only` + prisma,做分配与重试)
 *   · **`prisma/seed.ts`** → 用自己的 `PrismaClient`,不该被拖进 `src/lib/prisma` 那条引用链
 * 于是把「纯生成」这一段拆出来:**无 `server-only`、无 prisma**,只依赖 crypto 与口径层。
 * 拆的价值不在省一次 import,在于**生成规则仍然只有一处**
```

$ `grep -n "function cryptoRandom" -A 3 src/lib/playerNoGen.ts` →
```
function cryptoRandom(): number {
  // 取 6 字节(48 位)再归一化
  return crypto.randomBytes(6).readUIntBE(0, 6) / 2 ** 48;
}
```
48 位熵映射到 10¹⁰(约 33.2 位)够用,且远离浮点精度边界。**照抄这个随机源。**

### 取证 ④ `siteDate` 的输出格式,以及它对非法输入返回 `'—'`(§2 口径 2 的那个陷阱)

```
$ grep -n "export function siteDate" -A 4 src/lib/siteTime.ts
48:export function siteDate(at: Date | string | number, tzOffsetMin: number): string {
49-  if (!valid(at)) return BAD;
50-  const w = wall(at, tzOffsetMin);
51-  return `${w.getUTCFullYear()}-${p2(w.getUTCMonth() + 1)}-${p2(w.getUTCDate())}`;

$ grep -n "const BAD" src/lib/siteTime.ts
41:const BAD = '—';
```

所以 `siteDay` 参数收 `YYYY-MM-DD`;`'—'` 必须被 `roundNoFrom` 抛错挡住。
**`roundNoSpec.ts` 不要 import `siteTime`** —— 保持零依赖,由调用方(T03)负责传 `siteDate()` 的结果。

### 取证 ⑤ 源码守卫的写法先例(含一个必须避开的坑)

```
$ grep -n "strip" test/playerNo.test.ts | head -2
16:const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
59:  const gen = strip(read('src/lib/playerNoGen.ts'));

$ sed -n 68,80p test/playerNo.test.ts
  assert.match(gen, /crypto\.randomBytes/, '没用加密级随机源');
  assert.ok(!/Math\.random/.test(gen), '用了 Math.random —— 编号可预测…');
  // ⚠️ 扫 `gen`(已剥注释)不是原文 —— 文件头注释里正写着「**无 `server-only`**」,
  // 连注释一起扫会把「说明它没有」当成「它有」而红(本仓第八次同类,纪律 ②ʸ)。
  assert.ok(!/server-only/.test(gen), 'playerNoGen 带上了 server-only …');
  const spec = strip(read('src/lib/playerNoSpec.ts'));
  assert.ok(!/crypto|Math\.random/.test(spec), '口径层自己取随机数了 —— 它就不再可单测');
```

**照抄这一整套,包括 `strip`**:本单的 spec 文件头会写着「不许用 `Math.random`」「无 `server-only`」这些字样,**不剥注释就扫会恒红**(这个坑在本仓库已经栽过八次,规矩在 `.claude/rules/change-discipline.md` 纪律 ②ʸ)。

### 取证 ⑥ 新增 2 个 lib 文件会让 `docs:check` 变红(AUTO 清单块要重生成)

```
$ npm run docs:check 2>&1 | tail -2
docs:check 通过 — 清单与代码一致(94 模型 / 186 路由 / 356 lib)。
EXIT=0
```

`docs/modules.md` 的 `<!-- AUTO:inventory -->` 块里有一份 `src/lib` 文件名清单(356 个),加 2 个会漂。

**处置分两种情况,别搞混**:
- 跑 `npm run docs:check`,**只有**你这两个新文件造成的漂移 → 跑 `npm run docs:sync`,把重生成的 `docs/modules.md` 一起提交;
- 报告里还列出**别人在途的文件名**(别的会话新加了 lib 但还没提交)→ **不要 `docs:sync`**(会把别人的在途文件名写进文档),原样留着,在回报里写明。对方提交时 prebuild 会自愈。这条写在 `CLAUDE.md`「并行会话」最后一段。

⚠️ **不要跑 `npm run build`** —— 它第一步 `prisma generate` 会重写共享的 Prisma 客户端,可能弄死本机正在跑的实例。

### 取证 ⑦ 测试怎么跑

```
$ grep -n '"test"\|"typecheck"' package.json
19:    "typecheck": "tsc --noEmit",
31:    "test": "tsx --test test/*.test.ts",
```

测试文件写法:`import { test } from 'node:test'` + `import assert from 'node:assert/strict'`(见 `test/playerNo.test.ts` 前 3 行)。

## 4. 完成判据(逐条可判定)

### 行为断言(喂数据真跑,不许 grep 源码代替)

- [ ] **B1 形态**:`roundNoFrom('2026-09-08', () => 0.5)` 返回 16 位串,前 6 位 `260908`,过 `isValidRoundNo`。
- [ ] **B2 确定性**:同一个 `siteDay` + 同一个固定 `rand` → 两次调用结果完全相同(纯函数)。
- [ ] **B3 前导零合法**:`rand: () => 0` → 随机段是 `0000000000`,总长仍是 16,`isValidRoundNo` 为真。
- [ ] **B4 上界夹紧**:`rand: () => 1`(违反契约)→ 结果仍是 **16 位**,不是 17 位。
- [ ] **B5 非法日期抛错**:`roundNoFrom('—', rand)` / `'2026-9-8'` / `'20260908'` / `''` 四种都**抛错**(不是返回畸形号)。**`'—'` 这一条必须单独有一个用例**,并在注释里写明它来自 `siteDate` 的非法输入返回值。
- [ ] **B6 月日范围**:`isValidRoundNo('2613081234567890')`(月 13)与 `('2609321234567890')`(日 32)都为 **false**。
- [ ] **B7 展示往返**:`formatRoundNo('2609081234567890') === '260908-1234567890'`;`parseRoundNo(formatRoundNo(x)) === x`。
- [ ] **B8 展示不抛**:`formatRoundNo('abc')` 原样返回 `'abc'`,不抛。
- [ ] **B9 输入宽容**:`parseRoundNo` 对 `'2609081234567890'`、`'260908-1234567890'`、`' 260908 1234567890 '` 三种都返回同一个 16 位串。
- [ ] **B10 输入严格**:15 位 / 17 位 / 含字母 / 空 / `null` / 月日越界 → 全部 `null`。
- [ ] **B11 不与玩家编号撞**:`looksLikeRoundNo('1234567890')`(10 位玩家编号)为 **false**。
- [ ] **B12 位数单源**:测试里断言 `ROUND_NO_LEN === 16` 且 `ROUND_NO_RAND_LEN === 10`,并且生成结果长度 `=== ROUND_NO_LEN`(**用常量算,不写字面量 16**)。

### 源码守卫(照取证 ⑤ 的写法,一律先 `strip` 剥注释)

- [ ] **S1** `roundNoGen.ts` 剥注释后 **match** `crypto\.randomBytes`。
- [ ] **S2** `roundNoGen.ts` 剥注释后 **不含** `Math.random`。
- [ ] **S3** `roundNoGen.ts` 剥注释后 **不含** `server-only`(seed 与回填脚本要用它)。
- [ ] **S4** `roundNoSpec.ts` 剥注释后 **不含** `crypto`、`Math.random`、`server-only`、`prisma`,且 **不含 `import`**(纯层零依赖)。
- [ ] **S5** `roundNoGen.ts` 剥注释后 **不含** `randomBytes` 以外的自造随机(即不许除 `cryptoRandom` 外再写第二个随机源),且**必须 import `roundNoFrom`**(生成规则只有一处,不许自己拼日期+随机)。

### 证伪(纪律 ②′:写完守卫**当场**拆掉它守的东西,看它红不红。不红就不是守卫,是注释)

≥4 份,每份留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-01/<名>.log`,**末行必须是 `EXIT=1`**:

- [ ] **F1** 把 `roundNoGen` 的 `crypto.randomBytes(...)` 换成 `Math.random()` → S1/S2 必须红。
- [ ] **F2** 删掉 `roundNoFrom` 的夹紧那一行 → B4 必须红。
- [ ] **F3** 删掉 `roundNoFrom` 的日期校验(改成不抛、直接拼)→ B5 必须红,**且 `'—'` 那一条要在红的名单里**。
- [ ] **F4** 把 `ROUND_NO_RE` 的月日范围放宽成 `\d{6}` → B6 必须红。

**证伪的恢复纪律(硬要求,本仓库为此栽过三次)**:
- 改文件前先 `cp` 一份字节级备份,**备份与修改写在同一条命令里**;
- 恢复**只用那份备份**,恢复命令里**不许出现 `git`**(`git checkout <file>` 恢复的是上次提交,不是「改之前」—— 本仓库因此抹掉过两次未提交的工作);
- **每次证伪各自 `cp` 一份新备份,用完即弃,不跨证伪复用**(复用旧备份 = 用一个更早的状态覆盖你刚写完的东西);
- 恢复后 `grep` 一次关键行,确认真的回到了改前状态。

### 收尾

- [ ] `npx tsc --noEmit; echo EXIT=$?` → `EXIT=0`
- [ ] `npm test 2>&1 | tail -5; echo EXIT=$?` → `EXIT=0`,且 **`# tests` 总数比开工前多**(总数掉了 = 有文件没跑起来;只看 `# fail` 看不出来)。
  > ⚠️ 判绿只认退出码。**不许用 `| head -N` 判断有没有错误** —— npm 的 banner 占开头几行,错误在末尾,`head -3` 恒定看不到 tsc 的报错,本仓库为此连续多轮宣布过假绿。
- [ ] `npm run docs:check` 按取证 ⑥ 两种情况之一处置

## 5. 文件触碰面(指挥官据此排他)

```
src/lib/roundNoSpec.ts      (新)
src/lib/roundNoGen.ts       (新)
test/roundNoSpec.test.ts    (新)
docs/modules.md             (仅 AUTO 块,且带条件)
docs/campaigns/2026-09-08-注单编号与状态/verify/task-01/   (新,证伪留档)
```

**全部是新文件**,与本战役其余各单、与主工作树上任何在途改动都不相交 —— 这就是本单排在第一批的原因。
**除此之外一个文件都不许动。** 发现别处要改 → 写进回报,不要顺手改(那是别的单的触碰面)。

## 6. 规矩摘要

### 并行会话(这棵树上常有多个会话同时在写)

- **只 `git add` 自己动过的路径;禁 `git add -A` / `git add .`** —— 实撞过:一次 `-A` 把另一会话未提交的文件卷进不相干的提交,归属全乱且零报错。**不认识的路径一个都不碰。**
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径。`git commit` 交的是**整个暂存区**,不是「你刚 add 的那几个」——「只 add 自己的」管得住自己的手,管不住别人往索引里放东西。见过两次:一次某单的提交带走了另一单的全部工作。
- **凡本单要写的 `docs/*.md`(这里只有 `docs/modules.md`),开工前 `git status -- docs/modules.md` 查一遍**;在途就一个字都不碰,在回报里写明。
- **不合并、不推远端、不动 master** —— 推远端只等 PO 点头。
- 报「推没推」前先 `git fetch` —— 别的会话会往 master 推。
- **别跑 `npx prisma db push` / `generate` / `npm run build`**:本单不动 schema,而这几条会重写共享的 Prisma 客户端,可能弄死本机在跑的实例。

### 本单涉及的 rule

- `src/lib/` 有本地 `CLAUDE.md`(资金/认证),编辑时会自动加载 —— 照它办。
- **`.claude/rules/change-discipline.md`**:动手前过一遍。本单直接相关的四条 ——
  ②′ 写完守卫立刻证伪 · ②ʸ 扫源码要先剥注释(见取证 ⑤)· ②⁵ 证伪备份只用 `cp`、恢复不许用 `git` · ②ᶜ 决定钱数/身份的纯函数不许长在带 `server-only` 的文件里(否则等于零单测且不报错)。
- TypeScript:named export 优先;**禁 `any`**;注释只在意图不明显时写,不留注释掉的代码或 `console.log`。
- 金额铁律本单不涉及(号是字符串标识,不参与任何算术)—— 但**号一律存/传字符串,不许转 number**(16 位虽在安全整数内,转了之后前导零与格式全丢)。

### 提交

一个提交即可,信息写业务语言,例如:
```
T01 注单号纯层与生成器:16 位 YYMMDD+10 位随机、密码学随机源、展示/解析口径
```
末尾按仓库约定加 `Co-Authored-By:` 那一行。

## 7. 验收方式

- **谁验**:指挥官核**机械证据**(不信自述):交付物逐个 `ls` · 在**独立 worktree 检出你那个提交**跑 `npx tsc --noEmit` 与 `npm test`(主树常年混着别人的在途改动,主树的绿不算数)· 证伪留档逐份 `tail -1` 是 `EXIT=1` 且份数 ≥4 · `git show --stat` 列出的文件全部在 §5 触碰面内(出界一个就退回)。
- **条款在哪**:就是本单 §4,逐条对。
- **不需要开浏览器** —— 本单没有任何界面(渲染层的实机验收在 T06/T07/T08)。
- **回报固定五段**,少一段按未完成处理:
  1. 做了什么(文件级)
  2. 物证(判据命令的输出**末行带 `EXIT=`**;证伪留档路径)
  3. 停下来的问题(没有就明写「无」)—— 遇到 `CLAUDE.md` 第 0 步「必须问」的五类(范围 / 归属 / 口径 / 与既有冲突 / 真金)**停下来问**,别猜一个默认值往下做;能从文档或先例推断的自己定,写明「我选了 X,因为 Y」
  4. 未做的与原因
  5. **自曝**:这轮踩的坑 / 犯的错,有就写,没有就明写「这轮没有」
