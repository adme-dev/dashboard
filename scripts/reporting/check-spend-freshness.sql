-- psql parameters start_date and end_date are inclusive AEST morning dates.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';

WITH mornings AS (
  SELECT :'start_date'::date + offset_days AS morning
  FROM generate_series(0, :'end_date'::date - :'start_date'::date) AS offset_days
), candidates AS (
  SELECT morning, platform, (morning::timestamp AT TIME ZONE 'Australia/Brisbane') AS midnight
  FROM mornings CROSS JOIN (VALUES ('google'), ('meta')) AS providers(platform)
), completions AS (
  SELECT c.morning, c.platform, c.midnight, MIN(j.finished_at) AS first_nonempty,
         MIN(j.finished_at) FILTER (WHERE j.failures = '[]'::jsonb) AS first_completion
  FROM candidates c LEFT JOIN spend_sync_jobs j
    ON j.platform = c.platform AND j.period = to_char(c.morning - 1, 'YYYY-MM')
    AND j.started_by IS NULL AND j.status = 'completed' AND j.synced_count > 0
    AND j.started_at >= c.midnight
    AND j.finished_at < c.midnight + interval '12 hours'
  GROUP BY c.morning, c.platform, c.midnight
)
SELECT morning, platform, (first_completion AT TIME ZONE 'Australia/Brisbane')::time(0) AS first_clean_aest,
  (first_nonempty AT TIME ZONE 'Australia/Brisbane')::time(0) AS first_nonempty_aest,
  CASE WHEN first_completion <= midnight + interval '6 hours' THEN 'on time'
       WHEN first_nonempty IS NULL THEN 'no nonempty morning completion'
       WHEN first_completion IS NULL THEN 'partial runs only'
       ELSE 'late' END AS outcome
FROM completions ORDER BY morning, platform;
ROLLBACK;
