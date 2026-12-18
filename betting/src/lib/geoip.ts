import 'server-only';
import { prisma } from './prisma';
import { ipToKey } from './geoIpKey';

// IP → 国家(唯一查询入口)。数据集是 DB-IP Lite Country(CC BY 4.0),
// 由 `scripts/geoip-import.ts` 导入 `GeoIpRange` 表 —— 不落盘、不进镜像,跟着数据库走。
//
// **全链路 fail-open**:解析不出来就返回 null,注册与登录照常成功。地理是增强,不是闸。
// 代价是它有一条完整的静默失效路径(数据集没导 → 全员 null → 市场分层因子等于没加),
// 所以「数据集导没导」必须有信号 —— 见 `geoDatasetStatus()` 与它的两个展示位。

/**
 * 查一个 IP 的国家码。私网/环回/非法/查不到 → `null`。
 *
 * 查询形状是**「取起点 ≤ 目标的最后一段,再验终点」**,不是 `start <= v AND end >= v`:
 * 后者 btree 只能用到前一半,最坏扫半张表,而这条查询在每次注册和登录的主路径上。
 */
export async function lookupCountry(ip: string | null | undefined): Promise<string | null> {
  if (!ip) return null;
  const key = ipToKey(ip);
  if (!key) return null;
  try {
    const rows = await prisma.$queryRaw<{ country: string; endHex: string }[]>`
      SELECT "country", "endHex" FROM "GeoIpRange"
       WHERE "family" = ${key.family} AND "startHex" <= ${key.hex}
       ORDER BY "startHex" DESC LIMIT 1
    `;
    const hit = rows[0];
    if (!hit || hit.endHex < key.hex) return null; // 落在两段之间的空洞里
    const c = hit.country.trim().toUpperCase();
    return /^[A-Z]{2}$/.test(c) ? c : null;
  } catch {
    // 表不存在 / 库不可用 —— 绝不能让注册登录失败。
    return null;
  }
}

/** 导入元数据落在 SystemState 的这一行(与 cryptogame 告警同一手法)。 */
export const GEOIP_IMPORTED_KEY = 'geoip:imported';

/** 超过这个天数就提醒重导 —— DB-IP 月度更新,给一个月的宽限。 */
const STALE_DAYS = 45;

export interface GeoDatasetStatus {
  rows: number;
  /** 没有导入过 = 这个功能对所有玩家静默不生效。 */
  loaded: boolean;
  /** 最近一次导入时间;老数据(导入脚本升级前)可能为 null。 */
  importedAt: string | null;
  /** 距上次导入的天数。 */
  ageDays: number | null;
  /** 该重导了 —— **陈旧比缺失更危险**:缺失看得出来(全空),陈旧看不出来(静默错判)。 */
  stale: boolean;
}

/**
 * 数据集状态(部署指南页与画像配置页共用**同一个**读侧,别各查各的)。
 *
 * 为什么必须有:忘了导入的表现是「每个人的国家都是空」→ 运营加的「市场分层」因子记无数据
 * → 不参与权重 → **因子等于没加,而配置页显示它好好在那儿**,全程零报错零提示。
 */
export async function geoDatasetStatus(): Promise<GeoDatasetStatus> {
  try {
    const [rows, meta] = await Promise.all([
      prisma.geoIpRange.count(),
      prisma.systemState.findUnique({ where: { key: GEOIP_IMPORTED_KEY } }),
    ]);
    let importedAt: string | null = null;
    try {
      const v = meta?.value ? (JSON.parse(meta.value) as { at?: string }) : null;
      importedAt = typeof v?.at === 'string' ? v.at : null;
    } catch { importedAt = null; }
    const ageDays = importedAt ? Math.floor((Date.now() - new Date(importedAt).getTime()) / 86_400_000) : null;
    return { rows, loaded: rows > 0, importedAt, ageDays, stale: ageDays != null && ageDays > STALE_DAYS };
  } catch {
    return { rows: 0, loaded: false, importedAt: null, ageDays: null, stale: false };
  }
}

/**
 * 注册时落归属地:**只在当前为空时写**(注册地只写一次,不该被出差/VPN 改掉)。
 * 任何异常都吞掉 —— 调用点在注册主路径上。
 */
export async function recordSignupCountry(userId: string, ip: string | null): Promise<string | null> {
  try {
    const country = await lookupCountry(ip);
    if (!country) return null;
    const r = await prisma.user.updateMany({ where: { id: userId, country: null }, data: { country } });
    // **如实返回**:已经有注册地时这次不写,就不能把解析结果当成"已生效"返回 ——
    // 调用方拿它去显示「你注册自 X」会说错话(实测:二次调用解析出 US,而库里仍是 TH)。
    return r.count > 0 ? country : null;
  } catch {
    return null;
  }
}

/**
 * 登录时落最近登录地:**先比后写**,国家没变就一次库也不写。
 *
 * 不是性能洁癖:`User` 在自托管的捕获之列,而登录路径对普通玩家本来**根本不写 User 表** ——
 * 无条件写 = 每次登录都新增一条上报事件,天天在发生。
 */
export async function recordLoginCountry(userId: string, ip: string | null): Promise<string | null> {
  try {
    const country = await lookupCountry(ip);
    if (!country) return null;
    const cur = await prisma.user.findUnique({ where: { id: userId }, select: { lastCountry: true } });
    if (cur?.lastCountry === country) return country; // 没变 → 不写
    await prisma.user.update({ where: { id: userId }, data: { lastCountry: country, lastCountryAt: new Date() } });
    return country;
  } catch {
    return null;
  }
}
