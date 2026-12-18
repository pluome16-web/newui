# T13 · 派单自检守卫加一条:改数据库结构的单,触碰面必须带上报登记册

> 战役「注单编号与状态整改」第 13 单。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md`(教训 **L-81** · 裁决 **D-140**)。**从 master 起分支**(`8bde663` 或更新)。

## 1. 背景

派单自检守卫 `test/taskSpecCriteria.test.ts` 扫所有进行中战役的派单,今天查三条规矩(量测类要先证明测量工具 · 碰页面要写实机证据 · 碰 `src/` 要带文档回写表)。
T03(新建注单号登记表)的派单**漏了一层必然连带的改动**:`test/capture.test.ts` 要求 schema 里**每一个 model** 都在 `src/lib/reporting.ts`
的上报中心清单(`CAPTURE_INCLUDED_TABLES`)或排除清单(`CAPTURE_EXCLUDED_TABLES`)里登记归属 —— 新建一张表不登记,全量测试当场红。
T03 执行会话撞红后停下来问、PO 同意出界,才补上。这是「派单凭记忆列连带项、漏的永远是那个连带项」**同一形态的第四次**(L-70 / L-72 / L-76 / L-81)。
PO 2026-09-11 定:把这一条也做成守卫。

## 2. 范围 + 明确不做

- 在守卫里加第四条规矩(名字你定,如 `captureRegistry`),照现有三条的形状写(判定抽纯函数 · 进 `RULES` 表 · 豁免按规矩分开登记 · 真实扫描一条):
  - **触发**:派单第 5 节「文件触碰面」(已按现有规矩切掉「不碰 / 只读」等不算触碰的部分)含 `prisma/schema.prisma`;
  - **通过**:第 5 节同时列了 `src/lib/reporting.ts`,**或者**第 2 / 3 节明确写了「不新增模型 / 不新增表 / 只加列」这类表态(只给已有表加列不需要登记归属,取证 ②);
  - 具体谓词由你定,注释写理由。**口径偏向「宁可多红」**:认不出表态就当没写,守卫红一次看得见;放过一张新建表的单,执行时才撞红、还要停下来问。
- 报错文案点名缺什么:「触碰面改了 schema,但没列 `src/lib/reporting.ts`(新建的 model 必须登记上报归属,`test/capture.test.ts` 查);只加列的单请在第 2 / 3 节写明『不新增模型』」。
- **规矩之前派出的单登记豁免**(`why` 写「派单早于规矩」),名单用守卫自己的口径跑出来,**不许手数**;指挥官粗扫为 4 张(取证 ③),你跑出来的数不同先解释差在哪。
- 协议 `docs/commander-protocol.md` §3 第 5 条(T11 / T12 补过的那句之后)加一句:第 5 节含 `prisma/schema.prisma` 的单,须同时列 `src/lib/reporting.ts`,或在第 2 / 3 节表态「不新增模型」,守卫会查。只加句,不重编号。

### 明确不做
- 不改另外三条规矩的判定、不改收口判定;不改任何派单与 plan;不改 `src/lib/reporting.ts` / `test/capture.test.ts` 本身;不写 `docs/CHANGELOG.md`(D-73)。

## 3. 交付物与取证

- 交付物:`test/taskSpecCriteria.test.ts`(新规矩 + 构造样例 + 豁免)· `docs/commander-protocol.md`(一句)·
  证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-13/*.log`(≥3 份,末行 `EXIT=1`;`.gitignore` 有 `*.log`,用 `git add -f`)。
- 取证(master `8bde663`,2026-09-11,指挥官核过):

```
① 守卫的现有结构(test/taskSpecCriteria.test.ts)
:104  export function stripNonTouch(line)      (T12:否定词 / 只读切割)
:168  type Rule = 'measuring' | 'liveEvidence' | 'docWriteback';
:175  const GRANDFATHERED: Array<{ file; rule: Rule; why }> = [
:272  export function touchSurface(text)       :314  export function docWritebackVerdict(text)
:322  const RULES: Record<Rule, { judge; clause }> = {
:611 / :616 / :621  三条「活战役里…(登记豁免除外)」真实扫描

② 上报归属按 model 登记(test/capture.test.ts:17)
「捕获归属:每个 model 必须显式登记(加表不登记 = 这里直接红)」
missing = MODELS.filter(m => !CAPTURE_EXCLUDED_TABLES.has(m) && !CAPTURE_INCLUDED_TABLES.has(m))
src/lib/reporting.ts:20  CAPTURE_EXCLUDED_TABLES   :140  CAPTURE_INCLUDED_TABLES
→ 只给已有表加列,不需要改 reporting.ts;新建 model 才需要。

③ 进行中战役里触碰面含 schema、没列 reporting.ts 的派单(指挥官粗扫,以守卫口径为准)
2026-09-02-对账优化/task-01-审查与设计.md
2026-09-02-法币充值支付/task-03-服务端接入与配置面.md
2026-09-08-注单编号与状态/task-03-注单号落库与三条下注链路接号.md
2026-09-09-打码实时读配置/task-04-收口.md
```

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 schema / 业务流程 / 新模块 / 功能状态 / 功能清单 / 知识库 / 交接文档 | ❌ | 本单只改测试文件与协议一句,不碰任何业务代码与玩家口径 |
| 指挥官协议(流程约定) | ✅ | `docs/commander-protocol.md` §3 第 5 条加一句(PO 同意 T13 即同意这句) |
| CHANGELOG | ❌(不归你) | D-73 |

## 4. 完成判据

- [ ] **构造 fixture,守卫两个方向都要断**:触碰面含 `prisma/schema.prisma` 且没列 `reporting.ts`、也没表态 → 红,报错点名 `src/lib/reporting.ts`;
  列了 `reporting.ts` → 过;没列但第 2 / 3 节写了「不新增模型」→ 过;`prisma/schema.prisma` 只出现在「不碰 / 只读」之后 → 不管;触碰面没有 schema → 不管。
- [ ] 真实扫描:进行中战役的派单全部通过或已登记豁免;名单与守卫口径一致(数字差先解释)。
- [ ] 证伪 ≥3 份,报错点名被拆项:去掉「列了 reporting.ts 就过」→ 那条样例红;去掉「表态不新增模型就过」→ 那条样例红;删掉一条真实豁免 → 真实扫描点名那张单。
- [ ] 收尾:`npx tsc --noEmit`、`npm run docs:check` → `EXIT=0`;`npm test` → `EXIT=0`(master 现在全绿),`# tests` 只增不减。

## 5. 文件触碰面

```
test/taskSpecCriteria.test.ts
docs/commander-protocol.md
docs/campaigns/2026-09-08-注单编号与状态/verify/task-13/   (新,证伪留档)
```
**不碰** `src/`、`prisma/`、任何派单、任何 plan、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 从 master 起分支,在自己的 worktree 里做;开工先 `git -C /Users/luckin/Documents/AI/betting-saas status --short -- test/taskSpecCriteria.test.ts docs/commander-protocol.md`,有在途就停下来回报。
- 只 `git add` 自己动过的路径,禁 `-A`;暂存区校验与提交写在同一条命令里。
- 不合并、不推远端;不跑 `npm run build` / `prisma generate` / `db push`。
- 证伪在独立 worktree:只用 `cp` 备份恢复,恢复命令里不许出现 `git`,恢复后 `cmp`;判绿只认退出码,并确认报错点名被拆项(文件本身能加载)。
- 守卫红了三不许(②ᵈ):不许改判定 / 加豁免 / 改被扫内容的措辞让它绿;本单登记的豁免必须是守卫自己跑出来的真红。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;**变量紧挨中文或冒号时一律写成 `${…}`**(zsh 会把 `$B:s…` 当修饰符,bash 会把紧跟的中文字节读进变量名 —— 本战役各踩过一次);可能为 0 的 `grep -c` 写 `|| true`。

### 提交
```
T13 派单自检守卫:改数据库结构的单须带上报登记册(或表态不新增模型)
```

## 7. 验收方式

指挥官按协议 §8.3 八条核;合入等 PO 点头(PO 已同意做本单)。回报固定五段:① 做了什么(判定口径一句话)② 物证(命令末行带 `EXIT=`;证伪留档;豁免名单与取证 ③ 的差)③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。
