import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { regionFrom, braceBlock } from './sliceAt';
import { providerConsts } from './providerLandings';
import { UNSUPPORTED_SINKS } from '../src/lib/providerUnsupportedSpec';
import {
  INBOUND_REJECT_SINKS, INBOUND_REJECT_LABEL, INBOUND_REJECT_HINT, INBOUND_REJECT_ROW_LABEL,
  INBOUND_REJECT_SERVICE_KEY, INBOUND_REJECT_WINDOW_MS,
  ehAvailabilityRejectReason, ehHeaderRejectReason, cgVerifyRejectReason,
  applyInboundReject, parseInboundRejectState, inboundRejectStateKey, inboundRejectVerdict,
  inboundRejectAlertKey, inboundRejectAlertTitle, inboundRejectAlertDetail,
  type InboundRejectReason, type InboundRejectState,
} from '../src/lib/providerInboundRejectSpec';

// 入站回调被拒的统一计数出口(2026-09-15,战役「三方游戏修复」T01 · 盘点 #14)。
//
// 判定全部喂数据跑(纪律 ②ˣ);源码只用来钉「接没接线」(②⁗)。**逐家、逐分支**断言,不用 `some`(②⁷):
// 合并成「路由文件里出现过一次记录点」的话,删掉签名那条分支的记录照样绿 —— 而那正是盘点 #14 的原始形态。

const read = (rel: string) => readFileSync(rel, 'utf8');
/** 去掉块注释与整行 `//` 注释 —— 注释里写着的名字不算「接了线」(纪律 ②′ 第③条)。 */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const NOW = Date.UTC(2026, 8, 15, 12, 0, 0);

// ── 模块形态 ──────────────────────────────────────────────────────────────────

test('纯模块:无 server-only、只引纯层(否则本文件 import 即中止 → 覆盖为零而汇总只报 fail 数)', () => {
  const src = code(read('src/lib/providerInboundRejectSpec.ts'));
  assert.doesNotMatch(src, /server-only/);
  const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.ok(imports.length >= 1, '一个 import 都没扫到 —— 守卫在空转');
  for (const i of imports) assert.match(i, /^\.\/(cronSpec|providerUnsupportedSpec|providerSignalSpec)$/, `引了 ${i} —— 只许引纯层`);
});

// ── 每家一行(动态枚举 · 逐个 for)──────────────────────────────────────────────

test('**每个 *_PROVIDER 常量都在入站拒绝登记表里,且路由文件与「未实现动词」那张表是同一个**', () => {
  const consts = providerConsts().map((c) => c.value);
  for (const p of consts) {
    const sink = INBOUND_REJECT_SINKS[p];
    assert.ok(sink, `供应商 ${p} 没登记在 INBOUND_REJECT_SINKS —— 它的回调被拒时零信号(盘点 #14 的形态)`);
    assert.ok(existsSync(sink.routeFile), `${p} 登记的路由 ${sink.routeFile} 不存在`);
    assert.equal(sink.routeFile, UNSUPPORTED_SINKS[p]?.routeFile,
      `${p} 的回调路由在两张登记表里写得不一样 —— 同一个事实两份,改名时只会想起改一份`);
  }
  for (const k of Object.keys(INBOUND_REJECT_SINKS)) {
    assert.ok(consts.includes(k), `INBOUND_REJECT_SINKS 里的 ${k} 不是在册供应商 —— 死条目`);
  }
});

/** 路由里「进入业务 switch 之前」的那一段(已剥注释)。 */
function headOf(p: string): { head: string; tail: string } {
  const src = code(read(INBOUND_REJECT_SINKS[p].routeFile));
  const head = regionFrom(src, 'export async function POST', 'switch (', `${p} 路由 POST 的进门段`);
  const tail = regionFrom(src, 'switch (', null, `${p} 路由的业务段`);
  return { head, tail };
}

test('**每家路由进门之前的每一条拒绝分支都经 recordInboundReject**(逐分支,删掉任一条的记录即红)', () => {
  let branches = 0;
  for (const p of providerConsts().map((c) => c.value)) {
    const { head } = headOf(p);
    const returns = [...head.matchAll(/\breturn\b/g)].map((m) => m.index ?? 0);
    assert.ok(returns.length >= 4, `前置断言:${p} 进门段只数到 ${returns.length} 条 return —— 切段失效了,不是分支变少了`);
    returns.forEach((at, i) => {
      const seg = head.slice(i === 0 ? 0 : returns[i - 1], at);
      const what = head.slice(at, at + 70).replace(/\s+/g, ' ');
      assert.match(seg, /await recordInboundReject\(/,
        `${p} 的拒绝分支「${what}」之前没有经 recordInboundReject —— 这一种拒绝仍然只有一行日志,`
        + '对方回调因为它全部被拒的那天,唯一信号是玩家投诉');
    });
    branches += returns.length;
  }
  assert.ok(branches >= 9, `前置断言:两家合计只数到 ${branches} 条拒绝分支`);
});

test('**记录点只在进门段**:业务段(已通过鉴权)的拒绝不许记成「入站被拒」—— 那会让这一行说谎', () => {
  for (const p of providerConsts().map((c) => c.value)) {
    const { tail } = headOf(p);
    assert.doesNotMatch(tail, /recordInboundReject\(/,
      `${p}:业务段里出现了 recordInboundReject —— 余额不足 / 超限 / 参数错会被报成「对方进不来」,运营会去核时钟和白名单`);
  }
});

test('**登记的每种原因都真的可达,路由里出现的每种原因都已登记**(原因由纯函数喂数据跑出来,不手抄)', () => {
  // cryptogame 验签层实际会回的 message 从源码里取(`cgVerifyInbound` 的 `message: '…'`),再喂映射函数 ——
  // 手抄五个串的话,验签层新增一种拒绝时这条守卫对它是瞎的。
  const verify = regionFrom(code(read('src/integrations/cryptogame/signing.ts')),
    'export async function cgVerifyInbound(', '\n}', 'cryptogame 验签层');
  const cgMessages = [...verify.matchAll(/message: '([a-z_]+)'/g)].map((m) => m[1]);
  assert.ok(cgMessages.length >= 5, `前置断言:只从验签层取到 ${cgMessages.length} 种 message`);

  for (const p of providerConsts().map((c) => c.value)) {
    const { head } = headOf(p);
    const reached = new Set<InboundRejectReason>();
    for (const m of head.matchAll(/recordInboundReject\(\w+_PROVIDER, '([a-z_]+)'/g)) reached.add(m[1] as InboundRejectReason);
    if (head.includes('ehAvailabilityRejectReason(')) { reached.add(ehAvailabilityRejectReason(true)); reached.add(ehAvailabilityRejectReason(false)); }
    if (head.includes('ehHeaderRejectReason(')) {
      reached.add(ehHeaderRejectReason({ sign: '', ts: '1' }));
      reached.add(ehHeaderRejectReason({ sign: 'x', ts: '1' }));
    }
    if (head.includes('cgVerifyRejectReason(')) for (const msg of cgMessages) reached.add(cgVerifyRejectReason(msg));
    assert.deepEqual([...reached].sort(), [...INBOUND_REJECT_SINKS[p].reasons].sort(),
      `${p}:路由里实际可达的拒绝原因与登记表不一致 —— 登记了而走不到的会让人以为那一种有信号`);
  }
});

test('合并分支按原因拆开计数:缺头 vs 超窗 · 未开放 vs 未配置(回对方同一个码,处置完全不同)', () => {
  assert.equal(ehHeaderRejectReason({ sign: '', ts: '123' }), 'sign_header_missing');
  assert.equal(ehHeaderRejectReason({ sign: 'abc', ts: '' }), 'sign_header_missing');
  assert.equal(ehHeaderRejectReason({ sign: 'abc', ts: '123' }), 'timestamp_out_of_window');
  assert.equal(ehAvailabilityRejectReason(false), 'not_available');
  assert.equal(ehAvailabilityRejectReason(true), 'not_configured');
  assert.equal(cgVerifyRejectReason('timestamp_expired'), 'timestamp_out_of_window');
  assert.equal(cgVerifyRejectReason('bad_signature'), 'signature_invalid');
  assert.equal(cgVerifyRejectReason('operator_mismatch'), 'operator_mismatch');
  assert.equal(cgVerifyRejectReason('nonce_replayed'), 'nonce_replayed');
  assert.equal(cgVerifyRejectReason('nonce_missing'), 'sign_header_missing');
  // 认不出的一律归「签名不符」:不漏计,只是粗一档
  assert.equal(cgVerifyRejectReason('something_new'), 'signature_invalid');
});

test('每种原因都有人话标签与处置,且不写 markdown(服务状况页与告警通道都不解析它)', () => {
  for (const r of Object.keys(INBOUND_REJECT_LABEL) as InboundRejectReason[]) {
    assert.ok(INBOUND_REJECT_LABEL[r].length >= 4, `${r} 没有人话标签`);
    assert.ok(INBOUND_REJECT_HINT[r].length >= 15, `${r} 没写处置 —— 运营只知道「被拒了」不知道去核什么`);
    for (const s of [INBOUND_REJECT_LABEL[r], INBOUND_REJECT_HINT[r]]) assert.doesNotMatch(s, /\*\*|`/, `${r} 的文案里有 markdown 记号`);
  }
});

// ── 记录点:走现成节流,绝不抛 ────────────────────────────────────────────────

test('**告警走 opsAlert 现成的节流,没有第二套;记不下来绝不把拒绝变成 500**', () => {
  // 2026-09-15(D-258 ⑥):读 → 加一 → 写 → 告警收进中性出口 providerSignal(三类共用)。两半各钉。
  const src = code(read('src/lib/providerInboundReject.ts'));
  assert.match(src, /import \{ recordProviderSignal[^}]*\} from '\.\/providerSignal'/, '没走中性信号出口 providerSignal');
  assert.match(src, /await recordProviderSignal\(\{[\s\S]*?key: inboundRejectAlertKey\(/, '告警的节流锚不是 inboundRejectAlertKey');
  assert.doesNotMatch(src, /fireAlert|prisma\./, '本类又自己写库 / 发告警 —— 那是第二套出口');
  const sink = code(read('src/lib/providerSignal.ts'));
  assert.match(sink, /import \{ fireAlert \} from '\.\/opsAlert'/, '没走全站唯一的告警出口');
  for (const f of [src, sink]) {
    for (const own of [/lastSentAt/, /REPEAT_MS/, /throttl/i]) {
      assert.doesNotMatch(f, own, `自己写了第二套节流(${own})—— opsAlert 已经有了`);
    }
  }
  const fn = regionFrom(sink, 'export async function recordProviderSignal(', 'export async function readProviderSignalStates(', '中性出口记录点');
  // N4(2026-09-15,T01 关卡验收证伪实撞):这里原来是 `assert.match(fn, /try \{…\} catch \(e\) \{…
  // console\.error\(/)` —— 只检查这几个字符串**出现过**,不检查**出现的位置**。在 `try` 之前
  // 插一句会抛的代码,这串文字原样还在,正则照样命中,而记录点其实已经不在 try 的保护范围里了。
  // 改成结构性检查:try 必须是函数体的第一条语句(它前面不许有任何可执行代码),
  // 写库调用必须落在 try 块**内部**(按花括号配对切出边界),catch 块里必须有 console.error。
  // `\btry\b` 而不是裸 `indexOf('try')`:后者会撞上任何含 "try" 子串的标识符/字符串
  // (2026-09-15 证伪当场撞到:注入用的字符串字面量里写了 "before_try",裸查找先命中了那里)。
  const tryMatch = fn.match(/\btry\s*\{/);
  assert.ok(tryMatch, '中性出口记录点:找不到 try —— 记录点没有兜住自己的异常');
  const tryIdx = tryMatch!.index!;
  const tryBraceIdx = fn.indexOf('{', tryIdx);
  assert.ok(tryBraceIdx >= 0 && tryBraceIdx - tryIdx < 10, '中性出口记录点:try 后面没有紧跟 {');
  // try 前面(函数体自己的 { 到 try 之间)必须空 —— 插在这里的任何代码都绕过了这道 try。
  const bodyOpenIdx = fn.lastIndexOf('{', tryIdx);
  const before = fn.slice(bodyOpenIdx + 1, tryIdx).trim();
  assert.equal(before, '', `中性出口记录点:try 前面还有代码(「${before.slice(0, 60)}」)—— 这段代码抛出的异常不会被这个 try 兜住`);
  const { body: tryBody, closeIdx: tryEnd } = braceBlock(fn, tryBraceIdx);
  assert.match(tryBody, /prisma\.systemState\.(findUnique|upsert)\(/, '中性出口记录点:写库调用不在 try 块内部');
  const afterTry = fn.slice(tryEnd + 1);
  const catchHead = afterTry.match(/^\s*catch\s*\([^)]*\)\s*\{/);
  assert.ok(catchHead, '中性出口记录点:try 后面没有紧跟 catch');
  const catchBraceIdx = afterTry.indexOf('{', catchHead!.index!);
  const { body: catchBody } = braceBlock(afterTry, catchBraceIdx);
  assert.match(catchBody, /console\.error\(/, '中性出口记录点:catch 块里没有 console.error —— 异常被吞得悄无声息');
});

test('告警锚按「供应商 + 原因」定:全站一个 key 会互相吃掉,每次一个新 key 等于没节流', () => {
  assert.equal(inboundRejectAlertKey('elitehubz', 'signature_invalid'), 'provider.inbound_reject.elitehubz.signature_invalid');
  assert.notEqual(inboundRejectAlertKey('elitehubz', 'signature_invalid'), inboundRejectAlertKey('elitehubz', 'ip_forbidden'));
  assert.notEqual(inboundRejectAlertKey('elitehubz', 'ip_forbidden'), inboundRejectAlertKey('cryptogame', 'ip_forbidden'));
  // 与「未实现动词」的锚不许撞(两件事,节流不许互相吃)
  assert.doesNotMatch(inboundRejectAlertKey('elitehubz', 'signature_invalid'), /provider\.unsupported\./);
});

test('告警正文:说清原因、没动钱、去核什么;**只含平台级事实**(被拒时认不出玩家,不许带租户数据)', () => {
  const s = applyInboundReject(null, 'timestamp_out_of_window', new Date(NOW));
  const d = inboundRejectAlertDetail('elitehubz', 'timestamp_out_of_window', s, { action: 'deduct', ip: '198.51.100.7' });
  assert.match(d, /时间戳超出允许窗口/);
  assert.match(d, /一分钱没动/);
  assert.match(d, /时钟/);
  assert.match(d, /服务状况/);
  assert.doesNotMatch(d, /\*\*|`/, '告警正文里有 markdown 记号');
  assert.match(inboundRejectAlertTitle('cryptogame', 'ip_forbidden'), /cryptogame.*白名单/);
  // 正文函数的输入里根本没有租户:签名只收供应商 / 原因 / 计数 / 动作与来源地址
  const sig = regionFrom(code(read('src/lib/providerInboundRejectSpec.ts')),
    'export function inboundRejectAlertDetail(', '): string', '告警正文签名');
  assert.doesNotMatch(sig, /tenant|userId/i, '告警正文的输入里出现了租户 / 玩家 —— 被拒时还没有鉴权,那份数据不可信也不该外发');
});

// ── 计数状态(与「未实现动词」共用同一份累加实现)────────────────────────────────

test('计数只增不减、按原因分开;读不出来 = 从来没被拒过', () => {
  const t1 = applyInboundReject(null, 'signature_invalid', new Date(NOW - 60_000));
  const t2 = applyInboundReject(t1, 'signature_invalid', new Date(NOW));
  const t3 = applyInboundReject(t2, 'ip_forbidden', new Date(NOW));
  assert.equal(t3.total, 3);
  assert.deepEqual(t3.byVerb, { signature_invalid: 2, ip_forbidden: 1 });
  assert.equal(t3.lastVerb, 'ip_forbidden');
  assert.equal(parseInboundRejectState(null), null);
  assert.equal(parseInboundRejectState('{ 不是 json'), null);
  assert.equal(parseInboundRejectState(JSON.stringify(t3))?.total, 3);
  assert.equal(inboundRejectStateKey('cryptogame'), 'cryptogame:inbound-reject');
  // 与「未实现动词」的键不许撞:两份计数混进同一行就是一行会说谎的信号
  assert.notEqual(inboundRejectStateKey('elitehubz'), 'elitehubz:unsupported');
});

// ── 服务状况页那一行 ──────────────────────────────────────────────────────────

const none: Record<string, InboundRejectState | null> = { cryptogame: null, elitehubz: null };

test('**从没被拒过时不黄**(常态)', () => {
  const v = inboundRejectVerdict({ byProvider: none, now: NOW });
  assert.equal(v.status, 'up');
  assert.equal(v.label, INBOUND_REJECT_ROW_LABEL.none);
  assert.match(v.detail, new RegExp(`^${INBOUND_REJECT_ROW_LABEL.none}:`), '说明列没以标签词开头');
});

test('**被拒一次就变黄**,说清是哪一家、哪种原因(人话),没被拒的那家不列出来', () => {
  const v = inboundRejectVerdict({
    byProvider: { ...none, elitehubz: applyInboundReject(null, 'timestamp_out_of_window', new Date(NOW - 60_000)) },
    now: NOW,
  });
  assert.equal(v.status, 'warn', '被拒了却没标黄 —— 盘点 #14 的缺陷原样复发');
  assert.equal(v.label, INBOUND_REJECT_ROW_LABEL.hit);
  assert.match(v.detail, new RegExp(`^${INBOUND_REJECT_ROW_LABEL.hit}:`));
  assert.match(v.detail, /elitehubz/);
  assert.match(v.detail, /时间戳超出允许窗口 ×1/);
  assert.doesNotMatch(v.detail, /cryptogame/);
  assert.doesNotMatch(v.detail, /\*\*|`/);
});

test('**窗口滑过去自己变回绿**,说明列分得开「从没被拒过」与「有过、已经过去」;窗口边界含 24h', () => {
  const stale: InboundRejectState = { total: 7, byVerb: { ip_forbidden: 7 }, lastAt: new Date(NOW - 30 * 3_600_000).toISOString(), lastVerb: 'ip_forbidden' };
  const v = inboundRejectVerdict({ byProvider: { ...none, cryptogame: stale }, now: NOW });
  assert.equal(v.status, 'up');
  assert.match(v.detail, /上一次是/);
  assert.match(v.detail, /历史累计 7 次/);
  const edge = { ...stale, lastAt: new Date(NOW - INBOUND_REJECT_WINDOW_MS + 1000).toISOString() };
  assert.equal(inboundRejectVerdict({ byProvider: { ...none, cryptogame: edge }, now: NOW }).status, 'warn');
});

test('**只在平台视图出现**,自带标签、不给启动命令、不用 down(它不是一个会停的进程)', () => {
  const src = code(read('src/lib/serviceHealth.ts'));
  const platform = regionFrom(src, 'export async function platformServiceHealth', 'async function runtimeNoticesAll', '平台视图');
  assert.match(platform, /providerInboundRejectService\(\)/, '平台视图没取「回调被拒」那一行');
  assert.match(platform, /ehChannel, inboundRejectRow, \.\.\.providerRows/, '取了但没放进返回的 platform 数组 —— 页面上还是没有这一行');
  const tenant = regionFrom(src, 'export async function tenantServiceHealth', 'export interface CronRow', '租户视图');
  assert.doesNotMatch(tenant, /providerInboundRejectService\(/,
    '租户视图也取了这一行 —— 被拒时认不出玩家、说不出影响了哪个租户,租户运营看到它也无从处置');
  const fn = regionFrom(src, 'export async function providerInboundRejectService', 'export async function providerProbeServices', '服务行');
  assert.match(fn, /statusLabel: v\.label/, '没带自己的标签 —— warn 会显示成「延迟」');
  assert.match(fn, /key: INBOUND_REJECT_SERVICE_KEY/);
  assert.match(fn, /command: ''/, '给了启动命令 —— 运营会去起一个不存在的进程');
  assert.doesNotMatch(fn, /'down'|'na'/);
  assert.equal(INBOUND_REJECT_SERVICE_KEY, 'providerInboundReject');
});
