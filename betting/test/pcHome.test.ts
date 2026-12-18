import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 电脑端首页(PRD docs/prd/2026-09-23-pc-nfgg-desktop.md §3.2-1;顶部「修订」:逻辑一律不改,只做电脑端页面)。
// 钉四件事,逐件各一条(纪律 ②⁷):
//  ① 电脑端整页只在 `hidden lg:block` 里,旧的三块(Banner / 公告条 / 楼层)在电脑端逐块隐藏 —— 手机那一份一个字不动;
//  ② 电脑端要的两份额外数据(六合彩 / 公告)**只在 min-width:1024px 为真时才请求**,首页读侧不加取数;
//  ③ 占位版块(在线人数 / 本年期数 / 平均到账 / APP 下载 / 游客看到的六合彩)不写任何数字;
//  ④ 滚动吸附只挂在电脑端首页上。

const read = (f: string) => readFileSync(f, 'utf8');
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const PAGE = 'src/app/page.tsx';
const PC = 'src/components/home/PcHome.tsx';
const PC_LOT = 'src/components/home/PcHomeLottery.tsx';
const CSS = 'src/styles/pc/home.css';

/** 一段 JSX 源码里「玩家看得见的字」:JSX 文本节点 + 字符串字面量。 */
function visibleStrings(src: string): string[] {
  const texts = [...src.matchAll(/>([^<>{}]+)</g)].map((m) => m[1].trim()).filter(Boolean);
  const lits = [...src.matchAll(/'([^'\n]*)'/g)].map((m) => m[1]).filter(Boolean);
  return [...texts, ...lits];
}

test('① 电脑端整页装在 hidden lg:block 里,且首页真的渲染了它', () => {
  assert.match(code(PC), /<div ref=\{rootRef\} className="pc-home hidden lg:block">/, 'PcHome 的根不是 `hidden lg:block` —— 手机上会多出一整页');
  assert.match(code(PAGE), /<PcHome\b/, '首页没有渲染 PcHome');
});

test('① 旧首页三块在电脑端逐块隐藏(手机不受影响)', () => {
  const page = code(PAGE);
  assert.match(page, /<div className="order-1 empty:hidden lg:hidden"><BannerCarousel /, 'Banner 在电脑端没隐藏 —— 电脑首页会叠出旧 Banner');
  assert.match(page, /<div className="order-2 empty:hidden lg:hidden"><AnnouncementBanner /, '公告条在电脑端没隐藏');
  assert.match(page, /<div className="order-5 lg:hidden"><HomeFloors /, '楼层在电脑端没隐藏');
});

test('② 六合彩 / 公告只在电脑端请求:每一个 fetch 都在 min-width:1024px 那道闸后面', () => {
  const pc = code(PC);
  assert.match(pc, /const DESKTOP_MQ = '\(min-width: 1024px\)';/, '屏宽闸的断点不是 1024px(与 lg 不同源)');
  assert.match(pc, /const mq = window\.matchMedia\(DESKTOP_MQ\);/, '闸不是用 matchMedia 现判的');
  const gated = regionFrom(pc, 'const loadDesktopFeeds = () => {', '\n    };\n', '电脑端取数函数');
  assert.match(gated, /^\s*const loadDesktopFeeds = \(\) => \{\s*if \(started \|\| !mq\.matches\) return;/, '取数函数第一句不是屏宽闸');
  const all = (pc.match(/fetch\(/g) ?? []).length;
  const inside = (gated.match(/fetch\(/g) ?? []).length;
  assert.ok(all >= 2, `PcHome 里只找到 ${all} 个 fetch —— 扫描面塌了`);
  assert.equal(inside, all, '有 fetch 写在屏宽闸外面 —— 手机也会发这个请求');
  assert.doesNotMatch(code(PC_LOT), /fetch\(/, 'PcHomeLottery 自己发了请求(应由 PcHome 在闸后统一取)');
  assert.doesNotMatch(code('src/lib/homePage.ts'), /PcHome|\/api\/announcements|\/api\/lottery/, '首页读侧为电脑端加了取数 —— PRD 修订:服务端读侧不动');
});

test('③ 占位版块不写数字:统计卡 / APP 下载 / 游客与未开放的六合彩', { todo: 'PO 2026-09-24 定先不拦:线上是演示环境,首页演示数字有意为之(ADR-54)' }, () => {
  const pc = code(PC);
  const stats = regionFrom(pc, 'function Stats(', 'interface NewsCard', '统计卡');
  // 带「正在接入」的三张卡逐张查(合并成一条的话,删掉其中一张的占位照样绿)
  const soonCards = [...stats.matchAll(/<div className="pc-stat [^"]*"[^>]*>\s*<div className="pc-n"><Soon \/><\/div>[\s\S]*?<\/div>\s*<\/div>/g)].map((m) => m[0]);
  assert.equal(soonCards.length, 3, `统计卡里的「正在接入」应有 3 张(在线 / 期数 / 到账),实际 ${soonCards.length}`);
  for (const c of soonCards) assert.deepEqual(visibleStrings(c).filter((s) => /\d/.test(s)), [], `占位统计卡里出现了数字:${c}`);
  assert.match(pc, /function Soon\(\) \{ return <span className="pc-soon">正在接入<\/span>; \}/, '「正在接入」占位不是统一那一句');

  const app = regionFrom(pc, 'function AppDownload(', 'const SECTIONS', 'APP 下载');
  assert.deepEqual(visibleStrings(app).filter((s) => /\d/.test(s)), [], 'APP 下载区写了数字(版本号 / 人数之类都是编的)');

  const strip = regionFrom(code(PC_LOT), "if (feed.state !== 'ok') {", 'const phase = phaseOf(feed, now);', '六合彩速递 · 无数据分支');
  assert.deepEqual(visibleStrings(strip).filter((s) => /\d/.test(s)), [], '游客 / 未开放 / 取数失败的六合彩速递写了数字');

  // 勘误(2026-09-23,PO 定电脑端严格照原型 · 图片照原型占位图):原来钉「二维码位不许画原型那两层条纹」,
  // 改为钉「条纹图案可以画,但二维码位里不许有任何文字 / 数字,且那张卡的说明行必须是『正在接入』」——
  // 条纹本身扫不出任何东西,真正会误导人的是配一句像版本号的说明(原型写的是「iOS 14.0+」)。
  const qrCard = regionFrom(app, '<button type="button" key={label} className="pc-qr"', '</button>', '二维码卡');
  assert.match(qrCard, /<div className="pc-code" aria-hidden \/>/, '二维码位里又塞了内容(应只是一块图案)');
  assert.match(qrCard, /<small>正在接入<\/small>/, '二维码卡的说明行不再是「正在接入」—— 条纹图案会被当成真下载码');
});

test('④ 滚动吸附只在电脑端首页:挂在 html:has(.pc-home) 上', () => {
  const css = read(CSS).replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /html:has\(\.pc-home\) \{ scroll-snap-type: y mandatory;/, '首页吸附没挂在 html:has(.pc-home) 上');
  const bare = css.split('\n').filter((l) => /scroll-snap-type:\s*y/.test(l) && !/html:has\(\.pc-home\)/.test(l));
  assert.deepEqual(bare, [], '有不带首页限定的纵向吸附 —— 别的电脑端页面也会被吸住');
});

test('动效在「减少动效」时关掉:倾斜 / 磁吸 / 视差走同一个判定,进场不先藏', { todo: 'PO 2026-09-24 定先不拦:远端同事电脑端样式改动所致,照跑照报、不判红(ADR-54)' }, () => {
  const pc = code(PC);
  assert.match(pc, /const motionOff = \(\) => typeof window === 'undefined' \|\| window\.matchMedia\(REDUCED_MQ\)\.matches/, '动效闸没看系统「减少动效」');
  for (const fn of ['function onTilt(', 'function onMagnet(', 'const onMove = (']) {
    const body = regionFrom(pc, fn, '\n}', fn).slice(0, 400);
    assert.match(body, /motionOff\(\)/, `${fn} 没过动效闸`);
  }
  const reveal = regionFrom(pc, 'const spy = new IntersectionObserver', "root.dataset.reveal = 'on';", '进场');
  assert.match(reveal, /if \(window\.matchMedia\(REDUCED_MQ\)\.matches\) return/, '减少动效时仍把内容先藏起来');
});
