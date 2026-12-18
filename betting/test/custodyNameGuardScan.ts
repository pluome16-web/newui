// T31「加密托管」旧名守卫的**扫描器**(无 IO,纯字符串扫描)。
// `test/custodyNameGuard.test.ts` 用它回答「这段源码里有没有旧名」。
//
// 菜单与页面标题 2026-07-31 起已经叫「资金托管」,这里只是把散落在文案 / 注释里的
// 9 处旧字面量清干净,并让它不许再回来 —— 判据比 `retiredMechanisms.ts` 窄得多
// (那张表管的是「已决定不做的机制」,这里管的是一次纯改名),所以单独写一份。

export interface OldCustodyNameHit { line: number; text: string }

const OLD_NAME = '加密托管';

export function findOldCustodyName(src: string): OldCustodyNameHit[] {
  const out: OldCustodyNameHit[] = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(OLD_NAME)) out.push({ line: i + 1, text: lines[i].trim() });
  }
  return out;
}
