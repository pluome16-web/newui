// AI 客服业务数据接口 · **筛选 + 翻页 + 能力声明** 的服务层 E2E(betting_test 专用)。
//
// ── 为什么这条非有不可 ──────────────────────────────────────────────────────
// 这批改动的全部风险都压在**对方接入清单的红线二**上:声明了 `status` 却没真的按它筛,
// 对方会把我们原样返回的「最近 10 条」当成筛选结果,于是 AI 告诉玩家
// **「你没有被拒绝的提现」,而其实有** —— 一个确定的错误结论,且两边后台都看着正常。
//
// 纯层守卫(`test/supportDataCaps.test.ts`)只能证明「声明的词反解得出条件」,
// 证明不了**那条条件真的进了 SQL 并且筛对了**(纪律 ②⁗:纯函数守卫不覆盖接线)。
// 所以这里六件事必须拿真数据跑:
//   ① **红线一**:玩家 A 报出玩家 B 的单号 → 必须查不到(泄露的是金额与状态);
//   ② **先筛后取**:11 笔里只有**最早**那笔命中,limit=5 也必须查得到 ——
//      这一条是「筛在 SQL 里」与「取回来再筛」的唯一分界线,后者会静默漏掉它;
//   ③ **三张投注表各自筛得动**:自研 / 三方 / 彩票状态模型完全不同,漏接一张的
//      表现是「那类玩法永远筛不到」;
//   ④ **赢/平/输**真的跑一遍 Prisma 字段引用(派彩 vs 注额的列对列比较)——
//      本仓库此前零先例,typecheck 过不代表能执行;
//   ⑤ **翻页不重不漏**:游标是 (时间, id) 键集,不是 offset;
//   ⑥ **不带 filters 时与老行为一致** —— 对方点「测试连接」之前发的就是这种请求。
//
// ── ⑪–⑬ 三方改由我方账本判定(2026-09-10,战役「注单编号与状态」T09,裁决 D-111)────
// 三方那一支从对方拉单表换到玩家自己的 `ProviderTransaction` 按局折叠。纯层守卫
// (`test/supportProviderRounds.test.ts`)比的是同一组纯函数;**后台注单页走的是裸 SQL 折叠**,
// 两边真的说同一句话只有在真库上、拿同一批流水各跑一遍才证明得了:
//   ⑪ 同一局 AI 客服与后台(`listAdminRounds`)给同一个状态词;按四档状态各筛一次只回对应的局;
//   ⑫ 一局的流水跨两页:只出现一次、不被跳过,顺序与一次取完相同;
//   ⑬ 单号:新 id(第一笔下注)· 旧 id(换源前的拉单表行,兼容一版)· 别人的 id 查不到。
//
// ── ⑭ 注单号(2026-09-11,战役「注单编号与状态」T08,PRD §3.5)──────────────────────
//   按号查(带 / 不带分隔符,三条线各一笔;六合彩一次提交的几注都回)· 号的一部分 / 别的玩家 / 别的租户的号查不到 ·
//   原 id 仍可查 · 输出的每一行带展示形态的号、没号的行没有这个键 · 一页的查号次数不随行数增长。
import { randomUUID } from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { runSupportDataQuery, type SupportListBody } from '../src/lib/supportDataApi';
import { ensureRoundNo, ensureProviderRoundNoForBet, lotteryAnchorKey } from '../src/lib/roundNo';
import { formatRoundNo } from '../src/lib/roundNoSpec';
import {
  STATUS_VALUES, buildCapabilities,
  roundStatusLabel, settledOutcomeLabel, lotteryStatusLabel,
  PROVIDER_PENDING_LABEL, PROVIDER_REFUNDED_LABEL, SUPPORT_SCAN_BATCH,
  DEPOSIT_STATUS_LABEL,
} from '../src/lib/supportDataShape';
import { LOTTERY_BET_STATUS_LABEL } from '../src/lib/lotteryBetStatus';
import { listAdminRounds } from '../src/lib/adminRoundList';
import { STATUS_TAGS } from '../src/components/admin';
import type { Tenant } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const TAG = 'e2e-supfil';
const ORIGIN = 'https://play.e2e.local';

/**
 * 时间锚**钉死在过去的固定一天**,不从 `Date.now()` 派生。
 * 夹具里凡是有「同月/同日/相差 N 小时」这类互相约束的日期,随日历漂就会在
 * 月末那几天必红(纪律「时钟 = 此刻」那格,2026-08-01 已实撞一次)。
 */
const BASE = Date.parse('2026-03-05T00:00:00.000Z');
const H = 3_600_000;
const at = (h: number) => new Date(BASE + h * H);

type Row = { id: string; status: string; createdAt: string };

/** 走完整编排(含租户/用户作用域),而不是直接调私有的 query* —— 接线也要验。 */
async function q(
  tenant: Tenant, type: 'deposits' | 'withdrawals' | 'orders',
  userId: string, limit: number, filters?: Record<string, unknown>,
): Promise<SupportListBody<Row>> {
  const r = await runSupportDataQuery(tenant, { v: 1, type, userId, limit, ...(filters ? { filters } : {}) } as never, ORIGIN);
  if (!r.ok) throw new Error(`查询被拒:${r.denial}`);
  return r.body as SupportListBody<Row>;
}

async function main() {
  const T = Date.now();
  const made: string[] = [];

  const tenant = await prisma.tenant.create({
    data: { slug: `${TAG}-${T}`, name: 'SupFil', status: 'ACTIVE' },
  });
  made.push(tenant.id);

  try {
    const mk = (n: string) => prisma.user.create({
      data: { tenantId: tenant.id, username: `${TAG}-${n}-${T}`, displayName: n, passwordHash: 'x', role: 'PLAYER', status: 'ACTIVE' },
    });
    const [alice, bob] = await Promise.all([mk('alice'), mk('bob')]);

    // ── 夹具:充值 11 笔,**只有最早那笔**是「已冲正」 ────────────────────────
    // 顺序是关键:按时间倒序取前 5 时,命中的那笔排在第 11 位。
    // 取回来再筛的实现会漏掉它,而且不报错 —— 这正是要抓的那种失败。
    const deposits = [];
    for (let i = 0; i < 11; i++) {
      deposits.push(await prisma.depositOrder.create({
        data: {
          tenantId: tenant.id, userId: alice.id, method: 'CRYPTO', channel: 'usdt',
          status: i === 10 ? 'REVERSED' : 'CREDITED',
          requestedCurrency: 'USDT', requestedAmount: '10', creditedUsdCents: 1000n,
          createdAt: at(100 - i), // i=10 → 最早
        },
      }));
    }
    const reversedId = deposits[10].id;

    // 提现:一笔已拒绝(带原因)+ 一笔已打款链上确认中 + 一笔审核中
    const [rejected] = await Promise.all([
      prisma.transaction.create({ data: { tenantId: tenant.id, userId: alice.id, type: 'WITHDRAWAL', status: 'CANCELLED', currency: 'USD', amount: -5000n, metadata: { rejectReason: '地址不符' }, createdAt: at(90) } }),
      prisma.transaction.create({ data: { tenantId: tenant.id, userId: alice.id, type: 'WITHDRAWAL', status: 'PROCESSING', payoutStatus: 'SENT', currency: 'USD', amount: -3000n, createdAt: at(91) } }),
      prisma.transaction.create({ data: { tenantId: tenant.id, userId: alice.id, type: 'WITHDRAWAL', status: 'PENDING', currency: 'USD', amount: -2000n, createdAt: at(92) } }),
    ]);

    // 投注:自研三档结果 + 一局作废,三方还在等 + 已结算赢 + 已退款,彩票待开奖 + 已中奖
    const seed = { serverSeed: 's', serverSeedHash: 'h', clientSeed: 'c', nonce: 1 };
    const round = (n: string, bet: bigint, pay: bigint, status: 'SETTLED' | 'VOID', h: number) =>
      prisma.gameRound.create({ data: { tenantId: tenant.id, userId: alice.id, game: n, currency: 'USD', betAmount: bet, payoutAmount: pay, status, ...seed, createdAt: at(h) } });
    await Promise.all([
      round('dice', 1000n, 2500n, 'SETTLED', 80),   // 赢
      round('dice', 1000n, 1000n, 'SETTLED', 81),   // 平
      round('dice', 1000n, 0n, 'SETTLED', 82),      // 输
      round('dice', 1000n, 0n, 'VOID', 83),         // 作废
    ]);

    // 三方(2026-09-10 T09 · D-111 起读我方账本 `ProviderTransaction`,按局折叠):
    // EliteHubz 只有下注 = 还在等下文 · 下注 + 派彩 = 赢 · 下注 + 退还本金 = 已退款。
    const ptx = (userId: string, ref: string, legs: Array<[string, bigint, number]>) =>
      prisma.providerTransaction.createMany({
        data: legs.map(([type, amount, h], i) => ({
          provider: 'elitehubz', tenantId: tenant.id, userId, gameCode: 'eh:e2e',
          roundRef: `${ref}-${T}`, txRef: `${TAG}-${ref}-${i}-${T}`, type, amount, currency: 'USD', createdAt: at(h),
        })),
      });
    await ptx(alice.id, 'open', [['BET', 500n, 70]]);
    await ptx(alice.id, 'won', [['BET', 500n, 71], ['WIN', 1500n, 72]]);
    await ptx(alice.id, 'refd', [['BET', 300n, 73], ['REFUND', 300n, 74]]);
    // 换源前的旧单号(对方拉单表的行 id)—— ⑬ 验它还认得到同一局(D-133 ③,兼容一版)。
    const legacyOrder = (userId: string, ref: string, h: number) => prisma.providerBetOrder.create({
      data: {
        provider: 'elitehubz', tenantId: tenant.id, userId,
        orderId: `${ref}-${T}`, roundRef: `${ref}-${T}`, gameCode: 'e2e', betTxnId: `${TAG}-${ref}-0-${T}`,
        betAmount: 500n, payout: 1500n, betTime: at(h), settleDate: at(h), settleTime: at(h + 1),
      },
    });
    const legacyWon = await legacyOrder(alice.id, 'won', 71);

    const draw = await prisma.lotteryDraw.create({
      data: { tenantId: tenant.id, issue: `${T}`, status: 'OPEN', closeAt: at(200) },
    });
    const lbet = (status: 'PENDING' | 'WON', h: number) => prisma.lotteryBet.create({
      data: { tenantId: tenant.id, userId: alice.id, drawId: draw.id, play: 'special', option: '1', oddsMilli: 40_000, amountCents: 200n, payoutCents: status === 'WON' ? 8000n : 0n, status, createdAt: at(h), ...(status === 'WON' ? { settledAt: at(h + 1) } : {}) },
    });
    await Promise.all([lbet('PENDING', 60), lbet('WON', 61)]);
    // T10:作废与冲正在注单上都是 VOIDED,只有期次状态分得开 —— 各造一笔,钉「筛得开 · 各说各的 · 冲正不说退款」。
    // **挂在单独的玩家 dora 身上,不加给 alice**:接口单页固定 10 条(协议定死),alice 已有 9 笔投注,
    // 再加两笔就越过一页,下面「一次取完 = 全部」「翻页 = 一次取完」那几条会因为夹具而不是因为产品变红。
    const dora = await mk('dora');
    const voidedDraw = await prisma.lotteryDraw.create({ data: { tenantId: tenant.id, issue: `${T}-void`, status: 'VOIDED', closeAt: at(62) } });
    const reversedDraw = await prisma.lotteryDraw.create({ data: { tenantId: tenant.id, issue: `${T}-rev`, status: 'REVERSED', closeAt: at(63) } });
    const lvoided = (drawId: string, payoutCents: bigint, h: number) => prisma.lotteryBet.create({
      data: { tenantId: tenant.id, userId: dora.id, drawId, play: 'special', option: '1', oddsMilli: 40_000, amountCents: 200n, payoutCents, status: 'VOIDED', createdAt: at(h), settledAt: at(h + 1) },
    });
    const [doraVoided, doraReversed] = await Promise.all([lvoided(voidedDraw.id, 0n, 62), lvoided(reversedDraw.id, 8000n, 63)]);

    // bob 的一笔单子 —— 红线一的靶子
    const bobDep = await prisma.depositOrder.create({
      data: { tenantId: tenant.id, userId: bob.id, method: 'CRYPTO', channel: 'usdt', status: 'CREDITED', requestedCurrency: 'USDT', requestedAmount: '999', creditedUsdCents: 99_900n, createdAt: at(95) },
    });

    // ── ① 红线一 ────────────────────────────────────────────────────────────
    const stolen = await q(tenant, 'deposits', alice.id, 10, { id: bobDep.id });
    check('红线一:拿别人的单号查,返回空', stolen.rows.length === 0, `拿到 ${stolen.rows.length} 行`);
    const own = await q(tenant, 'deposits', alice.id, 10, { id: reversedId });
    check('红线一的另一半:查自己的单号能查到', own.rows.length === 1 && own.rows[0].id === reversedId);

    // ── ② 先筛后取 ──────────────────────────────────────────────────────────
    const rev = await q(tenant, 'deposits', alice.id, 5, { status: DEPOSIT_STATUS_LABEL.REVERSED });
    check(
      '先筛后取:11 笔里最早那笔命中,limit=5 也查得到',
      rev.rows.length === 1 && rev.rows[0].id === reversedId,
      `拿到 ${rev.rows.length} 行`,
    );
    check('筛出来的行状态就是筛的那个', rev.rows.every((r) => r.status === DEPOSIT_STATUS_LABEL.REVERSED));

    // 反面:筛一个我们没有数据的状态,必须是空,**不能退回最近 5 条**
    const none = await q(tenant, 'deposits', alice.id, 5, { status: DEPOSIT_STATUS_LABEL.EXPIRED });
    check('没有命中的状态返回空,而不是最近 N 条', none.rows.length === 0, `拿到 ${none.rows.length} 行`);

    // ── ③ 提现:**遍历每一个声明出去的状态**,不手抄标签 ────────────────────
    //
    // 手抄一个词进来,就等于在测试里又造了一份状态清单 —— 抄错的表现是
    // 「测试查了个不存在的状态、拿到 0 行、于是断言失败」,查半天发现是自己写错的
    // (这一版初稿就抄成了「已拒绝」,而真值是「已拒绝,金额已退回」)。
    // 遍历声明表还多守一件事:**声明出去的每个词,拿去查都不会炸**。
    const wdTotal = await q(tenant, 'withdrawals', alice.id, 50);
    check('提现不带筛选拿到全部 3 笔', wdTotal.rows.length === 3, `实拿 ${wdTotal.rows.length}`);

    let wdCovered = 0;
    for (const label of STATUS_VALUES.withdrawals) {
      const r = await q(tenant, 'withdrawals', alice.id, 50, { status: label });
      const want = wdTotal.rows.filter((x) => x.status === label).length;
      check(`提现筛「${label}」拿到 ${want} 笔`, r.rows.length === want, `实拿 ${r.rows.length}`);
      check(`  └ 回来的行状态都等于「${label}」`, r.rows.every((x) => x.status === label));
      wdCovered += r.rows.length;
    }
    // 前置断言:三笔夹具必须分别落进三个不同的档,否则上面的循环几乎全在空集上跑
    //(纪律「前置断言 = 夹具足够」:fail-open 会让"没数据"和"筛对了"长得一模一样)。
    check('三笔提现分别落在三个不同的状态档', new Set(wdTotal.rows.map((x) => x.status)).size === 3,
      wdTotal.rows.map((x) => x.status).join(' / '));
    check('逐档筛出来的总数等于全量(不重不漏)', wdCovered === 3, `合计 ${wdCovered}`);
    const rejRow = wdTotal.rows.find((x) => x.id === rejected.id);
    check('被拒绝那笔带出了拒绝原因', !!rejRow && (rejRow as { reason?: string }).reason === '地址不符');

    // ── ④ 三张投注表各自筛得动 + 字段引用真的能执行 ────────────────────────
    const cases: Array<[string, number]> = [
      [settledOutcomeLabel(10n, 20n), 2],                 // 赢:自研 1 + 三方 1
      [settledOutcomeLabel(10n, 10n), 1],                 // 平:自研 1
      [settledOutcomeLabel(10n, 5n), 1],                  // 输:自研 1
      [roundStatusLabel('VOID', 0n, 0n), 1],              // 自研作废
      [PROVIDER_PENDING_LABEL, 1],                        // 三方还在等下文
      [PROVIDER_REFUNDED_LABEL, 1],                       // 三方已退款
      [lotteryStatusLabel('PENDING', 'OPEN'), 1],         // 彩票待开奖
      [lotteryStatusLabel('WON', 'SETTLED'), 1],          // 彩票已中奖
    ];
    for (const [label, want] of cases) {
      const r = await q(tenant, 'orders', alice.id, 20, { status: label });
      check(`投注筛「${label}」拿到 ${want} 笔`, r.rows.length === want, `实拿 ${r.rows.length}`);
      // ⑤ 谓词↔label 对拍:查回来的每一行,自己算出来的状态必须就是筛的那个。
      // 谓词与 label 是两套代码,对不上的表现是「筛 A 返回 B」——比查不到更难发现。
      check(`  └ 回来的行状态都等于「${label}」`, r.rows.every((x) => x.status === label),
        r.rows.map((x) => x.status).join(','));
    }

    // T10(dora):作废与冲正注单状态同为 VOIDED,两档必须各筛出自己那一笔,且说法不同。
    // 拆掉按期次分档的那一刀,冲正那笔会落回「期次作废退款」—— 下面四条会一起红。
    const doraVoidRows = (await q(tenant, 'orders', dora.id, 10, { status: LOTTERY_BET_STATUS_LABEL.VOIDED })).rows;
    check('T10 筛「期次作废退款」只回作废期那一笔', doraVoidRows.length === 1 && doraVoidRows[0].id === doraVoided.id,
      doraVoidRows.map((x) => x.id === doraVoided.id ? '作废那笔' : x.id === doraReversed.id ? '冲正那笔' : x.id).join(','));
    const doraRevRows = (await q(tenant, 'orders', dora.id, 10, { status: LOTTERY_BET_STATUS_LABEL.REVERSED })).rows;
    check('T10 筛「整期冲正」只回冲正期那一笔', doraRevRows.length === 1 && doraRevRows[0].id === doraReversed.id,
      doraRevRows.map((x) => x.id === doraVoided.id ? '作废那笔' : x.id === doraReversed.id ? '冲正那笔' : x.id).join(','));
    const doraAll = (await q(tenant, 'orders', dora.id, 10)).rows;
    const statusOf = (id: string) => doraAll.find((x) => x.id === id)?.status ?? '(没查到)';
    check('T10 不带筛选:dora 恰好 2 笔', doraAll.length === 2, `实拿 ${doraAll.length}`);
    check('T10 冲正那笔说「整期冲正」且不说「退款」',
      statusOf(doraReversed.id) === LOTTERY_BET_STATUS_LABEL.REVERSED && !statusOf(doraReversed.id).includes('退款'), statusOf(doraReversed.id));
    check('T10 作废那笔说「期次作废退款」', statusOf(doraVoided.id) === LOTTERY_BET_STATUS_LABEL.VOIDED, statusOf(doraVoided.id));

    // T29:冲正那笔行上还留着原派彩(夹具 8000 分),作废那笔是 0 —— 给 AI 的派彩两笔都必须是 0.00;正常中奖原样。
    const payoutOf = (rows: Row[], id: string) => (rows.find((x) => x.id === id) as { payout?: string } | undefined)?.payout ?? '(没查到)';
    check('T29 冲正那笔派彩给 0.00(行上原派彩已被收回)', payoutOf(doraAll, doraReversed.id) === '0.00', payoutOf(doraAll, doraReversed.id));
    check('T29 作废那笔派彩给 0.00', payoutOf(doraAll, doraVoided.id) === '0.00', payoutOf(doraAll, doraVoided.id));
    const aliceWon = (await q(tenant, 'orders', alice.id, 10, { status: lotteryStatusLabel('WON', 'SETTLED') })).rows;
    check('T29 正常中奖那笔派彩原样 80.00', aliceWon.length === 1 && payoutOf(aliceWon, aliceWon[0].id) === '80.00',
      aliceWon.map((x) => payoutOf(aliceWon, x.id)).join(','));

    // 夹具:自研 4(赢/平/输/作废)+ 三方 3 局(还在等/已结算赢/已退款)+ 彩票 2(待开奖/已中奖)= 9
    const all = await q(tenant, 'orders', alice.id, 50);
    check('投注不带筛选时能拿到全部 9 笔', all.rows.length === 9, `实拿 ${all.rows.length}`);
    // **逐档相加必须等于全量** —— 这一条比逐档单独断言更强:某一档多捞了别的表的行,
    // 单独看那一档可能还对,加起来就超了;某一档整表漏接,加起来就少了。
    const sum = cases.reduce((n, [, want]) => n + want, 0);
    check('逐档筛出来的总数等于全量(不重不漏)', sum === all.rows.length, `逐档合计 ${sum} vs 全量 ${all.rows.length}`);
    // 三档结果互斥且穷尽:已结算的单子(自研 3 + 三方 1)必须恰好各归一档。
    const settled = all.rows.filter((x) => [settledOutcomeLabel(10n, 20n), settledOutcomeLabel(10n, 10n), settledOutcomeLabel(10n, 5n)].includes(x.status));
    check('赢/平/输三档互斥且穷尽,覆盖 4 笔已结算', settled.length === 4, `实拿 ${settled.length}`);

    // ── ⑥ 翻页:不重不漏 ────────────────────────────────────────────────────
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
      const r: SupportListBody<Row> = await q(tenant, 'orders', alice.id, 3, cursor ? { cursor } : undefined);
      seen.push(...r.rows.map((x) => x.id));
      if (!r.hasMore) { cursor = undefined; break; }
      cursor = r.nextCursor;
      if (!cursor) { check('hasMore=true 时必须给 nextCursor', false); break; }
    }
    // 期望值取自「一次取完」的实际结果,不手写数字 —— 手写的那个数改夹具就得跟着改,
    // 而漏改的表现是断言红在一个与产品无关的地方(这一版初稿就写错过两次)。
    check(`翻页取到全部 ${all.rows.length} 笔`, seen.length === all.rows.length, `实拿 ${seen.length}`);
    check('翻页不重复', new Set(seen).size === seen.length, `去重后 ${new Set(seen).size}`);
    check('翻页与一次取完是同一批单子', new Set(seen).size === new Set(all.rows.map((x) => x.id)).size);
    // 顺序也要一致 —— 只比集合的话,「每页各自倒序但跨页乱序」查不出来。
    check('翻页的顺序与一次取完一致', seen.join(',') === all.rows.map((x) => x.id).join(','));

    // ── ⑦ 日期区间 ──────────────────────────────────────────────────────────
    const win = await q(tenant, 'deposits', alice.id, 50, {
      dateFrom: at(95).toISOString().replace(/\.\d{3}Z$/, '.000Z'),
      dateTo: at(97).toISOString().replace(/\.\d{3}Z$/, '.000Z'),
    });
    check('日期区间只拿到窗口内的 3 笔', win.rows.length === 3, `实拿 ${win.rows.length}`);
    check('窗口外的一笔都没混进来', win.rows.every((r) => {
      const t = Date.parse(r.createdAt);
      return t >= at(95).getTime() && t <= at(97).getTime();
    }));
    // 区间 + 状态叠加:窗口内没有已冲正的,必须空。
    const both = await q(tenant, 'deposits', alice.id, 50, {
      dateFrom: at(95).toISOString().replace(/\.\d{3}Z$/, '.000Z'),
      dateTo: at(97).toISOString().replace(/\.\d{3}Z$/, '.000Z'),
      status: DEPOSIT_STATUS_LABEL.REVERSED,
    });
    check('区间与状态是「并且」不是「或者」', both.rows.length === 0, `实拿 ${both.rows.length}`);

    // ── ⑧ 不带 filters:与老行为一致 ────────────────────────────────────────
    // 对方点「测试连接」和刚接上时发的就是这种请求。多一个必填、少一行都会让
    // 已经在跑的那条链路断掉,而断掉的表现是 AI 说「查不到」。
    const plain = await q(tenant, 'deposits', alice.id, 5);
    check('不带 filters 仍按时间倒序取满 limit', plain.rows.length === 5);
    check('不带 filters 时最新的排最前', plain.rows[0].id === deposits[0].id);
    check('不带 filters 时也给 hasMore/nextCursor(11 笔 > 5)', plain.hasMore === true && !!plain.nextCursor);

    // ── ⑨ 能力声明:ping 真的带出去了 ──────────────────────────────────────
    const ping = await runSupportDataQuery(tenant, { v: 1, type: 'ping' } as never, ORIGIN);
    const caps = ping.ok ? (ping.body as { capabilities?: ReturnType<typeof buildCapabilities> }).capabilities : undefined;
    check('ping 带出能力声明', !!caps);
    check('声明里 filters/paging/statusValues 三样齐全',
      !!caps && caps.filters.length === 3 && caps.paging === true && Object.keys(caps.statusValues).length === 4);
    // 扩六类之后 ping 还要带**逐类型**的筛选面(2026-08-13)。全局那条 `filters` 是并集,
    // 只有它的话等于对 AI 说「每一类都支持这三维」—— 而返水/返佣/活动筛不了。
    check('声明里带逐类型筛选面', !!caps?.types && caps.types.length === 7, String(caps?.types?.length));
    check('入口 URL 用的是本次请求的 origin',
      !!caps && caps.entries.every((e) => e.url.startsWith(`${ORIGIN}/`)),
      caps?.entries[0]?.url);

    // ── ⑩ 跨租户:别的租户查不到这里的人 ────────────────────────────────────
    const other = await prisma.tenant.create({ data: { slug: `${TAG}-x-${T}`, name: 'X', status: 'ACTIVE' } });
    made.push(other.id);
    const cross = await runSupportDataQuery(other, { v: 1, type: 'deposits', userId: alice.id, limit: 10 } as never, ORIGIN);
    check('换个租户查同一个 userId → 查无此人', !cross.ok && cross.denial === 'user_not_found',
      cross.ok ? '居然返回了数据' : cross.denial);

    // ── ⑪ 三方:同一局 AI 客服与后台同一个状态词(T09 · D-111)────────────────
    // 一边经 `runSupportDataQuery`(AI 客服),一边经 `listAdminRounds`(后台注单页,裸 SQL 折叠)——
    // 两套**独立实现**。cryptogame 的「预定结算时刻未到」必须相对真实此刻造(两边都按此刻判)。
    const carol = await mk('carol');
    const NOWMS = Date.now();
    const ago = (m: number) => new Date(NOWMS - m * 60_000);
    const S = STATUS_TAGS;
    type Shape = { ref: string; provider: 'elitehubz' | 'cryptogame'; legs: Array<[string, bigint, number]>; settleInMin: number | null; expect: string };
    const carolShapes: Shape[] = [
      { ref: 'EH-WIN', provider: 'elitehubz', legs: [['BET', 1000n, 180], ['WIN', 2500n, 179]], settleInMin: null, expect: S.ROUND_WIN.text },
      { ref: 'EH-DONE', provider: 'elitehubz', legs: [['BET', 1000n, 170], ['COMPLETE', 0n, 169]], settleInMin: null, expect: S.ROUND_LOSE.text },
      { ref: 'EH-WAIT', provider: 'elitehubz', legs: [['BET', 1000n, 10]], settleInMin: null, expect: S.ROUND_PENDING.text },
      { ref: 'CG-PAST', provider: 'cryptogame', legs: [['BET', 1000n, 160]], settleInMin: -120, expect: S.ROUND_LOSE.text },
      { ref: 'CG-WIN', provider: 'cryptogame', legs: [['BET', 1000n, 150], ['WIN', 3000n, 140]], settleInMin: -120, expect: S.ROUND_WIN.text },
      { ref: 'CG-FUT', provider: 'cryptogame', legs: [['BET', 1000n, 5]], settleInMin: 360, expect: S.ROUND_PENDING.text },
      { ref: 'CG-NULL', provider: 'cryptogame', legs: [['BET', 1000n, 130]], settleInMin: null, expect: S.ROUND_LOSE.text },
      { ref: 'EH-REF', provider: 'elitehubz', legs: [['BET', 800n, 120], ['REFUND', 800n, 119]], settleInMin: null, expect: S.ROUND_REFUNDED.text },
    ];
    for (const s of carolShapes) {
      await prisma.providerTransaction.createMany({
        data: s.legs.map(([type, amount, m], i) => ({
          provider: s.provider, tenantId: tenant.id, userId: carol.id, gameCode: s.provider === 'cryptogame' ? 'cg:e2e' : 'eh:e2e',
          roundRef: `${s.ref}-${T}`, txRef: `${TAG}-c-${s.ref}-${i}-${T}`, type, amount, currency: 'USD', createdAt: ago(m),
          roundSettleTime: s.settleInMin === null ? null : new Date(NOWMS + s.settleInMin * 60_000),
        })),
      });
    }
    // 对外 id = 第一笔下注的 ProviderTransaction.id;这里反查回局号,好与后台那一行对上。
    const carolBets = await prisma.providerTransaction.findMany({
      where: { tenantId: tenant.id, userId: carol.id, type: 'BET' }, select: { id: true, roundRef: true },
    });
    const refOfId = new Map(carolBets.map((b) => [b.id, (b.roundRef ?? '').replace(`-${T}`, '')]));
    const supportRows = (await q(tenant, 'orders', carol.id, 10)).rows;
    check('⑪ 前置:carol 的每一局 AI 客服都列出来了', supportRows.length === carolShapes.length,
      `${supportRows.length}/${carolShapes.length}`);
    const admin = await listAdminRounds({ tenantFilter: { tenantId: tenant.id }, user: carol.username, now: new Date(), pageSize: '50' });
    const adminByRef = new Map(admin.rounds.filter((r) => r.source === 'provider')
      .map((r) => [r.id.replace(`-${T}`, ''), S[r.statusKey].text]));
    check('⑪ 前置:后台也列出了这几局', adminByRef.size === carolShapes.length, `${adminByRef.size}/${carolShapes.length}`);
    for (const s of carolShapes) {
      const row = supportRows.find((r) => refOfId.get(r.id) === s.ref);
      check(`⑪ ${s.ref}:AI 客服「${row?.status}」= 后台「${adminByRef.get(s.ref)}」= 应为「${s.expect}」`,
        !!row && row.status === adminByRef.get(s.ref) && row.status === s.expect);
    }
    for (const label of [S.ROUND_PENDING.text, S.ROUND_WIN.text, S.ROUND_LOSE.text, S.ROUND_REFUNDED.text]) {
      const got = (await q(tenant, 'orders', carol.id, 10, { status: label })).rows.map((r) => refOfId.get(r.id)).sort();
      const want = carolShapes.filter((s) => s.expect === label).map((s) => s.ref).sort();
      check(`⑪ 筛「${label}」只回 [${want.join(',')}]`, got.join(',') === want.join(','), `实拿 [${got.join(',')}]`);
    }

    // ── ⑫ 翻页:一局的流水跨了页,只出现一次、不被跳过 ────────────────────────
    // MULTI 的第一笔下注最早、第二笔下注是 dave 最新的一行流水:按「最后一笔流水」排或
    // 「扫到任意一笔就出」的写法,它会在第一页冒出来,游标随即越过中间那几局。
    const dave = await mk('dave');
    await ptx(dave.id, 'MULTI', [['BET', 500n, 10], ['BET', 500n, 50], ['WIN', 2000n, 51]]);
    await ptx(dave.id, 'A', [['BET', 1000n, 20], ['WIN', 100n, 21]]);
    await ptx(dave.id, 'B', [['BET', 1000n, 30]]);
    await ptx(dave.id, 'C', [['BET', 1000n, 40], ['REFUND', 1000n, 41]]);
    await prisma.gameRound.create({
      data: { tenantId: tenant.id, userId: dave.id, game: 'dice', currency: 'USD', betAmount: 100n, payoutAmount: 0n, status: 'SETTLED', ...seed, createdAt: at(35) },
    });
    const daveAll = await q(tenant, 'orders', dave.id, 10);
    check('⑫ 前置:dave 一次取完是 5 笔(三方 4 局 + 自研 1 局)', daveAll.rows.length === 5, `${daveAll.rows.length}`);
    for (const lim of [1, 2]) {
      const seenD: string[] = [];
      let c: string | undefined;
      for (let p = 0; p < 20; p++) {
        const r: SupportListBody<Row> = await q(tenant, 'orders', dave.id, lim, c ? { cursor: c } : undefined);
        seenD.push(...r.rows.map((x) => x.id));
        if (!r.hasMore) break;
        c = r.nextCursor;
      }
      check(`⑫ 每页 ${lim} 笔:同一局没有出现两次`, new Set(seenD).size === seenD.length, seenD.join(','));
      check(`⑫ 每页 ${lim} 笔:不漏、顺序与一次取完相同`, seenD.join(',') === daveAll.rows.map((x) => x.id).join(','),
        `${seenD.length} vs ${daveAll.rows.length}`);
    }

    // ⑫′ 同一局的下注**跨了扫描批**。服务层每批扫 `SUPPORT_SCAN_BATCH` 笔下注,上面 dave 那几局全落在一批里 ——
    // 「扫到任意一笔就出」的错写法在一批之内看不出来(证伪实测:只拆这一处,上面 ⑫ 照样全绿)。
    // 所以造一局比一批还多的下注(GIANT),让 MULTI 的最新一笔与 GIANT 的大半笔落在第一批、两局的第一笔下注都落在第二批。
    const erin = await mk('erin');
    const giantAt = (i: number) => new Date(at(40).getTime() + i * 1000); // i=0 是第一笔下注(锚)
    await prisma.providerTransaction.createMany({
      data: Array.from({ length: SUPPORT_SCAN_BATCH + 1 }, (_, i) => ({
        provider: 'elitehubz', tenantId: tenant.id, userId: erin.id, gameCode: 'eh:e2e',
        roundRef: `GIANT-${T}`, txRef: `${TAG}-GIANT-${i}-${T}`, type: 'BET', amount: 100n, currency: 'USD', createdAt: giantAt(i),
      })),
    });
    await ptx(erin.id, 'EMULTI', [['BET', 500n, 10], ['BET', 500n, 50]]);
    await ptx(erin.id, 'EA', [['BET', 1000n, 30], ['WIN', 100n, 31]]);
    await ptx(erin.id, 'EB', [['BET', 1000n, 20]]);
    const erinAll = await q(tenant, 'orders', erin.id, 10);
    check('⑫′ 前置:erin 一次取完是 4 局(GIANT 的下注比一批还多)', erinAll.rows.length === 4, `${erinAll.rows.length}`);
    for (const lim of [1, 2, 3]) {
      const seenE: string[] = [];
      let c: string | undefined;
      for (let p = 0; p < 20; p++) {
        const r: SupportListBody<Row> = await q(tenant, 'orders', erin.id, lim, c ? { cursor: c } : undefined);
        seenE.push(...r.rows.map((x) => x.id));
        if (!r.hasMore) break;
        c = r.nextCursor;
      }
      check(`⑫′ 每页 ${lim} 笔:同一局没有出现两次`, new Set(seenE).size === seenE.length, seenE.join(','));
      check(`⑫′ 每页 ${lim} 笔:不漏、顺序与一次取完相同`, seenE.join(',') === erinAll.rows.map((x) => x.id).join(','),
        `${seenE.length} vs ${erinAll.rows.length}`);
    }

    // ── ⑬ 单号:新 id / 旧 id / 别人的 id ──────────────────────────────────
    const wonBet = await prisma.providerTransaction.findFirst({
      where: { tenantId: tenant.id, userId: alice.id, txRef: `${TAG}-won-0-${T}` }, select: { id: true },
    });
    const byNew = await q(tenant, 'orders', alice.id, 10, { id: wonBet!.id });
    check('⑬ 新 id(这一局第一笔下注)查得到这一局', byNew.rows.length === 1 && byNew.rows[0].id === wonBet!.id,
      byNew.rows.map((r) => r.id).join(','));
    const byOld = await q(tenant, 'orders', alice.id, 10, { id: legacyWon.id });
    check('⑬ 旧 id(换源前的拉单表行)查得到同一局', byOld.rows.length === 1 && byOld.rows[0].id === wonBet!.id,
      byOld.rows.map((r) => r.id).join(','));
    check('⑬ 单号 + 状态是「并且」', (await q(tenant, 'orders', alice.id, 10, { id: wonBet!.id, status: PROVIDER_PENDING_LABEL })).rows.length === 0);
    await ptx(bob.id, 'bobr', [['BET', 900n, 75], ['WIN', 100n, 76]]);
    const bobLegacy = await legacyOrder(bob.id, 'bobr', 75);
    const bobBet = await prisma.providerTransaction.findFirst({
      where: { tenantId: tenant.id, userId: bob.id, type: 'BET' }, select: { id: true },
    });
    check('⑬ 前置:bob 拿自己的新 id 查得到', (await q(tenant, 'orders', bob.id, 10, { id: bobBet!.id })).rows.length === 1);
    check('⑬ 前置:bob 拿自己的旧 id 查得到', (await q(tenant, 'orders', bob.id, 10, { id: bobLegacy.id })).rows.length === 1);
    check('⑬ alice 拿 bob 的新 id 查 → 空', (await q(tenant, 'orders', alice.id, 10, { id: bobBet!.id })).rows.length === 0);
    check('⑬ alice 拿 bob 的旧 id 查 → 空', (await q(tenant, 'orders', alice.id, 10, { id: bobLegacy.id })).rows.length === 0);

    // ── ⑭ 注单号:按号查 · 输出带号 · 一页查几次号(2026-09-11,战役「注单编号与状态」T08,PRD §3.5)──
    // 号经真发号函数发(`ensureRoundNo` / `ensureProviderRoundNoForBet`,与下注事务里是同一个),锚经真锚函数算。
    // 夹具只挂在新玩家 frank / grace 与别租户的 hank 身上,不动上面各组的计数。
    const [frank, grace] = await Promise.all([mk('frank'), mk('grace')]);
    const issue = (tenantId: string, source: 'INHOUSE' | 'LOTTERY', anchorKey: string, userId: string, when: Date) =>
      ensureRoundNo(prisma, { tenantId, source, anchorKey, userId, at: when, tzOffsetMin: 0 });
    const gr = (userId: string, h: number, tenantId = tenant.id, id?: string) => prisma.gameRound.create({
      data: {
        ...(id ? { id } : {}), tenantId, userId, game: 'dice', currency: 'USD',
        betAmount: 1000n, payoutAmount: 2500n, status: 'SETTLED', ...seed, createdAt: at(h),
      },
    });
    const betOf = (userId: string, ref: string) => prisma.providerTransaction.findFirstOrThrow({
      where: { tenantId: tenant.id, userId, roundRef: `${ref}-${T}`, type: 'BET' },
      select: { id: true, provider: true, userId: true, gameCode: true, roundRef: true, txRef: true, createdAt: true },
    });
    const lb = (userId: string, h: number, groupId: string | null) => prisma.lotteryBet.create({
      data: {
        tenantId: tenant.id, userId, drawId: draw.id, play: 'special', option: '1', oddsMilli: 40_000,
        amountCents: 200n, payoutCents: 0n, status: 'PENDING', groupId, createdAt: at(h),
      },
    });

    // frank:三条线各一局「有号」、一局「没号」(发号之前的老注)
    const fr1 = await gr(frank.id, 50);
    const fr2 = await gr(frank.id, 49);
    // 原 id 恰好长得像注单号(cuid 里凑出 16 位数字且前 6 位是合法日期,概率极低但不为零):
    // 走「像注单号」那条路反查不到,仍要按原 id 认得到 —— 原 id 保留一版。
    const oddId = `rid-260305-${String(T).slice(-10)}`;
    const frOdd = await gr(frank.id, 41, tenant.id, oddId);
    const noFr1 = await issue(tenant.id, 'INHOUSE', fr1.id, frank.id, fr1.createdAt);
    await ptx(frank.id, 'FW', [['BET', 500n, 47], ['WIN', 1500n, 48]]);
    await ptx(frank.id, 'FN', [['BET', 500n, 45]]);
    const fwBet = await betOf(frank.id, 'FW');
    const fnBet = await betOf(frank.id, 'FN');
    const noFw = await ensureProviderRoundNoForBet(prisma, { ...fwBet, tenantId: tenant.id }, 0);
    const G = randomUUID();
    const g1 = await lb(frank.id, 44, G);
    const g2 = await lb(frank.id, 44.5, G);
    const l1 = await lb(frank.id, 43, null);
    const l2 = await lb(frank.id, 42, null);
    const noG = await issue(tenant.id, 'LOTTERY', lotteryAnchorKey(g1), frank.id, g1.createdAt);
    const noL1 = await issue(tenant.id, 'LOTTERY', lotteryAnchorKey(l1), frank.id, l1.createdAt);

    // grace(同租户的另一个玩家)三条线各一个号 · hank(别的租户)一个号 —— 红线一的靶子
    const grR = await gr(grace.id, 50);
    const noGrace = await issue(tenant.id, 'INHOUSE', grR.id, grace.id, grR.createdAt);
    await ptx(grace.id, 'GW', [['BET', 500n, 47]]);
    const noGraceP = await ensureProviderRoundNoForBet(prisma, { ...(await betOf(grace.id, 'GW')), tenantId: tenant.id }, 0);
    const gl = await lb(grace.id, 43, null);
    const noGraceL = await issue(tenant.id, 'LOTTERY', lotteryAnchorKey(gl), grace.id, gl.createdAt);
    const hank = await prisma.user.create({
      data: { tenantId: other.id, username: `${TAG}-hank-${T}`, displayName: 'hank', passwordHash: 'x', role: 'PLAYER', status: 'ACTIVE' },
    });
    const hr = await gr(hank.id, 50, other.id);
    const noOther = await issue(other.id, 'INHOUSE', hr.id, hank.id, hr.createdAt);

    type NoRow = Row & { roundNo?: string };
    const fr = (filters?: Record<string, unknown>, limit = 10) => q(tenant, 'orders', frank.id, limit, filters);
    const ids = (r: SupportListBody<Row>) => r.rows.map((x) => x.id).sort().join(',');
    const one = (...xs: string[]) => [...xs].sort().join(',');
    const byNo = (no: string, userId = frank.id) => q(tenant, 'orders', userId, 10, { id: formatRoundNo(no) });

    // B3 输出带号
    const frAll = await fr();
    check('⑭ 前置:frank 一次取完是 9 笔(自研 3 · 三方 2 · 六合彩 4)', frAll.rows.length === 9, `${frAll.rows.length}`);
    const rowOf = (id: string) => frAll.rows.find((x) => x.id === id) as NoRow | undefined;
    const hasNo = (id: string, no: string) => rowOf(id)?.roundNo === formatRoundNo(no);
    const noKey = (id: string) => !!rowOf(id) && !('roundNo' in rowOf(id)!);
    check('⑭ B3 自研行带号(带分隔符)', hasNo(fr1.id, noFr1), rowOf(fr1.id)?.roundNo);
    check('⑭ B3 三方行带号(带分隔符)', hasNo(fwBet.id, noFw), rowOf(fwBet.id)?.roundNo);
    check('⑭ B3 六合彩同一次提交的两注同号', hasNo(g1.id, noG) && hasNo(g2.id, noG), `${rowOf(g1.id)?.roundNo} / ${rowOf(g2.id)?.roundNo}`);
    check('⑭ B3 六合彩无组老注各自一号', hasNo(l1.id, noL1) && noL1 !== noG, rowOf(l1.id)?.roundNo);
    check('⑭ B3 没号的自研行不带这个键', noKey(fr2.id) && noKey(frOdd.id));
    check('⑭ B3 没号的三方行不带这个键', noKey(fnBet.id));
    check('⑭ B3 没号的六合彩行不带这个键', noKey(l2.id));
    check('⑭ B3 号一律是展示形态(日期段-随机段)',
      frAll.rows.every((x) => !('roundNo' in x) || /^\d{6}-\d{10}$/.test((x as NoRow).roundNo ?? '')));

    // B1 按号查
    check('⑭ B1 自研:带分隔符的号查到那一局', ids(await byNo(noFr1)) === one(fr1.id));
    check('⑭ B1 自研:16 位裸号也查得到', ids(await fr({ id: noFr1 })) === one(fr1.id));
    check('⑭ B1 自研:号中间带空格也查得到', ids(await fr({ id: `${noFr1.slice(0, 6)} ${noFr1.slice(6)}` })) === one(fr1.id));
    check('⑭ B1 三方:号查到那一局', ids(await byNo(noFw)) === one(fwBet.id));
    check('⑭ B1 三方:16 位裸号也查得到', ids(await fr({ id: noFw })) === one(fwBet.id));
    check('⑭ B1 六合彩:一次提交的号 → 这次提交的几注都回', ids(await byNo(noG)) === one(g1.id, g2.id));
    check('⑭ B1 六合彩:无组老注的号 → 只回那一注', ids(await byNo(noL1)) === one(l1.id));
    check('⑭ B1 号 + 状态是「并且」', (await fr({ id: formatRoundNo(noFr1), status: roundStatusLabel('SETTLED', 1000n, 0n) })).rows.length === 0);
    for (const part of [noFr1.slice(0, 12), formatRoundNo(noFr1).slice(0, 12), noFr1.slice(4), noFr1.slice(0, 15)]) {
      const r = await fr({ id: part });
      check(`⑭ B1 号的一部分「${part}」→ 查不到`, r.rows.length === 0, `拿到 ${r.rows.length} 行`);
    }
    check('⑭ B1 前置:grace 拿自己的三个号都查得到',
      (await byNo(noGrace, grace.id)).rows.length === 1 && (await byNo(noGraceP, grace.id)).rows.length === 1
        && (await byNo(noGraceL, grace.id)).rows.length === 1);
    check('⑭ B1 别的玩家的号(自研)→ 查不到', (await byNo(noGrace)).rows.length === 0);
    check('⑭ B1 别的玩家的号(三方)→ 查不到', (await byNo(noGraceP)).rows.length === 0);
    check('⑭ B1 别的玩家的号(六合彩)→ 查不到', (await byNo(noGraceL)).rows.length === 0);
    check('⑭ B1 前置:别的租户那个号在它自己的租户里查得到',
      (await q(other, 'orders', hank.id, 10, { id: formatRoundNo(noOther) })).rows.length === 1);
    check('⑭ B1 别的租户的号 → 查不到', (await byNo(noOther)).rows.length === 0);

    // B2 原 id 仍可查(三方旧拉单表 id 见 ⑬)
    check('⑭ B2 自研原 id 仍可查', ids(await fr({ id: fr1.id })) === one(fr1.id));
    check('⑭ B2 六合彩原 id 仍可查(只回那一注,不扩成整次提交)', ids(await fr({ id: g1.id })) === one(g1.id));
    check('⑭ B2 三方 T09 新 id 仍可查', ids(await fr({ id: fwBet.id })) === one(fwBet.id));
    check('⑭ B2 原 id 恰好长得像注单号 → 仍按原 id 认得到', ids(await fr({ id: oddId })) === one(oddId));

    // B4 一页查几次号:数 `RoundNo.findMany`(批量查号)的调用次数
    let lookups = 0;
    prisma.$use(async (params, next) => {
      if (params.model === 'RoundNo' && params.action === 'findMany') lookups += 1;
      return next(params);
    });
    const lookupsFor = async (limit: number) => { lookups = 0; await fr(undefined, limit); return lookups; };
    const c1 = await lookupsFor(1);
    const c10 = await lookupsFor(10);
    check('⑭ B4 一页的查号次数固定、不随行数增长(1 行 / 9 行都是三条线各一次)', c1 === 3 && c10 === 3,
      `1 行 ${c1} 次 · 9 行 ${c10} 次`);
  } finally {
    for (const id of made) {
      // 三方流水与拉单表不随租户级联删,显式清(夹具只许留在跑它的那一轮里)。
      // 注单号登记表 `RoundNo` 同样没有外键,不随租户删。
      await prisma.roundNo.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.providerTransaction.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.providerBetOrder.deleteMany({ where: { tenantId: id } }).catch(() => {});
      // 六合彩注单与期次同样没有指向租户的外键,不随租户删(T29 实测:此前每跑一轮留下 3 期 + 数注)。
      await prisma.lotteryBet.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.lotteryDraw.deleteMany({ where: { tenantId: id } }).catch(() => {});
      await prisma.tenant.delete({ where: { id } }).catch(() => {});
    }
    await prisma.$disconnect();
  }
}

main().then(() => process.exit(failed)).catch((e) => { console.error(e); process.exit(1); });
