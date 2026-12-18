import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  playerNoFrom, isValidPlayerNo, looksLikePlayerNo,
  PLAYER_NO_MIN, PLAYER_NO_MAX, PLAYER_NO_LEN, PLAYER_NO_RE,
} from '../src/lib/playerNoSpec';

// ── 玩家编号(2026-08-29 用户拍板:10 位数字、注册时分配)────────────────────
//
// 存在的理由:`User.id` 是 25 位 cuid,人念不出、抄不动,玩家端一处都没展示过、
// 后台搜索也不认它 —— 于是客服只能按**用户名**找人,而用户名能随时改、
// 改完旧名立刻被别人占用。编号补的是「一个人能读能念的稳定标识」。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

test('① 永远是 10 位、首位非 0 —— 前导零会被 Excel/工单系统吃掉', () => {
  // 允许前导零的话,`0123456789` 经过一次表格就变成 9 位,客服拿着它永远查不到人,
  // 而两边都以为自己抄对了。
  for (const r of [0, 0.5, 0.999999, 0.000001, 1]) {
    const no = playerNoFrom(() => r);
    assert.equal(no.length, PLAYER_NO_LEN, `rand=${r} 生成了 ${no.length} 位`);
    assert.ok(PLAYER_NO_RE.test(no), `rand=${r} 生成了不合法的号:${no}`);
    assert.ok(!no.startsWith('0'), `rand=${r} 生成了前导零:${no}`);
  }
  // 两端边界正好落在区间上。
  assert.equal(playerNoFrom(() => 0), String(PLAYER_NO_MIN));
  assert.equal(playerNoFrom(() => 0.9999999999), String(PLAYER_NO_MAX));
  // **契约被违反时也不许越界**:rand 返回 1 会算出 11 位,而 11 位的号是静默错。
  assert.equal(playerNoFrom(() => 1), String(PLAYER_NO_MAX));
});

test('② 形态校验:只认完整的 10 位', () => {
  assert.ok(isValidPlayerNo('1000000000'));
  assert.ok(isValidPlayerNo('9999999999'));
  assert.ok(!isValidPlayerNo('0123456789'), '首位 0 不该合法');
  assert.ok(!isValidPlayerNo('123456789'), '9 位不该合法');
  assert.ok(!isValidPlayerNo('12345678901'), '11 位不该合法');
  assert.ok(!isValidPlayerNo('123456789a'), '含字母不该合法');
  assert.ok(!isValidPlayerNo(null));
});

test('③ 搜索:完整编号走精确,残缺数字仍走模糊', () => {
  // 编号也走 contains 的话,输了完整编号仍会捞出一堆「名字里恰好含这串数字」的人 ——
  // 而编号存在的意义就是无歧义定位到一个人。
  assert.ok(looksLikePlayerNo('1000000000'));
  assert.ok(looksLikePlayerNo('  1000000000  '), '首尾空白不该影响判定(运营是粘贴进来的)');
  // 不完整的数字**必须仍走模糊** —— 他可能在搜名字里带数字的玩家。
  assert.ok(!looksLikePlayerNo('10000'), '5 位数字应当仍按关键字模糊查');
  assert.ok(!looksLikePlayerNo('vip888'));
});

test('④ 随机不自增 —— 自增会泄露平台规模与增长速度', () => {
  // 玩家看到自己是 1000000042 就知道这个站总共只有几十个人。
  // 博彩站尤其忌讳:玩家判断一个站值不值得存钱,看的就是「有多少人在玩」。
  // 生成器 2026-08-29 拆进 `playerNoGen.ts`(`prisma/seed.ts` 也要用它,
  // 而 seed 用自己的 PrismaClient,不该被拖进 `lib/prisma` 那条引用链)。
  const gen = strip(read('src/lib/playerNoGen.ts'));
  const src = strip(read('src/lib/playerNo.ts'));
  // ⚠️ 别扫 `++` —— 重试循环的 `i++` 会命中它(第一版就是这么误报的)。
  // 真正要挡的是「编号由上一个号推出来」:数据库自增、序列、或读最大值 +1。
  for (const [name, t] of [['生成器', gen], ['分配层', src]] as [string, string][]) {
    assert.ok(!/autoincrement|nextval/i.test(t), `${name}把编号改成数据库自增了`);
    assert.ok(!/max.*playerNo|playerNo.*max|orderBy.*playerNo/i.test(t),
      `${name}从「当前最大值」推编号 —— 那和自增一样会泄露规模`);
  }
  // **加密级随机**:可预测的编号 = 可枚举的玩家名单。
  assert.match(gen, /crypto\.randomBytes/, '没用加密级随机源');
  assert.ok(!/Math\.random/.test(gen), '用了 Math.random —— 编号可预测,「按编号找人」会变成「按编号枚举人」');
  // **规则只有一处**:分配层不许自己再写一份生成逻辑。
  assert.ok(!/randomBytes|Math\.random/.test(src), '分配层又自己写了一份随机源 —— 库里会混着两种形态的号');
  // ⚠️ 生成器**不许带 server-only**:seed 与回填脚本在普通 Node 下跑它。
  // ⚠️ 扫 `gen`(已剥注释)不是原文 —— 文件头注释里正写着「**无 `server-only`**」,
  // 连注释一起扫会把「说明它没有」当成「它有」而红(本仓第八次同类,纪律 ②ʸ)。
  assert.ok(!/server-only/.test(gen),
    'playerNoGen 带上了 server-only —— seed 就用不了它,只能自己再写一份规则');
  // 随机源从参数传进来,口径层才能是纯函数、可喂确定值跑单测。
  const spec = strip(read('src/lib/playerNoSpec.ts'));
  assert.ok(!/crypto|Math\.random/.test(spec), '口径层自己取随机数了 —— 它就不再可单测');
});

test('⑤ 唯一性由数据库约束当裁判,不由「先查再插」', () => {
  // 先 findUnique 再 create 的写法在并发下会双双查到「没人用」然后一起插入 ——
  // 而注册正是高峰期天然并发的路径。
  const schema = read('prisma/schema.prisma');
  const block = schema.slice(schema.indexOf('model User {'), schema.indexOf('model Session'));
  assert.match(block, /playerNo\s+String\?\s+@unique/, 'playerNo 没有唯一约束 —— 撞号重试就没有裁判了');

  const reg = strip(read('src/app/api/auth/register/route.ts'));
  // 撞号重试:**只对编号重试**,用户名撞了要原样抛给 409(那是玩家该看到的「已被注册」)。
  assert.match(reg, /PLAYER_NO_MAX_TRIES/, '注册没有撞号重试 —— 撞一次就是注册接口 500');
  // ⚠️ 钉**判定本身**,不钉「文件里出现过 onPlayerNo」—— 那个变量在上一行声明,
  // 把它从 if 条件里拿掉之后声明还在,断言照样为真(证伪当场抓到)。
  assert.match(reg, /=== 'P2002' && onPlayerNo\) continue/,
    '重试没有区分「撞的是编号还是用户名」—— 用户名撞了会被吞成重试,玩家看不到「该账号已被注册」');
  assert.match(reg, /playerNo,/, '注册没有分配编号');
  // 密码哈希在重试循环之外:bcrypt 是这条路径最慢的一步,放进去每次撞号都要重算。
  // ⚠️ 位置比较要在**函数体内**做:`PLAYER_NO_MAX_TRIES` 先在 import 行出现,
  // 拿全文件比的话永远是「import 在前」,断言恒假(第一版就是这么红的)。
  const body = reg.slice(reg.indexOf('export async function POST'));
  assert.ok(body.indexOf('const passwordHash = await hashPassword') < body.indexOf('for (let i = 0; i < PLAYER_NO_MAX_TRIES'),
    'bcrypt 被放进了重试循环里 —— 每撞一次号就要重算 100ms');
});

test('⑥ 存量:可空 + 幂等回填 + 跑完自检,且展示层不许假设它有值', () => {
  // 随机值做不了数据库默认值 —— 加列那一刻库里已有的玩家全是 null。
  const bf = strip(read('scripts/playerno-backfill.ts'));
  assert.match(bf, /where: \{ playerNo: null \}/, '回填不是只补空的 —— 会覆盖已发出去的编号');
  // **不许「跑完了」就当「补齐了」**:循环里任何一次静默失败都会留下 null,而脚本照常退出。
  assert.match(bf, /stillNull \|\| malformed \|\| distinct !== after\.length/, '回填没有收尾自检');
  assert.match(bf, /throw new Error/, '自检不通过时没有让脚本失败 —— 那等于没有自检');

  // 展示层:null 要显式处理。玩家端整个不渲染(显示「编号:—」只会让他去问客服),
  // 后台显示「编号未分配」(运营需要知道这个人为什么搜不到)。
  //
  // 2026-08-29 用户要求三处都展示编号,null 的处理**收进共用组件** ——
  // 三处各判一遍的形态是「有一处忘了判,存量账号那里渲染出一个空的『编号 』」。
  const badge = strip(read('src/components/ui/PlayerIdentity.tsx'));
  assert.match(badge, /if \(!value\) return null;/, '共用组件没处理 null —— 会渲染一个空编号');
  const admin = strip(read('src/app/admin/users/UsersManager.tsx'));
  assert.match(admin, /u\.playerNo \?\? '编号未分配'/, '后台没处理 null');
});

test('⑦ 接线:读侧带出、搜索认它、两端都展示', () => {
  // 纯函数守卫不覆盖接线(纪律 ②⁗):生成器写对、没接进列表,客服照样搜不到人。
  const list = strip(read('src/lib/adminUserList.ts'));
  assert.match(list, /playerNo: u\.playerNo/, '列表读侧没带出编号');
  // ── 搜索要匹配的每一维**各钉一条**(纪律 ②⁷)────────────────────────────
  // 证伪当场抓到:把 email 那一维删掉,原先只有「提示文案」那条断言,**全绿** ——
  // 也就是说「客服搜不到玩家邮箱」这个缺陷可以被静默改回去。提示文案与真判定是两件事。
  for (const [name, field] of [
    ['账号', 'username'], ['Telegram', 'telegram'], ['展示写法', 'displayName'],
    // 邮箱恰恰是找回密码流程里唯一的凭据,也是「协助重置密码」核身时最该核对的东西。
    ['邮箱', 'email'],
  ] as [string, string][]) {
    assert.ok(list.includes(`{ ${field}: { contains: q`),
      `搜索不再匹配${name} —— 运营拿着它搜不到人,而搜索框提示还写着能搜`);
  }
  assert.match(list, /looksLikePlayerNo\(q\)\s*\n?\s*\?\s*\{ playerNo: q \}/, '搜索没有「完整编号走精确查」这一支');
  // 大小写统一之后展示写法与登录键可能不同,搜索要两个都认 —— 运营抄的是玩家自称的写法。
  assert.match(list, /displayName: \{ contains: q/, '搜索不认展示写法 —— 玩家自称的名字搜不到');
  const admin = read('src/app/admin/users/UsersManager.tsx');
  // 搜索框提示 2026-08-29 加了邮箱那一维。**逐维各钉一条**(纪律 ②⁷):
  // 合成一条正则的话,少提示其中一维照样绿,而运营不会去试他不知道能搜的东西。
  for (const w of ['账号', '昵称', '邮箱', '玩家编号']) {
    assert.ok(admin.includes(w), `搜索框提示里没有「${w}」—— 运营不会去试他不知道能搜的东西`);
  }
  // ── 三个玩家可见的落点各钉一条(2026-08-29 用户逐处指定)──────────────────
  // 纪律 ②⁷:一条断言盖多个落点时,少一个照样绿 —— 而「少的那一处」正是玩家
  // 报不出编号的那一处。
  for (const [name, file, re] of [
    ['移动端「我的」', 'src/app/(member)/account/page.tsx', /playerNo=\{user\.playerNo\}/],
    ['桌面个人中心左栏', 'src/app/(member)/layout.tsx', /playerNo=\{user\.playerNo\}/],
    ['个人资料页', 'src/app/(member)/account/profile/page.tsx', /playerNo=\{user\.playerNo\}/],
  ] as [string, string, RegExp][]) {
    assert.match(strip(read(file)), re, `${name}没把编号传下去 —— 玩家在这一页看不到自己的编号`);
  }
  // 三处都必须**用同一个组件**渲染,不许各写一遍(格式必漂:有的带前缀有的不带、字号不一)。
  for (const f of [
    'src/app/(member)/account/UserCard.tsx',
    'src/components/aurora/MemberMenu.tsx',
    'src/components/account/ProfileForm.tsx',
  ]) {
    assert.match(strip(read(f)), /<PlayerNo /, `${f} 没用共用的编号组件`);
  }
});

test('⑧ 唯一索引只能人工建一次:workflow 不许为省事加 --accept-data-loss', () => {
  // `prisma db push` 把「给已有表加唯一约束」归为 might be data loss,不带
  // --accept-data-loss 就报错退出(2026-08-29 实测,**回填之后仍然报**)。
  // 而那个参数是整条发布链唯一的安全边界,不能为这件事破例 ——
  // 所以这一步只能人工做一次,而「人工做一次」漏了的形态是**约束根本不存在且零报错**。
  // 「交接文档写清建索引原文 / 核对命令 / 回填命令」已并进 test/handover.test.ts G1-29 ~ G1-31(2026-09-11 T09)。
  // 反向:不许有人为了省事去 workflow 里加那个参数。
  // ⚠️ **剥注释再扫**:workflow 里正写着一句「绝不许加 --accept-data-loss」的警告注释,
  // 连注释一起扫会把「禁止它」当成「用了它」而红(本仓第七次同类,纪律 ②ʸ)。
  const wf = read('.gitea/workflows/deploy.yml').split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');
  assert.ok(!/accept-data-loss/.test(wf),
    'workflow 里真的用上了 --accept-data-loss —— 那是整条链唯一的安全边界');
});

test('⑨ VIP 胶囊两端同一份样式 —— 用户 2026-08-29 要求移动端对齐桌面', () => {
  // 改之前:移动端是淡色胶囊 + 皇冠图标 + 12px,桌面是金色渐变 + 等宽 + 9.5px ——
  // 同一个玩家在手机和电脑上看到的等级标识长得完全不一样。
  const strip2 = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
  const badge = strip2(readFileSync(new URL('../src/components/ui/PlayerIdentity.tsx', import.meta.url), 'utf8'));
  // 样式只在共用组件里出现一次 —— 两处各写一份的话,下次改版只会改到其中一处。
  assert.match(badge, /linear-gradient\(135deg,#F7C948,#F59E0B\)/, 'VIP 胶囊的配色不在共用组件里了');
  assert.ok(!/Outlined|<svg/.test(badge), 'VIP 胶囊里加了图标 —— 桌面那版没有图标,加了就不一致了');
  for (const f of ['src/app/(member)/account/UserCard.tsx', 'src/components/aurora/MemberMenu.tsx']) {
    const src = strip2(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
    assert.match(src, /<VipBadge /, `${f} 没用共用的 VIP 胶囊`);
    // ⚠️ 只扫 VIP 那对**独有的**配色。第一版还扫了 `au-chip.*au-tag`,
    // 而那是菜单角标的配色(`badgeStyle` 的 accent 档)—— 与 VIP 胶囊毫无关系,
    // 断言当场误报(证伪时抓到)。**判据要认得出「这段样式属于谁」。**
    assert.ok(!/F7C948|F59E0B/.test(src), `${f} 又自己写了一份 VIP 胶囊配色`);
  }
  // 移动端可点(那边没有左菜单,胶囊是进 VIP 页的入口之一);
  // 桌面不传 href —— 左栏本来就有「VIP 俱乐部」菜单项,再让胶囊可点就是同一入口一屏两处。
  assert.match(strip2(readFileSync(new URL('../src/app/(member)/account/UserCard.tsx', import.meta.url), 'utf8')),
    /<VipBadge label=\{vipLabel\} href="\/vip" \/>/, '移动端的 VIP 胶囊不再可点 —— 那是它进 VIP 页的入口之一');
  assert.match(strip2(readFileSync(new URL('../src/components/aurora/MemberMenu.tsx', import.meta.url), 'utf8')),
    /<VipBadge label=\{vipLabel\} \/>/, '桌面的 VIP 胶囊变成可点了 —— 与左栏的「VIP 俱乐部」重复');
});

test('⑩ 建号即分配 —— seed 与注册两条路都不许留下「编号未分配」的账号', () => {
  const strip3 = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  const seed = strip3(readFileSync(new URL('../prisma/seed.ts', import.meta.url), 'utf8'));
  // 不分配的话,首次部署跑完 seed 得到的是一个「编号未分配」的玩家 ——
  // 而正确性不该寄托在「记得跑下一条命令」上(回填命令确实在交接文档里,
  // 但注册路径不需要那样,seed 也不该需要)。
  assert.match(seed, /playerNo: newPlayerNo\(\)/, 'seed 建玩家时没分配编号');
  // ⚠️ **upsert 的 update 分支不许写 playerNo**:seed 可以反复跑,
  // 而编号一旦发给玩家就不能变(他记在本子上、写在工单里)。
  const upsert = seed.slice(seed.indexOf("username: 'player' } },"), seed.indexOf('console.log(\'Seed complete'));
  assert.ok(upsert.length > 50 && upsert.length < 900, '切不出 player 的 upsert —— 守卫在空转');
  const updateArm = upsert.slice(upsert.indexOf('update:'), upsert.indexOf('create:'));
  assert.ok(updateArm.length > 5, '切不出 update 分支');
  assert.ok(!updateArm.includes('playerNo'), 'seed 的 update 分支会改编号 —— 重跑 seed 就把已发出的编号换掉了');
});

test('⑪ 玩家编号要上报中心 —— 不许被顺手剥掉(2026-08-29 用户拍板)', () => {
  // 依据与 `country` 同一条:编号是**标识符**不是判断,玩家自己就看得到、会报给客服;
  // 中心侧靠它在跨实例工单里定位到人(`User.id` 是 25 位 cuid,人抄不动 ——
  // 那正是当初造这个编号的理由)。
  //
  // ⚠️ 「多剥一列」比「漏剥一列」更隐蔽:剥了之后中心侧那个视角静默消失、不报任何错。
  // 而 reporting 那段注释自己写着「捕获登记册断言只查**表级**归属,新增列不会自动红」——
  // 所以这条必须逐列钉。
  const rep = readFileSync(new URL('../src/lib/reporting.ts', import.meta.url), 'utf8');
  const line = rep.split('\n').find((l) => l.trim().startsWith('User: ['));
  assert.ok(line, 'CAPTURE_REDACT.User 那一行找不到了 —— 守卫在空转');
  assert.ok(!line!.includes('playerNo'),
    'playerNo 被加进了 CAPTURE_REDACT —— 中心侧就只剩 25 位 cuid 可用');
  // 前置断言:那一行真的是剥离清单(而不是被改成了别的东西)。
  assert.ok(line!.includes('passwordHash'), 'CAPTURE_REDACT.User 里连 passwordHash 都没有 —— 这行不对');
});
