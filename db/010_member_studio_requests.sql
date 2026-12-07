-- Isolated foundation. No migration has been applied, and no live booking or calendar is linked.
-- All request and status-changing services must lock this row in the same transaction.
create table if not exists member_studio_resource (
  id smallint primary key check (id = 1)
);
insert into member_studio_resource (id) values (1) on conflict do nothing;

create table if not exists member_studio_requests (
  id uuid primary key,
  resource_id smallint not null default 1 references member_studio_resource(id) check (resource_id = 1),
  member_id text not null check (length(member_id) between 1 and 160),
  paid_term_id text not null check (length(paid_term_id) between 1 and 160),
  paid_through timestamptz not null,
  request_key uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  service_date date not null,
  service_week date not null,
  minutes integer not null check (minutes between 120 and 240),
  status text not null default 'requested' check (status in ('requested','confirmed','completed','declined')),
  reviewed_by text,
  reviewed_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (member_id, request_key),
  unique (id, member_id),
  check (ends_at > starts_at and extract(epoch from ends_at-starts_at)=minutes*60),
  check (ends_at <= paid_through),
  check (service_date = (starts_at at time zone 'America/Chicago')::date),
  check (service_date = ((ends_at - interval '1 millisecond') at time zone 'America/Chicago')::date),
  check (service_week = date_trunc('week', starts_at at time zone 'America/Chicago')::date),
  check ((status='requested' and reviewed_by is null and reviewed_at is null)
      or (status<>'requested' and reviewed_by is not null and reviewed_at is not null)),
  check ((status='completed' and completed_at is not null and completed_at >= ends_at)
      or (status<>'completed' and completed_at is null))
);

create index if not exists member_studio_requests_active_time_idx
  on member_studio_requests (resource_id, starts_at, ends_at)
  where status in ('requested','confirmed','completed');
create index if not exists member_studio_requests_member_week_idx
  on member_studio_requests (member_id, service_week)
  where status in ('requested','confirmed','completed');

create table if not exists member_studio_verified_roster (
  session_id uuid not null,
  member_id text not null,
  song_id text not null check (length(song_id) between 1 and 160),
  verified_by text not null check (length(verified_by) between 1 and 160),
  verified_at timestamptz not null default now(),
  primary key (session_id, song_id),
  unique (session_id, member_id, song_id),
  foreign key (session_id, member_id) references member_studio_requests(id, member_id)
);

create table if not exists member_studio_song_claims (
  session_id uuid not null,
  member_id text not null,
  song_id text not null,
  claimed_at timestamptz not null default now(),
  primary key (member_id, song_id),
  foreign key (session_id, member_id, song_id) references member_studio_verified_roster(session_id, member_id, song_id)
);
