// SGPay 签名(纯:零 IO、零 server-only;用 node:crypto,因此**不许被客户端组件引用**,
// clientBundleSafety 守卫扫着)。算法已按文档示例逐字节验算(docs/法币充值/README.md §1):
// 非空参数(值为空串/null 不参与,`sign` 自身不参与)按参数名 ASCII 字典序拼
// `k=v&k=v`,HMAC-SHA1 + Base64。

import crypto from 'node:crypto';

/** 拼签名串。值原样 String()(中文即 UTF-8 字节,不做 URL 编码)。 */
export function sgpaySignMessage(data: Record<string, unknown>): string {
  return Object.keys(data)
    .filter((k) => k !== 'sign')
    .filter((k) => {
      const v = data[k];
      return v !== '' && v !== null && v !== undefined;
    })
    .sort()
    .map((k) => `${k}=${String(data[k])}`)
    .join('&');
}

export function sgpaySign(data: Record<string, unknown>, secretKey: string): string {
  return crypto.createHmac('sha1', secretKey).update(sgpaySignMessage(data), 'utf8').digest('base64');
}

/**
 * 验签,**常数时间比较**(PRD §3.4·3)。回调端点无认证 —— 逐字节测时序可以
 * 探出服务器对该报文的正确 HMAC,凑齐即伪造合法签名,全程不需要密钥。
 * 这不是「HMAC 时序难利用」的那种(那说的是密钥恢复),是标准 MAC 验证时序攻击。
 */
export function sgpayVerify(data: Record<string, unknown>, secretKey: string): boolean {
  const presented = typeof data.sign === 'string' ? data.sign : '';
  if (!presented) return false;
  const expected = sgpaySign(data, secretKey);
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
