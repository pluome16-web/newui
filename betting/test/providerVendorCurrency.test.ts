import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  normalizeCurrencies, vendorSupports, vendorCurrencyState, vendorKeyOf, blocksPublish,
  vendorCurrencyUnsupportedHint, vendorCurrencyUnknownHint, vendorCurrencyLegacyHint,
  vendorCurrencyBlockedMessage, currencyGatedProviders,
  VENDOR_CURRENCY_UNSUPPORTED_TAG, VENDOR_CURRENCY_UNKNOWN_TAG,
  type CurrencyGates,
} from '../src/lib/providerVendorSpec';
import { ehVendorRows } from '../src/integrations/elitehubz/vendors';
import { PROVIDER_CAPS } from '../src/lib/providerCapabilities';
import { regionFrom } from './sliceAt';

// T15 · 厂牌币种闸的口径层。**喂数据跑,不 grep 源码**(纪律 ②ˣ)——
// 这一层判的是「这款游戏能不能上架」,而 grep 只能证明某个符号出现过。
// 文件尾部另有一组**接线**断言(纪律 ②⁗:纯函数守卫不覆盖调用点)。

// ── 对方那份数据的形状,我方没有文档 ────────────────────────────────────────

test('normalizeCurrencies:数组与逗号串都要接住(对方形状未经文档确认)', () => {
  assert.deepEqual(normalizeCurrencies(['MYR', 'USD', 'THB']), ['MYR', 'USD', 'THB']);
  assert.deepEqual(normalizeCurrencies('MYR,USD,THB'), ['MYR', 'USD', 'THB']);
  assert.deepEqual(normalizeCurrencies('MYR, USD , THB'), ['MYR', 'USD', 'THB']);
  assert.deepEqual(normalizeCurrencies('myr|usd'), ['MYR', 'USD']);
  assert.deepEqual(normalizeCurrencies(['MYR USD', 'thb']), ['MYR', 'USD', 'THB']);
  // 去重,顺序保持第一次出现
  assert.deepEqual(normalizeCurrencies(['USD', 'usd', ' USD ']), ['USD']);
  // 认不出来的一律空数组 —— 由调用方按「判不出来」处理,而不是「一种都不支持」
  for (const junk of [null, undefined, {}, 42, [1, 2], '']) {
    assert.deepEqual(normalizeCurrencies(junk), [], `junk=${JSON.stringify(junk)}`);
  }
});

test('vendorSupports:大小写与空白不算差异;本站没配币种时不在这里拒', () => {
  assert.equal(vendorSupports(['MYR', 'USD'], 'usd'), true);
  assert.equal(vendorSupports(['MYR', 'USD'], ' USD '), true);
  assert.equal(vendorSupports(['MYR', 'THB'], 'USD'), false);
  assert.equal(vendorSupports([], 'USD'), false);
  // 没配币种 = 判不出来。在这里拒的话,运营会被指去查厂牌,而真正没配的是连接参数。
  assert.equal(vendorSupports([], ''), true);
});

test('ehVendorRows:三种信封形状都解析;认不出码的条目丢掉,不造空码行', () => {
  const one = { Code: 'JILI', Name: 'JILI', SupportedCurrencies: 'MYR,USD,THB' };
  // ① 裸数组 ② {Providers:[…]} ③ {Data:[…]}
  for (const raw of [[one], { Providers: [one] }, { Data: [one] }]) {
    const rows = ehVendorRows(raw);
    assert.equal(rows.length, 1, `形状 ${JSON.stringify(raw).slice(0, 40)}`);
    assert.deepEqual(rows[0], { vendorCode: 'JILI', vendorName: 'JILI', supportedCurrencies: ['MYR', 'USD', 'THB'] });
  }
  // 游戏清单接口用的是 ProviderCode/ProviderName —— 厂牌清单用哪一套没写死过,两套都接
  assert.deepEqual(
    ehVendorRows([{ ProviderCode: 'PRGM', ProviderName: 'Pragmatic Play', SupportedCurrencies: ['MYR', 'IDR'] }])[0],
    { vendorCode: 'PRGM', vendorName: 'Pragmatic Play', supportedCurrencies: ['MYR', 'IDR'] },
  );
  // 认不出码的丢掉 —— 空码行会和「清单里没有这家」混成同一个观察结果,而那是不同的档位
  assert.deepEqual(ehVendorRows([{ Name: '没有码' }, null, 'x', 7]), []);
  // 认不出信封 → 空数组(由调用方按「这一轮没拉到」处理)
  assert.deepEqual(ehVendorRows({ Whatever: 1 }), []);
  // 厂牌名缺失时回落成码本身,不留空串(拒绝原因的主语不能是空)
  assert.equal(ehVendorRows([{ Code: 'JDB', SupportedCurrencies: 'MYR' }])[0].vendorName, 'JDB');
});

// ── 三档判定 ────────────────────────────────────────────────────────────────

/** 与 staging 实测同形:14 家里只有 JILI 含 USD。 */
const GATES: CurrencyGates = {
  elitehubz: {
    currency: 'USD',
    fetched: true,
    vendors: { JILI: true, PRGM: false, REDT: false },
  },
};

test('ok:清单里有这家且含本站币种 → 放行', () => {
  assert.equal(vendorCurrencyState('elitehubz', 'JILI', GATES), 'ok');
  assert.equal(blocksPublish('ok'), false);
});

test('unsupported:清单里有这家、不含本站币种 → 拒绝新上架', () => {
  assert.equal(vendorCurrencyState('elitehubz', 'PRGM', GATES), 'unsupported');
  assert.equal(blocksPublish('unsupported'), true);
});

test('unknown ①:从来没拉到过清单 → 放行(fail-open),不是整家灰掉', () => {
  const never: CurrencyGates = { elitehubz: { currency: 'USD', fetched: false, vendors: {} } };
  // 放行 —— 全判「不支持」会让对方接口抖一次就把整个上架页瘫掉
  assert.equal(vendorCurrencyState('elitehubz', 'PRGM', never), 'unknown');
  assert.equal(blocksPublish('unknown'), false);
  assert.equal(vendorCurrencyState('elitehubz', 'JILI', never), 'unknown');
});

test('unknown ②:清单拉到了但没有这家 → 也算判不出来,不算不支持', () => {
  // 游戏行上的厂牌码来自游戏码前缀,清单是另一条接口 —— 对不上是**我方的映射问题**,
  // 不是「对方声明它不支持 USD」的证据。判成 unsupported 会按一个不成立的理由灰掉一批游戏。
  assert.equal(vendorCurrencyState('elitehubz', 'NEWVENDOR', GATES), 'unknown');
  assert.equal(blocksPublish(vendorCurrencyState('elitehubz', 'NEWVENDOR', GATES)), false);
});

test('fail-open 的两条代价必须同时兑现:放行 + 页面写明', () => {
  // 判据不是「文案里有某个词」,是**这一档有没有话说**:静默当成正常 = 这道闸不存在。
  const hint = vendorCurrencyUnknownHint('USD');
  assert.ok(hint.includes('USD'), '提示里要写出本站币种');
  assert.ok(hint.includes('尚未同步'), '提示要说清是「没拉到」而不是「不支持」');
  assert.ok(hint.includes('放行'), '提示要坦白这一档是放行的 —— 否则运营会以为它被挡住了');
  assert.ok(VENDOR_CURRENCY_UNKNOWN_TAG.length <= 6, '标签要短,游戏状态列只有一档宽');
});

test('不受管的来源一律 ok:自研、没登记的供应商、闸为空', () => {
  assert.equal(vendorCurrencyState('inhouse', 'inhouse', GATES), 'ok');
  assert.equal(vendorCurrencyState('cryptogame', 'cryptogame', GATES), 'ok');
  assert.equal(vendorCurrencyState('elitehubz', 'PRGM', {}), 'ok');
  assert.equal(vendorCurrencyState(null, null, GATES), 'ok');
});

test('vendorKeyOf:厂牌码的回退只有一处(页面与接口必须算出同一个键)', () => {
  assert.equal(vendorKeyOf('elitehubz', 'JILI'), 'JILI');
  // 直连供应商没有厂牌这一层 → 回落成来源名本身
  assert.equal(vendorKeyOf('cryptogame', null), 'cryptogame');
  assert.equal(vendorKeyOf('cryptogame', undefined), 'cryptogame');
});

test('拒绝原因说得出「哪一家 · 哪个币种 · 找谁」', () => {
  const msg = vendorCurrencyBlockedMessage('Pragmatic Play', 'USD');
  assert.ok(msg.includes('Pragmatic Play'), '要说是哪一家厂牌');
  assert.ok(msg.includes('USD'), '要说是哪个币种');
  assert.ok(msg.includes('联系平台'), '租户改不了这件事,话要指向平台');
  assert.ok(msg.includes('可以下架'), '只挡新上架 —— 得告诉运营存量还撤得下来');
});

test('存量已上架那一档:文案必须说「不自动下架」', () => {
  // 这是 PRD §3.8 C1 的产品决定。文案不说的话,运营会等着它自己消失。
  const legacy = vendorCurrencyLegacyHint('USD');
  assert.ok(legacy.includes('不会'), '要写明不会自动下架');
  assert.ok(legacy.includes('下架'), '要点出「下架」这个动作,让运营知道下一步是什么');
  assert.notEqual(legacy, vendorCurrencyUnsupportedHint('USD'), '已上架与未上架两档的说明不同');
  // 两档用**同一个词**当标签,只换颜色 —— 换词会被读成两回事
  assert.equal(VENDOR_CURRENCY_UNSUPPORTED_TAG, '币种不支持');
});

test('受管来源来自登记表,不是另写的名单', () => {
  const gated = currencyGatedProviders();
  assert.deepEqual(gated, ['elitehubz'], '今天只有聚合商 EliteHubz 有厂牌这一层');
  // 反方向:登记表里每个 true 都要出现在这个清单里(将来加第二家聚合商时不会漏)
  for (const [p, caps] of Object.entries(PROVIDER_CAPS)) {
    assert.equal(gated.includes(p), caps.vendorCurrencyGate, `${p} 的登记与清单必须一致`);
  }
});

// ── 接线(纪律 ②⁗:函数写对、接错地方,故障形态一模一样)────────────────────
//
// 下面每一处**各钉一条**,不合并成「至少有一处调了」——
// 合并的话删掉其中一个落点照样绿,而那正是「某一侧的闸静默消失」的形态(纪律 ②⁷)。

const read = (p: string) => readFileSync(p, 'utf8');
/** 去掉注释行再判 —— 注释里写着这些名字,全文匹配会恒真(纪律 ②′③)。 */
const code = (p: string) => read(p).split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
}).join('\n');

test('接线 ①:单款上架 PUT 真的拦(判定构成 if 条件,且命中后真的返回 403)', () => {
  const s = code('src/app/api/admin/games/route.ts');
  assert.match(s, /const cur = await gameCurrencyState\(gameCode\)/, '要按这一款去查');
  assert.match(
    s,
    /if \(blocksPublish\(cur\.state\)\) \{[\s\S]{0,200}?jsonError\(vendorCurrencyBlockedMessage\([\s\S]{0,80}?403\)/,
    '判定要直接构成 if 条件,且命中后回 403 + 原因(不是记个日志就放过去)',
  );
  // 只挡新上架:整段必须在 `if (published)` 里面
  const pub = s.indexOf('if (published) {');
  assert.ok(pub >= 0 && s.indexOf('gameCurrencyState(gameCode)') > pub, '币种闸只挡上架方向,不许挡下架');
});

test('接线 ②:批量上架把不支持的剔出 targets,并单独回显跳过数', () => {
  const s = code('src/app/api/admin/games/bulk/route.ts');
  assert.match(s, /const currencyOff = \(g: \{[^}]*\}\) =>[\s\S]{0,200}?blocksPublish\(vendorCurrencyState\(/,
    '批量要用同一个判定');
  assert.match(s, /targets = hits\.filter\(\(g\) => \(publish \?[\s\S]{0,120}?!currencyOff\(g\)/,
    '不支持的必须真的被剔出 targets —— 只算个数不剔出去等于没拦');
  assert.match(s, /skippedCurrency,/, '跳过数要单独回显:与「未授权」合并的话运营会去查错的开关');
});

test('接线 ③:上架页在服务端算好闸并传给客户端', () => {
  const s = code('src/app/admin/games/page.tsx');
    assert.match(s, /import \{ currencyGates \} from '@\/lib\/providerVendors'/);
  assert.match(s, /currencyGates=\{gates\}/, '算了不传等于没算');
});

test('接线 ④:列表三样都在 —— 标记 · 开关禁用 · 整行观感', () => {
  const s = code('src/app/admin/games/GamesClient.tsx');
  // 标记:三档里 ok 不画,另外两档各有自己的文案
  assert.match(s, /VENDOR_CURRENCY_UNSUPPORTED_TAG/, '不支持要有标签');
  assert.match(s, /VENDOR_CURRENCY_UNKNOWN_TAG/, '未同步那一档也要画出来 —— 静默当成正常 = 闸不存在');
  // 开关:禁用条件里真的有它
  assert.match(s, /disabled=\{!r\.allowed \|\| providerOff \|\| currencyOff \|\| saving === r\.code\}/,
    '开关的禁用条件里必须有 currencyOff');
  // 禁用的 Switch 不触发 hover,Tooltip 必须套一层 —— 少这层就是「灰着且没有原因」
  assert.match(s, /const wrap = \(title: string\)[\s\S]{0,160}?<span style=\{\{ display: 'inline-block' \}\}>\{sw\}<\/span>/,
    '禁用态要能显示原因');
  // 整行:两个方向相反且都在
  assert.match(s, /token\.colorWarningBg/, '存量已上架的要标黄');
  assert.match(s, /opacity: 0\.55/, '未上架且不支持的要灰显');
});

test('接线 ④b:「正常」那一格判的是状态值,不是「组件返回了什么」', () => {
  // 2026-09-05 实机抓到:第一版把 `<VendorCurrencyTag/>` 赋给变量再判 `!cur` ——
  // **React 元素恒为真**,哪怕组件内部 return null。于是「正常」分支一次都走不到,
  // 所有正常行的「游戏状态」格变成空白。typecheck 绿、单测全绿(没有一条渲染这一格)。
  // 这条钉的是**判据的形状**:那个 if 里必须出现 `cs === 'ok'` 这样的值比较。
  const s = code('src/app/admin/games/GamesClient.tsx');
  const region = regionFrom(s, "title: '游戏状态',", "title: '上架(对用户展示)'", '租户游戏状态列');
  assert.match(region, /const cs = vendorCurrencyState\(/, '要先把档位算成一个值');
  assert.match(region, /if \(st\.key === 'ok' &&[\s\S]{0,120}?cs === 'ok'\)/,
    '「正常」的条件里必须是 `cs === \'ok\'` 的值比较');
  assert.doesNotMatch(region, /&& !cur\)/, '不许再拿 JSX 元素的真假当判据 —— 它恒为真');
});

test('接线 ⑤:目录同步真的拉厂牌清单,且失败不打断主任务', () => {
  const s = code('src/integrations/elitehubz/catalog.ts');
  assert.match(s, /ehVendorRows\(await ehFetchAllProviders\(\)\)/, '要真去拉');
  assert.match(s, /saveProviderVendors\(ELITEHUBZ_PROVIDER,/, '拉到要落库 —— 没有消费方的新表是假配置面');
  assert.match(s, /\} catch \{[\s\S]{0,300}?res\.vendorsFetchFailed = 1;/,
    '拉不到只降级成一个数,绝不冒泡打断目录同步');
});

test('接线 ⑥:fail-open 在服务状况页看得见(否则它退化成「没有闸」)', () => {
  const s = code('src/lib/cronDegraded.ts');
  const i = s.indexOf("'elitehubz-catalog-sync'");
  assert.ok(i > 0, '任务键还在');
  const region = s.slice(i, s.indexOf('},', s.indexOf('return null;', i)));
  assert.match(region, /vendorsFetchFailed/, '拉不到清单要标黄');
  assert.doesNotMatch(region, /vendorsUnsupported/,
    '不许按「有几家不支持」标黄 —— 14 家里 13 家不含 USD 是对方常态,那一行会永远黄着');
});
