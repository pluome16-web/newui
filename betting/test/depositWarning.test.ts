import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CryptoAddr } from '../src/components/wallet/depositFlow';
import { wrongTransferText } from '../src/components/wallet/depositView';

// 充值页「转错币种 / 转错网络」警示的守卫(2026-09-01 资金板块盘点 F1)。
//
// **这是唯一的防线**:用户拍板不做链上检测(F1),所以转错之后系统不会发现、
// 库里不会有记录、客服也查不到 —— 玩家和运营都以为「没转过来」。
// 唯一能做的就是让这句话真的被看见。

// 先去注释:这一段的注释里正在解释这些文案为什么这么写,不去就会自己给自己背书
// (纪律 ②ʸ:扫描器分不出「渲染出去的文字」和「对它的说明」)。
const rendered = (p: string) => readFileSync(p, 'utf8')
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\/\/[^\n]*/g, '');

// 【锚点更新 v2-features T07】这段话抽成了 `depositView.tsx` 的 `wrongTransferText`,旧站与 /v2 同一份 —— 话直接渲染出来验,位置仍看两套外观的源码。
const addr = (creditedTokens: string[], tokens: string[] = []): CryptoAddr => ({
  address: 'A', network: 'N', label: '某条链', token: 'TT', tokens: tokens.map((symbol) => ({ symbol, contract: 'c' })), creditedTokens, confirmations: 1, minUsd: 1,
});
(globalThis as { React?: typeof React }).React = React; // 源码里的 JSX 在单测里按经典写法编译
const text = (node: React.ReactNode) => renderToStaticMarkup(createElement(Fragment, null, node)).replace(/<[^>]+>/g, '');
const said = (a: CryptoAddr) => { const w = wrongTransferText(a); return text(w.title) + text(w.body); };

test('警示必须在地址和复制按钮**之前**', () => {
  // 排在动作之后的警告等于没写 —— 玩家复制完地址就走了。上一版就排在后面。
  //
  // ⚠️ 锚要用 `QRCodeSVG value=`(**使用点**),不是 `QRCodeSVG` —— 后者的第一次出现
  // 是文件第 3 行的 import,于是这条断言会说「警示排在二维码之后」而其实顺序是对的。
  // 今天第二次栽在「锚不唯一」上,判据同上一次:**锚要选那句只可能出现一次的**。
  for (const [page, title, body, qrAt] of [
    ['src/components/wallet/DepositForm.tsx', '{wrongTransferText(cryptoAddr).title}', '{wrongTransferText(cryptoAddr).body}', '<QRCodeSVG value={cryptoAddr.address}'],
    ['src/components/v2/pages/deposit/DepositPage.tsx', '{warn.title}', '{warn.body}', '<QRCodeSVG value={a.address}'],
  ] as const) {
    const RENDERED = rendered(page);
    const warn = RENDERED.indexOf(title);
    const qr = RENDERED.indexOf(qrAt);
    const copy = RENDERED.indexOf('复制地址');
    assert.ok(warn > 0 && RENDERED.indexOf(body) > warn, `${page} 找不到警示 —— F1 唯一的防线没了`);
    assert.ok(qr > 0 && warn < qr, `${page} 警示排在二维码之后了`);
    assert.ok(copy > 0 && warn < copy, `${page} 警示排在复制按钮之后了 —— 玩家复制完就走,等于没写`);
  }
});

test('警示要说清两件事:转什么币、走什么网络', () => {
  // 2026-09-01 一链多币:币种从一个词变成一句话(`USDT、USDC 或 DAI`)—— 判据没变:**必须来自接口给的这条链的实际币种**。
  // 2026-09-02 #3:那份清单从「推荐」(`tokens`)换成「入账实际认的」(`creditedTokens`),
  // 因为这句话说的是"转别的会怎样",而边界由入账那一侧定,不由推荐那一侧定。
  assert.match(said(addr(['XX', 'YY'], ['ZZ'])), /只认 XX 或 YY,只能走 某条链/, '没有把入账认的币种 / 网络写出来');
  assert.doesNotMatch(said(addr(['XX', 'YY'], ['ZZ'])), /ZZ|USDT|USDC/, '混进了推荐清单,或把币种写死了');
});

test('后果必须写「查不到」,不能只写「无法到账」', () => {
  // 上一版是「无法到账且无法找回」—— 太笼统,读起来像样板。真正要让玩家怕的是
  // **整件事在系统里不存在**:不是少了一笔能对账,是根本没有这笔。
  const warn = said(addr(['XX', 'YY']));
  assert.match(warn, /不会到账/, '没说不会到账');
  assert.match(warn, /不会留下任何记录/, '没说「系统里不会留下记录」—— 那才是这个缺陷的真实形态');
  assert.match(warn, /客服也查不到/, '没说客服也查不到 —— 玩家会以为找客服能解决');
});

test('不许承诺「联系客服可以找回」', () => {
  // 那笔钱确实落在本租户 xpub 派生的地址上、私钥在租户手里,但我方**没有任何
  // 自动路径**能把它捞回来。写「能找回」会让玩家以为有兜底,而实际取不取得回
  // 全看运营愿不愿意手工处理 —— 承诺一个我们兑现不了的东西比不承诺更糟。
  const warn = said(addr(['XX', 'YY']));
  assert.doesNotMatch(warn, /可以找回|能找回|联系客服找回|帮你取回/, '承诺了我方兑现不了的找回');
});

/**
 * **只收一个币时不许说「这几种」**(2026-09-01 批 D 实机看出来的)。
 *
 * 多代币改造把「只能转 USDT」改成了「只能转 USDT、USDC 或 DAI」,顺手把下一句写成
 * 「转成**这几种以外**的币」—— 而 test1 那条链只配了一个 USDC,页面上就成了
 * 「只能转 USDC …… 转成这几种以外的币」。这句是 F1(转错币静默消失)唯一的防线,
 * 用户拍板不做转错币检测,**它读不顺就等于少一层保护**。
 *
 * 守卫钉的是「这句话随币种个数变」这件事,不钉具体措辞。
 */
test('警告语随币种个数变:只有一个币时不出现「这几种」', () => {
  // 个数按**入账实际认的**那份数(2026-09-02 #3):按推荐清单数的话,
  // 一条「认 3 个币、只推荐 1 个」的链会说成「转成别的币」,而其实还有两个也会到账。
  assert.match(said(addr(['XX', 'YY', 'ZZ'], ['XX'])), /转成这几种以外的币/, '认好几个币时没说「这几种以外」(或数错了清单)');
  const one = said(addr(['XX'], ['XX', 'YY']));
  assert.match(one, /转成别的币/, '只认一个币时那一半没写(或数错了清单)');
  assert.doesNotMatch(one, /这几种/, '只收一个币的链上还在说「这几种」');
});
