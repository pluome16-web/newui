// 六合彩「后台期次列表够不够得着」HTTP E2E(betting_test 专用)。战役「六合彩修复」T09。
//
// 前置:另起一个指向 betting_test 的实例;运行:
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 npx tsx scripts/e2e-lottery-draw-list.ts
// 回归聚合器 `npm run test:rewards` 会自己起实例跑它。
//
// 修前的形态:`GET /api/admin/lottery` 一律给「最近 100 期」,期次页、冲正入口、开奖管理待办表、
// 注单页期号下拉都从这一份里取 —— 第 101 期以后四处同时找不到(夹具 132 期,修前实测接口给 100、
// 最早一期 L-0001 与三期很早的待办 L-0002/3/4 都不在里面)。
//
// 这里钉修后的两个方向:
//   ① 够得着:翻页翻到最早一期、开奖管理拿到全部待办、期号搜索搜得到并查得出注单(原「冲正真的点得下去」随整期冲正 2026-09-22 下线改为「发了必须被拒」,见 ⑤);
//   ② 不串:逐页取完不重不漏(含创建时间完全相同的五期)、切每页条数结果一致、实时聚合口径不变。
// 夹具与修前复现共用 `lotteryDrawListFixture.ts`(测量工具在修前修后不许换)。
// 收尾挂在「建出来」那一刻(`trackTenant`),正常跑完与异常两条出口都由 `runE2E` 清。

import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { isValidLotteryBet } from '../src/lib/lotteryValidBet';
import { buildDrawListFixture, ADMIN_COOKIE, DRAW_LIST_FIXTURE_TOTAL } from './lotteryDrawListFixture';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';

type PageDraw = { id: string; issue: string; status: string; betCount: number; betCents: string; payoutCents: string };
type ApiRes<T> = { ok: boolean; data?: T; error?: string };

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST 置空,否则后台会话一路 401)`);

  let passed = 0;
  const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
  const fx = await buildDrawListFixture('e2e', trackTenant);
  const tid = fx.tenantId;

  const call = async <T>(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, {
      method, headers: { 'content-type': 'application/json', cookie: `${ADMIN_COOKIE}=${fx.adminToken}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json().catch(() => null)) as ApiRes<T> | null };
  };
  const getPage = async (page: number, pageSize: number) => {
    const r = await call<{ draws: PageDraw[]; total: number; page: number; pageSize: number }>(`/api/admin/lottery?page=${page}&pageSize=${pageSize}`);
    assert.equal(r.status, 200, `第 ${page} 页(每页 ${pageSize})应 200,实为 ${r.status}(${r.json?.error ?? ''})`);
    return r.json!.data!;
  };
  const walk = async (pageSize: number) => {
    const first = await getPage(1, pageSize);
    const pages = Math.ceil(first.total / pageSize);
    const all = [...first.draws];
    for (let p = 2; p <= pages; p++) all.push(...(await getPage(p, pageSize)).draws);
    return { total: first.total, pages, all };
  };

  // 期望顺序:库里按创建时间倒序 + id 兜底(与接口口径一致)。
  const expected = await prisma.lotteryDraw.findMany({
    where: { tenantId: tid }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true, issue: true },
  });
  assert.equal(expected.length, DRAW_LIST_FIXTURE_TOTAL, `前置断言:夹具应有 ${DRAW_LIST_FIXTURE_TOTAL} 期,库里 ${expected.length} 期`);
  const tied = await prisma.lotteryDraw.groupBy({ by: ['createdAt'], where: { tenantId: tid }, _count: { _all: true } });
  assert.ok(tied.some((g) => g._count._all >= 5), '前置断言:夹具里应有 5 期创建时间完全相同 —— 没有的话「翻页不串」这一条测不到差异');

  // ── ① 逐页取完:不重不漏,最后一期就是最早那一期 ─────────────────────────
  const w20 = await walk(20);
  assert.equal(w20.total, DRAW_LIST_FIXTURE_TOTAL, `总数应按全集算 = ${DRAW_LIST_FIXTURE_TOTAL},实为 ${w20.total}`);
  assert.equal(w20.pages, 7, '132 期每页 20 应是 7 页');
  assert.equal(new Set(w20.all.map((d) => d.id)).size, w20.all.length, '逐页取完出现了重复的期次 —— 翻页串了');
  assert.deepEqual(w20.all.map((d) => d.id), expected.map((d) => d.id), '逐页取完的顺序 / 集合与库里对不上(漏了或串了)');
  assert.equal(w20.all[w20.all.length - 1].issue, fx.earliest.issue, `最后一页的最后一期应是最早那一期 ${fx.earliest.issue}`);
  ok(`每页 20:7 页取完 132 期不重不漏(含创建时间相同的 5 期),最后一页末行是最早一期 ${fx.earliest.issue}`);

  const w50 = await walk(50);
  assert.deepEqual(w50.all.map((d) => d.id), w20.all.map((d) => d.id), '切到每页 50 条后逐页取完的结果与每页 20 条不一致');
  ok('切到每页 50:3 页取完,结果与每页 20 逐期一致');

  const beyond = await getPage(99, 20);
  assert.equal(beyond.draws.length, 0, '越过末页应是空页(页面会自己退回末页)');
  const dflt = await call<{ draws: PageDraw[]; total: number }>('/api/admin/lottery');
  assert.equal(dflt.json?.data?.draws.length, 20, '不带参数的 GET 应是第一页 20 期');
  assert.equal(dflt.json?.data?.total, DRAW_LIST_FIXTURE_TOTAL);
  ok('不带参数 = 第一页 20 期 + 全集总数;越过末页 = 空页');

  // ── ② 实时聚合口径不变 ────────────────────────────────────────────
  const newest = w20.all.find((d) => d.id === fx.newest.id)!;
  assert.deepEqual({ betCount: newest.betCount, betCents: String(newest.betCents), payoutCents: String(newest.payoutCents) }, fx.newestLive,
    `最新一期的实时聚合应只算两注有效注(与修前同一期一致:2 注 / 1500 分 / 0),实为 ${JSON.stringify(newest)}`);
  const earliestRow = w20.all.find((d) => d.id === fx.earliest.id)!;
  const earliestBets = await prisma.lotteryBet.findMany({ where: { tenantId: tid, drawId: fx.earliest.id }, select: { status: true, amountCents: true } });
  const valid = earliestBets.filter((b) => isValidLotteryBet(b.status));
  assert.equal(earliestRow.betCount, valid.length, '最早一期的注数与有效注谓词算出来的不一致');
  assert.equal(String(earliestRow.betCents), String(valid.reduce((s, b) => s + b.amountCents, 0n)), '最早一期的投注额与有效注谓词算出来的不一致');
  ok(`实时聚合:最新一期 2 注 / $15(撤单那注不算,与修前一致);翻到最后一页的最早一期 ${earliestRow.betCount} 注,与有效注谓词一致`);

  // ── ③ 开奖管理:全部待办,即使不在最新 20 期里 ─────────────────────────
  const review = await call<{ draws: PageDraw[]; total: number }>('/api/admin/lottery?view=review');
  assert.equal(review.status, 200, `待办 view 应 200,实为 ${review.status}(${review.json?.error ?? ''})`);
  const inDb = await prisma.lotteryDraw.findMany({ where: { tenantId: tid, status: { in: ['CLOSED', 'ENTERED', 'SETTLING'] } }, select: { id: true } });
  assert.deepEqual(review.json!.data!.draws.map((d) => d.id).sort(), inDb.map((d) => d.id).sort(), '待办 view 给的期次与库里的待录号 / 待审核 / 结算中对不上');
  const firstPageIds = new Set(w20.all.slice(0, 20).map((d) => d.id));
  for (const p of fx.oldPending) {
    assert.ok(!firstPageIds.has(p.id), `前置断言:${p.issue} 应不在最新 20 期里,否则测不到「不被第一页截掉」`);
    assert.ok(review.json!.data!.draws.some((d) => d.id === p.id), `很早的待办 ${p.issue}(${p.status})不在开奖管理的待办里`);
  }
  ok(`开奖管理:待办 ${inDb.length} 期全部给出,含不在最新 20 期里的 ${fx.oldPending.map((p) => p.issue).join(' / ')}`);

  // ── ④ 注单页期号下拉:搜得到最早一期并查得出注单 ─────────────────────────
  type Issues = { issues: { id: string; issue: string }[]; total: number };
  const blank = await call<Issues>('/api/admin/lottery?view=issues&q=');
  assert.equal(blank.json?.data?.issues.length, 20, '空词应给最新 20 期,不给全量');
  assert.equal(blank.json?.data?.total, DRAW_LIST_FIXTURE_TOTAL, '空词的匹配总数应是全集');
  assert.equal(blank.json?.data?.issues[0].id, fx.newest.id, '空词的第一项应是最新一期');
  assert.ok(!blank.json!.data!.issues.some((d) => d.id === fx.earliest.id), '前置断言:空词结果里不该有最早一期(否则测不到「搜得到」)');
  const found = await call<Issues>(`/api/admin/lottery?view=issues&q=${encodeURIComponent(fx.earliest.issue)}`);
  assert.equal(found.json?.data?.issues[0]?.id, fx.earliest.id, `按期号 ${fx.earliest.issue} 搜不到最早那一期`);
  const bets = await call<{ items: { drawId: string }[] }>(`/api/admin/lottery/bets?drawId=${found.json!.data!.issues[0].id}`);
  assert.equal(bets.status, 200);
  assert.equal(bets.json?.data?.items.length, earliestBets.length, '选中最早一期后查不出它的注单');
  assert.ok(bets.json!.data!.items.every((b) => b.drawId === fx.earliest.id));
  ok(`注单页:空词只给最新 20 期(共 ${DRAW_LIST_FIXTURE_TOTAL});搜「${fx.earliest.issue}」第一项就是最早一期,选中后查出 ${earliestBets.length} 注`);

  // ── ⑤ 整期冲正已下线:最早一期发 reverse 必须被拒、状态不变 ────────────────
  // 原来这一段断「冲正照常:最早一期真的冲得下去(200 → 已冲正)」。整期冲正已于 2026-09-22 整体下线
  //(`docs/changelog/2026-09-21--09-28.md:1046`),路由 action 枚举里已没有 `reverse`,原断言按守卫退休条款 ① 删除。
  // 反向断言:带着正当原因发也必须 400,最早一期在库里与最后一页上都仍是「已开奖」。
  assert.equal(earliestRow.status, 'SETTLED', `前置断言:最早一期应是已开奖,实为 ${earliestRow.status}`);
  const rev = await call<unknown>(`/api/admin/lottery/draws/${fx.earliest.id}`, 'POST', { action: 'reverse', reason: '开奖号码录错,整期回收重结' });
  assert.equal(rev.status, 400, `已下线的整期冲正(action:'reverse')必须被拒成 400,实为 ${rev.status}(${rev.json?.error ?? ''})`);
  assert.equal((await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: fx.earliest.id } })).status, 'SETTLED', '已下线的整期冲正动了最早一期的状态');
  const lastPage = await getPage(7, 20);
  assert.equal(lastPage.draws.find((d) => d.id === fx.earliest.id)?.status, 'SETTLED', '最后一页上最早一期不再是「已开奖」');
  ok(`整期冲正已下线:最早一期 ${fx.earliest.issue} 发 reverse → 400(${rev.json?.error ?? ''}),库里与最后一页上仍是「已开奖」`);

  // ── ⑥ 配置 view 不碰期次;认不出的 view 被拒 ─────────────────────────────
  const cfg = await call<Record<string, unknown>>('/api/admin/lottery?view=config');
  assert.equal(cfg.status, 200);
  assert.ok(cfg.json?.data && 'config' in cfg.json.data && !('draws' in cfg.json.data), '配置 view 应只给配置,不给期次');
  const bad = await call('/api/admin/lottery?view=reveiw');
  assert.equal(bad.status, 400, `认不出的 view 应 400,实为 ${bad.status}`);
  assert.match(bad.json?.error ?? '', /reveiw/, '拒绝理由要说出是哪个 view 认不出来');
  ok('配置 view 只给配置;拼错的 view 被 400 拒绝并点名');

  console.log(`\n✅ 六合彩期次列表 HTTP E2E 通过(${passed} 组断言)\n`);
}

runE2E(main, '六合彩期次列表 HTTP E2E');
