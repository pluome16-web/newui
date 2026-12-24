import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  foldSupportProviderRounds, scanSupportProviderRounds, supportRoundOfBet, supportRoundPasses,
  supportOrderRowOfRound, pageAboveFrontier, anchorKey, keysetBefore, providerRoundStatusLabel,
  orderStatusPredicate, PROVIDER_ROUND_STATUS_LABEL, ANCHOR_TXN_TYPE, STATUS_VALUES,
  type SupportProviderTxn, type SupportBetAnchorRow, type SupportCursor, type SupportRoundScanDeps,
  type ProviderRoundStatusKey,
} from '../src/lib/supportDataShape';
import { groupProviderRounds } from '../src/lib/providerRoundsSpec';
import { awaitingSettlement, closesRound } from '../src/lib/pendingRoundsSpec';
import { roundStatusKey, type RoundStatusKey, roundTagText } from '../src/lib/adminRoundSpec';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { STATUS_TAGS } from '../src/components/admin';
import { regionFrom } from './sliceAt';

// AI 客服三方注单改由我方账本判定(2026-09-10,战役「注单编号与状态」T09,裁决 D-111)。
//
// 原来 AI 客服读对方每天拉回来的注单表、拿对方的结算时间判结没结;后台游戏注单页读我方账本。
// **同一局两边可能说两种状态**,而两处代码单看都对。这个文件钉的是换源之后的三件事:
//   B1 同一局喂给 AI 客服这一支与后台那组判据,两边给出同一个状态(两个方向都断);
//   B3 翻页按局:一局的流水跨两页,这一局只出现一次、也不会被跳过;
//   B5 判定路径里不再出现对方的结算时间 / 拉单表(源码守卫;行为由 B1 钉)。
// 端到端(真库、真的后台 SQL)在 `scripts/e2e-support-filters.ts` ⑪–⑬。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** 滤掉注释行与行尾注释 —— 勘误留痕里原样写着旧名字(纪律 ②ʸ)。 */
const codeOnly = (src: string) => src.split('\n')
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .map((l) => l.replace(/\s\/\/\s.*$/, ''))
  .join('\n');

// ── 夹具:真实行形状的 `ProviderTransaction` ─────────────────────────────────
const NOW = new Date('2026-05-15T12:00:00.000Z');
const MIN = 60_000;
const HR = 3_600_000;
let seq = 0;

interface Leg { type: string; amount: bigint; agoMs: number; txRef?: string }
/** 一局:同一供应商 / 玩家 / 游戏 / 局号下的若干笔流水。 */
function round(o: {
  provider: 'elitehubz' | 'cryptogame'; ref: string | null; legs: Leg[];
  userId?: string; gameCode?: string | null; settleInMs?: number | null;
}): SupportProviderTxn[] {
  return o.legs.map((l) => {
    seq += 1;
    const n = String(seq).padStart(5, '0');
    return {
      id: `ptx_${n}`, tenantId: 't1', provider: o.provider, userId: o.userId ?? 'u1',
      gameCode: o.gameCode === undefined ? (o.provider === 'cryptogame' ? 'cg:w' : 'eh:w') : o.gameCode,
      roundRef: o.ref, txRef: l.txRef ?? `tx-${n}`, type: l.type, amount: l.amount, currency: 'USD',
      journalEntryId: null, createdAt: new Date(NOW.getTime() - l.agoMs),
      roundSettleTime: o.settleInMs === undefined || o.settleInMs === null ? null : new Date(NOW.getTime() + o.settleInMs),
    };
  });
}
const B = (agoMs: number, amount = 1000n): Leg => ({ type: 'BET', amount, agoMs });
const L = (type: string, amount: bigint, agoMs: number): Leg => ({ type, amount, agoMs });

/** 每一局带着**期望的后台状态键** —— 与判据无关、按业务写下的事实(守卫不能只和被验对象同源地比)。 */
interface Shape { name: string; rows: SupportProviderTxn[]; expect: RoundStatusKey }
function shapes(): Shape[] {
  return [
    // ── EliteHubz:显式结算信号(没有下文 = 还在等)────────────────────────────
    { name: 'EH 派彩到了 · 赢', expect: 'ROUND_WIN',
      rows: round({ provider: 'elitehubz', ref: 'EH-WIN', legs: [B(3 * HR), L('WIN', 2500n, 3 * HR - MIN)] }) },
    { name: 'EH 完结锚 · 输(不发钱也落完结锚)', expect: 'ROUND_LOSE',
      rows: round({ provider: 'elitehubz', ref: 'EH-DONE', legs: [B(3 * HR), L('COMPLETE', 0n, 3 * HR - MIN)] }) },
    { name: 'EH 只有下注 · 还在等下文', expect: 'ROUND_PENDING',
      rows: round({ provider: 'elitehubz', ref: 'EH-WAIT', legs: [B(10 * MIN)] }) },
    { name: 'EH 下注 + 旁挂调整 · 调整不算下文,仍在等', expect: 'ROUND_PENDING',
      rows: round({ provider: 'elitehubz', ref: 'EH-ADJ', legs: [B(10 * MIN), L('ADJUST', 1n, 5 * MIN)] }) },
    { name: 'EH 退还本金 · 已退款', expect: 'ROUND_REFUNDED',
      rows: round({ provider: 'elitehubz', ref: 'EH-REF', legs: [B(2 * HR, 800n), L('REFUND', 800n, 2 * HR - MIN)] }) },
    // BetNSettle(T08 · D-286):一回调即完结 —— 输局只有一行下注、没有任何收尾行,必须判「已结算 · 输」。
    // 锚的形状照钱包写侧 `{厂商}:{局号}:{交易号}:19`(派彩行再加 `#win`)。
    { name: 'EH BetNSettle 输局(只有一行下注)', expect: 'ROUND_LOSE',
      rows: round({ provider: 'elitehubz', ref: 'EH-BNS-L', legs: [{ type: 'BET', amount: 500n, agoMs: 30 * HR, txRef: 'PRGM:EH-BNS-L:T1:19' }] }) },
    { name: 'EH BetNSettle 赢局(下注 + 派彩两行)', expect: 'ROUND_WIN',
      rows: round({ provider: 'elitehubz', ref: 'EH-BNS-W', legs: [
        { type: 'BET', amount: 500n, agoMs: 30 * HR, txRef: 'PRGM:EH-BNS-W:T2:19' },
        { type: 'WIN', amount: 1200n, agoMs: 30 * HR, txRef: 'PRGM:EH-BNS-W:T2:19#win' },
      ] }) },
    { name: 'EH 同一局两笔下注 + 一笔派彩', expect: 'ROUND_WIN',
      rows: round({ provider: 'elitehubz', ref: 'EH-MULTI', legs: [B(5 * HR, 300n), B(4 * HR, 300n), L('WIN', 900n, 4 * HR - MIN)] }) },
    // ── cryptogame:只靠派彩判定(输局天然一行都不产生)+ 预定结算时刻 ──────────
    { name: 'CG 预定时刻已过、没有派彩 · 输', expect: 'ROUND_LOSE',
      rows: round({ provider: 'cryptogame', ref: 'CG-PAST', legs: [B(3 * HR)], settleInMs: -2 * HR }) },
    { name: 'CG 派彩到了 · 赢', expect: 'ROUND_WIN',
      rows: round({ provider: 'cryptogame', ref: 'CG-WIN', legs: [B(3 * HR), L('WIN', 3000n, 2 * HR)], settleInMs: -2 * HR }) },
    { name: 'CG 预定时刻未到 · 还在等下文', expect: 'ROUND_PENDING',
      rows: round({ provider: 'cryptogame', ref: 'CG-FUT', legs: [B(10 * MIN)], settleInMs: 6 * HR }) },
    { name: 'CG 预定结算时刻为空 · 按已结算处理(D-115)', expect: 'ROUND_LOSE',
      rows: round({ provider: 'cryptogame', ref: 'CG-NULL', legs: [B(3 * HR)], settleInMs: null }) },
    { name: 'CG 派彩 = 下注 · 平局', expect: 'ROUND_DRAW',
      rows: round({ provider: 'cryptogame', ref: 'CG-DRAW', legs: [B(3 * HR), L('WIN', 1000n, 2 * HR)], settleInMs: -2 * HR }) },
    // ── 局键:同玩家同局号、不同游戏 = 两局(漏掉游戏码就会并成一局,金额是两局之和)──
    { name: '同局号 · 游戏 A(只有下注,还在等)', expect: 'ROUND_PENDING',
      rows: round({ provider: 'elitehubz', ref: 'SAME', gameCode: 'eh:a', legs: [B(20 * MIN)] }) },
    { name: '同局号 · 游戏 B(派彩到了,赢)', expect: 'ROUND_WIN',
      rows: round({ provider: 'elitehubz', ref: 'SAME', gameCode: 'eh:b', legs: [B(30 * MIN), L('WIN', 5000n, 29 * MIN)] }) },
  ];
}

/**
 * **后台那一侧**:照后台游戏注单页的判法,在测试里独立折一遍 ——
 * 金额 = `groupProviderRounds`(后台 SQL 折叠的内存对照,`e2e-rounds-fold` ① 逐局比过);
 * 还在等吗 = `closesRound` 判下文 + 预定结算时刻取最晚 + `awaitingSettlement`
 * (与后台 SQL 的 `pendingExpr` 同一判据,`e2e-rounds-fold` ⑥ 逐局比过);
 * 状态键 = `roundStatusKey`,标签 = **后台三方局实际画出来的那两个字**。
 * 这里**不调** AI 客服那边的折叠函数 —— 调了就是拿被验对象去验它自己。
 *
 * ⚠️ **不能直接读 `STATUS_TAGS[键].text`**(2026-09-15,D-272)—— 那是自研 / 三方共用的
 * 基础注册表,`ROUND_DRAW` 一档在三方局上要经 `roundTagText('provider', 键)` 按来源分流成
 * 「已结算」,不是「已结算 · 平局」。这张表夹具里的局清一色是三方(elitehubz / cryptogame),
 * 所以来源写死 `'provider'`。
 */
function adminTagText(txns: readonly SupportProviderTxn[]): Map<string, string> {
  const side = new Map<string, { provider: string; hasClosing: boolean; settleAt: Date | null }>();
  for (const t of txns) {
    const k = providerRoundKey(t);
    const g = side.get(k) ?? { provider: t.provider, hasClosing: false, settleAt: null };
    // 后台那一侧「有没有下文」只问 `closesRound`(T08 · D-286 起全仓唯一判据,BetNSettle 下注行也算下文)。
    if (closesRound(t)) g.hasClosing = true;
    if (t.roundSettleTime && (!g.settleAt || t.roundSettleTime > g.settleAt)) g.settleAt = t.roundSettleTime;
    side.set(k, g);
  }
  const out = new Map<string, string>();
  for (const m of groupProviderRounds(txns, Infinity)) {
    const s = side.get(m.key)!;
    const awaiting = awaitingSettlement({ provider: s.provider, hasClosing: s.hasClosing, roundSettleTime: s.settleAt, now: NOW });
    const key = roundStatusKey({ source: 'provider', refunded: m.refunded, awaiting, betCents: m.bet, payoutCents: m.payout });
    out.set(m.key, roundTagText('provider', key));
  }
  return out;
}

// ── B1 同一局同一状态 ────────────────────────────────────────────────────────

test('B1 同一局喂给 AI 客服与后台:状态逐局相同(两个方向各断一次)', () => {
  const all = shapes();
  const txns = all.flatMap((s) => s.rows);
  const admin = adminTagText(txns);
  const support = new Map(foldSupportProviderRounds(txns, NOW).map((r) => [r.key, providerRoundStatusLabel(r.statusKey)]));
  const pending = STATUS_TAGS.ROUND_PENDING.text;

  // 前置断言:两个方向都得有料可断 —— 夹具里要同时有「后台说还在等」与「后台说已有结论」的局,
  // 且两家供应商各占一份,否则某个方向的断言在空集上恒真(纪律:前置断言 = 夹具足够)。
  const expectPending = all.filter((s) => s.expect === 'ROUND_PENDING');
  const expectSettled = all.filter((s) => s.expect !== 'ROUND_PENDING');
  for (const p of ['elitehubz', 'cryptogame']) {
    assert.ok(expectPending.some((s) => s.rows[0].provider === p), `夹具里没有 ${p} 还在等的局`);
    assert.ok(expectSettled.some((s) => s.rows[0].provider === p), `夹具里没有 ${p} 已有结论的局`);
  }

  // 先比「是不是同一批局」:局键不是 `providerRoundKey`(漏了某一段)时,AI 客服那边的局要么被并掉、
  // 要么键对不上 —— 那不是「状态说错了」,要单独点名,否则红出来像是判据的问题。
  const lost = all.filter((s) => !support.has(providerRoundKey(s.rows[0]))).map((s) => `「${s.name}」`);
  assert.deepEqual(lost, [],
    `AI 客服那边找不到这些局(局键不是 providerRoundKey?同局号不同游戏被并成一局?):${lost.join(' ')}`);
  assert.equal(support.size, all.length, `AI 客服折出 ${support.size} 局,夹具是 ${all.length} 局 —— 有局被并掉或多出来了`);

  const saysPendingButSettled: string[] = []; // 方向一:后台已有结论,AI 客服还说「待结算」
  const saysSettledButPending: string[] = []; // 方向二:后台还在等,AI 客服已经说了结论
  const otherwise: string[] = [];
  for (const s of all) {
    const k = providerRoundKey(s.rows[0]);
    // D-272:这批夹具清一色三方局,期望值同样要按来源分流(ROUND_DRAW → 「已结算」)。
    const want = roundTagText('provider', s.expect);
    assert.equal(admin.get(k), want, `夹具自检:「${s.name}」后台判成「${admin.get(k)}」,按业务应为「${want}」`);
    const got = support.get(k);
    if (got === want) continue;
    if (got === pending) saysPendingButSettled.push(`「${s.name}」AI 客服说「${got}」,后台说「${want}」`);
    else if (want === pending) saysSettledButPending.push(`「${s.name}」AI 客服说「${got}」,后台说「${want}」`);
    else otherwise.push(`「${s.name}」AI 客服说「${got}」,后台说「${want}」`);
  }
  assert.deepEqual(saysPendingButSettled, [], `后台已有结论而 AI 客服还说待结算:\n  ${saysPendingButSettled.join('\n  ')}`);
  assert.deepEqual(saysSettledButPending, [], `后台还在等而 AI 客服已经说了结论:\n  ${saysSettledButPending.join('\n  ')}`);
  assert.deepEqual(otherwise, [], `两边结论不同:\n  ${otherwise.join('\n  ')}`);
  // 局数也要对上:并局(局键漏了游戏码)时这里少一局。
  assert.equal(support.size, all.length, `AI 客服折出 ${support.size} 局,夹具是 ${all.length} 局`);
});

test('B1 只出有下注的局:纯入账自成的「局」不是一笔注单(后台照列,AI 客服不列)', () => {
  const credit = round({ provider: 'elitehubz', ref: null, legs: [L('CREDIT', 200n, HR)] });
  const bet = round({ provider: 'elitehubz', ref: 'X', legs: [B(HR)] });
  const out = foldSupportProviderRounds([...credit, ...bet], NOW);
  assert.deepEqual(out.map((r) => r.key), [providerRoundKey(bet[0])],
    '没有下注的局被列成了注单 —— 它没有锚(第一笔下注),对外的 id 与时间都无从说起');
});

test('B1 金额与后台同一个数:下注合计 / 入账合计(含退还本金、减收回派彩)', () => {
  const rows = round({ provider: 'elitehubz', ref: 'M', legs: [
    B(3 * HR, 2000n), L('WIN', 3000n, 3 * HR - MIN), L('WINBACK', 1500n, 3 * HR - 2 * MIN),
  ] });
  const [r] = foldSupportProviderRounds(rows, NOW);
  const [m] = groupProviderRounds(rows, 10);
  assert.equal(r.betCents, m.bet);
  assert.equal(r.payoutCents, m.payout, '派彩与后台注单页的「派彩」不是同一个数');
  const row = supportOrderRowOfRound(r, '水果机');
  assert.deepEqual(Object.keys(row).sort(), ['amount', 'createdAt', 'currency', 'id', 'payout', 'product', 'settledAt', 'status'],
    '对外那一行的字段集变了 —— 对方平台在读它(协议只增不删不改义)');
  assert.equal(row.amount, '20.00');
  assert.equal(row.payout, '15.00');
  assert.equal(row.id, rows[0].id, '行 id 不是这一局第一笔下注的 id(D-133 ③)');
  assert.equal(row.createdAt, rows[0].createdAt.toISOString(), 'createdAt 不是第一笔下注的时刻');
});

test('B1 settledAt:还在等 = 无;有下文 = 最后一笔下文;沉默的输局 = 预定结算时刻;连时刻都没有 = 无(不编)', () => {
  const eh = round({ provider: 'elitehubz', ref: 'S1', legs: [B(3 * HR), L('WIN', 10n, 2 * HR), L('WIN', 10n, HR)] });
  const cg = round({ provider: 'cryptogame', ref: 'S2', legs: [B(3 * HR)], settleInMs: -2 * HR });
  const cgNull = round({ provider: 'cryptogame', ref: 'S3', legs: [B(3 * HR)], settleInMs: null });
  const wait = round({ provider: 'elitehubz', ref: 'S4', legs: [B(MIN)] });
  const by = new Map(foldSupportProviderRounds([...eh, ...cg, ...cgNull, ...wait], NOW).map((r) => [r.key, r]));
  assert.equal(by.get(providerRoundKey(eh[0]))!.settledAt?.getTime(), eh[2].createdAt.getTime(), '多笔派彩的局没有以最后一笔为准');
  assert.equal(by.get(providerRoundKey(cg[0]))!.settledAt?.getTime(), cg[0].roundSettleTime!.getTime(), '沉默输局没有取预定结算时刻');
  assert.equal(by.get(providerRoundKey(cgNull[0]))!.settledAt, null, '没有任何时刻依据时编了一个结算时间');
  assert.equal(by.get(providerRoundKey(wait[0]))!.settledAt, null, '还在等的局给了结算时间');
});

test('B1 settledAt(T08 · D-286):BetNSettle 输局只有一行下注,结算时刻 = 那一行的落库时刻(它自己就是收尾)', () => {
  const bns = round({ provider: 'elitehubz', ref: 'S5', legs: [{ type: 'BET', amount: 500n, agoMs: 30 * HR, txRef: 'PRGM:S5:T5:19' }] });
  const got = foldSupportProviderRounds(bns, NOW)[0];
  assert.equal(got.statusKey, 'ROUND_LOSE', `BetNSettle 输局被判成 ${got.statusKey} —— AI 客服会跟玩家说「还在等」`);
  assert.equal(got.settledAt?.getTime(), bns[0].createdAt.getTime(),
    'BetNSettle 输局没有结算时刻 —— 下注行是锚也是收尾,收尾那一半被 else 分支吞掉了');
});

test('B1 状态词逐字等于后台三方局实际画出来的那句(逐档各钉一条)', () => {
  // 勘误(2026-09-15,D-272):本条原本逐字比 `STATUS_TAGS[k].text`(基础注册表,自研 / 三方共用)。
  // `ROUND_DRAW` 一档在三方局上要经 `roundTagText('provider', k)` 分流成「已结算」,不再逐字等于
  // `STATUS_TAGS.ROUND_DRAW.text`(那是自研的「已结算 · 平局」)。改成比对 `roundTagText('provider', k)`
  // 才是「AI 客服说的话」应该逐字相同的那个目标 —— 三方局在后台**实际画出来**的那一句,
  // 而不是那张不分来源的基础登记表。其余四档 `roundTagText` 原样透传,断言效果不变。
  const keys = Object.keys(PROVIDER_ROUND_STATUS_LABEL) as ProviderRoundStatusKey[];
  assert.equal(keys.length, 5, '前置断言:三方状态键表不是五档了');
  for (const k of keys) {
    const admin = roundTagText('provider', k);
    assert.equal(PROVIDER_ROUND_STATUS_LABEL[k], admin,
      `${k}:AI 客服说「${PROVIDER_ROUND_STATUS_LABEL[k]}」,后台三方局画的是「${admin}」`);
  }
});

test('B1 状态筛选:每个三方状态词都反解得回同一个键,且都在对外声明里', () => {
  for (const [k, label] of Object.entries(PROVIDER_ROUND_STATUS_LABEL)) {
    const p = orderStatusPredicate(label);
    assert.equal(p?.provider?.statusKey, k, `筛「${label}」三方那一支没有落到 ${k}`);
    assert.ok(STATUS_VALUES.orders.includes(label), `「${label}」没声明出去 —— AI 永远筛不到这一档`);
  }
  // 「已作废」只有自研有:三方整源跳过,否则一批三方局会按赢输漏进来。
  assert.equal(orderStatusPredicate('已作废')?.provider, null);
  // 「待结算」「已退款」只有三方有。
  assert.equal(orderStatusPredicate(STATUS_TAGS.ROUND_PENDING.text)?.rounds, null);
  assert.equal(orderStatusPredicate(STATUS_TAGS.ROUND_REFUNDED.text)?.rounds, null);
});

// ── B3 翻页按局 ─────────────────────────────────────────────────────────────

/** 内存版的扫描依赖,与服务层两条查询同一口径(键集降序 / 按局号取整局)。 */
function memDeps(all: readonly SupportProviderTxn[]): SupportRoundScanDeps & { calls: number } {
  const rk = (t: { createdAt: Date; id: string }): SupportCursor => ({ at: t.createdAt.getTime(), id: t.id });
  const bets = all.filter((t) => t.type === ANCHOR_TXN_TYPE).sort((a, b) => (keysetBefore(rk(a), rk(b)) ? 1 : -1));
  const deps = {
    calls: 0,
    async fetchBets(before: SupportCursor | null, take: number): Promise<SupportBetAnchorRow[]> {
      deps.calls += 1;
      return bets.filter((b) => !before || keysetBefore(rk(b), before)).slice(0, take);
    },
    async fetchRoundRows(bs: readonly SupportBetAnchorRow[]): Promise<SupportProviderTxn[]> {
      const refs = new Set(bs.map((b) => b.roundRef ?? b.txRef));
      return all.filter((t) => refs.has(t.roundRef ?? t.txRef));
    },
  };
  return deps;
}

/** 按服务层的做法翻完一整遍:每页凑 limit+1 局,游标取这一页最后一局的锚。 */
async function pageThrough(all: readonly SupportProviderTxn[], limit: number, batch: number,
  statusKey: ProviderRoundStatusKey | null = null): Promise<string[]> {
  const deps = memDeps(all);
  const seen: string[] = [];
  let cursor: SupportCursor | null = null;
  for (let guard = 0; guard < 100; guard++) {
    const { rounds, frontier } = await scanSupportProviderRounds(deps,
      { want: limit + 1, now: NOW, statusKey, cursor, batch, maxBatches: 1000 });
    assert.equal(frontier, null, '扫描上限给得足够大时不该停在半路');
    const page = rounds.slice(0, limit);
    seen.push(...page.map((r) => r.key));
    if (rounds.length <= limit) return seen;
    cursor = anchorKey(page[page.length - 1]);
  }
  throw new Error('翻了 100 页还没翻完 —— 游标没有前进');
}

function crossPageFixture(): { txns: SupportProviderTxn[]; multiKey: string; keysNewestFirst: string[] } {
  // MULTI 的两笔下注隔得很远:第二笔下注是**最新**的一行流水,第一笔是**最早**的。
  // 按「最后一笔流水」排或「扫到任意一笔就出」的写法,它会在第一页出现、游标越过中间那几局。
  const multi = round({ provider: 'elitehubz', ref: 'MULTI', legs: [B(10 * HR, 500n), B(MIN, 500n), L('WIN', 2000n, MIN / 2)] });
  const a = round({ provider: 'elitehubz', ref: 'A', legs: [B(8 * HR), L('WIN', 100n, 8 * HR - MIN)] });
  const b = round({ provider: 'cryptogame', ref: 'B', legs: [B(6 * HR)], settleInMs: -HR });
  const c = round({ provider: 'elitehubz', ref: 'C', legs: [B(4 * HR), B(3 * HR), L('REFUND', 2000n, 2 * HR)] });
  const d = round({ provider: 'elitehubz', ref: 'D', legs: [B(2 * HR)] });
  const txns = [...multi, ...a, ...b, ...c, ...d];
  const keysNewestFirst = [d, c, b, a, multi].map((r) => providerRoundKey(r[0])); // 按第一笔下注降序
  return { txns, multiKey: providerRoundKey(multi[0]), keysNewestFirst };
}

test('B3 一局的流水跨了好几页:这一局只出现一次、不被跳过,顺序与一次取完相同', async () => {
  const { txns, multiKey, keysNewestFirst } = crossPageFixture();
  // 批大小 1 / 2 / 3 让同一局的两笔下注落进不同的批;每页 1 / 2 / 3 局让局落在页边界上。
  for (const batch of [1, 2, 3, 50]) {
    for (const limit of [1, 2, 3, 10]) {
      const seen = await pageThrough(txns, limit, batch);
      const dup = seen.filter((k, i) => seen.indexOf(k) !== i);
      assert.deepEqual(dup, [], `批 ${batch} / 每页 ${limit}:同一局出现了两次 —— ${dup.join(', ')}`);
      const missing = keysNewestFirst.filter((k) => !seen.includes(k));
      assert.deepEqual(missing, [], `批 ${batch} / 每页 ${limit}:有局被跳过 —— ${missing.join(', ')}`);
      assert.deepEqual(seen, keysNewestFirst, `批 ${batch} / 每页 ${limit}:顺序不是按第一笔下注降序`);
    }
  }
  assert.equal(keysNewestFirst[keysNewestFirst.length - 1], multiKey, '前置:跨页的那一局应该排在最后(它的第一笔下注最早)');
});

test('B3 带状态筛选翻页:先筛后取,每页只出筛中的局,同样不重不漏', async () => {
  const { txns } = crossPageFixture();
  const truth = foldSupportProviderRounds(txns, NOW);
  for (const key of ['ROUND_WIN', 'ROUND_LOSE', 'ROUND_PENDING', 'ROUND_REFUNDED'] as const) {
    const want = truth.filter((r) => r.statusKey === key).map((r) => r.key);
    assert.ok(want.length > 0, `前置:夹具里没有 ${key} 的局,这一档的断言在空集上恒真`);
    for (const batch of [1, 2]) {
      const seen = await pageThrough(txns, 1, batch, key);
      assert.deepEqual(seen, want, `筛 ${key}、批 ${batch}:翻出来 [${seen.join(', ')}],应为 [${want.join(', ')}]`);
    }
  }
});

test('B3 扫描有上限:翻到上限还没凑够就停下并交出停在哪;从那里接着翻能翻到', async () => {
  const { txns } = crossPageFixture();
  const deps = memDeps(txns);
  // 只找「已退款」(C 那一局,第一笔下注在第 3–4 位),每批 1 笔、最多 1 批 → 第一轮必然凑不够。
  const first = await scanSupportProviderRounds(deps, { want: 2, now: NOW, statusKey: 'ROUND_REFUNDED', cursor: null, batch: 1, maxBatches: 1 });
  assert.equal(first.rounds.length, 0);
  assert.ok(first.frontier, '翻到上限还没凑够,却没有交出停在哪 —— 调用方会把「没看完」说成「没有」');
  let cursor: SupportCursor | null = first.frontier;
  let found: string[] = [];
  let hops = 0;
  while (cursor && hops < 20) {
    hops += 1;
    const r = await scanSupportProviderRounds(deps, { want: 2, now: NOW, statusKey: 'ROUND_REFUNDED', cursor, batch: 1, maxBatches: 1 });
    found = found.concat(r.rounds.map((x) => x.key));
    cursor = r.frontier;
  }
  assert.equal(found.length, 1, `从停下处接着翻,应恰好找到那一局已退款的,实际 ${found.length}`);
});

test('B3 停在半路时的合并翻页:比停下处更早的行这一页一律不给,游标从停下处接着翻', () => {
  const frontier: SupportCursor = { at: Date.parse('2026-05-15T08:00:00.000Z'), id: 'ptx_m' };
  const row = (iso: string, id: string) => ({ createdAt: iso, id });
  const newer = row('2026-05-15T09:00:00.000Z', 'r1');
  const older = row('2026-05-15T07:00:00.000Z', 'r2'); // 另一个来源的更早一行
  const r = pageAboveFrontier([[newer], [older]], 5, frontier);
  assert.deepEqual(r.rows.map((x) => x.id), ['r1'], '比三方停下处更早的行进了这一页 —— 下一页的游标会越过没看过的三方局');
  assert.equal(r.hasMore, true);
  assert.equal(r.nextCursor, Buffer.from(JSON.stringify(frontier), 'utf8').toString('base64url'), '放得下时游标没给停下处');
  // 放不下:游标给这一页最后一行(它比停下处新,中间那段下一页再给)。
  const full = pageAboveFrontier([[newer, row('2026-05-15T08:30:00.000Z', 'r3')]], 1, frontier);
  assert.deepEqual(full.rows.map((x) => x.id), ['r1']);
  assert.notEqual(full.nextCursor, r.nextCursor, '放不下时游标应落在这一页最后一行');
  // 一局都没对上:空页 + 还有更多 + 游标 —— 说的是「这一段没有,更早的还没看」,不是「没有」。
  const empty = pageAboveFrontier([[older]], 5, frontier);
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.hasMore, true, '空页没说还有更多 —— AI 会把「没看完」说成「没有」');
});

test('B4 单号查:报这一局的哪一笔下注都认到同一局;其余筛选落在锚上', () => {
  const rows = round({ provider: 'elitehubz', ref: 'ID', legs: [B(3 * HR), B(2 * HR), L('WIN', 5000n, HR)] });
  const anchor = rows[0];
  for (const bet of [rows[0], rows[1]]) {
    const r = supportRoundOfBet(rows, bet, NOW);
    assert.equal(r?.anchorId, anchor.id, `报 ${bet.id} 没有认到这一局(锚 ${anchor.id})`);
  }
  const r = supportRoundOfBet(rows, anchor, NOW)!;
  const base = { statusKey: null, from: null, to: null, cursor: null };
  assert.equal(supportRoundPasses(r, base), true);
  assert.equal(supportRoundPasses(r, { ...base, statusKey: 'ROUND_LOSE' }), false, '单号 + 状态是「并且」');
  assert.equal(supportRoundPasses(r, { ...base, from: new Date(anchor.createdAt.getTime() + 1) }), false, '时间窗没落在第一笔下注上');
  assert.equal(supportRoundPasses(r, { ...base, cursor: anchorKey(r) }), false, '游标上那一局又出现了一次');
});

// ── B5 不再读对方判结没结 ────────────────────────────────────────────────────

test('B5 AI 客服的三方判定路径里不再出现对方的结算时间', () => {
  // 勘误(2026-12-24,战役 v2-features T02):投注合并查询原样搬到 `src/lib/betRecords.ts`(与玩家页 /v2/bets 共用),下面三条随它改指新文件,判据没松。
  for (const f of ['src/lib/supportDataApi.ts', 'src/lib/betRecords.ts', 'src/lib/supportDataShape.ts']) {
    const code = codeOnly(read(f));
    assert.ok(code.length > 5000, `${f} 读空了 —— 守卫在空转`);
    assert.doesNotMatch(code, /\bsettleTime\b/, `${f} 的代码里又出现了 settleTime —— 那是对方拉单表的结算时间(D-111 已换源)`);
  }
});

test('B5 对方拉单表在 AI 客服里只剩「旧单号兼容」一个用途', () => {
  const src = read('src/lib/betRecords.ts');
  assert.doesNotMatch(codeOnly(read('src/lib/supportDataApi.ts')), /providerBetOrder/, 'supportDataApi.ts 自己又读了拉单表');
  const code = codeOnly(src);
  const hits = code.match(/providerBetOrder/g) ?? [];
  assert.equal(hits.length, 1, `拉单表在代码里出现了 ${hits.length} 次 —— 除了旧单号映射,它不许再被读`);
  const legacy = regionFrom(src, 'async function legacyBetOrderBet', '\n}\n', 'betRecords.ts 的 legacyBetOrderBet');
  assert.match(legacy, /prisma\.providerBetOrder\.findFirst\(/, '唯一那一处不在旧单号映射里');
  // 旧单号映射也只在这个玩家自己名下认(红线一)。
  assert.match(legacy, /where: \{ id, tenantId, userId \}/, '旧单号映射没带租户 + 用户双作用域');
  const scoped = regionFrom(src, 'async function findScopedBet', '\n}\n', 'betRecords.ts 的 findScopedBet');
  assert.match(scoped, /legacyBetOrderBet\(tenantId, userId, id\)/, '单号查没有接上旧单号兼容(D-133 ③)');
});

test('B5 AI 客服的折叠接的是后台那组判据,不是自己另写一份', () => {
  const src = read('src/lib/supportDataShape.ts');
  const fold = regionFrom(src, 'export function foldSupportProviderRounds', '\n/** 一局在翻页序里的位置',
    'supportDataShape.ts 的 foldSupportProviderRounds');
  // 逐个钉(纪律 ②⁷):合成一条的话,换掉其中一个照样绿。
  assert.match(fold, /groupProviderRounds\(txns/, '金额没走后台 SQL 的内存对照 groupProviderRounds');
  assert.match(fold, /foldPendingRounds\(txns/, '还在等吗没走平台悬单 / 后台「待结算」共用的 foldPendingRounds');
  assert.match(fold, /if \(closesRound\(t\)\)/, '结算时刻那一格没问 closesRound —— 那是第二份「有没有下文」判据(T08)');
  assert.match(fold, /roundStatusKey\(\{\s*source: 'provider'/, '状态键没走后台的 roundStatusKey');
  assert.match(fold, /providerRoundKey\(t\)/, '局键没走 providerRoundKey —— 手拼的键漏一段就会并局');
  const api = read('src/lib/betRecords.ts');
  const orders = regionFrom(api, 'async function queryOrders', '\n}\n', 'betRecords.ts 的 queryOrders');
  assert.match(orders, /queryProviderRounds\(/, 'queryOrders 的三方那一支没接到按局折叠');
});
