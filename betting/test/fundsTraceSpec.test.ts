import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  parseTraceQuery, traceHref, traceDeepLinkQuery, pickVisibleFacts, linkFor, inferSweepFor, sweepNode, missingObservationNote,
  sortTraceNodes, truncationNotices, journalGrossCents, withdrawalNodes, auditNode, exceptionNode, depositOrderNode,
  observationNode, formatBaseUnits, TRACE_LINK_PERMISSIONS, TRACE_NODE_KINDS, TRACE_LIMITS, TRACE_PAGE_PATH,
  type TraceNode, type TraceNodeKind,
} from '../src/lib/fundsTraceSpec';
import { txHashVariants } from '../src/lib/manualDepositSpec';
import { DEFAULT_ROLE_TEMPLATES, TENANT_MENUS } from '../src/lib/permissions';

// 资金追踪纯层(战役「对账优化」T19a)。读层 / 接口 / 页面的行为由 `scripts/e2e-recon-trace.ts` 走真库真 HTTP 钉;
// 这里钉口径:查询归一 · 可见字段白名单 · 链接按权限 · 归集推断 · 没有链上观测时说什么 · 排序去重 · 截断说明。

const ALL = new Set<string>(TRACE_LINK_PERMISSIONS);
const NONE = new Set<string>();
const HASH = `0x${'ab'.repeat(32)}`;

test('哈希:与人工入账判重同一个归一函数(原样 + 小写),大写贴进来也带出小写写法', () => {
  const upper = `  ${HASH.toUpperCase()}  `;
  const p = parseTraceQuery('hash', upper);
  assert.ok(p.ok && p.type === 'hash');
  if (p.ok && p.type === 'hash') {
    assert.deepEqual(p.hashes, txHashVariants(upper));
    assert.ok(p.hashes.includes(HASH), '大写哈希的变体里必须有小写写法');
    assert.equal(p.q, HASH.toUpperCase(), '去首尾空白');
  }
});

test('查询拒绝:类型不认 / 空 / 太短 / 太长,各有一句人话', () => {
  for (const [t, q, word] of [['foo', 'x', '查询类型'], ['hash', '  ', '请输入'], ['hash', 'ab', '太短'], ['order', 'x'.repeat(201), '太长']] as const) {
    const p = parseTraceQuery(t, q);
    assert.equal(p.ok, false, `${t}/${q.slice(0, 5)}`);
    if (!p.ok) assert.ok(p.reason.includes(word), p.reason);
  }
});

test('地址:0x 开头不区分大小写(EVM),其余原样(TRON base58 大小写敏感)', () => {
  const evm = parseTraceQuery('address', '0xAbCd00000000000000000000000000000000Ef12');
  const tron = parseTraceQuery('address', 'TXYZabc123');
  assert.ok(evm.ok && evm.type === 'address' && evm.caseInsensitive === true);
  assert.ok(tron.ok && tron.type === 'address' && tron.caseInsensitive === false);
});

test('深链(D-599):拼与读同一份;参数非法 = null(页面照常空搜索框,不报错)', () => {
  const href = traceHref({ type: 'hash', q: HASH });
  assert.ok(href.startsWith(`${TRACE_PAGE_PATH}?`));
  const sp = Object.fromEntries(new URL(`http://x${href}`).searchParams);
  assert.deepEqual(traceDeepLinkQuery(sp), { type: 'hash', q: HASH });
  assert.deepEqual(traceDeepLinkQuery({ type: ['order', 'hash'], q: ['o1'] }), { type: 'order', q: 'o1' });
  assert.equal(traceDeepLinkQuery({}), null);
  assert.equal(traceDeepLinkQuery({ type: 'nope', q: 'x' }), null);
  assert.equal(traceDeepLinkQuery({ type: 'hash', q: '' }), null);
  assert.equal(traceDeepLinkQuery({ type: 'hash', q: 'ab' }), null);
});

test('可见字段白名单:审计的操作员邮箱 / IP / metadata、单据 metadata、差错单快照与说明一律不出这一层', () => {
  const audit = pickVisibleFacts('audit', { id: 'a1', action: 'deposit.credit', targetType: 'DepositOrder', targetId: 'o1', actorLabel: 'op@x.com', ip: '10.1.2.3', metadata: { ackRisk: true }, createdAt: new Date(0) });
  assert.deepEqual(Object.keys(audit).sort(), ['action', 'createdAt', 'targetType']);
  const dep = pickVisibleFacts('deposit_order', { id: 'o1', status: 'CREDITED', metadata: { manualReason: '人为确认' }, creditedUsdCents: 100n, proofUrl: 'p' });
  assert.equal('metadata' in dep, false);
  assert.equal('proofUrl' in dep, false);
  assert.equal(dep.creditedUsdCents, '100', 'BigInt 转字符串');
  const exc = pickVisibleFacts('exception', { id: 'e1', oursSnapshot: { a: 1 }, theirsSnapshot: { b: 1 }, closeNote: '说明', reviewApprovalId: 'ap1', notes: [{ body: '评论' }], kind: 'ours_missing' });
  assert.deepEqual(Object.keys(exc).sort(), ['id', 'kind']);
  const wd = pickVisibleFacts('withdrawal', { id: 'w1', metadata: { riskReview: true }, payoutClaimedAt: new Date(), idempotencyKey: 'k' });
  assert.deepEqual(Object.keys(wd), ['id']);
});

test('节点构造都走白名单:整行(含敏感列)喂进去,节点 JSON 里不出现敏感值', () => {
  const at = new Date('2026-09-29T00:00:00Z');
  const n = auditNode({ id: 'a1', action: 'withdrawal.approve', targetType: 'Transaction', targetId: 'w1', actorLabel: 'secret-op@x.com', ip: '10.9.9.9', metadata: { ackRisk: 'SECRET-ACK' }, createdAt: at }, ALL);
  const s = JSON.stringify(n);
  for (const bad of ['secret-op@x.com', '10.9.9.9', 'SECRET-ACK']) assert.equal(s.includes(bad), false, bad);
  const e = exceptionNode({
    id: 'e1', dimension: 'D01', kind: 'ours_missing', status: 'OPEN', severity: 'CRITICAL', source: 'SYSTEM', windowDay: '2026-09-29',
    diffUsdCents: 500n, firstSeenAt: at, closeNote: 'SECRET-NOTE', oursSnapshot: { x: 'SECRET-SNAP' },
  }, ALL);
  const es = JSON.stringify(e);
  assert.equal(es.includes('SECRET-NOTE') || es.includes('SECRET-SNAP'), false);
});

test('链接按权限:没权限不给链接并写明缺哪个权限;提现直达 ?id=,差错台带维度 / 细类', () => {
  const noPerm = linkFor({ kind: 'withdrawal', ref: 'w1' }, NONE);
  assert.equal(noPerm.link, null);
  assert.ok(noPerm.linkNote?.includes('查看提现'), noPerm.linkNote ?? '');
  const wd = linkFor({ kind: 'withdrawal', ref: 'w 1' }, ALL);
  assert.equal(wd.link?.href, '/admin/withdrawals?id=w%201');
  const ex = linkFor({ kind: 'exception', ref: 'e1', exception: { dimension: 'D01', kind: 'ours_missing', windowDay: '2026-09-29' } }, ALL);
  assert.equal(ex.link?.href, '/admin/reconciliation/exceptions?dimension=D01&kind=ours_missing&window=2026-09-29');
});

test('TRACE_LINK_PERMISSIONS 覆盖每一类节点的链接目标(新增目标忘了加,这条红)', () => {
  for (const kind of TRACE_NODE_KINDS) {
    const r = linkFor({ kind: kind as TraceNodeKind, ref: 'x', exception: { dimension: 'D01', kind: 'ours_missing', windowDay: null } }, ALL);
    assert.ok(r.link, `${kind} 在全权限下必须有链接`);
  }
});

test('归集推断:同链 · 同地址(EVM 不分大小写)· 入账之后最近的一次;更早的 / 别的链 / TRON 大小写不同都不算', () => {
  const at = new Date('2026-09-29T10:00:00Z');
  const t = (m: number) => new Date(at.getTime() + m * 60_000);
  const sweeps = [
    { id: 'before', network: 'ETHEREUM', fromAddress: '0xabc', createdAt: t(-5) },
    { id: 'later', network: 'ETHEREUM', fromAddress: '0xABC', createdAt: t(30) },
    { id: 'first', network: 'ETHEREUM', fromAddress: '0xAbc', createdAt: t(10) },
    { id: 'otherchain', network: 'ARBITRUM', fromAddress: '0xabc', createdAt: t(1) },
  ];
  assert.equal(inferSweepFor({ network: 'ETHEREUM', address: '0xabc', at }, sweeps), 'first');
  assert.equal(inferSweepFor({ network: 'ETHEREUM', address: '0xabc', at: t(60) }, sweeps), null, '之后没有归集');
  assert.equal(inferSweepFor({ network: 'TRON', address: 'TAbc', at }, [{ id: 'x', network: 'TRON', fromAddress: 'tabc', createdAt: t(1) }]), null);
  assert.equal(inferSweepFor({ network: null, address: '0xabc', at }, sweeps), null);
});

test('归集节点:推断的标 inferred 且说明写明推断依据;直接命中的不标', () => {
  const row = { id: 's1', network: 'ETHEREUM', fromAddress: '0xa', toAddress: '0xt', txHash: '0xh', usdCents: 100n, status: 'VERIFIED', createdAt: new Date(0) };
  const inf = sweepNode(row, true, ALL);
  assert.equal(inf.inferred, true);
  assert.ok(inf.detail.startsWith('推断'), inf.detail);
  assert.equal(sweepNode(row, false, ALL).inferred, false);
});

test('没有链上观测:不留空白 —— 当天没取数 / 取过数(带选址规模)/ 取过数没记范围', () => {
  assert.ok(missingObservationNote('2026-09-29', null).includes('还没有链上取数记录'));
  const sel = missingObservationNote('2026-09-29', { windowDate: '2026-09-29', scanPlan: { mode: 'SELECTED', planned: 50, fullSet: 900, truncated: 3 } });
  assert.ok(sel.includes('这个地址当天(2026-09-29)不在取数范围内,没有链上观测'), sel);
  assert.ok(sel.includes('按选址') && sel.includes('计划 50') && sel.includes('全集 900') && sel.includes('截掉 3'), sel);
  const old = missingObservationNote('2026-09-29', { windowDate: '2026-09-29', scanPlan: null });
  assert.ok(old.includes('不在取数范围内') && old.includes('没有记录取数范围'), old);
});

test('排序:按时刻升序,同一时刻按环节先后;同一行被两条路径找到只留一个', () => {
  const mk = (key: string, at: string, kind: TraceNodeKind) => ({ key, at, kind } as unknown as TraceNode);
  const out = sortTraceNodes([
    mk('audit:1', '2026-09-29T00:00:00Z', 'audit'), mk('deposit_order:1', '2026-09-29T00:00:00Z', 'deposit_order'),
    mk('sweep:1', '2026-09-28T00:00:00Z', 'sweep'), mk('deposit_order:1', '2026-09-29T00:00:00Z', 'deposit_order'),
  ]);
  assert.deepEqual(out.map((n) => n.key), ['sweep:1', 'deposit_order:1', 'audit:1']);
});

test('截断说明:取满上限必须说出来,没取满不说', () => {
  assert.deepEqual(truncationNotices({ orders: TRACE_LIMITS.orders - 1 }), []);
  const n = truncationNotices({ orders: TRACE_LIMITS.orders, audits: TRACE_LIMITS.audits });
  assert.equal(n.length, 2);
  assert.ok(n[0].includes(`充值单只列了最近 ${TRACE_LIMITS.orders} 条`), n[0]);
});

test('凭证金额 = 正分录之和;提现:排队中一个节点,已广播 / 到账带出款回执', () => {
  assert.equal(journalGrossCents([500n, -500n]), 500n);
  assert.equal(journalGrossCents([300n, 200n, -500n]), 500n);
  const base = { id: 'w1', status: 'PROCESSING', amount: 5000n, currency: 'USD', network: 'ETHEREUM', toAddress: '0xto', txHash: null, payoutError: null, createdAt: new Date(0), updatedAt: new Date(1000) };
  assert.equal(withdrawalNodes({ ...base, payoutStatus: 'QUEUED' }, 'p', ALL).length, 1);
  const two = withdrawalNodes({ ...base, status: 'COMPLETED', payoutStatus: 'CONFIRMED', txHash: HASH }, 'p', ALL);
  assert.deepEqual(two.map((n) => n.stage), ['提现申请', '出款回执']);
  assert.equal(two[1].status.value, 'CONFIRMED');
});

test('充值单节点与观测节点:金额、说明、事实键前段作单号', () => {
  const at = new Date('2026-09-29T00:00:00Z');
  const d = depositOrderNode({
    id: 'o1', method: 'CRYPTO', channel: 'ethereum', status: 'CREDITED', reconStatus: 'NOT_REQUIRED', requestedCurrency: 'USDC', requestedAmount: '10',
    creditedUsdCents: 1000n, network: 'ETHEREUM', address: '0xa', txHash: HASH, payerRef: null, createdAt: at, creditedAt: at, metadata: { s: 'SECRET' },
  }, 'alice', ALL);
  assert.equal(d.usdCents, '1000');
  assert.equal(JSON.stringify(d).includes('SECRET'), false);
  const o = observationNode({ id: 'ob1', dimension: 'CHAIN:ETHEREUM', windowDate: '2026-09-29', sourceKind: 'SAME_SOURCE', factKey: `${HASH}:3`, raw: { value: '10000000', token: 'USDC', from: '0xf', to: '0xa' }, observedAt: at }, 6, ALL);
  assert.equal(o.ref, HASH);
  assert.ok(o.detail.includes('10 USDC'), o.detail);
  assert.equal(formatBaseUnits('1500000', 6), '1.5');
  assert.equal(formatBaseUnits('15', null), '15(最小单位)');
});

test('权限(PO 定 D-598):页面与菜单用 deposits.view,挂「对账」组;预置「客服」模板带 deposits.view', () => {
  const m = TENANT_MENUS.find((x) => x.path === '/admin/reconciliation/trace');
  assert.ok(m, '菜单必须登记');
  assert.equal(m?.perm, 'deposits.view');
  assert.equal(m?.group, 'recon');
  const cs = DEFAULT_ROLE_TEMPLATES.find((t) => t.name === '客服');
  assert.ok(cs?.permissions.includes('deposits.view'));
  const page = readFileSync(join(__dirname, '../src/app/admin/reconciliation/trace/page.tsx'), 'utf8');
  const route = readFileSync(join(__dirname, '../src/app/api/admin/reconciliation/trace/route.ts'), 'utf8');
  assert.match(page, /pageGuard\('deposits\.view', \{ tenantOnly: true \}\)/);
  assert.match(route, /adminScope\('deposits\.view', \{ tenantOnly: true \}\)/);
});

test('读层不许用跨租户的 findTxHashUse,也不复用玩家端自助回扫(它会入账)', () => {
  const src = readFileSync(join(__dirname, '../src/lib/fundsTrace.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.equal(/findTxHashUse\s*\(/.test(src), false);
  assert.equal(/depositRescan|rescanDeposit/.test(src), false);
  assert.equal(/\.(create|update|upsert|delete)(Many)?\(/.test(src), false, '只读:读层不许有写库调用');
});
