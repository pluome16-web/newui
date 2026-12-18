// T08 取证夹具:在共享测试库里放一个「别人的」租户当哨兵,验 `scripts/e2e-lottery.ts` 不再碰别人的行。
//
//   · plant            —— 建哨兵租户 + 一条事件 + 一行**待投递**的投递行(promo-executor,0 次尝试)。
//                         投递行的 createdAt 钉在 1999 年:全库批投递按 createdAt 取最老的 200 行,
//                         不圈租户的话它一定排在最前面、一定被拿去投 —— 所以「它原封不动」才说明圈住了。
//                         事件的 occurredAt 也钉在 1999 年,不落进任何脚本的补漏窗口。
//   · foreign <ISO时刻> —— 在哨兵租户里再造一条事件,occurredAt = 给定时刻(证伪用:往补漏窗口里放「别人的事件」)。
//   · check            —— 核:哨兵投递行仍是 pending / 0 次尝试;哨兵租户里除它之外**没有任何**投递行
//                         (有 = 别的脚本的补漏给哨兵的事件补了投递行,写进了别人的租户)。不满足退 1 并点名。
//   · clean            —— 删掉哨兵租户的投递行、事件与租户本身,并回查删后为 0。
//
// 用法(在仓库根目录;只许连 betting_test / betting_test_<任务号>):
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t08/t08-sentinel.ts plant
import { prisma } from '../../../../../src/lib/prisma';

const url = process.env.DATABASE_URL ?? '';
if (!url.includes('betting_test')) { console.error('拒绝运行:只许连 betting_test'); process.exit(1); }

const SLUG_PREFIX = 't08-sentinel-';
const OLD = new Date('1999-06-01T00:00:00.000Z');

async function sentinel() {
  const t = await prisma.tenant.findFirst({ where: { slug: { startsWith: SLUG_PREFIX } }, orderBy: { createdAt: 'desc' } });
  if (!t) throw new Error('没有哨兵租户 —— 先跑 plant');
  return t;
}

const payload = (tag: string) => ({
  game: 'dice', kind: 'inhouse', currency: 'USD', betCents: '100', payoutCents: '0', win: false, multiplier: 0,
  result: { roll: 7 }, roundId: `t08-sentinel-${tag}-${Date.now()}`,
});

async function main() {
  const [mode, arg] = process.argv.slice(2);
  if (mode === 'plant') {
    const t = await prisma.tenant.create({ data: { slug: `${SLUG_PREFIX}${Date.now()}`, name: 'T08 哨兵(别人的租户)' } });
    const ev = await prisma.analyticsEvent.create({ data: { tenantId: t.id, type: 'bet.settled', payload: payload('plant'), occurredAt: OLD } });
    const row = await prisma.eventDispatch.create({ data: { tenantId: t.id, eventId: ev.id, subscriber: 'promo-executor', status: 'pending', attempts: 0, createdAt: OLD } });
    console.log(`哨兵已放:租户 ${t.id}(${t.slug})· 投递行 ${row.id} pending / 0 次尝试 / createdAt ${OLD.toISOString()}`);
    return 0;
  }
  if (mode === 'foreign') {
    const at = new Date(arg ?? '');
    if (Number.isNaN(at.getTime())) throw new Error('foreign 要给一个 ISO 时刻');
    const t = await sentinel();
    const ev = await prisma.analyticsEvent.create({ data: { tenantId: t.id, type: 'bet.settled', payload: payload('foreign'), occurredAt: at } });
    console.log(`已在哨兵租户 ${t.id} 造一条事件 ${ev.id},occurredAt ${at.toISOString()}(无投递行,补漏会认为它漏投)`);
    return 0;
  }
  if (mode === 'check') {
    const t = await sentinel();
    const rows = await prisma.eventDispatch.findMany({ where: { tenantId: t.id }, select: { id: true, eventId: true, subscriber: true, status: true, attempts: true, lastError: true, createdAt: true } });
    const planted = rows.filter((r) => r.createdAt.getTime() === OLD.getTime());
    const others = rows.filter((r) => r.createdAt.getTime() !== OLD.getTime());
    console.log(`哨兵租户 ${t.id} 的投递行:${JSON.stringify(rows)}`);
    const bad: string[] = [];
    if (planted.length !== 1) bad.push(`哨兵投递行应恰有 1 行,实 ${planted.length}`);
    else if (planted[0].status !== 'pending' || planted[0].attempts !== 0) {
      bad.push(`哨兵投递行被动过:状态「${planted[0].status}」/ 尝试 ${planted[0].attempts} 次(lastError:${planted[0].lastError ?? '无'})—— 有人不圈租户跑了批投递,把别人的行拿去投了`);
    }
    if (others.length) bad.push(`哨兵租户里多出 ${others.length} 行投递行(${others.map((r) => r.subscriber).join(', ')})—— 有人的补漏给别人的事件补了投递行`);
    if (bad.length) { console.error('哨兵核验失败:\n  · ' + bad.join('\n  · ')); return 1; }
    console.log('哨兵核验通过:投递行仍是 pending / 0 次尝试,租户里没有多出任何投递行');
    return 0;
  }
  if (mode === 'clean') {
    const ts = await prisma.tenant.findMany({ where: { slug: { startsWith: SLUG_PREFIX } }, select: { id: true } });
    const ids = ts.map((t) => t.id);
    await prisma.eventDispatch.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
    const left = {
      tenants: await prisma.tenant.count({ where: { slug: { startsWith: SLUG_PREFIX } } }),
      dispatch: await prisma.eventDispatch.count({ where: { tenantId: { in: ids } } }),
      events: await prisma.analyticsEvent.count({ where: { tenantId: { in: ids } } }),
    };
    console.log(`已删 ${ids.length} 个哨兵租户;删后回查 ${JSON.stringify(left)}`);
    return left.tenants + left.dispatch + left.events === 0 ? 0 : 1;
  }
  throw new Error('用法:plant | foreign <ISO时刻> | check | clean');
}

main().then(async (code) => { await prisma.$disconnect(); process.exit(code); })
  .catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
