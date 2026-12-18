import { cookies } from 'next/headers';
import { resolveTenant } from '@/lib/tenant';
import { clientIp } from '@/lib/clientIp';
import { ipRateLimit } from '@/lib/rateLimit';
import { ACQ_DROP_KEYS, bumpAcqDrop, recordTouch } from '@/lib/acquisition';
import { PENDING_COOKIE, VISITOR_COOKIE, decodePending } from '@/lib/acquisitionSpec';
import { jsonOk, handleError } from '@/lib/api';

// 获客来源的**唯一**写入口(PRD 2026-08-02-acquisition-capture §3.8)。
//
// 判定与种 cookie 在 middleware(edge,零 IO);这里是真正落库的那一段,由玩家端 beacon 触发。
//
// ── 四条硬约束 ────────────────────────────────────────────────────────────
// ① **来源只信 cookie,不看 body**。请求体里什么都不收 —— 收了就等于开一个
//    「谁都能往渠道报表里灌任意来源」的面,而渠道数据将来是要拿来决定投放预算的。
// ② **租户按 Host 解析**,绝不从传参取(多租户铁律)。
// ③ **限流排在「确认有来源」之后**。绝大多数请求是「这次不是 touch」,
//    让它们也占额度的话,配额会被自己的空跑打光,真来源反而写不进去。
// ④ **一律回 200**。这是分析数据,任何失败对玩家都不是错误,不该在控制台里报红;
//    但**失败要计数**,否则「表里没数据」分不清是没人来还是一直在掉。

/** 同一 IP 每分钟最多写这么多条。清 cookie 换新访客的刷表手法,只能在这一层挡。 */
const PER_IP_PER_MIN = 30;

export async function POST(req: Request) {
  try {
    const jar = cookies();
    const pendingRaw = jar.get(PENDING_COOKIE)?.value;
    const visitorId = jar.get(VISITOR_COOKIE)?.value;

    // 没有待写来源 —— 绝大多数页面加载都走这里,**零数据库访问**。
    if (!pendingRaw || !visitorId) return jsonOk({ ok: false, reason: 'no-pending' });

    const touch = decodePending(pendingRaw);
    if (!touch) return clearAndOk({ ok: false, reason: 'bad-pending' });

    const rl = await ipRateLimit(req, 'acq', PER_IP_PER_MIN, 60_000);
    if (!rl.ok) {
      await bumpAcqDrop(ACQ_DROP_KEYS.rateLimited);
      return clearAndOk({ ok: false, reason: 'rate-limited' });
    }

    const tenant = await resolveTenant();
    if (!tenant) return clearAndOk({ ok: false, reason: 'no-tenant' });

    const result = await recordTouch({
      tenantId: tenant.id,
      visitorId,
      touch,
      // 只用来查一次国家,**查完即弃**:存了 IP 就是存了一份能直接定位到人的数据
      ip: clientIp(req.headers),
    });
    return clearAndOk({ ok: true, result });
  } catch (e) {
    return handleError(e);
  }
}

/**
 * 回包并**清掉一次性 cookie**。清是必须的:它只有 60 秒寿命,但在这 60 秒里
 * 每次导航都会再发一次 beacon —— 不清就会对同一次来源重复走一遍写入路径,
 * 靠去重兜住(结果对),但白白吃掉限流额度(真来源反而被挡)。
 */
function clearAndOk(data: unknown) {
  const res = jsonOk(data);
  res.cookies.set(PENDING_COOKIE, '', { path: '/', maxAge: 0 });
  return res;
}
