import { stripComments, type ProviderLanding } from './providerLandings';

/**
 * **无缝钱包「会让玩家余额增加」的步骤登记表 —— 按资金方向列,不按动词名分族**
 * (2026-09-15,战役「三方游戏修复」T01 · 盘点 #2 / #3 / 新类 N-B)。
 *
 * ## 为什么需要它
 *
 * T11(09-06)给「作废过的局不许再入账」装守卫时,把 `ehRefund / ehResettle / ehReopenRound`
 * **按动词名**并成「退款族」一起豁免 —— 而重新结算那条「派新彩」的腿其实是往玩家账户里打钱的方向。
 * 名字归类与资金方向不一致时守卫恒绿,而且守卫本身在**阻止**正确的修法(盘点 N-B)。
 * 同一时间 cryptogame 的派彩压根不在任何一张表里,作废之后照付(盘点 #3)。
 *
 * 这张表把每个「钱会进玩家口袋」的钱包步骤**逐项表态**:挂不挂作废检查、挂不挂无锚入账阈值检查、
 * 报不报大额中奖(2026-09-18 起,见 `CreditStep.bigWinGate`),各给一句理由。
 * 守卫(`test/walletFundGates.test.ts`)按表断言函数体真的长那样,并按**方向**校验表态本身:
 * 局内派彩必须挂作废检查、必须报大额中奖 · 无局入账必须挂阈值检查、不许报大额中奖 ·
 * 退回本金不许挂作废检查、不许报大额中奖。
 *
 * ## 为什么在 test/ 而不是 src/(与 `providerLandings.ts` 同一条理由)
 *
 * 它记的全是**给守卫用的**元信息(函数名、宿主函数名),产品代码一行都不读。放进 `src/` 只会
 * 多一份没人消费的配置(本项目管这个叫「假配置面」)。它是纯数据、无 IO —— 「纯层」这一半照样满足。
 *
 * ## 接一家新供应商时
 *
 * `PROVIDER_LANDINGS` 里每一家的 `payoutFns` 都必须在这里登记(守卫逐家断言),而且每一家
 * **至少一步挂作废检查** —— 作废接口不按供应商收窄,没有挂的那一家作废之后照付。
 *
 * ## 一个函数内部有多个资金方向时,`fn` 可以登记多行(2026-09-15,T01b · N1 返修)
 *
 * `ehRefund` 一个端点收 `/refund` 五个子类型,其中「退款族」(取消整局 / 取消指定交易 /
 * 收回派彩)退的是玩家自己的本金,`Type 8 Adjust` 正数却是局内派彩类的入账 —— 两个方向
 * 相反,只登记一行、按整个函数判方向的话,方向校验看不见函数内部有分岔(N1 的根因:此前
 * 挤成一行、`voidGate.gate:false`,Adjust 正数因此漏挂作废检查)。
 * 拆成两行各自表态是对的,但检查器是**整函数体文本扫描**,分不出「这个调用属于哪个分支」——
 * `gate:true` 的那一行仍按常规检查(调用确实存在、排在幂等短路之后);
 * **`gate:false` 的那一行,若同一 `fn` 下有别的行表态 `gate:true`,就不再要求「函数体里
 * 完全没有这个调用」**(那本来就会假红:调用是为另一个分支加的,不是这一行的违规)。
 * 换句话说:**「至少一个方向挂了检查」由静态扫描钉住,「其余方向没有被误伤」交给行为测试
 * (E2E,见 `scripts/e2e-wallet-fund-gates.ts`)钉住** —— 全文本扫描做不到按 if 分支切片,
 * 硬要切会脆(锚点一变就恒真,②ᵃ 的老毛病),不如把这一半的职责挪给真正能观察行为的用例。
 * 没有 `gate:true` 同伴的 `fn`(绝大多数,一函数一方向)不受影响,负向检查照旧严格 ——
 * 这条口子只对「同一 `fn` 确实登记了多行」的情况生效。
 * 2026-09-18 加的第三个维度(大额中奖,`bigWinGate`)沿用同一条口子:`ehRefund` 的 Adjust 正数行报、
 * 退款族那一行不报,「退款族没有被误报」由 `scripts/e2e-wallet-fund-gates.ts` ㉒c 的行为用例钉。
 */

export type Stance =
  | {
    gate: true;
    why: string;
    /**
     * 检查不在本函数体里、而在它调用的某个本文件私有函数里时,写那个函数名
     * (如 `/wallet` 与 `/promowin` 共用 `ehUnanchoredCall`)。守卫会同时断言
     * 「本函数调了宿主」与「宿主里真的有检查」。
     */
    host?: string;
  }
  | { gate: false; why: string };

/**
 * 资金方向。**表态由方向约束,守卫按它校验表本身**:
 * · `roundPayout` —— 局内的彩金进账(有下注锚):**必须**挂作废检查;
 * · `unanchoredCredit` —— 没有局、没有前置下注的入账:**必须**挂无锚入账阈值检查,作废检查无从谈起(没有局);
 * · `principalBack` —— 把玩家自己押出去的本金(或此前收回的派彩)还回去:**不许**挂作废检查 ——
 *   作废之后对方再发退款是合理的(它也认为该退),重复退由「合计不超未退回部分」挡。
 */
export type MoneyDirection = 'roundPayout' | 'unanchoredCredit' | 'principalBack';

export interface CreditStep {
  provider: string;
  /** 钱包里的导出函数名。 */
  fn: string;
  /** 人话:这一步是什么。 */
  label: string;
  direction: MoneyDirection;
  voidGate: Stance;
  unanchoredGate: Stance;
  /**
   * 报不报大额中奖(`evaluateBigWin`,庄家敞口预警)。2026-09-18 起的第三个维度(战役「风控与审计整改」T02,
   * 风控盘点 #6):EliteHubz 的完结 / 重新结算 / Adjust 正数三条派彩路此前都没报,对方走这三条路中多少都没有告警。
   * 方向约束:局内派彩**必须**报;无锚入账与退回本金**不许**报 —— 促销派奖与退本金不是游戏结果,不是庄家敞口。
   * 报的位置口径(守卫逐条查):排在幂等短路之后(重放不重复告警)· 在资金事务**之外**(回滚了不许照报)·
   * 被一个**吞异常**的 try/catch 包住(告警出错不许打断一笔已经记账的结算)。
   */
  bigWinGate: Stance;
}

/** 各家「作废检查」在钱包里的调用形状 —— 两家共用同一个件(`@/lib/providerRoundVoid`)。 */
export const VOID_GATE_CALL = 'refuseIfRoundVoided';

/** 大额中奖(庄家敞口预警)在钱包里的调用形状 —— 两家共用 `@/lib/risk` 的同一个函数。 */
export const BIG_WIN_CALL = 'evaluateBigWin';

/**
 * 各家「无锚入账阈值检查」的函数名。`null` = 这一家没有无锚入账通道(也就不许登记 `unanchoredCredit` 方向的步骤)。
 * 键必须覆盖 `PROVIDER_LANDINGS` 的每一家(守卫断言)。
 */
export const UNANCHORED_GATE_FN: Record<string, string | null> = {
  cryptogame: null,
  elitehubz: 'ehUnanchoredGate',
};

export const CREDIT_STEPS: readonly CreditStep[] = [
  // ── EliteHubz ──────────────────────────────────────────────────────────────
  {
    provider: 'elitehubz', fn: 'ehWin', label: '派彩(Win Type 2)', direction: 'roundPayout',
    voidGate: { gate: true, why: '作废 = 本金已退还玩家,之后补发的彩金照付就是两头拿(T11 ①)' },
    unanchoredGate: { gate: false, why: '有前置下注的局内派彩,不是无锚入账;「派彩不校验原注」是 #25,等对方口径' },
    bigWinGate: { gate: true, why: '局内派彩是游戏结果,单笔超阈值就是庄家敞口;报在事务提交之后(另外几步照抄的就是这一处)' },
  },
  {
    provider: 'elitehubz', fn: 'ehBetNSettle', label: 'BetNSettle(Type 19,一次回调下注 + 派彩)', direction: 'roundPayout',
    voidGate: {
      gate: true,
      why: '派彩那一半往玩家账户打钱:局被人工作废或对方已取消之后再来一次合并回调,照付就是本金退了、彩金又进来(契约对照 K-02,D-260)',
    },
    unanchoredGate: {
      gate: false,
      why: '同一次回调里先落下注行、再落派彩行,派彩有原注锚,不是无锚入账;下注那一半另受单笔上限约束',
    },
    bigWinGate: { gate: true, why: '派彩那一半是游戏结果,单笔超阈值就是庄家敞口(下注那一半另报大额下注)' },
  },
  {
    provider: 'elitehubz', fn: 'ehComplete', label: '完结(可带 TotalPayout 一次性派彩)', direction: 'roundPayout',
    voidGate: { gate: true, why: 'TotalPayout 是派彩的另一半,作废后照付同样是双付(T11 ①)' },
    unanchoredGate: { gate: false, why: '局内派彩的另一种发法,与 ehWin 同理' },
    bigWinGate: {
      gate: true,
      why: '部分游戏只经 complete 一次性派彩,不报的话对方走这条路中多少都没有告警(风控盘点 #6);只在本次确实入账时报',
    },
  },
  {
    provider: 'elitehubz', fn: 'ehResettle', label: '重新结算(Win Type 3)', direction: 'roundPayout',
    voidGate: {
      gate: true,
      why: '「派新彩」那条腿是往玩家账户打钱:作废之后照付 = 本金退了、彩金又进来(盘点 #2,PO 2026-09-15 拍板推翻 T11 那条「退款族不许挂」)',
    },
    unanchoredGate: {
      gate: false,
      why: '不走阈值闸,改由判定层「局内必须有下注」挡住凭空入账(`planEhResettle` 的 NO_BET,PO 拍板的两道检查之一)',
    },
    bigWinGate: {
      gate: true,
      why: '派新彩那条腿是游戏结果,报新彩全额而不是收回旧彩后的净额 —— 庄家这一次付出去的是新彩(风控盘点 #6)',
    },
  },
  {
    provider: 'elitehubz', fn: 'ehWallet', label: '/wallet Type 16 Credit', direction: 'unanchoredCredit',
    voidGate: { gate: false, why: '纯钱包动作,不属于任何一局(GameRoundId 可空),作废锚按局算,无局可查' },
    unanchoredGate: { gate: true, host: 'ehUnanchoredCall', why: '没有前置下注就改余额,是最短的提款路(T07 阈值闸)' },
    bigWinGate: { gate: false, why: '纯钱包动作,不是某一局的游戏结果,不是庄家敞口;大额入账归无锚入账阈值检查与它的告警管' },
  },
  {
    provider: 'elitehubz', fn: 'ehPromoWin', label: '/promowin 正数', direction: 'unanchoredCredit',
    voidGate: { gate: false, why: '促销派奖不属于任何一局的下注,作废锚按局算,无局可查' },
    unanchoredGate: { gate: true, host: 'ehUnanchoredCall', why: '与 /wallet Credit 同一条通道、同一个日累计桶(T07)' },
    bigWinGate: { gate: false, why: '促销派奖是运营成本,不是游戏结果,不是庄家敞口;报了会让运营去查一局不存在的大奖' },
  },
  {
    provider: 'elitehubz', fn: 'ehRefund', label: '/refund 退款族(取消整局 Type 4 / 取消指定交易 Type 9 / 收回派彩 Type 17)',
    direction: 'principalBack',
    voidGate: {
      gate: false,
      why: '退回的是玩家自己的本金;作废写的 REFUND 行已让「未退回部分」为 0,再退由 ALREADY_REVERSED 挡',
    },
    unanchoredGate: { gate: false, why: '退回本金回指原行,不是无锚入账(Adjust 正数走另一行登记)' },
    bigWinGate: {
      gate: false,
      why: '退回的是玩家自己的本金,不是游戏结果;同一函数里 Adjust 正数那一支另起一行表态要报(多行口子,见文件头)',
    },
  },
  {
    provider: 'elitehubz', fn: 'ehRefund', label: '/refund Type 8 Adjust 正数入账',
    // 2026-09-15 T01b(N1 返修,验收报告 §5.5):此前与退款族三支挤在同一行、同一个
    // `voidGate.gate: false` 下,方向校验看的是整个函数、看不见这一支该挂作废检查 ——
    // 作废退回 $40 后再来一笔 Adjust +$20,受理、余额 $100→$120(实测)。
    // 方向改列局内派彩类:没有前置下注,与 ehWin/ehResettle 同一类风险(本金退了、彩金又进来)。
    direction: 'roundPayout',
    voidGate: {
      gate: true,
      why: 'Adjust 正数没有前置下注,是局内派彩类的入账;局已作废/已被对方取消时照付 = 本金退了、彩金又进来(N1)',
    },
    unanchoredGate: { gate: true, why: 'Type 8 Adjust 正数没有前置下注,与 /wallet Credit 同一类风险(T07)' },
    bigWinGate: {
      gate: true,
      why: 'Adjust 正数与派彩同属局内派彩方向(N1 返修定的),对方拿它补发彩金时同样是庄家敞口(风控盘点 #6 按方向数同类时查出)',
    },
  },
  {
    provider: 'elitehubz', fn: 'ehReopenRound', label: '/reopenround(RestorePrevWin 时把收回的派彩还回去)',
    direction: 'principalBack',
    voidGate: { gate: false, why: '还回去的是此前收回的派彩,由原行的已冲抵额约束(`planEhReopenRound`),不产生新彩金' },
    unanchoredGate: { gate: false, why: '每条腿都回指原行,不是无锚入账' },
    bigWinGate: { gate: false, why: '还回去的是此前收回的派彩,当初那一笔派彩已经报过,再报是重复告警' },
  },
  // ── cryptogame ─────────────────────────────────────────────────────────────
  {
    provider: 'cryptogame', fn: 'cgWin', label: '派彩', direction: 'roundPayout',
    voidGate: { gate: true, why: '作废接口不按供应商收窄,长局能被人工作废;作废后补发的派彩照付就是双付(盘点 #3)' },
    unanchoredGate: { gate: false, why: '这一家没有无锚入账通道;派彩回指原注(是否校验原注存在是 #25,等对方口径)' },
    bigWinGate: { gate: true, why: '局内派彩是游戏结果,单笔超阈值就是庄家敞口(本单之前就已经报了,这里补表态)' },
  },
  {
    provider: 'cryptogame', fn: 'cgRollback', label: '回滚(退本金)', direction: 'principalBack',
    voidGate: { gate: false, why: '退回的是本金;作废写的 REFUND 行回指原注,锁内合计复检让再退一次超出原注额被拒' },
    unanchoredGate: { gate: false, why: '回指原注,不是无锚入账' },
    bigWinGate: { gate: false, why: '退回的是玩家自己的本金,不是游戏结果' },
  },
];

// ── 检查器(纯函数:喂登记 + 源码,返回违规清单;测试与证伪共用)─────────────────

/**
 * 从一段(已剥注释的)源码里切出 `export async function <name>(` 的**完整函数体**(括号配对,跳过字符串)。
 * 不用 `sliceAt.fnBody`:那个切到「下一个 export」,会把中间的私有函数也并进来 ——
 * 对「不许出现 X」这类负向判定两个方向都会错。取不到返回 null(由调用方记违规,不静默)。
 */
export function exportedFnBody(src: string, name: string): string | null {
  return fnBlock(src, `export async function ${name}(`);
}

/** 同上,切本文件私有函数 `async function <name>(` / `function <name>(`。 */
export function privateFnBody(src: string, name: string): string | null {
  return fnBlock(src, `async function ${name}(`) ?? fnBlock(src, `function ${name}(`);
}

function fnBlock(src: string, signature: string): string | null {
  const start = src.indexOf(signature);
  if (start < 0) return null;
  // 参数表的右括号(按圆括号配对),之后的第一个 `{` 是函数体开头(返回类型里的 `{` 在圆括号配对之后也可能出现,
  // 本仓库钱包导出函数都不写返回类型注解,出现时会切出错误范围 —— 由调用方的长度前置断言兜住)。
  let i = start + signature.length;
  let paren = 1;
  while (i < src.length && paren > 0) {
    const c = src[i];
    if (c === '(') paren += 1;
    else if (c === ')') paren -= 1;
    i += 1;
  }
  const open = src.indexOf('{', i);
  if (open < 0) return null;
  // 状态栈:'code' / 引号字符 / 'tmpl'(模板串里 `${` 打开的代码段)。行尾注释在代码态跳过 ——
  // 调用方给的源码只剥了整行注释,行尾 `// …` 里一个反引号就会把后面整段当成模板串。
  const stack: string[] = ['code'];
  let depth = 0;
  let j = open;
  while (j < src.length) {
    const c = src[j];
    const mode = stack[stack.length - 1];
    if (mode === '\'' || mode === '"' || mode === '`') {
      if (c === '\\') { j += 2; continue; }
      if (c === mode) { stack.pop(); j += 1; continue; }
      if (mode === '`' && c === '$' && src[j + 1] === '{') { stack.push('tmpl'); j += 2; continue; }
      j += 1;
      continue;
    }
    if (c === '/' && src[j + 1] === '/') { const nl = src.indexOf('\n', j); j = nl < 0 ? src.length : nl; continue; }
    if (c === '/' && src[j + 1] === '*') { const e = src.indexOf('*/', j + 2); j = e < 0 ? src.length : e + 2; continue; }
    if (c === '\'' || c === '"' || c === '`') { stack.push(c); j += 1; continue; }
    if (c === '{') { stack.push('code'); depth += 1; j += 1; continue; }
    if (c === '}') {
      const top = stack.pop();
      if (top === 'tmpl') { j += 1; continue; } // 模板串里 `${…}` 收尾,回到模板串
      depth -= 1;
      if (depth === 0) return src.slice(start, j + 1);
    }
    j += 1;
  }
  return null;
}

const callOf = (name: string) => new RegExp(`(?<!function\\s)\\b${name}\\(`);

/**
 * 从 `src[open]`(必须是 `(` / `{` / `[`)出发,找到与它配对的那个闭括号的下标;配不上返回 -1。
 * 跳过字符串、模板串(含 `${…}` 嵌套)与注释 —— 与 `fnBlock` 同一套扫描口径,三种括号一起配。
 */
function matchClose(src: string, open: number): number {
  const CLOSE: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const first = CLOSE[src[open]];
  if (!first) return -1;
  // 栈元素:期待的闭括号(`)` `}` `]`)/ 引号(字符串态)/ `T`(模板串里 `${` 打开的代码段,以 `}` 回到模板串)
  const stack: string[] = [first];
  let j = open + 1;
  while (j < src.length && stack.length > 0) {
    const c = src[j];
    const top = stack[stack.length - 1];
    if (top === '\'' || top === '"' || top === '`') {
      if (c === '\\') { j += 2; continue; }
      if (c === top) { stack.pop(); j += 1; continue; }
      if (top === '`' && c === '$' && src[j + 1] === '{') { stack.push('T'); j += 2; continue; }
      j += 1;
      continue;
    }
    if (c === '/' && src[j + 1] === '/') { const nl = src.indexOf('\n', j); j = nl < 0 ? src.length : nl; continue; }
    if (c === '/' && src[j + 1] === '*') { const e = src.indexOf('*/', j + 2); j = e < 0 ? src.length : e + 2; continue; }
    if (c === '\'' || c === '"' || c === '`') { stack.push(c); j += 1; continue; }
    if (CLOSE[c]) { stack.push(CLOSE[c]); j += 1; continue; }
    if (c === ')' || c === '}' || c === ']') {
      const want = top === 'T' ? '}' : top;
      if (c !== want) return -1; // 括号交错 = 切错了范围,交给调用方记违规
      stack.pop();
      if (stack.length === 0) return j;
    }
    j += 1;
  }
  return -1;
}

/**
 * 幂等短路**整条语句**的结束位置:`findOwnTx(` 之后那条 `if (existing) …`(单行 return 到分号,
 * 带花括号的到配对的 `}`)。只比 `findOwnTx(` 的位置不够 —— 调用塞进重放分支里面时,
 * 它在文本上同样排在 `findOwnTx(` 之后,而重放每来一次就报一次。找不到 `findOwnTx(` 返回 -1;
 * 找得到但后面没有 `if (existing)` 时退回 `findOwnTx(` 的位置。
 */
function shortCircuitEnd(body: string): number {
  const idem = body.indexOf('findOwnTx(');
  if (idem < 0) return -1;
  const m = /if\s*\(\s*existing\s*\)\s*/.exec(body.slice(idem));
  if (!m) return idem;
  const after = idem + m.index + m[0].length;
  if (body[after] === '{') return matchClose(body, after);
  const semi = body.indexOf(';', after);
  return semi < 0 ? idem : semi;
}

/**
 * **大额中奖这一维的逐行检查**(2026-09-18,T02)。纯函数:喂一行登记 + 它所在钱包的(已剥注释)源码,
 * 返回这一行的违规清单(每条都点名是哪一家的哪一步)。`creditStepViolations` 与守卫的逐行断言共用它。
 *
 * `gate: true` 的四条:① 函数体(或 `host` 宿主)里有 `evaluateBigWin(` 调用;② 排在幂等短路 `findOwnTx(`
 * 之后 —— 重放不重复告警;③ **不在** `$transaction(` 的括号里 —— 事务回滚了告警不许照发;
 * ④ 被一个 catch 体里没有 `throw` 的 try 包住 —— 告警出错不许打断一笔已经记了账的结算
 * (外层那个会 `throw e` 的 try 不算:只剩它的话,告警一抛错,对方就收到一个失败码而钱已经记了)。
 * `gate: false`:函数体(连同 `unanchoredGate.host` 宿主)里没有这个调用;同一 `fn` 另有一行表态 `gate: true`
 * 时豁免(文件头「多行」那条口子,与另外两个维度同一条)。
 */
export function bigWinStepViolations(
  s: CreditStep, where: string, src: string, siblingGateTrue: boolean,
): string[] {
  const v: string[] = [];
  const st = s.bigWinGate;
  if (!st.why || st.why.trim().length < 10) v.push(`${where}:「大额中奖」的表态没写理由`);
  if (s.direction === 'roundPayout' && !st.gate) {
    v.push(`${where}:方向是局内派彩,却表态不报大额中奖 —— 对方走这条路中多少都没有庄家敞口告警`);
  }
  if (s.direction !== 'roundPayout' && st.gate) {
    v.push(`${where}:方向是${s.direction === 'principalBack' ? '退回本金' : '无锚入账'},却表态报大额中奖 —— 它不是游戏结果、不是庄家敞口,报了会让运营去查一局不存在的大奖`);
  }
  const body = exportedFnBody(src, s.fn);
  if (!body || body.length < 200) {
    v.push(`${where}:切不出这个函数(改名了?)—— 大额中奖这一维的表态没有落点`);
    return v;
  }
  const call = callOf(BIG_WIN_CALL);
  if (st.gate) {
    const host = st.host ?? s.fn;
    const hostBody = host === s.fn ? body : privateFnBody(src, host);
    if (host !== s.fn && !callOf(host).test(body)) v.push(`${where}:登记说大额中奖在宿主 ${host} 里报,本函数却没调 ${host}(`);
    if (!hostBody) { v.push(`${where}:切不出宿主 ${host}`); return v; }
    const calls = [...hostBody.matchAll(new RegExp(call.source, 'g'))].map((m) => m.index ?? -1);
    if (calls.length === 0) {
      v.push(`${where}:登记为报大额中奖,${host === s.fn ? '函数体' : `宿主 ${host}`}里却没有 ${BIG_WIN_CALL}( —— 这一步派多少都不会有庄家敞口告警`);
      return v;
    }
    const idem = shortCircuitEnd(hostBody);
    const txSpans: Array<[number, number]> = [];
    for (const m of hostBody.matchAll(/\$transaction\(/g)) {
      const open = (m.index ?? 0) + m[0].length - 1;
      txSpans.push([open, matchClose(hostBody, open)]);
    }
    const tries = [...hostBody.matchAll(/\btry\s*\{/g)].map((m) => (m.index ?? 0) + m[0].length - 1);
    for (const at of calls) {
      if (host === s.fn && (idem < 0 || at < idem)) {
        v.push(`${where}:${BIG_WIN_CALL}( 排在幂等短路之前(或长在重放分支里)—— 同一回调重放会重复告警`);
      }
      if (txSpans.some(([o, c]) => c < 0 || (at > o && at < c))) {
        v.push(`${where}:${BIG_WIN_CALL}( 在资金事务里面(或事务括号配不上)—— 事务回滚了告警照发;要放在事务提交之后`);
      }
      // 最近一层包住它的 try:它的 catch 体里不许有 throw
      let guarded = false;
      for (let k = tries.length - 1; k >= 0; k -= 1) {
        const open = tries[k];
        if (open > at) continue;
        const close = matchClose(hostBody, open);
        if (close < 0 || close < at) continue;
        const after = hostBody.slice(close + 1);
        const cm = /^\s*catch\s*(\([^)]*\))?\s*\{/.exec(after);
        if (cm) {
          const cOpen = close + 1 + cm[0].length - 1;
          const cClose = matchClose(hostBody, cOpen);
          guarded = cClose > 0 && !/\bthrow\b/.test(hostBody.slice(cOpen, cClose));
        }
        break;
      }
      if (!guarded) {
        v.push(`${where}:${BIG_WIN_CALL}( 没被一个吞异常的 try/catch 包住 —— 告警一出错,这笔已经记了账的结算会给对方回失败码`);
      }
    }
  } else if (!siblingGateTrue) {
    const scanned = [body];
    const uHost = s.unanchoredGate.gate ? s.unanchoredGate.host : undefined;
    if (uHost) scanned.push(privateFnBody(src, uHost) ?? '');
    if (scanned.some((b) => call.test(b))) {
      v.push(`${where}:登记为不报大额中奖,${uHost ? `函数体或宿主 ${uHost} ` : '函数体'}里却调了 ${BIG_WIN_CALL}( —— 与表态不一致(理由:${st.why})`);
    }
  }
  return v;
}

export interface BigWinRow { provider: string; fn: string; label: string; gate: boolean; violations: string[] }

/**
 * 按登记表逐行跑 `bigWinStepViolations`,每行单独返回 —— 守卫逐行各断一条(纪律 ②⁷,不合成「至少有一处」)。
 * `checkedGateTrue` = 表态报、且切得出函数体的行数(前置断言用:扫描面塌了要红)。
 */
export function bigWinChecks(
  landings: Record<string, Pick<ProviderLanding, 'wallet'>>,
  steps: readonly CreditStep[],
  read: (file: string) => string,
): { checkedGateTrue: number; rows: BigWinRow[] } {
  const rows: BigWinRow[] = [];
  let checkedGateTrue = 0;
  for (const [p, landing] of Object.entries(landings)) {
    if (typeof landing.wallet !== 'string') continue;
    const src = stripComments(read(landing.wallet));
    const mine = steps.filter((s) => s.provider === p);
    const trueFns = new Set(mine.filter((s) => s.bigWinGate.gate).map((s) => s.fn));
    for (const s of mine) {
      const where = `${p}.${s.fn}(${s.label})`;
      const violations = bigWinStepViolations(s, where, src, trueFns.has(s.fn));
      if (s.bigWinGate.gate && exportedFnBody(src, s.fn)) checkedGateTrue += 1;
      rows.push({ provider: p, fn: s.fn, label: s.label, gate: s.bigWinGate.gate, violations });
    }
  }
  return { checkedGateTrue, rows };
}

/**
 * **反向检查:钱包里每个记派彩凭证的导出函数都必须在入账登记表里**(2026-09-15 T07 起)。
 *
 * `creditStepViolations` 只从登记表出发核源码(外加 `payoutFns ⊆ 登记表`)—— 一个没进 `payoutFns`、
 * 也没进登记表的入账步骤(BetNSettle 就是这种:它登记在下注入口里)对它完全不可见。
 * 这里用**与登记无关**的判据反过来找:函数体里记了 `type: 'PAYOUT'` 的凭证 = 往玩家口袋打彩金的步骤。
 * (退款族走 `ADJUSTMENT`、无锚入账走 `ADJUSTMENT`,它们本来就逐项登记着;判据只需要抓住「派彩」这一类。)
 */
export function unregisteredPayoutSteps(
  landings: Record<string, Pick<ProviderLanding, 'wallet'>>,
  steps: readonly CreditStep[],
  read: (file: string) => string,
): { checkedPayoutFns: number; violations: string[] } {
  const violations: string[] = [];
  let checkedPayoutFns = 0;
  for (const [p, landing] of Object.entries(landings)) {
    if (typeof landing.wallet !== 'string') continue;
    const src = stripComments(read(landing.wallet));
    for (const m of src.matchAll(/export async function (\w+)\(/g)) {
      const body = exportedFnBody(src, m[1]);
      if (!body || !/type:\s*'PAYOUT'/.test(body)) continue;
      checkedPayoutFns += 1;
      if (!steps.some((s) => s.provider === p && s.fn === m[1])) {
        violations.push(`${p}.${m[1]}:函数体里记了派彩凭证(type: 'PAYOUT'),却不在入账登记表里 —— 它挂不挂作废检查没人表过态`);
      }
    }
  }
  return { checkedPayoutFns, violations };
}

export interface CreditCheckResult {
  checkedProviders: number;
  checkedSteps: number;
  violations: string[];
}

/**
 * 按登记表逐家、逐步核对。**不抛**,只收集违规(每条都点名是哪一家的哪个函数、违反了哪一条)。
 * `read` 由调用方给:测试读真文件,证伪可以喂构造出来的假供应商源码。
 */
export function creditStepViolations(
  landings: Record<string, Pick<ProviderLanding, 'wallet' | 'payoutFns'>>,
  steps: readonly CreditStep[],
  unanchoredGateFn: Record<string, string | null>,
  read: (file: string) => string,
): CreditCheckResult {
  const violations: string[] = [];
  let checkedProviders = 0;
  let checkedSteps = 0;
  for (const [p, landing] of Object.entries(landings)) {
    if (typeof landing.wallet !== 'string') continue;
    checkedProviders += 1;
    const src = stripComments(read(landing.wallet));
    const mine = steps.filter((s) => s.provider === p);
    // **同一个 `fn` 可以登记多行**(2026-09-15 T01b · N1 返修):一个函数内部按参数分岔出
    // 两个资金方向时(如 `ehRefund` 的退款族 vs Adjust 正数),各方向各登记一行、各自表态。
    // 全函数体文本扫描分不出「这个调用属于哪个分支」——`gate:true` 的那一行按常规检查
    // (调用确实存在、排在幂等短路之后);**`gate:false` 的那一行,若同一 `fn` 下有别的行
    // 表态 `gate:true`,就不再要求「函数体里完全没有这个调用」**(那本来就会假红,调用是为
    // 别的分支加的)——这半的「没有被误伤」改由行为测试(E2E)钉住,不是这份静态扫描的职责
    // (`test/providerCreditSteps.ts` 头部注释与派单已写明这条分工)。
    // 没有 `gate:true` 同伴的 `fn`(绝大多数,一函数一方向)不受影响,负向检查照旧严格。
    const voidTrueFns = new Set(mine.filter((s) => s.voidGate.gate).map((s) => s.fn));
    const unanchoredTrueFns = new Set(mine.filter((s) => s.unanchoredGate.gate).map((s) => s.fn));
    const bigWinTrueFns = new Set(mine.filter((s) => s.bigWinGate.gate).map((s) => s.fn));
    if (!(p in unanchoredGateFn)) {
      violations.push(`${p}:UNANCHORED_GATE_FN 没有这一家的表态(有没有无锚入账通道要写明,null 也是一种表态)`);
    }
    if (!mine.some((s) => s.voidGate.gate)) {
      violations.push(`${p}:入账登记表里没有任何一步挂作废检查 —— 作废接口不按供应商收窄,这一家作废之后对方补发派彩照付(盘点 #3 的形态)`);
    }
    for (const fn of landing.payoutFns) {
      if (!mine.some((s) => s.fn === fn)) {
        violations.push(`${p}.${fn}:PROVIDER_LANDINGS 里登记为钱进玩家口袋的函数,却不在入账登记表里 —— 它挂不挂作废检查没人表过态`);
      }
    }
    for (const s of mine) {
      checkedSteps += 1;
      const where = `${p}.${s.fn}(${s.label})`;
      for (const [k, st] of [['作废检查', s.voidGate], ['无锚阈值检查', s.unanchoredGate]] as const) {
        if (!st.why || st.why.trim().length < 10) violations.push(`${where}:「${k}」的表态没写理由`);
      }
      // 方向约束表态本身(按资金方向列,不按动词名)
      if (s.direction === 'roundPayout' && !s.voidGate.gate) {
        violations.push(`${where}:方向是局内派彩,却表态不挂作废检查 —— 作废之后照付就是双付`);
      }
      if (s.direction === 'principalBack' && s.voidGate.gate) {
        violations.push(`${where}:方向是退回本金,却表态挂作废检查 —— 对方在作废后发退款会永远退不掉,两边账从此对不上`);
      }
      if (s.direction === 'unanchoredCredit' && !s.unanchoredGate.gate) {
        violations.push(`${where}:方向是无锚入账,却表态不挂阈值检查 —— 这是一条不设上限的发钱通道`);
      }

      const body = exportedFnBody(src, s.fn);
      if (!body || body.length < 200) {
        violations.push(`${where}:在 ${landing.wallet} 里切不出这个函数(改名了?)—— 登记指向一个不存在的步骤`);
        continue;
      }
      // 第三个维度:报不报大额中奖(2026-09-18 T02)。口径只有一份,在 `bigWinStepViolations`。
      violations.push(...bigWinStepViolations(s, where, src, bigWinTrueFns.has(s.fn)));
      const idem = body.indexOf('findOwnTx(');
      const voidAt = body.search(callOf(VOID_GATE_CALL));
      if (s.voidGate.gate) {
        if (voidAt < 0) {
          violations.push(`${where}:登记为挂作废检查,函数体里却没有 ${VOID_GATE_CALL}( —— 作废之后这一步照常入账`);
        } else if (idem < 0 || voidAt < idem) {
          violations.push(`${where}:作废检查排在幂等短路之前 —— 作废前已受理的那一笔重投会突然被拒,与对方永久分叉`);
        }
      } else if (voidAt >= 0 && !voidTrueFns.has(s.fn)) {
        violations.push(`${where}:登记为不挂作废检查,函数体里却调了 ${VOID_GATE_CALL}( —— 与表态不一致(理由:${s.voidGate.why})`);
      }

      const gateFn = unanchoredGateFn[p] ?? null;
      if (s.unanchoredGate.gate) {
        if (!gateFn) {
          violations.push(`${where}:登记为挂无锚阈值检查,但这一家没有阈值检查函数(UNANCHORED_GATE_FN 为 null)`);
          continue;
        }
        const host = s.unanchoredGate.host ?? s.fn;
        const hostBody = host === s.fn ? body : privateFnBody(src, host);
        if (host !== s.fn && !callOf(host).test(body)) {
          violations.push(`${where}:登记说阈值检查在宿主 ${host} 里,本函数却没调 ${host}(`);
        }
        if (!hostBody || !callOf(gateFn).test(hostBody)) {
          violations.push(`${where}:登记为挂无锚阈值检查,${host} 里却没有 ${gateFn}( —— 无锚入账不受上限约束`);
        }
      } else if (gateFn && callOf(gateFn).test(body) && !unanchoredTrueFns.has(s.fn)) {
        violations.push(`${where}:登记为不挂无锚阈值检查,函数体里却调了 ${gateFn}( —— 与表态不一致`);
      }
    }
  }
  return { checkedProviders, checkedSteps, violations };
}
