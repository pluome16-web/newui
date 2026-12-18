import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { isLaunched, launchGapLabel, pendingLaunchSteps } from '../src/lib/tenantLaunch';
import { matchesAdminQuery, VENDOR_SUB_PREFIX } from '../src/lib/adminGameListSpec';
import { regionFrom } from './sliceAt';
import { changelogEntries } from '../scripts/changelog-slice.mjs';

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// 2026-08-27 逐模块盘点「平台创建租户」的产物。这一批修的四件事里,有三件的失败形态
// 都是**静默的**(不报错、页面照常渲染、只是没人能用),所以每一件都要有会红的东西。


/** 剥掉 `useEffect(...)` 的整个实参(含函数体)—— 它只在浏览器跑,不属于渲染路径。 */
function stripEffects(src: string): string {
  let out = '';
  let i = 0;
  for (;;) {
    const k = src.indexOf('useEffect(', i);
    if (k < 0) { out += src.slice(i); break; }
    out += src.slice(i, k);
    let depth = 0;
    let j = k + 'useEffect'.length;
    for (; j < src.length; j++) {
      if (src[j] === '(') depth++;
      else if (src[j] === ')') { depth--; if (depth === 0) { j++; break; } }
    }
    i = j;
  }
  return out;
}

test('① 开张判定:三条都满足才算开张', () => {
  // 2026-08-27 从两条变三条:新租户默认**一款游戏都没授权**(用户拍板),
  // 而授权是平台自己的动作、排在租户上架之前。
  const ok = { domains: 1, allowedGames: 1, publishedGames: 1 };
  assert.equal(isLaunched(ok), true);
  for (const missing of ['domains', 'allowedGames', 'publishedGames'] as const) {
    assert.equal(isLaunched({ ...ok, [missing]: 0 }), false, `缺 ${missing} 时不该算开张`);
  }
  const fresh = { domains: 0, allowedGames: 0, publishedGames: 0 };
  assert.equal(pendingLaunchSteps(fresh).length, 3, '刚开完户应该是三步');
  // **顺序承重**:授权必须排在上架之前 —— 反了的话清单会让平台去催一件对方做不到的事。
  assert.deepEqual(pendingLaunchSteps(fresh).map((s) => s.key), ['domain', 'grant', 'publish']);
  assert.equal(launchGapLabel(ok), null);
  assert.match(launchGapLabel(fresh)!, /域名/);
});

test('② 待办的落点必须是详情页真实存在的 Tab —— 否则点了不动,而两边代码单看都对', () => {
  // 2026-08-27 详情页拆成 Tab 之后,落点从**锚点**改成 **Tab key**:
  // 锚点在拆 Tab 之后会静默失效(目标可能在一个没渲染的 Tab 里,点了什么都不会发生),
  // 而两边代码单看都对 —— 这正是这条守卫存在的形态。
  const detail = read('src/app/platform/tenants/[id]/TenantDetailClient.tsx');
  // `key` 与 `label` 之间可以夹注释(合并 Tab 那次就夹了一段)—— 不放行的话
  // 这条守卫会**因为写了注释而漏掉一个 Tab**,然后报「点了不会动」,指的却是错的地方。
  const tabs = [...detail.matchAll(/key: '(\w+)',\s*(?:\/\/[^\n]*\n\s*)*label: '/g)].map((m) => m[1]);
  // 2026-08-28 概览与基础配置合并,现存三个 Tab。这个数只防「正则失配 → 守卫空转」,
  // 不是「必须有 N 个 Tab」的产品约束。
  assert.ok(tabs.length >= 3, `只解析出 ${tabs.length} 个 Tab —— 守卫在空转`);
  const steps = pendingLaunchSteps({ domains: 0, allowedGames: 0, publishedGames: 0 });
  assert.ok(steps.length >= 2, '切不出待办步骤 —— 守卫在空转');
  for (const st of steps) {
    assert.ok(tabs.includes(st.tab),
      `待办「${st.label}」指向 Tab「${st.tab}」,而详情页只有 ${tabs.join('/')} —— 点了不会动`);
  }
  // 服务端必须解析 `?tab=`:客户端读 window.location 会让两侧首渲染取值不同(水合失败)。
  const page = read('src/app/platform/tenants/[id]/page.tsx');
  assert.match(page, /searchParams\.tab/, '页面没有在服务端解析 ?tab= —— 分享出去的链接落不到那个 Tab');
  for (const st of steps) {
    assert.ok(page.includes(`'${st.tab}'`), `页面的合法 Tab 白名单里没有「${st.tab}」—— 分享链接会回落到概览`);
  }
});

test('②b 租户详情页只留平台自己的事 —— 租户自治的参数不许回流', () => {
  // 用户 2026-08-27 拍板撤掉三块,理由不是「太长」而是**责任人不对**:
  //  · 推广返佣:租户自己配的经营参数,平台看它既看不全(要逐个租户点进去)、
  //    又管不着;代码里原来写的理由是「返佣从平台账户出账」,而实测入账走的是
  //    **该租户自己的 EXTERNAL 账户**,没有平台账户参与 —— 理由不成立。
  //  · 「AI 未接住的需求」:平台只看得到一个数字,明细「只有租户自己看得到」——
  //    一个点不进去的数,运营看到之后无事可做。
  //  · 主题色:租户在自己后台就能改(`admin/settings`),平台这份是重复入口。
  const panel = read('src/app/platform/tenants/TenantConfigPanel.tsx');
  const code = panel.replace(/\{?\/\*(?:(?!\*\/)[\s\S])*?\*\/\}?/g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  // ⚠️ **判据钉结构标记,不钉那几个词**(2026-08-27 当场栽了一次):页面上留着一句
  // 正确的说明「品牌外观、庄家优势、推广返佣、VIP 等级都由租户在自己后台配置」——
  // 它说的正是「这里没有它」,而按词扫的守卫分不出**主张**和**对主张的引用**
  // (纪律 ②ʸ)。所以扫被撤掉那几块**独有的渲染标记**。
  for (const [needle, why] of [
    ['推广返佣(只读)', '返佣是租户自治的经营参数,平台这里不展示'],
    ['「AI 说做不到」条数', '平台只看得到一个点不进去的数字'],
    ['name="primaryColor"', '主题色归租户自己配,平台不代管'],
  ] as const) {
    assert.ok(!code.includes(needle), `租户详情的基础配置里又出现了「${needle}」—— ${why}`);
  }
  // 数据也不该再取:控件撤了而请求还在,是「看不见的重复取数」。
  assert.doesNotMatch(code, /setLoyalty\(|setCantDoCount\(/,
    '撤掉的块还在取数 —— 控件没了、请求还在,属于看不见的浪费');
  // **控件撤了,提交体也必须撤**:留着的话平台每次保存都会静默写一次它已经不显示的字段,
  // 把租户调过的颜色覆盖掉,而两边界面都看不出来。
  assert.doesNotMatch(code, /primaryColor: values\./,
    '主题色控件已撤,提交体里却还带着它 —— 平台保存会覆盖租户自己设的颜色');
});

test('②c 「主题色」已整条删除:控件 · 提交体 · 接口三处都不许剩', () => {
  // 2026-08-31 用户拍板删掉。它是**假配置面**(字段在、控件在、没人读):
  // 说明写着「管后台自己那套界面」,而后台主色是 `AdminProviders.ADMIN_PRIMARY` 这个常量,
  // 运营配什么颜色都不会变一个像素(当时玩家端读的是另一项配色,那一项也已于 2026-09-19 退役)。
  //
  // **三处各钉一条,不合并**(纪律 ②⁷):合成「至少有一处没有」的话,
  // 只删控件而留下提交体,或只删提交体而接口照收,都会照样绿 —— 而那正是"只是画上去的"那种形态。
  const strip = (x: string) => x.replace(/\{?\/\*(?:(?!\*\/)[\s\S])*?\*\/\}?/g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  const form = strip(read('src/app/admin/settings/SettingsForm.tsx'));
  const api = strip(read('src/app/api/admin/tenant/route.ts'));

  // ① 控件
  assert.doesNotMatch(form, /name="primaryColor"/, '租户后台又出现了「主题色」控件 —— 它配了不生效');
  assert.doesNotMatch(form, /ColorPicker/, '取色器又回来了');
  // ② 提交体(控件没了而 body 还带着它,是看不见的写入)
  assert.doesNotMatch(form, /primaryColor:/, '站点基础的保存体里仍在提交主题色');
  // ③ 接口(只在界面上撤 = 画上去的;直接打接口照样能写)
  assert.doesNotMatch(api, /primaryColor: z\./, '接口的 zod 仍然接受 primaryColor');
  assert.doesNotMatch(api, /cfg\.primaryColor\s*=/, '接口仍然把 primaryColor 写进 config');

  // ④ 勘误(2026-09-19):这里原来钉的是「读侧回退必须还在 + 配色回显走真实口径」。
  // PO 当日拍板玩家端配色只认前台换肤面板,租户后台那一项连同读侧整体退役
  // (PRD 2026-09-19-player-skin-switcher §3.2),两条断言随之反转成「不许再有」:
  // 留着读侧 = 库里旧值还在悄悄决定玩家看到什么,而后台已经没有地方能改它。
  assert.ok(!existsSync('src/lib/fggScheme.ts'), '已退役的配色纯层文件又回来了');
  assert.doesNotMatch(form, /fggScheme|resolveScheme/, '已退役:站点设置表单里又出现了玩家端配色的回显或提交');
  assert.doesNotMatch(api, /fggScheme/, '已退役:接口又开始接收玩家端配色');
});

test('②d Logo 两个槽的说明按「哪一端」写,不按已删除的侧栏展开/收起写', () => {
  // 2026-08-31 用户指出:文案还写着「侧栏 Logo · 展开态 / 收起态」,而那个桌面侧栏
  // 2026-07-25 就删了 —— 运营会去找一个不存在的开关。现在两个槽是**两端各一个**:
  // 长方形给 Web(桌面顶栏)、正方形给移动端(移动顶栏)。
  const raw = read('src/app/admin/settings/SettingsForm.tsx');
  // **只看运营看得见的那一面**:注释里保留着"原文写……"的勘误留痕(纪律 ②ʸ),
  // 整份文件扫的话那段留痕自己会把守卫点红。
  const visible = raw.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.ok(visible.includes('label="Logo · 长方形(Web 端)"'), 'Web 端那个槽的标题没说清是哪一端');
  assert.ok(visible.includes('label="Logo · 正方形(移动端)"'), '移动端那个槽的标题没说清是哪一端');
  for (const dead of ['展开态', '收起态', '侧栏 Logo']) {
    assert.ok(!visible.includes(dead),
      `运营看得见的文案里又出现了「${dead}」—— 那是已删除的桌面侧栏留下的说法`);
  }
  // 说明也要各自说清落在哪一端(两条分开钉:合并的话删掉其中一条照样绿)。
  assert.ok(visible.includes('hint="玩家端 Web(桌面)顶栏'), 'Web 槽的说明没写清落点(应写明是 Web / 桌面顶栏)');
  assert.ok(visible.includes('hint="玩家端移动端顶栏'), '移动槽的说明没写清落点(应写明是移动端顶栏)');
  // 消费方确实是按屏宽分的 —— 说明与实现对不上就是新的误导。
  const top = read('src/components/aurora/TopBar.tsx');
  assert.match(top, /logos\.mark/, '移动端不再消费方形 logo,后台的说明就成了空话');
  assert.match(top, /logos\.wide/, 'Web 端不再消费长方形 logo,后台的说明就成了空话');
});

test('③ 进 antd 的文案不许带 markdown 星号(会显示成字面星号)', () => {
  // 仓库为这条栽过一次(docs/operations.md「已按此法验收过的页面」第一行)。
  for (const s of pendingLaunchSteps({ domains: 0, allowedGames: 0, publishedGames: 0 })) {
    assert.doesNotMatch(s.label + s.why, /\*\*/,
      `「${s.label}」的文案里有 markdown 星号 —— antd 不解析,会原样显示`);
  }
});

test('④ 密码由别人设的**每一条**路径都要置 mustChangePassword', () => {
  // 「至少有一处」≠「每一处」。这三条是全部「密码不是本人设的」入口:
  //   · 开户时创建租户管理员      · 新建操作员      · 管理员重置他人密码
  // 漏掉任一条,那条路进来的账号就永远带着别人知道的口令,而界面上看不出任何差别。
  const paths: [string, string][] = [
    ['src/app/api/admin/tenants/route.ts', '开户时创建的租户管理员'],
    ['src/app/api/admin/operators/route.ts', '新建操作员'],
    ['src/app/api/admin/operators/[id]/route.ts', '管理员重置他人密码'],
  ];
  for (const [p, what] of paths) {
    const src = read(p);
    assert.ok(/passwordHash/.test(src), `${p} 里没有 passwordHash —— 守卫在空转`);
    assert.ok(/mustChangePassword:\s*true/.test(src),
      `${what}(${p})没有置 mustChangePassword —— 这条路进来的账号不会被要求改密`);
  }
  // 改密接口必须把它清掉,否则改完还被弹回改密页(死循环)。
  const chpwd = read('src/app/api/admin/auth/change-password/route.ts');
  assert.match(chpwd, /mustChangePassword:\s*false/, '改密接口没有清掉 mustChangePassword —— 会改完又被弹回来');
});

test('⑤ 强制改密的闸只有一处,且两侧 layout 都不许自己判', () => {
  // 复制成两份的失败形态:某一侧忘了改 → 那一侧强制改密静默失效。
  const shell = read('src/components/admin/AdminRootLayout.tsx');
  assert.match(shell, /mustChangePassword/, '共用外壳里没有强制改密的闸');
  assert.match(shell, /changePasswordPathOf/, '闸没有走单源的改密路径');
  for (const p of ['src/app/admin/layout.tsx', 'src/app/platform/layout.tsx']) {
    assert.doesNotMatch(read(p), /mustChangePassword/,
      `${p} 自己判了强制改密 —— 判定必须只在共用外壳里一处`);
  }
  // 改密页本身必须被放行,否则强制态下无处可去。
  assert.match(shell, /pathname !== changePwdPath/, '闸没有放行改密页自己 —— 会无限重定向');
});

test('⑥ 租户状态必须走租户专用标签,不许直接把 enum 丢给通用标签', () => {
  // `SUSPENDED` 这个字面值被三个 enum 共用(租户/玩家/操作员),语义各不相同;
  // 而 2026-08-27 之前它压根没登记,租户两处都把它原样显示成英文。
  const reg = read('src/components/admin/index.tsx');
  assert.match(reg, /TENANT_SUSPENDED:/, '注册表里没有租户停用标签');
  assert.match(reg, /TENANT_ACTIVE:/, '注册表里没有租户运营中标签');
  for (const p of [
    'src/app/platform/tenants/TenantManager.tsx',
    'src/app/platform/tenants/[id]/TenantDetailClient.tsx',
  ]) {
    assert.match(read(p), /tenantStatusKey\(/, `${p} 没有用 tenantStatusKey —— 停用后会显示成英文 SUSPENDED`);
  }
});

test('⑦ 列表里不许再教人去点一个不存在的按钮', () => {
  const list = read('src/app/platform/tenants/TenantManager.tsx');
  // 「配置」抽屉 2026-07-31 就并进详情页了,而空态文案还写着「点「配置」绑定域名」。
  assert.doesNotMatch(list, /点「配置」/, '空态文案又指向了「配置」按钮 —— 那个按钮不存在');
  // 判据要连正面一起钉:操作列里真的有「详情」,文案才配指过去。
  assert.match(list, /点「详情」/, '空态文案没有告诉运营该点哪儿');
  assert.match(list, />详情</, '操作列里没有「详情」按钮 —— 空态文案指向了不存在的东西');
});

test('⑧ 详情页不许再暗示「删除租户」这个不存在的能力', () => {
  const detail = read('src/app/platform/tenants/[id]/TenantDetailClient.tsx');
  // **先剥注释再扫**:改这一行的注释里原样写着被删掉的那句话(说明为什么删),
  // 不剥的话守卫会红在自己的解释上 —— 仓库纪律②ʸ「扫描器分不出主张和引用」。
  // JSX 的 `{/* … */}` 也是块注释,行首不是 `//`,单靠行首过滤剥不掉。
  const code = detail
    .replace(/\{?\/\*[\s\S]*?\*\/\}?/g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /已被删除/, '又出现「已被删除」—— 平台没有删除租户的功能,只有停用/启用');
});

test('⑨ 开张判定的三个消费方都用同一份,不许各写一遍', () => {
  const users = [
    'src/app/platform/tenants/TenantManager.tsx',
    'src/app/platform/tenants/[id]/TenantDetailClient.tsx',
  ];
  for (const p of users) {
    assert.match(read(p), /from '@\/lib\/tenantLaunch'/, `${p} 没有引用开张判定单源`);
  }
  // 接口必须真的把第二个输入喂出来,否则前端恒判「缺上架」。
  // 读侧 2026-08-27 搬到了 `src/lib/adminTenantList.ts`(平台租户页要服务端直出首屏)。
  // 事实没变,位置变了 —— 读「读侧 + 路由」两份拼起来,下次再搬也不会误红。
  const api = read('src/lib/adminTenantList.ts') + read('src/app/api/admin/tenants/route.ts');
  assert.match(api, /publishedGames:/, '租户读侧没有返回 publishedGames —— 开张判定会永远说缺上架');
  assert.match(api, /groupBy/, 'publishedGames 不是一次 groupBy 出来的 —— 别写成 N+1');
});

// ── 2026-08-27 用户拍板的两条 ──────────────────────────────────────────────

test('⑩ 币种不许再变成一个「可选项」 —— 它不驱动任何东西', () => {
  // 盘点实测:`tenant.defaultCurrency` **业务层零消费**(`src/lib` 只把它原样回显)、
  // 玩家端零引用,而余额/下注/派彩/账本一律 `ACCOUNT_CURRENCY = 'USD'`。
  // 也就是说那个下拉是**假配置面**:选成 BTC,界面显示 BTC,实际全是 USD ——
  // 比「少两个选项」糟得多,它让人以为余额真的按那个币种记。
  // 产品口径(用户 2026-08-27):只支持 USD,USDT/USDC 按 1:1 折算入账。
  // ⚠️ **必须全仓扫,不能列几个文件**(2026-08-27 当场栽过):第一版只盯了开户弹窗和
  // 租户设置页两个文件,而实际还有**第三个**可编辑入口(`platform/tenants/TenantConfigPanel`)——
  // 守卫全绿而缺陷还在。「至少有一处 ≠ 每一处」,列名单的守卫必然漏。
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      const rel = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(rel);
      else if (e.name.endsWith('.tsx')) files.push(rel);
    }
  };
  walk('src/app/admin'); walk('src/app/platform');
  assert.ok(files.length >= 50, `只扫到 ${files.length} 个后台组件 —— 扫描面塌了,守卫会空转`);
  for (const f of files) {
    const code = read(f).replace(/\{?\/\*(?:(?!\*\/)[\s\S])*?\*\/\}?/g, '')
      .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    // 硬编码的币种数组是这个缺陷的形状:一处写死、与服务端各写一遍。
    assert.doesNotMatch(code, /\[\s*'USD'\s*,\s*'USDT'/,
      `${f} 里出现了硬编码的币种清单 —— 币种口径只有一个来源(lib/money 的 ACCOUNT_CURRENCY)`);
    assert.doesNotMatch(code, /name="defaultCurrency"/,
      `${f} 把币种做成了可提交的表单项 —— 它不驱动任何东西,填了也不生效`);
  }
  // 服务端同样只认 USD:放行别的值只会让库里存一个与事实不符的字符串。
  // **三个写接口逐个钉**(合成一条 `some` 的话漏一个照样绿)。
  for (const api of [
    'src/app/api/admin/tenants/route.ts',              // 平台开户
    'src/app/api/admin/tenant/route.ts',               // 租户改自己的配置
    'src/app/api/admin/tenants/[id]/config/route.ts',  // 平台改某个租户的配置
  ]) {
    assert.match(read(api), /z\s*\n?\s*\.literal\(ACCOUNT_CURRENCY/,
      `${api} 又放行了多币种 —— 顺序必须是「先让业务层读得懂它,再放开这里」`);
  }
});

test('⑪ 平台后台专用域名不许绑给租户', () => {
  // 绑了不越权(adminHostContext 先判平台身份),但**玩家侧解析先查域名表** ——
  // 后台专用域名会开始对外提供那个租户的玩家站,而域名分开的目的正是别让人发现它。
  const src = read('src/app/api/admin/tenants/[id]/domains/route.ts');
  const code = src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.match(code, /host === platformHost\(\)/,
    '域名绑定又不拦平台后台域名了 —— 手滑绑上去,后台域名会对外提供玩家站');
  // **必须走单源**:自己重读一遍 env 会漏掉去端口/小写/trim 里的某一步,
  // 那时检查在某些写法下静默失效(而绑定照样成功)。
  assert.doesNotMatch(code, /process\.env\.PLATFORM_ADMIN_HOST/,
    '这里自己读了一遍 env —— 口径要走 `platformHost()`,它做了去端口/小写/trim');
});

test('⑫ 后台渲染路径里不许出现「服务端与浏览器必然不同」的取值', () => {
  // 2026-08-27 实撞的一次**回归**:租户列表的 `frontendUrl()` 写的是
  // 「服务端返回 `//host`,客户端返回 `window.location.protocol + host + port`」。
  // 在「表格由客户端拉」的年代它从不在服务端跑,所以一直没事;首屏改成服务端直出之后
  // 它第一次在 SSR 里执行,两边算出不同字符串 —— 水合失败,dev 下直接弹红框。
  //
  // 玩家端规范里早有这条(「首渲染不许取服务端与浏览器必然不同的值」),
  // 后台此前没踩上,只是因为后台表格从来不在服务端渲染 —— 那个前提已经被改掉了。
  // 判据钉在**已服务端直出的那些组件**上:它们的渲染路径里不许出现 window/Date.now/Math.random。
  const SSR_RENDERED = [
    'src/app/platform/tenants/TenantManager.tsx',
    'src/app/platform/tenants/[id]/TenantDetailClient.tsx',
    'src/app/admin/users/UsersManager.tsx',
    'src/app/admin/risk/RiskClient.tsx',
    'src/app/admin/transactions/TransactionsTable.tsx',
    'src/app/admin/audit/AuditTable.tsx',
    'src/app/admin/reports/ReportsClient.tsx',
  ];
  for (const f of SSR_RENDERED) {
    const src = read(f);
    // **必须先剥掉 useEffect 的函数体**:effect 只在浏览器跑,里面读 window 是正常写法
    // (ReportsClient 就有一处正确的用法)。不剥的话守卫会红在一段完全正确的代码上 ——
    // 而**红在正确代码上的守卫最终会被人关掉**,那比不扫更糟。
    const code = stripEffects(
      src.replace(/\{?\/\*(?:(?!\*\/)[\s\S])*?\*\/\}?/g, '')
        .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'),
    );
    assert.doesNotMatch(code, /typeof window === 'undefined'/,
      `${f} 的**渲染路径**里又出现了「我在哪一侧」的分支 —— 服务端直出之后两侧会算出不同结果,水合必失败`);
  }
  // 正面:那个计算已经收成纯函数,协议/端口由服务端当数据传下来。
  const pure = read('src/lib/adminSiteUrl.ts');
  assert.match(pure, /export function playerSiteUrl/, '玩家站地址的纯函数没了');
  // **剥注释再扫**:这个文件的头注释里原样引用了旧写法(`window.location.protocol`)
  // 来解释当初为什么炸 —— 不剥的话守卫会红在自己的解释上(纪律 ②ʸ,本轮第三次栽在同一形态)。
  const pureCode = pure.replace(/\/\*(?:(?!\*\/)[\s\S])*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');
  assert.doesNotMatch(pureCode, /window/, '纯函数里出现了 window —— 它必须两侧同结果');
  for (const page of ['src/app/platform/tenants/page.tsx', 'src/app/platform/tenants/[id]/page.tsx']) {
    assert.match(read(page), /siteOriginOf\(/, `${page} 没有在服务端算 siteOrigin`);
  }
});

test('⑬ 「名称」与「品牌名」的归属定死 —— 一个内部一个对外,各只有一个改动入口', () => {
  // 2026-08-27 用户拍板。两个字段服务的是两拨人,而此前**界面上一个字都没说**,
  // 平台侧占位符还写着「品牌 A」/「Brand A」,毫无区分度;更麻烦的是**两边都能改**,
  // 后写的覆盖先写的,而双方都不知道对方改过。
  //   · `name`             → 后台页头 / 平台租户列表 / 审批通知 / 结算分摊表(玩家看不到)→ 归**平台**
  //   · `config.brandName` → 玩家端顶栏 / 页脚 / 浏览器标题 / 邮件署名          → 归**租户**
  const platform = read('src/app/platform/tenants/TenantConfigPanel.tsx');
  const tenant = read('src/app/admin/settings/SettingsForm.tsx');
  const strip = (s: string) => s.replace(/\{?\/\*(?:(?!\*\/)[\s\S])*?\*\/\}?/g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

  // ① 平台侧:能改名称,不许有品牌名的可提交控件
  assert.match(strip(platform), /name="name"/, '平台侧改不了租户名称了 —— 那是平台自己的标签');
  assert.doesNotMatch(strip(platform), /name="brandName"/,
    '品牌名又回到平台侧了 —— 它是玩家看到的名字,归租户自己配');

  // ② 租户侧:能改品牌名,名称必须只读
  assert.match(strip(tenant), /name="brandName"/, '租户改不了自己的品牌名了');
  assert.doesNotMatch(strip(tenant), /name="name"/,
    '租户侧的名称又变成可提交的表单项了 —— 它归平台维护');
  assert.match(strip(tenant), /value=\{tenant\.name\} disabled/, '租户侧没有只读回显名称');

  // ③ **接口层必须一起拦**:只在界面上做只读的话,那只是画上去的。
  const tenantApi = read('src/app/api/admin/tenant/route.ts');
  const platformApi = read('src/app/api/admin/tenants/[id]/config/route.ts');
  assert.match(tenantApi, /租户名称由平台维护/, '租户接口仍然接受 name —— 界面上的只读是假的');
  assert.match(platformApi, /品牌名由租户自己配置/, '平台接口仍然接受 brandName —— 撤的只是控件不是能力');
  // ⚠️ **拒的判据必须是「有值才拒」**。2026-08-27 第一版写的是 `.refine(() => false)` ——
  // 而 zod 对 `.optional()` 字段**缺席时也会跑 refine**,于是「根本没传这个字段」的
  // 正常保存被一并拒掉:两边的保存当场全废,而单测全绿(上面那两条只检查提示语在不在)。
  // 所以这里钉住谓词本身的形状,而不只是错误文案。
  for (const [api, src] of [['租户接口', tenantApi], ['平台接口', platformApi]] as const) {
    assert.doesNotMatch(src, /\.refine\(\(\) => false/,
      `${api} 用了 \`.refine(() => false)\` —— 字段缺席时也会拒,正常保存会全废`);
  }
  assert.match(tenantApi, /\.refine\(\(v\) => v === undefined/, '租户接口的拒绝判据不是「有值才拒」');
  assert.match(platformApi, /\.refine\(\(v\) => v === undefined/, '平台接口的拒绝判据不是「有值才拒」');

  // ④ 两条说明文案必须在:这两个字段的区别**只能靠文案说清**,
  //    而「留空会把内部名称露给玩家」是运营最容易踩的一条(库里现在就有几个空的)。
  assert.match(tenant, /留空的话玩家会看到上面那个内部名称/, '品牌名没有说明留空的后果');
  assert.match(platform, /玩家看不到/, '平台侧没有说明「名称」是内部标识');

  // ⑤ 回退链本身没变(它是这两条文案的事实依据)。
  const lib = read('src/lib/tenant.ts');
  assert.match(lib, /cfg\?\.brandName\?\.toString\(\) \|\| tenant\?\.name/,
    '品牌名的回退链变了 —— 上面两条文案就跟着不成立了');
});

test('⑭ 游戏授权:分页 + 四维筛选 + 按筛选批量,且判定与列表共用一份', () => {
  // 2026-08-27 重做。改之前 2366 款全铺(115,158px = 128 屏、2366 个开关),
  // 而平台的授权决定粒度是**厂商级 / 品类级**(EliteHubz 一家占 2341/2366)——
  // 界面只给单款开关,那个决定表达不出来,于是全平台 9464 条授权全是「允许」。
  const panel = read('src/app/platform/tenants/TenantGamesPanel.tsx');
  const code = panel.replace(/\{?\/\*(?:(?!\*\/)[\s\S])*?\*\/\}?/g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

  // ① **不许再全铺**:`pagination={false}` 正是改之前那一版的写法。
  assert.doesNotMatch(code, /pagination=\{false\}/,
    '游戏授权又变回一次全铺 —— 2366 行 = 128 屏,而运营一屏看十几行');
  assert.match(code, /showSizeChanger/, '分页器没了');

  // ② 四维筛选逐个钉(合并成一条「有筛选就算过」的话,少一维照样绿 —— 纪律 ②⁷)。
  for (const [name, probe] of [
    ['关键字', /Input\.Search/],
    // 2026-09-07 起厂商与自建二级是**同一个下拉**(方案 C)——「厂商」这一维
    // 仍在,只是长在合并轴里(`vendorAxisValue({ provider, sub })`),
    // 而下面 ⑤ 的批量仍按 provider/sub 两个条件走服务端。
    ['厂商 / 二级', /value=\{vendorAxisValue\(\{ provider, sub \}\)\}/],
    ['品类', /value=\{category\}/],
    ['授权状态', /value=\{grant\}/],
  ] as [string, RegExp][]) {
    assert.match(code, probe, `游戏授权少了「${name}」这一维筛选`);
  }

  // ③ **默认只看未授权**:有信息量的是例外。默认成 all 的话又退回「让我看 2366 行」。
  assert.match(code, /useState<AdminGrantStatus>\('denied'\)/,
    '默认筛选不再是「未授权」—— 那一档才是这一页最该被看见的');

  // ④ 全部授权时给一句话,不给空表:「筛不到」和「没有例外」是两件事,空表两者一样。
  assert.match(code, /没有例外/, '全部授权时又变成一张空表了');

  // ⑤ 批量:范围是**筛选命中全集**,数字要写出来。
  assert.match(code, /授权这 \{total\} 款/, '批量按钮没把作用范围的数字写出来');
  const bulkApi = read('src/app/api/admin/tenants/[id]/games/bulk/route.ts');
  // ⚠️ **不能只扫符号名**:`import { matchesAdminQuery }` 那一行本身就含这个词,
  // 把调用点删掉照样绿(2026-08-27 证伪时当场撞到,纪律 ②ˣ)。钉**调用形态**。
  assert.match(bulkApi, /\.filter\(\(g\) => matchesAdminQuery\(g, \{/,
    '批量没走与列表同一份筛选判定 —— 按钮说 121 款、实际动 119,查不出差在哪');
  // **不许收分页参数**:收了会让人以为只动当前页而实际动全集(或反过来),两种理解都出事故。
  assert.doesNotMatch(bulkApi.slice(bulkApi.indexOf('const schema'), bulkApi.indexOf('export async function')),
    /page|pageSize/, '批量接口收了分页参数 —— 作用范围会变得说不清');
  // **只动授权,不碰上架**:代平台改租户的上架状态越过职责边界,且事后无从还原。
  assert.doesNotMatch(bulkApi, /published: /, '批量把租户的上架状态也改了 —— 那不是平台的字段');

  // ⑥ 聚合口径:不含自己那一维,否则「未授权数」会恒等于总数、那一列就废了。
  const spec = read('src/lib/adminGameListSpec.ts');
  assert.match(spec, /provider: 'all', grant: 'all'/, 'providerCounts 把自己那一维也算进筛选了');
  assert.match(spec, /category: 'all', grant: 'all'/, 'categoryGrantCounts 把自己那一维也算进筛选了');
  // ⑦ **聚合要自带展示所需的一切**。第一版品类聚合只回 id,前端拿当前页的行去查名字 ——
  //    而默认筛选是「只看未授权」,全部授权时页面一行都没有,概况条里显示的是 cuid。
  //    这与「计数按全集算」是同一类错误:别指望调用方从别处凑。
  assert.match(spec, /label: g\.categoryLabel \|\| /, '品类聚合不再自带名字 —— 页面为空时会显示成 cuid');
  assert.doesNotMatch(code, /games\.find\(\(g\) => \(g\.categoryId/,
    '又回到用当前页的行去查品类名了 —— 默认筛选下页面是空的,查不到');
});

test('⑮ 厂商筛选是两级:一级来源 → 二级厂商,且二级随一级收窄', () => {
  // 2026-08-27 用户要求加一级。数据实测:`elitehubz`(聚合商)下挂 **12 个二级厂牌**
  // (PRGM 759 · REDT 399 · JILI 258 …),而 `cryptogame` 12 / `pragmatic` 8 / 自研 5 无二级。
  // ⚠️ **PRGM 与 pragmatic 是同一家厂商的两条路径**(经聚合商 / 直连)——
  // 压成一层的话「这 767 款从哪来」永远说不清,这正是要两级的理由。
  const spec = read('src/lib/adminGameListSpec.ts');
  const games = read('src/lib/games.ts');
  const panel = read('src/app/platform/tenants/TenantGamesPanel.tsx');
  const api = read('src/app/api/admin/tenants/[id]/games/route.ts');
  const bulk = read('src/app/api/admin/tenants/[id]/games/bulk/route.ts');

  // ① 数据层必须同时带出两级。**`provider` 不许被改成一级** —— 玩家端厂商厅按它分。
  assert.match(games, /source: g\.provider,/, '一级(来源)没从数据层带出来');
  assert.match(games, /provider: g\.vendorCode \?\? g\.provider,/,
    '二级被改了 —— 玩家端的厂商厅按 `provider` 分,改它会让 12 家厂商挤成一个厅');
  // 漏在 `listTenantGames` 里不透出的话,一级聚合会全落在空 key 上,而接口不报错(实机撞过)。
  assert.match(games, /source: g\.source,/, '`listTenantGames` 没把 source 透出去');

  // ② 筛选层、两个接口、面板各自都要接上(少一处,那一处就静默按一层工作)。
  for (const [name, src, probe] of [
    ['筛选判定', spec, /const src = f\.source \?\? 'all'/],
    ['列表接口', api, /source: sp\.get\('source'\)/],
    // 2026-08-29 加勾选作用域后,批量接口改成判别式联合 —— 筛选参数从解构变成 `d.*`。
    ['批量接口', bulk, /provider: d\.provider, source: d\.source,/],
    ['面板', panel, /value=\{source\}/],
  ] as [string, string, RegExp][]) {
    assert.match(src, probe, `${name}没有接上一级(来源)`);
  }

  // ③ **二级聚合保留一级条件**(收窄),**一级聚合不含二级**(否则选了 REDT 会让
  //    「EliteHubz」这一格只剩 399,读起来像整条线只有这些)。
  // 2026-09-07 起「二级」并进了合并轴(厂商 + 自建二级一个下拉),所以一级聚合要
  // **两个都忽略**;只忽略 provider 的话,选中一个自建二级后来源只剩 1 项、那个下拉整个消失。
  // ⚠️ 这条是 grep,只证明字符串在;**口径本身由行为断言钉着**
  // (`test/adminGameListSpec.test.ts`「选中合并轴之后,来源那一维不许消失」)。
  assert.match(spec, /source: 'all', provider: 'all', sub: 'all', grant: 'all'/,
    'sourceCounts 把合并轴(厂商/二级)也算进筛选了 —— 选了之后一级的数会缩水甚至整个消失');
  const provFn = spec.slice(spec.indexOf('export function providerCounts'), spec.indexOf('export function sourceCounts'));
  assert.doesNotMatch(provFn, /source: 'all'/,
    'providerCounts 放开了一级 —— 选了 EliteHubz 之后下拉里还会列出别家的厂商(选了也是空)');

  // ④ 换一级必须清二级:不清会剩一个属于旧一级的厂商,列表当场空而运营看不出是谁筛没的。
  assert.match(panel, /setSource\(v\); setProvider\('all'\)/, '换一级时没有清掉二级');
});

test('⑯ 平台「游戏目录」拆成两页:游戏库 / 分类管理', () => {
  // 2026-08-27 用户拍板。拆的理由与租户详情那次同一条:两段的**阅读频率与修改频率**
  // 差一个数量级 —— 分类是上线时配一次的(7 个),游戏库是每天翻的(2366 款、服务端分页)。
  const client = read('src/app/admin/games/GamesClient.tsx');
  const lib = read('src/app/platform/games/page.tsx');
  const cat = read('src/app/platform/game-categories/page.tsx');

  // ① **用 section prop 拆,不许复制组件**:复制一份的话分类卡改一次要改两处,必漂。
  //    (操作员/角色是同一条先例。)
  assert.match(client, /section\?: 'all' \| 'library' \| 'categories'/, 'GamesClient 没有 section 维度');
  assert.match(lib, /section="library"/, '游戏库页没声明 section');
  assert.match(cat, /section="categories"/, '分类管理页没声明 section');
  assert.match(cat, /from '@\/app\/admin\/games\/GamesClient'/,
    '分类管理页没复用 GamesClient —— 另写一份必然与游戏库那边漂开');

  // ② 两页各自只渲染自己那一段(判据是**互斥**,不是「有就行」)。
  // 2026-09-04:这里原来钉「PP 演示厅开关不许跑到分类页去」,那个开关随直连 PP 电子整家退役一并删除。
  assert.doesNotMatch(client, /PpDemoSwitch/, 'PP 演示厅开关又回来了 —— 那家已退役了');
  assert.match(client, /\{section !== 'library' && \(\s*<CategoryManager/, '分类卡没有按 section 收起来');
  assert.match(client, /\{section !== 'categories' && \(\s*<Card>/, '游戏表没有按 section 收起来');

  // ③ 默认值仍是 `all`。**2026-08-28 起两侧都拆了,已经没有页面在传/依赖 `all`** ——
  //    留着它是因为它是这个 prop 的自然缺省,删掉会让「不传 section」变成编译错误。
  //    这一行钉的只是「缺省值没被人改成 library 或 categories」(那会让漏传的调用方静默少渲染一段)。
  assert.match(client, /section = 'all'/, "section 的缺省值不再是 'all' —— 漏传的调用方会静默少渲染一段");

  // ④ 菜单两项都在,且**图标不同** —— 同一个图标会让侧栏两项看起来像重复入口。
  const perms = read('src/lib/permissions.ts');
  for (const [path, label] of [['/platform/games', '游戏库'], ['/platform/game-categories', '分类管理']] as const) {
    assert.ok(perms.includes(`{ path: '${path}', label: '${label}'`), `平台菜单缺「${label}」`);
  }
  const shell = read('src/app/admin/AdminShell.tsx');
  const iconOf = (k: string) => new RegExp(`'${k}': <(\\w+) />`).exec(shell)?.[1];
  const a = iconOf('/games'); const b = iconOf('/game-categories');
  assert.ok(a && b, '菜单图标登记缺失');
  assert.notEqual(a, b, `两项用了同一个图标(${a})—— 侧栏里看起来像重复入口`);
});

test('⑰ 分类表的「来源」列只在租户侧 —— 平台侧它恒为一枚「内置」', () => {
  // 2026-08-27 用户要求平台侧删掉这一列。它在平台侧只有两种取值(内置 / 自建),
  // 而那与「操作列有没有删除按钮」是同一个事实 —— 一整列换一个已经看得出来的信息,不值。
  //
  // ⚠️ **租户侧必须留着**:那边有一枚平台侧不可能出现的标签 ——「平台原名:X」。
  // 少了它,租户改完名只看得到自己的名字,既不知道平台叫什么、也不知道自己覆盖过。
  const s = read('src/app/admin/games/GamesClient.tsx');
  assert.match(s, /\.\.\.\(isPlatform \? \[\] : \[\{\s*\n\s*title: '来源'/,
    '「来源」列不再按侧收起 —— 要么平台侧又长回来了,要么租户侧丢了「平台原名」');
  assert.match(s, /平台原名:\$\{c\.baseLabel\}/, '「平台原名:X」没了 —— 租户改完名就不知道平台叫什么了');

  // 删了「来源」列之后,**操作列的空态是唯一还能解释「为什么这行没按钮」的地方** ——
  // 只给一个「—」的话运营会以为按钮没渲染出来(用户当时正是这么问的)。
  assert.match(s, /内置 · 不可删/, '操作列空态又变回一个不解释的占位');
});

test('⑱ 概览与基础配置在同一个 Tab 里 —— 概览那句「在下方绑定」指的就是它', () => {
  // 2026-08-28 用户拍板合并。拆开时那句「还没有绑定域名 —— 在下方『租户基础配置』里绑定」
  // 指向的是**另一个 Tab**:说「下方」而人在这一屏找不到,只能靠开张待办那条跳转补位。
  const s = read('src/app/platform/tenants/[id]/TenantDetailClient.tsx');
  const tabKeys = [...s.matchAll(/key: '(\w+)',\s*(?:\/\/[^\n]*\n\s*)*label: '/g)].map((m) => m[1]);
  assert.ok(tabKeys.length >= 3, `只解析出 ${tabKeys.length} 个 Tab —— 守卫在空转`);
  assert.ok(!tabKeys.includes('basic'), '「基础配置」又被拆成独立 Tab 了');

  // 配置面板必须落在 overview 那个 children 里,不是被挪到别处或干脆删了。
  const ov = s.slice(s.indexOf("key: 'overview'"), s.indexOf("key: 'games'"));
  assert.ok(ov.includes('<TenantConfigPanel'), '配置面板不在「概览与配置」这一 Tab 内');
  assert.match(ov, /在下方「租户基础配置」里绑定/, '概览里那句指路没了,或改得与实际位置不符');

  // 待办里的「绑定域名」必须落到这个合并后的 Tab —— 指向已不存在的 key 时
  // antd 会渲染一个**空白面板**(不报错),链接就废了。
  const domain = pendingLaunchSteps({ domains: 0, allowedGames: 1, publishedGames: 1 })[0];
  assert.equal(domain.key, 'domain');
  assert.ok(tabKeys.includes(domain.tab), `「绑定域名」指向「${domain.tab}」,而页面只有 ${tabKeys.join('/')}`);
});

// ── 「租户」不再叫「渠道」(2026-08-28 用户拍板)────────────────────────────
//
// 这条守卫**两个方向都要钉**,因为这个词在本仓有两个互不相干的义项:
//   · 租户义   —— 平台开出来的白标站点。用户要的就是把这一支统一叫「租户」。
//   · 获客/支付义 —— 「获客渠道效果」报表、「渠道 / 链」列、银行渠道对账。
// 只钉前者,下一次有人一把 sed 全仓替换,「获客渠道」会被改成「获客租户」而全绿。

test('⑲ 平台租户面不许再出现「渠道」—— 那是同一个东西的第二个名字', () => {
  // 这几个文件里的「渠道」历史上**全部**指租户(逐处核过),所以判据可以是「一个都不许有」。
  const files = [
    'src/app/platform/tenants/[id]/TenantDetailClient.tsx',
    'src/app/platform/tenants/TenantManager.tsx',
    'src/app/platform/tenants/TenantConfigPanel.tsx',
    'src/app/platform/tenants/TenantGamesPanel.tsx',
    'src/lib/tenantLaunch.ts',
    'src/lib/adminTenantList.ts',
  ];
  for (const f of files) {
    const s = read(f);
    assert.ok(s.length > 200, `${f} 读出来是空的 —— 守卫在空转`);
    assert.ok(!s.includes('渠道'), `${f} 里又出现「渠道」—— 平台侧统一叫「租户」`);
  }
  // 正面判据:换完之后这些面上得真的有「租户」这个词,不是把整段删了。
  assert.match(read('src/app/platform/tenants/TenantConfigPanel.tsx'), /租户基础配置/);
  assert.match(read('src/app/platform/tenants/TenantManager.tsx'), /白标租户/);
});

test('⑲c 描述当前系统的文档也不许再用旧词(历史档不在此列)', () => {
  // 分界线是**这份文档在回答什么**:
  //   · `data-model.md` / `decisions.md` 回答「系统现在是什么样、现行规则是什么」→ 必须跟着改
  //   · `CHANGELOG.md` / `releases/*.md` / `prd/*.md` 是**当时的记录**,不改写
  //     (改了就是伪造记录;读者靠 2026-08-28 那条条目知道旧词指的是租户)
  const dm = read('docs/data-model.md');
  assert.match(dm, /\| `Tenant` \| 租户/, 'data-model 里 Tenant 又被描述成「渠道」');

  const dec = read('docs/decisions.md');
  assert.match(dec, /时区在开通租户时定死/, 'ADR 的现行规则又写回「开通渠道」');
  // 反向:同一份 ADR 文档里的获客义必须还在,证明上面不是靠整篇 sed 达成的。
  assert.match(dec, /渠道效果报表/, 'decisions.md 里的获客义被一并改掉了');

  // CHANGELOG 的历史条目**用户拍板一并换词**(2026-08-28)。所以这里钉的不是「别动」,
  // 而是「换得对不对」:指租户的那几处必须已经换掉……
  // 2026-09-13 起 CHANGELOG 按体积切片(`docs/CHANGELOG.md` 只剩索引 + 收件区,历史条目在 `docs/changelog/`),
  // 所以读全部条目要经切片脚本的读侧,不能再读那一个文件 —— 读它等于只扫收件区,下面的「不许出现」恒真。
  const entries = changelogEntries(ROOT);
  assert.ok(entries.length >= 700,
    `CHANGELOG 只读到 ${entries.length} 条条目(门槛 700)—— 读侧没拿到全部分片,下面的「历史条目里不许出现」会空扫`);
  const cl = entries.join('');
  // ⚠️ **讲这个词本身的那条条目要划掉**:它必须能引用旧写法(「渠道档案」)来说明改了什么,
  // 不划掉的话守卫会把「引用」当成「又用上了」而红(第一版正是这么红的)。
  //
  // 按**标题**定位,不按位置(2026-08-29 改)。第一版写的是「跳过最顶上那条」——
  // 前提是那条永远在最顶上,而 CHANGELOG 是往上加的:下一条新条目一进来,
  // 这条守卫就开始扫那条讲词的条目并报「历史条目里又出现渠道档案」,
  // 而代码一个字没错。**位置不是身份。**
  const WORD_ENTRY = '## 2026-08-28 · 平台后台不再把租户叫「渠道」';
  const at = cl.indexOf(WORD_ENTRY);
  assert.ok(at > 0, '讲「渠道→租户」那条条目找不到了 —— 守卫已经扫不到它要豁免的东西');
  const entryEnd = cl.indexOf('\n## ', at + 1);
  assert.ok(entryEnd > at, '那条条目后面没有下一条 —— 切不出它的范围');
  const history = cl.slice(0, at) + cl.slice(entryEnd);
  assert.ok(!history.includes('渠道档案'), 'CHANGELOG 历史条目里又出现「渠道档案」');
  assert.ok(!history.includes('开通渠道时'), 'CHANGELOG 历史条目里又出现「开通渠道时」');
  // ……而同一份文件里 40 处获客/支付义必须原封不动。这半条才是真正拦得住
  // 「一次全文件替换」的那一半 —— 只钉上面两行的话,整篇 sed 会全绿通过。
  assert.match(cl, /## 2026-08-03 · 渠道效果报表/, 'CHANGELOG 的获客义标题被一并改掉了');
  assert.match(cl, /渠道键三级回退/, 'CHANGELOG 的获客口径描述被一并改掉了');
  assert.match(cl, /渠道\/链 宽 150/, 'CHANGELOG 里的支付「渠道/链」列被一并改掉了');

  // `releases/*.md` 是**已经交给运维的发布说明**,不改 —— 改一份已发出的文书更糟。
  // **路径不写死**:2026-08-27 那次文档清理把旧发布说明挪进了 `releases/archive/`,
  // 写死路径的守卫当场红在一个与它要守的东西无关的原因上(合并时撞到)。
  // 但「找不到」仍然必须红 —— 文件真被删了和被挪走是两回事。
  const noteName = '2026-08-14-443a492.md';
  const notePath = ['docs/releases/', 'docs/releases/archive/']
    .map((d) => d + noteName).filter((f) => existsSync(ROOT + f));
  assert.equal(notePath.length, 1, `已发出的发布说明 ${noteName} 找不到(或有两份):${notePath}`);
  assert.match(read(notePath[0]), /渠道档案补上时区/, '已发出的发布说明被改写了');
});

test('⑲b 获客 / 支付那一支仍叫「渠道」—— 一把全仓 sed 会把它也改掉', () => {
  // 这两处的「渠道」是**另一个概念**:玩家从哪条路径来的、钱从哪条通道进来的。
  // 改成「租户」会让报表标题变成「获客租户效果」,而所有测试仍然全绿。
  assert.match(read('src/lib/acquisitionSpec.ts'), /获客渠道/,
    '获客口径层里的「渠道」被改掉了 —— 那不是租户');
  assert.match(read('src/app/admin/reports/FinanceReports.tsx'), /title: '渠道', dataIndex: 'key'/,
    '获客效果报表的「渠道」列被改掉了 —— 那一列是流量来源,不是租户');
  assert.match(read('src/app/admin/transactions/TransactionsTable.tsx'), /title: '渠道 \/ 链'/,
    '交易流水的「渠道 / 链」列被改掉了 —— 那是支付通道');
});

test('⑳ 租户「游戏上架」也拆成两页:游戏上架 / 分类管理', () => {
  // 2026-08-28 用户拍板,与平台侧 2026-08-27 那次(⑯)同一条理由与同一套做法。
  const client = read('src/app/admin/games/GamesClient.tsx');
  const lib = read('src/app/admin/games/page.tsx');
  const cat = read('src/app/admin/game-categories/page.tsx');

  // ① 同样用 section prop 拆,不许复制组件 —— 复制一份的话分类卡要改三处了(平台/租户各一份)。
  assert.match(lib, /section="library"/, '租户「游戏上架」页没声明 section');
  assert.match(cat, /section="categories"/, '租户「分类管理」页没声明 section');
  assert.match(cat, /GamesClient isPlatform=\{false\} section="categories"/,
    '租户分类页没走 GamesClient,或把 isPlatform 传错了(传错就变成平台视角)');

  // ② 两页互斥渲染。租户段与平台段是**各自独立的一段 JSX**,平台那边绿不代表这边对。
  const tenantBlock = client.slice(client.indexOf('---- Tenant view'));
  assert.ok(tenantBlock.length > 500, '切不出租户段 —— 守卫在空转');
  assert.match(tenantBlock, /\{section !== 'library' && \(\s*\n\s*<CategoryManager/,
    '租户段的分类卡没有按 section 收起来 ——「游戏上架」页上还会看到它');
  assert.match(tenantBlock, /\{section !== 'categories' && \(\s*\n\s*<Card>/,
    '租户段的游戏表没有按 section 收起来 ——「分类管理」页上还会看到 2366 行');
  assert.match(tenantBlock, /section === 'categories' \? '分类管理' : '游戏上架'/,
    '两页共用一个标题 —— 分类管理页顶上会写着「游戏上架」');

  // ③ 两页的说明文案**各自指向对方**。拆页最容易丢的就是这个:
  //    分类的改名入口搬走之后,上架页不说一句,运营会在原地找那块不见了的卡。
  assert.match(tenantBlock, /分类的改名 \/ 排序 \/ 新建在「分类管理」页/, '上架页没指出分类去哪了');
  assert.match(tenantBlock, /把游戏归到哪个分类在「游戏上架」页逐款设置/, '分类页没指出归类在哪做');

  // ④ 菜单里要有它,权限位与「游戏上架」同一个 —— 分成两个权限位会造出
  //    「能上架但改不了分类」这种没人想要的中间态。
  const perms = read('src/lib/permissions.ts');
  assert.ok(perms.includes("{ path: '/admin/game-categories', label: '分类管理', perm: 'games.manage', group: 'game' }"),
    '租户菜单缺「分类管理」,或权限位/分组不对');
});

test('㉑ 平台游戏库的批量归类:勾选跨页保留、换筛选清空、只认平台级分类', () => {
  // 2026-08-28 用户拍板。目录 2366 款、119 页,归类原来只有逐行那个下拉 ——
  // 把 Red Tiger 那 399 款归到「老虎机」= 点 399 次。
  const client = read('src/app/admin/games/GamesClient.tsx');
  const route = read('src/app/api/admin/games/category/bulk/route.ts');

  // ① **跨页保留**。不加 `preserveSelectedRowKeys` 的话,antd 会在翻页时丢掉
  //    不在当前 dataSource 里的 key —— 勾了第 1 页翻到第 2 页再翻回来,勾选没了,
  //    而页面不报任何错。这正是「跨 119 页勾选」这件事成立与否的唯一开关。
  assert.match(client, /preserveSelectedRowKeys: true/,
    '勾选不再跨页保留 —— 翻一页就丢,批量归类等于只能一页页做');

  // ② **换筛选条件必须清空勾选**,而**翻页不算换条件**(页码不在依赖里)。
  //    不清的话:筛 Red Tiger 勾 20 款 → 改筛 JILI → 那 20 款一行都看不见却仍在选中集里,
  //    一按指派就动了屏幕上没有的游戏。
  const eff = /useEffect\(\(\) => \{ setPicked\(\[\]\); \}, \[([^\]]*)\]\);/.exec(client);
  assert.ok(eff, '换筛选清空勾选的那个 effect 没了');
  const deps = eff[1];
  // state / status 两维是 2026-08-29 补的:筛「疑似退市」勾一批、切回「正常」,
  // 那批勾选还活着 —— 一按「停用」动的正是屏幕上看不见的游戏。
  for (const d of ['view.q', 'view.category', 'view.source', 'view.provider', 'view.state', 'view.status']) {
    assert.ok(deps.includes(d), `清空勾选的依赖缺 ${d} —— 换这一维时勾选会留着`);
  }
  assert.ok(!/view\.page/.test(deps), '页码进了依赖 —— 翻页就会清空勾选,跨页勾选直接失效');

  // ③ 接口**只收显式游戏码,不收筛选条件**(与租户批量上架刻意相反:那边作用于命中全集)。
  //    收了筛选条件会让「我勾了 20 款」和「筛出来 399 款」两种理解并存,两种都会出事故。
  assert.match(route, /gameCodes: z\.array\(z\.string\(\)\.min\(1\)\)\.min\(1\)\.max\(2000\)/,
    '批量归类接口的入参形状变了 —— 要么没了上限,要么开始收筛选条件');
  assert.ok(!/\bq:\s*z\./.test(route) && !/status:\s*z\./.test(route),
    '批量归类接口收了筛选条件 —— 它只该认勾选出来的游戏码');

  // ④ **分类的可用范围按侧隔离**(2026-08-29 双角色后这一条变成两半,两半都要在):
  //    平台指到某个租户的私有分类 = 那个租户的分类被写成全平台默认,别家会看到一个
  //    不属于自己的分类名;租户指到**别家**的分类则是穿透隔离。
  assert.match(route, /category\.tenantId !== null\) return jsonError\('平台指派只能使用平台级分类'/,
    '批量归类不再拦「平台指到租户私有分类」—— 隔离被穿了');
  assert.match(route, /category\.tenantId !== null && category\.tenantId !== tenantId/,
    '批量归类不再拦「租户指到别家租户的分类」—— 隔离被穿了');
  // 两侧写的**不是同一张表**:平台写全平台默认,租户写本站覆盖。
  // 合成一张的话,租户一次批量就把全平台默认改了。
  assert.match(route, /prisma\.gameCatalogCategory\.updateMany/, '平台侧不再写 GameCatalogCategory');
  assert.match(route, /prisma\.tenantGame\.updateMany\(\{\s*\n\s*where: \{ tenantId: tenantId!, gameCode: \{ in: \[\.\.\.toUpdate, \.\.\.toCreate\] \} \},\s*\n\s*data: \{ categoryId \},/,
    '租户侧不写 TenantGame.categoryId —— 要么没开放,要么写错了表');
  // 审计词两侧要分得开:合成一个词的话,事后分不出「谁改了全平台默认」和
  // 「某个租户改了自己的」。与单款那条路(assign / override)对齐。
  assert.match(route, /isPlatform \? 'game\.bulk-category_assign' : 'game\.bulk-category_override'/,
    '批量归类的审计词不再按侧分 —— 事后分不出改的是全平台默认还是某租户的覆盖');

  // ⑦ **租户侧的级联与平台侧同一套逻辑**(2026-08-29 用户要求)。
  //    上一版租户只有一个按一级分组的二级下拉,与平台的「先选一级、二级级联」是两种读法。
  //    钉「两处级联」:两处 onChange 都要在换一级时清掉二级 —— 不清的话二级会钉着
  //    一个不属于新一级的值(而后端会整款跳过,前端看着像没生效)。
  assert.equal((client.match(/setBulkCat\(v \?\? undefined\); setBulkSub\(undefined\);/g) ?? []).length, 2,
    '级联不再是两处(平台游戏库 + 租户游戏上架),或换一级时不清二级了');
  assert.equal((client.match(/onClick=\{\(\) => confirmAssign\(bulkCat!, bulkSub\)\}>指派<\/Button>/g) ?? []).length, 2,
    '「指派」按钮不再是两处 —— 租户侧回到了「只能指派二级」');
  // 租户的二级只列**自己建的**:平台建的接口层明确拒绝,列出来是必定报错的入口。
  assert.match(client, /subCats\.filter\(\(x\) => x\.tenantId !== null && x\.parentCategoryId === bulkCat\)/,
    '租户侧的二级下拉列出了平台建的二级 —— 那是个点了必报错的入口');
  // 一级分类的说明文案**两侧不同**:平台写全平台默认,租户写本站覆盖。
  // 说错就是让人以为自己改的是别人的。
  assert.match(client, /一级分类写的是本站覆盖 —— 只影响你自己的玩家,平台的默认分类不动。/,
    '租户侧的指派确认框还在说「全平台默认值」—— 它改的其实是本站覆盖');
  // 游戏码必须来自目录本身(与列表 GET 同一个读侧),不是随便一个字符串。
  // ⚠️ **必须带 includeHidden**(2026-08-29 修):游戏库列表带着它读(停用的游戏在列表里、
  // 能勾选),校验不带的话,同一款游戏「看得见、勾得了、提交时被当成目录里没有的」。
  // 2026-08-29 对租户侧开放:目录读侧**按侧取**,各自与那一侧的列表 GET 同一个。
  // 平台仍必须带 includeHidden(停用的游戏在游戏库列表里、能勾选);
  // 租户走 listTenantGames(它本来就不含停用/退市的行)。
  assert.match(route, /isPlatform \? await catalogMeta\(undefined, \{ includeHidden: true \}\) : await listTenantGames\(tenantId!\)/,
    '批量归类的目录校验不再按侧取,或平台侧丢了 includeHidden');
  // 二级指派(平台侧)与单款清除的回读是同一条口径,同样要带。
  const members = read('src/app/api/admin/game-subcategories/members/route.ts');
  assert.match(members, /isPlatform \? await catalogMeta\(undefined, \{ includeHidden: true \}\)/,
    '二级指派的平台侧目录校验丢了 includeHidden');
  const single = read('src/app/api/admin/games/[code]/category/route.ts');
  assert.match(single, /await catalogMeta\(tenantId \?\? undefined, \{ includeHidden: true \}\)/,
    '单款清除分类的回读丢了 includeHidden —— 停用中的游戏清分类时失配二级漏清');

  // ⑤ 幂等与回显:本来就在这个分类里的不写,三个数一起回给运营。
  //    静默地把 399 都算成「已改」,运营就无从判断这次到底动了什么。
  assert.match(route, /alreadyInCategory/, '没把「本就在此分类」的数分出来');
  assert.match(client, /本就在此分类/, '结果提示没把「本就在此分类」说出来');

  // ⑥ 批量条:**选中才出现的浮出条**(2026-08-28 用户拍板,推翻了上一版的「常驻 + 置灰」)。
  //    上一版的理由是「出现/消失会让表往下跳」—— 那在只有 2 个控件时成立;
  //    批量动作长到 9 个之后,它占掉一整行黄金位置而 99% 的时间什么也不做。
  //    改用 sticky 之后「跳一行」这个顾虑本身也不成立了(它不挤压表格)。
  // 2026-08-29 提到 `components/admin`(平台「游戏授权」页也要一条),
  // 所以这里钉的是**引用**而不是定义。
  assert.match(client, /import \{[^}]*\bBulkBar\b[^}]*\} from '@\/components\/admin'/, '游戏库没有引用浮出条组件');
  assert.match(read('src/components/admin/index.tsx'), /export function BulkBar\(/, '浮出条组件没了');
  // 2026-08-28 用户拍板改成**常驻**:没选中时整条变灰待命。
  // (上一版是「选中才出现」,理由是别占地方;但那样没选中时页面上没有任何
  //  「可以批量操作」的提示,而且第一次勾选时条会凭空出现。sticky 不挤压表格,
  //  所以常驻的代价只是内容列底部一条,值。)
  // 判据跟着组件走:它现在住在 components/admin(2026-08-29 提取)。
  assert.match(read('src/components/admin/index.tsx'), /const active = count > 0;/,
    '批量条不再区分待命态与选择态');
  const shared = read('src/components/admin/index.tsx');
  assert.match(shared, /background: active \? '#001529' : '#f2f1f6'/, '灰态/深色态的配色没了');
  assert.match(shared, /勾选游戏后可批量操作/, '灰态没有说「该怎么用」—— 一条灰条不说话等于装饰');
  // ⚠️ 灰态必须**真 disabled**,不许只靠 opacity/pointer-events 做视觉禁用 ——
  // 那两样只挡鼠标,键盘 Tab 仍能聚焦并触发(遮罩卡那次已经吃过同一个坑)。
  //
  // 切片**上下界都验**(2026-08-29 教训):终点锚点没了的话 `indexOf` 返回 -1,
  // `slice(a, -1)` 会切走几乎整个文件,而长度下界完全挡不住 —— 那次的表现是
  // 扫到了别处的字而误报,如果方向反过来就是永远绿。
  const barFrom = shared.indexOf('export function BulkBar(');
  const barTo = shared.indexOf("export { AdminTimeProvider", barFrom);
  assert.ok(barFrom > 0 && barTo > barFrom, '切不出 BulkBar 的函数体 —— 锚点没了,守卫在空转');
  const barSrc = shared.slice(barFrom, barTo);
  assert.ok(barSrc.length > 500 && barSrc.length < 4000,
    `BulkBar 切出来 ${barSrc.length} 字符 —— 太短是空转,太长是把别的代码也圈进来了`);
  // **不许早返回**:灰态也要渲染出来。写成 `/const active = count > 0;/` 是不够的 ——
  // 那一行在「加了 return null」之后仍然存在(第一次证伪就是这么漏过去的)。
  assert.ok(!/return null/.test(barSrc), '批量条在灰态早返回了 —— 又变回「选中才出现」');
  // 任何 `opacity` 都不许出现:视觉禁用只挡鼠标,键盘 Tab 仍能聚焦并触发。
  // 上一版正则写的是 `opacity: *\.?[0-9]`,而实际写法是 `opacity: active ? 1 : .5` ——
  // 三元的第一个字符是字母,正则不命中,证伪当场空转。**扫这个词本身,不要猜它的形状**。
  assert.ok(!/opacity/.test(barSrc), '批量条用 opacity 做禁用 —— 键盘绕得过去');
  assert.match(client, /disabled=\{assigning \|\| picked\.length === 0\}/, '指派下拉在灰态没有真 disabled');
  assert.match(client, /<Button danger loading=\{assigning\} disabled=\{picked\.length === 0\}/, '停用按钮在灰态没有真 disabled');
  // **必须是 sticky 不是 fixed**:fixed 要横跨整屏,会盖住左侧菜单,还得自己算菜单宽度
  // (菜单能折叠,那个数会漂)。sticky 待在内容列里,宽度天然跟着容器走。
  assert.match(shared, /position: 'sticky', bottom: 0/, '浮出条改成 fixed 了 —— 会盖住左侧菜单');
  // 跨页勾选的事实**放进条里**(「其中 N 款在其他页」),比一句静态提示有用得多。
  // ⚠️ 勘误(2026-09-24,T4):「款」原是硬编码字面量,差错台接这个组件时发现从未参数化,
  // 加了 `noun` 可选 prop(默认「款」,两个既有消费方零改动零行为差异),这里改成断言模板形状。
  assert.match(shared, /其中 \{offPage\} \{noun\}在其他页/, '跨页勾选的提示没了');
  // 三个用到它的页面都要把 offPage 真算出来传进去 —— 组件里写好了那句话,
  // 调用方传 0 的话它永远不出现(而组件与调用方单看都对)。
  for (const page of ['src/app/admin/games/GamesClient.tsx', 'src/app/platform/tenants/TenantGamesPanel.tsx']) {
    assert.match(read(page), /offPage=\{picked\.filter\(\(c\) => !\w+\.(items|some)/,
      `${page} 没把「不在当前页的勾选数」算出来传给批量条`);
  }
  // ── 指派改为**两个级联选择框**(2026-08-28 第三版,用户拍板)────────────────
  // 上一版是一个合并下拉(靠 sub: 前缀分发)—— 用户指出两级混在一起读不出是两件事。
  // 级联的三个承重点:
  // ① 换一级必须清掉二级 —— 不清的话「电子·热门」换成「真人」后,二级还钉着
  //    一个不属于真人的值,一按指派就写出「一级=真人 + 二级挂在电子下」的脏组合。
  assert.match(client, /setBulkCat\(v \?\? undefined\); setBulkSub\(undefined\);/,
    '换一级没有清掉二级 —— 会指派出跨一级的脏组合');
  // ② 二级随一级过滤,且一级未选时禁用。
  assert.match(client, /subCats\.filter\(\(x\) => x\.parentCategoryId === bulkCat\)/,
    '二级选项没随一级过滤 —— 级联名存实亡');
  assert.match(client, /disabled=\{assigning \|\| picked\.length === 0 \|\| !bulkCat\}/,
    '一级未选时二级没有禁用');
  // ③ 厂商二级不可指派这件事要**说在空态里** —— 不说的话运营会来回找「怎么指派到 Red Tiger」。
  assert.match(client, /厂商二级由游戏所属厂商自动决定,不能手工指派/,
    '空态没解释厂商二级为什么不在列表里');
  // 执行函数必须**收显式参数**(从控件分发时读 state 会拿到闭包旧值;`reason` 栽过一次)。
  assert.match(client, /async function execAssignCategory\(categoryId: string\)/,
    '归类执行层又改回读 state 了');
  assert.match(client, /async function execAssignSubCat\(subId: string \| null\)/,
    '二级执行层又改回读 state 了');
  // 「移出二级」必须解释自己是干什么的(用户 2026-08-28 问过「这是什么功能」)。
  // **平台侧与租户侧各一份**,所以钉出现次数而不是「有没有」—— 只钉 match 的话,
  // 删掉任意一侧的说明,另一侧那份仍能让断言通过(证伪时当场撞到)。
  // 钉的是 **Tooltip 全串**而不是那七个字:代码注释里也写着同一句话(解释这个按钮),
  // 短串会把注释也数进去 —— 第一次证伪就是这么空转的(以为 2 处,实际注释里还有 1 处)。
  assert.equal((client.match(/Tooltip title="撤销之前的手工指派:移出后这些游戏不再属于任何自建二级/g) ?? []).length, 2,
    '「移出二级」的 Tooltip 不再是两侧各一份 —— 少的那侧又会有人问它是干什么的');
});

test('㉒ 游戏授权页的两种作用域:判别式互斥、勾选跨页保留、未知码明确报错', () => {
  // 2026-08-29 用户要求「勾选批量授权」,且**保留**原有的「按筛选授权」。
  // 这与租户侧批量上架(`games/bulk`)是同一形态的第二处 —— 那条已有守卫,
  // 这条当时没写,证伪时当场暴露:判别式、跨页保留、未知码报错三条都没人钉。
  const route = read('src/app/api/admin/tenants/[id]/games/bulk/route.ts');
  const panel = read('src/app/platform/tenants/TenantGamesPanel.tsx');

  // ① **判别式,不许靠推断**。本仓库为这件事栽过(`games/category/bulk` 的注释原话:
  //    「收筛选条件会让『我勾了 20 款』和『筛出来 399 款』两种理解并存」)。
  //    靠「有没有传 gameCodes」推断行不通 —— 按筛选那条路会传 grant:'denied',
  //    而「没传」和「传了空」在 JSON 里分不出来。
  assert.match(route, /z\.discriminatedUnion\('scope', \[/,
    '两种作用域不再是判别式联合 —— 服务端开始「猜」运营想动哪一批');
  assert.match(route, /scope: z\.literal\('filter'\)/, 'filter 作用域没了');
  assert.match(route, /scope: z\.literal\('selection'\)/, 'selection 作用域没了');
  // 判别式的价值全在**字段不许串门**。切片上下界都验(2026-08-29 的教训:
  // 终点 indexOf 找不到会返回 -1,slice(a,-1) 切走几乎整个文件而长度下界挡不住)。
  const fAt = route.indexOf("scope: z.literal('filter')");
  const sAt = route.indexOf("scope: z.literal('selection')");
  const sEnd = route.indexOf(']);', sAt);
  assert.ok(fAt > 0 && sAt > fAt && sEnd > sAt, '两支切不出来 —— 守卫在空转');
  assert.ok(!/gameCodes/.test(route.slice(fAt, sAt)), 'filter 作用域收了 gameCodes —— 两种作用域又混在一起了');
  for (const k of ['q:', 'category:', 'source:', 'provider:', 'grant:']) {
    assert.ok(!route.slice(sAt, sEnd).includes(k), `selection 作用域收了筛选条件 ${k} —— 两种作用域又混在一起了`);
  }

  // ② 两条作用域**共用同一份取数**:勾选模式再查一次库的话,两次之间的目录变化
  //    会让回执里的数与列表对不上。
  assert.equal((route.match(/listTenantGames\(/g) ?? []).length, 1,
    '批量授权查了不止一次目录 —— 两次之间的变化会让回执与列表对不上');
  // ③ 全都不认识时明确报错,而不是 changed=0 的「成功」—— 那会让运营以为已经改完了。
  assert.match(route, /return jsonError\('这些游戏码都不在该租户的游戏目录里', 404\)/,
    '勾选模式下全部游戏码都不认识时返回了「成功」');
  // ④ 作用域进审计;勾选那支还要留**具体动了哪些码**——
  //    按筛选靠筛选条件就能复现范围,勾选不留码的话事后完全无从知道动的是哪几款。
  assert.match(route, /scope: 'filter', changed:/, '审计没留 filter 作用域');
  assert.match(route, /scope: 'selection', changed:/, '审计没留 selection 作用域');
  assert.match(route, /codes: targets\.slice\(0, 50\)\.map\(\(g\) => g\.code\)/,
    '勾选模式的审计没留具体游戏码 —— 事后无从知道动的是哪几款');
  // ⑤ **不碰 published**:取消授权连带让玩家看不见,但租户的上架标记要保留,
  //    重新授权后照旧可见。代平台改租户的上架状态是越过职责边界。
  const code = route.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  assert.ok(!/published/.test(code), '批量授权碰了租户的上架标记 —— 越过了职责边界');

  // ⑥ 界面:两个入口并存、各自说清动的是哪一批,勾选跨页保留、换筛选清空。
  assert.match(panel, /scope: 'filter', action:/, '「按筛选」那条路没带作用域');
  assert.match(panel, /scope: 'selection', action: allow \? 'allow' : 'deny', gameCodes: codes/,
    '「按勾选」那条路没带作用域或没传游戏码');
  assert.match(panel, /onClick=\{\(\) => bulkPicked\(true\)\}>授权勾选的<\/Button>/, '没有「授权勾选的」按钮');
  assert.match(panel, /onClick=\{\(\) => bulkPicked\(false\)\}>取消授权勾选的<\/Button>/, '没有「取消授权勾选的」按钮');
  assert.match(panel, /不只是本页,也不只是勾选的/, '「按筛选」的确认框没说清它不是勾选');
  assert.match(panel, /不是同一件事/, '「按勾选」的确认框没把自己与「按筛选」区分开');
  // 跨页保留:不加的话 antd 翻页就丢掉不在当前 dataSource 里的 key,而页面不报错。
  assert.match(panel, /preserveSelectedRowKeys: true/,
    '授权页的勾选不再跨页保留 —— 翻一页就丢,「勾出这十几款收回」等于只能一页页做');
  // 换筛选清空勾选,但**翻页不算换条件**(页码不在依赖里,否则跨页勾选直接失效)。
  const eff = /useEffect\(\(\) => \{ setPicked\(\[\]\); \}, \[([^\]]*)\]\);/.exec(panel);
  assert.ok(eff, '授权页换筛选清空勾选的那个 effect 没了');
  for (const d of ['q', 'source', 'provider', 'category', 'grant']) {
    assert.ok(eff[1].includes(d), `授权页清空勾选的依赖缺 ${d} —— 换这一维时勾选会留着`);
  }
  assert.ok(!/\bpage\b/.test(eff[1]), '页码进了依赖 —— 翻页就会清空勾选,跨页勾选直接失效');
  // 命令式 confirm 的老坑:游戏码必须在弹出时快照。
  assert.match(panel, /const codes = \[\.\.\.picked\];/, '勾选的游戏码没在弹窗弹出时快照');
});

// ── 平台代租户「按筛选批量授权」丢掉二级这一维(2026-09-12,分诊 Z-01)────────
// `z.object()` 默认剥掉未声明的键:页面一直在送 `sub`(`TenantGamesPanel.tsx` 的注释
// 自己写着「漏了的话筛出 399 款、实际动 2361 款」),而**接口那半没跟上** ——
// zod 没声明它、命中判定也没传 `subOf`,于是运营按「厂商 X · 二级 Y」筛出 N 款、
// 确认框写着 N,点下去动的是**没筛二级的全集**;取消授权会让一整批不在筛选里的游戏
// 对该租户玩家立刻不可见,而审计里也不记二级,事后无从对质。
//
// 三条**各守一个环节**,不许合并(纪律 ②⁷ / ②⁗):
//   ㉓ = 收没收(zod 键集合 == 列表 GET 认的筛选键集合)
//   ㉔ = 接没接上(收了还得真的喂进判定与审计 —— 纯函数守卫不覆盖接线)
//   ㉕ = 判定本身对不对(行为:同一厂商下两个二级,按其中一个筛只动那一个)
test('㉓ 平台按筛选批量:zod 的筛选键集合必须等于列表 GET 认的那一套(少一维就静默多动一批)', () => {
  const listApi = read('src/app/api/admin/tenants/[id]/games/route.ts');
  const bulkApi = read('src/app/api/admin/tenants/[id]/games/bulk/route.ts');

  // 列表侧:GET 里逐个 `sp.get('x')` 取的那些。分页不算筛选维度(它走 `num(k)`,
  // 键是变量、本就不会被这条正则捞到;显式再减一次,免得将来改写法时守卫变宽)。
  const getBody = regionFrom(listApi, 'export async function GET', 'const schema = ', '㉓ 列表 GET');
  const listKeys = new Set([...getBody.matchAll(/sp\.get\('([A-Za-z]+)'\)/g)].map((m) => m[1]));
  for (const p of ['page', 'pageSize']) listKeys.delete(p);
  // 前置断言:切片塌了的话下面的「集合相等」会变成「两个空集相等」,恒真(纪律 ②ᵃ)。
  assert.ok(listKeys.size >= 5, `㉓ 只从列表 GET 解析出 ${listKeys.size} 个筛选键 —— 守卫在空转`);
  assert.ok(listKeys.has('sub'), '㉓ 列表 GET 不再认二级筛选 —— 参照系没了,这条守卫失去意义');

  // 批量侧:`scope:'filter'` 那一支 zod 声明的键。注释行先滤掉(否则中文说明里的
  // 「① 筛选与…」之类会被当成键),判别式与动作不是筛选维度。
  const filterArm = regionFrom(bulkApi, "scope: z.literal('filter')", "scope: z.literal('selection')", '㉓ 批量 filter 分支');
  const bulkKeys = new Set(
    filterArm.split('\n').filter((l) => !l.trim().startsWith('//'))
      .map((l) => /^\s*([A-Za-z]+):/.exec(l)?.[1]).filter((k): k is string => !!k),
  );
  for (const p of ['scope', 'action']) bulkKeys.delete(p);
  assert.ok(bulkKeys.size >= 5, `㉓ 只从批量 zod 解析出 ${bulkKeys.size} 个键 —— 守卫在空转`);

  const missing = [...listKeys].filter((k) => !bulkKeys.has(k));
  const extra = [...bulkKeys].filter((k) => !listKeys.has(k));
  assert.deepEqual(
    { missing, extra }, { missing: [], extra: [] },
    `㉓ 批量接口收的筛选维度与列表 GET 对不上 —— 少收的 [${missing}] 会被 zod 静默剥掉:`
    + '按钮上写着筛出来的那个数,实际动的是不含这一维的全集。多出来的 [' + extra + '] 则是列表筛不出来的条件',
  );
});

test('㉔ 平台按筛选批量:收了 `sub` 还得真的喂进判定与审计(收了不用 = 没收)', () => {
  const bulkApi = read('src/app/api/admin/tenants/[id]/games/bulk/route.ts');
  const arm = regionFrom(bulkApi, "if (d.scope === 'filter') {", '} else {', '㉔ 批量 filter 分支的命中判定');

  // ① 二级归属必须与列表 GET 同一侧、同一个函数算。各查各的形态是
  //    「按钮上的数」与「实际动的那批」从二级这一维开始分叉。
  assert.match(arm, /const subOf = await subCatOfGames\(params\.id, games\);/,
    '㉔ 批量没算二级归属 —— 与列表 GET 各算各的,两边的数会从二级这一维分叉');
  // ② `sub` 进判定,且 `subOf` 作为第三参传下去。⚠️ 两条都要:
  //    `matchesAdminQuery` 在 `subOf` 缺席时**让二级这一维直接不生效**(不是筛空),
  //    所以「传了 sub 没传 subOf」与「压根没收 sub」是同一个故障形态,且不报错。
  assert.match(arm, /grant: d\.grant as AdminGrantStatus \| undefined, sub: d\.sub,/,
    '㉔ 命中判定没吃 `sub` —— zod 收下了,判定不看,等于没收');
  assert.match(arm, /\}, subOf\)\);/,
    '㉔ 命中判定没拿到 `subOf` —— 二级那一维会静默失效(不报错、不筛空,就是不生效)');
  // ③ 审计记二级:不记的话,「动多了」时唯一能对质的东西不存在。
  assert.match(bulkApi, /provider: d\.provider \?\? 'all', sub: d\.sub \?\? 'all', grant:/,
    '㉔ 审计的 filter 里没记二级 —— 事后无法还原运营当时筛的是哪个二级');
});

test('㉕ 平台按筛选批量的命中集:同一厂商下有两个二级时,按其中一个筛只动那一个', () => {
  // 这一条不看源码,喂真实数据形状跑判定(纪律 ②ˣ:grep 证明不了符号此刻指的是什么)。
  // 数据形状照实测:EliteHubz 一家下挂十几个二级厂牌,REDT 那一档 399 款;
  // 其中几款被运营手工归到自建二级,其余回落到厂商本身(`v:REDT`)。
  const games = [
    { code: 'redt-a', name: 'A', kind: 'provider' as const, source: 'elitehubz', provider: 'REDT', allowed: true },
    { code: 'redt-b', name: 'B', kind: 'provider' as const, source: 'elitehubz', provider: 'REDT', allowed: true },
    { code: 'redt-c', name: 'C', kind: 'provider' as const, source: 'elitehubz', provider: 'REDT', allowed: true },
  ];
  // 前两款被手工归进自建二级「新游专区」,第三款没归 —— 二级列显示的就是这两种值。
  const subOf = { 'redt-a': 'sub_new', 'redt-b': 'sub_new' };
  // 接口那一行的形状:`games.filter((g) => matchesAdminQuery(g, {…, sub}, subOf))`(㉔ 钉着它长这样)。
  const hit = (sub?: string) => games.filter((g) => matchesAdminQuery(g, { provider: 'REDT', sub }, subOf)).map((g) => g.code);

  // 不筛二级 = 整个厂商。**这正是缺陷那天实际动的那一批**,所以要先钉住它确实更大,
  // 否则下面两条在「三个都命中」时也会通过(纪律 ②⁶:初始状态要能显出差异)。
  assert.deepEqual(hit(), ['redt-a', 'redt-b', 'redt-c'], '㉕ 不筛二级时命中集不是整个厂商 —— 夹具没有区分度');
  assert.deepEqual(hit('sub_new'), ['redt-a', 'redt-b'],
    '㉕ 按自建二级批量时命中了别的二级 —— 运营看到「2 款」,实际动 3 款');
  assert.deepEqual(hit(VENDOR_SUB_PREFIX + 'REDT'), ['redt-c'],
    '㉕ 按厂商回落的那一档筛时,把已归到自建二级的也带上了 —— 二级列显示 A、按 B 筛得出来');
});
