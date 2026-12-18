// 充值入账 · 服务层 E2E(betting_test 专用)。
//
// ── 为什么它到 2026-08-10 才存在 ──────────────────────────────────────────
// 盘点查出:充值入账这条路径**在 41 套回归里一条 E2E 都没有**,而任务清单
// (#64「E2E + 单测」)与 `product-architecture.md`(18 处资损修复「逐条 E2E 复现」)
// 都写着做过 —— 脚本已经不在了,声称还留着。
// change-discipline 记过这条:**一条指着不存在文件的「已测」比写「未测」更糟**,
// 它让人不再去看这个维度。这次栽在充提。
//
// 入账侧的护栏都是「不报错、账目自洽、只有对账才发现」那一类:
//   幂等锚(txHash:logIndex)· 链重组守卫 · 事务内锁行复检 · 确认数门槛 ·
//   最小额门槛 · 测试网价值隔离 · 地址归属
// 少任何一条,表现都是**余额悄悄多了一笔**或**玩家的钱悄悄没了**。
// 所以这里真的调 `creditCryptoTransfer`,每一条都数余额。
//
// ⚠️ 用例里有一条钉的是**当前行为而非理想行为**(低于最小额零记录),
// 它标着「待修」——改的时候连断言一起改,别让它变成「这样是对的」的证据。
import { prisma } from '../src/lib/prisma';
import { creditCryptoTransfer } from '../src/lib/deposits';
import { networkConfig } from '../src/lib/networks';
import { getOrCreateAccount } from '../src/lib/ledger';
import { usdCentsFromBaseUnits, payoutBaseUnits } from '../src/lib/fundsMath';
import { fixtureUser } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const NETWORK = 'ARBITRUM_SEPOLIA' as const; // EVM 测试网;非生产运行时允许
const TAG = 'e2e-dep';

/** 造一个本次专用的假地址(合法 EVM 形状,不与任何真地址冲突)。 */
function fakeAddress(seed: string): string {
  const hex = Buffer.from(seed).toString('hex').padEnd(40, '0').slice(0, 40);
  return `0x${hex}`;
}

async function balanceCents(tenantId: string, userId: string): Promise<bigint> {
  const acc = await prisma.account.findFirst({ where: { tenantId, userId, type: 'USER', currency: 'USD' } });
  return acc?.balance ?? 0n;
}

async function main() {

  // ── 前置断言:夹具真的能产出所需的区分度 ────────────────────────────────
  // (纪律:依赖外部数据集/配置的用例,先断言夹具够用,否则整条维度空转而全绿。
  //  合约地址为空时 `creditCryptoTransfer` 照样会跑,但它测的就不是真实配置了。)
  const cfg = networkConfig(NETWORK);
  // 2026-09-01 多代币:夹具用这条链的**第一个**代币(= 出款代币),与改造前同一个。
  const TOKEN = cfg.tokens[0];
  check('前置:测试链的代币合约已配置', !!TOKEN, TOKEN?.contract || '(空)');
  check('前置:代币小数位 = 6', TOKEN.decimals === 6, String(TOKEN.decimals));
  check('前置:需要的确认数 > 1(否则「确认数不足」那条用例走不到)', cfg.confirmations > 1, String(cfg.confirmations));
  if (failed) { console.error('前置不满足,后面的断言会空转,直接停'); process.exit(1); }

  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const alice = await fixtureUser('alice');
  const { tenantId, id: userId } = alice;

  const mine = fakeAddress(`${TAG}-mine`);
  const foreign = fakeAddress(`${TAG}-foreign`); // 不建 DepositAddress 行 = 不属于本站
  const madeOrders: string[] = [];

  try {
    // 本次专用的充值地址(热窗口拉满,免得被 TTL 影响)
    await prisma.depositAddress.deleteMany({ where: { family: 'EVM', address: { in: [mine, foreign] } } });
    await prisma.depositAddress.create({
      data: {
        tenantId, userId, family: 'EVM', address: mine, derivationIndex: 999_000,
        watchUntil: new Date(Date.now() + 86_400_000),
      },
    });
    await getOrCreateAccount(prisma, { tenantId, type: 'USER', currency: 'USD', userId });

    // 金额:$25.00 → 25_000_000 最小单位(6 位小数)
    const CENTS = 2_500n;
    const BASE = payoutBaseUnits(CENTS, TOKEN.decimals);
    check('夹具自检:换算与入账口径同源', usdCentsFromBaseUnits(BASE, TOKEN.decimals) === CENTS);

    const before = await balanceCents(tenantId, userId);

    // ── ① 确认数不足:不入账,但要留下「确认中」的痕迹 ────────────────────
    // 少了这条,玩家转完账后在页面上什么都看不到,只能等或者找客服。
    // **每次跑用不同的交易号**(2026-09-01)。同一次跑内仍然重复提交同一个号 ——
    // 那正是下面要测的幂等;但**跨次跑必须不同**,否则第二次跑会撞上账本层新的
    // 幂等锚(`deposit:chain:<channel>:<txHash>:<logIndex>`,2026-09-01 加)而拒绝入账。
    //
    // 为什么不改成"清理时把凭证也删掉":上面那句注释说得对 ——
    // **账本只追加,清它等于破坏不变量**。让夹具自己每次换个号才是对的方向。
    //
    // 顺带说明这次失败暴露的一件真事:改之前,把充值订单删掉(比如一次数据修复)
    // 之后,**同一笔链上转账能被再入账一次** —— 因为幂等只长在订单表上。
    // 现在锚也长在账本上,那条路堵死了。
    const RUN = Date.now().toString(16);
    const mkTx = (marker: string) => `0x${(marker + RUN).padEnd(64, '0')}`;
    const tx1 = mkTx('a1');
    const r1 = await creditCryptoTransfer({ network: NETWORK, token: TOKEN, txHash: tx1, logIndex: 0, toAddress: mine, baseUnits: BASE, confirmations: 1 });
    check('①确认数不足 → 不入账', r1.status === 'confirming', r1.status + (r1.reason ? `(${r1.reason})` : ''));
    check('①余额未变', (await balanceCents(tenantId, userId)) === before);
    const o1 = await prisma.depositOrder.findUnique({ where: { channel_externalId: { channel: NETWORK.toLowerCase(), externalId: `${tx1}:0` } } });
    check('①留下了「确认中」订单', o1?.status === 'CONFIRMING', String(o1?.status));
    if (o1) madeOrders.push(o1.id);

    // ── ② 达确认数 → 入账,余额与账本都要动 ────────────────────────────
    const r2 = await creditCryptoTransfer({ network: NETWORK, token: TOKEN, txHash: tx1, logIndex: 0, toAddress: mine, baseUnits: BASE, confirmations: cfg.confirmations });
    check('②达确认数 → 入账', r2.status === 'credited', r2.status + (r2.reason ? `(${r2.reason})` : ''));
    const afterCredit = await balanceCents(tenantId, userId);
    check('②余额 +$25.00', afterCredit - before === CENTS, `${afterCredit - before}`);
    const o2 = await prisma.depositOrder.findUnique({ where: { channel_externalId: { channel: NETWORK.toLowerCase(), externalId: `${tx1}:0` } } });
    check('②同一张单子从「确认中」翻到「已入账」,没有另起一张', o2?.id === o1?.id && o2?.status === 'CREDITED', `${o2?.status}`);
    check('②账本分录已挂在这张单上', !!o2?.creditJournalId);

    // `deposit.credited` **与入账同事务**:它是充值奖励/推广里程碑的触发底座,
    // 丢了就是静默停发(而账目全对)。所以这里数的是事件行,不是「函数被调过」。
    const ev = await prisma.analyticsEvent.findFirst({ where: { tenantId, userId, type: 'deposit.credited', payload: { path: ['orderId'], equals: o2?.id } } });
    check('②入账同时落了 deposit.credited 事件', !!ev, ev ? '' : '缺事件 → 充值奖励与里程碑会静默停发');

    // ── ③ 同一笔重投(扫链重叠/补记撞车)→ 不许再入一次 ──────────────────
    const r3 = await creditCryptoTransfer({ network: NETWORK, token: TOKEN, txHash: tx1, logIndex: 0, toAddress: mine, baseUnits: BASE, confirmations: cfg.confirmations });
    check('③重投 → 跳过', r3.status === 'skipped' && r3.reason === 'already_credited', `${r3.status}/${r3.reason}`);
    check('③余额没有第二次增加', (await balanceCents(tenantId, userId)) === afterCredit);

    // ── ④ 链重组:同一笔转账在新块里换了 logIndex ──────────────────────
    // 幂等锚是 `txHash:logIndex`,重组换了 logIndex 就绕过了锚 —— 少了这道守卫,
    // **同一笔链上资金会入账两次**,而且两张单子看起来都合法。
    const r4 = await creditCryptoTransfer({ network: NETWORK, token: TOKEN, txHash: tx1, logIndex: 7, toAddress: mine, baseUnits: BASE, confirmations: cfg.confirmations });
    check('④重组换了 logIndex → 仍然跳过', r4.status === 'skipped', `${r4.status}/${r4.reason}`);
    check('④余额没有被重组重复入账', (await balanceCents(tenantId, userId)) === afterCredit);

    // ── ⑤ 低于最小充值额 → 不入账,但**要留痕**(2026-08-11 已修)──────────
    // 修之前的表现是「钱到了地址,既不入账、也不建单、也不告警」—— 玩家和运营都看不到。
    // 现在建一条 FAILED 单并写明原因。**灰尘(不足一分)仍然不留痕**,
    // 否则公链上的骚扰转账会把订单页刷满、真信号被埋掉。
    const txSmall = mkTx('a5');
    const r5 = await creditCryptoTransfer({ network: NETWORK, token: TOKEN, txHash: txSmall, logIndex: 0, toAddress: mine, baseUnits: 1n, confirmations: cfg.confirmations });
    check('⑤低于最小充值额 → 不入账', r5.status === 'skipped' && r5.reason === 'below_min', `${r5.status}/${r5.reason}`);
    check('⑤余额未变', (await balanceCents(tenantId, userId)) === afterCredit);
    const oSmall = await prisma.depositOrder.findUnique({ where: { channel_externalId: { channel: NETWORK.toLowerCase(), externalId: `${txSmall}:0` } } });
    // 1 base unit(6 位小数)= 0.000001 USDC,不足一分 → 按灰尘处理,不留痕。
    check('⑤灰尘转账不留痕(否则订单页会被骚扰转账刷满)', oSmall === null, oSmall ? '灰尘也建单了' : '未建单');

    // 而「真的想充值但差一点」的那种要留痕:$0.50,低于 $1 门槛。
    const txNearMin = mkTx('a9');
    const NEAR = payoutBaseUnits(50n, TOKEN.decimals); // $0.50
    const r5b = await creditCryptoTransfer({ network: NETWORK, token: TOKEN, txHash: txNearMin, logIndex: 0, toAddress: mine, baseUnits: NEAR, confirmations: cfg.confirmations });
    check('⑤差一点的充值仍不入账', r5b.status === 'skipped' && r5b.reason === 'below_min', `${r5b.status}/${r5b.reason}`);
    check('⑤余额未变', (await balanceCents(tenantId, userId)) === afterCredit);
    const oNear = await prisma.depositOrder.findUnique({ where: { channel_externalId: { channel: NETWORK.toLowerCase(), externalId: `${txNearMin}:0` } } });
    check('⑤**留下了痕迹**,玩家和运营都看得到这笔钱', oNear?.status === 'FAILED', String(oNear?.status));
    const nearMeta = (oNear?.metadata ?? {}) as Record<string, unknown>;
    check('⑤痕迹里写明了原因与门槛,运营不用猜', nearMeta.skipped === 'below_min' && !!nearMeta.minUsdCents,
      JSON.stringify({ skipped: nearMeta.skipped, min: nearMeta.minUsdCents, got: nearMeta.receivedUsdCents }));

    // ── ⑥ 不属于本站的地址 → 跳过 ──────────────────────────────────────
    const r6 = await creditCryptoTransfer({ network: NETWORK, token: TOKEN, txHash: `0x${'a6'.repeat(32)}`, logIndex: 0, toAddress: foreign, baseUnits: BASE, confirmations: cfg.confirmations });
    check('⑥地址不属于本站 → 跳过', r6.status === 'skipped' && r6.reason === 'address_not_owned', `${r6.status}/${r6.reason}`);
    check('⑥余额未变', (await balanceCents(tenantId, userId)) === afterCredit);

    // ── ⑦ 测试网价值隔离:生产运行时不许入账测试币 ────────────────────────
    // 这道闸失效 = 有人往测试网地址打不值钱的测试币,平台按真钱入账。
    const savedNodeEnv = process.env.NODE_ENV;
    const savedAllow = process.env.ALLOW_TESTNET_DEPOSITS;
    try {
      // `process.env` 只收可写可枚举的数据描述符,`defineProperty` 会直接抛 ——
      // 而 TS 把 NODE_ENV 标成只读,所以绕一层 Record 赋值。
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      delete process.env.ALLOW_TESTNET_DEPOSITS;
      const r7 = await creditCryptoTransfer({ network: NETWORK, token: TOKEN, txHash: `0x${'a7'.repeat(32)}`, logIndex: 0, toAddress: mine, baseUnits: BASE, confirmations: cfg.confirmations });
      check('⑦生产运行时:测试网充值被拒', r7.status === 'skipped' && r7.reason === 'network_not_allowed', `${r7.status}/${r7.reason}`);
      check('⑦余额未变', (await balanceCents(tenantId, userId)) === afterCredit);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = savedNodeEnv;
      if (savedAllow !== undefined) process.env.ALLOW_TESTNET_DEPOSITS = savedAllow;
    }

    // ── ⑧ 收口:整轮下来账本只多了一笔 DEPOSIT ─────────────────────────
    // 逐条断言都可能各自成立而合起来错(比如某条路径悄悄多记了一笔分录)。
    const entries = await prisma.journalEntry.count({ where: { tenantId, type: 'DEPOSIT', reference: o2?.id } });
    check('⑧这张单只对应一条充值分录', entries === 1, String(entries));
  } finally {
    // 清理:订单 + 地址 + 事件。**不清账本**(账本只追加,清它等于破坏不变量);
    // 余额留在 alice 身上不影响别的用例(它们各自记录自己的前后差)。
    const channel = NETWORK.toLowerCase();
    // 带上 tenantId:只按「渠道 + 0xa 开头」删,会把共享库里别的租户在同一条链上的充值单一起删掉(L-141 同类)
    await prisma.depositOrder.deleteMany({ where: { tenantId, channel, externalId: { startsWith: '0xa' } } }).catch(() => {});
    await prisma.depositAddress.deleteMany({ where: { family: 'EVM', address: { in: [mine, foreign] } } }).catch(() => {});
  }

  console.log(failed ? '\n充值入账 E2E:失败' : '\n充值入账 E2E:全部通过');
  process.exit(failed);
}

main().catch((e) => { console.error(e); process.exit(1); });
