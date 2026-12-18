// 「同步起子进程、收它的输出」的口径,只有这一份 —— 部署脚本(deploy.mjs)与
// E2E 回归聚合器(test-rewards.mjs)共用。
//
// ── 缘起(2026-09-11 实撞)─────────────────────────────────────────────────
// `npm run deploy` 的前置检查报「单测 未通过 —— 实例没有停」,而同一棵树上直接跑
// `npm test` 是 4564/4564 全绿。根因不在测试:`spawnSync` 收输出有个缓冲上限
// `maxBuffer`,**不写就是 1MB**(1,048,576 字节),而 `npm test` 的完整输出那天是
// 1,050,182 字节 —— 输出塞满缓冲区(约第 4544 条用例处)时 Node 把子进程杀掉(ENOBUFS),
// 退出码不是 0,于是被判成「未通过」。两件事叠在一起才变成一次误导:
//   ① 上限没写 —— 测试数只会涨,不修的话**之后每一次部署都会被挡**;
//   ② 原因没打 —— `error` 从来不看,于是「没跑完」和「跑完了、没过」说成了同一句话,
//      排查方向从第一步就指向「测试坏了」。
// 当天是用 `DEPLOY_SKIP_CHECKS=1` + 手工跑完同样三项检查部署的。
//
// ── 为什么抽成这个文件 ────────────────────────────────────────────────────
// 「子进程是没过,还是根本没跑完」是个判定口径(纪律 ②ˣ):grep 源码只能证明某个名字
// 出现过,证明不了它判得对。抽成无 IO 的纯函数,守卫就能把**真的子进程结果**
//(真撞一次 ENOBUFS、真被信号杀一次)喂进来跑 —— 见 `test/deploySpawnBuffer.test.ts`。
// 那个文件同时钉着 deploy.mjs 里每一处同步子进程都带着下面这个上限。
//
// ── 同日第二处:E2E 回归聚合器(数同类)────────────────────────────────────
// `scripts/test-rewards.mjs` 的 `run()` 是同一个写法:没写上限、只看退出码。而它的第二步就是
// `npm test` —— 那天在 worktree 里原样跑 `npm run test:rewards`,第二步报「失败于「单测」」,
// 截到的最后一段输出全是 `ok`。它的判定是文件末尾的 `stepFailure`,守卫在
// `test/e2eAggregatorSpawn.test.ts`。

/** 收输出的同步子进程一律用这个上限。当前最大的那份(`npm test`)约 1MB,
 *  256MB 留两个数量级以上的余量;真撞到这里说明输出本身出了问题 —— 那时会被
 *  `abortReason` 说成「超过缓冲上限」,不会再被说成「未通过」。 */
export const SPAWN_MAX_BUFFER = 256 * 1024 * 1024;

/**
 * 子进程**没跑完**的原因;跑完了(不管退出码是不是 0)返回 null。
 *
 * 只有返回 null 时才能说「未通过」—— 那是子进程自己给出的结论。
 * 返回字符串时结论是「**不知道**」:它被中途杀掉或根本没起来,输出只收到一半。
 *
 * @param {{ status: number | null, signal: string | null, error?: Error & { code?: string, path?: string } }} r spawnSync 的返回值
 * @returns {string | null}
 */
export function abortReason(r) {
  const e = r.error;
  // ENOBUFS 时子进程被杀,而 status / signal 长什么样取决于子进程是谁(2026-09-11 实测):
  //   · 直接子进程是 node → status=null、signal 有值;
  //   · 经 npm 转一手(部署脚本就是这样)→ npm 收到 SIGTERM 后自己以 1 退出,status=1、signal=null。
  // 所以只有 error 说得出真相,必须最先判:先判 signal 会说成「被信号杀掉」,先判 status 会说成「未通过」。
  if (e?.code === 'ENOBUFS') return '子进程的输出超过了缓冲上限(maxBuffer),被 Node 中途杀掉(ENOBUFS)';
  if (e?.code === 'ENOENT') return `找不到命令 \`${e.path ?? '?'}\`,子进程根本没起来`;
  if (e) return `子进程没能跑完:${e.code ?? ''} ${e.message}`.trim();
  if (r.signal) return `子进程被信号 ${r.signal} 杀掉(常见原因:系统内存不足、被手动终止)`;
  return null;
}

/** 前置检查(停机**之前**)失败时的整段说明。`cmdline` 是给人复跑用的那条命令。 */
export function precheckFailure(label, cmdline, r) {
  const why = abortReason(r);
  if (why === null) {
    return `${label} 未通过 —— **实例没有停,线上仍在运行**。\n`
      + '修好再部署;确需强行部署:DEPLOY_SKIP_CHECKS=1 npm run deploy';
  }
  return `${label} 没跑完 —— ${why}。**实例没有停,线上仍在运行**。\n`
    + `这不是「${label}没过」,是结论未知:上面打出来的只是它被杀掉之前的那一段输出。\n`
    + `先单独跑一次 \`${cmdline}\` 看它自己的结论 —— 那边绿、这里红,问题在部署脚本,不在代码。\n`
    + '确需强行部署:DEPLOY_SKIP_CHECKS=1 npm run deploy';
}

/** 构建(停机**之后**)失败时的整段说明。这一步实例已经停了,绝不能说「实例没有停」。 */
export function buildFailure(r) {
  const why = abortReason(r);
  if (why === null) return '构建失败 —— 未启动任何实例,线上保持停机状态。';
  return `构建没跑完 —— ${why}。未启动任何实例,线上保持停机状态。\n`
    + '这不一定是代码的问题:先单独跑一次 `npm run build` 看它自己的结论,再决定修什么。';
}

/**
 * E2E 回归聚合器(`scripts/test-rewards.mjs`)每一步的判定:**通过返回 null**,否则返回整段说明。
 *
 * 「通过」只认「跑完了、退出码 0」:没跑完的一步哪怕退出码碰巧是 0 也不算过 ——
 * 它后半截的断言一条都没跑,算成 ✓ 就是把半截输出当成了绿。
 * 真的红(跑完了、退出码非 0)仍是原来那句「失败于「X」。」。
 *
 * @param {string} name 步骤名
 * @param {string} cmdline 给人复跑用的那条命令
 * @param {{ status: number | null, signal: string | null, error?: Error & { code?: string, path?: string } }} r spawnSync 的返回值
 * @returns {string | null}
 */
export function stepFailure(name, cmdline, r) {
  const why = abortReason(r);
  if (why === null) return r.status === 0 ? null : `失败于「${name}」。`;
  return `「${name}」没跑完 —— ${why}。\n`
    + `这不是「${name}」没过,是结论未知:上面打出来的只是它被杀掉之前的那一段输出。\n`
    + `先单独跑一次 \`${cmdline}\` 看它自己的结论(聚合器替每一步把 DATABASE_URL 换成了 betting_test,手跑也要指向 betting_test)——\n`
    + '那边绿、这里红,问题在聚合器,不在被测代码。';
}
