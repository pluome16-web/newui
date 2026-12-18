// T09 实机验收夹具:在**自建租户**里走一遍真的对冲检测(`evaluateLotteryHedge`),
// 看风控告警页「详情」那一格里两个名字的先后是否与两面、金额一一对应。
//
//   · seed    —— 自建租户 `t09-hedge-live` + 两名玩家(A 押「大」、B 押「小」,**A 的 id 比 B 大**,
//                按 id 升序会排反)+ 同 IP 同 UA 的会话(让两人被判关联)+ 一期六合彩两注;
//                然后调真的 `evaluateLotteryHedge` 出告警与通知。另建第三名玩家一条 `large_bet`,
//                给「行高是否与相邻行一致」当参照。一名租户超管算子 + 会话(不涉密码)。
//   · --clean —— 删会话、算子、租户(`purgeTenants` 连带全部数据),打印残留数(应为 0)。
//
// 只许连 betting_test(第一行断言)。不碰任何共享租户与平台级单例。
//
// 用法(在仓库根目录,经 t09-run.mjs 注入 betting_test 连接串):
//   node docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t09/t09-run.mjs npx tsx docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t09/t09-live-fixture.ts seed
//   node docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t09/t09-run.mjs npx tsx docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t09/t09-live-fixture.ts --clean
import crypto from 'node:crypto';
import { prisma } from '../../../../../src/lib/prisma';
import { evaluateLotteryHedge } from '../../../../../src/lib/risk';
import { purgeTenants } from '../../../../../scripts/e2eCleanup';

const SLUG = 't09-hedge-live';
const EMAIL = 't09-hedge-live-op@e2e.local';
const A_ID = 'zz-t09-hedge-a-big';   // 押「大」,id 更大
const B_ID = 'aa-t09-hedge-b-small'; // 押「小」,id 更小
const C_ID = 'mm-t09-hedge-c-ref';   // 参照行
const IP = '198.51.100.77';
const UA = 'T09-hedge-live-UA';

async function seed() {
  const t = await prisma.tenant.create({ data: { slug: SLUG, name: 'T09 对冲告警验收租户' } });
  const mk = (id: string, username: string) => prisma.user.create({ data: { id, tenantId: t.id, username, passwordHash: 'x'.repeat(60) } });
  const a = await mk(A_ID, 't09_A_big');
  const b = await mk(B_ID, 't09_B_small');
  await mk(C_ID, 't09_C_ref');
  for (const u of [a, b]) {
    await prisma.session.create({
      data: { userId: u.id, tokenHash: crypto.randomBytes(32).toString('hex'), ip: IP, userAgent: UA, expiresAt: new Date(Date.now() + 3_600_000) },
    });
  }
  const draw = await prisma.lotteryDraw.create({ data: { tenantId: t.id, issue: 't09-001', closeAt: new Date() } });
  // A 的注先落库 —— 检测按注单首次出现的那一面定 A(`findLinkedHedgePairs`),这里让押「大」的 A 当 A。
  await prisma.lotteryBet.create({ data: { tenantId: t.id, userId: a.id, drawId: draw.id, play: 'liangmian', option: 'BIG', oddsMilli: 1980, amountCents: 1000n } });
  await prisma.lotteryBet.create({ data: { tenantId: t.id, userId: b.id, drawId: draw.id, play: 'liangmian', option: 'SMALL', oddsMilli: 1980, amountCents: 900n } });

  const r = await evaluateLotteryHedge({ tenant: t, drawId: draw.id });
  console.log(`真检测:pairs=${r.pairs} lookups=${r.lookups} flagged=${r.flagged}`);

  await prisma.riskFlag.create({ data: { tenantId: t.id, userId: C_ID, type: 'large_bet', severity: 'MEDIUM', detail: { amountUsd: '1200', game: 'dice' } } });

  // 读回:告警详情与通知文案,逐位核对「第 i 个名字押的就是第 i 面、第 i 个金额」
  const nameOfId = new Map([[a.id, a.username], [b.id, b.username]]);
  const betByName = new Map([[a.username, { side: 'BIG', amt: '1000' }], [b.username, { side: 'SMALL', amt: '900' }]]);
  const flags = await prisma.riskFlag.findMany({ where: { tenantId: t.id, type: 'hedge_betting' }, orderBy: { createdAt: 'asc' } });
  let ok = flags.length === 2;
  for (const f of flags) {
    const d = f.detail as { accounts: string[]; sides: string[]; amounts: string[] };
    console.log(`标记(用户 ${nameOfId.get(f.userId)}):accounts=${JSON.stringify(d.accounts)} sides=${JSON.stringify(d.sides)} amounts=${JSON.stringify(d.amounts)}`);
    for (const i of [0, 1]) {
      const bet = betByName.get(d.accounts[i]);
      const aligned = !!bet && bet.side === d.sides[i] && bet.amt === d.amounts[i];
      console.log(`  第 ${i + 1} 位:${d.accounts[i]} → 实际押 ${bet?.side}/${bet?.amt},详情写 ${d.sides[i]}/${d.amounts[i]} → ${aligned ? '对齐' : '错位'}`);
      if (!aligned) ok = false;
    }
  }
  const idAsc = [a.id, b.id].sort().map((id) => nameOfId.get(id));
  console.log(`对照:若按 id 升序,accounts 会是 ${JSON.stringify(idAsc)}(与 sides ${JSON.stringify(['BIG', 'SMALL'])} 错位)`);
  const notes = await prisma.notification.findMany({ where: { tenantId: t.id, audience: 'OPERATORS' }, select: { title: true, body: true } });
  for (const n of notes) console.log(`通知:${n.title} | ${n.body}`);
  if (!notes.some((n) => n.body.includes('t09_A_big / t09_B_small 在同一期六合彩押了对立面(BIG vs SMALL)'))) ok = false;
  console.log(`读回判定:${ok ? '全部对齐' : '有错位'}`);

  const op = await prisma.operator.create({
    data: { email: EMAIL, tenantId: t.id, isSuper: true, status: 'ACTIVE', passwordHash: 'x-not-a-valid-bcrypt-hash-verify-only' },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 3 * 3_600_000) },
  });
  console.log(`会话 cookie:bs_admin_session=${token}`);
  if (!ok) process.exitCode = 2;
}

async function clean() {
  const op = await prisma.operator.findUnique({ where: { email: EMAIL } });
  if (op) {
    const s = await prisma.operatorSession.deleteMany({ where: { operatorId: op.id } });
    await prisma.operator.delete({ where: { id: op.id } });
    console.log(`已删算子与 ${s.count} 条会话`);
  }
  const s = await prisma.session.deleteMany({ where: { userId: { in: [A_ID, B_ID, C_ID] } } });
  console.log(`已删玩家会话 ${s.count} 条`);
  const t = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (t) { await purgeTenants([t.id]); console.log('已删自建租户及其全部数据'); }
  const left = await prisma.tenant.count({ where: { slug: SLUG } })
    + await prisma.operator.count({ where: { email: EMAIL } })
    + await prisma.user.count({ where: { id: { in: [A_ID, B_ID, C_ID] } } })
    + await prisma.session.count({ where: { ip: IP, userAgent: UA } });
  console.log(`残留:${left}(应为 0)`);
}

async function main() {
  if (!/\/betting_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) throw new Error('本夹具只许连 betting_test');
  const mode = process.argv[2];
  if (mode === '--clean') { await clean(); return; }
  if (mode !== 'seed') throw new Error('用法:seed | --clean');
  await seed();
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
