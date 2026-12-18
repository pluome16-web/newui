-- T30 只读查询 ①:六合彩配置里「相邻两条年界间隔不在 353–385 天」的那几对(所有租户)。
-- 口径与代码一致:年界日 = startAt 折成 UTC+8 的日历日(yearBoundaryDay);只认合法生肖、能解析的 startAt
-- (normalizeYearMappings 会丢掉其余的);按 startAt 升序取相邻一对。只读,不写任何表。
WITH m AS (
  SELECT c."tenantId", c."lotteryCode",
         e.item->>'zodiacYear'                                                         AS zodiac,
         (e.item->>'startAt')::timestamptz                                             AS start_at,
         (((e.item->>'startAt')::timestamptz AT TIME ZONE 'UTC') + interval '8 hours')::date AS boundary_day
  FROM "LotteryConfig" c
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(c."yearMappings") = 'array' THEN c."yearMappings" ELSE '[]'::jsonb END
  ) AS e(item)
  WHERE e.item->>'zodiacYear' IN ('RAT','OX','TIGER','RABBIT','DRAGON','SNAKE','HORSE','GOAT','MONKEY','ROOSTER','DOG','PIG')
    AND e.item->>'startAt' ~ '^\d{4}-\d{2}-\d{2}T'
), pairs AS (
  SELECT m.*,
         lead(boundary_day) OVER w AS next_day,
         lead(zodiac)       OVER w AS next_zodiac
  FROM m
  WINDOW w AS (PARTITION BY "tenantId", "lotteryCode" ORDER BY start_at)
)
SELECT t.slug                                   AS tenant_slug,
       t.name                                   AS tenant_name,
       p."lotteryCode"                          AS lottery,
       p.boundary_day                           AS a_day,
       p.zodiac                                 AS a_zodiac,
       p.next_day                               AS b_day,
       p.next_zodiac                            AS b_zodiac,
       (p.next_day - p.boundary_day)            AS span_days,
       CASE WHEN p.next_day - p.boundary_day > 385 THEN 'missing_year' ELSE 'too_close' END AS kind
FROM pairs p
JOIN "Tenant" t ON t.id = p."tenantId"
WHERE p.next_day IS NOT NULL
  AND (p.next_day - p.boundary_day < 353 OR p.next_day - p.boundary_day > 385)
ORDER BY t.slug, p."lotteryCode", p.boundary_day;
