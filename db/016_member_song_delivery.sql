CREATE TABLE IF NOT EXISTS mix_master_delivery_assets(
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id uuid NOT NULL REFERENCES mix_master_member_projects(id),
 stage text NOT NULL CHECK(stage IN ('mixing','mastering')),
 request_id uuid NOT NULL,
 file_name text NOT NULL CHECK(octet_length(file_name) BETWEEN 1 AND 180),
 file_size bigint NOT NULL CHECK(file_size BETWEEN 1 AND 2000000000),
 state text NOT NULL DEFAULT 'reserved' CHECK(state IN ('reserved','published','superseded','approved')),
 etag text,
 created_at timestamptz NOT NULL DEFAULT now(),
 published_at timestamptz,
 UNIQUE(project_id,request_id),
 CHECK ((state='reserved' AND etag IS NULL AND published_at IS NULL) OR (state<>'reserved' AND etag IS NOT NULL AND published_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS mix_master_one_current_delivery_per_stage
 ON mix_master_delivery_assets(project_id,stage) WHERE state IN ('published','approved');
