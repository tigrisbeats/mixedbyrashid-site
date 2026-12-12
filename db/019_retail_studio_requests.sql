CREATE TABLE IF NOT EXISTS retail_studio_requests (
 id uuid PRIMARY KEY,
 access_hash text NOT NULL UNIQUE CHECK (length(access_hash)=64),
 customer_name text NOT NULL CHECK (length(customer_name) BETWEEN 1 AND 100),
 customer_email text NOT NULL CHECK (length(customer_email) BETWEEN 3 AND 254),
 starts_at timestamptz NOT NULL,
 ends_at timestamptz NOT NULL,
 session_hours integer NOT NULL CHECK (session_hours BETWEEN 2 AND 12),
 CHECK (ends_at=starts_at + session_hours * interval '1 hour'),
 created_at timestamptz NOT NULL DEFAULT now(),
 status text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','ready','declined')),
 staff_id text,
 calendar_event_id text UNIQUE,
 invoice_url text UNIQUE,
 CHECK (status<>'ready' OR (staff_id IS NOT NULL AND calendar_event_id IS NOT NULL AND invoice_url IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS retail_studio_requests_queue ON retail_studio_requests (status,starts_at);
CREATE INDEX IF NOT EXISTS retail_studio_recent_email ON retail_studio_requests (customer_email,created_at);
