// 联调支持:为游戏方脚本批量铸发 launch token(他们的 launch 需要我方 token 作输入)。
// token 绑定 (租户, 玩家, 游戏码),TTL 1 小时,期内可反复使用(验证不作废)。
// 用法:npx tsx scripts/cg-mint-tokens.ts [玩家名] [游戏码,逗号分隔]
import { PrismaClient } from '@prisma/client';
import { mintLaunchToken } from '../src/lib/providerGames';
import { CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { cgCurrency } from '../src/integrations/cryptogame/wallet';
import { ensureProviderIntegration } from '../src/lib/providerIntegration';

const prisma = new PrismaClient();

async function main() {
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 币种是同步取的:快照先就位(D-07);铸 token 本身不需要凭据,所以这里不拦「未配置」
  const username = process.argv[2] || 'admin1';
  const games = (process.argv[3] || 'cg:sanguo,cg:dualchainclash,cg:dragontiger,cg:cryptobaccarat').split(',');
  const slug = 'test1';

  const tenant = await prisma.tenant.findUnique({ where: { slug } });
  const user = await prisma.user.findUnique({
    where: { tenantId_username: { tenantId: tenant!.id, username } },
  });
  const acct = await prisma.account.findFirst({ where: { userId: user!.id, type: 'USER' } });

  const mintedAt = new Date();
  console.log(`玩家 ${username}(playerId=${user!.id}) 余额 ${(Number(acct?.balance ?? 0) / 100).toFixed(2)} USD`);
  console.log(`铸发时间 ${mintedAt.toISOString()} · 有效期 1 小时(至 ${new Date(mintedAt.getTime() + 3600_000).toISOString()})`);
  console.log(`期内可反复使用;过期后我方 authenticate 返回 1010,请索取新 token。\n`);
  console.log('| 游戏码 | token |');
  console.log('|---|---|');
  for (const gameCode of games) {
    const token = await mintLaunchToken({
      provider: CRYPTOGAME_PROVIDER,
      tenantId: tenant!.id,
      userId: user!.id,
      gameCode,
      currency: cgCurrency(), // 结算币种在后台那一行里,不再读 env
    });
    console.log(`| ${gameCode.replace(/^cg:/, '')} | ${token} |`);
  }
}

main().finally(() => prisma.$disconnect());
