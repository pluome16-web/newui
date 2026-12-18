import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CAPTURE_EXCLUDED_TABLES, CAPTURE_INCLUDED_TABLES, CAPTURE_REDACT } from '../src/lib/reporting';
import { regionFrom } from './sliceAt';

// 捕获归属的**显式登记**守卫(阶段 2a A3;plan §10 P2-9 连带)。
//
// 为什么这个测试存在:自托管上报靠数据库触发器,规则是「未排除即捕获」。于是新建一张表
// **默认就被捕获** —— 漏想这件事的成本是零,直到线上才发现自托管写放大翻倍、无用数据上中心。
// 业务代码里看不见任何线索,typecheck / 单测 / E2E 全绿也抓不到(触发器在数据库里)。
//
// 所以把「想过没有」变成一个会红的东西:每个 model 必须被显式登记到两个 Set 之一。

const SCHEMA = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');
const MODELS = [...SCHEMA.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]);

test('捕获归属:每个 model 必须显式登记(加表不登记 = 这里直接红)', () => {
  assert.ok(MODELS.length > 50, `解析 schema 失败?只找到 ${MODELS.length} 个 model`);
  const missing = MODELS.filter((m) => !CAPTURE_EXCLUDED_TABLES.has(m) && !CAPTURE_INCLUDED_TABLES.has(m));
  assert.deepEqual(
    missing, [],
    `以下表未登记捕获归属 —— 请在 reporting.ts 决定:上报中心(CAPTURE_INCLUDED_TABLES)`
    + ` 还是排除(CAPTURE_EXCLUDED_TABLES,理由写进注释)。默认行为是**被捕获**,`
    + ` 高频写的表漏排除会让自托管写放大翻倍:${missing.join(', ')}`,
  );
});

test('捕获归属:不得同时出现在两个清单里(归属必须唯一)', () => {
  const both = MODELS.filter((m) => CAPTURE_EXCLUDED_TABLES.has(m) && CAPTURE_INCLUDED_TABLES.has(m));
  assert.deepEqual(both, [], `归属冲突:${both.join(', ')}`);
});

test('登记册不得含幽灵表名(schema 里已删的表要同步清理)', () => {
  const known = new Set(MODELS);
  const ghosts = [...CAPTURE_INCLUDED_TABLES].filter((t) => !known.has(t));
  assert.deepEqual(ghosts, [], `CAPTURE_INCLUDED_TABLES 里的表在 schema 中不存在:${ghosts.join(', ')}`);
  // EXCLUDED 允许含非 model 项(如 `_prisma_migrations` 这类 prisma 自建表)
  const exGhosts = [...CAPTURE_EXCLUDED_TABLES].filter((t) => !known.has(t) && !t.startsWith('_'));
  assert.deepEqual(exGhosts, [], `CAPTURE_EXCLUDED_TABLES 里的表在 schema 中不存在:${exGhosts.join(', ')}`);
});

// ── 被捕获的表,主键必须取得到(2026-09-10)──────────────────────────────────
// 触发器与快照原来一律读 `id` 这一列当主键。被捕获的表里有 4 张主键不叫 id
// (RoundNo.no · GameCatalogImage / GameCatalogCategory.gameCode · RateWindow(key, windowStart);
//  RateWindow 2026-09-14 起移进排除名单,不再上报 —— 现在受影响的是前三张),
// 它们每条事件的主键都是空串 —— 中心按主键折叠时整张表压成一行,首次快照整张跳过,零报错。
// reporting.ts 里那句「没有 id 的复合主键表不在捕获范围内」是一句没有任何东西守着的话。
//
// 现在主键取自**数据库自己的主键索引**,所以「取得到」= 这张表在库里有主键(@id / @@id)。
// 这里钉两件事:① 这个前提 ② 取法没有退回到某个写死的列名。
// **行为**(折叠行数 == 表内行数 · 快照主键 == 事件主键 · id 表编码不变)只有真库看得见,
// 在 `scripts/e2e-capture-pk.ts`(临时库,跑完即删)里验 —— 下面第二条是它的绊线,不是替代。

/** schema 里某个 model 的主键列(按主键顺序);没有 @id / @@id 返回空数组。 */
function pkColumnsOf(model: string): string[] {
  const m = SCHEMA.match(new RegExp(`^model\\s+${model}\\s*\\{([\\s\\S]*?)^\\}`, 'm'));
  assert.ok(m, `schema 里找不到 model ${model}`);
  const lines = m[1].split('\n').map((l) => l.replace(/\/\/.*$/, '').trim()).filter(Boolean);
  const single = lines.find((l) => /^\w+\s+\S+.*\s@id\b/.test(l));
  if (single) return [single.split(/\s+/)[0]];
  const compound = lines.find((l) => l.startsWith('@@id'))?.match(/@@id\(\s*\[([^\]]*)\]/);
  return compound ? compound[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
}

test('被捕获的表都必须有主键(@id / @@id)—— 取不到主键的表,中心会把它压成一行', () => {
  // 触发器的规则是「未排除即捕获」,所以这里按「不在排除名单」取,而不是按 INCLUDED 取。
  const captured = MODELS.filter((m) => !CAPTURE_EXCLUDED_TABLES.has(m));
  assert.ok(captured.length > 40, `只算出 ${captured.length} 张被捕获的表 —— 解析失败?`);
  // 前置断言:解析真的认得出「不叫 id」的单列主键与复合主键 —— 认不出的话下面对它们恒真。
  // 样本特意取**排除名单里**的表:拿被捕获的表当样本,拆掉它的主键时红的会是这里,
  // 而报错不会点名「哪张被捕获的表没主键」(证伪时要看到的是下面那条)。
  assert.deepEqual(pkColumnsOf('SystemState'), ['key']);
  assert.deepEqual(pkColumnsOf('ProviderNonce'), ['provider', 'nonce']);
  assert.deepEqual(pkColumnsOf('User'), ['id']);
  const noPk = captured.filter((m) => pkColumnsOf(m).length === 0);
  assert.deepEqual(noPk, [],
    `这些表会被捕获,但没有主键(@id / @@id)—— 它们的事件取不到主键:${noPk.join(', ')}。`
    + '给它加主键,或登记进 CAPTURE_EXCLUDED_TABLES 并写明理由(装触发器时也会当场报错拒装)。');
});

test('触发器与快照的主键取自真实主键,不许写死某一列(e2e-capture-pk 的绊线)', () => {
  const src = readFileSync(new URL('../src/lib/reporting.ts', import.meta.url), 'utf8');
  // 滤掉注释行:reporting.ts 的注释里本来就在解释「原来读的是 'id'」,全文匹配会恒红/恒真。
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  const install = regionFrom(code, 'export async function installCaptureTriggers(', 'export async function uninstallCaptureTriggers(', '捕获主键·装触发器');
  const snap = regionFrom(code, 'export async function snapshotTable(', 'export async function snapshotTableRows(', '捕获主键·快照');
  for (const [name, body] of [['installCaptureTriggers', install], ['snapshotTable', snap]] as const) {
    assert.match(body, /outbox_pk\(/, `${name} 不再经 outbox_pk 取主键 —— 触发器与快照的主键编码会分叉`);
    assert.doesNotMatch(body, /->>\s*'id'/, `${name} 又按 'id' 这一列取主键了 —— 主键不叫 id 的表会全部落成空串`);
  }
  assert.match(install, /outbox_pk_cols\(/, '装触发器时不再按每张表的真实主键取列');
  assert.match(install, /EXECUTE FUNCTION outbox_capture\(%s\)/, '触发器没有把主键列作为参数传进去 —— TG_ARGV 会是空的');
});

// ⚠️ 上面那条只查**表级**归属。新增一个**列**不会让它红 —— 所以每个"必须被剥"的
// 敏感列都要在这里单独钉一条。风控画像是责任博彩红线(compliance.md §4),漏剥的后果
// 是明文上报中心,而线上没有任何信号。
test('风控画像列必须被 REDACT(表级断言查不到列,故逐列钉)', () => {
  assert.ok(CAPTURE_REDACT.User?.includes('riskBand'), 'User.riskBand 是风控派生画像,必须进 CAPTURE_REDACT.User');
  assert.ok(CAPTURE_REDACT.RewardGrant?.includes('riskBandSnapshot'), 'RewardGrant.riskBandSnapshot 同理');
  // 画像三列(2026-07-29 产品拍板):玩家分层是租户的营销资产,不随捕获链出租户服务器。
  for (const c of ['valueScore', 'valueBand', 'lifecycle']) {
    assert.ok(CAPTURE_REDACT.User?.includes(c), `User.${c} 是对具体玩家的画像判断,必须被剥(产品拍板 2026-07-29)`);
  }
});

// ── 反向断言:这几列**必须上报**,不许有人顺手剥掉 ──────────────────────────
// 表级断言查不到列,而「多剥一列」比「漏剥一列」更隐蔽:剥了之后中心侧那个视角
// 静默消失,不报任何错,只是某张报表从此空着。
test('归属地与玩家编号必须上报中心 —— 不许被顺手剥掉', () => {
  for (const c of ['country', 'lastCountry']) {
    assert.ok(!CAPTURE_REDACT.User?.includes(c),
      `User.${c} 被剥了 —— 平台的市场分布视角会静默消失(2026-08-01 产品拍板要上报)`);
  }
  // 玩家编号(2026-08-29 用户拍板):它是**标识符**不是判断,玩家自己也看得到,
  // 中心侧靠它在跨实例工单里定位到人(User.id 是 25 位 cuid,人抄不动)。
  assert.ok(!CAPTURE_REDACT.User?.includes('playerNo'),
    'User.playerNo 被剥了 —— 中心侧就只剩 25 位 cuid 可用,而那正是造这个编号要解决的问题');
  // 前置断言防空转:名单真的解析出来了才谈「不含某列」。
  assert.ok((CAPTURE_REDACT.User?.length ?? 0) >= 5, 'CAPTURE_REDACT.User 解析不出来 —— 上面几条恒真');
});

test('凭据列必须被 REDACT(同上,逐列钉)', () => {
  for (const c of ['passwordHash', 'twoFactorSecret', 'paymentPasswordHash']) {
    assert.ok(CAPTURE_REDACT.User?.includes(c), `User.${c} 必须被剥`);
  }
  assert.ok(CAPTURE_REDACT.Operator?.includes('passwordHash'), 'Operator.passwordHash 必须被剥');
});

test('REDACT 只能按顶层列名剥离,故被剥的列必须真的是顶层列', () => {
  // jsonb 的 `-` 运算符不认嵌套路径 —— 把敏感值塞进 Json 再指望 REDACT 剥掉是无效的。
  // RewardGrant.riskBandSnapshot 就是为此专门做成顶层列而非 sourceMeta 的一个键。
  for (const [table, cols] of Object.entries(CAPTURE_REDACT)) {
    const body = SCHEMA.slice(SCHEMA.indexOf(`model ${table} {`));
    const decl = body.slice(0, body.indexOf('\n}'));
    for (const c of cols) {
      assert.match(decl, new RegExp(`^\\s+${c}\\s`, 'm'), `${table}.${c} 不是顶层列 → REDACT 剥不掉`);
    }
  }
});

// ── 源文件不得含**裸 NUL 字节**(审查 P1-15)──────────────────────────────────
// 教训:promoDiff.ts / vipView.ts 曾用字面 NUL(`${a}\x00${b}`)作复合 key 分隔符。
// 后果不在运行时(NUL 是合法分隔符),而在**审计工具**:file(1) 把含 NUL 的文件判为
// data,BSD/GNU grep 按二进制处理 → `grep -rn "anchorKey" src/` 返回空,而该符号在
// 文件里被用了 3 次。于是任何基于 grep 的「全 src 扫描」结论对这些文件**是空洞的** ——
// 本轮审查的多条 grep 结论一度因此失真。根治:源文件禁写裸控制字节,要 NUL 用转义 \x00
// (运行时同值、文件仍是文本)。
//
// **2026-08-10 扩面:src/ → src/ + test/ + scripts/。** 本条守卫原来只扫 `src/`,
// 而当天在 `test/acquisitionSpec.test.ts` 里扫出两个裸 NUL —— 它是**测试数据**
// (断言"控制字符要被剥掉",于是直接写了真字节),运行时完全正确,但同样让整个文件
// 对 grep 变成二进制。**盲区不分目录**:守卫扫不到的地方,正是"扫全仓库"的结论
// 会静默失真的地方。已改写成转义 `\x00`,断言语义一字未变。
test('源文件不得含裸 NUL 字节(否则 grep/file 把它当二进制,审计出现盲区)', async () => {
  const { readdir, readFile } = await import('node:fs/promises');
  // 三个目录一起扫 —— 只扫 src/ 的话,测试与脚本里的裸 NUL 照样制造盲区(实证见上方注释)。
  const roots = ['../src/', '../test/', '../scripts/'].map((p) => new URL(p, import.meta.url));
  const walk = async (dir: URL): Promise<URL[]> => {
    const out: URL[] = [];
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const child = new URL(`${e.name}${e.isDirectory() ? '/' : ''}`, dir);
      if (e.isDirectory()) out.push(...await walk(child));
      else if (/\.(ts|tsx|js|jsx|mjs|cjs)$/.test(e.name)) out.push(child);
    }
    return out;
  };
  const files = (await Promise.all(roots.map(walk))).flat();
  assert.ok(files.length > 100, `只扫到 ${files.length} 个源文件 —— 目标没了不是通过`);
  // 三个目录都必须真的被扫到:少一个就是"守卫还在但射程缩了",与本条守卫要防的
  // 失真是同一形态(2026-08-10 亲历:范围停在 src/,test/ 里的裸 NUL 躺了很久)。
  for (const seg of ['/src/', '/test/', '/scripts/']) {
    assert.ok(files.some((f) => f.pathname.includes(seg)), `${seg} 一个文件都没扫到 —— 守卫射程漏了这个目录`);
  }
  const offenders = [];
  for (const f of files) {
    const buf = await readFile(f);
    if (buf.includes(0x00)) offenders.push(f.pathname.replace(/.*\/(src|test|scripts)\//, '$1/'));
  }
  assert.deepEqual(offenders, [], `以下源文件含裸 NUL 字节 → grep 盲区,请改用转义 \\x00:${offenders.join(', ')}`);
});

// ── 已删机制的死名守卫(2026-08-02 清理)────────────────────────────────────
// 影子表与活动配图字段于 2026-08-02 从两个库删除;「这两个名字不许回到 schema」已并进退役登记表
// `src/lib/retiredMechanisms.ts`(2026-09-11 T09)。登记表扫全部被跟踪文件,不再只看 schema。
