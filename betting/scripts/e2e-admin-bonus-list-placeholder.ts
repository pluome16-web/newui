// 后台「奖金逐笔记录」不再列出周期结算现金的占位行 · HTTP 层 E2E(betting_test 专用)。
// X4(任务卡 `docs/campaigns/2026-12-19-new-ui-v2/task-X4-后台奖金逐笔记录排除现金返现占位行.md`;
// PO 台账 D-693 Q5 A「只改后台逐笔记录」· D-696 Q8 A「独立的『奖金发放记录』页一起去掉」)。
//
// ── 这条用例守的是什么 ────────────────────────────────────────────────────
// 周期结算现金档(亏损返现 / 救援金 / 累计存款阶梯)每发一笔现金,除了真正的现金记录(`RewardGrant`),
// 还写一行占位 `BonusGrant`(`sourceType='cashback'`、`COMPLETED`、`ruleId` 非空,#231 的跨路径幂等锚)。
// 后台逐笔列表(`GET /api/admin/bonus-grants`,下钻抽屉带 `?ruleId=`、独立页不带)曾把它当成一条
// 「已转入」的奖金列出来 —— 抽屉上方总览 0 笔、下面列表 1 条。口径(D-688 / X2 同一条):
// `sourceType='cashback'` 且 `ruleId` 非空的行是占位锚,不是锁定奖金;旧 Campaign 时代没有 `ruleId` 的照常列出。
//
// 发放**经真实入口** `runSweepExecutorForTenant`(占位行只有真实入口写得出来;夹具照 `e2e-promo-report-single-count.ts`)。
// 断言按落点分开(纪律 ②⁷):列表 / 总数 / 独立页 / 每种该在的行 / 搜索 / 鉴权 / 隔离各自一条,证伪拆哪处只红哪处。
//
// 另有「真值表」一段:同一条判别有两种写法(报表的 SQL 片段 `LOCKED_GRANT_ROWS`、列表的 Prisma 片段
// `LOCKED_GRANT_WHERE`,`src/lib/promoGrantSql.ts`),六种组合各造一行,两种写法选出的行集合必须相同。
//
// 前置:一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(`scripts/test-rewards.mjs` 的 httpSteps 会替你起)。
//   BASE_URL=http://localhost:3101 npx tsx scripts/e2e-admin-bonus-list-placeholder.ts
// 会话程序化签发(与 `e2e-reason-required-http.ts` 同一手法):插一行 OperatorSession(token 的 sha256),不涉及密码。

import crypto from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { contentHashOf } from '../src/lib/promoRules';
import { runSweepExecutorForTenant, emptySweepExecSummary } from '../src/lib/promoSweepExecutor';
import { LOCKED_GRANT_ROWS, LOCKED_GRANT_WHERE } from '../src/lib/promoGrantSql';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant, onCleanup, countTenantRows } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const COOKIE = 'bs_admin_session';
const H = 3_600_000;
const DAY = 24 * H;

let failed = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failed++; process.exitCode = 1; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}
/** 前置条件不成立时后面的断言没有意义 —— 直接中止(runE2E 照样清夹具)。 */
function must(label: string, cond: boolean, extra = ''): asserts cond {
  if (!cond) throw new Error(`前置条件不成立:${label}${extra ? ` — ${extra}` : ''}`);
  console.log(`· ${label}${extra ? ` — ${extra}` : ''}`);
}
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

const sweepSpec = (cash: boolean, percent: number) => ({
  trigger: { kind: 'sweep', population: 'netLoss', period: 'WEEKLY' },
  window: { startsAt: null, endsAt: null },
  conditions: [],
  actions: [cash
    ? { type: 'creditCash', amount: { kind: 'percentOf', of: 'event.usdCents', percent, capCents: '1000000' }, params: {} }
    : { type: 'grantLockedBonus', amount: { kind: 'percentOf', of: 'event.usdCents', percent, capCents: '1000000' },
        params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
});

interface ListBody { ok: boolean; error?: string; data?: { grants: { id: string; sourceName: string | null }[]; total: number } }

async function main() {
  const ping = await fetch(`${BASE}/admin/login`, { redirect: 'manual' }).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const now = new Date();
  const slug = `e2e-x4-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenantIds: string[] = [];
  // 回查残留:先登记 → 最后跑(后登记的先跑),在租户被清掉之后数一遍。
  onCleanup('回查夹具残留', async () => {
    if (tenantIds.length === 0) return;
    const left = (await countTenantRows(tenantIds)).filter((r) => r.count > 0);
    const tenantRows = await prisma.tenant.count({ where: { id: { in: tenantIds } } });
    const ops = await prisma.operator.count({ where: { email: { startsWith: slug } } });
    console.log(`回查:租户 ${slug}(${tenantIds.length} 个)残留 ${left.length} 张表有行、租户行 ${tenantRows} 条、操作员 ${ops} 个${left.length ? `(${left.map((r) => `${r.model}=${r.count}`).join(', ')})` : ''}`);
    if (left.length > 0 || tenantRows > 0 || ops > 0) process.exitCode = 1;
  });
  const mkTenant = async (suffix: string, name: string) => {
    const t = await prisma.tenant.create({ data: { slug: `${slug}${suffix}`, name, config: {} } });
    tenantIds.push(t.id);
    trackTenant(t.id);
    return t;
  };
  const t = await mkTenant('', 'X4 bonus list placeholder');
  const other = await mkTenant('-other', 'X4 other tenant');
  const tt = await mkTenant('-tt', 'X4 truth table');

  const seedOperator = async (tenantId: string, perms: string[], tag: string) => {
    const role = await prisma.adminRole.create({ data: { tenantId, name: `${slug}-${tag}`, permissions: perms } });
    const op = await prisma.operator.create({ data: {
      tenantId, email: `${slug}-${tag}@e2e.local`, passwordHash: 'x'.repeat(60), name: `X4 ${tag}`, roleId: role.id, isSuper: false,
      twoFactorEnabled: true,
    } });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + H) } });
    return token;
  };
  const mk = await seedOperator(t.id, ['marketing.manage'], 'mk');
  const noPerm = await seedOperator(t.id, ['audit.view'], 'noperm');
  const otherMk = await seedOperator(other.id, ['marketing.manage'], 'othermk');

  const list = async (token: string | null, qs: Record<string, string>) => {
    const res = await fetch(`${BASE}/api/admin/bonus-grants?${new URLSearchParams({ pageSize: '100', ...qs }).toString()}`, {
      headers: token ? { cookie: `${COOKIE}=${token}` } : {},
    });
    return { status: res.status, body: (await res.json()) as ListBody };
  };

  // ══ 夹具:经真实入口发一期周期结算(先锁定奖金档、再现金档,同一期)═══════════════
  const me = await prisma.user.create({ data: { tenantId: t.id, username: `${slug}-me`, passwordHash: 'x'.repeat(60) } });
  await prisma.gameRound.create({ data: {
    tenantId: t.id, userId: me.id, game: 'dice', currency: 'USD', betAmount: 60_000n, payoutAmount: 10_000n,
    serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1, result: {}, createdAt: new Date(now.getTime() - 7 * DAY),
  } });
  const mkRule = async (tenantId: string, name: string, cash: boolean, percent: number, status: 'ACTIVE' | 'PAUSED') => {
    const spec = sweepSpec(cash, percent);
    const rule = await prisma.promoRule.create({ data: {
      tenantId, spec, triggerKind: 'SWEEP', version: 1, contentHash: contentHashOf(spec), source: 'OPERATOR',
      status, priority: 100, minEventVersion: 1, sourceCampaignId: null, displayName: name, visible: false,
    } });
    await prisma.rewardBudget.create({ data: { tenantId, scopeKey: `promo:${rule.id}`, currency: 'USD', budgetCents: null, grantedCents: 0n } });
    return rule;
  };
  // 规则名刻意不含「亏损返现」:④ 要证明的是「按来源档搜只出旧时代那行」,规则名命中另由 ④′ 单独钉。
  const CASH_RULE_NAME = `X4现金档规则${Date.now() % 1_000_000}`;
  const ctl = await mkRule(t.id, 'X4 对照 · 锁定奖金 10%', false, 10, 'ACTIVE');
  const exp = await mkRule(t.id, CASH_RULE_NAME, true, 7, 'PAUSED');

  const sCtl = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, sCtl);
  must('对照组:执行器发出 1 笔锁定奖金', sCtl.granted === 1 && sCtl.failed === 0, `granted=${sCtl.granted} failed=${sCtl.failed} firstError=${sCtl.firstError ?? '-'}`);
  const lockedPromo = await prisma.bonusGrant.findFirst({ where: { tenantId: t.id, userId: me.id, ruleId: ctl.id } });
  must('对照组:普通锁定奖金在库里(ACTIVE / sourceType=promo / ruleId 非空)',
    lockedPromo !== null && lockedPromo.status === 'ACTIVE' && lockedPromo.sourceType === 'promo',
    lockedPromo ? `${lockedPromo.status} ${lockedPromo.sourceType}` : '没有');

  await prisma.promoRule.update({ where: { id: ctl.id }, data: { status: 'PAUSED' } });
  await prisma.promoRule.update({ where: { id: exp.id }, data: { status: 'ACTIVE' } });
  const sExp = emptySweepExecSummary();
  await runSweepExecutorForTenant(t.id, now, sExp);
  must('实验组:执行器发出 1 笔现金', sExp.granted === 1 && sExp.failed === 0, `granted=${sExp.granted} failed=${sExp.failed} firstError=${sExp.firstError ?? '-'}`);
  const cash = await prisma.rewardGrant.findFirstOrThrow({ where: { tenantId: t.id, ruleId: exp.id, userId: me.id } });
  must('实验组:发的是现金 3500(净亏 50000 × 7%)', cash.primitive === 'creditCash.grant' && cash.amountCents === 3_500n, `${cash.primitive} ${cash.amountCents}`);
  const anchor = await prisma.bonusGrant.findFirst({ where: { tenantId: t.id, userId: me.id, ruleId: exp.id } });
  must('实验组:占位 BonusGrant 在库里(COMPLETED / sourceType=cashback / ruleId 非空)',
    anchor !== null && anchor.status === 'COMPLETED' && anchor.sourceType === 'cashback',
    anchor ? `${anchor.status} ${anchor.sourceType}` : '没有');

  // 对照行:sourceType 为空的活动锁定奖金(F3 的落点)+ 旧 Campaign 时代 ruleId 为空的 cashback 行(F2 的落点)。
  const exp7 = new Date(now.getTime() + 7 * DAY);
  const lockedNull = await prisma.bonusGrant.create({ data: {
    tenantId: t.id, userId: me.id, currency: 'USD', amountCents: 700n, wageringRequiredCents: 2_100n, status: 'ACTIVE',
    sourceType: null, ruleId: ctl.id, expiresAt: exp7,
  } });
  const legacy = await prisma.bonusGrant.create({ data: {
    tenantId: t.id, userId: me.id, currency: 'USD', amountCents: 900n, wageringRequiredCents: 0n, convertedCents: 900n,
    status: 'COMPLETED', sourceType: 'cashback', ruleId: null, campaignId: null, expiresAt: now, completedAt: now,
  } });

  // ══ ① 下钻抽屉(带 ruleId)══════════════════════════════════════════════
  const drill = await list(mk, { ruleId: exp.id });
  must('下钻:接口 200', drill.status === 200 && drill.body.ok === true, `${drill.status} ${drill.body.error ?? ''}`);
  const dIds = drill.body.data!.grants.map((g) => g.id);
  check('① 下钻(带 ruleId):占位行不在列表里',
    !dIds.includes(anchor.id),
    dIds.includes(anchor.id) ? '占位行出现在逐笔记录里(现金档那笔被当成一条「已转入」的锁定奖金列出)' : `列表 ${dIds.length} 条`);
  check('①′ 下钻(带 ruleId):总数 = 列表条数',
    drill.body.data!.total === dIds.length,
    `总数 ${drill.body.data!.total} · 列表 ${dIds.length} 条${drill.body.data!.total !== dIds.length ? ' —— 页脚条数与列表对不上(总数与列表没共用同一个筛选)' : ''}`);

  // ══ ② 独立「奖金发放记录」页(不带 ruleId)══════════════════════════════
  const page = await list(mk, {});
  must('独立页:接口 200', page.status === 200 && page.body.ok === true, `${page.status} ${page.body.error ?? ''}`);
  const pIds = page.body.data!.grants.map((g) => g.id);
  check('② 独立页(不带 ruleId):占位行不在列表里',
    !pIds.includes(anchor.id),
    pIds.includes(anchor.id) ? '占位行出现在逐笔记录里(独立页同样列出了现金档那笔)' : `列表 ${pIds.length} 条`);
  check('②′ 独立页:总数 = 列表条数', page.body.data!.total === pIds.length,
    `总数 ${page.body.data!.total} · 列表 ${pIds.length} 条`);

  // ══ ③ 该在的都在(每种一条,拆哪一支只红哪一条)════════════════════════
  check('③a 普通锁定奖金(执行器发的,sourceType=promo)在独立页列表里', pIds.includes(lockedPromo.id),
    pIds.includes(lockedPromo.id) ? '' : '真锁定奖金被一起排掉了');
  check('③b sourceType 为空的锁定奖金在独立页列表里', pIds.includes(lockedNull.id),
    pIds.includes(lockedNull.id) ? '' : 'sourceType 为空的真锁定奖金被排掉了(判别少了「sourceType 为空」那一支)');
  check('③c 旧 Campaign 时代 ruleId 为空的 cashback 行在独立页列表里(不补存量)', pIds.includes(legacy.id),
    pIds.includes(legacy.id) ? '' : '旧时代那行被排掉了(判别少了「ruleId 为空」那一支)');
  const dCtl = await list(mk, { ruleId: ctl.id });
  const cIds = dCtl.body.data?.grants.map((g) => g.id) ?? [];
  check('③d 对照规则的下钻:两笔锁定奖金都在、总数 2', cIds.includes(lockedPromo.id) && cIds.includes(lockedNull.id) && dCtl.body.data?.total === 2,
    `列表 ${cIds.length} 条 · 总数 ${dCtl.body.data?.total ?? '-'}`);

  // ══ ④ 搜索经同一个 where ═══════════════════════════════════════════════
  const s1 = await list(mk, { q: '亏损返现' });
  const s1Ids = s1.body.data?.grants.map((g) => g.id) ?? [];
  check('④ 搜「亏损返现」只出旧时代那一行', s1Ids.length === 1 && s1Ids[0] === legacy.id && s1.body.data?.total === 1,
    `命中 ${s1Ids.length} 条 · 总数 ${s1.body.data?.total ?? '-'}${s1Ids.includes(anchor.id) ? ' —— 占位行出现在搜索结果里' : ''}`);
  const s2 = await list(mk, { q: CASH_RULE_NAME });
  const s2Ids = s2.body.data?.grants.map((g) => g.id) ?? [];
  check('④′ 按现金档规则名搜:占位行不出现(搜索分支没绕开排除)', !s2Ids.includes(anchor.id) && s2.body.data?.total === 0,
    `命中 ${s2Ids.length} 条 · 总数 ${s2.body.data?.total ?? '-'}${s2Ids.includes(anchor.id) ? ' —— 占位行出现在逐笔记录的搜索结果里' : ''}`);

  // ══ ⑤ 谁看得到 ════════════════════════════════════════════════════════
  const anon = await list(null, {});
  check('⑤a 未登录 → 401', anon.status === 401 && anon.body.ok === false, `${anon.status}`);
  const forb = await list(noPerm, {});
  check('⑤b 无 marketing.manage 权限 → 403', forb.status === 403 && forb.body.ok === false, `${forb.status}`);
  const oDrill = await list(otherMk, { ruleId: ctl.id });
  const oPage = await list(otherMk, {});
  const mine = new Set([lockedPromo.id, lockedNull.id, legacy.id, anchor.id]);
  const leaked = [...(oDrill.body.data?.grants ?? []), ...(oPage.body.data?.grants ?? [])].filter((g) => mine.has(g.id));
  check('⑤c 别的租户:拿本租户的 ruleId 查 0 条,独立页也一条本租户的都看不到',
    oDrill.status === 200 && oPage.status === 200 && oDrill.body.data?.total === 0 && leaked.length === 0,
    `下钻 ${oDrill.status} 总数 ${oDrill.body.data?.total ?? '-'} · 漏出 ${leaked.length} 条`);

  // ══ 真值表:同一条判别的两种写法选出的行集合相同 ════════════════════════
  const ttUser = await prisma.user.create({ data: { tenantId: tt.id, username: `${slug}-tt`, passwordHash: 'x'.repeat(60) } });
  const ttRule = await mkRule(tt.id, 'X4 真值表规则', true, 1, 'PAUSED');
  const combos: { sourceType: string | null; ruleId: string | null; label: string }[] = [];
  for (const st of [null, 'cashback', 'deposit']) {
    for (const rid of [null, ttRule.id]) combos.push({ sourceType: st, ruleId: rid, label: `sourceType=${st ?? 'null'} × ruleId=${rid ? '非空' : 'null'}` });
  }
  const byId = new Map<string, string>();
  for (const c of combos) {
    const g = await prisma.bonusGrant.create({ data: {
      tenantId: tt.id, userId: ttUser.id, currency: 'USD', amountCents: 100n, wageringRequiredCents: 0n, status: 'COMPLETED',
      sourceType: c.sourceType, ruleId: c.ruleId, expiresAt: now,
    } });
    byId.set(g.id, c.label);
  }
  const viaPrisma = new Set((await prisma.bonusGrant.findMany({ where: { tenantId: tt.id, AND: [LOCKED_GRANT_WHERE] }, select: { id: true } })).map((r) => r.id));
  const viaSql = new Set((await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT g.id FROM "BonusGrant" g WHERE g."tenantId" = ${tt.id} AND ${LOCKED_GRANT_ROWS}`)).map((r) => r.id));
  const diff = [...byId.keys()].filter((id) => viaPrisma.has(id) !== viaSql.has(id)).map((id) => `${byId.get(id)}(Prisma ${viaPrisma.has(id) ? '选' : '不选'} / SQL ${viaSql.has(id) ? '选' : '不选'})`);
  check('真值表:六种组合,LOCKED_GRANT_WHERE 与 LOCKED_GRANT_ROWS 选出的行集合相同', diff.length === 0,
    diff.length ? `两种写法分叉:${diff.join(';')}` : `都选 ${viaSql.size} 行`);
  const excluded = [...byId.keys()].filter((id) => !viaSql.has(id)).map((id) => byId.get(id));
  check('真值表:只排掉 sourceType=cashback × ruleId=非空 那一种(SQL 口径源本身没漂)',
    excluded.length === 1 && excluded[0] === 'sourceType=cashback × ruleId=非空', `排掉:${excluded.join(';') || '无'}`);

  console.log(failed ? `\n后台奖金逐笔记录排除占位行 E2E:${failed} 条失败\n` : '\n后台奖金逐笔记录排除占位行 E2E:全部通过\n');
}

runE2E(main, '后台奖金逐笔记录排除占位行 E2E');
