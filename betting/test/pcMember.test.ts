import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

/**
 * 电脑端个人中心外壳 + 钱包 / 交易记录 / 收款地址 / 通知中心四页
 * (PRD docs/prd/2026-09-23-pc-nfgg-desktop.md §3.2 第 5–8 条;修订:逻辑一律不改,只做电脑端页面)。
 *
 * 钉三类事:① 电脑端结构照原型长出来了 ② 两栏钱包仍是那两份共享表单,另一栏只在电脑端挂载
 * ③ 手机那一份没被电脑端改动串进去。每条断言粒度 = 会各自出错的那个落点(纪律 ②⁷)。
 */
const read = (p: string) => readFileSync(p, 'utf8');
/** 去掉注释(块注释 · JSX 注释 · 行注释),免得注释里写着的名字让断言恒真(纪律 ②ʸ)。 */
const code = (p: string) => read(p)
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const MENU = 'src/components/aurora/MemberMenu.tsx';
const LAYOUT = 'src/app/(member)/layout.tsx';
const SHELL = 'src/components/wallet/WalletShell.tsx';
const DEP_PAGE = 'src/app/(member)/wallet/deposit/page.tsx';
const WD_PAGE = 'src/app/(member)/wallet/withdraw/page.tsx';
const DESKTOP_ONLY = 'src/components/aurora/pcMember/PcDesktopOnly.tsx';
const DEP_FORM = 'src/components/wallet/DepositForm.tsx';
const TX = 'src/app/(member)/wallet/WalletClient.tsx';
const BOOK = 'src/components/wallet/AddressBookManager.tsx';
const NOTIF = 'src/app/(member)/notifications/NotificationsClient.tsx';
const CSS = 'src/styles/pc/wallet.css';

// ── ① 个人中心外壳 ─────────────────────────────────────────────────────────────

test('外壳:电脑端左栏是原型 238 栏,只在 ≥1024 显示', () => {
  const desktop = regionFrom(code(MENU), 'export function MemberMenu(', 'export function MemberList(', '电脑端左栏');
  assert.match(desktop, /<aside className="pc-mmenu hidden lg:flex"/, '左栏不是 pc-mmenu,或者在手机上也显示了');
  assert.match(read(CSS), /\.pc-mmenu \{ width: 238px;/, '左栏宽度不是原型的 238');
});

test('外壳:左栏三件原有能力都还在(菜单走过滤函数 · 存 / 取款 · 退出登录)', () => {
  const desktop = regionFrom(code(MENU), 'export function MemberMenu(', 'export function MemberList(', '电脑端左栏');
  assert.match(desktop, /visibleMemberNav\(badges\)\.map/, '菜单没走 visibleMemberNav');
  assert.match(desktop, /href="\/wallet\/deposit" className="pc-dep"/, '余额块丢了存款');
  assert.match(desktop, /href="\/wallet\/withdraw" className="pc-wd"/, '余额块丢了取款');
  assert.match(desktop, /onClick=\{logout\}>退出登录</, '底部丢了退出登录');
});

test('外壳:原型的「帮助」没有帮助中心可去 → 正在接入(不许接成客服第二入口)', () => {
  const desktop = regionFrom(code(MENU), 'export function MemberMenu(', 'export function MemberList(', '电脑端左栏');
  assert.match(desktop, /openComingSoon\(\{\s*feature: '帮助中心'/, '「帮助」没走正在接入');
  assert.doesNotMatch(desktop, /openSupport|<SupportEntry/, '左栏的「帮助」接成了客服 —— 桌面悬浮球已在,同一入口一屏两处');
});

test('外壳:内容列的样子手机不变,外壳取好的读侧经 context 往下给', () => {
  const layout = code(LAYOUT);
  assert.match(layout, /<div className="flex w-full items-start gap-4">/, '外壳根节点的类变了 —— 手机也会跟着变');
  assert.match(layout, /<div className="min-w-0 flex-1">\s*<MemberShellProvider value=\{shellData\}>\{children\}<\/MemberShellProvider>/,
    '内容列没有经 MemberShellProvider 给页面数据,或者内容列的类变了');
  assert.match(layout, /lockedBonusCents: badges\.lockedBonusCents\.toString\(\)/, '锁定奖金不是取自外壳那份 memberBadges');
});

// ── ② 钱包两栏 ─────────────────────────────────────────────────────────────────

test('钱包:充值页右栏 = 共享的提现表单(连同同一份冷静期提示)', () => {
  const dep = code(DEP_PAGE);
  assert.match(dep, /import \{ WithdrawForm \} from '@\/components\/wallet\/WithdrawForm';/, '右栏不是共享提现表单');
  assert.match(dep, /peer=\{<><WithdrawCooldownNotice user=\{user\} \/><WithdrawForm \/><\/>\}/, '充值页没把提现表单作为电脑端另一栏');
});

test('钱包:提现页左栏 = 共享的充值表单', () => {
  const wd = code(WD_PAGE);
  assert.match(wd, /import \{ DepositForm \} from '@\/components\/wallet\/DepositForm';/, '左栏不是共享充值表单');
  assert.match(wd, /peer=\{<DepositForm fiatCurrencies=\{FIAT_DEPOSIT_CURRENCIES\} \/>\}/, '提现页没把充值表单作为电脑端另一栏');
  assert.match(wd, /<WithdrawCooldownNotice user=\{user\} \/>\s*<WithdrawForm \/>/, '提现页丢了冷静期提示');
});

test('钱包:另一栏只经 PcDesktopOnly 挂载(手机不挂、不取数),且放在充值左 / 提现右', () => {
  const shell = code(SHELL);
  const peer = regionFrom(shell, 'function PcWalletPeer(', 'export async function MobileWalletRecordHeader', '另一栏');
  assert.match(peer, /<div className="pc-wallet-col hidden lg:block">/, '另一栏外框在手机上也显示了');
  assert.match(peer, /<PcDesktopOnly>\{children\}<\/PcDesktopOnly>/, '另一栏的表单不是只在电脑端挂载 —— 手机会多发请求');
  const i = shell.indexOf("{active === '/wallet/withdraw' && peer");
  const panel = shell.indexOf('<div className="nfgg-wallet-panel glass rounded-3xl p-5 sm:p-6">');
  const j = shell.indexOf("{active === '/wallet/deposit' && peer");
  assert.ok(i > 0 && panel > i && j > panel, '另一栏的位置错了:提现页要把充值放在当前栏左边,充值页要把提现放在右边');
});

test('钱包:PcDesktopOnly 首渲染一律不挂,按 1024 断点决定挂不挂', () => {
  const d = code(DESKTOP_ONLY);
  assert.match(d, /useState\(false\)/, '首渲染就挂了 —— 服务端不知道屏宽,手机也会挂上');
  assert.match(d, /matchMedia\('\(min-width: 1024px\)'\)/, '断点不是 1024(与 lg: 不同源)');
  assert.match(d, /return on \? <>\{children\}<\/> : null;/, '不在电脑端时没有返回 null');
});

test('钱包:充值表单挂在电脑端时不会自己 POST(自动选网络 / 通道只在手机)', () => {
  const f = code(DEP_FORM);
  const guards = f.match(/!window\.matchMedia\('\(max-width: 1023\.98px\)'\)\.matches\) return;/g) ?? [];
  assert.equal(guards.length, 2, '充值表单挂载即自动选网络(会 POST 取地址)或自动选通道的那两道手机闸少了一道');
});

test('钱包:原型余额卡只在电脑端,锁定奖金 / 可领返水取自外壳、取不到写正在接入', () => {
  const shell = code(SHELL);
  assert.match(shell, /<PcWalletBalance initial=\{display\} \/>/, '钱包外壳没渲染电脑端余额卡');
  const card = code('src/components/aurora/pcMember/PcWalletBalance.tsx');
  assert.match(card, /<div className="pc-balcard hidden lg:flex">/, '电脑端余额卡在手机上也显示了');
  assert.match(card, /useMemberShellData\(\)/, '锁定奖金 / 可领返水不是取自外壳');
  assert.match(card, /formatUsdCents\(shell\.lockedBonusCents\)/, '锁定奖金没显示');
  assert.match(card, /formatUsdCents\(shell\.rebateClaimableCents\)/, '可领返水没显示');
  assert.equal((card.match(/<span className="pc-soon">正在接入<\/span>/g) ?? []).length, 2, '取不到时没有写正在接入(会被补成 0)');
});

// ── ③ 交易记录 ─────────────────────────────────────────────────────────────────

test('交易记录:状态筛选照原型画出来,点了走正在接入,取数不带状态参数', () => {
  const tx = code(TX);
  assert.match(tx, /const PC_STATUS_CHIPS = \['审核中', '打款中', '已完成', '已退回'\] as const;/, '状态筛选四档不全');
  const head = regionFrom(tx, '<div className="pc-tx-head hidden lg:flex">', '{hError && history.length > 0', '电脑端筛选行');
  assert.match(head, /PC_STATUS_CHIPS\.map[\s\S]*onClick=\{\(\) => openComingSoon\(/, '状态筛选点了没走正在接入');
  assert.match(head, /FILTERS\.map[\s\S]*onClick=\{\(\) => setHistType\(c\.v\)\}/, '电脑端类型筛选没接到同一个 state');
  const load = regionFrom(tx, 'const loadHistory = useCallback', 'const loadDeposits', '取数');
  assert.doesNotMatch(load, /status/, '交易记录取数带上了状态参数 —— PRD 修订撤掉了这一条(不改接口)');
});

test('交易记录:电脑端是原型 6 列表 + 点行展开', () => {
  const tx = code(TX);
  const desk = regionFrom(tx, '<table className="pc-mem-tbl">', '</table>', '电脑端表格');
  assert.equal((desk.match(/<th[ >/]/g) ?? []).length, 6, '表头不是 6 列');
  assert.match(desk, /onClick=\{hasDetail \? \(\) => toggleRow\(h\.id\) : undefined\}/, '行不能点开详情');
  assert.match(desk, /\{open && \(/, '展开的详情行不是按点击显示');
});

// ── ④ 收款地址 ─────────────────────────────────────────────────────────────────

test('收款地址:手机那一份只多了一个 lg:hidden,里面没有任何电脑端的类', () => {
  const book = code(BOOK);
  const phone = regionFrom(book, '<div className="space-y-4 lg:hidden">', '<div className="pc-addr-page hidden lg:block">', '手机版面');
  assert.doesNotMatch(phone, /\bpc-/, '手机那一份里混进了 pc- 类');
  assert.equal((phone.match(/\blg:/g) ?? []).length, 1, '手机那一份里除了根上的 lg:hidden 还多了别的 lg: 变体');
  // 手机原有的四个骨架类逐个钉(改版前的原样)
  for (const cls of [
    'glass rounded-3xl p-5 sm:p-6',
    'glass-thin flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 transition',
    'glass space-y-4 rounded-3xl p-5 sm:p-6',
    'au-btn w-full',
  ]) assert.ok(phone.includes(`className="${cls}"`), `手机版面的「${cls}」变了`);
});

test('收款地址:电脑端是原型两列卡片 + 链选择卡片,且与手机共用同一套数据与提交', () => {
  const book = code(BOOK);
  const desk = regionFrom(book, '<div className="pc-addr-page hidden lg:block">', '{delId && (', '电脑端版面');
  assert.match(desk, /<div className="pc-addr-list">/, '已绑定地址不是两列卡片');
  assert.match(desk, /className="pc-mem-net" data-on=\{family === f\.key\}/, '选链不是原型的卡片');
  assert.match(desk, /<form onSubmit=\{submit\}/, '电脑端表单没用同一个 submit');
  assert.match(desk, /onClick=\{\(\) => setDelId\(a\.id\)\}/, '电脑端删除没走同一个删除确认');
  assert.match(desk, /\{a\.coolingLabel\}/, '电脑端冷静期不是服务端给的整句');
  assert.match(desk, /disabled=\{saveDisabled\}/, '电脑端保存按钮没用同一份可点判定');
  assert.match(read(CSS), /\.pc-addr-list \{ display: grid; grid-template-columns: 1fr 1fr;/, '两列样式没了');
});

// ── ⑤ 通知中心 ─────────────────────────────────────────────────────────────────

test('通知中心:手机卡片流在电脑端整块让位,电脑端是左 340 列表 + 右详情', () => {
  const n = code(NOTIF);
  assert.match(n, /\{\(!currentError \|\| hasCachedContent\) && \(\s*<div className="lg:hidden">/, '手机卡片流没在电脑端让位');
  assert.match(n, /<div className="pc-msgwrap hidden lg:grid">/, '电脑端列表 + 详情在手机上也显示了');
  assert.match(read(CSS), /\.pc-msgwrap \{ grid-template-columns: 340px 1fr;/, '左栏不是原型的 340');
  const pc = regionFrom(n, 'function PcMessages(', 'function InboxCard(', '电脑端通知');
  assert.match(pc, /if \(r\.unread && !busy\) onRead\(r\.id\)/, '点列表项没有标记已读');
  assert.match(pc, /onClick=\{onReadAll\}/, '全部已读没接上');
  assert.match(pc, /sort\(\(a, b\) => Number\(b\.pinned\) - Number\(a\.pinned\)\)/, '置顶公告没排在最前');
});
