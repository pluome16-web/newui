import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { contentHashOf, parseRuleSpec, windowEnded, windowNotStarted } from '../src/lib/promoRules';
import { previousPeriodTz, tenantDayKey } from '../src/lib/cashbackPeriods';
import { windowDays } from '../src/lib/promoWindowDays';
import {
  selfApplyQuote, applySelf, submitApplicationApproval, executeApprovedApplication,
} from '../src/lib/promoApplications';
import { applicationWindowRefusal } from '../src/lib/promoApplicationExec';
import { regionFrom, fnBody } from './sliceAt';

// 申请制活动(周期结算 + 玩家申请 + 运营审批)的**时间窗闸**守卫(2026-12-21,战役 new-ui-v2 X17 · PO D-716 Q13=A)。
//
// 缺陷形态(复现见 `docs/campaigns/2026-12-19-new-ui-v2/verify/X17/summary.md`):活动 `spec.window.endsAt`
// 过了之后状态仍是 ACTIVE(没有任何进程自动改 ENDED),而申请这条路的四个入口 —— 报价 `selfApplyQuote`、
// 玩家申请 `applySelf`、运营提交审批 `submitApplicationApproval`、审批执行 `executeApprovedApplication` ——
// 都只看 `status`,不看时间窗;截止前报过名的玩家对截止**之后**的周期申请,运营批了就真的入账。
// 定时周期结算那条路(`promoSweepExecutor` 按 `endsAt < asOf` 整条跳过)不发 —— 两条路口径不一致。
//
// ── 怎么测(不连库)──────────────────────────────────────────────────────────
// 把 `prisma` 上**每一个**模型委托都换成「陷阱」:除了下面点名放行的几样读,任何一次库访问都抛
// `PastGate`(= 「越过了时间窗闸,走到了算钱 / 提交审批 / 发钱那一步」)。于是:
//   · 窗口**外**:入口必须在陷阱之前拒绝(抛业务错,或报价给出 blockReason)—— 碰到陷阱 = 闸缺失;
//   · 窗口**内**:入口必须**碰到陷阱**(= 闸放行了,继续往下走)—— 在陷阱之前就被拒 = 闸把正常的也拦了。
// 两个方向各一条,四个入口各一条(纪律 ②⁷:一条断言盖多个落点,少一个照样绿)。
//
// ── 第二段(X17b,PRD 已批 D-724)──────────────────────────────────────────────
// 第一段把窗口外四条挂成 todo(当时红,日志 verify/X17/guard-red.log);第二段改代码后转成普通测试
// (改代码前在新基线上复跑仍是四条红,verify/X17b/guard-before-red.log)。
// 口径按 PO 答复:「过期」按**被申请的那一期**判 —— T = 那一期的终点,`windowEnded(spec, T) ||
// windowNotStarted(spec, T)` 即不在窗口内,与定时结算(`promoSweepExecutor` 的 `asOf = batch.end`)逐字同一句
// (Q3a = B);截止前提交、截止后才批的,看那一期在不在窗口内,与何时批无关(Q3c);开始前那一侧也判(Q1(b));
// 周期键反解不出 → 拒(Q5 fail-closed)。原三条 todo 改成了 ⑥⑦⑧ 的真测试,另加 ⑨ 对拍、⑩ fail-closed、⑪ 源码守卫。
// ①–④ 的夹具(截止在 30 天前,被申请的那一期整期在截止之后)在任何口径下都该拒,保持不动。

// ── 夹具 ────────────────────────────────────────────────────────────────────
const TENANT = 't-x17';
const OTHER_TENANT = 't-x17-other';
const USER = 'u-x17';
const RULE = 'r-x17';
const APP = 'a-x17';
const DAY = 86_400_000;
const TZ = 480; // 租户 config 不配 timezone → 480(与 reportTzOf 回落同值)

class PastGate extends Error {
  constructor(readonly where: string) { super(`越过时间窗闸,走到了 ${where}`); }
}

function sweepSpec(endsAt: string | null, startsAt: string = new Date(Date.now() - 120 * DAY).toISOString()) {
  const spec = {
    trigger: { kind: 'sweep', population: 'netLoss', period: 'DAILY' },
    window: { startsAt, endsAt },
    conditions: [],
    actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '1000000' }, params: {} }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
    optIn: {},
    review: { selfApply: true },
  };
  const parsed = parseRuleSpec(spec);
  assert.ok(parsed.ok, `夹具 spec 必须能被 parseRuleSpec 解析 —— 否则拒绝来自「配置坏了」而不是时间窗:${JSON.stringify(parsed)}`);
  return { raw: spec, spec: parsed.spec };
}

/** 窗口外:截止在 30 天前 —— 此刻已过截止,且「昨天」那一期整期在截止之后(两种口径都该拒)。 */
const EXPIRED = () => new Date(Date.now() - 30 * DAY).toISOString();
/** 窗口内:截止在 30 天后 —— 两种口径都该放。 */
const OPEN = () => new Date(Date.now() + 30 * DAY).toISOString();

function ruleRow(endsAt: string, startsAt?: string) {
  const { raw } = sweepSpec(endsAt, startsAt);
  return {
    id: RULE, tenantId: TENANT, spec: raw, triggerKind: 'SWEEP', status: 'ACTIVE', version: 1,
    contentHash: contentHashOf(raw), displayName: 'X17 守卫夹具', sourceCampaignId: null, priority: 100,
  };
}

function applicationRow(status: 'PENDING' | 'SUBMITTED', periodKey?: string) {
  const key = periodKey ?? previousPeriodTz('DAILY', new Date(), TZ).key;
  return {
    id: APP, tenantId: TENANT, userId: USER, ruleId: RULE, origin: 'PLAYER', status,
    sourceRef: `${key}:${USER}`, periodKey: key, amountCents: 10_000n, basisCents: 100_000n,
    ruleVersion: 1, ruleContentHash: 'h', approvalRequestId: null, activeKey: `${key}:${USER}`,
    resolvedAt: null, resolvedBy: null, failReason: null,
    createdAt: new Date(Date.now() - 3_600_000), updatedAt: new Date(),
  };
}

/** 只认 `where.id` + `where.tenantId` 的 findFirst(承重入参:两者任一对不上就查不到 —— 见替身自证那条)。 */
function byIdAndTenant<T extends { id: string; tenantId: string }>(row: T | null) {
  return async (args: { where?: { id?: unknown; tenantId?: unknown } }) => {
    const w = args?.where ?? {};
    if (!row || w.id !== row.id || w.tenantId !== row.tenantId) return null;
    return row;
  };
}

const trap = (model: string) => new Proxy({}, {
  get: (_t, method) => (typeof method === 'string' ? async () => { throw new PastGate(`${model}.${method}`); } : undefined),
});

/** 全部模型委托换成陷阱,再放行点名的几样;返回还原函数(写法同 test/adminAuditExport.test.ts 的 stubPrisma)。 */
function stubPrisma(rule: ReturnType<typeof ruleRow> | null, app: ReturnType<typeof applicationRow> | null): () => void {
  const target = prisma as unknown as Record<string, unknown>;
  const overrides: Record<string, unknown> = {};
  for (const name of Object.values(Prisma.ModelName)) {
    const key = name.charAt(0).toLowerCase() + name.slice(1);
    overrides[key] = trap(key);
  }
  for (const raw of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe', '$transaction']) {
    overrides[raw] = async () => { throw new PastGate(raw); };
  }
  const tenantRow = { id: TENANT, slug: 'x17', name: 'X17', status: 'ACTIVE', config: {} };
  overrides.promoRule = { ...trapObj('promoRule'), findFirst: byIdAndTenant(rule) };
  overrides.promoApplication = { ...trapObj('promoApplication'), findFirst: byIdAndTenant(app) };
  // 租户时区 / 审批配置:只读租户行;缓存版本号读 systemState → 没有 = 无版本
  overrides.tenant = {
    ...trapObj('tenant'),
    findUnique: async (a: { where?: { id?: string } }) => (a?.where?.id === TENANT ? tenantRow : null),
    findFirst: async (a: { where?: { id?: string } }) => (a?.where?.id === TENANT ? tenantRow : null),
  };
  overrides.systemState = { ...trapObj('systemState'), findUnique: async () => null };
  // 提交审批要取玩家名做展示快照;风控档(findMany)仍是陷阱 —— 那是审批执行越过闸之后的第一步
  overrides.user = {
    ...trapObj('user'),
    findFirst: async (a: { where?: { id?: string; tenantId?: string } }) =>
      (a?.where?.id === USER && a?.where?.tenantId === TENANT ? { id: USER, username: 'x17p' } : null),
  };

  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [k, v] of Object.entries(overrides)) {
    saved.set(k, Object.getOwnPropertyDescriptor(target, k));
    Object.defineProperty(target, k, { value: v, configurable: true, writable: true });
  }
  return () => {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(target, k, d); else delete target[k];
    }
  };
}
/** 展开用的陷阱对象(Proxy 不能被 `...` 展开,常用方法名逐个列出)。 */
function trapObj(model: string): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const m of ['findFirst', 'findFirstOrThrow', 'findUnique', 'findUniqueOrThrow', 'findMany', 'count', 'aggregate', 'groupBy',
    'create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']) {
    o[m] = async () => { throw new PastGate(`${model}.${m}`); };
  }
  return o;
}

type Outcome =
  | { kind: 'returned'; value: unknown }
  | { kind: 'refused'; message: string }
  | { kind: 'pastGate'; where: string };

async function run(rule: ReturnType<typeof ruleRow> | null, app: ReturnType<typeof applicationRow> | null, fn: () => Promise<unknown>): Promise<Outcome> {
  const restore = stubPrisma(rule, app);
  try {
    return { kind: 'returned', value: await fn() };
  } catch (e) {
    if (e instanceof PastGate) return { kind: 'pastGate', where: e.where };
    return { kind: 'refused', message: e instanceof Error ? e.message : String(e) };
  } finally {
    restore();
  }
}

const show = (o: Outcome) => JSON.stringify(o, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
/** 拒绝文案要让人看得懂是「活动结束了」—— 确切措辞(PO 3d = A)在 ⑥⑦ 逐字钉,这里只钉「说得出是结束 / 截止」。 */
const ENDED = /结束|截止/;

// ── 四个入口 × 两个方向 ─────────────────────────────────────────────────────
const quote = (endsAt: string) => () => {
  const { spec } = sweepSpec(endsAt);
  return selfApplyQuote({ tenantId: TENANT, userId: USER, rule: { id: RULE }, spec, now: new Date() });
};
const apply = () => applySelf({ tenantId: TENANT, userId: USER, ruleId: RULE });
const submit = () => submitApplicationApproval({ tenantId: TENANT, applicationId: APP, operatorId: 'op-1', operatorLabel: 'op1@x17' });
const exec = () => executeApprovedApplication({ tenantId: TENANT, applicationId: APP, amountCents: 10_000n });

test('① 过期后报价必须不给钱:selfApplyQuote 在算钱之前就判出「活动已结束」', async () => {
  const o = await run(ruleRow(EXPIRED()), null, quote(EXPIRED()));
  assert.notEqual(o.kind, 'pastGate', `过期后报价仍放行:selfApplyQuote 越过时间窗走到了算钱那一步(${show(o)})`);
  if (o.kind === 'returned') {
    const q = o.value as { amountCents: bigint; blockReason: string | null };
    assert.equal(q.amountCents, 0n, `过期后报价仍给出金额:${show(o)}`);
    assert.match(q.blockReason ?? '', ENDED, `过期后报价的拒绝原因没说「结束 / 截止」:${show(o)}`);
  } else {
    assert.match((o as { message: string }).message, ENDED, `过期后报价的拒绝原因没说「结束 / 截止」:${show(o)}`);
  }
});

test('② 过期后玩家申请必须被拒:applySelf 不许落申请单', async () => {
  const o = await run(ruleRow(EXPIRED()), null, apply);
  assert.equal(o.kind, 'refused', `过期后申请仍放行:applySelf 没有按时间窗拒绝(${show(o)})`);
  assert.match((o as { message: string }).message, ENDED, `过期后申请的拒绝原因没说「结束 / 截止」:${show(o)}`);
});

test('③ 过期后运营提交审批必须被拒:submitApplicationApproval 不许把这笔送进审批闸', async () => {
  const o = await run(ruleRow(EXPIRED()), applicationRow('PENDING'), submit);
  assert.equal(o.kind, 'refused', `过期后提交审批仍放行:submitApplicationApproval 没有按时间窗拒绝(${show(o)})`);
  assert.match((o as { message: string }).message, ENDED, `过期后提交审批的拒绝原因没说「结束 / 截止」:${show(o)}`);
});

test('④ 过期后审批执行必须不发钱:executeApprovedApplication 在发放之前按时间窗拒绝', async () => {
  const o = await run(ruleRow(EXPIRED()), applicationRow('SUBMITTED'), exec);
  assert.equal(o.kind, 'refused', `过期后审批执行仍放行:executeApprovedApplication 没有按时间窗拒绝,会走到发钱(${show(o)})`);
  assert.match((o as { message: string }).message, ENDED, `过期后审批执行的拒绝原因没说「结束 / 截止」:${show(o)}`);
});

// 反方向(纪律 ②⁶:一个「无条件拒绝」的实现必须过不了这一半)。当前代码上就是绿的,照常进全量。
test('①′ 窗口内报价照常放行:走到算钱那一步(不在时间窗处被拦)', async () => {
  const o = await run(ruleRow(OPEN()), null, quote(OPEN()));
  assert.equal(o.kind, 'pastGate', `窗口内的报价被拦了:${show(o)}`);
});
test('②′ 窗口内玩家申请照常放行', async () => {
  const o = await run(ruleRow(OPEN()), null, apply);
  assert.equal(o.kind, 'pastGate', `窗口内的申请被拦了:${show(o)}`);
});
test('③′ 窗口内运营提交审批照常放行:走到建审批单那一步', async () => {
  const o = await run(ruleRow(OPEN()), applicationRow('PENDING'), submit);
  assert.equal(o.kind, 'pastGate', `窗口内的提交审批被拦了:${show(o)}`);
  assert.match((o as { where: string }).where, /^approvalRequest\./, `窗口内提交审批没有走到建审批单:${show(o)}`);
});
test('④′ 窗口内审批执行照常放行:走到风控复查(发钱前一步)', async () => {
  const o = await run(ruleRow(OPEN()), applicationRow('SUBMITTED'), exec);
  assert.equal(o.kind, 'pastGate', `窗口内的审批执行被拦了:${show(o)}`);
});

// 替身自证(自查 ③):替身按承重入参 id + tenantId 取行 —— 喂别的租户必须查不到,
// 否则上面「被拒」可能只是替身没认出来,而不是时间窗闸在拒。
test('⑤ 替身自证:别的租户查不到活动 / 申请单(承重入参是 id + tenantId)', async () => {
  const a = await run(ruleRow(OPEN()), null, () => applySelf({ tenantId: OTHER_TENANT, userId: USER, ruleId: RULE }));
  assert.deepEqual(a, { kind: 'refused', message: '活动不存在' });
  const b = await run(ruleRow(OPEN()), applicationRow('SUBMITTED'),
    () => executeApprovedApplication({ tenantId: OTHER_TENANT, applicationId: APP, amountCents: 10_000n }));
  assert.deepEqual(b, { kind: 'refused', message: '申请不存在' });
  const c = await run(ruleRow(OPEN()), applicationRow('PENDING'),
    () => submitApplicationApproval({ tenantId: TENANT, applicationId: 'a-wrong', operatorId: 'op-1', operatorLabel: 'op1@x17' }));
  assert.deepEqual(c, { kind: 'refused', message: '申请不存在' });
});

// ── 口径用例(PO D-724)──────────────────────────────────────────────────────────
// 夹具日期一律从**同一个周期对象**派生(截止 = 那一期终点 ± 1ms 之类),互相之间的约束不随日历漂
// (change-discipline「时钟 = 此刻」:从 Date.now() 派生两个有约束的日期,要问月末 / 周末还成不成立)。
const PLAYER_ENDED = '活动已结束,不能再申请';
const PLAYER_NOT_STARTED = '活动尚未开始,不能申请';
/** X21 O-2:此刻活动已开始、被申请的那一期在开始之前(PRD `2026-12-22-promo-window-tenant-days.md` §3.6)。 */
const PLAYER_PERIOD_BEFORE_START = '这一期在活动开始之前,不能申请';
const iso = (d: Date) => d.toISOString();
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);
// 运营文案里的日期按 `windowDays` 切(X21 §3.4):结束日 = 结束时刻减 1ms 那天。下面夹具里的结束时刻都不落在
// 租户 00:00 上(或者落在 00:00 时要的正是前一天),所以这里的期望值与改前逐字相同 —— 只是取法换成了同一个函数。
const opEnded = (endsAt: string, key: string) =>
  `活动已于 ${windowDays({ startsAt: null, endsAt }, TZ).endDay} 结束,这一期(${key.slice(2)})不在活动时间内,不发放`;
const opNotStarted = (startsAt: string, key: string) =>
  `活动于 ${windowDays({ startsAt, endsAt: null }, TZ).startDay} 开始,这一期(${key.slice(2)})在活动开始之前,不在活动时间内,不发放`;
/** 一段整期在过去的「那一期」(10 天前那天)—— 提交审批 / 审批执行用它的键,此刻必然已过它的终点。 */
const pastPeriod = () => previousPeriodTz('DAILY', new Date(Date.now() - 10 * DAY), TZ);
/** 报价:显式喂「此刻」—— 报价按 `now` 取上一期,所以「此刻」与「那一期」能被同时钉死。 */
const quoteAt = (now: Date, endsAt: string, startsAt?: string) => () => {
  const { spec } = sweepSpec(endsAt, startsAt);
  return selfApplyQuote({ tenantId: TENANT, userId: USER, rule: { id: RULE }, spec, now });
};

test('⑥ 口径 3a = B:此刻已过截止、被申请的那一期整期在窗口内 → 报价照常放行;截止早 1ms → 拒(按那一期判,不按此刻)', async () => {
  const p = previousPeriodTz('DAILY', new Date(), TZ); // 「昨天」那一期
  const now = plus(p.end, 3_600_000);                    // 租户时区的今天 01:00
  assert.equal(previousPeriodTz('DAILY', now, TZ).key, p.key, '夹具自检:报价在这一刻算的必须是这一期');
  const endsAt = iso(p.end);                             // 截止 = 那一期终点(截止那一毫秒算期内)
  assert.ok(new Date(endsAt) < now, '夹具自检:此刻必须已过截止');
  const inside = await run(ruleRow(endsAt), null, quoteAt(now, endsAt));
  assert.equal(inside.kind, 'pastGate', `此刻已过截止、但那一期在窗口内 —— 报价被拦了(口径成了「按此刻」,与定时结算不一致):${show(inside)}`);

  const endsAtEarly = iso(plus(p.end, -1));
  const outside = await run(ruleRow(endsAtEarly), null, quoteAt(now, endsAtEarly));
  assert.equal(outside.kind, 'returned', `那一期终点晚于截止 1ms 仍放行:${show(outside)}`);
  const q = (outside as { value: { amountCents: bigint; blockReason: string | null } }).value;
  assert.equal(q.amountCents, 0n);
  assert.equal(q.blockReason, PLAYER_ENDED, `玩家文案不是 PO 定的那句(Q3d = A):${show(outside)}`);
});

test('⑦ 口径 3c(随 3a = B):截止后才批 —— 那一期在窗口内就照发,不在就拒;提交审批同一条线', async () => {
  const p = pastPeriod();
  const endsAt = iso(p.end); // 截止 = 那一期终点:那一期在窗口内,而此刻(批准这一刻)早已过截止
  assert.ok(new Date(endsAt) < new Date(), '夹具自检:批准这一刻必须已过截止');
  const e1 = await run(ruleRow(endsAt), applicationRow('SUBMITTED', p.key), exec);
  assert.equal(e1.kind, 'pastGate', `截止前那一期、截止后才批 → 应照发(走到风控复查),却被拦了:${show(e1)}`);
  const s1 = await run(ruleRow(endsAt), applicationRow('PENDING', p.key), submit);
  assert.equal(s1.kind, 'pastGate', `截止前那一期、截止后才提交审批 → 应放行,却被拦了:${show(s1)}`);
  assert.match((s1 as { where: string }).where, /^approvalRequest\./);

  const endsAtEarly = iso(plus(p.end, -1));
  const e2 = await run(ruleRow(endsAtEarly), applicationRow('SUBMITTED', p.key), exec);
  assert.deepEqual(e2, { kind: 'refused', message: opEnded(endsAtEarly, p.key) }, `那一期终点晚于截止,审批执行没按运营文案拒:${show(e2)}`);
  const s2 = await run(ruleRow(endsAtEarly), applicationRow('PENDING', p.key), submit);
  assert.deepEqual(s2, { kind: 'refused', message: opEnded(endsAtEarly, p.key) }, `那一期终点晚于截止,提交审批没按运营文案拒:${show(s2)}`);
});

test('⑧ 口径 3b(旧存法):积木台结束日 = 23:59:59.999 → 最后一期两条路都不发;起点按期起点 ±1ms 边界(X21 题二 A)', async () => {
  const p = pastPeriod();
  // 旧存法(X21 之前的积木台):结束日那天 23:59:59.999(租户时区)= 那一期终点前 1ms。
  // X21 改的是「存」(新存法存次日 00:00,见 test/promoWindowDays.test.ts),判定不动 —— 旧存法的最后一期仍然两条路都不发。
  const builderEnd = iso(plus(p.end, -1));
  assert.equal(tenantDayKey(new Date(builderEnd), TZ), p.key.slice(2), '夹具自检:积木台结束日就是这一期那天');
  const { spec } = sweepSpec(builderEnd);
  assert.equal(windowEnded(spec, p.end), true, '定时结算那一侧(结束一侧喂那一期终点)对最后一期也是「已结束」—— 两条路结论一致');
  const e = await run(ruleRow(builderEnd), applicationRow('SUBMITTED', p.key), exec);
  assert.equal(e.kind, 'refused', `积木台最后一期,审批执行放行了 —— 与定时结算不一致:${show(e)}`);

  // 结束一侧:endsAt == 那一期终点算期内,早 1ms 算期外(与 windowEnded 同方向,上面 ⑦ 已各跑一次);
  // 开始一侧(X21 · PRD `2026-12-22-promo-window-tenant-days.md` §3.3,PO D-736 题二 A):按**那一期的起点**判 ——
  // startsAt == 起点算期内(`startsAt > 起点` 才算未开始),晚 1ms 算期外。
  // 原期望(X17b,按终点判):startsAt == 终点 → 放行(pastGate);终点 + 1ms → 拒。
  // 新期望:startsAt == 起点 → 放行;起点 + 1ms → 拒;startsAt == 终点(原来放行的那一档)→ 拒。
  const open = OPEN();
  const atS = await run(ruleRow(open, iso(p.start)), applicationRow('SUBMITTED', p.key), exec);
  assert.equal(atS.kind, 'pastGate', `起点 == 那一期起点应算期内:${show(atS)}`);
  const late = iso(plus(p.start, 1));
  const afterS = await run(ruleRow(open, late), applicationRow('SUBMITTED', p.key), exec);
  assert.deepEqual(afterS, { kind: 'refused', message: opNotStarted(late, p.key) }, `起点晚于那一期起点 1ms,审批执行没按运营文案拒:${show(afterS)}`);
  const subAfter = await run(ruleRow(open, late), applicationRow('PENDING', p.key), submit);
  assert.deepEqual(subAfter, { kind: 'refused', message: opNotStarted(late, p.key) }, `起点晚于那一期起点 1ms,提交审批没拒:${show(subAfter)}`);
  const atEnd = iso(p.end);
  const crossing = await run(ruleRow(open, atEnd), applicationRow('SUBMITTED', p.key), exec);
  assert.deepEqual(crossing, { kind: 'refused', message: opNotStarted(atEnd, p.key) },
    `活动开始时刻 == 那一期终点(这一期整期在开始之前)仍放行 —— 开始一侧还在按终点判:${show(crossing)}`);

  // 开始前那一侧的报价(O-2,X21 §3.6):活动今天 00:30 才开始,玩家 01:00 来申请「昨天」那一期 → 拒。
  // 原期望(X17b):「活动尚未开始,不能申请」;新期望:此刻活动**已经开始**,只是那一期在开始之前 →「这一期在活动开始之前,不能申请」。
  const y = previousPeriodTz('DAILY', new Date(), TZ);
  const now = plus(y.end, 3_600_000);
  const q = await run(ruleRow(open, iso(plus(y.end, 1_800_000))), null, quoteAt(now, open, iso(plus(y.end, 1_800_000))));
  assert.equal(q.kind, 'returned', `开始前那一期报价仍放行:${show(q)}`);
  const v = (q as { value: { amountCents: bigint; blockReason: string | null } }).value;
  assert.equal(v.amountCents, 0n);
  assert.equal(v.blockReason, PLAYER_PERIOD_BEFORE_START, `活动已开始、那一期在开始之前 —— 玩家文案不对(O-2):${show(q)}`);
  // 此刻活动还没开始(02:00 才开始,玩家 01:00 来)→ 仍是「活动尚未开始」。
  const q2 = await run(ruleRow(open, iso(plus(y.end, 7_200_000))), null, quoteAt(now, open, iso(plus(y.end, 7_200_000))));
  const v2 = (q2 as { value: { amountCents: bigint; blockReason: string | null } }).value;
  assert.equal(v2?.blockReason, PLAYER_NOT_STARTED, `此刻活动还没开始 —— 玩家文案应是「活动尚未开始」(O-2):${show(q2)}`);
  // 跨开始那一期(活动昨天 12:00 开始,申请昨天那一期)→ 拒,且此刻已开始 → O-2 那句。
  const q3 = await run(ruleRow(open, iso(plus(y.start, 12 * 3_600_000))), null, quoteAt(now, open, iso(plus(y.start, 12 * 3_600_000))));
  const v3 = (q3 as { value: { amountCents: bigint; blockReason: string | null } }).value;
  assert.equal(v3?.blockReason, PLAYER_PERIOD_BEFORE_START, `跨开始那一期报价没按「只发整期在活动内」拒:${show(q3)}`);
  // 起点恰为那一期起点 → 报价放行(走到算钱)。
  const q4 = await run(ruleRow(open, iso(y.start)), null, quoteAt(now, open, iso(y.start)));
  assert.equal(q4.kind, 'pastGate', `活动开始 == 那一期起点,报价被拦了:${show(q4)}`);
});

test('⑨ 对拍:申请这条路(周期键反解)与定时结算(起点 / 终点)逐期结论一致 —— 一串截止 × 一串起点 × 一串周期 × 三种时区', () => {
  let inside = 0; let outside = 0;
  for (const tz of [480, 0, -300]) {
    for (const period of ['DAILY', 'WEEKLY', 'MONTHLY'] as const) {
      for (const anchor of ['2026-12-21T10:00:00Z', '2027-01-02T03:00:00Z', '2026-03-01T20:00:00Z']) {
        const p = previousPeriodTz(period, new Date(anchor), tz);
        for (const dEnd of [-DAY, -1, 0, 1, DAY]) {
          for (const dStart of [-DAY, -1, 0, 1, DAY]) {
            const { spec } = sweepSpec(iso(plus(p.end, dEnd)), iso(plus(p.start, dStart)));
            // 定时结算那一句(X21 题二 A:开始一侧喂那一期起点,结束一侧喂终点)。原 X17b:两侧都喂 p.end、起点相对 p.end 取。
            const sweepSkips = windowNotStarted(spec, p.start) || windowEnded(spec, p.end);
            const refusal = applicationWindowRefusal(spec, p.key, tz);
            assert.equal(refusal === null, !sweepSkips,
              `两条路结论不一致:${period} ${p.key} tz=${tz} endsAt=终点${dEnd >= 0 ? '+' : ''}${dEnd}ms startsAt=起点${dStart >= 0 ? '+' : ''}${dStart}ms → 定时结算${sweepSkips ? '跳过' : '发'}、申请${refusal ?? '放行'}`);
            // 与「只发整期在活动内」这句人话本身对拍(独立写的字面判据,不经被测函数)。
            const wholeInside = new Date(spec.window.startsAt!) <= p.start && new Date(spec.window.endsAt!) >= p.end;
            assert.equal(refusal === null, wholeInside, `申请这条路与「整期在活动内」不符:${period} ${p.key} tz=${tz} dEnd=${dEnd} dStart=${dStart}`);
            if (refusal === null) inside += 1; else outside += 1;
          }
        }
      }
    }
  }
  // 区分度前置(change-discipline「前置断言 = 夹具足够」):两种结论都要真的出现过。
  assert.ok(inside > 20 && outside > 20, `对拍夹具没有区分度:期内 ${inside} · 期外 ${outside}`);
});

test('⑩ fail-closed(Q5):周期键反解不出 → 提交审批与审批执行都拒,并写明原因', async () => {
  const bad = 'D:2026-02-30';
  const reason = /无法识别/;
  const e = await run(ruleRow(OPEN()), applicationRow('SUBMITTED', bad), exec);
  assert.equal(e.kind, 'refused', `认不出的周期键,审批执行放行了:${show(e)}`);
  assert.match((e as { message: string }).message, reason);
  const s2 = await run(ruleRow(OPEN()), applicationRow('PENDING', bad), submit);
  assert.equal(s2.kind, 'refused', `认不出的周期键,提交审批放行了:${show(s2)}`);
  assert.match((s2 as { message: string }).message, reason);
});

// ── 源码守卫(②′ / ②ᵃ:按函数定位、滤注释;负向断言的片段取不到就炸)─────────────────
const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 先滤掉注释行 —— 注释里写着要守的那个名字,不滤的话断言恒真(纪律 ②′)。 */
const code = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
const WINDOW_FIELD = /\b(?:endsAt|startsAt)\b/;
/** 一行里既有 endsAt / startsAt、又有比较号(去掉箭头 `=>` 之后)= 字面比较。 */
const literalCompares = (src: string) =>
  src.split('\n').filter((l) => WINDOW_FIELD.test(l) && /[<>]/.test(l.replace(/=>/g, '')));

test('⑪ 源码守卫:四个入口与定时结算都调同一对函数(windowEnded / windowNotStarted),不出现 endsAt / startsAt 字面比较', () => {
  const apps = code(read('src/lib/promoApplications.ts'));
  const exec = code(read('src/lib/promoApplicationExec.ts'));
  const sweep = code(read('src/lib/promoSweepExecutor.ts'));
  for (const [file, src] of [['promoApplications', apps], ['promoApplicationExec', exec], ['promoSweepExecutor', sweep]] as const) {
    assert.match(src, /import \{[^}]*\bwindowEnded\b[^}]*\bwindowNotStarted\b[^}]*\} from '\.\/promoRules'/,
      `${file} 没有从 promoRules 引 windowEnded / windowNotStarted —— 时间窗判定不是同一份`);
    assert.deepEqual(literalCompares(src), [], `${file} 里出现了 endsAt / startsAt 的字面比较 —— 时间窗判定只许调 promoRules 那一对函数`);
  }
  // 文件头那条 import 环规矩:执行这一半不许 import 审批闸。
  assert.doesNotMatch(exec, /from '\.\/(approvals|approvalActions)'/, 'promoApplicationExec 引了 approvals / approvalActions —— 与审批闸成环');

  const quote = fnBody(apps, 'selfApplyQuote', '报价');
  assert.match(quote, /windowEnded\(a\.spec, end\)/, 'selfApplyQuote 没有按那一期终点调 windowEnded(a.spec, end)');
  // X21 题二 A:开始一侧喂那一期起点(原守卫:windowNotStarted(a.spec, end))。
  assert.match(quote, /windowNotStarted\(a\.spec, start\)/, 'selfApplyQuote 开始一侧没有按那一期起点调 windowNotStarted(a.spec, start)');
  assert.doesNotMatch(quote, /windowNotStarted\(a\.spec, end\)/, 'selfApplyQuote 开始一侧还在喂那一期终点 —— 跨开始那一期会整期照发');
  const money = quote.search(/net(Loss|Deposit)ByUser\(/);
  assert.ok(money > 0 && quote.indexOf('windowEnded(a.spec, end)') < money, 'selfApplyQuote 的时间窗判定不在算钱(取净亏 / 净存)之前');

  const self = fnBody(apps, 'applySelf', '玩家申请');
  assert.match(self, /await selfApplyQuote\(/, 'applySelf 没有经报价');
  assert.match(self, /if \(quote\.blockReason\) throw new PromoApplicationError\(quote\.blockReason\)/, 'applySelf 没有把报价的拒绝原因抛出去');

  const submit = fnBody(apps, 'submitApplicationApproval', '提交审批');
  assert.match(submit, /applicationWindowRefusal\(parsed\.spec, row\.periodKey, /, 'submitApplicationApproval 没有调 applicationWindowRefusal');
  assert.ok(submit.indexOf('applicationWindowRefusal(') < submit.indexOf('requireApproval('),
    'submitApplicationApproval 的时间窗判定不在 requireApproval 之前 —— 会先占一次审批');

  const ex = fnBody(exec, 'executeApprovedApplication', '审批执行');
  assert.match(ex, /applicationWindowRefusal\(spec, row\.periodKey, offsetMin\)/, 'executeApprovedApplication 没有调 applicationWindowRefusal');
  const gate = ex.indexOf('applicationWindowRefusal(');
  assert.ok(gate < ex.indexOf('materializedRiskBands(') && gate < ex.indexOf('grantSweepAward('),
    'executeApprovedApplication 的时间窗判定不在风控复查 / 发放之前');

  const helper = regionFrom(exec, 'export function applicationWindowRefusal(', '\n}\n', '申请单时间窗判定');
  assert.match(helper, /periodBoundsOfKey\(periodKey, tzOffsetMin\)/, 'applicationWindowRefusal 没有经 cashbackPeriods 反解周期键');
  assert.match(helper, /windowEnded\(spec, bounds\.end\)/, 'applicationWindowRefusal 没有按那一期终点调 windowEnded');
  // X21 题二 A:开始一侧喂 bounds.start(原守卫:windowNotStarted(spec, bounds.end))。
  assert.match(helper, /windowNotStarted\(spec, bounds\.start\)/, 'applicationWindowRefusal 开始一侧没有按那一期起点调 windowNotStarted');
  assert.doesNotMatch(helper, /windowNotStarted\(spec, bounds\.end\)/, 'applicationWindowRefusal 开始一侧还在喂那一期终点');
  // 文案日期走 windowDays(X21 §3.4),不再对 endsAt 直接切日
  assert.match(helper, /windowDays\(spec\.window, tzOffsetMin\)/, 'applicationWindowRefusal 的文案日期没有走 windowDays');

  const sweepRun = fnBody(sweep, 'runSweepExecutorForTenant', '定时结算');
  assert.match(sweepRun, /const asOf = batch\.end;/, '定时结算的 asOf 不再是那一期终点');
  // X21 题二 A(原守卫:`windowNotStarted(spec, asOf) || windowEnded(spec, asOf)`,asOf = batch.end)。
  assert.match(sweepRun, /if \(windowNotStarted\(spec, batch\.start\) \|\| windowEnded\(spec, batch\.end\)\) \{ summary\.outsideWindow \+= 1; continue; \}/,
    'runSweepExecutorForTenant 没有调 windowNotStarted(spec, batch.start) || windowEnded(spec, batch.end)(并计 outsideWindow)—— 定时结算与申请这条路不再是同一句');

  for (const [name, body] of [
    ['selfApplyQuote', quote], ['applySelf', self], ['submitApplicationApproval', submit],
    ['executeApprovedApplication', ex], ['runSweepExecutorForTenant', sweepRun],
  ] as const) {
    assert.doesNotMatch(body, WINDOW_FIELD, `${name} 里出现了 endsAt / startsAt —— 时间窗判定只许调 promoRules 那一对函数,不许另写一份`);
  }
});
