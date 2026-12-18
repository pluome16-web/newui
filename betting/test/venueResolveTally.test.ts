import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Tenant } from '@prisma/client';
import { resolveVenueKey, venueResolveTally, venueTallySummary } from '../src/lib/venueResolveTally';
import { reverseVenueNote } from '../src/lib/lotteryDrawActions';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { settleStipend, type StipendDeps } from '../src/lib/vipRewards';
import { failureNoter } from '../src/lib/sweepFailures';
import { regionFrom, fnBody } from './sliceAt';

// ─────────────────────────────────────────────────────────────────────────────
// 场馆解析失败要被数出来(战役「六合彩修复」T04,2026-09-13)。
//
// 两处(六合彩结算 / 周期经验重放)查库失败时按 100% 系数计入打码与经验 ——
// **方向对,不改**。缺的是失败了多少次没有任何地方数:场馆系数不是 100% 时那几笔被多算或少算,
// 页面上与「一切正常」同形。
// ⚠️ 原第三处「整期冲正」的接线用例已随该功能下线(2026-09-22)删除,纯函数 `reverseVenueNote`
// 仍保留并单测(② 那一条)。
//
// 这一组分三层,少一层都会假绿:
// ① 三态 + 计数:喂**会抛错**的解析函数真跑(不 grep 源码,纪律 ②ˣ);
// ② 判据:喂真实形状的 summary,两个方向(该黄的黄 · 正常的不许黄);
// ③ 接线:各落点**各一条**(纪律 ②⁷)—— 计数器没传下去的话 ① ② 全绿而计数恒为 0。
// ─────────────────────────────────────────────────────────────────────────────

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const codeOnly = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const LOTTERY = codeOnly(read('src/lib/lottery.ts'));
const VIP = codeOnly(read('src/lib/vipRewards.ts'));

// ── ① 三态 + 计数 ──────────────────────────────────────────────────────────

test('① 解析抛错 → 落 undefined(按 100% 计)、计数 +1、留首例;不会把异常抛出去', async () => {
  const t = venueResolveTally();
  const boom = async (): Promise<{ key: string } | null> => { throw new Error('venue db down'); };
  assert.equal(await resolveVenueKey(boom, t), undefined,
    '查库失败没落 undefined —— 落 null 的话这笔按「未归属」算(打码 0%、经验不涨),一次抖动就少算玩家的钱');
  assert.equal(t.errors, 1, '解析抛错了,计数却没加 —— 失败了多少次又回到「没有任何地方数」');
  assert.equal(t.firstError, 'venue db down', '首例错误没留下,运维看到计数也无从下手');
  await resolveVenueKey(async () => { throw new Error('second'); }, t);
  assert.equal(t.errors, 2, '第二次失败没累加');
  assert.equal(t.firstError, 'venue db down', '首例被后来的错误覆盖了 —— 首例就该是第一个');
});

test('① 解析不抛 → 命中给 key、归不到给 null,计数保持 0(正常的不许计)', async () => {
  const t = venueResolveTally();
  assert.equal(await resolveVenueKey(async () => ({ key: 'inhouse-lottery' }), t), 'inhouse-lottery');
  assert.equal(await resolveVenueKey(async () => null, t), null, '「已解析、归不到」必须是 null,与查库失败分开');
  assert.equal(t.errors, 0, '没有失败却计了数 —— 这一行会永远黄着');
  assert.deepEqual(venueTallySummary(t), { venueResolveErrors: 0, venueFirstError: null });
});

// ── ② 判据:两个方向 ────────────────────────────────────────────────────────

const okTick = {
  closed: 1, opened: 1, resumed: 0, laneErrors: 0, settleErrors: 0, staleClosed: 0, staleEntered: 0,
  staleSettling: 0, venueResolveErrors: 0, venueFirstError: null, firstError: null,
};

test('② lottery-tick:结算时场馆解析失败 → 要黄,说清按 100% 计入、会多算少算,并带首例', () => {
  const msg = DEGRADED_OF['lottery-tick']({ ...okTick, venueResolveErrors: 3, venueFirstError: 'venue db down' });
  assert.ok(msg, '结算时 3 次场馆解析失败,判据却返回 null —— 页面继续绿');
  assert.match(msg, /3 次场馆归属查询失败/, '没说清失败了几次');
  assert.match(msg, /100%/, '没说清失败时按什么算');
  assert.match(msg, /多算或少算/, '没说清对玩家的后果');
  assert.match(msg, /venue db down/, '首例没透出');
  assert.doesNotMatch(msg, /\*\*|`/, '文案里有 markdown —— 服务状况页会原样显示星号');
});

test('② lottery-tick:场馆解析零失败 → 不许黄', () => {
  assert.equal(DEGRADED_OF['lottery-tick']({ ...okTick }), null, '正常的一轮被判成降级 —— 这一行会永远黄着');
});

const okStipend = { tenants: 2, granted: 5, tenantErrors: 0, firstError: null, itemErrors: 0, firstItemError: null, venueResolveErrors: 0, venueFirstError: null };
for (const [key, what] of [['vip-weekly', '周礼金'], ['vip-monthly', '月礼金']] as const) {
  test(`② ${key}:周期经验重放时场馆解析失败 → 要黄,说清门槛可能判错`, () => {
    const msg = DEGRADED_OF[key]({ ...okStipend, venueResolveErrors: 2, venueFirstError: 'venue db down' });
    assert.ok(msg, `${key}:经验重放时 2 次场馆解析失败,判据却返回 null —— 礼金门槛可能判错而页面全绿`);
    assert.match(msg, /2 次场馆归属查询失败/);
    assert.match(msg, new RegExp(`${what}门槛可能判错`), '没说清后果落在哪一档礼金上');
    assert.match(msg, /venue db down/, '首例没透出');
  });
  test(`② ${key}:零失败 → 不许黄`, () => {
    assert.equal(DEGRADED_OF[key]({ ...okStipend }), null, `${key}:正常的一轮被判成降级`);
  });
}

test('② 生日礼 / 升级礼金补发:不读周期经验,**不许**因为这两个字段变黄', () => {
  // 它们与周/月共用 stipendDegraded;场馆那一句只挂在周/月上。挂错了的形态是
  // 形状契约红(summary 里没有这两个键),或者这两行被别人的字段点亮。
  const withVenue = { ...okStipend, venueResolveErrors: 9, venueFirstError: 'x' };
  assert.equal(DEGRADED_OF['vip-birthday'](withVenue), null);
  assert.equal(DEGRADED_OF['vip-levelup-backfill'](withVenue), null);
});

test('② 整期冲正的提示:失败 → 有一句;零失败 → null(每次都说的话真有事那次没人看)', () => {
  const note = reverseVenueNote(2);
  assert.ok(note);
  assert.match(note, /2 个玩法的场馆归属没查到/);
  assert.match(note, /100%/);
  assert.doesNotMatch(note, /\*\*|`/);
  assert.equal(reverseVenueNote(0), null);
});

// ── ③ 接线:三个落点各一条 ────────────────────────────────────────────────

test('③ 结算落点:settleDraw 用 resolveVenueKey 并传入调用方的计数器;tick 把整轮计数器传进去并摊进 summary', () => {
  const settle = fnBody(LOTTERY, 'settleDraw', 'T04 · settleDraw');
  assert.match(settle, /const venueKey = await resolveVenueKey\(\(\) => venueOfGame\(tenantId, code, 'inhouse'\), venueTally\);/,
    '结算没走 resolveVenueKey,或没把计数器传进去 —— 失败照样按 100% 算,但永远数不到');
  assert.doesNotMatch(settle, /catch \{ venueKey = undefined; \}/, '结算里又出现了不计数的字面 catch');
  const tick = fnBody(LOTTERY, 'runLotteryTick', 'T04 · runLotteryTick');
  // ⚠️ 勘误(2026-09-18 T05):原正则要求 `venueTally` 后面紧跟 `)`。T05 给 settleDraw 加了第四个参数
  // (本轮最多结几批 + 按租户缓存的本轮固定开销),守卫当场红在一段正确的代码上 —— 它要守的是
  // 「tick 把整轮计数器传进去」,不是「只传三个参数」。放宽到 `venueTally` 后面是 `,` 或 `)`。
  assert.match(tick, /settleDraw\(d\.tenantId, d\.id, venueTally[,)]/,
    'tick 调 settleDraw 时没传整轮计数器 —— settleDraw 用的是自己的默认计数器,summary 里恒为 0');
  const ret = tick.slice(tick.lastIndexOf('return {'));
  assert.match(ret, /\.\.\.venueTallySummary\(venueTally\)/, 'tick 的计数没摊进 summary —— 判据按名字读,读到的恒为 0');
});

// ⚠️ 原「③ 冲正落点」两条(`reverseSettledDraw` 的计数接线 · 冲正审计记失败次数)已随
// 「六合彩冲正」功能整体下线(2026-09-22)一并删除。`reverseVenueNote` 本身(上面 ② 的纯函数用例)
// 仍保留 —— 理由同 `lotteryDrawActions.ts` 里 `reversePlayerNotice` 头部的说明。

test('③ 周期经验落点:periodXpByUser 用 resolveVenueKey 并传入计数器', () => {
  const region = regionFrom(VIP, 'export async function periodXpByUser', '\n}\n', 'T04 · periodXpByUser');
  assert.match(region, /venueTally: VenueResolveTally = venueResolveTally\(\)/, '签名里没有计数器参数');
  assert.match(region, /const venueKey = await resolveVenueKey\(\(\) => venueOfGame\(tenantId, gameCode, kind\), venueTally\);/,
    '周期经验没走 resolveVenueKey,或没把计数器传进去');
});

test('③ 周期经验落点:settleStipend 把计数器交给 periodXpByUser(假件真跑)', async () => {
  const T = (config: unknown): Tenant => ({ id: 'T', config } as unknown as Tenant);
  const tier = {
    name: 'V0', xpThresholdCents: 0, levelUpCents: 0, weeklyCents: 1000, monthlyCents: 0, birthdayCents: 0,
    weeklyXpThresholdCents: 100, weeklyDepositCents: 0, monthlyXpThresholdCents: 0, monthlyDepositCents: 0, dailyRebateCapCents: 0,
  };
  const mkDeps = (failXp: boolean): StipendDeps => ({
    readWatermark: async () => null,
    writeWatermark: async () => {},
    // 假件在「重放经验」时模拟一次场馆查库失败 —— 与真实实现通过同一个参数上报。
    periodXpByUser: async (_t, _s, _e, tally) => {
      // 没收到计数器时**不崩**,让下面那条断言以「没交计数器」的原话红(证伪时红的理由要点得出被拆的那一项)。
      if (failXp && tally) await resolveVenueKey(async () => { throw new Error('venue db down'); }, tally);
      return new Map([['u1', 100_000n]]);
    },
    periodDepositByUser: async () => new Map(),
    listUsers: async (_t, _min, cursor) => (cursor ? [] : [{ id: 'u1', vipLevel: 0 }]),
    grant: async () => true,
  });
  const MON = new Date('2026-07-13T06:00:00Z'); // 周一,租户 tz 默认 0
  const tenant = T({ vip: { enabled: true, tiers: [tier] } });

  const bad = venueResolveTally();
  await settleStipend(tenant, 'weekly', MON, failureNoter(), mkDeps(true), bad);
  assert.equal(bad.errors, 1, 'settleStipend 没把整轮计数器交给 periodXpByUser —— 经验重放的场馆失败永远数不到');
  assert.match(String(DEGRADED_OF['vip-weekly']({ ...okStipend, ...venueTallySummary(bad) })), /场馆归属查询失败/,
    '计数器的真产出喂进判据,判据没开口 —— 两边字段名对不上');

  const good = venueResolveTally();
  await settleStipend(tenant, 'weekly', MON, failureNoter(), mkDeps(false), good);
  assert.equal(good.errors, 0);
  assert.equal(DEGRADED_OF['vip-weekly']({ ...okStipend, ...venueTallySummary(good) }), null, '零失败的真产出被判成降级');
});

for (const [fn, kind] of [['settleWeeklyStipendAll', 'weekly'], ['settleMonthlyStipendAll', 'monthly']] as const) {
  test(`③ 周期经验落点:${fn} 整轮共用一个计数器、传进 settleStipend、摊进 summary`, () => {
    const body = regionFrom(VIP, `export async function ${fn}(`, '\n}\n', `T04 · ${fn}`);
    assert.match(body, /const venue = venueResolveTally\(\);/, `${fn} 没建整轮计数器`);
    assert.match(body, new RegExp(`settleStipend\\(t, '${kind}', now, fail, REAL_STIPEND_DEPS, venue\\)`),
      `${fn} 没把计数器传给 settleStipend —— 用的是默认计数器,summary 里恒为 0`);
    assert.match(body, /\.\.\.venueTallySummary\(venue\)/, `${fn} 的计数没摊进 summary`);
  });
}
