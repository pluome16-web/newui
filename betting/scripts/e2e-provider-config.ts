// 供应商接入面 · **配置层** E2E(betting_test 专用;供应商接入面 task-10,PRD §8)。
//
// 一个场景,纯服务层,不需要实例:
//
//  ① **自愈导入(PRD R5)**:空库 + 有 env → 首次读取后行被创建、`configSource='env-migrated'`、
//     密钥入库是密文、审计只记键名不记值、三家适配器的取值与迁移前一致;
//     **第二次读取不再碰 env**(env 改了 / 删了都不影响);空库 + 无 env → 建空行、fail-closed。
//     为什么值得一条 E2E:这是全项目唯一还读那几个 env 的地方,只在「行不存在」那一瞬发生一次。
//     它错了的形态不是报错,是「上线那天旧 env 没导进来,三家全部 1003」或「导进来了但每次读都
//     重新导,env 一改库里的值就被覆盖 —— 后台改的密钥被 .env 里的旧值悄悄打回」。
//
// ── 夹具纪律 ────────────────────────────────────────────────────────────────
// `ProviderIntegration` 是平台级单例(一家一行)。进门拍快照,`finally` 原样放回,
// 异常出口同样放回(`--fault=selfheal-mid` 可注入异常做收尾证伪)。
// 本场景要「空库」,只能直接删那一行 —— 写入口没有删除动作;删与复原都收在
// `providerIntegrationFixture.ts`,业务写一律走写入口。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-provider-config.ts
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import {
  getProviderIntegration, ensureProviderIntegration, updateProviderIntegration, _clearProviderIntegrationCacheForTest,
} from '../src/lib/providerIntegration';
import { PROVIDER_FIELDS } from '../src/lib/providerIntegrationSpec';
import { isEncrypted } from '../src/lib/secretBoxSpec';
import { cgConfigured, cgSecretKey, cgOperatorId, cgApiBase } from '../src/integrations/cryptogame/signing';
import { snapshotIntegrationRow, restoreIntegrationRow, fault } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (m: string) => { console.log('  ✓', m); passed++; };

/** 三家 legacy env 键(只在自愈导入那一瞬被读)。从字段清单取,不手抄键名。 */
const CG_ENV_KEYS = PROVIDER_FIELDS[CRYPTOGAME_PROVIDER]
  .map((f) => f.legacyEnv)
  .filter((e): e is string => e !== null);   // `null` = 不是从 env 迁来的项(如同步周期)

function setCgEnv(values: Partial<Record<'CRYPTOGAME_API_BASE' | 'CRYPTOGAME_OPERATOR_ID' | 'CRYPTOGAME_SECRET_KEY' | 'CRYPTOGAME_CURRENCY', string>> | null): void {
  for (const k of CG_ENV_KEYS) delete process.env[k];
  if (values) for (const [k, v] of Object.entries(values)) process.env[k] = v;
}

// ── ① 自愈导入 ───────────────────────────────────────────────────────────────
async function selfHealImport(): Promise<void> {
  const start = new Date();
  const ENV_A = { CRYPTOGAME_API_BASE: 'http://127.0.0.1:9/e2e-selfheal-A', CRYPTOGAME_OPERATOR_ID: 'op_selfheal_A', CRYPTOGAME_SECRET_KEY: 'selfheal-secret-A', CRYPTOGAME_CURRENCY: 'USD' };
  const ENV_B = { CRYPTOGAME_API_BASE: 'http://127.0.0.1:9/e2e-selfheal-B', CRYPTOGAME_OPERATOR_ID: 'op_selfheal_B', CRYPTOGAME_SECRET_KEY: 'selfheal-secret-B', CRYPTOGAME_CURRENCY: 'EUR' };
  const auditCount = () => prisma.auditLog.count({ where: { action: 'provider_integration.env_migrated', targetId: CRYPTOGAME_PROVIDER, createdAt: { gte: start } } });

  // 空库:删掉那一行(唯一需要直写的动作,见文件头)
  await prisma.providerIntegration.deleteMany({ where: { provider: CRYPTOGAME_PROVIDER } });
  _clearProviderIntegrationCacheForTest();
  setCgEnv(ENV_A);

  // 首次读取 → 建行 + 导入
  const r1 = await getProviderIntegration(CRYPTOGAME_PROVIDER);
  assert.equal(r1.readError, null, '首读不许失败');
  assert.equal(r1.configured, true, '导入后必填齐 = 已配置');
  assert.equal(r1.state, 'enabled', '与迁移前一致:那时「配没配」就是开关,必填齐了就算接通');
  assert.deepEqual(
    { apiBase: r1.values.apiBase, operatorId: r1.values.operatorId, secretKey: r1.values.secretKey, currency: r1.values.currency },
    { apiBase: ENV_A.CRYPTOGAME_API_BASE, operatorId: ENV_A.CRYPTOGAME_OPERATOR_ID, secretKey: ENV_A.CRYPTOGAME_SECRET_KEY, currency: 'USD' },
    '四个键逐个等于 env 里的值',
  );
  const row1 = await prisma.providerIntegration.findUnique({ where: { provider: CRYPTOGAME_PROVIDER } });
  assert.ok(row1, '行必须被创建');
  assert.equal(row1.configSource, 'env-migrated', '来源标 env-migrated');
  assert.equal(row1.enabled, true);
  assert.equal(row1.updatedBy, null, '自愈导入没有操作人');
  const cfg1 = row1.config as Record<string, unknown>;
  assert.equal(cfg1.operatorId, ENV_A.CRYPTOGAME_OPERATOR_ID, '非密钥项明文落库');
  assert.ok(isEncrypted(cfg1.secretKey), '**密钥项入库必须是密文**');
  assert.notEqual(cfg1.secretKey, ENV_A.CRYPTOGAME_SECRET_KEY, '密文不等于明文');
  assert.ok(!JSON.stringify(cfg1).includes(ENV_A.CRYPTOGAME_SECRET_KEY), '配置整包里不许出现明文密钥');
  ok('自愈导入:空库 + 有 env → 首读建行、env-migrated、必填齐即 enabled、密钥入库为密文');

  // 审计:只记键名,绝不记值
  assert.equal(await auditCount(), 1, '恰好一条 env_migrated 审计');
  const audit = await prisma.auditLog.findFirst({ where: { action: 'provider_integration.env_migrated', targetId: CRYPTOGAME_PROVIDER, createdAt: { gte: start } } });
  const meta = (audit?.metadata ?? {}) as { importedKeys?: string[]; configSource?: string };
  assert.deepEqual([...(meta.importedKeys ?? [])].sort(), ['apiBase', 'currency', 'operatorId', 'secretKey'], '审计记的是导了哪些键');
  assert.equal(meta.configSource, 'env-migrated');
  assert.ok(!JSON.stringify(audit?.metadata ?? {}).includes(ENV_A.CRYPTOGAME_SECRET_KEY), '审计里不许出现密钥值');
  assert.ok(!JSON.stringify(audit?.metadata ?? {}).includes(String(cfg1.secretKey)), '审计里连密文都不记');
  ok('自愈导入:审计一条、只记键名、明文与密文都不出现');

  // 行为与迁移前一致:三家适配器的同步取值拿到的就是这份
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER);
  assert.equal(cgConfigured(), true, 'cgConfigured() 与迁移前一致');
  assert.equal(cgSecretKey(), ENV_A.CRYPTOGAME_SECRET_KEY, 'cgSecretKey() 解出的是导入时的明文');
  assert.equal(cgOperatorId(), ENV_A.CRYPTOGAME_OPERATOR_ID);
  assert.equal(cgApiBase(), ENV_A.CRYPTOGAME_API_BASE);
  ok('自愈导入:适配器取值(cgConfigured / cgSecretKey / cgOperatorId / cgApiBase)与迁移前一致');

  // **第二次读取不再碰 env**:env 换成另一套,清缓存再读 —— 还是第一套
  setCgEnv(ENV_B);
  _clearProviderIntegrationCacheForTest();
  const r2 = await getProviderIntegration(CRYPTOGAME_PROVIDER);
  assert.equal(r2.values.secretKey, ENV_A.CRYPTOGAME_SECRET_KEY, 'env 改了,库里的值不动(不是双源)');
  assert.equal(r2.values.operatorId, ENV_A.CRYPTOGAME_OPERATOR_ID);
  assert.equal(r2.values.currency, 'USD', '连选填项也不跟 env 走');
  const row2 = await prisma.providerIntegration.findUnique({ where: { provider: CRYPTOGAME_PROVIDER } });
  assert.equal(row2?.updatedAt.getTime(), row1.updatedAt.getTime(), '第二次读取一个字节都没写');
  assert.equal(row2?.configSource, 'env-migrated');
  assert.equal(await auditCount(), 1, '没有第二条导入审计');
  // env 整个删掉,再读 —— 照样是第一套(读路径不依赖 env 存在)
  setCgEnv(null);
  _clearProviderIntegrationCacheForTest();
  const r3 = await getProviderIntegration(CRYPTOGAME_PROVIDER);
  assert.equal(r3.configured, true, 'env 删光了也照常读得出');
  assert.equal(r3.values.secretKey, ENV_A.CRYPTOGAME_SECRET_KEY);
  ok('自愈导入:第二、三次读取不碰 env(env 改了 / 删了都不影响,行零改动,零新审计)');

  fault('selfheal-mid');

  // 空库 + **无 env** → 建一行空配置,fail-closed,不抛
  await prisma.providerIntegration.deleteMany({ where: { provider: CRYPTOGAME_PROVIDER } });
  _clearProviderIntegrationCacheForTest();
  const r4 = await getProviderIntegration(CRYPTOGAME_PROVIDER);
  assert.equal(r4.readError, null, '无 env 不是读失败,是未配置');
  assert.equal(r4.configured, false);
  assert.equal(r4.state, 'unconfigured');
  assert.deepEqual([...r4.missing].sort(), ['apiBase', 'operatorId', 'secretKey'], '缺的正是三个必填项');
  const row4 = await prisma.providerIntegration.findUnique({ where: { provider: CRYPTOGAME_PROVIDER } });
  assert.equal(row4?.configSource, 'admin', '没导到东西就是 admin(等运营来填)');
  assert.equal(row4?.enabled, false, '空行 fail-closed');
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER);
  assert.equal(cgConfigured(), false, '适配器同样 fail-closed');
  assert.equal(cgSecretKey(), '', '密钥取值为空串,不是别的什么兜底');
  // 建空行时写入口**同样**记一条 `env_migrated` 审计,只是 `importedKeys` 为空、`configSource=admin`
  //(task-02 的实现;动作名与内容不一致这一点已在 task-10 回复里交底,不在本单触碰面)。
  // 这里钉住的是「它没把空导入伪装成导入成功」:键名清单必须为空、来源必须是 admin。
  assert.equal(await auditCount(), 2, '空行同样留一条审计(第二条)');
  const emptyAudit = await prisma.auditLog.findFirst({ where: { action: 'provider_integration.env_migrated', targetId: CRYPTOGAME_PROVIDER, createdAt: { gte: start } }, orderBy: { createdAt: 'desc' } });
  const emptyMeta = (emptyAudit?.metadata ?? {}) as { importedKeys?: string[]; configSource?: string; enabled?: boolean };
  assert.deepEqual(emptyMeta.importedKeys, [], '空导入的审计里键名清单为空');
  assert.equal(emptyMeta.configSource, 'admin'); assert.equal(emptyMeta.enabled, false);
  ok('自愈导入:空库 + 无 env → 空行 admin、unconfigured、取值为空(fail-closed,不抛);审计如实记「零键导入」');
}

async function main() {
  const envBefore = Object.fromEntries(CG_ENV_KEYS.map((k) => [k, process.env[k]]));
  const cgBefore = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  try {
    await selfHealImport();
    console.log(`\n✅ 供应商接入配置 E2E 通过(${passed} 组断言)\n`);
  } finally {
    // 收尾挂在「跑完」上:该行原样放回(含 configSource / updatedAt / 原密文),env 复原
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, cgBefore);
    for (const [k, v] of Object.entries(envBefore)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('❌ 供应商接入配置 E2E 失败:', e); process.exit(1); });
