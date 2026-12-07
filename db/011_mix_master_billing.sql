CREATE TABLE IF NOT EXISTS mix_master_checkout_state (
 mode text NOT NULL CHECK (mode IN ('test','live')),
 user_id text NOT NULL,
 stripe_session_id text NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (mode,user_id),
 UNIQUE (mode,stripe_session_id),
 FOREIGN KEY (mode,user_id) REFERENCES quick_master_accounts(mode,user_id)
);
CREATE TABLE IF NOT EXISTS mix_master_billing_events (
 mode text NOT NULL CHECK (mode IN ('test','live')),
 stripe_event_id text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (mode,stripe_event_id)
);
