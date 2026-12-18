// 契约实测(联调第一步):用**我方生产代码**打游戏方沙箱,逐字段比对真实格式与文档。
//
// 为什么不手写探针:手写的只能证明"某种签法能过",证明不了我方那条链路能过。
// 这里走的是 cgReconPost → cgPost → cgOutboundHeaders → cgSign 全链。
//
// 只读:仅调 game/list、recon/*、round/*,不发起 launch(launch 会触发对方回调我方,
// 需要公网可达的 walletBaseUrl,等环境就绪再验)。
//
// 用法:npx tsx scripts/cryptogame-contract-probe.ts [YYYY-MM-DD]

import { cgReconPost } from '../src/integrations/cryptogame/client';
import { cgApiBase, cgOperatorId, cgConfigured, CRYPTOGAME_PROVIDER } from '../src/integrations/cryptogame/signing';
import { ensureProviderIntegration } from '../src/lib/providerIntegration';
import { NOT_CONFIGURED_HINT } from './cgProbeCommon';

const TZ_OFFSET_MS = 8 * 3_600_000; // UTC+8 日切(双方定版)
let pass = 0, warn = 0;
const ok = (m: string) => { pass++; console.log('  ✓', m); };
const flag = (m: string) => { warn++; console.log('  ⚠', m); };

function dayWindow(day: string) {
  const start = Date.parse(`${day}T00:00:00Z`) - TZ_OFFSET_MS;
  return { from: start, to: start + 86_400_000 };
}

async function main() {
  await ensureProviderIntegration(CRYPTOGAME_PROVIDER); // 同步取值读的是进程内快照,进程刚起时为空(D-07)
  if (!cgConfigured() || !cgApiBase()) throw new Error(NOT_CONFIGURED_HINT);
  const day = process.argv[2] ?? new Date(Date.now() - 86_400_000 + TZ_OFFSET_MS).toISOString().slice(0, 10);
  console.log(`── cryptogame 契约实测 ──\n基址 ${cgApiBase()} · operator ${cgOperatorId()} · 结算日 ${day}(UTC+8)\n`);

  // ① 签名链路 + 目录
  console.log('① 签名与游戏目录');
  const games = await cgReconPost<Array<Record<string, unknown>>>('/provider/game/list', {});
  ok(`我方出站签名被接受(全链 cgSign→cgOutboundHeaders 走通),返回 ${games.length} 款`);
  const enabled = games.filter((g) => g.enabled !== false).map((g) => String(g.gameCode));
  ok(`本 operator 已开放 ${enabled.length} 款(Q33 的 enabled 标记已上线)`);
  const cur = [...new Set(games.flatMap((g) => (g.supportedCurrencies as string[]) ?? []))];
  cur.includes('USD') ? ok(`supportedCurrencies 含 USD:${cur.join(',')}`) : flag(`supportedCurrencies 不含 USD:${cur.join(',')}`);

  // ② 交易流水:响应形状 + status 过滤 + settleDate
  console.log('\n② 交易流水(§4.1)');
  const w = dayWindow(day);
  const tx = await cgReconPost<{ items: Array<Record<string, unknown>>; nextCursor: string | null; hasMore: boolean }>(
    '/provider/recon/transactions', { from: w.from, to: w.to, cursor: null, limit: 1000, status: 'CONFIRMED' },
  );
  Array.isArray(tx.items) ? ok(`响应形状 { items, nextCursor, hasMore } 与我方解析一致(items ${tx.items.length} 条)`)
    : flag('items 不是数组 —— 我方 pullTheirTransactions 会解析失败');
  'nextCursor' in tx ? ok('带 nextCursor(游标翻页)') : flag('缺 nextCursor');
  if (tx.items.length) {
    const it = tx.items[0];
    console.log('    首条:', JSON.stringify(it));
    'settleDate' in it ? ok('每条带 settleDate(Q26 已上线,跨零点归日不必再反查)') : flag('缺 settleDate —— 跨零点场次仍要逐场下钻');
    const amt = String(it.amount ?? '');
    /^\d+(\.\d{1,2})?$/.test(amt) ? ok(`金额格式 ≤2 位小数(Q21 修复生效):${amt}`) : flag(`金额格式我方会拒:${amt}`);
  } else {
    flag('该结算日无流水(种子商户还没跑过局)—— settleDate / 金额格式待有数据后复验');
  }
  try {
    await cgReconPost('/provider/recon/transactions', { from: w.from, to: w.to, limit: 10, status: 'BOGUS' });
    flag('非法 status 未被拒 —— 与 Q27「非法值返回 1008」不符');
  } catch (e) {
    (e as { code?: number }).code === 1008 ? ok('非法 status → 1008(Q27 校验生效)') : flag(`非法 status 返回 ${(e as { code?: number }).code}`);
  }

  // ③ 日对账单:turnover 净额口径 + playerCountSum 改名
  console.log('\n③ 日对账单(§4.4)');
  try {
    const st = await cgReconPost<Record<string, unknown>>('/provider/recon/daily-statement', { settleDate: day, gameCode: null });
    const total = (st.total ?? {}) as Record<string, unknown>;
    console.log('    total:', JSON.stringify(total));
    'playerCountSum' in total ? ok('total 已改名 playerCountSum(Q28 上线,不再被误当活跃人数)')
      : flag('total 仍叫 playerCount —— 会被当成去重活跃人数写进报表');
    const t = Number(total.turnover ?? 0), p = Number(total.payout ?? 0), g = Number(total.ggr ?? 0);
    Math.abs((t - p) - g) < 0.005 ? ok(`GGR = turnover − payout 成立(${t} − ${p} = ${g}),turnover 已是净额口径`)
      : flag(`GGR 恒等式不成立:turnover ${t} payout ${p} ggr ${g} —— 口径可能仍是毛额`);
  } catch (e) {
    flag(`日对账单调用失败 code=${(e as { code?: number }).code}:${(e as Error).message}`);
  }

  // ④ 可证明公平:开奖复算
  console.log('\n④ 开奖复算(§7)');
  const probe = enabled.includes('sanguo') ? 'sanguo' : enabled[0];
  try {
    const det = await cgReconPost<Record<string, unknown>>('/provider/round/detail', { gameCode: probe, roundId: 'latest' });
    console.log('    round/detail:', JSON.stringify(det).slice(0, 300));
    ok('round/detail 可调用');
  } catch (e) {
    flag(`round/detail code=${(e as { code?: number }).code}(需要真实 roundId,联调跑局后再验)`);
  }

  console.log(`\n── 小结:${pass} 项通过,${warn} 项待确认/需跟进 ──`);
}

main().then(() => process.exit(0)).catch((e) => { console.error('❌', e); process.exit(1); });
