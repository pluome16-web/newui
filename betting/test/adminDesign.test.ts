import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..');
import { execSync } from 'node:child_process';
// 列宽档位的**真实模块** —— 守卫不手抄数字(手抄必漂,包括守卫自己抄的那一份)。
import { COL, COL_NAME } from '../src/lib/adminColumnWidths';
import { FUNDS_ROWS } from '../src/lib/memberFundsSpec';
// 按锚点取片段的唯一实现:锚点丢了直接炸,而不是切出空串让断言恒真(纪律 ②ᵃ)。
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// 后台设计规范守卫(蓝图批 0)。规范全文见 .claude/rules/admin-design.md。

// ⚠️ **JSX 注释那条正则里的 `[\s\S]*?` 必须禁止跨过 `*/`**(2026-08-27 修)。
// 原写法遇到「`{` 紧跟一个 JSDoc」的类型字面量时,会从那个 `{` 一路吃到后面**另一个**
// 以 `*/}` 结尾的地方,把中间几百行(含 `const columns`)整段吞掉 ——
// 表现是守卫报「只解析出 0 列」,看起来像页面坏了,其实是剥离器坏了。
// 这种「守卫自己坏掉、报错却指向被测代码」的形态最费时间,所以判据要收死。
const codeOf = (f: string) =>
  readFileSync(f, 'utf8')
    .replace(/\{\s*\/\*(?:(?!\*\/)[\s\S])*?\*\/\s*\}/g, '')
    .replace(/\/\*(?:(?!\*\/)[\s\S])*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

test('通用基元存在且形态完整(页头/筛选条/空态/状态注册表/格式化)', () => {
  const s = codeOf('src/components/admin/index.tsx');
  assert.match(s, /'use client'/, '基元必须是 client 组件 —— antd 在 RSC 里运行时炸且 build 不报(PageTitle 教训)');
  for (const name of ['AdminPageHeader', 'FilterBar', 'AdminEmpty', 'StatusTag', 'usdCell']) {
    assert.match(s, new RegExp(`export (function|const) ${name}`), `基元 ${name} 没了`);
  }
  // 时间基元(2026-08-12,ADR-42 批四)**必须定义在 `adminTime.tsx`,不能搬回这里**:
  // `src/app/admin/layout.tsx` 是服务端组件、要 import `AdminTimeProvider`,
  // 而这个 barrel 拽着 antd —— 从这里 import 会 typecheck 绿、build 绿、**打开页面才 500**
  // (PageTitle 教训;`clientBundleSafety` 在 2026-08-12 当场把这个写法拦住过)。
  assert.match(s, /export \{ AdminTimeProvider, useAdminTime \} from '\.\/adminTime'/, '时间基元的再导出没了');
  const at = codeOf('src/components/admin/adminTime.tsx');
  assert.match(at, /export function useAdminTime/, '时间基元本体没了');
  assert.doesNotMatch(at, /from 'antd'/, 'adminTime 拽进了 antd —— 服务端组件 import 它就会运行时 500');
  assert.match(s, /STATUS_TAGS = \{/, '状态注册表没了 —— 同一状态各页各配色的原型病会回来');
});

test('样板间(用户管理):页头用规范组件,空态不许裸「暂无数据」', () => {
  const s = codeOf('src/app/admin/users/UsersManager.tsx');
  assert.match(s, /<AdminPageHeader/, '样板页没用规范页头 —— 批 1 起逐页复制的就是这一套,样板先破规范全盘皆输');
  assert.match(s, /<AdminEmpty/, '空态退回 antd 默认「暂无数据」—— 零解释零引导(蓝图病③)');
  // ── 进页即有数据 ──────────────────────────────────────────────────────────
  // 要保证的事实一直是「打开就有内容,不用先点搜索」(蓝图点名的反模式)。
  // 2026-08-27 之前它只有一种实现(mount 时 `load('')`),守卫就照那个写法钉;
  // 现在多了一种**更强**的实现:首屏由服务端直出(`initialUsers`),数据跟页面一起下来,
  // 连那一个往返都不用等。所以判据改成「两种之一」,而不是钉死其中一种写法。
  const 服务端直出 = /initialUsers/.test(s) && /useState<AdminUser\[\]>\(initialUsers\)/.test(s);
  const 挂载即拉 = /useEffect\(\(\) => \{\s*load\(''\);/.test(s);
  assert.ok(服务端直出 || 挂载即拉,
    '进页不再自动有数据 —— 「打开是空的要点搜索」是蓝图点名的反模式。'
    + '要么服务端直出首屏(initialUsers 播种 state),要么 mount 时 load(\'\')');
  // 服务端直出这条路还要钉住**页面真的传了** —— 组件收了这个 prop 而页面不传,
  // 表现是首屏永远空着,而组件单看完全正确。
  if (服务端直出) {
    const page = codeOf('src/app/admin/users/page.tsx');
    assert.match(page, /initialUsers=\{/, '组件等着 initialUsers,而 page.tsx 没传 —— 首屏会是空的');
    assert.match(page, /listAdminUsers\(/, 'page.tsx 没在服务端取首屏数据');
  }
});

test('样板间(用户列表):每列都写宽度、scroll.x = 列宽之和,撤掉的列不许回流', () => {
  // ── 这条守卫 2026-09-06 换过判据,原委值得留着 ──────────────────────────────
  // 原来钉的是「列数 ≤8」。那是蓝图批 0 的口径,而 **2026-08-24 PO 已经拍板推翻**:
  // 「不刻意隐藏列,放不下就给横向滚动条 —— 撤列是拿信息换宽度」。
  // 2026-09-06 加三列(上级 / 最后登录 IP·时间 / 最后登录位置)时它当场红了,
  // 而红的理由是**它编码了一个已经不成立的产品决定**。
  //
  // 换成钉 admin-design 里那半**可机械验证**的:每列都写 width、scroll.x 恰好等于列宽之和。
  // 这两条是实机撞出来的(见下方提现审核那条守卫的注释):不写 width 的列会溢出压住右邻列;
  // scroll.x 与列宽和不等会让固定列盖住相邻列,或挂出无谓横滚条。
  // **不带**那条「列宽之和 ≤ 967」——PO 已接受这一页横滚。
  const s = codeOf('src/app/admin/users/UsersManager.tsx');
  const allCols = s.slice(s.indexOf('const columns'), s.indexOf('return ('));
  // ── 资金七列由 `FUNDS_ROWS` 生成(2026-10-04,PRD user-list-funds §3.1)────────────────
  // 名字与顺序必须只来自那一份(与用户详情的资金汇总同源);生成出来的列**同样要有 width**,
  // 所以把这一段单独切出来核过,再按「FUNDS_ROWS 有几行就是几列、每列一个金额档」并回下面的逐列核对 ——
  // 不许因为是生成的就跳过「每列有 width」「scroll.x = 列宽之和」这两条。
  const fundsBlock = regionFrom(allCols, '...FUNDS_ROWS.map((row) => ({', '    })),', '资金七列');
  assert.match(fundsBlock, /<span>\{row\.label\}<\/span>/, '资金列的列名不是从 FUNDS_ROWS 取的 —— 会与用户详情的资金汇总叫法漂开');
  assert.match(fundsBlock, /width: COL\.money,/, '资金列没写 width(或不是金额档)');
  assert.doesNotMatch(fundsBlock, /title: '/, '资金列里手写了列名 —— 名字只许来自 FUNDS_ROWS');
  const cols = allCols.replace(fundsBlock, '');
  const titles = [...[...cols.matchAll(/title: '([^']+)'/g)].map((m) => m[1]), ...FUNDS_ROWS.map((r) => r.label)];
  assert.ok(titles.length >= 10, `只解析出 ${titles.length} 列 —— 守卫多半在空转`);

  // 列宽用的是档位常量(`COL.tag` / `COL_NAME`),不是裸数字 —— 字典从**真实模块**取,
  // 不在这里手抄一份(手抄的数字必然漂,包括守卫自己抄的那一份)。
  const widthOf = (token: string): number => {
    const t = token.trim().replace(/^\((.*)\)$/, '$1').trim(); // 剥掉包裹的括号
    if (/^\d+$/.test(t)) return Number(t);
    if (t === 'COL_NAME') return COL_NAME;
    // 资金七列在 scroll.x 里写成「金额档 × FUNDS_ROWS 行数」(与列侧生成方式同源,不手抄 7)
    if (t === 'COL.money * FUNDS_ROWS.length') return COL.money * FUNDS_ROWS.length;
    const m = /^COL\.(\w+)$/.exec(t);
    // `COL` 里混着一个函数(`ops`),所以先取成 unknown 再判类型 —— 直接 cast 成
    // `Record<string, number>` 会被 tsc 拒(而那正是它该拒的:`ops` 不是数字)。
    if (m) {
      const v: unknown = (COL as unknown as Record<string, unknown>)[m[1]];
      if (typeof v === 'number') return v;
    }
    throw new Error(`列宽守卫认不出这个写法:「${t}」—— 加了新的档位就在这里补上,别让它静默算成 0`);
  };
  const widths = [...[...cols.matchAll(/width: ([^,\n]+)/g)].map((m) => widthOf(m[1])), ...FUNDS_ROWS.map(() => COL.money)];
  assert.equal(widths.length, titles.length,
    `${titles.length} 列但只有 ${widths.length} 个 width —— 没写宽度的那列会瓜分掉全部剩余空间,` +
    `而同一张表里另一列可能正差几个像素放不下`);

  const sum = widths.reduce((a, b) => a + b, 0);
  const declared = /scroll=\{\{ x: ([^}]+) \}\}/.exec(s)?.[1] ?? '';
  assert.ok(declared, '没找到 scroll.x 声明');
  // 复选框列是 antd **自动生成**的,不在 columns 里 —— 它的宽度由 `rowSelection.columnWidth`
  // 指定(默认只给 32px,而实测那一格连内边距要 48)。它必须算进 scroll.x。
  assert.match(s, /columnWidth: COL\.select/,
    '复选框列没显式给宽 —— antd 默认 32px,表现是复选框贴着右边的用户名列');
  // 而且**它要跟着权限走**:`rowSelection` 只在 canManage 时挂,没权限的只读账号看到的表
  // 少一列。scroll.x 恒定含那 48px 的话,多出来的余量会让固定在右的操作列盖住相邻列。
  assert.match(declared, /canManage \? COL\.select : 0/,
    'scroll.x 把复选框那一列算成恒定的 —— 没有批量权限的账号看这一页时表格会多 48px 余量');
  const declaredSum = declared.replace(/canManage \? COL\.select : 0/, 'COL.select')
    .split('+').reduce((a, t) => a + widthOf(t), 0);
  assert.equal(declaredSum, sum + COL.select,
    `scroll.x=${declaredSum} ≠ 列宽之和 ${sum} + 复选框 ${COL.select} —— 差值会让固定在右的操作列盖住相邻列,或挂出无谓横滚条`);
  // **一条与上面解析方式无关的事实**:两边共用同一个 `widthOf`,解析器本身坏掉(比如全算成 0)
  // 会让上面那条断言对称抵消、恒真。所以再钉一个独立的量级 —— 11 列的表就该在这个区间。
  assert.ok(sum + COL.select > 1200 && sum + COL.select < 2400,
    `列宽之和 ${sum + COL.select} 落在不合理区间 —— 多半是 widthOf 解析坏了,而不是列真的这么宽`);

  // ── 撤掉的列不许回流 ──────────────────────────────────────────────────────────
  // 勘误(2026-10-04):名单原含「Telegram」。PO 当日把 Telegram 放回列表(「联系方式」列下行),
  // 所以从禁回流名单里拿掉;它在 360 抽屉里仍然要有(下面那条照钉)。同日撤掉的七列进名单(PRD user-list-funds §3.3)。
  for (const banned of ['2FA', '充值地址', '生命周期', '上级', '资金保护', '风险', '客户等级', '画像', '最后登录 IP / 时间', '最后登录位置']) {
    assert.ok(!titles.includes(banned), `「${banned}」列回流了 —— 它属于 360 抽屉,列表只留资金相关(PO 2026-10-04)`);
  }
  // 信息不丢:撤掉的字段必须在 360 抽屉里能看到 —— **每样一条**,合成一条的话删掉其中一样照样绿(纪律 ②⁷)
  const drawer = codeOf('src/app/admin/users/Profile360Drawer.tsx');
  for (const kept of ['Telegram', '2FA', '充值地址', '角色']) {
    assert.match(drawer, new RegExp(kept), `360 抽屉缺「${kept}」—— 列撤了信息也丢了,这不是瘦身是截肢`);
  }
  const landed: [string, RegExp][] = [
    ['上级', /key: 'referrer', label: '上级'/],
    ['资金保护', /key: 'fundsHold', label: '资金保护'/],
    ['风险', /key: 'risk', label: '风险'[\s\S]{0,600}onClick=\{onOpenRisk\}/],
    ['客户等级', /key: 'tier', label: '客户等级'/],
    ['画像(价值档)', /VALUE_BAND_DICT/],
    ['画像(流失分)', /流失风险/],
    ['最后登录 IP / 时间 · 位置', /key: 'lastLogin', label: '最后登录'/],
  ];
  for (const [what, re] of landed) {
    assert.match(drawer, re, `360 抽屉缺「${what}」—— 2026-10-04 从列表撤掉的这一样在详情里没有落点,信息丢了`);
  }

  // ── 旧表头「账号 / 昵称」是**误称**,不许回来(2026-09-06)──────────────────
  // 本系统里没有昵称:`displayName` 是同一个用户名的展示写法(玩家改名时两者一起改),
  // 旧表头把它印成"昵称",于是每一行看起来像有两个不同的名字。
  // **滤掉带「勘误」二字的行** —— 页面里留着一句"原表头叫什么、为什么改"是应该的,
  // 而那句话本身会命中这条扫描(纪律 ②ʸ:扫描器分不出"主张"和"对主张的引用")。
  const noErrata = s.split('\n').filter((l) => !l.includes('勘误')).join('\n');
  assert.ok(!/title: '账号 \/ 昵称'/.test(noErrata),
    '旧表头「账号 / 昵称」回来了 —— 那是误称,系统里没有昵称这个字段');
});

test('主题单源:后台主色只在 AdminProviders 定义,页面不许裸写', () => {
  const providers = codeOf('src/app/admin/AdminProviders.tsx');
  assert.match(providers, /export const ADMIN_PRIMARY/, '主色常量没了');
  // 旧的写死绿色不许回流到 Shell
  const shell = codeOf('src/app/admin/AdminShell.tsx');
  assert.ok(!/#16a34a/.test(shell), 'AdminShell 又写死了品牌色 —— 换色要改两处必漏一处');
  assert.match(shell, /siderWidth=\{224\}/, '侧栏宽度回退 —— 菜单文字默认态会再次截断成「用…」(ProLayout 的 siderWidth,2026-09-06 起)');
});

test('批 1 交易组:五页全部接入规范页头与空态,时间格式单源', () => {
  const pages = [
    'src/app/admin/withdrawals/WithdrawalsManager.tsx',
    'src/app/admin/deposits/DepositsClient.tsx',
    'src/app/admin/transactions/TransactionsTable.tsx',
    'src/app/admin/rounds/RoundsTable.tsx',
    'src/app/admin/reconciliation/ReconciliationClient.tsx',
  ];
  for (const f of pages) {
    const s = codeOf(f);
    assert.match(s, /<AdminPageHeader/, `${f} 页头没走规范组件`);
    assert.match(s, /<AdminEmpty/, `${f} 空态退回裸「暂无数据」`);
    assert.ok(!/new Date\(v\)\.toLocaleString\('zh-CN'\)/.test(s),
      `${f} 还在手写时间格式 —— 换 timeCell,否则第 6 页起又开始各写各的`);
  }
});

test('页头下不许再跟一行 secondary 说明(2026-07-31 用户验收查出的双行病)', () => {
  // 规范页头自带说明;再跟一行 Text/Paragraph secondary = 换头只换了一半,页面顶着两行说明。
  // 用户逐页验收时在交易组五页全数查出 —— 替换类改动要删旧,不是只加新。
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { const p = `${d}/${e}`;
    if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.tsx')) files.push(p); } };
  walk('src/app/admin');
  assert.ok(files.length >= 30, '扫描面异常,先确认目录');
  for (const f of files) {
    const s = codeOf(f);
    // 判据是「**又一句页面简介**」,不是「页头后面不许有任何说明」——
    // 操作指引类长文案(游戏返水的三层继承说明、Banner 的尺寸规格)是页面内容,合法。
    // 2026-07-31 批 2 实测:一刀切会把这两页误判成缺陷。
    // **必须抓完整段落再量长度**:懒惰匹配到第一个 `<` 会被段内嵌套标签(`<Text strong>`)
    // 截断,把一段长指引误判成 20 字的短简介(2026-07-31 实测踩到)。
    const dup = /<AdminPageHeader[^>]*\/>\s*\n\s*<(Text|Paragraph) type="secondary"[^>]*>([\s\S]*?)<\/\1>/.exec(s);
    if (dup) {
      const text = dup[2].replace(/<[^>]*>/g, '').replace(/\{[^}]*\}/g, '').replace(/\s+/g, '');
      assert.ok(text.length >= 40,
        `${f} 页头下跟了一句短说明(「${text}」)—— 页面会显示两行简介;长的操作指引不在此限`);
    }
  }
});

test('全后台:页面标题只许出自规范页头,不许手写 Title level 3/4', () => {
  // 2026-07-31 用户两次验收各查出一类「页头没换干净」:① 旧说明行没删(双行说明);
  // ② page.tsx 用旧页头、客户端组件里又写一个标题(VIP/签到双标题)。
  // 共同形态是**手写标题与规范页头并存**,所以直接禁掉手写页面级标题。
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { const p = `${d}/${e}`;
    if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.tsx')) files.push(p); } };
  walk('src/app/admin');
  // **只覆盖已改造的页面组**(批 0/1/2)。未改造页在各自批次纳入 —— 一次性全禁会让守卫
  // 长期红着,而红着的守卫等于没有守卫。批 3/4/5 各自把自己的目录加进 DONE。
  const DONE = ['/users/', '/withdrawals/', '/deposits/', '/transactions/', '/rounds/', '/reconciliation/',
    '/promo-rules/', '/reward-budgets/', '/bonus-grants/', '/referrals/', '/referral-settings/',
    '/vip/', '/checkin/', '/game-plane/', '/banners/', '/settings/SettingsForm',
    '/risk/', '/risk-rules/', '/reports/',
    '/lottery/', '/lottery-draws/', '/lottery-bets/', '/lottery-exposure/', '/lottery-reports/', '/lottery-config/', '/custody/', '/config/ConfigClient', '/config/CustodyForm', '/DashboardView',
    '/tenants/', '/operators/', '/provider-settlement/', '/central/', '/compare/', '/services/', '/audit/', '/notifications/'];
  const scanned = files.filter((f) => DONE.some((d) => f.includes(d)));
  assert.ok(scanned.length >= 12, `扫描面异常(仅 ${scanned.length} 个文件),先确认目录`);
  const offenders = scanned.filter((f) => /<Title level=\{[34]\}/.test(codeOf(f)));
  assert.deepEqual(offenders, [],
    `这些页面手写了页面级标题,应改用 AdminPageHeader(与规范页头并存会显示两个标题):\n  ${offenders.join('\n  ')}`);
});

test('已改造页面的表格必须给空态(禁 antd 默认「暂无数据」)', () => {
  // 2026-07-31 实机在 Banner 页拍到裸「暂无数据」——它不告诉运营「这里是什么、为什么是空的」。
  // 数同类扫全后台:44 张表没设空态,绝大多数在未改造页。守卫按 DONE 收口,批 3/4/5 各自清各自的。
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { const p = `${d}/${e}`;
    if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.tsx')) files.push(p); } };
  walk('src/app/admin');
  const DONE = ['/users/', '/withdrawals/', '/deposits/', '/transactions/', '/rounds/', '/reconciliation/',
    '/promo-rules/', '/reward-budgets/', '/bonus-grants/', '/referrals/', '/referral-settings/',
    '/vip/', '/checkin/', '/game-plane/', '/banners/', '/config/RewardBudgetForm',
    '/risk/', '/risk-rules/', '/reports/',
    '/lottery/', '/lottery-draws/', '/lottery-bets/', '/lottery-exposure/', '/lottery-reports/', '/lottery-config/', '/custody/', '/config/ConfigClient', '/config/CustodyForm', '/DashboardView',
    '/tenants/', '/operators/', '/provider-settlement/', '/central/', '/compare/', '/services/', '/audit/', '/notifications/'];
  const offenders: string[] = [];
  let tables = 0;
  for (const f of files.filter((x) => DONE.some((d) => x.includes(d)))) {
    const src = codeOf(f);
    // `<AdminTable`(2026-09-06 起列表页的表格)与 `<ProTable`(试点)一并扫 ——
    // 只扫 `<Table` 的话,换了底座的页面会从扫描面里静默消失,而 tables>=6 由别的页撑着。
    for (const m of src.matchAll(/<(?:Admin|Pro)?Table[<\s]/g)) {
      tables += 1;
      // 取「开标签」的准确范围:按花括号深度扫,depth 0 上的第一个 '>' 才是标签结束。
      // 直接找 '/>' 是错的 —— expandedRowRender 这类 prop 里嵌的 JSX(<CryptoDetail />)
      // 会提前截断,把设了 locale 的表格误报成没设(2026-07-31 首版守卫就栽在这)。
      let start = m.index! + m[0].length - 1;
      if (src[start] === '<') {                      // 泛型 <Table<Order> —— 它的 '>' 不是标签结束
        let g = 0;
        for (let i = start; i < src.length; i += 1) {
          if (src[i] === '<') g += 1;
          else if (src[i] === '>') { g -= 1; if (g === 0) { start = i + 1; break; } }
        }
      }
      let depth = 0, end = start;
      for (let i = start; i < src.length; i += 1) {
        const c = src[i];
        if (c === '{') depth += 1;
        else if (c === '}') depth -= 1;
        else if (c === '>' && depth === 0) { end = i; break; }
      }
      const head = src.slice(m.index!, end + 1);
      // **判据是「用了 AdminEmpty」,不是「写了 locale」** —— 2026-07-31 批 3 实测:
      // `locale={{ emptyText: '暂无风控告警' }}` 照样过关,而它正是规范要消灭的裸文案
      // (只说"没有",不说"这里是什么、为什么空、下一步做什么")。全后台还有 11 处。
      if (!/locale=\{\{\s*emptyText:\s*<AdminEmpty/.test(head)) offenders.push(`${f}:${src.slice(0, m.index!).split('\n').length}`);
    }
  }
  assert.ok(tables >= 6, `扫到的表格太少(${tables}),守卫可能扫空了`);
  assert.deepEqual(offenders, [],
    `这些表格没给空态,会显示 antd 默认「暂无数据」(规范禁止,须用 <AdminEmpty>):\n  ${offenders.join('\n  ')}`);
});

test('页头必须在页面层,不许包进 Card/Tabs/Collapse 等容器', () => {
  // 2026-07-31 用户验收:游戏打码返水页「页头没统一」—— 它把 AdminPageHeader 写进了
  // <Card> 里,标题被框在白卡片中,其余页面都是卡片之外。规范里的间距(16px)也是按
  // 「页头在容器外」定的,包进去还会连带间距漂移(参见批 1 的 Space size="large" 那次)。
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { const p = `${d}/${e}`;
    if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.tsx')) files.push(p); } };
  walk('src/app/admin');
  const CONTAINERS = ['Card', 'Tabs', 'Collapse', 'Drawer', 'Modal'];
  const offenders: string[] = [];
  let checked = 0;
  for (const f of files) {
    const src = codeOf(f);
    const at = src.indexOf('<AdminPageHeader');
    if (at === -1) continue;
    checked += 1;
    const before = src.slice(0, at);
    for (const c of CONTAINERS) {
      const opens = (before.match(new RegExp(`<${c}\\b`, 'g')) ?? []).length;
      const closes = (before.match(new RegExp(`</${c}>`, 'g')) ?? []).length;
      if (opens > closes) { offenders.push(`${f}(被 ${c} 包住)`); break; }
    }
  }
  assert.ok(checked >= 10, `扫到的页头太少(${checked}),守卫可能扫空了`);
  assert.deepEqual(offenders, [],
    `这些页面把规范页头写进了容器里,标题会被框起来、与其余页面不一致:\n  ${offenders.join('\n  ')}`);
});

test('页面顶层容器不许自带内边距(外壳已给,再加就比别的页多缩一截)', () => {
  // 2026-07-31 实机量距:营销活动页整体比其余页多缩 24px —— 它的顶层 div 写了 padding:24,
  // 而外壳(AdminShell Content margin:16 + 居中容器)已经负责页面边距。
  // 页面各自加边距 = 每页缩进都不一样,正是「看着像原型」的来源之一。
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { const p = `${d}/${e}`;
    if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.tsx')) files.push(p); } };
  walk('src/app/admin');
  const offenders: string[] = [];
  let checked = 0;
  for (const f of files) {
    const src = codeOf(f);
    const at = src.indexOf('<AdminPageHeader');
    if (at === -1) continue;
    checked += 1;
    const r = src.lastIndexOf('return (', at);
    if (r === -1) continue;
    if (/padding(Inline|Left)?:\s*\d/.test(src.slice(r, at))) offenders.push(f);
  }
  assert.ok(checked >= 10, `扫到的页头太少(${checked}),守卫可能扫空了`);
  assert.deepEqual(offenders, [],
    `这些页面在页头之上的顶层容器里自己加了内边距,会与其余页面缩进不一致:\n  ${offenders.join('\n  ')}`);
});

test('已改造页不许自备状态色表 / 自写金额与日期格式', () => {
  // 2026-07-31 用户验收:奖金发放记录页「列表样式没按规范统一」—— 一查是三样都自己写了:
  // 本地状态色表(GRANT_TAG)、自写金额(`$${cents/100}`)、自写日期(toLocaleDateString)。
  // 单看每一处都"能跑",合起来就是同一份数据在不同页面长得不一样。
  const DONE = ['/users/', '/withdrawals/', '/deposits/', '/transactions/', '/rounds/', '/reconciliation/',
    '/promo-rules/', '/reward-budgets/', '/bonus-grants/', '/referrals/', '/referral-settings/',
    '/vip/', '/checkin/', '/game-plane/', '/banners/',
    '/risk/', '/risk-rules/', '/reports/',
    '/lottery/', '/lottery-draws/', '/lottery-bets/', '/lottery-exposure/', '/lottery-reports/', '/lottery-config/', '/custody/', '/config/ConfigClient', '/config/CustodyForm', '/DashboardView',
    '/tenants/', '/operators/', '/provider-settlement/', '/central/', '/compare/', '/services/', '/audit/', '/notifications/'];
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { const p = `${d}/${e}`;
    if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.tsx')) files.push(p); } };
  walk('src/app/admin');
  const scanned = files.filter((f) => DONE.some((d) => f.includes(d)));
  assert.ok(scanned.length >= 12, `扫描面异常(${scanned.length} 个文件)`);
  const bad: string[] = [];
  for (const f of scanned) {
    const src = codeOf(f);
    // ① 本地状态色表:一个对象字面量里同时出现 color: 与 label:/text:
    if (/\{\s*color:\s*'[a-z]+',\s*(label|text):/.test(src)) bad.push(`${f} 自备状态色表(应登记进 STATUS_TAGS)`);
    // ② 自写金额:分转元的 toFixed(2)。**必须同行出现 cents** —— 否则会把
    // `(bps / 100).toFixed(2)%`(基点转百分比)误判成金额(2026-07-31 批 3 实测踩到)。
    // 本项目金额一律以 Cents 命名(money.ts 铁律),这是可靠的区分依据。
    if (src.split('\n').some((l) => /\/\s*100\s*\)\s*\.toFixed\(2\)/.test(l) && /cents/i.test(l)))
      bad.push(`${f} 自写金额格式(应用 usdCell)`);
    // ③ 自写日期
    if (/toLocale(Date|Time)?String\('zh-CN'\)/.test(src)) bad.push(`${f} 自写日期格式(应用 timeCell)`);
  }
  assert.deepEqual(bad, [],
    `这些页面绕过了共享单元格/状态注册表,同一份数据会在不同页面长得不一样:\n  ${bad.join('\n  ')}`);
});

test('已改造页不许用 antd 裸 <Empty>,也不许在表格前另开一条空态分支', () => {
  // 2026-07-31 批 3 实机拍到:活动 ROI 视图显示的是「区间内暂无奖金发放」,而不是刚补的
  // 表格空态 —— 因为表格前面还有一条 `length === 0 ? <Empty …> : <Table …>` 的早退分支。
  // 两条空态路径必然漂移:运营看到的是前者,后者成了永远走不到的死代码。
  // 判据钉「不许出现 antd 的 <Empty」,连带把这类早退分支一起挡掉(它必然要用 <Empty>)。
  const DONE = ['/users/', '/withdrawals/', '/deposits/', '/transactions/', '/rounds/', '/reconciliation/',
    '/promo-rules/', '/reward-budgets/', '/bonus-grants/', '/referrals/', '/referral-settings/',
    '/vip/', '/checkin/', '/game-plane/', '/banners/', '/risk/', '/risk-rules/', '/reports/',
    '/lottery/', '/lottery-draws/', '/lottery-bets/', '/lottery-exposure/', '/lottery-reports/', '/lottery-config/', '/custody/', '/config/ConfigClient', '/config/CustodyForm', '/DashboardView',
    '/tenants/', '/operators/', '/provider-settlement/', '/central/', '/compare/', '/services/', '/audit/', '/notifications/'];
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const files: string[] = [];
  const walk = (d: string) => { for (const e of readdirSync(d)) { const p = `${d}/${e}`;
    if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.tsx')) files.push(p); } };
  walk('src/app/admin');
  const scanned = files.filter((f) => DONE.some((d) => f.includes(d)));
  assert.ok(scanned.length >= 12, `扫描面异常(${scanned.length} 个文件)`);
  const bad = scanned.filter((f) => /<Empty[\s/>]/.test(codeOf(f)));
  assert.deepEqual(bad, [],
    `这些页面用了 antd 裸 <Empty>(应用 <AdminEmpty>;若挡在表格前,连分支一起删掉,让表格自己的空态成为唯一路径):\n  ${bad.join('\n  ')}`);
});

test('六合彩拆页后,原来 6 个 Tab 的能力每一项都还有落点', () => {
  // 2026-07-31 批 4 把 1 页 6 Tab 拆成三处。拆页最大的风险不是难看,是**能力消失**:
  // 某个 Tab 的组件没被任何新页面渲染,而菜单、typecheck、单测全都不会响 ——
  // 表现是运营某天要改赔率,发现哪儿都找不到了(玩家端入口那轮的同一类教训)。
  // 判据钉「组件被渲染」而不是「文件存在」:文件在但没人 import 正是那种形态。
  // 2026-09-11 战役「六合彩修复」T14 再拆(PO 定,D-164):「期次管理」开新地址 `/admin/lottery-draws`,
  // DrawsTab 的落点随之搬到那一页;ReviewTab 留在开奖管理(原地址)。判据不变 —— 仍是「组件被渲染」。
  const NEED: Record<string, string[]> = {
    DrawsTab: ['src/app/admin/lottery-draws/LotteryDrawsClient.tsx'],
    ReviewTab: ['src/app/admin/lottery/LotteryClient.tsx'],
    OddsTab: ['src/app/admin/lottery-config/LotteryConfigClient.tsx'],
    SettingsTab: ['src/app/admin/lottery-config/LotteryConfigClient.tsx'],
    // 2026-09-14 PO 定:敞口看板与数据报表从注单页的折叠区拆成两个独立页,落点随之搬走。
    // 2026-09-17 按玩法族重做(PRD lottery-exposure-by-family):组件从 LotteryReports 的 ExposureTab 搬成
    // lottery-exposure/ExposureBoard,被断言的组件改名 —— 按守卫退休条款 ① 改指向,不是放宽。
    ExposureBoard: ['src/app/admin/lottery-exposure/LotteryExposureClient.tsx'],
    // 2026-09-17 期次数据报表整体重做(PRD lottery-draw-report):旧 ReportsTab 删除,落点组件换成 DrawReport(退休条款 ①改指向)。
    DrawReport: ['src/app/admin/lottery-reports/LotteryReportsClient.tsx'],
  };
  for (const [comp, hosts] of Object.entries(NEED)) {
    const rendered = hosts.some((h) => new RegExp(`<${comp}[\\s/>]`).test(codeOf(h)));
    assert.ok(rendered, `六合彩的「${comp}」拆页后没有任何页面渲染它 —— 该能力对运营已消失`);
  }
  // 且旧宿主不该再渲染期次管理(两处都在 = 拆了个寂寞,建期 / 作废 / 冲正出现在两个菜单里)。
  assert.ok(!/<DrawsTab[\s/>]/.test(codeOf('src/app/admin/lottery/LotteryClient.tsx')),
    '开奖管理页仍在渲染 DrawsTab —— 拆页后期次管理出现在两个地方');
  // 注单页同理(2026-09-14):拆出去之后注单页只放注单,两处都在 = 同一张看板出现在两个菜单里。逐个钉(纪律 ②⁷)。
  for (const comp of ['ExposureBoard', 'DrawReport']) {
    assert.ok(!new RegExp(`<${comp}[\\s/>]`).test(codeOf('src/app/admin/lottery-bets/LotteryBetsClient.tsx')),
      `六合彩注单页仍在渲染 ${comp} —— 拆页后它应当只在自己的独立页出现`);
  }
  // 资金托管同理:从系统配置的 Tab 提为独立页,表单必须真的被新页渲染。
  assert.match(codeOf('src/app/admin/custody/CustodyClient.tsx'), /<CustodyForm[\s/>]/,
    '资金托管页没有渲染 CustodyForm —— 收款/出款配置对运营已消失');
  // 且旧宿主不该再渲染它(两处都在 = 拆了个寂寞,配置面出现两份)
  assert.ok(!/<CustodyForm[\s/>]/.test(codeOf('src/app/admin/config/ConfigClient.tsx')),
    '系统配置页仍在渲染 CustodyForm —— 拆页后同一配置面出现在两个地方');
});

test('彩种开关与分类:六合彩归彩票厅,且关掉彩种玩家端整体不可见', () => {
  // 2026-07-31 用户报「开了六合彩前台没展示」查出的两件事:
  // ① `hk6` 目录码被判成 inhouse → 六合彩落在「⚡原创」厅(那个厅是自研可证明公平游戏);
  // ② 「启用彩种」只管下注,关掉后玩家在大厅仍看得到卡片、点进去是空页(死链),
  //    而后台文案写的是「开启后玩家端才可见」—— 界面承诺了它做不到的事。
  // 钉的是**落点**:分类判定认目录码 + 三个展示出口都过同一道闸(各写一次必然漂移成
  // 「卡片藏了但地址还能进」)。
  const cat = codeOf('src/lib/gameCategories.ts');
  assert.match(cat, /LOTTERY_CODES\.has\(args\.gameCode\)/,
    '分类判定不认彩票目录码 —— 六合彩会兜底进「原创」厅');
  const g = codeOf('src/lib/games.ts');
  assert.match(g, /async function disabledLotteryCodes/, '缺彩种展示闸');
  for (const fn of ['publishedGameCodes', 'isGameAvailable', 'publishedGameMeta']) {
    const i = g.indexOf(`function ${fn}(`);
    assert.ok(i > 0, `找不到 ${fn}`);
    const body = g.slice(i, i + 900);
    // **钉「用了」而不是「查了」**:第一版写成 `/disabledLotteryCodes|offLottery/`,
    // 把过滤那一行拆掉之后 `offLottery` 仍留在 Promise.all 里 —— 守卫照样绿(2026-07-31
    // 证伪当场抓到)。查了闸不用闸,正是最典型的「守卫写空」。
    assert.match(body, /offLottery\.has\(|disabledLotteryCodes\(tenantId\)\)\.has\(/,
      `${fn} 查了彩种闸却没拿它过滤 —— 会出现「卡片藏了但地址还能进」或反过来`);
  }
});

test('图表空态收在组件内,且占满图表高度', () => {
  // 2026-07-31:表格空态改完后,报表页图表区空着仍是一大片空白 —— 图表组件里的空态是
  // 裸「暂无数据」且固定 h-40,而图表 height 常是 220:卡片按有数据的高度撑开,
  // 里面一行小字浮在上半部,看起来像加载没完成。
  // 收在组件内而不是逐个调用点判(10 处调用,逐处判必漏)。
  for (const f of ['src/components/charts/LineChart.tsx', 'src/components/charts/BarChart.tsx']) {
    const s = codeOf(f);
    const i = s.indexOf('data.length === 0');
    assert.ok(i > 0, `${f} 没有空态分支`);
    const body = s.slice(i, i + 700);
    assert.match(body, /style=\{\{ height: H \}\}/,
      `${f} 空态没占满图表高度 —— 卡片会撑开一大片,里面浮一行小字`);
    assert.ok(!/>\s*暂无数据\s*</.test(body), `${f} 空态还是裸「暂无数据」`);
    assert.match(s, /emptyText\?: string/, `${f} 不支持传入「为什么空」的说明`);
  }
});

test('旧页头 PageTitle 已收编为 AdminPageHeader 的别名(不许两套实现并存)', () => {
  const s = codeOf('src/app/admin/PageTitle.tsx');
  assert.match(s, /export \{ AdminPageHeader as PageTitle \}/,
    'PageTitle 又变回独立实现 —— 两个页头组件并存 = 两套形态,正是改版要消灭的');
  assert.ok(!/<Title/.test(s), 'PageTitle 里出现了自己的标题渲染');
});

test('后台文案里不许出现字面 markdown —— antd 不解析,会显示成星号', () => {
  // **实机验收才抓得到的一类**(2026-08-02 LLM 批第三次栽):常量/JSX 里写 `**强调**`,
  // 经 antd `<Text>` / `<Paragraph>` / Alert 的 description 原样渲染成字面星号。
  // typecheck / 单测 / 服务层 E2E / HTTP 层 E2E **全绿也发现不了** —— 只有打开页面才看得见。
  // 那次数同类,除了新页还查出两处既有的(游戏方结算说明、六合彩热力图说明)。
  // 要强调就用 `<Text strong>` / `<b>`。
  const files = execSync(`find src/app/admin src/components/admin -name '*.tsx' -o -name '*.ts'`,
    { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  assert.ok(files.length >= 30, `只扫到 ${files.length} 个后台文件 —— 守卫多半在空转`);

  // **必须跟踪块注释状态,不能只看行首**(写这条守卫时当场返工):第一版只豁免
  // 以 `//` / `*` / `{/*` 开头的行,于是跨行注释块的中间行(它们既不以 `//` 开头,
  // 也可能不以 `*` 开头)全被当成渲染文案报出来 —— 7 条命中里 6 条是误报。
  // **一条会误报的守卫最终会被人关掉**,和没有守卫是一回事。
  const bad: string[] = [];
  for (const f of files) {
    let inBlock = false;
    for (const [i, line] of readFileSync(f, 'utf8').split('\n').entries()) {
      const code = line.trim();
      const opens = /\{?\/\*/.test(line);
      const closes = /\*\/\}?/.test(line);
      if (inBlock) {                       // 块注释内部:整行豁免
        if (closes) inBlock = false;
        continue;
      }
      if (opens && !closes) { inBlock = true; continue; }
      if (opens && closes) continue;       // 单行块注释
      if (code.startsWith('//')) continue;
      if (/\*\*[^*\s][^*]*\*\*/.test(line)) bad.push(`${f}:${i + 1}  (星号)`);
      // **反引号同理**(2026-08-03 实机验收撞到):资金托管页把「`npm run payout:signer`」
      // 原样显示成带反引号的一串。星号和反引号是同一个缺陷类,原来只扫了一半 ——
      // 「数同类」不是查出一个就改一个,是把整类一次扫干净。
      // 只查 **JSX 文本节点**里的反引号(`>…`x`…<`),不查 JS 表达式:
      // 模板字符串 / 正则 / 类型里的反引号都是正常代码,一起扫会满屏误报,
      // 而**一条会误报的守卫最终会被人关掉**(与上面那条返工同一理由)。
      if (/>[^<>{}]*`[^`\n]{2,60}`[^<>{}]*</.test(line)) bad.push(`${f}:${i + 1}  (反引号)`);
    }
  }
  assert.deepEqual(bad, [], `这些行的文案含 markdown 星号,会在后台原样显示:\n${bad.join('\n')}`);
});

// **同一缺陷类的另一半:文案不长在页面里,长在纯层模块里**(2026-09-11 积木台批 2 实机撞到)。
//
// 上面那条只扫 `src/app/admin` 与 `src/components/admin`。而本仓库有一类模块**专门产出
// 给运营看的句子**,页面只是把它们塞进 `<Text>` —— 星号于是原样显示,而那几个文件
// 一个都不在扫描面里。实撞:积木台右栏的出款条件回读写着「**不挡提现**」,
// 页面上就是四个星号;同一天 `promoBlocks` 的积木说明里还有一处同样的。
//
// **为什么是登记表而不是「扫整个 src/lib」**:`src/lib` 里绝大多数带星号的字符串
// **永远不会进界面**(跨租户登记表的理由、守卫的断言文案、注册表的说明),
// 扫全量会红在一大片正确代码上 —— 而**红在正确的代码上比不扫更糟,它会被人关掉**
// (纪律:遍历必须有边界)。所以出口是登记表,加一条要能说出「它渲染在哪一页」。
const PROSE_MODULES: Array<{ file: string; renderedAt: string }> = [
  { file: 'src/lib/specReadback.ts', renderedAt: '积木台右栏「这条活动会怎么发钱」的每一行' },
  { file: 'src/lib/promoBlocks.ts', renderedAt: '积木台的积木脸、积木说明、预检提示' },
  { file: 'src/lib/promoWithdrawalSpec.ts', renderedAt: '提现审核页的稽核原因、360 抽屉的出款条件行、玩家奖金中心' },
  { file: 'src/lib/cronDegraded.ts', renderedAt: '服务状况页定时任务那张表的「说明」列' },
  { file: 'src/lib/specConfirm.ts', renderedAt: 'AI 摆完积木后的逐项确认' },
];

test('给运营看的句子长在纯层里时,同样不许写 markdown —— 页面只是把它塞进 <Text>', () => {
  const bad: string[] = [];
  for (const { file, renderedAt } of PROSE_MODULES) {
    assert.ok(existsSync(join(ROOT, file)),
      `登记表指着一个不存在的文件 ${file} —— 改名之后这条豁免会静默失效`);
    const src = readFileSync(join(ROOT, file), 'utf8');
    let inBlock = false;
    for (const [i, line] of src.split('\n').entries()) {
      const code = line.trim();
      const opens = /\/\*/.test(line);
      const closes = /\*\//.test(line);
      if (inBlock) { if (closes) inBlock = false; continue; }
      if (opens && !closes) { inBlock = true; continue; }
      if (opens && closes) continue;
      if (code.startsWith('//') || code.startsWith('*')) continue;
      // 只看**字符串字面量内部** —— 这几个文件的正文里还有大量正常代码。
      for (const m of line.matchAll(/(['"`])((?:(?!\1).)*)\1/g)) {
        if (/\*\*[^*\s][^*]*\*\*/.test(m[2])) bad.push(`${file}:${i + 1}  → 渲染在:${renderedAt}`);
      }
    }
  }
  assert.deepEqual(bad, [],
    `这些句子会被页面原样显示成字面星号(要强调就让页面用 <Text strong>,别把 markdown 写进字符串):\n${bad.join('\n')}`);
});

test('列表列宽:每列必须写宽度,且 scroll.x = 各列宽之和(提现审核)', () => {
  // **两次实机才凑齐的一条判据**(2026-08-09):
  // ① 某一列不写 width 时,antd 拿 `scroll.x` 减掉其余列的固定宽当余量,
  //    余量不够时**既不换行也不省略,直接溢出压住右邻列** —— 实机上账号与单号叠在一起;
  // ② `scroll.x` 写得比列宽之和大,多出来的那截会让固定在右的操作列**盖住**它左边那一列
  //    (实机上「时间」整列消失,看起来像少做了一列);写得比可用宽度大则挂无谓的横滚条。
  // 两种都是 typecheck / 单测全绿、只有打开浏览器才看得见的。
  const s = codeOf('src/app/admin/withdrawals/WithdrawalsManager.tsx');
  const cols = s.slice(s.indexOf('const columns'), s.indexOf('return ('));
  const titles = [...cols.matchAll(/title: '([^']+)'/g)].map((m) => m[1]);
  const widths = [...cols.matchAll(/width: (\d+)/g)].map((m) => Number(m[1]));
  assert.ok(titles.length >= 5, `只解析出 ${titles.length} 列 —— 守卫多半在空转`);
  assert.equal(widths.length, titles.length,
    `${titles.length} 列但只有 ${widths.length} 个 width —— 没写宽度的那列会溢出压住右邻列`);

  const sum = widths.reduce((a, b) => a + b, 0);
  const declared = Number(/scroll=\{\{ x: (\d+) \}\}/.exec(s)?.[1] ?? NaN);
  assert.equal(declared, sum, `scroll.x=${declared} ≠ 列宽之和 ${sum} —— 差值会让固定列盖住相邻列或挂出无谓横滚条`);
  // 1280 笔记本减去 224 侧栏与卡片留白,表格实测可用 ~967px。超了就是默认横滚。
  assert.ok(sum <= 967, `列宽之和 ${sum} 超过 1280 屏上表格的可用宽度 967 —— 默认会出横滚条`);
});

test('提现审核:撤下来的列在详情抽屉里必须有落点,且「通过」不许染成危险色', () => {
  const s = codeOf('src/app/admin/withdrawals/WithdrawalsManager.tsx');
  const cols = s.slice(s.indexOf('const columns'), s.indexOf('return ('));
  const titles = [...cols.matchAll(/title: '([^']+)'/g)].map((m) => m[1]);
  for (const banned of ['单号', '打款交易']) {
    assert.ok(!titles.includes(banned), `「${banned}」列回流了 —— 它已撤进详情抽屉,列表放不下 8 列`);
  }
  // 撤列必须有落点(与用户管理 360 抽屉同一条纪律):**逐项各一条断言**,
  // 合成一条 `some` 的话少一项照样绿(纪律 ②⁷)。
  const drawer = s.slice(s.indexOf('<Drawer'));
  assert.ok(drawer.length > 200, '找不到详情抽屉 —— 撤列丢信息不是瘦身是截肢');
  for (const kept of ['提现单号', '打款交易', '画像价值档']) {
    assert.match(drawer, new RegExp(kept), `详情抽屉缺「${kept}」—— 列表撤掉它之后就没有任何地方能看到了`);
  }
  // 「通过」恒定一种颜色:风险提示归二次确认弹窗,颜色归语义(主色=正向,红=拒绝)。
  assert.ok(!/danger=\{w\.riskReview\}/.test(s),
    '「通过」按钮又按风控标记染成红色了 —— 同一列里同一个按钮忽红忽紫,读起来像两种操作');
  assert.match(s, /okButtonProps=\{w\.riskReview \? \{ danger: true \}/,
    '风控行的二次确认必须仍是危险确认 —— 按钮不染色的前提是这一步还拦得住人');
});

test('积木台:开场不许是个空盒子 —— 给能点的例子,不是又一句「你可以说……」', () => {
  // ⚠️ 2026-09-11 重写:原来这条钉的是 AI 对话面板(`AiPanel.tsx`),它随积木台退役。
  // **钉的东西没变** —— 2026-08-09 实机撞到的是「打开一个巨大的空盒子」:两栏各撑 560px、
  // 各摆一个一模一样的空插画,提示语和输入框的 placeholder 还是同一句话。
  // 积木台的开场不再是空的(画布一进来就有五条轨道),剩下要钉的是那一行 AI:
  // 它必须给**可点的例子**,而不是让运营对着一个空输入框想「我该怎么说」。
  const s = codeOf('src/app/admin/promo-rules/AiBar.tsx');

  assert.match(s, /const EXAMPLES = \[/, '开场示例句没了 —— 运营最卡的是「我该怎么说」');
  const examples = (s.match(/^\s{2}'[^']{10,}',$/gm) ?? []).length;
  assert.ok(examples >= 3, `可点的例子只有 ${examples} 条 —— 至少要覆盖充值 / 返现 / 挑战三类`);
  // 例子必须**能点**,不是摆着看的一段说明。
  assert.match(s, /onClick=\{\(\) => \{ if \(!busy\) \{ setText\(e\); void run\(e, \[\]\); \} \}\}/,
    '例子点不动 —— 那就只是又一句「你可以说……」');

  // 「没配大模型」要**说清去哪儿配**,而不是把那一行藏起来或只给一句禁用提示。
  assert.match(s, /去配置大模型/, '没配大模型时没给配置入口 —— 运营只会以为系统没这个功能');

  // 四种结果各自一路:做不到 / 红线 / 在问你 / 失败。合并成一句「生成失败」的话,
  // 运营无从下手 —— 这四件事的处置完全不同(2026-08-09 定的三条铁律之三)。
  for (const [k, why] of [
    ['cantDo', '「做不到」被并进失败里 —— 它不是错误,是需求'],
    ['redline', '撞红线与「回答用不了」混成一路 —— 前者再试一百次也是这个结果'],
    ['ask', '模型在问运营时没有单独一路 —— 那是对的,不是失败'],
    ['failure', '失败原因没有单独一路'],
  ] as const) {
    assert.ok(new RegExp(`d\\.${k}`).test(s), why);
  }
});

test('积木台:画布必须是原型的轨道骨架,不是 antd 拼的表单', () => {
  // **三轮「和原型差很多」换来的这一条**(原文钉的是 AI 面板的聊天气泡,2026-09-11 换成画布)。
  // 根因不是配色也不是间距:antd 没有「轨道 + 积木」这种形态,拿 Card 当积木、Tag 当轨道
  // 拼出来的必然是一张表单,而这一页要的是一块画布。
  // 骨架落在 `globals.css` 的 `.pb-*`(与原型类名一一对应,映射表写在那个 CSS 块头部)。
  const css = readFileSync('src/app/globals.css', 'utf8');
  const s = codeOf('src/app/admin/promo-rules/PromoBuilder.tsx');

  // ① 原型定稿件必须在仓库里 —— 它原来只躺在会话临时目录,换个会话就没了,
  //    于是只能照注释猜,连着三轮对不上(2026-08-09 查清)。
  assert.ok(existsSync('docs/prototypes/2026-09-11-promo-block-builder.html'),
    '积木台的原型定稿件不在仓库里 —— 没有可对照的靶子,下一轮还会「差很多」');

  // ② 骨架类必须成套存在。两条口径缺一不可:
  //    (a) **逐条断言**,不用 every 合并 —— 合并的话少定义一个照样绿(纪律 ②⁷);
  //    (b) **按「定义」匹配,不按子串** —— `.pb-blk` 是 `.pb-blk-t` 的前缀,
  //        用 includes 的话把类名改错也照样绿(玩家端栽过一次,后台又栽过一次)。
  // ⚠️ 这条第一版写成 `\.pb-why(?![\w-])[^{]*\{`,**证伪时没红**:`[^{]*` 会跨行,
  //    而这个 CSS 块头部的「原型类名 → 实现类名」映射表里就写着每一个类名 ——
  //    于是注释里的名字让断言恒真(#233 的同一形态,这次栽在自己新写的守卫上)。
  //    改成**行首 + 基础定义**:选择器必须以这个类收尾(`.pb-blk {` / `.pb-blk, .x {`),
  //    只有修饰态(`.pb-blk[data-state=…] {`)不算 —— 那正是 `.db-stat` 那次踩过的前缀坑。
  for (const cls of ['pb-canvas', 'pb-lanes', 'pb-lane', 'pb-lane-lab', 'pb-node',
    'pb-track', 'pb-slot', 'pb-blk', 'pb-blk-t', 'pb-blk-v', 'pb-blk-badge',
    'pb-conn', 'pb-bar', 'pb-chip', 'pb-pal-item', 'pb-why', 'pb-legend']) {
    assert.match(css, new RegExp(`^\\.${cls}\\s*[,{]`, 'm'),
      `globals.css 里没有 .${cls} 的**基础**定义 —— 画布会用一个没有样式的类名,退回 antd 拼装且零报错`);
  }

  // ③ 主体必须真的用上了(定义了不用 = 白写)
  assert.match(s, /className="pb-canvas"/, '画布骨架没接上 —— 轨道会退成一列 Card');
  assert.match(s, /className="pb-lanes"/, '轨道容器没接上 —— 那条把五轨串起来的渐变线会消失');
  assert.match(s, /className="pb-blk"/, '积木骨架没接上');
  assert.match(s, /className="pb-bar"/, '底栏骨架没接上');
  assert.match(s, /className="pb-why"/, '灰积木的原因行没接上 —— 拖不动又不说为什么,运营的结论是「系统坏了」');

  // ④ 五条轨道**全部画出来**,包括本批还收不进积木的那条:
  //    藏起来的话,运营会以为「出款条件」这件事这个系统压根不管。
  assert.match(s, /LANES\.map\(/, '轨道不是从 LANES 渲染的 —— 手写一份必然与判定层漂移');

  // ⑤ 五态**不是只靠颜色**:黄块与红块都带角标文字(色觉差异的人也读得出来)。
  assert.match(s, /data-state=\{state\}/, '积木没有按状态标记 —— 五态会退成一种长相');
  assert.match(s, /AI 补的:/, '黄块没有角标文字 —— 只靠颜色编码,色觉差异的人读不出来');
});
// ── 系统配置拆分后:每一块配置都必须有页面在渲染它(2026-08-10)──────────────
//
// 拆页最大的风险是**能力消失**:组件搬完之后没被任何页面 import,
// 而菜单、typecheck、单测全都不会响 —— 运营某天要改额度,发现哪儿都找不到了。
// 所以这里钉的是「**被渲染**」,不是「文件存在」(拆页纪律第 5 条)。
test('系统配置拆分后:四块配置各有落点,一块都不许消失', () => {
  const config = codeOf('src/app/admin/config/ConfigClient.tsx');
  for (const [comp, what] of [
    ['SettingsForm', '站点基础(品牌 / 币种 / 时区)'],
    ['MailForm', '邮件服务'],
    ['LoginAlertForm', '登录提醒'],
  ] as [string, string][]) {
    // 2026-12-21 X11 改判定:原写 `<${comp}\s*/>`,只认「不带属性」的写法 —— 它要钉的是「这一块被渲染了」,
    // 不是「这一块不收参数」。站点基础从 X11 起收服务端取好的 `v2HiddenHalls`(新版开关说明里的厅名,
    // 内置分类表是 server-only 只能在 page.tsx 取),原判定把「照常渲染、多传一个参数」误判成「这一块消失了」。
    // 放宽到「自闭合元素、可带属性」;没渲染 / 换成别的组件照样红。
    assert.match(config, new RegExp(`<${comp}(\\s+[^<>]*)?\\s*/>`), `「${what}」没有被系统配置页渲染`);
  }
  // 拆去独立页的两块**不该**再出现在系统配置里(两个入口比一个更糟):
  //  · AI 客服接入 → `/admin/support`
  //  · 风险与额度 → `/admin/limits`「资金限额」(2026-08-31,归属改到风控组)
  assert.doesNotMatch(config, /SupportForm/, 'AI 客服接入又回到了系统配置页,与独立页重复');
  assert.doesNotMatch(config, /LimitsForm/, '资金限额又回到了系统配置页,与「资金限额」独立页重复');
});

test('四道资金闸已从「站点基础」搬走,且没有在两处各留一份', () => {
  const settings = codeOf('src/app/admin/settings/SettingsForm.tsx');
  // 负向断言,必须能红:这几个 name 只要还在品牌表单里,就是没搬干净。
  for (const name of ['depositMinUsd', 'gameMaxBet', 'gameMaxPayout', 'adjustMaxPerTx']) {
    assert.doesNotMatch(settings, new RegExp(`name="${name}"`),
      `「${name}」还留在站点基础表单里 —— 同一个字段两处可改必然漂移`);
  }
  // 2026-08-31 落点:风控组的独立页「资金限额」。
  // **最小充值金额不在这张表里** —— 它不是拒绝闸是经营参数,且「资金托管」页早就有
  // 一个写同一个 `config.deposit.minUsd` 的输入框(两页两个保存按钮),已删掉重复的这一份。
  const limits = codeOf('src/app/admin/limits/LimitsForm.tsx');
  for (const name of ['gameMaxBet', 'gameMaxPayout', 'adjustMaxPerTx', 'depositManualCreditMaxUsd']) {
    assert.match(limits, new RegExp(`name="${name}"`), `「${name}」没有落到资金限额表单里`);
  }
  assert.doesNotMatch(limits, /name="depositMinUsd"/,
    '最小充值金额又回到资金限额页了 —— 它与「资金托管」页那个输入框写的是同一个字段');
  // 站点基础的保存体里也不许再提交这两块,否则改 Logo 会顺手覆盖额度。
  assert.doesNotMatch(settings, /body\.gameLimits\s*=/, '站点基础保存时仍在提交 gameLimits');
  assert.doesNotMatch(settings, /body\.adjustLimits\s*=/, '站点基础保存时仍在提交 adjustLimits');
  assert.doesNotMatch(settings, /body\.depositMinUsd\s*=/, '站点基础保存时仍在提交 depositMinUsd');
});

test('列表列宽:游戏库与游戏上架两张表 —— 每列都写宽度、scroll.x = 列宽之和', () => {
  // 2026-09-07 实机撞到:平台游戏库最右三列(游戏 / 代码 / 说明)**一列都没写 width**,
  // 而这张表也**没给 `scroll.x`** —— 于是它不横滚,而是把三列挤进剩下的 65px:
  // 实测各拿到 79 / 30 / 29px,「dice」竖着排成四行、「自定义胜率与赔率」竖着排成七行。
  // 单测与 typecheck 全绿,只有打开浏览器才看得见(与提现审核那条同一缺陷类)。
  // 租户「游戏上架」表同批查出同样两列(游戏 / 上架)—— 数同类,一起钉。
  const s = codeOf('src/app/admin/games/GamesClient.tsx');
  const widthOf = (token: string): number => {
    const t = token.trim().replace(/^\((.*)\)$/, '$1').trim();
    if (/^\d+$/.test(t)) return Number(t);
    if (t === 'COL_NAME') return COL_NAME;
    const ops = /^COL\.ops\((\d+)\)$/.exec(t);
    if (ops) return COL.ops(Number(ops[1]));
    const m = /^COL\.(\w+)$/.exec(t);
    if (m) {
      const v: unknown = (COL as unknown as Record<string, unknown>)[m[1]];
      if (typeof v === 'number') return v;
    }
    throw new Error(`列宽守卫认不出这个写法:「${t}」—— 加了新档位就在这里补上,别让它静默算成 0`);
  };

  // **两张表各钉一条**(纪律 ②⁷:合成一条的话,其中一张回退照样绿)。
  for (const [name, start, end, declName, minCols] of [
    // ⚠️ 结束锚是**数组自己那一行 `];`(按缩进定位)**,不是「下一段代码」——
    // 第一版用 `return (` 收尾,而状态列的 render 里就有一个 `return (`,
    // 片段当场被切短成 7 列(前置断言立刻红,那正是它该有的行为)。
    ['平台游戏库', 'const columns: ColumnsType<CatalogGame> = [', '\n    ];', 'PLATFORM_TABLE_X', 10],
    ['租户游戏上架', 'const columns: ColumnsType<TenantGame> = [', '\n  ];', 'TENANT_TABLE_X', 8],
  ] as [string, string, string, string, number][]) {
    const cols = regionFrom(s, start, end, `${name}列宽守卫`);
    const titles = [...cols.matchAll(/title: '([^']+)'/g)].map((m) => m[1]);
    const widths = [...cols.matchAll(/width: ([^,\n]+)/g)].map((m) => widthOf(m[1]));
    assert.ok(titles.length >= minCols, `${name}:只解析出 ${titles.length} 列 —— 守卫多半在空转`);
    assert.equal(widths.length, titles.length,
      `${name}:${titles.length} 列但只有 ${widths.length} 个 width —— 没写宽度的列会瓜分剩余空间,`
      + '剩余不够时既不换行也不省略,直接被挤成逐字竖排');

    // `scroll.x` 必须等于**列宽之和 + 复选框列**(复选框是 antd 自动生成的,不在 columns 里)。
    const sum = widths.reduce((a, b) => a + b, 0);
    const decl = regionFrom(s, `const ${declName} = `, ';\n', `${name}表宽常量`)
      .replace(`const ${declName} = `, '');
    const declaredSum = decl.split('+').reduce((a, t) => a + widthOf(t), 0);
    assert.equal(declaredSum, sum + COL.select,
      `${name}:${declName}=${declaredSum} ≠ 列宽之和 ${sum} + 复选框 ${COL.select} —— `
      + '差值会让固定在右的那一列盖住左邻列,或挂出无谓横滚条');
    assert.match(s, new RegExp(`scroll=\\{\\{ x: ${declName} \\}\\}`),
      `${name}:表格没把 ${declName} 接到 scroll.x 上 —— 常量算对了没接等于没改`);
  }

  // 复选框列两处都要显式给宽(默认 32px,实测那一格连内边距要 48)。
  // 只数 `rowSelection` 里的那一处(2026-09-24 起同文件「分类管理」表的**详情展开列**也写 `columnWidth: COL.select`,
  // 全文件裸数会数成 3;那一处由全后台横滚守卫 `adminTableScrollX` 管)。
  assert.equal((s.match(/rowSelection=\{\{(?:\s*\/\/[^\n]*\n)*\s*columnWidth: COL\.select/g) ?? []).length, 2,
    '两张表的复选框列没有都显式给宽 —— 默认 32px 会让复选框贴住右边那一列');
  // **一条与上面解析方式无关的事实**:两边共用同一个 `widthOf`,解析器坏掉(比如全算成 0)
  // 会让上面那条对称抵消、恒真。所以再钉一个独立的量级。
  assert.match(s, /const PLATFORM_TABLE_X[\s\S]{0,200}?COL\.ops\(2\);/,
    '平台表的操作列不再是 COL.ops(2) —— 两个按钮(停用 + 确认退市)放不下会折行');
  for (const col of ['fixed: \'right\'']) {
    assert.ok((s.match(new RegExp(col.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g')) ?? []).length >= 2,
      '两张表最右那一列没有都固定 —— 表格现在横滚,不固定的话每次操作都要先把表拖到最右边');
  }
});

// ── 新建类主操作放在列表工具栏左侧(2026-09-08 PO 拍板全后台统一)──────────────
//
// 场馆页先做,PO 看过之后要求全后台跟着改。规范原来写的是「一律进 `AdminPageHeader`
// 的 `extra`」,现在换了位置(理由见 admin-design:新建出来的东西出现在下面那张表里,
// 按钮该挨着它)。**「同一个位置」这条没丢,只是位置换了。**
//
// 判据是**「这个按钮产出的东西会不会出现在下面那张表里」**:
//  · 会 → 列表工具栏左侧(`headerTitle`);
//  · 不会 → 留页头(保存整页配置、跑一次扫描、刷新、返回/停用、说明文字、筛选下拉)。
// 所以这条守卫只扫「新建」两个字,不扫别的动作 —— 扫宽了会红在一堆正确的页头上,
// 而红在正确代码上的守卫会被人关掉。
test('新建类主操作不许再回到页头 extra(2026-09-08 全后台统一)', () => {
  const offenders: string[] = [];
  const scanned = repoFiles(/^src\/app\/(admin|platform)\/.*\.tsx$/);
  // 前置断言钉在**这一份**集合上(T08)。末尾那条原有的前置断言是另调一次 repoFiles、抄了一份正则 ——
  // 只改这一行的正则时它照样 >40,这条守卫空转而全绿(T02 附件 S-01 逐行证伪实测)。
  // 两个已知实例各占正则的一侧(admin / platform):只塌一侧时数量仍过线,只有它们抓得住。
  assert.ok(scanned.length > 40, `前置断言:后台页面扫描面为空或塌了,只扫到 ${scanned.length} 个`);
  for (const known of ['src/app/admin/venues/VenuesClient.tsx', 'src/app/platform/tenants/TenantManager.tsx']) {
    assert.ok(scanned.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了一侧`);
  }
  for (const f of scanned) {
    const src = codeOf(f);
    for (const m of src.matchAll(/<AdminPageHeader\b/g)) {
      // 取这个标签到它自己那个 `>` 为止(花括号内的 `>` 不算)
      const seg = src.slice(m.index, m.index + 1600);
      let depth = 0; let end = seg.length;
      for (let i = 1; i < seg.length; i++) {
        if (seg[i] === '{') depth++;
        else if (seg[i] === '}') depth--;
        else if (seg[i] === '>' && depth === 0) { end = i; break; }
      }
      const blk = seg.slice(0, end);
      if (!/extra=\{/.test(blk)) continue;
      if (/新建/.test(blk)) offenders.push(`${f}:${src.slice(0, m.index).split('\n').length}`);
    }
  }
  assert.deepEqual(offenders, [],
    `这些页面把「新建」类主操作放回了页头 extra —— 应放列表工具栏左侧(AdminTable 的 headerTitle):\n  ${offenders.join('\n  ')}`);
  // 前置断言:扫描面得真的扫到东西(集合塌了会静默全绿)。
  assert.ok(repoFiles(/^src\/app\/(admin|platform)\/.*\.tsx$/).length > 40, '后台页面扫描面塌了');
});

test('新建类主操作**真的接在列表工具栏上**(逐页钉,合成一条的话删掉任一页照样绿)', () => {
  // 纪律 ②⁷:一条断言盖多个落点,少一个照样绿 —— 而少的那一页就是"运营找不到新建按钮"。
  const PAGES: Array<[string, string]> = [
    ['src/app/admin/venues/VenuesClient.tsx', '新建场馆'],
    ['src/app/admin/operators/OperatorsClient.tsx', '新建操作员'],
    ['src/app/admin/operators/OperatorsClient.tsx', '新建角色'],
    ['src/app/platform/tenants/TenantManager.tsx', '新建租户'],
    ['src/app/admin/promo-rules/PromoRulesClient.tsx', '新建活动'],
    ['src/app/admin/lottery-draws/LotteryDrawsClient.tsx', '建期'],
    ['src/app/admin/deposits/DepositsClient.tsx', 'ManualCreditModal'],
  ];
  for (const [f, label] of PAGES) {
    const src = codeOf(f);
    const i = src.indexOf('headerTitle=');
    assert.ok(i > 0, `${f} 没有 headerTitle —— 新建按钮不在列表工具栏上`);
    // 从**每一个** headerTitle 起 1200 字符内找那个标签(一页可能有两张表)
    const found = [...src.matchAll(/headerTitle=/g)]
      .some((m) => src.slice(m.index, m.index + 1200).includes(label));
    assert.ok(found, `${f} 的 headerTitle 里没有「${label}」`);
  }
});

test('空态文案不指方位,说入口的名字(与玩家端那条同一判据)', () => {
  // 按钮一挪,「点右上角「新建 X」」当场变成假指路。玩家端为此立过规矩
  // (frontend-aurora「玩家文案一律不指方位」),后台同理 —— 这次挪按钮时
  // 四处空态文案里有三处写着「右上角」,场馆页那处还是上一轮我自己漏掉的。
  const offenders: string[] = [];
  const scanned = repoFiles(/^src\/app\/(admin|platform)\/.*\.tsx$/);
  // 前置断言(T08 · S-02):下面是「零命中」断言,扫描面塌成 0 时它恒绿。
  // 两个已知实例各占正则的一侧(admin / platform)。
  assert.ok(scanned.length > 40, `前置断言:后台页面扫描面为空或塌了,只扫到 ${scanned.length} 个`);
  for (const known of ['src/app/admin/venues/VenuesClient.tsx', 'src/app/platform/tenants/TenantManager.tsx']) {
    assert.ok(scanned.includes(known), `前置断言:扫描面里没有 ${known} —— 扫描面塌了一侧`);
  }
  for (const f of scanned) {
    const src = codeOf(f);
    for (const m of src.matchAll(/[右左][上下]角[^\n]{0,40}(新建|添加|创建)/g)) {
      offenders.push(`${f}:${src.slice(0, m.index).split('\n').length} — ${m[0].slice(0, 30)}`);
    }
  }
  assert.deepEqual(offenders, [], `这些文案还在按方位指路(按钮一挪就成了假指路):\n  ${offenders.join('\n  ')}`);
});

// ── 积木台:整页一起滚,画布钉住不跑(2026-09-12,两版之后的定稿)────────────
//
// 这一条的历史值得留着,因为**两个都对的目标会互相打架**:
//   · 第一版(整页一起滚):滚左边的积木列表去拿「出款」那三块时,
//     中间的轨道被一并滚出屏幕 —— 落点不在视野里,拖无可拖。
//   · 第二版(三栏各滚各的):画布不跑了,但它自己多一个小滚动条。
//     用户明确不要那个 —— 一个弹窗里冒出第二根滚动条,手感就碎了。
//   · 定稿:**整页一根滚动条,画布 `position: sticky` 钉在顶上**。滚多远它都在原地。
//
// 所以这里要同时钉两件事,少一件就会退回其中一个坏版本:
//   ① 主体是整页滚动(不是三栏各滚);
//   ② 画布是 sticky(不是跟着一起滚走)。
test('积木台:整页一根滚动条,而画布钉住不跑', () => {
  const s = codeOf('src/app/admin/promo-rules/PromoBuilder.tsx');

  const body = s.slice(s.indexOf('styles={{ body:'), s.indexOf('destroyOnHidden'));
  assert.match(body, /overflow:\s*'auto'/,
    '弹窗主体不再整页滚动 —— 三栏各滚各的会让画布自己多一根小滚动条,用户明确不要');

  const canvasAt = s.indexOf('className="pb-canvas"');
  assert.ok(canvasAt > 0, '找不到画布 —— 守卫已失去锚点');
  const canvas = s.slice(canvasAt, canvasAt + 300);
  assert.match(canvas, /position:\s*'sticky'/,
    '画布不再 sticky —— 滚左边的积木列表会把轨道一起滚走,拖过去没有落点');
  assert.match(canvas, /top:\s*0/, 'sticky 没给 top,钉不住');

  // 左栏不许再自己滚:它一滚,整页那根滚动条就不是唯一的了。
  const palAt = s.indexOf("gridTemplateColumns: '218px");
  const pal = s.slice(palAt, canvasAt);
  assert.ok(!/overflowY:\s*'auto'/.test(pal),
    '左栏又自己滚起来了 —— 弹窗里会出现第二根滚动条');
});

test('积木台:左栏要说出「点一下也能放」—— 能用但没人知道的入口等于没有', () => {
  const s = codeOf('src/app/admin/promo-rules/PromoBuilder.tsx');
  // 点击加积木一直是能用的(每块都有 onClick),而界面从没提过,
  // 于是运营只会去拖 —— 拖是这一栏里最难的那个动作:目标在另一栏、列表又长。
  const pal = s.slice(s.indexOf("gridTemplateColumns: '218px"), s.indexOf('className="pb-canvas"'));
  assert.ok(pal.length > 200, '切不出左栏那段 —— 守卫已失去锚点');
  assert.match(pal, /点一下/, '左栏没有告诉运营可以点击添加');
  assert.match(s, /onClick=\{\(\) => \{[\s\S]{0,400}?addBlock\(def\.type\)/,
    '点击添加这条路没了 —— 那句提示就成了假的');
});

// ── 积木上的「×」:就地删,不用点进编辑弹窗(2026-09-12 用户提)────────────
//
// 原来删一块要三步:点开积木 → 在弹窗里找「删除这块」→ 关弹窗。
// 用户的原话是「要不然每次点进去才能删除」。
//
// 两件事都要钉,少一件这个按钮就是坏的:
//   ① `stopPropagation` —— 不拦的话点「×」会**同时**触发积木自己的 onClick,
//      于是删完还弹出一个编辑弹窗(而它编辑的是一块已经不存在的积木);
//   ② 只读态不许出现 —— 生效中的活动不能改发放条件,给一个点了会被拒的按钮更糟。
test('积木台:每块积木有就地删除,且不会顺手打开编辑弹窗', () => {
  const s = codeOf('src/app/admin/promo-rules/PromoBuilder.tsx');

  const at = s.indexOf('className="pb-blk-x"');
  assert.ok(at > 0, '积木上没有就地删除按钮 —— 删一块又要点进弹窗里找');
  const btn = s.slice(at - 200, at + 400);

  assert.match(btn, /onClick=\{\(e\) => \{ e\.stopPropagation\(\); onRemove\(\); \}\}/,
    '删除按钮没有 stopPropagation —— 点它会连带触发积木的 onClick,删完还弹出编辑弹窗');
  assert.match(btn, /aria-label=/, '删除按钮没有无障碍名字,读屏软件只会念一个「×」');

  // 只读态不许渲染:整段必须被 `!readOnly` 包着。
  const guarded = s.slice(Math.max(0, at - 400), at);
  assert.match(guarded, /!readOnly \? \(/,
    '删除按钮在只读态也渲染了 —— 生效中的活动改不了发放条件,点了只会被拒');

  // 样式:常显(不是 hover 才出现)。hover 才出现的按钮,在触控板上要先移过去
  // 才知道它存在 —— 而「不知道能删」正是用户提这条的原因。
  const css = readFileSync(join(ROOT, 'src/app/globals.css'), 'utf8');
  const rule = css.slice(css.indexOf('.pb-blk-x {'), css.indexOf('.pb-blk-ok {'));
  assert.ok(rule.length > 50, '找不到 .pb-blk-x 的样式定义');
  assert.ok(!/display:\s*none/.test(rule), '删除按钮默认是隐藏的 —— 运营不会知道它在那儿');
  assert.match(rule, /opacity:\s*\.?\d/, '没有给默认透明度 —— 要么太抢戏,要么干脆看不见');
});
