// T08 实机夹具:在 betting_test **自建一个租户**(不碰共享的 test1),租户时区 UTC+8,
// 六合彩配成「跨春节」的现场,再铸一个租户超管 + 程序化会话(不涉及密码)。
//
// 现场设计(三年五行各不相同,页面上一眼能分辨读的是哪一套):
//   配置顶层   生肖年 SNAKE(= 模板的基准年)· 五行 01~05
//   年映射     2025-01-29 SNAKE 五行 11~15 · 2026-02-17 HORSE 五行 21~25 · 2027-02-06 GOAT 五行 31~35
//   今天(2026-09)当前生效 = HORSE → 默认模板编辑器应显示马年号码 + 21~25
//   草稿期 T08-GOAT 开奖日 2027-02-10 → 本期赔率编辑器应显示羊年号码 + 31~35
//
// 用法:DATABASE_URL=…betting_test npx tsx session.ts        (输出 token)
//       DATABASE_URL=…betting_test npx tsx session.ts --clean (整个租户连同期次 / 会话 / 审计删掉)
import crypto from 'node:crypto';
// 仓库内相对路径:本文件在 tsconfig 的 `**/*.ts` 扫描面里,绝对路径换个检出位置 tsc 就红
import { prisma } from '../../../../../../src/lib/prisma';
import { defaultLotteryConfig, yearBoundaryStartAt } from '../../../../../../src/lib/lotteryConfig';
import { WUXING_KEYS } from '../../../../../../src/lib/lotteryRules';

const SLUG = 't08-verify-2026-09-13';
const EMAIL = 't08-verify-2026-09-13@e2e.local';

const wx = (base: number) => Object.fromEntries(WUXING_KEYS.map((k, i) => [k, [base + i]]));

async function main() {
  if (!/betting_test/.test(process.env.DATABASE_URL || '')) throw new Error('只许连 betting_test');
  // 只读:夹具租户里期号以 <prefix> 开头的期次,库里存的 closeAt / openAt / drawDate 原值。
  if (process.argv.includes('--show')) {
    const prefix = process.argv[process.argv.indexOf('--show') + 1] ?? 'T08-';
    const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: SLUG } });
    const rows = await prisma.lotteryDraw.findMany({ where: { tenantId: t.id, issue: { startsWith: prefix } }, orderBy: { issue: 'asc' }, select: { issue: true, closeAt: true, openAt: true, drawDate: true } });
    console.log(JSON.stringify({ rows }));
    return;
  }
  // 实机中途把某一轮造的期次删掉,好让修前 / 修后量表格时是同一份数据(只动夹具租户)。
  if (process.argv.includes('--drop')) {
    const prefix = process.argv[process.argv.indexOf('--drop') + 1];
    if (!prefix || !prefix.startsWith('T08-')) throw new Error('--drop 只收 T08- 开头的期号前缀');
    const t = await prisma.tenant.findUniqueOrThrow({ where: { slug: SLUG } });
    const gone = await prisma.lotteryDraw.findMany({ where: { tenantId: t.id, issue: { startsWith: prefix } }, select: { issue: true, closeAt: true, openAt: true, drawDate: true } });
    const r = await prisma.lotteryDraw.deleteMany({ where: { tenantId: t.id, issue: { startsWith: prefix } } });
    console.log(JSON.stringify({ deleted: r.count, rows: gone }));
    return;
  }
  if (process.argv.includes('--clean')) {
    const t = await prisma.tenant.findUnique({ where: { slug: SLUG } });
    if (!t) { console.log('没有夹具租户,无事可做'); return; }
    const draws = await prisma.lotteryDraw.deleteMany({ where: { tenantId: t.id } });
    await prisma.lotteryConfig.deleteMany({ where: { tenantId: t.id } });
    const ops = await prisma.operator.deleteMany({ where: { tenantId: t.id } });
    const audits = await prisma.auditLog.deleteMany({ where: { tenantId: t.id } });
    await prisma.tenant.delete({ where: { id: t.id } });
    console.log(`已删:期次 ${draws.count} · 算子 ${ops.count}(会话级联)· 审计 ${audits.count} · 租户 1`);
    return;
  }
  const tenant = await prisma.tenant.upsert({
    where: { slug: SLUG }, update: { config: { timezone: 480 } },
    create: { slug: SLUG, name: 'T08 验收租户', config: { timezone: 480 } },
  });
  const lc = defaultLotteryConfig('SNAKE', wx(1));
  const yearMappings = [
    { startAt: yearBoundaryStartAt('2025-01-29'), zodiacYear: 'SNAKE', wuxing: wx(11) },
    { startAt: yearBoundaryStartAt('2026-02-17'), zodiacYear: 'HORSE', wuxing: wx(21) },
    { startAt: yearBoundaryStartAt('2027-02-06'), zodiacYear: 'GOAT', wuxing: wx(31) },
  ];
  await prisma.lotteryConfig.upsert({
    where: { tenantId_lotteryCode: { tenantId: tenant.id, lotteryCode: 'hk6' } },
    update: { enabled: true, zodiacYear: 'SNAKE', wuxing: wx(1), yearMappings },
    create: {
      tenantId: tenant.id, lotteryCode: 'hk6', enabled: true, plays: lc.plays as object,
      zodiacYear: 'SNAKE', wuxing: wx(1), yearMappings, reviewersRequired: 1, maxSelections: 10,
    },
  });
  await prisma.lotteryDraw.upsert({
    where: { tenantId_lotteryCode_issue_issueSlot: { tenantId: tenant.id, lotteryCode: 'hk6', issue: 'T08-GOAT', issueSlot: 0 } },
    update: {},
    create: {
      tenantId: tenant.id, issue: 'T08-GOAT', status: 'DRAFT', drawDate: '2027-02-10',
      closeAt: new Date('2027-02-10T12:00:00Z'), mappings: { zodiacYear: 'GOAT', wuxing: wx(31) }, plays: lc.plays as object,
    },
  });
  const op = await prisma.operator.upsert({
    where: { email: EMAIL }, update: {},
    create: { email: EMAIL, tenantId: tenant.id, isSuper: true, passwordHash: 'x-not-a-login', name: 'T08 验收' },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({
    data: { operatorId: op.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 6 * 3_600_000) },
  });
  console.log(JSON.stringify({ tenantId: tenant.id, operatorId: op.id, token }));
}
main().finally(() => prisma.$disconnect());
