'use client';
import type { CSSProperties } from 'react';
import { DatePicker } from 'antd';
import dayjs, { type Dayjs } from 'dayjs';
import { useAdminTime } from './adminTime';
import { futureWallLimits, instantToWall, wallToInstant } from '@/lib/tenantWallTime';

/** 选择器那一格的墙钟数字(dayjs 是浏览器本地时区的,这里只取数字,不取它代表的时刻)。 */
const partsOf = (d: Dayjs) => ({ year: d.year(), month: d.month() + 1, day: d.date(), hour: d.hour(), minute: d.minute(), second: d.second() });

/**
 * 后台「日期 + 时刻」输入,**按租户时区解释**(T08,2026-09-13)。
 *
 * 对外只收发 **UTC 时刻的 ISO 串**:`value` 是存着的时刻,`onChange` 吐运营选的那个租户墙钟对应的时刻。
 * 显示与输入用的是**同一个偏移**(`useAdminTime` 的租户时区)—— 列表按它显示,这里按它解释,
 * 两边才对得上。换算在 `lib/tenantWallTime`(纯函数、有单测),本组件只做 dayjs 与墙钟各位之间的搬运。
 *
 * ⚠️ 为什么不直接 `d.toISOString()`:antd 给的 dayjs 是**浏览器本地时区**的,那样存下的是
 * 「运营电脑所在时区的那个时刻」—— 这正是本组件要消灭的缺陷。
 *
 * ⚠️ 搬运时绕不开浏览器本地时区的只有一处:把租户墙钟画进选择器要先造一个本地 dayjs。
 * 如果运营电脑所在时区有夏令时,而那个墙钟**恰好落在本地拨快的那一小时里**(一年一次),
 * 选择器会显示成往后一小时。**存的值不受影响**(存的方向只读数字),接受。
 *
 * `showNow={false}`:面板上的「此刻」按钮取的是浏览器本地的此刻墙钟,按租户时区一解释就不是此刻了。
 *
 * `disableFuture`(T26,提现「链下付款」的付款时间):晚于此刻的日子与时刻不可选,「此刻」按**租户墙钟**判
 * (`futureWallLimits`)。不传 = 不限,建期弹窗的截止 / 开盘本来就要选未来,不传。
 * 服务端对付款时间另有一道「不能晚于现在」的校验,这里只是让运营点不到。
 *
 * **只用于「时刻」**。只选日期、按固定 UTC+8 解释的字段(六合彩开奖日期、年映射的年界)**不许用它** ——
 * 那些是彩种所在地的日历日,不是租户时区的时刻(T21 / D-198)。
 */
export function TenantDateTimePicker({ value, onChange, style, disabled, placeholder, disableFuture }: {
  value?: string | null;
  onChange?: (iso: string | undefined) => void;
  style?: CSSProperties;
  disabled?: boolean;
  placeholder?: string;
  disableFuture?: boolean;
}) {
  const { tzOffsetMin, tzLabel } = useAdminTime();
  const w = value ? instantToWall(value, tzOffsetMin) : null;
  const shown = w ? dayjs(new Date(w.year, w.month - 1, w.day, w.hour, w.minute, w.second)) : null;
  return (
    <DatePicker
      showTime showNow={false} value={shown} style={style} disabled={disabled}
      placeholder={placeholder ?? `按 ${tzLabel} 选择`}
      disabledDate={disableFuture ? (d: Dayjs) => futureWallLimits(partsOf(d), tzOffsetMin, Date.now()).dayDisabled : undefined}
      disabledTime={disableFuture
        ? (d: Dayjs | null) => {
          // 还没选日子时按租户的「今天」算(宁可多禁,不放出未来时刻)。
          const lim = futureWallLimits(d ? partsOf(d) : instantToWall(new Date(), tzOffsetMin)!, tzOffsetMin, Date.now());
          return { disabledHours: lim.hours, disabledMinutes: lim.minutes, disabledSeconds: lim.seconds };
        }
        : undefined}
      onChange={(d: Dayjs | null) => {
        if (!d) { onChange?.(undefined); return; }
        const at = wallToInstant(partsOf(d), tzOffsetMin);
        onChange?.(at.toISOString());
      }}
    />
  );
}
