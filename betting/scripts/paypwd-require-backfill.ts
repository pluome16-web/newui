/**
 * 把**存量租户**的「提现必须支付密码」开关从显式 `false` 翻成 `true`(2026-08-30)。
 *
 * 为什么需要它:默认值改了之后,新建租户会拿到 `true`,而**已有租户不受影响** ——
 * `withdrawalConfig` 的读法是「config 里是布尔就用它,否则用默认」,
 * 而现有租户的 config 里都显式写着 `false`(后台表单保存整块时写进去的,不是有意关掉)。
 * 不跑这一条,用户拍板的 B 档对所有现存租户**一个都不生效**,而后台看起来完全正常。
 *
 * ── 三条性质,照着判断能不能重跑 ────────────────────────────────────────
 * ① **幂等**:已经是 `true` 的不动,可以反复跑。
 * ② **只翻这一个键**,同一个 `withdrawal` 块里的其余配置一字不动。
 * ③ **跑完复核**:再数一遍还剩几个 false,不是 0 就直接失败 ——
 *    不许「跑完了」就当「翻完了」。
 *
 * ⚠️ 它改的是**活租户的资金规则**:跑完之后,没设支付密码的玩家提现会被挡下并引导去设置。
 * 这是用户明确选择的行为(B 档),但仍然是一次面向玩家的行为变化 —— 挑个合适的时间跑。
 *
 * 用法:`npm run paypwd:require-backfill`(跑在哪个库由 DATABASE_URL 决定)
 */
import { prisma } from '../src/lib/prisma';
// **写 config 走安全入口**(2026-09-01 盘点 #2):这是**生产回填脚本**,
// 它一边跑、运营一边在后台保存配置,事务外的读改写会把对方的改动整包盖掉。
import { updateTenantConfig } from '../src/lib/tenant';

async function main() {
  const tenants = await prisma.tenant.findMany({ select: { id: true, slug: true, config: true } });
  const pending = tenants.filter((t) => {
    const w = ((t.config as Record<string, unknown> | null)?.withdrawal ?? {}) as { requirePaymentPassword?: unknown };
    return w.requirePaymentPassword === false;
  });
  console.log(`租户共 ${tenants.length} 个,其中 ${pending.length} 个显式关着「提现必须支付密码」`);
  if (pending.length === 0) console.log('无需回填(这条命令是幂等的,重复跑没有副作用)');

  for (const t of pending) {
    // 锁内重读 —— 上面那次 findMany 只用来**挑出要处理谁**,真正的读改写在这里面。
    await updateTenantConfig(t.id, (cfg) => {
      const w = { ...((cfg.withdrawal as Record<string, unknown>) ?? {}) };
      w.requirePaymentPassword = true;        // **只翻这一个键**
      cfg.withdrawal = w;
    });
    console.log(`  ${t.slug} → 已开启`);
  }

  // ── 收尾自检:不许「跑完了」就当「翻完了」 ──────────────────────────────
  const after = await prisma.tenant.findMany({ select: { slug: true, config: true } });
  const stillOff = after.filter((t) => {
    const w = ((t.config as Record<string, unknown> | null)?.withdrawal ?? {}) as { requirePaymentPassword?: unknown };
    return w.requirePaymentPassword === false;
  });
  console.log(`复核:仍显式关着的租户 ${stillOff.length} 个`);
  if (stillOff.length) throw new Error(`回填未达成:${stillOff.map((t) => t.slug).join(', ')} 仍然关着`);
  console.log('✅ 全部租户都已要求提现输支付密码');
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
