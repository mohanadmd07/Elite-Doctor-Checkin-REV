-- ==============================================================================
-- DAILY SHEET DISPATCH LOGS & AUTOMATED CRON SCHEDULER (Supabase pg_cron + pg_net)
-- Provides:
--   1. public.daily_sheet_dispatch_logs table for idempotency & observability
--   2. Dual pg_cron schedules (primary at :00, failsafe at :15) across 05:00 & 06:00 UTC
--      so the endpoint delivers reliably at 8:00 AM Africa/Cairo year-round (EET/EEST DST).
-- ==============================================================================

-- 1. Enable required extensions
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;

-- 2. Create daily_sheet_dispatch_logs table
CREATE TABLE IF NOT EXISTS public.daily_sheet_dispatch_logs (
  id BIGSERIAL PRIMARY KEY,
  sheet_date TEXT NOT NULL,
  source TEXT NOT NULL,           -- 'cron' | 'manual'
  trigger TEXT,                   -- 'vercel-cron' | 'supabase-pg-cron' | 'supabase-pg-cron-failsafe' | 'manual-ui' | 'direct'
  status TEXT NOT NULL,           -- 'sent' | 'skipped' | 'failed'
  format TEXT,                    -- 'jpeg' | 'excel-fallback' | 'none'
  total_checkins INTEGER,
  error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

-- 3. Indexes for instant same-day idempotency checks & lastCronRun lookups
CREATE INDEX IF NOT EXISTS idx_daily_sheet_dispatch_logs_idempotency
  ON public.daily_sheet_dispatch_logs (sheet_date, source, status);

CREATE INDEX IF NOT EXISTS idx_daily_sheet_dispatch_logs_source_created
  ON public.daily_sheet_dispatch_logs (source, created_at DESC);

-- 4. Enable Row Level Security & grant permissions consistent with existing tables
ALTER TABLE public.daily_sheet_dispatch_logs ENABLE ROW LEVEL SECURITY;

GRANT ALL ON TABLE public.daily_sheet_dispatch_logs TO anon, authenticated, service_role;
GRANT USAGE, SELECT ON SEQUENCE public.daily_sheet_dispatch_logs_id_seq TO anon, authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname = 'Public access to daily_sheet_dispatch_logs'
      AND tablename = 'daily_sheet_dispatch_logs'
  ) THEN
    CREATE POLICY "Public access to daily_sheet_dispatch_logs"
      ON public.daily_sheet_dispatch_logs
      FOR ALL
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- 5. Helper function to invoke Vercel daily sheet cron endpoint via pg_net
-- Reads optional 'app_base_url' and 'cron_secret' from Supabase Vault if configured,
-- falling back to the production URL and x-vercel-cron header pattern used by existing jobs.
CREATE OR REPLACE FUNCTION public.trigger_daily_sheet_cron(p_trigger TEXT DEFAULT 'supabase-pg-cron')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_base_url TEXT := 'https://elite-doctor-checkin-rev.vercel.app';
  v_cron_secret TEXT := NULL;
  v_headers JSONB;
BEGIN
  -- Optional Vault lookup (gracefully ignored if Vault schema or secrets are absent)
  BEGIN
    SELECT COALESCE(
      (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'app_base_url' LIMIT 1),
      v_base_url
    ) INTO v_base_url;

    SELECT decrypted_secret
    INTO v_cron_secret
    FROM vault.decrypted_secrets
    WHERE name = 'cron_secret'
    LIMIT 1;
  EXCEPTION WHEN OTHERS THEN
    -- Keep defaults when Vault is unavailable
    NULL;
  END;

  v_base_url := rtrim(v_base_url, '/');

  v_headers := jsonb_build_object(
    'Content-Type', 'application/json',
    'x-vercel-cron', '1'
  );

  IF v_cron_secret IS NOT NULL AND length(trim(v_cron_secret)) > 0 THEN
    v_headers := v_headers || jsonb_build_object('Authorization', 'Bearer ' || trim(v_cron_secret));
  END IF;

  PERFORM net.http_get(
    url := v_base_url || '/api/cron/send-daily-sheet?trigger=' || p_trigger,
    headers := v_headers,
    timeout_milliseconds := 30000
  );
END;
$$;

-- 6. Idempotently unschedule existing jobs if present
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'daily-sheet-primary') THEN
    PERFORM cron.unschedule('daily-sheet-primary');
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'daily-sheet-failsafe') THEN
    PERFORM cron.unschedule('daily-sheet-failsafe');
  END IF;
END $$;

-- 7. Schedule Primary (05:00 & 06:00 UTC) and Failsafe (05:15 & 06:15 UTC)
-- Covers 8:00 AM Africa/Cairo year-round across summer (UTC+3) and winter (UTC+2).
-- The endpoint enforces an Africa/Cairo hour >= 8 guard and same-day idempotency.
SELECT cron.schedule(
  'daily-sheet-primary',
  '0 5,6 * * *',
  $$SELECT public.trigger_daily_sheet_cron('supabase-pg-cron');$$
);

SELECT cron.schedule(
  'daily-sheet-failsafe',
  '15 5,6 * * *',
  $$SELECT public.trigger_daily_sheet_cron('supabase-pg-cron-failsafe');$$
);
