import assert from 'node:assert/strict';

// 源码守卫「找出一个脚本里每一处同步子进程调用」的解析,只有这一份。
//
// 两道守卫共用:`test/deploySpawnBuffer.test.ts`(部署脚本)与 `test/e2eAggregatorSpawn.test.ts`
//(E2E 回归聚合器)。各抄一份的话,将来修了其中一份的解析(比如学会跳过模板字符串里的 `${…}`),
// 另一份不会跟着改 —— 两道守卫对同一种写法给出不同结论,而两边单看都是绿的。

export interface SyncCall { fn: string; line: number; text: string }

/**
 * 每一处同步子进程调用:函数名 · 行号 · 整段调用文本(到配对的右括号为止,跳过字符串里的括号)。
 * `file` 只用于出错提示。
 */
export function syncCalls(src: string, file: string): SyncCall[] {
  // 只滤整行注释:文件头与注释里会写到这些函数名,算进来就会逼人给一句注释加 maxBuffer
  const code = src.split('\n').map((l) => (/^\s*(\/\/|\*|\/\*)/.test(l) ? '' : l)).join('\n');
  const out: SyncCall[] = [];
  for (const m of code.matchAll(/\b(spawnSync|execSync|execFileSync)\(/g)) {
    const open = m.index! + m[0].length - 1;
    let depth = 0;
    let i = open;
    for (; i < code.length; i++) {
      const ch = code[i];
      if (ch === "'" || ch === '"' || ch === '`') {
        const q = ch;
        for (i++; i < code.length && code[i] !== q; i++) if (code[i] === '\\') i++;
        continue;
      }
      if (ch === '(') depth++;
      else if (ch === ')' && --depth === 0) break;
    }
    assert.ok(depth === 0, `${file} 第 ${code.slice(0, m.index).split('\n').length} 行的 ${m[1]}( 找不到配对的右括号 —— 守卫解析失败,不是代码没问题`);
    out.push({ fn: m[1], line: code.slice(0, m.index).split('\n').length, text: code.slice(m.index, i + 1) });
  }
  return out;
}
