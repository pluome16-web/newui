// 规则预演 · 服务层 E2E(betting_test 专用)。
//
// 最重要的一条是**零副作用**:预演一次就烧掉一个幂等锚的话,真发放那次就永远发不出来。
// 所以断言不是"数字对不对"(那由第二条断言按手工回算核),而是**跑完之后全库行数一个没变**。
import { prisma } from '../src/lib/prisma';
import { dryRunRule, MAX_WINDOW_DAYS } from '../src/lib/promoDryRun';
import { simulationPrisma, SimulationWriteBlocked } from '../src/lib/simulationPrisma';
import { AnalyticsEvents } from '../src/lib/analyticsEvents';
import { cashbackSpec, depositPercentSpec, manualSpec } from './promoFixtures';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const MARK = 'e2e-dryrun';


async function main() {
  // 试算走的是**另一条连接**(`simulationPrisma`),开发阶段它按用户 2026-08-09 的决定
  // 直连生产库。本脚本自己造事件再断言命中数 —— 那条连接一旦不指向 betting_test,
  // 读到的就是另一个库的数据,断言会以一堆看不懂的数字失败,而根因在环境里。
  // 所以在这里先说清楚,而不是让它去猜(纪律:前置断言要让失败自己说出根因)。
  const simUrl = process.env.SIMULATION_DATABASE_URL;
  if (simUrl && !/betting_test/.test(simUrl)) {
    throw new Error('拒绝:SIMULATION_DATABASE_URL 没指向 betting_test —— 试算会去读另一个库,本脚本的命中断言就不成立了。跑这个脚本时把它清掉或指向 betting_test。');
  }
  // **自建租户**(2026-08-13 第二次改)。第一次只自建了用户、租户仍借种子那个 ——
  // 不够:`dryRunRule` 是**按租户 + 最近 N 天**扫事件的,于是回归里别的脚本
  //(实撞:「充值入账 E2E」)在同一租户留下的 `deposit.credited` 会被一起数进去,
  // 表现是 `scanned=4 / samples=3`,而本脚本自己只造了 3 笔。
  // 上一轮绿、这一轮红,取决于**上一轮的残留有没有落在这一轮的 24 小时窗口里** ——
  // 典型的时好时坏。租户也自建之后,窗口里只可能有自己的事件。
  const tenant = await prisma.tenant.create({
    data: { slug: `${MARK}-${Date.now()}`, name: 'DryRun' },
  });

  // ── 用**自建用户**,不再借种子里的 alice(2026-08-13 改)────────────────────
  // 原来直接用 alice,而她的 `riskBand` 是**会漂的共享状态**:同一次回归里更靠前的
  // 「物化风控档 E2E」会按她累积了几个月的测试行为把她重算成 `high`,
  // 而营销引擎的风控闸会拦掉 high 档的**全部**命中 —— 表现是本脚本五条断言一起红成
  // `hits=0 / total=0 / 分布全 0`,看起来像「预演算错了」,而 promoDryRun 没有任何问题。
  // 手工把她刷回 low 也只能绿一次:下一轮回归又会被物化改回去。
  // 判据推广:**E2E 不许把断言压在别的 E2E 会写的共享行上** —— 自己造自己的用户,
  // 两个维度(价值档 / 风控档)都显式钉死,这条用例才是可重复的。
  const alice = await prisma.user.create({
    data: {
      tenantId: tenant.id, username: `${MARK}-u-${Date.now()}`, displayName: 'dryrun',
      passwordHash: 'x', role: 'PLAYER', status: 'ACTIVE',
      valueBand: 'B', riskBand: 'low',
    },
  });
  if (!alice.valueBand) throw new Error('自建用户没写上价值档 —— 人群条件那几条断言会测到别的东西');
  if (alice.riskBand === 'high') throw new Error('自建用户的风控档不该是 high');

  const since = new Date();

  // 造三笔充值事件:$100 / $50 / $5(第三笔低于门槛,应当不命中)
  const amounts = [10_000n, 5_000n, 500n];
  for (const [i, cents] of amounts.entries()) {
    await AnalyticsEvents.depositCredited(prisma, {
      tenantId: tenant.id, userId: alice.id, usdCents: cents, method: 'crypto',
      network: 'trc20', orderId: `${MARK}-${Date.now()}-${i}`, depositIndex: i + 1,
      // 三笔都造在同一天,所以当天名次与终身名次同值(批 1)。
      depositIndexToday: i + 1, currency: 'USDT',
    });
  }

  // 规则走**运营在积木台上会得到的那条编译路径**,不手写 —— 手写 spec 就是"照着想当然抄",
  // 这一批之前已经在设计文档上栽过一次(把 oddsMilli 抄进彩票 result)。
  // 「每笔充值 ≥$10 送 10%」:前两笔命中,第三笔($5)不命中。
  const spec = depositPercentSpec({
    percent: 10, minDepositCents: 1000, capCents: '100000',
    startsAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
    endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  });

  const before = await Promise.all([
    prisma.bonusGrant.count({ where: { tenantId: tenant.id } }),
    prisma.rewardGrant.count({ where: { tenantId: tenant.id } }),
    prisma.analyticsEvent.count({ where: { tenantId: tenant.id } }),
    prisma.eventDispatch.count({ where: { tenantId: tenant.id } }),
  ]);

  try {
    const r = await dryRunRule({ tenantId: tenant.id, spec, days: 1 });
    check('预演跑通且没有 notice', r.notice === null, r.notice ?? '');
    check('命中人次 = 2($100 与 $50 过门槛,$5 不过)', r.hits === 2, `hits=${r.hits} scanned=${r.scanned}`);
    check('去重人数 = 1', r.users === 1, `users=${r.users}`);
    // 手工回算:(10000 + 5000) × 10% = 1500 分
    check('预估发放总额 = 手工回算', r.totalCents === 1500n, `${r.totalCents} vs 1500`);
    check('样例带得出来', r.samples.length === 2, `samples=${r.samples.length}`);

    // **零副作用**:四张最容易被写脏的表行数必须一个没变
    const after = await Promise.all([
      prisma.bonusGrant.count({ where: { tenantId: tenant.id } }),
      prisma.rewardGrant.count({ where: { tenantId: tenant.id } }),
      prisma.analyticsEvent.count({ where: { tenantId: tenant.id } }),
      prisma.eventDispatch.count({ where: { tenantId: tenant.id } }),
    ]);
    check('零副作用:预演前后行数完全一致(发放/奖励/事件/投递)',
      after.every((n, i) => n === before[i]), `${before.join(',')} → ${after.join(',')}`);

    // **规则自己的起止时间也要判**:一条「明天才开始」的活动,预演必须是 0 命中。
    // 第一版证伪不红,因为我的用例里 startsAt 是 30 天前 —— 那条判断根本没走到(②‴)。
    const future = depositPercentSpec({
      percent: 10, minDepositCents: 1000, capCents: '100000',
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    });
    const f = await dryRunRule({ tenantId: tenant.id, spec: future, days: 1 });
    check('还没开始的活动:预演 0 命中(不忽略规则自己的时间窗)', f.hits === 0 && f.scanned === 3,
      `hits=${f.hits} scanned=${f.scanned}`);

    // **人群条件要真的按玩家状态求值**(批 5 自审查):第一版传的是空对象,
    // 于是任何带人群筛选的活动一律 0 命中,而口径说明还写着「按当前状态近似」——
    // 运营会得出「这个人群一个人都没有」的错误结论。
    const band = alice.valueBand ?? 'none';
    const matchAud = depositPercentSpec({
      percent: 10, minDepositCents: 1000, capCents: '100000',
      startsAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
      endsAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    }) as { conditions: unknown[] };
    const hitAud = { ...matchAud, conditions: [...matchAud.conditions, { field: 'player.valueBand', op: 'in', value: [band] }] };
    const missAud = { ...matchAud, conditions: [...matchAud.conditions, { field: 'player.valueBand', op: 'in', value: ['__nobody__'] }] };
    const hy = await dryRunRule({ tenantId: tenant.id, spec: hitAud, days: 1 });
    const my = await dryRunRule({ tenantId: tenant.id, spec: missAud, days: 1 });
    check('人群条件命中本人档位 → 与不加人群条件同结果', hy.hits === 2, `hits=${hy.hits}(玩家档位=${band})`);
    check('人群条件指向不存在的档位 → 0 命中(说明真的在按玩家状态判)', my.hits === 0, `hits=${my.hits}`);

    // 窗口上限:传 30 天要被夹到 7 天,而不是真的扫 30 天
    const wide = await dryRunRule({ tenantId: tenant.id, spec, days: 30 });
    const spanDays = Math.round((new Date(wide.windowTo).getTime() - new Date(wide.windowFrom).getTime()) / 86_400_000);
    check('窗口上限生效(传 30 天被夹到上限)', spanDays === MAX_WINDOW_DAYS, `span=${spanDays}`);

    // ⚠️ 2026-08-09 勘误:本处原断言「非事件类规则明确提示不支持」。
    // 定时结算(亏损返现)有真实历史,**算得出来**,现在必须给出数字而不是拒绝。
    // 仍然算不出的只有手动发放 —— 它没有触发事实,回放无从谈起。
    const sweepSpec = cashbackSpec({ cash: true });
    const s = await dryRunRule({ tenantId: tenant.id, spec: sweepSpec, days: 1 });
    check('定时结算类(亏损返现)现在能试算,不再被拒', s.notice === null, s.notice ?? '');
    // 窗口必须是**上一个完整周期**,不是「最近 N 天」—— 两者语义不同,
    // 显示成后者会让运营以为这是个滚动窗口。
    check('定时结算类的窗口是上一个完整周期(不是最近 N 天)',
      new Date(s.windowTo).getTime() - new Date(s.windowFrom).getTime() >= 6 * 86_400_000,
      `${s.windowFrom} → ${s.windowTo}`);

    // 手动发放**永远**算不出来(不是暂时不支持)—— 它必须继续给 notice。
    // spec 走**真编译路径**:第一版是手改 trigger,结果 event.* 条件还留着,
    // 拿到的 notice 是「配置不合法」而不是「没有触发事实」—— 断言绿了,理由却是错的。
    const manual = await dryRunRule({ tenantId: tenant.id, spec: manualSpec({ amountCents: '1000' }), days: 1 });
    check('手动发放仍然明确说算不出(没有触发事实,不是暂时不支持)',
      !!manual.notice && /触发事实/.test(manual.notice) && manual.hits === 0, manual.notice ?? '');

    // ── 三道闸真的模拟了(这次升级的全部意义)────────────────────────────
    // 升级前预演是**上界**:不模拟预算、限领、风控,于是回答的是「最多可能发多少」。
    // 下面这条用「每人限领 1 次」把上界和估算拉开 —— alice 命中两笔,
    // 限领之后只该发一笔,而 upperBound 仍然是两笔之和。
    const capped = {
      ...(spec as Record<string, unknown>),
      // 枚举值是小写 `lifetime`(DSL LimitsSchema)。第一版写成大写 → 整条 spec 不合法 →
      // 试算返回 notice、hits=0,而断言只看 hits 就会以为是「限领生效了」。
      limits: { perUser: { max: 1, period: 'lifetime' } },
    };
    const c = await dryRunRule({ tenantId: tenant.id, spec: capped, days: 1 });
    check('限领用例本身是合法配置(不合法的话下面几条就都在测别的东西)', c.notice === null, c.notice ?? '');
    check('每人限领真的在试算里生效(不再是上界)', c.hits === 1 && c.totalCents === 1000n,
      `hits=${c.hits} total=${c.totalCents}`);
    check('被限领拦掉的那笔单独报出来', c.blocked.perUser.count === 1 && c.blocked.perUser.cents === '500',
      JSON.stringify(c.blocked));
    check('上界仍按不模拟三道闸算,差额 = 拦截额', c.upperBoundCents === '1500',
      `upper=${c.upperBoundCents}`);
    check('金额分布算得出来(回答「很多人一点点 vs 几个人一大笔」)',
      c.distribution.maxCents === '1000' && c.distribution.buckets.length > 0,
      JSON.stringify(c.distribution));
    check('数据来源如实带出(界面要常驻显示,不许藏)',
      s.source.kind === 'primary' || s.source.kind === 'replica', JSON.stringify(s.source));

    // ── 只读硬保证:对试算连接写任何东西都必须**抛错** ─────────────────
    // 开发阶段这个连接直连生产库(用户 2026-08-09 定)。「我们只写查询」是一句承诺,
    // 不是一道闸 —— 一次手滑就不可逆。所以这里断言的是**走到写就炸**,
    // 而不是「我们检查过没有写」。源码守卫在这件事上没有用:新加一处写操作照样绿。
    let blocked = false;
    let blockedMsg = '';
    try {
      await simulationPrisma.analyticsEvent.deleteMany({ where: { id: '__never__' } });
    } catch (e) {
      blocked = e instanceof SimulationWriteBlocked;
      blockedMsg = (e as Error).message;
    }
    check('试算连接是只读的:写操作直接抛错(不是「大概不会写」)', blocked, blockedMsg);

    // 读操作必须照常 —— 否则上面那条可以靠「把连接整个弄坏」拿到绿灯。
    const readable = await simulationPrisma.analyticsEvent.count({ where: { tenantId: tenant.id } });
    check('只读连接的读操作照常工作', readable >= 3, `count=${readable}`);
  } finally {
    // 整租户删掉 —— 自建夹具的清理只有这一条(事件/投递/用户随租户级联)。
    await prisma.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
  }
  process.exitCode = failed;
}

main().finally(() => prisma.$disconnect());
