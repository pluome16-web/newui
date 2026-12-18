# T01 · 收窄 typecheck 检查面 + 清残留构建产物与 worktree

> 战役 `docs/campaigns/2026-09-11-开发速度优化/`(**plan 已由 PO 批准 2026-09-11**)。
> **阶段一 · 纯收益单。** 与 T02 / T04 触碰面零相交,可同时跑。

## 1. 背景(零上下文可读)

`npm run typecheck` 实测超过 2 分钟没跑完。**原因不是代码变多了。**

`tsconfig.json` 的 `include` 写的是 `**/*.ts` / `**/*.tsx`,`exclude` 只有 `node_modules`。
于是 tsc 除了真正要检的 `src/`(868 个文件),还在检:

| 检查面 | 文件数 |
|---|---|
| `.claude/worktrees/` 里 12 个残留 worktree(每个是 src+test 整份副本) | 4923 |
| `.next` / `.next-3000` / `.next-verify` / `.next-dev` 的生成类型 | 558 |
| `test/` · `scripts/` | 293 + 175 |

**这是个正反馈**:并行会话每开一个 worktree,typecheck 就永久多背约 1100 个文件。
同时这些副本还污染搜索 —— 同一个 `CLAUDE.md` 在仓库里有 13 份,`grep` 出来要先判断哪个是真的。

## 2. 范围 + 明确不做

**做**:
1. 收窄 `tsconfig.json` 的 `exclude`:加 `.claude`、`.next-3000`、`.next-verify`、`.next-dev`、`.next-dev-t09`
   —— **只加这五个。`scripts/` 与 `test/` 一律不排除**(复核结论,见 §2 明确不做)
2. 同步清掉 `include` 里指向已删目录的 `.next-3000/types` / `.next-verify/types` / `.next-dev/types`
   —— **必须与删目录同一批**,拆开的中间态是 include 指向不存在的目录
3. `git worktree remove` 掉已合入 master 的残留工作树 + `git worktree prune` + `git gc`
4. 删 `.next-3000` / `.next-verify` / `.next-dev` / `.next-dev-t09` 四个旧构建目录(保留 `.next`)

**明确不做**:
- **不删任何分支** —— 只删工作树目录,分支一条不动
- 不动 `src/` · `test/` · `prisma/` · `docs/`
- 不碰 `.next`(当前 prod 构建)· 不跑 `npm run build`(它第一步 `prisma generate` 会重写共享 Prisma 客户端,可能弄死本机跑着的实例)

> ⚠️ **`.next-verify` / `.next-3000` 不是垃圾,是正当产物**:`next.config.mjs` 支持
> `distDir: process.env.NEXT_DIST_DIR`,验收实例正是靠 `NEXT_DIST_DIR=.next-verify npm run build` 建到别处的。
> 删它们**可以**(下次验收会重建),但要知道这是一个**取舍**:从 `include` 里去掉它们的 `types` 后,
> 验收构建产生的路由类型不再进 typecheck ——**代码是同一份,漏检的只是生成的路由类型**,
> 而它们重建后又会把检查面涨回去。回报里明写这一条取舍,别当成纯收益。
- **不排除 `scripts/`(175 个文件)**。复核:排掉它只省约 12% 的检查面,却让不被任何地方 import 的
  独立脚本失去类型检查,而 `scripts/` 下有 `sweep-signer` / `payout-signer` 这类碰钱的常驻进程。
  真要分拆,另开一份 `tsconfig.scripts.json` 单独跑,**不在本单做**
- **不排除 `test/`** —— 同理,守卫本身写错类型没人拦
- 不做 test / scripts 的独立 tsconfig 分拆 —— 本单只砍垃圾面,不动有效面

## 3. 交付物

1. 改后的 `tsconfig.json`
2. 回报里一张「改前 / 改后」对照表:tsc 实际检查面文件数 · typecheck 秒数 · 工作目录体积

## 4. 完成判据

1. **先证明测量工具是对的**(协议 §3 必填):
   - 耗时用 `/usr/bin/time -p` 取,**退出码单独取、不经管道**
   - **先解释这个数与诊断里「>2 分钟未跑完」的差**:诊断是在桥接挂载上测的,本机磁盘应更快。
     若本机改前原始耗时明显低于 2 分钟,先说明差在哪,再谈提升幅度 —— 不许拿桥接的数当本机基线
   - 检查面用 `npx tsc --noEmit --listFiles | grep -v node_modules | wc -l` 取,改前改后各一次
2. **改后 `npm run typecheck` ≤ 60 秒**,附秒数
3. 检查面文件数改后 **≤ 1650**(868 `src/` + 293 `test/` + 175 `scripts/` + `next-env` + 当前 `.next/types` 283)。
   > ⚠️ **判据更正(指挥官 2026-09-11)**:原写 ≤1600 是**我的算术错误** —— 上面这串自己加起来
   > 就是约 1620。T01 实测 1616,**是达标的**,不是超标。
   > 另:原文说「主要砍掉 4923 个 worktree 副本」**已证伪(L-90)** —— 那些文件从来没进过检查面,
   > 实际砍掉的只是 3 个旧构建目录的路由类型(1891 → 1616)
4. **删 worktree 前逐个查合入状态**:`git worktree list` + `git branch --merged master`。
   **已知 `t14-closeout` 与 `capture-pk-fix` 未合入 master**,其中 `t14-closeout` 还占着
   `.claude/worktrees/` 里的目录 —— **这一个不许动,回报里单列出来报 PO**。
   其余每一个都要在回报里写明「分支 X 已合入 master,删的只是工作树目录」
5. `npm run typecheck` · `npm test` · `npm run docs:check` 三绿
6. 工作目录体积改前 / 改后 `du -sh` 对照

## 5. 文件触碰面

`tsconfig.json` · `.claude/worktrees/` 下已合入分支的工作树目录(删)· `.next-3000/` `.next-verify/`
`.next-dev/` `.next-dev-t09/`(删)。**不碰 `src/` `test/` `prisma/` `docs/` `package.json` `.next/`。**

开工前 `git status` 查在途(诊断时有 12 个文件长期未提交,别卷进来)。

## 6. 规矩摘要

并行会话五条(提交只 `git add` 自己动过的路径 · 禁 `git add -A` · 报推没推前先 `git fetch`)。
**本单相关**:`git worktree remove` 会拒绝有未提交改动的工作树 —— 遇到就停下报 PO,
不要加 `--force` 冲掉别人的在途工作。

## 7. 验收方式

PO 核(六条判据逐条带数字 · 未合入分支单列 · 分支一条没删)。战役收口时并入 §1 验收标准第 1、6 条。
