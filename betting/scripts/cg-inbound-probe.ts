// 联调排障:扮演游戏方,按协议签名调**我方生产回调地址**,证明我方这条路能走通。
// 与 e2e-cryptogame.ts 的区别:那个跑 betting_test 的自建实例,这个打真实生产地址,
// 用来把「对方连不上」的排查范围从我方彻底摘干净。
// 用法:npx tsx scripts/cg-inbound-probe.ts [baseUrl]
//   baseUrl 缺省 http://localhost:3000(回环恒放行,不受 IP 白名单影响)
import { PrismaClient } from '@prisma/client';
import { cgOutboundHeaders, cgConfigured, CRYPTOGAME_PROVIDER } from '../src/integrations/cryptogame/signing';
import { cgCurrency } from '../src/integrations/cryptogame/wallet';
import { mintLaunchToken } from '../src/lib/providerGames';
import { ensureProviderIntegration } from '../src/lib/providerIntegration';
import { NOT_CONFIGURED_HINT } from './cgProbeCommon';

const prisma = new PrismaClient();

async function call(base: string, path: string, payload: Record<string, unknown>) {
  const rawBody = JSON.stringify(payload);
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    headers: cgOutboundHeaders(path, rawBody), // 同一把共享密钥,出站签名可用于自调
    body: rawBody,
    signal: AbortSignal.timeout(15_000),
  });
  return { status: res.status, body: await res.text() };
}

async function main() {
  // cgOutboundHeaders 的密钥是同步取的:快照先就位,否则进程刚起时签出来的是空密钥(D-07)
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER);
  if (!cgConfigured()) throw new Error(NOT_CONFIGURED_HINT);
  const base = process.argv[2] || 'http://localhost:3000';
  const WALLET = '/api/integrations/cryptogame/wallet';

  const tenant = await prisma.tenant.findUnique({ where: { slug: 'test1' } });
  const user = await prisma.user.findUnique({
    where: { tenantId_username: { tenantId: tenant!.id, username: 'admin1' } },
  });
  const token = await mintLaunchToken({
    provider: 'cryptogame', tenantId: tenant!.id, userId: user!.id,
    gameCode: 'cg:cryptobaccarat', currency: cgCurrency(), // 结算币种也在后台那一行里,不再读 env
  });

  console.log(`目标 = ${base}${WALLET}`);
  console.log(`我方正确的回调基址应为:${base}${WALLET}(四个动作追加 /authenticate|/bet|/win|/rollback)\n`);

  // ① authenticate —— 对方 launch 时会打的那一条
  const a = await call(base, `${WALLET}/authenticate`, { token });
  console.log(`① authenticate → HTTP ${a.status} ${a.body}`);

  // ② 常见配错形态:基址少了尾段(证明这样会 404,且我方路由日志看不到)
  const bad = await call(base, '/api/integrations/cryptogame/authenticate', { token });
  console.log(`② 错误路径(少了 /wallet)→ HTTP ${bad.status} ${bad.body.slice(0, 80)}`);
}

main().finally(() => prisma.$disconnect());
