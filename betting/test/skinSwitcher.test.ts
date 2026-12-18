import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import tailwindConfig from '../tailwind.config';
import {
  SKINS, AURORA_DEFAULT, MOODS, FONTS, DEFAULT_MOOD, DEFAULT_FONT, SKIN_STORAGE_KEY,
  parseSkinState, skinInitScript, mixHex,
} from '../src/lib/skinSpec';

// 玩家端换肤(PRD docs/prd/2026-09-19-player-skin-switcher.md §8)。
//
// 这份守卫守三件「错了不报错、只有肉眼看得见」的事:
//   ① 取值表(skinSpec.ts)与 CSS(globals.css)是手写同步的两份 —— 逐套钉住相等;
//   ② **没点面板时外观零变化**靠的是结构(缺省不覆盖任何原有令牌),不是肉眼比对;
//   ③ 首帧脚本、面板、根布局三处的接线。
// 判定口径能跑的一律跑(纪律 ②ˣ):首帧脚本在假 DOM 里真跑一遍,不 grep 它的字符串。

const read = (p: string) => readFileSync(p, 'utf8');
const CSS = read('src/app/globals.css').replace(/\/\*[\s\S]*?\*\//g, '');

/** 最内层的 `选择器 { 声明 }`(@layer / @media 的外壳不算)。 */
function rules(css: string): { sel: string; body: string }[] {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim().replace(/\s+/g, ' '), body: m[2] }));
}
function decls(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const d of body.split(';')) {
    const i = d.indexOf(':');
    if (i < 0) continue;
    out.set(d.slice(0, i).trim(), d.slice(i + 1).trim().replace(/\s+/g, ' '));
  }
  return out;
}
const RULES = rules(CSS);
function rule(sel: string): Map<string, string> {
  const hit = RULES.filter((r) => r.sel === sel);
  assert.equal(hit.length, 1, `globals.css 里应恰好有一条「${sel}」,实际 ${hit.length} 条`);
  return decls(hit[0].body);
}

// ── ① 取值表 ↔ CSS ─────────────────────────────────────────────────────────

test('① 面板上可选 10 套(不含 Aurora 缺省),每一套在 CSS 里都有一条输入块,且四个值与 skinSpec 逐个相等', () => {
  assert.equal(SKINS.length, 10, '可选配色应为 10 套(FGG 3 + NFGG 7);Aurora 是缺省,不是色块');
  assert.ok(!SKINS.some((s) => s.id === 'aurora'), 'Aurora 又成了面板上的一个色块(PO 2026-09-19 定稿后去掉)');
  for (const s of SKINS) {
    for (const v of Object.values(s.inputs)) assert.match(v, /^#[0-9A-F]{6}$/, `${s.id} 的输入不是 #RRGGBB:${v}`);
    const d = rule(`:root[data-skin="${s.id}"]`);
    assert.equal(d.get('--sk-c1'), s.inputs.c1, `${s.id} 的 c1 与 skinSpec 不一致`);
    assert.equal(d.get('--sk-c2'), s.inputs.c2, `${s.id} 的 c2 与 skinSpec 不一致`);
    assert.equal(d.get('--sk-c3'), s.inputs.c3, `${s.id} 的 c3 与 skinSpec 不一致`);
    assert.equal(d.get('--sk-on'), s.inputs.on, `${s.id} 的 on 与 skinSpec 不一致`);
  }
});

test('① Aurora 的输入 = :root 缺省(夜)与昼间块,且等于站点原有强调色', () => {
  const a = AURORA_DEFAULT;
  const root = RULES.find((r) => r.sel === ':root' && /--sk-c1/.test(r.body));
  assert.ok(root, '找不到声明 --sk-c1 的 :root 缺省块');
  const d = decls(root!.body);
  assert.equal(d.get('--sk-c1'), a.dark.c1);
  assert.equal(d.get('--sk-c2'), a.dark.c2);
  assert.equal(d.get('--sk-c3'), a.dark.c3);
  const light = RULES.find((r) => r.sel === 'html[data-mode="light"]' && /--sk-c1/.test(r.body));
  assert.ok(light, '找不到昼间的 --sk-* 缺省块');
  assert.equal(decls(light!.body).get('--sk-c1'), a.light.c1);
  // 与 Aurora 原生令牌同源:夜 --au-acc-from/to、昼 --au-acc-from/to
  const auNight = RULES.find((r) => r.sel === ':root' && /--au-acc-from/.test(r.body))!;
  assert.equal(decls(auNight.body).get('--au-acc-from'), a.dark.c1);
  assert.equal(decls(auNight.body).get('--au-acc-to'), a.dark.c2);
});

test('① NFGG 七色的主色等于设计规范,辅色 / 点缀色按 PRD §3.4 的比例派生', () => {
  const want = ['#2F6BFF', '#0891B2', '#6D4AFF', '#E5397A', '#F59E0B', '#059669', '#E5484D'];
  const got = SKINS.filter((s) => /^n\d$/.test(s.id)); // NFGG 七色 n1..n7(FGG 三套的 id 是 nebula / ember / jade)
  assert.deepEqual(got.map((s) => s.inputs.c1), want);
  for (const s of got) {
    assert.equal(s.inputs.c2, mixHex(s.inputs.c1, '#FFFFFF', 0.6), `${s.id} 的 c2`);
    assert.equal(s.inputs.c3, mixHex(s.inputs.c1, '#000000', 0.75), `${s.id} 的 c3`);
  }
  assert.equal(mixHex('#000000', '#FFFFFF', 0.5), '#808080');
});

test('① 三档气质的圆角 / 胶囊 / 描边粗细 / 投影照 NFGG 规范 §4 取值(逐档逐项)', () => {
  // NFGG:clean 8/12/16/20 · soft 12/18/24/30 · sharp 3/5/7/9,硬朗的胶囊收成 6px、描边 1.5px。
  const want: Record<string, Record<string, string>> = {
    clean: { '--au-r-lg': '8px', '--au-r-xl': '12px', '--au-r-2xl': '16px', '--au-r-3xl': '20px', '--au-r-pill': '9999px' },
    soft: { '--au-r-lg': '12px', '--au-r-xl': '18px', '--au-r-2xl': '24px', '--au-r-3xl': '30px', '--au-r-pill': '9999px' },
    sharp: { '--au-r-lg': '3px', '--au-r-xl': '5px', '--au-r-2xl': '7px', '--au-r-3xl': '9px', '--au-r-pill': '6px', '--au-bw': '1.5px' },
  };
  const shadow: Record<string, string> = {
    clean: '0 1px 2px rgba(0,0,0,.5), 0 6px 16px -8px rgba(0,0,0,.5)',
    soft: '0 8px 22px -10px rgba(0,0,0,.5), 0 2px 6px -4px rgba(0,0,0,.5)',
    sharp: '0 3px 10px -6px rgba(0,0,0,.5)',
  };
  for (const [m, kv] of Object.entries(want)) {
    const d = rule(`:root[data-mood="${m}"]`);
    for (const [k, v] of Object.entries(kv)) assert.equal(d.get(k), v, `${m} 的 ${k} 不是 NFGG 规范值`);
    assert.equal(d.get('--au-drop'), shadow[m], `${m} 的投影不是 NFGG 规范值`);
  }
  assert.equal(rule(':root[data-mood="sharp"] .au-shell :is(h1, h2, h3)').get('font-weight'), '800', '硬朗档标题没有加重');
});

test('① 胶囊跟气质走:基元与顶栏读胶囊令牌,正圆的图标按钮不跟(逐个)', () => {
  const block = (cls: string) => {
    const m = new RegExp(`\\.${cls}\\s*\\{([^}]*)\\}`).exec(CSS);
    assert.ok(m, `找不到 .${cls}`);
    return m![1];
  };
  for (const cls of ['au-btn', 'au-ghost', 'au-cap', 'au-seg', 'au-cat', 'au-promo', 'au-tbadge']) {
    assert.match(block(cls), /\brounded-pill\b/, `.${cls} 没用胶囊令牌 —— 硬朗档下它还是圆胶囊`);
  }
  assert.match(block('au-icon-btn'), /\brounded-full\b/, '圆形图标按钮被改成了胶囊 —— 它应当保持正圆');
  // 勘误(2026-09-20):这条原来钉的是顶栏**整串 className 的字面顺序**
  // (`className="glass relative z-40 flex items-center gap-2 rounded-pill `)。那等于顺带把
  // 「这串类名一个都不许增删」也钉住了 —— 而它要守的只有一件事:顶栏是胶囊、不是正圆。
  // 气质通栏那一单只是在最前面加了个 `au-topbar`,`rounded-pill` 一个字没动,它却红了:
  // **红的理由与它守的东西无关**,而这种红只会让下一个人把守卫改松(纪律 ②ᵈ)。
  // 改成按根元素取 className,只判它读的是哪个圆角令牌。
  const topbarCls = /<header className="([^"]+)"/.exec(read('src/components/aurora/TopBar.tsx'));
  assert.ok(topbarCls, '找不到顶栏的 <header> —— 正则没匹配上,守卫会空转');
  assert.match(topbarCls[1], /\brounded-pill\b/, '顶栏没用胶囊令牌 —— 硬朗档下它还是圆胶囊');
  assert.ok(!/\brounded-full\b/.test(topbarCls[1]), '顶栏写成了正圆 —— 正圆不跟气质收角');
  // 勘误(2026-09-20):原来钉的是组件里出现 `rounded-[var(--au-r-bar)]` 这个**字符串**。
  // 气质通栏那一单把底部 Tab 的几何(离边距离 / 圆角 / 底部内边距)整组搬进了 `.au-tabbar` 基元,
  // 圆角仍然一路读到 `--au-r-bar`、行为一个字没变,守卫却红了 —— 它钉的是实现机制不是落点
  // (frontend-aurora「守卫要钉落点,不要钉实现机制」)。改成钉那条链本身。
  assert.match(read('src/components/aurora/MobileTabBarClient.tsx'), /className="au-tabbar\b/, '底部 Tab 栏没挂 .au-tabbar 基元 —— 它的几何全在那里');
  assert.equal(rule('.au-tabbar').get('border-radius'), 'var(--au-tabbar-r)', '.au-tabbar 的圆角没读令牌');
  // ⚠️ 不能用 `rule(':root')`:`:root` 在 globals.css 里不止一条(还有媒体查询里的),
  // 而这个解析器把 @media 外壳剥掉了 —— 它会断言「应恰好一条」然后红在一件与本条无关的事上。
  const rootTabbarR = RULES.filter((r) => r.sel === ':root').map((r) => decls(r.body).get('--au-tabbar-r')).filter(Boolean);
  assert.deepEqual(rootTabbarR, ['var(--au-r-bar)'], '底部 Tab 栏的圆角缺省没接到气质的 --au-r-bar 上(或被定义了不止一次)');
  for (const cls of ['glass', 'glass-pop', 'glass-thin', 'au-hall', 'au-ghost', 'au-seg', 'au-input']) {
    assert.match(block(cls), /border: var\(--au-bw\) solid/, `.${cls} 的描边粗细没读 --au-bw`);
  }
});

test('① 每一档非缺省气质都有夜 + 昼两块,且都把玻璃系数压成 0', () => {
  for (const m of MOODS) {
    if (m.id === DEFAULT_MOOD) continue;
    const d = rule(`:root[data-mood="${m.id}"]`);
    assert.equal(d.get('--au-glass-k'), '0', `${m.id} 没把玻璃系数压成 0`);
    for (const k of ['--au-r-lg', '--au-r-xl', '--au-r-2xl', '--au-r-3xl']) assert.ok(d.get(k), `${m.id} 缺 ${k}`);
    const l = rule(`:root[data-mood="${m.id}"][data-mode="light"]`);
    assert.ok(l.get('--au-glass'), `${m.id} 的昼间块没给面板底`);
  }
});

test('① 每一套非缺省字体都覆盖 --font-body,值与面板预览同源', () => {
  for (const f of FONTS) {
    if (f.id === DEFAULT_FONT) continue;
    const d = rule(`:root[data-font="${f.id}"]`);
    assert.equal(d.get('--font-body'), f.family, `${f.id} 的字体栈与 skinSpec 不一致`);
    assert.match(f.href, /^https:\/\/fonts\.googleapis\.com\//, `${f.id} 没有加载地址`);
  }
});

// ── ② 缺省零变化 ─────────────────────────────────────────────────────────────

test('② 缺省零覆盖:不带 data-skin / data-mood / data-font 的规则,不许重定义原有的 --au-* 令牌', () => {
  const nightBlock = RULES.find((r) => r.sel === ':root' && /--au-acc-from/.test(r.body));
  const dayBlock = RULES.find((r) => r.sel === 'html[data-mode="light"]' && /--au-acc-from/.test(r.body));
  assert.ok(nightBlock && dayBlock, '前置断言:找不到 Aurora 原有的夜 / 昼令牌块');
  const original = new Set([...decls(nightBlock!.body).keys(), ...decls(dayBlock!.body).keys()].filter((k) => k.startsWith('--au-')));
  assert.ok(original.size >= 25, `前置断言:原有令牌只扫到 ${original.size} 个`);
  const offenders: string[] = [];
  for (const r of RULES) {
    if (r === nightBlock || r === dayBlock) continue;
    if (/data-(skin|mood|font)/.test(r.sel)) continue;
    for (const k of decls(r.body).keys()) if (original.has(k)) offenders.push(`${r.sel} → ${k}`);
  }
  assert.deepEqual(offenders, [], '有规则在缺省状态下改了原有令牌 —— 没点面板时外观就不再是原样');
});

test('② 共用派生只在写了 data-skin 时生效;Aurora 没有自己的属性值', () => {
  assert.ok(RULES.some((r) => r.sel === ':root[data-skin]'), '找不到共用派生规则');
  assert.ok(RULES.some((r) => r.sel === ':root[data-skin][data-mode="light"]'), '找不到共用派生的昼间规则');
  assert.deepEqual(RULES.filter((r) => /data-skin="aurora"/.test(r.sel)).map((r) => r.sel), [],
    'CSS 里又出现了 aurora 这一档 —— 缺省就是它,不该有属性值');
  assert.deepEqual(parseSkinState({ skin: 'aurora' }), {}, 'aurora 不是合法的配色值,存储里有也该丢弃');
});

test('② 新令牌的缺省值 = 改造前写死的那个数(逐个)', () => {
  const root = decls(RULES.find((r) => r.sel === ':root' && /--au-slot1-from/.test(r.body))!.body);
  assert.equal(root.get('--au-confetti-1'), '#22D3EE');
  assert.equal(root.get('--au-confetti-2'), '#7C9CFF');
  assert.equal(root.get('--au-confetti-3'), '#F0ABFC');
  assert.equal(root.get('--au-slot1-from'), '#22D3EE');
  assert.equal(root.get('--au-slot1-to'), '#0E6478');
  assert.equal(root.get('--au-coin-b-from'), '#F0ABFC');
  assert.equal(root.get('--au-coin-b-to'), '#7C3AED');
  assert.equal(root.get('--au-ring'), 'rgb(59 130 246 / .5)'); // Tailwind 默认 ring 色
  assert.equal(root.get('--au-glass-k'), '1');
  assert.equal(root.get('--au-r-pill'), '9999px'); // = rounded-full
  assert.equal(root.get('--au-r-bar'), '26px'); // = 底部 Tab 栏原来写死的 rounded-[26px]
  assert.equal(root.get('--au-bw'), '1px');
  const twx = tailwindConfig.theme?.extend as { borderRadius: Record<string, string>; borderWidth: Record<string, string> };
  assert.equal(twx.borderRadius.pill, 'var(--au-r-pill, 9999px)');
  assert.equal(twx.borderWidth.DEFAULT, 'var(--au-bw, 1px)');
  // 圆角:缺省值与 Tailwind 原值相等,tailwind.config 的兜底也相等
  const tw = (tailwindConfig.theme?.extend as { borderRadius: Record<string, string> }).borderRadius;
  const want: Record<string, string> = { lg: '0.5rem', xl: '0.75rem', '2xl': '1rem', '3xl': '1.5rem' };
  for (const [k, v] of Object.entries(want)) {
    assert.equal(tw[k], `var(--au-r-${k}, ${v})`, `tailwind 圆角 ${k} 的兜底不是原值`);
    assert.equal(Number.parseFloat(root.get(`--au-r-${k}`)!), Number.parseFloat(v), `--au-r-${k} 的缺省不是原值`);
  }
});

test('② 玻璃基元读系数,系数为 1 时与原值相等', () => {
  const glass = [...CSS.matchAll(/\.glass\s*\{([^}]*)\}/g)].map((m) => m[1]).join('');
  assert.match(glass, /backdrop-filter: blur\(calc\(22px \* var\(--au-glass-k\)\)\) saturate\(calc\(1 \+ \.7 \* var\(--au-glass-k\)\)\)/);
  const thin = /\.glass-thin\s*\{([^}]*)\}/.exec(CSS)![1];
  assert.match(thin, /backdrop-filter: blur\(calc\(10px \* var\(--au-glass-k\)\)\)/);
  // 勘误(2026-09-21 NFGG):`.au-hall` 从「玻璃块」改成了「实色 chip 胶囊」(顶部横滑厅条),
  // 不再有 `backdrop-filter`,原来那条随之退休(守卫退休条款 ①)。
  // **反向钉住**:它不许再挂上不读系数的裸模糊 —— 那样切到三档非玻璃气质时这一条会继续糊着,
  // 而全站别处都已经是实色,只有它一块还在毛玻璃(只有实机看得见)。
  const hall = /\.au-hall\s*\{([^}]*)\}/.exec(CSS)![1];
  if (/backdrop-filter/.test(hall)) {
    assert.match(hall, /var\(--au-glass-k\)/, '厅条胶囊又挂了模糊,而且没读 --au-glass-k —— 切非玻璃气质时它不会跟着变实色');
  }
  // 勘误(2026-09-23):手机注单坞照 NFGG H5 设计稿改版,模糊从组件内联挪到 globals.css 的 `.nfgg-lo-dock .dpanel`(设计稿 28px)。
  assert.match(read('src/app/globals.css'), /\.nfgg-lo-dock \.dpanel\{[^}]*backdrop-filter:blur\(calc\(28px \* var\(--au-glass-k\)\)\)/,
    '六合彩注单栏的模糊没跟气质走');
});

test('② 首页静态稿的遗物不许回来:--g1..3 三个变量与 .fgg-home 的字体覆盖规则', () => {
  // 2026-09-20 亚洲版首页起,首页只读 --au-* 令牌、与其余页一样跟着换肤走(**四档气质、配色、字体全跟**,
  // 推翻了 2026-09-19「首页气质不跟」那条 —— 它的前提是静态稿把圆角与模糊写死在生成文件里,该前提随静态稿消失)。
  // 原来这里钉的是「--g1..3 必须有缺省、.fgg-home 必须有字体覆盖」—— 钉的对象已不存在(守卫退休条款 ①),
  // 换成反向断言:它们回来 = 有人把首页又接回了静态稿那套变量。
  assert.ok(!/--g[123]\s*:/.test(CSS), '--g1 / --g2 / --g3 又出现在 globals.css 里 —— 那是首页静态稿的变量,已随静态稿删除');
  assert.ok(!CSS.includes('.fgg-home'), '.fgg-home 又出现在 globals.css 里 —— 静态稿的首页容器类已不存在');
});

// ── ③ 接线 ────────────────────────────────────────────────────────────────────

test('③ parseSkinState:合法原样 · 非法丢弃 · 缺省值丢弃 · 坏 JSON 不抛', () => {
  assert.deepEqual(parseSkinState('{"skin":"n3","mood":"sharp","font":"serif"}'), { skin: 'n3', mood: 'sharp', font: 'serif' });
  assert.deepEqual(parseSkinState({ skin: 'nope', mood: 'x', font: 1 }), {});
  assert.deepEqual(parseSkinState({ skin: 'ember', mood: 'glass', font: 'sans' }), { skin: 'ember' });
  assert.deepEqual(parseSkinState('{bad'), {});
  assert.deepEqual(parseSkinState(null), {});
});

/** 在一个最小假 DOM 里真跑一遍首帧脚本。 */
function runInit(stored: string | null) {
  const attrs = new Map<string, string>();
  const links: string[] = [];
  const doc = {
    documentElement: { setAttribute: (k: string, v: string) => attrs.set(k, v), removeAttribute: (k: string) => attrs.delete(k) },
    createElement: () => ({ rel: '', id: '', href: '' }),
    head: { appendChild: (l: { href: string }) => links.push(l.href) },
  };
  const sessionStorage = { getItem: (k: string) => (k === SKIN_STORAGE_KEY ? stored : null) };
  runInNewContext(skinInitScript(), { document: doc, sessionStorage, JSON });
  return { attrs: Object.fromEntries(attrs), links };
}

test('③ 首帧脚本真跑:恢复合法选择、按需加载字体、坏值与空值什么都不写', () => {
  const ok = runInit(JSON.stringify({ skin: 'jade', mood: 'soft', font: 'round' }));
  assert.deepEqual(runInit(JSON.stringify({ skin: 'aurora' })).attrs, {});
  assert.deepEqual(ok.attrs, { 'data-skin': 'jade', 'data-mood': 'soft', 'data-font': 'round' });
  assert.deepEqual(ok.links, [FONTS.find((f) => f.id === 'round')!.href]);
  assert.deepEqual(runInit(JSON.stringify({ skin: 'evil', mood: 'glass', font: 'sans' })).attrs, {});
  assert.deepEqual(runInit('not json').attrs, {});
  assert.deepEqual(runInit(null).attrs, {});
});

// 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop §3.1):默认明亮 → **默认夜间**(PO 当日拍板,全站)。
// 两个方向都钉:直出不带 data-mode(= 夜)· 只有手动选过明亮的才在首帧加上。
test('③ 根布局:默认夜间 · 首帧脚本由 skinSpec 生成 · 不再跟随系统 · 渲染面板', () => {
  const layout = read('src/app/layout.tsx');
  const code = layout.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /<html lang="zh-CN" suppressHydrationWarning>/, '玩家端 <html> 没有直出默认夜间(不带 data-mode)');
  assert.doesNotMatch(code, /<html lang="zh-CN" data-mode="light"/, '玩家端 <html> 又直出了明亮 —— PO 2026-09-23 定默认夜间');
  assert.match(code, /\$\{skinInitScript\(\)\}/, '首帧脚本没有拼进 skinInitScript —— 刷新会丢掉本标签页的皮肤');
  assert.doesNotMatch(code, /prefers-color-scheme/, '首帧又在跟随系统 —— PO 2026-09-19 定默认明亮');
  // 勘误(2026-09-23 PO 定「清一次旧记忆,之后仍记住」):存储键从 `au-mode` 换成 `DAY_NIGHT_KEY`,首帧先删旧键。
  assert.match(code, /getItem\(\$\{JSON\.stringify\(DAY_NIGHT_KEY\)\}\)==='light'\)document\.documentElement\.setAttribute\('data-mode','light'\)/,
    '手动选过明亮的玩家首帧没有被切回明亮');
  assert.match(code, /LEGACY_DAY_NIGHT_KEYS\.map\(\(k\) => `localStorage\.removeItem\(/, '首帧没有删掉旧的明暗记忆 —— 以前点过日间的人打开仍是日间');
  assert.match(code, /<SkinPanel \/>/, '根布局没渲染换肤面板');
});

test('③ 昼夜钩子的首渲染与服务端一致(夜间)', () => {
  const src = read('src/components/aurora/useDayNight.ts');
  assert.match(src, /useState<DayNightMode>\('dark'\)/, '首渲染初值不是 dark —— 与服务端直出的默认夜间对不上');
  assert.match(src, /if \(typeof document === 'undefined'\) return 'dark';/);
});

test('③ 面板:下注沉浸页不渲染 · 把手不占右下角 · 用 skinSpec 的存储键', () => {
  const src = read('src/components/aurora/SkinPanel.tsx');
  assert.match(src, /if \(isBettingPath\(pathname\)\) return null;/, '下注沉浸页也渲染了换肤把手');
  const handle = /<button\s+ref=\{handleRef\}[\s\S]*?className="([^"]+)"/.exec(src);
  assert.ok(handle, '前置断言:找不到把手按钮');
  assert.match(handle![1], /\btop-1\/2\b/, '把手不在右侧中部');
  assert.doesNotMatch(handle![1], /\bbottom-/, '把手占了底部 —— 那里是底部 Tab「我的」与客服球');
  assert.match(src, /SKIN_STORAGE_KEY/, '面板没用 skinSpec 的存储键 —— 与首帧脚本对不上');
  // 勘误(2026-09-22,PO 实机):把手原来两端都常驻,而手机版面是通栏卡片、右缘就是内容 ——
  // 它压住了余额卡的「昨日返水」金额与未登录欢迎卡的「已有账号」。现在**只在电脑上**渲染,
  // 手机的门在「我的 · 设置 · 配色 / 气质 / 字体」那一行。原来那条「『换肤』二字两端都要有」
  // 随之退休(守卫退休条款 ①:它断的那句话已不存在 —— 手机上没有把手了),换成下面三条。
  assert.match(handle![1], /\bhidden\b/, '换肤把手又在手机上常驻了 —— 它会压住余额卡 / 欢迎卡右缘的内容');
  assert.match(handle![1], /\blg:flex\b/, '换肤把手在电脑上也不显示了 —— 电脑没有底部 Tab,把手是那里的入口');
  // **面板不许跟着藏** —— 藏了才是真的把手机的换肤能力删掉(手机是从「我的」那一行调起它的)
  const panel = /id="au-skin-panel"[\s\S]*?className="([^"]+)"/.exec(src);
  assert.ok(panel, '前置断言:找不到换肤面板');
  assert.doesNotMatch(panel![1], /\bhidden\b|\blg:block\b/, '换肤面板在手机上被藏掉了 —— 「我的」那一行会点了没反应');
  // 手机那扇门:个人中心那一行必须真的在派调起信号(接线钉住,不然把手一藏手机就彻底没入口)
  assert.match(read('src/components/aurora/MemberMenu.tsx'), /onClick=\{openSkinPanel\}/, '个人中心「配色 / 气质 / 字体」那一行没有调起换肤面板 —— 手机端换肤零入口');
  assert.match(src, /window\.addEventListener\(SKIN_OPEN_EVENT, onOpen\)/, '面板不再监听调起信号 —— 手机端那一行会点了没反应');
});

test('③ 原来写死强调色的四处改读令牌(逐处)', () => {
  assert.match(read('src/components/CheckinCelebration.tsx'), /tok\('--au-confetti-1'/, '签到彩纸没跟主色');
  const canv = read('src/app/games/[game]/GameCanvases.tsx');
  assert.match(canv, /if \(m >= 1\) return \['var\(--au-slot1-from\)', 'var\(--au-slot1-to\)'\];/, 'Plinko 1 倍槽没跟主色');
  assert.match(canv, /linear-gradient\(145deg, var\(--au-coin-b-from\), var\(--au-coin-b-to\)\)/, '硬币反面没跟主色');
  assert.match(read('src/app/games/[game]/GamePlay.tsx'), /focus:ring-\[color:var\(--au-ring\)\]/, '下注输入框焦点环没跟主色');
});

test('⑩ 明暗记忆换了新键(PO 2026-09-23「清一次旧记忆,之后仍记住」),旧键只许出现在退役登记里', async () => {
  const { DAY_NIGHT_KEY, LEGACY_DAY_NIGHT_KEYS } = await import('../src/lib/skinSpec');
  assert.ok(!(LEGACY_DAY_NIGHT_KEYS as readonly string[]).includes(DAY_NIGHT_KEY), '新键又改回了旧键 —— 旧记忆会被捡回来,点过日间的人打开仍是日间');
  assert.ok(LEGACY_DAY_NIGHT_KEYS.includes('au-mode'), '旧键没登记为退役 —— 首帧不会删它');
  const { execSync } = await import('node:child_process');
  const hits = execSync("git grep -n \"'au-mode'\" -- src || true", { encoding: 'utf8' }).split('\n').filter(Boolean)
    .filter((l) => !l.startsWith('src/lib/skinSpec.ts:'));
  assert.deepEqual(hits, [], '还有地方直接读写旧键 au-mode(应走 DAY_NIGHT_KEY)');
});

