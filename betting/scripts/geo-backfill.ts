/**
 * 存量玩家的归属地回填。**幂等、可反复跑**(只填空值)。
 *
 *   npm run geoip:backfill            # 全部租户
 *   npm run geoip:backfill -- test1   # 指定租户 slug
 *
 * 口径:注册时会建一次会话,所以每个用户**最早那行 `Session` 的 `ip` ≈ 注册 IP**;
 * 最新那行用于 `lastCountry`。
 *
 * **两条已知偏差,输出里会分别计数,别当成"回填完了就准"**:
 * ① `Session` 有 30 天 TTL,更早的用户可能一行会话都没有;
 * ② 存量会话的 IP 是**旧口径**(XFF 最左项,客户端可伪造)——2026-08-01 之后新写入的才是可信口径。
 * 所以回填结果对老用户是"尽力而为",真正准确的是此后新注册的玩家。
 */
import { prisma } from '../src/lib/prisma';
import { lookupCountry } from '../src/lib/geoip';
import { isNonPublicIp } from '../src/lib/geoIpKey';

async function main() {
  const slug = process.argv[2];
  const tenant = slug ? await prisma.tenant.findUnique({ where: { slug } }) : null;
  if (slug && !tenant) throw new Error(`租户不存在:${slug}`);

  const total = await prisma.geoIpRange.count();
  if (total === 0) throw new Error('地理数据集为空 —— 先跑 npm run geoip:import,否则回填只会全部落空');

  const users = await prisma.user.findMany({
    where: { ...(tenant ? { tenantId: tenant.id } : {}), OR: [{ country: null }, { lastCountry: null }] },
    select: { id: true, country: true, lastCountry: true },
  });
  console.log(`[geo-backfill] 待处理 ${users.length} 人(数据集 ${total} 行)`);

  const stat = { signup: 0, last: 0, noSession: 0, privateOnly: 0, unresolved: 0 };

  for (const u of users) {
    const sessions = await prisma.session.findMany({
      where: { userId: u.id, ip: { not: null } },
      select: { ip: true, createdAt: true }, orderBy: { createdAt: 'asc' },
    });
    if (sessions.length === 0) { stat.noSession += 1; continue; }
    if (sessions.every((s) => isNonPublicIp(s.ip!))) { stat.privateOnly += 1; continue; }

    const patch: { country?: string; lastCountry?: string; lastCountryAt?: Date } = {};
    if (!u.country) {
      const c = await lookupCountry(sessions[0].ip);
      if (c) { patch.country = c; stat.signup += 1; }
    }
    if (!u.lastCountry) {
      const last = sessions[sessions.length - 1];
      const c = await lookupCountry(last.ip);
      if (c) { patch.lastCountry = c; patch.lastCountryAt = last.createdAt; stat.last += 1; }
    }
    if (Object.keys(patch).length === 0) { stat.unresolved += 1; continue; }
    await prisma.user.update({ where: { id: u.id }, data: patch });
  }

  console.log('[geo-backfill] 结果:');
  console.log(`  填上注册地      ${stat.signup}`);
  console.log(`  填上最近登录地  ${stat.last}`);
  console.log(`  无会话记录      ${stat.noSession}(30 天 TTL 之前注册的,补不了)`);
  console.log(`  仅有私网 IP     ${stat.privateOnly}(本机/内网访问,没有地理归属 —— 不是缺陷)`);
  console.log(`  有公网 IP 但查不到 ${stat.unresolved}`);
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error('[geo-backfill] 失败:', e instanceof Error ? e.message : e);
  await prisma.$disconnect();
  process.exit(1);
});
