/**
 * **安卓机型码 → 人话名**(2026-09-14,PO 要求注单页显示手机型号)。
 * 纯数据 + 一个查表函数,无 IO、无依赖。
 *
 * ── 为什么只收一小张表,而不是几千条的全量库 ────────────────────────────────
 * 全量机型库有数千条、每月都在长,而且**没有权威免费源** —— 抄一份进仓库,
 * 三个月后它就开始漏新机型,而漏的时候**没有任何信号**(页面照常显示一个机型码,
 * 没人知道那本该有个名字)。本仓库对「手抄的清单必然漂」有过明确教训。
 *
 * 所以这里的判据是:**认不出就原样显示机型码**(`SM-S911B`)。
 * 机型码本身就是可查的 —— 风控要认哪台机器,比对码比比对营销名更准
 * (营销名一名多码:Galaxy S23 在不同地区是 SM-S911B/U/N)。
 * 这张表的作用只是**让最常见的那些好读一点**,不是做一个机型数据库。
 *
 * ── 加新条目的规矩 ─────────────────────────────────────────────────────────
 * 只加**真的在本平台注单里出现过**的机型码(去 `ProviderTransaction.betDevice` 数一遍),
 * 不要凭想象往里塞。加的时候用**前缀**匹配(见 `androidModelName`):
 * 同一型号在各地区有不同后缀(`SM-S911B` / `SM-S911U`),前缀一条就够。
 */

/** 机型码前缀 → 人话名。**按前缀长的优先匹配**(见下方函数)。 */
export const ANDROID_MODEL_NAMES: Readonly<Record<string, string>> = {
  // 三星 Galaxy S 系(SM-S9xx = S23 代,SM-S92x = S24 代)
  'SM-S928': '三星 Galaxy S24 Ultra',
  'SM-S926': '三星 Galaxy S24+',
  'SM-S921': '三星 Galaxy S24',
  'SM-S918': '三星 Galaxy S23 Ultra',
  'SM-S916': '三星 Galaxy S23+',
  'SM-S911': '三星 Galaxy S23',
  'SM-S908': '三星 Galaxy S22 Ultra',
  'SM-S901': '三星 Galaxy S22',
  // 三星 A 系(走量机型,东南亚市场占比高)
  'SM-A556': '三星 Galaxy A55',
  'SM-A546': '三星 Galaxy A54',
  'SM-A356': '三星 Galaxy A35',
  'SM-A346': '三星 Galaxy A34',
  'SM-A155': '三星 Galaxy A15',
  // 谷歌 Pixel —— UA 里本来就是人话,原样保留(列出来是为了不被当成未知)
  'Pixel 9': 'Google Pixel 9',
  'Pixel 8': 'Google Pixel 8',
  'Pixel 7': 'Google Pixel 7',
  // 小米 / Redmi / POCO
  '2410DPN6CC': '小米 14T Pro',
  '23127PN0CC': '小米 14',
  '2311DRK48C': 'Redmi K70',
  '23021RAAEG': 'Redmi Note 12',
  // OPPO / vivo / realme(东南亚常见)
  'CPH2557': 'OPPO Reno 11',
  'CPH2451': 'OPPO Find X5 Pro',
  'V2309': 'vivo V29',
  'RMX3771': 'realme 11 Pro',
};

/**
 * 机型码 → 人话名。**认不出就原样返回机型码**,绝不返回「未知机型」——
 * 码本身是有用的信息,把它换成「未知」是**丢信息**。
 *
 * 按前缀匹配,**长前缀优先**:`SM-S918` 必须排在 `SM-S91` 之前被试到,
 * 否则 S23 Ultra 会被认成 S23(表里今天没有这种重叠,但加条目的人不会想到这件事)。
 */
export function androidModelName(code: string | null | undefined): string {
  const c = (code ?? '').trim();
  if (!c) return '';
  const keys = Object.keys(ANDROID_MODEL_NAMES).sort((a, b) => b.length - a.length);
  for (const k of keys) {
    if (c.toUpperCase().startsWith(k.toUpperCase())) return ANDROID_MODEL_NAMES[k];
  }
  return c;
}
