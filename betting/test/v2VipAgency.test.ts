import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ReferralView } from '../src/app/(member)/referral/referralView';
import { commissionLanded } from '../src/components/v2/pages/agency/AgencyPage';
import { vipBenefitRows } from '../src/lib/playerRewardsSpec';
import { neverRebated, rebateClaimedText, rebateClaimHint } from '../src/lib/rebateClaimView';
import {
  REFERRAL_ADJUSTING_TEXT, REFERRAL_OFF_TEXT, REFERRAL_OFF_TITLE, REFERRAL_OWED_TEXT, REFERRAL_PAUSED_TEXT, referralLevelCount, referralLinkOf,
} from '../src/lib/referralPageView';
import { tierPerkNotes, tierRewardTotal } from '../src/lib/vipTierView';
import { v2RebateClaim, v2RebateOverview, v2ReferralClaim, v2ReferralList, v2VipView } from '../src/lib/v2/api';

// /v2 VIP 特权与代理(v2-features T05)。逐数、逐条与旧站相等,以及领取的真库验证在 verify/T05。

const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const VIP = 'src/components/v2/pages/vip/VipPage.tsx';
const AGENCY = 'src/components/v2/pages/agency/AgencyPage.tsx';
const OLD_VIP = 'src/app/(promo)/vip/VipCenter.tsx';
const OLD_REBATE = 'src/app/(promo)/rebate/RebateCenter.tsx';
const OLD_REF = 'src/app/(member)/referral/ReferralClient.tsx';
const OLD_REF_M = 'src/app/(member)/referral/ReferralMobile.tsx';

const tier = {
  level: 2, name: '黄金', xpThresholdCents: '500000', levelUpCents: '800', weeklyCents: '200', monthlyCents: '700', birthdayCents: '900', dailyRebateCapCents: '10000',
  weeklyXpThresholdCents: '20000', monthlyXpThresholdCents: '80000', weeklyDepositCents: '0', monthlyDepositCents: '0',
};
const stipend = (weeklyEnabled: boolean, monthlyEnabled: boolean) => ({ stipend: { weeklyEnabled, monthlyEnabled, birthdayMinSetDays: 30 } });

test('等级总奖金:本站关掉的那几档不算进去', () => {
  assert.equal(tierRewardTotal(tier, stipend(true, true)), 2600n);
  assert.equal(tierRewardTotal(tier, stipend(false, true)), 2400n);
  assert.equal(tierRewardTotal(tier, stipend(false, false)), 1700n);
});

test('权益说明:等级、提前天数是真值,关掉的那档说明是空的', () => {
  const on = tierPerkNotes(tier, stipend(true, true), vipBenefitRows({ weeklyEnabled: true, monthlyEnabled: true }));
  assert.match(on.levelUpCents, /VIP 2 /);
  assert.match(on.birthdayCents, /提前 30 天/);
  assert.match(on.weeklyCents, /满 200/);
  assert.equal(tierPerkNotes(tier, stipend(false, true), vipBenefitRows({ weeklyEnabled: false, monthlyEnabled: true })).weeklyCents, '');
});

test('返水领不了的说明:没有可领 / 没到门槛;门槛是 0 时不写「满 $0.00」', () => {
  assert.equal(rebateClaimHint({ claimableCents: '500', minClaimCents: '1000' }), '满 $10.00 可领取');
  assert.equal(rebateClaimHint({ claimableCents: '0', minClaimCents: '0' }), '暂无可领取返水');
  assert.equal(rebateClaimedText(2110n), '已领取 $21.10,已入可用余额');
  assert.ok(neverRebated({ totalCents: '0' }) && !neverRebated({ totalCents: '1' }));
});

test('推广链接指向旧站注册页;比例画几级看最多的那一行,封顶三级', () => {
  assert.equal(referralLinkOf('https://a.example', 'FGG7K2QA22'), 'https://a.example/register?ref=FGG7K2QA22');
  const r = (n: number) => ({ key: 'k', label: 'l', levels: Array(n).fill('1%'), perWan: Array(n).fill(1) });
  assert.deepEqual([referralLevelCount([], []), referralLevelCount([r(1)], [r(2)]), referralLevelCount([r(5)], [])], [1, 2, 3]);
});

test('口径两站共用一份:旧页与新页都从纯模块取', () => {
  for (const f of [OLD_VIP, VIP]) assert.match(code(f), /tierRewardTotal\(tier, view\)/, f);
  assert.doesNotMatch(code(OLD_VIP), /function tier(RewardTotal|PerkNotes)\(/, '旧页又自己写了一份');
  for (const f of [OLD_REBATE, VIP]) for (const name of ['rebateClaimHint', 'rebateClaimedText', 'neverRebated']) assert.match(code(f), new RegExp(`${name}\\b`), `${f} 没用 ${name}`);
  for (const f of [OLD_REF, OLD_REF_M, AGENCY]) for (const name of ['REFERRAL_LEVEL_WHO', 'referralLevelCount']) assert.match(code(f), new RegExp(`${name}\\b`), `${f} 没用 ${name}`);
  for (const f of [OLD_REF, AGENCY]) assert.match(code(f), /referralLinkOf\(window\.location\.origin, /, f);
});

test('没法搬走的几句(旧组件原文被别的守卫钉着):新页与旧页一字不差', () => {
  const flat = (s: string) => s.replace(/<\/?b[^>]*>/g, '').replace(/\{formatUsd\(data\.owedUsd\)\}/g, '').replace(/\s+/g, '');
  const old = flat(code(OLD_REF));
  for (const s of [REFERRAL_OFF_TITLE, REFERRAL_OFF_TEXT, REFERRAL_PAUSED_TEXT, REFERRAL_ADJUSTING_TEXT, REFERRAL_OWED_TEXT]) assert.ok(old.includes(flat(s)), `旧页没有这句:${s}`);
  const stopped = '返水已停止计提——之后的投注不再产生新的返水;上面这笔照常可领。';
  for (const f of [OLD_REBATE, VIP]) assert.ok(flat(code(f)).includes(stopped), `${f} 的停止计提说明不一样`);
});

const view = (total: string, pendingUsd: string, owedUsd = '0') => ({ earningsTotals: [{ currency: 'USD', total }], pendingUsd, owedUsd }) as ReferralView;
test('佣金到账了多少:按「累计 − 待领」的变化算,新结算进来的不算到账', () => {
  assert.equal(commissionLanded(view('30', '12'), view('30', '0')), 1200n);
  assert.equal(commissionLanded(view('30', '12'), view('30', '12')), 0n);
  assert.equal(commissionLanded(view('30', '12'), view('35', '5')), 1200n, '领完又结算进来 $5,到账仍是 $12');
  assert.equal(commissionLanded(view('30', '12'), view('35', '17')), 0n, '只是新结算了 $5');
  assert.equal(commissionLanded(view('30', '12'), view('35', '12')), 0n, '待领没变少就不说到账');
  assert.equal(commissionLanded(view('30', '12'), view('25', '7')), 0n, '旧佣金被冲正,两边同时少,不是到账');
});

test('接口:地址与方法;领取的答复里没有金额按没收到答复算', async () => {
  const original = globalThis.fetch;
  const sent: string[] = [];
  let data: unknown = {};
  globalThis.fetch = (async (url: string, init?: RequestInit) => { sent.push(`${init?.method} ${url}`); return new Response(JSON.stringify({ ok: true, data })); }) as typeof fetch;
  try {
    assert.equal((await v2RebateClaim()).ok, false);
    assert.equal((await v2ReferralClaim()).ok, false);
    assert.equal((await v2RebateOverview()).ok, false, '半空的数也当成功了 —— 页面会崩');
    data = { enabled: false };
    assert.equal((await v2VipView()).ok, true, '本站没开 VIP 时接口不给等级表,不是取数失败');
    data = { enabled: true };
    assert.equal((await v2VipView()).ok, false);
    data = { amountCents: '2110' };
    assert.deepEqual(await v2RebateClaim(), { ok: true, data });
    data = { claimed: [] };
    assert.deepEqual(await v2ReferralClaim(), { ok: true, data }, '另一台设备先领走时就是空列表');
    data = { items: [], nextCursor: null };
    await v2ReferralList('earnings', null);
    await v2ReferralList('invitees', 'a&b');
  } finally {
    globalThis.fetch = original;
  }
  assert.deepEqual(sent, [
    'POST /api/vip/rebate/claim', 'POST /api/account/referrals/claim', 'GET /api/vip/rebate/claim', 'GET /api/vip', 'GET /api/vip',
    'POST /api/vip/rebate/claim', 'POST /api/account/referrals/claim',
    'GET /api/account/referrals/list?kind=earnings', 'GET /api/account/referrals/list?kind=invitees&cursor=a%26b',
  ]);
});

test('两页的领取都走同一个流程,页面自己不发领取请求、不自己报失败', () => {
  for (const f of [VIP, AGENCY]) {
    const src = code(f);
    assert.match(src, /useV2Claim<\w+>\(\{ load: \w+, post: \w+, landed: \w+, paidText: \w+ \}\)/, f);
    assert.equal((src.match(/v2(Rebate|Referral)Claim\(\)/g) ?? []).length, 1, `${f} 有第二处发领取请求`);
    assert.doesNotMatch(src, /领取失败|wallet:changed/, f);
  }
  const hook = code('src/components/v2/pages/vip/useV2Claim.ts');
  assert.match(hook, /onPaid: \(\) => window\.dispatchEvent\(new Event\('wallet:changed'\)\)/);
});

test('返水那一块不看 VIP 开没开、也不看 VIP 取没取到:已经挣到的一直看得到、领得了', () => {
  const src = code(VIP);
  const at = src.indexOf('<h2 className="v2s-h2">返水</h2>');
  const card = src.slice(src.lastIndexOf('</V2Card>', at), src.indexOf('</V2Card>', at));
  assert.ok(at > 0 && card.includes('<Rebate '));
  assert.doesNotMatch(card, /\b(view|vip)\b/, '返水那一块跟着 VIP 一起收起了');
  assert.ok(at < src.indexOf('{view?.enabled ? ('), '返水被挪进了 VIP 开着才有的那一段');
});

test('下级名单只用接口给的那几样,不另要字段', () => {
  const src = code(AGENCY);
  const row = src.slice(src.indexOf('invitees.items.map((r) =>'), src.indexOf(': days.items.map('));
  assert.ok(row.length > 100);
  assert.deepEqual([...new Set([...row.matchAll(/\br\.(\w+)/g)].map((m) => m[1]))].sort(), ['effective', 'id', 'joinedAt', 'username', 'wageredUsd']);
});

test('「我的」页余额跟着外壳走(D-769)', () => {
  const src = code('src/components/v2/pages/me/MePage.tsx');
  assert.match(src, /const shellBalance = member\?\.balance;\s*useEffect\(\(\) => setBalance\(shellBalance \?\? V2_ME_PENDING\), \[shellBalance\]\);/, '外壳余额变了,余额卡还停在进页面那一刻的数');
});
