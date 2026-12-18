import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
/** 只看代码行 —— 注释里要留痕说明旧写法错在哪(纪律 ②ʸ)。 */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

/**
 * ── 审计日志必须能翻到任意历史时点(2026-09-01 盘点 #1)────────────────────
 *
 * 原实现:读侧 `take: 100`,界面对这 100 条做**前端分页**。
 * 运营翻到第 5 页就到底了 —— 而那个翻页器让它看起来像是全部历史。
 * 更早的记录不是"翻不到",是根本没被取出来,页面上没有任何地方说这件事。
 * 而这一页正是回答「三个月前谁把单笔调额上限从 $1,000 改成 $500,000」的地方。
 *
 * 这一条钉三件事,**少任何一件缺陷都会以另一种形态回来**:
 *   ① 读侧不许再有硬上限;
 *   ② 界面不许再有前端分页(它就是"翻到底 = 全部"那个错觉的来源);
 *   ③ 到底/还有更多都要说出来(静默停住会被读成"就这么多")。
 */

const READ = 'src/lib/adminAuditList.ts';
const UI = 'src/app/admin/audit/AuditTable.tsx';
const API = 'src/app/api/admin/audit/route.ts';

test('#1 ① 读侧:游标分页,不许再有 take:100 这类硬上限', () => {
  const src = code(read(READ));
  assert.doesNotMatch(src, /take:\s*100\b/, '读侧又出现硬上限 —— 超过它的记录会再次变成够不着');
  assert.match(src, /cursor/, '读侧没有游标');
  assert.match(src, /take: limit \+ 1/, '没有"多取一条判还有没有更多" —— 那 hasMore 是怎么算的?');
  assert.match(src, /hasMore/, '读侧没有返回 hasMore');
  // 游标必须两段:只按 createdAt 的话,同一毫秒的多行会在翻页边界重复或漏掉
  assert.match(src, /createdAt: q\.cursor\.createdAt, id: \{ lt: q\.cursor\.id \}/,
    '游标没有 id 作为 tiebreaker —— 同一时刻的多行会在翻页边界重复或漏掉');
});

test('#1 ② 时区:与报表同源,平台侧显式用平台默认', () => {
  const src = code(read(READ));
  assert.match(src, /reportTzOf\(/,
    '审计的日界没走 reportTzOf —— 会按服务器时区切,导致"同一天"在审计页与报表页不是同一天(C-07)');
  assert.match(src, /accountScope\.tenantId === null \? DEFAULT_TZ_OFFSET_MIN/,
    '平台侧没有显式回落到平台默认时区 —— 平台的审计行 tenantId 是 null,没有租户可问');
});

test('#1 ③ 动作下拉的 distinct 限定在窗口内(否则每次开页全表扫)', () => {
  const src = code(read(READ));
  assert.match(src, /distinct: \['action'\]/, '没有 distinct 取动作选项');
  // 判据:facet 查询与列表**共用同一个 where 构造**,而那个 where 一定带时间窗
  assert.match(src, /listAuditActions[\s\S]{0,600}?filtersOf\(/,
    '动作选项没走带时间窗的 where —— 裸 DISTINCT 要扫该租户全部审计行,而且每次开页都跑');
});

test('#1 ④ 界面:不许有前端分页(那是"翻到底 = 全部"错觉的来源)', () => {
  const src = read(UI);
  assert.match(src, /pagination=\{false\}/, '表格没有显式关掉分页');
  assert.doesNotMatch(code(src), /pagination=\{\{/,
    '又出现前端分页 —— 服务端按游标给,前端再分页就会重现"翻到底就是全部"的错觉');
});

test('#1 ⑤ 界面:到底与"还有更多"都要说出来,且加载更多是真按钮', () => {
  const src = read(UI);
  assert.match(src, /加载更多/, '没有"加载更多"按钮');
  assert.match(src, /没有更多了/, '到底时没有明确提示 —— 静默停住会被读成"就这么多"');
  // 自动加载在某些环境一次都不回调,只做自动的话列表永远停在第一页且零提示
  assert.match(src, /onClick=\{loadMore\}/, '"加载更多"不是真按钮');
  // 空态要说清是**窗口内**没有,不是没有记录
  assert.match(src, /最近 \$\{days\} 天内没有操作记录/, '空态没说清这是时间窗内为空');
});

test('#1 ⑥ 接线:两侧页面都传首屏与选项,limit 不再被忽略', () => {
  for (const p of ['src/app/admin/audit/page.tsx', 'src/app/platform/audit/page.tsx']) {
    // 逐侧各钉一条 —— 合并的话删掉其中一侧照样绿(纪律 ②⁷)
    assert.match(code(read(p)), /initialHasMore=\{hasMore\}/, `${p} 没把 hasMore 传给表格`);
    assert.match(code(read(p)), /actions=\{actions\}/, `${p} 没把动作选项传给表格`);
  }
  const api = code(read(API));
  assert.match(api, /limit/, '接口没收 limit —— 它此前是被忽略的');
  assert.match(api, /cursorAt[\s\S]{0,200}?cursorId/, '接口没收两段游标');
});
