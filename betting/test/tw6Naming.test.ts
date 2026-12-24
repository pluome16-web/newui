import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { withoutComments } from './markdownLiteralScan';
import { regionFrom } from './sliceAt';
import { LOCK_HEAD, LOGIN_LOCKED_FALLBACK, lockedRetryMessage, lockedRetryText } from '../src/lib/lockNotice';
import * as operatorSecuritySpec from '../src/lib/operatorSecuritySpec';
import { resetNotice, operatorManageMessage } from '../src/lib/operatorSecuritySpec';
import { moneyGateOf } from '../src/lib/configAudit';
import { auditExportRefusal, AUDIT_EXPORT_MAX } from '../src/lib/adminAuditExport';
import { exportRefusal } from '../src/lib/adminRoundSpec';
import { auditActionLabel } from '../src/lib/auditActionLabels';
import { BLOCK_ATTEMPT_AUDIT_ACTION } from '../src/lib/blockedAddressSpec';
import { CALM_HEADLINE } from '../src/lib/approvalSingleOperator';

// 战役「风控与审计整改」TW6 · 叫法统一与锁号话术收口(走查 #7 #9 #16 #18 #22 #32 #42 #49 #50 + 锁号话术同形处)。
// PO 2026-09-21 D-391 定标准名:审批闸 / 新收款地址冷静期 / 账号安全 / 提现要求支付密码;锁号话术说「约 N 分钟后可再试」。
//
// 三块:① 锁号话术叶子的行为 + 每个路由的接线(每处一条,不合并成「至少一处」,纪律 ②⁷)
//       ② 旧叫法不许回来(后台面扫字面量;玩家面刻意保留的「新地址冷静期」不在扫描面)
//       ③ 低危措辞与操作员表对齐的落点

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 去掉注释后的源码(注释里解释「旧说法是什么」是允许的,不算主张)。 */
const code = (rel: string) => withoutComments(rel, read(rel));

// ═════════════════════════════════════════════════════════════════════════════
// ① 锁号话术:叶子的行为
// ═════════════════════════════════════════════════════════════════════════════

const NOW = new Date('2026-09-21T10:00:00Z');
const at = (min: number, extraMs = 0) => new Date(NOW.getTime() + min * 60_000 + extraMs);
const HEADS = [LOCK_HEAD.login, LOCK_HEAD.password, LOCK_HEAD.payment];

test('① 叶子:「约 N 分钟」的 N 只从「解锁时刻 − 此刻」算 —— 换解锁时刻就换数,换此刻也换数(不是写死)', () => {
  for (const head of HEADS) {
    const t7 = lockedRetryMessage(head, at(7), NOW);
    const t25 = lockedRetryMessage(head, at(25), NOW);
    assert.equal(t7, `${head},约 7 分钟后可再试`);
    assert.equal(t25, `${head},约 25 分钟后可再试`);
    // 同一个解锁时刻,「此刻」往后走,数字跟着变小
    assert.match(lockedRetryMessage(head, at(20), NOW), /约 20 分钟/);
    assert.match(lockedRetryMessage(head, at(20), new Date(NOW.getTime() + 12 * 60_000)), /约 8 分钟/);
  }
  // 锁 15 分钟是 auth.ts 的常量;话术里的 15 只许是算出来的 —— 喂 7 与 25 时结果里不能出现 15
  assert.doesNotMatch(lockedRetryMessage(LOCK_HEAD.login, at(7), NOW) + lockedRetryMessage(LOCK_HEAD.payment, at(25), NOW), /15/);
});

test('① 叶子:向上取整、至少 1 分钟(剩 1 秒也不说「约 0 分钟」)', () => {
  const h = LOCK_HEAD.password;
  assert.match(lockedRetryMessage(h, at(0, 1_000), NOW), /约 1 分钟/);
  assert.match(lockedRetryMessage(h, at(14, 30_000), NOW), /约 15 分钟/, '14 分 30 秒向上取整成 15');
  assert.match(lockedRetryMessage(h, at(15), NOW), /约 15 分钟/, '整 15 分钟不多进一位');
  assert.match(lockedRetryMessage(h, at(15, 1), NOW), /约 16 分钟/, '多出 1 毫秒就要进一位');
});

/** 改前各处的原句(逐字抄自 `5d87a6c0` 的路由源码)—— 解锁时刻空 / 已过时,每一处的返回文本必须与它逐字相同。 */
const ORIGINAL_SENTENCES: ReadonlyArray<{ where: string; head: string; before: string }> = [
  { where: '玩家登录 api/auth/login', head: LOCK_HEAD.login, before: '登录失败次数过多,账户已临时锁定,请稍后再试' },
  { where: '后台改密码 api/admin/auth/change-password', head: LOCK_HEAD.password, before: '密码错误次数过多,账户已临时锁定,请稍后再试' },
  { where: '玩家改登录密码 api/account/password', head: LOCK_HEAD.password, before: '密码错误次数过多,账户已临时锁定,请稍后再试' },
  { where: '玩家改支付密码 api/account/payment-password', head: LOCK_HEAD.password, before: '密码错误次数过多,账户已临时锁定,请稍后再试' },
  { where: '玩家开两步验证 api/account/2fa/enable', head: LOCK_HEAD.password, before: '密码错误次数过多,账户已临时锁定,请稍后再试' },
  { where: '玩家关两步验证 api/account/2fa/disable', head: LOCK_HEAD.password, before: '密码错误次数过多,账户已临时锁定,请稍后再试' },
  { where: '玩家重置恢复码 api/account/2fa/recovery-codes', head: LOCK_HEAD.password, before: '密码错误次数过多,账户已临时锁定,请稍后再试' },
  { where: '地址簿添加 / 删除 api/wallet/addresses', head: LOCK_HEAD.payment, before: '支付密码错误次数过多,已临时锁定,请稍后再试' },
  { where: '提现 api/wallet/withdraw', head: LOCK_HEAD.payment, before: '支付密码错误次数过多,已临时锁定,请稍后再试' },
  { where: '后台登录(TW4)api/admin/auth/login', head: LOCK_HEAD.login, before: '登录失败次数过多,账户已临时锁定,请稍后再试' },
];

test('① 各处原句回归:解锁时刻为空 / 未提供 / 已过 / 正好到 → 与改前逐字相同,不含「约」与数字', () => {
  for (const { where, head, before } of ORIGINAL_SENTENCES) {
    for (const until of [null, undefined, at(-1), at(0)]) {
      const t = lockedRetryMessage(head, until, NOW);
      assert.equal(t, before, `${where}:回落句不是改前原句`);
      assert.doesNotMatch(t, /约|\d/, `${where}:回落句里编造了数字`);
    }
  }
});

test('① 叶子零依赖:无 import、无 server-only —— 玩家路由、后台路由、客户端组件都能引', () => {
  const src = code('src/lib/lockNotice.ts');
  assert.doesNotMatch(src, /^\s*import\s/m, '叶子里有 import —— 它不再是零依赖的叶子');
  assert.doesNotMatch(src, /server-only/);
});

test('① `operatorSecuritySpec` 的原导出是转出自叶子的同一个函数 / 同一句话(TW4 的导入路径与行为不变)', () => {
  assert.equal(operatorSecuritySpec.lockedRetryText, lockedRetryText);
  assert.equal(operatorSecuritySpec.LOGIN_LOCKED_FALLBACK, LOGIN_LOCKED_FALLBACK);
  assert.equal(LOGIN_LOCKED_FALLBACK, '登录失败次数过多,账户已临时锁定,请稍后再试');
  assert.equal(lockedRetryText(at(7), NOW), '登录失败次数过多,账户已临时锁定,约 7 分钟后可再试');
  const spec = code('src/lib/operatorSecuritySpec.ts');
  assert.match(spec, /export \{ LOGIN_LOCKED_FALLBACK, lockedRetryText \} from '\.\/lockNotice';/);
  assert.doesNotMatch(spec, /约 \$\{minutes\}/, '话术又在 operatorSecuritySpec 里写了一份 —— 话术只有 lockNotice 一份');
});

// ═════════════════════════════════════════════════════════════════════════════
// ① 锁号话术:每个路由的接线(每一处各一条)
// ═════════════════════════════════════════════════════════════════════════════

/** 一行(或「if {」的下一行)里:锁判断 → jsonError(lockedRetryMessage(前半句, 同一个解锁时刻, new Date()), 429)。 */
function lockLineWiring(src: string, field: string, head: keyof typeof LOCK_HEAD): void {
  const lines = src.split('\n');
  const i = lines.findIndex((l) => l.includes(`isLocked(${field})`));
  assert.ok(i >= 0, `没找到 isLocked(${field})`);
  const joined = `${lines[i]}\n${lines[i + 1] ?? ''}`;
  assert.ok(
    joined.includes(`jsonError(lockedRetryMessage(LOCK_HEAD.${head}, ${field}, new Date()), 429)`),
    `锁定期内的拒绝话术没有读解锁时刻(应是 lockedRetryMessage(LOCK_HEAD.${head}, ${field}, new Date())):\n${joined}`,
  );
}

const WIRED: ReadonlyArray<{ file: string; field: string; head: keyof typeof LOCK_HEAD; who: string }> = [
  { file: 'src/app/api/auth/login/route.ts', field: 'user.lockedUntil', head: 'login', who: '玩家登录' },
  { file: 'src/app/api/admin/auth/change-password/route.ts', field: 'operator.lockedUntil', head: 'password', who: '后台改密码' },
  { file: 'src/app/api/account/password/route.ts', field: 'dbUser.lockedUntil', head: 'password', who: '玩家改登录密码' },
  { file: 'src/app/api/account/payment-password/route.ts', field: 'dbUser.lockedUntil', head: 'password', who: '玩家改支付密码' },
  { file: 'src/app/api/account/2fa/enable/route.ts', field: 'user.lockedUntil', head: 'password', who: '玩家开两步验证' },
  { file: 'src/app/api/account/2fa/disable/route.ts', field: 'user.lockedUntil', head: 'password', who: '玩家关两步验证' },
  { file: 'src/app/api/account/2fa/recovery-codes/route.ts', field: 'user.lockedUntil', head: 'password', who: '玩家重置恢复码' },
  { file: 'src/app/api/wallet/withdraw/route.ts', field: 'user.paymentLockedUntil', head: 'payment', who: '提现' },
];

for (const w of WIRED) {
  test(`① 接线 · ${w.who}(${w.file.replace('src/app/api/', '')}):话术读解锁时刻,路由里不留写死的「请稍后再试」`, () => {
    const s = code(w.file);
    lockLineWiring(s, w.field, w.head);
    assert.match(s, /import \{ lockedRetryMessage, LOCK_HEAD \} from '@\/lib\/lockNotice';/, '没从叶子引话术');
    assert.doesNotMatch(s, /已临时锁定/, '路由里又写了一份锁定话术 —— 话术只有 lockNotice 一份');
  });
}

test('① 接线 · 地址簿「添加」(POST):话术读解锁时刻', () => {
  const s = code('src/app/api/wallet/addresses/route.ts');
  const post = regionFrom(s, 'export async function POST', 'export async function DELETE', '地址簿 POST');
  lockLineWiring(post, 'user.paymentLockedUntil', 'payment');
  assert.doesNotMatch(s, /已临时锁定/);
});

test('① 接线 · 地址簿「删除」(DELETE):话术读解锁时刻', () => {
  const s = code('src/app/api/wallet/addresses/route.ts');
  const del = regionFrom(s, 'export async function DELETE', null, '地址簿 DELETE');
  lockLineWiring(del, 'user.paymentLockedUntil', 'payment');
  assert.match(s, /import \{ lockedRetryMessage, LOCK_HEAD \} from '@\/lib\/lockNotice';/);
});

test('① 数同类:src/app/api 里凡是 isLocked( 的文件都登记在上面 —— 新加的第十处不会带着一句写死的话混进来', () => {
  const registered = new Set([...WIRED.map((w) => w.file), 'src/app/api/wallet/addresses/route.ts', 'src/app/api/admin/auth/login/route.ts']);
  const files = repoFiles(/^src\/app\/api\/.*\.ts$/);
  assert.ok(files.length > 150, `扫描面塌了:只有 ${files.length} 个接口文件`);
  const holders = files.filter((f) => /\bisLocked\(/.test(code(f)));
  assert.ok(holders.length >= 10, `只找到 ${holders.length} 个带 isLocked( 的接口文件,扫描空转`);
  const extra = holders.filter((f) => !registered.has(f));
  assert.deepEqual(extra, [], `这些接口判了锁定却没登记接线:${extra.join('、')}(话术要走 lockNotice,并在 WIRED 里加一条)`);
});

// ⚠️ 勘误(2026-09-22,PO 拍板「操作员登录锁 5 分钟 / 支付密码锁 5 分钟,玩家登录锁维持 15 分钟」):
// 本条原写「本单只改说了什么,阈值 / 时长仍是原值」—— 那是当时(TW6)的范围声明,不是往后的恒等式。
// 这次改动之后:玩家登录锁定 `LOGIN_LOCK_MS` 不变(15 分钟,操作员不再共用它);
// 操作员登录锁定改用独立常量 `OPERATOR_LOGIN_LOCK_MS`(5 分钟);支付密码锁定 `PAYMENT_LOCK_MS` 5 分钟。
test('① 锁定阈值 / 时长:玩家登录 15 分钟不变;操作员登录与支付密码各自独立常量,均为 5 分钟', () => {
  const auth = code('src/lib/auth.ts');
  assert.match(auth, /export const LOGIN_LOCK_THRESHOLD = 5;/);
  assert.match(auth, /export const LOGIN_LOCK_MS = 15 \* 60 \* 1000;/, '玩家登录锁定时长不该被这次操作员/支付密码的调整带动');
  assert.match(auth, /export const OPERATOR_LOGIN_LOCK_MS = 5 \* 60 \* 1000;/, '操作员登录锁定要是独立常量,不再共用 LOGIN_LOCK_MS');
  assert.match(auth, /export const PAYMENT_LOCK_THRESHOLD = 5;/);
  assert.match(auth, /export const PAYMENT_LOCK_MS = 5 \* 60 \* 1000;/);
  // recordOperatorFailure 用的是操作员自己的常量,不是玩家那个 —— 写反的形态是「改了常量却没人用」
  const operatorFn = regionFrom(auth, 'export async function recordOperatorFailure', 'export async function clearOperatorFailures', 'recordOperatorFailure');
  assert.match(operatorFn, /OPERATOR_LOGIN_LOCK_MS/, 'recordOperatorFailure 没有改用 OPERATOR_LOGIN_LOCK_MS');
  assert.doesNotMatch(operatorFn, /(?<!OPERATOR_)LOGIN_LOCK_MS/, 'recordOperatorFailure 里还直接写着玩家的 LOGIN_LOCK_MS');
  // recordLoginFailure(玩家)仍然用 LOGIN_LOCK_MS,不许被改成操作员的常量
  const playerFn = regionFrom(auth, 'export async function recordLoginFailure', 'export async function clearLoginFailures', 'recordLoginFailure');
  assert.match(playerFn, /(?<!OPERATOR_)LOGIN_LOCK_MS/);
  assert.doesNotMatch(playerFn, /OPERATOR_LOGIN_LOCK_MS/, '玩家登录失败计数不该用操作员的锁定常量');
});

// ═════════════════════════════════════════════════════════════════════════════
// ② 旧叫法不许回来(后台面)
// ═════════════════════════════════════════════════════════════════════════════
//
// 扫描面 = 后台目录三处 + `src/lib/` 里明显是后台文案的登记表(逐个写名字,不靠「文件名里有 admin」之外的猜测)。
// **玩家面不在扫描面**:B 类的「新地址冷静期」在 `src/components/wallet/**`、`src/app/(member)/**`、`src/app/wallet/**` 的玩家话术里
// 是刻意保留的(PO 2026-09-21 D-391:标准名只管后台,玩家侧话术不变)。
//
// 「勘误」行先滤掉(纪律 ②ʸ:留痕引用旧说法不算主张);注释整个不算(用语法树取,不靠正则猜)。

const ADMIN_LIB_FILES = [
  'src/lib/configAudit.ts', 'src/lib/approvalSingleOperator.ts', 'src/lib/approvalSpec.ts', 'src/lib/controlRelaxSpec.ts',
  'src/lib/riskPolicySpec.ts', 'src/lib/operatorSecuritySpec.ts', 'src/lib/auditActionLabels.ts',
];
const ADMIN_DIR = /^(src\/app\/admin\/|src\/app\/platform\/|src\/components\/admin\/).*\.tsx?$/;

const adminFace = (): string[] => [...repoFiles(ADMIN_DIR), ...ADMIN_LIB_FILES];

interface OldNameHit { file: string; line: number; name: string }

/** 一段源码(去注释、滤掉带「勘误」的行)里出现的旧叫法。 */
function oldNamesIn(file: string, src: string, names: readonly string[]): OldNameHit[] {
  const out: OldNameHit[] = [];
  const orig = src.split('\n');
  withoutComments(file, src).split('\n').forEach((text, idx) => {
    if (text.includes('勘误')) return;
    for (const name of names) {
      if (!text.includes(name)) continue;
      // 去注释之后行号会前移,报给人看的行号要回到原文里找(找不到才退回去注释后的行号)
      const head = text.trim().slice(0, 40);
      const at = orig.findIndex((l) => l.includes(name) && l.includes(head));
      out.push({ file, line: at >= 0 ? at + 1 : idx + 1, name });
    }
  });
  return out;
}
const scanFace = (names: readonly string[]) => adminFace().flatMap((f) => oldNamesIn(f, read(f), names));
const show = (hs: OldNameHit[]) => hs.map((h) => `${h.file}:${h.line} 「${h.name}」`).join('\n');

/** 每一类:标准名 → 被收掉的旧叫法。 */
const OLD_A = ['多人确认', '两人点头', '两个人点头'];
const OLD_B = ['新地址冷静期'];
const OLD_C = ['我的账号安全'];
const OLD_D = ['提现必须验证支付密码', '是否强制支付密码'];

test('② 扫描器自己对不对:构造的后台字面量含四类旧叫法 → 逐个红并点名;注释 / 勘误行不红', () => {
  const src = [
    "export const A = '当前所有受控操作都需要多人确认';",
    "export const A2 = <Text>需要两人点头才生效</Text>;",
    "export const B = '新地址冷静期(小时)';",
    "export const C = <PageTitle title=\"我的账号安全\" />;",
    "export const D = '提现必须验证支付密码';",
    "export const D2 = '是否强制支付密码';",
  ].join('\n');
  const hits = oldNamesIn('x.tsx', src, [...OLD_A, ...OLD_B, ...OLD_C, ...OLD_D]);
  assert.deepEqual(hits.map((h) => h.name).sort(), ['两人点头', '多人确认', '我的账号安全', '提现必须验证支付密码', '新地址冷静期', '是否强制支付密码'].sort());
  const quiet = [
    "// 旧叫法「多人确认」「新地址冷静期」「我的账号安全」写在注释里",
    "const ok = '干净的一句'; /* 提现必须验证支付密码 */",
    "const reason = '勘误:原写「是否强制支付密码」';",
  ].join('\n');
  assert.deepEqual(oldNamesIn('y.ts', quiet, [...OLD_A, ...OLD_B, ...OLD_C, ...OLD_D]), []);
  // 报给人看的行号是原文里的行号(前面有多行注释也不前移)
  const withHeader = ['/** 说明', ' * 多行注释', ' */', "export const B = '新地址冷静期(小时)';"].join('\n');
  assert.equal(oldNamesIn('h.ts', withHeader, OLD_B)[0]?.line, 4);
});

test('② 扫描面下限:后台目录不少于下限,且本单改过的每个文件都在里面(扫描面塌了,「零命中」就是空转)', () => {
  const files = adminFace();
  assert.ok(files.filter((f) => f.startsWith('src/app/admin/')).length >= 120, '后台页目录扫到的文件太少');
  assert.ok(files.filter((f) => f.startsWith('src/app/platform/')).length >= 20, '平台页目录扫到的文件太少');
  assert.ok(files.filter((f) => f.startsWith('src/components/admin/')).length >= 10, '后台组件目录扫到的文件太少');
  for (const t of [
    'src/app/admin/approvals/ApprovalsClient.tsx', 'src/app/admin/security/page.tsx', 'src/app/platform/security/page.tsx',
    'src/app/admin/withdrawals/WithdrawalRulesForm.tsx', 'src/app/admin/withdrawal-rules/page.tsx',
    'src/app/admin/risk/RiskRulesForm.tsx', 'src/app/admin/operators/OperatorsClient.tsx',
    'src/lib/configAudit.ts', 'src/lib/approvalSingleOperator.ts', 'src/lib/operatorSecuritySpec.ts',
  ]) assert.ok(files.includes(t), `扫描面里没有 ${t}`);
  for (const f of ADMIN_LIB_FILES) assert.ok(files.includes(f), `登记的后台文案文件不存在:${f}`);
});

test('② 玩家面不在扫描面,而它保留旧叫法是真的(证明豁免的是一件真事,不是空豁免)', () => {
  const face = adminFace();
  const PLAYER = /^(src\/components\/wallet\/|src\/app\/\(member\)\/|src\/app\/wallet\/)/;
  assert.deepEqual(face.filter((f) => PLAYER.test(f)), [], '扫描面里混进了玩家面文件');
  // 2026-12-24(v2-features T06):删除确认那段话搬进了 addressBookPresentation.ts(与新版 /v2 共用),跟着改指过去。
  const PLAYER_FILE = 'src/components/wallet/addressBookPresentation.ts';
  assert.match(read(PLAYER_FILE), /新地址冷静期/, '玩家地址簿页不再写「新地址冷静期」了 —— 这条豁免该复核');
  // 且把玩家面文件喂给同一个扫描器,它确实会红(所以「不在扫描面」是唯一的豁免理由)
  assert.ok(oldNamesIn(PLAYER_FILE, read(PLAYER_FILE), OLD_B).length > 0,
    '玩家面文件喂给扫描器没有命中 —— 豁免的理由不成立了');
});

test('② A · 审批闸:后台字面量里没有「多人确认」「两人点头」', () => {
  const hits = scanFace(OLD_A);
  assert.deepEqual(hits, [], `后台还在用旧叫法(标准名:开关叫「审批闸」,说的是「需要别人批准」):\n${show(hits)}`);
});

test('② B · 冷静期:后台字面量里没有「新地址冷静期」(标准名「新收款地址冷静期」)', () => {
  const hits = scanFace(OLD_B);
  assert.deepEqual(hits, [], `后台还在用旧叫法:\n${show(hits)}`);
});

test('② C · 账号安全:后台字面量里没有「我的账号安全」(标准名「账号安全」)', () => {
  const hits = scanFace(OLD_C);
  assert.deepEqual(hits, [], `后台还在用旧叫法:\n${show(hits)}`);
});

test('② D · 支付密码开关:后台字面量里没有「提现必须验证支付密码」「是否强制支付密码」(标准名「提现要求支付密码」)', () => {
  const hits = scanFace(OLD_D);
  assert.deepEqual(hits, [], `后台还在用旧叫法:\n${show(hits)}`);
});

// ── 标准名落在对的地方(正向)────────────────────────────────────────────────

test('A · 审批页平静态标题是「需要别人批准后才生效」,不再说「多人确认」', () => {
  assert.equal(CALM_HEADLINE, '当前所有受控操作都需要别人批准后才生效');
  assert.doesNotMatch(CALM_HEADLINE, /多人|点头/);
});

// 2026-09-22 拆页:人数框、说明与「启用审批闸」开关都搬去了独立页面 `/admin/approval-settings`。
test('A · 审批设置的人数框说明写清「提交人之外」:列标题 + 表上方一句', () => {
  const s = code('src/app/admin/approval-settings/ApprovalSettingsClient.tsx');
  assert.match(s, /title: '需要几人批准\(提交人之外\)'/, '人数框的列标题没写「提交人之外」');
  assert.match(s, /「需要几人批准」指提交人之外还需要几个人批准:填 1 = 另一个人批准后才生效;填 0 = 这一类不需要审批/, '表上方那句说明没了');
  assert.match(s, /启用审批闸/, '开关不再叫「审批闸」');
});

test('B · 冷静期:审计 / 风控策略页读的登记表 label 是「新收款地址冷静期(小时)」,提现规则页同名', () => {
  assert.equal(moneyGateOf('withdrawal.addressCooldownHours')?.label, '新收款地址冷静期(小时)');
  assert.match(code('src/app/admin/withdrawals/WithdrawalRulesForm.tsx'), /<div style=\{\{ marginBottom: 4 \}\}>新收款地址冷静期<\/div>/);
  // 2026-09-22:收款地址黑名单已拆到独立页 `/admin/withdrawal-blacklist`,本页描述不再提它。
  assert.match(code('src/app/admin/withdrawal-rules/page.tsx'), /新收款地址冷静期/);
});

test('C · 账号安全:两个页面标题、被重置 / 被拒的话都叫「账号安全」', () => {
  assert.match(code('src/app/admin/security/page.tsx'), /<PageTitle title="账号安全"/);
  assert.match(code('src/app/platform/security/page.tsx'), /<PageTitle title="账号安全"/);
  assert.match(code('src/app/admin/AdminShell.tsx'), /label: '账号安全'/);
  const notice = resetNotice({ actorEmail: 'a@x.test', reason: '手机丢失', wasSuper: false });
  assert.match(notice.body, /可以在「账号安全」里重新开启/);
  assert.match(operatorManageMessage('self', 'reset2fa'), /自己的两步验证在「账号安全」里管理/);
});

test('D · 提现要求支付密码:开关文字与页头副标题', () => {
  assert.match(code('src/app/admin/withdrawals/WithdrawalRulesForm.tsx'), /<Text strong>提现要求支付密码<\/Text>/);
  assert.match(code('src/app/admin/withdrawal-rules/page.tsx'), /是否要求支付密码/);
  assert.equal(moneyGateOf('withdrawal.requirePaymentPassword')?.label, '提现要求支付密码');
});

// ═════════════════════════════════════════════════════════════════════════════
// ③ F · 低危措辞与对齐
// ═════════════════════════════════════════════════════════════════════════════

test('F① 导出超限的话不说「残缺文件」,含数字的前半句不变(审计导出)', () => {
  assert.equal(
    auditExportRefusal(AUDIT_EXPORT_MAX + 1),
    `命中 ${AUDIT_EXPORT_MAX + 1} 条,超过单次导出上限 ${AUDIT_EXPORT_MAX} 条,没有生成文件。请缩小时间范围或加上其他筛选条件后再导出。`,
  );
  assert.equal(auditExportRefusal(AUDIT_EXPORT_MAX), null, '刚好等于上限不该拒');
});

test('F① 导出超限的话不说「残缺文件」,含数字的前半句不变(游戏注单导出)', () => {
  assert.equal(exportRefusal(60, 50), '本次筛选命中 60 局,超过单次导出上限 50 局,没有生成文件。请收窄时间或其他筛选条件后再导出。');
  assert.equal(exportRefusal(50, 50), null);
});

test('F② 黑名单说明里不再露内部动作名:读审计登记表的中文名,且 key 与写审计用的常量是同一个', () => {
  const s = code('src/app/admin/withdrawals/BlockedAddressesSection.tsx');
  assert.doesNotMatch(s, /<Text code>/, '说明里又出现了等宽的内部动作名');
  const m = s.match(/auditActionLabel\('([^']+)'\)/);
  // 内部动作名只许作为 auditActionLabel 的参数出现(取中文名用),不许直接当文字渲染出去
  assert.doesNotMatch(s.replace(/auditActionLabel\('[^']+'\)/g, ''), /[a-z]+\.[a-z_]+\.rejected/, '说明里出现了内部动作名的字面量');
  assert.ok(m, '说明没有读 auditActionLabel(登记表)');
  assert.equal(m![1], BLOCK_ATTEMPT_AUDIT_ACTION, '这里的 key 与服务端写审计的动作名不是同一个 —— 审计页里查不到这个中文名');
  assert.equal(auditActionLabel(m![1]), '提现命中收款地址黑名单(被拒)');
});

test('F② 「它(拒绝时……)」括号前没有多余的空格:同一行,半角括号', () => {
  const s = read('src/app/admin/withdrawals/WithdrawalRulesForm.tsx');
  assert.match(s, /才能提到它\(拒绝时会告诉玩家具体什么时候可以\)。/, '括号与「它」不在同一行 —— JSX 换行会渲染出一个空格');
  assert.doesNotMatch(s, /它\s*（/, '又出现了「它 （」');
});

test('F③ 拆单规则表单的话读得通:「一个时间窗内提现笔数(含本笔)达到 ≥」', () => {
  const s = code('src/app/admin/risk/RiskRulesForm.tsx');
  assert.match(s, /一个时间窗内提现笔数\(含本笔\)达到 ≥/);
  assert.doesNotMatch(s, /窗口内\(含本笔\)达到/, '旧说法回来了');
});

test('F④ 操作员表:超管行与别的行的「重置两步验证」共用同一个前导槽(左缘同一个 x)', () => {
  const s = code('src/app/admin/operators/OperatorsClient.tsx');
  assert.match(s, /const OPS_LEAD_SLOT = \{[^}]*width: 100[^}]*\} as const;/, '前导槽常量没了或宽度变了(要回来重量)');
  const superBranch = regionFrom(s, 'op.isSuper || op.role?.name === TENANT_SUPER_ROLE_NAME', 'return (', '超管行分支');
  assert.match(superBranch, /<Space size=\{0\}><span style=\{OPS_LEAD_SLOT\} \/>\{resetBtn\}<\/Space>/, '超管行没有占前导槽 —— 重置链接又会比别的行靠左 100px');
  assert.match(s, /<span style=\{OPS_LEAD_SLOT\}>\s*<Button[\s\S]*?openEditOp\(op\)[\s\S]*?deleteOp\(op\)[\s\S]*?<\/span>\s*\{resetBtn\}/,
    '普通行的「编辑 · 删除」没在前导槽里,或重置链接没紧跟在槽后面');
});
