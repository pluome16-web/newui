// 六合彩「期次赔率」接口端到端(HTTP 层)。betting_test 专用。
//
// 前置:另起一个指向 betting_test 的实例;运行:
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 npx tsx scripts/e2e-lottery-http.ts
// 回归聚合器 `npm run test:rewards` 会自己起实例跑它;CI 带 `SKIP_HTTP=1` 不跑 ——
// CI 里拦复发的是 `test/lotteryPlaySchema.test.ts` 那几条结构守卫,两层各管一段。
//
// 为什么必须走 HTTP(战役「六合彩修复」T01 · 盘点 #1):「确认赔率并开盘」「改本期赔率」走的
// `POST /api/admin/lottery/draws/[id]`,它的 zod 曾漏声明 `maxOptionCents`,被静默剥掉 ——
// 运营配的单选项接单上限在开盘那一刻丢掉,每一期实际都不封顶。`scripts/e2e-lottery.ts` 全部直调
// 服务层,那条接口的校验一次都没被打到,缺陷就这样逃了过去。
//
// **请求体与后台页面同形**:先 GET 配置与期次,再照页面的合并方式组出 `plays` 原样发 ——
// 手拼一份的话,测到的是「接口能不能收下我拼的东西」,不是「页面那条路通不通」。
// 两个组装函数逐行照抄页面(出处写在函数头);页面改了合并方式,这里要跟着改。
//
// 会话程序化签发(与既有后台 / 埋点 HTTP E2E 同一手法):后台按 adminSession.ts 口径插 OperatorSession,
// 玩家按 session.ts 口径插 Session;token 的 sha256 入库、token 当 cookie 用,全程不涉及密码。
// 夹具租户自建、跑完删掉 —— 收尾挂在「跑完」上(finally + 中断信号),不挂在「跑绿」上。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { lotteryDayOf, demoYearMappings, type PlayConfig } from '../src/lib/lotteryConfig';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const ADMIN_COOKIE = 'bs_admin_session';
const PLAYER_COOKIE = 'bs_session';
const CAP_CENTS = 500; // 特码每选项接单上限 $5
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

// ── 与后台页面同形的两个组装函数 ─────────────────────────────────────────
// 页面自己的 PlayConfig 类型里 maxOptionCents 是可选的(`src/app/admin/lottery/LotteryClient.tsx` 顶部),照抄。
type PagePlay = Omit<PlayConfig, 'maxOptionCents'> & { maxOptionCents?: number };
interface PageConfig {
  enabled: boolean; plays: Record<string, PagePlay>; zodiacYear: string;
  wuxing: Record<string, number[]>; yearMappings: unknown[]; reviewersRequired: number; maxSelections: number;
}
interface PageDraw { id: string; issue: string; status: string; plays?: Record<string, PagePlay> }

/** 照「设置」Tab 的保存(`LotteryClient.tsx` 的 `SettingsTab` → `save`;T14 拆页后在六合彩配置页)。 */
function settingsSaveBody(local: PageConfig) {
  const plays = Object.fromEntries(Object.entries(local.plays).map(([p, c]) => [p, { enabled: c.enabled, odds: c.odds, minCents: c.minCents, maxCents: c.maxCents, maxOptionCents: c.maxOptionCents ?? 0 }]));
  return { enabled: local.enabled, plays, zodiacYear: local.zodiacYear, wuxing: local.wuxing, yearMappings: local.yearMappings ?? [], reviewersRequired: local.reviewersRequired, maxSelections: local.maxSelections };
}

/** 照「本期赔率」编辑器的初值(`LotteryClient.tsx` 的 `mergedDrawPlays`):模板 ← 本期快照覆盖。编辑器「保存 / 确认并开盘」原样提交它。 */
function mergedDrawPlays(d: PageDraw, cfg: PageConfig | null): Record<string, PagePlay> {
  const base = cfg?.plays ?? {};
  const out: Record<string, PagePlay> = {};
  for (const p of Object.keys(base)) {
    const dp = d.plays?.[p];
    out[p] = { ...base[p], ...(dp ?? {}), odds: { ...base[p].odds, ...(dp?.odds ?? {}) } };
  }
  return out;
}

// ── HTTP ─────────────────────────────────────────────────────────────────
type ApiRes<T> = { ok: boolean; data?: T; error?: string };
type Method = 'GET' | 'POST' | 'PUT';
async function call<T>(cookie: string, token: string, path: string, method: Method = 'GET', body?: unknown): Promise<{ status: number; json: ApiRes<T> | null }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', cookie: `${cookie}=${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json().catch(() => null)) as ApiRes<T> | null };
}

async function cleanup(tid: string) {
  await prisma.auditLog.deleteMany({ where: { tenantId: tid } });
  await prisma.riskFlag.deleteMany({ where: { tenantId: tid } });
  await prisma.eventDispatch.deleteMany({ where: { tenantId: tid } });
  await prisma.analyticsEvent.deleteMany({ where: { tenantId: tid } });
  await prisma.roundNo.deleteMany({ where: { tenantId: tid } }); // 注单号登记表没挂租户外键,不删就永久残留
  await prisma.wagerEntry.deleteMany({ where: { tenantId: tid } });
  await prisma.lotteryBet.deleteMany({ where: { tenantId: tid } });
  await prisma.lotteryDraw.deleteMany({ where: { tenantId: tid } });
  await prisma.lotteryConfig.deleteMany({ where: { tenantId: tid } });
  await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: tid } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId: tid } });
  await prisma.account.deleteMany({ where: { tenantId: tid } });
  await prisma.session.deleteMany({ where: { user: { tenantId: tid } } });
  await prisma.user.deleteMany({ where: { tenantId: tid } });
  await prisma.operatorSession.deleteMany({ where: { operator: { tenantId: tid } } });
  await prisma.operator.deleteMany({ where: { tenantId: tid } });
  await prisma.adminRole.deleteMany({ where: { tenantId: tid } });
  await prisma.tenant.delete({ where: { id: tid } });
}

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST 置空,否则后台会话一路 401)`);

  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenant = await prisma.tenant.create({ data: { slug: `lot-http-${stamp}`, name: 'Lottery HTTP E2E' } });
  const tid = tenant.id;
  let cleaned = false;
  const tidy = async () => { if (cleaned) return; cleaned = true; await cleanup(tid); };
  // 中断(Ctrl+C / 聚合器被杀)也要删夹具:收尾挂在「跑完」上,不挂在「跑绿」上。
  for (const sig of ['SIGINT', 'SIGTERM'] as const) {
    process.once(sig, () => { tidy().catch((e) => console.error('夹具清理失败:', e)).finally(() => process.exit(130)); });
  }

  try {
    // ── 夹具:后台运营(lottery.manage)+ 玩家 + $100 余额 ─────────────────
    const role = await prisma.adminRole.create({ data: { tenantId: tid, name: `lot-http-${stamp}`, permissions: ['lottery.manage'] } });
    const op = await prisma.operator.create({
      data: { tenantId: tid, email: `lot-http-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'E2E 六合彩', roleId: role.id, isSuper: false },
    });
    const adminToken = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(adminToken), expiresAt: new Date(Date.now() + 3_600_000) } });
    const player = await prisma.user.create({ data: { tenantId: tid, username: `lot-http-${stamp}`, passwordHash: 'x'.repeat(60) } });
    const playerToken = crypto.randomBytes(32).toString('hex');
    await prisma.session.create({ data: { userId: player.id, tokenHash: sha256(playerToken), expiresAt: new Date(Date.now() + 3_600_000) } });
    await prisma.$transaction(async (tx) => {
      const u = await getOrCreateAccount(tx, { tenantId: tid, type: 'USER', currency: 'USD', userId: player.id });
      const ext = await getOrCreateAccount(tx, { tenantId: tid, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 'e2e-lottery-http 测试夹具:每轮自建租户,跑完整个删掉', tenantId: tid, type: 'DEPOSIT',
        reference: `seed:${player.id}`, postings: [{ account: ext, amount: -10_000n }, { account: u, amount: 10_000n }],
      });
    });

    const admin = <T>(path: string, method: Method = 'GET', body?: unknown) => call<T>(ADMIN_COOKIE, adminToken, path, method, body);
    const loadPage = async () => {
      const r = await admin<{ config: PageConfig; draws: PageDraw[] }>('/api/admin/lottery');
      assert.equal(r.status, 200, `GET /api/admin/lottery 应 200,实为 ${r.status}(${r.json?.error ?? ''})`);
      return r.json!.data!;
    };
    const snapshotTema = async (drawId: string) => {
      const row = await prisma.lotteryDraw.findFirstOrThrow({ where: { id: drawId, tenantId: tid }, select: { plays: true } });
      return (row.plays as unknown as Record<string, PagePlay>).tema;
    };
    let drawId = '';
    const bet = (option: string, amount: string) =>
      call<{ count: number }>(PLAYER_COOKIE, playerToken, '/api/lottery/bet', 'POST', { drawId, play: 'tema', entries: [{ option, amount }] });
    const assertOverCap = async (option: string, when: string) => {
      const r = await bet(option, '1');
      assert.equal(r.json?.ok, false,
        `超上限应被拒(${when}):特码 ${option} 本期已接 $5、上限 $5,再押 $1 却成功了 —— 本期上限在接口那一步丢了(盘点 #1 的形状)`);
      assert.match(r.json?.error ?? '', new RegExp(`「${option}」本期接单已达上限\\(\\$5\\)`),
        `超上限的拒绝要说出选项与上限(${when}),实为「${r.json?.error}」`);
    };

    // ── ① 配置页保存:给特码配上限(PUT 行为不变,只是换成引用共用 schema)──────
    const p1 = await loadPage();
    assert.equal(p1.config.plays.tema.maxOptionCents, 0, '新租户的默认上限应为 0(不限)—— 起点不对,后面测不到差异');
    const local: PageConfig = JSON.parse(JSON.stringify(p1.config));
    local.enabled = true;
    // 年映射:T21 起没配那一年就**拒建**,所以这里得先配上(与运营上线前要做的是同一件事)。
    local.yearMappings = demoYearMappings();
    local.plays.tema.maxOptionCents = CAP_CENTS; // 运营在「设置」里把特码的「单选项接单上限」填成 $5
    const saved = await admin<{ ok: true }>('/api/admin/lottery', 'PUT', settingsSaveBody(local));
    assert.equal(saved.status, 200, `保存配置应 200,实为 ${saved.status}(${saved.json?.error ?? ''})`);
    const p1b = await loadPage();
    assert.equal(p1b.config.enabled, true);
    assert.equal(p1b.config.plays.tema.maxOptionCents, CAP_CENTS, '配置接口没把上限存下来');
    ok('配置页保存:特码单选项上限 $5 存进配置,彩种启用');

    // ── ② 建期(草稿):快照带着上限 ──────────────────────────────────────
    const issue = `HTTP-${stamp}`;
    // 建期接口 2026-09-12(T21)起**收单期对象、不再收 `draws[]`**,且开奖日期必填。
    const closeAt1 = new Date(Date.now() + 2 * 3_600_000);
    const created = await admin<{ issue: string; drawDate: string; warnings: string[] }>(
      '/api/admin/lottery', 'POST', { issue, drawDate: lotteryDayOf(closeAt1), closeAt: closeAt1.toISOString() });
    assert.equal(created.status, 200, `建期应 200,实为 ${created.status}(${created.json?.error ?? ''})`);
    assert.equal(created.json?.data?.issue, issue);
    assert.equal(created.json?.data?.drawDate, lotteryDayOf(closeAt1), '接口应把落库的开奖日期原样回给页面');
    const p2 = await loadPage();
    const d2 = p2.draws.find((x) => x.issue === issue);
    assert.ok(d2, '建完的期次不在列表里');
    drawId = d2.id;
    assert.equal(d2.status, 'DRAFT');
    assert.equal(d2.plays?.tema.maxOptionCents, CAP_CENTS, '建期快照里就没有上限 —— 问题在建期,不在开盘');
    ok('建期落草稿,本期快照带着 $5 上限');

    // ── ③ 确认赔率并开盘:请求体 = 编辑器初值,原样提交 ──────────────────────
    const pub = await admin<{ status: string }>(`/api/admin/lottery/draws/${drawId}`, 'POST', { action: 'publish', plays: mergedDrawPlays(d2, p2.config) });
    assert.equal(pub.status, 200, `开盘应 200,实为 ${pub.status}(${pub.json?.error ?? ''})`);
    assert.equal(pub.json?.data?.status, 'OPEN', '新租户没有在售期,应直接开盘');
    ok('经后台接口「确认赔率并开盘」,期次投注中');

    // ── ④ 玩家下注:上限内成功、累计超上限被拒 ─────────────────────────────
    for (const [amt, what] of [['3', '第一笔 $3'], ['2', '第二笔 $2(累计 $5 = 上限,不超)']] as const) {
      const r = await bet('07', amt);
      assert.equal(r.json?.ok, true, `${what}应成功,实为「${r.json?.error}」`);
    }
    await assertOverCap('07', '开盘之后');
    const other = await bet('08', '1');
    assert.equal(other.json?.ok, true, `上限按选项算:特码 08 押 $1 应成功,实为「${other.json?.error}」`);
    ok('开盘后:特码 07 押到 $5 为止,第 $6 被拒并说出选项与上限;08 不受影响');

    // ── ⑤ 改本期赔率(页面同形,顺手改一个赔率)→ 上限仍在 ───────────────────
    const p5 = await loadPage();
    const plays5 = mergedDrawPlays(p5.draws.find((x) => x.id === drawId)!, p5.config);
    plays5.tema.odds['07'] = 45000; // 运营在编辑器里把特码 07 改成 45 倍
    const r5 = await admin(`/api/admin/lottery/draws/${drawId}`, 'POST', { action: 'setOdds', plays: plays5 });
    assert.equal(r5.status, 200, `改本期赔率应 200,实为 ${r5.status}(${r5.json?.error ?? ''})`);
    const snap5 = await snapshotTema(drawId);
    assert.equal(snap5.odds['07'], 45000, '改本期赔率没写进快照 —— 这一步什么都没测到');
    assert.equal(snap5.maxOptionCents, CAP_CENTS, `改本期赔率之后快照里的上限变成了 ${snap5.maxOptionCents}`);
    await assertOverCap('07', '改本期赔率之后');
    ok('改本期赔率:赔率改进快照,$5 上限仍在,07 再押仍被拒');

    // ── ⑥ 非页面形状:故意删掉每个玩法的 maxOptionCents,验「缺键沿用快照」的兜底 ──
    const p6 = await loadPage();
    const plays6 = mergedDrawPlays(p6.draws.find((x) => x.id === drawId)!, p6.config);
    for (const c of Object.values(plays6)) delete c.maxOptionCents;
    const r6 = await admin(`/api/admin/lottery/draws/${drawId}`, 'POST', { action: 'setOdds', plays: plays6 });
    assert.equal(r6.status, 200, `缺键的改赔率请求应被接受,实为 ${r6.status}(${r6.json?.error ?? ''})`);
    const snap6 = await snapshotTema(drawId);
    assert.equal(snap6.maxOptionCents, CAP_CENTS, `请求缺上限时快照应沿用 $5,实为 ${snap6.maxOptionCents}(0 或缺 = 不限,正是盘点 #1 的形状)`);
    await assertOverCap('07', '缺键改赔率之后');
    ok('请求里缺上限:沿用本期快照的 $5,不落成「不限」');

    // ── ⑦ 存量在售期(PO 2026-09-11 选 A):改本期赔率不把上限带进去 ─────────────
    // 把本期快照改成「发布前被旧接口剥掉」的样子:每个玩法都没有 maxOptionCents。
    const row7 = await prisma.lotteryDraw.findFirstOrThrow({ where: { id: drawId, tenantId: tid }, select: { plays: true } });
    const stripped = Object.fromEntries(Object.entries(row7.plays as unknown as Record<string, PagePlay>)
      .map(([p, c]) => { const { maxOptionCents: _dropped, ...rest } = c; void _dropped; return [p, rest]; }));
    await prisma.lotteryDraw.update({ where: { id: drawId }, data: { plays: stripped as Prisma.InputJsonValue } });
    const p7 = await loadPage();
    const plays7 = mergedDrawPlays(p7.draws.find((x) => x.id === drawId)!, p7.config);
    assert.equal(plays7.tema.maxOptionCents, CAP_CENTS,
      '前置:页面给存量期组出的请求体应带着配置里的 $5 —— 不带的话这一步测不到「忽略请求里的上限」');
    const r7 = await admin(`/api/admin/lottery/draws/${drawId}`, 'POST', { action: 'setOdds', plays: plays7 });
    assert.equal(r7.status, 200, `改存量在售期的赔率应 200,实为 ${r7.status}(${r7.json?.error ?? ''})`);
    const snap7 = await snapshotTema(drawId);
    assert.equal('maxOptionCents' in snap7, false,
      `存量在售期被改赔率时写进了上限 ${snap7.maxOptionCents} —— 卖到一半开始拒注(违反决定 1,PO 选 A)`);
    const big = await bet('09', '6');
    assert.equal(big.json?.ok, true, `存量在售期不封顶:特码 09 押 $6 应成功,实为「${big.json?.error}」`);
    ok('存量在售期:页面把配置里的上限带进来也不写入,仍不封顶(PO 选 A)');

    // ── ⑧ 排队中的存量期:重新确认赔率并开盘 → 上限写进去,开卖后封顶 ──────────
    // **这一步是接口层唯一承重的地方。** 上面几步里,就算期次接口把 maxOptionCents 剥掉,
    // 服务层「缺键沿用快照」也会把快照里的 $5 补回来 —— 接口坏了用例照样绿(证伪实测,纪律 ②‴)。
    // 只有「快照里本来没有、请求里带着」的期次,上限才必须穿过接口:排队中的存量期正是这种。
    const issue2 = `HTTP-${stamp}-Q`;
    const closeAt2 = new Date(Date.now() + 3 * 3_600_000);
    const c8 = await admin<{ issue: string }>('/api/admin/lottery', 'POST', { issue: issue2, drawDate: lotteryDayOf(closeAt2), closeAt: closeAt2.toISOString() });
    assert.equal(c8.status, 200, `建第二期应 200,实为 ${c8.status}(${c8.json?.error ?? ''})`);
    const p8 = await loadPage();
    const q = p8.draws.find((x) => x.issue === issue2)!;
    const pub8 = await admin<{ status: string }>(`/api/admin/lottery/draws/${q.id}`, 'POST', { action: 'publish', plays: mergedDrawPlays(q, p8.config) });
    assert.equal(pub8.json?.data?.status, 'SCHEDULED', `已有在售期,第二期应排队,实为 ${pub8.json?.data?.status ?? pub8.json?.error}`);
    // 把它的快照改成「发布前被旧接口剥掉」的样子。
    const row8 = await prisma.lotteryDraw.findFirstOrThrow({ where: { id: q.id, tenantId: tid }, select: { plays: true } });
    const stripped8 = Object.fromEntries(Object.entries(row8.plays as unknown as Record<string, PagePlay>)
      .map(([p, c]) => { const { maxOptionCents: _dropped, ...rest } = c; void _dropped; return [p, rest]; }));
    await prisma.lotteryDraw.update({ where: { id: q.id }, data: { plays: stripped8 as Prisma.InputJsonValue } });
    // 运营点「改赔率 / 重新开盘」→ 编辑器原样提交(页面会把配置里当前的 $5 带进来)。
    const p8b = await loadPage();
    const plays8 = mergedDrawPlays(p8b.draws.find((x) => x.id === q.id)!, p8b.config);
    assert.equal(plays8.tema.maxOptionCents, CAP_CENTS, '前置:页面给排队存量期组出的请求体应带着配置里的 $5');
    const re8 = await admin<{ status: string }>(`/api/admin/lottery/draws/${q.id}`, 'POST', { action: 'publish', plays: plays8 });
    assert.equal(re8.status, 200, `重新确认开盘应 200,实为 ${re8.status}(${re8.json?.error ?? ''})`);
    // 封掉第一期,排队那一期顶上来。
    const close8 = await admin(`/api/admin/lottery/draws/${drawId}`, 'POST', { action: 'close' });
    assert.equal(close8.status, 200, `封盘应 200,实为 ${close8.status}(${close8.json?.error ?? ''})`);
    const p8c = await loadPage();
    assert.equal(p8c.draws.find((x) => x.id === q.id)?.status, 'OPEN', '第一期封盘后,排队那一期应顶上来开卖');
    drawId = q.id;
    const r8 = await bet('07', '5');
    assert.equal(r8.json?.ok, true, `排队存量期开卖后押特码 07 $5(= 上限)应成功,实为「${r8.json?.error}」`);
    await assertOverCap('07', '排队中的存量期重新确认赔率并开盘之后');
    ok('排队中的存量期:重新确认赔率并开盘把 $5 上限写进去,开卖后 07 押到 $5 为止');

    // ── ⑨ 每个写动作都留了审计 ───────────────────────────────────────────
    const audits = await prisma.auditLog.groupBy({ by: ['action'], where: { tenantId: tid }, _count: true });
    const n = (a: string) => audits.find((x) => x.action === a)?._count ?? 0;
    assert.equal(n('lottery.saveConfig'), 1, '保存配置应留 1 条审计');
    assert.equal(n('lottery.publish'), 3, '三次开盘(第一期 · 第二期排队 · 第二期重新确认)应各留 1 条审计');
    assert.equal(n('lottery.setDrawOdds'), 3, '三次改本期赔率应各留 1 条审计');
    assert.equal(n('lottery.close'), 1, '封盘应留 1 条审计');
    ok('审计:保存配置 / 开盘 / 改本期赔率 / 封盘各有记录');

    console.log(`\n✅ 六合彩期次赔率 HTTP E2E 通过(${passed} 组断言)\n`);
  } finally {
    await tidy();
    const left = await prisma.tenant.count({ where: { id: tid } });
    assert.equal(left, 0, `夹具租户 ${tid} 没删掉`);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
