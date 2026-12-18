import { z } from 'zod';
import { hashServerSeed, floatStream } from '@/lib/provablyFair';
import { isMinigameCode } from '@/lib/minigameConfig';
import { LUCKYWHEEL_CODE, wheelParamsSchema, drawWheel } from '@/games/minigames/luckywheel';
import { chohanParamsSchema, rollChohan } from '@/games/minigames/chohan';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { jsonOk, jsonError } from '@/lib/api';

// 公开、无状态的复算器(照 `/api/games/[game]/verify`):拿揭示的种子 + 客户端种子 + nonce +
// 当局下注内容与奖金表版本,重算结果。不读库、不需要登录。
const schema = z.object({
  serverSeed: z.string().min(1),
  clientSeed: z.string().min(1),
  nonce: z.number().int().nonnegative(),
  params: z.record(z.unknown()),
  paytableVersion: z.number().int().positive(),
});

export async function POST(req: Request, { params }: { params: { code: string } }) {
  if (!isMinigameCode(params.code)) return jsonError('未知游戏', 404);
  const parsed = schema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return jsonError('参数错误');
  const { serverSeed, clientSeed, nonce, params: gameParams, paytableVersion } = parsed.data;
  const { paytableVersion: _pv, ...rest } = gameParams;
  void _pv;

  try {
    if (params.code === LUCKYWHEEL_CODE) {
      const p = wheelParamsSchema.safeParse(rest);
      if (!p.success) return jsonError('参数错误');
      const { result, payoutCents } = drawWheel(floatStream(serverSeed, clientSeed, nonce, p.data.times), p.data, paytableVersion);
      return jsonOk({ serverSeedHash: hashServerSeed(serverSeed), result, payoutTotal: fromMinorUnits(payoutCents, ACCOUNT_CURRENCY) });
    }
    const p = chohanParamsSchema.safeParse(rest);
    if (!p.success) return jsonError('参数错误');
    // 骰点与押注金额无关;这里只复算骰点与输赢,金额按 1 元算出的派彩无意义,不返回。
    const { result } = rollChohan(floatStream(serverSeed, clientSeed, nonce, 2), p.data, 100n, paytableVersion);
    return jsonOk({ serverSeedHash: hashServerSeed(serverSeed), result });
  } catch {
    return jsonError('奖金表版本不存在');
  }
}
