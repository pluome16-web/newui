// 六合彩「历史开奖导入」端到端(HTTP 层)。betting_test 专用。
//
// 前置:另起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST 置空);运行:
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 npx tsx scripts/e2e-lottery-history.ts
// 回归聚合器 `npm run test:rewards` 会自己起实例跑它;CI 带 `SKIP_HTTP=1` 不跑 ——
// 纯层口径由 `test/lotteryHistorySpec.test.ts` 管,读者白名单由 `test/lotteryHistoryReaders.test.ts` 管,两层各管一段。
//
// 为什么必须走 HTTP(战役「六合彩修复」T15,PRD 2026-09-11-lottery-history-and-rules §4):
//  · **权限分读写**:只有审核权的账号看得到列表、直接调写接口要被拒 —— 那道闸长在接口里;
//  · **确认导入时服务端重新判重**、**玩家接口按开奖日期合并** —— 都是接口层的接线,服务层直调打不到;
//  · 「作废 / 冲正那天可导入」靠服务层那条 `status = SETTLED` 的查询,纯层只能假设它对。
// 另钉 PRD §4:导入 / 改 / 删前后,后台报表、仪表盘、平台报表、返水、风控的数**一个不变**。
// 生肖年口径(D-222):**只来自运营配置的年份映射**,那一年没配 → 整批不导;导入时快照,改年界不回算。
//
// 会话程序化签发(与 e2e-lottery-http 同一手法):token 的 sha256 入库、token 当 cookie 用,不涉及密码。
// 夹具租户自建,`trackTenant` 登记 —— 成功与异常**两条出口**都删(`scripts/e2eCleanup.ts`)。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { saveLotteryConfig } from '../src/lib/lottery';
import { yearBoundaryStartAt } from '../src/lib/lotteryConfig';
import { DEFAULT_WUXING_HORSE } from '../src/lib/lotteryRules';
import { adminReports } from '../src/lib/adminReports';
import { tenantDashboard } from '../src/lib/tenantDashboard';
import { tenantHealth } from '../src/lib/platformReports';
import { drawReportOverview } from '../src/lib/lotteryDrawReport';
import { rebateOverview } from '../src/lib/rebateClaim';
import { listRiskFlags } from '../src/lib/adminRiskList';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const ADMIN_COOKIE = 'bs_admin_session';
const PLAYER_COOKIE = 'bs_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

type ApiRes<T> = { ok: boolean; data?: T; error?: string };
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
async function call<T>(cookie: string, token: string, path: string, method: Method = 'GET', body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method, headers: { 'content-type': 'application/json', cookie: `${cookie}=${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as ApiRes<T> | null };
}

interface PreviewRow { line: number; issue: string | null; drawDate: string | null; zodiacYear: string | null; errors: string[] }
interface Preview { ok: boolean; errorCount: number; batchError: string | null; rows: PreviewRow[] }
interface Recent { issue: string; normals: number[]; special: number | null; drawDate: string; zodiacYear: string; settledAt: string | null }
interface ListRow { id: string; issue: string; drawDate: string; zodiacYear: string; coveredByReal: boolean }

async function mkOperator(tid: string, tag: string, perms: string[]) {
  const role = await prisma.adminRole.create({ data: { tenantId: tid, name: `lot-hist-${tag}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId: tid, email: `lot-hist-${tag}@e2e.local`, passwordHash: 'x'.repeat(60), name: `E2E ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

/** 一期正式期次的夹具(不下注,只占开奖日期)。 */
async function mkRealDraw(tid: string, issue: string, drawDate: string, status: 'SETTLED' | 'VOIDED' | 'REVERSED') {
  return prisma.lotteryDraw.create({
    data: {
      tenantId: tid, issue, drawDate, status, closeAt: new Date(`${drawDate}T13:15:00Z`),
      drawNumbers: [2, 4, 6, 8, 10, 12], specialNumber: 14,
      mappings: { zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE },
      settledAt: status === 'VOIDED' ? null : new Date(`${drawDate}T13:40:00Z`),
    },
  });
}

const ym = (bounds: [string, string][]) => bounds.map(([day, z]) => ({ startAt: yearBoundaryStartAt(day), zodiacYear: z, wuxing: DEFAULT_WUXING_HORSE }));
/**
 * 夹具年份映射,两种形态整份切换。`jan1`:三年年界**故意**全配在 1 月 1 日(不是真实春节)—— 按配置与按春节在 1 月给出不同生肖,读错来源就红;
 * `real`:三年都按真实春节。
 * 勘误(2026-09-14 补充 PRD year-mapping-gap):原来是「蛇 2025-01-29 → 马 1 月 1 日 → 羊 2027-02-06」混用两种形态,相邻相隔 337 / 401 天 ——
 * 新规则下那是缺年配置(保存拒、盲区日子拒建),所以改成要么全 1 月 1 日、要么全真实春节。
 */
const MAPPINGS = (form: 'jan1' | 'real') => ym(form === 'jan1'
  ? [['2025-01-01', 'SNAKE'], ['2026-01-01', 'HORSE'], ['2027-01-01', 'GOAT']]
  : [['2025-01-29', 'SNAKE'], ['2026-02-17', 'HORSE'], ['2027-02-06', 'GOAT']]);

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST 置空,否则后台会话一路 401)`);

  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenant = await prisma.tenant.create({ data: { slug: `lot-hist-${stamp}`, name: 'Lottery History E2E' } });
  const tid = tenant.id;
  trackTenant(tid); // 建完立刻登记:收尾挂在「跑完」上,不挂在「跑绿」上
  const other = await prisma.tenant.create({ data: { slug: `lot-hist-x-${stamp}`, name: 'Lottery History E2E (other)' } });
  trackTenant(other.id);

  // ── 夹具 ─────────────────────────────────────────────────────────────
  // 导入会用到的年份(2025 / 2026 / 2027)先配好年界;2024 与 2028 故意不配,留给「没配那一年」那组。
  await saveLotteryConfig(tid, { enabled: true, yearMappings: MAPPINGS('jan1') });
  const writer = await mkOperator(tid, `w-${stamp}`, ['lottery.enter']);
  const reader = await mkOperator(tid, `r-${stamp}`, ['lottery.review']);
  const outsider = await mkOperator(other.id, `x-${stamp}`, ['lottery.manage']);
  const player = await prisma.user.create({ data: { tenantId: tid, username: `lot-hist-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const playerToken = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { userId: player.id, tokenHash: sha256(playerToken), expiresAt: new Date(Date.now() + 3_600_000) } });

  const asWriter = <T>(p: string, m: Method = 'GET', b?: unknown) => call<T>(ADMIN_COOKIE, writer.token, p, m, b);
  const asReader = <T>(p: string, m: Method = 'GET', b?: unknown) => call<T>(ADMIN_COOKIE, reader.token, p, m, b);
  const asOutsider = <T>(p: string, m: Method = 'GET', b?: unknown) => call<T>(ADMIN_COOKIE, outsider.token, p, m, b);
  const playerRecent = async () => {
    const r = await call<{ enabled: boolean; recent: Recent[] }>(PLAYER_COOKIE, playerToken, '/api/lottery/draws');
    assert.equal(r.status, 200, `玩家接口应 200,实为 ${r.status}(${r.json?.error ?? ''})`);
    assert.equal(r.json?.data?.enabled, true, '前置:彩种应已启用');
    return r.json!.data!.recent;
  };
  const preview = async (text: string) => {
    const r = await asWriter<Preview>('/api/admin/lottery/history', 'POST', { action: 'preview', text });
    assert.equal(r.status, 200, `预览应 200,实为 ${r.status}(${r.json?.error ?? ''})`);
    return r.json!.data!;
  };
  const importText = (text: string) => asWriter<{ imported: boolean; count?: number; range?: { from: string; to: string }; preview?: Preview }>(
    '/api/admin/lottery/history', 'POST', { action: 'import', text });
  const historyCount = () => prisma.lotteryHistoryDraw.count({ where: { tenantId: tid } });
  const auditCount = (action: string) => prisma.auditLog.count({ where: { tenantId: tid, action } });

  // ── 资金面快照(PRD §4:导入 / 改 / 删前后一个数都不许变)───────────────
  const FIXED_NOW = new Date();
  const fundsSnapshot = async () => {
    const t = await prisma.tenant.findUniqueOrThrow({ where: { id: tid } });
    const [reports, dash, health, pnl, rebate, risk] = await Promise.all([
      adminReports({ tenantFilter: { tenantId: tid }, rangeDays: 90 }),
      tenantDashboard(t, writer.op.id, FIXED_NOW),
      tenantHealth(90).then((h) => h.rows.filter((r) => r.tenantId === tid)),
      // 期次数据报表(2026-09-17 重做,原为 `drawPnl(tid, 90)`)。区间钉在 2026 全年:夹具期次与导入行都在 2026-03,
      // 原来那个「近 90 天」按今天算,根本罩不住 3 月 —— 断言「导入前后一个数不变」对报表这一项是空转。
      drawReportOverview(tid, { from: '2026-01-01', to: '2026-12-31' }),
      rebateOverview(t, player.id),
      listRiskFlags({ tenantFilter: { tenantId: tid }, status: 'ALL' }),
    ]);
    return JSON.stringify({ reports, dash, health, pnl, rebate, risk }, (_k, v) => (typeof v === 'bigint' ? `${v}n` : v));
  };

  // ① 先证明测量工具是对的:新站一期都没有 → 玩家近期开奖是空的(复现「新站空白」)
  assert.deepEqual(await playerRecent(), [], '新站(无期次、无导入)玩家近期开奖应为空');
  ok('① 新站:玩家接口近期开奖为空(复现问题)');

  // 正式期次:03-03 已结算、03-05 作废、03-07 整期冲正
  await mkRealDraw(tid, '2026-030', '2026-03-03', 'SETTLED');
  await mkRealDraw(tid, '2026-031', '2026-03-05', 'VOIDED');
  await mkRealDraw(tid, '2026-032', '2026-03-07', 'REVERSED');
  const before = await fundsSnapshot();

  // ② 有错行 → 整批不导,原因逐行可读
  const badText = ['26/005 2026-01-13 1 2 3 4 5 6 7', '26/006 2026-01-15 1 2 3 4 5 6 6'].join('\n');
  const bad = await preview(badText);
  assert.equal(bad.ok, false);
  assert.equal(bad.errorCount, 1);
  assert.match(bad.rows[1].errors.join(), /7 个号码不能重复/);
  const badImport = await importText(badText);
  assert.equal(badImport.status, 200);
  assert.equal(badImport.json?.data?.imported, false, '有错行时确认导入必须整批拒');
  assert.equal(await historyCount(), 0, '整批拒 = 一行都没落库');
  ok('② 含一个错行:预览标原因、确认导入整批不导、零落库');

  // ②′ 运营没配那一年(D-222):该行报错、原因说清补哪一条、整批不导(与之同批的合法行也不导)
  for (const [day, year, why] of [['2024-05-02', '2024', /起点早于 2024-05-02 的年界/], ['2028-03-01', '2028', /2028 年/]] as const) {
    const text = [`XX/001 ${day} 1 2 3 4 5 6 7`, '26/040 2026-04-02 8 9 10 11 12 13 14'].join('\n');
    const pvU = await preview(text);
    assert.equal(pvU.ok, false, `${year} 年没配,预览不该能导`);
    assert.match(pvU.rows[0].errors.join(), why, `${day}:原因要说清补哪一条,实为 ${pvU.rows[0].errors.join(';')}`);
    assert.equal(pvU.rows[0].zodiacYear, null, `${day}:没配就不许给出生肖年`);
    assert.deepEqual(pvU.rows[1].errors, [], '同批合法行本身没错');
    const impU = await importText(text);
    assert.equal(impU.json?.data?.imported, false, `${year} 年没配,确认导入必须整批拒`);
    assert.equal(await historyCount(), 0, `${year} 年没配:同批合法行也不许落库`);
  }
  ok('②′ 没配年份映射的那一年(2024 早于最早年界 / 2028 漏配):该行报错说清补哪条、整批不导');

  // ②″ 中间缺一年(D-223 → 判据由补充 PRD year-mapping-gap 取代):建期、历史导入、保存配置三处各走一遍 PRD §4 的日期。
  //     缺年 / 混用的年界配置**直接写库**造存量形态 —— 保存接口现在会拒这种配置,走接口造不出来。测完恢复 jan1 那份。
  const manager = await mkOperator(tid, `m-${stamp}`, ['lottery.manage']);
  const asManager = <T>(p: string, m: Method = 'GET', b?: unknown) => call<T>(ADMIN_COOKIE, manager.token, p, m, b);
  const writeYearMappingsRaw = (bounds: [string, string][]) => prisma.lotteryConfig.update({
    where: { tenantId_lotteryCode: { tenantId: tid, lotteryCode: 'hk6' } }, data: { yearMappings: ym(bounds) as object },
  });
  const storedYearMappings = async () => JSON.stringify((await prisma.lotteryConfig.findUniqueOrThrow({ where: { tenantId_lotteryCode: { tenantId: tid, lotteryCode: 'hk6' } } })).yearMappings);
  const tryDraw = (issue: string, drawDate: string) => asManager<{ id: string }>('/api/admin/lottery', 'POST', { issue, drawDate, closeAt: `${drawDate}T12:00:00Z` });
  const putConfig = (body: unknown) => asManager<{ ok: boolean }>('/api/admin/lottery', 'PUT', body);
  const gapMsg = (d: string, p: string, pz: string, n: string, nz: string, x: number) =>
    `开奖日期 ${d} 落在「${p} 起的${pz}年」与「${n} 起的${nz}年」之间,两条年界相隔 ${x} 天,中间缺了一年 —— 请先在「六合彩配置」页补上缺的那一年,否则本期会套用${pz}年的生肖与五行`;
  const GAP: [string, string][] = [['2026-02-17', 'HORSE'], ['2028-01-26', 'MONKEY']];

  // (a) 报告那组:只配马 2026-02-17 + 猴 2028-01-26(漏羊年,相隔 708 天)
  await writeYearMappingsRaw(GAP);
  const REJECT = ['2027-02-05', '2027-02-06', '2027-02-20', '2027-03-09', '2027-03-10', '2027-06-01'];
  const PASS = ['2027-02-04', '2026-12-01'];
  const gapText = [...REJECT, ...PASS].map((d, i) => `G/${i} ${d} 1 2 3 4 5 6 7`).join('\n');
  const pvG = await preview(gapText);
  for (const [i, d] of REJECT.entries()) {
    const row = pvG.rows[i];
    assert.deepEqual(row.errors, [gapMsg(d, '2026-02-17', '马', '2028-01-26', '猴', 708)], `导入 ${d}(缺羊年盲区)应拒并点名缺在哪两条之间,实为 ${row.errors.join(';')}`);
    assert.equal(row.zodiacYear, null, `导入 ${d}:缺年那行不许给出生肖年(旧判定会静默给马年)`);
    const r = await tryDraw(`2027-G${i}`, d);
    assert.equal(r.status, 400, `建期 ${d}(缺羊年盲区)应拒,实为 ${r.status}`);
    assert.equal(r.json?.error, row.errors[0], `建期 ${d} 的拒绝原因应与导入同一句,实为 ${r.json?.error}`);
  }
  for (const [j, d] of PASS.entries()) {
    const row = pvG.rows[REJECT.length + j];
    assert.deepEqual(row.errors, [], `导入 ${d}(离马年年界不到 353 天)应放行,实为 ${row.errors.join(';')}`);
    assert.equal(row.zodiacYear, 'HORSE');
    const r = await tryDraw(`2027-P${j}`, d);
    assert.equal(r.status, 200, `建期 ${d} 应放行,实为 ${r.status}(${r.json?.error ?? ''})`);
  }
  const impG = await importText(gapText);
  assert.equal(impG.json?.data?.imported, false, '含缺年行,确认导入必须整批拒');
  assert.equal(await historyCount(), 0);
  const gapDraws = await prisma.lotteryDraw.findMany({ where: { tenantId: tid, issue: { startsWith: '2027-' } }, select: { issue: true, mappings: true } });
  assert.deepEqual(gapDraws.map((d) => d.issue).sort(), ['2027-P0', '2027-P1'], '被拒的建期一行都不许落库;放行的两期要落库');
  assert.ok(gapDraws.every((d) => (d.mappings as { zodiacYear?: string }).zodiacYear === 'HORSE'), '放行的两期应快照马年');

  // (b) 保存配置:缺年 / 太近拒存且整份不写;353 / 385 放行;不带年界的保存(默认赔率模板页)在存着缺年配置的租户上仍能保存
  const beforeRejected = await storedYearMappings();
  const s708 = await putConfig({ yearMappings: ym(GAP) });
  assert.equal(s708.status, 400, `保存相隔 708 天的年界应拒,实为 ${s708.status}`);
  assert.equal(s708.json?.error, '「2026-02-17 起的马年」与「2028-01-26 起的猴年」相隔 708 天,一个农历年只有 353–385 天 —— 中间缺了一年,请补上');
  const s300 = await putConfig({ enabled: true, yearMappings: ym([['2026-02-17', 'HORSE'], ['2026-12-14', 'GOAT']]) });
  assert.equal(s300.status, 400, `保存相隔 300 天的年界应拒,实为 ${s300.status}`);
  assert.equal(s300.json?.error, '「2026-02-17 起的马年」与「2026-12-14 起的羊年」相隔 300 天,一个农历年只有 353–385 天 —— 两条离得太近,请核对日期');
  assert.equal(await storedYearMappings(), beforeRejected, '被拒的保存一个字节都不许写');
  for (const [n, bDay] of [[353, '2027-02-05'], [385, '2027-03-09']] as const) {
    const s = await putConfig({ yearMappings: ym([['2026-02-17', 'HORSE'], [bDay, 'GOAT']]) });
    assert.equal(s.status, 200, `相隔 ${n} 天应能保存,实为 ${s.status}(${s.json?.error ?? ''})`);
  }
  await writeYearMappingsRaw(GAP);
  // 基准取「写库后读回来的」那一份:jsonb 会重排对象键,拿本地拼的 JSON 串比字面必然不等(第一轮就这么误红过)
  const gapStored = await storedYearMappings();
  const cfgView = await asManager<{ config: { plays: Record<string, unknown> } }>('/api/admin/lottery?view=config');
  assert.equal(cfgView.status, 200);
  const sPlays = await putConfig({ plays: cfgView.json!.data!.config.plays });
  assert.equal(sPlays.status, 200, `只提交 plays(默认赔率模板页)在存着缺年配置的租户上应能保存,实为 ${sPlays.status}(${sPlays.json?.error ?? ''})`);
  assert.equal(await storedYearMappings(), gapStored, '不带年界的保存不许动年界');

  // (c) 存量混用:马 2026-01-01 + 羊 2027-02-06(相隔 401 天)—— 离马年年界不少于 353 天拒建 · 改年界拒存 · 改成马 2026-02-17 后两处都放行
  await writeYearMappingsRaw([['2026-01-01', 'HORSE'], ['2027-02-06', 'GOAT']]);
  const l19 = await tryDraw('2026-L19', '2026-12-19');
  assert.equal(l19.status, 200, `存量混用:2026-12-19(352 天)应放行,实为 ${l19.status}(${l19.json?.error ?? ''})`);
  const l20 = await tryDraw('2026-L20', '2026-12-20');
  assert.equal(l20.status, 400, `存量混用:2026-12-20(353 天)应拒,实为 ${l20.status}`);
  assert.equal(l20.json?.error, gapMsg('2026-12-20', '2026-01-01', '马', '2027-02-06', '羊', 401));
  const sLegacy = await putConfig({ yearMappings: ym([['2026-01-01', 'HORSE'], ['2027-02-06', 'GOAT'], ['2028-01-26', 'MONKEY']]) });
  assert.equal(sLegacy.status, 400, `存量混用配置改年界(加一条猴年)应拒存,实为 ${sLegacy.status}`);
  assert.match(sLegacy.json?.error ?? '', /^「2026-01-01 起的马年」与「2027-02-06 起的羊年」相隔 401 天/, `话术要点名这一对,实为 ${sLegacy.json?.error}`);
  const sFix = await putConfig({ yearMappings: ym([['2026-02-17', 'HORSE'], ['2027-02-06', 'GOAT']]) });
  assert.equal(sFix.status, 200, `把马年年界改成 2026-02-17 应能保存,实为 ${sFix.status}(${sFix.json?.error ?? ''})`);
  const l20b = await tryDraw('2026-L20', '2026-12-20');
  assert.equal(l20b.status, 200, `改成真实春节后 2026-12-20 应放行,实为 ${l20b.status}(${l20b.json?.error ?? ''})`);
  const pvFix = await preview('L/20 2026-12-20 1 2 3 4 5 6 7');
  assert.deepEqual([pvFix.rows[0].errors, pvFix.rows[0].zodiacYear], [[], 'HORSE'], '改成真实春节后导入 2026-12-20 应放行并判马年');

  // 本段建出来的草稿期次删掉(它们不是后面各段的夹具),配置恢复成 jan1
  await prisma.lotteryDraw.deleteMany({ where: { tenantId: tid, issue: { in: ['2027-P0', '2027-P1', '2026-L19', '2026-L20'] } } });
  await saveLotteryConfig(tid, { yearMappings: MAPPINGS('jan1') });
  ok('②″ 中间缺一年:报告那组建期与导入全拒、原因同一句,352 天以前放行;保存 708 / 300 拒、353 / 385 放行、不带年界照常保存;存量混用配置拒建拒存、改成真实春节后放行');

  // ③ 判重 · 已结算正式期次同日应拒;作废 / 冲正那天不拒(D-218,服务层真查 status)
  const settledDay = await preview('26/030 2026-03-03 1 2 3 4 5 6 7');
  assert.match(settledDay.rows[0].errors.join(), /已有已开奖的正式期次/, '与已结算正式期次同一天应拒');
  const voidDays = await preview(['26/031 2026-03-05 1 2 3 4 5 6 7', '26/032 2026-03-07 1 2 3 4 5 6 7'].join('\n'));
  assert.equal(voidDays.ok, true, `作废 / 冲正那天应可导入:${JSON.stringify(voidDays.rows.map((r) => r.errors))}`);
  ok('③ 已结算那天拒;作废那天、整期冲正那天可导入');

  // ④ 导入一批跨运营年界的(含作废 / 冲正那两天)
  const batch = [
    '25/150 2025-12-27 9 19 29 39 49 8 18',   // 配置蛇年
    '26/001 2026-01-10 1 2 3 4 5 6 7',       // 配置马年(年界 1 月 1 日;按春节会是蛇年 —— 这一行证明来源是配置)
    '26/016 2026-02-12 11 12 13 14 15 16 17', // 马年
    '26/018 2026-02-19 21 22 23 24 25 26 27', // 马年
    '26/020 2026-02-24 31 32 33 34 35 36 37', // 马年(后面会建一期同日已结算正式期次)
    '26/022 2026-02-28 41 42 43 44 45 46 47', // 马年(后面会改日期跨运营年界)
    '26/031 2026-03-05 3 13 23 33 43 49 1',   // 作废那天
    '26/032 2026-03-07 5 15 25 35 45 48 2',   // 冲正那天
  ].join('\n');
  const pv = await preview(batch);
  assert.equal(pv.ok, true, `这一批应当全部可导:${JSON.stringify(pv.rows.map((r) => r.errors))}`);
  assert.deepEqual(pv.rows.map((r) => r.zodiacYear), ['SNAKE', 'HORSE', 'HORSE', 'HORSE', 'HORSE', 'HORSE', 'HORSE', 'HORSE'],
    '每行生肖年应按运营配置的年份映射(2026-01-10 在年界 1 月 1 日之后 = 马年)');
  const imp = await importText(batch);
  assert.equal(imp.json?.data?.imported, true, `导入应成功:${JSON.stringify(imp.json)}`);
  assert.equal(imp.json?.data?.count, 8);
  assert.deepEqual(imp.json?.data?.range, { from: '25/150', to: '26/032' });
  assert.equal(await historyCount(), 8);
  const importAudit = await prisma.auditLog.findFirst({ where: { tenantId: tid, action: 'lottery.history.import' } });
  assert.deepEqual(importAudit?.metadata, { count: 8, issueFrom: '25/150', issueTo: '26/032' }, '导入审计要记条数与期号范围');
  ok('④ 导入 8 期:生肖按运营配置各自年份、审计记条数与期号范围');

  // ⑤ 玩家端四处同源:近期开奖 = 已结算正式期次 ∪ 导入历史,按开奖日期倒序
  let recent = await playerRecent();
  assert.deepEqual(recent.map((d) => d.issue), ['26/032', '26/031', '2026-030', '26/022', '26/020', '26/018', '26/016', '26/001', '25/150']);
  assert.equal(recent[0].issue, '26/032', '「上期号码」取合并后第一期');
  assert.deepEqual([recent[0].normals, recent[0].special], [[5, 15, 25, 35, 45, 48], 2]);
  const zy = Object.fromEntries(recent.map((d) => [d.issue, d.zodiacYear]));
  assert.equal(zy['25/150'], 'SNAKE');
  assert.equal(zy['26/001'], 'HORSE', '跨运营年界的两期生肖不同');
  assert.equal(recent.find((d) => d.issue === '26/018')?.settledAt, null, '导入行 settledAt 为空');
  ok('⑤ 玩家接口:导入历史并进近期开奖、按日期倒序、每期生肖按自己的年份');

  // ⑥ 判重:期号与已导入重复 / 与已导入同一天 / 本批内同一天 —— 确认导入时服务端重新判
  const dupIssue = await importText('26/001 2026-04-02 1 2 3 4 5 6 7');
  assert.equal(dupIssue.json?.data?.imported, false);
  assert.match(dupIssue.json?.data?.preview?.rows[0].errors.join() ?? '', /这个期号已经导入过/);
  const dupDay = await importText('26/999 2026-02-19 1 2 3 4 5 6 7');
  assert.equal(dupDay.json?.data?.imported, false);
  assert.match(dupDay.json?.data?.preview?.rows[0].errors.join() ?? '', /已经导入过.期号 26\/018./);
  const sameDayBatch = await preview(['27/001 2027-03-02 1 2 3 4 5 6 7', '27/002 2027-03-02 1 2 3 4 5 6 7'].join('\n'));
  assert.equal(sameDayBatch.errorCount, 2);
  const freshDay = await preview('27/003 2027-03-04 1 2 3 4 5 6 7');
  assert.equal(freshDay.ok, true, '不重复的期号与日期不该被拒');
  assert.equal(await historyCount(), 8);
  ok('⑥ 期号重复 / 与已导入同日 / 本批同日都拒,新日期不拒');

  // ⑦ 只读账号(只有审核权):看得到列表,写接口全部被拒
  const readerList = await asReader<{ rows: ListRow[]; total: number }>('/api/admin/lottery/history?page=1&pageSize=20');
  assert.equal(readerList.status, 200, `只读账号应看得到列表,实为 ${readerList.status}`);
  // 列表总数 = 导入行数 + 本租户已结算正式期次数:后台列表 2026-09-26 起是「已结算正式期次 ∪ 导入历史」
  //(PO 选「合并列表」,`src/lib/lotteryHistory.ts` listHistoryDraws · `docs/product-architecture.md` 六合彩历史开奖那行)。
  // 原来这里写死 8(只数导入表),漏了上面 `mkRealDraw` 造的那一期已结算 —— 两项都从库里现数,夹具再加期不用回来改。
  const settledReal = await prisma.lotteryDraw.count({ where: { tenantId: tid, lotteryCode: 'hk6', status: 'SETTLED' } });
  assert.ok(settledReal > 0, '前置断言:夹具里应至少有一期已结算正式期次,否则测不到「合并」');
  assert.equal(readerList.json?.data?.total, (await historyCount()) + settledReal,
    `只读账号看到的列表总数应 = 导入 ${await historyCount()} 行 + 已结算正式期次 ${settledReal} 期`);
  const anyId = readerList.json!.data!.rows[0].id;
  for (const [what, r] of [
    ['预览', await asReader('/api/admin/lottery/history', 'POST', { action: 'preview', text: '27/009 2027-03-09 1 2 3 4 5 6 7' })],
    ['导入', await asReader('/api/admin/lottery/history', 'POST', { action: 'import', text: '27/009 2027-03-09 1 2 3 4 5 6 7' })],
    ['编辑', await asReader(`/api/admin/lottery/history/${anyId}`, 'PUT', { issue: 'x', drawDate: '2027-03-09', normals: [1, 2, 3, 4, 5, 6], special: 7 })],
    ['删除', await asReader(`/api/admin/lottery/history/${anyId}`, 'DELETE')],
  ] as const) {
    assert.equal(r.status, 403, `只读账号直接调「${what}」接口应 403,实为 ${r.status}`);
  }
  assert.equal(await historyCount(), 8, '只读账号的写请求一行都不许动');
  ok('⑦ 只读账号:列表 200,预览 / 导入 / 编辑 / 删除接口全部 403');

  // ⑧ 跨租户:别家租户的建期权限账号改不了、删不了、看不到本租户的历史
  const outList = await asOutsider<{ total: number }>('/api/admin/lottery/history');
  assert.equal(outList.json?.data?.total, 0, '别家租户的列表里不该有本租户的数据');
  const outPut = await asOutsider(`/api/admin/lottery/history/${anyId}`, 'PUT', { issue: 'hack', drawDate: '2027-03-09', normals: [1, 2, 3, 4, 5, 6], special: 7 });
  const outDel = await asOutsider(`/api/admin/lottery/history/${anyId}`, 'DELETE');
  assert.equal(outPut.status, 404);
  assert.equal(outDel.status, 404);
  assert.equal(await historyCount(), 8);
  ok('⑧ 跨租户:列表看不到、编辑 / 删除 404、数据未动');

  // ⑨ 编辑:改日期跨运营年界 → 生肖年随之变;改到没配的年份 / 冲突的改法被拒;审计留改前改后
  const list = (await asWriter<{ rows: ListRow[] }>('/api/admin/lottery/history?pageSize=50')).json!.data!.rows;
  const e22 = list.find((r) => r.issue === '26/022')!;
  const e18 = list.find((r) => r.issue === '26/018')!;
  const edit = await asWriter<{ zodiacYear: string }>(`/api/admin/lottery/history/${e22.id}`, 'PUT', { issue: '26/022', drawDate: '2025-12-30', normals: [41, 42, 43, 44, 45, 46], special: 47 });
  assert.equal(edit.status, 200, `编辑应成功:${edit.json?.error ?? ''}`);
  assert.equal(edit.json?.data?.zodiacYear, 'SNAKE', '02-28 → 2025-12-30 跨过运营年界(2026-01-01),生肖年应从马变蛇');
  const unconfigured = await asWriter(`/api/admin/lottery/history/${e18.id}`, 'PUT', { issue: '26/018', drawDate: '2024-06-01', normals: [21, 22, 23, 24, 25, 26], special: 27 });
  assert.equal(unconfigured.status, 400, '改到没配的年份应被拒');
  assert.match(unconfigured.json?.error ?? '', /起点早于 2024-06-01 的年界/, '原因要说清补哪一条');
  const clash = await asWriter(`/api/admin/lottery/history/${e18.id}`, 'PUT', { issue: '26/018', drawDate: '2026-02-24', normals: [21, 22, 23, 24, 25, 26], special: 27 });
  assert.equal(clash.status, 400);
  assert.match(clash.json?.error ?? '', /已经导入过/);
  const clashSettled = await asWriter(`/api/admin/lottery/history/${e18.id}`, 'PUT', { issue: '26/018', drawDate: '2026-03-03', normals: [21, 22, 23, 24, 25, 26], special: 27 });
  assert.equal(clashSettled.status, 400);
  assert.match(clashSettled.json?.error ?? '', /已有已开奖的正式期次/);
  recent = await playerRecent();
  assert.equal(recent.find((d) => d.issue === '26/022')?.zodiacYear, 'SNAKE', '玩家端跟着变');
  assert.deepEqual(recent.map((d) => d.issue).slice(-3), ['26/001', '26/022', '25/150'], '改日期后按新日期排');
  const upd = await prisma.auditLog.findMany({ where: { tenantId: tid, action: 'lottery.history.update' } });
  assert.equal(upd.length, 1, '被拒的编辑不留审计');
  const meta = upd[0]?.metadata as { before?: { drawDate?: string; zodiacYear?: string }; after?: { drawDate?: string; zodiacYear?: string } } | undefined;
  assert.deepEqual([meta?.before?.drawDate, meta?.before?.zodiacYear, meta?.after?.drawDate, meta?.after?.zodiacYear], ['2026-02-28', 'HORSE', '2025-12-30', 'SNAKE']);
  ok('⑨ 编辑跨运营年界生肖随之变;改到没配的年份 / 已导入 / 已结算那天被拒;审计留改前改后');

  // ⑨′ 快照不回算:运营把年界从 1 月 1 日整份改到真实春节,已导入的 26/001(2026-01-10)仍是马年
  await saveLotteryConfig(tid, { yearMappings: MAPPINGS('real') });
  assert.equal((await playerRecent()).find((d) => d.issue === '26/001')?.zodiacYear, 'HORSE', '改年界后已导入的行不回算');
  const rePreview = await preview('26/002 2026-01-11 1 2 3 4 5 6 7');
  assert.equal(rePreview.rows[0].zodiacYear, 'SNAKE', '改年界之后新导入的行按新配置算(前置:配置确实改到了)');
  ok('⑨′ 快照不回算:改年界后已导入的行不变,新预览按新配置');

  // ⑩ 资金面:导入与编辑之后,报表 / 仪表盘 / 平台报表 / 返水 / 风控一个数不变
  assert.equal(await fundsSnapshot(), before, '导入 / 编辑之后资金面的数变了 —— 导入历史漏进了某条资金路径');
  ok('⑩ 导入 + 编辑前后:后台报表 · 仪表盘 · 平台报表 · 六合彩盈亏 · 返水 · 风控 一个数不变');

  // ⑪ 之后才建的同一天已结算正式期次 → 玩家端只显示正式那条(期号写法不同也判得出);后台标「已被真实期次覆盖」
  await mkRealDraw(tid, '2026-024', '2026-02-24', 'SETTLED');
  recent = await playerRecent();
  assert.ok(recent.some((d) => d.issue === '2026-024'), '正式期次应显示');
  assert.ok(!recent.some((d) => d.issue === '26/020'), '同一天的导入行不该再显示');
  const covered = (await asWriter<{ rows: ListRow[] }>('/api/admin/lottery/history?pageSize=50')).json!.data!.rows;
  assert.deepEqual(covered.filter((r) => r.coveredByReal).map((r) => r.issue), ['26/020'], '只有 02-24 那条标「已被真实期次覆盖」');
  ok('⑪ 后建的同日已结算正式期次:玩家端只显示正式那条,后台标覆盖');

  // ⑫ 删除 → 玩家端消失;审计;资金面不变
  const beforeDelete = await fundsSnapshot();
  const del = await asWriter<{ id: string }>(`/api/admin/lottery/history/${e18.id}`, 'DELETE');
  assert.equal(del.status, 200, `删除应成功:${del.json?.error ?? ''}`);
  assert.equal(await historyCount(), 7);
  recent = await playerRecent();
  assert.ok(!recent.some((d) => d.issue === '26/018'), '删除后玩家端不该再显示');
  assert.equal(await fundsSnapshot(), beforeDelete, '删除前后资金面的数变了');
  const delAgain = await asWriter(`/api/admin/lottery/history/${e18.id}`, 'DELETE');
  assert.equal(delAgain.status, 404, '重复删除应说清「不存在」');
  ok('⑫ 删除:玩家端消失、重复删 404、资金面不变');

  // ⑬ 三种动作都有审计
  assert.equal(await auditCount('lottery.history.import'), 1);
  assert.equal(await auditCount('lottery.history.update'), 1);
  assert.equal(await auditCount('lottery.history.delete'), 1);
  ok('⑬ 导入 / 编辑 / 删除各一条审计(被拒的请求不留审计)');

  console.log(`\n六合彩历史开奖导入 HTTP E2E:${passed} 组全部通过`);
}

runE2E(main, '六合彩历史开奖导入 HTTP E2E');
