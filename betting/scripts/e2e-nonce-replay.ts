// 三方回调 nonce 防重放(数据库版)E2E —— betting_test 专用。批六第二段 §3.1。
//
// ── 为什么要真并发、还要真开两个连接 ──────────────────────────────────────
// 这个改造的**存在理由**就是多实例:进程内 Map 在两台机器上各数各的,同一 nonce
// 各被接受一次。所以验收不能只在一个连接里串行测 —— 要用**两个独立的 PrismaClient**
// (各自的连接池,等价于两个实例)同时插同一个 nonce,断言恰好一个成功。
// 串行用例只能证明"第二次会拒",证明不了"两路同时到时不会双放"。
//
// ③ʹ 那段要真实的 cryptogame 凭据:**写 `ProviderIntegration` 那一行**(2026-09-04 task-10),
// 不再设签名密钥 / 运营商账号那两个环境变量(配置层不读 env 了,PO 决定 #13 不加回退)。
// 进门拍快照,`finally` 原样放回。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-nonce-replay.ts

import { PrismaClient, Prisma } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import { CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const CG_OP_ID = 'op_e2e';
const CG_SECRET = 'e2e-nonce-secret';

let failedCount = 0;
function check(label: string, cond: boolean, extra = '') {
  if (!cond) { failedCount++; console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

/** 与 signing.ts 的 nonceSeen 同一判定形状(插入撞主键即重放)。 */
async function claim(client: PrismaClient | typeof prisma, nonce: string): Promise<boolean> {
  try {
    await client.providerNonce.create({ data: { provider: 'e2e-nonce', nonce } });
    return true; // 第一次见,放行
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return false; // 重放
    throw e;
  }
}

async function main() {
  const other = new PrismaClient({ datasources: { db: { url: process.env.DATABASE_URL! } } }); // “第二台机器”
  const tag = Date.now();
  const integrationBefore = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);

  try {
    // ── ① 串行重放:第二次必拒 ───────────────────────────────────────────
    const n1 = `sn-${tag}`;
    check('①首次通过', await claim(prisma, n1) === true);
    check('①串行重放被拒', await claim(prisma, n1) === false);

    // ── ② 真并发:同 nonce 两路同时到,恰好一个过 ─────────────────────────
    let bad = 0;
    for (let i = 0; i < 20; i++) {
      const n = `cc-${tag}-${i}`;
      const [a, b] = await Promise.all([claim(prisma, n), claim(prisma, n)]);
      if ((a ? 1 : 0) + (b ? 1 : 0) !== 1) { bad++; console.error(`  轮${i}: a=${a} b=${b}`); }
    }
    check('②同连接池并发 ×20:每轮恰好一个通过', bad === 0, bad ? `${bad} 轮双放/双拒` : '');

    // ── ③ 双实例:两个独立 PrismaClient(各自连接池)同时插同一 nonce ──────
    let bad2 = 0;
    for (let i = 0; i < 20; i++) {
      const n = `mi-${tag}-${i}`;
      const [a, b] = await Promise.all([claim(prisma, n), claim(other, n)]);
      if ((a ? 1 : 0) + (b ? 1 : 0) !== 1) { bad2++; console.error(`  轮${i}: a=${a} b=${b}`); }
    }
    check('③双实例并发 ×20:每轮恰好一个通过(这正是内存版做不到的)', bad2 === 0, bad2 ? `${bad2} 轮双放` : '');

    // ── ③ʹ 真实路径:cgVerifyInbound 的重放拒绝(走 signing.ts,不是本文件的同形判定)──
    // 上面的用例验证的是**约束本身**;这一段验证**真实函数**接的是这个约束 ——
    // 判定写对而接错地方,故障形态一模一样(纪律 ②⁗)。
    {
      // 经唯一写入口写凭据;写入口同步刷新本进程快照,cgSign / cgVerifyInbound 的同步取值立刻可信。
      await configureIntegration(CRYPTOGAME_PROVIDER, {
        values: { operatorId: CG_OP_ID, secretKey: CG_SECRET, apiBase: 'http://127.0.0.1:9/e2e-placeholder-never-called', currency: 'USD' },
        enabled: true,
      }, 'e2e-nonce-replay');
      const { cgVerifyInbound, cgSign } = await import('../src/integrations/cryptogame/signing');
      const mkReq = (nonce: string) => {
        const ts = String(Date.now());
        const body = '{"x":1}';
        const sign = cgSign('POST', '/api/integrations/cryptogame/wallet/bet', body, ts, nonce);
        return { req: new Request('http://x/api/integrations/cryptogame/wallet/bet', {
          method: 'POST',
          headers: { 'x-operator-id': CG_OP_ID, 'x-timestamp': ts, 'x-nonce': nonce, 'x-sign': sign },
        }), body };
      };
      const nReal = `real-${tag}`;
      const { req: r1, body: b1 } = mkReq(nReal);
      const v1 = await cgVerifyInbound(r1, b1);
      check("③ʹ真实校验函数:首次通过", v1.ok === true, JSON.stringify(v1));
      const { req: r2, body: b2 } = mkReq(nReal);
      const v2 = await cgVerifyInbound(r2, b2);
      check("③ʹ真实校验函数:同 nonce 重放被拒(nonce_replayed)", v2.ok === false && (v2 as { message?: string }).message === 'nonce_replayed', JSON.stringify(v2));
      await prisma.providerNonce.deleteMany({ where: { provider: 'cryptogame', nonce: nReal } });
    }

    // ── ④ provider 隔离:不同 provider 的同名 nonce 互不影响 ──────────────
    const n4 = `iso-${tag}`;
    await prisma.providerNonce.create({ data: { provider: 'e2e-other-provider', nonce: n4 } });
    check('④不同 provider 的同名 nonce 不算重放', await claim(prisma, n4) === true);

    // ── ⑤ 清理不影响判定:删掉 1 小时前的行后,新 nonce 照常工作 ───────────
    // (判定正确性靠时间戳偏差闸,不靠这张表的完整性 —— 这里验证清理语句本身)
    // ⚠️ **不要用裸 SQL 的 `now() - interval`**(2026-08-31 被新装的 CI E2E 闸逮到):
    // `seenAt` 是无时区列,`now()` 写进去的是**数据库会话的本地钟面**,而下面的
    // `deleteMany({ seenAt: { lt: cutoff } })` 比的是 Prisma 按 UTC 序列化的值 ——
    // 会话时区非 UTC 时(本项目服务状况页常驻提醒的正是这一条),两边差出整整 8 小时,
    // 于是"删过期行"删了 0 行。改用 Prisma 写时间戳,它的时区序列化才是对的
    // (与 profileRefresh 里那条注释同一个坑)。
    await prisma.providerNonce.updateMany({
      where: { provider: 'e2e-nonce' },
      data: { seenAt: new Date(Date.now() - 2 * 3_600_000) },
    });
    const cutoff = new Date(Date.now() - 3_600_000);
    const del = await prisma.providerNonce.deleteMany({ where: { seenAt: { lt: cutoff }, provider: 'e2e-nonce' } });
    check('⑤过期行被清理', del.count > 0, `删了 ${del.count} 行`);
    check('⑤清理后新 nonce 照常', await claim(prisma, `post-${tag}`) === true);
  } finally {
    await prisma.providerNonce.deleteMany({ where: { provider: { in: ['e2e-nonce', 'e2e-other-provider'] } } });
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, integrationBefore);
    await other.$disconnect();
  }
  console.log(failedCount ? `\nnonce 防重放 E2E:${failedCount} 条失败\n` : '\nnonce 防重放 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
