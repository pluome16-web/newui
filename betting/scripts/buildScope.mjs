// 「这个脏路径进不进构建」的**唯一**判据。两个消费方共用:
//   · `scripts/deploy.mjs` 的工作树干净闸(决定拦还是只警告)
//   · `scripts/gen-build-info.ts` 的 `-dirty` 后缀(决定 /api/health 怎么自报)
//
// ── 为什么必须同一份 ────────────────────────────────────────────────────────
// 各写一遍的话会出现「闸放行了、而健康检查说 dirty」这种自相矛盾 —— 部署的人
// 看到两个互相打架的结论,下一步就只剩「再跑一次看看」。这条要求原本写在
// deploy.mjs 的注释里,而注释不是守卫(`test/deployCleanTree.test.ts` 钉住)。
//
// ── 为什么是「白名单不进构建」而不是「白名单进构建」──────────────────────
// 反过来列(枚举 src/ prisma/ … 才拦)是**名单式判据**:每加一个会进构建的新路径
// 就要有人记得回来补一行,漏掉时的表现是**静默放行** —— 根目录新加一个
// `middleware.ts` / `instrumentation.ts`,或者换个名字的源码目录,闸都会当它不进构建。
// 本仓库为这个形态付过一次代价(`.gitignore` 逐个列 `.next` / `.next-dev` / `.next-verify`,
// 漏掉的 `.next-3007` 把 1976 个构建产物文件提交进了版本库)。
// 所以这里**只列证明得了「不进构建」的那些**,其余一律按进构建处理:
// 新路径默认拦下,是**看得见**的噪音;默认放行,是看不见的洞。
//
// 判据一句话:**这个路径会不会影响 `next build` 的产物,或影响这次部署起来的进程?**
// 判「不会」要拿得出证据(没有任何 src/scripts 代码 import 它、或它的产出另有已跟踪的落点)。

/** 不进构建的路径(前缀以 `/` 结尾表示目录,否则是精确文件名)。
 *  `why` 不是装饰:改这张表时必须能写出同样强度的一句话,写不出来就说明该拦。 */
export const NON_BUILD = [
  { prefix: 'docs/', why: '文档与文档生成器。prebuild 确实会跑 docs/*.gen.* 与 docs-check,但它们的产出只回写文档;没有任何 src 代码 import docs/(已 grep 核过)' },
  { prefix: 'test/', why: '只在 `tsx --test` 下跑,不进 next build 的产物。注意它仍是本次前置 `npm test` 的输入 —— 脏了会另有一行提示' },
  { prefix: 'design-system/', why: '设计包原件(参考资料)。2026-09-20 起没有任何脚本把它拆进 src(原来的 `fgg:split` 与 `src/styles/fgg/` 已随亚洲版首页删除),构建不读它' },
  { prefix: '.claude/', why: '给 AI 协作者的规则与本地设置,运行时不读' },
  { prefix: '.gitea/', why: 'Gitea Actions 工作流 —— 管的是 Fly 那条发布路径,与本机这次构建无关' },
  { prefix: 'Dockerfile', why: '容器镜像描述。本脚本走的是 `npm run start` → `next start`,不读它' },
  { prefix: 'docker-compose.yml', why: '同上:容器编排,本脚本这条路径不读' },
  { prefix: 'fly.toml', why: '同上:Fly 部署描述,本脚本这条路径不读' },
  { prefix: '.dockerignore', why: '影响的是 docker 打包面,不影响本机 next build 的产物' },
  { prefix: '.gitignore', why: '影响的是 git 的可见面,不进产物' },
  { prefix: 'README.md', why: '文档' },
  { prefix: 'CLAUDE.md', why: '文档(给 AI 协作者的路由器)' },
];

/** 这条路径会进构建 / 影响运行时吗?表里没写明「不会」的一律算会(见文件头)。
 * @param {string} path 仓库相对路径(`git status --porcelain -z` 给的那种,不带引号)
 * @returns {boolean}
 */
export function affectsBuild(path) {
  const p = String(path);
  // 前缀匹配一律带 `/` 边界,精确名一律全等 —— 否则 `docs/` 会顺手放过 `docsX/`,
  // 而那正是本仓库反复栽过的「这个名字是不是别的名字的前缀」。
  const exempt = NON_BUILD.some((e) => (e.prefix.endsWith('/') ? p.startsWith(e.prefix) : p === e.prefix));
  return !exempt;
}

/** 解析 `git status --porcelain -z` 的输出。
 *
 *  用 `-z` 而不是默认格式,是因为默认格式**会给非 ASCII 路径加引号并转义**
 *  (本仓库的 docs/campaigns 下全是中文路径),照着切会拿到一条不存在的路径。
 *  `-z` 下重命名/复制写成两条:`XY <新路径>\0<旧路径>\0`(没有 ` -> `)。
 * @param {string} stdout
 * @returns {{ xy: string, path: string }[]}
 */
export function parsePorcelainZ(stdout) {
  const toks = String(stdout).split('\0').filter((t) => t !== '');
  /** @type {{ xy: string, path: string }[]} */
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    // 每条主记录必然是 `XY<空格><路径>`。不是这个形状就**当场炸**,绝不硬切下去 ——
    // 2026-09-05 干跑实撞:`gen-build-info.ts` 对 porcelain 输出做了 `.trim()`,
    // 把第一条的前导空格吃掉(` M` → `M `),路径整体错位一个字符
    //(`docs/plan.md` → `ocs/plan.md`)→ 不再命中 `docs/` → 被判成进构建 →
    // **闸放行了而它照打 `-dirty`**,正是这次改动要消灭的那种自相矛盾。
    // 静默错切只会让两边给出打架的结论;抛出来的话,下一个人当场就知道错在哪。
    if (toks[i].length < 4 || toks[i][2] !== ' ') {
      throw new Error(`porcelain 记录不是 \`XY <路径>\` 的形状:${JSON.stringify(toks[i])}\n`
        + '常见原因是调用方对 `git status --porcelain -z` 的输出做了 trim —— '
        + '状态字段的前导空格是有意义的,trim 掉会让每条路径错位一个字符。');
    }
    const xy = toks[i].slice(0, 2);
    out.push({ xy, path: toks[i].slice(3) });
    if (xy.includes('R') || xy.includes('C')) {
      // 旧路径单独成条,且**同样要判**:从 src/ 改名到 docs/ 也是动了构建面
      const from = toks[++i];
      if (from !== undefined) out.push({ xy, path: from });
    }
  }
  return out;
}

/** 把脏项分成「进构建」与「不进构建」两堆。
 * @param {string} stdout `git status --porcelain -z` 的原始输出
 * @returns {{ build: { xy: string, path: string }[], other: { xy: string, path: string }[] }}
 */
export function splitDirty(stdout) {
  const all = parsePorcelainZ(stdout);
  return { build: all.filter((e) => affectsBuild(e.path)), other: all.filter((e) => !affectsBuild(e.path)) };
}

/** 工作树该拦、该警告、还是本来就干净 —— **判定本身**,与怎么打印无关。
 *
 *  之所以连「拦还是警告」都收进这个无 IO 的纯模块:源码守卫分不出
 *  「字符串还在,但它指的东西变了」(纪律 ②ˣ)。判定留在 deploy.mjs 里的话,
 *  守卫只能 grep 分支形状 —— 而把 `build.length === 0` 写反、或把两个分支调个个儿,
 *  grep 一样命中。收进来之后,守卫喂真实的 porcelain 输出进去跑一遍。
 *
 *  · `clean`  什么都没脏
 *  · `warn`   只有不进构建的路径脏 —— 放行,但要把清单和结论打出来
 *  · `block`  有进构建的路径脏 —— 拒绝(**在停实例之前**)
 *  · `bypass` 同上,但 DEPLOY_ALLOW_DIRTY=1 显式放行,成功输出要留痕
 * @param {string} stdout `git status --porcelain -z` 的原始输出
 * @param {{ allowDirty?: boolean }} [opts]
 */
export function decideDirty(stdout, opts = {}) {
  const { build, other } = splitDirty(stdout);
  const action = build.length === 0
    ? (other.length === 0 ? 'clean' : 'warn')
    : (opts.allowDirty ? 'bypass' : 'block');
  return { action, build, other };
}
