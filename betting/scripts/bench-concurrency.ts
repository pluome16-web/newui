// 并发下注吞吐基线(betting_test 专用)。
//
// 为什么要有它:`bench-play.ts` 测的是**串行**延迟,它自己在末尾写着
// 「串行单线程,不含并发行锁/advisory 竞争」。而改动纪律表第一行「并发 = 1」正是
// 本项目登记在案的最大盲区 —— 生产级验收标准(日活 10 万)下它当天到期。
//
// 假设(要证伪的那条):`postJournal` 给每条 posting 做
// `account.update({balance:{increment}})`,而**下注/派彩的对家是同一行 HOUSE 账户**
// (engine.ts:107-124,一租户一币种一行)。Postgres 的行锁持有到事务提交,
// 所以同租户的并发下注会在这一行上排队 —— 加机器绕不过去。
//
// 实验设计(带对照组,否则测出来的只是"这台机器有多快"):
//   A 同租户:N 路并发,全部玩家在同一租户 → 抢同一行 HOUSE
//   B 跨租户:N 路并发,平摊到 N 个租户   → 各自一行 HOUSE,USER 行两组同样都是各自独立
// 两组代码路径完全相同,唯一差别是对家行是否共享。A 不随并发提升而 B 提升 = 假设成立。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/bench-concurrency.ts [每档下注数]
//
// 边界(照实说,别让读的人以为这是生产容量):测的是**数据库这一层**,
// 直调 playGame,不含 HTTP/认证/序列化,也不含 post-commit 那 6 个 hook。
// 本机 Postgres 与生产(Neon 托管 + 跨网)的绝对值没有可比性 ——
// **有可比性的是两组的比值**,它是结构性质,不随机器变。

import { prisma } from '../src/lib/prisma';
import { getOrCreateAccount, postJournal } from '../src/lib/ledger';
import { playGame } from '../src/games/engine';
import type { Tenant } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const GAME = 'dice';
const CUR = 'USD';
const LEVELS = [1, 2, 4, 8, 16, 32];

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, i)];
}

async function mkTenant(tag: string): Promise<Tenant> {
  return prisma.tenant.create({ data: { slug: `benchcc-${tag}-${Date.now()}`, name: 'Bench CC', config: {} } });
}

async function mkUser(tenantId: string, tag: string, fundCents: bigint) {
  const u = await prisma.user.create({
    data: { tenantId, username: `benchcc-${tag}-${Date.now()}-${Math.floor(performance.now() * 1000) % 100000}`, passwordHash: 'x'.repeat(60) },
  });
  await prisma.$transaction(async (tx) => {
    const ua = await getOrCreateAccount(tx, { tenantId, type: 'USER', currency: CUR, userId: u.id });
    const ext = await getOrCreateAccount(tx, { tenantId, type: 'EXTERNAL', currency: CUR });
    await postJournal(tx, {
      repeatable: 'bench-concurrency 测试夹具:脚本要能反复重跑,给稳定键会在第二次跑时被唯一约束拒掉',
      tenantId, type: 'DEPOSIT', reference: `benchcc:${u.id}`,
      postings: [{ account: ext, amount: -fundCents }, { account: ua, amount: fundCents }],
    });
  });
  return u;
}

// 跑一档:conc 路并发,总共 total 注,返回吞吐与分位延迟。
async function runLevel(
  slots: Array<{ tenant: Tenant; userId: string }>,
  conc: number,
  total: number,
): Promise<{ tps: number; p50: number; p95: number; p99: number; max: number; errs: number }> {
  const lat: number[] = [];
  let errs = 0;
  let issued = 0;
  const t0 = performance.now();
  await Promise.all(
    Array.from({ length: conc }, async (_unused, w) => {
      // 每路用自己的玩家(USER 行不共享),取模覆盖 slots
      const slot = slots[w % slots.length];
      for (;;) {
        if (issued >= total) return;
        issued++;
        const s = performance.now();
        try {
          await playGame({
            gameCode: GAME, userId: slot.userId, tenantId: slot.tenant.id, currency: CUR,
            betAmount: 10n, params: { target: 50, direction: 'over' }, tenant: slot.tenant,
          });
          lat.push(performance.now() - s);
        } catch { errs++; }
      }
    }),
  );
  const wall = performance.now() - t0;
  const s = [...lat].sort((a, b) => a - b);
  return {
    tps: (lat.length / wall) * 1000,
    p50: pct(s, 50), p95: pct(s, 95), p99: pct(s, 99), max: s[s.length - 1] ?? 0, errs,
  };
}

async function cleanup(tenantIds: string[], userIds: string[]) {
  await prisma.seedState.deleteMany({ where: { userId: { in: userIds } } });
  for (const t of tenantIds) {
    await prisma.notification.deleteMany({ where: { tenantId: t } });
    await prisma.eventDispatch.deleteMany({ where: { tenantId: t } });
    await prisma.analyticsEvent.deleteMany({ where: { tenantId: t } });
    await prisma.gameRound.deleteMany({ where: { tenantId: t } });
    await prisma.posting.deleteMany({ where: { journalEntry: { tenantId: t } } });
    await prisma.journalEntry.deleteMany({ where: { tenantId: t } });
    await prisma.account.deleteMany({ where: { tenantId: t } });
    await prisma.user.deleteMany({ where: { tenantId: t } });
    await prisma.tenant.delete({ where: { id: t } });
  }
}

async function main() {
  const total = Math.max(20, Math.floor(Number(process.argv[2] ?? 200)) || 200);
  const maxConc = Math.max(...LEVELS);
  const fund = BigInt(total * LEVELS.length * 4) * 10n + 1_000_000n;

  const tenantIds: string[] = [];
  const userIds: string[] = [];
  try {
    // A 组:一个租户,maxConc 个玩家
    const tA = await mkTenant('same'); tenantIds.push(tA.id);
    const slotsA: Array<{ tenant: Tenant; userId: string }> = [];
    for (let i = 0; i < maxConc; i++) {
      const u = await mkUser(tA.id, `a${i}`, fund); userIds.push(u.id);
      slotsA.push({ tenant: tA, userId: u.id });
    }
    // B 组:maxConc 个租户,各一个玩家
    const slotsB: Array<{ tenant: Tenant; userId: string }> = [];
    for (let i = 0; i < maxConc; i++) {
      const t = await mkTenant(`sp${i}`); tenantIds.push(t.id);
      const u = await mkUser(t.id, `b${i}`, fund); userIds.push(u.id);
      slotsB.push({ tenant: t, userId: u.id });
    }

    await runLevel(slotsA, 4, 40); // 预热(JIT + 连接池),结果丢弃

    console.log(`\n并发下注吞吐 — 每档 ${total} 注,游戏=${GAME},库=betting_test`);
    console.log('A=同租户(共享 HOUSE 行) · B=跨租户(各自 HOUSE 行)\n');
    console.log('并发   A吞吐    B吞吐   B/A    A_p95   B_p95   A_p99   B_p99   (tps / ms)');
    const rows: Array<{ c: number; a: number; b: number }> = [];
    for (const c of LEVELS) {
      const a = await runLevel(slotsA, c, total);
      const b = await runLevel(slotsB, c, total);
      rows.push({ c, a: a.tps, b: b.tps });
      const f = (v: number, w = 7) => v.toFixed(1).padStart(w);
      console.log(
        `${String(c).padStart(3)}  ${f(a.tps)}  ${f(b.tps)}  ${(b.tps / a.tps).toFixed(2).padStart(5)}  ${f(a.p95)} ${f(b.p95)} ${f(a.p99)} ${f(b.p99)}`
        + (a.errs || b.errs ? `   err A=${a.errs} B=${b.errs}` : ''),
      );
    }
    const base = rows[0];
    const top = rows[rows.length - 1];
    console.log(`\n并发 ${base.c} → ${top.c} 的吞吐倍数:  同租户 ×${(top.a / base.a).toFixed(2)}   跨租户 ×${(top.b / base.b).toFixed(2)}`);
    console.log('判读:同租户倍数明显低于跨租户 = HOUSE 行是串行点(结构性,加机器无效)。');
    console.log('注:本机 Postgres,绝对值不代表生产容量;有意义的是两组比值。\n');
  } finally {
    await cleanup(tenantIds, userIds);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
