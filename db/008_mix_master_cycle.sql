-- Inert until a signed, verified billing event supplies a paid plan cycle.
CREATE TABLE IF NOT EXISTS mix_master_cycles (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 mode text NOT NULL CHECK (mode IN ('test','live')),
 user_id text NOT NULL,
 stripe_subscription_id text NOT NULL,
 stripe_invoice_id text NOT NULL,
 cycle_start timestamptz NOT NULL,
 cycle_end timestamptz NOT NULL,
 eligible boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (cycle_start < cycle_end),
 UNIQUE (mode, stripe_subscription_id, cycle_start),
 UNIQUE (mode, stripe_invoice_id),
 UNIQUE (id, mode, user_id),
 FOREIGN KEY (mode,user_id) REFERENCES quick_master_accounts(mode,user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS mix_master_one_current_cycle
 ON mix_master_cycles(mode,user_id) WHERE eligible;
CREATE TABLE IF NOT EXISTS mix_master_song_claims (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 cycle_id uuid NOT NULL,
 mode text NOT NULL,
 user_id text NOT NULL,
 client_request_id uuid NOT NULL,
 canonical_song_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (mode,user_id,client_request_id),
 UNIQUE (mode,user_id,canonical_song_id),
 FOREIGN KEY (cycle_id,mode,user_id) REFERENCES mix_master_cycles(id,mode,user_id)
);
CREATE INDEX IF NOT EXISTS mix_master_claim_cycle ON mix_master_song_claims(cycle_id);
COMMENT ON TABLE mix_master_song_claims IS 'Each row represents one song pair (one mix and one master); it is not a portal payment or completed order.';
