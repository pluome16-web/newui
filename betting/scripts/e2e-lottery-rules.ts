// 六合彩「玩法规则」端到端(HTTP 层)。betting_test 专用。
//
// 前置:另起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST 置空);运行:
//   DATABASE_URL=...betting_test BASE_URL=http://localhost:3101 npx tsx scripts/e2e-lottery-rules.ts
// 回归聚合器 `npm run test:rewards` 会自己起实例跑它;CI 带 `SKIP_HTTP=1` 不跑 ——
// 渲染安全由 `test/lotteryRuleMarkdown.test.ts` 管,读者白名单与接线由 `test/lotteryRuleDocReaders.test.ts` 管。
//
// 为什么必须走 HTTP(战役「六合彩修复」T16,PRD 2026-09-11-lottery-history-and-rules §4 F2):
//  · **权限**:只有 `lottery.manage` 能读写,只读账号直接调接口要被拒 —— 那道闸长在接口里;
//  · **隔离**:玩家接口按会话取租户,A 租户的玩家读不到 B 的规则;
//  · **「有没有规则」由近期开奖接口带出**、**清空保存 = 删行 = 入口消失** —— 两端的接线只有真发 HTTP 才打得到;
//  · 超 20,000 字的拒绝原因要一路透到接口响应里(业务错不许变成 500)。
//
// 会话程序化签发(与 e2e-lottery-history 同一手法):token 的 sha256 入库、token 当 cookie 用,不涉及密码。
// 夹具租户自建,`trackTenant` 登记 —— 成功与异常**两条出口**都删(`scripts/e2eCleanup.ts`)。

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { saveLotteryConfig } from '../src/lib/lottery';
import { yearBoundaryStartAt } from '../src/lib/lotteryConfig';
import { DEFAULT_WUXING_HORSE } from '../src/lib/lotteryRules';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const ADMIN_COOKIE = 'bs_admin_session';
const PLAYER_COOKIE = 'bs_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };

type ApiRes<T> = { ok: boolean; data?: T; error?: string };
type Method = 'GET' | 'PUT';
async function call<T>(cookie: string | null, path: string, method: Method = 'GET', body?: unknown) {
  const res = await fetch(`${BASE}${path}`, {
    method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: (() => { try { return JSON.parse(text) as ApiRes<T>; } catch { return null; } })() };
}

interface AdminDoc { content: string; updatedBy: string | null; updatedAt: string | null; maxChars: number }

const MAPPINGS = [
  { startAt: yearBoundaryStartAt('2025-01-29'), zodiacYear: 'SNAKE', wuxing: DEFAULT_WUXING_HORSE },
  { startAt: yearBoundaryStartAt('2026-02-17'), zodiacYear: 'HORSE', wuxing: DEFAULT_WUXING_HORSE },
  { startAt: yearBoundaryStartAt('2027-02-06'), zodiacYear: 'GOAT', wuxing: DEFAULT_WUXING_HORSE },
];

async function mkOperator(tid: string, tag: string, perms: string[]) {
  const role = await prisma.adminRole.create({ data: { tenantId: tid, name: `lot-rules-${tag}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId: tid, email: `lot-rules-${tag}@e2e.local`, passwordHash: 'x'.repeat(60), name: `E2E ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, cookie: `${ADMIN_COOKIE}=${token}` };
}

async function mkPlayer(tid: string, tag: string) {
  const user = await prisma.user.create({ data: { tenantId: tid, username: `lot-rules-${tag}`, passwordHash: 'x'.repeat(60) } });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.session.create({ data: { userId: user.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return `${PLAYER_COOKIE}=${token}`;
}

/** 一份「正常 + 恶意」混写的规则:接口必须原样存、原样给(渲染安全在前端那一份配置里,不在存储层删字)。 */
const SAMPLE = [
  '# 玩法规则', '', '## 特码', '', '- 开出 49 时两面、色波、半波**退还本金**', '',
  '| 玩法 | 赔率 |', '|---|---|', '| 特码 | 48.8 |', '',
  '[官方开奖](https://bet.hkjc.com)', '', '<script>alert(1)</script>', '', '<img src=x onerror=alert(1)>', '', '[点我](javascript:alert(1))',
].join('\n');

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST 置空,否则后台会话一路 401)`);

  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const tenantA = await prisma.tenant.create({ data: { slug: `lot-rules-a-${stamp}`, name: 'Lottery Rules E2E A' } });
  trackTenant(tenantA.id); // 建完立刻登记:收尾挂在「跑完」上,不挂在「跑绿」上
  const tenantB = await prisma.tenant.create({ data: { slug: `lot-rules-b-${stamp}`, name: 'Lottery Rules E2E B' } });
  trackTenant(tenantB.id);
  const A = tenantA.id;
  const B = tenantB.id;

  await saveLotteryConfig(A, { enabled: true, yearMappings: MAPPINGS });
  await saveLotteryConfig(B, { enabled: true, yearMappings: MAPPINGS });
  const managerA = await mkOperator(A, `m-${stamp}`, ['lottery.manage']);
  const reviewerA = await mkOperator(A, `r-${stamp}`, ['lottery.review', 'lottery.enter']);
  const managerB = await mkOperator(B, `mb-${stamp}`, ['lottery.manage']);
  const playerA = await mkPlayer(A, `pa-${stamp}`);
  const playerB = await mkPlayer(B, `pb-${stamp}`);

  const rowCount = (tid: string) => prisma.lotteryRuleDoc.count({ where: { tenantId: tid } });
  const auditCount = (action: string) => prisma.auditLog.count({ where: { tenantId: A, action } });
  const hasRules = async (cookie: string) => {
    const r = await call<{ enabled: boolean; hasRules: boolean }>(cookie, '/api/lottery/draws');
    assert.equal(r.status, 200, `玩家近期开奖接口应 200,实为 ${r.status}(${r.json?.error ?? ''})`);
    assert.equal(r.json?.data?.enabled, true, '前置:彩种应已启用');
    assert.equal(typeof r.json?.data?.hasRules, 'boolean', '近期开奖接口没带 hasRules');
    return { value: r.json!.data!.hasRules, raw: r.text };
  };
  const playerRules = async (cookie: string) => {
    const r = await call<{ content: string | null }>(cookie, '/api/lottery/rules');
    assert.equal(r.status, 200, `玩家规则接口应 200,实为 ${r.status}(${r.json?.error ?? ''})`);
    return r.json!.data!.content;
  };
  const put = (op: { cookie: string }, content: string) => call<{ action: string; chars?: number }>(op.cookie, '/api/admin/lottery/rules', 'PUT', { content });

  // ① 先证明测量工具是对的:没配规则 → 入口信号为 false、玩家拿到 null、后台是空串
  assert.equal((await hasRules(playerA)).value, false, '没配规则时 hasRules 应为 false');
  assert.equal(await playerRules(playerA), null, '没配规则时玩家接口应给 null');
  const empty = await call<AdminDoc>(managerA.cookie, '/api/admin/lottery/rules');
  assert.equal(empty.status, 200);
  assert.deepEqual([empty.json?.data?.content, empty.json?.data?.maxChars], ['', 20_000]);
  ok('① 没配规则:hasRules=false · 玩家接口 null · 后台空串(上限 20,000)');

  // ② 未登录的玩家拿不到规则
  const anon = await call(null, '/api/lottery/rules');
  assert.equal(anon.status, 401, `未登录调玩家规则接口应 401,实为 ${anon.status}`);
  ok('② 未登录:玩家规则接口 401');

  // ③ 只有录号 / 审核权的账号:读写都 403,一行不落
  const rGet = await call(reviewerA.cookie, '/api/admin/lottery/rules');
  const rPut = await put(reviewerA, '# 偷改');
  assert.equal(rGet.status, 403, `只读账号 GET 应 403,实为 ${rGet.status}`);
  assert.equal(rPut.status, 403, `只读账号 PUT 应 403,实为 ${rPut.status}`);
  assert.equal(await rowCount(A), 0, '只读账号的写请求一行都不许落');
  ok('③ 只有录号 / 审核权:GET / PUT 都 403,零落库');

  // ④ 超 20,000 字:保存被拒并说清原因(业务错 400,不是 500);一行不落、不留审计
  const tooLong = await put(managerA, '字'.repeat(20_001));
  assert.equal(tooLong.status, 400, `超字数应 400,实为 ${tooLong.status}(${tooLong.json?.error ?? ''})`);
  assert.equal(tooLong.json?.error, '玩法规则最多 20,000 字,现在是 20,001 字 —— 删掉 1 字后再保存');
  assert.equal(await rowCount(A), 0);
  assert.equal(await auditCount('lottery.rules.save'), 0, '被拒的保存不留审计');
  ok('④ 20,001 字:400 + 原因说清现在多少、删多少;零落库、无审计');

  // ⑤ 恰好 20,000 字可存(按字符数,emoji 算 1 个字)
  const exact = await put(managerA, `${'字'.repeat(19_999)}😀`);
  assert.equal(exact.status, 200, `恰好 20,000 字应可存,实为 ${exact.status}(${exact.json?.error ?? ''})`);
  assert.equal(exact.json?.data?.chars, 20_000);
  ok('⑤ 恰好 20,000 字(含 emoji,按字符数)可存');

  // ⑥ 保存规则:原样存、原样给;审计留全文;首屏只带布尔、不带原文
  const saved = await put(managerA, SAMPLE);
  assert.equal(saved.status, 200, `保存应成功:${saved.json?.error ?? ''}`);
  assert.deepEqual(saved.json?.data, { action: 'saved', chars: [...SAMPLE].length });
  const row = await prisma.lotteryRuleDoc.findFirst({ where: { tenantId: A } });
  assert.equal(row?.content, SAMPLE, '存储层不许改写原文(安全在渲染配置里,不在存储里删字)');
  assert.equal(row?.updatedBy, managerA.op.email);
  const audits = await prisma.auditLog.findMany({ where: { tenantId: A, action: 'lottery.rules.save' }, orderBy: { createdAt: 'asc' } });
  assert.equal(audits.length, 2, '两次成功保存各一条审计');
  const meta = audits[1].metadata as { beforeChars?: number; afterChars?: number; content?: string };
  assert.deepEqual([meta.beforeChars, meta.afterChars, meta.content], [20_000, [...SAMPLE].length, SAMPLE], '审计要留改前字数、改后字数与全文');
  const hr = await hasRules(playerA);
  assert.equal(hr.value, true, '配了规则 hasRules 应为 true');
  assert.ok(!hr.raw.includes('官方开奖') && !hr.raw.includes('alert(1)'), '近期开奖接口的响应体里带了规则原文 —— 原文要点开才取');
  assert.equal(await playerRules(playerA), SAMPLE, '玩家拿到的应是租户写的原文');
  const adminRead = await call<AdminDoc>(managerA.cookie, '/api/admin/lottery/rules');
  assert.equal(adminRead.json?.data?.content, SAMPLE);
  ok('⑥ 保存:原样存原样给 · 审计留字数与全文 · 首屏 hasRules=true 且不带原文');

  // ⑦ 隔离:B 租户的玩家与管理员都看不到 A 的规则;B 写自己的不动 A 的
  assert.equal((await hasRules(playerB)).value, false, 'B 租户的玩家不该看到 A 的规则入口');
  assert.equal(await playerRules(playerB), null, 'B 租户的玩家读到了 A 的规则');
  const bRead = await call<AdminDoc>(managerB.cookie, '/api/admin/lottery/rules');
  assert.equal(bRead.json?.data?.content, '', 'B 租户的管理员读到了 A 的规则');
  const bPut = await put(managerB, '# B 的规则');
  assert.equal(bPut.status, 200);
  assert.equal(await playerRules(playerB), '# B 的规则');
  assert.equal(await playerRules(playerA), SAMPLE, 'B 写规则改动了 A 的规则');
  ok('⑦ 隔离:B 的玩家 / 管理员读不到 A 的规则;B 写自己的不动 A');

  // ⑧ 清空保存 = 删掉那一行 → 入口消失;审计一条;再清一次不是改动、不再留审计
  const cleared = await put(managerA, '  \n\t ');
  assert.equal(cleared.status, 200, `清空应成功:${cleared.json?.error ?? ''}`);
  assert.equal(cleared.json?.data?.action, 'cleared');
  assert.equal(await rowCount(A), 0, '清空保存应删掉那一行');
  assert.equal((await hasRules(playerA)).value, false, '清空后 hasRules 应为 false(入口消失)');
  assert.equal(await playerRules(playerA), null);
  assert.equal(await auditCount('lottery.rules.clear'), 1);
  const clearAgain = await put(managerA, '');
  assert.equal(clearAgain.json?.data?.action, 'cleared');
  assert.equal(await auditCount('lottery.rules.clear'), 1, '本来就没有规则时再清空一次不留审计');
  assert.equal(await rowCount(B), 1, '清空 A 不许动 B');
  ok('⑧ 清空保存:删行 · hasRules=false · 玩家 null · 审计一条;重复清空不留审计;B 不受影响');

  console.log(`\n六合彩玩法规则 HTTP E2E:${passed} 组全部通过`);
}

runE2E(main, '六合彩玩法规则 HTTP E2E');
