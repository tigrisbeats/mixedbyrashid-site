ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_checkout_expires_at bigint;
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_checkout_session_id text;
CREATE UNIQUE INDEX IF NOT EXISTS retail_studio_checkout_session_unique
  ON retail_studio_requests(deposit_checkout_session_id) WHERE deposit_checkout_session_id IS NOT NULL;
ALTER TABLE retail_studio_requests DROP CONSTRAINT IF EXISTS retail_studio_requests_check1;
ALTER TABLE retail_studio_requests DROP CONSTRAINT IF EXISTS retail_studio_ready_requires_calendar;
ALTER TABLE retail_studio_requests ADD CONSTRAINT retail_studio_ready_requires_calendar
  CHECK (status<>'ready' OR (staff_id IS NOT NULL AND calendar_event_id IS NOT NULL
    AND (invoice_url IS NOT NULL OR account_user_id IS NOT NULL)));
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_release_started_at timestamptz;
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_released_at timestamptz;
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_release_staff_id text;
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_release_manual_calendar boolean NOT NULL DEFAULT false;
