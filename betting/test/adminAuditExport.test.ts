import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  AUDIT_EXPORT_MAX, AuditExportTooLargeError, auditCsv, auditCsvCell, auditCsvColumns, auditExportDetailText, auditExportRefusal,
} from '../src/lib/adminAuditExport';
import { AuditFilterError, auditDateParam, auditTargetFilterProblem, parseAuditFilters } from '../src/lib/adminAuditFilterSpec';
import { auditActionLabel, isRegisteredAuditAction, auditTargetTypeLabel } from '../src/lib/auditActionLabels';
import { renderAuditDetail } from '../src/lib/auditDetailSpec';
import { isDomainError } from '../src/lib/domainError';
import { prisma } from '../src/lib/prisma';
import { exportAdminAudit, listAdminAudit, listAuditTargetTypes } from '../src/lib/adminAuditList';
import { regionFrom } from './sliceAt';

// ═════════════════════════════════════════════════════════════════════════════
// 审计日志:按对象筛 · 导出 CSV(导出本身留痕)· 三方成本分摊导出补留痕 · 页面写明「永久保存」
// (T33 含 T37,2026-09-21 战役「风控与审计整改」· 盘点 #20)
// ═════════════════════════════════════════════════════════════════════════════
//
// 纯层(筛选解析 / CSV 口径)喂真实数据形状跑;读侧用一个**会按 where 真过滤**的内存替身跑(隔离用例);
// 接线(留痕 / 同源 / 作用域)按调用点钉,并各配一条「合成的坏样例必红」证明判定函数自己会动(纪律 ②ˣ)。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
/** 只看代码行 —— 注释里要留痕说明旧写法(纪律 ②ʸ)。 */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const LIST_ROUTE = 'src/app/api/admin/audit/route.ts';
const EXPORT_ROUTE = 'src/app/api/admin/audit/export/route.ts';
const SETTLE_ROUTE = 'src/app/api/admin/provider-settlement/route.ts';
const READ = 'src/lib/adminAuditList.ts';
const UI = 'src/app/admin/audit/AuditTable.tsx';

// ── ① 筛选解析:对象类型与对象 ID 成对生效 ────────────────────────────────────

const getter = (o: Record<string, string>) => (k: string) => o[k] ?? null;

test('① 只给 targetType 不给 targetId → AuditFilterError(400)且说人话', () => {
  assert.throws(() => parseAuditFilters(getter({ targetType: 'user' })), (e: unknown) => {
    assert.ok(e instanceof AuditFilterError);
    assert.ok(isDomainError(e), '必须是 DomainError 子类 —— 裸 Error 会变成 500');
    assert.equal((e as AuditFilterError).status, 400);
    assert.match((e as Error).message, /对象类型与对象 ID 要一起填/);
    assert.match((e as Error).message, /只填了对象类型/);
    return true;
  });
});

test('① 只给 targetId 不给 targetType → 同样 400(反方向)', () => {
  assert.throws(() => parseAuditFilters(getter({ targetId: 'u-1' })), (e: unknown) => {
    assert.ok(e instanceof AuditFilterError);
    assert.match((e as Error).message, /只填了对象 ID/);
    return true;
  });
  // 纯空白等于没填:「type 有、id 全是空格」也算只给了一个
  assert.throws(() => parseAuditFilters(getter({ targetType: 'user', targetId: '   ' })), AuditFilterError);
});

test('① 两个都给 → 对象筛选生效(去空白);都不给 → null', () => {
  const f = parseAuditFilters(getter({ targetType: ' user ', targetId: ' u-1 ' }));
  assert.deepEqual(f.target, { type: 'user', id: 'u-1' });
  assert.equal(parseAuditFilters(getter({})).target, null);
  assert.equal(auditTargetFilterProblem('', ''), null);
  assert.equal(auditTargetFilterProblem(null, undefined), null);
  assert.equal(auditTargetFilterProblem('user', 'u-1'), null);
});

test('① 其余筛选口径:坏日期当没传(不变成 1970)· 空白动作 / 操作者当没传', () => {
  const f = parseAuditFilters(getter({ from: 'not-a-date', to: '2026-09-01T00:00:00.000Z', action: '  ', actor: ' bob ' }));
  assert.equal(f.from, null);
  assert.equal(f.to?.toISOString(), '2026-09-01T00:00:00.000Z');
  assert.equal(f.action, null);
  assert.equal(f.actor, 'bob');
  assert.equal(auditDateParam(''), null);
});

// ── ② CSV 转义:公式注入 ──────────────────────────────────────────────────────

test('② 公式注入:= + - @ \\t \\r 开头各一条,全部被前置单引号中和', () => {
  // 每种触发字符各一条(纪律 ②⁷:不合并成「至少一种」)
  assert.equal(auditCsvCell('=SUM(1)'), "'=SUM(1)");
  assert.equal(auditCsvCell('+1'), "'+1");
  // 审计导出没有数字列:哪怕整格就是 -1 也按文本中和(游戏注单那边的「纯数字放行」在这里不适用)
  assert.equal(auditCsvCell('-1'), "'-1");
  assert.equal(auditCsvCell('@x'), "'@x");
  // \t 开头:加防护前缀;\t 本身不触发 CSV 引号
  assert.equal(auditCsvCell('\tcmd'), "'\tcmd");
  // \r 开头:加防护前缀,且 \r 触发 CSV 引号包裹
  assert.equal(auditCsvCell('\rcmd'), "\"'\rcmd\"");
});

test('② 转义:普通文本原样 · 含逗号 / 引号 / 换行的被引号包裹 · 空值是空格子', () => {
  assert.equal(auditCsvCell('hello'), 'hello');
  assert.equal(auditCsvCell('a,b'), '"a,b"');
  assert.equal(auditCsvCell('say "hi"'), '"say ""hi"""');
  assert.equal(auditCsvCell('l1\nl2'), '"l1\nl2"');
  assert.equal(auditCsvCell(null), '');
  assert.equal(auditCsvCell(undefined), '');
  assert.equal(auditCsvCell(''), '');
  // 注入前缀之后仍要过引号规则:`=1,2` 既要中和也要包引号
  assert.equal(auditCsvCell('=1,2'), '"\'=1,2"');
});

// ── ③ CSV 内容 ───────────────────────────────────────────────────────────────

const ROW = {
  action: 'user.adjust', actor: 'ops@x.com', targetType: 'user', targetId: 'u-1',
  metadata: { amount: '5000', reason: '补偿', opRef: 'op-1' },
  ip: '203.0.113.7', createdAt: new Date('2026-09-20T16:30:00Z'),
};

test('③ 表头写明时区;动作两列(中文名 + 英文键);来源 IP 一列', () => {
  const [head] = auditCsv([], 480).replace(/^﻿/, '').split('\r\n');
  const cols = head.split(',');
  assert.equal(cols[0], '时间(UTC+8)');
  assert.deepEqual(cols.slice(1), ['操作者', '动作', '动作键', '对象类型', '对象ID', '详情', '来源IP']);
  // 别的时区表头跟着变(不是写死 UTC+8)
  assert.match(auditCsv([], -300).split('\r\n')[0], /时间\(UTC-5\)/);
});

test('③ 开头是 UTF-8 BOM(Excel 不认无 BOM 的 UTF-8,中文会乱码)· 行尾 CRLF', () => {
  const s = auditCsv([ROW], 480);
  assert.equal(s.charCodeAt(0), 0xfeff);
  assert.ok(s.endsWith('\r\n'));
});

test('③ 一行的内容:时间按租户时区 · 动作中文名 + 英文键各一列 · 金额是「分」换算后的美元(不是 5000)', () => {
  const lines = auditCsv([ROW], 480).split('\r\n');
  const cells = lines[1].split(',');
  assert.equal(cells[0], '2026-09-21 00:30:00', '16:30 UTC 在 UTC+8 是次日 00:30');
  assert.equal(cells[1], 'ops@x.com');
  assert.equal(cells[2], auditActionLabel('user.adjust'));
  assert.equal(cells[2], '人工调整余额');
  assert.equal(cells[3], 'user.adjust');
  // 对象类型列显示中文名(2026-09-21 #1),不是裸英文 —— 与「对象」列同一份登记表。
  assert.equal(cells[4], auditTargetTypeLabel('user'));
  assert.equal(cells[4], '玩家');
  assert.equal(cells[5], 'u-1');
  assert.equal(cells.at(-1), '203.0.113.7');
  const detail = lines[1];
  assert.match(detail, /金额:\+\$50\.00/, '5000 是分,详情必须渲染成 $50.00,不能让运营读成 5000 元');
  assert.doesNotMatch(detail, /5000/);
});

test('③ 没登记的动作:动作列是「未登记的动作」,动作键列仍是原始键', () => {
  const cells = auditCsv([{ ...ROW, action: 'zzz.never_registered', metadata: {} }], 480).split('\r\n')[1].split(',');
  assert.equal(isRegisteredAuditAction('zzz.never_registered'), false);
  assert.equal(cells[2], auditActionLabel('zzz.never_registered'));
  assert.equal(cells[3], 'zzz.never_registered');
});

test('③ 详情列与页面同源:导出的详情 = renderAuditDetail 的逐行「名称:值」(同一行两处文本一致)', () => {
  const SAMPLES: [string, unknown][] = [
    ['user.adjust', { amount: '-2500', reason: '扣回', opRef: 'op-9' }],
    ['withdrawal.approve', { amount: '123456', riskReviewed: true, payout: false }],
    ['tenant.update', { changes: [{ label: '单笔提现上限', from: '100', to: '500', weakened: true }] }],
    ['some.unknown_action', { a: { b: 1 }, list: [1, 2], flag: true }], // 回落渲染
    ['user.ban', {}], // 空 metadata
  ];
  for (const [action, metadata] of SAMPLES) {
    const page = renderAuditDetail(action, metadata).lines; // 页面 DetailCell 悬停浮层逐行渲染的就是它
    const exported = auditExportDetailText(action, metadata);
    assert.equal(exported, page.map(([l, v]) => `${l}:${v}`).join(';'), `${action}:导出详情与页面渲染不一致`);
    // 导出里出现的每一行,页面上都有;反过来页面每一行导出都有
    for (const [l, v] of page) assert.ok(exported.includes(`${l}:${v}`), `${action}:导出缺页面上的一行「${l}」`);
  }
  // 没有内容 = 空(不写「—」占位符)
  assert.equal(auditExportDetailText('user.ban', {}), '');
});

test('③ 详情里运营 / 玩家可控的文本被中和(备注以 = 开头)', () => {
  // 详情格是「名称:值」,整格以名称开头,所以注入要靠**别的列**触发:操作者名 / 对象 ID 是最直接的可控文本
  const evil = auditCsv([{ ...ROW, actor: '=HYPERLINK("http://x","y")', targetId: '@SUM(A1)' }], 480).split('\r\n')[1];
  assert.match(evil, /"'=HYPERLINK\(""http:\/\/x"",""y""\)"/);
  assert.match(evil, /,'@SUM\(A1\),/);
});

test('③ 列清单的时区参数只影响表头与时间列', () => {
  assert.equal(auditCsvColumns(0).length, 8);
  assert.equal(auditCsvColumns(0)[0].header, '时间(UTC+0)');
});

// ── ④ 上限:不截断,超了就拒绝 ─────────────────────────────────────────────────

test('④ 上限文案:不超返回 null;超了说命中数与上限,并告诉运营怎么办', () => {
  assert.equal(auditExportRefusal(AUDIT_EXPORT_MAX), null);
  assert.equal(AUDIT_EXPORT_MAX, 20000);
  const r = auditExportRefusal(AUDIT_EXPORT_MAX + 1);
  assert.ok(r);
  assert.match(r, /命中 20001 条/);
  assert.match(r, /20000/);
  assert.match(r, /缩小时间范围/);
  assert.ok(new AuditExportTooLargeError('x') instanceof Error);
  assert.ok(isDomainError(new AuditExportTooLargeError('x')), '超限拒绝必须是 DomainError 子类');
});

// ── ⑤ 读侧:隔离 / 全集 / 上限(内存替身按 where 真过滤)────────────────────────

interface FakeRow {
  id: string; tenantId: string | null; actorLabel: string | null; action: string;
  targetType: string | null; targetId: string | null; metadata: unknown; ip: string | null; createdAt: Date;
}
type Where = Record<string, unknown>;

/**
 * 只认读侧真会写的那几种条件;**遇到不认识的键直接炸** —— 读侧将来加了一个新条件而替身没跟上,
 * 红的是这里,而不是「替身悄悄忽略它、隔离用例照绿」(纪律 ②ˣ)。
 */
function matches(row: FakeRow, where: Where): boolean {
  for (const [k, v] of Object.entries(where)) {
    if (k === 'OR') { if (!(v as Where[]).some((w) => matches(row, w))) return false; continue; }
    const cell = (row as unknown as Record<string, unknown>)[k];
    if (v !== null && typeof v === 'object' && !(v instanceof Date)) {
      const op = v as Record<string, unknown>;
      for (const [o, ov] of Object.entries(op)) {
        if (o === 'gte') { if (!((cell as Date) >= (ov as Date))) return false; }
        else if (o === 'lt') { if (!((cell as Date) < (ov as Date))) return false; }
        else if (o === 'not') { if (cell === ov) return false; }
        else if (o === 'contains') { if (!String(cell ?? '').toLowerCase().includes(String(ov).toLowerCase())) return false; }
        // equals(2026-09-21 #1,对象类型大小写不敏感匹配需要):respects 同一层的 mode: 'insensitive'。
        else if (o === 'equals') {
          const insensitive = op.mode === 'insensitive';
          if (insensitive) { if (String(cell ?? '').toLowerCase() !== String(ov).toLowerCase()) return false; }
          else if (cell !== ov) return false;
        }
        else if (o === 'mode') continue;
        else throw new Error(`替身不认识的条件 ${k}.${o}`);
      }
    } else if (v instanceof Date) {
      if ((cell as Date).getTime() !== v.getTime()) return false;
    } else if (cell !== v) return false;
  }
  return true;
}

function makeFake(rows: FakeRow[]) {
  const calls = { findMany: 0, count: 0 };
  const delegate = {
    async count(a: { where: Where }) { calls.count++; return rows.filter((r) => matches(r, a.where)).length; },
    async findMany(a: { where: Where; orderBy?: unknown; take?: number; select?: Record<string, boolean>; distinct?: string[] }) {
      calls.findMany++;
      let out = rows.filter((r) => matches(r, a.where));
      out = [...out].sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime() || (x.id < y.id ? 1 : -1));
      if (a.distinct) {
        const seen = new Set<unknown>();
        out = out.filter((r) => { const k = (r as unknown as Record<string, unknown>)[a.distinct![0]]; if (seen.has(k)) return false; seen.add(k); return true; });
      }
      if (a.take !== undefined) out = out.slice(0, a.take);
      return out;
    },
  };
  return { delegate, calls };
}

/** 把 prisma 上的几个委托换成替身,返回还原函数。 */
function stubPrisma(overrides: Record<string, unknown>): () => void {
  const target = prisma as unknown as Record<string, unknown>;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    saved.set(k, Object.getOwnPropertyDescriptor(target, k));
    Object.defineProperty(target, k, { value: v, configurable: true, writable: true });
  }
  return () => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(target, k, d); else delete target[k];
    }
  };
}

const NOW = Date.now();
const mk = (id: string, tenantId: string | null, o: Partial<FakeRow> = {}): FakeRow => ({
  id, tenantId, actorLabel: `op-${tenantId ?? 'platform'}`, action: 'user.adjust',
  targetType: 'user', targetId: 'u-shared', metadata: {}, ip: null, createdAt: new Date(NOW - 3_600_000), ...o,
});

function withFakes<T>(rows: FakeRow[], fn: (calls: { findMany: number; count: number }) => Promise<T>): Promise<T> {
  const { delegate, calls } = makeFake(rows);
  // 租户时区要问 tenant / systemState(缓存版本号):替身让它们「没有这个租户」→ 回落平台默认时区
  const restore = stubPrisma({
    auditLog: delegate,
    tenant: { findUnique: async () => null, findFirst: async () => null },
    systemState: { findUnique: async () => null },
  });
  return fn(calls).finally(restore);
}

test('⑤ 替身自证:它真的会按 where 过滤(否则下面的隔离用例什么都证明不了)', async () => {
  const rows = [mk('a1', 'A'), mk('b1', 'B')];
  await withFakes(rows, async () => {
    assert.equal(await prisma.auditLog.count({ where: { tenantId: 'A' } }), 1);
    assert.equal(await prisma.auditLog.count({ where: { tenantId: 'nobody' } }), 0);
    await assert.rejects(() => prisma.auditLog.count({ where: { unknownKey: { weird: 1 } } as never }), /替身不认识/);
  });
});

test('⑤ 隔离:两个租户各有一行同 targetType + targetId,各看各的;平台只看平台自己的', async () => {
  const rows = [mk('a1', 'A'), mk('b1', 'B'), mk('p1', null), mk('a2', 'A', { targetId: 'u-other' })];
  const target = { type: 'user', id: 'u-shared' };
  await withFakes(rows, async () => {
    const a = await listAdminAudit({ accountScope: { tenantId: 'A' }, target });
    assert.deepEqual(a.logs.map((l) => l.id), ['a1']);
    const b = await listAdminAudit({ accountScope: { tenantId: 'B' }, target });
    assert.deepEqual(b.logs.map((l) => l.id), ['b1']);
    const p = await listAdminAudit({ accountScope: { tenantId: null }, target });
    assert.deepEqual(p.logs.map((l) => l.id), ['p1']);
    // 导出走同一份作用域
    const ea = await exportAdminAudit({ accountScope: { tenantId: 'A' }, target });
    assert.deepEqual(ea.rows.map((r) => r.targetId), ['u-shared']);
    assert.equal(ea.total, 1);
    const eb = await exportAdminAudit({ accountScope: { tenantId: 'B' }, target });
    assert.equal(eb.total, 1);
    const ep = await exportAdminAudit({ accountScope: { tenantId: null }, target });
    assert.equal(ep.total, 1);
    // 不给对象筛选:租户 A 仍只看到自己的两行,看不到 B 与平台
    const all = await exportAdminAudit({ accountScope: { tenantId: 'A' } });
    assert.equal(all.total, 2);
  });
});

test('⑤ 按对象筛只返回该对象的行(其它对象 / 其它类型的同 id 不混入)', async () => {
  const rows = [
    mk('r1', 'A', { targetType: 'user', targetId: 'X' }),
    mk('r2', 'A', { targetType: 'withdrawal', targetId: 'X' }),
    mk('r3', 'A', { targetType: 'user', targetId: 'Y' }),
  ];
  await withFakes(rows, async () => {
    const r = await listAdminAudit({ accountScope: { tenantId: 'A' }, target: { type: 'user', id: 'X' } });
    assert.deepEqual(r.logs.map((l) => l.id), ['r1']);
  });
});

test('⑤ 按对象类型筛选大小写不敏感(读侧真跑一遍):选「tenant」要筛出库里写成「Tenant」的行(2026-09-21 #1)', async () => {
  const rows = [
    mk('r1', 'A', { targetType: 'Tenant', targetId: 't-1' }),
    mk('r2', 'A', { targetType: 'tenant', targetId: 't-2' }),
    mk('r3', 'A', { targetType: 'user', targetId: 'u-1' }),
  ];
  await withFakes(rows, async () => {
    // 下拉现在给的值是归一化后的小写键(auditTargetTypeOptions),接口按它做不区分大小写匹配。
    const a = await listAdminAudit({ accountScope: { tenantId: 'A' }, target: { type: 'tenant', id: 't-1' } });
    assert.deepEqual(a.logs.map((l) => l.id), ['r1'], '按小写 tenant 筛,没命中库里大写开头的 Tenant 行');
    const b = await listAdminAudit({ accountScope: { tenantId: 'A' }, target: { type: 'TENANT', id: 't-2' } });
    assert.deepEqual(b.logs.map((l) => l.id), ['r2'], '按大写 TENANT 筛,没命中库里小写的 tenant 行');
  });
});

test('⑤ 命中数与导出行数一致:同一组筛选,列表翻完的总数 = 导出全集', async () => {
  const rows = Array.from({ length: 7 }, (_, i) => mk(`r${i}`, 'A', {
    action: i % 2 ? 'user.ban' : 'user.adjust', createdAt: new Date(NOW - 3_600_000 - i * 1000),
  }));
  await withFakes(rows, async () => {
    const q = { accountScope: { tenantId: 'A' }, action: 'user.adjust' };
    const listed: string[] = [];
    let cursor: { createdAt: Date; id: string } | null = null;
    for (;;) {
      const page = await listAdminAudit({ ...q, cursor, limit: 2 });
      listed.push(...page.logs.map((l) => l.id));
      if (!page.hasMore) break;
      const last = page.logs[page.logs.length - 1];
      cursor = { createdAt: last.createdAt, id: last.id };
    }
    const ex = await exportAdminAudit(q);
    assert.deepEqual(ex.rows.length, listed.length);
    assert.equal(ex.total, listed.length);
    assert.ok(listed.length > 2, '用例要真的翻过页,否则「翻完的总数」与一页没区别');
  });
});

test('⑤ 超上限:人话拒绝、一行都不读出来、不截断;恰好等于上限则放行', async () => {
  const rows = [mk('r1', 'A'), mk('r2', 'A'), mk('r3', 'A')];
  await withFakes(rows, async (calls) => {
    await assert.rejects(() => exportAdminAudit({ accountScope: { tenantId: 'A' }, exportMax: 2 }), (e: unknown) => {
      assert.ok(e instanceof AuditExportTooLargeError);
      assert.match((e as Error).message, /命中 3 条/);
      assert.match((e as Error).message, /上限 2 条/);
      return true;
    });
    assert.equal(calls.findMany, 0, '超限时不许把行读出来(先数后取)');
    const ok = await exportAdminAudit({ accountScope: { tenantId: 'A' }, exportMax: 3 });
    assert.equal(ok.rows.length, 3, '恰好等于上限 = 放行,不是拒绝');
  });
});

test('⑤ 导出返回实际生效的时间窗(没传 from 时是默认 7 天窗口,不是「没有」)', async () => {
  await withFakes([mk('r1', 'A')], async () => {
    const r = await exportAdminAudit({ accountScope: { tenantId: 'A' } });
    assert.ok(r.windowFrom instanceof Date);
    const days = (NOW - r.windowFrom.getTime()) / 86_400_000;
    assert.ok(days > 6 && days < 8.5, `默认窗口应约 7 天,实际 ${days.toFixed(2)} 天`);
    assert.equal(r.windowTo, null);
    assert.equal(r.tzOffsetMin, 480);
  });
});

test('⑤ 对象类型下拉:限定在时间窗内、按作用域、去重、不含空类型', async () => {
  const old = new Date(NOW - 40 * 86_400_000);
  const rows = [
    mk('r1', 'A', { targetType: 'user' }), mk('r2', 'A', { targetType: 'user' }), mk('r3', 'A', { targetType: 'withdrawal' }),
    mk('r4', 'A', { targetType: null, targetId: null }),
    mk('r5', 'A', { targetType: 'ancient', createdAt: old }), // 窗口外
    mk('r6', 'B', { targetType: 'other-tenant' }),
  ];
  await withFakes(rows, async () => {
    const t = await listAuditTargetTypes({ accountScope: { tenantId: 'A' } });
    assert.deepEqual([...t].sort(), ['user', 'withdrawal']);
    // 显式放宽窗口就能看到窗口外的类型:说明「窗口」确实是它的过滤条件之一
    const wide = await listAuditTargetTypes({ accountScope: { tenantId: 'A' }, from: new Date(NOW - 60 * 86_400_000) });
    assert.ok(wide.includes('ancient'));
    assert.ok(!wide.includes('other-tenant'));
  });
});

// ── ⑥ 接线:导出必须留痕(两个方向)────────────────────────────────────────────

/**
 * 判定:在 `region` 里,先出现 `writeAudit({ ... action: '<key>' ...})`,之后才出现 `return new Response(`。
 * 抽成函数是为了能喂一个合成的坏样例证明它会红(而不只是对真源码绿)。
 */
function tracesBeforeResponse(region: string, key: string): string | null {
  const w = new RegExp(`writeAudit\\(\\{[\\s\\S]*?action:\\s*'${key.replace(/\./g, '\\.')}'`).exec(region);
  if (!w) return `没有 writeAudit({ action: '${key}' }) —— 导出没有留痕`;
  const r = region.indexOf('return new Response(');
  if (r < 0) return '找不到返回文件的那一行';
  if (w.index > r) return `留痕排在返回文件之后 —— 留痕写不进去时文件已经出去了`;
  return null;
}

test('⑥ 判定函数自证(两个方向):拿掉留痕必红,正常样例必绿', () => {
  const GOOD = "await writeAudit({ tenantId: t, action: 'audit.export', targetType: 'audit' });\nreturn new Response(csv);";
  assert.equal(tracesBeforeResponse(GOOD, 'audit.export'), null);
  const NO_TRACE = "const x = 1;\nreturn new Response(csv);";
  assert.match(tracesBeforeResponse(NO_TRACE, 'audit.export') ?? '', /没有留痕/);
  const WRONG_KEY = "await writeAudit({ tenantId: t, action: 'rounds.export' });\nreturn new Response(csv);";
  assert.match(tracesBeforeResponse(WRONG_KEY, 'audit.export') ?? '', /没有留痕/);
  const LATE = "return new Response(csv);\nawait writeAudit({ action: 'audit.export' });";
  assert.match(tracesBeforeResponse(LATE, 'audit.export') ?? '', /之后/);
});

test('⑥ 导出必须留痕:审计日志导出路由写 audit.export,且排在返回文件之前', () => {
  const src = code(read(EXPORT_ROUTE));
  assert.equal(tracesBeforeResponse(src, 'audit.export'), null, '审计日志导出必须留痕(audit.export)');
});

test('⑥ 留痕内容:记筛选条件 / 行数 / 时间窗,**不记内容**(不把 csv 或行本身塞进 metadata)', () => {
  const src = code(read(EXPORT_ROUTE));
  const meta = regionFrom(src, "action: 'audit.export'", 'return new Response(', 'audit.export 的 metadata');
  for (const must of ['rows:', 'total', 'window', 'filters']) assert.ok(meta.includes(must), `留痕缺「${must}」`);
  assert.doesNotMatch(meta, /\bcsv\b/, '留痕里不许放导出内容');
});

test('⑥ 三方成本分摊导出补了留痕:provider.settlement.export 在 export=1 分支内、返回文件之前;不改导出内容', () => {
  const src = code(read(SETTLE_ROUTE));
  const branch = regionFrom(src, "url.searchParams.get('export') !== '1'", 'export async function POST', '成本分摊导出分支');
  assert.equal(tracesBeforeResponse(branch, 'provider.settlement.export'), null, '三方成本分摊导出必须留痕');
  assert.match(branch, /tenantId:\s*null/, '平台域动作,tenantId 为 null');
  assert.match(branch, /actorLabel:\s*operator\.email/);
  // 导出内容与计算没动:表头仍是原来那四列
  assert.match(branch, /'租户', '标识', 'GGR\(USD\)', '分摊额\(USD\)'/);
});

test('⑥ 两个新动作键都登记了中文名(否则 T31 的漏登记守卫会红,页面上会显示「未登记的动作」)', () => {
  assert.ok(isRegisteredAuditAction('audit.export'));
  assert.ok(isRegisteredAuditAction('provider.settlement.export'));
  assert.equal(auditActionLabel('audit.export'), '导出审计日志');
  assert.equal(auditActionLabel('provider.settlement.export'), '导出供应商成本分摊');
});

// ── ⑦ 接线:筛选同源 · 作用域 · 权限 ───────────────────────────────────────────

/** 判定:路由用共享解析、不自己解析筛选参数。抽成函数以便喂坏样例。 */
function usesSharedParse(src: string): string | null {
  if (!/parseAuditFilters\(/.test(src)) return '没调 parseAuditFilters —— 筛选解析不是那一份';
  if (/function dateParam\b/.test(src)) return '路由里又写了一份 dateParam';
  if (/sp\.get\('(action|actor|targetType|targetId)'\)/.test(src)) return '路由自己在解析筛选参数';
  return null;
}
/** 判定:作用域是 accountScope(按组织),不是 tenantFilter,并且真的传进了读侧。 */
function scopedByAccount(src: string, fn: string): string | null {
  if (!/adminScope\('audit\.view'\)/.test(src)) return '权限不是 audit.view';
  if (/tenantFilter/.test(src)) return '出现 tenantFilter —— 审计的作用域是 accountScope(按组织)';
  if (!new RegExp(`${fn}\\(\\{\\s*accountScope\\b`).test(src)) return `${fn} 的入参里没有 accountScope`;
  return null;
}

test('⑦ 判定函数自证(两个方向):另一份解析 / 去掉 accountScope 必红,正常样例必绿', () => {
  assert.equal(usesSharedParse("const f = parseAuditFilters((k) => sp.get(k));"), null);
  assert.match(usesSharedParse("const a = sp.get('action');") ?? '', /没调 parseAuditFilters/);
  assert.match(usesSharedParse("parseAuditFilters(x); const a = sp.get('action');") ?? '', /自己在解析/);
  assert.match(usesSharedParse("parseAuditFilters(x); function dateParam(v) {}") ?? '', /又写了一份/);
  const GOOD = "const { accountScope } = await adminScope('audit.view'); exportAdminAudit({ accountScope, ...filters });";
  assert.equal(scopedByAccount(GOOD, 'exportAdminAudit'), null);
  assert.match(scopedByAccount("adminScope('audit.view'); exportAdminAudit({ ...filters });", 'exportAdminAudit') ?? '', /没有 accountScope/);
  assert.match(scopedByAccount("adminScope('audit.view'); const { tenantFilter } = x; exportAdminAudit({ accountScope });", 'exportAdminAudit') ?? '', /tenantFilter/);
  assert.match(scopedByAccount("adminScope('audit.export'); exportAdminAudit({ accountScope });", 'exportAdminAudit') ?? '', /audit\.view/);
});

test('⑦ 列表接口与导出接口用同一份筛选解析(命中数与导出行数不许对不上)', () => {
  // 逐个各钉一条(纪律 ②⁷)
  assert.equal(usesSharedParse(code(read(LIST_ROUTE))), null, '列表接口的筛选解析不是共享那一份');
  assert.equal(usesSharedParse(code(read(EXPORT_ROUTE))), null, '导出接口的筛选解析不是共享那一份');
});

test('⑦ 导出接口:作用域 accountScope + 权限 audit.view(沿用,不新增权限)', () => {
  assert.equal(scopedByAccount(code(read(EXPORT_ROUTE)), 'exportAdminAudit'), null, '导出接口的作用域 / 权限不对');
  assert.equal(scopedByAccount(code(read(LIST_ROUTE)), 'listAdminAudit'), null, '列表接口的作用域 / 权限不对');
});

test('⑦ 读侧:导出的 count 与 findMany 都带 accountScope,并与列表共用 filtersOf', () => {
  const src = code(read(READ));
  const fn = regionFrom(src, 'export async function exportAdminAudit', null, '导出全集读侧');
  assert.match(fn, /filtersOf\(q, windowStart\)/, '导出没走与列表同一个 filtersOf');
  assert.match(fn, /auditLog\.count\(\{ where: \{ \.\.\.q\.accountScope, \.\.\.filters \} \}\)/, '导出的 count 没带租户作用域');
  assert.match(fn, /auditLog\.findMany\(\{[\s\S]*?where: \{ \.\.\.q\.accountScope, \.\.\.filters \}/, '导出的 findMany 没带租户作用域');
  assert.match(fn, /throw new AuditExportTooLargeError/, '超限没有抛业务拒绝');
  assert.doesNotMatch(fn, /take:\s*\d+\b/, '导出不许有写死的行数上限(上限只来自 AUDIT_EXPORT_MAX)');
});

test('⑦ 读侧第一个导出函数仍是 listAdminAudit(adminFirstPaint 按它认读侧)', () => {
  assert.equal(/export async function (\w+)/.exec(read(READ))?.[1], 'listAdminAudit');
});

// ── ⑧ 页面 ───────────────────────────────────────────────────────────────────

test('⑧ 页面:对象类型 + 对象 ID 两个筛选项、导出按钮(loading + 失败透出原因)', () => {
  const src = read(UI);
  assert.match(src, /name="targetType" label="对象类型"/);
  assert.match(src, /name="targetId" label="对象 ID"/);
  assert.match(src, /auditTargetFilterProblem\(/, '提交前没拦「只填一个」');
  assert.match(src, /loading=\{exporting\}/, '导出按钮没有 loading 态');
  assert.match(src, /\/api\/admin\/audit\/export\?/, '导出按钮没有走导出接口');
  const fn = regionFrom(src, 'const exportCsv', 'const seeded', '导出处理函数');
  assert.match(fn, /json\(\)[\s\S]*j\?\.error/, '失败时没有把接口给的原因读出来');
  assert.match(fn, /message\.error\(/, '失败没有 toast');
  assert.match(fn, /params\(\)/, '导出没用与列表同一个 params()');
  assert.doesNotMatch(fn, /cursor/, '导出不带游标(导的是全集不是当前页)');
});

test('⑧ 导出按钮在页头 extra 里(产出下载文件、不进表 → 留页头,admin-design 判据),不在表格工具栏', () => {
  const src = code(read(UI));
  const header = regionFrom(src, '<AdminPageHeader', '<Card>', '页头');
  assert.match(header, /导出 CSV/);
  assert.doesNotMatch(src, /headerTitle=/, '这一页的表格没有 headerTitle');
});

test('⑧ 客户端只引无依赖的筛选叶子(adminAuditFilterSpec),不引会拖进服务端取数层的导出模块', () => {
  const ui = code(read(UI));
  assert.match(ui, /from '@\/lib\/adminAuditFilterSpec'/, '页面没有从筛选叶子引「只填一个」的判定');
  assert.doesNotMatch(ui, /from '@\/lib\/adminAuditExport'/, '页面引了导出模块 —— 它复用 adminRoundExport,会被打包面守卫追到 server-only');
  // 叶子自己只许引 domainError(再多一个依赖,客户端就可能被拖进服务端专属模块)
  const imports = [...code(read('src/lib/adminAuditFilterSpec.ts')).matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ['./domainError'], '筛选叶子的依赖变了');
});

test('⑧ T37:页头说明写明「记录永久保存,系统不会自动清理」', () => {
  assert.match(read(UI), /记录永久保存,系统不会自动清理/);
});

test('⑧ 两侧页面都取对象类型选项并传给表格(逐侧各一条)', () => {
  for (const p of ['src/app/admin/audit/page.tsx', 'src/app/platform/audit/page.tsx']) {
    const src = code(read(p));
    assert.match(src, /listAuditTargetTypes\(\{ accountScope: scope \}\)/, `${p} 没取对象类型选项`);
    assert.match(src, /targetTypes=\{targetTypes\}/, `${p} 没把对象类型选项传给表格`);
  }
});
