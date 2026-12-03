-- Only a producer PathoScan lists, and hasn't marked deleted, adds or changes runs and adds photos. Before, any
-- signed-in user could: a user with no producers row, or one whose row is marked deleted, still wrote.

create function public.listed() returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from public.producers p where p.id = (select auth.uid()) and p.deleted_at is null)
$$;

drop policy "a producer adds runs" on public.runs;
create policy "a producer adds runs" on public.runs for insert to authenticated
  with check (owner = (select auth.uid()) and (select public.listed()));

drop policy "a producer changes their runs not deleted" on public.runs;
create policy "a producer changes their runs not deleted" on public.runs for update to authenticated
  using (owner = (select auth.uid()) and deleted_at is null) with check (owner = (select auth.uid()) and (select public.listed()));

drop policy "a producer adds the photo their run names" on storage.objects;
create policy "a producer adds the photo their run names" on storage.objects for insert to authenticated with check (
  bucket_id = 'photos'
  and (select public.listed())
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
