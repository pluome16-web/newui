// 发布说明 §5「出问题怎么退回」的正文(纯函数,无 IO)。
//
// ── 为什么抽出来 ────────────────────────────────────────────────────────────
// 这一段是运维**照着敲**的命令,而它平时不会被走到、只在出事那天才走 —— 天然没有被证伪的机会。
// 留在生成器的模板字符串里,守卫只能 grep「命令文本还在不在」,证明不了「照着敲能不能退回去」。
// 抽成纯函数后,`test/deployPipeline.test.ts` 把生成出来的命令**在临时 git 仓库里真跑一遍**(含推到远端)。
//
// ── 为什么不用 `git revert <起>..<止>`(2026-09-14 实测后改)────────────────
// 区间里含合并提交时(本仓库推 master 的常态:多会话合入 + 与远端汇流都会留下合并提交),
// 它先撤掉排在后面的普通提交,再撞上合并提交报 `commit … is a merge but no -m option was given`
// 停下,工作区停在「撤了一半」;加 `-m 1` 则反过来在普通提交上报错。
// 现在的写法是「做一个与旧提交**同一棵树**的新提交」,结果只由旧提交决定,与区间形状无关。
//
// ── 为什么在新建的工作树里做(2026-09-14 汇流岗实测补充)─────────────────────
// `git restore --source=<旧> -- .` 会覆盖当前目录里所有被跟踪的文件 —— 在主树里做,
// 别人(或自己)还没提交的改动会被一起抹掉。所以基于 `origin/master` 另建一个工作树,推 `HEAD:master`。
// 推之前先列出本次终点之后远端又多了哪些提交:有别人在我们之后推过的话,退回会把他的也抹掉。
//
// ── 动了数据库时:只留 `prisma/schema.prisma`,且提交信息必须带 `[skip-ci-checks]` ──
// 连 schema 一起退 → CI 改库那步判定要删表删列 → 「拒绝数据丢失」红 → 代码发不出去。
// 只留 schema → 旧代码 + 新 schema 过不了 CI 测试闸(2026-09-14 汇流岗在 cbe97ac 上实测:
// 全量单测红 1 条「捕获归属:每个 model 必须显式登记」,旧代码的登记表里没有新表)→ 闸红了,
// 改库与发布都不跑 → 同样退不回去。两条路都堵,所以动库的退回提交要带 CI 的紧急逃生口:
// 它只跳过测试闸里的各个步骤(job 本身算成功),改库那步因 schema 没变是空操作,发布照常。
// **schema 没变时两样都不出**:那时退回后的树与上一版完全一致,它当初过过测试闸,没理由绕开。
// 判据是「本次区间里 `prisma/schema.prisma` 变了没有」(生成器的 `schemaChanged`),**不是** `dbTouched`
// (整个 `prisma/`,只改 seed.ts 也算 → 白带一个逃生口)也**不是** `ddlLikely`(含 migrations 目录,
// 只动迁移文件时 schema 仍是同一份)。保留 schema 那一步与逃生口挂在同一个参数上,同进同退 ——
// 逃生口存在的唯一理由就是那一步(2026-09-14 汇流岗提出)。
// 「旧树 + 新 schema 跑全量单测」不放进单测里跑(一轮 110 秒 + 测试套里跑测试套);
// 守卫钉的是「这里用的标记与 deploy.yml 认的逃生口是同一个字面量」—— 标记一改名,退回就静默失效。

/** CI 测试闸的紧急逃生口,字面量必须与 `.gitea/workflows/deploy.yml` 里的一致(守卫钉着)。 */
export const SKIP_CI_TOKEN = '[skip-ci-checks]';

/** 本段唯一的命令块。在仓库根目录执行;真正的改动发生在旁边新建的工作树里。 */
export function rollbackCommands({ fromSha, toSha, schemaChanged }) {
  const dir = `../rollback-${fromSha}`;
  return [
    'git fetch origin',
    `git log --oneline ${toSha}..origin/master   # ← 除了发布说明那一个提交还有别的 = 之后又有人推过,停,先报 PO`,
    `git worktree add -b rollback/${fromSha} ${dir} origin/master`,
    `cd ${dir}`,
    `git restore --source=${fromSha} --staged --worktree -- .`,
    ...(schemaChanged
      ? ['git restore --source=HEAD --staged --worktree -- prisma/schema.prisma   # ← 库结构保持现状,只退代码']
      : []),
    `git commit -m "退回到 ${fromSha}${schemaChanged ? `(保留数据库结构)${SKIP_CI_TOKEN}` : ''}"`,
    'git push origin HEAD:master   # 再次触发自动部署,回到改动前的行为',
  ];
}

/** §5 正文(不含标题)。只出**一个**命令块 —— 两块并列的话,运维可能两块都敲。 */
export function rollbackSection({ fromSha, toSha, schemaChanged }) {
  const dir = `../rollback-${fromSha}`;
  return [
    'Fly 是「推什么发什么」,所以**退回 = 做一个与改动前代码一模一样的新提交,再推一次**。',
    '',
    `在仓库根目录执行。命令会在旁边新建工作树 \`${dir}\` 并在里面操作,**不碰你当前目录里的任何改动** ——`,
    '在当前目录直接 `git restore … -- .` 会把还没提交的改动一起抹掉。',
    '',
    '```bash',
    ...rollbackCommands({ fromSha, toSha, schemaChanged }),
    '```',
    '',
    '**第二行的输出要看**:列出的是本次发布之后远端又多出来的提交。正常只有发布说明那一个;',
    '还有别的,说明另一位开发在我们之后推过,照这样退会把他的提交一起抹掉 —— 停下,先报 PO。',
    '',
    `推完回到原目录清理:\`cd - && git worktree remove ${dir}\`。`,
    '',
    '**不要用 `git revert <起>..<止>`**:区间里有合并提交时(本仓库推 master 的常态),它会先撤掉后面的普通提交、',
    '再撞上合并提交报错停下,停在「撤了一半」的状态(2026-09-14 实测)。上面的写法只看旧提交长什么样,与区间形状无关。',
    '',
    '也不要 `reset --hard` + 强推:强推会让别人的本地与远端分叉;新提交留痕,要撤销这次退回就再恢复一次。',
    '',
    schemaChanged
      ? [
          `⚠️ **本次改了 \`prisma/schema.prisma\`,所以命令里多了两样:保留 \`prisma/schema.prisma\` 的那一行,和提交信息末尾的 \`${SKIP_CI_TOKEN}\`。**`,
          '',
          '- **为什么留 schema**:连 schema 一起退的话,流水线会看到「库里有这列、schema 里没有」,判定要**删列** ——',
          '  于是数据库那步报错中止,**代码也跟着发不出去**。多留一个没人用的列是无害的(旧代码根本不认识它)。',
          `- **为什么必须带 \`${SKIP_CI_TOKEN}\`**:旧代码配新 schema 过不了 CI 的测试闸 —— 新表在旧代码的登记表里没有,`,
          '  「捕获归属:每个 model 必须显式登记」那条单测会红(2026-09-14 实测)。闸红了,改库与发布都不会跑。',
          '  这个标记只跳过测试那几步;改库那步因 schema 没变是空操作,发布照常。',
          '- **退回完成后要补一件事**:CI 会留一条「落地后必须补跑 `npm run test:rewards`」的警告 —— 照做。',
        ].join('\n')
      : '本次 `prisma/schema.prisma` 没变:退回后的代码与上一版本完全一致,它当初过过测试闸,**不用带 CI 逃生口**。',
  ].join('\n');
}
