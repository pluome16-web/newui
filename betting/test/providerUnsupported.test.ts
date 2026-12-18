import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  UNSUPPORTED_SINKS, UNSUPPORTED_LABEL, UNSUPPORTED_SERVICE_KEY, UNSUPPORTED_WINDOW_MS,
  EMPTY_UNSUPPORTED, unsupportedStateKey, parseUnsupportedState, applyUnsupported, verbLabel,
  unsupportedVerdict, unsupportedAlertKey, unsupportedAlertTitle, unsupportedAlertDetail,
  unsupportedKeyLabel, vendorTag,
  type UnsupportedState,
} from '../src/lib/providerUnsupportedSpec';

// 拒收动词统一记录点(供应商接入面 task-09,2026-09-04,盘点 #5)。
//
// 判定全部**喂数据跑**(纪律 ②ˣ);源码只用来钉「接没接线」(②⁗)。
// 逐家 `for` 断言,**不用 `some`**(②⁷):合并成「至少有一家接了」的话,删掉其中一家照样绿 ——
// 而那正是这次要防的形态(盘点时几家里有一家写了日志、其余什么都没有)。

const read = (rel: string) => readFileSync(rel, 'utf8');
/** 去掉块注释与整行 `//` 注释 —— 注释里写着的名字不算「接了线」(纪律 ②′ 第③条)。 */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

/** `providerGames.ts` 里每个 `*_PROVIDER` 常量 —— 与 `test/providerProbe.test.ts` 同一形状(动态枚举)。 */
function providerConsts(): string[] {
  const src = read('src/lib/providerGames.ts');
  const consts = [...src.matchAll(/export const \w*_PROVIDER = '([^']+)'/g)].map((m) => m[1]);
  assert.ok(consts.length >= 2, `前置断言:只扫到 ${consts.length} 个供应商常量,扫描面塌了 —— 不是「几家都接好了」`);
  return consts;
}

const NOW = Date.UTC(2026, 8, 4, 12, 0, 0);
const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();

// ── 模块形态 ──────────────────────────────────────────────────────────────────

test('纯模块:无 server-only、只引纯层(否则本文件在 tsx --test 下 import 即中止 → 覆盖为零而汇总只报 fail 数)', () => {
  const src = code(read('src/lib/providerUnsupportedSpec.ts'));
  assert.doesNotMatch(src, /server-only/);
  const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  // 2026-09-15(T01 · D-258 ⑥):计数与窗口判定收进中性纯层 providerSignalSpec,三类共用 —— 它同样无 server-only。
  for (const i of imports) assert.match(i, /^\.\/(cronSpec|providerSignalSpec)$/, `引了 ${i} —— 只许引纯层`);
  for (const pure of ['src/lib/providerSignalSpec.ts']) assert.doesNotMatch(code(read(pure)), /server-only/, `${pure} 不是纯层了`);
});

// ── 每家一行(动态枚举 · 逐个 for · 不用 some)───────────────────────────────────

test('**providerGames 里每个 *_PROVIDER 常量都在拒收登记表里**(加下一家常量不登记 → 这条红)', () => {
  for (const p of providerConsts()) {
    assert.ok(Object.prototype.hasOwnProperty.call(UNSUPPORTED_SINKS, p),
      `供应商 ${p} 没有登记在 UNSUPPORTED_SINKS(src/lib/providerUnsupportedSpec.ts)—— 它的钱包回调收到未实现动词时零信号,正是盘点 #5 抓到的那个形态`);
  }
});

test('**拒收登记表里每个键都对应一个 *_PROVIDER 常量**(字面量键不许拼错、常量删了表要跟)', () => {
  const consts = new Set(providerConsts());
  for (const k of Object.keys(UNSUPPORTED_SINKS)) {
    assert.ok(consts.has(k), `UNSUPPORTED_SINKS 里的键「${k}」在 providerGames.ts 里没有对应常量`);
  }
});

test('**每家登记的路由文件真实存在、且写清了这一家的拒收形态**(改名后登记不许静默失效)', () => {
  for (const p of providerConsts()) {
    const e = UNSUPPORTED_SINKS[p];
    assert.ok(e, `${p} 未登记`);
    assert.ok(existsSync(e.routeFile), `${p} 登记的路由 ${e.routeFile} 不存在 —— 守卫会照着一个不存在的文件「通过」`);
    assert.ok(e.shape.length >= 15, `${p} 没写清拒收形态(${e.shape})—— 写不出来就是没数过它的拒收面`);
  }
});

// ── 接线:每家各一条,逐处钉 ────────────────────────────────────────────────────

test('**每家 wallet 路由的未知动词分支逐处经 recordUnsupported**(拆掉任一家 → 这条红)', () => {
  for (const p of providerConsts()) {
    const src = code(read(UNSUPPORTED_SINKS[p].routeFile));
    const branch = regionFrom(src, 'default:', '} catch (e)', `${p} 的未知动词分支`);
    assert.match(branch, /await recordUnsupported\(/,
      `${p} 的 default 分支没有经过 recordUnsupported —— 对方打来未实现动词时,这一家仍然零信号`);
  }
});

test('**这些分支里零裸 console.log**(唯一信号是一行日志,正是盘点 #5 的原始形态)', () => {
  for (const p of providerConsts()) {
    const src = code(read(UNSUPPORTED_SINKS[p].routeFile));
    const branch = regionFrom(src, 'default:', '} catch (e)', `${p} 的未知动词分支`);
    assert.doesNotMatch(branch, /console\.log\(/,
      `${p} 的 default 分支里还有裸 console.log —— Fly 上日志不留,等于没有信号`);
  }
});

test('**EliteHubz 的 Type 闸(906)也进同一个计数**:Reserve/Gift/Resettle 编码在 Type 里,只数 action 会漏掉一半', () => {
  const src = code(read(UNSUPPORTED_SINKS.elitehubz.routeFile));
  const tail = regionFrom(src, '} catch (e)', null, 'EliteHubz 的 catch 段');
  assert.match(tail, /if \(e\.code === EhCode\.UNSUPPORTED\) await recordUnsupported\(/,
    '领域层三道 Type 闸(deduct≠1 / win≠2 / complete∉{5,6})抛的 906 没有进计数 —— 而 Adjust / Reserve / PromoWin 正是盘点点名的那几样');
  assert.doesNotMatch(tail, /if \(e instanceof EhWalletError\) await recordUnsupported\(/,
    '把所有业务拒绝都记成「未实现动词」了 —— 余额不足 / 超限 / 参数错会把这一行变成假信号');
});

test('**五个真金动词全部接上了,一个都没被塞回拒收名单**(2026-09-06 T10:最后一个 refreshtoken 也已实现)', () => {
  const eh = code(read(UNSUPPORTED_SINKS.elitehubz.routeFile));
  // ⚠️ **勘误(2026-09-06,T10)**:本条原来断言名单**恰好等于** `new Set(['refreshtoken'])`,
  // 理由是「实现 refreshtoken 是 T10,不在本单」。T10 做完之后那句话过期了 ——
  // 五个动词全部实现,名单**空了**。把一句会过期的现状钉进守卫,等于给它上了锁。
  // 现在钉的是**不会过期的那一半**:名单里不许再出现任何一个已实现的动词。
  assert.match(eh, /const REJECTED_ACTIONS = new Set<string>\(/,
    '找不到 EliteHubz 的拒收名单声明 —— 守卫已失去目标');
  // **逐个一条,不合并**:合并成「都不在」的话,漏掉其中一个照样绿(纪律 ②⁷)。
  //  · refund / reopenround(T06):关回去 = 对方取消一局时玩家被扣的钱又退不回来(盘点 #1);
  //  · wallet / promowin(T07):关回去 = 对方已经发出的钱我方整条拒收,两边账目从此永久对不上;
  //  · refreshtoken(T10):关回去 = 玩家在游戏里挂久了会被踢出去,而我方这边看起来一切正常。
  for (const done of ['refund', 'reopenround', 'wallet', 'promowin', 'refreshtoken']) {
    assert.ok(!new RegExp(`REJECTED_ACTIONS = new Set<string>\\([^)]*'${done}'`).test(eh),
      `\`${done}\` 又被塞回拒收名单 —— 那条真金路径会整条被拒收`);
  }
  // 摘掉名单**不等于**接上了:名单里没有、switch 里也没有的话会落进 default 回 906,
  // 而「回 906」与「拒收名单」在页面上完全同形。所以每个动词各钉一条真的接线断言。
  assert.match(eh, /case 'wallet': \{ const r = await ehWallet\(body\)/, '路由没把 wallet 接到领域层');
  assert.match(eh, /case 'promowin': \{ const r = await ehPromoWin\(body\)/, '路由没把 promowin 接到领域层');
  assert.match(eh, /case 'refreshtoken': \{ const r = await ehRefreshToken\(body\)/, '路由没把 refreshtoken 接到领域层');
  const wallet = code(read('src/integrations/elitehubz/wallet.ts'));
  for (const gate of [
    /if \(type !== 1\) throw new EhWalletError\(EhCode\.UNSUPPORTED/,
    /if \(type !== 2\) throw new EhWalletError\(EhCode\.UNSUPPORTED/,
    /if \(type !== 5 && type !== 6\) throw new EhWalletError\(EhCode\.UNSUPPORTED/,
    // 无锚入账两条(T07):动词接上了,但**只收对方文档写明的那几个 Type** ——
    // 不认的 Type 静默当普通加钱收下,等于把语义错记进账本,比拒绝贵一个量级。
    /type !== EH_WALLET_DEBIT && type !== EH_WALLET_CREDIT[\s\S]{0,120}EhCode\.UNSUPPORTED/,
    /type !== EH_PROMOWIN_TYPE[\s\S]{0,120}EhCode\.UNSUPPORTED/,
  ]) {
    assert.match(wallet, gate, `领域层的 Type 闸被拆了 —— 记录点不许顺手放行任何被拒的动词`);
  }
});

test('**记录点不许挪到幂等短路之前**:它只在「已经决定要拒」之后被调用(资金红线,money-and-ledger)', () => {
  for (const p of providerConsts()) {
    const src = code(read(UNSUPPORTED_SINKS[p].routeFile));
    const head = regionFrom(src, 'export async function POST', 'switch (', `${p} 路由的 POST 前半段`);
    assert.doesNotMatch(head, /recordUnsupported\(/,
      `${p}:recordUnsupported 出现在进入 switch 之前 —— 记录点变成了前置检查,已受理的下注重投会被拒,两边状态永久分叉`);
  }
});

// ── 告警:走现成节流,没有第二套计数 ────────────────────────────────────────────

test('**告警走 opsAlert 现成的节流,没有第二套**(对方批量刷同一个动词时不许把告警通道刷爆)', () => {
  // 2026-09-15(T01 · D-258 ⑥):读 → 加一 → 写 → 告警收进中性出口 providerSignal,三类共用。
  // 两半各钉:本类必须经那个出口、且节流锚仍是 unsupportedAlertKey;出口本身必须走 opsAlert、不许自带节流。
  const src = code(read('src/lib/providerUnsupported.ts'));
  assert.match(src, /import \{ recordProviderSignal[^}]*\} from '\.\/providerSignal'/, '没走中性信号出口 providerSignal');
  assert.match(src, /await recordProviderSignal\(\{[\s\S]*?key: unsupportedAlertKey\(/, '告警的节流锚不是 unsupportedAlertKey');
  assert.doesNotMatch(src, /fireAlert|prisma\./, '本类又自己写库 / 发告警 —— 那是第二套出口');
  const sink = code(read('src/lib/providerSignal.ts'));
  assert.match(sink, /import \{ fireAlert \} from '\.\/opsAlert'/, '没走全站唯一的告警出口');
  assert.match(sink, /await fireAlert\(args\.alert\(/, '中性出口没把调用方给的告警交给 opsAlert');
  for (const f of [src, sink]) {
    for (const own of [/lastSentAt/, /REPEAT_MS/, /throttl/i, /Date\.now\(\) - .*(sent|alert)/i]) {
      assert.doesNotMatch(f, own, `自己写了第二套节流(${own})—— opsAlert 已经有了,两套必然漂成一套没人开的`);
    }
  }
});

test('告警锚按「供应商 + 动词」定:全站一个 key 会互相吃掉,每次一个新 key 等于没节流', () => {
  assert.equal(unsupportedAlertKey('elitehubz', 'deduct#10'), 'provider.unsupported.elitehubz.deduct#10');
  assert.notEqual(unsupportedAlertKey('elitehubz', 'deduct#10'), unsupportedAlertKey('elitehubz', 'win#3'));
  assert.notEqual(unsupportedAlertKey('elitehubz', 'refund'), unsupportedAlertKey('cryptogame', 'refund'));
  // 同一件事必须恒定同一个 key(否则每次都算「新告警」,节流形同虚设)
  assert.equal(unsupportedAlertKey('cryptogame', 'adjust'), unsupportedAlertKey('cryptogame', 'adjust'));
});

test('告警正文说清「拒了、没动钱、下一步做什么」——运营不必读代码就知道怎么处置', () => {
  const s = applyUnsupported(null, 'deduct#10', new Date(NOW));
  const d = unsupportedAlertDetail('elitehubz', 'deduct#10', s);
  assert.match(d, /拒绝/);
  assert.match(d, /一分钱没动/);
  assert.match(d, /服务状况/);
  assert.doesNotMatch(d, /\*\*/, '告警正文里有 markdown 星号 —— 出站到 IM 群会显示成字面星号');
  assert.match(unsupportedAlertTitle('elitehubz', 'deduct#10'), /elitehubz.*deduct#10/);
});

// ── 计数状态(纯函数,喂数据跑)────────────────────────────────────────────────

test('动词身份带上 Type:Reserve(10) / Gift(7) 不许被并成同一条 deduct', () => {
  assert.equal(verbLabel('Deduct', 10), 'deduct#10');
  assert.equal(verbLabel('Deduct', 7), 'deduct#7');
  assert.notEqual(verbLabel('deduct', 10), verbLabel('deduct', 7));
  // action-only 的两家(没有 Type 概念)不许被拼出一个假的 `#NaN`
  assert.equal(verbLabel('promoWin'), 'promowin');
  assert.equal(verbLabel('promoWin', null), 'promowin');
  assert.equal(verbLabel('promoWin', Number('x')), 'promowin');
});

test('累计只增不减:窗口滑过去会不再标黄,但「一共来过几次」不许丢', () => {
  const t1 = applyUnsupported(null, 'refund', new Date(NOW - 3_600_000));
  assert.equal(t1.total, 1);
  assert.deepEqual(t1.byVerb, { refund: 1 });
  const t2 = applyUnsupported(t1, 'refund', new Date(NOW));
  const t3 = applyUnsupported(t2, 'deduct#10', new Date(NOW));
  assert.equal(t3.total, 3);
  assert.deepEqual(t3.byVerb, { refund: 2, 'deduct#10': 1 });
  assert.equal(t3.lastVerb, 'deduct#10');
});

test('读不出来 = 从来没收到过,不是「坏了」(坏了会被误报成黄灯)', () => {
  assert.equal(parseUnsupportedState(null), null);
  assert.equal(parseUnsupportedState('{ 不是 json'), null);
  assert.equal(parseUnsupportedState('{"total":"3"}'), null);
  const ok = parseUnsupportedState(JSON.stringify(applyUnsupported(null, 'refund', new Date(NOW))));
  assert.equal(ok?.total, 1);
  assert.equal(ok?.lastVerb, 'refund');
  assert.equal(unsupportedStateKey('elitehubz'), 'elitehubz:unsupported');
  assert.deepEqual(EMPTY_UNSUPPORTED.byVerb, {});
});

// ── 服务状况页那一行:两个方向各一条 ──────────────────────────────────────────

const none: Record<string, UnsupportedState | null> = { cryptogame: null, elitehubz: null };

test('**计数为 0 时不黄**(计数 0 是常态;按「有过记录」标黄的话这一行永远黄着,整页就没人看了)', () => {
  const v = unsupportedVerdict({ byProvider: none, now: NOW });
  assert.equal(v.status, 'up', '常态被标成了 warn');
  assert.equal(v.label, UNSUPPORTED_LABEL.none);
  assert.match(v.detail, /^未收到:/, '说明列没有以标签那个词开头 —— 颜色、标签、原因连不成一句话');
});

test('**收到一次就变黄**,并说清是哪一家的哪个动词(不说清等于只告诉运营「出事了」)', () => {
  const v = unsupportedVerdict({
    byProvider: { ...none, elitehubz: applyUnsupported(null, 'deduct#10', new Date(NOW - 60_000)) },
    now: NOW,
  });
  assert.equal(v.status, 'warn', '收到未实现动词却没标黄 —— 盘点 #5 的缺陷原样复发');
  assert.equal(v.label, UNSUPPORTED_LABEL.hit);
  assert.match(v.detail, /^收到未实现动词:/);
  assert.match(v.detail, /elitehubz/);
  // 2026-10-07:页面上的键换成人话名(原始代号仍在最前,运营拿去和对方核对用),所以这里带上名字
  assert.match(v.detail, /deduct#10\(Reserve 预留金\) ×1/);
  // 「没收到的那一家不许被列出来」——原来钉在下面「多家同时收到」那条上,
  // 但在册从三家减到两家后,那条里已经没有旁观者了(两家都收到)。判据没变,换了个载体。
  assert.doesNotMatch(v.detail, /cryptogame/, '没收到的那一家也被列出来了 —— 会让运营去查一个没出事的供应商');
});

test('**窗口滑过去自己变回绿**,但说明列要分得开「一直很规矩」与「昨天出过事、已经过去了」', () => {
  const stale: UnsupportedState = {
    total: 12, byVerb: { refund: 12 }, lastAt: hoursAgo(30), lastVerb: 'refund',
  };
  const v = unsupportedVerdict({ byProvider: { ...none, cryptogame: stale }, now: NOW });
  assert.equal(v.status, 'up', '30 小时前的旧记录还在标黄 —— 这一行会永远黄着');
  assert.match(v.detail, /^未收到:/);
  assert.match(v.detail, /上一次是/, '把「昨天出过事」说成了「一直很规矩」—— 运营会漏掉一次真事件');
  assert.match(v.detail, /历史累计 12 次/);
  // 边界:恰好落在窗口内的那一刻要黄(窗口是 24h,别写成 <)
  const edge = { ...stale, lastAt: new Date(NOW - UNSUPPORTED_WINDOW_MS + 1000).toISOString() };
  assert.equal(unsupportedVerdict({ byProvider: { ...none, cryptogame: edge }, now: NOW }).status, 'warn');
});

test('多家同时收到时,每一家都要出现在说明列里(只报一家 = 另一家静默)', () => {
  const v = unsupportedVerdict({
    byProvider: {
      cryptogame: applyUnsupported(null, 'promowin', new Date(NOW - 120_000)),
      elitehubz: applyUnsupported(null, 'reserve', new Date(NOW - 60_000)),
    },
    now: NOW,
  });
  assert.equal(v.status, 'warn');
  assert.match(v.detail, /cryptogame/);
  assert.match(v.detail, /elitehubz/);
});

test('说明列是纯文本进 antd Text:不许有 markdown 星号(常量里的 ** 会原样显示)', () => {
  for (const v of [
    unsupportedVerdict({ byProvider: none, now: NOW }),
    unsupportedVerdict({ byProvider: { ...none, elitehubz: applyUnsupported(null, 'refund', new Date(NOW)) }, now: NOW }),
  ]) {
    assert.doesNotMatch(v.detail, /\*\*/, `说明列里有 markdown 星号:${v.detail.slice(0, 60)}`);
  }
});

// ── 接进服务状况页(平台 + 租户两边都要,②⁗ 钉调用点)──────────────────────────

test('**平台与租户视图都取了这一行**(只接一边的话,另一边的运营永远看不到)', () => {
  const src = code(read('src/lib/serviceHealth.ts'));
  const platform = regionFrom(src, 'export async function platformServiceHealth', 'async function runtimeNoticesAll', '平台视图');
  assert.match(platform, /providerUnsupportedService\('platform'\)/, '平台视图没取未实现动词行');
  // 2026-09-15(T01 · D-258 ⑥):其后多了「契约偏离」一行(deviationRow),所以收尾放宽到逗号或右括号。
  assert.match(platform, /\.\.\.providerRows, unsupportedRow[,\]]/, '取了但没放进返回的 platform 数组 —— 页面上还是没有这一行');
  const tenant = regionFrom(src, 'export async function tenantServiceHealth', 'export interface CronRow', '租户视图');
  assert.match(tenant, /services\.push\(await providerUnsupportedService\('tenant'\)\)/, '租户视图没取未实现动词行');
});

test('这一行自带标签(不套常驻进程那四个词)、不给启动命令(它不是一个可启动的进程)', () => {
  const src = code(read('src/lib/serviceHealth.ts'));
  const fn = regionFrom(src, 'export async function providerUnsupportedService', 'export async function providerProbeServices', 'providerUnsupportedService');
  assert.match(fn, /statusLabel: v\.label/, '没带自己的标签 —— warn 会显示成「延迟」,与说明列自相矛盾');
  assert.match(fn, /key: UNSUPPORTED_SERVICE_KEY/);
  assert.match(fn, /command: ''/, '给了启动命令 —— 运营会去起一个不存在的进程');
  assert.match(fn, /supervisor: supervisorOf\(process\.env\.SUPERVISOR\)/, '守护状态写死 null 会渲染成「未守护」(2026-09-04 实机撞过)');
  assert.doesNotMatch(fn, /'down'|'na'/, "这一行只有两态:绿(没收到)与黄(收到了)。用 down/na 会套上「停止 / 未启用」的语义");
  assert.equal(UNSUPPORTED_SERVICE_KEY, 'providerUnsupported');
});

// ── 是哪家游戏商发来的(2026-10-07,PO 定「用预留金方式的游戏商先下架」)───────────────
// 下架按游戏商下,而「哪家在用预留金」文档不写、游戏列表也没有 —— 这个计数是唯一的来源。

test('**带上游戏商**:同一个 Reserve,两家各记一条;认不出的厂商码不带(退回原来的 action#Type)', () => {
  assert.equal(verbLabel('deduct', 10, 'EVOG'), 'deduct#10@EVOG');
  assert.notEqual(verbLabel('deduct', 10, 'EVOG'), verbLabel('deduct', 10, 'PRGM'), '两家游戏商被并成一条 —— 下架时分不出是哪家');
  assert.equal(verbLabel('nosuchverb', null, 'DG'), 'nosuchverb@DG');
  // 请求体里来的东西:不是字符串 / 空 / 有空格或符号 / 太长 → 当没给,键集不许被一串怪值撑大
  for (const bad of [undefined, null, 42, '', '   ', 'EV OG', '<b>x</b>', 'a'.repeat(25), { x: 1 }]) {
    assert.equal(verbLabel('deduct', 10, bad), 'deduct#10', `厂商码 ${JSON.stringify(bad)} 被收进了计数键`);
  }
  assert.equal(vendorTag('  PRGM '), 'PRGM');
});

test('**告警按游戏商分开节流**:一家刷屏不许把另一家的第一次告警吃掉', () => {
  assert.notEqual(unsupportedAlertKey('elitehubz', verbLabel('deduct', 10, 'EVOG')), unsupportedAlertKey('elitehubz', verbLabel('deduct', 10, 'PRGM')));
});

test('**服务状况页说得出是哪家**,预留金那几个 Type 有人话名', () => {
  assert.equal(unsupportedKeyLabel('deduct#10@EVOG'), 'deduct#10(Reserve 预留金)· 游戏商 EVOG');
  assert.equal(unsupportedKeyLabel('deduct#12'), 'deduct#12(ReserveBet 预留金下注)');
  assert.equal(unsupportedKeyLabel('refund#11@DG'), 'refund#11(Release reserve 释放预留金)· 游戏商 DG');
  assert.equal(unsupportedKeyLabel('nosuchverb'), 'nosuchverb', '没有人话名的键被改写了');
  assert.equal(unsupportedKeyLabel('batch/deduct'), 'batch/deduct');
  const v = unsupportedVerdict({
    byProvider: { ...none, elitehubz: applyUnsupported(null, 'deduct#10@EVOG', new Date(NOW - 60_000)) },
    now: NOW,
  });
  assert.equal(v.status, 'warn');
  assert.match(v.detail, /deduct#10\(Reserve 预留金\)· 游戏商 EVOG ×1/, '服务状况页那一行没说出是哪家游戏商');
});

test('**告警正文写出游戏商与游戏;预留金一族直接给下架指引**(不再让人「与对方确认」—— PO 已定)', () => {
  const s = applyUnsupported(null, 'deduct#10@EVOG', new Date(NOW));
  const d = unsupportedAlertDetail('elitehubz', 'deduct#10@EVOG', s, 'EVOG_baccarat1');
  assert.match(d, /这一次来自游戏商 EVOG、游戏 EVOG_baccarat1。/);
  assert.match(d, /先下架/);
  assert.match(d, /游戏管理 → 游戏上架/);
  assert.match(d, /筛出 EVOG 的游戏/);
  assert.doesNotMatch(d, /与对方确认/, '预留金已有定论,告警还在让人去与对方确认');
  assert.doesNotMatch(d, /\*\*/);
  // 不是预留金一族:处置仍是「与对方确认」,不许被一刀切成下架
  const g = unsupportedAlertDetail('elitehubz', 'deduct#7@PRGM', applyUnsupported(null, 'deduct#7@PRGM', new Date(NOW)), 'PRGM_x');
  assert.match(g, /与对方确认/, 'Gift(类型 7)的告警不再让人与对方确认 —— 它被错当成了预留金一族,会被写成「先下架」');
  assert.doesNotMatch(g, /先下架/, 'Gift 也被写成了「先下架」—— PO 只对预留金下过这个决定');
  // 游戏码来自请求体:怪值不写进正文
  assert.doesNotMatch(unsupportedAlertDetail('elitehubz', 'deduct#10@EVOG', s, '<img src=x>'), /<img/);
  // 没有游戏商、也没有游戏:不写半句「这一次来自」
  assert.doesNotMatch(unsupportedAlertDetail('elitehubz', 'deduct#10', applyUnsupported(null, 'deduct#10', new Date(NOW))), /这一次来自/);
});

test('**接线:EliteHubz 两处记录点都把游戏商传进去**(只接一处的话,另一种被拒的形态说不出是哪家)', () => {
  const src = code(read(UNSUPPORTED_SINKS.elitehubz.routeFile));
  const branch = regionFrom(src, 'default:', '} catch (e)', 'EliteHubz 的未知动词分支');
  assert.match(branch, /await recordUnsupported\(ELITEHUBZ_PROVIDER, action, undefined, ehWho\(body\)\)/, '未知动词分支没把游戏商传进计数');
  const tail = regionFrom(src, '} catch (e)', null, 'EliteHubz 的 catch 段');
  assert.match(tail, /await recordUnsupported\(ELITEHUBZ_PROVIDER, action, ehType\(body\), ehWho\(body\)\)/, '906 Type 闸(预留金就走这里)没把游戏商传进计数');
  const who = regionFrom(src, 'function ehWho(', '\n}', 'ehWho');
  assert.match(who, /vendor: body\?\.ProviderCode/, '游戏商没取对方的 ProviderCode');
  assert.doesNotMatch(who, /GameCode\.split|ehVendorOf|indexOf\('_'\)/, '从游戏码前缀猜厂商了 —— 猜错会让运营去下架一家没出事的游戏商');
  const rec = code(read('src/lib/providerUnsupported.ts'));
  assert.match(rec, /const verb = verbLabel\(action, type, who\?\.vendor\)/, '记录点没把游戏商拼进计数键');
  assert.match(rec, /unsupportedAlertDetail\(provider, verb, next, who\?\.gameCode\)/, '告警正文没拿到游戏码');
});

test('**服务状况页那一行与告警说同一句处置**:出现预留金一族时写下架指引,没有时不写', () => {
  const rsv = unsupportedVerdict({
    byProvider: { ...none, elitehubz: applyUnsupported(null, 'deduct#10@EVOG', new Date(NOW - 60_000)) },
    now: NOW,
  });
  assert.match(rsv.detail, /先下架/, '页面上这一行还在让人「与对方确认」,而告警已经说「先下架」—— 两处指引打架(2026-10-07 实机看到)');
  assert.match(rsv.detail, /游戏管理 → 游戏上架/);
  const gift = unsupportedVerdict({
    byProvider: { ...none, elitehubz: applyUnsupported(null, 'deduct#7@PRGM', new Date(NOW - 60_000)) },
    now: NOW,
  });
  assert.doesNotMatch(gift.detail, /先下架/, '只有 Gift 被拒,页面却写了「先下架」—— PO 只对预留金下过这个决定');
  assert.match(gift.detail, /与对方确认/);
});
