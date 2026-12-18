/**
 * 「这一项到底配在哪」的**判定口径**(纯函数,无 IO)。
 *
 * ── 为什么需要它(2026-08-31 用户提出后整体梳理)──────────────────────────
 * `deploymentConfig` 的 `where` 字段只有一个值,而**同一项在两种部署形态下落点不同**:
 *   · 中心托管(本项目的 Fly app `wcc`):非密钥在 `fly.toml` 的 `[env]`、密钥在 `fly secrets`、
 *     常驻进程是 `[processes]` 进程组(**随部署自动起,运维不用做任何事**);
 *   · 自托管实例:全都在服务器 `.env`,进程要自己挂守护。
 * 而清单一律写「服务器 .env」「npm run worker」—— 那是**自托管的视角**,
 * 而实际在跑的是中心托管那一套。
 *
 * 危害不是"标签不好看"。它已经兑现过一次:`TRUSTED_PROXY` 标着必配、清单说去 .env,
 * 运维在 Fly 上不知道该去哪,于是**一直没配**,而后果(限流跳过 / 风控聚簇失效 /
 * 归属地全空)三样都不报错。同形的还剩 `PLATFORM_ADMIN_HOST`(见 `CENTRAL_ENV_EXEMPT`)。
 *
 * ── 为什么落点是**算**出来的,不是填出来的 ────────────────────────────────
 * 给每项手填一个"Fly 上在哪"字段,就是又一处要靠人同步的事实 —— 本仓库反复栽在这上面。
 * `fly.toml` 就在仓库里,它**就是**那个事实:出现在 `[env]` 里就是在 `[env]` 里。
 * 所以这里只接收「fly.toml 的 [env] 键集合」,不接收任何人工登记的落点。
 * 与 `docs/deployment-config.gen.ts` 开头那句「可推导事实自动生成,别手写」同一条判据。
 */
import type { ConfigItem } from './deploymentConfig';

/** 部署形态。与 `deploymentMode.ts` 的 `DEPLOYMENT_MODE=instance` 同一个轴。 */
export type DeployMode = 'central' | 'instance';

export interface Landing {
  /** 给人看的落点。 */
  label: string;
  /**
   * 运维要不要**动手**。中心托管下进程组随部署自动起 —— 这一项为 false 时,
   * 清单不该再教他去跑一条命令(那正是当前 `proc.watch` 在做的事)。
   */
  manual: boolean;
}

/**
 * 解析 `fly.toml` 的 `[env]` 段里声明了哪些键。**只认段内、非注释的赋值行。**
 *
 * 注释行(`# FOO = "1"`)不算 —— 把注释掉的开关算成"已声明"正是这类清单最坏的错法:
 * 它会让守卫对一个实际没生效的配置放行。
 */
export function parseFlyEnvKeys(flyToml: string): Set<string> {
  const start = flyToml.indexOf('[env]');
  if (start < 0) return new Set();
  const rest = flyToml.slice(start + '[env]'.length);
  const end = rest.search(/\n\s*\[/);
  const body = end < 0 ? rest : rest.slice(0, end);
  return new Set([...body.matchAll(/^[ \t]*([A-Z][A-Z0-9_]*)[ \t]*=/gm)].map((m) => m[1]));
}

/**
 * 某一项在某个形态下的落点。
 *
 * `flyEnvKeys` **可以不传**:传了给精确落点(文档生成时读 `fly.toml`),
 * 不传给粗粒度但仍然正确的说法(后台页面 —— `fly.toml` 不在运行镜像里,
 * `Dockerfile` 没有拷它,运行时读不到)。**两种精度共用这一个函数**,
 * 分成两份实现的话它们会各自演化,而故障形态是"文档和页面说的不是一回事"。
 */
export function landingOf(item: ConfigItem, mode: DeployMode, flyEnvKeys?: ReadonlySet<string>): Landing {
  if (item.where === 'process') {
    if (mode === 'instance') return { label: '常驻进程(自己挂守护)', manual: true };
    // 中心托管:`fly.toml` 的 `[processes]` 进程组,随每次部署自动起停。
    if (item.instanceOnly) return { label: '不适用(中心托管无需上报)', manual: false };
    return { label: 'Fly 进程组(随部署自动起)', manual: false };
  }
  if (item.where !== 'env') {
    // 后台配置面在两种形态下是同一个地方 —— 它们本来就没有这个问题。
    return { label: WHERE_LABEL[item.where], manual: true };
  }
  if (mode === 'instance') return { label: '服务器 .env', manual: true };
  if (!flyEnvKeys) return { label: '实例环境变量', manual: true };
  if (flyEnvKeys.has(item.key)) return { label: 'fly.toml [env]', manual: true };
  if (item.secret) return { label: 'fly secrets', manual: true };
  return { label: 'fly.toml 未声明', manual: true };
}

/** `where` 的中文名(后台配置面那几档,两形态相同)。 */
const WHERE_LABEL: Record<ConfigItem['where'], string> = {
  env: '实例环境变量',
  'platform-admin': '平台后台',
  'tenant-admin': '租户后台',
  'tenant-host': '租户自有主机',
  process: '常驻进程',
};

/**
 * 文档里那一格:两形态相同就只写一个,不同才并列。
 *
 * 不同的时候**必须两个都写** —— 只写正在跑的那个(中心托管)会让自托管实例的运维
 * 照着做错;只写自托管那个正是本次要修的毛病。
 */
export function landingLabel(item: ConfigItem, flyEnvKeys?: ReadonlySet<string>): string {
  const c = landingOf(item, 'central', flyEnvKeys).label;
  const i = landingOf(item, 'instance', flyEnvKeys).label;
  return c === i ? c : `Fly:${c} · 自托管:${i}`;
}

/**
 * 中心托管下**允许没有仓库内可见来源**的必填非密钥项。
 *
 * ⚠️ 这不是"以后再说"的垃圾桶。每条必须回答两个问题:
 *   · `why`         —— 为什么现在不能配(**必须是前提不成立,不能是"还没顾上"**)
 *   · `unblockWhen` —— 什么条件成立时它就该被配上
 * 答不上第二个的,就不是例外,是待办 —— 待办不该藏在守卫的例外表里。
 */
export const CENTRAL_ENV_EXEMPT: Record<string, { why: string; unblockWhen: string }> = {
  PLATFORM_ADMIN_HOST: {
    // **前提不成立,不是没决定**(2026-08-31 查实):开启域名分离之后,平台后台走平台域名、
    // 每个租户走自己绑定的域名,**其余 host 一律没有后台**(`adminHost.ts` 判成 kind:'unknown')。
    // 而演示实例是裸 IP 单站点、6 个租户 0 个绑了域名 —— 现在设任何值,
    // 9 个租户侧操作员会当场全部登不进后台。开发不能替它填一个值。
    //
    // **不配的代价**:域名分离是第二层。主闸是身份层 —— 每个平台页面各自声明
    // `side: 'platform'`,租户操作员即使打开那个地址也会被弹回自己那侧,
    // 而"每页都声明了"由 `test/adminSides.test.ts` 钉着。所以今天不是洞,
    // 是"少了一层兜底":万一将来某个新页面漏了 side,没有域名分离就没有第二道拦。
    why: '域名分离的前提是每个租户各有域名;演示实例是裸 IP 单站点,现在开启会把 9 个租户侧操作员全部锁在门外',
    unblockWhen: '站点不再用裸 IP 访问(fly.toml 的 APP_URL 换成域名)——那一刻起前提成立,必须同时定下平台后台域名并给每个租户绑域名',
  },
};

/**
 * 「站点还在用裸 IP 访问吗」——`PLATFORM_ADMIN_HOST` 那条例外的**解除条件**,由 `fly.toml` 推导。
 *
 * ── 为什么把解除条件挂在 APP_URL 上 ────────────────────────────────────────
 * 本仓库的判据是「登记里写『下次必须做 X』等于没写 —— 要把 X 挂到那一刻**必然会被打开**
 * 的东西上」。这里那一刻就是**站点从裸 IP 换到域名**:`APP_URL` 决定发给浏览器的 Cookie
 * 属性,换域名时它**必须**跟着改(fly.toml 里就写着这句),所以那一步跑不掉。
 * 换完之后本函数返回 false,例外当场失效、守卫变红 —— 决定被逼到它真正该做的那一刻,
 * 而不是靠谁记得回来翻这张表。
 */
export function bareIpDeployment(flyToml: string): boolean {
  const m = /^\s*APP_URL\s*=\s*"([^"]*)"/m.exec(flyToml);
  if (!m) return false; // 读不出来就当"已有域名",宁可误红也不放过
  return /^https?:\/\/\d{1,3}(\.\d{1,3}){3}(:\d+)?\/?$/.test(m[1].trim());
}

/**
 * 中心托管下**没有可见来源**的必填非密钥项。
 *
 * 判据只问一件事:**运维在仓库里看得见它吗。** 不问"配了没有"——
 * 那是部署指南页读真实环境变量回答的,两个问题不要混。
 */
export function centralEnvGaps(items: readonly ConfigItem[], flyEnvKeys: ReadonlySet<string>): string[] {
  return items
    .filter((i) => i.where === 'env' && i.required && !i.secret)
    .filter((i) => !flyEnvKeys.has(i.key) && !(i.key in CENTRAL_ENV_EXEMPT))
    .map((i) => i.key);
}
