import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { summaryFingerprint, AXIS_BUCKET } from '../src/lib/llm/summaryFingerprint';
import { parseSummary, renderSummaryPrompt, PROMPT_VERSION } from '../src/lib/llm/prompts/profileSummary';
import { playerContext } from '../src/lib/llm/redact';
import { regionFrom } from './sliceAt';

// 画像摘要 · 守卫。
//
// 盯三件事,每一件失效都**不报错**:
//   ① 缓存指纹算错 → 要么天天白花钱,要么摘要永远不更新;
//   ② 输出解析放松 → markdown 星号进界面;
//   ③ 标签溜进上下文 → 玩家真名手机号出站。

const BASE = {
  axes: { value: 62, activity: 40, safety: 80 },
  lifecycle: 'ACTIVE',
  churnBand: 'medium',
  vipLevel: 3,
  topGame: 'dice',
};

// ── 指纹:成本设计的全部 ───────────────────────────────────────────────────
test('同一份输入必然同指纹(否则缓存永远不命中)', () => {
  assert.equal(summaryFingerprint(BASE), summaryFingerprint({ ...BASE }));
});

test('**同桶内的分数变化不触发重算** —— 这是省钱设计成立的前提', () => {
  // 62 → 67 同在 [60,70) 桶。摘要说的是「高价值」,这 5 分一个字都不会改
  const same = summaryFingerprint({ ...BASE, axes: { ...BASE.axes, value: 67 } });
  assert.equal(same, summaryFingerprint(BASE), '同桶内分数变化触发了重算 —— 活跃玩家会天天重新付费');
  // 桶内边界:60 与 69 必须同桶
  assert.equal(
    summaryFingerprint({ ...BASE, axes: { ...BASE.axes, value: 60 } }),
    summaryFingerprint({ ...BASE, axes: { ...BASE.axes, value: 69 } }),
  );
});

test('跨桶必须重算(否则摘要永远不更新,那是另一种失效)', () => {
  const crossed = summaryFingerprint({ ...BASE, axes: { ...BASE.axes, value: 71 } });
  assert.notEqual(crossed, summaryFingerprint(BASE), '62 → 71 跨了桶却没触发重算');
});

test('生命周期 / 流失档位 / VIP / 主玩项 变了都要重算', () => {
  for (const patch of [
    { lifecycle: 'DECLINING' },
    { churnBand: 'high' },
    { vipLevel: 4 },
    { topGame: 'hk6' },
  ]) {
    assert.notEqual(summaryFingerprint({ ...BASE, ...patch }), summaryFingerprint(BASE),
      `${JSON.stringify(patch)} 变了却没触发重算`);
  }
});

test('**账龄与打码量不在指纹里** —— 它们每天都在动,进了缓存就天天失效', () => {
  // 这两个量根本不是 SummaryInput 的字段 —— 用类型钉住比用断言钉住更硬。
  // 这条断言守的是"将来有人把它们加回去":加了的话下面这行会编译失败。
  const input: Parameters<typeof summaryFingerprint>[0] = BASE;
  assert.deepEqual(Object.keys(input).sort(), ['axes', 'churnBand', 'lifecycle', 'topGame', 'vipLevel']);

  const src = readFileSync('src/lib/llm/summaryFingerprint.ts', 'utf8');
  assert.match(src, /NOT_IN_FINGERPRINT/, '把"不进指纹"这条决定写下来的地方没了');
  assert.equal(AXIS_BUCKET, 10);
});

test('缺轴不会让指纹崩,且"有轴但为 null"与"没有这个轴"要分得开', () => {
  const withNull = summaryFingerprint({ ...BASE, axes: { ...BASE.axes, value: null } });
  const without = summaryFingerprint({ ...BASE, axes: { activity: 40, safety: 80 } });
  assert.notEqual(withNull, without, '「这轴没数据」与「没有这轴」算成了同一个指纹');
});

// ── 输出解析:markdown 绝不能进界面 ────────────────────────────────────────
test('模型返回 markdown 分点 → 判为不可用,**不降级成显示原文**', () => {
  for (const bad of ['- **高价值玩家**\n- 正在衰退', '高价值玩家,正在衰退', '**价值**:A 档']) {
    const r = parseSummary(bad);
    assert.equal(r.ok, false, `markdown/纯文本被当成了合法输出:${bad}`);
  }
});

test('合法 JSON 通过;模型习惯加的 ```json 围栏要能剥掉', () => {
  const points = [
    { label: '价值', text: 'A 档高价值玩家' },
    { label: '趋势', text: '生命周期进入衰退' },
    { label: '流失', text: '68 分,主因是久未下注' },
  ];
  const plain = parseSummary(JSON.stringify(points));
  assert.equal(plain.ok, true);
  const fenced = parseSummary('```json\n' + JSON.stringify(points) + '\n```');
  assert.equal(fenced.ok, true, '围栏没被剥掉 —— 几乎所有模型都会加它');
});

test('条数与字数越界一律判不可用(顺带兜住「模型把提示词吐回来」)', () => {
  assert.equal(parseSummary(JSON.stringify([{ label: 'a', text: 'b' }])).ok, false, '少于 3 条被放行');
  const long = [{ label: '价值', text: 'x'.repeat(61) }, { label: 'a', text: 'b' }, { label: 'c', text: 'd' }];
  assert.equal(parseSummary(JSON.stringify(long)).ok, false, '超长文本被放行');
  const longLabel = [{ label: '这个标题特别特别长', text: 'b' }, { label: 'a', text: 'b' }, { label: 'c', text: 'd' }];
  assert.equal(parseSummary(JSON.stringify(longLabel)).ok, false, '超长标题被放行');
});

// ── 红线:标签绝不出站 ────────────────────────────────────────────────────
test('**玩家标签进不了上下文** —— 它是运营手打的自由文本,可能含真名手机号', () => {
  const ctx = playerContext({
    valueBand: 'A', lifecycle: 'ACTIVE',
    axes: { value: 62 }, churnFactors: ['23 天没有下注'], topGames: ['dice'],
    // 运营真实会打出来的那种标签
    tags: ['张三的小号', '催过款 13800138000', 'vip@example.com'],
  }, 0);
  const s = JSON.stringify(ctx);
  for (const leaked of ['张三', '13800138000', 'example.com', 'tags']) {
    assert.ok(!s.includes(leaked), `标签内容泄漏进上下文:${leaked}`);
  }
});

test('扩进白名单的三项确实出得去(否则摘要只能说档位,等于没做)', () => {
  const ctx = playerContext({
    axes: { value: 62, activity: 40, bogus: 99 },
    churnFactors: ['23 天没有下注', '活跃度腰斩'],
    topGames: ['dice', 'hk6'],
  }, 0);
  assert.deepEqual(ctx.axes, { value: 62, activity: 40 }, '认识的轴没出去,或不认识的轴混进去了');
  assert.equal(ctx.churnFactors?.length, 2);
  assert.equal(ctx.topGames?.length, 2);
});

test('提示词里真的带上了五轴与流失因子(纯函数守卫要看产出,不看有没有这个字段)', () => {
  const text = renderSummaryPrompt(playerContext({
    axes: { value: 62, stickiness: 30 },
    churnFactors: ['23 天没有下注'],
    tenureDays: 200, churnScore: 68,
  }, 0));
  assert.match(text, /价值:62/);
  assert.match(text, /资金黏性:30/, '轴名没翻成人话 —— 模型会自己猜 stickiness 是什么');
  assert.match(text, /23 天没有下注/);
  assert.match(text, /账龄:200 天/);
});

// ── 接线守卫(纯函数写对、接错地方,故障形态一模一样)────────────────────
/**
 * **必须先剥注释再匹配。** 第一版直接对全文 grep,结果两条守卫都被自己的注释命中:
 * 服务里写着「标签(`profile.cards.tags`)刻意不传」,而断言在找 `cards.tags` ——
 * 注释里出现这个名字就等于永远命中。这正是项目记过的那个坑(改动纪律 ②′③)。
 */
function codeOnly(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')          // 块注释(含 JSX 里的 {/* */})
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

const svc = codeOnly('src/lib/profileSummary.ts');

test('摘要服务走唯一出口,且**上下文只经白名单构建器**', () => {
  assert.match(svc, /from '\.\/llm\/client'/, '没走 complete() 唯一出口');
  assert.match(svc, /playerContext\(/, '没经白名单构建器 —— 那红线就绕过去了');
  assert.doesNotMatch(svc, /cards\.tags/, '把标签传进了上下文');
});

test('先比缓存再调用,且缓存分支**真的会短路**(顺序反了或被短路 = 每次都花钱)', () => {
  // ⚠️ 第一版只比了两个字符串的**位置**,于是把条件改成 `if (false && cached && …)`
  // 照样全绿 —— 文本还在原位,而那道闸已经死了。这与项目在敞口护栏上记过的
  // 「`if (false && overBetLimit(...))` 也绿」是同一个坑:**要钉判定直接构成 if 条件**。
  assert.match(svc, /if \(cached && cached\.fingerprint === fingerprint/,
    '缓存判定不是直接构成 if 条件 —— 前面被塞了别的东西(比如 false &&),这道闸可能已经死了');

  const iCache = svc.indexOf('cached.fingerprint === fingerprint');
  const iCall = svc.indexOf('await complete(');
  assert.ok(iCache > 0 && iCall > 0 && iCache < iCall, '缓存比对排在了调用之后');
  // 命中后必须**真的返回**,不能只是算一下就往下走
  const between = svc.slice(iCache, iCall);
  assert.match(between, /return \{/, '缓存命中后没有 return —— 比了等于没比,照样会往下调用');
});

test('缓存比对同时比提示词版本(模板改了,旧摘要就该重生成)', () => {
  assert.match(svc, /cached\.promptVersion === PROMPT_VERSION/,
    '只比指纹不比版本 —— 改了模板之后运营看到的还是旧模板产出的话');
});

test('每次调用都落留痕,失败与解析失败**都落**', () => {
  const calls = svc.match(/recordTrace\(/g) ?? [];
  assert.ok(calls.length >= 2, `只有 ${calls.length} 处落留痕 —— 失败那次恰恰是最该留的`);
  // 解析失败也要留,且要留原始输出
  assert.match(svc, /output: r\.text/, '没留模型原始输出 —— 解析失败时就查不出它到底吐了什么');
});

test('留痕带提示词版本(没有版本号的留痕不叫回放,叫存档)', () => {
  assert.match(svc, /promptVersion: PROMPT_VERSION/);
  const trace = readFileSync('src/lib/llm/trace.ts', 'utf8');
  assert.match(trace, /promptVersion: args\.promptVersion/);
  assert.equal(typeof PROMPT_VERSION, 'number');
});

test('缓存**落库不在内存**(内存缓存多实例不共享、重启即失效,省钱目标落空)', () => {
  assert.match(svc, /prisma\.profileSummary\.upsert/, '缓存没有落库');
  assert.doesNotMatch(svc, /new Map\(\)|globalThis\.__/, '出现了进程内缓存的迹象');
});

test('并发点两次靠唯一约束兜住(upsert 而不是 create)', () => {
  assert.match(svc, /profileSummary\.upsert/);
  assert.doesNotMatch(svc, /profileSummary\.create\(/, 'create 会在并发时撞唯一约束报错给运营看');
  const schema = readFileSync('prisma/schema.prisma', 'utf8');
  assert.match(schema, /@@unique\(\[tenantId, userId\]\)/);
});

// ── 权限:生成是花钱动作,不能与查看共用一把钥匙 ───────────────────────────
test('读缓存 users.view / 生成 users.manage —— 两把钥匙', () => {
  const route = readFileSync('src/app/api/admin/users/[id]/summary/route.ts', 'utf8');
  const get = route.slice(route.indexOf('export async function GET'), route.indexOf('export async function POST'));
  const post = route.slice(route.indexOf('export async function POST'));
  assert.match(get, /adminScope\('users\.view'/, '读缓存的闸不是 users.view');
  assert.match(post, /adminScope\('users\.manage'/,
    '生成的闸不是 users.manage —— 任何能看用户列表的人都能刷租户额度');
});

// ── 界面:打开抽屉不许触发调用 ────────────────────────────────────────────
test('**打开抽屉只读缓存,绝不生成**(生成必须由运营显式点击)', () => {
  const ui = codeOnly('src/app/admin/users/Profile360Drawer.tsx');
  // 锚点原来嵌着 4 空格缩进,在 useEffect 里加一行注释就切出空串、断言恒真
  // (2026-08-09 证伪实测:改动后本文件 22 条全绿)。改用会硬报错的取片段。
  const body = regionFrom(ui, 'if (!open || !userId) return;', '}, [open, userId',
    '抽屉打开时的副作用');
  assert.doesNotMatch(body, /method: 'POST'/,
    '打开抽屉就发了 POST —— 运营快速翻用户列表时每开一个都在花钱');
  assert.match(ui, /genSummary/, '没有显式的生成动作');
  assert.match(ui, /可能有误/, '界面没标注这是 AI 生成的 —— 会被当成"系统说的"');
});

test('摘要块排在流失风险块之下(先看规则算的事实,再看 AI 说的)', () => {
  // 同样要剥注释:文件顶部的类型声明注释里就写着「AI 摘要」,
  // 拿全文 indexOf 找到的是那一处,永远排在流失风险之前 —— 断言恒假。
  const ui = codeOnly('src/app/admin/users/Profile360Drawer.tsx');
  const iChurn = ui.indexOf('>流失风险<');
  const iSum = ui.indexOf('AI 摘要');
  assert.ok(iChurn > 0 && iSum > 0, '找不到其中一块 —— 断言锚失效了,先修断言');
  assert.ok(iChurn < iSum, '摘要跑到了流失风险之前');
});
