import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';
import { randomId } from '../src/components/ui/randomId';

// 演示环境(http,非安全来源)点「取款」整页 "Application error"(2026-09-15 PO 报)。
// 根因:`crypto.randomUUID()` 只在安全来源(https / localhost)存在,http 下是 undefined,
// `WithdrawForm` 在 `useEffect` 里裸调用它生成幂等键,一进页面就抛未捕获 TypeError ——
// 与 clipboard.ts 那条(`navigator.clipboard` 同样只在安全来源存在)是同一类问题,
// 上次(2026-09-13)只修了复制按钮,这次数同类才发现提现表单与后台两处 `opRef` 生成同样中招。
// 本机 localhost 算安全来源,开发时复现不了。
//
// 两类断言:① 行为 —— 把「有/没有 crypto.randomUUID」两种环境喂给 `randomId` 真跑
// (纪律 ②ˣ:判定口径要真跑,不 grep);② 接线 —— 全仓**客户端组件**里不许再裸调
// `crypto.randomUUID`,必须走这个统一出口(服务端 `src/lib/*` 用 Node 的 `crypto.randomUUID`
// 不受此限制,不在扫描范围内)。

test('有 crypto.randomUUID → 直接用它', () => {
  const g = globalThis as Record<string, unknown>;
  const prev = g.crypto;
  Object.defineProperty(globalThis, 'crypto', { value: { randomUUID: () => 'fixed-uuid-value' }, configurable: true, writable: true });
  try {
    assert.equal(randomId(), 'fixed-uuid-value');
  } finally {
    Object.defineProperty(globalThis, 'crypto', { value: prev, configurable: true, writable: true });
  }
});

test('没有 crypto.randomUUID(演示环境 http)→ 退回拼接的随机串,长度落在 8~100 之间(接口 zod 要求)', () => {
  const g = globalThis as Record<string, unknown>;
  const prev = g.crypto;
  Object.defineProperty(globalThis, 'crypto', { value: {}, configurable: true, writable: true });
  try {
    const id = randomId();
    assert.ok(id.length >= 8 && id.length <= 100, `长度 ${id.length} 落在接口 zod 校验区间外`);
    assert.notEqual(randomId(), id, '两次调用生成了相同的值 —— 幂等键会撞');
  } finally {
    Object.defineProperty(globalThis, 'crypto', { value: prev, configurable: true, writable: true });
  }
});

test('crypto 整体不存在(更旧的非安全来源形态)→ 同样退回拼接串,不抛错', () => {
  const g = globalThis as Record<string, unknown>;
  const prev = g.crypto;
  Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
  try {
    assert.doesNotThrow(() => randomId());
  } finally {
    Object.defineProperty(globalThis, 'crypto', { value: prev, configurable: true, writable: true });
  }
});

// 剥注释再扫(纪律 ②ʸ 同款坑):本文件与 randomId.ts 自己的说明文字里就写着 `crypto.randomUUID`。
function code(file: string): string {
  return readFileSync(file, 'utf8').split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
}

test('全仓客户端组件里不许裸调 crypto.randomUUID,必须走 randomId()', () => {
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/);
  assert.ok(files.length > 300, `只扫到 ${files.length} 个文件 —— 扫描面塌了`);
  assert.ok(files.includes('src/components/ui/randomId.ts'), '扫描面里没有 randomId.ts 本身');
  // 只判**客户端组件**(文件里出现 `'use client'` 指令)—— 服务端 lib 文件用 Node 的
  // crypto.randomUUID 不受浏览器安全上下文限制,合法,不在此列。
  const offenders = files
    .filter((f) => f !== 'src/components/ui/randomId.ts')
    .filter((f) => /^['"]use client['"];?/m.test(readFileSync(f, 'utf8')) || f === 'src/components/wallet/withdrawFlow.ts') // 流程没有这句指令,但只在浏览器里跑
    .filter((f) => /crypto\.randomUUID\(/.test(code(f)));
  assert.deepEqual(offenders, [],
    `这些客户端组件绕过 randomId() 直接调 crypto.randomUUID,在 http 环境会整页崩:${offenders.join(' · ')}`);
});

// 三个已知落点逐个钉(纪律 ②⁷:合成一条「至少有一处」的话删掉其中一处照样绿)
for (const [file, why] of [
  // 2026-12-24(T08)从 `WithdrawForm.tsx` 搬进新旧两页共用的流程
  ['src/components/wallet/withdrawFlow.ts', '提现表单的幂等键(演示环境实撞的那一处)'],
  ['src/app/admin/users/UsersManager.tsx', '后台「调整用户余额」弹窗的提交幂等锚'],
  ['src/app/admin/notifications/AdminNotificationsClient.tsx', '后台按维度圈人发通知的提交幂等锚'],
] as const) {
  test(`已知落点走 randomId():${why}`, () => {
    const c = readFileSync(file, 'utf8');
    assert.match(c, /import \{ randomId \} from '@\/components\/ui\/randomId'/, `${file} 没有引入 randomId`);
    assert.match(code(file), /randomId\(\)/, `${file} 没有调用 randomId()`);
  });
}
