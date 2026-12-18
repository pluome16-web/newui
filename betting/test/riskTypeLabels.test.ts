import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';
import { findRiskFlagWrites, stripComments, typeIsChecked } from './riskFlagWriteScan';
import {
  RISK_TYPE_LABELS, riskTypeLabel, unregisteredRiskTypeText, isRegisteredRiskType,
  VOIDED_ROUND_CREDIT_FLAG, NEGATIVE_BALANCE_FLAG, UNANCHORED_CREDIT_FLAG,
} from '../src/lib/riskTypeLabels';
import * as riskLib from '../src/lib/risk';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const REGISTRY = 'src/lib/riskTypeLabels.ts';
const RISK = 'src/lib/risk.ts';
const PAGE = 'src/app/admin/risk/RiskClient.tsx';
const WD_PAGE = 'src/app/admin/withdrawals/WithdrawalsManager.tsx';
const DASHBOARD = 'src/lib/tenantDashboard.ts';

// ═════════════════════════════════════════════════════════════════════════════
// 风控告警类型的中文名:一张登记表(2026-09-18 战役「三方游戏修复」T09 · 风控盘点 #12)
// ═════════════════════════════════════════════════════════════════════════════
//
// 此前有三份表(`risk.ts` / 风控页客户端副本 / 提现审核页副本),每加一种告警只改一份,
// 另外两份就漂 —— PO 实机走查时风控告警页 4 行里 3 行显示成英文代码。
// 现在只有 `src/lib/riskTypeLabels.ts` 一份(纯层,客户端能引),写入口的 type 收窄成它的键。
//
// ── 本文件原来的两条守卫为什么退休(CLAUDE.md「守卫退休条款」)──────────────────
// ① 「`raiseFlag({ type: '字面值' })` 取到的每个类型,风控页都得有名字」→ 按条款 ② 退休:
//    同一形态已有更上游的机器判据 —— `raiseFlag` / `markWithdrawalForReview` 的 `type`
//    收窄成 `RiskFlagType`,直接写库处必须经 `riskFlagType(...)`,**写一个没登记的类型编译不过**。
//    而且那条的取数本身是瞎的:只认字面值(常量传入认不出),只扫 `raiseFlag`
//    (三个直接写库的文件看不见)—— 这次漏掉的 6 种里有 5 种正是从这两个洞漏出去的。
//    取代它的是下面「写入口」那组:不管 type 从哪来,先找每一处往 RiskFlag 写行的调用。
// ② 「风控页与 risk.ts 两份表对同一个类型不许说不同的话」→ 按条款 ① 退休:它断的
//    第二份表已不存在。取代它的是「不许再有第二份」那条 —— 两份不说不同的话,最硬的做法是只有一份。

// ── 一 · 登记表本身 ──────────────────────────────────────────────────────────

test('登记表:每个类型都有非空中文名 —— 空名在页面上是一格空白,运营以为界面坏了', () => {
  const keys = Object.keys(RISK_TYPE_LABELS);
  assert.ok(keys.length >= 20, `登记表只有 ${keys.length} 项 —— 多半被误删了一大片`);
  const blank = keys.filter((k) => !String(RISK_TYPE_LABELS[k as keyof typeof RISK_TYPE_LABELS]).trim());
  assert.deepEqual(blank, [], `这些类型的中文名是空的:${blank.join(' / ')}`);
});

test('登记表:没有两个类型叫同一个中文名 —— 同名的两种告警运营分不出是哪件事', () => {
  const byLabel = new Map<string, string[]>();
  for (const [k, v] of Object.entries(RISK_TYPE_LABELS)) byLabel.set(v, [...(byLabel.get(v) ?? []), k]);
  const dup = [...byLabel].filter(([, ks]) => ks.length > 1).map(([v, ks]) => `「${v}」← ${ks.join(' + ')}`);
  assert.deepEqual(dup, [], `同一个中文名挂在多个类型上:\n${dup.join('\n')}`);
});

test('登记表:源码里的条目数 = 运行时键数 —— 同一个键写两遍会被静默合成一条', () => {
  const body = regionFrom(stripComments(read(REGISTRY)), 'export const RISK_TYPE_LABELS = {', '\n} as const;', '登记表条目');
  const entries = [...body.matchAll(/^\s+(\[[A-Z_]+\]|[a-z_]+):\s*'/gm)].map((m) => m[1]);
  assert.ok(entries.length >= 20, `只解析出 ${entries.length} 个条目 —— 解析塌了,这条在空转`);
  const seen = new Set<string>();
  const dupKeys = entries.filter((e) => (seen.has(e) ? true : (seen.add(e), false)));
  assert.deepEqual(dupKeys, [], `登记表里这些键写了不止一次(后写的会盖掉先写的):${dupKeys.join(' / ')}`);
  assert.equal(entries.length, Object.keys(RISK_TYPE_LABELS).length,
    `源码 ${entries.length} 条而运行时 ${Object.keys(RISK_TYPE_LABELS).length} 个键 —— 有两个条目算出了同一个键`);
});

test('登记表:本单点名的类型都在(PO 走查截图 3 种 + 盘点 #12 另 3 种 + 提现复核原因)', () => {
  for (const t of [UNANCHORED_CREDIT_FLAG, VOIDED_ROUND_CREDIT_FLAG, NEGATIVE_BALANCE_FLAG,
    'risk_eval_error', 'manual_credit', 'payout_transfer_contested', 'high_risk_user']) {
    assert.ok(isRegisteredRiskType(t), `${t} 没登记 —— 风控页 / 提现审核页会显示成兜底文案`);
  }
});

test('兜底:库里有、表里没有的类型显示成人话,不是裸代码,也不是空白', () => {
  assert.equal(riskTypeLabel('retired_thing'), unregisteredRiskTypeText('retired_thing'));
  assert.notEqual(riskTypeLabel('retired_thing'), 'retired_thing', '没登记的类型回落成了裸代码');
  assert.match(riskTypeLabel('retired_thing'), /未登记/);
  assert.match(riskTypeLabel('retired_thing'), /retired_thing/, '兜底里要带原代码,运营才能拿去问');
  // 原型链上的名字不许被当成「已登记」—— `{}` 上本来就有 `constructor`。
  for (const t of ['constructor', 'toString', '__proto__']) {
    assert.equal(riskTypeLabel(t), unregisteredRiskTypeText(t), `${t} 被当成登记过的类型`);
  }
  for (const k of Object.keys(RISK_TYPE_LABELS)) {
    assert.notEqual(riskTypeLabel(k), unregisteredRiskTypeText(k), `${k} 登记了却走了兜底`);
  }
});

// ── 二 · 写入口:谁往 RiskFlag 里写了什么类型 ─────────────────────────────────

test('取数器自检:用常量传 type 的直接写库能被认出来 —— 旧守卫正是在这里瞎的', () => {
  const fixture = [
    '/** 块注释',
    ' *  占两行 —— 行号不许因为剥注释而前移 */',
    'export async function a() {',
    '  await prisma.riskFlag.create({',
    "    data: { tenantId: t, userId: u, type: SOME_NEW_FLAG, severity: 'HIGH', detail: {} },",
    '  }).catch(() => {});',
    '}',
  ].join('\n');
  const w = findRiskFlagWrites(fixture);
  assert.equal(w.length, 1, '一处直接写库没被认出来');
  assert.deepEqual(w[0].typeExprs, ['SOME_NEW_FLAG']);
  assert.equal(w[0].line, 4, '行号对不上 —— 报错会把人指到错的一行(剥块注释时把换行也删了?)');
  assert.equal(typeIsChecked(w[0], false), false, '常量传入被当成了「经过类型检查」');
});

test('取数器自检:经 riskFlagType 的算数;字面值 / 简写 / 批量 / 裸 SQL / 注释各归各档', () => {
  const ok = findRiskFlagWrites('await tx.riskFlag.create({ data: { type: riskFlagType(X_FLAG), severity } });');
  assert.equal(ok.length, 1);
  assert.equal(typeIsChecked(ok[0], false), true, '经 riskFlagType 的写入被判成没检查');

  const lit = findRiskFlagWrites("await db.riskFlag.create({ data: { type: 'manual_credit' } });");
  assert.equal(typeIsChecked(lit[0], false), false, '裸字面值被当成检查过 —— 拼错一个字母照样编译得过');

  const shorthand = findRiskFlagWrites('await prisma.riskFlag.create({ data: { tenantId, type, severity } });');
  assert.equal(shorthand.length, 1);
  assert.deepEqual(shorthand[0].typeExprs, [], '简写的 type 被当成取到了');
  assert.equal(typeIsChecked(shorthand[0], false), false, '取不到 type 的写入被放过');

  const many = findRiskFlagWrites("await prisma.riskFlag.createMany({ data: [{ type: riskFlagType('a') }, { type: 'b' }] });");
  assert.equal(many[0].kind, 'createMany');
  assert.equal(typeIsChecked(many[0], false), false, 'createMany 里只要有一行没检查就不算');

  const raw = findRiskFlagWrites('await prisma.$executeRaw`INSERT INTO "RiskFlag" (id, type) VALUES (1, 2)`;');
  assert.equal(raw.length, 1);
  assert.equal(raw[0].kind, 'rawInsert');
  assert.equal(typeIsChecked(raw[0], true), false, '裸 SQL 写 RiskFlag 被放过');

  const args = findRiskFlagWrites('await client.riskFlag.create({ data: { type: args.type } });');
  assert.equal(typeIsChecked(args[0], false), false, '`args.type` 只在 raiseFlag 本体里放行');
  assert.equal(typeIsChecked(args[0], true), true);

  const commented = findRiskFlagWrites("// 以前写的是 prisma.riskFlag.create({ data: { type: 'x' } })\nconst a = 1;");
  assert.equal(commented.length, 0, '注释里的写法被当成了写入口');
});

test('写入口:src 里每一处往 RiskFlag 写行的调用,type 都在那一行被类型检查', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200, `只扫到 ${files.length} 个源文件 —— 扫描面塌了`);
  const all: Array<{ file: string; w: ReturnType<typeof findRiskFlagWrites>[number] }> = [];
  for (const f of files) for (const w of findRiskFlagWrites(read(f))) all.push({ file: f, w });

  // 前置断言写下限不写等号:今天 5 处(raiseFlag 本体 + 欠款 + 无锚入账 + 手工补记 + 出款争议)。
  // 扫到的少于这个数 = 取数器塌了,下面那条会在空集合上恒真。
  assert.ok(all.length >= 5, `只认出 ${all.length} 处写入口 —— 取数器塌了,守卫在空转`);
  const hit = new Set(all.map((a) => a.file));
  // 2026-09-19 T11:手工补记的服务层并入人工入账入口,`manual_credit` 标记的直接写库从 manualCredit.ts 搬到 manualDepositRun.ts。
  for (const f of [RISK, 'src/lib/manualDepositRun.ts', 'src/lib/unanchoredCredit.ts', 'src/lib/withdrawals.ts']) {
    assert.ok(hit.has(f), `${f} 的直接写库没被认出来 —— 取数器漏了一类写法`);
  }

  const riskSrc = stripComments(read(RISK));
  const rfStart = riskSrc.indexOf('async function raiseFlag(');
  const rfEnd = riskSrc.indexOf('\n}\n', rfStart);
  assert.ok(rfStart >= 0 && rfEnd > rfStart, '找不到 raiseFlag 本体 —— `args.type` 的放行已失去依据');
  const bad = all
    .filter(({ file, w }) => !typeIsChecked(w, file === RISK && w.index > rfStart && w.index < rfEnd))
    .map(({ file, w }) => `${file}:${w.line}(${w.kind},type = ${w.typeExprs.join(' / ') || '取不到'})`);
  assert.deepEqual(bad, [],
    `这些写入口的 type 没经过登记表的类型检查 —— 写一个没登记的类型也编译得过,页面上会冒出兜底文案:\n${bad.join('\n')}\n`
    + '改法:`type: riskFlagType(...)`(`src/lib/riskTypeLabels.ts`),并在登记表里加一行中文名。');
});

test('写入口:raiseFlag 与 markWithdrawalForReview 的 type 参数收窄成登记表的键', () => {
  const src = stripComments(read(RISK));
  const rf = regionFrom(src, 'async function raiseFlag(', '): Promise<boolean>', 'raiseFlag 签名');
  assert.match(rf, /\btype:\s*RiskFlagType;/, 'raiseFlag 的 type 不再是 RiskFlagType —— 没登记的类型又能写进库了');
  const mw = regionFrom(src, 'export async function markWithdrawalForReview(', ') {', 'markWithdrawalForReview 签名');
  assert.match(mw, /\btype:\s*RiskFlagType,/, '提现复核原因的 type 不再是 RiskFlagType —— 审核页会冒出兜底文案');
});

// ── 三 · 只有一份 ────────────────────────────────────────────────────────────

// 「第二份表」的判据是两条,任一命中即红:
//   (a) 某一行把登记过的类型映射到**与登记表一字不差**的中文名 —— 那就是抄过去的,哪怕只抄了一行;
//   (b) 同一个文件里有 ≥ 3 个登记过的类型作键、值是字符串 —— 形状就是一张名字表(旧的两份副本是 13 行与 6 行)。
// ⚠️ 为什么不是「出现一个键就红」(第一版就是这么写的,当场红在一处正确的代码上):
// `fundsHoldNoticeSpec.ts` 用 `negative_balance` / `unanchored_credit` 作键,值是**给玩家看的下一步提示**
// (「充值补平后自动解除」),不是类型的中文名 —— 那两个键来自资金保护态的原因(`FundsHoldReason`),
// 恰好与风控类型同值。一个键就红会逼人去改一张正确的表(纪律 ②ᵈ:红错了修守卫,并写明原来错在哪)。
// 接受的口子:只抄了 1~2 行**且改了措辞**的副本抓不到 —— 那种已经不是「同一份名字」了,运营看到的是两句不同的话。
test('不许有第二份:登记表之外不许再出现「类型代码 → 中文名」的表,三个常量也只在登记表里定义', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/).filter((f) => f !== REGISTRY);
  assert.ok(files.includes(PAGE) && files.includes(WD_PAGE), '两个页面不在扫描面里 —— 这条守的正是它们');
  const labels = RISK_TYPE_LABELS as Record<string, string>;
  const consts: Record<string, string> = {
    VOIDED_ROUND_CREDIT_FLAG, NEGATIVE_BALANCE_FLAG, UNANCHORED_CREDIT_FLAG,
  };
  const keyAlt = [...Object.keys(labels), ...Object.keys(consts).map((c) => `\\[${c}\\]`)].join('|');
  const row = new RegExp(`(?:^|[\\s{,])(?:'|")?(${keyAlt})(?:'|")?\\s*:\\s*(['"\`])((?:\\\\.|(?!\\2).)*)\\2`, 'gm');
  const constDef = new RegExp(`\\bconst\\s+(${Object.keys(consts).join('|')})\\s*=`, 'g');
  const bad: string[] = [];
  for (const f of files) {
    const src = stripComments(read(f));
    const keysHere = new Set<string>();
    const copied: string[] = [];
    for (const m of src.matchAll(row)) {
      const key = m[1].startsWith('[') ? consts[m[1].slice(1, -1)] : m[1];
      keysHere.add(key);
      if (m[3] === labels[key]) copied.push(`${key}: '${m[3]}'`);
    }
    if (copied.length > 0) bad.push(`${f}:抄了登记表的中文名(${copied.join(' / ')})`);
    else if (keysHere.size >= 3) bad.push(`${f}:另有一张以风控类型作键的名字表(${[...keysHere].join(' / ')})`);
    for (const m of src.matchAll(constDef)) bad.push(`${f}:又定义了一次 ${m[1]}(只许在登记表定义、别处再导出)`);
  }
  assert.deepEqual(bad, [],
    `风控类型的中文名 / 类型常量出现了第二份 —— 两份必然漂,漂了页面上就是英文代码:\n${bad.join('\n')}\n`
    + '改法:从 `@/lib/riskTypeLabels` 取 `riskTypeLabel` / 常量。');
});

test('只有一份:risk.ts 对外的 riskTypeLabel 就是登记表那一个(不是另写的一份)', () => {
  assert.equal(riskLib.riskTypeLabel, riskTypeLabel, 'risk.ts 导出的 riskTypeLabel 不是登记表的 —— 服务端又有了自己的一份');
  assert.equal(riskLib.VOIDED_ROUND_CREDIT_FLAG, VOIDED_ROUND_CREDIT_FLAG);
});

// ── 四 · 五处显示都读登记表(逐处各钉一条,纪律 ②⁷)──────────────────────────

test('读①:风控告警页「类型」列用登记表', () => {
  const s = stripComments(read(PAGE));
  assert.match(s, /import \{[^}]*\briskTypeLabel\b[^}]*\} from '@\/lib\/riskTypeLabels'/, '风控页没从登记表引 riskTypeLabel');
  assert.match(s, /title: '类型'[^\n]*riskTypeLabel\(v\)/, '「类型」列不是用登记表渲染的');
});

test('读②:提现审核页的复核原因(悬停那句)用登记表 —— 全部原因与单值两条分支都要', () => {
  const s = stripComments(read(WD_PAGE));
  assert.match(s, /import \{[^}]*\briskTypeLabel\b[^}]*\} from '@\/lib\/riskTypeLabels'/, '提现审核页没从登记表引 riskTypeLabel');
  const fn = regionFrom(s, 'function riskReasonText(', '\n}\n', '提现审核页 riskReasonText');
  assert.match(fn, /riskTypeLabel\(r\.type\)/, '「全部原因」那条分支没用登记表');
  assert.match(fn, /riskTypeLabel\(w\.riskType\)/, '存量单值那条分支没用登记表');
});

test('读③:提现审核页详情抽屉的「风控标记」用登记表', () => {
  // 2026-09-18 T05 改:抽屉原来自己写 `riskTypeLabel(detailRow.riskType)`(只读单值,两类原因只显示一个),
  // 现在改调 `riskReasonText(detailRow)` —— 与列表悬停同一个函数,而那个函数里用登记表由读② 钉着。
  // 所以这条改钉「抽屉经 riskReasonText 取名」:原来那条断言在新写法下会红,但红得不对(登记表仍被用着)。
  const s = stripComments(read(WD_PAGE));
  assert.match(s, /riskReasonText\(detailRow\)/, '详情抽屉的风控标记没经 riskReasonText(也就没用登记表)');
});

test('读④:站内信(notifyOperators)用登记表', () => {
  const s = stripComments(read(RISK));
  const fn = regionFrom(s, 'async function notifyOperators(', '\n}\n', 'risk.ts notifyOperators');
  assert.match(fn, /riskTypeLabel\(type\)/, '站内信里的告警名不是登记表给的');
});

test('读⑤:每日摘要用登记表', () => {
  const s = stripComments(read(RISK));
  assert.match(s, /\.map\(\(r\) => `\$\{riskTypeLabel\(r\.type\)\} \$\{r\._count\._all\}`\)/, '每日摘要里的告警名不是登记表给的');
});

test('读⑥:首页待办用登记表', () => {
  const d = stripComments(read(DASHBOARD));
  assert.match(d, /riskTypeLabel\(r\.type\)/, '首页待办里的告警名不是登记表给的');
});

// ── 风控页「去处理提现」那条深链 ────────────────────────────────────────────
//
// 2026-09-11 实机撞到:链接加上了、`?id=` 也拼对了,而**提现页一个字都不读地址栏** ——
// 运营点过去落在整屏待审里,和没有这个链接完全一样。它是本项目点过名的
// 「假配置面」形态:入口在、看起来对、什么也不做,typecheck 与单测全绿。
//
// 一条链子三段,**逐段各钉一条** —— 合并成「至少有一处」的话,删掉中间那段照样绿,
// 而那正是这次的缺陷形态(纪律 ②⁷)。
const LINK_SRC = 'src/app/admin/risk/RiskClient.tsx';
const PAGE_SRC = 'src/app/admin/withdrawals/page.tsx';
const CLIENT_SRC = 'src/app/admin/withdrawals/WithdrawalsManager.tsx';

test('深链①:风控页跳提现时必须带上单号', () => {
  const s = readFileSync(join(ROOT, LINK_SRC), 'utf8');
  assert.match(s, /\/admin\/withdrawals\?id=\$\{encodeURIComponent/,
    '「去处理提现」没带 `?id=` —— 运营会落在整屏待审里自己找');
});

test('深链②:提现页必须真的读地址栏那个单号(不读 = 链接是死的)', () => {
  const s = readFileSync(join(ROOT, PAGE_SRC), 'utf8');
  assert.match(s, /searchParams/, '提现页没有接 searchParams —— `?id=` 到这里就断了');
  // 光接到还不够:要真的喂进读侧,否则首屏还是整屏待审。
  const call = s.slice(s.indexOf('listAdminWithdrawals('), s.indexOf('return'));
  assert.match(call, /\bid\b/, '取到了 id 却没传给 listAdminWithdrawals —— 首屏仍是没筛过的');
});

test('深链③:单号要显示在筛选框里 —— 否则运营不知道自己在筛', () => {
  const s = readFileSync(join(ROOT, CLIENT_SRC), 'utf8');
  assert.match(s, /useState\(initialId\s*\?\?\s*''\)/,
    '单号框的初值不是 initialId —— 列表被筛过而框是空的,运营会以为待审就这一条');
  assert.match(s, /initialId\?:\s*string/, '组件没有声明 initialId 这个属性');
  // ⚠️ **光有 state 初值不够** —— 单号那一格是查询表单里的受控字段,
  // 不给它 `initialValue` 的话框里仍然是空的(实机撞到:state 对了、框是空的)。
  const q = s.slice(s.indexOf('name="q"'), s.indexOf('name="q"') + 200);
  assert.match(q, /initialValue=\{initialId/,
    '单号那一格没有把 initialId 回填进表单 —— 列表筛过了而框空着,运营看不出自己在筛');
});

// ── 提现建单必须带上 tenant,否则**五道闸一起失效** ──────────────────────────
//
// 2026-09-11 另一会话指出:`requestWithdrawal` 里那次事务内的 `assertWithdrawalLimits`
// 挂在 `if (args.tenant)` 下面。不传 `tenant` 的调用方会静默跳过
// **每笔限额 / 日额度 / 日笔数 / 密码重置冷静期 / 活动出款条件** —— 全部五道。
//
// 今天没有漏洞:生产只有一个建单入口,它传了。**钉的就是这件事** ——
// 「今天传了」与「明天还传」之间只隔着一次顺手删参数,而删掉之后**提现会正常成功**,
// 没有任何报错、没有任何界面变化。这类失效在本仓库有名字:静默。
const WITHDRAW_ROUTE = 'src/app/api/wallet/withdraw/route.ts';
const WITHDRAW_LIB = 'src/lib/withdrawals.ts';

test('提现建单:生产路由必须把 tenant 传进去 —— 不传就静默跳过全部限额', () => {
  const s = readFileSync(join(ROOT, WITHDRAW_ROUTE), 'utf8');
  const i = s.indexOf('requestWithdrawal({');
  assert.ok(i >= 0, '路由里找不到 `requestWithdrawal({` —— 建单入口改了形状,这条守卫已不知道自己在验什么');
  const call = s.slice(i, s.indexOf('});', i));
  assert.match(call, /^\s*tenant,/m,
    '建单没传 tenant —— 事务内那次限额复检整段不跑,**五道闸一起失效且提现会正常成功**');
});

test('提现建单:那道条件闸的形状没变(变了就要回来重读这条守卫)', () => {
  const s = readFileSync(join(ROOT, WITHDRAW_LIB), 'utf8');
  // 上面那条钉的是「调用方传了」,只有在闸确实是条件式的时候才有意义。
  // 哪天它改成无条件(或 tenant 变必填),这条会红 —— 那时上面那条就该删掉,
  // 而不是留着一条守着已经不存在的风险的断言(陈旧守卫会让人以为还有这个洞)。
  assert.match(s, /if \(args\.tenant\) \{[\s\S]{0,400}?assertWithdrawalLimits\(/,
    '事务内限额复检不再挂在 `if (args.tenant)` 下面了 —— 回去重读上一条守卫还要不要留');
});
