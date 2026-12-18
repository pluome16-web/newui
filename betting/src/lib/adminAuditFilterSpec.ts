/**
 * 审计日志的**筛选解析**(纯口径层:无 IO、无 `server-only`、**客户端可引**)。
 *
 * 2026-09-21,战役「风控与审计整改」T33 · 盘点 #20。列表接口、动作 / 对象类型下拉接口、导出接口**三处只调这一份**:
 * 各写一遍的形态是「页面说命中 N 条、导出来 M 条」,而两边代码单看都对。
 *
 * 单独成文件(而不是放在 `adminAuditExport.ts` 里)的原因:审计页(客户端组件)要在提交前先拦「只填了一个」,
 * 而导出文件为了复用游戏注单导出的 CSV 转义会引 `adminRoundExport` —— 那条链的类型引用会被打包面守卫
 * (`test/clientBundleSafety.test.ts`)追到带 `server-only` 的取数层。客户端只该引这一个无依赖的叶子。
 */

import { DomainError } from './domainError';

/** 筛选参数不合法(目前只有一种:对象类型与对象 ID 只给了一个)。400。 */
export class AuditFilterError extends DomainError {}

/** 只认能解析成日期的值;解析不了当成「没传」,**不要静默变成 1970**。 */
export function auditDateParam(v: string | null | undefined): Date | null {
  if (!v) return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * 对象类型与对象 ID 必须**一起给**才生效(只给 id 不给 type 时,不同对象的 id 理论上可以撞;
 * 只给 type 又与「按对象筛」的含义不同 —— 那是「按类型筛」,读侧没有这个入参)。
 * 只给一个 → 返回人话问题,由调用方拒绝;**不静默忽略**(静默忽略 = 运营以为在看某一个对象,实际看的是全部)。
 * 页面(提交前先拦)与接口(最终裁决)共用这一个判定。
 */
export function auditTargetFilterProblem(type: string | null | undefined, id: string | null | undefined): string | null {
  const t = (type ?? '').trim();
  const i = (id ?? '').trim();
  if (t === '' && i === '') return null;
  if (t !== '' && i !== '') return null;
  return t === '' ? '按对象筛选时,对象类型与对象 ID 要一起填 —— 现在只填了对象 ID,请补上对象类型。'
    : '按对象筛选时,对象类型与对象 ID 要一起填 —— 现在只填了对象类型,请补上对象 ID。';
}

/** 审计筛选(**不含租户作用域、不含游标与页大小** —— 那些是列表自己的事)。 */
export interface AuditFilters {
  from: Date | null;
  to: Date | null;
  action: string | null;
  actor: string | null;
  target: { type: string; id: string } | null;
}

/**
 * **列表接口 · 动作下拉接口 · 导出接口共用的筛选解析。** 传一个「按名取值」的函数
 * (`(k) => searchParams.get(k)`),不绑定 `URLSearchParams`,单测直接喂对象。
 * 对象筛选只给一个 → 抛 `AuditFilterError`(400)。
 */
export function parseAuditFilters(get: (key: string) => string | null | undefined): AuditFilters {
  const type = (get('targetType') ?? '').trim();
  const id = (get('targetId') ?? '').trim();
  const problem = auditTargetFilterProblem(type, id);
  if (problem) throw new AuditFilterError(problem);
  const action = (get('action') ?? '').trim();
  const actor = (get('actor') ?? '').trim();
  return {
    from: auditDateParam(get('from')),
    to: auditDateParam(get('to')),
    action: action || null,
    actor: actor || null,
    target: type && id ? { type, id } : null,
  };
}
