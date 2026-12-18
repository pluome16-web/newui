// T09 守卫证伪:逐条把守卫守的那一项拆掉,只跑相关守卫,核「红了 + 报错点名那一项」,再按原字节恢复并比对。
// 恢复不走 git:每条证伪各读一份新鲜的原字节(纪律 ②⁵)。
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const ROOT = process.cwd();
const CASES = [
  { id: 'F01', file: 'src/lib/lottery.ts', from: 'skip: page.skip, take: page.take,', to: 'skip: page.skip, take: 100,', expect: /take 不是页码给的|写死的 take/, what: '期次分页的 take 改成写死 100' },
  { id: 'F02', file: 'src/lib/lottery.ts', from: "orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: page.skip", to: "orderBy: [{ createdAt: 'desc' }], skip: page.skip", expect: /只按创建时间排/, what: '期次分页去掉 id 兜底排序' },
  { id: 'F03', file: 'src/lib/lottery.ts', from: "where: { tenantId, lotteryCode, status: { in: [...REVIEW_QUEUE_STATUSES] } },\n    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],", to: "where: { tenantId, lotteryCode, status: { in: [...REVIEW_QUEUE_STATUSES] } },\n    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20,", expect: /待办被截断/, what: '开奖管理待办读口加 take: 20' },
  { id: 'F04', file: 'src/lib/lottery.ts', from: 'mergeIssueHits(exact, hits)', to: 'mergeIssueHits(null, hits)', expect: /精确命中没接进合并/, what: '期号搜索不再把精确命中接进合并' },
  { id: 'F05', file: 'src/app/api/admin/lottery/route.ts', from: "    if (query.view === 'invalid') return jsonError(`不认识的取数方式 view=${query.raw}`);\n", to: '', expect: /认不出来的 view 没有被拒/, what: '接口删掉「认不出的 view 拒绝」' },
  { id: 'F06', file: 'src/app/api/admin/lottery/route.ts', from: ': listDrawsPage(tid, query.page),', to: ': listReviewQueueDraws(tid).then((rows) => ({ rows, total: rows.length })),', expect: /期次管理的一页没接上 listDrawsPage/, what: '接口的 page view 接错读口' },
  { id: 'F07', file: 'src/app/admin/lottery/LotteryClient.tsx', from: "useLotteryAdmin('review')", to: "useLotteryAdmin('page')", expect: /开奖管理没有走待办取数/, what: '开奖管理改回按页取' },
  { id: 'F08', file: 'src/app/admin/lottery-config/LotteryConfigClient.tsx', from: "fetch('/api/admin/lottery?view=config')", to: "fetch('/api/admin/lottery')", expect: /LotteryConfigClient\.tsx|配置页没有只取配置/, what: '配置页改回裸取' },
  { id: 'F09', file: 'src/app/admin/lottery-bets/LotteryBetsClient.tsx', from: "new URLSearchParams({ view: 'issues', q })", to: "new URLSearchParams({ q })", expect: /期号下拉没有走服务端搜索/, what: '注单页期号下拉不再走 issues view' },
  { id: 'F10', file: 'src/app/admin/lottery-bets/LotteryBetsClient.tsx', from: 'onSearch={onSearchDraw}', to: '', expect: /期号下拉没有接搜索/, what: '注单页期号下拉拆掉 onSearch' },
  { id: 'F11', file: 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx', from: "{ title: '注数', dataIndex: 'betCount', width: DRAW_COL.betCount },", to: "{ title: '注数', dataIndex: 'betCount' },", expect: /期次表的列没有逐列引用 DRAW_COL/, what: '期次表「注数」列拆掉 width' },
  { id: 'F12', file: 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx', from: 'betCount: COL.num,', to: 'betCount: 90,', expect: /DRAW_COL\.betCount = 90 不是档位常量/, what: '期次表列宽表里拍一个裸数字' },
  { id: 'F13', file: 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx', from: 'scroll={{ x: DRAW_SCROLL_X }}', to: 'scroll={{ x: true }}', expect: /期次表的 scroll\.x 不是 DRAW_SCROLL_X/, what: '期次表 scroll.x 改回 true' },
  { id: 'F14', file: 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx', from: "{ title: '盈亏', width: DRAW_COL.pnl, render:", to: "{ title: '盈亏', width: DRAW_COL.pnl, render: undefined, x: 1 }, { title: '备注', width: DRAW_COL.pnl, render:", expect: /期次表有 12 列/, what: '期次表加一列但不登记宽度表' },
  { id: 'F15', file: 'src/app/admin/lottery/LotteryClient.tsx', from: 'issue: COL.tag, status: COL.tag, numbers: COL_NAME,', to: 'issue: 120, status: COL.tag, numbers: COL_NAME,', expect: /REVIEW_COL\.issue = 120 不是档位常量/, what: '待办表列宽表里拍一个裸数字' },
  { id: 'F16', file: 'src/app/admin/lottery/LotteryClient.tsx', from: "{ title: '期号', dataIndex: 'issue', width: REVIEW_COL.issue, ellipsis: true },", to: "{ title: '期号', dataIndex: 'issue', ellipsis: true },", expect: /开奖管理待办表的列没有逐列引用 REVIEW_COL/, what: '待办表「期号」列拆掉 width' },
  { id: 'F17', file: 'src/app/admin/lottery/LotteryClient.tsx', from: "title: '操作', width: REVIEW_COL.ops, fixed: 'right',", to: "title: '操作', width: REVIEW_COL.ops,", expect: /开奖管理待办表的操作列没有固定在右侧/, what: '待办表操作列拆掉 fixed right' },
  { id: 'F18', file: 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx', from: 'headerTitle={canManage ? <Button type="primary" onClick={() => setOpen(true)}>建期</Button> : undefined}', to: '', expect: /建期按钮不在期次表的 headerTitle 里/, what: '建期按钮拿出 headerTitle' },
  { id: 'F19', file: 'src/app/admin/lottery-draws/LotteryDrawsClient.tsx', from: '点「建期」开出第一期', to: '点上方「新建期次」开出第一期', expect: /叫运营点的按钮名与按钮文字「建期」不一致/, what: '空态文案按钮名改回「新建期次」' },
  { id: 'F20', file: 'src/lib/lotteryDrawListSpec.ts', from: "  return { view: 'invalid', raw: v.slice(0, DRAW_ISSUE_QUERY_MAX) };", to: "  return { view: 'page', page: parseFundsPage(sp.get('page'), sp.get('pageSize')) };", expect: /认不出来的 view 是错误/, what: '认不出的 view 回落成第一页' },
  { id: 'F21', file: 'src/lib/lotteryDrawListSpec.ts', from: 'return (exact ? [exact, ...rest] : rest).slice(0, limit);', to: 'return [...rest, ...(exact ? [exact] : [])].slice(0, limit);', expect: /精确命中的那一期一定排第一|精确命中的那一期不在第一位/, what: '精确命中不再排第一' },
  { id: 'F22', file: 'src/app/admin/lottery/LotteryClient.tsx', from: "const pending = draws.filter((d) => d.status === 'CLOSED' || d.status === 'ENTERED' || d.status === 'SETTLING');", to: "const pending = draws.filter((d) => d.status === 'CLOSED' || d.status === 'ENTERED' || d.status === 'SETTLING' || d.status === 'OPEN');", expect: /页面兜底筛选的状态/, what: '页面兜底筛选多出一档状态' },
  { id: 'F23', file: 'src/lib/lotteryDrawListSpec.ts', from: "export const REVIEW_QUEUE_STATUSES = [...LOTTERY_PENDING_STATUSES, 'SETTLING'] as const;", to: 'export const REVIEW_QUEUE_STATUSES = [...LOTTERY_PENDING_STATUSES] as const;', expect: /待办状态集合|CLOSED.*ENTERED.*SETTLING/, what: '待办状态集合丢掉结算中' },
];
const TESTS = ['test/lotteryDrawList.test.ts'];

const results = [];
for (const c of CASES) {
  const path = `${ROOT}/${c.file}`;
  const original = readFileSync(path); // 本条证伪自己的新鲜原字节
  const text = original.toString('utf8');
  const hits = text.split(c.from).length - 1;
  if (hits !== 1) { results.push({ id: c.id, what: c.what, error: `锚点命中 ${hits} 次,证伪未执行` }); continue; }
  writeFileSync(path, text.replace(c.from, c.to));
  let run;
  try {
    run = spawnSync('npx', ['tsx', '--test', ...TESTS], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } finally {
    writeFileSync(path, original);
  }
  const restored = Buffer.compare(readFileSync(path), original) === 0;
  const out = `${run.stdout}\n${run.stderr}`;
  const failed = [...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1]);
  const errors = [...out.matchAll(/error: (?:\|-\n\s*)?'?(.+)/g)].map((m) => m[1].slice(0, 160));
  results.push({
    id: c.id, what: c.what, exit: run.status, red: run.status !== 0, namesTarget: c.expect.test(out), restored,
    failedTests: failed, firstError: errors[0] ?? null,
  });
}
console.log(JSON.stringify(results, null, 2));
const bad = results.filter((r) => r.error || !r.red || !r.namesTarget || !r.restored);
console.log(bad.length ? `\n❌ 有 ${bad.length} 条证伪不合格:${bad.map((b) => b.id).join(', ')}` : `\n✅ ${results.length} 条证伪全部:红 + 点名 + 原字节恢复`);
process.exit(bad.length ? 1 : 0);
