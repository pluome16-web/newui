import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { geoVerdict, parseBlockedCountries, isApiPath, GEO_EXEMPT_PREFIXES } from '../src/lib/geoGate';
import { oppositeOption, findHedgePairs, HEDGE_EXCLUDED_OPTIONS } from '../src/lib/lotteryHedge';
import { regionFrom } from './sliceAt';

// 2026-08-07 盘点点名的四条「现在就在漏」的修复。
// 判定口径全部抽成纯函数,守卫喂真数据跑(纪律 ②ˣ);源码扫描只用来钉接线(②⁗)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// ── ① 地理封锁:接口面必须过闸,但资金链路必须豁免 ────────────────────────
test('**名单为空 = 整条闸不启用**(默认就是空的,不许因为改了代码就突然开始拦人)', () => {
  for (const p of ['/', '/api/wallet/withdraw', '/games']) {
    assert.deepEqual(geoVerdict({ pathname: p, country: 'CN', blocked: [], strict: false }), { action: 'allow' });
    assert.deepEqual(geoVerdict({ pathname: p, country: 'CN', blocked: [], strict: true }), { action: 'allow' });
  }
});

test('**接口面也过闸** —— 这正是 2026-08-07 之前漏掉的那一半', () => {
  const blocked = ['CN'];
  // 页面拦得住(以前也拦得住)
  assert.equal(geoVerdict({ pathname: '/games', country: 'CN', blocked, strict: false }).action, 'block');
  // 接口以前完全不受拦 —— 受限辖区的人打不开页面,却调得动下注和提现
  assert.equal(geoVerdict({ pathname: '/api/lottery/bet', country: 'CN', blocked, strict: false }).action, 'block');
  assert.equal(geoVerdict({ pathname: '/api/wallet/withdraw', country: 'CN', blocked, strict: false }).action, 'block');
});

test('**资金链路必须豁免** —— 拦了就是把正常回调掐断,而现场看不出与地理封锁有关', () => {
  const blocked = ['CN', 'US'];
  // 请求方不是玩家:游戏方回调服务器 / 租户主机上的签名器 / 自托管实例的上报进程
  for (const p of [
    '/api/integrations/cryptogame/wallet/bet',
    '/api/internal/payouts',
    '/api/central/report',
    '/api/health',
  ]) {
    assert.deepEqual(geoVerdict({ pathname: p, country: 'CN', blocked, strict: false }), { action: 'allow' },
      `${p} 被地理闸拦了 —— 它的请求方不是玩家,拦它只会掐断资金链路`);
    // 严格模式下同样豁免:这些请求方本来就不会带 CDN 国家头
    assert.deepEqual(geoVerdict({ pathname: p, country: '', blocked, strict: true }), { action: 'allow' });
  }
  // 豁免清单不许空 —— 空了等于这条守卫在验一个不存在的机制
  assert.ok(GEO_EXEMPT_PREFIXES.length >= 4);
});

test('**解不出国家:默认放行,严格模式才拒**(默认开会把没有 CDN 的部署整站打死)', () => {
  const blocked = ['CN'];
  assert.deepEqual(geoVerdict({ pathname: '/', country: '', blocked, strict: false }), { action: 'allow' });
  assert.deepEqual(geoVerdict({ pathname: '/', country: '', blocked, strict: true }),
    { action: 'block', reason: 'unknown-country' });
});

test('名单解析:大写、去空、去重', () => {
  assert.deepEqual(parseBlockedCountries(' cn , US ,, cn '), ['CN', 'US']);
  assert.deepEqual(parseBlockedCountries(undefined), []);
});

test('接口路径判定不许把 /apixxx 之类误当接口', () => {
  assert.equal(isApiPath('/api/x'), true);
  assert.equal(isApiPath('/api'), true);
  assert.equal(isApiPath('/apiary'), false);
  assert.equal(isApiPath('/games'), false);
});

test('**middleware 真的接了这套判定,而且接口请求不跑获客采集**', () => {
  const src = read('src/middleware.ts');
  assert.ok(/geoVerdict\(/.test(src), 'middleware 没调纯函数 —— 判定又散回了分支里');
  assert.ok(!/matcher:.*\|api\)/.test(src) && !/favicon\.ico\|api\)/.test(src),
    'matcher 仍然把 api 排除在外 —— 接口面等于没进闸');
  // 接口请求要在采集之前短路:每个接口请求都种一次 cookie 会把「一次访问」稀释成「一次请求」。
  // **从函数体开始切**:`VISITOR_COOKIE` 在文件顶部的 import 里也出现一次,
  // 从文件开头找会拿到那一处,断言就恒假 —— 这类「找到的是同名的另一处」是源码守卫的典型坑。
  const body = src.slice(src.indexOf('export function middleware('));
  const gate = body.indexOf('isApiPath(req.nextUrl.pathname)');
  const cookie = body.indexOf('res.cookies.set(VISITOR_COOKIE');
  assert.ok(gate > 0, 'middleware 里没有接口短路');
  assert.ok(cookie > gate, '接口短路必须排在种匿名标识之前');
});

// ── ② 六合彩对冲刷佣:只做信号,且不许误报 ────────────────────────────────
test('**二元两面盘互为对立面**', () => {
  assert.equal(oppositeOption('liangmian', 'BIG'), 'SMALL');
  assert.equal(oppositeOption('liangmian', 'SMALL'), 'BIG');
  assert.equal(oppositeOption('liangmian', 'ODD'), 'EVEN');
  assert.equal(oppositeOption('liangmian', 'HOME'), 'WILD');
});

test('**复合两面与多选一玩法不算对冲** —— 算进来只会制造永远清不掉的误报', () => {
  // 「大单」不中时结果可能是大双/小单/小双三者之一,押「大单+小双」只覆盖四分之二
  for (const o of HEDGE_EXCLUDED_OPTIONS) {
    assert.equal(oppositeOption('liangmian', o), null, `${o} 被当成了对立面`);
  }
  // 色波三选一、生肖十二选一:押两个是分散不是对冲
  assert.equal(oppositeOption('sebo', 'RED'), null);
  assert.equal(oppositeOption('texiao', 'RAT'), null);
  // 玩法不在名单里就一律不判
  assert.equal(oppositeOption('tema', 'BIG'), null);
});

test('**找出跨账户对冲对**', () => {
  const pairs = findHedgePairs([
    { userId: 'a', play: 'liangmian', option: 'BIG', amountCents: 10_000n },
    { userId: 'b', play: 'liangmian', option: 'SMALL', amountCents: 10_000n },
  ]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].userA, 'a');
  assert.equal(pairs[0].userB, 'b');
});

test('**同一个人押两面不算** —— 那是保守打法,不产生跨账户套利', () => {
  const pairs = findHedgePairs([
    { userId: 'a', play: 'liangmian', option: 'BIG', amountCents: 10_000n },
    { userId: 'a', play: 'liangmian', option: 'SMALL', amountCents: 10_000n },
  ]);
  assert.equal(pairs.length, 0);
});

test('**两边金额量级不相当不算** —— 押 $100 大 + $1 小 是顺手买的小注,不是对冲', () => {
  assert.equal(findHedgePairs([
    { userId: 'a', play: 'liangmian', option: 'BIG', amountCents: 10_000n },
    { userId: 'b', play: 'liangmian', option: 'SMALL', amountCents: 100n },
  ]).length, 0);
  // 刚好过门槛(50%)要算
  assert.equal(findHedgePairs([
    { userId: 'a', play: 'liangmian', option: 'BIG', amountCents: 10_000n },
    { userId: 'b', play: 'liangmian', option: 'SMALL', amountCents: 5_000n },
  ]).length, 1);
});

test('**同一对只报一次**,且同一人的多笔先聚合再判', () => {
  const pairs = findHedgePairs([
    { userId: 'a', play: 'liangmian', option: 'BIG', amountCents: 4_000n },
    { userId: 'a', play: 'liangmian', option: 'BIG', amountCents: 6_000n }, // 聚合后 10000
    { userId: 'b', play: 'liangmian', option: 'SMALL', amountCents: 10_000n },
  ]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].amountA + pairs[0].amountB, 20_000n);
});

test('**检测只报「已判定关联」的对**,而且挂在结算抢占赢家那一支', () => {
  const risk = read('src/lib/risk.ts');
  // **从文档注释开始切**,不是从 `export` 那一行 —— 判定的「为什么这么写」全在注释里,
  // 从函数签名切会把它整段排除在扫描面外(而那正是最该被钉住的部分)。
  // 锚点取不到就炸(`regionFrom`),下面有负向断言,不能让空串把它变绿(纪律 ②ᵃ)。
  const fn = regionFrom(risk, '六合彩「两个号押对立面刷返佣」的检测', '// Number of accounts', '对冲检测接线守卫');
  assert.ok(/linkedAccounts\(/.test(fn), '不查关联就报 = 两个真实玩家对赌也会被报,永久噪声');
  // ⚠️ 2026-09-18(战役「六合彩结算吞吐」T07 · D-294)改了这两条断言的对象,原来的判定是错的:
  // 原来钉的是「必须写 `accounts.includes(p.userB)`」与注释里「先按注单找候选对,再对候选对查关联」——
  // 那句注释的前提「候选对通常只有个位数」被修前基线推翻了(5 万注均匀组约 10 万对、约 20 万次查询,
  // 两面各两万人时候选对能上亿),照它钉住等于把超线性的写法锁死。PO 翻案后改成按人查关联:
  // 「只报已关联的对」这件事搬进纯函数 `findLinkedHedgePairs`,由 `test/lotteryHedgeEquivalence.test.ts`
  // 喂随机注单 + 随机关联关系与旧写法逐一比对(那才是会红的约束);这里只钉接线。
  const code = fn.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n'); // 注释不算命中(纪律 ②′)
  assert.ok(/findLinkedHedgePairs\(/.test(code), '必须经按人查关联的纯函数找对(它只报已关联的对)');
  assert.doesNotMatch(code, /findHedgePairs\(/, '不许接回两两配对的写法 —— 组合数随两面人数相乘,先撑爆内存');

  const lot = read('src/lib/lottery.ts');
  assert.ok(/if \(won && tenant\) \{[\s\S]{0,200}?evaluateLotteryHedge/.test(lot),
    '必须挂在 finalizeDraw 的抢占赢家分支 —— 挂别处会随并发跑两遍产出重复告警');
  assert.ok(/catch[\s\S]{0,160}?对冲刷佣检测失败/.test(lot),
    '检测失败绝不能让已经结完的一期回滚(它只是信号,不是资金动作)');
});

// ── ③ 返佣领取侧的账号状态闸 ──────────────────────────────────────────────
test('**被封禁的推广人不许再领走佣金**,而且判定在事务内', () => {
  const src = read('src/lib/referrals.ts');
  const fn = src.slice(src.indexOf('export async function claimReferral'));
  const tx = fn.indexOf('prisma.$transaction');
  const gate = fn.indexOf("me.status !== 'ACTIVE'");
  assert.ok(gate > 0, '领取侧没有账号状态闸 —— 封号拦住的是他下注,不是他取钱');
  assert.ok(gate > tx, '状态闸必须在事务内 —— 事务外判等于给了「先点领取、运营同时点封禁」的窗口');
  // **判定要直接构成 if 条件、且命中后真的抛**。只断言这个字符串出现过是不够的:
  // 证伪实测 `if (false && me.status !== 'ACTIVE')` 照样全绿 ——
  // 与金额规范里点名的 `if (false && overBetLimit(...))` 是同一个坑。
  assert.match(fn, /if \(me\.status !== 'ACTIVE'\) \{[\s\S]{0,220}?throw new ReferralClaimError/,
    '状态闸必须直接作为 if 条件并抛错 —— 被 `false &&` 之类禁用掉时,只查字符串的守卫是绿的');
  assert.ok(/me\.tenantId !== tenant\.id/.test(fn), '领取必须带租户作用域');
});

// ── ④ 后台操作员两步验证:开通入口 ────────────────────────────────────────
test('**操作员密钥有地方能写进去了** —— 此前校验分支完整但零写入路径', () => {
  const setup = read('src/app/api/admin/2fa/setup/route.ts');
  assert.ok(/operator\.update\(/.test(setup) && /twoFactorSecret: secret/.test(setup),
    '没有任何地方写入 operator.twoFactorSecret,那道闸就永远走不到');
  const enable = read('src/app/api/admin/2fa/enable/route.ts');
  assert.ok(/twoFactorEnabled: true/.test(enable) && /lastTotpStep: step/.test(enable),
    '开启时要一并记下已用步长,否则刚开启的那个码 30 秒内还能再用一次');
  const disable = read('src/app/api/admin/2fa/disable/route.ts');
  assert.ok(/verifyTotpStep/.test(disable),
    '关闭也要动态码 —— 否则拿到会话的人可以直接把这道闸关掉,等于没有');
  assert.ok(/step <= op\.lastTotpStep/.test(disable), '关闭要防重放');
});

test('**这一页真的进得去** —— 文件在但没人链接过去,等于没做', () => {
  // 2026-08-13:外壳两侧共用,入口地址改成按**自己那一侧**算 ——
  // 写死 `/admin/security` 的话,平台运营点进去会被准入闸弹回首页(看起来像「按钮坏了」)。
  const shell = read('src/app/admin/AdminShell.tsx');
  assert.match(shell, /router\.push\(`\$\{ADMIN_PREFIX\[side\]\}\/security`\)/,
    '右上角账号菜单里没有入口(或写死了某一侧的地址),运营找不到这一页');
  // 两侧各钉一条(纪律 ②⁷:合成一条的话,删掉一侧照样绿)。
  for (const f of ['src/app/admin/security/page.tsx', 'src/app/platform/security/page.tsx']) {
    const page = read(f);
    assert.ok(/requireOperator\(\)/.test(page) && !/pageGuard\(/.test(page),
      `${f} 不该挂权限键 —— 挂了会造出「有些操作员永远开不了两步验证」的洞`);
    assert.ok(/AdminTwoFactor/.test(page), `${f} 没渲染表单组件`);
  }
});
