/**
 * 「本实例取不取得到客户端 IP」的**判定口径**(纯函数,无 IO)。
 *
 * ── 为什么需要这条自检(2026-08-30 用户模块盘点)────────────────────────────
 * 取 IP 的函数在没开 `TRUSTED_PROXY` 时只读 `x-real-ip` 这一个头,
 * 而 Fly 默认发的是 `Fly-Client-IP` 与 `X-Forwarded-For`,**不发 `x-real-ip`**。
 * 一格配置漏了,同时有三样东西静默失真:
 *   · **限流** —— 改造前所有人共用一个 `'unknown'` 桶,等于「全站每 5 分钟只能登录 10 次」;
 *     改造后(`ipRateLimit`)是这道闸整个跳过,不再拖垮全站,但**也就没有 IP 维度的防护了**;
 *   · **多账号风控** —— 会话的来源 IP 全站同一个值,IP 聚簇找不出任何关联账户;
 *   · **玩家归属地** —— 全平台被判成同一个国家,价值分与市场分布报表跟着错。
 *
 * ── 判据为什么用「实测」而不是查环境变量 ──────────────────────────────────
 * `TRUSTED_PROXY=1` 只说明"我方打算信 XFF",不说明**头真的来了**;
 * 反过来没开这个开关也可能有反代在发 `x-real-ip`。env 回答不了这个问题。
 * 所以判据落在**已经发生的事**上:最近这段时间新建的会话里,有多少条根本没记下 IP。
 * 这条自检对自托管实例同样有效 —— 它们前面不一定有反代,而这恰恰是最需要被告知的那类。
 *
 * ⚠️ **样本不足时必须闭嘴**(而不是报警):新装的实例、刚重启的测试库,
 * 会话表里可能一条都没有。零样本时喊「取不到 IP」是纯误报,
 * 而本仓库最怕的就是一条永远挂着的黄 —— 一页里只要有一条永远黄的,整页就没人看了。
 */

/** 判定要看多少条最近会话。太少会被个别异常请求带偏,太多会把很久以前的配置错误一直算进来。 */
export const IP_SAMPLE_SIZE = 200;

/** 少于这个条数就不下结论(样本不足 ≠ 有问题)。 */
export const IP_SAMPLE_MIN = 10;

/**
 * 只看最近这么多天的会话。**2026-08-31 补,由一次真实的"配好了黄灯还在"反推。**
 *
 * 原来是「最近 200 条」,不限时间 —— 于是配置修好之后,那 200 条**改配置之前**建的会话
 * 仍然全是空 IP,判定照旧 `all-missing`,黄灯继续挂着。要清掉它得攒够新的登录,
 * 而取样的是**玩家会话**(`Session`),后台运营登录进的是 `OperatorSession`、不算数 ——
 * 也就是说运营改完配置、刷新页面、看到黄灯还在,而他做什么都不会让它消失。
 *
 * 加一个时间窗之后,历史行最多再影响 7 天;演示实例通常一周内不足 10 次玩家登录,
 * 会落到「样本不足」而闭嘴 —— 这正是本文件开头那条「宁可闭嘴也不要一条永远挂着的黄」。
 */
export const IP_SAMPLE_WINDOW_DAYS = 7;

export interface IpHealthVerdict {
  /** true = 该报警。false 有两种原因:样本不够,或者一切正常。 */
  degraded: boolean;
  /**
   * 给页面看的原因(degraded 为 false 时也填,便于排查时知道它为什么没报)。
   *
   * `all-missing` 是**会话样本自己的**结论;当前请求取得到 IP 时它会被
   * `ipHealthFromRequest` 改判成 `writes-missing` —— 两者要报的不是同一件事,
   * 标题也不一样(见 `ipHealthTitle`)。
   */
  reason: 'ok' | 'insufficient-sample' | 'all-missing' | 'current-request-missing' | 'writes-missing';
  sampled: number;
  missing: number;
}

/**
 * **当前这次请求自己有没有客户端 IP**(2026-08-31 补,由一次实测反推)。
 *
 * 只看会话样本有两个盲区,而它们**同时**发生时这条提醒永远不出现:
 * ① 玩家登录本来就少(演示/早期租户),`sampled < 10` → 判「样本不足」,静默;
 * ② 历史上只要有过**一条**带 IP 的会话(某次带头的请求、E2E、导入的数据),
 *    `missing >= sampled` 就不成立 → 判「正常」,静默。
 * 2026-08-31 实测:生产确实没配 `TRUSTED_PROXY`、页面上确实没有这条提醒 ——
 * 也就是说这个自检当时并没有在工作,而它存在的全部意义就是让人知道这件事。
 *
 * 而"这台实例看不看得见客户端 IP"**根本不用等登录**:渲染服务状况页的那次请求
 * 本身就是一次真实的入站请求,它取不到 IP,就已经证明取不到。
 * 这条判据零样本、当场成立,且不会被历史数据稀释。
 */
export function ipHealthFromRequest(currentRequestIp: string | null, sample: IpHealthVerdict): IpHealthVerdict {
  if (!currentRequestIp) {
    return { degraded: true, reason: 'current-request-missing', sampled: sample.sampled, missing: sample.missing };
  }
  // 当前请求**取得到** IP —— 「本实例拿不到客户端 IP」这句话现在是**假的**,不许再说。
  // 2026-08-31 实撞:运营按提示配好 `TRUSTED_PROXY=1` 之后黄灯还在,而标题仍写着
  // 「本实例取不到客户端 IP」—— 他能做的每一件事都做了,页面还在说他没做。
  // 会话样本此时只能说明**写入侧**或**历史**的问题,是另一件事,换个说法。
  if (sample.reason === 'all-missing') {
    return { ...sample, reason: 'writes-missing' };
  }
  return sample;
}

/**
 * 提醒的标题。**不许写死在调用方** —— 两个分支说的不是同一件事,
 * 而写死那一句会在配置修好之后变成一句假话(2026-08-31 实撞,见上)。
 */
export function ipHealthTitle(v: IpHealthVerdict): string {
  return v.reason === 'writes-missing' ? '最近的登录没有记下来源 IP' : '本实例取不到客户端 IP';
}

/**
 * @param sampled 最近取样的会话条数
 * @param missing 其中 `ip` 为空的条数
 *
 * **只在「一条都没记下 IP」时报警**,不按比例。部分为空是正常的:
 * 内网健康检查、少数客户端、以及历史上就为空的老行都会贡献个位数的缺失,
 * 按比例设阈值只会引出一个「多少算多」的争论,而那个阈值没有任何依据。
 * 而配置真的漏了时,表现是**干净利落的 100%** —— 这个信号不需要阈值就分得出来。
 */
export function ipHealthVerdict(sampled: number, missing: number): IpHealthVerdict {
  if (sampled < IP_SAMPLE_MIN) return { degraded: false, reason: 'insufficient-sample', sampled, missing };
  if (missing >= sampled) return { degraded: true, reason: 'all-missing', sampled, missing };
  return { degraded: false, reason: 'ok', sampled, missing };
}

/** 页面上那条提醒的正文。**不是 markdown** —— 写 `**` 会显示成字面星号(本仓库栽过)。 */
export function ipHealthDetail(v: IpHealthVerdict): string {
  const harm = '受影响的有三样,而且都不会报错:按 IP 的限流整条跳过(登录、注册、找回密码失去这一层防护)、'
    + '多账号风控的 IP 聚簇找不出关联账户、玩家归属地全部为空(价值分与市场分布报表跟着错)。';
  // 「刚配好但黄灯还在」这一档要**明说它不是配置没生效**,否则运营会去反复改一个已经对了的开关。
  if (v.reason === 'writes-missing') {
    return `本实例现在取得到客户端 IP(打开本页的这次请求就取到了),但最近 ${IP_SAMPLE_WINDOW_DAYS} 天里的 `
      + `${v.sampled} 次玩家登录一条都没记下来源 IP。`
      + '最常见的原因是你刚刚才把 TRUSTED_PROXY 配上 —— 这些是改之前的旧记录,'
      + '下一次有玩家登录之后这条提醒就会自己消失,不用再动配置。'
      + `若改完配置已经过了 ${IP_SAMPLE_WINDOW_DAYS} 天、玩家也在登录而这条还在,那就是写入侧漏了,要查会话创建那一段。`;
  }
  const lead = v.reason === 'current-request-missing'
    ? '打开本页的这次请求就取不到来源 IP,说明本实例拿不到客户端 IP。'
    : `最近 ${v.sampled} 次登录一条都没有记下来源 IP,说明本实例拿不到客户端 IP。`;
  return lead + harm
    + '处理:如果本实例前面有 CDN 或反向代理,设 TRUSTED_PROXY=1 后重启 —— Fly 上写进 fly.toml 的 [env](它不是密钥,放 secrets 里没人看得见),自托管写自己的 .env;'
    + '如果没有反代,让它直接把 x-real-ip 传进来。改完回到本页,再有玩家登录之后这条会自己消失。';
}

/**
 * 「跑在 Fly 上,却没收到 `Fly-Client-IP`」这条提醒的文案。
 *
 * 2026-09-05 修「来源 IP 恒等于站点自己的地址」时,整条链上唯一没能当场实测的假设就是
 * **「Fly 一定会发 `Fly-Client-IP`」**(手上的观测口只看得见解析出来的结果,看不见原始头)。
 * 本仓库为「把一句没验证过的话写进注释/守卫」栽过不止一次 —— 所以这条假设不写注释,
 * **接到自检上让它自己在生产里说话**:头真的来了,这条永远不出现;没来,当场黄灯。
 *
 * 判据不是 markdown(写 `**` 会显示成字面星号,本仓库栽过)。
 */
export const FLY_CLIENT_IP_TITLE = '本实例没收到 Fly-Client-IP';

export function flyClientIpDetail(resolvedFrom: string): string {
  return '本实例跑在 Fly 上(进程里有 FLY_APP_NAME),但这次请求没有带 Fly-Client-IP 头,'
    + `来源 IP 是从 ${resolvedFrom} 退而求其次解析出来的。`
    + 'Fly 追加在 X-Forwarded-For 最右的是本站自己的公网地址,不是访客地址 —— '
    + '所以少了这个头之后,解析出来的来源 IP 有可能是调用方自己写进请求头的那一项(可伪造)。'
    + '受影响的是按 IP 的限流分桶、多账号风控的 IP 聚簇、玩家归属地,以及游戏方回调的入站白名单。'
    + '处理:确认站点流量确实经 fly-proxy 进来(而不是绕过它直连机器);'
    + '若前面还叠了别的 CDN,要让它透传 Fly-Client-IP。资金侧的主闸是回调 HMAC 签名,不受本条影响。';
}
