// 验收用例 #11(逐球对账 + 复算可行性判定)。
//
// **原始写法是错的,2026-07-30 实测后重写。** 原脚本断言 `round/verify` 返回 `match===true` ——
// 对方合约里**没有这个字段**,是我方自造的。小钢珠是「逐球开奖」:verify 返回的是**公式**
// (`landingFloat = HMAC-SHA256(serverSeed, clientSeed+":"+nonce)`),要求用**揭示后的
// serverSeed** 逐球重算,响应里明写「本响应无单一 winningNumber/settlePrice」。
//
// 而 serverSeed 按 commit-reveal 只在「玩家换种子 / 结束会话」时揭示,对方**没有任何接口**
// 能取历史局的已揭示种子(实测 `recon/orders` 与 `round/detail` 的全部字段里零 seed/nonce)。
// 结论:**真正的可证明公平复算,在对方当前接口下做不到** —— 已列为待对方补的接口。
// 这个脚本因此**不再假装能复算**,改为验它当前真的能验的两件事:
//   ① 逐球订单与我方扣款**按金额逐笔对平**(对方一球一单、我方多球合并成一笔回调,
//      所以**按 betTxnId 分组求和比对,绝不按条数比**);
//   ② 对方开奖信息打印出来供人工比对币安行情(验收清单要求人工核 1 局)。
// 复算那一条**显式报「阻塞」**,不计入通过数 —— 静默跳过会让这条验收看起来做完了。
//
// 为什么走 cgReconPost 而不是手写 fetch:与 contract-probe 同一条理由 —— 手写的只能证明
// "某种签法能过",证明不了**我方那条链路**能过(cgReconPost → cgPost → cgOutboundHeaders → cgSign)。
//
// 只读:不发起 launch、不下注、不写库。
// 用法:npx tsx scripts/cg-verify-rounds.ts [局数,默认 3]
import { PrismaClient } from '@prisma/client';
import { cgReconPost } from '../src/integrations/cryptogame/client';
import { cgApiBase, cgOperatorId, cgConfigured } from '../src/integrations/cryptogame/signing';
import { CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { ensureProviderIntegration } from '../src/lib/providerIntegration';
import { NOT_CONFIGURED_HINT } from './cgProbeCommon';

const prisma = new PrismaClient();
let pass = 0, fail = 0, block = 0;
const ok = (m: string) => { pass++; console.log('  ✓', m); };
const bad = (m: string) => { fail++; console.log('  ✗', m); };
/** 卡在对方手里、我方做不了的项:既不算过也不算错,单独计数并在结尾列出。 */
const blocked = (m: string) => { block++; console.log('  ⏸', m); };

interface TheirOrder { betTxnId: string; betAmount: string | number }
/** 对方金额是字符串「元」,统一转分;**禁止浮点**,按小数点切开算。 */
function theirCents(v: string | number): bigint {
  const [i, f = ''] = String(v).split('.');
  return BigInt(i) * 100n + BigInt((f + '00').slice(0, 2));
}

async function main() {
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 同步取值读的是进程内快照,进程刚起时为空(D-07)
  if (!cgConfigured() || !cgApiBase()) throw new Error(NOT_CONFIGURED_HINT);
  const want = Number(process.argv[2] ?? 3);

  // 取我方真实落库的牌局(倒序,优先验最近的);带上我方金额,便于与对方开奖并列人工核对
  // **场次唯一键是 (gameCode, roundId),不是 roundId。** 对方的局号只在同一款游戏内唯一 ——
  // 只按 roundRef 分组的话,两款游戏撞上同一个局号时会被并成一局:金额相加、
  // `gameCode` 取到哪个是随机的,于是拿着 A 游戏的局号去查 B 游戏,复算必然对不上,
  // 而失败原因看起来像「对方数据不对」。
  const rounds = await prisma.providerTransaction.groupBy({
    by: ['roundRef', 'gameCode'],
    where: { provider: CRYPTOGAME_PROVIDER, roundRef: { not: null }, gameCode: { not: null } },
    _sum: { amount: true },
    _count: { _all: true },
    orderBy: { _max: { createdAt: 'desc' } },
    take: want,
  });
  if (rounds.length === 0) throw new Error('我方无 cryptogame 牌局数据,先跑一轮真实下注');

  console.log(`── 可证明公平复算(验收 #11)──\n基址 ${cgApiBase()} · operator ${cgOperatorId()} · 抽 ${rounds.length} 局\n`);

  for (const r of rounds) {
    const roundId = r.roundRef!;
    const ourCode = r.gameCode!;
    const rows = await prisma.providerTransaction.findMany({
      where: { provider: CRYPTOGAME_PROVIDER, roundRef: roundId, gameCode: ourCode },
      select: { type: true, amount: true, gameCode: true, txRef: true },
    });
    // 我方这一局的逐笔扣款(交易号 → 金额),用于与对方逐球订单分组求和后比对
    const ourBetByRef = new Map<string, bigint>();
    for (const x of rows) if (x.type === 'BET') ourBetByRef.set(x.txRef, (ourBetByRef.get(x.txRef) ?? 0n) + x.amount);
    const ourTxRefs = new Set(ourBetByRef.keys());
    const bet = rows.filter((x) => x.type === 'BET').reduce((s, x) => s + x.amount, 0n);
    const win = rows.filter((x) => x.type === 'WIN').reduce((s, x) => s + x.amount, 0n);
    console.log(`局 ${roundId}(${ourCode}) 我方:下注 ${Number(bet) / 100} / 派彩 ${Number(win) / 100} USD`);

    // 对方两个接口都**必须**带 `gameCode`,且要的是**他们的原始码**(`pachinko`),
    // 不是我方带前缀的码(`cg:pachinko` 会得到 1007「未知游戏码」)。
    // 映射从 `ProviderGame` 表查,**不做字符串截断** —— 前缀哪天变了,截断是静默错的。
    const catalog = ourCode
      ? await prisma.providerGame.findFirst({ where: { provider: CRYPTOGAME_PROVIDER, code: ourCode }, select: { externalCode: true } })
      : null;
    const gameCode = catalog?.externalCode;
    if (!gameCode) { bad(`  我方目录里查不到 ${ourCode} 的对方原始码 —— 跳过(不算通过)`); continue; }

    try {
      // ── ① 逐球订单 ↔ 我方扣款,按金额对平 ──────────────────────────────────
      const od = await cgReconPost<{ orders?: TheirOrder[] }>('/provider/recon/orders', { roundId, gameCode, limit: 1000 });
      const orders = (od?.orders ?? []).filter((o) => ourTxRefs.has(o.betTxnId));
      if (orders.length === 0) { bad(`  对方逐球订单里找不到我方任何交易号`); }
      else {
        // 对方一球一单、我方多球合并一笔回调 → **按 betTxnId 分组求和**,不比条数
        const theirs = new Map<string, bigint>();
        for (const o of orders) theirs.set(o.betTxnId, (theirs.get(o.betTxnId) ?? 0n) + theirCents(o.betAmount));
        const diffs: string[] = [];
        for (const [ref, sum] of theirs) {
          const mine = ourBetByRef.get(ref);
          if (mine === undefined) diffs.push(`${ref} 我方无此扣款`);
          else if (mine !== sum) diffs.push(`${ref} 我方 ${mine} ≠ 对方 ${sum}(分)`);
        }
        if (diffs.length) bad(`  逐球对账不平:${diffs.join(' / ')}`);
        else ok(`  逐球对账:${orders.length} 球 → ${theirs.size} 笔扣款,金额逐笔相符`);
      }

      // ── ② 开奖信息(人工比对币安行情用)─────────────────────────────────
      const detail = await cgReconPost<Record<string, unknown>>('/provider/round/detail', { roundId, gameCode });
      console.log(`    对方开奖:中奖号 ${String(detail?.winningNumber)} · 结算价 ${String(detail?.settlePrice)} · 源 ${String(detail?.priceSource)} · 结算时刻 ${new Date(Number(detail?.settleTime)).toISOString()}`);

      // ── ③ 复算可行性:显式报阻塞,**不计入通过** ────────────────────────
      const v = await cgReconPost<Record<string, unknown>>('/provider/round/verify', { roundId, gameCode });
      const hasSeed = JSON.stringify(v).toLowerCase().includes('seed"') && !JSON.stringify(v).includes('serverSeedHash');
      if (hasSeed) bad('  对方已开始返回种子 —— 复算已可做,该改脚本真的重算了(此分支是提醒,不是缺陷)');
      else blocked('  可证明公平复算:对方未返回已揭示 serverSeed,当前接口下无法重算(待对方补)');
    } catch (e) {
      bad(`  调用失败:${e instanceof Error ? e.message : String(e)}`);
    }
  }

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} 通过 / ${fail} 失败 / ${block} 阻塞(等对方)`);
  if (block > 0) console.log('   ⏸ 阻塞项不是我方缺陷,也**不算通过** —— 见文件头「复算做不到」的说明。');
  if (fail > 0) process.exitCode = 1;
}

main().finally(() => prisma.$disconnect());
