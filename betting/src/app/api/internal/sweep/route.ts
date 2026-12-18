import { z } from 'zod';
import crypto from 'node:crypto';
import { prisma } from '@/lib/prisma';
import { tenantPayoutSecret, treasuryAddressSet, liveNetworks, tenantRpcUrl } from '@/lib/custody';
import { fundedDepositTargets } from '@/lib/fundedAddresses';
import { networkConfig, familyOf } from '@/lib/networks';
import { usdCentsFromBaseUnits } from '@/lib/fundsMath';
import { noteSignerAuthFailure, clearSignerAuthFailure } from '@/lib/signerAuth';
import { sweepReportViolation } from '@/lib/sweepVerify';
import { anchorTokenContract } from '@/lib/sweepVerifySpec';
import { ipRateLimit } from '@/lib/rateLimit';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import type { DepositNetwork } from '@prisma/client';

/**
 * **归集签名器协议**(2026-09-01 资金板块盘点 F6 下半)。
 *
 * 与出款签名器(`/api/internal/payouts`)同一形状:租户那台持**种子**的机器用
 * 租户 slug + signer 密钥认证,自己派生私钥、自己签名广播,**平台永远不碰私钥**。
 *
 * ── 为什么归集需要「种子」而不是出款那把单私钥 ────────────────────────────
 * 出款是从**国库**一个地址往外发,一把私钥就够。
 * 归集是把**每个玩家充值地址**上的钱收进国库 —— 每个地址的私钥都要由种子按派生序号算。
 * 所以这个签名器持有的秘密比出款签名器更敏感,它**只能**跑在租户自己的机器上。
 *
 * ── GET:要归集哪些地址 ───────────────────────────────────────────────────
 * **只列真的收到过钱的地址**(有一张 `CREDITED` 充值订单用过的那些)——
 * 与偿付能力的资产口径同一个扫描面(F4)。从没入过账的地址不会有余额,
 * 列出来只是让签名器白查一遍链。
 *
 * ── POST:回报一次归集 ────────────────────────────────────────────────────
 * 幂等锚是 `(tenantId, network, txHash)`:签名器重启或网络重试导致的重复回报只留一行。
 * **不进账本** —— 归集是同一个主体在自己的两个地址之间挪钱,玩家负债与平台资产都没变;
 * 记成分录会凭空多出一进一出,把 GGR 与资金毛利桥的口径带歪。
 */

export const dynamic = 'force-dynamic';

function safeEq(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

// 与出款那条同一套节流:signer 密钥不许被在线爆破。
async function throttled(req: Request, slug: string | null): Promise<boolean> {
  const { ok } = await ipRateLimit(req, `sweep:${slug ?? 'none'}`, 120, 60_000);
  return !ok;
}

/**
 * 认证。**失败时区分「后台没配密钥」与「密钥对不上」并记一笔**(2026-09-01)——
 * 此前两者都只是 `null`,而平台侧把它们和「签名器根本没在跑」显示成同一句话
 * 「未在线」。2026-09-01 实撞:签名器带着旧密钥连敲一小时,后台一个字都没说,
 * 最后靠人从签名器日志、数据库、链上三个方向对出来。
 * **平台在第一次 401 的那一秒就已经知道了**,只是把这个信息丢掉了。
 *
 * 只在 slug 解析到**真实租户**时才记 —— 否则猜个 slug 就能往库里造行。
 */
async function authTenant(slug: string | null, presented: string | null) {
  if (!slug || !presented) return null;
  const tenant = await prisma.tenant.findFirst({ where: { slug } });
  if (!tenant) return null; // 租户都不存在 —— 不记,那是噪音不是故障
  const secret = tenantPayoutSecret(tenant);
  if (!secret) { await noteSignerAuthFailure(tenant.id, 'no_secret'); return null; }
  if (!safeEq(secret, presented)) { await noteSignerAuthFailure(tenant.id, 'mismatch'); return null; }
  // 认证成功 → 清掉失败记录。**这一步是硬性的**:不清就会变成一行永远红的提示。
  await clearSignerAuthFailure(tenant.id);
  return tenant;
}

/** GET ?tenant=<slug> + x-payout-secret → 这个租户要归集的地址清单与目的地。 */
export async function GET(req: Request) {
  try {
    const url = new URL(req.url);
    const slug = url.searchParams.get('tenant');
    if (await throttled(req, slug)) return jsonError('请求过于频繁', 429);
    const tenant = await authTenant(slug, req.headers.get('x-payout-secret'));
    if (!tenant) return jsonError('认证失败', 401);

    const treasury = treasuryAddressSet(tenant);
    // 「真收到过钱的地址 × 网络」走共用件(2026-09-02 盘点 #1/#6):与偿付能力
    // 同一个取数点。distinct 两维、testnet 过滤、"关链不弃管存量" 的口径都在那里。
    const funded = await fundedDepositTargets(tenant.id);
    // 派生序号从 DepositAddress 取 —— 签名器要靠它算这个地址的私钥。
    // **只查清单里的地址**(盘点 #7 收窄):此前整租户全量载入拼 Map,
    // 十万用户时是十万行陪跑。
    const byAddress = new Map(
      (await prisma.depositAddress.findMany({
        where: { tenantId: tenant.id, address: { in: funded.map((f) => f.address) } },
        select: { address: true, derivationIndex: true },
      })).map((r) => [r.address, r]),
    );

    // 已停用的链只做**标注**,不过滤(2026-09-02 用户翻案拍板):
    // 关链是「暂停收钱」,链上的存量仍要归得回来。
    const live = new Set<DepositNetwork>(liveNetworks(tenant));
    const targets: Array<Record<string, unknown>> = [];
    // 「有目标但该族没登记国库」要计数带出去(2026-09-03 实撞):此前只 continue ——
    // 只要**另一个族**配了国库,签名器那句「没登记国库」大警告就不触发,
    // 这个族的目标无声消失,用户对着「跳过 5 个」完全看不出还有 Nile 的钱没列进来。
    const skippedNoTreasury: Record<string, number> = {};
    for (const f of funded) {
      const meta = byAddress.get(f.address);
      // 派生序号取不到就跳过:没有它签名器算不出私钥,列出来只会让它报错。
      if (!meta || meta.derivationIndex === null) continue;
      const cfg = networkConfig(f.network);
      const family = familyOf(f.network);
      const dest = family === 'TRON' ? treasury.tron[0] : treasury.evm[0];
      if (!dest) { skippedNoTreasury[family] = (skippedNoTreasury[family] ?? 0) + 1; continue; }
      // **按 (地址 × 代币) 展开**(2026-09-01 多代币):同一个充值地址上可能同时
      // 躺着 USDT 和 USDC —— 只归其中一个,另一个会一直留在那儿而没人知道。
      for (const tk of cfg.tokens) {
        targets.push({
          network: f.network, family,
          // 这条链当前被租户停用(或家族待重验)—— 存量照归,签名器侧打标即可。
          networkDisabled: !live.has(f.network),
          derivationIndex: meta.derivationIndex,
          address: f.address,
          toAddress: dest,
          tokenSymbol: tk.symbol,
          tokenContract: tk.contract,
          tokenDecimals: tk.decimals,
          // 广播用 RPC 下发(2026-09-02,与打款接口同一口径):租户后台配的 → 平台
          // env 兜底 → null。签名器本机 RPC_URL_* 优先于它。
          rpcUrl: tenantRpcUrl(tenant, f.network) || cfg.rpcUrl || null,
        });
      }
    }
    return jsonOk({ targets, skippedNoTreasury, treasuryConfigured: { evm: treasury.evm.length > 0, tron: treasury.tron.length > 0 } });
  } catch (e) {
    return handleError(e);
  }
}

const ReportSchema = z.object({
  tenant: z.string(),
  network: z.string(),
  fromAddress: z.string(),
  toAddress: z.string(),
  /** 十进制字符串 —— **不用 number**:最小单位可能超过 2^53(资金规范第一条)。 */
  baseUnits: z.string().regex(/^\d+$/),
  /** 归的是哪个合约 —— 小数位按它取,不按链取(2026-09-01 多代币)。 */
  tokenContract: z.string().min(4),
  txHash: z.string().min(4),
  /** 归集批次号(2026-09-03,可选 —— 第三方签名器不带也能报):后台按它汇总成批次记录。 */
  runId: z.string().max(64).optional(),
});

/** POST + x-payout-secret → 记一次归集。重复回报只留一行。 */
export async function POST(req: Request) {
  try {
    const body = ReportSchema.parse(await req.json());
    if (await throttled(req, body.tenant)) return jsonError('请求过于频繁', 429);
    const tenant = await authTenant(body.tenant, req.headers.get('x-payout-secret'));
    if (!tenant) return jsonError('认证失败', 401);

    const cfg = networkConfig(body.network as DepositNetwork);
    if (!cfg) return jsonError('未知网络', 400);
    const baseUnits = BigInt(body.baseUnits);
    // 按**回报里指名的那个合约**取小数位,不是按链取 —— 一条链多个币,
    // DAI 18 位、USDT 6 位,取错会把金额记错一万亿倍。
    const tk = cfg.tokens.find((t) => t.contract.toLowerCase() === body.tokenContract.toLowerCase());
    if (!tk) return jsonError('这条链上没有这个代币', 400);
    const usdCents = usdCentsFromBaseUnits(baseUnits, tk.decimals);

    // **归属校验**(PRD 2026-09-02 R5/R6):to 必须是本租户国库、from 必须是真收到过
    // 钱的充值地址 —— 把「持密钥者向监控面灌任意数字」收窄成「只能谎报金额/txHash」,
    // 那一半由每日链上验真轮兜(sweepVerify.ts)。
    const violation = await sweepReportViolation(tenant, {
      network: body.network as DepositNetwork, fromAddress: body.fromAddress, toAddress: body.toAddress,
    });
    if (violation) return jsonError(violation, 400);

    // **幂等用 createMany + skipDuplicates,不用 create + 捕获唯一冲突** ——
    // 事务内的唯一冲突会 ABORT 整个事务(ADR-21 约束 1)。这里虽不在事务里,
    // 但口径全仓一致,免得下一个人照抄到事务里去。
    const ins = await prisma.sweepRecord.createMany({
      data: [{
        tenantId: tenant.id,
        network: body.network as DepositNetwork,
        fromAddress: body.fromAddress,
        toAddress: body.toAddress,
        // 锚维度必须归一化(R5):大小写变体会绕锚开两行。status/source 走 schema 默认
        // (PENDING / 'signer'),验真轮再转正。
        // ⚠️ 归一化 ≠ 转小写:**Tron 的 base58 地址大小写敏感**,转小写就再也解不回
        // 地址,验真必然失败(2026-09-04 本地 Nile 实撞)。口径在 `anchorTokenContract`。
        tokenContract: anchorTokenContract(tk.contract, familyOf(body.network as DepositNetwork)),
        // txHash 同样归一化(验收 B1/B3 阻塞):hex 哈希不分大小写,不归一化的话
        // 同一笔用大小写变体可报成千上万行,且都能过验真、都计入累计。
        baseUnits, usdCents, txHash: body.txHash.trim().toLowerCase(),
        runId: body.runId ?? null,
      }],
      skipDuplicates: true,
    });
    return jsonOk({ recorded: ins.count === 1, duplicate: ins.count === 0 });
  } catch (e) {
    return handleError(e);
  }
}
