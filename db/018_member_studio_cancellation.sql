-- Cancellation keeps the historical declined/inactive state and its own timestamps.
-- Existing appointments and the provider calendar are not modified by this migration.
ALTER TABLE member_studio_requests
 ADD COLUMN IF NOT EXISTS canceled_at timestamptz,
 ADD COLUMN IF NOT EXISTS canceled_by text CHECK (length(canceled_by) BETWEEN 1 AND 160);
