-- Netlify Identity uses the opaque identity ID, not a user-supplied email.
-- Separate test/live data even when a database is misconfigured to be shared.
CREATE TABLE IF NOT EXISTS quick_master_accounts (
  mode text NOT NULL CHECK (mode IN ('test','live')),
  user_id text NOT NULL,
  stripe_customer_id text,
  membership_checkout_id text,
  credit_checkout_id text,
  member_until timestamptz,
  PRIMARY KEY (mode,user_id),
  UNIQUE (mode,stripe_customer_id)
);
CREATE TABLE IF NOT EXISTS quick_master_exports (
  mode text NOT NULL,
  user_id text NOT NULL,
  request_id uuid NOT NULL,
  grant_type text NOT NULL CHECK (grant_type IN ('free','paid','member')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mode,user_id,request_id),
  FOREIGN KEY (mode,user_id) REFERENCES quick_master_accounts(mode,user_id)
);
CREATE TABLE IF NOT EXISTS quick_master_credits (
  mode text NOT NULL,
  user_id text NOT NULL,
  stripe_session_id text NOT NULL,
  stripe_payment_intent_id text NOT NULL,
  used_on timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mode,stripe_session_id),
  UNIQUE (mode,stripe_payment_intent_id),
  FOREIGN KEY (mode,user_id) REFERENCES quick_master_accounts(mode,user_id)
);
CREATE INDEX IF NOT EXISTS quick_master_credits_owner
  ON quick_master_credits (mode,user_id) WHERE used_on IS NULL;
CREATE TABLE IF NOT EXISTS quick_master_events (
  mode text NOT NULL,
  event_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mode,event_id)
);
-- Holds persist even if the risk event arrives before checkout fulfillment.
CREATE TABLE IF NOT EXISTS quick_master_payment_holds (
  mode text NOT NULL,
  stripe_payment_intent_id text NOT NULL,
  reason text NOT NULL,
  event_id text NOT NULL,
  PRIMARY KEY (mode,stripe_payment_intent_id)
);
CREATE TABLE IF NOT EXISTS quick_master_subscription_holds (
  mode text NOT NULL,
  stripe_subscription_id text NOT NULL,
  reason text NOT NULL,
  event_id text NOT NULL,
  PRIMARY KEY (mode,stripe_subscription_id)
);
