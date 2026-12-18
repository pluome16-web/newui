// 香港六合彩 · 纯判定引擎(PRD 2026-07-13-hk-lottery §3.2)
//
// 本文件是资金正确性的核心,保持**纯函数**(无 IO、无 prisma、无 server-only):
// 输入 = 开奖结果 + 映射快照 + 注单;输出 = 中/输/和 + 结算赔率毫值。
// 所有规则口径经用户逐玩法确认冻结,单测(test/lottery.test.ts)守护全玩法矩阵。
//
// 生肖号码由公式从「当年生肖」推导;五行/色波无公式(色波固定、五行逐年),前者按彩种数据、
// 后者存期次快照。49 和局只在:特码两面(10 项)、特码色波、特码半波;特肖/头尾/五行/正码/
// 连肖/连尾无和局。

// ── 生肖 ──────────────────────────────────────────────────────────────────
// 正向生肖环(index 0..11)。号码→生肖由公式推导:马年 01=马、05=虎、07=鼠。
// zodiacOf(n) = 环[(当年肖序 − (n−1)) mod 12]。
export const ZODIAC_RING = [
  'RAT', 'OX', 'TIGER', 'RABBIT', 'DRAGON', 'SNAKE',
  'HORSE', 'GOAT', 'MONKEY', 'ROOSTER', 'DOG', 'PIG',
] as const;
export type Zodiac = (typeof ZODIAC_RING)[number];

export const ZODIAC_LABEL: Record<Zodiac, string> = {
  RAT: '鼠', OX: '牛', TIGER: '虎', RABBIT: '兔', DRAGON: '龙', SNAKE: '蛇',
  HORSE: '马', GOAT: '羊', MONKEY: '猴', ROOSTER: '鸡', DOG: '狗', PIG: '猪',
};

// 家肖:羊马牛猪狗鸡;野肖:猴蛇龙兔虎鼠(其余)。
export const HOME_ZODIACS = new Set<Zodiac>(['GOAT', 'HORSE', 'OX', 'PIG', 'DOG', 'ROOSTER']);

export function zodiacOf(n: number, zodiacYear: string): Zodiac {
  const yearIdx = ZODIAC_RING.indexOf(zodiacYear as Zodiac);
  const base = yearIdx < 0 ? ZODIAC_RING.indexOf('HORSE') : yearIdx;
  const idx = (((base - (n - 1)) % 12) + 12) % 12;
  return ZODIAC_RING[idx];
}

// 某生肖对应的全部号码(1..49),用于后台展示与默认赔率经济性核算。
export function numbersOfZodiac(z: Zodiac, zodiacYear: string): number[] {
  const out: number[] = [];
  for (let n = 1; n <= 49; n++) if (zodiacOf(n, zodiacYear) === z) out.push(n);
  return out;
}

// ── 色波(固定,不随年变)────────────────────────────────────────────────
export const RED_NUMBERS = [1, 2, 7, 8, 12, 13, 18, 19, 23, 24, 29, 30, 34, 35, 40, 45, 46];
export const BLUE_NUMBERS = [3, 4, 9, 10, 14, 15, 20, 25, 26, 31, 36, 37, 41, 42, 47, 48];
export const GREEN_NUMBERS = [5, 6, 11, 16, 17, 21, 22, 27, 28, 32, 33, 38, 39, 43, 44, 49];
export type Color = 'RED' | 'BLUE' | 'GREEN';
const COLOR_OF = new Map<number, Color>();
for (const n of RED_NUMBERS) COLOR_OF.set(n, 'RED');
for (const n of BLUE_NUMBERS) COLOR_OF.set(n, 'BLUE');
for (const n of GREEN_NUMBERS) COLOR_OF.set(n, 'GREEN');
export function colorOf(n: number): Color {
  return COLOR_OF.get(n)!;
}
export const COLOR_LABEL: Record<Color, string> = { RED: '红波', BLUE: '蓝波', GREEN: '绿波' };

// ── 五行(无公式,逐年配;此为马年默认,建期快照)──────────────────────────
export const WUXING_KEYS = ['GOLD', 'WOOD', 'WATER', 'FIRE', 'EARTH'] as const;
export type Wuxing = (typeof WUXING_KEYS)[number];
export const WUXING_LABEL: Record<Wuxing, string> = { GOLD: '金', WOOD: '木', WATER: '水', FIRE: '火', EARTH: '土' };
export const DEFAULT_WUXING_HORSE: Record<Wuxing, number[]> = {
  GOLD: [4, 5, 12, 13, 26, 27, 34, 35, 42, 43],
  WOOD: [8, 9, 16, 17, 24, 25, 38, 39, 46, 47],
  WATER: [1, 14, 15, 22, 23, 30, 31, 44, 45],
  FIRE: [2, 3, 10, 11, 18, 19, 32, 33, 40, 41, 48, 49],
  EARTH: [6, 7, 20, 21, 28, 29, 36, 37],
};

/**
 * 号码 → 五行,按**给定那一年**的五行号码表查(五行无公式,调用方必须传那一期自己的表)。
 * 查不到(表为空 / 那一年没填 / 号码不在任何一组)返回 null —— **不回退默认表**:
 * 马年的默认表拿去标别的年份,标出来的五行是错的,而看起来一切正常。
 */
export function wuxingOfNumber(n: number, wuxing: Record<string, number[]> | null | undefined): Wuxing | null {
  if (!wuxing) return null;
  for (const k of WUXING_KEYS) if (wuxing[k]?.includes(n)) return k;
  return null;
}

// ── 形态 ─────────────────────────────────────────────────────────────────
export const isBig = (n: number) => n >= 25 && n <= 48; // 49 属和局,不算大
export const isSmall = (n: number) => n >= 1 && n <= 24;
export const isOdd = (n: number) => n % 2 === 1;
export const isEven = (n: number) => n % 2 === 0;

// ── 玩法目录 ─────────────────────────────────────────────────────────────
// 每玩法一个 gameCode 前缀 hk6:<play>(gamePlane/返水/事件计量键)。kind 决定投注 UI 与展开逻辑。
export type PlayKind = 'number' | 'fixed' | 'position' | 'combo';
// 玩法族:输赢只看特码(special)/ 只看 6 个正码(normal)/ 看多个号同时开出(combo)。
// 盘中敞口看板按它分组,**族归属只此一处**(PRD 2026-09-17-lottery-exposure-by-family §3.2);必填,新玩法不标编译不过。
export type PlayFamily = 'special' | 'normal' | 'combo';
export const PLAY_FAMILY_LABEL: Record<PlayFamily, string> = { special: '特码族', normal: '正码族', combo: '组合族' };
export interface PlayDef {
  code: string;
  label: string;
  kind: PlayKind;
  family: PlayFamily;
  // fixed 玩法的选项键(逐项赔率与 UI 枚举共享一个来源)
  options?: string[];
}

export const LIANGMIAN_OPTIONS = [
  'BIG', 'SMALL', 'ODD', 'EVEN',
  'BIG_ODD', 'BIG_EVEN', 'SMALL_ODD', 'SMALL_EVEN',
  'HOME', 'WILD',
] as const;
export const LIANGMIAN_LABEL: Record<string, string> = {
  BIG: '大', SMALL: '小', ODD: '单', EVEN: '双',
  BIG_ODD: '大单', BIG_EVEN: '大双', SMALL_ODD: '小单', SMALL_EVEN: '小双',
  HOME: '家肖', WILD: '野肖',
};
export const TOUWEI_OPTIONS = [
  'H0', 'H1', 'H2', 'H3', 'H4',
  'T0', 'T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'T8', 'T9',
] as const;
export const BANBO_OPTIONS = [
  'RED_BIG', 'RED_SMALL', 'RED_ODD', 'RED_EVEN',
  'BLUE_BIG', 'BLUE_SMALL', 'BLUE_ODD', 'BLUE_EVEN',
  'GREEN_BIG', 'GREEN_SMALL', 'GREEN_ODD', 'GREEN_EVEN',
] as const;

// 号码选项 "01".."49"
export const NUMBER_OPTIONS = Array.from({ length: 49 }, (_, i) => String(i + 1).padStart(2, '0'));

export const PLAYS: PlayDef[] = [
  { code: 'tema', label: '特码', kind: 'number', family: 'special' },
  { code: 'liangmian', label: '特码两面', kind: 'fixed', family: 'special', options: [...LIANGMIAN_OPTIONS] },
  { code: 'texiao', label: '特肖', kind: 'fixed', family: 'special', options: [...ZODIAC_RING] },
  { code: 'touwei', label: '特码头尾', kind: 'fixed', family: 'special', options: [...TOUWEI_OPTIONS] },
  { code: 'wuxing', label: '特码五行', kind: 'fixed', family: 'special', options: [...WUXING_KEYS] },
  { code: 'sebo', label: '特码色波', kind: 'fixed', family: 'special', options: ['RED', 'BLUE', 'GREEN'] },
  { code: 'banbo', label: '特码半波', kind: 'fixed', family: 'special', options: [...BANBO_OPTIONS] },
  { code: 'zhengma', label: '正码', kind: 'number', family: 'normal' },
  { code: 'zhengmate', label: '正码特', kind: 'position', family: 'normal' },
  // 特串(连码 TE2)也看特码,但它要「一个正码 + 特码」同时开出,归组合族。
  { code: 'lianma', label: '连码', kind: 'combo', family: 'combo' },
  { code: 'lianxiao', label: '连肖', kind: 'combo', family: 'combo' },
  { code: 'lianwei', label: '连尾', kind: 'combo', family: 'combo' },
];
export const PLAY_CODES = PLAYS.map((p) => p.code);
export const PLAY_BY_CODE = new Map(PLAYS.map((p) => [p.code, p]));

/** 赔率毫值 → 给人看的倍数(含本金,去掉末尾 0):`1980` → `1.98`。玩家投注页、后台注单页、赔率编辑器同一份。 */
export const formatOddsMilli = (milli: number): string => (milli / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '');

// 结算类流水口径:第三源(返水日结/返现/礼金/报表/仪表盘)只计已结算且产生营业额的注单。
// 和局(DRAWN,退本金,营业额净 0)与撤单/作废不计。风控行为口径另计(按 createdAt 全量,见服务层)。
export const SETTLED_TURNOVER_STATUSES = ['WON', 'LOST'] as const;

// ── 判定 ─────────────────────────────────────────────────────────────────
export interface DrawResult {
  normals: number[]; // 6 个正码,按开出顺序
  special: number; // 特码
}
export interface Mappings {
  zodiacYear: string;
  wuxing: Record<string, number[]>;
}
export type BetOutcome = 'WON' | 'LOST' | 'DRAWN';

export interface JudgeInput {
  play: string;
  option: string;
  detail?: Record<string, unknown>; // 三中二双档赔率等
  oddsMilli: number; // 注单快照赔率(默认取用)
}

// 结算一注:返回中/输/和 + 实际结算赔率毫值(仅 WON 用到;三中二按命中档取)。
export function judgeBet(bet: JudgeInput, draw: DrawResult, m: Mappings): { outcome: BetOutcome; oddsMilli: number } {
  const { play, option } = bet;
  const sp = draw.special;
  const normals = draw.normals;
  const allSeven = [...normals, sp];
  const won = (v: boolean): { outcome: BetOutcome; oddsMilli: number } => ({ outcome: v ? 'WON' : 'LOST', oddsMilli: bet.oddsMilli });
  const drawn = (): { outcome: BetOutcome; oddsMilli: number } => ({ outcome: 'DRAWN', oddsMilli: bet.oddsMilli });

  switch (play) {
    case 'tema':
      return won(sp === parseInt(option, 10));

    case 'liangmian': {
      if (sp === 49) return drawn(); // 49:十项全部和局
      switch (option) {
        case 'BIG': return won(isBig(sp));
        case 'SMALL': return won(isSmall(sp));
        case 'ODD': return won(isOdd(sp));
        case 'EVEN': return won(isEven(sp));
        case 'BIG_ODD': return won(isBig(sp) && isOdd(sp));
        case 'BIG_EVEN': return won(isBig(sp) && isEven(sp));
        case 'SMALL_ODD': return won(isSmall(sp) && isOdd(sp));
        case 'SMALL_EVEN': return won(isSmall(sp) && isEven(sp));
        case 'HOME': return won(HOME_ZODIACS.has(zodiacOf(sp, m.zodiacYear)));
        case 'WILD': return won(!HOME_ZODIACS.has(zodiacOf(sp, m.zodiacYear)));
        default: return won(false);
      }
    }

    case 'texiao': // 无和局:49=当年肖(马),投马中奖
      return won(zodiacOf(sp, m.zodiacYear) === option);

    case 'touwei': { // 无和局
      if (option.startsWith('H')) return won(Math.floor(sp / 10) === parseInt(option.slice(1), 10));
      if (option.startsWith('T')) return won(sp % 10 === parseInt(option.slice(1), 10));
      return won(false);
    }

    case 'wuxing': // 无和局:49∈火
      return won((m.wuxing[option] ?? []).includes(sp));

    case 'sebo': { // 49 和局(用户拍板)
      if (sp === 49) return drawn();
      return won(colorOf(sp) === option);
    }

    case 'banbo': { // 49 和局
      if (sp === 49) return drawn();
      const [color, form] = option.split('_') as [Color, string];
      if (colorOf(sp) !== color) return won(false);
      const formOk = form === 'BIG' ? isBig(sp) : form === 'SMALL' ? isSmall(sp) : form === 'ODD' ? isOdd(sp) : isEven(sp);
      return won(formOk);
    }

    case 'zhengma': // 特码不算正码
      return won(normals.includes(parseInt(option, 10)));

    case 'zhengmate': { // "P1:01" .. "P6:49",位置按开出顺序
      const [pos, num] = option.split(':');
      const i = parseInt(pos.slice(1), 10) - 1;
      return won(normals[i] === parseInt(num, 10));
    }

    case 'lianma': {
      // option: "2ALL:05+17" | "3OF2:06+07+08" | "3ALL:.." | "TE2:.."
      const [sub, csv] = option.split(':');
      const nums = csv.split('+').map((s) => parseInt(s, 10));
      const inNormals = (x: number) => normals.includes(x);
      const normalCount = nums.filter(inNormals).length;
      switch (sub) {
        case '2ALL': // 二全中:两号都是正码(一正一特不算)
          return won(nums.length === 2 && normalCount === 2);
        case '3ALL': // 三全中:三号都是正码
          return won(nums.length === 3 && normalCount === 3);
        case 'TE2': { // 特串:恰一个正码 + 另一个是特码
          if (nums.length !== 2) return won(false);
          const [a, b] = nums;
          const hit = (inNormals(a) && b === sp) || (inNormals(b) && a === sp);
          return won(hit);
        }
        case '3OF2': { // 三中二:命中 2 个正码→中二档;3 个→中三档
          const odds2 = Number(bet.detail?.odds2 ?? bet.oddsMilli);
          const odds3 = Number(bet.detail?.odds3 ?? bet.oddsMilli);
          if (normalCount === 3) return { outcome: 'WON', oddsMilli: odds3 };
          if (normalCount === 2) return { outcome: 'WON', oddsMilli: odds2 };
          return won(false);
        }
        default: return won(false);
      }
    }

    case 'lianxiao': {
      // option: "LX1:HORSE" | "LX2:RAT+OX" | ... 组合的 N 肖须全部出现在 7 个号码的生肖集合
      const zodiacs = optionZodiacs(option);
      const drawSet = new Set(allSeven.map((n) => zodiacOf(n, m.zodiacYear)));
      return won(zodiacs.every((z) => drawSet.has(z)));
    }

    case 'lianwei': {
      // option: "LW1:0" | "LW2:0+7" | ... N 尾须全部出现在 7 个号码的个位集合
      const tails = optionTails(option);
      const drawTails = new Set(allSeven.map((n) => n % 10));
      return won(tails.every((t) => drawTails.has(t)));
    }

    default:
      return won(false);
  }
}

// 注单人类可读描述(我的投注 / 后台注单列表共享)。
export function describeBet(play: string, option: string): string {
  const playLabel = PLAY_BY_CODE.get(play)?.label ?? play;
  const zl = (z: string) => ZODIAC_LABEL[z as Zodiac] ?? z;
  switch (play) {
    case 'tema':
    case 'zhengma':
      return `${playLabel} ${option}`;
    case 'liangmian':
      return `${playLabel} ${LIANGMIAN_LABEL[option] ?? option}`;
    case 'texiao':
      return `${playLabel} ${zl(option)}`;
    case 'touwei':
      return `${playLabel} ${option.startsWith('H') ? `${option.slice(1)}头` : `${option.slice(1)}尾`}`;
    case 'wuxing':
      return `${playLabel} ${WUXING_LABEL[option as Wuxing] ?? option}`;
    case 'sebo':
      return `${playLabel} ${COLOR_LABEL[option as Color] ?? option}`;
    case 'banbo': {
      const [c, f] = option.split('_');
      const fl: Record<string, string> = { BIG: '大', SMALL: '小', ODD: '单', EVEN: '双' };
      return `${playLabel} ${COLOR_LABEL[c as Color] ?? c}${fl[f] ?? f}`;
    }
    case 'zhengmate': {
      const [p, n] = option.split(':');
      return `正码特 正${'一二三四五六'[parseInt(p.slice(1), 10) - 1] ?? p.slice(1)} ${n}`;
    }
    case 'lianma': {
      const [sub, csv] = option.split(':');
      const subL: Record<string, string> = { '2ALL': '二全中', '3ALL': '三全中', '3OF2': '三中二', TE2: '特串' };
      return `${subL[sub] ?? sub} ${csv}`;
    }
    case 'lianxiao': {
      const zs = optionZodiacs(option).map(zl).join('');
      const n = option.match(/^LX(\d)/)?.[1] ?? '';
      return `${'一二三四五'[Number(n) - 1] ?? n}连肖 ${zs}`;
    }
    case 'lianwei': {
      const ts = optionTails(option).join('');
      const n = option.match(/^LW(\d)/)?.[1] ?? '';
      return `${'一二三四五'[Number(n) - 1] ?? n}连尾 ${ts}尾`;
    }
    default:
      return `${playLabel} ${option}`;
  }
}

function optionZodiacs(option: string): Zodiac[] {
  const csv = option.includes(':') ? option.split(':')[1] : option;
  return csv.split('+') as Zodiac[];
}
function optionTails(option: string): number[] {
  const csv = option.includes(':') ? option.split(':')[1] : option;
  return csv.split('+').map((s) => parseInt(s, 10));
}

// ── 组合展开(复式)───────────────────────────────────────────────────────
// 从选中的元素生成所有 k-组合(保持输入顺序,组合内元素升序拼接为 option)。
export function combinations<T>(arr: T[], k: number): T[][] {
  const out: T[][] = [];
  const rec = (start: number, combo: T[]) => {
    if (combo.length === k) { out.push([...combo]); return; }
    for (let i = start; i < arr.length; i++) { combo.push(arr[i]); rec(i + 1, combo); combo.pop(); }
  };
  rec(0, []);
  return out;
}

// 连码:按子玩法把选中的号码展开为 option 列表。二全中/特串取 2 组合;三中二/三全中取 3 组合。
export function expandLianma(sub: '2ALL' | '3ALL' | 'TE2' | '3OF2', numbers: number[]): string[] {
  const k = sub === '2ALL' || sub === 'TE2' ? 2 : 3;
  return combinations(numbers, k).map((c) => `${sub}:${c.slice().sort((a, b) => a - b).map((n) => String(n).padStart(2, '0')).join('+')}`);
}

// 连肖:一~五连肖,N=组合大小。选中生肖展开为 C(M,N) 组合。
export function expandLianxiao(n: number, zodiacs: Zodiac[]): string[] {
  const order = (z: Zodiac) => ZODIAC_RING.indexOf(z);
  return combinations(zodiacs, n).map((c) => `LX${n}:${c.slice().sort((a, b) => order(a) - order(b)).join('+')}`);
}

// 连尾:一~五连尾,N=组合大小。选中尾数展开为 C(M,N) 组合。
export function expandLianwei(n: number, tails: number[]): string[] {
  return combinations(tails, n).map((c) => `LW${n}:${c.slice().sort((a, b) => a - b).join('+')}`);
}

// 连尾赔率档(旧模型,仅存量期次快照回退用):组合含 0 尾 → 取「含 0」档,否则普通档。
export function lianweiOddsKey(n: number, tails: number[]): string {
  const withZero = tails.includes(0);
  return `LW${n}${withZero ? '_Z' : ''}`;
}

// ── 连肖/连尾 逐选项赔率(2026-07-14 模型)─────────────────────────────────
// 每档 × 每选项各有赔率:连肖 LX{n}:{ZODIAC}(5档×12肖),连尾 LW{n}:{digit}(5档×10尾)。
// 组合结算赔率 = 组合内成员的**最低赔率**(用户拍板;当年肖含49更易中配低赔自然生效)。
// 旧期次快照只有档位键(LX{n} / LW{n} / LW{n}_Z)→ 按成员逐个回退档位键。
export const TIER_CN = ['一', '二', '三', '四', '五'] as const;

export function lianOdds(odds: Record<string, number>, kind: 'LX' | 'LW', n: number, member: string): number {
  const v = odds[`${kind}${n}:${member}`];
  if (v && v > 0) return v;
  if (kind === 'LW') return odds[member === '0' ? `LW${n}_Z` : `LW${n}`] ?? odds[`LW${n}`] ?? 0; // 旧快照回退
  return odds[`LX${n}`] ?? 0;
}

// 组合结算赔率 = min(成员赔率)。members:连肖为生肖 key、连尾为数字字符串。
export function lianComboOdds(odds: Record<string, number>, kind: 'LX' | 'LW', n: number, members: string[]): number {
  let min = Number.MAX_SAFE_INTEGER;
  for (const m of members) {
    const v = lianOdds(odds, kind, n, m);
    if (v <= 0) return 0; // 任一成员未配赔率 → 整注不可下
    if (v < min) min = v;
  }
  return min === Number.MAX_SAFE_INTEGER ? 0 : min;
}

// 连码赔率项(后台配置展示;三中二一玩法两档,所以共 5 项)。
export const LIANMA_ODDS_ITEMS: { key: string; label: string }[] = [
  { key: '2ALL', label: '二全中' },
  { key: '3OF2_2', label: '三中二(中二)' },
  { key: '3OF2_3', label: '三中二(中三)' },
  { key: '3ALL', label: '三全中' },
  { key: 'TE2', label: '特串' },
];

// ── 路单(玩家端右栏图表) ───────────────────────────────────────────────
// 按特码统计三条路:大小 / 单双 / 家野肖。开 49 为和局,不计入大小与单双路。
export type RoadKind = 'size' | 'parity' | 'home';
export type RoadCell = { label: string; side: 'A' | 'B' };

// 家野肖按**每一期自己的**生肖年判:同一个特码跨了农历年就换了生肖(盘点 2026-09-11 六合彩 #5)。
export function roadCells(drawsAsc: { special: number; zodiacYear: string }[]): Record<RoadKind, RoadCell[]> {
  const size: RoadCell[] = []; const parity: RoadCell[] = []; const home: RoadCell[] = [];
  for (const { special: sp, zodiacYear } of drawsAsc) {
    if (sp !== 49) {
      size.push(isBig(sp) ? { label: '大', side: 'A' } : { label: '小', side: 'B' });
      parity.push(isOdd(sp) ? { label: '单', side: 'A' } : { label: '双', side: 'B' });
    }
    home.push(HOME_ZODIACS.has(zodiacOf(sp, zodiacYear))
      ? { label: '家', side: 'A' } : { label: '野', side: 'B' });
  }
  return { size, parity, home };
}

// 大路式排布:同结果向下堆叠,结果变化则换列;列满 rows 也换列(对标彩票站路单图)。
export function bigRoad<T extends { label: string }>(cells: T[], rows = 6): T[][] {
  const cols: T[][] = [];
  for (const c of cells) {
    const last = cols[cols.length - 1];
    if (!last || last[0].label !== c.label || last.length >= rows) cols.push([c]);
    else last.push(c);
  }
  return cols;
}
