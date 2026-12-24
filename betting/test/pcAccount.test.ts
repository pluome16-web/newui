import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * 电脑端账户四页 + 找回密码(PRD docs/prd/2026-09-23-pc-nfgg-desktop.md §3.2 第 12–16 条)的结构钉子。
 * 手机那一支的断言在各自的老守卫里(memberCenter / referralMobile / passwordReset …),这里只钉电脑端新长出来的东西,
 * 以及「电脑端改动不许串进手机」的那几个接缝。逐项一条(纪律 ②⁷)。
 */
const read = (p: string) => readFileSync(p, 'utf8');
/** 去掉注释再判 —— 注释里解释「为什么」时常原样写着被钉的名字。 */
const code = (p: string) => read(p)
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

const GLOBALS = 'src/app/globals.css';
const SECURITY = 'src/app/(member)/account/security/SecurityClient.tsx';
const REFERRAL = 'src/app/(member)/referral/ReferralClient.tsx';
const ACCOUNT = 'src/app/(member)/account/page.tsx';
const FORGOT = 'src/app/forgot-password/ForgotClient.tsx';
const RESET = 'src/app/reset-password/ResetClient.tsx';

// ── 找回密码:手机那几条样式原来写在顶层,电脑端也在吃 ─────────────────────────────

/** 找到 `sel {` 所在位置外层最近的 @media 头(按括号深度往回数)。顶层返回 null。 */
function enclosingMedia(css: string, sel: string): string | null {
  const src = css.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length));
  const at = src.indexOf(sel);
  assert.ok(at >= 0, `前置:globals.css 里找不到 ${sel}`);
  let depth = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (src[i] === '}') depth++;
    else if (src[i] === '{') {
      if (depth === 0) {
        const head = src.slice(src.lastIndexOf('}', i) + 1, i).trim();
        return head.split('\n').pop()!.trim();
      }
      depth--;
    }
  }
  return null;
}

for (const sel of ['.nfgg-forgot-note {', '.nfgg-forgot-steps {', '.nfgg-forgot-steps > span {', '.nfgg-forgot-steps > b {', '.nfgg-forgot-pending {']) {
  test(`找回密码 · ${sel.slice(0, -2)} 只在手机媒体查询里(电脑端不再吃它)`, () => {
    assert.equal(enclosingMedia(read(GLOBALS), sel), '@media (max-width: 1023.98px)', `${sel} 又回到了顶层 —— 电脑端的找回页会被手机样式带偏`);
  });
}

test('找回 / 重设:手机那一支限定 lg:hidden,电脑那一支是 480 卡 + 三段进度(两页各一条)', () => {
  for (const f of [FORGOT, RESET]) {
    const src = code(f);
    assert.match(src, /className="nfgg-forgot mx-auto w-full max-w-md px-4 py-8 lg:hidden"/, `${f}:手机那一支没限定成手机 —— 电脑端会同时出现两张卡`);
    assert.match(src, /className="hidden lg:flex pc-ac-forgot"/, `${f}:电脑那一支不见了`);
    assert.match(src, /className="pc-ac-fcard"/, `${f}:没有 480 居中卡`);
    assert.match(src, /className="pc-ac-steps"/, `${f}:没有三段进度`);
  }
});

test('找回页:三种方式在电脑端是竖排卡片,且只从同一张 TABS 表渲染', () => {
  const src = code(FORGOT);
  assert.match(src, /tabs\.map\(\(t\) => \(\s*<button key=\{t\.key\}[^>]*role="radio"/, '电脑端的方式卡片不是从 TABS 渲染的 —— 两端会列得不一样');
  assert.match(src, /className=\{`pc-ac-way\$\{tab === t\.key \? ' pc-ac-on' : ''\}`\}/, '方式卡片没按当前选中高亮');
});

test('找回页:图形验证码同一时刻只挂一张(题号在 cookie 里,后出的图覆盖先出的)', () => {
  const src = code(FORGOT);
  assert.match(src, /\{wide !== true && <img src=\{`\/api\/captcha\?ts=\$\{captchaNonce\}`\}/, '手机那张验证码图没按屏宽让位 —— 电脑端会同时请求两张');
  assert.match(src, /\{wide === true && <img src=\{`\/api\/captcha\?ts=\$\{captchaNonce\}`\}/, '电脑那张验证码图没按屏宽挂载');
});

// ── 安全中心:登录设备面板一份实现,两个消费方 ───────────────────────────────────

test('安全中心 · SessionsModal 里渲染的是 SessionsPanel(手机弹层)', () => {
  const src = code(SECURITY);
  const modal = src.slice(src.indexOf('function SessionsModal('));
  assert.ok(modal.length > 0 && src.includes('function SessionsModal('), '前置:SessionsModal 不在了');
  assert.match(modal.slice(0, 400), /<Modal[^>]*title="登录与设备"[^>]*>\s*<SessionsPanel onChanged=\{onChanged\} \/>\s*<\/Modal>/, '手机弹层里不是那份共用面板');
});

test('安全中心 · 电脑端页面上直接铺同一个 SessionsPanel(variant="pc")', () => {
  assert.match(code(SECURITY), /<SessionsPanel variant="pc" onChanged=\{load\} \/>/, '电脑端页面没有铺登录设备面板');
});

// 勘误(v2-features T04):请求随流程搬到 `lib/accountSecurityFlow.ts`,判据照旧 —— 各只有一处,组件里不许再自己发,面板只建一份取数。
test('安全中心 · 取数 / 下线只有一份(会话与登录历史的请求各只出现一次)', () => {
  const src = code(SECURITY);
  const flow = code('src/lib/accountSecurityFlow.ts');
  assert.equal((flow.match(/'login-events'/g) ?? []).length, 1, '登录历史被取了两份');
  assert.equal((flow.match(/'sessions\/revoke'/g) ?? []).length, 1, '下线接口被写了两份');
  assert.equal((src.match(/createDevicesFlow\(/g) ?? []).length, 1, '面板被复制了一遍');
  assert.doesNotMatch(src, /\bfetch\(|login-events|sessions\/revoke/, '组件里又自己发请求了');
});

test('安全中心 · 电脑端四行设置各有状态标签 + 按钮(逐行一条)', () => {
  const src = code(SECURITY);
  for (const label of ['登录密码', '支付密码', '两步验证', '邮箱']) {
    assert.match(src, new RegExp(`<div className="pc-ac-t"><b>${label}</b>|<b>${label}</b>\\s*<small>`), `电脑端少了「${label}」这一行`);
  }
  assert.equal((src.match(/className="pc-ac-si"/g) ?? []).length, 4, '电脑端设置行不是 4 行');
});

// ── 推广分销:邀请记录「层级」= 1 级,没有佣金列 ───────────────────────────────────

test('推广 · 邀请记录表头是 用户 / 层级 / 加入时间 / 累计投注,没有「佣金」列', () => {
  const src = code(REFERRAL);
  assert.match(src, /<th>用户<\/th><th>层级<\/th><th>加入时间<\/th><th className="pc-ac-num">累计投注<\/th>/, '邀请记录表头不是原型那四列');
  const table = src.slice(src.indexOf('<Card title="邀请记录"'), src.indexOf('<Card title="佣金明细"'));
  assert.ok(table.length > 100, '前置:没切到邀请记录卡');
  assert.doesNotMatch(table, /<th[^>]*>佣金<\/th>/, '邀请记录又出现了「佣金」列 —— 接口没有逐人佣金(PRD §-1 第 10 条)');
});

test('推广 · 「层级」那一格是真值「1 级」(列表只含直接下线)', () => {
  const src = code(REFERRAL);
  const row = src.slice(src.indexOf('data.referrals.map((r) => ('), src.indexOf('</tbody>', src.indexOf('data.referrals.map((r) => (')));
  assert.ok(row.length > 50, '前置:没切到邀请记录行');
  assert.match(row, /<td>1 级<\/td>/, '层级那一格不是「1 级」');
});

test('推广 · 电脑端 4 格统计 · 链接 + 二维码 · 分层比例 · 里程碑 · 明细(逐块一条)', () => {
  const src = code(REFERRAL);
  assert.match(src, /className="pc-ac-refstats"/, '没有 4 格统计');
  assert.match(src, /className="pc-ac-qr"[\s\S]{0,200}<QRCodeSVG/, '推广链接卡没有二维码');
  assert.match(src, /className="pc-ac-tiers2"/, '没有分层比例格');
  assert.match(src, /className="pc-ac-ms"/, '没有里程碑格');
  assert.match(src, /<Card title="佣金明细"/, '没有佣金明细');
});

// ── 账户总览:原型顺序 ─────────────────────────────────────────────────────

test('账户总览 · 电脑端余额卡带「锁定奖金」「可领取返水」且读 memberBadges 的真数', () => {
  const src = code(ACCOUNT);
  assert.match(src, /<small>锁定奖金（打码中）<\/small><b>\{badges \? usd\(badges\.lockedBonusCents\) : '—'\}<\/b>/, '锁定奖金没读 memberBadges');
  assert.match(src, /<small>可领取返水<\/small><b>\{badges \? usd\(badges\.rebateClaimableCents\) : '—'\}<\/b>/, '可领返水没读 memberBadges');
});

test('账户总览 · 电脑端顺序:资金保护条 → 余额卡 → 找回方式提示', () => {
  const src = code(ACCOUNT);
  // 只切这一块(到下一段手机那条 RecoveryTip 为止)—— 往后切会撞上退出行那个同样带 variant="pc" 的组件(证伪时撞到过)。
  const start = src.indexOf('className="hidden lg:block pc-ac-after-head"');
  const block = src.slice(start, src.indexOf('<RecoveryTip nudge={nudge} mailReady={mailReady} />', start));
  assert.ok(start > 0 && block.length > 100, '前置:没切到电脑端那一块');
  const hold = block.indexOf('pc-ac-hold'); const bal = block.indexOf('pc-ac-balcard'); const tip = block.indexOf('<RecoveryTip');
  assert.ok(hold > 0 && bal > hold && tip > bal, `顺序不对:hold=${hold} bal=${bal} tip=${tip}`);
});

test('账户总览 · 电脑端有退出登录行,且与手机是同一个组件', () => {
  assert.match(code(ACCOUNT), /<div className="hidden lg:block">\s*<LogoutRow variant="pc" \/>/, '电脑端没有退出登录行');
});
