import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 充值扫链「空闲推进 + 落后时长 + 冷地址自动补查」的**接线**守卫
// (PRD docs/prd/2026-09-13-deposit-scan-idle-cursor-and-lag.md)。
//
// 口径本身在 `test/chainLagSpec.test.ts` 喂数据跑;行为在 `scripts/e2e-deposit-scan-lag.ts` 用本地假 RPC 跑。
// 这里只钉「判定真的接到了该接的地方」—— 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
// 渲染落点**逐处各一条**:合成一条的话删掉其中一处照样绿(纪律 ②⁷)。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\/[^\n]*/g, '');
const read = (f: string) => strip(readFileSync(f, 'utf8'));

test('扫链:先读链头,再读热地址(顺序反了,两次调用之间变热并到账的那笔会被跳过)', () => {
  const scan = regionFrom(read('src/integrations/chainWatcher.ts'), 'async function scanEvm', 'async function scanTron', 'scanEvm');
  const head = scan.indexOf('provider.getBlockNumber()');
  const addrs = scan.indexOf("tenantAddresses(tenantId, 'EVM')");
  assert.ok(head > 0 && addrs > 0, '没找到读链头或读热地址那一句');
  assert.ok(head < addrs, '读热地址跑到读链头前面去了 —— 空闲推进会跳过刚变热的地址收到的钱');
});

test('扫链:零热地址那一支按 idleCursorTarget 推进游标,而且不拉日志', () => {
  const scan = regionFrom(read('src/integrations/chainWatcher.ts'), 'async function scanEvm', 'async function scanTron', 'scanEvm');
  const idle = regionFrom(scan, 'if (addresses.length === 0) {', 'const fromBlock', '零热地址分支');
  assert.match(idle, /idleCursorTarget\(cursor, head, cfg\.confirmations\)/, '空闲分支没有用共用的推进判定');
  assert.match(idle, /writeCursor\(tenantId, network, target\)/, '空闲分支算了目标但没写游标');
  assert.doesNotMatch(idle, /getLogs/, '空闲分支在拉日志 —— 没有热地址时拉日志是白花 RPC');
  assert.match(idle, /lagSeconds: evmLagSeconds\(/, '空闲分支没有带回落后读数');
  // 有热地址那一支的收尾也要带回读数
  assert.match(scan, /lagSeconds: evmLagSeconds\(head, advanced, cfg\.blockSeconds\)/, '正常扫描没有带回落后读数');
});

test('扫链:租户来源含空闲租户,且空闲租户只做 EVM', () => {
  const src = read('src/integrations/chainWatcher.ts');
  const all = regionFrom(src, 'export async function scanAllOnce', '\n  return results;', 'scanAllOnce');
  assert.match(all, /await tenantsToScan\(\)/, '租户来源又退回只看热地址 —— 空闲租户的游标会重新冻结');
  assert.match(all, /if \(!hot\.has\(tenant\.id\) && familyOf\(network\) !== 'EVM'\) continue;/, '空闲租户也去碰波场了');
  const pick = regionFrom(src, 'async function tenantsToScan', '\n}', 'tenantsToScan');
  assert.match(pick, /chainCursor\.findMany/, '没把「有 EVM 游标行」的租户算进来');
  assert.match(pick, /tenantsWithAddresses\(\)/, '把有热地址的租户弄丢了');
});

test('留痕:落后读数只在扫描成功那一支写,报错那支不写', () => {
  const src = read('src/integrations/chainWatcher.ts');
  const note = regionFrom(src, 'async function noteScan', '\n}', 'noteScan');
  assert.match(note, /lagMeasuredAt: new Date\(\)/, '落后读数没有记测量时刻 —— 读侧会把落后算成零');
  assert.match(note, /lagSeconds === undefined \? \{\}/, '没传读数时也在写 —— 报错那轮会把读数刷新成假的');
  const all = regionFrom(src, 'export async function scanAllOnce', '\n  return results;', 'scanAllOnce');
  assert.match(all, /noteScan\(tenant\.id, network, partial \? 'error' : 'ok', partial \?\? progress,\s*typeof r\.lagSeconds === 'number'/, '成功那一支没把读数交给留痕');
  assert.match(all, /noteScan\(tenant\.id, network, 'error', msg\);/, '报错那一支的留痕形状变了(不许带读数)');
});

test('服务状况:depositScanHealth 真的叠加了落后判定,并用 statusLabel 说原因', () => {
  const h = read('src/lib/serviceHealth.ts');
  const fn = regionFrom(h, 'async function depositScanHealth', 'export async function tenantServiceHealth', 'depositScanHealth');
  assert.match(fn, /chainLagSeconds\(/, '没按共用口径算各链落后');
  assert.match(fn, /classifyLag\(worst\.seconds\)/, '算了落后但没分档');
  assert.match(fn, /statusLabel: lagStatusLabel\(/, '落后导致变色时没带标签 —— 页面会显示「延迟 · 刚刚」');
  assert.match(fn, /if \(hot === 0\) return NA;/, '无热地址不判那条被弄丢了');
});

test('渲染落点 ①:租户服务状况卡片拿得到 statusLabel(Service 展开了 scan,卡片读 statusLabel)', () => {
  const h = read('src/lib/serviceHealth.ts');
  assert.match(h, /key: 'depositScan', name: '本租户充值扫描', scope: 'tenant', \.\.\.scan,/, '卡片没展开扫描健康 —— 标签传不到卡片');
  const ui = read('src/app/admin/services/ServicesClient.tsx');
  const card = regionFrom(ui, 'function ServiceCard', '\n}', 'ServiceCard');
  assert.match(card, /s\.statusLabel \?\? m\.label/, '卡片不读 statusLabel 了');
});

test('渲染落点 ②:平台视图租户行的 StatusTag 读 statusLabel', () => {
  const h = read('src/lib/serviceHealth.ts');
  assert.match(h, /depositScan: \{ \.\.\.scan, supervisor: watcher\.supervisor \}/, '平台租户行没把扫描健康原样带出去');
  const ui = read('src/app/admin/services/ServicesClient.tsx');
  const tag = regionFrom(ui, 'function StatusTag', '\n}', 'StatusTag');
  assert.match(tag, /if \(h\.statusLabel\) return <Tag color=\{m\.color\}>\{h\.statusLabel\}<\/Tag>;/, 'StatusTag 不认 statusLabel —— 租户行会显示「延迟 · 刚刚」');
  assert.match(ui, /<StatusTag h=\{r\.depositScan\} \/>/, '租户行不再用 StatusTag 渲染扫描健康');
});

test('渲染落点 ③:资金监控页各链行显示落后时长,接口进了响应体', () => {
  // 2026-09-27(T29「资金监控页」,战役「对账优化」):各链行已从租户对账页搬到新页
  // `/admin/reconciliation/monitor`,判定口径原样搬过去,守卫跟着搬。
  const api = read('src/app/api/admin/reconciliation/monitor/route.ts');
  const chains = regionFrom(api, 'chains: liveNetworks(tenant).map', 'signerConfigured', '各链行');
  assert.match(chains, /const lagSec = chainLagSeconds\(/, '对账接口没按共用口径算落后');
  assert.match(chains, /\blagSec,/, '落后秒数没进响应体');
  assert.match(chains, /lagStatus: lagSec !== null && hotAddresses > 0 \? classifyLag\(lagSec\) : null/, '上色档没进响应体,或无热地址时也在上色');
  const ui = read('src/app/admin/reconciliation/monitor/MonitorClient.tsx');
  assert.match(ui, /lagPhrase\(c\.lagSec\)/, '资金监控页没渲染落后时长');
  assert.match(ui, /落后:暂无读数/, '没有读数时什么都不说 —— 看不出是「没落后」还是「没数」');
});

test('发地址:认领「冷→热」用条件更新,续期绝不缩短', () => {
  const src = read('src/lib/deposits.ts');
  const fn = regionFrom(src, 'export async function getOrCreateDepositAddress', 'async function resyncAddressIndex', '发地址');
  assert.match(fn, /OR: \[\{ watchUntil: null \}, \{ watchUntil: \{ lte: now \} \}\]/, '冷→热不是条件认领 —— 并发打开充值页会补查两遍');
  assert.match(fn, /const warmedFromCold = claimed\.count === 1;/, '认领结果没交给调用方');
  assert.match(fn, /watchUntil: \{ lt: watchUntil \}/, '续期不是「只延长」—— 永久监听的地址会被打回 48 小时');
  assert.doesNotMatch(fn, /depositAddress\.update\(\{ where: \{ id: existing\.id \}/, '又出现了无条件续期');
  const rescan = read('src/lib/depositRescan.ts');
  assert.doesNotMatch(rescan, /depositAddress\.update\(\{ where: \{ id: owned\.id \}, data: \{ watchUntil \} \}\)/, '回溯查询又在无条件续期 —— 会把永久监听打回 48 小时');
  assert.match(rescan, /watchUntil: \{ lt: watchUntil \}/, '回溯查询的续期不是「只延长」');
});

test('充值地址接口:加密那一支走 issueCryptoDepositAddress,补查不等结果', () => {
  const api = read('src/app/api/wallet/deposit/route.ts');
  assert.match(api, /await issueCryptoDepositAddress\(\{/, '接口没走带自动补查的发地址函数');
  assert.doesNotMatch(api, /getOrCreateDepositAddress\(/, '接口又直接调 getOrCreateDepositAddress —— 冷地址不会自动补查');
  assert.match(api, /void autoRescan\?\.catch\(\(\) => \{\}\);/, '补查结果被 await 了(玩家要等几十页日志)或异常没吞');
  const issue = read('src/lib/depositAddressIssue.ts');
  assert.match(issue, /if \(!issued\.warmedFromCold\) return \{ address: issued\.address, autoRescan: null \};/, '不是冷→热也在补查');
  assert.match(issue, /rescanOwnAddress\(\{ tenant, userId: args\.userId, address: issued\.address, family: issued\.family \}\)/, '补查没走玩家按钮同一个函数');
});
