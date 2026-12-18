import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  foldPendingRounds, foldVoidedThenTouched, pendingCutoff, pendingRoleOf, pendingWindowFrom,
  unregisteredTxnTypes, voidTxRef, isVoidTxRef,
  PENDING_WINDOW_DAYS,
  type PendingTxnLike,
} from '../src/lib/pendingRoundsSpec';
import { awaitingSettlement, closesRound, roundHasClosing, settlesOwnRound, closingTxRefSqlPattern } from '../src/lib/pendingRoundsSpec';
import { isBetNSettleTxRef, ehBetNSettleWinTxRef } from '../src/lib/elitehubzReconcileSpec';
import { repoFiles } from './scanFiles';
import { PROVIDER_TXN_TYPES } from '../src/lib/providerTxnNet';
import { PROVIDER_CAPS, capsOf, providerRoundKey } from '../src/lib/providerCapabilities';

/**
 * 悬单判定层的守卫(T09,PRD §3.4)。
 *
 * 每条**独立断言**:「超阈的裸下注进清单」与「有派彩/有退款/有完结锚各不进」是四件事,
 * 合成一条的话删掉其中一档照样绿(纪律 ②⁷)。
 */

const NOW = new Date('2026-09-06T12:00:00Z');
const CUTOFF = pendingCutoff(NOW, 24); // 2026-09-05T12:00:00Z
const OLD = new Date('2026-09-04T00:00:00Z'); // 早于 cutoff:悬了 60 小时
const FRESH = new Date('2026-09-06T06:00:00Z'); // 晚于 cutoff:才 6 小时

function row(p: Partial<PendingTxnLike> & { type: string; txRef: string }): PendingTxnLike {
  return {
    provider: 'elitehubz', tenantId: 't1', userId: 'u1', gameCode: 'eh:jili-boom',
    roundRef: 'R-1', amount: 1000n, currency: 'USD', createdAt: OLD,
    // 默认这一档是 EliteHubz(`settlementSignal: 'explicit'`),它没有预定结算时刻。
    roundSettleTime: null,
    ...p,
  };
}
const fold = (rows: PendingTxnLike[]) => foldPendingRounds(rows, { cutoff: CUTOFF, now: NOW });

// ── ① 判据本身:四条各自一条 ─────────────────────────────────────────────────

test('① 超阈的裸下注 → 进悬单清单', () => {
  const out = fold([row({ type: 'BET', txRef: 'b1' })]);
  assert.equal(out.length, 1, '只有一笔 BET、没有任何下文、且已超阈 —— 这就是悬单');
  assert.equal(out[0].betCents, 1000n);
  assert.equal(out[0].betCount, 1);
  assert.equal(out[0].roundId, 'R-1');
  assert.equal(out[0].pendingHours, 60, '悬了多久按最早那一笔下注算');
  assert.deepEqual(out[0].betTxRefs, ['b1']);
});

test('② 同局有派彩(WIN) → 不进', () => {
  const out = fold([row({ type: 'BET', txRef: 'b1' }), row({ type: 'WIN', txRef: 'w1', amount: 2500n })]);
  assert.deepEqual(out, [], '派过彩的局有下文了');
});

test('③ 同局有退款(REFUND) → 不进', () => {
  const out = fold([row({ type: 'BET', txRef: 'b1' }), row({ type: 'REFUND', txRef: 'r1' })]);
  assert.deepEqual(out, [], '本金退过了的局有下文了');
});

test('④ 同局有完结锚(COMPLETE) → 不进', () => {
  // `COMPLETE` **不在** `PROVIDER_TXN_TYPES` 里(它不进净额桶),走的是「未登记 = 有下文」
  // 那一档。这条同时钉住那条回落:改成「未登记 = 什么都没发生」的话,每一个玩家输掉的
  // EliteHubz 局都会被报成悬单,而运营点一下作废就是把输掉的注退回去。
  const out = fold([row({ type: 'BET', txRef: 'b1' }), row({ type: 'COMPLETE', txRef: 'c1', amount: 0n })]);
  assert.deepEqual(out, [], '局已完结(玩家输了)—— 不是悬单');
});

test('⑤ 同局有收回派彩(WINBACK) → 不进', () => {
  const out = fold([row({ type: 'BET', txRef: 'b1' }), row({ type: 'WINBACK', txRef: 'wb1' })]);
  assert.deepEqual(out, [], 'WINBACK 只可能跟在 WIN 后面 —— 这一局早有下文');
});

test('⑥ 未到阈值 → 不进', () => {
  const out = fold([row({ type: 'BET', txRef: 'b1', createdAt: FRESH })]);
  assert.deepEqual(out, [], '才 6 小时,还在对方正常结算的时间里');
});

test('⑦ 旁挂调整(ADJUST / CREDIT)不算下文 —— 本金仍然悬着', () => {
  // 对方**不经下注**直接改余额(促销派奖 / 直接调账)。它会挂在某一局的 roundRef 上,
  // 但没有结清那一局。记成「有下文」的话,对方给玩家发一笔促销金就会让同一局里
  // 悬着的那笔本金从报表上消失 —— 钱还卡着,而报表说没事。
  for (const t of ['ADJUST', 'CREDIT']) {
    const out = fold([row({ type: 'BET', txRef: 'b1' }), row({ type: t, txRef: `x-${t}` })]);
    assert.equal(out.length, 1, `${t} 不该把这一局从悬单里抹掉`);
    assert.equal(out[0].betCents, 1000n, `${t} 不是下注,不许并进下注额`);
  }
});

// ── ② 局键:必须是 providerRoundKey,不许按 roundRef 分组 ──────────────────────

test('⑧ 两个玩家撞同一个局号 → 两条悬单,不是一条', () => {
  // 证伪:把 `foldPendingRounds` 里的分组键退回 `t.roundRef` → 这一条立刻红。
  // cryptogame 与 EliteHubz 的局号都只是场次号(能力表 `compositeRoundRef` 就是为此存在),
  // 并成一条之后金额是两个人的和 —— 作废它就是照着一个错的数退钱。
  const out = fold([
    row({ type: 'BET', txRef: 'b1', userId: 'u1', amount: 1000n }),
    row({ type: 'BET', txRef: 'b2', userId: 'u2', amount: 7000n }),
  ]);
  assert.equal(out.length, 2, '同局号不同玩家 = 两局');
  assert.deepEqual(out.map((r) => r.betCents).sort((a, b) => Number(a - b)), [1000n, 7000n]);
  assert.deepEqual(new Set(out.map((r) => r.key)).size, 2);
});

test('⑨ 同一个玩家、同一个局号、不同游戏 → 两条悬单', () => {
  const out = fold([
    row({ type: 'BET', txRef: 'b1', gameCode: 'eh:a', amount: 1000n }),
    row({ type: 'BET', txRef: 'b2', gameCode: 'eh:b', amount: 2000n }),
  ]);
  assert.equal(out.length, 2, '局号跨游戏会撞号,游戏码必须进键');
});

test('⑩ 行键与 providerRoundKey 逐字相等 —— 折叠层不许自己拼一份', () => {
  const t = row({ type: 'BET', txRef: 'b1' });
  const out = fold([t]);
  assert.equal(out[0].key, providerRoundKey(t));
});

test('⑪ 对方没下发局号时,每一笔各自成一局(键回落到 txRef)', () => {
  const out = fold([
    row({ type: 'BET', txRef: 'b1', roundRef: null, amount: 1000n }),
    row({ type: 'BET', txRef: 'b2', roundRef: null, amount: 2000n }),
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map((r) => r.roundId).sort(), ['b1', 'b2']);
  assert.deepEqual(out.map((r) => r.roundRef), [null, null], 'roundRef 要原样带出来,不能拿 roundId 顶替');
});

test('⑫ 同一局多笔下注 → 合并成一条,金额相加、按最早那一笔算悬了多久', () => {
  const earlier = new Date('2026-09-03T00:00:00Z');
  const out = fold([
    row({ type: 'BET', txRef: 'b2', amount: 2000n, createdAt: OLD }),
    row({ type: 'BET', txRef: 'b1', amount: 1000n, createdAt: earlier }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].betCents, 3000n);
  assert.equal(out[0].betCount, 2);
  assert.equal(out[0].firstBetAt.toISOString(), earlier.toISOString(), '先押的那一笔卡得最久,按它算');
  assert.deepEqual(out[0].betTxRefs, ['b1', 'b2'], '顺序要稳定 —— 否则两次作废写出的 #n 后缀会对不上同一行');
});

test('⑬ 输入顺序不影响结果', () => {
  const rows = [row({ type: 'WIN', txRef: 'w1' }), row({ type: 'BET', txRef: 'b1' })];
  assert.deepEqual(fold(rows), [], '下文行排在下注行前面时也要认出来');
  assert.deepEqual(fold([...rows].reverse()), []);
});

test('⑭ 输出按悬得最久的在前', () => {
  const out = fold([
    row({ type: 'BET', txRef: 'b1', roundRef: 'R-new', createdAt: new Date('2026-09-05T00:00:00Z') }),
    row({ type: 'BET', txRef: 'b2', roundRef: 'R-old', createdAt: new Date('2026-09-01T00:00:00Z') }),
  ]);
  assert.deepEqual(out.map((r) => r.roundId), ['R-old', 'R-new']);
});

// ── ③ 类型集合从登记表派生,不许在这个文件里手写数组 ──────────────────────────

test('⑮ 登记表里的每个值都在悬单判定里表过态', () => {
  assert.deepEqual(unregisteredTxnTypes(), [],
    '`PROVIDER_TXN_TYPES` 新加了值而悬单判定没跟上 —— 那正是本战役单开过两张任务单的那种漏');
  assert.ok(PROVIDER_TXN_TYPES.length >= 6, '前置断言:登记表被清空了的话上面那条恒真');
});

test('⑯ 登记表以外的字面值一律当「有下文」(安全侧)', () => {
  assert.equal(pendingRoleOf('COMPLETE'), 'closes', 'EliteHubz 的完结锚今天就走这一档');
  assert.equal(pendingRoleOf('SOMETHING_NEW_2027'), 'closes',
    '未知字面值必须当成有下文 —— 不知道就别说它悬着,报错了运营一点作废就是二次退款');
  assert.equal(pendingRoleOf('BET'), 'stake');
});

test('⑰ 判定层里没有手写的类型字面值数组', () => {
  const src = readFileSync(join(__dirname, '..', 'src/lib/pendingRoundsSpec.ts'), 'utf8');
  const code = src.split('\n')
    .filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//') && !l.trim().startsWith('/*'))
    .join('\n');
  // ① 不许出现 `['BET', 'WIN', …]` 这类**数组**字面值(角色表是 `Record<ProviderTxnType, …>`,
  //    少一个键编译不过 —— 数组没有这个保护)。
  for (const m of code.matchAll(/\[[^\]\n]*'[A-Z_]{3,}'[^\]\n]*\]/g)) {
    assert.fail(`判定层里出现了手写的类型字面值数组:${m[0]} —— 从 PROVIDER_TXN_TYPES 派生`);
  }
  // ② 尤其不许点名 `COMPLETE`:它今天不在登记表里,点名等于把它抄成第二份,
  //    而下一个新写侧字面值仍然会漏。
  assert.ok(!code.includes("'COMPLETE'"),
    "判定层点名了 'COMPLETE' —— 它该走「未登记 = 有下文」那一档,点名会让下一个新字面值再漏一次");
  assert.ok(code.includes('PROVIDER_TXN_TYPES'), '前置断言:登记表没被引用的话上面两条恒真');
});

// ── ④ 作废锚 ────────────────────────────────────────────────────────────────

test('⑱ 作废锚往返:第 0 条腿是规范锚,其余带 #n,都认得出来', () => {
  const key = providerRoundKey(row({ type: 'BET', txRef: 'b1' }));
  assert.equal(voidTxRef(key), `manual:${key}:VOID`, 'PRD §3.4 写死的形状');
  assert.equal(voidTxRef(key, 2), `manual:${key}:VOID#2`);
  assert.ok(isVoidTxRef(voidTxRef(key)));
  assert.ok(isVoidTxRef(voidTxRef(key, 2)));
  assert.ok(!isVoidTxRef('eh:jili:R-1:T-9:1'), '对方的正常单号不许被认成作废行');
  assert.ok(!isVoidTxRef(`orphan:${key}`), '孤儿自愈的锚也不是作废行');
});

test('⑲ 作废之后对方又动了这一局 → 报出来,不静默', () => {
  const key = providerRoundKey(row({ type: 'BET', txRef: 'b1' }));
  const voidedAt = new Date('2026-09-05T00:00:00Z');
  const out = foldVoidedThenTouched([
    row({ type: 'BET', txRef: 'b1', createdAt: OLD }),
    row({ type: 'REFUND', txRef: voidTxRef(key), createdAt: voidedAt }),
    row({ type: 'WIN', txRef: 'w-late', createdAt: new Date('2026-09-05T09:00:00Z') }),
  ]);
  assert.equal(out.length, 1, '我方作废之后对方又派了彩 —— 两边对同一局的结论分叉了');
  assert.deepEqual(out[0].laterTypes, ['WIN']);
  assert.equal(out[0].voidedAt.toISOString(), voidedAt.toISOString());
});

test('⑲′ N2(2026-09-15,T01b 返修,验收报告 §5.6):WIN 行 createdAt 早于作废行(真并发下的反常时序)仍然命中', () => {
  // ── 为什么这样验证等价于验证了真实并发(任务单 §2B 要求写清楚) ─────────────
  // 真实并发的缺陷路径是:派彩事务在事务外读作废锚时还没作废、随后在自己的事务里插入
  // WIN 行,而它的**提交**晚于人工作废那条独立事务的**提交**——但 `createdAt` 在**插入**
  // 那一刻就已经分配,与"哪个事务先提交"是两件独立的事。所以「WIN 行插入早、作废事务
  // 后插入但先提交」与这里直接摆一行 `createdAt` 更早的 WIN 行,对 `foldVoidedThenTouched`
  // 这个纯函数来说是**同一个输入**——它的入参只有这几行的 `{type, txRef, createdAt, …}`,
  // 看不出、也不关心这些行是被哪个事务、按什么顺序提交出来的。
  // 换句话说:**只要能证明"最终库里这几行的字段值"与真并发场景一致,用固定数据喂纯函数
  // 与真的跑两个事务对这个函数是等价的** —— 真正需要真并发去验的是"数据库会不会真的产出
  // 这种字段组合"(会:READ COMMITTED 下未提交的行对旁的事务不可见,所以作废看不到 WIN
  // 行、照常退款;这一半由 `scripts/e2e-wallet-fund-gates.ts` 的「N2」真并发用例验),
  // 而不是"纯函数拿到这种组合之后算不算得对"(这一半才是本条要验的)。
  const key = providerRoundKey(row({ type: 'BET', txRef: 'b1' }));
  const voidedAt = new Date('2026-09-05T00:09:00Z');
  const winCreatedAt = new Date('2026-09-05T00:00:00Z'); // **早于**作废行 9 分钟
  assert.ok(winCreatedAt < voidedAt, '前置断言:构造的就是「WIN 早于作废」这个反常时序,没构造对的话下面证明不了什么');
  const out = foldVoidedThenTouched([
    row({ type: 'BET', txRef: 'b1', createdAt: OLD }),
    row({ type: 'WIN', txRef: 'w-early', createdAt: winCreatedAt }),
    row({ type: 'REFUND', txRef: voidTxRef(key), createdAt: voidedAt }),
  ]);
  assert.equal(out.length, 1, 'N2 修复前用「createdAt 严格晚于作废行」判,这里会是 0 行(验收报告 §5.6 实测的空窗)—— 修复后必须命中');
  assert.deepEqual(out[0].laterTypes, ['WIN']);
});

test('⑲″ N2:旁挂调整(CREDIT / ADJUST,Adjust 正数落的行 · Type 15/16 落的行)同样触发,不看 createdAt 先后', () => {
  const key = providerRoundKey(row({ type: 'BET', txRef: 'b1' }));
  const voidedAt = new Date('2026-09-05T00:00:00Z');
  const out = foldVoidedThenTouched([
    row({ type: 'BET', txRef: 'b1', createdAt: OLD }),
    row({ type: 'REFUND', txRef: voidTxRef(key), createdAt: voidedAt }),
    // 早于作废行,且类型是 openEnded(不是 closes)—— 两条都要能命中,证明判据看的是
    // 「角色不是 stake、也不是作废自己的腿」,不是「型号恰好是 WIN」。
    row({ type: 'CREDIT', txRef: 'c-early', createdAt: new Date('2026-09-04T23:00:00Z') }),
  ]);
  assert.equal(out.length, 1, '作废之后(哪怕 createdAt 更早)又来一笔 CREDIT(Adjust 正数走的桶)—— 必须命中');
  assert.deepEqual(out[0].laterTypes, ['CREDIT']);
});

test('⑳ 作废自己那几条腿不算「之后又动了」', () => {
  const key = providerRoundKey(row({ type: 'BET', txRef: 'b1' }));
  const at = new Date('2026-09-05T00:00:00Z');
  const out = foldVoidedThenTouched([
    row({ type: 'BET', txRef: 'b1', createdAt: OLD }),
    row({ type: 'BET', txRef: 'b2', createdAt: OLD }),
    row({ type: 'REFUND', txRef: voidTxRef(key), createdAt: at }),
    // 同一事务里的第二条腿,时刻可能比第 0 条晚一点点 —— 不许把它当成「对方又动了」
    row({ type: 'REFUND', txRef: voidTxRef(key, 1), createdAt: new Date(at.getTime() + 5) }),
  ]);
  assert.deepEqual(out, []);
});

test('㉑ 没作废过的局不进这张表', () => {
  const out = foldVoidedThenTouched([
    row({ type: 'BET', txRef: 'b1' }), row({ type: 'WIN', txRef: 'w1' }),
  ]);
  assert.deepEqual(out, []);
});

// ── ⑤ 阈值与窗口 ────────────────────────────────────────────────────────────

test('㉒ 阈值换算:cutoff = now − 小时数;窗口 = now − 天数', () => {
  assert.equal(pendingCutoff(NOW, 24).toISOString(), '2026-09-05T12:00:00.000Z');
  assert.equal(pendingCutoff(NOW, 48).toISOString(), '2026-09-04T12:00:00.000Z');
  assert.equal(
    pendingWindowFrom(NOW).toISOString(),
    new Date(NOW.getTime() - PENDING_WINDOW_DAYS * 86400000).toISOString(),
  );
});

test('㉓ 作废之后这一局不再是悬单(退款行就是下文)', () => {
  // 这条钉的是**幂等的另一半**:唯一约束挡住第二次写,而判定层这边也必须认出来 ——
  // 不然列表刷新之后那一局还挂在上面,运营会一直点。
  const key = providerRoundKey(row({ type: 'BET', txRef: 'b1' }));
  const out = fold([
    row({ type: 'BET', txRef: 'b1' }),
    row({ type: 'REFUND', txRef: voidTxRef(key), createdAt: new Date('2026-09-05T00:00:00Z') }),
  ]);
  assert.deepEqual(out, []);
});

// ── D-105 · 「没有下文」在两家供应商那里含义相反 ──────────────────────────────
//
// 这一组是本战役 T02 的地基。原来的判据只有「有 BET、没有 closes」——
// 它对 EliteHubz 成立(那家不发钱也落完结锚 COMPLETE),对 cryptogame **完全不成立**:
// 那家的结算信号只走派彩路径,**输局天然一行都不产生**(取证:providerRoundGapSpec 的
// PROVIDER_GAP_NOTE.cryptogame「全输局天然没有终结事件」;wallet.ts 只落 BET/WIN/REFUND)。
// 照原样接线 = 每笔输局显示「待结算」并在阈值后标黄,**bug 翻面**。

const CG_SETTLE_FUTURE = new Date('2026-09-06T18:00:00Z'); // NOW 之后 6 小时:还没到点
const CG_SETTLE_PAST = new Date('2026-09-05T00:00:00Z');   // NOW 之前:早就过点了

const awaiting = (p: Partial<Parameters<typeof awaitingSettlement>[0]>) => awaitingSettlement({
  provider: 'cryptogame', hasClosing: false, roundSettleTime: null, now: NOW, ...p,
});

test('D-105 ① cryptogame 输局 · 未到预定结算时刻 → 还在等(待结算)', () => {
  assert.equal(awaiting({ roundSettleTime: CG_SETTLE_FUTURE }), true,
    '没到点就该算还在跑 —— 这一档正是「待结算」要显示的那些局');
});

test('D-105 ② cryptogame 输局 · 过了预定结算时刻仍无派彩 → 不再等(它就是输了)', () => {
  // 这一条是整个 D-105 的目的。判成「还在等」的话,这家**每一笔输局**都会顶着「待结算」,
  // 而输局是它最常见的正常结局 —— 一页里只要有一行永远黄着,整页就没人看了。
  assert.equal(awaiting({ roundSettleTime: CG_SETTLE_PAST }), false,
    '到点无派彩仍判「还在等」—— 每笔输局都会显示成待结算');
});

test('D-105 ③ cryptogame · 预定结算时刻缺失(null)→ 不再等', () => {
  // null 是**常态不是异常**:对方漏发 + 本列上线前的历史行(schema「未归日」那一档)。
  // 判「继续等」等于把 D-105 要修的 bug 原样留给一个子集;
  // 且本模块的失败方向从文件头起就是「不知道就别说它悬着」(误报悬单 → 运营作废 → 二次退款)。
  assert.equal(awaiting({ roundSettleTime: null }), false,
    'null 被判成「还在等」—— 对方漏发字段的那批输局会永久停在待结算');
});

test('D-105 ④ EliteHubz 不受影响:没有下文就是还在等,与预定结算时刻无关', () => {
  // 那家有独立的「局已完结」动词,不发钱也落 COMPLETE 行 —— 所以沉默是真的沉默。
  assert.equal(awaiting({ provider: 'elitehubz', roundSettleTime: null }), true);
  assert.equal(awaiting({ provider: 'elitehubz', roundSettleTime: CG_SETTLE_PAST }), true,
    'EliteHubz 被 roundSettleTime 影响了 —— 它压根不下发这个字段');
});

test('D-105 ⑤ 有下文的局:两家都一律不再等', () => {
  // hasClosing 是第一道,排在供应商差异之前 —— 派彩到了就是结了,不必再看是哪一家。
  for (const provider of ['cryptogame', 'elitehubz']) {
    assert.equal(awaiting({ provider, hasClosing: true, roundSettleTime: CG_SETTLE_FUTURE }), false,
      `${provider}:已经有派彩/退款/完结锚了还判「还在等」`);
  }
});

test('D-105 ⑥ 每家供应商都对「输局发不发结算消息」表过态', () => {
  // 少表一家不会报错,只会让它套用邻居的判据 —— 而两家的机理正好相反。
  for (const [name, cap] of Object.entries(PROVIDER_CAPS)) {
    assert.ok(cap.settlementSignal === 'explicit' || cap.settlementSignal === 'payoutOnly',
      `${name} 没有登记 settlementSignal`);
  }
  assert.equal(capsOf('cryptogame').settlementSignal, 'payoutOnly', 'cryptogame 的输局不产生任何行');
  assert.equal(capsOf('elitehubz').settlementSignal, 'explicit', 'EliteHubz 有独立的完结动词');
  // 未登记的第三家取今天全仓的行为(看得见的那一侧),不许静默改成不出现。
  assert.equal(capsOf('someNewVendor2027').settlementSignal, 'explicit');
});

test('D-105 ⑦ 折叠层:cryptogame 到点无派彩的局不再进悬单表(D-112 已接受)', () => {
  const cg = (over: Partial<PendingTxnLike>) => row({
    provider: 'cryptogame', gameCode: 'cg:sanguo', type: 'BET', txRef: 'CG-1',
    createdAt: OLD, ...over,
  });
  // 到点了 → 它是输局,不该出现在「等人来作废」的表里。
  assert.equal(fold([cg({ roundSettleTime: CG_SETTLE_PAST })]).length, 0,
    'cryptogame 的输局又回到悬单表了 —— 运营点一下作废就是退一笔不该退的本金');
  // 没到点 + 已经超过 24 小时闸 → 才算「等得该有人看了」。
  assert.equal(fold([cg({ roundSettleTime: CG_SETTLE_FUTURE })]).length, 1,
    '没到点且已悬超阈值的局反而不出现了');
  // 同一形态的 EliteHubz 局仍然进表(没有回归)。
  assert.equal(fold([row({ type: 'BET', txRef: 'EH-1' })]).length, 1);
});

test('D-105 ⑧ 同一局多行给了不同的预定结算时刻时取最晚的,且与行的先后无关', () => {
  // 宁可多等一会儿再判「输」,也不要把还在跑的局说成输了。
  const legs = (order: 'asc' | 'desc'): PendingTxnLike[] => {
    const a = row({ provider: 'cryptogame', gameCode: 'cg:sanguo', type: 'BET', txRef: 'CG-A', roundSettleTime: CG_SETTLE_PAST });
    const b = row({ provider: 'cryptogame', gameCode: 'cg:sanguo', type: 'BET', txRef: 'CG-B', roundSettleTime: CG_SETTLE_FUTURE });
    return order === 'asc' ? [a, b] : [b, a];
  };
  assert.equal(fold(legs('asc')).length, 1, '取到了较早那个时刻 —— 还在跑的局被判成了输');
  assert.equal(fold(legs('desc')).length, 1, '折叠结果依赖了行的先后顺序');
});

// ── T08 · D-286:BetNSettle 的局一回调即完结(下注行本身就是收尾)──────────────
//
// 钱包 `ehBetNSettle` 强制 `CompleteRound=true`,派彩为 0 时只落**一行 BET**。只看行类型的判据
// 会把它当成「没有下文」:满阈值进悬单、挂着作废按钮,运营一点就把玩家输掉的本金退回去。
// 锚的形状照写侧:下注行 `{厂商}:{局号}:{交易号}:19`,派彩行再加 `#win`。

const BNS_BET = 'PRGM:BNS-1:TX1:19';

test('T08 ① BetNSettle 输局(只有一行下注,超阈)→ 不进悬单', () => {
  const out = fold([row({ type: 'BET', txRef: BNS_BET, roundRef: 'BNS-1' })]);
  assert.deepEqual(out, [], 'BetNSettle 输局进了悬单 —— 作废它就是把玩家已经输掉的本金退回去');
});

test('T08 ② BetNSettle 赢局(下注 + 派彩)→ 不进悬单', () => {
  const out = fold([
    row({ type: 'BET', txRef: BNS_BET, roundRef: 'BNS-1' }),
    row({ type: 'WIN', txRef: ehBetNSettleWinTxRef(BNS_BET), roundRef: 'BNS-1', amount: 1200n }),
  ]);
  assert.deepEqual(out, []);
});

test('T08 ③ 同一局既有普通下注(Type 1,没派彩)又有一笔 BetNSettle → 整局完结,不进悬单', () => {
  // CompleteRound 完结的是整局 —— 与「普通下注 + 一笔带完结的派彩」同一件事。
  const out = fold([
    row({ type: 'BET', txRef: 'PRGM:MIX-1:D1:1', roundRef: 'MIX-1' }),
    row({ type: 'BET', txRef: 'PRGM:MIX-1:S1:19', roundRef: 'MIX-1' }),
  ]);
  assert.deepEqual(out, [], '混用局里那笔普通下注被当成还悬着');
});

test('T08 ④ 对照:普通下注(Type 1)无下文、超阈 → 仍进悬单(不许误伤)', () => {
  const out = fold([row({ type: 'BET', txRef: 'PRGM:N-1:D1:1', roundRef: 'N-1' })]);
  assert.equal(out.length, 1, '普通悬单被误判成已完结 —— 真悬着的钱从悬单表里消失');
  // 局号或交易号里恰好带 19 的普通下注也不算:判据只看锚的**尾段**
  assert.equal(fold([row({ type: 'BET', txRef: 'PRGM:R19:19X:1', roundRef: 'R19' })]).length, 1,
    '锚里别处带 19 的普通下注被当成 BetNSettle');
});

test('T08 ⑤ closesRound 逐行表态:BetNSettle 下注行算下文;普通下注 / 旁挂调整不算;派彩 / 完结锚照旧算', () => {
  assert.equal(closesRound({ type: 'BET', txRef: BNS_BET }), true, 'BetNSettle 下注行没被认成收尾');
  assert.equal(closesRound({ type: 'BET', txRef: 'PRGM:R:T:1' }), false);
  assert.equal(closesRound({ type: 'ADJUST', txRef: 'PRGM:R:T:15' }), false);
  assert.equal(closesRound({ type: 'WIN', txRef: 'PRGM:R:T:2' }), true);
  assert.equal(closesRound({ type: 'COMPLETE', txRef: 'PRGM:R:T:5' }), true, '未登记字面值(完结锚)必须仍算下文');
  assert.equal(roundHasClosing([{ type: 'BET', txRef: 'PRGM:R:T:1' }, { type: 'BET', txRef: BNS_BET }]), true);
  assert.equal(roundHasClosing([{ type: 'BET', txRef: 'PRGM:R:T:1' }]), false);
});

test('T08 ⑥ 认 BetNSettle 只有一个函数:settlesOwnRound ≡ isBetNSettleTxRef(补计任务早就用它)', () => {
  for (const ref of [BNS_BET, ehBetNSettleWinTxRef(BNS_BET), 'PRGM:R:T:1', 'EH:R19:T19:1', 'x:19y', ':19', 'manual:a|b|c|d:VOID']) {
    assert.equal(settlesOwnRound({ txRef: ref }), isBetNSettleTxRef(ref), `${ref}:悬单判据与补计判据对 BetNSettle 的结论不同`);
  }
});

test('T08 ⑦ SQL 等价串:同一批锚喂 JS 正则(照 Postgres ~ 的语义)与 isBetNSettleTxRef,逐个同值', () => {
  const re = new RegExp(closingTxRefSqlPattern());
  const corpus = [
    BNS_BET, ehBetNSettleWinTxRef(BNS_BET), 'EH:R:T:19', 'JILI:123:abc:19#win',
    'PRGM:R:T:1', 'PRGM:R:T:190', 'PRGM:R:T:119', 'PRGM:R19:T:1', 'PRGM:R:T:19#win2', 'PRGM:R:T:19#1',
    'manual:elitehubz|u|eh:x|R:VOID', 'tx-00001', '', ':19',
  ];
  const diff = corpus.filter((ref) => re.test(ref) !== isBetNSettleTxRef(ref));
  assert.deepEqual(diff, [], `SQL 那一半与纯层对这些锚结论不同:${diff.join(' | ')}`);
  assert.ok(corpus.filter((r) => re.test(r)).length >= 3 && corpus.filter((r) => !re.test(r)).length >= 5,
    '前置断言:语料两边都要有料,否则上一条在单边集合上恒真');
});

test('T08 ⑧ 作废之后又落了一笔 BetNSettle 下注(钱包本该拒收)→ 报出来,不静默', () => {
  const key = providerRoundKey(row({ type: 'BET', txRef: 'PRGM:V-1:D1:1', roundRef: 'V-1' }));
  const out = foldVoidedThenTouched([
    row({ type: 'BET', txRef: 'PRGM:V-1:D1:1', roundRef: 'V-1' }),
    row({ type: 'REFUND', txRef: voidTxRef(key), roundRef: 'V-1' }),
    row({ type: 'BET', txRef: 'PRGM:V-1:S1:19', roundRef: 'V-1' }),
  ]);
  assert.equal(out.length, 1, '作废后又来的 BetNSettle(自带派彩)没被报出来 —— 两边结论分叉却没人看得见');
});

test('T08 ⑨ 「有没有下文」全仓只许问 closesRound:消费方不许再写 pendingRoleOf(…) === \'closes\'', () => {
  // 纪律 ②⁷:这条管的是「任何地方都不许」,所以一条扫全 src 的负向断言就对;
  // 各消费方「必须接上」的正向断言逐处钉在各自的测试里(adminRoundSpec / supportProviderRounds / 本文件 ⑩)。
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200 && files.includes('src/lib/supportDataShape.ts'), '前置:扫描面塌了');
  const hits: string[] = [];
  for (const f of files) {
    if (f === 'src/lib/pendingRoundsSpec.ts') continue;
    const code = readFileSync(join(__dirname, '..', f), 'utf8').split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
    code.forEach((l, i) => { if (/=== 'closes'|'closes' ===/.test(l)) hits.push(`${f}:${i + 1}`); });
  }
  assert.deepEqual(hits, [], `这些地方还在只看行类型判下文(会漏 BetNSettle 输局):${hits.join(' ')}`);
});

test('T08 ⑩ 接线:缺口面板、补计任务、AI 客服各自问的是 closesRound / roundHasClosing(逐处一条)', () => {
  const code = (f: string) => readFileSync(join(__dirname, '..', f), 'utf8').split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  assert.match(code('src/lib/providerRoundGap.ts'), /closesRound\(\{ type, txRef: r\.txRefs\[i\] \}\)/,
    '缺口面板的迟到派彩没问 closesRound');
  assert.match(code('src/lib/lossAccrual.ts'), /roundHasClosing\(row\.types\.map/, '补计任务的「有没有下文」没问 roundHasClosing');
  assert.match(code('src/lib/lossAccrual.ts'), /settlesOwnRound\(\{ txRef \}\)/, '补计任务认 BetNSettle 没用 settlesOwnRound —— 两套口径');
  assert.doesNotMatch(code('src/lib/lossAccrual.ts'), /isBetNSettleTxRef/, '补计任务又自己 import isBetNSettleTxRef 了');
  assert.match(code('src/lib/providerRoundsSql.ts'), /OR t\."txRef" ~ \$\{closingTxRefSqlPattern\(\)\}/,
    '注单页 SQL 的 hasClosing 没接 BetNSettle 那一半');
});
