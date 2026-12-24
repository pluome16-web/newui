import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';
import {
  qrEncodable, QR_MAX_BYTES,
  sumPendingFiatUsdCents,
  rateAgeDays, rateIsStale, shouldBumpRateStamp, RATE_STALE_DAYS,
} from '../src/lib/sgpaySpec';
import { toUsdCents } from '../src/lib/rates';

// 法币充值**余项**修复批(战役 2026-09-05 · T01,FP-04/13/05/07/12/15)的守卫。
//
// 重的一族(FP-01/02/03/06/08/11)在 `fiatDepositSignals.test.ts`,那批钉的是
// 「钱是对的但页面上写的数字不对」;这一批钉的是**指错路的话、失真的监控数字、
// 没有信号的手工参数、以及一条在账本里冒充回调的人工入账**。
//
// 两条纪律贯穿本文件:
//  · **口径喂真实形状跑一遍**,不 grep 源码(②ˣ);接线另外单钉(②⁗);
//  · **一处一条断言**,不合并成「至少有一处」(②⁷)—— 合并之后删掉其中一处照样绿。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 去掉注释:注释里写着被修掉的那个词是**正常的**(勘误要留痕),不能让它冒充实现。 */
const code = (rel: string) => read(rel)
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')  // JSX 注释 {/* … */}
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/[^\n]*/g, '');

// ══════════════════════════════════════════════════════════════════════════
// FP-04 · 客服指引不许指方位
// ══════════════════════════════════════════════════════════════════════════
//
// 玩家文案写着「点右下角客服按钮」,而**移动端右下角没有那个按钮** ——
// 悬浮球在 <1024px 被 CSS 摁住(那里是底部 Tab 的「我的」)。
// 方位在这个项目里是**随屏宽变的量**,而一句话只能说一个方位;
// 服务端返回的错误串更是连屏宽都不知道。所以口径是:**玩家文案一律不指方位。**

/** 会被玩家看到的文案所在的文件(逐个钉,不合并 —— ②⁷)。 */
const PLAYER_COPY_FILES = [
  'src/components/wallet/DepositForm.tsx',
  'src/components/wallet/depositView.tsx',
  'src/components/account/ProfileForm.tsx',
  'src/app/forgot-password/ForgotClient.tsx',
  'src/app/api/account/profile/route.ts',
];

for (const rel of PLAYER_COPY_FILES) {
  test(`FP-04 落点:${rel} 的玩家文案不许指方位(移动端右下角是底部 Tab 的「我的」)`, () => {
    const src = code(rel);
    assert.ok(src.length > 200, `${rel} 读不到内容 —— 守卫在空转,不是文件没问题`);
    assert.doesNotMatch(src, /右下角/, `${rel} 的非注释文本里还在指方位`);
    assert.doesNotMatch(src, /悬浮球/, `${rel} 的非注释文本里还在提悬浮球(移动端没有)`);
    assert.match(src, /在线客服/, `${rel} 要按入口的名字说话(「在线客服」),而不是含糊的「客服」`);
  });
}

test('FP-04 落点:充值页三处「未开放 / 卡单」文案各自不指方位', () => {
  const src = code('src/components/wallet/DepositForm.tsx');
  // 三句话各钉一条:合成一条「文件里没有右下角」的话,删掉其中两句照样绿,
  // 而真正的缺陷形态恰恰是「改了两处、漏了一处」。
  const crypto = regionFrom(src, '该品牌暂未开放加密货币充值', '\n', 'FP-04 加密未开放');
  assert.doesNotMatch(crypto, /右下角/);
  assert.match(crypto, /在线客服/);
  const fiat = regionFrom(src, '该品牌暂未开放法币充值', '\n', 'FP-04 法币未开放');
  assert.doesNotMatch(fiat, /右下角/);
  assert.match(fiat, /在线客服/);
  const stuck = regionFrom(code('src/components/wallet/depositView.tsx'), '订单处理中,请稍候', '\n', 'FP-04 占位态');
  assert.doesNotMatch(stuck, /右下角/);
  assert.match(stuck, /在线客服/);
  assert.match(stuck, /订单号/, '卡单那句必须让玩家带着订单号去找人 —— 没有单号客服查不了');
});

test('FP-04 落点:生日锁定那句话,页面与接口逐字相同', () => {
  // 同一件事玩家可能先看到页面这句、再看到接口那句;两句不一样会让他以为
  // 遇到了两种不同的情况。**这条断言的价值是让「只改一处」变红。**
  const SENTENCE = '生日已设置,如需修改请联系在线客服。';
  assert.ok(code('src/components/account/ProfileForm.tsx').includes(SENTENCE), '玩家页那句话变了');
  assert.ok(code('src/app/api/account/profile/route.ts').includes(SENTENCE), '接口拒绝那句话变了');
});

test('FP-04 落点:忘记密码页有移动端客服入口(那一页没有登录弹窗,也没有个人中心)', () => {
  // 只改文案是不够的:那一页是未登录页、不渲染 AuthModal,而悬浮球在移动端被隐藏 ——
  // 在补这个入口之前,移动端玩家在这一页**一个客服入口都没有**。
  const src = code('src/app/forgot-password/ForgotClient.tsx');
  assert.match(src, /<SupportEntry\s+variant="link"\s*\/>/, '忘记密码页少了移动端客服入口');
  assert.match(src, /supportWidget\s*&&\s*<SupportEntry/, '这个入口必须跟着租户有没有接客服走');
});

test('FP-04 数同类:玩家端源码里不许再出现「右下角」的客服指引', () => {
  // 扫描面 = 已跟踪 ∪ 未跟踪未忽略(`scanFiles`),这样**本批新文件也在里面**。
  const files = repoFiles(/^src\/(components|app)\/.*\.tsx?$/)
    .filter((f) => !f.includes('/admin/'));       // 后台文案给运营看,允许描述桌面悬浮球的位置

  assert.ok(files.length >= 100, `扫描面塌了(只有 ${files.length} 个文件)—— 前置断言,防空转`);
  for (const rel of PLAYER_COPY_FILES.filter((f) => /\.tsx?$/.test(f))) {
    assert.ok(files.includes(rel), `扫描面里没有 ${rel} —— 本批改过的文件必须在集合内`);
  }
  const bad = files.filter((f) => /右下角/.test(code(f)));
  assert.deepEqual(bad, [], `这些玩家端文件的非注释文本里还在指方位:${bad.join(' · ')}`);
});

// ══════════════════════════════════════════════════════════════════════════
// FP-13 · 二维码挂了要说话,而且不许把整页带崩
// ══════════════════════════════════════════════════════════════════════════

test('FP-13 口径:超容量的值不许拿去画二维码(`qrcode.react` 是渲染期 throw)', () => {
  // 实测 qrcode.react@4.2.0:2922 字节还画得出来,3022 字节抛 `Data too long`。
  // 玩家端没有错误边界 —— 不拦的话表现是**整个充值页空白**,不是「码没出来」。
  assert.equal(qrEncodable('https://pay.example.com/x'), true);
  assert.equal(qrEncodable('a'.repeat(QR_MAX_BYTES)), true, '正好到上限要放行');
  assert.equal(qrEncodable('a'.repeat(QR_MAX_BYTES + 1)), false, '超一个字节就要拦');
  assert.equal(qrEncodable(''), false);
  assert.equal(qrEncodable(undefined), false);
  assert.equal(qrEncodable(null), false);
});

test('FP-13 口径:按**字节**算,不按字符数', () => {
  // URL 带中文参数时一个字符占 3 字节。按 `length` 判会放过刚好超容量的那一批,
  // 而那一批正是会把页面画白的那一批。
  const chinese = '中'.repeat(1000); // 1000 字符 / 3000 字节
  assert.ok(chinese.length < QR_MAX_BYTES, '前置:字符数没超,只有字节数超了');
  assert.equal(qrEncodable(chinese), false, '按字符数判会把这个放行 —— 那就是缺陷本身');
});

test('FP-13 接线:二维码有三级降级(图片 → 自己画 → 说人话给链接)', () => {
  // 【锚点更新 v2-features T07】判定与话在共用的 `usePayQr`,两套外观各自接线。
  const view = code('src/components/wallet/depositView.tsx');
  const hook = regionFrom(view, 'export function usePayQr', '\n}', 'FP-13 usePayQr');
  assert.match(hook, /onImgError: \(\) => setImgFailed\(true\)/, '① 图片加载失败没有兜底 —— 玩家只会看到一个破图');
  assert.match(hook, /qrEncodable\(/, '② 画之前没判容量 —— 超长会把整页画白');
  // 初值必须是确定值:首渲染取浏览器侧的量会让整棵树在客户端重画(水合失败)。
  assert.match(hook, /useState\(false\)/, '失败态的初值必须恒为 false,由 onError 置位');
  assert.match(view, /payQrKeep = \(\): ReactNode => <><b>请勿重复下单<\/b>/, '③ 必须拦住「以为没下单成功、再下一单」这个动作');
  for (const [page, copy] of [['src/components/wallet/DepositForm.tsx', /<CopyButton value=\{url\}/], ['src/components/v2/pages/deposit/DepositPage.tsx', /<CopyBar text=\{url\}/]] as const) {
    const body = regionFrom(code(page), 'function PayQr', '\n}', `FP-13 ${page}`);
    assert.match(body, /onError=\{qr\.onImgError\}/, `① ${page} 图片加载失败没有接上`);
    assert.match(body, /qr\.show === 'img'/, `② ${page} 没按三级降级画`);
    assert.match(body, copy, `③ ${page} 两条都不成时要给可复制的链接,不能只留一句话`);
    assert.match(body, /\{payQrKeep\(\)\}/, `③ ${page} 少了「请勿重复下单」`);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// FP-05 · 待到账统计按每张单锁定的牌价算
// ══════════════════════════════════════════════════════════════════════════

test('FP-05 口径:同一张单,锁价不同 → 统计跟着锁价走', () => {
  const row = (lockedRate: string | null) => ({ requestedAmount: '720.00', requestedCurrency: 'CNY', lockedRate });
  const at720 = sumPendingFiatUsdCents([row('7.20')]);
  const at750 = sumPendingFiatUsdCents([row('7.50')]);
  assert.equal(at720.usdCents, 10000n, '¥720 @7.20 = $100.00');
  assert.equal(at750.usdCents, 9600n, '¥720 @7.50 = $96.00');
  assert.notEqual(at720.usdCents, at750.usdCents, '换个锁价数字必须跟着变 —— 不变就是又走静态表了');
  assert.equal(at720.priced, 1);
  assert.equal(at720.unpriced, 0);
});

test('FP-05 口径:静态汇率表给出的是**第三个**数 —— 这就是原来那个失真的来源', () => {
  // 盘点实测的三个数,原样钉住:静态 $100.80 / 锁价 7.20 → $100.00 / 锁价 7.50 → $96.00。
  // 断言「不等于静态表」比断言「等于 10000n」更承重:后者在有人把实现改回
  // `toUsdCents` 之后仍可能碰巧接近,而前者直接指着缺陷本身。
  const staticCents = toUsdCents('720.00', 'CNY');
  assert.equal(staticCents, 10080n, '静态表口径(CNY 0.14)');
  const priced = sumPendingFiatUsdCents([{ requestedAmount: '720.00', requestedCurrency: 'CNY', lockedRate: '7.20' }]);
  assert.notEqual(priced.usdCents, staticCents, '统计又回到静态表了 —— 虚高 5%,而两处代码单看都对');
});

test('FP-05 口径:算不出来的单**单列**,绝不静默按静态表补上', () => {
  const rows = [
    { requestedAmount: '720.00', requestedCurrency: 'CNY', lockedRate: '7.20' },
    { requestedAmount: '100.00', requestedCurrency: 'CNY', lockedRate: null },      // 历史单 / 非 sgpay
    { requestedAmount: '100.00', requestedCurrency: 'CNY', lockedRate: 'abc' },     // 牌价坏
    { requestedAmount: '100.00', requestedCurrency: 'USD', lockedRate: '7.20' },    // 锁价语义只对 CNY
  ];
  const r = sumPendingFiatUsdCents(rows);
  assert.equal(r.usdCents, 10000n, '只有算得出来的那一张进合计');
  assert.equal(r.priced, 1);
  assert.equal(r.unpriced, 3, '另外三张必须被数出来,而不是当成 0 混进去');
});

test('FP-05 接线:读侧走锁价口径,并把「算不出来的笔数」下发到页面', () => {
  const svc = code('src/lib/adminDepositList.ts');
  assert.match(svc, /sumPendingFiatUsdCents\(/, '读侧没走锁价口径');
  assert.doesNotMatch(svc, /toUsdCents/, '读侧又把静态汇率表引回来了');
  assert.match(svc, /metadata: true/, '取数时没把 metadata 取出来,就拿不到锁定牌价');
  assert.match(svc, /pendingArrivalUnpriced/, '算不出来的笔数没下发 —— 页面上就看不到');
  const ui = code('src/app/admin/deposits/DepositsClient.tsx');
  assert.match(ui, /pendingArrivalUnpriced/, '页面没读这个字段');
  assert.match(ui, /未计入/, '页面没说清那几笔没被算进去 —— 不说 = 运营以为合计是全的');
  assert.match(ui, /锁定的牌价/, '合计旁边要写明口径,否则下一个人还会以为它是静态汇率');
});

// ══════════════════════════════════════════════════════════════════════════
// FP-07 · 手填牌价的过期信号
// ══════════════════════════════════════════════════════════════════════════

test('FP-07 口径:天数按自然天算;没有时间戳 ≠ 0 天', () => {
  const now = Date.parse('2026-09-05T12:00:00Z');
  const daysAgo = (n: number) => new Date(now - n * 86_400_000).toISOString();
  assert.equal(rateAgeDays(daysAgo(0), now), 0);
  assert.equal(rateAgeDays(daysAgo(6), now), 6);
  assert.equal(rateAgeDays(daysAgo(30), now), 30);
  assert.equal(rateAgeDays(null, now), null, '从来没记录过,与「0 天」是两回事');
  assert.equal(rateAgeDays('不是时间', now), null);
  // 时钟回拨 / 有人手改库 → 未来时间戳。**不许返回负数**:负数会让 `>= 7` 恒假,
  // 把一个坏时间戳静默变成「永远新鲜」。
  assert.equal(rateAgeDays(new Date(now + 5 * 86_400_000).toISOString(), now), 0);
});

test('FP-07 口径:超过阈值算旧;**没有时间戳也算旧**(fail-closed)', () => {
  const now = Date.parse('2026-09-05T12:00:00Z');
  const daysAgo = (n: number) => new Date(now - n * 86_400_000).toISOString();
  assert.equal(rateIsStale(daysAgo(RATE_STALE_DAYS - 1), now), false);
  assert.equal(rateIsStale(daysAgo(RATE_STALE_DAYS), now), true, '正好到阈值就要报');
  // 存量租户的牌价填于这个字段存在之前,真实年龄未知、下界比上线还早。
  // 当成新鲜的话,最该被提醒的那批一条提醒都收不到 —— fail-open 的经典形态。
  assert.equal(rateIsStale(null, now), true);
  assert.equal(rateIsStale(undefined, now), true);
});

test('FP-07 口径:时间戳只在牌价的值**真的变了**时才往前推', () => {
  // 每次保存都刷新的话,加个通道、换把密钥都会把时钟按回零 ——
  // 这条信号会永远显示「刚更新」,而它存在的全部意义就是变旧。
  assert.equal(shouldBumpRateStamp('7.20', '7.50'), true);
  assert.equal(shouldBumpRateStamp('7.20', '7.20'), false, '原样保存不许重置时钟');
  assert.equal(shouldBumpRateStamp('7.20', ' 7.20 '), false, '只多了空格,不是一次牌价变更');
  assert.equal(shouldBumpRateStamp(undefined, '7.20'), true, '第一次填也算变更');
  assert.equal(shouldBumpRateStamp('7.20', ''), true, '清空也是变更');
});

test('FP-07 接线:保存走纯层判定,并把时间戳落进配置', () => {
  const svc = code('src/lib/fiatPay.ts');
  assert.match(svc, /shouldBumpRateStamp\(/, '保存没走纯层判定 —— grep 不出它此刻判的是什么');
  assert.match(svc, /ratesUpdatedAt: rateChanged \? new Date\(\)\.toISOString\(\) : prev\.ratesUpdatedAt/,
    '时间戳的写法变了:要么每次保存都刷(信号永远新鲜),要么根本没存');
  assert.match(svc, /ratesUpdatedAt: s\.ratesUpdatedAt \?\? null/, '配置面视图没下发这个时刻');
});

test('FP-07 落点①:配置面显示「已 N 天未变更」', () => {
  const ui = code('src/app/admin/config/SgpayConfigTab.tsx');
  assert.match(ui, /<RateFreshness\s+at=\{ratesUpdatedAt\}/, '牌价输入框旁边没有新鲜度这一行');
  const body = regionFrom(ui, 'function RateFreshness', '\n}', 'FP-07 RateFreshness');
  assert.match(body, /rateAgeDays\(/, '天数没走纯层');
  assert.match(body, /未变更/, '措辞必须是「未变更」——我们只知道值没动过,不知道有没有人核对过');
  assert.match(body, /days === null/, '「从来没记过时间」那一档不能不说话');
});

test('FP-07 落点②:超阈值时在充值订单页挂提醒(与配置面是两个时刻,不是一屏两处)', () => {
  const ui = code('src/app/admin/deposits/DepositsClient.tsx');
  assert.match(ui, /fiatRate\?\.stale\s*&&/, '充值订单页没有牌价过期提醒');
  assert.match(ui, /资金托管/, '提醒里要直接写去哪儿改,不让运营自己找');
  const svc = code('src/lib/adminDepositList.ts');
  assert.match(svc, /fiatRate: sgpayRateStatus\(/, '读侧没算牌价新鲜度');
  // **两个调用方各钉一条**(②⁷):合并成「至少有一个传了 tenant」的话,
  // 漏掉其中一个的表现是那条提醒在首屏(或翻页后)静默消失,而页面看起来完全正常。
  assert.match(code('src/app/admin/deposits/page.tsx'), /listAdminDeposits\(\{[^}]*tenant[^}]*\}\)/s,
    '服务端直出没传 tenant —— 首屏不会有那条提醒');
  assert.match(code('src/app/api/admin/deposits/route.ts'), /\n\s*tenant,/,
    '接口没传 tenant —— 一翻页那条提醒就消失');
});

test('FP-07 口径:没启用 SGPay 的租户不许报「牌价旧了」', () => {
  // 「正常的不许黄」与「该黄的要黄」一样重要:一页里只要有一行永远黄着,
  // 整页就没人看了,真信号被埋在里面。
  const svc = code('src/lib/fiatPay.ts');
  const body = regionFrom(svc, 'export function sgpayRateStatus', '\n}', 'FP-07 sgpayRateStatus');
  assert.match(body, /stale: enabled && rateIsStale\(/, '未启用的租户也会被报 —— 那是纯噪声');
});

// ══════════════════════════════════════════════════════════════════════════
// FP-12 · 充值订单表的列宽
// ══════════════════════════════════════════════════════════════════════════
//
// antd 的规则:**写死 width 的列固定不动,没写的列瓜分掉全部剩余空间**。
// 13 列里有 7 列没写 width 时,大屏上那 7 列会把多出来的宽度全吃掉。

/** 从档位表里读出真实数值 —— 守卫不许手抄这些数(手抄的必然漂)。 */
function ladder(): Record<string, number> {
  const src = read('src/lib/adminColumnWidths.ts');
  const out: Record<string, number> = {};
  for (const m of src.matchAll(/^\s{2}(\w+):\s*(\d+),/gm)) out[m[1]] = Number(m[2]);   // COL.xxx
  for (const m of src.matchAll(/^export const (COL_\w+) = (\d+);/gm)) out[m[1]] = Number(m[2]);
  out['ops'] = -1; // 函数档,单独处理
  return out;
}

test('FP-12:充值订单表每一列都写了宽度,且都取自档位常量', () => {
  const src = code('src/app/admin/deposits/DepositsClient.tsx');
  const cols = regionFrom(src, 'const columns: ColumnsType<Order> = [', '\n  ];', 'FP-12 列定义');
  const titles = [...cols.matchAll(/title: '([^']+)'/g)].map((m) => m[1]);
  assert.ok(titles.length >= 13, `只解析出 ${titles.length} 列 —— 守卫在空转`);
  // 每个 `title:` 之后、下一个 `title:` 之前必须出现一次 width
  const chunks = cols.split(/(?=\{ title: '|title: '操作')/).filter((c) => /title: '/.test(c));
  for (const c of chunks) {
    const t = /title: '([^']+)'/.exec(c)![1];
    assert.match(c, /width: (COL\.\w+(\(\d+\))?|COL_NAME|COL_TEXT)/, `「${t}」列没写 width,或没走档位常量`);
  }
});

test('FP-12:`scroll.x` = 各列宽之和(两边用不同来源算,不许自证)', () => {
  // ⚠️ 这条断言的两边**来源不同**:左边数的是**列定义**里出现的档位,
  // 右边拆的是 `scroll.x` 那个表达式。共用一套取数的话错误会对称抵消、断言恒真
  // (首页那次逐字节守卫的教训)。
  const src = code('src/app/admin/deposits/DepositsClient.tsx');
  const L = ladder();
  const val = (tok: string) => {
    const f = /^COL\.ops\((\d+)\)$/.exec(tok);
    if (f) return Number(f[1]) * 70 + 20;
    const k = tok.startsWith('COL.') ? tok.slice(4) : tok;
    assert.ok(L[k] !== undefined && L[k] > 0, `档位表里没有 ${tok}`);
    return L[k];
  };

  // ① 左边:列定义里每一列的 width + 展开列的 columnWidth
  const cols = regionFrom(src, 'const columns: ColumnsType<Order> = [', '\n  ];', 'FP-12 列定义');
  const colTokens = [...cols.matchAll(/width: (COL\.\w+\(\d+\)|COL\.\w+|COL_NAME|COL_TEXT)/g)].map((m) => m[1]);
  assert.ok(colTokens.length >= 13, `列宽只解析出 ${colTokens.length} 个 —— 空转`);
  const expand = /columnWidth: (COL\.\w+)/.exec(src);
  assert.ok(expand, '展开列没给显式宽度 —— antd 会自己塞一个,而 scroll.x 里没算它');
  const fromColumns = colTokens.reduce((a, t) => a + val(t), 0) + val(expand![1]);

  // ② 右边:`scroll.x` 那个常量表达式
  // ⚠️ 两段之间要有分隔符:直接相加会把 `…COL.datetime` 和 `const…` 粘成
  // `COL.datetimeconst`,正则照样匹配 —— 写这条守卫时当场撞到的。
  const expr = regionFrom(src, 'const DEPOSIT_TABLE_X_BASE =', ';', 'FP-12 scroll.x 表达式')
    + '\n' + regionFrom(src, 'const DEPOSIT_TABLE_X = ', ';', 'FP-12 scroll.x 组装');
  let fromExpr = 0;
  for (const m of expr.matchAll(/(COL\.\w+\(\d+\)|COL\.\w+|COL_NAME|COL_TEXT)(\s*\*\s*(\d+))?/g)) {
    fromExpr += val(m[1]) * (m[3] ? Number(m[3]) : 1);
  }
  assert.equal(fromExpr, fromColumns,
    `scroll.x(${fromExpr})与列宽之和(${fromColumns})不等 —— 大于会让 fixed 的操作列盖住左邻列,小于会挂无谓横滚条`);
});

test('FP-12:不许再用 `max-content`,操作列必须 fixed right', () => {
  const src = code('src/app/admin/deposits/DepositsClient.tsx');
  assert.doesNotMatch(src, /x: 'max-content'/, "`max-content` 让表格宽度不跟容器走 —— 同屏各页宽度当场不齐");
  assert.match(src, /scroll=\{\{ x: DEPOSIT_TABLE_X \}\}/, 'scroll.x 没走那个具名常量');
  const ops = regionFrom(src, "title: '操作', key: 'ops'", 'render:', 'FP-12 操作列');
  assert.match(ops, /fixed: 'right'/, '操作列没钉在右边 —— 横滚时运营每次操作都要先把表拖到最右');
  assert.match(ops, /width: COL\.ops\(/, '操作列宽度没走档位');
});

// ══════════════════════════════════════════════════════════════════════════
// FP-15 · 人工触发的入账不许在账本里冒充回调
// ══════════════════════════════════════════════════════════════════════════

test('FP-15:`via` 的联合类型只有一份,且含 requery / manual', () => {
  const spec = code('src/lib/sgpaySpec.ts');
  assert.match(spec, /export type DepositArrivalVia = .*'requery'/, '联合类型里没有 requery');
  assert.match(spec, /export type DepositArrivalVia = .*'manual'/, '联合类型里没有 manual');
  // **单源**:三处签名各写一遍的话,加一个成员要记得改三处,
  // 而漏掉的那处不报错,只会把新来源静默归进旧的那一档。
  for (const rel of ['src/lib/deposits.ts', 'src/lib/fiatAlerts.ts']) {
    assert.doesNotMatch(code(rel), /'webhook'\s*\|\s*'poll'\s*\|\s*'settlement'/,
      `${rel} 又把联合类型抄了一遍`);
    assert.match(code(rel), /DepositArrivalVia/, `${rel} 没引用单源类型`);
  }
});

test('FP-15:后台两个人工入账动作各自传自己的来源(不是 webhook)', () => {
  // 2026-09-19 T11:确认到账与反查的入账调用从路由搬进人工入账入口(`manualDepositRun.ts` / `manualDeposit.ts`),
  // 被扫的文件与片段随之改;断言意图不变:两个人工动作各自标自己的来源,谁也不许冒充回调。
  const route = code('src/app/api/admin/deposits/[id]/route.ts');
  const entry = code('src/lib/manualDeposit.ts');
  const run = code('src/lib/manualDepositRun.ts');
  for (const [name, src] of [['路由', route], ['入口', entry], ['执行层', run]] as const) {
    assert.doesNotMatch(src, /via: 'webhook'/, `${name}里的人工动作还在冒充回调 —— 事后查这笔为什么进来,答案会指向一个没发生过的回调`);
  }
  // 两个动作各钉一条(②⁷):合并成「文件里没有 webhook」的话,
  // 把其中一处改回去、另一处删掉,照样绿。
  const requery = regionFrom(entry, 'export async function requerySgpayDeposit(', null, 'FP-15 反查函数');
  assert.match(requery, /via: 'requery'/, '「向 SGPay 反查」没标成 requery');
  const manual = regionFrom(run, "if (p.source === 'fiat_confirm') {\n    done = await withTxRetry", '} else {', 'FP-15 手工入账分支');
  assert.match(manual, /via: 'manual'/, '「确认到账」没标成 manual');
});

test('FP-15:加成员不改任何资金行为 —— 只有 settlement 那一档决定对账状态', () => {
  // 这条是**反向**保护:新来源必须落在「否则」那一侧,与它们此前冒充的 webhook 同档。
  // 哪天有人给 requery 单独开一个对账分支,这里会红,提醒他先想清楚口径。
  const svc = code('src/lib/deposits.ts');
  const line = regionFrom(svc, "args.via === 'settlement'", '\n', 'FP-15 对账分支');
  assert.match(line, /'MATCHED' : 'NOT_REQUIRED'/, '对账状态的判定被改了 —— 那不是本批的范围');
});
