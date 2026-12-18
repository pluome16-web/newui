// 手机「演示」面板 · 服务层 E2E(betting_test 专用)。PRD `docs/prd/2026-09-23-mobile-demo-panel.md` §4 / §8。
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────
// 演示账号是共享的(开着演示模式的站点上任何访客都能免密进来),所以要在**真库**上证明:
// ① 演示账号提现被拒(建单函数开头那道,与资金保护闸同位置、不依赖调用方传 tenant);
// ② 已登录接口共用的拦截点 `assertNotDemoAccount` 对演示号抛 403、对普通玩家放行;
// ③ 找回类:邮箱找回不签令牌;支付密码找回按「查无此人」回、**不累计演示号的支付密码失败次数**(否则任何人都能把它锁死);
// ④ 关掉演示模式后,同一个账号立刻回到普通玩家(①②都放行)。
// 路由层的接线(每个接口开头都调了拦截点、提现路由在支付密码校验之前拦)由 `test/demoMode.test.ts` 的源码守卫逐个钉。
//
// 全程自建租户(`trackTenant`,正常跑完与异常出口都由 `runE2E` 清),不碰共享夹具租户。
import bcrypt from 'bcryptjs';
import { prisma } from '../src/lib/prisma';
import { requestWithdrawal } from '../src/lib/withdrawals';
import { assertNotDemoAccount, DemoAccountError } from '../src/lib/demoAccountGuard';
import { requestEmailReset, recoverByCredential } from '../src/lib/passwordReset';
import { UNIFORM_FORGOT_ANSWER, UNIFORM_CREDENTIAL_FAIL } from '../src/lib/passwordResetSpec';
import { updateTenantConfig } from '../src/lib/tenant';
import { DEMO_ACCOUNT_WITHDRAW_MESSAGE, isDemoAccount } from '../src/lib/demoModeConfig';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
async function thrown(fn: () => Promise<unknown>): Promise<Error | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e : new Error(String(e)); }
}
// 拦截点读的是带版本号的租户缓存(改配置后 bump,其余实例 ≤2s 重载);同进程里等一拍再判,免得读到旧配置。
const settle = () => new Promise((r) => setTimeout(r, 2500));

async function main() {
  const stamp = Date.now();
  const tenant = await prisma.tenant.create({ data: { slug: `e2e-demo-${stamp}`, name: 'Demo Mode E2E' } });
  trackTenant(tenant.id);
  const tenantId = tenant.id;

  const mk = (n: string, extra: Record<string, unknown> = {}) => prisma.user.create({
    data: { tenantId, username: `demo-${n}-${stamp}`, passwordHash: 'x'.repeat(60), ...extra },
  });
  const demoEmail = `demo-${stamp}@example.com`;
  const demo = await mk('d', {
    email: demoEmail, emailVerifiedAt: new Date(),
    // 真的 bcrypt 哈希(下面故意输错)—— 不是演示号的话,这一次会让支付密码失败次数 +1
    paymentPasswordHash: bcrypt.hashSync('246810', 4),
  });
  const normal = await mk('n');

  const wd = (userId: string) => requestWithdrawal({
    tenantId, userId, usdAmount: 1_000n, feeCents: 0n, netCents: 1_000n,
    payoutCurrency: 'USD', payoutAmount: '10.00', rate: 1, network: null, toAddress: null,
  });

  // ── 开演示模式,演示 1 = demo ───────────────────────────────────────────
  await updateTenantConfig(tenantId, (c) => { c.demoMode = { enabled: true, slot1UserId: demo.id, slot2UserId: null }; });
  await settle();
  const cfg = (await prisma.tenant.findUnique({ where: { id: tenantId }, select: { config: true } }))?.config;
  check('前置:库里的配置判得出演示号', isDemoAccount(cfg, demo.id) && !isDemoAccount(cfg, normal.id));

  // ① 提现
  const e1 = await thrown(() => wd(demo.id));
  check('① 演示号提现被拒,文案明确', e1?.message === DEMO_ACCOUNT_WITHDRAW_MESSAGE, e1?.message ?? '没抛');
  check('① 且没有建出提现单', (await prisma.transaction.count({ where: { tenantId, userId: demo.id, type: 'WITHDRAWAL' } })) === 0);
  const e1n = await thrown(() => wd(normal.id));
  check('① 普通玩家不被演示闸拦(余额不足之类的别的原因可以)', e1n?.message !== DEMO_ACCOUNT_WITHDRAW_MESSAGE, e1n?.message ?? '通过');

  // ② 已登录接口共用拦截点
  const e2 = await thrown(() => assertNotDemoAccount({ id: demo.id, tenantId }));
  check('② 演示号:拦截点抛 403', e2 instanceof DemoAccountError && (e2 as DemoAccountError).status === 403, e2?.message ?? '没抛');
  check('② 普通玩家:拦截点放行', (await thrown(() => assertNotDemoAccount({ id: normal.id, tenantId }))) === null);

  // ③ 找回类
  const tRow = await prisma.tenant.findUniqueOrThrow({ where: { id: tenantId } });
  const beforeTokens = await prisma.passwordResetToken.count({ where: { tenantId, userId: demo.id } });
  const r3a = await requestEmailReset({ tenant: tRow, rawEmail: demoEmail, host: 'localhost' });
  check('③ 邮箱找回:回统一那句', r3a.answer === UNIFORM_FORGOT_ANSWER);
  check('③ 邮箱找回:没给演示号签令牌', (await prisma.passwordResetToken.count({ where: { tenantId, userId: demo.id } })) === beforeTokens);
  const beforeFail = (await prisma.user.findUniqueOrThrow({ where: { id: demo.id } })).paymentFailCount;
  const r3b = await recoverByCredential({ tenant: tRow, username: demo.username, kind: 'paymentPin', code: '000000' });
  check('③ 支付密码找回:按查无此人回', !r3b.ok && r3b.message === UNIFORM_CREDENTIAL_FAIL, r3b.ok ? '竟然成功' : r3b.message);
  check('③ 支付密码找回:演示号失败次数没涨(别人锁不死它)',
    (await prisma.user.findUniqueOrThrow({ where: { id: demo.id } })).paymentFailCount === beforeFail);

  // ④ 关掉演示模式 → 回到普通玩家
  await updateTenantConfig(tenantId, (c) => { c.demoMode = { enabled: false, slot1UserId: demo.id, slot2UserId: null }; });
  await settle();
  check('④ 关掉后拦截点放行', (await thrown(() => assertNotDemoAccount({ id: demo.id, tenantId }))) === null);
  const e4 = await thrown(() => wd(demo.id));
  check('④ 关掉后提现不再被演示闸拦', e4?.message !== DEMO_ACCOUNT_WITHDRAW_MESSAGE, e4?.message ?? '通过');

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, '演示模式 E2E');
