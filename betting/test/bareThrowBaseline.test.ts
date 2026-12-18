import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanBareThrows, scanRaw, scopeFiles } from '../scripts/scan-bare-throw.mjs';

/** 扫描器是 .mjs(要能 `node scripts/scan-bare-throw.mjs` 独立跑),这里给它一份类型。 */
type Entry = { file: string; line: number; chinese: boolean; text: string };
type ScanResult = { entries: Entry[]; byFile: Record<string, number>; total: number; chinese: number };

/**
 * 基线锁 · 裸 `throw new Error(...)`(形态册 D3 静默失败)
 *
 * 战役 `docs/campaigns/2026-09-07-按形态扫全仓/` T08(裁决 D-60)。
 * 分诊与冻结说明:`docs/inventory/audit-2026-09-07-D3裸抛错-分诊.md`。
 *
 * ── 它守什么 ──────────────────────────────────────────────────────────
 * 业务拒绝抛裸 `Error` 时,接口层当成未预期异常 → 运营看到
 * HTTP 500 +「服务器错误,请稍后重试」,真实原因被吞掉;附带把监控面的
 * 服务器错误率灌进一批正常拒绝,真故障被淹在里面。
 * 正确写法:继承 `src/lib/domainError.ts`,参照 `src/lib/rebateClaim.ts` 的 `RebateClaimError`。
 *
 * ── 为什么是「棘轮」不是「天花板」(裁决 D-61)─────────────────────────
 * 存量 116 条**这一轮一条都不动**(T08 范围)。逐条要判「这条消息写给谁看」,
 * 是产品判断不是机械替换,一次性全改会把内部诊断语原样喷给运营(roadmap 已论证)。
 *
 * 断言是 **`===` 不是 `<=`**:涨了红,**降了也红**(提示把基线改成新值)。
 * 写成 `<=` 的话,批二把存量清到 100 之后守卫仍放行 117 —— 留下 17 条的松弛空间,
 * 而这种空间会被悄悄用掉。严格相等让基线**永远等于真实,且只能往下走**。
 * 先例:本仓库原来的 `docsTooling`(2026-09-24 随功能清单 Excel 一起删除)就是「xlsx 与 ROWS 不一致就红」这个形状。
 *
 * ── 为什么必须是机器判据 ───────────────────────────────────────────────
 * roadmap 写着「增量已由 `.claude/rules/admin-design.md`「反馈」节挡住」,
 * 并记 2026-09-05 实测 111 条。2026-09-07 实测 **117**(同一条命令)——
 * 两天涨 6 条,而**没有任何东西会响**。挡它的是一条纪律,纪律没挡住。
 * 指挥官协议 §6:同一形态第二次出现 → 升级成机器判据,不许再写一条纪律。
 *
 * ── 锁的是 code 口径,不是 raw ─────────────────────────────────────────
 * `raw` = 朴素 grep(roadmap 那条命令),**会把注释也数进去**;
 * `code` = 跳过注释与字符串、跨行语句算一条、中文看整条语句。
 * 只锁 code:一条提到 `throw new Error(` 的注释就能让 raw 红,
 * 而**红在正确的代码上比不扫更糟,它会被人关掉**(change-discipline 记在案)。
 * 两个口径的差在分诊清单里逐条对过账(raw 117 = code 116 + 1 条注释)。
 */

/** 冻结基线 · 2026-09-07 实测(工作树)· code 口径 · 扫描面 `src/lib/**\/*.ts` */
const BASELINE_TOTAL = 111; // 2026-10-12 +1:pushVoid.ts 订阅者内找不到触发交易(内部不变量,分诊件 §7)。原注: 2026-09-22 −2:approvalActions.ts 的 notification.broadcast / announcement.edit 两个执行器随「审批闸瘦身」整段删除,连同各自的一条裸抛错一起没了。原注: 2026-09-20 −4:亚洲版首页的厂商图上传实机撞到 —— `gameImage.ts` 的四条(格式 / 体积 / 空文件 / 没带文件,都是中文、写给运营看的校验拒绝)改抛 `ImageUploadError extends DomainError`,运营终于看得到「图片过大,限制 600KB 以内」而不是「服务器错误」。原注: 2026-09-19 −4:T19 —— bonus.ts 的两个死函数(grantBonusInTx / grantLockedBonusInTx)连同它们的 2 条裸抛错一起删除,cancelGrant 的 2 条改成 BonusCancelError(DomainError 子类)。原注: 2026-09-10 +1:reporting.ts(主键)· 2026-09-15 +2:T06 退役日判定(登记见分诊件 §7)· 2026-09-17 −1:旧逐局返佣订阅者整段删除(PRD 2026-09-17-referral-turnover-commission),它的「读不到 roundId」那条随之消失 · 2026-09-18 +1:订阅者注册闸「订阅 bet.settled 必须声明收不收彩票逐注事件」(战役「六合彩结算吞吐」T03,登记见分诊件 §7) · 2026-09-18 +1:待审标记的测试注入点 `_setReviewMarkFaultForTest`(战役「风控与审计整改」T06,登记见分诊件 §7)
const BASELINE_CHINESE = 93; // 2026-10-12 +1:同上(中文消息)。原注: 2026-09-22 −1:同上(两条里有一条是中文消息)。原注: 2026-09-20 −4:同上(四条都是中文消息)。原注: 2026-09-19 −4:T19,同上(四条都是中文消息)。原注: 2026-09-17 −1:同上(那条是中文消息)· 2026-09-18 +1:T06 测试注入点(中文消息)

/**
 * 逐文件冻结值。**总数之外还要锁逐文件**:只锁总数的话,
 * 「A 文件删一条、B 文件加一条」会静默通过 —— 而那正是增量。
 */
const BASELINE_BY_FILE: Record<string, number> = {
  'src/lib/adminLlmView.ts': 1,
  'src/lib/adminRoundDetail.ts': 1,
  'src/lib/adminRoundList.ts': 1,
  'src/lib/adminScope.ts': 2,
  'src/lib/adminSession.ts': 2,
  'src/lib/approvalActions.ts': 1,
  'src/lib/auth.ts': 2,
  'src/lib/betResultSchemas.ts': 1,
  'src/lib/campaigns.ts': 1,
  'src/lib/centralRecon.ts': 1,
  'src/lib/cryptogameOrders.ts': 1,
  'src/lib/cryptogameRecon.ts': 1,
  'src/lib/cryptogameSettlement.ts': 12,
  'src/lib/custody.ts': 8,
  'src/lib/elitehubzOrders.ts': 1,
  'src/lib/emailVerify.ts': 1,
  'src/lib/eventTypes.ts': 1,
  'src/lib/ledger.ts': 1,
  'src/lib/llm/config.ts': 1,
  'src/lib/llm/period.ts': 1,
  'src/lib/llm/redact.ts': 1,
  'src/lib/mailer.ts': 4,
  'src/lib/money.ts': 3,
  'src/lib/outboundUrl.ts': 2,
  'src/lib/passwordReset.ts': 1,
  'src/lib/playerNo.ts': 1,
  'src/lib/profileEngine.ts': 1,
  'src/lib/promoDispatch.ts': 6, // 2026-09-18 +1:注册闸的彩票逐注声明(T03,分诊件 §7)
  'src/lib/promoRules.ts': 1,
  'src/lib/promoSubscribers.ts': 1, // 2026-09-15 +1:T06 退役日判定(登记见分诊件 §7)· 2026-09-17 −1:旧逐局返佣订阅者删除
  'src/lib/promoExecutor.ts': 1, // 2026-09-15 T06 退役日判定(登记见分诊件 §7)
  'src/lib/providerConsole.ts': 5,
  'src/lib/providerIntegration.ts': 7,
  'src/lib/providerIntegrationSpec.ts': 2,
  'src/lib/providerRoundsSql.ts': 1,
  'src/lib/providerTxnNet.ts': 1,
  'src/lib/pushVoid.ts': 1, // 2026-10-12 和局退本认定:找不到触发交易(登记见分诊件 §7)
  'src/lib/rates.ts': 2,
  'src/lib/rebateAccrual.ts': 1,
  'src/lib/reporting.ts': 1,
  'src/lib/rewards.ts': 3,
  'src/lib/risk.ts': 1,
  'src/lib/roundReversal.ts': 1,
  'src/lib/secretBox.ts': 3,
  'src/lib/secretBoxSpec.ts': 1,
  'src/lib/sgpaySpec.ts': 4,
  'src/lib/solvency.ts': 9,
  'src/lib/supportIntegration.ts': 1,
  'src/lib/sweepByChainSpec.ts': 1,
  'src/lib/tenant.ts': 1,
  'src/lib/tenantCache.ts': 1,
  'src/lib/tronRead.ts': 1,};

const files: string[] = scopeFiles();
const res: ScanResult = scanBareThrows(files);

const show = (es: Entry[]) => es.map((e) => `  ${e.file}:${e.line}  ${e.text}`).join('\n');
/**
 * 失败信息里必须齐的三件(裁决 D-61):①涨在哪几行 ②改法 ③为什么。
 * 只说「涨了」的守卫是路障,撞上的人会直接改基线数字放行 ——
 * 「红在正确的代码上比不扫更糟,它会被人关掉」讲的就是这个机制。
 * ① 由各条断言自己拼(它们才知道涨在哪),②③ 是这里这两段。
 */
const FIX = `【改法】继承 src/lib/domainError.ts。已在跑的子类照抄任一个:
  src/lib/betGate.ts:5      BetGateError
  src/lib/bonus.ts:33       BonusCancelError
  src/lib/approvals.ts:23   ApprovalError
若确属「不该发生的内部不变量」而非业务拒绝(如「已鉴权却取不到租户」),
裸 Error + 500 才是对的 —— 去 docs/inventory/audit-2026-09-07-D3裸抛错-分诊.md
登记理由,并同批把本文件的基线改成新值。`;

const WHY = `【为什么】裸抛错会让运营看到 HTTP 500 +「服务器错误,请稍后重试」而不是真实原因
(src/lib/api.ts:76 只放行 DomainError,:83 是兜底的 500),
并把监控面的服务器错误率灌满 —— 真故障被这批正常拒绝淹掉。`;

/** 清理方向的提示:降了也要红,但要说清「你清了几条、基线改成多少」。 */
const cleaned = (what: string, base: number, now: number) =>
  `${what}从 ${base} 降到 ${now} —— 你清理了 ${base - now} 条,把本文件的基线改成 ${now}(棘轮只能往下走)。\n`
  + `若这是误删而非清理,先确认那几条是真的改成 DomainError 了,而不是整段被删掉。`;

test('裸抛错基线锁 ① 扫描面没塌(前置断言)', () => {
  // 扫描面塌了的话,下面三条会**全部变绿** —— 这条挡的就是那种空转。
  assert.ok(files.length >= 300, `src/lib 只扫到 ${files.length} 个文件,扫描面塌了`);
  assert.ok(res.total > 0, '一条裸抛错都没扫到 —— 扫描器坏了,不是存量清完了');
  // 新增未 add 的文件必须在扫描面里(2026-08-05:按 git ls-files 取集合的守卫对新代码全瞎)
  const untrackedSeen = scopeFiles().length >= Object.keys(BASELINE_BY_FILE).length;
  assert.ok(untrackedSeen, '扫描面比基线登记的文件还少');
});

test('裸抛错基线锁 ② 总数必须等于冻结基线(棘轮:涨了红,降了也红)', () => {
  if (res.total === BASELINE_TOTAL) return;
  const msg = res.total > BASELINE_TOTAL
    ? `src/lib 裸 throw new Error 从 ${BASELINE_TOTAL} 涨到 ${res.total}(+${res.total - BASELINE_TOTAL})。\n`
      + `涨在这些文件里(逐条 文件:行 见 ③):\n${
        Object.entries(res.byFile)
          .filter(([f, n]) => n > (BASELINE_BY_FILE[f] ?? 0))
          .map(([f, n]) => `  ${f}  冻结 ${BASELINE_BY_FILE[f] ?? 0} → 现在 ${n}`)
          .join('\n')}\n${FIX}\n${WHY}`
    : cleaned('src/lib 裸 throw new Error 总数', BASELINE_TOTAL, res.total);
  assert.fail(msg);
});

test('裸抛错基线锁 ③ 逐文件必须等于冻结值(棘轮 · 含新文件与清空的文件)', () => {
  const keys = [...new Set([...Object.keys(BASELINE_BY_FILE), ...Object.keys(res.byFile)])].sort();
  const grown: string[] = [];
  const shrunk: string[] = [];
  for (const f of keys) {
    const base = BASELINE_BY_FILE[f] ?? 0;
    const now = res.byFile[f] ?? 0;
    if (now === base) continue;
    const head = `  ${f}  冻结 ${base} → 现在 ${now}${base === 0 ? '(基线里没有这个文件)' : ''}`;
    if (now > base) grown.push(`${head}\n${show(res.entries.filter((e) => e.file === f))}`);
    else shrunk.push(head);
  }
  if (!grown.length && !shrunk.length) return;
  const parts: string[] = [];
  if (grown.length) parts.push(`这些文件的裸抛错变多了:\n${grown.join('\n')}\n${FIX}\n${WHY}`);
  if (shrunk.length) {
    parts.push(`这些文件的裸抛错变少了 —— 清理了就把基线表改成新值(棘轮只能往下走):\n${shrunk.join('\n')}`);
  }
  parts.push('（若只是文件改名而条数没变,把基线表里那一行的键改成新名字,并在提交信息里说明。）');
  assert.fail(parts.join('\n'));
});

test('裸抛错基线锁 ④ 中文消息数必须等于冻结基线(棘轮)', () => {
  // 中文消息 = 写给人看的,最可能是被 500 吞掉的那种业务拒绝;单独锁一条。
  if (res.chinese === BASELINE_CHINESE) return;
  const msg = res.chinese > BASELINE_CHINESE
    ? `中文裸抛错从 ${BASELINE_CHINESE} 涨到 ${res.chinese}(+${res.chinese - BASELINE_CHINESE})。\n${
        show(res.entries.filter((e) => e.chinese && (res.byFile[e.file] ?? 0) > (BASELINE_BY_FILE[e.file] ?? 0)))}\n${FIX}\n${WHY}`
    : cleaned('中文裸抛错', BASELINE_CHINESE, res.chinese);
  assert.fail(msg);
});

test('裸抛错基线锁 ⑤ raw 与 code 两个口径的差要对得上账', () => {
  // 这条不是门槛,是**用另一个原理算出来的事实**:raw 是朴素 grep(会数注释),
  // code 是解析结果。两者只差「注释里提到它」的那几条。差额一旦变大,
  // 说明解析器开始吃掉真语句了 —— 而那会让上面四条**静默变松**。
  const raw: { total: number; chinese: number } = scanRaw(files);
  assert.ok(
    raw.total - res.total >= 0 && raw.total - res.total <= 3,
    `raw(${raw.total})与 code(${res.total})差 ${raw.total - res.total},超出预期(2026-09-07 冻结时为 1,即 src/lib/launchFailureSpec.ts 的注释)。`
      + '解析器可能开始漏掉真语句了,先查它再改基线。',
  );
});
