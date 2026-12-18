import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ensureRoundNo, ensureProviderRoundNo, _setRoundNoDepsForTest,
  ROUND_NO_MAX_TRIES, ROUND_NO_ALERT_KEY, RoundNoExhaustedError,
  type RoundNoTx, type ProviderRoundNoTx,
} from '../src/lib/roundNo';
import { isValidRoundNo } from '../src/lib/roundNoSpec';
import { isDomainError } from '../src/lib/domainError';
import { providerRoundKey } from '../src/lib/providerCapabilities';
import type { OpsAlert } from '../src/lib/opsAlertSpec';

// 注单号分配层(T03)的**判定口径**,喂一个内存假表跑(纪律 ②ˣ:判定口径用行为钉,不 grep 源码)。
//
// 假表只模拟真表的两条唯一约束(号 = 主键 · (租户, 线, 锚) 唯一)和 `ON CONFLICT DO NOTHING`
// 的语义 —— **不带 `skipDuplicates` 的 createMany 直接抛**:那条路径在真库里会撞唯一约束、
// 把整个下注事务标成 ABORT(ADR-21 约束 1),分配层一次都不许走到它。
// 「唯一键里真的含租户」只有真库答得了(改的是 schema 不是这里),那一条在 `scripts/e2e-round-no.ts`。

interface Row { no: string; tenantId: string; source: string; anchorKey: string; userId: string }

class FakeRoundNoTable {
  rows: Row[] = [];
  inserts = 0;
  /** 在下一次 createMany 真正落行之前插一行(模拟「同一个锚被并发抢先」)。 */
  sneak: Row | null = null;

  findUnique = async (args: { where: { tenantId_source_anchorKey: { tenantId: string; source: string; anchorKey: string } } }) => {
    const k = args.where.tenantId_source_anchorKey;
    const r = this.rows.find((x) => x.tenantId === k.tenantId && x.source === k.source && x.anchorKey === k.anchorKey);
    return r ? { no: r.no } : null;
  };

  createMany = async (args: { data: Row[]; skipDuplicates?: boolean }) => {
    if (args.skipDuplicates !== true) throw new Error('P2002-would-abort-tx: 分配层不许用会撞唯一约束的写法');
    this.inserts += 1;
    if (this.sneak) { this.rows.push(this.sneak); this.sneak = null; }
    let count = 0;
    for (const d of args.data) {
      const clash = this.rows.some((x) => x.no === d.no
        || (x.tenantId === d.tenantId && x.source === d.source && x.anchorKey === d.anchorKey));
      if (!clash) { this.rows.push({ ...d }); count += 1; }
    }
    return { count };
  };
}

function fakeTx(table = new FakeRoundNoTable()) {
  return { table, tx: { roundNo: table } as unknown as RoundNoTx };
}

/** 依次吐出给定的号,吐完就报错(用例没料到会多要一个号 = 分配层多试了)。 */
function seq(...nos: string[]) {
  const q = [...nos];
  return () => {
    const n = q.shift();
    if (n === undefined) throw new Error('测试生成器被多要了一个号');
    return n;
  };
}

const A = { tenantId: 't1', source: 'INHOUSE' as const, anchorKey: 'round-1', userId: 'u1', tzOffsetMin: 480 };

test.afterEach(() => _setRoundNoDepsForTest(null));

test('D-109:撞号上限是 4 次(与玩家编号同一个数)', () => {
  assert.equal(ROUND_NO_MAX_TRIES, 4);
});

test('发出的号是 16 位合法号,前 6 位 = 租户时区的下注日(UTC 与租户时区跨日的时刻)', async () => {
  // 2026-09-10 17:30 UTC:UTC 还是 10 号,东八区已经是 11 号。
  const at = new Date('2026-09-10T17:30:00.000Z');
  const { tx } = fakeTx();
  const no8 = await ensureRoundNo(tx, { ...A, anchorKey: 'r-tz8', at, tzOffsetMin: 480 });
  const no0 = await ensureRoundNo(tx, { ...A, anchorKey: 'r-tz0', at, tzOffsetMin: 0 });
  assert.ok(isValidRoundNo(no8) && isValidRoundNo(no0), `号不合法:${no8} / ${no0}`);
  assert.equal(no8.slice(0, 6), '260911', '东八区租户:日期段应是当地的 11 号');
  assert.equal(no0.slice(0, 6), '260910', 'UTC 租户:日期段应是 10 号');
});

test('同一个锚再来一次:原样返回首次的号,不插第二行', async () => {
  const { table, tx } = fakeTx();
  const at = new Date('2026-09-10T02:00:00.000Z');
  const first = await ensureRoundNo(tx, { ...A, at });
  const again = await ensureRoundNo(tx, { ...A, at });
  assert.equal(again, first);
  assert.equal(table.rows.length, 1);
  assert.equal(table.inserts, 1, '第二次应在「按锚查」那一步就返回,不该再尝试插入');
});

test('号撞了别的局:换一个号重试,第二次成功;不发告警', async () => {
  const alerts: OpsAlert[] = [];
  _setRoundNoDepsForTest({ gen: seq('2609100000000001', '2609100000000002'), alert: async (a) => { alerts.push(a); } });
  const { table, tx } = fakeTx();
  table.rows.push({ no: '2609100000000001', tenantId: 't9', source: 'LOTTERY', anchorKey: 'other', userId: 'u9' });
  const no = await ensureRoundNo(tx, { ...A, at: new Date('2026-09-10T02:00:00.000Z') });
  assert.equal(no, '2609100000000002');
  assert.equal(table.inserts, 2);
  assert.equal(alerts.length, 0);
});

test('连撞 4 次:抛业务错误(不是裸 Error)、这个锚一行没落、告警恰好一条', async () => {
  const alerts: OpsAlert[] = [];
  const taken = '2609100000000009';
  _setRoundNoDepsForTest({ gen: () => taken, alert: async (a) => { alerts.push(a); } });
  const { table, tx } = fakeTx();
  table.rows.push({ no: taken, tenantId: 't9', source: 'PROVIDER', anchorKey: 'other', userId: 'u9' });
  await assert.rejects(
    ensureRoundNo(tx, { ...A, at: new Date('2026-09-10T02:00:00.000Z') }),
    (e: unknown) => e instanceof RoundNoExhaustedError && isDomainError(e),
  );
  assert.equal(table.inserts, ROUND_NO_MAX_TRIES, '应恰好试满上限次数');
  assert.equal(table.rows.filter((r) => r.anchorKey === A.anchorKey).length, 0, '失败时不许留下半截号');
  assert.equal(alerts.length, 1, '失败必须有信号,且只发一条');
  assert.equal(alerts[0].key, ROUND_NO_ALERT_KEY);
  assert.equal(alerts[0].severity, 'critical');
});

test('同一个锚被并发抢先:没插进去,但按锚读得到 → 用抢先的那个号', async () => {
  _setRoundNoDepsForTest({ gen: seq('2609100000000100') });
  const { table, tx } = fakeTx();
  table.sneak = { no: '2609100000000777', tenantId: A.tenantId, source: A.source, anchorKey: A.anchorKey, userId: A.userId };
  const no = await ensureRoundNo(tx, { ...A, at: new Date('2026-09-10T02:00:00.000Z') });
  assert.equal(no, '2609100000000777', '并发落败的一方要返回赢家的号,而不是再发一个');
  assert.equal(table.rows.filter((r) => r.anchorKey === A.anchorKey).length, 1);
});

// ── 三方「沿用 / 补号」(D-124:只有下过注的局才有号)──────────────────────────

interface Ptx { provider: string; tenantId: string; userId: string; gameCode: string | null; roundRef: string | null; txRef: string; type: string; createdAt: Date }

function providerTx(ptxRows: Ptx[]) {
  const table = new FakeRoundNoTable();
  const providerTransaction = {
    findFirst: async (args: { where: Partial<Ptx> }) => {
      const hits = ptxRows
        .filter((r) => Object.entries(args.where).every(([k, v]) => (r as unknown as Record<string, unknown>)[k] === v))
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      return hits[0] ? { createdAt: hits[0].createdAt } : null;
    },
  };
  return { table, tx: { roundNo: table, providerTransaction } as unknown as ProviderRoundNoTx };
}

const ROUND = { provider: 'elitehubz', tenantId: 't1', userId: 'u1', gameCode: 'eh:G1', roundRef: 'R1', txRef: 'W1' };

test('三方补号:局内一笔下注都没有 → 不发号(纯入账 / 调整不是注单)', async () => {
  const { table, tx } = providerTx([
    { ...ROUND, txRef: 'C1', type: 'CREDIT', createdAt: new Date('2026-09-10T01:00:00Z') },
  ]);
  assert.equal(await ensureProviderRoundNo(tx, ROUND, 480), null);
  assert.equal(table.rows.length, 0);
});

test('三方补号:老局有下注、没号 → 补发,日期段按第一笔下注那一刻(不是「现在」)', async () => {
  const betAt = new Date('2026-09-07T20:00:00Z'); // 东八区 9 月 8 日
  const { table, tx } = providerTx([
    { ...ROUND, txRef: 'B2', type: 'BET', createdAt: new Date('2026-09-09T20:00:00Z') },
    { ...ROUND, txRef: 'B1', type: 'BET', createdAt: betAt },
  ]);
  const no = await ensureProviderRoundNo(tx, ROUND, 480);
  assert.ok(no && isValidRoundNo(no));
  assert.equal(no!.slice(0, 6), '260908');
  assert.equal(table.rows[0].anchorKey, providerRoundKey(ROUND), '锚必须是 providerRoundKey(不许手拼)');
  const again = await ensureProviderRoundNo(tx, { ...ROUND, txRef: 'W2' }, 480);
  assert.equal(again, no, '同一局第二笔派彩沿用,不补第二次');
  assert.equal(table.rows.length, 1);
});

test('三方补号:这一局已有号 → 直接沿用,不去查有没有下注', async () => {
  const { table, tx } = providerTx([]);
  table.rows.push({ no: '2609080000000042', tenantId: 't1', source: 'PROVIDER', anchorKey: providerRoundKey(ROUND), userId: 'u1' });
  assert.equal(await ensureProviderRoundNo(tx, ROUND, 480), '2609080000000042');
});
