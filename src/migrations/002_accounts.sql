-- Hosted sign-in sessions and isolated account libraries are server-only.
create table novel_studio.accounts (
  id uuid primary key,
  email text not null,
  created_at timestamptz not null default now(),
  suspended boolean not null default false
);

create table novel_studio.account_sessions (
  token_hash text primary key,
  account_id uuid not null references novel_studio.accounts(id) on delete cascade,
  expires_at timestamptz not null
);

create index account_sessions_expiration_idx on novel_studio.account_sessions (expires_at);

create table novel_studio.account_workspaces (
  account_id uuid primary key references novel_studio.accounts(id) on delete cascade,
  data json not null default '{}'
);

alter table novel_studio.accounts enable row level security;
alter table novel_studio.account_sessions enable row level security;
alter table novel_studio.account_workspaces enable row level security;
