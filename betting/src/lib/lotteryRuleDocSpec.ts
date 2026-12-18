// 六合彩 · 玩法规则的**口径**(纯模块,无 IO;后台编辑器、后台接口、服务层共用)。
// 2026-09-13 战役「六合彩修复」T16,PRD 2026-09-11-lottery-history-and-rules §3.2。
//
// 三件事只在这里算一次:
//  ① 「字数」怎么数 —— 按**字符**(Unicode 码点)数,不按 UTF-16 长度:一个 emoji 在 `.length` 里是 2,
//     运营看到的是 1 个字。后台右上角的计数与保存时的拒绝用同一个函数,否则会出现「显示 20,000 字、保存说超了」;
//  ② 上限 20,000 字,超了拒绝并说清「现在多少、要删多少」;
//  ③ **只有空白 = 清空** —— 清空保存删掉那一行,玩家端入口随之消失(D-163)。

/** 规则原文最多多少字(PRD §3.2.1)。 */
export const RULE_DOC_MAX_CHARS = 20_000;

/** 字数:按 Unicode 码点。 */
export function countRuleChars(text: string): number {
  let n = 0;
  for (const _ of text) n++;
  return n;
}

/** 千分位(不走 `toLocaleString`:服务端与浏览器的区域设置可能不同,同一句拒绝话术会长得不一样)。 */
export function groupThousands(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export type RuleDocIntent =
  | { kind: 'clear' }
  | { kind: 'save'; chars: number }
  | { kind: 'tooLong'; chars: number; message: string };

/** 这次保存要做什么。 */
export function ruleDocIntent(text: string): RuleDocIntent {
  if (text.trim() === '') return { kind: 'clear' };
  const chars = countRuleChars(text);
  if (chars > RULE_DOC_MAX_CHARS) {
    return {
      kind: 'tooLong', chars,
      message: `玩法规则最多 ${groupThousands(RULE_DOC_MAX_CHARS)} 字,现在是 ${groupThousands(chars)} 字 —— 删掉 ${groupThousands(chars - RULE_DOC_MAX_CHARS)} 字后再保存`,
    };
  }
  return { kind: 'save', chars };
}

/** 读写权限:都跟六合彩配置页走(`lottery.manage`),不新增权限键(PRD §5)。 */
export function ruleDocAccess(has: (perm: string) => boolean): { canRead: boolean; canWrite: boolean } {
  const canManage = has('lottery.manage');
  return { canRead: canManage, canWrite: canManage };
}
