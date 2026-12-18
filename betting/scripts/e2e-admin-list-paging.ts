// 风控告警 / 审批工作台 / 六合彩注单三张列表「服务端分页」HTTP E2E(betting_test 专用)。
// 战役「风控与审计整改」T03。
//
// 前置:另起一个指向 betting_test 的实例(`PLATFORM_ADMIN_HOST` 置空);运行:
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 npx tsx scripts/e2e-admin-list-paging.ts
// 回归聚合器 `npm run test:rewards` 会自己起实例跑它。
//
// 修前的形态:09-15 为修「截断到 200 条」把三处上限整个删掉 —— 三个接口一次返回整张表,
// 页面在浏览器里翻。这里钉修后的口径,**三张表各一组断言,不合成一条**(纪律 ②⁷):
//   · 第 1 页 20 条、第 2 页接着往下、最后一页条数正确,逐页取完不重不漏(含创建时间完全相同的几行);
//   · 总数 = 筛选条件下的全量(不是本页条数),换筛选条件总数跟着变;
//   · 风控「待处理」计数与读侧唯一那个计数函数一致;
//   · 六合彩注单每一页的用户名、期号都齐(不是只有第 1 页齐)。
// 夹具在 `adminListPagingFixture.ts`(实机验收用同一份);收尾挂在「建出来」那一刻(`trackTenant`)。

import assert from 'node:assert/strict';
import type { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { countOpenRiskFlags } from '../src/lib/adminRiskList';
import { PLAYER_UNKNOWN } from '../src/lib/adminRoundSpec';
import { buildAdminListPagingFixture, ADMIN_COOKIE, PAGING_FIXTURE } from './adminListPagingFixture';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
type ApiRes<T> = { ok: boolean; data?: T; error?: string };

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST 置空,否则后台会话一路 401)`);

  let passed = 0;
  const ok = (msg: string) => { passed++; console.log(`  ✓ ${msg}`); };
  const fx = await buildAdminListPagingFixture('e2e', trackTenant);
  const tid = fx.tenantId;

  const get = async <T>(path: string): Promise<T> => {
    const res = await fetch(`${BASE}${path}`, { headers: { cookie: `${ADMIN_COOKIE}=${fx.adminToken}` } });
    const json = (await res.json().catch(() => null)) as ApiRes<T> | null;
    assert.equal(res.status, 200, `${path} 应 200,实为 ${res.status}(${json?.error ?? ''})`);
    return json!.data!;
  };
  /** 逐页取完:返回每页条数、总数、拼起来的全部 id。 */
  const walk = async (label: string, url: (page: number) => string, rowsOf: (d: Record<string, unknown>) => { id: string }[]) => {
    const first = await get<Record<string, unknown>>(url(1));
    const total = Number(first.total);
    const pages = Math.max(1, Math.ceil(total / 20));
    const sizes = [rowsOf(first).length];
    const ids = rowsOf(first).map((r) => r.id);
    for (let p = 2; p <= pages; p++) {
      const d = await get<Record<string, unknown>>(url(p));
      assert.equal(Number(d.total), total, `${label}:第 ${p} 页报的总数 ${String(d.total)} 与第 1 页 ${total} 不一致`);
      sizes.push(rowsOf(d).length);
      ids.push(...rowsOf(d).map((r) => r.id));
    }
    assert.equal(new Set(ids).size, ids.length, `${label}:逐页取完出现了重复的行 —— 翻页串了`);
    return { total, sizes, ids };
  };
  const expectSizes = (total: number) => {
    const out: number[] = [];
    for (let left = total; left > 0; left -= 20) out.push(Math.min(20, left));
    return out.length ? out : [0];
  };

  // ── ① 风控告警 ───────────────────────────────────────────────────────────
  const R = PAGING_FIXTURE.risk;
  type RiskData = { openCount: number; total: number; flags: { id: string }[] };
  const riskRows = (d: Record<string, unknown>) => (d as unknown as RiskData).flags;
  // 期望顺序**逐档写成字面**,不 import 产品里的 `riskListOrder`(纪律「守卫与被验对象同源」)——
  // 拿被验对象自己算期望的话,产品把排序改错,期望跟着一起错,这条断言就恒真了。
  // 三行对应 PRD docs/prd/2026-09-18-risk-case-model.md §3.3:
  //   · 待处理(OPEN):严重度降序 + **等待最久在前**(创建时间升序),战役「风控与审计整改」T24 改的;
  //   · 已处理(RESOLVED)/ 全部(ALL):保持原来的时间降序;
  //   · 末尾都补 `id` 同向兜底,同一时刻那 12 条翻页才不串。
  const RISK_ORDER: Record<'OPEN' | 'RESOLVED' | 'ALL', Prisma.RiskFlagOrderByWithRelationInput[]> = {
    OPEN: [{ severity: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
    RESOLVED: [{ severity: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    ALL: [{ severity: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
  };
  for (const [status, expected] of [['OPEN', R.open], ['RESOLVED', R.resolved], ['ALL', R.open + R.resolved]] as const) {
    const w = await walk(`风控告警 ${status}`, (p) => `/api/admin/risk?status=${status}&page=${p}&pageSize=20`, riskRows);
    assert.equal(w.total, expected, `风控告警 ${status}:总数应是筛选条件下的全量 ${expected},实为 ${w.total}`);
    assert.deepEqual(w.sizes, expectSizes(expected), `风控告警 ${status}:每页条数应为 ${expectSizes(expected).join('/')},实为 ${w.sizes.join('/')}`);
    const inDb = await prisma.riskFlag.findMany({
      where: { tenantId: tid, ...(status === 'ALL' ? {} : { status }) },
      orderBy: RISK_ORDER[status], select: { id: true },
    });
    assert.deepEqual(w.ids, inDb.map((f) => f.id), `风控告警 ${status}:逐页取完的顺序 / 集合与库里对不上(漏了或串了)`);
    ok(`风控告警「${status}」:${w.sizes.join(' / ')} 条逐页取完不重不漏(含 ${R.sameInstant} 条同一时刻),总数 ${w.total}`);
  }
  const riskP1 = await get<RiskData>('/api/admin/risk?status=RESOLVED&page=1&pageSize=20');
  const counted = await countOpenRiskFlags({ tenantId: tid });
  assert.equal(counted, R.open, `前置断言:待处理计数函数应数出 ${R.open},实为 ${counted}`);
  assert.equal(riskP1.openCount, counted, `风控告警:接口给的待处理数 ${riskP1.openCount} 与计数函数 ${counted} 不一致`);
  const riskDefault = await get<RiskData>('/api/admin/risk');
  assert.equal(riskDefault.flags.length, 20, '不带参数应是「待处理」第 1 页 20 条');
  assert.equal(riskDefault.total, R.open);
  const riskBeyond = await get<RiskData>('/api/admin/risk?status=OPEN&page=99&pageSize=20');
  assert.equal(riskBeyond.flags.length, 0, '越过末页应是空页(页面会自己退回末页)');
  assert.equal(riskBeyond.total, R.open, '越过末页时总数仍应是全量');
  const risk50 = await get<RiskData>('/api/admin/risk?status=OPEN&page=1&pageSize=50');
  assert.equal(risk50.flags.length, R.open, '切到每页 50 条时第 1 页应装下全部待处理');
  ok(`风控告警:待处理数 ${counted} 与计数函数一致(在「已处理」页上也是);不带参数 = 待处理第 1 页;越界 = 空页;每页 50 一页装完`);

  // ── ② 审批工作台 ─────────────────────────────────────────────────────────
  const A = PAGING_FIXTURE.approvals;
  type ApprovalData = { rows: { id: string; createdAt: string }[]; total: number };
  const apRows = (d: Record<string, unknown>) => (d as unknown as ApprovalData).rows;
  const tabs = [
    // 「待我审」不含自己提交的(TW5,2026-09-21):夹具里我自己提交的待审那 minePending 条只在「我提交的」里
    ['inbox', A.othersPending, 'asc'],
    ['mine', A.minePending + A.mineRejected, 'desc'],
    ['history', A.mineRejected + A.othersApproved, 'desc'],
  ] as const;
  for (const [tab, expected, dir] of tabs) {
    const w = await walk(`审批 ${tab}`, (p) => `/api/admin/approvals?tab=${tab}&page=${p}&pageSize=20`, apRows);
    assert.equal(w.total, expected, `审批「${tab}」:总数应是该页签的全量 ${expected},实为 ${w.total}`);
    assert.deepEqual(w.sizes, expectSizes(expected), `审批「${tab}」:每页条数应为 ${expectSizes(expected).join('/')},实为 ${w.sizes.join('/')}`);
    const where = tab === 'inbox' ? { status: { in: ['PENDING' as const, 'EXECUTING' as const] }, NOT: { requestedBy: fx.operatorId } }
      : tab === 'mine' ? { requestedBy: fx.operatorId }
      : { status: { notIn: ['PENDING' as const, 'EXECUTING' as const] } };
    const inDb = await prisma.approvalRequest.findMany({
      where: { tenantId: tid, ...where }, orderBy: [{ createdAt: dir }, { id: dir }], select: { id: true },
    });
    assert.deepEqual(w.ids, inDb.map((r) => r.id), `审批「${tab}」:逐页取完的顺序 / 集合与库里对不上`);
    ok(`审批「${tab}」:${w.sizes.join(' / ')} 条逐页取完不重不漏,总数 ${w.total}(${dir === 'asc' ? '等得最久的在前' : '最新在前'})`);
  }

  // ── ③ 六合彩注单 ─────────────────────────────────────────────────────────
  const B = PAGING_FIXTURE.bets;
  type Bet = { id: string; drawId: string; issue: string; username: string };
  type BetData = { items: Bet[]; total: number };
  const betRows = (d: Record<string, unknown>) => (d as unknown as BetData).items;
  const betCases = [
    ['不带筛选', '', B.drawA + B.drawB],
    [`期号 ${fx.drawA.issue}`, `drawId=${fx.drawA.id}&`, B.drawA],
    [`期号 ${fx.drawB.issue}`, `drawId=${fx.drawB.id}&`, B.drawB],
  ] as const;
  for (const [label, filter, expected] of betCases) {
    const pages: Bet[][] = [];
    const w = await walk(`六合彩注单 ${label}`, (p) => `/api/admin/lottery/bets?${filter}page=${p}&pageSize=20`, (d) => {
      pages.push(betRows(d));
      return betRows(d);
    });
    assert.equal(w.total, expected, `六合彩注单(${label}):总数应是筛选条件下的全量 ${expected},实为 ${w.total}`);
    assert.deepEqual(w.sizes, expectSizes(expected), `六合彩注单(${label}):每页条数应为 ${expectSizes(expected).join('/')},实为 ${w.sizes.join('/')}`);
    pages.forEach((rows, i) => {
      for (const b of rows) {
        assert.ok(b.username && b.username !== PLAYER_UNKNOWN && fx.usernames.includes(b.username),
          `六合彩注单(${label}):第 ${i + 1} 页有一行用户名是「${b.username}」—— 玩家名只按第 1 页回查了`);
        const issue = b.drawId === fx.drawA.id ? fx.drawA.issue : fx.drawB.issue;
        assert.equal(b.issue, issue, `六合彩注单(${label}):第 ${i + 1} 页有一行期号是「${b.issue}」,应为 ${issue}`);
      }
    });
    const inDb = await prisma.lotteryBet.findMany({
      where: { tenantId: tid, ...(filter ? { drawId: filter.includes(fx.drawA.id) ? fx.drawA.id : fx.drawB.id } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { id: true },
    });
    assert.deepEqual(w.ids, inDb.map((b) => b.id), `六合彩注单(${label}):逐页取完的顺序 / 集合与库里对不上`);
    ok(`六合彩注单(${label}):${w.sizes.join(' / ')} 注逐页取完不重不漏,总数 ${w.total},每页用户名与期号都齐`);
  }
  const betsBeyond = await get<BetData>(`/api/admin/lottery/bets?drawId=${fx.drawB.id}&page=2&pageSize=20`);
  assert.equal(betsBeyond.items.length, 0, `期号 ${fx.drawB.issue} 刚好 20 注,第 2 页应为空`);
  ok(`六合彩注单:期号 ${fx.drawB.issue} 恰好 20 注时第 2 页为空、总数仍是 ${B.drawB}`);

  console.log(`\n✅ 三张列表服务端分页 HTTP E2E 通过(${passed} 组断言)\n`);
}

runE2E(main, '三张列表服务端分页 HTTP E2E');
