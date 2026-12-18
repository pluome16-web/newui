import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { familyOf, ALL_NETWORKS } from '@/lib/networks';
import { rescanOwnAddress } from '@/lib/depositRescan';
import { humanizeLookback } from '@/lib/networkSpec';
import { tenantMinDepositUsd } from '@/lib/custody';
import { formatUsd } from '@/lib/money';
import { persistentRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import type { DepositNetwork } from '@prisma/client';

// 玩家自助:「我已经转账了,帮我查一下」。
//
// ── 为什么需要它 ──────────────────────────────────────────────────────────
// 常规扫链是游标驱动、只往前走的,而充值地址是**永久**的 —— 玩家很可能把地址存下来,
// 隔几天直接转账。那时他的地址已不在热池里,那几个块被扫过去了,钱**永远进不来
// 且零记录**:玩家看不到、运营也看不到。此前唯一的补救是找客服 + 后台手工补记
// (而补记的后台入口 2026-08-10 之前也没有)。
//
// 这条接口把补救权交回玩家自己:点一下,从链头往回翻他自己那个地址的到账记录。
// 找到的每一笔仍走 `creditCryptoTransfer` —— 幂等、确认数、最小额、重组守卫一道不绕。
//
// **限流按用户,不按 IP**:回溯扫描是分页 getLogs,一次十几个 RPC 请求;
// 按 IP 限的话同一个网吧/NAT 后面的玩家会互相挤掉,而这是他们拿回自己钱的入口。
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    // 5 分钟 3 次:够玩家等确认时多点两下,又不至于把节点配额打满。
    const rl = await persistentRateLimit(`deprescan:${user.id}`, 3, 5 * 60 * 1000);
    if (!rl.ok) return jsonError('查询过于频繁,请 5 分钟后再试(链上确认本身也需要几分钟)', 429);

    const parsed = z.object({ network: z.string(), address: z.string().min(4) }).safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    if (!ALL_NETWORKS.includes(parsed.data.network as DepositNetwork)) return jsonError('不支持的网络');

    const tenant = await tenantById(user.tenantId);
    if (!tenant) return jsonError('租户不存在', 404);

    // 归属校验在服务层里(资金入口的护栏不放在路由,免得下一个调用点忘了带)。
    const results = await rescanOwnAddress({
      tenant, userId: user.id, address: parsed.data.address.trim(),
      family: familyOf(parsed.data.network as DepositNetwork),
    });

    const sum = (k: 'credited' | 'confirming' | 'found' | 'belowMin' | 'alreadyCredited') =>
      results.reduce((a, r) => a + r[k], 0);
    const credited = sum('credited');
    const confirming = sum('confirming');
    const found = sum('found');
    const belowMin = sum('belowMin');
    const errored = results.filter((r) => r.error);
    // 这次**真的**回看了多久 —— 取各链里最浅的那个,别拿最深的去许诺。
    const depth = results.filter((r) => !r.error).map((r) => r.lookbackSeconds);
    const lookback = depth.length ? humanizeLookback(Math.min(...depth)) : '';

    // 给玩家一句能自己判断下一步的话,而不是一个状态码。
    // **每一种结局各说各的**(2026-08-31 盘点 #4)。改之前入账函数所有的"没入账"
    // 都被折进一个 `skipped`,于是一笔**低于最低充值额、一分钱都没进**的转账,
    // 系统回的是「都已经入过账了,没有遗漏」—— 玩家等着钱到,而它永远不会到。
    //
    // 「没查到」那一句也必须**说出回看了多久**(盘点 #3)。改之前它说的是
    // 「请确认转账用的是同一条链、同一个地址」—— 把我方窗口不够说成玩家转错了。
    const minUsd = tenantMinDepositUsd(tenant);
    const message = errored.length && found === 0
      ? '暂时查不了,请稍后再试或联系客服'
      : credited > 0 ? `已找到并入账 ${credited} 笔,余额已更新`
      : confirming > 0 ? `已找到 ${confirming} 笔,链上确认数还不够,到账后会自动入账并通知你`
      // 低于最低额排在「早就入过账」前面:它是**钱没到**,而后者是钱已经到了。
      // 两者混在一起说,前者就会被后者那句"没有遗漏"盖掉。
      : belowMin > 0 ? `找到 ${belowMin} 笔转账,但都低于本站单笔最低充值额 ${formatUsd(minUsd)} USD —— 这些不会入账,请联系客服处理`
      : found > 0 ? '这个地址上的到账记录都已经入过账了,没有遗漏'
      : `最近 ${lookback}内,这个地址上没有查到到账记录。如果你的转账更早,或确认转的是同一条链与同一个地址,请联系客服人工核对`;
    return jsonOk({ credited, confirming, found, belowMin, lookback, message, failedNetworks: errored.map((r) => r.network) });
  } catch (e) {
    // 归属校验失败走 `RescanOwnershipError`(自带 403),由 handleError 统一透出 ——
    // 这里原来是一句 `e.message === '地址不属于当前账户'` 的文案比较,改文案即失效。
    return handleError(e);
  }
}
