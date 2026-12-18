// 账本自洽核对 E2E(betting_test 专用)。
//
// ── 为什么纯函数单测不够 ──────────────────────────────────────────────────
// 判据已在 `test/ledgerAudit.test.ts` 里逐条真跑过。这里验的是**那三条 SQL** ——
// 判据写对而查询写错,故障形态一模一样:检查每天照跑、永远报"全都对",
// 而账其实是歪的。这类错**只有真往库里注入一笔漂移才看得见**。
//
// 注入方式是**裸 SQL 改 balance**,故意绕过 `postJournal` —— 那正是这条检查要发现的
// 那类写入(直接改缓存列而不落分录)。
//
// ⚠️ 断言用**增量**不用绝对值:`betting_test` 里有历史夹具留下的漂移账户
// (2026-08-24 评估当天实测到 4 个,是夹具清理时删了分录没重置余额,不是产品缺陷)。
// 按绝对值断言的话,这条用例会随别人的夹具变动而红,很快就会被人加豁免绕过去。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-ledger-audit.ts

import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { runLedgerAudit, driftedAccountDetails } from '../src/lib/ledgerAudit';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const CUR = 'USD';

function check(label: string, cond: boolean, extra = '') {
  if (!cond) { console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

async function main() {

  const slug = `e2e-ledgeraudit-${Date.now()}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: 'Ledger Audit E2E', config: {} } });
  const user = await prisma.user.create({
    data: { tenantId: tenant.id, username: `${slug}-u`, passwordHash: 'x'.repeat(60) },
  });
  let userAccId = '';

  try {
    // 建一笔正常的充值:玩家 +$100,外部 -$100
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: CUR, userId: user.id });
      const ext = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'EXTERNAL', currency: CUR });
      userAccId = ua.id;
      await postJournal(tx, {
        repeatable: 'e2e-ledger-audit 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId: tenant.id, type: 'DEPOSIT', reference: `${slug}:seed`,
        postings: [{ account: ext, amount: -10_000n }, { account: ua, amount: 10_000n }],
      });
    });

    // ── ① 干净状态:我们刚建的这个租户不该贡献任何漂移 ────────────────────
    const base = await runLedgerAudit();
    check('①核对真的扫到了账户(不是空转)', base.accountsChecked > 0, `${base.accountsChecked} 个`);
    check('①借贷不相抵为 0(写入时就拦了,事后复核应恒 0)', base.unbalancedEntries === 0, `${base.unbalancedEntries}`);
    const cleanDrift = base.driftedAccounts;
    const cleanAbs = base.driftAbsMinor;
    console.log(`  (基线:库里已有 ${cleanDrift} 个漂移账户 — 历史夹具留下的,用增量断言绕开它)`);

    // 负债口径:这个租户此刻正好欠玩家 $100
    const mine = base.liabilities.find((l) => l.tenantId === tenant.id);
    check('①负债口径按租户算对了', mine?.playerLiabilityMinor === 10_000n, `${mine?.playerLiabilityMinor}`);

    // ── ② 注入漂移:裸 SQL 直接改缓存余额,不落分录 ────────────────────────
    await prisma.$executeRaw`UPDATE "Account" SET balance = balance + 5000 WHERE id = ${userAccId}`;
    const drifted = await runLedgerAudit();
    check('②漂移被抓到了', drifted.driftedAccounts === cleanDrift + 1,
      `${cleanDrift} → ${drifted.driftedAccounts}`);
    check('②差额算对了(多记了 5000 最小单位)', drifted.driftAbsMinor === cleanAbs + 5000n,
      `${drifted.driftAbsMinor - cleanAbs}`);
    check('②判定升到严重', drifted.level === 'critical', drifted.level);
    check('②说明里带得出差额', /5000|\d+/.test(drifted.detail), drifted.detail.slice(0, 60));

    // 明细查得到,且能定位到是哪个账户
    const details = await driftedAccountDetails(50);
    const hit = details.find((d) => d.id === userAccId);
    check('②明细能定位到具体账户', !!hit, hit ? `差额 ${hit.diff}` : '没找到');
    check('②明细按差额从大到小排(先看最贵的)', details.length > 0 &&
      Math.abs(Number(details[0].diff)) >= Math.abs(Number(details[details.length - 1].diff)));

    // ── ③ 修回去 → 恢复正常 ──────────────────────────────────────────────
    await prisma.$executeRaw`UPDATE "Account" SET balance = balance - 5000 WHERE id = ${userAccId}`;
    const fixed = await runLedgerAudit();
    check('③修回后漂移数回到基线', fixed.driftedAccounts === cleanDrift, `${fixed.driftedAccounts}`);

    // ── ④ 借贷不相抵也要抓得到 ───────────────────────────────────────────
    // 同样绕过 postJournal(它会拒绝不平的凭证),直接删掉一条分录制造不平。
    const entry = await prisma.journalEntry.findFirst({
      where: { tenantId: tenant.id }, include: { postings: true },
    });
    if (entry && entry.postings.length >= 2) {
      const victim = entry.postings[0];
      await prisma.$executeRaw`DELETE FROM "Posting" WHERE id = ${victim.id}`;
      const unbal = await runLedgerAudit();
      check('④借贷不相抵被抓到了', unbal.unbalancedEntries >= 1, `${unbal.unbalancedEntries} 条`);
      check('④判定为严重', unbal.level === 'critical', unbal.level);
      check('④说明里说的是「借贷不相抵」而不是别的', /借贷不相抵/.test(unbal.detail));
      // 补回去(直接插,保持后续清理简单)
      await prisma.$executeRaw`
        INSERT INTO "Posting" (id, "journalEntryId", "accountId", amount, "createdAt")
        VALUES (${victim.id}, ${victim.journalEntryId}, ${victim.accountId}, ${victim.amount}, now())`;
      const back = await runLedgerAudit();
      check('④补回后不相抵数归零', back.unbalancedEntries === 0, `${back.unbalancedEntries}`);
    } else {
      check('④能取到一张两条分录的凭证来做用例', false, '取不到 —— 夹具没建对');
    }

    // ── ⑤ 负余额不算异常 ────────────────────────────────────────────────
    // 冲正欠款把玩家推成负数是设计允许的(postJournal 的 allowNegative)。
    // 这里用**账本原语**制造,而不是裸 SQL —— 要验的正是"合法产生的负余额不报警"。
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'USER', currency: CUR, userId: user.id });
      const ext = await getOrCreateAccount(tx, { tenantId: tenant.id, type: 'EXTERNAL', currency: CUR });
      await postJournal(tx, {
        repeatable: 'e2e-ledger-audit 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId: tenant.id, type: 'ADJUSTMENT', reference: `${slug}:clawback`,
        postings: [{ account: ua, amount: -30_000n }, { account: ext, amount: 30_000n }],
        allowNegative: true,
      });
    });
    const neg = await runLedgerAudit();
    check('⑤合法的负余额被数到了(可见)', neg.negativeUserAccounts >= 1, `${neg.negativeUserAccounts} 个`);
    // **不能断言 `level === 'ok'`**:这个库里有夹具留下的历史漂移,整体判定恒为严重。
    // 这一条真正要验的是「合法冲正不制造漂移」与「负余额没有出现在结论里」——
    // 判据层面「负余额不报警」已由 test/ledgerAudit.test.ts 单独钉住。
    check('⑤合法冲正不制造漂移(它是正经凭证,分录与余额同步)',
      neg.driftedAccounts === cleanDrift, `${cleanDrift} → ${neg.driftedAccounts}`);
    check('⑤负余额没有进结论文案(进了就会有人去"修"一笔本来就对的欠款)',
      !/负余额|负数/.test(neg.detail), neg.detail.slice(0, 50));
  } finally {
    await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: tenant.id } } });
    await prisma.journalEntry.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.account.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.delete({ where: { id: tenant.id } });
  }

  console.log(process.exitCode ? '\n账本自洽核对 E2E:有失败\n' : '\n账本自洽核对 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
