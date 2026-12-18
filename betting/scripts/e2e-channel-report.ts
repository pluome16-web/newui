// 渠道效果报表端到端(服务层)。betting_test 专用。
//   DATABASE_URL=...betting_test npx tsx scripts/e2e-channel-report.ts
//
// 这张表不碰钱,唯一的风险是**数错** —— 而错出来的数字看起来都很合理,
// 然后变成「砍掉推广预算」这类真实决策。所以下面每条断言都对应一个具体的错决策。
//
// 权限 / tenantOnly / range 夹取由 `test/channelReport.test.ts` 的源码守卫钉住,不在这里重复。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { acquisitionChannels, playerValue } from '../src/lib/tenantReports';
import { NO_CHANNEL_NAME } from '../src/lib/acquisitionSpec';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const CENTS = (d: number) => BigInt(Math.round(d * 100));
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

/** 造一个玩家,可指定注册时间与来源字段。 */
async function mkUser(tenantId: string, name: string, opts: {
  createdAt: Date; acqSource?: string | null; acqReferrerHost?: string | null;
  acqCampaign?: string | null; acqAt?: Date | null;
}) {
  return prisma.user.create({
    data: {
      tenantId, username: name, displayName: name, passwordHash: 'x', role: 'PLAYER',
      createdAt: opts.createdAt,
      acqSource: opts.acqSource ?? null, acqReferrerHost: opts.acqReferrerHost ?? null,
      acqCampaign: opts.acqCampaign ?? null, acqAt: opts.acqAt ?? null,
    },
  });
}

/** 真实走账本入一笔充值 —— 不能直接塞 Posting,GGR 口径要从真分录里算出来才算数。 */
async function deposit(tenantId: string, userId: string, dollars: number) {
  await prisma.$transaction(async (tx) => {
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    const u = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    await postJournal(tx, {
      repeatable: 'e2e-channel-report 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `e2e-ch:${userId}:${Math.random()}`,
      postings: [{ account: ext, amount: -CENTS(dollars) }, { account: u, amount: CENTS(dollars) }],
    });
  });
}

const rowOf = (r: Awaited<ReturnType<typeof acquisitionChannels>>, key: string) =>
  r.rows.find((x) => x.key === key);

async function main() {

  // 独立租户 —— 与别的用例互不干扰,也顺带成为跨租户隔离的对照组
  const slug = `e2e-ch-${Date.now()}`;
  const t = await prisma.tenant.create({ data: { slug, name: 'E2E 渠道报表', status: 'ACTIVE' } });
  const other = await prisma.tenant.create({ data: { slug: `${slug}-b`, name: 'E2E 渠道报表 B', status: 'ACTIVE' } });
  const cleanup = async () => {
    for (const id of [t.id, other.id]) {
      await prisma.acquisitionTouch.deleteMany({ where: { tenantId: id } });
      await prisma.posting.deleteMany({ where: { account: { tenantId: id } } });
      await prisma.journalEntry.deleteMany({ where: { tenantId: id } });
      await prisma.account.deleteMany({ where: { tenantId: id } });
      await prisma.user.deleteMany({ where: { tenantId: id } });
      await prisma.tenant.delete({ where: { id } }).catch(() => {});
    }
  };

  try {
    // 采集起始时刻 = 库里最早的一条 acqAt。造一个 30 天前的,于是「40 天前注册」= 未采集
    const liveAt = daysAgo(30);

    console.log('① 三类来源各归各行,且「直接访问」与「未采集」不混');
    const uTg = await mkUser(t.id, `${slug}_tg`, { createdAt: daysAgo(20), acqSource: 'tg', acqCampaign: 'aug', acqAt: liveAt });
    await mkUser(t.id, `${slug}_direct`, { createdAt: daysAgo(20) });                 // 采集后注册、无来源 → 直接访问
    await mkUser(t.id, `${slug}_old`, { createdAt: daysAgo(40) });                    // 采集前注册 → 未采集
    {
      const r = await acquisitionChannels(t.id, 90);
      assert.equal(rowOf(r, 'tg')?.registrations, 1);
      assert.equal(r.direct.registrations, 1, '采集后无来源的人应算「直接访问」');
      assert.equal(r.unknown.registrations, 1, '采集前注册的人应算「未采集」');
      ok('具名 / 直接访问 / 未采集 三行分开');
    }

    console.log('② **有来源但没有渠道名的人不许消失**(审查发现①)');
    await mkUser(t.id, `${slug}_ref`, { createdAt: daysAgo(19), acqSource: null, acqReferrerHost: 't.me', acqAt: daysAgo(19) });
    await mkUser(t.id, `${slug}_medonly`, { createdAt: daysAgo(19), acqSource: null, acqReferrerHost: null, acqAt: daysAgo(19) });
    {
      const r = await acquisitionChannels(t.id, 90);
      assert.equal(rowOf(r, 't.me')?.registrations, 1, '从外站点进来的人掉进了 null 桶 —— 这一整类会从报表上消失');
      assert.equal(rowOf(r, NO_CHANNEL_NAME)?.registrations, 1, '只带 utm_medium/campaign 的人没有落点');
      ok('外站来源按域名成行;无渠道名的单独成行');
    }

    console.log('③ 推广员来的人归「推广员导流」一行');
    await mkUser(t.id, `${slug}_promo`, { createdAt: daysAgo(18), acqSource: 'referral', acqCampaign: 'CODE1', acqAt: daysAgo(18) });
    {
      const r = await acquisitionChannels(t.id, 90);
      assert.equal(rowOf(r, 'referral')?.registrations, 1);
      ok('推广员渠道独立成行');
    }

    console.log('④ **各行注册人数之和 = 窗口内总注册人数**(一次性钉住所有分类遗漏)');
    {
      const r = await acquisitionChannels(t.id, 90);
      const sum = r.rows.reduce((s, x) => s + x.registrations, 0) + r.direct.registrations + r.unknown.registrations;
      const total = await prisma.user.count({ where: { tenantId: t.id, createdAt: { gte: daysAgo(89) } } });
      assert.equal(sum, total, `分类漏了人:各行合计 ${sum} ≠ 窗口内注册 ${total}`);
      assert.equal(r.totals.registrations, total, 'totals 与逐行合计不一致');
      ok(`各行合计 = 总注册 = ${total}`);
    }

    console.log('⑤ **只有访问、零注册的渠道仍在表里**(审查发现②)');
    await prisma.acquisitionTouch.createMany({
      data: Array.from({ length: 5 }, () => ({ tenantId: t.id, visitorId: `v${Math.random()}`, utmSource: 'deadchannel', landingPath: '/' })),
    });
    {
      const r = await acquisitionChannels(t.id, 90);
      const dead = rowOf(r, 'deadchannel');
      assert.ok(dead, '花了钱、一个人没转化的渠道不在表里 —— 而那正是最该被看见的一行');
      assert.equal(dead.visits, 5);
      assert.equal(dead.registrations, 0);
      ok('零转化渠道显示出来,访问 5 / 注册 0');
    }

    console.log('⑥ 金额是**至今累计**,不是窗口内');
    await deposit(t.id, uTg.id, 100);
    {
      const r = await acquisitionChannels(t.id, 90);
      assert.equal(rowOf(r, 'tg')?.depositCents, CENTS(100));
      // 再充一笔 —— 充值发生在"现在",而这个人是 20 天前注册的:口径 A 下仍要算进他这一行
      await deposit(t.id, uTg.id, 50);
      const r2 = await acquisitionChannels(t.id, 90);
      assert.equal(rowOf(r2, 'tg')?.depositCents, CENTS(150), '累计充值没有跟着涨 —— 口径变成按交易时间了');
      ok('窗口外发生的充值仍计入该批人的累计');
    }

    console.log('⑦ **单个玩家的 GGR 与「玩家价值」页逐分相等**(两页同源;总计本就不该相等)');
    {
      const pv = await playerValue(t.id);
      const mine = pv.topValue.find((x) => x.userId === uTg.id);
      assert.ok(mine, '玩家价值页里找不到这个人');
      const r = await acquisitionChannels(t.id, 90);
      // 该渠道只有这一个人,所以行合计 = 他个人的数
      assert.equal(rowOf(r, 'tg')?.netDepositCents, mine.netDepositCents, '净存款两页对不上');
      assert.equal(rowOf(r, 'tg')?.ggrCents, mine.ggrContribCents, 'GGR 两页对不上 —— 账本口径分叉了');
      ok('同一玩家的净存款与 GGR 在两页逐分相等');
    }

    console.log('⑧ 二级活动明细合计 = 父行');
    {
      await mkUser(t.id, `${slug}_tg2`, { createdAt: daysAgo(17), acqSource: 'tg', acqCampaign: 'sep', acqAt: daysAgo(17) });
      const r = await acquisitionChannels(t.id, 90);
      const row = rowOf(r, 'tg')!;
      assert.equal(row.campaigns.reduce((s, c) => s + c.registrations, 0), row.registrations, '二级明细合计对不上父行');
      assert.ok(row.campaigns.some((c) => c.key === 'aug') && row.campaigns.some((c) => c.key === 'sep'));
      ok('两个活动的明细合计 = 渠道行');
    }

    console.log('⑨ 成熟期:注册不足 7 天的人不进比率类指标,但金额仍全额计入');
    {
      const fresh = await mkUser(t.id, `${slug}_fresh`, { createdAt: daysAgo(2), acqSource: 'freshch', acqAt: daysAgo(2) });
      await deposit(t.id, fresh.id, 80);
      const r = await acquisitionChannels(t.id, 90);
      const row = rowOf(r, 'freshch')!;
      assert.equal(row.registrations, 1);
      assert.equal(row.immature, 1, '注册 2 天的人被当成成熟样本了 —— 他还没来得及充值,算进首充率是在惩罚新渠道');
      assert.equal(row.firstDepositors, 0, '未成熟的人不该进首充人数');
      assert.equal(row.depositCents, CENTS(80), '金额必须全额计入 —— 钱不能不见');
      assert.equal(row.matureNetDepositCents, 0n, '人均口径里不该含未成熟的人');
      ok('未成熟的人:金额算、比率不算');
    }

    console.log('⑩ 采集起始时刻取自库里最早的 acqAt,**不是写死常量**(审查发现⑦)');
    {
      const before = await acquisitionChannels(t.id, 90);
      assert.equal(before.unknown.registrations, 1, '基线:一个 40 天前注册的人算未采集');
      // 把某个人的 acqAt 提前到 50 天前 → 起始时刻前移 → 那个 40 天前注册的人变成「直接访问」
      await prisma.user.update({ where: { id: uTg.id }, data: { acqAt: daysAgo(50) } });
      const after = await acquisitionChannels(t.id, 90);
      assert.equal(after.unknown.registrations, 0, '起始时刻前移后,原本的「未采集」应变成「直接访问」');
      assert.equal(after.direct.registrations, before.direct.registrations + 1);
      await prisma.user.update({ where: { id: uTg.id }, data: { acqAt: liveAt } });
      ok('分界随库里最早的采集时间移动');
    }

    console.log('⑪ **疑似采集已停**:新注册几乎都没来源时报警(审查发现⑩)');
    {
      // **用短窗口** —— 真实场景里运营就是在「最近 7 天」上发现异常的。
      // 90 天窗口会把历史上带来源的玩家也算进分母,把比率稀释掉,这条就永远不响。
      assert.equal((await acquisitionChannels(t.id, 7)).suspectCaptureStopped, false, '基线不该报警');

      // **按真实失效形态造**:采集停掉时,老玩家的 acqAt 还在库里(起始时刻仍算得出来),
      // 只有**新注册**的人没有来源。一股脑清光所有人 = 「从未采集过」,那是另一回事。
      for (let i = 0; i < 12; i++) {
        await mkUser(t.id, `${slug}_blind${i}`, { createdAt: daysAgo(1) });
      }
      assert.equal((await acquisitionChannels(t.id, 7)).suspectCaptureStopped, true,
        '采集停了却不报警 —— 报表会说「推广一个人都没带来」而看起来完全正常');
      ok('新注册大面积无来源 → 判据翻真');

      // **反向:历史存量再多也不许推高判据** —— 这条钉住我曾经改错又撤回的那个版本
      // (「数所有没来源的人」会把存量算进去,让一个工作正常的系统天天报警)。
      const withBlind = await acquisitionChannels(t.id, 90);
      for (let i = 0; i < 15; i++) {
        await mkUser(t.id, `${slug}_legacy${i}`, { createdAt: daysAgo(60) }); // 采集期之前 → 未采集
      }
      const withLegacy = await acquisitionChannels(t.id, 90);
      assert.equal(withLegacy.unknown.registrations, withBlind.unknown.registrations + 15, '存量没被算进未采集');
      assert.equal(withLegacy.suspectCaptureStopped, withBlind.suspectCaptureStopped,
        '加了 15 个存量玩家就改变了故障判据 —— 那会让正常系统天天报警,三天后没人再看它');
      ok('历史存量不参与故障判据');

      await prisma.user.deleteMany({ where: { tenantId: t.id, username: { startsWith: `${slug}_blind` } } });
      await prisma.user.deleteMany({ where: { tenantId: t.id, username: { startsWith: `${slug}_legacy` } } });
    }

    console.log('⑫ 跨租户隔离');
    {
      await mkUser(other.id, `${slug}_b`, { createdAt: daysAgo(5), acqSource: 'tenant_b_only', acqAt: daysAgo(5) });
      await prisma.acquisitionTouch.create({ data: { tenantId: other.id, visitorId: 'vb', utmSource: 'tenant_b_only', landingPath: '/' } });
      const r = await acquisitionChannels(t.id, 90);
      assert.equal(rowOf(r, 'tenant_b_only'), undefined, 'B 租户的渠道出现在了 A 的报表里');
      const rb = await acquisitionChannels(other.id, 90);
      assert.equal(rowOf(rb, 'tg'), undefined, 'A 租户的渠道出现在了 B 的报表里');
      ok('两个租户的渠道互不可见');
    }

    console.log('⑬ 超保留期的窗口:访问数标为不可信(宁可显示「—」也不给错数)');
    {
      assert.equal((await acquisitionChannels(t.id, 90)).visitsTrustworthy, true);
      assert.equal((await acquisitionChannels(t.id, 300)).visitsTrustworthy, false, '超 180 天时访问已被清理,转化率会虚高');
      ok('90 天可信 / 300 天不可信');
    }

    console.log('⑭ 全新租户(零数据)不抛,返回空结构');
    {
      const empty = await prisma.tenant.create({ data: { slug: `${slug}-c`, name: 'E2E 空', status: 'ACTIVE' } });
      const r = await acquisitionChannels(empty.id, 30);
      assert.deepEqual(r.rows, []);
      assert.equal(r.capturedSince, null, '从未采集过时起始时刻应为 null');
      assert.equal(r.totals.registrations, 0);
      assert.equal(r.suspectCaptureStopped, false, '零数据不该报警');
      await prisma.tenant.delete({ where: { id: empty.id } });
      ok('空租户返回空结构');
    }

    console.log(`\n✅ 渠道效果报表 E2E 全绿(${passed} 项)`);
  } finally {
    await cleanup();
  }
}

main().catch((e) => { console.error('❌', e); process.exit(1); }).finally(() => prisma.$disconnect());
