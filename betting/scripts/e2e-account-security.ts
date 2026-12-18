/**
 * E2E · 账号安全加固(2026-08-30 批,PRD `2026-08-30-account-security-hardening.md`)。
 *
 * 覆盖两条这一批新增/改造的链路,它们都直通账号接管,而单测只能验口径层:
 *   ① 备用恢复码:发放 → 认领 → 用过即废 → 重新生成让旧的全部作废
 *   ② 邮箱验证码:首绑 → 试错上限 → 换绑「新旧都验」→ **中途放弃时旧邮箱仍然能找回**
 * ⚠️ 原「③ 客服解绑」已随「解绑玩家邮箱」功能整体下线(2026-09-22)一并删除。
 *
 * ⚠️ **只在 `betting_test` 上跑**(与其余 E2E 同一条铁律)。
 * 夹具自建自删:租户、玩家、令牌、通知全部带 TAG,跑完(**含异常出口**)清干净 ——
 * 挂在"跑绿"上的话,一次失败就把夹具永久留在库里,而下一轮的红出现在别人身上。
 */
import { prisma } from '../src/lib/prisma';
import { setMailTransport, setMailConfig, type OutgoingMail } from '../src/lib/mailer';
import { hashPassword } from '../src/lib/auth';
import { issueRecoveryCodes, claimRecoveryCode, remainingRecoveryCodes } from '../src/lib/recoveryCodes';
import { sendBindCode, confirmBind, sendIdentityCode, checkIdentityCode } from '../src/lib/emailVerify';
import { requestEmailReset } from '../src/lib/passwordReset';
import { EMAIL_CODE_MAX_ATTEMPTS } from '../src/lib/emailCodeSpec';
import type { Tenant } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const TAG = 'e2e-acctsec';
const INBOX: OutgoingMail[] = [];
let pass = 0, fail = 0;

function check(name: string, ok: boolean, extra?: unknown) {
  if (ok) { pass++; console.log(`  ✔ ${name}`); }
  else { fail++; console.log(`  ✖ ${name}`, extra ?? ''); }
}

/**
 * 清收件箱**之前**先等在途的发信落定(2026-08-31 修一个真实的竞态)。
 *
 * ── 为什么需要它 ──────────────────────────────────────────────────────────
 * 产品侧有两处**刻意的 fire-and-forget**:换绑成功后 `void securityNotice('email_changed')`
 * 给旧邮箱发变更通知、找回里 `void sendMail(...)` —— 都不 await,因为**发通知失败不该
 * 连累绑定/找回本身成功**。那是对的设计,不该为了测试去改它。
 *
 * 代价落在测试上:`INBOX.length = 0` 之后,上一步那封还在路上的信会**晚一拍**落进来,于是
 *   · 断言"收件箱为空"时里面多了一封 → 假红;
 *   · 断言 `INBOX[0]` 是刚发的那封时,第一封其实是迟到的那封 → 假红。
 * 两种症状都真实出现过(2026-08-31 在聚合器里时红时绿、单跑却全过 —— 典型的时序依赖)。
 *
 * 判据不是"睡够多久",是**静止**:连续 quietMs 没有新邮件才算落定,所以慢机器上自动多等,
 * 快机器上早早返回。上限 maxMs 兜底,免得真出问题时挂死。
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

/** 从最近一封信里取 6 位码。**取不到就直接失败** —— 而不是让后面的断言用 undefined 空跑。 */
function lastCode(): string {
  const m = /验证码是:(\d{6})/.exec(INBOX[INBOX.length - 1]?.text ?? '');
  if (!m) throw new Error(`收件箱里没有验证码(共 ${INBOX.length} 封)—— 夹具没配好,后面的断言都不作数`);
  return m[1];
}

async function cleanup() {
  const t = await prisma.tenant.findFirst({ where: { slug: { startsWith: TAG } }, select: { id: true } });
  if (!t) return;
  await prisma.user.deleteMany({ where: { tenantId: t.id } }); // 令牌与恢复码随 onDelete: Cascade 走
  await prisma.notification.deleteMany({ where: { tenantId: t.id } }).catch(() => {});
  await prisma.auditLog.deleteMany({ where: { tenantId: t.id } }).catch(() => {});
  await prisma.tenant.delete({ where: { id: t.id } }).catch(() => {});
}

async function main() {
  await cleanup();

  setMailTransport(async (_cfg, mail) => { INBOX.push(mail); });
  const tenant = await prisma.tenant.create({
    data: { slug: `${TAG}-${Date.now()}`, name: '安全加固夹具', status: 'ACTIVE' },
  });
  // 配上邮件出口,否则邮箱那条路会走「本站没开通」分支(那是 ③-2 的另一个场景)。
  await setMailConfig(tenant.id, {
    host: 'smtp.example.com', port: 587, secure: false,
    from: 'noreply@example.com', fromName: 'E2E', user: 'u', pass: 'p',
  });
  // **每次都取一份新的租户行** —— `setMailConfig` 写的是 `tenant.config`,
  // 拿着建库时那份旧对象去调,`isMailReady` 会永远是 false(而错误表现是"信没发出来")。
  const fresh = async () => (await prisma.tenant.findUnique({ where: { id: tenant.id } }))! as Tenant;

  const mk = async (name: string) => prisma.user.create({
    data: { tenantId: tenant.id, username: `${TAG}-${name}`, passwordHash: await hashPassword('Passw0rd!x') },
  });

  // ── ① 备用恢复码 ────────────────────────────────────────────────────────
  console.log('① 备用恢复码');
  const u1 = await mk('rc');
  const codes = await issueRecoveryCodes(u1.id);
  check('发放 10 个', codes.length === 10 && (await remainingRecoveryCodes(u1.id)) === 10);
  check('认领一个成功', await claimRecoveryCode(u1.id, codes[0]));
  check('用过即废(同一个码第二次不认)', !(await claimRecoveryCode(u1.id, codes[0])));
  check('剩余数量跟着降', (await remainingRecoveryCodes(u1.id)) === 9);
  check('小写 + 空格粘贴也能对上', await claimRecoveryCode(u1.id, ` ${codes[1].toLowerCase()} `));
  check('别人的码用不了', !(await claimRecoveryCode((await mk('rc2')).id, codes[2])));
  const codes2 = await issueRecoveryCodes(u1.id);
  check('重新生成后旧码全部失效', !(await claimRecoveryCode(u1.id, codes[3])));
  check('重新生成后新码可用', await claimRecoveryCode(u1.id, codes2[0]));

  // ── ② 邮箱验证码:首绑 ──────────────────────────────────────────────────
  console.log('② 邮箱验证码 · 首绑');
  const u2 = await mk('mail');
  const mail1 = `${TAG}-a-${Date.now()}@example.com`;
  await settle();
  INBOX.length = 0;
  const s1 = await sendBindCode({ tenant: await fresh(), userId: u2.id, rawEmail: mail1 });
  check('首绑发出验证码', s1.ok && INBOX.length === 1);
  const code1 = lastCode();

  // 试错上限:错 5 次之后这一段作废,正确的码也不认了。
  for (let i = 0; i < EMAIL_CODE_MAX_ATTEMPTS; i++) {
    await confirmBind({ tenantId: tenant.id, userId: u2.id, code: '000000' });
  }
  const afterMax = await confirmBind({ tenantId: tenant.id, userId: u2.id, code: code1 });
  check(`错 ${EMAIL_CODE_MAX_ATTEMPTS} 次后整段作废(正确的码也不认)`, !afterMax.ok, afterMax);

  // 重新发一次(节流窗口用 now 往后推绕过,不改产品口径)
  await settle();
  INBOX.length = 0;
  const later = new Date(Date.now() + 120_000);
  const s2 = await sendBindCode({ tenant: await fresh(), userId: u2.id, rawEmail: mail1, now: later });
  check('重新获取验证码', s2.ok);
  const ok1 = await confirmBind({ tenantId: tenant.id, userId: u2.id, code: lastCode(), now: later });
  check('输对验证码后绑定生效', ok1.ok);
  const afterBind = await prisma.user.findUnique({ where: { id: u2.id }, select: { email: true, emailVerifiedAt: true } });
  check('验证通过才写进 User', afterBind?.email === mail1 && !!afterBind?.emailVerifiedAt);

  // ── ② 换绑:新旧都验 + 中途放弃 ─────────────────────────────────────────
  console.log('② 邮箱验证码 · 换绑');
  const mail2 = `${TAG}-b-${Date.now()}@example.com`;
  const t2 = new Date(Date.now() + 300_000);
  await settle();
  INBOX.length = 0;
  const idSend = await sendIdentityCode(await fresh(), u2.id, t2);
  check('第一步:给旧邮箱发码', idSend.ok && INBOX[0]?.to === mail1);
  const idCode = lastCode();
  check('第一步:旧邮箱码错了不放行', !(await checkIdentityCode(tenant.id, u2.id, '000000', t2)).ok);
  check('第一步:旧邮箱码对了放行', (await checkIdentityCode(tenant.id, u2.id, idCode, t2)).ok);

  await settle();
  INBOX.length = 0;
  const bindSend = await sendBindCode({ tenant: await fresh(), userId: u2.id, rawEmail: mail2, now: t2 });
  check('第二步:给新邮箱发码', bindSend.ok && INBOX[0]?.to === mail2);

  // **中途放弃**:此刻还没输新邮箱的码 —— 旧邮箱必须仍然能找回密码。
  // 这是 2026-08-30 那次方向反转的全部意义(改之前一提交就把旧邮箱作废了)。
  await settle();
  INBOX.length = 0;
  await requestEmailReset({ tenant: await fresh(), rawEmail: mail1, host: 'test.local' });
  check('中途放弃时旧邮箱仍然能找回密码', INBOX.length === 1, `收到 ${INBOX.length} 封`);
  const stillOld = await prisma.user.findUnique({ where: { id: u2.id }, select: { email: true } });
  check('中途放弃时 User.email 还是旧的', stillOld?.email === mail1);

  // 走完第二步
  await settle();
  INBOX.length = 0;
  const t3 = new Date(Date.now() + 420_000);
  await sendBindCode({ tenant: await fresh(), userId: u2.id, rawEmail: mail2, now: t3 });
  const ok2 = await confirmBind({ tenantId: tenant.id, userId: u2.id, code: lastCode(), now: t3 });
  check('换绑完成', ok2.ok);
  const swapped = await prisma.user.findUnique({ where: { id: u2.id }, select: { email: true, emailVerifiedAt: true } });
  check('换绑后 User.email 是新地址且已验证', swapped?.email === mail2 && !!swapped?.emailVerifiedAt);
  await settle();
  INBOX.length = 0;
  await requestEmailReset({ tenant: await fresh(), rawEmail: mail1, host: 'test.local' });
  check('换绑后旧邮箱不再能找回', INBOX.length === 0);

  // ⚠️ 原「③ 客服解绑」一整段已随「解绑玩家邮箱」功能整体下线(2026-09-22)一并删除 ——
  // `unbindEmailByAgent` 已不存在。

  console.log(`\n通过 ${pass} · 失败 ${fail}`);
  if (fail) process.exitCode = 1;
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  // **收尾挂在「跑完」上,不挂在「跑绿」上** —— 挂在绿上的话,一次失败就把夹具永久留下。
  .finally(async () => { await cleanup(); await prisma.$disconnect(); });
