// 「法币渠道对账」页第一段 · HTTP E2E(T11a,战役「对账优化」)。只连 betting_test;
// 自建租户 + 自签会话(不依赖外部夹具),按 `BASE_URL` 打一个真在跑的实例
// (与 `e2e-recon-monitor.ts` 同一套写法,已登记进 `scripts/test-rewards.mjs` 的 httpSteps)。
//
// 单独手跑:BASE_URL=http://localhost:3117 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-fiat-recon-page.ts
// 只跑第 ④ 段(搬家前后对照用):末尾加参数 `--phase=before`,它只导入、只打印归一化结果行 `④NORM …`,不碰新接口。
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────
// ① 测量工具:导入一批 3 行(已匹配 / 金额不符 / 挂账各 1)→ 新接口按批次 id 取回恰好 3 行、
//    三种结果各 1;关联订单 / 差错单 id **逐行读库比对**(差错单走库里 `settlementLineId` 这条独立路径,
//    接口走事实键,两条路得出同一个 id 才算对)。再传一次挂账那行 → 第二批的那一行指向**同一张**差错单。
// ② 新接口权限:未登录 401 · 无 `recon.manage` 403 · 租户 B 的会话读租户 A 的批次 id → 404(先读库确认 A 的批次存在)。
// ③ 页面:未登录跳登录 · 无权限弹回首页 · 有权限 200 且页面里有「法币渠道对账」。
// ④ 旧导入接口 `POST /api/admin/settlements` 行为一字不变:同一批输入(四种结果 + 第二批重复认领)的逐行结果
//    归一化后打印成 `④NORM` 行,改前 / 改后各跑一次,两份日志 diff 为空;并核对新接口逐行与导入当次响应一致。
// ⑤ 不动钱:分录数、玩家余额、订单状态 / 已入账金额 / 核对状态,导入与读取前后逐字段不变。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3117';
// 用命令行参数不用环境变量:脚本专用开关不该进部署配置清单(`test/deploymentConfig.test.ts` 扫 `process.env.*`)。
const PHASE = process.argv.includes('--phase=before') ? 'before' : 'after';
const COOKIE = 'bs_admin_session';
const CHANNEL = 'mock-fiat-bank';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t11a-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t11a-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T11a ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

interface Resp { status: number; json: Record<string, unknown> | null; location: string | null; text: string }
async function call(path: string, token?: string, init: { method?: string; body?: unknown } = {}): Promise<Resp> {
  const headers: Record<string, string> = {};
  if (token) headers.cookie = `${COOKIE}=${token}`;
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${BASE}${path}`, {
    method: init.method ?? 'GET', headers, redirect: 'manual',
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try { json = text ? JSON.parse(text) as Record<string, unknown> : null; } catch { /* 页面是 HTML */ }
  let location = res.headers.get('location');
  if (!location && !json) {
    // 页面流式输出时 Next 会把 redirect 写进 200 的正文里(digest / meta refresh),两种形态都认
    // (与 `e2e-operator-security-http.ts` 同一写法)
    // 正文里的 `&` 被转义成 `&amp;`,先还原 —— 否则 `[^;"]+` 会在 `&amp;` 的分号处截断,丢掉 `denied=` 那一半。
    const t = text.replace(/&amp;/g, '&');
    const m = t.match(/NEXT_REDIRECT;(?:replace|push);([^;"]+);/) ?? t.match(/http-equiv="refresh" content="\d+;url=([^"]+)"/);
    if (m) location = m[1];
  }
  return { status: res.status, json, location, text };
}

interface ImportLineOut { reference: string; amount: string; currency: string; outcome: string; matchedOrderId: string | null; reason: string | null }
interface ImportOut { batchId: string; total: number; counts: Record<string, number>; lines: ImportLineOut[] }
interface BatchRow { id: string; channel: string; source: string; status: string; total: number; legacy: boolean; counts: Record<string, number> }
interface DetailLine { id: string; reference: string | null; amount: string; currency: string; outcome: string | null; matchedOrderId: string | null; exceptionId: string | null }

async function importBatch(token: string, source: string, lines: { reference: string; amount: string; currency: string }[]): Promise<ImportOut> {
  const r = await call('/api/admin/settlements', token, { method: 'POST', body: { channel: CHANNEL, source, lines } });
  if (r.status !== 200 || !r.json?.ok) throw new Error(`导入失败:${r.status} ${r.text.slice(0, 200)}`);
  return r.json.data as ImportOut;
}

async function listBatches(token: string): Promise<BatchRow[]> {
  const r = await call('/api/admin/settlements', token);
  if (r.status !== 200 || !r.json?.ok) throw new Error(`批次列表失败:${r.status} ${r.text.slice(0, 200)}`);
  return (r.json.data as { batches: BatchRow[] }).batches;
}

async function detailOf(token: string | undefined, batchId: string): Promise<Resp> {
  return call(`/api/admin/settlements/${encodeURIComponent(batchId)}/lines`, token);
}

async function mkTenant(tag: string, stamp: number) {
  const t = await prisma.tenant.create({ data: { slug: `e2e-t11a-${tag}-${stamp}`, name: `T11a 法币渠道对账 E2E ${tag}` } });
  trackTenant(t.id);
  return t;
}

async function mkOrder(tenantId: string, userId: string, status: 'CREATED' | 'CREDITED' | 'FAILED') {
  // CNY 100 ⇒ 静态汇率 0.14 ⇒ 已入账 1400 分(与 `e2e-recon-statement.ts` 同一口径)
  return prisma.depositOrder.create({
    data: {
      tenantId, userId, method: 'FIAT', channel: CHANNEL, status,
      requestedCurrency: 'CNY', requestedAmount: '100',
      creditedUsdCents: status === 'CREDITED' ? 1400n : 0n,
    },
  });
}

/** 资金三样快照:分录数 · 玩家余额 · 订单状态 / 已入账 / 核对状态。只读,前后逐字段比。 */
async function moneySnapshot(tenantId: string): Promise<string> {
  const journal = await prisma.journalEntry.count({ where: { tenantId } });
  const accounts = await prisma.account.findMany({ where: { tenantId }, select: { id: true, balance: true }, orderBy: { id: 'asc' } });
  const orders = await prisma.depositOrder.findMany({
    where: { tenantId }, select: { id: true, status: true, creditedUsdCents: true, reconStatus: true }, orderBy: { id: 'asc' },
  });
  return JSON.stringify({
    journal,
    accounts: accounts.map((a) => [a.id, a.balance.toString()]),
    orders: orders.map((o) => [o.id, o.status, o.creditedUsdCents.toString(), o.reconStatus]),
  });
}

// ════════════════════════════════════════════════════════════════════════
// ④ 旧导入接口搬家前后一字不变(`--phase=before` 只跑这一段)
// ════════════════════════════════════════════════════════════════════════
async function phase4(stamp: number): Promise<{ tenantId: string; token: string; out1: ImportOut; out2: ImportOut }> {
  console.log('④ 旧导入接口:同一批输入的逐行结果');
  const t = await mkTenant('p4', stamp);
  const op = await seedOperator(t.id, ['recon.manage'], 'p4');
  const player = await prisma.user.create({ data: { tenantId: t.id, username: `t11a-p4-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const oM = await mkOrder(t.id, player.id, 'CREDITED');
  const oX = await mkOrder(t.id, player.id, 'CREDITED');
  const oA = await mkOrder(t.id, player.id, 'CREATED');
  const oF = await mkOrder(t.id, player.id, 'FAILED');
  const noSuch = `t11a-no-such-${stamp}`;
  const labels = new Map<string, string>([[oM.id, 'O_MATCHED'], [oX.id, 'O_MISMATCH'], [oA.id, 'O_AWAITING'], [oF.id, 'O_FAILED'], [noSuch, 'REF_NOSUCH']]);
  const norm = (s: string | null) => {
    if (s === null) return null;
    let out = s;
    for (const [k, v] of labels) out = out.split(k).join(v);
    return out;
  };

  const out1 = await importBatch(op.token, `t11a-p4-${stamp}-1`, [
    { reference: oM.id, amount: '100', currency: 'CNY' },   // 已匹配
    { reference: oX.id, amount: '50', currency: 'CNY' },    // 金额不符
    { reference: oA.id, amount: '100', currency: 'CNY' },   // 待到账
    { reference: oF.id, amount: '100', currency: 'CNY' },   // 挂账(订单状态)
    { reference: noSuch, amount: '100', currency: 'CNY' },  // 挂账(找不到)
  ]);
  const out2 = await importBatch(op.token, `t11a-p4-${stamp}-2`, [
    { reference: oM.id, amount: '100', currency: 'CNY' },   // 重复认领
  ]);
  const listed = await listBatches(op.token);
  const row = (id: string) => {
    const b = listed.find((x) => x.id === id);
    return b ? { channel: b.channel, status: b.status, total: b.total, legacy: b.legacy, counts: b.counts } : null;
  };
  for (const [name, out] of [['batch1', out1], ['batch2', out2]] as const) {
    const normalized = {
      batch: name, total: out.total, counts: out.counts,
      lines: out.lines.map((l) => ({ reference: norm(l.reference), amount: l.amount, currency: l.currency, outcome: l.outcome, matchedOrderId: norm(l.matchedOrderId), reason: norm(l.reason) })),
      listRow: row(out.batchId),
    };
    console.log(`④NORM ${JSON.stringify(normalized)}`);
  }
  check('④a 第一批五行 → 已匹配 1 · 金额不符 1 · 待到账 1 · 挂账 2', out1.total === 5 && out1.counts.MATCHED === 1 && out1.counts.AMOUNT_MISMATCH === 1
    && out1.counts.AWAITING_CREDIT === 1 && out1.counts.SUSPENSE === 2 && out1.counts.DOUBLE_CLAIM === 0, JSON.stringify(out1.counts));
  check('④b 第二批同一订单再认领 → 重复认领 1', out2.total === 1 && out2.counts.DOUBLE_CLAIM === 1, JSON.stringify(out2.counts));
  return { tenantId: t.id, token: op.token, out1, out2 };
}

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);
  const stamp = Date.now();

  if (PHASE === 'before') {
    await phase4(stamp);
    console.log(failed ? '\n❌ 有失败' : '\n全部通过');
    if (failed) process.exitCode = 1;
    return;
  }

  // ════════════════════════════════════════════════════════════════════════
  // 夹具:租户 A(有权限 / 无权限两名操作员 + 一名玩家 + 两张已入账法币单)· 租户 B(一名有权限操作员)
  // ════════════════════════════════════════════════════════════════════════
  const tA = await mkTenant('a', stamp);
  const withPerm = await seedOperator(tA.id, ['recon.manage'], 'with-perm');
  const noPerm = await seedOperator(tA.id, ['approvals.review'], 'no-perm'); // 本租户在职,但没有 recon.manage
  const tB = await mkTenant('b', stamp);
  const opB = await seedOperator(tB.id, ['recon.manage'], 'tenant-b');
  const player = await prisma.user.create({ data: { tenantId: tA.id, username: `t11a-a-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const oMatched = await mkOrder(tA.id, player.id, 'CREDITED');
  const oMismatch = await mkOrder(tA.id, player.id, 'CREDITED');
  const noSuch = `t11a-a-no-such-${stamp}`;

  const moneyBefore = await moneySnapshot(tA.id);

  // ════════════════════════════════════════════════════════════════════════
  // ① 先证明测量工具是对的:3 行各一种结果,逐行读库比对
  // ════════════════════════════════════════════════════════════════════════
  console.log('① 历史批次逐行结果(测量工具)');
  const imp = await importBatch(withPerm.token, `t11a-a-${stamp}-1`, [
    { reference: oMatched.id, amount: '100', currency: 'CNY' },  // 已匹配
    { reference: oMismatch.id, amount: '90', currency: 'CNY' },  // 金额不符
    { reference: noSuch, amount: '100', currency: 'CNY' },       // 挂账
  ]);
  const d1 = await detailOf(withPerm.token, imp.batchId);
  check('①a 新接口 200', d1.status === 200, `${d1.status} ${d1.text.slice(0, 200)}`);
  const apiLines = ((d1.json?.data as { lines?: DetailLine[] } | undefined)?.lines) ?? [];
  const dbLines = await prisma.settlementLine.findMany({ where: { batchId: imp.batchId }, select: { id: true, outcome: true, matchedOrderId: true, reference: true } });
  check('①b 取回行数 = 库里这一批的行数 = 3', apiLines.length === dbLines.length && dbLines.length === 3, `接口 ${apiLines.length} · 库 ${dbLines.length}`);
  const countBy = (xs: { outcome: string | null }[]) => xs.reduce<Record<string, number>>((m, x) => { const k = x.outcome ?? 'null'; m[k] = (m[k] ?? 0) + 1; return m; }, {});
  const apiCounts = countBy(apiLines);
  const dbCounts = countBy(dbLines);
  check('①c 三种结果计数与库一致(已匹配 / 金额不符 / 挂账各 1)', JSON.stringify(Object.entries(apiCounts).sort()) === JSON.stringify(Object.entries(dbCounts).sort())
    && dbCounts.MATCHED === 1 && dbCounts.AMOUNT_MISMATCH === 1 && dbCounts.SUSPENSE === 1, `接口 ${JSON.stringify(apiCounts)} · 库 ${JSON.stringify(dbCounts)}`);
  let orderIdsOk = true;
  let exIdsOk = true;
  const exDetail: string[] = [];
  for (const db of dbLines) {
    const api = apiLines.find((l) => l.id === db.id);
    if (!api || api.matchedOrderId !== db.matchedOrderId || api.outcome !== db.outcome || api.reference !== db.reference) orderIdsOk = false;
    // 差错单的库内事实:走 `settlementLineId`(建单时挂的第一行)这条**独立**路径,不复用接口的事实键算法
    const ex = await prisma.reconException.findFirst({ where: { tenantId: tA.id, settlementLineId: db.id }, select: { id: true } });
    exDetail.push(`${db.outcome}: 接口 ${api?.exceptionId ?? 'null'} · 库 ${ex?.id ?? 'null'}`);
    if ((api?.exceptionId ?? null) !== (ex?.id ?? null)) exIdsOk = false;
  }
  check('①d 每行的关联订单 / 结果 / 单号与库一致', orderIdsOk);
  check('①e 每行的关联差错单与库一致(已匹配那行两边都为空)', exIdsOk, exDetail.join(' | '));
  check('①f 已匹配那行关联订单 = 造的那张已入账单', apiLines.find((l) => l.outcome === 'MATCHED')?.matchedOrderId === oMatched.id);

  // ①′ 同一件事再来一批:第二批那一行指向同一张差错单(复现,不开新单)
  const imp2 = await importBatch(withPerm.token, `t11a-a-${stamp}-2`, [{ reference: noSuch, amount: '100', currency: 'CNY' }]);
  const d2 = await detailOf(withPerm.token, imp2.batchId);
  const l2 = ((d2.json?.data as { lines?: DetailLine[] } | undefined)?.lines) ?? [];
  const firstSuspenseLine = dbLines.find((l) => l.outcome === 'SUSPENSE')!;
  const exFirst = await prisma.reconException.findFirst({ where: { tenantId: tA.id, settlementLineId: firstSuspenseLine.id }, select: { id: true, seenCount: true } });
  check('①g 第二批挂账行指向第一批开的那张差错单(库里 seenCount = 2)', l2.length === 1 && !!exFirst && l2[0].exceptionId === exFirst.id && exFirst.seenCount === 2,
    `接口 ${l2[0]?.exceptionId ?? 'null'} · 库 ${exFirst?.id ?? 'null'} seen=${exFirst?.seenCount ?? '-'}`);

  // ════════════════════════════════════════════════════════════════════════
  // ② 新接口权限
  // ════════════════════════════════════════════════════════════════════════
  console.log('② 新接口权限');
  const unauth = await detailOf(undefined, imp.batchId);
  check('②a 未登录 → 401', unauth.status === 401, String(unauth.status));
  const forbidden = await detailOf(noPerm.token, imp.batchId);
  check('②b 无 recon.manage → 403', forbidden.status === 403, `${forbidden.status} ${forbidden.text.slice(0, 120)}`);
  const aBatchInDb = await prisma.settlementBatch.findUnique({ where: { id: imp.batchId }, select: { tenantId: true } });
  check('②c 前置:A 的批次在库里真实存在且属于 A', aBatchInDb?.tenantId === tA.id);
  const cross = await detailOf(opB.token, imp.batchId);
  check('②d 租户 B 的会话读 A 的批次 id → 404', cross.status === 404, `${cross.status} ${cross.text.slice(0, 200)}`);
  check('②e 404 响应里没有 A 的任何行', !cross.text.includes(oMatched.id) && !cross.text.includes(noSuch));
  const bogus = await detailOf(withPerm.token, `no-such-batch-${stamp}`);
  check('②f 不存在的批次 id → 404', bogus.status === 404, String(bogus.status));

  // ════════════════════════════════════════════════════════════════════════
  // ③ 页面
  // ════════════════════════════════════════════════════════════════════════
  console.log('③ 页面');
  const PAGE = '/admin/reconciliation/fiat';
  const pUnauth = await call(PAGE);
  check('③a 未登录 → 跳登录页', pUnauth.status >= 300 && pUnauth.status < 400 && !!pUnauth.location && /\/admin\/login/.test(pUnauth.location),
    `${pUnauth.status} → ${pUnauth.location}`);
  const pNoPerm = await call(PAGE, noPerm.token);
  const deniedPath = pNoPerm.location ? new URL(pNoPerm.location, BASE).pathname : '';
  // 登录后的页面先流式输出了外壳,拒绝时的跳转可能落在 200 正文里(见 `call`)—— 判据是「被弹去首页的拒绝地址」,不是状态码。
  check('③b 无权限 → 弹回首页(带拒绝原因,不停在本页)', !!pNoPerm.location && deniedPath !== PAGE && /denied/.test(pNoPerm.location ?? ''),
    `${pNoPerm.status} → ${pNoPerm.location}`);
  check('③b′ 无权限时正文里没有本页内容(导入卡片不渲染)', !pNoPerm.text.includes('导入结算文件'));
  const pOk = await call(PAGE, withPerm.token);
  check('③c 有权限 → 200 且页面里有「法币渠道对账」', pOk.status === 200 && pOk.text.includes('法币渠道对账'), String(pOk.status));

  // ════════════════════════════════════════════════════════════════════════
  // ④ 旧导入接口一字不变 + 新接口与导入当次响应逐行一致
  // ════════════════════════════════════════════════════════════════════════
  const p4 = await phase4(stamp);
  for (const out of [p4.out1, p4.out2]) {
    const r = await detailOf(p4.token, out.batchId);
    const lines = ((r.json?.data as { lines?: DetailLine[] } | undefined)?.lines) ?? [];
    const same = lines.length === out.lines.length && out.lines.every((l, i) =>
      lines[i]?.reference === l.reference && lines[i]?.amount === l.amount && lines[i]?.currency === l.currency
      && lines[i]?.outcome === l.outcome && lines[i]?.matchedOrderId === l.matchedOrderId);
    check(`④c 新接口逐行(顺序 · 单号 · 金额 · 币种 · 结果 · 关联订单)= 导入当次响应(${out.total} 行)`, same,
      JSON.stringify(lines.map((l) => l.outcome)));
    const nonMatchedWithoutEx = lines.filter((l) => l.outcome !== 'MATCHED' && !l.exceptionId).length;
    check('④d 每一条对不上的行都挂着差错单', nonMatchedWithoutEx === 0, `缺 ${nonMatchedWithoutEx} 行`);
  }

  // ════════════════════════════════════════════════════════════════════════
  // ⑤ 不动钱
  // ════════════════════════════════════════════════════════════════════════
  console.log('⑤ 不动钱');
  const moneyAfter = await moneySnapshot(tA.id);
  check('⑤ 分录数 · 余额 · 订单状态 / 已入账 / 核对状态前后逐字段一致', moneyAfter === moneyBefore);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T11a 法币渠道对账页 E2E');
