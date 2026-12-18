import crypto from 'node:crypto';

/**
 * 敏感值加密的**纯口径层**:给定密钥字符串,做 AES-256-GCM 的加解密与版本判定。
 * 无 IO、无 `server-only`,所以单测能直接喂数据跑,迁移脚本也 import 得动。
 *
 * ── 为什么要单独一层(先例:`fundsMath.ts`)─────────────────────────────────
 * 真正干活的那几个函数原来长在 `secretBox.ts` 里,而那个文件顶部有 `import 'server-only'`
 * —— 在 `tsx --test` / `tsx scripts/*.ts` 下 import 它会让**整个文件中止**。
 * 后果是:这段直接决定「收款 xpub 还解不解得开」的代码**一条断言都没有**,
 * 而且任何一次性迁移脚本都碰不到它,只能照抄一份(抄一份必漂)。
 *
 * 分工:**这里做密码学,`secretBox.ts` 决定用哪把钥匙。** 环境变量的读取与
 * 「缺了要不要抛」的策略全在那一层,这里只认传进来的字符串。
 */

/** 新写一律用这一代。 */
export const CURRENT_VERSION = 'v2';

/** 认得的全部版本 —— 迁移脚本与守卫都读它,别在别处再写一份清单。 */
export const KNOWN_VERSIONS = ['v1', CURRENT_VERSION] as const;

/**
 * 密钥派生:任意长度的字符串 → 32 字节。
 * 用 sha256 而不是 KDF 是既有选择(密钥是运维自己生成的高熵随机串,不是人选的口令);
 * **改它会让所有已存密文解不开**,要改就得走 `secrets:reencrypt` 那条路并升版本号。
 */
export function deriveKey(secret: string): Buffer {
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptWith(key: Buffer, plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${CURRENT_VERSION}:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

/** 从密文里取版本号;不是本模块产出的格式返回 null。 */
export function versionOf(blob: unknown): string | null {
  if (typeof blob !== 'string') return null;
  const parts = blob.split(':');
  if (parts.length !== 4) return null;
  return (KNOWN_VERSIONS as readonly string[]).includes(parts[0]) ? parts[0] : null;
}

export function decryptWith(key: Buffer, blob: string): string {
  const parts = blob.split(':');
  if (parts.length !== 4) throw new Error('密文格式错误');
  const [, ivb, tagb, encb] = parts;
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivb, 'base64'));
  d.setAuthTag(Buffer.from(tagb, 'base64'));
  return Buffer.concat([d.update(Buffer.from(encb, 'base64')), d.final()]).toString('utf8');
}

/** 是不是本模块产出的密文(任意一代)。 */
export function isEncrypted(s: unknown): s is string {
  return versionOf(s) !== null;
}

/** 是不是**上一代**密文 —— 迁移脚本靠它数「还剩几条没迁」。 */
export function isLegacyCiphertext(s: unknown): s is string {
  return versionOf(s) === 'v1';
}
