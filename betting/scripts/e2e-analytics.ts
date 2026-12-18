// 埋点查询面 · 服务层 E2E(betting_test 专用)。
//
// ── 这里验的,源码守卫全都证明不了 ────────────────────────────────────────
// 接线在不在,grep 能看;**算出来的数是不是那个意思**,只能真跑一遍。
// 重心三条,它们错了都**不报错**,只是给出一个看起来正常的错数字:
//   ① 只玩三方的玩家必须算"下过注" —— 漏了他们会整批显示为流失;
//   ② 注册未满观察期的人不计入回访步 —— 不切的话回访率是个假的低值;
//   ③ 跨租户查不到对方的事件 —— 这条错了是隔离事故,不是统计问题。
import { prisma } from '../src/lib/prisma';
import { funnel, overview, listEvents, userTimeline } from '../src/lib/analyticsQuery';
import { RETURN_WINDOW } from '../src/lib/analyticsSpec';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const TAG = 'e2e-analytics';
const D = 86_400_000;

async function main() {
  const now = new Date();

  // 两个租户:A 造数据,B 用来验隔离
  const [tA, tB] = await Promise.all([
    prisma.tenant.create({ data: { slug: `${TAG}-a-${now.getTime()}`, name: 'E2E-A', status: 'ACTIVE' } }),
    prisma.tenant.create({ data: { slug: `${TAG}-b-${now.getTime()}`, name: 'E2E-B', status: 'ACTIVE' } }),
  ]);

  const made: string[] = [tA.id, tB.id];
  try {
    // ── 空态先验:一条数据都没有时,四个查询都要返回结构完整的空结果 ──────
    const f0 = await funnel(tA.id, 7, now);
    check('空库:漏斗返回结构完整的零结果(不是崩)', f0.cohort === 0 && f0.steps.length === 6 && !f0.tooLarge);
    const o0 = await overview(tA.id, 7, 480, now);
    check('空库:概览返回 0 事件且**每天都有一行**(曲线不断)', o0.totalEvents === 0 && o0.dailyActive.length === 7);
    const e0 = await listEvents({ tenantId: tA.id, days: 7, now });
    check('空库:明细返回空列表', e0.total === 0 && e0.rows.length === 0);

    // ── 造玩家 ──────────────────────────────────────────────────────────
    const mk = async (tenantId: string, name: string) => prisma.user.create({
      data: { tenantId, username: `${TAG}-${name}`, displayName: name, passwordHash: 'x', role: 'PLAYER' },
    });
    // p1:只玩三方(只有 round.settled)· p2:玩自研 · p3:什么也没干 · p4:新注册(未满观察期)
    const [p1, p2, p3, p4] = await Promise.all([mk(tA.id, 'thirdparty'), mk(tA.id, 'inhouse'), mk(tA.id, 'idle'), mk(tA.id, 'fresh')]);
    const pB = await mk(tB.id, 'other-tenant');

    const ev = (tenantId: string, userId: string | null, type: string, at: Date, payload: object = {}) =>
      prisma.analyticsEvent.create({ data: { tenantId, userId, type, version: 1, payload, occurredAt: at } });

    // 老队列:9 天前注册(已过 7 天观察期)
    const old = new Date(now.getTime() - 9 * D);
    for (const p of [p1, p2, p3]) await ev(tA.id, p.id, 'user.registered', old, { referred: false });
    // 新队列:2 天前注册(**未**过观察期)
    await ev(tA.id, p4.id, 'user.registered', new Date(now.getTime() - 2 * D), { referred: false });

    // p1 只发三方整局结算 —— 全场最重要的夹具
    await ev(tA.id, p1.id, 'round.settled', new Date(old.getTime() + 2 * D), {
      kind: 'provider', game: 'sweet', roundRef: 'r1', txRef: 't1', betTotalCents: '100', winTotalCents: '0', currency: 'USD',
    });
    // p2 走自研
    await ev(tA.id, p2.id, 'bet.settled', new Date(old.getTime() + 2 * D), {
      game: 'dice', kind: 'inhouse', currency: 'USD', betCents: '100', payoutCents: '0', win: false, multiplier: 0, result: null,
    });
    // p1/p2 都在回访窗内有行为;p3 什么也没有
    for (const p of [p1, p2]) {
      await ev(tA.id, p.id, 'user.login', new Date(old.getTime() + RETURN_WINDOW.fromMs + 3_600_000), { twoFactor: false });
      await ev(tA.id, p.id, 'page.viewed', new Date(old.getTime() + 2 * D), { path: '/games/:game' });
      await ev(tA.id, p.id, 'game.launched', new Date(old.getTime() + 2 * D), { game: 'dice', kind: 'inhouse' });
    }
    // p4(未成熟)也在回访窗内有行为 —— 但**不该被计入**,他还没到期
    await ev(tA.id, p4.id, 'user.login', new Date(now.getTime() - 12 * 3_600_000), { twoFactor: false });
    // 租户 B 的数据(隔离对照)
    await ev(tB.id, pB.id, 'user.registered', old, { referred: false });
    await ev(tB.id, pB.id, 'page.viewed', old, { path: '/vip' });

    // ── ① 三方玩家必须算"下过注" ────────────────────────────────────────
    const f = await funnel(tA.id, 14, now);
    const step = (k: string) => f.steps.find((s) => s.key === k)!;
    check('队列 = 窗口内注册的 4 人', f.cohort === 4, `cohort=${f.cohort}`);
    check('**只玩三方的玩家算下过注**(p1 + p2 = 2 人)', step('placedBet').users === 2,
      `placedBet=${step('placedBet').users};若为 1 则三方玩家被判成了流失`);

    // ── ② 队列成熟度 ────────────────────────────────────────────────────
    const r = step('returned7d');
    check('回访步排除未满 7 天的人', r.immatureExcluded === 1, `immatureExcluded=${r.immatureExcluded}`);
    check('回访人数 = 2(p1/p2),**不含刚注册的 p4**', r.users === 2, `returned=${r.users}`);
    check('回访步的分母是成熟队列而非全队列(否则率被稀释)',
      r.fromPrev != null && r.fromPrev > 0.9, `fromPrev=${r.fromPrev}`);
    // 第 2 步**没有观察期**(只有回访步有),所以 p4 虽然刚注册也照样算 ——
    // 队列 4 人里除了什么也没干的 p3,其余 3 人都登录过。
    // (初版断言写成 2,红了;查下来是断言错、代码对:观察期只该作用于回访步,
    //  要是第 2 步也切成熟队列,新注册玩家的活跃会被整批抹掉。)
    check('登录步 = 3 人(p1/p2/p4),什么也没干的 p3 不在里面',
      step('loggedIn').users === 3, `loggedIn=${step('loggedIn').users}`);
    check('登录步**没有**观察期过滤(只有回访步该有)', step('loggedIn').immatureExcluded === undefined);

    // ── ③ 隔离 ──────────────────────────────────────────────────────────
    const fB = await funnel(tB.id, 14, now);
    check('租户 B 的漏斗只有自己的 1 人', fB.cohort === 1, `B.cohort=${fB.cohort}`);
    const eA = await listEvents({ tenantId: tA.id, days: 14, now, take: 100 });
    const leaked = eA.rows.filter((x) => x.userId === pB.id);
    check('**租户 A 的明细里没有租户 B 的行**', leaked.length === 0, `leaked=${leaked.length}`);
    const tlCross = await userTimeline(tA.id, pB.id, 14, now);
    check('拿别租户的 userId 查时间线 → 空(查询层自带作用域)', tlCross.length === 0, `rows=${tlCross.length}`);

    // ── ④ 概览:按租户时区分桶 + 每天补 0 ──────────────────────────────
    const o = await overview(tA.id, 14, 480, now);
    check('概览覆盖 14 天(没数据的天补 0,曲线不断)', o.dailyActive.length === 14);
    check('页面浏览排行出数', o.topPages.some((p) => p.path === '/games/:game'));
    check('游戏启动排行出数', o.topGames.some((g) => g.game === 'dice'));

    // ── ⑤ 明细按用户名搜(运营手上只有用户名)────────────────────────────
    const byName = await listEvents({ tenantId: tA.id, days: 14, now, username: `${TAG}-inhouse` });
    check('按用户名搜到的都是那个人', byName.total > 0 && byName.rows.every((x) => x.userId === p2.id),
      `total=${byName.total}`);
    const noSuch = await listEvents({ tenantId: tA.id, days: 14, now, username: 'no-such-player-xyz' });
    check('**搜不到的用户名返回空,而不是把全部数据倒出来**', noSuch.total === 0, `total=${noSuch.total}`);
  } finally {
    for (const id of made) {
      await prisma.eventDispatch.deleteMany({ where: { tenantId: id } });
      await prisma.analyticsEvent.deleteMany({ where: { tenantId: id } });
      await prisma.user.deleteMany({ where: { tenantId: id } });
      await prisma.tenant.delete({ where: { id } }).catch(() => {});
    }
  }
  process.exitCode = failed;
}

main().finally(() => prisma.$disconnect());
