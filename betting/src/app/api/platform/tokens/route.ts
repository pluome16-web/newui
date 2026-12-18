import { z } from 'zod';
import type { DepositNetwork } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { writeAudit } from '@/lib/audit';
import { ALL_NETWORKS, networkConfig } from '@/lib/networks';
import { refreshTokenRegistry } from '@/lib/tokenRegistry';
import { jsonOk, jsonError, handleError } from '@/lib/api';

// 平台代币目录(2026-09-02)。**平台级,不带 tenantId** —— 合约地址是**链的事实**,
// 不是租户的选择;让每个租户各填一份,等于把最危险的那个输入框复制 N 份。
// 租户那一侧只勾选「收哪几个」(资金托管页),勾选不影响扫链(见下)。

export async function GET() {
  try {
    await adminScope('tenants.manage');
    const networks = ALL_NETWORKS.map((n) => {
      const cfg = networkConfig(n);
      return {
        network: n, label: cfg.label, family: cfg.family, isTestnet: cfg.isTestnet,
        // **此刻生效的币** = 代码里的链登记表 + env 覆盖 + 库里的开关行,合并之后的结果。
        // 2026-09-02 起「登记代币」没有了,库行只承载两件事:能不能充值、这条链用哪个币
        // 出款 —— 合约与小数位一律来自代码,页面上是只读的事实,不是可编辑的输入。
        effective: cfg.tokens.map((t) => ({
          symbol: t.symbol, contract: t.contract, decimals: t.decimals, depositEnabled: t.depositEnabled,
        })),
        payoutToken: cfg.payoutToken?.symbol ?? null,
      };
    });
    return jsonOk({ networks });
  } catch (e) { return handleError(e); }
}

// 「登记代币」2026-09-02 删除(用户:「不需要把功能做那么复杂,就是一个启用和不启用」)。
// 那条路能自助加币不发版,代价是平台后台里多了一个**填合约地址的输入框** ——
// 而合约填错一位的后果是充值侧永远收不到、出款侧把别的资产发出去。既然不用它,
// 就不该留着。合约地址现在只有一个来源:代码里的链登记表(`networkSpec.ts`),
// 改它需要发版 —— **那本该需要**。
//
// 随之删掉的:链上核验 `tokenVerify.ts`(它只服务于登记这一步)、DELETE(删的是
// 登记出来的行,现在建不出来了)。要找回它们:`git log -- src/lib/tokenVerify.ts`。

const toggleSchema = z.object({
  network: z.string(),
  symbol: z.string().min(2).max(10),
  // 两个开关走同一条路:都是「不改合约、只改这个币怎么用」,都不需要链上核验。
  depositEnabled: z.boolean().optional(),
  /** 把这条链的提现代币换成它。**只接受 true** —— 每条链至多一个、也至少一个,
   *  「取消提现」不是这一页的事(那是租户在资金托管 · 提现里选开哪些链)。 */
  isPayout: z.literal(true).optional(),
}).refine((d) => d.depositEnabled !== undefined || d.isPayout !== undefined,
  { message: '没有指定要改什么' });

/**
 * 只开关「玩家能不能选它充值」。**不走链上核验** ——
 * 核验保护的是「放进来」,不是「关掉」:关掉不会让任何没核过的合约进入资金路径,
 * 反而是在收缩暴露面。而如果关停也要先过核验,第三方节点挂着时**就关不掉**,
 * 那正是最需要能关掉的时刻。
 *
 * ⚠️ 关掉**不等于不认它**:扫链照扫、到账照入账。充值地址是永久且公开的,
 * 停用之后老玩家照样会转过来 —— 停止扫链等于让那些钱静默消失(F1 那个形态)。
 */

export async function PATCH(req: Request) {
  try {
    const { operator } = await adminScope('tenants.manage');
    const parsed = toggleSchema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const d = parsed.data;
    const network = d.network as DepositNetwork;
    if (!ALL_NETWORKS.includes(network)) return jsonError('不支持的网络');

    const cfg = networkConfig(network);
    const token = cfg.tokens.find((t) => t.symbol === d.symbol);
    if (!token) return jsonError('这条链上没有这个币');

    // ── 换提现代币 ───────────────────────────────────────────────
    if (d.isPayout) {
      // **每条链至多一个** —— 真正保证它的是库上那条部分唯一索引
      //(`ChainToken_one_payout_per_network`,见 schema 里的建立语句)。
      // 这两条语句**必须在一个事务里**:先清后设,中间断开会留下「这条链一个出款币都没有」
      // 的中间态,而那一刻进来的提现会被拒(建单入口要求必须有币)。
      await prisma.$transaction(async (tx) => {
        await tx.chainToken.updateMany({ where: { network, isPayout: true }, data: { isPayout: false } });
        // 出厂默认的币没有库行,要就地建一行。它是 `verifiedAt: null` 的:
        // 换提现代币**不改合约**,合约还是出厂那个 —— 这一行只表达「选它」。
        await tx.chainToken.upsert({
          where: { network_symbol: { network, symbol: d.symbol } },
          create: {
            network, symbol: d.symbol, contract: token.contract, decimals: token.decimals,
            sortOrder: 100, isPayout: true, depositEnabled: token.depositEnabled,
          },
          update: { isPayout: true },
        });
      });
      await refreshTokenRegistry();
      await writeAudit({
        tenantId: null, actorLabel: operator.email, action: 'platform.token.setPayout',
        targetType: 'ChainToken', targetId: `${network}:${d.symbol}`, metadata: { network, symbol: d.symbol },
      });
      return jsonOk({ isPayout: true });
    }

    // **不许停用出款代币** —— 停了这条链就没币可发,而提现路径只认它。
    // 先把「提现用它」指给别的币,再来停这个。
    if (d.depositEnabled === false && cfg.payoutToken?.symbol === d.symbol) {
      return jsonError(`${d.symbol} 是 ${cfg.label} 的提现代币,停用它这条链就发不出款了 —— 先把「提现用它」指给别的币`);
    }

    // **开回来时,把「纯粹为了关」的那行删掉**(2026-09-02 用户实拍)。
    // 留着它的后果是目录里躺着一条只写着「启用」的**僵尸行**,什么也不表达。
    //
    // ⚠️ 两个条件缺一不可:
    //  · `verifiedAt === null` —— 有核验时间的是**历史遗留的合约覆盖行**
    //    (2026-09-02 删掉「登记代币」之后再也建不出来了,但老环境里可能有);
    //    删掉它会让那条链的合约悄悄变回出厂值,而运维只是点了个「开」。
    //  · `!existing.isPayout` —— 这一行还兼着「这条链用这个币出款」。
    //    漏了这一条的形态是:某个币先被指成出款代币、又被停过充值,运维把充值开回来,
    //    **出款代币静默退回出厂默认** —— 页面上只显示"已恢复充值"。
    const existing = await prisma.chainToken.findUnique({
      where: { network_symbol: { network, symbol: d.symbol } },
    });
    if (d.depositEnabled && existing && existing.verifiedAt === null && !existing.isPayout) {
      await prisma.chainToken.delete({ where: { id: existing.id } });
      await refreshTokenRegistry();
      await writeAudit({
        tenantId: null, actorLabel: operator.email, action: 'platform.token.enable',
        targetType: 'ChainToken', targetId: `${network}:${d.symbol}`,
        metadata: { network, symbol: d.symbol, note: '删除停用行,回到出厂默认' },
      });
      return jsonOk({ depositEnabled: true });
    }

    // 出厂默认的币没有库行,停用时**就地建一行**(用当前生效的合约与小数位)。
    // 这一行是 `verifiedAt: null` 的 —— 它只用来关,不会让任何东西进资金路径。
    await prisma.chainToken.upsert({
      where: { network_symbol: { network, symbol: d.symbol } },
      create: {
        network, symbol: d.symbol, contract: token.contract, decimals: token.decimals,
        sortOrder: 100, isPayout: false, depositEnabled: d.depositEnabled,
      },
      update: { depositEnabled: d.depositEnabled },
    });
    await refreshTokenRegistry();
    await writeAudit({
      tenantId: null, actorLabel: operator.email,
      action: d.depositEnabled ? 'platform.token.enable' : 'platform.token.disable',
      targetType: 'ChainToken', targetId: `${network}:${d.symbol}`,
      metadata: { network, symbol: d.symbol },
    });
    return jsonOk({ depositEnabled: d.depositEnabled });
  } catch (e) { return handleError(e); }
}
