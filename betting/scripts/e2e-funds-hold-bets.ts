// 资金保护态拦自研游戏与六合彩下注 E2E(betting_test 专用,服务层直调)。
//
// 2026-09-19 PO 定:保护态原来只拦提现与三方下注,玩家页面与 AI 客服却一直说「提现与下注都不可用」。
// 缺口落在「来历不明入账」那一档 —— 余额是正的,放它在自研游戏 / 六合彩下注,那笔钱会变成流水、
// 再变成推荐人可提走的佣金。欠款那一档不受影响(账本本来就不许借记使余额更负)。
//
// **两条下注路径逐条钉,不合并**(纪律 ②⁷):每条都走「基线能下 → 挂上后被拒 → 放行后恢复」。
// 基线那一步证明后面的拒绝来自保护态,不是别的闸(纪律 ②‴);拒因按原文比对,不只看「被拒」。
// 被拒时还要核「什么都没发生」:余额不变、没有新注单。
// 收尾挂在「建出来」那一刻(`trackTenant`),正常跑完与异常两条出口都由 `runE2E` 清。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-funds-hold-bets.ts

import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { playGame, GameError } from '../src/games/engine';
import { lotteryDayOf, demoYearMappings } from '../src/lib/lotteryConfig';
import { saveLotteryConfig, createDraw, publishDraw, placeBets, LotteryError } from '../src/lib/lottery';
import { enterUnanchoredHold, releaseFundsHold, fundsHoldOf, FUNDS_HOLD_PLAYER_MESSAGE } from '../src/lib/fundsHold';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failed++; console.error(`  ✗ ${label}${extra ? ` — ${extra}` : ''}`); }
  else console.log(`  ✓ ${label}${extra ? ` — ${extra}` : ''}`);
}
async function rejects(fn: () => Promise<unknown>): Promise<unknown> {
  try { await fn(); return null; } catch (e) { return e; }
}
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function main() {
  const slug = `e2e-fhold-${Date.now()}`;
  let tenant = await prisma.tenant.create({ data: { slug, name: 'Funds hold bets E2E', config: {} } });
  trackTenant(tenant.id);
  const T = tenant.id;
  const user = await prisma.user.create({ data: { tenantId: T, username: `${slug}-u`, passwordHash: 'x'.repeat(60) } });
  const U = user.id;

  await prisma.$transaction(async (tx) => {
    const ua = await getOrCreateAccount(tx, { tenantId: T, type: 'USER', currency: 'USD', userId: U });
    const ext = await getOrCreateAccount(tx, { tenantId: T, type: 'EXTERNAL', currency: 'USD' });
    await postJournal(tx, {
      repeatable: '资金保护态下注 E2E 夹具:每轮自建租户,跑完整个删掉',
      tenantId: T, type: 'DEPOSIT', reference: `${slug}:seed`,
      postings: [{ account: ext, amount: -10_000n }, { account: ua, amount: 10_000n }],
    });
  });
  await saveLotteryConfig(T, { enabled: true, yearMappings: demoYearMappings() });
  const closeAt = new Date(Date.now() + 10 * 60_000);
  const draw = await createDraw(T, { issue: `${slug}-1`, drawDate: lotteryDayOf(closeAt), closeAt });
  await publishDraw(T, draw.id, 'fixture');
  tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: T } });

  const dice = () => playGame({ gameCode: 'dice', userId: U, tenantId: T, currency: 'USD', betAmount: 100n, params: { target: 50, direction: 'over' }, tenant });
  const lotto = () => placeBets({ tenantId: T, userId: U, drawId: draw.id, play: 'tema', entries: [{ option: '07', amountCents: 100n }] });
  const balance = async () => (await prisma.account.findFirstOrThrow({ where: { tenantId: T, userId: U, type: 'USER' } })).balance;
  const rounds = () => prisma.gameRound.count({ where: { tenantId: T, userId: U } });
  const lbets = () => prisma.lotteryBet.count({ where: { tenantId: T, userId: U } });

  // ── 基线:没挂保护态时两条路都能下 ────────────────────────────────────────
  const b1 = await rejects(dice);
  check('基线①:自研下注可用', b1 === null, b1 ? msgOf(b1) : '');
  const b2 = await rejects(lotto);
  check('基线②:六合彩下注可用', b2 === null, b2 ? msgOf(b2) : '');

  // ── 挂上「来历不明入账」那一档(只经 fundsHold 的写方,与生产同一条路)────
  const bal = await balance();
  check('夹具:余额为正(这一档正是余额为正的那种,欠款那档账本本来就挡)', bal > 0n, `余额 ${bal}`);
  const entered = await prisma.$transaction((tx) => enterUnanchoredHold(tx, {
    userId: U, balanceCents: bal, negativeBalanceThresholdCents: -10_000n, currentReason: null,
  }));
  check('夹具:保护态已挂上', entered && (await fundsHoldOf(prisma, U)) === 'unanchored_credit');

  const [bal0, r0, l0] = [await balance(), await rounds(), await lbets()];

  const h1 = await rejects(dice);
  check('拦①:自研下注被拒,拒因是资金保护', msgOf(h1) === FUNDS_HOLD_PLAYER_MESSAGE, h1 ? msgOf(h1) : '(没拒)');
  check('拦①′:拒绝是 GameError(接口透出原文),不是裸 Error(会变成「服务器错误」)', h1 instanceof GameError);
  const h2 = await rejects(lotto);
  check('拦②:六合彩下注被拒,拒因是资金保护', msgOf(h2) === FUNDS_HOLD_PLAYER_MESSAGE, h2 ? msgOf(h2) : '(没拒)');
  check('拦②′:拒绝是 LotteryError(接口透出原文),不是裸 Error', h2 instanceof LotteryError);

  check('被拒时什么都没发生:余额不变', (await balance()) === bal0);
  check('被拒时什么都没发生:没有新的自研局', (await rounds()) === r0);
  check('被拒时什么都没发生:没有新的六合彩注单', (await lbets()) === l0);

  // ── 人工放行后恢复(保护态必须可逆)─────────────────────────────────────────
  const rel = await releaseFundsHold({ tenantId: T, userId: U, actorLabel: 'e2e', note: '核实完毕,放行' });
  check('放行:保护态已解除', rel.released && (await fundsHoldOf(prisma, U)) === null);
  const a1 = await rejects(dice);
  check('恢复①:放行后自研下注恢复', a1 === null, a1 ? msgOf(a1) : '');
  const a2 = await rejects(lotto);
  check('恢复②:放行后六合彩下注恢复', a2 === null, a2 ? msgOf(a2) : '');

  console.log(failed ? `\n资金保护态下注 E2E:${failed} 条失败\n` : '\n资金保护态下注 E2E:全部通过\n');
  if (failed) throw new Error(`${failed} 条断言失败`);
}

runE2E(main, '资金保护态下注 E2E');
