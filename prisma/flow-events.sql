create table if not exists "FlowEvent" (
  id text primary key,
  shop text not null,
  "visitorKey" text not null,
  name text not null,
  path text not null default '',
  screen text not null default '',
  "occurredAt" timestamptz not null,
  properties jsonb,
  "receivedAt" timestamptz not null default now()
);

create index if not exists "FlowEvent_shop_visitorKey_occurredAt_idx"
  on "FlowEvent" (shop, "visitorKey", "occurredAt");

create index if not exists "FlowEvent_shop_name_occurredAt_idx"
  on "FlowEvent" (shop, name, "occurredAt");

alter table "FlowEvent" enable row level security;

revoke all on table "FlowEvent" from anon, authenticated;

grant select, insert on table "FlowEvent" to service_role;
