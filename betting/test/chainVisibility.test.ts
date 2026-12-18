import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 「该有而没有的链看不出来」的守卫(2026-09-01 资金板块盘点 F2)。
//
// 原形态是两层叠加:
//  ① 对账接口只 map **已经存在的** `ChainCursor` —— 一条从没扫成功过的链
//     (没配 RPC、或一直报错)没有游标行,于是**不出现在列表里**;
//  ② 更糟的是,那个字段此前**全站零个页面渲染** —— 连缺席都无从看起。
// 而单条链的报错只进 worker 的标准输出日志,库里一个字都不存。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

test('扫链每一轮对每条启用的链都留痕 —— 成功、报错、没配 RPC、被闸挡住', () => {
  const src = strip(readFileSync('src/integrations/chainWatcher.ts', 'utf8'));
  // ⚠️ 端点锚**必须唯一**。第一版写的是 `'return results;'` —— 而函数开头就有一句
  // `if (ids.length === 0) return results;`,于是切出来只有 165 个字符的空壳,
  // 四条断言全红在「没匹配到」上。`regionFrom` 抓不到这种:两个锚都存在,只是切错了范围。
  // 判据:**锚要选那句只可能出现一次的**。
  const loop = regionFrom(src, 'for (const tenant of tenants)', '\n  return results;', '扫描主循环');
  for (const [outcome, why] of [
    ['ok', '扫成功不留痕的话,「上一次成功是什么时候」就答不出来'],
    ['error', '报错只进标准输出日志 —— 库里没有,运营排查得翻服务器'],
    ['no_rpc', '没配 RPC 的链会静默跳过,而它的充值永远不入账'],
    ['not_allowed', '被生产环境的测试网闸挡住的链会静默跳过 —— 这正是 2026-08-31 实撞的那个形态'],
  ] as const) {
    assert.match(loop, new RegExp(`noteScan\\([^)]*'${outcome}'`), `${outcome} 这一支没有留痕:${why}`);
  }
});

test('留痕绝不写进游标表 —— 写进去会把「扫链停滞」这个信号盖掉', () => {
  // 一条**一直报错**的链,如果每轮都去 touch 游标行,`updatedAt` 就一直是新的,
  // 而服务状况页正是拿它判停滞 —— **健康卡会变绿**,把要报的故障盖掉。
  const src = strip(readFileSync('src/integrations/chainWatcher.ts', 'utf8'));
  const note = regionFrom(src, 'async function noteScan', '\n}', 'noteScan 函数体');
  assert.match(note, /chainScanStatus\.upsert/, '留痕没有写进独立的状态表');
  assert.doesNotMatch(note, /chainCursor/, '留痕写进了游标表 —— 会把扫链停滞的信号盖掉');
  // 反向:游标仍然只在真的推进时才写
  const wc = regionFrom(src, 'async function writeCursor', '\n}', 'writeCursor 函数体');
  assert.match(wc, /chainCursor\.upsert/);
  assert.doesNotMatch(wc, /chainScanStatus/, '游标写入里混进了状态表');
});

// ⚠️ 2026-09-27(T29「资金监控页」,战役「对账优化」):各链扫描状态这块 UI 已从租户对账页
// 搬到新页 `/admin/reconciliation/monitor`(接口 `monitor/route.ts` + 页面 `MonitorClient.tsx`),
// 判定口径原样搬过去、一字未改逻辑(只是不再需要 `tenant ? … : []` 的三元 —— 新接口在这之前已经
// `if (!tenant) return jsonError(...)` 短路过一次,`tenant` 到这里恒非空)。下面两条守卫跟着搬。
test('对账接口按「租户启用了哪几条链」补齐,不是只列已有游标', () => {
  const src = strip(readFileSync('src/app/api/admin/reconciliation/monitor/route.ts', 'utf8'));
  assert.match(src, /chains: liveNetworks\(tenant\)\.map/,
    '骨架不再来自 liveNetworks —— 缺席的链又会变回「不存在」而不是「红的」');
  assert.match(src, /outcome: st\?\.outcome \?\? null/, '没把最近一次扫描结果带出去');
  assert.match(src, /detail: st\?\.detail \?\? null/, '没把报错原文带出去 —— 运营还得去翻日志');
  // 反向:不许退回「只 map 游标」
  assert.doesNotMatch(src, /cursors: cursors\.map/, '又退回成只列已存在的游标行了');
  // 反向:同一路径的对账总览不许再算一遍(判定只许有一份)。旧接口 `funds/route.ts` T18 已删,钉总览的接口与读层。
  for (const f of ['src/app/api/admin/reconciliation/overview/route.ts', 'src/lib/reconOverview.ts']) {
    const old = strip(readFileSync(f, 'utf8'));
    assert.doesNotMatch(old, /liveNetworks\(|scanCursor|chainScan/, `${f} 不许计算各链扫描状态 —— 判定在资金监控页,两处各算一次就是两套口径`);
  }
});

test('页面真的把各链状态渲染出来 —— 接口发了没人渲染等于没做', () => {
  // 这一条守的正是本轮查出的第二层:字段在接口里躺了很久,**零个页面消费它**。
  const raw = readFileSync('src/app/admin/reconciliation/monitor/MonitorClient.tsx', 'utf8');
  const src = strip(raw);
  assert.match(src, /\(h\.chains \?\? \[\]\)\.map/,
    '页面没有渲染各链状态,或不再用空值安全的读法');
  // ⚠️ **这条守卫抓不到路径写错**:第一版页面读顶层 `d.chains`,而接口发在 `health` 下面 ——
  // 类型、守卫、typecheck、2226 条测试**全绿**,而实机是整页白屏
  // (`undefined.length`)。静态断言看不出「两端说的是不是同一个路径」。
  // 所以这里退一步守一个够得着的事实:**读法必须是空值安全的** ——
  // 哪天字段又没来,这一栏空着,而不是把整个资金页带崩。
  assert.match(src, /h\.chains \?\? \[\]/, '读 chains 不是空值安全的 —— 字段没来会白屏');
  assert.match(src, /从未扫描/, '没有把「从来没被扫过」说出来 —— 那正是要看见的那一种');
  assert.match(src, /没配 RPC/, '没有把「没配 RPC」说出来');
  assert.match(src, /被测试网闸挡住/, '没有把「被生产环境的测试网闸挡住」说出来');
  assert.match(src, /\{c\.detail &&/, '报错原文没有显示出来');
  // antd 的 <Text> 不认 markdown,星号会原样显示(本仓库栽过)。先去注释再扫。
  assert.doesNotMatch(src, /\*\*[^*\n]+\*\*/, '后台 JSX 里出现了会被原样显示的 markdown 星号');
  // 反向:旧页不许再渲染一遍(判定只许有一份消费方)
  const oldRaw = strip(readFileSync('src/app/admin/reconciliation/ReconciliationClient.tsx', 'utf8'));
  assert.doesNotMatch(oldRaw, /h\.chains|\.chains\.map/, '旧页不许再渲染各链扫描状态 —— UI 已搬到新页');
});
