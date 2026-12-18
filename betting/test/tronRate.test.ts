import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tronThrottle, TRON_MIN_GAP_MS, _resetTronThrottleForTest } from '../src/lib/tronRate';

// 2026-09-02 实撞:扫链日志每轮 `TRON:ERR(1/1 个地址未翻完,HTTP 失败 1 次)`,
// 而 `ChainScanStatus` 里记的是 **ok**。两个真问题叠在一起:
//
// ① 公共 TronGrid 是 `allowed_rps(1)` —— 批 D 把 TRON 改成逐代币查、背靠背发,
//    加上 USDD 之后每轮必然有一个吃 429。而 `drained` 的口径是「所有代币都翻干净」,
//    一个失败就整轮不推进 → **游标永远停在 0**。
// ② 部分失败**不抛异常**,而是把 error 放进返回值,于是 `noteScan` 照记 ok
//    → 对账页显示这条链正常。这是盘点 F2 那个形态的另一个变种:
//    不是「没扫过看不见」,是「失败被记成成功」。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
const WATCH = strip(readFileSync('src/integrations/chainWatcher.ts', 'utf8'));

test('节流真的会等 —— 两次连调之间隔够 allowed_rps(1)', async () => {
  _resetTronThrottleForTest();
  const t0 = Date.now();
  await tronThrottle();          // 第一次不等
  await tronThrottle();          // 第二次必须等满间隔
  const spent = Date.now() - t0;
  assert.ok(spent >= TRON_MIN_GAP_MS - 50, `两次连调只花了 ${spent}ms,没有真的等`);
});

test('间隔要留余量 —— 正好 1000ms 会贴着限额撞', () => {
  assert.ok(TRON_MIN_GAP_MS > 1000, `间隔 ${TRON_MIN_GAP_MS}ms 没有余量,会贴着 allowed_rps(1) 撞`);
});

test('扫链的每次 TronGrid 调用都过闸', () => {
  assert.match(WATCH, /await tronThrottle\(\);\s*\n\s*const res = await fetch\(url, \{ headers \}\);/,
    'TronGrid 请求没有过节流闸 —— 逐代币背靠背发必然 429');
});

test('偿付能力取余额的 TronGrid 调用也过同一个闸(2026-09-02 #4)', () => {
  // 它是「地址 × 币种」的背靠背循环,不过闸必然 429 —— 而 429 之后这条链整条不计入,
  // 核对结果长期是「本轮没查到」。闸必须是**同一个**(各写一份等于没有节流)。
  const SOL = strip(readFileSync('src/lib/solvency.ts', 'utf8'));
  assert.match(SOL, /await tronThrottle\(\);\s*\n\s*const res = await fetch\(`\$\{base\}\/wallet\/triggerconstantcontract`/,
    '偿付能力的 Tron 取余额没有过节流闸');
  assert.match(SOL, /from '\.\/tronRate'/, '没有共用同一个闸');
});

test('部分失败必须记成 error,不许记成 ok', () => {
  assert.match(WATCH, /const partial = 'error' in r && r\.error \? String\(r\.error\) : null;/,
    '没有从返回值里取出部分失败');
  // 2026-09-13 放宽收尾:原判定钉到 `partial ?? progress);`,等于顺带要求「这次调用不许再多一个参数」——
  // 那不是它要守的东西。当日 noteScan 加了第 5 个可选参数(落后读数,PRD deposit-scan-idle-cursor-and-lag),
  // 本条随即红在一处 ok/error 判定完全没变的调用上。现在只钉「结果按 partial 判」这一半;
  // 读数怎么传由 `test/depositScanLag.test.ts`「留痕」那条钉。
  assert.match(WATCH, /await noteScan\(tenant\.id, network, partial \? 'error' : 'ok', partial \?\? progress[,)]/,
    '仍然无条件记 ok —— 对账页会显示这条链正常,而它每轮都在失败');
  // 2026-09-02 #2:「一趟还没扫完」是**正常的进行中**,记 ok 但要把进度说出来。
  // 记成 error 的话对账页每一轮都红,而永远红的牌等于没有牌。
  assert.match(WATCH, /const progress = 'progress' in r && r\.progress \? String\(r\.progress\) : null;/,
    '没有把"一趟没扫完"与"扫失败"分开 —— 前者记成 error 会让对账页恒红');
  // 反面:不许再出现无条件的 ok
  assert.ok(!/noteScan\(tenant\.id, network, 'ok', null\)/.test(WATCH), '还留着无条件记 ok 的写法');
});

// 「合约核验与扫链共用同一个闸」2026-09-02 随「登记代币」一起删除 ——
// `tokenVerify.ts` 没有了,TronGrid 的调用方只剩扫链一处。
// **闸本身仍然要在**(上面那条守着),将来再多一个调用方,新的那个必须过同一个闸:
// 两边各发各的照样会一起撞 allowed_rps(1)。
// 「直接打 TronGrid 的文件清单钉死」已并进 test/singleSiteRegistry.test.ts G2-19(2026-09-11 T09,精确模式,
// 8 个文件 + 去注释方式原样搬过去)。下面这段说明留着 —— 它是那一行为什么长那样的出处:
//
//   闸(tronThrottle)是**进程内**串行化。扫链那一处必须过(上面那条守着)。
//   其余四处 2026-09-02 盘出来时**都没过闸**,是已知缺口,不是本批要修的:
//     · payoutChainCheck(出款确认读链,2026-09-11 从 payoutWatcher 抽出)/ payoutProbe —— 独立进程,进程内的闸对它们本来也不管用;
//     · solvency —— 每天一次,量小;
//     · depositRescan —— 人工触发,量小。
//   真要覆盖它们得做跨进程限流,那是另一个决定。那一行只保证**新增第五处时会红**,
//   逼那次改动显式回答「它要不要过闸」——悄悄多一处正是当初 429 的来路。
//
//   检出口径**不能用 URL**:strip 掉注释是按 `//` 到行尾切的,而 URL 里正好有 `//`,
//   `https://api.trongrid.io` 一进 strip 就只剩 `https:`(2026-09-02 写这条守卫时实撞,
//   证伪跑出来是绿的 —— 差点当成"代码没问题")。所以认的是**不含 `//` 的记号**:
//   环境变量名与 TronGrid 特有的接口名。不是全集(纯粹靠参数拿到端点、一个记号都不提的文件照不到),
//   只保证"照得到的这一类不许悄悄变长"。
