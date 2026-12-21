// /v2 素材落地:把设计稿单文件里内嵌的素材拆成独立文件,写进 `public/v2/assets/`。
//
// 用法:`npm run v2:assets [-- --src <设计稿原件目录>] [-- --out <输出目录>]`
//   --src  默认 `docs/campaigns/2026-12-19-new-ui-v2/design-source/`(要求其中有 pc-h5.html 与 app.html)。
//          原件若被移出工作树,先 `git show 7e8edf1:<路径> > <被忽略的本地目录>/…` 取出来再传这个参数。
//   --out  默认 `public/v2/assets/`。
//
// ── 只在设计稿更新时由开发重跑,运维无需执行 ───────────────────────────────
// 产物(素材文件)入库;脚本**幂等**:内容没变的文件不重写,目录里多出来的旧素材会被删掉,
// 所以「排除表改了 → 重跑」就是全部动作。
//
// ── 设计稿是外来文件 ──────────────────────────────────────────────────────
// 这里只把它当**数据**读:按字节找 `window.__offlineAssets=` 那段 JSON 解析,不执行其中任何脚本。
// 文件名来自外来数据,写盘前必须过白名单(只许 `[A-Za-z0-9._-]` + svg/webp 后缀),
// 否则 `../../x` 这类名字能写到仓库任意位置。SVG 里出现脚本 / 事件属性 / 外链也直接报错 ——
// 它们会以本站同源身份被浏览器打开。
//
// ── 两版合并的口径(取证:`design-diff.md` §1.5)────────────────────────────
// PC/H5 版(pc-h5.html)241 个 + App 版(app.html)150 个,共有 143 个(内容全同)
// → 并集 248 个;同名不同内容 = 报错停下(当前 0 次)。
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_SRC = join(ROOT, 'docs/campaigns/2026-12-19-new-ui-v2/design-source');
export const DEFAULT_OUT = join(ROOT, 'public/v2/assets');
export const SOURCES = ['pc-h5.html', 'app.html'];

/** 精确文件名表 → 正则(排除表里按名点到的那几组用)。 */
const exact = (names) => new RegExp(`^(?:${names.map((n) => n.replace(/[.]/g, '\\.')).join('|')})$`);

/**
 * **排除表**:这些素材本轮不落地。改了之后重跑脚本即可(目录里已有的会被删)。
 * 键 = 匹配文件名的正则;`why` 写清挂在哪条决定上。
 * 第 4 条起是 X20(验收后续 N3,PO 2026-12-21 D-729「按你建议来」)按引用扫描删掉的 121 个:
 * src 的 /v2 扫描面里没有引用(完整文件名 / 不带扩展名两种写法都查过),375 与 1440 走查也一次没请求过。
 * 删掉的都能从 git 历史或设计稿原件(`design-source/README.txt` 的取回命令)找回;
 * 以后某页要用其中一个:从这里删掉那一项 → 重跑 `npm run v2:assets` → 在 src 里引用它。
 */
export const EXCLUDE = [
  { re: /^license\.svg$/, why: '页脚博彩牌照图标:对外展示的合规内容,放不放由 PO 在 HS2 ③ 定(plan.md §7;design-diff.md D3)' },
  { re: /^partner\d+\.(svg|webp)$/, why: '页脚合作方标志 partner0–12:商务内容,放不放、放哪几个由 PO 在 HS2 ③ 定(plan.md §7;design-diff.md D3)' },
  { re: /^demoqr\d+\.svg$/, why: '演示二维码 demoqr0–5:design-diff.md §3 F7「不许进产出」靶子,不能当真二维码用' },
  { re: /^(?:promo|slot|vlive|vfish|vfishdb|vsports)\d+\.webp$/, why: 'X20:设计稿演示图(活动卡 promo0–4 · 电子演示封面 slot8–39 · 视讯 / 捕鱼 / 体育演示大图);页面取真数据,本批不用' },
  { re: exact(['e7004.svg', '520a1.svg', '32cfe.svg', '80910.svg', 'b9c8a.svg', 'eb770.svg', 'f89d8.svg']), why: 'X20:App 版独有的分类栏 / 底栏图标;design-diff.md D1c、D4 已定以 PC/H5 那套为准' },
  { re: exact(['logo.webp', '910b0.webp']), why: 'X20:设计稿那家站点的宽 logo 与口号图;T09a 品牌外泄修复已定不用(test/v2BrandLeak.test.ts 禁止 src 引用)' },
  { re: exact(['26995.webp']), why: 'X20:设计稿的「示意二维码」;design-diff.md §3 F7 —— 不许当真二维码用' },
  { re: exact(['b3f65.webp', 'profile-amount.svg']), why: 'X20:实现时已明确不用 —— 手机「我的」头像改用宽屏那份(shellActions.ts #9)、金额图画的是演示金额(MePage 改显示真金额)' },
  { re: exact(['f2101.svg']), why: 'X20:登录页演示用的「7 位密码圆点」背景图,只在设计稿演示态出现' },
  { re: exact(['12547.webp', '29f5e.webp', '3972d.webp', '6404b.webp', '65e1f.webp', 'a6e1f.webp', 'd8523.webp', 'ddfaa.webp', 'e40bf.webp', 'e58e2.webp']), why: 'X20:设计稿演示脚本 slotCatalog 的电子游戏封面(大厅与首页取平台真游戏封面)' },
  { re: exact(['fd838.webp', '9457d.webp', 'e112e.webp', '084ed.webp', 'b3f7f.webp', '3c9e3.webp', 'b5fde.webp']), why: 'X20:设计稿演示的厂商标志(电子 PG / PP / Hacksaw / Nolimit / JDB · 捕鱼 BG / DB);大厅厂商胶囊取平台真厂商、显示名字' },
  { re: exact(['079d4.svg', '0946f.webp', '35d17.webp', '45952.svg', '45b05.webp', '566c2.webp', '64898.svg', '682b3.webp', '85c94.svg', '8ab59.svg', '9c6b6.webp', 'ec993.webp', 'f3c92.webp', 'f5572.svg', 'f6d83.webp', '897d1.svg']), why: 'X20:设计稿首页 / 登录注册页(view-guest · view-home · view-login 等)上实现时没有采用的演示图与装饰' },
  { re: exact(['09556.webp', '80c18.webp', 'b242c.webp']), why: 'X20:设计稿优惠页(view-offers)的演示活动图;优惠页取真活动(test/v2Offers.test.ts 禁止搬演示素材)' },
  { re: exact(['0137e.svg', '7482f.svg', '11e47.webp', '21490.webp', '543fe.webp', '70c5a.webp', 'b8100.webp', 'd8d93.webp', '25c44.svg', '25eac.webp', '3de1a.svg', '48448.webp', '535a3.svg', '89a34.webp', '99374.webp', '25ee0.webp', '5db7e.svg', '8cbaf.webp', 'f2084.svg', '3d5eb.webp', '75fd2.webp', '82686.webp', '9209a.svg', 'bb102.svg', 'fb015.webp']), why: 'X20:设计稿六个大厅(彩票 / 视讯 / 体育 / 捕鱼 / 捕鱼 DB)上的演示游戏图与装饰;大厅取平台真游戏' },
  { re: exact(['8c3bf.svg', '8ca49.svg']), why: 'X20:设计稿「我的」页(view-me)上实现时没有采用的两个图标' },
];
// 另:内嵌字体 DOUYUFont 不是 __offlineAssets 里的素材,它在样式第 1 块的 @font-face 里,
// 由 scripts/v2-styles.mjs 的同名排除处理(字体授权待 PO 定,HS2 ③)。

/**
 * **设计稿里内容相同、名字不同的素材**(sha256 相同)。设计稿模板与演示脚本**各按不同的名字引用**它们,
 * 只留一份会让按另一个名字引用的地方裂图,所以两份都落地、在这里登记。
 * 守卫 `test/v2Assets.test.ts`:目录里**不在这张表里**的内容重复必红;表里的每一对必须仍是重复(自清洁)。
 * X20 起为空:原登记的 5 对 —— 23f1b/7482f · 3972d/f3c92 · 45b05/6404b · 65e1f/682b3 · 9c6b6/a6e1f ——
 * 9 个已进排除表;23f1b.svg 作为充值页素材留着(见 KEEP_UNREFERENCED),它的另一半 7482f.svg 删了,
 * 所以目录里已没有重复。以后再出现重复:先想清楚为什么要两个名字,再登记。
 * @type {string[][]}
 */
export const KNOWN_DUPLICATES = [];

/**
 * **引用扫描面(/v2)**:`public/v2/assets/` 里的素材只许被这三个目录引用(`test/v2Assets.test.ts` 的守卫:
 * 扫描面外的 src 文件出现 `v2/assets` 必红 —— 不然扫描面会悄悄漏掉引用方)。
 */
export const V2_SRC_ROOTS = ['src/components/v2', 'src/app/v2', 'src/lib/v2'];

/**
 * **无引用但留下的素材**(X20):每个文件要么在 V2_SRC_ROOTS 里被引用,要么在这里写明为什么留。
 * 守卫两头都看:目录里既没引用、也不在这里的 → 红(该删或该登记);这里登记的已被引用或已不在目录 → 红(把登记删掉)。
 */
const DEPOSIT_WHY = '充值页 / 钱包充值页(设计稿 view-deposit · view-wallet-deposit)还没做,D-673 ⑥ 定「留到最后一次性做」;拿不准那一单用不用,先留(X20)';
export const KEEP_UNREFERENCED = [
  { name: '08363.svg', why: `${DEPOSIT_WHY}。设计稿:银联扫码图标` },
  { name: '23f1b.svg', why: `${DEPOSIT_WHY}。设计稿:充值页与优惠 / 体育页共用的小图标` },
  { name: '44f41.webp', why: `${DEPOSIT_WHY}。设计稿:钱包充值页配图` },
  { name: '59b12.svg', why: `${DEPOSIT_WHY}。设计稿:钱包充值页图标` },
  { name: '70d09.svg', why: `${DEPOSIT_WHY}。设计稿:充值「注意事项」图标` },
  { name: '8d965.svg', why: `${DEPOSIT_WHY}。设计稿:复制收款地址图标` },
  { name: 'd2184.svg', why: `${DEPOSIT_WHY}。设计稿:钱包充值页图标` },
  { name: 'd50b7.svg', why: `${DEPOSIT_WHY}。设计稿:充值页与多页共用的小图标` },
  { name: 'd55fe.svg', why: `${DEPOSIT_WHY}。设计稿:支付宝图标` },
  { name: 'd96d2.svg', why: `${DEPOSIT_WHY}。设计稿:W-Payment / USDT 支付方式图标` },
  { name: 'f284d.svg', why: `${DEPOSIT_WHY}。设计稿:充值页图标` },
];

/** 去掉 JS / CSS 注释(块注释 + 行注释;`https://` 这类冒号后的 `//` 不算)。注释里提到的文件名不算引用。 */
export function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\])\/\/.*$/gm, '$1');
}

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * 素材 `name` 在(已去注释的)源码文本里有没有被引用。两种写法都算:
 *   ① 完整文件名 `27a43.svg`(前后不接文件名字符,后面也不接 `.bak` 这类再一层后缀);
 *   ② 不带扩展名、整个是一个字符串字面量 `'7da09'` —— 页面按 `${icon}.svg` / `${id}.svg` 拼名时就是这样写的
 *      (MePage 的图标表、大厅分类 id、首页宫格 key)。只查 ① 会把这些在用的当成无引用。
 * 按编号拼名(`'promo'+i`、`slot${i}` 一类)今天 src 里没有;出现了,这两条都认不出来 → 新素材被判无引用、守卫红,会有人来看。
 */
export function isReferenced(name, texts) {
  const base = name.replace(/\.(svg|webp)$/, '');
  const full = new RegExp(`(?<![A-Za-z0-9_.-])${esc(name)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`);
  const bare = new RegExp(`(['"\`])${esc(base)}\\1`);
  return texts.some((t) => full.test(t) || bare.test(t));
}

/** 源码里写明的素材名(反方向:引用了就得在目录里)。完整文件名 + 五位十六进制的不带扩展名字面量(设计稿素材的命名形状)。 */
export function referencedNames(texts) {
  const full = new Set();
  const bare = new Set();
  for (const t of texts) {
    for (const m of t.matchAll(/(?<![A-Za-z0-9_.-])([A-Za-z0-9_-]+\.(?:svg|webp))(?![A-Za-z0-9_-]|\.[A-Za-z0-9])/g)) full.add(m[1]);
    for (const m of t.matchAll(/(['"`])([0-9a-f]{5})\1/g)) bare.add(m[2]);
  }
  return { full: [...full].sort(), bare: [...bare].sort() };
}

const NAME_OK = /^[A-Za-z0-9._-]+\.(svg|webp)$/;
const MIME = { svg: 'image/svg+xml', webp: 'image/webp' };
const SVG_UNSAFE = /<script|<foreignObject|\son[a-z]+\s*=|(?:xlink:)?href\s*=\s*["']\s*(?:https?:|javascript:|\/\/)/i;

export function excludedBy(name) {
  return EXCLUDE.find((e) => e.re.test(name)) ?? null;
}

/** 从设计稿单文件里取出 `window.__offlineAssets` 那段 JSON:{ 文件名: [mime, base64] }。 */
export function readOfflineAssets(file) {
  const buf = readFileSync(file);
  const key = Buffer.from('window.__offlineAssets=');
  const i = buf.indexOf(key);
  if (i < 0) throw new Error(`${file}:找不到 window.__offlineAssets=`);
  if (buf.indexOf(key, i + 1) >= 0) throw new Error(`${file}:window.__offlineAssets= 出现了不止一次,拆不准`);
  const j = buf.indexOf(Buffer.from('</script>'), i);
  if (j < 0) throw new Error(`${file}:window.__offlineAssets 之后没有 </script>`);
  const text = buf.subarray(i + key.length, j).toString('utf8').trim().replace(/;$/, '');
  const obj = JSON.parse(text);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(`${file}:__offlineAssets 不是对象`);
  return obj;
}

function decodeOne(file, name, rec) {
  if (!NAME_OK.test(name)) throw new Error(`${file}:素材名不合规(只许 [A-Za-z0-9._-] + .svg/.webp):${JSON.stringify(name)}`);
  if (!Array.isArray(rec) || rec.length !== 2) throw new Error(`${file}:${name} 的记录不是 [mime, base64]`);
  const [mime, b64] = rec;
  const ext = name.split('.').pop();
  if (MIME[ext] !== mime) throw new Error(`${file}:${name} 后缀与 mime 不符(${mime})`);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new Error(`${file}:${name} 不是合法 base64`);
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length) throw new Error(`${file}:${name} 解码后为空`);
  if (ext === 'svg' && SVG_UNSAFE.test(bytes.toString('utf8'))) throw new Error(`${file}:${name} 含脚本 / 事件属性 / 外链,拒绝落地`);
  return bytes;
}

const sha = (b) => createHash('sha256').update(b).digest('hex');

/** 两版合并。返回 { files: Map<名, bytes>, stats }。同名不同内容直接抛错。 */
export function collect(srcDir) {
  const per = {};
  for (const f of SOURCES) {
    const p = join(srcDir, f);
    if (!existsSync(p)) throw new Error(`原件目录里没有 ${f}:${p}`);
    const raw = readOfflineAssets(p);
    per[f] = new Map(Object.entries(raw).map(([n, r]) => [n, decodeOne(f, n, r)]));
  }
  const [a, b] = SOURCES.map((f) => per[f]);
  const files = new Map();
  let common = 0;
  for (const [n, bytes] of a) files.set(n, bytes);
  for (const [n, bytes] of b) {
    if (a.has(n)) {
      common++;
      if (!a.get(n).equals(bytes)) throw new Error(`同名不同内容:${n}(${SOURCES[0]} ${sha(a.get(n)).slice(0, 8)} ≠ ${SOURCES[1]} ${sha(bytes).slice(0, 8)}),先问设计侧以哪版为准`);
    } else files.set(n, bytes);
  }
  const stats = {
    [SOURCES[0]]: a.size, [SOURCES[1]]: b.size, common,
    [`${SOURCES[0]} 独有`]: a.size - common, [`${SOURCES[1]} 独有`]: b.size - common, union: files.size,
  };
  return { files, stats };
}

export function run({ src = DEFAULT_SRC, out = DEFAULT_OUT, log = console.log } = {}) {
  const { files, stats } = collect(src);
  const keep = new Map();
  const excluded = [];
  for (const [n, bytes] of [...files].sort(([x], [y]) => (x < y ? -1 : 1))) {
    const ex = excludedBy(n);
    if (ex) excluded.push(n); else keep.set(n, bytes);
  }
  mkdirSync(out, { recursive: true });
  let written = 0;
  let removed = 0;
  let bytesTotal = 0;
  for (const [n, bytes] of keep) {
    bytesTotal += bytes.length;
    const p = join(out, n);
    if (existsSync(p) && readFileSync(p).equals(bytes)) continue;
    writeFileSync(p, bytes);
    written++;
  }
  for (const n of readdirSync(out)) {
    if (keep.has(n)) continue;
    if (!NAME_OK.test(n)) throw new Error(`输出目录里有不认识的文件,不敢删:${join(out, n)}`);
    unlinkSync(join(out, n));
    removed++;
  }
  log(`v2:assets  ${Object.entries(stats).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
  log(`v2:assets  排除 ${excluded.length}:${excluded.join(' ')}`);
  log(`v2:assets  落地 ${keep.size} 个(${bytesTotal} B)→ ${out};本次写 ${written} · 删 ${removed}`);
  return { stats, kept: [...keep.keys()], excluded, written, removed, bytesTotal };
}

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? resolve(process.argv[i + 1]) : fallback;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run({ src: arg('src', DEFAULT_SRC), out: arg('out', DEFAULT_OUT) });
  } catch (e) {
    console.error(`v2:assets 失败:${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}
