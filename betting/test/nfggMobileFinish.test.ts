import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * NFGG 手机收尾批(2026-09-23,设计线交付的「01 仓库代码改动 / 04 同步清单」在 master 上的落地)。
 *
 * PO 同日定:**改,电脑端不改**。所以这里每一项都钉两个方向 —— 手机有 · 桌面没有。
 * 只钉「手机有」的话,有人把规则挪出 max-width 块照样绿,而电脑端的金额颜色就悄悄变了;
 * 只钉「桌面没有」的话,整块删掉也绿。
 */

const read = (f: string) => readFileSync(f, 'utf8');
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const CSS = stripComments(read('src/app/globals.css'));

/** 把所有 `@media (max-width: 1023.98px) { … }` 块按括号配对切出来:返回 [手机块拼起来, 去掉这些块之后的其余部分]。 */
function splitMobile(css: string): { mobile: string; rest: string } {
  const head = /@media\s*\(max-width:\s*1023\.98px\)\s*\{/g;
  let mobile = '';
  let rest = '';
  let from = 0;
  let m: RegExpExecArray | null;
  while ((m = head.exec(css))) {
    let depth = 1;
    let i = m.index + m[0].length;
    while (depth > 0 && i < css.length) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}') depth--;
      i++;
    }
    assert.ok(depth === 0, 'max-width 块括号不配对 —— 切分失效');
    rest += css.slice(from, m.index);
    mobile += css.slice(m.index + m[0].length, i - 1) + '\n';
    from = i;
    head.lastIndex = i;
  }
  rest += css.slice(from);
  return { mobile, rest };
}
const { mobile, rest: desktop } = splitMobile(CSS);

test('前置:切分真的切到了东西(否则下面的「桌面没有」恒真)', () => {
  assert.ok(mobile.length > 5000, `手机块只切出 ${mobile.length} 字符`);
  assert.ok(desktop.includes('.au-seg {'), '其余部分里找不到 .au-seg 本体 —— 切分切过头了');
});

test('F① 金色:手机是昼夜两枚固定真金 · 桌面仍是 var(--sk-c3)', () => {
  assert.match(mobile, /:root\s*\{[^}]*--au-gold:\s*#F5C451/, '手机夜间没有真金');
  assert.match(mobile, /html\[data-mode="light"\]\s*\{[^}]*--au-gold:\s*#A16207/, '手机昼间没有真金(夜那枚亮金压白卡只有 1.6:1)');
  assert.match(desktop, /--au-gold:\s*var\(--sk-c3\)/, '桌面的 --au-gold 被改了 —— PO 定电脑端不改');
  assert.doesNotMatch(desktop, /--au-gold:\s*#(F5C451|A16207)/i, '真金漏到了桌面');
});

test('F① 主金额令牌:桌面 = 原来的 --au-tag · 手机 = 真金', () => {
  assert.match(desktop, /--au-prize:\s*var\(--au-tag\)/, '桌面主金额色被改了 —— 电脑端不改');
  assert.match(mobile, /--au-prize:\s*var\(--au-gold\)/, '手机主金额没指向真金');
});
// 设计线文档 F① 点名的主金额:VIP 总奖金 · 待领奖金(奖金页锁定总额与进行中那笔)· 优惠卡大数字(活动卡「送 $X」)。逐处钉。
const PRIZE_SPOTS: [string, string, RegExp][] = [
  ['VIP 总奖金', 'src/app/globals.css', /\.nfgg-vip-tier-total b\{[^}]*color:var\(--au-prize\)/],
  ['奖金页锁定总额', 'src/components/BonusPanel.tsx', /color: 'var\(--au-prize\)' \}\}>\{data \? formatUsd\(data\.lockedDisplay\)/],
  ['奖金页进行中金额', 'src/components/BonusPanel.tsx', /color: 'var\(--au-prize\)' \}\}>\{formatUsd\(current\.amount\)\}/],
  ['奖金页「进行中」状态', 'src/components/BonusPanel.tsx', /background: 'var\(--au-prize\)'[^>]*>进行中</],
  ['活动卡「送 $X」', 'src/app/(promo)/promotions/PromotionsClient.tsx', /color: 'var\(--au-prize\)' \}\}>送 \{formatUsd\(t\.bonus\)\}/],
];
for (const [name, f, re] of PRIZE_SPOTS) {
  test(`F① 主金额读 --au-prize:${name}`, () => {
    assert.match(read(f), re, `${name} 没接 --au-prize(手机上不会是金色)`);
  });
}

test('F② 静态金额令牌:桌面 = 绿 · 手机 = 墨', () => {
  assert.match(desktop, /--au-amt:\s*var\(--au-up\)/, '桌面静态金额不再是绿 —— 电脑端被改了');
  assert.match(mobile, /--au-amt:\s*var\(--au-ink\)/, '手机静态金额没改成墨');
});

// 逐处钉(纪律 ②⁷):合成「至少有一处用了 --au-amt」的话,改回一处照样绿。
const AMT_SPOTS: [string, RegExp][] = [
  ['src/app/(promo)/vip/shared.tsx', /今日已返 <b[^>]*var\(--au-amt\)/],
  ['src/app/(promo)/rebate/RebateCenter.tsx', /label="昨日返水"[^>]*color="var\(--au-amt\)"/],
  ['src/app/(member)/referral/ReferralClient.tsx', /次日你得 <b[^>]*var\(--au-amt\)/],
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop):电脑端「累计返佣」从独立卡变成原型 4 格统计里的一格,
  // 原型那一格是正文墨色(只有「待结算」那格是金色),不再读 --au-amt;这里改钉「那一格仍走 formatUsd(t.total)」。
  // 这一项本来就只在桌面渲染(ReferralClient 的手机那一版是 ReferralMobile,下面那条仍钉着 --au-amt)。
  ['src/app/(member)/referral/ReferralClient.tsx', /<small>累计返佣<\/small>[\s\S]{0,200}\{formatUsd\(t\.total\)\}/],
  ['src/app/(member)/referral/ReferralMobile.tsx', /次日你得 <b[^>]*var\(--au-amt\)/],
];
for (const [f, re] of AMT_SPOTS) {
  test(`F② 静态金额读 --au-amt:${f} ${re.source.slice(0, 16)}`, () => {
    assert.match(read(f), re, `${f} 这一处静态金额没接 --au-amt(手机上会仍是绿)`);
  });
}
test('F② 活动页两处(进度 / 预计返现)都读 --au-amt', () => {
  const src = read('src/app/(promo)/promotions/PromotionsClient.tsx');
  assert.equal((src.match(/font-extrabold tabular-nums" style=\{\{ color: 'var\(--au-amt\)' \}\}/g) ?? []).length, 2, '活动页不是两处都读 --au-amt');
});
test('F② 首页余额卡「昨日返水」与 VIP 权益金额读 --au-amt', () => {
  assert.match(CSS, /\.nfgg-wreb\s*\{[^}]*color:\s*var\(--au-amt\)/, '首页「昨日返水」仍直读绿');
  assert.match(mobile, /\.nfgg-vip-perk>strong\{[^}]*color:var\(--au-amt\)/, 'VIP 权益清单金额没改成墨');
});
test('F② 反方向:带 + 号的增减仍是绿(不许一把 sed 全替)', () => {
  assert.match(read('src/app/(member)/referral/ReferralMobile.tsx'), /color: 'var\(--au-up\)' \}\}>\+\{formatUsd\(e\.amount\)\}/, '收益明细的 +$ 被改掉了颜色');
  // 勘误(2026-09-23,PO 定电脑端严格照原型 `.day .dh`):原来钉 `shared.tsx` 的 `RebateDayHeader`「当日 +」为绿 ——
  // 那个组件现在只喂电脑端明细页,原型写的是「当日合计 $X」(无 + 号、正文色);改为钉手机明细页自己那一行的「+」仍在。
  assert.match(read('src/app/(promo)/rebate/detail/RebateDetailFeedClient.tsx'), /<strong>\+\{formatUsdCents\(day\.totalCents\)\}<\/strong>/, '手机返水明细「当日 +」被改掉了');
});

test('F③ 厂商胶囊:手机块里有计数片与选中渐变 · 桌面没有 · 不动 .au-seg 本体', () => {
  assert.match(mobile, /\.nfgg-hall-chips \.au-seg > \.n\s*\{/, '手机没有独立计数片');
  assert.match(mobile, /\.nfgg-hall-chips \.au-seg\[data-active="true"\]\s*\{[^}]*linear-gradient\(135deg, var\(--au-acc-from\), var\(--au-acc-to\)\)/, '手机选中态没填主题渐变');
  assert.match(mobile, /\.nfgg-hall-chips \.au-seg\s*\{[^}]*height:\s*32px/, '手机胶囊不是 32px(要比 34px 的厅条低一档)');
  assert.doesNotMatch(desktop, /\.au-seg > \.n/, '计数片样式漏到了桌面 —— PO 定电脑端不改');
  assert.doesNotMatch(desktop, /\.nfgg-hall-chips \.au-seg\[data-active/, '选中渐变漏到了桌面');
  const hall = read('src/components/games/HallBrowser.tsx');
  assert.equal((hall.match(/<span className="n font-mono">/g) ?? []).length, 2, '「全部」与各厂商两处款数都要是计数片');
});

test('C 左下暗角:无运营图的砖与小砖都有,有图的砖不走它', () => {
  assert.match(CSS, /\.nfgg-cat\[data-img="false"\]::after, \.nfgg-mini::after\s*\{[^}]*linear-gradient\(to top right, rgba\(8,6,20,\.46\)/, '左下暗角没了');
  assert.doesNotMatch(CSS, /\.nfgg-cat::after\s*\{/, '暗角挂到了全部砖上 —— 有图的砖已有整幅遮罩,两层会发灰');
});

test('D 余额卡三格换设计稿线稿,不许回到 antd 的日历 / 分享 / 耳机', () => {
  const src = read('src/components/home/HomeBalanceCard.tsx');
  for (const n of ['NfggQuickCheckinOutlined', 'NfggQuickReferralOutlined', 'NfggQuickSupportOutlined']) {
    assert.match(src, new RegExp(`<${n} />`), `余额卡没有渲染 ${n}`);
  }
  assert.doesNotMatch(src, /<(CalendarOutlined|ShareIcon|CustomerServiceOutlined) \/>/, '余额卡又用回了通用字形');
});

test('手机输入框 ≥16px:iPhone(Safari / iOS Chrome)聚焦小字号输入框会整页放大', () => {
  const raw = read('src/app/globals.css');
  const i = raw.indexOf('input:not([type="checkbox"])');
  assert.ok(i >= 0, '手机输入框 16px 那条规则没了 —— iPhone 上一登录就会放大');
  const before = raw.slice(0, i);
  assert.ok(before.lastIndexOf('@media (max-width: 1023.98px) {') > before.lastIndexOf('}\n\n'), '16px 那条没锁在手机档里 —— 会改到桌面');
  assert.match(raw.slice(i, i + 300), /select,\s*textarea \{\s*font-size: 16px !important;/, '输入框 / 下拉 / 多行输入没有都 ≥16px');
  assert.doesNotMatch(read('src/app/layout.tsx'), /maximum-scale|user-scalable/, '别用禁止缩放来解决放大 —— 那会禁掉玩家双指放大看字');
});
