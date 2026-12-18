import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stripCommentsAndStrings } from '../scripts/scan-scale.mjs';
import { regionFrom } from './sliceAt';
import { APPROVAL_ACTIONS } from '../src/lib/approvalSpec';

/**
 * 风控告警 / 审批工作台 / 六合彩注单三张列表改服务端分页的**接线**(2026-09-18 战役「风控与审计整改」T03)。
 *
 * 查询本身「带不带分页」由 `test/scaleGuard.test.ts` ⑨ 钉(判法喂构造片段跑过两个方向);
 * 分页口径(第 N 页、总数、筛选后总数)由 `scripts/e2e-admin-list-paging.ts` 在真库上跑。
 * 这里钉的是那两处都看不见的一半 —— **接上了没有**(纪律 ②⁗):
 *   ① 「待处理告警」计数只有一份(T04 顶栏待办要调同一个函数);
 *   ② 接口把页码透传给读侧(不透传的话翻页永远拿第一页,而读侧的分页全对);
 *   ③ 三个页面都接了受控翻页器(不接的话服务端分了页,页面只看得到第一页);
 *   ④ 审批页页头「支持哪几类」从注册表来,不再手写。
 * 每张表各钉各的(纪律 ②⁷)。
 */

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥掉注释与字符串 —— 注释里写着「原来是……」,不许它参与判定。 */
const code = (p: string) => stripCommentsAndStrings(read(p)) as string;
/** 只剥注释、保留字符串(要看查询参数名 `'page'` 时用)。 */
const noComments = (p: string) => read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

// ── ① 待处理计数只有一份 ────────────────────────────────────────────────
test('① 风控「待处理」计数只有一份:列表读侧的 openCount 调 countOpenRiskFlags,文件里不再另写一次', () => {
  const f = 'src/lib/adminRiskList.ts';
  const src = code(f);
  const list = regionFrom(src, 'export async function listRiskFlags(', 'export async function countOpenRiskFlags(', '风控列表读侧');
  assert.match(list, /countOpenRiskFlags\(tenantFilter\)/, `${f}:listRiskFlags 没调 countOpenRiskFlags —— 角标与顶栏待办会各算一份`);
  // 计数条件 `status: 'OPEN'` 在字符串剥离后是 `status:       `,所以按「count( … OPEN」的原文数:只许出现在计数函数里。
  const raw = noComments(f);
  const openCounts = [...raw.matchAll(/riskFlag\.count\(\{ where: \{[^}]*status: 'OPEN'/g)].length;
  assert.equal(openCounts, 1, `${f}:「待处理」的 count 出现了 ${openCounts} 处 —— 应当只有 countOpenRiskFlags 那一处`);
  const counter = regionFrom(raw, 'export async function countOpenRiskFlags(', null, '风控待处理计数');
  assert.match(counter, /riskFlag\.count\(\{ where: \{ \.\.\.tenantFilter, status: 'OPEN' \} \}\)/,
    `${f}:countOpenRiskFlags 不再按 OPEN + 租户作用域计数`);
});

test('① 风控告警页的角标显示的就是接口 / 首屏返回的 openCount(不在页面里自己数)', () => {
  const f = 'src/app/admin/risk/RiskClient.tsx';
  const src = noComments(f);
  assert.match(src, /<Badge count=\{data\.openCount\}/, `${f}:角标不再读读侧给的 openCount`);
  assert.doesNotMatch(src, /flags\.filter\([^)]*OPEN/, `${f}:页面在本页行里自己数「待处理」—— 服务端分页之后那只是这一页的数`);
});

// ── ② 接口把页码透传给读侧 ───────────────────────────────────────────────
test('② 风控告警接口:page / pageSize 透传给 listRiskFlags', () => {
  const f = 'src/app/api/admin/risk/route.ts';
  const get = regionFrom(noComments(f), 'export async function GET(', 'export async function POST(', '风控接口 GET');
  assert.match(get, /listRiskFlags\(\{[^}]*page: sp\.get\('page'\), pageSize: sp\.get\('pageSize'\)/,
    `${f}:GET 没把页码透传给读侧 —— 翻页永远拿第一页`);
});

test('② 审批接口:page / pageSize 透传给 listApprovals,整份结果(含 total)原样返回', () => {
  const f = 'src/app/api/admin/approvals/route.ts';
  const get = regionFrom(noComments(f), 'export async function GET(', 'export async function POST(', '审批接口 GET');
  assert.match(get, /listApprovals\(\{[\s\S]*?page: sp\.get\('page'\), pageSize: sp\.get\('pageSize'\)/,
    `${f}:GET 没把页码透传给读侧`);
  assert.match(get, /return jsonOk\(data\)/, `${f}:GET 没把读侧结果整份返回 —— total 会丢,页脚只剩一页`);
});

test('② 六合彩注单接口:按页码取、总数与本页共用同一个 where', () => {
  const f = 'src/app/api/admin/lottery/bets/route.ts';
  const src = noComments(f);
  assert.match(src, /parseFundsPage\(url\.searchParams\.get\('page'\), url\.searchParams\.get\('pageSize'\)\)/,
    `${f}:没按 page / pageSize 解析分页`);
  assert.match(src, /prisma\.lotteryBet\.count\(\{ where \}\)/, `${f}:总数没用本页那一份 where —— 页脚与翻到底会对不上`);
  assert.match(src, /total, page, pageSize,/, `${f}:响应里没带 total —— 页面只看得到一页`);
});

// ── ③ 三个页面都接了受控翻页器 ───────────────────────────────────────────
const PAGES: [string, RegExp][] = [
  ['src/app/admin/risk/RiskClient.tsx', /pagination=\{serverPagination\(page, /],
  ['src/app/admin/approvals/ApprovalsClient.tsx', /pagination=\{serverPagination\(page, /],
  ['src/app/admin/lottery-bets/LotteryBetsClient.tsx', /pagination=\{serverPagination\(page, /],
];
for (const [f, pat] of PAGES) {
  test(`③ ${f.replace('src/app/admin/', '')}:表格接受控翻页器,取数带页码`, () => {
    const src = noComments(f);
    assert.match(src, pat, `${f}:表格没接 serverPagination —— 服务端分了页,页面只能看到第一页`);
    assert.match(src, /applyPageParams\(/, `${f}:取数没带页码参数`);
    assert.doesNotMatch(src, /pagination=\{\{ pageSize: 20/, `${f}:又回到前端分页的写法(翻的只是已取回的那一批)`);
  });
}

test('③ 审批页:页签切走即卸载 —— 切回来从第 1 页重新取', () => {
  const src = noComments('src/app/admin/approvals/ApprovalsClient.tsx');
  assert.match(src, /<Tabs\s+destroyOnHidden/, '审批页签没设 destroyOnHidden —— 切回来会停在上次翻到的页码、显示旧数据');
});

// ── ④ 审批页页头从注册表渲染 ─────────────────────────────────────────────
test('④ 审批页页头「支持哪几类」从注册表来:服务端页递注册表的名字,组件按它渲染', () => {
  assert.ok(APPROVAL_ACTIONS.length >= 6, `前置断言:注册表只有 ${APPROVAL_ACTIONS.length} 类 —— 读错了对象`);
  const page = noComments('src/app/admin/approvals/page.tsx');
  assert.match(page, /<ApprovalsClient actionLabels=\{APPROVAL_ACTIONS\.map\(\(a\) => a\.label\)\}[^>]*\/>/,
    '审批页没把注册表的动作名递给组件');
  const client = noComments('src/app/admin/approvals/ApprovalsClient.tsx');
  assert.match(client, /desc=\{`[^`]*\$\{actionLabels\.length\}[^`]*\$\{actionLabels\.join\('、'\)\}/,
    '页头说明不是从 actionLabels 渲染的 —— 又变回手写,加第七类时会再漂一次');
  // 手写旧句子不许回来(原文只列了四类:放行提现、调整余额、启用营销活动、群发消息)。
  assert.doesNotMatch(client, /放行提现、调整余额/, '手写的四类说明又回来了');
});
