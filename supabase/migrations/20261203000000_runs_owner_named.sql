-- The app names the owner of each run it adds: the account its pass is for, not whichever session the request
-- happens to carry. The insert rule, `owner = auth.uid()`, then refuses a run named for one account and sent with
-- another account's session, where before the row took the session's id and the run landed in that account.
grant insert (owner) on public.runs to authenticated;
