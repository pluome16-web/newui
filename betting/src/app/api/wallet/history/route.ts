import { requireUserEvenIfSiteSuspended } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import { getUserLedgerHistory, ledgerKindLabel } from '@/lib/ledger';
import { resolveWalletRefs } from '@/lib/walletRoundNo';
import { getGameDef } from '@/games/registry';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { networkConfig } from '@/lib/networks';
import { jsonOk, handleError } from '@/lib/api';
import type { DepositNetwork } from '@prisma/client';
import { minigameMeta } from '@/lib/minigameConfig';
import { ledgerCategoryFilter } from '@/lib/ledgerCategorySpec';

// Player balance-change history (充值/提现/投注/盈利/退款/奖励/返佣...).
// Scoped to the authenticated user's own USD account, so it's inherently
// tenant + user isolated. Paginated newest-first.
export async function GET(req: Request) {
  try {
    const user = await requireUserEvenIfSiteSuspended();
    const sp = new URL(req.url).searchParams;
    const limit = Math.min(Math.max(Number(sp.get('limit')) || 20, 1), 100);
    const offset = Math.max(Number(sp.get('offset')) || 0, 0);
    // Optional category filter → journal types (+ reason for VIP).
    // 分组口径与后台「会员账变」共用一份(`ledgerCategorySpec`,2026-10-03 从这里搬出,行为不变)。
    const { types, reasons } = ledgerCategoryFilter(sp.get('type'));

    const { items, total } = await getUserLedgerHistory(user.id, user.tenantId, ACCOUNT_CURRENCY, { limit, offset, types, reasons });
    // 「编号」那一格:整页按来源批量解析(查询次数固定,不随行数增长),租户 + 玩家双作用域。
    // 游戏行给注单号 / 期号 / 「编号未分配」,充值提现给订单号 —— 口径全在 walletRoundNo(T07)。
    const refs = await resolveWalletRefs(prisma, { tenantId: user.tenantId, userId: user.id }, items);

    // Resolve the game label from each entry's metadata.game. In-house games use
    // a bare code (e.g. 'dice'); provider games use a 'pp:...' code. Non-game
    // flows (deposit/withdraw/bonus/referral) have no metadata.game -> empty.
    const gameCodes = [...new Set(
      items.map((it) => (typeof it.metadata.game === 'string' ? it.metadata.game : '')).filter(Boolean),
    )];
    const providerCodes = gameCodes.filter((c) => c.includes(':'));
    const providerGames = providerCodes.length
      ? await prisma.providerGame.findMany({ where: { code: { in: providerCodes } }, select: { code: true, name: true } })
      : [];
    const providerName = new Map(providerGames.map((g) => [g.code, g.name]));
    const gameLabel = (code: string): string => {
      if (!code) return '';
      if (code.includes(':')) return providerName.get(code) ?? code;
      // 营销小游戏不在自研游戏注册表里(刻意不进游戏目录),名字从小游戏名录取。
      return getGameDef(code)?.name ?? minigameMeta(code)?.name ?? code;
    };

    return jsonOk({
      total,
      limit,
      offset,
      items: items.map((it) => {
        const md = it.metadata ?? {};
        const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
        const isDeposit = it.type === 'DEPOSIT';
        // 充值的链/来源/txHash 在 journal metadata 里(充值不进 Transaction 表);
        // 提现的这些字段来自 JOIN 的 Transaction。统一到同一组输出字段。
        const depMethod = isDeposit ? str(md.method) : null; // CRYPTO | FIAT
        const depToken = isDeposit ? (str(md.token) ?? str(md.sourceCurrency)) : null;
        const depChannel = isDeposit ? str(md.channel) : null;
        const network = it.network ?? (isDeposit ? str(md.network) : null);
        const txHash = it.txHash ?? (isDeposit ? str(md.txHash) : null);
        const cfg = network ? networkConfig(network as DepositNetwork) : null;
        const source = !isDeposit ? null
          : depMethod === 'CRYPTO' ? (depToken ? `链上充值 · ${depToken}` : '链上充值')
          : depMethod === 'FIAT' ? (depChannel ? `法币充值 · ${depChannel}` : '法币充值')
          : null;
        // 编号:提现 = 提现单号(Transaction id),充值 = 系统充值订单号(DepositOrder id);
        // 游戏行 = 注单号 / 六合彩汇总行 = 期号 / 没有号 = 「编号未分配」;其余照旧给分录上的关联号。
        // ⚠️ **分录的 `reference` 不再原样透出**(D-134 ③):自研老行的是 `{游戏}:{内部用户 id}:{nonce}`、
        //    六合彩汇总行的是 `lottery-win:{期次}:{内部用户 id}` —— 原样透出就是把内部用户 id 发给浏览器。
        //    不用 txHash:logIndex 当单号。
        const ref = refs.get(it.id) ?? { kind: 'other' as const, value: null };
        return {
          id: it.id,
          kind: ledgerKindLabel(it.type, it.metadata),
          type: it.type,
          reason: str(md.reason), // 客户端按 reason+mode 聚合实时返水
          // 提现被拒时运营写的原因(与 reason 分开:那个是分录类型标识,不能混)。
          // 玩家看到的是「提现退回」+ 这句话,而不是一笔无法解释的入账。
          rejectNote: str(md.rejectNote),
          // 充值冲正时运营填的原因(盘点 #10)。与 rejectNote 同样是**给玩家看的那句话**:
          // 钱从他账上扣走了,不给原因他只会看到一笔无法解释的扣款。
          reverseNote: str(md.reverseNote),
          mode: str(md.mode),
          game: gameLabel(typeof it.metadata.game === 'string' ? it.metadata.game : ''),
          direction: it.amount < 0n ? 'out' : 'in',
          amount: fromMinorUnits(it.amount, ACCOUNT_CURRENCY),
          currency: ACCOUNT_CURRENCY,
          balanceAfter: fromMinorUnits(it.balanceAfter, ACCOUNT_CURRENCY),
          withdrawalStatus: it.withdrawalStatus,
          // 编号(哪一种 + 值;注单号是 16 位纯数字,分隔符由前端 formatRoundNo 加)+ 来源 + 链 + 地址 + txHash
          refKind: ref.kind,
          refValue: ref.value,
          withdrawalId: it.withdrawalId,
          source,
          network,
          networkLabel: cfg?.label ?? null,
          payoutStatus: it.payoutStatus,
          toAddress: it.toAddress,
          addressUrl: cfg?.explorerAddress && it.toAddress ? cfg.explorerAddress + it.toAddress : null,
          txHash,
          txUrl: cfg?.explorerTx && txHash ? cfg.explorerTx + txHash : null,
          createdAt: it.createdAt,
        };
      }),
    });
  } catch (e) {
    return handleError(e);
  }
}
