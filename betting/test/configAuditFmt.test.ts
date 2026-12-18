import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  MONEY_GATE_PATHS, SENSITIVE, diffTenantConfig, fmtValue, moneyGateOf, providerLimitPaths,
  type EffectiveContext,
} from '../src/lib/configAudit';
import { weakenedControls } from '../src/lib/controlWeakening';

// 战役「风控与审计整改」T45:「放松管控」登记表(`configAudit.ts`)的两处修补。
//  ① `fmtValue` 的脱敏只对「可能是密钥的值」生效:布尔与「未设」不脱敏(「提现要求支付密码」的 开 / 关 / 未设 不能记成 `*** → ***`),
//     字符串 / 对象 / 数组 / 数字的敏感键仍是 `***`(宁多脱不少脱);
//  ② `GateSpec.effFmt`:有效值(`eff` 的返回值)的展示格式,缺省 = `fmt`。人工入账单笔上限在配置里存美元、有效值是分,
//     不写 `effFmt` 就会有人拿有效值展示差 100 倍。
//
// 都喂真实数据形状跑(纪律 ②ˣ),不 grep 源码;只有「总览已改读 `effFmt`、绕开表已删」这一处接线读源码(②⁗)。
// 脱敏是安全面:对 `fmtValue` 的任何放宽,下面 ② 一组「真密钥仍脱敏」是它的反向守卫。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
}).join('\n');

const CTX: EffectiveContext = { platformMinDepositUsd: 3 };

// ── ① 布尔不脱敏 ──────────────────────────────────────────────────────────

test('① 「提现要求支付密码」的开 / 关在审计里写得出来,不是 *** → ***', () => {
  const path = 'withdrawal.requirePaymentPassword';
  assert.match(path.split('.').pop() ?? '', SENSITIVE, '前提:这条路径的末段确实命中敏感词(否则这条用例证明不了任何事)');

  const off = diffTenantConfig({ withdrawal: { requirePaymentPassword: true } }, { withdrawal: { requirePaymentPassword: false } });
  const offItem = off.find((c) => c.path === path);
  assert.ok(offItem, `${path} 的改动没进审计`);
  assert.equal(offItem.from, '开', `${path} 改前:${offItem.from}(布尔被当成密钥脱敏了)`);
  assert.equal(offItem.to, '关', `${path} 改后:${offItem.to}(布尔被当成密钥脱敏了)`);

  const on = diffTenantConfig({ withdrawal: { requirePaymentPassword: false } }, { withdrawal: { requirePaymentPassword: true } });
  const onItem = on.find((c) => c.path === path);
  assert.equal(onItem?.from, '关', `${path} 改前(关 → 开):${onItem?.from}`);
  assert.equal(onItem?.to, '开', `${path} 改后(关 → 开):${onItem?.to}`);

  assert.equal(fmtValue(true, 'bool', path), '开');
  assert.equal(fmtValue(false, 'bool', path), '关');
});

test('① 放松判定的摘要(from / to)同样写「开 → 关」', () => {
  const items = weakenedControls(
    { withdrawal: { requirePaymentPassword: true } }, { withdrawal: { requirePaymentPassword: false } }, CTX,
  );
  const it = items.find((x) => x.path === 'withdrawal.requirePaymentPassword');
  assert.ok(it, '关掉支付密码这道保护没被判成放松');
  assert.equal(it.from, '开', `摘要 from:${it.from}`);
  assert.equal(it.to, '关', `摘要 to:${it.to}`);
  assert.ok(it.why.includes('开 → 关'), `why 里读不出开 / 关:${it.why}`);
});

test('① 租户从没存过这条规则(未设 = 默认开)时,「未设 → 关」也读得出来,不是 *** → 关', () => {
  // 实机(T45)撞到:新租户第一次关掉支付密码,改前是「键不存在」,老写法把它也脱敏成 ***。
  // 「没有值」不可能是密钥,所以写「未设」(与其它路径同一个词)。
  const path = 'withdrawal.requirePaymentPassword';
  const c = diffTenantConfig({}, { withdrawal: { requirePaymentPassword: false } });
  const it = c.find((x) => x.path === path);
  assert.equal(it?.from, '未设', `审计 from:${it?.from}`);
  assert.equal(it?.to, '关', `审计 to:${it?.to}`);
  const w = weakenedControls({}, { withdrawal: { requirePaymentPassword: false } }, CTX).find((x) => x.path === path);
  assert.ok(w, '未设(默认开)→ 关,没被判成放松');
  assert.equal(w.from, '未设', `摘要 from:${w.from}`);
  assert.equal(w.to, '关', `摘要 to:${w.to}`);
});

// ── ② 反向守卫:真密钥仍脱敏(这一组防的是「放行放过了头」)────────────────────

/**
 * 词表来源两份,并集才是这一组要覆盖的:
 *  · `REQUIRED_WORDS` —— **写死在本文件里的下限**(改前词表的全部 11 个词)。只从 `SENSITIVE` 拆词的话,守卫与被验对象同源:
 *    有人把某个词从正则里删掉,拆出来的词表跟着缩,断言照样绿(纪律「守卫与被验对象同源」)。写死一份,删词就会红并点名那个词;
 *  · `SENSITIVE` 里现有的每个词 —— 有人往词表加了新词,新词自动被覆盖,不用回来改这里。
 * (下限只增不减:确实要收窄词表是安全面的决定,改这里要同时说明理由。)
 */
const REQUIRED_WORDS = [
  'secret', 'password', 'passwd', 'apikey', 'api_key', 'token', 'xpub', 'mnemonic', 'privatekey', 'private_key', 'credential',
];
const REGEX_WORDS = SENSITIVE.source.replace(/^\(|\)$/g, '').split('|');
const SENSITIVE_WORDS = [...new Set([...REQUIRED_WORDS, ...REGEX_WORDS])];

test('② 词表本身拆得出来,且写死的下限都还在正则里(前置,防这一组空转)', () => {
  assert.ok(REGEX_WORDS.length >= REQUIRED_WORDS.length, `只拆出 ${REGEX_WORDS.length} 个词:${REGEX_WORDS.join(',')}`);
  for (const w of SENSITIVE_WORDS) {
    assert.ok(w.length > 0 && SENSITIVE.test(w), `敏感词「${w}」已经不在 SENSITIVE 里了(命中不了)—— 词表被收窄,这是安全面的改动`);
  }
});

test('② 词表里每一个词各构造字符串值的路径 —— 全部仍是 ***(原值一个字都不出现)', () => {
  const secret = 'sk-live-REAL-KEY-do-not-leak-0123456789';
  for (const w of SENSITIVE_WORDS) {
    const cap = w[0].toUpperCase() + w.slice(1);
    for (const path of [`vendor.${w}`, `vendor.my${cap}Value`, `vendor.${w.toUpperCase()}`]) {
      for (const fmt of ['raw', 'bool', 'usd', 'usdCents'] as const) {
        const shown = fmtValue(secret, fmt, path);
        assert.equal(shown, '***', `敏感词「${w}」:路径 ${path}(fmt=${fmt})的字符串值显示成 ${shown},密钥漏出去了`);
      }
      // 走审计写入口本身(不只是 fmtValue):改前 / 改后都不许带原值。
      const c = diffTenantConfig({ vendor: { x: 1 } }, { vendor: { x: 1, [path.slice('vendor.'.length)]: secret } });
      const hit = c.find((x) => x.path === path);
      assert.ok(hit, `${path} 的新增没进审计`);
      assert.equal(hit.to, '***', `敏感词「${w}」:审计里 ${path} 写成 ${hit.to}`);
      assert.ok(!JSON.stringify(c).includes(secret), `敏感词「${w}」:密钥原文进了审计`);
    }
  }
});

test('② 真敏感键的对象 / 数组 / 数字值仍脱敏;布尔放行不许放宽到别的类型', () => {
  const path = 'custody.xpub';
  assert.equal(fmtValue('xpub6D-REAL-EXTENDED-PUBLIC-KEY', 'raw', path), '***');
  assert.equal(fmtValue({ a: 'REAL-SECRET' }, 'raw', 'x.secret'), '***', '对象值不许放行');
  assert.equal(fmtValue(['REAL-SECRET'], 'raw', 'x.secret'), '***', '数组值不许放行');
  assert.equal(fmtValue(123456, 'raw', 'x.secret'), '***', '数字值仍脱敏(只放行布尔,数字是有意保守)');
  assert.equal(fmtValue(123456, 'usdCents', 'x.token'), '***', '数字值仍脱敏(usdCents)');
  assert.equal(fmtValue('true', 'bool', 'x.password'), '***', '字符串「true」不是布尔,仍脱敏');
  assert.equal(fmtValue('', 'raw', 'x.secret'), '***', '空串也脱敏(连「没设」都不透)');
  assert.equal(fmtValue(0, 'raw', 'x.secret'), '***', '0 也脱敏');
  // 只放行「不可能是密钥」的两类:布尔(上面 ① 钉着)与「没有值」(undefined / null,显示「未设」)。
  assert.equal(fmtValue(undefined, 'raw', 'x.secret'), '未设', '「没有值」不是密钥,写「未设」(否则 *** → 关 读不出改前是什么)');
  assert.equal(fmtValue(null, 'raw', 'x.secret'), '未设');
  assert.equal(fmtValue({}, 'raw', 'x.secret'), '***', '空对象仍脱敏(只放行布尔与没有值)');
  assert.equal(fmtValue([], 'raw', 'x.secret'), '***', '空数组仍脱敏');
});

test('② 出款密钥(登记闸)仍脱敏:审计里改前 / 改后都是 ***,原文不出现', () => {
  const c = diffTenantConfig(
    { custody: { payoutSecret: 'CIPHER-OLD-abcdef' } }, { custody: { payoutSecret: 'CIPHER-NEW-ghijkl' } },
  );
  const it = c.find((x) => x.path === 'custody.payoutSecret');
  assert.ok(it, '出款密钥改了却没进审计');
  assert.equal(it.from, '***');
  assert.equal(it.to, '***');
  const json = JSON.stringify(c);
  assert.ok(!json.includes('CIPHER-OLD') && !json.includes('CIPHER-NEW'), '出款密钥密文进了审计');
});

test('② 登记表里末段命中敏感词的闸,只有「布尔开关」与「出款密钥密文」两项(再多一项要先想清值类型)', () => {
  // 数字值仍按敏感处理,所以若有人登记一个末段带 token / secret 的**数字**闸,审计与总览里它会一直是 ***。
  // 这条不是限制,是让那一刻有人被迫看一眼:这一项的值是什么类型、要不要放行。
  const hits = [...MONEY_GATE_PATHS, ...providerLimitPaths({ providerLimits: { elitehubz: {} } })]
    .filter((p) => SENSITIVE.test(p.split('.').pop() ?? ''))
    .sort();
  assert.deepEqual(hits, ['custody.payoutSecret', 'withdrawal.requirePaymentPassword'],
    `登记表里敏感词命中的闸变了:${hits.join(', ')}。新的一项是布尔就没事;是数字 / 字符串就会显示 ***,要确认这是想要的`);
  assert.equal(moneyGateOf('withdrawal.requirePaymentPassword')!.fmt, 'bool');
});

// ── ③ 单位不变量:有效值按 effFmt ?? fmt 展示 = 原值按 fmt 展示 ─────────────────────

function setPath(cfg: Record<string, unknown>, path: string, v: unknown): Record<string, unknown> {
  const segs = path.split('.');
  let cur = cfg;
  for (const s of segs.slice(0, -1)) {
    cur[s] = (cur[s] && typeof cur[s] === 'object' ? cur[s] : {}) as Record<string, unknown>;
    cur = cur[s] as Record<string, unknown>;
  }
  cur[segs[segs.length - 1]] = v;
  return cfg;
}

test('③ 每个美元 / 分类闸:同一个显式数值,「按 fmt 展示原值」与「按 effFmt ?? fmt 展示有效值」逐字相同', () => {
  // 只覆盖「显式具体数」这一态。缺省值(平台默认)、不限(`Infinity`)、取值抛错各有各的展示,不在这条里
  // (总览页有单测钉「不限」「未设写平台默认」)。原始值按 fmt 的单位写入:usd 写 1234(元)、usdCents 写 123400(分)。
  const paths = [...MONEY_GATE_PATHS, ...providerLimitPaths({ providerLimits: { elitehubz: {} } })];
  let checked = 0;
  // 先收齐再断言:一次点名所有对不上的路径(数同类),不是撞到第一个就停。
  const bad: string[] = [];
  for (const path of paths) {
    const gate = moneyGateOf(path);
    assert.ok(gate, `${path} 认不出`);
    if (gate.fmt !== 'usd' && gate.fmt !== 'usdCents') continue;
    let raw = gate.fmt === 'usd' ? 1234 : 123400;
    if (path.endsWith('.negativeBalanceThresholdCents')) raw = -raw; // 取值域 ≤ 0
    const cfg = setPath({}, path, raw);
    const shownRaw = fmtValue(raw, gate.fmt, path);
    const eff = gate.eff(cfg, CTX);
    assert.equal(typeof eff, 'number', `${path}:有效值不是数字(${String(eff)}),这条不变量对它不适用,要单独说明`);
    const shownEff = fmtValue(eff, gate.effFmt ?? gate.fmt, path);
    if (shownEff !== shownRaw) {
      bad.push(`${path}(fmt=${gate.fmt}, effFmt=${gate.effFmt ?? '(缺省)'}):原值 ${raw} 显示「${shownRaw}」,有效值 ${String(eff)} 显示「${shownEff}」——单位对不上,该给 GateSpec 写 effFmt`);
    }
    checked++;
  }
  assert.deepEqual(bad, [], `有效值展示单位与登记单位不一致的闸:\n${bad.join('\n')}`);
  assert.ok(checked >= 18, `只核对了 ${checked} 个美元 / 分类闸,判据可能塌了`);
});

test('③ effFmt 只出现在「有效值单位与原值不同」的那一项,且值是合法的金额格式', () => {
  const withEffFmt = MONEY_GATE_PATHS.filter((p) => moneyGateOf(p)!.effFmt !== undefined);
  // 勘误(T30,2026-09-24):新增「差错复核门槛」(`recon.reviewThresholdUsd`)同样配置存美元、有效值展示分,
  // 与人工入账单笔上限同一档 —— 清单从一项变两项,顺序跟 GATES 声明顺序(`MONEY_GATE_PATHS` 的遍历序)。
  assert.deepEqual(withEffFmt, ['deposit.manualCreditMaxUsd', 'recon.reviewThresholdUsd'], `写了 effFmt 的闸变了:${withEffFmt.join(', ')}。每加一项都要能说清「配置存的是什么单位、有效值是什么单位」`);
  assert.equal(moneyGateOf('deposit.manualCreditMaxUsd')!.effFmt, 'usdCents');
  assert.equal(moneyGateOf('recon.reviewThresholdUsd')!.effFmt, 'usdCents');
});

// ── ④ 放松判定的输出不变(数同类:展示单位改的是有效值那一侧,放松判定拿原值展示、只比有效值)─────────

test('④ 放松判定:人工入账上限仍按「原值(美元)」展示,不受 effFmt 影响', () => {
  const items = weakenedControls({ deposit: { manualCreditMaxUsd: 1000 } }, { deposit: { manualCreditMaxUsd: 5000 } }, CTX);
  const it = items.find((x) => x.path === 'deposit.manualCreditMaxUsd');
  assert.ok(it, '调高人工入账上限没被判成放松');
  assert.equal(it.from, '$1,000.00', `摘要 from:${it.from}(原值是美元,不能按分展示成 $10.00)`);
  assert.equal(it.to, '$5,000.00', `摘要 to:${it.to}`);
  // 取消上限(0)是放松到极端:展示的是原值 0,不是「不限」也不是无穷大的什么文字。
  const off = weakenedControls({ deposit: { manualCreditMaxUsd: 1000 } }, { deposit: { manualCreditMaxUsd: 0 } }, CTX);
  const o = off.find((x) => x.path === 'deposit.manualCreditMaxUsd');
  assert.ok(o, '取消人工入账上限没被判成放松');
  assert.equal(o.from, '$1,000.00');
  assert.equal(o.to, '$0.00');
});

// ── ⑤ 接线:总览页读 effFmt,绕开的那张表已删、也没有第二份脱敏条件 ───────────────

test('⑤ 总览页判定层改读 effFmt;`EFF_DISPLAY_FMT` 已删;`fmtValue` 的路径参数不再另带「只有字符串才传」的第二份条件', () => {
  const src = code(read('src/lib/riskPolicySpec.ts'));
  assert.doesNotMatch(src, /EFF_DISPLAY_FMT/, '绕开登记表的那张 EFF_DISPLAY_FMT 又回来了 —— 单位差异只许写在 GateSpec.effFmt');
  assert.match(src, /gate\.effFmt \?\? gate\.fmt/, '总览的有效值展示没有读 effFmt');
  assert.doesNotMatch(src, /typeof eff === 'string' \? path/, '总览里又出现了第二份「哪些值脱敏」的条件 —— 口径只有 fmtValue 一份');
});
