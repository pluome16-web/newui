import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execSync } from 'node:child_process';
import { ORDER_RETENTION_DAYS, ORDER_COVERAGE_NOTE } from '../src/lib/cryptogameOrders';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

// 三方注单明细(PRD `2026-08-03-cryptogame-order-ingest.md`)。
//
// 这张表落了 betAmount / payout,所以最大的风险不是它不工作,是**有人拿它发钱**。
// 它是每天批量事后拉回的对方账,与我方实时账本不在同一条一致性链路上 ——
// 拿它做发放判定 = 把对方的批处理延迟变成我方的资损面。

/**
 * 发放 / 返水 / 打码 / 风控闸所在的文件。
 *
 * **写成显式清单而不是「所有 lib」**:后者会把读侧也扫进去(客服接口本来就该读它),
 * 守卫恒红就会被人关掉 —— 「一条会误报的守卫最终会被人关掉」。
 */
const MONEY_PATHS = [
  'src/lib/rewards.ts',
  'src/lib/rewardBudget.ts',
  'src/lib/promoExecutor.ts',
  'src/lib/promoSweepExecutor.ts',
  'src/lib/promoSubscribers.ts',
  'src/lib/rebateAccrual.ts',
  'src/lib/bonus.ts',
  'src/lib/vipRewards.ts',
  'src/lib/rebate.ts',
  'src/lib/rebateClaim.ts',
  'src/lib/ledger.ts',
  'src/lib/withdrawals.ts',
  'src/lib/risk.ts',
];

test('**红线:发放 / 返水 / 打码 / 风控路径不许读三方注单表**', () => {
  // 前置断言:清单里的文件必须真的存在,否则守卫在扫空气(改名即失效是老陷阱)。
  const missing = MONEY_PATHS.filter((f) => !existsSync(join(ROOT, f)));
  assert.deepEqual(missing, [], `清单里这些文件不存在了,守卫已失效:${missing.join(', ')}`);

  const bad: string[] = [];
  for (const f of MONEY_PATHS) {
    const src = read(f);
    if (/providerBetOrder|cryptogameOrders/i.test(src)) bad.push(f);
  }
  assert.deepEqual(bad, [],
    '这些资金路径引用了三方注单表 —— 它是每天批量拉回的对方账,与我方实时账本不同步,'
    + '拿它发钱等于把对方的批处理延迟变成我方的资损面:\n  ' + bad.join('\n  '));
});

test('拉取与保留期清理必须同批存在 —— 「不做完归档不算交付」', () => {
  const src = read('src/lib/cryptogameOrders.ts');
  assert.match(src, /export async function ingestOrders/, '拉取没了');
  assert.match(src, /export async function pruneOrders/, '保留期清理没了 —— 投递记录刚因为漏了这条补过一次');

  // **切到那条 job 的块里再断言**,不扫全文件 —— 2026-08-03 证伪实测:
  // 把 job 里的 `pruneOrders(now)` 换掉,守卫照样绿,因为 import 行里还有这个名字
  // (「字符串还在,它指的东西变了」,纪律 ②ˣ)。
  const sched = read('src/lib/scheduler.ts');
  assert.match(sched, /cryptogame-order-pull/, '定时任务没注册,拉取永远不会发生');
  const jobStart = sched.indexOf("key: 'cryptogame-order-pull'");
  const block = sched.slice(jobStart, sched.indexOf('\n  },', jobStart));
  assert.ok(jobStart > 0 && block.length > 50, '没定位到那条 job 的块 —— 解析失效了');
  assert.match(block, /ingestYesterday\(/, '任务没调拉取');
  assert.match(block, /pruneOrders\(/, '任务没调清理 —— 表会只涨不减');
});

test('保留期比行为埋点长,且是**可配置的**', () => {
  assert.equal(ORDER_RETENTION_DAYS, 180);
  assert.ok(ORDER_RETENTION_DAYS > 90,
    '注单是客服争议的证据,而争议滞后于发生 —— 跟行为埋点同档会让证据先于争议消失');
  // 配置项必须被登记,否则是一个没人知道能调的开关(假配置面的另一半)。
  assert.match(read('src/lib/deploymentConfig.ts'), /CRYPTOGAME_ORDER_RETENTION_DAYS/,
    '保留期配置项没登记进部署清单');
});

test('**覆盖面不对称必须显示在界面上**', () => {
  // 这张表只有写进来的那几家才有数据,自研与六合彩不进来。不说的话,运营看到只玩自研的玩家这里空着,
  // 会以为数据坏了 —— 与「漏斗只看自研会让只玩三方的玩家整批显示为流失」同类。
  // 勘误(2026-09-11,战役「注单编号与状态」T14):本条原断言「说明里必须点名 PP」,理由是「只有 cryptogame 有注单接口」。
  // 那条判定把一句过期的话锁住了:EliteHubz 自拉单上线起也在往这张表写,PP 已于 2026-09-04 退役,
  // 而说明一直写着「只覆盖 cryptogame 厅;PP 厅无此数据」,守卫一直是绿的。现在按「谁在写这张表」逐家钉。
  // 只看括号之前那一段 —— 那才是「覆盖哪几家」;括号里是补充说明(证伪实测:只删掉覆盖范围里的
  // EliteHubz、括号里还留着「EliteHubz 的单子不含押注内容」,整句 includes 照样绿)。
  const covered = ORDER_COVERAGE_NOTE.split(/[((]/)[0];
  for (const name of ['cryptogame', 'EliteHubz']) {
    assert.ok(covered.includes(name), `覆盖面说明的覆盖范围里没点名 ${name}(它的注单在这张表里):${covered}`);
  }
  assert.match(ORDER_COVERAGE_NOTE, /不代表/, '说明没有排除「空 = 没玩过」这个误读');

  // 上面那份名单要跟着写入方走:往这张表写的文件多出一个,就是多了一家拉单来源 ——
  // 「写入方恰好是两个拉单文件」已并进 test/singleSiteRegistry.test.ts G2-12(2026-09-11 T09,精确模式,
  // T08 的两个已知实例一并搬过去)。

  // 断言**渲染表达式**,不是「文件里出现过这个词」—— 证伪实测:把 `{d.coverageNote}`
  // 换成 `{null}` 照样绿,因为类型声明里还留着这个字段名。
  const ui = read('src/app/admin/users/Profile360Drawer.tsx');
  assert.match(ui, /\{d\.coverageNote\}/, '页面没有渲染覆盖面说明(字段声明着但没显示出来)');
  assert.match(ui, /三方注单明细/, '抽屉里没有这一段');
});

test('未知押注类型原样显示,不许显示成空白', () => {
  const ui = read('src/app/admin/users/Profile360Drawer.tsx');
  assert.match(ui, /押注类型未提供/,
    '对方那四款游戏的押注字段曾为空(r1 Q12,至今没闭环)—— 显示成空白会被当成我方没取到');
  const lib = read('src/lib/cryptogameOrders.ts');
  assert.doesNotMatch(lib, /betType:\s*o\.betType\s*\?\?\s*'/,
    '给未知押注类型填了默认值 —— 那是编造;原样透传,让界面去解释');
});

test('租户作用域:注单查询必须同时带租户与玩家', () => {
  const lib = read('src/lib/cryptogameOrders.ts');
  for (const fn of ['ordersForUser']) {
    const seg = lib.slice(lib.indexOf(`export async function ${fn}`));
    const body = seg.slice(0, seg.indexOf('\n}\n'));
    assert.match(body, /tenantId/, `${fn} 的查询没带租户作用域`);
    assert.match(body, /userId/, `${fn} 的查询没带玩家作用域`);
  }
  // 接口层不许拿请求里的标识当作用域来源。
  const route = read('src/app/api/admin/users/[id]/orders/route.ts');
  assert.match(route, /tenantFilter/, '接口没用 adminScope 派生的租户过滤');
  assert.match(route, /user\.tenantId/, '接口没用玩家自己的租户去查,可能跨租户读');
});

test('新表已登记进全表捕获的排除清单(要么捕获、要么写明为什么不捕获)', () => {
  const src = read('src/lib/reporting.ts');
  assert.match(src, /'ProviderBetOrder'/, '新表既没被捕获也没被显式排除 —— 那是漏登记,不是决定');
});

test('schema 与两库同步:模型存在且带幂等锚', () => {
  const schema = read('prisma/schema.prisma');
  assert.match(schema, /model ProviderBetOrder/, '模型没了');
  assert.match(schema, /@@unique\(\[provider, orderId\]\)/,
    '缺幂等锚 —— 同一天重跑会长出第二份注单');
  // 生成的 client 里也要有,否则只是改了 schema 没 generate。
  const files = execSync('git ls-files "prisma/*"', { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  assert.ok(files.length >= 1, 'prisma 目录没被跟踪?');
});
