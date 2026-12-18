import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { playerSiteMeta, PLAYER_SITE_TAGLINE } from '../src/lib/siteMeta';
import { repoFiles } from './scanFiles';

// 浏览器标签页的标题。2026-08-08 修:根布局的 metadata 是静态常量,
// 于是**所有**租户的标签页都显示供货方的名字,而顶栏/页脚/邮件署名早就按租户品牌走了。
//
// 口径喂真数据跑(纪律 ②ˣ),源码扫描只用来钉接线(②⁗)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// ── ① 口径:标题就是品牌,描述不许泄露供货方 ──────────────────────────────
test('标题 = 租户品牌名本身(标签页宽度有限,不加后缀)', () => {
  assert.equal(playerSiteMeta('星澜娱乐').title, '星澜娱乐');
  assert.equal(playerSiteMeta('Acme Casino').title, 'Acme Casino');
});

test('**描述里不许出现供货方信息** —— 这是白标,玩家和搜索引擎都不该知道背后是谁', () => {
  for (const brand of ['星澜娱乐', 'Acme Casino', '']) {
    const { title, description } = playerSiteMeta(brand);
    for (const leak of ['SaaS', '多租户', '博彩 SaaS 平台']) {
      assert.ok(!title.includes(leak), `标题泄露了「${leak}」:${title}`);
      assert.ok(!description.includes(leak), `描述泄露了「${leak}」:${description}`);
    }
  }
});

test('描述带上品牌名 + 通用标语', () => {
  const { description } = playerSiteMeta('星澜娱乐');
  assert.ok(description.includes('星澜娱乐'), description);
  assert.ok(description.includes(PLAYER_SITE_TAGLINE), description);
});

test('品牌名为空/全空白时有兜底,绝不产出空标题(空标题 = 标签页显示网址)', () => {
  for (const empty of ['', '   ', '\t\n']) {
    const { title, description } = playerSiteMeta(empty);
    assert.ok(title.trim().length > 0, `空品牌产出了空标题:${JSON.stringify(title)}`);
    assert.ok(description.trim().length > 0);
  }
});

// ── ② 接线:纯函数写对了、接错地方,故障形态一模一样(纪律 ②⁗)────────────
test('根布局的标题必须**动态跟租户走**,不许退回静态常量', () => {
  const src = read('src/app/layout.tsx');
  assert.match(src, /export async function generateMetadata\(\)/,
    '根布局没有 generateMetadata —— 静态 metadata 会让所有租户共用一个标题');
  assert.doesNotMatch(src, /export const metadata\b/,
    '根布局又出现了静态 metadata:它会覆盖 generateMetadata,标题重新变成固定值');
  // 钉「标题真的来自租户品牌」,而不只是「有个 generateMetadata」
  assert.match(src, /playerSiteMeta\(tenantBrandName\(await resolveTenant\(\)\)\)/,
    'generateMetadata 没有把租户品牌喂给标题口径');
});

test('后台自己的标题不受影响(它覆盖根布局,且不该为它查一次租户)', () => {
  assert.match(read('src/app/admin/layout.tsx'), /title:\s*'管理后台'/);
  // 2026-08-12 起后台有**两侧**(`/admin` 租户 · `/platform` 平台),判据收进
  // `adminSides.isAdminSurface` 一处。原来这里钉的是 `startsWith('/admin')` 那一句写法 ——
  // 钉写法的代价是:平台后台搬走之后,漏掉那一侧照样绿,而表现是平台后台的标签页
  // 显示玩家端站点标题、并且每页白查一次租户。现在钉「走的是统一判据」。
  assert.match(read('src/app/layout.tsx'), /isAdminSurface\(headers\(\)\.get\('x-pathname'\) \?\? ''\)\) return \{\}/,
    '根布局没有跳过后台 —— 会给每个后台页面白查一次租户');
});

// ── ③ 数同类:平台名不许再出现在任何源码里 ────────────────────────────────
//
// 只扫**代码行**,注释豁免。注释里往往就写着被扫的那个名字 ——
// `siteMeta.ts` 的文件头正是在解释「这个名字为什么不许出现」,不滤会让守卫恒红,
// 而删掉那段解释,下一个人就只看得到新写法、不知道旧的错在哪(纪律 ②ʸ / ②′)。
// 判据也站得住:玩家看得见的是**字符串**,不是注释。
const codeLines = (body: string) => body.split('\n')
  .filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
  .join('\n');

test('注释豁免不许把整个守卫吃掉 —— 代码行里的同一个名字必须还抓得到', () => {
  // 这条是上面那条的正向对照:整行豁免过头会让扫描全绿,而这正是本项目栽过的形态。
  assert.ok(codeLines(`  title: '博彩 SaaS 平台',`).includes('博彩 SaaS 平台'));
  assert.equal(codeLines(` * 原来写的是「博彩 SaaS 平台」`), '');
});

test('**全仓源码里不许再硬编码平台名**(改一处不够,要这一类都没了)', () => {
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/);
  // 前置断言:扫描面塌了的话,下面的循环会空转而全绿(纪律 ②ᶻ″)
  assert.ok(files.length > 200, `扫描面只有 ${files.length} 个文件,不正常`);
  assert.ok(files.includes('src/lib/siteMeta.ts'), '本批新增的文件不在扫描面里 —— 扫描面对新代码是瞎的');

  for (const f of files) {
    const body = codeLines(read(f));
    for (const leak of ['博彩 SaaS 平台', '多租户加密货币博彩平台']) {
      assert.ok(!body.includes(leak), `${f} 里出现了平台名「${leak}」—— 玩家不该看到供货方`);
    }
  }
});
