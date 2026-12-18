import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PROVIDER_LANDINGS, providerKeys, landingOf, noneReason, stripComments, betFnsOf } from './providerLandings';
import {
  CREDIT_STEPS, UNANCHORED_GATE_FN, VOID_GATE_CALL, BIG_WIN_CALL,
  creditStepViolations, exportedFnBody, unregisteredPayoutSteps, bigWinChecks, type CreditStep,
} from './providerCreditSteps';

// 两家无缝钱包的资金检查 · 接线守卫(2026-09-15,战役「三方游戏修复」T01)。
//
// 三件事,**全部从 `PROVIDER_LANDINGS` 循环,不手写两家**(盘点 #26 前半:守卫手写两家 = 第三家接入不挂闸也不红):
//   ① 入账步骤登记表(`test/providerCreditSteps.ts`)与钱包源码逐项一致 —— 作废检查 / 无锚阈值检查 /
//      大额中奖(①ᵇ,2026-09-18 起)按表态;
//   ② 每家下注入口都挂着租户停用检查,且排在幂等短路之后;
//   ③ 前置断言:核到的家数 < 2 就红(扫描面塌了,不是「供应商变少了」)。
// 行为验证在 `scripts/e2e-wallet-fund-gates.ts`(直调钱包导出函数 + 回调路由处理函数,真账本)。

const read = (f: string) => readFileSync(f, 'utf8');

// ── ① 入账登记表 ─────────────────────────────────────────────────────────────

test('① 入账登记表与两家钱包源码逐项一致(作废检查 / 无锚阈值检查按表态,方向约束表态)', () => {
  const res = creditStepViolations(PROVIDER_LANDINGS, CREDIT_STEPS, UNANCHORED_GATE_FN, read);
  assert.ok(res.checkedProviders >= 2, `前置断言:只核到 ${res.checkedProviders} 家钱包,落点登记塌了 —— 不是「供应商变少了」`);
  assert.ok(res.checkedSteps >= 11, `前置断言:只核到 ${res.checkedSteps} 个入账步骤(两家应有 11 个,T07 起含 BetNSettle · T01b 起 ehRefund 拆成两行),登记表塌了`);
  assert.deepEqual(res.violations, [], `入账步骤与登记表不一致:\n  ${res.violations.join('\n  ')}`);
});

test('① 反向:钱包里每个记派彩凭证的导出函数都在入账登记表里(判据与登记无关,T07 起)', () => {
  const res = unregisteredPayoutSteps(PROVIDER_LANDINGS, CREDIT_STEPS, read);
  // 下限不写等号:cryptogame 派彩 1 + EliteHubz 派彩 / 完结 / BetNSettle 3
  assert.ok(res.checkedPayoutFns >= 4, `前置断言:只找到 ${res.checkedPayoutFns} 个记派彩凭证的函数 —— 判据塌了(凭证类型字面值改名了?)`);
  assert.deepEqual(res.violations, [], `有入账步骤没登记:\n  ${res.violations.join('\n  ')}`);
});

test('① 反向检查器本身会红:假供应商有一个记派彩凭证的函数没登记(fixture)', () => {
  const fakeSrc = `
export async function fpSettleBoth(body: Record<string, unknown>) {
  const existing = await findOwnTx(a, b, c);
  await postJournal(tx, { tenantId, type: 'PAYOUT', reference: r, postings: [] });
  return 'padding padding padding padding padding padding padding padding padding padding padding padding padding';
}`;
  const res = unregisteredPayoutSteps({ fakepay: { wallet: 'fake/wallet.ts' } }, CREDIT_STEPS, () => fakeSrc);
  assert.equal(res.checkedPayoutFns, 1, '检查器没认出假供应商那个记派彩凭证的函数 —— 判据失效');
  assert.ok(res.violations.some((v) => v.includes('fakepay.fpSettleBoth')), `检查器没点名未登记的 fpSettleBoth:${res.violations.join(' | ')}`);
});

test('① 在册的每一家都登记了(按 *_PROVIDER 常量动态枚举,不按登记表自己的键)', () => {
  let checked = 0;
  for (const p of providerKeys()) {
    const l = landingOf(p);
    if (noneReason(l.wallet, `${p} 的 wallet`)) continue;
    assert.ok(CREDIT_STEPS.some((s) => s.provider === p),
      `${p} 在入账登记表里一步都没有 —— 它的派彩挂不挂作废检查没人表过态`);
    assert.ok(p in UNANCHORED_GATE_FN, `${p} 没在 UNANCHORED_GATE_FN 表态有没有无锚入账通道`);
    checked += 1;
  }
  assert.ok(checked >= 2, `前置断言:只核到 ${checked} 家,枚举塌了`);
  // 反向:登记表里不许有死条目(常量删了表要跟,否则一家已退役的供应商会让「至少一步」恒真)
  const live = new Set(providerKeys());
  for (const s of CREDIT_STEPS) assert.ok(live.has(s.provider), `入账登记表里的 ${s.provider}.${s.fn} 不是在册供应商 —— 死条目`);
});

test('① 检查器本身会红:构造一家「派彩不挂作废检查」的假供应商(fixture,不改真表)', () => {
  // 纪律 ②′:检查器不红就不是守卫。这里喂一份构造出来的钱包源码 —— 两种形态各一条,合并的话只证伪一半。
  const fakeSrc = `
export async function fpBet(body: Record<string, unknown>) {
  const existing = await findOwnTx(a, b, c);
  if (existing) return existing;
  return doSomethingLongEnoughToPassTheLengthPrecondition(body, 'padding padding padding padding padding padding padding padding padding padding padding padding padding padding padding padding padding');
}
export async function fpWin(body: Record<string, unknown>) {
  const existing = await findOwnTx(a, b, c);
  if (existing) return existing;
  return payTheWinnerWithoutCheckingAnything(body, 'padding padding padding padding padding padding padding padding padding padding padding padding padding padding padding padding padding');
}`;
  const landing = { fakepay: { wallet: 'fake/wallet.ts', payoutFns: ['fpWin'] } };
  // 形态 a:假供应商根本没登记 → 必须点名「一步都没挂」与「fpWin 未登记」
  const a = creditStepViolations(landing, CREDIT_STEPS, { ...UNANCHORED_GATE_FN, fakepay: null }, () => fakeSrc);
  assert.ok(a.violations.some((v) => v.includes('fakepay') && v.includes('没有任何一步挂作废检查')), `形态 a 没红在「一步都没挂」上:${a.violations.join(' | ')}`);
  assert.ok(a.violations.some((v) => v.includes('fakepay.fpWin') && v.includes('不在入账登记表里')), `形态 a 没点名 fpWin 未登记:${a.violations.join(' | ')}`);
  // 形态 b:登记为挂,源码里没挂 → 必须点名 fpWin
  const step: CreditStep = {
    provider: 'fakepay', fn: 'fpWin', label: '假派彩', direction: 'roundPayout',
    voidGate: { gate: true, why: '假供应商的派彩,登记为挂作废检查' },
    unanchoredGate: { gate: false, why: '假供应商没有无锚入账通道' },
    bigWinGate: { gate: false, why: '本条 fixture 只验作废检查这一维(大额中奖见 ①ᵇ)' },
  };
  const b = creditStepViolations(landing, [...CREDIT_STEPS, step], { ...UNANCHORED_GATE_FN, fakepay: null }, () => fakeSrc);
  assert.ok(b.violations.some((v) => v.includes('fakepay.fpWin') && v.includes(`没有 ${VOID_GATE_CALL}(`)), `形态 b 没红在 fpWin 没挂上:${b.violations.join(' | ')}`);
});

test('① 切函数体的工具切的是「这一个函数」,不会并进后面的私有函数(负向判定两个方向都靠它)', () => {
  const src = stripComments(read('src/integrations/elitehubz/wallet.ts'));
  const reopen = exportedFnBody(src, 'ehReopenRound');
  assert.ok(reopen && reopen.length > 200, 'ehReopenRound 切不出来');
  assert.ok(reopen!.trimEnd().endsWith('}'), 'ehReopenRound 没切到函数体收尾');
  // ehReopenRound 之后隔着几百行共用件才有下一个 export —— 切到下一个 export 的话会把这些定义并进来
  assert.ok(!reopen!.includes('function ehRefundReject('), 'ehReopenRound 的切片把后面的私有函数也并进来了 —— 负向判定会被它们污染');
  const cgWin = exportedFnBody(stripComments(read('src/integrations/cryptogame/wallet.ts')), 'cgWin');
  assert.ok(cgWin && cgWin.includes('evaluateBigWin') && !cgWin.includes('export async function cgRollback'), 'cgWin 切片范围不对');
});

// ── ①ᵇ 大额中奖(第三个维度,2026-09-18 战役「风控与审计整改」T02 · 风控盘点 #6)──────────
//
// 局内派彩必须报 `evaluateBigWin`(庄家敞口预警),无锚入账与退回本金不许报。口径只有一份:
// `providerCreditSteps.bigWinStepViolations`;① 那条总检查也调它,这里再**逐行**各断一条 ——
// 合成「整张表没有违规」的话,红的时候看不出是哪一步,而且下面的前置断言才是防扫描面塌掉的那道。
// 行为(真账本上落不落 `big_win` 标记)在 `scripts/e2e-wallet-fund-gates.ts` ㉑ / ㉒ / ㉓。

const bigWin = bigWinChecks(PROVIDER_LANDINGS, CREDIT_STEPS, read);

test('①ᵇ 前置断言:大额中奖这一维扫到的「表态报」行数 ≥ 6,且每一行登记都有一条检查结果', () => {
  // 下限不写等号:ehWin · ehBetNSettle · ehComplete · ehResettle · ehRefund(Adjust)· cgWin
  assert.ok(bigWin.checkedGateTrue >= 6, `只扫到 ${bigWin.checkedGateTrue} 行表态报大额中奖 —— 登记表或切函数体的工具塌了`);
  assert.equal(bigWin.rows.length, CREDIT_STEPS.length, '有登记行没有跑到大额中奖这一维的检查');
});

for (const s of CREDIT_STEPS) {
  test(`①ᵇ 大额中奖 · ${s.provider}.${s.fn}(${s.label})· 表态${s.bigWinGate.gate ? '报' : '不报'}`, () => {
    const row = bigWin.rows.find((r) => r.provider === s.provider && r.fn === s.fn && r.label === s.label);
    assert.ok(row, `${s.provider}.${s.fn}(${s.label})没有检查结果`);
    assert.deepEqual(row!.violations, [], `${s.provider}.${s.fn}(${s.label}):\n  ${row!.violations.join('\n  ')}`);
  });
}

/** fixture 里的登记行:只关心大额中奖这一维,另外两维按方向填合规值。 */
const bwStep = (fn: string, direction: CreditStep['direction'], gate: boolean): CreditStep => ({
  provider: 'fakepay', fn, label: `假 ${fn}`, direction,
  voidGate: { gate: direction === 'roundPayout', why: 'fixture:按方向填合规的作废检查表态' },
  unanchoredGate: { gate: false, why: 'fixture:假供应商没有无锚入账通道' },
  bigWinGate: { gate, why: 'fixture:这一维是本条要验的' },
});
const PAD = `'${'padding '.repeat(30)}'`;
const bwRun = (steps: CreditStep[], src: string) =>
  bigWinChecks({ fakepay: { wallet: 'fake/wallet.ts' } }, steps, () => src).rows.flatMap((r) => r.violations);

test('①ᵇ 检查器本身会红:真实 ehWin 拿掉那一句 evaluateBigWin → 点名 ehWin(fixture 取自真源码)', () => {
  const real = read('src/integrations/elitehubz/wallet.ts');
  const cut = real.replace(/\n\s*if \(tenant\) await evaluateBigWin\(\{[^\n]*payoutAmount: amount,[^\n]*\n/, '\n');
  assert.notEqual(cut, real, 'fixture 没切到 ehWin 那一句 evaluateBigWin —— 原文改了,本条要跟着改锚');
  const rows = bigWinChecks(PROVIDER_LANDINGS, CREDIT_STEPS, (f) => (f === 'src/integrations/elitehubz/wallet.ts' ? cut : read(f))).rows;
  const ehWinRow = rows.find((r) => r.fn === 'ehWin')!;
  assert.ok(ehWinRow.violations.some((v) => v.includes('elitehubz.ehWin') && v.includes(`没有 ${BIG_WIN_CALL}(`)),
    `拿掉 ehWin 的大额中奖调用后没红在 ehWin 上:${ehWinRow.violations.join(' | ')}`);
  // 别的行不受牵连(断言粒度 = 一行一条):与没切时的结果逐行相同 —— 不写成「必须为空」,
  // 否则真文件里别的行坏了时,这条也跟着红,还会把原因说成「切片串了」
  for (const r of rows) {
    if (r.fn === 'ehWin') continue;
    const base = bigWin.rows.find((b) => b.provider === r.provider && b.fn === r.fn && b.label === r.label)!;
    assert.deepEqual(r.violations, base.violations, `拿掉 ehWin 那一句却改变了 ${r.provider}.${r.fn} 的检查结果 —— 切片串了`);
  }
});

test('①ᵇ 检查器本身会红:退回本金 / 局内派彩的方向与表态、函数体与表态不一致(构造的假源码)', () => {
  const good = (name: string) => `
export async function ${name}(body: Record<string, unknown>) {
  const existing = await findOwnTx(a, b, c);
  if (existing) return existing;
  try {
    const out = await prisma.$transaction(async (tx) => { return pay(tx, ${PAD}); });
    try { if (tenant) await evaluateBigWin({ tenant, payoutAmount: out.cents, source: \`fp:\${g}\` }); } catch { }
    return out;
  } catch (e) { throw e; }
}`;
  const plain = (name: string) => `
export async function ${name}(body: Record<string, unknown>) {
  const existing = await findOwnTx(a, b, c);
  if (existing) return existing;
  return await prisma.$transaction(async (tx) => refundPrincipal(tx, ${PAD}));
}`;
  // 阳性对照:写法正确的一对(派彩报、退本金不报)零违规 —— 否则下面的红证明不了任何事
  assert.deepEqual(bwRun([bwStep('fpWin', 'roundPayout', true), bwStep('fpBack', 'principalBack', false)], good('fpWin') + plain('fpBack')), []);

  // a. 退回本金的函数体里调了 evaluateBigWin(表态不报)→ 点名 fpBack
  const a = bwRun([bwStep('fpBack', 'principalBack', false)], good('fpBack'));
  assert.ok(a.some((v) => v.includes('fakepay.fpBack') && v.includes('登记为不报大额中奖')), `a 没红在 fpBack:${a.join(' | ')}`);
  // b. 退回本金表态「报」→ 方向校验红
  const b = bwRun([bwStep('fpBack', 'principalBack', true)], good('fpBack'));
  assert.ok(b.some((v) => v.includes('fakepay.fpBack') && v.includes('方向是退回本金,却表态报大额中奖')), `b 没红在方向校验:${b.join(' | ')}`);
  // c. 局内派彩表态「不报」→ 方向校验红
  const c = bwRun([bwStep('fpWin', 'roundPayout', false)], plain('fpWin'));
  assert.ok(c.some((v) => v.includes('fakepay.fpWin') && v.includes('方向是局内派彩,却表态不报大额中奖')), `c 没红在方向校验:${c.join(' | ')}`);
  // d. 局内派彩表态「报」而函数体里没调 → 点名 fpWin
  const d = bwRun([bwStep('fpWin', 'roundPayout', true)], plain('fpWin'));
  assert.ok(d.some((v) => v.includes('fakepay.fpWin') && v.includes(`没有 ${BIG_WIN_CALL}(`)), `d 没红在缺调用:${d.join(' | ')}`);
});

test('①ᵇ 检查器本身会红:报的位置不对(幂等之前 · 事务里面 · 只被会 throw 的外层 try 包住)', () => {
  const at = (inner: string) => `
export async function fpWin(body: Record<string, unknown>) {
  ${inner}
}`;
  const step = [bwStep('fpWin', 'roundPayout', true)];
  const beforeIdem = bwRun(step, at(`
  try { await evaluateBigWin({ payoutAmount: 1n }); } catch { }
  const existing = await findOwnTx(a, b, c);
  if (existing) return existing;
  return await prisma.$transaction(async (tx) => pay(tx, ${PAD}));`));
  assert.ok(beforeIdem.some((v) => v.includes('排在幂等短路之前')), `幂等之前没红:${beforeIdem.join(' | ')}`);

  // 塞进重放分支里:文本上排在 findOwnTx( 之后,但每次重放都会报 —— 只比 findOwnTx( 的位置查不出这一种
  const inReplay = bwRun(step, at(`
  const existing = await findOwnTx(a, b, c);
  if (existing) {
    try { await evaluateBigWin({ payoutAmount: existing.amount }); } catch { }
    return existing;
  }
  return await prisma.$transaction(async (tx) => pay(tx, ${PAD}));`));
  assert.ok(inReplay.some((v) => v.includes('长在重放分支里')), `重放分支里没红:${inReplay.join(' | ')}`);

  const inTx = bwRun(step, at(`
  const existing = await findOwnTx(a, b, c);
  if (existing) return existing;
  return await prisma.$transaction(async (tx) => {
    const out = await pay(tx, ${PAD});
    try { await evaluateBigWin({ payoutAmount: out }); } catch { }
    return out;
  });`));
  assert.ok(inTx.some((v) => v.includes('在资金事务里面')), `事务里面没红:${inTx.join(' | ')}`);

  const outerOnly = bwRun(step, at(`
  const existing = await findOwnTx(a, b, c);
  if (existing) return existing;
  try {
    const out = await prisma.$transaction(async (tx) => pay(tx, ${PAD}));
    if (tenant) await evaluateBigWin({ payoutAmount: out });
    return out;
  } catch (e) {
    if (isDup(e)) return replay();
    throw e;
  }`));
  assert.ok(outerOnly.some((v) => v.includes('没被一个吞异常的 try/catch 包住')), `只有外层会 throw 的 try 时没红:${outerOnly.join(' | ')}`);
});

// ── ② 租户停用检查:每家下注入口都挂着,且在幂等短路之后 ─────────────────────────

test('② 每个下注入口都判租户停用(直读版),排在幂等短路之后,命中真的拒(逐入口,T07 起)', () => {
  let checked = 0;
  for (const p of providerKeys()) {
    const l = landingOf(p);
    if (noneReason(l.wallet, `${p} 的 wallet`)) continue;
    const src = stripComments(read(l.wallet as string));
    for (const fn of betFnsOf(p, l)) {
      const bet = exportedFnBody(src, fn);
      assert.ok(bet && bet.length > 500, `${p}:${fn} 切不出来 —— 守卫已失去目标`);
      const idem = bet!.indexOf('findOwnTx(');
      const gate = bet!.indexOf('tenantSuspendedFresh(');
      assert.ok(idem >= 0, `${p}.${fn}:下注入口里找不到幂等锚 findOwnTx(`);
      assert.ok(gate >= 0, `${p}.${fn}:下注入口不再判租户停用(或退回了会吃缓存的行版)—— 停用的站点玩家照样能下注`);
      assert.ok(idem < gate, `${p}.${fn}:租户停用检查排在幂等短路之前 —— 停用前已受理的注重投会突然失败,与对方永久分叉`);
      assert.match(bet!, /if \(await tenantSuspendedFresh\([^)]*\)\) throw new \w+Error\(/,
        `${p}.${fn}:判了停用却没有直接拒(或写成了不构成 if 条件的形状)—— 比不判更糟`);
      checked += 1;
    }
  }
  // 下限不写等号:cryptogame 1 + EliteHubz 2(ehDeduct / ehBetNSettle)
  assert.ok(checked >= 3, `前置断言:只核到 ${checked} 个下注入口,落点登记塌了`);
});
