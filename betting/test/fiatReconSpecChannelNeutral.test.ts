import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { FIAT_CHANNEL_ADAPTERS } from '../src/lib/fiatChannelAdapter';
import { FIAT_CHANNEL_CAPABILITIES, fiatRecheckReady, fiatBalanceReconReady, fiatFeeReconReady } from '../src/lib/reconChannelCapability';

/**
 * **法币复核判定层不认识任何具体通道**(T10a,战役「对账优化」;PRD §2.7 实施约束 1)。
 *
 * 判定纯层 `fiatReconSpec.ts` 只许比适配器翻出来的通用事实(`fiatChannelAdapter.ts` 的形状)。
 * 单号格式、实付 / 手续费在订单 metadata 里的哪个键、日切时区,都由适配器提供。这条一旦被破
 * (判定层里写了某个通道的字段名或判断),第二个法币通道接进来时判定层就得跟着改 ——
 * 而那正是这条约束存在要防的事。
 *
 * 判据按**文本**扫(注释也算:注释里写着某通道的字段,下一个人就会照着写代码)。
 * 两个方向都钉:① 扫描面必须真的在(文件存在、有实质内容、确实在做判定)—— 扫不到东西的绿
 * 没有意义;② 正控:同一个判定函数对构造出来的违规文本必须报红。
 */

const ROOT = join(__dirname, '..');
/**
 * 扫描面:判定纯层。新增的法币判定纯层文件要加进来,并写明它**必须导出的那个判定函数**
 * (前置断言用它证明扫的确实是判定层,而不是一个被掏空的同名文件)。
 * T10c 起加入余额粗核(D06)的判定纯层;T10d 起加入费率核对(D21)的判定纯层;T11c 起加入日汇总(D07)的聚合纯层
 * (它不下结论,但同样只认适配器翻好的实付 / 手续费,不许自己去订单 metadata 里取)。
 */
const SCAN: Record<string, RegExp> = {
  // T10e:商户出金登记的口径纯层(校验 / 重登 / 窗口合计 / 晚登记一人关单判定)同样只认通用字段。
  'src/lib/merchantWithdrawalSpec.ts': /export function withdrawalExplainsDiff\(/,
  'src/lib/fiatReconSpec.ts': /export function judgeFiatOrder\(/,
  'src/lib/fiatBalanceSpec.ts': /export function judgeBalanceWindow\(/,
  'src/lib/fiatFeeSpec.ts': /export function judgeContractFee\(/,
  'src/lib/fiatDailySummarySpec.ts': /export function summarizeFiatDailyBatch\(/,
};
/**
 * 禁止出现的字样:已接入通道的编码(取自登记表,不手抄)+ 各通道专有的 metadata 键。
 * `gateway`(T10d):SGPay 单把子通道编码放在 `metadata.gateway`,费率核对纯层只许认适配器翻出来的 `subChannel`。
 */
const CHANNEL_SPECIFIC_KEYS = ['sgpayCredit', 'gateway'];

function forbiddenWords(): RegExp[] {
  const words = [...FIAT_CHANNEL_ADAPTERS.map((a) => a.channel), ...CHANNEL_SPECIFIC_KEYS];
  return words.map((w) => new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
}

/** 返回文本里命中的禁用字样(按行报)。 */
function violations(text: string): string[] {
  const out: string[] = [];
  const lines = text.split('\n');
  for (const re of forbiddenWords()) {
    lines.forEach((line, i) => { if (re.test(line)) out.push(`第 ${i + 1} 行命中 ${re}:${line.trim()}`); });
  }
  return out;
}

test('前置断言:扫描面真的在(文件存在、有实质内容、确实导出判定函数)', () => {
  assert.ok(Object.keys(SCAN).length >= 2, '扫描面被删减了 —— 守卫等于少装了一半');
  for (const [f, mustExport] of Object.entries(SCAN)) {
    assert.ok(existsSync(join(ROOT, f)), `${f} 不存在`);
    const text = readFileSync(join(ROOT, f), 'utf8');
    assert.ok(text.split('\n').length > 100, `${f} 只剩 ${text.split('\n').length} 行,不像是真的判定层`);
    assert.match(text, mustExport, `${f} 里找不到判定函数 —— 扫的不是判定层`);
  }
  assert.ok(forbiddenWords().length >= 2, '禁用字样清单塌了(登记表里没有通道?)');
});

test('**判定纯层不许出现任何具体通道的名字与它专有的 metadata 键**(大小写不敏感,注释也算)', () => {
  for (const f of Object.keys(SCAN)) {
    const bad = violations(readFileSync(join(ROOT, f), 'utf8'));
    assert.deepEqual(bad, [], `${f} 出现了通道专有字样 —— 挪到适配器(src/lib/fiatAdapters/)里去:\n  ${bad.join('\n  ')}`);
  }
});

test('正控:同一个判定函数对构造的违规文本报红(不是恒绿)', () => {
  const channel = FIAT_CHANNEL_ADAPTERS[0].channel;
  assert.ok(violations(`const fee = (meta.${CHANNEL_SPECIFIC_KEYS[0]} as X).fee;`).length > 0, '专有 metadata 键没被抓到');
  assert.ok(violations(`if (order.channel === '${channel.toUpperCase()}') {`).length > 0, '通道名(大写)没被抓到');
  assert.ok(violations('const sub = (order.metadata as { gateway?: string }).gateway;').length > 0, '子通道的 metadata 键 gateway 没被抓到');
  assert.equal(violations('const x = judgeFiatOrder(ours, theirs);').length, 0, '干净文本被误报');
});

test('判定纯层只从通用形状 import(不 import 任何适配器实现)', () => {
  for (const f of Object.keys(SCAN)) {
    const text = readFileSync(join(ROOT, f), 'utf8');
    assert.doesNotMatch(text, /from '\.\/fiatAdapters\//, `${f} 直接 import 了适配器实现`);
    assert.doesNotMatch(text, /from '\.\/sgpay/i, `${f} import 了通道专有模块`);
  }
});

test('余额粗核(D06)能力声明与实现对得上:声明了已实现的通道,适配器必须会翻余额(T10c)', () => {
  let ready = 0;
  for (const a of FIAT_CHANNEL_ADAPTERS) {
    if (!fiatBalanceReconReady(a.channel)) continue;
    ready++;
    assert.equal(typeof a.balanceOf, 'function', `${a.channel} 声明了余额粗核已实现,适配器却没有 balanceOf`);
    assert.equal(FIAT_CHANNEL_CAPABILITIES[a.channel].balanceQuery, true);
  }
  assert.ok(ready >= 1, '前置断言:至少有一个通道声明了余额粗核(否则这条守卫扫不到东西)');
  assert.equal(fiatBalanceReconReady('no-such-channel'), false, '没声明的通道不许被当成可粗核');
});

test('费率核对(D21)能力声明与实现对得上:声明了已实现的通道,适配器翻出的我方事实必须带合同价快照这一格(T10d)', () => {
  let ready = 0;
  for (const a of FIAT_CHANNEL_ADAPTERS) {
    if (!fiatFeeReconReady(a.channel)) continue;
    ready++;
    assert.equal(fiatRecheckReady(a.channel), true, `${a.channel} 声明了费率核对,却不能逐笔复核(D21 挂在 D05 同一轮)`);
    const fact = a.ourFact({
      id: 'x', channel: a.channel, status: 'CREDITED', externalId: null, requestedAmount: '1.00', requestedCurrency: a.currency,
      metadata: {},
    });
    assert.ok('contractFee' in fact && 'subChannel' in fact, `${a.channel} 的适配器没翻出 contractFee / subChannel 两格`);
    assert.equal(fact.contractFee, null, '没有快照的单必须翻成 null(核不了),不许给默认值');
  }
  assert.ok(ready >= 1, '前置断言:至少有一个通道声明了费率核对(否则这条守卫扫不到东西)');
  assert.equal(fiatFeeReconReady('no-such-channel'), false, '没声明的通道不许被当成可核费率');
});

test('已登记的适配器与法币通道能力声明表的键集合一致(有适配器没声明 / 有声明没适配器都红,§2.7 约束 2)', () => {
  const adapters = FIAT_CHANNEL_ADAPTERS.map((a) => a.channel).sort();
  const caps = Object.keys(FIAT_CHANNEL_CAPABILITIES).sort();
  assert.deepEqual(caps, adapters);
  for (const a of FIAT_CHANNEL_ADAPTERS) {
    assert.equal(FIAT_CHANNEL_CAPABILITIES[a.channel].dayCutoffOffsetMin, a.dayCutOffsetMin, `${a.channel} 的日切在能力表与适配器里不一致`);
    assert.equal(fiatRecheckReady(a.channel), true, `${a.channel} 有适配器却没标复核已实现`);
  }
  assert.equal(fiatRecheckReady('no-such-channel'), false, '没声明的通道不许被当成可复核');
});

test('查单实现(IO 那一半)与适配器一一对应:每个适配器在 fiatRecon.ts 的查单登记表里都有一条(余额粗核 fiatBalanceRecon.ts 复用同一张表)', () => {
  const io = readFileSync(join(ROOT, 'src/lib/fiatRecon.ts'), 'utf8');
  const m = /export const FIAT_CHANNEL_QUERIES: readonly FiatChannelQuery\[\] = \[([^\]]*)\]/.exec(io);
  assert.ok(m, '找不到 FIAT_CHANNEL_QUERIES 登记表');
  const entries = m[1].split(',').map((x) => x.trim()).filter(Boolean);
  assert.equal(entries.length, FIAT_CHANNEL_ADAPTERS.length, `查单实现 ${entries.length} 条,适配器 ${FIAT_CHANNEL_ADAPTERS.length} 个`);
});
