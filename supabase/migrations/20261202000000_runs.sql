-- Producers, their runs and the runs' photos. Producers are invited: sign-ups are off (config.jsonc) and an admin
-- creates each one with the admin API. The rules here are what keep one producer's runs from another's; the app
-- holds no key that gets past them.

create table public.producers (
  id uuid primary key references auth.users on delete cascade,
  email text not null,
  name text not null default '',
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);

-- Written only from the dashboard or a migration. No rule lets the app read or write it.
create table public.admins (
  user_id uuid primary key references auth.users on delete cascade
);

-- One row per run: the app's run whole in `doc`, and four columns the trigger copies out of it for filtering,
-- so a client can't make them disagree with the document.
create table public.runs (
  id uuid primary key,
  owner uuid not null default auth.uid() references auth.users,
  doc jsonb not null check (doc ->> 'id' = id::text),
  -- Compare-and-set: an update names the version it was based on, and the trigger moves it on.
  version integer not null default 1,
  deleted_at timestamptz,
  received_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  assay text,
  field_key text,
  created_at timestamptz,
  outcome text
);
create index runs_owner on public.runs (owner);

create function public.runs_written() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    new.version := old.version + 1;
    new.owner := old.owner;
    new.received_at := old.received_at;
  else
    new.version := 1;
    new.received_at := now();
  end if;
  new.updated_at := now();
  new.assay := new.doc ->> 'assay';
  -- The field lower-cased, spaces squeezed: "North  40 " and "north 40" are one field.
  new.field_key := lower(regexp_replace(btrim(new.doc ->> 'field'), '\s+', ' ', 'g'));
  new.created_at := to_timestamp((new.doc ->> 'createdAt')::double precision / 1000);
  new.outcome := new.doc ->> 'outcome';
  return new;
end $$;
create trigger runs_written before insert or update on public.runs for each row execute function public.runs_written();

alter table public.producers enable row level security;
alter table public.admins enable row level security;
alter table public.runs enable row level security;
revoke all on public.producers, public.admins, public.runs from anon, authenticated;

grant select on public.producers to authenticated;
create policy "a producer reads their own row" on public.producers for select to authenticated using (id = (select auth.uid()));

-- A producer adds a run under their own id and changes only the document. They see their deleted rows too, so a
-- pull learns of a delete, but can't change one.
grant select on public.runs to authenticated;
grant insert (id, doc), update (doc) on public.runs to authenticated;
create policy "a producer reads their runs" on public.runs for select to authenticated using (owner = (select auth.uid()));
create policy "a producer adds runs" on public.runs for insert to authenticated with check (owner = (select auth.uid()));
create policy "a producer changes their runs not deleted" on public.runs for update to authenticated
  using (owner = (select auth.uid()) and deleted_at is null) with check (owner = (select auth.uid()));

-- Photos: <owner>/<run id>/<photo id>.jpg, JPEG only, at most 5 MB, private.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', false, 5242880, array['image/jpeg']);

-- A producer stores a photo only for their own run, not deleted, whose document names that photo: so the document
-- goes first, and no photo sits on the server without one. Nobody may replace or delete a photo from the app.
create policy "a producer adds the photo their run names" on storage.objects for insert to authenticated with check (
  bucket_id = 'photos'
  and array_length(storage.foldername(name), 1) = 2
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and exists (
    select 1 from public.runs r
    where r.id::text = (storage.foldername(name))[2]
      and r.owner = (select auth.uid())
      and r.deleted_at is null
      and (r.doc ->> 'photoKey') || '.jpg' = (storage.foldername(name))[2] || '/' || storage.filename(name)
  )
);
create policy "a producer reads photos of their runs not deleted" on storage.objects for select to authenticated using (
  bucket_id = 'photos'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and exists (
    select 1 from public.runs r
    where r.id::text = (storage.foldername(name))[2] and r.owner = (select auth.uid()) and r.deleted_at is null
  )
);
