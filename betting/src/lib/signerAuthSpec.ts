/**
 * 「签名器认证失败」的**判定口径**(纯函数,无 IO,可直接喂数据跑)。
 *
 * ── 补的缺口(2026-09-01 用户实撞一小时)────────────────────────────────────
 * 租户后台把两种完全不同的情况显示成同一句话「签名器未在线」:
 *
 *   ① 租户**就是不跑**签名器(走人工打款)—— 正常,不用管
 *   ② 签名器**在跑,但密钥不对** —— 一分钟能修好的配置错
 *
 * 第二种当天的真实形态:`.env` 里是一个 8 位的旧串,后台配的是新的 32 位串,
 * 签名器**每 15 秒敲一次门、连敲一小时**,而平台侧显示的是「未在线」。
 * 排查最后是靠人工从签名器日志、数据库、链上三个方向对出来的 ——
 * **而平台在第一次 401 的那一秒就已经知道了**,它只是把这个信息丢掉了。
 *
 * 所以判据是:**「没人敲门」和「敲门但进不来」必须说成两句话。**
 */

/** 认证失败的原因。**两种都可修,但修法不同** —— 所以不能合并成一个。 */
export type SignerAuthFailReason =
  /** 后台压根没配 signer 密钥,而有人拿着某个值在敲 */
  | 'no_secret'
  /** 后台配了,但与来敲门的那个值对不上 */
  | 'mismatch';

export interface SignerAuthFail {
  /** 最近一次失败的时间(ISO) */
  at: string;
  /** 连续失败次数(成功一次就清零 —— 见 `clearSignerAuthFailure`) */
  count: number;
  reason: SignerAuthFailReason;
}

/**
 * 多久之内的失败才算「正在发生」。
 *
 * 签名器默认 15 秒一轮,10 分钟 = 连续失败约 40 次 —— 足够宽,不会因为
 * 一次网络抖动就报;也足够短,租户改完配置之后这条提示很快消失
 * (真正的清除靠成功认证时删记录,这个只是兜底:签名器被关掉之后不该还挂着提示)。
 */
export const SIGNER_FAIL_FRESH_MS = 10 * 60_000;

export function isFailFresh(fail: SignerAuthFail | null, now = Date.now()): boolean {
  if (!fail) return false;
  const t = Date.parse(fail.at);
  return Number.isFinite(t) && now - t <= SIGNER_FAIL_FRESH_MS;
}

/**
 * 签名器状态卡该说什么。**返回 null = 用调用方原来的文案**(在线 / 人工打款),
 * 非 null = 有一个「在敲门但进不来」的故障要说出来。
 *
 * 文案里**不带任何密钥内容,也不带指纹** —— 对着一个能被在线爆破的端点,
 * 任何「你猜得对不对」的反馈都是帮凶。只说「对不上」,以及去哪改。
 */
export function signerAuthNotice(
  fail: SignerAuthFail | null,
  now = Date.now(),
): { title: string; detail: string } | null {
  if (!isFailFresh(fail, now)) return null;
  const f = fail as SignerAuthFail;
  const mins = Math.max(1, Math.round((now - Date.parse(f.at)) / 60_000));
  const common = `(最近 ${mins} 分钟内已失败 ${f.count} 次)`;
  if (f.reason === 'no_secret') {
    return {
      title: '签名器在敲门,但后台还没配密钥',
      detail: `有进程在拉待打款单,而本租户的「signer 鉴权密钥」是空的${common}。`
        + '去「资金托管 → 提现」填上,并把同一个值填进签名器所在机器的 PAYOUT_SECRET。',
    };
  }
  return {
    title: '签名器在敲门,但密钥对不上',
    detail: `有进程在拉待打款单,但它给的密钥与后台配的不一致${common}。`
      + '两边必须是同一个值:后台在「资金托管 → 提现」,签名器在它所在机器的 PAYOUT_SECRET。'
      + '后台那个框只写不读,忘了就重新生成一个、两边都换。',
  };
}
