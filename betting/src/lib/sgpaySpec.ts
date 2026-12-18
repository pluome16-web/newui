// SGPay 代收的**判定口径层**(纯:零 IO、零 crypto、零 server-only)。
// PRD:docs/prd/2026-09-02-fiat-deposit-sgpay.md;接口事实:docs/法币充值/README.md。
// 决定钱数的口径必须住在能被 `tsx --test` 直接跑的文件里(纪律 ②ᶜ)——
// 签名要用 node:crypto,单独在 sgpaySign.ts;这里是其余全部口径。

import { toMinorUnits } from './money';

export const SGPAY_CHANNEL = 'sgpay';
/** 订单有效期 = 轮询放弃线(Q5:2 小时,与既有 deposit-expire cron 合一)。 */
export const SGPAY_ORDER_TTL_MS = 2 * 60 * 60 * 1000;
/** 建单后 5 分钟内不轮询 —— 那是回调的窗口,查也白查(PRD §3.5)。 */
export const SGPAY_POLL_MIN_AGE_MS = 5 * 60 * 1000;
/** 每轮轮询最多处理的单数(容量护栏;超出的计入积压并按积压阈值报黄)。 */
export const SGPAY_POLL_BATCH = 200;
/** 每用户在途 CREATED 上限(滥用闸:刷单会把我方商户号刷进对方风控黑名单)。 */
export const SGPAY_MAX_INFLIGHT_PER_USER = 3;
/** 每用户每日建单上限(可被租户配置覆盖;这里是默认值)。 */
export const SGPAY_DAILY_ORDER_CAP = 20;

/**
 * 「这笔到账是怎么确认的」—— 写进账本凭证的 `metadata.via`,也是告警/审计里的来源字段。
 *
 * **单源在这里**(2026-09-05,FP-15)。此前这个联合类型在三个地方各写了一遍
 * (`deposits.creditFiatDeposit` / `deposits.noteIfDuplicateArrival` / `fiatAlerts`),
 * 加一个成员要记得改三处 —— 而漏掉的那处不会报错,只会把新来源**静默归进旧的那一档**。
 *
 * 四条路,**每一条都是不同的一件事**,所以不许合并:
 *  · `webhook`    —— SGPay 主动回调(实时,常态)
 *  · `poll`       —— 我方兜底轮询查出来的(回调没到)
 *  · `settlement` —— 银行结算文件比中的(法币线下)
 *  · `requery`    —— **运营在后台点「向 SGPay 反查」**(人工,零自动路径的残余窗口)
 *  · `manual`     —— **运营在后台点「确认到账」**(线下已收到款,人工补记)
 *
 * 后两条是 2026-09-05 补的:它们此前都借用 `webhook` 上账,于是账本里
 * **一笔人工触发的入账和一笔真回调长得一模一样** —— 而这个字段存在的全部理由
 * 就是把它们分开。事后查「这笔为什么进来了」时,答案会指向一个根本没发生过的回调。
 * 盘点只点了「反查」那一条(FP-15),`manual` 是数同类时在同一个文件里找到的第二处。
 *
 * ⚠️ **加成员不改任何资金行为**:唯一读它做判定的地方是 `creditFiatDeposit` 里
 * 「`via === 'settlement'` → reconStatus=MATCHED,否则 NOT_REQUIRED」,
 * 新成员落在 `否则` 那一侧,与它们此前冒充的 `webhook` 完全同档。
 */
export type DepositArrivalVia = 'webhook' | 'poll' | 'settlement' | 'requery' | 'manual';

// ── 牌价与换算(全程 BigInt,PRD §3.3)────────────────────────────────────
// 牌价语义:1 USD 兑多少 CNY(如 "7.20");按 1e4 定点化。
const RATE_SCALE = 10_000n;
const RATE_RE = /^\d+(\.\d{1,4})?$/;

/** 牌价字符串 → 1e4 定点整数("7.20" → 72000)。非法/≤0 抛错(fail-closed,Q7)。 */
export function parseRateScaled(rate: string): bigint {
  const s = (rate ?? '').trim();
  if (!RATE_RE.test(s)) throw new Error(`牌价格式不正确:${rate}(最多 4 位小数)`);
  const [i, f = ''] = s.split('.');
  const scaled = BigInt(i) * RATE_SCALE + BigInt(f.padEnd(4, '0'));
  if (scaled <= 0n) throw new Error('牌价必须大于 0');
  return scaled;
}

/**
 * 法币分 → USD 分,按锁定牌价,**向下取整(宁少不多)**。
 * usdCents = floor(cnyCents × 1e4 / rateScaled)。BigInt 整除即 floor(两值均非负)。
 * 例:¥720.00 @7.20 → 10000 分;¥100.00 @7.20 → 1388 分。
 */
export function fiatCentsToUsdCents(fiatCents: bigint, rate: string): bigint {
  if (fiatCents < 0n) throw new Error('金额不能为负');
  return (fiatCents * RATE_SCALE) / parseRateScaled(rate);
}

/** fxRate 快照(schema 语义:1 单位请求币值多少 USD = 牌价的倒数)。仅展示,不参与计算。 */
export function rateToFxSnapshot(rate: string): number {
  return Number(RATE_SCALE) / Number(parseRateScaled(rate));
}

// ── 牌价的新鲜度(FP-07,2026-09-05)──────────────────────────────────────
/**
 * 牌价多久没变过 —— **这是本项目唯一一个"手工数字过期了"的信号**。
 *
 * ── 为什么需要它 ────────────────────────────────────────────────────────
 * CNY 牌价是运营手填的静态数(D3:PO 拍板不接外部价源)。手填的数字不会自己报错:
 * 牌价漂了的形态是**每一笔都按错价成交、系统一切正常、零报错**,只有月底对账
 * 才发现少收了钱。而在补这个信号之前,配置里连"上次是什么时候改的"都没存 ——
 * 运营看到 `7.20` 这个数,无从判断它是昨天核过的还是半年前填的。
 *
 * ── 为什么只在"值真的变了"时才刷新时间戳 ────────────────────────────────
 * 保存一次表单就刷新的话,**加个通道、换把密钥都会把牌价的时钟按回零** ——
 * 于是这条信号永远显示"刚更新",而它存在的全部意义就是变旧。
 * 假的新鲜比没有信号更糟:它让人**确信**这个数是新的。
 * 代价:运营核对过、发现市场价没变、原样保存,时钟不会重置。所以文案说的是
 * **「未变更」而不是「未复核」**—— 说的是我们真的知道的那件事。
 */
export const RATE_STALE_DAYS = 7;

/**
 * 保存配置时,牌价的时间戳该不该往前推。
 *
 * **只认「值真的变了」**。抽成纯函数是为了它能被真的跑一遍(纪律 ②ˣ:
 * grep 只能证明某个符号出现过,证明不了它此刻判的是什么)—— 而这条判定一旦
 * 退化成「保存就刷新」,表现是配置面**永远显示「刚更新」**,没有任何报错。
 *
 * 两端都 `trim`:`"7.20"` 与 `" 7.20"` 是同一个牌价,按原文比会把一次
 * 无意义的空格改动记成一次牌价变更,把时钟白白重置。
 */
export function shouldBumpRateStamp(prevRate: string | undefined | null, nextRate: string | undefined | null): boolean {
  return (prevRate ?? '').trim() !== (nextRate ?? '').trim();
}

/** 天数(向下取整);没有时间戳 → null(= 从来没记录过,与"0 天"是两回事)。 */
export function rateAgeDays(updatedAt: string | null | undefined, now: number = Date.now()): number | null {
  if (!updatedAt) return null;
  const t = Date.parse(updatedAt);
  if (Number.isNaN(t)) return null;
  // 未来时间戳(时钟回拨 / 手改库)按 0 天处理,**不许返回负数** ——
  // 负数会让 `>= RATE_STALE_DAYS` 恒假,把一个坏时间戳静默变成"永远新鲜"。
  return Math.max(0, Math.floor((now - t) / 86_400_000));
}

/**
 * 该不该报"牌价旧了"。
 * **没有时间戳也算旧**(返回 true):那是存量租户 —— 它们的牌价填于这个字段存在之前,
 * 真实年龄未知且下界就是"比这次上线还早"。当成新鲜的话,最该被提醒的那批
 * 恰好一条提醒都收不到(fail-open 的经典形态)。
 */
export function rateIsStale(updatedAt: string | null | undefined, now: number = Date.now()): boolean {
  const d = rateAgeDays(updatedAt, now);
  return d === null || d >= RATE_STALE_DAYS;
}

// ── 在途法币的 USD 口径(FP-05,2026-09-05)────────────────────────────────
/**
 * 后台「待到账法币(已下单未确认)」一格里的那些单,**每一张该按它自己锁的牌价折算**。
 *
 * ── 为什么不能用 `rates.ts` 的静态表 ────────────────────────────────────
 * 入账那条路(`creditFiatDeposit`)明令禁止回退静态 CNY 0.14(≈7.14):锁价才是
 * 这笔钱真实的成交价。而这个统计原来走的正是那张静态表 —— 同一批单,
 * **入账时按 7.20 算、监控面按 7.14 算**,两个数字对不上而两处代码单看都对。
 * 实测一张 ¥720 的在途单:静态口径 $100.80,锁价 7.20 真实 $100.00,
 * 锁价 7.50 真实 $96.00 —— 虚高 5%。不是资损,是**监控面失真**:
 * 运营据此判断"今天大概能进多少钱",而这个数系统性偏大。
 *
 * ── 为什么算不了的要单列,而不是悄悄按静态表补上 ───────────────────────
 * 没有锁价的单(非 sgpay 的法币单 / 更早的历史单)**没有"真实成交价"这个东西**。
 * 给它按静态表估一个数塞进合计里,得到的是一个**看起来精确、实际来源不明**的金额;
 * 而单列出来,运营至少知道"还有 N 笔没算进去"。误差可见 > 误差被抹平。
 *
 * 纯函数:喂真实形状进去跑一遍就能验(纪律 ②ˣ)。
 */
export interface PendingFiatOrder {
  requestedAmount: string;
  requestedCurrency: string;
  /** 建单时锁定的牌价(存在订单 metadata.lockedRate);非 sgpay / 历史单为 null。 */
  lockedRate: string | null;
}
export interface PendingFiatSum {
  /** 能按锁价算出来的那部分,USD 分。 */
  usdCents: bigint;
  /** 算得出来的单数。 */
  priced: number;
  /** **算不出来**的单数(缺锁价 / 牌价或金额非法 / 非 CNY)—— 必须显示出来。 */
  unpriced: number;
}
export function sumPendingFiatUsdCents(rows: readonly PendingFiatOrder[]): PendingFiatSum {
  let usdCents = 0n; let priced = 0; let unpriced = 0;
  for (const r of rows) {
    // 币种也要判:锁价的语义是「1 USD 兑多少 CNY」,拿它去折算别的币种是算错,不是近似。
    if (!r.lockedRate || r.requestedCurrency !== 'CNY') { unpriced += 1; continue; }
    try {
      usdCents += fiatCentsToUsdCents(cnyToCents(r.requestedAmount), r.lockedRate);
      priced += 1;
    } catch {
      unpriced += 1; // 牌价格式坏 / 金额坏 —— 同样是"算不出来",不许静默当 0
    }
  }
  return { usdCents, priced, unpriced };
}

// ── 金额校验(PRD §3.2:sgpay 分支收紧到 2 位小数)────────────────────────
/** CNY 金额字符串 → 分。>2 位小数 / 非法直接抛(toMinorUnits 天然拒)。 */
export function cnyToCents(amount: string): bigint {
  const cents = toMinorUnits(amount, 'CNY');
  if (cents <= 0n) throw new Error('金额必须大于 0');
  return cents;
}

/** 分 → 两位小数的元字符串(发给 SGPay 用;全程无 Number)。 */
export function centsToCny(cents: bigint): string {
  const abs = cents < 0n ? -cents : cents;
  const i = abs / 100n;
  const f = (abs % 100n).toString().padStart(2, '0');
  return `${cents < 0n ? '-' : ''}${i}.${f}`;
}

// ── 通道与配置校验 ─────────────────────────────────────────────────────────
export interface SgpayChannelCfg {
  code: string;
  name: string;
  enabled: boolean;
  /** 单笔最小/最大,元(两位小数字符串)。启用的通道必填(Q3)。 */
  minCny: string;
  maxCny: string;
}

/** mid 要进 externalId(`<mid>:<no>`),含 `:` 会解析歧义,故限字符集(PRD §3.1)。 */
export function midOk(mid: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(mid);
}

/** 通道编码同 mid 一样进请求与配置键,限同一字符集。 */
export function channelCodeOk(code: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(code);
}

/** 回调 mid 比对前双方归一化(文档字段表标 Number、示例是字符串;严格比对会拒掉全部真回调)。 */
export function normalizeMid(v: unknown): string {
  return String(v ?? '').trim();
}

export interface SgpayEnableCheckInput {
  apiBase: string;
  mid: string;
  hasApiKey: boolean;
  hasSignKey: boolean;
  rateCny: string | undefined;
  channels: SgpayChannelCfg[];
}

/**
 * 启用态校验(§3.1):启用开关打开时必须全过;**启用后每次保存都重跑**(否则启用后
 * 关掉唯一通道/清掉牌价,玩家端拿到「已启用 + 零通道」的破不变量)。
 * 返回错误清单(空 = 通过);逐项点名,不许只说「校验失败」。
 */
export function sgpayEnableErrors(input: SgpayEnableCheckInput): string[] {
  const errs: string[] = [];
  if (!input.apiBase.trim()) errs.push('api 域名未填');
  if (!input.mid.trim()) errs.push('商户 ID 未填');
  else if (!midOk(input.mid)) errs.push('商户 ID 只允许字母/数字/下划线/连字符');
  if (!input.hasApiKey) errs.push('API 密钥未配');
  if (!input.hasSignKey) errs.push('签名密钥未配');
  try {
    parseRateScaled(input.rateCny ?? '');
  } catch {
    errs.push('CNY/USD 牌价未配或格式不正确(未配牌价 = 玩家无法建单)');
  }
  const on = input.channels.filter((c) => c.enabled);
  if (on.length === 0) errs.push('至少要开启一条支付通道');
  for (const c of on) {
    if (!channelCodeOk(c.code)) { errs.push(`通道「${c.code || '(空)'}」编码不合法`); continue; }
    let min: bigint, max: bigint;
    try { min = cnyToCents(c.minCny); } catch { errs.push(`通道「${c.code}」最小金额未配或不合法(限额是启用的前置,Q3)`); continue; }
    try { max = cnyToCents(c.maxCny); } catch { errs.push(`通道「${c.code}」最大金额未配或不合法`); continue; }
    if (min > max) errs.push(`通道「${c.code}」最小金额大于最大金额`);
  }
  return errs;
}

/** 建单金额是否落在通道限额内。 */
export function amountWithinChannel(cents: bigint, ch: SgpayChannelCfg): boolean {
  try {
    return cents >= cnyToCents(ch.minCny) && cents <= cnyToCents(ch.maxCny);
  } catch {
    return false; // 限额不合法 = 不放行(该通道本不该处于启用态)
  }
}

// ── 合同费率(T10d,战役「对账优化」D21;台账 D-519 形态 A / D-538 口径)─────────────────
//
// 存在 `tenant.config.fiatPay.sgpay.contractFees = { [子通道 code]: { rateBps, fixedMinor } }`,
// **不放进 `channels` 数组的元素里**:配置差异比对不展开数组(`configAudit.flatten`),放进数组的话
// 改限额 / 开关也会整包变化,被押去「放松管控」审批。单独一个以 code 为键的对象,资金闸只登记它这一格。
// 页面输入「费率 %(最多两位小数)」与「每笔固定费(元)」,**换算只在服务端做一次**(本段 `parseContractFees`)。
// 下单时把当时那条子通道的这一格原样快照进订单元数据(`deposits.createSgpayOrder`),复核只读快照。

/** 一条子通道的合同费率(落库形状)。`rateBps` = 万分之几的整数(1.85% → 185);`fixedMinor` = 每笔固定费,分(十进制字符串,BigInt 语义)。 */
// 用 `type` 而不是 `interface`:它要原样进订单元数据(Prisma `InputJsonValue` 要求可索引,interface 不带隐式索引签名)。
export type ContractFeeStored = {
  rateBps: number;
  fixedMinor: string;
};

/** 页面 / 接口送来的一行(字符串原样;两格都空 = 这条子通道不配合同费率)。 */
export interface ContractFeeInput {
  code: string;
  ratePct: string;
  fixedCny: string;
}

/** 费率上限:100% = 10000 个万分点。 */
export const CONTRACT_FEE_MAX_BPS = 10_000;

const RATE_PCT_RE = /^(\d{1,3})(?:\.(\d{1,2}))?$/;
const FIXED_CNY_RE = /^(\d{1,9})(?:\.(\d{1,2}))?$/;

/** 「1.85」→ 185。格式不对(负数、三位小数、非数字)或超过 100% → `null`。 */
export function ratePctToBps(s: string): number | null {
  const m = RATE_PCT_RE.exec(s.trim());
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return bps <= CONTRACT_FEE_MAX_BPS ? bps : null;
}

/** 「0.50」→ 50n(分)。允许 0;格式不对 → `null`。 */
export function fixedCnyToMinor(s: string): bigint | null {
  const m = FIXED_CNY_RE.exec(s.trim());
  if (!m) return null;
  return BigInt(m[1]) * 100n + BigInt((m[2] ?? '').padEnd(2, '0'));
}

/** 落库的一格是否合法(读侧防呆:手改过库 / 旧形状的一格不当合同价用)。 */
function storedOk(v: unknown): v is ContractFeeStored {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return Number.isInteger(o.rateBps) && (o.rateBps as number) >= 0 && (o.rateBps as number) <= CONTRACT_FEE_MAX_BPS
    && typeof o.fixedMinor === 'string' && /^\d{1,15}$/.test(o.fixedMinor);
}

/** 读落库的 `contractFees`:只留合法的格,返回新对象(不与配置共享引用)。 */
export function readContractFees(raw: unknown): Record<string, ContractFeeStored> {
  const out: Record<string, ContractFeeStored> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [code, v] of Object.entries(raw as Record<string, unknown>)) {
    // `__proto__` 过得了编码字符集,但赋值会改原型而不是加一格 —— 跳过(它不可能是真的通道编码)。
    if (code !== '__proto__' && channelCodeOk(code) && storedOk(v)) out[code] = { rateBps: v.rateBps, fixedMinor: v.fixedMinor };
  }
  return out;
}

/** 按 code 排序后的规范 JSON —— 比较「变没变」与资金闸的有效值都用它(键序不同不算变)。 */
export function contractFeesCanonical(raw: unknown): string {
  const fees = readContractFees(raw);
  return JSON.stringify(Object.keys(fees).sort().map((code) => [code, fees[code].rateBps, fees[code].fixedMinor]));
}

/** 一格的展示值(页面回填 / 审计):185 → 「1.85」,「50」→ 「0.50」。 */
export function contractFeeDisplay(f: ContractFeeStored): { ratePct: string; fixedCny: string } {
  const pct = `${Math.floor(f.rateBps / 100)}.${String(f.rateBps % 100).padStart(2, '0')}`;
  return { ratePct: pct, fixedCny: centsToCny(BigInt(f.fixedMinor)) };
}

/** 整组的一句人话(审批摘要 / 保存提示):「alipay 1.85% + 每笔 ¥0.50;wechat 0.60% + 每笔 ¥0.00」,空 = 「未配」。 */
export function contractFeesText(raw: unknown): string {
  const fees = readContractFees(raw);
  const codes = Object.keys(fees).sort();
  if (codes.length === 0) return '未配';
  return codes.map((c) => {
    const d = contractFeeDisplay(fees[c]);
    return `${c} ${d.ratePct}% + 每笔 ¥${d.fixedCny}`;
  }).join(';');
}

/**
 * 页面输入 → 落库形状。**换算只在这里做一次。** 两格都空 = 这条子通道不配(不出现在结果里);
 * 只填一格时另一格按 0。逐项点名错误,不许只说「校验失败」。同一个 code 出现两次且费率不同 → 报错
 * (合同费率按 code 存,两行同 code 各填一个值时无法判断以谁为准)。
 */
export function parseContractFees(inputs: readonly ContractFeeInput[]): { fees: Record<string, ContractFeeStored>; errors: string[] } {
  const fees: Record<string, ContractFeeStored> = {};
  const errors: string[] = [];
  for (const row of inputs) {
    const rateS = row.ratePct.trim();
    const fixedS = row.fixedCny.trim();
    if (!rateS && !fixedS) continue;
    const label = row.code || '(空)';
    if (!channelCodeOk(row.code)) { errors.push(`通道「${label}」编码不合法,不能配合同费率`); continue; }
    const rateBps = rateS ? ratePctToBps(rateS) : 0;
    const fixed = fixedS ? fixedCnyToMinor(fixedS) : 0n;
    if (rateBps === null) { errors.push(`通道「${label}」合同费率须在 0–100% 之间、最多两位小数`); continue; }
    if (fixed === null) { errors.push(`通道「${label}」每笔固定费须 ≥ 0、最多两位小数(元)`); continue; }
    const next: ContractFeeStored = { rateBps, fixedMinor: fixed.toString() };
    const prev = fees[row.code];
    if (prev && (prev.rateBps !== next.rateBps || prev.fixedMinor !== next.fixedMinor)) {
      errors.push(`通道编码「${row.code}」出现了两次且合同费率不同,合同费率按编码存,请先合并这两行`);
      continue;
    }
    fees[row.code] = next;
  }
  return { fees, errors };
}

// ── 支付表单(两种形态,D4:按字段非空判,不按通道编码)────────────────────
export interface SgpayPayForm {
  url?: string;
  no?: string;
  payAmount?: string;
  bankCode?: string;
  bankName?: string;
  bankBranch?: string;
  cardNo?: string;
  cardName?: string;
  qrCodeUrl?: string;
}

function str(v: unknown): string | undefined {
  if (v === null || v === undefined) return undefined;
  const s = String(v).trim();
  return s ? s : undefined;
}

/** 下单返回 data → 表单字段(全部转字符串;空串视为缺席)。 */
export function payFormOf(data: Record<string, unknown>): SgpayPayForm {
  return {
    url: str(data.url), no: str(data.no), payAmount: str(data.pay_amount),
    bankCode: str(data.bankCode), bankName: str(data.bankName), bankBranch: str(data.bankBranch),
    cardNo: str(data.cardNo), cardName: str(data.cardName), qrCodeUrl: str(data.qrCodeUrl),
  };
}

/** 表单 → JSON 安全对象(剥掉 undefined 键;Prisma InputJsonValue 不收 undefined)。 */
export function payFormJson(form: SgpayPayForm): Record<string, string> {
  return Object.fromEntries(Object.entries(form).filter(([, v]) => v !== undefined)) as Record<string, string>;
}

/** 只认 https(PRD §3.7·4:SGPay 被攻破时 `javascript:`/`data:` 链接跳转即 XSS)。 */
export function isHttpsUrl(u: string | undefined): boolean {
  if (!u) return false;
  try { return new URL(u).protocol === 'https:'; } catch { return false; }
}

/**
 * 提供给玩家/渲染层前的清洗:`url`/`qrCodeUrl` 非 https 一律剥掉。
 * 文本类字段(卡号/户名/银行)走 React 文本渲染天然转义,不在此处理。
 */
export function sanitizePayForm(form: SgpayPayForm): SgpayPayForm {
  return {
    ...form,
    url: isHttpsUrl(form.url) ? form.url : undefined,
    qrCodeUrl: isHttpsUrl(form.qrCodeUrl) ? form.qrCodeUrl : undefined,
  };
}

/**
 * 一个字符串能不能被画成二维码(FP-13,2026-09-05)。
 *
 * **这不是美化,是防白屏。** `qrcode.react` 超过容量会**在渲染期 throw**
 * (v4.2.0 实测:2922 字节还好,3022 字节抛 `Data too long`),而玩家端
 * 没有任何错误边界 —— 一个超长的 `qrCodeUrl` 会让**整个充值页变空白**,
 * 而不是「二维码显示不出来」。
 *
 * 2953 是二维码在**纠错级 L、版本 40** 下的字节容量上限(`qrcode.react` 的默认级别)。
 * ⚠️ 调高 `level`(M/Q/H)容量会变小 —— 改了那个 prop 就要回来改这个数,
 * 否则这道闸会放过一批仍然会抛的值。当前两处渲染都用默认 L。
 *
 * 按**字节**算而不是字符:URL 里带中文参数时一个字符占 3 字节,按 `length`
 * 判会放过刚好超容量的那一批。
 */
export const QR_MAX_BYTES = 2953;
export function qrEncodable(value: string | undefined | null): boolean {
  if (!value) return false;
  return new TextEncoder().encode(value).length <= QR_MAX_BYTES;
}

/** qrCodeUrl 语义待确认(#18):是图片地址就 <img>,否则拿去编码成二维码。只看后缀,不做服务端探测。 */
export function looksLikeImageUrl(u: string): boolean {
  try {
    return /\.(png|jpe?g|gif|webp)$/i.test(new URL(u).pathname);
  } catch {
    return false;
  }
}

// ── 兜底轮询退避(PRD §3.5)────────────────────────────────────────────────
const POLL_BASE_MS = 2 * 60 * 1000;
const POLL_CAP_MS = 15 * 60 * 1000;

/** 上次间隔 → 下次间隔:翻倍、封顶 15 分钟。首次(无历史)= 2 分钟。 */
export function nextPollDelayMs(prevMs: number | null | undefined): number {
  if (!prevMs || prevMs < POLL_BASE_MS) return POLL_BASE_MS;
  return Math.min(prevMs * 2, POLL_CAP_MS);
}

// ── 订单状态(README §4:全部三态)─────────────────────────────────────────
export type SgpayOrderStatus = 'inprogress' | 'succeeded' | 'failed';

export function sgpayStatusOf(v: unknown): SgpayOrderStatus | null {
  return v === 'inprogress' || v === 'succeeded' || v === 'failed' ? v : null;
}

// ── 同一张单第二次到账的判定(FP-03,2026-09-04)────────────────────────────
// 「只入账一次」是幂等要求,对的;错的是**一笔金额或单号明显不同的重复到账连一行
// 记录都不留**,而我方还向 SGPay 回了 `ok`。PO 2026-09-04 裁定:同一订单号不能二次
// 付款 —— 不该发生的事真发生了,静默吞掉就等于唯一一次发现机会也没了。
// 口径住在这里(纯层)是为了能直接跑断言;写审计/告警/标 MISMATCH 在 deposits.ts。

/** 一次「钱到了」的通道侧事实:对方单号 + 实付金额。 */
export interface SgpayArrival {
  providerNo?: string;
  receivedAmount?: string;
}

/**
 * 已入账单上记着的那一次到账。
 *
 * `receivedAmount` 是 2026-09-04 起显式落库的;此前入账的单只有回调/查询快照,
 * 所以回落到 `snapshot.actual_amount`。**回落只读快照里那一个字段** ——
 * 整包快照是不可信输入,别拿它当结构化证据用。
 * 返回 null = 这张单没有留下任何到账证据,**判不了**(不是「没差异」)。
 */
export function recordedArrival(meta: Record<string, unknown> | null | undefined): SgpayArrival | null {
  const credit = (meta ?? {})['sgpayCredit'] as Record<string, unknown> | undefined;
  if (!credit || typeof credit !== 'object') return null;
  const snapshot = credit.snapshot as Record<string, unknown> | undefined;
  const arrival: SgpayArrival = {
    providerNo: str(credit.providerNo),
    receivedAmount: str(credit.receivedAmount) ?? str(snapshot?.actual_amount),
  };
  if (!arrival.providerNo && !arrival.receivedAmount) return null;
  return arrival;
}

/** 两个金额串是不是同一笔钱(`"720"` / `"720.0"` / `"720.00"` 是同一笔;解析不了就按原文比)。 */
function sameAmount(a: string, b: string): boolean {
  try {
    return cnyToCents(a) === cnyToCents(b);
  } catch {
    return a.trim() === b.trim();
  }
}

/**
 * 本次到账与已记录的那次是不是同一笔。返回**人话的差异描述**(运营要看得懂),
 * `null` = 同一笔、或缺证据判不了。
 *
 * ⚠️ 只在两边都有值时才判：一边缺值时说不出「不一样」——
 * 那会把「对方这次没给单号」误报成「有人二次付款」,而误报会让这条信号从此没人看。
 */
export function arrivalDiff(recorded: SgpayArrival | null, incoming: SgpayArrival): string | null {
  if (!recorded) return null;
  const parts: string[] = [];
  if (recorded.providerNo && incoming.providerNo && recorded.providerNo !== incoming.providerNo) {
    parts.push(`通道单号 ${recorded.providerNo} → ${incoming.providerNo}`);
  }
  if (recorded.receivedAmount && incoming.receivedAmount && !sameAmount(recorded.receivedAmount, incoming.receivedAmount)) {
    parts.push(`实付金额 ${recorded.receivedAmount} → ${incoming.receivedAmount}`);
  }
  return parts.length ? parts.join(' · ') : null;
}
