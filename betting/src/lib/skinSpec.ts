// 玩家端换肤的**唯一口径**:配色 / 气质 / 字体的取值表、面板预览色、会话存储键与校验。纯函数,无 IO。
// PRD `docs/prd/2026-09-19-player-skin-switcher.md`。
//
// ── 三件事都从这里取,别各写一份 ─────────────────────────────────────────────
// ① 换肤面板(`components/aurora/SkinPanel.tsx`)渲染色块与分段;
// ② 首帧脚本(`skinInitScript`,被 `app/layout.tsx` 的内联脚本拼进去)恢复会话里的选择;
// ③ `globals.css` 里每一套配色的 `--sk-c1..3 / --sk-on` 输入值 —— CSS 没法 import TS,
//    所以那边是手写同步的,`test/skinSwitcher.test.ts` 逐套钉住两边相等。
//
// ── 为什么明暗不在这里 ──────────────────────────────────────────────────────
// 明暗是玩家自己的偏好(`localStorage` 的 `DAY_NIGHT_KEY`,跨标签页记住),读写只走 `useDayNight`;
// 这里管的三维是**演示皮肤**,只活在当前标签页(`sessionStorage`),关掉即回默认。
// 两种持续口径是刻意不同的(PRD §3.6),别「顺手统一」。

/**
 * 明暗偏好的存储键(`localStorage`)。
 * 勘误(2026-09-23 PO 定「清一次旧记忆,之后仍记住」):原键是 `au-mode`。全站改为默认夜间后,
 * 以前点过日间的人打开仍是日间 —— 换一个新键,首帧脚本把旧键删掉,所有人下次打开先回到夜间;
 * 之后再手动切换照样记住。**别把键改回去**,改回去等于把旧记忆又捡回来。
 */
export const DAY_NIGHT_KEY = 'au-mode-v2';
/** 已退役的旧键:首帧脚本负责删掉(只删不读)。 */
export const LEGACY_DAY_NIGHT_KEYS = ['au-mode'] as const;

/** 一套配色的四个输入:强调主色 / 强调辅色 / 点缀色 / 强调色上的文字色。其余令牌由 CSS 里一条共用规则派生。 */
export interface SkinInputs { c1: string; c2: string; c3: string; on: string }

/** 面板上可选的一套配色。FGG 与 NFGG 昼夜同值(设计稿就只有一组)。 */
export interface SkinDef {
  id: string;
  label: string;
  inputs: SkinInputs;
}

/** 把一个 #RRGGBB 与另一个按比例混合,结果仍是 #RRGGBB。用于从 NFGG 的单一主色推出辅色与点缀色。 */
export function mixHex(a: string, b: string, weightA: number): string {
  const pa = hexRgb(a);
  const pb = hexRgb(b);
  const ch = (x: number, y: number) => Math.round(x * weightA + y * (1 - weightA));
  const out = [ch(pa[0], pb[0]), ch(pa[1], pb[1]), ch(pa[2], pb[2])];
  return '#' + out.map((v) => v.toString(16).padStart(2, '0').toUpperCase()).join('');
}

// 只喂本文件里的常量,不接任何外部输入,所以不做运行时校验:
// 喂了坏值的结果是 `#NANNAN…`,`test/skinSwitcher.test.ts` ① 逐套断言每个输入都是合法的 #RRGGBB,会当场红。
function hexRgb(h: string): [number, number, number] {
  const s = h.replace(/^#/, '');
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}

/** NFGG 单色 → 四个输入。比例是 PRD §3.4 的起始值;改比例只改这里,CSS 跟着同步(守卫会红)。 */
function nfgg(c1: string, on = '#FFFFFF'): SkinInputs {
  return { c1, c2: mixHex(c1, '#FFFFFF', 0.6), c3: mixHex(c1, '#000000', 0.75), on };
}

/**
 * **缺省配色 = Aurora 原色**(没点过面板 / 点了「恢复默认」)。它**不是面板上的一个色块**:
 * PO 2026-09-19 定稿后调整 —— 它与 FGG「星云」相近,面板只列可选的 10 套、不分组。
 * 这组值就是 `globals.css` 里 `:root` / `html[data-mode="light"]` 的 `--sk-*` 缺省输入,守卫钉着相等。
 */
export const AURORA_DEFAULT: { dark: SkinInputs; light: SkinInputs } = {
  dark: { c1: '#22D3EE', c2: '#7C9CFF', c3: '#F0ABFC', on: '#061020' },
  light: { c1: '#2F5BFF', c2: '#7AA5FF', c3: '#9A7BFF', on: '#FFFFFF' },
};

/** 面板上可选的 10 套,按这个顺序排成一排(不分组)。前 3 套来自 FGG,后 7 套来自 NFGG。 */
export const SKINS: readonly SkinDef[] = [
  // FGG 三套(星云 / 炽焰 / 翡翠):色值最初取自设计包首页的三档配色。
  { id: 'nebula', label: '星云', inputs: { c1: '#5B7CFF', c2: '#22D3EE', c3: '#C084FC', on: '#FFFFFF' } },
  { id: 'ember', label: '炽焰', inputs: { c1: '#FF7A45', c2: '#FF3D71', c3: '#FFC24B', on: '#FFFFFF' } },
  { id: 'jade', label: '翡翠', inputs: { c1: '#10B981', c2: '#34E0C4', c3: '#D9C15A', on: '#061020' } },
  // NFGG 七色:`docs/design/NFGG-设计规范.md` §2。
  { id: 'n1', label: '曜蓝', inputs: nfgg('#2F6BFF') },
  { id: 'n2', label: '青碧', inputs: nfgg('#0891B2') },
  { id: 'n3', label: '品紫', inputs: nfgg('#6D4AFF') },
  { id: 'n4', label: '玫红', inputs: nfgg('#E5397A') },
  { id: 'n5', label: '琥珀', inputs: nfgg('#F59E0B', '#3A2A00') },
  { id: 'n6', label: '翠绿', inputs: nfgg('#059669') },
  { id: 'n7', label: '朱赤', inputs: nfgg('#E5484D') },
];

/** 气质。`glass` = 今天的样子,也是缺省(不写属性)。 */
export const MOODS = [
  { id: 'glass', label: '玻璃' },
  { id: 'clean', label: '简约' },
  { id: 'soft', label: '柔和' },
  { id: 'sharp', label: '硬朗' },
] as const;
export const DEFAULT_MOOD = 'glass';

/**
 * 字体。`sans` = 今天的 DM Sans,也是缺省(不写属性、不加载任何东西)。
 * 其余三套**选中那一刻才**插入 Google Fonts 样式表(PRD §3.8);加载不到时回退系统字体。
 * `family` 是面板上用来写自己名字的那一串,与 `globals.css` 里 `--font-body` 的覆盖值同源。
 */
export const FONTS = [
  { id: 'sans', label: '默认', family: '', href: '' },
  { id: 'noto', label: '思源黑', family: "'Noto Sans SC','DM Sans',sans-serif", href: 'https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@400;500;700&display=swap' },
  { id: 'serif', label: '思源宋', family: "'Noto Serif SC',Georgia,serif", href: 'https://fonts.googleapis.com/css2?family=Noto+Serif+SC:wght@400;600;700&display=swap' },
  { id: 'round', label: '站酷快乐', family: "'ZCOOL KuaiLe','Noto Sans SC',sans-serif", href: 'https://fonts.googleapis.com/css2?family=ZCOOL+KuaiLe&display=swap' },
] as const;
export const DEFAULT_FONT = 'sans';

export type MoodId = (typeof MOODS)[number]['id'];
export type FontId = (typeof FONTS)[number]['id'];

/** 当前标签页的换肤选择。三项都可缺省:缺省 = 没点过面板(配色即 Aurora 原色)。 */
export interface SkinState { skin?: string; mood?: MoodId; font?: FontId }

/** 会话存储键。改名要同时改首帧脚本 —— 两边都从这个常量取,所以只改这一处。 */
export const SKIN_STORAGE_KEY = 'au-skin';

const SKIN_IDS = SKINS.map((s) => s.id);
const MOOD_IDS = MOODS.map((m) => m.id) as readonly string[];
const FONT_IDS = FONTS.map((f) => f.id) as readonly string[];

/**
 * 解析会话里存的值。认不出的项**丢弃**,不抛:旧版本存下的值、手改的值,
 * 都不该写出一个没有任何选择器匹配的属性(那会让页面停在「半换」状态)。
 * 缺省值(`glass` / `sans`)也丢掉 —— 它们的含义就是「不写属性」。
 */
export function parseSkinState(raw: unknown): SkinState {
  let v: unknown = raw;
  if (typeof raw === 'string') {
    try { v = JSON.parse(raw); } catch { return {}; }
  }
  if (!v || typeof v !== 'object') return {};
  const o = v as Record<string, unknown>;
  const out: SkinState = {};
  if (typeof o.skin === 'string' && SKIN_IDS.includes(o.skin)) out.skin = o.skin;
  if (typeof o.mood === 'string' && MOOD_IDS.includes(o.mood) && o.mood !== DEFAULT_MOOD) out.mood = o.mood as MoodId;
  if (typeof o.font === 'string' && FONT_IDS.includes(o.font) && o.font !== DEFAULT_FONT) out.font = o.font as FontId;
  return out;
}

export function fontHref(font: string | undefined): string {
  return FONTS.find((f) => f.id === font)?.href ?? '';
}

/**
 * 首帧脚本片段:把会话里的选择写回 `<html>`,并按需插入字体样式表。
 * 取值表与校验**由上面的常量生成**,不手抄 —— 手抄的那份迟早会和面板对不上。
 * 必须能在任何 JS 引擎里同步跑完、出错也不打断页面(外层 try/catch)。
 */
export function skinInitScript(): string {
  const hrefs: Record<string, string> = {};
  for (const f of FONTS) if (f.href) hrefs[f.id] = f.href;
  return `try{var s=JSON.parse(sessionStorage.getItem(${JSON.stringify(SKIN_STORAGE_KEY)})||'{}')||{},e=document.documentElement,`
    + `K=${JSON.stringify(SKIN_IDS)},M=${JSON.stringify(MOOD_IDS.filter((m) => m !== DEFAULT_MOOD))},`
    + `F=${JSON.stringify(hrefs)};`
    + `if(K.indexOf(s.skin)>=0)e.setAttribute('data-skin',s.skin);`
    + `if(M.indexOf(s.mood)>=0)e.setAttribute('data-mood',s.mood);`
    + `if(F[s.font]){e.setAttribute('data-font',s.font);var l=document.createElement('link');l.rel='stylesheet';l.id='au-font-'+s.font;l.href=F[s.font];document.head.appendChild(l);}`
    + `}catch(x){}`;
}
