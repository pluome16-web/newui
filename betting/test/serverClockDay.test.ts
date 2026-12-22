import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// **服务器进程时区的日界,不许再出现**(ADR-42 批六,2026-08-12)。
//
// ── 这一批真正的产出是这条守卫,不是那三处改动 ──────────────────────────────
// 2026-08-12 的盘点在「已经修过两轮时区缺陷」之后,又查出 5 处同一形态的东西。
// 说明靠人记得「日界要点名用哪个钟」是不够的 —— 这类代码写起来完全自然
// (`d.setHours(0,0,0,0)` 就是"今天零点"最顺手的写法),而它错的时候不报错、不缺数据,
// 只是同一笔钱属于了另一天。所以判据必须落在会红的东西上。
//
// ── 判据 ────────────────────────────────────────────────────────────────────
// `setHours(0,0,0,0)` / `getFullYear()+getMonth()+getDate()` 拼日期键这类写法,
// 读的都是 **Node 进程的时区**(而 `TZ` 至今没设,继承的是机器的系统时区)。
// 换一台机器部署,所有这样的"一天"就静默漂了。
// 正确写法只有一个:`tzDayStartUtc(at, tzOffsetMin)` + 显式传租户时区。

/** 永久豁免:这些地方**应该**留着服务器钟写法,每条写明为什么。 */
const ALLOWED: Array<{ file: string; why: string }> = [
  {
    file: 'scripts/tz-migration-parity.ts',
    why: '对拍台里冻结着各批迁移前的旧实现快照,那些快照的意义就在于停在迁移前的样子',
  },
];

// **豁免的文件必须真的存在**(2026-08-12 当场撞到):把对拍脚本从
// `tz-cashback-parity.ts` 改名成 `tz-migration-parity.ts` 之后,豁免行指向了一个
// 不存在的文件 —— 于是新文件被守卫扫到、旧豁免不再保护任何东西。
// 这是「改名让白名单静默失效」的标准形态,所以下面有一条断言在数它。

/**
 * **临时豁免:还没迁的落点,按批次登记**(ADR-42 的施工单 `docs/prd/2026-08-11-report-tz-settlement.md`)。
 *
 * 这张表**会自己过期** —— 下面有一条断言在检查「每个临时豁免的文件是否**仍然**命中」。
 * 某一批改完之后,它对应的行就成了假的,守卫会点名要求删掉它。
 * 这是有意的:白名单最常见的死法是「问题修好了,豁免留着」,于是同一处再犯时没人会红。
 */
const PENDING: Array<{ file: string; batch: string }> = [
  // 批四(玩家端站点时间 / 后台 fmtDate 一族)已于 2026-08-12 迁完 —— 清单现在是空的。
  // 批三(签到 / 提现日限额)与批一(两个报表层 + 报表接口)已于 2026-08-12 迁完,
  // 对应各行按「白名单自清理」摘除 —— 是下面那条断言点名要求删的,不是顺手删的。
];

/**
 * 服务器钟日界的写法。
 *
 * ⚠️ **第二条不许要求 `getFullYear` 出现**(2026-08-12 自查改正):第一版写的是
 * `getFullYear … getMonth … getDate`,而玩家端 VIP 页有一处是 `getMonth()-getDate() getHours():getMinutes()`
 * —— **没有年份**,于是逃过了守卫。这与同一天在 PRD 里查出的 A6 是同一个毛病:
 * 按一个关键词列清单、再按同一个关键词写守卫,漏掉的那处**永远不会红**。
 * 判据改成「**两个以上本地读取器挨在一起**」,不点名具体是哪两个。
 */
const LOCAL_GETTER = String.raw`get(?:FullYear|Month|Date|Day|Hours|Minutes)\(\)`;
const SERVER_CLOCK = [
  { re: /\.setHours\s*\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)/g, what: 'setHours(0,0,0,0) —— 服务器钟的「今天零点」' },
  {
    re: new RegExp(`${LOCAL_GETTER}[\\s\\S]{0,120}?${LOCAL_GETTER}`, 'g'),
    what: '多个 getXxx() 本地读取器拼日期/时刻 —— 读的是服务器钟',
  },
];

/** 注释行不算(纪律 ②′:守卫要落在真用法上,不能被解释性文字触发)。 */
function stripComments(src: string): string {
  return src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
}

test('**全库不许再出现服务器进程时区的日界** —— 换台机器部署它就静默漂了', () => {
  const files = repoFiles(/^(src|scripts)\/.*\.(ts|tsx)$/);

  // 前置断言:扫描面真的在。没有它,正则/路径写错时这条守卫会安静地全绿。
  assert.ok(files.length >= 200, `只扫到 ${files.length} 个源文件 —— 扫描面塌了,不是代码干净了`);
  // 扫描面必须包含**本批改过的文件**(否则"我扫了 200 个"不等于"我扫了要守的那个")。
  for (const f of ['src/lib/cashbackPeriods.ts', 'src/lib/risk.ts', 'src/lib/promoPlayer.ts']) {
    assert.ok(files.includes(f), `扫描面里没有 ${f} —— 这批新改的文件没被扫到`);
  }

  const skip = new Set([...ALLOWED, ...PENDING].map((a) => a.file).concat(['test/serverClockDay.test.ts']));
  const hits: string[] = [];
  for (const f of files) {
    if (skip.has(f)) continue;
    const src = stripComments(read(f));
    for (const { re, what } of SERVER_CLOCK) {
      for (const m of src.matchAll(re)) {
        hits.push(`${f}: ${what}\n      ${m[0].replace(/\s+/g, ' ').slice(0, 90)}`);
      }
    }
  }

  assert.deepEqual(hits, [],
    '这些地方在用**服务器进程时区**决定「哪一天」。ADR-42:日历期必须点名用哪个钟。\n'
    + '  改法:`tzDayStartUtc(at, tzOffsetMin)`,时区经 `reportTzOf(tenantId)` 取。\n  '
    + hits.join('\n  '));
});

test('**豁免指向的文件必须存在** —— 改个名字,白名单就静默失效了', () => {
  const files = new Set(repoFiles(/.*/));
  const missing = [...ALLOWED, ...PENDING].map((a) => a.file).filter((f) => !files.has(f));
  assert.deepEqual(missing, [],
    '这些文件在豁免表里,但仓库里没有 —— 多半是改名/删除后忘了同步。\n'
    + '  后果是双向的:被豁免的新文件不再受保护,而这行豁免永远不会有人发现它是死的:\n  '
    + missing.join('\n  '));
});

test('**未迁清单会自己过期** —— 某一批改完后,它的临时豁免必须被删掉', () => {
  // 白名单最常见的死法:问题修好了、豁免留着,于是同一处再犯时没人会红。
  // 这条断言让「豁免已经不需要了」这件事**主动来找人**,而不是等下一次盘点。
  const stale: string[] = [];
  for (const { file, batch } of PENDING) {
    const src = stripComments(read(file));
    // 重建正则:`re` 带 `g` 标志,`lastIndex` 会在多次 `.test()` 之间残留。
    const stillHits = SERVER_CLOCK.some(({ re }) => new RegExp(re.source).test(src));
    if (!stillHits) stale.push(`${file}(${batch})`);
  }
  assert.deepEqual(stale, [],
    '这些文件已经迁完了,但还挂在 PENDING 临时豁免里 —— 把它们从 `PENDING` 删掉,\n'
    + '  否则这几个文件将永久不受这条守卫保护:\n  ' + stale.join('\n  '));
});

test('**返现周期键必须收租户时区** —— 没有这个参数就是又回到了服务器钟', () => {
  const src = read('src/lib/cashbackPeriods.ts');
  assert.match(src, /export function previousPeriodTz\(/, '周期键函数不见了');
  // 参数必须是**必填**。给默认值等于留了一条"忘了传也能跑"的路,
  // 而那条路上的租户会按别人的日历结算(fail-closed 优先于省事)。
  assert.doesNotMatch(src, /tzOffsetMin\s*:\s*number\s*=/, 'tzOffsetMin 有默认值了 —— 忘传就会静默按默认时区结算');
  assert.doesNotMatch(stripComments(src), /export function previousPeriod\b(?!Tz)/, '服务器钟版本回来了');
});

test('**周期键的字符串格式不许改** —— 它是生产上幂等锚的一部分', () => {
  // 键变形 = 存量锚全部失配 = 同一期返现重发一遍(#219 的形态)。
  // 这条钉的是**源码里那两个模板字面量**,行为侧的断言在 `cashbackPeriods.test.ts`。
  const src = read('src/lib/cashbackPeriods.ts');
  assert.match(src, /key:\s*`D:\$\{tenantDayKey\(start, tzOffsetMin\)\}`/, 'DAILY 键的形状被改了');
  assert.match(src, /`W:\$\{tenantDayKey\(start, tzOffsetMin\)\}~\$\{tenantDayKey\(lastDay, tzOffsetMin\)\}`/, 'WEEKLY 键的形状被改了');
});

test('**每个判定落点各自钉一条** —— 不许合并成「至少有一处用了租户时区」', () => {
  // 合并写法的话,删掉其中几处照样绿(纪律 ②⁷:一条断言盖多个落点 = 只剩"至少还有一处")。
  const cases: Array<[string, RegExp, string]> = [
    // 批六
    ['src/lib/cashback.ts', /previousPeriodTz\(period, now, tz\)/, '返现结算的人群窗口'],
    // ⚠️ **2026-09-20 改过这一条,不是因为它判错了,是因为窗口不在这里算了。**
    // 原文钉的是 `previousPeriodTz(period, now, await reportTzOf(tenantId))` ——
    // 试算加了第二个人群之后改成直接调 `POPULATION_REGISTRY` 的 provider,
    // 窗口、周期键、基数全部由 provider 给(那也是结算走的同一条路),
    // 租户时区因此由上面那条 `cashback.ts` 的断言守着。
    // **这里改钉「不自己算窗口」** —— 它一旦自己算,就又有了第二把钟。
    ['src/lib/promoDryRun.ts', /const \{ start, end \} = batch;/, 'AI 建活动的试算窗口(取自人群 provider,不自己算)'],
    ['src/lib/risk.ts', /tzDayStartUtc\(new Date\(\), await reportTzOf\(args\.tenantId\)\)/, '充值高频风控的「一天」'],
    // X21b:窗口不再自己算,改由周期口径单源给(`currentPeriodTz`,由 `previousPeriodTz` 推出)。
    ['src/lib/promoPlayer.ts', /const \{ start \} = currentPeriodTz\(period, now, tz\)/, '玩家页「本期累计」的窗口'],
    // 批三
    ['src/lib/checkinDays.ts', /return tenantDayKey\(at, tzOffsetMin\)/, '签到日键'],
    ['src/lib/checkinDays.ts', /tzDayStartUtc\(now, tzOffsetMin\)\.getTime\(\) - 86_400_000/, '签到的「昨天」(连续签到判定)'],
    ['src/lib/withdrawals.ts', /tzDayStartUtc\(new Date\(\), tenantTzOffsetMin\(args\.tenant\)\)/, '提现日限额的「今天」'],
    // 批一 —— 报表的窗口与归日
    ['src/lib/tenantReports.ts', /return tzWindowStartUtc\(new Date\(\), days, tzOffsetMin\)/, '租户报表的窗口'],
    ['src/lib/tenantReports.ts', /date_trunc\('week', "createdAt" \+ \(\$\{tz\} \* INTERVAL '1 minute'\)\)/, '留存 cohort 的归周(它有独立的一份日界代码)'],
    ['src/lib/platformReports.ts', /await widestTenantTzOffsetMin\(\)/, '平台报表的窗口(取最宽租户日界)'],
    ['src/lib/profileMetrics.ts', /date_trunc\('day', t \+ \(\$\{tzOffsetMin\} \* INTERVAL '1 minute'\)\)/, '玩家画像的「活跃天数」'],
    // 报表读侧 2026-08-27 搬到了 `src/lib/adminReports.ts`(两侧页面要服务端直出首屏 ——
    // 服务端组件不能 HTTP 调自己的接口)。**事实没变,位置变了**,守卫跟着走。
    ['src/lib/adminReports.ts', /const dayKey = \(d: Date\) => tenantDayKey\(d, tzOffsetMin\)/, '报表读侧的日期分桶(原来是第二套独立实现)'],
    // 批四 —— 时间**显示**统一到站点时间
    ['src/app/layout.tsx', /<SiteTimeProvider tzOffsetMin=\{tenant \? tenantTzOffsetMin\(tenant\) : DEFAULT_TZ_OFFSET_MIN\}>/, '玩家端站点时区注入'],
    ['src/components/admin/AdminRootLayout.tsx', /<AdminTimeProvider tzOffsetMin=\{tzOffsetMin\}>/, '后台租户时区注入(2026-08-13 两侧共用外壳后搬到这里)'],
    ['src/components/aurora/SiteTime.tsx', /export function useSiteTime\(\)/, '玩家端时间格式化的唯一入口'],
    ['src/components/admin/adminTime.tsx', /export function useAdminTime\(\)/, '后台时间格式化的唯一入口'],
    // 2026-08-12 复审补的两处 —— 它们不在前四批的清单上,因为清单是按
    // `sinceOf` / `to_char` grep 出来的,而这两处是 JS 侧的 `toISOString`。
    // 六合彩期次数据报表 2026-09-17 重做(PRD lottery-draw-report):原来那条「每日盈亏趋势按租户时区归日」的代码已删(退休条款 ①)。
    // 新口径**刻意**按开奖日期(香港日历日)归属,不按租户时区 —— 同一期不会因结算延迟或冲正换天。钉的是这一行。
    ['src/lib/lotteryDrawReport.ts', /day: drawDateOrFallback\(d\.drawDate, d\.closeAt\)/, '六合彩期次数据报表的期次归属(按开奖日期,刻意不按租户时区)'],
    ['src/lib/platformReports.ts', /const regMs = Date\.parse\(tenantDayKey\(t\.createdAt, tzOf\.get\(t\.id\)/, '成长曲线的租户注册日(要与活跃日同一把钟)'],
  ];
  for (const [file, re, what] of cases) {
    assert.match(read(file), re, `${what}(${file})没在按租户时区切`);
  }
});

test('**跨租户归组必须逐租户取时区** —— 在 JS 里取一个值传进去 = 所有租户按同一把尺子切', () => {
  // 平台报表一条 SQL 覆盖多个租户,而它们可能配了不同的时区。
  // 用一个 JS 变量传进去的话,偏西租户的「一天」会被按偏东租户的日界切,
  // 而这不会报错 —— 表现只是那个租户的日报比它自己后台看到的错开一段。
  const src = read('src/lib/platformReports.ts');
  const shifts = [...src.matchAll(/to_char\(|date_trunc\(/g)].length;
  assert.ok(shifts >= 6, `只扫到 ${shifts} 处归组 —— 扫描面塌了,不是代码干净了`);

  // 每一处归组都必须就地取租户时区(而不是一个外部传入的数)。
  const grouping = [...src.matchAll(/(?:to_char|date_trunc)\([^\n]*/g)].map((m) => m[0]);
  const naked = grouping.filter((g) => !g.includes('TENANT_TZ_SHIFT_SQL'));
  assert.deepEqual(naked, [], '这些跨租户归组没有就地取各自的时区:\n  ' + naked.join('\n  '));

  // 取时区靠 join Tenant;join 掉了的话 SQL 直接报错(而不是静默按某个默认值)——
  // 所以这条断言钉的是「join 的条数不少于归组的条数」。
  const joins = [...src.matchAll(/JOIN "Tenant" t ON/g)].length;
  assert.ok(joins >= 7, `join Tenant 只有 ${joins} 处,少于归组处数 —— 有查询取不到时区`);
});

test('**签到的日界判据必须留在可单测的纯层里** —— 挪回 server-only 文件 = 测试零执行', () => {
  // 这两条判据决定连续天数、也就是决定发多少钱。它们原来长在 `checkin.ts` 里,
  // 而那个文件带 `server-only` —— 在 tsx 下 import 它会让整个测试文件中止,
  // 也就是写了测试也是零执行,而汇总只报 fail 数看不出来(纪律 ②ᶜ)。
  const pure = read('src/lib/checkinDays.ts');
  assert.doesNotMatch(pure, /^import ['"]server-only['"]/m, '纯层被加上了 server-only —— 它的单测会整个不执行');
  assert.doesNotMatch(pure, /from ['"]\.\/prisma['"]/, '纯层带上了 IO,就不再是纯层了');
  assert.match(pure, /export function isPrevCheckinDay\(prev: Date, now: Date, tzOffsetMin: number\)/, '「昨天」判据没收时区参数');
  assert.match(pure, /export function isSameCheckinDay\(a: Date, b: Date, tzOffsetMin: number\)/, '「同一天」判据没收时区参数');
  assert.doesNotMatch(stripComments(pure), /setDate\(/, '「昨天」还在用服务器钟的日期减一');
  // 接线也要钉:纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
  assert.match(read('src/lib/checkin.ts'), /from '\.\/checkinDays'/, 'checkin 没接上纯层,自己又写了一份');
});


test('**时间显示不许再读设备/进程时区** —— 同一笔钱两个人看到两个时刻', () => {
  // 玩家端曾经全站 `toLocaleString('zh-CN')`(读**浏览器**时区)、
  // 后台曾经全站读 **Node 进程**时区。两者都不报错,表现是没有单一事实:
  // 玩家看到 08:30、客服看到 00:30,双方都以为对方记错了。
  const files = repoFiles(/^src\/(app|components)\/.*\.tsx?$/);
  assert.ok(files.length >= 100, `只扫到 ${files.length} 个前端文件 —— 扫描面塌了`);

  // 唯一合法的 `toLocale*` 用途:①金额/数字千分位 ②安全中心那一处「你的本地时间」。
  const ALLOW = new Set(['src/lib/siteTime.ts']);
  const hits: string[] = [];
  for (const f of files) {
    if (ALLOW.has(f)) continue;
    const src = stripComments(read(f));
    for (const m of src.matchAll(/new Date\([^)]*\)\.toLocale\w*\(/g)) {
      hits.push(`${f}: ${m[0]}`);
    }
    // `deviceLocalHint` 是本地时间的**唯一**合法出口,只许安全中心用。
    if (src.includes('deviceLocalHint') && !f.includes('security/SecurityClient')) {
      hits.push(`${f}: deviceLocalHint —— 设备本地时间只许安全中心的登录记录用`);
    }
  }
  assert.deepEqual(hits, [],
    '这些地方直接把时刻按**看的人的时区**渲染了。改法:玩家端 `useSiteTime()`、后台 `useAdminTime()`。\n  '
    + hits.join('\n  '));
});


test('**时区标签必须真的渲染出来** —— 建了 tzLabel 而没人读 = 假配置面的镜像', () => {
  // 2026-08-12 复审实撞:`useSiteTime().tzLabel` / `useAdminTime().tzLabel` 两个都建好了,
  // **零个调用点** —— 而 CHANGELOG 与交付汇报里都写着「时间旁显示 UTC+X 标签」。
  // 能力在、没人读,与「假配置面」是同一形态,只是这次错在我自己的汇报上。
  //
  // 判据钉**落点**不钉机制(玩家端页脚 / 后台页头各一条,**不合并成 some**):
  // 一处删掉、另一处还在的话,那一端的用户就再也看不到按哪个钟切,而守卫会全绿。
  for (const [file, re, why] of [
    ['src/components/aurora/AppFooter.tsx', /tz\.tzLabel/, '玩家端页脚(每一页都渲染的唯一常驻位置)'],
    ['src/app/admin/AdminShell.tsx', /T\.tzLabel/, '后台页头(全后台共用外壳)'],
  ] as Array<[string, RegExp, string]>) {
    assert.match(stripComments(read(file)), re, `${file} 不再显示时区标签 —— ${why}`);
  }
});

// 「取不到租户时区时的兜底只许有一个值」已并进 test/singleSiteRegistry.test.ts G2-17(2026-09-11 T09)。
// 缘起(2026-08-12 复审实撞):报表侧兜底 480、营销执行器侧兜底 0 —— 同一租户差 8 小时的两把尺子。

test('**平台后台的显示钟固定 UTC** —— 跟着租户走的话,新开一个租户就让历史时间集体平移', () => {
  // 第一版取「最东那个租户的时区」,那是照搬报表**窗口**的处理 —— 而窗口取最宽是为了
  // 不截掉任何租户的整天,显示钟要的东西正相反:它必须**稳定**。
  // 用户 2026-08-12 拍板固定 UTC。
  const src = stripComments(read('src/components/admin/AdminRootLayout.tsx'));
  assert.match(src, /isPlatform \? 0 :/, '平台侧显示钟不再是固定 UTC');
  assert.doesNotMatch(src, /widestTenantTzOffsetMin/,
    '平台后台又把显示钟接回「最东租户」了 —— 那会让所有历史时间戳随租户变动而平移');
});


test('**时区只有一个写入点:建租户**(2026-08-14 用户拍板取代 ADR-42 规则 5 的「首充后冻结」)', () => {
  // 旧规则:首笔真实充值前谁都能改,之后冻结、平台可强改。
  // 新规则:**建租户时选定,此后任何人(含平台)都不能改**。
  // 规则变紧了,所以守卫也要跟着换 —— 原来那四条钉的是「冻结闸还在吗」,
  // 而现在冻结这个概念本身没有了,该钉的是**除建租户外没有第二个写入点**。
  const pins: Array<[string, RegExp, string]> = [
    // ① 开户必填:此前落的是空配置,新品牌静默继承 UTC+8,开户的人从没被问过。
    ['src/app/api/admin/tenants/route.ts', /timezone: z\.number\(\)\.int\(\)\.refine\(isValidTzOffsetMin/,
      '建租户接口不再强制填时区'],
    ['src/app/api/admin/tenants/route.ts', /config: \{ timezone \}/,
      '建租户没把选定的时区落库 —— 必填字段收了却不用,是假配置面'],
  ];
  for (const [file, re, why] of pins) {
    assert.match(stripComments(read(file)), re, `${file}: ${why}`);
  }

  // ② 租户设置接口**不接受**这个字段。zod 会把未声明的键静默剥掉,所以"不声明"
  //    本身就是拒绝 —— 但那是隐式的,加回来一行也不会有任何东西红,除了这条。
  const tenantApi = stripComments(read('src/app/api/admin/tenant/route.ts'));
  assert.doesNotMatch(tenantApi, /timezone:\s*z\./,
    '租户设置接口又收 timezone 了 —— 时区只能在建租户时定');
  const platformApi = stripComments(read('src/app/api/admin/tenants/[id]/config/route.ts'));
  assert.doesNotMatch(platformApi, /timezone:\s*z\./,
    '平台代管配置接口又收 timezone 了 —— 平台也不能改');

  // ③ 租户设置页不许再有可编辑的时区控件(留一个点了没用的选择器比没有更糟)。
  const settings = stripComments(read('src/app/admin/settings/SettingsForm.tsx'));
  assert.doesNotMatch(settings, /name="timezone"/,
    '租户设置页又出现了可编辑的时区表单项 —— 接口已经不收了,点了只会静默丢弃');
});

// 「除建租户外,全仓不许有第二处写 config.timezone」已并进 test/singleSiteRegistry.test.ts G2-18(2026-09-11 T09)。
// 扫 src + scripts:下一个写入点最可能出现在一个今天还不存在的文件里 —— 比如某个补数据脚本。

test('**平台租户档案要看得见结算时区,且看得出「没设过」** —— 兜底之后两者长得一样', () => {
  // 2026-08-14 用户实机指出:开通渠道时**必填**的结算时区,详情页一个字都没有。
  // 而同一天拍板「此后谁都不能改」之后,这一项**只剩下平台开户那一次决定** ——
  // 看不见它,等于平台连自己当初选了什么都查不到,而它决定这个品牌的每一天从几点开始。
  //
  // 三条各钉各的(纪律 ②⁷:一条断言盖三件事,少一件照样绿):
  // ① 详情页真的渲染时区;② 接口给的是**原始值**(null = 开通时没选过);
  // ③ 页面写明它不可改 —— 少了这句,运营会去找那个并不存在的编辑入口。
  const page = stripComments(read('src/app/platform/tenants/[id]/TenantDetailClient.tsx'));
  assert.match(page, /结算时区/, '平台租户详情页又不显示结算时区了');
  assert.match(page, /tzOptionOf\(/,
    '详情页自己把偏移分钟数拼成了 UTC±N —— 口径要走同一个清单,否则 :30/:45 那几个会拼错');
  assert.match(page, /t\.timezone == null/,
    '详情页不再区分「没设过」与「设成了 UTC+8」—— 兜底之后这两种在界面上一模一样,'
    + '而前者(批五之前建的存量租户)才是需要平台跟进的那一批');

  assert.match(page, /不可修改/,
    '详情页不再写明时区不可改 —— 运营会去找一个不存在的编辑入口,找不到就会怀疑是坏了');

  // 读侧 2026-08-27 搬到了 `src/lib/adminTenantList.ts`(见 tenantDossier 里的说明)。
  const api = stripComments(read('src/lib/adminTenantList.ts'))
    + stripComments(read('src/app/api/admin/tenants/route.ts'));
  assert.match(api, /timezone: rawTzOffsetMin\(/,
    '租户列表接口把时区兜底成 480 再返回了 —— 那样前端永远看不出「没人选过」');
});

test('**时区选择器不许退回裸数字输入框** —— 填 8 会让全站日界偏 8 分钟且零报错', () => {
  // 改成选择题的**原因**就是这个:合法区间有 1561 个整数,真实时区只有 33 个。
  // 两个落点各钉一条(建租户 / 租户设置),删掉其中一个照样绿是不可接受的。
  // 2026-08-14 起只剩**一个**落点:租户设置页的控件已改成只读回显(时区不可改)。
  for (const [file, why] of [
    ['src/app/platform/tenants/TenantManager.tsx', '平台建租户'],
  ] as Array<[string, string]>) {
    const src = stripComments(read(file));
    assert.match(src, /TZ_OPTIONS\.map/, `${why}的时区控件不再从可选清单渲染`);
    assert.doesNotMatch(src, /name="timezone"[\s\S]{0,400}?<InputNumber/,
      `${why}的时区又变回了裸数字输入框 —— 运营可以填 8`);
  }
});


test('**TZ=UTC 要钉在每一个启动方式上** —— 只钉一处,另一条路起的进程照样跟着机器漂', () => {
  // ADR-42 批二。三个落点各钉一条(**不合并**):它们服务于不同的启动方式,
  // 少任何一个,那条路径起的进程时钟就是「这台机器碰巧的时区」。
  const pins: Array<[string, RegExp, string]> = [
    // pm2:必须挂在 base 上,而不是只给 bs-app —— 定时任务与扫链进程也在算日期。
    ['ecosystem.config.js', /const base = \{[^}]*TZ: 'UTC'/, 'pm2 的公共 env 里没有 TZ=UTC(挂到单个进程上不算)'],
    ['.env.example', /^TZ=UTC$/m, '.env.example 没有 TZ=UTC —— 不走 pm2 的部署方式就没人告诉他要设'],
    // 自建实例的开服清单:数据库那条是**需要重连才生效**的一次性动作,漏了零报错。
    ['scripts/instance-setup.mjs', /ALTER DATABASE .* SET timezone TO 'UTC'/, '开实例的清单里没有「把数据库时区钉成 UTC」这一步'],
    // 2026-08-12 实机补:上面三处**都没覆盖到本机实际在用的那条路径**(`npm run deploy`
    // → `next start`,不走 pm2;而 `.env.example` 只是模板)。上线后进程仍跟着机器时区跑。
    ['scripts/deploy.mjs', /TZ: process\.env\.TZ \?\? 'UTC'/, '部署脚本起服务时没带 TZ —— 这是本机实际在用的启动路径'],
  ];
  for (const [file, re, why] of pins) {
    assert.match(stripComments(read(file)), re, `${file}: ${why}`);
  }
});

test('**时钟自检必须真去问进程和数据库**,只看 env 的话最该喊的情况恰好不喊', () => {
  // `TZ` 没设时进程跟着机器走(env 里查不到);数据库会话时区压根不在 env 里。
  // 所以这两条判定的输入必须是**真实探测值**,不能是 `process.env` 的读数。
  const src = stripComments(read('src/lib/serviceHealth.ts'));
  assert.match(src, /clockNotices\(\{/, '服务状况页没有接时钟自检');
  assert.match(src, /processOffsetMin: new Date\(\)\.getTimezoneOffset\(\)/,
    '进程时区不是真问出来的 —— 换成读 env 的话,TZ 没设时会被当成「没问题」');
  assert.match(src, /dbTimeZone: await dbTimeZone\(\)/, '数据库会话时区没有真查');
  assert.match(src, /SHOW timezone/, '没有那条探测查询');
});
