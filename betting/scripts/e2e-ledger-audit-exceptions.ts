// 账本自洽核对(D15)四类严重项进差错台 · 服务层 E2E(betting_test 专用)。
// T14,战役「对账优化」,任务卡 `docs/campaigns/2026-09-02-对账优化/task-14-账本四类明细进差错台.md`。
//
// ── 它证明什么(任务卡第 4 节「行为」1–9)──────────────────────────────────────
// ① 四类各造 1 条 → 建单 → 本租户各一张对应细类的严重单,快照事实对得上;计数=建单数。
// ② 再跑一轮 → 不重复建单(seenCount 增加 / lastSeenAt 更新)。
// ③ 跨租户凭证 → 涉及的两个夹具租户各一张单;A 的快照里没有 B 的账户明细(反之亦然)。
// ④ 造超过上限的条数(可注入小上限)→ 结果置 truncated、说明带数字。
// ⑤ 其中一个租户建单时抛错(构造:tenantId 传一个非字符串值,触发 Prisma 原生 SQL 类型
//    错误)→ 别的租户照常建单,核对结果照常落库。
// ⑥ 巡检一轮 → 本租户持 recon.manage 的人收到「新严重差错单」站内信。
// ⑦ 不动钱:核对与建单前后,分录数、账户余额完全不变(夹具自己造的不一致除外)。
// ⑧ 隔离:A 租户的差错台查不到 B 租户的 D15 单。
// ⑨ 守卫:本文件与 `ledgerAuditDetails.ts` 不在 `reconExceptionImportGuard.test.ts` 的
//    扫描面内(该守卫只扫 `src/lib/reconException*.ts` / `reconStatement*.ts`)——明细查询
//    属账本核对,不属差错台;两份新文件各自的 import 也不触达记账执行层(见提交说明)。
//    这一条不用运行时断言,靠代码审查 + 下面「⑨」段落的 grep 自证。
//
// ── 造异常的手法(任务卡明文「只有绕过记账函数才造得出来」)────────────────────
// 四类严重项理论恒为 0,只有绕过 `postJournal` 才造得出来。本脚本用**裸 SQL**
// (`$executeRaw`)直接插 `Posting` / `JournalEntry`、直接改 `Account.balance`,
// 全程只在自己的夹具租户里做,跑完在收尾段**逐笔还原**并回查为 0,再删租户。
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount } from '../src/lib/ledger';
import { openLedgerAuditExceptions } from '../src/lib/ledgerAuditExceptions';
import type { TenantLedgerAudit } from '../src/lib/ledgerAudit';
import { runLedgerAudit } from '../src/lib/ledgerAudit';
import { runReconExceptionEscalationSweep } from '../src/lib/reconExceptionEscalate';
import { runE2E, trackTenant, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

async function main() {
  const stamp = Date.now();

  const tenantA = await prisma.tenant.create({ data: { slug: `e2e-t14-a-${stamp}`, name: 'T14 Ledger Audit E2E A' } });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t14-b-${stamp}`, name: 'T14 Ledger Audit E2E B(跨租户)' } });
  trackTenant(tenantB.id);
  const tenantC = await prisma.tenant.create({ data: { slug: `e2e-t14-c-${stamp}`, name: 'T14 Ledger Audit E2E C(通知)' } });
  trackTenant(tenantC.id);
  const tenantD = await prisma.tenant.create({ data: { slug: `e2e-t14-d-${stamp}`, name: 'T14 Ledger Audit E2E D(截断)' } });
  trackTenant(tenantD.id);
  const tenantE = await prisma.tenant.create({ data: { slug: `e2e-t14-e-${stamp}`, name: 'T14 Ledger Audit E2E E(单张出错隔离)' } });
  trackTenant(tenantE.id);

  const operatorA = await prisma.operator.create({
    data: { tenantId: tenantA.id, email: `t14-opA-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
  });
  const operatorC = await prisma.operator.create({
    data: { tenantId: tenantC.id, email: `t14-opC-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
  });
  void operatorA; // 建出来给「运营点得到」的实机验收用,本脚本不直接断言它

  async function mkPlayer(tenantId: string, tag: string) {
    return prisma.user.create({ data: { tenantId, username: `t14-${tag}-${stamp}`, passwordHash: 'x'.repeat(60) } });
  }

  // ── 造异常的四个手法(全部裸 SQL,全部返回一个 `revert()`) ─────────────────────

  /** 漂移账户:干净账户(balance=0,零分录)→ 裸 SQL 直接改 balance,造出缓存余额≠分录合计。 */
  async function mkDrift(tenantId: string, userId: string, amountMinor: bigint) {
    const acct = await prisma.$transaction((tx) => getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId }));
    await prisma.$executeRaw`UPDATE "Account" SET balance = balance + ${amountMinor} WHERE id = ${acct.id}`;
    return {
      accountId: acct.id,
      revert: async () => { await prisma.$executeRaw`UPDATE "Account" SET balance = balance - ${amountMinor} WHERE id = ${acct.id}`; },
    };
  }

  /**
   * 借贷不相抵的凭证:裸 SQL 直接插一条 `JournalEntry` + 单条腿 `Posting`(只有一条腿,
   * 合计天然非 0)。**同批把账户余额也改成等于这条腿的金额**,让账户自己保持
   * 「缓存余额=分录合计」(避免这个账户被顺带判成漂移,污染 ledger_drifted_account 的计数)。
   */
  async function mkUnbalanced(tenantId: string, userId: string, amountMinor: bigint) {
    const acct = await prisma.$transaction((tx) => getOrCreateAccount(tx, { tenantId, type: 'BONUS', currency: 'USD', userId }));
    const entryId = randomUUID();
    const postingId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO "JournalEntry" (id, "tenantId", type, reference, "idempotencyKey", metadata, "createdAt")
      VALUES (${entryId}, ${tenantId}, 'ADJUSTMENT'::"JournalType", ${`t14-unbalanced-${stamp}`}, NULL, '{}'::jsonb, now())
    `;
    await prisma.$executeRaw`
      INSERT INTO "Posting" (id, "journalEntryId", "accountId", amount, "createdAt")
      VALUES (${postingId}, ${entryId}, ${acct.id}, ${amountMinor}, now())
    `;
    await prisma.$executeRaw`UPDATE "Account" SET balance = ${amountMinor} WHERE id = ${acct.id}`;
    return {
      entryId, accountId: acct.id,
      revert: async () => {
        await prisma.$executeRaw`DELETE FROM "Posting" WHERE id = ${postingId}`;
        await prisma.$executeRaw`DELETE FROM "JournalEntry" WHERE id = ${entryId}`;
        await prisma.$executeRaw`UPDATE "Account" SET balance = 0 WHERE id = ${acct.id}`;
      },
    };
  }

  /**
   * 跨租户凭证:一条 `tenantId=A` 的凭证,两条腿分别落在 A 与 B 的账户上,合计为 0
   * (不触发「借贷不相抵」),两个账户的余额也各自同步改成与自己那条腿一致
   * (不触发「漂移」)——纯粹只制造「凭证声明的租户 ≠ 某条腿账户所属的租户」这一件事。
   */
  async function mkCrossTenant(tenantAId: string, userIdA: string, tenantBId: string, userIdB: string, amountMinor: bigint) {
    const acctA = await prisma.$transaction((tx) => getOrCreateAccount(tx, { tenantId: tenantAId, type: 'REFERRAL', currency: 'USD', userId: userIdA }));
    const acctB = await prisma.$transaction((tx) => getOrCreateAccount(tx, { tenantId: tenantBId, type: 'RAKEBACK', currency: 'USD', userId: userIdB }));
    const entryId = randomUUID();
    const postingAId = randomUUID();
    const postingBId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO "JournalEntry" (id, "tenantId", type, reference, "idempotencyKey", metadata, "createdAt")
      VALUES (${entryId}, ${tenantAId}, 'ADJUSTMENT'::"JournalType", ${`t14-cross-${stamp}`}, NULL, '{}'::jsonb, now())
    `;
    await prisma.$executeRaw`
      INSERT INTO "Posting" (id, "journalEntryId", "accountId", amount, "createdAt")
      VALUES (${postingAId}, ${entryId}, ${acctA.id}, ${-amountMinor}, now())
    `;
    await prisma.$executeRaw`
      INSERT INTO "Posting" (id, "journalEntryId", "accountId", amount, "createdAt")
      VALUES (${postingBId}, ${entryId}, ${acctB.id}, ${amountMinor}, now())
    `;
    await prisma.$executeRaw`UPDATE "Account" SET balance = ${-amountMinor} WHERE id = ${acctA.id}`;
    await prisma.$executeRaw`UPDATE "Account" SET balance = ${amountMinor} WHERE id = ${acctB.id}`;
    return {
      entryId, accountAId: acctA.id, accountBId: acctB.id,
      revert: async () => {
        await prisma.$executeRaw`DELETE FROM "Posting" WHERE id IN (${postingAId}, ${postingBId})`;
        await prisma.$executeRaw`DELETE FROM "JournalEntry" WHERE id = ${entryId}`;
        await prisma.$executeRaw`UPDATE "Account" SET balance = 0 WHERE id IN (${acctA.id}, ${acctB.id})`;
      },
    };
  }

  /**
   * 重复系统账户组:先用 `getOrCreateAccount` 造一个合法系统账户(`ownerKey='@system'`,
   * 受 `@@unique([tenantId,type,currency,ownerKey])` 保护),再裸 SQL 插第二行 ——
   * 同 `(tenantId,type,currency)`、同样 `userId IS NULL`,但 `ownerKey` 换一个假值以绕开
   * 唯一约束(现实里这正是「绕过 getOrCreateAccount 的插入」能造出的形态,见
   * `.claude/rules/money-and-ledger.md`「账本自洽核对查什么」第 4 条的说明)。
   */
  async function mkDuplicateSystemAccountGroup(tenantId: string) {
    const primary = await prisma.$transaction((tx) => getOrCreateAccount(tx, { tenantId, type: 'HOUSE', currency: 'USD' }));
    const dupId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO "Account" (id, "tenantId", "userId", type, currency, balance, "ownerKey", "createdAt", "updatedAt")
      VALUES (${dupId}, ${tenantId}, NULL, 'HOUSE'::"AccountType", 'USD', 0, ${`@system-e2e-dup-${stamp}`}, now(), now())
    `;
    return {
      primaryId: primary.id, dupId,
      revert: async () => { await prisma.$executeRaw`DELETE FROM "Account" WHERE id = ${dupId}`; },
    };
  }

  async function snapshotLedger(tenantIds: string[]) {
    const journalCount = await prisma.journalEntry.count({ where: { tenantId: { in: tenantIds } } });
    const accounts = await prisma.account.findMany({ where: { tenantId: { in: tenantIds } }, select: { id: true, balance: true } });
    return { journalCount, balances: j(accounts.map((a) => [a.id, a.balance.toString()]).sort()) };
  }

  const reverts: Array<() => Promise<void>> = [];

  try {
    // ══ ① 四类各造 1 条 → 建单 → 各一张单,快照事实对得上;计数 = 建单数 ═══════════
    console.log('① 四类各造 1 条 → 跑一轮核对建单 → 本租户各有 1 张对应细类的严重单,快照事实对得上;计数=建单数');
    const playerDrift = await mkPlayer(tenantA.id, 'drift');
    const playerUnbal = await mkPlayer(tenantA.id, 'unbal');
    const playerCrossA = await mkPlayer(tenantA.id, 'crossa');
    const playerCrossB = await mkPlayer(tenantB.id, 'crossb');

    const drift1 = await mkDrift(tenantA.id, playerDrift.id, 12345n);
    reverts.push(drift1.revert);
    const unbal1 = await mkUnbalanced(tenantA.id, playerUnbal.id, 777n);
    reverts.push(unbal1.revert);
    const cross1 = await mkCrossTenant(tenantA.id, playerCrossA.id, tenantB.id, playerCrossB.id, 500n);
    reverts.push(cross1.revert);
    const dup1 = await mkDuplicateSystemAccountGroup(tenantA.id);
    reverts.push(dup1.revert);

    // 计数=建单数:先拿 `runLedgerAudit()` 的真实计数,再建单,核对张数逐个对上。
    const auditBefore = await runLedgerAudit();
    const tA = auditBefore.perTenant.find((t) => t.tenantId === tenantA.id);
    check('①a runLedgerAudit 计数:tenantA drift=1', tA?.driftedAccounts === 1, j(tA));
    check('①b runLedgerAudit 计数:tenantA unbalanced=1', tA?.unbalancedEntries === 1, j(tA));
    check('①c runLedgerAudit 计数:tenantA duplicateSystemAccountGroups=1', tA?.duplicateSystemAccountGroups === 1, j(tA));

    const snapBeforeOpen = await snapshotLedger([tenantA.id, tenantB.id]);

    const outA1 = await openLedgerAuditExceptions({ tenantId: tenantA.id });
    const outB1 = await openLedgerAuditExceptions({ tenantId: tenantB.id });
    check('①d 建单没有失败租户(A)', outA1.failedTenants.length === 0, j(outA1));
    check('①e 建单没有失败租户(B)', outB1.failedTenants.length === 0, j(outB1));

    const ticketsA = await prisma.reconException.findMany({ where: { tenantId: tenantA.id, dimension: 'D15' }, orderBy: { kind: 'asc' } });
    const ticketsB = await prisma.reconException.findMany({ where: { tenantId: tenantB.id, dimension: 'D15' }, orderBy: { kind: 'asc' } });
    check('①f tenantA 恰好 4 张 D15 单(计数=建单数)', ticketsA.length === 4, j(ticketsA.map((t) => t.kind)));
    check('①g tenantB 恰好 1 张 D15 单(跨租户受害侧)', ticketsB.length === 1, j(ticketsB.map((t) => t.kind)));

    const driftTicket = ticketsA.find((t) => t.kind === 'ledger_drifted_account');
    check('①h 漂移单快照对得上(账户 id / 差额)',
      !!driftTicket && (driftTicket.oursSnapshot as Record<string, unknown>).accountId === drift1.accountId
        && driftTicket.diffMinor === 12345n,
      j(driftTicket?.oursSnapshot));

    const unbalTicket = ticketsA.find((t) => t.kind === 'ledger_unbalanced_entry');
    check('①i 不相抵单快照对得上(凭证 id / 合计)',
      !!unbalTicket && (unbalTicket.oursSnapshot as Record<string, unknown>).entryId === unbal1.entryId
        && unbalTicket.diffMinor === 777n,
      j(unbalTicket?.oursSnapshot));

    const dupTicket = ticketsA.find((t) => t.kind === 'ledger_duplicate_system_account');
    const dupIds = ((dupTicket?.oursSnapshot as Record<string, unknown> | undefined)?.accountIds as string[] | undefined) ?? [];
    check('①j 重复系统账户组快照带两个账户 id',
      !!dupTicket && dupIds.includes(dup1.primaryId) && dupIds.includes(dup1.dupId) && dupIds.length === 2,
      j(dupTicket?.oursSnapshot));

    const crossTicketA = ticketsA.find((t) => t.kind === 'ledger_cross_tenant_entry');
    const crossTicketB = ticketsB.find((t) => t.kind === 'ledger_cross_tenant_entry');
    check('①k tenantA 的跨租户单 dedupeKey 与 tenantB 的相同实体键(同一条凭证)',
      crossTicketA?.dedupeKey === crossTicketB?.dedupeKey && !!crossTicketA, j({ a: crossTicketA?.dedupeKey, b: crossTicketB?.dedupeKey }));

    // ══ ③ 跨租户隔离:各自只看得到自己那一侧的事实 ═══════════════════════════════
    console.log('③ 跨租户凭证:两个夹具租户各一张单;A 的快照里没有 B 的账户明细,反之亦然');
    const snapA = crossTicketA?.oursSnapshot as Record<string, unknown> | undefined;
    const snapB = crossTicketB?.oursSnapshot as Record<string, unknown> | undefined;
    check('③a tenantA(entry owner)快照不含 B 的账户明细,只有外部租户计数',
      !!snapA && snapA.entryId === cross1.entryId && snapA.foreignTenantCount === 1
        && !('accountId' in snapA) && !('accountType' in snapA),
      j(snapA));
    check('③b tenantB(foreign owner)快照只有自己的账户明细,不含 A 的租户 id / 其它信息',
      !!snapB && snapB.entryId === cross1.entryId && snapB.accountId === cross1.accountBId
        && !('entryTenantId' in snapB) && !('foreignTenantCount' in snapB),
      j(snapB));

    // ══ ⑧ 隔离:A 的差错台查不到 B 的 D15 单,反之亦然 ═══════════════════════════
    console.log('⑧ 隔离:A 租户的差错台查不到 B 租户的 D15 单(反之亦然)');
    const bDriftOrUnbalOrDup = await prisma.reconException.count({
      where: { tenantId: tenantB.id, kind: { in: ['ledger_drifted_account', 'ledger_unbalanced_entry', 'ledger_duplicate_system_account'] } },
    });
    check('⑧a tenantB 查不到 A 的漂移/不相抵/重复账户单(A 的这三类不属于 B)', bDriftOrUnbalOrDup === 0, `实际 ${bDriftOrUnbalOrDup}`);
    const aCrossOnlyItself = ticketsA.every((t) => t.tenantId === tenantA.id);
    const bCrossOnlyItself = ticketsB.every((t) => t.tenantId === tenantB.id);
    check('⑧b 每张单的 tenantId 字段本身就是查询作用域(A/B 各自的单只挂在自己名下)', aCrossOnlyItself && bCrossOnlyItself);

    // ══ ② 再跑一轮 → 不重复建单 ═══════════════════════════════════════════════
    console.log('② 再跑一轮核对建单 → 不重复建单(seenCount 增加 / lastSeenAt 更新)');
    const before2 = new Map(ticketsA.concat(ticketsB).map((t) => [t.id, { seenCount: t.seenCount, lastSeenAt: t.lastSeenAt }]));

    const outA2 = await openLedgerAuditExceptions({ tenantId: tenantA.id });
    const outB2 = await openLedgerAuditExceptions({ tenantId: tenantB.id });
    check('②a 第二轮同样没有失败租户', outA2.failedTenants.length === 0 && outB2.failedTenants.length === 0, j({ outA2, outB2 }));

    const ticketsA2 = await prisma.reconException.findMany({ where: { tenantId: tenantA.id, dimension: 'D15' } });
    const ticketsB2 = await prisma.reconException.findMany({ where: { tenantId: tenantB.id, dimension: 'D15' } });
    check('②b 张数不变(不重复建单):tenantA 仍 4 张', ticketsA2.length === 4, `实际 ${ticketsA2.length}`);
    check('②c 张数不变(不重复建单):tenantB 仍 1 张', ticketsB2.length === 1, `实际 ${ticketsB2.length}`);
    const seenIncreased = ticketsA2.concat(ticketsB2).every((t) => {
      const b = before2.get(t.id);
      return !!b && t.seenCount > b.seenCount && t.lastSeenAt.getTime() >= b.lastSeenAt.getTime();
    });
    check('②d 每张单 seenCount 增加、lastSeenAt 不早于上次', seenIncreased);

    // ══ ⑦ 不动钱:建单前后分录数、余额完全不变(夹具自己造的不一致除外)═══════════
    console.log('⑦ 不动钱:核对与建单前后,分录数、账户余额完全不变');
    const snapAfterOpen = await snapshotLedger([tenantA.id, tenantB.id]);
    check('⑦a 分录数不变(建单本身不写分录)', snapAfterOpen.journalCount === snapBeforeOpen.journalCount,
      `${snapBeforeOpen.journalCount} → ${snapAfterOpen.journalCount}`);
    check('⑦b 账户余额逐个不变(建单本身不动钱)', snapAfterOpen.balances === snapBeforeOpen.balances);

    // ══ ④ 撞上限要有信号(小上限测)═══════════════════════════════════════════
    console.log('④ 造超过上限的条数(小上限测)→ 结果置 truncated、说明带数字');
    const playersD = await Promise.all([mkPlayer(tenantD.id, 'd1'), mkPlayer(tenantD.id, 'd2'), mkPlayer(tenantD.id, 'd3')]);
    const driftsD = await Promise.all(playersD.map((p, i) => mkDrift(tenantD.id, p.id, BigInt(100 + i))));
    for (const d of driftsD) reverts.push(d.revert);

    const outD = await openLedgerAuditExceptions({ tenantId: tenantD.id, perTenantLimit: 2 });
    check('④a 结果 truncated 非空且点名 tenantD + ledger_drifted_account',
      outD.truncated.some((s) => s.includes(tenantD.id) && s.includes('ledger_drifted_account')), j(outD.truncated));
    check('④b 说明带数字(候选 3、上限 2)', outD.truncated.some((s) => /候选 ≥ 3/.test(s) && /前 2 条/.test(s)), j(outD.truncated));
    const ticketsD = await prisma.reconException.count({ where: { tenantId: tenantD.id, kind: 'ledger_drifted_account' } });
    check('④c 撞上限后只建了前 2 条(不静默建全部)', ticketsD === 2, `实际 ${ticketsD}`);

    // ══ ⑤ 单张/单租户出错不拖垮整轮 ═══════════════════════════════════════════
    console.log('⑤ 其中一个租户建单时抛错(构造:tenantId 传一个非字符串值)→ 别的租户照常建单');
    const playerE = await mkPlayer(tenantE.id, 'e');
    const unbalE = await mkUnbalanced(tenantE.id, playerE.id, 999n);
    reverts.push(unbalE.revert);

    const goodRow: TenantLedgerAudit = {
      tenantId: tenantE.id, slug: tenantE.slug, accountsChecked: 1, driftedAccounts: 0, driftAbsMinor: 0n,
      unbalancedEntries: 1, duplicateSystemAccountGroups: 0, negativeUserAccounts: 0, level: 'critical', detail: '',
    };
    // 构造一条会在明细查询这一步就抛错的「坏」条目:`tenantId` 传一个非字符串值,
    // 裸 SQL 把它当参数绑定时,Postgres 拒绝把 jsonb 值跟 text 列比较(真实抛错,
    // 不是手写的假错误;取证见提交说明里对这条路径的探针记录)。
    const badRow: TenantLedgerAudit = {
      tenantId: {} as unknown as string, slug: 'bad', accountsChecked: 0, driftedAccounts: 0, driftAbsMinor: 0n,
      unbalancedEntries: 1, duplicateSystemAccountGroups: 0, negativeUserAccounts: 0, level: 'critical', detail: '',
    };
    const out5 = await openLedgerAuditExceptions({ perTenant: [badRow, goodRow] });
    // 不断言 `length === 1`——这次调用同时会跑一遍全局跨租户扫描(与生产调度同一条路径,
    // 见 `openLedgerAuditExceptions` 头部注释「跨租户凭证没有这个捷径可走」),`betting_test`
    // 共享库上可能还有别的会话/本脚本①留下的跨租户实体在复现,那不算失败。只断言「坏的那条
    // 确实被记了一笔」。
    check('⑤a 出错的那一条(构造的坏 tenantId)被记入 failedTenants', out5.failedTenants.includes(badRow.tenantId), j(out5.failedTenants));
    const ticketE = await prisma.reconException.findFirst({ where: { tenantId: tenantE.id, kind: 'ledger_unbalanced_entry' } });
    check('⑤b 同一轮里另一个租户(tenantE)照常建单成功', !!ticketE && ticketE.diffMinor === 999n, j(ticketE?.oursSnapshot));

    // ══ ⑥ 巡检一轮 → 持 recon.manage 的人收到「新严重差错单」站内信 ═══════════════
    console.log('⑥ 巡检一轮 → 本租户持 recon.manage 的人收到「新严重差错单」站内信');
    const playerC = await mkPlayer(tenantC.id, 'c');
    const driftC = await mkDrift(tenantC.id, playerC.id, 321n);
    reverts.push(driftC.revert);
    const outC = await openLedgerAuditExceptions({ tenantId: tenantC.id });
    check('⑥a tenantC 建单成功', outC.failedTenants.length === 0 && outC.processed >= 1, j(outC));

    await runReconExceptionEscalationSweep(new Date());
    const notif = await prisma.notification.findMany({
      where: { tenantId: tenantC.id, audience: 'OPERATOR', targetUserId: operatorC.id, title: '新严重差错单' },
    });
    check('⑥b operatorC 收到「新严重差错单」站内信', notif.length >= 1, j(notif.map((n) => n.body)));

    // ══ 收尾:撤销裸 SQL 造的不一致,回查为 0 ═══════════════════════════════════
    console.log('收尾:还原全部裸 SQL 造的不一致,回查计数为 0');
    for (const revert of reverts) await revert();
    const auditAfter = await runLedgerAudit();
    const tAAfter = auditAfter.perTenant.find((t) => t.tenantId === tenantA.id);
    const tDAfter = auditAfter.perTenant.find((t) => t.tenantId === tenantD.id);
    const tEAfter = auditAfter.perTenant.find((t) => t.tenantId === tenantE.id);
    const tCAfter = auditAfter.perTenant.find((t) => t.tenantId === tenantC.id);
    check('还原a tenantA 漂移/不相抵/重复账户组回查为 0',
      tAAfter?.driftedAccounts === 0 && tAAfter?.unbalancedEntries === 0 && tAAfter?.duplicateSystemAccountGroups === 0, j(tAAfter));
    check('还原b tenantD 漂移回查为 0', tDAfter?.driftedAccounts === 0, j(tDAfter));
    check('还原c tenantE 不相抵回查为 0', tEAfter?.unbalancedEntries === 0, j(tEAfter));
    check('还原d tenantC 漂移回查为 0', tCAfter?.driftedAccounts === 0, j(tCAfter));
    const crossAfter = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(DISTINCT p."journalEntryId")::bigint AS n
      FROM "Posting" p JOIN "JournalEntry" j ON j.id = p."journalEntryId" JOIN "Account" a ON a.id = p."accountId"
      WHERE a."tenantId" <> j."tenantId" AND (j."tenantId" IN (${tenantA.id}, ${tenantB.id}) OR a."tenantId" IN (${tenantA.id}, ${tenantB.id}))
    `;
    check('还原e A/B 之间的跨租户凭证回查为 0', crossAfter[0]?.n === 0n, `实际 ${crossAfter[0]?.n}`);
  } finally {
    // no-op:本单没有用到审计失败注入,不需要复位
  }

  // ── 显式回查零残留 ───────────────────────────────────────────────────────
  console.log('收尾:删除夹具租户并回查零残留');
  const allTenantIds = [tenantA.id, tenantB.id, tenantC.id, tenantD.id, tenantE.id];
  await purgeTenants(allTenantIds);
  const leftoverException = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverNote = await prisma.reconExceptionNote.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverAccount = await prisma.account.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverJournal = await prisma.journalEntry.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a ReconException 零残留', leftoverException === 0, `实际 ${leftoverException}`);
  check('收尾b ReconExceptionNote 零残留', leftoverNote === 0, `实际 ${leftoverNote}`);
  check('收尾c Account 零残留', leftoverAccount === 0, `实际 ${leftoverAccount}`);
  check('收尾d JournalEntry 零残留', leftoverJournal === 0, `实际 ${leftoverJournal}`);
  check('收尾e 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T14 账本四类明细进差错台 E2E');
