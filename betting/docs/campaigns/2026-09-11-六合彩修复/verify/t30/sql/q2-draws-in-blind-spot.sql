-- T30 只读查询 ②:开奖日期落在「缺年盲区」的期次与已导入历史(所有租户)。
-- 盲区 = 按**当前**年界配置:所取年界 P(≤ 开奖日期的最新一条)之后还有下一条 N,N 离 P 超过 385 天,
--        且开奖日期离 P 不少于 353 天(年界当天为第 0 天)—— 修后建期 / 导入会拒的那一段。
-- 开奖日期:期次取 drawDate,存量为空时退到 closeAt 按 UTC+8 那一天(与 drawDateOrFallback 同口径)。
-- 注意:按今天的配置判,不是按建期那一刻的配置;snapshot_zodiac 是当时快照进去的生肖年,供 PO 逐期判断。只读。
WITH m AS (
  SELECT c."tenantId", c."lotteryCode",
         e.item->>'zodiacYear' AS zodiac,
         (((e.item->>'startAt')::timestamptz AT TIME ZONE 'UTC') + interval '8 hours')::date AS boundary_day
  FROM "LotteryConfig" c
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(c."yearMappings") = 'array' THEN c."yearMappings" ELSE '[]'::jsonb END
  ) AS e(item)
  WHERE e.item->>'zodiacYear' IN ('RAT','OX','TIGER','RABBIT','DRAGON','SNAKE','HORSE','GOAT','MONKEY','ROOSTER','DOG','PIG')
    AND e.item->>'startAt' ~ '^\d{4}-\d{2}-\d{2}T'
), d AS (
  SELECT 'draw'::text AS source, x."tenantId", x."lotteryCode", x.issue, x.status::text AS status,
         COALESCE(x."drawDate", to_char((x."closeAt" AT TIME ZONE 'UTC') + interval '8 hours', 'YYYY-MM-DD')) AS draw_day,
         x.mappings->>'zodiacYear' AS snapshot_zodiac
  FROM "LotteryDraw" x
  UNION ALL
  SELECT 'history_import', h."tenantId", h."lotteryCode", h.issue, NULL, h."drawDate", h."zodiacYear"
  FROM "LotteryHistoryDraw" h
)
SELECT t.slug                              AS tenant_slug,
       d.source, d.issue, d.status, d.draw_day, d.snapshot_zodiac,
       p.boundary_day AS p_day, p.zodiac AS p_zodiac,
       n.boundary_day AS n_day, n.zodiac AS n_zodiac,
       (n.boundary_day - p.boundary_day)   AS p_to_n_days,
       (d.draw_day::date - p.boundary_day) AS draw_days_from_p
FROM d
JOIN "Tenant" t ON t.id = d."tenantId"
JOIN LATERAL (
  SELECT boundary_day, zodiac FROM m
  WHERE m."tenantId" = d."tenantId" AND m."lotteryCode" = d."lotteryCode" AND m.boundary_day <= d.draw_day::date
  ORDER BY boundary_day DESC LIMIT 1
) p ON true
JOIN LATERAL (
  SELECT boundary_day, zodiac FROM m
  WHERE m."tenantId" = d."tenantId" AND m."lotteryCode" = d."lotteryCode" AND m.boundary_day > d.draw_day::date
  ORDER BY boundary_day ASC LIMIT 1
) n ON true
WHERE d.draw_day ~ '^\d{4}-\d{2}-\d{2}$'
  AND n.boundary_day - p.boundary_day > 385
  AND d.draw_day::date - p.boundary_day >= 353
ORDER BY t.slug, d.draw_day, d.source;
