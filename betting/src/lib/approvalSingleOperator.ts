import { APPROVAL_ACTIONS, isAlwaysOnAction, requiredFor, type ApprovalConfig } from './approvalSpec';

// 审批页「当前单人操作」条的**判定口径**。纯函数、无 IO —— 要能喂真实配置形状跑一遍
// (change-discipline ②ˣ),页面与接口都不另算。
//
// ── 为什么有这个文件(2026-09-21,战役「风控与审计整改」T44 · 决定 9)────────────────────
// 审批闸的总开关默认关着(决定 9:维持默认关)。关着时,注册表里绝大多数动作是「一个人点了就直接执行」,
// 而审批页上完全没说这件事 —— 运营以为有第二个人在把关。这里回答一句话:**现在哪些动作没有第二个人确认**。
//
// ── 「单人直接执行」是什么意思 ─────────────────────────────────────────────────────────
// 用的就是运行时那一个函数 `requiredFor(cfg, key)`(每个提交点问的 `needsApproval` 也是它):
//  · 0 = 这一类不需要审批,提交人自己点了就执行 → **单人直接执行**;
//  · ≥ 1 = 需要这么多个**别人**批准(闸①:不能批自己提交的),也就是提交人之外至少还有一个人确认。
// 固定开启的几类不读总开关(下限 1),所以总开关关着时它们仍是「多人」—— 这一点**由 `requiredFor` 自己保证**,
// 本文件不另写一份「固定开启」的判定,只把它的结果分组。
//
// ⚠️ 不新增配置项、不另开一张名单:分组只读 `APPROVAL_ACTIONS`(清单)与 `requiredFor`(人数),
// 再加一类动作时这条说明自己就对。

export interface SingleOperatorItem {
  key: string;
  label: string;
  /** 当前要几个**别人**批准。0 = 不需要审批。 */
  required: number;
  /** 固定开启(不读总开关)—— 页面展开清单时可以标出来。 */
  alwaysOn: boolean;
}

export interface SingleOperatorSummary {
  /** `warning` = 至少有一类由一人直接执行;`calm` = 全部都要另一人确认。 */
  tone: 'warning' | 'calm';
  /** 条上那一句。警示态只列前几类名字(其余点开看),平静态是固定一句。 */
  headline: string;
  /** 展开后的完整说明(平静态为空串)。 */
  detail: string;
  /** 由一人直接执行的动作(清单顺序 = 注册表顺序)。 */
  solo: SingleOperatorItem[];
  /** 需要另一人批准的动作。 */
  multi: SingleOperatorItem[];
}

/** 条上最多列几类的名字;超出的以「等」收尾、点开看全部。 */
export const HEADLINE_SHOWN = 3;

// 叫法(PO 2026-09-21 D-391 · TW6):开关叫「审批闸」,这里说的是「需要别人批准」;被收掉的旧叫法登记在 `test/tw6Naming.test.ts`。
export const CALM_HEADLINE = '当前所有受控操作都需要别人批准后才生效';

export function summarizeSingleOperator(cfg: ApprovalConfig): SingleOperatorSummary {
  const solo: SingleOperatorItem[] = [];
  const multi: SingleOperatorItem[] = [];
  for (const a of APPROVAL_ACTIONS) {
    const required = requiredFor(cfg, a.key);
    const item: SingleOperatorItem = { key: a.key, label: a.label, required, alwaysOn: isAlwaysOnAction(a.key) };
    (required > 0 ? multi : solo).push(item);
  }

  if (solo.length === 0) {
    return { tone: 'calm', headline: CALM_HEADLINE, detail: '', solo, multi };
  }

  const shown = solo.slice(0, HEADLINE_SHOWN).map((s) => s.label).join('、');
  const headline = `当前有 ${solo.length} 类操作由一人直接执行,没有第二人确认:${shown}${solo.length > HEADLINE_SHOWN ? ' 等' : ''}`;
  const detail = `由一人直接执行的共 ${solo.length} 类:${solo.map((s) => s.label).join('、')}。`
    + (multi.length > 0 ? `其余 ${multi.length} 类需要另一人批准:${multi.map((s) => s.label).join('、')}。` : '');
  return { tone: 'warning', headline, detail, solo, multi };
}
