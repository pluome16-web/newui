import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { APPROVAL_ACTIONS, parseApprovalConfig, requiredFor, isAlwaysOnAction } from '../src/lib/approvalSpec';
import { APPROVAL_ACTION_LABELS, approvalActionLabel } from '../src/lib/approvalLabels';
import {
  CALM_HEADLINE, HEADLINE_SHOWN, summarizeSingleOperator,
} from '../src/lib/approvalSingleOperator';
import { renderAuditDetail } from '../src/lib/auditDetailSpec';
import { COL, COL_BRIEF, COL_NAME, COL_TEXT } from '../src/lib/adminColumnWidths';

/**
 * 审批页三件事(2026-09-21 战役「风控与审计整改」T42 / T44):
 *   ① 表格合规(列宽取自档位 · `scroll.x` = 列宽之和 · 一格一行、行高逐行一致);
 *   ② 常驻「当前单人操作」条 —— 判定口径在纯层 `approvalSingleOperator`,这里**喂真实配置形状跑**;
 *   ③ 审批动作的中文名只有一份(零依赖叶子 `approvalLabels`),审计页每一类事项都显示中文名。
 *
 * 判定口径(纯层)按行为钉(纪律 ②ˣ);页面与接口的接线按源码钉(纪律 ②⁗),每一处各钉各的(②⁷)。
 */

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const noComments = (p: string) =>
  read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

// ═════════════════════════════════════════════════════════════════════════════
// ② 单人操作条的判定口径 —— 喂真实配置形状
// ═════════════════════════════════════════════════════════════════════════════

/** 从库里 `tenant.config.approvals` 的原始形状出发(与运行时 `loadApprovalConfig` 同一个解析器)。 */
const cfgOf = (raw: unknown) => parseApprovalConfig(raw);
const keysOf = (items: { key: string }[]) => items.map((i) => i.key);
const ALWAYS_ON = APPROVAL_ACTIONS.filter((a) => isAlwaysOnAction(a.key)).map((a) => a.key as string);
const NOT_ALWAYS_ON = APPROVAL_ACTIONS.filter((a) => !isAlwaysOnAction(a.key)).map((a) => a.key as string);

test('前置:注册表里既有固定开启的、也有跟着总开关走的(缺一边,下面的差异用例就走不到那一行)', () => {
  assert.ok(ALWAYS_ON.length >= 1, '注册表里没有固定开启的动作了 —— 「固定开启不受总开关管」那组用例会空转');
  assert.ok(NOT_ALWAYS_ON.length >= 2, '跟着总开关走的动作不足两类 —— 「单独调到 0 / 调到 2」的用例没法区分');
  assert.ok(ALWAYS_ON.includes('lottery.void'));
});

test('② 总开关关着(默认):跟着总开关走的每一类都是「一人直接执行」;固定开启的仍要别人批', () => {
  const s = summarizeSingleOperator(cfgOf({ enabled: false, required: {} }));
  assert.equal(s.tone, 'warning');
  assert.deepEqual(keysOf(s.solo).sort(), [...NOT_ALWAYS_ON].sort(), '总开关关着时,单人执行的应该正好是「不固定开启」的那些类');
  assert.deepEqual(keysOf(s.multi).sort(), [...ALWAYS_ON].sort(), '固定开启的(六合彩作废等)总开关关着也要别人批,不许算进单人执行');
  // 固定开启的下限是 1:即使配置里被写成 0,分组也不能把它当成单人
  const zero = summarizeSingleOperator(cfgOf({ enabled: false, required: { 'lottery.void': 0 } }));
  assert.ok(keysOf(zero.multi).includes('lottery.void'), '固定开启的被配成 0,竟然算成了单人执行');
});

test('② 总开关关着:配置字段缺失 / 写坏(null、空串)时口径与运行时一致,不静默变成「单人」或「多人」', () => {
  // 缺整个 approvals:总开关视为关
  assert.equal(summarizeSingleOperator(cfgOf(undefined)).tone, 'warning');
  assert.equal(summarizeSingleOperator(cfgOf(null)).tone, 'warning');
  // 总开关开着而某一类写成 null:回落全局默认 1(不是 0)—— 那一类仍是多人,不能误报成单人
  const s = summarizeSingleOperator(cfgOf({ enabled: true, required: { 'user.adjust': null, 'promo.activate': '' } }));
  assert.equal(s.tone, 'calm', 'null / 空串被当成了 0(单人)—— `Number(null)` 那个老坑');
});

test('② 总开关开着、全用默认:所有类都需要别人批 → 平静态,文案是固定一句', () => {
  const s = summarizeSingleOperator(cfgOf({ enabled: true, required: {} }));
  assert.equal(s.tone, 'calm');
  assert.equal(s.headline, CALM_HEADLINE);
  assert.equal(s.headline, '当前所有受控操作都需要别人批准后才生效');
  assert.equal(s.solo.length, 0);
  assert.equal(s.multi.length, APPROVAL_ACTIONS.length, '每一类动作都要落进「多人」这一组,一类不能少');
  assert.equal(s.detail, '', '平静态没有展开内容');
});

test('② 总开关开着,只有一类被单独调成 0:警示态,且只点这一类的名字', () => {
  const s = summarizeSingleOperator(cfgOf({ enabled: true, required: { 'withdrawal.approve': 0 } }));
  assert.equal(s.tone, 'warning');
  assert.deepEqual(keysOf(s.solo), ['withdrawal.approve']);
  assert.equal(s.multi.length, APPROVAL_ACTIONS.length - 1);
  assert.match(s.headline, /当前有 1 类操作由一人直接执行/);
  assert.match(s.headline, /提现放行/);
  assert.ok(!s.headline.includes('等'), '只有一类时不该出现「等」');
});

test('② 总开关开着,某类调到 2 人:仍是多人(平静态),所需人数原样带出来', () => {
  const s = summarizeSingleOperator(cfgOf({ enabled: true, required: { 'user.adjust': 2 } }));
  assert.equal(s.tone, 'calm');
  assert.equal(s.multi.find((i) => i.key === 'user.adjust')?.required, 2);
});

test('② 固定开启不受总开关管:总开关关着时把它调到 3,分组里仍是「多人」且人数是 3', () => {
  const s = summarizeSingleOperator(cfgOf({ enabled: false, required: { 'lottery.void': 3 } }));
  const item = s.multi.find((i) => i.key === 'lottery.void');
  assert.ok(item, '固定开启的那一类没出现在「多人」一组');
  assert.equal(item!.required, 3);
  assert.equal(item!.alwaysOn, true);
});

test('② 分组口径 = 运行时 `requiredFor`:逐类核对,不许分组与运行时各说各的', () => {
  const raws: unknown[] = [
    { enabled: false, required: {} },
    { enabled: true, required: {} },
    { enabled: true, required: { 'user.adjust': 0, 'promo.activate': 2, 'lottery.void': 0 } },
    { enabled: false, required: { 'user.adjust': 5, 'promo.applicationApprove': 4 } },
  ];
  for (const raw of raws) {
    const cfg = cfgOf(raw);
    const s = summarizeSingleOperator(cfg);
    // 每一类恰好出现一次
    assert.deepEqual([...keysOf(s.solo), ...keysOf(s.multi)].sort(), APPROVAL_ACTIONS.map((a) => a.key as string).sort());
    for (const i of [...s.solo, ...s.multi]) {
      assert.equal(i.required, requiredFor(cfg, i.key), `${i.key} 的所需人数与运行时不一致`);
      assert.equal(s.solo.includes(i), requiredFor(cfg, i.key) === 0, `${i.key} 落错了组`);
    }
  }
});

test('② 文案:警示态最多列前几类的名字,超出的以「等」收尾;展开说明写全部', () => {
  const s = summarizeSingleOperator(cfgOf({ enabled: false, required: {} }));
  assert.ok(s.solo.length > HEADLINE_SHOWN, '前置:默认配置下单人执行的类数应多于条上能列的');
  assert.match(s.headline, new RegExp(`^当前有 ${s.solo.length} 类操作由一人直接执行,没有第二人确认:`));
  assert.ok(s.headline.endsWith(' 等'));
  for (const i of s.solo.slice(0, HEADLINE_SHOWN)) assert.ok(s.headline.includes(i.label), `条上没列出 ${i.label}`);
  for (const i of s.solo.slice(HEADLINE_SHOWN)) assert.ok(!s.headline.includes(i.label), `${i.label} 不该出现在条上(应该点开才看全)`);
  for (const i of s.solo) assert.ok(s.detail.includes(i.label), `展开说明里没有 ${i.label}`);
  for (const i of s.multi) assert.ok(s.detail.includes(i.label), `展开说明里没说 ${i.label} 仍需要别人批`);
});

test('② 文案:后台文案不写 markdown 记号、不指方位词', () => {
  const texts: string[] = [];
  for (const raw of [{ enabled: false }, { enabled: true }, { enabled: true, required: { 'user.adjust': 0 } }]) {
    const s = summarizeSingleOperator(cfgOf(raw));
    texts.push(s.headline, s.detail);
  }
  for (const t of texts) {
    assert.doesNotMatch(t, /[*`#]/, `文案里有 markdown 记号:${t}`);
    assert.doesNotMatch(t, /上方|下方|左侧|右侧|左边|右边|上面|下面|右上角|左上角|右下角|左下角/, `文案里指了方位:${t}`);
  }
});

// ── 接线:纯层 → 接口 → 页面 ────────────────────────────────────────────────
test('② 接线(接口):配置接口 GET 用纯层算好、按**已保存的**配置(loadApprovalConfig 那一份)交给页面', () => {
  const route = noComments('src/app/api/admin/approvals/config/route.ts');
  const get = regionFrom(route, 'export async function GET(', 'const putSchema', '配置接口 GET');
  assert.match(get, /singleOperator: summarizeSingleOperator\(cfg\)/, '接口没把单人操作的判定结果递给页面');
  assert.match(get, /const cfg = await loadApprovalConfig\(tenantId\)/, '判定喂的不是已保存的配置');
  assert.match(route, /import \{ summarizeSingleOperator \} from '@\/lib\/approvalSingleOperator'/);
});

test('② 接线(页面):页面只渲染接口给的结果 —— 不在浏览器里另算,也不引判定文件(它的依赖链客户端引不进)', () => {
  const client = noComments('src/app/admin/approvals/ApprovalsClient.tsx');
  assert.match(client, /<SingleOperatorBar s=\{cfg\.singleOperator\} \/>/, '页面没渲染单人操作条');
  assert.ok(!/approvalSingleOperator|approvalSpec/.test(client), '页面引了判定 / 注册表文件 —— 客户端另算一份,或者把 node:crypto 拽进浏览器');
  assert.ok(!/requiredFor|needsApproval/.test(client), '页面自己在算需要几人批');
});

// 2026-09-22 拆页:「审批设置」从这一页搬到独立页面 `/admin/approval-settings`
// (`src/app/admin/approval-settings/ApprovalSettingsClient.tsx`)。这条原来钉的是
// 「条在页头之后、设置卡之前」+「链接指向同页锚点」—— 拆页之后设置卡不在这个文件里了,
// 链接也改成真实跳转(不再是 `#anchor` 滚动)。设置卡自身的表格合规挪到下面
// 「④ 审批设置页」那组,这里只钉「待办页」还剩下的这半:条在页头之后、链接指向设置页地址。
test('② 页面:条在页头下方;警示态用 warning、平静态用 success;带跳转到「审批设置」页的链接', () => {
  const client = noComments('src/app/admin/approvals/ApprovalsClient.tsx');
  const barAt = client.indexOf('<SingleOperatorBar s={cfg.singleOperator} />');
  const headerAt = client.indexOf('<AdminPageHeader');
  assert.ok(headerAt >= 0 && headerAt < barAt, '条不在页头之后');
  const bar = regionFrom(client, 'function SingleOperatorBar(', "const EMPTY: Record<string, string> = {", '单人操作条组件');
  assert.match(bar, /s\.tone === 'calm'\) return <Alert type="success"/, '平静态不是 success');
  assert.match(bar, /<Alert\s+type="warning"/, '警示态不是 warning');
  assert.match(bar, /点开看全部/, '警示态没有「点开看全部」');
  assert.match(bar, /router\.push\(SETTINGS_PATH\)/, '警示态的链接没有跳转到审批设置页');
  assert.match(client, /const SETTINGS_PATH = '\/admin\/approval-settings'/, '设置页地址常量不存在或值不对');
  // 页头也要有一个跳转到设置页的入口(不止靠告警条 —— 平静态时告警条根本不渲染)。
  assert.match(client, /onClick=\{\(\) => router\.push\(SETTINGS_PATH\)\}/, '页头没有跳转到审批设置页的按钮');
});

// ═════════════════════════════════════════════════════════════════════════════
// ① 表格合规
// ═════════════════════════════════════════════════════════════════════════════
const CLIENT = noComments('src/app/admin/approvals/ApprovalsClient.tsx');
// 「审批设置」表(2026-09-22 拆到独立页面 `src/app/admin/approval-settings/ApprovalSettingsClient.tsx`)
// 的列宽合规单独喂这一份源码 —— 拆页之前它与列表共用同一个文件,`widthTable` 只需要读 `CLIENT` 一份;
// 拆开之后两张表分住两个文件,`widthTable` 因此加一个可选的 `src` 参数。
const SETTINGS_CLIENT = noComments('src/app/admin/approval-settings/ApprovalSettingsClient.tsx');
const TIERS: Record<string, number> = {
  'COL.tag': COL.tag, 'COL.datetime': COL.datetime, 'COL.num': COL.num, 'COL.money': COL.money, 'COL.shortId': COL.shortId,
  'COL_NAME': COL_NAME, 'COL_TEXT': COL_TEXT, 'COL_BRIEF': COL_BRIEF,
};

/** 取 `const <name> = { a: X, b: Y } as const` 里的 键 → 档位表达式(先剥掉行尾注释,再按逗号拆)。 */
function widthTable(name: string, src: string = CLIENT): Record<string, string> {
  const m = new RegExp(`const ${name} = \\{([\\s\\S]*?)\\} as const;`).exec(src);
  assert.ok(m, `没找到列宽表 ${name}`);
  const out: Record<string, string> = {};
  const body = m![1].split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  for (const kv of body.matchAll(/(\w+):\s*([\w.()0-9]+)\s*(?:,|$)/gm)) out[kv[1]] = kv[2];
  return out;
}

const tierValue = (expr: string): number => {
  if (expr in TIERS) return TIERS[expr];
  const ops = /^COL\.ops\((\d+)\)$/.exec(expr);
  if (ops) return COL.ops(Number(ops[1]));
  const n = /^\d+$/.test(expr) ? Number(expr) : NaN;
  return n;
};

test('① 前置:两张列宽表都解析得出来(解析空转的话下面每条都是空转的绿)', () => {
  assert.ok(Object.keys(widthTable('W')).length >= 8);
  assert.ok(Object.keys(widthTable('SETTINGS_W', SETTINGS_CLIENT)).length >= 3);
});

test('① 列表(三个页签共用一张):每列宽度都取自档位常量,不自己拍数字', () => {
  for (const [k, expr] of Object.entries(widthTable('W'))) {
    assert.ok(expr in TIERS || /^COL\.ops\(\d+\)$/.test(expr), `列 ${k} 的宽度 ${expr} 不是档位常量`);
  }
});

test('① 列表:`scroll.x` 是各列宽之和(由列宽表加出来的数字),不许 `max-content`', () => {
  assert.ok(!/max-content/.test(CLIENT), '审批页里又出现了 max-content —— 表格宽度不跟容器走');
  assert.match(CLIENT, /const LIST_X = Object\.values\(W\)\.reduce\(\(a, b\) => a \+ b, 0\);/);
  assert.match(CLIENT, /<AdminTable ghost rowKey="id"[\s\S]*?scroll=\{\{ x: LIST_X \}\}/, '列表表格没接 LIST_X');
  const sum = Object.values(widthTable('W')).reduce((a, e) => a + tierValue(e), 0);
  assert.ok(Number.isFinite(sum) && sum > 0);
});

test('① 列表:每一列的 `width` 都是 `W.<名>`,且每个名字恰好被一列用到(少写一列宽度它就会吞掉大屏多出来的全部宽度)', () => {
  const cols = regionFrom(CLIENT, '\n      columns={[\n', '      ]}\n    />\n', '列表列定义');
  const used = [...cols.matchAll(/width: (\w+)\.(\w+)/g)].map((m) => `${m[1]}.${m[2]}`);
  const names = Object.keys(widthTable('W'));
  assert.deepEqual([...used].sort(), names.map((n) => `W.${n}`).sort(), '列定义用到的宽度与列宽表对不上(有列没写宽度 / 有宽度没人用)');
  // 列数 = 表头个数:每个 `title:` 都必须带 width
  const titles = [...cols.matchAll(/\btitle: /g)].length;
  assert.equal(titles, used.length, '有的列没写 width(列标题个数与带 width 的个数不等)');
  assert.ok(names.length <= 8, `列数 ${names.length} > 8(admin-design:列表页列数 ≤ 8)`);
});

test('① 列表:行高逐行一致 —— 每一格只放一行(单行截断 + 悬停),元素数量不随数据变', () => {
  const cols = regionFrom(CLIENT, '\n      columns={[\n', '      ]}\n    />\n', '列表列定义');
  // 「一行」组件本体:截断 + 悬停看全,且是块级(不撑破列宽)
  const one = regionFrom(CLIENT, 'function OneLine(', 'const NONE', 'OneLine 组件');
  assert.match(one, /ellipsis=\{\{ tooltip: text \}\}/, 'OneLine 没有截断 + 悬停看全');
  // 内容格:摘要一行 + 详情链接位(没有链接时占位「—」),不许「有链接才多一行」
  const summary = regionFrom(cols, "title: '内容'", "title: '结果说明'", '内容列');
  assert.match(summary, /<OneLine text=\{s\} \/>/, '内容格的摘要不是单行截断');
  assert.match(summary, /r\.detailHref \? <a [\s\S]*?: NONE\}/, '内容格没有链接时没占位 —— 有无链接的行高会不一样');
  // 失败原因 / 执行回写单独成列,同样一行、没有值占位
  const result = regionFrom(cols, "title: '结果说明'", "title: '提交人'", '结果说明列');
  assert.match(result, /<OneLine text=\{r\.failReason\} type="danger" \/>/, '失败原因看不见了');
  // TW1(走查 #45):结果说明显示服务端按 `approvalOutcomeText` 算好的一句人话,不再 JSON.stringify 原文;仍是一行、仍在。
  assert.match(result, /<OneLine text=\{r\.outcomeText\} type="secondary" \/>/, '执行回写看不见了');
  assert.ok(!/JSON\.stringify/.test(result), '结果说明又把执行回写当 JSON 原文摆出来了');
  assert.match(result, /return NONE;/, '结果说明没有值时没占位');
  // 操作格:每一行都是同一个固定高度的单行容器(按钮 24 / 灰态文字 22 / 「—」22 的行才不会差几像素)
  const ops = regionFrom(cols, "title: '操作'", null, '操作列');
  assert.equal([...ops.matchAll(/<div style=\{OPS_ROW\}>/g)].length, 2, '操作格的两个返回分支不是都套着定高容器');
  assert.match(CLIENT, /const OPS_ROW = \{[^}]*height: 24[^}]*flexWrap: 'nowrap'[^}]*\} as const;/, '操作格容器不是定高单行');
  assert.match(ops, /ellipsis=\{\{ tooltip: r\.blockedReason/, '灰态原因放不下时没有截断 + 悬停 —— 会折行把行撑高');
  // 反向:原来那种「按数据有无渲染第二、第三个元素」的写法不许回来
  assert.ok(!/\{r\.failReason && </.test(cols) && !/\{r\.executedMeta != null && </.test(cols), '内容格又按数据有无渲染失败原因 / 回写了');
});

// 2026-09-22 拆页:这张表现在住在 `src/app/admin/approval-settings/ApprovalSettingsClient.tsx`
// 里(单独一个页面),内容原样未改 —— 判据同 CLIENT 那份,只是喂给 SETTINGS_CLIENT。
test('① 审批设置那张表(独立页 approval-settings):每列都写 width、`scroll.x` = 各列宽之和', () => {
  for (const [k, expr] of Object.entries(widthTable('SETTINGS_W', SETTINGS_CLIENT))) {
    const v = tierValue(expr);
    assert.ok(Number.isFinite(v), `设置表的列 ${k} 宽度 ${expr} 不认识`);
  }
  assert.match(SETTINGS_CLIENT, /const SETTINGS_X = Object\.values\(SETTINGS_W\)\.reduce\(\(a, b\) => a \+ b, 0\);/);
  const t = regionFrom(SETTINGS_CLIENT, 'size="middle" rowKey="key" pagination={false} dataSource={cfg.actions}', '        {cfg.canEdit && (', '审批设置表');
  assert.match(t, /scroll=\{\{ x: SETTINGS_X \}\}/);
  for (const k of Object.keys(widthTable('SETTINGS_W', SETTINGS_CLIENT))) assert.match(t, new RegExp(`width: SETTINGS_W\\.${k}`), `设置表的 ${k} 列没写 width`);
});

// ═════════════════════════════════════════════════════════════════════════════
// ③ 审批动作的中文名只有一份
// ═════════════════════════════════════════════════════════════════════════════
test('③ 每个审批动作键都必须有中文标签(漏一个红并点名)', () => {
  assert.ok(APPROVAL_ACTIONS.length >= 5, '前置:注册表读空了');
  for (const a of APPROVAL_ACTIONS) {
    assert.ok(Object.prototype.hasOwnProperty.call(APPROVAL_ACTION_LABELS, a.key),
      `审批动作「${a.key}」在 approvalLabels 里没有中文标签 —— 审计页里它的「申请事项」会显示英文键`);
    const label = (APPROVAL_ACTION_LABELS as Record<string, string>)[a.key];
    assert.ok(typeof label === 'string' && label.trim().length > 0, `审批动作「${a.key}」的中文标签是空的`);
    assert.equal(a.label, label, `审批动作「${a.key}」在注册表里的 label 与叶子里不是同一份`);
    assert.equal(approvalActionLabel(a.key), label);
  }
  // 反向:叶子里不许留注册表里没有的键(下线一个动作时,标签跟着删,不留死键)
  const regKeys = new Set(APPROVAL_ACTIONS.map((a) => a.key as string));
  for (const k of Object.keys(APPROVAL_ACTION_LABELS)) assert.ok(regKeys.has(k), `叶子里的「${k}」不在审批动作注册表里(死键)`);
});

test('③ 标签只有一份:注册表条目的 label 必须取自叶子,不许自己再写一遍中文', () => {
  const spec = noComments('src/lib/approvalSpec.ts');
  const reg = regionFrom(spec, 'export const APPROVAL_ACTIONS = [', '] as const;', '审批动作注册表');
  const labels = [...reg.matchAll(/^\s*label: (.+),$/gm)].map((m) => m[1]);
  assert.equal(labels.length, APPROVAL_ACTIONS.length, '注册表里有条目没写 label');
  for (const l of labels) assert.match(l, /^APPROVAL_ACTION_LABELS\['[\w.]+'\]$/, `注册表里的 label「${l}」不是从叶子取的`);
  assert.match(spec, /export function actionLabel\(key: string\): string \{\s*return approvalActionLabel\(key\);\s*\}/,
    '`actionLabel` 不是取叶子那一份');
});

test('③ 叶子零依赖(客户端组件要引它;引了带 node:crypto 的文件 `next build` 直接失败)', () => {
  const code = noComments('src/lib/approvalLabels.ts');
  assert.ok(!/(^|\n)\s*(import|export)\b[^\n]*\bfrom\b/.test(code), '叶子里有 import / re-export 别的模块');
  assert.ok(!/require\(|node:|server-only/.test(code));
});

test('③ 审计页(渲染口径 auditDetailSpec)取叶子的中文名,不引注册表文件', () => {
  const src = noComments('src/lib/auditDetailSpec.ts');
  assert.match(src, /from '\.\/approvalLabels'/, '审计详情没取审批标签叶子');
  assert.ok(!/from '\.\/approvalSpec'/.test(src), '审计详情引了 approvalSpec —— 把 node:crypto 拽进了浏览器');
});

test('③ 审计页:每一类审批事项(submit / executed 两处)都显示中文名,不留英文键', () => {
  for (const a of APPROVAL_ACTIONS) {
    for (const action of ['approval.submit', 'approval.executed']) {
      const d = renderAuditDetail(action, { actionKey: a.key, requiredCount: 1 });
      const shown = d.lines.find(([l]) => l === '申请事项')?.[1];
      assert.equal(shown, a.label, `${action} 里「${a.key}」显示成了「${shown}」,应该是「${a.label}」`);
      assert.ok(!/[a-z]\.[a-zA-Z]/.test(shown ?? ''), `${a.key} 仍显示英文键`);
    }
  }
});
