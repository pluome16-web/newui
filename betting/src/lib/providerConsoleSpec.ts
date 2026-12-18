// 平台后台「游戏供应商接入」页的**口径层**(纯函数、无 IO、无 `server-only`、客户端安全)。
//
// task-06(PRD `docs/prd/2026-09-03-provider-integration-console.md` §3.5)。
// 页面(`app/platform/providers`)、四个接口(`api/platform/providers/*`)、游戏库标记
// (`GamesClient` 与两条上架路由)都从这里取文案与判定 —— **四态字面量只许在本文件与
// `providerIntegrationSpec.ts` 出现**,页面与接口里不许再写一份(`test/providerConsole.test.ts` 钉住)。
//
// 四态本身的判定在 `providerIntegrationSpec.integrationState`;这里只做「四态 → 运营看到什么」。

import {
  PROVIDER_FIELDS, PROVIDER_FORCE_OFF_ENV, SYNC_INTERVAL_MIN_MINUTES, type IntegrationState,
} from './providerIntegrationSpec';

// ── 四态 → 标签与说明 ───────────────────────────────────────────────────────

/** `STATUS_TAGS` 注册表里的键(全后台同色同文案),由状态推出来,页面不自配色。 */
export type ProviderStatusTagKey = 'PROVIDER_ENABLED' | 'PROVIDER_DISABLED' | 'PROVIDER_UNCONFIGURED' | 'PROVIDER_FORCED_OFF';

export interface StateText {
  tag: ProviderStatusTagKey;
  /** 卡片顶部提示条的颜色档。 */
  alert: 'success' | 'warning' | 'error';
  /** 开关给不给点:总闸命中时点了也没用,而「点了没反应」正是要避免的形态。 */
  switchLocked: boolean;
  /** 卡片上那一句:这一档意味着什么、下一步该干什么。 */
  hint: string;
}

/**
 * 四态各自给运营的一句话。`forced-off` 那一档**必须说清是服务器总闸**(照 `EH_DEMO_BLOCKED_TEXT` 的写法)——
 * 否则运营会在后台反复点开关而它一直是关的,零提示。
 */
export const INTEGRATION_STATE_TEXT: Record<IntegrationState, StateText> = {
  enabled: {
    tag: 'PROVIDER_ENABLED', alert: 'success', switchLocked: false,
    hint: '连接已启用:玩家能开新局。',
  },
  disabled: {
    tag: 'PROVIDER_DISABLED', alert: 'warning', switchLocked: false,
    hint: '连接已关闭:玩家不能开新局(启动 / 钱包认证 / 下注拒),在飞的派彩、结算、冲正、退款照常。',
  },
  unconfigured: {
    tag: 'PROVIDER_UNCONFIGURED', alert: 'error', switchLocked: false,
    hint: '缺必填项:开关开不了(fail-closed)。把下面标「必填」的项补齐并保存,再开启连接。',
  },
  'forced-off': {
    tag: 'PROVIDER_FORCED_OFF', alert: 'error', switchLocked: true,
    hint: `被服务器总闸强制关闭:本服务器 .env 的 ${PROVIDER_FORCE_OFF_ENV} 里列了它 —— 后台开关不管用,`
      + '要恢复得改服务器 .env 并重启。用途是数据库配置写错或后台被误操作时运维从服务器切断。',
  },
};

// ── 测试连接 ────────────────────────────────────────────────────────────────

/** 每家每分钟 6 次(PO 拍板)。超了给提示,否则运营连点会被对方 IP 限流,反而更难查。 */
export const PROVIDER_TEST_LIMIT = { limit: 6, windowMs: 60_000 } as const;

/** 限流命中时给运营的话。`retryAfterMs` 由限流件算出。 */
export function providerTestLimitedMessage(retryAfterMs: number): string {
  const s = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return `测试连接每家每分钟最多 ${PROVIDER_TEST_LIMIT.limit} 次 —— 连点会被对方按 IP 限流,反而更难查。${s} 秒后再试。`;
}

/**
 * 「测试连接」按供应商分支验的是什么(裁决 D-04,PO 拍板):
 * - `catalog`      真只读接口,拉一页目录(EliteHubz `/api/sm/services/games`)—— 验地址 · 站点码 · 签名
 * - `status`       免签名状态页拨测(cryptogame `/provider/status`)—— 验地址;签名不在这条路上
 *
 * 曾有第三档 `reachability`(只验地址通不通、不验签),那是给我方直连的 PP 电子写的 ——
 * 它只调过 `/game/start`、没有只读探针,而且接的是我方内置模拟器、根本没有真对手方。
 * 那家已于 2026-09-04 整家退役,这一档随之删除:**没有第二个消费方的档位留着只会腐烂**,
 * 而下一家直连供应商漏登记时,`probeProvider` 会直接报「没有登记测试连接的档位」——
 * 那比默默跑一个什么都不验的探针好。
 */
export type ProbeScope = 'catalog' | 'status';

/** 每家一档。**每个登记过的供应商都要在这里有一档**(守卫钉住),接下一家漏登记会红。 */
export const PROBE_SCOPE_OF: Record<string, ProbeScope> = {
  cryptogame: 'status',
  elitehubz: 'catalog',
};

/** 按钮旁边与结果里都要写明这一档验了什么 —— 尤其是「不验签」那一档。 */
export const PROBE_SCOPE_TEXT: Record<ProbeScope, string> = {
  catalog: '拉一页目录:验接口地址、站点码、签名密钥',
  status: '状态页拨测:只验接口地址通不通,签名密钥不在这条路上',
};

export function probeScopeOf(provider: string): ProbeScope | null {
  return Object.prototype.hasOwnProperty.call(PROBE_SCOPE_OF, provider) ? PROBE_SCOPE_OF[provider] : null;
}

/**
 * 一次「测试连接」的结果。**结构上就没有请求头这一格** —— 密钥进不了响应,也进不了日志。
 * HTTP 状态、对方错误码、耗时**原样**给运营;`message` 是人话补充。
 */
export interface ProbeResult {
  ok: boolean;
  scope: ProbeScope;
  httpStatus: number | null;
  /** 对方业务码 / 状态串(如 `Code=0`、`code=0 status=UP`);拿不到为 null。 */
  providerCode: string | null;
  ms: number;
  message: string;
}

/** 落 `lastCheckDetail` 的一行。四段固定顺序,运营在卡片上一眼能读。 */
export function formatProbeDetail(r: ProbeResult): string {
  return [
    r.ok ? '通' : '不通',
    `HTTP ${r.httpStatus ?? '—'}`,
    `对方码 ${r.providerCode ?? '—'}`,
    `${r.ms}ms`,
    r.message,
  ].join(' · ');
}


// ── 立即同步(task-20)────────────────────────────────────────────────────────

/**
 * 「立即同步」的限流:**每家每 1 小时 1 次**(PO 2026-09-05 拍板)。
 *
 * 与「测试连接」那条(每分钟 6 次)差两个数量级是有理由的:测试连接只拉一页(`PageSize=1`)、
 * 秒回;一次目录同步实测 **50 秒**,4 次拉目录 + 990 次封面下载,连点的代价全落在对方身上,
 * 而我方**没有任何关于对方频率限制的文档依据**。不知道多快算过分时取保守值。
 *
 * **与周期下限取同一个数是有意的**(`SYNC_INTERVAL_MIN_MINUTES`)——两道闸挡的是同一件事。
 * ⚠️ 已知代价,不是缺陷:排障时「改配置 → 同步 → 再改 → 再同步」这个循环要等一小时。
 * 觉得难用时改的是这一个常量,不是形状。
 */
export const PROVIDER_SYNC_LIMIT = { limit: 1, windowMs: SYNC_INTERVAL_MIN_MINUTES * 60_000 } as const;

/** 限流命中时给运营的话。 */
export function providerSyncLimitedMessage(retryAfterMs: number): string {
  const min = Math.max(1, Math.ceil(retryAfterMs / 60_000));
  return `「立即同步」每家每 ${SYNC_INTERVAL_MIN_MINUTES} 分钟最多 ${PROVIDER_SYNC_LIMIT.limit} 次 ——`
    + `一次全量同步要拉对方几千款目录并下载上千张封面,连点的代价全在对方身上。${min} 分钟后再试。`;
}

/** 一条同步结果里要显示的计数。`label` 是人话,`key` 是同步函数返回的原字段名。 */
export interface SyncCount { key: string; label: string; value: number }

/**
 * 同步函数返回值里那些数字字段的人话名。**认不出来的键照样显示**(见 `syncCounts`),
 * 所以这张表漏一项只是显示成原字段名,不会把数字藏起来 —— 藏起来才是「看起来成功了」。
 */
export const SYNC_COUNT_LABELS: Record<string, string> = {
  total: '对方清单原始条数',
  upserted: '落库(新增或更新)',
  delisted: '本轮消失 → 标对方下架',
  coversUpdated: '封面新拉',
  coversUnchanged: '封面未变(未发请求)',
  coversSkipped: '封面拉不到',
  skippedSports: '跳过:体育(我方不做)',
  skippedOtherKnown: '跳过:其余已知类型',
  skippedUnknownType: '跳过:未知类型(要补映射)',
  suspectedDelist: '全目录:疑似退市',
  maintenance: '全目录:维护中',
  duplicateCodes: '对方清单里的重复游戏码',
  duplicateConflicts: '重复码算出不同分类(非 0 要查)',
  vendors: '厂牌清单(带币种)',
  vendorsUnsupported: '其中不支持本站结算币种的厂牌',
  vendorsFetchFailed: '厂牌清单没拉到(1 = 币种闸退到放行)',
  seedAligned: '种子表对齐',
};

/**
 * 把同步函数的返回值摊成一串计数。**只说「成功」是不够的** —— 运营点完要能看出到底动了什么
 * (同步了 0 款和同步了 3366 款,只报「成功」的话长得一模一样)。
 *
 * 三种形状都要接得住:对象(EliteHubz 的 `EhSyncResult`)· 裸数字(cryptogame 的种子对齐条数)·
 * 认不出来的东西(将来第四家)。认不出来时给空数组,由调用方显示原始 JSON,**不许假装有数**。
 */
export function syncCounts(result: unknown): SyncCount[] {
  if (typeof result === 'number' && Number.isFinite(result)) {
    return [{ key: 'seedAligned', label: SYNC_COUNT_LABELS.seedAligned, value: result }];
  }
  if (!result || typeof result !== 'object') return [];
  return Object.entries(result as Record<string, unknown>)
    .filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]))
    .map(([key, value]) => ({ key, label: SYNC_COUNT_LABELS[key] ?? key, value }));
}

/** 一次「立即同步」的结果(接口回给界面的形状)。 */
export interface SyncRunResult {
  provider: string;
  ms: number;
  counts: SyncCount[];
  /** 认不出计数时的原始返回(截断),让运营至少看得到东西。 */
  raw: string;
}

// ── 游戏库标记:供应商未启用 ────────────────────────────────────────────────

/**
 * 游戏库里的整批标记文案。
 *
 * **为什么与玩家端故意不同**(PRD §3.5):玩家端按关闭原因遮罩或消失,而后台里该供应商的游戏
 * **仍然看得见**、整批标这四个字、且不允许新上架 —— 运营需要在开启**之前**先把上架清单配好,
 * 隐藏会让人以为数据丢了。**别在「统一」时把后台这一侧也藏掉。**
 */
export const PROVIDER_NOT_ENABLED_TAG = '供应商未启用';

/** 这一款游戏的来源(一级 `source`)此刻能不能新上架。自研 / 未登记的来源不受供应商开关管。 */
export function publishGate(
  source: string | null | undefined,
  states: Readonly<Record<string, IntegrationState>> | null | undefined,
): { blocked: boolean; state: IntegrationState | null } {
  if (!source || !states || !Object.prototype.hasOwnProperty.call(states, source)) return { blocked: false, state: null };
  const state = states[source];
  return { blocked: state !== 'enabled', state };
}

/** 上架被拒时给租户运营的话。租户开不了这个开关(平台级商务关系),所以话要指向平台。 */
export function publishBlockedMessage(providerName: string): string {
  return `${providerName} 的连接未启用(${PROVIDER_NOT_ENABLED_TAG}),不能新上架 —— 已上架的可以下架;开启连接是平台的动作,请联系平台。`;
}

// ── 接口响应形状(客户端按它渲染)───────────────────────────────────────────

/**
 * GET `/api/platform/providers` 里每张卡的 JSON 形状。**没有任何一格能装密钥**:密钥项只有
 * `configured` + 掩码 `value` + `updatedAt`。服务端的 `ProviderConsoleCard`(`providerConsole.ts`)
 * 在类型上被钉成可赋给它(那边有一行 `satisfies` 式的检查),两边不会各长各的。
 * 类型放在这里而不是 `providerConsole.ts`,是因为那个文件带 `server-only`,客户端组件连 `import type` 都不能指向它
 *(打包面守卫按 `from '…'` 文本扫)。
 */
/**
 * EliteHubz 的 provider 键(客户端安全的那一份)。`providerGames.ts` 里的同名常量带 `server-only` + prisma,
 * 客户端组件引不了;卡片上「试玩通道」开关只在 EliteHubz 那张卡渲染,判据要按 provider 键、不许按数组下标,
 * 所以这里给一份。`test/ehDemoChannel.test.ts` 钉住两份相等。
 */
export const ELITEHUBZ_PROVIDER = 'elitehubz';

export interface ProviderCardJson {
  provider: string;
  name: string;
  state: IntegrationState;
  enabled: boolean;
  disabledReason: string | null;
  configSource: string | null;
  fields: Array<{
    key: string; label: string; secret: boolean; required: boolean;
    /** 非密钥项:原值;密钥项:掩码(空串 = 未配置)。 */
    value: string;
    configured: boolean;
    updatedAt: string | null;
    hint: string | null;
  }>;
  missing: string[];
  readError: string | null;
  lastCheckAt: string | null;
  lastCheckOk: boolean | null;
  lastCheckDetail: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  stats: { inLibrary: number; publishedByTenants: number };
}

/** 已登记的供应商键(与字段表同源)。页面按它的顺序渲染卡片。 */
export const CONSOLE_PROVIDERS: readonly string[] = Object.keys(PROVIDER_FIELDS);
