// 实机验收夹具:在 betting_test 里造一笔**打款中的 Tron 提现**,
// 让后台「回填打款哈希」那个弹窗有单子可点(2026-08-12 Tron 哈希形状修复的实机验收)。
//
// 为什么需要它:那个弹窗只对「打款中」的单子出现,而生产库里一笔都没有 ——
// 单测能证明判定函数对,证明不了**运营在页面上填得进去**。
//
// 只在 betting_test 跑。造完打印单号,用完可以 `--clean` 删掉。
import { prisma } from '../src/lib/prisma';
import { networkConfig } from '../src/lib/networks';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { requestWithdrawal, approveWithdrawal } from '../src/lib/withdrawals';
import { fixtureUser } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const NETWORK = 'NILE' as const;   // Tron 测试网 —— 与生产的 TRON 同一个地址族
const TO = 'TJRabPrwbZy45sbavfcjinPJC18kjpRTv8'; // 形状合法的 Tron 地址(不上链,只入库)
const AMOUNT = 5_000n;             // $50.00

async function main() {
  const clean = process.argv.includes('--clean');

  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const player = await fixtureUser('alice');
  const { tenantId, id: userId } = player;

  if (clean) {
    const del = await prisma.transaction.deleteMany({ where: { tenantId, userId, type: 'WITHDRAWAL', network: NETWORK } });
    console.log(`已删除 ${del.count} 笔夹具提现`);
    return;
  }

  // 先给玩家垫钱(冻结要扣真余额)
  await prisma.$transaction(async (tx) => {
    const userAcc = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: 'USD', userId });
    const extAcc = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: 'tron-backfill-fixture 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT',
      postings: [{ account: extAcc, amount: -AMOUNT }, { account: userAcc, amount: AMOUNT }],
    });
  });

  const w = await requestWithdrawal({
    tenantId, userId, usdAmount: AMOUNT, feeCents: 200n, netCents: AMOUNT - 200n,
    payoutCurrency: 'USDT', payoutAmount: '48.00', rate: 1,
    network: NETWORK, toAddress: TO,
    // 出款代币建单那一刻钉进单据(2026-09-02 第二轮盘点 #1)
    payoutTokenContract: networkConfig(NETWORK).payoutToken?.contract ?? '',
    payoutTokenDecimals: networkConfig(NETWORK).payoutToken?.decimals ?? 0,
  });
  await approveWithdrawal({ transactionId: w.id, tenantId, actorLabel: 'fixture', isPlatform: false });

  const row = await prisma.transaction.findUnique({
    where: { id: w.id }, select: { id: true, status: true, payoutStatus: true, network: true, toAddress: true },
  });
  console.log('已造好打款中的 Tron 提现:', row);

  // 同一批验收还要看「冲正原因必填」与「风控处置结论必填」,各造一条载体。
  const dep = await prisma.depositOrder.create({
    data: {
      tenantId, userId, method: 'FIAT', channel: 'fixture', status: 'CREDITED', reconStatus: 'MATCHED',
      requestedCurrency: 'USD', requestedAmount: '30.00', creditedUsdCents: 3_000n, creditedAt: new Date(),
    },
    select: { id: true, status: true },
  });
  console.log('已造好可冲正的充值订单:', dep);

  const flag = await prisma.riskFlag.create({
    data: { tenantId, userId, type: 'fixture_check', severity: 'MEDIUM', status: 'OPEN', detail: { note: '验收夹具' } },
    select: { id: true, status: true },
  });
  console.log('已造好未处置风控告警:', flag);
  console.log(`玩家 ${player.username} · 租户 ${tenantId}`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
