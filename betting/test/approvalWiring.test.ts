import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { APPROVAL_ACTION_KEYS, parseApprovalConfig, requiredFor } from '../src/lib/approvalSpec';
import { PLATFORM_MENUS, TENANT_MENUS, PERMISSIONS } from '../src/lib/permissions';
import { coveredActionsOf, scenarioKeysOf, missingFrom } from './approvalWiringCoverage';

// 统一审批闸的**接线守卫**。
//
// 纯函数守卫(approvalSpec.test.ts)证明判定是对的;这一份证明它**接在了该接的地方**。
// 两者缺一不可 —— 函数写对、接错地方,故障形态一模一样(change-discipline ②⁗)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释:负向断言若命中注释就是永远为真的空转(本项目踩过三次)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') || p.endsWith('.tsx') ? [p] : [];
  });
}

// ── ① 注册表 ↔ 提交点 双向对齐 ──────────────────────────────────────────────
// **不许硬编码「四个提交点」** —— 那样加第五类动作时守卫不会红,而那条新路径会
// 永远绕过闸且不报错。所以两个方向都钉:注册表里的每个 key 都要有行为用例(下面「覆盖清单」几条,
// 2026-09-19 T12 起替掉了原来「每个 key 都有人调 requireApproval」的文本 grep),
// 每个调用点用的 key 都在注册表里(「反向」那条,仍是读文本)。
// 2026-09-19 T11:提交点绝大多数在 API 路由里,而「人工入账」四种来源(确认到账 / 结算导入 / 手工补记)收成了一个服务层入口,
// 三个路由只调它 —— `requireApproval` 于是长在入口文件里。**扫描面 = 全部 API 路由 + 这份显式登记的入口文件**(锚点随形状改,
// 断言意图不变:注册表里每个动作都要有人调、每个调用点的 key 都在注册表里)。新增「把提交收进服务层」的入口要在这里登记。
// 合并(2026-09-20):批 3 把扫描面从「API + 一份显式登记」直接扩成「API + 整个 `src/lib`」(活动发放审核的提交点长在服务层),
// 判据更强,人工入账入口 `src/lib/manualDeposit.ts` 也在其中,所以不再需要那张显式登记。
const SUBMIT_ROOTS = [['src', 'app', 'api'], ['src', 'lib']];
function submitSiteSources(): string[] {
  const files = SUBMIT_ROOTS.flatMap((p) => walk(join(ROOT, ...p)));
  assert.ok(files.length >= 50, `扫描面文件数异常(${files.length}),守卫可能扫错目录`);
  return files.map((f) => code(readFileSync(f, 'utf8')));
}

// 2026-09-19 T12(PRD `2026-09-18-funds-entry-and-internal-control` §3.2):原来这里有一条「注册表里每个动作都有提交点在调 requireApproval」,
// 做法是把全部路由的文本拼起来 grep 动作名 —— 它证明**那一行字在**,证明不了**闸开着时钱真的没动、批准后才动**
// (只删掉 `if (pending) return ...` 那一行不红,新增一个直调执行函数的路径也不红:纪律 ②ˣ ②⁗)。
// 现在换成**走真实路由的行为用例** `scripts/e2e-approval-wiring-http.ts`(每个动作各一组:闸开 / 批准 / 闸关三态)。
// E2E 不进 `npm test`,所以这里留一条**覆盖清单守卫**兜住「有没有人补」:注册表里的每个动作,脚本里都要声明覆盖、
// 并且真的写了场景;新增审批动作(T13 / T14 / T15 / T16 会加)没补行为用例,这里当场红并点名。
const WIRING_E2E = 'scripts/e2e-approval-wiring-http.ts';

test('覆盖清单:审批注册表的每个动作,行为用例(走真实路由的 E2E)里都声明了覆盖(新增动作没补用例 = 红并点名)', () => {
  const declared = coveredActionsOf(read(WIRING_E2E));
  const registry = [...APPROVAL_ACTION_KEYS] as string[];
  assert.ok(registry.length >= 6, `注册表只有 ${registry.length} 个动作,守卫可能空转`);
  const uncovered = missingFrom(registry, declared);
  assert.deepEqual(uncovered, [],
    `这些审批动作在注册表里,却没有在 ${WIRING_E2E} 的 COVERED_APPROVAL_ACTIONS 里声明覆盖 —— 它们「闸开 / 批准 / 闸关」三态没有行为用例(只靠读源码证明不了接线):${uncovered.join('、')}`);
  const stale = missingFrom(declared, registry);
  assert.deepEqual(stale, [],
    `${WIRING_E2E} 声明覆盖了注册表里已经没有的动作(改名 / 删除了?)—— 过期的覆盖声明会让人以为这一类还被测着:${stale.join('、')}`);
  assert.equal(new Set(declared).size, declared.length, 'COVERED_APPROVAL_ACTIONS 里有重复项');
});

test('覆盖清单:声明的每个动作在脚本里都真的写了场景(只有声明没有场景,是写在清单里的覆盖,不是覆盖)', () => {
  const declared = coveredActionsOf(read(WIRING_E2E));
  const scenarios = scenarioKeysOf(read(WIRING_E2E));
  const noScenario = missingFrom(declared, scenarios);
  assert.deepEqual(noScenario, [], `声明了覆盖、却没有对应场景(SCENARIOS 里没有这个键)的动作:${noScenario.join('、')}`);
  const noDeclare = missingFrom(scenarios, declared);
  assert.deepEqual(noDeclare, [], `写了场景、却没在覆盖清单里声明的动作(清单与场景要同一份):${noDeclare.join('、')}`);
});

test('覆盖清单:行为用例脚本已登记进回归聚合器(写了不跑等于没写)', () => {
  const agg = read('scripts/test-rewards.mjs');
  assert.ok(agg.includes(`'${WIRING_E2E}'`), `${WIRING_E2E} 没有登记进 scripts/test-rewards.mjs —— 行为用例只在有人记得跑的那天才会红`);
});

test('覆盖清单读取器自己(构造的输入):读得出声明与场景;缺声明 / 非字面量 / 少场景各自被点名', () => {
  const good = `
    export const COVERED_APPROVAL_ACTIONS = ['a.x', 'b.y'] as const;
    const SCENARIOS: Record<string, () => void> = { 'a.x': () => {}, 'b.y': () => {} };
  `;
  assert.deepEqual(coveredActionsOf(good), ['a.x', 'b.y']);
  assert.deepEqual(scenarioKeysOf(good), ['a.x', 'b.y']);
  assert.throws(() => coveredActionsOf('const other = 1;'), /找不到 COVERED_APPROVAL_ACTIONS/);
  assert.throws(() => coveredActionsOf('export const COVERED_APPROVAL_ACTIONS = keysOf();'), /字符串字面量数组/);
  assert.throws(() => coveredActionsOf('export const COVERED_APPROVAL_ACTIONS = [SOME_CONST];'), /只许写字符串字面量/);
  assert.throws(() => scenarioKeysOf('const other = 1;'), /找不到 SCENARIOS/);
  // 缺一个场景:差集能点名
  const halfDone = `
    export const COVERED_APPROVAL_ACTIONS = ['a.x', 'b.y'] as const;
    const SCENARIOS = { 'a.x': () => {} };
  `;
  assert.deepEqual(missingFrom(coveredActionsOf(halfDone), scenarioKeysOf(halfDone)), ['b.y']);
});

test('反向:每个 requireApproval 用的 key 都在注册表里(拼错一个字母 = 静默失效)', () => {
  const all = submitSiteSources().join('\n');
  const used = [...all.matchAll(/actionKey:\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(used.length >= APPROVAL_ACTION_KEYS.length, `只扫到 ${used.length} 个提交点,守卫可能空转`);
  for (const k of new Set(used)) {
    assert.ok((APPROVAL_ACTION_KEYS as readonly string[]).includes(k), `提交点用了未注册的动作 key:${k}`);
  }
});

test('注册表的每个 key 在配置默认值里都取得到人数,反之亦然', () => {
  const cfg = parseApprovalConfig({ enabled: true, required: {} });
  for (const k of APPROVAL_ACTION_KEYS) {
    assert.equal(typeof requiredFor(cfg, k), 'number', `${k} 取不到人数`);
  }
  assert.deepEqual(Object.keys(cfg.required).sort(), [...APPROVAL_ACTION_KEYS].sort());
});

// ── ② 平台不参与:与全站其它功能**相反**的一条 ───────────────────────────────
// 别的功能漏一张菜单表 = 能力存在却谁也点不到;这里要钉的是反面:
// 平台侧**不该有**这个入口(2026-08-02 用户拍板「平台不能代批」)。
test('审批待办只在租户菜单,平台菜单里没有', () => {
  assert.ok(TENANT_MENUS.some((m) => m.path === '/admin/approvals'), '租户菜单里没有审批待办 —— 运营点不到');
  assert.ok(!PLATFORM_MENUS.some((m) => m.path === '/admin/approvals'),
    '平台菜单里出现了审批待办 —— 与「平台不代批」的产品决定相反');
});

test('审批待办只属于租户侧:平台菜单里没有它', () => {
  // 2026-08-13:原来这条断言「`/admin/approvals` 在 `TENANT_ONLY_PATHS` 里」——
  // 而那张清单零消费者,重定向从来不是它做的。现在钉两件真事,**分开钉**(纪律 ②⁷):
  // 「页面自带租户闸」由下方「页面自己也挡平台」那条钉,这里只钉平台侧没有入口。
  assert.ok(!PLATFORM_MENUS.some((m) => m.path.endsWith('/approvals')),
    '平台菜单里出现了审批待办 —— 与别的功能相反,这里要钉的正是「平台没有这个入口」');
});

test('页面自己也挡平台(菜单挡不住直接输地址)', () => {
  const page = code(read('src/app/admin/approvals/page.tsx'));
  // 2026-08-13:写法从手写的 `if (op.tenantId === null) redirect(...)` 换成
  // `pageGuard(undefined, { side: 'tenant' })`(全站统一,且 pageGuard 会跳到**自己那一侧**的首页)。
  assert.match(page, /side: 'tenant'/, '页面没挡平台超管');
});

test('审批接口一律 tenantOnly(平台调也要 403)', () => {
  for (const p of ['src/app/api/admin/approvals/route.ts', 'src/app/api/admin/approvals/config/route.ts']) {
    const s = code(read(p));
    const scopes = [...s.matchAll(/adminScope\([^)]*\)/g)].map((m) => m[0]);
    assert.ok(scopes.length > 0, `${p} 没调 adminScope`);
    for (const sc of scopes) assert.match(sc, /tenantOnly:\s*true/, `${p} 有一处 adminScope 没带 tenantOnly`);
  }
});

test('approvals.review 已登记进权限表', () => {
  assert.ok(PERMISSIONS.some((p) => p.key === 'approvals.review'), '权限没登记 —— 角色页勾不到,没人能批');
});

// ⚠️ 原「③ 通知路由的陷阱:闸只能挂租户分支」已随「审批闸瘦身」(2026-09-22)一并退役 ——
// `notification.broadcast` 不再进审批闸(群发本身还在,只是不再要人批),
// 「平台分支不许被误挂闸」这个陷阱不再存在(租户分支现在也没有闸)。

// ── ④ 执行器只调既有业务函数 ────────────────────────────────────────────────
// 复制一份判定必然漂移,而漂移的形态是「走审批的和不走审批的账本长得不一样」。
test('执行器不许自己动账本(只调既有业务函数)', () => {
  const s = code(read('src/lib/approvalActions.ts'));
  assert.ok(!/postJournal\(/.test(s), '注册表里直接落了账本分录 —— 必须走既有业务函数');
  assert.ok(!/getOrCreateAccount\(/.test(s), '注册表里直接开了账户');
  assert.ok(!/creditCash\./.test(s), '注册表里直接调了发放原语 —— 该走 adminAdjust');
  // 正向:三个执行器调的确实是既有函数(sendToSegment 随 notification.broadcast 一起退出审批闸,2026-09-22)
  for (const fn of ['approveWithdrawal(', 'adjustUserBalance(', 'transitionPromoRule(']) {
    assert.ok(s.includes(fn), `执行器没调 ${fn} —— 判定被重写了`);
  }
});

test('批准判定必须在真行锁里(Prisma 事务默认不锁行,两人并发会互相覆盖计数)', () => {
  const s = code(read('src/lib/approvals.ts'));
  const fnStart = s.indexOf('export async function approveRequest');
  assert.ok(fnStart > 0);
  const fn = s.slice(fnStart, s.indexOf('\nexport ', fnStart + 10));
  assert.match(fn, /FOR UPDATE/, '批准没加行锁 —— 要 2 人批的申请会永远凑不齐');
  assert.match(fn, /\$queryRaw/, '行锁不是用 raw SQL 取的(Prisma 的 findUnique 不锁行)');
});

// ── ⑤ 占位释放:每一种终态都必须把 activeDedupeKey 置 null ────────────────────
// 漏一处 = 那条终态行永久占住去重键,对应业务再也提交不了审批,且零提示。
test('每个写终态的地方都同时释放了占位(漏一处 = 那笔业务永远提交不了审批)', () => {
  const s = code(read('src/lib/approvals.ts'));
  const terminals = ['APPROVED', 'REJECTED', 'CANCELLED', 'FAILED'];
  // 找到所有把 status 写成终态的 data 块,逐个要求同块里有 activeDedupeKey: null
  const blocks = [...s.matchAll(/data:\s*\{[\s\S]{0,400}?\}/g)].map((m) => m[0]);
  const terminalBlocks = blocks.filter((b) => terminals.some((t) => b.includes(`'${t}'`) || b.includes(`${t},`)));
  assert.ok(terminalBlocks.length >= 4, `只找到 ${terminalBlocks.length} 个写终态的块,守卫可能空转`);
  for (const b of terminalBlocks) {
    assert.ok(/activeDedupeKey:\s*null/.test(b),
      `有一处写终态时没释放占位:\n${b.slice(0, 200)}`);
  }
});

// ── ⑥ 防锁死校验挂满了每一个会减少审批人的入口 ─────────────────────────────
// 漏挂一个 = 那个入口能把租户锁死(闸开着而没人能批,且平台代批已被否决)。
test('四个减审批人的入口都挂了门槛校验', () => {
  const entries: [string, string][] = [
    ['src/app/api/admin/approvals/config/route.ts', '审批配置 PUT'],
    ['src/app/api/admin/operators/[id]/route.ts', '操作员停用/改角色/删除'],
    ['src/app/api/admin/roles/[id]/route.ts', '角色改权限'],
  ];
  for (const [p, label] of entries) {
    const s = code(read(p));
    assert.ok(/canReduceApprovers\(|canEnableApprovals\(/.test(s),
      `${label}(${p})没挂防锁死校验 —— 这个入口能把租户永久锁死`);
  }
  // 操作员路由的两个动作(改 / 删)各自都要挡
  const op = code(read('src/app/api/admin/operators/[id]/route.ts'));
  const patch = op.slice(op.indexOf('export async function PATCH'), op.indexOf('export async function DELETE'));
  const del = op.slice(op.indexOf('export async function DELETE'));
  assert.match(patch, /assertApproverFloor\(/, '停用/改角色没挡');
  assert.match(del, /assertApproverFloor\(/, '删除操作员没挡');
});

// ── ⑦ 六合彩没有被本批动过(「不合并」的承诺要能被机械验证) ──────────────────
test('六合彩**开奖审核**的字段与函数原样还在(2026-08-02 那半个决定仍然有效)', () => {
  const schema = read('prisma/schema.prisma');
  assert.match(schema, /reviewedBy\s+String\[\]/, 'LotteryDraw.reviewedBy 被删了 —— 与「开奖审核不合并」相反');
  assert.match(schema, /reviewersRequired\s+Int/, 'reviewersRequired 被删了');
  const lottery = code(read('src/lib/lottery.ts'));
  assert.match(lottery, /export async function reviewDraw/, 'reviewDraw 被删了');
  /**
   * ⚠️ **退休一条(2026-09-20,T15)**:这里原来还有
   * `assert.ok(!/requireApproval\(/.test(lottery), '六合彩被接进了统一审批闸 —— 与定稿相反')`。
   *
   * 退休理由(退休条款 ①:它断的那句话已不存在):它断的是 2026-08-02「六合彩整块都不并入」那个决定,
   * 而 PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.5 **推翻了其中的作废那一半** ——
   * 封盘后作废现在就是引擎里的 `lottery.void` 动作。
   *
   * ⚠️ 它**不是**「留着也无所谓」:T15 之后 `lottery.ts` 里确实没有 `requireApproval(`
   * (提交点在 `lotteryVoidApproval.ts`,拆两个文件是为了避开 import 环),所以这条断言会**恒真** ——
   * 一条恒真的守卫比没有守卫更糟,它看起来还在守着一个早就不成立的承诺。
   * 承重的那一半换成了下面这条:**开奖审核**不许被并进来(`approvalSpec.test.ts` 钉着
   * 「`lottery.` 开头的 key 恰好只有 `lottery.void`」,这里钉的是开奖审核那套的实现还在原地)。
   */
  assert.ok(!/reviewDraw[\s\S]{0,400}?requireApproval\(/.test(lottery),
    '开奖审核被接进了统一审批闸 —— 2026-08-02 的决定里,不合并的是它');
});

test('两套审批共有的不变量各自都在(「记得改两遍」不是机制,这是它能落地的最小版本)', () => {
  const lottery = code(read('src/lib/lottery.ts'));
  assert.match(lottery, /enteredBy === adminId/, '六合彩「录入人不能审核本期」没了');
  const spec = code(read('src/lib/approvalSpec.ts'));
  assert.match(spec, /approverId === requestedBy/, '统一闸「提交人不能批自己的」没了');
});

// ── ⑧ 幂等锚与人为确认必须来自 payload,不许执行器现编 ──────────────────────
test('执行器不许现场编造 opRef / ackRisk(现编 = 幂等锚失效 / 替人签字)', () => {
  const s = code(read('src/lib/approvalActions.ts'));
  assert.ok(!/randomUUID\(\)/.test(s), '执行器现场生成了 opRef —— 重复执行会发两次钱');
  assert.ok(!/ackRisk:\s*true/.test(s), '执行器写死了 ackRisk: true —— 等于替人签了风控确认字');
  assert.match(s, /ackRisk:\s*p\.ackRisk/, 'ackRisk 没有从 payload 原样转交');
  assert.match(s, /opRef:\s*p\.opRef/, 'opRef 没有从 payload 原样转交');
});
