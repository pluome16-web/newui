import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 渠道效果报表的**接线守卫**(PRD 2026-08-03-channel-report)。
//
// 口径本身由 `acquisitionSpec.test.ts` 的纯函数单测钉住;这一份钉的是
// 「口径接在了该接的地方」与「没有第二份实现」——两类只有源码层面才看得见的事。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释:负向断言命中注释就是永远为真的空转(本项目踩过三次)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

test('**账本 pivot 全库只有一个实现** —— 两份会给出两个都合理的 GGR,没有测试会红', () => {
  const src = code(read('src/lib/tenantReports.ts'));
  // 判据钉在这段查询的**指纹**上,不是函数名:改名重构照样该被数到
  const hits = src.match(/FILTER \(WHERE j\.type = 'PAYOUT'\)/g) ?? [];
  assert.equal(hits.length, 1, `按玩家汇总账本的查询出现了 ${hits.length} 份 —— 玩家价值页与渠道报表必须共用同一个`);
  assert.ok(/async function ledgerByUser\(/.test(src), '共用函数不在了');
  // 两个消费方都真的在调它(而不是各自内联)
  const pv = src.slice(src.indexOf('export async function playerValue'), src.indexOf('export async function campaignRoi'));
  assert.ok(/ledgerByUser\(tenantId\)/.test(pv), '玩家价值页没有调共用函数');
  const ch = src.slice(src.indexOf('export async function acquisitionChannels'));
  assert.ok(/ledgerByUser\(tenantId\)/.test(ch), '渠道报表没有调共用函数');
});

test('渠道键 / 分类 / 成熟度都用纯函数层,不在查询里就地重写', () => {
  const src = code(read('src/lib/tenantReports.ts'));
  const ch = src.slice(src.indexOf('export async function acquisitionChannels'));
  for (const fn of ['channelKeyOf(', 'classifyAcquisition(', 'isMature(', 'touchDataTrustworthy(', 'suspectCaptureStopped(']) {
    assert.ok(ch.includes(fn), `${fn} 没被用到 —— 口径被就地重写了一份,单测钉不住它`);
  }
  // 就地重写的特征:直接比 acqAt/acqSource 而不过函数
  assert.ok(!/\bacqSource\s*\?\?\s*/.test(ch), '出现了绕过 channelKeyOf 的渠道键写法');
});

test('**touch 与 User 过同一个渠道键函数** —— 两边各写一套,行集会错位', () => {
  const ch = code(read('src/lib/tenantReports.ts')).slice(
    code(read('src/lib/tenantReports.ts')).indexOf('export async function acquisitionChannels'));
  const calls = ch.match(/channelKeyOf\(/g) ?? [];
  assert.ok(calls.length >= 2, `channelKeyOf 只被调了 ${calls.length} 次 —— 访问侧与注册侧必须各调一次`);
});

test('**行集包含只有访问、零注册的渠道** —— 那是最该被看见的一行', () => {
  const ch = code(read('src/lib/tenantReports.ts')).slice(
    code(read('src/lib/tenantReports.ts')).indexOf('export async function acquisitionChannels'));
  const touchLoop = ch.indexOf('for (const t of touches)');
  const userLoop = ch.indexOf('for (const u of users)');
  assert.ok(touchLoop > 0 && userLoop > 0, '守卫扫错了');
  assert.ok(touchLoop < userLoop, '访问必须先铺行集,否则零注册的渠道根本不会出现在表里');
});

test('平台侧视图列表里**没有**渠道效果(渠道是租户的运营机密)', () => {
  // 2026-08-04:视图清单从组件搬进了 `lib/reportViews.ts`(文档守卫要引它取真值),
  // 这条守卫当天**红在自己的前置断言上**（「没找到平台视图表」）—— 正是加前置断言的意义:
  // 目标搬走时它会说「我扫不到」,而不是静默通过。判据不变,只是换了扫描位置。
  const src = code(read('src/lib/reportViews.ts'));
  const platform = src.slice(src.indexOf('PLATFORM_REPORT_VIEWS'), src.indexOf('TENANT_REPORT_VIEWS'));
  assert.ok(platform.includes('pbridge'), '守卫扫错了:没找到平台视图表');
  assert.ok(!platform.includes('channels'), '渠道效果被加进了平台视图表');
  const tenant = src.slice(src.indexOf('TENANT_REPORT_VIEWS'));
  assert.ok(tenant.includes("'channels'"), '租户视图表里没有渠道效果');
});

test('接口:渠道分支存在,且 range 被服务端夹住(前端选项挡不住手改地址)', () => {
  const r = code(read('src/app/api/admin/reports/finance/route.ts'));
  assert.ok(/case 'channels':/.test(r), '接口没有渠道分支');
  assert.ok(/Math\.max\(1, Math\.min\(90,/.test(r), 'range 没有在服务端夹取');
  assert.ok(/tenantOnly: true/.test(r), '平台操作员没有被收敛 —— 这道闸是现成的,别弄丢');
});

test('视图被真的渲染(文件在但没人 import 正是「能力消失」的形态)', () => {
  const src = code(read('src/app/admin/reports/ReportsClient.tsx'));
  assert.ok(/<AcquisitionChannelsView\s/.test(src), '渠道视图组件没有被渲染');
  assert.ok(/AcquisitionChannelsView/.test(src.slice(0, src.indexOf('const'))), '组件没有被 import');
});

test('**「疑似采集停止」与「存量未采集」是两条独立文案** —— 合并就分不清故障与事实', () => {
  const ui = code(read('src/app/admin/reports/FinanceReports.tsx'));
  const view = ui.slice(ui.indexOf('export function AcquisitionChannelsView'));
  assert.ok(/suspectCaptureStopped &&/.test(view), '疑似停采的提示条不在');
  assert.ok(/unknownShare > 0\.5 &&/.test(view), '存量未采集的说明条不在');
  assert.ok(/这可能不是真的/.test(view), '疑似停采的文案没有点破「数字可能是假的」');
  assert.ok(/不可回填/.test(view), '存量说明没有讲清那是数据缺失');
});

test('界面写明了三处口径差异(不写清就是两个口径混用而运营看不出来)', () => {
  const view = code(read('src/app/admin/reports/FinanceReports.tsx'))
    .slice(code(read('src/app/admin/reports/FinanceReports.tsx')).indexOf('export function AcquisitionChannelsView'));
  assert.ok(/按注册时间/.test(view), '没写明本页时间窗按注册时间切');
  assert.ok(/至今累计/.test(view), '没写明金额是至今累计');
  assert.ok(/不是精确转化率/.test(view), '没写明转化率的两条限制');
  assert.ok(/漏斗/.test(view), '没写明与行为数据页漏斗的口径差异');
});

test('展示层没有字面 markdown 星号(antd 不解析 markdown,已栽过六次)', () => {
  const view = read('src/app/admin/reports/FinanceReports.tsx')
    .slice(read('src/app/admin/reports/FinanceReports.tsx').indexOf('export function AcquisitionChannelsView'));
  // 只看会进 JSX 文本的部分:注释里的 ** 是给人看的,豁免
  const jsxText = view.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.ok(!/>\s*[^<]*\*\*/.test(jsxText), 'JSX 文本里出现了 markdown 星号,页面上会显示成字面 **');
});
