-- Audit the owner-only, explicit stage-start actions. No retail paid state.
CREATE TABLE IF NOT EXISTS mix_master_staff_actions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id uuid NOT NULL REFERENCES mix_master_member_projects(id),
 request_id uuid NOT NULL,
 owner_id text NOT NULL CHECK (length(owner_id) BETWEEN 1 AND 160),
 action text NOT NULL CHECK (action IN ('start_mix','start_master')),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (project_id,request_id)
);
