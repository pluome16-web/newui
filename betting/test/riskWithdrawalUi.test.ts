import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { stripComments } from './riskFlagWriteScan';
import { COL, COL_NAME, COL_NOTE, COL_TEXT } from '../src/lib/adminColumnWidths';
import { withdrawalRiskMark } from '../src/lib/adminWithdrawalList';
import { riskCaseDurationText } from '../src/lib/riskDetailSpec';
import { riskReasonTypeCodes, SPLIT_WITHDRAWAL_FLAG } from '../src/lib/riskTypeLabels';

// 风控与提现三处小界面(2026-09-18 战役「风控与审计整改」T05,盘点 #13 · #17 · #26)。
// 四件事各钉各的(纪律 ②⁷:合成一条的话,删掉其中一处照样绿):
//   ① 风控告警「处理」:结论必填(前端拦 + 按钮说得出为什么)· 已处理的不许再处理(服务端条件更新)
//   ② 提现详情抽屉读**全部**原因,与列表悬停同一个函数
//   ③ 提现列表「风控」列三档(需审核 / 曾标记 / —),档位由读侧的纯函数算
//   ④ 风控告警页每列写宽度、scroll.x = 列宽之和

const ROOT = join(__dirname, '..');
const code = (f: string) => stripComments(readFileSync(join(ROOT, f), 'utf8'));
const RISK_PAGE = 'src/app/admin/risk/RiskClient.tsx';
const RISK_ROUTE = 'src/app/api/admin/risk/route.ts';
const WD_PAGE = 'src/app/admin/withdrawals/WithdrawalsManager.tsx';
const WD_LIST = 'src/lib/adminWithdrawalList.ts';

// ── ① 处理告警 ────────────────────────────────────────────────────────────────

test('① 接口:「处理」只对待处理的告警生效(条件更新),改到 0 行按「已被处理」拒绝', () => {
  const s = code(RISK_ROUTE);
  const resolve = regionFrom(s, "if (action === 'resolve') {", "if (action === 'ban'", '风控处理那一支');
  // 条件更新:where 里必须带「状态还是待处理」—— 没有这一条,已处理的告警还能再处理一次、
  // 上一位的结论被整段覆盖;两个人同时点也两个都「成功」。
  assert.match(resolve, /prisma\.riskFlag\.updateMany\(\{\s*where: \{[^}]*status: 'OPEN'[^}]*\}/,
    '处理告警没有按「状态必须还是待处理」做条件更新 —— 已处理的告警能再处理一次、原结论被覆盖');
  assert.doesNotMatch(resolve, /prisma\.riskFlag\.update\(/,
    '处理告警又用回了无条件 update —— 已处理的也能改');
  // 改到 0 行必须拒绝,且拒绝是业务错(DomainError 子类 → 原因透给运营),不是裸 Error(→ 500)。
  assert.match(resolve, /if \(claimed\.count === 0\) throw new RiskFlagAlreadyResolvedError\(\);/,
    '条件更新改到 0 行时没有拒绝 —— 第二个人会看到「已处理」的成功提示,而他的结论根本没写进去');
  assert.match(s, /class RiskFlagAlreadyResolvedError extends DomainError \{[\s\S]{0,200}?super\('该告警已被处理[^']*', 409\)/,
    '「已被处理」不是 409 的 DomainError —— 会被当成服务器错误,运营看不到真实原因');
  // 审计只在真的改到那一行之后写 —— 先写审计再判就会留下一条没发生过的「处理」记录。
  assert.ok(resolve.indexOf('claimed.count === 0') < resolve.indexOf('writeAudit('),
    '审计写在「是否改到那一行」的判定之前 —— 被拒的那次也会留下一条处理记录');
});

test('① 页面:处置结论必填 —— 文案不再写「可选」,空着时「确认处理」置灰并说得出为什么', () => {
  const s = code(RISK_PAGE);
  const modal = regionFrom(s, 'title="处理告警"', '</Modal>', '处理告警弹窗');
  assert.doesNotMatch(modal, /可选/, '处理弹窗还写着「可选」—— 服务端是必填的,运营第一次点确认大概率吃一个报错');
  assert.match(modal, /placeholder="处置结论\(必填\)…"/, '输入框没写明「必填」');
  // 置灰的按钮 Tooltip 直接包不会弹(disabled 不触发鼠标事件),要包在外层 span 上。
  assert.match(modal, /<Tooltip key="ok" title=\{RESOLVE_NOTE_REQUIRED\}>\s*<span style=\{\{ display: 'inline-block', cursor: 'not-allowed'[^}]*\}\}>\s*<Button type="primary" disabled>确认处理<\/Button>/,
    '结论为空时「确认处理」没有置灰,或置灰了却说不出为什么(Tooltip 要包在外层 span 上才弹得出来)');
  assert.match(modal, /resolveNote\.trim\(\) \?/, '「确认处理」可点与否不是按结论是否为空来定的');
  assert.match(s, /const RESOLVE_NOTE_REQUIRED = '请先填写处置结论/, '置灰原因的文案没了');
  // 提交函数自己也要挡(回车之类不经过按钮的提交),且不再把空串换成 undefined 往上送。
  const submit = regionFrom(s, 'async function submitResolve()', 'async function runScan()', 'submitResolve');
  assert.match(submit, /if \(!resolveFlag \|\| !resolveNote\.trim\(\)\) return;/, '提交函数没挡空结论');
  assert.doesNotMatch(submit, /\|\| undefined/, '提交时仍把空结论换成 undefined —— 那是「可选」时代的写法');
});

// ── ② 抽屉读全部原因,口径只有一份 ─────────────────────────────────────────────

test('② 提现详情抽屉的「风控标记」读全部原因,与列表悬停同一个函数', () => {
  const s = code(WD_PAGE);
  const drawer = regionFrom(s, 'label="风控标记"', 'label="提现单号"', '详情抽屉「风控标记」一格');
  assert.match(drawer, /riskReasonText\(detailRow\)/,
    '详情抽屉的风控标记没调 riskReasonText —— 一笔同时命中两类的提现,抽屉里只看得到一个原因');
  assert.doesNotMatch(drawer, /riskTypeLabel\(|detailRow\.riskType \?/,
    '详情抽屉又自己读单值 riskType 了 —— 那是「只显示最后写入的一个原因」的写法');
  // 列表悬停两档都走同一个函数。
  const col = regionFrom(s, "title: '风控'", "title: '金额'", '「风控」列');
  assert.equal((col.match(/riskReasonText\(w\)/g) ?? []).length, 2,
    '「风控」列的两档悬停没有都调 riskReasonText —— 两处文字会对不上');
});

test('② 原因口径只有一份:riskReasonText 只定义一次,登记表只在它里面被调', () => {
  const s = code(WD_PAGE);
  assert.equal((s.match(/function riskReasonText\(/g) ?? []).length, 1, 'riskReasonText 被定义了不止一次');
  const fn = regionFrom(s, 'function riskReasonText(', '\n}\n', 'riskReasonText 函数体');
  const inFn = (fn.match(/riskTypeLabel\(/g) ?? []).length;
  const total = (s.match(/riskTypeLabel\(/g) ?? []).length;
  assert.ok(inFn >= 2, `riskReasonText 里只找到 ${inFn} 处登记表调用 —— 守卫多半在空转`);
  assert.equal(total, inFn,
    `提现页在 riskReasonText 之外还有 ${total - inFn} 处自己拼原因名 —— 口径只许一份,别处一律调 riskReasonText`);
});

// ── ③ 列表「风控」列三档 ──────────────────────────────────────────────────────

test('③ 判定(喂真实数据形状):待审 / 放行过 / 被拒 / 存量 / 从未标记 各落在哪一档', () => {
  const twoReasons = [
    { type: 'large_withdrawal', severity: 'HIGH' },
    { type: 'promo_audit', severity: 'MEDIUM', ruleName: '首充送' },
  ];
  // 待审:风控标记还在、单子还是待审核。
  assert.deepEqual(
    withdrawalRiskMark({ riskReview: true, riskType: 'promo_audit', reviewReasons: twoReasons }, 'PENDING'),
    { mark: 'review', clearedBy: null, note: '请核实后再放行' });
  // 放行过:放行时 riskReview 被清成 false、写下 riskClearedBy(`withdrawals.ts` 放行那一句的形状)。
  for (const status of ['PROCESSING', 'COMPLETED']) {
    assert.deepEqual(
      withdrawalRiskMark({ riskReview: false, riskClearedBy: 'ops@t1.com', riskType: 'promo_audit', reviewReasons: twoReasons }, status),
      { mark: 'flagged', clearedBy: 'ops@t1.com', note: '由 ops@t1.com 放行' }, `放行后状态 ${status}`);
  }
  // 被拒:拒绝不清 riskReview,状态是 CANCELLED —— 原来仍显示「需审核」,而它已经不需要谁审了。
  assert.deepEqual(
    withdrawalRiskMark({ riskReview: true, riskType: 'large_withdrawal', reviewReasons: twoReasons.slice(0, 1) }, 'CANCELLED'),
    { mark: 'flagged', clearedBy: null, note: '未放行' });
  // 存量:只有单值 riskType、没有放行人 —— 不许说成「未放行」(那是反话)。
  assert.deepEqual(
    withdrawalRiskMark({ riskReview: false, riskType: 'large_withdrawal' }, 'COMPLETED'),
    { mark: 'flagged', clearedBy: null, note: '放行人未记录' });
  // 从未标记:没有任何风控痕迹(其余元数据不算)。
  assert.deepEqual(withdrawalRiskMark({ payoutCurrency: 'USDT', netCents: '1000' }, 'COMPLETED'),
    { mark: 'none', clearedBy: null, note: '' });
  assert.deepEqual(withdrawalRiskMark({ riskReview: false, reviewReasons: [] }, 'PENDING'),
    { mark: 'none', clearedBy: null, note: '' });
});

test('③ 接线:列表读侧把档位、放行人、处置说明带出去,页面「风控」列按档位画', () => {
  const list = code(WD_LIST);
  assert.match(list, /const risk = withdrawalRiskMark\(meta, t\.status\);/, '列表读侧没调 withdrawalRiskMark');
  for (const [field, src] of [['riskMark', 'risk.mark'], ['riskClearedBy', 'risk.clearedBy'], ['riskNote', 'risk.note']]) {
    assert.match(list, new RegExp(`${field}: ${src.replace('.', '\\.')},`), `列表读侧没把 ${field} 带出去 —— 页面拿不到这一档`);
  }
  const s = code(WD_PAGE);
  const col = regionFrom(s, "title: '风控'", "title: '金额'", '「风控」列');
  assert.doesNotMatch(col, /w\.riskReview/,
    '「风控」列又按 riskReview 判了 —— 放行时它被清成 false,放行过的单子会显示成「—」');
  assert.match(col, /w\.riskMark === 'review'[\s\S]*<Tag color="red">\{riskReasonTypeCodes\(w\)\.includes\(SPLIT_WITHDRAWAL_FLAG\) \? '拆单' : '需审核'\}<\/Tag>/,
    '待审那一档不是「需审核」(拆单要显示「拆单」,同一个 <Tag color="red"> 元素,不许多长一个标签)');
  assert.match(col, /w\.riskMark === 'flagged'[\s\S]*<Tag>曾标记<\/Tag>/, '放行过的单子没有「曾标记」这一档 —— 与从没被标记过的长得一模一样');
  assert.match(col, /<Text type="secondary">—<\/Text>/, '从未标记的格子没有占位「—」(一格元素数不许随数据变)');
  assert.match(col, /曾标记:\$\{w\.riskNote\}/, '「曾标记」的悬停没写是谁放行的');
});

test('③ riskReasonTypeCodes:读全部原因类型码(喂真实数据形状,不是 grep)', () => {
  // 有 reviewReasons 时返回全部类型码,不是只回落最后写入的单值 riskType。
  assert.deepEqual(
    riskReasonTypeCodes({ riskType: 'large_withdrawal', reviewReasons: [{ type: 'large_withdrawal' }, { type: 'split_withdrawal' }] }),
    ['large_withdrawal', 'split_withdrawal']);
  // 没有 reviewReasons(存量单)回落单值。
  assert.deepEqual(riskReasonTypeCodes({ riskType: 'large_withdrawal', reviewReasons: [] }), ['large_withdrawal']);
  // 什么都没有:空数组,不是抛错或 undefined。
  assert.deepEqual(riskReasonTypeCodes({}), []);
});

test('③ 拆单标签:「风控」列按 riskReasonTypeCodes 是否含 SPLIT_WITHDRAWAL_FLAG 分岔,两个方向各一条', () => {
  const s = code(WD_PAGE);
  const col = regionFrom(s, "title: '风控'", "title: '金额'", '「风控」列');
  assert.match(col, /riskReasonTypeCodes\(w\)\.includes\(SPLIT_WITHDRAWAL_FLAG\)/, '「风控」列没有判是否命中拆单,或判定没有读 riskReasonTypeCodes(与 riskReasonText 不同数据源)');
  assert.match(s, /import \{ riskTypeLabel, riskReasonTypeCodes, SPLIT_WITHDRAWAL_FLAG \} from '@\/lib\/riskTypeLabels';/,
    'SPLIT_WITHDRAWAL_FLAG / riskReasonTypeCodes 不是从登记表 riskTypeLabels 导入的 —— 两处代码可能各写各的字符串,拼错了不会报错');
  // 含拆单:命中分支必须是「拆单」;不含拆单:必须仍是「需审核」—— 两个方向都要能走到(纪律 ②⁷)。
  assert.deepEqual(riskReasonTypeCodes({ riskType: 'split_withdrawal', reviewReasons: [{ type: 'split_withdrawal' }] }).includes(SPLIT_WITHDRAWAL_FLAG), true);
  assert.deepEqual(riskReasonTypeCodes({ riskType: 'large_withdrawal', reviewReasons: [{ type: 'large_withdrawal' }] }).includes(SPLIT_WITHDRAWAL_FLAG), false);
});

// ── ④ 风控告警页列宽 ──────────────────────────────────────────────────────────

test('④ 风控告警页:每列都写宽度、取自档位,scroll.x = 列宽之和(不再是 max-content)', () => {
  const s = code(RISK_PAGE);
  const widthOf = (token: string): number => {
    const t = token.trim();
    if (t === 'COL_NAME') return COL_NAME;
    if (t === 'COL_TEXT') return COL_TEXT;
    if (t === 'COL_NOTE') return COL_NOTE;
    const ops = /^COL\.ops\((\d+)\)$/.exec(t);
    if (ops) return COL.ops(Number(ops[1]));
    const m = /^COL\.(\w+)$/.exec(t);
    if (m) {
      const v: unknown = (COL as unknown as Record<string, unknown>)[m[1]];
      if (typeof v === 'number') return v;
    }
    throw new Error(`列宽守卫认不出「${t}」—— 要么没取档位(写了裸数字),要么加了新档位没在这里补`);
  };
  const cols = regionFrom(s, 'const columns: ColumnsType<Flag> = [', '\n  ];', '风控告警列定义');
  // 「持续」列的表头带图例(2026-09-21 #35),`title:` 的值是 JSX 不是字符串字面量 ——
  // 同一个正则要认得出两种形态,否则这一列的 title 数不出来,导致 titles/widths 对不上。
  const titles = [...cols.matchAll(/title: (?:'([^']+)'|\()/g)].map((m) => m[1] ?? '(JSX 图例)');
  const widths = [...cols.matchAll(/width: ([^,\n]+)/g)].map((m) => widthOf(m[1]));
  assert.ok(titles.length >= 6, `只解析出 ${titles.length} 列 —— 守卫多半在空转`);
  assert.equal(widths.length, titles.length,
    `${titles.length} 列但只有 ${widths.length} 个 width —— 没写宽度的那列会吞掉大屏上多出来的全部宽度(1920 下「时间」列曾占 687px)`);
  const sum = widths.reduce((a, b) => a + b, 0);
  const decl = regionFrom(s, 'const RISK_TABLE_X = ', ';\n', '风控告警表宽常量').replace('const RISK_TABLE_X = ', '');
  const declared = decl.split('+').reduce((a, t) => a + widthOf(t), 0);
  assert.equal(declared, sum, `RISK_TABLE_X=${declared} ≠ 列宽之和 ${sum} —— 固定在右的操作列会盖住相邻列,或挂出无谓横滚条`);
  assert.match(s, /scroll=\{\{ x: RISK_TABLE_X \}\}/, '表格没把 RISK_TABLE_X 接到 scroll.x 上');
  assert.doesNotMatch(s, /max-content/, "还有 'max-content' —— 表格宽度不跟容器走,同屏各页宽度对不齐");
  // 与解析方式无关的一条事实:两边共用同一个 widthOf,解析器坏了会对称抵消,所以再钉量级。
  // 上界 2026-09-19 批 2 · T24 由 1300 放到 1400:列数 6 → 7(加了「持续」),详情列 240 → 320。
  // **这个区间守的是「解析坏了」,不是「列不许变宽」** —— 列宽该多少由档位与实机量出来的数定。
  assert.ok(sum >= 900 && sum <= 1400, `列宽之和 ${sum} 落在不合理区间 —— 多半是解析坏了`);
  assert.match(cols, /title: '操作',[\s\S]{0,80}?fixed: 'right'/, '操作列没固定在右 —— 1350 屏上表格横滚时要先拖到最右才能操作');
  // 「持续」挪到「详情」之前(2026-09-21 #34):累计到它必须落在可用表格宽度之内,不能再被
  // 固定在右的操作列盖住。用 titles 的下标序核对,而不是正则抓文本(那一列的 title 是 JSX)。
  const durationIdx = cols.indexOf("key: 'duration'");
  const detailIdx = cols.indexOf("title: '详情'");
  assert.ok(durationIdx >= 0 && detailIdx >= 0 && durationIdx < detailIdx,
    '「持续」列没有排在「详情」列之前 —— 累计宽度会又落进操作列盖住的区间');
  // 操作列左对齐(2026-09-21 #34):按钮数量随数据变(3 或 4 个),右对齐会让每行链接的
  // 起始位置左右漂移;左对齐后第一个链接恒定在同一列。
  const actionCol = regionFrom(s, "title: '操作',", 'render: (_, f) =>', '操作列定义');
  assert.doesNotMatch(actionCol, /align: 'right'/, '操作列还写着右对齐 —— 按钮数量随数据变,起始位置会跟着漂');
  assert.doesNotMatch(s, /justifyContent: 'flex-end'/, "操作列的 Space 还在往右对齐(flex-end)");
});

// ── ⑤ 「持续」首末相同只显示一段(#35)──────────────────────────────────────────

test('⑤ riskCaseDurationText:首末渲染文字相同只显示一段,不同才用箭头连(喂真实数据形状)', () => {
  // 不是行为型 / 未累加过:占位「—」。
  assert.equal(riskCaseDurationText(false, 65_000, 65_000), '—');
  // 首末毫秒不同、但渲成同一句话(61 秒与 90 秒都是「1 分钟前」)—— 只显示一段,不写两遍。
  assert.equal(riskCaseDurationText(true, 61_000, 90_000), '1 分钟前');
  // lastHitAgoMs 为 null 时回落 createdAgoMs(PRD §3.3「建了之后再没命中过」),同样只显示一段。
  assert.equal(riskCaseDurationText(true, 61_000, null), '1 分钟前');
  // 首末渲染文字确实不同(1 分钟前 → 2 小时前)时用箭头连,两段都要在。
  assert.equal(riskCaseDurationText(true, 61_000, 7_300_000), '1 分钟前 → 2 小时前');
});
