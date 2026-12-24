import test from 'node:test';
import assert from 'node:assert/strict';
import React, { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SgpayOrder } from '../src/components/wallet/depositFlow';
import { mismatchText, orderText, orderHead, orderPhase } from '../src/components/wallet/depositView';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const ROOT = join(__dirname, '..');
import { regionFrom } from './sliceAt';
import { recordedArrival, arrivalDiff } from '../src/lib/sgpaySpec';

// 法币充值修复批(task-04,FP-01/02/03/06/08/11)的守卫。
//
// 盘点原话:「钱是对的,但页面上写的数字不对、出了岔子没有任何东西叫人」——
// 所以这里钉的全部是**信号面与展示面**,一条资金判定都不碰(那部分逐条验过是对的)。
//
// ⚠️ 口径类的断言喂**真实数据形状**跑一遍(纪律 ②ˣ:grep 能证明某个符号出现过,
// 永远证明不了它此刻指的是什么);接线类的断言另外单钉(纪律 ②⁗)。

const read = (rel: string) => readFileSync(rel, 'utf8');
/** 去掉注释,免得注释里的字样冒充实现(②ˣ)。 */
const code = (rel: string) => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

// ── FP-03:同单二次到账的判定(纯层,喂真实形状)────────────────────────────

test('FP-03 口径:同号同额的重发不算二次到账(SGPay 正常重试,不许叫人)', () => {
  const meta = { sgpayCredit: { providerNo: 'SG3a', receivedAmount: '720.00', snapshot: { actual_amount: '720.00' } } };
  assert.equal(arrivalDiff(recordedArrival(meta), { providerNo: 'SG3a', receivedAmount: '720.00' }), null);
  // "720" / "720.0" / "720.00" 是同一笔钱 —— 按原文比会把它们报成差异,
  // 而误报会让这条信号从此没人看(「正常的不许黄」)。
  assert.equal(arrivalDiff(recordedArrival(meta), { providerNo: 'SG3a', receivedAmount: '720' }), null);
});

test('FP-03 口径:单号或金额不同 → 给出人话的差异描述', () => {
  const meta = { sgpayCredit: { providerNo: 'SG3a', receivedAmount: '720.00' } };
  const d = arrivalDiff(recordedArrival(meta), { providerNo: 'SG3b', receivedAmount: '360.00' });
  assert.ok(d, '探针 S3 的原场景(不同单号 + 不同金额)必须判成二次到账');
  assert.match(d!, /SG3a/); assert.match(d!, /SG3b/);
  assert.match(d!, /720\.00/); assert.match(d!, /360\.00/);
  // 单独一样不同也要判出来
  assert.ok(arrivalDiff(recordedArrival(meta), { providerNo: 'SG3b', receivedAmount: '720.00' }));
  assert.ok(arrivalDiff(recordedArrival(meta), { providerNo: 'SG3a', receivedAmount: '360.00' }));
});

test('FP-03 口径:缺证据判不了,**不许**报成二次到账(误报比不报更糟)', () => {
  assert.equal(recordedArrival(null), null, '没有 sgpayCredit = 判不了');
  assert.equal(recordedArrival({ sgpayCredit: {} }), null, '有壳没值 = 判不了');
  assert.equal(arrivalDiff(null, { providerNo: 'SG3b' }), null);
  // 一边缺值时说不出「不一样」——那会把「对方这次没给单号」误报成「有人二次付款」
  const meta = { sgpayCredit: { providerNo: 'SG3a', receivedAmount: '720.00' } };
  assert.equal(arrivalDiff(recordedArrival(meta), { receivedAmount: '720.00' }), null);
  assert.equal(arrivalDiff(recordedArrival(meta), { providerNo: 'SG3a' }), null);
});

test('FP-03 口径:旧单没有 receivedAmount 时回落到回调快照的 actual_amount', () => {
  // 2026-09-04 之前入账的单只有快照。回落只读那**一个字段**,不拿整包当结构化证据。
  const legacy = { sgpayCredit: { providerNo: 'SGold', snapshot: { actual_amount: '719.50', payer_name: '张友' } } };
  assert.equal(recordedArrival(legacy)?.receivedAmount, '719.50');
  assert.equal(arrivalDiff(recordedArrival(legacy), { providerNo: 'SGold', receivedAmount: '719.50' }), null);
  assert.ok(arrivalDiff(recordedArrival(legacy), { providerNo: 'SGold', receivedAmount: '360.00' }));
});

test('FP-03 接线:两个「已入账」出口都要过判定(纪律 ②⁷,合成一条会漏掉一个)', () => {
  const dep = code('src/lib/deposits.ts');
  // ① 事务外早退(order.status === 'CREDITED')
  // 2026-09-19 T11:早退条件多了 `&& !args.guard` —— 人工入账带入账前复检时不走这条静默幂等短路(交给复检去拒),
  // 自动路径(不传复检)仍走这里。锚点随之改,断言意图不变:早退这一支必须过二次到账判定。
  const early = regionFrom(dep, "if (order.status === 'CREDITED' && !args.guard) {", 'return order;', 'FP-03 早退出口');
  assert.match(early, /noteIfDuplicateArrival\(order, args\)/, '事务外早退没过二次到账判定');
  // ② 锁内竞争落败(fresh 已 CREDITED → credited 为 null)
  const lost = regionFrom(dep, 'if (!credited) {', 'return now;', 'FP-03 锁内落败出口');
  assert.match(lost, /noteIfDuplicateArrival\(/, '锁内落败那一支没过二次到账判定');
  // 判定本身必须真的会写审计 + 叫人,不是只算一算
  const helper = regionFrom(dep, 'async function noteIfDuplicateArrival', '\nexport async function creditFiatDeposit', 'FP-03 判定函数体');
  assert.match(helper, /arrivalDiff\(recordedArrival\(/, '判定没走纯层口径');
  assert.match(helper, /noteDuplicateSgpayArrival\(/, '判出差异后没有叫人 —— 那就还是静默吞掉');
});

// ── FP-02:入账被拒要叫人 ──────────────────────────────────────────────────

test('FP-02 回调路径:fail-closed 拒绝入账时审计 + 告警 + 订单留痕,三件一起', () => {
  const cb = code('src/lib/sgpayCallback.ts');
  const branch = regionFrom(cb, 'if (e instanceof DepositError) {', 'throw e;', 'FP-02 回调 DepositError 分支');
  assert.match(branch, /markFiatCreditRejected\(\{/, '入账被拒只写审计不叫人 —— 那正是 FP-02 本身');
  assert.match(branch, /via: 'webhook'/);
});

// ⚠️ 本条是**源码守卫**:它只能证明 `markFiatCreditRejected` 这个符号出现在那个分支里,
// 证明不了它此刻被正确接上了(纪律 ②⁗)。**行为用例在 `scripts/e2e-fiat-sgpay.ts` 第 ⑮ 段**
// (跑真实的 pollSgpayOrders,断言留痕/告警/审计三件都发生且 via='poll')。
// 两条并存,各防一半:这条防写法退化,那条防接线断。**删任一条之前先读另一条。**
test('FP-02 轮询路径:同一处理(数同类;只计数会被正常流量稀释掉)', () => {
  const poll = code('src/lib/sgpayPoll.ts');
  const branch = regionFrom(poll, 'if (e instanceof DepositError) {', 'await bump();', 'FP-02 轮询 DepositError 分支');
  assert.match(branch, /markFiatCreditRejected\(\{/, '轮询里入账被拒仍然零信号');
  assert.match(branch, /via: 'poll'/);
});

test('FP-02/FP-03 告警真的到得了人:走 sendToTenantOperators(后台消息中心)', () => {
  const al = code('src/lib/fiatAlerts.ts');
  for (const fn of ['markFiatCreditRejected', 'noteDuplicateSgpayArrival']) {
    const body = regionFrom(al, `export async function ${fn}`, '\n}\n', `${fn} 函数体`);
    assert.match(body, /sendToTenantOperators\(\{/, `${fn} 没有发站内告警 —— 只写审计不算「叫人」`);
  }
  // 入账被拒:审计 + 订单留痕仍在本函数里(T10b 没动它)。
  const rejected = regionFrom(al, 'export async function markFiatCreditRejected', '\n}\n', 'markFiatCreditRejected 函数体');
  assert.match(rejected, /writeAudit\(\{/, 'markFiatCreditRejected 没有留审计');
  assert.match(rejected, /patchDepositMetadata\(/, 'markFiatCreditRejected 没有在订单上留痕');
  // 2026-09-28 T10b:二次到账的「留痕 + 打标 + 审计 + 建单」搬进唯一出口 `fiatMismatch.raiseFiatMismatch`
  // (守卫退休条款①:原断言钉的那几行已搬走)——断言改指新位置,意图不变:留审计、在订单上留痕、标成可筛的差额单。
  const dup = regionFrom(al, 'export async function noteDuplicateSgpayArrival', '\n}\n', 'noteDuplicateSgpayArrival 函数体');
  assert.match(dup, /raiseFiatMismatch\(\{[^}]*reason: 'duplicate'/, '二次到账没有委托给金额不符唯一出口');
  assert.doesNotMatch(dup, /raiseFiatMismatch\([^;]*\)\s*\.catch\(/, '二次到账的委托又被吞错了 —— 出口自己不抛,外面不许再包一层静默');
  const mm = code('src/lib/fiatMismatch.ts');
  const raise = regionFrom(mm, 'export async function raiseFiatMismatch', '\n}\n', 'raiseFiatMismatch 函数体');
  assert.match(raise, /writeAudit\(\{/, '二次到账没有留审计');
  assert.match(raise, /action: input\.reason === 'amount' \? 'sgpay\.credit\.amountMismatch' : 'sgpay\.callback\.duplicateArrival'/, '二次到账的审计动作名变了 —— 按动作名查历史的人会漏掉新行');
  assert.match(raise, /patchDepositMetadata\(/, '二次到账没有在订单上留痕');
  // 二次到账要能被运营筛出来:复用充值订单页已有的「对账状态 = 金额不符」—— 列值只从唯一出口取
  assert.match(raise, /mismatchColumns\(\),\s*\);/, '二次到账没有标成可筛的差额单(打标没和留痕同一次锁内写)');
  assert.match(mm, /reconStatus: 'MISMATCH'/, '唯一出口里没有金额不符的写入值');
});

(globalThis as { React?: typeof React }).React = React; // 源码里的 JSX 在单测里按经典写法编译
const text = (node: React.ReactNode) => renderToStaticMarkup(createElement(Fragment, null, node)).replace(/<[^>]+>/g, '');
const sgOrder = (over: Partial<SgpayOrder> = {}): SgpayOrder => ({
  orderId: 'ord12345678', status: 'CREATED', requestedCurrency: 'CNY', requestedAmount: '720.00', lockedRate: '7.20', expiresAt: null, payForm: null, pendingForm: true, retryable: false, ...over,
});

test('FP-02 玩家侧:入账被拒的单不许再说「到账后会自动入账」', () => {
  // 【锚点更新 v2-features T07】状态与话抽成共用件,直接跑:没到账的任何状态、带不带支付信息,都先说「转人工」。
  for (const status of ['CREATED', 'FAILED', 'EXPIRED']) {
    assert.equal(orderPhase(sgOrder({ status, creditBlocked: true, payForm: { url: 'https://x' } })), 'blocked', `${status} 的被拒单没走「需人工处理」`);
  }
  assert.equal(orderPhase(sgOrder({ status: 'CREDITED', creditBlocked: true })), 'credited', '补入账之后还在说转人工');
  const blocked = text(orderText('blocked'));
  assert.match(blocked, /已转人工处理/, '没有表达「需人工处理」');
  assert.doesNotMatch(blocked, /自动入账/, '这张单没有任何自动路径会再碰它,这句话对它是假的');
  // 接口得先把这个事实给出来,否则组件里那个分支永远进不去(假配置面的镜像)
  const route = code('src/app/api/wallet/deposits/route.ts');
  assert.match(route, /creditBlocked: m\.creditBlocked != null/, '列表接口没下发 creditBlocked');
});

// ── FP-01:到账页显示实付额与实际到账额 ────────────────────────────────────

test('FP-01 接口:sgpay 单要给实付额与实际到账额(而且只给这两个标量)', () => {
  const route = code('src/app/api/wallet/deposits/route.ts');
  assert.match(route, /paidAmount: recordedArrival\(m\)\?\.receivedAmount/, '没下发实付额,页面结构上就取不到');
  assert.match(route, /usdCredited: o\.creditedUsdCents/, '没下发实际到账额');
  // 整包 sgpayCredit(含付款人姓名与回调快照)绝不能透给玩家
  assert.doesNotMatch(route, /sgpayCredit/, '把入账证据整包透给玩家了');
});

test('FP-01 组件:到账态显示实付/实际到账,**不再**按下单额算「预计到账」', () => {
  const head = (o: SgpayOrder) => { const h = orderHead(o, (x) => x); return `${text(h.title)}|${text(h.sub)}`; };
  assert.equal(head(sgOrder()), '订单 #ord12345 · ¥720.00|锁定牌价 ¥7.20/USD · 预计到账 $100.00');
  const short = sgOrder({ status: 'CREDITED', paidAmount: '300.00', usdCredited: '41.66', reconStatus: 'MISMATCH' });
  assert.equal(head(short), '订单 #ord12345 · 实付 ¥300.00|已到账 $41.66', '到账后还在显示下单额 / 预计到账,或没标明是实付额');
  assert.equal(head(sgOrder({ status: 'CREDITED' })), '订单 #ord12345 · ¥720.00|', '没有实付证据时写了「实付」');
  // 实付与下单额不一致时必须明写出来,不能只换个数字
  assert.equal(text(mismatchText(short, (x) => x)), '你实际支付 ¥300.00, 与下单金额 ¥720.00 不一致 ——已按实际支付金额入账。如有疑问请联系客服并提供订单号。');
  assert.equal(mismatchText(sgOrder({ status: 'CREDITED', reconStatus: 'MATCHED' }), (x) => x), null);
});

// ── FP-06:metadata 只许锁内读改写 ────────────────────────────────────────

test('FP-06 sgpay 的 metadata 回写不许用「调用前读、返回后整包盖」', () => {
  const dep = code('src/lib/deposits.ts');
  const submit = regionFrom(dep, 'async function submitSgpayOrder', '\nexport async function createSgpayOrder', 'FP-06 submitSgpayOrder');
  assert.doesNotMatch(submit, /\{\s*\.\.\.meta\s*,/, '又出现了整包回写 —— 回调刚写进去的 sgpayCredit 会被抹掉');
  assert.doesNotMatch(submit, /metadata:\s*\{/, 'metadata 又被直接 update 了,没走锁内读改写');
  const n = (submit.match(/patchDepositMetadata\(/g) ?? []).length;
  assert.equal(n, 4, `submitSgpayOrder 的四处回写都要走 patchDepositMetadata(当前 ${n} 处)`);

  const poll = code('src/lib/sgpayPoll.ts');
  const bump = regionFrom(poll, 'const bump =', 'try {', 'FP-06 轮询退避回写');
  assert.match(bump, /patchDepositMetadata\(order\.id/, '轮询退避回写没走锁内读改写');
  assert.doesNotMatch(bump, /\.\.\.meta/, '轮询退避仍在整包回写');

  // 入账那一侧是同一缺陷的镜像:底稿必须取锁内刚读出来的 fresh.metadata
  const fiat = regionFrom(dep, 'export async function creditFiatDeposit', 'export async function reverseDeposit', 'creditFiatDeposit 全函数');
  const credit = regionFrom(fiat, 'const credited = await prisma.$transaction', 'creditJournalId: entry.id', 'FP-06 入账写 metadata');
  assert.match(credit, /select: \{ status: true, metadata: true \}/, '锁内没把 metadata 一起读出来');
  assert.match(credit, /\.\.\.\(\(fresh\?\.metadata as/, '入账仍用事务外的旧快照当底稿');
  assert.doesNotMatch(credit, /\.\.\.\(\(order\.metadata as/, '入账仍用事务外的旧快照当底稿');
});

test('FP-06 锁内读改写:先锁后读,顺序不能换(换了这个函数自己就是丢更新)', () => {
  const m = code('src/lib/depositMetadata.ts');
  const lock = m.indexOf('FOR UPDATE');
  const readAfter = m.indexOf('findUniqueOrThrow');
  assert.ok(lock > 0 && readAfter > lock, 'metadata 是在锁之前读的 —— 那就还是丢更新');
});

test('FP-01/FP-06 入账证据要显式落 receivedAmount(二次到账靠它比金额)', () => {
  const dep = code('src/lib/deposits.ts');
  const credit = regionFrom(dep, 'sgpayCredit: { ...args.gatewayMeta', '\n', 'FP-01 入账证据');
  assert.match(credit, /receivedAmount: args\.receivedAmount/, '实付额没落库,页面与二次到账判定都只能猜');
});

// ── FP-08:回调四条拒绝分支一致过限流 ─────────────────────────────────────

test('FP-08 每条拒绝分支都过限流,而且在写审计之前过', () => {
  const cb = code('src/lib/sgpayCallback.ts');
  const handler = regionFrom(cb, 'export async function handleSgpayCallback', '\n  const status = sgpayStatusOf', 'FP-08 回调前置判定段');
  // 六个出口:缺 order_no / 订单不存在 / **配置密文解不开** / IP 不在白名单 / mid 不匹配 / 验签失败。
  // 「配置密文解不开」是 2026-09-04 验收 R-2 补上的第六个 —— 原来只有五个,而它同样写审计,
  // HTTP 实测 40 发全部落库、一次 429 都没有。数字写死是有意的:**新增拒绝出口必须回来改这里**。
  const hits = (handler.match(/if \(await overBadLimit\(req\)\)/g) ?? []).length;
  assert.equal(hits, 6, `拒绝出口没有全部过限流(当前 ${hits} 处)`);
  // 位置:限流必须排在 writeAudit 之前,否则「限流」只换应答码、审计行照写不误
  for (const [label, anchor, end] of [
    ['mid 不匹配', 'if (normalizeMid(data.mid) !== normalizeMid(rt.mid)) {', "return jsonError('商户不匹配', 400);"],
    ['IP 不在白名单', 'if (!ip || !rt.callbackIps.includes(ip)) {', "return jsonError('来源不允许', 403);"],
    ['验签失败', 'if (!sgpayVerify(data, rt.signKey)) {', "return jsonError('签名校验失败', 400);"],
    ['配置密文解不开', 'rt = tenant ? sgpayRuntime(tenant) : null;', "if (!rt) return jsonError('通道未启用或配置异常', 400);"],
  ] as const) {
    const br = regionFrom(handler, anchor, end, `FP-08 ${label} 分支`);
    const rl = br.indexOf('overBadLimit');
    const au = br.indexOf('writeAudit');
    assert.ok(rl >= 0, `${label} 分支没过限流`);
    assert.ok(au > rl, `${label} 分支先写了审计再限流 —— 审计灌水挡不住`);
  }
});

// ── FP-11:交付后文档不许反向漂移 ─────────────────────────────────────────

// 「FP-11 交接文档不再把法币收单整体说成还没接的桩」已并进 test/handover.test.ts G1-23 ~ G1-25
// (2026-09-11 T09),「法币收单那一行找得到」是那边「前置 · 小节「§6.法币行」」。

test('FP-11 部署清单不再说「法币充值今天的真实路径是后台手工确认到账」', () => {
  const dc = read('src/lib/deploymentConfig.ts');
  const i = dc.indexOf("key: 'PAYMENT_PROVIDER'");
  assert.ok(i > 0);
  // 只取 impact 字段:同一行的 note 里为留痕**原样引用了**被勘误掉的旧文案(纪律 ②ʸ)
  const impact = /impact: '((?:[^'\\]|\\.)*)'/.exec(dc.slice(i, dc.indexOf('\n', i)))![1];
  assert.match(impact, /没有任何代码在读它/, '「填了不改变行为」这句仍然承重,不许删');
  assert.doesNotMatch(impact, /由后台手工确认到账/, '旧的「真实路径」说法回来了');
  assert.match(impact, /SGPay/, 'impact 没说清真实通道是哪个');
});

// ── 运营告警文案不许有 markdown(2026-09-04 验收 R-2,守卫扫描面加宽)──────────
//
// 仓库里本来就有一条「运营看的文案里不许有 markdown 星号」(`test/deploymentConfig.test.ts`),
// 但它只扫**部署配置项** `CONFIG_ITEMS` —— **扫不到告警文案**。于是本批新写的两条法币告警
// 带着 `**…**` 一路进了产出面,而那条守卫全程绿:**守卫在,出问题的地方不在它的扫描面里**
// (框架形态索引 ②:检查器的扫描范围不含出问题的目录)。
//
// 这一条钉的是「送到运营眼前的 title/body」这一类,按文件逐个扫,新增告警文件要加进 FILES。
// 只扫**字符串字面量所在行**里的 title/body,注释里的 `**` 不算(注释不渲染)。
test('运营告警的 title/body 不许有 markdown —— 后台是纯文本渲染,星号会原样显示', () => {
  const FILES = ['src/lib/fiatAlerts.ts', 'src/lib/opsAlert.ts', 'src/lib/securityNotice.ts', 'src/lib/withdrawNotice.ts'];
  const present = FILES.filter((f) => existsSync(join(ROOT, f)));
  // 前置断言要钉**具体那个文件**,不能只数个数(纪律 ②⁷):
  // 只写 `present.length >= 2` 的话,把 fiatAlerts.ts 改名后还剩 3 个,守卫照样绿 ——
  // 而它要守的那一个已经不在扫描面里了。这是装这条守卫时当场证伪出来的。
  assert.ok(present.includes('src/lib/fiatAlerts.ts'),
    'src/lib/fiatAlerts.ts 不在扫描面里 —— 改名了就把新名字加进 FILES,别让守卫静默失效');
  assert.ok(present.length >= 2, `只找到 ${present.length} 个告警文件 —— 扫描面塌了`);

  const offenders: string[] = [];
  for (const f of present) {
    readFileSync(join(ROOT, f), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;              // 注释行不算
      if (!/^\s*(title|body|message|impact)\s*:/.test(line) && !/^\s*\+\s*[`'"]/.test(line)) return;
      if (line.includes('**') || /\[.+\]\(.+\)/.test(line)) offenders.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(offenders, [], `这些行的告警文案含 markdown,运营会看到字面符号:${offenders.join(' · ')}`);
});
