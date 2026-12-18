import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom, fnBody } from './sliceAt';
import { MEMBER_FUNDS_BATCH_MAX, parseMemberIds } from '../src/lib/memberFundsSpec';
import { FUNDS_PAGE_MAX } from '../src/lib/fundsListSpec';

// 用户列表直接显示资金(PRD 2026-10-04-user-list-funds)。客户问题 1 返工:资金要「打开列表就看到」,
// 不是点开详情才有。这里钉三件事:①列表与详情是**同一个函数**算的(不可能对不上)②取不到时不画成 $0.00
// ③列序与形态是 PO 选的那一版(资金紧跟用户名、一格恒两行)。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
/** 去掉注释行(`//` 开头与块注释),守卫不让解释性文字替代码作证。 */
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');

// ── 取哪些人 ────────────────────────────────────────────────────────────────

test('ids 解析:去空去重;一个都没有、超过上限都拒绝并说清原因', () => {
  assert.deepEqual(parseMemberIds('a, b,,a ,c'), { ok: true, ids: ['a', 'b', 'c'] });
  assert.deepEqual(parseMemberIds(''), { ok: false, error: '没有指定会员' });
  assert.deepEqual(parseMemberIds(null), { ok: false, error: '没有指定会员' });
  const many = Array.from({ length: MEMBER_FUNDS_BATCH_MAX + 1 }, (_, i) => `u${i}`).join(',');
  assert.equal(parseMemberIds(many).ok, false, '超过上限没拒');
  const max = Array.from({ length: MEMBER_FUNDS_BATCH_MAX }, (_, i) => `u${i}`).join(',');
  assert.equal(parseMemberIds(max).ok, true, '正好上限被拒了');
  // 上限必须盖得住列表一页的最大条数,否则把每页切到 100 时资金列整页取不到
  assert.ok(MEMBER_FUNDS_BATCH_MAX >= FUNDS_PAGE_MAX, '资金一次能取的人数比列表一页还少');
});

test('资金接口:按会话租户收窄 id 再算 —— 算的是收窄后的那批,不是传进来的原样', () => {
  const r = code('src/app/api/admin/users/funds/route.ts');
  assert.match(r, /adminScope\('users\.view', \{ tenantOnly: true \}\)/, '资金接口没按「查看用户」权限、或没限租户侧');
  assert.match(r, /prisma\.user\.findMany\(\{\s*where: \{ tenantId: tenant\.id, id: \{ in: parsed\.ids \} \}/, '没按本租户收窄 id');
  assert.match(r, /memberFundsByUser\(tenant, members\.map\(\(m\) => m\.id\)\)/, '算资金用的不是收窄后的那批 id');
  assert.doesNotMatch(r, /memberFundsByUser\(tenant, parsed\.ids/, '直接拿传进来的 id 去算了 —— 别家的会员也会被算');
  assert.match(r, /if \(!parsed\.ok\) return jsonError\(parsed\.error, 400\)/, '不带 id / 超上限没拒');
});

// ── 同一个函数 ──────────────────────────────────────────────────────────────

test('只有一份实现:单个会员版都调批量版', () => {
  assert.match(fnBody(read('src/lib/memberMoneyTotals.ts'), 'memberMoneyTotals(', '单个会员的钱'),
    /memberMoneyTotalsMany\(tenant, \[userId\], window\)/, '单个会员的钱另写了一份 —— 列表与详情会对不上');
  assert.match(fnBody(read('src/lib/playerStats.ts'), 'effectiveBetCents(', '单个会员的有效投注'),
    /effectiveBetCentsMany\(tenant, \[userId\], window\)/, '单个会员的有效投注另写了一份');
  const funds = read('src/lib/adminMemberFunds.ts');
  assert.match(fnBody(funds, 'memberFundsSummary(', '用户详情资金汇总'),
    /memberFundsByUser\(tenant, \[userId\], now\)/, '用户详情的资金汇总没走列表同一个函数');
  const byUser = fnBody(funds, 'memberFundsByUser(', '列表资金');
  assert.match(byUser, /memberFundsColumns\(tenant, userIds, \{ gte: new Date\(0\), lt: now \}\)/, '历史累计窗口不对');
  assert.match(byUser, /memberFundsColumns\(tenant, userIds, \{ gte: todayStartsAt, lt: now \}\)/, '今日窗口不对');
  assert.match(byUser, /tzDayStartUtc\(now, tenantTzOffsetMin\(tenant\)\)/, '「今日」没按站点时区 0 点起算');
});

test('有效投注按一批人取时,扣退款也只扣这一批', () => {
  const core = regionFrom(read('src/lib/rebateAccrual.ts'),
    'export async function aggregateDailyTurnover', 'export async function aggregateDailyVenueBuckets', '汇总内核');
  assert.match(core, /opts\.userIds \? \{ userId: \{ in: \[\.\.\.opts\.userIds\] \} \}/, '按一批人取时没限定这批人');
  const refunds = regionFrom(read('src/lib/rebateAccrual.ts'), 'export async function refundsByOriginalBetDay', '\n}\n', '退款');
  assert.match(refunds, /ANY\(\$\{\[\.\.\.userId\]\}::text\[\]\)/, '退款按一批人取时没限定这批人');
  assert.match(refunds, /r\."tenantId" = \$\{tenantId\}/, '退款查询丢了租户条件');
});

// ── 列表页 ──────────────────────────────────────────────────────────────────

const UM = 'src/app/admin/users/UsersManager.tsx';

test('列序:用户名(钉左)→ 余额 → 资金七列 → 状态 → 联系方式 → 注册时间 → 操作(钉右)', () => {
  const s = code(UM);
  const cols = s.slice(s.indexOf('const columns'), s.indexOf("title: '操作'"));
  const at = (needle: string) => {
    const i = cols.indexOf(needle);
    assert.ok(i >= 0, `列表里找不到「${needle}」`);
    return i;
  };
  const order = ["title: '用户名 / 编号'", "title: '余额'", '...FUNDS_ROWS.map((row) => ({', "title: '状态'", "title: '联系方式'", "title: '注册时间'"];
  for (let k = 1; k < order.length; k++) {
    assert.ok(at(order[k - 1]) < at(order[k]), `「${order[k - 1]}」应排在「${order[k]}」前面 —— PO 2026-10-04 选的是资金紧跟用户名`);
  }
  const userCol = regionFrom(cols, "title: '用户名 / 编号'", "title: '余额'", '用户名列');
  assert.match(userCol, /fixed: 'left' as const/, '用户名没钉左 —— 横滑到资金列时看不出这一行是谁');
  assert.match(userCol, /\{u\.vip\}/, 'VIP 没并进用户名那一格 —— VIP 列撤掉后信息就丢了');
  assert.match(s, /columnWidth: COL\.select, fixed: true,/, '复选框列没跟着钉左 —— 横滑时它会滑走、用户名却还停着');
});

test('资金格:恒两行「历 / 今」;取数中「…」、取不到「—」,绝不画成 $0.00', () => {
  const block = regionFrom(code(UM), '...FUNDS_ROWS.map((row) => ({', '    })),', '资金七列');
  assert.match(block, /cell\('历', v\?\.lifetime\[row\.key\]\)/, '上行不是历史累计');
  assert.match(block, /cell\('今', v\?\.today\[row\.key\]\)/, '下行不是今日');
  assert.match(block, /cents === undefined \? pending : fmtUsd\(cents\)/, '没取到的格子不是占位');
  assert.match(block, /const pending = funds\.status === 'loading' \? '…' : '—'/, '取数中 / 取不到的占位不对');
  assert.doesNotMatch(block, /\?\? '0'|\?\? 0n|\$0\.00/, '没取到时退成 0 了 —— 会被读成「这人没充过钱」');
});

test('资金另取:按当前页 id 取一次,丢掉过期回包;取不到要说出来并能重试', () => {
  const s = code(UM);
  const load = regionFrom(s, 'const loadFunds = useCallback(', '}, []);', '取资金');
  assert.match(load, /\/api\/admin\/users\/funds\?ids=\$\{rows\.map\(\(u\) => encodeURIComponent\(u\.id\)\)\.join\(','\)\}/, '没按当前页的 id 取');
  // 成功、失败两条路**各钉一条**:只留一处的话,另一条路上晚到的回包照样盖掉这一页(纪律 ②⁷)
  const okPath = regionFrom(load, 'const j = await fetch(', "setFunds({ status: 'ok'", '取资金 · 成功路');
  assert.match(okPath, /if \(seq !== fundsSeq\.current\) return;/, '成功路没丢掉过期回包 —— 快速翻页时上一页的数会画到这一页');
  const errPath = regionFrom(load, '} catch (e) {', "setFunds({ status: 'error'", '取资金 · 失败路');
  assert.match(errPath, /if \(seq !== fundsSeq\.current\) return;/, '失败路没丢掉过期回包 —— 上一页晚到的失败会把这一页标成「加载失败」');
  assert.match(s, /useEffect\(\(\) => \{ void loadFunds\(users\); \}, \[users, loadFunds\]\)/, '列表换了人资金没跟着重取');
  assert.match(s, /funds\.status === 'error' && \(/, '资金取不到时没有提示');
  assert.match(s, /message=\{`资金数据加载失败:\$\{funds\.error\}`\}/, '提示没说清是资金取不到');
  assert.match(s, /onClick=\{\(\) => void loadFunds\(users\)\}>重试</, '没有重试');
});

test('联系方式:只显示打码邮箱 + Telegram,恒两行;列表行里没有完整邮箱', () => {
  const s = code(UM);
  const col = regionFrom(s, "title: '联系方式'", "title: '注册时间'", '联系方式列');
  assert.match(col, /u\.emailMasked \?\? <Text type="secondary">—<\/Text>/, '邮箱那行没用打码值,或没有占位');
  assert.match(col, /u\.telegram \? `@\$\{u\.telegram\.replace\(\/\^@\/, ''\)\}` : <Text type="secondary">—<\/Text>/, 'Telegram 那行没有占位');
  assert.doesNotMatch(col, /u\.email\b/, '列表上出现了完整邮箱');
  const row = regionFrom(s, 'interface AdminUser {', '\n}\n', '列表行类型');
  assert.doesNotMatch(row, /^\s*email\??:/m, '列表行类型里有完整邮箱字段');
});

// ── 用户详情 ────────────────────────────────────────────────────────────────

test('用户详情:「概览」第一块就是资金汇总,在基本信息上面', () => {
  const d = code('src/app/admin/users/Profile360Drawer.tsx');
  const overview = regionFrom(d, "key: 'overview', label: '概览'", "key: 'profile', label: '画像与明细'", '概览页签');
  const funds = overview.indexOf('<MemberFundsSummary userId={userId} open={open} />');
  const basic = overview.indexOf('<Descriptions');
  assert.ok(funds >= 0 && basic >= 0, '概览里少了资金汇总或基本信息');
  assert.ok(funds < basic, '资金汇总排在基本信息下面 —— 1440×900 下要往下滑才看得到(PRD 2026-10-03 目标 1 当时就没做到)');
});
