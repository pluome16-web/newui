// T25 修前 / 修后对比探针(betting_test 专用)。
//
// 测的是 4 处「有效注」接线的**实际输出**,不是源码:
//   ① 下注时单选项上限累计 —— 用两笔「探针注」量出已接注额:探针用户余额为 0,
//      金额 = 上限 − 有效已接额 时越过上限闸、撞「余额不足」;再多 1 分就撞「接单已达上限」。
//      两笔都整笔回滚,不改夹具。
//   ② finalizeDraw 回写期次的注数 / 投注额 / 派彩(结算一期后读期次行)。
//   ③ drawExposure(敞口看板)的完整返回。
//   ④ GET /api/admin/lottery 期次列表每期的注数 / 投注额 / 派彩(走 HTTP,需要指向 betting_test 的实例)。
//
// 夹具三期(每轮自建租户,跑完整个删掉;正常与异常两条出口都清 —— runE2E + trackTenant):
//   D「结算」:有效注 + 撤单注 + 一注构造成 VOIDED(见下)→ 录号 → 审核 → settleDraw
//   C「整期作废」:一注 → voidDraw(注单 VOIDED)
//   A「在售」:特码 07 有效 $3 + 撤单 $2 + 构造 VOIDED $4;上限 $10
// ⚠️ 原「B:结算后冲正」(用 reverseSettledDraw 构造夹具)已随「六合彩整期冲正」功能整体下线
//    (2026-09-22)一并删除 —— 本探针早已跑完 T25 的修前/修后对比,是本战役已完结的存档脚本,
//    不再补新的模拟状态去替代它,直接砍掉这一期夹具与相应输出即可。
// ⚠️「构造 VOIDED」:A / D 里各有一注直接改库成 VOIDED。真实流程里 VOIDED 只出现在作废期 / 冲正期,
//    而这两期都不再接注、不再结算 —— 不构造的话,①② 两处**区分不出「VOIDED 排除了没有」**。
//    它只改注单状态,不动账本(本金留在庄家账上),对夹具租户之外零影响。
//
// 用法(在仓库根目录):
//   node docs/campaigns/2026-09-13-循环引用告警/verify/scripts/runner.mjs . npx tsx \
//     docs/campaigns/2026-09-11-六合彩修复/verify/t25/probe.ts <标签> <BASE_URL>
// 输出:stdout 一行 JSON(`RESULT <json>`),值里没有任何 id,可跨轮逐项比较。
//
// 实机验收用同一份夹具,但要**留着**给浏览器看(修前量一次、修后量一次):
//   … probe.ts live <BASE_URL>    —— 固定租户 slug `t25-live`(先清同名旧夹具),不自动清;
//                                     额外建一个有 $100 的玩家 pat,后台 / 玩家会话 token 写到 $T25_TOKENS 指的文件(不进仓库)。
//                                     dev 实例要带 DEFAULT_TENANT_SLUG=t25-live 起,玩家页才落到这个租户。
//   … probe.ts --clean             —— 删掉 `t25-live`(验完必须跑)。
import crypto from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { prisma } from '../../../../../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../../../../../src/lib/ledger';
import { demoYearMappings, lotteryDayOf } from '../../../../../src/lib/lotteryConfig';
import {
  saveLotteryConfig, loadLotteryConfig, createDraw, publishDraw, placeBets, cancelBet,
  enterDraw, reviewDraw, settleDraw, voidDraw,
} from '../../../../../src/lib/lottery';
import { drawExposure } from '../../../../../src/lib/lotteryReports';
import { runE2E, trackTenant, purgeTenants } from '../../../../../scripts/e2eCleanup';
import { assertTestDb } from '../../../../../scripts/assertTestDb';

assertTestDb();

const label = process.argv[2] ?? 'unlabeled';
const BASE = process.argv[3] ?? 'http://localhost:3125';
const C = (d: number) => BigInt(Math.round(d * 100));
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const big = (_k: string, v: unknown) => (typeof v === 'bigint' ? `${v}n` : v);

const LIVE_SLUG = 't25-live';
const purgeLive = async () => {
  const old = await prisma.tenant.findUnique({ where: { slug: LIVE_SLUG } });
  if (old) await purgeTenants([old.id]);
  return old ? 1 : 0;
};

async function main() {
  if (label === '--clean') { console.log(`删除 ${LIVE_SLUG}:${await purgeLive()} 个;剩余 ${await prisma.tenant.count({ where: { slug: LIVE_SLUG } })}`); return; }
  const keep = label === 'live';
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE}`);
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  if (keep) await purgeLive();
  const tenant = await prisma.tenant.create({ data: { slug: keep ? LIVE_SLUG : `t25-probe-${stamp}`, name: keep ? 'T25 实机' : 'T25 probe' } });
  const tid = tenant.id;
  if (!keep) trackTenant(tid);

  const role = await prisma.adminRole.create({ data: { tenantId: tid, name: `t25-${stamp}`, permissions: ['lottery.manage'] } });
  const op = await prisma.operator.create({
    data: { tenantId: tid, email: `t25-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'T25 probe', roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });

  const mk = (name: string) => prisma.user.create({ data: { tenantId: tid, username: `${name}-${stamp}`, passwordHash: 'x'.repeat(60) } });
  const alice = await mk('alice');
  const zed = await mk('zed'); // 探针用户:余额 0
  await prisma.$transaction(async (tx) => {
    const u = await getOrCreateAccount(tx, { tenantId: tid, type: 'USER', currency: 'USD', userId: alice.id });
    const ext = await getOrCreateAccount(tx, { tenantId: tid, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, { repeatable: 'T25 探针夹具:每轮自建租户,跑完整个删掉', tenantId: tid, type: 'DEPOSIT', reference: `seed:${alice.id}`, postings: [{ account: ext, amount: -C(1000) }, { account: u, amount: C(1000) }] });
  });

  await saveLotteryConfig(tid, { enabled: true, yearMappings: demoYearMappings() });
  const cfg = await loadLotteryConfig(tid);
  const plays = JSON.parse(JSON.stringify(cfg.plays));
  plays.tema.maxOptionCents = Number(C(10));
  await saveLotteryConfig(tid, { plays });

  const open = async (issue: string) => {
    const closeAt = new Date(Date.now() + 3_600_000);
    const d = await createDraw(tid, { issue, drawDate: lotteryDayOf(closeAt), closeAt });
    await publishDraw(tid, d.id, 'op-A');
    return d;
  };
  const bet = (drawId: string, userId: string, play: string, option: string, dollars: number) =>
    placeBets({ tenantId: tid, userId, drawId, play, entries: [{ option, amountCents: C(dollars) }] });
  const betRow = async (groupId: string) => (await prisma.lotteryBet.findFirstOrThrow({ where: { tenantId: tid, groupId } })).id;
  const close = (drawId: string) => prisma.lotteryDraw.update({ where: { id: drawId }, data: { status: 'CLOSED', closeAt: new Date(Date.now() - 1000) } });
  const settle = async (drawId: string, special: number) => {
    await close(drawId);
    await enterDraw(tid, 'op-A', drawId, { normals: [1, 2, 3, 4, 5, 6], special });
    await reviewDraw(tid, 'op-B', drawId);
    await settleDraw(tid, drawId);
  };

  // D:结算(① 撤单注 · 构造 VOIDED 注 · 有效注中 / 未中各一)
  const D = await open('T25-D');
  await bet(D.id, alice.id, 'tema', '07', 5);   // 中
  await bet(D.id, alice.id, 'tema', '08', 6);   // 未中
  await cancelBet(tid, alice.id, await betRow((await bet(D.id, alice.id, 'tema', '09', 7)).groupId));
  const dVoid = await betRow((await bet(D.id, alice.id, 'tema', '12', 8)).groupId); // 换选项:同选项会撞 $10 上限
  await prisma.lotteryBet.update({ where: { id: dVoid }, data: { status: 'VOIDED', settledAt: new Date() } });
  await settle(D.id, 7);

  // C:整期作废
  const Cd = await open('T25-C');
  await bet(Cd.id, alice.id, 'tema', '11', 6);
  await voidDraw(tid, Cd.id, { reason: 'T25 探针:整期作废' });

  // A:在售(上限 $10;有效 $3 · 撤单 $2 · 构造 VOIDED $4)
  const A = await open('T25-A');
  await bet(A.id, alice.id, 'tema', '07', 3);
  await bet(A.id, alice.id, 'liangmian', 'BIG', 1);
  await cancelBet(tid, alice.id, await betRow((await bet(A.id, alice.id, 'tema', '07', 2)).groupId));
  const aVoid = await betRow((await bet(A.id, alice.id, 'tema', '07', 4)).groupId);
  await prisma.lotteryBet.update({ where: { id: aVoid }, data: { status: 'VOIDED', settledAt: new Date() } });

  // ① 两笔探针(都整笔回滚)
  const probe = async (dollars: number) => {
    try { await bet(A.id, zed.id, 'tema', '07', dollars); return 'ACCEPTED(未预期:探针用户余额为 0)'; } catch (e) { return e instanceof Error ? `${e.constructor.name}: ${e.message}` : String(e); }
  };
  const site1 = { 'probe $7.00(上限 − 有效 $3)': await probe(7), 'probe $7.01': await probe(7.01) };

  // ②
  const drawRow = async (id: string) => {
    const r = await prisma.lotteryDraw.findUniqueOrThrow({ where: { id }, select: { status: true, betCount: true, betCents: true, payoutCents: true } });
    return r;
  };
  const site2 = { D: await drawRow(D.id), C: await drawRow(Cd.id) };

  // ③
  const strip = (x: Awaited<ReturnType<typeof drawExposure>>) => {
    const o = JSON.parse(JSON.stringify(x, big));
    if (o.draw) o.draw = { issue: o.draw.issue, status: o.draw.status };
    return o;
  };
  const site3 = { A: strip(await drawExposure(tid, A.id)), C: strip(await drawExposure(tid, Cd.id)), D: strip(await drawExposure(tid, D.id)) };

  // ④
  const res = await fetch(`${BASE}/api/admin/lottery`, { headers: { cookie: `bs_admin_session=${token}` } });
  const json = (await res.json()) as { ok: boolean; error?: string; data?: { draws: { issue: string; status: string; betCount: number; betCents: string; payoutCents: string }[] } };
  if (res.status !== 200 || !json.ok) throw new Error(`GET /api/admin/lottery ${res.status} ${json.error ?? ''}`);
  const site4 = Object.fromEntries(json.data!.draws.map((d) => [d.issue, { status: d.status, betCount: d.betCount, betCents: d.betCents, payoutCents: d.payoutCents }]).sort());

  if (keep) {
    const pat = await mk('pat');
    await prisma.$transaction(async (tx) => {
      const u = await getOrCreateAccount(tx, { tenantId: tid, type: 'USER', currency: 'USD', userId: pat.id });
      const ext = await getOrCreateAccount(tx, { tenantId: tid, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, { repeatable: 'T25 实机夹具:验完 --clean 整个删掉', tenantId: tid, type: 'DEPOSIT', reference: `seed:${pat.id}`, postings: [{ account: ext, amount: -C(100) }, { account: u, amount: C(100) }] });
    });
    const playerToken = crypto.randomBytes(32).toString('hex');
    await prisma.session.create({ data: { userId: pat.id, tokenHash: sha256(playerToken), expiresAt: new Date(Date.now() + 3_600_000) } });
    if (!process.env.T25_TOKENS) throw new Error('live 模式要给 T25_TOKENS(token 落盘的文件,放 scratchpad,不进仓库)');
    writeFileSync(process.env.T25_TOKENS, JSON.stringify({ admin: token, player: playerToken }));
  }
  console.log(`RESULT ${JSON.stringify({ label, site1, site2, site3, site4 }, big)}`);
}

runE2E(main, `T25 探针 ${label}`);
