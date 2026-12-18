// 忘记密码 / 密码重置 · 服务层 E2E(betting_test 专用)。
//
// ── 这里验的,源码守卫全都证明不了 ────────────────────────────────────────
// 守卫能证明「四条路都调了 applyReset」;只有真跑一遍才能证明**跑完之后世界是对的**:
//   ① 四条路径成功后的**结果一致** —— 密码真换了、全部会话真没了、冷静期真落了;
//   ② 令牌真的一次性、真的会过期、跨租户真的不通;
//   ③ 「回答不泄漏账号是否存在」不只是文案一致,而是**命中与不命中拿到同一个响应**;
//   ④ 提现闸真的拦得住,而且到点真的放开。
//
// ⚠️ 原「⑤ 客服那条」(码经玩家之手才生效、只能看一次、每日上限真的卡得住)已随
// 「客服协助重置密码」功能整体下线(2026-09-22)一并删除。
// 邮件不连真 SMTP —— 用可替换的发送出口把信收在内存里,从那里取链接续走。
// 没有这个口子的话,这条链路只能靠人肉点,而人肉的那一次不会在每次改动后重复。
import { prisma } from '../src/lib/prisma';
import { hashPassword, verifyPassword } from '../src/lib/auth';
import { setMailTransport, setMailConfig, type OutgoingMail } from '../src/lib/mailer';
import {
  requestEmailReset, recoverByCredential, completeReset,
} from '../src/lib/passwordReset';
import { sendBindCode, confirmBind } from '../src/lib/emailVerify';
import { assertWithdrawalLimits } from '../src/lib/withdrawals';
import { totpNow, generateSecret } from '../src/lib/totp';
import type { Tenant } from '@prisma/client';
import { fixtureTenant } from './e2eFixture';
import { assertTestDb } from './assertTestDb';
import { runE2E, onCleanup, trackTenant, purgeUsers } from './e2eCleanup';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
async function expectThrow(fn: () => Promise<unknown>): Promise<string | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); }
}

const TAG = 'e2e-pwreset';
/** 收信箱:测试态的发送出口把信放这里,E2E 从中取链接。 */
const INBOX: OutgoingMail[] = [];

/**
 * 等 fire-and-forget 的发信落定(2026-08-31 补,与 e2e-account-security 同一个 settle)。
 *
 * 产品侧 `requestEmailReset` / `securityNotice` 都是 `void sendMail(...)` —— 不 await,
 * 因为发信失败不该连累找回本身成功。那是对的设计,代价落在测试上:
 *   · 断言"应该收到信"时信还在路上 → 假红(全新库/冷缓存上尤其容易撞,CI 就是这种环境);
 *   · 断言"不该收到信"时上一步的信晚一拍落进来 → 假红。
 * 判据是**静止**(连续 quietMs 没有新邮件),不是"睡够多久" —— 慢机器自动多等。
 */
async function settle(quietMs = 200, maxMs = 3_000): Promise<void> {
  const t0 = Date.now();
  let seen = INBOX.length;
  let lastChange = Date.now();
  for (;;) {
    await new Promise((r) => setTimeout(r, 25));
    if (INBOX.length !== seen) { seen = INBOX.length; lastChange = Date.now(); }
    else if (Date.now() - lastChange >= quietMs) return;
    if (Date.now() - t0 >= maxMs) return;
  }
}


function linkFrom(mail: OutgoingMail | undefined, path: string): string | null {
  if (!mail) return null;
  const m = mail.text.match(new RegExp(`https?://[^\\s]*${path}\\?token=([A-Za-z0-9_\\-]+)`));
  return m ? m[1] : null;
}

async function mkUser(tenantId: string, suffix: string, extra: Record<string, unknown> = {}) {
  return prisma.user.create({
    data: {
      tenantId, username: `${TAG}-${suffix}-${Date.now()}`, displayName: TAG,
      passwordHash: await hashPassword('OldPass1234'),
      ...extra,
    },
  });
}

async function main() {

  const restore = setMailTransport(async (_cfg, mail) => { INBOX.push(mail); });

  // 夹具改为**显式共享租户**(2026-08-13)。这里要的性质是「这个租户有操作员」
  // (⑦ 客服协助那段要),而共享夹具按构造就带一个。
  //
  // 换掉的那版是「取最老的操作员再反查它的租户」—— 而 `Operator.tenantId` **没有外键**,
  // 库里留着指向已删租户的孤儿行,最老那个恰好是孤儿,于是回退到「随便一个租户」,
  // 而那个租户没有操作员,报「先跑 seed」而种子没问题。
  // **判据:回退方案必须保住原方案所依赖的那个性质**,否则只是把失败推到更远、更难认的地方。
  const tenant = await fixtureTenant();
  // **跨租户用例必须自建第二个租户,不许借库里碰巧有的那个**(2026-08-26 复评改)。
  // 原写法 `findFirst({ id: { not: X } })` 借的是别的 E2E 留下的租户:借不到就跳过,
  // 而跳过那一支**照样打勾**(`check(..., true)`)—— 于是隔离红线的用例
  // 在清过库的机器上恒绿而实际一次都没跑。与「借六合彩留下的 alice」同一个坑。
  const other = await prisma.tenant.create({ data: { slug: `e2e-pr-other-${Date.now()}`, name: '跨租户对照' } });
  trackTenant(other.id);
  // 收尾挂在「跑完」上,不是「跑绿」上:此前这三样只写在成功路径末尾,中断一次就
  // 留下一个 `e2e-pr-other-*` 租户 + 一批玩家(2026-09-12 在库里撞到一个)。
  onCleanup('密码找回 E2E:邮件出口 / 自建玩家', async () => {
    restore();
    await purgeUsers((await prisma.user.findMany({ where: { displayName: TAG }, select: { id: true } })).map((u) => u.id));
  });
  console.log(`夹具租户 = ${tenant.slug}`);

  // 配上邮件(测试出口),否则邮箱那条路会走「租户没配」分支
  await setMailConfig(tenant.id, {
    host: 'smtp.example.com', port: 587, secure: false,
    from: 'noreply@example.com', fromName: 'E2E', user: 'u', pass: 'p',
  });
  const T = (await prisma.tenant.findUnique({ where: { id: tenant.id } }))! as Tenant;

  // ── ① 邮箱路径:绑定 → 验证 → 找回 → 重置 ─────────────────────────────
  const u1 = await mkUser(tenant.id, 'mail');
  const email = `${TAG}-${Date.now()}@example.com`;
  await settle();
  INBOX.length = 0;
  // 2026-08-30:链接式验证整条退役,改成 6 位验证码(用户拍板)。
  await sendBindCode({ tenant: T, userId: u1.id, rawEmail: email });
  await settle();
  const codeMatch = /验证码是:(\d{6})/.exec(INBOX[0]?.text ?? '');
  check('① 绑定邮箱发出验证信,信里带 6 位验证码', !!codeMatch);
  const verifyCode = codeMatch?.[1];

  // **未验证的邮箱不参与找回** —— 这一条错了,「注册时填了就以为能找回」就成真了
  await settle();
  INBOX.length = 0;
  await requestEmailReset({ tenant: T, rawEmail: email, host: 'demo.local' });
  await settle();
  check('① 未验证的邮箱不发重置信(填了 ≠ 能找回)', INBOX.length === 0);

  const okVerify = await confirmBind({ tenantId: tenant.id, userId: u1.id, code: verifyCode! });
  check('① 输入验证码后邮箱生效', okVerify.ok);
  // 一次性
  const again = await confirmBind({ tenantId: tenant.id, userId: u1.id, code: verifyCode! });
  check('① 验证码用过即废', !again.ok);

  await settle();
  INBOX.length = 0;
  const ans1 = await requestEmailReset({ tenant: T, rawEmail: email, host: 'demo.local' });
  await settle();
  const resetToken = linkFrom(INBOX[0], '/reset-password');
  check('① 已验证邮箱能收到重置信', !!resetToken);

  // **枚举安全:命中与不命中的回答必须一模一样**
  const ans2 = await requestEmailReset({ tenant: T, rawEmail: `nobody-${Date.now()}@example.com`, host: 'demo.local' });
  check('① 邮箱不存在时回答与命中时逐字一致(账号枚举防护)', ans1.answer === ans2.answer, ans2.answer.slice(0, 20));

  // ── ② 跨租户:A 的令牌不能在 B 用 ─────────────────────────────────────
  const cross = await completeReset({ tenantId: other.id, rawToken: resetToken!, newPassword: 'Hacked12345' });
  check('② 跨租户令牌无效(A 的链接在 B 的域名下点开)', !cross.ok, JSON.stringify(cross).slice(0, 60));

  // ── ③ 重置成功:密码换了 · 会话全没了 · 冷静期落了 ───────────────────
  await prisma.session.createMany({
    data: [
      { userId: u1.id, tokenHash: `${TAG}-s1-${Date.now()}`, expiresAt: new Date(Date.now() + 864e5) },
      { userId: u1.id, tokenHash: `${TAG}-s2-${Date.now()}`, expiresAt: new Date(Date.now() + 864e5) },
    ],
  });
  const before = await prisma.session.count({ where: { userId: u1.id } });
  const done = await completeReset({ tenantId: tenant.id, rawToken: resetToken!, newPassword: 'BrandNew12345' });
  check('③ 重置成功', done.ok, done.ok ? `via=${done.via}` : (done as { message: string }).message);

  const after = await prisma.user.findUnique({ where: { id: u1.id } });
  check('③ 新密码可用、旧密码失效',
    await verifyPassword('BrandNew12345', after!.passwordHash) && !(await verifyPassword('OldPass1234', after!.passwordHash)));
  const left = await prisma.session.count({ where: { userId: u1.id } });
  check('③ **全部**设备的登录都被吊销(不是只踢当前那条)', before >= 2 && left === 0, `${before} → ${left}`);
  check('③ 落了重置时刻与路径', !!after!.passwordResetAt && after!.passwordResetVia === 'email');

  // 令牌一次性
  const reuse = await completeReset({ tenantId: tenant.id, rawToken: resetToken!, newPassword: 'Another12345' });
  check('③ 重置令牌用过即废', !reuse.ok);

  // ── ④ 提现冷静期:拦得住,到点放开 ───────────────────────────────────
  // `family` / `address` 传 null:④ 这一组验的是**密码重置**冷静期,本笔没有链上收款地址,
  // 新地址冷静期整段不判(2026-09-20 T53 起必填,传 null 是显式决定)。
  const blocked = await expectThrow(() => assertWithdrawalLimits({
    tenant: T, userId: u1.id, amountCents: 1000n, family: null, address: null,
  }));
  check('④ 冷静期内提现被拒,且文案带具体开放时刻',
    !!blocked && /开放/.test(blocked), blocked?.slice(0, 40));

  // 把重置时刻推到 25 小时前 → 应当放开
  await prisma.user.update({
    where: { id: u1.id }, data: { passwordResetAt: new Date(Date.now() - 25 * 3600_000) },
  });
  const opened = await expectThrow(() => assertWithdrawalLimits({ tenant: T, userId: u1.id, amountCents: 1000n, family: null, address: null }));
  check('④ 过了冷静期就放开(不是永久拦死)', opened === null, opened ?? '');

  // 从没重置过的人不受影响 —— 这条错了就是全站提现瘫痪
  const u0 = await mkUser(tenant.id, 'never');
  const untouched = await expectThrow(() => assertWithdrawalLimits({ tenant: T, userId: u0.id, amountCents: 1000n, family: null, address: null }));
  check('④ 从没重置过密码的人完全不受影响', untouched === null, untouched ?? '');

  // ── ⑤ 两步验证路径 + 防重放 ──────────────────────────────────────────
  const secret = generateSecret();
  const u2 = await mkUser(tenant.id, 'totp', { twoFactorEnabled: true, twoFactorSecret: secret });
  const code = totpNow(secret);
  const r2 = await recoverByCredential({ tenant: T, username: u2.username, kind: 'totp', code });
  check('⑤ 两步验证能换到重置令牌', r2.ok);

  // **同一个动态码不能再用一次**(与登录同源消费 lastTotpStep)
  const replay = await recoverByCredential({ tenant: T, username: u2.username, kind: 'totp', code });
  check('⑤ 同一个动态码用过即废(防重放与登录同源)', !replay.ok,
    replay.ok ? '重放成功了' : (replay as { message: string }).message.slice(0, 24));

  if (r2.ok) {
    const d2 = await completeReset({ tenantId: tenant.id, rawToken: r2.token, newPassword: 'TotpPass12345' });
    check('⑤ 两步验证这条路的落地动作与邮箱一致', d2.ok && d2.via === 'totp');
    const u2b = await prisma.user.findUnique({ where: { id: u2.id } });
    check('⑤ 重置**不解除**两步验证(否则它就成了绕过 2FA 的路)', u2b!.twoFactorEnabled === true);
    check('⑤ 冷静期同样落上(四条统一)', !!u2b!.passwordResetAt);
  }

  // ── ⑥ 支付密码路径 + 失败一律同一句 ──────────────────────────────────
  const u3 = await mkUser(tenant.id, 'pin', { paymentPasswordHash: await hashPassword('654321') });
  const wrongUser = await recoverByCredential({ tenant: T, username: `${TAG}-nobody-${Date.now()}`, kind: 'paymentPin', code: '000000' });
  const wrongPin = await recoverByCredential({ tenant: T, username: u3.username, kind: 'paymentPin', code: '000000' });
  check('⑥ 「查无此人」与「支付密码错」回答逐字一致(不泄漏账号是否存在)',
    !wrongUser.ok && !wrongPin.ok
    && (wrongUser as { message: string }).message === (wrongPin as { message: string }).message);

  const r3 = await recoverByCredential({ tenant: T, username: u3.username, kind: 'paymentPin', code: '654321' });
  check('⑥ 支付密码能换到重置令牌', r3.ok);
  if (r3.ok) {
    const d3 = await completeReset({ tenantId: tenant.id, rawToken: r3.token, newPassword: 'PinPass123456' });
    check('⑥ 支付密码这条路的落地动作一致', d3.ok && d3.via === 'paymentPin');
  }

  // ⚠️ 原「⑦ 客服协助:码经玩家之手 · 只能看一次 · 每日上限」一整段已随
  // 「客服协助重置密码」功能整体下线(2026-09-22)一并删除。

  // 清理已全部登记,由 runE2E 在**成功与异常两条出口**各跑一次。
  // **只设退出码、正常返回,不许在这里 `process.exit`** —— 进程在 main resolve 之前就退了的话,
  // runE2E 的成功分支(先清理再退出)轮不到:正常跑完会留下自建玩家、对照租户
  // (2026-09-13 实测,聚合器因此停在本步)。
  console.log(failed ? '\n✗ 有断言未通过' : '\n✓ 全部通过');
  process.exitCode = failed;
}

runE2E(main, '密码找回 E2E');
