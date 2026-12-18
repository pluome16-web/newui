# T12 · 派单自检守卫:「只读」标注的路径不算触碰(急单)

> 战役「注单编号与状态整改」第 12 单。**本单自包含**。2026-09-10 以卡片直接派出(当时 master 全量红、派单文件落不了地),
> 本文件是同一份派单的存档,master 恢复可落地后随台账提交。
> **急**:不修的话 master 的全量测试一直红,所有人往 master 的合入都会被拦住。

## 1. 背景

派单自检守卫 `test/taskSpecCriteria.test.ts`(本战役 L-76 / T11,2026-09-10 已合 master)扫所有进行中战役的派单,
其中一条:派单第 5 节「文件触碰面」出现 `src/`,第 2 或第 3 节就必须有一张逐行勾过的「文档回写」表。

判「碰没碰 `src/`」时,守卫会切掉每行「不碰 / 不许碰 / 不要碰 / 不动 / 绝不」之后的内容,**但没有把「只读」算进去**。

master `ba94999` 新增了 `docs/campaigns/2026-09-10-核销与台账/task-01-两张核销表.md`,它的第 5 节原文:
```
- **写**:`docs/inventory/`(两份新文件)· `docs/CHANGELOG.md`(一条)
- **只读**:`docs/inventory/` · `docs/reviews/` · … · `prisma/schema.prisma` · `src/`(只 grep 取证)
- **不碰** `src/` 的任何写入,**不碰** `test/`,**不碰** `scripts/`
> 本节不含 `src/` 写入,故不需要「文档回写」表。
```
守卫却报它「触碰面含 src/ 业务代码,但第 2 / 3 节没有文档回写表」。**派单写得对,守卫判错了。**
按 change-discipline ②ᵈ:守卫红错了就修守卫,并在注释里写明原判定错在哪;**不许给那张派单加豁免,也不许改它的措辞**。

## 2. 范围 + 明确不做

- 触碰面判定改成:用「只读」标注的路径(`**只读**:…`,以及同一处的「只 grep」「参照」这类说明)不算触碰。实现由你定,注释写清理由。
- 硬约束(两个方向都要成立):
  - 一行里既有只读又有写入时,写入那部分照样算(如「只读 `docs/x.md`,改 `src/lib/y.ts`」仍算碰了 `src/`);
  - 原有的「不碰」切割照旧生效。
- 协议 `docs/commander-protocol.md` §3 第 5 条(T11 补的那句)列了否定词清单「不碰 / 不许碰 / 不要碰 / 不动 / 绝不」,把「只读」加进去,与守卫一致。只改这一处措辞,不重编号。
- **明确不做**:不改任何派单与 plan(含核销与台账那张)· 不碰 retiredMechanisms 那条红(另一份草稿里「责任博彩」的问题,归那份草稿的作者)· 不给任何派单登记豁免 · 不写 CHANGELOG。

## 3. 交付物与取证

- 交付物:`test/taskSpecCriteria.test.ts` · `docs/commander-protocol.md` 一处措辞 ·
  证伪留档 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-12/*.log`(≥3 份,末行 `EXIT=1`;`.gitignore` 有 `*.log`,用 `git add -f` 提交)。
- 取证(master,2026-09-10):
  - 否定词正则:`const NEGATION = /\*{0,2}(?:不碰|不许碰|不要碰|不动|绝不)/;`
  - `ba94999` 上 `npm test` 红 2 条:① 「活战役里碰 src/ 的每张派单,第 2 / 3 节都有文档回写表」点名核销与台账 task-01(**本单要修的误判**);
    ② 「已决定不做的机制,名字不许以活形态出现」点名 `draft-2026-09-10-口径与守卫收口批.md:86`(**不归本单**)。

## 4. 完成判据

- [ ] 构造 fixture,守卫**两个方向都要断**:「**只读**:`src/`(只 grep 取证)」判为没碰 `src/` · 「只读 `docs/x.md`,改 `src/lib/y.ts`」仍判为碰了 `src/` · 原有「不碰」样例照旧通过。
- [ ] 真实扫描:核销与台账 task-01 不再被点名,且**没有**为它登记任何豁免。
- [ ] `npm test` 只剩已退役机制守卫(`test/retiredMechanisms.test.ts`)那 1 条红(若那份草稿的作者已修好则全绿);回报写清 `# tests` 的算式。
- [ ] 证伪 ≥3 份,报错点名被拆项:去掉「只读」处理 → 只读样例红;只读整行都不算(连后面的写入一起丢)→ 混合行样例红;去掉「不碰」处理 → 原有样例红。
- [ ] `npx tsc --noEmit`、`npm run docs:check` → `EXIT=0`。

## 5. 文件触碰面

```
test/taskSpecCriteria.test.ts
docs/commander-protocol.md
docs/campaigns/2026-09-08-注单编号与状态/verify/task-12/   (新,证伪留档)
```
**不碰**任何派单、任何 plan、`src/`、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 从 master 起分支,在自己的 worktree 里做;开工先 `git -C /Users/luckin/Documents/AI/betting-saas status --short -- test/taskSpecCriteria.test.ts docs/commander-protocol.md`,有在途就停下来回报。
- 只 `git add` 自己动过的路径,禁 `-A`;暂存区校验与 commit 写在同一条命令里。
- 不合并、不推远端、不跑 `npm run build` / `prisma generate` / `db push`。
- 证伪在独立 worktree:只用 `cp` 备份恢复,恢复命令里不许出现 `git`,恢复后 `cmp` 核一次;判绿只认退出码,并确认报错点名被拆项。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;可能为 0 的 `grep -c` 写 `|| true`;模拟类脚本把恢复挂在 `trap` 上。

## 7. 验收方式

指挥官按协议 §8.3 八条核。回报固定五段:① 做了什么 ② 物证(命令末行带 `EXIT=`)③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。
