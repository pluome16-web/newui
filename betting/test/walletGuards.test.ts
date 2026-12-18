import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';

// 三方无缝钱包 + VIP 礼金的资金安全守卫(源码级)。
//
// 这些是「碰巧写对了、但没有会红的东西钉着」的地方 —— 重构一次就可能悄悄退回缺陷,
// 而故障形态全是静默的(玩家免费下注 / 奖金绕过预算)。按项目纪律:知识落到会红的东西上。

const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

// ── PP 无缝钱包:三个 catch 的 (provider,txRef) 撞号判定 ────────────────────────
//
// 那个唯一约束是 (provider, txRef) —— **跨玩家的**。别的玩家用过的交易号撞进来时,
// 事务已整体回滚、一分没扣。无条件把 P2002 当成功 = 告诉供应商"扣款成立",玩家免费下注。
// 正确判定(照抄 cryptogame):撞了先查是不是自己的重复 → 是→当成功,不是→拒绝。
// 2026-07-27 从 cryptogame「数同类」补到 PP 的三个入口。
test('PP 三个钱包 catch 撞号时先查归属,不无条件当成功', () => {
  const src = strip(readFileSync('src/integrations/elitehubz/wallet.ts', 'utf8'));

  // 每个 P2002 分支都必须**先查归属**再决定 —— 用 findOwnTx 的次数当计数:
  // bet/win/refund 各一处入口幂等短路 + 各一处 catch 内归属查询 = 至少 6 处。
  // 2026-08-07:归属判定已收进共用的 `walletConflict`,两个钱包都调它(原来各写三遍、
  // 而这道守卫只扫 PP)。计数改盯共用函数;**逐分支的严格覆盖由
  // `test/providerBatch20260807.test.ts` 的扫目录守卫接手**(它比这条更严:
  // 断言每个钱包的 P2002 分支数 === 走判定的次数,第三家落地自动进扫描面)。
  const ownChecks = (src.match(/findOwnProviderTx\(|findOwnTx\(/g) ?? []).length;
  assert.ok(ownChecks >= 6, `归属查询只有 ${ownChecks} 处 —— 三个 catch 里应各有一处`);

  // 撞到别人的号必须拒绝,不能落空 —— **每个 P2002 分支各一处**。
  // 原来这里写死「3 处」,而 2026-09-06 接上退款族之后分支变成 6 个:
  // 写死的数要么挡住正确的新代码,要么被人顺手改大而不再核对应关系。改成按分支数比。
  const branches = (src.match(/code === 'P2002'/g) ?? []).length;
  assert.ok(branches >= 3, `只扫到 ${branches} 个撞号分支 —— 扫描面塌了`);
  const conflicts = (src.match(/txRef_conflict/g) ?? []).length;
  assert.equal(conflicts, branches,
    `${branches} 个撞号分支只有 ${conflicts} 处抛 txRef_conflict —— 有分支撞了别人的号却没拒`);

  // **反向断言**:catch 里不许再出现「无条件 return 成功」的旧写法。
  // 旧代码是 `return { cash: ..., transactionId: args.txRef }` 直接跟在 P2002 判断后。
  // 现在成功分支必须 gate 在 `if (own)` 之后,用 own.id 而非 args.txRef。
  assert.ok(!/code === 'P2002'\) \{\s*return \{/.test(src),
    'catch 里仍有「撞 P2002 直接 return 成功」的旧写法 —— 跨玩家撞号会被当成功,玩家免费下注');
});

// ── VIP 四件套礼金:必须走 L1 统一发放原语 ──────────────────────────────────
//
// backlog 曾记「VIP 升级礼金绕过统一原语」,核查时它其实早已走 creditCash.grant /
// grantLockedBonus(幂等 + 预算档 mech:vip + 留痕)。但**没有守卫钉着** —— 碰巧对不算收口。
// 若有人改回直接 postJournal,就绕过了营销预算硬顶、也丢了统一幂等锚,而且账目全对、静默。
test('VIP 礼金发放走统一原语,不直接碰账本', () => {
  const src = strip(readFileSync('src/lib/vipRewards.ts', 'utf8'));

  // 发放必须经这两个 L1 原语之一(免打码 creditCash / 需打码 grantLockedBonus)。
  assert.match(src, /creditCash\.grant\(/, 'VIP 礼金免打码路径没走 creditCash.grant');
  assert.match(src, /grantLockedBonus\(/, 'VIP 礼金打码路径没走 grantLockedBonus');
  // 必须挂 VIP 预算档,否则不受营销预算硬顶约束。
  assert.match(src, /scopeBudget\('mech:vip'\)/, 'VIP 礼金没挂 mech:vip 预算档');
  // 幂等锚必须来自唯一生成器,不许自己拼。
  assert.match(src, /keys\.vip\(/, 'VIP 礼金幂等键不是从 keys.vip 唯一生成');

  // **反向断言**:发放模块不许自己直接调 postJournal(那是绕过原语的标志)。
  // 原语内部会调 postJournal,但 vipRewards.ts 本身不该出现它。
  assert.ok(!/postJournal\(/.test(src),
    'vipRewards.ts 直接调了 postJournal —— 绕过了统一发放原语的预算/幂等/留痕');
});

// ── 2026-07-30:HSTS 只在真的走 HTTPS 时才发 ──────────────────────────────────
// 起因是游戏方局域网联调报 ERR_SSL_PROTOCOL_ERROR。HSTS 的语义是
// 「这个主机今后一年只准用 HTTPS」——**在 HTTP 部署上发它是有害的**:
// 浏览器记住后再输 http:// 也会被自己改写成 https://,而我方端口没有 TLS,
// 于是每次都失败且**不会自愈**(要手动删浏览器里的 HSTS 记录才行)。
// 这条守卫两个方向都钉:http 站点不许发、https 站点必须发(别为了修联调把生产的也关掉)。
test('HSTS:APP_URL 是 http 时不发,是 https 时必须发', async () => {
  const load = async (appUrl: string, bust: number) => {
    const prev = process.env.APP_URL;
    process.env.APP_URL = appUrl;
    try {
      const mod = await import(`../next.config.mjs?hsts=${bust}`);
      const rules = await mod.default.headers();
      return rules[0].headers.map((h: { key: string }) => h.key);
    } finally { process.env.APP_URL = prev; }
  };

  const httpKeys = await load('http://192.168.0.18:3000', 1);
  assert.ok(!httpKeys.includes('Strict-Transport-Security'),
    'HTTP 站点仍在发 HSTS —— 对方浏览器会被钉死在 https,联调直接报 SSL 错误且不会自愈');

  const httpsKeys = await load('https://example.com', 2);
  assert.ok(httpsKeys.includes('Strict-Transport-Security'),
    'HTTPS 站点不发 HSTS 了 —— 别为了修联调把生产的安全头一起关掉');

  // 其余基线安全头两种情况下都必须在(防止「改 HSTS 顺手删掉别的」)
  for (const k of ['X-Frame-Options', 'X-Content-Type-Options', 'Referrer-Policy']) {
    assert.ok(httpKeys.includes(k) && httpsKeys.includes(k), `基线安全头 ${k} 丢了`);
  }
});

// ── 2026-07-30:会话 Cookie 的 Secure 判据 ────────────────────────────────────
// 起因:游戏方在自己机器上用 `http://192.168.0.18:3000` 登录不进去。
// 真相是**登录服务端成功、Cookie 被浏览器丢掉** —— `Secure` 的 Cookie 在非 HTTPS 页面
// 会被直接丢弃,唯一例外是 `localhost`(浏览器当安全上下文)。
// **同一份构建,我方 localhost 全绿、对方换个地址全废** —— 本机验证天然覆盖不到。
//
// 判据必须 **fail-closed**:只有明确声明本站走明文 HTTP 才关 Secure;
// 没配 / 配错 / 配成 https 一律保留 —— 让「运维忘了配」的后果是不方便,而不是票据裸奔。
test('会话 Cookie 的 Secure:仅在明确声明明文 HTTP 时关闭,其余一律保留', async () => {
  const { cookieSecure } = await import('../src/lib/cookieSecurity');
  const prevEnv = process.env.NODE_ENV;
  const prevUrl = process.env.APP_URL;
  const set = (env: string, url: string | undefined) => {
    (process.env as Record<string, string | undefined>).NODE_ENV = env;
    if (url === undefined) delete process.env.APP_URL; else process.env.APP_URL = url;
  };
  try {
    set('production', 'http://192.168.0.18:3000');
    assert.equal(cookieSecure(), false, '明确声明明文 HTTP 时仍加 Secure —— 局域网/裸 IP 访问会登不进去');

    set('production', 'https://example.com');
    assert.equal(cookieSecure(), true, 'HTTPS 站点丢了 Secure —— 会话票据可被明文嗅探');

    set('production', undefined);
    assert.equal(cookieSecure(), true, '站点地址未配时没保留 Secure —— 判据必须 fail-closed');

    set('production', 'HTTP://X'); // 大写不算声明,按未知处理
    assert.equal(cookieSecure(), true, '非小写 http:// 前缀被误判成明文声明 —— 应按未知走保守分支');
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
    if (prevUrl === undefined) delete process.env.APP_URL; else process.env.APP_URL = prevUrl;
  }
});

// 两个会话模块必须用同一份判据 —— 各判一次的话,改了玩家端忘了后台,
// 表现是「玩家能登、运营登不进」,而且只在非 localhost 才现形。
// 2026-08-17 补 `src/middleware.ts`:它种的三个 cookie(访客 `bs_av` / 访问 `bs_vis` /
// 待定归因 `bs_acq`)一直用着被取代的旧判据 `NODE_ENV === 'production'`,而这条守卫
// 只点了两个会话文件的名 —— **漏的那一处不在清单里,守卫就永远不会红**。
// 演示站转明文 http 后现形:三个 cookie 全被浏览器丢弃,零报错;`bs_acq` 一丢,
// 推广链接带来的注册就认不回推荐人,代理佣金凭空少掉(比 UV 虚高贵得多)。
// 2026-08-18 第三次漏,这次把守卫本身改掉 —— **不再点名文件**。
//
// 前两版是「逐个列出要检查的文件」:先只有两个会话模块,08-17 补进 middleware,
// 而 08-18 又发现验证码那张 `bs_captcha` 也在自己判 —— 它单独长在一个路由文件里,
// 不在名单上,于是守卫**一次都没红过**。上一版注释里明明写着「漏的那一处不在清单里,
// 守卫就永远不会红」,然后照样又漏了一次:**因为那句话写在注释里,而清单还是手写的。**
//
// 所以判据反过来:**扫出所有种 cookie 的地方,逐个要求走共享判据**;
// 新增落点自动进扫描面,不需要谁记得回来改这张名单。
//
// 验证码那次的表现:出图时种下的 `bs_captcha` 带着 Secure、在明文站被浏览器丢弃,
// 提交注册时服务端找不到那道题 → **恒报「验证码错误」**,换多少张都没用,而 https 与本地全绿。
test('每一处种 cookie 的地方都必须走共享 Secure 判据(扫描式,不点名)', () => {
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/);
  assert.ok(files.length > 200, `扫描面异常小:${files.length}`);

  // 只看**代码行**:本文件与被扫文件的注释里都会写到旧判据的名字(纪律 ②ʸ)。
  const codeOf = (f: string) => readFileSync(f, 'utf8').split('\n')
    .filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
    .join('\n');

  // ① 找出所有种 cookie 的文件。`maxAge: 0` 那种是**清除**,不带 secure 是对的,豁免。
  const setters = files.filter((f) => {
    const c = codeOf(f);
    return /cookies\(\)\.set\(|\.cookies\.set\(/.test(c) && !/maxAge: 0/.test(c);
  });
  assert.ok(setters.length >= 4,
    `扫到的 cookie 写入点只有 ${setters.length} 个 —— 扫描面塌了,下面的断言会空转(应至少含会话/后台会话/middleware/验证码四处)`);

  // ② 每一处都必须引入共享判据。**不检查具体写法** —— middleware 是赋值给变量再传下去,
  //    逐行匹配 `secure: cookieSecure()` 会漏掉它(上一版就为此单独加了一条特例)。
  for (const f of setters) {
    assert.match(codeOf(f), /cookieSecure/, `${f} 种了 cookie 但没走共享 Secure 判据`);
  }

  // ③ 反向「全 src 不许再出现旧判据用于 secure」已并进 test/singleSiteRegistry.test.ts G2-23(2026-09-11 T09)。
  //    ① ② ④ 留在这里:它们先要「找出所有种 cookie 的文件」再逐个查,不是「写法 → 允许名单」那个形状。

  // ④ 四个已知落点必须都在扫描结果里 —— 只断言数量的话,某个文件改名/搬家会被存量掩盖。
  for (const f of ['src/lib/session.ts', 'src/lib/adminSession.ts', 'src/middleware.ts', 'src/app/api/captcha/route.ts']) {
    assert.ok(setters.includes(f), `已知的 cookie 落点 ${f} 不在扫描结果里 —— 扫描口径漏了它`);
  }
});
