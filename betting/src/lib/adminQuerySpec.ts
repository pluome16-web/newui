import dayjs from 'dayjs';

/**
 * 后台筛选表单(`AdminQueryFilter`)的**取值口径**,纯层、无 IO,行为断言在
 * `test/adminQuerySpec.test.ts`(纪律 ②ˣ:口径要能真跑,不能只靠 grep 源码)。
 *
 * 为什么必须收成一处:表单提交回来的值形状**由控件决定**,而同一个字段在不同页面
 * 可能是 dayjs、可能是字符串、可能是 undefined。各页各自解一遍的形态是
 * 「这一页的日期筛得对、那一页差一天」,而两处代码单看都对。
 *
 * ⚠️ **日期是「本地日期字符串」不是时刻**(与 `serverPage.tsx` 同一条铁律):
 * 传给后端的必须是 `YYYY-MM-DD`,由后端按**租户时区**换成绝对时刻(ADR-42)。
 * 在这里换成 ISO 是错的 —— 那会按浏览器所在时区算,运营在另一个时区打开就看到偏移的数据。
 * 所以拿到 ISO 串时也要**按本地时区**格式化回日期,而不是截前 10 个字符
 * (截字符串等于按 UTC 算,东八区的当天会变成前一天)。
 */

const fmt = (d: dayjs.Dayjs): string | null => (d.isValid() ? d.format('YYYY-MM-DD') : null);

/** 日期区间:任何形状(dayjs / Date / ISO 串 / 已经是 YYYY-MM-DD / 空)都归一成 `[from, to]`。 */
export function queryDateRange(v: unknown): [string | null, string | null] {
  if (!Array.isArray(v)) return [null, null];
  const one = (x: unknown): string | null => {
    if (x === null || x === undefined || x === '') return null;
    if (typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x)) return x;
    return fmt(dayjs(x as string | number | Date));
  };
  return [one(v[0]), one(v[1])];
}

/** 文本框:去空白;没填给空串(取数函数一律收空串表示「没筛」)。 */
export function queryText(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

/** 下拉:没选 / 清空了给 `undefined` —— 空串会被当成一个真实档位塞进查询串。 */
export function queryPick<T = string>(v: unknown): T | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  return v as T;
}
