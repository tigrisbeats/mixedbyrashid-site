-- Studio-only delivery. Does not consume or grant a $100-tier entitlement.
CREATE TABLE IF NOT EXISTS member_studio_song_work (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 session_id uuid NOT NULL,
 member_id text NOT NULL,
 song_id text NOT NULL,
 title text NOT NULL CHECK (octet_length(title) BETWEEN 1 AND 160),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(member_id,song_id),
 FOREIGN KEY (session_id,member_id,song_id) REFERENCES member_studio_verified_roster(session_id,member_id,song_id),
 FOREIGN KEY (member_id,song_id) REFERENCES member_studio_song_claims(member_id,song_id)
);
CREATE INDEX IF NOT EXISTS member_studio_song_work_member ON member_studio_song_work(member_id,created_at DESC);
CREATE TABLE IF NOT EXISTS member_studio_song_files (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 work_id uuid NOT NULL REFERENCES member_studio_song_work(id),
 stage text NOT NULL CHECK (stage IN ('mix','master')),
 request_id uuid NOT NULL,
 file_name text NOT NULL CHECK (octet_length(file_name) BETWEEN 1 AND 180),
 file_size bigint NOT NULL CHECK (file_size BETWEEN 1 AND 2000000000),
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','published','approved','superseded')),
 etag text,
 approved_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 published_at timestamptz,
 UNIQUE(work_id,request_id),
 CHECK ((state='reserved' AND etag IS NULL AND published_at IS NULL) OR
        (state<>'reserved' AND etag IS NOT NULL AND published_at IS NOT NULL)),
 CHECK ((state='approved' AND stage='mix' AND approved_at IS NOT NULL) OR
        (state<>'approved' AND approved_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS member_studio_one_current_song_file
 ON member_studio_song_files(work_id,stage) WHERE state IN ('published','approved');
