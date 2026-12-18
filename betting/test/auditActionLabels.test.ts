import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { stripComments } from './riskFlagWriteScan';
import { scanAuditActions, readSrc, type AuditSite } from './auditActionScan';
import {
  AUDIT_ACTION_LABELS, AUDIT_ACTION_KEYS, AUDIT_REJECTED_SUFFIX, AUDIT_PENDING_SUFFIX,
  auditActionLabel, isRegisteredAuditAction, unregisteredAuditActionText, auditActionOptions,
} from '../src/lib/auditActionLabels';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

// ═════════════════════════════════════════════════════════════════════════════
// 审计动作中文名登记表(T31,2026-09-21 战役「风控与审计整改」· 盘点 #20)
// ═════════════════════════════════════════════════════════════════════════════
//
// 审计页原来把动作键原样显示。现在只有 `src/lib/auditActionLabels.ts` 一张表,而这一份守卫钉两个方向:
// ① 仓库里每个写审计的动作键都必须在表里(漏一个红并点名);② 表里每个键都必须真有写入方(死键红)。
// 两个方向都要有 —— 只有 ① 的话表会烂成一堆没人写的键,只有 ② 的话新加的英文键悄悄以英文上线。
//
// 动作键的取法见 `test/auditActionScan.ts` 头部:字面量的自动收,**间接写的点必须在下面 `DYNAMIC_SITES` 登记**。

interface DeclaredKey { key: string; proof: { file: string; text: string } }
interface DynamicSite {
  file: string;
  /** 调用点的 `action:` 表达式(归一化空白),与扫描器给的逐字相等。 */
  expr: string;
  /** 这个点可能写出的键(只列扫描器自己收不到的);可以为空 —— 键由别处的对象字面量给出、扫描器已收。 */
  keys: DeclaredKey[];
  /** 键是参数传进来的:整个文件里以这个前缀开头的字面量都算进来(`gated(fn, 'custody.setX')`)。 */
  sweepPrefix?: string;
  why: string;
}

const CUSTODY = 'src/app/api/admin/custody/route.ts';
const USERS = 'src/app/api/admin/users/route.ts';
const RISK = 'src/app/api/admin/risk/route.ts';
const DEPOSIT_ID = 'src/app/api/admin/deposits/[id]/route.ts';
const LOTTERY_DRAW = 'src/app/api/admin/lottery/draws/[id]/route.ts';
const TENANT = 'src/app/api/admin/tenant/route.ts';
const BLOCKED = 'src/lib/blockedWithdrawalAddresses.ts';
const BLOCKED_SPEC = 'src/lib/blockedAddressSpec.ts';

const k = (key: string, file: string, text: string = `'${key}'`): DeclaredKey => ({ key, proof: { file, text } });

/**
 * **间接写审计的点**登记表。每一条:这个点写的键从哪来、可能是哪几个。
 * 加一处新的间接写审计(动作键不是字面量)而没来登记 → 下面「间接点」那条红并点名;
 * 登记的点被改没了 → 「登记项自清洁」那条红。
 */
const DYNAMIC_SITES: DynamicSite[] = [
  {
    file: CUSTODY, expr: 'auditAction', sweepPrefix: 'custody.',
    keys: ['custody.setPayoutMode', 'custody.setTreasury', 'custody.setMinDeposit', 'custody.setPayoutSecret'].map((x) => k(x, CUSTODY)),
    why: '托管保存走 `gated(fn, 审计动作, …)`,动作名是参数;整个文件里 `custody.` 开头的字面量都算键(sweepPrefix)',
  },
  {
    file: DEPOSIT_ID, expr: '`deposit.${ctx.action}`',
    keys: ['deposit.credit', 'deposit.reverse', 'deposit.sgpayRequery'].map((x) => k(x, DEPOSIT_ID, "const ACTIONS = ['credit', 'reverse', 'sgpayRequery']")),
    why: '被拒留痕的动作名 = `deposit.` + 请求里的动作,取值范围就是同文件的 ACTIONS 常量',
  },
  {
    file: LOTTERY_DRAW, expr: 'auditAction',
    keys: [k('lottery.setDrawOdds', LOTTERY_DRAW), k('lottery.publish', LOTTERY_DRAW)],
    why: '`saveDrawPlaysGated` 的审计动作是参数:改赔率传 `lottery.setDrawOdds`、开盘带赔率时传 `lottery.publish`',
  },
  {
    file: RISK, expr: '`user.${action}`',
    keys: ['user.ban', 'user.unban'].map((x) => k(x, RISK, "action === 'ban' || action === 'unban'")),
    why: '风控页封 / 解封:动作只有 ban / unban 两个(同函数里的 if 条件)',
  },
  {
    file: USERS, expr: '`user.${body.action}`',
    keys: ['user.ban', 'user.unban'].map((x) => k(x, USERS, "body.action === 'ban' || body.action === 'unban'")),
    why: '用户管理封 / 解封:同上',
  },
  {
    file: USERS, expr: 'rejectedBase(action)',
    keys: [k('user.adjust', USERS)],
    // 原「解绑玩家邮箱」一档已随该功能整体下线(2026-09-22)一并删除,`rejectedBase` 只剩这一个值。
    why: '被拒留痕的基础动作固定为 user.adjust(`REJECT_AUDITED` 只剩 adjust 一项)',
  },
  {
    file: TENANT, expr: 'auditActionFor(changes)',
    keys: [k('tenant.update', 'src/lib/configAudit.ts'), k('tenant.limits.update', 'src/lib/configAudit.ts')],
    why: '租户设置保存的动作名由 `configAudit.auditActionFor` 按「动没动资金闸」二选一',
  },
  {
    file: 'src/lib/approvalActions.ts', expr: 'args.action',
    keys: [k('lottery.saveConfig', 'src/lib/approvalActions.ts', "action: 'lottery.saveConfig'"), k('lottery.setDrawOdds', 'src/lib/approvalActions.ts', "action: 'lottery.setDrawOdds'")],
    why: '`writeRelaxAudit` 的动作是参数:审批通过后执行的六合彩模板 / 本期赔率放松各传一个',
  },
  {
    file: 'src/lib/approvals.ts', expr: '(no action: property)',
    keys: ['approval.expired', 'approval.interrupted'].map((x) => k(x, 'src/lib/approvals.ts')),
    why: '`finalizeStale` 把动作名先算进局部变量再简写传入',
  },
  {
    file: BLOCKED, expr: 'BLOCK_AUDIT_ACTION.add',
    keys: [k('withdrawal.address_block.add', BLOCKED_SPEC, "add: 'withdrawal.address_block.add'")],
    why: '动作名是 `blockedAddressSpec.BLOCK_AUDIT_ACTION` 常量',
  },
  {
    file: BLOCKED, expr: 'BLOCK_AUDIT_ACTION.remove',
    keys: [k('withdrawal.address_block.remove', BLOCKED_SPEC, "remove: 'withdrawal.address_block.remove'")],
    why: '同上',
  },
  {
    file: BLOCKED, expr: 'BLOCK_AUDIT_ACTION.attempt',
    keys: [k('withdrawal.address_block', BLOCKED_SPEC, "attempt: 'withdrawal.address_block'")],
    why: '同上;经 `writeRejectionAudit` 落库时是 `withdrawal.address_block.rejected`,登记的是它的基础动作',
  },
  {
    file: 'src/lib/deposits.ts', expr: '(no action: property)', keys: [],
    why: '四个入账函数把调用方给的 `audit` 参数展开后同事务写;`action:` 在调用方的对象字面量里,扫描器已收',
  },
  {
    file: 'src/lib/manualDeposit.ts', expr: 'a.action',
    keys: [
      k('deposit.credit', 'src/lib/manualDeposit.ts'), k('settlement.import', 'src/lib/manualDeposit.ts'),
      k('deposit.manualCredit', 'src/lib/manualDeposit.ts'),
    ],
    why: '转审批留痕的动作来自 `pendingAuditOf(payload)` 按来源三选一',
  },
  {
    file: 'src/lib/operatorLockAlert.ts', expr: 'LOGIN_LOCKED_ACTION',
    keys: [k('admin.login_locked', 'src/lib/operatorLockAlert.ts', "LOGIN_LOCKED_ACTION = 'admin.login_locked'")],
    why: '动作名是同文件导出的常量',
  },
];

const scan = scanAuditActions();

const siteKey = (s: Pick<AuditSite, 'file' | 'expr'>) => `${s.file}\t${s.expr}`;
const declared = new Set<string>(DYNAMIC_SITES.flatMap((d) => d.keys.map((x) => x.key)));

/** 每个 `sweepPrefix` 文件里以该前缀开头的字面量(注释已剥)。 */
function sweptKeys(): { key: string; file: string }[] {
  const out: { key: string; file: string }[] = [];
  for (const d of DYNAMIC_SITES) {
    if (!d.sweepPrefix) continue;
    const src = stripComments(readSrc(d.file));
    for (const m of src.matchAll(new RegExp(`'(${d.sweepPrefix.replace('.', '\\.')}[A-Za-z0-9_.-]+)'`, 'g'))) out.push({ key: m[1], file: d.file });
  }
  return out;
}
const swept = sweptKeys();

// ── 一 · 表本身 ────────────────────────────────────────────────────────────

test('登记表:每个键都有非空中文名 —— 空名在审计页上是一格空白,运营以为界面坏了', () => {
  assert.ok(AUDIT_ACTION_KEYS.length >= 200, `登记表只有 ${AUDIT_ACTION_KEYS.length} 项 —— 多半被误删了一大片`);
  const blank = AUDIT_ACTION_KEYS.filter((x) => !AUDIT_ACTION_LABELS[x].trim());
  assert.deepEqual(blank, [], `这些动作的中文名是空的:${blank.join(' / ')}`);
});

test('登记表:没有两个动作叫同一个中文名 —— 同名的两个动作运营分不出是哪件事', () => {
  const by = new Map<string, string[]>();
  for (const [key, v] of Object.entries(AUDIT_ACTION_LABELS)) by.set(v, [...(by.get(v) ?? []), key]);
  const dup = [...by].filter(([, ks]) => ks.length > 1).map(([v, ks]) => `「${v}」← ${ks.join(' + ')}`);
  assert.deepEqual(dup, [], `同一个中文名挂在多个动作上:\n${dup.join('\n')}`);
});

test('登记表:中文名不写 markdown 记号,也不留英文键的原样(那是没翻译)', () => {
  for (const [key, v] of Object.entries(AUDIT_ACTION_LABELS)) {
    assert.ok(!/[*`]/.test(v), `${key} 的中文名里有 markdown 记号:${v}`);
    assert.ok(/[一-鿿]/.test(v), `${key} 的名字里没有中文:${v}`);
  }
});

test('登记表:源码里的条目数 = 运行时键数 —— 同一个键写两遍会被静默合成一条', () => {
  const src = stripComments(read('src/lib/auditActionLabels.ts'));
  const from = src.indexOf('export const AUDIT_ACTION_LABELS');
  const to = src.indexOf('\n};', from);
  assert.ok(from >= 0 && to > from, '找不到登记表的字面量范围 —— 这条守卫的锚点丢了');
  const body = src.slice(from, to);
  const entries = [...body.matchAll(/^\s+'([^']+)':\s*'/gm)].map((m) => m[1]);
  assert.ok(entries.length >= 200, `只解析出 ${entries.length} 个条目 —— 解析塌了,这条在空转`);
  const seen = new Set<string>();
  const dupKeys = entries.filter((e) => (seen.has(e) ? true : (seen.add(e), false)));
  assert.deepEqual(dupKeys, [], `这些键写了不止一次(后写的盖掉先写的):${dupKeys.join(' / ')}`);
  assert.equal(entries.length, AUDIT_ACTION_KEYS.length);
});

// ── 二 · 后缀推导 ──────────────────────────────────────────────────────────

test('后缀:`.rejected` / `.pending_approval` 由表推导,基础动作登记一次就够', () => {
  assert.equal(auditActionLabel('user.adjust'), '人工调整余额');
  assert.equal(auditActionLabel('user.adjust.rejected'), '人工调整余额(被拒)');
  assert.equal(auditActionLabel('user.adjust.pending_approval'), '人工调整余额(待审批)');
  // 只经拒绝路径落库的基础动作(`writeRejectionAudit` 单写):基础键登记了,`.rejected` 形态也有名字
  assert.equal(auditActionLabel('withdrawal.address_block.rejected'), '提现命中收款地址黑名单(被拒)');
  assert.ok(isRegisteredAuditAction('user.adjust.rejected'));
  assert.ok(isRegisteredAuditAction('tenant.limits.update.pending_approval'));
});

test('后缀:基础动作没登记时,带后缀的形态不能被当成「已登记」', () => {
  assert.equal(isRegisteredAuditAction('nothing.here.rejected'), false);
  assert.equal(auditActionLabel('nothing.here.rejected'), unregisteredAuditActionText('nothing.here.rejected'));
  // 后缀本身不是动作
  assert.equal(isRegisteredAuditAction('.rejected'), false);
  assert.equal(isRegisteredAuditAction('.pending_approval'), false);
});

test('兜底:库里有、表里没有的动作显示成说得清的话,不是裸键、不是空白;原型链上的名字不算已登记', () => {
  const t = auditActionLabel('retired.thing');
  assert.equal(t, unregisteredAuditActionText('retired.thing'));
  assert.match(t, /未登记/);
  assert.match(t, /retired\.thing/, '兜底里要带原键,运营才能拿去问');
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.equal(isRegisteredAuditAction(name), false, `${name} 被当成了已登记动作`);
    assert.equal(auditActionLabel(name), unregisteredAuditActionText(name));
  }
  for (const key of AUDIT_ACTION_KEYS) assert.ok(isRegisteredAuditAction(key), `${key} 登记了却认不出`);
});

test('下拉:选项显示「中文名(英文键)」,值仍是英文键;没登记的照原样', () => {
  const o = auditActionOptions(['user.adjust', 'retired.thing', 'user.adjust.rejected']);
  assert.deepEqual(o[0], { label: '人工调整余额(user.adjust)', value: 'user.adjust' });
  assert.deepEqual(o[1], { label: 'retired.thing', value: 'retired.thing' });
  assert.deepEqual(o[2], { label: '人工调整余额(被拒)(user.adjust.rejected)', value: 'user.adjust.rejected' });
});

test('后缀常量与写入口一致:改了 `audit.ts` 里的后缀而这里没改,推导就静默失效', () => {
  const audit = stripComments(read('src/lib/audit.ts'));
  assert.ok(audit.includes(`\`\${action}${AUDIT_REJECTED_SUFFIX}\``), '`writeRejectionAudit` 的后缀与登记表的 AUDIT_REJECTED_SUFFIX 不一致');
  assert.ok(audit.includes(`\`\${action}${AUDIT_PENDING_SUFFIX}\``), '`writePendingApprovalAudit` 的后缀与登记表的 AUDIT_PENDING_SUFFIX 不一致');
});

// ── 三 · 扫描器自检:扫描面别塌 ─────────────────────────────────────────────

test('扫描器自检:扫描面有下限,代表性文件在集合里(新文件也在:未跟踪但未忽略)', () => {
  assert.ok(scan.filesScanned >= 900, `只扫了 ${scan.filesScanned} 个源文件 —— 扫描面塌了`);
  assert.ok(scan.sites.length >= 200, `只找到 ${scan.sites.length} 处审计写入点 —— 调用点的识别塌了`);
  assert.ok(scan.keys.size >= 200, `只收到 ${scan.keys.size} 个动作键 —— 收键塌了,后面两个方向的断言在空转`);
  for (const f of ['src/lib/auditActionLabels.ts', 'src/lib/withdrawals.ts', 'src/lib/adminAdjust.ts', 'src/app/api/admin/operators/[id]/reset-2fa/route.ts']) {
    assert.ok(scan.files.includes(f), `${f} 不在扫描面里`);
  }
  // 代表性的键:出处不同的几种写法各一个(字面量 / 三元 / auditLog.create 直写 / 对象递进去)
  const fileOf = (key: string) => [...(scan.keys.get(key) ?? [])].join(',');
  assert.match(fileOf('operator.2fa_reset'), /reset-2fa\/route\.ts/);
  assert.match(fileOf('user.unban'), /adminUserBulk\.ts/, '三元写法里的键没收到');
  assert.match(fileOf('payout.sent'), /withdrawals\.ts/, 'auditLog.create 直写的键没收到');
  assert.match(fileOf('deposit.reverse'), /deposits\/\[id\]\/route\.ts/, '先造对象再递给入账函数的键没收到');
});

test('扫描器交叉验证:另一种取法(不配括号、不剥注释的裸正则)收到的键,扫描器 + 登记的间接点必须都包含', () => {
  // 两种取法原理不同:裸正则只认 `action: '带点字面量'` 紧挨着的写法,扫描器按括号配对读整个表达式。
  // (裸正则认不出三元 / 多行写法,所以它的数比扫描器少 —— 下限按它自己的量放。)
  // 前者收到而后者没收到 = 括号配对在某处读断了(或键只出现在注释里 —— 那一类下面显式列出、有解释)。
  const rawKeys = new Map<string, string>();
  for (const f of repoFiles(/^src\/.*\.(ts|tsx)$/)) {
    for (const m of readSrc(f).matchAll(/\baction:\s*'([a-z0-9][a-z0-9_]*(?:\.[A-Za-z0-9_-]+)+)'/g)) rawKeys.set(m[1], f);
  }
  assert.ok(rawKeys.size >= 150, `裸正则只收到 ${rawKeys.size} 个 —— 取法本身塌了`);
  // 只出现在注释里的:`configAudit.ts` 头注写着 `action: 'tenant.update'`(它是登记的间接点键,不算漏)
  const missing = [...rawKeys].filter(([key]) => !scan.keys.has(key) && !declared.has(key)).map(([key, f]) => `${key}(${f})`);
  assert.deepEqual(missing, [], `裸正则收到而扫描器没收到:${missing.join(' / ')}`);
});

// ── 四 · 方向一:每个写审计的动作键都必须在表里 ────────────────────────────

test('漏登记:仓库里每个写审计的动作键都必须在登记表里 —— 漏一个红并点名', () => {
  const all = new Map<string, string>();
  for (const [key, files] of scan.keys) all.set(key, [...files].join(', '));
  for (const d of DYNAMIC_SITES) for (const x of d.keys) if (!all.has(x.key)) all.set(x.key, `${d.file}(登记的间接点)`);
  for (const s of swept) if (!all.has(s.key)) all.set(s.key, `${s.file}(sweepPrefix)`);
  const missing = [...all].filter(([key]) => !isRegisteredAuditAction(key)).map(([key, where]) => `${key} ← ${where}`);
  assert.deepEqual(missing, [],
    `这些审计动作没有中文名 —— 到 src/lib/auditActionLabels.ts 的 AUDIT_ACTION_LABELS 里加一行:\n${missing.join('\n')}`);
  assert.ok(all.size >= 210, `只有 ${all.size} 个动作键参与比对`);
});

// ── 五 · 方向二:表里每个键都必须真有写入方 ─────────────────────────────────

test('死键:登记表里的每个动作键都必须真有写入方 —— 防表烂掉', () => {
  const writers = new Set<string>([...scan.keys.keys(), ...declared, ...swept.map((s) => s.key)]);
  const dead = AUDIT_ACTION_KEYS.filter((key) => !writers.has(key));
  assert.deepEqual(dead, [],
    `这些键登记了,但仓库里找不到写它的地方(改名 / 删功能后没清):${dead.join(' / ')}`);
});

// ── 六 · 间接点 ───────────────────────────────────────────────────────────

test('间接点:动作键不是字面量的审计写入点,必须逐个在 DYNAMIC_SITES 里登记', () => {
  assert.ok(scan.indirectSites.length >= 10, `只识别出 ${scan.indirectSites.length} 个间接点 —— 识别塌了`);
  const known = new Set(DYNAMIC_SITES.map((d) => `${d.file}\t${d.expr}`));
  const unknown = scan.indirectSites.filter((s) => !known.has(siteKey(s)))
    .map((s) => `${s.file}:${s.line} ${s.fn}(action: ${s.expr})`);
  assert.deepEqual(unknown, [],
    `这些审计写入点的动作键不是字面量,扫描器看不出它写什么 —— 到本文件的 DYNAMIC_SITES 登记它可能写的键:\n${unknown.join('\n')}`);
});

test('登记项自清洁:DYNAMIC_SITES 里每一条都要对得上一个真实的间接点,声明的键都在表里且有证据', () => {
  const live = new Set(scan.indirectSites.map(siteKey));
  const stale = DYNAMIC_SITES.filter((d) => !live.has(`${d.file}\t${d.expr}`)).map((d) => `${d.file} ← ${d.expr}`);
  assert.deepEqual(stale, [], `这些登记项在源码里找不到对应的间接点(点被改没了 / 改成字面量了):\n${stale.join('\n')}`);

  for (const d of DYNAMIC_SITES) {
    assert.ok(d.why.trim(), `${d.file} 的登记项没写理由`);
    for (const x of d.keys) {
      assert.ok(isRegisteredAuditAction(x.key), `${d.file} 声明了键 ${x.key},但登记表里没有`);
      const src = stripComments(readSrc(x.proof.file));
      assert.ok(src.includes(x.proof.text), `${x.key} 的证据没找到:${x.proof.file} 里没有 ${x.proof.text}`);
    }
  }
});

test('sweepPrefix:托管保存文件里每个 `custody.` 字面量都在表里 —— 新加一个 gated 键会在这里红', () => {
  assert.ok(swept.length >= 10, `sweepPrefix 只扫到 ${swept.length} 个 —— 前缀或文件变了`);
  const missing = swept.filter((s) => !isRegisteredAuditAction(s.key)).map((s) => `${s.key} ← ${s.file}`);
  assert.deepEqual(missing, [], `这些键在托管保存文件里以字面量出现却没登记:${missing.join(' / ')}`);
});

// ── 七 · 接线 ─────────────────────────────────────────────────────────────

test('接线:审计页的「操作」列与「动作」下拉真的在用登记表', () => {
  const page = stripComments(read('src/app/admin/audit/AuditTable.tsx'));
  assert.match(page, /auditActionLabel\(/, '审计页没用 auditActionLabel —— 操作列还是英文键');
  assert.match(page, /auditActionOptions\(/, '审计页的「动作」下拉没用 auditActionOptions —— 下拉里还是英文键');
});
