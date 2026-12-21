-- X17 · 生产只读核查:申请制活动「截止之后的周期」被批准 / 已发放的记录(按租户)
-- 只读:整段包在只读事务里,最后 ROLLBACK;正文只有 SELECT。
-- 用法(运维在生产只读副本 / 只读账号上跑):psql -v ON_ERROR_STOP=1 -f prod-check.sql
--
-- 口径(与 PRD docs/prd/2026-12-21-promo-application-window.md 附录 A 同一份):
--   · 周期起止由 periodKey + 租户时区推出(与 cashbackPeriods.previousPeriodTz 同口径:
--     D:YYYY-MM-DD = 1 天、W:起~止 = 7 天、M:YYYY-MM = 1 个自然月;时区 = Tenant.config.timezone 分钟,缺省 480,
--     与 reportTz.TENANT_TZ_SHIFT_SQL 同一条取法)。
--   · 截止 = PromoRule.spec.window.endsAt(没有 endsAt 的活动不在范围内)。
--   · 分三档,互不重叠;「周期在窗口内且截止前就批完」的正常记录不进任何一档:
--       ① 整期在截止后        period_start >= endsAt                       —— 两种口径都不该发(卡上要查的那一类)
--       ② 跨截止              period_start <  endsAt < period_end           —— 定时结算那条路今天会跳过的那一期
--       ③ 期内、截止后才批    period_end   <= endsAt 且 resolvedAt > endsAt —— 「按此刻」口径下才算违规
--       ⓧ 周期键认不出        periodKey 不是 D:/W:/M: —— 不静默丢,单列
--   · 「已发放」以 RewardGrant 是否存在为准(幂等键 = 'promo:' || ruleId || ':' || sourceRef,
--     即 rewards.keys.promo(ruleId, sourceRef));金额取 RewardGrant.amountCents(真发了多少),
--     申请单快照金额另列,两者对不上说明执行时去重 / 改过。

BEGIN TRANSACTION READ ONLY;

WITH app AS (
  SELECT a.id, a."tenantId", a."ruleId", a."userId", a."periodKey", a."sourceRef", a.status,
         a."amountCents" AS app_cents, a."resolvedAt",
         t.slug AS tenant_slug,
         COALESCE(NULLIF(t.config->>'timezone', '')::int, 480) AS tz_min,
         (r.spec->'window'->>'endsAt')::timestamptz AS ends_at
  FROM "PromoApplication" a
  JOIN "PromoRule" r ON r.id = a."ruleId" AND r."tenantId" = a."tenantId"
  JOIN "Tenant"    t ON t.id = a."tenantId"
  WHERE a.status = 'APPROVED'
    AND r.spec->'window'->>'endsAt' IS NOT NULL
),
loc AS (
  SELECT app.*,
         CASE
           WHEN "periodKey" ~ '^D:\d{4}-\d{2}-\d{2}$'              THEN to_date(substr("periodKey", 3, 10), 'YYYY-MM-DD')::timestamp
           WHEN "periodKey" ~ '^W:\d{4}-\d{2}-\d{2}~\d{4}-\d{2}-\d{2}$' THEN to_date(substr("periodKey", 3, 10), 'YYYY-MM-DD')::timestamp
           WHEN "periodKey" ~ '^M:\d{4}-\d{2}$'                    THEN to_date(substr("periodKey", 3, 7) || '-01', 'YYYY-MM-DD')::timestamp
         END AS local_start,
         CASE substr("periodKey", 1, 2)
           WHEN 'D:' THEN interval '1 day' WHEN 'W:' THEN interval '7 days' WHEN 'M:' THEN interval '1 month'
         END AS span
  FROM app
),
per AS (
  SELECT loc.*,
         -- 本地零点 → UTC 时刻(timestamp 按 UTC 解释成 timestamptz;与会话时区无关)
         ((local_start - tz_min * interval '1 minute') AT TIME ZONE 'UTC')        AS period_start,
         ((local_start + span - tz_min * interval '1 minute') AT TIME ZONE 'UTC') AS period_end
  FROM loc
),
cls AS (
  SELECT per.*,
         CASE
           WHEN local_start IS NULL                                  THEN 'ⓧ 周期键认不出'
           WHEN period_start >= ends_at                              THEN '① 整期在截止后'
           WHEN period_end   >  ends_at                              THEN '② 跨截止'
           WHEN "resolvedAt" IS NOT NULL AND "resolvedAt" AT TIME ZONE 'UTC' > ends_at THEN '③ 期内、截止后才批'
         END AS bucket
  FROM per
)
SELECT c.tenant_slug,
       c.bucket,
       count(*)                                   AS approved_applications,
       count(g.id)                                AS granted,
       COALESCE(sum(g."amountCents"), 0)          AS granted_cents,
       COALESCE(sum(c.app_cents), 0)              AS application_snapshot_cents,
       min(c.ends_at)                             AS earliest_ends_at,
       max(c."resolvedAt")                        AS latest_resolved_at
FROM cls c
LEFT JOIN "RewardGrant" g
  ON g."tenantId" = c."tenantId"
 AND g."idempotencyKey" = 'promo:' || c."ruleId" || ':' || c."sourceRef"
WHERE c.bucket IS NOT NULL
GROUP BY c.tenant_slug, c.bucket
ORDER BY c.tenant_slug, c.bucket;

-- 存量(PRD §3.5):此刻仍在途(待审 / 已提交审批)、而周期终点已晚于截止的申请 —— 修复上线后它们会被拒。
WITH app AS (
  SELECT a.id, a."tenantId", a."periodKey", a.status, a."amountCents" AS app_cents,
         t.slug AS tenant_slug,
         COALESCE(NULLIF(t.config->>'timezone', '')::int, 480) AS tz_min,
         (r.spec->'window'->>'endsAt')::timestamptz AS ends_at
  FROM "PromoApplication" a
  JOIN "PromoRule" r ON r.id = a."ruleId" AND r."tenantId" = a."tenantId"
  JOIN "Tenant"    t ON t.id = a."tenantId"
  WHERE a.status IN ('PENDING', 'SUBMITTED')
    AND r.spec->'window'->>'endsAt' IS NOT NULL
),
loc AS (
  SELECT app.*,
         CASE
           WHEN "periodKey" ~ '^D:\d{4}-\d{2}-\d{2}$'              THEN to_date(substr("periodKey", 3, 10), 'YYYY-MM-DD')::timestamp
           WHEN "periodKey" ~ '^W:\d{4}-\d{2}-\d{2}~\d{4}-\d{2}-\d{2}$' THEN to_date(substr("periodKey", 3, 10), 'YYYY-MM-DD')::timestamp
           WHEN "periodKey" ~ '^M:\d{4}-\d{2}$'                    THEN to_date(substr("periodKey", 3, 7) || '-01', 'YYYY-MM-DD')::timestamp
         END AS local_start,
         CASE substr("periodKey", 1, 2)
           WHEN 'D:' THEN interval '1 day' WHEN 'W:' THEN interval '7 days' WHEN 'M:' THEN interval '1 month'
         END AS span
  FROM app
)
SELECT tenant_slug, status,
       count(*) FILTER (WHERE local_start IS NULL)                                                             AS unknown_key,
       count(*) FILTER (WHERE (local_start + span - tz_min * interval '1 minute') AT TIME ZONE 'UTC' > ends_at) AS period_end_after_ends_at,
       count(*) FILTER (WHERE ends_at < now())                                                                 AS rule_already_ended_now,
       COALESCE(sum(app_cents) FILTER (WHERE (local_start + span - tz_min * interval '1 minute') AT TIME ZONE 'UTC' > ends_at), 0) AS cents_at_risk
FROM loc
GROUP BY tenant_slug, status
ORDER BY tenant_slug, status;

ROLLBACK;
