import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { repoFiles } from './scanFiles';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

/**
 * **对账差错台禁止(哪怕间接)import 记账执行层**(T3 第②段,战役「对账优化」)。
 *
 * ── 为什么要有这道守卫 ──────────────────────────────────────────────────
 * 差错台(`src/lib/reconException*.ts`)只登记「哪里对不上」,**从不发钱、从不改
 * 余额、从不写分录** —— 见 `docs/flows-recon.md`「差错单生命周期」。这条判据在代码层面
 * 落实成一句更硬的话:它的 import 闭包里**不许出现任何能动账的函数**,不管是直接
 * import 还是经一个中间文件转手。
 *
 * 判据不写成「差错台文件里不许出现 `postJournal` 这个词」—— 那种记名字的规则挡不住
 * `import { postJournal as pj } from '../ledger'` 或「先转给一个中间模块,中间模块
 * 再转给 ledger.ts」这种一跳之遥的绕法。真正稳的判据是**结构**:从每个差错台文件
 * 出发,沿 import 走遍 `src/` 内部,整条闭包里不许出现记账执行层的文件
 * (`ledger.ts` / `deposits.ts` / `manualDeposit.ts` / `manualDepositRun.ts` /
 * `withdrawals.ts` / `payout*.ts`)。走法与判断「客户端组件闭包里不许有服务端专属
 * 模块」(`test/clientBundleSafety.test.ts`)同一套机器,换的只是入口集合与
 * 「不许出现的东西」。
 *
 * ⚠️ **判据只挡"能动账的函数",不挡"纯判断层"**:`ledgerSpec.ts` / `ledgerAuditSpec.ts`
 * 是无 IO 的纯函数模块(不带 `server-only`),差错台读它们的类型/纯判断不构成风险,
 * 所以不在禁止名单里 —— 名单只列**真正写库的执行层文件**,与 T3 任务卡 §6 的原文一致。
 */

/** 只跟到项目内部的模块;第三方包/内置模块由调用方自己过滤(它们不会是本地文件路径)。 */
function resolveLocal(fromFile: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith('@/')) base = join(ROOT, 'src', spec.slice(2));
  else if (spec.startsWith('./') || spec.startsWith('../')) base = resolve(dirname(join(ROOT, fromFile)), spec);
  else return null;
  for (const ext of ['.ts', '.tsx', '/index.ts', '/index.tsx']) {
    const p = `${base}${ext}`;
    if (existsSync(p)) return p.slice(ROOT.length + 1);
  }
  return existsSync(base) ? base.slice(ROOT.length + 1) : null;
}

/** 去掉行注释与块注释 —— 注释里提一句 import 语句不算真依赖(见 clientBundleSafety 的同名坑)。 */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function specsOf(src: string): string[] {
  const out: string[] = [];
  for (const m of stripComments(src).matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
  return out;
}

/** 记账执行层:真正会写库、动余额的文件。判据按**文件**,不按导出的函数名(绕不过改名/别名导入)。 */
const FORBIDDEN_EXACT = [
  'src/lib/ledger.ts',
  'src/lib/deposits.ts',
  'src/lib/manualDeposit.ts',
  'src/lib/manualDepositRun.ts',
  'src/lib/withdrawals.ts',
  // 2026-09-26 T7a:链上独立取数层同样不许(哪怕间接)import 扫链本体——它是「独立性边界」
  // (PRD §2.2.1)的另一半:扫链自己不动账,但它的游标/分趟进度/热地址筛选是取数层
  // 必须**不共用**的东西,把整个文件挡在闭包外比挡几个函数名更稳(与账本执行层同一判据)。
  'src/integrations/chainWatcher.ts',
];
/** 文件名以外的第二条白名单(2026-09-27 T8b):`*Spec.ts` 之外单独摘出的具名豁免。 */
const PAYOUT_FAMILY_EXEMPT_EXACT_NAMES = ['payoutChainCheck.ts'];
function isForbiddenLedgerFile(f: string): boolean {
  if (FORBIDDEN_EXACT.includes(f)) return true;
  const base = f.split('/').pop() ?? '';
  // 2026-09-26 T36:`payoutDisputeSpec.ts` / `payoutRetrySpec.ts` 是「无 IO、无 server-only」
  // 的纯判断层(与 ledgerSpec.ts / ledgerAuditSpec.ts 同一条豁免口径,文件头自己写明),
  // T36 补建复用 `findOrBuildSweepException`(sweepVerify.ts → tronRead.ts)时才第一次真的
  // 走到这条边——之前没有任何差错台文件的 import 闭包到得了这里,这个洞一直没被撞见过。
  // 只排除 `*Spec.ts` 命名,`payoutWatcher.ts`/`payoutProbe.ts`/`payoutStuck.ts` 等真执行层
  // (带 server-only、读写 prisma/withdrawals)不受影响,仍被挡。
  if (/Spec\.ts$/.test(base)) return false;
  // 2026-09-27 T8b:`payoutChainCheck.ts` 单独摘出——D02/D03(出款正反向核对 · 归集反向核对)
  // 的地址归一化按 D-513 明文必须走它的 `addrKey`/`treasuryKeys`,而它带的 `server-only`
  // 只是历史遗留标注,**没有 prisma 读写**(核过:import 只有 `ethers` + `@prisma/client`
  // 类型 + `./networks` + `./custody` + `./tronRead` + `payoutDisputeSpec.ts` 的类型——
  // 后三者早已在 D01 段的 BFS 里被走过、证明干净,`payoutDisputeSpec.ts` 本身也已被
  // `*Spec.ts` 那条豁免)。它读的是调用方传入的 `Tenant` 对象与链上 RPC 响应,不碰
  // `withdrawals.ts` 的任何函数——真正会写库/发钱的仍然是 `payoutWatcher.ts`/`payoutProbe.ts`/
  // `payoutStuck.ts`/`withdrawals.ts` 自己,这几个继续被挡。
  if (PAYOUT_FAMILY_EXEMPT_EXACT_NAMES.includes(base)) return false;
  return /^payout.*\.ts$/i.test(base); // payout*.ts(不限目录:src/lib 与 src/integrations 都有)
}

/**
 * 从若干入口出发走遍 `src/` 内部的引用闭包,命中 `isForbidden` 即记一条**完整引用链**,
 * 命中的节点不再往下展开(记录到即可,不必继续走它自己的依赖)。
 */
function walkForbiddenFiles(entries: string[], isForbidden: (resolvedFile: string) => boolean) {
  const bad: string[] = [];
  let visited = 0;
  for (const entry of entries) {
    const seen = new Map<string, string[]>([[entry, [entry]]]);
    const queue = [entry];
    while (queue.length) {
      const cur = queue.shift()!;
      const path = seen.get(cur)!;
      visited++;
      for (const spec of specsOf(read(cur))) {
        const next = resolveLocal(cur, spec);
        if (!next) continue; // 第三方包/内置模块:不会是本地的记账执行层文件
        if (isForbidden(next)) { bad.push(`${[...path, next].join(' → ')}`); continue; }
        if (seen.has(next)) continue;
        seen.set(next, [...path, next]);
        queue.push(next);
      }
    }
  }
  return { bad, visited };
}

// ── 正控:先证明 BFS 真的挡得住「直接」与「间接」两种形态 ───────────────────
// 用真实磁盘上的两个小夹具(`test/fixtures/reconImportGuardPositive/`,不是业务代码)
// 跑同一套 walkForbiddenFiles,而不是造一个内存里的假图 —— 这样正控测的是
// **这道守卫实际会用的那套 resolveLocal/specsOf 机器**,不是另一套逻辑的复述。
test('正控:守卫挡得住「直接 import 记账执行层」', () => {
  const { bad } = walkForbiddenFiles(
    ['test/fixtures/reconImportGuardPositive/directEntry.ts'],
    isForbiddenLedgerFile,
  );
  assert.ok(bad.some((b) => b.endsWith('src/lib/ledger.ts')),
    `正控夹具直接 import 了 ledger.ts,守卫应该抓到而没抓到:${JSON.stringify(bad)}`);
});

test('正控:守卫挡得住「隔一层文件的间接 import」(不是只会 grep 直接 import)', () => {
  const { bad, visited } = walkForbiddenFiles(
    ['test/fixtures/reconImportGuardPositive/indirectEntry.ts'],
    isForbiddenLedgerFile,
  );
  // 前置断言:这条正控至少要走两跳(entry → mid → ledger.ts),走不开的话下面的判断没有意义
  assert.ok(visited >= 2, `正控夹具的 BFS 没走开(只访问了 ${visited} 个节点)`);
  assert.ok(bad.some((b) => b.includes('indirectEntry.ts') && b.includes('mid.ts') && b.endsWith('src/lib/ledger.ts')),
    `正控夹具经 mid.ts 间接 import 了 ledger.ts,守卫应该抓到完整链路而没抓到:${JSON.stringify(bad)}`);
});

// ── 真正的守卫:对账差错台的真实文件 ─────────────────────────────────────
// 2026-09-25 T5 第②段:结算导入(流水文件核对)改只读核对后,扫描面同批扩到
// `src/lib/reconStatement*.ts`(判定纯层 + 服务层)与它的路由 —— 同一条判据
// 「只登记、从不动账」对这条新路径一样成立,不给它开后门。
// 2026-09-26 T6ab 第②段:数据接入层证据读写层(`reconEvidence*.ts`)与规则登记表
// (`reconRuleRegistry.ts`)同批加入——它们只写六张证据/健康表,同样不许(哪怕间接)
// import 记账执行层。
// 2026-09-26 T36:三类存量差错自动补建(`reconStockBackfill*.ts`)同批加入——补建只写
// `ReconException`(经 `openOrRecur` / `findOrBuildSweepException`),同样不许(哪怕间接)
// import 记账执行层;文件名不带 `reconException`/`reconStatement`/`reconEvidence` 前缀,
// 正则扫不到,显式列出。
// 2026-09-26 T7a:链上独立取数(`chainEvidence*.ts` 的判定纯层 + IO 层 + 通道能力声明
// `reconChannelCapability.ts`)同批加入——取数层只写 `ReconObservation`/`ReconRun`/
// `ReconSourceHealth`/`ReconSourceDaily`(经 `reconEvidence.ts` 的写入口),同样不许
// (哪怕间接)import 记账执行层,也不许 import 扫链本体(见上面 `FORBIDDEN_EXACT` 那条)。
// 2026-09-27 T7e:EVM 同源取数的 IO 层(`chainEvidenceEvm.ts`)与两族共用的小件
// (`chainEvidenceShared.ts`)文件名都以 `chainEvidence` 开头,被同一条正则自动纳入扫描面,
// 不需要新增条目;它们 import 的中立文件 `evmBlockTime.ts`(D-494①,从 `payoutProbe.ts`
// 抽出的「按时间戳二分找块」)在 BFS 里作为下游节点被顺带走到,同样受这道闸约束。
// 2026-09-27 T8a 第②段:加密充值链上勾对(D01)与三方闭合(D20)的判定纯层
// (`cryptoReconSpec.ts`)与 IO 层(`cryptoRecon.ts`)同批加入——它只读 `ReconObservation`/
// `DepositOrder`/`JournalEntry`/`SweepRecord` 原始表判定,建单走 `openOrRecur`,同样不许
// (哪怕间接)import 记账执行层。文件名不带上面任何一个前缀,正则扫不到,显式列出。
// 2026-09-27 T8a 第③段:熔断记录的放行 / 重跑(`reconCircuitBreakActions.ts` 与它的纯层
// `reconCircuitBreakSpec.ts`)同批加入——放行只是"这一轮不看门槛逐笔建单",重跑只是"重新
// 跑一遍取数层 + D01 判定",两个动作都不碰账本,同样不许(哪怕间接)import 记账执行层。
const RECON_ENTRIES = [
  ...repoFiles(/^src\/lib\/reconException.*\.ts$/),
  ...repoFiles(/^src\/lib\/reconStatement.*\.ts$/),
  ...repoFiles(/^src\/lib\/reconEvidence.*\.ts$/),
  ...repoFiles(/^src\/lib\/reconStockBackfill.*\.ts$/),
  ...repoFiles(/^src\/lib\/chainEvidence.*\.ts$/),
  'src/lib/reconRuleRegistry.ts',
  'src/lib/reconChannelCapability.ts',
  'src/app/api/admin/settlements/route.ts',
  'src/lib/cryptoReconSpec.ts',
  'src/lib/cryptoRecon.ts',
  'src/lib/reconCircuitBreakSpec.ts',
  'src/lib/reconCircuitBreakActions.ts',
  // 2026-09-27 T10a:法币逐笔复核(D05)与法币三方闭合(D20)的判定纯层 / IO 层 / 通道适配器同批加入——
  // 它只查单(过请求层间隔闸)、读 `DepositOrder`/`JournalEntry`/`ReconObservation` 原始表判定,建单走
  // `openOrRecur`,同样不许(哪怕间接)import 记账执行层。查单那一半经 `fiatPay.ts`(读凭据)与
  // `sgpay.ts`(请求层),两者都不 import 入账函数——BFS 走到它们会一并验证。
  'src/lib/fiatReconSpec.ts',
  'src/lib/fiatRecon.ts',
  'src/lib/fiatChannelAdapter.ts',
  'src/lib/fiatAdapters/sgpay.ts',
  'src/lib/fiatAdapters/sgpayQuery.ts',
  // 2026-09-27 T10c:法币余额粗核(D06)的判定纯层 / IO 层 —— 只查余额(过同一道间隔闸)、读订单与快照
  // 判定,写快照 / 结论行 / 来源健康表,建单走 `openOrRecur`,同样不许(哪怕间接)import 记账执行层。
  'src/lib/fiatBalanceSpec.ts',
  'src/lib/fiatBalanceRecon.ts',
  // 2026-09-28 T10b:法币「金额不符」唯一出口 —— 打标 / 审计 / 建差错单(D05)。它被 `deposits.ts` 在入账提交后调用,
  // 反方向**不许**(哪怕间接)import 回记账执行层:建单只写差错单,从不动账。补建(`reconStockBackfill.ts`)经它建单,
  // 本来就会被 BFS 走到;显式列出是为了它的扫描不依赖补建那条边还在。
  'src/lib/fiatMismatch.ts',
  // 2026-09-28 T10e:商户出金登记的口径纯层与服务层 —— D06 IO 层(读窗口内已生效登记合计)与差错台
  // (晚登记一人关单)都 import 服务层,所以它自己也不许(哪怕间接)连到记账执行层,也不许 import 审批内核
  // (审批内核的闭包会连到提现 / 人工入账执行层)。提交审批的桥接文件 `merchantWithdrawalRegister.ts` 不在这里
  // (与 `reconCloseReview.ts` 同理:它就是专门接审批内核的那一层)。
  'src/lib/merchantWithdrawalSpec.ts',
  'src/lib/merchantWithdrawals.ts',
  // 2026-09-28 T9c 第②段:对账历史回补的纯层 / 服务层(执行器)与接口 —— 只经判定函数写结论行 / 差错单、只写回补任务表
  // 与审计,同样不许(哪怕间接)import 记账执行层。文件名不带上面任何一个前缀,显式列出。
  'src/lib/reconBackfillSpec.ts',
  'src/lib/reconBackfill.ts',
  'src/app/api/admin/reconciliation/backfill/route.ts',
];

test('前置断言:对账差错台 + 结算导入只读核对的扫描面还在(扫不到东西的「绿」没有意义)', () => {
  assert.ok(RECON_ENTRIES.length >= 5, `只扫到 ${RECON_ENTRIES.length} 个文件`);
});

test('**对账差错台 / 结算导入只读核对不许(哪怕间接)import 记账执行层** —— 只登记、从不动账', () => {
  const { bad, visited } = walkForbiddenFiles(RECON_ENTRIES, isForbiddenLedgerFile);
  assert.ok(visited > RECON_ENTRIES.length, `依赖图没走开(只访问了 ${visited} 个节点)—— 解析式大概失效了`);
  assert.deepEqual(bad, [],
    '对账差错台的 import 闭包里出现了记账执行层文件 —— 差错单不许有能动账的路径:\n  '
    + bad.join('\n  ')
    + '\n修法:凭据核对只许读原始表(`tx.depositOrder` / `tx.transaction` / `tx.reconMatch` 等),'
    + '\n不许经 deposits.ts / withdrawals.ts / manualDeposit*.ts / ledger.ts / payout*.ts / chainWatcher.ts 里的任何函数。');
});
