-- Keep the staff table private while documenting the server-side access path.
-- The application uses the Supabase service role for staff authentication;
-- anon and authenticated must not receive a staff-table policy.
create policy "Staff service all" on public.staff
  for all to service_role
  using (true)
  with check (true);
