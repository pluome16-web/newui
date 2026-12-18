// 六合彩赔率 / 限额 + 托管国库与出款密钥并入「放松管控」· HTTP 层 E2E(betting_test 专用)。
// 战役「风控与审计整改」批 1 · T13c(PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3)。
//
// 判定与拆分是纯函数(`test/lotteryCustodyRelax.test.ts` 喂真实 plays / config 形状跑过);**这条验的是行为** ——
// 真的把请求打到 `PUT /api/admin/lottery`、`POST /api/admin/lottery/draws/[id]`、`PUT /api/admin/custody`,
// 再去库里看发生了什么:
//   ① 模板赔率 / 限额调高 → 转审批:**旧值仍在**、审批单在;批准后生效;同一次保存里的非放松项立即生效;调低直接生效;
//   ② 批准前那条路径被别人改过 → 整单作废并点名;
//   ③ 本期赔率 `setOdds` 调高 → 转审批;**批准时期次已封盘 → 这一项作废并写明**(不是整单失败);
//   ④ `publish` 同时带发布与调高赔率 → **发布立即生效(按原赔率开售)**,调高的赔率进审批;
//   ⑤ 托管四个动作各自转审批、批准前旧值、批准后生效;**出款密钥的明文不在 payload / 审计 / 摘要里**;
//   ⑥ 签名器自报的国库地址(`observed*`)不触发审批;
//   ⑦ 一租户一张在途(跨这几个入口共用);
//   ⑧ 闸关时直接生效,审计标 `weakened` 并带改前改后;告警条读得到这几类。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401):
//   BASE_URL=http://localhost:3107 npx tsx scripts/e2e-lottery-custody-relax-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256)。
// 改租户配置在本进程写库时,服务实例的租户配置缓存 ≤2s 重载,所以改完睡 2.6 秒。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';
import { APPROVAL_ACTION_KEYS } from '../src/lib/approvalSpec';
import { demoYearMappings, lotteryDayOf, type PlayConfig } from '../src/lib/lotteryConfig';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3107';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

interface Resp { status: number; body: Record<string, unknown> }
interface PendingView { id: string; requiredCount: number; items: { path: string; label: string; from: string; to: string }[] }

/** 出款密钥的明文。**长度 ≥ 24**(复用的长度闸),而且要足够独特 —— 后面逐处断言它一个字都没落地。 */
const SECRET_PLAIN = `t13c-plain-secret-${'x'.repeat(16)}`;

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `e2e-t13c-${stamp}`, name: 'T13c Lottery/Custody Relax HTTP E2E' } });
  trackTenant(t.id); // 建完立刻登记,别等到用完
  const tenantId = t.id;

  const seedOp = async (perms: string[], tag: string) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `t13c-${tag}-${stamp}`, permissions: perms } });
    const op = await prisma.operator.create({
      data: { tenantId, email: `t13c-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T13c ${tag}`, roleId: role.id, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  };
  const saver = await seedOp(['settings.manage', 'lottery.manage', 'lottery.review', 'lottery.enter'], 'save');
  const approverA = await seedOp(['approvals.review'], 'apprA');
  await seedOp(['approvals.review'], 'apprB');

  const call = async (token: string, path: string, body: unknown, method = 'PUT'): Promise<Resp> => {
    const r = await fetch(`${BASE}${path}`, {
      method, headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` }, body: JSON.stringify(body),
    });
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;
  const errOf = (r: Resp) => String(r.body.error ?? '');
  const pendingOf = (r: Resp) => (dataOf(r).pendingApproval ?? null) as PendingView | null;
  const approve = (id: string) => call(approverA.token, '/api/admin/approvals', { action: 'approve', id }, 'POST');
  const relaxRow = () => prisma.approvalRequest.findFirst({
    where: { tenantId, actionKey: 'control.relax' }, orderBy: { createdAt: 'desc' },
  });
  const clearInflight = async () => {
    const r = await prisma.approvalRequest.findFirst({ where: { tenantId, actionKey: 'control.relax', status: { in: ['PENDING', 'EXECUTING'] } } });
    if (r) await approve(r.id);
  };

  // 模板 / 本期的 plays 读侧
  const tplPlays = async (): Promise<Record<string, PlayConfig>> =>
    ((await prisma.lotteryConfig.findUniqueOrThrow({ where: { tenantId_lotteryCode: { tenantId, lotteryCode: 'hk6' } } })).plays ?? {}) as unknown as Record<string, PlayConfig>;
  const drawPlays = async (id: string): Promise<Record<string, PlayConfig>> =>
    ((await prisma.lotteryDraw.findUniqueOrThrow({ where: { id } })).plays ?? {}) as unknown as Record<string, PlayConfig>;
  const cfgOf = async () => (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).config as Record<string, unknown>;
  const at = async (...segs: string[]) => {
    let cur: unknown = await cfgOf();
    for (const s of segs) {
      if (cur === null || typeof cur !== 'object') return undefined;
      cur = (cur as Record<string, unknown>)[s];
    }
    return cur;
  };
  const lastAudit = (action: string) => prisma.auditLog.findFirst({ where: { tenantId, action }, orderBy: { createdAt: 'desc' } });

  /**
   * **整份 plays 一起提交**(照后台页面同形:`OddsEditor` / `SettingsTab` 提交的都是全部玩法)。
   * 只送一部分的话,`normalizeConfig` 会把没送到的玩法**填回系统默认** —— 那是既有行为,
   * 而它现在会被放松判定如实标成「上限被调高」。手拼一半的请求体在这里就不是「简化」,是换了另一种保存。
   */
  const savePlays = async (mutate: (p: Record<string, PlayConfig>) => void, extra: Record<string, unknown> = {}) => {
    const cur = structuredClone(await tplPlays());
    mutate(cur);
    return call(saver.token, '/api/admin/lottery', { ...extra, plays: cur });
  };

  // 起手:闸开着,每类 1 人批;六合彩配好年映射(否则建不了期)。
  const ALL_ONE = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1]));
  await updateTenantConfig(tenantId, (cfg) => { cfg.approvals = { enabled: true, required: ALL_ONE }; });
  // 第一次保存模板:闸开着但这一次**不放松**(只配年映射与总开关),所以直接生效。
  const seed = await call(saver.token, '/api/admin/lottery', {
    enabled: true, yearMappings: demoYearMappings(), reviewersRequired: 1,
  });
  assert.equal(seed.status, 200, `种子保存应 200(实得 ${seed.status} ${errOf(seed)})`);
  assert.equal(pendingOf(seed), null, '只配年映射与总开关却转了审批 —— 不放松的部分应立即生效');
  await sleep(2600);

  // ══ ① 模板赔率 / 限额:放松转审批,非放松项立即生效 ══════════════════════════════
  console.log('① 六合彩模板');
  {
    const before = await tplPlays();
    const oddsWas = before.tema.odds['01'];
    const capWas = before.tema.maxCents;
    const r = await savePlays((p) => {
      p.tema.odds['01'] = oddsWas + 50_000; // 调高赔率 = 放松
      p.tema.maxCents = 0;                  // 取消单注上限 = 放松
      p.liangmian.maxCents = 1_000;         // 调低别的玩法上限 = 收紧,应立即生效
    }, { reviewersRequired: 2 });           // 非放松项 → 立即生效
    assert.equal(r.status, 200, `模板保存应 200(实得 ${r.status} ${errOf(r)})`);
    const pv = pendingOf(r);
    assert.ok(pv, '调高赔率 + 取消单注上限没有转审批');
    assert.deepEqual(pv!.items.map((i) => i.path).sort(), ['lottery.config.tema.maxCents', 'lottery.config.tema.odds.01']);
    assert.ok(pv!.items.some((i) => i.to === '不限'), `「改成 0」没有渲染成「不限」:${JSON.stringify(pv!.items)}`);
    assert.ok(pv!.items.every((i) => !/\b\d{5}\b/.test(i.from + i.to)), `毫值直接摆给运营看了:${JSON.stringify(pv!.items)}`);
    const after = await tplPlays();
    assert.equal(after.tema.odds['01'], oddsWas, '批准之前赔率就变了');
    assert.equal(after.tema.maxCents, capWas, '批准之前单注上限就变了');
    assert.equal(after.liangmian.maxCents, 1_000, '同一次保存里「调低上限」这条收紧被押到了批准之后');
    const cfgRow = await prisma.lotteryConfig.findUniqueOrThrow({ where: { tenantId_lotteryCode: { tenantId, lotteryCode: 'hk6' } } });
    assert.equal(cfgRow.reviewersRequired, 2, '同一次保存里的非放松项(审核人数)没有立即生效');
    ok('模板:放松项转审批、旧值仍在;收紧与非放松项立即生效');

    // 审计:改前改后 + weakened
    const a = await lastAudit('lottery.saveConfig');
    const meta = (a?.metadata ?? {}) as Record<string, unknown>;
    const changes = (meta.changes ?? []) as { path: string; from: string; to: string }[];
    assert.ok(changes.some((c) => c.path === 'lottery.config.liangmian.maxCents'), `审计没记改前改后:${JSON.stringify(meta).slice(0, 300)}`);
    assert.match(String((meta.summary ?? '')), /单注上限/, '审计摘要不是人话');
    const pend = await lastAudit('lottery.saveConfig.pending_approval');
    assert.ok(pend, '转审批没有留痕 —— 事后查不到「谁申请把赔率调高了」');

    // 批准 → 生效
    const ap = await approve(pv!.id);
    assert.equal(ap.status, 200, `批准应成功(实得 ${ap.status} ${errOf(ap)})`);
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: pv!.id } });
    assert.equal(row.status, 'APPROVED', `批准后应为 APPROVED,实得 ${row.status}${row.failReason ? `(${row.failReason})` : ''}`);
    const done = await tplPlays();
    assert.equal(done.tema.odds['01'], oddsWas + 50_000, '批准之后赔率没生效');
    assert.equal(done.tema.maxCents, 0, '批准之后单注上限没生效');
    assert.equal(done.liangmian.maxCents, 1_000, '批准把别的玩法的值也改了');
    ok('模板:批准后新值生效,且只改了审批单里那两条路径');
  }

  // ══ ② 调低直接生效;批准前被别人改过 → 整单作废并点名 ═══════════════════════════
  console.log('② 调低直接生效 / 逐路径比对');
  {
    const r = await savePlays((p) => {
      p.tema.odds['01'] = 10_000;  // 调低赔率 = 收紧
      p.tema.maxCents = 50_000;    // 把「不限」收成具体值 = 收紧
    });
    assert.equal(r.status, 200, `调低保存应 200(实得 ${r.status} ${errOf(r)})`);
    assert.equal(pendingOf(r), null, '调低赔率 / 把「不限」收成具体值却转了审批');
    const now = await tplPlays();
    assert.equal(now.tema.odds['01'], 10_000, '调低没有直接生效');
    assert.equal(now.tema.maxCents, 50_000, '收紧上限没有直接生效');
    ok('模板:调低赔率 / 收紧上限 → 直接生效、零审批单');

    // 转审批之后,别人改了同一条路径 → 整单作废并点名
    const r2 = await savePlays((p) => { p.tema.odds['01'] = 60_000; });
    const pv2 = pendingOf(r2);
    assert.ok(pv2, '调高赔率没有转审批');
    // 别人(直接写库,模拟另一个运营在等批期间改了它)
    const cur = await tplPlays();
    cur.tema.odds['01'] = 33_333;
    await prisma.lotteryConfig.update({
      where: { tenantId_lotteryCode: { tenantId, lotteryCode: 'hk6' } },
      data: { plays: cur as unknown as object },
    });
    const ap2 = await approve(pv2!.id);
    assert.equal(ap2.status, 200, '批准接口本身应返回 200(执行被业务拦住是正常结局)');
    const row2 = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: pv2!.id } });
    assert.equal(row2.status, 'FAILED', `内容被改过应整单作废,实得 ${row2.status}`);
    assert.match(String(row2.failReason), /特码/, `作废文案没点名是哪一项:${row2.failReason}`);
    assert.match(String(row2.failReason), /33333/, `作废文案没说现在是什么值:${row2.failReason}`);
    assert.equal((await tplPlays()).tema.odds['01'], 33_333, '作废了还把改后值写了进去');
    ok('模板:等批期间那条路径被改过 → 整单作废、文案点名、值不写');
  }

  // ══ ③ 本期赔率:setOdds 转审批;批准时已封盘 → 这一项作废并写明 ══════════════════
  console.log('③ 本期赔率');
  const mkDraw = async (issue: string) => {
    const r = await call(saver.token, '/api/admin/lottery', { }, 'PUT'); // 确保配置行在
    assert.equal(r.status, 200);
    const row = await call(saver.token, '/api/admin/lottery', {
      issue, drawDate: lotteryDayOf(new Date(Date.now() + 3 * 86_400_000)),
      closeAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
    }, 'POST');
    assert.equal(row.status, 200, `建期应 200(实得 ${row.status} ${errOf(row)})`);
    return String(dataOf(row).id);
  };
  {
    const drawId = await mkDraw(`t13c-a-${stamp}`);
    const before = await drawPlays(drawId);
    const was = before.tema.odds['01'];
    const r = await call(saver.token, `/api/admin/lottery/draws/${drawId}`, {
      action: 'setOdds',
      plays: { tema: { enabled: true, odds: { ...before.tema.odds, '01': was + 70_000 }, minCents: before.tema.minCents, maxCents: before.tema.maxCents, maxOptionCents: before.tema.maxOptionCents } },
    }, 'POST');
    assert.equal(r.status, 200, `改本期赔率应 200(实得 ${r.status} ${errOf(r)})`);
    const pv = pendingOf(r);
    assert.ok(pv, '调高本期赔率没有转审批');
    assert.match(pv!.items[0].path, new RegExp(`^lottery\\.draw\\.${drawId}\\.`), `本期路径前缀不对:${pv!.items[0].path}`);
    assert.match(pv!.items[0].label, new RegExp(`第 t13c-a-${stamp} 期`), `摘要里没有期号:${pv!.items[0].label}`);
    assert.equal((await drawPlays(drawId)).tema.odds['01'], was, '批准之前本期赔率就变了');
    // **封盘**(模拟等批期间期次自然封盘)→ 批准时这一项作废,且不是整单 500
    await prisma.lotteryDraw.update({ where: { id: drawId }, data: { status: 'CLOSED' } });
    const ap = await approve(pv!.id);
    assert.equal(ap.status, 200, `批准应成功(实得 ${ap.status} ${errOf(ap)})`);
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: pv!.id } });
    assert.equal(row.status, 'APPROVED', `封盘那一档应当作「这一项作废」而不是整单失败,实得 ${row.status}(${row.failReason})`);
    const em = (row.executedMeta ?? {}) as { voided?: { reason: string }[]; paths?: string[] };
    assert.equal((em.paths ?? []).length, 0, '已封盘的期次还是把赔率写进去了');
    assert.match(String(em.voided?.[0]?.reason ?? ''), /已封盘,赔率不能再改/, `作废没写明理由:${JSON.stringify(em)}`);
    assert.equal((await drawPlays(drawId)).tema.odds['01'], was, '封盘后赔率仍被改了');
    const voidedAudit = await lastAudit('lottery.setDrawOdds.voided');
    assert.ok(voidedAudit, '这一项作废没有留痕');
    ok('本期赔率:调高转审批;批准时已封盘 → 这一项作废并写明,不是整单失败');
  }

  // ══ ④ publish 同时带发布与调高赔率:发布立即生效,赔率进审批 ═══════════════════
  console.log('④ publish 带赔率');
  {
    const drawId = await mkDraw(`t13c-b-${stamp}`);
    const before = await drawPlays(drawId);
    const was = before.tema.odds['01'];
    const r = await call(saver.token, `/api/admin/lottery/draws/${drawId}`, {
      action: 'publish',
      plays: { tema: { enabled: true, odds: { ...before.tema.odds, '01': was + 80_000 }, minCents: before.tema.minCents, maxCents: before.tema.maxCents, maxOptionCents: before.tema.maxOptionCents } },
    }, 'POST');
    assert.equal(r.status, 200, `开盘应 200(实得 ${r.status} ${errOf(r)})`);
    const row = await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: drawId } });
    assert.ok(row.status === 'OPEN' || row.status === 'SCHEDULED', `发布没有立即生效,期次仍是 ${row.status}`);
    assert.equal((row.plays as unknown as Record<string, PlayConfig>).tema.odds['01'], was, '调高的赔率在批准前就开售了');
    const pv = pendingOf(r);
    assert.ok(pv, 'publish 带的调高赔率没有转审批');
    ok('publish:发布立即生效(按原赔率开售)、调高的赔率进审批');
    await clearInflight();
  }

  // ══ ⑤ 托管四个动作 ═════════════════════════════════════════════════════════
  console.log('⑤ 托管');
  {
    // (a) 国库地址:任何变化都算放松
    const addr = `0x${crypto.randomBytes(20).toString('hex')}`;
    const r = await call(saver.token, '/api/admin/custody', { action: 'setTreasury', family: 'EVM', addresses: [addr] });
    assert.equal(r.status, 200, `登记国库应 200(实得 ${r.status} ${errOf(r)})`);
    const pv = pendingOf(r);
    assert.ok(pv, '改国库地址没有转审批');
    assert.deepEqual(pv!.items.map((i) => i.path), ['custody.treasury.evm']);
    assert.deepEqual(await at('custody', 'treasury', 'evm'), undefined, '批准之前国库地址就写进去了');
    const ap = await approve(pv!.id);
    assert.equal(ap.status, 200, `批准应成功(实得 ${ap.status} ${errOf(ap)})`);
    assert.deepEqual(await at('custody', 'treasury', 'evm'), [addr], '批准之后国库地址没生效');
    const a = await lastAudit('custody.setTreasury');
    const meta = (a?.metadata ?? {}) as Record<string, unknown>;
    assert.ok(Array.isArray(meta.changes), `国库审计没带改前改后:${JSON.stringify(meta).slice(0, 200)}`);
    ok('国库地址:任何变化转审批、批准前旧值、批准后生效、审计带改前改后');
  }
  {
    // (b) 出款密钥:明文一个字都不许落地
    const r = await call(saver.token, '/api/admin/custody', { action: 'setPayoutSecret', secret: SECRET_PLAIN });
    assert.equal(r.status, 200, `设出款密钥应 200(实得 ${r.status} ${errOf(r)})`);
    const pv = pendingOf(r);
    assert.ok(pv, '换出款密钥没有转审批');
    assert.equal(await at('custody', 'payoutSecret'), undefined, '批准之前密钥就写进去了');
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: pv!.id } });
    // 三处各一条断言(纪律 ②⁷):payload · 审批页摘要 · 审计
    assert.ok(!JSON.stringify(row.payload).includes(SECRET_PLAIN), '审批单 payload 里出现了密钥明文');
    assert.ok(!JSON.stringify(pv!.items).includes(SECRET_PLAIN), '审批页摘要里出现了密钥明文');
    const pendAudit = await lastAudit('custody.setPayoutSecret.pending_approval');
    assert.ok(pendAudit && !JSON.stringify(pendAudit.metadata).includes(SECRET_PLAIN), '转审批的审计里出现了密钥明文');
    const ap = await approve(pv!.id);
    assert.equal(ap.status, 200, `批准应成功(实得 ${ap.status} ${errOf(ap)})`);
    const enc = await at('custody', 'payoutSecret');
    assert.ok(typeof enc === 'string' && enc.length > 0, '批准之后密钥没写进去');
    assert.notEqual(enc, SECRET_PLAIN, '密钥是**明文**落库的 —— 应当是 secretBox 密文');
    const doneAudit = await lastAudit('custody.setPayoutSecret');
    assert.ok(!JSON.stringify(doneAudit?.metadata ?? {}).includes(SECRET_PLAIN), '生效审计里出现了密钥明文');
    assert.ok(!JSON.stringify(doneAudit?.metadata ?? {}).includes(String(enc)), '生效审计里出现了密钥密文');
    ok('出款密钥:转审批、payload / 摘要 / 审计三处都没有明文、批准后写的是密文');

    // 长度闸仍在(直接保存那一侧):不足 24 位的密钥被拒、库里那一份一个字节没动。
    // ⚠️ **存量**:这道闸抛的是裸 `Error`,接口层当成未预期异常 → 500 +「服务器错误,请稍后重试」,
    // 真实原因被吞掉(`.claude/rules/admin-design.md` 的 `DomainError` 那条)。T13c 的任务单明写
    // 「`setPayoutSecret` / `setTreasuryAddresses` 里现有的裸 `Error` 是存量,本单不新增」——
    // 所以这里只断言**拒绝成立且没写进去**,不断言文案;改文案是另一单的事,已在回报里交底。
    const encBefore = await at('custody', 'payoutSecret');
    const bad = await call(saver.token, '/api/admin/custody', { action: 'setPayoutSecret', secret: 'short' });
    assert.notEqual(bad.status, 200, '不足 24 位的密钥被放行了');
    assert.equal(await at('custody', 'payoutSecret'), encBefore, '被长度闸拒掉的那次把密钥写进去了');
    const n = await prisma.approvalRequest.count({ where: { tenantId, actionKey: 'control.relax', status: { in: ['PENDING', 'EXECUTING'] } } });
    assert.equal(n, 0, '被长度闸拒掉的那次还开出了一张审批单 —— 校验必须排在建单之前');
    ok('出款密钥:长度闸(≥24 位)仍在、拒绝时不写库也不建单');
  }
  {
    // (c) 最小充值调低 + (d) 出款模式任何变化
    const r1 = await call(saver.token, '/api/admin/custody', { action: 'setMinDeposit', usd: 0 });
    assert.equal(r1.status, 200, `设最小充值应 200(实得 ${r1.status} ${errOf(r1)})`);
    const pv1 = pendingOf(r1);
    assert.ok(pv1, '调低最小充值没有转审批(T13b 没接这条入口,T13c 接上)');
    assert.equal(await at('deposit', 'minUsd'), undefined, '批准之前最小充值就变了');
    assert.equal((await approve(pv1!.id)).status, 200);
    assert.equal(await at('deposit', 'minUsd'), 0, '批准之后最小充值没生效');
    ok('最小充值金额:调低转审批、批准后生效');

    const r2 = await call(saver.token, '/api/admin/custody', { action: 'setPayoutMode', mode: 'MANUAL' });
    assert.equal(r2.status, 200, `设出款模式应 200(实得 ${r2.status} ${errOf(r2)})`);
    const pv2 = pendingOf(r2);
    assert.ok(pv2, '改出款模式没有转审批(方向是 any)');
    assert.notEqual(await at('withdrawal', 'payoutMode'), 'MANUAL', '批准之前出款模式就变了');
    assert.equal((await approve(pv2!.id)).status, 200);
    assert.equal(await at('withdrawal', 'payoutMode'), 'MANUAL', '批准之后出款模式没生效');
    ok('出款模式:任何变化转审批、批准后生效');
  }

  // ══ ⑥ 签名器自报的国库地址不触发审批 ═══════════════════════════════════════════
  console.log('⑥ 签名器自报');
  {
    const n = await prisma.approvalRequest.count({ where: { tenantId, actionKey: 'control.relax' } });
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const { noteObservedTreasury } = await import('../src/lib/custody');
    await noteObservedTreasury(tenant, { evm: `0x${crypto.randomBytes(20).toString('hex')}` });
    assert.ok(await at('custody', 'treasury', 'observedEvm'), '签名器自报没写进去');
    assert.equal(await prisma.approvalRequest.count({ where: { tenantId, actionKey: 'control.relax' } }), n,
      '签名器自报的国库地址开出了审批单 —— 10 秒一次的轮询会把审批列表刷爆');
    ok('签名器自报(observed*):照常写入、零审批单');
  }

  // ══ ⑦ 一租户一张在途(跨入口共用)═════════════════════════════════════════════
  console.log('⑦ 一租户一张在途');
  {
    await clearInflight();
    // 先用六合彩那条入口占住那张单
    const r1 = await savePlays((p) => { p.tema.odds['01'] += 5_000; });
    assert.ok(pendingOf(r1), '前置:六合彩那条入口没开出单');
    // 再从**托管**那条入口提一次放松 → 整次拒绝、一格不写
    const evmBefore = await at('custody', 'treasury', 'evm');
    const r2 = await call(saver.token, '/api/admin/custody', { action: 'setTreasury', family: 'EVM', addresses: [`0x${crypto.randomBytes(20).toString('hex')}`] });
    assert.equal(r2.status, 409, `撞在途单应 409,实得 ${r2.status} ${errOf(r2)}`);
    assert.match(errOf(r2), /已有一张放松管控申请在等/, `拒绝文案没说清在等谁批:${errOf(r2)}`);
    assert.deepEqual(await at('custody', 'treasury', 'evm'), evmBefore, '被拒的那次保存把值写进去了 —— 应该一格都不写');
    const rejected = await lastAudit('custody.setTreasury.rejected');
    assert.ok(rejected, '被拒没有留痕');
    // 只收紧的保存不受影响
    const r3 = await call(saver.token, '/api/admin/custody', { action: 'setMinDeposit', usd: 5 });
    assert.equal(r3.status, 200, `调高最小充值(收紧)应照常生效:${errOf(r3)}`);
    assert.equal(await at('deposit', 'minUsd'), 5);
    ok('一租户一张在途:跨入口共用、整次 409 且一格不写、只收紧的照常生效');
    await clearInflight();
  }

  // ══ ⑧ 闸关:直接生效,审计标 weakened;告警条读得到这几类 ═══════════════════════
  console.log('⑧ 闸关 + 告警条');
  {
    await updateTenantConfig(tenantId, (cfg) => { cfg.approvals = { enabled: false, required: ALL_ONE }; });
    await sleep(2600);
    const target = (await tplPlays()).tema.odds['01'] + 9_000;
    const r = await savePlays((p) => { p.tema.odds['01'] = target; });
    assert.equal(r.status, 200);
    assert.equal(pendingOf(r), null, '闸关时还转了审批');
    assert.equal((await tplPlays()).tema.odds['01'], target, '闸关时没有直接生效');
    const a = await lastAudit('lottery.saveConfig');
    const meta = (a?.metadata ?? {}) as Record<string, unknown>;
    assert.equal(meta.weakened, true, '闸关时的放松没有在审计里标出来');
    assert.ok(Array.isArray(meta.weakenedPaths) && (meta.weakenedPaths as string[]).includes('lottery.config.tema.odds.01'), '审计没列出放松了哪几条路径');
    assert.ok(Array.isArray(meta.changes) && (meta.changes as { path: string }[]).some((c) => c.path === 'lottery.config.tema.odds.01'), '审计没带改前改后');
    ok('闸关:直接生效、审计标 weakened 并带改前改后');

    // 告警条:近 7 天所有 weakened 的配置保存 —— 六合彩与托管这几类都要读得到
    await updateTenantConfig(tenantId, (cfg) => { cfg.approvals = { enabled: true, required: ALL_ONE }; });
    await sleep(2600);
    const feed = await fetch(`${BASE}/api/admin/approvals/config`, { headers: { cookie: `${COOKIE}=${saver.token}` } });
    const fj = (await feed.json()) as { data?: { weakenings?: { labels: string[]; action: string }[] } };
    const rows = fj.data?.weakenings ?? [];
    assert.ok(rows.some((x) => x.action === 'lottery.saveConfig'), `告警条读不到六合彩那一类:${JSON.stringify(rows.map((x) => x.action))}`);
    assert.ok(rows.some((x) => x.labels.some((l) => l.includes('特码'))), `告警条没把六合彩路径翻成人话:${JSON.stringify(rows.slice(0, 3))}`);
    assert.ok(rows.some((x) => x.labels.some((l) => l.includes('国库地址') || l.includes('出款密钥'))), `告警条读不到托管那几类:${JSON.stringify(rows.map((x) => x.labels))}`);
    assert.ok(!JSON.stringify(rows).includes(SECRET_PLAIN), '告警条里出现了密钥明文');
    ok(`告警条列出 ${rows.length} 条近 7 天的放松,六合彩与托管都在里面,且没有密钥明文`);
  }

  console.log(`\n✅ 六合彩 / 托管并入放松管控 HTTP 端到端通过(${passed} 组断言)`);
}

runE2E(main, 'T13c 六合彩 / 托管并入放松管控 HTTP E2E');
