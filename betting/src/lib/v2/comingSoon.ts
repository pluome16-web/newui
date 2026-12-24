// /v2「暂未开放」的**唯一映射表**(PRD `2026-12-19-new-ui-v2-integration` §3.2 · §11 A)。纯函数、无 IO。
//
// 设计稿里 `data-action="info/<名称>"` 的入口首批一律弹同一句「暂未开放」,不跳旧页。
// 名称表 = `docs/campaigns/2026-12-19-new-ui-v2/design-diff.md` §4.1 的 18 种(模板里共 27 处;
// 宽屏侧栏 / 顶栏由演示脚本另外渲染的 `info/*` 名称都在这 18 种里,见同文 §4.2)。
// 勘误(2026-12-24,战役 v2-features T01):首批 18 种都在这张表里;第二批起逐个接真页面,接一个就**从这里删掉那个名称、
// 在 `./entries.ts` 加一行**。对账改成「18 种 = 这张表 + 已接入的」,同名同时在两张表里会红(`test/v2Engine.test.ts` · `test/v2Entries.test.ts`)。
//
// 「收回额度」(`data-action="recover"`,不走 `info/` 前缀)PO 2026-12-19 定首批也弹「暂未开放」(D-673 ③,
// 破例由 P4 加在这里):登记在下面的 `COMING_SOON_ACTIONS`,不进 18 种名称表(那张表与 design-diff §4.1 对账)。

/** 唯一一句提示文案。 */
export const COMING_SOON_TEXT = '暂未开放';

/** 仍弹「暂未开放」的入口名称(`info/` 之后那一段),顺序同 design-diff §4.1。 */
export const COMING_SOON_NAMES: readonly string[] = [
  '联系客服',
  '忘记密码',
  'APP下载',
  '公告',
  '提款',
  '代理',
  '消息',
  'VIP特权',
  '转账',
  '投注记录',
  '钱包管理',
  'TG小程序',
  '安全中心',
  '新手教程',
  '相关条款',
  '隐私政策',
];

const NAMES = new Set(COMING_SOON_NAMES);

/** 不带 `info/` 前缀、首批同样弹「暂未开放」的整串动作 → 弹层标题。只有「收回额度」一项(D-673 ③)。 */
export const COMING_SOON_ACTIONS: ReadonlyMap<string, string> = new Map([['recover', '收回额度']]);

/**
 * 这个 `data-action` 是不是首批「暂未开放」的入口?是 → 返回 `{ title, text }`(标题用入口名称,
 * 正文是统一文案);不是 → `null`,由调用方按别的动作处理。只认 `info/<表里的名称>` 或
 * `COMING_SOON_ACTIONS` 里的动作,都是整串相等。
 */
export function comingSoonFor(action: string): { title: string; text: string } | null {
  const own = COMING_SOON_ACTIONS.get(action);
  if (own) return { title: own, text: COMING_SOON_TEXT };
  if (!action.startsWith('info/')) return null;
  const name = action.slice('info/'.length);
  return NAMES.has(name) ? { title: name, text: COMING_SOON_TEXT } : null;
}
