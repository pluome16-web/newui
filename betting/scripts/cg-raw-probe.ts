// 联调排障:直打对方接口,原样打印请求头/响应体(不经业务层的错误码翻译)。
// 用法:npx tsx scripts/cg-raw-probe.ts <path> '<json payload>'
//   例:npx tsx scripts/cg-raw-probe.ts /provider/game/launch '{"token":"x","gameCode":"cryptobaccarat","currency":"USD","lang":"zh","platform":"web"}'
import { cgApiBase, cgOutboundHeaders, cgConfigured, CRYPTOGAME_PROVIDER } from '../src/integrations/cryptogame/signing';
import { ensureProviderIntegration } from '../src/lib/providerIntegration';
import { NOT_CONFIGURED_HINT } from './cgProbeCommon';

async function main() {
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // cgApiBase / 加签的同步取值读的是进程内快照(D-07)
  if (!cgConfigured() || !cgApiBase()) throw new Error(NOT_CONFIGURED_HINT);
  const path = process.argv[2] || '/provider/game/launch';
  const payload = process.argv[3] ? JSON.parse(process.argv[3]) : {};
  const rawBody = JSON.stringify(payload);
  const headers = cgOutboundHeaders(path, rawBody);

  console.log(`POST ${cgApiBase()}${path}`);
  console.log('请求头:', JSON.stringify(
    Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, /sign/i.test(k) ? String(v).slice(0, 12) + '…' : v])),
    null, 2));
  console.log('请求体:', rawBody);

  const t0 = Date.now();
  try {
    const res = await fetch(`${cgApiBase()}${path}`, {
      method: 'POST', headers, body: rawBody, signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    console.log(`\n← HTTP ${res.status}(${Date.now() - t0}ms)`);
    console.log('响应体:', text);
  } catch (e) {
    console.log(`\n← 请求失败(${Date.now() - t0}ms):`, e instanceof Error ? e.message : String(e));
  }
}

main();
