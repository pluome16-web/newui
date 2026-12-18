// 余额调节页 HTTP E2E(T15 第③段,战役「对账优化」,任务卡 §3 ⑨ 接口部分 + 差错台 `?id=` 深链)。只连 betting_test;
// 自建租户 + 自签会话。HTTP 部分按 `BASE_URL` 打一个真在跑的实例(PLATFORM_ADMIN_HOST 置空)。
//
// 单独手跑:BASE_URL=http://localhost:3177 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-close-page.ts
//
// 为什么单开一条、不补进第②段的 `e2e-recon-balance-sheet.ts`:那一条是服务层(不起实例,聚合器里排在服务层段),
// 本页要验的是**接口与页面**(401 / 403 / 租户只取会话 / 首屏直出 / 深链)—— 只有真发 HTTP 才打得到。
// 调节表行由第②段纯层的 `judgeSheet` + `itemsToJson` 产出后直接落库(与 `writeSheet` 同一对函数,不经读链 / 读订单),
// 页面只读表,所以夹具只需要表行本身;算表本身的 ①–⑧ 在第②段那条 E2E。
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────────
// ⑨ 权限与隔离:未登录 401 · 没有 recon.manage 403 · 别的租户的表读不到(同通道同日两边各有一行,各看各的,
//    且 B 那一行更晚落库 —— 读层丢了租户条件,A 的「当前结论」就会变成 B 的);页面三态(跳登录 / 弹回 / 200)。
// 逐字段 = 库:每格取 createdAt 最新的那一行,我方 / 对方 / 截止时刻 / 块号 / 结论 与库里那一行一致;重算次数。
// 三态:平 · 不平(差额 + 直达 recon_unbalanced 差错单)· 核不了(我方 / 对方写「取不到」、原因 = 库里的 unresolvedReason,不当 0)。
// 期初口径 C:常驻项标出起算日(= 库里 openingMinor 非空的最早那一行的日期),排在最前。
// 调节项链接:差错台 `?id=` · 提现页 `?id=`(带「切到全部」提示)· 资金追踪 `?type=hash`(归集按库里哈希)/ `?type=order` · 出金登记页签;
//    没有提现 / 充值查看权限 → 不给链接并说明;别的租户的归集 id 查不到哈希。
// 差错台 `?id=` 深链:带参数打开首屏(服务端直出)即有那张单、且只有那一张;别的租户的单号打开是空的;列表接口 `?id=` 同口径。
// 只读:全程本租户分录数 / 账户余额 / 调节表行数前后不变。
// L-209:所有模块 import 之后才摘平台第三方 key,并拦截一切非本地请求,末尾断言非本地请求 0 次。
import crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { openOrRecur } from '../src/lib/reconExceptions';
import { reconExceptionKind } from '../src/lib/reconExceptionSpec';
import {
  SheetItemsBuilder, judgeSheet, itemsToJson, reconUnbalancedDedupeKey, fiatChannelKey,
} from '../src/lib/reconBalanceSheetSpec';
import { sheetAmountText, WITHDRAWAL_LINK_NOTE, type SheetView } from '../src/lib/reconBalanceSheetViewSpec';
import { runE2E, trackTenant, purgeTenants, countTenantRows, onCleanup } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

// ── L-209:import 全部完成之后才摘 key、装拦截 ──
const KEY_ENVS = ['TRONSCAN_API_KEY', 'ETHERSCAN_API_KEY', 'TRONGRID_API_KEY'] as const;
const savedKeys: Record<string, string | undefined> = {};
for (const k of KEY_ENVS) { savedKeys[k] = process.env[k]; delete process.env[k]; }
const externalCalls: string[] = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|\?|$)/.test(url)) {
    externalCalls.push(url.replace(/\?.*$/, '?…'));
    throw new Error('E2E 拦截:不许发非本地请求');
  }
  return origFetch(input, init);
}) as typeof fetch;

const BASE = process.env.BASE_URL ?? 'http://localhost:3177';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

// 远离真实日期的窗口日,别的会话的表不会落在这里。
const D0 = '2031-03-10';
const D1 = '2031-03-11';
const NET = 'ARBITRUM';
const CONTRACT = '0x' + 'ab'.repeat(20);
const CK = `crypto:${NET}:${CONTRACT}`;
const FK = fiatChannelKey('sgpay');

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t15c-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t15c-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T15c ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex'); // 只进内存与 Cookie 头,不打印
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

async function getRaw(token: string | null, path: string, manual = false) {
  const headers: Record<string, string> = {};
  if (token) headers.cookie = `${COOKIE}=${token}`;
  const r = await fetch(`${BASE}${path}`, { headers, redirect: manual ? 'manual' : 'follow' });
  const text = await r.text();
  let location = r.headers.get('location');
  if (!location && manual) {
    const t = text.replace(/&amp;/g, '&');
    const m = t.match(/NEXT_REDIRECT;(?:replace|push);([^;"]+);/) ?? t.match(/http-equiv="refresh" content="\d+;url=([^"]+)"/);
    if (m) location = m[1];
  }
  return { status: r.status, text, location };
}

interface CloseJson { range: { from: string; to: string }; channels: { channelKey: string }[]; rows: SheetView[] }
async function closeApi(token: string | null, qs: Record<string, string>) {
  const r = await getRaw(token, `/api/admin/reconciliation/close?${new URLSearchParams(qs).toString()}`);
  let body: { ok?: boolean; data?: CloseJson; error?: string } = {};
  try { body = JSON.parse(r.text); } catch { /* 非 JSON */ }
  return { status: r.status, text: r.text, body };
}
async function excApi(token: string | null, qs: Record<string, string>) {
  const r = await getRaw(token, `/api/admin/reconciliation/exceptions?${new URLSearchParams(qs).toString()}`);
  let body: { ok?: boolean; data?: { rows: { id: string }[]; total: number }; error?: string } = {};
  try { body = JSON.parse(r.text); } catch { /* 非 JSON */ }
  return { status: r.status, body };
}

/** 用第②段纯层判一次、按 `writeSheet` 的同一形状落一行(createdAt 可控,用来造「同一天两行」)。 */
async function putSheet(p: {
  tenantId: string; channelKey: string; windowDate: string; unit: string; decimals: number | null;
  cutoffAt: Date | null; blockNumber: bigint | null; oursMinor: bigint | null; theirsMinor: bigint | null;
  items: SheetItemsBuilder; anchorOpening?: bigint | null; createdAt: Date; coverageJson?: Prisma.InputJsonValue;
  oursReason?: string; theirsReason?: string;
}) {
  const jd = judgeSheet({
    channelKey: p.channelKey, oursMinor: p.oursMinor, theirsMinor: p.theirsMinor, items: p.items.build(),
    oursUnknownReason: p.oursReason ?? null, theirsUnknownReason: p.theirsReason ?? null, anchorOpening: p.anchorOpening,
  });
  return prisma.reconBalanceSheet.create({
    data: {
      tenantId: p.tenantId, channelKey: p.channelKey, windowDate: p.windowDate, cutoffAt: p.cutoffAt, blockNumber: p.blockNumber,
      unit: p.unit, decimals: p.decimals, oursMinor: p.oursMinor, theirsMinor: p.theirsMinor, openingMinor: jd.openingToWrite,
      itemsJson: itemsToJson(jd.items) as unknown as Prisma.InputJsonValue, outcome: jd.outcome, unresolvedReason: jd.unresolvedReason,
      ...(p.coverageJson !== undefined ? { coverageJson: p.coverageJson } : {}), createdAt: p.createdAt,
    },
  });
}

async function ledgerFingerprint(tenantIds: string[]) {
  const [je, acc, sheets] = await Promise.all([
    prisma.journalEntry.count({ where: { tenantId: { in: tenantIds } } }),
    prisma.account.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true, balance: true }, orderBy: { id: 'asc' } }),
    prisma.reconBalanceSheet.count({ where: { tenantId: { in: tenantIds } } }),
  ]);
  return j({ je, acc, sheets });
}

async function main() {
  onCleanup('还原平台第三方 key 与 fetch(不打印)', async () => {
    globalThis.fetch = origFetch;
    for (const k of KEY_ENVS) { if (savedKeys[k] !== undefined) process.env[k] = savedKeys[k]; else delete process.env[k]; }
  });
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const tA = await prisma.tenant.create({ data: { slug: `e2e-t15c-a-${stamp}`, name: 'T15c 余额调节页 E2E · A', status: 'ACTIVE', config: { timezone: 0 } } });
  trackTenant(tA.id);
  const tB = await prisma.tenant.create({ data: { slug: `e2e-t15c-b-${stamp}`, name: 'T15c 余额调节页 E2E · B(隔离对照)', status: 'ACTIVE', config: { timezone: 0 } } });
  trackTenant(tB.id);

  const FULL = ['recon.manage', 'withdrawals.view', 'deposits.view'];
  const full = await seedOperator(tA.id, FULL, 'full');
  const reconOnly = await seedOperator(tA.id, ['recon.manage'], 'recon-only');
  const noRecon = await seedOperator(tA.id, ['deposits.view', 'withdrawals.view'], 'no-recon');
  const opB = await seedOperator(tB.id, FULL, 'b');

  // ── 夹具:差错单 · 归集记录 ─────────────────────────────────────────────
  const mkExc = (tenantId: string, dimension: string, kind: Parameters<typeof reconExceptionKind>[0], dedupeKey: string, windowDay: string) =>
    openOrRecur({
      tenantId, source: 'SYSTEM', dimension, kind: reconExceptionKind(kind), dedupeKey, oursSnapshot: {}, theirsSnapshot: {},
      diffMinor: null, diffUsdCents: null, diffUnit: null, windowDay, actor: null, actorLabel: 'T15c E2E 夹具',
    }).then((r) => r.exception);
  const excUnbal = await mkExc(tA.id, 'D22', 'recon_unbalanced', reconUnbalancedDedupeKey(CK, D1), D1);
  const excFrozen = await mkExc(tA.id, 'D04', 'token_frozen', `D04:token_frozen:${NET}:0xaddr${stamp}:${CONTRACT}`, D1);
  const excB = await mkExc(tB.id, 'D04', 'token_frozen', `D04:token_frozen:${NET}:0xbaddr${stamp}:${CONTRACT}`, D1);
  const hashA = `0x${crypto.randomBytes(32).toString('hex')}`;
  const sweepA = await prisma.sweepRecord.create({
    data: { tenantId: tA.id, network: NET, fromAddress: '0x' + '01'.repeat(20), toAddress: '0x' + '02'.repeat(20), baseUnits: 10n, usdCents: 1n, txHash: hashA, tokenContract: CONTRACT },
  });
  const sweepB = await prisma.sweepRecord.create({
    data: { tenantId: tB.id, network: NET, fromAddress: '0x' + '03'.repeat(20), toAddress: '0x' + '04'.repeat(20), baseUnits: 10n, usdCents: 1n, txHash: `0x${crypto.randomBytes(32).toString('hex')}`, tokenContract: CONTRACT },
  });
  const wdId = `wd${stamp}`;
  const orderId = `od${stamp}`;
  const mwId = `mw${stamp}`;

  // ── 夹具:调节表 ─────────────────────────────────────────────────────────
  const t0 = new Date(Date.now() - 10 * 60_000);
  const at = (min: number) => new Date(t0.getTime() + min * 60_000);
  // A · 加密 · D0:起算日(期初 = 对方 − 调节后我方 = 7 USDT),平。
  const a0 = await putSheet({
    tenantId: tA.id, channelKey: CK, windowDate: D0, unit: 'USDT', decimals: 6, cutoffAt: new Date(`${D0}T23:00:00Z`), blockNumber: 1_000_000n,
    oursMinor: 100_000_000n, theirsMinor: 107_000_000n, items: new SheetItemsBuilder(), anchorOpening: null, createdAt: at(0),
    coverageJson: { treasuryMinor: '97000000', depositSegmentMinor: '10000000', d04RunId: 'r0', d04WindowDate: D0, scannedCount: 8, expectedCount: 10, coverageDoubtCount: 1 },
  });
  // A · 加密 · D1:先落一行核不了(定时),再落一行不平(处置后重算)—— 当前结论 = 后一行。
  const a1old = await putSheet({
    tenantId: tA.id, channelKey: CK, windowDate: D1, unit: 'USDT', decimals: 6, cutoffAt: null, blockNumber: null,
    oursMinor: null, theirsMinor: null, oursReason: '截止时刻不存在(对方余额没取到)', theirsReason: '国库地址余额读取失败',
    items: new SheetItemsBuilder(), anchorOpening: 7_000_000n, createdAt: at(1),
  });
  const b1 = new SheetItemsBuilder();
  b1.add('in_transit_out', 30_000_000n, { type: 'withdrawal', id: wdId });
  b1.add('sweep_in_transit', 5_000_000n, { type: 'sweep', id: sweepA.id });
  b1.add('sweep_in_transit', 1_000_000n, { type: 'sweep', id: sweepB.id }); // 别的租户的归集 id:查不到哈希,退回资金归集页
  b1.add('in_transit_in_treasury', 2_000_000n, { type: 'order', id: orderId });
  b1.add('exc:D04:token_frozen', null, { type: 'exception', id: excFrozen.id });
  const a1 = await putSheet({
    tenantId: tA.id, channelKey: CK, windowDate: D1, unit: 'USDT', decimals: 6, cutoffAt: new Date(`${D1}T23:00:00Z`), blockNumber: 1_000_500n,
    oursMinor: 200_000_000n, theirsMinor: 300_000_000n, items: b1, anchorOpening: 7_000_000n, createdAt: at(2),
  });
  // A · 法币 · D1:核不了(当天没有余额快照),带一笔待生效出金登记。
  const bf = new SheetItemsBuilder();
  bf.add('fiat_withdrawal_pending', 5000n, { type: 'merchant_withdrawal', id: mwId });
  const af = await putSheet({
    tenantId: tA.id, channelKey: FK, windowDate: D1, unit: 'CNY', decimals: null, cutoffAt: null, blockNumber: null,
    oursMinor: null, theirsMinor: null, oursReason: '缺前一天的余额快照', theirsReason: '当日无余额快照', items: bf, createdAt: at(3),
  });
  // B · 同一通道同一天,**比 A 晚落库**:读层丢了租户条件,A 的当前结论就会变成这一行。
  const bB = new SheetItemsBuilder();
  bB.add('exc:D04:token_frozen', null, { type: 'exception', id: excB.id });
  const b1row = await putSheet({
    tenantId: tB.id, channelKey: CK, windowDate: D1, unit: 'USDT', decimals: 6, cutoffAt: new Date(`${D1}T22:00:00Z`), blockNumber: 999n,
    oursMinor: 424_242n, theirsMinor: 424_242n, items: bB, anchorOpening: 0n, createdAt: at(5),
  });

  check('前置:A 的 D0 是起算日(openingMinor = 7 USDT)、D1 两行都不写期初', a0.openingMinor === 7_000_000n && a1.openingMinor === null && a1old.openingMinor === null, j({ a0: a0.openingMinor, a1: a1.openingMinor }));
  check('前置:A 的 D1 当前行 = 不平、旧行 = 核不了;法币 = 核不了;B 的那一行 = 平', a1.outcome === 'UNBALANCED' && a1old.outcome === 'UNRESOLVABLE' && af.outcome === 'UNRESOLVABLE' && b1row.outcome === 'BALANCED',
    j([a1.outcome, a1old.outcome, af.outcome, b1row.outcome]));

  const before = await ledgerFingerprint([tA.id, tB.id]);

  // ── ⑨ 权限与隔离 ───────────────────────────────────────────────────────────
  console.log('⑨ 权限与隔离');
  const r401 = await closeApi(null, { from: D0, to: D1 });
  check('⑨ 未登录 → 401', r401.status === 401, `${r401.status}`);
  const r403 = await closeApi(noRecon.token, { from: D0, to: D1 });
  check('⑨ 没有 recon.manage → 403', r403.status === 403, `${r403.status}`);
  const rA = await closeApi(full.token, { from: D0, to: D1 });
  const rowsA = rA.body.data?.rows ?? [];
  check('⑨ A:200,恰好自己的三行(加密 D0 / 加密 D1 / 法币 D1)', rA.status === 200 && rowsA.length === 3, `${rA.status} ${j(rowsA.map((r) => [r.channelKey, r.windowDate, r.id]))}`);
  check('⑨ A 的返回体里没有 B 的表 / 差错单 / 归集哈希', ![b1row.id, excB.id].some((id) => rA.text.includes(id)) && !rA.text.includes('0.424242'), '');
  const rB = await closeApi(opB.token, { from: D0, to: D1 });
  const rowsB = rB.body.data?.rows ?? [];
  check('⑨ B 只读到自己那一行(同通道同日),A 的三行一行都不在', rB.status === 200 && rowsB.length === 1 && rowsB[0].id === b1row.id && ![a0.id, a1.id, af.id, excUnbal.id].some((id) => rB.text.includes(id)), j(rowsB.map((r) => r.id)));
  check('⑨ B 的通道下拉只有自己的通道', j(rB.body.data?.channels.map((c) => c.channelKey)) === j([CK]), j(rB.body.data?.channels));

  // ── 逐字段 = 库 ─────────────────────────────────────────────────────────────
  console.log('逐字段 = 库');
  const find = (ck: string, d: string) => rowsA.find((r) => r.channelKey === ck && r.windowDate === d);
  const v0 = find(CK, D0); const v1 = find(CK, D1); const vf = find(FK, D1);
  for (const [label, v, db] of [['加密 D0', v0, a0], ['加密 D1', v1, a1], ['法币 D1', vf, af]] as const) {
    const ok = !!v && v.id === db.id && v.outcome === db.outcome
      && v.oursText === (sheetAmountText(db.oursMinor, db.unit, db.decimals) ?? '取不到')
      && v.theirsText === (sheetAmountText(db.theirsMinor, db.unit, db.decimals) ?? '取不到')
      && v.cutoffAt === (db.cutoffAt ? db.cutoffAt.toISOString() : null)
      && v.blockNumber === (db.blockNumber === null ? null : db.blockNumber.toString());
    check(`${label}:id / 结论 / 我方 / 对方 / 截止时刻 / 块号 与库里那一行一致`, ok, j({ v, db: { id: db.id, outcome: db.outcome, ours: db.oursMinor, theirs: db.theirsMinor } }));
  }
  check('⑨ A 的加密 D1 当前结论是 A 自己那一行(B 同通道同日那一行更晚落库,不许顶替)', v1?.id === a1.id && v1?.theirsText === '300 USDT', j({ id: v1?.id, theirs: v1?.theirsText }));
  check('同一天两行:取 createdAt 最新那一行(不平),重算次数 = 2', v1?.id === a1.id && v1?.versions === 2, j({ id: v1?.id, versions: v1?.versions }));
  check('排序:日期倒序', rowsA[rowsA.length - 1]?.windowDate === D0, j(rowsA.map((r) => r.windowDate)));

  // ── 三态 ────────────────────────────────────────────────────────────────────
  console.log('三态');
  check('平:D0 结论「平」、调节后与对方相符', v0?.outcomeText === '平' && v0?.outcomeDetail === '调节后与对方相符' && v0?.diffText === '0 USDT', j(v0 && { t: v0.outcomeText, d: v0.outcomeDetail, diff: v0.diffText }));
  // 调节后我方 = 200 + 7(期初)+ 30(在途出)− 6(归集在途)+ 2(在途入)= 233;对方 300 → 差 67
  check('不平:D1 结论格写「对方 − 调节后我方 = 67 USDT」', v1?.outcomeText === '不平' && v1?.outcomeDetail === '对方 − 调节后我方 = 67 USDT' && v1?.adjustedText === '233 USDT', j(v1 && { d: v1.outcomeDetail, adj: v1.adjustedText }));
  check('不平:直达这一天这个通道的 recon_unbalanced 差错单(差错台 ?id=)', v1?.unbalancedExceptionLink?.href === `/admin/reconciliation/exceptions?id=${excUnbal.id}`, j(v1?.unbalancedExceptionLink));
  check('核不了:我方 / 对方写「取不到」、截止时刻为空并说明,不当 0', vf?.oursText === '取不到' && vf?.theirsText === '取不到' && vf?.cutoffAt === null && (vf?.cutoffNote ?? '').includes('对方余额没取到'), j(vf && { o: vf.oursText, t: vf.theirsText, c: vf.cutoffNote }));
  check('核不了:原因 = 库里的 unresolvedReason,结论格与原因同一句;不给调节后与差额',
    !!af.unresolvedReason && vf?.unresolvedReason === af.unresolvedReason && vf?.outcomeDetail === af.unresolvedReason && vf?.adjustedText === null && vf?.diffText === null,
    j({ db: af.unresolvedReason, v: vf?.outcomeDetail }));

  // ── 期初口径 C ──────────────────────────────────────────────────────────────
  console.log('期初口径 C');
  const op1 = v1?.items[0];
  check('D1 的第一项是期初常驻项,标出起算日 D0(= 库里 openingMinor 非空最早那一行)', op1?.kind === 'opening' && op1.standing && op1.label === `期初未解释差额(起算日 ${D0})` && op1.amountText === '7 USDT', j(op1));
  check('D0 当天:期初项说明写「本日就是起算日」', /本日就是起算日/.test(v0?.items.find((i) => i.kind === 'opening')?.why ?? ''), j(v0?.items));
  check('法币没有期初项(链式)', !vf?.items.some((i) => i.kind === 'opening'), j(vf?.items.map((i) => i.kind)));

  // ── 调节项链接 ───────────────────────────────────────────────────────────────
  console.log('调节项链接');
  const it = (v: SheetView | undefined, kind: string) => v?.items.find((i) => i.kind === kind);
  const wLink = it(v1, 'in_transit_out')?.links[0];
  check('提现 → /admin/withdrawals?id=,带「切到全部」提示', wLink?.href === `/admin/withdrawals?id=${wdId}` && wLink?.note === WITHDRAWAL_LINK_NOTE, j(wLink));
  const sw = it(v1, 'sweep_in_transit')?.links ?? [];
  check('归集 → 资金追踪 ?type=hash(按库里本租户那笔的哈希)', sw.find((l) => l.id === sweepA.id)?.href === `/admin/reconciliation/trace?type=hash&q=${hashA}`, j(sw));
  check('⑨ 别的租户的归集 id:查不到哈希,退回资金归集页并写明单号', sw.find((l) => l.id === sweepB.id)?.href === '/admin/sweep' && (sw.find((l) => l.id === sweepB.id)?.note ?? '').includes(sweepB.id), j(sw));
  check('充值单 → 资金追踪 ?type=order', it(v1, 'in_transit_in_treasury')?.links[0]?.href === `/admin/reconciliation/trace?type=order&q=${orderId}`, j(it(v1, 'in_transit_in_treasury')?.links));
  const fz = it(v1, 'exc:D04:token_frozen');
  check('差错单附注项 → 差错台 ?id=,方向「附注(不入式)」', fz?.links[0]?.href === `/admin/reconciliation/exceptions?id=${excFrozen.id}` && fz?.directionText === '附注(不入式)', j(fz));
  check('法币出金登记 → 法币渠道对账「余额粗核」页签', it(vf, 'fiat_withdrawal_pending')?.links[0]?.href === '/admin/reconciliation/fiat?tab=balance', j(it(vf, 'fiat_withdrawal_pending')?.links));
  const rOnly = await closeApi(reconOnly.token, { from: D1, to: D1, channel: CK });
  const roLinks = rOnly.body.data?.rows[0]?.items.find((i) => i.kind === 'in_transit_out')?.links[0];
  check('只有 recon.manage:提现不给链接并写明缺哪个权限;差错单链接照给', rOnly.status === 200 && roLinks?.href === null && /需要「.+」权限/.test(roLinks?.note ?? '')
    && rOnly.body.data?.rows[0]?.items.find((i) => i.kind === 'exc:D04:token_frozen')?.links[0]?.href === `/admin/reconciliation/exceptions?id=${excFrozen.id}`, j(roLinks));

  // ── 筛选与默认范围 ───────────────────────────────────────────────────────────
  console.log('筛选与默认范围');
  const rDef = await closeApi(full.token, {});
  check('不带日期:以本租户最新一张表的日期为止往前 7 天', rDef.body.data?.range.to === D1 && rDef.body.data?.range.from === '2031-03-05' && (rDef.body.data?.rows.length ?? 0) === 3, j(rDef.body.data?.range));
  const rOut = await closeApi(full.token, { from: D0, to: D1, outcome: 'UNRESOLVABLE' });
  check('结论筛「核不了」:只剩法币那一行(加密 D1 的当前结论是不平,旧的核不了那行不冒出来)', j(rOut.body.data?.rows.map((r) => r.id)) === j([af.id]), j(rOut.body.data?.rows.map((r) => r.id)));
  const rCh = await closeApi(full.token, { from: D0, to: D1, channel: FK });
  check('通道筛:只剩法币那一行', j(rCh.body.data?.rows.map((r) => r.id)) === j([af.id]), j(rCh.body.data?.rows.map((r) => r.id)));
  const rBad = await closeApi(full.token, { from: '2031-01-01', to: '2031-03-11' });
  check('超过 31 天 → 400 且原因可读', rBad.status === 400 && (rBad.body.error ?? '').includes('31'), rBad.text);

  // ── 页面三态与首屏 ───────────────────────────────────────────────────────────
  console.log('页面');
  const page = await getRaw(full.token, `/admin/reconciliation/close?from=${D0}&to=${D1}`);
  check('页面 200,首屏(服务端直出)里有 A 的三张表、没有 B 的', page.status === 200 && [a0.id, a1.id, af.id].every((id) => page.text.includes(id)) && !page.text.includes(b1row.id), `${page.status}`);
  const pageAnon = await getRaw(null, '/admin/reconciliation/close', true);
  check('页面未登录 → 跳登录', (pageAnon.location ?? '').includes('login'), `${pageAnon.status} ${pageAnon.location}`);
  const pageNo = await getRaw(noRecon.token, `/admin/reconciliation/close?from=${D0}&to=${D1}`, true);
  check('页面没有 recon.manage → 弹回首页(带拒绝原因)且正文不带数据', /denied/.test(pageNo.location ?? '') && !pageNo.text.includes(a1.id), `${pageNo.status} → ${pageNo.location}`);
  const pageBadQ = await getRaw(full.token, '/admin/reconciliation/close?from=nope&to=2031-99-99');
  check('页面参数非法:照常 200 按默认范围打开', pageBadQ.status === 200 && pageBadQ.text.includes(a1.id), `${pageBadQ.status}`);

  // ── 差错台 ?id= 深链 ─────────────────────────────────────────────────────────
  console.log('差错台 ?id=');
  const excPage = await getRaw(full.token, `/admin/reconciliation/exceptions?id=${excFrozen.id}`);
  check('差错台 ?id= 打开 200,首屏(服务端直出)里就有那张单(去重键在)', excPage.status === 200 && excPage.text.includes(excFrozen.dedupeKey), `${excPage.status}`);
  check('差错台 ?id= 首屏只有那一张(同租户另一张单的去重键不在)', !excPage.text.includes(excUnbal.dedupeKey), '');
  const excPageB = await getRaw(full.token, `/admin/reconciliation/exceptions?id=${excB.id}`);
  check('⑨ 差错台 ?id= 别的租户的单号:200、首屏里没有那张单', excPageB.status === 200 && !excPageB.text.includes(excB.dedupeKey), `${excPageB.status}`);
  const lA = await excApi(full.token, { view: 'all', id: excFrozen.id });
  check('列表接口 ?id=:恰好那一张', lA.status === 200 && lA.body.data?.total === 1 && lA.body.data.rows[0]?.id === excFrozen.id, j(lA.body.data));
  const lB = await excApi(full.token, { view: 'all', id: excB.id });
  check('⑨ 列表接口 ?id= 别的租户的单号 → 0 张', lB.status === 200 && lB.body.data?.total === 0, j(lB.body.data));
  const lBad = await excApi(full.token, { view: 'all', id: "x' or 1=1" });
  check('列表接口 ?id= 形状不对 → 400', lBad.status === 400, `${lBad.status}`);

  // ── 只读 ────────────────────────────────────────────────────────────────────
  const after = await ledgerFingerprint([tA.id, tB.id]);
  check('⑨ 全程只读:分录数 / 账户余额 / 调节表行数前后不变', before === after, j({ before, after }));

  // ── L-209 与收尾 ─────────────────────────────────────────────────────────
  check('L-209 整个进程非本地请求 0 次', externalCalls.length === 0, j(externalCalls));
  console.log('\n收尾:删除夹具数据并回查残留');
  const all = [tA.id, tB.id];
  await purgeTenants(all);
  const leftovers = (await countTenantRows(all)).filter((r) => r.count > 0);
  check('收尾 租户作用域各表零残留', leftovers.length === 0, j(leftovers));
  check('收尾 夹具租户本身已删', (await prisma.tenant.count({ where: { id: { in: all } } })) === 0);
  check('收尾 调节表 / 归集 / 差错单按租户回查为 0',
    (await prisma.reconBalanceSheet.count({ where: { tenantId: { in: all } } })) === 0
    && (await prisma.sweepRecord.count({ where: { tenantId: { in: all } } })) === 0
    && (await prisma.reconException.count({ where: { tenantId: { in: all } } })) === 0);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T15c 余额调节页 E2E');
