// 风控判定调用点的**扫描器 + 登记表**(2026-09-18,战役「风控与审计整改」T07 · 盘点 #15)。
//
// 纯函数、不读文件:喂 `{ 路径: 源码 }` 进去跑,测试既喂真仓库,也喂构造的 fixture(证明它会红)。
//
// ── 判据 ──────────────────────────────────────────────────────────────────
// 全仓 `src/` 里每一处 `evaluate…Risk(` / `evaluateBigWin(` 调用(定义处除外)都必须:
// ① 在登记表里(文件 + 所在函数 + 被调函数,次数相等)—— 新加一处没登记即红;
// ② 它的出错分支(包住它的 `try` 的 `catch`,或紧跟的 `.catch(...)`)调了登记的处理 ——
//    风控四类调 `noteRiskEvalFailure('<环节>'`;提现那一处调 T06 的 `errorOutcome(`。
//    空 `catch` / 裸调用 / 处理换了环节,都点名「文件:行」。
//
// **位置是按括号配对算出来的,不是找字符串**:在 `try` 外面插一句同样的调用,
// 它不在任何 try 块的范围里,会被当成「裸调用」点名(纪律:锚点切片 → 负向断言恒真)。

export type SiteHandler =
  | { kind: 'note'; stage: 'bet' | 'big_win' | 'deposit' | 'chargeback' }
  /** 提现那一处出错走 T06 的合成结果(转人工),不计入本信号 —— 它自己的失败已经 fail-closed。 */
  | { kind: 'errorOutcome' };

export interface RegisteredSite {
  file: string;
  /** 所在的具名函数(扫描器按「前面最近的一个 function 声明」认)。 */
  fn: string;
  callee: string;
  /** 这个函数里同一个被调函数出现几次(同一函数里调两次就写 2)。 */
  count: number;
  handler: SiteHandler;
}

/** 登记表。**加一处调用点 = 在这里加一行**,并写清它的出错分支调什么。 */
export const RISK_EVAL_SITES: readonly RegisteredSite[] = [
  // 自研下注接口:下注 + 大额中奖
  { file: 'src/app/api/games/[game]/play/route.ts', fn: 'POST', callee: 'evaluateBetRisk', count: 1, handler: { kind: 'note', stage: 'bet' } },
  { file: 'src/app/api/games/[game]/play/route.ts', fn: 'POST', callee: 'evaluateBigWin', count: 1, handler: { kind: 'note', stage: 'big_win' } },
  // 营销小游戏下注接口(大额下注按整次总额、单笔大奖按净赢,PRD 2026-09-19-minigames-wheel-chohan §3.9 ②)
  { file: 'src/app/api/minigames/[code]/play/route.ts', fn: 'POST', callee: 'evaluateBetRisk', count: 1, handler: { kind: 'note', stage: 'bet' } },
  { file: 'src/app/api/minigames/[code]/play/route.ts', fn: 'POST', callee: 'evaluateBigWin', count: 1, handler: { kind: 'note', stage: 'big_win' } },
  // 六合彩下注接口
  { file: 'src/app/api/lottery/bet/route.ts', fn: 'POST', callee: 'evaluateBetRisk', count: 1, handler: { kind: 'note', stage: 'bet' } },
  // cryptogame 钱包:下注 / 派彩
  { file: 'src/integrations/cryptogame/wallet.ts', fn: 'cgBet', callee: 'evaluateBetRisk', count: 1, handler: { kind: 'note', stage: 'bet' } },
  { file: 'src/integrations/cryptogame/wallet.ts', fn: 'cgWin', callee: 'evaluateBigWin', count: 1, handler: { kind: 'note', stage: 'big_win' } },
  // EliteHubz 钱包:两个下注入口 + 五处派彩(后三处是 T02 加的)
  { file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehDeduct', callee: 'evaluateBetRisk', count: 1, handler: { kind: 'note', stage: 'bet' } },
  { file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehBetNSettle', callee: 'evaluateBetRisk', count: 1, handler: { kind: 'note', stage: 'bet' } },
  { file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehBetNSettle', callee: 'evaluateBigWin', count: 1, handler: { kind: 'note', stage: 'big_win' } },
  { file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehWin', callee: 'evaluateBigWin', count: 1, handler: { kind: 'note', stage: 'big_win' } },
  { file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehComplete', callee: 'evaluateBigWin', count: 1, handler: { kind: 'note', stage: 'big_win' } },
  { file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehRefund', callee: 'evaluateBigWin', count: 1, handler: { kind: 'note', stage: 'big_win' } },
  { file: 'src/integrations/elitehubz/wallet.ts', fn: 'ehResettle', callee: 'evaluateBigWin', count: 1, handler: { kind: 'note', stage: 'big_win' } },
  // 充值入账三条路径 + 退单冲正
  { file: 'src/lib/deposits.ts', fn: 'confirmCryptoDeposit', callee: 'evaluateDepositRisk', count: 1, handler: { kind: 'note', stage: 'deposit' } },
  { file: 'src/lib/deposits.ts', fn: 'creditCryptoTransfer', callee: 'evaluateDepositRisk', count: 1, handler: { kind: 'note', stage: 'deposit' } },
  { file: 'src/lib/deposits.ts', fn: 'creditFiatDeposit', callee: 'evaluateDepositRisk', count: 1, handler: { kind: 'note', stage: 'deposit' } },
  { file: 'src/lib/deposits.ts', fn: 'reverseDeposit', callee: 'evaluateChargebackRisk', count: 1, handler: { kind: 'note', stage: 'chargeback' } },
  // 提现接口:出错走 T06 的合成结果(转人工);写入失败条数由同一接口另记「提现写入失败」(另有断言)
  { file: 'src/app/api/wallet/withdraw/route.ts', fn: 'POST', callee: 'evaluateWithdrawalRisk', count: 1, handler: { kind: 'errorOutcome' } },
];

/** 被扫的调用形状:`evaluate…Risk(` 与 `evaluateBigWin(`。 */
const CALL_RE = /\b(evaluate[A-Za-z]*Risk|evaluateBigWin)\(/g;

/** 注释换成等长空白(保留换行,行号不漂)。只认整行 `//` 与「空白 + // + 空白」的行尾注释 —— URL 里的 `://` 不误伤。 */
export function blankComments(src: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, ' ');
  return src
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|\s)\/\/(\s[^\n]*)?$/gm, (m) => blank(m));
}

export interface FoundSite {
  file: string;
  line: number;
  fn: string;
  callee: string;
  /** 出错分支的原文(找不到 = null,即裸调用)。 */
  handler: string | null;
}

function matchClose(src: string, openIdx: number, open: string, close: string): number {
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    if (src[i] === open) depth++;
    else if (src[i] === close) { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/** 包住 idx 的最内层 `try { … }`,返回紧跟它的 `catch` 块正文;没有被 try 包住 → null。 */
function enclosingCatch(code: string, idx: number): string | null {
  let best: { open: number; close: number } | null = null;
  const re = /\btry\s*\{/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code)) && m.index < idx) {
    const open = m.index + m[0].length - 1;
    const close = matchClose(code, open, '{', '}');
    if (close > idx && (!best || open > best.open)) best = { open, close };
  }
  if (!best) return null;
  const after = code.slice(best.close + 1);
  const cm = /^\s*catch\s*(\([^)]*\))?\s*\{/.exec(after);
  if (!cm) return null;
  const cOpen = best.close + 1 + cm[0].length - 1;
  const cClose = matchClose(code, cOpen, '{', '}');
  return cClose < 0 ? null : code.slice(cOpen + 1, cClose);
}

/** 调用紧跟的 `.catch(…)` 的参数原文;没有 → null。 */
function chainedCatch(code: string, callOpenParen: number): string | null {
  const close = matchClose(code, callOpenParen, '(', ')');
  if (close < 0) return null;
  const m = /^\s*\.catch\(/.exec(code.slice(close + 1));
  if (!m) return null;
  const open = close + 1 + m[0].length - 1;
  const end = matchClose(code, open, '(', ')');
  return end < 0 ? null : code.slice(open + 1, end);
}

/** 扫一批文件。`export async function evaluate…` 定义处不算调用点。 */
export function scanRiskEvalSites(files: Record<string, string>): FoundSite[] {
  const out: FoundSite[] = [];
  for (const [file, src] of Object.entries(files)) {
    const code = blankComments(src);
    CALL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CALL_RE.exec(code))) {
      const before = code.slice(Math.max(0, m.index - 40), m.index);
      if (/function\s+$/.test(before)) continue; // 定义处
      const fns = [...code.slice(0, m.index).matchAll(/\bfunction\s+(\w+)\s*[(<]/g)];
      const fn = fns.length ? fns[fns.length - 1][1] : '(顶层)';
      const openParen = m.index + m[0].length - 1;
      const handler = chainedCatch(code, openParen) ?? enclosingCatch(code, m.index);
      out.push({ file, line: code.slice(0, m.index).split('\n').length, fn, callee: m[1], handler });
    }
  }
  return out;
}

/** 核对扫描结果与登记表,返回问题清单(空 = 通过)。每条都点名「文件:行」或登记项。 */
export function checkRiskEvalSites(found: FoundSite[], registry: readonly RegisteredSite[] = RISK_EVAL_SITES): string[] {
  const problems: string[] = [];
  const keyOf = (s: { file: string; fn: string; callee: string }) => `${s.file} · ${s.fn} · ${s.callee}`;
  const reg = new Map(registry.map((r) => [keyOf(r), r]));
  const seen = new Map<string, number>();
  for (const s of found) {
    const k = keyOf(s);
    seen.set(k, (seen.get(k) ?? 0) + 1);
    const r = reg.get(k);
    if (!r) {
      problems.push(`${s.file}:${s.line} ${s.fn} 里新调了 ${s.callee},没在 test/riskEvalSites.ts 的 RISK_EVAL_SITES 登记 —— 它出错时会不会被数到没人核过`);
      continue;
    }
    if (s.handler === null) {
      problems.push(`${s.file}:${s.line} ${s.fn} 的 ${s.callee} 没有被 try/catch 或 .catch 包住 —— 判定出错会冒泡打断业务,或者被更外层静默吞掉`);
      continue;
    }
    const need = r.handler.kind === 'note' ? `noteRiskEvalFailure('${r.handler.stage}',` : 'errorOutcome(';
    if (!s.handler.replace(/\s+/g, ' ').includes(need)) {
      problems.push(`${s.file}:${s.line} ${s.fn} 的 ${s.callee} 出错分支没调 ${need.replace(/,$/, ')')} —— 空 catch 又回来了(判定出错静默放过,服务状况页照样绿)`);
    }
  }
  for (const [k, r] of reg) {
    const n = seen.get(k) ?? 0;
    if (n !== r.count) problems.push(`登记项「${k}」登记 ${r.count} 处,实际扫到 ${n} 处 —— 调用点被删 / 挪走 / 改名了,登记表要跟着改`);
  }
  return problems;
}
