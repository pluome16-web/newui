/**
 * 「这个脚本只许连测试库」的启动闸 —— **全仓唯一一份**。
 *
 * ── 它补的是哪个洞(2026-09-12,战役「E2E 只许连测试库」T01)────────────────
 * 各 e2e 脚本**自己不读 `.env`**,库址完全来自环境变量(`src/lib/prisma.ts` 读
 * `process.env.DATABASE_URL`)。而 `.env` 里那一行指向的是**生产库 `betting``** ——
 * 回归聚合器 `scripts/test-rewards.mjs` 正是把 `/betting?` 换成 `/betting_test?`
 * 才得到测试库。于是**任何人裸跑一个 e2e**(`npx tsx scripts/e2e-xxx.ts`),
 * 连哪个库完全取决于那一刻环境里有什么;而 e2e 会建租户、建玩家、下注、结算、
 * 写账本分录 —— 打在生产库上就是污染,**脚本本身不会有任何抱怨**。
 *
 * CLAUDE.md 的安全红线原文:「E2E/测试只能在 `betting_test`」。补这道闸之前,
 * 这条红线只靠调用方的纪律守着,而聚合器的注释已经把「各脚本内部还有自己的
 * betting_test 守卫」当成事实引用了很久 —— 那句话对 1/3 的脚本不成立
 *(勘误见 `scripts/test-rewards.mjs` 头部)。
 *
 * ── 为什么是一份共享函数,不是每个脚本各写一行 ────────────────────────────
 * 补之前已有 57 个脚本各写了一遍 `if (!/betting_test/.test(…)) throw`,措辞六七种。
 * 各写一遍 = 一百多份会漂的副本,而且下一个新脚本照抄哪一份全看运气。
 * 收成一处之后,「哪些脚本有闸」这件事才**扫得出形状**(守卫
 * `test/testDbGate.test.ts` 按档位逐个钉)。
 *
 * ── 刻意没有逃生口 ────────────────────────────────────────────────────────
 * 判据与聚合器那条(`TEST_URL.includes('betting_test')`)**必须是同一条**:
 * CI 没有 `.env`,库址由 `E2E_DATABASE_URL` 显式喂进来,同样要过这道闸。
 * 给它加一个 `ALLOW_PROD=1` 之类的开关,等于把红线变软 —— 而需要它的那一刻
 * 正是最不该现场放宽的那一刻。真正要连生产库的运维脚本**不装这道闸**,
 * 按档位登记在 `scripts/dbScriptScopes.ts`(`prod-ok`),守卫反方向也钉着:
 * 给运维脚本加闸会红。
 */

/**
 * 库址里没有 `betting_test` 就**拒绝启动并退非零**。
 *
 * 放在脚本的**模块顶层**(最后一个 import 之后)调用,而不是 `main()` 里 ——
 * 有些脚本在顶层就 `new PrismaClient()` / 读 env 做初始化,闸要在那之前。
 */
export function assertTestDb(): void {
  const url = (process.env.DATABASE_URL ?? '').trim();
  if (url.includes('betting_test')) return;
  // 不回显 URL 本身:连接串里带密码,日志/CI 输出都会留痕。
  const who = process.argv[1] ?? '这个脚本';
  console.error(
    `拒绝运行:这个脚本只许连测试库,而 DATABASE_URL ${url ? '的库名里没有 betting_test' : '压根没设'}。\n`
    + '  · 跑全量回归:  npm run test:rewards   (它自己从 .env 推导出 betting_test 的地址)\n'
    + `  · 只跑这一个:  DATABASE_URL='postgresql://…/betting_test?schema=public' npx tsx ${who}\n`
    + '为什么拦:.env 里的 DATABASE_URL 指向**生产库 betting**,裸跑会把测试用的租户 / 玩家 /\n'
    + '账本分录写进生产,而且不会有任何报错(CLAUDE.md 安全红线:E2E/测试只能在 betting_test)。\n'
    + '如果你改的是**运维脚本**(回填 / 导入 / 迁移 / 实例供给),它本来就该连生产库 ——\n'
    + '那道闸不该装在它身上,档位登记在 scripts/dbScriptScopes.ts。',
  );
  process.exit(1);
}
