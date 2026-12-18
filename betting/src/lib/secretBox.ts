import 'server-only';
import {
  CURRENT_VERSION, deriveKey, encryptWith, decryptWith, versionOf,
} from './secretBoxSpec';

export { isEncrypted, isLegacyCiphertext } from './secretBoxSpec';

/**
 * 敏感值的**入库加密**:全项目唯一的加密出口。**这一层只决定用哪把钥匙**,
 * 密码学在 `secretBoxSpec.ts`(无 IO、可单测、迁移脚本 import 得动)。
 *
 * ── 它保护什么 ────────────────────────────────────────────────────────────
 * 租户交给平台保管、必须落库的机密,五个消费方:
 *   · `custody.ts`          收款 **xpub**、租户自带 RPC 地址、出款密钥
 *   · `mailer.ts`           SMTP 账号与密码
 *   · `supportIntegration`  客服系统对接密钥
 *   · `llm/config.ts`       LLM 的 API key
 *   · `supportDataApi`      只解不加(读侧)
 * 明文落库的后果是「一次库备份 = 全部泄露」,所以这层不是可选的。
 *
 * ── 2026-08-31 用户拍板:切断与 AUTH_SECRET 的耦合 ─────────────────────────
 * **改之前**密钥取 `CUSTODY_ENC_KEY || AUTH_SECRET` —— 一个**静默回退**,
 * 坏在三处、逐条递进:
 *   ① 静默:密文上看不出是哪把钥匙加的,事后无法判断;
 *   ② 它把两个轮换属性**相反**的东西绑在一起 —— `AUTH_SECRET` 被运维手册要求
 *      「上线前更换」,而加密密钥换一次就得迁移全部数据;
 *   ③ 最要命的是 **`AUTH_SECRET` 今天没有别的职责了**。会话走的是
 *      「随机 token + 库里存 sha256」,不签名、不需要密钥(见 `session.ts`);
 *      package.json 里也没有任何会隐式读它的库(next-auth / jose 一个都没装)。
 *      于是在没配 `CUSTODY_ENC_KEY` 时更换 `AUTH_SECRET` —— 一个**被推荐的正确运维动作**
 *      —— 零收益,且让所有已存密文**永久解不开**(收款 xpub 丢了 = 玩家充值地址全废)。
 * 所以回退删掉了:**加密只认 `CUSTODY_ENC_KEY`,缺了直接抛。**
 *
 * ── 轮换密钥的正确顺序 ────────────────────────────────────────────────────
 *   1. `CUSTODY_ENC_KEY_OLD` = 当前的 `CUSTODY_ENC_KEY`
 *   2. `CUSTODY_ENC_KEY` = 新值
 *   3. `npm run secrets:reencrypt`(先看 dry-run,再 `--apply`)
 *   4. 确认零残留后撤掉 `CUSTODY_ENC_KEY_OLD`
 * 版本前缀让第 3 步能数出「还剩几条没迁」—— 换钥因此是可分批、可验证的迁移,
 * 而不是一次性豪赌。
 */

/**
 * 加密用的密钥。**没有回退** —— 缺了就抛,绝不悄悄换一把。
 *
 * 报错刻意**不点名某一个消费方**:上一版写死「无法加密**托管**密钥」,
 * 而托管只是六个消费方之一。2026-08-31 一次 CI 失败正是 LLM 那条路缺密钥,
 * 报错却指向托管,排查白绕了一圈。
 */
function encKey(): Buffer {
  const secret = process.env.CUSTODY_ENC_KEY;
  if (!secret) {
    throw new Error(
      'CUSTODY_ENC_KEY 未配置 —— 收款 xpub / 邮箱密码 / 客服与 LLM 密钥都无法加密入库。'
      + '请在部署环境里配置(任意足够长的随机字符串即可);不要回退用 AUTH_SECRET,'
      + '那会让「更换 AUTH_SECRET」变成一个让所有密文永久解不开的动作。',
    );
  }
  return deriveKey(secret);
}

/**
 * 解 `v1:` 旧密文用的密钥。没轮换过时旧新同值,所以默认取 `CUSTODY_ENC_KEY`;
 * 轮换期间由 `CUSTODY_ENC_KEY_OLD` 显式指定。
 */
function legacyKey(): Buffer {
  const secret = process.env.CUSTODY_ENC_KEY_OLD || process.env.CUSTODY_ENC_KEY;
  if (!secret) {
    throw new Error(
      '遇到 v1 旧密文,但 CUSTODY_ENC_KEY_OLD / CUSTODY_ENC_KEY 都没配,解不开。'
      + '轮换密钥要先把 CUSTODY_ENC_KEY_OLD 设成旧值,再跑 npm run secrets:reencrypt。',
    );
  }
  return deriveKey(secret);
}

export function encryptSecret(plain: string): string {
  return encryptWith(encKey(), plain);
}

export function decryptSecret(blob: string): string {
  const ver = versionOf(blob);
  // 认不出的版本**直接抛**,不许挨个钥匙猜着试 ——
  // 猜的话「钥匙配错了」会表现成「密文损坏」,把排查带去完全错误的方向。
  if (!ver) throw new Error('密文格式错误(不是本模块产出的密文)');
  return decryptWith(ver === CURRENT_VERSION ? encKey() : legacyKey(), blob);
}
