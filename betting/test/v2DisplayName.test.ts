import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// X19(新玩家前端 /v2 验收后续 N1):首页用户卡与宽屏顶栏按玩家自己的写法显示名字。
//
// 本系统 `username` = 登录键(注册时转小写)、`displayName` = 玩家输入的原样写法(见 identitySpec 守卫)。
// 外壳布局 `currentMember()` 原来把 `user.username` 交给前端,注册 `RvBig…` 的玩家在 /v2 首页与顶栏
// 看到的是 `rvbig…`,而 `/v2/me` 与旧站显示原样。取法与那两处先例同一条:`user.displayName || user.username`。
//
// 测法:不另造一个纯函数(那样「函数对、布局没用它」照样绿 —— 纪律 ②⁗),而是从布局源码里
// 切出 `currentMember` 真正 return 的那个对象字面量,拿假用户**求值**,看给前端的名字是什么。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** 去注释:块注释与整行 / 行尾 `//` 注释。 */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

const LAYOUT = 'src/app/v2/layout.tsx';
const EXPECTED = 'user.displayName || user.username';

/** `currentMember` 函数体:从签名切到第一个顶格 `}`(它后面还有 `currentBrand`,不能切到默认导出)。 */
function memberBody(): string {
  return regionFrom(code(read(LAYOUT)), 'async function currentMember', '\n}', 'X19 布局取会话');
}

/** `currentMember` 最后一个 return 的对象字面量原文 —— 这就是交给外壳的那份 member。 */
function returnedLiteral(): string {
  const all = [...memberBody().matchAll(/return\s+(\{[^;]*\});/g)];
  assert.ok(all.length > 0, 'X19:currentMember 里找不到 `return { … };` —— 守卫已失去目标,不是代码没问题');
  return all[all.length - 1][1];
}

type FakeUser = { username: string; displayName: string | null };

/** 拿假用户对 return 的对象字面量求值,返回前端拿到的 username 字段。 */
function shownName(user: FakeUser): unknown {
  const lit = returnedLiteral();
  let obj: { username?: unknown };
  try {
    obj = new Function('user', 'balance', `return (${lit});`)(user, '$1.00') as { username?: unknown };
  } catch (e) {
    assert.fail(`X19:currentMember 的 return 字面量「${lit}」只该引用 user / balance,求值失败:${String(e)}`);
  }
  return obj.username;
}

test('① displayName 带大写:首页 / 顶栏拿到玩家自己的写法,不是小写登录名', () => {
  const name = shownName({ username: 'rvbig01', displayName: 'RvBig01' });
  assert.equal(name, 'RvBig01',
    `外壳拿到的名字是「${String(name)}」—— 显示成了小写登录名(user.username),玩家注册的写法 RvBig01 丢了`);
});

test('② displayName 为空(null / 空串):回落登录键,不显示一个没有名字的人', () => {
  for (const displayName of [null, '']) {
    const name = shownName({ username: 'rvbig01', displayName });
    assert.equal(name, 'rvbig01', `displayName=${JSON.stringify(displayName)} 时外壳拿到「${String(name)}」—— 没回落到登录键`);
  }
});

test('③ 接线:布局交给外壳的名字就是 displayName || username,与 /v2/me、旧站同一取法,外壳两处只拿它显示', () => {
  // 布局给外壳的 member 就是 currentMember() 的结果。
  const layout = code(read(LAYOUT));
  assert.match(layout, /const \[member, brand\] = await Promise\.all\(\[currentMember\(\), currentBrand\(\)\]\);/,
    '布局的 member 不再来自 currentMember() —— 本守卫钉的取法已不是前端拿到的那一份');
  assert.match(layout, /<V2Shell member=\{member\}/, '布局没把 member 交给外壳');

  // 取法与两处先例逐字一致(一处写了别的回落规则,就会出现同一个人两种写法)。
  const lit = returnedLiteral();
  assert.match(lit, /username:\s*user\.displayName \|\| user\.username\s*,/,
    `currentMember 给前端的名字不是「${EXPECTED}」(现在是「${lit}」)—— 首页与顶栏会显示成小写登录名`);
  assert.ok(code(read('src/app/v2/me/page.tsx')).includes(`name={${EXPECTED}}`), '先例 /v2/me 的取法变了 —— 回来核三处是否还是一条');
  assert.ok(code(read('src/app/(member)/layout.tsx')).includes(`const displayName = ${EXPECTED};`), '先例旧站会员布局的取法变了 —— 回来核三处是否还是一条');

  // 外壳里显示名字的两处都读这个字段(它们只拿来显示,不当登录键用)。
  assert.match(code(read('src/components/v2/pages/home/HomeMobile.tsx')), /<p className="f14"[^>]*>\{member\.username\}<\/p>/,
    '首页用户卡不再显示 member.username —— 本单修的那个字段没人显示了,回来核');
  assert.match(code(read('src/components/v2/shell/PcFrame.tsx')), /<span>\{member\.username\}<strong>/,
    '宽屏顶栏不再显示 member.username —— 本单修的那个字段没人显示了,回来核');
});
