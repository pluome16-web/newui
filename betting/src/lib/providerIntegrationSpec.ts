// 游戏供应商接入面的**口径层**(纯函数、无 IO、无 `server-only`、客户端安全)。
//
// PRD `docs/prd/2026-09-03-provider-integration-console.md` §3.1 / §3.3 / §3.4 / §3.7。
// 后面所有单(读写库 · 接口 · 后台页 · 调度器)都从这里取判定,**不再各写一遍**。
//
// ── 为什么不 import `providerGames.ts` 的 `*_PROVIDER` 常量 ─────────────────────
// 那个文件顶部是 `import 'server-only'` 且连着 prisma —— 引进来这份模块就再也进不了
// 客户端组件(后台卡片要读字段清单渲染表单),也就不再是「无 IO」。所以键在这里**以字面量写**,
// 由 `test/providerIntegrationSpec.test.ts` 钉住三件事:键集 == `PROVIDER_CAPS` 键集 ·
// `providerGames.ts` 里每个 `*_PROVIDER` 常量都在两张表里(**动态枚举、逐个断言**,PRD §3.7)·
// 出站表里每条任务都真实存在于 `scheduler.ts`。接第四家漏登记,守卫会自己叫。
//
// ── 哪些 env 键算「凭据」进了这张表,哪些没进 ────────────────────────────────
// 进表的是**连接参数**:接口地址 / 我方在对方那边的身份 / 签名密钥 / 结算币种 / 游戏站域名 /
// 签名算法。**没进表**的是服务器级运维开关:`*_ALLOWED_IPS`(入站白名单,与拓扑绑定)、
// `*_DEMO`(试玩总闸)、`ELITEHUBZ_ACCEPT_TEST_TX` / `ELITEHUBZ_DUP_RETURNS_502`
//(联调排障阀)、`CRYPTOGAME_ORPHAN_REFUND`(会自动给玩家打钱的闸)、`CRYPTOGAME_ORDER_RETENTION_DAYS`。
// 判据:**填错会不会让「配没配」这个问题的答案变化?** 会的进表;不会的留在服务器上。
// 这条是本单我替产品做的选择(任务单未列),写在这里让下一个人能反驳。

import { DISABLE_REASONS, MASKED_DISABLE_REASON, type DisableReasonKey } from './gameStateSpec';
// 阈值的**默认值只有一份**,长在各自的判定层里 —— 界面上那句「留空 = 平台默认 N」
// 由它插值出来。手抄一份的形态是:改了默认值,而后台仍教运营按旧数字理解(手抄必漂)。
import {
  DEFAULT_UNANCHORED_MAX_PER_TX_CENTS,
  DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS,
} from './unanchoredCreditSpec';
import { DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS } from './fundsHoldSpec';
import { DEFAULT_PENDING_ROUND_HOURS } from './providerLimitsSpec';

export interface ProviderField {
  /** `ProviderIntegration.config` 里的键名(camelCase)。 */
  key: string;
  /** 后台表单标签(人话)。 */
  label: string;
  /** 密钥项:入库存密文、界面只给「已配置 + 掩码」、接口永不回显。 */
  secret: boolean;
  /** 必填:缺任一必填项 = `unconfigured`,开关不可开启(fail-closed)。 */
  required: boolean;
  /**
   * 迁移前对应的服务器 env 键。**只给自愈导入(PRD R5)用一次**,之后 env 永久失效;
   * 取值代码不许再读它(结构守卫扫 `src/integrations/` 零命中)。
   *
   * **`null` = 这一项不是从 env 迁来的**(接入面之后新加的配置项,如同步周期)。
   * 不许拿一个不存在的 env 名占位:那个名字会被自愈导入当成真键去 `process.env` 里读,
   * 也会被部署清单守卫要求登记 —— 登进去的是一条谁也不会配的废项。
   */
  legacyEnv: string | null;
  /** 给运营看的一句说明:这一项填错的表现是什么。 */
  hint?: string;
}

// ── 目录同步周期(task-20,PO 2026-09-05 选 B 档)────────────────────────────────
//
// 这一项与上面那几项**性质不同**:那些是「连不连得上对方」,这一项是「多久去打对方一次」。
// 放进同一张字段表(而不是新开一张表 / 一个页面)是因为**配置项的入口要长在它所属的对象上** ——
// 隔了页面的配置面等于没有(2026-07-25 活动预算实撞:配置面在两个页面之外,于是没人配,
// 「启用」变成一个保证零发放的动作)。
//
// ── 为什么有下限,而且下限**后台改不了** ──────────────────────────────────
// EliteHubz 一次同步实测 50 秒:4 次拉目录 + 990 次封面下载,连点的代价全落在对方身上,
// 而我方**没有任何关于对方频率限制的文档依据**。不知道多快算过分时取保守值。
// 下限与「立即同步」按钮的限流**取同一个数**(1 小时)是有意的:两道闸挡的是同一件事,
// 取两个数只会让下一个人猜为什么不一样。
// **不设上限** —— 调得太慢的后果是自己的(下架检测变慢),调得太快的后果在对方身上,只需要防后者。

/** 同步周期在 `ProviderIntegration.config` 里的键名。 */
export const SYNC_INTERVAL_FIELD = 'syncIntervalMinutes';

/** 同步周期下限,**分钟**。写死在代码里,后台改不了(PO 2026-09-05)。 */
export const SYNC_INTERVAL_MIN_MINUTES = 60;

/** 两家共用同一条字段定义 —— 各写一遍的形态是两张卡上的说明文字慢慢漂开。 */
const SYNC_INTERVAL_FIELD_DEF: ProviderField = {
  key: SYNC_INTERVAL_FIELD,
  label: '目录同步周期(分钟)',
  secret: false,
  required: false,
  legacyEnv: null,
  hint: `留空 = 用代码里的默认周期;最小 ${SYNC_INTERVAL_MIN_MINUTES} 分钟(写死在代码里,填更小的会被拒)。`
    + '调小它 = 对方下架一款游戏后我方更快发现(玩家少点到打不开的卡),代价是更频繁地打对方。',
};

/**
 * 哪条定时任务是这家的「目录同步」,以及**没配时用的代码默认周期**。
 *
 * `defaultMs` 在这里是**第二份**(第一份是 `scheduler.ts` 里那条 job 的 `intervalMs`):
 * 后台页要显示「留空 = 24 小时」而它读不到调度器(那个文件带 `server-only`)。
 * 两份由 `test/providerSyncInterval.test.ts` 逐家钉住相等 —— 漂开的形态是
 * 后台写着 24 小时而实际按别的周期跑。**运行时用的永远是 job 自己的那个值**,这里只供展示。
 */
export interface CatalogSyncMeta { jobKey: string; defaultMs: number }
export const CATALOG_SYNC: Record<string, CatalogSyncMeta> = {
  cryptogame: { jobKey: 'cryptogame-game-sync', defaultMs: 10 * 60_000 },
  elitehubz: { jobKey: 'elitehubz-catalog-sync', defaultMs: 24 * 3_600_000 },
};

/**
 * 运营填进来的那个值合不合法。返回 `null` = 合法(**含留空**),否则是给运营看的一句话。
 *
 * 在**保存的那一刻**判,不是等到跑的时候悄悄夹一下 —— 后者没有任何信号回到人:
 * 运营填了 10 分钟、保存成功、界面显示 10 分钟,而调度器按 60 分钟跑(纪律「配置 = 手写正确」)。
 */
export function validateSyncInterval(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  if (s === '') return null;
  if (!/^\d+$/.test(s)) return '目录同步周期要填整数分钟(只填数字,不带单位);留空 = 用代码里的默认周期。';
  if (Number(s) < SYNC_INTERVAL_MIN_MINUTES) {
    return `目录同步周期不能小于 ${SYNC_INTERVAL_MIN_MINUTES} 分钟(下限写死在代码里,后台改不了)——`
      + '一次全量同步要拉对方几千款目录并下载上千张封面,打太频的代价全在对方身上,而我方没有对方频率限制的依据。'
      + '要更快发现对方下架,用卡片上的「立即同步」按钮。';
  }
  return null;
}

/**
 * 这家此刻真正用的同步间隔(毫秒)。**调度器就是调这一个函数**。
 *
 * `defaultMs` 由调用方给(调度器传那条 job 自己的 `intervalMs`)—— 不在这里再存一份,
 * 存了就会与 `scheduler.ts` 漂开。
 * 认不出来的值(空 / 非数字 / 0)一律回默认,**不是停跑**:配置坏了不该让目录同步整条停摆。
 * 低于下限的值**夹到下限**:保存那一刻已经拒过一次,这里守的是绕过后台直接写库的那条路。
 */
export function resolveSyncIntervalMs(raw: unknown, defaultMs: number): number {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!/^\d+$/.test(s)) return defaultMs;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return defaultMs;
  return Math.max(n, SYNC_INTERVAL_MIN_MINUTES) * 60_000;
}

/**
 * **每家各自的接入字段**。键 = 供应商键(与 `PROVIDER_CAPS` 一致)。
 *
 * 必填口径照抄迁移前各家的「配没配」判定,再把 PRD R1 定下的两处补成必填:
 * - cryptogame:`cgConfigured() = operatorId && secretKey`;接口地址不配则启动不了(部署清单原文),一并必填
 * - EliteHubz:`ehConfigured() = apiUrl && siteCode && apiKey && currency`;游戏站域名「留空 = 不拼前缀」→ 选填
 */
export const PROVIDER_FIELDS: Record<string, readonly ProviderField[]> = {
  cryptogame: [
    { key: 'apiBase', label: '接口地址', secret: false, required: true, legacyEnv: 'CRYPTOGAME_API_BASE',
      hint: '不配则该厅全部游戏无法启动' },
    { key: 'operatorId', label: '运营商账号', secret: false, required: true, legacyEnv: 'CRYPTOGAME_OPERATOR_ID',
      hint: '对方以它识别我方;错了对方回调会被判身份不符而拒绝' },
    { key: 'secretKey', label: '签名密钥', secret: true, required: true, legacyEnv: 'CRYPTOGAME_SECRET_KEY',
      hint: '双向 HMAC:我方调不动对方,对方回调也过不了验签' },
    { key: 'currency', label: '结算币种', secret: false, required: false, legacyEnv: 'CRYPTOGAME_CURRENCY',
      hint: '默认 USD;与对方约定不一致会导致下注被拒' },
    SYNC_INTERVAL_FIELD_DEF,
  ],
  elitehubz: [
    { key: 'apiUrl', label: '接口地址', secret: false, required: true, legacyEnv: 'ELITEHUBZ_API_URL',
      hint: 'staging 与生产地址不同;不配则全部游戏无法同步与启动' },
    { key: 'siteCode', label: '站点码', secret: false, required: true, legacyEnv: 'ELITEHUBZ_SITE_CODE',
      hint: '错配的表现是全部请求被拒(907,对方不区分原因)' },
    { key: 'apiKey', label: '签名密钥', secret: true, required: true, legacyEnv: 'ELITEHUBZ_API_KEY',
      hint: '开户邮件叫 API Key;错了全部 907 且对方错误信息恒为空' },
    // ── 副签名密钥(2026-09-06,T10;PRD §3.5)────────────────────────────────
    // **只为换钥的那半小时存在**,平时留空。入站验签主副任一通过即放行,出站只用主密钥
    //(`integrations/elitehubz/spec.ehVerifySign` / `client.ehApiKeySecondary`,守卫各钉一条)。
    // 没有它的话,换密钥必须双方同秒切 —— 而切换窗口里的失败是 907,与「配错了」完全同形。
    // 换钥四步(填副 → 对方切 → 主副对调 → 清副)与每一步漏了会怎样,写在
    // `docs/handover-deployment.md`「EliteHubz 换签名密钥」那一节。
    { key: 'apiKeySecondary', label: '副签名密钥(换钥过渡期用)', secret: true, required: false, legacyEnv: null,
      hint: '平时留空。换密钥时先把新钥填在这里 —— 此后主副两把都能通过入站验签,对方可以在任意时刻切,'
        + '不用与我方同秒。对方切完之后把新钥挪到上面的「签名密钥」,再清空这一格(留着 = 旧钥永久有效)。'
        + '我方出站永远只用主密钥,所以「主副对调」那一步不能省' },
    { key: 'currency', label: '结算币种', secret: false, required: true, legacyEnv: 'ELITEHUBZ_CURRENCY',
      hint: 'staging=MYR、生产=USD。对方币种体系有 1:100 / 1:1000 档,错配一档金额差两个数量级' },
    { key: 'gameHost', label: '游戏站域名', secret: false, required: false, legacyEnv: 'ELITEHUBZ_GAME_HOST',
      hint: '对方 /start 返回相对路径,要拼这个前缀;留空 = 不拼(此时若对方仍返回相对地址,启动显式报错而不是白屏)' },
    // ── 报表基地址(2026-09-06,T12)────────────────────────────────────────────
    // 对方文档把接口挂在**两个**基地址上:`/api/sm/services/*`(目录、启动)是
    // `{Provider API URL}`,而 Bet Data `/api/rp/reports/{siteCode}/betdata` 是
    // `{Platform API URL}`。开户材料的 Initialization 只给了前者(`ApiUrl`),后者我方**没有** ——
    // 两者可能同主机也可能不是,无从判断,所以**不许猜一个硬编码进去**。
    // 留空回落 `apiUrl` 是最可能对的默认;真不对时,失败消息里带着「这次用的是哪个基地址、
    // 来自哪个字段」,运营看得出该去填这一项,而不是看到一句「拉不到,原因不明」。
    { key: 'platformApiUrl', label: '报表接口地址', secret: false, required: false, legacyEnv: null,
      hint: 'Bet Data / 报表类接口的基地址,与游戏接口可能不同;留空 = 用上面的「接口地址」。'
        + '填错或该填没填的表现是每日注单拉取失败(服务状况页会红),错误消息里会写明用的是哪个地址' },
    // ── 资金闸阈值(2026-09-06,T05;PRD 2026-09-05 §3.9,PO Q2=C)────────────────
    // 平台默认长在这张卡上,**前三个租户可覆盖**(`Tenant.config.providerLimits.elitehubz.*`),
    // 取值只有一处 `effectiveProviderLimits` —— 三个读方(无锚入账闸 / 资金保护态 / 提现入口)
    // 都调它,各自拼一遍的形态是「后台改了一个数,三处只有两处跟着变」。
    // 单位是 **USD**(运营在表单里敲的就是美元),折成分在取值层做,不在这里存两份。
    { key: 'unanchoredMaxPerTx', label: '无锚入账单笔上限(USD)', secret: false, required: false, legacyEnv: null,
      hint: '没有前置下注的入账(Credit / PromoWin 正数 / Adjust 正数)超过它,照常入账但玩家进资金保护态,要人工放行;'
        + `留空 = 平台默认 ${DEFAULT_UNANCHORED_MAX_PER_TX_CENTS / 100n},填 0 = 不限` },
    { key: 'unanchoredMaxPerDay', label: '无锚入账单日上限(USD)', secret: false, required: false, legacyEnv: null,
      hint: `同上,按玩家、按对方交易时间的 GMT+0 自然日累计;留空 = 平台默认 ${DEFAULT_UNANCHORED_MAX_PER_DAY_CENTS / 100n},填 0 = 不限` },
    { key: 'negativeBalanceThreshold', label: '负余额保护阈值(USD,负数)', secret: false, required: false, legacyEnv: null,
      hint: '退款收回派彩会把余额压成负数(对方允许)。跌到它以下,玩家进资金保护态:提现与下注被拒,充值抵平后自动解除;'
        + `留空 = 平台默认 ${DEFAULT_NEGATIVE_BALANCE_THRESHOLD_CENTS / 100n}` },
    // ── 分成率(2026-09-06,T14;PRD §3.7 B3)────────────────────────────────────
    // **留空 = 不算应付,只显示 GGR**。对方问题 29(分成率 / 结算周期 / 汇率口径)至今未答,
    // 而拿一个猜的费率去算「该付多少」,页面上看起来和真数一模一样 —— 那比空着糟得多。
    // 单位是**基点**(1500 = 15%),不用百分数:百分数要么进浮点,要么进「15 还是 0.15」
    // 这类只能靠注释区分的歧义,而这个数直接乘在钱上。读方 `revShareBpOf`(同批交付)。
    { key: 'revShareBp', label: '游戏方分成率(基点)', secret: false, required: false, legacyEnv: null,
      hint: '基点:1500 = 15%,取值 0–10000。留空 = 不算应付额,结算页只显示 GGR —— '
        + '对方尚未给出费率,猜一个算出来的「应付」会被当成真数拿去打款' },
    { key: 'pendingRoundHours', label: '悬单判定小时数', secret: false, required: false, legacyEnv: null,
      hint: '下注后超过这么久还没有派彩 / 退款 / 完结的局,进平台侧悬单报表等人工作废;'
        + '对「只在派彩时给信号」的厂牌(cryptogame 全部、EliteHubz 的 JILI/JDB),'
        + '同一个小时数还决定补计任务什么时候把「输光了」补成一条结算事件。'
        + `平台级,不给租户覆盖 —— 那张报表本身是平台↔对方的商务动作;留空 = 平台默认 ${DEFAULT_PENDING_ROUND_HOURS}` },
    SYNC_INTERVAL_FIELD_DEF,
  ],
};

/**
 * 全部**还活着的** legacy env 键(跳过 `legacyEnv: null` 的新增项)。
 * 自愈导入的扫描面与四道结构守卫共用这一份 —— 各自 `.map(f => f.legacyEnv)` 的话,
 * 加一个 `null` 字段会让每一处都得改,而漏掉的那处会拿 `null` 去当 env 键名。
 */
export function legacyEnvKeys(): string[] {
  return Object.values(PROVIDER_FIELDS).flat()
    .map((f) => f.legacyEnv)
    .filter((e): e is string => e !== null);
}

/** 在这张表里登记过的供应商。未登记的一律走 fail-closed(见 `integrationState`)。 */
export function isRegisteredProvider(provider: string): boolean {
  return Object.prototype.hasOwnProperty.call(PROVIDER_FIELDS, provider);
}

/** `ProviderIntegration.config` 的形状:字段键 → 值(密钥项是密文)。 */
export type ProviderIntegrationConfig = Record<string, unknown>;

function present(v: unknown): boolean {
  return typeof v === 'string' && v.trim() !== '';
}

/**
 * 缺的必填项键名。空串 / 纯空白 / 非字符串 / 未设 都算缺。
 * 未登记的供应商**抛错**而不是返回空数组 —— 返回空数组 = 「没缺任何东西」,
 * 会让一个谁也不认识的供应商被判成「已配置」。
 */
export function missingRequired(provider: string, config: ProviderIntegrationConfig | null | undefined): string[] {
  const fields = PROVIDER_FIELDS[provider];
  if (!fields) throw new Error(`供应商 ${provider} 未在 PROVIDER_FIELDS 登记 —— 接新厂商先登记字段清单`);
  const cfg = config ?? {};
  return fields.filter((f) => f.required && !present(cfg[f.key])).map((f) => f.key);
}

/** 服务器总闸 env 的键名(PRD §3.3,用户拍板:一个 env 逗号分隔收各家)。 */
export const PROVIDER_FORCE_OFF_ENV = 'PROVIDER_FORCE_OFF';

/**
 * 解析总闸:`"elitehubz, cryptogame"` → `{elitehubz, cryptogame}`。
 * 大小写不敏感、忽略空白与空项 —— 运维手敲的东西不该因为一个空格而静默失效。
 */
export function parseForceOff(raw: string | null | undefined): Set<string> {
  return new Set((raw ?? '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
}

export type IntegrationState = 'enabled' | 'disabled' | 'unconfigured' | 'forced-off';

export interface IntegrationStateInput {
  provider: string;
  /** 后台开关(`ProviderIntegration.enabled`);行不存在时传 false。 */
  enabled: boolean;
  config: ProviderIntegrationConfig | null | undefined;
  /**
   * 服务器总闸 env 的原文(键名见 `PROVIDER_FORCE_OFF_ENV`)。由调用方(task-02 的取值层)从环境读进来传入 ——
   * 本模块不读环境。⚠️ 那个 env 在部署清单 `deploymentConfig.ts` 里的登记**随读取方同批加**,
   * 这里只定义键名;清单守卫是按「代码里真的在读」算的,先登记等于登一条废项。
   */
  forceOffRaw: string | null | undefined;
}

/**
 * 四态判定,**按「最根本的原因」先命中先返回**(照 `ehDemoServerGate` 的写法):
 *
 * 1. `forced-off`   服务器总闸命中。优先级最高 —— 后台开着也是关的,界面必须写明,
 *                   否则运营会反复点开关而它一直是关的。
 * 2. `unconfigured` 缺必填项(或供应商压根没登记)。排在 `disabled` 之前:
 *                   它告诉运营「下一步该干什么」;先显示「已关闭」的话,运营去点开关,
 *                   点了才发现开不了。**开着但缺项也归这一档**(fail-closed,不算 enabled)。
 * 3. `disabled`     配齐了、开关关着。
 * 4. `enabled`      配齐了、开关开着。**只有这一档能开新局。**
 */
export function integrationState(input: IntegrationStateInput): IntegrationState {
  if (parseForceOff(input.forceOffRaw).has(input.provider.toLowerCase())) return 'forced-off';
  if (!isRegisteredProvider(input.provider)) return 'unconfigured';
  if (missingRequired(input.provider, input.config).length > 0) return 'unconfigured';
  return input.enabled ? 'enabled' : 'disabled';
}

/** 能不能开新局(启动 / 钱包认证 / 下注)。派彩、结算完成、冲正、退款**不看这个**(PRD §3.4)。 */
export function canOpenNewRounds(state: IntegrationState): boolean {
  return state === 'enabled';
}

// ── 关闭原因:复用单款停用的四档,不自造 ─────────────────────────────────────

/** 供应商关闭的原因档位 = 单款停用那四档(PRD R6)。**不是自己写一份四档字面量**。 */
export const PROVIDER_DISABLE_REASONS = DISABLE_REASONS;
export type ProviderDisableReason = DisableReasonKey;

export function isProviderDisableReason(k: unknown): k is ProviderDisableReason {
  return typeof k === 'string' && DISABLE_REASONS.some((r) => r.key === k);
}

/**
 * 关闭时玩家端怎么表现(2026-08-29 用户拍板的单款规则,供应商级复用同一套):
 * 「上游维护」→ 该供应商全部游戏显示**遮罩卡**;其余三档 → **整卡消失**。
 */
export function playerFacingWhenDisabled(reason: ProviderDisableReason): 'mask' | 'hide' {
  return reason === MASKED_DISABLE_REASON ? 'mask' : 'hide';
}

// ── 供应商级状态 → 玩家目录(task-04,PRD §3.4 R6 / R7)────────────────────────

/** 一家供应商此刻的闸:四态 + 关闭原因(原因只在 `disabled` 态有意义)。 */
export interface ProviderGate {
  state: IntegrationState;
  disabledReason: string | null;
}

/**
 * 玩家目录里这家的游戏怎么处理:`open` 原样 · `mask` 整批遮罩卡 · `hide` 整批消失。
 *
 * **只有运营主动关闭(`disabled`)且原因是「上游维护」才走遮罩**。遮罩的语义是「会回来」,
 * 而这句话只有运营的主动选择能担保:`unconfigured`(缺必填)与 `forced-off`(服务器总闸切断)
 * 都不是「暂时维护」—— 前者是从没接通过,后者是运维在紧急止损。两者一律整批消失(fail-closed)。
 * 关着但原因不合法(历史行 / 直接写库)同样消失:拿不准就当不可见。
 */
export type ProviderPlayerFacing = 'open' | 'mask' | 'hide';

export function providerPlayerFacing(gate: ProviderGate): ProviderPlayerFacing {
  if (canOpenNewRounds(gate.state)) return 'open';
  if (gate.state === 'disabled' && isProviderDisableReason(gate.disabledReason)) {
    return playerFacingWhenDisabled(gate.disabledReason);
  }
  return 'hide';
}

/**
 * 把供应商级状态**在读侧合成进单款的状态行**(不写库 —— 开关是第三根独立的轴,
 * `ProviderGame.enabled` / `upstreamEnabled` / `TenantGame.published` 一个字节都不动)。
 * 合成之后的行直接喂给 `gameStateSpec` 的五态纯函数(`visibleToPlayer` / `maskLabelOf` /
 * `playableByPlayer`),玩家侧于是只有一套判定。
 *
 * 叠加规则(R7):**更严的那一条赢**。单款自己已经停用的,保留它自己的原因 ——
 * 它若不是「维护」档,玩家目录本来就摘掉了;若是,与供应商级同样是遮罩,无差别。
 * 供应商开着 → 原行**同一引用**返回,调用方可据此判「有没有被合成」。
 *
 * ⚠️ 只给玩家侧用。后台侧两个事实必须分开显示(运营要分得清「这款被单独停用」和「整家关了」),
 * 所以 `listTenantGames` / 平台游戏库不许调它。
 */
export function withProviderGate<T extends { enabled?: boolean; disabledReason?: string | null }>(
  row: T, gate: ProviderGate,
): T {
  const facing = providerPlayerFacing(gate);
  if (facing === 'open') return row;
  if (row.enabled === false) return row;
  // 合成行的原因必须让五态函数得出与 `facing` 一致的结论:`hide` 时**不能**把一个恰好是「维护」
  // 的历史原因带过去(总闸切断时行上可能还留着上次关闭的原因),否则五态会把它判成遮罩。
  const reason = facing === 'mask'
    ? MASKED_DISABLE_REASON
    : (gate.state === 'disabled' && isProviderDisableReason(gate.disabledReason) ? gate.disabledReason : null);
  return { ...row, enabled: false, disabledReason: reason };
}

/**
 * 校验一次开关写入:关闭必填原因(四档之一);开启时原因必须清空 —— 留着的话
 * 界面会同时显示「已启用」和一条关闭原因,运营分不清哪个是现在。
 * 返回错误文案(人话),null = 合法。
 */
export function validateToggle(patch: { enabled: boolean; disabledReason: unknown }): string | null {
  if (!patch.enabled) {
    if (!isProviderDisableReason(patch.disabledReason)) {
      return `关闭供应商必须选一个原因:${DISABLE_REASONS.map((r) => r.label).join(' / ')}`;
    }
    return null;
  }
  if (patch.disabledReason != null && patch.disabledReason !== '') return '开启时不能带关闭原因';
  return null;
}

// ── 掩码 ─────────────────────────────────────────────────────────────────────

/**
 * 密钥掩码:**定长 8 个圆点,不泄露长度以外的任何信息** —— 实际连长度也不给
 *(定长),因为后台这一格要回答的只有「配了没有」。尾 4 位(`fiatPay.mask` 的做法)
 * 这里**刻意不给**:各家密钥都是签名密钥,泄露任何一段都缩小暴力面。
 * 空值返回空串 —— 界面据此显示「未配置」。
 */
export function maskSecret(value: string | null | undefined): string {
  return present(value) ? '••••••••' : '';
}

export interface RedactedField {
  key: string;
  label: string;
  secret: boolean;
  required: boolean;
  /** 非密钥项:原值;密钥项:掩码(空串 = 未配置)。**永远不含密钥明文或密文。** */
  value: string;
  configured: boolean;
}

/**
 * 给后台 / 接口用的**脱敏视图**:非密钥项原样,密钥项只剩「配了没有 + 掩码」。
 * 接口响应类型里不许出现密钥字段(PRD §8 守卫),所以给一个现成的形状,免得每个调用方自己拼。
 */
export function redactConfig(provider: string, config: ProviderIntegrationConfig | null | undefined): RedactedField[] {
  const fields = PROVIDER_FIELDS[provider];
  if (!fields) throw new Error(`供应商 ${provider} 未在 PROVIDER_FIELDS 登记`);
  const cfg = config ?? {};
  return fields.map((f) => {
    const raw = cfg[f.key];
    const configured = present(raw);
    return {
      key: f.key, label: f.label, secret: f.secret, required: f.required, configured,
      value: f.secret ? maskSecret(configured ? String(raw) : '') : (configured ? String(raw) : ''),
    };
  });
}

// ── 出站分类表(PRD §3.4,R2 —— 本 PRD 最重要的一节)──────────────────────────

/**
 * 判据一句话:**它结清的是已经发生的历史,还是在促成新的一局?** 前者继续,后者停。
 *
 * - `play`   玩法侧:关闭时**停**(目录同步 · 在线拨测 · 启动出站)
 * - `settle` 结清侧:关闭时**继续**(注单拉取 · 孤儿扣款自愈 · 日对账单 · 月度应付 · 终态查询)
 *
 * 归错的代价不对称:把结清侧误判成玩法侧 = 断掉财务对账(要人工补)+ 玩家被扣的钱一直挂着没人退;
 * 反过来只是多跑几次无用出站。**拿不准归结清侧。**
 */
export type OutboundSide = 'play' | 'settle';

export interface OutboundClass {
  side: OutboundSide;
  /** 为什么归这一侧 —— 写给下一个改调度器的人,不是给守卫看的。 */
  why: string;
}

/**
 * 按供应商分组的出站分类表:`OUTBOUND_CLASS[provider][jobKey]`。
 * **每个登记过的供应商都要有一段,哪怕是空对象** —— 空对象是「这家没有定时任务」的显式声明,
 * 而缺一段是「忘了想」。守卫按 `providerGames.ts` 的 `*_PROVIDER` 常量逐个查这一层。
 *
 * 2026-09-04 逐条打开 `scheduler.ts` 里 6 条 job 的函数体归的类(不是照抄任务单):
 */
export const OUTBOUND_CLASS: Record<string, Record<string, OutboundClass>> = {
  cryptogame: {
    'cryptogame-order-pull': {
      side: 'settle',
      why: 'ingestYesterday 调 recon/transactions 拉昨天已成局的注单明细(客服争议证据;2026-09-05 T01 起每日常态走这条,不再是 recon/orders),pruneOrders 只删本地过期行 —— 全是历史,关闭后照常',
    },
    'cryptogame-orphan-sweep': {
      side: 'settle',
      why: 'sweepOrphanBets 对已扣款的注查 recon/transaction 与 order/final-state,refundable=true 才退款 —— 停它 = 玩家被扣的钱一直挂着没人退。全系统唯一会自动给玩家打钱的任务',
    },
    'cryptogame-status-probe': {
      side: 'play',
      why: 'probeProviderStatus 免签名 GET /provider/status,只为「对方在不在线」告警 —— 关闭的供应商在不在线与我方无关,继续拨测只会让服务状况页多一行永远红的',
    },
    'cryptogame-game-sync': {
      side: 'play',
      why: 'syncCryptoGameCatalog 对齐种子表(无出站)+ syncUpstreamGames 调 game/list 写 upstreamEnabled —— 目录是为开新局服务的;关闭期间对方上下架不影响任何已发生的钱',
    },
    'cryptogame-daily-statement': {
      side: 'settle',
      why: 'sweepDailyStatements 调 recon/daily-statement 拉日对账单并重算我方侧快照 —— 财务口径,断一天要人工补;关闭前那几天的账正是这条要结清的',
    },
  },
  elitehubz: {
    'elitehubz-catalog-sync': {
      side: 'play',
      why: 'syncEliteHubzCatalog 拉对方 2000+ 款目录写 ProviderGame —— 纯玩法侧;EliteHubz 的结算全靠对方回调推过来,没有我方主动出站的结清任务',
    },
    'elitehubz-betdata-pull': {
      side: 'settle',
      why: 'ingestEhYesterday 拉对方 Bet Data 的前一日已成局注单落 ProviderBetOrder(第二份账,用于逐笔勾对),pruneEhOrders 只删本地过期行 —— 全是已经发生的历史。关掉这家更要继续拉:关闭前那几天的账正是要对平的那几天(与 cryptogame-order-pull 同一条判据)',
    },
    'elitehubz-status-probe': {
      side: 'play',
      why: 'probeEliteHubzStatus 签名只读 POST /api/sm/services/providers,只为「对方在不在线」—— 与 cryptogame 拨测同一归类:关闭的供应商在不在线与我方无关,继续拨只会让服务状况页多一行永远红的(task-08)',
    },
  },
};

/**
 * 某条定时任务在供应商关闭时该不该跑。
 * **未登记的任务一律 `true`(继续跑)** —— 归错的代价不对称(见上),漏登记宁可多跑;
 * 「漏登记」本身由守卫抓(所有 `<provider>-*` 的 job 必须在表里)。
 */
export function runsWhenDisabled(provider: string, jobKey: string): boolean {
  const cls = OUTBOUND_CLASS[provider]?.[jobKey];
  return cls ? cls.side === 'settle' : true;
}
