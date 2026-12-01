UPDATE "clinics" AS c
SET "settings" = jsonb_set(
  c."settings",
  '{notifications,templates}',
  (
    SELECT coalesce(
      jsonb_object_agg(
        entry.key,
        CASE
          WHEN jsonb_typeof(entry.value) = 'string' THEN jsonb_build_object(
            coalesce(
              nullif(c."settings" -> 'documents' ->> 'language', ''),
              nullif(c."settings" -> 'locale' -> 'languages' ->> 0, ''),
              CASE
                WHEN upper(coalesce(c."country", '')) = 'TR' THEN 'tr'
                WHEN upper(coalesce(c."country", '')) IN ('GB', 'DE', 'US') THEN 'en'
                ELSE 'ar'
              END
            ),
            entry.value
          )
          ELSE entry.value
        END
      ),
      '{}'::jsonb
    )
    FROM jsonb_each(c."settings" -> 'notifications' -> 'templates') AS entry
  )
)
WHERE jsonb_typeof(c."settings" -> 'notifications' -> 'templates') = 'object';
--> statement-breakpoint
UPDATE "notifications_log" AS n
SET "scheduled_for" = a."starts_at"
FROM "appointments" AS a
WHERE a."id" = n."appointment_id"
  AND n."scheduled_for" IS NULL
  AND n."template" IN ('reminder_24h', 'reminder_2h');
