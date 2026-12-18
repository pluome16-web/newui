import { notFound } from 'next/navigation';
import { pageGuard } from '@/lib/adminSession';
import { tenantById } from '@/lib/tenant';
import { scoringConfigOf } from '@/lib/scoringConfig';
import { scoringOverview, l4Queue } from '@/lib/scoringView';
import { UserScoringClient } from './UserScoringClient';

// 高级权重打分项(PRD 2026-09-14-advanced-scoring)。与「画像维度配置」刻意两套并存:
// 画像回答「这个玩家长什么样」,本页回答「该给他什么服务」。
//
// **首屏服务端直出**(不是挂载后再拉)。这一页开页第一眼就是人群结构那条带子,
// 客户端取数会让运营先看到一屏骨架 —— 而这页的全部价值就在那一眼。
// `test/…` 的「新加的后台页要么直出首屏、要么进豁免表」正是钉这件事。
export default async function Page() {
  const op = await pageGuard('settings.manage', { tenantOnly: true });
  const tenant = op.tenantId ? await tenantById(op.tenantId) : null;
  if (!tenant) notFound();

  const { config, invalid } = scoringConfigOf(tenant);
  const [overview, queue] = await Promise.all([scoringOverview(tenant), l4Queue(tenant.id)]);

  // Date 一律转成字符串再过边界:首屏走 RSC props、刷新走 JSON 接口,
  // 两条路径的形状必须一样,否则「刷新之后时间显示变了」这种缺陷只在点过刷新才看得见。
  return (
    <UserScoringClient
      initial={{
        config,
        invalid,
        overview: {
          ...overview,
          computedAt: overview.computedAt ? overview.computedAt.toISOString() : null,
          refDist: overview.refDist
            ? { ...overview.refDist, builtAt: overview.refDist.builtAt.toISOString() }
            : null,
        },
        l4Queue: queue,
      }}
    />
  );
}
