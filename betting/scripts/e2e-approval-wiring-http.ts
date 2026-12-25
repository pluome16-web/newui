// 审批闸接线 · 行为用例(HTTP 层 E2E,betting_test 专用)。
// 战役「风控与审计整改」批 1 · T12(PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.2)。
//
// ── 它替掉的是什么 ─────────────────────────────────────────────────────────────
// `test/approvalWiring.test.ts` 原来有一条「注册表里每个动作都有提交点在调 requireApproval」,做法是把全部路由的文本拼起来
// grep 动作名 —— 它证明**那一行字在**,证明不了**闸开着时钱真的没动、批准后才动**:只删掉 `if (pending) return ...` 那一行不红,
// 新增一个直调执行函数的路径也不红(纪律 ②ˣ ②⁗:grep 证明不了接线)。
// 这里改成**走真实路由**:每个审批动作各一组,三态各自有断言 ——
//   · 闸开:提交后**业务效果没发生**(余额不动 / 提现状态不变 / 活动未启用 / 没有群发 / 没有重置码)且**审批单存在、待批**;
//   · 批准:由**另一名操作员**走真实审批接口(`POST /api/admin/approvals`)批准 → 业务效果**按预期发生**;
//   · 闸关:同一提交点**直接生效**,且不产生审批单。
// 每一条断言的报错文案都带 `[<动作>|<态>]`,证伪时能点名是哪个动作哪一态;闸开那一步先判「效果有没有发生」(文案:闸开时效果已发生),
// 再判「有没有转审批」—— 拆掉提交点的 requireApproval,两样同时红,先说的是更要紧的那句。
//
// 只验「闸开 / 批准 / 闸关」三态,**不验** T14 才加的语义(按动作的批准权限 · 执行前重核 · 终态留痕)。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401):
//   BASE_URL=http://localhost:3103 npx tsx scripts/e2e-approval-wiring-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256),全程不涉及密码。
// 改租户审批配置在本进程写库,服务实例的租户配置缓存 ≤2s 重载,所以改完睡 2.6 秒。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { tenantTzOffsetMin, updateTenantConfig } from '../src/lib/tenant';
import { previousPeriodTz } from '../src/lib/cashbackPeriods';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { requestWithdrawal } from '../src/lib/withdrawals';
import { APPROVAL_ACTION_KEYS, isAlwaysOnAction, approvePermissionOf, type ApprovalActionKey } from '../src/lib/approvalSpec';
import { contentHashOf } from '../src/lib/promoRules';
import { setPromoRuleBudget } from '../src/lib/rewardBudgetAdmin';
import { openOrRecur } from '../src/lib/reconExceptions';
import { networkConfig } from '../src/lib/networks';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/**
 * **本脚本覆盖了哪些审批动作 key**(覆盖清单)。`test/approvalWiring.test.ts` 的覆盖清单守卫把它与 `APPROVAL_ACTION_KEYS`
 * 比集合相等:将来 T13 / T14 / T15 / T16 新增审批动作没补行为用例,单测当场红(E2E 不进 `npm test`,所以要这一条兜住「有没有人补」)。
 * 必须是字符串字面量数组(守卫用语法树读它);下面的 `SCENARIOS` 是 `Record<ApprovalActionKey, …>`,少一个 key 连编译都过不了。
 */
export const COVERED_APPROVAL_ACTIONS = [
  'withdrawal.approve',
  'user.adjust',
  'deposit.manualCredit',
  'promo.activate',
  'control.relax',
  // 固定开启的那一类(T15)。它**没有「闸关直接执行」那一态** —— 不读总开关,所以第三段跑的是
  // 「总开关关着仍然转审批 + 批准后执行」。三个阶段的名字沿用(闸开 / 批准 / 闸关),断言换掉,
  // 下面 `alwaysOn` 那几支就是它;如实登记在这里,免得有人以为这一类也验过「闸关直接生效」。
  'lottery.void',
  // 活动发放审核(批 3)。**同样是固定开启**(合并时收进同一个 `alwaysOn` 注册表列),批准人是 `approvals.review`(不是六合彩复核员),
  // 所以「批这一类该用谁的会话」按动作的批准权限选(下面 `approverFor`),不再一律把固定开启当成六合彩。
  'promo.applicationApprove',
  // 差错单复核关闭(T30)。**同样是固定开启**:「登记为商户出金」不论金额一律要复核,
  // 不受总开关影响 —— 与上面两个固定开启动作走同一支特殊断言(闸关仍要另一个人批)。
  'recon.exceptionClose',
  // 商户出金登记(T10e)。**同样是固定开启**:登记要第二人批准才生效,不看总开关。
  // 业务效果 = 登记行 `CONFIRMED`(不动钱;扣除发生在余额粗核判定时,那一半由 `e2e-fiat-merchant-withdrawal.ts` 验)。
  'recon.merchantWithdrawalRegister',
  // 不明来款认领给玩家(T12a)。**不是固定开启**:这里的金额($5)在人工入账单笔上限($1,000)之下,三态与普通动作相同
  // (闸开转审批 / 批准后入账 / 闸关当场入账);「超上限强制审批」那一半由 `e2e-recon-unidentified-inflow.ts` ⑧ 验。
  'recon.inflowClaim',
] as const;

/**
 * **「放松管控」的提交来源**(2026-09-19 T13c)。
 *
 * 上面那张表按**审批动作**建,一个动作只放得下一组场景 —— 而 `control.relax` 有**五个提交入口**
 * (租户配置 / 审批配置 / 六合彩模板 / 六合彩本期赔率 / 托管),每个入口各自接一次闸。
 * 「动作已覆盖」证明不了「这个入口接上了」:漏接的那条入口一个人就能改,而审批单照样存在(别人提的)。
 * 所以来源这一层单独一张表,三态各跑一遍;`test/lotteryCustodyRelax.test.ts` ⑦ 把两张表比集合相等。
 */
export const COVERED_RELAX_SOURCES = [
  'lottery',
  'custody',
] as const;

const BASE = process.env.BASE_URL ?? 'http://localhost:3103';
const COOKIE = 'bs_admin_session';
const NETWORK = 'ARBITRUM_SEPOLIA'; // 测试网;非生产运行时允许
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (n: number) => crypto.randomBytes(n).toString('hex');

type Phase = '闸开' | '批准' | '闸关';
const ran = new Map<ApprovalActionKey, Set<Phase>>();
/** 一条断言。通过时打印 `ok`,失败时抛 `fail`;两者都带 [动作|态],证伪时能直接点名是哪个动作哪一态。 */
function check(action: ApprovalActionKey, phase: Phase, cond: unknown, ok: string, fail: string): void {
  const set = ran.get(action) ?? new Set<Phase>();
  set.add(phase);
  ran.set(action, set);
  if (!cond) throw new Error(`[${action}|${phase}] ${fail}`);
  console.log(`  ✓ [${action}|${phase}] ${ok}`);
}

interface Resp { status: number; body: Record<string, unknown> }
async function call(token: string, path: string, body: unknown, method = 'POST'): Promise<Resp> {
  const r = await fetch(`${BASE}${path}`, {
    method, headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` }, body: JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}
const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;
const errOf = (r: Resp) => String(r.body.error ?? '');

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t12-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t12-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T12 ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

const PROMO_SPEC = {
  trigger: { kind: 'event', event: 'deposit.credited' },
  window: { startsAt: null, endsAt: null },
  conditions: [{ field: 'event.depositIndex', op: 'eq', value: 1 }],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'percentOf', of: 'event.usdCents', percent: 50, capCents: '100000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
};

/** 一次「提交 + 观测」:submit 走真实路由;effect 是**业务效果**有没有发生(不是审批单有没有建)。 */
interface Case {
  submit: () => Promise<Resp>;
  /** 业务效果有没有发生;返回 [发生了吗, 一句人话说明现在的状态]。 */
  effect: () => Promise<[boolean, string]>;
  /** 这次提交对应的审批单(闸开时应存在)—— 按 actionKey + 目标 / 载荷找最新一张。 */
  approval: () => Promise<{ id: string; status: string } | null>;
  /**
   * 「这次提交转审批了吗」怎么从响应里看出来。默认 `data.pending === true`(五个业务动作的统一约定)。
   * **放松管控不同**:它的提交是一次配置保存,保存本身成功了(收紧与无关改动立即生效),
   * 转审批的只是放松的那几项 —— 所以它返回的是 `data.pendingApproval`,而不是「整件事在等批」。
   * 硬把它也写成 `pending: true` 会对运营说假话(「没保存成功」),所以这里按动作给判据。
   */
  pendingFlag?: (r: Resp) => boolean;
}

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `e2e-t12-${stamp}`, name: 'T12 approval wiring' } });
  trackTenant(t.id); // 建完立刻登记,别等到用完
  const tenantId = t.id;

  // ⚠️ 提交人**不给** `lottery.review`:六合彩作废的提交权限是 `lottery.manage`,
  // 给了的话「不许自批」那条闸会被绕过去(他自己就批得了)。
  const submitter = await seedOperator(tenantId, [
    'users.view', 'users.manage', 'users.adjust', 'withdrawals.review', 'deposits.review', 'marketing.manage', 'notifications.manage',
    // 放松管控的提交权限 = 配置保存权限(两个配置保存路由用的就是它)
    'settings.manage',
    // 六合彩那两条保存入口要的是另一把(T13c:`submitPermissionOfRelax` 按路径前缀给)
    'lottery.manage',
    // 差错单复核关闭的提交路由(T30)按 `recon.manage` 收口。
    'recon.manage',
  ], 'submit');
  const approver = await seedOperator(tenantId, ['approvals.review'], 'approve');
  // 六合彩封盘后作废的批准权限是 `lottery.review`,**不是** `approvals.review`(T15)。
  // 这名复核员**刻意只有** `lottery.review` —— PRD 验收明写「只有六合彩复核权限的人必须批得了这一类」,
  // 给他 `approvals.review` 就验不出「按动作取批准权限」那条接线了。
  const lotteryApprover = await seedOperator(tenantId, ['lottery.review'], 'lotapprove');
  /** 批这一类该用谁的会话(按动作的批准权限选,不是随便挑一个能批的)。 */
  const approverFor = (key: ApprovalActionKey) => (approvePermissionOf(key) === 'lottery.review' ? lotteryApprover : approver);

  let seq = 0;
  const mkUser = (tag: string) => prisma.user.create({
    data: { tenantId, username: `t12-${tag}-${stamp}-${++seq}`, passwordHash: 'x'.repeat(60) },
  });
  const balanceOf = async (userId: string) =>
    (await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;
  const fund = async (userId: string, cents: bigint) => {
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
      const ea = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 'e2e-approval-wiring-http 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId, type: 'DEPOSIT', metadata: { reason: 'e2e-t12' },
        postings: [{ account: ea, amount: -cents }, { account: ua, amount: cents }],
      });
    });
  };
  const approvalOf = (actionKey: string, where: Record<string, unknown>) =>
    prisma.approvalRequest.findFirst({ where: { tenantId, actionKey, ...where }, orderBy: { createdAt: 'desc' }, select: { id: true, status: true } });

  // ── 六个动作各自怎么「造一份新目标 → 走真实提交路由 → 看业务效果」────────────────────────────
  // `Record<ApprovalActionKey, …>`:注册表里加一个动作而这里没写,typecheck 就红。
  const SCENARIOS: Record<ApprovalActionKey, () => Promise<Case>> = {
    'withdrawal.approve': async () => {
      const u = await mkUser('wd');
      await fund(u.id, 50_000n);
      const w = await requestWithdrawal({
        tenantId, userId: u.id, usdAmount: 2_000n, feeCents: 0n, netCents: 2_000n,
        payoutCurrency: 'USD', payoutAmount: '20.00', rate: 1, idempotencyKey: `t12-wd-${stamp}-${++seq}`,
      });
      return {
        submit: () => call(submitter.token, '/api/admin/withdrawals', { action: 'approve', id: w.id }),
        effect: async () => {
          const row = await prisma.transaction.findUniqueOrThrow({ where: { id: w.id } });
          return [row.status !== 'PENDING', `提现单状态 ${row.status}`];
        },
        approval: () => approvalOf('withdrawal.approve', { targetId: w.id }),
      };
    },

    'user.adjust': async () => {
      const u = await mkUser('adj');
      const opRef = `t12-adj-${crypto.randomUUID()}`;
      const before = await balanceOf(u.id);
      return {
        submit: () => call(submitter.token, '/api/admin/users', {
          action: 'adjust', userId: u.id, currency: 'USD', amount: '12.34', opRef, reason: 'T12 审批接线行为用例',
        }),
        effect: async () => {
          const now = await balanceOf(u.id);
          return [now !== before, `余额 ${before} → ${now}(分)`];
        },
        approval: () => approvalOf('user.adjust', { targetId: u.id }),
      };
    },

    'deposit.manualCredit': async () => {
      const u = await mkUser('mc');
      const address = `0x${hex(20)}`;
      await prisma.depositAddress.create({
        data: { tenantId, userId: u.id, family: 'EVM', address, derivationIndex: 992_000 + Math.floor(Math.random() * 7000), watchUntil: new Date(Date.now() + 86_400_000) },
      });
      const txHash = `0x${hex(32)}`;
      const before = await balanceOf(u.id);
      return {
        submit: () => call(submitter.token, '/api/admin/deposits/manual-credit', {
          network: NETWORK, txHash, toAddress: address, amount: '5', reason: 'T12 审批接线行为用例:扫链漏了',
        }),
        effect: async () => {
          const now = await balanceOf(u.id);
          return [now !== before, `余额 ${before} → ${now}(分)`];
        },
        // 手工补记的审批单没有目标 id,按提交时固化的哈希找
        approval: () => approvalOf('deposit.manualCredit', { payload: { path: ['txHash'], equals: txHash } }),
      };
    },

    'promo.activate': async () => {
      const rule = await prisma.promoRule.create({
        data: {
          tenantId, spec: PROMO_SPEC, triggerKind: 'EVENT', version: 1, contentHash: contentHashOf(PROMO_SPEC),
          source: 'MIGRATION', status: 'DRAFT', priority: 100, minEventVersion: 2, displayName: `T12 活动 ${++seq}`, visible: false,
        },
      });
      await setPromoRuleBudget(tenantId, rule.id, null); // 不配预算启不了(fail-closed 资金闸),这里测的不是那道闸
      return {
        submit: () => call(submitter.token, `/api/admin/promo-rules/${rule.id}`, { action: 'transition', to: 'ACTIVE' }),
        effect: async () => {
          const row = await prisma.promoRule.findUniqueOrThrow({ where: { id: rule.id } });
          return [row.status === 'ACTIVE', `活动状态 ${row.status}`];
        },
        approval: () => approvalOf('promo.activate', { targetId: rule.id }),
      };
    },

    // 活动发放审核(批 3):申请单由「周期结算算出名单」落下(这里直接造一张待处理的),运营点「批准发放」提交进闸,
    // 另一个人批准后才真的发钱。效果 = 玩家余额变化;闸开时(提交之后)余额必须没动。
    'promo.applicationApprove': async () => {
      const u = await mkUser('pa');
      const spec = {
        trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
        window: { startsAt: null, endsAt: null },
        conditions: [],
        actions: [{ type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent: 10, capCents: '1000000' }, params: {} }],
        limits: {},
        budgetRef: { kind: 'rule', mode: 'strict' },
      };
      const rule = await prisma.promoRule.create({
        data: {
          tenantId, spec, triggerKind: 'SWEEP', version: 1, contentHash: contentHashOf(spec),
          source: 'MIGRATION', status: 'ACTIVE', priority: 100, minEventVersion: 2, displayName: `T12 发放审核 ${++seq}`, visible: false,
        },
      });
      await setPromoRuleBudget(tenantId, rule.id, null);
      // 周期键由产品自己的函数按本租户时区算,不手写格式:认不出的键会被拒发(`applicationWindowRefusal`,fail-closed)。
      // 每次调用都是新玩家 + 新规则,所以同一期的几张申请单 `sourceRef` / `activeKey` 仍互不冲突。
      const tenantRow = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
      const periodKey = previousPeriodTz('WEEKLY', new Date(), tenantTzOffsetMin(tenantRow)).key;
      const sourceRef = `${periodKey}:${u.id}`;
      const app = await prisma.promoApplication.create({
        data: {
          tenantId, userId: u.id, ruleId: rule.id, origin: 'SYSTEM', status: 'PENDING', sourceRef, periodKey,
          amountCents: 800n, basisCents: 8000n, ruleVersion: 1, ruleContentHash: rule.contentHash, activeKey: sourceRef,
        },
      });
      const before = await balanceOf(u.id);
      return {
        submit: () => call(submitter.token, '/api/admin/promo-applications', { action: 'submit', id: app.id }),
        effect: async () => {
          const now = await balanceOf(u.id);
          return [now !== before, `余额 ${before} → ${now}(分)`];
        },
        // 这条路由的响应约定是 `submitted: true`(不是别的动作统一的 `pending: true`)
        pendingFlag: (r) => dataOf(r).submitted === true,
        approval: () => approvalOf('promo.applicationApprove', { targetId: app.id }),
      };
    },

    // 放松管控(T13b):提交 = 一次**含放松项**的配置保存(把单笔调额上限调高)。
    // 闸开时那一项被还原成改前值、进审批单;批准后才真的写进配置;闸关时直接生效。
    'control.relax': async () => {
      const cfgNow = (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).config as Record<string, unknown>;
      const cur = Number(((cfgNow.adjustLimits ?? {}) as Record<string, unknown>).maxPerTxCents ?? 100_000);
      const target = cur + 1_000_000; // 调高 = 放松
      return {
        submit: () => call(submitter.token, '/api/admin/tenant', { adjustLimits: { maxPerTxCents: target } }, 'PUT'),
        effect: async () => {
          const cfg = (await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } })).config as Record<string, unknown>;
          const now = ((cfg.adjustLimits ?? {}) as Record<string, unknown>).maxPerTxCents;
          return [Number(now ?? 0) === target, `单笔调额上限 ${String(now ?? '未设')}(分),目标 ${target}`];
        },
        // **只找在途的那张**:这个动作的 targetId 恒为租户 id,不找状态的话闸关那一轮会捞到
        // 闸开那一轮批准完的那张 APPROVED 单,断言「不该产生审批单」当场假红。
        approval: () => prisma.approvalRequest.findFirst({
          where: { tenantId, actionKey: 'control.relax', status: { in: ['PENDING', 'EXECUTING'] } },
          orderBy: { createdAt: 'desc' }, select: { id: true, status: true },
        }),
        pendingFlag: (r) => (dataOf(r).pendingApproval ?? null) !== null,
      };
    },

    // 六合彩封盘后作废(T15):**固定开启** —— 总开关关着也要另一名 `lottery.review` 批。
    // 造一期「已封盘、有一张注单」的期次,提交走开奖管理页那条真实路由(`voidRequest`),
    // 业务效果 = 期次变「已作废」且本金退回。
    'lottery.void': async () => {
      const u = await mkUser('lot');
      await fund(u.id, 10_000n);
      const issue = `T15-${stamp}-${++seq}`;
      const draw = await prisma.lotteryDraw.create({
        data: {
          tenantId, lotteryCode: 'hk6', issue, status: 'CLOSED',
          closeAt: new Date(Date.now() - 60_000), drawDate: '2026-09-01', reviewersRequired: 1,
        },
      });
      const before = await balanceOf(u.id);
      await prisma.$transaction(async (tx) => {
        const ua = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId: u.id });
        const ha = await getOrCreateAccount(tx, { tenantId, type: 'HOUSE', currency: 'USD' });
        await postJournal(tx, {
          repeatable: 'e2e-approval-wiring-http 测试夹具:六合彩下注的钱,脚本要能反复重跑',
          tenantId, type: 'BET', metadata: { reason: 'e2e-t15' },
          postings: [{ account: ua, amount: -1_000n }, { account: ha, amount: 1_000n }],
        });
        await tx.lotteryBet.create({
          data: {
            tenantId, userId: u.id, drawId: draw.id, play: 'tema', option: '07', oddsMilli: 48_995,
            amountCents: 1_000n, status: 'PENDING',
          },
        });
      });
      const staked = await balanceOf(u.id);
      return {
        submit: () => call(submitter.token, `/api/admin/lottery/draws/${draw.id}`, {
          action: 'voidRequest', reason: 'T15 审批接线行为用例:官方公告本期延期开奖',
        }),
        effect: async () => {
          const row = await prisma.lotteryDraw.findUniqueOrThrow({ where: { id: draw.id } });
          const now = await balanceOf(u.id);
          return [row.status === 'VOIDED' && now === before, `期次 ${row.status} · 余额 ${staked} → ${now}(分)`];
        },
        approval: () => approvalOf('lottery.void', { targetId: draw.id }),
      };
    },

    // 差错单复核关闭(T30):**固定开启** —— 「登记为商户出金」不论金额一律要复核,不看总开关。
    // 造一张 `balance_down`(余额异常下降)的差错单,走新挂的最小路由(`closeWithReview` 的唯一
    // HTTP 挂线,详情页是 T4 的范围)提交「登记为商户出金」;业务效果 = 差错单状态变 `CLOSED`。
    'recon.exceptionClose': async () => {
      const opened = await openOrRecur({
        tenantId, source: 'SYSTEM', dimension: 'D06', kind: 'balance_down',
        dedupeKey: `t12-recon-${stamp}-${++seq}`, oursSnapshot: {}, theirsSnapshot: {},
        diffMinor: 500n, diffUsdCents: 500n, diffUnit: 'USD', actor: null, actorLabel: '系统',
      });
      const exceptionId = opened.exception.id;
      return {
        submit: () => call(submitter.token, `/api/admin/reconciliation/exceptions/${exceptionId}/close`, {
          reason: 'REGISTERED_MERCHANT_WITHDRAWAL', note: 'T12 审批接线行为用例:商户走既有出款通道提现导致余额下降',
        }),
        effect: async () => {
          const row = await prisma.reconException.findUniqueOrThrow({ where: { id: exceptionId } });
          return [row.status === 'CLOSED', `差错单状态 ${row.status}`];
        },
        approval: () => approvalOf('recon.exceptionClose', { targetId: exceptionId }),
      };
    },

    // 商户出金登记(T10e):**固定开启**。每轮一个新出金单号,走真实登记路由提交;业务效果 = 登记行已生效。
    'recon.merchantWithdrawalRegister': async () => {
      const ref = `t12-mw-${stamp}-${++seq}`;
      const findRow = () => prisma.merchantWithdrawalRegistration.findFirst({ where: { tenantId, externalRef: ref }, orderBy: { createdAt: 'desc' } });
      return {
        submit: () => call(submitter.token, '/api/admin/reconciliation/fiat/merchant-withdrawals', {
          channel: 'sgpay', amount: '5.00', currency: 'CNY', withdrawnAt: new Date(Date.now() - 60_000).toISOString(),
          externalRef: ref, note: 'T12 审批接线行为用例',
        }),
        effect: async () => {
          const row = await findRow();
          return [row?.status === 'CONFIRMED', `登记状态 ${row?.status ?? '(无)'}`];
        },
        approval: async () => {
          const row = await findRow();
          return row ? approvalOf('recon.merchantWithdrawalRegister', { targetId: row.id }) : null;
        },
      };
    },

    // 不明来款认领(T12a):造一张 D01 不明来款单(快照 = 链上转入国库 5 USDC),走真实认领路由选玩家提交;
    // 业务效果 = 玩家余额变了(钱真的入了)。金额在上限之下,所以跟总开关走。
    'recon.inflowClaim': async () => {
      const u = await mkUser('claim');
      const txHash = `0x${hex(32)}`;
      const token = networkConfig(NETWORK).tokens[0];
      const opened = await openOrRecur({
        tenantId, source: 'SYSTEM', dimension: 'D01', kind: 'unidentified_inflow',
        dedupeKey: `D01:unidentified_inflow:${NETWORK}:${txHash}:0`, oursSnapshot: {},
        theirsSnapshot: {
          network: NETWORK, factKey: `${txHash}:0`, txHash, logIndex: 0, from: `0x${hex(20)}`, to: `0x${hex(20)}`,
          valueBaseUnits: '5000000', tokenSymbol: token.symbol, tokenContract: token.contract, decimals: token.decimals,
        },
        diffMinor: 5_000_000n, diffUsdCents: 500n, diffUnit: token.symbol, chainRef: txHash, actor: null, actorLabel: '系统',
      });
      const exceptionId = opened.exception.id;
      const before = await balanceOf(u.id);
      return {
        submit: () => call(submitter.token, `/api/admin/reconciliation/exceptions/${exceptionId}/claim-inflow`, {
          userId: u.id, reason: 'T12 审批接线行为用例:玩家转错到国库地址',
        }),
        effect: async () => {
          const now = await balanceOf(u.id);
          return [now !== before, `余额 ${before} → ${now}(分)`];
        },
        approval: () => approvalOf('recon.inflowClaim', { targetId: txHash }),
      };
    },
  };
  assert.deepEqual([...Object.keys(SCENARIOS)].sort(), [...APPROVAL_ACTION_KEYS].sort(), '场景表与审批注册表不一致');
  assert.deepEqual([...COVERED_APPROVAL_ACTIONS].sort(), [...APPROVAL_ACTION_KEYS].sort(), '覆盖清单与审批注册表不一致');

  // ── 「放松管控」的另外两个提交来源(T13c):六合彩模板赔率 · 托管国库地址 ──────────────
  // 上面那张表覆盖的是**动作**(`control.relax` 走的是租户配置那条入口)。这两条是另外的路由,
  // 各自接一次闸 —— 漏接的表现是「一个人就把赔率调高了 / 把国库地址换了」,而审批列表看起来一切正常。
  const RELAX_SOURCES: Record<string, () => Promise<Case>> = {
    lottery: async () => {
      const row = await prisma.lotteryConfig.findUnique({ where: { tenantId_lotteryCode: { tenantId, lotteryCode: 'hk6' } } });
      const cur = Number(((row?.plays ?? {}) as Record<string, { odds?: Record<string, number> }>).tema?.odds?.['01'] ?? 48995);
      const target = cur + 1_000; // 赔率调高 = 放松
      return {
        submit: () => call(submitter.token, '/api/admin/lottery', { plays: { tema: { enabled: true, odds: { '01': target }, minCents: 100, maxCents: 100_000, maxOptionCents: 0 } } }, 'PUT'),
        effect: async () => {
          const r = await prisma.lotteryConfig.findUnique({ where: { tenantId_lotteryCode: { tenantId, lotteryCode: 'hk6' } } });
          const now = ((r?.plays ?? {}) as Record<string, { odds?: Record<string, number> }>).tema?.odds?.['01'];
          return [Number(now ?? 0) === target, `特码 01 赔率毫值 ${String(now ?? '未设')},目标 ${target}`];
        },
        approval: () => prisma.approvalRequest.findFirst({
          where: { tenantId, actionKey: 'control.relax', status: { in: ['PENDING', 'EXECUTING'] } },
          orderBy: { createdAt: 'desc' }, select: { id: true, status: true },
        }),
        pendingFlag: (r) => (dataOf(r).pendingApproval ?? null) !== null,
      };
    },
    custody: async () => {
      const addr = `0x${hex(20)}`; // 每轮一个新地址:国库是整组替换语义,「任何变化」都算放松
      return {
        submit: () => call(submitter.token, '/api/admin/custody', { action: 'setTreasury', family: 'EVM', addresses: [addr] }, 'PUT'),
        effect: async () => {
          const t = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
          const evm = (((t.config as Record<string, unknown>)?.custody as { treasury?: { evm?: string[] } } | undefined)?.treasury?.evm ?? []);
          return [evm.some((a) => a.toLowerCase() === addr.toLowerCase()), `国库(EVM)现有 ${evm.length} 个地址,本次要登记 ${addr}`];
        },
        approval: () => prisma.approvalRequest.findFirst({
          where: { tenantId, actionKey: 'control.relax', status: { in: ['PENDING', 'EXECUTING'] } },
          orderBy: { createdAt: 'desc' }, select: { id: true, status: true },
        }),
        pendingFlag: (r) => (dataOf(r).pendingApproval ?? null) !== null,
      };
    },
  };
  assert.deepEqual([...Object.keys(RELAX_SOURCES)].sort(), [...COVERED_RELAX_SOURCES].sort(), '放松管控来源的场景表与覆盖清单不一致');

  const setGate = async (enabled: boolean) => {
    await updateTenantConfig(tenantId, (cfg) => {
      cfg.approvals = { enabled, required: Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1])) };
    });
    await sleep(2600); // 服务实例的租户配置缓存 ≤2s 重载
  };

  // ══ 闸开:提交后效果没发生、审批单在 ═══════════════════════════════════════════════════════
  console.log('闸开');
  await setGate(true);
  const pending = new Map<ApprovalActionKey, { c: Case; approvalId: string }>();
  for (const key of APPROVAL_ACTION_KEYS) {
    const c = await SCENARIOS[key]();
    const r = await c.submit();
    const [happened, state] = await c.effect();
    // 先判「效果有没有发生」—— 拆掉提交点的 requireApproval,两样同时红,先说更要紧的那句
    check(key, '闸开', !happened, `提交后业务效果没发生(${state})`,
      `闸开时效果已发生(${state});提交返回 ${r.status} ${errOf(r)}`);
    const isPending = c.pendingFlag ?? ((x: Resp) => dataOf(x).pending === true);
    check(key, '闸开', r.status === 200 && isPending(r), `提交的响应说了「已转审批」`,
      `闸开时提交应在响应里说明转审批了(实得 ${r.status} ${JSON.stringify(r.body).slice(0, 160)})`);
    const a = await c.approval();
    check(key, '闸开', a !== null && a.status === 'PENDING', '审批单存在且待批',
      `闸开后审批单应存在且待批(实得 ${a ? a.status : '没有审批单'})`);
    pending.set(key, { c, approvalId: a!.id });
  }

  // ══ 批准:另一名操作员走真实审批接口 ═══════════════════════════════════════════════════════
  console.log('批准');
  for (const key of APPROVAL_ACTION_KEYS) {
    const { c, approvalId } = pending.get(key)!;
    const r = await call(approverFor(key).token, '/api/admin/approvals', { action: 'approve', id: approvalId });
    check(key, '批准', r.status === 200, '另一名操作员走审批接口批准成功',
      `另一名操作员批准应成功(实得 ${r.status} ${errOf(r)})`);
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } });
    check(key, '批准', row.status === 'APPROVED', '审批单状态 APPROVED',
      `批准后审批单应为 APPROVED 而不是 ${row.status}${row.failReason ? `(${row.failReason})` : ''}`);
    const [happened, state] = await c.effect();
    check(key, '批准', happened, `业务效果按预期发生(${state})`, `批准后业务效果应发生(${state})`);
  }

  // ══ 闸关:同一提交点直接生效 ═════════════════════════════════════════════════════════════
  console.log('闸关');
  await setGate(false);
  const approvalsBefore = await prisma.approvalRequest.count({ where: { tenantId } });
  // 固定开启的那几类在这一段**反着断**:总开关关着仍然转审批。它们会各自多出一张审批单,
  // 所以下面那条「数量不该变」要把它们算进去(写成固定数字的话,加一个固定开启的动作就会假红)。
  let alwaysOnExtra = 0;
  for (const key of APPROVAL_ACTION_KEYS) {
    const c = await SCENARIOS[key]();
    const r = await c.submit();
    const isPendingOff = c.pendingFlag ?? ((x: Resp) => dataOf(x).pending === true);
    if (isAlwaysOnAction(key)) {
      // ── 固定开启:总开关关着**照样**要另一个人批 ─────────────────────────────
      // 这一条是它与其余动作**相反**的那一半。拆掉 `requiredFor` 里那个下限,这里当场红。
      const [happenedOff, stateOff] = await c.effect();
      check(key, '闸关', !happenedOff, `总开关关着,提交后业务效果仍然没发生(固定开启)(${stateOff})`,
        `固定开启的动作在总开关关着时直接执行了(${stateOff});提交返回 ${r.status} ${errOf(r)}`);
      check(key, '闸关', r.status === 200 && isPendingOff(r), '总开关关着,提交仍然说了「已转审批」',
        `固定开启的动作在总开关关着时应仍然转审批(实得 ${r.status} ${JSON.stringify(r.body).slice(0, 160)})`);
      const aOff = await c.approval();
      check(key, '闸关', aOff !== null && aOff.status === 'PENDING', '总开关关着仍然建了审批单且待批',
        `固定开启的动作在总开关关着时应仍然有待批的审批单(实得 ${aOff ? aOff.status : '没有审批单'})`);
      // 批准后执行(PRD §4 验收 1:总开关关着时批准后整期退款)。
      const apOff = await call(approverFor(key).token, '/api/admin/approvals', { action: 'approve', id: aOff!.id });
      check(key, '批准', apOff.status === 200, '总开关关着时,批准这一类同样走得通',
        `总开关关着时批准应成功(实得 ${apOff.status} ${errOf(apOff)})`);
      const [doneOff, stateOff2] = await c.effect();
      check(key, '批准', doneOff, `总开关关着时批准后业务效果照样发生(${stateOff2})`,
        `总开关关着时批准后业务效果应发生(${stateOff2})`);
      alwaysOnExtra++;
      continue;
    }
    check(key, '闸关', r.status === 200 && !isPendingOff(r), '提交直接执行,不转审批',
      `闸关时提交应直接执行,不转审批(实得 ${r.status} ${JSON.stringify(r.body).slice(0, 160)})`);
    const [happened, state] = await c.effect();
    check(key, '闸关', happened, `业务效果直接发生(${state})`, `闸关时业务效果应直接发生(${state})`);
    check(key, '闸关', (await c.approval()) === null, '没有产生审批单', '闸关时不应产生审批单');
  }
  assert.ok(alwaysOnExtra > 0, '一个固定开启的动作都没跑到 —— 那一支的断言全部空转了');
  assert.equal(await prisma.approvalRequest.count({ where: { tenantId } }), approvalsBefore + alwaysOnExtra,
    '闸关后审批单数量只许多出固定开启的那几张');

  // 不许合成「至少一个动作过了」:六个动作每一态都真的跑过
  for (const key of APPROVAL_ACTION_KEYS) {
    const got = ran.get(key);
    for (const p of ['闸开', '批准', '闸关'] as const) assert.ok(got?.has(p), `[${key}|${p}] 这一态没有任何断言跑到`);
  }

  // ══ 「放松管控」的另外两个提交来源,同样跑三态 ══════════════════════════════════════
  // **逐个来源跑完整三态**(不是「跑一遍任选一个」):漏接闸的那条入口,只有它自己那一组会红。
  const ranSrc = new Map<string, Set<Phase>>();
  const checkSrc = (src: string, phase: Phase, cond: unknown, ok: string, fail: string): void => {
    const set = ranSrc.get(src) ?? new Set<Phase>();
    set.add(phase);
    ranSrc.set(src, set);
    if (!cond) throw new Error(`[relax:${src}|${phase}] ${fail}`);
    console.log(`  ✓ [relax:${src}|${phase}] ${ok}`);
  };
  for (const src of COVERED_RELAX_SOURCES) {
    console.log(`放松管控来源:${src}`);
    await setGate(true);
    const c = await RELAX_SOURCES[src]();
    const r = await c.submit();
    const [happened, state] = await c.effect();
    checkSrc(src, '闸开', !happened, `提交后效果没发生(${state})`, `闸开时效果已发生(${state});提交返回 ${r.status} ${errOf(r)}`);
    checkSrc(src, '闸开', r.status === 200 && c.pendingFlag!(r), '提交的响应说了「已转审批」',
      `闸开时提交应在响应里说明转审批了(实得 ${r.status} ${JSON.stringify(r.body).slice(0, 200)})`);
    const a = await c.approval();
    checkSrc(src, '闸开', a !== null && a.status === 'PENDING', '审批单存在且待批', `闸开后审批单应存在且待批(实得 ${a ? a.status : '没有审批单'})`);

    const ap = await call(approver.token, '/api/admin/approvals', { action: 'approve', id: a!.id });
    checkSrc(src, '批准', ap.status === 200, '另一名操作员走审批接口批准成功', `批准应成功(实得 ${ap.status} ${errOf(ap)})`);
    const row = await prisma.approvalRequest.findUniqueOrThrow({ where: { id: a!.id } });
    checkSrc(src, '批准', row.status === 'APPROVED', '审批单状态 APPROVED',
      `批准后应为 APPROVED 而不是 ${row.status}${row.failReason ? `(${row.failReason})` : ''}`);
    const [done, state2] = await c.effect();
    checkSrc(src, '批准', done, `业务效果按预期发生(${state2})`, `批准后业务效果应发生(${state2})`);

    await setGate(false);
    const c2 = await RELAX_SOURCES[src]();
    const r2 = await c2.submit();
    checkSrc(src, '闸关', r2.status === 200 && !c2.pendingFlag!(r2), '提交直接生效,不转审批',
      `闸关时提交应直接生效(实得 ${r2.status} ${JSON.stringify(r2.body).slice(0, 200)})`);
    const [done2, state3] = await c2.effect();
    checkSrc(src, '闸关', done2, `业务效果直接发生(${state3})`, `闸关时业务效果应直接发生(${state3})`);
    checkSrc(src, '闸关', (await c2.approval()) === null, '没有产生审批单', '闸关时不应产生审批单');
  }
  for (const src of COVERED_RELAX_SOURCES) {
    const got = ranSrc.get(src);
    for (const p of ['闸开', '批准', '闸关'] as const) assert.ok(got?.has(p), `[relax:${src}|${p}] 这一态没有任何断言跑到`);
  }
  console.log(`\n✅ 审批闸接线行为用例通过(${APPROVAL_ACTION_KEYS.length} 个动作 + ${COVERED_RELAX_SOURCES.length} 个放松来源 × 闸开 / 批准 / 闸关 三态)`);
}

runE2E(main, 'T12 审批接线行为用例');
