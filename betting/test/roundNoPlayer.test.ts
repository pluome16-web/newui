import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyWalletRow, resolveWalletRefs, type WalletRefDb, type WalletRefRow, type WalletRef } from '../src/lib/walletRoundNo';
import { refCellOf } from '../src/app/(member)/wallet/WalletClient';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import { formatRoundNo } from '../src/lib/roundNoSpec';
import { fnBody, regionFrom } from './sliceAt';

/**
 * 玩家端露出注单号(战役「注单编号与状态」T07,PRD §3.5 · D-131 / D-134 / D-135)。
 *
 * 前半是**判定口径**:喂一个会记账的内存假库跑 `resolveWalletRefs`(纪律 ②ˣ —— 口径用行为钉,不 grep)。
 * 真库那一半(号真的落进登记表、老行回填后解析得出来)在 `scripts/e2e-roundno-player.ts`。
 * 后半是**接线**:号从引擎带到接口、从接口带到结算条;钱包流水两个屏宽落点各钉一条(纪律 ②⁷)。
 */

// ── 假库:只模拟本模块用到的 findMany 形状,并记下每一次的 where ─────────────────

type Where = Record<string, unknown>;
const matches = (row: Record<string, unknown>, where: Where) =>
  Object.entries(where).every(([k, cond]) => (
    cond !== null && typeof cond === 'object' && 'in' in (cond as object)
      ? (cond as { in: unknown[] }).in.includes(row[k])
      : row[k] === cond
  ));

class FakeTable<T extends Record<string, unknown>> {
  calls: Where[] = [];
  constructor(public rows: T[]) {}
  findMany = async (args: { where: Where; orderBy?: { createdAt?: 'asc' | 'desc' } }) => {
    this.calls.push(args.where);
    const out = this.rows.filter((r) => matches(r, args.where));
    if (args.orderBy?.createdAt === 'asc') out.sort((a, b) => (a.createdAt as Date).getTime() - (b.createdAt as Date).getTime());
    return out;
  };
}

const T = 't-a';
const U = 'u-self';
const U2 = 'u-other';
const T2 = 't-b';
const CG = 'cryptogame';
const EH = 'elitehubz';
const at = (ms: number) => new Date(Date.UTC(2026, 8, 11, 8, 0, 0) + ms);
const DAY = 86_400_000;

const cgBet = { provider: CG, tenantId: T, userId: U, gameCode: 'cg:x', roundRef: 'R1', txRef: 'B1', type: 'BET', referenceTxRef: null, refundsTxRef: null, journalEntryId: 'j-cgbet', createdAt: at(0) };
const KEY_CG = providerRoundKey(cgBet);

function world() {
  const gameRound = new FakeTable([
    { id: 'g-legacy', tenantId: T, userId: U, game: 'dice', nonce: 3, createdAt: at(2) },
    // 种子轮换把 nonce 清零过:同一个玩家、同一个 (游戏, nonce) 五天前还有一局 —— 不许挑它。
    { id: 'g-rotated', tenantId: T, userId: U, game: 'dice', nonce: 3, createdAt: at(-5 * DAY) },
    // 同租户另一个玩家,同一个 (游戏, nonce),时刻还**更近** —— 少了玩家条件就会挑中它。
    { id: 'g-other-user', tenantId: T, userId: U2, game: 'dice', nonce: 3, createdAt: at(0) },
  ]);
  const providerTransaction = new FakeTable([
    cgBet,
    { ...cgBet, type: 'WIN', txRef: 'W1', referenceTxRef: 'B1', journalEntryId: 'j-cgwin', createdAt: at(10) },
    // 派彩没带局号(cryptogame 落成空串):只能顺 referenceTxRef 找回原注再算局键(D-134 ①)。
    { ...cgBet, type: 'WIN', roundRef: '', txRef: 'W2', referenceTxRef: 'B1', journalEntryId: 'j-cgwin2', createdAt: at(20) },
    // EliteHubz 无锚入账:没有下注,不是注单,登记表里没有号(D-124)。
    { provider: EH, tenantId: T, userId: U, gameCode: null, roundRef: null, txRef: 'E1', type: 'CREDIT', referenceTxRef: null, refundsTxRef: null, journalEntryId: 'j-eh', createdAt: at(30) },
  ]);
  const lotteryBet = new FakeTable([
    { id: 'bet9', tenantId: T, userId: U, groupId: 'grp-1' },
    { id: 'bet10', tenantId: T, userId: U, groupId: null },
  ]);
  const lotteryDraw = new FakeTable([{ id: 'd2', tenantId: T, issue: '2026-077' }]);
  const roundNo = new FakeTable([
    { no: '2609110000000001', tenantId: T, source: 'INHOUSE', anchorKey: 'g-legacy', userId: U },
    { no: '2609060000000002', tenantId: T, source: 'INHOUSE', anchorKey: 'g-rotated', userId: U },
    { no: '2609110000000003', tenantId: T, source: 'INHOUSE', anchorKey: 'g-other-user', userId: U2 },
    // 另一个租户里恰好有同一个锚:号全平台唯一、锚只在租户内唯一 —— 这一行必须查不到。
    { no: '2609110000000009', tenantId: T2, source: 'INHOUSE', anchorKey: 'g-legacy', userId: 'u-t2' },
    { no: '2609110000000004', tenantId: T, source: 'PROVIDER', anchorKey: KEY_CG, userId: U },
    { no: '2609110000000005', tenantId: T, source: 'LOTTERY', anchorKey: 'grp-1', userId: U },
    { no: '2609110000000006', tenantId: T, source: 'LOTTERY', anchorKey: 'bet:bet10', userId: U },
  ]);
  const db = { gameRound, providerTransaction, lotteryBet, lotteryDraw, roundNo };
  return { db, tables: db, fake: db as unknown as WalletRefDb };
}

let seq = 0;
const row = (p: Partial<WalletRefRow>): WalletRefRow => ({
  id: `p${++seq}`, journalEntryId: `j${seq}`, createdAt: at(0), type: 'ADJUSTMENT', reference: null, metadata: {},
  withdrawalId: null, depositOrderId: null, ...p,
});

const ROWS = {
  inhouseNew: row({ type: 'BET', reference: '2609111234567890', metadata: { game: 'dice', nonce: 5 } }),
  inhouseLegacy: row({ type: 'PAYOUT', reference: `dice:${U}:3`, metadata: { game: 'dice', nonce: 3 }, createdAt: at(1) }),
  inhouseOrphan: row({ type: 'BET', reference: `dice:${U}:99`, metadata: { game: 'dice', nonce: 99 } }),
  cgBet: row({ type: 'BET', journalEntryId: 'j-cgbet', reference: 'B1', metadata: { provider: CG, game: 'cg:x', roundRef: 'R1' } }),
  cgWin: row({ type: 'PAYOUT', journalEntryId: 'j-cgwin', reference: 'W1', metadata: { provider: CG, game: 'cg:x', roundRef: 'R1', referenceTxRef: 'B1' } }),
  cgWinNoRound: row({ type: 'PAYOUT', journalEntryId: 'j-cgwin2', reference: 'W2', metadata: { provider: CG, game: 'cg:x', roundRef: '', referenceTxRef: 'B1' } }),
  ehCredit: row({ type: 'ADJUSTMENT', journalEntryId: 'j-eh', reference: 'E1', metadata: { provider: EH, direction: 'credit' } }),
  lotBet: row({ type: 'BET', reference: 'lottery:d1:grp-1', metadata: { reason: 'lottery_bet', game: 'hk6', drawId: 'd1', groupId: 'grp-1' } }),
  lotCancel: row({ type: 'PAYOUT', reference: 'lottery-cancel:bet9', metadata: { reason: 'lottery_cancel', betId: 'bet9', drawId: 'd1' } }),
  lotCancelNoGroup: row({ type: 'PAYOUT', reference: 'lottery-cancel:bet10', metadata: { reason: 'lottery_cancel', betId: 'bet10', drawId: 'd1' } }),
  lotWin: row({ type: 'PAYOUT', reference: `lottery-win:d1:${U}`, metadata: { reason: 'lottery_win', drawId: 'd1', issue: '2026-076' } }),
  lotVoidNoIssue: row({ type: 'PAYOUT', reference: `lottery-void:d2:${U}`, metadata: { reason: 'lottery_void', drawId: 'd2' } }),
  deposit: row({ type: 'DEPOSIT', reference: 'dep-1', depositOrderId: 'dep-1' }),
  withdrawal: row({ type: 'WITHDRAWAL', reference: 'wd-1', withdrawalId: 'wd-1' }),
  other: row({ type: 'ADJUSTMENT', reference: 'referral-reverse:e1', metadata: { reason: 'referral_reverse' } }),
};

async function resolveAll(): Promise<{ out: Map<string, WalletRef>; tables: ReturnType<typeof world>['tables'] }> {
  const w = world();
  const out = await resolveWalletRefs(w.fake, { tenantId: T, userId: U }, Object.values(ROWS));
  return { out, tables: w.tables };
}
const of = (out: Map<string, WalletRef>, r: WalletRefRow) => out.get(r.id);

// ── B3 逐来源各一条(纪律 ②⁷:一条断言盖多个来源,少一个照样绿)────────────────

test('B3 自研新行:reference 本身就是注单号', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.inhouseNew), { kind: 'round', value: '2609111234567890' });
});

test('B3 自研老行:按 (游戏, nonce) + 当前玩家找回那一局,取时刻最近的那局(种子轮换会让 nonce 重复)', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.inhouseLegacy), { kind: 'round', value: '2609110000000001' },
    '老行解析到了别的局 —— 可能挑了轮换前的旧局,或者挑了同租户别的玩家那一局');
});

test('B3 自研老行找不到局:编号未分配,不回退成那串旧 reference', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.inhouseOrphan), { kind: 'unassigned', value: null });
});

test('B3 三方下注:按分录 id 对回三方交易表,再用 providerRoundKey 查号', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.cgBet), { kind: 'round', value: '2609110000000004' });
});

test('B3 三方派彩(有局号):与下注同一个号', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.cgWin), { kind: 'round', value: '2609110000000004' });
});

test('B3 三方派彩(无局号):顺 referenceTxRef 找回原注再算局键(D-134 ①)', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.cgWinNoRound), { kind: 'round', value: '2609110000000004' },
    '无局号的派彩没解析出号 —— 局键是从派彩行自己(局号为空)算的,而不是从它回指的原注算的');
});

test('B3 三方无锚入账(没有下注):编号未分配', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.ehCredit), { kind: 'unassigned', value: null });
});

test('B3 六合彩下注:reference 里的组 id 就是锚', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.lotBet), { kind: 'round', value: '2609110000000005' });
});

test('B3 六合彩撤单:按那一注找回组锚(与下注同号)', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.lotCancel), { kind: 'round', value: '2609110000000005' });
});

test('B3 六合彩撤单(无组老注):一注一个锚 bet:<注单 id>', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.lotCancelNoGroup), { kind: 'round', value: '2609110000000006' });
});

test('B3 六合彩按期汇总的中奖行:显示期号(D-135)', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.lotWin), { kind: 'issue', value: '2026-076' });
});

test('B3 六合彩汇总行缺期号:按期次补查(同租户)', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.lotVoidNoIssue), { kind: 'issue', value: '2026-077' });
});

test('B3 充值 / 提现照旧:订单号,不叫注单号', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.deposit), { kind: 'deposit', value: 'dep-1' });
  assert.deepEqual(of(out, ROWS.withdrawal), { kind: 'withdrawal', value: 'wd-1' });
});

test('B3 其余行(奖励 / 调整)与改动前一样,显示分录上的关联号', async () => {
  const { out } = await resolveAll();
  assert.deepEqual(of(out, ROWS.other), { kind: 'other', value: 'referral-reverse:e1' });
});

test('分类:三方交易号恰好是 16 位数字时,不许被当成自研注单号', () => {
  const r = row({ type: 'BET', reference: '2609111234567890', metadata: { provider: CG, game: 'cg:x', roundRef: 'R1' } });
  assert.equal(classifyWalletRow(r).line, 'provider');
});

// ── B4 规模:一页的查询次数固定 ─────────────────────────────────────────────

function pageOf(n: number): WalletRefRow[] {
  const kinds = Object.values(ROWS);
  return Array.from({ length: n }, (_, i) => ({ ...kinds[i % kinds.length], id: `pg${i}` }));
}
const totalCalls = (t: ReturnType<typeof world>['tables']) =>
  Object.values(t).reduce((s, x) => s + x.calls.length, 0);

test('B4 一页的查询次数固定,不随行数增长(每种行各 1 条 与 各 6 条 一样多,且不超过 8 次)', async () => {
  // 两页都必须含**每一种**行 —— 少一种,那条线本来就不查,次数差异就不是「逐行查」造成的了。
  const kinds = Object.values(ROWS).length;
  const small = world();
  await resolveWalletRefs(small.fake, { tenantId: T, userId: U }, pageOf(kinds));
  const big = world();
  await resolveWalletRefs(big.fake, { tenantId: T, userId: U }, pageOf(kinds * 6));
  const a = totalCalls(small.tables);
  const b = totalCalls(big.tables);
  assert.equal(b, a, `一页 ${kinds * 6} 行查了 ${b} 次,${kinds} 行查了 ${a} 次 —— 查号变成了逐行查`);
  assert.equal(a, 8, `每条线各一次应当恰好 8 次(自研老局 1 · 三方 2 · 撤单 1 · 期次 1 · 查号 3),实际 ${a}`);
});

test('B4 一页里只有充值 / 提现时,一次查询都不发', async () => {
  const w = world();
  await resolveWalletRefs(w.fake, { tenantId: T, userId: U }, [ROWS.deposit, ROWS.withdrawal, ROWS.other]);
  assert.equal(totalCalls(w.tables), 0);
});

// ── B5 隔离:租户 + 玩家双作用域 ──────────────────────────────────────────────

test('B5 每一次查业务表都带租户 + 玩家(期次只带租户,登记表经查号层只带租户)', async () => {
  const { tables } = await resolveAll();
  for (const name of ['gameRound', 'providerTransaction', 'lotteryBet'] as const) {
    assert.ok(tables[name].calls.length > 0, `前置断言:${name} 一次都没被查 —— 用例没走到它`);
    for (const w of tables[name].calls) {
      assert.equal(w.tenantId, T, `${name} 的查询没带租户`);
      assert.equal(w.userId, U, `${name} 的查询没带玩家 —— 同租户别的玩家那一局会被当成他的`);
    }
  }
  for (const name of ['lotteryDraw', 'roundNo'] as const) {
    assert.ok(tables[name].calls.length > 0, `前置断言:${name} 一次都没被查`);
    for (const w of tables[name].calls) assert.equal(w.tenantId, T, `${name} 的查询没带租户`);
  }
});

test('B5 别的玩家 / 别的租户同锚的号不会出现在这一页', async () => {
  const { out } = await resolveAll();
  const values = [...out.values()].map((r) => r.value);
  assert.ok(!values.includes('2609110000000003'), '出现了同租户别的玩家那一局的号');
  assert.ok(!values.includes('2609110000000009'), '出现了别的租户同锚的号');
});

test('缺作用域直接抛,不许退化成不带玩家的查询', async () => {
  const w = world();
  await assert.rejects(resolveWalletRefs(w.fake, { tenantId: T, userId: '' }, [ROWS.inhouseLegacy]), TypeError);
});

// ── B6 不露内部 id ───────────────────────────────────────────────────────────

test('B6 解析结果里没有内部用户 id,也没有 {游戏}:{用户}:{nonce} / lottery-win:… 这种原串', async () => {
  const { out } = await resolveAll();
  const blob = JSON.stringify([...out.values()]);
  assert.ok(!blob.includes(U), `解析结果带出了内部用户 id:${blob}`);
  assert.doesNotMatch(blob, /lottery-(win|draw|void|reverse):/);
  assert.doesNotMatch(blob, /"[a-z]+:[^"]*:\d+"/, '自研老行的原串被带了出来');
});

// ── 页面那一格:每种编号自带名字(一列里混着四种号,玩家要分得清)───────────────

test('编号那一格:注单号带分隔符、提现 / 充值单号各叫各的、期号、编号未分配', () => {
  assert.deepEqual(refCellOf({ refKind: 'round', refValue: '2609081234567890' }),
    { label: '注单号', text: '260908-1234567890', copy: '260908-1234567890' });
  assert.deepEqual(refCellOf({ refKind: 'withdrawal', refValue: 'wd-1' }), { label: '提现单号', text: 'wd-1', copy: 'wd-1' });
  assert.deepEqual(refCellOf({ refKind: 'deposit', refValue: 'dep-1' }), { label: '充值单号', text: 'dep-1', copy: 'dep-1' });
  assert.deepEqual(refCellOf({ refKind: 'issue', refValue: '2026-076' }), { label: null, text: '第 2026-076 期', copy: null });
  assert.deepEqual(refCellOf({ refKind: 'unassigned', refValue: null }), { label: null, text: '编号未分配', copy: null });
  assert.equal(refCellOf({ refKind: 'round', refValue: null })?.text, '编号未分配', '注单号那一档没有值时不许空着');
  for (const k of ['withdrawal', 'deposit', 'other'] as const) {
    assert.notEqual(refCellOf({ refKind: k, refValue: 'x' })?.label, '注单号', `${k} 被叫成了注单号`);
  }
});

// ── 接线(源码守卫;过滤注释行,按函数 / 区块定位)──────────────────────────────

const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const src = (f: string) => strip(readFileSync(f, 'utf8'));

test('引擎:两行记账的 reference 都是这一局的注单号,幂等键按种子承诺 + nonce 编,号随结果带出', () => {
  const f = 'src/games/engine.ts';
  const body = fnBody(src(f), 'playGame', '引擎接线');
  assert.match(body, /const roundNo = await ensureRoundNo\(tx,/, '发出的号没有被接住');
  const refs = body.match(/reference: [^,\n]+/g) ?? [];
  assert.deepEqual(refs, ['reference: roundNo', 'reference: roundNo'],
    `下注 / 派彩两行的 reference 必须都是注单号(PRD §3.5),实际 ${JSON.stringify(refs)}`);
  // 幂等键是防重复记账的锚。键的**形状** 2026-09-11 改过 —— 这是需求变更,不是为了让守卫变绿:
  // T07 合入时是 `{游戏}:{玩家}:{nonce}`,而轮换种子会把 nonce 清零,回到玩过的游戏就撞上
  // 轮换前那一局的键 → 整局回滚 + HTTP 500。PO 定改成 `{游戏}:{服务器种子承诺}:{nonce}`
  //(nonce 语义不动)。**行为**由 `scripts/e2e-seed-rotate.ts` 在真库上钉,这里只钉字面。
  assert.ok(body.includes('idempotencyKey: `bet:${def.code}:${seed.serverSeedHash}:${nonce}`'), '下注的幂等键不是「游戏 + 种子承诺 + nonce」');
  assert.ok(body.includes('idempotencyKey: `payout:${def.code}:${seed.serverSeedHash}:${nonce}`'), '派彩的幂等键不是「游戏 + 种子承诺 + nonce」');
  assert.ok(!/idempotencyKey: `[^`]*\$\{args\.userId\}:\$\{nonce\}`/.test(body),
    '幂等键又退回了「玩家 + nonce」—— 轮换种子后回到玩过的游戏会撞键,整局回滚');
  assert.match(body, /return \{ round, outcome, payout, balanceAfter: [^}]*, roundNo \}/, 'playGame 没把注单号带出去');
});

test('下注接口:返回体带 roundNo(接住引擎的号,不拼分隔符)', () => {
  const s = src('src/app/api/games/[game]/play/route.ts');
  assert.match(s, /const \{ round, outcome, payout, balanceAfter, roundNo \} = await playGame\(/);
  const payload = regionFrom(s, 'return jsonOk({', '});', '下注接口返回体');
  assert.match(payload, /\n\s*roundNo,\n/, '返回体里没有 roundNo');
  assert.doesNotMatch(payload, /formatRoundNo/, '接口不拼分隔符,展示归前端');
});

test('结算条:显示带分隔符的注单号 + 复制按钮', () => {
  const s = readFileSync('src/app/games/[game]/GamePlay.tsx', 'utf8');
  assert.match(readFileSync('src/components/games/playRequest.ts', 'utf8'), /interface PlayResult \{[\s\S]*?roundNo: string;/, 'PlayResult 没有 roundNo');
  const strip2 = regionFrom(s, 'result strip', '===== history =====', '结算条');
  assert.match(strip2, /\{formatRoundNo\(last\.roundNo\)\}/, '结算条没有显示注单号(或没加分隔符)');
  assert.match(strip2, /<CopyButton value=\{formatRoundNo\(last\.roundNo\)\}/, '结算条的注单号不能复制');
});

test('钱包流水接口:整页一次解析、租户 + 玩家双作用域,不再原样透出 reference', () => {
  const s = src('src/app/api/wallet/history/route.ts');
  assert.match(s, /resolveWalletRefs\(prisma, \{ tenantId: user\.tenantId, userId: user\.id \}, items\)/);
  assert.doesNotMatch(s, /it\.reference/, '接口又把分录原始的 reference 透出去了(自研老行里是内部用户 id)');
  assert.match(s, /refKind: ref\.kind,/);
  assert.match(s, /refValue: ref\.value,/);
});

test('钱包流水页 · 桌面表格那一格走 refCellOf', () => {
  const s = readFileSync('src/app/(member)/wallet/WalletClient.tsx', 'utf8');
  const desk = regionFrom(s, '桌面端:行式列表', '</table>', '钱包流水 · 桌面');
  assert.match(desk, /const cell = refCellOf\(h\);/);
  assert.match(desk, /\{cell\.text\}/);
});

test('钱包流水页 · 移动小卡那一格走 refCellOf', () => {
  const s = readFileSync('src/app/(member)/wallet/WalletClient.tsx', 'utf8');
  const card = regionFrom(s, 'function RecordCard(', null, '钱包流水 · 移动');
  assert.match(card, /const cell = refCellOf\(h\);/);
  assert.match(card, /\{cell\.text\}/);
});

test('钱包流水页:不再有任何地方回退显示分录的 reference', () => {
  const s = strip(readFileSync('src/app/(member)/wallet/WalletClient.tsx', 'utf8'));
  assert.doesNotMatch(s, /\.reference\b/);
  assert.doesNotMatch(s, /orderNo/);
});

test('解析层查号只经共用查号层(D-131),不直接读登记表', () => {
  const s = src('src/lib/walletRoundNo.ts');
  assert.match(s, /roundNosByAnchor\(db, tenantId, 'INHOUSE'/);
  assert.match(s, /roundNosByAnchor\(db, tenantId, 'PROVIDER'/);
  assert.match(s, /roundNosByAnchor\(db, tenantId, 'LOTTERY'/);
  assert.doesNotMatch(s, /db\.roundNo\./, '解析层绕过查号层直接读了登记表');
});

test('formatRoundNo 与页面同一个口径(前置)', () => {
  assert.equal(formatRoundNo('2609081234567890'), '260908-1234567890');
});
