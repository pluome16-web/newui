import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';

// 玩法规则 `LotteryRuleDoc` 的**读者白名单** + 「渲染配置只有一份」+ 接线(战役「六合彩修复」T16,PRD §3.2)。
//
// 规则另存一张小表的全部理由(审核 R-1):下注路由与 `placeBets` 每笔注各整行读一次配置,规则进了配置 =
// 每注白读 20KB。另开一张表的前提是**下注 / 读配置的路径读不到它** —— 这份守卫就是那个前提。
//
// 三道闸(与 `lotteryHistoryReaders.test.ts` 同一形状),白名单每一项都必须**真的命中**(自清洁):
//  ① Prisma 访问器 `.lotteryRuleDoc` —— 只许服务那一个文件;
//  ② 表名字面量 `LotteryRuleDoc`(裸 SQL / 类型 / 审计 targetType)—— 只许上报中心登记 + 后台接口;
//  ③ 引用服务 `lotteryRuleDoc`(不含纯层 `lotteryRuleDocSpec`)—— 只许后台接口 + 玩家原文接口 + 玩家首屏接口。
// 注释行不算。

const SVC = 'src/lib/lotteryRuleDoc.ts';
const ADMIN_API = 'src/app/api/admin/lottery/rules/route.ts';
const PLAYER_API = 'src/app/api/lottery/rules/route.ts';
const DRAWS_API = 'src/app/api/lottery/draws/route.ts';
const REPORTING = 'src/lib/reporting.ts';
const MD = 'src/lib/lotteryRuleMarkdown.ts';
const ADMIN_TAB = 'src/app/admin/lottery-config/RulesTab.tsx';
const PLAYER_PAGE = 'src/app/lottery/[code]/LotteryPlay.tsx';

const ALLOW = {
  accessor: [SVC],
  tableName: [REPORTING, ADMIN_API],
  service: [ADMIN_API, PLAYER_API, DRAWS_API],
} as const;

/** 去掉注释:块注释整段、`//` 开头的行、JSX 的 `{/* … *\/}`。 */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');
}
const read = (f: string) => code(readFileSync(f, 'utf8'));

const RULES: { key: keyof typeof ALLOW; what: string; re: RegExp }[] = [
  { key: 'accessor', what: 'Prisma 访问器 .lotteryRuleDoc', re: /\.lotteryRuleDoc\b/ },
  { key: 'tableName', what: '表名 LotteryRuleDoc(裸 SQL / 类型 / 字面量)', re: /\bLotteryRuleDoc\b/ },
  { key: 'service', what: '规则服务 lotteryRuleDoc', re: /from\s+['"](?:@\/lib|\.{1,2}(?:\/[\w.-]+)*)\/lotteryRuleDoc['"]/ },
];

const files = repoFiles(/^src\/.*\.(ts|tsx|mts|cts|js|mjs)$/);

test('前置:扫描面没塌,且本批新文件在集合里', () => {
  assert.ok(files.length >= 200, `扫描面塌了(只拿到 ${files.length} 个 src 文件)`);
  for (const f of [SVC, ADMIN_API, PLAYER_API, DRAWS_API, MD, ADMIN_TAB, PLAYER_PAGE]) assert.ok(files.includes(f), `扫描面里没有 ${f}`);
});

for (const rule of RULES) {
  test(`读者白名单:${rule.what} 只许出现在 ${ALLOW[rule.key].join(' · ')}`, () => {
    const hits = files.filter((f) => rule.re.test(read(f)));
    const outside = hits.filter((f) => !(ALLOW[rule.key] as readonly string[]).includes(f));
    assert.deepEqual(outside, [], `玩法规则表被白名单以外的文件读到了(${rule.what}):${outside.join('、')} —— `
      + '下注 / 结算 / 读配置的路径不许读它。确实要读,先回 PRD §3.2.2 说清为什么,再改白名单。');
    for (const f of ALLOW[rule.key]) {
      assert.ok(hits.includes(f), `白名单里的 ${f} 已经不再命中「${rule.what}」—— 把它从 ALLOW.${rule.key} 删掉(陈旧豁免会静默扩大成通行证)`);
    }
  });
}

// 与白名单重叠,但点名最承重的三处:这三处读到规则,就是「每笔注白读 20KB」原样回来了。
for (const [f, who] of [
  ['src/app/api/lottery/bet/route.ts', '下注路由'],
  ['src/lib/lottery.ts', 'placeBets / loadLotteryConfig 所在的 lottery.ts'],
  ['src/lib/lotteryConfig.ts', '六合彩配置口径 lotteryConfig.ts'],
] as const) {
  test(`热路径不读规则:${who}`, () => {
    const src = read(f);
    for (const r of RULES) assert.doesNotMatch(src, r.re, `${who}(${f})读到了玩法规则(${r.what})—— 规则不许进下注 / 读配置的路径`);
  });
}

test('首屏接口只问「有没有」,不读原文', () => {
  const draws = read(DRAWS_API);
  assert.match(draws, /hasRuleDoc\(user\.tenantId/, '近期开奖接口没有按会话租户调 hasRuleDoc —— hasRules 从哪来?');
  assert.doesNotMatch(draws, /getRuleDoc\(/, '近期开奖接口读了规则原文(getRuleDoc)—— 每次进页都会白读最多 20KB,原文要点开才取');
  const has = regionFrom(readFileSync(SVC, 'utf8'), 'export async function hasRuleDoc', '\n}\n', 'T16 · hasRuleDoc 函数体');
  assert.match(has, /select:\s*\{\s*id:\s*true\s*\}/, 'hasRuleDoc 没有只选 id —— 它会把原文一起读出来');
  assert.doesNotMatch(has, /content/, 'hasRuleDoc 里出现了 content —— 存在性判断不许碰原文');
});

test('玩家原文接口:租户取自会话,不收参数', () => {
  const src = read(PLAYER_API);
  assert.match(src, /getRuleDoc\(user\.tenantId\)/, '玩家规则接口没有按会话租户取');
  assert.doesNotMatch(src, /searchParams|req\.json|tenantId\s*[:=]\s*(?!user)/, '玩家规则接口从请求里取了参数 —— 租户只许来自会话');
});

test('后台接口:读写都复检 lottery.manage(页面不给按钮不算数)', () => {
  const src = read(ADMIN_API);
  assert.match(src, /ruleDocAccess\(/, '后台规则接口没用 ruleDocAccess 复检权限');
  assert.match(src, /if \(!canRead\) return jsonError\([^)]*403\)/, 'GET 没有按 canRead 拒绝');
  assert.match(src, /if \(!canWrite\) return jsonError\([^)]*403\)/, 'PUT 没有按 canWrite 拒绝');
});

test('渲染配置只有一份:react-markdown / remark-gfm 只许在 lotteryRuleMarkdown 里被引', () => {
  const re = /from\s+['"](?:react-markdown|remark-gfm|rehype-[\w-]+)['"]|require\(['"](?:react-markdown|remark-gfm|rehype-[\w-]+)['"]\)/;
  const hits = files.filter((f) => re.test(read(f)));
  assert.deepEqual(hits, [MD], `markdown 渲染器被 ${MD} 以外的文件直接引用:${hits.filter((f) => f !== MD).join('、')} —— 后台与玩家各配一份,运营预览看到的和玩家看到的会不一样`);
});

for (const [f, who] of [[ADMIN_TAB, '后台「玩法规则」预览'], [PLAYER_PAGE, '玩家六合彩页规则弹层']] as const) {
  test(`渲染配置只有一份:${who}渲染的是共用组件 LotteryRuleMarkdown`, () => {
    const src = read(f);
    assert.match(src, /import \{ LotteryRuleMarkdown \} from '@\/lib\/lotteryRuleMarkdown'/, `${who}(${f})没有引共用渲染组件`);
    assert.match(src, /<LotteryRuleMarkdown source=/, `${who}(${f})没有渲染共用渲染组件`);
  });
}

test('依赖:两个包锁确切版本,且没有 rehype-raw', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { dependencies: Record<string, string>; devDependencies?: Record<string, string> };
  assert.match(pkg.dependencies['react-markdown'] ?? '', /^9\.\d+\.\d+$/, 'react-markdown 应锁确切的 9.x 版本(不带 ^ / ~)');
  assert.match(pkg.dependencies['remark-gfm'] ?? '', /^4\.\d+\.\d+$/, 'remark-gfm 应锁确切的 4.x 版本(不带 ^ / ~)');
  const all = { ...pkg.dependencies, ...(pkg.devDependencies ?? {}) };
  assert.ok(!('rehype-raw' in all), 'package.json 里出现了 rehype-raw —— 玩法规则不许渲染原始 HTML');
});

test('接线:玩家入口只在配了规则时渲染,弹层是底部抽屉、标题「玩法规则」', () => {
  const src = read(PLAYER_PAGE);
  // 勘误(2026-09-23):手机那颗入口按 NFGG H5 设计稿挪到「我的投注」分区标题右端(`MyBets` 的 `onRules`),
  // 电脑端那颗在 `LotteryDesktop`。两端**各钉一条**:手机那条钉「没配规则就不传 onRules」+「不传就不渲染」两段接线。
  assert.match(src, /onRules=\{data\.hasRules \? \(\) => setRulesOpen\(true\) : undefined\}/, '手机「玩法规则」入口没有挂在 data.hasRules 条件下 —— 没配规则时入口也会出现');
  assert.match(src, /\{onRules && <button[^\n]*> 玩法规则<\/button>\}/, '手机「玩法规则」按钮不是「有 onRules 才渲染」');
  assert.match(read('src/app/lottery/[code]/LotteryDesktop.tsx'), /\{data\.hasRules && <button[^\n]*>玩法规则<\/button>\}/, '电脑端「玩法规则」入口没有挂在 data.hasRules 条件下');
  assert.match(src, /\{data\.hasRules && <RulesSheet /, '规则弹层没有挂在 data.hasRules 条件下');
  assert.match(src, /<Modal open=\{open\} onClose=\{onClose\} title="玩法规则"[^\n]*\bsheet>/, '规则弹层不是 ui/Modal 的 sheet 形态,或标题不是「玩法规则」');
  assert.match(src, /fetch\('\/api\/lottery\/rules'/, '规则原文没有走玩家规则接口取');
});

test('接线:六合彩配置页有「玩法规则」页签并渲染 RulesTab', () => {
  const client = read('src/app/admin/lottery-config/LotteryConfigClient.tsx');
  assert.match(client, /label: '玩法规则', children: <RulesTab canManage=\{canManage\}/, '六合彩配置页没有渲染「玩法规则」页签');
  const tab = read(ADMIN_TAB);
  assert.match(tab, /fetch\('\/api\/admin\/lottery\/rules'/, '「玩法规则」页签没有走后台规则接口');
  assert.match(tab, /ruleDocIntent\(text\)/, '「玩法规则」页签的字数 / 超限没有走纯层口径 —— 页面与接口两份口径会漂');
});
