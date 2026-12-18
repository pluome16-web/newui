// 出款存疑单(PRD 2026-09-11 payout-disputed)与出款探针三态的判定口径。
//
// **无 IO、无 server-only** —— 这里的每个函数都在回答「退不退钱 / 认不认一笔转账」,
// 必须能被单测喂真实形状跑一遍(纪律 ②ˣ:判定口径不能靠 grep 源码证明)。
// IO 层(`withdrawals.ts` / `payoutWatcher.ts`)只负责取数,再把这里的结论变成动作。

/** 探针扫到的一笔候选:金库发出、打给收款地址、时间下限之后、金额不少于应付。 */
export interface ProbeCandidate { txHash: string; baseUnits: bigint }

/**
 * 探针结果**三态**(PRD §3.6)。
 *
 * 原来是 `string | null`,而 null 同时表示「没找到」和「查不了」(未登记出款钱包 / 节点报错 /
 * 块时间取不到)。退款路径据此把「查不了」当成「没付过」直接退钱 —— 若签名器其实已经广播过,
 * 玩家就同时拿到链上那笔和退款。`scanned` 的候选列表**新的在前**。
 */
export type ProbeOutcome =
  | { kind: 'unknown'; why: string }
  | { kind: 'scanned'; candidates: ProbeCandidate[] };

/** 调用探针的三个场合 —— 金额口径与「查到候选怎么办」各不相同,见 `decideProbe`。 */
export type ProbePurpose = 'claim' | 'refund' | 'disputeRefund';

export type ProbeDecision =
  | { action: 'recover'; txHash: string }        // 把这笔认成本单的付款(恢复成「已广播」)
  | { action: 'proceed' }                         // 明确没有:派单 / 退款 / 放行
  | { action: 'refuseCandidate'; txHash: string } // 有候选但不自动认 —— 拒绝并回显
  | { action: 'refuseUnknown'; why: string };     // 查不了 —— 拒绝(派单侧 = 这轮不派)

export const txKey = (h: string) => h.trim().toLowerCase();

export function candidateHashes(o: ProbeOutcome): string[] {
  return o.kind === 'scanned' ? o.candidates.map((c) => c.txHash) : [];
}

/**
 * 探针结论 → 动作。**两个方向刻意不对称**:
 *  · 认领方向(`claim`,自动、无人值守):只认**等额** —— 签名器按净额原样转账,一分不多;
 *    9 月 3 日两次误认领($1000 水龙头 → $88 单、$44 → $33 单)按等额都认不上。
 *    非等额的候选当作不存在,单子照常交签名器。
 *  · 证明没付过的方向(`refund` / `disputeRefund`):「不少于」就算候选 —— 宁可当成可能付过。
 *    `refund` 遇到等额未占用的候选维持原行为(恢复成「已广播」),只满足「不少于」的拒绝并回显,
 *    **不自动挂上去**(自动挂正是这次出事的形态);`disputeRefund` 有候选一律拒绝,交给
 *    「核实已打款」由人确认。
 *  · `isTaken`:已记在本租户其它提现上的哈希,一律不算候选(一笔转账只能付一单)。
 */
export function decideProbe(
  outcome: ProbeOutcome, needBaseUnits: bigint, isTaken: (txHash: string) => boolean, purpose: ProbePurpose,
): ProbeDecision {
  if (outcome.kind === 'unknown') return { action: 'refuseUnknown', why: outcome.why };
  const free = outcome.candidates.filter((c) => c.baseUnits >= needBaseUnits && !isTaken(c.txHash));
  const exact = free.find((c) => c.baseUnits === needBaseUnits);
  if (purpose === 'claim') return exact ? { action: 'recover', txHash: exact.txHash } : { action: 'proceed' };
  if (purpose === 'refund') {
    if (exact) return { action: 'recover', txHash: exact.txHash };
    return free[0] ? { action: 'refuseCandidate', txHash: free[0].txHash } : { action: 'proceed' };
  }
  const pick = exact ?? free[0];
  return pick ? { action: 'refuseCandidate', txHash: pick.txHash } : { action: 'proceed' };
}

/**
 * 核实并退回 · 第 ② 道闸:占用着这条转账的那一单,和本单,谁才是它的主人(PRD §3.4 / Q8)。
 *  · `occupier`:链上金额 = 占用方应付且 ≠ 本单应付 → 转账是占用方的,本单可以继续核对;
 *  · `fungible`:两单应付相同,且同一玩家、同一收款地址 → 分不清是谁的,但钱上等价
 *    (玩家要了两笔、链上付了一笔),本单可以继续核对;
 *  · `self`:链上金额 = 本单应付且 ≠ 占用方应付 → 像是本单的,占用方可能挂错了 —— 拒绝;
 *  · `unclear`:其余一切(金额两边都对不上 / 同金额但不是同一玩家同一地址 / 缺数据 / 币不同)—— 拒绝。
 */
export type Ownership = 'occupier' | 'fungible' | 'self' | 'unclear';
export function transferOwnership(a: {
  transferBaseUnits: bigint | null; selfNeed: bigint; occupierNeed: bigint | null;
  sameToken: boolean; sameUser: boolean; sameAddress: boolean;
}): Ownership {
  if (a.transferBaseUnits == null || a.occupierNeed == null || !a.sameToken) return 'unclear';
  if (a.selfNeed === a.occupierNeed) return a.sameUser && a.sameAddress ? 'fungible' : 'unclear';
  if (a.transferBaseUnits === a.occupierNeed) return 'occupier';
  if (a.transferBaseUnits === a.selfNeed) return 'self';
  return 'unclear';
}

const short = (h: string) => (h.length > 16 ? `${h.slice(0, 10)}…${h.slice(-6)}` : h);

/** 「未登记出款钱包」时探针给的查不了原因。EVM / Tron 两个探针共用这一句,下一步也按它判。 */
export const NO_TREASURY_WHY = '未登记出款钱包地址(资金托管 → 冷钱包地址),认不出哪笔是我们付的';

/**
 * 查不了时运营的下一步。没登记出款钱包的话**重试永远不会成功**,要先去登记 ——
 * 原来一律写「请稍后重试」,E2E 实测撞到(PRD S15:每条拒绝要写**对**下一步,不只是写一个)。
 */
export function unknownNextStep(why: string): string {
  return why === NO_TREASURY_WHY ? '请先在「系统配置 → 资金托管 → 冷钱包地址」登记出款钱包,再回来操作' : '请稍后再试';
}

/**
 * 存疑单三个出口的拒绝文案。**每一条都写出运营的下一步**(PRD S15)——
 * 要么是另一个按钮,要么是「找技术」并在 PRD §3.0 登记为接受的死路。
 */
export const DISPUTE_MSG = {
  notDisputed: '该单已不在「打款存疑·待核实」状态(可能刚被别人处理了),请刷新页面再看',
  reason: '请填写原因 —— 它会进审计,是事后追责唯一能问的依据',
  attest: '请先勾选确认:这笔提现没有通过已登记出款钱包以外的任何方式付过款。系统看不见那类付款,这一勾是唯一的防线',
  occupierGone: '这条转账已不属于别的提现(占用它的单子不在或还没到账),系统判断不了归属。请人工核对链上后找技术',
  self: '这条转账的金额等于本单应付、却不等于占用它的那一单 —— 像是本单的付款,占用它的提现可能是挂错的。需要先撤回那一笔的到账,系统没有这个操作,请找技术',
  unclear: '说不清这条转账付的是哪一单(金额对不上,或两单金额相同但不是同一玩家同一地址)。请人工核对链上后找技术',
  candidate: (h: string) => `链上发现一笔可能是本单付款的转账 ${short(h)},不能退回。若核实它就是本单的付款,请改用「核实已打款」`,
  unknown: (why: string) => `链上核对失败,暂不能处理:${why}。${unknownNextStep(why)}`,
  notTreasury: '这笔转账不是从已登记的出款钱包发出的。若是公司自己的钱包,先在「系统配置 → 资金托管 → 冷钱包地址」登记它再回来点;若是从别处付的,改用「标记已付」',
  mismatch: (what: string) => `这笔交易里没有对得上的转账:${what}。请核对交易哈希是否填对`,
  notMined: '这笔交易还没进块,请稍后再试',
  reverted: '这笔交易在链上执行失败(revert),没有成功付款。请核对交易哈希是否填对',
  unconfirmed: (have: number, need: number) => `确认数不够(${have}/${need}),请稍后再点`,
  hashTaken: '这条交易哈希已记在本租户另一笔提现上 —— 一笔转账只能证明一单。请核对交易哈希是否填对',
  logRefTaken: '这条转账已经确认过另一笔提现 —— 一笔转账只能证明一单。请核对交易哈希是否填对',
} as const;

/** 链上一条 Transfer,地址一律归一成**小写 40 位十六进制、不带 0x**(EVM 与 Tron 同一口径)。 */
export interface ChainTransfer { logIndex: number; from: string; to: string; token: string; baseUnits: bigint }

/** 按交易号读链的结果。`unknown` 与 `not_mined` 必须分开 —— 前者是查不了,后者是查了、还没进块。 */
export type ChainTxRead =
  | { kind: 'unknown'; why: string }
  | { kind: 'not_mined' }
  | { kind: 'reverted' }
  | { kind: 'mined'; confirmations: number; transfers: ChainTransfer[] };

/** 一笔交易里对得上这张提现单的转账。`fromSet` 不传 = 发出方不限。 */
export function matchPayoutTransfers(
  transfers: ChainTransfer[],
  want: { token: string; to: string; minBaseUnits: bigint; fromSet?: ReadonlySet<string> },
): ChainTransfer[] {
  return transfers.filter((t) => t.token === want.token && t.to === want.to && t.baseUnits >= want.minBaseUnits
    && (!want.fromSet || want.fromSet.has(t.from)));
}

/**
 * 「内容不符」到底差在哪一项(PRD §3.5 / §3.5b「任一不过即拒绝并写明哪一项」;关卡验收 R-2 ——
 * 原来三项共用一句「三者至少一项对不上」,运营只能自己去链上逐项比)。
 *
 * **逐项收窄**,顺序 收款方 → 出款代币 → 金额,报**第一道把候选收窄到零的那一项**:
 *  · 收款方排第一:它是「这条转账是不是付给这张单的」唯一的身份项。一笔交易里常有好几条转账
 *    (批量打款、路由合约),打给别人的那几条不该被拿来说「币不对 / 金额不够」;
 *  · 币排在金额前:不同币的最小单位不可比(USDT 6 位、DAI 18 位),拿别的币的数说「金额不足」是一句错话。
 * 不做「最接近的那条」式打分 —— 打分要给三项定权重,而任何权重都说不清「打给别人、币和金额都对」
 * 与「打给本人、币不对」哪个更近;收窄顺序本身就是那个权重,写死在这里看得见。
 * 发出方不在这里判:「核实已打款」要求金库发出是内容对上之后的另一道闸(`DISPUTE_MSG.notTreasury`)。
 *
 * 返回 null = 对得上,与 `matchPayoutTransfers(不带 fromSet)` 非空**同义**(单测逐例钉着两者一致 ——
 * 调用方拿它当闸,两者一旦漂开,就会出现「说对不上却放行」或「对得上却拒绝」)。
 */
export type PayoutMismatch =
  | { item: 'noTransfer' }
  | { item: 'recipient' }
  | { item: 'token' }
  | { item: 'amount'; bestBaseUnits: bigint };

export function explainPayoutMismatch(
  transfers: ChainTransfer[], want: { token: string; to: string; minBaseUnits: bigint },
): PayoutMismatch | null {
  if (transfers.length === 0) return { item: 'noTransfer' };
  const toPayee = transfers.filter((t) => t.to === want.to);
  if (toPayee.length === 0) return { item: 'recipient' };
  const rightToken = toPayee.filter((t) => t.token === want.token);
  if (rightToken.length === 0) return { item: 'token' };
  const best = rightToken.reduce((m, t) => (t.baseUnits > m ? t.baseUnits : m), 0n);
  return best >= want.minBaseUnits ? null : { item: 'amount', bestBaseUnits: best };
}

/** 拼进 `DISPUTE_MSG.mismatch` 的那半句。金额由调用方格式化(最小单位 → 可读 + 币种),纯层不认币。 */
export function mismatchWhat(m: PayoutMismatch, fmt: (baseUnits: bigint) => string, needBaseUnits: bigint): string {
  switch (m.item) {
    case 'noTransfer': return '整笔交易里没有任何代币转账(可能是原生币转账,或别的合约调用)';
    case 'recipient': return '收款方不对 —— 没有一条转账打给这张单的收款地址';
    case 'token': return '出款代币不对 —— 打给收款地址的转账都不是这张单的出款代币';
    case 'amount': return `金额不足 —— 打给收款地址的最大一笔 ${fmt(m.bestBaseUnits)},少于应付 ${fmt(needBaseUnits)}`;
  }
}

/**
 * 「标记已付」的付款证明(PRD §3.5b,Q9 + Q10:只登记文字凭证,不传截图)。
 * 链上方式另有当场核对;链下方式无法核对,所以字段更多。
 */
export type ManualPayoutProof =
  | { method: 'onchain'; txHash: string; note: string }
  | { method: 'offchain'; ref: string; paidAt: string; payer: string; note: string };

/** 缺了哪几项。**纯空白算没填** —— 只在前端拦等于没拦。 */
export function proofProblems(p: ManualPayoutProof, nowMs: number): string[] {
  const blank = (s: string | undefined) => !s || !s.trim();
  const out: string[] = [];
  if (p.method === 'onchain') {
    if (blank(p.txHash)) out.push('交易哈希');
  } else {
    if (blank(p.ref)) out.push('凭证号');
    if (blank(p.payer)) out.push('付款方');
    const t = Date.parse(p.paidAt);
    if (!Number.isFinite(t)) out.push('付款时间');
    else if (t > nowMs + 5 * 60_000) out.push('付款时间(不能晚于现在)');
  }
  if (blank(p.note)) out.push('说明');
  return out;
}
