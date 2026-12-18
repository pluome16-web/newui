// E2E 的**供应商接入行夹具**(betting_test 专用;供应商接入面 task-10)。
//
// ── 为什么要有这个文件 ──────────────────────────────────────────────────────
// 凭据搬进后台(`ProviderIntegration` 表)之后,E2E 不能再靠「设几个环境变量」把请求指向
// 本地模拟服务器 —— 配置层已经不读 env 了,而**PO 拍板(决定 #13)禁止为了修红给配置层加
// env 回退**(那正好把双源带回来,且没人会发现)。所以每个要跟三家打交道的脚本都得
// **写那一行**。写的动作只许经唯一写入口 `updateProviderIntegration`(task-02),
// 不许裸 `prisma.providerIntegration.create` —— 裸写绕过加密、审计与目录缓存失效,
// 表现是「脚本绿了,而生产同样的写法会把明文密钥落进库」。
//
// 这一行是**平台级单例**(一家一行,所有租户共用),不像租户那样能「自建、跑完删掉」。
// 所以夹具纪律在这里的形状是:**进门先拍快照,出门原样放回** —— 收尾挂在「跑完」上
//(finally),不是挂在「跑绿」上;异常出口同样放回,不然下一条脚本拿到的是上一条改过的行,
// 而它红的时候报错指向签名 / 未配置,没有一句会说「你的夹具被上一个脚本改了」。
//
// ── 为什么项目里那条「整个租户自建、跑完删掉」的纪律在这里**结构性地不成立** ──────
// `ProviderIntegration` 的主键是 `provider`,**全库一行、没有 `tenantId`**
//(取证:`awk '/^model ProviderIntegration \{/,/^\}/' prisma/schema.prisma`)。
// `scripts/e2eFixture.ts` 的 `fixtureTenant`(自建租户、跑完删掉)靠的是「我的数据都挂在
// 我自己的租户下」—— 这一行没有租户这个维度可挂,自建租户在结构上躲不开它。
//
// 而**快照/复原也不够**:它保证「我跑完把它放回去」,不保证「我跑的时候没有别人也在改」。
// 两个会话的快照-改-复原区间一交叠,后放回的那个把先放回的覆盖掉,而两边都以为自己复原了。
// 2026-09-05 实撞(战役 L-17):T02 把 EliteHubz 那一行指向自己的 mock,T03 同时段跑
// 「启动成功才发埋点」—— 本机根本没有对方凭据,而那款游戏**真的启动成功了**,它顺着 T02 的
// mock 走通。T03 差一点把这次成功当成自己的正向用例,是它自己查了那一行**十分钟内被改过两次**
// 才发现。**假绿只差一步。**
//
// 所以本夹具在拍快照**之前**先取一把「占用标记」(见下方 `acquireClaim`):
// 拿不到就**直接失败**,不排队等、不静默继续 —— 排队等会让回归莫名其妙地慢,
// 而且掩盖了「两个会话在抢」这件事本身,那才是要被看见的信号。
//
// ── 两类动作,两种手段(刻意分开)────────────────────────────────────────────
//  · **业务写**(配凭据 / 开关):走 `updateProviderIntegration`,与生产同一条路。
//  · **夹具复原**(把行恢复成进门时的字节,含 `configSource` / `updatedAt` / 原密文):
//    写入口做不到 —— 它会把 `configSource` 改成 `admin`、把 `updatedAt` 刷成现在。
//    所以复原用 Prisma 直写。**只有这一处**;守卫 `test/providerIntegration.test.ts`
//    扫的是 `src/`,脚本不在其扫描面 —— 这是有意的:夹具复原不是业务写。
//
// ── 加密密钥 ─────────────────────────────────────────────────────────────────
// 密钥项经 `secretBox` 加密,而它在 `CUSTODY_ENC_KEY` 缺席时**直接抛**(fail-closed,对的)。
// ⚠️ 勘误(2026-09-13,战役「聚合器加密密钥透传」T01 · 台账 D-214):本段原写「import `src/lib/prisma` 时 Prisma Client 会把 `.env` 整份装进 `process.env`」。
// 勘误:这句不成立 —— 指挥官实测三个时点(进程起始 / import @prisma/client 之后 / import src/lib/prisma 之后)process.env 里都没有这把钥匙。
// 勘误:本段原还写着下面有一行 `??=` 兜一把 E2E 专用钥匙 —— 那一行已删:它在 shell 没 export 钥匙的机器上**恒生效**,
// 勘误:于是脚本用专用钥匙、测试实例(`next start` 读 .env)用真钥匙,两边各一把 —— 按本文件原注释的推演,HTTP 层回调会 1003(T01 未跑 HTTP 层实测)。
// 这把钥匙**真实的来源**只有三条,都在本文件之外:
//  · 经回归聚合器跑(`npm run test:rewards`):由 `scripts/e2eEnvFill.mjs` 从 `.env` 补缺进聚合器、再传给每一步;
//    shell 里另有一把与 .env 不一致时聚合器直接拒绝运行;
//  · 单独跑某个脚本:只来自 shell —— 没 export 就红在「CUSTODY_ENC_KEY 未配置」,**那是诚实的红**,
//    比「脚本与实例各用一把」好(后者红在离加密很远的地方);
//  · CI:workflow 现造一把喂给全部步骤。
// 实例(`next start`)自己读 .env。**本文件不许再给这把钥匙兜底**(`test/providerIntegrationFixture.test.ts` 钉着)。
// ⚠️ HTTP 层 E2E 的**验签方是另一个进程**(`:3101` 实例):单跑 HTTP 脚本时别给脚本单独塞一把钥匙,
// 那会让脚本写进去的密文实例解不开 → fail-closed → 全部回调 1003。
import { hostname } from 'node:os';
import { relative, isAbsolute } from 'node:path';
import { Prisma, type ProviderIntegration } from '@prisma/client';
import { prisma } from '../src/lib/prisma';
import {
  updateProviderIntegration, _clearProviderIntegrationCacheForTest, type ResolvedIntegration,
} from '../src/lib/providerIntegration';
import type { ProviderDisableReason } from '../src/lib/providerIntegrationSpec';
import { bumpCatalogCache, invalidateLocalCatalogCache } from '../src/lib/catalogCache';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

// ── 占用标记(2026-09-06,战役 task-18)────────────────────────────────────────
// 一行 `SystemState`,key = `e2efixture:providerIntegration:<provider>`,
// value = 占用者的**脚本名 + 进程号 + 主机 + 取得时刻**(JSON)。
// 取占用靠主键冲突做原子性:`create` 撞 P2002 就是「已经有人占着」。

const CLAIM_PREFIX = 'e2efixture:providerIntegration:';

/**
 * 陈旧占用的**自动接管**阈值。死进程(Ctrl-C / SIGKILL / 机器睡死)不会释放,
 * 没有这一档的话第一次崩溃就把这条路永久堵死,而堵住的表现出现在**下一个人**身上。
 *
 * 取 15 分钟的理由:三家里最慢的那条 HTTP E2E(`e2e-elitehubz`,含起 mock 服务器、
 * 等实例 5 秒缓存过期、五动词链路)本机实测约 20 秒量级,离 15 分钟有两个数量级的余量 ——
 * **阈值必须远大于最慢的一次正常运行**,否则会在一条跑得慢的脚本头上把锁抢走,
 * 那比没有锁更糟(两个进程都以为自己独占)。同时它又要短到「人不会为此等太久」:
 * 15 分钟内没释放,基本可以断定那个进程已经不在了。
 */
export const STALE_CLAIM_MS = 15 * 60_000;

/** 这一行的占用标记 key(守卫与证伪脚本要用同一份口径,所以导出)。 */
export function claimKeyOf(provider: string): string { return `${CLAIM_PREFIX}${provider}`; }

interface ClaimBody { script: string; pid: number; host: string; at: string }

/** 本进程当前持有的占用:provider → 写进去的那串 value(**原样**,用于比对式释放)。 */
const heldClaims = new Map<string, string>();

/** 谁在跑。`process.argv[1]` 是被 tsx 执行的那个脚本。 */
function currentScript(): string {
  const raw = process.argv[1] ?? '(unknown)';
  if (!isAbsolute(raw)) return raw;
  const rel = relative(process.cwd(), raw);
  return rel && !rel.startsWith('..') ? rel : raw;
}

function describeAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

/**
 * 占用者的取得时刻。**优先读 value 里的 `at`**,解析不出来才退回 `updatedAt` ——
 * 反过来的话「把取得时刻改早以模拟死进程」这件事做不到(`updatedAt` 是 `@updatedAt`,
 * 一改就被刷成现在),过期接管那条路就永远验不了。
 */
function claimAgeMs(row: { value: string; updatedAt: Date }): { body: Partial<ClaimBody>; ageMs: number } {
  try {
    const body = JSON.parse(row.value) as ClaimBody;
    const at = Date.parse(body.at);
    if (Number.isFinite(at)) return { body, ageMs: Date.now() - at };
    return { body, ageMs: Date.now() - row.updatedAt.getTime() };
  } catch {
    return { body: {}, ageMs: Date.now() - row.updatedAt.getTime() };
  }
}

function who(body: Partial<ClaimBody>): string {
  return `${body.script ?? '(脚本名未知)'}(pid ${body.pid ?? '?'} @ ${body.host ?? '?'})`;
}

/**
 * 取占用。**拿不到就抛**,不排队、不静默继续。
 * 超过 `STALE_CLAIM_MS` 的占用视为死进程留下的,可接管(并在日志里写明接管了谁)。
 */
async function acquireClaim(provider: string): Promise<void> {
  const key = claimKeyOf(provider);
  const value = JSON.stringify({
    script: currentScript(), pid: process.pid, host: hostname(), at: new Date().toISOString(),
  } satisfies ClaimBody);

  try {
    // 先 create 再看撞不撞,而不是「先查再插」—— 后者两个进程会同时看到「没人占」。
    // ⚠️ 撞号时 Prisma 会自己在 stderr 打一行 `prisma:error … Unique constraint failed`,
    //    那是**预期路径**的噪音,不是缺陷;真正给人看的话在下面那条 Error 里。
    await prisma.systemState.create({ data: { key, value } });
    heldClaims.set(provider, value);
    return;
  } catch (e) {
    const known = e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
    if (!known) throw e;
  }

  const row = await prisma.systemState.findUnique({ where: { key } });
  if (!row) {
    // 撞号之后那一行又没了 = 占用者恰好在这两句之间释放了。再取一次,**只此一次**——
    // 循环重试就成了「排队等」,而那正是本机制刻意不做的事。
    await prisma.systemState.create({ data: { key, value } });
    heldClaims.set(provider, value);
    return;
  }

  const { body, ageMs } = claimAgeMs(row);
  if (ageMs < STALE_CLAIM_MS) {
    throw new Error(
      `「${provider}」的供应商接入行正被 ${who(body)} 占用,已 ${describeAge(ageMs)} —— 本脚本拒绝继续。\n`
      + `  这一行是**全库唯一一行**(ProviderIntegration 主键是 provider,没有租户维度),`
      + `两个脚本同时改它 = 后跑的那个顺着前一个的 mock 走通,而它会把这次成功当成自己的正向用例(2026-09-05 实撞)。\n`
      + `  → 等它跑完再来(本夹具刻意**不排队等**:等待会掩盖「两个会话在抢」这件事本身);\n`
      + `  → 若确认那个进程已死(\`ps -p ${body.pid ?? '<pid>'}\`),手工清掉这一行:\n`
      + `     psql "$DATABASE_URL" -c "delete from \\"SystemState\\" where key = '${key}'"\n`
      + `  → 或者干脆等:超过 ${Math.round(STALE_CLAIM_MS / 60_000)} 分钟未释放的占用会被下一个脚本自动接管,不需要人来清。`,
    );
  }

  // 过期接管:`where` 带上**刚读到的那串 value**,等于一次比较并交换 ——
  // 两个脚本同时判定「它陈旧了」时,只有一个的 count 会是 1。
  const took = await prisma.systemState.updateMany({ where: { key, value: row.value }, data: { value } });
  if (took.count !== 1) {
    throw new Error(
      `「${provider}」的陈旧占用被别的进程抢先接管了(本进程判定它已 ${describeAge(ageMs)})—— 稍后再来。`,
    );
  }
  console.log(`  · 接管了 ${who(body)} 的陈旧占用(已 ${describeAge(ageMs)},超过 ${Math.round(STALE_CLAIM_MS / 60_000)} 分钟阈值),它多半已经死了`);
  heldClaims.set(provider, value);
}

/**
 * 释放。**只删自己那一把**(`where` 带上写进去的原串)——
 * 否则「我的占用被别人过期接管之后,我跑完了顺手把新占用者的锁删掉」,
 * 而那一刻两个进程会同时以为自己独占。
 */
async function releaseClaim(provider: string): Promise<void> {
  const mine = heldClaims.get(provider);
  if (!mine) return;
  heldClaims.delete(provider);
  await prisma.systemState.deleteMany({ where: { key: claimKeyOf(provider), value: mine } });
}

/** 本进程是不是正持有这一家的占用(给写入口做 fail-closed 用)。 */
function holdsClaim(provider: string): boolean { return heldClaims.has(provider); }

/** 进门时的那一行;`null` = 进门时行不存在(复原 = 删掉)。 */
export type IntegrationSnapshot = ProviderIntegration | null;

export async function snapshotIntegrationRow(provider: string): Promise<IntegrationSnapshot> {
  // **先占用,再读**。反过来的话读到的快照可能已经是别人改过的值,
  // 而「原样放回」放回去的就是别人的中间态。
  await acquireClaim(provider);
  return prisma.providerIntegration.findUnique({ where: { provider } });
}

/**
 * 原样放回(字节级:配置整包 / 开关 / 原因 / 来源 / 最近检测 / 操作人 / `updatedAt`)。
 * 之后清本进程快照并 bump 目录缓存版本 —— 直写绕过了写入口,那两件事要自己补,
 * 否则本进程后面的读还是改过的值,而别的实例的大厅目录停在关闭态直到下一次 bump。
 */
export async function restoreIntegrationRow(provider: string, snap: IntegrationSnapshot): Promise<void> {
  // 占用的释放挂在**跑完**上,不是挂在「放回成功」上:放回这一步自己抛的话,
  // 锁会永久留在库里,而下一轮的红出现在**别人**身上(而且报错与占用毫无关系)。
  try {
    await doRestore(provider, snap);
  } finally {
    await releaseClaim(provider);
  }
}

async function doRestore(provider: string, snap: IntegrationSnapshot): Promise<void> {
  if (!snap) {
    await prisma.providerIntegration.deleteMany({ where: { provider } });
  } else {
    const data = {
      enabled: snap.enabled,
      config: snap.config as Prisma.InputJsonValue,
      disabledReason: snap.disabledReason,
      configSource: snap.configSource,
      lastCheckAt: snap.lastCheckAt,
      lastCheckOk: snap.lastCheckOk,
      lastCheckDetail: snap.lastCheckDetail,
      updatedBy: snap.updatedBy,
      updatedAt: snap.updatedAt,
    };
    await prisma.providerIntegration.upsert({ where: { provider }, update: data, create: { provider, ...data } });
  }
  _clearProviderIntegrationCacheForTest();
  invalidateLocalCatalogCache();
  await bumpCatalogCache();
}

export interface ConfigureOpts {
  /** 字段键 → 明文值(密钥项也给明文,写入口负责加密)。空串 = 清除该项。 */
  values: Record<string, string>;
  enabled: boolean;
  /** 关闭时必填(四档之一);开启时不要给。 */
  disabledReason?: ProviderDisableReason | null;
}

/** 业务写:经唯一写入口配凭据 / 拨开关。返回写完后的解析结果(本进程快照已同步)。 */
export async function configureIntegration(provider: string, opts: ConfigureOpts, operator: string): Promise<ResolvedIntegration> {
  // fail-closed:没先 `snapshotIntegrationRow` 取到占用就不许改这一行。
  // 没有这道闸的话,「忘了拍快照」与「拍了快照」在跑绿的那一刻长得一模一样,
  // 而区别要到**别的脚本**红的时候才显出来。
  if (!holdsClaim(provider)) {
    throw new Error(
      `configureIntegration('${provider}') 之前必须先 await snapshotIntegrationRow('${provider}') 取得占用 ——\n`
      + '  这一行是全库唯一一行,没有占用标记就等于允许两个脚本同时改它(见本文件头部注释)。',
    );
  }
  return updateProviderIntegration(provider, (draft) => {
    for (const [k, v] of Object.entries(opts.values)) {
      if (v === '') delete draft.config[k];
      else draft.config[k] = v;
    }
    draft.enabled = opts.enabled;
    draft.disabledReason = opts.enabled ? null : (opts.disabledReason ?? null);
  }, operator);
}

/**
 * 收尾证伪用的故障注入点:命令行带 `--fault=<label>` 时在这一处抛错
 *(`npx tsx scripts/e2e-xxx.ts --fault=after-open-rounds`)。
 * 用途只有一个 —— 验证「异常出口也会收尾」:注入后跑一遍,再查残留必须为 0。
 * 走命令行参数而不是环境变量,是因为部署清单守卫(`test/deploymentConfig.test.ts`)会把 `scripts/`
 * 里每一处对环境变量的读取当成一项部署配置要求登记 —— 一个只给证伪用的开关不该出现在运维清单里。
 *(那道守卫是按文本 grep 的,连注释里写出那个形状都会被数进去 —— 本注释第一版就是这么红的。)
 * 不带参数时是零开销的空函数。
 */
export function fault(label: string): void {
  if (process.argv.includes(`--fault=${label}`)) throw new Error(`--fault 注入:${label}(这是收尾证伪,不是产品缺陷)`);
}
