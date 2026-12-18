import { redirect, notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { tenantById } from '@/lib/tenant';
import { isGameAvailable } from '@/lib/games';
import { gameVipTag } from '@/lib/vipView';
import { gameWagerTag } from '@/lib/wagerPlayerView';
import { GAME_META, getGameDef } from '@/games/registry';
import { prisma } from '@/lib/prisma';
import { AnalyticsEvents } from '@/lib/analyticsEvents';
import { GamePlay } from './GamePlay';

export default async function GamePage({ params }: { params: { game: string } }) {
  const user = await getCurrentUser();
  if (!user) redirect('/login');

  const meta = GAME_META.find((g) => g.code === params.game);
  if (!meta) notFound();

  // The player's own tenant is authoritative; the game must be published+allowed
  // for that tenant, else it is not accessible.
  const tenant = await tenantById(user.tenantId);
  if (!tenant) notFound();
  if (!(await isGameAvailable(tenant.id, meta.code))) notFound();

  // 把玩家传下去:返水标签按**他自己**那一档取(矩阵取他等级、阶梯取他今日在该场馆的当前档),
  // 而不是给一个所有等级的区间让他自己猜(PRD §3.6,战役 T07)。
  const vipTag = await gameVipTag(tenant, meta.code, 'inhouse', user);

  // 打码标签(PRD §3.6,战役 T10):**只在玩家有进行中奖金时**才有值 —— 没有奖金要打时
  // 这个数对他没有信息量,而游戏头的标签位很挤。取哪一笔奖金、算几成,判定都在
  // `wagerPlayerView.gameWagerTag`(与 `recordWagering` 读同一个取价函数 `resolveWagerBpsV2`)。
  // ⚠️ **三方启动页 `games/launch/[code]` 有同样的一处** —— 两个落点各钉一条守卫,
  // 合并成「至少有一处」的话删掉其中一个照样绿(纪律 ②⁷,本仓库实撞过)。
  const wagerTag = await gameWagerTag(tenant, meta.code, 'inhouse', user);

  // 行为埋点(地基批 3)。**服务端埋,不靠前端上报** —— 前端上报会被拦截/失败/重复,
  // 而「打开了哪个游戏」是画像的主干特征之一。telemetry 档,.catch 吞:埋点挂了也要能玩。
  AnalyticsEvents.gameLaunched(prisma, { tenantId: tenant.id, userId: user.id, game: meta.code, kind: 'inhouse' }).catch(() => {});

  return (
    <GamePlay
      gameCode={meta.code}
      gameName={meta.name}
      emoji={meta.emoji}
      houseEdgeBps={getGameDef(meta.code)?.edgeBps ?? 100}
      vipTag={vipTag}
      wagerTag={wagerTag}
    />
  );
}
