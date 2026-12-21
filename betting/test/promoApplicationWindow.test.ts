import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { contentHashOf, parseRuleSpec } from '../src/lib/promoRules';
import { previousPeriodTz } from '../src/lib/cashbackPeriods';
import {
  selfApplyQuote, applySelf, submitApplicationApproval, executeApprovedApplication,
} from '../src/lib/promoApplications';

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
// ── 状态:窗口外那一半在当前代码上是红的(第一段只复现、不改产品代码)──────────────
// 按任务卡,本段提交时窗口外四条以 `{ todo }` 形式进全量,且**不执行断言**(否则全量多出 `not ok … # TODO`)。
// **第二段(PRD 批后改代码)转绿**:删掉下面 `PENDING_STAGE2` 那一行(或改成 null),四条即按普通测试跑。
// 证明它们此刻确实是红的:`X17_WINDOW_GUARD=run npx tsx --test test/promoApplicationWindow.test.ts`
// (该开关让四条去掉 todo、真跑断言;日志见 verify/X17/guard-red.log)。
//
// ── 刻意不在这里判的(等 PO 在 PRD §-1 选)──────────────────────────────────
// 「此刻已过截止、但被申请的那一期在窗口内」「截止前已提交、截止后才批」「积木台把结束日存成 23:59:59.999,
// 最后一期的周期终点比截止晚 1ms」—— 这三种在两种口径下结论不同,夹具一律避开:
// 窗口外用例 = 此刻已过截止 **且** 被申请的那一期整期在截止之后;窗口内用例 = 截止在 30 天后。
// 口径定了之后在第二段补(下方三条 `test.todo` 占位)。

const PENDING_STAGE2: string | null = '第二段转绿:X17 PRD(docs/prd/2026-12-21-promo-application-window.md)批后改代码';
const RUN_RED = process.env.X17_WINDOW_GUARD === 'run';
/** 窗口外那一半:第二段之前以 todo 登记、不执行;`X17_WINDOW_GUARD=run` 时按普通测试跑(用来证明它是红的)。 */
function stage2(name: string, fn: () => Promise<void>) {
  if (PENDING_STAGE2 && !RUN_RED) test(name, { todo: PENDING_STAGE2 }, () => {});
  else test(name, fn);
}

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

function sweepSpec(endsAt: string | null) {
  const spec = {
    trigger: { kind: 'sweep', population: 'netLoss', period: 'DAILY' },
    window: { startsAt: new Date(Date.now() - 120 * DAY).toISOString(), endsAt },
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

function ruleRow(endsAt: string) {
  const { raw } = sweepSpec(endsAt);
  return {
    id: RULE, tenantId: TENANT, spec: raw, triggerKind: 'SWEEP', status: 'ACTIVE', version: 1,
    contentHash: contentHashOf(raw), displayName: 'X17 守卫夹具', sourceCampaignId: null, priority: 100,
  };
}

function applicationRow(status: 'PENDING' | 'SUBMITTED') {
  const { key } = previousPeriodTz('DAILY', new Date(), TZ);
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
/** 拒绝文案要让人看得懂是「活动结束了」—— 具体措辞 PO 在 PRD §-1 第 3d 问定,这里只钉「说得出是结束 / 截止」。 */
const ENDED = /结束|截止/;

// ── 四个入口 × 两个方向 ─────────────────────────────────────────────────────
const quote = (endsAt: string) => () => {
  const { spec } = sweepSpec(endsAt);
  return selfApplyQuote({ tenantId: TENANT, userId: USER, rule: { id: RULE }, spec, now: new Date() });
};
const apply = () => applySelf({ tenantId: TENANT, userId: USER, ruleId: RULE });
const submit = () => submitApplicationApproval({ tenantId: TENANT, applicationId: APP, operatorId: 'op-1', operatorLabel: 'op1@x17' });
const exec = () => executeApprovedApplication({ tenantId: TENANT, applicationId: APP, amountCents: 10_000n });

stage2('① 过期后报价必须不给钱:selfApplyQuote 在算钱之前就判出「活动已结束」', async () => {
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

stage2('② 过期后玩家申请必须被拒:applySelf 不许落申请单', async () => {
  const o = await run(ruleRow(EXPIRED()), null, apply);
  assert.equal(o.kind, 'refused', `过期后申请仍放行:applySelf 没有按时间窗拒绝(${show(o)})`);
  assert.match((o as { message: string }).message, ENDED, `过期后申请的拒绝原因没说「结束 / 截止」:${show(o)}`);
});

stage2('③ 过期后运营提交审批必须被拒:submitApplicationApproval 不许把这笔送进审批闸', async () => {
  const o = await run(ruleRow(EXPIRED()), applicationRow('PENDING'), submit);
  assert.equal(o.kind, 'refused', `过期后提交审批仍放行:submitApplicationApproval 没有按时间窗拒绝(${show(o)})`);
  assert.match((o as { message: string }).message, ENDED, `过期后提交审批的拒绝原因没说「结束 / 截止」:${show(o)}`);
});

stage2('④ 过期后审批执行必须不发钱:executeApprovedApplication 在发放之前按时间窗拒绝', async () => {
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

// 口径待 PO 定(PRD §-1 第 3a / 3c / 3b 问),第二段按选定口径补断言。
test.todo('⑥ 待 PO 定口径(3a):此刻已过截止、被申请的那一期整期在窗口内(玩家迟来申请最后一期)');
test.todo('⑦ 待 PO 定口径(3c):截止前已提交审批、截止后才批准执行');
test.todo('⑧ 待 PO 定口径(3b):积木台结束日 = 23:59:59.999,最后一期的周期终点比截止晚 1ms');
