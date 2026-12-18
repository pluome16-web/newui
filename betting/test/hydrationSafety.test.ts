import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

// 玩家端的**水合安全**守卫(2026-08-16)。
//
// ── 它守的是什么 ──────────────────────────────────────────────────────────
// 玩家端每一页都是服务端直出 + 浏览器水合。凡是**首渲染就取一个两边必然不同的值**
// 的写法(`Date.now()` / `Math.random()` / `new Date()`),服务端算一次、浏览器算一次,
// 两个结果对不上 —— React 判定水合失败,**丢弃服务端 HTML、整棵在客户端重渲染**。
//
// 为什么必须用守卫钉住,而不是靠"写的时候注意":
// 它**几乎不可见**。生产构建只在控制台留一个 minified 错误码(#418/#425),
// 页面看起来完全正常;typecheck 不看运行时取值、单测不渲染组件、E2E 断的是发没发钱。
// 2026-08-16 实撞的那处(`forgot-password` 的验证码图 `?ts=${Date.now()}`)就是这样:
// 从功能上一直"能用",而每个进这一页的玩家都在触发一次整页重渲染。
//
// ── 判定口径 ────────────────────────────────────────────────────────────
// 扫**玩家端**(排除 `admin` / `platform` 两侧后台 —— 后台不做 SSR 水合优化,
// 且几乎整片是 antd 客户端渲染)的 `.tsx`,断言**没有任何 `useState(...)` 的初值**
// 里出现这三个取值。
//
// 已知边界(明写,别当成它扫得比实际宽):**只判同一行**。两种真实写法
// (`useState(Date.now())` 与 `useState(() => Date.now())`)都是单行,
// 跨行的初值本守卫看不见。要扩就得上 AST —— 现在不值这个复杂度,但别以为它全覆盖了。
//
// ⚠️ 别把命中项改成"加一条豁免"。这三个取值在首渲染里**没有正确用法**:
// 需要真实时刻/随机数的,一律初值给一个确定值 + 在 `useEffect` 里补真值
// (`LotteryPlay` 的倒计时、`useDayNight` 的昼夜模式都是这个形状)。

const ROOT = join(__dirname, '..');

/** 两边必然不同的取值。命中即水合不一致。 */
const NONDETERMINISTIC = /Date\.now\(\)|Math\.random\(\)|new Date\(\s*\)/;

function playerTsx(): string[] {
  return repoFiles(/^src\/(app|components)\/.*\.tsx$/)
    .filter((f) => !f.includes('/admin/') && !f.includes('/platform/'));
}

test('玩家端:没有任何 useState 的初值取「服务端与浏览器必然不同」的值', () => {
  const files = playerTsx();

  // 前置断言:扫描面塌了(改了目录结构 / repoFiles 取不到)要红在这里,
  // 而不是"零命中所以全绿"—— 后者与"真的没问题"在输出里长得一模一样。
  assert.ok(files.length >= 40, `扫描面塌了:只找到 ${files.length} 个玩家端 tsx`);
  // 并且要断言**承重文件真的在集合里**。只数数量的话,存量文件会把"某一批新代码
  // 根本没被扫到"完全掩盖住(纪律 ②ᶻ″)。
  for (const must of [
    'src/app/forgot-password/ForgotClient.tsx',
    'src/components/AuthForm.tsx',
    'src/app/lottery/[code]/LotteryPlay.tsx',
  ]) {
    assert.ok(files.includes(must), `扫描面里少了 ${must}`);
  }

  const hits: string[] = [];
  for (const f of files) {
    const lines = readFileSync(join(ROOT, f), 'utf8').split('\n');
    lines.forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, ''); // 注释里解释"为什么不能用 Date.now()"不算命中
      if (code.includes('useState(') && NONDETERMINISTIC.test(code)) {
        hits.push(`${f}:${i + 1}  ${line.trim()}`);
      }
    });
  }

  assert.deepEqual(
    hits,
    [],
    `这些 useState 初值在服务端与浏览器会算出不同的值 → 水合失败、整页在客户端重渲染。\n`
      + `改法:初值给一个确定值,真实值在 useEffect 里补。\n${hits.join('\n')}`,
  );
});

test('玩家端:验证码图的 URL 后缀是计数器,不是时间戳', () => {
  // 上面那条是"类"的守卫;这条钉**具体落点**。两条都要有:
  // 类守卫按行匹配,把 `?ts=${Date.now()}` 直接写进 JSX(不经 useState)照样漏过去。
  // 两个入口**各钉一条**,不合并成 `some` —— 合并之后删掉其中一处照样绿
  // (纪律 ②⁷:「至少有一处」不等于「每一处」)。
  for (const f of ['src/app/forgot-password/ForgotClient.tsx', 'src/components/AuthForm.tsx']) {
    const src = readFileSync(join(ROOT, f), 'utf8');
    assert.match(src, /\/api\/captcha\?ts=\$\{captchaNonce\}/, `${f}:验证码图的后缀不是 captchaNonce`);
    assert.doesNotMatch(src, /captcha\?ts=\$\{[^}]*Date\.now/, `${f}:验证码图的后缀又变回了时间戳`);
  }
});
