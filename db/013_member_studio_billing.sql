-- Separate from Quick Master and the Mix + Master tier. No automatic booking.
CREATE TABLE IF NOT EXISTS member_studio_paid_terms (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 mode text NOT NULL CHECK (mode IN ('test','live')),
 member_id text NOT NULL,
 stripe_subscription_id text NOT NULL,
 stripe_invoice_id text NOT NULL,
 starts_at timestamptz NOT NULL,
 ends_at timestamptz NOT NULL,
 active boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (starts_at < ends_at),
 UNIQUE (mode,stripe_subscription_id,starts_at),
 UNIQUE (mode,stripe_invoice_id),
 FOREIGN KEY (mode,member_id) REFERENCES quick_master_accounts(mode,user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS member_studio_active_term
 ON member_studio_paid_terms(mode,member_id) WHERE active;
CREATE TABLE IF NOT EXISTS member_studio_checkout_state (
 mode text NOT NULL CHECK (mode IN ('test','live')),
 member_id text NOT NULL,
 stripe_session_id text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (mode,member_id),
 UNIQUE (mode,stripe_session_id),
 FOREIGN KEY (mode,member_id) REFERENCES quick_master_accounts(mode,user_id)
);
CREATE TABLE IF NOT EXISTS member_studio_billing_events (
 mode text NOT NULL CHECK (mode IN ('test','live')),
 stripe_event_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (mode,stripe_event_id)
);
