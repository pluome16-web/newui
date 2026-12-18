import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  resolveProviderTxDate, unanchoredScanWindow, creditCountsForDay,
  UNANCHORED_MAX_TX_DATE_SKEW_MS, UNANCHORED_DAY_META_KEY,
} from '../src/lib/unanchoredCreditDay';
import { evaluateUnanchoredCredit } from '../src/lib/unanchoredCreditSpec';
import { effectiveProviderLimits } from '../src/lib/providerLimitsSpec';
import { UNSUPPORTED_SINKS } from '../src/lib/providerUnsupportedSpec';

// 无锚入账阈值闸(T07,PRD `2026-09-05-elitehubz-production-readiness.md` §3.2)。
//
// 分两半:
//  · **行为断言**(归日、扫描窗、三态阈值)—— 喂真实形状的数据跑,不 grep 源码;
//  · **接线守卫** —— 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
// 走 HTTP 的真链路在 `scripts/e2e-elitehubz.ts` 场景 ⑯–⑳。

const WALLET = 'src/integrations/elitehubz/wallet.ts';
const ROUTE = 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts';
const read = (f: string) => readFileSync(f, 'utf8');
/** 剥注释:全文 grep 的守卫必须先剥,否则「注释里解释了为什么这么做」会让断言恒真。 */
const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const REGION_START = '// 无锚入账 · 区段开始';
const REGION_END = '// 无锚入账 · 区段结束';

/**
 * 无锚入账**本体**那一个函数的函数体(已剥注释)。
 *
 * 不能用 `fnBody`:它只认 `export async function`,而这个本体是**故意不导出**的
 * (两个动词是入口,本体是它们的私有实现)。所以按两个锚点切原文 ——
 * 终点用区段结束标记,切不到直接断言失败,绝不返回空串(纪律 ②ᵃ)。
 */
function unanchoredCallBody(): string {
  const body = strip(regionFrom(read(WALLET), 'async function ehUnanchoredCall', REGION_END, '无锚入账本体'));
  assert.ok(body.length > 1500, `本体只切出 ${body.length} 字 —— 锚点变了,下面的负向断言会恒真`);
  return body;
}

/** 无锚入账那一段的源码(已剥注释)。锚点丢了直接断言失败,不返回空串(纪律 ②ᵃ)。 */
function unanchoredRegion(): { region: string; outside: string; whole: string } {
  const raw = read(WALLET);
  const region = strip(regionFrom(raw, REGION_START, REGION_END, '无锚入账区段'));
  const whole = strip(raw);
  const i = raw.indexOf(REGION_START);
  const j = raw.indexOf(REGION_END);
  const outside = strip(raw.slice(0, i) + raw.slice(j));
  assert.ok(region.length > 2000, `无锚入账区段只切出 ${region.length} 字 —— 锚点或形态变了,守卫会空转`);
  // 与锚点无关的第二条结构事实(纪律「守卫与被验对象同源」):切出来的必须真的含两个动词。
  assert.ok(region.includes('export async function ehWallet'), '区段里切不到 ehWallet');
  assert.ok(region.includes('export async function ehPromoWin'), '区段里切不到 ehPromoWin');
  assert.ok(outside.includes('export async function ehDeduct'), '区段之外切不出下注函数 —— 两个锚点被切反了');
  return { region, outside, whole };
}

// ══ 一、归日:与拉单 / 勾对同一把尺子(GMT+0),日界两侧各归各天 ══════════════

test('归日:对方 TransactionDate 落在 GMT+0 日界两侧时,各归各的那一天', () => {
  // 同一个「北京时间早上八点前后」,GMT+0 看是两天。这一条正是「自己算日界」会错的地方。
  const now = Date.parse('2026-09-06T12:00:00.000Z');
  assert.equal(resolveProviderTxDate('2026-09-05T23:50:00.000Z', now).day, '2026-09-05');
  assert.equal(resolveProviderTxDate('2026-09-06T00:10:00.000Z', now).day, '2026-09-06');
  // 边界本身:00:00:00.000Z 属于新的一天,23:59:59.999Z 属于旧的一天。
  assert.equal(resolveProviderTxDate('2026-09-06T00:00:00.000Z', now).day, '2026-09-06');
  assert.equal(resolveProviderTxDate('2026-09-05T23:59:59.999Z', now).day, '2026-09-05');
});

test('归日:认不出来的时刻回落我方此刻,并**说得出为什么**(静默回落会把累计挪到错的一天)', () => {
  const now = Date.parse('2026-09-06T12:00:00.000Z');
  for (const bad of ['', '  ', 'not-a-date', undefined, null, 42]) {
    const r = resolveProviderTxDate(bad, now);
    assert.equal(r.fallback, 'unparseable', `${JSON.stringify(bad)} 应判为无法解析`);
    assert.equal(r.day, '2026-09-06', '回落到我方此刻那一天');
  }
  // 差得离谱的日期同样回落 —— 扫描窗的宽度就是按这个上界推出来的,超出它的日期
  // 会让「那一天已经入了多少」永远查不全。
  const far = new Date(now + UNANCHORED_MAX_TX_DATE_SKEW_MS + 1000).toISOString();
  assert.equal(resolveProviderTxDate(far, now).fallback, 'out_of_range');
  assert.equal(resolveProviderTxDate(far, now).day, '2026-09-06');
  // 刚好在容忍范围内的**不许**回落(否则这条闸会把一切都归到今天,等于没有归日)
  const near = new Date(now + UNANCHORED_MAX_TX_DATE_SKEW_MS - 1000).toISOString();
  assert.equal(resolveProviderTxDate(near, now).fallback, null);
});

test('扫描窗:归日为 D 的行,落库时刻不论偏到哪一端都落在窗内(窄一格就会漏,且零信号)', () => {
  const day = '2026-09-06';
  const win = unanchoredScanWindow(day);
  const dayStart = Date.parse('2026-09-06T00:00:00.000Z');
  const dayEnd = dayStart + 86_400_000;
  // 最极端的两行:归日在这一天的第一毫秒 / 最后一毫秒,而落库时刻各偏了整整一个容忍上限。
  const earliest = dayStart - UNANCHORED_MAX_TX_DATE_SKEW_MS;
  const latest = dayEnd - 1 + UNANCHORED_MAX_TX_DATE_SKEW_MS;
  assert.ok(win.from.getTime() <= earliest, '窗口左端不够宽 —— 提前落库的那些行会被漏掉');
  assert.ok(win.to.getTime() > latest, '窗口右端不够宽 —— 延后落库的那些行会被漏掉');
});

test('日归属:读不出日键的行**保守计入**(读不出就跳过的话,这道闸会静默变成永不触发)', () => {
  assert.equal(creditCountsForDay('2026-09-06', '2026-09-06'), true);
  assert.equal(creditCountsForDay('2026-09-05', '2026-09-06'), false, '别的日子的行不许算进来');
  for (const missing of [undefined, null, '', 123, {}]) {
    assert.equal(creditCountsForDay(missing, '2026-09-06'), true, `${JSON.stringify(missing)} 应保守计入`);
  }
});

// ══ 二、阈值:租户覆盖 ?? 平台默认,喂进判定层跑出真结论 ═══════════════════════

test('租户覆盖生效:同一笔金额,租户配得更严 → 超阈;租户留空 → 用平台默认', () => {
  const platformConfig = { unanchoredMaxPerTx: '500', unanchoredMaxPerDay: '2000' };
  const amountCents = 30_000n; // $300

  const loose = effectiveProviderLimits({ platformConfig, tenantOverride: {} });
  assert.equal(loose.unanchoredMaxPerTxCents, 50_000n, '租户留空 → 平台默认 $500');
  assert.equal(
    evaluateUnanchoredCredit({ amountCents, todayCreditedCents: 0n, maxPerTxCents: loose.unanchoredMaxPerTxCents, maxPerDayCents: loose.unanchoredMaxPerDayCents }).shouldHold,
    false, '$300 在平台默认 $500 之内,不该冻',
  );

  const strict = effectiveProviderLimits({ platformConfig, tenantOverride: { unanchoredMaxPerTxCents: 20_000 } });
  assert.equal(strict.unanchoredMaxPerTxCents, 20_000n, '租户填了就以租户为准');
  assert.equal(
    evaluateUnanchoredCredit({ amountCents, todayCreditedCents: 0n, maxPerTxCents: strict.unanchoredMaxPerTxCents, maxPerDayCents: strict.unanchoredMaxPerDayCents }).overPerTx,
    true, '同一笔 $300 在租户的 $200 上限下必须超阈',
  );
});

test('日累计含本笔:压线那一笔要算进去(不含的话上限实际被抬高了一整笔)', () => {
  const v = evaluateUnanchoredCredit({
    amountCents: 50_000n, todayCreditedCents: 160_000n, maxPerTxCents: 50_000n, maxPerDayCents: 200_000n,
  });
  assert.equal(v.overPerTx, false, '$500 恰好等于单笔上限,不算超');
  assert.equal(v.overPerDay, true, '$1600 + $500 = $2100 > $2000,超日累计');
  assert.equal(v.shouldHold, true);
});

// ══ 三、接线守卫 ═══════════════════════════════════════════════════════════════

test('① 无锚入账区段里一次 `allowNegative` 都不许有(入账不需要,扣款正要靠防穿透回 301)', () => {
  const { region } = unanchoredRegion();
  assert.ok(!region.includes('allowNegative'),
    '无锚入账区段出现了 allowNegative —— 扣款一旦放开防穿透,对方可以把玩家余额扣成任意负数,'
    + '而 301「余额不足」这一档从此永远不会触发');
});

test('② 阈值判定只调纯层,钱包里不许出现第二套比较', () => {
  const { region, whole } = unanchoredRegion();
  assert.equal((whole.match(/evaluateUnanchoredCredit\(/g) ?? []).length, 1,
    '`evaluateUnanchoredCredit(` 在钱包里出现的次数不是 1 —— 判定的调用点要集中在一处');
  assert.equal((region.match(/evaluateUnanchoredCredit\(/g) ?? []).length, 1,
    '判定的调用点跑到无锚入账区段之外去了');
  // 反向:钱包里不许再出现「拿金额跟上限比一比」的那套词,那正是第二套判定的样子。
  for (const banned of ['> prep.limits', '>= prep.limits', 'maxPerTxCents >', 'maxPerDayCents >', 'amountCents > limits']) {
    assert.ok(!whole.includes(banned),
      `钱包里出现了 \`${banned}\` —— 「超没超阈」只许有一份,在 src/lib/unanchoredCreditSpec.ts`);
  }
});

test('③ 阈值取值只经 `providerLimitsFor`(租户覆盖 ?? 平台默认),不许在钱包里直接读配置', () => {
  const { whole } = unanchoredRegion();
  assert.ok(whole.includes('providerLimitsFor('), '钱包没调统一取值入口');
  for (const banned of ['providerConfigValue(', 'providerLimits[', '.providerLimits', 'effectiveProviderLimits(']) {
    assert.ok(!whole.includes(banned),
      `钱包里出现了 \`${banned}\` —— 取值只有一处(providerLimitsFor),各自拼一遍的形态是`
      + '「后台改了一个数,三个读方只有两个跟着变」');
  }
});

test('④ 日界只经归日层,钱包里不许自己切日期串', () => {
  const { whole } = unanchoredRegion();
  assert.ok(whole.includes('resolveProviderTxDate('), '钱包没调归日层');
  for (const banned of ['toISOString().slice(0, 10)', 'toISOString().slice(0,10)', 'getUTCDate(', 'setUTCHours(']) {
    assert.ok(!whole.includes(banned),
      `钱包里出现了 \`${banned}\` —— 日界只有一把尺子(ehDateKeyUtc),自己算差 8 小时的表现是`
      + '金额侧完全正常、只有归属错,一句报错都没有');
  }
});

test('⑤ 保护态只经 `enterUnanchoredHold` 写,且**每个调用点都在事务里**(传 tx,不是 prisma)', () => {
  const { whole } = unanchoredRegion();
  const calls = [...whole.matchAll(/enterUnanchoredHold\(\s*([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 2,
    `只找到 ${calls.length} 个 enterUnanchoredHold 调用点 —— 两条入账路径(/wallet·/promowin 与 Adjust 正数)各要一个`);
  for (const [i, first] of calls.entries()) {
    assert.equal(first, 'tx',
      `第 ${i + 1} 个 enterUnanchoredHold 收的是 \`${first}\` 而不是事务客户端 —— `
      + '入账与冻结不在同一事务里,「钱进来了但没冻住」就成了一种可达状态');
  }
  // 反向:不许绕过它自己写库。**钉的是写动作不是字段名** —— 字段名在类型声明里也会出现,
  // 那样写的话守卫会红在一处完全正确的接口声明上(红在正确的代码上比不扫更糟)。
  for (const banned of ['user.update(', 'fundsHoldAt:', 'fundsHoldBy:']) {
    assert.ok(!whole.includes(banned),
      `钱包里出现了 \`${banned}\` —— 保护态那三列只许经 enterUnanchoredHold 写,`
      + '绕过它的形态是「后台显示已解除,而提现还在被拒」');
  }
});

test('⑥ 新字面值 `CREDIT` 只定义一处,钱包里不许再出现裸的 `\'CREDIT\'`', () => {
  const { whole } = unanchoredRegion();
  const defs = (whole.match(/const EH_UNANCHORED_ROW_TYPE = 'CREDIT';/g) ?? []).length;
  assert.equal(defs, 1, '`EH_UNANCHORED_ROW_TYPE` 的定义不是恰好一处');
  assert.equal((whole.match(/'CREDIT'/g) ?? []).length, 1,
    '钱包里出现了第二个裸 `\'CREDIT\'` —— 新字面值散开之后,「哪些消费方要认它」就再也数不清了');
});

test('⑦ 扣款侧余额不足回 301,不回 -1 / 500', () => {
  const body = unanchoredCallBody();
  assert.ok(body.includes('InsufficientFundsError'), '扣款路径没接防穿透异常');
  assert.match(body, /EhCode\.INSUFFICIENT/,
    '余额不足没有映射到 301 —— 回 -1 的话对方只知道「我方出错了」会一直重试,'
    + '而真原因(玩家没钱)对谁都不可见,还把一次业务拒绝灌进服务器错误率');
});

test('⑧ 撞唯一约束**先查归属**,绝不无条件当成功', () => {
  const body = unanchoredCallBody();
  const i = body.indexOf("e.code === 'P2002'");
  assert.ok(i >= 0, 'P2002 分支没了 —— 守卫已失去目标');
  const after = body.slice(i);
  assert.ok(after.indexOf('findOwnProviderTx(') >= 0 && after.indexOf('findOwnProviderTx(') < after.indexOf('replayDuplicate('),
    'P2002 之后没有先查归属就回放 —— 他人的交易号被当成功 = 告诉对方「已入账」,而我方一分没进');
  assert.ok(after.includes('txRef_conflict'), '他人交易号撞号必须拒,并且说得出原因');
});

test('⑨ 路由:两个动词都已接上,且不在拒收名单里', () => {
  const route = strip(read(ROUTE));
  const m = /const REJECTED_ACTIONS = new Set<string>\(\[([^\]]*)\]\)/.exec(route);
  assert.ok(m, '路由里找不到 REJECTED_ACTIONS —— 守卫已失去目标');
  const verbs = [...m![1].matchAll(/'([a-z]+)'/g)].map((x) => x[1]);
  // 逐个一条,不合并 —— 合并成「两个都不在」的话,漏掉其中一个照样绿(纪律 ②⁷)。
  assert.ok(!verbs.includes('wallet'), '`wallet` 又回到拒收名单 —— 对方的 Credit / Debit 会被整条拒收');
  assert.ok(!verbs.includes('promowin'), '`promowin` 又回到拒收名单 —— 对方的促销派奖会被整条拒收');
  assert.ok(route.includes("case 'wallet':"), '路由没有 wallet 分支 —— 会落进 default 回 906');
  assert.ok(route.includes("case 'promowin':"), '路由没有 promowin 分支 —— 会落进 default 回 906');
  assert.ok(route.includes('ehWallet(body)') && route.includes('ehPromoWin(body)'), '两个分支没有真的调领域层');
  // 对外说明要跟着改:名单里删了两个而 shape 还写着「仍然拒」的话,运营照它排查方向从第一步就错。
  const shape = UNSUPPORTED_SINKS.elitehubz.shape;
  for (const done of ['promowin,', 'wallet,']) {
    assert.ok(!shape.includes(done), `shape 说明里还把 ${done} 写成未实现动词`);
  }
  // 2026-09-06(T10)追加:`refreshtoken` 也实现了,说明里同样不许再把它写成「仍不做的 action」。
  assert.ok(!/仍不做的 action/.test(shape),
    'shape 还写着「仍不做的 action」—— 五个动词已全部实现,这一家现在只剩「未知 action」会落 default');
});

test('⑩ 未超阈的留痕**不进未处置清单**(同一行写着「已核实无需处理」却挂在待办里,已栽过一次)', () => {
  const src = strip(read('src/lib/unanchoredCredit.ts'));
  const body = regionFrom(src, 'prisma.riskFlag.create', 'catch', '风控标记落库');
  assert.match(body, /severity:\s*held\s*\?\s*'HIGH'\s*:\s*'LOW'/,
    '风控标记的等级不是按「超没超阈」分档');
  assert.match(body, /status:\s*held\s*\?\s*'OPEN'\s*:\s*'RESOLVED'/,
    '未超阈那一档没有建成已处置 —— 它会挂进风控页的未处置清单,'
    + '而运营永远清不完(留痕是给事后汇总用的,不是待办)');
});

test('⑪ 归日键的键名写侧读侧同一处(拼错的表现是「日累计恒为 0」,闸静默失效)', () => {
  const wallet = strip(read(WALLET));
  const io = strip(read('src/lib/unanchoredCredit.ts'));
  assert.ok(wallet.includes('UNANCHORED_DAY_META_KEY'), '写侧没用共享常量,而是自己写了个字符串');
  assert.ok(io.includes('UNANCHORED_DAY_META_KEY'), '读侧没用共享常量');
  assert.equal(UNANCHORED_DAY_META_KEY, 'unanchoredDay');
});
