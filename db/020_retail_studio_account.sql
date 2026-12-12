ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS account_user_id text;
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS stripe_invoice_id text;
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS deposit_paid_at timestamptz;
ALTER TABLE retail_studio_requests ADD COLUMN IF NOT EXISTS invoice_voided_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS retail_studio_invoice_unique ON retail_studio_requests(stripe_invoice_id) WHERE stripe_invoice_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS retail_studio_account_history ON retail_studio_requests(account_user_id,starts_at DESC);
