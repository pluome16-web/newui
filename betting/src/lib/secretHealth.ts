import 'server-only';
import { prisma } from './prisma';
import { isEncrypted } from './secretBoxSpec';
import { decryptSecret } from './secretBox';
import { secretHealthNotice, type SecretScan } from './secretHealthSpec';
import { reportCondition } from './opsAlert';

/**
 * 「库里的密文现在还解不解得开」——**扫描的唯一实现**。
 *
 * 判据在 `secretHealthSpec.ts`(无 IO),这里只负责走库。
 * 服务状况页与定时看门狗**共用这一份**:两处各写一遍的话,必然出现
 * 「页面说有 6 条读不出来、告警一声不吭」这种自相矛盾,而运维会信后出现的那个。
 *
 * **逐条 try,不让一条失败中止整轮** —— 中止就退化成「连有几条都不知道」,
 * 而条数正是运维要的那个数(2026-08-31 迁移脚本上犯过同一个错)。
 * **不解密任何内容出来用**:只关心「解不解得开」,明文一律丢弃。
 */
export async function scanSecrets(): Promise<SecretScan> {
  const scan: SecretScan = { checked: 0, unreadable: 0, tenants: [] };
  const walk = (node: unknown, slug: string): void => {
    if (isEncrypted(node)) {
      scan.checked++;
      try { decryptSecret(node); } catch {
        scan.unreadable++;
        if (!scan.tenants.includes(slug)) scan.tenants.push(slug);
      }
      return;
    }
    if (Array.isArray(node)) { node.forEach((v) => walk(v, slug)); return; }
    if (node && typeof node === 'object') {
      for (const k of Object.keys(node as Record<string, unknown>)) {
        walk((node as Record<string, unknown>)[k], slug);
      }
    }
  };
  for (const t of await prisma.tenant.findMany({ select: { slug: true, config: true } })) {
    walk(t.config, t.slug);
  }
  return scan;
}

/**
 * 定时看门狗:密文解不开就推运维告警,恢复了就报恢复(2026-09-02 实撞后补)。
 *
 * ── 为什么光有服务状况页不够 ────────────────────────────
 * 这条自检本来就有,而且**今晚它是对的** —— 拿当时的实际数字喂进判定函数,
 * 会得到「danger · 有 6 条加密配置读不出来(test1)」。但它只画在 `/admin/services`
 * 那一页上**等人去看**,而没有人会在自动打款突然不动的那一刻想到去开那一页。
 * 实际过程是:先发现提现不出去 → 翻服务端日志 → 看见一堆 AES 认证失败 → 才定位到密钥。
 *
 * **系统在第一次解密失败的那一秒就已经知道了,只是没人被告知。**
 * 这与同一天签名器密钥那次是同一个形态(平台第一次 401 就知道,却显示「签名器未在线」)。
 * 所以判据是:**「解不开就等于丢了」的数据,自检必须能主动找到人,而不是等人来找它。**
 *
 * 用 `reportCondition` 而不是 `fireAlert`:密钥重填之后要能自动报恢复,
 * 否则下次真出事会被当成「上次那条还没消」(opsAlert 里写死过这条教训)。
 */
export async function secretHealthWatchdog(): Promise<{ checked: number; unreadable: number }> {
  const scan = await scanSecrets();
  const notice = secretHealthNotice(scan);
  await reportCondition(
    {
      key: 'secrets.unreadable',
      severity: 'critical',
      title: notice?.title ?? '加密配置全部可读',
      detail: notice?.detail ?? '',
    },
    notice !== null,
  ).catch(() => { /* 告警发不出去不该打断这一轮调度(opsAlert 口径 ①) */ });
  return { checked: scan.checked, unreadable: scan.unreadable };
}
