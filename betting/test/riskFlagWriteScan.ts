// 「谁在写 `RiskFlag.type`」的取数器(2026-09-18 T09)。无 IO,喂源码字符串进去跑 ——
// 守卫用它扫 `src/`,单测用它喂夹具证明它认得出旧守卫瞎掉的那几种写法(纪律 ②ˣ)。
//
// ── 为什么按「写入口」取,不再按 `raiseFlag({ type: '字面值' })` 取 ───────────────
// 旧守卫只认那一种写法,于是瞎了两处:① 常量传进来的(`type: NEGATIVE_BALANCE_FLAG`)
// 认不出;② 绕过 `raiseFlag`、直接 `prisma.riskFlag.create` 的三个文件根本看不见。
// 这里不管 type 从哪来,先找「往 RiskFlag 表里写行」的每一处调用,再看它的 type 是怎么给的。

/** 剥注释:注释里会原样写着被扫的写法,不剥的话会误报或恒真(纪律 ②′)。 */
export function stripComments(raw: string): string {
  return raw
    // 块注释只清掉字符、**保留换行** —— 整段删掉的话后面每一处的行号都往前挪,报错会把人指到错的一行
    // (第一版就是整段删,证伪时报 `unanchoredCredit.ts:95` 而那一行实际在 135)。
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    .split('\n')
    .map((l) => (l.trim().startsWith('//') ? '' : l))
    .join('\n');
}

export interface RiskFlagWrite {
  /** 写法:Prisma 的哪个方法,或裸 SQL。 */
  kind: 'create' | 'createMany' | 'upsert' | 'rawInsert';
  /** 在(剥过注释的)源码里的下标。 */
  index: number;
  /** 1 基行号(剥注释只清空行内容、不删行,行号与原文件一致)。 */
  line: number;
  /** 这次写入里每个 `type:` 的取值表达式;取不到(简写 / 展开 / 整个 data 是变量)时为空数组。 */
  typeExprs: string[];
}

function lineOf(src: string, index: number): number {
  return src.slice(0, index).split('\n').length;
}

/** 从 `open`(一个 `(`)起按圆括号配对,返回括号内的文本。 */
function parenBody(src: string, open: number): string {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') { depth--; if (depth === 0) return src.slice(open + 1, i); }
  }
  return src.slice(open + 1);
}

export function findRiskFlagWrites(raw: string): RiskFlagWrite[] {
  const src = stripComments(raw);
  const out: RiskFlagWrite[] = [];
  for (const m of src.matchAll(/\briskFlag\s*\.\s*(createMany|create|upsert)\s*\(/g)) {
    const open = m.index! + m[0].length - 1;
    const body = parenBody(src, open);
    const typeExprs = [...body.matchAll(/\btype\s*:\s*([^,\n}]+)/g)].map((t) => t[1].trim());
    out.push({ kind: m[1] as RiskFlagWrite['kind'], index: m.index!, line: lineOf(src, m.index!), typeExprs });
  }
  for (const m of src.matchAll(/INSERT\s+INTO\s+"?RiskFlag"?/gi)) {
    out.push({ kind: 'rawInsert', index: m.index!, line: lineOf(src, m.index!), typeExprs: [] });
  }
  return out.sort((a, b) => a.index - b.index);
}

/**
 * 这一处写入的 type 是否**在那一行就被类型检查**:
 * - `riskFlagType(...)`:登记表的恒等函数,参数收窄成 `RiskFlagType`;
 * - `args.type`:只在调用方另行证明它落在 `raiseFlag` 本体里时才算(那个参数也收窄过)。
 * 裸字面值、常量、取不到 type、裸 SQL 一律不算 —— Prisma 那一侧 `type` 是 `string`,什么都不查。
 */
export function typeIsChecked(w: RiskFlagWrite, allowArgsType: boolean): boolean {
  if (w.kind === 'rawInsert' || w.typeExprs.length === 0) return false;
  return w.typeExprs.every((e) => /^riskFlagType\(/.test(e) || (allowArgsType && e === 'args.type'));
}
