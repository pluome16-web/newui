// 营销小游戏:玩家端接口共用的「局 → 响应」形状与配置展示。纯函数,无 IO。
// 种子原文只在该种子已轮换后才给(与自研游戏 `state` 接口同口径):`currentSeedHash` 是玩家**当前**
// 承诺哈希,局上的哈希与它不同 = 这颗种子已经轮换过 = 可以公开。

import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { wheelPaytable, WHEEL_PAYTABLE_VERSION, WHEEL_TIER_IDS, WHEEL_TIMES, wheelRtpBps } from '@/games/minigames/luckywheel';
import { chohanPaytable, CHOHAN_PAYTABLE_VERSION, chohanRtpBps } from '@/games/minigames/chohan';
import { LUCKYWHEEL_CODE } from '@/games/minigames/luckywheel';

export interface MinigameRoundRow {
  id: string;
  game: string;
  currency: string;
  betAmount: bigint;
  payoutAmount: bigint;
  serverSeed: string;
  serverSeedHash: string;
  clientSeed: string;
  nonce: number;
  params: unknown;
  result: unknown;
  createdAt: Date;
}

export function roundView(r: MinigameRoundRow, currentSeedHash: string, roundNo: string | null) {
  const rotated = r.serverSeedHash !== currentSeedHash;
  return {
    id: r.id,
    roundNo,
    nonce: r.nonce,
    betAmount: fromMinorUnits(r.betAmount, r.currency),
    payoutAmount: fromMinorUnits(r.payoutAmount, r.currency),
    params: r.params,
    result: r.result,
    clientSeed: r.clientSeed,
    serverSeedHash: r.serverSeedHash,
    serverSeed: rotated ? r.serverSeed : null,
    createdAt: r.createdAt,
  };
}

/** 玩家端展示用的奖金表(金额为「元」字符串,由服务端给,前端不另抄一份)。 */
export function minigameConfigView(code: string) {
  if (code === LUCKYWHEEL_CODE) {
    const pt = wheelPaytable(WHEEL_PAYTABLE_VERSION);
    return {
      paytableVersion: pt.version,
      weights: pt.weights,
      times: WHEEL_TIMES,
      tiers: WHEEL_TIER_IDS.map((id) => {
        const t = pt.tiers[id];
        return {
          id, name: t.name,
          cost: fromMinorUnits(t.costCents, ACCOUNT_CURRENCY),
          prizes: t.prizesCents.map((x) => fromMinorUnits(x, ACCOUNT_CURRENCY)),
          rtpBps: wheelRtpBps(id, pt.version),
        };
      }),
    };
  }
  const pt = chohanPaytable(CHOHAN_PAYTABLE_VERSION);
  return {
    paytableVersion: pt.version,
    odds: (Number(pt.oddsPct) / 100).toFixed(2),
    stakes: pt.stakesCents.map((x) => fromMinorUnits(x, ACCOUNT_CURRENCY)),
    rtpBps: chohanRtpBps(pt.version),
  };
}
