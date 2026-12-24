import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createDepositFlow, type CryptoAddr, type DepositSend } from '../src/components/wallet/depositFlow';
import { contractNote, tokenNote, wrongTransferText } from '../src/components/wallet/depositView';

// 充值页「先选链、再选币、核对合约地址」(2026-09-02 用户要求)。
//
// 为什么要多这一步:**币种名在各交易所并不统一**,而合约地址是唯一标识。
// 玩家转了一个"同名但不是登记那个"的代币,钱落在我方地址上,扫链连日志都不会去拉
// —— F1 那个静默形态。给出合约地址,他才有得核。

const FORM = readFileSync('src/components/wallet/DepositForm.tsx', 'utf8');
const API = readFileSync('src/app/api/wallet/deposit/route.ts', 'utf8');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\/[^\n]*/g, '');
const FORM_CODE = strip(FORM);
const V2_CODE = strip(readFileSync('src/components/v2/pages/deposit/DepositPage.tsx', 'utf8'));

// 【锚点更新 v2-features T07】流程与话抽成了共用件(旧站与 /v2 同一份)。能跑的就跑,不再对着源码找字样。
(globalThis as { React?: typeof React }).React = React; // 源码里的 JSX 在单测里按经典写法编译
const text = (node: React.ReactNode) => renderToStaticMarkup(createElement(Fragment, null, node)).replace(/<[^>]+>/g, '');
const addr = (over: Partial<CryptoAddr> = {}): CryptoAddr => ({
  address: 'A', network: 'ETHEREUM', label: 'Ethereum (ERC20)', token: 'USDC', tokens: [{ symbol: 'USDC', contract: '0x1' }, { symbol: 'AAA', contract: '0x2' }],
  creditedTokens: ['USDC', 'AAA', 'DAI'], confirmations: 12, minUsd: 5, ...over,
});
const never = new Promise<never>(() => {});

test('接口把合约地址一起给出来,否则「核对」只能靠名字', () => {
  // 钉的是**性质**不是那一行的写法:合约地址进了取地址那次的返回值。
  //(第一版钉了完整表达式,加租户勾选过滤时就误红了 —— 守卫该钉不变的东西。)
  const seg = strip(API).slice(strip(API).indexOf("method: 'CRYPTO', network"), strip(API).indexOf('confirmations: c.confirmations, minUsd'));
  assert.ok(seg.length > 40, '前置断言:没截到取地址那段返回值');
  assert.match(seg, /contract: t\.contract/, '取地址接口没带合约地址');
  assert.match(seg, /symbol: t\.symbol/, '取地址接口没带币种名');
});

test('接口不给 decimals —— 给了会诱导有人在前端算钱', () => {
  const seg = strip(API).slice(strip(API).indexOf("method: 'CRYPTO', network"), strip(API).indexOf('confirmations: c.confirmations, minUsd'));
  assert.ok(seg.length > 40, '前置断言:没截到取地址那段返回值');
  assert.ok(!/decimals/.test(seg), '把 decimals 发到前端了 —— 金额换算只许在服务端做');
});

test('默认选中第一个币,且顺序由后端决定', async () => {
  // 第一个 = 这条链的出款代币,也是最常用的那个。前端不许自己再排一次序:
  // 两处排序迟早不一致,而"默认选中哪个"会因此在两处给出不同答案。
  const send = (async () => ({ ok: true, data: addr() })) as unknown as DepositSend;
  const flow = createDepositFlow(send, () => {}, () => {});
  await flow.selectNetwork('ETHEREUM');
  assert.equal(flow.get().selToken, 'USDC', '没有默认选中接口给的第一个币(或前端又自己排了一次序)');
});

test('界面必须说清「选币不换地址」', () => {
  // 同一条链上所有币共用同一个充值地址。不说的话玩家会以为"选错币就转错地址",
  // 凭空多一个不存在的恐慌,而真正该怕的那件事反而被稀释。
  assert.match(text(tokenNote(addr(), '上面')), /共用上面同一个地址 —— 选币不会换地址/, '没告诉玩家选币不换地址');
  assert.match(FORM_CODE, /tokenNote\(cryptoAddr, '上面'\)/);
  assert.match(FORM_CODE, /tokenNote\(addr, '下面'\)/);
  assert.match(V2_CODE, /tokenNote\(a, '上面'\)/);
});

test('合约地址默认折叠', () => {
  assert.match(FORM_CODE, /useState\(false\)/, '前置断言:没有 false 初值的 useState,匹配方式失效了');
  assert.match(FORM_CODE, /const \[showContract, setShowContract\] = useState\(false\)/,
    '合约地址不是默认折叠 —— 它会和收款地址抢注意力,而这两个地址弄混是永久丢钱');
});

test('展开后必须写明「这不是收款地址」', () => {
  assert.match(text(contractNote()), /代币的合约地址.*不是收款地址,别往这里转账/, '合约地址旁边那句话不对 —— 转到合约地址上的钱永久丢失');
  assert.match(FORM_CODE, /selectedToken\.contract\}[\s\S]{0,200}\{contractNote\(\)\}/, '旧站手机:合约地址旁边没有那句话');
  assert.match(FORM_CODE, /\{token\.contract\}<\/code> —— <b>不是收款地址,别往这里转账/, '旧站电脑:合约地址旁边没有那句话');
  assert.match(V2_CODE, /\{token\.contract\}<\/code>\s*<p>\{contractNote\(\)\}/, '新版:合约地址旁边没有那句话');
});

test('合约地址不给复制按钮', () => {
  // 这一栏唯一的用途是"拿眼睛核对"。给复制按钮就多一个"复制错了往这里转账"的口子,
  // 而这一整块的目的正是防弄错。
  const i = FORM_CODE.indexOf('selectedToken.contract');
  assert.ok(i > 0, '前置断言:没找到合约地址那一行');
  const seg = FORM_CODE.slice(i - 400, i + 600);
  assert.ok(!/CopyButton/.test(seg), '合约地址旁边出现了复制按钮');
  // 收款地址那个复制按钮必须还在(别把两件事一起删了)
  assert.match(FORM_CODE, /<CopyButton value=\{cryptoAddr\.address\} label="复制地址"/,
    '收款地址的复制按钮没了');
  const v2 = V2_CODE.slice(V2_CODE.indexOf('<details'), V2_CODE.indexOf('</details>'));
  assert.ok(v2.includes('token.contract'), '前置断言:没找到新版的合约地址');
  assert.doesNotMatch(v2, /CopyBar|copyText/, '新版合约地址旁边出现了复制按钮');
});

test('切链时重置选中币与折叠 —— 否则会显示上一条链的币', async () => {
  let n = 0;
  const send = (() => (n++ === 0 ? Promise.resolve({ ok: true, data: addr() }) : never)) as unknown as DepositSend;
  const flow = createDepositFlow(send, () => {}, () => {});
  await flow.selectNetwork('ETHEREUM');
  void flow.selectNetwork('TRON');
  assert.equal(flow.get().selToken, null, '切链没有重置币种选择:上一条链的币会留在界面上,而它在新链上可能根本不存在');
  assert.match(FORM_CODE, /function selectNetwork\(network: string\) \{ setShowContract\(false\);/, '切链没有收起合约地址');
});

test('地址那行跟着选中的币走,且有兜底', () => {
  assert.match(FORM_CODE, /向以下地址转入 \{selectedToken\?\.symbol \?\? tokenPhrase\(/,
    '地址那行没跟着选中的币,或没有兜底(切链那一帧 selectedToken 是 null)');
});

test('「这几种都收」那句警示没有被选币这一步顶掉', () => {
  // 选了 USDC 也照样收 USDT/DAI —— 警示列的是**全部可收**,不是选中的那个。
  // 把它改成只报选中的币,等于告诉玩家"转别的会丢",而那是假的。
  //
  // 2026-09-02 第二轮 #3:「全部可收」这份清单从 `tokens`(**推荐**清单)换成了
  // `creditedTokens`(**入账实际认的**)—— 前者是租户勾的 ∩ 平台开着的,比后者短,
  // 于是这句话在"转了一个没勾但会入账的币"这个方向上一直是假的。
  // 判据一个字没变(**列全部可收的**),只是那份清单以前取错了。
  assert.equal(text(wrongTransferText(addr()).title), '⚠️ 这个地址只认 USDC、AAA 或 DAI,只能走 Ethereum (ERC20)',
    '警示语被改成只报选中的币、或退回推荐清单了 —— 那句话会变成假的');
});
