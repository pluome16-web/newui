import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

// 回归覆盖面的**结构守卫**(2026-08-10 盘点补)。
//
// ── 它要解决的是什么 ──────────────────────────────────────────────────────
// 盘点查出:充值入账与链上出款这两条资金路径,**在 41 套回归里一条 E2E 都没有**,
// 而任务清单(#64/#75/#80)与 `product-architecture.md` 都写着「E2E 已做」。
// 脚本确实存在过,后来消失了 —— 而**没有任何东西会因此变红**。
//
// 这条教训在本仓库里出现过至少三次:
//   ① change-discipline「历史 = 空」那一行的「已测」指着一个已删的脚本;
//   ② `e2e-profile` 交付当天漏接进聚合器(自审查出);
//   ③ `e2e-cryptogame-settlement` 自建成起就不在聚合器里,整层零自动回归。
// 三次都靠人偶然发现。**判据写在注释里 = 明天失忆就不起作用**(纪律 ②)。
//
// 所以这里把它变成会红的东西,两个方向都钉:
//   正向:每个 `scripts/e2e-*.ts` 都必须被聚合器引用 —— 写了不跑等于没写。
//   反向:聚合器引用的每个路径都必须真实存在 —— 「指着不存在文件的『已测』」比
//         写「未测」更糟,它让人不再去看这个维度。

const ROOT = join(__dirname, '..');
const AGG = 'scripts/test-rewards.mjs';
const agg = readFileSync(join(ROOT, AGG), 'utf8');

/** 聚合器里出现的所有 `scripts/xxx.ts` 路径(两张表:纯服务层 + HTTP 层)。 */
function referencedScripts(): string[] {
  return [...agg.matchAll(/'(scripts\/[A-Za-z0-9._-]+\.ts)'/g)].map((m) => m[1]);
}

/**
 * **按表切开的引用面**(T05,2026-09-15,战役「三方游戏修复」盘点 #11 的处置)——
 * `referencedScripts()` 只证明"这个路径字符串在聚合器文件里出现过",不证明它在**哪张表**。
 * 两张表的运行条件天差地别:`steps` 无条件跑;`httpSteps` 要先起一个真实例、且
 * `.gitea/workflows/deploy.yml` 的 CI 固定带 `SKIP_HTTP=1`——**CI 从不执行这张表**。
 * 09-06~09-10 EliteHubz 用例停跑四天没人发现,正是因为守卫当时只认"出现过",
 * 而它恰好只在 `httpSteps` 里。
 *
 * 取一张表的引用面:从 `const <name> = [` 这一行切到下一行顶格的 `];`。
 * 顶格 `];` 是安全锚 —— 两张表内部的三元素数组用 `['tsx', [...]]` 收尾,
 * 嵌套数组自己的收尾是缩进的 `]`(或 `]]`),不会是顶格 `];`,不会提前截断。
 */
function scriptsInSection(startLine: string): string[] {
  const start = agg.indexOf(`\n${startLine}`);
  assert.ok(start >= 0, `聚合器里找不到 "${startLine}" —— 这张表的起始锚失效了,下面的按表判定全部失真`);
  const end = agg.indexOf('\n];', start);
  assert.ok(end >= 0, `聚合器里 "${startLine}" 之后找不到顶格的 "];" —— 收尾锚失效了`);
  const body = agg.slice(start, end);
  return [...body.matchAll(/'(scripts\/[A-Za-z0-9._-]+\.ts)'/g)].map((m) => m[1]);
}

/** `steps`:无条件会跑的那张表 —— CI 真正拦得住的覆盖面。 */
const stepsScripts = () => scriptsInSection('const steps = [');
/** `httpSteps`:CI 恒 `SKIP_HTTP=1` 跳过、只有本地手动起实例才会跑的那张表。 */
const httpStepsScripts = () => scriptsInSection('const httpSteps = [');

test('**每个 e2e 脚本都必须在回归聚合器里** —— 没人跑的测试载体等于零覆盖', () => {
  const all = repoFiles(/^scripts\/e2e-[A-Za-z0-9-]+\.ts$/);
  // 前置断言:扫描面塌了的话下面那句 `every` 会空转而全绿(纪律 ②ᶻ″)。
  assert.ok(all.length >= 20, `只扫到 ${all.length} 个 e2e 脚本,扫描面可能塌了`);

  const referenced = new Set(referencedScripts());
  const orphans = all.filter((f) => !referenced.has(f));
  assert.deepEqual(orphans, [],
    `这些 E2E 不在 ${AGG} 的任何一张表里,日常回归跑不到它们:\n  ${orphans.join('\n  ')}\n`
    + '新增 e2e-*.ts 就必须同一批加进聚合器。');
});

test('**聚合器引用的脚本必须真的存在** —— 指着不存在的文件比写「未测」更糟', () => {
  const refs = referencedScripts();
  assert.ok(refs.length >= 20, `聚合器里只解析出 ${refs.length} 个脚本引用,正则可能失配了`);
  const missing = refs.filter((f) => !existsSync(join(ROOT, f)));
  assert.deepEqual(missing, [],
    `聚合器指向了不存在的脚本:${missing.join(', ')} —— 它会让「已测」变成一句空话`);
});

test('**充值入账与链上出款各自必须有一条 E2E**(这两条是钱进出平台的唯一通道)', () => {
  // 按落点各钉一条,不合并成「至少有一个资金类 E2E」——
  // 合并的那一刻,守卫守的就从「两条都在」悄悄变成了「还剩至少一条」(纪律 ②⁷)。
  const cases: Array<[string, string]> = [
    ['scripts/e2e-deposit-credit.ts', '充值入账(确认数/幂等/链重组/最小额/测试网隔离)'],
    ['scripts/e2e-payout-flow.ts', '链上出款(冻结/领取原子/广播单赢家/一转账只确认一笔/失败全额退)'],
  ];
  for (const [file, what] of cases) {
    assert.ok(existsSync(join(ROOT, file)), `${file} 不在了 —— ${what} 回到零覆盖`);
    assert.ok(agg.includes(`'${file}'`), `${file} 存在但没进聚合器 —— ${what} 只在有人记得跑的那天才有覆盖`);
  }
});

test('**决定钱数的纯函数不许回到带 server-only 的文件里** —— 那等于再次失去单测', () => {
  // 这几个函数原本长在 `withdrawals.ts` / `networks.ts` 里,而那两个文件顶部的
  // `import 'server-only'` 会让单测 import 时**整个文件中止** —— 这正是它们
  // 一条断言都没有的原因。搬进 `fundsMath.ts` 之后要钉住别搬回去。
  const funds = readFileSync(join(ROOT, 'src/lib/fundsMath.ts'), 'utf8');
  assert.doesNotMatch(funds, /^\s*import 'server-only'/m,
    'fundsMath.ts 引了 server-only —— 它的单测会整个中止,而不会报错');
  for (const fn of ['computeWithdrawalFee', 'payoutBaseUnits', 'usdCentsFromBaseUnits', 'perTxLimitVerdict', 'dailyLimitVerdict']) {
    assert.match(funds, new RegExp(`export function ${fn}\\b`), `${fn} 不在纯模块里了`);
  }
  // 反向「别处不许再各写一份」已并进 test/singleSiteRegistry.test.ts G2-14(2026-09-11 T09;
  // T08 · S-14 的两个已知实例一并搬过去)。两份必然漂,而漂的是钱数。
});

// ── E2E 夹具:不许再借库里攒下来的共享行(2026-08-13)──────────────────────
/**
 * **这条守的是一个真实发生过、而且很贵的形态。**
 *
 * 清理测试库时挖出来:回归里有 10 条 E2E 按
 * `tenant.findFirst({ where: { users: { some: { username: 'alice' } } } })` 开局,
 * 而 `alice` / `bob` **从来不是种子数据** —— `npm run seed` 只建 `player`。
 * 它们是**六合彩 E2E 的临时用户**:那条脚本每跑一次建一个 `lot-e2e-*` 租户、跑完删掉;
 * 库里之所以还留着 6 个,是因为它**中断过 6 次**。
 *
 * 也就是说,那 10 条测试能跑到当天,靠的是**另一条测试崩溃时留下的垃圾**。
 * 谁把测试库清干净,它们会一起红,而失败信息分别指向获客、埋点、充值入账、链上出款、
 * 大模型、画像…… 10 个互不相关的子系统,没有一条会说「你把我的夹具删了」。
 *
 * 现在夹具是显式的(`scripts/seed-e2e-fixture.ts`,聚合器自动跑)。这条守卫钉住
 * **别再写回去** —— 判据是「按玩家名字/随便一个租户去库里捞」这个动作本身。
 */
test('E2E 脚本不许按 alice/bob 的名字去库里捞夹具', () => {
  const dir = join(ROOT, 'scripts');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  assert.ok(files.length >= 30, `只扫到 ${files.length} 个脚本 —— 扫描面塌了,下面的断言会空转`);

  const offenders: string[] = [];
  for (const f of files) {
    // 夹具脚本自己当然要写这两个名字(它负责创建它们)。
    if (f === 'seed-e2e-fixture.ts' || f === 'e2eFixture.ts') continue;
    const src = readFileSync(join(dir, f), 'utf8')
      .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'); // 注释里可以讲这段历史
    if (/username:\s*'(alice|bob)'/.test(src)) offenders.push(`${f}(按名字捞 alice/bob)`);
    if (/prisma\.tenant\.findFirst\(\s*\)/.test(src)) offenders.push(`${f}(随便捞一个租户)`);
  }
  assert.deepEqual(
    offenders, [],
    '这些脚本又开始借库里攒下来的共享行了:\n  ' + offenders.join('\n  ') +
    '\n  改用 `fixtureTenant()` / `fixtureUser()`(scripts/e2eFixture.ts),或者自建自己的租户。',
  );
});

test('共享夹具由聚合器自动跑,不靠人记得', () => {
  assert.match(
    agg, /scripts\/seed-e2e-fixture\.ts/,
    '聚合器没跑夹具脚本 —— 那 10 条 E2E 会在干净的库上一起红,而报错指向 10 个无关子系统',
  );
  // 必须排在别的 E2E**之前**:排在后面等于没跑。
  const i = agg.indexOf('seed-e2e-fixture.ts');
  const j = agg.indexOf('e2e-rewards.ts');
  assert.ok(i > 0 && i < j, '夹具没排在第一批 E2E 之前');
});

test('跨租户用例必须自建对照租户 —— 不许借库里碰巧有的那个', () => {
  // 2026-08-26 复评实撞:两条隔离用例写的是 `findFirst({ id: { not: X } })`,
  // 借不到就走 else 分支 `check(..., true)` —— **跳过却打勾**。于是清过库的机器上
  // 隔离红线的用例恒绿而一次都没跑。与「借六合彩留下的 alice」同一个坑。
  const files = repoFiles(/^scripts\/e2e-.*\.ts$/);
  assert.ok(files.length > 30, `只扫到 ${files.length} 个 E2E —— 扫描面可能塌了`);
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const [i, line] of src.split('\n').entries()) {
      if (line.trimStart().startsWith('//')) continue;
      // 形态:tenant.findFirst({ where: { id: { not: … } } }) —— 借一个"不是我这个"的租户
      if (/tenant\.findFirst\(\{\s*where:\s*\{\s*id:\s*\{\s*not:/.test(line)) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [], '这些 E2E 在借库里碰巧存在的另一个租户;改成自己 create 一个对照租户');
});

test('E2E 里不许出现"跳过却打勾"的断言', () => {
  // check(…, true) 恒真。允许的唯一形态是前面有真的 process.exit/throw 兜底
  //(例如地理夹具那条),所以只在**同一行带"跳过"字样**时判红 —— 那是自认跳过还报绿。
  const files = repoFiles(/^scripts\/e2e-.*\.ts$/);
  // 前置断言(T08 · S-15):下面是「零命中」断言,扫描面塌成 0 时它恒绿;上一条测试的下界
  // 守的是它自己那一次遍历,管不到这一行。
  assert.ok(files.length > 30, `前置断言:E2E 扫描面为空或塌了,只扫到 ${files.length} 个`);
  assert.ok(files.includes('scripts/e2e-account-security.ts'), '前置断言:扫描面里没有 scripts/e2e-account-security.ts —— 扫描面塌了');
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const [i, line] of src.split('\n').entries()) {
      if (line.trimStart().startsWith('//')) continue;
      if (/check\([^,]+,\s*true\s*[,)]/.test(line) && /跳过|skip/i.test(line)) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [], '这些断言自认跳过却报绿 —— 覆盖看起来完整而实际没跑');
});

test('凡是断言收件箱的 E2E,都必须先等 fire-and-forget 的发信落定', () => {
  // 2026-08-31:产品侧发信刻意是 `void sendMail(...)`(发信失败不该连累业务本身成功)。
  // 代价落在测试上 —— 断言"应收到"时信还在路上、断言"应为空"时上一步的信晚一拍落进来,
  // 两种假红当天都真实撞到,而且**只在冷缓存/全新库上才发作**(CI 正是这种环境)。
  // 判据:用了收信桩的脚本必须有 settle()。
  const files = repoFiles(/^scripts\/e2e-.*\.ts$/);
  // 前置断言(T08 · S-16):扫描面塌成 0 时下面恒绿。已知实例取一个真用了收信桩的脚本。
  assert.ok(files.length > 30, `前置断言:E2E 扫描面为空或塌了,只扫到 ${files.length} 个`);
  assert.ok(files.includes('scripts/e2e-password-reset.ts'), '前置断言:扫描面里没有 scripts/e2e-password-reset.ts —— 扫描面塌了');
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    if (!/setMailTransport\(/.test(src)) continue;
    if (!/async function settle\(/.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, [], '这些脚本用收信桩断言却没有 settle() —— 在慢环境上会假红');
});

test('E2E 里不许用裸 SQL 的 now() 写时间戳 —— 无时区列 + 非 UTC 会话 = 差 8 小时', () => {
  // 2026-08-31 实测(Asia/Kuala_Lumpur 的库):裸 `UPDATE … SET x = now()` 写进无时区列后,
  // Prisma 读回与 JS 的 now 相差 **480 分钟**。而被测代码用 JS Date 比较 ——
  // 于是"把行龄调老"这类夹具动作要么无效(删了 0 行),要么**通过了但理由是错的**。
  // 项目里 profileRefresh 早就记过这一条:「Prisma updateMany 的时区序列化才是对的」。
  const files = repoFiles(/^scripts\/e2e-.*\.ts$/);
  // 前置断言(T08 · S-17):下面是「零命中」断言,扫描面塌成 0 时它恒绿。
  assert.ok(files.length > 30, `前置断言:E2E 扫描面为空或塌了,只扫到 ${files.length} 个`);
  assert.ok(files.includes('scripts/e2e-login-alert.ts'), '前置断言:扫描面里没有 scripts/e2e-login-alert.ts —— 扫描面塌了');
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const [i, line] of src.split('\n').entries()) {
      if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) continue;
      if (/UPDATE\s+"\w+"\s+SET[^`]*\bnow\(\)/i.test(line)) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [], '这些地方用裸 SQL 的 now() 写时间戳;改用 Prisma 的 update/updateMany 传 JS Date');
});

/**
 * **C-25:断言的执行依赖夹具的丰富度 —— 夹具不够时它不是变红,而是整条消失。**
 *
 * 2026-09-01 盘点 #4 实撞:`e2e-password-reset` ⑦ 里
 *   `const otherOp = await prisma.operator.findFirst({ …, id: { not: op.id } })`
 *   `if (otherOp && mine) { … check('⑦ 非提交人取不到码', …) }`   ← **没有 else**
 * 而共享夹具当时只建一个操作员 → `otherOp` 恒为 null → **那条断言从来没执行过**,
 * 每台机器、每一轮都没有,连一行输出都没有。它守的是客服协助重置的分权闸 ——
 * 唯一能接管任意玩家账户的路,而账户里有钱。
 *
 * ── 为什么上面两条守卫都抓不到它 ──────────────────────────────────────────
 * 它们枚举的是**两种已知写法**:`tenant.findFirst({id:{not:` (模型是 tenant) 与
 * 同行带"跳过"字样的 `check(x, true)`。这一处两条都不匹配:模型是 `operator`,
 * 而且**根本没有 check 调用** —— 连"跳过却打勾"都算不上,是"跳过且无声"。
 * **枚举已知写法的守卫,只能抓住你已经会查的那些。**
 *
 * ── 本条钉的是形状,不是写法 ──────────────────────────────────────────────
 * 判据:`check(` 若嵌在一个**由 `findFirst`/`findUnique` 结果驱动**的 `if` 里,
 * 那个 `if` 必须有 `else`(借不到就报红,而不是整段消失)。
 *
 * ⚠️ **诚实交底**:这是启发式的。它抓得住"借库里碰巧有的东西"这个形状,
 * 抓不住所有可能的"覆盖为零"。比只认两种写法强,但不是完备的。
 */
test('C-25:断言不许挂在"库里碰巧有没有"的 if 上(借不到要红,不是消失)', () => {
  const files = repoFiles(/^scripts\/e2e-.*\.ts$/);
  assert.ok(files.length > 30, `只扫到 ${files.length} 个 E2E —— 扫描面可能塌了`);

  const bad: string[] = [];
  for (const f of files) {
    const lines = readFileSync(f, 'utf8').split('\n');
    // 哪些局部变量是"从库里借来的"(findFirst/findUnique 的结果,可能为 null)
    const borrowed = new Set<string>();
    for (const l of lines) {
      const m = l.match(/const\s+(\w+)\s*=\s*await\s+[\w.]*\.(findFirst|findUnique)\s*\(/);
      if (m) borrowed.add(m[1]);
    }
    if (!borrowed.size) continue;

    for (const [i, line] of lines.entries()) {
      if (line.trimStart().startsWith('//')) continue;
      // 形态:if (<借来的变量> ...) {   —— 只看"变量本身当条件"的真值判断
      const m = line.match(/^\s*if \(\s*!?(\w+)(\s*&&\s*!?\w+)*\s*\)\s*\{\s*$/);
      if (!m || !borrowed.has(m[1])) continue;
      // 取这个块直到同缩进的 } —— 块里有 check 才算"断言挂在它上面"
      const indent = line.match(/^\s*/)![0];
      let end = i + 1;
      while (end < lines.length && lines[end] !== `${indent}}` && !lines[end].startsWith(`${indent}} else`)) end++;
      const block = lines.slice(i + 1, end).join('\n');
      if (!/\bcheck\(/.test(block)) continue;              // 块里没断言 → 不承重
      if (lines[end]?.startsWith(`${indent}} else`)) continue; // 有 else → 借不到会红,合规
      bad.push(`${f}:${i + 1}  if (${m[1]}) { …check… } 没有 else`);
    }
  }
  assert.deepEqual(bad, [],
    '这些断言挂在"库里碰巧借得到"的 if 上且没有 else —— 借不到时它不是变红,是整条消失(C-25)');
});

// ── 每家游戏供应商的钱包回调面都要有一份行为 E2E(2026-09-04,盘点 #14 的处置)────
/**
 * **它要解决的是什么**:EliteHubz(目录 2341 款、租户已上架 222 款)的无缝钱包
 * **至今只有源码守卫与纯层单测,行为一次没跑过** —— 在册几家里唯一没跑过钱的,
 * 而这件事在任何一处都不会变红。上面那两条守的是「脚本在不在聚合器里」,
 * 守不住「某一家从头到尾没有脚本」。
 *
 * 判据是**逐家**的:动态枚举 `providerGames.ts` 里的 `*_PROVIDER` 常量(不写死家数 ——
 * 写死的话接下一家时这条守卫对它是瞎的),每一家各一条断言(不用 `some` 合并:
 * 合并的那一刻,守的就从「每一家都有」悄悄变成「还剩至少一家有」,纪律 ②⁷)。
 *
 * 路由文件从 `UNSUPPORTED_SINKS` 取,**不按供应商键拼路径** —— 目录名与供应商键未必一致
 *(已退役的直连 PP 就是这样:键 `pragmatic`、目录 `pp`),按约定拼的话下一家换个目录名就静默扫空。
 */
test('**每家供应商的钱包回调路由都要有一份 E2E 真的打到它**(盘点 #14)', async () => {
  const { UNSUPPORTED_SINKS } = await import('../src/lib/providerUnsupportedSpec');

  /** 动态枚举供应商键。写死家数的守卫,对下一家永远是绿的。 */
  const providerSrc = readFileSync(join(ROOT, 'src/lib/providerGames.ts'), 'utf8');
  const providers = [...providerSrc.matchAll(/^export const \w+_PROVIDER = '([a-z0-9-]+)';/gm)].map((m) => m[1]);
  // 前置断言:枚举塌了的话下面的 for 会空转而全绿(纪律 ②ᶻ″)。
  assert.ok(providers.length >= 2, `只枚举到 ${providers.length} 个 *_PROVIDER 常量 —— 正则可能失配了`);

  /**
   * **已知缺口的登记表**(照 `crossTenantSweeps.ts` 的先例:出口是登记表,不是注释豁免)。
   * 登记 ≠ 认可 —— 它让这个洞在每次跑测试时都还站在这里被人看见,而不是被一句 `some` 抹平。
   * 加一条要写清为什么,并且**下面有一条反向断言**:一旦这一家真的有了 E2E,这条豁免必须删掉。
   */
  // 2026-09-04:表已清空 —— 唯一一条(直连 PP 的钱包 HTTP 面零 E2E,盘点 #14 点名)
  // 随那家整家退役一并消失。空表是**好状态**,不是漏写;下面 for 循环里的 `continue` 与
  // 反向断言都对空表安全,加下一家时照原格式往里写。
  const KNOWN_GAPS: Record<string, string> = {};

  const pathOf = (routeFile: string) => routeFile.replace(/^src\/app/, '').replace(/\/\[action\]\/route\.ts$/, '');

  // **判据只认 `steps`(无条件会跑的那张表),不认 `httpSteps`**(T05,2026-09-15)。
  // 这正是盘点 #11 点名的那个缺口:此前用 `referencedScripts()`(两张表的并集),
  // 一个脚本哪怕只活在 CI 恒 `SKIP_HTTP=1` 跳过的 `httpSteps` 里也照样算"已覆盖" ——
  // EliteHubz / cryptogame 的钱包用例正是这样"覆盖"了四天而 CI 一次都没拦过。
  // 前置断言(纪律 ②ᶻ″):两张表各自的扫描面不能塌成 0。
  const stepsFiles = stepsScripts();
  assert.ok(stepsFiles.length >= 10, `"steps" 表只解析出 ${stepsFiles.length} 个脚本引用 —— 按表切分的锚可能失效了`);

  const covered = new Set<string>();
  for (const p of providers) {
    const sink = UNSUPPORTED_SINKS[p];
    assert.ok(sink, `供应商 ${p} 没在 UNSUPPORTED_SINKS 登记钱包回调路由 —— 接新厂商要同批登记`);
    assert.ok(existsSync(join(ROOT, sink.routeFile)), `${p} 登记的回调路由 ${sink.routeFile} 不存在(改名了?)`);
    const httpPath = pathOf(sink.routeFile);
    const hits = stepsFiles.filter((f) => {
      if (!existsSync(join(ROOT, f))) return false;
      return readFileSync(join(ROOT, f), 'utf8').includes(httpPath);
    });
    if (hits.length > 0) covered.add(p);
    if (KNOWN_GAPS[p]) continue; // 已登记的缺口:由下面那条反向断言盯着它别烂在表里
    // 只在 `httpSteps` 里能找到、但不在 `steps` 里 —— 报错要说清「有测试文件」与
    // 「CI 真的会跑到它」是两件事,别让人以为脚本压根不存在。
    const httpOnly = httpStepsScripts().filter((f) => existsSync(join(ROOT, f))
      && readFileSync(join(ROOT, f), 'utf8').includes(httpPath));
    assert.ok(
      hits.length > 0,
      `供应商 ${p} 的钱包回调路由 ${httpPath} 没有任何**CI 会跑到**的回归 E2E 打到它 —— `
      + '它的资金路径(下注 / 派彩 / 幂等 / 撞号)行为在自动化闸里零覆盖,只有源码守卫。\n'
      + (httpOnly.length > 0
        ? `  ${httpOnly.join(', ')} 里确实有用例,但只在 "httpSteps" 表 —— CI 固定 SKIP_HTTP=1 跳过这张表,\n`
          + '  自动化闸一次都不会拦到它(2026-09-06~09-10 EliteHubz 停跑四天没人发现就是这个形状)。\n'
          + '  把这条改直调(不需要起实例,参照 scripts/e2e-wallet-fund-gates.ts)并挪进 "steps"。\n'
        : `  写一条 scripts/e2e-${p}.ts 并加进 ${AGG} 的 "steps" 表,或在 KNOWN_GAPS 里写清为什么先不做。\n`),
    );
  }

  // 反向:登记的缺口一旦被补上,豁免必须删掉 —— 留着的话它会把这一家从守卫里永久摘出去。
  for (const p of Object.keys(KNOWN_GAPS)) {
    assert.ok(providers.includes(p), `KNOWN_GAPS 里的 ${p} 不是登记过的供应商 —— 死条目`);
    assert.ok(!covered.has(p), `${p} 已经有 E2E 打到钱包路由了,请把 KNOWN_GAPS 里那一条删掉(留着等于永久豁免它)`);
  }
});

// ── 「每个 E2E 都必须自己拒绝跑在非测试库上」已搬走(2026-09-12 汇流)──────────
//
// 这里原来有一条守卫:遍历 `scripts/e2e-*.ts`,要求每个文件里出现
// `!/betting_test/.test(process.env.DATABASE_URL` 这个形状。**它守的事情是对的,
// 判据是错的** —— 钉的是「某一种写法」,而同一天另一条线把这道闸收敛成了共享实现
// `scripts/assertTestDb.ts`(模块顶层调用)。两条线合流后,那条断言会红在
// **100 多个完全正确的脚本**上(实测第一个是 `e2e-account-security.ts`,它顶层就有闸)。
// 红在正确的代码上比不扫更糟 —— 那种守卫会被人关掉。
//
// 按 `CLAUDE.md`「守卫退休条款」第 ② 条退休:**同一形态已有更上游、更强的机器判据**
// —— `test/testDbGate.test.ts` + `scripts/dbScriptScopes.ts`,它比这条多守三件事:
//   · 扫的是**所有连库脚本**(按 import 闭包算),不只 `e2e-*` 前缀;
//   · 两个方向都钉:`test-only` 必须有闸 · `prod-ok` **不许**有闸
//     (少了后一半,「顺手统一一下」会把生产运维动作全部摁死);
//   · 登记表会自清洁,新脚本不登记就红。
//
// **别在这里把它写回来** —— 要改「E2E 的库名闸」只改那一处。
