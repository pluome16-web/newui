// 异地 / 新设备登录提醒的**判定口径**(无 IO,可直接喂数据跑)。PRD `docs/prd/2026-08-06-login-alert.md`。
//
// ── 为什么单独成层 ────────────────────────────────────────────────────────
// 与 `cashbackPeriods` / `analyticsSpec` / `approvalSpec` 同一模式:判定抽成纯函数,
// 断言写在**行为**上,而不是 grep 源码里出现过某个符号(纪律 ②ˣ)。
//
// ── 这一层真正要防的东西 ──────────────────────────────────────────────────
// 不是「判不出新设备」,而是**判出太多新设备**。
// 提醒一旦变成每天都来的东西,玩家就不看了 —— 真被盗那次的那条也不会被看,
// 功能等于没做,还多发了几万封邮件。所以这里的每一处「放宽」都是有意的:
//   · UA 只取大版本号 —— 否则 Chrome 每四周升一次,全站玩家每月被提醒一轮;
//   · IP 不进设备指纹 —— 否则从家里 WiFi 切到 4G 就是「新设备」,通勤路上能触发三四条;
//   · 滚动 24 小时上限 —— 兜住上面两条没兜住的抖动。
//
// 代价(接受并写明):同型号同浏览器的两台设备判成同一台(漏报)。
// 这是「不加前端指纹」的必然代价,是产品决定,不是缺陷。

import { createHash } from 'node:crypto';
import { androidModelName } from './androidModelNames';
import {
  KNOWN_WINDOW_DAYS_DEFAULT, ALERT_MAX_PER_DAY_DEFAULT,
  LOGIN_EVENT_RETENTION_DAYS_DEFAULT, ALERT_WINDOW_MS,
  LOGIN_ALERT_DEFAULTS, type LoginAlertConfig,
} from './loginAlertSpec';

// 常量与配置形状住在 `loginAlertSpec.ts`(零依赖叶子)—— 本文件依赖 `node:crypto`,
// 进不了客户端包,而后台表单要共用这份默认值。原样再导出,既有引用点不用动。
export type { LoginAlertConfig };
export {
  KNOWN_WINDOW_DAYS_DEFAULT, ALERT_MAX_PER_DAY_DEFAULT,
  LOGIN_EVENT_RETENTION_DAYS_DEFAULT, ALERT_WINDOW_MS, LOGIN_ALERT_DEFAULTS,
};

/**
 * 解析 `tenant.config.loginAlert`。**放在纯函数层是有意的** ——
 * 配置解析写在服务层的话,只能靠 grep 源码证明「这个键真的有人读」,
 * 而 grep 证明不了它此刻指的是什么(纪律 ②ˣ)。放在这里就能喂真实形状进去跑。
 *
 * 三条容错口径,都是「填错不该变成静默停发」:
 * · 整个键缺失 → 全默认(存量租户没有这个键,不能因此关掉提醒);
 * · 单个字段类型不对 → 该字段取默认,其余照读;
 * · 窗口/保留期填 0 或负数 → 取默认(它们没有"关闭"语义,0 天窗口 = 每次登录都是新设备)。
 *   **只有 `maxPerDay` 的 0 是有意义的**(= 不限),所以它单独处理。
 */
export function loginAlertConfig(raw: unknown): LoginAlertConfig {
  const c = (raw && typeof raw === 'object' ? (raw as Record<string, unknown>).loginAlert : null) as
    Record<string, unknown> | null | undefined;
  const D = LOGIN_ALERT_DEFAULTS;
  if (!c || typeof c !== 'object') return { ...D };

  const posOr = (v: unknown, d: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : d;

  return {
    enabled: typeof c.enabled === 'boolean' ? c.enabled : D.enabled,
    // 0 = 不限,是合法值,所以不能用 posOr
    maxPerDay: typeof c.maxPerDay === 'number' && Number.isFinite(c.maxPerDay) && c.maxPerDay >= 0
      ? Math.floor(c.maxPerDay) : D.maxPerDay,
    knownWindowDays: posOr(c.knownWindowDays, D.knownWindowDays),
    retentionDays: posOr(c.retentionDays, D.retentionDays),
  };
}

// ── UA 归一化 ──────────────────────────────────────────────────────────────

export interface DeviceIdentity {
  /** 稳定指纹:同一台设备在浏览器小版本升级后仍然相同 */
  hash: string;
  /** 给人看的标签,如「Chrome · Windows」 */
  label: string;
  /** 认不出来 —— 仍然参与判定(认不出正好是接管者的形态),只是标签退化 */
  unknown: boolean;
}

/** 顺序有讲究:Edge/Opera 的 UA 里也含 "Chrome",必须先匹配更具体的。 */
const BROWSERS: { re: RegExp; name: string }[] = [
  { re: /\bEdgA?\/(\d+)/, name: 'Edge' },
  { re: /\bOPR\/(\d+)/, name: 'Opera' },
  { re: /\bSamsungBrowser\/(\d+)/, name: '三星浏览器' },
  { re: /\bFirefox\/(\d+)/, name: 'Firefox' },
  { re: /\bChrome\/(\d+)/, name: 'Chrome' },
  // Safari 的版本在 Version/ 里,Safari/ 后面跟的是 WebKit 构建号 —— 用后者会每次都变
  { re: /\bVersion\/(\d+)[\d.]*\s+(?:Mobile\/\S+\s+)?Safari\//, name: 'Safari' },
];

const PLATFORMS: { re: RegExp; name: string }[] = [
  { re: /\bAndroid\b/, name: 'Android' },
  { re: /\b(iPhone|iPad|iPod)\b/, name: 'iOS' },
  { re: /\b(Windows NT|Windows)\b/, name: 'Windows' },
  { re: /\b(Mac OS X|Macintosh)\b/, name: 'macOS' },
  { re: /\b(CrOS)\b/, name: 'ChromeOS' },
  { re: /\bLinux\b/, name: 'Linux' },
];

function sha(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 32);
}

/**
 * UA → 设备身份。
 *
 * **只取大版本号**是这个函数存在的全部理由。`Chrome/128.0.6613.120` 里
 * 只有 `128` 进指纹 —— 后面三段每周都在变,进了指纹就等于每周一个新设备。
 * 大版本约四周一变,那时提醒一次是可接受的(玩家确实"换"了浏览器)。
 */
export function deviceIdentity(rawUa: string | null | undefined): DeviceIdentity {
  const ua = (rawUa ?? '').trim();
  if (!ua) {
    // 空 UA 也要有稳定指纹 —— 一律归到同一个"空"设备上,而不是每次算出不同的值。
    return { hash: sha('ua:empty'), label: '未知设备', unknown: true };
  }

  let browser: string | null = null;
  let major: string | null = null;
  for (const b of BROWSERS) {
    const m = ua.match(b.re);
    if (m) { browser = b.name; major = m[1]; break; }
  }

  let platform: string | null = null;
  for (const p of PLATFORMS) {
    if (p.re.test(ua)) { platform = p.name; break; }
  }

  if (!browser && !platform) {
    // 完全认不出:退回整串 UA 的哈希。**不跳过判定** —— 认不出的 UA 正是要看的那一类。
    return { hash: sha(`ua:raw:${ua}`), label: '未知设备', unknown: true };
  }

  const b = browser ?? '其他浏览器';
  const p = platform ?? '未知系统';
  return {
    hash: sha(`ua:${b}/${major ?? '-'}|${p}`),
    label: `${b} · ${p}`,
    unknown: false,
  };
}

// ── IP 脱敏 ────────────────────────────────────────────────────────────────

/**
 * 存进 `LoginEvent.ipMasked` 的形态。
 *
 * ⚠️ **勘误(2026-09-06,PO 拍板)**:本行原写「完整 IP 一律不落库」——**那个口径已被推翻**,
 * 完整值现在落 `LoginEvent.ip`(理由与隐私边界见 schema 注释与 `docs/compliance.md`)。
 * 本函数**照旧存在、行为一个字节没变**,它现在服务两处:① 与完整值并存的那一列 `ipMasked`;
 * ② **玩家侧的在线会话**(`api/account/sessions`)—— 那条路径仍然只给脱敏值,
 * `test/loginAlert.test.ts` 有一条反向断言钉着「完整 IP 不许从那里透出去」,别顺手拆了。
 *
 * v4 抹掉末段(`203.0.113.7` → `203.0.113.*`),v6 只留前 48 位(前三组)。
 * 认不出的形状返回 null —— 宁可不存,也不要把一段没看懂的东西原样落库。
 */
export function maskIp(raw: string | null | undefined): string | null {
  const ip = (raw ?? '').trim();
  if (!ip) return null;

  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const parts = [v4[1], v4[2], v4[3], v4[4]].map(Number);
    if (parts.some((n) => n > 255)) return null;
    return `${parts[0]}.${parts[1]}.${parts[2]}.*`;
  }

  if (ip.includes(':')) {
    // 不做完整 v6 解析:取冒号分段的前三组就够定位到一个网段
    const groups = ip.toLowerCase().split(':').filter((g) => g !== '');
    if (groups.length === 0) return null;
    if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
    return `${groups.slice(0, 3).join(':')}::*`;
  }

  return null;
}

// ── 判定 ───────────────────────────────────────────────────────────────────

export interface KnownSet {
  /** 该玩家近 N 天出现过的设备指纹 */
  devices: Set<string>;
  /** 该玩家近 N 天出现过的国家码(解析不出的那些不进这个集合) */
  countries: Set<string>;
}

export type LoginVerdict =
  /** 第一次为这个玩家做判定:静默建基线,不提醒 */
  | { kind: 'baseline'; newDevice: false; newCountry: false }
  /** 都认识:落一行,不提醒 */
  | { kind: 'known'; newDevice: false; newCountry: false }
  /** 命中了至少一项:该发提醒(还要再过降噪闸) */
  | { kind: 'alert'; newDevice: boolean; newCountry: boolean };

/**
 * 判「这次登录要不要提醒」。
 *
 * 三条口径都在这里,别在调用点重复:
 * ① **已知集合为空 = 从没判定过** → `baseline`。这是冷启动,不是「什么都不认识」。
 *    调用方在此之前会把该玩家当前有效的 `Session` 行喂进来当种子(见 `loginAlert.recordLogin`),
 *    所以老玩家上线后第一次登录落在这一支,**不会触发全站提醒风暴**。
 * ② `country == null`(解析不出)→ **地理维度整个不参与**,既不算新也不算已知。
 *    地理是增强不是闸,与 `geoip.ts` 全链路 fail-open 同口径。
 * ③ 两个维度**独立**,任一命中就提醒;都命中也只提醒一次,文案里两件事都写。
 */
export function loginVerdict(args: {
  known: KnownSet;
  deviceHash: string;
  country: string | null;
}): LoginVerdict {
  const { known, deviceHash, country } = args;

  // 冷启动:集合两边都空 = 这个玩家从没被判定过(也没有可用的会话种子)
  if (known.devices.size === 0 && known.countries.size === 0) {
    return { kind: 'baseline', newDevice: false, newCountry: false };
  }

  // **冷启动要逐维度判,不能只判全局**(2026-08-06 E2E 实撞)。
  //
  // 撞到的形态:老玩家有会话种子(设备维度有基线),但 `User.country` / `lastCountry`
  // 都是 null —— 地理数据集是 2026-08-01 才加的,在那之前注册、之后没登录过的人
  // 这两列就是空的,私网/未收录段解析不出的人也是空的。
  // 于是「设备集合非空」让判定跳过了全局冷启动分支,而空的国家集合让**每一个国家
  // 都算「新地点」** —— 那些人上线后第一次登录全部收到「异地登录提醒」。
  //
  // 这正是种子机制要防的提醒风暴,只是换了一个维度出现。
  // 判据:**某个维度没有任何基线时,那个维度就不该开口说话** ——
  // 「没见过」不等于「变了」,前者是无知,后者是判断。
  const newDevice = known.devices.size > 0 && !known.devices.has(deviceHash);
  // 解析不出国家 → 不参与判定。**不能写成 `!known.countries.has(country)`**:
  // null 永远不在集合里,那样每一次解析失败都会误报「新地点」。
  const newCountry = country != null && known.countries.size > 0 && !known.countries.has(country);

  if (!newDevice && !newCountry) return { kind: 'known', newDevice: false, newCountry: false };
  return { kind: 'alert', newDevice, newCountry };
}

// ── 降噪闸 ─────────────────────────────────────────────────────────────────

export interface QuotaVerdict {
  ok: boolean;
  /** 拒绝时给运维/日志看的一句话。玩家看不到 —— 给玩家发「我们没给你发提醒」是自相矛盾的 */
  reason?: string;
}

/**
 * 滚动 24 小时内已经发了 `sentInWindow` 条,还能不能再发。
 *
 * `max = 0` 是**不限**(与提现限额等既有配置项同口径:0 = 不设限,不是"一条都不发")。
 * 负数/NaN 一律当不限 —— 配置面填错不该变成静默停发。
 */
export function alertQuotaVerdict(sentInWindow: number, max: number): QuotaVerdict {
  if (!Number.isFinite(max) || max <= 0) return { ok: true };
  if (sentInWindow < max) return { ok: true };
  return { ok: false, reason: `24 小时内已发出 ${sentInWindow} 条登录提醒,达到上限 ${max},本次只记录不发信` };
}

// ── 文案 ───────────────────────────────────────────────────────────────────

/** 标题按命中的维度变 —— 玩家扫一眼标题就知道是哪种情况。 */
export function alertTitle(v: { newDevice: boolean; newCountry: boolean }): string {
  if (v.newDevice && v.newCountry) return '异地新设备登录提醒';
  if (v.newCountry) return '异地登录提醒';
  return '新设备登录提醒';
}

/**
 * 提醒正文。
 *
 * **红线:不写 IP、不写完整 UA。** 玩家看不懂,而这两样都是把「我们记录了什么」
 * 暴露给可能已经在读这封信的接管者。国家 + 设备标签足够定位「是不是我」。
 *
 * `emailHint` 只在玩家**没有已验证邮箱**时给 true:这是整个功能里唯一能提高它自身
 * 覆盖率的东西 —— 提醒只有走出被接管的账号才算数,而走出去的唯一通道就是已验证邮箱。
 * 玩家看到这条提醒的时刻,正是他最愿意去绑邮箱的时刻。
 */
export function alertBody(args: {
  whenText: string;
  countryName: string | null;
  deviceLabel: string;
  newDevice: boolean;
  newCountry: boolean;
  emailHint: boolean;
}): string {
  const lines = [`你的账号在 ${args.whenText} 有一次登录:`];
  lines.push(`· 地点:${args.countryName ?? '未知'}${args.newCountry ? '(首次)' : ''}`);
  lines.push(`· 设备:${args.deviceLabel}${args.newDevice ? '(首次)' : ''}`);
  lines.push('');
  lines.push('是你本人的话,忽略这条消息即可。');
  lines.push('不是你的话,请立刻修改密码,并联系客服。');
  if (args.emailHint) {
    lines.push('');
    lines.push('建议去「安全中心」绑定并验证一个邮箱 —— 这样下次有异常登录,我们能发到你邮箱里,而不是只发在这个账号里面。');
  }
  return lines.join('\n');
}

// ── 国家码 → 中文名 ────────────────────────────────────────────────────────

/**
 * 只覆盖这门生意里真正会出现的那些 + 常见来源国。查不到就原样显示国家码 ——
 * 显示 `KZ` 比显示「未知」有用得多(玩家至少能查),而硬凑一张 251 国的表是维护负担。
 */
const COUNTRY_NAMES: Record<string, string> = {
  CN: '中国', HK: '中国香港', TW: '中国台湾', MO: '中国澳门',
  VN: '越南', TH: '泰国', PH: '菲律宾', MY: '马来西亚', SG: '新加坡', ID: '印尼',
  KH: '柬埔寨', MM: '缅甸', LA: '老挝', IN: '印度', BD: '孟加拉国', PK: '巴基斯坦',
  JP: '日本', KR: '韩国', RU: '俄罗斯', TR: '土耳其', AE: '阿联酋',
  US: '美国', CA: '加拿大', BR: '巴西', MX: '墨西哥',
  GB: '英国', DE: '德国', FR: '法国', NL: '荷兰', ES: '西班牙', IT: '意大利',
  AU: '澳大利亚', NZ: '新西兰', ZA: '南非', NG: '尼日利亚',
};

export function countryName(code: string | null | undefined): string | null {
  const c = (code ?? '').trim().toUpperCase();
  if (!c) return null;
  return COUNTRY_NAMES[c] ?? c;
}

// ── 机器型号(2026-09-14,PO 要求注单页显示「电脑或手机型号」)────────────────
//
// ⚠️ **先说三类设备各能做到什么,别指望它们一样** —— 这是浏览器决定的,不是解析能补的:
//
// | 设备        | 型号拿得到吗 | 能给出的最好结果                    |
// |------------|------------|-----------------------------------|
// | 安卓手机     | ✅ 拿得到    | UA 里就带机型码(`SM-S911B`)        |
// | iPhone/iPad | ❌ 拿不到    | 苹果把型号从 UA 抹掉了,**所有 iPhone 都只报 `iPhone`** |
// | 电脑        | ❌ 没这个字段 | 浏览器根本不上报机器型号              |
//
// 所以这一层的产出是**分档的**,而不是「型号」这一个值。页面要照实说,
// 不许把「iOS · Safari」写成型号 —— 那会让风控以为两台不同的 iPhone 是同一台。
//
// ── 为什么不改 `deviceIdentity` 而另写一个 ──────────────────────────────────
// 那个函数的 `hash` 是**登录提醒判「新设备」的指纹**(`loginAlert.ts:134`)。
// 往它的输入里加机型,等于让**每个安卓玩家换一台手机就多一个"新设备"**……
// 那是对的,但也让**同型号不同人**的指纹更细、提醒量变化不可预测,
// 而那个函数的文件头写着「这一层真正要防的东西:不是判不出新设备,而是判出太多」。
// **本层只做展示,不碰指纹** —— 两张正则表复用,判定各走各的。

/** 安卓 UA 里的机型码,如 `SM-S911B` / `Pixel 8 Pro`。拿不到返回 null。 */
export function androidModelCode(rawUa: string | null | undefined): string | null {
  const ua = typeof rawUa === 'string' ? rawUa.trim() : '';
  // 形状:`Linux; Android 13; SM-S911B Build/...` 或 `Linux; Android 14; Pixel 8)`
  // 机型段在「Android <版本>;」之后、到 ` Build/` 或 `)` 为止。
  const m = ua.match(/Android\s+[\d.]+;\s*([^;)]+?)(?:\s+Build\/|\)|;)/i);
  if (!m) return null;
  const code = m[1].trim();
  // 一些浏览器在这一段放 `K`(Chrome 110+ 的 UA 精简)或 `wv`(WebView)—— 那不是机型
  if (!code || code.length < 2 || /^(K|wv|Mobile|Tablet)$/i.test(code)) return null;
  return code.slice(0, 64);
}

/** 系统大版本,如 `Android 13` / `iOS 17` / `Windows 11` / `macOS 14`。拿不到返回 null。 */
export function osVersionLabel(rawUa: string | null | undefined): string | null {
  const ua = typeof rawUa === 'string' ? rawUa.trim() : '';
  let m = ua.match(/Android\s+([\d.]+)/i);
  if (m) return `Android ${m[1].split('.')[0]}`;
  m = ua.match(/(?:iPhone |CPU )OS (\d+)[_\d]*/i);
  if (m) return `iOS ${m[1]}`;
  m = ua.match(/Mac OS X (\d+)[_.](\d+)/i);
  // macOS 10.15 之后 Safari 永久上报 10_15_7,所以只说到大版本、不装作知道小版本
  if (m) return m[1] === '10' ? 'macOS 10.15+' : `macOS ${m[1]}`;
  m = ua.match(/Windows NT ([\d.]+)/i);
  if (m) {
    // ⚠️ **Windows 11 在 UA 里仍然自称 NT 10.0** —— 微软没有给它新的 NT 版本号。
    // 所以这里**不许写「Windows 10」**:那是一句会骗人的话,一半的机器其实是 11。
    // 想分开只能靠 Client Hints 的 `Sec-CH-UA-Platform-Version`(见 `deviceModelLabel`)。
    return m[1] === '10.0' ? 'Windows 10/11' : `Windows NT ${m[1]}`;
  }
  return null;
}

/** 这一格到底说得出多少 —— 页面据此决定措辞,不许把「说不出型号」画成型号。 */
export type DeviceModelKind =
  /** 拿到了真机型(安卓,或 Client Hints 给了 model)。 */
  | 'model'
  /** 只知道是什么类别的设备 + 系统 + 浏览器(iPhone / 电脑)。 */
  | 'category'
  /** 连 UA 都没有。 */
  | 'unknown';

export interface DeviceModel {
  kind: DeviceModelKind;
  /** 给人看的一行字。**已经是最终措辞**,页面直接显示,不再拼。 */
  label: string;
  /** 原始机型码(有才给),风控查案按它比对。 */
  modelCode: string | null;
}

/**
 * UA(+ 可选的 Client Hints)→ 给人看的设备一行字。
 *
 * 产出例:
 * · 安卓 `SM-S911B · Android 13 · Chrome`(第三步接了对照表后是「三星 Galaxy S23 · …」)
 * · iPhone `iPhone · iOS 17 · Safari`  ← **分不出是 12 还是 15,苹果不给**
 * · 电脑   `电脑 · Windows 10/11 · Chrome` ← **没有机器型号这回事**
 *
 * `hints` 是 Client Hints(第二步接的),没有就传空 —— **全部可选**,
 * 缺了只是少一点精度,绝不因此抛错或给出空字符串。
 */
export function deviceModelLabel(
  rawUa: string | null | undefined,
  hints?: { model?: string | null; platform?: string | null; platformVersion?: string | null },
): DeviceModel {
  // ⚠️ 入参声明是 string,但这条路跑在**玩家启动游戏**的链路上,
  // 上游是一个 HTTP 头(`headers().get(...)`)—— 类型系统管不到运行时真塞进来什么。
  // 非字符串一律当没有:炸在这里等于玩家打不开游戏(守卫喂了 `123` / `{}` 验过)。
  const ua = typeof rawUa === 'string' ? rawUa.trim() : '';
  const id = deviceIdentity(ua);
  if (!ua && !hints?.model && !hints?.platform) {
    return { kind: 'unknown', label: '未知设备', modelCode: null };
  }

  // 机型:Client Hints 优先(它是浏览器直接给的,比从 UA 里抠可靠),否则从 UA 取
  // ⚠️ **Client Hints 的值是带引号的结构化头**(`Sec-CH-UA-Model: "SM-A546E"`),
  // 不剥的话查表永远查不中(第一版就是这样,守卫当场逮到)。
  const rawModel = (hints?.model ?? '').replace(/"/g, '').trim() || androidModelCode(ua);
  // 系统版本:Client Hints 能分出 Windows 10 / 11,UA 分不出(见 `osVersionLabel`)。
  //
  // ⚠️ **但两者冲突时以 UA 为准**(2026-09-15 线上实撞:`Google Pixel 8 · macOS · Chrome`)。
  // Client Hints 描述的是**跑浏览器的那台机器**,UA 可以被改写成另一台 —— 最常见的是
  // 开发者工具的设备模拟(UA 换成 Pixel,而 hints 仍是宿主 Mac),代理/隐私插件也会。
  // 无条件让 hints 压过 UA 的结果是**一行自相矛盾的话**,而它比 `web` 更糟:
  // 看的人会信,风控会按一台不存在的机器去判。
  // 判据:两边都说得出系统时,取 UA 那一份;只有一边说得出就用那一边。
  const uaOs = osVersionLabel(ua);
  const hintOs = hintsOsLabel(hints);
  const os = pickOs(uaOs, hintOs);
  const browser = id.label.split(' · ')[0] || null;

  if (rawModel) {
    const pretty = androidModelName(rawModel);
    return {
      kind: 'model',
      label: [pretty, os, browser].filter(Boolean).join(' · '),
      modelCode: rawModel,
    };
  }

  // 拿不到型号:说清是哪一类设备,**不假装是型号**
  const category = /\biPad\b/i.test(ua) ? 'iPad'
    : /\biPhone\b/i.test(ua) ? 'iPhone'
    : /\bAndroid\b/i.test(ua) ? '安卓设备'
    : /\b(Windows|Mac OS X|Macintosh|CrOS|Linux)\b/i.test(ua) ? '电脑'
    : null;
  const parts = [category, os, browser].filter(Boolean);
  return {
    kind: parts.length ? 'category' : 'unknown',
    label: parts.length ? parts.join(' · ') : '未知设备',
    modelCode: null,
  };
}

/**
 * UA 与 Client Hints 都说得出系统时,选哪个。
 *
 * **同一家系统 → 用 hints**(它更细:能把 Windows 10 与 11 分开,而 UA 里两者一模一样)。
 * **不是同一家 → 用 UA**(见 `deviceModelLabel` 里那段:hints 说的是宿主机,UA 可能被改写;
 * 而我方其余判定、供应商拿到的 platform、玩家实际看到的画面,全都跟着 UA 走)。
 */
function pickOs(uaOs: string | null, hintOs: string | null): string | null {
  if (!hintOs) return uaOs;
  if (!uaOs) return hintOs;
  const family = (x: string) => x.split(/[\s\d]/)[0].toLowerCase();
  return family(uaOs) === family(hintOs) ? hintOs : uaOs;
}

/** Client Hints 给的系统名 + 大版本(`Windows` + `15.0.0` → `Windows 11`)。 */
function hintsOsLabel(h?: { platform?: string | null; platformVersion?: string | null }): string | null {
  const plat = (h?.platform ?? '').replace(/"/g, '').trim();
  if (!plat) return null;
  const major = Number((h?.platformVersion ?? '').replace(/"/g, '').split('.')[0]);
  // ⚠️ Windows 的 Client Hints 版本是**平台版本不是产品名**:13+ 才是 Win11(微软官方口径)。
  if (/^Windows$/i.test(plat) && Number.isFinite(major)) return major >= 13 ? 'Windows 11' : 'Windows 10';
  return Number.isFinite(major) && major > 0 ? `${plat} ${major}` : plat;
}
