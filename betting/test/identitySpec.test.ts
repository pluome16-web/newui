import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  normalizeUsername, displayUsername, normalizeOperatorEmail,
  USERNAME_MIN, USERNAME_MAX, USERNAME_RE,
} from '../src/lib/identitySpec';

// ── 登录标识符大小写统一(2026-08-29 用户拍板)────────────────────────────────
//
// 盘点实测:`Admin1` 与 `admin1` 是**两个独立账号**。三个后果:玩家用另一种写法
// 登不进自己的号(且提示是「账号或密码错误」,他会反复试到账号被锁)· 视觉冒充 ·
// 登录精确匹配而后台搜索 insensitive,同一个名字两套口径。
//
// 拍板:**登录不区分大小写,保留玩家输入的原样用于展示**。
// 于是 `username` = 登录键(小写)、`displayName` = 展示写法(原样)。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

test('① 登录键:大小写与首尾空白都不影响「是不是同一个人」', () => {
  for (const v of ['Admin1', 'ADMIN1', 'admin1', '  Admin1  ', 'aDmIn1']) {
    assert.equal(normalizeUsername(v), 'admin1', `「${v}」应当与 admin1 是同一个账号`);
  }
  assert.equal(normalizeUsername(null), '');
  assert.equal(normalizeUsername(undefined), '');
});

test('② 展示写法:保留大小写,只去首尾空白', () => {
  assert.equal(displayUsername('VIP888'), 'VIP888');
  assert.equal(displayUsername('  VIP888  '), 'VIP888');
  // 空输入回落成登录键,**不返回空串** —— 展示名为空的话页面上是一个没有名字的人。
  assert.equal(displayUsername(''), '');
  assert.equal(displayUsername('   '), '');
  assert.equal(displayUsername(null), '');
});

test('③ 用 toLowerCase 而不是 toLocaleLowerCase —— 不变式的语言环境必须固定', () => {
  // 土耳其语环境里 `I`.toLocaleLowerCase() 是 `ı`(无点 i)——
  // 同一个账号在不同服务器上算出两个键,而这件事平时完全看不出来。
  const src = strip(read('src/lib/identitySpec.ts'));
  assert.ok(!/toLocaleLowerCase/.test(src),
    '用了 toLocaleLowerCase —— 登录键会跟着服务器的语言环境变');
  // 只有**两个**直接调用:`normalizeUsername` 与 `normalizeOperatorEmail`。
  // `displayUsername` 的空值回落**复用** `normalizeUsername`,不自己再小写一遍 ——
  // 自己写一遍的话,将来改规范化规则(比如加 Unicode 归一)只会改到其中一处。
  assert.equal((src.match(/toLowerCase\(\)/g) ?? []).length, 2,
    '规范化不再是两个直接调用 —— 多出来的那次多半是有人在别处又写了一遍');
  assert.match(src, /return s \|\| normalizeUsername\(raw\);/,
    'displayUsername 的回落没有复用 normalizeUsername —— 规则改一次只会改到一半');
  // 反向自证:ASCII 输入在任何 locale 下都稳定。
  assert.equal(normalizeUsername('ADMIN1'), 'admin1');
});

test('④ 后台账号邮箱同口径 —— 玩家邮箱早就存小写了,这是把最后一处补齐', () => {
  for (const v of ['Admin@X.com', 'ADMIN@X.COM', '  admin@x.com ']) {
    assert.equal(normalizeOperatorEmail(v), 'admin@x.com');
  }
});

test('⑤ 形态规则三处共用一份 —— 各写一遍必漂', () => {
  assert.equal(USERNAME_MIN, 3);
  assert.equal(USERNAME_MAX, 20);
  assert.ok(USERNAME_RE.test('a_1'));
  assert.ok(!USERNAME_RE.test('a-1'), '连字符不该放行');
  assert.ok(!USERNAME_RE.test('中文'), '非 ASCII 不该放行 —— 登录键的稳定性依赖它');
});

test('⑥ 接线:每个精确匹配点都规范化了,一处都不能漏', () => {
  // 纯函数守卫不覆盖接线(纪律 ②⁗):函数写对、接错地方,故障形态一模一样。
  // **逐个落点各钉一条**(纪律 ②⁷):合并成「至少有一处用了」的话,
  // 漏掉其中一个,那条路仍然能造出大小写重名的账号 —— 而它不报错。
  const points: Array<[string, string, RegExp]> = [
    ['注册', 'src/app/api/auth/register/route.ts', /const username = normalizeUsername\(parsed\.data\.username\)/],
    ['注册·展示名', 'src/app/api/auth/register/route.ts', /const displayName = displayUsername\(parsed\.data\.username\)/],
    ['登录', 'src/app/api/auth/login/route.ts', /const username = normalizeUsername\(parsed\.data\.username\)/],
    ['改名', 'src/app/api/account/username/route.ts', /const username = normalizeUsername\(parsed\.data\.username\)/],
    ['后台按名发通知', 'src/app/api/admin/notifications/route.ts', /username: normalizeUsername\(username\)/],
    ['后台登录', 'src/app/api/admin/auth/login/route.ts', /const email = normalizeOperatorEmail\(parsed\.data\.email\)/],
    ['新建操作员', 'src/app/api/admin/operators/route.ts', /const email = normalizeOperatorEmail\(parsed\.data\.email\)/],
    ['开租户建管理员', 'src/app/api/admin/tenants/route.ts', /const adminEmail = normalizeOperatorEmail\(parsed\.data\.adminEmail\)/],
  ];
  for (const [name, file, re] of points) {
    assert.match(strip(read(file)), re, `${name}没有规范化登录键 —— 这条路仍能造出大小写重名的账号,且不报错`);
  }
  // **写库时不许再用原始输入**:解构里留着 `username` / `email` 的话,
  // 规范化那一行会被后面的同名变量遮蔽,而 typecheck 看不出来。
  assert.ok(!/const \{ username, password/.test(strip(read('src/app/api/auth/register/route.ts'))),
    '注册仍从 parsed.data 解构出 username —— 它会遮蔽规范化后的值');
  assert.ok(!/const \{ email, password, token, side \}/.test(strip(read('src/app/api/admin/auth/login/route.ts'))),
    '后台登录仍从 parsed.data 解构出 email —— 它会遮蔽规范化后的值');
});

test('⑦ 展示写法不许被登录键覆盖 —— 这是本次改动最容易造成的数据损失', () => {
  const ui = strip(read('src/app/(member)/account/profile/page.tsx'));
  // 把小写的登录键塞进输入框的话:玩家什么都没改、只是点了保存,
  // 那个值就被原样提交回去,**展示写法当场没了**。
  assert.match(ui, /username=\{user\.displayName \|\| user\.username\}/,
    '资料页把登录键(小写)传给了表单 —— 玩家点一次保存就会把自己的展示写法抹成小写');
  // 改名接口回给前端的也必须是展示写法,否则界面当场变小写、像被系统改了名。
  const api = strip(read('src/app/api/account/username/route.ts'));
  assert.match(api, /return jsonOk\(\{ username: displayName \}\)/, '改名接口回了登录键而不是展示写法');
  // **只改大小写不算「已被占用」**:`admin1` 想改成 `Admin1` 时,查出来的占用者正是他自己。
  assert.match(api, /if \(username === user\.username\) \{/,
    '没有处理「只改写法不改登录键」—— 玩家永远改不了自己名字的大小写');
});

// ── 后台代改玩家主数据:**只有 Telegram 这一个字段**(2026-08-29 用户拍板)──────
//
// 用户的原话是「后台只能修改 telegram」。这条约束的承重点不在"少做几个输入框",
// 在于**后台不能夺号**:账号名是登录凭据、邮箱是找回密码的凭据,
// 后台能改这两样中的任何一个,就等于后台能把任意玩家的号变成自己的。
//
// 这类缺陷加进来的时候不会有人觉得自己在开后门 —— 它长得像"顺手把编辑框做全一点"。

test('后台能改玩家主数据的动作只有 setTelegram 这一个', () => {
  const src = strip(read('src/app/api/admin/users/route.ts'));
  // 判别联合里的动作全集。变了就要回来重新判一遍"这个新动作动的是不是主数据"。
  const actions = [...src.matchAll(/z\.literal\('([a-zA-Z]+)'\)/g)].map((m) => m[1]).sort();
  assert.deepEqual(actions,
    ['adjust', 'ban', 'bulkBan', 'bulkTag', 'bulkUnban', 'releaseFundsHold', 'setTags', 'setTelegram', 'unban'],
    '后台用户接口的动作集合变了 —— 新动作如果动的是玩家主数据,先回答"后台该不该能改它"');
  // `bulkBan` / `bulkUnban`(2026-09-06):**动的是 `status`,不是主数据** ——
  // 与既有的 `ban`/`unban` 改的是同一列,只是一次改一批。封禁不触碰任何登录或找回凭据,
  // 所以它进这个集合不构成"后台能夺号"。下面那条「写库语句里不许出现账号名/邮箱/昵称」
  // 的守卫会继续扫到它们的 `data: {}`,真写了主数据当场红。
  // `releaseFundsHold`(2026-09-06,T08):动的是 `fundsHoldReason/At/By` 那三列 ——
  // **不是主数据**,一个登录或找回凭据都没碰,所以它进这个集合同样不构成"后台能夺号"。
  // 它自己的风险是另一类(放行之后玩家能把钱提走),由「原因必填 + 服务端校验 + 写审计 +
  // 权限 users.manage」四条管着,守卫在 `test/fundsHold.test.ts`。
});

test('后台的写库语句里不许出现账号名 / 邮箱 / 昵称', () => {
  const src = strip(read('src/app/api/admin/users/route.ts'));
  // 只看真正落库的那几段(`data: { … }`),不看整个文件 ——
  // 文件里出现 `username` 是正常的(审计元数据、查询 select 都会带)。
  const writes = [...src.matchAll(/data:\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.ok(writes.length >= 4, `没扫到写库语句(只找到 ${writes.length} 段),守卫在空转`);
  for (const w of writes) {
    for (const forbidden of ['username', 'email', 'displayName', 'passwordHash', 'playerNo']) {
      assert.ok(!new RegExp(`\\b${forbidden}\\s*:`).test(w),
        `后台在写 ${forbidden} —— 那是登录/找回凭据或不可变身份,后台改得了它就等于能夺号`);
    }
  }
});

test('改 Telegram 要把**改前值**写进审计', () => {
  const src = strip(read('src/app/api/admin/users/route.ts'));
  const i = src.indexOf("action: 'user.setTelegram'");
  assert.ok(i > 0, '没找到改 Telegram 的审计调用');
  const seg = src.slice(i, i + 300);
  // 只记新值的话,一次恶意改动在日志里和一次正常纠错长得一模一样 ——
  // 改前值要进审计:事后追责必须能回答「原来是什么、谁改的」。
  assert.match(seg, /before:\s*target\.telegram/, '审计没记改前值');
  assert.match(seg, /after:/, '审计没记改后值');
});

test('Telegram 的取值口径三处同源,不许各写一个 64', () => {
  // 锚点要落在**那个 zod 声明**上,不能是文件里第一个 `telegram:` ——
  // 后者在 profile 路由里命中的是 GET 的返回体,与取值口径毫无关系(证伪时当场撞到)。
  const paths: Array<[string, string]> = [
    ['src/app/api/auth/register/route.ts', 'const schema = z'],      // 注册时填
    ['src/app/api/account/profile/route.ts', 'const putSchema'], // 玩家自己改
    ['src/app/api/admin/users/route.ts', "z.literal('setTelegram')"], // 后台代改
  ];
  for (const [p, anchor] of paths) {
    const src = strip(read(p));
    const region = regionFrom(src, anchor, null, `Telegram 口径守卫(${p})`);
    const i = region.indexOf('telegram:');
    assert.ok(i >= 0, `${p} 的 ${anchor} 之后没有 telegram 字段声明 —— 守卫锚点丢了`);
    const line = region.slice(i, region.indexOf('\n', i));
    // **逐个落点各钉一条**(纪律 ②⁷):合并成"至少有一处用了共用口径"的话,
    // 其中一处放宽到 max(200) 照样全绿,而那一处正是漏的那个。
    assert.match(line, /TELEGRAM_FIELD/, `${p} 的 telegram 没走共用口径`);
    assert.doesNotMatch(line, /\.max\(\s*\d/, `${p} 自己写了长度上限 —— 放宽一处而其余不知道`);
  }
});

test('抽屉换人时清掉 Telegram 草稿 —— 否则会把 A 的联系方式存到 B 头上', () => {
  const src = strip(read('src/app/admin/users/Profile360Drawer.tsx'));
  // 打开/换人的那个 effect 里必须收编辑态。不清的话:看 A 时点了「改」输了一半,
  // 关掉去看 B,输入框里还挂着 A 的草稿,点保存就写到 B 头上 —— 界面看起来完全正常。
  const i = src.indexOf('if (!open || !userId) return;');
  assert.ok(i > 0, '没找到抽屉的加载 effect —— 守卫锚点丢了');
  const seg = src.slice(i, src.indexOf('}, [open, userId]);', i));
  assert.ok(seg.length > 100, '切出来的片段太短,守卫在空转');
  assert.match(seg, /setTgEditing\(false\)/, '换人时没收起 Telegram 编辑态');
  assert.match(seg, /setTgDraft\(''\)/, '换人时没清掉 Telegram 草稿');
});

test('存完 Telegram 要同时更新抽屉和列表两处', () => {
  const src = strip(read('src/app/admin/users/UsersManager.tsx'));
  const i = src.indexOf('onTelegramSaved=');
  assert.ok(i > 0, '抽屉没接回调 —— 存完列表行还是旧值');
  const seg = src.slice(i, i + 400);
  assert.match(seg, /setP360User\(/, '存完没更新抽屉里那一格');
  assert.match(seg, /setUsers\(/, '存完没更新列表行 —— 关掉抽屉看到的还是旧值');
});

test('空态要认得**每一维**筛选 —— 少一维就会说「本租户没有玩家」', () => {
  // 2026-08-29 实机抓到的形态:选「已封禁」筛出 0 行,而这个租户有 7 个玩家,
  // 空态却说「本租户还没有注册玩家」。运营据此得到的结论是「这个租户没人」。
  // 这类缺陷加一维筛选就复发一次,所以守卫钉的是**判定用到的变量集合**,不是那句文案。
  const src = strip(read('src/app/admin/users/UsersManager.tsx'));
  const decl = regionFrom(src, 'const hasFilter =', '\n', '空态筛选维度守卫');
  // 页面上所有筛选态变量(`flt*` 前缀)+ 搜索词,一个都不能漏。
  const states = [...src.matchAll(/const \[(flt[A-Za-z]+),/g)].map((m) => m[1]);
  assert.ok(states.length >= 3, `没扫到筛选态变量(只有 ${states.length} 个),守卫在空转`);
  for (const v of [...states, 'q']) {
    assert.ok(new RegExp(`\\b${v}\\b`).test(decl),
      `「${v}」这一维没参与空态判定 —— 只用它筛出 0 行时,页面会说「本租户还没有注册玩家」`);
  }
});

// ── 注册时不查联系方式是否被占用(2026-08-30 用户拍板维持现状,ADR-43)──────────
//
// 这条守卫钉的是一个**「不许做的事」**,所以它比别的守卫更需要说清理由 ——
// 红的时候人第一反应是「不就是加个查重吗」,而那正是要拦下的那一步:
//   ① 未验证的填写会占坑:谁都能注册时随手填别人的邮箱/Telegram 且从不验证,
//      真正的主人**永远绑不上自己的** —— 而找回密码只认已验证的邮箱,等于把他的找回通道堵死;
//   ② 「该邮箱已被占用」这句提示本身是一台**枚举器**。
// 邮箱的唯一性另有归宿:判在「验证通过」那一刻(advisory 锁内),不是注册那一刻。

test('注册路由只查账号重名,不查邮箱/Telegram 是否被占用(ADR-43)', () => {
  const src = strip(read('src/app/api/auth/register/route.ts'));
  // 先钉住「账号那一条还在」—— 没有它的话,下面的负向断言在一个查重全被删光的
  // 文件上照样绿,而那是另一个缺陷(重名账号登不进来)。
  assert.match(src, /tenantId_username:\s*\{/, '账号查重没了 —— 重名账号会登不进来');

  // 负向断言按锚点取片段:锚点取不到直接炸,不许切出空串静默变绿(纪律 ②ᵃ)。
  const body = regionFrom(src, 'export async function POST', null, 'ADR-43 守卫');
  assert.ok(body.length > 500, '切出来的片段太短,守卫在空转');
  // 判定方式:把每一处「去 user 表找人」的调用切出一段,看它提不提这两个字段。
  // **不要用 `email\s*:` 这种「键后面跟冒号」的正则** —— 对象字面量的简写形式
  // (`where: { tenantId, email }`)没有冒号,证伪时当场撞到:注入一整段邮箱查重,
  // 守卫全绿。判「这段文字里出现过这个词」才是对的。
  const lookups = [...body.matchAll(/prisma\.user\.(findUnique|findFirst|findMany|count)\s*\(/g)]
    .map((m) => body.slice(m.index!, m.index! + 220));
  assert.ok(lookups.length >= 1, '一处 user 表查询都没扫到 —— 守卫在空转');
  for (const [field, why] of [
    ['email', '邮箱'],
    ['telegram', 'Telegram'],
  ] as const) {
    for (const seg of lookups) {
      assert.ok(!new RegExp(`\\b${field}\\b`).test(seg),
        `注册时按${why}去 user 表找过人 —— 这会制造占坑与枚举两个缺陷,推翻前先读 ADR-43 末尾三问`);
    }
  }
});

test('邮箱唯一性仍然存在,只是判在「验证通过」那一刻', () => {
  // ADR-43 的成立依赖这一半还在:注册不查重**不等于**邮箱可以随便重。
  // 这一条没了的话,ADR-43 就从「换了个判定位置」变成「根本没有唯一性」。
  const src = strip(read('src/lib/emailVerify.ts'));
  // ⚠️ 两条都带词尾边界:`emailVerifiedAt` 是 `emailVerifiedAtX` 的**前缀**,
  // 不加 `\b` 的话把字段改个名照样绿(证伪时当场撞到 —— 与「改后缀不算破坏锚点」同一个坑)。
  assert.match(src, /\bpg_advisory\w*\b/i, '验证那一刻的串行化锁没了');
  assert.match(src, /\bemailVerifiedAt\b/, '已验证邮箱的唯一性判定没了');
});
