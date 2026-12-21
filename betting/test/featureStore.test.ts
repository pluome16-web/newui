import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { METRIC_KEYS, METRIC_META } from '../src/lib/profileMetricDefs';
import { leakageCheck, csvHeader, approximatedFeatures, csvCell } from '../src/lib/featuresExport';
import { serializeMetrics, snapshotMetricKeys, hasAnyData } from '../src/lib/profileSnapshot';

// 特征库(地基批 4)· 守卫。

test('**血缘为 events 的指标必须受数据边界约束** —— 它的底表会被删,别的不会', () => {
  const evented = METRIC_KEYS.filter((k) => METRIC_META[k].source === 'events');
  assert.ok(evented.length > 0, '守卫扫错了:一个 events 档指标都没有');
  const src = readFileSync(join(__dirname, '..', 'src/lib/profileMetrics.ts'), 'utf8');
  for (const k of evented) {
    // 判据是「这个指标在走边界判定的那个分支里」,不是「文件里出现过它」——
    // 后者在注册表 import 里就成立(纪律 ②ˣ)。
    // 切**整个 events 取数分支**(从它的准入判断到下一个分支),而不是在
    // `withinDataBoundary` 附近取一个固定长度的窗口 —— 窗口取多大是猜的,
    // 分支一长就切不到,守卫会红在自己身上(本条第一版就是这么写的)。
    const from = src.indexOf("if (has('loginCount')");
    assert.ok(from > 0, '守卫扫错了:没找到行为特征的取数分支');
    const seg = src.slice(from, src.indexOf("if (has('activeDays')", from));
    assert.ok(seg.includes('withinDataBoundary'), '行为特征分支里没有边界判定');
    assert.ok(seg.includes(`'${k}'`),
      `${k} 是 events 档但不在边界判定的取数分支里 —— 保留期外的窗口会被数成 0`);
  }
});

test('注册表:每个指标都声明了血缘与可回算性 —— 加指标漏声明当场红', () => {
  for (const k of METRIC_KEYS) {
    const m = METRIC_META[k];
    // `events`(2026-08-04 事件仓一期)是唯一一档**底表会被删**的血缘:
    // 事件流的 telemetry 行超过保留期会被归档,所以它的指标必须过数据边界判定
    // (`eventFeatureSpec`),否则删掉的区间会被数成 0。下面单独有一条钉住这件事。
    assert.ok(['ledger', 'orders', 'bets', 'bonus', 'users', 'events'].includes(m.source), `${k} 的 source 不合法`);
    assert.equal(typeof m.pointInTimeRecomputable, 'boolean', `${k} 没声明可回算性`);
  }
});

test('不可回算的特征必须被显式列出(否则历史行里的近似值会被当事实)', () => {
  // 当前只有市场分层:User.country 是现值,没有历史版本。
  assert.deepEqual(approximatedFeatures(), ['geoTier']);
});

test('无数据序列化成 null,**不是 0、不是缺键**(训练集污染的根源)', () => {
  // E2E 里那条断言起初是恒真的(没有 null 时 `every` 天然通过),把 noData 改成 0
  // 照样绿 —— 判定必须钉在纯函数上(2026-08-02 证伪实测)。
  const out = serializeMetrics((k) => (k === 'netDeposit:lifetime' ? { v: 12345n } : { noData: true }));
  assert.equal(out['netDeposit:lifetime'], '12345', '金额要序列化成十进制字符串');
  assert.equal(out['recencyDays:lifetime'], null, '无数据必须是 null');
  assert.notEqual(out['recencyDays:lifetime'], 0, '无数据写成 0 = 「从没下过注」变成「距上次下注 0 天」,语义正好相反');
  // 键必须齐全:缺键的话读侧分不出「这一版没有这个指标」和「这个人没有数据」
  for (const k of snapshotMetricKeys()) assert.ok(k in out, `缺键 ${k}`);
  assert.equal(hasAnyData(out), true);
  assert.equal(hasAnyData(serializeMetrics(() => ({ noData: true }))), false, '全无数据的用户不该写快照行');
});

test('数据泄漏闸:特征日必须严格早于标签窗口起点', () => {
  const d = (s: string) => new Date(`${s}T00:00:00Z`);
  assert.equal(leakageCheck(d('2026-06-01'), d('2026-06-02')).ok, true);
  // 同一天 = 泄漏:特征里已经含有标签期第一天的信息
  const same = leakageCheck(d('2026-06-01'), d('2026-06-01'));
  assert.equal(same.ok, false);
  assert.match(same.ok === false ? same.reason : '', /数据泄漏/);
  // 特征日在标签之后更是泄漏
  assert.equal(leakageCheck(d('2026-06-10'), d('2026-06-02')).ok, false);
  assert.equal(leakageCheck(new Date('nope'), d('2026-06-02')).ok, false);
});

test('泄漏闸接在导出口上,且在查库之前 —— 不能只是个没人调的纯函数(②⁗)', () => {
  const src = readFileSync('scripts/features-export.ts', 'utf8');
  const gate = src.indexOf('leakageCheck(');
  const query = src.indexOf('prisma.tenant.findUnique');
  assert.ok(gate > 0, '导出脚本没调泄漏闸');
  assert.ok(gate < query, '泄漏闸在查库之后 —— 参数不对就不该开始查,更不该产出一个看起来能用的文件');
  assert.match(src, /if \(!check\.ok\) throw new Error\(check\.reason\)/, '闸判了但没拦');
});

test('CSV 列头覆盖注册表全部 (指标, 窗口) 组合,且列序不随配置变', () => {
  const h = csvHeader();
  for (const k of METRIC_KEYS) for (const w of METRIC_META[k].windows) {
    assert.ok(h.includes(`${k}:${w}`), `列头缺 ${k}:${w}`);
  }
  assert.equal(h[0], 'tenantId');
  assert.equal(h[h.length - 1], 'label');
  // 同一份注册表跑两次必须完全一致(列序漂移会让历史导出对不上)
  assert.deepEqual(csvHeader(), h);
});

test('CSV 转义:逗号/引号/换行不会把一行撕成两行', () => {
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell(0), '0'); // 0 是有效值,不能被当成空
});

test('缺失值在导出里留空,**不补 0**(0 与无数据是两回事)', () => {
  const src = readFileSync('scripts/features-export.ts', 'utf8');
  assert.match(src, /csvCell\(m\[col\] \?\? null\)/, '缺失值没有留空');
  assert.doesNotMatch(src, /m\[col\] \?\? 0/, '把无数据补成了 0 —— 训练集污染,且事后无法还原');
});

test('快照存全量组合,不是"当前配置引用到的那些"', () => {
  const refresh = readFileSync('src/lib/profileRefresh.ts', 'utf8');
  assert.match(refresh, /allMetricRefs\(\)/, '刷新只算了配置引用到的指标 —— 特征集合会随配置漂移,历史行不可比');
  const snap = readFileSync('src/lib/profileSnapshot.ts', 'utf8');
  assert.match(snap, /export const METRICS_VERSION/, '快照没有口径版本 —— 口径变了而数字没有标记,是训练集最隐蔽的污染');
});

test('快照批量写:不逐行 upsert、也不用 raw 传时间戳(两条都踩过)', () => {
  const src = readFileSync('src/lib/profileSnapshot.ts', 'utf8');
  // ① 逐行 upsert × 全量用户 × 每 6 小时 = 隔壁文件注释明写过的那种拖垮任务的形态
  assert.doesNotMatch(src, /prisma\.profileSnapshot\.upsert\(/, '退回了逐行 upsert');
  assert.match(src, /prisma\.profileSnapshot\.createMany\(/, '没有批量写');
  // ② raw 里传 Date 会把 day 整体偏时区:行"写成功"但按 day 查不到(自审查实测)
  assert.doesNotMatch(src, /\$executeRaw[\s\S]{0,400}ProfileSnapshot/, 'raw 传时间戳 —— day 会偏时区,行写进去却查不到');
  // ③ 删+写必须同事务,否则崩在中间会留下"删了没写回"
  assert.match(src, /prisma\.\$transaction\(\[[\s\S]{0,300}deleteMany[\s\S]{0,300}createMany/, '删与写不在同一个事务里');
});

test('快照写失败必须计数,不能静默吞掉', () => {
  const src = readFileSync('src/lib/profileRefresh.ts', 'utf8');
  assert.doesNotMatch(src, /writeSnapshots\([^)]*\)\.catch\(/, '.catch 吞掉 = 一行没写也看起来正常');
  assert.match(src, /snapshotErrors \+= 1/, '失败没有计数');
});

test('asOf 上界真的加在了 lifetime 查询上(不是只改了窗口起点)', () => {
  const src = readFileSync('src/lib/profileMetrics.ts', 'utf8');
  // 账本累计、奖金、投注三处 lifetime 口径都必须有上界,否则「回算 30 天前」
  // 会拿到今天的累计数 —— 那不是历史,是给历史贴了个日期。
  // 2026-08-11:时间边界统一补了 `::timestamptz AT TIME ZONE 'UTC'`(裸绑 JS Date 会被
  // 按会话时区平移 8 小时)。这条守卫钉的是**有没有上界**,不是那段字面量长什么样,
  // 所以把 cast 写成可选 —— 但上界本身仍然必须在。
  const CAST = "(?:::timestamptz AT TIME ZONE 'UTC')?";
  assert.match(src, new RegExp(`AND j\\."createdAt" < \\$\\{asOf\\}${CAST}`), '账本累计没有时点上界');
  assert.match(src, new RegExp(`FROM bets WHERE t < \\$\\{now\\}${CAST} GROUP BY uid`), '投注活动没有时点上界');
  // 2026-12-20 X3:奖金完成率查询给 BonusGrant 补了别名 `g`(共享行判定 `LOCKED_GRANT_ROWS` 要求别名 g),
  // 上界写成 `AND g."createdAt" < ${now}`。原判定只认不带别名的 `AND "createdAt"`,上界明明在却红 ——
  // 那是字面量形状变了,不是上界没了;所以别名写成可选,**上界本身仍然必须在**。
  assert.match(src, new RegExp(`FROM "BonusGrant"[\\s\\S]{0,200}AND (?:g\\.)?"createdAt" < \\$\\{now\\}${CAST}`), '奖金指标没有时点上界');
  // 余额:Account.balance 是现值,回算必须走 Posting 求和
  assert.doesNotMatch(src, /prisma\.account\.groupBy\(\{ by: \['userId'\][^)]*_sum: \{ balance/, '余额还在读现值 —— 回算时会把今天的余额当成历史余额');
});

// ── 规则预演(地基批 5)· 接线守卫 ──────────────────────────────────────────
test('预演是只读的:服务层不许出现任何写操作', () => {
  const src = readFileSync('src/lib/promoDryRun.ts', 'utf8');
  // 预演一次就烧掉一个幂等锚的话,**真发放那次就永远发不出来**。
  // 这是「零副作用」四个字的实际含义,靠人记不住,靠这条守卫记。
  for (const w of ['.create(', '.createMany(', '.update(', '.updateMany(', '.upsert(', '.delete(', '.deleteMany(', '$executeRaw']) {
    assert.ok(!src.includes(w), `预演服务里出现了写操作 ${w}`);
  }
});

test('预演有性能闸,且窗口真的被夹住(不是只写了个常量)', () => {
  const src = readFileSync('src/lib/promoDryRun.ts', 'utf8');
  assert.match(src, /Math\.min\(Math\.max\(1, Math\.floor\(args\.days\)\), MAX_WINDOW_DAYS\)/, '窗口上限没有真的夹');
  assert.match(src, /count > MAX_EVENTS/, '事件行数没有上限 —— 大租户点一下预演会把后台卡死');
});

test('「上界估算」这句话跟着结果走,不是只写在前端文案里', () => {
  // 写在前端的话,换一个调用方(将来的 AI 建活动)就会丢掉这句话,
  // 而数字照旧被当成精确承诺。
  const route = readFileSync('src/app/api/admin/promo-rules/dry-run/route.ts', 'utf8');
  // 钉**返回字段本身**(带词边界):`/caveat:/` 会被 `_caveat:` 满足,
  // 改个名字照样绿 —— 2026-08-02 证伪实测。
  assert.match(route, /(^|[^\w])caveat:/m, '接口没有随结果返回口径说明(字段名要正好是 caveat)');
  assert.match(route, /上界估算/, '口径说明没说清是上界');
  assert.match(route, /tenantOnly: true/, '预演没有收敛到本租户');
});
