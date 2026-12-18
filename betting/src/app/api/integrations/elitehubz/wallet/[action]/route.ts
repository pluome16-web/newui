import { NextResponse } from 'next/server';
import {
  ehSortedQuery, ehSortedQueryAltEncoding, ehSign, ehTsWithinWindow, ehVerifySign, EhAmountFormatError,
} from '@/integrations/elitehubz/spec';
import { recordContractDeviation } from '@/lib/providerContractDeviation';
import { ehApiKey, ehApiKeySecondary, ehConfigured } from '@/integrations/elitehubz/client';
import {
  ehAuth, ehBalance, ehDeduct, ehBetNSettle, ehWin, ehComplete, ehRefund, ehReopenRound,
  ehWallet, ehPromoWin, ehRefreshToken,
  EhWalletError, EhCode,
} from '@/integrations/elitehubz/wallet';
import { providerGamesAvailable } from '@/lib/deploymentMode';
import { ensureProviderIntegration } from '@/lib/providerIntegration';
import { ELITEHUBZ_PROVIDER } from '@/lib/providerGames';
import { recordUnsupported } from '@/lib/providerUnsupported';
import { recordInboundReject } from '@/lib/providerInboundReject';
import { ehAvailabilityRejectReason, ehHeaderRejectReason } from '@/lib/providerInboundRejectSpec';
import { clientIp } from '@/lib/clientIp';
import { ipAllowed } from '@/lib/clientIpSpec';
import { noteCallbackSourceIp } from '@/lib/elitehubzIpWatch';

/** 对方把「能力」编码在 Type 里(Reserve=10/12、Gift=7、Resettle=3)—— 计数要分得开,不能都并成 `deduct`。 */
function ehType(body: Record<string, unknown> | undefined): number | null {
  const t = Number(body?.Type);
  return Number.isFinite(t) ? t : null;
}

/**
 * 被拒的这一笔来自哪家游戏商、哪款游戏(2026-10-07,PO 定「用预留金方式的游戏商先下架」)。
 * 只取对方文档里的必填字段 `ProviderCode`,不从游戏码前缀去猜(理由见 `verbLabel`)。
 */
function ehWho(body: Record<string, unknown> | undefined): { vendor: unknown; gameCode: unknown } {
  return { vendor: body?.ProviderCode, gameCode: body?.GameCode };
}

// EliteHubz 无缝钱包回调面(对方文档 §2.3–2.12)。对方 POST 到
// {Callback URL}/{auth|balance|deduct|win|complete|…},HMAC 头 X-Sign / X-Ts。
//
// **平台级端点**:不走租户 Host 路由 —— 对方只认识平台一个回调地址,
// 租户从玩家身份反查(与 cryptogame 同形态,聚合网关的中心化实现)。
// **rawBody 原文验签,且在任何解析/校验之前**:样例 JSON 里存在参数表没有的字段
// (IsTest),先 zod 再验签会因剥键而必败 —— 这里干脆不用 zod,领域层自己取字段。
//
// HTTP 恒 200、业务结果在 Code 字段(对方回调错误码表都是业务码;非 200 可能触发对方重试风暴)。

export const dynamic = 'force-dynamic';

/** 仍不实现的动词:**逐个列名拒绝(906)+ 经 `recordUnsupported` 落计数**,绝不静默成功。
 *
 *  2026-09-06(T06):`refund` 与 `reopenround` 已实现并摘掉。
 *  2026-09-06(T07):`wallet` 与 `promowin` **也已实现并摘掉** —— 对方那两条**无锚入账**
 *  通道(没有前置下注就改余额)现在真的记账了,超阈的处置是「照常入账 + 冻住提现 +
 *  风控标记 + 告警 + 人工放行」(PRD §3.2),**不是拒收**:拒收等于把对方已经发出的钱
 *  变没,两边账目从此永久对不上。
 *  2026-09-06(T10):`refreshtoken` 实现并摘掉,**这个集合于是空了**。
 *
 *  ── ⚠️ 空集合不是「可以删了」,下面那条 default 分支更不是死代码 ──────────────
 *  两件事要分开看:
 *   · **`REJECTED_ACTIONS` 本身**此刻确实没有成员,`known` 恒为 false ——
 *     它只影响下面那行日志措辞(「演示批明确不做」 vs 「未知动词」)。留着是因为
 *     **接下一家 / 对方放出新动词时,第一步就是往这里加一个名字**:删掉它,下一个人
 *     只会在 switch 里随手 `default` 掉,而「明确不做」与「还没做」这两件事就再也分不开。
 *   · **default 分支照常可达**,而且是 EliteHubz 回调面唯一的兜底:对方打来任何一个
 *     switch 里没有的 action(打错路径、启用了我方没接的能力),都落在这里
 *     勘误(2026-09-15 T01 · 契约对照 K-03):原写「批量回调族」也落在这里 —— 与代码不符。批量五个地址是
 *     **两段路径**(`/batch/deduct` 等),进不了这个单段入口,原来直接是 404 网页、零计数。现由
 *     `wallet/batch/[action]/route.ts` 兜底,原样交给本入口、动作名为 `batch/<动词>`,于是**确实**落到这里
 *     → 906 + `recordUnsupported` 计数 + 服务状况页那一行。集合空了它一点没变 ——
 *     `default` 的触发条件是「不在 switch 里」,与这个集合无关。
 *     `e2e-elitehubz` ⑧ 用一个**永远不会实现**的未知动词钉住这条路仍然走得到。
 *
 *  ⚠️ **动词全接完不等于全收**:退款族里的 `Type 11 Release reserve`(我方不做 Reserve 流)、
 *  `/wallet` 的非 15/16 Type、`/promowin` 的非 14 Type 仍然回 906 并落计数 ——
 *  它们编码在 `Type` 字段里,由领域层抛 906、路由 catch 段记账
 *  (见下方 `recordUnsupported(…, ehType(body))`)。 */
const REJECTED_ACTIONS = new Set<string>([]);

function ehLog(action: string, ip: string | null, outcome: string) {
  // 入站留痕:外部对接边界必须有我方独立证据(cg 同款;联调排障靠它)
  console.log(`[elitehubz] ← ${action} ip=${ip ?? '?'} ${outcome}`);
}

// 取来源 IP 与白名单判定都走共享实现(2026-09-05 收编)。
// 此前这两样在本文件里**各写了一份**,于是:
//  ① 逃过了「取 IP 必须调共享实现」那条守卫(它当时钉的是一张写死的文件名单);
//  ② 那份私有实现取 XFF 最右项,而 Fly 追加在最右的是**我方自己的公网地址** ——
//     实测演示站四次探针全部把来源记成 137.66.5.186。清单一旦配上就永远比不中,
//     表现是对方全部回调被拒、玩家侧所有三方下注失败(fail-closed 静默锁死)。
// `trustForwarded: true` 与 cryptogame 同口径:这道闸是挡误连的减噪层,主闸是 HMAC 签名。

/** 信封 + 响应签名。对方文档写"request and response 都带 X-Sign",但其 API 响应实测不带 ——
 *  响应方向的算法没有任何样例(清单 5 在问)。这里按最字面的猜测实现:摊平整个信封、新取时戳。
 *  若联调发现对方校验失败,第一个调整点就是这里(清单 5 的 a–d 四个变量)。 */
function envelope(code: number, message: string, value: unknown) {
  const body = { Code: code, Message: message, Value: value ?? null };
  const ts = Date.now().toString();
  const res = NextResponse.json(body, { status: 200 });
  res.headers.set('X-Sign', ehSign(ehSortedQuery(body), ts, ehApiKey()));
  res.headers.set('X-Ts', ts);
  return res;
}

export async function POST(req: Request, { params }: { params: { action: string } }) {
  const action = params.action.toLowerCase();
  const ip = clientIp(req.headers, { trustForwarded: true });

  // 快照先就位:ehConfigured() 与响应/验签用的密钥都是同步取的,进程刚起时没有快照会把第一笔回调误拒一次(D-07)
  await ensureProviderIntegration(ELITEHUBZ_PROVIDER);
  // ── 进门之前的每一条拒绝都经 `recordInboundReject` 落计数 + 节流告警(2026-09-15 T01 · 盘点 #14)──
  // 此前这些分支只有 `ehLog` 一行(Fly 上不留):对方回调主机时钟一偏、出口 IP 一换,全部回调被拒,
  // 唯一信号是玩家投诉。`ehLog` 保留(入站留痕,联调排障靠它),计数与告警由记录点承担。
  // **回对方的码一个都没改**;记录点自己绝不抛(记不下来也不许把拒绝变成 500)。
  if (!providerGamesAvailable() || !ehConfigured()) {
    ehLog(action, ip, '拒:实例未启用三方游戏或 EliteHubz 未配置');
    await recordInboundReject(ELITEHUBZ_PROVIDER, ehAvailabilityRejectReason(providerGamesAvailable()), { action, ip });
    return envelope(EhCode.ERROR, 'not_available', null);
  }
  if (!ipAllowed(ip, process.env.ELITEHUBZ_ALLOWED_IPS)) {
    ehLog(action, ip, `拒:IP 不在白名单(当前清单=${process.env.ELITEHUBZ_ALLOWED_IPS ?? '未配'})`);
    await recordInboundReject(ELITEHUBZ_PROVIDER, 'ip_forbidden', { action, ip });
    return envelope(EhCode.ERROR, 'ip_not_allowed', null);
  }

  // ── 验签:原文 → 时间戳窗口 → HMAC。任何解析失败都归 907 语义(对方同码不区分)──
  const sign = req.headers.get('x-sign') ?? '';
  const ts = req.headers.get('x-ts') ?? '';
  if (!sign || !ts || !ehTsWithinWindow(Number(ts), Date.now())) {
    ehLog(action, ip, `拒:签名头缺失或时间戳超窗(ts=${ts})`);
    // 回对方同为 907,计数按原因分开(缺头 vs 超窗的处置完全不同)
    await recordInboundReject(ELITEHUBZ_PROVIDER, ehHeaderRejectReason({ sign, ts }), { action, ip });
    return envelope(907, '', null);
  }
  const raw = await req.text();
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    ehLog(action, ip, '拒:body 不是 JSON');
    await recordInboundReject(ELITEHUBZ_PROVIDER, 'invalid_json', { action, ip });
    return envelope(EhCode.BAD_PARAMETER, 'invalid_json', null);
  }
  // 摊平的是原始 parse 结果 —— 未声明字段(IsTest 等)照样参与,与对方口径一致。
  // **双密钥(T10)**:主副任一通过即放行,判定单源 `ehVerifySign`(纯层,喂数据跑)。
  // 副密钥留空 = 只有一把,与改动之前完全一致;它只在换钥过渡期被填上。
  // **两种编码口径都认**(2026-09-15 T01 · 契约对照 K-04,D-258 ⑤ PO 拍板):先按现口径(JS 样例:空格 `%20`)算;
  // 不中再按「空格编 `+`、编码 `! ' ( ) *`」算一次(Go 样例实跑同口径)。同一把密钥,出站不动。
  // 第二种命中 = 对方服务端不是按 JS 样例签的:照常受理,另记契约偏离(节流告警),去函要带空格的签名向量。
  const primaryEncodingHit = ehVerifySign(ehSortedQuery(body), ts, sign, { primary: ehApiKey(), secondary: ehApiKeySecondary() });
  const altEncodingHit = primaryEncodingHit === null
    ? ehVerifySign(ehSortedQueryAltEncoding(body), ts, sign, { primary: ehApiKey(), secondary: ehApiKeySecondary() })
    : null;
  const keyHit = primaryEncodingHit ?? altEncodingHit;
  if (keyHit === null) {
    ehLog(action, ip, '拒:签名不符(主副两把都不通过)');
    await recordInboundReject(ELITEHUBZ_PROVIDER, 'signature_invalid', { action, ip });
    return envelope(907, '', null);
  }
  // 命中副密钥要留痕:换钥过渡期靠它判断「对方切完了没有」—— 不留的话,
  // 第三步「主副对调」与第四步「清副」只能靠猜时机,而清早了对方立刻全部 907。
  if (keyHit === 'secondary') ehLog(action, ip, '注:本次验签命中副密钥 —— 换钥过渡期中,对方已在用新钥');
  // 来源 IP **只在验签之后**记(T16):验签之前记 = 任何人随手一串伪造来源就能刷掉基线、刷满告警通道
  await noteCallbackSourceIp(ip);
  // 第二种编码口径命中:**只在验签通过之后**记(与来源 IP 同一条理由 —— 验签之前记,任何人都能刷)。
  // 主口径命中是每一笔正常回调,不计数(那会让每笔下注多两次写库)。
  if (altEncodingHit !== null) {
    ehLog(action, ip, '注:验签按第二种编码口径(空格编 +)才对上 —— 已照常受理,记入契约偏离');
    await recordContractDeviation(ELITEHUBZ_PROVIDER, 'sign_alt_encoding', { action });
  }

  // 生产环境收到测试交易 = 环境串了,必须有人立刻知道(用户 2026-08-17 拍板的分环境口径;
  // 演示/联调环境接受 —— staging 会不会带 IsTest 在等答复,清单 32c)
  if (body.IsTest === true && process.env.NODE_ENV === 'production' && process.env.ELITEHUBZ_ACCEPT_TEST_TX !== '1') {
    ehLog(action, ip, '⚠️ 拒:生产环境收到 IsTest=true 的交易 —— 疑似对方环境配置串了,需人工介入');
    await recordInboundReject(ELITEHUBZ_PROVIDER, 'test_tx_in_production', { action, ip });
    return envelope(EhCode.BAD_PARAMETER, 'test_transaction_rejected', null);
  }

  try {
    switch (action) {
      case 'auth':    return envelope(EhCode.OK, '', await ehAuth(body));
      case 'balance': return envelope(EhCode.OK, '', await ehBalance(body));
      case 'deduct': { const r = await ehDeduct(body); return envelope(r.code, '', r.value); }
      // 一次回调完成下注 + 派彩(对方 §2.18,Type 19;2026-09-15 T07 · 契约对照 K-02)。
      // 此前没有这个分支,落到 default 回 906 —— 用这种发法的厂牌,玩家第一注就失败。
      // 批量两段地址没有 BetNSettle(文档没有批量版),兜底入口不加。
      case 'betnsettle': { const r = await ehBetNSettle(body); return envelope(r.code, '', r.value); }
      case 'win':     { const r = await ehWin(body);    return envelope(r.code, '', r.value); }
      case 'complete': { const r = await ehComplete(body); return envelope(r.code, '', r.value); }
      case 'refund': { const r = await ehRefund(body); return envelope(r.code, '', r.value); }
      case 'reopenround': { const r = await ehReopenRound(body); return envelope(r.code, '', r.value); }
      // 无锚入账两条(T07)。**闸在领域层**,路由这里只分发 —— 分成两个 case 是因为
      // 方向的表达方式不同:`/wallet` 由 Type 表达(15 扣 / 16 加),`/promowin` 由金额符号表达。
      case 'wallet': { const r = await ehWallet(body); return envelope(r.code, '', r.value); }
      case 'promowin': { const r = await ehPromoWin(body); return envelope(r.code, '', r.value); }
      // 会话续期(T10)。**不动钱**:只签一枚新票 + 回一次当前余额 —— 所以这里没有资金闸,
      // 资金保护态的玩家照常换票,拦他的是下注那一步(T08 在 `ehDeduct` 里的那道)。
      // 在这里再加一道的形态是「两套判定迟早分叉」,而分叉的那一半没有任何报错。
      case 'refreshtoken': { const r = await ehRefreshToken(body); return envelope(r.code, '', r.value); }
      default: {
        // 未实现动词:906 UnsupportedAction(对方码表现成的)。
        //
        // **这条分支不会因为 `REJECTED_ACTIONS` 变空而失效**(T10 摘掉最后一个动词后核过):
        // 它的触发条件是「action 不在上面任何一个 case 里」,与那个集合无关。对方打错路径、
        // 启用我方没接的能力(Reserve 族;批量回调族经两段地址兜底入口转进来,动作名 `batch/<动词>`
        // —— 勘误(2026-09-15 T01 · K-03):原写批量直接落这里,而两段路径进不了本入口)都落在这里。集合只决定下面那行日志
        // 措辞里写「演示批明确不做」还是「未知动词」—— 今天恒为后者。
        //
        // **告警从这里走 `recordUnsupported`**(task-09,盘点 #5)。此前这里承诺的「拒 + 告警」
        // 里的告警**只是下面那行 `ehLog`** —— 不进 opsAlert、不进 SystemState、任何页面都不显示,
        // 而 Fly 上日志不留:对方开始用 Adjust / Reserve / PromoWin 的那天,零信号。
        // 下面那行 `ehLog` 保留的是**入站留痕**(每条分支都有,联调排障靠它),不是告警。
        const known = REJECTED_ACTIONS.has(action);
        await recordUnsupported(ELITEHUBZ_PROVIDER, action, undefined, ehWho(body));
        ehLog(action, ip, `拒:动词未实现(${known ? '演示批明确不做' : '未知动词'})—— 已记入未实现动词计数并告警`);
        return envelope(EhCode.UNSUPPORTED, `action_${action}_not_supported_yet`, null);
      }
    }
  } catch (e) {
    if (e instanceof EhWalletError) {
      // **906 也是「未实现动词」,只是它编码在 Type 字段里而不是 action 里**(task-09)。
      // 领域层三道 Type 闸(deduct≠1 / win≠2 / complete∉{5,6})拒的正是盘点点名的那几样:
      // Reserve/ReserveBet(10/12)、Gift(7)、Resettle(3)。它们与未知 action 是同一类事
      // —— 对方在用我方没实现的能力 —— 所以**必须进同一个计数**,否则这一行只数得到一半。
      // 只认 906:其余码是鉴权/参数/余额/超限这类**业务拒绝**,处置路径完全不同,
      // 混进来会让这一行说谎(运营照它去补能力,实际是对方参数错了)。
      if (e.code === EhCode.UNSUPPORTED) await recordUnsupported(ELITEHUBZ_PROVIDER, action, ehType(body), ehWho(body));
      ehLog(action, ip, `业务拒:${e.code} ${e.message}`);
      return envelope(e.code, e.message, e.value ?? null);
    }
    // 金额串认不出(超过 4 位小数 / 不是数字)= 参数错,**终态**(2026-09-15 T01 · 盘点 #31)。
    // 此前落到下面的 `-1 internal_error`:对方码表里 -1 是「我方出错」,它会一直重投同一个认不出的金额。
    if (e instanceof EhAmountFormatError) {
      ehLog(action, ip, `业务拒:${EhCode.BAD_PARAMETER} ${e.message}`);
      return envelope(EhCode.BAD_PARAMETER, 'amount_format_invalid', null);
    }
    ehLog(action, ip, `异常:${e instanceof Error ? e.message : String(e)}`);
    return envelope(EhCode.ERROR, 'internal_error', null);
  }
}
