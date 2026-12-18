// T10 隔离用例(连库,中心托管形态):租户 A 造三类滞留期次,租户 B 什么都不造 ——
//   · A 的那一行:待录号 / 待审核 / 结算中滞留各数到 1;
//   · B 的服务状况响应:定时任务只有「六合彩封盘与开奖」一行、那一行不含四档的任何一档、
//     整份响应里搜不到 A 的租户 id、期次 id、期号;
//   · 前置断言(夹具有区分度):全库确实存在不属于 B 的滞留期次(至少 A 的那几期)—— 否则「B 是 0」证明不了隔离。
// 造的两个租户自建自删(`purgeTenants`),不碰任何全局表;`runLotteryTick` 一次都不跑(它是全库的)。
//
// 用法(仓库根目录):T10_MODE=central node docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t10/t10-run.mjs \
//   node_modules/.bin/tsx docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t10/t10-isolation.ts
import assert from 'node:assert/strict';
import { prisma } from '../../../../../src/lib/prisma';
import { tenantServiceHealth, tenantLotteryCronRow } from '../../../../../src/lib/serviceHealth';
import { STALE_CLOSED_MS, STALE_ENTERED_MS, STALE_SETTLING_MS } from '../../../../../src/lib/lotteryTickSpec';
import { purgeTenants } from '../../../../../scripts/e2eCleanup';

const SLUG_A = 't10-iso-a';
const SLUG_B = 't10-iso-b';
const MIN = 60_000;

async function mkTenant(slug: string, name: string) {
  const old = await prisma.tenant.findUnique({ where: { slug } });
  if (old) await purgeTenants([old.id]);
  return prisma.tenant.create({ data: { slug, name } });
}

async function main() {
  if (!/\/betting_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) throw new Error('本夹具只许连 betting_test');
  if (process.env.DEPLOYMENT_MODE === 'instance') throw new Error('隔离用例验的是中心托管形态,别设 DEPLOYMENT_MODE=instance');
  const a = await mkTenant(SLUG_A, 'T10 隔离 A');
  const b = await mkTenant(SLUG_B, 'T10 隔离 B');
  try {
    const now = Date.now();
    const closed = await prisma.lotteryDraw.create({
      data: { tenantId: a.id, issue: 'T10A-CLOSED-001', status: 'CLOSED', closeAt: new Date(now - STALE_CLOSED_MS - 10 * MIN) },
    });
    const entered = await prisma.lotteryDraw.create({
      data: { tenantId: a.id, issue: 'T10A-ENTERED-002', status: 'ENTERED', closeAt: new Date(now - 4 * 60 * MIN),
        enteredAt: new Date(now - STALE_ENTERED_MS - 10 * MIN), drawNumbers: [1, 2, 3, 4, 5, 6], specialNumber: 7, enteredBy: 't10-admin' },
    });
    const settling = await prisma.lotteryDraw.create({
      data: { tenantId: a.id, issue: 'T10A-SETTLING-003', status: 'SETTLING', closeAt: new Date(now - 30 * MIN) },
    });
    // @updatedAt 在 create 时写成「此刻」;拨回 11 分钟前 = 进结算中之后 11 分钟没有进展(一注都没有)
    await prisma.lotteryDraw.updateMany({ where: { tenantId: a.id, id: settling.id }, data: { updatedAt: new Date(now - STALE_SETTLING_MS - MIN) } });
    const aMarks = [a.id, closed.id, entered.id, settling.id, 'T10A-'];

    // 前置:全库里不属于 B 的滞留期次确实存在(裸查全表只在这份夹具里,为的是证明「B = 0」有区分度)
    const othersClosed = await prisma.lotteryDraw.count({ where: { tenantId: { not: b.id }, status: 'CLOSED', closeAt: { lte: new Date(now - STALE_CLOSED_MS) } } });
    assert.ok(othersClosed >= 1, `前置失败:库里没有别的租户的待录号期次(${othersClosed})—— 「B 是 0」证明不了隔离`);
    console.log(`前置:库里不属于 B 的待录号期次 ${othersClosed} 期(含 A 刚造的 1 期)`);

    const rowA = await tenantLotteryCronRow(a);
    console.log('A 那一行:', JSON.stringify({ status: rowA.status, statusLabel: rowA.statusLabel, detail: rowA.detail }));
    assert.match(rowA.statusLabel ?? '', /待录号/, 'A 那一行没数到待录号');
    assert.match(rowA.statusLabel ?? '', /待审核/, 'A 那一行没数到待审核');
    assert.match(rowA.statusLabel ?? '', /卡住|积压/, 'A 那一行没数到结算中滞留');
    // A 自己只造了每类 1 期:数出来不是 1,就是把别的租户的期次数进来了(隔离破了)
    const leak = (what: string) => `A 那一行的「${what}」不是 1 期 —— 数进了别的租户的期次,租户隔离破了:${rowA.detail}`;
    assert.match(rowA.detail, /(^|;)1 期封盘超过 2 小时/, leak('待录号'));
    assert.match(rowA.detail, /(^|;)1 期录号超过 2 小时/, leak('待审核'));
    assert.match(rowA.detail, /(^|;)1 期结算(推不动|在排队)/, leak('结算中滞留'));

    const viewB = await tenantServiceHealth(b);
    assert.equal(viewB.selfHosted, false, '前置:应是中心托管形态');
    assert.equal(viewB.cron.length, 1, `中心托管的租户应只看到一行定时任务,实 ${viewB.cron.length} 行 —— 全平台的任务表漏给了租户`);
    const rowB = viewB.cron[0];
    console.log('B 那一行:', JSON.stringify({ name: rowB.name, status: rowB.status, statusLabel: rowB.statusLabel, detail: rowB.detail }));
    assert.equal(rowB.name, '六合彩封盘与开奖');
    assert.doesNotMatch(`${rowB.statusLabel ?? ''}|${rowB.detail}`, /待录号|待审核|卡住|积压|取不到|封盘超过|录号超过|结算推不动|结算在排队/,
      `B 那一行出现了期次滞留(B 一期都没有)—— 数进了别的租户的期次:${rowB.detail}`);
    const whole = JSON.stringify(viewB);
    for (const m of aMarks) assert.ok(!whole.includes(m), `B 的服务状况响应里搜到了 A 的东西「${m}」`);
    assert.doesNotMatch(whole, /首例/, 'B 的响应里出现了首例错误文本');
    console.log(`B 的响应 ${whole.length} 字符,搜 A 的 ${aMarks.length} 个标记:0 命中`);
    console.log('隔离用例:通过');
  } finally {
    await purgeTenants([a.id, b.id]);
    const left = await prisma.tenant.count({ where: { slug: { in: [SLUG_A, SLUG_B] } } })
      + await prisma.lotteryDraw.count({ where: { tenantId: { in: [a.id, b.id] } } });
    console.log(`清理:残留 ${left}(应为 0)`);
  }
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
