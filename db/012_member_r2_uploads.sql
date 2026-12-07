CREATE TABLE IF NOT EXISTS mix_master_r2_source_reservations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 song_id uuid NOT NULL,
 mode text NOT NULL CHECK (mode IN ('test','live')),
 user_id text NOT NULL,
 request_id uuid NOT NULL,
 file_name text NOT NULL CHECK (octet_length(file_name) BETWEEN 1 AND 180),
 file_size bigint NOT NULL CHECK (file_size BETWEEN 1 AND 2000000000),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(song_id,request_id),
 FOREIGN KEY (song_id,mode,user_id) REFERENCES mix_master_song_drafts(id,mode,user_id)
);
