import { describe, it } from 'node:test';
import assert from 'node:assert';
import { sgpaySign, sgpaySignMessage, sgpayVerify } from '../src/lib/sgpaySign';
import {
  parseRateScaled, fiatCentsToUsdCents, rateToFxSnapshot, cnyToCents, centsToCny,
  sgpayEnableErrors, amountWithinChannel, payFormOf, sanitizePayForm, isHttpsUrl,
  looksLikeImageUrl, nextPollDelayMs, midOk, normalizeMid, sgpayStatusOf,
  type SgpayChannelCfg,
} from '../src/lib/sgpaySpec';

// ── 签名:钉死文档公开示例(docs/法币充值/README.md §1,已逐字节验算)──────
// 示例密钥与 sign 是 SGPay 文档自带的公开示例值,不是真实凭据。
const DOC_KEY = '9a979c9975b056985cd7387604e7e23b';
const DOC_SIGN = 'N7QuBC5a1eOFqtxamA1vYbyPTsI=';
// 文档示例签名串对应的字段集(注意 notify_time=1 是文档原样 —— 示例 JSON 与签名串
// 在这个字段上互相矛盾,README §1 已记录;这里钉的是「算法能复现文档示例」)。
const DOC_DATA: Record<string, unknown> = {
  actual_amount: '100.00', amount: '100.00', created_time: 1745122142,
  deposit_time: 1745122200, fee: '4.50', mid: 21, no: 'D202504202090274764176358',
  notify_time: 1, order_no: 'CZ202542012093WFGI', orig_amount: '100.00',
  payer_name: '张友', status: 'succeeded',
};

describe('sgpaySign · 文档示例验算', () => {
  it('算出的 sign 与文档示例逐字节一致', () => {
    assert.equal(sgpaySign(DOC_DATA, DOC_KEY), DOC_SIGN);
  });
  it('验签通过(带 sign 字段的完整报文)', () => {
    assert.equal(sgpayVerify({ ...DOC_DATA, sign: DOC_SIGN }, DOC_KEY), true);
  });
  it('改任何签名内字段 → 验签失败(篡改防线)', () => {
    assert.equal(sgpayVerify({ ...DOC_DATA, actual_amount: '999.00', sign: DOC_SIGN }, DOC_KEY), false);
  });
  it('sign 缺失/错串 → false,不抛', () => {
    assert.equal(sgpayVerify(DOC_DATA, DOC_KEY), false);
    assert.equal(sgpayVerify({ ...DOC_DATA, sign: 'AAAA' }, DOC_KEY), false);
  });
  it('空值与 sign 不参与签名串;extra:null 被跳过', () => {
    const msg = sgpaySignMessage({ b: '', a: 1, sign: 'x', extra: null, c: 'v' });
    assert.equal(msg, 'a=1&c=v');
  });
  it('键按 ASCII 字典序排序', () => {
    assert.equal(sgpaySignMessage({ b: 2, a: 1, B: 3 }), 'B=3&a=1&b=2');
  });
});

// ── 换算:PRD §3.3 例值 ────────────────────────────────────────────────────
describe('sgpaySpec · 牌价与换算', () => {
  it('¥720.00 @7.20 → 10000 分;¥100.00 @7.20 → 1388 分(floor)', () => {
    assert.equal(fiatCentsToUsdCents(72000n, '7.20'), 10000n);
    assert.equal(fiatCentsToUsdCents(10000n, '7.20'), 1388n);
  });
  it('整数牌价 / 4 位小数牌价都收;5 位小数拒', () => {
    assert.equal(parseRateScaled('7'), 70000n);
    assert.equal(parseRateScaled('7.1234'), 71234n);
    assert.throws(() => parseRateScaled('7.12345'));
  });
  it('牌价 0 / 空 / 非法 → 抛(fail-closed,Q7)', () => {
    assert.throws(() => parseRateScaled('0'));
    assert.throws(() => parseRateScaled(''));
    assert.throws(() => parseRateScaled('7,2'));
  });
  it('fxRate 快照是牌价倒数(仅展示)', () => {
    assert.ok(Math.abs(rateToFxSnapshot('7.20') - 1 / 7.2) < 1e-9);
  });
  it('cnyToCents 拒 >2 位小数与 ≤0;centsToCny 两位小数往返', () => {
    assert.equal(cnyToCents('100.50'), 10050n);
    assert.throws(() => cnyToCents('100.505'));
    assert.throws(() => cnyToCents('0'));
    assert.equal(centsToCny(10050n), '100.50');
    assert.equal(centsToCny(72000n), '720.00');
  });
});

// ── 启用校验(§3.1)───────────────────────────────────────────────────────
const okChannel: SgpayChannelCfg = { code: 'alipay', name: '支付宝', enabled: true, minCny: '10.00', maxCny: '5000.00' };
const okInput = { apiBase: 'https://pay.example.com', mid: 'm1', hasApiKey: true, hasSignKey: true, rateCny: '7.20', channels: [okChannel] };

describe('sgpaySpec · 启用校验', () => {
  it('齐全 → 零错误', () => {
    assert.deepEqual(sgpayEnableErrors(okInput), []);
  });
  it('缺牌价 / 零通道 / 通道缺限额 → 各自点名', () => {
    assert.ok(sgpayEnableErrors({ ...okInput, rateCny: undefined }).some((e) => e.includes('牌价')));
    assert.ok(sgpayEnableErrors({ ...okInput, channels: [] }).some((e) => e.includes('至少')));
    assert.ok(sgpayEnableErrors({ ...okInput, channels: [{ ...okChannel, minCny: '' }] }).some((e) => e.includes('最小金额')));
  });
  it('mid 含冒号(会污染 externalId)→ 拒', () => {
    assert.ok(!midOk('a:b'));
    assert.ok(midOk('m_1-A'));
    assert.ok(sgpayEnableErrors({ ...okInput, mid: 'a:b' }).length > 0);
  });
  it('限额判定含边界;限额不合法的通道不放行', () => {
    assert.ok(amountWithinChannel(1000n, okChannel));
    assert.ok(!amountWithinChannel(999n, okChannel));
    assert.ok(!amountWithinChannel(500001n, okChannel));
    assert.ok(!amountWithinChannel(1000n, { ...okChannel, minCny: 'x' }));
  });
  it('mid 归一化:数字 21 与字符串 "21" 归一后相等(回调比对用)', () => {
    assert.equal(normalizeMid(21), normalizeMid(' 21 '));
  });
});

// ── 支付表单与协议白名单(§3.7)────────────────────────────────────────────
describe('sgpaySpec · 支付表单', () => {
  it('两种形态字段原样收;空串视为缺席', () => {
    const f = payFormOf({ url: 'https://a/b', cardNo: '622', qrCodeUrl: '', pay_amount: 100.5 });
    assert.equal(f.url, 'https://a/b');
    assert.equal(f.cardNo, '622');
    assert.equal(f.qrCodeUrl, undefined);
    assert.equal(f.payAmount, '100.5');
  });
  it('javascript:/data:/http: 一律被 sanitize 剥掉(单测钉协议白名单)', () => {
    // eslint-disable-next-line no-script-url
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://a/b']) {
      assert.equal(isHttpsUrl(bad), false, bad);
      const f = sanitizePayForm({ url: bad, qrCodeUrl: bad, cardNo: '1' });
      assert.equal(f.url, undefined, bad);
      assert.equal(f.qrCodeUrl, undefined, bad);
      assert.equal(f.cardNo, '1'); // 文本字段不动
    }
    assert.equal(sanitizePayForm({ url: 'https://ok/x' }).url, 'https://ok/x');
  });
  it('图片后缀判定只看 pathname,不看查询串', () => {
    assert.ok(looksLikeImageUrl('https://a/qr.png'));
    assert.ok(!looksLikeImageUrl('https://a/pay?img=qr.png'));
  });
});

// ── 轮询退避(§3.5)───────────────────────────────────────────────────────
describe('sgpaySpec · 轮询退避', () => {
  it('2 → 4 → 8 → 15 → 15 分钟封顶;无历史 = 2 分钟', () => {
    const m = 60 * 1000;
    assert.equal(nextPollDelayMs(null), 2 * m);
    assert.equal(nextPollDelayMs(2 * m), 4 * m);
    assert.equal(nextPollDelayMs(8 * m), 15 * m);
    assert.equal(nextPollDelayMs(15 * m), 15 * m);
  });
  it('订单状态只认三态', () => {
    assert.equal(sgpayStatusOf('succeeded'), 'succeeded');
    assert.equal(sgpayStatusOf('SUCCEEDED'), null);
    assert.equal(sgpayStatusOf(undefined), null);
  });
});
