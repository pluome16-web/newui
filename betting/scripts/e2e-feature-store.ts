// 特征库 · 服务层 E2E(betting_test 专用)。
//
// 三条断言,每条对应一个「说了但没验过就等于没有」的能力:
// ① 快照真的落库,且 noData 是 null 不是 0(训练集污染的根源);
// ② **时点回算真的回到过去** —— asOf 早于某笔充值时,累计数必须小于今天的;
//    这条是整批的核心:asOf 参数存在 ≠ 它真的把上界加在了查询上;
// ③ 当日重跑不长第二行、内容没变时不写(写放大纪律)。
import { prisma } from '../src/lib/prisma';
import { refreshProfiles } from '../src/lib/profileRefresh';
import { loadMetricValues, allMetricRefs } from '../src/lib/profileMetrics';
import { profileConfigOf } from '../src/lib/profileConfig';
import { utcDay } from '../src/lib/profileSnapshot';
import { fixtureTenant, fixtureUser } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

async function main() {
  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const tenant = await fixtureTenant();
  const alice = await fixtureUser('alice');
  const { config } = profileConfigOf(tenant);
  const now = new Date();
  const day = utcDay(now);

  await prisma.profileSnapshot.deleteMany({ where: { tenantId: tenant.id, day } });

  try {
    // ① 刷新 → 快照落库
    const r1 = await refreshProfiles(tenant, { now });
    const snap = await prisma.profileSnapshot.findFirst({ where: { tenantId: tenant.id, userId: alice.id, day } });
    check('刷新一轮写出当日快照', !!snap, `snapshotRows=${r1.snapshotRows}`);
    const metrics = (snap?.metrics ?? {}) as Record<string, unknown>;
    check('快照存的是全量 (指标,窗口) 组合', Object.keys(metrics).length === allMetricRefs().length,
      `${Object.keys(metrics).length} vs ${allMetricRefs().length}`);
    // noData 必须是 null:显式 null 与"键不存在"和 0 都不同
    const nulls = Object.entries(metrics).filter(([, v]) => v === null);
    // **必须真的有 null 项**:写成 `every(v => v === null)` 是恒真的
    // (没有 null 时天然通过),把 noData 改成 0 照样绿 —— 证伪实测过。
    // 形状本身的断言在 test/featureStore.test.ts 里钉纯函数,这里只确认端到端真的落了 null。
    check('无数据的指标写成显式 null(不是 0、不是缺键)', nulls.length > 0, `null 项 ${nulls.length} 个`);

    // ② **时点回算**:asOf 取一年前,累计类指标必须 ≤ 今天的值,且至少有一项严格更小
    //    (alice 的种子数据里有充值/下注,所以"更小"是可观察的)
    const refs = allMetricRefs();
    const [today, longAgo] = await Promise.all([
      loadMetricValues(tenant.id, [alice.id], refs, config, now),
      loadMetricValues(tenant.id, [alice.id], refs, config, new Date(now.getTime() - 365 * 86_400_000)),
    ]);
    const t = today.get(alice.id) ?? new Map();
    const a = longAgo.get(alice.id) ?? new Map();
    const numOf = (m: Map<string, unknown>, k: string): bigint | null => {
      const v = m.get(k) as { v?: bigint | number } | { noData: true } | undefined;
      if (!v || 'noData' in v) return null;
      return typeof v.v === 'bigint' ? v.v : BigInt(Math.round(Number(v.v)));
    };
    // **不能断言"一年前更小"** —— GGR 是「平台净赚」,玩家净赢时是负数,
    //   一年前没有数据 = 0,而 0 > 负数。第一版就是这么写错的:把"累计"当成了
    //   "单调不减",而这里只有**充值额**那类才单调。断言改成语义正确的两条:
    //   ① 一年前(种子数据之前)没有任何流水 → 累计充值为 0;
    //   ② 今天有流水 → 两个时点的结果**必须不同**(相同就说明上界没生效)。
    const depNow = numOf(t, 'netDeposit:lifetime');
    const depAgo = numOf(a, 'netDeposit:lifetime');
    check('时点回算:一年前(种子数据之前)累计充值为 0', depAgo === 0n, `一年前=${depAgo}`);
    check('时点回算真的生效:同一实现两个时点结果不同', depNow !== depAgo,
      `今天=${depNow} 一年前=${depAgo} —— 相同就说明 asOf 上界根本没加在查询上`);

    // ③ 当日重跑:不长第二行,内容未变则不写
    const r2 = await refreshProfiles(tenant, { now });
    const cnt = await prisma.profileSnapshot.count({ where: { tenantId: tenant.id, userId: alice.id, day } });
    check('当日重跑不长第二行', cnt === 1, `rows=${cnt}`);
    check('内容未变则不重写(写放大纪律)', r2.snapshotRows === 0, `第二轮写入 ${r2.snapshotRows} 行`);
  } finally {
    await prisma.profileSnapshot.deleteMany({ where: { tenantId: tenant.id, day } });
  }
  process.exitCode = failed;
}

main().finally(() => prisma.$disconnect());
