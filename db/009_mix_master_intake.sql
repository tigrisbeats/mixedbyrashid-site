-- Membership-paid projects are deliberately separate from direct retail orders.
CREATE TABLE IF NOT EXISTS mix_master_song_drafts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 mode text NOT NULL CHECK (mode IN ('test','live')),
 user_id text NOT NULL,
 draft_request_id uuid NOT NULL,
 title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 100),
 state text NOT NULL DEFAULT 'draft' CHECK (state IN ('draft','queued','discarded')),
 provider_request_id text,
 provider_request_url text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (mode,user_id,draft_request_id),
 UNIQUE (id,mode,user_id),
 CHECK ((provider_request_id IS NULL) = (provider_request_url IS NULL)),
 FOREIGN KEY (mode,user_id) REFERENCES quick_master_accounts(mode,user_id)
);
CREATE INDEX IF NOT EXISTS mix_master_drafts_owner ON mix_master_song_drafts(mode,user_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS mix_master_provider_request_once ON mix_master_song_drafts(mode,provider_request_id) WHERE provider_request_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS mix_master_claim_source_authority ON mix_master_song_claims(id,mode,user_id,canonical_song_id);
CREATE TABLE IF NOT EXISTS mix_master_member_projects (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 song_id uuid NOT NULL UNIQUE,
 mode text NOT NULL CHECK (mode IN ('test','live')),
 user_id text NOT NULL,
 claim_id uuid NOT NULL UNIQUE,
 source_manifest jsonb NOT NULL CHECK (jsonb_typeof(source_manifest)='array' AND jsonb_array_length(source_manifest)>0),
 state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','in_progress','complete','canceled')),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY (song_id,mode,user_id) REFERENCES mix_master_song_drafts(id,mode,user_id),
 FOREIGN KEY (claim_id,mode,user_id,song_id) REFERENCES mix_master_song_claims(id,mode,user_id,canonical_song_id)
);
CREATE INDEX IF NOT EXISTS mix_master_member_projects_owner ON mix_master_member_projects(mode,user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS mix_master_member_stages (
 project_id uuid NOT NULL REFERENCES mix_master_member_projects(id),
 stage text NOT NULL CHECK (stage IN ('mixing','mastering')),
 state text NOT NULL CHECK (state IN ('queued','blocked','in_progress','revision','approved','delivered','canceled')),
 PRIMARY KEY (project_id,stage),
 CHECK (stage <> 'mixing' OR state <> 'blocked')
);
CREATE TABLE IF NOT EXISTS mix_master_intake_outbox (
 song_id uuid NOT NULL REFERENCES mix_master_song_drafts(id),
 event_kind text NOT NULL CHECK (event_kind IN ('pair_queued','close_upload_request')),
 created_at timestamptz NOT NULL DEFAULT now(),
 processed_at timestamptz,
 PRIMARY KEY (song_id,event_kind)
);
