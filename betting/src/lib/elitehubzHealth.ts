import 'server-only';
import { ehSign, ehSortedQuery } from '@/integrations/elitehubz/spec';
import { EH_UA } from '@/integrations/elitehubz/client';
import { ELITEHUBZ_PROVIDER } from './providerGames';
import { ensureProviderIntegration, getProviderIntegration } from './providerIntegration';
import { evalHealthTransition, DOWN_THRESHOLD, httpFailureKind, type HealthState, type ProbeFailureKind } from './providerProbeSpec';
import { readProviderHealthOrEmpty, writeProviderHealth } from './providerHealthStore';
import { noteClockSkew } from './elitehubzClockSkew';

/**
 * EliteHubz **在线拨测**(供应商接入面 task-08,2026-09-04)。
 *
 * 盘点 #4:EliteHubz 此前只有每日一次的目录同步,对方挂了要等一天才有信号、而且信号只是「目录没同步」。
 * 这条每 60s 拨一次对方**签名只读**接口 `GET /api/sm/services/providers`(对方没有免签名状态页),
 * `Code=0` 才算在线 —— 只看 HTTP 200 不够:Cloudflare / 网关在对方进程死掉时也可能替它回 200
 * (与 cryptogame 同一判据)。
 *
 * ⚠️ **方法是接口的一部分,写注释不许省**(2026-09-05 task-19 实撞)。这里原来写着
 * **勘误(2026-09-05)**:原写「2026-08-17 staging 实测这三个只读接口 `/providers` `/allproviders` `/games` 都通」。
 * 那句话**没写方法**,而代码用的 POST 恰好是错的那一格,于是「实测通过」看起来给这段代码背了书。
 * 2026-09-05 用真凭据重测出来的矩阵(同一套签名 / 同一个 UA,只换方法与路径):
 *   · 实测 2026-09-05:`GET /api/sm/services/providers` 通(HTTP 200 · Code=0)
 *   · 实测 2026-09-05:`GET /api/sm/services/allproviders` 通(HTTP 200 · Code=0)
 *   · 实测 2026-09-05:`POST` 打上面两个只读接口一律 **405**
 *   · 实测 2026-09-05:`POST /api/sm/services/games` 通(目录同步在用),该接口反过来不收 GET
 * 守卫 `test/providerProbe.test.ts` 钉:本文件里凡出现「实测…通」的行必须同时写出 GET 或 POST。
 *
 * 状态机与 cryptogame 共用一份(`providerProbeSpec.evalHealthTransition`,连续 3 次失败判不可用、一次成功即恢复)。
 * **不经适配器**(`ehCall` 没有超时,拨测挂住会占满任务租约),照 task-06 探针的做法自己拼一次最小请求。
 * 返回摊平的 `HealthState` —— 那正是 `cronDegraded` 谓词读的形状。
 */

const PROBE_TIMEOUT_MS = 5_000;

function messageOf(e: unknown): string {
  if (e instanceof Error) {
    if (e.name === 'TimeoutError') return `${PROBE_TIMEOUT_MS / 1000} 秒内没有响应(超时)`;
    const cause = (e as { cause?: unknown }).cause;
    const causeMsg = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
    return causeMsg ? `${e.message}:${causeMsg}` : e.message;
  }
  return String(e);
}

/** 未接入(必填项没配齐)返回 null —— 不出站、不制造假告警;调度器分流已经先把关闭 / 总闸挡在外面。 */
export async function probeEliteHubzStatus(now = new Date()): Promise<HealthState | null> {
  await ensureProviderIntegration(ELITEHUBZ_PROVIDER);
  const integ = await getProviderIntegration(ELITEHUBZ_PROVIDER);
  if (!integ.configured) return null;

  let ok = false;
  let error: string | undefined;
  let errorKind: ProbeFailureKind = 'unknown';
  try {
    const apiUrl = integ.values.apiUrl.replace(/\/$/, '');
    const payload = { SiteCode: integ.values.siteCode };
    const ts = now.getTime().toString();
    // **GET**:签名仍按 `ehSortedQuery(payload)` 算、参数进 query string、body 置空 ——
    // 与 `client.ehCall` 对 GET 的处理逐条一致(那边是唯一跑通过的出站实现,别在这里另发明一套)。
    const sig = ehSign(ehSortedQuery(payload), ts, integ.values.apiKey);
    const qs = Object.entries(payload).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
    const res = await fetch(`${apiUrl}/api/sm/services/providers?${qs}`, {
      method: 'GET',
      headers: { 'X-Sign': sig, 'X-Ts': ts, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': EH_UA },
      cache: 'no-store',
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    // **时钟偏差搭这趟车**(T11 ④ / 裁决 D-48):量测此前只挂在两条**日频**出站上
    //(目录同步、拉注单),可能一天才量到一次 —— 而时钟超窗的表现是「对方全部回调失败」,
    // 与密钥配错、站点码配错完全同形,排查会一路查错方向。这条 60s 一次的拨测是天然
    // 最好的采样点。**排在解析信封之前**:对方回 500 / 非 JSON 的那些响应同样带 Date 头,
    // 而「对方在报错」与「两边时钟差了三分钟」恰恰是同一批故障里最需要分开的两件事。
    // 它自己兜异常、不改判定口径(阈值仍是 T10 定的那一个),量不到就什么都不做。
    // ⚠️ **不传 `now`**:`now` 是这一轮任务开始的时刻,而请求最长要 5 秒 —— 拿它当我方
    // 读数会给偏差加上一段等于请求耗时的系统性偏置,阈值恰好也是 5 秒,那会让这一行
    // 在网络稍慢时无缘无故地黄。量测取的是**拿到响应那一刻**的我方时钟(与 `ehCall` 一致)。
    await noteClockSkew(res.headers.get('date'), '在线拨测 GET /api/sm/services/providers');
    const text = await res.text();
    if (!res.ok) {
      error = `HTTP ${res.status}`;
      errorKind = httpFailureKind(res.status); // 4xx = 我方打错了,别报成「对方不可用」(task-19)
    } else {
      let env: { Code?: number; Message?: string };
      try {
        env = JSON.parse(text) as typeof env;
      } catch {
        env = {};
        error = `非 JSON 响应(HTTP ${res.status}):${text.slice(0, 80) || '<空>'}`;
        errorKind = 'theirSide'; // 200 却不是信封 = 网关/CF 替它答的
      }
      ok = env.Code === 0;
      if (!ok && !error) error = `Code=${env.Code ?? '—'}${env.Message ? ` ${env.Message}` : '(对方错误信息为空)'}`;
    }
  } catch (e) {
    error = messageOf(e);
    errorKind = 'theirSide'; // 超时 / 连不上 / DNS —— 请求根本没被对方拒绝,是通道或对方的问题
  }

  const prev = await readProviderHealthOrEmpty(ELITEHUBZ_PROVIDER);
  const t = evalHealthTransition(prev, ok, now, error, errorKind);
  await writeProviderHealth(ELITEHUBZ_PROVIDER, t.next);
  if (t.wentDown) {
    console.error(errorKind === 'ourRequest'
      ? `[elitehubz] ⚠️ 连续 ${DOWN_THRESHOLD} 次拨测被对方拒绝(${error})—— 4xx 是我方请求形状错(方法 / 路径 / 参数),不是对方故障;对方可不可用这条通道现在答不了,找研发`
      : `[elitehubz] ⚠️ 连续 ${DOWN_THRESHOLD} 次拨测失败(${error}),判定游戏方不可用 @ ${now.toISOString()} —— 玩家进不了 EliteHubz 各厅;钱包回调由对方发起、不经此通道`);
  }
  if (t.recovered) console.log(`[elitehubz] ✅ 游戏方恢复可用(不可用起点 ${prev.downSince})`);
  return t.next;
}
