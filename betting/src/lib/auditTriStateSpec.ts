/**
 * 「账本自洽」三态标签的判据层(T17 共用展示原语 #10)。
 *
 * ── 补的缺口 ────────────────────────────────────────────────────────────
 * 一个玩家账户都没有的租户(刚开通 / 还没人注册)核了 0 个对象,`level` 仍然是 `'ok'`
 * (`ledgerAudit.ts` 的注释写着「不能说『全部自洽』」,但那句话只改了 `detail` 文案,
 * `level` 没变)——前端如果直接按 `level` 上色,0 个对象的租户与"核过了都对"的租户
 * 会显示成一模一样的绿色肯定标签。这一层在**前端**把这件事再挡一道:
 * **`accountsChecked === 0` 时统一 override 成灰色「无对象」,不管 `level` 是什么**。
 *
 * `mapping`(level → 色板 + 文案)由调用方给 —— 遵守 admin-design 规则「同一个枚举值
 * 在两张表里含义不同时,标签要各写各的」,这一层不替调用方决定颜色文案,
 * 只负责"对象数为 0"这一条统一判据。
 */
export interface AuditTagStyle { color: string; text: string }

/**
 * @param level 核对结果档位(`ok` / `warn` / `critical` / 平台侧同形状);`null`/`undefined` = 还没核对过。
 * @param accountsChecked 本轮核对涉及的对象数;`0` 时无条件返回「无对象」,不看 `level`。
 * @param mapping level → 色板 + 文案,调用方各写各的。
 * @returns `null` = 调用方渲染自己的「还没核对过」占位文案。
 */
export function auditTriState(
  level: string | null | undefined,
  accountsChecked: number | null | undefined,
  mapping: Record<string, AuditTagStyle>,
): AuditTagStyle | null {
  if (level == null) return null;
  if (accountsChecked === 0) return { color: 'default', text: '无对象' };
  return mapping[level] ?? { color: 'default', text: level };
}
