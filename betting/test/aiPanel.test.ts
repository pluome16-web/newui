import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// AI 摆积木(2026-09-11 起落在积木台的那一行输入框 `AiBar`)。
//
// **这一份的性质一条都没过时**:它最早是 v2「挑模板」界面的守卫,批 5 迁到 AI 对话面板,
// 本批再迁到积木台 —— 三次换界面,钉的都是同一批缺陷类:
//
//   ① 追问的选项由**字段元数据**渲染,不渲染模型给的(点了也用不了)
//   ② 接口的每一路都要有落点(少接一路 = 运营点了按钮"什么也没发生")
//   ③ 被丢弃的项必须显示(不显示的话"丢弃"就是静默的)
//   ④ 指路链接必须指向真实存在的页面
//
// 换界面不等于换缺陷类 —— 所以每次重写这一份的落点,而不是删掉它。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** AI 那一行(起草 + 追问 + 三种结果的呈现)。 */
const BAR = 'src/app/admin/promo-rules/AiBar.tsx';
/** 积木台本体(保存、入口、暂存)。 */
const BUILDER = 'src/app/admin/promo-rules/PromoBuilder.tsx';
/** 右栏(预演 / 玩家预览 / 操作日志)。 */
const RAIL = 'src/app/admin/promo-rules/BuilderRail.tsx';
const PAGE = 'src/app/admin/promo-rules/PromoRulesClient.tsx';
const ROUTE = 'src/app/api/admin/promo-rules/ai-draft/route.ts';

test('① 追问选项由字段元数据渲染 —— 渲染模型给的选项,运营会点到系统不支持的值', () => {
  const bar = read(BAR);
  // 积木台里「要填什么控件」一律由 `promoBlocks.fieldsOf` 说了算(它读 specFieldMeta),
  // 所以 AI 那一行**根本不渲染任何选项** —— 追问只收一句自由回答,值仍然由积木的编辑卡填。
  // 这是比原来更强的形态:模型编的选项在结构上就到不了界面。
  assert.ok(!/q\.options|question\.options|\.options\.map\(/.test(bar),
    'AI 那一行渲染了模型自带的选项 —— 运营会点到一个系统根本不支持的值');
  // 反向:控件形态确实来自字段元数据(经积木层)。不钉这一条的话,
  // 「哪儿都不渲染选项」也能让上面那条恒真,而运营就再也没有下拉可选了。
  const editor = read('src/app/admin/promo-rules/BlockEditor.tsx');
  assert.match(editor, /fieldsOf\(/, '积木的编辑卡不是按字段元数据渲染的 —— 选项会退回手写');
  assert.match(editor, /options=\{\(f\.options \?\? \[\]\)\.map\(/, '下拉不是从字段定义的可选值渲染的');
});

test('② 接口的每一路都有落点 —— 少接一路 = 运营点了按钮"什么也没发生"', () => {
  const route = read(ROUTE);
  const bar = read(BAR);
  // 先证明路由真的会产出这四种(否则下面的断言是在守一个空壳)
  for (const k of ['draft', 'cantDo', 'redline', 'failure']) {
    assert.ok(route.includes(`${k}`), `路由没有产出 ${k} —— 守卫在扫一个不存在的形态`);
  }
  // 界面四种都真的读了**且各自渲染**:合并成一种的话,「系统不提供」与「说得不够清楚」
  // 会长成同一个样子,而这两件事该做的下一步完全相反。
  for (const [key, hint] of [
    ['d.cantDo', '「做不到」'],
    ['d.redline', '「撞红线」'],
    ['d.failure', '失败'],
    ['d.draft', '草稿'],
    ['d.ask', '「模型在问你」'],
  ] as const) {
    assert.ok(bar.includes(key), `${hint}没有落点`);
  }
  // 三种「不是配置」的结果各自一种呈现:做不到 = 信息、红线 = 警告、失败 = 报错。
  for (const kind of ['info', 'warn', 'err']) {
    assert.ok(bar.includes(`kind: '${kind}'`), `${kind} 这一路读了但没有对应的呈现`);
  }
  assert.match(bar, /AI 说这件事它做不到/, '「做不到」被显示成报错了 —— 它不是失败,是需求');
});

test('③ 被丢弃的项必须渲染出来 —— 不渲染的话"丢弃"就是静默的', () => {
  const bar = read(BAR);
  assert.match(bar, /dropped\.map/, '越界值被丢掉而运营看不见 —— AI 给了、系统没采纳,必须说出来');
  assert.match(bar, /AI 给了这几项,但系统没采纳/, '丢弃的项没有说明标题');
});

test('③b 保存走的是与手工相同的那条接口 —— 不许另开落库通道', () => {
  const builder = read(BUILDER);
  const i = builder.indexOf('const doSave = async');
  assert.ok(i > 0, '找不到保存函数');
  assert.match(builder.slice(i, i + 4000), /'\/api\/admin\/promo-rules'/, '保存没走既有的建活动接口');

  // 积木台这一组**访问了哪几条接口**要钉死。原来这条钉的是「写请求恰好 2 个」,
  // 而数个数会拦住完全正确的新增 —— 该钉的是「它访问了哪几条」,不是「发了几个 POST」。
  // **把模板串归一成 `{}`**,而不是在 `${` 处截断 —— 截断会让
  // `/promo-rules`(建活动)与 `/promo-rules/{id}`(改活动)长成同一条,
  // 那正是这条守卫要分清的两件事。查询串也去掉:`?limit=30` 换个数字不该让守卫红。
  const urlsOf = (src: string) => [...src.matchAll(/fetch\(\s*([`'"])([^`'"]*)\1/g)]
    .map((m) => m[2].replace(/\$\{[^}]*\}/g, '{}').split('?')[0]);
  const urls = [...new Set([BAR, BUILDER, RAIL].flatMap((f) => urlsOf(read(f))))]
    .filter((u) => u.startsWith('/api/'))
    .sort();
  assert.deepEqual(urls, [
    '/api/admin/promo-rules',                    // 建活动 —— 与手工建同一条
    '/api/admin/promo-rules/ai-draft',           // 起草(只写「做不到」台账)
    '/api/admin/promo-rules/dry-run',            // 预演(只读)
    '/api/admin/promo-rules/player-preview',     // 「玩家会看到什么」(只读)
    '/api/admin/promo-rules/scopes',             // 圈游戏范围的三张清单(三方游戏 / 分类 / 场馆,**只读**)
    '/api/admin/promo-rules/validate-spec',      // 提交前的服务端校验(只读)
    '/api/admin/promo-rules/{}',                 // 改活动(PUT / display / transition)
    '/api/admin/promo-rules/{}/audit',           // 操作日志(只读)
    '/api/admin/reward-budgets',                 // 活动预算(与活动分两次写,顺序:预算先)
  ], '积木台访问了预期之外的接口 —— 落库通道只许有建活动 / 改活动 / 预算这三条');

  // ⚠️ **每一条都要真的存在**(2026-09-11 实机撞到):重写列表页时把
  // `/api/admin/promo-cant-do` 少打了一个连字符,页面照常渲染、按钮照常显示,
  // 只有网络面板里一条 404 —— 而那个按钮的全部价值就是上面那个数字。
  // 上面那条只钉「调用了哪几条」,钉不住「这条路由存不存在」。
  const ROUTE_OF = (u: string) => `src/app${u.replace(/\{\}/g, '[id]')}/route.ts`;
  for (const u of [...urls, '/api/admin/promo-cant-do']) {
    assert.ok(existsSync(join(ROOT, ROUTE_OF(u))), `接口 ${u} 指向的路由文件不存在 —— 点了只会拿到 404,而页面看起来完全正常`);
  }

  // 并且校验端点必须真的是只读的:名字叫 validate 不代表它不写
  const validate = read('src/app/api/admin/promo-rules/validate-spec/route.ts');
  assert.ok(!/prisma/.test(validate), '校验端点碰了数据库 —— 它只许回答「这份配置合不合法」');
});

test('④ 指路链接必须指向真实存在的页面', () => {
  const page = read(PAGE);
  const links = [...page.matchAll(/href="(\/admin\/[\w-]+)"/g)].map((m) => m[1]);
  assert.ok(links.length > 0, '一条后台链接都没扫到 —— 守卫可能在扫空字符串');
  for (const href of links) {
    assert.ok(existsSync(join(ROOT, 'src/app', href.replace(/^\//, ''), 'page.tsx')),
      `链接 ${href} 指向的页面不存在`);
  }
  assert.ok(links.includes('/admin/llm'), '「没配大模型」那句没给出去处 —— 运营还得自己找');
});

test('⑤ 入口:AI 长在积木台里,且生效中的活动不给它(不为 AI 开绕过状态机的口子)', () => {
  const page = read(PAGE);
  const builder = read(BUILDER);
  assert.match(page, /新建活动/, '列表页没有建活动入口');
  assert.match(builder, /<AiBar/, 'AI 那一行没被渲染 —— 文件在但没人用,正是「能力消失」的形态');
  // 「只在能改发放条件时」是承重的:生效中的活动被一句话改掉,
  // 是在给玩家发钱的过程中换规则。
  assert.match(builder, /\{!readOnly && !decompileError \? \(\s*<AiBar/,
    'AI 那一行没有按「能不能改发放条件」收口 —— 生效中的活动会被一句话改掉');
  // 改既有活动时要把当前配置带给模型(否则它只会重新编一份,而运营说的是「改」)。
  assert.match(builder, /currentSpec=\{rule \? rule\.spec : undefined\}/, '改既有活动时没把当前配置带给模型');
});

test('⑥ 会话本地暂存按租户 + 操作员隔离 —— 换个人登录不该看到别人的草稿', () => {
  const builder = read(BUILDER);
  assert.match(builder, /localStorage/, '没有本地暂存 —— 配了半天刷新一下全没了');
  assert.match(builder, /const draftKey = `promo-builder:\$\{draftScope\}/, '暂存键没带隔离作用域');
  // 读写都要包 try:隐私窗口 / 禁站点数据的浏览器会直接抛,而那不该让整个积木台打不开。
  const cnt = (builder.match(/catch \{ \/\* [^*]*\*\/ \}|catch \{ return null; \}/g) ?? []).length;
  assert.ok(cnt >= 3, '本地暂存的读 / 写 / 清三处没有都包 try —— 隐私窗口会让整个面板打不开');
  const route = read('src/app/api/admin/promo-rules/route.ts');
  assert.match(route, /draftScope/, '接口没下发隔离键 —— 前端拼不出这两个 id,只能退化成全局共用一个键');
});

test('⑦ 台账入口要带条数,且进页面就拉 —— 没有数的入口没人会点,信号等于不存在', () => {
  const page = read(PAGE);
  assert.match(page, /AI 说做不到的\{cantDo \? `\(\$\{cantDo\.total\}\)`/, '入口按钮没显示条数');
  // **点开才拉的话按钮上永远没有数**(实机撞到)。判据钉「列表加载完就拉」,
  // 不是钉「某处调用过 loadCantDo」—— 后者点击处也算,证明不了这件事。
  const i = page.indexOf('setDraftScope(');
  assert.ok(i > 0, '找不到列表加载分支 —— 守卫已失去目标');
  assert.match(page.slice(i, i + 200), /loadCantDo\(\)/, '进页面时没拉条数');
});

test('⑧ 调用次数如实显示 —— 自修那一轮同样花租户的钱,藏起来账单就对不上', () => {
  const bar = read(BAR);
  assert.match(bar, /本次会话已调用模型/, '没有常驻的调用次数');
  assert.match(bar, /setCalls\(\(n\) => n \+ \(d\.rounds/, '次数没有按接口回的轮数累加(自修轮会被漏掉)');
});
