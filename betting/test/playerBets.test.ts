import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RequestCookies } from 'next/dist/compiled/@edge-runtime/cookies';
import {
  BET_PERIODS, BET_STATUSES, BET_TYPES, BETS_RETENTION_NOTE, betListView, capLines, CONTENT_MAX_CHARS, CONTENT_MAX_LINES,
  inhouseContent, legLine, listPageOf, orderLine, pickKey, plainText, profitOf, type BetListItem, type PlayerBetItem, type PlayerBetsPage,
} from '../src/lib/playerBetView';
import { createV2Loader, type V2ListState } from '../src/lib/v2/loader';
import { DETAIL_RETENTION_DAYS } from '../src/lib/detailRetention';
import { STATUS_VALUES, SUPPORT_SCAN_BATCH, SUPPORT_SCAN_MAX_BATCHES } from '../src/lib/supportDataShape';

/**
 * 玩家「投注记录」(战役 v2-features T02):`GET /api/account/bets` + 共用读函数 `betRecords.queryOrders`。
 *
 * 这里用一个**照着 where / orderBy / take 真去筛**的内存库跑真实的接口函数(含会话 → 玩家那一段)——
 * 去掉作用域、忽略扫描停点、去掉次级游标,对应那条就红。它替不了真库的是:字段引用、索引与耗时
 * (真库比对见 docs/campaigns/2026-12-24-v2-features/verify/T02/summary.md)。
 */

// ── 内存库 ────────────────────────────────────────────────────────────────────
type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};
const norm = (v: unknown) => (v instanceof Date ? v.getTime() : v ?? null) as never;
function cond(row: Row, v: unknown, want: unknown): boolean {
  if (want === null || typeof want !== 'object' || want instanceof Date) return norm(v) === norm(want);
  return Object.entries(want as Row).every(([op, x]) => {
    const r = norm(x && typeof x === 'object' && '__ref' in x ? row[(x as { __ref: string }).__ref] : x);
    const a = norm(v);
    switch (op) {
      case 'in': return (x as unknown[]).map(norm).includes(a);
      case 'notIn': return !(x as unknown[]).map(norm).includes(a);
      case 'equals': return a === r;
      case 'gt': return a > r;
      case 'gte': return a >= r;
      case 'lt': return a < r;
      case 'lte': return a <= r;
      default: throw new Error(`内存库不认得条件 ${op} —— 补上,别当成满足`);
    }
  });
}
function match(row: Row, where: Row = {}): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v === undefined) return true;
    if (k === 'AND') return ([] as Row[]).concat(v as Row[]).every((w) => match(row, w));
    if (k === 'OR') return (v as Row[]).some((w) => match(row, w));
    return cond(row, row[k], v);
  });
}
const queries: string[] = [];
const table = (name: string) => {
  const findMany = async (a: { where?: Row; orderBy?: Row | Row[]; take?: number } = {}) => {
    queries.push(name);
    const out = (db[name] ?? []).filter((r) => match(r, a.where));
    const by = ([] as Row[]).concat(a.orderBy ?? []).flatMap((o) => Object.entries(o));
    out.sort((x, y) => { for (const [c, d] of by) { const p = norm(x[c]), q = norm(y[c]); if (p !== q) return (p < q ? -1 : 1) * (d === 'desc' ? -1 : 1); } return 0; });
    return out.slice(0, a.take ?? Infinity);
  };
  const findFirst = async (a: Parameters<typeof findMany>[0]) => (await findMany(a))[0] ?? null;
  return { findMany, findFirst, findUnique: findFirst, fields: new Proxy({}, { get: (_t, c) => ({ __ref: c }) }) };
};
const tables = new Map<string, ReturnType<typeof table>>();
(globalThis as { prisma?: unknown }).prisma = new Proxy({}, {
  get: (_t, k) => (k === 'then' ? undefined : k === '$use' ? () => {} : tables.get(String(k)) ?? (tables.set(String(k), table(String(k))), tables.get(String(k)))),
});

// ── 夹具 ──────────────────────────────────────────────────────────────────────
const H = 3_600_000;
const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms);
let seq = 0;
const id = (p: string) => `${p}${String((seq += 7919) % 100003).padStart(6, '0')}`; // id 不随时间单调,次级序才有用武之地
const put = (t: string, r: Row) => { (db[t] ??= []).push(r); return r; };
const no = (tenantId: string, source: string, anchorKey: string) => put('roundNo', { tenantId, source, anchorKey, no: `261224${String(++seq).padStart(10, '0')}` });

function inhouse(t: string, u: string, ms: number, k: number) {
  const [status, bet, pay] = [['SETTLED', 1000n, 2500n], ['SETTLED', 1000n, 1000n], ['SETTLED', 1000n, 0n], ['VOID', 700n, 0n]][k % 4];
  const r = put('gameRound', { id: id('g'), tenantId: t, userId: u, game: k % 5 ? 'dice' : 'secret-code', currency: 'USD', betAmount: bet, payoutAmount: pay, status, params: { target: 50, direction: 'over' }, createdAt: ago(ms) });
  no(t, 'INHOUSE', r.id as string);
}
type Kind = 'pending' | 'win' | 'lose' | 'draw' | 'refund';
function provider(t: string, u: string, ms: number, kind: Kind, o: { gameCode?: string | null; roundInfo?: unknown; twice?: boolean } = {}) {
  const tx = id('RAWTX'), ref = `RAWREF${tx}`;
  const base = { provider: 'elitehubz', tenantId: t, userId: u, gameCode: o.gameCode === undefined ? 'eh:inner-code' : o.gameCode, roundRef: ref, currency: 'USD', journalEntryId: null, roundSettleTime: null };
  const bet = put('providerTransaction', { ...base, id: id('p'), txRef: tx, type: 'BET', amount: 500n, roundInfo: o.roundInfo ?? null, createdAt: ago(ms) });
  if (o.twice) put('providerTransaction', { ...base, id: id('p'), txRef: `${tx}-2`, type: 'BET', amount: 500n, roundInfo: null, createdAt: ago(ms - 1) });
  const total = o.twice ? 1000n : 500n;
  if (kind !== 'pending') put('providerTransaction', { ...base, id: id('p'), txRef: `${tx}-w`, type: kind === 'refund' ? 'REFUND' : 'WIN', amount: kind === 'win' ? 2234n : kind === 'lose' ? 0n : total, roundInfo: null, createdAt: ago(ms - 2) });
  return bet;
}
function lottery(t: string, u: string, ms: number, k: number) {
  const [status, draw, pay] = [['PENDING', 'open', 0n], ['WON', 'done', 9400n], ['LOST', 'done', 0n], ['DRAWN', 'done', 200n], ['VOIDED', 'void', 0n], ['VOIDED', 'rev', 9400n], ['CANCELED', 'open', 0n]][k % 7];
  put('lotteryBet', { id: id('l'), tenantId: t, userId: u, drawId: `${t}-${String(draw)}`, play: 'tema', option: '07', oddsMilli: 47000, amountCents: 200n, payoutCents: pay, currency: 'USD', status, groupId: null, createdAt: ago(ms), settledAt: null });
}
function minigame(t: string, u: string, ms: number, k: number) {
  put('miniGameRound', { id: id('m'), tenantId: t, userId: u, game: k % 2 ? 'chohan' : 'luckywheel', currency: 'USD', betAmount: 400n, payoutAmount: [0n, 400n, 900n][k % 3], params: k % 2 ? { side: 'odd' } : { tier: 'gold', times: 5 }, createdAt: ago(ms) });
}
const KINDS: Kind[] = ['pending', 'win', 'lose', 'draw', 'refund'];

let withRequest: (store: unknown, fn: () => Promise<Response>) => Promise<Response>;
let GET: (req: Request) => Promise<Response>;
let queryOrders: typeof import('../src/lib/betRecords').queryOrders;
let playerLib: typeof import('../src/lib/playerBets');

before(async () => {
  for (const [t, us] of [['tA', ['me', 'peer', 'capped', 'nobody']], ['tB', ['alien']]] as const) {
    const tenant = put('tenant', { id: t, slug: t, name: t, status: 'ACTIVE', config: { timezone: -300 } });
    for (const u of us) {
      put('user', { id: u, tenantId: t, username: u, role: 'PLAYER', status: 'ACTIVE', tenant });
      put('session', { id: `s-${u}`, userId: u, tokenHash: createHash('sha256').update(`tok-${u}`).digest('hex'), expiresAt: new Date(NOW + H), lastSeenAt: new Date(NOW) });
    }
    for (const [d, status] of [['open', 'OPEN'], ['done', 'SETTLED'], ['void', 'VOIDED'], ['rev', 'REVERSED']]) put('lotteryDraw', { id: `${t}-${d}`, tenantId: t, issue: `期${d}`, status });
  }
  // 我:四个来源共用同一串时刻,每 7 注同一毫秒 —— 同一毫秒里跨来源、跨页。
  const when = (i: number) => H + Math.floor(i / 7) * 5 * H;
  for (let i = 0; i < 24; i++) inhouse('tA', 'me', when(i), i);
  for (let i = 0; i < 25; i++) provider('tA', 'me', when(i), KINDS[i % 5], { twice: i % 6 === 0 });
  for (let i = 0; i < 14; i++) { lottery('tA', 'me', when(i), i); minigame('tA', 'me', when(i), i); }
  inhouse('tA', 'me', (DETAIL_RETENTION_DAYS + 3) * 24 * H, 0); // 保留期外,任何一档都不该出现
  for (const [t, u] of [['tA', 'peer'], ['tB', 'alien']]) { inhouse(t, u, 2 * H, 0); provider(t, u, 2 * H, 'win'); lottery(t, u, 2 * H, 1); minigame(t, u, 2 * H, 2); }
  // 扫描上限:最新的一段(比一次能翻的还多 50 局)全输,之前才有三方 / 自研各一局赢。
  const n = SUPPORT_SCAN_BATCH * SUPPORT_SCAN_MAX_BATCHES + 50;
  for (let i = 0; i < n; i++) provider('tA', 'capped', H + i * 1000, 'lose');
  provider('tA', 'capped', 100 * H, 'win'); inhouse('tA', 'capped', 101 * H, 0);

  // Next 的 `cookies()` 要在一次请求里才读得到:给它一份只装着会话 cookie 的请求上下文(Next 自己起服务时装的就是这个全局)。
  (globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
  const { requestAsyncStorage } = await import('next/dist/client/components/request-async-storage.external');
  withRequest = (store, fn) => requestAsyncStorage.run(store as never, fn);

  ({ queryOrders } = await import('../src/lib/betRecords'));
  playerLib = await import('../src/lib/playerBets');
  ({ GET } = await import('../src/app/api/account/bets/route'));
});

/** 带着某个玩家的会话打真实的接口函数。`who = null` = 没登录。 */
async function api(who: string | null, qs = ''): Promise<{ status: number; body: { ok: boolean; error?: string; data: PlayerBetsPage } }> {
  const headers = new Headers(who ? { cookie: `bs_session=tok-${who}` } : {});
  const store = { headers, cookies: new RequestCookies(headers), mutableCookies: new RequestCookies(headers), draftMode: {} };
  const res = await withRequest(store, () => GET(new Request(`http://x.test/api/account/bets${qs}`, { headers })));
  return { status: res.status, body: await res.json() };
}
/** 像页面那样一直翻到底(最多 `max` 页,防止翻页没推进时转圈)。 */
async function walk(who: string, params: Record<string, string> = {}, max = 40) {
  const items: PlayerBetItem[] = []; const pages: PlayerBetsPage[] = [];
  let cursor: string | null = null;
  do {
    assert.ok(pages.length < max, `翻了 ${max} 页还没到底 —— 游标没推进`);
    const { status, body } = await api(who, `?${new URLSearchParams({ ...params, ...(cursor ? { cursor } : {}) })}`);
    assert.equal(status, 200, body.error);
    pages.push(body.data); items.push(...body.data.items); cursor = body.data.next;
  } while (cursor);
  return { items, pages };
}
const ownIds = (u: string) => ['gameRound', 'lotteryBet', 'miniGameRound', 'providerTransaction'].flatMap((t) => db[t]
  .filter((r) => r.userId === u && (t !== 'providerTransaction' || (r.type === 'BET' && !String(r.txRef).endsWith('-2')))
    && (r.createdAt as Date).getTime() > NOW - DETAIL_RETENTION_DAYS * 24 * H).map((r) => r.id as string));

// ── ① 隔离 ────────────────────────────────────────────────────────────────────

test('隔离:没登录 401,一条都不给', async () => {
  const r = await api(null);
  assert.equal(r.status, 401);
  assert.equal(r.body.data, undefined);
});
for (const [who, label] of [['peer', '同租户另一个玩家'], ['alien', '另一个租户的玩家']] as const) {
  test(`隔离:${label}只看得到自己的 4 注`, async () => {
    const { status, body } = await api(who);
    assert.equal(status, 200);
    const own = ownIds(who);
    assert.deepEqual(body.data.items.filter((x) => !own.includes(x.id)).map((x) => x.id), [], `${label}看到了别人的注`);
    assert.deepEqual(body.data.items.map((x) => x.id).sort(), own.sort(), `${label}少了自己的注`);
  });
}
test('隔离:地址里伪造 userId / tenantId 不改变结果', async () => {
  const plain = await api('peer');
  const forged = await api('peer', '?userId=me&tenantId=tB&user=me&tenant=tB');
  assert.equal(plain.body.data.items.length, 4);
  assert.deepEqual(forged.body, plain.body);
});

// ── ③ 翻页 ────────────────────────────────────────────────────────────────────

test('翻页:四种注混排、大量同一毫秒,翻到底不重不漏,每页 20 条', async () => {
  const { items, pages } = await walk('me');
  const want = ownIds('me');
  assert.equal(want.length, 24 + 25 + 14 + 14);
  const got = items.map((x) => x.id);
  assert.deepEqual(got.filter((x, i) => got.indexOf(x) !== i), [], '翻页给重了');
  assert.deepEqual(want.filter((x) => !got.includes(x)), [], '翻页漏了注(同一毫秒的那几注最容易漏)');
  assert.deepEqual(pages.map((p) => p.items.length), [20, 20, 20, 17]);
  assert.ok(items.every((x, i) => i === 0 || items[i - 1].createdAt >= x.createdAt), '没按时间从新到旧');
  assert.ok(pages.every((p) => p.scannedTo === null), '没碰到扫描上限却说「没查完」');
});
test('筛选:每个类型只出那一种;每个状态档不串、加起来等于全部', async () => {
  for (const [type, n] of [['inhouse', 24], ['provider', 25], ['lottery', 14], ['minigame', 14]] as const) assert.equal((await walk('me', { type })).items.length, n, type);
  let sum = 0;
  for (const { v } of BET_STATUSES.slice(1)) {
    const { items } = await walk('me', { status: v });
    assert.ok(items.length > 0, `夹具里没有「${v}」—— 这一档在空转`);
    assert.ok(items.every((x) => x.group === v), `「${v}」里混进了 ${items.find((x) => x.group !== v)?.status}`);
    sum += items.length;
  }
  assert.equal(sum, 77);
});
test('参数认不得(筛选值 / 坏游标)回 400,不悄悄当成「全部」或第一页', async () => {
  const cur = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  for (const qs of ['?type=abc', '?status=WON', '?days=365', '?cursor=xx', `?cursor=${cur({ at: 9e15, id: 'a' })}`, `?cursor=${cur({ at: 1.5, id: 'a' })}`, `?cursor=${cur({ at: 1, id: 'a\u0000' })}`]) {
    assert.equal((await api('me', qs)).status, 400, qs);
  }
});

// ── ④ 三方翻到扫描上限 ─────────────────────────────────────────────────────────

test('扫描上限:先给空的一页并说清查到哪,接着翻能看到上限之后的注', async () => {
  const { items, pages } = await walk('capped', { status: 'win' });
  assert.equal(pages[0].items.length, 0, '第一页不是空的 —— 扫描停点被忽略、更早的注越过了没看过的三方局(或夹具没压到上限)');
  assert.ok(pages[0].next && pages[0].scannedTo, '空页却没给「接着翻」或没说查到哪');
  assert.equal(items.length, 2, '上限之后的注(三方 1 + 自研 1)没都出来');
});

/** 页面那一侧:真实的取数状态机 + 真实的列表口径。 */
async function openPage(load: (c: string | null) => Promise<PlayerBetsPage>) {
  let s: V2ListState<BetListItem> | null = null;
  const loader = createV2Loader<BetListItem, string>((x) => { s = x; });
  await loader.open(async (c) => ({ ok: true, data: listPageOf(await load(c)) }));
  return { loader, view: () => ({ ...betListView(s!.items, s!.hasMore), hasMore: s!.hasMore }) };
}
test('扫描上限(页面口径):空的一页不说「没有记录」,加载更多之后占位消失、注出现', async () => {
  const { loader, view } = await openPage(async (c) => (await api('capped', `?status=win${c ? `&cursor=${c}` : ''}`)).body.data);
  assert.equal(view().empty, false, '后面还有却说「没有记录」');
  assert.ok(view().scannedTo && view().hasMore, '没告诉玩家查到哪 / 不能接着翻');
  await loader.more();
  assert.deepEqual([view().bets.length, view().scannedTo, view().hasMore], [2, null, false]);
});
test('一注都没有的玩家:真的到底了才说「没有记录」', async () => {
  const { view } = await openPage(async (c) => (await api('nobody', c ? `?cursor=${c}` : '')).body.data);
  assert.deepEqual(view(), { bets: [], scannedTo: null, empty: true, hasMore: false });
});
test('占位只在停在末尾时画;已满的一页(停在自己最后一行)不提', () => {
  const b = { id: 'b1' } as PlayerBetItem;
  const p = listPageOf({ items: [b], next: 'c1', scannedTo: '2026-12-01T00:00:00.000Z' });
  assert.equal(p.items.length, 2);
  assert.equal(betListView([...p.items, { id: 'b2' } as PlayerBetItem], true).scannedTo, null);
  assert.equal(listPageOf({ items: [b], next: 'c1', scannedTo: null }).items.length, 1);
});

// ── ⑤ 与 AI 客服同一份 ─────────────────────────────────────────────────────────

test('同一注在玩家页与 AI 客服:投注额 / 派彩 / 状态 / 注单号 / 时间相等;小游戏只有玩家页有', async () => {
  const support = new Map<string, Row>(); let cursor: string | undefined;
  do {
    const { body } = await queryOrders('tA', 'me', 10, { dateFrom: ago(DETAIL_RETENTION_DAYS * 24 * H).toISOString(), ...(cursor ? { cursor } : {}) });
    for (const r of body.rows) support.set(r.id, r as unknown as Row);
    cursor = body.nextCursor;
  } while (cursor);
  const { items } = await walk('me');
  assert.equal(support.size, 24 + 25 + 14, 'AI 客服那边多了或少了来源(它不该有小游戏)');
  for (const x of items) {
    const y = support.get(x.id);
    if (!y) { assert.ok(db.miniGameRound.some((r) => r.id === x.id), `${x.id} 只有玩家页有,却不是小游戏`); continue; }
    assert.deepEqual([x.amount, x.payout, x.status, x.roundNo, x.createdAt], [y.amount, y.payout, y.status, y.roundNo ?? null, y.createdAt]);
  }
});
test('AI 客服不传来源:返回里没有多出的键,也不查小游戏那张表', async () => {
  queries.length = 0;
  const { body } = await queryOrders('tA', 'me', 10, {});
  assert.deepEqual(Object.keys(body), ['rows', 'hasMore', 'nextCursor']);
  assert.ok(queries.includes('gameRound') && !queries.includes('miniGameRound'));
  const keys = new Set(['id', 'product', 'amount', 'currency', 'status', 'createdAt', 'settledAt', 'payout', 'roundNo']);
  for (const r of body.rows) for (const k of Object.keys(r)) assert.ok(keys.has(k), `AI 客服的行多了 ${k}`);
});
test('每个状态词恰好归一档;不认识的词不硬归', () => {
  const groups = new Set(STATUS_VALUES.orders.map((l) => { const g = playerLib.betGroupOf(l); assert.ok(g, `「${l}」没归到任何一档`); return g; }));
  assert.deepEqual([...groups].sort(), BET_STATUSES.slice(1).map((x) => x.v).sort());
  assert.equal(playerLib.betGroupOf('状态未知'), null);
});

// ── 出参:玩家看得懂,不露内部名 ───────────────────────────────────────────────

test('出参只有这些键;游戏码、供应商内部名、对方单号、内部 id 都不出去', async () => {
  const { items, pages } = await walk('me');
  for (const p of pages) assert.deepEqual(Object.keys(p).sort(), ['items', 'next', 'scannedTo']);
  for (const x of items) assert.deepEqual(Object.keys(x).sort(), ['amount', 'content', 'createdAt', 'game', 'group', 'id', 'maker', 'payout', 'profit', 'roundNo', 'status']);
  const text = JSON.stringify(items);
  for (const bad of ['eh:', 'inner-code', 'secret-code', 'elitehubz', 'RAWTX', 'RAWREF', 'tA']) assert.ok(!text.includes(bad), `出参里有 ${bad}`);
  // 目录里查不到的游戏:给分类名,不给码。
  assert.ok(items.some((x) => x.game === '第三方游戏') && items.some((x) => x.game === '原创游戏'));
});
test('厂商名:登记名优先,其次目录里的厂商名;网关的内部名不算', () => {
  const v = (vendorCode: string | null, vendorName: string | null, provider = 'elitehubz') => playerLib.vendorLabel({ provider, vendorCode, vendorName });
  assert.equal(v('PT', 'x'), 'Playtech');
  assert.equal(v('ZZ', '某厂'), '某厂');
  assert.equal(v(null, null), null, '露出了聚合网关');
  assert.equal(v(null, null, 'cryptogame'), '加密指数');
});
test('补名字与内容的每条查询都带租户 + 玩家作用域', () => {
  const src = readFileSync('src/lib/playerBets.ts', 'utf8');
  const finds = [...src.matchAll(/prisma\.(gameRound|lotteryBet|miniGameRound|providerTransaction|providerBetOrder)\.findMany\(\{\s*where: \{([^\n]*)/g)];
  assert.equal(finds.length, 6, `认出 ${finds.length} 条 —— 加了查询要一起钉`);
  for (const m of finds) assert.match(m[2], /tenantId, userId/, `${m[1]} 那条没带作用域`);
  assert.doesNotMatch(src, /\.(create|createMany|update|updateMany|delete|deleteMany|upsert)\(/, '这条路必须只读');
});

// ── 纯口径 ────────────────────────────────────────────────────────────────────

test('盈亏:派彩 − 投注;没结算、或派彩被记 0 的退款 / 作废不写数', () => {
  assert.equal(profitOf('10.00', '25.50', 'win', true), '15.50');
  assert.equal(profitOf('10.00', '3.25', 'lose', true), '-6.75');
  assert.equal(profitOf('10.00', '10.00', 'even', true), '0.00');
  assert.equal(profitOf('10.00', '0.00', 'pending', false), null);
  assert.equal(profitOf('10.00', '0.00', 'refund', true), null, '本金已退回,却写成亏 10');
  assert.equal(profitOf('10.00', '10.00', 'refund', false), '0.00');
  assert.equal(profitOf('10.00', '0.00', null, false), null);
});
test('外部文字:去控制符 / 零宽 / 反向书写符,并空白,超长截断', () => {
  assert.equal(plainText('a\u202Eb\u200B\n\t c\u0000'), 'a b c');
  const long = plainText('长'.repeat(500))!;
  assert.equal([...long].length, CONTENT_MAX_CHARS);
  assert.ok(long.endsWith('…'));
  assert.equal(plainText('\u200B \n'), null);
  assert.equal(plainText(null), null);
});
test('投注内容:一注一行;对局链接不显示;太多注只列前几条并说清几注', () => {
  const leg = { match: null, betType: null, selection: null, oddsType: null, odds: null, betPerLine: null, lines: null };
  assert.equal(legLine({ ...leg, match: 'https://v.example/a', betType: 'Banker', odds: '1.95' }), 'Banker · 赔率 1.95');
  assert.equal(legLine({ ...leg, match: 'A vs B', selection: 'A' }), 'A vs B · A');
  assert.equal(legLine({ ...leg, match: 'https://v.example/a' }), null);
  assert.equal(orderLine({ betType: '直注', betValue: '17', odds: '35' }), '直注 · 17 · 赔率 35');
  assert.equal(orderLine({ betType: null, betValue: null, odds: '35' }), null);
  const many = capLines(Array.from({ length: 30 }, (_, i) => `${i}`));
  assert.equal(many.length, CONTENT_MAX_LINES + 1);
  assert.equal(many[many.length - 1], '等 30 注');
  assert.deepEqual(inhouseContent('dice', { target: 50, direction: 'under' }), ['点数小于 50']);
  assert.deepEqual(inhouseContent('coinflip', { side: 'constructor' }), []);
  assert.deepEqual(inhouseContent('dice', null), []);
  assert.deepEqual(playerLib.minigameContent('chohan', { side: 'even' }), ['押双']);
  assert.deepEqual(playerLib.minigameContent('luckywheel', { tier: 'gold', times: 5 }), ['黄金转盘 · 5 抽']);
});
test('时间窗:近 7 / 30 天按租户时区的自然日(含今天),最长一档就是保留期;页脚数字来自常量', () => {
  const now = new Date('2026-12-24T03:00:00.000Z'); // UTC-5 还是 23 日
  assert.equal(playerLib.betsFrom('7', now, -300).toISOString(), '2026-12-17T05:00:00.000Z');
  assert.equal(playerLib.betsFrom('30', now, -300).toISOString(), '2026-11-24T05:00:00.000Z');
  assert.equal(now.getTime() - playerLib.betsFrom(String(DETAIL_RETENTION_DAYS), now, -300).getTime(), DETAIL_RETENTION_DAYS * 24 * H);
  assert.ok(BETS_RETENTION_NOTE.includes(String(DETAIL_RETENTION_DAYS)));
  assert.equal(pickKey(BET_PERIODS, null, '30'), '30');
  assert.equal(pickKey(BET_TYPES, 'nope', 'all'), null);
});
