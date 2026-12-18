// 资金托管页 · 第三方 key 接口 · HTTP 层 E2E(战役「对账优化」T7b §2.7⑦,betting_test 专用)。
// 第①段 TronScan(`setTronScanApiKey`)· 第②段 Etherscan(`setEtherscanApiKey`),同一套断言各跑一遍。
//
// **走真实路由**(真发 HTTP),覆盖任务卡 §2 第①段 7.⑦:
//   · 只写不读:GET 视图里没有 key 原文,只有布尔(`tronScanApiKeySet`)与来源标签(`tronScanApiKeyOrigin`);
//   · 无 `settings.manage` → 403;
//   · 租户 B 的操作员改不了租户 A 的 key(带 `settings.manage` 但 `tenantOnly` 收敛到自己租户);
//   · 审计只记 `set` 布尔,不记值。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(域名分离会把 localhost 上的租户会话挡成 401):
//   rm -rf .next && PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 31xx
//   BASE_URL=http://localhost:31xx npx tsx scripts/e2e-chain-evidence-thirdparty-http.ts
// 会话程序化签发(与既有后台 E2E 同一手法):按 adminSession.ts 的口径插一行 OperatorSession(token 的 sha256),全程不涉及密码。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3102';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

interface Resp { status: number; body: Record<string, unknown> }
async function get(token: string): Promise<Resp> {
  const r = await fetch(`${BASE}/api/admin/custody`, { headers: { cookie: `${COOKIE}=${token}` } });
  const text = await r.text();
  return { status: r.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}
async function put(token: string, body: unknown): Promise<Resp> {
  const r = await fetch(`${BASE}/api/admin/custody`, {
    method: 'PUT', headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` }, body: JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
}

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t7b-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t7b-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T7b ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

async function main() {
  const slug = `t7b-http-${Date.now().toString(36)}`;
  const TA = await prisma.tenant.create({ data: { slug: `${slug}-a`, name: 'T7b HTTP A', status: 'ACTIVE', config: { custody: { enabled: ['NILE'], tron: { verified: true } }, timezone: 0 } } });
  trackTenant(TA.id);
  const TB = await prisma.tenant.create({ data: { slug: `${slug}-b`, name: 'T7b HTTP B', status: 'ACTIVE', config: { custody: { enabled: ['NILE'], tron: { verified: true } }, timezone: 0 } } });
  trackTenant(TB.id);

  const { token: tokenA } = await seedOperator(TA.id, ['settings.manage'], 'a-manage');
  const { token: tokenANoPerm } = await seedOperator(TA.id, [], 'a-noperm');
  const { token: tokenB } = await seedOperator(TB.id, ['settings.manage'], 'b-manage');

  const KEY_A = `t7b-http-key-a-${slug}`;

  // ── 无 settings.manage → 403 ──────────────────────────────────────────────
  const rNoPerm = await put(tokenANoPerm, { action: 'setTronScanApiKey', key: KEY_A });
  check('无 settings.manage → 403', rNoPerm.status === 403, JSON.stringify(rNoPerm));

  // ── 有权限的租户 A 操作员保存 key ────────────────────────────────────────
  const rSet = await put(tokenA, { action: 'setTronScanApiKey', key: KEY_A });
  check('租户 A 保存 TronScan key 成功', rSet.status === 200, JSON.stringify(rSet));
  const dataSet = (rSet.body.data ?? {}) as Record<string, unknown>;
  check('保存后返回的视图里 tronScanApiKeySet = true', dataSet.tronScanApiKeySet === true, JSON.stringify(dataSet.tronScanApiKeySet));
  check('保存后返回的视图里 tronScanApiKeyOrigin = tenant', dataSet.tronScanApiKeyOrigin === 'tenant', JSON.stringify(dataSet.tronScanApiKeyOrigin));
  // **只写不读**:整份响应体(含视图)都不许出现 key 原文
  check('保存响应体里不含 key 原文', !JSON.stringify(rSet.body).includes(KEY_A));

  // ── GET 视图:只有布尔与来源标签,没有原文 ─────────────────────────────────
  const rGet = await get(tokenA);
  check('GET 视图成功', rGet.status === 200, JSON.stringify(rGet.status));
  check('GET 视图里不含 key 原文', !JSON.stringify(rGet.body).includes(KEY_A));
  const dataGet = (rGet.body.data ?? {}) as Record<string, unknown>;
  check('GET 视图 tronScanApiKeySet = true(布尔)', dataGet.tronScanApiKeySet === true);
  check('GET 视图 tronScanApiKeyOrigin = tenant', dataGet.tronScanApiKeyOrigin === 'tenant');

  // ── 审计只记 set 布尔,不记值 ────────────────────────────────────────────
  const audit = await prisma.auditLog.findFirst({
    where: { tenantId: TA.id, action: 'custody.setTronScanApiKey' }, orderBy: { createdAt: 'desc' },
  });
  check('审计记了 custody.setTronScanApiKey', !!audit, String(!!audit));
  check('审计 metadata 里不含 key 原文', !JSON.stringify(audit?.metadata ?? {}).includes(KEY_A), JSON.stringify(audit?.metadata));
  check('审计 metadata.set = true(只记布尔)', (audit?.metadata as Record<string, unknown> | undefined)?.set === true);

  // ── 跨租户:B 的操作员改不了 A 的 key(tenantOnly 收敛到自己租户,B 写的是自己那份)──
  const KEY_B_ATTEMPT = `t7b-http-key-b-attempt-${slug}`;
  const rBWrite = await put(tokenB, { action: 'setTronScanApiKey', key: KEY_B_ATTEMPT });
  check('B 的操作员能给自己租户设 key(写自己的,不是 A 的)', rBWrite.status === 200, JSON.stringify(rBWrite));
  const tenantAAfter = await prisma.tenant.findUniqueOrThrow({ where: { id: TA.id } });
  const tenantBAfter = await prisma.tenant.findUniqueOrThrow({ where: { id: TB.id } });
  const custodyOf = (t: typeof tenantAAfter) => (t.config as Record<string, unknown>).custody as Record<string, unknown> | undefined;
  check('A 的密文没被 B 的这次写入改动(两边密文不相等,证明各写各的)', custodyOf(tenantAAfter)?.tronScanApiKey !== custodyOf(tenantBAfter)?.tronScanApiKey);
  check('A 的 key 确实还在(密文非空)', typeof custodyOf(tenantAAfter)?.tronScanApiKey === 'string' && (custodyOf(tenantAAfter)?.tronScanApiKey as string).length > 0);

  // ════════════════════════════════════════════════════════════════════════
  // 第②段(Etherscan,EVM 三链共用)——同一套纪律逐条再验一遍
  // ════════════════════════════════════════════════════════════════════════
  const EKEY_A = `t7b2-http-etherscan-key-a-${slug}`;
  const eNoPerm = await put(tokenANoPerm, { action: 'setEtherscanApiKey', key: EKEY_A });
  check('Etherscan:无 settings.manage → 403', eNoPerm.status === 403, JSON.stringify(eNoPerm.status));
  const eSet = await put(tokenA, { action: 'setEtherscanApiKey', key: EKEY_A });
  check('Etherscan:租户 A 保存成功', eSet.status === 200, JSON.stringify(eSet.status));
  const eData = (eSet.body.data ?? {}) as Record<string, unknown>;
  check('Etherscan:视图 etherscanApiKeySet = true', eData.etherscanApiKeySet === true);
  check('Etherscan:视图 etherscanApiKeyOrigin = tenant', eData.etherscanApiKeyOrigin === 'tenant', JSON.stringify(eData.etherscanApiKeyOrigin));
  check('Etherscan:保存响应体里不含 key 原文', !JSON.stringify(eSet.body).includes(EKEY_A));
  const eGet = await get(tokenA);
  check('Etherscan:GET 视图里不含 key 原文', eGet.status === 200 && !JSON.stringify(eGet.body).includes(EKEY_A));
  const catalog = (((eGet.body.data ?? {}) as Record<string, unknown>).catalog ?? []) as { network: string; thirdPartyReady: boolean }[];
  const evmReady = catalog.filter((c) => ['ETHEREUM', 'ARBITRUM', 'ARBITRUM_SEPOLIA'].includes(c.network)).map((c) => c.thirdPartyReady);
  check('Etherscan:页面目录里 EVM 三条链都标「第三方已实现」(输入框与读它的代码同批上)', evmReady.length === 3 && evmReady.every(Boolean), JSON.stringify(evmReady));
  const eAudit = await prisma.auditLog.findFirst({ where: { tenantId: TA.id, action: 'custody.setEtherscanApiKey' }, orderBy: { createdAt: 'desc' } });
  check('Etherscan:审计记了 custody.setEtherscanApiKey、只记 set 布尔', !!eAudit && (eAudit.metadata as Record<string, unknown> | null)?.set === true && !JSON.stringify(eAudit.metadata ?? {}).includes(EKEY_A), JSON.stringify(eAudit?.metadata));
  const eB = await put(tokenB, { action: 'setEtherscanApiKey', key: `t7b2-http-etherscan-key-b-${slug}` });
  check('Etherscan:B 写的是自己租户', eB.status === 200);
  const tA2 = await prisma.tenant.findUniqueOrThrow({ where: { id: TA.id } });
  const tB2 = await prisma.tenant.findUniqueOrThrow({ where: { id: TB.id } });
  check('Etherscan:A 的密文没被 B 的写入改动', typeof custodyOf(tA2)?.etherscanApiKey === 'string' && custodyOf(tA2)?.etherscanApiKey !== custodyOf(tB2)?.etherscanApiKey);
  const eClear = await put(tokenA, { action: 'setEtherscanApiKey', key: '' });
  const eClearData = (eClear.body.data ?? {}) as Record<string, unknown>;
  check('Etherscan:空串保存 = 清除(set=false、来源回到平台或同源)', eClear.status === 200 && eClearData.etherscanApiKeySet === false && eClearData.etherscanApiKeyOrigin !== 'tenant', JSON.stringify({ set: eClearData.etherscanApiKeySet, origin: eClearData.etherscanApiKeyOrigin }));
  const eClearAudit = await prisma.auditLog.findFirst({ where: { tenantId: TA.id, action: 'custody.setEtherscanApiKey' }, orderBy: { createdAt: 'desc' } });
  check('Etherscan:清除也留审计(set = false)', (eClearAudit?.metadata as Record<string, unknown> | null)?.set === false, JSON.stringify(eClearAudit?.metadata));

  if (failed) process.exitCode = 1;
}

runE2E(main, '资金托管页 · 第三方 key 接口(TronScan / Etherscan)· HTTP 层');
