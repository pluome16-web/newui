import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom, fnBody } from './sliceAt';
import { repoFiles } from './scanFiles';
import {
  parseDrawListQuery, mergeIssueHits, isReviewQueueStatus, REVIEW_QUEUE_STATUSES, DRAW_ISSUE_SEARCH_LIMIT,
} from '../src/lib/lotteryDrawListSpec';

/**
 * 战役「六合彩修复」T09(2026-09-13):后台期次列表不许再把期次截到固定条数,
 * 期次表 / 开奖管理待办表按后台列宽规范,建期按钮与空态说同一个名字。
 *
 * 修前的形态:`GET /api/admin/lottery` 一律给「最近 100 期」,期次页、冲正入口、开奖管理待办表、
 * 注单页期号下拉**全都从这一份里取**,第 101 期以后在四处同时消失 —— 而 typecheck 与单测全绿。
 * 修前复现与修后行为由 `scripts/e2e-lottery-draw-list.ts`(HTTP,132 期)钉;这里钉口径与接线。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 滤掉整行注释(断言文本里常常就写着被扫的那个名字)。 */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const LOTTERY = code(read('src/lib/lottery.ts'));
const ROUTE = code(read('src/app/api/admin/lottery/route.ts'));
const SHARED = code(read('src/app/admin/lottery/LotteryShared.tsx'));
const DRAWS_PAGE = code(read('src/app/admin/lottery-draws/LotteryDrawsClient.tsx'));
const REVIEW_PAGE = code(read('src/app/admin/lottery/LotteryClient.tsx'));
const BETS_PAGE = code(read('src/app/admin/lottery-bets/LotteryBetsClient.tsx'));
const CONFIG_PAGE = code(read('src/app/admin/lottery-config/LotteryConfigClient.tsx'));

// ── ① 口径层:取哪一份由调用方显式说 ──────────────────────────────────────
test('① 不带 view = 期次管理的一页;页码 / 每页条数与资金列表同一个解析器(认不出来回落第一页)', () => {
  assert.deepEqual(parseDrawListQuery(new URLSearchParams('')), { view: 'page', page: { skip: 0, take: 20, page: 1, pageSize: 20 }, hideVoided: false });
  assert.deepEqual(parseDrawListQuery(new URLSearchParams('page=7&pageSize=20')), { view: 'page', page: { skip: 120, take: 20, page: 7, pageSize: 20 }, hideVoided: false });
  assert.deepEqual(parseDrawListQuery(new URLSearchParams('view=page&page=2&pageSize=50')), { view: 'page', page: { skip: 50, take: 50, page: 2, pageSize: 50 }, hideVoided: false });
  // 「隐藏已作废」(2026-09-24,PO 选它替代物理删除):只认 `1`,不带 = 不隐藏(接口默认给全集,开关默认打开由页面负责)。
  const hidden = parseDrawListQuery(new URLSearchParams('hideVoided=1'));
  assert.equal(hidden.view === 'page' && hidden.hideVoided, true);
  const notHidden = parseDrawListQuery(new URLSearchParams('hideVoided=true'));
  assert.equal(notHidden.view === 'page' && notHidden.hideVoided, false);
  const tooBig = parseDrawListQuery(new URLSearchParams('pageSize=100000'));
  assert.equal(tooBig.view === 'page' && tooBig.page.pageSize, 20, '每页条数没有上限 —— 一次请求就能把全部期次连同实时聚合拉走');
});

test('① review / issues / config 各是各的;**认不出来的 view 是错误,不回落成第一页**', () => {
  assert.deepEqual(parseDrawListQuery(new URLSearchParams('view=review')), { view: 'review' });
  assert.deepEqual(parseDrawListQuery(new URLSearchParams('view=config')), { view: 'config' });
  assert.deepEqual(parseDrawListQuery(new URLSearchParams('view=issues&q=%20L-0001%20')), { view: 'issues', q: 'L-0001' });
  assert.deepEqual(parseDrawListQuery(new URLSearchParams('view=issues')), { view: 'issues', q: '' });
  // 拼错一个字的调用方要当场报错 —— 回落成第一页的话,开奖管理会静默只拿到最新 20 期,
  // 很早就封盘的待录号期次从待办表里消失,正是本单要消灭的形态。
  assert.deepEqual(parseDrawListQuery(new URLSearchParams('view=reveiw')), { view: 'invalid', raw: 'reveiw' });
});

test('① 期号搜索:打全期号的那一期**一定排第一**,不会被搜索结果的条数挤掉', () => {
  const hits = Array.from({ length: DRAW_ISSUE_SEARCH_LIMIT }, (_, i) => ({ id: `h${i}`, issue: `x${i}` }));
  const exact = { id: 'old', issue: '1' };
  const merged = mergeIssueHits(exact, hits);
  assert.equal(merged.length, DRAW_ISSUE_SEARCH_LIMIT, '合并后超过了搜索条数上限');
  assert.equal(merged[0].id, 'old', '精确命中的那一期不在第一位 —— 它排在模糊匹配的第 N+1 位时就会被挤掉,运营打全了期号还选不到');
  const again = mergeIssueHits(hits[3], hits);
  assert.equal(again.filter((h) => h.id === 'h3').length, 1, '精确命中的那一期同时在模糊结果里时出现了两次');
  assert.equal(again[0].id, 'h3');
  assert.deepEqual(mergeIssueHits(null, hits).map((h) => h.id), hits.map((h) => h.id), '没有精确命中时不该改动模糊结果的顺序');
});

test('① 待办状态集合 = 待录号 / 待审核(与顶栏待办条同一份)+ 结算中', () => {
  assert.deepEqual([...REVIEW_QUEUE_STATUSES], ['CLOSED', 'ENTERED', 'SETTLING']);
  for (const s of ['OPEN', 'SCHEDULED', 'DRAFT', 'SETTLED', 'VOIDED', 'REVERSED']) assert.equal(isReviewQueueStatus(s), false, `${s} 被当成了待办`);
});

// ── ② 读口:没有一个会把期次截到固定条数 ────────────────────────────────
test('② 旧的「截最近 N 期」读口不许回来', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200 && files.includes('src/lib/lottery.ts'), `前置断言:扫描面塌了(${files.length})`);
  const offenders = files.filter((f) => /\blistDraws\s*\(/.test(code(read(f))));
  assert.deepEqual(offenders, [], `又有代码在调 listDraws(…) —— 那个读口按创建时间截最近 N 期,第 N+1 期以后在后台消失:${offenders.join(', ')}`);
});

test('② listDrawsPage 只有「页」没有「上限」:take / skip 来自页码,排序带 id 兜底,总数按全集数', () => {
  const body = fnBody(LOTTERY, 'listDrawsPage', 'T09 · 期次管理分页读口');
  assert.match(body, /take: page\.take/, 'listDrawsPage 的 take 不是页码给的 —— 翻页取不到最早那一期');
  assert.match(body, /skip: page\.skip/, 'listDrawsPage 没有 skip —— 每一页取到的都是第一页');
  assert.doesNotMatch(body, /take:\s*\d/, 'listDrawsPage 里出现了写死的 take 数字 —— 期次又被截到固定条数');
  assert.match(body, /orderBy: \[\{ createdAt: 'desc' \}, \{ id: 'desc' \}\]/,
    '期次分页只按创建时间排 —— 同一时刻建的几期会在两页之间重复或丢失(夹具里 L-0050…L-0054 就是这一档)');
  assert.match(body, /lotteryDraw\.count\(/, '没有按全集数总数 —— 页脚「共 N 条」会写成这一页的条数');
});

test('② listReviewQueueDraws 取全部待办:没有 take,状态集合单源', () => {
  const body = fnBody(LOTTERY, 'listReviewQueueDraws', 'T09 · 开奖管理待办读口');
  assert.doesNotMatch(body, /\btake:/, '开奖管理的待办被截断了 —— 很早就封盘、一直没录号的那一期会从待办表里消失');
  assert.match(body, /status: \{ in: \[\.\.\.REVIEW_QUEUE_STATUSES\] \}/, '待办的状态集合没有用 REVIEW_QUEUE_STATUSES,是另写的一份');
});

test('② searchDrawIssues:条数只用具名上限,并且精确命中接进了合并', () => {
  const body = fnBody(LOTTERY, 'searchDrawIssues', 'T09 · 期号搜索读口');
  const takes = [...body.matchAll(/take:\s*([\w.]+)/g)].map((m) => m[1]);
  assert.deepEqual(takes, ['DRAW_ISSUE_SEARCH_LIMIT'], `期号搜索的 take 应只有具名上限一处,实为 ${JSON.stringify(takes)}`);
  assert.match(body, /findFirst\(\{ where: \{ tenantId, lotteryCode, issue: q \}/, '没有按期号精确查那一期 —— 最早那一期打全期号也可能选不到');
  assert.match(body, /mergeIssueHits\(exact, hits\)/, '精确命中没接进合并 —— 查到了也不在结果里');
});

// ── ③ 接口:每个 view 接到对的读口 ────────────────────────────────────
test('③ GET 按 view 分派:page → listDrawsPage · review → listReviewQueueDraws · issues → searchDrawIssues · config 不碰期次', () => {
  const get = fnBody(ROUTE, 'GET', 'T09 · 后台六合彩 GET');
  assert.match(get, /parseDrawListQuery\(new URL\(req\.url\)\.searchParams\)/, 'GET 没有按 view 解析请求 —— 四个消费方又会拿同一份');
  assert.match(get, /if \(query\.view === 'invalid'\) return jsonError\(/, '认不出来的 view 没有被拒 —— 拼错的调用方会静默拿到第一页');
  assert.match(get, /query\.view === 'config'\) return jsonOk\(\{ config: configView\(await loadLotteryConfig\(tid\)\) \}\)/, '配置 view 没有提前返回 —— 配置页又在白拉期次');
  assert.match(get, /query\.view === 'issues'\) return jsonOk\(await searchDrawIssues\(tid, query\.q\)\)/, '期号搜索没接上 searchDrawIssues');
  assert.match(get, /query\.view === 'review'\s*\?\s*listReviewQueueDraws\(tid\)/, '开奖管理的待办没接上 listReviewQueueDraws');
  assert.match(get, /:\s*listDrawsPage\(tid, query\.page, undefined, \{ hideVoided: query\.hideVoided \}\)/, '期次管理的一页没接上 listDrawsPage(或「隐藏已作废」没传下去)');
  assert.match(get, /total: listed\.total/, '响应里没有总数 —— 期次管理页脚没法说「共 N 条」');
  assert.doesNotMatch(get, /\blimit:\s*\d|\btake:\s*\d/, 'GET 里又出现了写死的条数');
});

// ── ④ 消费方:每一处都显式说要哪一份 ────────────────────────────────────
test('④ 没有任何页面再裸取 GET /api/admin/lottery(不带 view 的 GET 就是期次管理的第一页)', () => {
  const files = repoFiles(/^src\/app\/.*\.tsx$/);
  assert.ok(files.includes('src/app/admin/lottery-bets/LotteryBetsClient.tsx'), '前置断言:扫描面里没有注单页');
  const offenders = files.filter((f) => /fetch\('\/api\/admin\/lottery'\)/.test(code(read(f))));
  assert.deepEqual(offenders, [], `这些页面裸取了 GET /api/admin/lottery —— 它们拿到的只是最新 20 期:${offenders.join(', ')}`);
});

test('④ 期次管理 = 分页;开奖管理 = 全部待办(两页各钉一条)', () => {
  assert.match(DRAWS_PAGE, /useLotteryAdmin\('page', \{ hideVoided \}\)/, '期次管理没有走分页取数(或没带「隐藏已作废」开关)');
  assert.match(SHARED, /if \(hideVoided\) qs\.set\('hideVoided', '1'\)/, '「隐藏已作废」开关没拼进查询 —— 开关在、列表照旧全给(假配置面)');
  assert.match(REVIEW_PAGE, /useLotteryAdmin\('review'\)/, '开奖管理没有走待办取数 —— 很早封盘的待录号期次会从待办表里消失');
  assert.match(SHARED, /view === 'review' \? new URLSearchParams\(\{ view: 'review' \}\) : applyPageParams\(/, '取数 hook 没按页面要的那一份拼查询');
});

test('④ 开奖管理页里那道兜底筛选与待办状态集合是同一组状态', () => {
  // 页面上还留着一道按状态筛(结算中那一行不许消失,T03 守卫钉着那一行);它必须与接口给的是同一组。
  const line = regionFrom(REVIEW_PAGE, 'const pending = draws.filter', '\n', 'T09 · 待办表兜底筛选');
  const statuses = [...line.matchAll(/d\.status === '(\w+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(statuses, [...REVIEW_QUEUE_STATUSES].sort(), `页面兜底筛选的状态 ${statuses} 与接口待办集合 ${REVIEW_QUEUE_STATUSES} 不一致 —— 一边多一档,那一档的期次不是被接口漏掉就是被页面筛掉`);
});

test('④ 注单页期号下拉:服务端搜索、不在前端筛', () => {
  assert.match(BETS_PAGE, /new URLSearchParams\(\{ view: 'issues', q \}\)/, '期号下拉没有走服务端搜索');
  const select = regionFrom(BETS_PAGE, "placeholder=\"期号(可输入搜索)\"", '/>', 'T09 · 期号下拉');
  assert.match(select, /onSearch=\{onSearchDraw\}/, '期号下拉没有接搜索 —— 只能从最新几期里挑');
  assert.match(BETS_PAGE, /<Select allowClear showSearch filterOption=\{false\} placeholder="期号\(可输入搜索\)"/, '期号下拉在前端再筛一遍 —— 服务端给回来的结果会被 label 匹配再滤一次');
});

test('④ 六合彩配置页只要配置', () => {
  assert.match(CONFIG_PAGE, /fetch\('\/api\/admin\/lottery\?view=config'\)/, '配置页没有只取配置 —— 每次打开都白拉期次并实时聚合注单');
});

// ── ⑤ 两张表按列宽规范 ─────────────────────────────────────────────
/** 解析 `const NAME = { key: COL.x, … } as const;` 的键与值。 */
function colTable(src: string, name: string) {
  const blk = regionFrom(src, `const ${name} = {`, '} as const;', `T09 · ${name}`);
  const entries = [...blk.matchAll(/(\w+): ([\w.()]+)/g)].map((m) => [m[1], m[2]] as const);
  return { blk, entries };
}

for (const [label, src, table, scrollVar, colsStart, colsEnd] of [
  ['期次表', DRAWS_PAGE, 'DRAW_COL', 'DRAW_SCROLL_X', '<AdminTable reload={reload} rowKey="id" dataSource={draws}', ']}  locale='],
  ['开奖管理待办表', REVIEW_PAGE, 'REVIEW_COL', 'REVIEW_SCROLL_X', '<AdminTable reload={reload} rowKey="id" dataSource={pending}', ']}  locale='],
] as const) {
  test(`⑤ ${label}:每列写 width 且取档位,scroll.x = 列宽之和`, () => {
    const { entries } = colTable(src, table);
    assert.ok(entries.length >= 5, `前置断言:${table} 只解析出 ${entries.length} 个键`);
    for (const [k, v] of entries) {
      assert.match(v, /^(COL\.(tag|num|money|datetime|shortId|chain|select|ops\(\d\))|COL_NAME|COL_TEXT|COL_NOTE)$/, `${table}.${k} = ${v} 不是档位常量 —— 列宽要取 adminColumnWidths 的档位,不许拍数字`);
    }
    assert.match(src, new RegExp(`const ${scrollVar} = Object\\.values\\(${table}\\)\\.reduce\\(\\(a, b\\) => a \\+ b, 0\\);`), `${scrollVar} 不是 ${table} 各列之和`);
    const cols = regionFrom(src, colsStart, colsEnd, `T09 · ${label}列定义`);
    assert.match(cols, new RegExp(`scroll=\\{\\{ x: ${scrollVar} \\}\\}`), `${label}的 scroll.x 不是 ${scrollVar}(写 true / max-content 时列宽会静默失效)`);
    const titles = [...cols.matchAll(/\btitle: '([^']+)'/g)].map((m) => m[1]);
    const widths = [...cols.matchAll(new RegExp(`\\bwidth: ${table}\\.(\\w+)`, 'g'))].map((m) => m[1]);
    assert.equal(titles.length, entries.length, `${label}有 ${titles.length} 列(${titles.join('、')}),而 ${table} 登记了 ${entries.length} 个宽度 —— 列宽之和与真实列对不上,横滚宽度会错`);
    assert.deepEqual([...widths].sort(), entries.map(([k]) => k).sort(), `${label}的列没有逐列引用 ${table}(引用了 ${widths.join('、')})`);
    assert.doesNotMatch(cols, /\bwidth: \d/, `${label}里有列写了裸数字宽度`);
    assert.match(cols, new RegExp(`title: '操作', width: ${table}\\.ops, fixed: 'right'`), `${label}的操作列没有固定在右侧 —— 横滚时运营要先把表拖到最右边`);
  });
}

test('⑤ 开奖管理待办表已换成 AdminTable(不再是裸 antd Table)', () => {
  assert.doesNotMatch(REVIEW_PAGE, /<Table rowKey="id" dataSource=\{pending\}/, '待办表又回到了裸 antd Table');
});

// ── ⑥ 建期按钮在列表工具栏,空态说的是同一个名字 ─────────────────────────
test('⑥ 建期按钮进期次表 headerTitle;空态文案里的按钮名 = 按钮文字', () => {
  // 2026-09-24:工具栏左侧多了「隐藏已作废」开关,建期按钮仍是 headerTitle 里的第一样。
  const m = DRAWS_PAGE.match(/headerTitle=\{\(\s*<Space wrap>\s*\{canManage && <Button type="primary" onClick=\{\(\) => setOpen\(true\)\}>([^<]+)<\/Button>\}/);
  assert.ok(m, '建期按钮不在期次表的 headerTitle 里(规范:新建类主操作放列表工具栏左侧)');
  const label = m![1];
  assert.doesNotMatch(DRAWS_PAGE, /style=\{\{ marginBottom: 12 \}\}>建期</, '表格上方还留着一颗建期按钮');
  const empty = DRAWS_PAGE.match(/emptyText: <AdminEmpty text="([^"]+)"/);
  assert.ok(empty, '前置断言:期次表没有空态文案');
  assert.ok(empty![1].includes(`「${label}」`), `空态文案「${empty![1]}」叫运营点的按钮名与按钮文字「${label}」不一致`);
});
