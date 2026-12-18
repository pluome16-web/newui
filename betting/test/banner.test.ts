import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import {
  BANNER_DESK_W, BANNER_DESK_H, BANNER_MOB_W, BANNER_MOB_H,
  BANNER_INTERVAL_MS, BANNER_MOB_ASPECT, BANNER_DESK_HINT, BANNER_MOB_HINT, thumbSize,
  BANNER_MOB_FALLBACK_CROP_PCT, BANNER_MOB_FALLBACK_SAFE_PX,
} from '../src/lib/bannerSpec';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*') && !t.startsWith('{/*');
}).join('\n');

// 首页 Banner 改版(2026-08-06 用户需求:通栏 · 桌面固定 600 · 移动 1080×500 ·
// 5 秒自动切换 · 删掉内置默认帧)。
//
// 这一批**会静默出错**的地方有两类,都不报错:
// ① **尺寸两处漂**:后台告诉运营传 A,玩家端按 B 裁 —— 运营做的图上的字被裁掉,
//    而两处代码单看都对。所以数字只有一份,两个消费方都从它来。
// ② **通栏把页面撑得能左右拖 / 顶栏不再吸顶**:`100vw` 含滚动条宽度,兜它只能用
//    `overflow-x: clip`;用 `hidden` 会建立滚动容器、让 `position: sticky` 失效。
//    这两件事 typecheck 与单测都看不见,只有打开浏览器才知道 —— 所以这里钉住写法。

// ── 尺寸单源 ───────────────────────────────────────────────────────────────

test('尺寸口径:桌面 2560×600 · 移动 1080×500 · 切换 5 秒', () => {
  assert.equal(BANNER_DESK_W, 2560);
  assert.equal(BANNER_DESK_H, 600);
  assert.equal(BANNER_MOB_W, 1080);
  assert.equal(BANNER_MOB_H, 500);
  assert.equal(BANNER_INTERVAL_MS, 5000);
});

test('**移动比例是算出来的,不是手写的**', () => {
  assert.equal(BANNER_MOB_ASPECT, '1080 / 500');
  assert.match(read('src/lib/bannerSpec.ts'), /\$\{BANNER_MOB_W\} \/ \$\{BANNER_MOB_H\}/);
});

test('后台提示文案由同一份数字生成', () => {
  assert.equal(BANNER_DESK_HINT, '2560×600');
  assert.equal(BANNER_MOB_HINT, '1080×500');
});

// 2026-09-23:原来那条「后台不许出现旧尺寸」只扫 `BannersClient` 一个文件,于是 `schema.prisma` 注释里
// 那组已废弃的旧尺寸(移动还写成竖版)一直活着 —— 扫描面窄一格,守卫就等于空转。改成反查:
// **尺寸字面量在 src / prisma 里只许出现在 `bannerSpec.ts`**(测试文件与文档不扫:前者本来就要写出数字来断言,
// 后者是历史)。带「勘误」的行豁免(纪律 ②ʸ)。
// 扫描面照设计线文档 A 批第 4 条:src / prisma / scripts / docs,.ts/.tsx/.prisma/.md/.css/.mjs。
// 两处不扫:`test/`(断言本来就要写出数字)与 docs 下的**历史件**(changelog 分片 / 盘点 / 验收 / 战役 / 归档 / PRD / 发布说明 ——
// 那些是当时的记录,改写历史比留着旧数字更糟;它们也都不是运营照着做图的地方)。
const HISTORY = /^docs\/(changelog|inventory|reviews|campaigns|archive|prd|releases|decisions)\b|^docs\/CHANGELOG\.md$/;
test('**尺寸字面量只许出现在 bannerSpec.ts**(src + prisma + scripts + 活文档 反查)', { todo: 'PO 2026-09-24 定先不拦:远端同事电脑端样式改动所致,照跑照报、不判红(ADR-54)' }, () => {
  const files = repoFiles(/^(src|prisma|scripts|docs)\/.*\.(ts|tsx|prisma|css|md|mjs)$/).filter((f) => !HISTORY.test(f));
  assert.ok(files.length > 300 && files.includes('src/components/lobby/BannerCarousel.tsx') && files.includes('docs/design-system.md'), `扫描面塌了(${files.length} 个文件)`);
  const bad: string[] = [];
  for (const f of files) {
    if (f === 'src/lib/bannerSpec.ts') continue;
    read(f).split('\n').forEach((l, i) => {
      if (/勘误/.test(l)) return;
      if (/\b(2560|1080|1440)\s*[×x]\s*(600|500|360|900)\b/.test(l)) bad.push(`${f}:${i + 1}  ${l.trim().slice(0, 80)}`);
    });
  }
  assert.deepEqual(bad, [], `这些地方手抄了 Banner 尺寸(应指向 bannerSpec):\n${bad.join('\n')}`);
});

// 移动槽留空的代价:数字由四个尺寸常量算出,后台两处(列表角标、弹窗红字)都读它。
test('**移动槽回退裁切比例是算出来的**,后台列表对缺移动图的行挂角标,列头不许再叫「竖」', () => {
  assert.equal(BANNER_MOB_FALLBACK_CROP_PCT, 24.7);
  assert.deepEqual(BANNER_MOB_FALLBACK_SAFE_PX, { from: 632, to: 1928 });
  assert.doesNotMatch(code(read('src/lib/bannerSpec.ts')), /CROP_PCT = (24\.7|25)\b/, '裁切比例是手写的 —— 尺寸一改就是假话');
  const admin = code(read('src/app/admin/banners/BannersClient.tsx'));
  // 逐处钉(纪律 ②⁷):角标文字 · 角标悬停说明 · 弹窗红字,三处各自读常量
  assert.match(admin, /<Tag color="error"[^>]*>缺移动图 · 手机端左右各裁 \{BANNER_MOB_FALLBACK_CROP_PCT\}%<\/Tag>/, '列表角标没写出裁切比例(或没读常量)');
  assert.match(admin, /<Tooltip title=\{`[^`]*\$\{BANNER_MOB_FALLBACK_CROP_PCT\}%/, '角标悬停说明没读裁切常量');
  assert.match(admin, /左右各裁掉 \{BANNER_MOB_FALLBACK_CROP_PCT\}%/, '弹窗红字没读裁切常量');
  assert.match(admin, /\{!b\.mobLightUrl && \(/, '列表的缺图角标没有按亮色移动图判');
  assert.match(admin, /<Text strong>四张齐传时<\/Text>两端都不裁/, '桌面「不裁」没限定为「四张齐传时」(回退路径会裁)');
  assert.match(admin, /title: '移动图\(横\)'/, '列头不是「移动图(横)」');
  assert.doesNotMatch(admin, /title: '移动图\(竖\)'/, '列头还叫「竖」—— 会让运营按竖版做图');
  assert.doesNotMatch(admin, /左右按屏宽裁切/, '上传提示还在描述已被取代的旧渲染方式');
});

test('缩略图按真实比例算(桌面扁、移动接近 2:1)', () => {
  assert.deepEqual(thumbSize(true, 132), { width: 132, height: 31 });
  assert.deepEqual(thumbSize(false, 60), { width: 60, height: 28 });
  // 桌面比移动更扁 —— 反了的话运营在列表里看到的形状是错的
  assert.ok(thumbSize(true, 100).height < thumbSize(false, 100).height);
});

test('**两个消费方都读同一份常量**(否则数字必然漂)', () => {
  const player = code(read('src/components/lobby/BannerCarousel.tsx'));
  const admin = code(read('src/app/admin/banners/BannersClient.tsx'));
  assert.match(player, /from '@\/lib\/bannerSpec'/, '玩家端没读单源尺寸');
  assert.match(admin, /from '@\/lib\/bannerSpec'/, '后台没读单源尺寸');
  // 玩家端不许再出现写死的高度/间隔
  assert.doesNotMatch(player, /\b6000\b/, '自动切换间隔还写着 6000 —— 常量没接上');
  assert.doesNotMatch(player, /aspect-\[4\/1\]|aspect-\[6\/5\]/, '还留着旧比例的 Tailwind 类');
  // 后台不许再出现旧建议尺寸(注释里的勘误说明豁免)
  assert.doesNotMatch(admin, /1440×360|1080×900/, '后台还在告诉运营传旧尺寸');
});

// ── 通栏 ───────────────────────────────────────────────────────────────────

test('**通栏做成基元,页面不许自造私有样式**', () => {
  const css = read('src/app/globals.css');
  assert.match(css, /\.au-bleed\s*\{/, '没有通栏基元');
  assert.match(css, /margin-inline:\s*calc\(50% - 50vw\)/, '通栏没挣脱最大宽度容器');
  assert.match(code(read('src/components/lobby/BannerCarousel.tsx')), /au-bleed/, '轮播没用通栏基元');
});

test('**兜横向溢出必须用 clip,不能用 hidden**(hidden 会让顶栏不再吸顶)', () => {
  const css = read('src/app/globals.css');
  assert.match(css, /\.au-shell\s*\{[^}]*overflow-x:\s*clip/, '外壳没兜住 100vw 多出来的滚动条宽度');
  assert.doesNotMatch(css, /\.au-shell\s*\{[^}]*overflow-x:\s*hidden/,
    'overflow-x: hidden 会建立滚动容器 → position: sticky 失效 → 顶栏三行不再吸顶');
});

test('通栏之后不许再有圆角与玻璃外框(圆角要留白才成立)', () => {
  const player = code(read('src/components/lobby/BannerCarousel.tsx'));
  const wrapper = player.slice(player.indexOf('au-bleed'), player.indexOf('slides.map'));
  assert.doesNotMatch(wrapper, /rounded-3xl/, '通栏还挂着圆角 —— 贴屏幕边的圆角只会露出四个缺口');
  assert.doesNotMatch(wrapper, /\bglass\b(?!-pop)/, '通栏还套着玻璃卡外框');
});

// ── 内置默认帧已删除 ───────────────────────────────────────────────────────

test('**内置默认帧不许回来**(代码面)', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200, `扫描面塌了,只有 ${files.length} 个文件`);
  assert.ok(files.includes('src/lib/bannerSpec.ts'), '本批新文件不在扫描面里 —— 守卫在空转');

  for (const f of files) {
    const src = code(read(f));
    assert.doesNotMatch(src, /\bdefaultSlides\b/, `${f} 还在用 defaultSlides`);
    assert.doesNotMatch(src, /\bTextSlide\b/, `${f} 还有文本兜底帧组件`);
  }
});

test('**运营看得见的文案里也不许再说它存在**(纪律 ②ᶻ:删机制要 grep 它的名字)', () => {
  // 两处运营真的会读到的地方
  const dc = read('src/lib/deploymentConfig.ts');
  const banner = dc.slice(dc.indexOf("key: 'banners'"), dc.indexOf("key: 'banners'") + 400);
  assert.doesNotMatch(banner, /不配用内置默认帧/, '部署配置清单还在说会有默认帧');

  const admin = read('src/app/admin/banners/BannersClient.tsx');
  assert.doesNotMatch(admin, /平台默认图|系统内置默认帧/,
    '后台还在告诉运营「不配会显示默认图」—— 而那个机制已经删了');

  // 这一条**扫全仓的被跟踪文件**。两个配套动作,少一个它就废(纪律 ②ʸ / ②ᶻ):
  //
  // ① **留痕要豁免**。删干净的话下一个人只看到新说法,不知道旧的错在哪、为什么改。
  //    豁免判据是这一行在说「它被删了」而不是「它还在」—— 所以认「删掉/删除/已删/勘误/
  //    不再/曾是/已于」。**接受的风险**:有人写「显示内置默认帧,删除功能待定」会被误豁免;
  //    换来的是勘误可以留痕而不必被抹掉。
  // ② **扫全仓的守卫要排除自己** —— 断言文本里原样写着被扫的那个名字,不排除就恒红。
  const SELF = 'test/banner.test.ts';
  const tracked = repoFiles(/\.(ts|tsx|prisma|md)$/)
    // `docs/changelog/`:CHANGELOG 按体积切出的分片(2026-09-13 T05),与 `docs/CHANGELOG.md` 同一份历史记录。
    // 前缀大小写不同(`CHANGELOG` 匹配不到 `changelog/`),要单列。
    .filter((f) => f !== SELF && !f.startsWith('docs/CHANGELOG') && !f.startsWith('docs/changelog/') && !f.startsWith('docs/prd/'));
  assert.ok(tracked.length > 100, `扫描面塌了,只有 ${tracked.length} 个文件`);

  const offenders: string[] = [];
  for (const f of tracked) {
    for (const line of read(f).split('\n')) {
      if (!line.includes('内置默认帧')) continue;
      if (/删掉|删除|已删|勘误|不再|曾是|已于/.test(line)) continue; // 留痕豁免
      offenders.push(`${f}: ${line.trim().slice(0, 70)}`);
    }
  }
  assert.deepEqual(offenders, [], '这些地方还把「内置默认帧」当成现状');
});

test('零 banner 时整块不渲染(不是渲染一个空壳)', () => {
  const player = code(read('src/components/lobby/BannerCarousel.tsx'));
  assert.match(player, /if \(n === 0\) return null;/, '空清单没有直接返回 null');
  // 2026-08-15~2026-09-20:首页是静态稿、**Banner 前端暂不展示**,当时的判据是「后台必须当场告诉运营现在不生效」
  // (防的是假配置面:运营配了、玩家端一点反应都没有)。这条注释当年就写着「恢复展示时把这条改回来」——
  // 2026-09-20 亚洲版首页接回真实数据,现在改回来:**首页必须真的读 Banner 配置并渲染**,
  // 同时后台那条「暂不展示」的告知必须已经删掉(留着它就是对运营说假话:配了明明会生效)。
  const home = code(read('src/lib/homePage.ts'));
  assert.match(home, /getEnabledBanners\(tenant\.id\)/, '首页没有读租户的 Banner 配置 —— 后台配了玩家端没反应(假配置面)');
  assert.match(code(read('src/app/page.tsx')), /<BannerCarousel\b/, '首页没有渲染 BannerCarousel —— 读了配置却没有渲染');
  const form = code(read('src/app/admin/banners/BannersClient.tsx'));
  assert.doesNotMatch(form, /暂不展示|暂未展示|当前不展示/,
    '后台还在告诉运营「首页暂不展示 Banner」—— 首页已经恢复渲染,那句话现在是假的');
});

// ── 手动切换 ───────────────────────────────────────────────────────────────

test('**手动切换三种都在**:桌面箭头 · 进度点 · 移动滑动', () => {
  const p = code(read('src/components/lobby/BannerCarousel.tsx'));
  assert.match(p, /aria-label="上一帧"/, '少了上一帧按钮');
  assert.match(p, /aria-label="下一帧"/, '少了下一帧按钮');
  assert.match(p, /aria-label=\{`第 \$\{i \+ 1\} 帧`\}/, '进度点不是可点的按钮 —— 那就只剩滑动了');
  assert.match(p, /onTouchEnd=/, '移动端少了滑动切换');
  // 箭头只在桌面:移动端箭头会压住图,滑动才是原生习惯
  assert.match(p, /aria-label="上一帧"[^>]*hidden[^>]*sm:flex/, '箭头没有限制在桌面');
});

test('自动播在 reduced-motion 下要关掉(自动轮播属于动效)', () => {
  assert.match(
    code(read('src/components/lobby/BannerCarousel.tsx')),
    /prefers-reduced-motion: reduce/,
    '降级里漏了自动轮播',
  );
});

// ── 上传大小上限:5MB(2026-09-20 PO 定,原 1MB)──────────────────────────────

test('Banner 上传上限单源 5MB:两个接口都读 BANNER_MAX_KB,后台提示文案同步,不许留旧的 1MB', async () => {
  const { BANNER_MAX_KB } = await import('../src/lib/banners');
  assert.equal(BANNER_MAX_KB, 5 * 1024, 'Banner 上限不是 5MB');
  for (const f of ['src/app/api/admin/banners/route.ts', 'src/app/api/admin/banners/[id]/route.ts']) {
    const src = code(read(f));
    assert.ok(/saveImageFile\(form\.get\([^)]*\), BANNER_MAX_KB \* 1024\)/.test(src), `${f} 没有按 BANNER_MAX_KB 收图 —— 上限会漂`);
    assert.ok(!/saveImageFile\(form\.get\([^)]*\), [\d ]+\* 1024\)/.test(src), `${f} 里写死了一个大小数字`);
  }
  const ui = read('src/app/admin/banners/BannersClient.tsx');
  assert.match(ui, /单张 ≤5MB/, '后台 Banner 页的提示没有写 5MB —— 运营看到的说法与实际上限不一致');
  assert.ok(!/≤1MB/.test(ui), '后台 Banner 页还写着 ≤1MB');
});
