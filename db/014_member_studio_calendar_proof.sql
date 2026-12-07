-- After base member studio requests migration (010 in integration).
alter table member_studio_requests
 add column if not exists calendar_provider text,
 add column if not exists calendar_event_id text,
 add column if not exists calendar_verified_at timestamptz;
create unique index if not exists member_studio_unique_calendar_event
 on member_studio_requests(calendar_provider,calendar_event_id)
 where calendar_provider is not null and calendar_event_id is not null;
