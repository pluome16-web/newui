import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';

// 导入的历史开奖 `LotteryHistoryDraw` 的**读者白名单**(战役「六合彩修复」T15,PRD 2026-09-11-lottery-history-and-rules §3.1.2)。
//
// 为什么另开一张表:期次表被报表、仪表盘、营销回填几十处读着,导入的是**没有钱的历史**,
// 混进任何一处就是假数(报表多出几百期、返水按不存在的注单算)。另开一张表的前提是
// **只有明确要读它的地方才读得到** —— 这份守卫就是那个前提。报表 / 仪表盘 / 结算 / 返水 / 风控
// 里出现对它的读取即红,并点名文件。
//
// 三道闸,各管一种读法:
//  ① Prisma 访问器 `.lotteryHistoryDraw` —— 只许导入服务那一个文件;
//  ② 表名字面量 `LotteryHistoryDraw`(裸 SQL、Prisma 类型、审计 targetType)—— 只许上报中心登记 + 两个后台接口;
//  ③ 引用导入服务 `lotteryHistory`(不含纯层 `lotteryHistorySpec`)—— 只许两个后台接口 + 玩家近期开奖接口。
// 白名单里每一项都必须**真的命中**(自清洁):删掉某处引用后豁免还挂着,等于给那个文件留了一张通行证。
// 注释行不算(文档里写这个名字是正当的)。

const SVC = 'src/lib/lotteryHistory.ts';
const ADMIN_LIST = 'src/app/api/admin/lottery/history/route.ts';
const ADMIN_ONE = 'src/app/api/admin/lottery/history/[id]/route.ts';
const PLAYER = 'src/app/api/lottery/draws/route.ts';
const REPORTING = 'src/lib/reporting.ts';
// 演示「开奖版」首页(PRD 2026-09-23-mobile-demo-panel §11,PO 批):开奖卡上那一行「上期号码」与六合彩页同一个合并口径
// (已结算期 + 导入历史,`mergeRecentWithHistory`),所以首页读取层要读导入历史。**只做展示、只取最新一期**,
// 不进报表 / 仪表盘 / 结算 / 返水 / 风控 —— 与玩家端六合彩页(`PLAYER`)同一个性质。
const HOME = 'src/lib/homePage.ts';

const ALLOW = {
  accessor: [SVC],
  tableName: [REPORTING, ADMIN_LIST, ADMIN_ONE],
  service: [ADMIN_LIST, ADMIN_ONE, PLAYER, HOME],
} as const;

/** 去掉注释:块注释整段、`//` 开头的行、JSX 的 `{/* … *\/}`。行尾注释保守不剥(可能在字符串里)。 */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');
}

const RULES: { key: keyof typeof ALLOW; what: string; re: RegExp }[] = [
  { key: 'accessor', what: 'Prisma 访问器 .lotteryHistoryDraw', re: /\.lotteryHistoryDraw\b/ },
  { key: 'tableName', what: '表名 LotteryHistoryDraw(裸 SQL / 类型 / 字面量)', re: /\bLotteryHistoryDraw\b/ },
  { key: 'service', what: '导入服务 lotteryHistory', re: /from\s+['"](?:@\/lib|\.{1,2}(?:\/[\w.-]+)*)\/lotteryHistory['"]/ },
];

const files = repoFiles(/^src\/.*\.(ts|tsx|mts|cts|js|mjs)$/);

test('前置:扫描面没塌,且本批新文件在集合里', () => {
  assert.ok(files.length >= 200, `扫描面塌了(只拿到 ${files.length} 个 src 文件)`);
  for (const f of [SVC, ADMIN_LIST, ADMIN_ONE, PLAYER]) assert.ok(files.includes(f), `扫描面里没有 ${f}`);
});

for (const rule of RULES) {
  test(`读者白名单:${rule.what} 只许出现在 ${ALLOW[rule.key].join(' · ')}`, () => {
    const hits = files.filter((f) => rule.re.test(code(readFileSync(f, 'utf8'))));
    const outside = hits.filter((f) => !(ALLOW[rule.key] as readonly string[]).includes(f));
    assert.deepEqual(outside, [], `导入的历史开奖被白名单以外的文件读到了(${rule.what}):${outside.join('、')} —— `
      + '它不许进报表 / 仪表盘 / 结算 / 返水 / 风控。确实要读,先回 PRD §3.1.2 说清为什么,再改白名单。');
    for (const f of ALLOW[rule.key]) {
      assert.ok(hits.includes(f), `白名单里的 ${f} 已经不再命中「${rule.what}」—— 把它从 ALLOW.${rule.key} 删掉(陈旧豁免会静默扩大成通行证)`);
    }
  });
}

test('接线:开奖管理页恢复成两个 Tab,历史开奖页签被渲染,写权限走同一份口径', () => {
  const client = code(readFileSync('src/app/admin/lottery/LotteryClient.tsx', 'utf8'));
  assert.match(client, /<Tabs[\s>]/, '开奖管理页没有 Tabs 容器');
  assert.match(client, /label: '开奖录入 \/ 审核'/, '「开奖录入 / 审核」页签不见了');
  assert.match(client, /label: '历史开奖', children: <HistoryTab canWrite=\{canWriteHistory\}/, '「历史开奖」页签没渲染 HistoryTab,或写权限没传下去');
  const page = code(readFileSync('src/app/admin/lottery/page.tsx', 'utf8'));
  assert.match(page, /lotteryHistoryAccess\(/, '页面没用 lotteryHistoryAccess 算写权限 —— 页面与接口两份口径会漂');
  for (const f of [ADMIN_LIST, ADMIN_ONE]) {
    assert.match(code(readFileSync(f, 'utf8')), /lotteryHistoryAccess\(/, `${f} 没用 lotteryHistoryAccess 复检权限 —— 只读账号直接调接口就能写`);
  }
});
