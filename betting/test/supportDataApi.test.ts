import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { createHmac } from 'node:crypto';
import {
  parseSignatureHeader, verifySignature, parseRequest,
  PROTOCOL_VERSION, SIGNATURE_WINDOW_MS,
} from '../src/lib/supportDataApi';

// AI 客服业务数据接口的服务层守卫(PRD 2026-08-10-support-data-api §8)。
//
// 这条端点是我方**唯一**一个能读任意玩家资金数据的对外入口 —— 它的失败形态
// 分两类:① 说错话(形状层管,见 supportDataShape.test.ts);② 放错人(这里管)。

const SRC_SERVICE = new URL('../src/lib/supportDataApi.ts', import.meta.url);
// 勘误(2026-12-24,战役 v2-features T02):投注合并查询原样搬到 `src/lib/betRecords.ts`(与玩家页 /v2/bets 共用),
// 下面凡是钉它的守卫改指这个文件,判据一条没松;只读守卫三个文件一起扫。
const SRC_BETS = new URL('../src/lib/betRecords.ts', import.meta.url);
const SRC_ROUTE = new URL('../src/app/api/integrations/support/data/route.ts', import.meta.url);

// ── 只读:结构性保证 ────────────────────────────────────────────────────────
test('数据接口永远只读:服务层与路由都不许出现写操作', () => {
  // 不是洁癖:一旦这条路径能写,一把泄露的密钥就从「看到数据」升级成「改动资金」。
  //
  // **匹配 `prisma.<模型>.<写动词>(` 而不是裸 `.update(`** —— 初版守卫写成裸匹配,
  // 当场被 `createHmac(...).update(body)` 打红。误报的守卫比没有更糟:
  // 下一个人只会把它删掉,而不是去想它本来要防什么。
  const WRITE = /\b(?:prisma|tx|client)\s*\.\s*\w+\s*\.\s*(create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/;
  const RAW_WRITE = /\$executeRaw|postJournal\s*\(/;
  for (const f of [SRC_SERVICE, SRC_BETS, SRC_ROUTE]) {
    const src = readFileSync(f, 'utf8');
    // 前置断言:扫到的必须是目标文件本身(防「文件改名后守卫扫了个空字符串照样绿」)。
    assert.ok(src.length > 500, `${f.pathname} 内容太短,扫错文件了`);
    assert.ok(/supportData|support\/data/.test(src), `${f.pathname} 不像是目标文件`);
    const m = src.match(WRITE);
    assert.equal(m, null, `${f.pathname} 出现 Prisma 写操作「${m?.[0]}」—— 这条路径必须永远只读`);
    assert.ok(!RAW_WRITE.test(src), `${f.pathname} 出现裸 SQL 写或账本写入`);
  }
});

test('T29 六合彩行的派彩经 lotterySupportPayoutCents 出(作废 / 冲正给 0 的接线)', () => {
  // 纯函数守卫(supportDataShape.test.ts)不覆盖接线(纪律 ②⁗):函数写对、这一行仍然原样给 payoutCents,故障形态一模一样。
  const svc = readFileSync(SRC_BETS, 'utf8');
  const row = regionFrom(svc, 'const fromLottery: SupportOrderRow[]', '// 三方翻到扫描上限', 'betRecords.ts 的六合彩行');
  assert.match(row, /payout:\s*usdAmount\(lotterySupportPayoutCents\(b\.status,\s*b\.payoutCents\)\)/,
    '六合彩行的 payout 没经 lotterySupportPayoutCents —— 冲正注单会把被收回的原派彩给 AI');
  assert.doesNotMatch(row, /usdAmount\(b\.payoutCents\)/, '六合彩行还在原样给 payoutCents');
});

test('只读守卫真的会红(反向自检:它必须认得出一个写操作)', () => {
  // 守卫自己也要被证伪一次 —— 否则「正则写错导致永远为真」和「代码真的干净」
  // 在测试输出里长得一模一样。
  const WRITE = /\b(?:prisma|tx|client)\s*\.\s*\w+\s*\.\s*(create|createMany|update|updateMany|delete|deleteMany|upsert)\s*\(/;
  assert.match('await prisma.user.update({ where: { id } })', WRITE);
  assert.match('await tx.transaction.create({ data })', WRITE);
  // 而 HMAC 的 .update() 不该被它命中(初版守卫就栽在这)
  assert.doesNotMatch("createHmac('sha256', s).update(`${t}.${body}`)", WRITE);
});

test('审计写入是唯一例外,且只记异常(高频读路径不许逐笔写审计)', () => {
  const src = readFileSync(SRC_ROUTE, 'utf8');
  assert.ok(src.includes('writeAudit'), '拒绝路径必须留痕,否则「失败了有信号吗」这条过不了');
  // §3.1(2026-08-25)后必须是 persistent 版:进程内 Map 在多实例下各限各的 = 上限悄悄翻倍。
  assert.ok(src.includes('persistentRateLimit(bucket'), '审计必须限频(且必须是跨实例的 persistent 版)—— 外部扫描能把审计表刷成流水表');
  // 成功路径不许记审计:一次 AI 对话查 2-3 次,逐笔写会把真正该看见的操作淹掉。
  const successBlock = src.slice(src.indexOf('const result = await runSupportDataQuery'));
  assert.ok(!successBlock.includes('writeAudit'), '成功路径不许写审计');
});

// ── 签名头解析:必须容忍未知段 ──────────────────────────────────────────────
test('签名头:标准形态解析正确', () => {
  const p = parseSignatureHeader('t=1786350000000,v1=abc123');
  assert.equal(p?.t, 1786350000000);
  assert.deepEqual(p?.sigs, ['abc123']);
});

test('签名头:换钥灰度期的 v1prev 必须被收下(不是当成错误)', () => {
  // 对方换钥时 24h 内双签。只认 v1 的话,运营在灰度期换密钥会让整条链路静默中断。
  const p = parseSignatureHeader('t=1,v1=new,v1prev=old');
  assert.deepEqual(p?.sigs, ['new', 'old']);
});

test('签名头:出现将来才有的未知段,照常解析不许 400', () => {
  const p = parseSignatureHeader('t=1,v1=sig,v2=future,alg=whatever');
  assert.equal(p?.t, 1);
  assert.deepEqual(p?.sigs, ['sig'], '未知段忽略,认识的段照常取');
});

test('签名头:缺 t 或缺签名段一律判无效', () => {
  assert.equal(parseSignatureHeader('v1=abc'), null);
  assert.equal(parseSignatureHeader('t=123'), null);
  assert.equal(parseSignatureHeader(''), null);
  assert.equal(parseSignatureHeader(null), null);
  assert.equal(parseSignatureHeader('garbage'), null);
});

// ── 验签 ────────────────────────────────────────────────────────────────────
const SECRET = 'test-secret-key';
const BODY = '{"v":1,"type":"balance","userId":"u_1"}';

function signAt(t: number, secret = SECRET, body = BODY) {
  return createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
}

test('验签:正确签名通过', () => {
  const now = 1786350000000;
  assert.equal(verifySignature({
    header: `t=${now},v1=${signAt(now)}`, rawBody: BODY, secret: SECRET, now,
  }), true);
});

test('验签:body 改一个字节即失败', () => {
  const now = 1786350000000;
  const tampered = BODY.replace('u_1', 'u_2');
  assert.equal(verifySignature({
    header: `t=${now},v1=${signAt(now)}`, rawBody: tampered, secret: SECRET, now,
  }), false, '改了 userId 还能验通 = 任何人都能查任何人');
});

test('验签:换一把密钥即失败(A 租户的密钥打到 B 租户域名会被这条挡住)', () => {
  const now = 1786350000000;
  assert.equal(verifySignature({
    header: `t=${now},v1=${signAt(now, 'other-tenant-secret')}`, rawBody: BODY, secret: SECRET, now,
  }), false);
});

test('验签:超出时间窗即失败(防重放)', () => {
  const t = 1786350000000;
  const sig = signAt(t);
  const justInside = t + SIGNATURE_WINDOW_MS - 1000;
  const outside = t + SIGNATURE_WINDOW_MS + 1000;
  assert.equal(verifySignature({ header: `t=${t},v1=${sig}`, rawBody: BODY, secret: SECRET, now: justInside }), true);
  assert.equal(verifySignature({ header: `t=${t},v1=${sig}`, rawBody: BODY, secret: SECRET, now: outside }), false);
  // 未来时间同样要挡(时钟被拨快也不行)
  assert.equal(verifySignature({ header: `t=${t},v1=${sig}`, rawBody: BODY, secret: SECRET, now: t - SIGNATURE_WINDOW_MS - 1000 }), false);
});

test('验签:灰度期双签,任一段验通即放行', () => {
  const now = 1786350000000;
  const header = `t=${now},v1=${signAt(now, 'brand-new-secret')},v1prev=${signAt(now)}`;
  // 我方还存着旧密钥 → 靠 v1prev 验通,服务不中断。
  assert.equal(verifySignature({ header, rawBody: BODY, secret: SECRET, now }), true);
  // 我方已换成新密钥 → 靠 v1 验通,同样不中断。
  assert.equal(verifySignature({ header, rawBody: BODY, secret: 'brand-new-secret', now }), true);
});

// ── 跨仓库固定向量 ──────────────────────────────────────────────────────────
test('跨仓库签名向量:与 ai-support 的真实实现逐字节一致', () => {
  // **这是两个仓库唯一的对拍点**(ADR-02 禁止共享代码与库表)。
  //
  // 下面这个值不是我方自己算完自己认的 —— 2026-08-10 用 ai-support 仓库里
  // `src/lib/integration/signature.ts` 的 `hmacHex()` **真实执行过一次**,
  // 两边输出逐字节相同,且对方的 `safeEqualHex()` 也判等。
  // 对方哪天改了签名口径(canonical 串、编码、大小写),只有这条会红。
  const t = 1700000000000;
  const body = '{"v":1,"type":"ping"}';
  const secret = 'shared-fixture-secret';
  const VECTOR = '14c41682b10e5e6537a2909d7106ea7ac1c57fbe342a4eb7dd83b329e385ad45';

  // ① 我方现在的实现仍然算出这个值(改了 canonical 串就红)
  assert.equal(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'), VECTOR);
  // ② 小写 hex —— 对方 `digest("hex")` 恒小写,我方大写的话它验不过
  assert.match(VECTOR, /^[0-9a-f]{64}$/);
  // ③ 我方验签函数认这个向量(端到端)
  assert.equal(verifySignature({ header: `t=${t},v1=${VECTOR}`, rawBody: body, secret, now: t }), true);
});

test('等时比较:我方用 utf8 字节,对方用 hex 解码 —— 对合法小写 hex 完全等价', () => {
  // 记下这个差异,免得日后有人以为我方"抄错了":
  // 对方 `safeEqualHex` 是 Buffer.from(x,'hex'),我方 hexEq 是 Buffer.from(x,'utf8')。
  // 两边都先判字符串长度,再等时比较。对合法小写 hex(双方 digest 的唯一产物)
  // 两种编码的相等性判断一致;而 utf8 版本不会碰到 hex 解码"静默丢弃非法字符"的边界。
  const t = 1700000000000;
  const body = '{"v":1,"type":"ping"}';
  const secret = 'shared-fixture-secret';
  const good = '14c41682b10e5e6537a2909d7106ea7ac1c57fbe342a4eb7dd83b329e385ad45';
  // 同长度但全非法 hex:hex 解码会双双变成空 Buffer,utf8 不会 —— 我方一定拒。
  const evil = 'z'.repeat(64);
  assert.equal(verifySignature({ header: `t=${t},v1=${evil}`, rawBody: body, secret, now: t }), false);
  assert.equal(verifySignature({ header: `t=${t},v1=${good}`, rawBody: body, secret, now: t }), true);
});

// ── 请求体解析 ──────────────────────────────────────────────────────────────
test('请求体:五种 type 都认', () => {
  for (const type of ['balance', 'deposits', 'withdrawals', 'orders']) {
    const r = parseRequest({ v: 1, type, userId: 'u_1' });
    assert.equal(r?.type, type);
  }
  assert.equal(parseRequest({ v: 1, type: 'ping' })?.type, 'ping');
});

test('请求体:ping 不带 userId 也认(连通性探测无用户语义)', () => {
  const r = parseRequest({ v: 1, type: 'ping' });
  assert.ok(r);
  assert.equal(r?.userId, undefined);
});

test('请求体:除 ping 外缺 userId 一律拒', () => {
  assert.equal(parseRequest({ v: 1, type: 'balance' }), null);
  assert.equal(parseRequest({ v: 1, type: 'balance', userId: '   ' }), null, '空白 userId 等于没给');
});

test('请求体:协议版本不对直接拒,不做兼容猜测', () => {
  assert.equal(parseRequest({ v: 2, type: 'ping' }), null);
  assert.equal(parseRequest({ type: 'ping' }), null);
});

test('请求体:未知 type 拒', () => {
  assert.equal(parseRequest({ v: 1, type: 'transfer', userId: 'u_1' }), null,
    '「转账」这类写操作型 type 必须拒 —— 协议里没有,我方更不该自己发明');
  assert.equal(parseRequest({ v: 1, type: '', userId: 'u_1' }), null);
});

test('请求体:宽松模式 —— 对方将来加可选字段不许炸', () => {
  // body 已被签名鉴权。strict 模式的话,对方在 v1 里加一个字段就让整条链路 400,
  // 而两边日志都只显示「400」。协议白名单管的是我方响应,不是对方请求。
  const r = parseRequest({ v: 1, type: 'balance', userId: 'u_1', futureField: 'x', locale: 'zh' });
  assert.equal(r?.type, 'balance');
  assert.equal(r?.userId, 'u_1');
});

test('请求体:limit 被钳到协议上限 10', () => {
  // 对方会请求 11(他们用多出来的一条判断"还有没有更早的"),我方按协议钳掉。
  // 判据与接受的后果见 supportDataShape.ts 的 MAX_ROWS 注释。
  assert.equal(parseRequest({ v: 1, type: 'orders', userId: 'u', limit: 999 })?.limit, 10);
  assert.equal(parseRequest({ v: 1, type: 'orders', userId: 'u', limit: 11 })?.limit, 10);
  assert.equal(parseRequest({ v: 1, type: 'orders', userId: 'u' })?.limit, 5);
});

test('请求体:非对象输入不许炸', () => {
  for (const bad of [null, undefined, 'str', 42, [], true]) {
    assert.equal(parseRequest(bad), null);
  }
});

// ── 租户作用域 ──────────────────────────────────────────────────────────────
test('租户来自 Host 解析,绝不从请求体取', () => {
  const route = readFileSync(SRC_ROUTE, 'utf8');
  assert.ok(route.includes('resolveTenant()'), '必须按 Host 解析租户');

  // 请求体里根本不该有 tenantId 这个概念 —— 有的话就是给了越权的表达方式。
  // **精确切出 parseRequest 的函数体**:初版用「函数名后 800 字符」的粗糙窗口,
  // 结果扫进了下一节的注释「全部带 tenantId」而误报。窗口式匹配一律要问
  //「窗口里会不会混进别的东西」。
  const svc = readFileSync(SRC_SERVICE, 'utf8');
  const start = svc.indexOf('export function parseRequest');
  assert.ok(start > 0, '找不到 parseRequest —— 目标没了不是通过');
  const end = svc.indexOf('\n}', start);
  assert.ok(end > start, 'parseRequest 函数体切不出来');
  const body = svc.slice(start, end);
  assert.ok(!body.includes('tenantId'), 'parseRequest 不许从请求体读 tenantId');
  assert.ok(body.includes('PROTOCOL_VERSION'), '切出来的确实是 parseRequest 本体');
});

test('接口类型定义里没有 tenantId 这个字段(结构上就表达不了越权)', () => {
  const svc = readFileSync(SRC_SERVICE, 'utf8');
  const start = svc.indexOf('export interface SupportDataRequest');
  assert.ok(start > 0, '找不到 SupportDataRequest');
  const body = svc.slice(start, svc.indexOf('}', start));
  assert.ok(!body.includes('tenantId'),
    '请求类型里出现 tenantId = 调用方可以表达「查别的租户」,与 userId 同理必须靠类型挡住');
});

test('查询一律带租户 + 用户双作用域', () => {
  const api = readFileSync(SRC_SERVICE, 'utf8');
  const bets = readFileSync(SRC_BETS, 'utf8');
  // 各查询函数各自的 where 都必须同时出现 tenantId 与 userId。
  // 后三个是 2026-09-10 T09 换源后三方那一支的查询点(按局扫描 / 单号查 / 旧单号兼容),逐个钉。
  // `betOfProviderAnchor` 是 2026-09-11 T08 的「注单号 → 三方那一局」,同样只在这个玩家名下认。
  // `queryMiniGameRounds` 只有玩家页会走到(AI 客服不加小游戏),同一个文件同一条规矩。
  const inApi = ['queryBalance', 'queryDeposits', 'queryWithdrawals'];
  for (const fn of [...inApi, 'queryOrders',
    'queryProviderRounds', 'queryMiniGameRounds', 'findScopedBet', 'legacyBetOrderBet', 'betOfProviderAnchor']) {
    const svc = inApi.includes(fn) ? api : bets;
    const start = svc.indexOf(`async function ${fn}`);
    assert.ok(start > 0, `找不到 ${fn} —— 目标没了不是通过`);
    const body = svc.slice(start, svc.indexOf('\n}', start));
    assert.ok(body.includes('tenantId'), `${fn} 缺租户作用域`);
    assert.ok(body.includes('userId'), `${fn} 缺用户作用域`);
  }
});

test('暂停租户不出数据', () => {
  const svc = readFileSync(SRC_SERVICE, 'utf8');
  assert.ok(/tenant\.status !== 'ACTIVE'/.test(svc),
    '被暂停的租户其玩家资金数据仍继续出站 = 软控原则之外多送出去的一块');
});

test('未配置返 403 而不是 404(404 在协议里专指「查无此人」)', () => {
  const route = readFileSync(SRC_ROUTE, 'utf8');
  const m = route.match(/not_configured:\s*(\d{3})/);
  assert.ok(m, '找不到 not_configured 的状态码映射');
  assert.equal(m![1], '403',
    '未配置返 404 会被 ai-support 理解成「用户不存在」,运营点测试连接看到的是一句误导的话');
  assert.match(route, /user_not_found:\s*404/);
});

// ── 限流阈值必须容得下对方声明的峰值 ────────────────────────────────────────
test('限流阈值 ≥ 对方声明的峰值(初稿只有四分之一,会在高峰误杀 3/4 的查询)', async () => {
  // 常量住在服务层而不是路由文件 —— Next.js 的 route.ts 只允许导出 HTTP 方法,
  // 导出别的东西会让 `next build` 的类型检查直接报错(typecheck 当场抓到)。
  const { TENANT_RATE_PER_MIN, USER_RATE_PER_MIN, UPSTREAM_PEAK_PER_MIN } =
    await import('../src/lib/supportDataApi');

  // 峰值 = 对方每分钟消息上限 × 单条消息最多触发的查询次数(两个因子的出处写在
  // `UPSTREAM_PEAK_PER_MIN` 的注释里)。我方阈值低于它 = 高峰期 AI 频繁说「查不到」,
  // 而这正是本功能要消灭的东西。
  //
  // 勘误(2026-08-12):原文写「× 最多 4 次查询 = 240」,那是对方**支持按条件查之前**
  // 的口径;参数化之后同一类可被不同条件查多次,上限是 6。玩家维那个数错得更早 ——
  // 一直按「单用户 10 条/分」算,而对方实际是 30。两个数都偏小,偏小的后果是误杀。
  // **钉的是「1.5 倍余量」这条关系,不只是「不低于峰值」。**
  //
  // 只断言 `>= 峰值` 的话,1.0 倍余量照样绿 —— 而 2026-08-12 对方回执指出的正是这个:
  // 恰好等于峰值意味着**一撞线就 429**,表现为高峰期 AI 说「查不到」、平峰期正常,
  // 也就是「AI 时好时坏」。把余量写进断言,两个常量才会被迫一起动:
  // 以后谁更新了对方峰值而忘了调我方阈值,这里就红。
  const MARGIN = 1.5;
  for (const [dim, limit, peak] of [
    ['租户', TENANT_RATE_PER_MIN, UPSTREAM_PEAK_PER_MIN.tenant],
    ['单玩家', USER_RATE_PER_MIN, UPSTREAM_PEAK_PER_MIN.user],
  ] as const) {
    assert.ok(limit >= Math.ceil(peak * MARGIN),
      `${dim}限流 ${limit} < 对方峰值 ${peak} × ${MARGIN} = ${Math.ceil(peak * MARGIN)}` +
      ` —— 余量只有 ${(limit / peak).toFixed(2)} 倍,高峰一撞线就把正常查询拒掉了`);
    // 也不能宽到形同虚设 —— 它还要挡住「对方失控循环拉数据」。
    assert.ok(limit <= peak * 4, `${dim}限流放得太宽就挡不住失控循环了`);
  }
});

test('两层限流都真的接在路由里(声明了却没用 = 假配置面)', () => {
  const route = readFileSync(SRC_ROUTE, 'utf8');
  assert.match(route, /persistentRateLimit\(`support-data:\$\{tenant\.id\}`,\s*TENANT_RATE_PER_MIN/,
    '租户级限流没用上常量(且必须是跨实例的 persistent 版,§3.1)');
  assert.match(route, /persistentRateLimit\(`support-data-user:[^`]+`,\s*USER_RATE_PER_MIN/,
    '用户级限流没接(且必须是跨实例的 persistent 版,§3.1)');
  // 用户级限流必须排在验签之后,否则伪造请求就能消耗某个玩家的配额。
  const sigAt = route.indexOf('verifySignature');
  const userRlAt = route.indexOf('support-data-user:');
  assert.ok(sigAt > 0 && userRlAt > sigAt, '用户级限流跑到了验签前面 —— 变成免费的针对性拒服');
});

/**
 * 赢输判定的**接线**:自研那一处必须把「下注」放在「派彩」前面。
 *
 * 改成三参之后,漏传会被 typecheck 拦住 —— 但两个参数都是 bigint,
 * 把派彩传两遍照样编译通过,而那样每一笔已结算注单都会显示「平局」。
 * 纯函数测试看不见这一层(纪律 ②⁗:函数写对、接错地方,故障形态一模一样)。
 *
 * 断言拆成两条、各带自己那一处的标识 —— 合并成一条正则的话,
 * 少接一处照样绿(纪律 ②⁷)。
 *
 * 三方那一处 2026-09-10 T09 随改(D-111):原来钉的是按对方拉单表结算时间判的那个调用;
 * 换源后三方的状态在纯层按局折叠判出(传参顺序由 `roundStatusKey` 的具名入参挡住),
 * 服务层只剩「一局 → 一行」这一个接线点,钉它 —— 行为由 `test/supportProviderRounds.test.ts` 钉。
 */
test('赢输判定的两个调用点都接对了', () => {
  const svc = readFileSync(SRC_BETS, 'utf8');
  assert.match(
    svc,
    /roundStatusLabel\(\s*r\.status\s*,\s*r\.betAmount\s*,\s*r\.payoutAmount\s*\)/,
    '自研注单的赢输判定没有按「下注, 派彩」传参',
  );
  const fn = regionFrom(svc, 'async function queryProviderRounds', '\n/**\n * `filters.id`',
    'betRecords.ts 的 queryProviderRounds');
  assert.match(fn, /rounds\.map\(\(r\) => supportOrderRowOfRound\(r,/,
    '三方的局没有经 supportOrderRowOfRound 出行 —— 状态词不再来自后台那组判据');
});

// ── `period` 的接线(纪律 ②⁗:纯函数守卫不覆盖调用点)────────────────────────
// `supportDataShape.test.ts` 钉的是常量取值与判据;**那三条对"接口里直接写死一个中文"
// 完全是瞎的** —— 装这条守卫时当场验过:把 `period: REFERRAL_PERIOD` 换回
// `period: '累计'`,纯层三条断言全绿。
test('返佣的 period 必须来自 REFERRAL_PERIOD,接口里不许直接写字面量', () => {
  const svc = readFileSync(SRC_SERVICE, 'utf8');
  assert.ok(svc.length > 5000, '没读到 supportDataApi.ts —— 守卫在空转');

  const fn = regionFrom(svc, 'async function queryReferrals', '\n/** 经验值单位',
    'supportDataApi.ts 的 queryReferrals');
  assert.match(fn, /period: REFERRAL_PERIOD/,
    'period 必须走常量 —— 写死字面量的话纯层那三条断言一条都守不到它');

  // 负向断言先滤注释(勘误留痕里原样写着旧的中文值,纪律 ②′/②ʸ)。
  const code = fn.split('\n').filter((l) => !l.trim().startsWith('*') && !l.trim().startsWith('//')).join('\n');
  assert.ok(code.includes('REFERRAL_PERIOD'), '滤完注释连常量都没了 —— 过滤器写坏了');
  assert.ok(!/period:\s*['"`]/.test(code),
    'period 被写成了字面量 —— 对方按会话语言渲染这一格,中文会原样漏给英文玩家');
});
