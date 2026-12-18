// 联调探针:走真实 launch 链路(铸 token → 调对方 /provider/game/launch)拿 gameUrl。
// 只做我方发起的那一半;对方的回调(authenticate/bet/win)由玩家真正打开 gameUrl 后触发。
// 用法:npx tsx scripts/cg-launch-probe.ts [gameCode] [username]
import { PrismaClient } from '@prisma/client';
import { launchProviderGame } from '../src/integrations/launch';
import { cgApiBase, cgOperatorId, cgConfigured, CRYPTOGAME_PROVIDER } from '../src/integrations/cryptogame/signing';
import { cgCurrency } from '../src/integrations/cryptogame/wallet';
import { ensureProviderIntegration } from '../src/lib/providerIntegration';
import { NOT_CONFIGURED_HINT } from './cgProbeCommon';

const prisma = new PrismaClient();

async function main() {
  const gameCode = process.argv[2] || 'cg:cryptobaccarat';
  const username = process.argv[3] || 'admin1';
  const slug = 'test1';

  const tenant = await prisma.tenant.findUnique({ where: { slug } });
  if (!tenant) throw new Error(`租户 ${slug} 不存在`);
  const user = await prisma.user.findUnique({
    where: { tenantId_username: { tenantId: tenant.id, username } },
  });
  if (!user) throw new Error(`玩家 ${username} 不存在`);

  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 下面打印与币种都是同步取值,快照先就位(D-07)
  if (!cgConfigured()) throw new Error(NOT_CONFIGURED_HINT);
  console.log(`租户=${slug} 玩家=${username} 游戏=${gameCode}`);
  console.log(`对方 API=${cgApiBase()} operator=${cgOperatorId()}(来自平台后台「游戏供应商」,不是 .env)`);

  const t0 = Date.now();
  try {
    const url = await launchProviderGame({
      tenantId: tenant.id,
      userId: user.id,
      gameCode,
      currency: cgCurrency(), // 结算币种在后台那一行里,不再读 env
      language: 'zh',
      platform: 'web',
    });
    console.log(`\n✅ launch 成功(${Date.now() - t0}ms)`);
    console.log(`gameUrl = ${url}`);
  } catch (e) {
    console.log(`\n❌ launch 失败(${Date.now() - t0}ms):${e instanceof Error ? e.message : String(e)}`);
    if (e instanceof Error && e.stack) console.log(e.stack.split('\n').slice(1, 4).join('\n'));
    process.exitCode = 1;
  }
}

main().finally(() => prisma.$disconnect());
