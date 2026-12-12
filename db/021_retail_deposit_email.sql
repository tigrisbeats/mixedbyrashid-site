ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_email_queued_at timestamptz;
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_email_attempted_at timestamptz;
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_email_sent_at timestamptz;
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_email_failed_at timestamptz;
CREATE INDEX IF NOT EXISTS retail_studio_deposit_email_pending ON retail_studio_requests (deposit_email_queued_at)
 WHERE deposit_email_queued_at IS NOT NULL AND deposit_email_attempted_at IS NULL;
