// 供应商接入行**占用标记**的行为 E2E(战役 task-18,教训 L-17 的机器判据)。
//
// ── 它守的是什么 ────────────────────────────────────────────────────────────
// `ProviderIntegration` 全库一行、没有 `tenantId`,所以「整个租户自建、跑完删掉」那条
// 夹具纪律在它上面结构性地不成立;快照/复原也只保证「我跑完放回去」,不保证
// 「我跑的时候没有别人也在改」。2026-09-05 T02/T03 就是这么撞的:T03 那款 EliteHubz
// 游戏**真的启动成功了**,顺着 T02 的 mock 走通 —— 假绿只差一步。
//
// 现在夹具在拍快照前先取一把占用(见 `providerIntegrationFixture.ts`)。本脚本把那把锁的
// 四条行为钉成会红的东西:**冲突要失败 · 正常要释放 · 异常出口也要释放 · 陈旧的能接管**。
// 前三条里最容易写错的是第三条 —— 释放挂在「跑绿」上的话,一次失败就把锁永久留下,
// 而下一轮的红出现在**别人**身上。
//
// ── 为什么用一个假供应商名 ──────────────────────────────────────────────────
// 本脚本全程只碰 `e2e-claim-probe` 这个不存在的供应商,**一次都不碰三家真行** ——
// 一条专门验「别互相踩」的脚本自己去踩真行,是把它要防的事又做了一遍。
//
// 运行(单独):npx tsx scripts/e2e-provider-fixture-claim.ts
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import {
  snapshotIntegrationRow, restoreIntegrationRow, claimKeyOf, STALE_CLAIM_MS,
} from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const PROBE = 'e2e-claim-probe';
const KEY = claimKeyOf(PROBE);

let passed = 0;
let failedCount = 0;
function check(name: string, ok: boolean, detail = ''): void {
  if (ok) { passed++; console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`); } else {
    failedCount++; console.error(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function claimRow() { return prisma.systemState.findUnique({ where: { key: KEY } }); }

/** 手工伪造一个占用者(别的脚本 / 别的进程),`ageMs` 是它已经占了多久。 */
async function fakeHolder(script: string, pid: number, ageMs: number): Promise<void> {
  const value = JSON.stringify({
    script, pid, host: 'ghost-host', at: new Date(Date.now() - ageMs).toISOString(),
  });
  await prisma.systemState.upsert({ where: { key: KEY }, update: { value }, create: { key: KEY, value } });
}

async function wipe(): Promise<void> {
  await prisma.systemState.deleteMany({ where: { key: KEY } });
  await prisma.providerIntegration.deleteMany({ where: { provider: PROBE } });
}

async function main(): Promise<void> {
  await wipe();

  try {
    // ① 冲突:同进程连取两次(不释放)→ 第二次必须抛,且说清是谁、占了多久。
    await snapshotIntegrationRow(PROBE);
    let err: Error | null = null;
    try { await snapshotIntegrationRow(PROBE); } catch (e) { err = e as Error; }
    check('①同进程连取两次:第二次抛错', err !== null);
    check('①错误消息说得出占用者脚本名与已占用时长',
      !!err && /e2e-provider-fixture-claim\.ts/.test(err.message) && /已 \d+ 秒/.test(err.message),
      err ? err.message.split('\n')[0] : '(没抛)');
    check('①错误消息给得出「进程已死怎么手工清」',
      !!err && err.message.includes('ps -p') && err.message.includes('delete from'));
    await restoreIntegrationRow(PROBE, null);

    // ①′ 别的进程占着:消息里必须是**那个**脚本名,不是我自己的。
    await fakeHolder('scripts/e2e-别人的脚本.ts', 424242, 90_000);
    let other: Error | null = null;
    try { await snapshotIntegrationRow(PROBE); } catch (e) { other = e as Error; }
    check('①′别的进程占着时,消息指名的是它而不是我',
      !!other && other.message.includes('scripts/e2e-别人的脚本.ts') && other.message.includes('424242')
      && /已 1 分 30 秒/.test(other.message),
      other ? other.message.split('\n')[0] : '(没抛)');
    check('①′拿不到就失败,绝不静默继续(那一行仍是别人的)',
      (await claimRow())?.value.includes('424242') === true);
    await prisma.systemState.deleteMany({ where: { key: KEY } });

    // ② 正常跑完释放。
    const snap = await snapshotIntegrationRow(PROBE);
    check('②取到占用后库里真有那一行', (await claimRow()) !== null);
    await restoreIntegrationRow(PROBE, snap);
    check('②正常跑完:占用已释放', (await claimRow()) === null);

    // ③ 异常出口也释放 —— 照真实调用方的形状(snapshot → try{…} finally{restore})跑,
    //    在夹具用完之后抛,确认那一行没了。
    let thrown: Error | null = null;
    const snap3 = await snapshotIntegrationRow(PROBE);
    try {
      throw new Error('注入异常(这是收尾证伪,不是产品缺陷)');
    } catch (e) { thrown = e as Error; } finally {
      await restoreIntegrationRow(PROBE, snap3);
    }
    check('③注入异常:异常确实抛了', thrown !== null);
    check('③注入异常:占用照样释放(挂在「跑完」上,不是「跑绿」上)', (await claimRow()) === null);

    // ④ 过期接管:死进程留下的锁,超过阈值后可接管,且日志写明接管了谁。
    await fakeHolder('scripts/e2e-已经死掉的那个.ts', 999999, STALE_CLAIM_MS + 60_000);
    const logs: string[] = [];
    const realLog = console.log;
    console.log = (...a: unknown[]) => { logs.push(a.map(String).join(' ')); };
    let snap4: Awaited<ReturnType<typeof snapshotIntegrationRow>> = null;
    try { snap4 = await snapshotIntegrationRow(PROBE); } finally { console.log = realLog; }
    const takeoverLine = logs.find((l) => l.includes('接管')) ?? '';
    check('④陈旧占用可接管', (await claimRow())?.value.includes('999999') === false);
    check('④接管时日志写明接管了谁',
      takeoverLine.includes('scripts/e2e-已经死掉的那个.ts') && takeoverLine.includes('999999'),
      takeoverLine || '(没有接管日志)');
    await restoreIntegrationRow(PROBE, snap4);
    check('④接管者跑完照样释放', (await claimRow()) === null);
  } finally {
    // 收尾挂在「跑完」上。
    await wipe();
  }

  if (failedCount) throw new Error(`占用标记 E2E:${failedCount} 条失败`);
  console.log(`\n✅ 供应商接入行占用标记 E2E 通过(${passed} 组断言)\n`);
}

main().then(() => prisma.$disconnect()).catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
