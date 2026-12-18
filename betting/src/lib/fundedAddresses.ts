import 'server-only';
import type { DepositNetwork } from '@prisma/client';
import { prisma } from './prisma';
import { isNetworkAllowed } from './networks';

/**
 * 「真收到过钱的充值地址 × 网络」—— 归集清单与偿付能力共用的**唯一**取数点
 * (2026-09-02 归集盘点 #1/#6,用户拍板收共用件)。
 *
 * ── 为什么必须收成一处 ───────────────────────────────────────────────────
 * 此前这个谓词在归集清单接口与偿付能力里**各写了一遍**,连缺陷都各带一份:
 * 两边都是 `distinct: ['address']` —— 而同一个 EVM 地址服务于该族**所有**链
 * (`DepositAddress` 的唯一键是 (tenantId, userId, family)),地址在两条链都
 * 收过钱时只留下先撞到的那一行,**另一条链上的钱永远不进归集清单、零报错**。
 * 修在共用件里,第三处写不出来,两边也不会再各改各的漂移开。
 *
 * ── distinct 必须是 (address, network) 两维 ──────────────────────────────
 * 去重键少一维,多出来那一维上两个不同的事实就被折成一个(盘点新类 K)。
 *
 * ── 网络口径:曾经收过钱的网络都算,不看租户开关(2026-09-02 用户翻案拍板)──
 * 原来两边都按 `liveNetworks`(enabled + verified)过滤 —— 租户关掉一条链,
 * 该链上已收的钱就同时从归集清单与偿付能力**消失**:钱还在链上,监控面上蒸发了。
 * 关链在产品语义里是「暂停收钱」,不是「弃管存量」。所以这里只滤
 * `isNetworkAllowed`(testnet 价值隔离,生产上 testnet 的数字不许混进资产),
 * 展示层自己标「已停用」。
 *
 * 判据是「有一张 CREDITED 的充值订单用过这个地址」,不是「这个地址存在」——
 * 两者差一个数量级(实际充值者 vs 注册用户),这正是偿付能力 F4 能把充值地址
 * 纳入资产而不打爆节点配额的原因。从没入过账的地址本来也不会有余额。
 */
export interface FundedTarget {
  address: string;
  network: DepositNetwork;
}

export async function fundedDepositTargets(tenantId: string): Promise<FundedTarget[]> {
  const rows = await prisma.depositOrder.findMany({
    where: { tenantId, status: 'CREDITED', address: { not: null }, network: { not: null } },
    select: { address: true, network: true },
    distinct: ['address', 'network'],
  });
  const out: FundedTarget[] = [];
  for (const r of rows) {
    if (!r.address || !r.network) continue;
    if (!isNetworkAllowed(r.network)) continue;
    out.push({ address: r.address, network: r.network });
  }
  return out;
}
