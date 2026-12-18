import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';
import { copyText } from '../src/components/ui/clipboard';

// 复制按钮在演示环境(http)上「点了没反应」(2026-09-13 PO 报)。
// 根因:`navigator.clipboard` 只在安全来源(https / localhost)存在,http 下是 undefined,
// 调用抛 TypeError,原来的 `CopyButton` catch 掉什么都不说。本机 localhost 算安全来源,开发时永远复现不了。
//
// 两类断言:① 行为 —— 把浏览器的三种形态喂给 `copyText` 真跑(纪律 ②ˣ:判定口径要真跑,不 grep);
// ② 接线 —— 全仓只有 `clipboard.ts` 一处碰 `navigator.clipboard`,别处再直接调就是又写了一份会在 http 上失效的复制。

class FakeElement {
  closest() { return null; }
}
class FakeTextarea extends FakeElement {
  value = '';
  style: Record<string, string> = {};
  setAttribute() {}
  focus() {}
  select() {}
  setSelectionRange() {}
}

function stubBrowser(opts: { secure: boolean; clipboard?: { writeText: (t: string) => Promise<void> }; execResult: boolean }) {
  const log = { exec: 0, appended: [] as string[], removed: 0 };
  const body = {
    appendChild: (el: FakeTextarea) => { log.appended.push(el.value); },
    removeChild: () => { log.removed += 1; },
  };
  const g = globalThis as Record<string, unknown>;
  const define = (k: string, v: unknown) => Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  define('window', { isSecureContext: opts.secure });
  define('navigator', { clipboard: opts.clipboard });
  define('Element', FakeElement);
  define('HTMLElement', FakeElement);
  define('document', {
    body,
    activeElement: null,
    createElement: () => new FakeTextarea(),
    execCommand: (cmd: string) => { assert.equal(cmd, 'copy'); log.exec += 1; return opts.execResult; },
  });
  void g;
  return log;
}

test('http(非安全来源、没有 navigator.clipboard)→ 走旧路径并真的复制成功', async () => {
  const log = stubBrowser({ secure: false, clipboard: undefined, execResult: true });
  assert.equal(await copyText('TXaddr123'), true);
  assert.equal(log.exec, 1, '没有调 execCommand(\'copy\') —— 演示环境上又会点了没反应');
  assert.deepEqual(log.appended, ['TXaddr123']);
  assert.equal(log.removed, 1, '临时输入框没有移除');
});

test('https 且异步接口可用 → 直接用它,不碰旧路径', async () => {
  let written = '';
  const log = stubBrowser({ secure: true, clipboard: { writeText: async (t) => { written = t; } }, execResult: true });
  assert.equal(await copyText('0xabc'), true);
  assert.equal(written, '0xabc');
  assert.equal(log.exec, 0);
});

test('https 但异步接口被拒(权限 / 非用户手势)→ 退回旧路径', async () => {
  const log = stubBrowser({ secure: true, clipboard: { writeText: async () => { throw new Error('NotAllowedError'); } }, execResult: true });
  assert.equal(await copyText('x'), true);
  assert.equal(log.exec, 1);
});

test('两条路都失败 → 返回 false(调用方据此提示「请手动复制」,不许静默)', async () => {
  stubBrowser({ secure: false, clipboard: undefined, execResult: false });
  assert.equal(await copyText('x'), false);
});

test('全仓只有 clipboard.ts 一处直接碰 navigator.clipboard', () => {
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/);
  assert.ok(files.length > 300, `只扫到 ${files.length} 个文件 —— 扫描面塌了`);
  assert.ok(files.includes('src/components/ui/clipboard.ts'), '扫描面里没有 clipboard.ts 本身');
  const offenders = files.filter((f) => f !== 'src/components/ui/clipboard.ts').filter((f) =>
    readFileSync(f, 'utf8').split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .some((l) => /navigator\.clipboard\b/.test(l)));
  assert.deepEqual(offenders, [], `这些文件绕过 copyText 直接写剪贴板,在 http 环境会失效:${offenders.join(' · ')}`);
});

// 三个已知落点逐个钉(纪律 ②⁷:合成一条「至少有一处」的话删掉其中一处照样绿)
for (const [file, why] of [
  ['src/components/ui/CopyButton.tsx', '玩家端所有复制按钮(充值地址 / 单号 / 推广链接…)'],
  ['src/app/(member)/account/security/SecurityClient.tsx', '安全中心复制恢复码'],
  ['src/app/admin/config/CustodyForm.tsx', '后台复制出款密钥那一行'],
] as const) {
  test(`复制落点走 copyText 并按结果给信号:${why}`, () => {
    const code = readFileSync(file, 'utf8');
    assert.match(code, /import \{ copyText \} from '(@\/components\/ui|\.)\/clipboard'/, `${file} 没有引入 copyText`);
    assert.match(code, /await copyText\(/, `${file} 没有按 copyText 的返回值走分支`);
  });
}
