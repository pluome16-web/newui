// T06b「先证明测量工具是对的」(任务单 §4 第一条)。
//
// 在**自建租户**里结一期:3 个中奖玩家(其中 1 个派彩过大奖阈值)+ 1 个输家,然后用**与
// `scripts/e2e-lottery.ts` T06b 块同一套查询**数三样东西:中奖信 · 大奖标记 · 锚。
//   · 改前(旧代码,accruePostSettlement 直调)预期:3 封信 · 1 条标记 · 0 个锚;
//   · 改后(订阅者 lottery-post-settle,即时投递)预期:3 封信 · 1 条标记 · 4 个锚(3 WIN_NOTICE + 1 BIG_WIN)。
// 同时把每封信的标题 / 正文、每条标记的 detail / 严重度原样打出来,改前改后两份输出逐字比对(D-284 ①)。
//
// 人群由本脚本自建租户圈定(别的 E2E 在同一玩家身上留下的旧信不会进来);跑完由 runE2E 删掉租户。
// 直调 settleDraw,不走全局 runLotteryTick —— 全局 tick 会顺手结掉共享库上别人停在「结算中」的期次。
//
// 用法(在仓库根目录,只许连 betting_test —— e2eCleanup 顶层有库名闸):
//   DATABASE_URL=…betting_test npx tsx docs/campaigns/2026-09-17-六合彩结算吞吐/verify/t06b/t06b-measure.ts
import { prisma } from '../../../../../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../../../../../src/lib/ledger';
import { lotteryDayOf, demoYearMappings } from '../../../../../src/lib/lotteryConfig';
import { saveLotteryConfig, createDraw, publishDraw, placeBets, enterDraw, reviewDraw, settleDraw } from '../../../../../src/lib/lottery';
import { runE2E, trackTenant } from '../../../../../scripts/e2eCleanup';

const CENTS = (d: number) => BigInt(Math.round(d * 100));

async function main() {
  const t = await prisma.tenant.create({
    data: { slug: `t06b-measure-${Date.now()}`, name: 'T06b 测量', config: { risk: { bigWin: { enabled: true, thresholdUsd: 100 } } } },
  });
  trackTenant(t.id);
  await saveLotteryConfig(t.id, { enabled: true, yearMappings: demoYearMappings() });
  const mk = (n: string) => prisma.user.create({ data: { tenantId: t.id, username: n, passwordHash: 'x'.repeat(60) } });
  const users = { big: await mk('m-big'), w1: await mk('m-w1'), w2: await mk('m-w2'), lose: await mk('m-lose') };
  for (const u of Object.values(users)) {
    await prisma.$transaction(async (tx) => {
      const acc = await getOrCreateAccount(tx, { tenantId: t.id, type: 'USER', currency: 'USD', userId: u.id });
      const ext = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, { repeatable: 't06b 测量夹具:自建租户、跑完即删', tenantId: t.id, type: 'DEPOSIT', reference: `seed:${u.id}`, postings: [{ account: ext, amount: -CENTS(1000) }, { account: acc, amount: CENTS(1000) }] });
    });
  }
  const closeAt = new Date(Date.now() + 60_000);
  const d = await createDraw(t.id, { issue: 'M-001', drawDate: lotteryDayOf(closeAt), closeAt });
  await publishDraw(t.id, d.id, 'admin-A');
  await placeBets({ tenantId: t.id, userId: users.big.id, drawId: d.id, play: 'tema', entries: [{ option: '07', amountCents: CENTS(10) }] });
  await placeBets({ tenantId: t.id, userId: users.w1.id, drawId: d.id, play: 'liangmian', entries: [{ option: 'SMALL', amountCents: CENTS(10) }] });
  await placeBets({ tenantId: t.id, userId: users.w2.id, drawId: d.id, play: 'liangmian', entries: [{ option: 'ODD', amountCents: CENTS(10) }] });
  await placeBets({ tenantId: t.id, userId: users.lose.id, drawId: d.id, play: 'tema', entries: [{ option: '08', amountCents: CENTS(10) }] });
  await prisma.lotteryDraw.update({ where: { id: d.id }, data: { closeAt: new Date(Date.now() - 1000), status: 'CLOSED' } });
  await enterDraw(t.id, 'admin-A', d.id, { normals: [1, 2, 3, 4, 5, 6], special: 7 });
  await reviewDraw(t.id, 'admin-B', d.id);
  await settleDraw(t.id, d.id);

  // ── 计数:与 scripts/e2e-lottery.ts T06b 块的 `effectsOf` 同一套查询 ──
  const notices = await prisma.notification.findMany({
    where: { tenantId: t.id, audience: 'USER', senderLabel: '六合彩开奖' },
    select: { targetUserId: true, senderType: true, senderLabel: true, title: true, body: true }, orderBy: { title: 'asc' },
  });
  const flags = await prisma.riskFlag.findMany({ where: { tenantId: t.id, type: 'big_win' }, select: { userId: true, severity: true, detail: true } });
  const anchors = await prisma.lotteryDrawEffect.count({ where: { tenantId: t.id, drawId: d.id } });
  const name = new Map(Object.entries(users).map(([k, u]) => [u.id, k]));
  console.log(`计数:中奖信 ${notices.length} · 大奖标记 ${flags.length} · 锚 ${anchors}`);
  for (const n of notices) console.log(`  信 → ${name.get(n.targetUserId ?? '')} | ${n.senderType} | ${n.senderLabel} | ${n.title} | ${n.body}`);
  for (const f of flags) console.log(`  标记 → ${name.get(f.userId)} | ${f.severity} | ${JSON.stringify(f.detail)}`);
  const want = { notices: 3, flags: 1 };
  if (notices.length !== want.notices || flags.length !== want.flags) {
    throw new Error(`测量工具对不上:应 ${want.notices} 封信 / ${want.flags} 条标记,实 ${notices.length} / ${flags.length}`);
  }
}

runE2E(main, 'T06b 测量');
