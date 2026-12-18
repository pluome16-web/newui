/**
 * 「库里的密文现在还解不解得开」的**判定口径**。无 IO,可直接喂数据跑。
 *
 * ── 为什么需要这条自检(2026-08-31 拆密钥雷时暴露的根本缺口)────────────
 * 那次实测发现生产有 6 条密文用当前密钥**一条都解不开** —— 收款 xpub、SMTP 密码、
 * 客服与 LLM 密钥全在里面。而它是**怎么被发现的**才是重点:
 * **靠一次顺手做的清点,不是靠任何守卫。**
 *
 * 这类数据有个共同特征:**解不开就等于丢了**,而且失败**完全静默** ——
 * 没有告警、没有红页,要等到有人碰托管 / 发信 / 客服 / AI 才显形,
 * 而那时往往已经过去很久(那 6 条至少在一次 `AUTH_SECRET` 轮换之后就废了,
 * 期间没有任何人知道)。
 *
 * 所以判据是:**凡是「解不开就等于丢了」的数据,要有东西定期回答
 * 「现在还解得开吗」,而不是等人想起来跑一次脚本。**
 *
 * ── 两个方向都要守 ────────────────────────────────────────────────────────
 * · 解不开的**必须**报;
 * · **正常的绝不许报** —— 一页里只要有一行永远亮着,整页就没人看了,
 *   真信号会被埋在里面(这是 `cronDegraded` 那一轮已经付过学费的教训)。
 */

export interface SecretScan {
  /** 扫到的密文条数(两代都算) */
  checked: number;
  /** 其中**解不开**的条数 */
  unreadable: number;
  /** 解不开的都落在哪些租户上(用于文案,去重后传入) */
  tenants: string[];
}

export interface SecretHealthNotice {
  level: 'danger';
  title: string;
  detail: string;
}

/**
 * 该不该报警。**返回 null = 不报**。
 *
 * 只有一档 `danger`,没有中间档:密文解不开不存在「有点问题」——
 * 它要么读得出来,要么那个值已经废了、必须有人去重填。
 */
export function secretHealthNotice(scan: SecretScan): SecretHealthNotice | null {
  if (scan.unreadable <= 0) return null;
  const who = scan.tenants.length ? `(${scan.tenants.join('、')})` : '';
  return {
    level: 'danger',
    title: `有 ${scan.unreadable} 条加密配置读不出来${who}`,
    detail: `本实例存了 ${scan.checked} 条加密配置,其中 ${scan.unreadable} 条用当前 `
      + 'CUSTODY_ENC_KEY 解不开 —— 说明加密密钥被换过,或这批数据来自别的环境。'
      + '这些值已经废了,必须在后台重新填一遍(收款 xpub / 邮箱密码 / 客服与 LLM 密钥)。'
      + '收款 xpub 读不出来时,新玩家申请充值地址会失败。'
      + '排查用 npm run secrets:reencrypt(只看不写)可以列出具体是哪几项。',
  };
}

/** 扫描面为空时的口径:**没有密文不是问题**,别报。 */
export function isSecretScanEmpty(scan: SecretScan): boolean {
  return scan.checked === 0;
}
