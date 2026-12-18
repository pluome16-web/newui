// IP → 可比较的定宽键(**纯模块,无 IO**)。
//
// 为什么是十六进制字符串而不是数字:**定宽零填充下字典序 == 数值序**,btree 直接可用;
// IPv6 是 128 位,放不进 BigInt 的安全整数范围,用 numeric 又要额外的类型转换。
// v4 → 8 个十六进制字符,v6 → 32 个。两族**分开存、分开查**,永远不做跨族比较。
//
// 这条口径抽成纯模块的理由与 `cashbackPeriods.ts` / `upstreamCatalog.ts` 相同:
// 判定必须能被真实数据形状喂进去跑一遍 —— grep 源码证明不了一个符号此刻指的是什么。

export interface IpKey {
  family: 4 | 6;
  hex: string;
}

/** `::ffff:1.2.3.4` 本质就是 IPv4 —— 必须折成 v4 再判/再查,数据集里 v4 段存在 family=4。 */
function unmapV4(ip: string): string {
  const m = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(ip);
  return m ? m[1] : ip;
}

/**
 * 私网 / 环回 / 链路本地 / 保留段 —— 这些地址没有地理归属,一律判 null,不去查表。
 *
 * **必须先折叠 IPv4-mapped 写法**(2026-08-01 生产实测查出):`::ffff:192.168.0.114` 带冒号,
 * 走不到下面的点分十进制判定,会被当成公网地址。查询路径不受影响(`ipToKey` 先折过),
 * 但本函数是导出的、回填脚本直接用它分类 —— 表现为把内网访问的用户报成
 * 「有公网 IP 但查不到」,一个纯误导的统计口径。
 */
export function isNonPublicIp(ip: string): boolean {
  const v = unmapV4(ip.trim().toLowerCase());
  if (v === '::' || v === '::1') return true;
  // IPv6 唯一本地(fc00::/7)与链路本地(fe80::/10)
  if (/^f[cd]/.test(v) || /^fe[89ab]/.test(v)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)          // 链路本地(云元数据 169.254.169.254 在此)
    || (a === 100 && b >= 64 && b <= 127) // 运营商级 NAT
    || a >= 224;                          // 组播 / 保留
}

function v4Hex(ip: string): string | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (!m) return null;
  const parts = m.slice(1, 5).map(Number);
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return parts.map((n) => n.toString(16).padStart(2, '0')).join('');
}

function v6Hex(ip: string): string | null {
  const v = ip.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(v)) return null; // 允许点号:`::ffff:1.2.3.4` 的尾部要先折叠
  if ((v.match(/::/g) ?? []).length > 1) return null;

  // 末尾可能是 IPv4 写法(`::ffff:1.2.3.4` / `64:ff9b::1.2.3.4`),先折成两组十六进制。
  let head = v;
  const tail4 = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(v);
  if (tail4) {
    const h = v4Hex(tail4[1]);
    if (!h) return null;
    head = v.slice(0, tail4.index) + h.slice(0, 4) + ':' + h.slice(4);
  }

  const [left, right] = head.includes('::') ? head.split('::') : [head, null];
  const lg = left ? left.split(':').filter(Boolean) : [];
  const rg = right ? right.split(':').filter(Boolean) : [];
  if (right === null && lg.length !== 8) return null;      // 无 `::` 必须正好 8 组
  if (right !== null && lg.length + rg.length > 7) return null; // `::` 至少省掉 1 组
  const groups = right === null ? lg : [...lg, ...Array(8 - lg.length - rg.length).fill('0'), ...rg];
  if (groups.length !== 8) return null;
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => g.padStart(4, '0')).join('');
}

/**
 * 把 IP 转成查表用的键。**非法、私网、环回一律返回 null** —— 调用方据此直接放弃查表。
 */
export function ipToKey(ip: string): IpKey | null {
  const v = unmapV4(ip.trim().toLowerCase());
  if (!v || isNonPublicIp(v)) return null;
  if (v.includes(':')) {
    const hex = v6Hex(v);
    return hex ? { family: 6, hex } : null;
  }
  const hex = v4Hex(v);
  return hex ? { family: 4, hex } : null;
}

/** 数据集导入用:把 CSV 里的起止 IP 转成同族的一对键;跨族或非法则丢弃该行。 */
export function rangeToKeys(startIp: string, endIp: string): { family: 4 | 6; startHex: string; endHex: string } | null {
  // 导入时**不能**用 ipToKey —— 它会把私网段整段丢掉,而数据集里本来就含这些段,
  // 丢掉不影响正确性(查询侧同样短路),但族判定要独立于"是不是公网"。
  const parse = (ip: string): IpKey | null => {
    const v = unmapV4(ip.trim().toLowerCase());
    if (!v) return null;
    if (v.includes(':')) { const h = v6Hex(v); return h ? { family: 6, hex: h } : null; }
    const h = v4Hex(v); return h ? { family: 4, hex: h } : null;
  };
  const a = parse(startIp);
  const b = parse(endIp);
  if (!a || !b || a.family !== b.family) return null;
  if (a.hex > b.hex) return null; // 起点大于终点 = 数据集这一行坏了,丢弃
  return { family: a.family, startHex: a.hex, endHex: b.hex };
}
