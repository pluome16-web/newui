import { NextResponse } from 'next/server';
import { resolveTenant } from '@/lib/tenant';
import { persistentRateLimit } from '@/lib/rateLimit';
import { writeAudit } from '@/lib/audit';
import {
  dataApiSecret, verifySignature, parseRequest, runSupportDataQuery,
  TENANT_RATE_PER_MIN, USER_RATE_PER_MIN,
  type DataApiDenial,
} from '@/lib/supportDataApi';

/**
 * AI 客服业务数据接口(PRD `docs/prd/2026-08-10-support-data-api.md`)。
 * ai-support 带签名来查玩家的余额 / 充值 / 提现 / 投注,AI 据此回答账户类问题。
 *
 * ── 这条路由永远只读 ────────────────────────────────────────────────────────
 * 它是我方**唯一**一个能读任意玩家资金数据的对外入口。只读不是洁癖:
 * 一旦它同时能写,一把泄露的密钥就从「看到数据」升级成「改动资金」。
 * `test/supportDataApi.test.ts` 有源码守卫钉住本文件与服务层不出现写操作动词。
 *
 * ── 四道闸 ──────────────────────────────────────────────────────────────────
 * ① 只读(结构性)· ② 租户按 **Host** 解析,密钥取该租户的 —— `tenantId` 绝不从
 * 请求体取,A 租户的密钥打到 B 租户域名验签直接不过 · ③ userId 双作用域
 * (tenantId + userId)· ④ 限流。
 *
 * ── 为什么"未配置"返 403 而不是 404 ────────────────────────────────────────
 * 协议里 **404 专指"查无此人"**。未配置的租户返 404,ai-support 会把它理解成
 *「这个用户不存在」,运营点"测试连接"看到的是一句完全误导的话。403 与验签失败同码,
 * 顺带不泄露"这个租户配没配"。
 */

// 协议错误码:reason 只进审计,不进响应体(不给扫描者任何区分信息)。
const DENIAL_HTTP: Record<DataApiDenial, number> = {
  bad_request: 400,
  not_configured: 403,
  bad_signature: 403,
  tenant_inactive: 403,
  user_not_found: 404,
};

const DENIAL_BODY: Record<DataApiDenial, string> = {
  bad_request: 'bad_request',
  not_configured: 'forbidden',
  bad_signature: 'forbidden',
  tenant_inactive: 'forbidden',
  user_not_found: 'user_not_found',
};

/**
 * 异常才记审计,成功不记。
 *
 * 这是高频读路径(一次 AI 对话可能查 2-3 次),逐笔写审计会把审计表冲成流水表,
 * 真正该被看见的操作反而被淹没 —— 对方那边已经记了 `ai.data_query`。
 * 我方只记**安全事件**,并且**同租户同类每小时最多一条**:
 * 不限频的话,外部扫描一样能把审计表刷爆(那等于换个姿势达到同样的淹没效果)。
 */
async function auditDenial(tenantId: string | null, denial: DataApiDenial) {
  const bucket = `support-data-denial:${tenantId ?? 'unknown'}:${denial}`;
  if (!(await persistentRateLimit(bucket, 1, 3_600_000)).ok) return;
  try {
    await writeAudit({
      tenantId,
      actorLabel: 'ai-support',
      action: 'support.data_denied',
      targetType: 'tenant',
      targetId: tenantId ?? '-',
      metadata: { reason: denial },
    });
  } catch {
    // 审计写失败绝不能把正常的拒绝变成 500 —— 那会让扫描者从状态码看出内部异常。
  }
}

function deny(denial: DataApiDenial, tenantId: string | null): NextResponse {
  void auditDenial(tenantId, denial);
  return NextResponse.json({ error: DENIAL_BODY[denial] }, { status: DENIAL_HTTP[denial] });
}

/**
 * 入口按钮的 origin —— **用本次请求到达我方所用的 Host**(甲方案,用户 2026-08-12 定)。
 *
 * 对方拿租户在 ai-support 后台填的「数据接口地址」来调我们,而他们的域名闸里
 * 明确写了「本接口地址的 origin」也算已登记 —— **按构造必然合规**,零配置、不会漂移。
 *
 * 两条落地口径:
 * · **host 与 `resolveTenant()` 同源**(都读 `host` 头)。租户解析在生产上本来就依赖
 *   反代把它传对,origin 复用它,不另读 `x-forwarded-host` —— 不制造第二个真相。
 * · **proto 缺头时生产兜 https**。两种兜错的后果不对称:兜成 http → 对方三道闸
 *   整条丢弃、按钮永远不出现且零报错;兜成 https 而实际是 http,只可能发生在
 *   没有 TLS 的部署上,而那种部署本来就过不了对方「生产必须 https」这道门。
 */
function requestOrigin(req: Request): string {
  const host = req.headers.get('host') ?? '';
  const fwd = req.headers.get('x-forwarded-proto');
  const proto = fwd ? fwd.split(',')[0].trim() : (process.env.NODE_ENV === 'production' ? 'https' : 'http');
  return `${proto}://${host}`;
}

export async function POST(req: Request): Promise<NextResponse> {
  // **原文字节**:先 text() 再自行 parse。parse 后 re-stringify 会让键序/空白变化,
  // 签名立刻废掉(cryptogame 那条纪律原样适用)。
  const rawBody = await req.text();

  const tenant = await resolveTenant();
  if (!tenant) return deny('not_configured', null);

  // ── 限流:数字直接由**对方声明的容量**推导,不是拍脑袋 ────────────────────
  //
  // 公式只有一条:**峰值 = 对方每分钟消息上限 × 单条消息最多触发的查询次数**。
  // 具体数字与出处见 `supportDataApi.ts` 的 `UPSTREAM_PEAK_PER_MIN`(那里逐项写了
  // 从对方哪个文件哪个常量数出来的)。当前:租户 540、玩家 270,各留 1.5 倍余量。
  //
  // 阈值定小了的表现是最难查的一类:**高峰期我方返 429 → AI 对账户类问题一律说
  // 「查不到」并转人工**,而平峰期一切正常 —— 看起来像「AI 时好时坏」,
  // 且两边后台都不报警(我方审计按小时限频、对方只看到非 2xx)。
  // 这个功能的全部意义就是别让 AI 说「查不到」,所以宁可放宽也不能误杀。
  //
  // 它防的是「对方失控循环拉数据」,不是防正常流量。
  // **两个因子任一变化就要跟着调**(对方 2026-08-12 回执里已约定互相通知)——
  // `test/supportDataApi.test.ts` 有守卫把阈值与「≥ 对方峰值」的关系钉住。
  if (!(await persistentRateLimit(`support-data:${tenant.id}`, TENANT_RATE_PER_MIN, 60_000)).ok) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }

  const secret = dataApiSecret(tenant);
  if (!secret) return deny('not_configured', tenant.id);

  const okSig = verifySignature({
    header: req.headers.get('x-aisupport-signature'),
    rawBody,
    secret,
    now: Date.now(),
  });
  if (!okSig) return deny('bad_signature', tenant.id);

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return deny('bad_request', tenant.id);
  }

  const parsed = parseRequest(parsedJson);
  if (!parsed) return deny('bad_request', tenant.id);

  // 按玩家再限一层(纵深防御)。**必须放在验签之后**:放前面的话,任何人都能拿
  // 一个伪造请求去消耗某个玩家的配额,把针对性拒服变成免费操作。
  // ping 没有 userId,不参与这层。
  if (parsed.userId && !(await persistentRateLimit(`support-data-user:${tenant.id}:${parsed.userId}`, USER_RATE_PER_MIN, 60_000)).ok) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 });
  }

  const result = await runSupportDataQuery(tenant, parsed, requestOrigin(req));
  if (!result.ok) return deny(result.denial, tenant.id);

  return NextResponse.json(result.body);
}
