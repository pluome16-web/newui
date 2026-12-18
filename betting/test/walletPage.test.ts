import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 交易记录页(`/wallet`)瘦身的守卫(2026-07-26 用户定:这一页只保留交易记录板块)。
//
// 删掉的是**余额展示 + 充值/提现按钮 + 奖金中心入口卡**。删入口这件事本身没有技术风险,
// 风险全在别处:**玩家发现不了自己少了什么,只有客服工单会慢慢变多**。
// 所以这里钉两头 —— 一头钉"不许悄悄加回来"(产品决定),另一头钉"被删的东西在别处还够得着"。
//
// 落点必须**按屏宽形态分开钉**:一个入口在桌面与移动各有一个落点时,写成「任一命中即通过」
// 的话,删掉其中一个照样绿(2026-07-26 证伪实测过一次)。

function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
}

const WALLET_PAGE = 'src/app/(member)/wallet/page.tsx';
const WALLET_CLIENT = 'src/app/(member)/wallet/WalletClient.tsx';
const TOPBAR = 'src/components/aurora/TopBar.tsx';
const MEMBER_MENU = 'src/components/aurora/MemberMenu.tsx';
const USER_MENU = 'src/components/aurora/UserMenu.tsx';
const OVERVIEW = 'src/app/(member)/account/page.tsx';

test('交易记录页只剩记录板块', () => {
  const page = codeOf(WALLET_PAGE) + codeOf(WALLET_CLIENT);

  // 前置:记录板块本身还在(否则下面全是拿空文件在比)
  assert.match(page, /wallet\/history/, '交易记录的取数没了 —— 守卫会空转');
  assert.match(page, /displayRows\.map/, '记录列表的渲染没了 —— 守卫会空转');

  // ⚠️ 判据要**剥掉空态那一段**再扫(2026-09-21 NFGG):这条守卫禁的是 2026-07-26 删掉的
  // 那一排**常驻**存取款按钮,而空态里那句「还没有任何交易 → 去充值」是规范要求的空态写法
  // (一句说明 + 一个主操作)。不剥的话它会红在一处完全正确的代码上,而「红在正确的代码上
  // 比不扫更糟,它会被人关掉」(纪律 ②ᵈ)。
  const scanned = page.replace(/function HistoryEmpty[\s\S]*?\n}\n/, '');
  assert.ok(scanned.length < page.length, '剥不掉空态那一段 —— 锚点丢了,下面会拿整份文件在扫');
  const banned: [RegExp, string][] = [
    [/可用余额/, '余额展示'],
    [/openWallet\(/, '存取款弹窗按钮'],
    [/href="\/wallet\/(deposit|withdraw)"/, '存款/取款按钮'],
    [/href="\/bonus"/, '奖金中心入口卡'],
  ];
  const back = banned.filter(([re]) => re.test(scanned)).map(([, n]) => n);
  assert.deepEqual(back, [],
    `这些东西回到了交易记录页(2026-07-26 用户明确要求删掉):${back.join(' · ')}`);
});

test('被删掉的三样东西,桌面与移动各自都还够得着', () => {
  const topbar = codeOf(TOPBAR);
  const menu = codeOf(MEMBER_MENU);
  const user = codeOf(USER_MENU);
  const overview = codeOf(OVERVIEW);
  for (const [f, src] of [[TOPBAR, topbar], [MEMBER_MENU, menu], [USER_MENU, user], [OVERVIEW, overview]] as const) {
    assert.ok(src.length > 200, `${f} 读不到或过短 —— 守卫会空转`);
  }

  // 顶栏行一的余额胶囊与「存款」按钮**不许被 `hidden` 包起来** ——
  // 它们是移动端唯一的常驻资金入口(个人中心左菜单在移动端根本不渲染)。
  // 同一行里的昼夜切换就是 `hidden lg:inline-flex`,照着抄一行是最可能发生的事。
  for (const [tag, why] of [['BalanceCapsule', '余额胶囊'], ['WalletActions', '存款按钮']] as const) {
    const line = topbar.split('\n').find((l) => l.includes(`<${tag}`));
    assert.ok(line, `顶栏找不到 <${tag}> —— ${why}没了`);
    assert.ok(!/\bhidden\b/.test(line), `顶栏的${why}被 hidden 包了 —— 移动端玩家会失去它`);
  }

  // 账户总览的余额卡:两端都渲染(它不在任何 hidden/lg:hidden 包裹里),
  // 是移动端唯一的「取款」落点 —— 左菜单在移动端不渲染。
  assert.match(overview, /href="\/wallet\/withdraw"/, '账户总览没有取款入口 —— 移动端玩家将无处取款');
  assert.match(overview, /可用余额/, '账户总览不再显示余额');

  // 桌面侧各自的落点
  assert.match(menu, /\/wallet\/withdraw/, '个人中心左菜单丢了取款入口(桌面)');
  assert.match(menu, /可用余额/, '个人中心左菜单丢了余额(桌面)');
  // 奖金中心 2026-09-11 起在优惠中心(PRD D-5):原来钉的是个人中心左菜单 + 头像下拉,
  // 这两处按 PRD 删掉了这一项,原判定会把「换了门」误判成「够不着」。改钉新门,**两种屏宽分开钉**:
  // 导航表里有它 · 电脑顶栏有进优惠中心的门 · 手机底部 Tab 有进优惠中心的门。
  assert.match(codeOf('src/components/aurora/promoRoutes.ts'), /href: '\/bonus'/, '优惠中心导航表丢了奖金中心');
  assert.match(codeOf('src/components/aurora/CategoryBarClient.tsx'), /href="\/promotions"/, '电脑顶栏没有进优惠中心的入口 —— 桌面玩家够不着奖金中心');
  assert.match(codeOf('src/components/aurora/MobileTabBarClient.tsx'), /href="\/promotions"/, '手机底部 Tab 没有进优惠中心的入口 —— 移动端玩家够不着奖金中心');
});
