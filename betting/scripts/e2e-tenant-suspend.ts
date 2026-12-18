// 租户停用语义 E2E(betting_test 专用)。批五(2026-08-25,用户拍板方案 B)。
//
// 停用 = 只关「进钱和玩钱」的门,保留「出钱」的门。评估查实的原状是:
// 玩家站点整个打不开、而资金接口全都不看租户状态 —— 玩家的钱被无限期扣在
// 一个打不开的网站里,那不是设计,是没人定义过。
//
// **关门七处与留门四处逐条钉,不合并**(「至少有一处」不等于「每一处都有」):
// 漏一个关门 = 停运的站还在收注;漏一个留门 = 玩家的钱还是取不出来。
// 留门那半最容易漏 —— 关门容易,留门难。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-tenant-suspend.ts

import { prisma } from '../src/lib/prisma';
import { networkConfig } from '../src/lib/networks';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { playGame } from '../src/games/engine';
import { placeBets } from '../src/lib/lottery';
import { getOrCreateDepositAddress, createDepositOrder, confirmCryptoDeposit } from '../src/lib/deposits';
import { requestWithdrawal, approveWithdrawal } from '../src/lib/withdrawals';
import { tenantSuspended, tenantSuspendedFresh, assertTenantOperational, TenantSuspendedError } from '../src/lib/tenant';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}
async function rejects(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); }
}

async function main() {
  // 关门③ 断言的是**拒因是停运**。模拟法币通道默认关(T18),关着时建单也会被拒(文案是「未开放法币充值」),
  // 那样 ③ 的「拒因是停运」正则会红在别的原因上 —— 所以显式打开,并在下面加一条停用前的基线,
  // 证明同一调用在停用前是成功的,停用后的拒绝只可能来自停用闸(纪律 ②‴:拒绝了就算过会被新拒绝掩盖)。
  process.env.ENABLE_MOCK_FIAT = '1';
  const slug = `e2e-suspend-${Date.now()}`;
  let tenant = await prisma.tenant.create({ data: { slug, name: 'Suspend E2E', config: {} } });
  const user = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-u`, passwordHash: 'x'.repeat(60) } });
  const T = tenant.id, U = user.id;

  try {
    // 夹具:玩家有 $100 余额(停用前充进来的)
    await prisma.$transaction(async (tx) => {
      const ua = await getOrCreateAccount(tx, { tenantId: T, type: 'USER', currency: 'USD', userId: U });
      const ext = await getOrCreateAccount(tx, { tenantId: T, type: 'EXTERNAL', currency: 'USD' });
      await postJournal(tx, {
        repeatable: 'e2e-tenant-suspend 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
        tenantId: T, type: 'DEPOSIT', reference: `${slug}:seed`,
        postings: [{ account: ext, amount: -10_000n }, { account: ua, amount: 10_000n }],
      });
    });

    // ── 停用前基线:门都是开的(证明后面的"拒"确实来自停用,不是别的闸)──────
    const okBet = await rejects(() => playGame({ gameCode: 'dice', userId: U, tenantId: T, currency: 'USD', betAmount: 100n, params: { target: 50, direction: 'over' }, tenant }));
    check('基线:正常状态下注可用', okBet === null, okBet ?? '');
    // 夹具租户没配托管,正常状态下这条会被「该链暂未开放」拒 —— 这不是停用闸。
    // 基线断言的是**拒因**:此刻绝不能是「停止运营」;停用后同一调用的拒因必须变成它。
    const okAddr = await rejects(() => getOrCreateDepositAddress({ tenantId: T, userId: U, network: 'ARBITRUM_SEPOLIA' }));
    check('基线:充值地址的拒因与停用无关(闸此刻不拦)', okAddr !== null && !/停止运营/.test(okAddr), okAddr ?? '(未拒)');
    const okOrder = await rejects(() => createDepositOrder({ tenantId: T, userId: U, currency: 'CNY', amount: '100' }));
    check('基线:停用前法币建单成功(模拟通道已开,后面的拒绝只可能来自停用闸)', okOrder === null, okOrder ?? '');

    // ── 停用 ──────────────────────────────────────────────────────────────
    tenant = await prisma.tenant.update({ where: { id: T }, data: { status: 'SUSPENDED' } });

    // 关门(逐条,每闸一断言)
    const g1 = await rejects(() => playGame({ gameCode: 'dice', userId: U, tenantId: T, currency: 'USD', betAmount: 100n, params: { target: 50, direction: 'over' }, tenant }));
    check('关门①:自研下注被拒,且文案说清余额可提现', g1 !== null && /停止运营.*提现/.test(g1), g1 ?? '(没拒)');

    // 断言**拒因**而不只是"被拒":夹具租户没配托管,拆掉停用闸后这条照样被
    // 「该链暂未开放」拒 —— 只断言被拒的话,证伪不红(纪律 ②‴:上层闸掩盖下层缺失)。
    const g2 = await rejects(() => getOrCreateDepositAddress({ tenantId: T, userId: U, network: 'ARBITRUM_SEPOLIA' }));
    check('关门②:新充值地址被拒,且拒因是停运', g2 !== null && /停止运营/.test(g2), g2 ?? '(没拒)');

    const g3 = await rejects(() => createDepositOrder({ tenantId: T, userId: U, currency: 'CNY', amount: '100' }));
    check('关门③:新法币充值单被拒,且拒因是停运', g3 !== null && /停止运营/.test(g3), g3 ?? '(没拒)');

    // 六合彩的闸在 placeBets 最前面(期次查询之前),假 drawId 也能验到 ——
    // 若拒绝文案是「期次不存在」而不是「停止运营」,说明闸接在了错误的位置。
    const g4 = await rejects(() => placeBets({ tenantId: T, userId: U, drawId: 'x', play: 'tema', entries: [{ option: '01', amountCents: 100n }] }));
    check('关门④:六合彩下注被拒,且拒因是停运不是期次', g4 !== null && /停止运营/.test(g4), g4 ?? '(没拒)');

    // 三方钱包:闸在停用判定上,三家各自转成自家错误码 ——
    // 这里钉**判定本身** + 三家源码各有一个调用点(行为已由各自钱包 E2E 的形态覆盖;
    // 直调三家 bet 需要签名与供应商夹具,判定 + 接线断言是此处的合理粒度)。
    // §3.3 起接线必须是 **Fresh 直读版**(tenantSuspendedFresh):租户行进缓存后,
    // 行版判定的输入可能滞后 10s —— 停用后还能下注 10 秒。行为侧同批验证:
    // 真调 Fresh 判定,断言它读的是库里此刻的 status。
    check('关门⑤:停用谓词判定为真(行版,给拿着新行的调用方用)', tenantSuspended(tenant) === true);
    check('关门⑤ʹ:Fresh 直读判定为真(资金入口用的那份)', (await tenantSuspendedFresh(tenant.id)) === true);
    const { readFileSync } = await import('node:fs');
    for (const [name, file] of [
      ['cryptogame', 'src/integrations/cryptogame/wallet.ts'],
      ['elitehubz', 'src/integrations/elitehubz/wallet.ts'],
    ] as const) {
      const src = readFileSync(file, 'utf8');
      const wired = /await tenantSuspendedFresh\(/.test(src);
      check(`关门⑥:${name} 钱包的下注路径接了 Fresh 停用判定`, wired, wired ? '' : '没接(或退回了会吃缓存的行版)');
    }
    const g7 = await rejects(async () => assertTenantOperational(tenant));
    check('关门⑦:注册用的闸(assertTenantOperational)对停用租户抛错', g7 !== null && g7.includes('停止运营'), g7 ?? '(没拒)');

    // 留门(逐条 —— 这半漏了,B 方案就是空话)
    const w1 = await requestWithdrawal({
      tenantId: T, userId: U, usdAmount: 5_000n, feeCents: 0n, netCents: 5_000n,
      payoutCurrency: 'USDT', payoutAmount: '50', rate: 1, network: 'ARBITRUM_SEPOLIA',
      payoutTokenContract: networkConfig('ARBITRUM_SEPOLIA').payoutToken?.contract ?? '',
      payoutTokenDecimals: networkConfig('ARBITRUM_SEPOLIA').payoutToken?.decimals ?? 0,
      toAddress: '0x000000000000000000000000000000000000dEaD',
    });
    check('留门①:停用后玩家仍能申请提现', !!w1.id);

    const w2 = await rejects(() => approveWithdrawal({ transactionId: w1.id, tenantId: T, actorLabel: 'e2e', isPlatform: false }));
    check('留门②:停用后运营仍能审批放行', w2 === null, w2 ?? '');

    // 在途充值照常入账:停用前发出的链上转账,确认时**不能拒**(拒收 = 玩家的钱消失)。
    // 直调确认路径:先造一张停用前的 CONFIRMING 单(地址闸在创建侧,这里绕过创建直接落库,
    // 模拟"停用前已拿到地址、链上已在途"的真实时序)。
    const order = await prisma.depositOrder.create({
      data: {
        tenantId: T, userId: U, method: 'CRYPTO', channel: 'chain-watch', status: 'CONFIRMING',
        requestedCurrency: 'USDT', requestedAmount: '20', network: 'ARBITRUM_SEPOLIA',
        address: '0x000000000000000000000000000000000000bEEF', txHash: `0x${'d'.repeat(64)}`,
      },
    });
    const balBefore = (await prisma.account.findFirst({ where: { tenantId: T, userId: U, type: 'USER' } }))?.balance ?? 0n;
    const w3 = await rejects(() => confirmCryptoDeposit({ orderId: order.id, txHash: order.txHash!, confirmations: 12, amount: '20' }));
    const balAfter = (await prisma.account.findFirst({ where: { tenantId: T, userId: U, type: 'USER' } }))?.balance ?? 0n;
    check('留门③:在途充值确认后照常入账(链上已打出的钱不许拒收)', w3 === null && balAfter - balBefore === 2_000n, w3 ?? `入账 ${balAfter - balBefore}`);

    // ── 恢复:重新启用后一切照常(停用必须可逆)─────────────────────────────
    tenant = await prisma.tenant.update({ where: { id: T }, data: { status: 'ACTIVE' } });
    const r1 = await rejects(() => playGame({ gameCode: 'dice', userId: U, tenantId: T, currency: 'USD', betAmount: 100n, params: { target: 50, direction: 'over' }, tenant }));
    check('恢复:重新启用后下注恢复', r1 === null, r1 ?? '');
  } finally {
    await prisma.seedState.deleteMany({ where: { userId: U } });
    for (const m of ['auditLog', 'notification', 'eventDispatch', 'analyticsEvent', 'riskFlag', 'lotteryBet', 'lotteryDraw',
      'transaction', 'depositOrder', 'depositAddress', 'gameRound'] as const) {
      // @ts-expect-error 动态模型名,清理专用
      await prisma[m].deleteMany({ where: { tenantId: T } });
    }
    await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: T } } });
    await prisma.journalEntry.deleteMany({ where: { tenantId: T } });
    await prisma.account.deleteMany({ where: { tenantId: T } });
    await prisma.user.deleteMany({ where: { tenantId: T } });
    await prisma.tenant.delete({ where: { id: T } });
  }
  console.log(failedCount ? `\n租户停用 E2E:${failedCount} 条失败\n` : '\n租户停用 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
