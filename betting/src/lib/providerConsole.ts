import 'server-only';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { fireAlert, clearAlert } from './opsAlert';
import { PROVIDER_CAPS } from './providerCapabilities';
import { ehSign, ehSortedQuery } from '@/integrations/elitehubz/spec';
import {
  getProviderIntegration, updateProviderIntegration, providerState, providerIntegrationView,
  type ProviderIntegrationView,
} from './providerIntegration';
import {
  PROVIDER_FIELDS, isRegisteredProvider, validateSyncInterval, SYNC_INTERVAL_FIELD, CATALOG_SYNC,
  type IntegrationState, type ProviderDisableReason,
} from './providerIntegrationSpec';
import { providerFieldError } from './providerConfigFieldSpec';
import { CLOSED_STATE_LABEL } from './cronSpec';
import { disableReasonLabel } from './gameStateSpec';
import { ehDemoStateNow, setEhDemoAdminOn } from './ehDemo';
import { ELITEHUBZ_PROVIDER } from './providerGames';
import type { EhDemoState } from './ehDemoSpec';
import {
  probeScopeOf, formatProbeDetail, syncCounts,
  type ProbeResult, type ProviderCardJson, type SyncRunResult,
} from './providerConsoleSpec';

/**
 * 平台后台「游戏供应商接入」页的**操作层**(task-06)。
 *
 * 四个接口(GET 视图 · PUT 参数 · POST toggle · POST test)全部只调这里;这里只调 task-02 的
 * `providerIntegration.ts`(全项目唯一读写 `ProviderIntegration` 表的模块),**不自己碰 prisma 的那张表**。
 * 本文件碰的库表只有两张只读计数:`ProviderGame`(在库多少款)与 `TenantGame`(多少款被租户上架)。
 *
 * ── 三条只在这里成立的口径 ─────────────────────────────────────────────────
 * ① **关闭连接要发运维告警**(PRD R9):这是会停掉一家收入的动作,审计是事后查,告警是当场知道。
 *    出口只有 `opsAlert.fireAlert`(全站唯一告警出口);重新开启时 `clearAlert` 报「好了」。
 * ② **测试连接按供应商分支**(裁决 D-04),验的范围写在 `providerConsoleSpec.PROBE_SCOPE_OF`;
 *    结果结构(`ProbeResult`)**没有请求头这一格**,密钥进不了响应也进不了 `lastCheckDetail`。
 *    探针**不经三家适配器**(它们是 task-03 的触碰面,而且带各自的业务副作用):
 *    这里自己拼一次最小的只读请求,取值走 `getProviderIntegration(p).values`(明文只在本进程内)。
 * ③ **未配齐必填项不出站**:探针拿空密钥去签会得到一个「对方拒了」的假红,运营会去查对方,
 *    而真正的原因是自己没填。先判必填,缺了直接把缺的项名回给运营。
 */

// ── 依赖注入(只为单测;生产路径用默认值)─────────────────────────────────────

interface Deps {
  fetch: typeof fetch;
  fireAlert: typeof fireAlert;
  clearAlert: typeof clearAlert;
  now: () => number;
  /** 两个只读计数(真库)。单测换成常量,免得为两个数字起一套 prisma 假库。 */
  libraryStats: (provider: string, tenantFilter: { tenantId?: string }) => Promise<ProviderLibraryStats>;
}

const DEFAULT_DEPS: Deps = {
  fetch: (...a) => fetch(...a), fireAlert, clearAlert, now: () => Date.now(),
  libraryStats: (p, f) => providerLibraryStats(p, f),
};
let deps: Deps = DEFAULT_DEPS;

/** 测试后门:换掉出站 fetch / 告警 / 时钟 / 计数。传 null 恢复默认。 */
export function _setProviderConsoleDepsForTest(next: Partial<Deps> | null): void {
  deps = next ? { ...DEFAULT_DEPS, ...next } : DEFAULT_DEPS;
}

/**
 * 写入口(task-02)的校验错误是裸 `Error` + 人话(「关闭供应商必须选一个原因…」「连接开着时不能缺必填项…」)。
 * `handleError` 只把 `DomainError` 原样透给界面,裸 `Error` 一律 500 + 通用文案 —— 那会把最该让运营
 * 看见的那句话吞掉。这里按 `name === 'Error'` 转成 `DomainError`:Prisma 的异常 `name` 都是
 * `PrismaClient…`(构造函数里显式赋的字符串,压缩不改),仍走内部异常那条路。
 */
async function surfacing<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof Error && e.name === 'Error') throw new DomainError(e.message);
    throw e;
  }
}

const PROBE_TIMEOUT_MS = 8_000;

/**
 * 对方 Cloudflare 会把服务端 fetch 的默认 UA 以 403/error 1010 拦下(`integrations/elitehubz/client.ts`
 * 头注释第 ① 条,2026-08-17 staging 实测)。探针与适配器发的是同一类请求,所以带同一类 UA。
 */
const PROBE_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36';

function messageOf(e: unknown): string {
  if (e instanceof Error) {
    // AbortSignal.timeout 抛的是 TimeoutError,名字比 message 好认
    if (e.name === 'TimeoutError') return `${PROBE_TIMEOUT_MS / 1000} 秒内没有响应(超时)`;
    // undici 的 fetch 把真正的原因(ENOTFOUND / ECONNREFUSED / 证书错)藏在 cause 里,
    // 外层只有一句「fetch failed」—— 运营拿着这四个字查不了任何东西(实机撞到)。
    const cause = (e as { cause?: unknown }).cause;
    const causeMsg = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
    return causeMsg ? `${e.message}:${causeMsg}` : e.message;
  }
  return String(e);
}

// ── 探针 ────────────────────────────────────────────────────────────────────

async function probeCatalog(values: Record<string, string>): Promise<Omit<ProbeResult, 'ms' | 'scope'>> {
  const apiUrl = values.apiUrl.replace(/\/$/, '');
  const payload = { SiteCode: values.siteCode, PageNo: 1, PageSize: 1 };
  const ts = deps.now().toString();
  const sig = ehSign(ehSortedQuery(payload), ts, values.apiKey);
  const res = await deps.fetch(`${apiUrl}/api/sm/services/games`, {
    method: 'POST',
    headers: { 'X-Sign': sig, 'X-Ts': ts, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': PROBE_UA },
    body: JSON.stringify(payload),
    cache: 'no-store',
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  const text = await res.text();
  let env: { Code?: number; Message?: string; Value?: { Total?: number } };
  try {
    env = JSON.parse(text) as typeof env;
  } catch {
    return { ok: false, httpStatus: res.status, providerCode: null, message: `对方返回的不是 JSON:${text.slice(0, 80) || '<空>'}` };
  }
  const ok = env.Code === 0;
  return {
    ok,
    httpStatus: res.status,
    providerCode: env.Code === undefined ? null : `Code=${env.Code}`,
    // 「对方共 N 款」曾经邀请了一次错误的对比(2026-09-05 task-19,PO 验收当场撞到):
    // 同一张卡上方写着「在库 3333 款」,这里写「对方共 3366 款」,运营的第一反应是「少了 33 款没同步」——
    // 而一款都没少。3366 是**原始条数**:里面有 27 个重复游戏码,还有我方明确不做的 10 款
    // (体育 Type3 与 EH_TYPE_SKIP);去掉这两层是 3326,加上 7 款今天刚从对方清单消失、
    // 我方标「维护中」留着的,恰好 3333。
    // 取的是**方案乙**(保留原始数 + 说清它不可比),不是方案甲(现算可比数):
    // 「测试连接」只拉一页(PageSize=1)、只回答「接口通不通」,要算可比数就得当场把整份目录
    // (3366 条 / 4 页)拉下来去重再过滤 —— 把一个秒回的连通性按钮变成一次全量同步,
    // 而那个数**目录同步本来就每天在算**,在库款数以它为准。
    message: ok
      ? `目录接口通,对方原始清单 ${env.Value?.Total ?? '?'} 条(未去重、未过滤,不能与「在库 N 款」对比 —— 在库数以每日目录同步为准)`
      : (env.Message || '对方错误信息为空(907 = 签名错 / 站点码错 / 时戳过期,对方不区分)'),
  };
}

async function probeStatus(values: Record<string, string>): Promise<Omit<ProbeResult, 'ms' | 'scope'>> {
  const base = values.apiBase.replace(/\/$/, '');
  const res = await deps.fetch(`${base}/provider/status`, {
    headers: { Accept: 'application/json', 'User-Agent': PROBE_UA },
    cache: 'no-store',
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  if (!res.ok) return { ok: false, httpStatus: res.status, providerCode: null, message: '状态页没有返回 2xx' };
  let body: { code?: number; data?: { status?: string } };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    return { ok: false, httpStatus: res.status, providerCode: null, message: '状态页返回的不是 JSON' };
  }
  const ok = body.code === 0 && body.data?.status === 'UP';
  return {
    ok,
    httpStatus: res.status,
    providerCode: `code=${body.code ?? '—'} status=${body.data?.status ?? '—'}`,
    // 只看 HTTP 200 不够:网关在对方进程死掉时也可能替它回 200(cryptogameHealth 同一判据)
    message: ok ? '对方状态页报 UP' : '状态页能访问,但对方没有报 UP',
  };
}

/**
 * 跑一次探针,**不落库、不写审计**(落库由 `testProviderConnection` 做)。
 * 任何异常都变成 `ok:false` 的结果 —— 探针的失败正是运营要看的东西,不该变成 500。
 */
export async function probeProvider(provider: string, values: Record<string, string>): Promise<ProbeResult> {
  const scope = probeScopeOf(provider);
  if (!scope) throw new Error(`供应商 ${provider} 没有登记测试连接的档位(providerConsoleSpec.PROBE_SCOPE_OF)`);
  const started = deps.now();
  let partial: Omit<ProbeResult, 'ms' | 'scope'>;
  try {
    partial = scope === 'catalog' ? await probeCatalog(values) : await probeStatus(values);
  } catch (e) {
    partial = { ok: false, httpStatus: null, providerCode: null, message: messageOf(e) };
  }
  return { ...partial, scope, ms: Math.max(0, deps.now() - started) };
}

/**
 * 「测试连接」:读明文取值 → 缺必填不出站 → 探针 → 结果落 `lastCheck*` 三列(经唯一写入口,审计只记 ok)。
 */
export async function testProviderConnection(provider: string, operator: string | null): Promise<ProbeResult> {
  if (!isRegisteredProvider(provider)) throw new Error(`供应商 ${provider} 未登记`);
  const scope = probeScopeOf(provider);
  if (!scope) throw new Error(`供应商 ${provider} 没有登记测试连接的档位`);
  const integ = await getProviderIntegration(provider);

  let result: ProbeResult;
  if (integ.readError) {
    result = { ok: false, scope, httpStatus: null, providerCode: null, ms: 0, message: `没有出站:${integ.readError}` };
  } else if (integ.missing.length > 0) {
    const labels = integ.missing.map((k) => PROVIDER_FIELDS[provider].find((f) => f.key === k)?.label ?? k);
    result = { ok: false, scope, httpStatus: null, providerCode: null, ms: 0, message: `没有出站:缺必填项 ${labels.join('、')}` };
  } else {
    result = await probeProvider(provider, integ.values);
  }

  await surfacing(() => updateProviderIntegration(provider, (d) => {
    d.lastCheck = { at: new Date(deps.now()), ok: result.ok, detail: formatProbeDetail(result) };
  }, operator));
  return result;
}

// ── 开关 ────────────────────────────────────────────────────────────────────

const ALERT_KEY = (provider: string) => `provider-integration:${provider}:disabled`;

/**
 * 开 / 关连接。关闭必填四档原因(校验在写入口的 `validateToggle`);**关闭成功后发一条运维告警**,
 * 开启成功后报恢复。告警出口不抛,所以写入成功与否只取决于写入口。
 */
export async function setProviderEnabled(
  provider: string,
  enabled: boolean,
  disabledReason: ProviderDisableReason | null,
  operator: string | null,
  /** 运营看得懂的名字(`providerLabel`),由路由层传进来 —— `src/lib` 不许引厂商展示模块(gameHall 守卫)。 */
  name: string = provider,
): Promise<ProviderIntegrationView> {
  if (!isRegisteredProvider(provider)) throw new Error(`供应商 ${provider} 未登记`);
  await surfacing(() => updateProviderIntegration(provider, (d) => {
    d.enabled = enabled;
    d.disabledReason = enabled ? null : disabledReason;
  }, operator));

  if (!enabled) {
    await deps.fireAlert({
      key: ALERT_KEY(provider),
      severity: 'warn',
      title: `游戏供应商 ${name} 的连接已被关闭`,
      detail: `${operator ?? '系统'} 在平台后台关闭了 ${name} 的连接,原因:${disableReasonLabel(disabledReason)}。`
        + '该供应商全部游戏从此不能开新局(启动 / 钱包认证 / 下注拒);在飞的派彩、结算、冲正、退款照常。',
      href: '/platform/providers',
    });
  } else {
    await deps.clearAlert(ALERT_KEY(provider), `游戏供应商 ${name} 的连接已重新开启`);
  }
  return providerIntegrationView(provider);
}

// ── EliteHubz 试玩通道开关(task-07,裁决 D-16)────────────────────────────────
//
// 开关**长在 EliteHubz 那张卡上**(配置项的入口要长在它所属的对象上)。判定在 `ehDemoSpec.ehDemoState`
// (纯层),读写在 `ehDemo.ts`(SystemState 键 + 写审计),
// 这里只做两件事:把「只有 EliteHubz 有试玩通道」这条口径挡在操作层,以及给路由一个与其它动作同形的入口。

/** 当前通道状态(总闸 + 后台开关合并)。 */
export async function ehDemoChannelState(): Promise<EhDemoState> {
  return ehDemoStateNow();
}

/** 改后台开关。只接受 EliteHubz —— 别家没有这条通道,传错 provider 直接人话拒绝。 */
export async function setEhDemoChannel(provider: string, on: boolean, operator: string): Promise<EhDemoState> {
  if (provider !== ELITEHUBZ_PROVIDER) throw new DomainError('只有 EliteHubz 有试玩通道开关');
  return setEhDemoAdminOn(on, operator);
}

// ── 参数 ────────────────────────────────────────────────────────────────────

export interface ProviderConfigPatch {
  /** 字段键 → 新值。密钥项:空串 = 不改(界面留空);非密钥项:空串 = 清除。 */
  set: Record<string, string>;
  /** 要清除的密钥项键名(界面上的「清除」按钮)。 */
  clearSecrets: string[];
}

/** 保存参数。未登记的键由写入口拒绝(人话异常),这里不静默过滤 —— 静默过滤是「保存了却没生效」。 */
export async function saveProviderConfig(
  provider: string,
  patch: ProviderConfigPatch,
  operator: string | null,
): Promise<ProviderIntegrationView> {
  if (!isRegisteredProvider(provider)) throw new Error(`供应商 ${provider} 未登记`);
  // ── 下限在**保存的那一刻**判(task-20)────────────────────────────────────
  // 「fail-closed 的前置配置要在运营按下那个让它生效的按钮时校验,而不是等到跑的时候静默跳过」
  // (change-discipline「配置 = 手写正确」)。等到调度器再夹一下的形态是:运营填了 10 分钟、
  // 保存成功、界面显示 10 分钟,而实际按 60 分钟跑 —— 没有任何信号回到人。
  if (Object.prototype.hasOwnProperty.call(patch.set, SYNC_INTERVAL_FIELD)) {
    const err = validateSyncInterval(patch.set[SYNC_INTERVAL_FIELD]);
    if (err) throw new DomainError(err);
  }
  // 数值字段(阈值四格 + 分成率)同一条判据:读方采纳不了的值,保存时就拒(T02,盘点 #19)。
  // 解析只许走读方那几个函数(`providerConfigFieldSpec` 文件头),这里只接线。
  for (const [k, v] of Object.entries(patch.set)) {
    const err = providerFieldError(k, v);
    if (err) throw new DomainError(err);
  }
  const secret = new Set(PROVIDER_FIELDS[provider].filter((f) => f.secret).map((f) => f.key));
  await surfacing(() => updateProviderIntegration(provider, (d) => {
    for (const [k, v] of Object.entries(patch.set)) {
      if (secret.has(k) && v.trim() === '') continue;   // 留空 = 不改
      d.config[k] = v;
    }
    for (const k of patch.clearSecrets) delete d.config[k];
  }, operator));
  return providerIntegrationView(provider);
}


// ── 立即同步(task-20)────────────────────────────────────────────────────────

/**
 * 「立即同步」:**按登记表调**,不给每家写一遍。
 *
 * 函数本体在 `integrations/providerRegistry.PROVIDER_ADAPTERS[p].syncCatalog`(task-13 建的那张表,
 * 纯表 `providerCapabilities.catalogSync` 记着同一个函数的名字,守卫逐字比对)——
 * 这里出现任何 `provider === 'xxx'` 的分支都是错的:接第四家时那种分支不会红,只会静默少一家。
 *
 * ── 三道闸的顺序是有讲究的 ─────────────────────────────────────────────────
 * ① 没有目录同步的家 → 直接拒(界面上那种家**根本不渲染按钮**,这里是第二道);
 * ② **供应商开不了新局 → 拒**。目录同步在出站分类表里归**玩法侧**(关闭时调度器就是停它的),
 *    按钮要是能绕过去,就等于同一件事有两个相反的答案 —— 运营关了这家,我方还在打对方。
 *    拒的话要说清是哪一档(用与拨测行同一份 `CLOSED_STATE_LABEL`,运营看到的词是一致的)。
 * ③ 最后才**计限流**。放在最后是有意的:被②拒掉的那次一次出站都没发生,不该占掉这一小时的额度。
 *
 * 限流本身走 `persistentRateLimit`(数据库计数,多实例不漂)—— 由**路由层**做,
 * 不在这里:`src/app/api` 那一层已经为「测试连接」写了同一形状,两处各写一套计数才是问题。
 */
export async function assertCatalogSyncAllowed(provider: string): Promise<() => Promise<unknown>> {
  if (!isRegisteredProvider(provider)) throw new DomainError(`供应商 ${provider} 未登记`);
  // **动态 import 是有意的**:`providerRegistry` 挂着三家聚合器与目录同步函数,它们的引用链上
  // 有模块在**加载时**就把目录缓存面注册进去(`games.ts` / `gameCategories.ts` / `gameVendors.ts`)。
  // 静态引进来的话,本文件的每一个消费方(后台页、四个接口)都会被迫加载那一整片,
  // 而单测里那几个先注册的面会打到真 prisma 上 —— 实测当场把 7 条既有用例弄红。
  // 这颗按钮一小时最多点一次,一次动态 import(之后走模块缓存)不值得为它换掉整张图。
  const { adapterOf } = await import('@/integrations/providerRegistry');
  const adapter = adapterOf(provider);
  if (!adapter?.syncCatalog) {
    throw new DomainError(`${provider} 没有目录同步 —— 这家的游戏清单不是我方主动拉的,没有可以「立即」做的事`);
  }
  const integ = await getProviderIntegration(provider);
  if (integ.state !== 'enabled') {
    const why = CLOSED_STATE_LABEL[integ.state] ?? '供应商开不了新局';
    throw new DomainError(`没有出站:${why} —— 目录同步属玩法侧,供应商开不了新局时定时任务本来也是停的。`
      + '先把这家开起来再同步。');
  }
  return adapter.syncCatalog;
}

export async function syncProviderCatalog(provider: string, operator: string | null): Promise<SyncRunResult> {
  const syncCatalog = await assertCatalogSyncAllowed(provider);
  const started = deps.now();
  const raw = await syncCatalog();
  const counts = syncCounts(raw);
  await surfacing(() => updateProviderIntegration(provider, (d) => {
    // 复用「最近一次测试」那一格:运营看的是同一个问题(上次跟对方打交道是什么时候、结果如何)。
    // 起两格的话卡片上会有两行日期,而它们讲的是一回事。
    d.lastCheck = {
      at: new Date(deps.now()),
      ok: true,
      detail: `立即同步 · ${Math.max(0, deps.now() - started)}ms · `
        + (counts.length > 0 ? counts.map((c) => `${c.label} ${c.value}`).join(' · ') : JSON.stringify(raw).slice(0, 300)),
    };
  }, operator));
  return {
    provider,
    ms: Math.max(0, deps.now() - started),
    counts,
    raw: JSON.stringify(raw ?? null).slice(0, 500),
  };
}

/**
 * 这家有没有目录同步。**读的就是客户端那张纯表**(`PROVIDER_CAPS.catalogSync` + `CATALOG_SYNC`),
 * 与页面判断渲不渲染按钮用的是同一个事实 —— 两边各判各的形态是「按钮在,点了说没有」。
 * 那张纯表与服务端 `providerRegistry` 的键集由 `test/providerRegistry.test.ts` 钉住相等。
 */
export function hasCatalogSync(provider: string): boolean {
  return Boolean(PROVIDER_CAPS[provider]?.catalogSync) && Boolean(CATALOG_SYNC[provider]);
}

// ── 视图附加:在库多少款、多少款被租户上架 ──────────────────────────────────

export interface ProviderLibraryStats {
  /** 平台目录里该供应商的游戏数(含停用 / 对方下架的)。 */
  inLibrary: number;
  /** 被**至少一个**租户上架的款数(按游戏去重,不是租户×游戏的行数)。 */
  publishedByTenants: number;
}

/**
 * 两个计数。`tenantFilter` 由调用方从 `adminScope` 派生传入(平台 = `{}`)——
 * 这一页只有平台能进,但作用域仍写在查询点上(隔离规则:作用域要写在查询点上,别藏进函数里)。
 */
export async function providerLibraryStats(
  provider: string,
  tenantFilter: { tenantId?: string },
): Promise<ProviderLibraryStats> {
  const prefix = PROVIDER_CAPS[provider]?.codePrefix;
  if (!prefix) return { inLibrary: 0, publishedByTenants: 0 };
  const [inLibrary, published] = await Promise.all([
    prisma.providerGame.count({ where: { provider } }),
    prisma.tenantGame.findMany({
      where: { ...tenantFilter, published: true, gameCode: { startsWith: `${prefix}:` } },
      select: { gameCode: true },
      distinct: ['gameCode'],
    }),
  ]);
  return { inLibrary, publishedByTenants: published.length };
}

export interface ProviderConsoleCard extends ProviderIntegrationView {
  stats: ProviderLibraryStats;
}
// 服务端卡片 + 路由层补的 `name` 必须能原样当成客户端那份 JSON 形状用 ——
// 两边各长各的话,页面读到的是 undefined 而 typecheck 全绿。
type _CardShapeCheck = (ProviderConsoleCard & { name: string }) extends ProviderCardJson ? true : never;
const _cardShapeOk: _CardShapeCheck = true;
void _cardShapeOk;

/**
 * 一张卡 = 脱敏视图 + 两个计数。**四个接口回卡片都必须走这里**(GET 列表、PUT、toggle 各自回的卡
 * 会被前端原地换进列表;2026-09-04 实机撞到:toggle 只回了视图没回 `stats`,前端换卡后读
 * `stats.inLibrary` 当场白屏 —— typecheck 看不见,因为响应体到前端是 any)。
 * 显示名由路由层用 `providerLabel` 补(`src/lib` 不许引厂商展示模块,gameHall 守卫钉着)。
 */
export async function providerConsoleCard(provider: string, tenantFilter: { tenantId?: string }): Promise<ProviderConsoleCard> {
  const [view, stats] = await Promise.all([providerIntegrationView(provider), deps.libraryStats(provider, tenantFilter)]);
  return { ...view, stats };
}

/** GET 用的整份视图:每家一张卡。**不含密钥**(视图函数已脱敏)。 */
export async function listProviderConsole(tenantFilter: { tenantId?: string }): Promise<ProviderConsoleCard[]> {
  return Promise.all(Object.keys(PROVIDER_FIELDS).map((p) => providerConsoleCard(p, tenantFilter)));
}

// ── 给游戏库用:此刻各家的四态 + 游戏码 → 供应商 ─────────────────────────────

/** 每个已登记供应商此刻的四态。游戏库两侧的页面把它传给 `GamesClient`,上架路由用它拦新上架。 */
export async function providerStatesMap(): Promise<Record<string, IntegrationState>> {
  const entries = await Promise.all(Object.keys(PROVIDER_FIELDS).map(async (p) => [p, await providerState(p)] as const));
  return Object.fromEntries(entries);
}

/** 平台游戏码 → 供应商键(按 `PROVIDER_CAPS` 的前缀)。自研 / 六合彩等没有前缀的返回 null。 */
export function providerOfGameCode(code: string): string | null {
  for (const [p, caps] of Object.entries(PROVIDER_CAPS)) {
    if (code.startsWith(`${caps.codePrefix}:`)) return p;
  }
  return null;
}
