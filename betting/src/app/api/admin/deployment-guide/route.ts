import { adminScope } from '@/lib/adminScope';
import { geoDatasetStatus } from '@/lib/geoip';
import { acquisitionHealth } from '@/lib/acquisition';
import { hasPermission } from '@/lib/adminSession';
import { prisma } from '@/lib/prisma';
import { tenantById } from '@/lib/tenant';
import { networkConfig } from '@/lib/networks';
import { ALL_NETWORK_SPECS, DERIVATION_PATH, SIGNER_ENV_VARS, payoutSupported } from '@/lib/networkSpec';
import { custodyView } from '@/lib/custody';
import { withdrawalConfig, availablePayoutNetworks, WITHDRAWAL_DEFAULTS } from '@/lib/withdrawals';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { configItemsFor, type ConfigItem } from '@/lib/deploymentConfig';
import { landingOf, type DeployMode } from '@/lib/deployLandingSpec';
import { isInstanceMode } from '@/lib/deploymentMode';
import type { Tenant } from '@prisma/client';
import { isSupportEnabled } from '@/lib/supportIntegration';

// Live data for the in-backoffice 部署指南 page. Two modes by isPlatform:
//  - tenant:   this tenant's own readiness checklist + tenant-only config guide
//  - platform: platform-side self-check + EVERY tenant's readiness (done/not only,
//              never the actual config values) + full (platform + tenant) guide.
// Network specs come from the single source of truth (networkSpec.ts) so nothing drifts.

const WATCH_STALE_MIN = 3;

// Per-tenant readiness — booleans only (platform sees 是否完成, never the values).
function tenantReadiness(tenant: Tenant) {
  const cv = custodyView(tenant);
  const available = availablePayoutNetworks(tenant);
  const items = {
    evmVerified: !!cv.evm?.verified,
    enabled: (cv.enabled ?? []).length > 0,
    rpc: Object.values(cv.rpc ?? {}).some((v) => v?.configured),
    payoutNetworks: available.length > 0,
    signer: !!cv.payoutSecretSet,
  };
  return {
    depositReady: items.evmVerified && items.enabled, // 收款必须项齐
    withdrawalReady: items.payoutNetworks,            // 出款必须项齐
    signerConfigured: items.signer,
    items,
  };
}

function tenantChecklist(tenant: Tenant) {
  const r = tenantReadiness(tenant);
  return [
    { key: 'evm_xpub', label: '收款:EVM xpub 已配置并握手校验', done: r.items.evmVerified, required: true, group: '充值' },
    { key: 'enabled', label: '收款:已启用至少一条充值网络', done: r.items.enabled, required: true, group: '充值' },
    { key: 'rpc', label: '收款:已配置 RPC 节点(留空回退平台默认)', done: r.items.rpc, required: false, group: '充值' },
    { key: 'payout_net', label: '出款:已开放至少一条提现网络', done: r.items.payoutNetworks, required: true, group: '提现' },
    { key: 'signer', label: '出款:signer 鉴权密钥已设(M2 自动出款)', done: r.items.signer, required: false, group: '提现' },
  ];
}


// 配置清单 + **env 是否已配置**(只回布尔 —— 机密值永不出后端)。
// 后台配置项的"是否已配"由各自的就绪判定负责,这里只标注位置与影响。
function configInventory(mode: 'platform' | 'tenant'): Array<ConfigItem & { envConfigured?: boolean; landing?: string }> {
  const has = (k: string) => !!(process.env[k] && process.env[k]!.trim());
  // **落点按本实例的部署形态给**(2026-08-31)。同一项在中心托管与自托管下落点不同,
  // 而页面此前一律显示「服务器配置文件」—— 那是自托管的视角。
  // ⚠️ 这里**不传 fly.toml 的键集合**,因为 `fly.toml` 不在运行镜像里(Dockerfile 没拷它)。
  // 所以页面拿到的是粗一档但仍然正确的说法(「实例环境变量」),精确到
  // 「fly.toml [env] / fly secrets」的那一档只在文档生成时给 —— 那时读得到文件。
  // 判定共用 `landingOf` 这一个函数,两份实现会各自演化成"文档和页面说的不是一回事"。
  const deployMode: DeployMode = isInstanceMode() ? 'instance' : 'central';
  return configItemsFor(mode).map((c) => ({
    ...c,
    landing: landingOf(c, deployMode).label,
    ...(c.where === 'env' ? { envConfigured: has(c.key) } : {}),
  }));
}

/** 租户的**全部必须项**完成度(用户需求点②:平台要看每个租户配到哪一步了)。
 *  只回 done/total,绝不回具体配置值 —— 平台看得到进度,看不到租户的密钥与策略。 */
function tenantRequiredProgress(tenant: Tenant) {
  const cv = custodyView(tenant);
  const wc = withdrawalConfig(tenant);
  const cfg = (tenant.config ?? {}) as Record<string, unknown>;
  const risk = cfg.risk as Record<string, unknown> | undefined;
  // 与 deploymentConfig.ts 里 required=true 的租户项一一对应。
  const checks: Array<{ key: string; done: boolean }> = [
    { key: 'brand', done: typeof cfg.brandName === 'string' && !!cfg.brandName },
    // 2026-08-03 盘点补:上面那句「一一对应」此前是 7 对 8。2026-08-10 这一项由
    // 「客服联系方式」换成「AI 客服接入」—— 判据不是「开关打开」而是**四项配齐且开着**
    // (`isSupportEnabled`),否则一个半开的租户会被算成全绿,而它的玩家一个客服入口都没有。
    { key: 'supportIntegration', done: isSupportEnabled(tenant) },
    { key: 'custody.xpub', done: !!cv.evm?.verified },
    { key: 'custody.networks', done: (cv.enabled ?? []).length > 0 },
    { key: 'withdrawal.networks', done: availablePayoutNetworks(tenant).length > 0 },
    { key: 'withdrawal.limits', done: wc.maxUsd > 0 || wc.dailyMaxUsd > 0 },
    { key: 'games.shelf', done: false }, // 由调用方按 TenantGame 计数填,避免这里 N+1 查询
    { key: 'risk.rules', done: !!risk && Object.keys(risk).length > 0 },
  ];
  return checks;
}

const specTable = () => ALL_NETWORK_SPECS.map((s) => {
  const c = networkConfig(s.network);
  return {
    network: s.network, label: s.label, family: s.family,
    // 多代币之后这里列的是「这条链收得了哪些币」(2026-09-01)。
    // 合约不再是一个 —— 逐个列出来,运维要照着配 env。
    token: `${s.tokens.map((t) => t.symbol).join(' / ')} (${s.tokens[0]?.standard ?? ''})`,
    contract: c.tokens.map((t) => `${t.symbol}=${t.contract}`).join('  '), confirmations: c.confirmations,
    isTestnet: s.isTestnet, payoutSupported: payoutSupported(s.family),
  };
});

const COMMON = () => ({
  networks: specTable(),
  derivationPaths: DERIVATION_PATH,
  signerEnvVars: SIGNER_ENV_VARS,
  defaults: {
    minDepositUsd: 1,
    cryptoAutoApproveMaxUsd: WITHDRAWAL_DEFAULTS.cryptoAutoApproveMaxUsd,
    autoApprove: WITHDRAWAL_DEFAULTS.autoApprove,
  },
});

export async function GET() {
  try {
    const { operator, isPlatform } = await adminScope();

    // ---- Platform backoffice: platform self-check + every tenant's readiness ----
    if (isPlatform) {
      if (!hasPermission(operator, 'tenants.manage')) return jsonError('无权限', 403);

      const heartbeat = await prisma.systemState.findUnique({ where: { key: 'watch:lastTick' } });
      const watchStale = heartbeat ? (Date.now() - heartbeat.updatedAt.getTime()) / 60_000 > WATCH_STALE_MIN : true;
      const has = (k: string) => !!(process.env[k] && process.env[k]!.trim());
      const anyEvmRpc = has('RPC_URL_ETH') || has('RPC_URL_ARB') || has('ALCHEMY_URL_ETH') || has('INFURA_URL_ETH');
      const platformCheck = [
        { key: 'auth_secret', label: '平台预留密钥 AUTH_SECRET 已设置(当前无消费方 —— 会话不用它)', done: has('AUTH_SECRET'), required: false },
        { key: 'watch_secret', label: '扫链鉴权 WATCH_TICK_SECRET 已设置', done: has('WATCH_TICK_SECRET'), required: true },
        // **必须单独配**。不配时托管密文会回退用 AUTH_SECRET 加密,而运维手册要求
        // 「上线前更换 AUTH_SECRET」—— 两条各自正确的指引组合起来,就是所有租户的
        // 收款 xpub 与 RPC 密钥**永久解不开**。交接文档教接手人「打开这一页逐项过」,
        // 而这一页此前**会对一个必然出事的部署显示全绿**(2026-08-03 盘点查出)。
        { key: 'custody_enc_key', label: '托管加密密钥 CUSTODY_ENC_KEY 已单独设置(不配则换 AUTH_SECRET 会让托管密文永久解不开)', done: has('CUSTODY_ENC_KEY'), required: true },
        // **后台域名分离的开关**。机制在 `adminHost.ts`,登录时与每次取会话时都校验 ——
        // 但整套判定在 `PLATFORM_ADMIN_HOST` 未设时**直接短路成"放行"**。
        // 不设的后果不是"少一个功能",是平台后台与租户后台同域名、共用一个会话 cookie:
        // 租户运营在自己的域名下就能打开平台后台的地址。
        // 2026-08-12 查出它此前标着「可选」、`.env.example` 里也没有,而 roadmap 与
        // CHANGELOG 一直写着「生产必须设」—— 三处口径矛盾,于是没人去配(开关建好没开)。
        { key: 'admin_host', label: '平台后台专用域名 PLATFORM_ADMIN_HOST 已设置(不设则平台/租户后台同域名共用会话,域隔离不生效)', done: has('PLATFORM_ADMIN_HOST'), required: true },
        { key: 'watcher_alive', label: `worker 进程心跳存活(<${WATCH_STALE_MIN}min,扫链 + 定时任务同一个进程)`, done: !watchStale, required: true },
        { key: 'default_rpc', label: '平台默认 RPC 已配置(RPC_URL_ETH/ARB;留空则各租户须自带)', done: anyEvmRpc, required: false },
        { key: 'allow_testnet', label: 'ALLOW_TESTNET_DEPOSITS(仅 staging 验证测试网时开)', done: has('ALLOW_TESTNET_DEPOSITS'), required: false },
      ];

      const tenants = await prisma.tenant.findMany({ orderBy: { createdAt: 'asc' }, take: 500 });
      // 上架数一次性聚合,避免逐租户查(N+1)。
      const shelved = await prisma.tenantGame.groupBy({
        by: ['tenantId'], where: { allowed: true, published: true }, _count: { _all: true },
      });
      const shelfBy = new Map(shelved.map((r) => [r.tenantId, r._count._all]));
      const tenantRows = tenants.map((t) => {
        const r = tenantReadiness(t);
        const checks = tenantRequiredProgress(t).map((c) =>
          c.key === 'games.shelf' ? { ...c, done: (shelfBy.get(t.id) ?? 0) > 0 } : c);
        const doneCount = checks.filter((c) => c.done).length;
        return {
          slug: t.slug, name: t.name, ...r,
          requiredDone: doneCount, requiredTotal: checks.length,
          missing: checks.filter((c) => !c.done).map((c) => c.key),
        };
      });

      return jsonOk({
        mode: 'platform',
        watcherLastTick: heartbeat?.updatedAt ?? null,
        platformCheck,
        tenants: tenantRows,
        configItems: configInventory('platform'),
        geo: await geoDatasetStatus(),
        acq: await acquisitionHealth(),
        ...COMMON(),
      });
    }

    // ---- Tenant backoffice: this tenant's readiness + tenant-only guide ----
    if (!hasPermission(operator, 'settings.manage')) return jsonError('无权限', 403);
    const tenant = operator.tenantId ? await tenantById(operator.tenantId) : null;
    if (!tenant) return jsonError('仅租户后台可用', 403);

    const cv = custodyView(tenant);
    const wc = withdrawalConfig(tenant);
    const available = availablePayoutNetworks(tenant);
    const networks = specTable().map((n) => ({
      ...n,
      enabled: (cv.enabled ?? []).includes(n.network),
      payoutEnabled: available.includes(n.network),
    }));

    return jsonOk({
      mode: 'tenant',
      tenantSlug: tenant.slug,
      // 自托管实例的运维走的正是租户视角 —— 地理数据集自检**两种视角都必须有**。
      geo: await geoDatasetStatus(),
      acq: await acquisitionHealth({ tenantId: tenant.id }),
      ...COMMON(),
      networks,
      status: {
        minDepositUsd: cv.minDepositUsd ?? null,
        payoutNetworks: wc.payoutNetworks,
        availablePayoutNetworks: available,
        autoApprove: wc.autoApprove,
        cryptoAutoApproveMaxUsd: wc.cryptoAutoApproveMaxUsd,
      },
      checklist: tenantChecklist(tenant),
      configItems: configInventory('tenant'),
    });
  } catch (e) {
    if (e instanceof Error && e.message === 'FORBIDDEN') return jsonError('无权限', 403);
    return handleError(e);
  }
}
