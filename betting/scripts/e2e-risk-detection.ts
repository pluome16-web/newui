// 风控检测的**行为验证** E2E(betting_test 专用)。2026-08-26 生产就绪复评第 4 项。
//
// ── 为什么非要有这条 ──────────────────────────────────────────────────────
// 复评查出:`risk.ts` 有 9 个评估器、接线覆盖每条资金路径,而**没有一条用例证明
// "喂它一个真实的滥用形态,它真的会抓到"**。这类防线的失败形态是最坏的一种:
// 界面上一切正常、任务全绿、没有任何报错,只是**没人被标记** —— 而运营以为有人在看。
// 源码守卫在这里帮不上忙:它只能证明"调用点存在",证明不了阈值判对了、
// 数据源查对了、租户作用域没串。
//
// ── 两个方向都必须钉 ─────────────────────────────────────────────────────
// 「该抓的抓到」和「正常行为不许报」一样重要。风控误报的代价是**运营从此不看风控页**,
// 那等于防线不存在(与项目里「一行永远黄着的卡」同一个判据)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-risk-detection.ts

import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { requestAsyncStorage } from 'next/dist/client/components/request-async-storage.external';
import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import { prisma } from '../src/lib/prisma';
import {
  evaluateBetRisk, evaluateBigWin, evaluateWithdrawalRisk, evaluateDepositRisk,
  evaluateChargebackRisk, evaluateMultiAccount, RISK_RULE_DEFAULTS, riskTypeLabel,
  _setReviewMarkFaultForTest, type ReviewMarkFault,
} from '../src/lib/risk';
import { cancelBet } from '../src/lib/lottery';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { POST as withdrawPOST } from '../src/app/api/wallet/withdraw/route';
import type { Tenant } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

const CUR = 'USD';
const usd = (n: number) => BigInt(Math.round(n * 100)); // 分

async function flagsOf(userId: string, type?: string) {
  return prisma.riskFlag.findMany({ where: { userId, ...(type ? { type } : {}) }, select: { type: true, severity: true } });
}
async function hasFlag(userId: string, type: string): Promise<boolean> {
  return (await flagsOf(userId, type)).length > 0;
}
async function clearFlags(userId: string) {
  await prisma.riskFlag.deleteMany({ where: { userId } });
}

// ── 在合成的请求上下文里调**真实提现接口**(⑬ 用)─────────────────────────────
// 提现接口读会话走 `next/headers` 的 `cookies()`,它只在 Next 的请求上下文里可用。脚本里没有那个上下文,
// 所以这里给 Next 的请求存储接一个真的 AsyncLocalStorage(脚本进程里它是个「永远拿不到」的占位实现),
// 再把「带会话 cookie 的请求」塞进去调 `POST`。这样跑的是**接口本体**(建单 → 四道判定 → 合成 → 自动放行),
// 不是替它重写一遍 —— 判定层对、接线错的故障形态只有这样才看得见(纪律 ②⁗)。
// 依赖 Next 内部路径:Next 升级挪了文件时这里会**当场红**(找不到模块),不会静默。
let scopeAls: AsyncLocalStorage<unknown> | null = null;
async function inRequestScope<T>(cookie: string, f: () => Promise<T>): Promise<T> {
  const store = requestAsyncStorage as unknown as { run: <R>(s: unknown, g: () => R) => R; getStore: () => unknown };
  if (!scopeAls) {
    scopeAls = new AsyncLocalStorage<unknown>();
    const als = scopeAls;
    store.run = (s, g) => als.run(s, g);
    store.getStore = () => als.getStore();
  }
  const headers = new Headers({ cookie });
  return store.run({ headers, cookies: new RequestCookies(headers) }, f);
}

async function main() {

  const slug = `e2e-risk-${Date.now()}`;
  // 用**平台默认阈值**跑,不自定义 —— 默认值才是真实租户开箱后的样子。
  // 前置断言:默认值真的是我们以为的那些(阈值被改了而用例照旧 = 用例在测一个不存在的世界)。
  check('前置:平台默认阈值与用例假设一致',
    RISK_RULE_DEFAULTS.largeBet.thresholdUsd === 100 && RISK_RULE_DEFAULTS.betVelocity.perMin === 30
    && RISK_RULE_DEFAULTS.largeWithdrawal.thresholdUsd === 500 && RISK_RULE_DEFAULTS.largeDeposit.thresholdUsd === 2000
    && RISK_RULE_DEFAULTS.bigWin.thresholdUsd === 1000 && RISK_RULE_DEFAULTS.multiAccount.minAccounts === 3,
    JSON.stringify({ lb: RISK_RULE_DEFAULTS.largeBet.thresholdUsd, bv: RISK_RULE_DEFAULTS.betVelocity.perMin }));

  const tenant = await prisma.tenant.create({ data: { slug, name: '风控验收', config: {} } }) as Tenant;
  const mk = (n: string) => prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-${n}`, passwordHash: 'x'.repeat(60) } });
  const [whale, normal, m1, m2, m3] = await Promise.all([mk('whale'), mk('normal'), mk('m1'), mk('m2'), mk('m3')]);

  try {
    // ── ① 大额下注:超阈值抓,阈值内不抓 ─────────────────────────────────
    await evaluateBetRisk({ tenant, userId: whale.id, currency: CUR, betAmount: usd(150) });
    check('①$150 下注被标记 large_bet(阈值 $100)', await hasFlag(whale.id, 'large_bet'));
    await evaluateBetRisk({ tenant, userId: normal.id, currency: CUR, betAmount: usd(20) });
    check('①$20 下注**不许**报(误报会让运营从此不看风控页)', !(await hasFlag(normal.id, 'large_bet')));

    // 分档:5 倍阈值以上是 HIGH,否则 MEDIUM —— 档位错了,人工审的优先级就错了
    await clearFlags(whale.id);
    await evaluateBetRisk({ tenant, userId: whale.id, currency: CUR, betAmount: usd(600) });
    const big = await flagsOf(whale.id, 'large_bet');
    check('①$600(≥5×阈值)判 HIGH', big[0]?.severity === 'HIGH', big[0]?.severity ?? '无');

    // ── ② 下注频次:一分钟内注数超限 ─────────────────────────────────────
    // 真造 30 局注单(评估器读的是 GameRound/ProviderTransaction/LotteryBet 三源之和)
    const speedy = await mk('speedy');
    await prisma.gameRound.createMany({
      data: Array.from({ length: 30 }, (_, i) => ({
        tenantId: tenant.id, userId: speedy.id, game: 'dice', currency: CUR,
        betAmount: 100n, payoutAmount: 0n, status: 'SETTLED' as const,
        serverSeed: 's', serverSeedHash: 'h', clientSeed: `c${i}`, nonce: i + 1, params: {}, result: {},
      })),
    });
    await evaluateBetRisk({ tenant, userId: speedy.id, currency: CUR, betAmount: 100n });
    check('②一分钟 30 注触发 bet_velocity(阈值 30/分)', await hasFlag(speedy.id, 'bet_velocity'));
    check('②同一轮里不会顺带误报大额(这一注只有 $1)', !(await hasFlag(speedy.id, 'large_bet')));

    // ── ③ 大额中奖 ───────────────────────────────────────────────────────
    await evaluateBigWin({ tenant, userId: whale.id, currency: CUR, payoutAmount: usd(1500), source: 'dice' });
    check('③$1500 中奖被标记 big_win(阈值 $1000)', await hasFlag(whale.id, 'big_win'));
    await evaluateBigWin({ tenant, userId: normal.id, currency: CUR, payoutAmount: usd(50), source: 'dice' });
    check('③$50 中奖不许报', !(await hasFlag(normal.id, 'big_win')));

    // ── ④ 大额充值 / 充值频次 ────────────────────────────────────────────
    await evaluateDepositRisk({ tenantId: tenant.id, userId: whale.id, amountCents: usd(2500), currency: CUR });
    check('④$2500 充值被标记 large_deposit(阈值 $2000)', await hasFlag(whale.id, 'large_deposit'));
    await evaluateDepositRisk({ tenantId: tenant.id, userId: normal.id, amountCents: usd(30), currency: CUR });
    check('④$30 充值不许报', !(await hasFlag(normal.id, 'large_deposit')));

    // ── ⑤ 大额提现 ───────────────────────────────────────────────────────
    await evaluateWithdrawalRisk({ tenant, userId: whale.id, currency: CUR, amount: usd(800) });
    check('⑤$800 提现被标记 large_withdrawal(阈值 $500)', await hasFlag(whale.id, 'large_withdrawal'));

    // ── ⑥ 拒付 ───────────────────────────────────────────────────────────
    // 判据读的是 **DepositOrder.status = REVERSED**(不是 Transaction)——
    // 按真实判据造夹具,否则用例会因为"喂错了表"而恒绿。
    await prisma.depositOrder.createMany({
      data: [1, 2].map((i) => ({
        tenantId: tenant.id, userId: whale.id, method: 'CRYPTO' as const, channel: 'e2e',
        status: 'REVERSED' as const, requestedCurrency: 'USDT', requestedAmount: `${i * 100}`,
        creditedUsdCents: usd(i * 100),
      })),
    });
    await evaluateChargebackRisk({ tenantId: tenant.id, userId: whale.id });
    check('⑥两笔退单超过 maxCount=1 → 标记 chargeback', await hasFlag(whale.id, 'chargeback'));
    await evaluateChargebackRisk({ tenantId: tenant.id, userId: normal.id });
    check('⑥没有退单的玩家不许报', !(await hasFlag(normal.id, 'chargeback')));

    // ── ⑦ 多账号关联:同 IP + 同 UA 三个账号 ─────────────────────────────
    // 评估器读的是 Session(近 windowDays 天、有 ip 的会话)
    const IP = '203.0.113.77';
    const UA = 'Mozilla/5.0 (e2e-risk shared device)';
    for (const u of [m1, m2, m3]) {
      await prisma.session.create({
        data: { userId: u.id, tokenHash: `${slug}-${u.id}`, expiresAt: new Date(Date.now() + 3_600_000), ip: IP, userAgent: UA, lastSeenAt: new Date() },
      });
    }
    await evaluateMultiAccount({ tenant, userId: m1.id });
    check('⑦同 IP+UA 的三个账号触发 multi_account(minAccounts=3)', await hasFlag(m1.id, 'multi_account'));

    // 反向:换一个 IP 的独立玩家不许被卷进来
    const lonely = await mk('lonely');
    await prisma.session.create({
      data: { userId: lonely.id, tokenHash: `${slug}-lonely`, expiresAt: new Date(Date.now() + 3_600_000), ip: '198.51.100.9', userAgent: 'other-device', lastSeenAt: new Date() },
    });
    await evaluateMultiAccount({ tenant, userId: lonely.id });
    check('⑦独立设备的玩家不许被标记(误报 = 正常玩家被人工审)', !(await hasFlag(lonely.id, 'multi_account')));

    // ── ⑧ 租户隔离:别家租户的同 IP 会话不许算进来 ─────────────────────────
    const other = await prisma.tenant.create({ data: { slug: `${slug}-other`, name: '别家' } }) as Tenant;
    const foreign = await prisma.user.create({ data: { tenantId: other.id, username: `${slug}-foreign`, passwordHash: 'x'.repeat(60) } });
    await prisma.session.create({
      data: { userId: foreign.id, tokenHash: `${slug}-foreign`, expiresAt: new Date(Date.now() + 3_600_000), ip: IP, userAgent: UA, lastSeenAt: new Date() },
    });
    await clearFlags(foreign.id);
    await evaluateMultiAccount({ tenant: other, userId: foreign.id });
    const foreignFlags = await flagsOf(foreign.id, 'multi_account');
    // 别家租户只有这一个账号用该 IP —— 若把我方三个账号算进去就会误报(隔离红线)
    check('⑧跨租户不串:别家只有 1 个账号用该 IP,不许因为我方的 3 个而报',
      foreignFlags.length === 0, `实拿 ${foreignFlags.length} 条`);

    // ── ⑨ 同一分钟内重复评估不许刷屏 ───────────────────────────────────────
    // 2026-09-19 批 2:大额投注是**行为型**,这一条仍然成立但理由换了 ——
    // 改前靠「24 小时去重窗」,改后靠「一人一类一个未结案件 + 10 分钟写入节流」
    // (第一次新开,后两次落在节流窗内、一个字都不写)。断言本身一个字没改。
    await clearFlags(whale.id);
    await evaluateBetRisk({ tenant, userId: whale.id, currency: CUR, betAmount: usd(150) });
    await evaluateBetRisk({ tenant, userId: whale.id, currency: CUR, betAmount: usd(150) });
    await evaluateBetRisk({ tenant, userId: whale.id, currency: CUR, betAmount: usd(150) });
    check('⑨一分钟内三次同类命中只落一条(案件累加)',
      (await flagsOf(whale.id, 'large_bet')).length === 1, `${(await flagsOf(whale.id, 'large_bet')).length} 条`);

    // ── ⑩ 关掉规则就必须真的不报(开关不是摆设)───────────────────────────
    const off = await prisma.tenant.create({
      data: { slug: `${slug}-off`, name: '关闭风控', config: { risk: { largeBet: { enabled: false } } } },
    }) as Tenant;
    const offUser = await prisma.user.create({ data: { tenantId: off.id, username: `${slug}-off-u`, passwordHash: 'x'.repeat(60) } });
    await evaluateBetRisk({ tenant: off, userId: offUser.id, currency: CUR, betAmount: usd(999) });
    check('⑩租户关掉 largeBet 后 $999 也不报(开关真的被读)', !(await hasFlag(offUser.id, 'large_bet')));

    // ── ⑪ 充值后投注不足(穿透):下了又退回的注不许算成已投注 ──────────────────
    // PRD docs/prd/2026-09-13-withdrawal-pass-through-refunds.md §4(战役「六合彩修复」T24)。
    // 每条用例单独一个玩家:打标按「玩家 + 类型」60 分钟去重,共用一个人的话后一条看到的是前一条的标。
    check('⑪前置:穿透检查默认开 · 30% · 72 小时(下面的金额按它算)',
      RISK_RULE_DEFAULTS.passThrough.enabled && RISK_RULE_DEFAULTS.passThrough.minWagerRatioPct === 30
      && RISK_RULE_DEFAULTS.passThrough.windowHours === 72, JSON.stringify(RISK_RULE_DEFAULTS.passThrough));
    const HOUR = 3_600_000;
    const deposit = (userId: string, cents: bigint) => prisma.depositOrder.create({
      data: { tenantId: tenant.id, userId, method: 'CRYPTO', channel: 'e2e', status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: String(cents / 100n), creditedUsdCents: cents, creditedAt: new Date() },
    });
    /** 建一笔待审提现并评估,返回单号。金额 $50,远低于大额提现阈值,不会被别的规则顺带转人工。 */
    const withdraw = async (userId: string) => {
      const wd = await prisma.transaction.create({ data: { tenantId: tenant.id, userId, type: 'WITHDRAWAL', status: 'PENDING', currency: CUR, amount: usd(50) } });
      await evaluateWithdrawalRisk({ tenant, userId, currency: CUR, amount: usd(50), withdrawalId: wd.id });
      return wd.id;
    };
    /** 这笔提现的结局:有没有穿透打标 · 提现单有没有因穿透转人工 · 打标详情。 */
    const outcome = async (userId: string, withdrawalId: string) => {
      const flag = await prisma.riskFlag.findFirst({ where: { userId, type: 'pass_through' }, select: { detail: true } });
      const wd = await prisma.transaction.findUnique({ where: { id: withdrawalId }, select: { metadata: true } });
      const meta = (wd?.metadata ?? {}) as { riskReview?: boolean; reviewReasons?: Array<{ type?: string }> };
      return {
        flagged: flag !== null,
        review: meta.riskReview === true && (meta.reviewReasons ?? []).some((r) => r.type === 'pass_through'),
        detail: (flag?.detail ?? null) as Record<string, unknown> | null,
      };
    };
    type Outcome = Awaited<ReturnType<typeof outcome>>;
    const show = (o: Outcome) => `打标=${o.flagged} 转人工=${o.review} detail=${JSON.stringify(o.detail)}`;
    /** 三个扣除字段:被点名的那一源 = 10000,另外两源 = 0(扣到别的源头上也是错)。 */
    const deducted = (o: Outcome, key: 'selfVoidedCents' | 'providerRefundedCents' | 'lotteryCanceledOrVoidedCents') =>
      (['selfVoidedCents', 'providerRefundedCents', 'lotteryCanceledOrVoidedCents'] as const)
        .every((k) => o.detail?.[k] === (k === key ? '10000' : '0'));
    // ── 下注时刻一律显式给,**不许落到数据库默认值**(2026-09-19 修飘)──────────────
    //
    // PT-4 的五个下注聚合都卡 `createdAt: { gte: windowStart, lt: now }`,而那个 `now` 是
    // **应用进程**的钟(`risk.ts` 里 `const now = new Date()`)。这些夹具原来不传 `createdAt`,
    // 于是取的是 **数据库**的钟(`@default(now())`)—— CI 里 Postgres 是独立的服务容器,
    // 两个钟不是同一个。**库的钟快哪怕几百毫秒,这一注就落在上界之外**,
    // 三个来源一起变 0 → 本该不打标的用例被打标。
    //
    // 表现正是「飘」:同一份代码,#105 红两条、#108 红一条、#109 红两条、重跑又换成另外两条 ——
    // 每次红的断言都不一样,因为落在窗外的是哪几笔取决于那一刻的时钟差与机器快慢。
    // 本机不飘,是因为进程与库同机同钟。
    //
    // ⚠️ **这个上界在生产上是对的,一个字不能动**:它是 2026-09-18 风控整改 T01 加的,
    // 堵的是「写库时钟快几秒 → 刚下又被全额退款的注算进下注、退款却没扣 → 套现单被放行」。
    // 所以修在夹具:把下注时刻钉在**过去 60 秒**,远离上界,时钟差几秒也跨不过去;
    // 它离 72 小时的下界还很远,窗内判定不受影响。
    //
    // **默认值写进 helper 而不是逐个调用点补** —— 逐个补的话,下一条用例照样会忘,
    // 而忘了的表现不是报错,是这条用例开始偶尔红(纪律:让坏状态不可达)。
    // 要测「晚于此刻」的用例仍然显式传 `at`(见 ⑪时钟错位)。
    const BET_AT = new Date(Date.now() - 60_000);
    const round = (userId: string, cents: bigint, status: 'SETTLED' | 'VOID', seed: string, t = tenant.id, at: Date = BET_AT) => prisma.gameRound.create({
      data: { tenantId: t, userId, game: 'dice', currency: CUR, betAmount: cents, payoutAmount: 0n, status, serverSeed: 's', serverSeedHash: 'h', clientSeed: seed, nonce: 1, params: {}, result: {}, createdAt: at },
    });
    const pv = (userId: string, type: 'BET' | 'REFUND', ref: string, cents: bigint, o: { refunds?: string; createdAt?: Date; tenantId?: string } = {}) => ({
      provider: 'e2e', tenantId: o.tenantId ?? tenant.id, userId, type, txRef: `${slug}-${ref}`, amount: cents, currency: CUR, gameCode: 'e2e:pt',
      ...(o.refunds ? { refundsTxRef: `${slug}-${o.refunds}` } : {}), createdAt: o.createdAt ?? BET_AT,
    });
    const openDraw = await prisma.lotteryDraw.create({ data: { tenantId: tenant.id, issue: `${slug}-open`, status: 'OPEN', closeAt: new Date(Date.now() + HOUR) } });
    const lotBet = (userId: string, cents: bigint, status: 'PENDING' | 'DRAWN' | 'CANCELED' = 'PENDING', drawId = openDraw.id, t = tenant.id, at: Date = BET_AT) => prisma.lotteryBet.create({
      data: { tenantId: t, userId, drawId, play: 'tema', option: '1', oddsMilli: 40_000, amountCents: cents, status, createdAt: at, ...(status === 'DRAWN' ? { payoutCents: cents, settledAt: at } : {}) },
    });

    // 对照组:充了不玩就提 —— 修前修后都必须抓到(先证明测量工具是对的)
    const ptCtl = await mk('pt-ctl');
    await deposit(ptCtl.id, usd(100));
    const ctl = await outcome(ptCtl.id, await withdraw(ptCtl.id));
    check('⑪对照:充 $100 一注不下就提现 → 打标并转人工', ctl.flagged && ctl.review, show(ctl));

    // 绕过一 · 六合彩:下注 $100 → 封盘前撤单(走真实撤单函数,状态与退款都是它写的)→ 提现
    const ptLot = await mk('pt-lottery');
    await deposit(ptLot.id, usd(100));
    const lb = await lotBet(ptLot.id, usd(100));
    await cancelBet(tenant.id, ptLot.id, lb.id);
    const lot = await outcome(ptLot.id, await withdraw(ptLot.id));
    check('⑪绕过一 · 六合彩:充 $100 → 下注 $100 → 撤单 → 提现,必须打标并转人工', lot.flagged && lot.review, show(lot));
    check('⑪绕过一 · detail:六合彩撤单作废扣除 = 10000,另两源 = 0', deducted(lot, 'lotteryCanceledOrVoidedCents'), show(lot));

    // 绕过二 · 自研:生产代码当前没有写作废局的路径,用夹具直接写一条下注 $100 的 VOID 局
    const ptSelf = await mk('pt-self');
    await deposit(ptSelf.id, usd(100));
    await round(ptSelf.id, usd(100), 'VOID', 'pt-void');
    const self = await outcome(ptSelf.id, await withdraw(ptSelf.id));
    check('⑪绕过二 · 自研:充 $100 → 作废局 $100 → 提现,必须打标并转人工', self.flagged && self.review, show(self));
    check('⑪绕过二 · detail:自研作废扣除 = 10000,另两源 = 0', deducted(self, 'selfVoidedCents'), show(self));

    // 绕过三 · 三方:下注 $100 → 对方全额退款(REFUND 回指原注)→ 提现
    const ptPv = await mk('pt-provider');
    await deposit(ptPv.id, usd(100));
    await prisma.providerTransaction.createMany({ data: [pv(ptPv.id, 'BET', 'pv-b', usd(100)), pv(ptPv.id, 'REFUND', 'pv-r', usd(100), { refunds: 'pv-b' })] });
    const prov = await outcome(ptPv.id, await withdraw(ptPv.id));
    check('⑪绕过三 · 三方:充 $100 → 下注 $100 → 被退款 → 提现,必须打标并转人工', prov.flagged && prov.review, show(prov));
    check('⑪绕过三 · detail:三方退款扣除 = 10000,另两源 = 0', deducted(prov, 'providerRefundedCents'), show(prov));

    // 时钟错位(2026-09-18 风控整改 T01,盘点 #19):原注的 createdAt 比评估时的「此刻」晚几秒
    // (写库那台机器 / 数据库的时钟快了),随后被全额退款。下注侧与退款回查必须用同一个上界 ——
    // 原来下注侧只卡下界、退款回查卡到此刻:这笔注算进了下注、退款却没扣,$100 投注 ≥ 30% 门槛 → 放行。
    // 这是 CI 上「绕过三」偶发红最可能的来源;这里把「晚几秒」钉成确定的 5 秒。
    const ptSkew = await mk('pt-skew');
    await deposit(ptSkew.id, usd(100));
    await prisma.providerTransaction.createMany({ data: [
      pv(ptSkew.id, 'BET', 'skew-b', usd(100), { createdAt: new Date(Date.now() + 5_000) }),
      pv(ptSkew.id, 'REFUND', 'skew-r', usd(100), { refunds: 'skew-b' }),
    ] });
    const skew = await outcome(ptSkew.id, await withdraw(ptSkew.id));
    check('⑪时钟错位:原注晚于「此刻」5 秒、被全额退款 → 仍须打标并转人工(下注与退款共用同一个上界)',
      skew.flagged && skew.review, show(skew));

    // 正常不误伤:恰好卡在阈值上 —— $10 自研 + $10 三方 + 六合彩待开奖 $5 + 和局 $5 = $30 = 30%。
    // 待开奖或和局任一被错排除就只剩 $25 → 误报,所以这条同时钉「和局 / 待开奖照算」。
    const ptOk = await mk('pt-normal');
    await deposit(ptOk.id, usd(100));
    await round(ptOk.id, usd(10), 'SETTLED', 'pt-ok');
    await prisma.providerTransaction.create({ data: pv(ptOk.id, 'BET', 'ok-b', usd(10)) });
    await lotBet(ptOk.id, usd(5), 'PENDING');
    await lotBet(ptOk.id, usd(5), 'DRAWN');
    const ok = await outcome(ptOk.id, await withdraw(ptOk.id));
    check('⑪正常不误伤:三种游戏共 $30(含待开奖与和局)= 阈值 → 不打标、不转人工', !ok.flagged && !ok.review, show(ok));

    // 归窗:原注在 72 小时窗外、退款在窗内 → 不扣。窗内另有 $30 正常下注,扣错(按退款到账时间归窗)就会被扣成 0 而误报。
    const ptWin = await mk('pt-window');
    await deposit(ptWin.id, usd(100));
    await prisma.providerTransaction.createMany({ data: [
      pv(ptWin.id, 'BET', 'win-old', usd(100), { createdAt: new Date(Date.now() - 80 * HOUR) }),
      pv(ptWin.id, 'REFUND', 'win-old-r', usd(100), { refunds: 'win-old' }),
      pv(ptWin.id, 'BET', 'win-new', usd(30)),
    ] });
    const win = await outcome(ptWin.id, await withdraw(ptWin.id));
    check('⑪归窗:原注在窗外、退款在窗内 → 不扣(窗内 $30 照算,不打标)', !win.flagged && !win.review, show(win));

    // 隔离:别家租户里挂在**同一个 userId** 上的下注 + 全额退款 + 作废局 + 撤单。
    // 本租户这位玩家有 $100 三方下注(没退款);退款回查若漏了租户条件,这 $100 会被扣成 0 → 误报。
    const ptIso = await mk('pt-iso');
    await deposit(ptIso.id, usd(100));
    await prisma.providerTransaction.create({ data: pv(ptIso.id, 'BET', 'iso-b', usd(100)) });
    const isoOther = await prisma.tenant.create({ data: { slug: `${slug}-pt-iso`, name: '别家(穿透隔离)' } });
    await prisma.providerTransaction.createMany({ data: [
      pv(ptIso.id, 'BET', 'iso-ob', usd(100), { tenantId: isoOther.id }),
      pv(ptIso.id, 'REFUND', 'iso-or', usd(100), { tenantId: isoOther.id, refunds: 'iso-ob' }),
    ] });
    await round(ptIso.id, usd(100), 'VOID', 'pt-iso-void', isoOther.id);
    const isoDraw = await prisma.lotteryDraw.create({ data: { tenantId: isoOther.id, issue: `${slug}-iso`, status: 'OPEN', closeAt: new Date(Date.now() + HOUR) } });
    await lotBet(ptIso.id, usd(100), 'CANCELED', isoDraw.id, isoOther.id);
    const iso = await outcome(ptIso.id, await withdraw(ptIso.id));
    check('⑪隔离:别家租户同一玩家 id 的退款 / 作废 / 撤单不影响本租户(不打标)', !iso.flagged && !iso.review, show(iso));

    // 失败信号:三方退款回查抛错 → evaluateWithdrawalRisk 必须抛出,不许吞成「0 退款」放行。
    // 只拦 SQL 里带 type = 'REFUND' 的那一条,别的裸查询原样放行 —— 否则红的原因可能是别的查询。
    const ptErr = await mk('pt-error');
    await deposit(ptErr.id, usd(100));
    await prisma.providerTransaction.create({ data: pv(ptErr.id, 'BET', 'err-b', usd(100)) });
    const INJECTED = 'E2E 注入:三方退款回查失败';
    const client = prisma as unknown as { $queryRaw: (s: TemplateStringsArray, ...v: unknown[]) => Promise<unknown> };
    const realQueryRaw = client.$queryRaw;
    let injectedHit = 0;
    let thrown: unknown = null;
    client.$queryRaw = (s: TemplateStringsArray, ...v: unknown[]) => {
      if (Array.isArray(s) && s.join('?').includes(`"type" = 'REFUND'`)) { injectedHit++; return Promise.reject(new Error(INJECTED)); }
      return realQueryRaw.call(prisma, s, ...v);
    };
    try {
      await evaluateWithdrawalRisk({ tenant, userId: ptErr.id, currency: CUR, amount: usd(50) });
    } catch (e) {
      thrown = e;
    } finally {
      client.$queryRaw = realQueryRaw;
    }
    check('⑪失败信号:退款回查抛错 → evaluateWithdrawalRisk 抛出(不吞成 0 退款)',
      thrown instanceof Error && thrown.message === INJECTED,
      `拦截命中 ${injectedHit} 次 · 抛出=${thrown instanceof Error ? thrown.message : String(thrown)}`);

    // ── ⑫ 持续地玩不刷标记:三种「随正常地玩反复命中」的类型(2026-09-18 风控整改 T01)────────
    // 盘点 #3 · 裁决 D-311 ①(去重窗 24 小时)· D-312(只吞同级或更低级)。新根因类 R-08「单次正确 ≠ 累积正确」:
    // 单看每一次命中都对,累积起来一个每把 $100 以上的正常大户约 8 分钟就被判高风险。
    //
    // ⚠️ **2026-09-19 批 2(案件模型 T22)改了这一段的口径**,断言随之改,意图没变:
    // · **大额投注 / 高频投注 / 大额充值现在是行为型** —— 一人一类**一个未结案件**,
    //   反复命中只更新它,**超过 24 小时也不再新开**(原来会落新的一条)。升级仍然通知,
    //   但同样不新开。所以「标记数」这一维的期望值从「会涨」改成「恒为 1」。
    // · **大额中奖仍是事件型**,24 小时窗 + 只吞同级或更低级,下面那一组断言一个字没改。
    // · 原来「其余类型不动」那一组拿大额充值当样本,而它已改判行为型 —— 换成**充值退单**
    //   (真事件型)来守「窗口去重与一事一条没被顺手改成累加」,别让这一维空掉。
    //
    // 「随时间」用把已有标记的时间往回拨来模拟(拨到 2 分钟 / 30 分钟 / 2 / 8 / 23 小时前各命中一次)。
    // 每种类型**各自**断言(纪律 ②⁷),每种一个新玩家;通知数按「这位玩家 · 这一类」在站内信里数。
    const MIN = 60_000;
    // 两格都要拨:**事件型按 `createdAt` 判窗口,行为型按 `lastHitAt` 判节流**(空则回落 `createdAt`)。
    // 只拨 `createdAt` 的话,累加过一次的案件永远停在「刚刚命中过」,后面每一次命中都被节流吞掉 ——
    // 那会让「过窗要更新」那条断言在一个根本没走到的分支上恒绿。
    // 第二句只打在**已经有** `lastHitAt` 的行上:事件型那些行的这一格必须保持为空。
    const ageFlags = async (userId: string, type: string, agoMs: number) => {
      const at = new Date(Date.now() - agoMs);
      await prisma.riskFlag.updateMany({ where: { tenantId: tenant.id, userId, type }, data: { createdAt: at } });
      await prisma.riskFlag.updateMany({ where: { tenantId: tenant.id, userId, type, lastHitAt: { not: null } }, data: { lastHitAt: at } });
    };
    /** 行为型的那一个案件(取最新一条未结);断言「不新开」时还要看它的严重度与最近命中时间。 */
    const caseRow = (userId: string, type: string) => prisma.riskFlag.findFirst({
      where: { tenantId: tenant.id, userId, type, status: 'OPEN' },
      orderBy: { createdAt: 'desc' }, select: { severity: true, lastHitAt: true, createdAt: true },
    });
    const tally = async (u: { id: string; username: string }, type: Parameters<typeof riskTypeLabel>[0]) => ({
      flags: await prisma.riskFlag.count({ where: { tenantId: tenant.id, userId: u.id, type } }),
      notes: await prisma.notification.count({ where: { tenantId: tenant.id, audience: 'OPERATORS', body: { contains: `用户 ${u.username} 触发「${riskTypeLabel(type)}」` } } }),
    });
    const fmt = (t: { flags: number; notes: number }) => `标记 ${t.flags} · 通知 ${t.notes}`;
    const SUSTAIN = [2 * MIN, 30 * MIN, 2 * HOUR, 8 * HOUR, 23 * HOUR];

    // 高频投注的「一分钟内 30 注」:注单时间拨到 10 分钟之后,整段用例里都算「最近一分钟」——
    // 否则用例跑慢了频次不再触发,「标记数没涨」会因为根本没命中而空转成绿。
    const velo = await mk('dd-velocity');
    await prisma.gameRound.createMany({
      data: Array.from({ length: 30 }, (_, i) => ({
        tenantId: tenant.id, userId: velo.id, game: 'dice', currency: CUR, betAmount: 100n, payoutAmount: 0n, status: 'SETTLED' as const,
        serverSeed: 's', serverSeedHash: 'h', clientSeed: `dd-v${i}`, nonce: i + 1, params: {}, result: {}, createdAt: new Date(Date.now() + 10 * MIN),
      })),
    });
    const lbU = await mk('dd-largebet');
    const bwU = await mk('dd-bigwin');

    // ── ⑫a 行为型:一人一类一个未结案件,反复命中只更新它 ────────────────────
    const behaviorCases = [
      { label: '大额投注', type: 'large_bet' as const, u: lbU, mid: () => evaluateBetRisk({ tenant, userId: lbU.id, currency: CUR, betAmount: usd(150) }), high: () => evaluateBetRisk({ tenant, userId: lbU.id, currency: CUR, betAmount: usd(600) }) },
      { label: '高频投注', type: 'bet_velocity' as const, u: velo, mid: () => evaluateBetRisk({ tenant, userId: velo.id, currency: CUR, betAmount: 100n }), high: null },
    ];
    for (const c of behaviorCases) {
      await c.mid();
      const first = await tally(c.u, c.type);
      check(`⑫${c.label}(行为型):第一次命中新开 1 个案件、通知 1 次`, first.flags === 1 && first.notes === 1, fmt(first));

      const trail: string[] = [];
      for (const ago of SUSTAIN) {
        await ageFlags(c.u.id, c.type, ago);
        await c.mid();
        const t = await tally(c.u, c.type);
        trail.push(`${Math.round(ago / MIN)} 分钟前 → ${fmt(t)}`);
      }
      const sustained = await tally(c.u, c.type);
      check(`⑫${c.label}(行为型):24 小时内同级持续命中 5 次,仍只有 1 个案件、通知仍是 1 次`,
        sustained.flags === 1 && sustained.notes === 1, trail.join(';'));

      if (c.high) {
        await c.high();
        const up = await tally(c.u, c.type);
        const upSev = (await caseRow(c.u.id, c.type))?.severity;
        check(`⑫${c.label}(行为型):中档案件之后来了高危 → **不新开**,案件升级为 HIGH 并再通知一次`,
          up.flags === 1 && up.notes === 2 && upSev === 'HIGH', `${fmt(up)} · 严重度 ${upSev}`);
        await c.mid();
        await c.high();
        const again = await tally(c.u, c.type);
        check(`⑫${c.label}(行为型):升级之后再来中档 / 高危 → 既不新开也不再通知(节流窗内)`,
          again.flags === 1 && again.notes === 2, fmt(again));
      }

      const before = await tally(c.u, c.type);
      await ageFlags(c.u.id, c.type, 25 * HOUR);
      const hitBefore = (await caseRow(c.u.id, c.type))?.lastHitAt;
      await c.mid();
      const after = await tally(c.u, c.type);
      const hitAfter = (await caseRow(c.u.id, c.type))?.lastHitAt;
      check(`⑫${c.label}(行为型):案件开了 25 小时还在被命中 → **仍不新开**,只把「最近一次」往前挪、不通知`,
        after.flags === before.flags && after.notes === before.notes
        && !!hitBefore && !!hitAfter && hitAfter.getTime() > hitBefore.getTime(),
        `前 ${fmt(before)} / ${hitBefore?.toISOString()} → 后 ${fmt(after)} / ${hitAfter?.toISOString()}`);
    }

    // 大额充值 2026-09-19 起也是行为型(原来 5 分钟窗口):6 分钟前刚命中过 → 落在 10 分钟节流窗内,一个字都不写。
    const depU = await mk('dd-deposit');
    await evaluateDepositRisk({ tenantId: tenant.id, userId: depU.id, amountCents: usd(2500), currency: CUR });
    await ageFlags(depU.id, 'large_deposit', 6 * MIN);
    await evaluateDepositRisk({ tenantId: tenant.id, userId: depU.id, amountCents: usd(2500), currency: CUR });
    const depAged = await tally(depU, 'large_deposit');
    check('⑫大额充值(行为型):6 分钟前刚命中过 → 落在 10 分钟节流窗内,不新开也不再通知', depAged.flags === 1 && depAged.notes === 1, fmt(depAged));
    await evaluateDepositRisk({ tenantId: tenant.id, userId: depU.id, amountCents: usd(10_000), currency: CUR });
    const depUp = await tally(depU, 'large_deposit');
    const depSev = (await caseRow(depU.id, 'large_deposit'))?.severity;
    check('⑫大额充值(行为型):节流窗内来了高危 → 不新开,案件升级为 HIGH 并再通知一次(升级不受节流约束)',
      depUp.flags === 1 && depUp.notes === 2 && depSev === 'HIGH', `${fmt(depUp)} · 严重度 ${depSev}`);

    // ── ⑫b 大额中奖仍是事件型:下面这一组断言在批 2 里**一个字没改** ────────────
    const bwCase = { label: '大额中奖', type: 'big_win' as const, u: bwU, mid: () => evaluateBigWin({ tenant, userId: bwU.id, currency: CUR, payoutAmount: usd(1500), source: 'dice' }), high: () => evaluateBigWin({ tenant, userId: bwU.id, currency: CUR, payoutAmount: usd(6000), source: 'dice' }) };
    {
      const c = bwCase;
      await c.mid();
      const first = await tally(c.u, c.type);
      check(`⑫${c.label}:第一次命中落 1 条标记、通知 1 次`, first.flags === 1 && first.notes === 1, fmt(first));

      const trail: string[] = [];
      for (const ago of SUSTAIN) {
        await ageFlags(c.u.id, c.type, ago);
        await c.mid();
        trail.push(`${Math.round(ago / MIN)} 分钟前 → ${fmt(await tally(c.u, c.type))}`);
      }
      const sustained = await tally(c.u, c.type);
      check(`⑫${c.label}:24 小时内同级持续命中 5 次,标记数与通知数都不随时间增长`,
        sustained.flags === 1 && sustained.notes === 1, trail.join(';'));

      await c.high();
      const up = await tally(c.u, c.type);
      check(`⑫${c.label}:中档之后来了高危 → 多落 1 条并通知(升级不许被吞)`, up.flags === 2 && up.notes === 2, fmt(up));
      await c.mid();
      await c.high();
      const again = await tally(c.u, c.type);
      check(`⑫${c.label}:升级之后再来中档 / 高危 → 都不再多落(同级或更低级被吞)`, again.flags === 2 && again.notes === 2, fmt(again));

      const before = await tally(c.u, c.type);
      await ageFlags(c.u.id, c.type, 25 * HOUR);
      await c.mid();
      const after = await tally(c.u, c.type);
      check(`⑫${c.label}:已有标记超过 24 小时 → 再命中落新的一条并通知`,
        after.flags === before.flags + 1 && after.notes === before.notes + 1, `前 ${fmt(before)} → 后 ${fmt(after)}`);
      // 事件型的行**不许**被写上「最近一次命中」—— 那一格是案件累加的信号,事件型有值 = 它被误并进了案件。
      const bwRow = await prisma.riskFlag.findFirst({ where: { tenantId: tenant.id, userId: c.u.id, type: c.type }, orderBy: { createdAt: 'desc' }, select: { lastHitAt: true } });
      check(`⑫${c.label}:事件型的「最近一次命中」保持为空(有值 = 它被当成案件累加了)`, bwRow?.lastHitAt == null, String(bwRow?.lastHitAt));
    }

    // 事件型的窗口去重一字未动:充值退单仍是 1 小时窗口、窗内有就吞、过窗落**新的一条**。
    // 这一维原来由大额充值承担,它改判行为型之后换成真事件型来守(否则这一维会静默空掉)。
    const cbU = await mk('dd-chargeback');
    await prisma.depositOrder.createMany({
      data: [1, 2].map((i) => ({
        tenantId: tenant.id, userId: cbU.id, method: 'CRYPTO' as const, channel: 'e2e',
        status: 'REVERSED' as const, requestedCurrency: 'USDT', requestedAmount: `${i * 100}`,
        creditedUsdCents: usd(i * 100),
      })),
    });
    await evaluateChargebackRisk({ tenantId: tenant.id, userId: cbU.id });
    check('⑫事件型不动 · 充值退单:第一次命中落 1 条标记', (await tally(cbU, 'chargeback')).flags === 1);
    await evaluateChargebackRisk({ tenantId: tenant.id, userId: cbU.id });
    check('⑫事件型不动 · 充值退单:1 小时窗口内再命中被吞', (await tally(cbU, 'chargeback')).flags === 1);
    await ageFlags(cbU.id, 'chargeback', 70 * MIN);
    await evaluateChargebackRisk({ tenantId: tenant.id, userId: cbU.id });
    const cbAged = await tally(cbU, 'chargeback');
    check('⑫事件型不动 · 充值退单:过了 1 小时窗口 → 落**新的一条**(事件型仍是一事一条,没被改成累加)',
      cbAged.flags === 2, fmt(cbAged));

    // ── ⑬ 提现凭「本笔判定结果」放行:走真实提现入口(2026-09-18 风控整改 T06)──────────────
    // PRD docs/prd/2026-09-18-withdrawal-risk-verdict.md §4。原来自动放行读的是提现单上那格待审标记,
    // 而标记写失败(被 .catch 吞掉)的单子看起来和没命中一样 → 被自动打款。这里调的是**提现接口本体**
    // (建单 → 四道判定 → 合成 → 自动放行),注入点让标记写入失败 / 改到 0 行。
    // 每条用例一个新玩家;玩家有 $2000 真钱余额,「干净」的玩家 = 充过 $100、玩过 $50(不触发无充值 / 过账套现)。
    let wdSeq = 0;
    const wdTenant = (tag: string, cfg: { autoMax?: number; risk?: { scoring: { forceReviewHighRisk: boolean } } } = {}) => prisma.tenant.create({
      data: {
        slug: `${slug}-wd-${tag}`, name: `提现判定-${tag}`,
        config: {
          // `addressCooldownHours: 0` **显式关掉新地址冷静期**(2026-09-20 T53 起默认 24 小时):
          // ⑬ 这一组验的是「提现凭本笔判定结果放行」,每个玩家都是新号、提到一个没用过的地址,
          // 不关的话每一笔都先被冷静期拒掉,整组用例测的东西就没了(改夹具,不改产品)。
          withdrawal: { payoutNetworks: ['ARBITRUM'], requirePaymentPassword: false, autoApprove: true, cryptoAutoApproveMaxUsd: cfg.autoMax ?? 50, addressCooldownHours: 0 },
          ...(cfg.risk ? { risk: cfg.risk } : {}),
        },
      },
    }) as Promise<Tenant>;
    const wdPlayer = async (t: Tenant, tag: string, o: { depositCents?: bigint; wagerCents?: bigint; ip?: string } = {}) => {
      const n = ++wdSeq;
      const u = await prisma.user.create({ data: { tenantId: t.id, username: `${slug}-wd-${tag}-${n}`, passwordHash: 'x'.repeat(60) } });
      await prisma.$transaction(async (tx) => {
        const acc = await getOrCreateAccount(tx, { tenantId: t.id, type: 'USER', currency: CUR, userId: u.id });
        const ext = await getOrCreateAccount(tx, { tenantId: t.id, type: 'EXTERNAL', currency: CUR });
        await postJournal(tx, {
          tenantId: t.id, type: 'ADJUSTMENT', idempotencyKey: `e2e-wd-verdict-credit:${u.id}`,
          postings: [{ account: acc, amount: usd(2000) }, { account: ext, amount: -usd(2000) }],
        });
      });
      if (o.depositCents) {
        await prisma.depositOrder.create({
          data: { tenantId: t.id, userId: u.id, method: 'CRYPTO', channel: 'e2e', status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: String(o.depositCents / 100n), creditedUsdCents: o.depositCents, creditedAt: new Date() },
        });
      }
      if (o.wagerCents) {
        await prisma.gameRound.create({
          data: { tenantId: t.id, userId: u.id, game: 'dice', currency: CUR, betAmount: o.wagerCents, payoutAmount: 0n, status: 'SETTLED', serverSeed: 's', serverSeedHash: 'h', clientSeed: `wd-${n}`, nonce: 1, params: {}, result: {} },
        });
      }
      const token = crypto.randomBytes(24).toString('hex');
      await prisma.session.create({
        data: { userId: u.id, tokenHash: crypto.createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + HOUR),
          ip: o.ip ?? `198.18.${Math.floor(n / 250)}.${n % 250 + 1}`, userAgent: o.ip ? UA : `e2e-wd-${n}`, lastSeenAt: new Date() },
      });
      return { u, token };
    };
    const clean = { depositCents: usd(100), wagerCents: usd(50) };
    /** 走真实提现接口提一笔;返回接口给的状态 + 单子上的队列原因。 */
    const withdrawViaApi = async (token: string, amountUsd: string) => {
      const res = await inRequestScope(`bs_session=${token}`, () => withdrawPOST(new Request('http://localhost/api/wallet/withdraw', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ amount: amountUsd, network: 'ARBITRUM', toAddress: '0x' + 'a'.repeat(40) }),
      })));
      const body = await res.json() as { ok: boolean; error?: string; data?: { transactionId: string; status: string; autoApproved: boolean } };
      if (!body.ok || !body.data) return { http: res.status, error: body.error ?? '?', status: 'NONE', autoApproved: false, reasons: [] as string[] };
      const row = await prisma.transaction.findUnique({ where: { id: body.data.transactionId }, select: { status: true, metadata: true } });
      const meta = (row?.metadata ?? {}) as { reviewReasons?: Array<{ type?: string; missing?: string; errored?: string; writeFailures?: string }> };
      const reasons = (meta.reviewReasons ?? []).map((r) => [r.type, r.missing && `缺席:${r.missing}`, r.errored && `出错:${r.errored}`, r.writeFailures && `写失败:${r.writeFailures}`].filter(Boolean).join(' '));
      return { http: res.status, error: null, status: row?.status ?? '?', autoApproved: body.data.autoApproved, reasons };
    };
    type WdResult = Awaited<ReturnType<typeof withdrawViaApi>>;
    const wdShow = (r: WdResult) => `HTTP ${r.http}${r.error ? ` 报错=${r.error}` : ''} 状态=${r.status} 自动放行=${r.autoApproved} 队列原因=[${r.reasons.join(' | ')}]`;
    const has = (r: WdResult, type: string) => r.reasons.some((x) => x.split(' ')[0] === type);
    const withFault = async <T>(f: (type: string) => ReviewMarkFault | null, g: () => Promise<T>): Promise<T> => {
      _setReviewMarkFaultForTest(f);
      try { return await g(); } finally { _setReviewMarkFaultForTest(null); }
    };
    const tA = await wdTenant('a');                      // 默认:自动放行额度 $50
    const tBig = await wdTenant('big', { autoMax: 1000 }); // 额度调到大额阈值 $500 之上(不调测不出大额那条的差别,纪律 ②⁶)
    const tOff = await wdTenant('hr-off', { risk: { scoring: { forceReviewHighRisk: false } } });
    // 造一个「高风险档」的玩家:默认阈值 60,**三类**高危未结标记 = 60 分,恰好达阈。
    // ⚠️ 2026-09-19(批 2 · T23)按新口径改了形状,**断言的意图一字未变**:
    // 原来是同一个类型(`chargeback`)连开 3 行 —— 风险分改成「每类只计一次」之后那是 20 分、低档,
    // 下面两条会红在一处完全正确的代码上。换成三个**不同类型**各一条。
    // 三个类型都刻意与提现判定无关(不碰 `negative_balance` / `unanchored_credit` —— 那两种会派生资金保护态,
    // 用它们的话这条用例可能因为另一个理由变红 / 变绿,而那不是它要验的东西)。
    const threeHighFlags = (t: Tenant, userId: string) => prisma.riskFlag.createMany({
      data: (['chargeback', 'bonus_leak', 'big_win'] as const).map((type, i) => ({
        tenantId: t.id, userId, type, severity: 'HIGH' as const, detail: { note: `e2e 造高风险档 ${i + 1}` },
      })),
    });

    // 正常:四道都通过、额度内、开了自动放行 → 自动放行(先证明测量工具是对的)
    {
      const p = await wdPlayer(tA, 'normal', clean);
      const r = await withdrawViaApi(p.token, '20');
      check('⑬正常:四道判定都通过、$20 在额度内 → 自动放行(打款中)', r.status === 'PROCESSING' && r.autoApproved, wdShow(r));
    }
    // 前三道任一命中 → 待审核,原因齐全;不补 risk_eval_error(那是判不了 / 写失败才有的)
    {
      const p = await wdPlayer(tA, 'rapid');
      const r = await withdrawViaApi(p.token, '20');
      check('⑬提现风控命中(无充值即提现)→ 待审核,原因是 rapid_withdrawal,不带判定出错',
        r.status === 'PENDING' && has(r, 'rapid_withdrawal') && !has(r, 'risk_eval_error'), wdShow(r));
    }
    {
      const p = await wdPlayer(tA, 'promo', clean);
      await prisma.promoWithdrawalHold.create({
        data: { tenantId: tA.id, userId: p.u.id, ruleId: `${slug}-rule`, ruleName: 'E2E 稽核活动', grantKey: `${slug}-grant-${p.u.id}`, kind: 'review', expiresAt: new Date(Date.now() + 24 * HOUR) },
      });
      const r = await withdrawViaApi(p.token, '20');
      check('⑬活动出款人工稽核命中 → 待审核,原因是 promo_review', r.status === 'PENDING' && has(r, 'promo_review') && !has(r, 'risk_eval_error'), wdShow(r));
    }
    {
      const p = await wdPlayer(tA, 'hr', clean);
      await threeHighFlags(tA, p.u.id);
      const r = await withdrawViaApi(p.token, '20');
      check('⑬高风险档强制人工(租户开着)→ 待审核,原因是 high_risk_user', r.status === 'PENDING' && has(r, 'high_risk_user'), wdShow(r));
    }
    // 接线:租户关掉高风险档强制人工、其余全通过 → 自动放行(防「关着就不报」把自动放行永久关死)
    {
      const p = await wdPlayer(tOff, 'hr-off', clean);
      await threeHighFlags(tOff, p.u.id);
      const r = await withdrawViaApi(p.token, '20');
      check('⑬接线:租户关掉高风险档强制人工 → 同样的高风险玩家自动放行(关着的那道报到并报通过)', r.status === 'PROCESSING' && r.autoApproved, wdShow(r));
    }
    // 多账号检测命中 → 只落标记,不影响放行
    {
      const MIP = '203.0.113.201';
      const p = await wdPlayer(tA, 'ma', { ...clean, ip: MIP });
      await wdPlayer(tA, 'ma-2', { ip: MIP });
      await wdPlayer(tA, 'ma-3', { ip: MIP });
      const r = await withdrawViaApi(p.token, '20');
      const flagged = await hasFlag(p.u.id, 'multi_account');
      check('⑬多账号检测命中 → 落了 multi_account 标记,但照样自动放行', flagged && r.status === 'PROCESSING' && r.autoApproved, `标记=${flagged} ${wdShow(r)}`);
    }

    // 注入「标记写入失败」:三种规则各一次 → 待审核、不自动放行,且告警照样落了、补了 risk_eval_error
    {
      const p = await wdPlayer(tBig, 'inj-large', { depositCents: usd(1000), wagerCents: usd(400) });
      const r = await withFault((t) => (t === 'large_withdrawal' ? 'throw' : null), () => withdrawViaApi(p.token, '600'));
      const flagged = await hasFlag(p.u.id, 'large_withdrawal');
      check('⑬注入 · 大额提现的待审标记写失败($600,额度已调到 $1000)→ 待审核、不自动放行,告警照样落、补 risk_eval_error',
        r.status === 'PENDING' && !r.autoApproved && flagged && has(r, 'risk_eval_error'), `告警=${flagged} ${wdShow(r)}`);
    }
    {
      const p = await wdPlayer(tA, 'inj-rapid');
      const r = await withFault((t) => (t === 'rapid_withdrawal' ? 'throw' : null), () => withdrawViaApi(p.token, '20'));
      const flagged = await hasFlag(p.u.id, 'rapid_withdrawal');
      check('⑬注入 · 无充值即提现的待审标记写失败($20)→ 待审核、不自动放行,告警照样落、补 risk_eval_error',
        r.status === 'PENDING' && !r.autoApproved && flagged && has(r, 'risk_eval_error'), `告警=${flagged} ${wdShow(r)}`);
    }
    {
      const p = await wdPlayer(tA, 'inj-pt', { depositCents: usd(100) });
      const r = await withFault((t) => (t === 'pass_through' ? 'throw' : null), () => withdrawViaApi(p.token, '20'));
      const flagged = await hasFlag(p.u.id, 'pass_through');
      check('⑬注入 · 过账套现的待审标记写失败($20)→ 待审核、不自动放行,告警照样落、补 risk_eval_error',
        r.status === 'PENDING' && !r.autoApproved && flagged && has(r, 'risk_eval_error'), `告警=${flagged} ${wdShow(r)}`);
    }
    // 先判后写:两条同时命中,前一条的标记写失败 → 后一条照样判、照样落标记与告警
    {
      const p = await wdPlayer(tBig, 'inj-both');
      const r = await withFault((t) => (t === 'large_withdrawal' ? 'throw' : null), () => withdrawViaApi(p.token, '600'));
      const largeFlag = await hasFlag(p.u.id, 'large_withdrawal');
      const rapidFlag = await hasFlag(p.u.id, 'rapid_withdrawal');
      check('⑬先判后写 · 大额 + 无充值同时命中、大额标记写失败 → 无充值那条照样落标记与告警,大额告警也落了',
        r.status === 'PENDING' && has(r, 'rapid_withdrawal') && rapidFlag && largeFlag && has(r, 'risk_eval_error'),
        `大额告警=${largeFlag} 无充值告警=${rapidFlag} ${wdShow(r)}`);
    }
    // 注入「标记改到 0 行」→ 进写入失败清单、补 risk_eval_error、待审核
    {
      const p = await wdPlayer(tA, 'inj-zero');
      const r = await withFault((t) => (t === 'rapid_withdrawal' ? 'zero_rows' : null), () => withdrawViaApi(p.token, '20'));
      check('⑬注入 · 待审标记改到 0 行 → 待审核、不自动放行、补 risk_eval_error',
        r.status === 'PENDING' && !r.autoApproved && has(r, 'risk_eval_error') && r.reasons.some((x) => x.includes('写失败:1')), wdShow(r));
      const q = await wdPlayer(tA, 'inj-zero-direct');
      const wd = await prisma.transaction.create({ data: { tenantId: tA.id, userId: q.u.id, type: 'WITHDRAWAL', status: 'PENDING', currency: CUR, amount: usd(20) } });
      const out = await withFault((t) => (t === 'rapid_withdrawal' ? 'zero_rows' : null),
        () => evaluateWithdrawalRisk({ tenant: tA, userId: q.u.id, currency: CUR, amount: usd(20), withdrawalId: wd.id }));
      const wf = (out as { writeFailures?: Array<{ type: string; stage: string; reason: string }> } | undefined)?.writeFailures ?? [];
      check('⑬注入 · 改到 0 行进了 evaluateWithdrawalRisk 返回的写入失败清单(rapid_withdrawal · mark · zero_rows)',
        wf.length === 1 && wf[0].type === 'rapid_withdrawal' && wf[0].stage === 'mark' && wf[0].reason === 'zero_rows', JSON.stringify(wf));
    }
    // 连兜底那条 risk_eval_error 也写不进(所有待审标记都失败)→ 单子上一格标记都没有,仍须待审核。
    // 上面几条里兜底标记都写成了,库里那格「第二道保险」替判定结果挡住了 —— 拆掉「放行先看判定结果」那一句也照样绿;
    // 只有这条能证明放行真的只认判定结果(纪律 ②‴:守卫要红,得有一条用例真的走到它)。
    {
      const p = await wdPlayer(tA, 'inj-all');
      const r = await withFault(() => 'throw', () => withdrawViaApi(p.token, '20'));
      const flagged = await hasFlag(p.u.id, 'rapid_withdrawal');
      check('⑬注入 · 连兜底的 risk_eval_error 也写失败(单子上一格标记都没有)→ 仍待审核、不自动放行(放行只认本笔判定结果)',
        r.status === 'PENDING' && !r.autoApproved && r.reasons.length === 0 && flagged, `告警=${flagged} ${wdShow(r)}`);
    }
  } finally {
    const tenants = await prisma.tenant.findMany({ where: { slug: { startsWith: slug } }, select: { id: true } });
    const ids = tenants.map((t) => t.id);
    const users = await prisma.user.findMany({ where: { tenantId: { in: ids } }, select: { id: true } });
    const uids = users.map((u) => u.id);
    await prisma.riskFlag.deleteMany({ where: { userId: { in: uids } } });
    // ⑬ 走真实提现接口留下的:自动放行写的审计行 · 活动稽核义务(两张都没有外键指向租户)
    await prisma.auditLog.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.promoWithdrawalHold.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.session.deleteMany({ where: { userId: { in: uids } } });
    await prisma.gameRound.deleteMany({ where: { tenantId: { in: ids } } });
    // 下面这几张表**没有外键指向租户**,删租户不会连带删掉 —— 不清就永久留在共享测试库里
    // (⑥ 的两笔 REVERSED 充值单在 T24 之前就一直这么漏着)。账本三张有级联,显式清是为了顺序可读。
    await prisma.roundNo.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.lotteryBet.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.lotteryDraw.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.providerTransaction.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.depositOrder.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: { in: ids } } } });
    await prisma.journalEntry.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.account.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.transaction.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.notification.deleteMany({ where: { tenantId: { in: ids } } });
    const evIds = (await prisma.analyticsEvent.findMany({ where: { tenantId: { in: ids } }, select: { id: true } })).map((e) => e.id);
    await prisma.eventDispatch.deleteMany({ where: { eventId: { in: evIds } } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.user.deleteMany({ where: { tenantId: { in: ids } } });
    await prisma.tenant.deleteMany({ where: { id: { in: ids } } });
  }
  console.log(failedCount ? `\n风控检测行为 E2E:${failedCount} 条失败\n` : '\n风控检测行为 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
