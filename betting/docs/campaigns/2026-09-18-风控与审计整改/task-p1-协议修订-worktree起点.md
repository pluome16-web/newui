# TP1 · 指挥官协议修订:子代理 worktree 的真实起点,与开工第一步「先确认含派单提交」

> 战役「风控与审计整改」流程单。派单模式:自动。档位 **B**(规则文本:按 CLAUDE.md「改规矩本身怎么定档」至少 B 档,**改动原文要 PO 过目** —— 指挥官合入前把 diff 原文转 PO)。
> 依据:教训 L-147(`docs/campaigns/2026-09-18-风控与审计整改/plan.md` §3a)· 裁决 D-318 ③(PO 同意修订)。

## 1. 背景

协议 `docs/commander-protocol.md` §8.4′ 写着「`isolation: "worktree"` 是从 **HEAD** 检出的」。2026-09-18 实测:本战役 T01、T02 两个子代理的 worktree 都停在 `origin/master`(`1d9a40e7`),比本地 master 落后 143 个提交 —— 派单文件在那里不存在。两个子代理都是自己发现后快进到派单提交才开工的;没发现的话,会在旧代码上实现,合并时撞一大片。这是「交接文件对方看不见」第二次出现(第一次是 L-68:草稿未提交),按协议 §6 第 ③ 档要升级成机器判据 / 固定动作,不再只靠「记得」。

同一轮两个子代理还都把大日志写进 `docs/` 触发了体积守卫(`docsEvidenceSize`,300 KiB)—— 守卫已经会红,这里只在尾注加一句省掉那一轮返工。

## 2. 范围 + 明确不做

### 做
1. **§8.4′**:把「是从 HEAD 检出的」改成实测事实(起点是 `origin/master`;本仓库本地 master 常年领先远端,两者可能差上百个提交),保留「未提交就等于对子代理不存在」那条推论,并补上「已提交但未推送,同样可能不存在」。
2. **§8.2 固定尾注**加两条(逐字抄进尾注代码块):
   - 「**开工第一步**:`git merge-base --is-ancestor <派单提交> HEAD`;不含就 `git merge --ff-only <派单提交>`;快进不了就停下来报,不许在旧代码上开工。」(指挥官在提示词里给出派单提交号)
   - 「原始日志(全量测试输出、E2E 长输出)一律存成 `.log`(已被忽略),`docs/` 里只放摘要 —— 文档体积守卫限 300 KiB。」
3. **§8.3 核验第 1 条**补一步:`git -C <worktree> merge-base --is-ancestor <派单提交> HEAD` 必须成立(子代理分支的基点含派单提交)。
4. **§8.1** 表里 `isolation` 那一行的「为什么」一格,若有与起点相关的说法,同步改准。

### 明确不做
- **不改** `### 8.3 ` 与 `### 8.4′` 这两个标题的写法 —— `test/heavyGate.test.ts:247` 按这两个标题切段做断言,改了标题守卫会失锚。
- 不改协议其余章节;不改任何战役 plan 或派单。

## 3. 交付物与取证

- `docs/commander-protocol.md`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 协议本身 | ✅ | 本单就是它 |
| 其余各行 | ❌ | 不改代码 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `2fbd29bd`,2026-09-18,指挥官核过)

```
$ grep -n "HEAD\*\* 检出" docs/commander-protocol.md
412:`isolation: "worktree"` 是从 **HEAD** 检出的。任务单靠提示词带过去,不受影响;但任务单里
$ grep -n "commander-protocol\|regionFrom(protocol" test/heavyGate.test.ts
246: const protocol = readFileSync(join(ROOT, 'docs/commander-protocol.md'), 'utf8');
247: const verifyAndMerge = regionFrom(protocol, '### 8.3 ', '### 8.4′', 'heavyGate:协议 §8.3–§8.4');
$ git rev-parse origin/master  → 1d9a40e7(T01 / T02 worktree 的起点)
```

## 4. 完成判据

### 先证明测量工具是对的
- 回报给出新旧 `# tests` 总数,**先解释这个数与改前的差**(本单不加测试,差应为 0);说不清差在哪 = 工具不可信,别往下判绿。只看 `# fail` 会把「有文件没跑起来」看成绿。

- 第 2 节四处逐条落地;尾注那两句逐字出现在 §8.2 代码块里。
- `test/heavyGate.test.ts` 与 `test/taskSpecCriteria.test.ts` 绿(前者按标题切段;后者扫活战役派单)。
- `npm test` · `npm run docs:check` 末行 `EXIT=0`;回报给出新旧 `# tests` 总数。
- 回报 ① 里贴出**完整 diff 原文**(指挥官转 PO 过目)。

## 5. 文件触碰面

- 写:`docs/commander-protocol.md`
- **不碰** 其他任何文件。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验;**合入前 diff 原文交 PO 过目**,PO 点头才合。
