// TW3 实机收尾:清掉锁号实验在 betting_test 里留下的「后台登录限流窗口」行,并回查。
// 只动 key 以 `admin-login:` 开头、且窗口起点不早于传入时刻的行(本次实验从 13:00 起,窗口是 5 分钟一格)。
// 用法(经 run-with-test-env.mjs):tsx ratewindow.ts <ISO 时刻>
import { PrismaClient } from '@prisma/client';

const url = process.env.DATABASE_URL ?? '';
if (!/\/betting_test(\?|$)/.test(url)) { console.error('拒绝运行:DATABASE_URL 不是 betting_test'); process.exit(2); }
const since = new Date(process.argv[2] ?? '');
if (Number.isNaN(since.getTime())) { console.error('缺少合法的起始时刻'); process.exit(2); }
const prisma = new PrismaClient();
async function main(): Promise<void> {
  const where = { key: { startsWith: 'admin-login:' }, windowStart: { gte: since } };
  const before = await prisma.rateWindow.findMany({ where, select: { key: true, windowStart: true, count: true } });
  console.log('待清:', JSON.stringify(before.map((r) => ({ key: r.key, windowStart: r.windowStart.toISOString(), count: r.count }))));
  const del = await prisma.rateWindow.deleteMany({ where });
  const left = await prisma.rateWindow.count({ where });
  console.log(`已删 ${del.count} 行;回查残留 ${left}`);
  await prisma.$disconnect();
  process.exit(left === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
