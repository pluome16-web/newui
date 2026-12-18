// 行为型风控标记 = **案件累加**的行为验证 E2E(betting_test 专用)。
// 战役「风控与审计整改」批 2 · T22;PRD `docs/prd/2026-09-18-risk-case-model.md` §3.1 · §3.4。
//
// ── 为什么非要有这条 ────────────────────────────────────────────────────────
// 纯判定(`decideCaseWrite`)与接线(`test/riskCaseModel.test.ts`)都已经钉住了,而这两样
// 加起来**证明不了三件事**,它们各自的失败形态又都很安静:
//   ① **「什么都不写」到底有没有做到** —— 判定说 `skip`,而接线只能证明「调用了判定」;
//      真的写了库的话,页面上什么都看不出来(行数不变、严重度不变),只有出站事件与
//      数据库写入量在涨(PRD §3.1「写入节流」要防的正是这个)。这里用 `lastHitAt`
//      **仍然为空**当零写入的探针:只要那条更新语句跑过一次,它就不再是空的。
//   ② **并发下还是不是一个案件** —— advisory 锁 + 加锁后重读,串行跑永远看不出差别。
//   ③ **结案与命中撞在一起时,已结的案件会不会被复活** —— 需要把两条语句**交错**在
//      一个确定的顺序上(不是靠概率),见 ③′。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-risk-case.ts

import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';
import { runE2E, trackTenant } from './e2eCleanup';
import type { Tenant } from '@prisma/client';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

// ── 运维告警的外发桩(⑦ 用)────────────────────────────────────────────────
// 装在 import 目标模块**之前**:`opsAlert.ts` 用的是全局 fetch,模块加载时不捕获引用。
// 不打真实外网 —— 出站地址闸只放行 https 公网主机,而这里要验的是**消息体里有没有那个链接**。
const WEBHOOK = 'https://hooks.example.com/services/risk-case-e2e';
let sentAlerts: Array<Record<string, unknown>> = [];
globalThis.fetch = (async (_url: string, init?: RequestInit) => {
  sentAlerts.push(JSON.parse(String(init?.body ?? '{}')));
  return new Response('ok', { status: 200 });
}) as typeof fetch;
process.env.OPS_ALERT_WEBHOOK = WEBHOOK;
process.env.OPS_ALERT_FORMAT = 'json'; // json 档才把 href 原样放进消息体

const CUR = 'USD';
const usd = (n: number) => BigInt(Math.round(n * 100));
const MIN = 60_000;
const HOUR = 3_600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

async function main() {
  // 动态 import:桩与环境变量就位之后再加载(与 `scripts/e2e-ops-alert.ts` 同一写法)。
  const {
    evaluateBetRisk, evaluateMultiAccount, scanMultiAccount,
    raiseNegativeBalanceFlag, clearNegativeBalanceAlert, riskTypeLabel, RISK_RULE_DEFAULTS,
  } = await import('../src/lib/risk');
  const { noteUnanchoredCredit } = await import('../src/lib/unanchoredCredit');

  // 前置断言:阈值与用例假设一致(阈值被改了而用例照旧 = 用例在测一个不存在的世界)。
  check('前置:大额投注阈值 $100(下面 $150 = 中档、$600 = 高危)',
    RISK_RULE_DEFAULTS.largeBet.thresholdUsd === 100,
    String(RISK_RULE_DEFAULTS.largeBet.thresholdUsd));

  const stamp = Date.now();
  const mkTenant = async (suffix: string) => {
    const t = await prisma.tenant.create({ data: { slug: `e2e-t22-${suffix}-${stamp}`, name: `T22 案件累加 ${suffix}` } }) as Tenant;
    trackTenant(t.id);
    return t;
  };
  const tenant = await mkTenant('a');
  const other = await mkTenant('b');
  const mk = async (t: Tenant, name: string) =>
    prisma.user.create({ data: { tenantId: t.id, username: `e2e-t22-${name}-${stamp}`, passwordHash: 'x'.repeat(60) } });

  const rows = (userId: string, type: string) => prisma.riskFlag.findMany({
    where: { tenantId: { in: [tenant.id, other.id] }, userId, type },
    orderBy: { createdAt: 'asc' },
    select: { id: true, status: true, severity: true, lastHitAt: true, detail: true, resolution: true },
  });
  const openRows = async (userId: string, type: string) => (await rows(userId, type)).filter((r) => r.status === 'OPEN');
  const notes = (u: { username: string }, type: string) => prisma.notification.count({
    where: { audience: 'OPERATORS', body: { contains: `用户 ${u.username} 触发「${riskTypeLabel(type)}」` } },
  });
  /** 把案件的「最近一次命中」往回拨(节流按它判,空则回落 createdAt)。 */
  const ageCase = (userId: string, type: string, agoMs: number) => prisma.riskFlag.updateMany({
    where: { tenantId: tenant.id, userId, type, status: 'OPEN' },
    data: { lastHitAt: new Date(Date.now() - agoMs), createdAt: new Date(Date.now() - agoMs) },
  });

  // ══ ① 写入节流:窗内的同级命中**一个字都不写** ═════════════════════════════
  {
    const u = await mk(tenant, 'throttle');
    const hit = () => evaluateBetRisk({ tenant, userId: u.id, currency: CUR, betAmount: usd(150) });

    await hit();
    const after1 = await rows(u.id, 'large_bet');
    check('①第一次命中新开 1 个案件,且「最近一次命中」为空(新开时不写这一格)',
      after1.length === 1 && after1[0].lastHitAt === null && after1[0].severity === 'MEDIUM',
      JSON.stringify(after1.map((r) => ({ s: r.severity, h: r.lastHitAt }))));
    check('①第一次命中通知运营 1 次', (await notes(u, 'large_bet')) === 1);

    // 零写入的探针:再打 6 次,`lastHitAt` 必须**仍然为空** ——
    // 那条更新语句只要跑过一次它就有值了,所以这是「真的一个字没写」的机器判据。
    for (let i = 0; i < 6; i++) await hit();
    const after7 = await rows(u.id, 'large_bet');
    check('①节流窗内连打 6 次:没有新案件、没有任何写入(最近一次命中仍为空)、不再通知',
      after7.length === 1 && after7[0].lastHitAt === null && (await notes(u, 'large_bet')) === 1,
      `${after7.length} 行 · 最近一次=${after7[0]?.lastHitAt} · 通知 ${await notes(u, 'large_bet')}`);

    // 过窗:拨到 11 分钟前(不 sleep —— 等 10 分钟的用例没人会跑)
    await ageCase(u.id, 'large_bet', 11 * MIN);
    // 这一注**刻意是 $200 而不是 $150**(仍是中档,不触发升级)。数同类查出来的(T25,与 N3 同形):
    // 下面那条「覆盖写详情」原来断的是 detail 里出现 '150',而**新开那一笔本来就是 $150** ——
    // 覆盖与不覆盖写回去的内容逐字节相同,断言走到了也显不出差异(纪律 ②⁶),拆掉覆盖照样绿。
    await evaluateBetRisk({ tenant, userId: u.id, currency: CUR, betAmount: usd(200) });
    const aged = await rows(u.id, 'large_bet');
    check('①过了节流窗再命中:仍只有 1 个案件,「最近一次命中」被更新,**不通知**',
      aged.length === 1 && aged[0].lastHitAt !== null
      && aged[0].lastHitAt!.getTime() > Date.now() - 5 * MIN
      && (await notes(u, 'large_bet')) === 1,
      `${aged.length} 行 · 最近一次=${aged[0]?.lastHitAt?.toISOString()} · 通知 ${await notes(u, 'large_bet')}`);
    check('①过窗更新会覆盖写详情(运营看到的是最近一次那笔 $200 的金额,不是新开那笔 $150)',
      JSON.stringify(aged[0].detail).includes('200') && !JSON.stringify(aged[0].detail).includes('150'),
      JSON.stringify(aged[0].detail));

    // 升级:不受节流约束(刚更新过,仍要写 + 通知)
    await evaluateBetRisk({ tenant, userId: u.id, currency: CUR, betAmount: usd(600) });
    const up = await rows(u.id, 'large_bet');
    check('①严重度升级:**不新开**、案件升为 HIGH、再通知一次(升级不受 10 分钟节流约束)',
      up.length === 1 && up[0].severity === 'HIGH' && (await notes(u, 'large_bet')) === 2,
      `${up.length} 行 · ${up[0]?.severity} · 通知 ${await notes(u, 'large_bet')}`);

    // 降级不许把案件改小(案件记的是它最严重时的样子)
    await ageCase(u.id, 'large_bet', 11 * MIN);
    await hit();
    const down = await rows(u.id, 'large_bet');
    check('①升级之后来一次中档:严重度仍是 HIGH(案件不许被降级),也不再通知',
      down.length === 1 && down[0].severity === 'HIGH' && (await notes(u, 'large_bet')) === 2,
      `${down[0]?.severity} · 通知 ${await notes(u, 'large_bet')}`);
  }

  // ══ ② 并发 20 次同类命中 → 仍然只有一个未结案件 ════════════════════════════
  {
    const u = await mk(tenant, 'concurrent');
    await Promise.all(Array.from({ length: 20 }, () =>
      evaluateBetRisk({ tenant, userId: u.id, currency: CUR, betAmount: usd(150) })));
    const all = await rows(u.id, 'large_bet');
    check('②并发 20 次命中 → 只有 1 个案件(advisory 锁 + 加锁后重读)',
      all.length === 1, `${all.length} 行`);
    check('②并发 20 次只通知 1 次', (await notes(u, 'large_bet')) === 1, `通知 ${await notes(u, 'large_bet')}`);
  }

  // ══ ③ 结案之后再命中 → 新开一个案件,已结的那个不被改动 ═════════════════════
  {
    const u = await mk(tenant, 'resolved');
    await evaluateBetRisk({ tenant, userId: u.id, currency: CUR, betAmount: usd(150) });
    const first = (await rows(u.id, 'large_bet'))[0];
    await prisma.riskFlag.updateMany({
      where: { id: first.id, tenantId: tenant.id, status: 'OPEN' },
      data: { status: 'RESOLVED', resolvedAt: new Date(), resolution: 'e2e 运营已处理' },
    });
    await evaluateBetRisk({ tenant, userId: u.id, currency: CUR, betAmount: usd(150) });
    const after = await rows(u.id, 'large_bet');
    const old = after.find((r) => r.id === first.id);
    check('③结案后再命中 → 新开一个案件(共 2 行、未结 1 行)',
      after.length === 2 && after.filter((r) => r.status === 'OPEN').length === 1, `${after.length} 行`);
    check('③已结的那个不被复活、也不被覆盖写',
      old?.status === 'RESOLVED' && old?.resolution === 'e2e 运营已处理' && old?.lastHitAt === null,
      `${old?.status} · ${old?.resolution} · 最近一次=${old?.lastHitAt}`);
    check('③新开的那个又通知了一次(运营处理完之后的新一轮要知道)',
      (await notes(u, 'large_bet')) === 2, `通知 ${await notes(u, 'large_bet')}`);
  }

  // ══ ③′ 结案与命中**交错**:更新落在已结的那一行上时,这一次命中不许丢 ════════
  // 确定性构造(不是靠概率,纪律 ②⁶):
  //   1. 开一个事务把案件改成已结,**不提交** —— 它握着那一行的行锁;
  //   2. 发起一次命中:它锁外读到的还是「未结」(READ COMMITTED 看不见未提交的改动),
  //      判成「更新」,于是它的 UPDATE **卡在行锁上**;
  //   3. 提交第 1 步 → 第 2 步的 UPDATE 解锁后**重新求值 WHERE**(带 `status='OPEN'`)
  //      → 命中 0 行 → 落到「新开一个案件」。
  // 少了 `status: 'OPEN'` 这个条件,那条 UPDATE 会改到已结的那一行:这一次命中凭空消失,
  // 而运营刚处理完的案件被悄悄改了详情与严重度。
  {
    const u = await mk(tenant, 'racing');
    await evaluateBetRisk({ tenant, userId: u.id, currency: CUR, betAmount: usd(150) });
    const target = (await rows(u.id, 'large_bet'))[0];
    await ageCase(u.id, 'large_bet', 11 * MIN); // 过窗 → 这一次命中会判成「更新」

    // 结案前的快照 —— 下面那三条「没被覆盖」的断言拿它逐字段比(关卡验收 N3,2026-09-20)。
    // 原来第三条断言的标签写着「详情不被覆盖」,而它只看 `status` 与 `resolution`;
    // 而少了 `status:'OPEN'` 那一刻被覆盖的**恰恰是** `detail` / `severity` / `lastHitAt` 三格,
    // `status` 与 `resolution` 一个字不动 —— 标签承诺的那半从来没有被验过。
    const beforeRace = await prisma.riskFlag.findUniqueOrThrow({
      where: { id: target.id }, select: { detail: true, severity: true, lastHitAt: true },
    });

    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const resolving = prisma.$transaction(async (tx) => {
      await tx.riskFlag.updateMany({
        where: { id: target.id, tenantId: tenant.id, status: 'OPEN' },
        data: { status: 'RESOLVED', resolvedAt: new Date(), resolution: 'e2e 交错结案' },
      });
      await gate; // 握着行锁不放,直到命中那一边卡在 UPDATE 上
    }, { timeout: 30_000, maxWait: 30_000 });

    await sleep(300); // 让结案那条 UPDATE 先拿到行锁
    let hitDone = false;
    // 这一注**刻意是 $600(高危档)而不是 $150** —— 否则「详情不被覆盖」那条断言走到了也显不出差异
    // (纪律 ②⁶):同样 $150 的两次命中,写回去的 `detail` 与 `severity` 与原来逐字节相同,
    // 覆盖发生了也看不见。$600 让三格全变(detail 的金额 · 严重度升到 HIGH · 最近一次命中推到此刻),
    // 覆盖才成为可观测的事实。对上面两条断言无影响:升级同样走「更新」那一支。
    const hitting = evaluateBetRisk({ tenant, userId: u.id, currency: CUR, betAmount: usd(600) })
      .then(() => { hitDone = true; });
    await sleep(800);
    // 交错真的发生了吗:命中这一边此刻必须**还卡着**。不卡 = 这一轮没有构造出交错,
    // 后面那条断言就算绿也不算数(纪律 ②ᵉ:红 / 绿都要对得上理由)。
    const blocked = !hitDone;
    release();
    await resolving;
    await hitting;

    const after = await rows(u.id, 'large_bet');
    const old = after.find((r) => r.id === target.id);
    // `extra` 要印**当时**那个快照,不是此刻的 `hitDone` —— 此刻它早就 true 了,
    // 印它会让这条证据看起来自相矛盾(绿着却写 hitDone=true)。
    check('③′交错构造成功:命中那一边确实卡在了行锁上(没卡的话下一条不算数)',
      blocked, `放行结案前命中已完成 = ${!blocked}`);
    check('③′结案与命中交错:这一次命中落在**新开的**案件上(共 2 行、未结 1 行)',
      after.length === 2 && after.filter((r) => r.status === 'OPEN').length === 1,
      `${after.length} 行 · 未结 ${after.filter((r) => r.status === 'OPEN').length}`);
    // 四条分开写,各带自己那一格的标识 —— 合成一条的话,少验其中任何一格都照样绿(纪律 ②⁷)。
    check('③′被结掉的那一行没有被复活:状态与结论原样',
      old?.status === 'RESOLVED' && old?.resolution === 'e2e 交错结案',
      `${old?.status} · ${old?.resolution}`);
    check('③′被结掉的那一行「详情」没被这次命中覆盖',
      JSON.stringify(old?.detail) === JSON.stringify(beforeRace.detail),
      `结案前 ${JSON.stringify(beforeRace.detail)} → 此刻 ${JSON.stringify(old?.detail)}`);
    check('③′被结掉的那一行「严重度」没被这次命中升级',
      old?.severity === beforeRace.severity,
      `结案前 ${beforeRace.severity} → 此刻 ${old?.severity}`);
    check('③′被结掉的那一行「最近一次命中」没被这次命中推进',
      (old?.lastHitAt?.getTime() ?? null) === (beforeRace.lastHitAt?.getTime() ?? null),
      `结案前 ${beforeRace.lastHitAt?.toISOString() ?? 'null'} → 此刻 ${old?.lastHitAt?.toISOString() ?? 'null'}`);
  }

  // ══ ④ 跨租户互不影响 ══════════════════════════════════════════════════════
  {
    const a = await mk(tenant, 'iso-a');
    const b = await mk(other, 'iso-b');
    await evaluateBetRisk({ tenant, userId: a.id, currency: CUR, betAmount: usd(150) });
    await evaluateBetRisk({ tenant: other, userId: b.id, currency: CUR, betAmount: usd(150) });
    // B 租户那位升级:A 租户那位的案件严重度一个字都不许变。
    await evaluateBetRisk({ tenant: other, userId: b.id, currency: CUR, betAmount: usd(600) });
    const ra = await rows(a.id, 'large_bet');
    const rb = await rows(b.id, 'large_bet');
    check('④跨租户:两家各有自己的一个案件(锁键与查询都带租户)',
      ra.length === 1 && rb.length === 1, `A ${ra.length} 行 · B ${rb.length} 行`);
    check('④跨租户:B 家升级不影响 A 家的严重度',
      ra[0]?.severity === 'MEDIUM' && rb[0]?.severity === 'HIGH', `A ${ra[0]?.severity} · B ${rb[0]?.severity}`);
  }

  // ══ ⑤ 多账号两条写入路径同走一个累加(盘点 #16)════════════════════════════
  // 改前:实时命中去重 24 小时、巡检每 20 小时跑一次 —— 同一个没被处理的人约每 40 小时
  // 就被再打一条。这里把案件拨到 25 小时前再跑巡检:改前必然新开第二条,改后只更新。
  {
    const cfg = RISK_RULE_DEFAULTS.multiAccount;
    check('前置:多账号检测默认开,minAccounts = 3(下面造 3 个同 IP 账号按它算)',
      cfg.enabled && cfg.minAccounts === 3, JSON.stringify({ enabled: cfg.enabled, min: cfg.minAccounts }));
    const IP = '198.51.100.22';
    const UA = 'Mozilla/5.0 (e2e-t22 shared device)';
    const members = [await mk(tenant, 'ma1'), await mk(tenant, 'ma2'), await mk(tenant, 'ma3')];
    for (const m of members) {
      await prisma.session.create({ data: { userId: m.id, tokenHash: `t22-${m.id}`, ip: IP, userAgent: UA, expiresAt: new Date(Date.now() + HOUR) } });
    }
    await evaluateMultiAccount({ tenant, userId: members[0].id });
    check('⑤实时命中:落 1 个多账号案件', (await rows(members[0].id, 'multi_account')).length === 1);

    await ageCase(members[0].id, 'multi_account', 25 * HOUR);
    await scanMultiAccount(tenant);
    const afterScan = await rows(members[0].id, 'multi_account');
    check('⑤案件已开 25 小时,巡检再命中 → **仍只有 1 个案件**(两条路径同走一个累加,不再每 40 小时重开)',
      afterScan.length === 1, `${afterScan.length} 行`);
    check('⑤巡检那次是「更新」不是「新开」:最近一次命中被挪到了刚才',
      !!afterScan[0]?.lastHitAt && afterScan[0].lastHitAt!.getTime() > Date.now() - 5 * MIN,
      String(afterScan[0]?.lastHitAt?.toISOString()));
  }

  // ══ ⑥ 欠款抵平 → 未结的欠款标记一并结掉(PRD §3.4)═══════════════════════════
  {
    const u = await mk(tenant, 'debt');
    const bystander = await mk(tenant, 'debt-other');
    sentAlerts = [];
    await raiseNegativeBalanceFlag({
      tenantId: tenant.id, userId: u.id, balanceCents: -usd(50), thresholdCents: -usd(100),
      source: 'e2e', refKey: 'e2e-debt-1',
    });
    // 同一个人身上另一类未结标记:自动结案不许误伤它。
    await evaluateBetRisk({ tenant, userId: u.id, currency: CUR, betAmount: usd(150) });
    // 另一个人的欠款标记:自动结案不许结到别人头上。
    await raiseNegativeBalanceFlag({
      tenantId: tenant.id, userId: bystander.id, balanceCents: -usd(30), thresholdCents: -usd(100),
      source: 'e2e', refKey: 'e2e-debt-2',
    });
    check('⑥前置:欠款标记与另一类标记都已落库,且都是未结',
      (await openRows(u.id, 'negative_balance')).length === 1
      && (await openRows(u.id, 'large_bet')).length === 1
      && (await openRows(bystander.id, 'negative_balance')).length === 1);

    await clearNegativeBalanceAlert(tenant.id, u.id);
    const debt = await rows(u.id, 'negative_balance');
    check('⑥抵平后:该玩家未结的欠款标记被自动结案,结论写得出为什么',
      debt.length === 1 && debt[0].status === 'RESOLVED' && debt[0].resolution === '欠款已抵平,系统自动结案',
      `${debt[0]?.status} · ${debt[0]?.resolution}`);
    check('⑥同一个人身上别的类型不受影响(大额投注仍未结)',
      (await openRows(u.id, 'large_bet')).length === 1);
    check('⑥别的玩家的欠款标记不受影响(作用域带 userId)',
      (await openRows(bystander.id, 'negative_balance')).length === 1);

    // ══ ⑦ 两条平台运维告警不带租户页链接 ═══════════════════════════════════════
    const debtAlert = sentAlerts.find((a) => String(a.key).startsWith('negative-balance'));
    check('⑦欠款运维告警真的发出去了(没发出去的话下一条在空集合上恒真)', !!debtAlert, JSON.stringify(sentAlerts.map((a) => a.key)));
    check('⑦欠款运维告警的消息体里没有租户页链接(收告警的是平台,进不去 /admin/risk)',
      debtAlert?.href === null && !JSON.stringify(debtAlert ?? {}).includes('/admin/risk'),
      JSON.stringify(debtAlert));

    sentAlerts = [];
    await noteUnanchoredCredit(
      { provider: 'e2e-provider', tenantId: tenant.id, userId: u.id, txRef: `t22-${stamp}`, day: '2026-09-19', amountCents: usd(500), reason: 'e2e' },
      { verdict: { overPerTx: true, overPerDay: false, shouldHold: true }, dayTotalCents: usd(500), heldNow: true },
    );
    const unAlert = sentAlerts.find((a) => String(a.key).startsWith('unanchored-credit'));
    check('⑦无锚入账运维告警真的发出去了', !!unAlert, JSON.stringify(sentAlerts.map((a) => a.key)));
    check('⑦无锚入账运维告警的消息体里也没有租户页链接',
      unAlert?.href === null && !JSON.stringify(unAlert ?? {}).includes('/admin/risk'),
      JSON.stringify(unAlert));
  }

  console.log(failedCount ? `\n风控案件累加 E2E:${failedCount} 条失败\n` : '\n风控案件累加 E2E:全部通过\n');
}

runE2E(main, '风控案件累加 E2E');
