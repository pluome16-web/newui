import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';

// 玩家端法币充值(SGPay)支付流的结构守卫(task-04)。渲染层缺陷单测看不见,
// 这里钉的是**结构事实**:六态齐、按字段判形态、不 dangerouslySetInnerHTML。
// 实际渲染在浏览器实机验收(六态 × 两端 × 昼夜)。

// 【锚点更新 v2-features T07】流程与状态口径从 `DepositForm.tsx` 抽成了 `depositFlow.ts` / `depositView.tsx`,旧站与 /v2 共用。
// 去注释,免得注释里的字样冒充实现(源码守卫分不出主张与对主张的引用,②ˣ)。
const code = (p: string) => readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const VIEW = code('src/components/wallet/depositView.tsx');
const FLOW = code('src/components/wallet/depositFlow.ts');
/** 两套外观:旧站表单、新版充值页。 */
const PAGES: [string, string][] = ['src/components/wallet/DepositForm.tsx', 'src/components/v2/pages/deposit/DepositPage.tsx'].map((p) => [p, code(p)]);

// ⚠️ 本条是**源码结构守卫**:它只能证明组件里有这几个分支,证明不了服务端会把这些状态
// 造出来、也不证明接口把它们下发下去(纪律 ②⁗)。**行为用例在 `scripts/e2e-fiat-sgpay.ts`
// 第 ⑯ 段**(跑真实的 `createSgpayOrder` / `retrySgpayOrder`,把 HTTP 500 → `lastSubmitError`、
// 10105 → `pendingForm`、10107 → FAILED 三条分支各断一组)。
// 两条并存,各防一半:这条防组件写法退化,那条防接线断。**删任一条之前先读另一条。**
test('六态齐:三终态 + 跳转/指引/获取失败/占位', () => {
  const CODE = VIEW.slice(VIEW.indexOf('export function orderPhase('));
  // 终态按 status 判
  for (const st of ['CREDITED', 'FAILED', 'EXPIRED']) {
    assert.match(CODE, new RegExp(`status === '${st}'`), `缺 ${st} 终态分支`);
  }
  // CREATED 的四子态各自的判据
  assert.match(CODE, /if \(f\?\.url\) return 'redirect'/, '缺跳转型(payForm.url)分支');
  assert.match(CODE, /f\.cardNo\s*\|\|\s*f\.qrCodeUrl/, '缺指引型(cardNo/qrCodeUrl)分支');
  assert.match(CODE, /order\.retryable/, '缺「支付信息获取失败(可重试)」分支');
  // 占位态是 retryable 为假时的兜底
  // 两套外观都把每一态画出来(逐页逐态点名)
  for (const [page, src] of PAGES) {
    assert.match(src, /orderPhase\(order\)/, `${page} 自己又判了一遍订单状态`);
    assert.doesNotMatch(src, /status === '(CREDITED|FAILED|EXPIRED)'/, `${page} 自己又按 status 分形态了`);
    assert.match(src, /orderText\(/, `${page} 订单的话不是共用那一份`);
  }
});

// 上面那条钉的是组件那一头,E2E ⑯ 钉的是服务端那一头 —— 中间还差一段:接口把
// 「无表单」细分成「可重试 / 占位」的那个表达式。它在**两个**路由里各写了一遍
//(建单响应与列表),所以逐个文件各钉一条:合成 `some` 的话删掉其中一处照样绿,
// 而那一处正好是玩家刷新页面后走的那条(纪律 ②⁷)。
test('接口把「无表单」细分成可重试/占位:两个路由各自都读 lastSubmitError', () => {
  for (const rel of ['src/app/api/wallet/deposit/route.ts', 'src/app/api/wallet/deposits/route.ts']) {
    const r = readFileSync(rel, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
    assert.match(r, /retryable:\s*!\w+\.payForm\s*&&\s*m\.lastSubmitError != null/,
      `${rel} 没按「无表单 + 有 lastSubmitError」算 retryable —— 10105 的占位单会拿到一颗必然再撞 10105 的重试按钮`);
  }
});

test('形态判定不依赖通道编码(D4:按返回字段非空判)', () => {
  // 订单视图里不许出现按具体通道编码分形态的写法
  for (const src of [VIEW, FLOW, ...PAGES.map((p) => p[1])]) {
    for (const c of ['alipay', 'wechat', 'unionpay', 'qq_qr', 'douyin', 'e_rmb', 'sm_transfer']) {
      assert.doesNotMatch(src, new RegExp(`=== ['"]${c}['"]`), `按通道编码 ${c} 判形态了 —— 形态只能按 payForm 字段判`);
    }
  }
  // 状态判定与订单视图都碰不到 gateway —— 结构上就无法按通道编码分形态。
  assert.doesNotMatch(VIEW, /\bgateway\b/, '订单状态 / 话里出现了 gateway,形态判定可能依赖了通道');
  for (const [page, src] of PAGES) {
    const i = src.search(/function (SgpayOrderView|OrderView)\(/);
    assert.ok(i > 0, `${page} 里找不到订单视图`);
    assert.doesNotMatch(src.slice(i), /\bgateway\b/, `${page} 的订单视图里出现了 gateway`);
  }
});

test('不可信字段安全:url/qrCodeUrl 走已清洗值,文本走 React 转义(禁 dangerouslySetInnerHTML)', () => {
  // 组件不再自行判协议(协议白名单单测在 sgpaySpec.test.ts):直接取已被服务端 sanitizePayForm 剥过非 https 的值。
  assert.doesNotMatch(VIEW, /dangerouslySetInnerHTML/);
  assert.match(VIEW, /looksLikeImageUrl\(url\)/, 'qrCodeUrl 未做图片/二维码双兼容');
  for (const [page, src] of PAGES) {
    assert.doesNotMatch(src, /dangerouslySetInnerHTML/, `${page} 出现了 dangerouslySetInnerHTML`);
    assert.match(src, /href=\{f\?\.url\}/, `${page} url 型未直接用 payForm.url`);
    assert.match(src, /<PayQr(Code)? [^>]*url=\{f\.qrCodeUrl\}/, `${page} qrCodeUrl 没有交给二维码组件渲染`);
    assert.match(src, /usePayQr\(url\)/, `${page} 的二维码没走共用的三级降级`);
  }
});

test('金额展示 font-mono + tabular-nums;走 formatCny/formatUsdCents,不自拼符号', () => {
  assert.match(PAGES[0][1], /font-mono tabular-nums/, '金额未用 font-mono + tabular-nums');
  for (const src of [VIEW, ...PAGES.map((p) => p[1])]) assert.match(src, /from '@\/lib\/money'/, '未从 money 引格式化口径');
  // 预计到账走 formatUsdCents(精确 BigInt 换算),不在前端算浮点
  assert.match(VIEW, /formatUsdCents\(fiatCentsToUsdCents/, '预计 USD 未走精确 BigInt 换算');
});

test('订单视图可重建:挂载时找在途单 + 轮询刷新订单状态', () => {
  assert.match(FLOW, /\/api\/wallet\/deposits\?limit=/, '未按单查询做订单视图重建');
  assert.match(FLOW, /o\.status === 'CREATED'/, '重建时未挑在途(CREATED)单');
});

// 列表接口的 sgpay 单必须带 `orderId` —— 组件从建单响应(orderId)与列表(基础字段是 id)
// 两处消费同一形状,列表少这个别名会让 rehydrate 读到 undefined 而整页崩(2026-09-02 实机撞到)。
test('按单查询接口给 sgpay 单补了 orderId 别名(与建单响应同口径)', () => {
  const listRoute = readFileSync('src/app/api/wallet/deposits/route.ts', 'utf8');
  assert.match(listRoute, /orderId:\s*o\.id/, '列表接口 sgpay 单没补 orderId,组件重建会读到 undefined');
});

test('首渲染安全:不在渲染路径取 Date.now/Math.random/new Date(水合)', () => {
  // 这些只能出现在 useEffect / 事件回调里;组件顶层与 JSX 里不许有
  for (const src of [VIEW, FLOW, ...PAGES.map((p) => p[1])]) assert.doesNotMatch(src, /Date\.now\(\)|Math\.random\(\)|new Date\(/, '充值表单取了不稳定的值(水合)');
});

// ── 充值页上不许有写死的牌价(D-776,2026-12-25)────────────────────────────────
// 旧站电脑端曾在下单前写「锁定牌价 1 USD = 7.24 CNY · 预计到账 …」—— 原型的演示数,不是运营配的牌价。
// 牌价只有一个来源:订单上的 `lockedRate`。判据按形态写,不认某一个具体数字。
/** 不是给玩家看的数字:样式类名、svg 图形、断点。 */
const dropLayoutNumbers = (s: string) => s
  .replace(/\b(className|viewBox|d|r|cx|cy|x|y|strokeWidth)=("[^"]*"|\{`[^`]*`\}|\{[\d.]+\})/g, '')
  .replace(/matchMedia\([^)]*\)/g, '');
const HARDCODED_RATE: [RegExp, string][] = [
  [/\d\.\d/, '出现了小数(充值页的金额与牌价都该来自接口)'],
  [/\d\s*(USD|美元|美金)\s*[=≈:：兑]\s*[¥￥]?\s*\d/i, '写死了「1 USD = N」'],
  [/\d\s*(CNY|RMB|人民币|元)/i, '写死了人民币数额'],
  [/[¥￥]\s*\d/, '写死了人民币数额'],
  [/(牌价|汇率)[^\n{}<>]{0,20}\d/, '「牌价 / 汇率」后面直接跟着数字'],
  [/rate\w*\s*(:|=|\?\?|\|\|)\s*['"`]?\d/i, '给牌价变量写了固定值或兜底值'],
  [/(estimateUsd|fiatCentsToUsdCents)\([^;\n]*,\s*['"`]?\d/, '拿固定牌价去换算'],
];
const hardcodedRates = (src: string) => src.split('\n').flatMap((line, i) =>
  HARDCODED_RATE.filter(([re]) => re.test(line)).map(([, why]) => `第 ${i + 1} 行 ${why}:${line.trim().slice(0, 100)}`));

test('玩家充值页与充值视图里没有写死的牌价数字', () => {
  // 判据自己先过一遍:换个数、换个写法都得抓到;正常写法不许误伤。
  for (const bad of [
    '锁定牌价 1 USD = 7.24 CNY · 预计到账', '1 USD ≈ 7 CNY', '1 美元兑 7 元', '参考汇率 7', '¥7/USD',
    "estimateUsd(s.amount, '7')", 'const DEMO_RATE = 7;', "order.lockedRate ?? '7'", 'const x = 6.9;',
  ]) assert.ok(hardcodedRates(dropLayoutNumbers(bad)).length > 0, `判据漏掉了:${bad}`);
  for (const good of [
    'estimateUsd(order.requestedAmount, order.lockedRate)', '系统收到到账确认后按锁定牌价折算入账。', '<Label>充值金额(CNY)</Label>',
    '<div className="mt-1.5 text-xs">单笔 {formatCny(c.minCny)}</div>', "matchMedia('(max-width: 1023.98px)')", '自动入账(每 5 秒刷新)',
  ]) assert.deepEqual(hardcodedRates(dropLayoutNumbers(good)), [], `判据误伤了:${good}`);

  const files = repoFiles(/^src\/(components\/wallet\/([^/]*deposit[^/]*|fields)|components\/v2\/pages\/deposit\/.*|app\/\(member\)\/wallet\/deposit\/.*|app\/v2\/deposit\/.*)\.tsx?$/i);
  for (const must of [
    ...PAGES.map((p) => p[0]), 'src/components/wallet/depositView.tsx', 'src/components/wallet/depositFlow.ts',
    'src/app/(member)/wallet/deposit/page.tsx', 'src/app/v2/deposit/page.tsx',
  ]) assert.ok(files.includes(must), `${must} 不在扫描面里`);
  const hits = files.flatMap((f) => hardcodedRates(dropLayoutNumbers(code(f))).map((h) => `${f} ${h}`));
  assert.deepEqual(hits, [], `牌价只能来自订单的 lockedRate:\n${hits.join('\n')}`);
});
