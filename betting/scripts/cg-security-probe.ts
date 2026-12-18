// 验收用例 #12:对方**入站鉴权**三码 —— 错误签名 1003 / 旧时间戳·重放 nonce 1004。
//
// 方向说明(别搞反):本脚本验的是**对方拒不拒我方的坏请求**。我方自己的入站三码
// (`cgVerifyInbound` + `cgIpAllowed`)另有单测,且 1009 今日已实测(非清单来源被拒)。
//
// **1009 不在本脚本内**:它要求从「不在对方白名单的 IP」发起,而我方出口 IP 恰恰在白名单里 ——
// 从这台机器构造不出来。真要验须换一台机器或请对方临时摘白名单,属对方侧动作,已在报告中标出。
//
// 用法:npx tsx scripts/cg-security-probe.ts
import crypto from 'node:crypto';
import { cgApiBase, cgConfigured, cgOperatorId, cgOutboundHeaders, CRYPTOGAME_PROVIDER } from '../src/integrations/cryptogame/signing';
import { ensureProviderIntegration } from '../src/lib/providerIntegration';
import { NOT_CONFIGURED_HINT } from './cgProbeCommon';

let pass = 0, fail = 0;
const ok = (m: string) => { pass++; console.log('  ✓', m); };
const bad = (m: string) => { fail++; console.log('  ✗', m); };

const PATH = '/provider/game/list'; // 只读接口,失败也无副作用
const BODY = JSON.stringify({});

async function post(headers: Record<string, string>): Promise<{ code?: number; message?: string }> {
  const res = await fetch(`${cgApiBase()}${PATH}`, { method: 'POST', headers, body: BODY, signal: AbortSignal.timeout(10_000) });
  return (await res.json().catch(() => ({}))) as { code?: number; message?: string };
}

/** 断言:期望被拒,且业务码等于 want。**返回 code 0 是最坏结果** —— 说明鉴权形同虚设。 */
function expectCode(label: string, got: { code?: number; message?: string }, want: number) {
  if (got.code === want) ok(`${label} → ${want}(${got.message ?? ''})`);
  else if (got.code === 0) bad(`${label} → **放行了**(code 0)—— 对方鉴权未生效,属安全缺陷`);
  else bad(`${label} → 期望 ${want},实收 ${got.code}(${got.message ?? ''})`);
}

async function main() {
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 同步取值读的是进程内快照,进程刚起时为空(D-07)
  if (!cgConfigured() || !cgApiBase()) throw new Error(NOT_CONFIGURED_HINT);
  console.log(`── 对方入站鉴权三码(验收 #12)──\n基址 ${cgApiBase()} · operator ${cgOperatorId()}\n`);

  // ① 基线:正常签名必须通过 —— 没有这条,后面三个"被拒"可能只是接口本身坏了
  console.log('① 基线(正常签名应通过)');
  const base = await post(cgOutboundHeaders(PATH, BODY));
  if (base.code === 0) ok('正常请求 → code 0');
  else { bad(`正常请求未通过(code ${base.code})—— 后续用例无意义,先排查环境`); process.exitCode = 1; return; }

  // ② 错误签名 → 1003
  console.log('\n② 错误签名');
  const h2 = cgOutboundHeaders(PATH, BODY);
  expectCode('篡改 X-Sign', await post({ ...h2, 'X-Sign': 'deadbeef'.repeat(8) }), 1003);

  // ③ 旧时间戳 → 1004(取 10 分钟前,远超对方时间窗)
  console.log('\n③ 旧时间戳');
  const old = String(Date.now() - 10 * 60_000);
  const h3 = cgOutboundHeaders(PATH, BODY);
  // 用旧时间戳**重新签名**:否则会先撞 1003,验不到时间窗那道闸
  const { cgSign } = await import('../src/integrations/cryptogame/signing');
  expectCode('时间戳回拨 10 分钟', await post({ ...h3, 'X-Timestamp': old, 'X-Sign': cgSign('POST', PATH, BODY, old, h3['X-Nonce']) }), 1004);

  // ④ 重放 nonce → 1004(同一 nonce+时间戳+签名连发两次,第二次应被拒)
  console.log('\n④ 重放 nonce');
  const ts = String(Date.now());
  const nonce = crypto.randomBytes(16).toString('hex');
  const replay = {
    'Content-Type': 'application/json', 'X-Operator-Id': cgOperatorId(),
    'X-Timestamp': ts, 'X-Nonce': nonce, 'X-Sign': cgSign('POST', PATH, BODY, ts, nonce),
  };
  const first = await post(replay);
  if (first.code === 0) ok('首次发送 → code 0');
  else bad(`首次发送就被拒(code ${first.code})—— 重放用例无法成立`);
  expectCode('同一 nonce 二次发送', await post(replay), 1004);

  console.log(`\n${fail === 0 ? '✅' : '❌'} ${pass} 通过 / ${fail} 失败`);
  console.log('提示:1009(非白名单 IP)本机构造不出 —— 我方出口 IP 在对方白名单内,需换机器或请对方临时摘除。');
  if (fail > 0) process.exitCode = 1;
}

main();
